// 数据库适配器契约：SQLite 与 PostgreSQL 共用同一形状。
//
// 适配器只做「入参收口 + 调用具体驱动」：路径安全、SQL 白名单等由驱动层负责。
// 服务端 RPC 不直接依赖任何一种数据库 API，而是通过 DbAdapter 间接调用。
//
// 两个实现有一处天生不同，这里用同一组字段抹平：
//   · sqlite 的「目标」是文件绝对路径，postgres 的「目标」是已登记的连接；
//   · sqlite 的行身份是 rowid（伪列），postgres 的行身份是主键值。
// 因此行身份统一叫 `rowid`（string | number）：sqlite 传数字，postgres 传主键值的 JSON。

/** 支持的数据库种类。 */
export type DbKind = 'sqlite' | 'postgres';

/** 一列。 */
export interface DbColumnInfo {
  cid: number;
  name: string;
  type: string;
  notNull: boolean;
  pk: boolean;
  defaultValue?: string | null;
  /** 生成列（postgres 的 GENERATED ALWAYS AS ... STORED）：插入时不能给值。 */
  generated?: boolean;
}

/** 一张表 / 视图的概要。 */
export interface DbTableInfo {
  name: string;
  type: 'table' | 'view';
  count: number;
  columns: DbColumnInfo[];
  /** 有稳定行地址（sqlite = 普通 rowid 表；postgres = 有主键的表）。 */
  rowid: boolean;
  /** 读取行数 / 列失败时的原因（例如超时、权限不足）；正常为空串。 */
  error?: string;
}

/** 一个数据库的概览。 */
export interface DbOverview {
  /** 目标标识：sqlite = 文件绝对路径；postgres = 连接标签（不含口令）。 */
  target: string;
  kind: DbKind;
  /** postgres = 这次看的 schema（表 / 视图列表只看这一个）。 */
  schema?: string;
  /** 文件大小（sqlite 有效；postgres 恒为 0）。 */
  size: number;
  /** schema 版本（sqlite = user_version；postgres 恒为 0）。 */
  userVersion: number;
  tables: DbTableInfo[];
  views: DbTableInfo[];
}

/** 单表 / 单视图的一页数据。 */
export interface DbTablePage {
  target: string;
  kind: DbKind;
  table: string;
  type: 'table' | 'view';
  count: number;
  columns: DbColumnInfo[];
  /** 有稳定行地址；行里带 `__rowid__`。 */
  rowid: boolean;
  /** 是否允许行级编辑。 */
  editable: boolean;
  rows: Record<string, unknown>[];
  limit: number;
  offset: number;
}

/** 单表 / 单视图的结构。 */
export interface DbTableStructure {
  target: string;
  kind: DbKind;
  table: string;
  type: 'table' | 'view';
  sql: string;
  columns: DbColumnInfo[];
  indexes: Array<{ name: string; unique: boolean; columns: string[]; sql: string }>;
  foreignKeys: Array<{ from: string; table: string; to: string; onUpdate: string; onDelete: string }>;
}

/** 一行改动的返回。 */
export interface DbRowChange {
  table: string;
  changed: number;
  /** 行身份（插入才有；sqlite = rowid，postgres = 主键值的 JSON）。 */
  rowid?: string | number;
}

/** 一条 SQL 语句的执行结果。 */
export interface DbStatementResult {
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
export interface DbQueryResult {
  target: string;
  kind: DbKind;
  readOnly: boolean;
  statements: DbStatementResult[];
  elapsedMs: number;
}

/** 已登记的 PostgreSQL 连接参数（口令只留在服务端，不回传插件 UI）。 */
export interface PgConnectionConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** 连接的默认 schema（表 / 视图列表只看这一个）。 */
  schema: string;
  ssl: boolean;
  /** 会话时区（连接串 timezone 参数）；空 = 用服务端默认。 */
  timezone?: string;
  /** 连接超时（毫秒）；0 / 空 = 用驱动默认。 */
  connectTimeoutMs?: number;
  /** 会话名（连接串 application_name 参数）；空 = 不设。 */
  applicationName?: string;
}

/** SQLite 目标：一个文件。 */
export interface SqliteTarget {
  kind: 'sqlite';
  path: string;
}

/** PostgreSQL 目标：一个已登记的连接。 */
export interface PostgresTarget {
  kind: 'postgres';
  /** 连接 id（最近记录 / 回收箱按 id 定位）。 */
  connectionId: string;
  /** 服务端解析好的连接参数。 */
  config: PgConnectionConfig;
}

/** 要打开的数据库目标。 */
export type DbTarget = SqliteTarget | PostgresTarget;

/** 打开数据库的入参。 */
export interface DbOpenInput {
  target: DbTarget;
}

/** 读取一页数据的入参。 */
export interface DbRowsInput {
  target: DbTarget;
  table: string;
  limit?: number;
  offset?: number;
}

/** 读取结构的入参。 */
export interface DbStructureInput {
  target: DbTarget;
  table: string;
}

/** 行更新的入参。 */
export interface DbRowUpdateInput {
  target: DbTarget;
  table: string;
  /** 行身份：sqlite = rowid 数字；postgres = 主键值的 JSON 串。 */
  rowid: string | number;
  changes: Record<string, unknown>;
}

/** 行插入的入参。 */
export interface DbRowInsertInput {
  target: DbTarget;
  table: string;
  values: Record<string, unknown>;
}

/** 行删除的入参。 */
export interface DbRowDeleteInput {
  target: DbTarget;
  table: string;
  rowid: string | number;
}

/** SQL 查询的入参。 */
export interface DbQueryInput {
  target: DbTarget;
  sql: string;
  limit?: number;
  readOnly?: boolean;
}

/**
 * 一个数据库适配器。
 *
 * 方法允许同步或异步返回：sqlite 是同步实现（保持原样，不为了 pg 把整套改成 async），
 * postgres 是异步实现。RPC 层本来就 await，两边都能接。
 */
export interface DbAdapter {
  /** 稳定种类标识（RPC 可透传 kind 选择适配器）。 */
  readonly kind: DbKind;
  /** 展示名（客户端标签 / 日志）。 */
  readonly label: string;
  /** 打开数据库并返回表 / 视图概览。 */
  open(input: DbOpenInput): DbOverview | Promise<DbOverview>;
  /** 读取一张表 / 视图的一页数据。 */
  rows(input: DbRowsInput): DbTablePage | Promise<DbTablePage>;
  /** 读取一张表 / 视图的结构（DDL / 列 / 索引 / 外键）。 */
  structure(input: DbStructureInput): DbTableStructure | Promise<DbTableStructure>;
  /** 按行身份更新一行。 */
  rowUpdate(input: DbRowUpdateInput): DbRowChange | Promise<DbRowChange>;
  /** 插入一行。 */
  rowInsert(input: DbRowInsertInput): DbRowChange | Promise<DbRowChange>;
  /** 按行身份删除一行。 */
  rowDelete(input: DbRowDeleteInput): DbRowChange | Promise<DbRowChange>;
  /** 执行任意 SQL（多语句 / 多结果集）。 */
  query(input: DbQueryInput): DbQueryResult | Promise<DbQueryResult>;
}
