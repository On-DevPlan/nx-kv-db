// SQLite 适配器：调用本插件自带的 SQLite 实现（src/server/sqlite.ts）。
//
// 这里不重复实现底层边界，只做默认值与入参收口：
//   · 路径必须是绝对路径、文件存在、文件头是 SQLite 3；
//   · 表 / 视图名先查 sqlite_master 白名单再转义；
//   · 行编辑只允许普通 rowid 表，主键列与未知列自动忽略；
//   · 查询默认只读连接，readOnly=false 才允许写。
//
// 与通用契约（adapters/types.ts）的差别只在字段名：sqlite 的目标标识叫 path，
// 通用契约叫 target，这里做一次映射，别把两边的形状混着写。
import {
  deleteSqliteRow,
  insertSqliteRow,
  inspectSqlite,
  readSqliteStructure,
  readSqliteTable,
  runSqliteQuery,
  updateSqliteRow,
} from '../sqlite.js';
import type {
  DbAdapter,
  DbOverview,
  DbQueryResult,
  DbRowChange,
  DbTablePage,
  DbTableStructure,
  DbTarget,
} from './types.js';

/** 客户端默认页大小（与 UI 的 200/页保持一致）。 */
export const SQLITE_PAGE_SIZE = 200;

/** 取出 sqlite 目标的文件路径；目标类型不对就直接报错（RPC 层已保证分派）。 */
function pathOf(target: DbTarget): string {
  if (target.kind !== 'sqlite') throw new Error('目标不是 SQLite 文件');
  return target.path;
}

export const sqliteAdapter: DbAdapter = {
  kind: 'sqlite',
  label: 'SQLite',

  open({ target }): DbOverview {
    const info = inspectSqlite(pathOf(target));
    return {
      target: info.path,
      kind: 'sqlite',
      size: info.size,
      userVersion: info.userVersion,
      tables: info.tables,
      views: info.views,
    };
  },

  rows({ target, table, limit, offset }): DbTablePage {
    const page = readSqliteTable(pathOf(target), {
      table,
      limit: Number(limit) || SQLITE_PAGE_SIZE,
      offset: Number(offset) || 0,
    });
    const { path, ...rest } = page;
    return { ...rest, target: path, kind: 'sqlite' };
  },

  structure({ target, table }): DbTableStructure {
    const st = readSqliteStructure(pathOf(target), { table });
    const { path, ...rest } = st;
    return { ...rest, target: path, kind: 'sqlite' };
  },

  rowUpdate({ target, table, rowid, changes }): DbRowChange {
    return updateSqliteRow(pathOf(target), { table, rowid: Number(rowid), changes });
  },

  rowInsert({ target, table, values }): DbRowChange {
    return insertSqliteRow(pathOf(target), { table, values });
  },

  rowDelete({ target, table, rowid }): DbRowChange {
    return deleteSqliteRow(pathOf(target), { table, rowid: Number(rowid) });
  },

  query({ target, sql, limit, readOnly }): DbQueryResult {
    const res = runSqliteQuery(pathOf(target), {
      sql,
      limit: Number(limit) || SQLITE_PAGE_SIZE,
      readOnly: readOnly !== false,
    });
    const { path, ...rest } = res;
    return { ...rest, target: path, kind: 'sqlite' };
  },
};
