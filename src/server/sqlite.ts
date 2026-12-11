// SQLite 适配器底层实现：概览、分页读行、结构。
//
// 打开 / 白名单 / 归一 / 绑定 在 sqlite-core.ts；行级 CRUD 与多语句 SQL 在
// sqlite-rows.ts。适配器层只认 sqlite.ts 一个入口，所以这里把两边的对外名字转出。
//
// 归属：这是本插件自己的数据库实现，不属于 nx-kv 宿主 / 插件 SDK。宿主只负责
// 插件生命周期、UI 外壳与 pretask / gettask 两个切入点；具体数据库的存储与
// 管理能力由插件自带（未来 MySQL / Redis 适配器同理）。
import { splitSqlStatements } from './sql-split.js';
import {
  columnsOf,
  countOf,
  errMsg,
  findObject,
  hasRowid,
  masterRows,
  normalizeRow,
  openSqlite,
  quoteIdent,
  SQLITE_MAX_LIMIT,
  userVersionOf,
} from './sqlite-core.js';
import type {
  SqliteColumnInfo,
  SqliteDatabaseInfo,
  SqliteTableInfo,
  SqliteTablePage,
  SqliteTableStructure,
} from './sqlite-core.js';

// 拆分实现在各自模块；这里转出去，保持对外只有一个入口。
export { splitSqlStatements };
export { deleteSqliteRow, insertSqliteRow, runSqliteQuery, updateSqliteRow } from './sqlite-rows.js';
export type { SqliteQueryResult, SqliteRowChange, SqliteStatementResult } from './sqlite-rows.js';
export type {
  SqliteColumnInfo,
  SqliteDatabaseInfo,
  SqliteOpenInput,
  SqliteTableInfo,
  SqliteTablePage,
  SqliteTableStructure,
} from './sqlite-core.js';
export { SQLITE_MAX_LIMIT } from './sqlite-core.js';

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
    const columns: SqliteColumnInfo[] = columnsOf(db, name);
    const count = countOf(db, name);
    const rowid = hit.type === 'table' && hasRowid(db, name);
    // 分页要有确定顺序：没有 ORDER BY 时 SQLite 也不保证跨页稳定。
    const select = rowid
      ? `SELECT rowid AS __rowid__, * FROM ${quoteIdent(name)} ORDER BY rowid LIMIT ? OFFSET ?`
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
