/**
 * 服务端进度规则（server/progress.mjs）与客户端 TS 规则对账 + 严格校验 + 合并。
 * 直接 import 客户端模块：normalizeSaveV3 / toAchievementView / computeAchievementState / getLitCount /
 * levelFromExp / expForLevel 等，确保「客户端规则变化不失真」。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CLEAR_STARS,
  DIFFICULTIES,
  TOTAL_LEVELS,
  computeAchievementState as serverAchievementState,
  computeDerived,
  computePerfect as serverComputePerfect,
  computeUnlockedNan as serverComputeUnlockedNan,
  countHellClears as serverCountHellClears,
  countValidPerfects as serverCountValidPerfects,
  createEmptySaveV3,
  expForLevel as serverExpForLevel,
  getEffectiveCombos,
  getLitCount as serverGetLitCount,
  getRankingSummary,
  isDifficultyCleared as serverIsDifficultyCleared,
  levelFromExp as serverLevelFromExp,
  mergeSavesV3,
  parseSaveV3,
  titleForHonor as serverTitleForHonor,
  toAchievementView as serverToAchievementView,
} from '../../server/progress.mjs';
import {
  applyCombatVictory,
  createInitialSaveV3,
  getLitCountV3,
  normalizeSaveV3,
  toAchievementView as clientToAchievementView,
} from '../../src/domain/rpg/progress';
import {
  buildHonorProfile,
  computeAchievementState as clientAchievementState,
  titleForHonor as clientTitleForHonor,
} from '../../src/domain/achievements';
import {
  computePerfect as clientComputePerfect,
  computeUnlockedNan as clientComputeUnlockedNan,
  countHellClears as clientCountHellClears,
  countValidPerfects as clientCountValidPerfects,
  getLitCount as clientGetLitCount,
  isDifficultyCleared as clientIsDifficultyCleared,
} from '../../src/domain/levelState';
import { expForLevel as clientExpForLevel, levelFromExp as clientLevelFromExp } from '../../src/domain/progression';
import { saveFromClears } from './helpers.mjs';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

/** 构造原始 v3 存档（可故意伪造派生字段）。 */
function rawFromClears(clears, extra = {}) {
  const cleared = {};
  const bestEval = {};
  for (const [nan, difficulty, stars = 5] of clears) {
    const key = String(nan);
    if (!cleared[key]) cleared[key] = [];
    if (!cleared[key].includes(difficulty)) cleared[key].push(difficulty);
    if (!bestEval[key]) bestEval[key] = {};
    bestEval[key][difficulty] = stars;
  }
  return {
    schemaVersion: 3,
    exp: 0,
    playerLevel: 1,
    unlockedNan: 1,
    cleared,
    perfect: [],
    honor: 0,
    inventory: { lingshi: 0, jingwen: 0 },
    bestEval,
    finaleSeen: false,
    updatedAt: null,
    ...extra,
  };
}

/** 用客户端 applyCombatVictory 真实打出一份进度（验证真实游戏产出的存档）。 */
function buildPlaythroughRaw() {
  let save = createInitialSaveV3();
  const plan = [];
  for (let nan = 1; nan <= 12; nan += 1) {
    plan.push([nan, '基础', 5]);
    if (nan % 2 === 1) plan.push([nan, '困难', 4]);
    if (nan % 3 === 0) plan.push([nan, '地狱', 5]);
  }
  plan.forEach(([nan, difficulty, stars], index) => {
    save = applyCombatVictory(save, { nan, difficulty, stars }, new Date(T0 + index * 1000)).save;
  });
  return save;
}

