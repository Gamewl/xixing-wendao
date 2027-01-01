import { describe, expect, it } from 'vitest';
import {
  POPUP_Y_OFFSETS,
  choosePopupY,
  popupRectAt,
  popupRectsOverlap,
  type PopupRect,
} from '../../src/ui/popupLayout';

/**
 * V2.4.1：战斗飘字避让（纯函数）。
 * 回归背景：图标+回合数药丸变宽后，袈裟护体（全队护盾）、法天象地（同目标双状态）、
 * 阴阳二气瓶（定身 + 附加火伤）的旧位置会互相覆盖；choosePopupY 负责错层。
 */
const BOUNDS = { minY: 44, maxY: 676 };

function placeAll(xs: number[], width: number, height: number, baseY: number): { x: number; y: number; rect: PopupRect }[] {
  const placed: { x: number; y: number; rect: PopupRect }[] = [];
  for (const x of xs) {
    const y = choosePopupY(baseY, x, width, height, placed.map((p) => p.rect), BOUNDS);
    placed.push({ x, y, rect: popupRectAt(x, y, width, height) });
  }
  return placed;
}

function assertPairwiseClear(placed: { rect: PopupRect }[], gap = 4): void {
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      expect(popupRectsOverlap(placed[i]!.rect, placed[j]!.rect, gap), `#${i} 与 #${j} 不应相交`).toBe(false);
    }
  }
}

describe('V2.4.1 飘字避让', () => {
  it('矩形相交判定：边界相接在 gap=0 时不算相交，gap=4 时视为过近', () => {
    const a = popupRectAt(0, 0, 100, 32);
    const b = popupRectAt(100, 0, 100, 32); // 边缘相接
    expect(popupRectsOverlap(a, b, 0)).toBe(false);
    expect(popupRectsOverlap(a, b, 4)).toBe(true);
    expect(popupRectsOverlap(a, popupRectAt(60, 0, 100, 32), 4)).toBe(true);
    expect(popupRectsOverlap(a, popupRectAt(0, 32, 100, 32), 0)).toBe(false);
    expect(popupRectsOverlap(a, popupRectAt(0, 32, 100, 32), 4)).toBe(true);
    expect(popupRectsOverlap(a, popupRectAt(0, 30, 100, 32), 4)).toBe(true);
  });

  it('袈裟护体全队护盾（5 人，宽 151 药丸）：逐个错层后两两不重叠、全在安全区', () => {
    // 5 人站位：x = 96,208,320,432,544；左右两端按 24px 安全边距钳制（半宽 75.5 → 99.5 / 1180.5）
    const xs = [99.5, 208, 320, 432, 544];
    const placed = placeAll(xs, 151, 32, 330);
    assertPairwiseClear(placed);
    for (const p of placed) {
      expect(p.rect.left).toBeGreaterThanOrEqual(24);
      expect(p.rect.right).toBeLessThanOrEqual(1280 - 24);
      expect(p.rect.top).toBeGreaterThanOrEqual(24);
      expect(p.rect.bottom).toBeLessThanOrEqual(720 - 24);
    }
    // 向下错层优先（不应跑到头顶招式名/被动提示的上方）
    expect(placed.every((p) => p.y >= 330)).toBe(true);
    // 相邻 112px 间距的队员必须被分到不同层
    expect(placed[0]!.y).not.toBe(placed[1]!.y);
    expect(placed[1]!.y).not.toBe(placed[2]!.y);
    expect(placed[2]!.y).not.toBe(placed[3]!.y);
    expect(placed[3]!.y).not.toBe(placed[4]!.y);
  });

  it('4 人全队护盾（nan=16 场景，x=152,264,376,488）：两两不重叠', () => {
    const placed = placeAll([152, 264, 376, 488], 151, 32, 330);
    assertPairwiseClear(placed);
    expect(new Set(placed.map((p) => p.y)).size).toBeGreaterThanOrEqual(2);
  });

  it('同目标多状态（法天象地 攻击提升→护盾；阴阳 定身→附加火伤）：依次向下错层 38px', () => {
    const first = choosePopupY(330, 208, 151, 32, [], BOUNDS);
    const firstRect = popupRectAt(208, first, 151, 32);
    const second = choosePopupY(330, 208, 151, 32, [firstRect], BOUNDS);
    expect(first).toBe(330);
    expect(second).toBe(368);
    const secondRect = popupRectAt(208, second, 151, 32);
    expect(popupRectsOverlap(firstRect, secondRect, 4)).toBe(false);
    // 第三枚同目标：继续向下到 406（14 个候选足以容纳 2–3 个状态）
    const third = choosePopupY(330, 208, 151, 32, [firstRect, secondRect], BOUNDS);
    expect(third).toBe(406);
    expect(popupRectsOverlap(popupRectAt(208, third, 151, 32), secondRect, 4)).toBe(false);
  });

  it('多敌但间距足够（3 敌 x=804,960,1116，宽 135、间距 156）：同一 y 互不重叠', () => {
    const placed = placeAll([804, 960, 1116], 135, 32, 276);
    assertPairwiseClear(placed);
    expect(new Set(placed.map((p) => p.y)).size).toBe(1);
    // 2 敌（间隔 156）同理
    const two = placeAll([960, 1116], 135, 32, 276);
    assertPairwiseClear(two);
  });

  it('不同宽度的混合飘字（伤害 -18 窄 + 状态药丸宽）：窄飘字先占位后，药丸错层', () => {
    const dmg = { rect: popupRectAt(960, 276, 46, 34), x: 960, y: 276 };
    const statusY = choosePopupY(276, 960, 151, 32, [dmg.rect], BOUNDS);
    expect(statusY).toBe(314);
    expect(popupRectsOverlap(popupRectAt(960, statusY, 151, 32), dmg.rect, 4)).toBe(false);
  });

  it('安全区钳制：底部拥挤时向上错层/不越界；候选偏移与全覆盖时回退 clamp(baseY)', () => {
    // 5 枚占满向下 3 层 + 原层，第 6 枚应向上/或其它空位；首先验证单枚在底部不越界。
    const low = choosePopupY(690, 640, 151, 32, [], { minY: 44, maxY: 660 });
    expect(low).toBe(660);
    expect(popupRectAt(640, low, 151, 32).bottom).toBe(676);
    // 极窄安全区：所有候选都冲突时回退 clamp(baseY)。
    const full: PopupRect[] = POPUP_Y_OFFSETS.map((_, i) => popupRectAt(640, 100 + i * 1, 400, 600));
    const fallback = choosePopupY(100, 640, 151, 32, full, { minY: 44, maxY: 676 });
    expect(fallback).toBe(100);
  });
});
