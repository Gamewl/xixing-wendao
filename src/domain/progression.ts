import {
  DIFFICULTY_ORDER,
  DIFFICULTY_RULES,
  EXP_PER_CLEAR_BASE,
  MAX_SCORE_TENTHS,
  MAX_STARS,
  PASS_STARS,
  PROGRESSION_RULES,
  TOTAL_LEVELS,
} from '../config/gameConfig';
import { isDifficulty, type Difficulty } from '../data/types';
import { isRecord } from '../utils/guards';
import {
  computeAchievementState,
  diffNewAchievements,
  titleForHonor,
} from './achievements';
import {
  comboKey,
  cleanComboList,
  computePerfect,
  computeUnlockedNan,
  isLevelUnlocked,
  starsFromScore,
} from './levelState';
import { getSkillDef, getSkillDefs, isKnownSkillId, slotsForLevel, snapshotSkillLevel } from './skills';
import { checkSkillUnlocked } from './skills';

export type DifficultyRecord = Partial<Record<Difficulty, number>>;

/** 与 docs/04 建议存档结构兼容；bestScores 使用 0–10 的一位小数分值。第二阶段为 schema v2。 */
export interface SaveData {
  schemaVersion: number;
  playerLevel: number;
  exp: number;
  /** 当前已解锁到第几难：1 表示只解锁第 1 难；由 cleared 顺序推导，写入仅作兼容/展示。 */
  unlockedNan: number;
  /** 已达到 3 星通关的难度（failing run 不会写入）。 */
  cleared: Record<string, Difficulty[]>;
  perfect: number[];
  /** 已拥有技能与等级（v2）；初始赠送 guanyin-hint Lv.1。 */
  skills: Record<string, number>;
  /** 已装备技能 id（去重、必须已拥有、不超过当前槽位）。 */
  equippedSkills: string[];
  honor: number;
  inventory: Record<string, number>;
  bestScores: Record<string, DifficultyRecord>;
  /** 无提示通关组合（`难号:难度`）；只记通关局。 */
  noHintClears: string[];
  /** 原始全对组合（答对全部题且未使用护体抵消）。 */
  rawPerfects: string[];
  /** 首次终章卡是否已展示。 */
  finaleSeen: boolean;
  updatedAt: string | null;
}

export interface AttemptGrade {
  correctCount: number;
  totalQuestions: number;
  /** 原始错题数（含被护体抵消的错题）。 */
  wrongCount: number;
  /** 被紧箍咒护体抵消的错题数（不计入扣分）。 */
  shieldedWrongCount: number;
  /** 0–100 的整数（即分值 × 10），避免浮点误差。 */
  scoreTenths: number;
  /** 0–10 分，一位小数。 */
  score: number;
  /** 0–5 星，0.5 星步进；向下取整到半星，不虚高。 */
  stars: number;
  /** 是否达到 3 星（6.0 分）通关线。 */
  passed: boolean;
}

export interface VictoryInput {
  nan: number;
  difficulty: Difficulty;
  /** 原始答对题数（含护体局中的真实答对数）。 */
  correctCount: number;
  totalQuestions: number;
  /** 被紧箍咒护体抵消的答错次数（默认 0）。 */
  shieldedWrongCount?: number;
  /** 本局消耗的手动提示次数（自动排除不计，默认 0）。 */
  hintsUsed?: number;
  /** 开局装备快照（用于金箍棒加成等），默认空。 */
  equippedSkills?: readonly string[];
}

export interface NewAchievementInfo {
  id: string;
  name: string;
  honor: number;
}

export interface VictoryReward {
  score: number;
  stars: number;
  correctCount: number;
  totalQuestions: number;
  shieldedWrongCount: number;
  hintsUsed: number;
  /** 基础灵力（首次点亮 30/45/75；重复通关为 0）。 */
  expGain: number;
  /** 金箍棒怒击加成的灵力（与基础灵力分开展示）。 */
  expBonus: number;
  lingshiGain: number;
  jingwenGain: number;
  firstClear: boolean;
  /** 本局是否首次点亮该难（此前该难尚无任何已达 ≥3★ 的难度）。 */
  levelJustLit: boolean;
  /** 本局是否使该关首次三档圆满。 */
  levelNowPerfect: boolean;
  previousLevel: number;
  newLevel: number;
  leveledUp: boolean;
  unlockedNan: number;
  newAchievements: NewAchievementInfo[];
  newTitle: string | null;
  /** 第 81 难首次点亮：需要在舆图展示一次轻量终章卡。 */
  finalePending: boolean;
}

