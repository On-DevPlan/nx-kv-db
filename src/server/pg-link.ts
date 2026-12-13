// PostgreSQL 连接串解析：把一整条连接串拆成插件用的连接参数。
//
// 支持四种形式（go-ah / GoFrame 的惯用写法与标准 URL 写法）：
//   用户:口令@tcp(主机:端口)/库名?sslmode=disable&timezone=Asia/Shanghai   ← GoFrame 原样
//   pgsql:用户:口令@tcp(主机:端口)/库名?sslmode=disable&timezone=Asia/Shanghai
//   postgres:用户:口令@tcp(主机:端口)/库名?sslmode=disable&timezone=Asia/Shanghai
//   postgres://用户:口令@主机:端口/库名?sslmode=disable&timezone=Asia/Shanghai
//
// 为什么要自己做这件事：插件的连接登记是「字段式」的，而实际配置里最常出现的
// 恰恰是一整条连接串。让用户粘一次，比让他把主机 / 端口 / 库名逐个抄一遍可靠 ——
// 抄错一个字符的表现往往是「连上了，但一张表都没有」，而不是报错。
//
// 「postgres:」前缀有歧义：「postgres」本身也常是用户名。所以判据是**前缀后面
// 还有没有冒号**：有（用户:口令 两段）才当协议前缀，没有就当用户名的一部分 ——
// 「postgres:口令@tcp(主机:端口)/库名」按「用户 postgres」解，而不是「用户 口令」。
//
// 口令只在本模块内部流转：解析结果里的 password 进服务端存储，不回传界面。
// 展示给界面的一律是脱敏形态（maskPgLink）。
import type { PgConnectionConfig } from './adapters/types.js';

/** 默认端口。 */
export const PG_DEFAULT_PORT = 5432;
/** 默认 schema（连接串没写 search_path 时用）。 */
export const PG_DEFAULT_SCHEMA = 'public';

/** 连接串解析出来的连接参数（password 只留在服务端）。 */
export interface PgLinkParts {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  /** 连接串里 search_path 的第一段；没写就是默认 schema。 */
  schema: string;
  /** 连接串里是否**显式**写了 search_path。 */
  hasSearchPath: boolean;
  ssl: boolean;
  /** 会话时区（timezone 参数）；空 = 用服务端默认。 */
  timezone: string;
  /** 连接超时（毫秒）；0 = 用驱动默认。 */
  connectTimeoutMs: number;
  /** 会话名（application_name 参数）。 */
  applicationName: string;
  /** 认识但不生效的参数名：告诉用户「这条参数本插件不认」，不静默吞掉。 */
  unknown: string[];
}

/** 时区白名单：只放常见写法（Asia/Shanghai、UTC、+08:00）。 */
const TIMEZONE_RE = /^[A-Za-z0-9_+/-]+(:[A-Za-z0-9_+/-]+)?$/;

/** 连接串里认识的参数。 */
const KNOWN_PARAMS = new Set([
  'sslmode',
  'ssl',
  'search_path',
  'timezone',
  'connect_timeout',
  'application_name',
]);

/** 主机名：字母数字点横线，或 IPv6 段。 */
const HOST_RE = /^[A-Za-z0-9._-]+$/;
/** IPv6（至少两段，允许 :: 这样的压缩写法）。 */
const HOST_V6_RE = /^[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,7}$/;

/**
 * 明确不是 PostgreSQL 的协议前缀。
 *
 * GoFrame 的 DSN 形状对所有数据库都一样（用户:口令@tcp(主机:端口)/库名），
 * 所以「不带前缀」这一形式没法靠形状认出 MySQL 来。但**带**前缀的能：
 * mysql:… 明确不是 PostgreSQL，直接说清楚比连上去再报错好。
 */
const NON_PG_SCHEMES = new Set(['mysql', 'mariadb', 'mongodb', 'redis', 'mssql', 'oracle', 'sqlite']);

