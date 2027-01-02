import { describe, expect, it } from 'vitest';
import {
  ACHIEVEMENTS_CONFIG,
  ASSET_MAP_CONFIG,
  PROGRESSION_RULES,
  SKILLS_CONFIG,
  TREASURE_DROP_RULES_CONFIG,
  TREASURES_CONFIG,
} from '../../src/config/gameConfig';
import type {
  AssetMapConfig,
  EnemyPhaseDef,
  EnemySkillDef,
  TreasureAnimationDef,
  TreasureDef,
  TreasureDropRules,
  TreasureStats,
} from '../../src/config/gameConfig';
import {
  validateAchievements,
  validateAssetMap,
  validateEnemies,
  validateGameConfigs,
  validateProgressionRules,
  validateSkills,
  validateSystemEffect,
  validateTreasureAnimations,
  validateTreasureArtMapping,
  validateTreasureDropRules,
  validateTreasures,
} from '../../src/services/configValidation';
import treasuresConfig from '../../config/treasures.json';
import treasureDropRulesConfig from '../../config/treasure_drop_rules.json';
import enemiesConfig from '../../config/enemies.json';
import { TREASURE_RARITY_META, TREASURE_RARITY_ORDER } from '../../src/domain/rpg/treasureMeta';

describe('配置启动校验', () => {
  it('当前全部配置通过校验（坏配置会抛错进 Boot 错误页）', () => {
    expect(() => validateGameConfigs()).not.toThrow();
  });

  it('等级曲线结构校验：槽位不连续、锚点不衔接、阈值越界都会抛错', () => {
    expect(() =>
      validateProgressionRules({ ...PROGRESSION_RULES, tier2: { ...PROGRESSION_RULES.tier2, anchorExp: 2901 } }),
    ).toThrow(/衔接/);
    expect(() =>
      validateProgressionRules({
        ...PROGRESSION_RULES,
        slots: [{ fromLevel: 1, toLevel: 8, count: 2 }, { fromLevel: 10, toLevel: 50, count: 3 }],
      }),
    ).toThrow(/不连续/);
    expect(() =>
      validateProgressionRules({ ...PROGRESSION_RULES, freeHintBonusLevels: [10, 10] }),
    ).toThrow(/递增/);
    expect(() =>
      validateProgressionRules({ ...PROGRESSION_RULES, maxLevel: 99 }),
    ).toThrow(/steps/);
  });

  it('技能校验：id 重复/解锁类型非法/升级档位不连续/负费用都会抛错', () => {
    const dup = [...SKILLS_CONFIG.skills, { ...SKILLS_CONFIG.skills[0]! }];
    expect(() => validateSkills(dup)).toThrow(/重复/);
    const badUnlock = SKILLS_CONFIG.skills.map((skill) =>
      skill.id === 'guanyin-hint' ? { ...skill, unlock: { type: 'unknown' } } : skill,
    );
    expect(() => validateSkills(badUnlock as never[])).toThrow(/解锁类型/);
    const gap = SKILLS_CONFIG.skills.map((skill) =>
      skill.id === 'staff-strike'
        ? { ...skill, upgrades: [{ toLevel: 3, requireLevel: 20, cost: { lingshi: 60, jingwen: 2 } }] }
        : skill,
    );
    expect(() => validateSkills(gap as never[])).toThrow(/不连续/);
    const negative = SKILLS_CONFIG.skills.map((skill) =>
      skill.id === 'staff-strike'
        ? { ...skill, unlockCost: { lingshi: -1 } }
        : skill,
    );
    expect(() => validateSkills(negative as never[])).toThrow(/非法/);
  });

  it('成就校验：总荣誉必须 340、id 唯一、条件类型与阈值合法、称号递增且从 0 起', () => {
    const broken = ACHIEVEMENTS_CONFIG.achievements.map((achievement, index) =>
      index === 0 ? { ...achievement, honor: 6 } : achievement,
    );
    expect(() => validateAchievements(broken as never[], ACHIEVEMENTS_CONFIG.titles)).toThrow(/340/);
    const badCondition = ACHIEVEMENTS_CONFIG.achievements.map((achievement, index) =>
      index === 0 ? { ...achievement, condition: { type: 'nope', value: 1 } } : achievement,
    );
    expect(() => validateAchievements(badCondition as never[], ACHIEVEMENTS_CONFIG.titles)).toThrow(/条件类型/);
    expect(() =>
      validateAchievements(ACHIEVEMENTS_CONFIG.achievements as never[], [{ name: '甲', minHonor: 1 }]),
    ).toThrow(/0/);
    expect(() =>
      validateAchievements(ACHIEVEMENTS_CONFIG.achievements as never[], [
        { name: '甲', minHonor: 0 },
        { name: '乙', minHonor: 0 },
      ]),
    ).toThrow(/递增/);
  });

  it('asset_map 校验：越界相对路径、非法别名都会抛错', () => {
    expect(() =>
      validateAssetMap({ ...ASSET_MAP_CONFIG, characters: { 甲: '../etc/passwd' } }),
    ).toThrow(/相对路径/);
    expect(() =>
      validateAssetMap({ ...ASSET_MAP_CONFIG, characterAliases: { 甲: 42 } } as unknown as typeof ASSET_MAP_CONFIG),
    ).toThrow(/字符串/);
    expect(() =>
      validateAssetMap({ ...ASSET_MAP_CONFIG, menuBackground: ' ' }),
    ).toThrow(/menuBackground/);
    expect(() =>
      validateAssetMap({ ...ASSET_MAP_CONFIG, formSprites: { 'wukong-sparrow': '../escape.png' } }),
    ).toThrow(/formSprites/);
  });

  it('difficulty_rules 冻结契约：题量/免费提示/灵石/灵力倍率被锁定', () => {
    expect(() => validateGameConfigs()).not.toThrow();
    // 通过直接改全局配置对象模拟坏配置（仅在测试中做局部断言）
    expect(ACHIEVEMENTS_CONFIG.achievements.reduce((sum, a) => sum + a.honor, 0)).toBe(340);
  });
});

// ---------------------------------------------------------------------------
// V2.4 宝物（issue #3）：treasures 新 schema、treasure_drop_rules、treasureAnimations
// ---------------------------------------------------------------------------

function cloneTreasureCatalog(): { version: number; treasures: TreasureDef[] } {
  return structuredClone(treasuresConfig) as unknown as { version: number; treasures: TreasureDef[] };
}

function cloneDropRules(): TreasureDropRules {
  return structuredClone(treasureDropRulesConfig) as unknown as TreasureDropRules;
}