export interface VictoryOutcome {
  save: SaveData;
  reward: VictoryReward;
}

// ---------------------------------------------------------------------------
// 成长曲线（Lv.1–30 每 100 灵力一级；Lv.31–50 按 docs/08 §6.1 递增）
// ---------------------------------------------------------------------------

const TIER1 = PROGRESSION_RULES.tier1;
const TIER2 = PROGRESSION_RULES.tier2;

/** 达到某等级所需的累计灵力阈值。 */
export function expForLevel(level: number): number {
  if (!Number.isInteger(level) || level <= 1) return 0;
  const capped = Math.min(level, PROGRESSION_RULES.maxLevel);
  if (capped <= TIER1.to) return TIER1.perLevel * (capped - 1);
  const k = capped - TIER2.anchorLevel;
  return TIER2.anchorExp + TIER2.linear * k + (TIER2.quadratic * k * (k + 1)) / 2;
}

/** 取满足 T(L) ≤ exp 的最高等级并封顶（50）。旧版封顶 30 的超额灵力按新曲线立即兑现。 */
export function levelFromExp(exp: number): number {
  const value = Math.max(0, Math.floor(exp));
  let level = 1;
  for (let candidate = 2; candidate <= PROGRESSION_RULES.maxLevel; candidate += 1) {
    if (expForLevel(candidate) <= value) level = candidate;
    else break;
  }
  return level;
}

export { starsFromScore };

/**
 * 单局评分（10 分制）：
 *   每题占 10 / 总题数 分；答错一题从 10 分中按比例扣减，答对不额外加分。
 *   分值 = 10 − 未护体错题数 × (10 / 总题数)，四舍五入到 0.1 分。
 *   全对 = 10.0 分 = 5 星；3 星 = 6.0 分，为通关线。
 * 未装备护体时 shieldedWrongCount=0，与第二轮规则逐项一致；
 * 护体抵消的错题仍记入 wrongCount（原始对错），只是不扣分。
 */
export function gradeAttempt(
  correctCount: number,
  totalQuestions: number,
  shieldedWrongCount = 0,
): AttemptGrade {
  if (!Number.isInteger(totalQuestions) || totalQuestions <= 0) {
    throw new Error(`无效总题数：${totalQuestions}`);
  }
  if (!Number.isInteger(correctCount) || correctCount < 0 || correctCount > totalQuestions) {
    throw new Error(`无效答对题数：${correctCount}/${totalQuestions}`);
  }
  const wrongCount = totalQuestions - correctCount;
  if (!Number.isInteger(shieldedWrongCount) || shieldedWrongCount < 0 || shieldedWrongCount > wrongCount) {
    throw new Error(`无效护体抵消次数：${shieldedWrongCount}/${wrongCount}`);
  }
  const unshielded = wrongCount - shieldedWrongCount;
  const scoreTenths = Math.max(
    0,
    Math.min(MAX_SCORE_TENTHS, MAX_SCORE_TENTHS - Math.round((unshielded * MAX_SCORE_TENTHS) / totalQuestions)),
  );
  const stars = Math.min(MAX_STARS, Math.floor(scoreTenths / 10) / 2);
  return {
    correctCount,
    totalQuestions,
    wrongCount,
    shieldedWrongCount,
    scoreTenths,
    score: scoreTenths / 10,
    stars,
    passed: stars >= PASS_STARS,
  };
}

/**
 * 答题过程中的当前分值：从 10.0 分起，每答错一题立刻按比例扣减（护体抵消的错题不扣）；
 * 未答题不预扣。答完所有题后与 gradeAttempt 的 score 完全一致（当前 3/5/10 题下）。
 */
