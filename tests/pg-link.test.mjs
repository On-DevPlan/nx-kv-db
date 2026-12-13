// 连接串解析测试：pgsql: 与 postgres:// 两种形式、复杂口令、参数映射、脱敏。
//
// 这条链路的价值全在「用户粘一条真链接进来」上，所以用例都用真链接的形状，
// 而不是规整的假串。链接里的主机与口令是**匿名化**过的（这个仓库是公开的，
// 不能把真服务器的凭据写进版本库）：形状与真实配置一致，值是假的。
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  configFromLink,
  isPgLink,
  maskPgLink,
  parsePgLink,
} from '../src/server/pg-link.ts';

describe('连接串 · pgsql: 形式（go-ah / GoFrame 惯用写法）', () => {
  test('用户那条真实连接串：字段全对', () => {
    const parts = parsePgLink(
      'pgsql:postgres:s3cr3t-pg@tcp(db.internal:5432)/postgres?sslmode=disable&timezone=Asia/Shanghai',
    );
    assert.equal(parts.host, 'db.internal');
    assert.equal(parts.port, 5432);
    assert.equal(parts.user, 'postgres');
    assert.equal(parts.password, 's3cr3t-pg');
    assert.equal(parts.database, 'postgres');
    assert.equal(parts.schema, 'public', '没写 search_path → 默认 public');
    assert.equal(parts.hasSearchPath, false);
    assert.equal(parts.ssl, false, 'sslmode=disable → 不开 SSL');
    assert.equal(parts.timezone, 'Asia/Shanghai');
    assert.equal(parts.connectTimeoutMs, 0);
    assert.deepEqual(parts.unknown, []);
  });

  test('没写端口默认 5432', () => {
    const parts = parsePgLink('pgsql:u:p@tcp(db.internal)/shop');
    assert.equal(parts.host, 'db.internal');
    assert.equal(parts.port, 5432);
    assert.equal(parts.database, 'shop');
  });

  test('口令里带冒号：只在第一个冒号处切', () => {
    const parts = parsePgLink('pgsql:app:pa:ss@tcp(127.0.0.1:5432)/shop');
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, 'pa:ss');
  });

  test('口令里带 @：按最后一个 @ 定位地址', () => {
    const parts = parsePgLink('pgsql:app:p@ss@tcp(127.0.0.1:5432)/shop');
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, 'p@ss');
    assert.equal(parts.host, '127.0.0.1');
    assert.equal(parts.database, 'shop');
  });

  test('IPv6 地址去掉方括号', () => {
    const parts = parsePgLink('pgsql:u:p@tcp([::1]:5432)/shop');
    assert.equal(parts.host, '::1');
    assert.equal(parts.port, 5432);
  });

  test('没有口令就是没有口令', () => {
    const parts = parsePgLink('pgsql:app@tcp(127.0.0.1:5432)/shop');
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, '');
  });
});

describe('连接串 · postgres:// 形式', () => {
  test('URL 形式字段全对，参数也认', () => {
    const parts = parsePgLink(
      'postgres://app:secret@db.local:6543/shop?sslmode=require&search_path=tenant_a&connect_timeout=7&application_name=cli',
    );
    assert.equal(parts.host, 'db.local');
    assert.equal(parts.port, 6543);
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, 'secret');
    assert.equal(parts.database, 'shop');
    assert.equal(parts.schema, 'tenant_a', 'search_path 第一段');
    assert.equal(parts.hasSearchPath, true);
    assert.equal(parts.ssl, true);
    assert.equal(parts.connectTimeoutMs, 7000, '秒 → 毫秒');
    assert.equal(parts.applicationName, 'cli');
  });

  test('URL 里的百分号编码能还原', () => {
    const parts = parsePgLink('postgres://app:p%40ss%3A1@db.local/shop');
    assert.equal(parts.password, 'p@ss:1');
  });

  test('postgresql:// 也认', () => {
    assert.equal(parsePgLink('postgresql://app:p@db.local/shop').host, 'db.local');
  });
});

