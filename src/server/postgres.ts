// PostgreSQL 适配器底层实现：概览、分页读行、结构、行级增删改、多语句 SQL。
//
// 连接池 / 借连接 / 值归一 在 pg-core.ts；目录查询与 DDL 重建在 pg-catalog.ts。
// 这里只写「怎么用它们」，并保留原来的导出名——适配器层与本文件之外的引用不用改。
import type { PoolClient, QueryResult } from 'pg';
import { splitSqlStatements } from './sql-split.js';
import type {
  DbOverview,
  DbQueryResult,
  DbRowChange,
  DbStatementResult,
  DbTableInfo,
  DbTablePage,
  DbTableStructure,
  PgConnectionConfig,
} from './adapters/types.js';
import {
  bindValue,
  errMsg,
  identityOf,
  normalizeRow,
  parseIdentity,
  PG_MAX_LIMIT,
  PG_MAX_QUERY_LIMIT,
  PG_PAGE_SIZE,
  pgLabel,
  quoteIdent,
  withClient,
} from './pg-core.js';
import {
  columnsOf,
  columnsOfMany,
  countOf,
  countsOfMany,
  ddlOf,
  foreignKeysOf,
  indexesOf,
  listRelations,
  listSchemas,
  quoteRel,
  resolveRelation,
} from './pg-catalog.js';
import type { SchemaInfo } from './pg-catalog.js';

// 适配器层 / connections 层原来直接从这里拿的东西，继续从这里转出去。
export {
  closeAllPools,
  closePool,
  PG_COUNT_TIMEOUT_MS,
  PG_MAX_LIMIT,
  PG_MAX_QUERY_LIMIT,
  PG_PAGE_SIZE,
  pgLabel,
  quoteIdent,
} from './pg-core.js';
export { listRelations, resolveRelation, columnsOf, listSchemas } from './pg-catalog.js';
export type { SchemaInfo } from './pg-catalog.js';

/** 读一个 PostgreSQL 库的表 / 视图概览。 */
export async function inspectPostgres(cfg: PgConnectionConfig): Promise<DbOverview> {
  return withClient(cfg, async (client) => {
    await assertSchemaExists(client, cfg.schema);
    const rels = await listRelations(client, cfg);
    // 列与行数都批量取：逐表查的话，表一多光往返就能拖到十几秒，
    // 界面上表现是「加载半天，然后一张表都没有」—— 用户会以为库里没东西。
    const columns = await columnsOfMany(client, rels);
    const counts = await countsOfMany(client, rels);
    const tables: DbTableInfo[] = [];
    const views: DbTableInfo[] = [];
    for (const rel of rels) {
      const item: DbTableInfo = { name: rel.display, type: rel.type, count: 0, columns: [], rowid: false };
      try {
        const cols = columns.get(rel.oid) || [];
        item.columns = cols;
        item.rowid = rel.type === 'table' && cols.some((c) => c.pk);
        const counted = counts.get(rel.oid);
        if (counted) {
          item.count = counted.count;
          if (counted.error) item.error = counted.error;
        }
      } catch (e) {
        item.error = errMsg(e);
      }
      (rel.type === 'view' ? views : tables).push(item);
    }
    return {
      target: pgLabel(cfg),
      kind: 'postgres',
      schema: cfg.schema,
      size: 0,
      userVersion: 0,
      tables,
      views,
    };
  });
}

/**
 * 确认连接配置里的 schema 在服务器上真的存在。
 *
 * 不存在就直接抛错，并把服务器上**有的** schema 名字一并报出来。
 * 原来这里是静默的：schema 填错（比如把库名填进 schema 框）时，
 * 目录查询返回空集，界面上只显示「0 表 · 0 视图」—— 用户无从判断是库空
 * 还是填错了。现在填错会当场说清「这个 schema 没有，服务器上有这些」。
 */
export async function assertSchemaExists(client: PoolClient, schema: string): Promise<void> {
  const name = String(schema || '').trim();
  if (!name) throw new Error('没有填 schema');
  const schemas = await listSchemas(client);
  if (schemas.some((s) => s.name === name)) return;
  const usable = schemas.filter((s) => !s.system).map((s) => s.name);
  throw new Error(
    `schema「${name}」在服务器上不存在。` +
      `服务器上的 schema：${usable.length ? usable.join('、') : '（一个都没有）'}。` +
      '请到「连接设置」里把 schema 改成上面这些之一。',
  );
}

