// PostgreSQL 适配器：调用本插件自带的 PostgreSQL 实现（src/server/postgres.ts）。
//
// 与 SQLite 适配器同形：只做默认值与入参收口，路径 / SQL 安全在驱动层兜。
// 差别在于「目标」是已登记的连接（连接参数由 RPC 层从插件存储解析好再传进来），
// 以及行身份是主键值的 JSON 而不是 rowid。
import {
  deletePostgresRow,
  insertPostgresRow,
  inspectPostgres,
  readPostgresStructure,
  readPostgresTable,
  runPostgresQuery,
  updatePostgresRow,
} from '../postgres.js';
import type { DbAdapter, DbTarget, PgConnectionConfig } from './types.js';

/** 客户端默认页大小（与 UI 的 200/页保持一致）。 */
export const POSTGRES_PAGE_SIZE = 200;

/** 取出 PostgreSQL 目标的连接参数；目标类型不对直接报错（RPC 层已保证分派）。 */
function configOf(target: DbTarget): PgConnectionConfig {
  if (target.kind !== 'postgres') throw new Error('目标不是 PostgreSQL 连接');
  return target.config;
}

export const postgresAdapter: DbAdapter = {
  kind: 'postgres',
  label: 'PostgreSQL',

  open({ target }) {
    return inspectPostgres(configOf(target));
  },

  rows({ target, table, limit, offset }) {
    return readPostgresTable(configOf(target), {
      table,
      limit: Number(limit) || POSTGRES_PAGE_SIZE,
      offset: Number(offset) || 0,
    });
  },

  structure({ target, table }) {
    return readPostgresStructure(configOf(target), { table });
  },

  rowUpdate({ target, table, rowid, changes }) {
    return updatePostgresRow(configOf(target), { table, rowid, changes });
  },

  rowInsert({ target, table, values }) {
    return insertPostgresRow(configOf(target), { table, values });
  },

  rowDelete({ target, table, rowid }) {
    return deletePostgresRow(configOf(target), { table, rowid });
  },

  query({ target, sql, limit, readOnly }) {
    return runPostgresQuery(configOf(target), {
      sql,
      limit: Number(limit) || POSTGRES_PAGE_SIZE,
      readOnly: readOnly !== false,
    });
  },
};
