import levelCharactersConfig from '../../config/level_characters.json';
import { splitCharacterNames } from './assetMap';

/**
 * 逐关人物出场表（config/level_characters.json，内容口径经用户确认的扩展点）：
 * - cast：本关出场人物（按展示优先序），简报/难度弹层/图鉴/结算统一使用；
 * - foe：本关对战者（答题页敌方立绘）；为 null 时取 cast 第一位作为「应劫者」展示；
 * - 未配置的关卡回退到 levels 元数据的 characters 字段（split 后作为 cast）。
 * 该表只影响展示，不参与评分/解锁/存档；源题库 levels 元数据保持不变。
 */

export interface LevelCast {
  cast: string[];
  foe: string | null;
}

export interface LevelCharactersConfig {
  version: number;
  levels: Record<string, { cast: string[]; foe: string | null }>;
}

export const LEVEL_CHARACTERS = levelCharactersConfig as LevelCharactersConfig;

export function getLevelCast(nan: number, dataCharacters: string): LevelCast {
  const entry = LEVEL_CHARACTERS.levels[String(nan)];
  if (entry && Array.isArray(entry.cast) && entry.cast.length > 0) {
    return {
      cast: entry.cast.map((name) => name.trim()).filter((name) => name.length > 0),
      foe: typeof entry.foe === 'string' && entry.foe.trim() ? entry.foe.trim() : null,
    };
  }
  const tokens = splitCharacterNames(dataCharacters);
  return { cast: tokens, foe: null };
}

/** 答题页敌方：foe 优先；无 foe 时取 cast 第一位。 */
export function getLevelFoe(nan: number, dataCharacters: string): string | null {
  const cast = getLevelCast(nan, dataCharacters);
  return cast.foe ?? cast.cast[0] ?? null;
}
