// nx-kv-db 服务端：只提供侧栏「数据库」页 + RPC，不注册任务草稿入口。
//
// 能力全部委托给适配器（本期 SQLite）；插件自有存储只记录「最近打开的文件」与
// 「最近执行的 SQL」，用于页面回填，不碰用户数据库。
import { definePlugin, paramsOf } from 'nx-kv/plugin-sdk';
import type { PluginContext, PluginDb } from 'nx-kv/plugin-sdk';
import { adapterOf } from './adapters/index.js';

export const PLUGIN_ID = 'db';
export const STORAGE_VERSION = 1;

/** 最近文件 / 最近 SQL 的保留条数。 */
const RECENT_FILES_MAX = 20;
const RECENT_QUERIES_MAX = 50;

/** 建插件自有表（首次激活时由宿主调用）。 */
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
  return STORAGE_VERSION;
}

interface RecentFileView {
  path: string;
  openedAt: number;
}

interface RecentQueryView {
  sql: string;
  at: number;
}

/** 读最近打开的文件（新→旧）。 */
function listRecentFiles(ctx: PluginContext): RecentFileView[] {
  const rows = ctx.storage.all(
    'SELECT path, opened_at FROM kvdb_recent_files ORDER BY opened_at DESC LIMIT ' + RECENT_FILES_MAX,
  );
  return rows.map((row) => ({ path: String(row.path ?? ''), openedAt: Number(row.opened_at) || 0 }));
}

/** 读最近执行的 SQL（新→旧）。 */
function listRecentQueries(ctx: PluginContext): RecentQueryView[] {
  const rows = ctx.storage.all(
    'SELECT sql, at FROM kvdb_recent_queries ORDER BY at DESC LIMIT ' + RECENT_QUERIES_MAX,
  );
  return rows.map((row) => ({ sql: String(row.sql ?? ''), at: Number(row.at) || 0 }));
}

/** changes / values 必须是非数组对象；其它形状按空对象处理（由驱动报「没有可更新的列」）。 */
function objectOf(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

export default definePlugin({
  id: PLUGIN_ID,
  version: '0.1.2',
  api: '^1',
  name: '数据库',
  description: '浏览、编辑与查询本机 SQLite 数据库：表 / 视图列表、可编辑数据网格、结构与 SQL 多结果集。',
  icon: 'database',
  order: 40,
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
    /** 当前应用库路径（宿主库文件），用于「打开当前应用库」。 */
    async defaultPath(ctx) {
      return ctx.storage?.path || '';
    },

    /** 打开数据库并返回概览。 */
    async open(_ctx, raw) {
      const p = paramsOf(raw);
      return adapterOf(p.kind).open({ path: p.path });
    },

    /** 读取表 / 视图的一页数据。 */
    async rows(_ctx, raw) {
      const p = paramsOf(raw);
      return adapterOf(p.kind).rows({
        path: p.path,
        table: String(p.table || ''),
        limit: p.limit,
        offset: p.offset,
      });
    },

    /** 读取表 / 视图结构。 */
    async structure(_ctx, raw) {
      const p = paramsOf(raw);
      return adapterOf(p.kind).structure({ path: p.path, table: String(p.table || '') });
    },

    /** 按 rowid 更新一行（主键列与未知列由适配器忽略）。 */
    async rowUpdate(_ctx, raw) {
      const p = paramsOf(raw);
      return adapterOf(p.kind).rowUpdate({
        path: p.path,
        table: String(p.table || ''),
        rowid: Number(p.rowid),
        changes: objectOf(p.changes),
      });
    },

    /** 插入一行。 */
    async rowInsert(_ctx, raw) {
      const p = paramsOf(raw);
      return adapterOf(p.kind).rowInsert({
        path: p.path,
        table: String(p.table || ''),
        values: objectOf(p.values),
      });
    },

    /** 按 rowid 删除一行。 */
    async rowDelete(_ctx, raw) {
      const p = paramsOf(raw);
      return adapterOf(p.kind).rowDelete({
        path: p.path,
        table: String(p.table || ''),
        rowid: Number(p.rowid),
      });
    },

    /** 执行 SQL（默认只读；readOnly=false 才允许写）。 */
    async query(_ctx, raw) {
      const p = paramsOf(raw);
      return adapterOf(p.kind).query({
        path: p.path,
        sql: String(p.sql || ''),
        limit: p.limit,
        readOnly: p.readOnly !== false,
      });
    },

    /** 最近打开的文件。 */
    async recentsList(ctx) {
      return listRecentFiles(ctx);
    },

    /** 记录一次打开（按 path upsert）；返回最新列表。 */
    async recentsAdd(ctx, raw) {
      const p = paramsOf(raw);
      const path = String(p.path || '').trim();
      if (!path) throw new Error('缺少数据库路径');
      ctx.storage.run(
        'INSERT INTO kvdb_recent_files(path, opened_at) VALUES (?, ?) ' +
          'ON CONFLICT(path) DO UPDATE SET opened_at = excluded.opened_at',
        [path, Date.now()],
      );
      ctx.storage.run(
        'DELETE FROM kvdb_recent_files WHERE path NOT IN ' +
          '(SELECT path FROM kvdb_recent_files ORDER BY opened_at DESC LIMIT ' + RECENT_FILES_MAX + ')',
      );
      return listRecentFiles(ctx);
    },

    /** 从最近列表移除。 */
    async recentsRemove(ctx, raw) {
      const p = paramsOf(raw);
      const path = String(p.path || '').trim();
      if (path) ctx.storage.run('DELETE FROM kvdb_recent_files WHERE path = ?', [path]);
      return listRecentFiles(ctx);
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
  },
});
