// PostgreSQL 适配器测试：对着真 Postgres（PGlite + wire 协议）跑通概览 / 分页 /
// 结构 / 行级 CRUD / 多语句查询 / 只读兜底。
//
// 这不是 mock：`pg` 驱动真的建连接、真的发 SQL，出错也是服务端真的报错。
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { postgresAdapter } from '../src/server/adapters/postgres.ts';
import { countsOfMany } from '../src/server/pg-catalog.ts';
import { closeAllPools, listSchemasOf } from '../src/server/postgres.ts';
import { startPg } from './support/pg-server.mjs';

let pg;
let target;

before(async () => {
  pg = await startPg();
  target = { kind: 'postgres', connectionId: 'test', config: pg.config };
});

after(async () => {
  await closeAllPools();
  if (pg) await pg.stop();
});

describe('postgres 适配器 · 概览', () => {
  test('列出表与视图，行数与列都对', async () => {
    const info = await postgresAdapter.open({ target });
    assert.equal(info.kind, 'postgres');
    assert.match(info.target, /^postgres:\/\/postgres@127\.0\.0\.1:/);
    assert.equal(info.schema, 'public', '概览里要带上这次看的 schema');

    const users = info.tables.find((t) => t.name === 'public.users');
    assert.ok(users, '应列出 public.users');
    assert.equal(users.type, 'table');
    assert.equal(users.count, 2);
    assert.equal(users.rowid, true, '有主键 → 有稳定行地址');

    const idCol = users.columns.find((c) => c.name === 'id');
    assert.equal(idCol.pk, true, 'id 是主键列');
    assert.equal(idCol.notNull, true);
    assert.equal(users.columns.find((c) => c.name === 'name').notNull, true);

    const views = info.views.map((v) => v.name);
    assert.ok(views.includes('public.user_view'), '应列出视图');

    const noPk = info.tables.find((t) => t.name === 'public.no_pk');
    assert.equal(noPk.rowid, false, '没有主键 → 没有行地址');
  });
});

describe('postgres 适配器 · 目录批量查询', () => {
  test('概览里的行数与列都对（批量查出来的结果要跟逐表查一致）', async () => {
    const info = await postgresAdapter.open({ target });
    const users = info.tables.find((t) => t.name === 'public.users');
    assert.equal(users.count, 2, '表要有行数');
    assert.equal(users.columns.length, 5, 'users 有 5 列');
    assert.equal(users.columns.find((c) => c.name === 'id').pk, true, '主键要标出来');

    const view = info.views.find((v) => v.name === 'public.user_view');
    assert.equal(view.count, 2, '视图也要有行数');
    assert.equal(view.columns.length, 2, '视图的列也要在');

    const noPk = info.tables.find((t) => t.name === 'public.no_pk');
    assert.equal(noPk.count, 2, '没有主键的表也要有行数');
    assert.equal(noPk.rowid, false);
  });

  test('整批统计失败时退回逐表统计（一张表慢不能把整批拖没）', async () => {
    // 假 client：批量那条（UNION ALL）语句报错，逐表的 count 给数。
    const calls = [];
    const fake = {
      query: async (sql) => {
        calls.push(String(sql));
        if (/UNION ALL/i.test(String(sql))) throw new Error('这一批不行');
        if (/^SELECT count\(\*\)/i.test(String(sql))) return { rows: [{ n: '7' }] };
        return { rows: [] };
      },
    };
    const rels = [
      { schema: 'public', name: 'a', display: 'public.a', type: 'table', oid: 1 },
      { schema: 'public', name: 'b', display: 'public.b', type: 'table', oid: 2 },
    ];
    const out = await countsOfMany(fake, rels);
    assert.equal(out.get(1)?.count, 7, '退回逐表统计后仍有行数');
    assert.equal(out.get(2)?.count, 7);
    assert.ok(calls.some((s) => /^SELECT count/i.test(s)), '确实退回逐表统计了');
  });
});

