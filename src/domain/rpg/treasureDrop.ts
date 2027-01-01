import { TREASURE_DROP_RULES_CONFIG, TREASURES_CONFIG } from '../../config/gameConfig';
import type {
  TreasureDef,
  TreasureDropRules,
  TreasureRarity,
  TreasureStats,
} from '../../config/gameConfig';
import type { Difficulty } from '../../data/types';
import {
  TREASURE_LOADOUT_SLOTS,
  TREASURE_RARITY_ORDER,
  TREASURE_STAT_CAP,
  TREASURE_STAT_ITEM_CAP,
} from './treasureMeta';

/**
 * 宝物掉落领域（issue #3 / V2.4）——纯函数，不碰 Phaser / 存档 / 全局随机源。
 *
 * 掉落时序（冻结，无隐藏倍率）：
 *   1. 候选池 = 目录中 approved && drop.enabled && !legacy && 未拥有
 *      && nan ∈ drop.levels && drop.enemyIds 非空 && rarityWeights[difficulty][rarity] > 0
 *      && drop.weight > 0；顺序沿用目录顺序。
 *   2. 池空 → 直接返回 null（reason='no-candidates'；不掷概率、不跨界补发）。
 *   3. 首通且 firstClearGuarantee → 必掉；否则先掷 dropChance[difficulty]，未中 → null（chance-miss）。
 *   4. 在仍有候选的稀有度之间按 rarityWeights 归一化抽档。
 *   5. 在该档候选之间按 drop.weight 归一化抽件。
 * 每场最多 1 件（由返回单件对象天然保证；maxDropsPerVictory 由配置校验锁定为 1）。
 *
 * RNG 调用顺序（便于固定随机序列测试）：
 *   非保底时先消耗 1 次概率判定（< chance 才继续）；随后消耗 1 次稀有度档位；再消耗 1 次同档权重。
 *   首通保底时跳过概率判定，直接抽档位与同档权重。
 */

export interface TreasureDropInput {
  nan: number;
  difficulty: Difficulty;
  firstClear: boolean;
  owned: readonly string[];
  rules?: TreasureDropRules;
  catalog?: readonly TreasureDef[];
  rng?: () => number;
}

export interface TreasureDropOutcome {
  treasure: TreasureDef | null;
  rarity: TreasureRarity | null;
  /** 过滤后（未拥有、锚点/难度合法）的候选件数；无候选为 0。 */
  poolSize: number;
  reason: 'dropped' | 'chance-miss' | 'no-candidates';
}

/**
 * 旧档迁移的「旧 9 件」清单（冻结顺序，仅作集合使用）。
 * `legacyOwnedTreasureIds` 按目录顺序输出，与服务端 / save-v4 的稳定顺序一致。
 */
export const LEGACY_OWNED_TREASURE_IDS: readonly string[] = [
  'jingang-zhuo',
  'bajiao-shan',
  'zijin-honghulu',
  'yangzhi-yujingping',
  'huangjin-sheng',
  'zhaoyao-jing',
  'zijin-ling',
  'renzhong-dai',
  'jinnao',
] as const;

function resolveCatalog(catalog?: readonly TreasureDef[]): readonly TreasureDef[] {
  return Array.isArray(catalog) ? catalog : TREASURES_CONFIG.treasures;
}

