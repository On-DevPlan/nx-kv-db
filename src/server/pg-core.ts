// PostgreSQL 运行时底座：连接池缓存、借连接执行、错误判定、值的归一与绑定。
//
// 目录查询（pg_class）、结构（索引 / 外键 / DDL）、行 CRUD 与多语句查询都不在这里，
// 但都建立在这一层上。
//
// 安全约定：口令只进连接池键的哈希，不进日志、不回 UI；标识符只在目录白名单
// 校验之后才调用 quoting 函数。
import { Pool, types as pgTypes } from 'pg';
import type { PoolClient } from 'pg';
import type { PgConnectionConfig } from './adapters/types.js';

/** 客户端默认页大小（与 UI 的 200/页保持一致）。 */
export const PG_PAGE_SIZE = 200;
/** 单页行数上限（防止误把整张大表拉进浏览器）。 */
export const PG_MAX_LIMIT = 500;
/** SQL 查询单条结果集的行数上限。 */
export const PG_MAX_QUERY_LIMIT = 1000;
/** 统计行数的超时（毫秒）：大表不至于把整个概览拖死。 */
export const PG_COUNT_TIMEOUT_MS = 5000;
/** 一条语句里合并统计多少张表（概览批量数行数用）。 */
export const PG_COUNT_CHUNK_SIZE = 25;

// 时间戳按**原始文本**取回：驱动默认解析成 JS Date，微秒会被截成毫秒，
// 拿它当主键定位会 changed=0。原始文本保留全部精度，界面直接显示也更好读。
pgTypes.setTypeParser(pgTypes.builtins.TIMESTAMP, (v: string) => v);
pgTypes.setTypeParser(pgTypes.builtins.TIMESTAMPTZ, (v: string) => v);
pgTypes.setTypeParser(pgTypes.builtins.DATE, (v: string) => v);
// int8 / numeric 也按文本取：超出 Number 安全整数范围的值不该被静默截断。
pgTypes.setTypeParser(pgTypes.builtins.INT8, (v: string) => v);

const pools = new Map<string, Pool>();

/** 只用来区分「口令变了没」：不进日志、不进键的可读部分。 */
function hash(text: string): string {
  let h = 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export function errMsg(e: unknown): string {
  return String((e as Error)?.message || e);
}

/** 脱敏标签：口令不进 UI，也不进最近记录。 */
export function pgLabel(cfg: PgConnectionConfig): string {
  return `postgres://${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database}`;
}

/**
 * 连接池的键：口令也进去，改了口令必须换池，否则旧池还拿旧凭据连。
 *
 * schema **不在**键里：它只决定「列哪些表」（目录查询按它过滤），跟连接本身
 * 无关。不放进来就不会为同一个库的不同 schema 各开一个池，白白多占服务端连接数。
 */
function poolKey(cfg: PgConnectionConfig): string {
  return [
    `${cfg.host}:${cfg.port}/${cfg.database}`,
    `#${cfg.user}`,
    `#${cfg.ssl ? 1 : 0}`,
    `#${cfg.timezone || ''}`,
    `#${cfg.connectTimeoutMs || 0}`,
    `#${cfg.applicationName || ''}`,
    `#${hash(cfg.password)}`,
  ].join('');
}

/**
 * 会话级启动参数（options）。
 *
 * 连接串里的 timezone 只能靠这个传：node-postgres 没有 timezone 配置项，
 * 得用 libpq 的 options 把它交给服务端。
 */
function optionsOf(cfg: PgConnectionConfig): string | undefined {
  const zone = String(cfg.timezone || '').trim();
  if (!zone) return undefined;
  // 白名单再过一遍：options 是拼进启动包的字符串，不能带引号或分号。
  if (!/^[A-Za-z0-9_+/-]+(:[A-Za-z0-9_+/-]+)?$/.test(zone)) {
    throw new Error(`时区写法不支持：${zone}`);
  }
  return `-c timezone=${zone}`;
}

/** 连接池按 DSN 缓存：每次请求新建连接会把服务端连接数打满。 */
function poolOf(cfg: PgConnectionConfig): Pool {
  const key = poolKey(cfg);
  let pool = pools.get(key);
  if (!pool) {
    pool = new Pool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      database: cfg.database,
      ssl: cfg.ssl ? { rejectUnauthorized: false } : false,
      application_name: cfg.applicationName || undefined,
      options: optionsOf(cfg),
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: Number(cfg.connectTimeoutMs) || 8_000,
    });
    // 空闲连接被服务端掐断时池会自己丢弃；不冒泡成未处理异常。
    pool.on('error', () => {});
    pools.set(key, pool);
  }
  return pool;
}

/** 释放某个配置对应的连接池（连接被改 / 被删时调用）。 */
export async function closePool(cfg: PgConnectionConfig): Promise<void> {
  const key = poolKey(cfg);
  const pool = pools.get(key);
  if (!pool) return;
  pools.delete(key);
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
}