describe('连接串 · GoFrame 原样（不带协议前缀）', () => {
  test('用户:口令@tcp(主机:端口)/库名 —— 用户那条真实配置就是这么粘的', () => {
    // 这就是用户贴过来的形状：GoFrame 的 DSN 没有协议前缀，
    // 「postgres」是用户名，不是协议名。解析错的表现是「连不上」或「连上但没表」。
    const parts = parsePgLink(
      'postgres:s3cr3t-pg@tcp(203.0.113.10:5432)/postgres?sslmode=disable&timezone=Asia/Shanghai',
    );
    assert.equal(parts.user, 'postgres', 'postgres 是用户名');
    assert.equal(parts.password, 's3cr3t-pg');
    assert.equal(parts.host, '203.0.113.10');
    assert.equal(parts.port, 5432);
    assert.equal(parts.database, 'postgres');
    assert.equal(parts.schema, 'public');
    assert.equal(parts.ssl, false);
    assert.equal(parts.timezone, 'Asia/Shanghai');
  });

  test('别的用户名也一样解', () => {
    const parts = parsePgLink('app:secret@tcp(db.internal:5432)/shop');
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, 'secret');
    assert.equal(parts.host, 'db.internal');
    assert.equal(parts.database, 'shop');
  });

  test('没端口默认 5432', () => {
    const parts = parsePgLink('app:secret@tcp(db.internal)/shop');
    assert.equal(parts.port, 5432);
  });

  test('口令里带冒号：只在第一个冒号处切', () => {
    const parts = parsePgLink('app:pa:ss@tcp(127.0.0.1:5432)/shop');
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, 'pa:ss');
  });

  test('口令里带 @：按最后一个 @ 定位地址', () => {
    const parts = parsePgLink('app:p@ss@tcp(127.0.0.1:5432)/shop');
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, 'p@ss');
  });
});

describe('连接串 · postgres: 前缀 + tcp(...)', () => {
  test('前缀后面有冒号 → 前缀当协议', () => {
    const parts = parsePgLink('postgres:app:secret@tcp(db.internal:5432)/shop');
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, 'secret');
    assert.equal(parts.host, 'db.internal');
    assert.equal(parts.database, 'shop');
  });

  test('前缀后面没冒号 → 前缀是用户名的一部分', () => {
    // 「postgres:口令@tcp(...)」：postgres 是用户名（口令才六位数字这种）。
    const parts = parsePgLink('postgres:s3cr3t-pg@tcp(db.internal:5432)/shop');
    assert.equal(parts.user, 'postgres');
    assert.equal(parts.password, 's3cr3t-pg');
  });

  test('postgresql: 前缀也一样', () => {
    const parts = parsePgLink('postgresql:app:secret@tcp(db.internal:5432)/shop');
    assert.equal(parts.user, 'app');
    assert.equal(parts.password, 'secret');
  });
});

describe('连接串 · 参数映射', () => {
  test('sslmode：require 族开 SSL，disable / allow / prefer 关', () => {
    assert.equal(parsePgLink('postgres://u:p@h/d?sslmode=require').ssl, true);
    assert.equal(parsePgLink('postgres://u:p@h/d?sslmode=verify-full').ssl, true);
    assert.equal(parsePgLink('postgres://u:p@h/d?sslmode=disable').ssl, false);
    assert.equal(parsePgLink('postgres://u:p@h/d?sslmode=allow').ssl, false);
    assert.equal(parsePgLink('postgres://u:p@h/d?sslmode=prefer').ssl, false);
  });

  test('看不懂的 sslmode 直接报错，不猜', () => {
    assert.throws(() => parsePgLink('postgres://u:p@h/d?sslmode=maybe'), /sslmode/);
  });

  test('看不懂的 timezone 直接报错', () => {
    assert.throws(() => parsePgLink('postgres://u:p@h/d?timezone=Asia/Shanghai;drop'), /timezone/);
  });

  test('不认识的参数报出来，不静默吞掉', () => {
    const parts = parsePgLink('postgres://u:p@h/d?pool_max=10&target_session_attrs=primary');
    assert.ok(parts.unknown.includes('pool_max'));
    assert.ok(parts.unknown.includes('target_session_attrs'));
  });

  test('search_path 取第一段', () => {
    assert.equal(parsePgLink('postgres://u:p@h/d?search_path=tenant_a,public').schema, 'tenant_a');
  });
});

