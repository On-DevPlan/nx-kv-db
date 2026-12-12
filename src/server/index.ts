// nx-kv-db 服务端：只提供侧栏「数据库」页 + RPC，不注册任务草稿入口。
//
// 能力全部委托给适配器（SQLite / PostgreSQL）；插件自有存储只记录「最近打开的目标」
// 与「最近执行的 SQL」，以及 PostgreSQL 连接登记（连接口令只留在服务端），不碰用户数据库。
import { definePlugin, paramsOf } from 'nx-kv/plugin-sdk';
import type { PluginContext, PluginDb } from 'nx-kv/plugin-sdk';
import { adapterOf } from './adapters/index.js';
import type { DbTarget } from './adapters/types.js';
import {
  CREATE_CONNECTIONS_SQL,
  addConnection,
  configFromParams,
  configOf,
  connectionFingerprint,
  ensureConnectionColumns,
  getConnectionRecord,
  listConnections,
  purgeConnection,
  reorderConnections,
  restoreConnection,
  softDeleteConnection,
  updateConnection,
} from './connections.js';
import { closePool, listSchemasOf, testPostgresConnection } from './postgres.js';
import { maskPgLink, parsePgLink } from './pg-link.js';
import { CREATE_TARGET_ORDER_SQL, listOrder, reorderWithin, setOrder } from './order.js';

export const PLUGIN_ID = 'db';
export const STORAGE_VERSION = 3;

/** 最近目标 / 最近 SQL 的保留条数。 */
const RECENT_FILES_MAX = 20;
const RECENT_QUERIES_MAX = 50;

/** PostgreSQL 连接在「最近目标」里的键前缀（与 SQLite 的绝对路径区分）。 */
const PG_KEY_PREFIX = 'pg:';