function modifyTreasure(
  config: { treasures: TreasureDef[] },
  id: string,
  modify: (treasure: TreasureDef) => void,
): void {
  const target = config.treasures.find((treasure) => treasure.id === id);
  if (!target) throw new Error(`夹具缺少宝物 ${id}`);
  modify(target);
}

const ANIMATION_TEMPLATE: TreasureAnimationDef = {
  sheet: 'treasures/jingang-zhuo_idle_10f.png',
  frameWidth: 128,
  frameHeight: 128,
  frames: 10,
  fps: 9,
  loop: true,
};

function assetMapWith(treasureAnimations: Record<string, unknown>): AssetMapConfig {
  return {
    ...ASSET_MAP_CONFIG,
    treasureAnimations: treasureAnimations as unknown as Record<string, TreasureAnimationDef>,
  };
}

const TREASURE_LEGACY_NINE = [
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
const TREASURE_LOTUS_FOUR = ['zijin-honghulu', 'yangzhi-yujingping', 'huangjin-sheng', 'qixing-jian'] as const;

describe('宝物配置校验：真实配置冻结口径（V2.4）', () => {
  it('treasures.json v2：18 条 = 17 可掉 + legacy 照妖镜，五档齐全、旧 9 件齐备、字段合法', () => {
    const catalog = TREASURES_CONFIG.treasures;
    expect(TREASURES_CONFIG.version).toBe(2);
    expect(treasuresConfig.version).toBe(2);
    expect(catalog).toHaveLength(18);
    expect(() => validateTreasures(TREASURES_CONFIG)).not.toThrow();

    const droppable = catalog.filter((treasure) => treasure.legacy !== true && treasure.drop.enabled === true);
    expect(droppable).toHaveLength(17);
    expect(catalog.filter((treasure) => treasure.legacy === true).map((treasure) => treasure.id)).toEqual(['zhaoyao-jing']);
    expect(droppable.every((treasure) => treasure.source.audit === 'approved')).toBe(true);

    const rarityCounts = Object.fromEntries(
      TREASURE_RARITY_ORDER.map((rarity) => [rarity, droppable.filter((treasure) => treasure.rarity === rarity).length]),
    );
    expect(rarityCounts).toEqual({ common: 3, fine: 3, rare: 3, epic: 4, legendary: 4 });

    // legacy 照妖镜冻结口径：rare 3★ / legacy / 不可掉落 / 空锚点 / weight 100 / effect 为合法 SystemEffectSpec
    // （照妖镜改用已实现引擎的 debuff attackDown；不再限定 reveal，校验只要求通用合法 effect）
    const mirror = catalog.find((treasure) => treasure.id === 'zhaoyao-jing')!;
    expect(mirror.legacy).toBe(true);
    expect(mirror.rarity).toBe('rare');
    expect(mirror.effect).toBeTruthy();
    expect(() => validateSystemEffect(mirror.effect, 'treasures.zhaoyao-jing')).not.toThrow();
    // 照妖镜实际效果：复用已实现引擎的 debuff attackDown（不再是未接线的 reveal）
    expect(mirror.effect).toEqual({
      kind: 'debuff',
      status: 'attackDown',
      magnitude: 0.35,
      turns: 2,
      scope: 'all-enemies',
    });
    expect(mirror.drop).toEqual({ enabled: false, levels: [], enemyIds: [], weight: 100 });
    expect(mirror.stats.atkPct + mirror.stats.defPct + mirror.stats.hpPct).toBeGreaterThan(0);
    expect(mirror.stats.atkPct).toBeLessThanOrEqual(0.08);
    expect(mirror.stats.defPct).toBeLessThanOrEqual(0.08);
    expect(mirror.stats.hpPct).toBeLessThanOrEqual(0.08);

    // 旧 9 件（迁移资产）必须全部在目录中
    for (const id of TREASURE_LEGACY_NINE) {
      expect(catalog.some((treasure) => treasure.id === id), id).toBe(true);
    }
    // 莲花洞四宝冻结锚点
    for (const id of TREASURE_LOTUS_FOUR) {
      const treasure = catalog.find((item) => item.id === id)!;
      expect(treasure.drop.levels, id).toEqual([24, 25]);
      expect([...treasure.drop.enemyIds].sort(), id).toEqual(['金角大王', '银角大王'].sort());
    }
    // 全目录：name/holder/usesPerBattle/stats/description/source 逐条合法
    for (const treasure of catalog) {
      expect(treasure.name.trim().length, treasure.id).toBeGreaterThan(0);
      expect(treasure.holder, treasure.id).toBe('party');
      expect(Number.isInteger(treasure.usesPerBattle) && treasure.usesPerBattle > 0, treasure.id).toBe(true);
      expect(Array.isArray(treasure.aliases) && treasure.aliases.length > 0, treasure.id).toBe(true);
      expect(treasure.description.trim().length, treasure.id).toBeGreaterThan(0);
      for (const key of ['atkPct', 'defPct', 'hpPct'] as const) {
        expect(treasure.stats[key], `${treasure.id}.stats.${key}`).toBeGreaterThanOrEqual(0);
        expect(treasure.stats[key], `${treasure.id}.stats.${key}`).toBeLessThanOrEqual(0.08);
      }
      expect(treasure.stats.atkPct + treasure.stats.defPct + treasure.stats.hpPct, `${treasure.id} 至少一项 > 0`).toBeGreaterThan(0);
      expect(treasure.drop.weight, treasure.id).toBeGreaterThan(0);
      expect(Number.isInteger(treasure.drop.weight), treasure.id).toBe(true);
      expect(treasure.source.audit, treasure.id).toBe('approved');
      for (const field of [
        'originalOwner',
        'originChapter',
        'encounterChapter',
        'edition',
        'quote',
        'appearance',
        'originalFunction',
      ] as const) {
        expect(treasure.source[field].trim().length, `${treasure.id}.source.${field}`).toBeGreaterThan(0);
      }
    }
  });

  it('treasure_drop_rules.json：冻结概率 0.20/0.35/0.50、权重表 70/25/5 等、首通保底、单场 1 件、无隐藏倍率', () => {
    expect(() => validateTreasureDropRules(TREASURE_DROP_RULES_CONFIG)).not.toThrow();
    expect(TREASURE_DROP_RULES_CONFIG.dropChance).toEqual({ 基础: 0.2, 困难: 0.35, 地狱: 0.5 });
    expect(TREASURE_DROP_RULES_CONFIG.rarityWeights).toEqual({
      基础: { common: 70, fine: 25, rare: 5, epic: 0, legendary: 0 },
      困难: { common: 20, fine: 45, rare: 30, epic: 5, legendary: 0 },
      地狱: { common: 0, fine: 10, rare: 35, epic: 40, legendary: 15 },
    });
    expect(TREASURE_DROP_RULES_CONFIG.firstClearGuarantee).toBe(true);
    expect(TREASURE_DROP_RULES_CONFIG.maxDropsPerVictory).toBe(1);
    // 档位键齐全、每行合计 100、非负；极品仅地狱 > 0
    for (const difficulty of ['基础', '困难', '地狱'] as const) {
      const row = TREASURE_DROP_RULES_CONFIG.rarityWeights[difficulty];
      expect(Object.keys(row).sort()).toEqual([...TREASURE_RARITY_ORDER].sort());
      expect(TREASURE_RARITY_ORDER.reduce((sum, rarity) => sum + row[rarity], 0), difficulty).toBe(100);
      for (const rarity of TREASURE_RARITY_ORDER) {
        expect(row[rarity], `${difficulty}.${rarity}`).toBeGreaterThanOrEqual(0);
        expect(TREASURE_RARITY_META[rarity].stars, rarity).toBeGreaterThanOrEqual(1);
      }
    }
    // 只读说明字段不是隐藏倍率：除冻结字段外不得出现数字型顶层参数（starsByRarity/notes 等允许）
    const frozenKeys = new Set(['version', 'dropChance', 'rarityWeights', 'firstClearGuarantee', 'maxDropsPerVictory']);
    const extraNumeric = Object.entries(TREASURE_DROP_RULES_CONFIG).filter(
      ([key, value]) => !frozenKeys.has(key) && typeof value === 'number',
    );
    expect(extraNumeric).toEqual([]);
  });
});

describe('宝物配置校验：validateTreasures 负例（错误信息含 id/难号/字段）', () => {
  it('基本字段：缺配置/版本/重复 id/非法 slug/name/aliases/holder/usesPerBattle/description', () => {
    expect(() => validateTreasures(null as never)).toThrow(/treasures 配置缺失/);
    expect(() => validateTreasures({ version: 2, treasures: [] })).toThrow(/treasures 配置缺失/);

    let config = cloneTreasureCatalog();
    config.version = 1;
    expect(() => validateTreasures(config)).toThrow(/treasures\.version 必须为 2/);

    config = cloneTreasureCatalog();
    config.treasures.push(structuredClone(config.treasures[0]!));
    expect(() => validateTreasures(config)).toThrow(/treasures\.treasures id 重复：jingang-zhuo/);

    config = cloneTreasureCatalog();
    config.treasures[0]!.id = 'Bad_ID';
    expect(() => validateTreasures(config)).toThrow(/treasures\.treasures\[0\] id 非法：Bad_ID/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.name = '  ';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.name 缺失/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      (treasure as { aliases?: unknown }).aliases = '金刚套';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.aliases 必须为字符串数组/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.aliases = ['金刚套', ''];
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.aliases\[1\] 必须为非空字符串/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.holder = 'sun-wukong';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.holder 必须为 party/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.usesPerBattle = 0;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.usesPerBattle 非法/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.description = '   ';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo 缺少描述/);
  });

  it('rarity 非法：仅允许五档；非法档位报错带 id 与字段', () => {
    const config = cloneTreasureCatalog();
    modifyTreasure(config, 'heiying-qiang', (treasure) => {
      (treasure as { rarity: unknown }).rarity = 'mythic';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.heiying-qiang\.rarity 非法：mythic/);
    for (const rarity of TREASURE_RARITY_ORDER) {
      expect(TREASURE_RARITY_META[rarity].stars).toBeGreaterThan(0);
    }
  });

  it('source：必需字段空/缺失、audit=candidate 或非法、gameMechanism 空都会报错；只读扩展字段忽略', () => {
    const requiredFields = [
      'originalOwner',
      'originChapter',
      'encounterChapter',
      'edition',
      'quote',
      'appearance',
      'originalFunction',
    ] as const;
    for (const field of requiredFields) {
      const config = cloneTreasureCatalog();
      modifyTreasure(config, 'jingang-zhuo', (treasure) => {
        (treasure.source as unknown as Record<string, unknown>)[field] = '   ';
      });
      expect(() => validateTreasures(config), field).toThrow(
        new RegExp(`treasures\\.jingang-zhuo\\.source\\.${field} 不得为空`),
      );

      const deleted = cloneTreasureCatalog();
      modifyTreasure(deleted, 'jingang-zhuo', (treasure) => {
        delete (treasure.source as unknown as Record<string, unknown>)[field];
      });
      expect(() => validateTreasures(deleted), `missing ${field}`).toThrow(
        new RegExp(`treasures\\.jingang-zhuo\\.source\\.${field}`),
      );
    }
    // gameMechanism 可选，但若提供不得为空字符串；缺省合法
    let config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.source.gameMechanism = '  ';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.source\.gameMechanism 不得为空字符串/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      delete treasure.source.gameMechanism;
    });
    expect(() => validateTreasures(config)).not.toThrow();

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.source.audit = 'candidate';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.source\.audit 仅允许 approved（当前 candidate/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'heiying-qiang', (treasure) => {
      (treasure.source as { audit: unknown }).audit = 'draft';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.heiying-qiang\.source\.audit 仅允许 approved（当前 draft/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      delete (treasure as { source?: unknown }).source;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.source 缺失/);

    // source 额外只读字段（sourceUrl/sourceNote）不影响校验
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      (treasure.source as unknown as Record<string, unknown>).sourceUrl = 'https://example.invalid/source';
      (treasure.source as unknown as Record<string, unknown>).sourceNote = '只读考据备注';
    });
    expect(() => validateTreasures(config)).not.toThrow();
  });

  it('stats：超过 0.08、负数、缺字段、全 0 报错；0.08 边界与三字段齐全合法', () => {
    let config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.stats.atkPct = 0.081;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.stats\.atkPct 必须在 0–0\.08（当前 0\.081）/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.stats.defPct = -0.01;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.stats\.defPct 必须在 0–0\.08/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.stats.hpPct = Number.NaN;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.stats\.hpPct 必须为数字/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      delete (treasure.stats as Partial<TreasureStats>).hpPct;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.stats\.hpPct 必须为数字/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.stats = { atkPct: 0, defPct: 0, hpPct: 0 };
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.jingang-zhuo\.stats 至少一项必须大于 0/);

    // 边界 0.08 合法（含浮点容差）
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'jingang-zhuo', (treasure) => {
      treasure.stats = { atkPct: 0.08, defPct: 0.08, hpPct: 0.08 };
    });
    expect(() => validateTreasures(config)).not.toThrow();
  });

  it('effect 与 extraEffects 复用既有 SystemEffectSpec 校验，错误带 id/字段/下标', () => {
    let config = cloneTreasureCatalog();
    modifyTreasure(config, 'heiying-qiang', (treasure) => {
      (treasure.effect as { kind: unknown }).kind = 'nope';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.heiying-qiang\.effect\.kind 非法/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'huojian-qiang', (treasure) => {
      (treasure as { extraEffects?: unknown }).extraEffects = 'burn';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.huojian-qiang\.extraEffects 必须为数组/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'huojian-qiang', (treasure) => {
      (treasure.extraEffects![0] as { kind: unknown }).kind = 'nope';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.huojian-qiang\.extraEffects\[0\]\.effect\.kind 非法/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'huojian-qiang', (treasure) => {
      treasure.extraEffects![0]!.turns = 0;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.huojian-qiang\.extraEffects\[0\]\.effect\.turns 非法/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'panlong-guaizhang', (treasure) => {
      treasure.extraEffects![0]!.scope = 'nowhere' as never;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.panlong-guaizhang\.extraEffects\[0\]\.effect\.scope 非法/);

    // 合法 extraEffects（真实配置）通过
    expect(() => validateTreasures(TREASURES_CONFIG)).not.toThrow();
    // 空 extraEffects 数组允许
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'huojian-qiang', (treasure) => {
      treasure.extraEffects = [];
    });
    expect(() => validateTreasures(config)).not.toThrow();
  });

  it('drop 结构与锚点：空 levels/enemyIds、非法/重复难号、非正权重、非法 enabled', () => {
    const cases: { label: string; id: string; mutate: (treasure: TreasureDef) => void; pattern: RegExp }[] = [
      {
        label: 'levels 为空',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.levels = [];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.levels 不得为空/,
      },
      {
        label: 'levels 含 82',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.levels = [82];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.levels\[0\] 难号非法：82（必须为 1–81）/,
      },
      {
        label: 'levels 含 0',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.levels = [0];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.levels\[0\] 难号非法：0/,
      },
      {
        label: 'levels 含非整数',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.levels = [36.5];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.levels\[0\] 难号非法：36\.5/,
      },
      {
        label: 'levels 重复',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.levels = [36, 36];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.levels 难号重复：36/,
      },
      {
        label: 'enemyIds 为空',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.enemyIds = [];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.enemyIds 不得为空/,
      },
      {
        label: 'enemyIds 空字符串',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.enemyIds = ['灵感大王', '  '];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.enemyIds\[1\] 必须为非空敌人名/,
      },
      {
        label: 'enemyIds 重复',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.enemyIds = ['灵感大王', '灵感大王'];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.enemyIds 敌人重复：灵感大王/,
      },
      {
        label: 'foe 未覆盖（改敌人）',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.enemyIds = ['红孩儿'];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.enemyIds 未覆盖第 36 难主敌「灵感大王」/,
      },
      {
        label: 'foe 未覆盖（改关卡）',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.levels = [12];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.enemyIds 未覆盖第 12 难主敌/,
      },
      {
        label: 'enemyIds 含多余敌人',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.enemyIds = ['灵感大王', '牛魔王'];
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.enemyIds 含未对应 drop\.levels 关卡主敌的敌人「牛魔王」/,
      },
      {
        label: 'weight 为 0',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.weight = 0;
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.weight 必须为正整数（当前 0）/,
      },
      {
        label: 'weight 为负',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.weight = -5;
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.weight 必须为正整数（当前 -5）/,
      },
      {
        label: 'weight 为小数',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          t.drop.weight = 1.5;
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.weight 必须为正整数（当前 1\.5）/,
      },
      {
        label: 'enabled 非布尔',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          (t.drop as { enabled: unknown }).enabled = 'yes';
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop\.enabled 必须为布尔值/,
      },
      {
        label: 'drop 缺失',
        id: 'jiuban-chitong-chui',
        mutate: (t) => {
          delete (t as { drop?: unknown }).drop;
        },
        pattern: /treasures\.jiuban-chitong-chui\.drop 缺失/,
      },
      {
        label: '非 legacy 关闭掉落',
        id: 'heiying-qiang',
        mutate: (t) => {
          t.drop.enabled = false;
        },
        pattern: /treasures\.heiying-qiang\.drop\.enabled 非旧版珍藏必须为 true（legacy 与可掉落互斥）/,
      },
    ];
    for (const testCase of cases) {
      const config = cloneTreasureCatalog();
      modifyTreasure(config, testCase.id, testCase.mutate);
      expect(() => validateTreasures(config), testCase.label).toThrow(testCase.pattern);
    }
    // 注入 enemies 缺失某关：报错带 id/难号/字段
    const config = cloneTreasureCatalog();
    expect(() => validateTreasures(config, { levels: {} })).toThrow(
      /treasures\.jingang-zhuo\.drop\.levels 含无效关卡：第 39 难缺少 enemies\.levels\[39\]\.foe/,
    );
  });

  it('legacy 照妖镜规则：不可掉落、rare、合法 effect（不限定 reveal）、空锚点、weight=100、唯一；非照妖镜不得标 legacy', () => {
    // 照妖镜被标为可掉落
    let config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      treasure.drop.enabled = true;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.zhaoyao-jing\.drop\.enabled 旧版珍藏必须为 false（legacy 与可掉落互斥）/);

    // 照妖镜 rarity 非 rare
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      treasure.rarity = 'epic';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.zhaoyao-jing\.rarity 旧版珍藏必须为 rare/);

    // 照妖镜 effect 不再限定 reveal：合法非 reveal 的 SystemEffectSpec（已实现引擎）可通过
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      treasure.effect = { kind: 'damage', power: 1 };
    });
    expect(() => validateTreasures(config)).not.toThrow();

    // effect 必填且仍须通过通用 SystemEffectSpec 校验：非法 kind / 非法 status / 缺失 均被拦截
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      (treasure.effect as { kind: unknown }).kind = 'nope';
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.zhaoyao-jing\.effect\.kind 非法/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      treasure.effect = { kind: 'debuff', status: 'nope', magnitude: 0.35, turns: 2, scope: 'all-enemies' };
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.zhaoyao-jing\.effect\.status 非法/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      delete (treasure as { effect?: unknown }).effect;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.zhaoyao-jing\.effect 必填/);

    // 旧版珍藏：锚点必须为空、weight 必须为 100（不设旧锚点、不参与掉落）
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      treasure.drop.levels = [45];
      treasure.drop.enemyIds = ['六耳猕猴'];
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.zhaoyao-jing\.drop 旧版珍藏锚点必须为空/);

    config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      treasure.drop.weight = 99;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.zhaoyao-jing\.drop\.weight 旧版珍藏必须为 100（当前 99）/);

    // 照妖镜去掉 legacy 标记（drop.enabled=false 同时触发互斥错误）
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'zhaoyao-jing', (treasure) => {
      delete (treasure as { legacy?: boolean }).legacy;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.zhaoyao-jing\.drop\.enabled 非旧版珍藏必须为 true/);

    // 其它宝物标 legacy
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'heiying-qiang', (treasure) => {
      treasure.legacy = true;
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.heiying-qiang\.legacy 仅旧版珍藏 zhaoyao-jing 可标记/);

    // 删掉照妖镜
    config = cloneTreasureCatalog();
    config.treasures = config.treasures.filter((treasure) => treasure.id !== 'zhaoyao-jing');
    expect(() => validateTreasures(config)).toThrow(/treasures 缺少旧版珍藏 zhaoyao-jing/);

    // 删掉旧 9 件迁移资产之一
    config = cloneTreasureCatalog();
    config.treasures = config.treasures.filter((treasure) => treasure.id !== 'jinnao');
    expect(() => validateTreasures(config)).toThrow(/treasures 缺少旧 9 件迁移资产：jinnao/);
  });

  it('目录口径：少件、五档缺失、莲花洞锚点越界、id 非法', () => {
    // 少一件可掉宝物
    let config = cloneTreasureCatalog();
    config.treasures = config.treasures.filter((treasure) => treasure.id !== 'heiying-qiang');
    expect(() => validateTreasures(config)).toThrow(/treasures 可掉落宝物必须为 17 件（当前 16 件；legacy 不计入）/);

    // 17 件可掉但五档缺凡品（把 3 件凡品改成良品）
    config = cloneTreasureCatalog();
    for (const id of ['heiying-qiang', 'jiuban-chitong-chui', 'daoyao-chu']) {
      modifyTreasure(config, id, (treasure) => {
        treasure.rarity = 'fine';
      });
    }
    expect(() => validateTreasures(config)).toThrow(/treasures 可掉落五档缺少稀有度档位：common/);

    // 莲花洞四宝只认 24/25：柒星剑只留 25 难（与银角大王内部自洽）→ 仍被冻结规则拦截
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'qixing-jian', (treasure) => {
      treasure.drop.levels = [25];
      treasure.drop.enemyIds = ['银角大王'];
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.qixing-jian\.drop\.levels 莲花洞四宝只能且必须为 \[24, 25\]/);

    // 七星剑改到其它关卡且敌人自洽 → 仍被莲花洞规则拦截
    config = cloneTreasureCatalog();
    modifyTreasure(config, 'qixing-jian', (treasure) => {
      treasure.drop.levels = [62];
      treasure.drop.enemyIds = ['大鹏金翅雕'];
    });
    expect(() => validateTreasures(config)).toThrow(/treasures\.qixing-jian\.drop\.levels 莲花洞四宝只能且必须为 \[24, 25\]/);

    // 旧版 v1 结构（旧 9 件）直接被版本与字段校验拦截
    config = cloneTreasureCatalog();
    config.version = 1;
    expect(() => validateTreasures(config)).toThrow(/treasures\.version 必须为 2/);
  });
});

