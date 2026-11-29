// SQLite 适配器底层实现：打开本机任意 SQLite 文件，读取 schema / 行数据，
// 做行级增删改与多语句 SQL 查询。
//
// 归属：这是本插件自己的数据库实现，不属于 nx-kv 宿主 / 插件 SDK。宿主只负责
// 插件生命周期、UI 外壳与 pretask / gettask 两个切入点；具体数据库的存储与
// 管理能力由插件自带（未来 MySQL / Redis 适配器同理）。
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

function errMsg(e: unknown): string {
  return String((e as Error)?.message || e);
}

/** 只读打开一个已校验的 SQLite 文件；调用方负责 close。 */
function openSqlite(rawPath: unknown, opts: { readOnly: boolean }): { db: any; path: string; size: number } {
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
function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function userVersionOf(db: any): number {
  try {
    const row = db.prepare('PRAGMA user_version').get() as Record<string, unknown> | undefined;
    return Number(row?.user_version) || 0;
  } catch {
    return 0;
  }
}

function masterRows(db: any): Array<{ name: string; type: 'table' | 'view'; sql: string }> {
  const rows = db
    .prepare("SELECT name, type, COALESCE(sql, '') AS sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    name: String(r.name),
    type: r.type === 'view' ? 'view' : 'table',
    sql: String(r.sql || ''),
  }));
}

