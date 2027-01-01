/**
 * 服务端进度规则（server/progress.mjs）与客户端 TS 规则对账 + 严格校验 + 合并（V2.4 存档 v4）。
 * 直接 import 客户端模块：normalizeSaveV4 / toAchievementView / computeAchievementState / getLitCount /
 * levelFromExp / expForLevel 等，确保「客户端规则变化不失真」。
 *
 * 覆盖：
 *  - v4 读写/派生与客户端 normalizeSaveV4 完全一致（含旧 9 件迁移、宽读清洗）；
 *  - parseSaveV4 严格进度校验 + treasures 结构校验/宽读清洗 + 旧客户端 v3 兼容；
 *  - mergeSavesV4：进度旧规则 + owned 并集 + loadout 按较新有效 updatedAt 再清洗 + 旧客户端保护；
 *  - 排行/成就/荣誉/称号不受宝物影响。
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
  createEmptySaveV4,
  expForLevel as serverExpForLevel,
  getEffectiveCombos,
  getLitCount as serverGetLitCount,
  getRankingSummary,
  isDifficultyCleared as serverIsDifficultyCleared,
  legacyOwnedTreasureIds,
  levelFromExp as serverLevelFromExp,
  mergeSavesV3,
  mergeSavesV4,
  parseSaveV3,
  parseSaveV4,
  titleForHonor as serverTitleForHonor,
  toAchievementView as serverToAchievementView,
} from '../../server/progress.mjs';
import {
  applyCombatVictory,
  createInitialSaveV4,
  getLitCountV4,
  normalizeSaveV4,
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
import { legacyTreasureExpectation, legacyV3SaveFromClears, saveFromClears } from './helpers.mjs';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);
const LEGACY = legacyTreasureExpectation();
const LEGACY_OWNED = LEGACY.owned;
const LEGACY_LOADOUT = LEGACY.loadout;

/** 构造原始 v4 存档（可故意伪造派生字段）；treasures 默认空宝物。 */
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
    schemaVersion: 4,
    exp: 0,
    playerLevel: 1,
    unlockedNan: 1,
    cleared,
    perfect: [],
    honor: 0,
    inventory: { lingshi: 0, jingwen: 0 },
    bestEval,
    finaleSeen: false,
    treasures: { owned: [], loadout: [null, null, null] },
    updatedAt: null,
    ...extra,
  };
}

/** 用客户端 applyCombatVictory 真实打出一份 v4 进度（验证真实游戏产出的存档）。 */
function buildPlaythroughRaw() {
  let save = createInitialSaveV4();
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
    // 全通关 + 部分宝物：宝物不影响任何进度派生/排行统计。
    treasures: { owned: [LEGACY_OWNED[0], LEGACY_OWNED[1], 'heiying-qiang'], loadout: [LEGACY_OWNED[1], null, null] },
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
const outOfOrderRaw = legacyV3SaveFromClears(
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
const missingBestEvalRaw = legacyV3SaveFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 120 });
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
  ...legacyV3SaveFromClears([[1, '基础', 4]], { exp: 30 }),
  bestEval: { '1': { 基础: 4, 地狱: 5 }, '2': { 基础: 5 } },
};
const level81OnlyRaw = rawFromClears([[81, '基础', 5]], { exp: 10 });
const levels1to80Raw = legacyV3SaveFromClears(
  Array.from({ length: 80 }, (_, index) => [index + 1, '基础', 4]),
  { exp: 4000, updatedAt: new Date(T0 + 9000).toISOString() },
);
const v4MissingTreasuresRaw = (() => {
  const { treasures: _omit, ...rest } = rawFromClears([[1, '基础', 5], [2, '基础', 4]], { exp: 80 });
  return rest;
})();
const v4WideCleanRaw = rawFromClears([[1, '基础', 5]], {
  exp: 40,
  updatedAt: new Date(T0 + 12345).toISOString(),
  treasures: {
    owned: [LEGACY_OWNED[2], 'unknown-treasure', LEGACY_OWNED[2], LEGACY_OWNED[0], 7, null],
    loadout: ['unknown-treasure', LEGACY_OWNED[2], LEGACY_OWNED[0]],
  },
});
const v3EmbeddedTreasuresRaw = legacyV3SaveFromClears([[1, '基础', 5]], {
  exp: 20,
  updatedAt: new Date(T0 + 3333).toISOString(),
  // 旧 v3 客户端不应有宝物语义：即使带 treasures 也忽略，按旧档迁移旧 9 件。
  treasures: { owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] },
});

