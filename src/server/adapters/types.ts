// 数据库适配器契约：本期只有 sqlite，未来 MySQL / Redis 按同一形状加文件。
//
// 适配器只做「入参收口 + 调用具体驱动」：路径安全、SQL 白名单等由驱动层负责。
// 服务端 RPC 不直接依赖 SQLite API，而是通过 DbAdapter 间接调用，便于后续扩展。
import type {
  SqliteDatabaseInfo,
  SqliteQueryResult,
  SqliteRowChange,
  SqliteTablePage,
  SqliteTableStructure,
} from 'nx-kv/plugin-sdk';

/** 支持的数据库种类（后续可扩展 'mysql' | 'redis'）。 */
export type DbKind = 'sqlite';

/** 打开数据库的入参。 */
export interface DbOpenInput {
  path: unknown;
}

/** 读取一页数据的入参。 */
export interface DbRowsInput {
  path: unknown;
  table: string;
  limit?: number;
  offset?: number;
}

/** 读取结构的入参。 */
export interface DbStructureInput {
  path: unknown;
  table: string;
}

/** 行更新的入参。 */
export interface DbRowUpdateInput {
  path: unknown;
  table: string;
  rowid: number;
  changes: Record<string, unknown>;
}

/** 行插入的入参。 */
export interface DbRowInsertInput {
  path: unknown;
  table: string;
  values: Record<string, unknown>;
}

/** 行删除的入参。 */
export interface DbRowDeleteInput {
  path: unknown;
  table: string;
  rowid: number;
}

/** SQL 查询的入参。 */
export interface DbQueryInput {
  path: unknown;
  sql: string;
  limit?: number;
  readOnly?: boolean;
}

/** 一个数据库适配器。 */
export interface DbAdapter {
  /** 稳定种类标识（RPC 可透传 kind 选择适配器）。 */
  readonly kind: DbKind;
  /** 展示名（客户端标签 / 日志）。 */
  readonly label: string;
  /** 打开数据库并返回表 / 视图概览。 */
  open(input: DbOpenInput): SqliteDatabaseInfo;
  /** 读取一张表 / 视图的一页数据。 */
  rows(input: DbRowsInput): SqliteTablePage;
  /** 读取一张表 / 视图的结构（DDL / 列 / 索引 / 外键）。 */
  structure(input: DbStructureInput): SqliteTableStructure;
  /** 按 rowid 更新一行。 */
  rowUpdate(input: DbRowUpdateInput): SqliteRowChange;
  /** 插入一行。 */
  rowInsert(input: DbRowInsertInput): SqliteRowChange;
  /** 按 rowid 删除一行。 */
  rowDelete(input: DbRowDeleteInput): SqliteRowChange;
  /** 执行任意 SQL（多语句 / 多结果集）。 */
  query(input: DbQueryInput): SqliteQueryResult;
}
