// PostgreSQL 连接登记：插件自有表存连接参数（口令不出服务端）。
//
// 为什么口令不回传 UI：连接一旦登记，浏览 / 编辑 / 查询都在服务端用连接参数发起，
// 插件 UI 只需要「哪个连接」的 id。口令留在插件自己的库里，UI 只知道「有没有口令」。
//
// 连接串（link）：除了逐字段填，也可以直接粘一条连接串（pgsql:… 或 postgres://…）。
// 连接串里含口令，所以原文只存服务端，回给界面的是脱敏形态。
//
// 删除走软删（deleted_at）：界面上给「撤回」按钮 + 回收箱，不反复确认。
import { randomUUID } from 'node:crypto';
import type { PluginDb } from 'nx-kv/plugin-sdk';
import type { PgConnectionConfig } from './adapters/types.js';
import { maskPgLink, parsePgLink, PG_DEFAULT_PORT, PG_DEFAULT_SCHEMA } from './pg-link.js';

/** 界面上看得到的连接（不含口令，也不含连接串原文）。 */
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
  /** 是否在回收站（软删）。 */
  deleted: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

/** 服务端用的连接记录（含口令与连接串原文）。 */
export interface PgConnectionRecord extends PgConnectionView {
  password: string;
  /** 连接串原文（含口令）。 */
  link: string;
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
  'link TEXT NOT NULL DEFAULT "", ' +
  'timezone TEXT NOT NULL DEFAULT "", ' +
  'connect_timeout INTEGER NOT NULL DEFAULT 0, ' +
  'application_name TEXT NOT NULL DEFAULT "", ' +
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
  link?: string;
  timezone?: string;
  connect_timeout?: number;
  application_name?: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
  deleted_at: number;
}

/** 表里现有的列名（用来判断要不要补列）。 */
function columnNames(db: PluginDb, table: string): string[] {
  try {
    const rows = db.all(`PRAGMA table_info(${table})`) as Array<{ name?: string }>;
    return rows.map((r) => String(r.name || ''));
  } catch {
    return [];
  }
}

/**
 * 给老库补上后来新增的列（幂等）。
 *
 * CREATE TABLE IF NOT EXISTS 对**已存在**的表不会补列，所以升级必须显式 ALTER。
 * 用 PRAGMA table_info 先看一眼有没有，缺哪列补哪列 —— 重复调用不会报错。
 */
export function ensureConnectionColumns(db: PluginDb): void {
  const cols = columnNames(db, 'kvdb_connections');
  if (!cols.length) return; // 表还没建（首次激活时 CREATE 会建齐）
  const add = (name: string, decl: string) => {
    if (!cols.includes(name)) db.exec(`ALTER TABLE kvdb_connections ADD COLUMN ${name} ${decl}`);
  };
  add('link', "TEXT NOT NULL DEFAULT ''");
  add('timezone', "TEXT NOT NULL DEFAULT ''");
  add('connect_timeout', 'INTEGER NOT NULL DEFAULT 0');
  add('application_name', "TEXT NOT NULL DEFAULT ''");
}

function toRecord(row: RawRow): PgConnectionRecord {
  const inline = String(row.password || '');
  const env = String(row.password_env || '');
  const link = String(row.link || '');
  return {
    id: String(row.id),
    name: String(row.name || ''),
    host: String(row.host || ''),
    port: Number(row.port) || PG_DEFAULT_PORT,
    user: String(row.user || ''),
    database: String(row.database || ''),
    schema: String(row.schema_name || PG_DEFAULT_SCHEMA),
    ssl: Number(row.ssl) === 1,
    passwordKind: inline ? 'inline' : env ? 'env' : 'none',
    passwordEnv: env,
    linkMasked: link ? maskPgLink(link) : '',
    linkKind: link ? 'link' : 'none',
    timezone: String(row.timezone || ''),
    connectTimeoutMs: Number(row.connect_timeout) || 0,
    applicationName: String(row.application_name || ''),
    deleted: Number(row.deleted_at) > 0,
    sortOrder: Number(row.sort_order) || 0,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    password: inline,
    link,
  };
}

