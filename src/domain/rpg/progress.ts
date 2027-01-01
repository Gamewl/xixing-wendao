import {
  COMBAT_RULES,
  DIFFICULTY_ORDER,
  ENEMIES_CONFIG,
  TOTAL_LEVELS,
  TREASURE_DROP_RULES_CONFIG,
  TREASURES_CONFIG,
} from '../../config/gameConfig';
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
import {
  defaultLegacyLoadout,
  grantTreasureToState,
  legacyOwnedTreasureIds,
  normalizeOwnedTreasures,
  normalizeTreasureLoadout,
  validateDropCandidate,
} from './treasureDrop';
import { starsForRarity, treasureSourceLine } from './treasureMeta';
import type { TreasureDef, TreasureRarity } from '../../config/gameConfig';

/**
 * 存档 v4（横屏回合制 RPG + 西游法宝录）：
 * - 同 key `xixing_wendao_save_v1`、`schemaVersion: 4`，全部 v3 字段 + `treasures { owned, loadout[3] }`；
 * - 新档 owned=[]、loadout 全空、不预送；
 * - 读取链 v1 → v2 → v3 → v4：
 *   - v1/v2 经 v2 规范化折算为 5★ 评价；
 *   - v3 原进度链保留，并迁移旧 9 件（目录中存在且 approved）+ 默认 loadout 按目录顺序取前 3 件；
 *   - v4 宽读清洗：缺/坏 treasures 视为 owned=[]/空槽；未知/未批准/重复 id 清洗；稳定目录顺序；
 * - 读档不写档，首次写入才落 v4；失败零写入；宽读严写；
 * - 荣誉/称号/成就/排行只由进度派生，宝物不参与（toAchievementView 输出 v2 视图）。
 *
 * 兼容：`SaveDataV3` / `createInitialSaveV3` / `normalizeSaveV3` / `*V3` 辅助全部保留为 V4 委托别名，
 * 旧场景/旧测试无需改 import 即可在 V4 存档上工作；新代码请使用 V4 名称。
 */

export type EvalRecord = Partial<Record<Difficulty, number>>;

/** 宝物栏 3 槽（队伍级）；空槽为 null。 */
export type TreasureLoadout = [string | null, string | null, string | null];

export interface SaveTreasures {
  /** 已拥有宝物 id（目录稳定顺序，去重、仅 approved）。 */
  owned: string[];
  /** 已携带宝物 id（固定 3 槽；仅 owned + approved 保留在原槽位，非法/未拥有槽置 null、不足补 null；不压缩）。 */
  loadout: TreasureLoadout;
}

export interface SaveDataV4 {
  schemaVersion: 4;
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
  treasures: SaveTreasures;
  updatedAt: string | null;
}

/** 兼容别名：V3 名称现在指向 V4 存档结构（src 全面改用 V4）。 */
export type SaveDataV3 = SaveDataV4;

const TREASURE_CATALOG: readonly TreasureDef[] = TREASURES_CONFIG.treasures;

/** 空宝物状态（每次返回新对象，避免共享可变引用）。 */
export function emptyTreasuresV4(): SaveTreasures {
  return { owned: [], loadout: [null, null, null] };
}

export function createInitialSaveV4(): SaveDataV4 {
  return {
    schemaVersion: 4,
    exp: 0,
    playerLevel: 1,
    unlockedNan: 1,
    cleared: {},
    perfect: [],
    honor: 0,
    inventory: { lingshi: 0, jingwen: 0 },
    bestEval: {},
    finaleSeen: false,
    treasures: emptyTreasuresV4(),
    updatedAt: null,
  };
}

