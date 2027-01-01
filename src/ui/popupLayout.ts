/**
 * V2.4.1：战斗飘字避让（纯函数，便于 Node 单测）。
 *
 * 背景：状态飘字加上「状态图标 + 名称 + 回合数」药丸后变宽（约 130–160px），
 * 而全队/多目标状态（袈裟护体全队护盾、金刚琢群体定身）以及同目标多状态
 * （法天象地 攻击提升+护盾、阴阳二气瓶 定身+附加火伤）会在同一时刻/相邻时刻出现；
 * 若都放在角色正上方同一位置会互相覆盖。这里按「先向下错层、再向上」的顺序
 * 为每枚飘字挑选一个不与现存飘字相交、且收在安全区内的 y。
 */

export interface PopupRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface PopupBounds {
  /** 飘字中心允许的最小 y（已按自身高度留出安全边距） */
  minY: number;
  /** 飘字中心允许的最大 y */
  maxY: number;
}

/** 与当前位置对应的矩形（中心 + 宽高）。 */
export function popupRectAt(x: number, y: number, width: number, height: number): PopupRect {
  return {
    left: x - width / 2,
    right: x + width / 2,
    top: y - height / 2,
    bottom: y + height / 2,
  };
}

/** 两个矩形是否相交（含 gap 间距；边界刚好相接不算相交）。 */
export function popupRectsOverlap(a: PopupRect, b: PopupRect, gap = 4): boolean {
  return !(a.right + gap <= b.left || b.right + gap <= a.left || a.bottom + gap <= b.top || b.bottom + gap <= a.top);
}

/**
 * 候选纵向偏移（优先向下错层，避免撞上角色头顶的招式名/被动提示；下方也不够时再向上）。
 * 间距 38px：药丸高 32 + 6px 间隙，飘字上浮幅度一致时仍保持不重叠。
 */
export const POPUP_Y_OFFSETS: readonly number[] = [0, 38, 76, -38, 114, -76, 152, -114, 190, -152, 228, -190, 266, -228];

/**
 * 为一枚新飘字选择中心 y：在不与 active 中任何飘字相交的前提下，取最接近 baseY 的候选偏移；
 * 结果始终 clamp 在 [bounds.minY, bounds.maxY]。若所有候选都冲突（极端拥挤），返回 clamp 后的 baseY。
 */
export function choosePopupY(
  baseY: number,
  x: number,
  width: number,
  height: number,
  active: readonly PopupRect[],
  bounds: PopupBounds,
  gap = 4,
): number {
  const minY = Math.min(bounds.minY, bounds.maxY);
  const maxY = Math.max(bounds.minY, bounds.maxY);
  const center = Math.max(minY, Math.min(maxY, baseY));
  for (const offset of POPUP_Y_OFFSETS) {
    const y = Math.max(minY, Math.min(maxY, center + offset));
    const rect = popupRectAt(x, y, width, height);
    if (!active.some((other) => popupRectsOverlap(rect, other, gap))) return y;
  }
  return center;
}
