/**
 * 服务端进度规则模块（与客户端 src/domain/rpg/progress.ts、achievements.ts、levelState.ts、
 * progression.ts 对齐；测试 tests/api/progress.test.mjs 会直接 import 客户端 TS 模块逐项对账）。
 *
 * 规则来源：
 *  - 等级曲线：config/progression_rules.json；
 *  - 成就/荣誉/称号：config/achievements.json；
 *  - 关卡总数 81、难度顺序「基础 → 困难 → 地狱」与客户端 config/gameConfig.ts 一致。
 *
 * v4 存档约定（V2.4 西游法宝录）：
 *  - 接受 schemaVersion === 4（新客户端）与 === 3（旧客户端）；进度字段严格校验（非法直接报错，不做静默清洗）；
 *  - 全部 v3 字段 + `treasures { owned: string[]; loadout: [string|null,string|null,string|null] }`；
 *  - 新档空宝物（owned=[]、loadout 全空、不预送）；旧存储 v3 读入时迁移旧 9 件 + 默认 loadout；
 *  - `treasures` 缺省视为旧客户端/未提供（treasuresProvided=false），合并时保留云端 treasures；
 *    存在则宽读清洗（未知/未批准/重复/未拥有清除）并校验结构（容器类型、loadout ≤ 3 槽）；
 *  - 旧客户端（v3 / 无 treasures）PUT 绝不清空云端 owned；loadout 取双方有效 updatedAt 较新一方再清洗；
 *  - 排行/成就/荣誉/称号只看进度，不读宝物；updatedAt 由服务器在写入时重写；
 *  - playerLevel / unlockedNan / perfect / honor 一律由服务器重算，不信任客户端提交值；
 *  - 有效点亮/有效通关只算「已解锁顺序前缀」内（unlockedNan = 第一个没有任何通关难度的难号，全通为 81）；
 *  - toAchievementView 语义：v3 的每个有效通关都算 no-hint（没有提示记录），
 *    bestEval >= 5 的有效组合算 rawPerfect（地狱 5★ 计入 rawPerfectHellCount）；
 *  - 缺失 bestEval 的已通关组合按客户端 toAchievementView 的默认值 3★ 参与统计。
 */
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR } from './paths.mjs';

export const TOTAL_LEVELS = 81;
/** 难度顺序与客户端 DIFFICULTY_ORDER 完全一致。 */
export const DIFFICULTIES = Object.freeze(['基础', '困难', '地狱']);
export const DIFFICULTY_ORDER = DIFFICULTIES;
export const MAX_STARS = 5;
/** 与客户端 toAchievementView 一致：cleared 里有但 bestEval 缺失时按 3★ 处理。 */
export const DEFAULT_CLEAR_STARS = 3;
export const SAVE_SCHEMA_VERSION = 4;
export const TREASURE_LOADOUT_SLOTS = 3;

function readConfig(name) {
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, name), 'utf8'));
}

export const PROJECT_CONFIG = readConfig('project.config.json');
export const SAVE_KEY = PROJECT_CONFIG.saveKey ?? 'xixing_wendao_save_v1';
export const PROGRESSION_RULES = readConfig('progression_rules.json');
export const ACHIEVEMENTS_CONFIG = readConfig('achievements.json');
export const TREASURES_CONFIG = readConfig('treasures.json');

/** 目录中的全部宝物（v2 共 18 条：17 可掉落 + 照妖镜旧版珍藏）。 */
export const TREASURE_CATALOG = Object.freeze(
  Array.isArray(TREASURES_CONFIG?.treasures) ? TREASURES_CONFIG.treasures : [],
);
/**
 * 旧版 9 件（v1/v2/v3 迁移资产）：金刚琢、芭蕉扇、紫金红葫芦、羊脂玉净瓶、幌金绳、照妖镜、紫金铃、人种袋、金铙。
 * 仅「目录中存在且 source.audit === 'approved'」的条目进入 owned；照妖镜为 legacy 但 approved，旧档仍可获得。
 */
export const LEGACY_TREASURE_IDS = Object.freeze([
  'jingang-zhuo',
  'bajiao-shan',
  'zijin-honghulu',
  'yangzhi-yujingping',
  'huangjin-sheng',
  'zhaoyao-jing',
  'zijin-ling',
  'renzhong-dai',
  'jinnao',
]);

