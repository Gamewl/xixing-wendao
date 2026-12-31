/**
 * 服务端进度规则模块（与客户端 src/domain/rpg/progress.ts、achievements.ts、levelState.ts、
 * progression.ts 对齐；测试 tests/api/progress.test.mjs 会直接 import 客户端 TS 模块逐项对账）。
 *
 * 规则来源：
 *  - 等级曲线：config/progression_rules.json；
 *  - 成就/荣誉/称号：config/achievements.json；
 *  - 关卡总数 81、难度顺序「基础 → 困难 → 地狱」与客户端 config/gameConfig.ts 一致。
 *
 * v3 存档约定：
 *  - 只接受 schemaVersion === 3；所有字段严格校验（非法直接报错，不做静默清洗）；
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
export const SAVE_SCHEMA_VERSION = 3;

function readConfig(name) {
  return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, name), 'utf8'));
}

export const PROJECT_CONFIG = readConfig('project.config.json');
export const SAVE_KEY = PROJECT_CONFIG.saveKey ?? 'xixing_wendao_save_v1';
export const PROGRESSION_RULES = readConfig('progression_rules.json');
export const ACHIEVEMENTS_CONFIG = readConfig('achievements.json');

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

/** v3 存档的荣誉（不信任 save.honor 字段，始终派生）。 */
export function computeHonor(save) {
  return computeAchievementState(toAchievementView(save)).honor;
}

/** 服务端重算全部派生字段（playerLevel / unlockedNan / perfect / honor）。 */
export function computeDerived(input) {
  const cleared = canonicalCleared(input.cleared);
  const bestEval = canonicalBestEval(input.bestEval);
  const exp = input.exp;
  const inventory = {
    lingshi: input.inventory?.lingshi ?? 0,
    jingwen: input.inventory?.jingwen ?? 0,
  };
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

/** 空 v3 存档（与客户端 createInitialSaveV3 一致，updatedAt 为 null）。 */
export function createEmptySaveV3() {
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
    updatedAt: null,
  };
}

// ---------------------------------------------------------------------------
// 严格校验（服务器只接受合法 v3；非法返回错误信息，由调用方转 422）
// ---------------------------------------------------------------------------

/**
 * 严格解析客户端提交的 v3 存档。
 * 规则：
 *  - schemaVersion 必须为数字 3；
 *  - exp：非负安全整数；inventory.lingshi / inventory.jingwen：非负安全整数；
 *  - cleared：难号为 1–81 的规范十进制字符串，值为难度数组（仅 基础/困难/地狱，可去重）；
 *  - bestEval：星数为 1–5 的整数，难度仅限 基础/困难/地狱；
 *  - finaleSeen：布尔值；
 *  - 派生字段（playerLevel/unlockedNan/perfect/honor）与 updatedAt 一律忽略并重算/改写；
 *  - 未知字段忽略（向前兼容），但已知字段类型/范围错误一律拒绝。
 * @returns {{ok: true, save: object} | {ok: false, error: string}}
 */
export function parseSaveV3(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: '存档必须是 JSON 对象' };
  if (raw.schemaVersion !== SAVE_SCHEMA_VERSION) {
    return { ok: false, error: '仅支持 schemaVersion 为 3 的 v3 存档' };
  }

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

  // 派生字段一律不信任：忽略客户端提交的 playerLevel / unlockedNan / perfect / honor / updatedAt。
  const save = computeDerived({
    schemaVersion: SAVE_SCHEMA_VERSION,
    exp,
    cleared,
    bestEval,
    inventory: { lingshi, jingwen },
    finaleSeen,
    updatedAt: null,
  });
  return { ok: true, save };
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

/** 比较两份规范存档的“内容”（忽略 updatedAt）。 */
export function canonicalContent(save) {
  return JSON.stringify({ ...save, updatedAt: null });
}

/**
 * 合并两份 v3 存档（进度只能增长）：
 *  - cleared 各难难度并集；bestEval 每难每难度取较大星；exp 取较大值；
 *  - inventory.lingshi / jingwen 分别取较大值（不累加）；finaleSeen 取或；
 *  - 合并后重算全部派生字段。
 * 返回 { save, changed }：changed 表示相对 current 的规范内容（忽略 updatedAt）确实改变。
 * 不修改传入对象；updatedAt 由调用方按服务器时间填写（未改变时保留 current.updatedAt）。
 */
export function mergeSavesV3(current, incoming) {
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

  const merged = computeDerived({
    schemaVersion: SAVE_SCHEMA_VERSION,
    exp,
    cleared,
    bestEval,
    inventory,
    finaleSeen,
    updatedAt: base.updatedAt,
  });
  const changed = canonicalContent(merged) !== canonicalContent(base);
  if (!changed) return { save: base, changed: false };
  return { save: merged, changed: true };
}
