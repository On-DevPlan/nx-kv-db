// 客户端小工具：错误文案、文件大小、CSV / JSON 导出、路径缩短、目标参数。
import type { DbTargetRef, StatementResult } from './types.js';

export function errText(e: unknown): string {
  return String((e as Error)?.message || e || '未知错误');
}

/** 人类可读的文件大小。 */
export function prettyBytes(n: number): string {
  const size = Number(n) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${(size / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 只保留路径末两段（最近文件标签用）。 */
export function shortPath(path: string): string {
  const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return path;
  return parts.slice(-2).join('/');
}

/** 文件名（不含目录）。 */
export function baseName(path: string): string {
  const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || String(path || '');
}

/** SQL 压成一行（列表 / 标题摘要用）。 */
export function oneLine(sql: string, max = 100): string {
  const text = String(sql || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * 当前数据源 → RPC 参数。
 *
 * 服务端按 kind 分派：sqlite 走路径，postgres 走连接 id（口令只在服务端）。
 */
export function targetParams(target: DbTargetRef): Record<string, string> {
  if (target.kind === 'postgres') return { kind: 'postgres', connectionId: String(target.connectionId || '') };
  return { kind: 'sqlite', path: String(target.path || '') };
}

/** 把一条记录挪到目标位置（拖拽排序）。 */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item!);
  return next;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 把结果集转成 CSV（带 BOM，Excel 打开中文不乱码）。 */
export function toCsv(statement: StatementResult): string {
  const header = statement.columns.map(csvCell).join(',');
  const lines = statement.rows.map((row) => statement.columns.map((col) => csvCell(row[col])).join(','));
  return `﻿${[header, ...lines].join('\r\n')}`;
}

/** 触发浏览器下载一段文本。 */
export function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 立刻 revoke 在部分浏览器会中断下载，延迟释放。
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
