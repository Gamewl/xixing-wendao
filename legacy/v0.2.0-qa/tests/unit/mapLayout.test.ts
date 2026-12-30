import { describe, expect, it } from 'vitest';
import { GAME_HEIGHT, MAP_GROUPS, PLAYABLE_LIMIT, TOTAL_LEVELS } from '../../src/config/gameConfig';
import { buildMapLayout } from '../../src/ui/mapLayout';
import { LAYOUT } from '../../src/ui/theme';

describe('西行舆图布局（81 节点全图）', () => {
  const layout = buildMapLayout();

  it('绘制全部 81 个节点，ID 从 1 到 81 连续且不重不漏', () => {
    expect(layout.nodes).toHaveLength(TOTAL_LEVELS);
    expect(layout.nodes.map((node) => node.nan)).toEqual(
      Array.from({ length: TOTAL_LEVELS }, (_, index) => index + 1),
    );
  });

  it('81 难全部在布局层开放（顺序解锁由存档状态另行控制），不再有「后续开放」节点', () => {
    expect(layout.nodes.filter((node) => node.open).map((node) => node.nan)).toEqual(
      Array.from({ length: TOTAL_LEVELS }, (_, index) => index + 1),
    );
    expect(layout.nodes.filter((node) => !node.open)).toHaveLength(0);
    expect(PLAYABLE_LIMIT).toBe(81);
  });

  it('八程分区覆盖 1–81，最后一程包含 11 个节点', () => {
    expect(layout.groups).toHaveLength(8);
    expect(layout.groups.map((group) => group.nodes.length)).toEqual([10, 10, 10, 10, 10, 10, 10, 11]);
    expect(layout.groups[0]).toMatchObject({ ordinal: '第一程', title: '缘起与初难', from: 1, to: 10 });
    expect(layout.groups[7]).toMatchObject({ ordinal: '第八程', title: '最终与圆满', from: 71, to: 81 });
    expect(layout.groups.flatMap((group) => group.nodes.map((node) => node.nan))).toEqual(
      layout.nodes.map((node) => node.nan),
    );
    expect(MAP_GROUPS[0]?.from).toBe(1);
  });

  it('初始视口（scroll=0）内可完整看到前 10 难，方便顺序解锁与星标展示', () => {
    const initialVisible = layout.nodes.filter((node) => {
      const screenY = layout.viewportTop + node.y;
      return screenY - 60 > layout.viewportTop && screenY + 96 < layout.viewportBottom;
    });
    expect(initialVisible.map((node) => node.nan)).toEqual(expect.arrayContaining([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    for (const node of layout.nodes.slice(0, 10)) {
      const screenY = layout.viewportTop + node.y;
      expect(screenY - LAYOUT.mapNodeRadius).toBeGreaterThan(layout.viewportTop);
      expect(screenY + 98).toBeLessThan(layout.viewportBottom);
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.x).toBeLessThanOrEqual(720);
    }
  });

  it('五列蛇形路线：第一行从左到右，第二行从右到左', () => {
    const firstRow = layout.nodes.filter((node) => node.nan <= 5).sort((a, b) => a.nan - b.nan);
    expect(firstRow.map((node) => node.x)).toEqual([...LAYOUT.mapColumnXs]);
    expect(new Set(firstRow.map((node) => node.y)).size).toBe(1);
    const secondRow = layout.nodes.filter((node) => node.nan >= 6 && node.nan <= 10).sort((a, b) => a.nan - b.nan);
    expect(secondRow.map((node) => node.x)).toEqual([...LAYOUT.mapColumnXs].reverse());
    expect(new Set(secondRow.map((node) => node.y)).size).toBe(1);
  });

  it('第 81 难居中并与卷尾灵山图对齐', () => {
    const n81 = layout.nodes[80]!;
    expect(n81.x).toBe(360);
    expect(n81.y).toBe(layout.lingShanTop - 128);
    expect(n81.row).toBe(2);
  });

  it('可滚动到卷尾，节点、题签与灵山都位于内容范围内', () => {
    expect(layout.maxScroll).toBe(layout.contentHeight - layout.viewportHeight);
    expect(layout.maxScroll).toBeGreaterThan(2000);
    expect(layout.lingShanTop).toBeGreaterThan(layout.nodes[80]!.y);
    expect(layout.contentHeight).toBeGreaterThanOrEqual(layout.lingShanTop + 340 + 100);
    const n81ScreenYAtBottom = layout.viewportTop + layout.nodes[80]!.y - layout.maxScroll;
    expect(n81ScreenYAtBottom).toBeGreaterThan(layout.viewportTop);
    expect(n81ScreenYAtBottom).toBeLessThan(layout.viewportBottom);
    // 滚动到底时内容底边恰好落在视口底边
    expect(layout.contentHeight - layout.maxScroll).toBe(layout.viewportHeight);
    expect(layout.viewportBottom).toBe(GAME_HEIGHT - LAYOUT.mapFooterHeight);
  });

  it('布局确定且无节点越界', () => {
    const second = buildMapLayout();
    expect(second).toEqual(layout);
    for (const node of layout.nodes) {
      expect(node.x - 58).toBeGreaterThanOrEqual(0);
      expect(node.x + 58).toBeLessThanOrEqual(720);
      expect(node.y).toBeGreaterThan(0);
      expect(node.y).toBeLessThan(layout.contentHeight);
    }
  });
});