describe('连接串 · 坏输入', () => {
  test('空串报错', () => {
    assert.throws(() => parsePgLink('   '), /为空/);
  });

  test('不认识的形式报错', () => {
    assert.throws(() => parsePgLink('mysql:u:p@tcp(h:3306)/d'), /pgsql/);
  });

  test('缺 @ 报错', () => {
    assert.throws(() => parsePgLink('pgsql:u:p'), /@/);
  });

  test('缺主机 / 用户 / 库名都报错', () => {
    assert.throws(() => parsePgLink('pgsql:u:p@tcp(:5432)/d'), /主机/);
    assert.throws(() => parsePgLink('pgsql:@tcp(h:5432)/d'), /用户名/);
    assert.throws(() => parsePgLink('pgsql:u:p@tcp(h:5432)'), /数据库名/);
  });
});

describe('连接串 · 脱敏', () => {
  test('pgsql: 形态的口令被换成 ***', () => {
    const masked = maskPgLink('pgsql:postgres:s3cr3t-pg@tcp(db.internal:5432)/postgres?sslmode=disable');
    assert.equal(masked, 'pgsql:postgres:***@tcp(db.internal:5432)/postgres?sslmode=disable');
    assert.ok(!masked.includes('s3cr3t-pg'), '脱敏后不该看得到口令');
  });

  test('URL 形态的口令被换成 ***', () => {
    const masked = maskPgLink('postgres://app:secret@db.local:6543/shop');
    assert.equal(masked, 'postgres://app:***@db.local:6543/shop');
    assert.ok(!masked.includes('secret'));
  });

  test('口令里带 @ 的也要脱敏干净', () => {
    const masked = maskPgLink('pgsql:app:p@ss@tcp(h:5432)/d');
    assert.ok(!masked.includes('p@ss'), `脱敏后不该看得到口令：${masked}`);
  });

  test('GoFrame 原样的连接串也要脱敏（这里最容易漏）', () => {
    // 这一形态没有 pgsql: / postgres:// 前缀，早先的脱敏正则认不出来，
    // 口令会原样回到界面上 —— 所以脱敏必须按位置做，不能靠「认出整条串」。
    const masked = maskPgLink('postgres:s3cr3t-pg@tcp(203.0.113.10:5432)/postgres?sslmode=disable');
    assert.ok(!masked.includes('s3cr3t-pg'), `脱敏后不该看得到口令：${masked}`);
    assert.ok(masked.includes('tcp(203.0.113.10:5432)/postgres'), '地址要留着：' + masked);
  });

  test('裸写法（用户自己起的名）的口令也要脱敏', () => {
    const masked = maskPgLink('app:s3cr3t-pg@tcp(203.0.113.10:5432)/postgres');
    assert.ok(!masked.includes('s3cr3t-pg'), `脱敏后不该看得到口令：${masked}`);
    assert.ok(masked.startsWith('app:***'), masked);
  });

  test('脱敏是幂等的（界面把脱敏串带回来，不能当成新口令）', () => {
    const once = maskPgLink('postgres:s3cr3t-pg@tcp(db.internal:5432)/shop?sslmode=disable');
    assert.equal(maskPgLink(once), once);
  });
});

describe('连接串 · 转成连接参数', () => {
  test('configFromLink 带出口令与附加参数', () => {
    const cfg = configFromLink('pgsql:postgres:s3cr3t-pg@tcp(db.internal:5432)/postgres?timezone=Asia/Shanghai');
    assert.equal(cfg.host, 'db.internal');
    assert.equal(cfg.password, 's3cr3t-pg');
    assert.equal(cfg.schema, 'public');
    assert.equal(cfg.ssl, false);
    assert.equal(cfg.timezone, 'Asia/Shanghai');
  });

  test('isPgLink 认得几种形式', () => {
    assert.equal(isPgLink('pgsql:u:p@tcp(h:5432)/d'), true);
    assert.equal(isPgLink('postgres://u:p@h/d'), true);
    assert.equal(isPgLink('u:p@tcp(h:5432)/d'), true, 'GoFrame 原样（无前缀）');
    assert.equal(isPgLink('postgres:p@tcp(h:5432)/d'), true);
    assert.equal(isPgLink('127.0.0.1'), false);
  });
});
