// 测试用插件存储：一个临时 SQLite + 宿主同形状的 PluginDb 包装。
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function openTestStorage() {
  const dir = mkdtempSync(join(tmpdir(), 'nxkv-db-conn-'));
  const path = join(dir, 'plugin.db');
  const db = new DatabaseSync(path);
  const bind = (params) => {
    if (params === undefined || params === null) return [];
    return Array.isArray(params) ? params : [params];
  };
  const storage = {
    path,
    readOnly: false,
    exec: (sql) => db.exec(sql),
    get: (sql, params) => db.prepare(sql).get(...bind(params)),
    all: (sql, params) => db.prepare(sql).all(...bind(params)),
    run: (sql, params) => db.prepare(sql).run(...bind(params)),
  };
  return {
    storage,
    close() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
