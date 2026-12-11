// 数据库适配器测试：用 node:sqlite 在临时目录造库，覆盖安全校验 / 概览 / 分页 /
// 结构 / 行级 CRUD / 多语句查询。
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqliteAdapter } from '../src/server/adapters/sqlite.ts';

/** 适配器契约里的目标：sqlite = 文件路径。 */
const sqliteTarget = (path) => ({ kind: 'sqlite', path });

const dir = mkdtempSync(join(tmpdir(), 'nxkv-db-'));
const dbPath = join(dir, 'app.db');
const notSqlitePath = join(dir, 'not-sqlite.db');
const missingPath = join(dir, 'missing.db');

writeFileSync(notSqlitePath, 'this is not a sqlite database');

const seed = new DatabaseSync(dbPath);
seed.exec(`
  PRAGMA user_version = 7;
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT,
    age INTEGER DEFAULT 0
  );
  CREATE TABLE posts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL,
    title TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON UPDATE NO ACTION ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX idx_users_email ON users(email);
  CREATE INDEX idx_posts_user ON posts(user_id);
  CREATE VIEW user_view AS SELECT id, name FROM users;
  CREATE TABLE wr (id INTEGER PRIMARY KEY, x TEXT) WITHOUT ROWID;
`);
const insertUser = seed.prepare('INSERT INTO users (id, name, email, age) VALUES (?, ?, ?, ?)');
insertUser.run(1, 'Alice', 'alice@example.com', 30);
insertUser.run(2, 'Bob', 'bob@example.com', 25);
insertUser.run(3, 'Carol', null, 41);
seed.prepare('INSERT INTO posts (id, user_id, title) VALUES (?, ?, ?)').run(1, 1, 'hello');
seed.prepare('INSERT INTO posts (id, user_id, title) VALUES (?, ?, ?)').run(2, 2, 'world');
seed.close();

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('安全校验', () => {
  test('拒绝相对路径', () => {
    assert.throws(() => sqliteAdapter.open({ target: sqliteTarget('relative.db') }), /绝对路径/);
  });

  test('拒绝非 SQLite 文件头', () => {
    assert.throws(() => sqliteAdapter.open({ target: sqliteTarget(notSqlitePath) }), /不是有效的 SQLite/);
  });

  test('拒绝不存在的文件', () => {
    assert.throws(() => sqliteAdapter.open({ target: sqliteTarget(missingPath) }), /不存在/);
  });

  test('拒绝目录', () => {
    assert.throws(() => sqliteAdapter.open({ target: sqliteTarget(dir) }), /不是文件/);
  });
});

describe('概览', () => {
  const info = sqliteAdapter.open({ target: sqliteTarget(dbPath) });

  test('表 / 视图 / user_version', () => {
    assert.equal(info.userVersion, 7);
    assert.equal(info.target, dbPath);
    assert.ok(info.size > 0);
    const tableNames = info.tables.map((table) => table.name);
    assert.ok(tableNames.includes('users'));
    assert.ok(tableNames.includes('posts'));
    assert.ok(tableNames.includes('wr'));
    assert.deepEqual(info.views.map((view) => view.name), ['user_view']);
  });

  test('行数与 rowid 标记', () => {
    const users = info.tables.find((table) => table.name === 'users');
    assert.equal(users.count, 3);
    assert.equal(users.rowid, true);
    assert.equal(users.error, undefined);

    const wr = info.tables.find((table) => table.name === 'wr');
    assert.equal(wr.rowid, false);

    const view = info.views[0];
    assert.equal(view.count, 3);
    assert.equal(view.rowid, false);
    assert.equal(view.type, 'view');
  });

  test('列信息（类型 / 非空 / 主键 / 默认值）', () => {
    const users = info.tables.find((table) => table.name === 'users');
    const id = users.columns.find((column) => column.name === 'id');
    const name = users.columns.find((column) => column.name === 'name');
    const age = users.columns.find((column) => column.name === 'age');
    assert.equal(id.type, 'INTEGER');
    assert.equal(id.pk, true);
    assert.equal(name.notNull, true);
    assert.equal(age.defaultValue, '0');
  });
});