export function runningScore(
  correctCount: number,
  answeredCount: number,
  totalQuestions: number,
  shieldedSoFar = 0,
): number {
  if (!Number.isInteger(totalQuestions) || totalQuestions <= 0) {
    throw new Error(`无效总题数：${totalQuestions}`);
  }
  if (
    !Number.isInteger(correctCount) ||
    !Number.isInteger(answeredCount) ||
    correctCount < 0 ||
    answeredCount < correctCount ||
    answeredCount > totalQuestions
  ) {
    throw new Error(`无效答题进度：correct=${correctCount}, answered=${answeredCount}, total=${totalQuestions}`);
  }
  const wrongCount = answeredCount - correctCount;
  if (!Number.isInteger(shieldedSoFar) || shieldedSoFar < 0 || shieldedSoFar > wrongCount) {
    throw new Error(`无效护体进度：shielded=${shieldedSoFar}, wrong=${wrongCount}`);
  }
  const unshielded = wrongCount - shieldedSoFar;
  const scoreTenths = Math.max(
    0,
    Math.min(MAX_SCORE_TENTHS, MAX_SCORE_TENTHS - Math.round((unshielded * MAX_SCORE_TENTHS) / totalQuestions)),
  );
  return scoreTenths / 10;
}

export { computeUnlockedNan };
export function getUnlockedNan(save: SaveData): number {
  return computeUnlockedNan(save.cleared);
}

export { isLevelLit, isLevelCleared, isDifficultyCleared, getClearedDifficulties, getLitCount, countHellClears, countValidPerfects, hasLegacyOutOfOrder, shouldShowFinale, comboKey, parseComboKey } from './levelState';
export { isLevelUnlocked };

/** 推荐/继续目标 = 当前顺序前沿；81 难全部通关后停留在第 81 难（重游）。 */
export function getRecommendedNan(save: SaveData): number {
  return computeUnlockedNan(save.cleared);
}

export function createInitialSave(): SaveData {
  return {
    schemaVersion: SAVE_SCHEMA_VERSION_V2,
    playerLevel: 1,
    exp: 0,
    unlockedNan: 1,
    cleared: {},
    perfect: [],
    skills: { 'guanyin-hint': 1 },
    equippedSkills: [],
    honor: 0,
    inventory: { lingshi: 0, jingwen: 0 },
    bestScores: {},
    noHintClears: [],
    rawPerfects: [],
    finaleSeen: false,
    updatedAt: null,
  };
}

function isV2Input(raw: Record<string, unknown>): boolean {
  return typeof raw.schemaVersion === 'number' && raw.schemaVersion >= 2;
}

function cloneSave(save: SaveData): SaveData {
  return {
    ...save,
    cleared: Object.fromEntries(
      Object.entries(save.cleared).map(([nan, difficulties]) => [nan, [...difficulties]]),
    ),
    perfect: [...save.perfect],
    skills: { ...save.skills },
    equippedSkills: [...save.equippedSkills],
    inventory: { ...save.inventory },
    bestScores: Object.fromEntries(
      Object.entries(save.bestScores).map(([nan, scores]) => [nan, { ...scores }]),
    ),
    noHintClears: [...save.noHintClears],
    rawPerfects: [...save.rawPerfects],
  };
}

/**
 * 宽容读取存档（v1/v2 同 key）：坏字段逐项丢弃、派生字段重新计算，绝不让脏存档导致白屏。
 * - v1 → v2 迁移：cleared/bestScores 原样保留；旧 360/510/710 分制（>10）视为旧规则全对通关迁移为 10.0，
 *   cleared 缺 bestScores 补 10.0；rawPerfects 只由 v1 的 10.0 最佳分推导（护体只存在于 v2，v1 满分必为全对）；
 * - 旧 skills 字符串数组匹配已知技能（id 或名称）转为 Lv.1；初始技能 guanyin-hint 补齐；
 * - equippedSkills 去重、必须已拥有、不超过当前槽位（多余只保留前 N 个）；
 * - noHintClears 只接受 v2（v1 无法追溯是否用过提示，不伪造）；
 * - honor 由成就派生，不信任旧 honor；playerLevel 不信任，按 exp 重算；
 * - unlockedNan / perfect 始终派生；旧乱序成绩保留、按前缀参与可进入范围。
 */