/** 服务器上的 schema 清单（连接登记页用）。 */
export async function listSchemasOf(cfg: PgConnectionConfig): Promise<SchemaInfo[]> {
  return withClient(cfg, async (client) => listSchemas(client));
}

/** 读取一张表 / 视图的一页数据。 */
export async function readPostgresTable(
  cfg: PgConnectionConfig,
  input: { table: string; limit?: number; offset?: number },
): Promise<DbTablePage> {
  const limit = Math.min(Math.max(Number(input?.limit) || PG_PAGE_SIZE, 1), PG_MAX_LIMIT);
  const offset = Math.max(Number(input?.offset) || 0, 0);
  return withClient(cfg, async (client) => {
    const rel = await resolveRelation(client, cfg, input?.table);
    const { columns } = await columnsOf(client, rel);
    const pkColumns = columns.filter((c) => c.pk).map((c) => c.name);
    const counted = await countOf(client, rel);
    // 分页要有确定顺序：没有 ORDER BY 时 PG 不保证跨页稳定，翻页会重复 / 漏行。
    const orderBy = pkColumns.length ? ` ORDER BY ${pkColumns.map(quoteIdent).join(', ')}` : '';
    const res = await client.query<Record<string, unknown>>(
      `SELECT * FROM ${quoteRel(rel)}${orderBy} LIMIT $1 OFFSET $2`,
      [limit, offset],
    );
    const rows = res.rows.map((raw) => {
      const row = normalizeRow(raw);
      if (pkColumns.length) row.__rowid__ = identityOf(pkColumns, row);
      return row;
    });
    return {
      target: pgLabel(cfg),
      kind: 'postgres',
      table: rel.display,
      type: rel.type,
      count: counted.count,
      columns,
      rowid: pkColumns.length > 0,
      editable: rel.type === 'table' && pkColumns.length > 0,
      rows,
      limit,
      offset,
    };
  });
}

/** 读取一张表 / 视图的结构。 */
export async function readPostgresStructure(
  cfg: PgConnectionConfig,
  input: { table: string },
): Promise<DbTableStructure> {
  return withClient(cfg, async (client) => {
    const rel = await resolveRelation(client, cfg, input?.table);
    const { columns } = await columnsOf(client, rel);
    const indexes = rel.type === 'table' ? await indexesOf(client, rel) : [];
    const foreignKeys = rel.type === 'table' ? await foreignKeysOf(client, rel) : [];
    const sql = await ddlOf(client, rel, columns);
    return { target: pgLabel(cfg), kind: 'postgres', table: rel.display, type: rel.type, sql, columns, indexes, foreignKeys };
  });
}

/** 更新一行：按主键定位，主键列与未知列忽略。 */
export async function updatePostgresRow(
  cfg: PgConnectionConfig,
  input: { table: string; rowid: string | number; changes: Record<string, unknown> },
): Promise<DbRowChange> {
  return withClient(cfg, async (client) => {
    const rel = await resolveRelation(client, cfg, input?.table);
    if (rel.type !== 'table') throw new Error(`视图是只读的：${rel.display}`);
    const { columns } = await columnsOf(client, rel);
    const pkColumns = columns.filter((c) => c.pk).map((c) => c.name);
    if (!pkColumns.length) throw new Error(`这张表没有主键，暂不支持行编辑：${rel.display}`);
    const typeOf = new Map(columns.map((c) => [c.name, c.type]));
    const entries = Object.entries(input?.changes || {}).filter(
      ([col, v]) => columns.some((c) => c.name === col) && !pkColumns.includes(col) && v !== undefined,
    );
    if (!entries.length) throw new Error('没有可更新的列（主键列不允许直接改）');
    const identity = parseIdentity(input?.rowid, pkColumns);
    const sets = entries.map(([col], i) => `${quoteIdent(col)} = $${i + 1}`).join(', ');
    const where = pkColumns.map((col, i) => `${quoteIdent(col)} = $${entries.length + i + 1}`).join(' AND ');
    const params = [
      ...entries.map(([col, v]) => bindValue(v, typeOf.get(col) || '')),
      ...pkColumns.map((col) => bindValue(identity[col], typeOf.get(col) || '')),
    ];
    const res = await client.query(
      `UPDATE ${quoteRel(rel)} SET ${sets} WHERE ${where} RETURNING ${pkColumns.map(quoteIdent).join(', ')}`,
      params,
    );
    return { table: rel.display, changed: res.rowCount ?? 0 };
  });
}