/** 判断是不是本插件认识的连接串形式。 */
export function isPgLink(raw: string): boolean {
  const text = String(raw || '').trim();
  if (!text) return false;
  // pgsql: / postgres: / postgresql:（含 postgres:// 这种 URL 形态）。
  if (/^(pgsql|postgres|postgresql):/i.test(text)) return true;
  // 裸 GoFrame 写法：用户:口令@tcp(主机:端口)/库名（协议前缀省略）。
  // 只看「有没有 @tcp(」：口令里也可能带 @，按前缀匹配会认不出来。
  return /@(tcp|unix)\(/i.test(text);
}

/** 连接串里没有口令时返回空串；口令只在本模块内部流转。 */
function splitUserInfo(userinfo: string): { user: string; password: string } {
  const at = userinfo.indexOf(':');
  if (at < 0) return { user: userinfo, password: '' };
  // 口令里可以带冒号：只在**第一个**冒号处切。
  return { user: userinfo.slice(0, at), password: userinfo.slice(at + 1) };
}

/** 主机:端口 → 主机 / 端口。IPv6 的方括号去掉（驱动要裸地址）。 */
function splitHostPort(addr: string): { host: string; port: number } {
  const text = String(addr || '').trim();
  if (!text) return { host: '', port: PG_DEFAULT_PORT };
  const colon = text.lastIndexOf(':');
  if (colon > 0) {
    const tail = text.slice(colon + 1);
    if (/^\d+$/.test(tail)) {
      const port = Number(tail);
      if (port > 0 && port <= 65535) {
        return { host: text.slice(0, colon).replace(/^\[(.*)\]$/, '$1'), port };
      }
    }
  }
  return { host: text.replace(/^\[(.*)\]$/, '$1'), port: PG_DEFAULT_PORT };
}

/** 解析 pgsql: 形式（GoFrame 惯用写法）。 */
function parsePgsqlForm(body: string): {
  userinfo: string;
  host: string;
  port: number;
  database: string;
} {
  const text = body.trim();
  const close = text.lastIndexOf(')');
  if (close >= 0) {
    // tcp(主机:端口) 形式：地址在最后一对括号里，库名在括号之后。
    const open = text.lastIndexOf('(', close);
    if (open < 0) throw new Error('连接串的 tcp(...) 写法不完整');
    const head = text.slice(0, open); // 形如 "用户:口令@tcp"
    const at = head.lastIndexOf('@');
    if (at < 0) throw new Error('连接串缺少 @：应为 用户:口令@tcp(主机:端口)/库名');
    const addr = splitHostPort(text.slice(open + 1, close));
    return {
      userinfo: head.slice(0, at),
      host: addr.host,
      port: addr.port,
      database: text.slice(close + 1).replace(/^\//, '').trim(),
    };
  }
  // 用户:口令@主机:端口/库名
  const slash = text.lastIndexOf('/');
  const addrPart = slash >= 0 ? text.slice(0, slash) : text;
  const database = slash >= 0 ? text.slice(slash + 1).trim() : '';
  const at = addrPart.lastIndexOf('@');
  if (at < 0) throw new Error('连接串缺少 @：应为 用户:口令@主机:端口/库名');
  const addr = splitHostPort(addrPart.slice(at + 1));
  return { userinfo: addrPart.slice(0, at), host: addr.host, port: addr.port, database };
}

/** 解析 postgres:// / postgresql:// 形式（标准 URL）。 */
function parseUrlForm(raw: string): {
  userinfo: string;
  host: string;
  port: number;
  database: string;
} {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('连接串不是合法的 URL');
  }
  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  if (scheme !== 'postgres' && scheme !== 'postgresql') {
    throw new Error(`不认识的连接串协议：${scheme}`);
  }
  const user = decodeURIComponent(url.username || '');
  const password = decodeURIComponent(url.password || '');
  const addr = splitHostPort(url.hostname ? `${url.hostname.replace(/^\[(.*)\]$/, '$1')}${url.port ? `:${url.port}` : ''}` : '');
  return {
    userinfo: password ? `${user}:${password}` : user,
    host: addr.host,
    port: addr.port,
    database: decodeURIComponent(url.pathname || '').replace(/^\//, '').trim(),
  };
}

/** 把查询串里的参数落到连接参数上；不认识的参数名收进 unknown。 */
function applyParams(parts: PgLinkParts, params: URLSearchParams): void {
  for (const [rawKey, value] of params) {
    const key = rawKey.trim().toLowerCase();
    if (!KNOWN_PARAMS.has(key)) {
      if (!parts.unknown.includes(rawKey)) parts.unknown.push(rawKey);
      continue;
    }
    switch (key) {
      case 'sslmode': {
        const mode = value.trim().toLowerCase();
        if (mode === 'disable' || mode === 'allow' || mode === 'prefer') {
          // prefer 也当关闭：node-postgres 的 SSL 协商不会在服务端不支持时回退，
          // 把 prefer 当 require 会让「服务端没开 SSL」的库直接连不上。
          parts.ssl = false;
        } else if (mode === 'require' || mode === 'verify-ca' || mode === 'verify-full') {
          parts.ssl = true;
        } else {
          throw new Error(`看不懂的 sslmode：${value}`);
        }
        break;
      }
      case 'ssl': {
        const flag = value.trim().toLowerCase();
        if (flag === 'true' || flag === '1' || flag === 'on') parts.ssl = true;
        else if (flag === 'false' || flag === '0' || flag === 'off') parts.ssl = false;
        else throw new Error(`看不懂的 ssl：${value}`);
        break;
      }
      case 'search_path': {
        const first = value
          .split(',')
          .map((x) => x.trim().replace(/^"|"$/g, ''))
          .find(Boolean);
        if (first) {
          parts.schema = first;
          parts.hasSearchPath = true;
        }
        break;
      }
      case 'timezone': {
        const zone = value.trim();
        if (!zone) break;
        if (!TIMEZONE_RE.test(zone)) {
          throw new Error(`看不懂的 timezone：${value}`);
        }
        parts.timezone = zone;
        break;
      }
      case 'connect_timeout': {
        const seconds = Number(value.trim());
        if (!Number.isFinite(seconds) || seconds < 0) {
          throw new Error(`看不懂的 connect_timeout：${value}`);
        }
        parts.connectTimeoutMs = Math.round(seconds * 1000);
        break;
      }
      case 'application_name': {
        parts.applicationName = value.trim();
        break;
      }
      default:
        break;
    }
  }
}

/**
 * tcp 形式里，「开头那段是不是协议前缀」的判断。
 *
 * pgsql: 一定是协议前缀。postgres: / postgresql: 不一定 —— 「postgres」本身
 * 常是用户名，所以看**前缀后面还有没有冒号**（用户:口令 两段才算协议）。
 * 判断范围只限 userinfo 段（第一个括号之前）：端口里的冒号不算数。
 */
function tcpBodyOf(head: string): string {
  const pg = /^pgsql:/i.exec(head);
  if (pg) return head.slice(pg[0].length);
  const other = /^(postgres|postgresql):/i.exec(head);
  if (!other) return head;
  const rest = head.slice(other[0].length);
  const addrStart = rest.indexOf('(');
  const userinfoPart = addrStart >= 0 ? rest.slice(0, addrStart) : rest;
  const at = userinfoPart.lastIndexOf('@');
  const userinfo = at >= 0 ? userinfoPart.slice(0, at) : userinfoPart;
  // userinfo 里没有冒号 → 开头那段是用户名，不是协议。
  return userinfo.includes(':') ? rest : head;
}

/**
 * 解析一条 PostgreSQL 连接串。
 *
 * 解析不出来就抛错（带原因），不返回半截结果 —— 半截连接串连上去的样子是
 * 「连上了但一张表都没有」，比直接报错难查得多。
 */
export function parsePgLink(raw: string): PgLinkParts {
  const text = String(raw || '').trim();
  if (!text) throw new Error('连接串为空');

  // 明确是别的数据库的协议：当场说清楚，别让它连上去再报错。
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(text);
  if (scheme && NON_PG_SCHEMES.has(scheme[1]!.toLowerCase())) {
    throw new Error(`连接串是 ${scheme[1]} 的写法；本插件只认 pgsql（PostgreSQL）的连接串`);
  }

  const qIndex = text.indexOf('?');
  const query = qIndex >= 0 ? text.slice(qIndex + 1) : '';
  const head = qIndex >= 0 ? text.slice(0, qIndex) : text;

  let userinfo = '';
  let host = '';
  let port = PG_DEFAULT_PORT;
  let database = '';

  if (/^postgres(ql)?:\/\//i.test(head)) {
    const parsed = parseUrlForm(head);
    userinfo = parsed.userinfo;
    host = parsed.host;
    port = parsed.port;
    database = parsed.database;
  } else if (/^pgsql:/i.test(head) || /^(postgres|postgresql):/i.test(head) || /@(tcp|unix)\(/i.test(head)) {
    // tcp 形式：pgsql: 前缀 / postgres: 前缀 / 什么都不带（GoFrame 原样）。
    const parsed = parsePgsqlForm(tcpBodyOf(head));
    userinfo = parsed.userinfo;
    host = parsed.host;
    port = parsed.port;
    database = parsed.database;
  } else {
    throw new Error(
      '连接串要长成 用户:口令@tcp(主机:端口)/库名、pgsql:… 或 postgres://用户:口令@主机:端口/库名',
    );
  }

  const { user, password } = splitUserInfo(userinfo);
  if (!host) throw new Error('连接串里没有主机地址');
  if (!HOST_RE.test(host) && !HOST_V6_RE.test(host)) {
    throw new Error(`连接串里的主机地址看不懂：${host}`);
  }
  if (!user) throw new Error('连接串里没有用户名');
  if (!database) throw new Error('连接串里没有数据库名');

  const parts: PgLinkParts = {
    host,
    port,
    user,
    password,
    database,
    schema: PG_DEFAULT_SCHEMA,
    hasSearchPath: false,
    ssl: false,
    timezone: '',
    connectTimeoutMs: 0,
    applicationName: '',
    unknown: [],
  };
  if (query) applyParams(parts, new URLSearchParams(query));
  return parts;
}

/**
 * 连接串的脱敏形态：口令换成 ***。
 *
 * 界面只看得见这个 —— 连接串原文（含口令）留在服务端的库里。
 *
 * 脱敏按位置做，不靠「认出整条连接串」：先定位最后一个 @（口令里带 @ 时也是它
 * 之前的那个才对），再把 userinfo 段里**第一个冒号之后**的内容整段换成 ***。
 * 认不出来的连接串也要脱敏 —— 宁可多遮一点，也不许漏出口令。
 */
export function maskPgLink(raw: string): string {
  const text = String(raw || '');
  const at = text.lastIndexOf('@');
  if (at < 0) return text;
  const head = text.slice(0, at);
  const tail = text.slice(at);
  // 协议前缀：只有「去掉前缀后 userinfo 里还有冒号」才当协议，
  // 否则「pgsql:口令@tcp(...)」这种会被当成「用户 pgsql」。
  const url = /^(postgres(?:ql)?:\/\/)/.exec(head);
  const tcp = /^pgsql:/.exec(head);
  let prefix = '';
  let userinfo = head;
  if (url) {
    prefix = url[0];
    userinfo = head.slice(prefix.length);
  } else if (tcp && head.slice(tcp[0].length).includes(':')) {
    prefix = tcp[0];
    userinfo = head.slice(prefix.length);
  }
  const colon = userinfo.indexOf(':');
  if (colon < 0) return text; // 没有口令段，没什么可遮的
  return `${prefix}${userinfo.slice(0, colon)}:***${tail}`;
}

/** 连接串 → 连接参数（口令在这里被带出来，只给服务端用）。 */
export function configFromLink(raw: string, fallback?: Partial<PgConnectionConfig>): PgConnectionConfig {
  const parts = parsePgLink(raw);
  return {
    host: parts.host,
    port: parts.port,
    user: parts.user,
    password: parts.password,
    database: parts.database,
    schema: parts.schema,
    ssl: parts.ssl,
    timezone: parts.timezone || undefined,
    connectTimeoutMs: parts.connectTimeoutMs || undefined,
    applicationName: parts.applicationName || undefined,
    ...fallback,
  };
}