const NAN_KEY_PATTERN = /^(?:[1-9]|[1-7]\d|8[01])$/;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function shortText(value, max = 24) {
  const text = typeof value === 'string' ? value : String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// ---------------------------------------------------------------------------
// 等级曲线（与 src/domain/progression.ts 的 expForLevel / levelFromExp 相同）
// ---------------------------------------------------------------------------

/** 达到某等级所需的累计灵力阈值。 */
export function expForLevel(level) {
  const tier1 = PROGRESSION_RULES.tier1;
  const tier2 = PROGRESSION_RULES.tier2;
  if (!Number.isInteger(level) || level <= 1) return 0;
  const capped = Math.min(level, PROGRESSION_RULES.maxLevel);
  if (capped <= tier1.to) return tier1.perLevel * (capped - 1);
  const k = capped - tier2.anchorLevel;
  return tier2.anchorExp + tier2.linear * k + (tier2.quadratic * k * (k + 1)) / 2;
}

/** 取满足 T(L) ≤ exp 的最高等级并封顶（50）。 */
export function levelFromExp(exp) {
  const value = Math.max(0, Math.floor(exp));
  let level = 1;
  for (let candidate = 2; candidate <= PROGRESSION_RULES.maxLevel; candidate += 1) {
    if (expForLevel(candidate) <= value) level = candidate;
    else break;
  }
  return level;
}

// ---------------------------------------------------------------------------
// 关卡状态（与 src/domain/levelState.ts 相同）
// ---------------------------------------------------------------------------

/** 已解锁到第几难：第一个没有任何通关难度的难号；81 难全通返回 81。 */
export function computeUnlockedNan(cleared) {
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if ((cleared[String(nan)] ?? []).length === 0) return nan;
  }
  return TOTAL_LEVELS;
}

/** 三档圆满的难号（注意：与客户端 v3 一致，不做前缀过滤；前缀限制只用于成就/有效统计）。 */
export function computePerfect(cleared) {
  const result = [];
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    const difficulties = cleared[String(nan)] ?? [];
    if (DIFFICULTIES.every((difficulty) => difficulties.includes(difficulty))) result.push(nan);
  }
  return result;
}

export function isLevelUnlocked(cleared, nan) {
  if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS) return false;
  return nan <= computeUnlockedNan(cleared);
}

export function isDifficultyCleared(cleared, unlockedNan, nan, difficulty) {
  return nan >= 1 && nan <= TOTAL_LEVELS && nan <= unlockedNan && (cleared[String(nan)] ?? []).includes(difficulty);
}

/** 有效点亮关数：已解锁前缀内、至少有一个通关难度的关卡数。 */
export function getLitCount(cleared) {
  const unlockedNan = computeUnlockedNan(cleared);
  let count = 0;
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if (nan <= unlockedNan && (cleared[String(nan)] ?? []).length > 0) count += 1;
  }
  return count;
}

/** 有效（前缀内）地狱通关数。 */
export function countHellClears(cleared) {
  const unlockedNan = computeUnlockedNan(cleared);
  let count = 0;
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if (isDifficultyCleared(cleared, unlockedNan, nan, '地狱')) count += 1;
  }
  return count;
}

/** 有效（前缀内）三档圆满关数。 */
export function countValidPerfects(cleared) {
  const unlockedNan = computeUnlockedNan(cleared);
  return computePerfect(cleared).filter((nan) => nan <= unlockedNan).length;
}

// ---------------------------------------------------------------------------
// 成就 / 荣誉 / 称号（与 src/domain/achievements.ts、rpg/progress.ts 的 toAchievementView 对齐）
// ---------------------------------------------------------------------------

/**
 * v3 存档 → 供成就模块使用的 v2 视图：
 *  - noHintClears：v3 每个通关组合都视为无提示通关（v3 没有提示记录）；
 *  - rawPerfects：bestEval >= 5 星的通关组合（缺省按 3★）；
 *  - bestScores：星级 × 2（0–10 分视图，成就只关心是否 ≥10）。
 * 与客户端 src/domain/rpg/progress.ts 的 toAchievementView 逐字段一致。
 */