/** 代表性存档：{ name, raw, treasuresProvided }；v3 旧档预计 treasuresProvided=false。 */
const representatives = [
  { name: '空档 v4', raw: createInitialSaveV4(), treasuresProvided: true },
  { name: '真实游玩（applyCombatVictory 产出 v4，空宝物）', raw: playthroughRaw, treasuresProvided: true },
  { name: 'v4 部分宝物', raw: allCleared5Raw, treasuresProvided: true },
  { name: 'v4 缺 treasures（宽读为空宝物）', raw: v4MissingTreasuresRaw, treasuresProvided: false },
  { name: 'v4 宝物宽读清洗', raw: v4WideCleanRaw, treasuresProvided: true },
  { name: 'v4 伪造派生字段', raw: forgedDerivedRaw, treasuresProvided: true },
  { name: 'v4 仅第 81 难（前缀外）', raw: level81OnlyRaw, treasuresProvided: true },
  { name: 'v3 乱序旧档（迁移旧 9 件；前缀外记录保留但不计入统计）', raw: outOfOrderRaw, treasuresProvided: false },
  { name: 'v4 全 81 难三档 3 星', raw: allCleared3Raw, treasuresProvided: true },
  { name: 'v3 cleared 缺 bestEval（默认 3★）', raw: missingBestEvalRaw, treasuresProvided: false },
  { name: 'v3 bestEval 含未通关组合', raw: extraBestEvalRaw, treasuresProvided: false },
  { name: 'v3 前 80 难（第 81 难为空 → unlockedNan=81）', raw: levels1to80Raw, treasuresProvided: false },
  { name: 'v3 内嵌伪 treasures（忽略并迁移旧 9 件）', raw: v3EmbeddedTreasuresRaw, treasuresProvided: false },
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

describe('v4 存档规范化 / 派生字段 / 成就对账（代表性存档，含旧档迁移）', () => {
  it('parseSaveV4 结果与客户端 normalizeSaveV4 完全一致（派生字段重算、宝物清洗/迁移一致）', () => {
    for (const { name, raw, treasuresProvided } of representatives) {
      const clientSave = normalizeSaveV4(raw);
      const parsed = parseSaveV4(raw);
      expect(parsed.ok, `${name} 应通过严格校验：${parsed.error ?? ''}`).toBe(true);
      expect(parsed.treasuresProvided, `${name} treasuresProvided`).toBe(treasuresProvided);
      const serverSave = parsed.save;
      expect(serverSave.schemaVersion, `${name} schemaVersion`).toBe(4);
      expect({ ...serverSave, updatedAt: null }, name).toEqual({ ...clientSave, updatedAt: null });
      expect(serverSave.treasures, `${name} treasures（与客户端清洗/迁移一致）`).toEqual(clientSave.treasures);
      // 派生字段必须由规则重算，而不是照抄输入。
      expect(serverSave.playerLevel, `${name} playerLevel`).toBe(clientLevelFromExp(clientSave.exp));
      expect(serverSave.unlockedNan, `${name} unlockedNan`).toBe(clientComputeUnlockedNan(clientSave.cleared));
      expect(serverSave.perfect, `${name} perfect`).toEqual(clientComputePerfect(clientSave.cleared));
      expect(serverSave.honor, `${name} honor`).toBe(clientAchievementState(clientToAchievementView(clientSave)).honor);
    }
  });

  it('旧档迁移：v3 迁移旧 9 件 owned + 默认 loadout（目录顺序前 3 件）；v4 缺/坏 treasures 宽读为空；新档不预送', () => {
    // 新档 v4：空宝物。
    expect(createEmptySaveV4().treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(createEmptySaveV3()).toEqual(createEmptySaveV4()); // 旧名兼容别名 → v4 空档
    expect(createEmptySaveV4().schemaVersion).toBe(4);

    // v3 旧档（含 v3 → 4 的 progress 保留 + 旧 9 件）。
    for (const raw of [outOfOrderRaw, missingBestEvalRaw, levels1to80Raw, v3EmbeddedTreasuresRaw]) {
      const parsed = parseSaveV4(raw);
      expect(parsed.ok).toBe(true);
      expect(parsed.treasuresProvided).toBe(false);
      expect(parsed.save.treasures).toEqual(LEGACY);
      expect(parsed.save.treasures.owned).toEqual(LEGACY_OWNED);
      expect(parsed.save.treasures.owned).toHaveLength(9);
      expect(parsed.save.treasures.loadout).toEqual(LEGACY_LOADOUT);
    }
    expect(legacyOwnedTreasureIds()).toEqual(LEGACY_OWNED);
    expect(LEGACY_OWNED).not.toContain('heiying-qiang');

    // v4 缺 treasures：空宝物（不迁移旧 9 件），treasuresProvided=false。
    const missing = parseSaveV4(v4MissingTreasuresRaw);
    expect(missing.ok).toBe(true);
    expect(missing.treasuresProvided).toBe(false);
    expect(missing.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(missing.save.cleared).toEqual({ '1': ['基础'], '2': ['基础'] });

    // computeDerived：v4 缺/坏 treasures → 空；v3 旧存储 → 迁移旧 9 件。
    expect(computeDerived({ schemaVersion: 4, exp: 0, cleared: {}, bestEval: {}, inventory: {}, finaleSeen: false }).treasures).toEqual({
      owned: [],
      loadout: [null, null, null],
    });
    expect(
      computeDerived({ schemaVersion: 4, exp: 0, cleared: {}, bestEval: {}, inventory: {}, finaleSeen: false, treasures: 'bad' }).treasures,
    ).toEqual({ owned: [], loadout: [null, null, null] });
    const migrated = computeDerived(outOfOrderRaw);
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.treasures).toEqual(LEGACY);
    expect(migrated.updatedAt).toBe(outOfOrderRaw.updatedAt);
    // 损坏/非对象存储（数组、数字、字符串）按空 v4 处理，不误迁移预送旧 9 件。
    for (const corrupt of [[], 42, 'bad', true]) {
      expect(computeDerived(corrupt)).toEqual(createEmptySaveV4());
    }
  });

  it('回归：schemaVersion < 4 一律忽略内嵌 treasures（computeDerived 与 parseSaveV4 同口径）；schemaVersion 4 才采信', () => {
    // 旧库异常/恶意数据：v3 行内嵌了新版宝物 qixing-jian。
    const embeddedTreasures = { owned: ['qixing-jian'], loadout: ['qixing-jian', null, null] };
    const v3Raw = {
      schemaVersion: 3,
      exp: 60,
      cleared: { '1': ['基础'] },
      bestEval: { '1': { 基础: 5 } },
      inventory: { lingshi: 1, jingwen: 0 },
      finaleSeen: false,
      updatedAt: new Date(T0 + 4444).toISOString(),
      treasures: embeddedTreasures,
    };

    // 1) computeDerived(v3 内嵌) → 忽略内嵌，迁移旧 9 件 + 默认前 3；进度保留。
    const derivedV3 = computeDerived(v3Raw);
    expect(derivedV3.schemaVersion).toBe(4);
    expect(derivedV3.exp).toBe(60);
    expect(derivedV3.cleared).toEqual({ '1': ['基础'] });
    expect(derivedV3.bestEval).toEqual({ '1': { 基础: 5 } });
    expect(derivedV3.updatedAt).toBe(v3Raw.updatedAt);
    expect(derivedV3.treasures).toEqual(LEGACY);
    expect(derivedV3.treasures.owned).toEqual(LEGACY_OWNED);
    expect(derivedV3.treasures.owned).not.toContain('qixing-jian');
    expect(derivedV3.treasures.loadout).toEqual(LEGACY_LOADOUT);

    // 2) parseSaveV4 既有行为不回归：v3 旧客户端（即使内嵌 treasures）→ treasuresProvided=false + 旧 9 件；
    //    与 computeDerived 完全同口径（仅 updatedAt 因旧客户端忽略而不同）。
    const parsedV3 = parseSaveV4(v3Raw);
    expect(parsedV3.ok).toBe(true);
    expect(parsedV3.treasuresProvided).toBe(false);
    expect(parsedV3.save.treasures).toEqual(LEGACY);
    expect(parsedV3.save.treasures.owned).not.toContain('qixing-jian');
    expect({ ...parsedV3.save, updatedAt: null }).toEqual({ ...derivedV3, updatedAt: null });

    // 3) 更早/缺失 schemaVersion 的异常旧数据同样忽略内嵌 treasures。
    for (const legacySchema of [{ schemaVersion: 2 }, { schemaVersion: 1 }, {}, { schemaVersion: '3' }]) {
      const legacyRaw = {
        exp: 10,
        cleared: { '1': ['基础'] },
        bestEval: { '1': { 基础: 5 } },
        inventory: { lingshi: 0, jingwen: 0 },
        finaleSeen: false,
        treasures: embeddedTreasures,
        ...legacySchema,
      };
      const derived = computeDerived(legacyRaw);
      expect(derived.treasures, JSON.stringify(legacySchema)).toEqual(LEGACY);
      expect(derived.treasures.owned, JSON.stringify(legacySchema)).not.toContain('qixing-jian');
      expect(derived.cleared, JSON.stringify(legacySchema)).toEqual({ '1': ['基础'] });
    }

    // 4) 对照：schemaVersion 4 才采信并清洗内嵌 treasures。
    const v4Embedded = { ...v3Raw, schemaVersion: 4 };
    expect(computeDerived(v4Embedded).treasures).toEqual({
      owned: ['qixing-jian'],
      loadout: ['qixing-jian', null, null],
    });
    const parsedV4 = parseSaveV4(v4Embedded);
    expect(parsedV4.ok).toBe(true);
    expect(parsedV4.treasuresProvided).toBe(true);
    expect(parsedV4.save.treasures).toEqual({ owned: ['qixing-jian'], loadout: ['qixing-jian', null, null] });
    expect(parsedV4.save.treasures.owned).not.toEqual(LEGACY_OWNED);
    // v4 缺/坏 treasures 仍为空宝物（不迁移旧 9 件）。
    expect(computeDerived({ ...v3Raw, schemaVersion: 4, treasures: 'bad' }).treasures).toEqual({
      owned: [],
      loadout: [null, null, null],
    });
    expect(computeDerived({ ...v3Raw, schemaVersion: 4, treasures: null }).treasures).toEqual({
      owned: [],
      loadout: [null, null, null],
    });
  });

  it('v4 宝物宽读清洗与客户端一致：未知/重复清除、目录顺序、loadout 原位保槽（仅 owned+approved）', () => {
    const parsed = parseSaveV4(v4WideCleanRaw);
    expect(parsed.ok).toBe(true);
    expect(parsed.treasuresProvided).toBe(true);
    // owned：LEGACY_OWNED[2]／LEGACY_OWNED[0] 有效（目录顺序），unknown/duplicate/非字符串清除。
    const expectedOwned = LEGACY_OWNED.filter((id) => [LEGACY_OWNED[2], LEGACY_OWNED[0]].includes(id));
    expect(parsed.save.treasures.owned).toEqual(expectedOwned);
    // loadout 保槽：槽 0 unknown → null；槽 1 LEGACY_OWNED[2]、槽 2 LEGACY_OWNED[0] 原位保留（不前移）。
    expect(parsed.save.treasures.loadout).toEqual([null, LEGACY_OWNED[2], LEGACY_OWNED[0]]);
    expect(normalizeSaveV4(v4WideCleanRaw).treasures).toEqual(parsed.save.treasures);
  });

  it('toAchievementView / computeAchievementState / getLitCount / 称号与客户端一致（宝物不参与）', () => {
    for (const { name, raw } of representatives) {
      const clientSave = normalizeSaveV4(raw);
      const serverSave = parseSaveV4(raw).save;
      const clientView = clientToAchievementView(clientSave);
      const serverView = serverToAchievementView(serverSave);
      expect({ ...serverView, updatedAt: null }, `${name} toAchievementView`).toEqual({ ...clientView, updatedAt: null });
      expect('treasures' in serverView, `${name} 成就视图不含宝物`).toBe(false);

      const clientState = clientAchievementState(clientView);
      const serverState = serverAchievementState(serverView);
      expect(serverState, `${name} achievement state`).toEqual(clientState);
      expect(serverSave.honor, `${name} honor`).toBe(clientState.honor);
      expect(serverTitleForHonor(serverSave.honor), `${name} title`).toBe(clientTitleForHonor(clientState.honor));

      expect(serverGetLitCount(serverSave.cleared), `${name} getLitCount(cleared)`).toBe(clientGetLitCount(clientView));
      expect(serverGetLitCount(serverSave.cleared), `${name} getLitCountV4`).toBe(getLitCountV4(clientSave));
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

  it('getRankingSummary 与客户端规则逐项对账（不读宝物）', () => {
    for (const { name, raw } of representatives) {
      const clientSave = normalizeSaveV4(raw);
      const serverSave = parseSaveV4(raw).save;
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
      // 榜单输出不携带宝物字段。
      expect('treasures' in summary).toBe(false);
    }
  });

  it('同进度不同宝物：排行/荣誉/称号/成就视图逐项相同', () => {
    const plainRaw = rawFromClears(
      [
        [1, '基础', 5],
        [1, '困难', 4],
        [2, '基础', 3],
      ],
      { exp: 260, inventory: { lingshi: 7, jingwen: 2 } },
    );
    const richRaw = {
      ...plainRaw,
      treasures: {
        owned: [...LEGACY_OWNED, 'heiying-qiang', 'huojian-qiang', 'jingang-zhuo'],
        loadout: ['heiying-qiang', 'huojian-qiang', 'jingang-zhuo'],
      },
    };
    const plain = parseSaveV4(plainRaw).save;
    const rich = parseSaveV4(richRaw).save;
    expect(rich.treasures.owned.length).toBeGreaterThan(plain.treasures.owned.length);
    expect(getRankingSummary(rich)).toEqual(getRankingSummary(plain));
    expect(serverAchievementState(serverToAchievementView(rich))).toEqual(
      serverAchievementState(serverToAchievementView(plain)),
    );
    expect(serverToAchievementView(rich)).toEqual(serverToAchievementView(plain));
    expect(rich.honor).toBe(plain.honor);
    expect(rich.playerLevel).toBe(plain.playerLevel);
  });

  it('典型进度数值（与客户端一致）', () => {
    // 1 难三档 5★：初入西行 5 + 三难皆明 10 + 地狱初行 10 = 25，称号仍为行脚僧。
    const oneLevel = getRankingSummary(parseSaveV4(rawFromClears([[1, '基础', 5], [1, '困难', 5], [1, '地狱', 5]])).save);
    expect(oneLevel).toMatchObject({ honor: 25, title: '行脚僧', totalStars: 15, clearedCombos: 3, litLevels: 1 });
    // 10 难基础 5★：初入西行 5 + 十难皆明 10 + 无提示通关大师 15 = 30，称号取经人。
    const tenLevelsRaw = rawFromClears(Array.from({ length: 10 }, (_, index) => [index + 1, '基础', 5]));
    const tenLevels = getRankingSummary(parseSaveV4(tenLevelsRaw).save);
    expect(tenLevels).toMatchObject({ honor: 30, title: '取经人', totalStars: 50, clearedCombos: 10, litLevels: 10 });
    // 81 难三档 3★：260 分 → 灵山行者；全 5★ 地狱另加地狱全完美 80 → 340 分。
    const threeStarAll = getRankingSummary(parseSaveV4(allCleared3Raw).save);
    expect(threeStarAll).toMatchObject({ honor: 260, title: '灵山行者', totalStars: 81 * 9, clearedCombos: 243, litLevels: 81 });
    const fiveHellAll = getRankingSummary(parseSaveV4(allCleared5Raw).save);
    expect(fiveHellAll).toMatchObject({ honor: 340, title: '灵山行者', totalStars: 81 * 14, clearedCombos: 243, litLevels: 81 });
    // 只通第 81 难（前缀外）：Everything 归零，不进总榜。
    const only81 = getRankingSummary(parseSaveV4(level81OnlyRaw).save);
    expect(only81).toMatchObject({ honor: 0, title: '行脚僧', totalStars: 0, clearedCombos: 0, litLevels: 0, unlockedNan: 1 });
    // 前 80 难（第 81 难为空）：unlockedNan 仍为 81，第 80 难有效。
    const first80 = getRankingSummary(parseSaveV4(levels1to80Raw).save);
    expect(first80).toMatchObject({ unlockedNan: 81, litLevels: 80, clearedCombos: 80, totalStars: 320 });
    // 乱序档：有效前缀仅第 1 难的两档（9 星），第 3/5 难记录保留但不计入。
    const outOfOrder = getRankingSummary(parseSaveV4(outOfOrderRaw).save);
    expect(outOfOrder).toMatchObject({ honor: 5, totalStars: 9, clearedCombos: 2, litLevels: 1, unlockedNan: 2 });
    // cleared 缺 bestEval：按 3★ 计，成就无 rawPerfect。
    const missingEval = getRankingSummary(parseSaveV4(missingBestEvalRaw).save);
    expect(missingEval).toMatchObject({ honor: 5, totalStars: 6, clearedCombos: 2, litLevels: 1 });
    // bestEval 中未通关组合不参与统计。
    const extraEval = getRankingSummary(parseSaveV4(extraBestEvalRaw).save);
    expect(extraEval).toMatchObject({ honor: 5, totalStars: 4, clearedCombos: 1, litLevels: 1 });
    // 称号阈值与客户端一致。
    for (const honor of [0, 5, 29, 30, 99, 100, 239, 240, 260, 340, 999]) {
      expect(serverTitleForHonor(honor)).toBe(clientTitleForHonor(honor));
    }
  });
});

describe('parseSaveV4 严格校验（v4 + 旧客户端 v3 兼容）', () => {
  const base = { schemaVersion: 4 };
  const invalidCases = [
    ['非对象 null', null, /对象/],
    ['非对象 数组', [], /对象/],
    ['非对象 字符串', 'save', /对象/],
    ['缺 schemaVersion', {}, /schemaVersion/],
    ['schemaVersion=2', { schemaVersion: 2 }, /schemaVersion/],
    ['schemaVersion=5', { schemaVersion: 5 }, /schemaVersion/],
    ['schemaVersion="4"', { schemaVersion: '4' }, /schemaVersion/],
    ['schemaVersion="3"', { schemaVersion: '3' }, /schemaVersion/],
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
    // v4 宝物结构校验（容器类型 / 槽位上限）——内部内容仍宽读清洗。
    ['treasures 字符串', { ...base, treasures: 'bad' }, /treasures/],
    ['treasures 数组', { ...base, treasures: [] }, /treasures/],
    ['treasures 数字', { ...base, treasures: 7 }, /treasures/],
    ['treasures.owned 非数组', { ...base, treasures: { owned: 'zhaoyao-jing' } }, /treasures\.owned/],
    ['treasures.owned 对象', { ...base, treasures: { owned: { 0: 'zhaoyao-jing' } } }, /treasures\.owned/],
    ['treasures.loadout 非数组', { ...base, treasures: { owned: [], loadout: 'zhaoyao-jing' } }, /treasures\.loadout/],
    ['treasures.loadout 超 3 槽', { ...base, treasures: { owned: [], loadout: ['a', 'b', 'c', 'd'] } }, /最多 3 个槽位/],
    // 旧客户端 v3 同样严格校验进度字段。
    ['v3 exp 负数', { schemaVersion: 3, exp: -1 }, /exp/],
    ['v3 非法难度', { schemaVersion: 3, cleared: { '1': ['噩梦'] } }, /难度/],
  ];

  it.each(invalidCases)('拒绝：%s', (_name, raw, pattern) => {
    const result = parseSaveV4(raw);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(pattern);
    // 旧包装 parseSaveV3 与 parseSaveV4 等价。
    const legacyName = parseSaveV3(raw);
    expect(legacyName.ok).toBe(false);
    expect(legacyName.error).toMatch(pattern);
  });

  it('接受合法边界并规范化（缺省、去重、未知字段忽略、派生字段重算、宝物宽读清洗）', () => {
    // 仅 schemaVersion=4：其余字段按空档默认，treasures 缺省=空宝物（treasuresProvided=false）。
    const minimal = parseSaveV4({ schemaVersion: 4 });
    expect(minimal.ok).toBe(true);
    expect(minimal.treasuresProvided).toBe(false);
    expect(minimal.save).toEqual(createEmptySaveV4());
    expect(minimal.save.schemaVersion).toBe(4);
    expect(minimal.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });

    // 仅 schemaVersion=3：旧档迁移，旧 9 件 + 默认 loadout；treasuresProvided=false。
    const minimalV3 = parseSaveV4({ schemaVersion: 3 });
    expect(minimalV3.ok).toBe(true);
    expect(minimalV3.treasuresProvided).toBe(false);
    expect(minimalV3.save.schemaVersion).toBe(4);
    expect(minimalV3.save.treasures).toEqual(LEGACY);

    // 重复难度去重、空数组丢弃、星数边界 1/5、inventory 缺省、未知顶层/嵌套字段忽略、宝物宽读清洗。
    const raw = {
      schemaVersion: 4,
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
      treasures: {
        owned: ['unknown-treasure', LEGACY_OWNED[0], LEGACY_OWNED[0], 42, null, LEGACY_OWNED[1]],
        loadout: ['unknown-treasure', LEGACY_OWNED[1], LEGACY_OWNED[1]],
      },
    };
    const parsed = parseSaveV4(raw);
    expect(parsed.ok).toBe(true);
    expect(parsed.treasuresProvided).toBe(true);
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
    expect(save.updatedAt).toBeNull(); // 非法 ISO 忽略
    expect(save.treasures.owned).toEqual(LEGACY_OWNED.slice(0, 2)); // 目录顺序、去重
    // loadout 保槽：槽 0 unknown → null；槽 1 LEGACY_OWNED[1] 保留；槽 2 重复项 → null。
    expect(save.treasures.loadout).toEqual([null, LEGACY_OWNED[1], null]);
    expect(Object.keys(save)).not.toContain('unknownTopLevel');

    // 伪造派生字段（含类型错误）一律忽略并重算。
    const forged = parseSaveV4({
      schemaVersion: 4,
      exp: 0,
      playerLevel: 'max',
      unlockedNan: -5,
      perfect: 'none',
      honor: { cheated: true },
      cleared: {},
      bestEval: {},
      treasures: { owned: 'not-array-but-v4-wide-read-should-reject' },
    });
    // treasures.owned 非数组是结构错误 → 拒绝（不是伪造派生字段）。
    expect(forged.ok).toBe(false);
    expect(forged.error).toMatch(/treasures\.owned/);
    const forgedProgress = parseSaveV4({
      schemaVersion: 4,
      exp: 0,
      playerLevel: 'max',
      unlockedNan: -5,
      perfect: 'none',
      honor: { cheated: true },
      cleared: {},
      bestEval: {},
    });
    expect(forgedProgress.ok).toBe(true);
    expect(forgedProgress.save).toMatchObject({ exp: 0, playerLevel: 1, unlockedNan: 1, perfect: [], honor: 0 });

    // bestEval 允许包含未通关组合（旧迁移存档可能产生），不参与有效统计。
    const withExtraEval = parseSaveV4(extraBestEvalRaw);
    expect(withExtraEval.ok).toBe(true);
    expect(withExtraEval.save.bestEval).toEqual({ '1': { 基础: 4, 地狱: 5 }, '2': { 基础: 5 } });
    expect(withExtraEval.save.cleared).toEqual({ '1': ['基础'] });
    expect(withExtraEval.save.treasures).toEqual(LEGACY); // v3 迁移
  });

  it('updatedAt：v4 仅接受可选合法 ISO（供 loadout 比较）；缺失/非法忽略；v3 旧客户端忽略', () => {
    const iso = new Date(T0 + 123456).toISOString();
    const v4Iso = parseSaveV4(rawFromClears([[1, '基础', 5]], { updatedAt: iso }));
    expect(v4Iso.ok).toBe(true);
    expect(v4Iso.save.updatedAt).toBe(iso);
    expect(v4Iso.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });

    for (const invalid of ['not-a-date', '', 123, null, {}]) {
      const parsed = parseSaveV4(rawFromClears([[1, '基础', 5]], { updatedAt: invalid }));
      expect(parsed.ok).toBe(true);
      expect(parsed.save.updatedAt).toBeNull();
    }

    // v3 旧客户端：updatedAt 一律忽略（服务器仍负责最终写入时间）；内嵌 treasures 不采信。
    const v3 = parseSaveV4(
      legacyV3SaveFromClears([[1, '基础', 5]], {
        updatedAt: iso,
        treasures: { owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] },
      }),
    );
    expect(v3.ok).toBe(true);
    expect(v3.treasuresProvided).toBe(false);
    expect(v3.save.updatedAt).toBeNull();
    expect(v3.save.treasures).toEqual(LEGACY);
  });

  it('treasures 宽读：未知/未批准/重复/未拥有清除；loadout 超 3 有效项截断；null 视为缺省', () => {
    const validOwned = [LEGACY_OWNED[0], LEGACY_OWNED[1]];
    const parsed = parseSaveV4({
      schemaVersion: 4,
      treasures: {
        owned: [...validOwned, 'unknown-id', LEGACY_OWNED[0], LEGACY_OWNED[2]],
        loadout: ['unknown-id', LEGACY_OWNED[2], LEGACY_OWNED[1]],
      },
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.treasuresProvided).toBe(true);
    const expectedOwned = LEGACY_OWNED.filter((id) => [LEGACY_OWNED[0], LEGACY_OWNED[1], LEGACY_OWNED[2]].includes(id));
    expect(parsed.save.treasures.owned).toEqual(expectedOwned);
    // 保槽：槽 0 unknown → null；槽 1/2 原位保留。
    expect(parsed.save.treasures.loadout).toEqual([null, LEGACY_OWNED[2], LEGACY_OWNED[1]]);

    // 直接喂给 computeDerived 的 loadout 超过 3 槽时只认前 3 槽（parseSaveV4 对 >3 槽更严格直接拒绝）。
    const truncated = computeDerived({
      schemaVersion: 4,
      exp: 0,
      cleared: {},
      bestEval: {},
      inventory: {},
      finaleSeen: false,
      treasures: {
        owned: [...expectedOwned, LEGACY_OWNED[2]],
        loadout: [LEGACY_OWNED[0], LEGACY_OWNED[1], LEGACY_OWNED[2], LEGACY_OWNED[0]],
      },
    });
    expect(truncated.treasures.loadout).toEqual([LEGACY_OWNED[0], LEGACY_OWNED[1], LEGACY_OWNED[2]]);
    expect(truncated.treasures.loadout).toHaveLength(3);

    // null → 视为缺省（treasuresProvided=false；合并时保留云端宝物）。
    const nullTreasures = parseSaveV4({ schemaVersion: 4, exp: 10, cleared: { '1': ['基础'] }, treasures: null });
    expect(nullTreasures.ok).toBe(true);
    expect(nullTreasures.treasuresProvided).toBe(false);
    expect(nullTreasures.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });

    // 空对象 → 视为已提供（空宝物，宽读）。
    const emptyObj = parseSaveV4({ schemaVersion: 4, treasures: {} });
    expect(emptyObj.ok).toBe(true);
    expect(emptyObj.treasuresProvided).toBe(true);
    expect(emptyObj.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });
  });
});

describe('mergeSavesV4 进度合并（单调、幂等、并集、不累加；宝物默认空）', () => {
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

  it('cleared 并集、bestEval 取大、exp/资源取大、finaleSeen 取或，并重算派生字段；宝物保持空', () => {
    const baseSnapshot = JSON.parse(JSON.stringify(baseSave));
    const incomingSnapshot = JSON.parse(JSON.stringify(incomingSave));
    const { save: merged, changed } = mergeSavesV4(baseSave, incomingSave);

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
    // 双方皆空宝物 → 合并后仍为空宝物（新档不预送旧 9 件）。
    expect(merged.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(merged.schemaVersion).toBe(4);

    // 不修改入参。
    expect(baseSave).toEqual(baseSnapshot);
    expect(incomingSave).toEqual(incomingSnapshot);
  });

  it('满足交换律（按规范内容）、幂等、旧设备迟到不降低进度', () => {
    const { save: ab, changed: changedAb } = mergeSavesV4(baseSave, incomingSave);
    const { save: ba, changed: changedBa } = mergeSavesV4(incomingSave, baseSave);
    expect(changedAb).toBe(true);
    expect(changedBa).toBe(true);
    // 按规范内容对称（updatedAt 由调用方按服务器当前时间维护，不属于合并内容）。
    expect({ ...ab, updatedAt: null }).toEqual({ ...ba, updatedAt: null });

    // 幂等：同一份 incoming 再合并一次不再变化。
    const repeat = mergeSavesV4(ab, incomingSave);
    expect(repeat.changed).toBe(false);
    expect(repeat.save).toEqual(ab);
    expect(mergeSavesV4(ab, ab).changed).toBe(false);

    // 旧设备迟到提交低进度：不降低 exp/star/cleared，不丢并集；若完全被包含则 changed=false。
    const stale = saveFromClears([[1, '基础', 1]], { exp: 1, inventory: { lingshi: 1, jingwen: 1 }, finaleSeen: false });
    const mergedStale = mergeSavesV4(ab, stale);
    expect(mergedStale.changed).toBe(false);
    expect(mergedStale.save).toEqual(ab);

    // 迟到但带有新组合（并集仍增长）：补进并集，已有进度不降。
    const staleWithNewCombo = saveFromClears([[4, '基础', 1]], { exp: 1, inventory: { lingshi: 1, jingwen: 0 } });
    const mergedPartial = mergeSavesV4(ab, staleWithNewCombo);
    expect(mergedPartial.changed).toBe(true);
    expect(mergedPartial.save.exp).toBe(100);
    expect(mergedPartial.save.cleared['4']).toEqual(['基础']);
    expect(mergedPartial.save.cleared['1']).toEqual(['基础', '困难', '地狱']);
    expect(mergedPartial.save.bestEval['1']).toEqual({ 基础: 5, 困难: 5, 地狱: 4 });
    expect(mergedPartial.save.inventory).toEqual({ lingshi: 10, jingwen: 20 });
  });

  it('空档与仅 updatedAt 变化不算改变；伪造派生字段不算改变', () => {
    const empty = createEmptySaveV4();
    expect(mergeSavesV4(baseSave, empty)).toMatchObject({ changed: false });
    expect(mergeSavesV4(baseSave, empty).save).toEqual(baseSave);
    expect(mergeSavesV4(empty, empty).changed).toBe(false);
    const onlyUpdatedAt = { ...baseSave, updatedAt: '2099-12-31T23:59:59.000Z' };
    expect(mergeSavesV4(baseSave, onlyUpdatedAt).changed).toBe(false);
    // 伪造派生字段但不改真实进度：不算改变。
    const forged = { ...baseSave, playerLevel: 50, unlockedNan: 81, perfect: [1, 2, 3], honor: 999999 };
    expect(mergeSavesV4(baseSave, forged).changed).toBe(false);
    // 旧名 mergeSavesV3 兼容包装（默认合并宝物）。
    expect(mergeSavesV3(baseSave, incomingSave).save).toEqual(mergeSavesV4(baseSave, incomingSave).save);
  });

  it('首次进入有效前缀的乱序组合：并集保留，前缀补齐后成为有效', () => {
    const first = saveFromClears([[1, '基础', 5]]);
    const outOfOrder = saveFromClears([[3, '地狱', 5]]);
    const step1 = mergeSavesV4(first, outOfOrder);
    expect(step1.save.unlockedNan).toBe(2);
    expect(step1.save.cleared).toEqual({ '1': ['基础'], '3': ['地狱'] });
    expect(getEffectiveCombos(step1.save).map((combo) => `${combo.nan}:${combo.difficulty}`)).toEqual(['1:基础']);
    expect(getRankingSummary(step1.save)).toMatchObject({ clearedCombos: 1, totalStars: 5, litLevels: 1 });

    const fillGap = saveFromClears([[2, '基础', 4]]);
    const step2 = mergeSavesV4(step1.save, fillGap);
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
    const noEval = { schemaVersion: 4, cleared: { '1': ['基础'] }, exp: 0 };
    const parsedNoEval = parseSaveV4(noEval).save;
    const merged = mergeSavesV4(createEmptySaveV4(), parsedNoEval);
    expect(merged.changed).toBe(true);
    expect(merged.save.bestEval).toEqual({});
    expect(getEffectiveCombos(merged.save)).toEqual([{ nan: 1, difficulty: '基础', stars: DEFAULT_CLEAR_STARS }]);
    expect(getRankingSummary(merged.save)).toMatchObject({ totalStars: 3, clearedCombos: 1, honor: 5 });

    const high = saveFromClears([[1, '基础', 5]]);
    const low = saveFromClears([[1, '基础', 2]]);
    const result = mergeSavesV4(high, low);
    expect(result.changed).toBe(false);
    expect(result.save.bestEval['1'].基础).toBe(5);
  });

  it('只增加 bestEval 星数也算存档改变', () => {
    const before = saveFromClears([[1, '基础', 4]]);
    const after = saveFromClears([[1, '基础', 5]]);
    const merged = mergeSavesV4(before, after);
    expect(merged.changed).toBe(true);
    expect(merged.save.bestEval['1'].基础).toBe(5);
    const summary = getRankingSummary(merged.save);
    expect(summary.totalStars).toBe(5);
    expect(summary.honor).toBe(5);
  });
});

describe('mergeSavesV4 宝物合并（owned 并集 / loadout 较新有效 / 旧客户端保护）', () => {
  const A = LEGACY_OWNED[0];
  const B = LEGACY_OWNED[1];
  const C = LEGACY_OWNED[2];
  // 新档额外可掉落宝物，用于验证目录顺序并集与旧客户端不误赠。
  const HEI = 'heiying-qiang';

  function saveWith({ owned = [], loadout = [], updatedAt = null, exp = 0, cleared = {}, extra = {} } = {}) {
    // 显式构造 bestEval，避免「cleared 为空时 bestEval: undefined」覆盖掉默认 {}。
    const bestEval = {};
    for (const [nan, diffs] of Object.entries(cleared)) {
      bestEval[String(nan)] = Object.fromEntries(diffs.map((difficulty) => [difficulty, 5]));
    }
    return saveFromClears(
      Object.entries(cleared).flatMap(([nan, diffs]) => diffs.map((difficulty) => [Number(nan), difficulty, 5])),
      {
        exp,
        bestEval,
        updatedAt,
        treasures: { owned, loadout: [loadout[0] ?? null, loadout[1] ?? null, loadout[2] ?? null] },
        ...extra,
      },
    );
  }

  it('owned 并集只增不减（目录稳定顺序、去重、未知清除）；changed 包含宝物变化', () => {
    const current = saveWith({ owned: [A], loadout: [A], updatedAt: '2026-01-01T00:00:00.000Z' });
    const incoming = saveWith({
      owned: [B, 'unknown-id', B],
      loadout: [B],
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
    const { save: merged, changed } = mergeSavesV4(current, incoming);
    expect(changed).toBe(true);
    const expectedOwned = LEGACY_OWNED.filter((id) => [A, B].includes(id));
    expect(merged.treasures.owned).toEqual(expectedOwned);
    // loadout 取较新（incoming）一方 → [B]；B 在并集 owned 中。
    expect(merged.treasures.loadout).toEqual([B, null, null]);
    // 迟到旧设备再提交：只增加 owned 并集，不丢 B；loadout 仍取较新（current 的 updatedAt 若更早则仍 incoming）。
    const stale = saveWith({ owned: [], loadout: [], updatedAt: '2025-12-31T00:00:00.000Z' });
    const second = mergeSavesV4(merged, stale);
    expect(second.changed).toBe(false);
    expect(second.save.treasures.owned).toEqual(expectedOwned);
    // 新宝物并集增长：只改宝物也会 changed=true。
    const withHei = saveWith({ owned: [HEI], loadout: [HEI], updatedAt: '2026-01-03T00:00:00.000Z' });
    const third = mergeSavesV4(merged, withHei);
    expect(third.changed).toBe(true);
    expect(third.save.treasures.owned).toContain(HEI);
    // 目录顺序：旧 9 件在前，新 8 件（含黑缨枪）在后 → [A, B, HEI]。
    expect(third.save.treasures.owned).toEqual([expectedOwned[0], expectedOwned[1], HEI]);
    expect(third.save.treasures.loadout).toEqual([HEI, null, null]);
    // 幂等：再合并同一 incoming 不再改变。
    const fourth = mergeSavesV4(third.save, withHei);
    expect(fourth.changed).toBe(false);
  });

  it('loadout 取双方有效 updatedAt 较新一方：较旧设备不覆盖、较新覆盖、相同保留 current、缺失/非法不抢', () => {
    const current = saveWith({
      owned: [A, B],
      loadout: [A, B],
      updatedAt: '2026-02-01T00:00:00.000Z',
      exp: 100,
      cleared: { '1': ['基础'] },
    });
    // 1) incoming 更旧 → 保留 current loadout，仅并集 owned。
    const older = saveWith({
      owned: [C],
      loadout: [C],
      updatedAt: '2026-01-01T00:00:00.000Z',
      exp: 50,
      cleared: { '2': ['基础'] },
    });
    const m1 = mergeSavesV4(current, older);
    expect(m1.changed).toBe(true);
    expect(m1.save.treasures.owned).toEqual(LEGACY_OWNED.filter((id) => [A, B, C].includes(id)));
    expect(m1.save.treasures.loadout).toEqual([A, B, null]);

    // 2) incoming 更新 → 采用 incoming loadout（再按并集清洗）。
    const newer = saveWith({
      owned: [C, A],
      loadout: [C, A],
      updatedAt: '2026-03-01T00:00:00.000Z',
      exp: 80,
    });
    const m2 = mergeSavesV4(m1.save, newer);
    expect(m2.changed).toBe(true);
    expect(m2.save.treasures.owned).toEqual(LEGACY_OWNED.filter((id) => [A, B, C].includes(id)));
    expect(m2.save.treasures.loadout).toEqual([C, A, null]);

    // 3) updatedAt 相同 → 保留 current。
    const sameTime = saveWith({ owned: [B], loadout: [B], updatedAt: current.updatedAt });
    const m3 = mergeSavesV4(current, sameTime);
    expect(m3.save.treasures.loadout).toEqual([A, B, null]);

    // 4) incoming 缺/非法 updatedAt → 不抢 current 的 loadout，但 owned 仍并集。
    for (const badTime of [null, 'not-a-date', '']) {
      const undated = saveWith({ owned: [C], loadout: [C], updatedAt: badTime });
      const m4 = mergeSavesV4(current, undated);
      expect(m4.changed, `updatedAt=${String(badTime)} 只增加 owned → changed`).toBe(true);
      expect(m4.save.treasures.owned).toEqual(LEGACY_OWNED.filter((id) => [A, B, C].includes(id)));
      expect(m4.save.treasures.loadout).toEqual([A, B, null]);
    }

    // 5) current 没有有效 updatedAt（如新账号空档），incoming 有合法 updatedAt → 采用 incoming loadout。
    const blank = createEmptySaveV4();
    const dated = saveWith({ owned: [C], loadout: [C], updatedAt: '2026-04-01T00:00:00.000Z', exp: 10 });
    const m5 = mergeSavesV4(blank, dated);
    expect(m5.changed).toBe(true);
    expect(m5.save.treasures).toEqual({ owned: [C], loadout: [C, null, null] });

    // 6) 较新一方 loadout 为空（未携带任何宝物）→ 以较新一方为准，旧携带不强行保留。
    const newerEmptyLoadout = saveWith({ owned: [A], loadout: [], updatedAt: '2026-05-01T00:00:00.000Z' });
    const m6 = mergeSavesV4(current, newerEmptyLoadout);
    expect(m6.save.treasures.owned).toEqual(LEGACY_OWNED.filter((id) => [A, B].includes(id)));
    expect(m6.save.treasures.loadout).toEqual([null, null, null]);
  });

  it('loadout 取较新一方后再用并集+目录清洗：非法/未拥有只清本槽（原位保槽）', () => {
    // current 较新，携带 [A,B]；incoming 更旧，owned [C]，loadout 含非法/未知项（宽读后在 parse/computeDerived 清洗）。
    const current = saveWith({ owned: [A, B], loadout: [A, B], updatedAt: '2026-02-01T00:00:00.000Z' });
    // 直接构造 incoming（绕过 parse 的宽读，验证 merge 内部 computeDerived 的清洗）。
    const incomingRaw = {
      schemaVersion: 4,
      exp: 20,
      cleared: {},
      bestEval: {},
      inventory: { lingshi: 0, jingwen: 0 },
      finaleSeen: false,
      updatedAt: '2026-01-01T00:00:00.000Z',
      treasures: { owned: [C, C, 'unknown-id'], loadout: ['unknown-id', C, C] },
    };
    const m1 = mergeSavesV4(current, incomingRaw);
    expect(m1.save.treasures.owned).toEqual(LEGACY_OWNED.filter((id) => [A, B, C].includes(id)));
    expect(m1.save.treasures.loadout).toEqual([A, B, null]);

    // incoming 较新：保槽清洗——槽 0 C 保留、槽 1 unknown → null、槽 2 A 保留（incoming 已拥有 A）；
    // 并集 owned 仍含 current 的 B。若采用压缩语义会得到 [C,A,null]，保槽语义应为 [C,null,A]。
    const newerIncomingRaw = {
      schemaVersion: 4,
      exp: 20,
      cleared: {},
      bestEval: {},
      inventory: { lingshi: 0, jingwen: 0 },
      finaleSeen: false,
      updatedAt: '2026-03-01T00:00:00.000Z',
      treasures: { owned: [C, A], loadout: [C, 'unknown-id', A] },
    };
    const m2 = mergeSavesV4(current, newerIncomingRaw);
    expect(m2.changed).toBe(true);
    expect(m2.save.treasures.owned).toEqual(LEGACY_OWNED.filter((id) => [A, B, C].includes(id)));
    // 未知项清为空洞，C/A 原位保留（不压缩）。
    expect(m2.save.treasures.loadout).toEqual([C, null, A]);
  });

  it('旧客户端 v3 PUT（缺 treasures）：保留 current.treasures（owned/loadout 不清空）；进度仍按旧规则合并', () => {
    const current = saveWith({
      owned: [A, B],
      loadout: [B, A],
      updatedAt: '2026-02-01T00:00:00.000Z',
      exp: 100,
      cleared: { '1': ['基础'] },
    });
    const v3Raw = legacyV3SaveFromClears([[1, '困难', 5], [2, '基础', 4]], {
      exp: 60,
      updatedAt: '2026-04-01T00:00:00.000Z',
    });
    const parsedV3 = parseSaveV4(v3Raw);
    expect(parsedV3.ok).toBe(true);
    expect(parsedV3.treasuresProvided).toBe(false);

    const { save: merged, changed } = mergeSavesV4(current, parsedV3.save, {
      incomingHasTreasures: parsedV3.treasuresProvided,
    });
    expect(changed).toBe(true);
    expect(merged.cleared).toEqual({ '1': ['基础', '困难'], '2': ['基础'] });
    expect(merged.exp).toBe(100); // 取大，不累加
    // 云端宝物保持 current 原样（即使 incoming 的 updatedAt 更新）。
    expect(merged.treasures).toEqual({ owned: [A, B], loadout: [B, A, null] });

    // 进度完全被包含的旧客户端 PUT：changed=false，宝物也不变。
    const containedV3 = parseSaveV4(legacyV3SaveFromClears([[1, '基础', 5]], { exp: 10, updatedAt: '2026-05-01T00:00:00.000Z' }));
    const result = mergeSavesV4(merged, containedV3.save, { incomingHasTreasures: containedV3.treasuresProvided });
    expect(result.changed).toBe(false);
    expect(result.save.treasures).toEqual({ owned: [A, B], loadout: [B, A, null] });
    // 旧名 mergeSavesV3 兼容包装（默认按 V4 合并，带 treasures 时同样处理）。
    expect(mergeSavesV3(current, parsedV3.save, { incomingHasTreasures: false }).save.treasures).toEqual({
      owned: [A, B],
      loadout: [B, A, null],
    });
  });

  it('回归：mergeSavesV4 的 current/incoming 为 v3 内嵌 treasures 时同样按旧 9 件迁移，不采信内嵌宝物', () => {
    const embedded = {
      schemaVersion: 3,
      exp: 40,
      cleared: { '1': ['基础'] },
      bestEval: { '1': { 基础: 5 } },
      inventory: { lingshi: 1, jingwen: 0 },
      finaleSeen: false,
      updatedAt: '2026-01-05T00:00:00.000Z',
      treasures: { owned: ['qixing-jian'], loadout: ['qixing-jian', null, null] },
    };
    const HEI = 'heiying-qiang';

    // A) current 为 v3 内嵌 + incoming 为旧客户端/缺 treasures（incomingHasTreasures=false）：
    //    current 侧迁移旧 9 件；进度照常并集；内嵌 qixing-jian 不被采信。
    const incomingNoTreasures = saveFromClears([[2, '基础', 4]], {
      exp: 60,
      updatedAt: '2026-02-01T00:00:00.000Z',
    });
    const m1 = mergeSavesV4(embedded, incomingNoTreasures, { incomingHasTreasures: false });
    expect(m1.changed).toBe(true);
    expect(m1.save.exp).toBe(60);
    expect(m1.save.cleared).toEqual({ '1': ['基础'], '2': ['基础'] });
    expect(m1.save.treasures).toEqual(LEGACY);
    expect(m1.save.treasures.owned).toEqual(LEGACY_OWNED);
    expect(m1.save.treasures.owned).not.toContain('qixing-jian');
    expect(m1.save.treasures.loadout).toEqual(LEGACY_LOADOUT);

    // B) incoming 为 v3 内嵌（直接 merge，未按 parse 清洗）：incoming 侧同样忽略内嵌、迁移旧 9 件；
    //    incoming updatedAt 较新 → loadout 取迁移后的默认前 3（绝不出现 qixing-jian）。
    const m2 = mergeSavesV4(createEmptySaveV4(), embedded, { incomingHasTreasures: true });
    expect(m2.changed).toBe(true);
    expect(m2.save.exp).toBe(40);
    expect(m2.save.treasures).toEqual(LEGACY);
    expect(m2.save.treasures.owned).not.toContain('qixing-jian');
    expect(m2.save.treasures.loadout).toEqual(LEGACY_LOADOUT);

    // C) current 为 v3 内嵌 + incoming 为 v4 新宝物（较新 updatedAt）：owned 并集 = 旧 9 件 ∪ incoming；
    //    current 内嵌的 qixing-jian 不进入并集；loadout 取 incoming（原位保槽）。
    const incomingV4 = saveFromClears([[1, '基础', 5]], {
      exp: 50,
      updatedAt: '2026-02-02T00:00:00.000Z',
      treasures: { owned: [HEI], loadout: [HEI] },
    });
    const m3 = mergeSavesV4(embedded, incomingV4, { incomingHasTreasures: true });
    expect(m3.changed).toBe(true);
    expect(m3.save.treasures.owned).toEqual([...LEGACY_OWNED, HEI]);
    expect(m3.save.treasures.owned).not.toContain('qixing-jian');
    expect(m3.save.treasures.loadout).toEqual([HEI, null, null]);
    expect(m3.save.exp).toBe(50);

    // D) 幂等：合并结果已是 v4，再与同一 v3 内嵌 incoming（older）合并不再改变，且不复活 qixing-jian。
    const repeat = mergeSavesV4(m3.save, embedded, { incomingHasTreasures: true });
    expect(repeat.changed).toBe(false);
    expect(repeat.save.treasures.owned).not.toContain('qixing-jian');
    expect(repeat.save.treasures.owned).toEqual([...LEGACY_OWNED, HEI]);
  });

  it('旧客户端 PUT 到空账号：不会因迁移而预送旧 9 件；云端保持空宝物', () => {
    const parsedV3 = parseSaveV4(legacyV3SaveFromClears([[1, '基础', 5]], { exp: 40, updatedAt: '2026-04-01T00:00:00.000Z' }));
    expect(parsedV3.ok).toBe(true);
    // 旧客户端 parse 结果本身按旧档迁移展示（含旧 9 件），但合并时 incomingHasTreasures=false 保留云端。
    expect(parsedV3.save.treasures).toEqual(LEGACY);
    const { save: merged, changed } = mergeSavesV4(createEmptySaveV4(), parsedV3.save, {
      incomingHasTreasures: parsedV3.treasuresProvided,
    });
    expect(changed).toBe(true);
    expect(merged.exp).toBe(40);
    expect(merged.cleared).toEqual({ '1': ['基础'] });
    expect(merged.treasures).toEqual({ owned: [], loadout: [null, null, null] });
  });

  it('v4 缺 treasures 的 PUT（旧客户端保护）：保留 current.treasures；带 treasures 的 v4 PUT 正常合并', () => {
    const current = saveWith({
      owned: [A, B],
      loadout: [B, A],
      updatedAt: '2026-02-01T00:00:00.000Z',
      exp: 100,
      cleared: { '1': ['基础'] },
    });
    const missingParsed = parseSaveV4({
      schemaVersion: 4,
      exp: 120,
      cleared: { '1': ['基础'], '2': ['基础'] },
      bestEval: { '1': { 基础: 5 }, '2': { 基础: 5 } },
      inventory: { lingshi: 0, jingwen: 0 },
      finaleSeen: false,
    });
    expect(missingParsed.ok).toBe(true);
    expect(missingParsed.treasuresProvided).toBe(false);
    const missingMerged = mergeSavesV4(current, missingParsed.save, {
      incomingHasTreasures: missingParsed.treasuresProvided,
    });
    expect(missingMerged.changed).toBe(true);
    expect(missingMerged.save.exp).toBe(120);
    expect(missingMerged.save.treasures).toEqual({ owned: [A, B], loadout: [B, A, null] });

    // 带 treasures 的 v4 PUT：owned 并集 + 较新 loadout。
    const withTreasuresRaw = rawFromClears([[1, '基础', 5]], {
      exp: 50,
      updatedAt: '2026-06-01T00:00:00.000Z',
      treasures: { owned: [C, B], loadout: [C, B] },
    });
    const withParsed = parseSaveV4(withTreasuresRaw);
    expect(withParsed.treasuresProvided).toBe(true);
    const merged = mergeSavesV4(current, withParsed.save, { incomingHasTreasures: withParsed.treasuresProvided });
    expect(merged.changed).toBe(true);
    expect(merged.save.treasures.owned).toEqual(LEGACY_OWNED.filter((id) => [A, B, C].includes(id)));
    expect(merged.save.treasures.loadout).toEqual([C, B, null]);
    // 新获得但未携带的 owned 也保留：incoming owned [C, B] + current [A, B] → 并集三件。
    expect(merged.save.exp).toBe(100);
  });

  it('纯宝物变化（仅 loadout 改变）也计入 changed；幂等重复提交不再改变', () => {
    const current = saveWith({
      owned: [A, B],
      loadout: [A, B],
      updatedAt: '2026-02-01T00:00:00.000Z',
      exp: 100,
      cleared: { '1': ['基础'] },
    });
    const incoming = saveWith({
      owned: [A, B],
      loadout: [B],
      updatedAt: '2026-03-01T00:00:00.000Z',
      exp: 100,
      cleared: { '1': ['基础'] },
    });
    const first = mergeSavesV4(current, incoming);
    expect(first.changed).toBe(true);
    expect(first.save.exp).toBe(100);
    expect(first.save.cleared).toEqual({ '1': ['基础'] });
    expect(first.save.treasures.loadout).toEqual([B, null, null]);
    const repeat = mergeSavesV4(first.save, incoming);
    expect(repeat.changed).toBe(false);
    expect(repeat.save.treasures.loadout).toEqual([B, null, null]);
  });
});