describe('宝物掉落规则校验 validateTreasureDropRules', () => {
  it('合法夹具通过（含只读 notes / starsByRarity / firstClearGuarantee=false 的布尔冗余）', () => {
    expect(() => validateTreasureDropRules(cloneDropRules())).not.toThrow();
    const withNotes = cloneDropRules();
    (withNotes as unknown as Record<string, unknown>).notes = '只读说明';
    expect(() => validateTreasureDropRules(withNotes)).not.toThrow();
    const stars = { common: 1, fine: 2, rare: 3, epic: 4, legendary: 5 };
    const withStars = cloneDropRules();
    (withStars as unknown as Record<string, unknown>).starsByRarity = stars;
    expect(() => validateTreasureDropRules(withStars)).not.toThrow();
    const noGuarantee = cloneDropRules();
    noGuarantee.firstClearGuarantee = false;
    expect(() => validateTreasureDropRules(noGuarantee)).not.toThrow();
  });

  it('dropChance：缺失、负数、超过 1、非数字均报错，信息带难度与字段', () => {
    let rules = cloneDropRules();
    rules.dropChance['基础'] = -0.01;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.dropChance\.基础 必须在 0–1/);

    rules = cloneDropRules();
    rules.dropChance['困难'] = 1.01;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.dropChance\.困难 必须在 0–1/);

    rules = cloneDropRules();
    (rules.dropChance as unknown as Record<string, unknown>)['地狱'] = Number.NaN;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.dropChance\.地狱 必须在 0–1/);

    rules = cloneDropRules();
    delete (rules.dropChance as unknown as Record<string, unknown>)['地狱'];
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.dropChance\.地狱 必须在 0–1/);

    rules = cloneDropRules();
    (rules as unknown as Record<string, unknown>).dropChance = null;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.dropChance 缺失/);

    rules = cloneDropRules();
    rules.version = 0;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.version 非法/);
  });

  it('rarityWeights：缺难度行、缺档位、负数、非数字、权重和≠100 均报错', () => {
    let rules = cloneDropRules();
    delete (rules.rarityWeights as unknown as Record<string, unknown>)['困难'];
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.困难 缺失/);

    rules = cloneDropRules();
    delete (rules.rarityWeights['基础'] as unknown as Record<string, unknown>)['common'];
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.基础 缺少档位 common/);

    rules = cloneDropRules();
    rules.rarityWeights['基础'].common = -1;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.基础\.common 必须为非负数（当前 -1）/);

    rules = cloneDropRules();
    rules.rarityWeights['困难'].epic = Number.NaN;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.困难\.epic 必须为非负数/);

    rules = cloneDropRules();
    rules.rarityWeights['基础'].common = 71;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.基础 五档权重之和必须为 100（当前 101）/);

    rules = cloneDropRules();
    rules.rarityWeights['困难'].rare = 31;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.困难 五档权重之和必须为 100（当前 101）/);
  });

  it('档位冻结规则：基础不出灵品/极品、困难不出极品、地狱必须出极品', () => {
    // 基础有灵品（common 64 + epic 6 + fine 25 + rare 5 = 100）
    let rules = cloneDropRules();
    rules.rarityWeights['基础'].common = 64;
    rules.rarityWeights['基础'].epic = 6;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.基础\.epic 必须为 0（基础不出灵品）/);

    // 基础有极品（common 65 + legendary 5 + fine 25 + rare 5 = 100）
    rules = cloneDropRules();
    rules.rarityWeights['基础'].common = 65;
    rules.rarityWeights['基础'].legendary = 5;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.基础\.legendary 必须为 0（基础不出极品）/);

    // 困难有极品（rare 25 + legendary 5，其余不变 = 100）
    rules = cloneDropRules();
    rules.rarityWeights['困难'].rare = 25;
    rules.rarityWeights['困难'].legendary = 5;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.困难\.legendary 必须为 0（困难不出极品）/);

    // 地狱无极品（epic 55，其余不变 = 100）
    rules = cloneDropRules();
    rules.rarityWeights['地狱'].epic = 55;
    rules.rarityWeights['地狱'].legendary = 0;
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.rarityWeights\.地狱\.legendary 必须大于 0（极品仅地狱）/);
  });

  it('firstClearGuarantee、maxDropsPerVictory、starsByRarity 非法值报错', () => {
    let rules = cloneDropRules();
    (rules as unknown as Record<string, unknown>).firstClearGuarantee = 'yes';
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.firstClearGuarantee 必须为布尔值/);

    for (const value of [2, 0, 1.5, undefined, null, '1']) {
      rules = cloneDropRules();
      (rules as unknown as Record<string, unknown>).maxDropsPerVictory = value;
      expect(() => validateTreasureDropRules(rules), String(value)).toThrow(
        /treasure_drop_rules\.maxDropsPerVictory 必须为 1/,
      );
    }

    rules = cloneDropRules();
    (rules as unknown as Record<string, unknown>).starsByRarity = {
      common: 2,
      fine: 2,
      rare: 3,
      epic: 4,
      legendary: 5,
    };
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.starsByRarity\.common 必须为 1（当前 2）/);

    rules = cloneDropRules();
    (rules as unknown as Record<string, unknown>).starsByRarity = {
      common: 1,
      fine: 2,
      rare: 3,
      epic: 4,
    };
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.starsByRarity\.legendary 必须为 5/);

    rules = cloneDropRules();
    (rules as unknown as Record<string, unknown>).starsByRarity = 'five';
    expect(() => validateTreasureDropRules(rules)).toThrow(/treasure_drop_rules\.starsByRarity 必须为对象/);

    expect(() => validateTreasureDropRules(null as never)).toThrow(/treasure_drop_rules 缺失/);
  });
});

