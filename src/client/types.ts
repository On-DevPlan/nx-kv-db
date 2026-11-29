// 客户端与服务端 RPC 共用的数据形状（与插件 SDK 的 sqlite 返回结构一致）。
// 这里独立声明，避免 client bundle 反向依赖宿主包。

export interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notNull: boolean;
  pk: boolean;
  defaultValue?: string | null;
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
  path: string;
  size: number;
  userVersion: number;
  tables: TableInfo[];
  views: TableInfo[];
}

export interface TablePage {
  path: string;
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
  path: string;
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
  path: string;
  readOnly: boolean;
  statements: StatementResult[];
  elapsedMs: number;
}

export interface RecentFile {
  path: string;
  openedAt: number;
}

export interface RecentQuery {
  sql: string;
  at: number;
}

export interface RowChange {
  table: string;
  changed: number;
  rowid?: number;
}