/** 关掉所有连接池（测试与进程退出用）。 */
export async function closeAllPools(): Promise<void> {
  const all = [...pools.values()];
  pools.clear();
  for (const pool of all) {
    try {
      await pool.end();
    } catch {
      /* ignore */
    }
  }
}

/** 标识符转义（双引号）。只在校验过的目录结果上使用。 */
export function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** 连接级错误：换一条新连接重试有意义。 */
function isConnError(e: unknown): boolean {
  const code = String((e as { code?: string })?.code || '');
  const msg = String((e as Error)?.message || e || '');
  if (['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNREFUSED'].includes(code)) {
    return true;
  }
  return /connection terminated|socket hang up|server closed the connection|too many connections|Client has encountered a connection error/i.test(
    msg,
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 借一条连接跑活；出错时把这条连接丢掉（不复用）。
 *
 * 为什么出错就丢：失败的事务 / 半截的连接留在池里，下一次请求会拿到一条坏连接，
 * 表现为「第一次好好的，之后一直 ECONNRESET」。
 *
 * 只有取连接失败（还没发任何 SQL）才自动重试一次。**已经发过 SQL 就不再重试**：
 * 写语句可能已被服务端执行、只是响应在路上断了，重试就等于重复删除 / 重复插入。
 */
export async function withClient<T>(
  cfg: PgConnectionConfig,
  fn: (client: PoolClient) => Promise<T>,
  opts: { retry?: boolean } = {},
): Promise<T> {
  const pool = poolOf(cfg);
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let client: PoolClient;
    try {
      client = await pool.connect();
    } catch (e) {
      lastError = e;
      if (attempt === 0) {
        await sleep(200);
        continue;
      }
      throw e;
    }
    try {
      const out = await fn(client);
      try {
        client.release();
      } catch {
        /* ignore */
      }
      return out;
    } catch (e) {
      lastError = e;
      try {
        client.release(true);
      } catch {
        /* ignore */
      }
      // 默认不重试：fn 里已经可能发过写语句，重跑会重复生效。
      if (opts.retry && attempt === 0 && isConnError(e)) continue;
      throw e;
    }
  }
  throw lastError;
}

/** 把 pg 返回的值转成可 JSON 传输的形状。 */
export function normalizeValue(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return `<blob ${v.byteLength} bytes>`;
  if (typeof v === 'bigint') return String(v);
  return v;
}

export function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row || {})) out[k] = normalizeValue(v);
  return out;
}

/**
 * 行身份 = 主键值的 JSON（列序固定，客户端只当不透明串用）。
 *
 * 这里**不能**过 normalizeValue：给界面看的值可以降精度（时间到毫秒、blob 写成占位文本），
 * 但拿它当 WHERE 条件会定位不到行（timestamptz 的微秒、bytea 的内容都丢了）。
 * 所以身份里放驱动给的原始值：Date → ISO（保留全部小数秒）、二进制 → base64。
 */
function identityValue(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return { __bytea: Buffer.from(v).toString('base64') };
  if (typeof v === 'bigint') return String(v);
  return v ?? null;
}

export function identityOf(pkColumns: string[], row: Record<string, unknown>): string {
  const obj: Record<string, unknown> = {};
  for (const col of pkColumns) obj[col] = identityValue(row[col]);
  return JSON.stringify(obj);
}

/** 解析行身份；形状不对直接报错（别拿脏数据去拼 WHERE）。 */
export function parseIdentity(raw: string | number, pkColumns: string[]): Record<string, unknown> {
  let obj: unknown;
  try {
    obj = JSON.parse(String(raw));
  } catch {
    throw new Error('行身份格式不对');
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('行身份格式不对');
  const rec = obj as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const col of pkColumns) {
    if (!(col in rec)) throw new Error(`行身份缺少主键列：${col}`);
    const value = rec[col];
    // bytea 主键：身份里存成 { __bytea: base64 }，还原成 Buffer 再当参数绑定。
    if (value && typeof value === 'object' && '__bytea' in (value as Record<string, unknown>)) {
      out[col] = Buffer.from(String((value as Record<string, unknown>).__bytea || ''), 'base64');
    } else {
      out[col] = value;
    }
  }
  return out;
}

/** 写库前的值收敛：类型不对要在写库前暴露，不静默序列化。 */
export function bindValue(v: unknown, colType: string): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') return v;
  if (v instanceof Date) return v;
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (Array.isArray(v)) return v;
  if (typeof v === 'object') {
    const t = String(colType || '').toLowerCase();
    // json / jsonb 交给驱动序列化；其余对象按 JSON 文本存。
    if (t === 'json' || t === 'jsonb') return v;
    return JSON.stringify(v);
  }
  return String(v);
}
