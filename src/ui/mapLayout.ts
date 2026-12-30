import { MAP_GROUPS, PLAYABLE_LIMIT } from '../config/gameConfig';
import { LAYOUT } from './theme';

export interface MapNodeLayout {
  nan: number;
  /** 内容容器坐标系中的圆心 x（横向长卷，屏幕坐标需减 scrollX） */
  x: number;
  /** 内容容器坐标系中的圆心 y（屏幕坐标需加视口顶部） */
  y: number;
  row: number;
  col: number;
  groupIndex: number;
  open: boolean;
}

export interface MapGroupLayout {
  index: number;
  ordinal: string;
  title: string;
  from: number;
  to: number;
  left: number;
  right: number;
  bannerY: number;
  /** 兼容旧竖屏场景的别名（横屏布局中与 bannerY 相同） */
  bannerTop: number;
  rows: number;
  nodes: MapNodeLayout[];
}

export interface MapLayout {
  groups: MapGroupLayout[];
  nodes: MapNodeLayout[];
  contentWidth: number;
  lingShanX: number;
  /** 兼容旧竖屏场景（横屏布局不再使用，恒为 0） */
  lingShanTop: number;
  viewportTop: number;
  viewportBottom: number;
  viewportWidth: number;
  maxScrollX: number;
  /** 兼容旧竖屏场景的别名（横屏布局以 maxScrollX 为准） */
  maxScroll: number;
  viewportHeight: number;
  contentHeight: number;
}

const SECTION_WIDTH = 460;
const SECTION_GAP = 64;
const COLUMN_XS = [150, 310, 470] as const;
const FIRST_ROW_OFFSET = 84;
const ROW_STEP = 88;
const BANNER_HEIGHT = 56;
const LING_SHAN_WIDTH = 320;

/**
 * 西行舆图（横屏长卷）：八程自左向右分段排布，每程 3 列 × ≤4 行节点；
 * 横向滚动纵览 81 难，卷尾为灵山图。81 难全部在布局层开放，
 * 顺序解锁由存档状态另行控制。
 */
export function buildMapLayout(): MapLayout {
  let cursor = LAYOUT.mapContentLeft;
  const groups: MapGroupLayout[] = [];
  const nodes: MapNodeLayout[] = [];

  MAP_GROUPS.forEach((meta, groupIndex) => {
    const ids: number[] = [];
    for (let nan = meta.from; nan <= meta.to; nan += 1) ids.push(nan);
    const rows = Math.ceil(ids.length / 3);
    const bannerY = LAYOUT.mapContentTop;
    const groupNodes: MapNodeLayout[] = ids.map((nan, index) => {
      const row = Math.floor(index / 3);
      const col = index % 3;
      return {
        nan,
        x: cursor + COLUMN_XS[col]!,
        y: bannerY + BANNER_HEIGHT + FIRST_ROW_OFFSET + row * ROW_STEP,
        row,
        col,
        groupIndex,
        open: nan <= PLAYABLE_LIMIT,
      };
    });
    const sectionRight = cursor + SECTION_WIDTH;
    groups.push({
      index: groupIndex,
      ordinal: meta.ordinal,
      title: meta.title,
      from: meta.from,
      to: meta.to,
      left: cursor,
      right: sectionRight,
      bannerY,
      bannerTop: bannerY,
      rows,
      nodes: groupNodes,
    });
    nodes.push(...groupNodes);
    cursor = sectionRight + SECTION_GAP;
  });

  const lingShanX = cursor + 40;
  const contentWidth = lingShanX + LING_SHAN_WIDTH + 80;
  const viewportTop = LAYOUT.mapHeaderHeight;
  const viewportBottom = LAYOUT.height - LAYOUT.mapFooterHeight;
  const viewportWidth = LAYOUT.width;
  const maxScrollX = Math.max(0, contentWidth - viewportWidth);

  return {
    groups,
    nodes,
    contentWidth,
    lingShanX,
    lingShanTop: 0,
    viewportTop,
    viewportBottom,
    viewportWidth,
    maxScrollX,
    maxScroll: maxScrollX,
    viewportHeight: viewportBottom - viewportTop,
    contentHeight: 1,
  };
}
