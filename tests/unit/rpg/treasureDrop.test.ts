import { describe, expect, it } from 'vitest';
import type { Difficulty } from '../../../src/data/types';
import type {
  TreasureDef,
  TreasureDropRules,
  TreasureRarity,
  TreasureStats,
} from '../../../src/config/gameConfig';
import { TREASURE_DROP_RULES_CONFIG, TREASURES_CONFIG } from '../../../src/config/gameConfig';
import {
  applyTreasureStatsToUnits,
  candidateTreasuresFor,
  carriedTreasureIds,
  defaultLegacyLoadout,
  grantTreasureToState,
  isApprovedTreasure,
  isCollectibleTreasure,
  isDroppableTreasure,
  isTreasureEligibleAt,
  LEGACY_OWNED_TREASURE_IDS,
  legacyOwnedTreasureIds,
  normalizeOwnedTreasures,
  normalizeTreasureLoadout,
  rollTreasureDrop,
  sumTreasureStats,
  validateDropCandidate,
} from '../../../src/domain/rpg/treasureDrop';
import { TREASURE_RARITY_ORDER } from '../../../src/domain/rpg/treasureMeta';
import { seededRng } from '../../helpers/rng';

const RULES: TreasureDropRules = TREASURE_DROP_RULES_CONFIG;
const DIFFICULTIES: readonly Difficulty[] = ['基础', '困难', '地狱'];

const SOURCE: TreasureDef['source'] = {
  originalOwner: '测试原主',
  originChapter: '第一回 测试来历',
  encounterChapter: '第二回 测试遭遇',
  edition: '测试底本',
  quote: '测试逐字原文',
  appearance: '测试外观',
  originalFunction: '测试原始功用',
  gameMechanism: '测试游戏机制',
  audit: 'approved',
};

function makeTreasure(id: string, rarity: TreasureRarity, over: Partial<TreasureDef> = {}): TreasureDef {
  return {
    id,
    name: `宝物-${id}`,
    aliases: [`别名-${id}`],
    rarity,
    holder: 'party',
    usesPerBattle: 1,
    stats: { atkPct: 0.02, defPct: 0, hpPct: 0 },
    description: '测试宝物',
    effect: { kind: 'damage', power: 1 },
    drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 },
    source: SOURCE,
    ...over,
  };
}

function asCandidate(t: TreasureDef): TreasureDef {
  return { ...t, source: { ...t.source, audit: 'candidate' } };
}

function disabledDrop(levels: number[] = [], enemyIds: string[] = []): TreasureDef['drop'] {
  return { enabled: false, levels, enemyIds, weight: 100 };
}

/** 固定随机序列；超出序列后返回 0，并可用 calls() 断言 RNG 消耗次数。 */
function scripted(values: readonly number[]): { rng: () => number; calls: () => number } {
  let index = 0;
  return {
    rng: () => {
      const value = values[index] ?? 0;
      index += 1;
      return value;
    },
    calls: () => index,
  };
}

/** 完整池夹具：与真实目录同为 17 件（凡 3 / 良 3 / 珍 3 / 灵 4 / 极 4），全部锚定第 8 难。 */
const RARITY_COUNT: Record<TreasureRarity, number> = {
  common: 3,
  fine: 3,
  rare: 3,
  epic: 4,
  legendary: 4,
};

function makeFullPoolCatalog(): TreasureDef[] {
  const list: TreasureDef[] = [];
  for (const rarity of TREASURE_RARITY_ORDER) {
    for (let i = 1; i <= RARITY_COUNT[rarity]; i += 1) {
      list.push(makeTreasure(`${rarity}-${i}`, rarity));
    }
  }
  return list;
}

// 完整池在 8 难的合法候选数：基础 9（凡/良/珍）、困难 13（+灵）、地狱 14（良/珍/灵/极，凡品权重为 0）。
const FULL_POOL_SIZE: Record<Difficulty, number> = { 基础: 9, 困难: 13, 地狱: 14 };
const DROP_CHANCE: Record<Difficulty, number> = { 基础: 0.2, 困难: 0.35, 地狱: 0.5 };
const RARITY_SHARE: Record<Difficulty, Record<TreasureRarity, number>> = {
  基础: { common: 0.7, fine: 0.25, rare: 0.05, epic: 0, legendary: 0 },
  困难: { common: 0.2, fine: 0.45, rare: 0.3, epic: 0.05, legendary: 0 },
  地狱: { common: 0, fine: 0.1, rare: 0.35, epic: 0.4, legendary: 0.15 },
};