export function toAchievementView(save) {
  const noHintClears = [];
  const rawPerfects = [];
  const bestScores = {};
  for (const [nanKey, difficulties] of Object.entries(save.cleared)) {
    bestScores[nanKey] = {};
    for (const difficulty of difficulties) {
      noHintClears.push(`${nanKey}:${difficulty}`);
      const stars = save.bestEval[nanKey]?.[difficulty] ?? DEFAULT_CLEAR_STARS;
      bestScores[nanKey][difficulty] = stars * 2;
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

function parseComboKey(key) {
  if (typeof key !== 'string') return null;
  const index = key.indexOf(':');
  if (index <= 0 || index === key.length - 1) return null;
  const nan = Number(key.slice(0, index));
  const difficulty = key.slice(index + 1);
  if (!Number.isInteger(nan) || nan < 1 || nan > TOTAL_LEVELS) return null;
  if (!DIFFICULTIES.includes(difficulty)) return null;
  return { nan, difficulty };
}

/** 单条成就判定（条件类型与客户端 config/achievements.json 一致）。 */
export function evaluateAchievement(view, def) {
  const { type, value } = def.condition;
  const cleared = view.cleared;
  const unlockedNan = computeUnlockedNan(cleared);
  switch (type) {
    case 'litCountMin':
      return getLitCount(cleared) >= value;
    case 'levelLit':
      return value >= 1 && value <= TOTAL_LEVELS && value <= unlockedNan && (cleared[String(value)] ?? []).length > 0;
    case 'perfectCountMin':
      return countValidPerfects(cleared) >= value;
    case 'hellClearMin':
      return countHellClears(cleared) >= value;
    case 'noHintClearMin': {
      let count = 0;
      for (const entry of view.noHintClears) {
        const parsed = parseComboKey(entry);
        if (parsed && isDifficultyCleared(cleared, unlockedNan, parsed.nan, parsed.difficulty)) count += 1;
      }
      return count >= value;
    }
    case 'rawPerfectHellCount': {
      let count = 0;
      for (const entry of view.rawPerfects) {
        const parsed = parseComboKey(entry);
        if (parsed && parsed.difficulty === '地狱' && isDifficultyCleared(cleared, unlockedNan, parsed.nan, '地狱')) {
          count += 1;
        }
      }
      return count >= value;
    }
    default:
      return false;
  }
}

/** 成就状态：解列表与荣誉值，读取 config/achievements.json。 */
export function computeAchievementState(view) {
  const unlockedIds = [];
  let honor = 0;
  for (const def of ACHIEVEMENTS_CONFIG.achievements) {
    if (evaluateAchievement(view, def)) {
      unlockedIds.push(def.id);
      honor += def.honor;
    }
  }
  return { unlockedIds, honor };
}

/** 称号：取满足 honor 阈值的最高项（读取 config/achievements.json 的 titles）。 */
export function titleForHonor(honor) {
  const titles = [...ACHIEVEMENTS_CONFIG.titles].sort((a, b) => a.minHonor - b.minHonor);
  let current = titles[0]?.name ?? '行脚僧';
  for (const title of titles) {
    if (honor >= title.minHonor) current = title.name;
  }
  return current;
}

// ---------------------------------------------------------------------------
// 宝物（owned / loadout）清洗与旧档迁移（与 src/domain/rpg/treasureDrop.ts 对齐）
// ---------------------------------------------------------------------------

function catalogOrderTreasureIds(ids) {
  const wanted = new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);
  return TREASURE_CATALOG.filter((treasure) => isApprovedTreasure(treasure) && wanted.has(treasure.id)).map(
    (treasure) => treasure.id,
  );
}

/** 宝物是否目录内 approved（清洗 owned/loadout 与旧 9 件迁移的唯一准入条件）。 */
export function isApprovedTreasure(treasure) {
  return (
    isPlainObject(treasure) &&
    typeof treasure.id === 'string' &&
    treasure.id.length > 0 &&
    isPlainObject(treasure.source) &&
    treasure.source.audit === 'approved'
  );
}

function emptyTreasures() {
  return { owned: [], loadout: [null, null, null] };
}

/** 空 v4 宝物状态。 */
export function createEmptyTreasures() {
  return emptyTreasures();
}

/**
 * owned 清洗：去重、丢弃非字符串/未知/未批准、按目录稳定顺序。
 * 返回新数组，不修改入参。
 */
export function normalizeOwnedTreasures(raw) {
  return catalogOrderTreasureIds(raw);
}

/**
 * loadout 清洗（保槽语义，与客户端 treasureDrop.normalizeTreasureLoadout 一致）：
 * 固定 3 槽、下标即槽位。仅保留 raw[0..2] 中 owned+approved 且未重复的 id 在原槽位；
 * 未知/未拥有/未批准/重复/非字符串 → 该槽置 null（不前移）；不足补 null；超过 3 槽忽略。
 * 例：[null,'a',null] → [null,'a',null]；['a',null,'c'] → ['a',null,'c']；['a','a','b'] → ['a',null,'b']。
 * 不修改入参。
 */
export function normalizeTreasureLoadout(raw, owned) {
  const ownedIds = catalogOrderTreasureIds(owned);
  const allowed = new Set(ownedIds);
  const result = [null, null, null];
  const seen = new Set();
  if (Array.isArray(raw)) {
    for (let index = 0; index < TREASURE_LOADOUT_SLOTS; index += 1) {
      const entry = raw[index];
      if (typeof entry !== 'string' || !allowed.has(entry) || seen.has(entry)) continue;
      seen.add(entry);
      result[index] = entry;
    }
  }
  return result;
}

/** 旧 9 件 owned（目录中存在且 approved；稳定目录顺序）。 */
export function legacyOwnedTreasureIds() {
  return catalogOrderTreasureIds(LEGACY_TREASURE_IDS);
}

/** 默认 loadout：按目录顺序取 owned 中前 3 件有效宝物，其余补 null。 */
export function defaultLegacyLoadout(owned = legacyOwnedTreasureIds()) {
  return normalizeTreasureLoadout(catalogOrderTreasureIds(owned), catalogOrderTreasureIds(owned));
}

/** 旧档迁移的宝物资产：旧 9 件 owned + 默认 loadout（前 3 件）。 */
export function migrateLegacyTreasures() {
  const owned = legacyOwnedTreasureIds();
  return { owned, loadout: defaultLegacyLoadout(owned) };
}

/** v4 宝物宽读清洗：缺/坏 treasures → owned=[]、空槽；存在则清洗。 */
export function normalizeTreasures(raw) {
  if (!isPlainObject(raw)) return emptyTreasures();
  const owned = normalizeOwnedTreasures(raw.owned);
  return { owned, loadout: normalizeTreasureLoadout(raw.loadout, owned) };
}

/** v3 存档的荣誉（不信任 save.honor 字段，始终派生）。 */
export function computeHonor(save) {
  return computeAchievementState(toAchievementView(save)).honor;
}

/**
 * 服务端重算全部派生字段（playerLevel / unlockedNan / perfect / honor）并输出 v4（含 treasures）。
 * - schemaVersion >= 4：采信并宽读清洗内嵌 treasures；缺/坏 treasures → 空宝物（宽读，不白屏）；
 * - schemaVersion < 4（或缺失/非数字）：一律忽略内嵌 treasures（即使恶意/异常旧数据带了 treasures），
 *   迁移旧 9 件 owned + 默认 loadout——与 parseSaveV4 对 v3 旧客户端的口径一致；
 * - 荣誉只由进度派生；updatedAt 原样保留（写入时由 app.mjs 按服务器时间重写）。
 */
export function computeDerived(input) {
  // 损坏/非对象存储（如旧行被写成 []、数字、字符串）按空 v4 处理，不误当作旧档迁移预送旧 9 件。
  if (!isPlainObject(input)) return createEmptySaveV4();
  const cleared = canonicalCleared(input.cleared);
  const bestEval = canonicalBestEval(input.bestEval);
  const exp = input.exp;
  const inventory = {
    lingshi: input.inventory?.lingshi ?? 0,
    jingwen: input.inventory?.jingwen ?? 0,
  };
  const rawSchema = typeof input.schemaVersion === 'number' ? input.schemaVersion : 0;
  let treasures;
  if (rawSchema >= 4) {
    treasures = isPlainObject(input.treasures) ? normalizeTreasures(input.treasures) : emptyTreasures();
  } else {
    // 旧档（schema < 4 或缺失）：内嵌 treasures 一概不采信，按旧 9 件 + 默认 loadout 迁移。
    treasures = migrateLegacyTreasures();
  }
  const save = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    exp,
    playerLevel: levelFromExp(exp),
    unlockedNan: computeUnlockedNan(cleared),
    cleared,
    perfect: computePerfect(cleared),
    honor: 0,
    inventory,
    bestEval,
    finaleSeen: input.finaleSeen === true,
    treasures,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : null,
  };
  save.honor = computeHonor(save);
  return save;
}

/** 规范化 cleared：难号升序、难度按基础/困难/地狱顺序、去掉空数组；只保留合法项。 */
export function canonicalCleared(cleared) {
  const result = {};
  if (!isPlainObject(cleared)) return result;
  const keys = Object.keys(cleared)
    .filter((key) => NAN_KEY_PATTERN.test(key))
    .map(Number)
    .sort((a, b) => a - b);
  for (const nan of keys) {
    const raw = cleared[String(nan)];
    if (!Array.isArray(raw)) continue;
    const difficulties = DIFFICULTIES.filter((difficulty) => raw.includes(difficulty));
    if (difficulties.length > 0) result[String(nan)] = difficulties;
  }
  return result;
}

/** 规范化 bestEval：难号升序、难度按固定顺序、只保留 1–5 的整数。 */
export function canonicalBestEval(bestEval) {
  const result = {};
  if (!isPlainObject(bestEval)) return result;
  const keys = Object.keys(bestEval)
    .filter((key) => NAN_KEY_PATTERN.test(key))
    .map(Number)
    .sort((a, b) => a - b);
  for (const nan of keys) {
    const raw = bestEval[String(nan)];
    if (!isPlainObject(raw)) continue;
    const scores = {};
    for (const difficulty of DIFFICULTIES) {
      const stars = raw[difficulty];
      if (Number.isInteger(stars) && stars >= 1 && stars <= MAX_STARS) scores[difficulty] = stars;
    }
    if (Object.keys(scores).length > 0) result[String(nan)] = scores;
  }
  return result;
}

/** 空 v4 存档（与客户端 createInitialSaveV4 一致：新档空宝物、不预送、updatedAt 为 null）。 */
export function createEmptySaveV4() {
  return {
    schemaVersion: SAVE_SCHEMA_VERSION,
    exp: 0,
    playerLevel: 1,
    unlockedNan: 1,
    cleared: {},
    perfect: [],
    honor: 0,
    inventory: { lingshi: 0, jingwen: 0 },
    bestEval: {},
    finaleSeen: false,
    treasures: emptyTreasures(),
    updatedAt: null,
  };
}

/** @deprecated 兼容别名：现返回 v4 空档（schemaVersion 4、空宝物）。 */
export const createEmptySaveV3 = createEmptySaveV4;

// ---------------------------------------------------------------------------
// 严格校验（服务器接受合法 v4 与旧客户端 v3；非法返回错误信息，由调用方转 422）
// ---------------------------------------------------------------------------

/**
 * 严格解析客户端提交的 v4 存档（同时兼容旧客户端 v3）。
 * 规则：
 *  - schemaVersion 必须为数字 4（新客户端）或 3（旧客户端）；其他值（含 2/字符串/缺失）一律拒绝；
 *  - exp：非负安全整数；inventory.lingshi / inventory.jingwen：非负安全整数；
 *  - cleared：难号为 1–81 的规范十进制字符串，值为难度数组（仅 基础/困难/地狱，可去重）；
 *  - bestEval：星数为 1–5 的整数，难度仅限 基础/困难/地狱；
 *  - finaleSeen：布尔值；
 *  - treasures（v4 可选）：缺省/null → treasuresProvided=false（旧客户端保护：合并时保留云端宝物）；
 *    存在 → 宽读清洗（未知/未批准/重复/未拥有清除）并校验结构（必须对象；owned/loadout 必须数组；
 *    loadout 最多 3 槽）；数组中非字符串条目忽略（宽读）；
 *  - updatedAt：v4 接受可选合法 ISO 字符串供 loadout 新旧比较（非法/缺失忽略为 null）；v3 旧客户端忽略；
 *  - 派生字段（playerLevel/unlockedNan/perfect/honor）一律忽略并重算/改写；服务器写入时重写 updatedAt；
 *  - 未知字段忽略（向前兼容），但已知字段类型/范围错误一律拒绝。
 * @returns {{ok: true, save: object, treasuresProvided: boolean} | {ok: false, error: string}}
 */
export function parseSaveV4(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: '存档必须是 JSON 对象' };
  const schemaVersion = raw.schemaVersion;
  if (schemaVersion !== 4 && schemaVersion !== 3) {
    return { ok: false, error: '仅支持 schemaVersion 为 4 的存档（兼容旧版 3）' };
  }
  const isLegacyV3 = schemaVersion === 3;

  let exp = 0;
  if (raw.exp !== undefined) {
    if (!Number.isSafeInteger(raw.exp) || raw.exp < 0) return { ok: false, error: 'exp 必须是非负整数' };
    exp = raw.exp === 0 ? 0 : raw.exp;
  }

  const cleared = {};
  if (raw.cleared !== undefined) {
    if (!isPlainObject(raw.cleared)) return { ok: false, error: 'cleared 必须是对象（难号 → 难度数组）' };
    for (const [nanKey, rawDifficulties] of Object.entries(raw.cleared)) {
      if (!NAN_KEY_PATTERN.test(nanKey)) {
        return { ok: false, error: `cleared 的难号「${shortText(nanKey)}」不合法（应为 1–81 的整数）` };
      }
      if (!Array.isArray(rawDifficulties)) {
        return { ok: false, error: `cleared["${nanKey}"] 必须是难度数组` };
      }
      for (const rawDifficulty of rawDifficulties) {
        if (typeof rawDifficulty !== 'string' || !DIFFICULTIES.includes(rawDifficulty)) {
          return {
            ok: false,
            error: `cleared["${nanKey}"] 含非法难度「${shortText(rawDifficulty)}」（仅支持 基础、困难、地狱）`,
          };
        }
      }
      const difficulties = DIFFICULTIES.filter((difficulty) => rawDifficulties.includes(difficulty));
      if (difficulties.length > 0) cleared[nanKey] = difficulties;
    }
  }

  const bestEval = {};
  if (raw.bestEval !== undefined) {
    if (!isPlainObject(raw.bestEval)) return { ok: false, error: 'bestEval 必须是对象（难号 → 难度星数）' };
    for (const [nanKey, rawScores] of Object.entries(raw.bestEval)) {
      if (!NAN_KEY_PATTERN.test(nanKey)) {
        return { ok: false, error: `bestEval 的难号「${shortText(nanKey)}」不合法（应为 1–81 的整数）` };
      }
      if (!isPlainObject(rawScores)) {
        return { ok: false, error: `bestEval["${nanKey}"] 必须是对象` };
      }
      const scores = {};
      for (const [difficulty, stars] of Object.entries(rawScores)) {
        if (!DIFFICULTIES.includes(difficulty)) {
          return { ok: false, error: `bestEval["${nanKey}"] 含非法难度「${shortText(difficulty)}」` };
        }
        if (!Number.isInteger(stars) || stars < 1 || stars > MAX_STARS) {
          return { ok: false, error: `bestEval["${nanKey}"].${difficulty} 必须是 1–5 的整数星数` };
        }
        scores[difficulty] = stars;
      }
      if (Object.keys(scores).length > 0) bestEval[nanKey] = scores;
    }
  }

  let lingshi = 0;
  let jingwen = 0;
  if (raw.inventory !== undefined) {
    if (!isPlainObject(raw.inventory)) return { ok: false, error: 'inventory 必须是对象' };
    if (raw.inventory.lingshi !== undefined) {
      if (!Number.isSafeInteger(raw.inventory.lingshi) || raw.inventory.lingshi < 0) {
        return { ok: false, error: 'inventory.lingshi 必须是非负整数' };
      }
      lingshi = raw.inventory.lingshi === 0 ? 0 : raw.inventory.lingshi;
    }
    if (raw.inventory.jingwen !== undefined) {
      if (!Number.isSafeInteger(raw.inventory.jingwen) || raw.inventory.jingwen < 0) {
        return { ok: false, error: 'inventory.jingwen 必须是非负整数' };
      }
      jingwen = raw.inventory.jingwen === 0 ? 0 : raw.inventory.jingwen;
    }
  }

  let finaleSeen = false;
  if (raw.finaleSeen !== undefined) {
    if (typeof raw.finaleSeen !== 'boolean') return { ok: false, error: 'finaleSeen 必须是布尔值' };
    finaleSeen = raw.finaleSeen;
  }

  // updatedAt：v3 旧客户端一律忽略；v4 只接受可选合法 ISO（供 loadout 新旧比较），非法忽略为 null。
  let updatedAt = null;
  if (!isLegacyV3 && typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt))) {
    updatedAt = raw.updatedAt;
  }

  // treasures：v3 旧客户端不参与宝物语义（忽略该字段，按旧 9 件迁移）；
  // v4 缺省/null → 未提供保护（treasuresProvided=false，合并时保留云端）；
  // v4 存在 → 宽读清洗 + 结构校验。
  let treasures;
  let treasuresProvided = false;
  if (!isLegacyV3 && raw.treasures !== undefined && raw.treasures !== null) {
    const parsedTreasures = parseTreasures(raw.treasures);
    if (!parsedTreasures.ok) return { ok: false, error: parsedTreasures.error };
    treasures = parsedTreasures.treasures;
    treasuresProvided = true;
  }

  // 派生字段一律不信任：忽略客户端提交的 playerLevel / unlockedNan / perfect / honor。
  // 缺 treasures 时：v3 旧客户端按旧 9 件迁移（merge 时 incomingHasTreasures=false 会保留云端）；
  // v4 新客户端按空宝物宽读（同样不覆盖云端）。
  const save = computeDerived({
    schemaVersion: isLegacyV3 ? 3 : 4,
    exp,
    cleared,
    bestEval,
    inventory: { lingshi, jingwen },
    finaleSeen,
    ...(treasures !== undefined ? { treasures } : {}),
    updatedAt: isLegacyV3 ? null : updatedAt,
  });
  return { ok: true, save, treasuresProvided };
}