describe('分页读取', () => {
  test('limit / offset 与总数', () => {
    const first = sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'users', limit: 2, offset: 0 });
    assert.equal(first.count, 3);
    assert.equal(first.rows.length, 2);
    assert.equal(first.limit, 2);
    assert.equal(first.offset, 0);
    assert.equal(first.editable, true);
    assert.equal(first.type, 'table');

    const second = sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'users', limit: 2, offset: 2 });
    assert.equal(second.rows.length, 1);
    assert.equal(second.rows[0].id, 3);
  });

  test('普通表行里带 __rowid__', () => {
    const page = sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'users', limit: 10, offset: 0 });
    assert.equal(page.rows[0].__rowid__, 1);
    assert.equal(page.rows[0].name, 'Alice');
  });

  test('视图不带 __rowid__ 且不可编辑', () => {
    const page = sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'user_view', limit: 10, offset: 0 });
    assert.equal(page.type, 'view');
    assert.equal(page.rowid, false);
    assert.equal(page.editable, false);
    assert.equal('__rowid__' in page.rows[0], false);
  });

  test('缺表名 / 未知对象报错', () => {
    assert.throws(() => sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: '' }), /缺少表名/);
    assert.throws(() => sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'nope' }), /没有表/);
  });
});

describe('结构', () => {
  test('DDL / 列 / 索引 / 外键', () => {
    const structure = sqliteAdapter.structure({ target: sqliteTarget(dbPath), table: 'posts' });
    assert.match(structure.sql, /CREATE TABLE posts/);
    assert.equal(structure.type, 'table');
    assert.equal(structure.columns.length, 3);

    const index = structure.indexes.find((item) => item.name === 'idx_posts_user');
    assert.ok(index);
    assert.equal(index.unique, false);
    assert.deepEqual(index.columns, ['user_id']);

    const fk = structure.foreignKeys.find((item) => item.from === 'user_id');
    assert.ok(fk);
    assert.equal(fk.table, 'users');
    assert.equal(fk.to, 'id');
    assert.equal(fk.onDelete, 'CASCADE');
  });

  test('视图结构没有索引 / 外键', () => {
    const structure = sqliteAdapter.structure({ target: sqliteTarget(dbPath), table: 'user_view' });
    assert.equal(structure.type, 'view');
    assert.match(structure.sql, /CREATE VIEW user_view/);
    assert.deepEqual(structure.indexes, []);
    assert.deepEqual(structure.foreignKeys, []);
  });
});

describe('行级 CRUD', () => {
  test('插入一行', () => {
    const result = sqliteAdapter.rowInsert({
      target: sqliteTarget(dbPath),
      table: 'users',
      values: { id: 4, name: 'Dave', email: 'dave@example.com', age: 52 },
    });
    assert.equal(result.changed, 1);
    assert.equal(result.rowid, 4);

    const page = sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'users', limit: 10, offset: 0 });
    assert.equal(page.count, 4);
    const dave = page.rows.find((row) => row.id === 4);
    assert.equal(dave.name, 'Dave');
  });

  test('更新时主键列与未知列被忽略', () => {
    const result = sqliteAdapter.rowUpdate({
      target: sqliteTarget(dbPath),
      table: 'users',
      rowid: 4,
      changes: { id: 99, name: 'David', bogus: 'ignored' },
    });
    assert.equal(result.changed, 1);

    const page = sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'users', limit: 10, offset: 0 });
    const row = page.rows.find((item) => item.__rowid__ === 4);
    assert.equal(row.id, 4);
    assert.equal(row.name, 'David');
  });

  test('插入时未知列被忽略；只给未知列则报错', () => {
    sqliteAdapter.rowInsert({ target: sqliteTarget(dbPath), table: 'users', values: { name: 'Eve', bogus: 1 } });
    const page = sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'users', limit: 10, offset: 0 });
    assert.ok(page.rows.some((row) => row.name === 'Eve'));

    assert.throws(
      () => sqliteAdapter.rowInsert({ target: sqliteTarget(dbPath), table: 'users', values: { bogus: 1 } }),
      /至少填一列/,
    );
  });

  test('删除一行', () => {
    const result = sqliteAdapter.rowDelete({ target: sqliteTarget(dbPath), table: 'users', rowid: 4 });
    assert.equal(result.changed, 1);
    const page = sqliteAdapter.rows({ target: sqliteTarget(dbPath), table: 'users', limit: 10, offset: 0 });
    assert.equal(page.rows.some((row) => row.__rowid__ === 4), false);
  });

  test('视图写操作被拒绝', () => {
    assert.throws(
      () => sqliteAdapter.rowUpdate({ target: sqliteTarget(dbPath), table: 'user_view', rowid: 1, changes: { name: 'x' } }),
      /视图是只读的/,
    );
    assert.throws(
      () => sqliteAdapter.rowInsert({ target: sqliteTarget(dbPath), table: 'user_view', values: { name: 'x' } }),
      /视图是只读的/,
    );
    assert.throws(
      () => sqliteAdapter.rowDelete({ target: sqliteTarget(dbPath), table: 'user_view', rowid: 1 }),
      /视图是只读的/,
    );
  });

  test('WITHOUT ROWID 表写操作被拒绝', () => {
    assert.throws(
      () => sqliteAdapter.rowInsert({ target: sqliteTarget(dbPath), table: 'wr', values: { id: 1, x: 'a' } }),
      /没有 rowid/,
    );
  });

  test('缺少有效 rowid 报错', () => {
    assert.throws(
      () => sqliteAdapter.rowUpdate({ target: sqliteTarget(dbPath), table: 'users', rowid: Number.NaN, changes: { name: 'x' } }),
      /有效的 rowid/,
    );
  });
});