function resolveRules(rules?: TreasureDropRules): TreasureDropRules {
  return rules && typeof rules === 'object' ? rules : TREASURE_DROP_RULES_CONFIG;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function positiveNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function clampStat(value: unknown, cap: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return round6(Math.min(value, cap));
}

/** audit === 'approved' 的目录条目才生效（candidate 仅可展示，不参与掉落/携带/属性）。 */
export function isApprovedTreasure(t: TreasureDef): boolean {
  return !!t && typeof t === 'object' && t.source?.audit === 'approved';
}

/** approved && drop.enabled && !legacy：可进入掉落池。 */
export function isDroppableTreasure(t: TreasureDef): boolean {
  return isApprovedTreasure(t) && t.drop?.enabled === true && t.legacy !== true;
}

/** 图鉴收集进度分母口径：与 isDroppableTreasure 相同（legacy 不计数）。 */
export function isCollectibleTreasure(t: TreasureDef): boolean {
  return isDroppableTreasure(t);
}

function hasValidAnchors(t: TreasureDef): boolean {
  const drop = t?.drop;
  if (!drop || typeof drop !== 'object') return false;
  if (!Array.isArray(drop.levels) || !Array.isArray(drop.enemyIds)) return false;
  if (drop.enemyIds.length === 0) return false;
  return positiveNumber(drop.weight) > 0;
}

/**
 * 掉落资格：可掉落（approved/enabled/非 legacy）+ nan 在锚点白名单内 + enemyIds 非空
 * + 当前难度该稀有度权重 > 0 + drop.weight > 0。不看 owned（是否已拥有由候选池过滤）。
 * 运行期无 enemies 配置，`foe ∈ enemyIds` 由配置校验与目录保证。
 */
export function isTreasureEligibleAt(
  t: TreasureDef,
  nan: number,
  difficulty: Difficulty,
  rules?: TreasureDropRules,
): boolean {
  if (!isDroppableTreasure(t)) return false;
  if (!hasValidAnchors(t)) return false;
  if (!t.drop.levels.includes(nan)) return false;
  const row = resolveRules(rules)?.rarityWeights?.[difficulty];
  const weight = row?.[t.rarity];
  return typeof weight === 'number' && Number.isFinite(weight) && weight > 0;
}

/**
 * 当前战局的候选池（未拥有 + 锚点/难度合法），沿用目录顺序；重复 id 只保留首条。
 * 空数组表示本场无合法可掉新宝物 → 调用方不应再掷概率。
 */
export function candidateTreasuresFor(
  nan: number,
  difficulty: Difficulty,
  owned: readonly string[],
  rules?: TreasureDropRules,
  catalog?: readonly TreasureDef[],
): TreasureDef[] {
  const list = resolveCatalog(catalog);
  const ruleset = resolveRules(rules);
  const ownedSet = new Set<string>(
    Array.isArray(owned) ? owned.filter((id): id is string => typeof id === 'string') : [],
  );
  const seen = new Set<string>();
  const candidates: TreasureDef[] = [];
  for (const treasure of list) {
    if (!treasure || typeof treasure.id !== 'string' || seen.has(treasure.id)) continue;
    if (ownedSet.has(treasure.id)) continue;
    if (!isTreasureEligibleAt(treasure, nan, difficulty, ruleset)) continue;
    seen.add(treasure.id);
    candidates.push(treasure);
  }
  return candidates;
}

interface WeightedBucket<T> {
  value: T;
  weight: number;
}

/** 按权重抽一个桶；roll 归一化到 [0,1)，累加区间左闭右开；roll=1 兜底取最后一桶。 */
function pickWeighted<T>(buckets: readonly WeightedBucket<T>[], roll: number): T {
  const total = buckets.reduce((sum, bucket) => sum + bucket.weight, 0);
  let cursor = clamp01(roll) * total;
  for (const bucket of buckets) {
    if (cursor < bucket.weight) return bucket.value;
    cursor -= bucket.weight;
  }
  return buckets[buckets.length - 1]!.value;
}

function dropChanceFor(rules: TreasureDropRules, difficulty: Difficulty): number {
  return clamp01(rules?.dropChance?.[difficulty] as number);
}

/**
 * 掷一次宝物掉落（单场最多 1 件）。纯函数：相同输入 + 相同 RNG 序列 → 相同结果。
 * `catalog` 缺省用真实目录，`rules` 缺省用真实掉落规则，`rng` 缺省 Math.random。
 * 无候选 / 概率未中均返回 null 且不抛错；首通且有候选时按规则保底必掉（仍受候选池约束）。
 */
export function rollTreasureDrop(input: TreasureDropInput): TreasureDropOutcome {
  const nan = typeof input?.nan === 'number' ? input.nan : Number.NaN;
  const difficulty = input?.difficulty;
  const owned = Array.isArray(input?.owned) ? input.owned : [];
  const rules = resolveRules(input?.rules);
  const catalog = resolveCatalog(input?.catalog);
  const rng = typeof input?.rng === 'function' ? input.rng : Math.random;
  const firstClear = input?.firstClear === true;

  const pool = candidateTreasuresFor(nan, difficulty, owned, rules, catalog);
  if (pool.length === 0) {
    return { treasure: null, rarity: null, poolSize: 0, reason: 'no-candidates' };
  }

  const guaranteed = firstClear && rules.firstClearGuarantee === true;
  if (!guaranteed) {
    const chance = dropChanceFor(rules, difficulty);
    if (clamp01(rng()) >= chance) {
      return { treasure: null, rarity: null, poolSize: pool.length, reason: 'chance-miss' };
    }
  }

  // 仅在仍有候选的稀有度之间按规则权重归一化；权重为 0 的档位不参与。
  const rarityRow = rules?.rarityWeights?.[difficulty];
  const rarityBuckets: WeightedBucket<TreasureRarity>[] = [];
  for (const rarity of TREASURE_RARITY_ORDER) {
    if (!pool.some((treasure) => treasure.rarity === rarity)) continue;
    const weight = positiveNumber(rarityRow?.[rarity]);
    if (weight > 0) rarityBuckets.push({ value: rarity, weight });
  }
  if (rarityBuckets.length === 0) {
    // 防御性兜底：理论上 isTreasureEligibleAt 已保证至少一档权重 > 0。
    return { treasure: null, rarity: null, poolSize: pool.length, reason: 'no-candidates' };
  }
  const rarity = pickWeighted(rarityBuckets, rng());

  // 同档内按 drop.weight 归一化。
  const tierBuckets: WeightedBucket<TreasureDef>[] = pool
    .filter((treasure) => treasure.rarity === rarity)
    .map((treasure) => ({ value: treasure, weight: positiveNumber(treasure.drop?.weight) }));
  const treasure = pickWeighted(tierBuckets, rng());
  return { treasure, rarity, poolSize: pool.length, reason: 'dropped' };
}

/**
 * 合法掉落校验：仅当 `t` 是当前战局候选池中的一员时返回 true。
 * 要求：可掉落（approved/enabled/非 legacy）、未拥有、锚点/难度权重合法、drop.weight 为正，
 * 且 id 能在有效目录的候选池中找到（防止伪造同 id 的假对象或目录外 id）。
 * 用于 `applyCombatVictory` 对场景传入的 droppedTreasureId 做领域层复核。
 */
export function validateDropCandidate(
  t: TreasureDef,
  nan: number,
  difficulty: Difficulty,
  owned: readonly string[],
  rules?: TreasureDropRules,
  catalog?: readonly TreasureDef[],
): boolean {
  if (!t || typeof t !== 'object' || typeof t.id !== 'string') return false;
  if (!isDroppableTreasure(t)) return false;
  if (!isTreasureEligibleAt(t, nan, difficulty, rules)) return false;
  const ownedList = Array.isArray(owned) ? owned : [];
  if (ownedList.includes(t.id)) return false;
  const pool = candidateTreasuresFor(nan, difficulty, ownedList, rules, catalog);
  return pool.some((candidate) => candidate.id === t.id);
}

/**
 * owned 宽读清洗：非数组 → []；仅保留目录中存在且 approved 的 id（legacy 保留、candidate 排除）；
 * 去重；按目录顺序稳定输出。
 */
export function normalizeOwnedTreasures(raw: unknown, catalog?: readonly TreasureDef[]): string[] {
  const list = resolveCatalog(catalog);
  const rawIds = new Set<string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') rawIds.add(item);
    }
  }
  const seen = new Set<string>();
  const owned: string[] = [];
  for (const treasure of list) {
    if (!treasure || typeof treasure.id !== 'string' || seen.has(treasure.id)) continue;
    if (!rawIds.has(treasure.id) || !isApprovedTreasure(treasure)) continue;
    seen.add(treasure.id);
    owned.push(treasure.id);
  }
  return owned;
}

