// PostgreSQL 连接登记：插件自有表存连接参数（口令不出服务端）。
//
// 为什么口令不回传 UI：连接一旦登记，浏览 / 编辑 / 查询都在服务端用连接参数发起，
// 插件 UI 只需要「哪个连接」的 id。口令留在插件自己的库里，UI 只知道「有没有口令」。
//
// 删除走软删（deleted_at）：界面上给「撤回」按钮 + 回收箱，不反复确认。
import { randomUUID } from 'node:crypto';
import type { PluginDb } from 'nx-kv/plugin-sdk';
import type { PgConnectionConfig } from './adapters/types.js';

/** 界面上看得到的连接（不含口令）。 */
export interface PgConnectionView {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  database: string;
  schema: string;
  ssl: boolean;
  /** 口令来源：内联口令 / 环境变量名 / 都没有。 */
  passwordKind: 'inline' | 'env' | 'none';
  /** 环境变量名（passwordKind = env 时有值）。 */
  passwordEnv: string;
  /** 是否在回收站（软删）。 */
  deleted: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

/** 服务端用的连接记录（含口令）。 */
export interface PgConnectionRecord extends PgConnectionView {
  password: string;
}

/** 建表语句（幂等；由 migrateStorage 调用）。 */
export const CREATE_CONNECTIONS_SQL =
  'CREATE TABLE IF NOT EXISTS kvdb_connections (' +
  'id TEXT PRIMARY KEY, ' +
  'name TEXT NOT NULL, ' +
  'host TEXT NOT NULL, ' +
  'port INTEGER NOT NULL, ' +
  'user TEXT NOT NULL, ' +
  'password TEXT NOT NULL DEFAULT "", ' +
  'password_env TEXT NOT NULL DEFAULT "", ' +
  'database TEXT NOT NULL, ' +
  'schema_name TEXT NOT NULL DEFAULT "public", ' +
  'ssl INTEGER NOT NULL DEFAULT 0, ' +
  'sort_order INTEGER NOT NULL DEFAULT 0, ' +
  'created_at INTEGER NOT NULL, ' +
  'updated_at INTEGER NOT NULL, ' +
  'deleted_at INTEGER NOT NULL DEFAULT 0' +
  ')';

interface RawRow {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  password: string;
  password_env: string;
  database: string;
  schema_name: string;
  ssl: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
  deleted_at: number;
}

function toRecord(row: RawRow): PgConnectionRecord {
  const inline = String(row.password || '');
  const env = String(row.password_env || '');
  return {
    id: String(row.id),
    name: String(row.name || ''),
    host: String(row.host || ''),
    port: Number(row.port) || 5432,
    user: String(row.user || ''),
    database: String(row.database || ''),
    schema: String(row.schema_name || 'public'),
    ssl: Number(row.ssl) === 1,
    passwordKind: inline ? 'inline' : env ? 'env' : 'none',
    passwordEnv: env,
    deleted: Number(row.deleted_at) > 0,
    sortOrder: Number(row.sort_order) || 0,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    password: inline,
  };
}

/** 去掉口令后的视图（给 UI）。 */
export function toView(record: PgConnectionRecord): PgConnectionView {
  const { password: _password, ...view } = record;
  return view;
}

/** 列出连接（默认不含回收站里的）。 */
export function listConnections(db: PluginDb, opts?: { deleted?: boolean }): PgConnectionView[] {
  const where = opts?.deleted ? 'WHERE deleted_at > 0' : 'WHERE deleted_at = 0';
  const rows = db.all(
    `SELECT * FROM kvdb_connections ${where} ORDER BY sort_order ASC, created_at ASC`,
  ) as RawRow[];
  return rows.map((row) => toView(toRecord(row)));
}

/** 取一条连接记录（含口令）；取不到抛错。 */
export function getConnectionRecord(db: PluginDb, id: string): PgConnectionRecord {
  const row = db.get('SELECT * FROM kvdb_connections WHERE id = ?', [String(id || '')]) as RawRow | undefined;
  if (!row) throw new Error('连接不存在（可能已被删除）');
  return toRecord(row);
}

/** 连接参数（含口令解析）。口令优先用内联值，其次环境变量。 */
export function configOf(record: PgConnectionRecord): PgConnectionConfig {
  let password = record.password;
  if (!password && record.passwordEnv) password = process.env[record.passwordEnv] ?? '';
  return {
    host: record.host,
    port: record.port,
    user: record.user,
    password,
    database: record.database,
    schema: record.schema,
    ssl: record.ssl,
  };
}

/** 直接用表单参数构造连接配置（测连接用；不落库）。 */
export function configFromParams(input: {
  host?: unknown;
  port?: unknown;
  user?: unknown;
  password?: unknown;
  passwordEnv?: unknown;
  database?: unknown;
  schema?: unknown;
  ssl?: unknown;
}): PgConnectionConfig {
  const inline = String(input?.password || '');
  const env = String(input?.passwordEnv || '').trim();
  return {
    host: String(input?.host || '').trim(),
    port: Number(input?.port) || 5432,
    user: String(input?.user || '').trim(),
    password: inline || (env ? process.env[env] ?? '' : ''),
    database: String(input?.database || '').trim(),
    schema: String(input?.schema || '').trim() || 'public',
    ssl: !!input?.ssl,
  };
}

/** 新增连接。 */
export function addConnection(
  db: PluginDb,
  input: {
    name?: unknown;
    host?: unknown;
    port?: unknown;
    user?: unknown;
    password?: unknown;
    passwordEnv?: unknown;
    database?: unknown;
    schema?: unknown;
    ssl?: unknown;
  },
): PgConnectionView {
  const host = String(input?.host || '').trim();
  if (!host) throw new Error('缺少主机地址');
  const database = String(input?.database || '').trim();
  if (!database) throw new Error('缺少数据库名');
  const user = String(input?.user || '').trim();
  if (!user) throw new Error('缺少用户名');
  const now = Date.now();
  const id = randomUUID();
  const maxRow = db.get('SELECT COALESCE(MAX(sort_order), 0) AS n FROM kvdb_connections') as
    | { n?: number }
    | undefined;
  const sortOrder = Number(maxRow?.n || 0) + 1;
  db.run(
    'INSERT INTO kvdb_connections ' +
      '(id, name, host, port, user, password, password_env, database, schema_name, ssl, sort_order, created_at, updated_at, deleted_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
    [
      id,
      String(input?.name || '').trim() || `${host}/${database}`,
      host,
      Number(input?.port) || 5432,
      user,
      String(input?.password || ''),
      String(input?.passwordEnv || '').trim(),
      database,
      String(input?.schema || '').trim() || 'public',
      input?.ssl ? 1 : 0,
      sortOrder,
      now,
      now,
    ],
  );
  return toView(getConnectionRecord(db, id));
}

/** 改连接（口令留空表示不改）。 */
export function updateConnection(
  db: PluginDb,
  id: string,
  input: {
    name?: unknown;
    host?: unknown;
    port?: unknown;
    user?: unknown;
    password?: unknown;
    passwordEnv?: unknown;
    database?: unknown;
    schema?: unknown;
    ssl?: unknown;
  },
): PgConnectionView {
  const current = getConnectionRecord(db, id);
  const password = input?.password === undefined ? current.password : String(input.password);
  const passwordEnv =
    input?.passwordEnv === undefined ? current.passwordEnv : String(input.passwordEnv).trim();
  db.run(
    'UPDATE kvdb_connections SET name = ?, host = ?, port = ?, user = ?, password = ?, password_env = ?, ' +
      'database = ?, schema_name = ?, ssl = ?, updated_at = ? WHERE id = ?',
    [
      String(input?.name ?? current.name).trim() || current.name,
      String(input?.host ?? current.host).trim(),
      Number(input?.port) || current.port,
      String(input?.user ?? current.user).trim(),
      password,
      passwordEnv,
      String(input?.database ?? current.database).trim(),
      String(input?.schema ?? current.schema).trim() || current.schema,
      input?.ssl === undefined ? (current.ssl ? 1 : 0) : input.ssl ? 1 : 0,
      Date.now(),
      current.id,
    ],
  );
  return toView(getConnectionRecord(db, current.id));
}

/** 软删（进回收箱）。 */
export function softDeleteConnection(db: PluginDb, id: string): PgConnectionView {
  const current = getConnectionRecord(db, id);
  db.run('UPDATE kvdb_connections SET deleted_at = ?, updated_at = ? WHERE id = ?', [
    Date.now(),
    Date.now(),
    current.id,
  ]);
  return toView(getConnectionRecord(db, current.id));
}

/** 从回收箱撤回。 */
export function restoreConnection(db: PluginDb, id: string): PgConnectionView {
  const current = getConnectionRecord(db, id);
  db.run('UPDATE kvdb_connections SET deleted_at = 0, updated_at = ? WHERE id = ?', [
    Date.now(),
    current.id,
  ]);
  return toView(getConnectionRecord(db, current.id));
}

/** 彻底删除（回收箱里的「清除」）。 */
export function purgeConnection(db: PluginDb, id: string): void {
  getConnectionRecord(db, id);
  db.run('DELETE FROM kvdb_connections WHERE id = ?', [String(id)]);
}

/** 取一条记录的「连接身份」，用来判断要不要释放连接池（记录删了/改了凭据）。 */
export function connectionFingerprint(db: PluginDb, id: string): string {
  try {
    return JSON.stringify(configOf(getConnectionRecord(db, id)));
  } catch {
    return '';
  }
}

/** 按给定顺序重排（拖拽手柄）。 */
export function reorderConnections(db: PluginDb, ids: unknown): PgConnectionView[] {
  const wanted = Array.isArray(ids) ? ids.map((x) => String(x)) : [];
  // 只在这几个连接原本占的槽位里重排：别的连接（别的 schema / 回收箱外的）不该被挤走。
  const current = listConnections(db).map((item) => item.id);
  const wantedSet = new Set(wanted);
  const slots: number[] = [];
  current.forEach((id, index) => {
    if (wantedSet.has(id)) slots.push(index);
  });
  const next = [...current];
  wanted.forEach((id, i) => {
    if (slots[i] === undefined) next.push(id);
    else next[slots[i]!] = id;
  });
  next.forEach((id, index) => {
    db.run('UPDATE kvdb_connections SET sort_order = ? WHERE id = ?', [index + 1, id]);
  });
  return listConnections(db);
}
