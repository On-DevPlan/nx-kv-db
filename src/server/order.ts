// 数据源顺序：入口页的列表是「展示入口的列表」，要能拖拽排序，顺序得落到插件自己的表。
//
// 一个全局顺序表装所有数据源（sqlite 文件与 postgres 连接混在一个列表里）。
// 设置页只排 PostgreSQL 连接时，走 reorderWithin：只动这些键占的槽位，别把别的挤走。
import type { PluginDb } from 'nx-kv/plugin-sdk';

/** 建表语句（幂等；由 migrateStorage 调用）。 */
export const CREATE_TARGET_ORDER_SQL =
  'CREATE TABLE IF NOT EXISTS kvdb_target_order (' +
  'key TEXT PRIMARY KEY, ' +
  'sort_order INTEGER NOT NULL' +
  ')';

/** 当前顺序（按 sort_order 升序）。 */
export function listOrder(db: PluginDb): string[] {
  const rows = db.all('SELECT key FROM kvdb_target_order ORDER BY sort_order ASC') as Array<{ key: string }>;
  return rows.map((r) => String(r.key));
}

/** 写入完整顺序（覆盖式）。 */
export function setOrder(db: PluginDb, keys: string[]): string[] {
  const seen = new Set<string>();
  const clean = keys.filter((key) => {
    const k = String(key || '');
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  db.run('DELETE FROM kvdb_target_order');
  clean.forEach((key, index) => {
    db.run('INSERT INTO kvdb_target_order(key, sort_order) VALUES (?, ?)', [key, index + 1]);
  });
  return clean;
}

/**
 * 只在原有槽位内重排这几个键。
 *
 * 场景：设置页拖动 PostgreSQL 连接列表 —— 入口页的全局顺序里还有 sqlite 文件，
 * 它们的位置不该被这次拖动挤走。所以只把给出的键按新顺序填回它们原本占的位次。
 */
export function reorderWithin(db: PluginDb, keys: string[]): string[] {
  const current = listOrder(db);
  const wanted = keys.map((k) => String(k || '')).filter(Boolean);
  const wantedSet = new Set(wanted);
  const slots: number[] = [];
  current.forEach((key, index) => {
    if (wantedSet.has(key)) slots.push(index);
  });
  // 没登记过的键（第一次排序）直接追加到末尾。
  const next = [...current];
  wanted.forEach((key, i) => {
    if (slots[i] === undefined) next.push(key);
    else next[slots[i]!] = key;
  });
  return setOrder(db, next);
}
