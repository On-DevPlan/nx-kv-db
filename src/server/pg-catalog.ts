// PostgreSQL 目录（catalog）查询：关系定位、列、主键、索引、外键与 DDL 近似重建。
//
// 所有 SQL 都先查 pg_class / pg_attribute / pg_index / pg_constraint 拿到
// 真实存在的名字，再交给 quoting 拼语句；不拿用户输入直接当标识符。
import type { PoolClient } from 'pg';
import type { DbColumnInfo, DbTableStructure, PgConnectionConfig } from './adapters/types.js';
import { errMsg, PG_COUNT_CHUNK_SIZE, PG_COUNT_TIMEOUT_MS, quoteIdent } from './pg-core.js';

/** 一个关系（表 / 视图）在目录里的定位。 */
export interface Relation {
  schema: string;
  name: string;
  /** 展示名：`schema.name`。 */
  display: string;
  type: 'table' | 'view';
  oid: number;
}

/** 限定名转义：`schema`.`table`。 */
export function quoteRel(rel: Relation): string {
  return `${quoteIdent(rel.schema)}.${quoteIdent(rel.name)}`;
}

/** 一个 schema 的概要。 */
export interface SchemaInfo {
  name: string;
  /** 表（relkind = r / p）。 */
  tables: number;
  /** 视图（relkind = v / m）。 */
  views: number;
  /** 系统 schema（pg_catalog / information_schema / pg_toast / 临时 schema）。 */
  system: boolean;
}

/** 系统 schema：不是用户放表的地方，列表里只当背景。 */
function isSystemSchema(name: string): boolean {
  return (
    name === 'pg_catalog' ||
    name === 'information_schema' ||
    name.startsWith('pg_toast') ||
    name.startsWith('pg_temp')
  );
}

/**
 * 服务器上的 schema 清单（带表 / 视图数量）。
 *
 * 用途有两个：连接登记页给用户挑（别把库名当 schema 填进去）；
 * 以及打开库时发现填的 schema 根本不存在 —— 直接报出「服务器上有哪些」，
 * 而不是让用户面对「0 表 · 0 视图」猜哪里错了。
 */
export async function listSchemas(client: PoolClient): Promise<SchemaInfo[]> {
  const rows = await client.query<{ name: string; tables: string; views: string }>(
    `SELECT n.nspname AS name,
            count(c.oid) FILTER (WHERE c.relkind IN ('r','p')) AS tables,
            count(c.oid) FILTER (WHERE c.relkind IN ('v','m')) AS views
       FROM pg_namespace n
       LEFT JOIN pg_class c ON c.relnamespace = n.oid
      GROUP BY n.nspname
      ORDER BY n.nspname`,
  );
  return rows.rows.map((r) => ({
    name: String(r.name),
    tables: Number(r.tables) || 0,
    views: Number(r.views) || 0,
    system: isSystemSchema(String(r.name)),
  }));
}

/** 关系目录（只取连接配置的 schema 下的表 / 视图）。 */
export async function listRelations(client: PoolClient, cfg: PgConnectionConfig): Promise<Relation[]> {
  const rows = await client.query<{ schema: string; name: string; kind: string; oid: number }>(
    `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind, c.oid AS oid
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p','v','m')
        AND n.nspname = $1
      ORDER BY c.relname`,
    [cfg.schema],
  );
  return rows.rows.map((r) => ({
    schema: r.schema,
    name: r.name,
    display: `${r.schema}.${r.name}`,
    type: r.kind === 'v' || r.kind === 'm' ? 'view' : 'table',
    oid: Number(r.oid),
  }));
}

/** 在目录里定位一个关系：先按限定名精确匹配，再按裸名匹配（都在配置的 schema 内）。 */
export async function resolveRelation(
  client: PoolClient,
  cfg: PgConnectionConfig,
  wanted: string,
): Promise<Relation> {
  const name = String(wanted || '').trim();
  if (!name) throw new Error('缺少表名');
  const all = await listRelations(client, cfg);
  const exact = all.find((r) => r.display === name);
  if (exact) return exact;
  const bare = all.find((r) => r.name === name);
  if (bare) return bare;
  throw new Error(`数据库里没有表 / 视图：${name}`);
}

/** 主键列（行身份用它）。 */
export async function primaryKeyColumns(client: PoolClient, oid: number): Promise<string[]> {
  const rows = await client.query<{ name: string }>(
    `SELECT a.attname AS name
       FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
      WHERE i.indrelid = $1 AND i.indisprimary
      ORDER BY a.attnum`,
    [oid],
  );
  return rows.rows.map((r) => String(r.name));
}

