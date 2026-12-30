import { DIFFICULTY_ORDER, MAX_SCORE_TENTHS, MAX_STARS, TOTAL_LEVELS } from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import type { SaveData } from './progression';

/**
 * 关卡状态纯函数（被 progression / achievements / skills / codex 共享）。
 * 单独成模块以避免 progression ↔ achievements 的运行时循环依赖。
 */

/** 由分值（0–10）换算展示星数：3.0 星对应 6.0 分；按 0.5 星向下取整。 */
export function starsFromScore(score: number): number {
  const tenths = Math.max(0, Math.min(MAX_SCORE_TENTHS, Math.round(score * 10)));
  return Math.min(MAX_STARS, Math.floor(tenths / 10) / 2);
}

export function computeUnlockedNan(cleared: Record<string, Difficulty[]>): number {
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if ((cleared[String(nan)] ?? []).length === 0) return nan;
  }
  return TOTAL_LEVELS;
}

/** 当前进度下可挑战的最高难号（顺序解锁前沿）。第 1 难始终解锁；81 难全部点亮后停留在 81。 */
export function getUnlockedNan(save: SaveData): number {
  return computeUnlockedNan(save.cleared);
}

/** 是否已解锁：只有在当前顺序推进前沿以内的关卡才可进入（含已通关关卡，可重复挑战）。 */
export function isLevelUnlocked(save: SaveData, nan: number): boolean {
  if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS) return false;
  return nan <= computeUnlockedNan(save.cleared);
}

export function getClearedDifficulties(save: SaveData, nan: number): Difficulty[] {
  return [...(save.cleared[String(nan)] ?? [])];
}

export function isLevelLit(save: SaveData, nan: number): boolean {
  return getClearedDifficulties(save, nan).length > 0;
}

/** 界面有效点亮：仅已解锁且已通关的关卡算点亮（兼容旧版乱序存档，不显示越级通关状态）。 */
export function isLevelCleared(save: SaveData, nan: number): boolean {
  return isLevelUnlocked(save, nan) && isLevelLit(save, nan);
}

/** 有效通关的难度组合：已解锁且该难度达到 ≥3★。 */
export function isDifficultyCleared(save: SaveData, nan: number, difficulty: Difficulty): boolean {
  return isLevelUnlocked(save, nan) && getClearedDifficulties(save, nan).includes(difficulty);
}

export function getLitCount(save: SaveData): number {
  let count = 0;
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if (isLevelCleared(save, nan)) count += 1;
  }
  return count;
}

/** 有效（前缀内）地狱通关数。 */
export function countHellClears(save: SaveData): number {
  let count = 0;
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if (isDifficultyCleared(save, nan, '地狱')) count += 1;
  }
  return count;
}

export function computePerfect(cleared: Record<string, Difficulty[]>): number[] {
  return Object.entries(cleared)
    .filter(([, difficulties]) => DIFFICULTY_ORDER.every((difficulty) => difficulties.includes(difficulty)))
    .map(([nan]) => Number(nan))
    .filter((nan) => Number.isInteger(nan) && nan >= 1 && nan <= TOTAL_LEVELS)
    .sort((a, b) => a - b);
}

/** 有效（前缀内）圆满关数：三档全通且已解锁。 */
export function countValidPerfects(save: SaveData): number {
  return computePerfect(save.cleared).filter((nan) => nan <= getUnlockedNan(save)).length;
}

/** 组合键：`难号:难度`，例如 `1:基础`。 */
export function comboKey(nan: number, difficulty: Difficulty): string {
  return `${nan}:${difficulty}`;
}

/** 解析组合键；格式或取值非法时返回 null。 */
export function parseComboKey(key: unknown): { nan: number; difficulty: Difficulty } | null {
  if (typeof key !== 'string') return null;
  const index = key.indexOf(':');
  if (index <= 0 || index === key.length - 1) return null;
  const nan = Number(key.slice(0, index));
  const difficulty = key.slice(index + 1);
  if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS) return null;
  if (!(DIFFICULTY_ORDER as readonly string[]).includes(difficulty)) return null;
  return { nan, difficulty: difficulty as Difficulty };
}

/**
 * 清洗组合键集合：只保留格式合法、去重且对应有效通关（该难度已 ≥3★）的条目。
 * 排序输出保证确定性；「有效」不含顺序前缀限制——前缀限制由成就计算统一收口。
 */
export function cleanComboList(raw: unknown, save: SaveData): string[] {
  if (!Array.isArray(raw)) return [];
  const result = new Set<string>();
  for (const entry of raw) {
    const parsed = parseComboKey(entry);
    if (!parsed) continue;
    if (!getClearedDifficulties(save, parsed.nan).includes(parsed.difficulty)) continue;
    result.add(comboKey(parsed.nan, parsed.difficulty));
  }
  return [...result].sort((a, b) => {
    const [aNan, aDiff] = a.split(':');
    const [bNan, bDiff] = b.split(':');
    const nanDiff = Number(aNan) - Number(bNan);
    if (nanDiff !== 0) return nanDiff;
    return (aDiff ?? '').localeCompare(bDiff ?? '', 'zh-Hans-CN');
  });
}

/** 是否存在旧版乱序通关记录（超出顺序前缀的 cleared 记录），用于非破坏性引导提示。 */
export function hasLegacyOutOfOrder(save: SaveData): boolean {
  const frontier = getUnlockedNan(save);
  for (let nan = frontier + 1; nan <= TOTAL_LEVELS; nan += 1) {
    if ((save.cleared[String(nan)] ?? []).length > 0) return true;
  }
  return false;
}

/** 是否应展示首次终章卡：81 难全部点亮且尚未读过。 */
export function shouldShowFinale(save: SaveData): boolean {
  return getLitCount(save) >= TOTAL_LEVELS && save.finaleSeen !== true;
}