const playthroughRaw = buildPlaythroughRaw();
const allCleared5Raw = rawFromClears(
  Array.from({ length: TOTAL_LEVELS }, (_, index) => {
    const nan = index + 1;
    return [
      [nan, '基础', 5],
      [nan, '困难', 4],
      [nan, '地狱', 5],
    ];
  }).flat(),
  {
    exp: 12150,
    inventory: { lingshi: 999, jingwen: 81 },
    finaleSeen: true,
    updatedAt: new Date(T0 + 500000).toISOString(),
  },
);
const allCleared3Raw = rawFromClears(
  Array.from({ length: TOTAL_LEVELS }, (_, index) => {
    const nan = index + 1;
    return [
      [nan, '基础', 3],
      [nan, '困难', 3],
      [nan, '地狱', 3],
    ];
  }).flat(),
  {
    exp: 12150,
    inventory: { lingshi: 500, jingwen: 81 },
    finaleSeen: true,
    updatedAt: new Date(T0 + 600000).toISOString(),
  },
);
const outOfOrderRaw = rawFromClears(
  [
    [1, '基础', 5],
    [1, '困难', 4],
    [3, '基础', 5],
    [3, '困难', 5],
    [3, '地狱', 5],
    [5, '地狱', 4],
  ],
  { exp: 260, inventory: { lingshi: 7, jingwen: 2 }, finaleSeen: true, updatedAt: new Date(T0 + 7000).toISOString() },
);
const missingBestEvalRaw = rawFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 120 });
missingBestEvalRaw.bestEval = {};
const forgedDerivedRaw = rawFromClears(
  [
    [1, '基础', 5],
    [1, '困难', 4],
    [2, '基础', 3],
  ],
  {
    exp: 250,
    playerLevel: 50,
    unlockedNan: 81,
    perfect: [1, 2, 3],
    honor: 99999,
    updatedAt: '1999-01-01T00:00:00.000Z',
  },
);
const extraBestEvalRaw = {
  ...rawFromClears([[1, '基础', 4]], { exp: 30 }),
  bestEval: { '1': { 基础: 4, 地狱: 5 }, '2': { 基础: 5 } },
};
const level81OnlyRaw = rawFromClears([[81, '基础', 5]], { exp: 10 });
const levels1to80Raw = rawFromClears(
  Array.from({ length: 80 }, (_, index) => [index + 1, '基础', 4]),
  { exp: 4000, updatedAt: new Date(T0 + 9000).toISOString() },
);

const representatives = [
  { name: '空档', raw: createInitialSaveV3() },
  { name: '真实游玩（applyCombatVictory 产出）', raw: playthroughRaw },
  { name: '乱序旧档（前缀外记录保留但不计入有效统计）', raw: outOfOrderRaw },
  { name: '全 81 难三档 5/4/5 星', raw: allCleared5Raw },
  { name: '全 81 难三档 3 星', raw: allCleared3Raw },
  { name: 'cleared 缺 bestEval（默认 3★）', raw: missingBestEvalRaw },
  { name: '伪造派生字段', raw: forgedDerivedRaw },
  { name: 'bestEval 含未通关组合', raw: extraBestEvalRaw },
  { name: '仅第 81 难（前缀外）', raw: level81OnlyRaw },
  { name: '前 80 难（第 81 难为空 → unlockedNan=81）', raw: levels1to80Raw },
];

function expectedSummary(clientSave) {
  const unlockedNan = clientComputeUnlockedNan(clientSave.cleared);
  let clearedCombos = 0;
  let totalStars = 0;
  let litLevels = 0;
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    const difficulties = clientSave.cleared[String(nan)] ?? [];
    if (nan <= unlockedNan && difficulties.length > 0) litLevels += 1;
    if (nan > unlockedNan) continue;
    for (const difficulty of difficulties) {
      clearedCombos += 1;
      totalStars += clientSave.bestEval[String(nan)]?.[difficulty] ?? DEFAULT_CLEAR_STARS;
    }
  }
  const view = clientToAchievementView(clientSave);
  const honor = clientAchievementState(view).honor;
  return {
    honor,
    title: clientTitleForHonor(honor),
    totalStars: Math.min(1215, totalStars),
    clearedCombos,
    litLevels,
    playerLevel: clientLevelFromExp(clientSave.exp),
    unlockedNan,
  };
}