/** 列信息（pg_attribute）。 */
export async function columnsOf(
  client: PoolClient,
  rel: Relation,
): Promise<{ columns: DbColumnInfo[]; identityAlways: boolean }> {
  const rows = await client.query<{
    name: string;
    cid: number;
    type: string;
    not_null: boolean;
    default_value: string | null;
    identity: string | null;
    generated: string;
  }>(
    `SELECT a.attname AS name,
            a.attnum AS cid,
            format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS not_null,
            pg_get_expr(d.adbin, d.adrelid) AS default_value,
            a.attidentity AS identity,
            a.attgenerated AS generated
       FROM pg_attribute a
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [rel.oid],
  );
  const pk = await primaryKeyColumns(client, rel.oid);
  const columns = rows.rows.map((r) => ({
    cid: Number(r.cid) || 0,
    name: String(r.name),
    type: String(r.type || ''),
    notNull: !!r.not_null,
    pk: pk.includes(String(r.name)),
    defaultValue: r.default_value === null || r.default_value === undefined ? null : String(r.default_value),
    generated: !!r.generated,
  }));
  // GENERATED ALWAYS AS IDENTITY 的列不给显式值，否则插入直接报错（撤回删除后重插也会踩）。
  const identityAlways = rows.rows.some((r) => r.identity === 'a');
  return { columns, identityAlways };
}

/**
 * 一次拿完一批关系的列信息（概览用）。
 *
 * 为什么要有这个：概览要列出**整个 schema** 的表，逐表查列就是 N×2 次往返。
 * 表一多（几十张），光是往返就把「打开数据库」拖到十几秒 —— 界面上表现是
 * 「加载半天，然后一张表都没有」，用户以为库是空的。
 *
 * 一次查询把整批列捞回来，主键用 EXISTS 判（与 primaryKeyColumns 的判据一致，
 * 复合主键也对得上）。
 */
export async function columnsOfMany(
  client: PoolClient,
  rels: Relation[],
): Promise<Map<number, DbColumnInfo[]>> {
  const out = new Map<number, DbColumnInfo[]>();
  if (!rels.length) return out;
  const rows = await client.query<{
    relid: number;
    name: string;
    cid: number;
    type: string;
    not_null: boolean;
    default_value: string | null;
    generated: string;
    is_pk: boolean;
  }>(
    `SELECT a.attrelid::int AS relid,
            a.attname AS name,
            a.attnum AS cid,
            format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS not_null,
            pg_get_expr(d.adbin, d.adrelid) AS default_value,
            a.attgenerated AS generated,
            EXISTS (SELECT 1 FROM pg_index i
                     WHERE i.indrelid = a.attrelid AND i.indisprimary
                       AND a.attnum = ANY(i.indkey)) AS is_pk
       FROM pg_attribute a
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = ANY($1::oid[]) AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attrelid, a.attnum`,
    [rels.map((r) => r.oid)],
  );
  for (const r of rows.rows) {
    const oid = Number(r.relid);
    const list = out.get(oid) || [];
    list.push({
      cid: Number(r.cid) || 0,
      name: String(r.name),
      type: String(r.type || ''),
      notNull: !!r.not_null,
      pk: !!r.is_pk,
      defaultValue: r.default_value === null || r.default_value === undefined ? null : String(r.default_value),
      generated: !!r.generated,
    });
    out.set(oid, list);
  }
  return out;
}

/**
 * 批量统计行数（概览用）：一批表一条语句查完。
 *
 * 与逐表 count(*) 的差别只有一个：往返次数。逐表查 50 张表是 200 次往返，
 * 远程库上光往返就要十几秒；合成一条语句（UNION ALL）只要一次。
 *
 * 代价是「一张表慢 / 一张表报错」会连累整批。所以：
 *   - 整批放在事务里，statement_timeout 兜底；
 *   - 整批失败就退回逐表 countOf（各自有独立超时与独立报错）。
 *
 * 也就是说：正常路径快，异常路径跟以前一样能看出是哪张表出的问题。
 */
export async function countsOfMany(
  client: PoolClient,
  rels: Relation[],
): Promise<Map<number, { count: number; error?: string }>> {
  const out = new Map<number, { count: number; error?: string }>();
  if (!rels.length) return out;
  for (let i = 0; i < rels.length; i += PG_COUNT_CHUNK_SIZE) {
    const chunk = rels.slice(i, i + PG_COUNT_CHUNK_SIZE);
    const counted = await countChunk(client, chunk);
    for (const [oid, value] of counted) out.set(oid, value);
  }
  return out;
}

/** 一批表用一条语句统计。 */
async function countChunk(
  client: PoolClient,
  chunk: Relation[],
): Promise<Map<number, { count: number; error?: string }>> {
  const out = new Map<number, { count: number; error?: string }>();
  // 序号是语句里写死的整数（不是用户输入），用来把结果对回表。
  const sql =
    chunk.map((rel, i) => `SELECT ${i} AS i, count(*)::bigint AS n FROM ${quoteRel(rel)}`).join(' UNION ALL ');
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${PG_COUNT_TIMEOUT_MS}`);
    const res = await client.query<{ i: number; n: string }>(sql);
    await client.query('COMMIT');
    for (const r of res.rows) {
      const rel = chunk[Number(r.i)];
      if (rel) out.set(rel.oid, { count: Number(r.n) || 0 });
    }
    return out;
  } catch {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    // 整批失败（多半是某张表太慢 / 权限不足）：退回逐表统计，
    // 这样慢的那张表只是它自己报错，不会把整批的数都拖没。
    for (const rel of chunk) {
      const one = await countOf(client, rel);
      out.set(rel.oid, one.error ? { count: one.count, error: one.error } : { count: one.count });
    }
    return out;
  }
}