/**
 * loadout 宽读清洗：**原位保槽**（槽位是位置语义，卸下/替换不得让其它槽前移）。
 * 对 index 0/1/2 逐个判断：raw[i] 为字符串且目录存在 + approved + 在 owned 中 + 此前未出现
 * → 保留在槽 i；否则该槽置 null；raw 第 4 项及以后忽略；不足 3 项补 null。
 * 例：[null,'a',null] → [null,'a',null]；['a',null,'c'] → ['a',null,'c']；['a','a','b'] → ['a',null,'b']。
 * 非数组 → 全空。与 save-v4 服务端、Codex 槽位 UI 口径一致。
 */
export function normalizeTreasureLoadout(
  raw: unknown,
  owned: readonly string[],
  catalog?: readonly TreasureDef[],
): [string | null, string | null, string | null] {
  const list = resolveCatalog(catalog);
  const ownedIds = normalizeOwnedTreasures(owned, list);
  const ownedSet = new Set(ownedIds);
  const approvedIds = new Set<string>();
  for (const treasure of list) {
    if (treasure && typeof treasure.id === 'string' && isApprovedTreasure(treasure)) {
      approvedIds.add(treasure.id);
    }
  }
  const source = Array.isArray(raw) ? raw : [];
  const slots: (string | null)[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < TREASURE_LOADOUT_SLOTS; index += 1) {
    const item = source[index];
    if (
      typeof item === 'string' &&
      !seen.has(item) &&
      ownedSet.has(item) &&
      approvedIds.has(item)
    ) {
      seen.add(item);
      slots.push(item);
    } else {
      slots.push(null);
    }
  }
  return slots as [string | null, string | null, string | null];
}