/** 去掉口令后的视图（给 UI）。 */
export function toView(record: PgConnectionRecord): PgConnectionView {
  const { password: _password, link: _link, ...view } = record;
  return view;
}

/** 列出连接（默认不含回收箱里的）。 */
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
    timezone: record.timezone || undefined,
    connectTimeoutMs: record.connectTimeoutMs || undefined,
    applicationName: record.applicationName || undefined,
  };
}

/** 连接登记的入参（表单字段 + 连接串）。 */
export interface ConnectionInput {
  name?: unknown;
  host?: unknown;
  port?: unknown;
  user?: unknown;
  password?: unknown;
  passwordEnv?: unknown;
  database?: unknown;
  schema?: unknown;
  ssl?: unknown;
  /** 连接串原文（pgsql:… 或 postgres://…）。 */
  link?: unknown;
  timezone?: unknown;
  connectTimeout?: unknown;
  applicationName?: unknown;
}

/** 连接参数（表单 + 连接串合成的结果）。 */
interface ConnectionFields {
  host: string;
  port: number;
  user: string;
  password: string;
  passwordEnv: string;
  database: string;
  schema: string;
  ssl: boolean;
  timezone: string;
  connectTimeoutMs: number;
  applicationName: string;
}

/** 表单字段 → 连接参数。 */
function fieldsOf(input: ConnectionInput): ConnectionFields {
  return {
    host: String(input?.host || '').trim(),
    port: Number(input?.port) || PG_DEFAULT_PORT,
    user: String(input?.user || '').trim(),
    password: String(input?.password || ''),
    passwordEnv: String(input?.passwordEnv || '').trim(),
    database: String(input?.database || '').trim(),
    schema: String(input?.schema || '').trim(),
    ssl: !!input?.ssl,
    timezone: String(input?.timezone || '').trim(),
    connectTimeoutMs: Math.max(Number(input?.connectTimeout) || 0, 0),
    applicationName: String(input?.applicationName || '').trim(),
  };
}

/**
 * 连接串覆盖到表单字段上。
 *
 * 规则：连接串在场时，**连接参数**以它为准（主机 / 端口 / 用户 / 库名 / SSL /
 * 附加参数）；连接串里没有口令就沿用表单的口令或口令环境变量。
 *
 * schema 不在这里被覆盖：schema 是插件自己的概念（列哪些表），表单填了就以表单为准；
 * 表单留空才用连接串里 search_path 的第一段。
 */
function applyLink(fields: ConnectionFields, link: string): ConnectionFields {
  const parts = parsePgLink(link);
  return {
    ...fields,
    host: parts.host,
    port: parts.port,
    user: parts.user,
    database: parts.database,
    ssl: parts.ssl,
    timezone: parts.timezone,
    connectTimeoutMs: parts.connectTimeoutMs,
    applicationName: parts.applicationName,
    password: parts.password || fields.password,
    schema: fields.schema || parts.schema,
  };
}

/** 直接用表单参数构造连接配置（测连接用；不落库）。 */
export function configFromParams(input: ConnectionInput): PgConnectionConfig {
  const fields = fieldsOf(input);
  const link = String(input?.link || '').trim();
  const merged = link ? applyLink(fields, link) : fields;
  const schema = merged.schema || PG_DEFAULT_SCHEMA;
  return {
    host: merged.host,
    port: merged.port,
    user: merged.user,
    password: merged.password || (merged.passwordEnv ? process.env[merged.passwordEnv] ?? '' : ''),
    database: merged.database,
    schema,
    ssl: merged.ssl,
    timezone: merged.timezone || undefined,
    connectTimeoutMs: merged.connectTimeoutMs || undefined,
    applicationName: merged.applicationName || undefined,
  };
}