describe('postgres 适配器 · schema', () => {
  test('schema 填错时报错，并把服务器上有的 schema 列出来', async () => {
    // 这是用户实际踩到的坑：把库名填进了 schema 框 → 目录查不到任何东西 →
    // 界面上只显示「0 表 · 0 视图」，看不出哪里错了。
    const wrong = { kind: 'postgres', connectionId: 'test', config: { ...pg.config, schema: 'postgres' } };
    await assert.rejects(
      () => postgresAdapter.open({ target: wrong }),
      (err) => {
        assert.match(err.message, /schema「postgres」在服务器上不存在/);
        assert.match(err.message, /public/, '报错里要列出服务器上有的 schema');
        return true;
      },
    );
  });

  test('换 schema 就能看到那个 schema 的表', async () => {
    const other = { kind: 'postgres', connectionId: 'test', config: { ...pg.config, schema: 'extra' } };
    const info = await postgresAdapter.open({ target: other });
    assert.equal(info.schema, 'extra');
    assert.deepEqual(info.tables.map((t) => t.name), ['extra.notes']);
  });

  test('能列出服务器上的 schema 清单', async () => {
    const schemas = await listSchemasOf(pg.config);
    const names = schemas.map((s) => s.name);
    assert.ok(names.includes('public'));
    assert.ok(names.includes('extra'));
    const extra = schemas.find((s) => s.name === 'extra');
    assert.equal(extra.tables, 1);
    assert.equal(extra.system, false);
    const catalog = schemas.find((s) => s.name === 'pg_catalog');
    assert.equal(catalog.system, true, '系统 schema 要标出来');
  });
});

describe('postgres 适配器 · 行数据', () => {
  test('分页读取，行里带主键身份', async () => {
    const page = await postgresAdapter.rows({ target, table: 'public.posts', limit: 2, offset: 0 });
    assert.equal(page.kind, 'postgres');
    assert.equal(page.table, 'public.posts');
    assert.equal(page.count, 3);
    assert.equal(page.rows.length, 2);
    assert.equal(page.editable, true);

    const row = page.rows[0];
    assert.equal(row.title, 'hello');
    assert.ok(row.__rowid__, '行里应有 __rowid__');
    const identity = JSON.parse(row.__rowid__);
    assert.equal(identity.id, row.id, '身份就是主键值');
  });

  test('没有主键的表不可编辑', async () => {
    const page = await postgresAdapter.rows({ target, table: 'public.no_pk' });
    assert.equal(page.editable, false);
    assert.equal(page.rowid, false);
  });

  test('裸表名也能定位（不带 schema 前缀）', async () => {
    const page = await postgresAdapter.rows({ target, table: 'users' });
    assert.equal(page.table, 'public.users');
  });

  test('不存在的表直接报错，不静默返回空', async () => {
    await assert.rejects(() => postgresAdapter.rows({ target, table: 'public.nope' }), /没有表/);
  });
});

describe('postgres 适配器 · 结构', () => {
  test('DDL / 列 / 索引 / 外键都在', async () => {
    const st = await postgresAdapter.structure({ target, table: 'public.posts' });
    assert.equal(st.type, 'table');
    assert.match(st.sql, /CREATE TABLE/);
    assert.match(st.sql, /"title"/);
    assert.ok(st.columns.some((c) => c.name === 'user_id'));

    const idx = st.indexes.map((i) => i.name);
    assert.ok(idx.includes('idx_posts_user'), `应有 idx_posts_user，实际 ${idx.join(',')}`);

    const fk = st.foreignKeys.find((f) => f.from === 'user_id');
    assert.ok(fk, '应有 user_id 外键');
    assert.equal(fk.table, 'public.users');
    assert.equal(fk.onDelete, 'CASCADE');
  });

  test('视图给的是 viewdef', async () => {
    const st = await postgresAdapter.structure({ target, table: 'public.user_view' });
    assert.equal(st.type, 'view');
    assert.match(st.sql, /CREATE VIEW/);
  });
});