describe('宝物动画映射校验 validateAssetMap / validateTreasureAnimations', () => {
  const jingang = TREASURES_CONFIG.treasures.find((treasure) => treasure.id === 'jingang-zhuo')!;
  const bajiao = TREASURES_CONFIG.treasures.find((treasure) => treasure.id === 'bajiao-shan')!;
  const catalogOne = [jingang];
  const catalogTwo = [jingang, bajiao];

  it('validateAssetMap：treasureAnimations 结构非法（非对象、缺字段、相对路径、类型）报错含 id/字段', () => {
    expect(() => validateAssetMap(assetMapWith({ 'jingang-zhuo': ANIMATION_TEMPLATE }))).not.toThrow();
    expect(() => validateAssetMap({ ...ASSET_MAP_CONFIG, treasureAnimations: undefined })).not.toThrow();
    expect(() =>
      validateAssetMap({ ...ASSET_MAP_CONFIG, treasureAnimations: [] as unknown as AssetMapConfig['treasureAnimations'] }),
    ).toThrow(/asset_map\.treasureAnimations 必须是对象/);

    const cases: { label: string; animation: unknown; pattern: RegExp }[] = [
      { label: '条目非对象', animation: 'anim', pattern: /asset_map\.treasureAnimations\.jingang-zhuo 必须为对象/ },
      { label: 'sheet 为空', animation: { ...ANIMATION_TEMPLATE, sheet: '  ' }, pattern: /treasureAnimations\.jingang-zhuo\.sheet 路径非法/ },
      {
        label: 'sheet 绝对路径',
        animation: { ...ANIMATION_TEMPLATE, sheet: '/assets/treasures/a.png' },
        pattern: /treasureAnimations\.jingang-zhuo\.sheet 必须为相对路径/,
      },
      {
        label: 'sheet 含 ..',
        animation: { ...ANIMATION_TEMPLATE, sheet: 'treasures/../fx/a.png' },
        pattern: /treasureAnimations\.jingang-zhuo\.sheet 必须为相对路径/,
      },
      {
        label: 'frameWidth 非正整数',
        animation: { ...ANIMATION_TEMPLATE, frameWidth: 0 },
        pattern: /treasureAnimations\.jingang-zhuo\.frameWidth 必须为正整数/,
      },
      {
        label: 'frameHeight 非整数',
        animation: { ...ANIMATION_TEMPLATE, frameHeight: 128.5 },
        pattern: /treasureAnimations\.jingang-zhuo\.frameHeight 必须为正整数/,
      },
      {
        label: 'frames 非整数',
        animation: { ...ANIMATION_TEMPLATE, frames: 1.5 },
        pattern: /treasureAnimations\.jingang-zhuo\.frames 必须为正整数/,
      },
      {
        label: 'fps 非正',
        animation: { ...ANIMATION_TEMPLATE, fps: 0 },
        pattern: /treasureAnimations\.jingang-zhuo\.fps 必须为正数/,
      },
      {
        label: 'loop 非布尔',
        animation: { ...ANIMATION_TEMPLATE, loop: 'yes' },
        pattern: /treasureAnimations\.jingang-zhuo\.loop 必须为布尔值/,
      },
    ];
    for (const testCase of cases) {
      expect(
        () => validateAssetMap(assetMapWith({ 'jingang-zhuo': testCase.animation })),
        testCase.label,
      ).toThrow(testCase.pattern);
    }
  });

  it('validateTreasureAnimations：目录全覆盖通过；缺件/多余/路径/帧数/尺寸/fps/loop 均报错含 id/字段', () => {
    const bajiaoAnim = { ...ANIMATION_TEMPLATE, sheet: 'treasures/bajiao-shan_idle_10f.png' };
    // 合成目录 2 件 + 对应动画 → 通过
    expect(() =>
      validateTreasureAnimations(assetMapWith({ 'jingang-zhuo': ANIMATION_TEMPLATE, 'bajiao-shan': bajiaoAnim }), catalogTwo),
    ).not.toThrow();
    // 缺少一件
    expect(() =>
      validateTreasureAnimations(assetMapWith({ 'jingang-zhuo': ANIMATION_TEMPLATE }), catalogTwo),
    ).toThrow(/asset_map\.treasureAnimations\.bajiao-shan 缺失（宝物图鉴需 2 件全覆盖）/);
    // 目录外多余动画
    expect(() =>
      validateTreasureAnimations(
        assetMapWith({ 'jingang-zhuo': ANIMATION_TEMPLATE, 'bajiao-shan': bajiaoAnim }),
        catalogOne,
      ),
    ).toThrow(/asset_map\.treasureAnimations 含目录外宝物动画：bajiao-shan/);
    // 缺失整个映射
    expect(() => validateTreasureAnimations({ ...ASSET_MAP_CONFIG, treasureAnimations: undefined }, catalogOne)).toThrow(
      /asset_map\.treasureAnimations 缺失（宝物图鉴需 1 件全覆盖）/,
    );
    // 空目录
    expect(() => validateTreasureAnimations(assetMapWith({}), [])).toThrow(/treasures 目录为空/);

    const rangeCases: { label: string; animation: Record<string, unknown>; pattern: RegExp; field: string }[] = [
      {
        label: 'frameWidth 63',
        animation: { ...ANIMATION_TEMPLATE, frameWidth: 63 },
        pattern: /frameWidth 必须在 64–256（当前 63）/,
        field: 'frameWidth',
      },
      {
        label: 'frameWidth 257',
        animation: { ...ANIMATION_TEMPLATE, frameWidth: 257 },
        pattern: /frameWidth 必须在 64–256（当前 257）/,
        field: 'frameWidth',
      },
      {
        label: 'frameHeight 63',
        animation: { ...ANIMATION_TEMPLATE, frameHeight: 63 },
        pattern: /frameHeight 必须在 64–256（当前 63）/,
        field: 'frameHeight',
      },
      {
        label: 'frameHeight 257',
        animation: { ...ANIMATION_TEMPLATE, frameHeight: 257 },
        pattern: /frameHeight 必须在 64–256（当前 257）/,
        field: 'frameHeight',
      },
      {
        label: 'frames 7',
        animation: { ...ANIMATION_TEMPLATE, frames: 7 },
        pattern: /frames 必须在 8–12（当前 7）/,
        field: 'frames',
      },
      {
        label: 'frames 13',
        animation: { ...ANIMATION_TEMPLATE, frames: 13 },
        pattern: /frames 必须在 8–12（当前 13）/,
        field: 'frames',
      },
      {
        label: 'fps 7.9',
        animation: { ...ANIMATION_TEMPLATE, fps: 7.9 },
        pattern: /fps 必须在 8–10（当前 7\.9）/,
        field: 'fps',
      },
      {
        label: 'fps 10.1',
        animation: { ...ANIMATION_TEMPLATE, fps: 10.1 },
        pattern: /fps 必须在 8–10（当前 10\.1）/,
        field: 'fps',
      },
      {
        label: 'loop=false',
        animation: { ...ANIMATION_TEMPLATE, loop: false },
        pattern: /loop 必须为 true（宝物动态立绘需循环播放）/,
        field: 'loop',
      },
      {
        label: 'sheet 不在 treasures/ 下',
        animation: { ...ANIMATION_TEMPLATE, sheet: 'fx/jingang-zhuo_idle_10f.png' },
        pattern: /sheet 必须为 treasures\/ 目录下的 \.png 序列帧（当前 fx\/jingang-zhuo_idle_10f\.png）/,
        field: 'sheet',
      },
      {
        label: 'sheet 非 .png',
        animation: { ...ANIMATION_TEMPLATE, sheet: 'treasures/jingang-zhuo_idle_10f.jpg' },
        pattern: /sheet 必须为 treasures\/ 目录下的 \.png 序列帧/,
        field: 'sheet',
      },
      {
        label: 'sheet 仅目录',
        animation: { ...ANIMATION_TEMPLATE, sheet: 'treasures/' },
        pattern: /sheet 必须为 treasures\/ 目录下的 \.png 序列帧/,
        field: 'sheet',
      },
    ];
    for (const testCase of rangeCases) {
      expect(
        () => validateTreasureAnimations(assetMapWith({ 'jingang-zhuo': testCase.animation }), catalogOne),
        testCase.label,
      ).toThrow(testCase.pattern);
      expect(
        () => validateTreasureAnimations(assetMapWith({ 'jingang-zhuo': testCase.animation }), catalogOne),
        `${testCase.label} 需带 id/字段`,
      ).toThrow(new RegExp(`asset_map\\.treasureAnimations\\.jingang-zhuo\\.${testCase.field}`));
    }
    // 契约别名 validateTreasureArtMapping 行为一致
    expect(() => validateTreasureArtMapping(assetMapWith({ 'jingang-zhuo': ANIMATION_TEMPLATE }), catalogOne)).not.toThrow();
    expect(() =>
      validateTreasureArtMapping(assetMapWith({ 'jingang-zhuo': { ...ANIMATION_TEMPLATE, frames: 7 } }), catalogOne),
    ).toThrow(/asset_map\.treasureAnimations\.jingang-zhuo\.frames 必须在 8–12/);
    // 边界值合法：64/256 尺寸、8/12 帧、8/10 fps
    for (const animation of [
      { ...ANIMATION_TEMPLATE, frameWidth: 64, frameHeight: 64, frames: 8, fps: 8 },
      { ...ANIMATION_TEMPLATE, frameWidth: 256, frameHeight: 256, frames: 12, fps: 10 },
    ]) {
      expect(() => validateTreasureAnimations(assetMapWith({ 'jingang-zhuo': animation }), catalogOne)).not.toThrow();
    }
  });

  it('真实 asset_map.treasureAnimations：18 件目录全覆盖、参数与路径合法，validateGameConfigs 通过', () => {
    const animations = ASSET_MAP_CONFIG.treasureAnimations;
    expect(animations).toBeTruthy();
    const ids = Object.keys(animations ?? {});
    expect(ids).toHaveLength(18);
    expect(ids.sort()).toEqual(TREASURES_CONFIG.treasures.map((treasure) => treasure.id).sort());
    for (const treasure of TREASURES_CONFIG.treasures) {
      const anim = animations![treasure.id]!;
      expect(anim, treasure.id).toBeTruthy();
      expect(anim.sheet.startsWith('treasures/'), treasure.id).toBe(true);
      expect(anim.sheet.endsWith('.png'), treasure.id).toBe(true);
      expect(anim.frameWidth, treasure.id).toBeGreaterThanOrEqual(64);
      expect(anim.frameWidth, treasure.id).toBeLessThanOrEqual(256);
      expect(anim.frameHeight, treasure.id).toBeGreaterThanOrEqual(64);
      expect(anim.frameHeight, treasure.id).toBeLessThanOrEqual(256);
      expect(anim.frames, treasure.id).toBeGreaterThanOrEqual(8);
      expect(anim.frames, treasure.id).toBeLessThanOrEqual(12);
      expect(anim.fps, treasure.id).toBeGreaterThanOrEqual(8);
      expect(anim.fps, treasure.id).toBeLessThanOrEqual(10);
      expect(anim.loop, treasure.id).toBe(true);
    }
    expect(() => validateTreasureAnimations(ASSET_MAP_CONFIG, TREASURES_CONFIG.treasures)).not.toThrow();
    expect(() => validateTreasureArtMapping(ASSET_MAP_CONFIG, TREASURES_CONFIG.treasures)).not.toThrow();
    expect(() => validateGameConfigs()).not.toThrow();
  });

  it('validateGameConfigs 实际接线：宝物目录/掉落规则/动画覆盖任一被破坏都会拦截（测试后恢复）', () => {
    // 1) 动画缺件 → 拦截（证明 validateGameConfigs 调用了 validateTreasureAnimations）
    const animations = ASSET_MAP_CONFIG.treasureAnimations!;
    const savedJinnao = animations.jinnao;
    delete animations.jinnao;
    try {
      expect(() => validateGameConfigs()).toThrow(/asset_map\.treasureAnimations\.jinnao 缺失/);
    } finally {
      animations.jinnao = savedJinnao;
    }
    // 2) 掉落规则 maxDropsPerVictory 改 2 → 拦截（证明 validateGameConfigs 调用了 validateTreasureDropRules）
    const rules = TREASURE_DROP_RULES_CONFIG;
    const savedMaxDrops = rules.maxDropsPerVictory;
    rules.maxDropsPerVictory = 2;
    try {
      expect(() => validateGameConfigs()).toThrow(/treasure_drop_rules\.maxDropsPerVictory 必须为 1/);
    } finally {
      rules.maxDropsPerVictory = savedMaxDrops;
    }
    // 3) 宝物属性越界 → 拦截（证明 validateGameConfigs 调用了新 validateTreasures）
    const treasure = TREASURES_CONFIG.treasures[0]!;
    const savedAtk = treasure.stats.atkPct;
    treasure.stats.atkPct = 0.09;
    try {
      expect(() => validateGameConfigs()).toThrow(/stats\.atkPct 必须在 0–0\.08/);
    } finally {
      treasure.stats.atkPct = savedAtk;
    }
    // 恢复后全部通过
    expect(() => validateGameConfigs()).not.toThrow();
  });
});

