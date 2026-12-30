import { MAP_GROUPS, PLAYABLE_LIMIT } from '../config/gameConfig';
import { LAYOUT } from './theme';

export interface MapNodeLayout {
  nan: number;
  /** 内容容器坐标系中的圆心 x */
  x: number;
  /** 内容容器坐标系中的圆心 y（屏幕坐标需加视口顶部并减滚动量） */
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
  bannerTop: number;
  rows: number;
  nodes: MapNodeLayout[];
}

export interface MapLayout {
  groups: MapGroupLayout[];
  nodes: MapNodeLayout[];
  contentHeight: number;
  lingShanTop: number;
  viewportTop: number;
  viewportBottom: number;
  viewportHeight: number;
  maxScroll: number;
}

/**
 * 西行舆图布局：八程、81 难、五列蛇形路线。
 * 前 10 难排在第一程的前两行，进入舆图即可看到并点击；
 * 71–81 难的第十一节点（第 81 难）单独居中，与卷尾灵山对齐。
 */
export function buildMapLayout(): MapLayout {
  const nodeBlockBottom = 84;
  const gapAfterGroup = 40;
  const lingShanGap = 4;
  const lingShanHeight = 340;
  // 卷尾灵山图下方留出题签与底栏空间，避免文字压在云海上。
  const bottomPadding = 100;
  const cols = LAYOUT.mapColumns;

  let cursor = LAYOUT.mapContentTop;
  const groups: MapGroupLayout[] = [];
  const nodes: MapNodeLayout[] = [];

  MAP_GROUPS.forEach((meta, groupIndex) => {
    const ids: number[] = [];
    for (let nan = meta.from; nan <= meta.to; nan += 1) ids.push(nan);
    const rows = Math.ceil(ids.length / cols);
    const bannerTop = cursor;
    const groupNodes: MapNodeLayout[] = ids.map((nan, index) => {
      const row = Math.floor(index / cols);
      let col = row % 2 === 0 ? index % cols : cols - 1 - (index % cols);
      // 八程共 11 个节点：最后一行只有第 81 难，置于中线。
      if (rows === 3 && row === 2 && ids.length % cols === 1) col = 2;
      const x = LAYOUT.mapColumnXs[col] ?? 360;
      const y = bannerTop + LAYOUT.mapFirstRowOffset + row * LAYOUT.mapRowStep;
      return {
        nan,
        x,
        y,
        row,
        col,
        groupIndex,
        open: nan <= PLAYABLE_LIMIT,
      };
    });
    const lastCenterY = bannerTop + LAYOUT.mapFirstRowOffset + (rows - 1) * LAYOUT.mapRowStep;
    groups.push({
      index: groupIndex,
      ordinal: meta.ordinal,
      title: meta.title,
      from: meta.from,
      to: meta.to,
      bannerTop,
      rows,
      nodes: groupNodes,
    });
    nodes.push(...groupNodes);
    cursor = lastCenterY + nodeBlockBottom + gapAfterGroup;
  });

  const lingShanTop = cursor + lingShanGap;
  const contentHeight = lingShanTop + lingShanHeight + bottomPadding;
  const viewportTop = LAYOUT.mapHeaderHeight;
  const viewportBottom = LAYOUT.height - LAYOUT.mapFooterHeight;
  const viewportHeight = viewportBottom - viewportTop;
  const maxScroll = Math.max(0, contentHeight - viewportHeight);

  return {
    groups,
    nodes,
    contentHeight,
    lingShanTop,
    viewportTop,
    viewportBottom,
    viewportHeight,
    maxScroll,
  };
}