export function normalizeSave(raw: unknown): SaveData {
  const base = createInitialSave();
  if (!isRecord(raw)) return base;
  const v2Input = isV2Input(raw);

  const exp =
    typeof raw.exp === 'number' && Number.isFinite(raw.exp) && raw.exp > 0 ? Math.floor(raw.exp) : 0;

  const cleared: Record<string, Difficulty[]> = {};
  if (isRecord(raw.cleared)) {
    for (const [nanKey, rawDifficulties] of Object.entries(raw.cleared)) {
      const nan = Number(nanKey);
      if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS) continue;
      if (!Array.isArray(rawDifficulties)) continue;
      const valid = DIFFICULTY_ORDER.filter((difficulty) =>
        rawDifficulties.some((entry) => isDifficulty(entry) && entry === difficulty),
      );
      if (valid.length > 0) cleared[String(nan)] = valid;
    }
  }

  const bestScores: Record<string, DifficultyRecord> = {};
  if (isRecord(raw.bestScores)) {
    for (const [nanKey, rawScores] of Object.entries(raw.bestScores)) {
      const nan = Number(nanKey);
      if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS || !isRecord(rawScores)) continue;
      const scores: DifficultyRecord = {};
      for (const difficulty of DIFFICULTY_ORDER) {
        const score = rawScores[difficulty];
        if (typeof score === 'number' && Number.isFinite(score) && score >= 0) {
          // 旧版满分为 360/510/710 且只有全对才通关 → 等价 10.0 分 / 5 星。
          const migrated = score > 10 ? 10 : Math.round(score * 10) / 10;
          scores[difficulty] = migrated;
        }
      }
      if (Object.keys(scores).length > 0) bestScores[String(nan)] = scores;
    }
  }
  // 旧规则下 cleared 必然全对（5 星）；若旧档仅有 cleared 没有 bestScores，按 10.0 补全。
  for (const [nanKey, difficulties] of Object.entries(cleared)) {
    const scores = bestScores[nanKey] ?? {};
    for (const difficulty of difficulties) {
      if (scores[difficulty] === undefined) scores[difficulty] = 10;
    }
    bestScores[nanKey] = scores;
  }

  // 组合键清洗需要一个只有 cleared 的临时存档视图。
  const clearedView: SaveData = { ...base, cleared };

  // rawPerfects：v2 直接清洗；v1 由 bestScores == 10.0 推导（护体抵消的满分不会出现在 v1）。
  const rawPerfects = v2Input
    ? cleanComboList(raw.rawPerfects, clearedView)
    : DIFFICULTY_ORDER.flatMap((difficulty) =>
        Object.entries(bestScores)
          .filter(([, scores]) => (scores[difficulty] ?? 0) >= 10)
          .map(([nan]) => comboKey(Number(nan), difficulty)),
      ).sort((a, b) => {
        const [aNan, aDiff] = a.split(':');
        const [bNan, bDiff] = b.split(':');
        const nanDiff = Number(aNan) - Number(bNan);
        if (nanDiff !== 0) return nanDiff;
        return DIFFICULTY_ORDER.indexOf(aDiff as Difficulty) - DIFFICULTY_ORDER.indexOf(bDiff as Difficulty);
      });

  const noHintClears = v2Input ? cleanComboList(raw.noHintClears, clearedView) : [];

  // 技能：v2 为 {id: level}；v1 为字符串数组（匹配已知 id 或名称 → Lv.1）。初始技能始终补齐。
  const skills: Record<string, number> = { 'guanyin-hint': 1 };
  if (v2Input && isRecord(raw.skills)) {
    for (const [id, level] of Object.entries(raw.skills)) {
      if (!isKnownSkillId(id)) continue;
      const def = getSkillDef(id)!;
      const parsed = typeof level === 'number' && Number.isInteger(level) ? level : 0;
      if (parsed >= 1) skills[id] = Math.min(parsed, def.maxLevel);
    }
  } else if (Array.isArray(raw.skills)) {
    for (const entry of raw.skills) {
      if (typeof entry !== 'string') continue;
      const def = getSkillDefs().find((skill) => skill.id === entry || skill.name === entry);
      if (def) skills[def.id] = Math.max(skills[def.id] ?? 0, 1);
    }
  }

  const inventory: Record<string, number> = {};
  if (isRecord(raw.inventory)) {
    for (const [key, value] of Object.entries(raw.inventory)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        inventory[key] = Math.max(0, Math.floor(value));
      }
    }
  }
  inventory.lingshi = inventory.lingshi ?? 0;
  inventory.jingwen = inventory.jingwen ?? 0;

  const playerLevel = levelFromExp(exp);
  const slots = slotsForLevel(playerLevel);
  const save: SaveData = {
    schemaVersion: SAVE_SCHEMA_VERSION_V2,
    playerLevel,
    exp,
    unlockedNan: computeUnlockedNan(cleared),
    cleared,
    perfect: computePerfect(cleared),
    skills,
    equippedSkills: [],
    honor: 0,
    inventory,
    bestScores,
    noHintClears,
    rawPerfects,
    finaleSeen: v2Input ? raw.finaleSeen === true : false,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
  // 装备清洗：必须已拥有、已解锁、去重、不超过槽位。
  // 已拥有但未解锁只可能是脏档/配置变更：保留等级但不装备生效（docs/08 §5.4）。
  if (Array.isArray(raw.equippedSkills)) {
    const seen = new Set<string>();
    for (const entry of raw.equippedSkills) {
      if (typeof entry !== 'string' || !isKnownSkillId(entry)) continue;
      if (!(entry in skills)) continue;
      const def = getSkillDef(entry)!;
      if (!checkSkillUnlocked(save, def).unlocked) continue;
      if (seen.has(entry)) continue;
      if (save.equippedSkills.length >= slots) break;
      seen.add(entry);
      save.equippedSkills.push(entry);
    }
  }
  save.honor = computeAchievementState(save).honor;
  return save;
}

