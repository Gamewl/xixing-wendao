import { describe, expect, it } from 'vitest';
import { SAVE_KEY, SAVE_SCHEMA_VERSION, TREASURES_CONFIG } from '../../../src/config/gameConfig';
import type { Difficulty } from '../../../src/data/types';
import { computeAchievementState, titleForHonor } from '../../../src/domain/achievements';
import {
  applyCombatVictory,
  createInitialSaveV3,
  createInitialSaveV4,
  getClearedDifficultiesV3,
  getLitCountV3,
  getLitCountV4,
  getTitleV3,
  getTitleV4,
  isFirstClear,
  markFinaleSeenV4,
  normalizeSaveV3,
  normalizeSaveV4,
  shouldShowFinaleV4,
  toAchievementView,
  type EvalRecord,
  type SaveDataV4,
  type SaveTreasures,
} from '../../../src/domain/rpg/progress';
import {
  LEGACY_OWNED_TREASURE_IDS,
  legacyOwnedTreasureIds,
} from '../../../src/domain/rpg/treasureDrop';

const CATALOG = TREASURES_CONFIG.treasures;
const CATALOG_ORDER = new Map(CATALOG.map((treasure, index) => [treasure.id, index]));

/** 独立按契约推导的旧档迁移期望：目录中存在且 approved 的旧 9 件（目录顺序）+ loadout 前 3 件。 */
function expectedLegacyTreasures(): SaveTreasures {
  const legacySet = new Set(LEGACY_OWNED_TREASURE_IDS);
  const owned = CATALOG.filter(
    (treasure) => legacySet.has(treasure.id) && treasure.source?.audit === 'approved',
  ).map((treasure) => treasure.id);
  return {
    owned,
    loadout: [owned[0] ?? null, owned[1] ?? null, owned[2] ?? null],
  };
}

/** 按目录顺序排序的期望 owned（宽读清洗对账）。 */
function expectedOwned(rawIds: string[]): string[] {
  const wanted = new Set(rawIds);
  return CATALOG.filter((treasure) => treasure.source?.audit === 'approved' && wanted.has(treasure.id)).map(
    (treasure) => treasure.id,
  );
}

const EMPTY_TREASURES: SaveTreasures = { owned: [], loadout: [null, null, null] };

function emptyTreasures(): SaveTreasures {
  return { owned: [], loadout: [null, null, null] };
}