/** 插入一行：值的列必须在表里（未知列忽略），至少一列。 */
export async function insertPostgresRow(
  cfg: PgConnectionConfig,
  input: { table: string; values: Record<string, unknown> },
): Promise<DbRowChange> {
  return withClient(cfg, async (client) => {
    const rel = await resolveRelation(client, cfg, input?.table);
    if (rel.type !== 'table') throw new Error(`视图是只读的：${rel.display}`);
    const { columns, identityAlways } = await columnsOf(client, rel);
    const pkColumns = columns.filter((c) => c.pk).map((c) => c.name);
    const typeOf = new Map(columns.map((c) => [c.name, c.type]));
    // 生成列（GENERATED ALWAYS AS ... STORED）不能给值：撤回删除时整行回插会带上它们。
    const generated = new Set(columns.filter((c) => c.generated).map((c) => c.name));
    const entries = Object.entries(input?.values || {}).filter(
      ([col, v]) => columns.some((c) => c.name === col) && !generated.has(col) && v !== undefined,
    );
    if (!entries.length) throw new Error('至少填一列再插入');
    const names = entries.map(([col]) => quoteIdent(col)).join(', ');
    const marks = entries.map((_, i) => `$${i + 1}`).join(', ');
    const params = entries.map(([col, v]) => bindValue(v, typeOf.get(col) || ''));
    // GENERATED ALWAYS AS IDENTITY：显式给 id（如「撤回删除」重插）需要 OVERRIDING SYSTEM VALUE；
    // 没给 id 时不加，让序列自己取值。
    const overriding = identityAlways && columns.some((c) => c.name in (input?.values || {})) ? 'OVERRIDING SYSTEM VALUE' : '';
    const returning = pkColumns.length ? ` RETURNING ${pkColumns.map(quoteIdent).join(', ')}` : '';
    const res = await client.query<Record<string, unknown>>(
      `INSERT INTO ${quoteRel(rel)} (${names}) ${overriding} VALUES (${marks})${returning}`,
      params,
    );
    const out: DbRowChange = { table: rel.display, changed: res.rowCount ?? 0 };
    if (pkColumns.length && res.rows[0]) out.rowid = identityOf(pkColumns, normalizeRow(res.rows[0]));
    return out;
  });
}

/** 按主键删除一行。 */
export async function deletePostgresRow(
  cfg: PgConnectionConfig,
  input: { table: string; rowid: string | number },
): Promise<DbRowChange> {
  return withClient(cfg, async (client) => {
    const rel = await resolveRelation(client, cfg, input?.table);
    if (rel.type !== 'table') throw new Error(`视图是只读的：${rel.display}`);
    const { columns } = await columnsOf(client, rel);
    const pkColumns = columns.filter((c) => c.pk).map((c) => c.name);
    if (!pkColumns.length) throw new Error(`这张表没有主键，暂不支持行编辑：${rel.display}`);
    const typeOf = new Map(columns.map((c) => [c.name, c.type]));
    const identity = parseIdentity(input?.rowid, pkColumns);
    const where = pkColumns.map((col, i) => `${quoteIdent(col)} = $${i + 1}`).join(' AND ');
    const params = pkColumns.map((col) => bindValue(identity[col], typeOf.get(col) || ''));
    const res = await client.query(`DELETE FROM ${quoteRel(rel)} WHERE ${where}`, params);
    return { table: rel.display, changed: res.rowCount ?? 0 };
  });
}