describe('等级曲线对账', () => {
  it('expForLevel / levelFromExp 与客户端逐点一致', () => {
    for (let level = 0; level <= 52; level += 1) {
      expect(serverExpForLevel(level), `expForLevel(${level})`).toBe(clientExpForLevel(level));
    }
    const samples = new Set([0, 1, 2, 50, 99, 100, 101, 199, 200, 2899, 2900, 2901, 2999, 3000, 12149, 12150, 12151, 999999, 123456789]);
    for (let level = 1; level <= 50; level += 1) {
      const threshold = clientExpForLevel(level);
      samples.add(threshold);
      if (threshold > 0) samples.add(threshold - 1);
      samples.add(threshold + 1);
    }
    for (const exp of samples) {
      expect(serverLevelFromExp(exp), `levelFromExp(${exp})`).toBe(clientLevelFromExp(exp));
    }
    expect(serverLevelFromExp(0)).toBe(1);
    expect(serverLevelFromExp(12150)).toBe(50);
    expect(serverLevelFromExp(123456789)).toBe(50);
  });
});

describe('v3 存档规范化 / 派生字段 / 成就对账（代表性存档）', () => {
  it('parseSaveV3 结果与客户端 normalizeSaveV3 完全一致（派生字段重算）', () => {
    for (const { name, raw } of representatives) {
      const clientSave = normalizeSaveV3(raw);
      const parsed = parseSaveV3(raw);
      expect(parsed.ok, `${name} 应通过严格校验`).toBe(true);
      const serverSave = parsed.save;
      expect({ ...serverSave, updatedAt: null }, name).toEqual({ ...clientSave, updatedAt: null });
      // 派生字段必须由规则重算，而不是照抄输入。
      expect(serverSave.playerLevel, `${name} playerLevel`).toBe(clientLevelFromExp(clientSave.exp));
      expect(serverSave.unlockedNan, `${name} unlockedNan`).toBe(clientComputeUnlockedNan(clientSave.cleared));
      expect(serverSave.perfect, `${name} perfect`).toEqual(clientComputePerfect(clientSave.cleared));
      expect(serverSave.honor, `${name} honor`).toBe(clientAchievementState(clientToAchievementView(clientSave)).honor);
    }
  });

  it('toAchievementView / computeAchievementState / getLitCount / 称号与客户端一致', () => {
    for (const { name, raw } of representatives) {
      const clientSave = normalizeSaveV3(raw);
      const serverSave = parseSaveV3(raw).save;
      const clientView = clientToAchievementView(clientSave);
      const serverView = serverToAchievementView(serverSave);
      expect({ ...serverView, updatedAt: null }, `${name} toAchievementView`).toEqual({ ...clientView, updatedAt: null });

      const clientState = clientAchievementState(clientView);
      const serverState = serverAchievementState(serverView);
      expect(serverState, `${name} achievement state`).toEqual(clientState);
      expect(serverSave.honor, `${name} honor`).toBe(clientState.honor);
      expect(serverTitleForHonor(serverSave.honor), `${name} title`).toBe(clientTitleForHonor(clientState.honor));

      expect(serverGetLitCount(serverSave.cleared), `${name} getLitCount(cleared)`).toBe(clientGetLitCount(clientView));
      expect(serverGetLitCount(serverSave.cleared), `${name} getLitCountV3`).toBe(getLitCountV3(clientSave));
      expect(serverComputeUnlockedNan(clientSave.cleared), `${name} unlockedNan`).toBe(clientComputeUnlockedNan(clientSave.cleared));
      expect(serverComputePerfect(clientSave.cleared), `${name} perfect`).toEqual(clientComputePerfect(clientSave.cleared));
      expect(serverCountHellClears(clientSave.cleared), `${name} hellClears`).toBe(clientCountHellClears(clientView));
      expect(serverCountValidPerfects(clientSave.cleared), `${name} validPerfects`).toBe(clientCountValidPerfects(clientView));

      // 抽样逐项比较 isDifficultyCleared 的前缀语义。
      for (const nan of [1, 2, 3, 5, 12, 20, 49, 80, 81]) {
        for (const difficulty of DIFFICULTIES) {
          expect(
            serverIsDifficultyCleared(serverSave.cleared, serverSave.unlockedNan, nan, difficulty),
            `${name} isDifficultyCleared(${nan},${difficulty})`,
          ).toBe(clientIsDifficultyCleared(clientView, nan, difficulty));
        }
      }

      const profile = buildHonorProfile(clientView);
      expect(profile.title, `${name} profile.title`).toBe(serverTitleForHonor(serverSave.honor));
      expect(profile.honor, `${name} profile.honor`).toBe(serverSave.honor);
      expect(profile.litCount, `${name} profile.litCount`).toBe(serverGetLitCount(serverSave.cleared));
    }
  });

  it('getRankingSummary 与客户端规则逐项对账', () => {
    for (const { name, raw } of representatives) {
      const clientSave = normalizeSaveV3(raw);
      const serverSave = parseSaveV3(raw).save;
      const summary = getRankingSummary(serverSave);
      const expected = expectedSummary(clientSave);
      expect(
        {
          honor: summary.honor,
          title: summary.title,
          totalStars: summary.totalStars,
          clearedCombos: summary.clearedCombos,
          litLevels: summary.litLevels,
          playerLevel: summary.playerLevel,
          unlockedNan: summary.unlockedNan,
        },
        name,
      ).toEqual(expected);
      expect(summary.effectiveCombos.length, `${name} effectiveCombos`).toBe(summary.clearedCombos);
      for (const combo of summary.effectiveCombos) {
        expect(combo.nan).toBeLessThanOrEqual(expected.unlockedNan);
        expect(combo.stars).toBeGreaterThanOrEqual(1);
        expect(combo.stars).toBeLessThanOrEqual(5);
      }
      // 上限保护。
      expect(summary.totalStars).toBeLessThanOrEqual(1215);
      expect(summary.clearedCombos).toBeLessThanOrEqual(243);
      expect(summary.litLevels).toBeLessThanOrEqual(81);
      expect(summary.playerLevel).toBeGreaterThanOrEqual(1);
      expect(summary.playerLevel).toBeLessThanOrEqual(50);
    }
  });

  it('典型进度数值（与客户端一致）', () => {
    // 1 难三档 5★：初入西行 5 + 三难皆明 10 + 地狱初行 10 = 25，称号仍为行脚僧。
    const oneLevel = getRankingSummary(parseSaveV3(rawFromClears([[1, '基础', 5], [1, '困难', 5], [1, '地狱', 5]])).save);
    expect(oneLevel).toMatchObject({ honor: 25, title: '行脚僧', totalStars: 15, clearedCombos: 3, litLevels: 1 });
    // 10 难基础 5★：初入西行 5 + 十难皆明 10 + 无提示通关大师 15 = 30，称号取经人。
    const tenLevelsRaw = rawFromClears(Array.from({ length: 10 }, (_, index) => [index + 1, '基础', 5]));
    const tenLevels = getRankingSummary(parseSaveV3(tenLevelsRaw).save);
    expect(tenLevels).toMatchObject({ honor: 30, title: '取经人', totalStars: 50, clearedCombos: 10, litLevels: 10 });
    // 81 难三档 3★：260 分 → 灵山行者；全 5★ 地狱另加地狱全完美 80 → 340 分。
    const threeStarAll = getRankingSummary(parseSaveV3(allCleared3Raw).save);
    expect(threeStarAll).toMatchObject({ honor: 260, title: '灵山行者', totalStars: 81 * 9, clearedCombos: 243, litLevels: 81 });
    const fiveHellAll = getRankingSummary(parseSaveV3(allCleared5Raw).save);
    expect(fiveHellAll).toMatchObject({ honor: 340, title: '灵山行者', totalStars: 81 * 14, clearedCombos: 243, litLevels: 81 });
    // 只通第 81 难（前缀外）：Everything 归零，不进总榜。
    const only81 = getRankingSummary(parseSaveV3(level81OnlyRaw).save);
    expect(only81).toMatchObject({ honor: 0, title: '行脚僧', totalStars: 0, clearedCombos: 0, litLevels: 0, unlockedNan: 1 });
    // 前 80 难（第 81 难为空）：unlockedNan 仍为 81，第 80 难有效。
    const first80 = getRankingSummary(parseSaveV3(levels1to80Raw).save);
    expect(first80).toMatchObject({ unlockedNan: 81, litLevels: 80, clearedCombos: 80, totalStars: 320 });
    // 乱序档：有效前缀仅第 1 难的两档（9 星），第 3/5 难记录保留但不计入。
    const outOfOrder = getRankingSummary(parseSaveV3(outOfOrderRaw).save);
    expect(outOfOrder).toMatchObject({ honor: 5, totalStars: 9, clearedCombos: 2, litLevels: 1, unlockedNan: 2 });
    // cleared 缺 bestEval：按 3★ 计，成就无 rawPerfect。
    const missingEval = getRankingSummary(parseSaveV3(missingBestEvalRaw).save);
    expect(missingEval).toMatchObject({ honor: 5, totalStars: 6, clearedCombos: 2, litLevels: 1 });
    // bestEval 中未通关组合不参与统计。
    const extraEval = getRankingSummary(parseSaveV3(extraBestEvalRaw).save);
    expect(extraEval).toMatchObject({ honor: 5, totalStars: 4, clearedCombos: 1, litLevels: 1 });
    // 称号阈值与客户端一致。
    for (const honor of [0, 5, 29, 30, 99, 100, 239, 240, 260, 340, 999]) {
      expect(serverTitleForHonor(honor)).toBe(clientTitleForHonor(honor));
    }
  });
});