/** 构造一份已解锁到 throughNan 的 v4 存档（1..throughNan-1 已通基础）；宝物可指定。 */
function unlockedSave(throughNan: number, treasures: SaveTreasures = emptyTreasures()): SaveDataV4 {
  const cleared: Record<string, Difficulty[]> = {};
  const bestEval: Record<string, EvalRecord> = {};
  for (let nan = 1; nan < throughNan; nan += 1) {
    cleared[String(nan)] = ['基础'];
    bestEval[String(nan)] = { 基础: 3 };
  }
  return normalizeSaveV4({
    schemaVersion: 4,
    exp: 100,
    cleared,
    bestEval,
    inventory: { lingshi: 0, jingwen: 0 },
    finaleSeen: false,
    updatedAt: null,
    treasures,
  });
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('存档 v4 结构与读取链（v1/v2/v3 → v4）', () => {
  it('新档 v4：schemaVersion 4、空宝物、不预送；key/schema 常量不变', () => {
    const save = createInitialSaveV4();
    expect(save).toEqual({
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
      treasures: { owned: [], loadout: [null, null, null] },
      updatedAt: null,
    });
    expect(SAVE_KEY).toBe('xixing_wendao_save_v1');
    expect(SAVE_SCHEMA_VERSION).toBe(4);
    expect(createInitialSaveV4().schemaVersion).toBe(SAVE_SCHEMA_VERSION);
    // 新档不预送任何旧版宝物。
    expect(save.treasures.owned).toEqual([]);
    expect(save.treasures.loadout).toEqual([null, null, null]);
  });

  it('v2 旧档迁移 v4：cleared 保留、旧 10 分制折算 5★、旧 9 件 + 默认 loadout', () => {
    const v2 = {
      schemaVersion: 2,
      exp: 150,
      playerLevel: 2,
      unlockedNan: 2,
      cleared: { '1': ['基础', '困难', '地狱'] },
      perfect: [1],
      skills: { 'guanyin-hint': 2, 'staff-strike': 1 },
      equippedSkills: ['guanyin-hint'],
      honor: 25,
      inventory: { lingshi: 14, jingwen: 1 },
      bestScores: { '1': { 基础: 10, 困难: 8, 地狱: 6 } },
      noHintClears: ['1:基础', '1:困难', '1:地狱'],
      rawPerfects: ['1:基础'],
      finaleSeen: false,
      updatedAt: '2026-12-30T00:00:00.000Z',
    };
    const save = normalizeSaveV4(v2);
    expect(save.schemaVersion).toBe(4);
    expect(save.exp).toBe(150);
    expect(save.cleared).toEqual({ '1': ['基础', '困难', '地狱'] });
    expect(save.perfect).toEqual([1]);
    expect(save.inventory).toEqual({ lingshi: 14, jingwen: 1 });
    expect(save.bestEval).toEqual({ '1': { 基础: 5, 困难: 4, 地狱: 3 } });
    expect(save.unlockedNan).toBe(2);
    expect(save.honor).toBe(25); // 初入西行 5 + 三难皆明 10 + 地狱初行 10
    expect(save.finaleSeen).toBe(false);
    expect(save.treasures).toEqual(expectedLegacyTreasures());
    expect(save.updatedAt).toBe('2026-12-30T00:00:00.000Z');
    expect('skills' in save).toBe(false);
    expect('noHintClears' in save).toBe(false);
  });

  it('v1 旧档（360 分制）经 v2 规范化后迁移 v4：进度保留 + 旧 9 件', () => {
    const save = normalizeSaveV4({
      playerLevel: 9,
      exp: 60,
      unlockedNan: 999,
      cleared: { '1': ['基础'], '5': ['基础'] },
      bestScores: { '1': { 基础: 360 }, '5': { 基础: 510 } },
      skills: [],
      inventory: {},
    });
    expect(save.schemaVersion).toBe(4);
    expect(save.bestEval).toEqual({ '1': { 基础: 5 }, '5': { 基础: 5 } });
    expect(save.unlockedNan).toBe(2); // 乱序第 5 难不越级
    expect(save.cleared['5']).toEqual(['基础']); // 记录保留
    expect(save.treasures).toEqual(expectedLegacyTreasures());
  });

  it('v3 旧档迁移 v4：进度原样保留、旧 9 件 owned + 默认 loadout；v3 内嵌 treasures 不采信', () => {
    const legacy = expectedLegacyTreasures();
    const save = normalizeSaveV4({
      schemaVersion: 3,
      exp: 300,
      playerLevel: 50,
      unlockedNan: 81,
      cleared: { '1': ['基础', '基础', '不存在'], '0': ['基础'] },
      bestEval: { '1': { 基础: 99, 困难: -3, 地狱: 2.4 } },
      inventory: { lingshi: -5, jingwen: 3.7 },
      finaleSeen: 'yes',
      updatedAt: '2026-12-31T00:00:00.000Z',
      // v3 存档不应携带宝物语义：即使伪造了 treasures 也按旧档迁移（不预送新宝物、也不采信伪字段）。
      treasures: { owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] },
    });
    expect(save.schemaVersion).toBe(4);
    expect(save.exp).toBe(300);
    expect(save.playerLevel).toBe(4); // exp 300 → Lv.4，由 exp 重算，不信任 50
    expect(save.unlockedNan).toBe(2); // 仅第 1 难有通关
    expect(save.cleared).toEqual({ '1': ['基础'] });
    expect(save.bestEval['1']).toEqual({ 基础: 5, 困难: 1, 地狱: 2 });
    expect(save.inventory).toEqual({ lingshi: 0, jingwen: 3 });
    expect(save.finaleSeen).toBe(false);
    expect(save.updatedAt).toBe('2026-12-31T00:00:00.000Z');
    expect(save.treasures).toEqual(legacy);
    expect(save.treasures.owned).not.toContain('heiying-qiang');
    // 旧 9 件均来自目录且 approved；顺序 = 目录顺序；默认 loadout = 前 3 件。
    expect(legacyOwnedTreasureIds()).toEqual(legacy.owned);
    expect(legacy.owned.length).toBeGreaterThan(0);
    expect(legacy.loadout).toEqual([legacy.owned[0], legacy.owned[1], legacy.owned[2]]);
    expect(legacyOwnedTreasureIds().every((id) => CATALOG.some((t) => t.id === id))).toBe(true);
    expect(legacyOwnedTreasureIds()).not.toContain('heiying-qiang'); // 新档宝物不因旧档迁移预送
  });

  it('v4 清洗幂等；坏档回退新档（空宝物）', () => {
    const save = normalizeSaveV4({
      schemaVersion: 4,
      exp: 300,
      cleared: { '1': ['基础', '基础', '不存在'], '0': ['基础'] },
      bestEval: { '1': { 基础: 99, 困难: -3, 地狱: 2.4 } },
      inventory: { lingshi: -5, jingwen: 3.7 },
      finaleSeen: 'yes',
    });
    expect(save.schemaVersion).toBe(4);
    expect(save.exp).toBe(300);
    expect(save.cleared).toEqual({ '1': ['基础'] });
    expect(save.bestEval['1']).toEqual({ 基础: 5, 困难: 1, 地狱: 2 });
    expect(save.inventory).toEqual({ lingshi: 0, jingwen: 3 });
    expect(save.finaleSeen).toBe(false);
    expect(save.treasures).toEqual(EMPTY_TREASURES);
    expect(normalizeSaveV4(save)).toEqual(save);
    for (const bad of [null, undefined, 42, 'x', [], true]) {
      expect(normalizeSaveV4(bad)).toEqual(createInitialSaveV4());
    }
  });

  it('v4 缺/坏 treasures 宽读：owned=[]、空槽；不白屏、不迁移旧 9 件', () => {
    const base = {
      schemaVersion: 4,
      exp: 120,
      cleared: { '1': ['基础'] },
      bestEval: { '1': { 基础: 4 } },
      inventory: { lingshi: 3, jingwen: 1 },
    };
    const missing = normalizeSaveV4(base);
    expect(missing.treasures).toEqual(EMPTY_TREASURES);
    expect(missing.cleared).toEqual({ '1': ['基础'] });
    expect(missing.exp).toBe(120);

    const badValues: unknown[] = [
      null,
      'bad',
      42,
      [],
      { owned: 'not-array', loadout: 'not-array' },
      { owned: 7, loadout: { 0: 'zhaoyao-jing' } },
      { owned: [1, null, { id: 'zhaoyao-jing' }], loadout: [1, 2, { id: 'zhaoyao-jing' }] },
    ];
    for (const treasures of badValues) {
      const save = normalizeSaveV4({ ...base, treasures });
      expect(save.treasures, JSON.stringify(treasures)).toEqual(EMPTY_TREASURES);
      expect(save.schemaVersion).toBe(4);
    }
  });

  it('v4 宝物清洗：未知/未批准/重复/未拥有清除，目录稳定顺序；loadout 原位保槽（不压缩）', () => {
    // 用目录里真实存在且 approved 的两件（zy 在前，jg 在后，顺序按目录）验证稳定顺序与 loadout 清洗。
    const ownedRaw = ['zhaoyao-jing', 'unknown-treasure', 'jingang-zhuo', 'zhaoyao-jing', 'bad', 5, null];
    const expectedOwnedIds = expectedOwned(ownedRaw.filter((x): x is string => typeof x === 'string'));
    expect(expectedOwnedIds.length).toBeGreaterThanOrEqual(2);
    const [first, second] = expectedOwnedIds;
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    const firstId = first!;
    const secondId = second!;

    const save = normalizeSaveV4({
      schemaVersion: 4,
      exp: 10,
      cleared: { '1': ['基础'] },
      treasures: {
        owned: ownedRaw,
        // 槽 0 unknown → null；槽 1 second 有效保留；槽 2 second 重复 → null；槽 3+ 忽略。
        loadout: ['unknown-treasure', secondId, secondId, firstId, 'jingang-zhuo', null, null],
      },
    });
    expect(save.treasures.owned).toEqual(expectedOwnedIds);
    // 原位保槽：unknown/重复只清本槽，不前移；超 3 槽忽略。
    expect(save.treasures.loadout).toEqual([null, secondId, null]);
    expect(save.treasures.loadout).toHaveLength(3);

    // 原位保槽：空洞不被压缩/前移；未拥有与未知项只清本槽。
    const gapped = normalizeSaveV4({
      schemaVersion: 4,
      exp: 10,
      treasures: { owned: ownedRaw, loadout: [firstId, 'unknown-treasure', secondId] },
    });
    expect(gapped.treasures.loadout).toEqual([firstId, null, secondId]);
    // 槽位顺序保持（[second, first] 不因目录顺序被重排）。
    const swapped = normalizeSaveV4({
      schemaVersion: 4,
      exp: 10,
      treasures: { owned: ownedRaw, loadout: [secondId, firstId, null] },
    });
    expect(swapped.treasures.loadout).toEqual([secondId, firstId, null]);
    // 不足 3 槽补 null；非数组全空。
    expect(
      normalizeSaveV4({ schemaVersion: 4, treasures: { owned: ownedRaw, loadout: [firstId] } }).treasures.loadout,
    ).toEqual([firstId, null, null]);
    expect(
      normalizeSaveV4({ schemaVersion: 4, treasures: { owned: ownedRaw, loadout: 'bad' } }).treasures.loadout,
    ).toEqual([null, null, null]);
    // 顺序与目录稳定：owned 的下标递增。
    const indexes = save.treasures.owned.map((id) => CATALOG_ORDER.get(id) ?? -1);
    expect(indexes.every((index) => index >= 0)).toBe(true);
    expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
    expect(normalizeSaveV4(save)).toEqual(save);
  });

  it('v4 未拥有/未知 loadout 清空：owned 为空时 loadout 全空', () => {
    const save = normalizeSaveV4({
      schemaVersion: 4,
      exp: 0,
      treasures: {
        owned: ['unknown-id'],
        loadout: ['zhaoyao-jing', 'unknown-id', 'jingang-zhuo'],
      },
    });
    expect(save.treasures).toEqual(EMPTY_TREASURES);
    expect(save.treasures.loadout).toEqual([null, null, null]);
  });

  it('V3 旧名保留为 V4 委托别名（旧场景/旧夹具无需改 import）', () => {
    expect(createInitialSaveV3).toBe(createInitialSaveV4);
    expect(normalizeSaveV3).toBe(normalizeSaveV4);
    const migrated = normalizeSaveV3({ schemaVersion: 3, exp: 40, cleared: { '1': ['基础'] } });
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.treasures).toEqual(expectedLegacyTreasures());
    expect(getLitCountV3(migrated)).toBe(1);
    expect(getLitCountV4(migrated)).toBe(1);
    expect(getClearedDifficultiesV3(migrated, 1)).toEqual(['基础']);
    expect(getTitleV3(migrated)).toBe(titleForHonor(migrated.honor));
    expect(getTitleV4(migrated)).toBe(getTitleV3(migrated));
  });
});