/** 校验 treasures 容器结构并宽读清洗内容。 */
function parseTreasures(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: 'treasures 必须是对象（owned / loadout）' };
  if (raw.owned !== undefined && !Array.isArray(raw.owned)) {
    return { ok: false, error: 'treasures.owned 必须是宝物 id 数组' };
  }
  if (raw.loadout !== undefined && !Array.isArray(raw.loadout)) {
    return { ok: false, error: 'treasures.loadout 必须是数组' };
  }
  if (Array.isArray(raw.loadout) && raw.loadout.length > TREASURE_LOADOUT_SLOTS) {
    return { ok: false, error: `treasures.loadout 最多 ${TREASURE_LOADOUT_SLOTS} 个槽位` };
  }
  return {
    ok: true,
    treasures: {
      owned: normalizeOwnedTreasures(raw.owned),
      loadout: normalizeTreasureLoadout(raw.loadout, normalizeOwnedTreasures(raw.owned)),
    },
  };
}

/** @deprecated 兼容包装：等价于 parseSaveV4（接受 v4 与旧客户端 v3，返回 treasuresProvided）。 */
export function parseSaveV3(raw) {
  return parseSaveV4(raw);
}

// ---------------------------------------------------------------------------
// 有效进度统计与合并
// ---------------------------------------------------------------------------

