// 插件自有 SVG 资产库 · 渲染层。
//
// 与宿主 svghub 同一口径：目录（catalog.ts）只存数据，这里负责画成 React 节点。
// 一条规则：**没有登记的名字不画**（返回 null）——图标错了会让人以为点的是另一件事。
import type { ReactNode, SVGProps } from 'react';
import { assetOf } from './catalog.js';
import type { SvgEl } from './catalog.js';

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  /** 资产名（见 catalog.ts 的 ICON_ASSETS）。 */
  name: string;
  /** 边长（正方形）；缺省 14。 */
  size?: number;
  /** 线宽覆盖；缺省取资产的 w，再缺省 1.8。 */
  weight?: number;
  /** 给了才做可访问命名（否则整颗图标对读屏隐藏）。 */
  title?: string;
}

function elNode(el: SvgEl, i: number): ReactNode {
  if ('p' in el) return <path key={i} d={el.p} />;
  if ('f' in el) return <path key={i} d={el.f} fill="currentColor" stroke="none" />;
  if ('c' in el) {
    const [cx, cy, r] = el.c;
    return (
      <circle
        key={i}
        cx={cx}
        cy={cy}
        r={r}
        fill={el.fill ? 'currentColor' : undefined}
        stroke={el.fill ? 'none' : undefined}
      />
    );
  }
  const [x, y, w, h, rx] = el.r;
  return (
    <rect
      key={i}
      x={x}
      y={y}
      width={w}
      height={h}
      rx={rx}
      fill={el.fill ? 'currentColor' : undefined}
      stroke={el.fill ? 'none' : undefined}
    />
  );
}

/** 通用图标：按资产名直出。 */
export function Icon({ name, size, weight, title, className, ...rest }: IconProps) {
  const asset = assetOf(name);
  if (!asset) return null;
  const px = size ?? 14;
  return (
    <svg
      width={px}
      height={px}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={weight ?? asset.w ?? 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      focusable="false"
      className={className}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {asset.els.map(elNode)}
    </svg>
  );
}