/** 新增连接。 */
export function addConnection(db: PluginDb, input: ConnectionInput): PgConnectionView {
  const link = String(input?.link || '').trim();
  const merged = link ? applyLink(fieldsOf(input), link) : fieldsOf(input);
  const schema = merged.schema || PG_DEFAULT_SCHEMA;
  if (!merged.host) throw new Error('缺少主机地址');
  if (!merged.database) throw new Error('缺少数据库名');
  if (!merged.user) throw new Error('缺少用户名');
  const now = Date.now();
  const id = randomUUID();
  const maxRow = db.get('SELECT COALESCE(MAX(sort_order), 0) AS n FROM kvdb_connections') as
    | { n?: number }
    | undefined;
  const sortOrder = Number(maxRow?.n || 0) + 1;
  db.run(
    'INSERT INTO kvdb_connections ' +
      '(id, name, host, port, user, password, password_env, database, schema_name, ssl, link, timezone, connect_timeout, application_name, sort_order, created_at, updated_at, deleted_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
    [
      id,
      String(input?.name || '').trim() || `${merged.host}/${merged.database}`,
      merged.host,
      merged.port,
      merged.user,
      merged.password,
      merged.passwordEnv,
      merged.database,
      schema,
      merged.ssl ? 1 : 0,
      link,
      merged.timezone,
      merged.connectTimeoutMs,
      merged.applicationName,
      sortOrder,
      now,
      now,
    ],
  );
  return toView(getConnectionRecord(db, id));
}

/**
 * 改连接。
 *
 * 口令留空表示不改；连接串同理 —— 客户端没发 link 字段就沿用已存的，
 * 发了空串表示清掉连接串（回到「表单字段说了算」），发的是已存连接串的
 * 脱敏形态则当作没改（界面把它原样带回来了而已）。
 */
export function updateConnection(db: PluginDb, id: string, input: ConnectionInput): PgConnectionView {
  const current = getConnectionRecord(db, id);
  const password = input?.password === undefined ? current.password : String(input.password);
  const passwordEnv =
    input?.passwordEnv === undefined ? current.passwordEnv : String(input.passwordEnv).trim();

  // 连接串：undefined = 不改；'' = 清掉；脱敏形态 = 当作没改；其余 = 重新解析。
  let link = current.link;
  const incomingLink = input?.link;
  if (incomingLink !== undefined) {
    const raw = String(incomingLink).trim();
    if (!raw) link = '';
    else if (current.link && raw === maskPgLink(current.link)) link = current.link;
    else link = raw;
  }

  const fields: ConnectionFields = {
    host: String(input?.host ?? current.host).trim(),
    port: Number(input?.port) || current.port,
    user: String(input?.user ?? current.user).trim(),
    password,
    passwordEnv,
    database: String(input?.database ?? current.database).trim(),
    schema: String(input?.schema ?? current.schema).trim(),
    ssl: input?.ssl === undefined ? current.ssl : !!input.ssl,
    timezone: String(input?.timezone ?? current.timezone).trim(),
    connectTimeoutMs:
      input?.connectTimeout === undefined ? current.connectTimeoutMs : Math.max(Number(input.connectTimeout) || 0, 0),
    applicationName: String(input?.applicationName ?? current.applicationName).trim(),
  };
  // 有连接串时，连接参数以连接串为准；schema 仍以表单为准（字段为空才用连接串的）。
  const merged = link ? applyLink(fields, link) : fields;
  const schema = merged.schema || PG_DEFAULT_SCHEMA;

  db.run(
    'UPDATE kvdb_connections SET name = ?, host = ?, port = ?, user = ?, password = ?, password_env = ?, ' +
      'database = ?, schema_name = ?, ssl = ?, link = ?, timezone = ?, connect_timeout = ?, application_name = ?, ' +
      'updated_at = ? WHERE id = ?',
    [
      String(input?.name ?? current.name).trim() || current.name,
      merged.host,
      merged.port,
      merged.user,
      merged.password,
      merged.passwordEnv,
      merged.database,
      schema,
      merged.ssl ? 1 : 0,
      link,
      merged.timezone,
      merged.connectTimeoutMs,
      merged.applicationName,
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