/**
 * 获得宝物：owned 去重并按目录顺序加入；若为新获得且仍有空槽，自动填入第一个空槽；
 * 三槽已满不替换原有携带。未知/未批准 id 忽略（状态仅做宽读规范化）。
 * 已拥有的 id 再次传入视为重复获得：owned 不重复、不再自动携带（autoCarried=false, slotIndex=null）。
 * slotIndex 为 0 起始槽位（UI 显示时 +1）；未自动携带为 null。
 */
export function grantTreasureToState(
  owned: readonly string[],
  loadout: readonly (string | null)[],
  id: string,
  catalog?: readonly TreasureDef[],
): {
  owned: string[];
  loadout: [string | null, string | null, string | null];
  autoCarried: boolean;
  slotIndex: number | null;
} {
  const list = resolveCatalog(catalog);
  const currentOwned = normalizeOwnedTreasures(owned, list);
  const currentLoadout = normalizeTreasureLoadout(loadout, currentOwned, list);
  const target = typeof id === 'string' ? list.find((treasure) => treasure?.id === id) : undefined;
  if (!target || !isApprovedTreasure(target)) {
    return { owned: currentOwned, loadout: currentLoadout, autoCarried: false, slotIndex: null };
  }
  if (currentOwned.includes(id)) {
    return { owned: currentOwned, loadout: currentLoadout, autoCarried: false, slotIndex: null };
  }
  const nextOwned = normalizeOwnedTreasures([...currentOwned, id], list);
  const nextLoadout: (string | null)[] = [...currentLoadout];
  let slotIndex: number | null = null;
  for (let index = 0; index < TREASURE_LOADOUT_SLOTS; index += 1) {
    if (nextLoadout[index] === null) {
      nextLoadout[index] = id;
      slotIndex = index;
      break;
    }
  }
  return {
    owned: nextOwned,
    loadout: nextLoadout as [string | null, string | null, string | null],
    autoCarried: slotIndex !== null,
    slotIndex,
  };
}

/**
 * 汇总携带宝物的全队属性：忽略 null/未知/未批准/重复 id，最多取前 3 件有效携带；
 * 单件每项先 clamp 到 [0, 0.08]，合计每项再 clamp 到 [0, 0.20]；保留 6 位小数去浮点尾差。
 * 传入 3 槽 loadout 或 id 列表均可。
 */
export function sumTreasureStats(
  loadoutOrIds: readonly (string | null)[] | readonly string[],
  catalog?: readonly TreasureDef[],
): TreasureStats {
  const list = resolveCatalog(catalog);
  const byId = new Map<string, TreasureDef>();
  for (const treasure of list) {
    if (treasure && typeof treasure.id === 'string' && !byId.has(treasure.id)) {
      byId.set(treasure.id, treasure);
    }
  }
  const chosen: TreasureDef[] = [];
  const seen = new Set<string>();
  if (Array.isArray(loadoutOrIds)) {
    for (const item of loadoutOrIds) {
      if (chosen.length >= TREASURE_LOADOUT_SLOTS) break;
      if (typeof item !== 'string' || seen.has(item)) continue;
      const treasure = byId.get(item);
      if (!treasure || !isApprovedTreasure(treasure)) continue;
      seen.add(item);
      chosen.push(treasure);
    }
  }
  let atkPct = 0;
  let defPct = 0;
  let hpPct = 0;
  for (const treasure of chosen) {
    const stats = treasure.stats;
    atkPct += clampStat(stats?.atkPct, TREASURE_STAT_ITEM_CAP);
    defPct += clampStat(stats?.defPct, TREASURE_STAT_ITEM_CAP);
    hpPct += clampStat(stats?.hpPct, TREASURE_STAT_ITEM_CAP);
  }
  return {
    atkPct: clampStat(atkPct, TREASURE_STAT_CAP),
    defPct: clampStat(defPct, TREASURE_STAT_CAP),
    hpPct: clampStat(hpPct, TREASURE_STAT_CAP),
  };
}

