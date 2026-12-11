// 当前数据源（跨页面共享）。
//
// 入口页选完数据源 → 工作台页要用它；两个页面是宿主路由里的两页（栈的深度 +1），
// 靠模块级 store 交接。刷新页面会丢 —— 丢了就在工作台页提示回入口页重选。
import { useSyncExternalStore } from 'react';
import type { DbTargetRef } from './types.js';

let current: DbTargetRef | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 当前数据源（没有则 null）。 */
export function getTarget(): DbTargetRef | null {
  return current;
}

/** 设置当前数据源。 */
export function setTarget(next: DbTargetRef | null): void {
  current = next;
  emit();
}

/** 订阅当前数据源。 */
export function useTarget(): DbTargetRef | null {
  return useSyncExternalStore(subscribe, getTarget, getTarget);
}