describe('SQL 查询', () => {
  test('多语句 / 多结果集', () => {
    const result = sqliteAdapter.query({
      target: sqliteTarget(dbPath),
      sql: 'SELECT 1 AS a; SELECT name FROM users ORDER BY id;',
      readOnly: true,
    });
    assert.equal(result.readOnly, true);
    assert.equal(result.statements.length, 2);
    assert.equal(result.statements[0].kind, 'rows');
    assert.deepEqual(result.statements[0].rows, [{ a: 1 }]);
    const expected = sqliteAdapter.open({ target: sqliteTarget(dbPath) }).tables.find((table) => table.name === 'users').count;
    assert.equal(result.statements[1].rows.length, expected);
    assert.ok(result.elapsedMs >= 0);
  });

  test('只读模式拒绝写语句且不影响数据', () => {
    const before = sqliteAdapter.open({ target: sqliteTarget(dbPath) }).tables.find((table) => table.name === 'users').count;
    const result = sqliteAdapter.query({
      target: sqliteTarget(dbPath),
      sql: "INSERT INTO users (name) VALUES ('Mallory');",
      readOnly: true,
    });
    assert.equal(result.statements.length, 1);
    assert.ok(result.statements[0].error.length > 0);
    assert.equal(result.statements[0].changes, 0);
    const afterCount = sqliteAdapter.open({ target: sqliteTarget(dbPath) }).tables.find((table) => table.name === 'users').count;
    assert.equal(afterCount, before);
  });

  test('写模式可 INSERT / UPDATE', () => {
    const result = sqliteAdapter.query({
      target: sqliteTarget(dbPath),
      sql:
        "INSERT INTO users (name, age) VALUES ('Frank', 20);" +
        " UPDATE users SET age = 21 WHERE name = 'Frank';" +
        " SELECT name, age FROM users WHERE name = 'Frank';",
      readOnly: false,
    });
    assert.equal(result.readOnly, false);
    assert.equal(result.statements.length, 3);
    assert.equal(result.statements[0].kind, 'change');
    assert.equal(result.statements[0].changes, 1);
    assert.equal(typeof result.statements[0].lastInsertRowid, 'number');
    assert.equal(result.statements[1].kind, 'change');
    assert.equal(result.statements[1].changes, 1);
    assert.equal(result.statements[2].kind, 'rows');
    assert.deepEqual(result.statements[2].rows, [{ name: 'Frank', age: 21 }]);
  });

  test('结果截断', () => {
    const result = sqliteAdapter.query({
      target: sqliteTarget(dbPath),
      sql: 'SELECT * FROM users LIMIT 50;',
      limit: 2,
      readOnly: true,
    });
    assert.equal(result.statements[0].rows.length, 2);
    assert.equal(result.statements[0].truncated, true);
  });

  test('错误语句返回 error 并停止后续语句', () => {
    const result = sqliteAdapter.query({
      target: sqliteTarget(dbPath),
      sql: 'SELECT * FROM missing_table; SELECT 1 AS a;',
      readOnly: true,
    });
    assert.equal(result.statements.length, 1);
    assert.match(result.statements[0].error, /no such table/i);
  });

  test('空 SQL 报错', () => {
    assert.throws(() => sqliteAdapter.query({ target: sqliteTarget(dbPath), sql: '   ' }), /SQL 为空/);
  });

  test('注释与字符串里的分号不被拆断', () => {
    const result = sqliteAdapter.query({
      target: sqliteTarget(dbPath),
      sql: "SELECT 'a;b' AS v; -- note; still one statement\nSELECT 2 AS w;",
      readOnly: true,
    });
    assert.equal(result.statements.length, 2);
    assert.deepEqual(result.statements[0].rows, [{ v: 'a;b' }]);
  });
});