export function getBestScore(save: SaveData, nan: number, difficulty: Difficulty): number | null {
  return save.bestScores[String(nan)]?.[difficulty] ?? null;
}

export function getBestStars(save: SaveData, nan: number, difficulty: Difficulty): number | null {
  const score = getBestScore(save, nan, difficulty);
  return score === null ? null : starsFromScore(score);
}

/** 该关历史最高星评（取已通关难度的最佳分换算），用于舆图节点星标。 */
export function getLevelBestStars(save: SaveData, nan: number): number {
  let best = 0;
  for (const difficulty of DIFFICULTY_ORDER) {
    const score = getBestScore(save, nan, difficulty);
    if (score !== null) best = Math.max(best, starsFromScore(score));
  }
  return best;
}

export function calculateExpReward(difficulty: Difficulty): number {
  return Math.round(EXP_PER_CLEAR_BASE * DIFFICULTY_RULES[difficulty].rewardMul);
}

/** 首次点亮该难度发放的灵石（2/4/8）。 */
export function calculateLingshiReward(difficulty: Difficulty): number {
  return DIFFICULTY_RULES[difficulty].lingshi;
}

/**
 * 达到 3 星（≥6.0 分）后的通关结算：
 * - 校验关卡已按顺序解锁；失败局不会调用本函数；
 * - 只把通过（≥3 星）的难度写入 cleared；
 * - 首次通关该难度：发基础灵力（金箍棒加成另算）、灵石；该关首次三档圆满再发 1 枚经文碎片；
 * - 重复通关只刷新最佳分/星评，并可能补充 noHintClears / rawPerfects 记录（不重复发资源）；
 * - 成就与称号在同一份新状态下派生，与提交前状态对比得出本次新成就/新称号；
 * - 第 81 难首次点亮只置 finalePending，finaleSeen 由舆图实际展示终章卡后再单独写 true。
 */
