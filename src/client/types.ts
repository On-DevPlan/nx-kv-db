// 客户端与服务端 RPC 共用的数据形状。
// 这里独立声明，避免 client bundle 反向依赖宿主包。

/** 支持的数据库种类。 */
export type DbKind = 'sqlite' | 'postgres';

/** 当前打开的数据源（跨页面共享的一「当前目标」）。 */
export interface DbTargetRef {
  kind: DbKind;
  /** sqlite：文件绝对路径。 */
  path?: string;
  /** postgres：已登记的连接 id。 */
  connectionId?: string;
  /** 展示名。 */
  label: string;
}

export interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notNull: boolean;
  pk: boolean;
  defaultValue?: string | null;
  /** 生成列：插入时不能给值（撤回删除时跳过它）。 */
  generated?: boolean;
}

export interface TableInfo {
  name: string;
  type: 'table' | 'view';
  count: number;
  columns: ColumnInfo[];
  rowid: boolean;
  error?: string;
}

export interface DbOverview {
  target: string;
  kind: DbKind;
  /** postgres = 这次看的 schema。 */
  schema?: string;
  size: number;
  userVersion: number;
  tables: TableInfo[];
  views: TableInfo[];
}

export interface TablePage {
  target: string;
  kind: DbKind;
  table: string;
  type: 'table' | 'view';
  count: number;
  columns: ColumnInfo[];
  rowid: boolean;
  editable: boolean;
  rows: Record<string, unknown>[];
  limit: number;
  offset: number;
}

export interface TableStructure {
  target: string;
  kind: DbKind;
  table: string;
  type: 'table' | 'view';
  sql: string;
  columns: ColumnInfo[];
  indexes: Array<{ name: string; unique: boolean; columns: string[]; sql: string }>;
  foreignKeys: Array<{ from: string; table: string; to: string; onUpdate: string; onDelete: string }>;
}

export interface StatementResult {
  sql: string;
  kind: 'rows' | 'change';
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  changes: number;
  lastInsertRowid: number | null;
  error: string;
}

export interface QueryResult {
  target: string;
  kind: DbKind;
  readOnly: boolean;
  statements: StatementResult[];
  elapsedMs: number;
}

export interface RowChange {
  table: string;
  changed: number;
  rowid?: string | number;
}

/** 最近打开过的目标（sqlite 文件 / postgres 连接）。 */
export interface RecentTarget {
  /** 定位键：sqlite = 绝对路径；postgres = `pg:<连接 id>`。 */
  key: string;
  kind: DbKind;
  label: string;
  openedAt: number;
}

/** 最近执行过的 SQL。 */
export interface RecentQuery {
  sql: string;
  at: number;
}

/** 已登记的 PostgreSQL 连接（服务端不把口令回传）。 */
export interface PgConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  database: string;
  schema: string;
  ssl: boolean;
  /** 口令来源：内联 / 环境变量 / 没有。 */
  passwordKind: 'inline' | 'env' | 'none';
  passwordEnv: string;
  /** 连接串（口令已脱敏）；没登记连接串时为空串。 */
  linkMasked: string;
  /** 有没有登记连接串。 */
  linkKind: 'none' | 'link';
  /** 会话时区（连接串 timezone 参数）。 */
  timezone: string;
  /** 连接超时（毫秒）；0 = 用驱动默认。 */
  connectTimeoutMs: number;
  /** 会话名（连接串 application_name 参数）。 */
  applicationName: string;
  deleted: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

/** 连接表单的字段（新增 / 编辑共用）。 */
export interface PgConnectionForm {
  id?: string;
  name: string;
  /** 连接串原文（GoFrame 写法 / pgsql:… / postgres://…）；服务端存原文，界面只看得见脱敏形态。 */
  link: string;
  host: string;
  port: number;
  user: string;
  password: string;
  passwordEnv: string;
  database: string;
  schema: string;
  ssl: boolean;
  /** 会话时区（连接串 timezone 参数）。 */
  timezone: string;
  /** 连接超时（毫秒）；0 = 用驱动默认。 */
  connectTimeoutMs: number;
  /** 会话名（连接串 application_name 参数）。 */
  applicationName: string;
  /** schema 是不是用户自己改过的（没改过就听连接串的 search_path）。 */
  schemaTouched: boolean;
}
