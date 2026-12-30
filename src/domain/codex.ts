import { MAP_GROUPS } from '../config/gameConfig';
import type { MapGroupMeta } from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import type { LevelInfo } from '../data/questionBank';
import { getClearedDifficulties, getLevelBestStars, isLevelCleared } from './progression';
import type { SaveData } from './progression';

/**
 * 81 难图鉴投影：由关卡元数据 + 进度派生，不另存一套可能不同步的解锁表。
 * 未解锁卡不展示摘要正文；旧乱序未生效的卡不算有效收集。
 */

export interface CodexCard {
  nan: number;
  name: string;
  summary: string;
  characters: string;
  tag: string;
  groupOrdinal: string;
  groupTitle: string;
  /** 是否已有效收集（顺序前缀内且已点亮） */
  unlocked: boolean;
  clearedDifficulties: Difficulty[];
  bestStars: number | null;
}

export function groupForNan(nan: number): MapGroupMeta {
  const found = MAP_GROUPS.find((group) => nan >= group.from && nan <= group.to);
  if (found) return found;
  return MAP_GROUPS[MAP_GROUPS.length - 1]!;
}

export function buildCodexCards(save: SaveData, levels: readonly LevelInfo[]): CodexCard[] {
  return levels
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((level) => {
      const group = groupForNan(level.id);
      const unlocked = isLevelCleared(save, level.id);
      return {
        nan: level.id,
        name: level.name,
        summary: level.summary,
        characters: level.characters,
        tag: level.tag,
        groupOrdinal: group.ordinal,
        groupTitle: group.title,
        unlocked,
        clearedDifficulties: unlocked ? getClearedDifficulties(save, level.id) : [],
        bestStars: unlocked ? getLevelBestStars(save, level.id) : null,
      };
    });
}

export function codexCollectedCount(save: SaveData): number {
  let count = 0;
  for (let nan = 1; nan <= 81; nan += 1) {
    if (isLevelCleared(save, nan)) count += 1;
  }
  return count;
}

export interface CodexGroupStats {
  ordinal: string;
  title: string;
  from: number;
  to: number;
  collected: number;
  total: number;
}

export function buildCodexGroupStats(save: SaveData): CodexGroupStats[] {
  return MAP_GROUPS.map((group) => {
    let collected = 0;
    for (let nan = group.from; nan <= group.to; nan += 1) {
      if (isLevelCleared(save, nan)) collected += 1;
    }
    return {
      ordinal: group.ordinal,
      title: group.title,
      from: group.from,
      to: group.to,
      collected,
      total: group.to - group.from + 1,
    };
  });
}
