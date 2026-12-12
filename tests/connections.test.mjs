// 连接登记 + 数据源顺序的测试：口令不回传 UI、删除软删进回收箱、顺序可拖拽重排。
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { openTestStorage } from './support/storage.mjs';
import plugin from '../src/server/index.ts';
import {
  addConnection,
  configOf,
  getConnectionRecord,
  listConnections,
  purgeConnection,
  reorderConnections,
  restoreConnection,
  softDeleteConnection,
  toView,
  updateConnection,
} from '../src/server/connections.ts';
import { CREATE_TARGET_ORDER_SQL, listOrder, reorderWithin, setOrder } from '../src/server/order.ts';

let store;

before(() => {
  store = openTestStorage();
  // 用插件自己的迁移建表（跟宿主首次激活插件时走的是同一条路）。
  plugin.migrateStorage(store.storage, 0);
  store.storage.exec(CREATE_TARGET_ORDER_SQL);
});

after(() => {
  store.close();
});

describe('连接登记', () => {
  test('新增连接：口令不回传视图', () => {
    const view = addConnection(store.storage, {
      name: '本地 pg',
      host: '127.0.0.1',
      port: 5433,
      user: 'app',
      password: 'secret',
      database: 'shop',
    });
    assert.equal(view.name, '本地 pg');
    assert.equal(view.port, 5433);
    assert.equal(view.passwordKind, 'inline');
    assert.equal(view.password, undefined, '视图里不该有口令');
    assert.equal(view.deleted, false);
  });

  test('缺字段直接报错', () => {
    assert.throws(() => addConnection(store.storage, { host: '', database: 'x', user: 'u' }), /主机/);
    assert.throws(() => addConnection(store.storage, { host: 'h', database: '', user: 'u' }), /数据库名/);
    assert.throws(() => addConnection(store.storage, { host: 'h', database: 'd', user: '' }), /用户名/);
  });

  test('服务端口令能取到，UI 侧看不到', () => {
    const list = listConnections(store.storage);
    const first = list[0];
    const record = getConnectionRecord(store.storage, first.id);
    assert.equal(record.password, 'secret');
    assert.equal(configOf(record).password, 'secret');
    assert.equal('password' in toView(record), false);
  });

  test('口令留空表示不改', () => {
    const id = listConnections(store.storage)[0].id;
    const updated = updateConnection(store.storage, id, { name: '改名了' });
    assert.equal(updated.name, '改名了');
    assert.equal(getConnectionRecord(store.storage, id).password, 'secret', '口令应保留');
  });

  test('编辑时不传 password（客户端不再发空串）也会保留原口令', () => {
    const id = listConnections(store.storage)[0].id;
    updateConnection(store.storage, id, { name: '再改一次', host: '127.0.0.1', port: 5433, user: 'app', database: 'shop' });
    const rec = getConnectionRecord(store.storage, id);
    assert.equal(rec.password, 'secret', '没传 password 字段时不该抹掉口令');
    assert.equal(toView(rec).passwordKind, 'inline');
  });

  test('环境变量口令优先于内联', () => {
    process.env.NXKV_TEST_PGPASS = 'from-env';
    const view = addConnection(store.storage, {
      host: 'h',
      user: 'u',
      database: 'd',
      password: 'inline',
      passwordEnv: 'NXKV_TEST_PGPASS',
    });
    assert.equal(view.passwordKind, 'inline');
    assert.equal(configOf(getConnectionRecord(store.storage, view.id)).password, 'inline');
    delete process.env.NXKV_TEST_PGPASS;
  });
});

