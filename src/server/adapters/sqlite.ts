// SQLite 适配器：直接复用 nx-kv 插件 SDK 的只读 / 行级 CRUD / SQL 能力。
//
// SDK 已实现的边界（这里不重复实现，只做默认值与入参收口）：
//   · 路径必须是绝对路径、文件存在、文件头是 SQLite 3；
//   · 表 / 视图名先查 sqlite_master 白名单再转义；
//   · 行编辑只允许普通 rowid 表，主键列与未知列自动忽略；
//   · 查询默认只读连接，readOnly=false 才允许写。
import {
  deleteSqliteRow,
  insertSqliteRow,
  inspectSqlite,
  readSqliteStructure,
  readSqliteTable,
  runSqliteQuery,
  updateSqliteRow,
} from 'nx-kv/plugin-sdk';
import type { DbAdapter } from './types.js';

/** 客户端默认页大小（与 UI 的 200/页保持一致）。 */
export const SQLITE_PAGE_SIZE = 200;

export const sqliteAdapter: DbAdapter = {
  kind: 'sqlite',
  label: 'SQLite',

  open({ path }) {
    return inspectSqlite(path);
  },

  rows({ path, table, limit, offset }) {
    return readSqliteTable(path, {
      table,
      limit: Number(limit) || SQLITE_PAGE_SIZE,
      offset: Number(offset) || 0,
    });
  },

  structure({ path, table }) {
    return readSqliteStructure(path, { table });
  },

  rowUpdate({ path, table, rowid, changes }) {
    return updateSqliteRow(path, { table, rowid, changes });
  },

  rowInsert({ path, table, values }) {
    return insertSqliteRow(path, { table, values });
  },

  rowDelete({ path, table, rowid }) {
    return deleteSqliteRow(path, { table, rowid });
  },

  query({ path, sql, limit, readOnly }) {
    return runSqliteQuery(path, {
      sql,
      limit: Number(limit) || SQLITE_PAGE_SIZE,
      readOnly: readOnly !== false,
    });
  },
};
