import { DIFFICULTY_ORDER, TOTAL_LEVELS } from '../../config/gameConfig';
import { COMBAT_RULES } from '../../config/gameConfig';
import type { Difficulty } from '../../data/types';
import { isRecord } from '../../utils/guards';
import {
  computeAchievementState,
  diffNewAchievements,
  titleForHonor,
} from '../achievements';
import { computePerfect, computeUnlockedNan, isLevelUnlocked } from '../levelState';
import {
  levelFromExp,
  normalizeSave as normalizeV2,
  type SaveData as SaveDataV2,
} from '../progression';

/**
 * 存档 v3（横屏回合制 RPG）：
 * - 同 key `xixing_wendao_save_v1`、`schemaVersion: 3`；
 * - 读取链 v1 → v2 → v3：cleared/乱序进度保留补齐，旧 10 分制折算为战斗评价（星数 = 分/2，封顶 5）；
 * - 失败零写入；宽读严写；荣誉/称号仍由进度派生（无提示记录 = 全部通关组合；原始全对 = 5★ 评价组合）。
 */

export type EvalRecord = Partial<Record<Difficulty, number>>;

export interface SaveDataV3 {
  schemaVersion: 3;
  exp: number;
  playerLevel: number;
  unlockedNan: number;
  cleared: Record<string, Difficulty[]>;
  perfect: number[];
  honor: number;
  inventory: { lingshi: number; jingwen: number };
  /** 每难每难度历史最高战斗评价（1–5 星） */
  bestEval: Record<string, EvalRecord>;
  finaleSeen: boolean;
  updatedAt: string | null;
}

export function createInitialSaveV3(): SaveDataV3 {
  return {
    schemaVersion: 3,
    exp: 0,
    playerLevel: 1,
    unlockedNan: 1,
    cleared: {},
    perfect: [],
    honor: 0,
    inventory: { lingshi: 0, jingwen: 0 },
    bestEval: {},
    finaleSeen: false,
    updatedAt: null,
  };
}

/** v3 存档 → 供成就模块使用的 v2 视图（无提示 = 全部通关组合；原始全对 = 5★ 组合）。 */
export function toAchievementView(save: SaveDataV3): SaveDataV2 {
  const noHintClears: string[] = [];
  const rawPerfects: string[] = [];
  const bestScores: SaveDataV2['bestScores'] = {};
  for (const [nanKey, difficulties] of Object.entries(save.cleared)) {
    bestScores[nanKey] = {};
    for (const difficulty of difficulties) {
      noHintClears.push(`${nanKey}:${difficulty}`);
      const stars = save.bestEval[nanKey]?.[difficulty] ?? 3;
      bestScores[nanKey]![difficulty] = stars * 2; // 星级 → 0–10 分视图（成就只关心 ≥ 10 是否满分）
      if (stars >= 5) rawPerfects.push(`${nanKey}:${difficulty}`);
    }
  }
  return {
    schemaVersion: 2,
    playerLevel: save.playerLevel,
    exp: save.exp,
    unlockedNan: save.unlockedNan,
    cleared: save.cleared,
    perfect: save.perfect,
    skills: { 'guanyin-hint': 1 },
    equippedSkills: [],
    honor: save.honor,
    inventory: { lingshi: save.inventory.lingshi, jingwen: save.inventory.jingwen },
    bestScores,
    noHintClears,
    rawPerfects,
    finaleSeen: save.finaleSeen,
    updatedAt: save.updatedAt,
  };
}