export function applyVictory(
  save: SaveData,
  input: VictoryInput,
  now: Date = new Date(),
): VictoryOutcome {
  const {
    nan,
    difficulty,
    correctCount,
    totalQuestions,
    shieldedWrongCount = 0,
    hintsUsed = 0,
    equippedSkills = [],
  } = input;
  if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS) {
    throw new Error(`无效难号：${nan}`);
  }
  if (!DIFFICULTY_ORDER.includes(difficulty)) throw new Error(`无效难度：${String(difficulty)}`);
  if (!Number.isInteger(shieldedWrongCount) || shieldedWrongCount < 0) {
    throw new Error(`无效护体抵消次数：${String(shieldedWrongCount)}`);
  }
  if (!Number.isInteger(hintsUsed) || hintsUsed < 0) {
    throw new Error(`无效提示次数：${String(hintsUsed)}`);
  }

  const grade = gradeAttempt(correctCount, totalQuestions, shieldedWrongCount);
  if (!grade.passed) throw new Error('未达到三星通关线，不能按通关结算');

  const before = normalizeSave(save);
  if (!isLevelUnlocked(before, nan)) {
    throw new Error(`第 ${nan} 难尚未解锁，不能结算通关`);
  }
  const beforeAchievements = computeAchievementState(before);
  const beforeTitle = titleForHonor(beforeAchievements.honor);

  const key = String(nan);
  const existing = before.cleared[key] ?? [];
  const firstClear = !existing.includes(difficulty);
  const levelJustLit = existing.length === 0;

  const next = cloneSave(before);
  if (firstClear) {
    next.cleared[key] = DIFFICULTY_ORDER.filter(
      (entry) => existing.includes(entry) || entry === difficulty,
    );
  }
  const levelNowPerfect =
    firstClear && next.cleared[key]!.length === DIFFICULTY_ORDER.length && existing.length < DIFFICULTY_ORDER.length;

  // 灵力：基础 30/45/75；金箍棒怒击只给「首次点亮难度」的灵力加成（每级 +10%，向下取整）。
  const expGain = firstClear ? calculateExpReward(difficulty) : 0;
  const staffLevel = firstClear ? snapshotSkillLevel(next, equippedSkills, 'staff-strike') : 0;
  const expBonus = staffLevel > 0 ? Math.floor(expGain * 0.1 * staffLevel) : 0;
  next.exp += expGain + expBonus;

  // 资源：首次通关灵石 2/4/8；该关首次三档圆满 +1 经文碎片。失败局不会走到这里。
  const lingshiGain = firstClear ? calculateLingshiReward(difficulty) : 0;
  const jingwenGain = levelNowPerfect ? 1 : 0;
  next.inventory.lingshi = (next.inventory.lingshi ?? 0) + lingshiGain;
  next.inventory.jingwen = (next.inventory.jingwen ?? 0) + jingwenGain;

  next.bestScores[key] = {
    ...(next.bestScores[key] ?? {}),
    [difficulty]: Math.max(next.bestScores[key]?.[difficulty] ?? 0, grade.score),
  };
  next.perfect = computePerfect(next.cleared);
  next.playerLevel = levelFromExp(next.exp);

  // 无提示通关 / 原始全对记录（只记通关局；去重；失败不写档自然不产生）。
  if (hintsUsed === 0) {
    const combo = comboKey(nan, difficulty);
    if (!next.noHintClears.includes(combo)) {
      next.noHintClears = cleanComboList([...next.noHintClears, combo], next);
    }
  }
  if (correctCount === totalQuestions && shieldedWrongCount === 0) {
    const combo = comboKey(nan, difficulty);
    if (!next.rawPerfects.includes(combo)) {
      next.rawPerfects = cleanComboList([...next.rawPerfects, combo], next);
    }
  }

  next.unlockedNan = computeUnlockedNan(next.cleared);
  const afterAchievements = computeAchievementState(next);
  next.honor = afterAchievements.honor;
  next.updatedAt = now.toISOString();

  const newAchievements = diffNewAchievements(beforeAchievements, afterAchievements).map((def) => ({
    id: def.id,
    name: def.name,
    honor: def.honor,
  }));
  const afterTitle = titleForHonor(afterAchievements.honor);

  return {
    save: next,
    reward: {
      score: grade.score,
      stars: grade.stars,
      correctCount,
      totalQuestions,
      shieldedWrongCount,
      hintsUsed,
      expGain,
      expBonus,
      lingshiGain,
      jingwenGain,
      firstClear,
      levelJustLit,
      levelNowPerfect,
      previousLevel: before.playerLevel,
      newLevel: next.playerLevel,
      leveledUp: next.playerLevel > before.playerLevel,
      unlockedNan: next.unlockedNan,
      newAchievements,
      newTitle: afterTitle !== beforeTitle ? afterTitle : null,
      finalePending: nan === TOTAL_LEVELS && levelJustLit,
    },
  };
}

/** 舆图实际展示终章卡后调用：单独写 finaleSeen=true，与进度写档分离。 */
export function markFinaleSeen(save: SaveData, now: Date = new Date()): SaveData {
  if (save.finaleSeen) return save;
  return { ...save, finaleSeen: true, updatedAt: now.toISOString() };
}
/** v2 域（问答模式历史）的存档版本；v3 由 domain/rpg/progress.ts 负责。 */
const SAVE_SCHEMA_VERSION_V2 = 2;