/** 建插件自有表（首次激活时由宿主调用；重复调用幂等）。 */
function migrateStorage(db: PluginDb, _fromVersion: number): number {
  db.exec(
    'CREATE TABLE IF NOT EXISTS kvdb_recent_files (' +
      'path TEXT PRIMARY KEY, ' +
      'opened_at INTEGER NOT NULL' +
      ')',
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS kvdb_recent_queries (' +
      'sql TEXT PRIMARY KEY, ' +
      'at INTEGER NOT NULL' +
      ')',
  );
  db.exec(CREATE_CONNECTIONS_SQL);
  // 老库里没有这几列（连接串 / 时区 / 超时 / 会话名）：补上，重复调用不会报错。
  ensureConnectionColumns(db);
  db.exec(CREATE_TARGET_ORDER_SQL);
  return STORAGE_VERSION;
}

/** 一个「最近打开的目标」：sqlite = 文件路径；postgres = 已登记的连接。 */
interface RecentTargetView {
  /** 定位键：sqlite = 绝对路径；postgres = `pg:<连接 id>`。 */
  key: string;
  kind: 'sqlite' | 'postgres';
  /** 展示名。 */
  label: string;
  openedAt: number;
}

/** 读最近打开的目标（新→旧）。 */
function listRecentTargets(ctx: PluginContext): RecentTargetView[] {
  const rows = ctx.storage.all(
    'SELECT path, opened_at FROM kvdb_recent_files ORDER BY opened_at DESC LIMIT ' + RECENT_FILES_MAX,
  );
  return rows.map((row) => {
    const key = String(row.path ?? '');
    if (key.startsWith(PG_KEY_PREFIX)) {
      const id = key.slice(PG_KEY_PREFIX.length);
      let label = id;
      try {
        label = getConnectionRecord(ctx.storage, id).name;
      } catch {
        /* 连接已被彻底删除：标签退回 id */
      }
      return { key, kind: 'postgres' as const, label, openedAt: Number(row.opened_at) || 0 };
    }
    return { key, kind: 'sqlite' as const, label: key, openedAt: Number(row.opened_at) || 0 };
  });
}

/** 读最近执行的 SQL（新→旧）。 */
function listRecentQueries(ctx: PluginContext): Array<{ sql: string; at: number }> {
  const rows = ctx.storage.all(
    'SELECT sql, at FROM kvdb_recent_queries ORDER BY at DESC LIMIT ' + RECENT_QUERIES_MAX,
  );
  return rows.map((row) => ({ sql: String(row.sql ?? ''), at: Number(row.at) || 0 }));
}

/** changes / values 必须是非数组对象；其它形状按空对象处理（由驱动报「没有可更新的列」）。 */
function objectOf(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/**
 * 把 RPC 参数收成一个数据库目标。
 *
 * postgres 的连接参数从插件存储里解析（口令不经过客户端）；sqlite 走绝对路径。
 */
function targetOf(ctx: PluginContext, raw: unknown): DbTarget {
  const p = paramsOf(raw);
  const kind = String(p.kind || 'sqlite');
  if (kind === 'postgres') {
    const connectionId = String(p.connectionId || p.id || '').trim();
    if (!connectionId) throw new Error('缺少连接 id');
    const record = getConnectionRecord(ctx.storage, connectionId);
    return { kind: 'postgres', connectionId: record.id, config: configOf(record) };
  }
  const path = String(p.path || '').trim();
  if (!path) throw new Error('缺少数据库路径');
  return { kind: 'sqlite', path };
}

/** 目标定位键（写「最近」表用）。 */
function targetKey(target: DbTarget): string {
  return target.kind === 'postgres' ? `${PG_KEY_PREFIX}${target.connectionId}` : target.path;
}

export default definePlugin({
  id: PLUGIN_ID,
  version: '0.2.0',
  api: '^1',
  name: '数据库',
  description:
    '浏览、编辑与查询 SQLite 与 PostgreSQL：表 / 视图列表、可编辑数据网格、结构与 SQL 多结果集。',
  icon: 'database',
  order: 30,
  defaultEnabled: true,
  storageVersion: STORAGE_VERSION,
  migrateStorage,

  // 只提供侧栏页与 RPC：不往「新建任务」下拉塞入口。
  entries() {
    return [];
  },

  async buildDraft() {
    throw new Error('数据库插件通过侧栏页面与 RPC 工作，不生成任务草稿');
  },

  rpc: {
    /** 打开数据库并返回概览。 */
    async open(ctx, raw) {
      const target = targetOf(ctx, raw);
      return adapterOf(target.kind).open({ target });
    },

    /** 读取表 / 视图的一页数据。 */
    async rows(ctx, raw) {
      const p = paramsOf(raw);
      const target = targetOf(ctx, raw);
      return adapterOf(target.kind).rows({
        target,
        table: String(p.table || ''),
        limit: p.limit,
        offset: p.offset,
      });
    },

    /** 读取表 / 视图结构。 */
    async structure(ctx, raw) {
      const p = paramsOf(raw);
      const target = targetOf(ctx, raw);
      return adapterOf(target.kind).structure({ target, table: String(p.table || '') });
    },

    /** 按行身份更新一行（主键列与未知列由适配器忽略）。 */
    async rowUpdate(ctx, raw) {
      const p = paramsOf(raw);
      const target = targetOf(ctx, raw);
      return adapterOf(target.kind).rowUpdate({
        target,
        table: String(p.table || ''),
        rowid: p.rowid,
        changes: objectOf(p.changes),
      });
    },

    /** 插入一行。 */
    async rowInsert(ctx, raw) {
      const p = paramsOf(raw);
      const target = targetOf(ctx, raw);
      return adapterOf(target.kind).rowInsert({
        target,
        table: String(p.table || ''),
        values: objectOf(p.values),
      });
    },

    /** 按行身份删除一行。 */
    async rowDelete(ctx, raw) {
      const p = paramsOf(raw);
      const target = targetOf(ctx, raw);
      return adapterOf(target.kind).rowDelete({
        target,
        table: String(p.table || ''),
        rowid: p.rowid,
      });
    },

    /** 执行 SQL（默认只读；readOnly=false 才允许写）。 */
    async query(ctx, raw) {
      const p = paramsOf(raw);
      const target = targetOf(ctx, raw);
      return adapterOf(target.kind).query({
        target,
        sql: String(p.sql || ''),
        limit: p.limit,
        readOnly: p.readOnly !== false,
      });
    },

    /** 最近打开的目标。 */
    async recentsList(ctx) {
      return listRecentTargets(ctx);
    },

    /** 记录一次打开（按定位键 upsert）；返回最新列表。 */
    async recentsAdd(ctx, raw) {
      const target = targetOf(ctx, raw);
      const key = targetKey(target);
      ctx.storage.run(
        'INSERT INTO kvdb_recent_files(path, opened_at) VALUES (?, ?) ' +
          'ON CONFLICT(path) DO UPDATE SET opened_at = excluded.opened_at',
        [key, Date.now()],
      );
      ctx.storage.run(
        'DELETE FROM kvdb_recent_files WHERE path NOT IN ' +
          '(SELECT path FROM kvdb_recent_files ORDER BY opened_at DESC LIMIT ' + RECENT_FILES_MAX + ')',
      );
      return listRecentTargets(ctx);
    },

    /** 从最近列表移除。 */
    async recentsRemove(ctx, raw) {
      const p = paramsOf(raw);
      const key = String(p.key || p.path || '').trim();
      if (key) ctx.storage.run('DELETE FROM kvdb_recent_files WHERE path = ?', [key]);
      return listRecentTargets(ctx);
    },

    /** 最近执行的 SQL。 */
    async queryHistoryList(ctx) {
      return listRecentQueries(ctx);
    },

    /** 记录一条 SQL（按文本 upsert）；返回最新列表。 */
    async queryHistoryAdd(ctx, raw) {
      const p = paramsOf(raw);
      const sql = String(p.sql || '').trim();
      if (!sql) throw new Error('SQL 为空');
      ctx.storage.run(
        'INSERT INTO kvdb_recent_queries(sql, at) VALUES (?, ?) ' +
          'ON CONFLICT(sql) DO UPDATE SET at = excluded.at',
        [sql, Date.now()],
      );
      ctx.storage.run(
        'DELETE FROM kvdb_recent_queries WHERE sql NOT IN ' +
          '(SELECT sql FROM kvdb_recent_queries ORDER BY at DESC LIMIT ' + RECENT_QUERIES_MAX + ')',
      );
      return listRecentQueries(ctx);
    },

    /** 清空最近 SQL。 */
    async queryHistoryClear(ctx) {
      ctx.storage.run('DELETE FROM kvdb_recent_queries');
      return [];
    },

    // ── PostgreSQL 连接登记（低频：设置页用）────────────────────────────

    /** 已登记的连接（不含口令）。 */
    async connectionsList(ctx) {
      return listConnections(ctx.storage);
    },

    /** 回收箱里的连接。 */
    async connectionsTrash(ctx) {
      return listConnections(ctx.storage, { deleted: true });
    },

    /** 新增连接。 */
    async connectionsAdd(ctx, raw) {
      return addConnection(ctx.storage, paramsOf(raw));
    },

    /** 改连接。凭据变了就把旧连接池放掉，别拿旧口令继续连。 */
    async connectionsUpdate(ctx, raw) {
      const p = paramsOf(raw);
      const id = String(p.id || '').trim();
      if (!id) throw new Error('缺少连接 id');
      // 旧连接池要按**旧**参数放：连接池的键里含口令，改完再取就取不到旧池了。
      const before = getConnectionRecord(ctx.storage, id);
      const beforeKey = connectionFingerprint(ctx.storage, id);
      const view = updateConnection(ctx.storage, id, p);
      const afterKey = connectionFingerprint(ctx.storage, id);
      if (beforeKey && beforeKey !== afterKey) await closePool(configOf(before));
      return view;
    },

    /** 删除连接（软删，进回收箱）。软删不动凭据，池留着没关系（撤回后还要用）。 */
    async connectionsRemove(ctx, raw) {
      const p = paramsOf(raw);
      const id = String(p.id || '').trim();
      if (!id) throw new Error('缺少连接 id');
      return softDeleteConnection(ctx.storage, id);
    },

    /** 从回收箱撤回连接。 */
    async connectionsRestore(ctx, raw) {
      const p = paramsOf(raw);
      const id = String(p.id || '').trim();
      if (!id) throw new Error('缺少连接 id');
      return restoreConnection(ctx.storage, id);
    },

    /** 彻底删除连接（不可撤回）。 */
    async connectionsPurge(ctx, raw) {
      const p = paramsOf(raw);
      const id = String(p.id || '').trim();
      if (!id) throw new Error('缺少连接 id');
      const record = getConnectionRecord(ctx.storage, id);
      purgeConnection(ctx.storage, id);
      await closePool(configOf(record));
      return listConnections(ctx.storage, { deleted: true });
    },

    /** 按给定顺序重排连接（拖拽手柄）。 */
    async connectionsReorder(ctx, raw) {
      const p = paramsOf(raw);
      return reorderConnections(ctx.storage, p.ids);
    },

    /** 测试连接（只跑一句 SELECT）。 */
    async connectionsTest(ctx, raw) {
      const p = paramsOf(raw);
      const id = String(p.id || '').trim();
      if (id) {
        const record = getConnectionRecord(ctx.storage, id);
        return testPostgresConnection(configOf(record));
      }
      // 没给 id：用表单里的参数直接试（还没登记也能测），不落库。
      return testPostgresConnection(configFromParams(p));
    },

    /**
     * 解析一条连接串（不回传口令）。
     *
     * 界面拿它把「主机 / 端口 / 用户 / 库名 / schema / SSL / 时区 …」填进表单，
     * 口令留在服务端：连接串保存后，界面再也看不到原文里的口令。
     */
    async connectionsParseLink(ctx, raw) {
      const p = paramsOf(raw);
      const link = String(p.link || '').trim();
      if (!link) throw new Error('连接串为空');
      const parts = parsePgLink(link);
      return {
        host: parts.host,
        port: parts.port,
        user: parts.user,
        database: parts.database,
        schema: parts.schema,
        ssl: parts.ssl,
        timezone: parts.timezone,
        connectTimeoutMs: parts.connectTimeoutMs,
        applicationName: parts.applicationName,
        /** 连接串里有没有口令（只说有没有，不给内容）。 */
        hasPassword: !!parts.password,
        /** 认识但不生效的参数名：告诉用户，别让它悄悄消失。 */
        unknown: parts.unknown,
        /** 脱敏后的连接串（可回填表单）。 */
        masked: maskPgLink(link),
      };
    },

    /**
     * 服务器上的 schema 清单。
     *
     * 连接登记页用它给用户挑：schema 填错（比如把库名填进去）是「连上了却
     * 一张表都没有」的头号原因，界面能列出真实 schema 就不会填错。
     */
    async connectionsSchemas(ctx, raw) {
      const p = paramsOf(raw);
      const id = String(p.id || '').trim();
      const cfg = id ? configOf(getConnectionRecord(ctx.storage, id)) : configFromParams(p);
      const schemas = await listSchemasOf(cfg);
      return schemas.map((item) => ({
        name: item.name,
        tables: item.tables,
        views: item.views,
        system: item.system,
      }));
    },

    // ── 数据源顺序（入口页 / 设置页拖拽）────────────────────────────────

    /** 当前数据源顺序。 */
    async targetsOrder(ctx) {
      return listOrder(ctx.storage);
    },

    /** 写入完整顺序（入口页拖拽）。 */
    async targetsReorder(ctx, raw) {
      const p = paramsOf(raw);
      const keys = Array.isArray(p.keys) ? p.keys.map((k: unknown) => String(k)) : [];
      return setOrder(ctx.storage, keys);
    },

    /** 只在原有槽位内重排这几个键（设置页拖 PostgreSQL 连接）。 */
    async targetsReorderWithin(ctx, raw) {
      const p = paramsOf(raw);
      const keys = Array.isArray(p.keys) ? p.keys.map((k: unknown) => String(k)) : [];
      return reorderWithin(ctx.storage, keys);
    },
  },
});