/** v4 存档 → 供成就模块使用的 v2 视图（宝物不参与成就/荣誉/称号/排行）。 */
export function toAchievementView(save: SaveDataV4): SaveDataV2 {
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

/** 进度字段清洗（v3/v4 共用；不含宝物）。 */
function cleanProgress(raw: Record<string, unknown>): Omit<SaveDataV4, 'schemaVersion' | 'treasures'> {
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
  const rawInventory = isRecord(raw.inventory) ? raw.inventory : {};
  const inventory = {
    lingshi:
      typeof rawInventory.lingshi === 'number' && Number.isFinite(rawInventory.lingshi)
        ? Math.max(0, Math.floor(rawInventory.lingshi))
        : 0,
    jingwen:
      typeof rawInventory.jingwen === 'number' && Number.isFinite(rawInventory.jingwen)
        ? Math.max(0, Math.floor(rawInventory.jingwen))
        : 0,
  };

  return {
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
}

/** v4 宝物宽读清洗：缺/坏 treasures → owned=[]、空槽；未知/未批准/重复/超槽由领域清洗。 */
function cleanTreasuresV4(raw: unknown): SaveTreasures {
  if (!isRecord(raw)) return emptyTreasuresV4();
  const owned = normalizeOwnedTreasures(raw.owned, TREASURE_CATALOG);
  const loadout = normalizeTreasureLoadout(raw.loadout, owned, TREASURE_CATALOG);
  return { owned, loadout };
}

/** v4 存档清洗：进度 + 宝物；派生字段重算，荣誉只由进度派生。 */
function cleanV4(raw: unknown): SaveDataV4 {
  if (!isRecord(raw)) return createInitialSaveV4();
  const progress = cleanProgress(raw);
  const save: SaveDataV4 = {
    schemaVersion: 4,
    ...progress,
    treasures: cleanTreasuresV4(raw.treasures),
  };
  save.honor = computeAchievementState(toAchievementView(save)).honor;
  return save;
}

/** v1/v2 → v2 规范化 → 折算为 v4 进度（旧 10 分制 → 1–5★）。 */
function migrateFromV2(raw: Record<string, unknown>): Omit<SaveDataV4, 'schemaVersion' | 'treasures'> {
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
  return {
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
}

/** 旧档（schema ≤ 3）→ v4：原进度链完整保留 + 旧 9 件 owned + 默认 loadout（目录顺序前 3 件有效）。 */
function migrateLegacyToV4(raw: Record<string, unknown>): SaveDataV4 {
  const progress =
    typeof raw.schemaVersion === 'number' && raw.schemaVersion >= 3
      ? cleanProgress(raw)
      : migrateFromV2(raw);
  const legacyOwned = legacyOwnedTreasureIds(TREASURE_CATALOG);
  const owned = normalizeOwnedTreasures(legacyOwned, TREASURE_CATALOG);
  const loadout = defaultLegacyLoadout(owned, TREASURE_CATALOG);
  const save: SaveDataV4 = {
    schemaVersion: 4,
    ...progress,
    treasures: { owned, loadout },
  };
  save.honor = computeAchievementState(toAchievementView(save)).honor;
  return save;
}

/**
 * 读取链 v1 → v2 → v3 → v4：宽容清洗、旧分折算、旧进度不丢；
 * v4 缺/坏 treasures 宽读为空宝物；v3 及更早迁移旧 9 件 + 默认 loadout；读档不写档。
 */
export function normalizeSaveV4(raw: unknown): SaveDataV4 {
  if (!isRecord(raw)) return createInitialSaveV4();
  if (typeof raw.schemaVersion === 'number' && raw.schemaVersion >= 4) return cleanV4(raw);
  return migrateLegacyToV4(raw);
}

export interface CombatVictoryInput {
  nan: number;
  difficulty: Difficulty;
  stars: number;
  now?: Date;
  /**
   * 本场战斗经 rollTreasureDrop 抽到的宝物 id（无掉落传 null/省略）。
   * 结算时再用 validateDropCandidate 校验一次：非法/已拥有/不满足锚点或难度权重 → 忽略不写。
   */
  droppedTreasureId?: string | null;
}

/** 结算卡展示所需的最小掉落详情（DebugTreasureDrop 兼容必需字段；sourceLine 已按难号/来敌生成）。 */
export interface TreasureDropReward {
  id: string;
  name: string;
  rarity: TreasureRarity;
  stars: number;
  autoCarried: boolean;
  slotIndex: number | null;
  ownedCount: number;
  firstClear: boolean;
  sourceLine: string;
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
  /** 本场获得的新宝物详情；无掉落/非法掉落为 null。 */
  treasureDrop: TreasureDropReward | null;
}

export interface CombatVictoryOutcome {
  save: SaveDataV4;
  reward: CombatVictoryReward;
}

/**
 * 写入前首通判定（供 CombatScene 在胜利时决定首通保底/掉落；与本函数内部 firstClear 口径一致）。
 * 只读 save，不修改。失败/逃跑不调用 applyCombatVictory，也不应调用掉落。
 */
export function isFirstClear(save: SaveDataV4, nan: number, difficulty: Difficulty): boolean {
  return !(save.cleared[String(nan)] ?? []).includes(difficulty);
}

/**
 * 战斗胜利结算（失败局/逃跑不调用）：
 * - 写入前按旧存档算 firstClear；写 cleared/bestEval/exp/资源；终章标记待舆图展示后写；
 * - 传入合法 droppedTreasureId（经 validateDropCandidate 再校验）时，同一次返回的新存档加入 owned
 *   并按空槽自动携带（满 3 槽不替换）；非法 id 忽略（不写、reward.treasureDrop=null）；
 * - 宝物不影响 firstClear、星级、经验、成就/荣誉/称号。
 */
export function applyCombatVictory(
  save: SaveDataV4,
  input: CombatVictoryInput,
  now: Date = new Date(),
): CombatVictoryOutcome {
  const { nan, difficulty, stars } = input;
  if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS) throw new Error(`无效难号：${nan}`);
  if (!DIFFICULTY_ORDER.includes(difficulty)) throw new Error(`无效难度：${String(difficulty)}`);
  const starValue = Math.max(1, Math.min(5, Math.round(stars)));

  const next = cleanV4(save);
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

  // 宝物掉落：再校验一次（droppable、未拥有、锚点/难度权重合法）；非法 id 静默忽略。
  let treasureDrop: TreasureDropReward | null = null;
  const droppedId = typeof input.droppedTreasureId === 'string' ? input.droppedTreasureId : '';
  if (droppedId.length > 0) {
    const def = TREASURE_CATALOG.find((treasure) => treasure.id === droppedId);
    if (
      def &&
      validateDropCandidate(def, nan, difficulty, next.treasures.owned, TREASURE_DROP_RULES_CONFIG, TREASURE_CATALOG)
    ) {
      const granted = grantTreasureToState(next.treasures.owned, next.treasures.loadout, def.id, TREASURE_CATALOG);
      next.treasures = { owned: granted.owned, loadout: granted.loadout };
      const foe = ENEMIES_CONFIG.levels[String(nan)]?.foe ?? '';
      treasureDrop = {
        id: def.id,
        name: def.name,
        rarity: def.rarity,
        stars: starsForRarity(def.rarity),
        autoCarried: granted.autoCarried,
        slotIndex: granted.slotIndex,
        ownedCount: granted.owned.length,
        firstClear,
        // 关卡名由场景用 treasureSourceLine(def, this.levelName, foe) 补全；此处至少给出难号与来敌。
        sourceLine: treasureSourceLine(def, '', foe, nan),
      };
    }
  }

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
      treasureDrop,
    },
  };
}