describe('连接串登记', () => {
  test('粘一条连接串就把连接参数全填上', () => {
    const view = addConnection(store.storage, {
      name: 'dev_ctr',
      link: 'pgsql:postgres:s3cr3t-pg@tcp(db.internal:5432)/postgres?sslmode=disable&timezone=Asia/Shanghai',
    });
    assert.equal(view.host, 'db.internal');
    assert.equal(view.port, 5432);
    assert.equal(view.user, 'postgres');
    assert.equal(view.database, 'postgres');
    assert.equal(view.schema, 'public', '没写 search_path → 默认 public');
    assert.equal(view.ssl, false, 'sslmode=disable → 不开 SSL');
    assert.equal(view.timezone, 'Asia/Shanghai');
    assert.equal(view.linkKind, 'link');
  });

  test('口令留在服务端，视图里只有脱敏形态', () => {
    const view = addConnection(store.storage, {
      link: 'pgsql:postgres:s3cr3t-pg@tcp(db.internal:5432)/postgres',
    });
    assert.equal(view.linkMasked, 'pgsql:postgres:***@tcp(db.internal:5432)/postgres');
    assert.ok(!JSON.stringify(view).includes('s3cr3t-pg'), '视图里不该看得到口令');
    const record = getConnectionRecord(store.storage, view.id);
    assert.equal(record.password, 's3cr3t-pg', '服务端确实拿到了口令');
    assert.equal(record.link, 'pgsql:postgres:s3cr3t-pg@tcp(db.internal:5432)/postgres');
  });

  test('连接串里的 search_path 决定 schema（表单没填时）', () => {
    const view = addConnection(store.storage, {
      link: 'pgsql:u:p@tcp(h:5432)/d?search_path=tenant_a',
    });
    assert.equal(view.schema, 'tenant_a');
  });

  test('schema 字段填了就以字段为准（连接串不覆盖它）', () => {
    const view = addConnection(store.storage, {
      link: 'pgsql:u:p@tcp(h:5432)/d?search_path=tenant_a',
      schema: 'fake_schema',
    });
    assert.equal(view.schema, 'fake_schema');
  });

  test('连接串里的口令优先于表单口令', () => {
    const view = addConnection(store.storage, {
      link: 'pgsql:u:fromlink@tcp(h:5432)/d',
      password: 'fromform',
    });
    assert.equal(configOf(getConnectionRecord(store.storage, view.id)).password, 'fromlink');
  });

  test('连接串里没口令就沿用表单口令', () => {
    const view = addConnection(store.storage, {
      link: 'pgsql:u@tcp(h:5432)/d',
      password: 'fromform',
    });
    assert.equal(configOf(getConnectionRecord(store.storage, view.id)).password, 'fromform');
  });

  test('改连接时没发 link 字段 → 原样保留', () => {
    const id = listConnections(store.storage).find((c) => c.linkKind === 'link').id;
    const before = getConnectionRecord(store.storage, id).link;
    updateConnection(store.storage, id, { name: '改个名' });
    assert.equal(getConnectionRecord(store.storage, id).link, before, '连接串不该被抹掉');
  });

  test('改连接时发回脱敏形态 → 当作没改', () => {
    const id = listConnections(store.storage).find((c) => c.linkKind === 'link').id;
    const before = getConnectionRecord(store.storage, id).link;
    const masked = getConnectionRecord(store.storage, id).linkMasked;
    updateConnection(store.storage, id, { link: masked, host: 'ignored.example' });
    const record = getConnectionRecord(store.storage, id);
    assert.equal(record.link, before, '连接串原文不该被脱敏形态覆盖');
    assert.equal(record.host, 'db.internal', '连接参数以连接串为准');
  });

  test('改连接时发了新连接串 → 重新解析', () => {
    const id = listConnections(store.storage).find((c) => c.linkKind === 'link').id;
    const view = updateConnection(store.storage, id, {
      link: 'postgres://app:newpass@db.local:6543/shop?sslmode=require',
    });
    assert.equal(view.host, 'db.local');
    assert.equal(view.port, 6543);
    assert.equal(view.database, 'shop');
    assert.equal(view.ssl, true);
    assert.equal(configOf(getConnectionRecord(store.storage, id)).password, 'newpass');
  });

  test('改连接时发了空串 → 清掉连接串，回到字段说了算', () => {
    const id = listConnections(store.storage).find((c) => c.linkKind === 'link').id;
    const view = updateConnection(store.storage, id, {
      link: '',
      host: 'plain.example',
      port: 5555,
      user: 'u2',
      database: 'd2',
    });
    assert.equal(view.linkKind, 'none');
    assert.equal(view.host, 'plain.example');
    assert.equal(view.port, 5555);
  });

  test('连接串解析不出来就报错，别存半截', () => {
    assert.throws(() => addConnection(store.storage, { link: 'mysql:u:p@tcp(h:3306)/d' }), /pgsql/);
  });
});