/** 能结束事务控制的语句：只读模式下遇到它们直接拒，别让 COMMIT 把只读事务关掉。 */
const TX_CONTROL_RE = /^\s*(COMMIT|END|ROLLBACK|ABORT|START\s+TRANSACTION|BEGIN|SAVEPOINT|RELEASE|SET\s+TRANSACTION)\b/i;

/**
 * 执行任意 SQL（多语句）。默认只读事务；readOnly=false 才开写事务。
 * 单条语句失败即停止后续语句，并把错误放进该条结果。
 */
export async function runPostgresQuery(
  cfg: PgConnectionConfig,
  input: { sql: string; limit?: number; readOnly?: boolean },
): Promise<DbQueryResult> {
  const sql = String(input?.sql || '').trim();
  if (!sql) throw new Error('SQL 为空');
  const limit = Math.min(Math.max(Number(input?.limit) || PG_PAGE_SIZE, 1), PG_MAX_QUERY_LIMIT);
  const readOnly = input?.readOnly !== false;
  const started = Date.now();
  const statements: DbStatementResult[] = [];
  return withClient(cfg, async (client) => {
    try {
      // 真正的只读兜底：不是靠正则拦关键字，而是开一个只读事务。
      await client.query(readOnly ? 'BEGIN READ ONLY' : 'BEGIN');
      for (const one of splitSqlStatements(sql, { dollarQuotes: true })) {
        const item: DbStatementResult = {
          sql: one,
          kind: 'rows',
          columns: [],
          rows: [],
          truncated: false,
          changes: 0,
          lastInsertRowid: null,
          error: '',
        };
        try {
          // 只读模式下事务控制语句直接拒：它们会让后面的语句跑到自动提交里。
          if (readOnly && TX_CONTROL_RE.test(one)) {
            throw new Error('只读模式下不允许事务控制语句（COMMIT / ROLLBACK / BEGIN / SET TRANSACTION）');
          }
          const res = await client.query(one);
          const results = (Array.isArray(res) ? res : [res]).filter(Boolean) as QueryResult[];
          const last = results[results.length - 1];
          const withFields = results.filter((r) => r.fields && r.fields.length);
          if (withFields.length) {
            item.kind = 'rows';
            const fields = withFields[withFields.length - 1]!.fields;
            item.columns = fields.map((f) => String(f.name));
            const all: Record<string, unknown>[] = [];
            for (const r of withFields) for (const row of r.rows) all.push(normalizeRow(row));
            item.rows = all.slice(0, limit);
            item.truncated = all.length > limit;
          } else {
            item.kind = 'change';
            item.changes = last?.rowCount ?? 0;
          }
        } catch (e) {
          item.error = errMsg(e);
          statements.push(item);
          break;
        }
        statements.push(item);
      }
      return { target: pgLabel(cfg), kind: 'postgres', readOnly, statements, elapsedMs: Date.now() - started };
    } finally {
      // 只读事务一律回滚；写模式提交（否则「执行了」等于没执行）。
      // 语句里有错就整体回滚：别把半截写入留下。
      const failed = statements.some((item) => item.error);
      const end = readOnly || failed ? 'ROLLBACK' : 'COMMIT';
      try {
        await client.query(end);
      } catch {
        /* ignore */
      }
    }
  }, { retry: readOnly });
}

/** 连通性测试：只跑一句 SELECT，不动数据。 */
export async function testPostgresConnection(cfg: PgConnectionConfig): Promise<{ ok: boolean; message: string }> {
  try {
    return await withClient(cfg, async (client) => {
      const res = await client.query<{ n: number }>('SELECT 1 AS n');
      const base = `连接成功（SELECT 1 → ${String(res.rows[0]?.n ?? 1)}）`;
      // 连得上但 schema 填错，是最常见的一种「配好了却看不到表」：
      // 连接本身没问题，所以仍算成功，但把问题说清楚。
      try {
        await assertSchemaExists(client, cfg.schema);
      } catch (e) {
        return { ok: true, message: `${base}；但 ${errMsg(e)}` };
      }
      return { ok: true, message: `${base}；schema「${cfg.schema}」可用` };
    });
  } catch (e) {
    return { ok: false, message: errMsg(e) };
  }
}