/**
 * 把合计属性应用到全队（就地修改并返回同一数组，只影响本场）：
 *   atk/def/maxHp = Math.round(x * (1 + 对应合计))；hp += (newMaxHp - oldMaxHp)，clamp 到 newMaxHp。
 * 在装备/被动之后调用；不改变 hit 等其它字段，不碰未传入的单位。
 */
export function applyTreasureStatsToUnits<T extends { atk: number; def: number; maxHp: number; hp: number }>(
  units: T[],
  stats: TreasureStats,
): T[] {
  if (!Array.isArray(units)) return units;
  const atkPct = typeof stats?.atkPct === 'number' && Number.isFinite(stats.atkPct) ? stats.atkPct : 0;
  const defPct = typeof stats?.defPct === 'number' && Number.isFinite(stats.defPct) ? stats.defPct : 0;
  const hpPct = typeof stats?.hpPct === 'number' && Number.isFinite(stats.hpPct) ? stats.hpPct : 0;
  for (const unit of units) {
    if (!unit || typeof unit !== 'object') continue;
    const oldMaxHp = unit.maxHp;
    const newMaxHp = Math.round(oldMaxHp * (1 + hpPct));
    unit.atk = Math.round(unit.atk * (1 + atkPct));
    unit.def = Math.round(unit.def * (1 + defPct));
    unit.maxHp = newMaxHp;
    unit.hp = Math.min(newMaxHp, unit.hp + (newMaxHp - oldMaxHp));
  }
  return units;
}

/**
 * 旧档迁移的 owned：旧 9 件中「目录存在且 approved」的条目，按目录顺序稳定输出。
 * 与服务端 / save-v4 同序，便于对账。
 */
export function legacyOwnedTreasureIds(catalog?: readonly TreasureDef[]): string[] {
  const list = resolveCatalog(catalog);
  const wanted = new Set<string>(LEGACY_OWNED_TREASURE_IDS);
  const seen = new Set<string>();
  const owned: string[] = [];
  for (const treasure of list) {
    if (!treasure || typeof treasure.id !== 'string' || seen.has(treasure.id)) continue;
    if (!wanted.has(treasure.id) || !isApprovedTreasure(treasure)) continue;
    seen.add(treasure.id);
    owned.push(treasure.id);
  }
  return owned;
}

/**
 * 旧档迁移的默认 loadout：把传入 owned 清洗后按目录顺序取前 3 件有效宝物，不足补 null。
 * 迁移时传入 `legacyOwnedTreasureIds()`；旧档通常得到目录顺序的前 3 件。
 */
export function defaultLegacyLoadout(
  owned: readonly string[],
  catalog?: readonly TreasureDef[],
): [string | null, string | null, string | null] {
  const list = resolveCatalog(catalog);
  const ids = normalizeOwnedTreasures(owned, list).slice(0, TREASURE_LOADOUT_SLOTS);
  return [ids[0] ?? null, ids[1] ?? null, ids[2] ?? null];
}

/**
 * 本场实际携带的宝物 id（按槽位/传入顺序，去重、≤3）：
 * - 传入 owned：仅保留 owned + approved + 目录存在的条目；
 * - 省略 owned：把 loadout 中条目视为 owned（仍须目录存在且 approved）；
 * - 未携带 / 非法 / 未批准 / 未知一律剔除。
 */
export function carriedTreasureIds(
  loadout: readonly (string | null)[],
  owned?: readonly string[],
  catalog?: readonly TreasureDef[],
): string[] {
  const list = resolveCatalog(catalog);
  let effectiveOwned: readonly string[];
  if (owned === undefined) {
    effectiveOwned = Array.isArray(loadout)
      ? loadout.filter((item): item is string => typeof item === 'string')
      : [];
  } else {
    effectiveOwned = Array.isArray(owned) ? owned : [];
  }
  return normalizeTreasureLoadout(loadout, effectiveOwned, list).filter(
    (id): id is string => typeof id === 'string',
  );
}