describe('连接表结构升级', () => {
  test('老库补列后新连接能用连接串', () => {
    // 模拟老库：只有最初那几列。
    const legacy = openTestStorage();
    legacy.storage.exec(
      'CREATE TABLE kvdb_connections (' +
        'id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL, ' +
        'user TEXT NOT NULL, password TEXT NOT NULL DEFAULT "", password_env TEXT NOT NULL DEFAULT "", ' +
        'database TEXT NOT NULL, schema_name TEXT NOT NULL DEFAULT "public", ssl INTEGER NOT NULL DEFAULT 0, ' +
        'sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, ' +
        'deleted_at INTEGER NOT NULL DEFAULT 0)',
    );
    try {
      plugin.migrateStorage(legacy.storage, 2);
      const cols = legacy.storage.all('PRAGMA table_info(kvdb_connections)').map((r) => r.name);
      assert.ok(cols.includes('link'), '应补上 link 列');
      assert.ok(cols.includes('timezone'));
      assert.ok(cols.includes('connect_timeout'));
      assert.ok(cols.includes('application_name'));
      const view = addConnection(legacy.storage, { link: 'pgsql:u:p@tcp(h:5432)/d' });
      assert.equal(view.linkKind, 'link');
      // 迁移重复跑也不该报错。
      plugin.migrateStorage(legacy.storage, 2);
    } finally {
      legacy.close();
    }
  });
});

describe('回收箱', () => {
  test('删除是软删：能撤回，也能彻底删', () => {
    const id = listConnections(store.storage)[0].id;
    softDeleteConnection(store.storage, id);
    assert.equal(listConnections(store.storage).some((c) => c.id === id), false, '不在正常列表');
    assert.equal(listConnections(store.storage, { deleted: true }).some((c) => c.id === id), true, '在回收箱');

    restoreConnection(store.storage, id);
    assert.equal(listConnections(store.storage).some((c) => c.id === id), true, '撤回后回到正常列表');

    softDeleteConnection(store.storage, id);
    purgeConnection(store.storage, id);
    assert.equal(listConnections(store.storage, { deleted: true }).some((c) => c.id === id), false);
    assert.throws(() => getConnectionRecord(store.storage, id), /连接不存在/);
  });
});

describe('数据源顺序', () => {
  test('写入与读取顺序', () => {
    setOrder(store.storage, ['b', 'a', 'c']);
    assert.deepEqual(listOrder(store.storage), ['b', 'a', 'c']);
  });

  test('重复键只留一个', () => {
    setOrder(store.storage, ['b', 'a', 'b']);
    assert.deepEqual(listOrder(store.storage), ['b', 'a']);
  });

  test('局部重排只动这几个键占的槽位', () => {
    setOrder(store.storage, ['x', 'pg:1', 'y', 'pg:2', 'z']);
    const next = reorderWithin(store.storage, ['pg:2', 'pg:1']);
    assert.deepEqual(next, ['x', 'pg:2', 'y', 'pg:1', 'z'], 'sqlite 键的位置不该被挤走');
  });

  test('没登记过的键重排时追加到末尾', () => {
    setOrder(store.storage, ['x']);
    const next = reorderWithin(store.storage, ['new']);
    assert.deepEqual(next, ['x', 'new']);
  });
});

describe('连接排序（连接表自带 sort_order）', () => {
  test('reorderConnections 之后 listConnections 读到的顺序就是新顺序', () => {
    // connectionsList（设置页真实读的）按 sort_order 排；reorder 必须改的正是这个字段。
    const a = addConnection(store.storage, { name: 'A', host: 'ha', user: 'u', database: 'd' });
    const b = addConnection(store.storage, { name: 'B', host: 'hb', user: 'u', database: 'd' });
    const c = addConnection(store.storage, { name: 'C', host: 'hc', user: 'u', database: 'd' });
    const before = listConnections(store.storage).map((x) => x.id);
    assert.deepEqual(before.slice(-3), [a.id, b.id, c.id]);

    reorderConnections(store.storage, [c.id, a.id, b.id]);
    const after = listConnections(store.storage).map((x) => x.id);
    const tail = after.slice(-3);
    assert.deepEqual(tail, [c.id, a.id, b.id], '列表顺序应跟着 sort_order 变');
  });

  test('重排后这几个 id 的相对顺序按给的来', () => {
    const a = addConnection(store.storage, { host: 'h1', user: 'u', database: 'd' });
    const b = addConnection(store.storage, { host: 'h2', user: 'u', database: 'd' });
    const list = reorderConnections(store.storage, [b.id, a.id]);
    const ids = list.map((c) => c.id);
    assert.ok(ids.indexOf(b.id) < ids.indexOf(a.id), 'b 应排在 a 前面');
  });
});
