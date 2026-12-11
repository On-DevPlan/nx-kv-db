// 适配器注册表：按 kind 取实现；后续加 MySQL / Redis 只需新增文件并在这里登记。
import type { DbAdapter } from './types.js';
import { sqliteAdapter } from './sqlite.js';
import { postgresAdapter } from './postgres.js';

const REGISTRY = new Map<string, DbAdapter>([
  [sqliteAdapter.kind, sqliteAdapter],
  [postgresAdapter.kind, postgresAdapter],
]);

/** 按 kind 取适配器；缺省 sqlite。未知 kind 直接抛错。 */
export function adapterOf(kind: unknown = 'sqlite'): DbAdapter {
  const key = String(kind || 'sqlite');
  const adapter = REGISTRY.get(key);
  if (!adapter) throw new Error(`不支持的数据库类型：${key}`);
  return adapter;
}

/** 已登记的适配器清单（客户端可用于展示支持种类）。 */
export function listAdapters(): Array<{ kind: string; label: string }> {
  return [...REGISTRY.values()].map((adapter) => ({ kind: adapter.kind, label: adapter.label }));
}

export type { DbAdapter } from './types.js';
