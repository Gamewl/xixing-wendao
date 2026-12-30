import { describe, expect, it } from 'vitest';
import {
  applyCombatVictory,
  createInitialSaveV3,
  markFinaleSeenV3,
  normalizeSaveV3,
  shouldShowFinaleV3,
} from '../../../src/domain/rpg/progress';

describe('存档 v3 与迁移链（v1→v2→v3）', () => {
  it('新档 v3 结构', () => {
    const save = createInitialSaveV3();
    expect(save).toMatchObject({
      schemaVersion: 3,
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
    });
  });

  it('v2 旧档迁移：cleared 保留、旧 10 分制折算战斗评价（分/2 取整，1–5 封顶）', () => {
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
    const save = normalizeSaveV3(v2);
    expect(save.schemaVersion).toBe(3);
    expect(save.exp).toBe(150);
    expect(save.cleared).toEqual({ '1': ['基础', '困难', '地狱'] });
    expect(save.perfect).toEqual([1]);
    expect(save.inventory).toEqual({ lingshi: 14, jingwen: 1 });
    expect(save.bestEval).toEqual({ '1': { 基础: 5, 困难: 4, 地狱: 3 } });
    expect(save.unlockedNan).toBe(2);
    expect(save.honor).toBe(25); // 初入西行 5 + 三难皆明 10 + 地狱初行 10
    expect(save.finaleSeen).toBe(false);
    expect('skills' in save).toBe(false);
    expect('noHintClears' in save).toBe(false);
  });

  it('v1 旧档（360 分制）经 v2 规范化后再折算为 5★', () => {
    const save = normalizeSaveV3({
      playerLevel: 9,
      exp: 60,
      unlockedNan: 999,
      cleared: { '1': ['基础'], '5': ['基础'] },
      bestScores: { '1': { 基础: 360 }, '5': { 基础: 510 } },
      skills: [],
      inventory: {},
    });
    expect(save.schemaVersion).toBe(3);
    expect(save.bestEval).toEqual({ '1': { 基础: 5 }, '5': { 基础: 5 } });
    expect(save.unlockedNan).toBe(2); // 乱序第 5 难不越级
    expect(save.cleared['5']).toEqual(['基础']); // 记录保留
  });

  it('v3 档幂等清洗；坏档回退新档', () => {
    const save = normalizeSaveV3({
      schemaVersion: 3,
      exp: 300,
      cleared: { '1': ['基础', '基础', '不存在'], '0': ['基础'] },
      bestEval: { '1': { 基础: 99, 困难: -3, 地狱: 2.4 } },
      inventory: { lingshi: -5, jingwen: 3.7 },
      finaleSeen: 'yes',
    });
    expect(save.schemaVersion).toBe(3);
    expect(save.exp).toBe(300);
    expect(save.cleared).toEqual({ '1': ['基础'] });
    expect(save.bestEval['1']).toEqual({ 基础: 5, 困难: 1, 地狱: 2 });
    expect(save.inventory).toEqual({ lingshi: 0, jingwen: 3 });
    expect(save.finaleSeen).toBe(false);
    for (const bad of [null, undefined, 42, 'x', [], true]) {
      expect(normalizeSaveV3(bad)).toEqual(createInitialSaveV3());
    }
  });

  it('战斗胜利：写 cleared/bestEval、经验=基础×难度倍率+首通奖励、灵石=星数、首次三档圆满+1 经文', () => {
    let save = createInitialSaveV3();
    const first = applyCombatVictory(save, { nan: 1, difficulty: '基础', stars: 5 }, new Date('2026-12-30T00:00:00.000Z'));
    expect(first.reward).toMatchObject({
      stars: 5,
      expGain: 20 + 20, // base 20 ×1.0 + firstClearBonus 20
      lingshiGain: 5,
      jingwenGain: 0,
      firstClear: true,
      levelJustLit: true,
      unlockedNan: 2,
    });
    expect(first.reward.newAchievements.map((a) => a.id)).toEqual(['first-light']);
    save = first.save;
    expect(save.bestEval['1']).toEqual({ 基础: 5 });
    expect(save.exp).toBe(40);

    const repeat = applyCombatVictory(save, { nan: 1, difficulty: '基础', stars: 3 });
    expect(repeat.reward).toMatchObject({ expGain: 20, lingshiGain: 3, firstClear: false, levelJustLit: false });
    expect(repeat.save.bestEval['1']).toEqual({ 基础: 5 }); // 最佳不降
    save = repeat.save;

    const hard = applyCombatVictory(save, { nan: 1, difficulty: '困难', stars: 4 });
    expect(hard.reward).toMatchObject({ expGain: Math.ceil(20 * 1.4) + 20, lingshiGain: 4, jingwenGain: 0 });
    save = hard.save;

    const hell = applyCombatVictory(save, { nan: 1, difficulty: '地狱', stars: 3 });
    expect(hell.reward).toMatchObject({ jingwenGain: 1, levelNowPerfect: true, unlockedNan: 2 });
    expect(hell.save.perfect).toEqual([1]);
    expect(hell.save.honor).toBe(25);

    // 越级结算被拒
    expect(() => applyCombatVictory(hell.save, { nan: 3, difficulty: '基础', stars: 5 })).toThrow(/尚未解锁/);
  });

  it('第 81 难首次点亮 → finalePending；终章展示后写 finaleSeen', () => {
    let save = createInitialSaveV3();
    for (let nan = 1; nan <= 80; nan += 1) {
      save = applyCombatVictory(save, { nan, difficulty: '基础', stars: 5 }).save;
    }
    const last = applyCombatVictory(save, { nan: 81, difficulty: '基础', stars: 5 });
    expect(last.reward.finalePending).toBe(true);
    expect(last.save.finaleSeen).toBe(false);
    expect(shouldShowFinaleV3(last.save)).toBe(true);
    const seen = markFinaleSeenV3(last.save, new Date('2026-12-30T00:00:00.000Z'));
    expect(seen.finaleSeen).toBe(true);
    expect(shouldShowFinaleV3(seen)).toBe(false);
  });
});
