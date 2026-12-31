import levelCharactersConfig from '../../config/level_characters.json';
import { assetLookup, splitCharacterNames } from './assetMap';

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

/** 同人异名（仅用于「其他人物」去重，不建立别名，避免影响各自立绘）。 */
const EXTRA_CAST_EQUIV: Record<string, string> = { 赛太岁: '金毛犼', 金毛犼: '赛太岁' };

/**
 * 本关「其他人物」（V2.0 第二批补齐）：取自题库行文 `level.characters` 中**有立绘**、且未出现在
 * 出场表 cast 中的角色（按行文顺序，去重，最多 max 位）。
 * 用途：简报与图鉴详情的「其他人物」小立绘行 —— 让李天王/哪吒/弥勒佛等配角立绘在对应关卡可见；
 * 不修改用户确认过的 level_characters 出场表；无立绘的名字（如尚未补齐的「十八公」）自动跳过。
 */
export function getLevelExtraCast(nan: number, dataCharacters: string, max = 4): string[] {
  const cast = getLevelCast(nan, dataCharacters);
  const canon = new Set<string>();
  const addCanon = (name: string): void => {
    for (const target of assetLookup.resolveCharacterNames(name)) canon.add(target);
    const eq = EXTRA_CAST_EQUIV[name];
    if (eq) canon.add(eq);
  };
  for (const name of cast.cast) addCanon(name);
  const extras: string[] = [];
  for (const token of splitCharacterNames(dataCharacters)) {
    if (extras.length >= max) break;
    const targets = assetLookup.resolveCharacterNames(token);
    if (!targets.some((target) => assetLookup.characterPath(target))) continue; // 无立绘 → 跳过
    if (targets.some((target) => canon.has(target)) || (EXTRA_CAST_EQUIV[token] && canon.has(EXTRA_CAST_EQUIV[token]!))) {
      continue;
    }
    extras.push(token);
    addCanon(token);
  }
  return extras;
}