describe('成就/荣誉/称号不读宝物', () => {
  it('toAchievementView / 成就状态 / 称号 / 点亮数与宝物无关', () => {
    const progressOnly = unlockedSave(12);
    const withTreasures = normalizeSaveV4({
      ...progressOnly,
      treasures: {
        owned: [...expectedLegacyTreasures().owned, 'heiying-qiang'],
        loadout: ['heiying-qiang', 'zhaoyao-jing', 'jingang-zhuo'],
      },
    });
    expect(withTreasures.treasures.owned.length).toBeGreaterThan(3);

    const viewPlain = toAchievementView(progressOnly);
    const viewTreasures = toAchievementView(withTreasures);
    expect(viewTreasures).toEqual(viewPlain);
    // v2 成就视图不带任何宝物字段。
    expect('treasures' in viewTreasures).toBe(false);
    expect(computeAchievementState(viewTreasures)).toEqual(computeAchievementState(viewPlain));
    expect(withTreasures.honor).toBe(progressOnly.honor);
    expect(withTreasures.honor).toBe(computeAchievementState(viewPlain).honor);
    expect(getTitleV4(withTreasures)).toBe(getTitleV4(progressOnly));
    expect(getLitCountV4(withTreasures)).toBe(getLitCountV4(progressOnly));
    expect(withTreasures.playerLevel).toBe(progressOnly.playerLevel);
    expect(withTreasures.unlockedNan).toBe(progressOnly.unlockedNan);
  });

  it('同一场胜利：带合法掉落与不带掉落的进度/奖励完全一致，仅宝物与 treasureDrop 不同', () => {
    const base = unlockedSave(11);
    const noDrop = applyCombatVictory(
      base,
      { nan: 11, difficulty: '基础', stars: 4 },
      new Date('2026-12-30T00:00:00.000Z'),
    );
    const withDrop = applyCombatVictory(
      base,
      { nan: 11, difficulty: '基础', stars: 4, droppedTreasureId: 'heiying-qiang' },
      new Date('2026-12-30T00:00:00.000Z'),
    );
    expect(noDrop.reward.treasureDrop).toBeNull();
    expect(withDrop.reward.treasureDrop).not.toBeNull();
    expect(withDrop.reward).toEqual({ ...noDrop.reward, treasureDrop: withDrop.reward.treasureDrop });

    // 进度字段逐项相同（忽略宝物与 updatedAt）。
    const strip = (save: SaveDataV4) => ({ ...save, treasures: undefined });
    expect(strip(withDrop.save)).toEqual(strip(noDrop.save));
    expect(withDrop.save.honor).toBe(noDrop.save.honor);
    expect(withDrop.reward.newTitle).toBe(noDrop.reward.newTitle);
    expect(withDrop.reward.newAchievements).toEqual(noDrop.reward.newAchievements);
    expect(withDrop.save.treasures).toEqual({
      owned: ['heiying-qiang'],
      loadout: ['heiying-qiang', null, null],
    });
    // 原存档不被修改（纯函数）。
    expect(base.treasures).toEqual(EMPTY_TREASURES);
  });
});