function cleanV3(raw: unknown): SaveDataV3 {
  if (!isRecord(raw)) return createInitialSaveV3();
  const base = createInitialSaveV3();
  const exp =
    typeof raw.exp === 'number' && Number.isFinite(raw.exp) && raw.exp > 0 ? Math.floor(raw.exp) : 0;

  const cleared: Record<string, Difficulty[]> = {};
  if (isRecord(raw.cleared)) {
    for (const [nanKey, rawDifficulties] of Object.entries(raw.cleared)) {
      const nan = Number(nanKey);
      if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS || !Array.isArray(rawDifficulties)) continue;
      const valid = DIFFICULTY_ORDER.filter((d) => rawDifficulties.includes(d));
      if (valid.length > 0) cleared[String(nan)] = valid;
    }
  }
  const bestEval: Record<string, EvalRecord> = {};
  if (isRecord(raw.bestEval)) {
    for (const [nanKey, rawScores] of Object.entries(raw.bestEval)) {
      const nan = Number(nanKey);
      if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS || !isRecord(rawScores)) continue;
      const scores: EvalRecord = {};
      for (const difficulty of DIFFICULTY_ORDER) {
        const stars = rawScores[difficulty];
        if (typeof stars === 'number' && Number.isFinite(stars)) {
          scores[difficulty] = Math.max(1, Math.min(5, Math.round(stars)));
        }
      }
      if (Object.keys(scores).length > 0) bestEval[String(nan)] = scores;
    }
  }
  const inventory = {
    lingshi: typeof raw.inventory === 'object' && raw.inventory !== null && typeof (raw.inventory as Record<string, unknown>).lingshi === 'number'
      ? Math.max(0, Math.floor((raw.inventory as Record<string, unknown>).lingshi as number))
      : 0,
    jingwen: typeof raw.inventory === 'object' && raw.inventory !== null && typeof (raw.inventory as Record<string, unknown>).jingwen === 'number'
      ? Math.max(0, Math.floor((raw.inventory as Record<string, unknown>).jingwen as number))
      : 0,
  };

  const save: SaveDataV3 = {
    schemaVersion: 3,
    exp,
    playerLevel: levelFromExp(exp),
    unlockedNan: computeUnlockedNan(cleared),
    cleared,
    perfect: computePerfect(cleared),
    honor: 0,
    inventory,
    bestEval,
    finaleSeen: raw.finaleSeen === true,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
  save.honor = computeAchievementState(toAchievementView(save)).honor;
  void base;
  return save;
}

/** 读取链 v1 → v2 → v3：宽容清洗、旧分折算、合法进度不丢。 */
export function normalizeSaveV3(raw: unknown): SaveDataV3 {
  if (!isRecord(raw)) return createInitialSaveV3();
  if (typeof raw.schemaVersion === 'number' && raw.schemaVersion >= 3) return cleanV3(raw);
  // v1/v2 → v2 规范化 → 折算为 v3
  const v2 = normalizeV2(raw);
  const bestEval: Record<string, EvalRecord> = {};
  for (const [nanKey, scores] of Object.entries(v2.bestScores)) {
    const evalScores: EvalRecord = {};
    for (const difficulty of DIFFICULTY_ORDER) {
      const score = scores[difficulty];
      if (typeof score === 'number' && Number.isFinite(score)) {
        evalScores[difficulty] = Math.max(1, Math.min(5, Math.round(score / 2)));
      }
    }
    if (Object.keys(evalScores).length > 0) bestEval[nanKey] = evalScores;
  }
  const save: SaveDataV3 = {
    schemaVersion: 3,
    exp: v2.exp,
    playerLevel: levelFromExp(v2.exp),
    unlockedNan: computeUnlockedNan(v2.cleared),
    cleared: v2.cleared,
    perfect: computePerfect(v2.cleared),
    honor: 0,
    inventory: { lingshi: v2.inventory.lingshi ?? 0, jingwen: v2.inventory.jingwen ?? 0 },
    bestEval,
    finaleSeen: v2.finaleSeen,
    updatedAt: v2.updatedAt,
  };
  save.honor = computeAchievementState(toAchievementView(save)).honor;
  return save;
}

export interface CombatVictoryInput {
  nan: number;
  difficulty: Difficulty;
  stars: number;
  now?: Date;
}

export interface CombatVictoryReward {
  stars: number;
  expGain: number;
  lingshiGain: number;
  jingwenGain: number;
  firstClear: boolean;
  levelJustLit: boolean;
  levelNowPerfect: boolean;
  previousLevel: number;
  newLevel: number;
  leveledUp: boolean;
  unlockedNan: number;
  newAchievements: { id: string; name: string; honor: number }[];
  newTitle: string | null;
  finalePending: boolean;
}

export interface CombatVictoryOutcome {
  save: SaveDataV3;
  reward: CombatVictoryReward;
}

