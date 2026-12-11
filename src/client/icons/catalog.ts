// 插件自有 SVG 资产库 · 目录（纯数据，无 React 依赖）。
//
// 口径跟宿主 svghub 一致：24×24 网格 / fill=none / stroke=currentColor / round 端点 ——
// 颜色跟文字走，尺寸由调用方给。列表项的操作按钮优先用这里的图标，不用文字。
//
// 图元只收四种：描边路径 p、填充路径 f、圆 c、矩形 r。

export type SvgEl =
  | { p: string }
  | { f: string }
  | { c: [number, number, number]; fill?: boolean }
  | { r: [number, number, number, number, number?]; fill?: boolean };

export interface SvgAsset {
  /** 资产名（全库唯一，调用方按字符串引用）。 */
  name: string;
  /** 中文名（title 提示 / 检索用）。 */
  label: string;
  els: SvgEl[];
  /** 检索词。 */
  keys?: string[];
  /** 线宽覆盖（默认 1.8）。 */
  w?: number;
}

/** 描边路径。 */
export const p = (d: string): SvgEl => ({ p: d });
/** 填充路径。 */
export const f = (d: string): SvgEl => ({ f: d });
/** 圆。 */
export const c = (cx: number, cy: number, r: number, fill = false): SvgEl => ({ c: [cx, cy, r], fill });
/** 矩形。 */
export const r = (x: number, y: number, w: number, h: number, rx?: number): SvgEl => ({ r: [x, y, w, h, rx] });

/** 全库资产。 */
export const ICON_ASSETS: SvgAsset[] = [
  {
    name: 'plus',
    label: '添加',
    keys: ['add', 'new', '新增'],
    els: [p('M12 5v14'), p('M5 12h14')],
  },
  {
    name: 'trash',
    label: '删除',
    keys: ['delete', 'remove', '删除'],
    els: [p('M4 7h16'), p('M9 7V5h6v2'), p('M6 7l1 13h10l1-13'), p('M10 11v6'), p('M14 11v6')],
  },
  {
    name: 'edit',
    label: '编辑',
    keys: ['edit', 'pencil', '修改'],
    els: [p('M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3z'), p('M14.5 6.5l3 3')],
  },
  {
    name: 'grip',
    label: '拖拽手柄',
    keys: ['drag', 'grip', 'move', '拖拽'],
    els: [c(9, 6, 1.2, true), c(15, 6, 1.2, true), c(9, 12, 1.2, true), c(15, 12, 1.2, true), c(9, 18, 1.2, true), c(15, 18, 1.2, true)],
  },
  {
    name: 'undo',
    label: '撤回',
    keys: ['undo', 'restore', '撤回'],
    els: [p('M4 9h10a5 5 0 0 1 0 10h-6'), p('M8 5L4 9l4 4')],
  },
  {
    name: 'trash-bin',
    label: '回收箱',
    keys: ['recycle', 'bin', '回收箱'],
    els: [p('M3 6h18'), p('M8 6V4h8v2'), p('M6 6l1 14h10l1-14'), p('M10 10v7'), p('M14 10v7')],
  },
  {
    name: 'search',
    label: '搜索',
    keys: ['search', 'filter', '筛选'],
    els: [c(11, 11, 6), p('M15.5 15.5L20 20')],
  },
  {
    name: 'database',
    label: '数据库',
    keys: ['db', 'database', '数据库'],
    els: [p('M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z'), p('M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6'), p('M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3')],
  },
  {
    name: 'server',
    label: '服务器',
    keys: ['server', 'postgres', '服务器'],
    els: [r(3, 4, 18, 7, 2), r(3, 13, 18, 7, 2), p('M7 7.5h.01'), p('M7 16.5h.01')],
  },
  {
    name: 'file',
    label: '文件',
    keys: ['file', 'sqlite', '文件'],
    els: [p('M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z'), p('M14 3v5h5')],
  },
  {
    name: 'refresh',
    label: '刷新',
    keys: ['refresh', 'reload', '刷新'],
    els: [p('M20 12a8 8 0 1 1-2.3-5.6'), p('M20 4v5h-5')],
  },
  {
    name: 'save',
    label: '保存',
    keys: ['save', '保存'],
    els: [p('M5 4h11l3 3v13H5z'), p('M8 4v6h7V4'), p('M8 20v-6h8v6')],
  },
  {
    name: 'settings',
    label: '设置',
    keys: ['settings', 'gear', '设置'],
    els: [c(12, 12, 3), p('M12 3v2.5'), p('M12 18.5V21'), p('M3 12h2.5'), p('M18.5 12H21'), p('M5.6 5.6l1.8 1.8'), p('M16.6 16.6l1.8 1.8'), p('M18.4 5.6l-1.8 1.8'), p('M7.4 16.6l-1.8 1.8')],
  },
  {
    name: 'back',
    label: '返回',
    keys: ['back', 'left', '返回'],
    els: [p('M15 5l-7 7 7 7')],
  },
  {
    name: 'chevron-right',
    label: '进入',
    keys: ['chevron', 'right', '进入'],
    els: [p('M9 5l7 7-7 7')],
  },
  {
    name: 'check',
    label: '通过',
    keys: ['check', 'ok', '通过'],
    els: [p('M5 13l4 4L19 7')],
  },
  {
    name: 'alert',
    label: '警示',
    keys: ['alert', 'warning', '警示'],
    els: [p('M12 4l9 16H3z'), p('M12 10v4'), p('M12 17h.01')],
  },
  {
    name: 'link',
    label: '连接测试',
    keys: ['link', 'plug', '连接'],
    els: [p('M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 1 0-5.7-5.7L11.5 7'), p('M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 1 0 5.7 5.7L12.5 17')],
  },
  {
    name: 'play',
    label: '执行',
    keys: ['play', 'run', '执行'],
    els: [p('M8 5l11 7-11 7z')],
  },
  {
    name: 'eraser',
    label: '清空',
    keys: ['eraser', 'clear', '清空'],
    els: [p('M4 16l8-8 6 6-6 6H6z'), p('M12 8l4-4 6 6-4 4')],
  },
  {
    name: 'download',
    label: '导出',
    keys: ['download', 'export', '导出'],
    els: [p('M12 4v10'), p('M8 11l4 4 4-4'), p('M5 19h14')],
  },
];

const BY_NAME = new Map(ICON_ASSETS.map((a) => [a.name, a]));

/** 按名字取资产。 */
export function assetOf(name: string): SvgAsset | undefined {
  return BY_NAME.get(name);
}