describe('parseSaveV3 严格校验', () => {
  const base = { schemaVersion: 3 };
  const invalidCases = [
    ['非对象 null', null, /对象/],
    ['非对象 数组', [], /对象/],
    ['非对象 字符串', 'save', /对象/],
    ['缺 schemaVersion', {}, /schemaVersion/],
    ['schemaVersion=2', { schemaVersion: 2 }, /v3/],
    ['schemaVersion="3"', { schemaVersion: '3' }, /v3/],
    ['schemaVersion=4', { schemaVersion: 4 }, /v3/],
    ['exp 负数', { ...base, exp: -1 }, /exp/],
    ['exp 小数', { ...base, exp: 1.5 }, /exp/],
    ['exp 字符串', { ...base, exp: '10' }, /exp/],
    ['exp 超安全整数', { ...base, exp: Number.MAX_SAFE_INTEGER + 1 }, /exp/],
    ['exp NaN', { ...base, exp: Number.NaN }, /exp/],
    ['cleared 数组', { ...base, cleared: [] }, /cleared/],
    ['cleared null', { ...base, cleared: null }, /cleared/],
    ['cleared 难号 0', { ...base, cleared: { '0': ['基础'] } }, /难号/],
    ['cleared 难号 82', { ...base, cleared: { '82': ['基础'] } }, /难号/],
    ['cleared 难号 01', { ...base, cleared: { '01': ['基础'] } }, /难号/],
    ['cleared 难号 abc', { ...base, cleared: { abc: ['基础'] } }, /难号/],
    ['cleared 难号 1.0', { ...base, cleared: { '1.0': ['基础'] } }, /难号/],
    ['cleared 值非数组', { ...base, cleared: { '1': '基础' } }, /数组/],
    ['cleared 非法难度', { ...base, cleared: { '1': ['基础', '噩梦'] } }, /难度/],
    ['cleared 难度非字符串', { ...base, cleared: { '1': [1] } }, /难度/],
    ['bestEval 数组', { ...base, bestEval: [] }, /bestEval/],
    ['bestEval 难号 0', { ...base, bestEval: { '0': { 基础: 5 } } }, /难号/],
    ['bestEval 值非对象', { ...base, bestEval: { '1': [] } }, /bestEval/],
    ['bestEval 非法难度', { ...base, bestEval: { '1': { 噩梦: 5 } } }, /难度/],
    ['bestEval 星数 0', { ...base, bestEval: { '1': { 基础: 0 } } }, /1–5/],
    ['bestEval 星数 6', { ...base, bestEval: { '1': { 基础: 6 } } }, /1–5/],
    ['bestEval 星数 4.5', { ...base, bestEval: { '1': { 基础: 4.5 } } }, /1–5/],
    ['bestEval 星数字符串', { ...base, bestEval: { '1': { 基础: '5' } } }, /1–5/],
    ['inventory null', { ...base, inventory: null }, /inventory/],
    ['inventory 数组', { ...base, inventory: [] }, /inventory/],
    ['lingshi 负数', { ...base, inventory: { lingshi: -1 } }, /lingshi/],
    ['lingshi 小数', { ...base, inventory: { lingshi: 1.5 } }, /lingshi/],
    ['jingwen 字符串', { ...base, inventory: { jingwen: '2' } }, /jingwen/],
    ['jingwen 超安全整数', { ...base, inventory: { jingwen: Number.MAX_SAFE_INTEGER + 1 } }, /jingwen/],
    ['finaleSeen 字符串', { ...base, finaleSeen: 'yes' }, /finaleSeen/],
    ['finaleSeen 数字', { ...base, finaleSeen: 1 }, /finaleSeen/],
  ];

  it.each(invalidCases)('拒绝：%s', (_name, raw, pattern) => {
    const result = parseSaveV3(raw);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(pattern);
  });

  it('接受合法边界并规范化（缺省、去重、未知字段忽略、派生字段重算）', () => {
    // 仅 schemaVersion：其余字段按空档默认。
    const minimal = parseSaveV3({ schemaVersion: 3 });
    expect(minimal.ok).toBe(true);
    expect(minimal.save).toEqual(createEmptySaveV3());

    // 重复难度去重、空数组丢弃、星数边界 1/5、inventory 缺省、未知顶层/嵌套字段忽略。
    const raw = {
      schemaVersion: 3,
      exp: Number.MAX_SAFE_INTEGER,
      playerLevel: 50,
      unlockedNan: 81,
      perfect: [1, 2, 3],
      honor: 999999,
      cleared: { '1': ['地狱', '基础', '基础', '困难', '地狱'], '2': [], '81': ['基础'] },
      bestEval: { '1': { 地狱: 1, 基础: 5, 困难: 4 }, '2': {}, '81': { 基础: 5 }, '3': { 基础: 3 } },
      inventory: { lingshi: 9007199254740991, jingwen: 0, extra: 'ignored' },
      finaleSeen: true,
      updatedAt: 'not-a-date',
      unknownTopLevel: { anything: true },
    };
    const parsed = parseSaveV3(raw);
    expect(parsed.ok).toBe(true);
    const save = parsed.save;
    expect(save.exp).toBe(Number.MAX_SAFE_INTEGER);
    expect(save.playerLevel).toBe(50);
    expect(save.unlockedNan).toBe(2); // 第 1 难有通关，第 2 难为空 → 前缀到 2
    expect(save.cleared).toEqual({ '1': ['基础', '困难', '地狱'], '81': ['基础'] });
    expect(save.bestEval).toEqual({ '1': { 基础: 5, 困难: 4, 地狱: 1 }, '3': { 基础: 3 }, '81': { 基础: 5 } });
    expect(save.inventory).toEqual({ lingshi: 9007199254740991, jingwen: 0 });
    expect(save.finaleSeen).toBe(true);
    expect(save.perfect).toEqual([1]);
    expect(save.honor).toBe(25); // 只有第 1 难前缀内三档有效：初入西行 5 + 三难皆明 10 + 地狱初行 10
    expect(save.updatedAt).toBeNull();
    expect(Object.keys(save)).not.toContain('unknownTopLevel');

    // 伪造派生字段（含类型错误）一律忽略并重算。
    const forged = parseSaveV3({
      schemaVersion: 3,
      exp: 0,
      playerLevel: 'max',
      unlockedNan: -5,
      perfect: 'none',
      honor: { cheated: true },
      cleared: {},
      bestEval: {},
    });
    expect(forged.ok).toBe(true);
    expect(forged.save).toMatchObject({ exp: 0, playerLevel: 1, unlockedNan: 1, perfect: [], honor: 0 });

    // bestEval 允许包含未通关组合（旧迁移存档可能产生），不参与有效统计。
    const withExtraEval = parseSaveV3(extraBestEvalRaw);
    expect(withExtraEval.ok).toBe(true);
    expect(withExtraEval.save.bestEval).toEqual({ '1': { 基础: 4, 地狱: 5 }, '2': { 基础: 5 } });
    expect(withExtraEval.save.cleared).toEqual({ '1': ['基础'] });
  });
});