/** 行数统计：超时 / 权限不足都只填 error，不让整个概览失败。 */
export async function countOf(
  client: PoolClient,
  rel: Relation,
): Promise<{ count: number; error?: string }> {
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${PG_COUNT_TIMEOUT_MS}`);
    const res = await client.query<{ n: string }>(`SELECT count(*)::bigint AS n FROM ${quoteRel(rel)}`);
    await client.query('COMMIT');
    return { count: Number(res.rows[0]?.n ?? 0) };
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    return { count: 0, error: errMsg(e) };
  }
}

/** 外键（composite 外键只取第一列，UI 上够用）。 */
export async function foreignKeysOf(
  client: PoolClient,
  rel: Relation,
): Promise<DbTableStructure['foreignKeys']> {
  const rows = await client.query<{
    from_col: string;
    ref_schema: string;
    ref_table: string;
    to_col: string;
    on_update: string;
    on_delete: string;
  }>(
    `SELECT (SELECT a.attname FROM pg_attribute a
                WHERE a.attrelid = con.conrelid AND a.attnum = con.conkey[1]) AS from_col,
            fn.nspname AS ref_schema,
            fr.relname AS ref_table,
            (SELECT a.attname FROM pg_attribute a
                WHERE a.attrelid = con.confrelid AND a.attnum = con.confkey[1]) AS to_col,
            con.confupdtype AS on_update,
            con.confdeltype AS on_delete
       FROM pg_constraint con
       JOIN pg_class fr ON fr.oid = con.confrelid
       JOIN pg_namespace fn ON fn.oid = fr.relnamespace
      WHERE con.conrelid = $1 AND con.contype = 'f'`,
    [rel.oid],
  );
  const acts: Record<string, string> = {
    a: 'NO ACTION',
    r: 'RESTRICT',
    c: 'CASCADE',
    n: 'SET NULL',
    d: 'SET DEFAULT',
  };
  return rows.rows.map((r) => ({
    from: String(r.from_col || ''),
    table: `${r.ref_schema}.${r.ref_table}`,
    to: String(r.to_col || ''),
    onUpdate: acts[String(r.on_update)] || 'NO ACTION',
    onDelete: acts[String(r.on_delete)] || 'NO ACTION',
  }));
}

/** 索引。 */
export async function indexesOf(
  client: PoolClient,
  rel: Relation,
): Promise<DbTableStructure['indexes']> {
  const rows = await client.query<{ name: string; is_unique: boolean; sql: string; cols: string[] | null }>(
    `SELECT ic.relname AS name,
            ix.indisunique AS is_unique,
            pg_get_indexdef(ix.indexrelid) AS sql,
            ARRAY(SELECT pg_get_indexdef(ix.indexrelid, k, true)
                    FROM generate_subscripts(ix.indkey, 1) AS k) AS cols
       FROM pg_index ix
       JOIN pg_class ic ON ic.oid = ix.indexrelid
      WHERE ix.indrelid = $1
      ORDER BY ic.relname`,
    [rel.oid],
  );
  return rows.rows.map((r) => ({
    name: String(r.name),
    unique: !!r.is_unique,
    columns: Array.isArray(r.cols) ? r.cols.map((c) => String(c)) : [],
    sql: String(r.sql || ''),
  }));
}

/** DDL：pg 没有 sqlite_master.sql 那种现成 DDL，这里按目录重建一份可读的。 */
export async function ddlOf(client: PoolClient, rel: Relation, columns: DbColumnInfo[]): Promise<string> {
  if (rel.type === 'view') {
    const res = await client.query<{ sql: string }>('SELECT pg_get_viewdef($1::oid, true) AS sql', [rel.oid]);
    return `CREATE VIEW ${quoteRel(rel)} AS\n${String(res.rows[0]?.sql || '')}`;
  }
  const pk = columns.filter((c) => c.pk).map((c) => c.name);
  const lines = columns.map((c) => {
    const parts = [`  ${quoteIdent(c.name)} ${c.type || 'text'}`];
    if (c.pk) parts.push('NOT NULL');
    if (c.defaultValue !== null && c.defaultValue !== undefined) parts.push(`DEFAULT ${c.defaultValue}`);
    return parts.join(' ');
  });
  if (pk.length) {
    const pkCols = pk.map((c) => quoteIdent(c)).join(', ');
    lines.push(`  CONSTRAINT ${quoteIdent(`${rel.name}_pkey`)} PRIMARY KEY (${pkCols})`);
  }
  return `CREATE TABLE ${quoteRel(rel)} (\n${lines.join(',\n')}\n);`;
}
