// SQLite 行级 CRUD 与多语句 SQL 执行。
//
// 打开 / 白名单 / 归一 在 sqlite-core.ts；对外仍由 sqlite.ts 转出，
// 适配器层的引用不用改。
import { splitSqlStatements } from './sql-split.js';
import {
  bindValue,
  columnsOf,
  errMsg,
  findObject,
  hasRowid,
  normalizeRow,
  openSqlite,
  quoteIdent,
} from './sqlite-core.js';

/** 一行改动的返回。 */
export interface SqliteRowChange {
  table: string;
  changed: number;
  /** 插入才有。 */
  rowid?: number;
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
