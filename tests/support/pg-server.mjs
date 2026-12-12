// 测试用 PostgreSQL：PGlite（WASM 版真 Postgres）通过 pglite-socket 暴露 wire 协议，
// 于是 `pg` 驱动能像连真库一样连它 —— 适配器走的是同一条代码路径。
import { createServer } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

/** 找一个空闲端口。 */
async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** 起一个带样例数据的 PostgreSQL。 */
export async function startPg() {
  const db = await PGlite.create();
  await db.exec(`
    CREATE TABLE users (
      id serial PRIMARY KEY,
      name text NOT NULL,
      email text,
      age integer DEFAULT 0,
      profile jsonb
    );
    CREATE TABLE posts (
      id serial PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id) ON UPDATE NO ACTION ON DELETE CASCADE,
      title text
    );
    CREATE TABLE no_pk (val text);
    CREATE TABLE with_gen (
      id integer PRIMARY KEY,
      base integer,
      doubled integer GENERATED ALWAYS AS (base * 2) STORED
    );
    CREATE TABLE ts_pk (
      id timestamp with time zone PRIMARY KEY,
      v text
    );
    INSERT INTO ts_pk(id, v) VALUES ('2024-01-01 12:00:00.123456+00', 'a');
    CREATE TABLE ident_rows (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      val text
    );
    CREATE UNIQUE INDEX idx_users_email ON users(email);
    CREATE INDEX idx_posts_user ON posts(user_id);
    CREATE VIEW user_view AS SELECT id, name FROM users;
    INSERT INTO users(name, email, age, profile) VALUES
      ('Alice', 'alice@example.com', 30, '{"city":"NY"}'),
      ('Bob', 'bob@example.com', 25, NULL);
    INSERT INTO posts(user_id, title) VALUES (1, 'hello'), (1, 'world'), (2, 'third');
    INSERT INTO no_pk(val) VALUES ('x'), ('y');
    CREATE SCHEMA extra;
    CREATE TABLE extra.notes (id serial PRIMARY KEY, body text);
    INSERT INTO extra.notes(body) VALUES ('hi');
  `);

  const port = await freePort();
  const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1' });
  await server.start();

  return {
    port,
    config: {
      host: '127.0.0.1',
      port,
      user: 'postgres',
      password: 'postgres',
      database: 'postgres',
      schema: 'public',
      ssl: false,
    },
    async stop() {
      await server.stop();
      await db.close();
    },
  };
}