/**
 * 有效通关组合：已解锁前缀内、cleared 中列出的每个难度；星数取 bestEval（缺省 3★）。
 * 前缀外（旧乱序）记录不参与排行与单关榜，但保留在存档里等待补齐前缀后生效。
 */
export function getEffectiveCombos(save) {
  const unlockedNan = computeUnlockedNan(save.cleared);
  const combos = [];
  for (let nan = 1; nan <= TOTAL_LEVELS && nan <= unlockedNan; nan += 1) {
    const difficulties = save.cleared[String(nan)] ?? [];
    for (const difficulty of difficulties) {
      combos.push({
        nan,
        difficulty,
        stars: save.bestEval[String(nan)]?.[difficulty] ?? DEFAULT_CLEAR_STARS,
      });
    }
  }
  return combos;
}

/**
 * 总榜统计（全部由存档即时派生，不另存积分表）：
 *  - honor：成就荣誉（服务器重算）；
 *  - totalStars：有效通关组合的 bestEval 星数和（上限 1215）；
 *  - clearedCombos：有效通关难度组合数（上限 243）；
 *  - litLevels：有效点亮关数（上限 81）；
 *  - playerLevel：按 exp 重算；title：按 honor 阈值。
 */
export function getRankingSummary(save) {
  const derived = computeDerived(save);
  const combos = getEffectiveCombos(derived);
  const unlockedNan = derived.unlockedNan;
  let litLevels = 0;
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    if (nan <= unlockedNan && (derived.cleared[String(nan)] ?? []).length > 0) litLevels += 1;
  }
  let totalStars = 0;
  for (const combo of combos) {
    totalStars += combo.stars;
  }
  return {
    honor: derived.honor,
    title: titleForHonor(derived.honor),
    totalStars: Math.min(1215, totalStars),
    clearedCombos: combos.length,
    litLevels: Math.min(81, litLevels),
    playerLevel: derived.playerLevel,
    unlockedNan,
    effectiveCombos: combos,
  };
}

