// SQLite 公共底座：类型、打开与校验、目录白名单、行值归一与参数绑定。
//
// 概览 / 分页 / 结构在 sqlite.ts，行 CRUD 与多语句查询在 sqlite-rows.ts；
// 两边都只依赖这里，避免彼此成环。
//
// 安全约定：路径必须是绝对路径且指向普通文件；先校验 SQLite 文件头再打开；
// 表 / 视图名先查 sqlite_master 白名单再双引号转义。
import * as nodeSqlite from 'node:sqlite';
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

/** 一列（PRAGMA table_info 的常用字段）。 */
export interface SqliteColumnInfo {
  cid: number;
  name: string;
  type: string;
  notNull: boolean;
  pk: boolean;
  defaultValue?: string | null;
}

/** 一张表 / 视图的概要。 */
export interface SqliteTableInfo {
  name: string;
  type: 'table' | 'view';
  count: number;
  columns: SqliteColumnInfo[];
  /** 普通 rowid 表才有稳定行地址（视图 / WITHOUT ROWID 为 false，不可行编辑）。 */
  rowid: boolean;
  /** 读取行数失败时的原因（例如加密库 / 损坏页）；正常为空串。 */
  error?: string;
}

/** 一个 SQLite 文件的概览。 */
export interface SqliteDatabaseInfo {
  path: string;
  size: number;
  userVersion: number;
  tables: SqliteTableInfo[];
  views: SqliteTableInfo[];
}

/** 单表 / 单视图的一页数据。 */
export interface SqliteTablePage {
  path: string;
  table: string;
  type: 'table' | 'view';
  count: number;
  columns: SqliteColumnInfo[];
  /** 普通 rowid 表才有稳定行地址；行里会带 `__rowid__`。 */
  rowid: boolean;
  /** 是否允许行级编辑（普通表且拿到 rowid）。 */
  editable: boolean;
  rows: Record<string, unknown>[];
  limit: number;
  offset: number;
}

/** 单表 / 单视图的结构。 */
export interface SqliteTableStructure {
  path: string;
  table: string;
  type: 'table' | 'view';
  sql: string;
  columns: SqliteColumnInfo[];
  indexes: Array<{ name: string; unique: boolean; columns: string[]; sql: string }>;
  foreignKeys: Array<{ from: string; table: string; to: string; onUpdate: string; onDelete: string }>;
}

/** 打开参数：当前只支持 SQLite；保留 kind 以便未来适配器复用同一形状。 */
export interface SqliteOpenInput {
  path: string;
}

const sqliteNs = nodeSqlite as unknown as { DatabaseSync?: any; Database?: any };
const SqliteCtor = sqliteNs.DatabaseSync ?? sqliteNs.Database;

/** 默认页大小上限（防止误把整张大表拉进浏览器）。 */
export const SQLITE_MAX_LIMIT = 500;

export function errMsg(e: unknown): string {
  return String((e as Error)?.message || e);
}

/** 打开一个已校验的 SQLite 文件；调用方负责 close。 */
export function openSqlite(rawPath: unknown, opts: { readOnly: boolean }): { db: any; path: string; size: number } {
  const input = String(rawPath ?? '').trim();
  if (!input) throw new Error('请先选择数据库文件');
  if (!isAbsolute(input)) throw new Error('数据库路径必须是绝对路径');
  if (!existsSync(input)) throw new Error(`数据库文件不存在：${input}`);
  const st = statSync(input);
  if (!st.isFile()) throw new Error(`不是文件：${input}`);

  // 文件头校验：SQLite 3 的魔数（16 字节含结尾 0）。
  const fd = openSync(input, 'r');
  try {
    const head = Buffer.alloc(16);
    const n = readSync(fd, head, 0, 16, 0);
    if (n < 16 || head.toString('utf8', 0, 15) !== 'SQLite format 3') {
      throw new Error('不是有效的 SQLite 文件（文件头不匹配）');
    }
  } finally {
    closeSync(fd);
  }

  if (typeof SqliteCtor !== 'function') {
    throw new Error('当前 Node 没有内置 SQLite（node:sqlite）；需要 Node >= 22.13.0');
  }
  const real = realpathSync(input);
  let db: any;
  try {
    db = new SqliteCtor(real, { readOnly: !!opts.readOnly });
  } catch (e) {
    throw new Error(`打开数据库失败：${errMsg(e)}`);
  }
  try {
    db.exec('PRAGMA busy_timeout = 2000');
    // 写连接显式启用外键约束：CRUD 的删除/更新要按表定义报错，而不是静默绕过。
    if (!opts.readOnly) db.exec('PRAGMA foreign_keys = ON');
  } catch {
    /* 连接级 PRAGMA 失败不阻断浏览 */
  }
  return { db, path: real, size: statSync(real).size };
}

/** SQL 标识符转义（双引号）。只在白名单校验后使用。 */
export function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function userVersionOf(db: any): number {
  try {
    const row = db.prepare('PRAGMA user_version').get() as Record<string, unknown> | undefined;
    return Number(row?.user_version) || 0;
  } catch {
    return 0;
  }
}

export function masterRows(db: any): Array<{ name: string; type: 'table' | 'view'; sql: string }> {
  const rows = db
    .prepare("SELECT name, type, COALESCE(sql, '') AS sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    name: String(r.name),
    type: r.type === 'view' ? 'view' : 'table',
    sql: String(r.sql || ''),
  }));
}

export function columnsOf(db: any, name: string): SqliteColumnInfo[] {
  const rows = db.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    cid: Number(r.cid) || 0,
    name: String(r.name),
    type: String(r.type || ''),
    notNull: Number(r.notnull) === 1,
    pk: Number(r.pk) > 0,
    defaultValue: r.dflt_value === null || r.dflt_value === undefined ? null : String(r.dflt_value),
  }));
}

export function countOf(db: any, name: string): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${quoteIdent(name)}`).get() as Record<string, unknown> | undefined;
  return Number(row?.n) || 0;
}

/** 普通 rowid 表才有稳定行地址；视图 / WITHOUT ROWID 表为 false。 */
export function hasRowid(db: any, name: string): boolean {
  try {
    db.prepare(`SELECT rowid FROM ${quoteIdent(name)} LIMIT 1`).get();
    return true;
  } catch {
    return false;
  }
}

/** 表 / 视图是否存在（含类型）。 */
export function findObject(db: any, name: string): { name: string; type: 'table' | 'view'; sql: string } | null {
  return masterRows(db).find((m) => m.name === name) || null;
}

/** 把行值转成可 JSON 传输的形状：bigint → number，Uint8Array → 占位文本。 */
export function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (typeof v === 'bigint') out[k] = Number(v);
    else if (v instanceof Uint8Array) out[k] = `<blob ${v.byteLength} bytes>`;
    else out[k] = v;
  }
  return out;
}

/** 写库前的值收敛：类型不对要在写库前暴露，不静默序列化。 */
export function bindValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return v;
  if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  throw new Error(`不支持的参数类型：${Object.prototype.toString.call(v)}`);
}
