import { describe, expect, it } from 'vitest';
import { getLevelCast, getLevelFoe, LEVEL_CHARACTERS } from '../../src/services/levelCast';
import { validateLevelCharacters } from '../../src/services/configValidation';

describe('逐关人物出场表（level_characters）', () => {
  it('81 关全覆盖且通过启动校验', () => {
    expect(Object.keys(LEVEL_CHARACTERS.levels)).toHaveLength(81);
    expect(() => validateLevelCharacters(LEVEL_CHARACTERS)).not.toThrow();
  });

  it('用户确认的对应关系：金蝉子仅第 1 难；唐僧自寻亲报冤起；老虎/孙悟空/白龙马/金池长老/八戒/黄风怪各自入位', () => {
    expect(getLevelCast(1, '金蝉子/如来').cast).toEqual(['金蝉子', '如来佛祖']);
    // 第 2/3 难不出现金蝉子
    expect(getLevelCast(2, '刘洪/殷温娇').cast).not.toContain('金蝉子');
    expect(getLevelCast(3, '法明和尚').cast).not.toContain('金蝉子');
    // 第 4 难起唐僧出场
    expect(getLevelCast(4, '殷开山/刘洪').cast).toContain('唐僧');
    expect(getLevelCast(5, '老虎').cast).toEqual(['唐僧', '老虎']);
    expect(getLevelCast(8, '孙悟空').cast).toContain('孙悟空');
    expect(getLevelCast(9, '小白龙/观音').cast).toContain('白龙马');
    expect(getLevelCast(10, '金池长老').cast).toEqual(['唐僧', '金池长老']);
    expect(getLevelCast(12, '猪八戒').cast).toContain('猪八戒');
    expect(getLevelCast(13, '黄风怪').cast).toContain('黄风怪');
    expect(getLevelCast(14, '灵吉菩萨').foe).toBe('黄风怪');
  });

  it('foe：对战者显式配置；无 foe 时取 cast 第一位作为应劫者展示', () => {
    expect(getLevelFoe(2, '刘洪/殷温娇')).toBe('刘洪');
    expect(getLevelFoe(5, '老虎')).toBe('老虎');
    expect(getLevelFoe(6, '寅将军/太白金星')).toBe('寅将军');
    expect(getLevelFoe(9, '小白龙/观音')).toBe('白龙马');
    expect(getLevelFoe(10, '金池长老')).toBe('金池长老');
    expect(getLevelFoe(12, '猪八戒')).toBe('猪八戒');
    expect(getLevelFoe(1, '金蝉子/如来')).toBe('金蝉子'); // 无对战者 → cast[0]
    expect(getLevelFoe(16, '沙僧')).toBe('沙僧'); // 收得沙僧无 foe → cast[0]
  });

  it('配置校验：缺关/坏 cast/坏 foe 抛错', () => {
    expect(() => validateLevelCharacters({ version: 1, levels: {} })).toThrow(/覆盖/);
    const withBadCast = {
      version: 1,
      levels: { ...LEVEL_CHARACTERS.levels, '5': { cast: [], foe: null } },
    };
    expect(() =>
      validateLevelCharacters(withBadCast),
    ).toThrow(/非空/);
    const withBadFoe = {
      version: 1,
      levels: { ...LEVEL_CHARACTERS.levels, '5': { cast: ['唐僧', '老虎'], foe: 42 } },
    };
    expect(() =>
      validateLevelCharacters(withBadFoe as never),
    ).toThrow(/foe/);
  });
});