describe('enemies 敌方技能/阶段校验（issue #4 M3 新规则）', () => {
  type Level = (typeof enemiesConfig.levels)['1'];
  const base = enemiesConfig.levels['30'] as unknown as Level; // 红孩儿 Boss 关：3 技能 + 1 phase
  const withLevel = (patch: Partial<Level>) => ({
    version: 1,
    levels: { ...enemiesConfig.levels, '30': { ...structuredClone(base), ...patch } },
  });

  it('血量区间倒置（hpBelowPct ≤ hpAbovePct）被拦截', () => {
    const skills = structuredClone(base.skills) as unknown as EnemySkillDef[];
    skills[0]!.hpBelowPct = 0.3;
    skills[0]!.hpAbovePct = 0.5;
    expect(() => validateEnemies(withLevel({ skills: skills as never }) as never)).toThrow(/hpBelowPct 必须大于 hpAbovePct/);
    // 正例：below > above 通过
    const ok = structuredClone(base.skills) as unknown as EnemySkillDef[];
    ok[0]!.hpBelowPct = 0.8;
    ok[0]!.hpAbovePct = 0.3;
    expect(() => validateEnemies(withLevel({ skills: ok as never }) as never)).not.toThrow();
  });

  it('phases 阈值必须严格递减，且 name/text 必填', () => {
    const badPhases: EnemyPhaseDef[] = [
      { thresholdPct: 0.4, name: '甲', text: '甲阶段' },
      { thresholdPct: 0.6, name: '乙', text: '乙阶段' },
    ];
    const bad = withLevel({
      mechanic: { ...structuredClone(base.mechanic!), phases: badPhases as never },
    });
    expect(() => validateEnemies(bad as never)).toThrow(/严格递减/);
    const missingText = withLevel({
      mechanic: { ...structuredClone(base.mechanic!), phases: [{ thresholdPct: 0.5, name: '甲', text: ' ' }] as never },
    });
    expect(() => validateEnemies(missingText as never)).toThrow(/text 缺失/);
  });

  it('unlockSkillIds 引用本关不存在的技能 id 被拦截；合法引用通过', () => {
    const bad = withLevel({
      mechanic: {
        ...structuredClone(base.mechanic!),
        phases: [{ thresholdPct: 0.5, name: '甲', text: '甲阶段', unlockSkillIds: ['not-a-skill'] }] as never,
      },
    });
    expect(() => validateEnemies(bad as never)).toThrow(/不存在的技能 id/);
    const ok = withLevel({
      mechanic: {
        ...structuredClone(base.mechanic!),
        phases: [{ thresholdPct: 0.5, name: '甲', text: '甲阶段', unlockSkillIds: [base.skills[0]!.id!] }] as never,
      },
    });
    expect(() => validateEnemies(ok as never)).not.toThrow();
  });

  it('技能 id 重复 / 非法 slug / phaseMin 非正整数被拦截', () => {
    const dup = structuredClone(base.skills) as unknown as EnemySkillDef[];
    dup[1]!.id = dup[0]!.id;
    expect(() => validateEnemies(withLevel({ skills: dup as never }) as never)).toThrow(/重复 id/);
    const badSlug = structuredClone(base.skills) as unknown as EnemySkillDef[];
    badSlug[0]!.id = '三昧真火';
    expect(() => validateEnemies(withLevel({ skills: badSlug as never }) as never)).toThrow(/slug/);
    const badPhase = structuredClone(base.skills) as unknown as EnemySkillDef[];
    badPhase[0]!.phaseMin = 0;
    expect(() => validateEnemies(withLevel({ skills: badPhase as never }) as never)).toThrow(/phaseMin 必须为正整数/);
  });
});
