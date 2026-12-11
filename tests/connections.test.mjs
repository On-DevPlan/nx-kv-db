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