const STATS_CATALOG: TreasureDef[] = [
  makeTreasure('s1', 'common', { stats: { atkPct: 0.04, defPct: 0.06, hpPct: 0.02 } }),
  makeTreasure('s2', 'fine', { stats: { atkPct: 0.06, defPct: 0.08, hpPct: 0.07 } }),
  makeTreasure('s3', 'rare', { stats: { atkPct: 0.08, defPct: 0.08, hpPct: 0.08 } }),
  makeTreasure('over', 'epic', { stats: { atkPct: 0.09, defPct: 0.2, hpPct: 0.5 } }),
  makeTreasure('negative', 'epic', { stats: { atkPct: -0.05, defPct: 0.02, hpPct: 0 } }),
  asCandidate(makeTreasure('cand-stat', 'rare', { stats: { atkPct: 0.08, defPct: 0.08, hpPct: 0.08 } })),
  makeTreasure('legacy-stat', 'rare', {
    legacy: true,
    drop: disabledDrop(),
    effect: { kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' },
    stats: { atkPct: 0.03, defPct: 0.03, hpPct: 0.03 },
  }),
];

describe('宝物掉落：基础判定与候选池', () => {
  it('isApprovedTreasure / isDroppableTreasure / isCollectibleTreasure 口径', () => {
    const normal = makeTreasure('normal', 'common');
    const legacyFlagOnly = makeTreasure('legacy-flag', 'rare', { legacy: true });
    const legacy = makeTreasure('zhaoyao-jing', 'rare', {
      legacy: true,
      drop: disabledDrop(),
      effect: { kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' },
    });
    const disabled = makeTreasure('disabled', 'rare', { drop: disabledDrop([8], ['测试敌']) });
    const candidate = asCandidate(normal);
    expect(isApprovedTreasure(normal)).toBe(true);
    expect(isDroppableTreasure(normal)).toBe(true);
    expect(isCollectibleTreasure(normal)).toBe(true);
    // legacy 标记与 drop.enabled 任一命中都不可掉落；但作为 approved 条目仍可被拥有/携带
    expect(isApprovedTreasure(legacyFlagOnly)).toBe(true);
    expect(isDroppableTreasure(legacyFlagOnly)).toBe(false);
    expect(isCollectibleTreasure(legacyFlagOnly)).toBe(false);
    expect(isApprovedTreasure(legacy)).toBe(true);
    expect(isDroppableTreasure(legacy)).toBe(false);
    expect(isDroppableTreasure(disabled)).toBe(false);
    expect(isApprovedTreasure(disabled)).toBe(true);
    expect(isApprovedTreasure(candidate)).toBe(false);
    expect(isDroppableTreasure(candidate)).toBe(false);
    expect(isCollectibleTreasure(candidate)).toBe(false);
    expect(isDroppableTreasure(null as never)).toBe(false);
    expect(isCollectibleTreasure({} as never)).toBe(false);
  });

  it('candidateTreasuresFor：锚点 + 难度权重 + 未拥有 + 可掉落过滤，保持目录顺序', () => {
    const catalog: TreasureDef[] = [
      makeTreasure('a', 'common', { drop: { enabled: true, levels: [8, 9], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('b', 'common', { drop: { enabled: true, levels: [9], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('c', 'fine', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('epic8', 'epic', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('legend8', 'legendary', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('legacy', 'rare', { legacy: true, drop: disabledDrop() }),
      asCandidate(makeTreasure('candidate', 'rare', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } })),
      makeTreasure('disabled', 'rare', { drop: disabledDrop([8], ['测试敌']) }),
    ];
    expect(candidateTreasuresFor(8, '基础', [], RULES, catalog).map((t) => t.id)).toEqual(['a', 'c']);
    expect(candidateTreasuresFor(8, '困难', [], RULES, catalog).map((t) => t.id)).toEqual(['a', 'c', 'epic8']);
    expect(candidateTreasuresFor(8, '地狱', [], RULES, catalog).map((t) => t.id)).toEqual(['c', 'epic8', 'legend8']);
    expect(candidateTreasuresFor(9, '基础', [], RULES, catalog).map((t) => t.id)).toEqual(['a', 'b']);
    // 未拥有过滤（不改变目录顺序）
    expect(candidateTreasuresFor(8, '基础', ['a'], RULES, catalog).map((t) => t.id)).toEqual(['c']);
    expect(candidateTreasuresFor(8, '基础', ['a', 'c', 'unknown'], RULES, catalog)).toEqual([]);
    // 非数组 owned / 未知难号 / 空目录 不抛错
    expect(candidateTreasuresFor(8, '基础', 'a' as never, RULES, catalog).map((t) => t.id)).toEqual(['a', 'c']);
    expect(candidateTreasuresFor(999, '基础', [], RULES, catalog)).toEqual([]);
    expect(candidateTreasuresFor(8, '基础', [], RULES, [])).toEqual([]);
  });

  it('isTreasureEligibleAt：锚点 + 该难度该档权重 > 0，不看 owned', () => {
    const catalog: TreasureDef[] = [
      makeTreasure('a', 'common', { drop: { enabled: true, levels: [8, 9], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('b', 'common', { drop: { enabled: true, levels: [9], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('c', 'fine', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('epic8', 'epic', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('legend8', 'legendary', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
      makeTreasure('zero-weight', 'common', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 0 } }),
      makeTreasure('no-enemies', 'common', { drop: { enabled: true, levels: [8], enemyIds: [], weight: 100 } }),
      makeTreasure('legacy', 'rare', { legacy: true, drop: disabledDrop() }),
      makeTreasure('disabled', 'rare', { drop: disabledDrop([8], ['测试敌']) }),
      asCandidate(makeTreasure('candidate', 'rare', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } })),
    ];
    const [a, b, c, epic8, legend8, zeroWeight, noEnemies, legacy, disabled, candidate] = catalog as [
      TreasureDef,
      TreasureDef,
      TreasureDef,
      TreasureDef,
      TreasureDef,
      TreasureDef,
      TreasureDef,
      TreasureDef,
      TreasureDef,
      TreasureDef,
    ];
    expect(isTreasureEligibleAt(a, 8, '基础', RULES)).toBe(true);
    expect(isTreasureEligibleAt(a, 9, '基础', RULES)).toBe(true);
    expect(isTreasureEligibleAt(b, 8, '基础', RULES)).toBe(false);
    expect(isTreasureEligibleAt(c, 8, '基础', RULES)).toBe(true);
    expect(isTreasureEligibleAt(epic8, 8, '基础', RULES)).toBe(false);
    expect(isTreasureEligibleAt(epic8, 8, '困难', RULES)).toBe(true);
    expect(isTreasureEligibleAt(epic8, 8, '地狱', RULES)).toBe(true);
    expect(isTreasureEligibleAt(legend8, 8, '困难', RULES)).toBe(false);
    expect(isTreasureEligibleAt(legend8, 8, '地狱', RULES)).toBe(true);
    // 凡品在地狱权重为 0 → 不具备资格
    expect(isTreasureEligibleAt(a, 8, '地狱', RULES)).toBe(false);
    // 权重非正 / enemyIds 空 / legacy / 未启用 / 未批准 都不合法
    expect(isTreasureEligibleAt(zeroWeight, 8, '基础', RULES)).toBe(false);
    expect(isTreasureEligibleAt(noEnemies, 8, '基础', RULES)).toBe(false);
    expect(isTreasureEligibleAt(legacy, 8, '地狱', RULES)).toBe(false);
    expect(isTreasureEligibleAt(disabled, 8, '基础', RULES)).toBe(false);
    expect(isTreasureEligibleAt(candidate, 8, '基础', RULES)).toBe(false);
    // 自定义规则：把基础 fine 权重清零 → 不再有资格
    const noFineAtBase: TreasureDropRules = {
      ...RULES,
      rarityWeights: {
        ...RULES.rarityWeights,
        基础: { ...RULES.rarityWeights.基础, fine: 0 },
      },
    };
    expect(isTreasureEligibleAt(c, 8, '基础', noFineAtBase)).toBe(false);
  });
});

describe('宝物掉落：固定 RNG 精确权重', () => {
  it('概率判定边界：基础 0.20 / 困难 0.35 / 地狱 0.50；未中时只消耗 1 次 RNG', () => {
    const catalog = makeFullPoolCatalog();
    const roll = (difficulty: Difficulty, values: number[], firstClear = false) => {
      const tracker = scripted(values);
      const outcome = rollTreasureDrop({
        nan: 8,
        difficulty,
        firstClear,
        owned: [],
        catalog,
        rules: RULES,
        rng: tracker.rng,
      });
      return { outcome, calls: tracker.calls() };
    };
    for (const [difficulty, chance] of [
      ['基础', 0.2],
      ['困难', 0.35],
      ['地狱', 0.5],
    ] as const) {
      // 恰好等于概率 → 未中（区间左闭右开）
      const miss = roll(difficulty, [chance]);
      expect(miss.outcome).toEqual({
        treasure: null,
        rarity: null,
        poolSize: FULL_POOL_SIZE[difficulty],
        reason: 'chance-miss',
      });
      expect(miss.calls).toBe(1);
      // 略小于概率 → 继续抽档位与同档权重，共消耗 3 次 RNG
      const hit = roll(difficulty, [chance - 0.000001, 0, 0]);
      expect(hit.outcome.reason).toBe('dropped');
      expect(hit.outcome.treasure).not.toBeNull();
      expect(hit.outcome.poolSize).toBe(FULL_POOL_SIZE[difficulty]);
      expect(hit.calls).toBe(3);
      // rng 返回 1（越界值）也按未中处理，不抛错
      expect(roll(difficulty, [1]).outcome.reason).toBe('chance-miss');
    }
  });

  it('首通保底：跳过概率判定必掉（即使 rng=0.999999），只消耗档位+同档 2 次 RNG', () => {
    const catalog = makeFullPoolCatalog();
    const tracker = scripted([0.999999, 0.999999]);
    const outcome = rollTreasureDrop({
      nan: 8,
      difficulty: '基础',
      firstClear: true,
      owned: [],
      catalog,
      rules: RULES,
      rng: tracker.rng,
    });
    expect(outcome.reason).toBe('dropped');
    expect(outcome.treasure).not.toBeNull();
    expect(tracker.calls()).toBe(2);
    // 首通且池空 → 仍为无候选（不补发、不跨池借调）
    const emptyTracker = scripted([0]);
    const empty = rollTreasureDrop({
      nan: 7,
      difficulty: '基础',
      firstClear: true,
      owned: [],
      catalog,
      rules: RULES,
      rng: emptyTracker.rng,
    });
    expect(empty).toEqual({ treasure: null, rarity: null, poolSize: 0, reason: 'no-candidates' });
    expect(emptyTracker.calls()).toBe(0);
  });

  it('firstClearGuarantee 开关语义：关闭时首通仍掷概率；开启时非首通仍掷概率', () => {
    const catalog = makeFullPoolCatalog();
    const noGuarantee: TreasureDropRules = { ...RULES, firstClearGuarantee: false };
    const missFirst = rollTreasureDrop({
      nan: 8,
      difficulty: '基础',
      firstClear: true,
      owned: [],
      catalog,
      rules: noGuarantee,
      rng: scripted([0.2]).rng,
    });
    expect(missFirst.reason).toBe('chance-miss');
    const hitFirst = rollTreasureDrop({
      nan: 8,
      difficulty: '基础',
      firstClear: true,
      owned: [],
      catalog,
      rules: noGuarantee,
      rng: scripted([0.199999, 0, 0]).rng,
    });
    expect(hitFirst.reason).toBe('dropped');
    const nonFirst = rollTreasureDrop({
      nan: 8,
      difficulty: '基础',
      firstClear: false,
      owned: [],
      catalog,
      rules: RULES,
      rng: scripted([0.999999, 0, 0]).rng,
    });
    expect(nonFirst.reason).toBe('chance-miss');
  });

  it('稀有度权重精确边界：基础 70/25/5、困难 20/45/30/5、地狱 10/35/40/15', () => {
    const catalog: TreasureDef[] = [
      makeTreasure('common-x', 'common'),
      makeTreasure('fine-x', 'fine'),
      makeTreasure('rare-x', 'rare'),
      makeTreasure('epic-x', 'epic'),
      makeTreasure('legendary-x', 'legendary'),
    ];
    const pick = (difficulty: Difficulty, rarityRoll: number): string | undefined => {
      // 首通保底：第 1 次 RNG 为档位，第 2 次为同档权重（每档仅 1 件，权重必中）
      const outcome = rollTreasureDrop({
        nan: 8,
        difficulty,
        firstClear: true,
        owned: [],
        catalog,
        rules: RULES,
        rng: scripted([rarityRoll, 0]).rng,
      });
      return outcome.treasure?.id;
    };
    // 基础累计：凡 70 | 良 95 | 珍 100（灵/极权重 0）
    expect(pick('基础', 0)).toBe('common-x');
    expect(pick('基础', 0.699999)).toBe('common-x');
    expect(pick('基础', 0.7)).toBe('fine-x');
    expect(pick('基础', 0.949999)).toBe('fine-x');
    expect(pick('基础', 0.95)).toBe('rare-x');
    expect(pick('基础', 0.999999)).toBe('rare-x');
    // 困难累计：凡 20 | 良 65 | 珍 95 | 灵 100（极权重 0）
    expect(pick('困难', 0.199999)).toBe('common-x');
    expect(pick('困难', 0.2)).toBe('fine-x');
    expect(pick('困难', 0.649999)).toBe('fine-x');
    expect(pick('困难', 0.65)).toBe('rare-x');
    expect(pick('困难', 0.949999)).toBe('rare-x');
    expect(pick('困难', 0.95)).toBe('epic-x');
    expect(pick('困难', 0.999999)).toBe('epic-x');
    // 地狱累计：良 10 | 珍 45 | 灵 85 | 极 100（凡权重 0，不参与归一）
    expect(pick('地狱', 0)).toBe('fine-x');
    expect(pick('地狱', 0.099999)).toBe('fine-x');
    expect(pick('地狱', 0.1)).toBe('rare-x');
    expect(pick('地狱', 0.449999)).toBe('rare-x');
    expect(pick('地狱', 0.45)).toBe('epic-x');
    expect(pick('地狱', 0.849999)).toBe('epic-x');
    expect(pick('地狱', 0.85)).toBe('legendary-x');
    expect(pick('地狱', 0.999999)).toBe('legendary-x');
  });

  it('仅在仍有候选的稀有度之间归一化（不因缺档而抽空）', () => {
    // 基础：仅有良品(25)与珍品(5)候选 → 合计 30 归一：良 [0, 25/30)、珍 [25/30, 1]
    const twoTiers: TreasureDef[] = [makeTreasure('fine-only', 'fine'), makeTreasure('rare-only', 'rare')];
    const pick = (catalog: TreasureDef[], rarityRoll: number, difficulty: Difficulty = '基础') =>
      rollTreasureDrop({
        nan: 8,
        difficulty,
        firstClear: true,
        owned: [],
        catalog,
        rules: RULES,
        rng: scripted([rarityRoll, 0]).rng,
      }).treasure?.id;
    expect(pick(twoTiers, 0)).toBe('fine-only');
    expect(pick(twoTiers, 0.8332)).toBe('fine-only'); // 0.8332×30=24.996 < 25
    expect(pick(twoTiers, 0.8334)).toBe('rare-only'); // 25.002 ≥ 25
    expect(pick(twoTiers, 0.999999)).toBe('rare-only');
    // 只有珍品候选：权重 5 独占，任何档位值都出珍品
    const rareOnly: TreasureDef[] = [makeTreasure('rare-only', 'rare')];
    expect(pick(rareOnly, 0)).toBe('rare-only');
    expect(pick(rareOnly, 0.999999)).toBe('rare-only');
    // 困难：仅有良品(45)与灵品(5) → 合计 50：良 [0, 0.9)、灵 [0.9, 1]
    const fineEpic: TreasureDef[] = [makeTreasure('fine-only', 'fine'), makeTreasure('epic-only', 'epic')];
    expect(pick(fineEpic, 0.899999, '困难')).toBe('fine-only');
    expect(pick(fineEpic, 0.9, '困难')).toBe('epic-only');
    // 候选含凡品但地狱权重为 0：凡品不参与（若只有凡品则无候选，不会抽出凡品）
    const commonOnly: TreasureDef[] = [makeTreasure('common-only', 'common')];
    expect(pick(commonOnly, 0, '地狱')).toBeUndefined();
  });

  it('同档 drop.weight 归一化：3:1 精确边界与 1:2:3 三分桶', () => {
    const two: TreasureDef[] = [
      makeTreasure('alpha', 'common', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 3 } }),
      makeTreasure('beta', 'common', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 1 } }),
    ];
    const pickTwo = (weightRoll: number): string | undefined =>
      rollTreasureDrop({
        nan: 8,
        difficulty: '基础',
        firstClear: true,
        owned: [],
        catalog: two,
        rules: RULES,
        rng: scripted([0, weightRoll]).rng,
      }).treasure?.id;
    expect(pickTwo(0)).toBe('alpha');
    expect(pickTwo(0.749999)).toBe('alpha'); // 2.999996 < 3
    expect(pickTwo(0.75)).toBe('beta'); // 恰好 3 → 落入 beta
    expect(pickTwo(0.999999)).toBe('beta');

    const three: TreasureDef[] = [
      makeTreasure('w1', 'common', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 1 } }),
      makeTreasure('w2', 'common', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 2 } }),
      makeTreasure('w3', 'common', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 3 } }),
    ];
    const pickThree = (weightRoll: number): string | undefined =>
      rollTreasureDrop({
        nan: 8,
        difficulty: '基础',
        firstClear: true,
        owned: [],
        catalog: three,
        rules: RULES,
        rng: scripted([0, weightRoll]).rng,
      }).treasure?.id;
    expect(pickThree(0)).toBe('w1');
    expect(pickThree(0.1666)).toBe('w1'); // 0.9996 < 1
    expect(pickThree(0.1667)).toBe('w2'); // 1.0002 → 落入 w2
    expect(pickThree(0.4999)).toBe('w2'); // 2.9994 < 3
    expect(pickThree(0.5)).toBe('w3'); // 恰好 3 → 落入 w3
    expect(pickThree(0.999999)).toBe('w3');
  });

  it('rng 越界兜底：负值取最小档、1 取末档；不会产生 undefined', () => {
    const catalog: TreasureDef[] = [makeTreasure('a', 'common'), makeTreasure('b', 'fine')];
    const pick = (rarityRoll: number, weightRoll: number): string | undefined =>
      rollTreasureDrop({
        nan: 8,
        difficulty: '基础',
        firstClear: true,
        owned: [],
        catalog,
        rules: RULES,
        rng: scripted([rarityRoll, weightRoll]).rng,
      }).treasure?.id;
    expect(pick(-1, -1)).toBe('a');
    expect(pick(2, 2)).toBe('b');
    expect(pick(Number.NaN, Number.NaN)).toBe('a');
  });
});

describe('宝物掉落：无候选与边界（不抛错）', () => {
  it('无候选 / 全部拥有 / 空目录 / 无锚点 → null + no-candidates，且不消耗 RNG', () => {
    const catalog = makeFullPoolCatalog();
    const cases: { label: string; nan: number; difficulty: Difficulty; owned: readonly string[]; cat: readonly TreasureDef[] }[] = [
      { label: '无锚点难号', nan: 7, difficulty: '基础', owned: [], cat: catalog },
      { label: '难号越界 0', nan: 0, difficulty: '基础', owned: [], cat: catalog },
      { label: '难号越界 82', nan: 82, difficulty: '地狱', owned: [], cat: catalog },
      { label: '空目录', nan: 8, difficulty: '基础', owned: [], cat: [] },
      { label: '基础仅凡品且已拥有', nan: 8, difficulty: '基础', owned: ['common-1'], cat: [catalog[0]!] },
    ];
    for (const item of cases) {
      const tracker = scripted([0]);
      const outcome = rollTreasureDrop({
        nan: item.nan,
        difficulty: item.difficulty,
        firstClear: true,
        owned: item.owned,
        catalog: item.cat,
        rules: RULES,
        rng: tracker.rng,
      });
      expect(outcome, item.label).toEqual({ treasure: null, rarity: null, poolSize: 0, reason: 'no-candidates' });
      expect(tracker.calls(), `${item.label}：池空不应消耗 RNG`).toBe(0);
    }
  });

  it('全部拥有：三档难度都返回 null；部分拥有时 poolSize 相应减少', () => {
    const catalog = makeFullPoolCatalog();
    const allIds = catalog.map((t) => t.id);
    for (const difficulty of DIFFICULTIES) {
      const outcome = rollTreasureDrop({
        nan: 8,
        difficulty,
        firstClear: true,
        owned: allIds,
        catalog,
        rules: RULES,
        rng: scripted([0]).rng,
      });
      expect(outcome).toEqual({ treasure: null, rarity: null, poolSize: 0, reason: 'no-candidates' });
      expect(candidateTreasuresFor(8, difficulty, allIds, RULES, catalog)).toEqual([]);
    }
    // 基础拥有 3 件后剩余 6 件；困难拥有 3 件后剩余 10 件；地狱拥有 3 件后剩余 11 件
    const ownedBase = ['common-1', 'fine-1', 'rare-1'];
    expect(candidateTreasuresFor(8, '基础', ownedBase, RULES, catalog)).toHaveLength(6);
    const miss = rollTreasureDrop({
      nan: 8,
      difficulty: '基础',
      firstClear: false,
      owned: ownedBase,
      catalog,
      rules: RULES,
      rng: scripted([0.2]).rng,
    });
    expect(miss.poolSize).toBe(6);
    expect(miss.reason).toBe('chance-miss');
  });

  it('owned 不重复：候选剔除已拥有，抽样绝不掉已拥有 id', () => {
    const catalog = makeFullPoolCatalog();
    const owned = ['common-1', 'fine-2', 'rare-3'];
    const candidates = candidateTreasuresFor(8, '基础', owned, RULES, catalog);
    expect(candidates).toHaveLength(6);
    expect(candidates.some((t) => owned.includes(t.id))).toBe(false);
    const rng = seededRng(777);
    for (let i = 0; i < 3000; i += 1) {
      const outcome = rollTreasureDrop({
        nan: 8,
        difficulty: '基础',
        firstClear: true,
        owned,
        catalog,
        rules: RULES,
        rng,
      });
      expect(outcome.treasure).not.toBeNull();
      expect(owned).not.toContain(outcome.treasure!.id);
    }
  });

  it('RNG 可复现：相同种子序列完全一致，不同种子不同；相同输入结果确定', () => {
    const catalog = makeFullPoolCatalog();
    const run = (seed: number): (string | null)[] => {
      const rng = seededRng(seed);
      return Array.from({ length: 80 }, (_, index) =>
        rollTreasureDrop({
          nan: 8,
          difficulty: DIFFICULTIES[index % DIFFICULTIES.length]!,
          firstClear: index % 4 === 0,
          owned: [],
          catalog,
          rules: RULES,
          rng,
        }).treasure?.id ?? null,
      );
    };
    const first = run(20260101);
    const second = run(20260101);
    const other = run(20260102);
    expect(first).toEqual(second);
    expect(first).not.toEqual(other);
    // 相同固定序列重复调用 → 相同结果
    const call = () =>
      rollTreasureDrop({
        nan: 8,
        difficulty: '困难',
        firstClear: true,
        owned: [],
        catalog,
        rules: RULES,
        rng: scripted([0.5, 0.5]).rng,
      });
    expect(call().treasure?.id).toBe(call().treasure?.id);
    expect(call().treasure).not.toBeNull();
  });

  it('maxDropsPerVictory=1：单次调用只返回单件宝物对象，无多掉字段', () => {
    expect(RULES.maxDropsPerVictory).toBe(1);
    const catalog = makeFullPoolCatalog();
    const outcome = rollTreasureDrop({
      nan: 8,
      difficulty: '地狱',
      firstClear: true,
      owned: [],
      catalog,
      rules: RULES,
      rng: seededRng(1),
    });
    expect(outcome.reason).toBe('dropped');
    expect(Array.isArray(outcome)).toBe(false);
    expect(Object.keys(outcome).sort()).toEqual(['poolSize', 'rarity', 'reason', 'treasure']);
    expect(outcome.treasure).toBeInstanceOf(Object);
    expect(outcome.treasure!.id).toBeTruthy();
    // 多次调用互相独立，每次最多 1 件
    for (let i = 0; i < 200; i += 1) {
      const next = rollTreasureDrop({
        nan: 8,
        difficulty: '基础',
        firstClear: true,
        owned: [],
        catalog,
        rules: RULES,
        rng: seededRng(1000 + i),
      });
      expect(next.treasure).not.toBeNull();
      expect(Array.isArray(next.treasure)).toBe(false);
    }
  });
});

describe('宝物掉落：统计（固定种子，完整池 17 件）', () => {
  it('三档各 100,000 次：掉率 20/35/50%、稀有度 70/25/5、20/45/30/5、10/35/40/15（主档 ≤1.5pp、低概率档 ≤0.8pp）', () => {
    const catalog = makeFullPoolCatalog();
    const GROUPS = 10;
    const PER_GROUP = 10_000;
    const TOTAL = GROUPS * PER_GROUP;
    for (const [difficultyIndex, difficulty] of DIFFICULTIES.entries()) {
      const counts: Record<TreasureRarity, number> = {
        common: 0,
        fine: 0,
        rare: 0,
        epic: 0,
        legendary: 0,
      };
      let drops = 0;
      let badOutcomes = 0;
      for (let group = 0; group < GROUPS; group += 1) {
        const rng = seededRng(20260101 + difficultyIndex * 100_003 + group * 7919);
        for (let i = 0; i < PER_GROUP; i += 1) {
          const outcome = rollTreasureDrop({
            nan: 8,
            difficulty,
            firstClear: false,
            owned: [],
            catalog,
            rules: RULES,
            rng,
          });
          if (outcome.treasure) {
            drops += 1;
            counts[outcome.treasure.rarity] += 1;
            if (
              outcome.reason !== 'dropped' ||
              outcome.rarity !== outcome.treasure.rarity ||
              outcome.poolSize !== FULL_POOL_SIZE[difficulty]
            ) {
              badOutcomes += 1;
            }
          } else if (
            outcome.reason !== 'chance-miss' ||
            outcome.rarity !== null ||
            outcome.poolSize !== FULL_POOL_SIZE[difficulty]
          ) {
            badOutcomes += 1;
          }
        }
      }
      expect(badOutcomes, `${difficulty} 返回字段自洽`).toBe(0);
      expect(drops + Object.values(counts).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(drops);
      const dropRate = drops / TOTAL;
      expect(Math.abs(dropRate - DROP_CHANCE[difficulty]), `${difficulty} 掉率 ${dropRate}`).toBeLessThanOrEqual(0.015);
      expect(drops).toBeGreaterThanOrEqual(Math.floor(TOTAL * (DROP_CHANCE[difficulty] - 0.015)));
      expect(drops).toBeLessThanOrEqual(Math.ceil(TOTAL * (DROP_CHANCE[difficulty] + 0.015)));
      for (const rarity of TREASURE_RARITY_ORDER) {
        const expected = RARITY_SHARE[difficulty][rarity];
        if (expected === 0) {
          expect(counts[rarity], `${difficulty} 不应出现 ${rarity}`).toBe(0);
          continue;
        }
        const share = counts[rarity] / drops;
        // 低概率档（冻结表中的 5% 档）偏差 ≤ 0.8pp；其余主档 ≤ 1.5pp。
        const tolerance = expected <= 0.05 + 1e-9 ? 0.008 : 0.015;
        expect(Math.abs(share - expected), `${difficulty} ${rarity} 占比 ${share}`).toBeLessThanOrEqual(tolerance);
      }
    }
  }, 60_000);

  it('档位门槛（完整池 5,000 次/难度 + 候选池直接验证）：基础无灵品/极品、困难无极品、地狱有极品', () => {
    const catalog = makeFullPoolCatalog();
    expect(candidateTreasuresFor(8, '基础', [], RULES, catalog).map((t) => t.id)).toEqual([
      'common-1',
      'common-2',
      'common-3',
      'fine-1',
      'fine-2',
      'fine-3',
      'rare-1',
      'rare-2',
      'rare-3',
    ]);
    expect(new Set(candidateTreasuresFor(8, '困难', [], RULES, catalog).map((t) => t.rarity))).toEqual(
      new Set(['common', 'fine', 'rare', 'epic']),
    );
    expect(new Set(candidateTreasuresFor(8, '地狱', [], RULES, catalog).map((t) => t.rarity))).toEqual(
      new Set(['fine', 'rare', 'epic', 'legendary']),
    );
    for (const [index, difficulty] of DIFFICULTIES.entries()) {
      const rng = seededRng(55500 + index * 101);
      const seen = new Set<TreasureRarity>();
      for (let i = 0; i < 5000; i += 1) {
        const outcome = rollTreasureDrop({
          nan: 8,
          difficulty,
          firstClear: true,
          owned: [],
          catalog,
          rules: RULES,
          rng,
        });
        expect(outcome.treasure).not.toBeNull();
        seen.add(outcome.treasure!.rarity);
      }
      if (difficulty === '基础') {
        expect(seen.has('epic')).toBe(false);
        expect(seen.has('legendary')).toBe(false);
      } else if (difficulty === '困难') {
        expect(seen.has('legendary')).toBe(false);
        expect(seen.has('epic')).toBe(true);
      } else {
        expect(seen.has('legendary')).toBe(true);
        expect(seen.has('common')).toBe(false);
      }
    }
  });
});

describe('宝物掉落：合法掉落校验 validateDropCandidate', () => {
  const catalog: TreasureDef[] = [
    makeTreasure('a', 'common', { drop: { enabled: true, levels: [8, 9], enemyIds: ['测试敌'], weight: 100 } }),
    makeTreasure('b', 'common', { drop: { enabled: true, levels: [9], enemyIds: ['测试敌'], weight: 100 } }),
    makeTreasure('c', 'fine', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
    makeTreasure('epic8', 'epic', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
    makeTreasure('legend8', 'legendary', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } }),
    makeTreasure('legacy', 'rare', { legacy: true, drop: disabledDrop() }),
    makeTreasure('disabled', 'rare', { drop: disabledDrop([8], ['测试敌']) }),
    asCandidate(makeTreasure('candidate', 'rare', { drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 } })),
  ];
  const byId = (id: string): TreasureDef => catalog.find((t) => t.id === id)!;

  it('合法候选返回 true；锚点/难度权重/已拥有/未批准/legacy/伪造对象均拒绝', () => {
    expect(validateDropCandidate(byId('a'), 8, '基础', [], RULES, catalog)).toBe(true);
    expect(validateDropCandidate(byId('a'), 9, '基础', [], RULES, catalog)).toBe(true);
    expect(validateDropCandidate(byId('c'), 8, '基础', [], RULES, catalog)).toBe(true);
    expect(validateDropCandidate(byId('epic8'), 8, '困难', [], RULES, catalog)).toBe(true);
    expect(validateDropCandidate(byId('epic8'), 8, '地狱', [], RULES, catalog)).toBe(true);
    expect(validateDropCandidate(byId('legend8'), 8, '地狱', [], RULES, catalog)).toBe(true);
    // 锚点不符
    expect(validateDropCandidate(byId('b'), 8, '基础', [], RULES, catalog)).toBe(false);
    expect(validateDropCandidate(byId('a'), 7, '基础', [], RULES, catalog)).toBe(false);
    // 难度档权重为 0：基础不出灵品；困难不出极品
    expect(validateDropCandidate(byId('epic8'), 8, '基础', [], RULES, catalog)).toBe(false);
    expect(validateDropCandidate(byId('legend8'), 8, '困难', [], RULES, catalog)).toBe(false);
    // 已拥有
    expect(validateDropCandidate(byId('a'), 8, '基础', ['a'], RULES, catalog)).toBe(false);
    expect(validateDropCandidate(byId('a'), 8, '基础', ['x', 'a', 'a'], RULES, catalog)).toBe(false);
    // 未批准 / legacy / 未启用
    expect(validateDropCandidate(byId('candidate'), 8, '基础', [], RULES, catalog)).toBe(false);
    expect(validateDropCandidate(byId('legacy'), 8, '地狱', [], RULES, catalog)).toBe(false);
    expect(validateDropCandidate(byId('disabled'), 8, '基础', [], RULES, catalog)).toBe(false);
    // 伪造：同 id 但伪装成可掉落 / 目录外 id
    const forgedDisabled = { ...byId('a'), drop: { ...byId('a').drop, enabled: false } };
    expect(validateDropCandidate(forgedDisabled, 8, '基础', [], RULES, catalog)).toBe(false);
    const ghost = makeTreasure('ghost', 'common', {
      drop: { enabled: true, levels: [8], enemyIds: ['测试敌'], weight: 100 },
    });
    expect(validateDropCandidate(ghost, 8, '基础', [], RULES, catalog)).toBe(false);
    // 注入了包含 ghost 的目录时它才是合法候选（候选池以目录为准）
    expect(validateDropCandidate(ghost, 8, '基础', [], RULES, [...catalog, ghost])).toBe(true);
    // 脏输入不抛错
    expect(validateDropCandidate(null as never, 8, '基础', [], RULES, catalog)).toBe(false);
    expect(validateDropCandidate({} as never, 8, '基础', [], RULES, catalog)).toBe(false);
  });

  it('真实目录：莲花洞锚点、极品仅地狱、legacy 不可掉落', () => {
    const real = TREASURES_CONFIG.treasures;
    const find = (id: string): TreasureDef => real.find((t) => t.id === id)!;
    // 莲花洞 4 件：24/25 基础（仅珍品有基础权重）与困难/地狱合法
    const huangjin = find('huangjin-sheng');
    expect(validateDropCandidate(huangjin, 24, '基础', [], RULES, real)).toBe(true);
    expect(validateDropCandidate(huangjin, 25, '基础', [], RULES, real)).toBe(true);
    expect(validateDropCandidate(huangjin, 26, '基础', [], RULES, real)).toBe(false);
    expect(validateDropCandidate(huangjin, 24, '基础', ['huangjin-sheng'], RULES, real)).toBe(false);
    const hulu = find('zijin-honghulu');
    expect(validateDropCandidate(hulu, 24, '基础', [], RULES, real)).toBe(false); // 灵品基础权重 0
    expect(validateDropCandidate(hulu, 24, '困难', [], RULES, real)).toBe(true);
    expect(validateDropCandidate(hulu, 24, '地狱', [], RULES, real)).toBe(true);
    // 极品仅地狱
    const zhuo = find('jingang-zhuo');
    expect(validateDropCandidate(zhuo, 39, '基础', [], RULES, real)).toBe(false);
    expect(validateDropCandidate(zhuo, 39, '困难', [], RULES, real)).toBe(false);
    expect(validateDropCandidate(zhuo, 39, '地狱', [], RULES, real)).toBe(true);
    expect(validateDropCandidate(zhuo, 40, '地狱', [], RULES, real)).toBe(true);
    expect(validateDropCandidate(zhuo, 41, '地狱', [], RULES, real)).toBe(false);
    // 照妖镜 legacy：旧 9 件迁移资产，永不可掉落
    const mirror = find('zhaoyao-jing');
    expect(isDroppableTreasure(mirror)).toBe(false);
    expect(isApprovedTreasure(mirror)).toBe(true);
    for (const difficulty of DIFFICULTIES) {
      for (const nan of [45, 46]) {
        expect(validateDropCandidate(mirror, nan, difficulty, [], RULES, real)).toBe(false);
      }
    }
    // 黑缨枪（凡品）只掉 11 难基础/困难，地狱凡品权重 0 → 候选池为空
    const spear = find('heiying-qiang');
    expect(validateDropCandidate(spear, 11, '基础', [], RULES, real)).toBe(true);
    expect(validateDropCandidate(spear, 11, '困难', [], RULES, real)).toBe(true);
    expect(validateDropCandidate(spear, 11, '地狱', [], RULES, real)).toBe(false);
    expect(candidateTreasuresFor(11, '地狱', [], RULES, real)).toEqual([]);
  });
});

describe('宝物掉落：真实目录覆盖与莲花洞抽样', () => {
  const real = TREASURES_CONFIG.treasures;
  const EXPECTED_DROPPABLE = [
    'heiying-qiang',
    'jiuban-chitong-chui',
    'daoyao-chu',
    'huojian-qiang',
    'panlong-guaizhang',
    'huntie-gun',
    'huangjin-sheng',
    'qixing-jian',
    'suixin-tieguan-bing',
    'zijin-honghulu',
    'yangzhi-yujingping',
    'zijin-ling',
    'jinnao',
    'jingang-zhuo',
    'bajiao-shan',
    'renzhong-dai',
    'yinyang-erqi-ping',
  ];
  const LOTUS = ['huangjin-sheng', 'qixing-jian', 'zijin-honghulu', 'yangzhi-yujingping'];

  it('真实目录：18 件 = 17 可掉 + 旧版照妖镜；五档分布 3/3/3/4/4（可掉 rare 3 件）', () => {
    expect(real).toHaveLength(18);
    const droppable = real.filter(isDroppableTreasure);
    expect(droppable).toHaveLength(17);
    expect(droppable.map((t) => t.id).sort()).toEqual([...EXPECTED_DROPPABLE].sort());
    expect(real.filter((t) => t.legacy === true).map((t) => t.id)).toEqual(['zhaoyao-jing']);
    expect(real.filter(isCollectibleTreasure)).toHaveLength(17);
    const byRarity = (rarity: TreasureRarity): string[] =>
      droppable
        .filter((t) => t.rarity === rarity)
        .map((t) => t.id)
        .sort();
    expect(byRarity('common')).toEqual(['daoyao-chu', 'heiying-qiang', 'jiuban-chitong-chui']);
    expect(byRarity('fine')).toEqual(['huntie-gun', 'huojian-qiang', 'panlong-guaizhang']);
    expect(byRarity('rare')).toEqual(['huangjin-sheng', 'qixing-jian', 'suixin-tieguan-bing']);
    expect(byRarity('epic')).toEqual(['jinnao', 'yangzhi-yujingping', 'zijin-honghulu', 'zijin-ling']);
    expect(byRarity('legendary')).toEqual(['bajiao-shan', 'jingang-zhuo', 'renzhong-dai', 'yinyang-erqi-ping']);
    const mirror = real.find((t) => t.id === 'zhaoyao-jing')!;
    expect(mirror.rarity).toBe('rare');
    expect(mirror.legacy).toBe(true);
    expect(mirror.drop.enabled).toBe(false);
    // 照妖镜改用已实现引擎的 debuff attackDown（不再为未接线的 reveal）；legacy 不参与掉落。
    expect(mirror.effect).toEqual({ kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' });
  });

  it('真实锚点：24/25 莲花洞四宝、45/46 随心铁杆兵（非照妖镜）、11 黑缨枪', () => {
    const byId = (id: string): TreasureDef => real.find((t) => t.id === id)!;
    for (const id of LOTUS) {
      expect(byId(id).drop.levels, id).toEqual([24, 25]);
      expect([...byId(id).drop.enemyIds].sort(), id).toEqual(['金角大王', '银角大王'].sort());
    }
    expect(candidateTreasuresFor(24, '基础', [], RULES, real).map((t) => t.id).sort()).toEqual([
      'huangjin-sheng',
      'qixing-jian',
    ]);
    expect(candidateTreasuresFor(24, '困难', [], RULES, real).map((t) => t.id).sort()).toEqual([...LOTUS].sort());
    expect(candidateTreasuresFor(25, '地狱', [], RULES, real).map((t) => t.id).sort()).toEqual([...LOTUS].sort());
    expect(candidateTreasuresFor(24, '基础', ['huangjin-sheng'], RULES, real).map((t) => t.id)).toEqual(['qixing-jian']);
    expect(byId('suixin-tieguan-bing').drop.levels).toEqual([45, 46]);
    expect(candidateTreasuresFor(45, '基础', [], RULES, real).map((t) => t.id)).toEqual(['suixin-tieguan-bing']);
    expect(candidateTreasuresFor(45, '基础', [], RULES, real).map((t) => t.id)).not.toContain('zhaoyao-jing');
    expect(candidateTreasuresFor(11, '基础', [], RULES, real).map((t) => t.id)).toEqual(['heiying-qiang']);
    expect(candidateTreasuresFor(1, '基础', [], RULES, real)).toEqual([]);
    expect(candidateTreasuresFor(1, '困难', [], RULES, real)).toEqual([]);
    expect(candidateTreasuresFor(1, '地狱', [], RULES, real)).toEqual([]);
  });

  it('莲花洞 4 件对 1–81 其余关卡：候选池直接验证 + 10,000 次抽样均为 0', () => {
    const others: number[] = [];
    for (let nan = 1; nan <= 81; nan += 1) {
      if (nan === 24 || nan === 25) continue;
      others.push(nan);
      for (const difficulty of DIFFICULTIES) {
        const ids = candidateTreasuresFor(nan, difficulty, [], RULES, real).map((t) => t.id);
        for (const lotus of LOTUS) {
          expect(ids, `第 ${nan} 难 ${difficulty} 不应出现 ${lotus}`).not.toContain(lotus);
        }
      }
    }
    expect(others).toHaveLength(79);
    const rng = seededRng(20260103);
    let droppedCount = 0;
    const seenRarities = new Set<TreasureRarity>();
    for (let i = 0; i < 10_000; i += 1) {
      const nan = others[i % others.length]!;
      const difficulty = DIFFICULTIES[i % DIFFICULTIES.length]!;
      const outcome = rollTreasureDrop({
        nan,
        difficulty,
        firstClear: i % 2 === 0,
        owned: [],
        catalog: real,
        rules: RULES,
        rng,
      });
      if (outcome.treasure) {
        droppedCount += 1;
        seenRarities.add(outcome.treasure.rarity);
        expect(LOTUS, `第 ${i} 次（第 ${nan} 难 ${difficulty}）掉落 ${outcome.treasure.id}`).not.toContain(
          outcome.treasure.id,
        );
      }
    }
    // 抽样不是全空（否则测试无意义）：其余关卡仍能掉出非莲花洞宝物
    expect(droppedCount).toBeGreaterThan(100);
    expect(seenRarities.size).toBeGreaterThanOrEqual(2);
  });

  it('真实目录抽 20,000 次（随机难号/难度）：基础无灵品/极品、困难无极品、地狱产极品', () => {
    const catalog = real;
    const pickRng = seededRng(990011);
    const rollRng = seededRng(20260104);
    const counts: Record<Difficulty, Record<TreasureRarity, number>> = {
      基础: { common: 0, fine: 0, rare: 0, epic: 0, legendary: 0 },
      困难: { common: 0, fine: 0, rare: 0, epic: 0, legendary: 0 },
      地狱: { common: 0, fine: 0, rare: 0, epic: 0, legendary: 0 },
    };
    let legendaryDrops = 0;
    let legendaryOutsideHell = 0;
    for (let i = 0; i < 20_000; i += 1) {
      const nan = 1 + Math.floor(pickRng() * 81);
      const difficulty = DIFFICULTIES[Math.floor(pickRng() * DIFFICULTIES.length)]!;
      const firstClear = pickRng() < 0.5;
      const outcome = rollTreasureDrop({ nan, difficulty, firstClear, owned: [], catalog, rules: RULES, rng: rollRng });
      if (!outcome.treasure) continue;
      counts[difficulty][outcome.treasure.rarity] += 1;
      if (outcome.treasure.rarity === 'legendary') {
        legendaryDrops += 1;
        if (difficulty !== '地狱') legendaryOutsideHell += 1;
      }
    }
    expect(counts['基础'].epic).toBe(0);
    expect(counts['基础'].legendary).toBe(0);
    expect(counts['困难'].legendary).toBe(0);
    expect(counts['困难'].epic).toBeGreaterThan(0);
    expect(counts['地狱'].legendary).toBeGreaterThan(0);
    expect(counts['地狱'].epic).toBeGreaterThan(0);
    expect(counts['地狱'].rare).toBeGreaterThan(0);
    expect(legendaryOutsideHell).toBe(0);
    expect(legendaryDrops).toBeGreaterThan(0);
    expect(counts['基础'].common + counts['基础'].fine + counts['基础'].rare).toBeGreaterThan(0);
  });

  it('真实目录直接候选门槛：基础仅凡/良/珍，困难无极品，地狱仅非凡品且含全部 4 件极品', () => {
    const legendaryIds = new Set<string>();
    for (let nan = 1; nan <= 81; nan += 1) {
      for (const difficulty of DIFFICULTIES) {
        const candidates = candidateTreasuresFor(nan, difficulty, [], RULES, real);
        for (const treasure of candidates) {
          if (treasure.legacy) expect(treasure.legacy, 'legacy 不应进入候选池').toBeFalsy();
          if (difficulty === '基础') {
            expect(['common', 'fine', 'rare'], `第 ${nan} 难基础候选含 ${treasure.id}`).toContain(treasure.rarity);
          } else if (difficulty === '困难') {
            expect(['common', 'fine', 'rare', 'epic'], `第 ${nan} 难困难候选含 ${treasure.id}`).toContain(
              treasure.rarity,
            );
          } else {
            expect(['fine', 'rare', 'epic', 'legendary'], `第 ${nan} 难地狱候选含 ${treasure.id}`).toContain(
              treasure.rarity,
            );
          }
        }
        if (difficulty === '地狱') {
          for (const treasure of candidates) {
            if (treasure.rarity === 'legendary') legendaryIds.add(treasure.id);
          }
        }
      }
    }
    expect(legendaryIds).toEqual(
      new Set(['jingang-zhuo', 'bajiao-shan', 'renzhong-dai', 'yinyang-erqi-ping']),
    );
    // 极品锚点：39/40 金刚琢、47/48 芭蕉扇、53/54 人种袋与金铙、62 阴阳二气瓶；地狱才进池
    expect(candidateTreasuresFor(39, '地狱', [], RULES, real).map((t) => t.id)).toEqual(['jingang-zhuo']);
    expect(candidateTreasuresFor(47, '地狱', [], RULES, real).map((t) => t.id)).toEqual(['bajiao-shan']);
    expect(candidateTreasuresFor(53, '地狱', [], RULES, real).map((t) => t.id).sort()).toEqual(['jinnao', 'renzhong-dai']);
    expect(candidateTreasuresFor(62, '地狱', [], RULES, real).map((t) => t.id)).toEqual(['yinyang-erqi-ping']);
    for (const nan of [39, 40, 47, 48, 53, 54, 62]) {
      expect(candidateTreasuresFor(nan, '基础', [], RULES, real).filter((t) => t.rarity === 'legendary')).toEqual([]);
      expect(candidateTreasuresFor(nan, '困难', [], RULES, real).filter((t) => t.rarity === 'legendary')).toEqual([]);
      expect(candidateTreasuresFor(nan, '地狱', [], RULES, real).filter((t) => t.rarity === 'legendary').length).toBeGreaterThan(0);
    }
  });

  it('真实目录固定 RNG：11 难基础首通必掉黑缨枪、39 难地狱必掉金刚琢、24 难基础只出珍品、全收录无掉落', () => {
    const real = TREASURES_CONFIG.treasures;
    const roll = (nan: number, difficulty: Difficulty, owned: readonly string[], rng: () => number) =>
      rollTreasureDrop({ nan, difficulty, firstClear: true, owned, catalog: real, rules: RULES, rng });

    // 新档第 11 难基础首通：唯一候选黑缨枪 → 必掉（任意 RNG）
    const first = roll(11, '基础', [], scripted([0.999999, 0.999999]).rng);
    expect(first).toMatchObject({ reason: 'dropped', rarity: 'common', poolSize: 1 });
    expect(first.treasure?.id).toBe('heiying-qiang');
    expect(roll(11, '基础', [], scripted([0, 0]).rng).treasure?.id).toBe('heiying-qiang');
    // 困难仍可掉（凡品困难权重 20）；地狱凡品权重 0 → 无候选（不跨档借调）
    expect(roll(11, '困难', [], scripted([0, 0]).rng).treasure?.id).toBe('heiying-qiang');
    expect(roll(11, '地狱', [], scripted([0, 0]).rng)).toEqual({
      treasure: null,
      rarity: null,
      poolSize: 0,
      reason: 'no-candidates',
    });
    // 已拥有黑缨枪后，11 难基础首通不再掉同一件
    expect(roll(11, '基础', ['heiying-qiang'], scripted([0, 0]).rng)).toEqual({
      treasure: null,
      rarity: null,
      poolSize: 0,
      reason: 'no-candidates',
    });

    // 第 39 难地狱首通：唯一候选极品金刚琢 → 必掉极品
    const zhuo = roll(39, '地狱', [], scripted([0.999999, 0.999999]).rng);
    expect(zhuo).toMatchObject({ reason: 'dropped', rarity: 'legendary', poolSize: 1 });
    expect(zhuo.treasure?.id).toBe('jingang-zhuo');

    // 莲花洞 24 难基础：候选仅珍品幌金绳/七星剑（灵品基础权重 0）；首通必掉其一
    for (let i = 0; i < 20; i += 1) {
      const outcome = roll(24, '基础', [], scripted([i / 20, i / 20]).rng);
      expect(outcome.rarity, `i=${i}`).toBe('rare');
      expect(['huangjin-sheng', 'qixing-jian'], `i=${i}`).toContain(outcome.treasure?.id);
    }
    // 24 难困难：候选珍品(30)+灵品(5)，归一 35；0.9×35=31.5 ≥ 30 → 灵品紫金红葫芦
    const epic = roll(24, '困难', [], scripted([0.9, 0]).rng);
    expect(epic.rarity).toBe('epic');
    expect(epic.treasure?.id).toBe('zijin-honghulu');
    // 全 17 件可掉均已拥有 → 无候选、无掉落且不报错
    const allDroppable = real.filter(isDroppableTreasure).map((treasure) => treasure.id);
    expect(allDroppable).toHaveLength(17);
    expect(roll(24, '地狱', allDroppable, scripted([0]).rng)).toEqual({
      treasure: null,
      rarity: null,
      poolSize: 0,
      reason: 'no-candidates',
    });
  });
});

describe('宝物状态：owned / loadout 宽读清洗', () => {
  const alpha = makeTreasure('alpha', 'common');
  const beta = makeTreasure('beta', 'fine');
  const legacy = makeTreasure('legacy', 'rare', { legacy: true, drop: disabledDrop(), effect: { kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' } });
  const candidate = asCandidate(makeTreasure('candidate', 'rare'));
  const gamma = makeTreasure('gamma', 'rare');
  const delta = makeTreasure('delta', 'epic');
  const stateCatalog: TreasureDef[] = [alpha, beta, legacy, candidate, gamma, delta];
  const owned = ['alpha', 'beta', 'gamma', 'delta', 'legacy'];

  it('normalizeOwnedTreasures：去重、滤未知/未批准、按目录顺序稳定排序、保留 legacy', () => {
    expect(
      normalizeOwnedTreasures(['gamma', 'alpha', 'alpha', 'unknown', 'candidate', 'legacy', 42, null], stateCatalog),
    ).toEqual(['alpha', 'legacy', 'gamma']);
    expect(normalizeOwnedTreasures(['Gamma', ' alpha'], stateCatalog)).toEqual([]);
    expect(normalizeOwnedTreasures([], stateCatalog)).toEqual([]);
    expect(normalizeOwnedTreasures(null, stateCatalog)).toEqual([]);
    expect(normalizeOwnedTreasures(undefined, stateCatalog)).toEqual([]);
    expect(normalizeOwnedTreasures('alpha', stateCatalog)).toEqual([]);
    expect(normalizeOwnedTreasures({ 0: 'alpha' }, stateCatalog)).toEqual([]);
    // 输入顺序完全不影响输出（目录顺序）
    expect(normalizeOwnedTreasures(['delta', 'beta', 'alpha'], stateCatalog)).toEqual(['alpha', 'beta', 'delta']);
  });

  it('真实目录 normalizeOwnedTreasures：全 17 可掉 + legacy 照妖镜保留，candidate/未知剔除', () => {
    const real = TREASURES_CONFIG.treasures;
    const allIds = real.map((t) => t.id);
    const shuffled = [...allIds].reverse();
    const normalized = normalizeOwnedTreasures([...shuffled, ...allIds, 'ghost'], real);
    expect(normalized).toHaveLength(18);
    expect(new Set(normalized)).toEqual(new Set(allIds));
    expect(normalized).toEqual(allIds); // 目录顺序
    expect(normalized).toContain('zhaoyao-jing');
    expect(normalizeOwnedTreasures(['renzhong-dai', 'heiying-qiang', 'heiying-qiang'], real)).toEqual(
      real.filter((t) => t.id === 'heiying-qiang' || t.id === 'renzhong-dai').map((t) => t.id),
    );
  });

  it('normalizeTreasureLoadout：原位保槽（不前移）、去重、滤未知/未批准/未拥有、忽略超 3 项、补 null', () => {
    const norm = (raw: unknown, ownedIds: readonly string[] = owned) =>
      normalizeTreasureLoadout(raw, ownedIds, stateCatalog);
    expect(norm([null, 'alpha', null])).toEqual([null, 'alpha', null]);
    expect(norm(['alpha', null, 'gamma'])).toEqual(['alpha', null, 'gamma']);
    expect(norm(['gamma', 'alpha'])).toEqual(['gamma', 'alpha', null]);
    expect(norm(['gamma', 'alpha', 'beta'])).toEqual(['gamma', 'alpha', 'beta']);
    expect(norm(['alpha', 'alpha', 'beta'])).toEqual(['alpha', null, 'beta']);
    expect(norm(['alpha', 'unknown', 'beta'])).toEqual(['alpha', null, 'beta']);
    expect(norm(['alpha', 'candidate', 'beta'])).toEqual(['alpha', null, 'beta']);
    expect(norm(['alpha', 'delta', 'beta'], ['alpha', 'beta', 'gamma'])).toEqual(['alpha', null, 'beta']);
    expect(norm(['alpha', 'beta', 'gamma', 'delta'])).toEqual(['alpha', 'beta', 'gamma']);
    expect(norm([null, 42, {}, 'alpha', 'beta'])).toEqual([null, null, null]);
    expect(norm([])).toEqual([null, null, null]);
    expect(norm(null)).toEqual([null, null, null]);
    expect(norm('alpha')).toEqual([null, null, null]);
    expect(norm({ 0: 'alpha', 1: 'beta' })).toEqual([null, null, null]);
    expect(norm(['alpha'], [])).toEqual([null, null, null]);
    // owned 原始数组可重复/乱序，仍按 valid 集合处理
    expect(norm(['gamma', 'alpha'], ['gamma', 'beta', 'gamma', 'alpha'])).toEqual(['gamma', 'alpha', null]);
  });

  it('normalizeTreasureLoadout：真实目录合法携带（含 legacy），非法条目原位置 null、不压缩', () => {
    const real = TREASURES_CONFIG.treasures;
    const allIds = real.map((t) => t.id);
    const raw = ['renzhong-dai', 'ghost', 'zhaoyao-jing', 'heiying-qiang', 'extra'];
    expect(normalizeTreasureLoadout(raw, allIds, real)).toEqual(['renzhong-dai', null, 'zhaoyao-jing']);
    expect(normalizeTreasureLoadout(['zhaoyao-jing', 'renzhong-dai'], allIds, real)).toEqual([
      'zhaoyao-jing',
      'renzhong-dai',
      null,
    ]);
    // 未拥有 → 清空
    expect(normalizeTreasureLoadout(['renzhong-dai', 'zhaoyao-jing'], ['renzhong-dai'], real)).toEqual([
      'renzhong-dai',
      null,
      null,
    ]);
  });
});

describe('宝物状态：获得自动入槽与属性', () => {
  const alpha = makeTreasure('alpha', 'common');
  const beta = makeTreasure('beta', 'fine');
  const legacy = makeTreasure('legacy', 'rare', { legacy: true, drop: disabledDrop(), effect: { kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' } });
  const candidate = asCandidate(makeTreasure('candidate', 'rare'));
  const gamma = makeTreasure('gamma', 'rare');
  const delta = makeTreasure('delta', 'epic');
  const stateCatalog: TreasureDef[] = [alpha, beta, legacy, candidate, gamma, delta];

  it('grantTreasureToState：新获得自动入第一空槽；owned 按目录顺序且不重复', () => {
    const fresh = grantTreasureToState([], [null, null, null], 'alpha', stateCatalog);
    expect(fresh).toEqual({ owned: ['alpha'], loadout: ['alpha', null, null], autoCarried: true, slotIndex: 0 });
    const second = grantTreasureToState(fresh.owned, fresh.loadout, 'gamma', stateCatalog);
    expect(second).toEqual({
      owned: ['alpha', 'gamma'],
      loadout: ['alpha', 'gamma', null],
      autoCarried: true,
      slotIndex: 1,
    });
    // owned 目录顺序：先拥有 gamma 再获得 alpha → owned [alpha, gamma]，但携带顺序保留原槽位
    const outOfOrder = grantTreasureToState(['gamma'], ['gamma', null, null], 'alpha', stateCatalog);
    expect(outOfOrder.owned).toEqual(['alpha', 'gamma']);
    expect(outOfOrder.loadout).toEqual(['gamma', 'alpha', null]);
    expect(outOfOrder.autoCarried).toBe(true);
    expect(outOfOrder.slotIndex).toBe(1);
    // 空洞按原位保留：delta 进入第一个空槽（槽 1），gamma 不被前移
    const hole = grantTreasureToState(['alpha', 'gamma'], ['alpha', null, 'gamma'], 'delta', stateCatalog);
    expect(hole.loadout).toEqual(['alpha', 'delta', 'gamma']);
    expect(hole.slotIndex).toBe(1);
    expect(hole.owned).toEqual(['alpha', 'gamma', 'delta']);
    // 输入不被修改
    const inputOwned = ['alpha'];
    const inputLoadout: (string | null)[] = ['alpha', null, null];
    grantTreasureToState(inputOwned, inputLoadout, 'delta', stateCatalog);
    expect(inputOwned).toEqual(['alpha']);
    expect(inputLoadout).toEqual(['alpha', null, null]);
  });

  it('grantTreasureToState：满 3 槽不替换原携带；已拥有不重复且不再自动携带', () => {
    const full = grantTreasureToState(
      ['alpha', 'beta', 'gamma'],
      ['alpha', 'beta', 'gamma'],
      'delta',
      stateCatalog,
    );
    expect(full.owned).toEqual(['alpha', 'beta', 'gamma', 'delta']);
    expect(full.loadout).toEqual(['alpha', 'beta', 'gamma']);
    expect(full.autoCarried).toBe(false);
    expect(full.slotIndex).toBeNull();
    // 已拥有：owned 不重复，不自动入空槽
    const duplicate = grantTreasureToState(['alpha'], ['alpha', null, null], 'alpha', stateCatalog);
    expect(duplicate.owned).toEqual(['alpha']);
    expect(duplicate.loadout).toEqual(['alpha', null, null]);
    expect(duplicate.autoCarried).toBe(false);
    expect(duplicate.slotIndex).toBeNull();
    const duplicateUncarried = grantTreasureToState(['alpha'], [null, null, null], 'alpha', stateCatalog);
    expect(duplicateUncarried.owned).toEqual(['alpha']);
    expect(duplicateUncarried.loadout).toEqual([null, null, null]);
    expect(duplicateUncarried.autoCarried).toBe(false);
    expect(duplicateUncarried.slotIndex).toBeNull();
  });

  it('grantTreasureToState：未知/未批准 id 忽略；legacy 作为 approved 旧档资产可授予但不会来自掉落', () => {
    const before = grantTreasureToState(['alpha'], ['alpha', null, null], 'ghost', stateCatalog);
    expect(before).toEqual({ owned: ['alpha'], loadout: ['alpha', null, null], autoCarried: false, slotIndex: null });
    const candidateGrant = grantTreasureToState([], [null, null, null], 'candidate', stateCatalog);
    expect(candidateGrant.owned).toEqual([]);
    expect(candidateGrant.loadout).toEqual([null, null, null]);
    expect(candidateGrant.autoCarried).toBe(false);
    // 旧版照妖镜保留在目录且 approved：迁移/补偿可授予并自动入槽
    const grantLegacy = grantTreasureToState([], [null, null, null], 'legacy', stateCatalog);
    expect(grantLegacy.owned).toEqual(['legacy']);
    expect(grantLegacy.loadout).toEqual(['legacy', null, null]);
    expect(grantLegacy.autoCarried).toBe(true);
    expect(grantLegacy.slotIndex).toBe(0);
  });

  it('sumTreasureStats：单件/合计封顶、合法过滤、去重、最多 3 件、浮点清洁', () => {
    const sum = (ids: readonly (string | null)[] | readonly string[]) => sumTreasureStats(ids, STATS_CATALOG);
    expect(sum(['s1'])).toEqual({ atkPct: 0.04, defPct: 0.06, hpPct: 0.02 });
    expect(sum([null, 's1', null])).toEqual({ atkPct: 0.04, defPct: 0.06, hpPct: 0.02 });
    expect(sum(['s1', 's2'])).toEqual({ atkPct: 0.1, defPct: 0.14, hpPct: 0.09 });
    expect(sum(['s1', 's2', 's3'])).toEqual({ atkPct: 0.18, defPct: 0.2, hpPct: 0.17 });
    // 单件封顶 0.08
    expect(sum(['over'])).toEqual({ atkPct: 0.08, defPct: 0.08, hpPct: 0.08 });
    // 合计封顶 0.20（0.06+0.08+0.08=0.22 → 0.2；0.07+0.08+0.08=0.23 → 0.2）
    expect(sum(['s2', 's3', 'over'])).toEqual({ atkPct: 0.2, defPct: 0.2, hpPct: 0.2 });
    // 负值/非数字按 0；未批准/未知/重复忽略
    expect(sum(['negative'])).toEqual({ atkPct: 0, defPct: 0.02, hpPct: 0 });
    expect(sum(['cand-stat'])).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });
    expect(sum(['unknown', 's1', 's1'])).toEqual({ atkPct: 0.04, defPct: 0.06, hpPct: 0.02 });
    // 只计前 3 个有效携带（legacy 为第 4 件，不计入）
    expect(sum(['s1', 's2', 's3', 'legacy-stat'])).toEqual({ atkPct: 0.18, defPct: 0.2, hpPct: 0.17 });
    // 负值按 0、未知忽略：前 3 个有效项为 negative、s1、s2 → atk 0+0.04+0.06；def 0.02+0.06+0.08；hp 0+0.02+0.07
    expect(sum(['unknown', 'negative', 's1', 's2', 's3'])).toEqual({ atkPct: 0.1, defPct: 0.16, hpPct: 0.09 });
    expect(sum([])).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });
    expect(sum([null, null, null])).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });
    expect(sumTreasureStats([])).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });
    // 浮点清洁：0.06+0.08 不应出现 0.14000000000000001
    expect(sum(['s1', 's2']).defPct).toBe(0.14);
    expect(sum(['s1', 's2', 's3']).atkPct).toBe(0.18);
  });

  it('sumTreasureStats：真实目录（3 件可掉 + legacy）每项 ≤0.20，单件 ≤0.08', () => {
    const real = TREASURES_CONFIG.treasures;
    for (const treasure of real) {
      const one = sumTreasureStats([treasure.id], real);
      expect(one.atkPct, treasure.id).toBeLessThanOrEqual(0.08);
      expect(one.defPct, treasure.id).toBeLessThanOrEqual(0.08);
      expect(one.hpPct, treasure.id).toBeLessThanOrEqual(0.08);
      expect(one.atkPct + one.defPct + one.hpPct, `${treasure.id} 至少一项 > 0`).toBeGreaterThan(0);
    }
    const droppableIds = real.filter(isDroppableTreasure).map((t) => t.id);
    // 最坏组合：任意三件（含全部高属性件）合计封顶 0.20
    for (let i = 0; i < droppableIds.length; i += 1) {
      for (let j = i + 1; j < droppableIds.length; j += 1) {
        for (let k = j + 1; k < droppableIds.length; k += 1) {
          const total = sumTreasureStats([droppableIds[i]!, droppableIds[j]!, droppableIds[k]!], real);
          expect(total.atkPct).toBeLessThanOrEqual(0.2);
          expect(total.defPct).toBeLessThanOrEqual(0.2);
          expect(total.hpPct).toBeLessThanOrEqual(0.2);
        }
      }
    }
  });

  it('applyTreasureStatsToUnits：atk/def/maxHp 四舍五入、hp 增量与 clamp、全队就地应用', () => {
    const stats: TreasureStats = { atkPct: 0.06, defPct: 0.08, hpPct: 0.12 };
    const units = [
      { id: 'tang', atk: 30, def: 12, maxHp: 100, hp: 100, hit: 95 },
      { id: 'wukong', atk: 25, def: 10, maxHp: 95, hp: 50, hit: 98 },
      { id: 'bajie', atk: 17, def: 7, maxHp: 80, hp: 80, hit: 90 },
    ];
    const returned = applyTreasureStatsToUnits(units, stats);
    expect(returned).toBe(units); // 就地修改并返回同一数组
    expect(units[0]).toEqual({ id: 'tang', atk: 32, def: 13, maxHp: 112, hp: 112, hit: 95 });
    // 25×1.06=26.5→27；10×1.08=10.8→11；95×1.12=106.4→106；hp=50+11=61（未满血按增量）
    expect(units[1]).toEqual({ id: 'wukong', atk: 27, def: 11, maxHp: 106, hp: 61, hit: 98 });
    // 17×1.06=18.02→18；7×1.08=7.56→8；80×1.12=89.6→90；hp=80+10=90
    expect(units[2]).toEqual({ id: 'bajie', atk: 18, def: 8, maxHp: 90, hp: 90, hit: 90 });
    // 零属性：数值不变（可重复调用不叠加）
    const snapshot = JSON.parse(JSON.stringify(units)) as typeof units;
    applyTreasureStatsToUnits(units, { atkPct: 0, defPct: 0, hpPct: 0 });
    expect(units).toEqual(snapshot);
  });

  it('applyTreasureStatsToUnits：Math.round 半数进位、hp 不超过新 maxHp、缺字段/空数组不抛错', () => {
    const rounding = [{ atk: 25, def: 5, maxHp: 50, hp: 50 }];
    applyTreasureStatsToUnits(rounding, { atkPct: 0.06, defPct: 0.1, hpPct: 0.01 });
    // 26.5→27；5.5→6；50×1.01=50.5→51（Math.round 半数向上）；hp=50+1=51
    expect(rounding[0]).toEqual({ atk: 27, def: 6, maxHp: 51, hp: 51 });
    // 仅 hpPct：maxHp 95×1.12=106.4→106，hp 95→106
    const onlyHp = [{ atk: 30, def: 12, maxHp: 95, hp: 95 }];
    applyTreasureStatsToUnits(onlyHp, { atkPct: 0, defPct: 0, hpPct: 0.12 });
    expect(onlyHp[0]).toEqual({ atk: 30, def: 12, maxHp: 106, hp: 106 });
    // 异常超上限血量应被 clamp 回新 maxHp
    const overflow = [{ atk: 10, def: 10, maxHp: 100, hp: 150 }];
    applyTreasureStatsToUnits(overflow, { atkPct: 0, defPct: 0, hpPct: 0 });
    expect(overflow[0]!.hp).toBe(100);
    // 空数组/缺字段不抛错
    expect(applyTreasureStatsToUnits([], { atkPct: 0.1, defPct: 0.1, hpPct: 0.1 })).toEqual([]);
    const emptyStats = [{ atk: 10, def: 10, maxHp: 10, hp: 10 }];
    applyTreasureStatsToUnits(emptyStats, {} as TreasureStats);
    expect(emptyStats[0]).toEqual({ atk: 10, def: 10, maxHp: 10, hp: 10 });
  });
});

describe('宝物状态：旧 9 件迁移与携带', () => {
  it('legacyOwnedTreasureIds：目录顺序过滤旧 9 件、仅 approved、旧 9 件集合齐全', () => {
    const real = TREASURES_CONFIG.treasures;
    const legacyIds = legacyOwnedTreasureIds(real);
    expect(legacyIds).toHaveLength(9);
    expect(new Set(legacyIds)).toEqual(new Set(LEGACY_OWNED_TREASURE_IDS));
    expect(legacyIds).toContain('zhaoyao-jing');
    // 目录顺序（与 normalizeOwnedTreasures 一致）
    expect(legacyIds).toEqual(normalizeOwnedTreasures(LEGACY_OWNED_TREASURE_IDS, real));
    expect(legacyIds).not.toContain('heiying-qiang');
    expect(legacyIds).not.toContain('suixin-tieguan-bing');
  });

  it('legacyOwnedTreasureIds：合成目录里缺件/未批准不返回，顺序跟随目录', () => {
    const synthCatalog: TreasureDef[] = [
      makeTreasure('jinnao', 'legendary'),
      makeTreasure('zhaoyao-jing', 'rare', { legacy: true, drop: disabledDrop(), effect: { kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' } }),
      asCandidate(makeTreasure('huangjin-sheng', 'rare')),
      makeTreasure('heiying-qiang', 'common'),
      makeTreasure('suixin-tieguan-bing', 'rare'),
      makeTreasure('renzhong-dai', 'legendary'),
    ];
    expect(legacyOwnedTreasureIds(synthCatalog)).toEqual(['jinnao', 'zhaoyao-jing', 'renzhong-dai']);
    expect(legacyOwnedTreasureIds([])).toEqual([]);
    expect(legacyOwnedTreasureIds([makeTreasure('alpha', 'common')])).toEqual([]);
  });

  it('defaultLegacyLoadout：按目录顺序取前 3 件有效，不足补 null', () => {
    const real = TREASURES_CONFIG.treasures;
    const owned = legacyOwnedTreasureIds(real);
    const loadout = defaultLegacyLoadout(owned, real);
    expect(loadout).toEqual([owned[0] ?? null, owned[1] ?? null, owned[2] ?? null]);
    expect(loadout).toHaveLength(3);
    expect(loadout.filter((id): id is string => typeof id === 'string')).toHaveLength(3);

    const synthCatalog: TreasureDef[] = [
      makeTreasure('jinnao', 'legendary'),
      makeTreasure('zhaoyao-jing', 'rare', { legacy: true, drop: disabledDrop(), effect: { kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' } }),
      makeTreasure('renzhong-dai', 'legendary'),
      asCandidate(makeTreasure('huangjin-sheng', 'rare')),
      makeTreasure('heiying-qiang', 'common'),
    ];
    expect(defaultLegacyLoadout(['jinnao', 'zhaoyao-jing', 'renzhong-dai'], synthCatalog)).toEqual([
      'jinnao',
      'zhaoyao-jing',
      'renzhong-dai',
    ]);
    expect(defaultLegacyLoadout(['zhaoyao-jing', 'jinnao'], synthCatalog)).toEqual(['jinnao', 'zhaoyao-jing', null]);
    expect(defaultLegacyLoadout(['jinnao'], synthCatalog)).toEqual(['jinnao', null, null]);
    expect(defaultLegacyLoadout([], synthCatalog)).toEqual([null, null, null]);
    // 未知/未批准/重复被剔除后再取前 3
    expect(
      defaultLegacyLoadout(
        ['unknown', 'renzhong-dai', 'huangjin-sheng', 'renzhong-dai', 'jinnao', 'heiying-qiang'],
        synthCatalog,
      ),
    ).toEqual(['jinnao', 'renzhong-dai', 'heiying-qiang']);
  });

  it('carriedTreasureIds：槽位顺序、owned 校验/缺省视为 owned、去重、≤3、过滤非法', () => {
    const alpha = makeTreasure('alpha', 'common');
    const beta = makeTreasure('beta', 'fine');
    const legacy = makeTreasure('legacy', 'rare', { legacy: true, drop: disabledDrop(), effect: { kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2, scope: 'all-enemies' } });
    const candidate = asCandidate(makeTreasure('candidate', 'rare'));
    const gamma = makeTreasure('gamma', 'rare');
    const delta = makeTreasure('delta', 'epic');
    const catalog: TreasureDef[] = [alpha, beta, legacy, candidate, gamma, delta];
    const owned = ['alpha', 'beta', 'gamma', 'delta', 'legacy'];
    expect(carriedTreasureIds(['gamma', null, 'alpha'], owned, catalog)).toEqual(['gamma', 'alpha']);
    expect(carriedTreasureIds([null, 'alpha', null], owned, catalog)).toEqual(['alpha']);
    expect(carriedTreasureIds(['gamma', 'alpha', 'beta'], owned, catalog)).toEqual(['gamma', 'alpha', 'beta']);
    // owned 缺省：把 loadout 视为 owned（仍校验目录/批准）
    expect(carriedTreasureIds(['gamma', null, 'alpha'], undefined, catalog)).toEqual(['gamma', 'alpha']);
    expect(carriedTreasureIds(['gamma', 'candidate', 'ghost'], undefined, catalog)).toEqual(['gamma']);
    // owned 排除 → 剔除
    expect(carriedTreasureIds(['gamma', 'alpha'], ['alpha'], catalog)).toEqual(['alpha']);
    expect(carriedTreasureIds(['gamma', 'alpha'], [], catalog)).toEqual([]);
    // 原位保槽：槽 1 重复、槽 2 未知 → null；第 4 项起忽略（beta/gamma/delta 不进入前 3 槽）
    expect(carriedTreasureIds(['alpha', 'alpha', 'ghost', 'candidate', 'beta', 'gamma', 'delta'], owned, catalog)).toEqual([
      'alpha',
    ]);
    expect(carriedTreasureIds([], owned, catalog)).toEqual([]);
    expect(carriedTreasureIds(null as never, owned, catalog)).toEqual([]);
    // legacy 已拥有且携带 → 允许（旧档可继续携带使用其合法主动效果）
    expect(carriedTreasureIds(['legacy', null, null], owned, catalog)).toEqual(['legacy']);
    // 未拥有 legacy → 剔除
    expect(carriedTreasureIds(['legacy', null, null], ['alpha'], catalog)).toEqual([]);
  });

  it('真实目录：旧档迁移得到 9 件 owned + 前 3 件默认 loadout，携带与属性可计算', () => {
    const real = TREASURES_CONFIG.treasures;
    const legacyIds = legacyOwnedTreasureIds(real);
    const loadout = defaultLegacyLoadout(legacyIds, real);
    const carried = carriedTreasureIds(loadout, legacyIds, real);
    expect(carried).toEqual(loadout.filter((id): id is string => typeof id === 'string'));
    expect(carried).toHaveLength(3);
    expect(carriedTreasureIds(loadout, undefined, real)).toEqual(carried);
    const stats = sumTreasureStats(loadout, real);
    expect(stats.atkPct).toBeGreaterThanOrEqual(0);
    expect(stats.atkPct).toBeLessThanOrEqual(0.2);
    expect(stats.defPct).toBeLessThanOrEqual(0.2);
    expect(stats.hpPct).toBeLessThanOrEqual(0.2);
    expect(stats.atkPct + stats.defPct + stats.hpPct).toBeGreaterThan(0);
  });
});