function parseIsoTimestamp(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** 比较两份规范存档的“内容”（忽略 updatedAt；包含 treasures）。 */
export function canonicalContent(save) {
  return JSON.stringify({ ...save, updatedAt: null });
}

/**
 * 合并两份 v4 存档（进度只能增长 + 宝物并集/较新 loadout）：
 *  - cleared 各难难度并集；bestEval 每难每难度取较大星；exp 取较大值；
 *  - inventory.lingshi / jingwen 分别取较大值（不累加）；finaleSeen 取或；
 *  - owned：双方 owned 并集（只增不减；去重、仅目录 approved、目录稳定顺序）；
 *  - loadout：取双方「有效 updatedAt」较新一方的 loadout，再用并集 owned + 目录清洗
 *    （原位保槽：未拥有/未知/未批准/重复槽置 null、不足补 null、超 3 忽略）；较新判定用 Date.parse，无效/缺失视为不可比较：
 *    仅一方有效 → 取有效一方；双方都无效 → 保留 current；相等 → 保留 current（幂等）；
 *  - incomingHasTreasures === false（旧客户端 v3 / 缺 treasures 的 PUT）：保留 current.treasures，绝不清空云端 owned；
 *    注意：即使 incomingHasTreasures=false，进度仍按旧规则合并，changed 也只由进度变化决定；
 *  - 合并后重算全部派生字段。
 * 返回 { save, changed }：changed 表示相对 current 的规范内容（忽略 updatedAt）确实改变。
 * 不修改传入对象；updatedAt 由调用方按服务器时间填写（未改变时保留 current.updatedAt）。
 */
export function mergeSavesV4(current, incoming, options = {}) {
  const incomingHasTreasures = options?.incomingHasTreasures !== false;
  const base = computeDerived(current);
  const inc = computeDerived(incoming);

  const cleared = {};
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    const key = String(nan);
    const baseDiffs = base.cleared[key] ?? [];
    const incDiffs = inc.cleared[key] ?? [];
    const difficulties = DIFFICULTIES.filter((difficulty) => baseDiffs.includes(difficulty) || incDiffs.includes(difficulty));
    if (difficulties.length > 0) cleared[key] = difficulties;
  }

  const bestEval = {};
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    const key = String(nan);
    const baseScores = base.bestEval[key] ?? {};
    const incScores = inc.bestEval[key] ?? {};
    const scores = {};
    for (const difficulty of DIFFICULTIES) {
      const a = baseScores[difficulty];
      const b = incScores[difficulty];
      if (a !== undefined || b !== undefined) scores[difficulty] = Math.max(a ?? 0, b ?? 0);
    }
    if (Object.keys(scores).length > 0) bestEval[key] = scores;
  }

  const exp = Math.max(base.exp, inc.exp);
  const inventory = {
    lingshi: Math.max(base.inventory.lingshi, inc.inventory.lingshi),
    jingwen: Math.max(base.inventory.jingwen, inc.inventory.jingwen),
  };
  const finaleSeen = base.finaleSeen === true || inc.finaleSeen === true;

  // 宝物合并：owned 并集 + loadout 较新有效一方再清洗；旧客户端 PUT 保留 current.treasures。
  let treasures;
  if (!incomingHasTreasures) {
    treasures = base.treasures;
  } else {
    const owned = normalizeOwnedTreasures([...(base.treasures?.owned ?? []), ...(inc.treasures?.owned ?? [])]);
    const baseMs = parseIsoTimestamp(base.updatedAt);
    const incMs = parseIsoTimestamp(inc.updatedAt);
    const incomingNewer = incMs !== null && (baseMs === null || incMs > baseMs);
    const chosenLoadout = incomingNewer ? inc.treasures?.loadout : base.treasures?.loadout;
    treasures = { owned, loadout: normalizeTreasureLoadout(chosenLoadout, owned) };
  }

  const merged = computeDerived({
    schemaVersion: SAVE_SCHEMA_VERSION,
    exp,
    cleared,
    bestEval,
    inventory,
    finaleSeen,
    treasures,
    updatedAt: base.updatedAt,
  });
  const changed = canonicalContent(merged) !== canonicalContent(base);
  if (!changed) return { save: base, changed: false };
  return { save: merged, changed: true };
}

/** @deprecated 兼容包装：等价于 mergeSavesV4(current, incoming, options)（默认合并宝物）。 */
export function mergeSavesV3(current, incoming, options) {
  return mergeSavesV4(current, incoming, options);
}