describe('postgres 适配器 · 行级 CRUD', () => {
  test('更新一行（主键列不许改）', async () => {
    const page = await postgresAdapter.rows({ target, table: 'public.users' });
    const row = page.rows[0];
    const res = await postgresAdapter.rowUpdate({
      target,
      table: 'public.users',
      rowid: row.__rowid__,
      changes: { name: 'Alice2' },
    });
    assert.equal(res.changed, 1);

    const after = await postgresAdapter.rows({ target, table: 'public.users' });
    assert.equal(after.rows.find((r) => r.id === row.id).name, 'Alice2');
  });

  test('更新时改主键要报「没有可更新的列」', async () => {
    const page = await postgresAdapter.rows({ target, table: 'public.users' });
    const row = page.rows[0];
    await assert.rejects(
      () => postgresAdapter.rowUpdate({ target, table: 'public.users', rowid: row.__rowid__, changes: { id: 999 } }),
      /没有可更新的列/,
    );
  });

  test('插入一行并拿到新行身份', async () => {
    const res = await postgresAdapter.rowInsert({
      target,
      table: 'public.users',
      values: { name: 'Carol', email: 'carol@example.com', age: 41 },
    });
    assert.equal(res.changed, 1);
    assert.ok(res.rowid, '插入应返回行身份');

    const page = await postgresAdapter.rows({ target, table: 'public.users' });
    const added = page.rows.find((r) => r.name === 'Carol');
    assert.ok(added, '新行应能读到');
    assert.equal(added.email, 'carol@example.com');
  });

  test('GENERATED ALWAYS AS IDENTITY 的列允许显式插入（OVERRIDING SYSTEM VALUE）', async () => {
    const res = await postgresAdapter.rowInsert({
      target,
      table: 'public.ident_rows',
      values: { id: 42, val: 'explicit' },
    });
    assert.equal(res.changed, 1);
    const page = await postgresAdapter.rows({ target, table: 'public.ident_rows' });
    assert.ok(page.rows.some((r) => r.id === 42 && r.val === 'explicit'));
  });

  test('IDENTITY 列不给值时由序列分配（不硬塞 OVERRIDING）', async () => {
    const res = await postgresAdapter.rowInsert({ target, table: 'public.ident_rows', values: { val: 'auto-id' } });
    assert.equal(res.changed, 1);
    assert.ok(res.rowid, '插入应返回行身份');
    const page = await postgresAdapter.rows({ target, table: 'public.ident_rows' });
    const added = page.rows.find((r) => r.val === 'auto-id');
    assert.ok(added, '新行应能读到');
    assert.equal(typeof added.id, 'number', 'id 由序列分配');
  });

  test('删除一行', async () => {
    const page = await postgresAdapter.rows({ target, table: 'public.posts' });
    const row = page.rows.find((r) => r.title === 'third');
    const res = await postgresAdapter.rowDelete({ target, table: 'public.posts', rowid: row.__rowid__ });
    assert.equal(res.changed, 1);

    const after = await postgresAdapter.rows({ target, table: 'public.posts' });
    assert.equal(after.count, 2);
    assert.ok(!after.rows.some((r) => r.title === 'third'));
  });

  test('timestamptz 主键：行身份保留微秒，更新能定位到行', async () => {
    const page = await postgresAdapter.rows({ target, table: 'public.ts_pk' });
    assert.equal(page.count, 1);
    const row = page.rows[0];
    // 原始文本保留微秒（.123456）
    assert.match(String(row.id), /123456/, '时间戳应保留微秒');
    assert.match(String(row.__rowid__), /123456/, '行身份也要保留微秒');
    const res = await postgresAdapter.rowUpdate({
      target,
      table: 'public.ts_pk',
      rowid: row.__rowid__,
      changes: { v: 'updated' },
    });
    assert.equal(res.changed, 1, '微秒主键应能定位到行');
    const after = await postgresAdapter.rows({ target, table: 'public.ts_pk' });
    assert.equal(after.rows[0].v, 'updated');
  });

  test('生成列：撤回整行回插时自动跳过（不给它值）', async () => {
    // 先插一行（base=5 → doubled=10）
    await postgresAdapter.rowInsert({ target, table: 'public.with_gen', values: { id: 1, base: 5 } });
    const page = await postgresAdapter.rows({ target, table: 'public.with_gen' });
    const row = page.rows[0];
    assert.equal(row.doubled, 10, '生成列应有值');
    const doubledCol = page.columns.find((c) => c.name === 'doubled');
    assert.equal(doubledCol.generated, true, 'doubled 应标记为生成列');

    // 撤回删除 = 拿整行原样回插；生成列必须被跳过，否则报错
    const values = { ...row };
    delete values.__rowid__;
    await postgresAdapter.rowDelete({ target, table: 'public.with_gen', rowid: row.__rowid__ });
    const res = await postgresAdapter.rowInsert({ target, table: 'public.with_gen', values });
    assert.equal(res.changed, 1, '整行回插应成功');
    const after = await postgresAdapter.rows({ target, table: 'public.with_gen' });
    assert.equal(after.rows[0].doubled, 10);
  });

  test('没有主键的表不允许行编辑', async () => {
    const page = await postgresAdapter.rows({ target, table: 'public.no_pk' });
    await assert.rejects(
      () => postgresAdapter.rowDelete({ target, table: 'public.no_pk', rowid: JSON.stringify({ val: 'x' }) }),
      /没有主键/,
    );
  });
});

