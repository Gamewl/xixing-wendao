import { describe, expect, it } from 'vitest';
import { GAME_HEIGHT, GAME_WIDTH, MAP_GROUPS, PLAYABLE_LIMIT, TOTAL_LEVELS } from '../../src/config/gameConfig';
import { buildMapLayout } from '../../src/ui/mapLayout';
import { LAYOUT } from '../../src/ui/theme';

describe('西行舆图横屏长卷布局（81 节点横向滚动）', () => {
  const layout = buildMapLayout();

  it('绘制全部 81 个节点，ID 从 1 到 81 连续且不重不漏', () => {
    expect(layout.nodes).toHaveLength(TOTAL_LEVELS);
    expect(layout.nodes.map((node) => node.nan)).toEqual(
      Array.from({ length: TOTAL_LEVELS }, (_, index) => index + 1),
    );
  });

  it('81 难全部在布局层开放（顺序解锁由存档状态另行控制）', () => {
    expect(layout.nodes.filter((node) => node.open)).toHaveLength(81);
    expect(PLAYABLE_LIMIT).toBe(81);
  });

  it('八程分段覆盖 1–81，横向排布自左向右；最后一程 11 个节点', () => {
    expect(layout.groups).toHaveLength(8);
    expect(layout.groups.map((group) => group.nodes.length)).toEqual([10, 10, 10, 10, 10, 10, 10, 11]);
    expect(layout.groups[0]).toMatchObject({ ordinal: '第一程', title: '缘起与初难', from: 1, to: 10 });
    expect(layout.groups[7]).toMatchObject({ ordinal: '第八程', title: '最终与圆满', from: 71, to: 81 });
    for (let index = 1; index < layout.groups.length; index += 1) {
      expect(layout.groups[index]!.left).toBeGreaterThan(layout.groups[index - 1]!.right);
    }
    expect(MAP_GROUPS[0]?.from).toBe(1);
  });

  it('节点在视口高度内（头部 96 / 尾部 72），3 列 × ≤4 行，横向滚动可达卷尾', () => {
    for (const node of layout.nodes) {
      expect(node.y).toBeGreaterThan(layout.viewportTop);
      expect(node.y).toBeLessThan(layout.viewportBottom);
      expect(node.x).toBeGreaterThan(0);
      expect(node.x).toBeLessThan(layout.contentWidth);
    }
    expect(layout.maxScrollX).toBe(layout.contentWidth - GAME_WIDTH);
    expect(layout.maxScrollX).toBeGreaterThan(2000);
    expect(layout.lingShanX).toBeGreaterThan(layout.nodes[80]!.x);
    expect(layout.viewportBottom).toBe(GAME_HEIGHT - LAYOUT.mapFooterHeight);
  });

  it('每程节点行内从左到右：第 1 行 3 个节点 x 递增', () => {
    const firstRow = layout.groups[0]!.nodes.slice(0, 3);
    expect(firstRow.map((node) => node.x)).toEqual([...firstRow].map((node) => node.x).sort((a, b) => a - b));
    expect(firstRow[0]!.row).toBe(0);
    expect(firstRow[2]!.col).toBe(2);
  });

  it('第 81 难位于第八程，与卷尾灵山相邻', () => {
    const n81 = layout.nodes[80]!;
    expect(n81.groupIndex).toBe(7);
    expect(layout.lingShanX).toBeGreaterThan(n81.x);
  });

  it('布局确定且无节点越界', () => {
    const second = buildMapLayout();
    expect(second).toEqual(layout);
    for (const node of layout.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(LAYOUT.mapContentLeft);
      expect(node.x).toBeLessThan(layout.contentWidth);
    }
  });
});