describe('战斗胜利结算（v4）与掉落写入', () => {
  it('基础结算回归：写 cleared/bestEval/经验/灵石/经文、首通奖励与成就；无掉落 treasureDrop=null', () => {
    let save = createInitialSaveV4();
    const first = applyCombatVictory(save, { nan: 1, difficulty: '基础', stars: 5 }, new Date('2026-12-30T00:00:00.000Z'));
    expect(first.reward).toMatchObject({
      stars: 5,
      expGain: 20 + 20, // base 20 ×1.0 + firstClearBonus 20
      lingshiGain: 5,
      jingwenGain: 0,
      firstClear: true,
      levelJustLit: true,
      unlockedNan: 2,
      treasureDrop: null,
    });
    expect(first.reward.newAchievements.map((a) => a.id)).toEqual(['first-light']);
    save = first.save;
    expect(save.bestEval['1']).toEqual({ 基础: 5 });
    expect(save.exp).toBe(40);
    expect(save.treasures).toEqual(EMPTY_TREASURES);
    expect(save.updatedAt).toBe('2026-12-30T00:00:00.000Z');

    const repeat = applyCombatVictory(save, { nan: 1, difficulty: '基础', stars: 3 });
    expect(repeat.reward).toMatchObject({ expGain: 20, lingshiGain: 3, firstClear: false, levelJustLit: false });
    expect(repeat.reward.treasureDrop).toBeNull();
    expect(repeat.save.bestEval['1']).toEqual({ 基础: 5 }); // 最佳不降
    save = repeat.save;

    const hard = applyCombatVictory(save, { nan: 1, difficulty: '困难', stars: 4 });
    expect(hard.reward).toMatchObject({ expGain: Math.ceil(20 * 1.4) + 20, lingshiGain: 4, jingwenGain: 0 });
    save = hard.save;

    const hell = applyCombatVictory(save, { nan: 1, difficulty: '地狱', stars: 3 });
    expect(hell.reward).toMatchObject({ jingwenGain: 1, levelNowPerfect: true, unlockedNan: 2 });
    expect(hell.save.perfect).toEqual([1]);
    expect(hell.save.honor).toBe(25);
    expect(hell.save.treasures).toEqual(EMPTY_TREASURES);

    // 越级结算被拒，且不修改入参/不写任何宝物。
    const before = clone(hell.save);
    expect(() => applyCombatVictory(hell.save, { nan: 3, difficulty: '基础', stars: 5 })).toThrow(/尚未解锁/);
    expect(hell.save).toEqual(before);

    // 第 81 难首次点亮 → finalePending；终章展示后写 finaleSeen（保留宝物）。
    let climb = createInitialSaveV4();
    for (let nan = 1; nan <= 80; nan += 1) {
      climb = applyCombatVictory(climb, { nan, difficulty: '基础', stars: 5 }).save;
    }
    const last = applyCombatVictory(climb, { nan: 81, difficulty: '基础', stars: 5 });
    expect(last.reward.finalePending).toBe(true);
    expect(last.save.finaleSeen).toBe(false);
    expect(shouldShowFinaleV4(last.save)).toBe(true);
    const seen = markFinaleSeenV4(last.save, new Date('2026-12-30T00:00:00.000Z'));
    expect(seen.finaleSeen).toBe(true);
    expect(shouldShowFinaleV4(seen)).toBe(false);
  });

  it('首通判定（写入前）：isFirstClear 与 reward.firstClear 一致；重复通关不再首通', () => {
    const fresh = createInitialSaveV4();
    expect(isFirstClear(fresh, 1, '基础')).toBe(true);
    expect(isFirstClear(fresh, 1, '困难')).toBe(true);
    expect(fresh.cleared).toEqual({}); // 只读

    const first = applyCombatVictory(fresh, { nan: 1, difficulty: '基础', stars: 5 });
    expect(first.reward.firstClear).toBe(true);
    expect(isFirstClear(first.save, 1, '基础')).toBe(false);
    expect(isFirstClear(first.save, 1, '困难')).toBe(true);
    expect(isFirstClear(first.save, 1, '地狱')).toBe(true);

    const repeat = applyCombatVictory(first.save, { nan: 1, difficulty: '基础', stars: 5 });
    expect(repeat.reward.firstClear).toBe(false);
    expect(repeat.reward.levelJustLit).toBe(false);
    expect(repeat.reward.treasureDrop).toBeNull();
    // 掉落判定（锚点/权重/首通保底）在场景层完成；结算层只做 validateDropCandidate 再校验。
  });

  it('合法掉落：同一次写入 owned + 自动入第 1 槽，返回 treasureDrop 详情（首通）', () => {
    const base = unlockedSave(11);
    const snapshot = clone(base);
    const outcome = applyCombatVictory(
      base,
      { nan: 11, difficulty: '基础', stars: 5, droppedTreasureId: 'heiying-qiang' },
      new Date('2026-12-30T12:00:00.000Z'),
    );
    expect(outcome.reward.firstClear).toBe(true);
    expect(outcome.reward.treasureDrop).toMatchObject({
      id: 'heiying-qiang',
      name: '黑缨枪',
      rarity: 'common',
      stars: 1,
      autoCarried: true,
      slotIndex: 0,
      ownedCount: 1,
      firstClear: true,
    });
    expect(outcome.reward.treasureDrop!.sourceLine).toContain('第 11 难');
    expect(outcome.reward.treasureDrop!.sourceLine).toContain('黑熊精');
    expect(outcome.save.treasures).toEqual({
      owned: ['heiying-qiang'],
      loadout: ['heiying-qiang', null, null],
    });
    expect(outcome.save.cleared['11']).toEqual(['基础']);
    expect(outcome.save.updatedAt).toBe('2026-12-30T12:00:00.000Z');
    expect(outcome.save.honor).toBeGreaterThanOrEqual(0);
    // 原存档不变（纯函数，失败/逃跑不调用即零写入）。
    expect(base).toEqual(snapshot);
  });

  it('自动携带：依次填入第 2、第 3 槽；三槽已满时新获得只入库不替换', () => {
    // 第 2 槽：第 28 难基础（火尖枪 fine，基础权重 25 > 0）。
    const beforeSecond = unlockedSave(28, { owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] });
    const second = applyCombatVictory(beforeSecond, {
      nan: 28,
      difficulty: '基础',
      stars: 4,
      droppedTreasureId: 'huojian-qiang',
    });
    expect(second.reward.treasureDrop).toMatchObject({
      id: 'huojian-qiang',
      name: '火尖枪',
      rarity: 'fine',
      stars: 2,
      autoCarried: true,
      slotIndex: 1,
      ownedCount: 2,
      firstClear: true,
    });
    expect(second.save.treasures.loadout).toEqual(['heiying-qiang', 'huojian-qiang', null]);
    expect(second.save.treasures.owned).toEqual(['heiying-qiang', 'huojian-qiang']);

    // 第 3 槽：第 39 难地狱（金刚琢 legendary，仅地狱有权重 15）。
    const beforeThird = unlockedSave(39, {
      owned: ['heiying-qiang', 'huojian-qiang'],
      loadout: ['heiying-qiang', 'huojian-qiang', null],
    });
    const third = applyCombatVictory(beforeThird, {
      nan: 39,
      difficulty: '地狱',
      stars: 5,
      droppedTreasureId: 'jingang-zhuo',
    });
    expect(third.reward.firstClear).toBe(true);
    expect(third.reward.treasureDrop).toMatchObject({
      id: 'jingang-zhuo',
      name: '金刚琢',
      rarity: 'legendary',
      stars: 5,
      autoCarried: true,
      slotIndex: 2,
      ownedCount: 3,
      firstClear: true,
    });
    expect(third.save.treasures.loadout).toEqual(['heiying-qiang', 'huojian-qiang', 'jingang-zhuo']);

    // 满 3 槽：第 47 难地狱（芭蕉扇 legendary）只入库、不替换、slotIndex=null。
    const beforeFourth = unlockedSave(47, {
      owned: ['heiying-qiang', 'huojian-qiang', 'jingang-zhuo'],
      loadout: ['heiying-qiang', 'huojian-qiang', 'jingang-zhuo'],
    });
    const fourth = applyCombatVictory(beforeFourth, {
      nan: 47,
      difficulty: '地狱',
      stars: 5,
      droppedTreasureId: 'bajiao-shan',
    });
    expect(fourth.reward.treasureDrop).toMatchObject({
      id: 'bajiao-shan',
      name: '芭蕉扇（铁扇公主）',
      rarity: 'legendary',
      stars: 5,
      autoCarried: false,
      slotIndex: null,
      ownedCount: 4,
      firstClear: true,
    });
    expect(fourth.save.treasures.loadout).toEqual(['heiying-qiang', 'huojian-qiang', 'jingang-zhuo']);
    expect(fourth.save.treasures.owned).toContain('bajiao-shan');
    expect(fourth.save.treasures.owned).toHaveLength(4);
    // 三槽已满提示可由场景用 autoCarried=false/slotIndex=null 判定。
  });

  it('自动携带填入第一个空槽：已有空洞 [null, A, B] 时新宝物入槽 0（原位保槽，不压缩、不替换）', () => {
    const legacy = expectedLegacyTreasures();
    const [legacyA, legacyB] = legacy.owned;
    expect(legacyA).toBeTruthy();
    expect(legacyB).toBeTruthy();
    const base = unlockedSave(28, {
      owned: [legacyA!, legacyB!],
      loadout: [null, legacyA!, legacyB!],
    });
    // 读档保留空洞，不压缩成 [A, B, null]。
    expect(base.treasures.loadout).toEqual([null, legacyA!, legacyB!]);
    const outcome = applyCombatVictory(base, {
      nan: 28,
      difficulty: '基础',
      stars: 4,
      droppedTreasureId: 'huojian-qiang',
    });
    expect(outcome.reward.treasureDrop).toMatchObject({
      id: 'huojian-qiang',
      autoCarried: true,
      slotIndex: 0, // 第一个空槽 = 槽 0
      ownedCount: 3,
      firstClear: true,
    });
    expect(outcome.save.treasures.loadout).toEqual(['huojian-qiang', legacyA!, legacyB!]);
    expect(outcome.save.treasures.owned).toEqual([legacyA!, legacyB!, 'huojian-qiang']);
  });

  it('非法掉落 id 静默忽略（未知/错锚点/权重为 0/未拥有条件不满足/旧版珍藏/空值），进度仍正常写入', () => {
    const cases: { name: string; base: SaveDataV4; nan: number; difficulty: Difficulty; id: string | null | undefined }[] = [
      { name: '未知 id', base: unlockedSave(11), nan: 11, difficulty: '基础', id: 'not-a-treasure' },
      { name: '空字符串', base: unlockedSave(11), nan: 11, difficulty: '基础', id: '' },
      { name: 'null', base: unlockedSave(11), nan: 11, difficulty: '基础', id: null },
      { name: 'undefined', base: unlockedSave(11), nan: 11, difficulty: '基础', id: undefined },
      // 黑缨枪锚点 11；第 12 难基础不在锚点内。
      { name: '锚点不符', base: unlockedSave(12), nan: 12, difficulty: '基础', id: 'heiying-qiang' },
      // 黑缨枪 common：地狱权重为 0。
      { name: '难度权重为 0', base: unlockedSave(11), nan: 11, difficulty: '地狱', id: 'heiying-qiang' },
      // 芭蕉扇 legendary：基础/困难权重为 0。
      { name: 'legendary 基础权重 0', base: unlockedSave(47), nan: 47, difficulty: '基础', id: 'bajiao-shan' },
      // 旧版珍藏照妖镜不可掉落。
      { name: 'legacy 照妖镜不可掉落', base: unlockedSave(45), nan: 45, difficulty: '基础', id: 'zhaoyao-jing' },
      {
        name: '已拥有不重复',
        base: unlockedSave(11, { owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] }),
        nan: 11,
        difficulty: '基础',
        id: 'heiying-qiang',
      },
    ];

    for (const testCase of cases) {
      const before = clone(testCase.base);
      const outcome = applyCombatVictory(
        testCase.base,
        {
          nan: testCase.nan,
          difficulty: testCase.difficulty,
          stars: 5,
          ...(testCase.id !== undefined ? { droppedTreasureId: testCase.id } : {}),
        },
        new Date('2026-12-30T12:00:00.000Z'),
      );
      expect(outcome.reward.treasureDrop, testCase.name).toBeNull();
      expect(outcome.save.treasures, testCase.name).toEqual(testCase.base.treasures);
      // 进度仍正常写入。
      expect(outcome.save.cleared[String(testCase.nan)], testCase.name).toContain(testCase.difficulty);
      expect(outcome.save.exp, testCase.name).toBeGreaterThan(testCase.base.exp);
      expect(testCase.base, `${testCase.name} 不应修改入参`).toEqual(before);
      expect(outcome.save.treasures.owned.filter((id) => id === testCase.id).length, testCase.name).toBeLessThanOrEqual(1);
    }
  });

  it('失败/逃跑路径不调用结算：非法调用抛错且零写入、不赠宝物', () => {
    // applyCombatVictory 只用于胜利结算；失败/逃跑由场景直接返回、不调用本函数。
    // 校验失败（无效难号/难度/未解锁）时抛错且原存档（含宝物/updatedAt）保持零写入。
    const base = unlockedSave(11, { owned: ['zhaoyao-jing'], loadout: ['zhaoyao-jing', null, null] });
    const snapshot = clone(base);
    expect(() =>
      applyCombatVictory(base, { nan: 0, difficulty: '基础', stars: 5, droppedTreasureId: 'heiying-qiang' }),
    ).toThrow(/无效难号/);
    expect(() =>
      applyCombatVictory(base, { nan: 11, difficulty: '噩梦' as Difficulty, stars: 5, droppedTreasureId: 'heiying-qiang' }),
    ).toThrow(/无效难度/);
    expect(() =>
      applyCombatVictory(base, { nan: 12, difficulty: '基础', stars: 5, droppedTreasureId: 'heiying-qiang' }),
    ).toThrow(/尚未解锁/);
    expect(base).toEqual(snapshot);
    expect(base.treasures).toEqual({ owned: ['zhaoyao-jing'], loadout: ['zhaoyao-jing', null, null] });
    expect(base.updatedAt).toBeNull();
  });
});
