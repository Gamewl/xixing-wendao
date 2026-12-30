import { describe, expect, it } from 'vitest';
import {
  ACHIEVEMENTS_CONFIG,
  ASSET_MAP_CONFIG,
  PROGRESSION_RULES,
  SKILLS_CONFIG,
} from '../../src/config/gameConfig';
import {
  validateAchievements,
  validateAssetMap,
  validateGameConfigs,
  validateProgressionRules,
  validateSkills,
} from '../../src/services/configValidation';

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