/** 舆图实际展示终章卡后写入。 */
export function markFinaleSeenV4(save: SaveDataV4, now: Date = new Date()): SaveDataV4 {
  if (save.finaleSeen) return save;
  return { ...save, finaleSeen: true, updatedAt: now.toISOString() };
}

/** 是否应展示首次终章卡。 */
export function shouldShowFinaleV4(save: SaveDataV4): boolean {
  return computeUnlockedNan(save.cleared) >= TOTAL_LEVELS && save.finaleSeen !== true;
}

/** 界面有效点亮（顺序前缀内且已通关）。 */
export function isLevelClearedV4(save: SaveDataV4, nan: number): boolean {
  return nan >= 1 && nan <= TOTAL_LEVELS && nan <= save.unlockedNan && (save.cleared[String(nan)] ?? []).length > 0;
}

export function getLitCountV4(save: SaveDataV4): number {
  let count = 0;
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if (isLevelClearedV4(save, nan)) count += 1;
  }
  return count;
}

/** 继续/推荐目标 = 顺序前沿（81 全通后停留 81 重游）。 */
export function getRecommendedNanV4(save: SaveDataV4): number {
  return save.unlockedNan;
}

/** 该难已通关难度列表。 */
export function getClearedDifficultiesV4(save: SaveDataV4, nan: number): Difficulty[] {
  return [...(save.cleared[String(nan)] ?? [])];
}

/** 当前称号（荣誉阈值派生；宝物不参与）。 */
export function getTitleV4(save: SaveDataV4): string {
  return titleForHonor(save.honor);
}

// ---------------------------------------------------------------------------
// 兼容别名（V3 名称 → V4；旧场景/旧测试/旧夹具可继续使用，新代码请用 V4 名）
// ---------------------------------------------------------------------------

export const createInitialSaveV3: typeof createInitialSaveV4 = createInitialSaveV4;
export const normalizeSaveV3: typeof normalizeSaveV4 = normalizeSaveV4;
export const markFinaleSeenV3: typeof markFinaleSeenV4 = markFinaleSeenV4;
export const shouldShowFinaleV3: typeof shouldShowFinaleV4 = shouldShowFinaleV4;
export const isLevelClearedV3: typeof isLevelClearedV4 = isLevelClearedV4;
export const getLitCountV3: typeof getLitCountV4 = getLitCountV4;
export const getRecommendedNanV3: typeof getRecommendedNanV4 = getRecommendedNanV4;
export const getClearedDifficultiesV3: typeof getClearedDifficultiesV4 = getClearedDifficultiesV4;
export const getTitleV3: typeof getTitleV4 = getTitleV4;