describe('mergeSavesV3 合并规则（单调、幂等、并集、不累加）', () => {
  const baseSave = saveFromClears(
    [
      [1, '基础', 5],
      [1, '困难', 4],
      [2, '基础', 3],
    ],
    { exp: 100, inventory: { lingshi: 10, jingwen: 2 }, finaleSeen: false, updatedAt: '2026-01-01T00:00:00.000Z' },
  );
  baseSave.bestEval['2'].地狱 = 4; // bestEval 可以含未通关组合（保持合法输入）
  const incomingSave = saveFromClears(
    [
      [1, '困难', 5],
      [1, '地狱', 4],
      [2, '基础', 3],
      [2, '地狱', 2],
      [3, '基础', 2],
    ],
    { exp: 80, inventory: { lingshi: 5, jingwen: 20 }, finaleSeen: true, updatedAt: '2026-02-02T00:00:00.000Z' },
  );

  it('cleared 并集、bestEval 取大、exp/资源取大、finaleSeen 取或，并重算派生字段', () => {
    const baseSnapshot = JSON.parse(JSON.stringify(baseSave));
    const incomingSnapshot = JSON.parse(JSON.stringify(incomingSave));
    const { save: merged, changed } = mergeSavesV3(baseSave, incomingSave);

    expect(changed).toBe(true);
    expect(merged.cleared).toEqual({
      '1': ['基础', '困难', '地狱'],
      '2': ['基础', '地狱'],
      '3': ['基础'],
    });
    expect(merged.bestEval).toEqual({
      '1': { 基础: 5, 困难: 5, 地狱: 4 },
      '2': { 基础: 3, 地狱: 4 },
      '3': { 基础: 2 },
    });
    expect(merged.exp).toBe(100);
    expect(merged.inventory).toEqual({ lingshi: 10, jingwen: 20 });
    expect(merged.finaleSeen).toBe(true);
    expect(merged.updatedAt).toBe(baseSave.updatedAt); // updatedAt 由调用方按服务器时间填写
    // 派生字段重算（与客户端 normalize 一致）。
    expect(merged.playerLevel).toBe(clientLevelFromExp(100));
    expect(merged.unlockedNan).toBe(clientComputeUnlockedNan(merged.cleared));
    expect(merged.perfect).toEqual(clientComputePerfect(merged.cleared));
    expect(merged.honor).toBe(clientAchievementState(clientToAchievementView(merged)).honor);

    // 不修改入参。
    expect(baseSave).toEqual(baseSnapshot);
    expect(incomingSave).toEqual(incomingSnapshot);
  });

  it('满足交换律（按规范内容）、幂等、旧设备迟到不降低进度', () => {
    const { save: ab, changed: changedAb } = mergeSavesV3(baseSave, incomingSave);
    const { save: ba, changed: changedBa } = mergeSavesV3(incomingSave, baseSave);
    expect(changedAb).toBe(true);
    expect(changedBa).toBe(true);
    // 按规范内容对称（updatedAt 由调用方按服务器当前时间维护，不属于合并内容）。
    expect({ ...ab, updatedAt: null }).toEqual({ ...ba, updatedAt: null });

    // 幂等：同一份 incoming 再合并一次不再变化。
    const repeat = mergeSavesV3(ab, incomingSave);
    expect(repeat.changed).toBe(false);
    expect(repeat.save).toEqual(ab);
    expect(mergeSavesV3(ab, ab).changed).toBe(false);

    // 旧设备迟到提交低进度：不降低 exp/star/cleared，不丢并集；若完全被包含则 changed=false。
    const stale = saveFromClears([[1, '基础', 1]], { exp: 1, inventory: { lingshi: 1, jingwen: 1 }, finaleSeen: false });
    const mergedStale = mergeSavesV3(ab, stale);
    expect(mergedStale.changed).toBe(false);
    expect(mergedStale.save).toEqual(ab);

    // 迟到但带有新组合（并集仍增长）：补进并集，已有进度不降。
    const staleWithNewCombo = saveFromClears([[4, '基础', 1]], { exp: 1, inventory: { lingshi: 1, jingwen: 0 } });
    const mergedPartial = mergeSavesV3(ab, staleWithNewCombo);
    expect(mergedPartial.changed).toBe(true);
    expect(mergedPartial.save.exp).toBe(100);
    expect(mergedPartial.save.cleared['4']).toEqual(['基础']);
    expect(mergedPartial.save.cleared['1']).toEqual(['基础', '困难', '地狱']);
    expect(mergedPartial.save.bestEval['1']).toEqual({ 基础: 5, 困难: 5, 地狱: 4 });
    expect(mergedPartial.save.inventory).toEqual({ lingshi: 10, jingwen: 20 });
  });

  it('空档与仅 updatedAt 变化不算改变', () => {
    const empty = createEmptySaveV3();
    expect(mergeSavesV3(baseSave, empty)).toMatchObject({ changed: false });
    expect(mergeSavesV3(baseSave, empty).save).toEqual(baseSave);
    expect(mergeSavesV3(empty, empty).changed).toBe(false);
    const onlyUpdatedAt = { ...baseSave, updatedAt: '2099-12-31T23:59:59.000Z' };
    expect(mergeSavesV3(baseSave, onlyUpdatedAt).changed).toBe(false);
    // 伪造派生字段但不改真实进度：不算改变。
    const forged = { ...baseSave, playerLevel: 50, unlockedNan: 81, perfect: [1, 2, 3], honor: 999999 };
    expect(mergeSavesV3(baseSave, forged).changed).toBe(false);
  });

  it('首次进入有效前缀的乱序组合：并集保留，前缀补齐后成为有效', () => {
    const first = saveFromClears([[1, '基础', 5]]);
    const outOfOrder = saveFromClears([[3, '地狱', 5]]);
    const step1 = mergeSavesV3(first, outOfOrder);
    expect(step1.save.unlockedNan).toBe(2);
    expect(step1.save.cleared).toEqual({ '1': ['基础'], '3': ['地狱'] });
    expect(getEffectiveCombos(step1.save).map((combo) => `${combo.nan}:${combo.difficulty}`)).toEqual(['1:基础']);
    expect(getRankingSummary(step1.save)).toMatchObject({ clearedCombos: 1, totalStars: 5, litLevels: 1 });

    const fillGap = saveFromClears([[2, '基础', 4]]);
    const step2 = mergeSavesV3(step1.save, fillGap);
    expect(step2.changed).toBe(true);
    expect(step2.save.unlockedNan).toBe(4); // 1/2/3 都有通关，第 4 难为空
    expect(getEffectiveCombos(step2.save).map((combo) => `${combo.nan}:${combo.difficulty}`)).toEqual([
      '1:基础',
      '2:基础',
      '3:地狱',
    ]);
    expect(getRankingSummary(step2.save)).toMatchObject({ clearedCombos: 3, totalStars: 14, litLevels: 3 });
  });

  it('缺失 bestEval 的已通关组合按 3★ 计入；低星不会覆盖高星', () => {
    const noEval = { schemaVersion: 3, cleared: { '1': ['基础'] }, exp: 0 };
    const parsedNoEval = parseSaveV3(noEval).save;
    const merged = mergeSavesV3(createEmptySaveV3(), parsedNoEval);
    expect(merged.changed).toBe(true);
    expect(merged.save.bestEval).toEqual({});
    expect(getEffectiveCombos(merged.save)).toEqual([{ nan: 1, difficulty: '基础', stars: DEFAULT_CLEAR_STARS }]);
    expect(getRankingSummary(merged.save)).toMatchObject({ totalStars: 3, clearedCombos: 1, honor: 5 });

    const high = saveFromClears([[1, '基础', 5]]);
    const low = saveFromClears([[1, '基础', 2]]);
    const result = mergeSavesV3(high, low);
    expect(result.changed).toBe(false);
    expect(result.save.bestEval['1'].基础).toBe(5);
  });

  it('只增加 bestEval 星数也算存档改变', () => {
    const before = saveFromClears([[1, '基础', 4]]);
    const after = saveFromClears([[1, '基础', 5]]);
    const merged = mergeSavesV3(before, after);
    expect(merged.changed).toBe(true);
    expect(merged.save.bestEval['1'].基础).toBe(5);
    const summary = getRankingSummary(merged.save);
    expect(summary.totalStars).toBe(5);
    expect(summary.honor).toBe(5);
  });
});