function columnsOf(db: any, name: string): SqliteColumnInfo[] {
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

function countOf(db: any, name: string): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${quoteIdent(name)}`).get() as Record<string, unknown> | undefined;
  return Number(row?.n) || 0;
}

/** 普通 rowid 表才有稳定行地址；视图 / WITHOUT ROWID 表为 false。 */
function hasRowid(db: any, name: string): boolean {
  try {
    db.prepare(`SELECT rowid FROM ${quoteIdent(name)} LIMIT 1`).get();
    return true;
  } catch {
    return false;
  }
}

/** 表 / 视图是否存在（含类型）。 */
function findObject(db: any, name: string): { name: string; type: 'table' | 'view'; sql: string } | null {
  return masterRows(db).find((m) => m.name === name) || null;
}

/** 把行值转成可 JSON 传输的形状：bigint → number，Uint8Array → 占位文本。 */
function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row || {})) {
    if (typeof v === 'bigint') out[k] = Number(v);
    else if (v instanceof Uint8Array) out[k] = `<blob ${v.byteLength} bytes>`;
    else out[k] = v;
  }
  return out;
}

/** 读取一个 SQLite 文件的表 / 视图概览（行数 + 列）。 */
export function inspectSqlite(rawPath: unknown): SqliteDatabaseInfo {
  const { db, path, size } = openSqlite(rawPath, { readOnly: true });
  try {
    const tables: SqliteTableInfo[] = [];
    const views: SqliteTableInfo[] = [];
    for (const m of masterRows(db)) {
      const item: SqliteTableInfo = {
        name: m.name,
        type: m.type,
        count: 0,
        columns: [],
        rowid: false,
      };
      try {
        item.columns = columnsOf(db, m.name);
        item.count = countOf(db, m.name);
        item.rowid = m.type === 'table' && hasRowid(db, m.name);
      } catch (e) {
        item.error = errMsg(e);
      }
      (m.type === 'view' ? views : tables).push(item);
    }
    return { path, size, userVersion: userVersionOf(db), tables, views };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/** 读取一张表 / 视图的一页数据。limit 上限 500；offset 不得为负。 */
export function readSqliteTable(
  rawPath: unknown,
  input: { table: string; limit?: number; offset?: number },
): SqliteTablePage {
  const name = String(input?.table || '').trim();
  if (!name) throw new Error('缺少表名');
  const limit = Math.min(Math.max(Number(input?.limit) || 100, 1), SQLITE_MAX_LIMIT);
  const offset = Math.max(Number(input?.offset) || 0, 0);

  const { db, path } = openSqlite(rawPath, { readOnly: true });
  try {
    const hit = findObject(db, name);
    if (!hit) throw new Error(`数据库里没有表 / 视图：${name}`);
    const columns = columnsOf(db, name);
    const count = countOf(db, name);
    const rowid = hit.type === 'table' && hasRowid(db, name);
    const select = rowid
      ? `SELECT rowid AS __rowid__, * FROM ${quoteIdent(name)} LIMIT ? OFFSET ?`
      : `SELECT * FROM ${quoteIdent(name)} LIMIT ? OFFSET ?`;
    const rows = db.prepare(select).all(limit, offset) as Array<Record<string, unknown>>;
    return {
      path,
      table: name,
      type: hit.type,
      count,
      columns,
      rowid,
      editable: hit.type === 'table' && rowid,
      rows: rows.map(normalizeRow),
      limit,
      offset,
    };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/** 读取一张表 / 视图的结构：DDL + 列 + 索引 + 外键。 */
export function readSqliteStructure(rawPath: unknown, input: { table: string }): SqliteTableStructure {
  const name = String(input?.table || '').trim();
  if (!name) throw new Error('缺少表名');
  const { db, path } = openSqlite(rawPath, { readOnly: true });
  try {
    const hit = findObject(db, name);
    if (!hit) throw new Error(`数据库里没有表 / 视图：${name}`);
    const columns = columnsOf(db, name);
    const indexes: SqliteTableStructure['indexes'] = [];
    if (hit.type === 'table') {
      const list = db.prepare(`PRAGMA index_list(${quoteIdent(name)})`).all() as Array<Record<string, unknown>>;
      for (const idx of list) {
        const idxName = String(idx.name || '');
        if (!idxName) continue;
        const info = db.prepare(`PRAGMA index_info(${quoteIdent(idxName)})`).all() as Array<Record<string, unknown>>;
        const sqlRow = db
          .prepare("SELECT COALESCE(sql, '') AS sql FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get(idxName) as Record<string, unknown> | undefined;
        indexes.push({
          name: idxName,
          unique: Number(idx.unique) === 1,
          columns: info.map((r) => String(r.name || '')),
          sql: String(sqlRow?.sql || ''),
        });
      }
    }
    const foreignKeys: SqliteTableStructure['foreignKeys'] = [];
    if (hit.type === 'table') {
      const fks = db.prepare(`PRAGMA foreign_key_list(${quoteIdent(name)})`).all() as Array<Record<string, unknown>>;
      for (const fk of fks) {
        foreignKeys.push({
          from: String(fk.from || ''),
          table: String(fk.table || ''),
          to: String(fk.to || ''),
          onUpdate: String(fk.on_update || ''),
          onDelete: String(fk.on_delete || ''),
        });
      }
    }
    return { path, table: name, type: hit.type, sql: hit.sql, columns, indexes, foreignKeys };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

// ── 行级 CRUD（标准数据库行管理）─────────────────────────────────────────

/** 一行改动的返回。 */
export interface SqliteRowChange {
  table: string;
  changed: number;
  /** 插入才有。 */
  rowid?: number;
}

function bindValue(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return v;
  if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  // 对象 / 数组不静默序列化：类型错误要在写库前暴露
  throw new Error(`不支持的参数类型：${Object.prototype.toString.call(v)}`);
}

/** 打开一个可写连接并校验目标表（普通 rowid 表才允许行编辑）。 */
function openWritableTable(rawPath: unknown, table: string): { db: any; path: string; columns: string[]; pks: Set<string> } {
  const name = String(table || '').trim();
  if (!name) throw new Error('缺少表名');
  const { db, path } = openSqlite(rawPath, { readOnly: false });
  const hit = findObject(db, name);
  if (!hit) {
    db.close();
    throw new Error(`数据库里没有表：${name}`);
  }
  if (hit.type !== 'table') {
    db.close();
    throw new Error(`视图是只读的：${name}`);
  }
  if (!hasRowid(db, name)) {
    db.close();
    throw new Error(`这张表没有 rowid（WITHOUT ROWID），暂不支持行编辑：${name}`);
  }
  const cols = columnsOf(db, name);
  return {
    db,
    path,
    columns: cols.map((c) => c.name),
    pks: new Set(cols.filter((c) => c.pk).map((c) => c.name)),
  };
}

/** 按 rowid 更新一行；主键列与未知列会被忽略。 */
export function updateSqliteRow(
  rawPath: unknown,
  input: { table: string; rowid: number; changes: Record<string, unknown> },
): SqliteRowChange {
  const rowid = Number(input?.rowid);
  if (!Number.isInteger(rowid)) throw new Error('缺少有效的 rowid');
  const { db, columns, pks } = openWritableTable(rawPath, input?.table);
  try {
    const entries = Object.entries(input?.changes || {}).filter(([col]) => columns.includes(col) && !pks.has(col));
    if (!entries.length) throw new Error('没有可更新的列（主键列不允许直接改）');
    const sets = entries.map(([col]) => `${quoteIdent(col)} = ?`).join(', ');
    const params = entries.map(([, v]) => bindValue(v));
    params.push(rowid);
    const r = db.prepare(`UPDATE ${quoteIdent(String(input.table))} SET ${sets} WHERE rowid = ?`).run(...params);
    return { table: String(input.table), changed: Number(r?.changes) || 0 };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/** 插入一行；值的列必须在表里（未知列忽略），至少一列。 */
export function insertSqliteRow(
  rawPath: unknown,
  input: { table: string; values: Record<string, unknown> },
): SqliteRowChange {
  const { db, columns } = openWritableTable(rawPath, input?.table);
  try {
    const entries = Object.entries(input?.values || {}).filter(([col]) => columns.includes(col));
    if (!entries.length) throw new Error('至少填一列再插入');
    const names = entries.map(([col]) => quoteIdent(col)).join(', ');
    const marks = entries.map(() => '?').join(', ');
    const params = entries.map(([, v]) => bindValue(v));
    const r = db
      .prepare(`INSERT INTO ${quoteIdent(String(input.table))} (${names}) VALUES (${marks})`)
      .run(...params);
    const rawId = r?.lastInsertRowid;
    return {
      table: String(input.table),
      changed: Number(r?.changes) || 0,
      ...(rawId === undefined || rawId === null ? {} : { rowid: Number(rawId) }),
    };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/** 按 rowid 删除一行。 */
export function deleteSqliteRow(rawPath: unknown, input: { table: string; rowid: number }): SqliteRowChange {
  const rowid = Number(input?.rowid);
  if (!Number.isInteger(rowid)) throw new Error('缺少有效的 rowid');
  const { db } = openWritableTable(rawPath, input?.table);
  try {
    const r = db.prepare(`DELETE FROM ${quoteIdent(String(input.table))} WHERE rowid = ?`).run(rowid);
    return { table: String(input.table), changed: Number(r?.changes) || 0 };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

// ── SQL 特化查询（多语句 / 多结果集）────────────────────────────────────

/** 一条 SQL 语句的执行结果。 */
export interface SqliteStatementResult {
  sql: string;
  /** rows = 有结果集；change = 写语句。 */
  kind: 'rows' | 'change';
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  changes: number;
  lastInsertRowid: number | null;
  error: string;
}

/** 一次 SQL 执行（可含多条语句）。 */
export interface SqliteQueryResult {
  path: string;
  readOnly: boolean;
  statements: SqliteStatementResult[];
  elapsedMs: number;
}

/** 简单 SQL 拆分：识别引号 / 注释里的分号，避免把字符串拆断。 */
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = '';
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  const text = String(sql || '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const next = text[i + 1] || '';
    if (lineComment) {
      buf += ch;
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      buf += ch;
      if (ch === '*' && next === '/') {
        buf += next;
        i += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      buf += ch;
      if (ch === quote) {
        if (next === quote) {
          buf += next;
          i += 1;
        } else {
          quote = '';
        }
      }
      continue;
    }
    if (ch === '-' && next === '-') {
      lineComment = true;
      buf += ch;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      buf += ch;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      quote = ch === '[' ? ']' : ch;
      buf += ch;
      continue;
    }
    if (ch === ';') {
      const one = buf.trim();
      if (one) out.push(one);
      buf = '';
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

const ROWS_RE = /^\s*(SELECT|WITH|PRAGMA|EXPLAIN|VALUES)\b/i;

/**
 * 执行任意 SQL（多语句）。默认只读连接；readOnly=false 才允许写。
 * 单条语句失败即停止后续语句，并把错误放进该条结果。
 */
export function runSqliteQuery(
  rawPath: unknown,
  input: { sql: string; limit?: number; readOnly?: boolean },
): SqliteQueryResult {
  const sql = String(input?.sql || '').trim();
  if (!sql) throw new Error('SQL 为空');
  const limit = Math.min(Math.max(Number(input?.limit) || 200, 1), 1000);
  const readOnly = input?.readOnly !== false;
  const started = Date.now();
  const { db, path } = openSqlite(rawPath, { readOnly });
  const statements: SqliteStatementResult[] = [];
  try {
    for (const one of splitSqlStatements(sql)) {
      const item: SqliteStatementResult = {
        sql: one,
        kind: ROWS_RE.test(one) ? 'rows' : 'change',
        columns: [],
        rows: [],
        truncated: false,
        changes: 0,
        lastInsertRowid: null,
        error: '',
      };
      try {
        const stmt = db.prepare(one);
        let cols: Array<{ name?: string }> = [];
        try {
          cols = typeof stmt.columns === 'function' ? stmt.columns() : [];
        } catch {
          cols = [];
        }
        const reader = item.kind === 'rows' || (Array.isArray(cols) && cols.length > 0);
        if (reader) {
          item.kind = 'rows';
          item.columns = (cols || []).map((c, idx) => String(c?.name || `col${idx + 1}`));
          const it = stmt.iterate();
          for (const row of it) {
            item.rows.push(normalizeRow(row as Record<string, unknown>));
            if (item.rows.length >= limit) {
              item.truncated = true;
              break;
            }
          }
          if (!item.columns.length && item.rows[0]) item.columns = Object.keys(item.rows[0]);
        } else {
          const r = stmt.run();
          item.changes = Number(r?.changes) || 0;
          const rawId = r?.lastInsertRowid;
          item.lastInsertRowid = rawId === undefined || rawId === null ? null : Number(rawId);
        }
      } catch (e) {
        item.error = errMsg(e);
        statements.push(item);
        break;
      }
      statements.push(item);
    }
    return { path, readOnly, statements, elapsedMs: Date.now() - started };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}