describe('postgres 适配器 · SQL 查询', () => {
  test('多语句逐条执行，结果分条给', async () => {
    const res = await postgresAdapter.query({
      target,
      sql: 'SELECT id, name FROM users ORDER BY id; SELECT count(*)::int AS n FROM posts;',
      limit: 100,
      readOnly: true,
    });
    assert.equal(res.kind, 'postgres');
    assert.equal(res.readOnly, true);
    assert.equal(res.statements.length, 2);
    assert.equal(res.statements[0].kind, 'rows');
    assert.deepEqual(res.statements[0].columns, ['id', 'name']);
    assert.equal(res.statements[0].rows.length, 3);
    assert.equal(res.statements[1].kind, 'rows');
    assert.equal(res.statements[1].rows[0].n, 2);
  });

  test('只读模式下写语句被服务端挡住', async () => {
    const res = await postgresAdapter.query({
      target,
      sql: "INSERT INTO no_pk(val) VALUES ('should-fail')",
      readOnly: true,
    });
    assert.equal(res.statements.length, 1);
    assert.ok(res.statements[0].error, '只读事务里插入应当报错');
    assert.match(res.statements[0].error, /read-only/i);
  });

  test('只读模式不能被语句里的 COMMIT 绕过', async () => {
    const before = await postgresAdapter.rows({ target, table: 'public.no_pk' });
    const res = await postgresAdapter.query({
      target,
      sql: "COMMIT; INSERT INTO no_pk(val) VALUES ('bypass')",
      readOnly: true,
    });
    assert.ok(res.statements[0].error, 'COMMIT 在只读模式下应被拒');
    // 后面那条即使跑了，也必须被只读会话挡住。
    const second = res.statements[1];
    if (second) assert.ok(second.error, '绕过后的写语句也必须失败');
    const after = await postgresAdapter.rows({ target, table: 'public.no_pk' });
    assert.equal(after.count, before.count, '一行都不能写进去');
  });

  test('写语句在写模式下返回影响行数', async () => {
    const res = await postgresAdapter.query({
      target,
      sql: "INSERT INTO no_pk(val) VALUES ('written')",
      readOnly: false,
    });
    assert.equal(res.statements[0].kind, 'change');
    assert.equal(res.statements[0].changes, 1);
    assert.equal(res.statements[0].error, '');
  });

  test('一条出错就停，后面的不再跑', async () => {
    const res = await postgresAdapter.query({
      target,
      sql: 'SELECT * FROM nope_not_here; SELECT 1;',
      readOnly: true,
    });
    assert.equal(res.statements.length, 1);
    assert.ok(res.statements[0].error);
  });

  test('写模式下写语句真的落库（不只是返回影响行数）', async () => {
    const before = await postgresAdapter.rows({ target, table: 'public.no_pk' });
    const res = await postgresAdapter.query({
      target,
      sql: "INSERT INTO no_pk(val) VALUES ('persisted')",
      readOnly: false,
    });
    assert.equal(res.statements[0].changes, 1);
    const after = await postgresAdapter.rows({ target, table: 'public.no_pk' });
    assert.equal(after.count, before.count + 1, '行数应增加一行');
    assert.ok(after.rows.some((r) => r.val === 'persisted'));
  });

  test('结果集按 limit 截断并标记 truncated', async () => {
    const res = await postgresAdapter.query({ target, sql: 'SELECT id FROM users', limit: 1, readOnly: true });
    assert.equal(res.statements[0].rows.length, 1);
    assert.equal(res.statements[0].truncated, true);
  });

  test('函数体里的分号不拆（dollar-quote）', async () => {
    const res = await postgresAdapter.query({
      target,
      sql: "CREATE FUNCTION t_double(i int) RETURNS int AS $$ SELECT i * 2; $$ LANGUAGE sql;",
      readOnly: false,
    });
    assert.equal(res.statements.length, 1, '不该把函数体拆开');
    assert.equal(res.statements[0].error, '');
  });
});
