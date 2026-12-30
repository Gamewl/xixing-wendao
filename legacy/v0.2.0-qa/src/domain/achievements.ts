import { ACHIEVEMENTS_CONFIG, TOTAL_LEVELS } from '../config/gameConfig';
import type { AchievementDef, TitleDef } from '../config/gameConfig';
import type { SaveData } from './progression';
import {
  comboKey,
  countHellClears,
  countValidPerfects,
  getLitCount,
  isDifficultyCleared,
  isLevelCleared,
  parseComboKey,
} from './levelState';

/**
 * 成就与称号全部由当前进度派生，不另存易冲突副本。
 * 判定中的点亮/通关/圆满/原始全对均以「当前可进入范围」（顺序前缀）内的有效记录为准；
 * 旧乱序记录补齐前缀后自动计入。
 */

export interface AchievementState {
  unlockedIds: string[];
  honor: number;
}

export function getAchievementDefs(): readonly AchievementDef[] {
  return ACHIEVEMENTS_CONFIG.achievements;
}

export function getTitleDefs(): readonly TitleDef[] {
  return ACHIEVEMENTS_CONFIG.titles;
}

export function getAchievementDef(id: string): AchievementDef | undefined {
  return ACHIEVEMENTS_CONFIG.achievements.find((entry) => entry.id === id);
}

export function evaluateAchievement(save: SaveData, def: AchievementDef): boolean {
  const { type, value } = def.condition;
  switch (type) {
    case 'litCountMin':
      return getLitCount(save) >= value;
    case 'levelLit':
      return isLevelCleared(save, value);
    case 'perfectCountMin':
      return countValidPerfects(save) >= value;
    case 'hellClearMin':
      return countHellClears(save) >= value;
    case 'noHintClearMin': {
      let count = 0;
      for (const entry of save.noHintClears) {
        const parsed = parseComboKey(entry);
        if (parsed && isDifficultyCleared(save, parsed.nan, parsed.difficulty)) count += 1;
      }
      return count >= value;
    }
    case 'rawPerfectHellCount': {
      let count = 0;
      for (const entry of save.rawPerfects) {
        const parsed = parseComboKey(entry);
        if (parsed && parsed.difficulty === '地狱' && isDifficultyCleared(save, parsed.nan, '地狱')) {
          count += 1;
        }
      }
      return count >= value;
    }
    default:
      return false;
  }
}

export function computeAchievementState(save: SaveData): AchievementState {
  const unlockedIds: string[] = [];
  let honor = 0;
  for (const def of ACHIEVEMENTS_CONFIG.achievements) {
    if (evaluateAchievement(save, def)) {
      unlockedIds.push(def.id);
      honor += def.honor;
    }
  }
  return { unlockedIds, honor };
}

/** 称号取满足条件的最高阈值项。 */
export function titleForHonor(honor: number): string {
  const titles = [...ACHIEVEMENTS_CONFIG.titles].sort((a, b) => a.minHonor - b.minHonor);
  let current = titles[0]?.name ?? '行脚僧';
  for (const title of titles) {
    if (honor >= title.minHonor) current = title.name;
  }
  return current;
}

export function computeTitle(save: SaveData): string {
  return titleForHonor(computeAchievementState(save).honor);
}

/** 结算用：比较提交前后的成就集合，只返回本次新达成的成就。 */
export function diffNewAchievements(
  before: AchievementState,
  after: AchievementState,
): AchievementDef[] {
  const beforeSet = new Set(before.unlockedIds);
  return ACHIEVEMENTS_CONFIG.achievements.filter((def) => !beforeSet.has(def.id) && after.unlockedIds.includes(def.id));
}

/** 个人荣誉档案统计（非多人排行）：称号、已点亮、圆满、地狱通关/原始全对地狱、图鉴收集数。 */
export interface HonorProfile {
  title: string;
  honor: number;
  litCount: number;
  perfectCount: number;
  hellClearCount: number;
  hellRawPerfectCount: number;
}

export function buildHonorProfile(save: SaveData): HonorProfile {
  const state = computeAchievementState(save);
  let hellRawPerfectCount = 0;
  for (const entry of save.rawPerfects) {
    const parsed = parseComboKey(entry);
    if (parsed && parsed.difficulty === '地狱' && isDifficultyCleared(save, parsed.nan, '地狱')) {
      hellRawPerfectCount += 1;
    }
  }
  return {
    title: titleForHonor(state.honor),
    honor: state.honor,
    litCount: getLitCount(save),
    perfectCount: countValidPerfects(save),
    hellClearCount: countHellClears(save),
    hellRawPerfectCount,
  };
}

/** 「地狱全完美」原始全对地狱组合计数（供成就与档案共用）。 */
export function countRawPerfectHell(save: SaveData): number {
  let count = 0;
  for (const entry of save.rawPerfects) {
    const parsed = parseComboKey(entry);
    if (parsed && parsed.difficulty === '地狱' && isDifficultyCleared(save, parsed.nan, '地狱')) {
      count += 1;
    }
  }
  return count;
}

/** 全部 81 个组合键（供展示/测试确认覆盖范围）。 */
export function allCombos(difficulty: '基础' | '困难' | '地狱'): string[] {
  const result: string[] = [];
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) result.push(comboKey(nan, difficulty));
  return result;
}
