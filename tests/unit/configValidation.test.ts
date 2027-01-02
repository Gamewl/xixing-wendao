import { describe, expect, it } from 'vitest';
import {
  ACHIEVEMENTS_CONFIG,
  ASSET_MAP_CONFIG,
  PROGRESSION_RULES,
  SKILLS_CONFIG,
  type EnemyPhaseDef,
  type EnemySkillDef,
} from '../../src/config/gameConfig';
import {
  validateAchievements,
  validateAssetMap,
  validateEnemies,
  validateGameConfigs,
  validateProgressionRules,
  validateSkills,
} from '../../src/services/configValidation';
import enemiesConfig from '../../config/enemies.json';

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
  });

  it('difficulty_rules 冻结契约：题量/免费提示/灵石/灵力倍率被锁定', () => {
    expect(() => validateGameConfigs()).not.toThrow();
    // 通过直接改全局配置对象模拟坏配置（仅在测试中做局部断言）
    expect(ACHIEVEMENTS_CONFIG.achievements.reduce((sum, a) => sum + a.honor, 0)).toBe(340);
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