/** 战斗胜利结算（失败局不调用）：写 cleared/bestEval/exp/资源，终章标记待舆图展示后写。 */
export function applyCombatVictory(
  save: SaveDataV3,
  input: CombatVictoryInput,
  now: Date = new Date(),
): CombatVictoryOutcome {
  const { nan, difficulty, stars } = input;
  if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS) throw new Error(`无效难号：${nan}`);
  if (!DIFFICULTY_ORDER.includes(difficulty)) throw new Error(`无效难度：${String(difficulty)}`);
  const starValue = Math.max(1, Math.min(5, Math.round(stars)));

  const next = cleanV3(save);
  if (!isLevelUnlocked(toAchievementView(next), nan)) {
    throw new Error(`第 ${nan} 难尚未解锁，不能结算胜利`);
  }
  const before = computeAchievementState(toAchievementView(next));
  const beforeTitle = titleForHonor(before.honor);

  const key = String(nan);
  const existing = next.cleared[key] ?? [];
  const firstClear = !existing.includes(difficulty);
  const levelJustLit = existing.length === 0;
  if (firstClear) {
    next.cleared[key] = DIFFICULTY_ORDER.filter((d) => existing.includes(d) || d === difficulty);
  }
  const levelNowPerfect =
    firstClear && next.cleared[key]!.length === DIFFICULTY_ORDER.length && existing.length < DIFFICULTY_ORDER.length;

  const difficultyMult = COMBAT_RULES.difficultyMultipliers[difficulty];
  const expGain = Math.ceil(COMBAT_RULES.expReward.base * difficultyMult) + (firstClear ? COMBAT_RULES.expReward.firstClearBonus : 0);
  const lingshiGain = starValue * COMBAT_RULES.loot.lingshiPerStar;
  const jingwenGain = levelNowPerfect ? COMBAT_RULES.loot.jingwenPerPerfect : 0;

  next.exp += expGain;
  next.playerLevel = levelFromExp(next.exp);
  next.inventory.lingshi += lingshiGain;
  next.inventory.jingwen += jingwenGain;
  next.bestEval[key] = { ...(next.bestEval[key] ?? {}), [difficulty]: Math.max(next.bestEval[key]?.[difficulty] ?? 0, starValue) };
  next.perfect = computePerfect(next.cleared);
  next.unlockedNan = computeUnlockedNan(next.cleared);
  const after = computeAchievementState(toAchievementView(next));
  next.honor = after.honor;
  next.updatedAt = now.toISOString();

  const newAchievements = diffNewAchievements(before, after).map((def) => ({
    id: def.id,
    name: def.name,
    honor: def.honor,
  }));
  const afterTitle = titleForHonor(after.honor);

  return {
    save: next,
    reward: {
      stars: starValue,
      expGain,
      lingshiGain,
      jingwenGain,
      firstClear,
      levelJustLit,
      levelNowPerfect,
      previousLevel: save.playerLevel,
      newLevel: next.playerLevel,
      leveledUp: next.playerLevel > save.playerLevel,
      unlockedNan: next.unlockedNan,
      newAchievements,
      newTitle: afterTitle !== beforeTitle ? afterTitle : null,
      finalePending: nan === TOTAL_LEVELS && levelJustLit,
    },
  };
}

/** 舆图实际展示终章卡后写入。 */
export function markFinaleSeenV3(save: SaveDataV3, now: Date = new Date()): SaveDataV3 {
  if (save.finaleSeen) return save;
  return { ...save, finaleSeen: true, updatedAt: now.toISOString() };
}

/** 是否应展示首次终章卡。 */
export function shouldShowFinaleV3(save: SaveDataV3): boolean {
  return computeUnlockedNan(save.cleared) >= TOTAL_LEVELS && save.finaleSeen !== true;
}

/** v3 界面有效点亮（顺序前缀内且已通关）。 */
export function isLevelClearedV3(save: SaveDataV3, nan: number): boolean {
  return nan >= 1 && nan <= TOTAL_LEVELS && nan <= save.unlockedNan && (save.cleared[String(nan)] ?? []).length > 0;
}

export function getLitCountV3(save: SaveDataV3): number {
  let count = 0;
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if (isLevelClearedV3(save, nan)) count += 1;
  }
  return count;
}

/** 继续/推荐目标 = 顺序前沿（81 全通后停留 81 重游）。 */
export function getRecommendedNanV3(save: SaveDataV3): number {
  return save.unlockedNan;
}

/** 该难已通关难度列表。 */
export function getClearedDifficultiesV3(save: SaveDataV3, nan: number): Difficulty[] {
  return [...(save.cleared[String(nan)] ?? [])];
}

/** v3 当前称号（荣誉阈值派生）。 */
export function getTitleV3(save: SaveDataV3): string {
  return titleForHonor(save.honor);
}
