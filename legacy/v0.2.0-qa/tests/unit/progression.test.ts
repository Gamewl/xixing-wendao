import { describe, expect, it } from 'vitest';
import {
  DIFFICULTY_ORDER,
  DIFFICULTY_RULES,
  EXP_PER_LEVEL,
  MAX_LEVEL,
  PLAYABLE_LIMIT,
  TOTAL_LEVELS,
} from '../../src/config/gameConfig';
import {
  applyVictory,
  createInitialSave,
  expForLevel,
  getBestScore,
  getBestStars,
  getClearedDifficulties,
  getLevelBestStars,
  getLitCount,
  getRecommendedNan,
  getUnlockedNan,
  gradeAttempt,
  isLevelCleared,
  isLevelLit,
  isLevelUnlocked,
  levelFromExp,
  markFinaleSeen,
  normalizeSave,
  runningScore,
  starsFromScore,
  type SaveData,
} from '../../src/domain/progression';
import { computeAchievementState, computeTitle, titleForHonor } from '../../src/domain/achievements';
import { hasLegacyOutOfOrder, shouldShowFinale } from '../../src/domain/levelState';

function passLevel(
  save: SaveData,
  nan: number,
  difficulty: '基础' | '困难' | '地狱',
  correctCount: number,
  totalQuestions: number,
  extra: { shieldedWrongCount?: number; hintsUsed?: number; equippedSkills?: string[] } = {},
): SaveData {
  return applyVictory(save, { nan, difficulty, correctCount, totalQuestions, ...extra }).save;
}

function clearBasic(save: SaveData, nan: number): SaveData {
  return passLevel(save, nan, '基础', 3, 3);
}

describe('10 分制评分与星级（含护体）', () => {
  it('基础 3 题：全对 5 星 10 分；2 对 6.7 分 / 3 星 / 通关；1 对 3.3 分 / 1.5 星 / 失败', () => {
    expect(gradeAttempt(3, 3)).toMatchObject({ scoreTenths: 100, score: 10, stars: 5, passed: true });
    expect(gradeAttempt(2, 3)).toMatchObject({ scoreTenths: 67, score: 6.7, stars: 3, passed: true });
    expect(gradeAttempt(1, 3)).toMatchObject({ scoreTenths: 33, score: 3.3, stars: 1.5, passed: false });
    expect(gradeAttempt(0, 3)).toMatchObject({ scoreTenths: 0, score: 0, stars: 0, passed: false });
  });

  it('困难 5 题与地狱 10 题边界（无护体）与第二轮一致', () => {
    expect(gradeAttempt(5, 5)).toMatchObject({ score: 10, stars: 5, passed: true });
    expect(gradeAttempt(4, 5)).toMatchObject({ score: 8, stars: 4, passed: true });
    expect(gradeAttempt(3, 5)).toMatchObject({ score: 6, stars: 3, passed: true });
    expect(gradeAttempt(2, 5)).toMatchObject({ score: 4, stars: 2, passed: false });
    expect(gradeAttempt(6, 10)).toMatchObject({ score: 6, stars: 3, passed: true });
    expect(gradeAttempt(5, 10)).toMatchObject({ score: 5, stars: 2.5, passed: false });
    expect(gradeAttempt(9, 10)).toMatchObject({ score: 9, stars: 4.5, passed: true });
  });

  it('护体抵消：原始错题仍记录，但被抵消的错题不扣分', () => {
    expect(gradeAttempt(4, 5, 1)).toMatchObject({
      correctCount: 4,
      totalQuestions: 5,
      wrongCount: 1,
      shieldedWrongCount: 1,
      scoreTenths: 100,
      score: 10,
      stars: 5,
      passed: true,
    });
    expect(gradeAttempt(9, 10, 1)).toMatchObject({ wrongCount: 1, shieldedWrongCount: 1, score: 10, stars: 5 });
    expect(gradeAttempt(8, 10, 1)).toMatchObject({ wrongCount: 2, shieldedWrongCount: 1, scoreTenths: 90, score: 9, stars: 4.5 });
    expect(gradeAttempt(3, 5, 2)).toMatchObject({ wrongCount: 2, shieldedWrongCount: 2, score: 10, stars: 5 });
    expect(gradeAttempt(6, 10, 4)).toMatchObject({ wrongCount: 4, shieldedWrongCount: 4, score: 10, stars: 5 });
  });

  it('非法护体次数抛错：超过错题数、负数或非整数', () => {
    expect(() => gradeAttempt(3, 5, 3)).toThrow(/护体/);
    expect(() => gradeAttempt(5, 5, 1)).toThrow(/护体/);
    expect(() => gradeAttempt(3, 5, -1)).toThrow(/护体/);
    expect(() => gradeAttempt(3, 5, 1.5)).toThrow(/护体/);
  });

  it('答错按比例扣分（不依赖答对率公式）与星级向下取整', () => {
    expect(gradeAttempt(3, 4)).toMatchObject({ scoreTenths: 75, score: 7.5, stars: 3.5, passed: true });
    expect(gradeAttempt(5, 7)).toMatchObject({ score: 7.1, stars: 3.5, passed: true });
    expect(gradeAttempt(5, 6)).toMatchObject({ score: 8.3, stars: 4, passed: true });
    expect(starsFromScore(10)).toBe(5);
    expect(starsFromScore(9.9)).toBe(4.5);
    expect(starsFromScore(6.7)).toBe(3);
    expect(starsFromScore(6.0)).toBe(3);
    expect(starsFromScore(5.9)).toBe(2.5);
    expect(starsFromScore(0)).toBe(0);
  });

  it('答题过程分值：从 10.0 起，未护体错题立即扣减，答完与 gradeAttempt 一致', () => {
    expect(runningScore(0, 0, 3)).toBe(10);
    expect(runningScore(0, 1, 3)).toBe(6.7);
    expect(runningScore(1, 2, 3)).toBe(6.7);
    expect(runningScore(0, 4, 10)).toBe(6);
    // 护体中的过程分：第 1 错被护体 → 仍 10.0；第 2 错未护体 → 9.0
    expect(runningScore(0, 1, 10, 1)).toBe(10);
    expect(runningScore(0, 2, 10, 1)).toBe(9);
    expect(runningScore(8, 10, 10, 2)).toBe(10);
    for (const [total, correct, shield] of [[3, 2, 0], [5, 4, 0], [5, 3, 2], [10, 6, 0], [10, 9, 1], [10, 7, 3]] as const) {
      expect(runningScore(correct, total, total, shield)).toBe(gradeAttempt(correct, total, shield).score);
    }
  });

  it('非法评分输入会抛错', () => {
    expect(() => gradeAttempt(4, 3)).toThrow(/无效/);
    expect(() => gradeAttempt(-1, 3)).toThrow(/无效/);
    expect(() => gradeAttempt(0, 0)).toThrow(/无效/);
    expect(() => runningScore(2, 1, 3)).toThrow(/无效/);
    expect(() => runningScore(0, 4, 3)).toThrow(/无效/);
    expect(() => runningScore(0, 0, 0)).toThrow(/无效/);
    expect(() => runningScore(0, 2, 10, 3)).toThrow(/护体/);
  });
});

describe('成长曲线（Lv.1–50）', () => {
  it('Lv.1–30 仍为每 100 灵力一级；Lv.31 起点 3125，Lv.50 累计 12150', () => {
    expect(expForLevel(1)).toBe(0);
    expect(expForLevel(2)).toBe(100);
    expect(expForLevel(30)).toBe(2900);
    expect(expForLevel(31)).toBe(3125);
    expect(expForLevel(32)).toBe(3375);
    expect(expForLevel(50)).toBe(12150);
    // 恰好等于 81 难三档全部首次通关的基础灵力总和
    expect(expForLevel(50)).toBe(81 * (30 + 45 + 75));
  });

  it('levelFromExp 取满足阈值并封顶 50；旧封顶 30 的超额经验立即兑现不损失', () => {
    expect(levelFromExp(0)).toBe(1);
    expect(levelFromExp(99)).toBe(1);
    expect(levelFromExp(100)).toBe(2);
    expect(levelFromExp(2900)).toBe(30);
    expect(levelFromExp(3124)).toBe(30);
    expect(levelFromExp(3125)).toBe(31);
    expect(levelFromExp(12149)).toBe(49);
    expect(levelFromExp(12150)).toBe(50);
    expect(levelFromExp(999999)).toBe(MAX_LEVEL);
    expect(levelFromExp(-50)).toBe(1);
    // 旧档按旧上限积压的 exp（如 5000）直接兑现为新等级 39（T(39)=2900+1800+450=5150>5000 → 38）
    expect(levelFromExp(5000)).toBe(37);
  });
});

describe('81 难顺序解锁与通关结算', () => {
  it('新档只解锁第 1 难；第 2 难未解锁不可结算；通关第 1 难后解锁第 2 难', () => {
    const initial = createInitialSave();
    expect(initial).toMatchObject({
      schemaVersion: 2,
      playerLevel: 1,
      exp: 0,
      unlockedNan: 1,
      cleared: {},
      perfect: [],
      skills: { 'guanyin-hint': 1 },
      equippedSkills: [],
      honor: 0,
      inventory: { lingshi: 0, jingwen: 0 },
      bestScores: {},
      noHintClears: [],
      rawPerfects: [],
      finaleSeen: false,
      updatedAt: null,
    });
    expect(isLevelUnlocked(initial, 1)).toBe(true);
    expect(isLevelUnlocked(initial, 2)).toBe(false);
    expect(isLevelUnlocked(initial, 81)).toBe(false);
    expect(getUnlockedNan(initial)).toBe(1);
    expect(getRecommendedNan(initial)).toBe(1);
    expect(() =>
      applyVictory(initial, { nan: 2, difficulty: '基础', correctCount: 3, totalQuestions: 3 }),
    ).toThrow(/尚未解锁/);
    expect(isLevelLit(initial, 1)).toBe(false);

    const now = new Date('2026-12-30T00:00:00.000Z');
    const outcome = applyVictory(
      initial,
      { nan: 1, difficulty: '基础', correctCount: 2, totalQuestions: 3 },
      now,
    );
    expect(outcome.reward).toMatchObject({
      score: 6.7,
      stars: 3,
      correctCount: 2,
      totalQuestions: 3,
      shieldedWrongCount: 0,
      hintsUsed: 0,
      expGain: 30,
      expBonus: 0,
      lingshiGain: 2,
      jingwenGain: 0,
      firstClear: true,
      levelJustLit: true,
      levelNowPerfect: false,
      previousLevel: 1,
      newLevel: 1,
      leveledUp: false,
      unlockedNan: 2,
      finalePending: false,
    });
    expect(outcome.reward.newAchievements).toEqual([{ id: 'first-light', name: '初入西行', honor: 5 }]);
    expect(outcome.reward.newTitle).toBeNull();
    expect(outcome.save).toMatchObject({
      schemaVersion: 2,
      exp: 30,
      playerLevel: 1,
      unlockedNan: 2,
      cleared: { '1': ['基础'] },
      bestScores: { '1': { 基础: 6.7 } },
      inventory: { lingshi: 2, jingwen: 0 },
      noHintClears: ['1:基础'],
      rawPerfects: [],
      updatedAt: '2026-12-30T00:00:00.000Z',
    });
    expect(outcome.save.honor).toBe(5);
    expect(isLevelUnlocked(outcome.save, 1)).toBe(true);
    expect(isLevelUnlocked(outcome.save, 2)).toBe(true);
    expect(isLevelUnlocked(outcome.save, 3)).toBe(false);
    expect(getLitCount(outcome.save)).toBe(1);
    expect(getRecommendedNan(outcome.save)).toBe(2);
  });

  it('失败（不足 3 星）不能按通关结算，原存档不变', () => {
    const before = createInitialSave();
    const snapshot = JSON.parse(JSON.stringify(before)) as SaveData;
    expect(() =>
      applyVictory(before, { nan: 1, difficulty: '基础', correctCount: 1, totalQuestions: 3 }),
    ).toThrow(/三星/);
    expect(before).toEqual(snapshot);
    expect(() =>
      applyVictory(before, { nan: 1, difficulty: '困难', correctCount: 2, totalQuestions: 5 }),
    ).toThrow(/三星/);
    // 护体抵消后仍不足 3 星同样失败
    expect(() =>
      applyVictory(before, { nan: 1, difficulty: '地狱', correctCount: 2, totalQuestions: 10, shieldedWrongCount: 3 }),
    ).toThrow(/三星/);
  });

  it('重复通关不重复发灵力/灵石；更高分刷新最佳分，较低分不覆盖', () => {
    const first = applyVictory(createInitialSave(), {
      nan: 1,
      difficulty: '基础',
      correctCount: 2,
      totalQuestions: 3,
    });
    expect(first.reward.firstClear).toBe(true);
    expect(first.reward.lingshiGain).toBe(2);
    expect(first.save.bestScores['1']?.基础).toBe(6.7);

    const second = applyVictory(first.save, {
      nan: 1,
      difficulty: '基础',
      correctCount: 3,
      totalQuestions: 3,
    });
    expect(second.reward).toMatchObject({
      score: 10,
      stars: 5,
      expGain: 0,
      expBonus: 0,
      lingshiGain: 0,
      firstClear: false,
    });
    expect(second.save.cleared).toEqual({ '1': ['基础'] });
    expect(second.save.bestScores['1']?.基础).toBe(10);
    expect(second.save.exp).toBe(30);
    expect(second.save.inventory.lingshi).toBe(2);
    expect(second.save.rawPerfects).toEqual(['1:基础']);

    const third = applyVictory(second.save, {
      nan: 1,
      difficulty: '基础',
      correctCount: 2,
      totalQuestions: 3,
    });
    expect(third.reward.firstClear).toBe(false);
    expect(third.save.bestScores['1']?.基础).toBe(10);
  });

  it('同一关三档累积；三档圆满发 1 枚经文碎片；金箍棒加成只在首次通关生效', () => {
    let save = passLevel(createInitialSave(), 1, '基础', 3, 3);
    expect(save.cleared['1']).toEqual(['基础']);
    expect(save.exp).toBe(30);
    expect(save.inventory.lingshi).toBe(2);
    expect(save.unlockedNan).toBe(2);

    // 装备金箍棒 Lv.1（需先拥有）
    save = { ...save, skills: { 'guanyin-hint': 1, 'staff-strike': 1 } };

    const hard = applyVictory(save, {
      nan: 1,
      difficulty: '困难',
      correctCount: 3,
      totalQuestions: 5,
      equippedSkills: ['staff-strike'],
    });
    expect(hard.reward).toMatchObject({
      score: 6,
      stars: 3,
      expGain: 45,
      expBonus: 4, // floor(45 × 0.1 × 1)
      lingshiGain: 4,
      jingwenGain: 0,
      firstClear: true,
      levelJustLit: false,
    });
    expect(hard.save.cleared['1']).toEqual(['基础', '困难']);
    expect(hard.save.bestScores['1']).toEqual({ 基础: 10, 困难: 6 });
    expect(hard.save.perfect).toEqual([]);
    expect(hard.save.exp).toBe(30 + 49);
    save = hard.save;

    const hell = applyVictory(save, {
      nan: 1,
      difficulty: '地狱',
      correctCount: 7,
      totalQuestions: 10,
      equippedSkills: ['staff-strike'],
    });
    expect(hell.reward).toMatchObject({
      score: 7,
      stars: 3.5,
      expGain: 75,
      expBonus: 7,
      lingshiGain: 8,
      jingwenGain: 1, // 首次三档圆满
      firstClear: true,
      levelNowPerfect: true,
    });
    expect(hell.save.cleared['1']).toEqual(['基础', '困难', '地狱']);
    expect(hell.save.perfect).toEqual([1]);
    expect(hell.save.exp).toBe(30 + 49 + 82);
    expect(hell.save.playerLevel).toBe(2);
    expect(hell.save.inventory).toMatchObject({ lingshi: 2 + 4 + 8, jingwen: 1 });
    expect(getClearedDifficulties(hell.save, 1)).toEqual(DIFFICULTY_ORDER);
    expect(getLevelBestStars(hell.save, 1)).toBe(5);

    // 重复通关：无基础灵力、无金箍棒加成、无资源
    const hardReplay = applyVictory(hell.save, {
      nan: 1,
      difficulty: '困难',
      correctCount: 5,
      totalQuestions: 5,
      equippedSkills: ['staff-strike'],
    });
    expect(hardReplay.reward).toMatchObject({
      score: 10,
      stars: 5,
      expGain: 0,
      expBonus: 0,
      lingshiGain: 0,
      jingwenGain: 0,
      firstClear: false,
    });
    expect(hardReplay.save.bestScores['1']).toEqual({ 基础: 10, 困难: 10, 地狱: 7 });
    expect(hardReplay.save.inventory.lingshi).toBe(14);
  });

  it('金箍棒加成按等级变化：每级 +10%（Lv.3=30%，向下取整），未装备不生效', () => {
    const owned = { ...createInitialSave(), skills: { 'guanyin-hint': 1, 'staff-strike': 3 } };
    const lv3 = applyVictory(owned, {
      nan: 1,
      difficulty: '地狱',
      correctCount: 6,
      totalQuestions: 10,
      equippedSkills: ['staff-strike'],
    });
    expect(lv3.reward.expBonus).toBe(22); // floor(75 × 0.3) = 22
    const lv2Save = { ...createInitialSave(), skills: { 'guanyin-hint': 1, 'staff-strike': 2 } };
    expect(
      applyVictory(lv2Save, {
        nan: 1,
        difficulty: '地狱',
        correctCount: 6,
        totalQuestions: 10,
        equippedSkills: ['staff-strike'],
      }).reward.expBonus,
    ).toBe(15); // floor(75 × 0.2)
    const lv2 = applyVictory(createInitialSave(), {
      nan: 1,
      difficulty: '地狱',
      correctCount: 6,
      totalQuestions: 10,
      equippedSkills: [], // 未拥有/未装备 → 0
    });
    expect(lv2.reward.expBonus).toBe(0);
  });

  it('无提示通关与原始全对记录：护体满分不算全对；失败局不会走到写入', () => {
    // 9 对 1 错、1 次护体 → 10.0 分但不是全对
    const shielded = applyVictory(createInitialSave(), {
      nan: 1,
      difficulty: '地狱',
      correctCount: 9,
      totalQuestions: 10,
      shieldedWrongCount: 1,
      hintsUsed: 0,
    });
    expect(shielded.reward.score).toBe(10);
    expect(shielded.save.rawPerfects).toEqual([]);
    expect(shielded.save.noHintClears).toEqual(['1:地狱']);

    // 用了一次提示 → 不记无提示通关
    const hinted = applyVictory(createInitialSave(), {
      nan: 1,
      difficulty: '基础',
      correctCount: 3,
      totalQuestions: 3,
      hintsUsed: 1,
    });
    expect(hinted.save.rawPerfects).toEqual(['1:基础']);
    expect(hinted.save.noHintClears).toEqual([]);
  });

  it('按顺序可以连续通关 1–81 难；81 难首次点亮 finalePending；不会出现第 82 难', () => {
    let save = createInitialSave();
    for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
      expect(isLevelUnlocked(save, nan)).toBe(true);
      if (nan < TOTAL_LEVELS) expect(isLevelUnlocked(save, nan + 1)).toBe(false);
      const outcome = applyVictory(save, {
        nan,
        difficulty: '基础',
        correctCount: 3,
        totalQuestions: 3,
      });
      save = outcome.save;
      expect(save.unlockedNan).toBe(Math.min(TOTAL_LEVELS, nan + 1));
      expect(getLitCount(save)).toBe(nan);
      if (nan === TOTAL_LEVELS) {
        expect(outcome.reward.finalePending).toBe(true);
      } else {
        expect(outcome.reward.finalePending).toBe(false);
      }
    }
    expect(save.exp).toBe(81 * 30);
    expect(save.playerLevel).toBe(25);
    expect(save.unlockedNan).toBe(PLAYABLE_LIMIT);
    expect(getLitCount(save)).toBe(81);
    expect(getRecommendedNan(save)).toBe(81);
    expect(isLevelUnlocked(save, 81)).toBe(true);
    // 没有第 82 难
    expect(() =>
      applyVictory(save, { nan: 82, difficulty: '基础', correctCount: 3, totalQuestions: 3 }),
    ).toThrow(/无效难号/);
    // 已通关关卡仍可重复挑战
    expect(() =>
      applyVictory(save, { nan: 1, difficulty: '基础', correctCount: 3, totalQuestions: 3 }),
    ).not.toThrow();
    // 81 难全通成就 + 十难皆明 + 无提示通关大师等由成就模块覆盖
    const state = computeAchievementState(save);
    expect(state.unlockedIds).toEqual(
      expect.arrayContaining(['first-light', 'ten-lit', 'no-hint-master', 'fifty-lit', 'all-lit', 'bone-demon', 'flame-mountain']),
    );
    expect(save.finaleSeen).toBe(false);
    expect(shouldShowFinale(save)).toBe(true);
    const seen = markFinaleSeen(save, new Date('2026-12-30T00:00:00.000Z'));
    expect(seen.finaleSeen).toBe(true);
    expect(shouldShowFinale(seen)).toBe(false);
    // markFinaleSeen 幂等
    expect(markFinaleSeen(seen)).toEqual(seen);
  });
});

describe('存档归一化、v1→v2 迁移与查询', () => {
  it('旧版 360/510/710 分制迁移为 10.0；rawPerfects 只由 v1 的 10.0 最佳分推导；旧技能数组匹配名称转 Lv.1', () => {
    const raw = {
      playerLevel: 9,
      exp: 60,
      unlockedNan: 999,
      cleared: {
        '1': ['基础', '基础', '不存在'],
        '2': ['地狱', '基础', '困难'],
        '5': ['基础'],
        '0': ['基础'],
        '82': ['基础'],
        '3': [],
      },
      perfect: [999],
      skills: ['火眼金睛', '观音提示', '不存在技能', 123],
      honor: 99,
      inventory: { 灵石: 5, 坏值: '五' },
      bestScores: {
        '1': { 基础: 360, 困难: '高', 地狱: -2 },
        '2': { 基础: 510, 困难: 8.3, 地狱: 7 },
        '5': { 基础: 9.9 },
        '0': { 基础: 100 },
      },
      updatedAt: '2026-12-30T00:00:00.000Z',
      unknownField: 'keep-out',
    };
    const save = normalizeSave(raw);
    expect(save.schemaVersion).toBe(2);
    expect(save.exp).toBe(60);
    expect(save.playerLevel).toBe(1);
    expect(save.unlockedNan).toBe(3);
    expect(save.cleared).toEqual({
      '1': ['基础'],
      '2': ['基础', '困难', '地狱'],
      '5': ['基础'],
    });
    expect(save.bestScores).toEqual({
      '1': { 基础: 10 },
      '2': { 基础: 10, 困难: 8.3, 地狱: 7 },
      '5': { 基础: 9.9 },
    });
    expect(save.perfect).toEqual([2]);
    expect(save.skills).toEqual({ 'guanyin-hint': 1, 'fiery-eyes': 1 });
    expect(save.equippedSkills).toEqual([]);
    expect(save.inventory).toEqual({ 灵石: 5, lingshi: 0, jingwen: 0 });
    expect(save.noHintClears).toEqual([]);
    expect(save.rawPerfects).toEqual(['1:基础', '2:基础']);
    expect(save.finaleSeen).toBe(false);
    // honor 由成就派生：初入西行 5 + 三难皆明 10 + 地狱初行 10 = 25
    expect(save.honor).toBe(25);
    expect(save.updatedAt).toBe('2026-12-30T00:00:00.000Z');
    expect('unknownField' in save).toBe(false);

    // 旧乱序通关的 5 难暂不显示为有效点亮；补齐 3、4 难后自动解锁并生效。
    expect(isLevelUnlocked(save, 3)).toBe(true);
    expect(isLevelUnlocked(save, 4)).toBe(false);
    expect(isLevelCleared(save, 5)).toBe(false);
    expect(getLitCount(save)).toBe(2);
    expect(hasLegacyOutOfOrder(save)).toBe(true);
    let progressed = clearBasic(save, 3);
    progressed = clearBasic(progressed, 4);
    expect(progressed.unlockedNan).toBe(6);
    expect(isLevelUnlocked(progressed, 5)).toBe(true);
    expect(isLevelCleared(progressed, 5)).toBe(true);
    expect(getLitCount(progressed)).toBe(5);
    expect(hasLegacyOutOfOrder(progressed)).toBe(false);
  });

  it('旧档只有 cleared 没有 bestScores 时按全对 10.0 分补全并推导 rawPerfects', () => {
    const save = normalizeSave({
      cleared: { '1': ['基础', '困难', '地狱'] },
      unlockedNan: 81,
    });
    expect(save.bestScores).toEqual({ '1': { 基础: 10, 困难: 10, 地狱: 10 } });
    expect(save.perfect).toEqual([1]);
    expect(save.unlockedNan).toBe(2);
    expect(save.rawPerfects).toEqual(expect.arrayContaining(['1:基础', '1:困难', '1:地狱']));
    expect(save.rawPerfects).toHaveLength(3);
    expect(normalizeSave({ unlockedNan: 20 }).unlockedNan).toBe(1);
  });

  it('v2 档 rawPerfects 原样清洗：不按 bestScores 重新推导（护体满分不算全对）；脏条目丢弃', () => {
    const save = normalizeSave({
      schemaVersion: 2,
      exp: 100,
      cleared: { '1': ['基础'], '2': ['基础'] },
      bestScores: { '1': { 基础: 10 }, '2': { 基础: 8 } },
      rawPerfects: ['1:基础', '1:基础', '2:基础', '99:基础', 'x', 42, '3:不存在'],
      noHintClears: ['1:基础', '2:基础', '坏'],
      equippedSkills: ['staff-strike', 'staff-strike', 'banana-fan'],
      skills: { 'guanyin-hint': 1, 'staff-strike': 2 },
      inventory: { lingshi: -5, jingwen: 3.7 },
      finaleSeen: 'yes',
    });
    expect(save.rawPerfects).toEqual(['1:基础', '2:基础']);
    expect(save.noHintClears).toEqual(['1:基础', '2:基础']);
    expect(save.equippedSkills).toEqual([]); // Lv.1 脏档：staff-strike 未解锁 → 装备被清洗（等级保留）
    expect(save.inventory).toEqual({ lingshi: 0, jingwen: 3 });
    expect(save.finaleSeen).toBe(false);
  });

  it('装备清洗：必须已拥有、去重、不超过槽位；槽位随等级变化', () => {
    const low = normalizeSave({
      schemaVersion: 2,
      skills: { 'guanyin-hint': 2, 'staff-strike': 1, 'fiery-eyes': 1, 'banana-fan': 1 },
      equippedSkills: ['guanyin-hint', 'staff-strike', 'fiery-eyes'],
    });
    expect(low.playerLevel).toBe(1);
    // Lv.1：staff-strike 未解锁（需 Lv.3）、fiery-eyes 未解锁（需荣誉 20）→ 只保留初始技能
    expect(low.equippedSkills).toEqual(['guanyin-hint']);
    const high = normalizeSave({
      schemaVersion: 2,
      exp: 1000, // Lv.11 → 3 槽
      skills: { 'guanyin-hint': 2, 'staff-strike': 1, 'fiery-eyes': 1, 'banana-fan': 1 },
      equippedSkills: ['guanyin-hint', 'staff-strike', 'fiery-eyes'],
    });
    expect(high.playerLevel).toBe(11);
    // Lv.11：staff-strike 已解锁；fiery-eyes/banana-fan 需荣誉/圆满 → 被清洗
    expect(high.equippedSkills).toEqual(['guanyin-hint', 'staff-strike']);
  });

  it('坏档/非对象回退为合法新档；坏字段逐项清洗并保留合法部分', () => {
    for (const raw of [null, undefined, 42, 'oops', [], true]) {
      expect(normalizeSave(raw)).toEqual(createInitialSave());
    }
    const partial = normalizeSave({ exp: -10, cleared: 'oops', bestScores: 1, unlockedNan: 'x' });
    expect(partial).toEqual(createInitialSave());
    const damaged = normalizeSave({ cleared: { '1': ['基础'] }, bestScores: { '1': { 基础: 999 } }, exp: 'oops' });
    expect(damaged.cleared).toEqual({ '1': ['基础'] });
    expect(damaged.bestScores['1']?.基础).toBe(10);
    expect(damaged.exp).toBe(0);
    expect(damaged.unlockedNan).toBe(2);
  });

  it('最佳分/星评查询', () => {
    const save = clearBasic(clearBasic(createInitialSave(), 1), 2);
    expect(getBestScore(save, 1, '基础')).toBe(10);
    expect(getBestScore(save, 1, '困难')).toBeNull();
    expect(getBestStars(save, 1, '基础')).toBe(5);
    expect(getBestStars(save, 1, '困难')).toBeNull();
    expect(getLevelBestStars(save, 1)).toBe(5);
    expect(getLevelBestStars(save, 9)).toBe(0);
    expect(getClearedDifficulties(save, 2)).toEqual(['基础']);
    expect(EXP_PER_LEVEL).toBe(100);
    expect(DIFFICULTY_RULES['基础'].lingshi).toBe(2);
    expect(DIFFICULTY_RULES['困难'].lingshi).toBe(4);
    expect(DIFFICULTY_RULES['地狱'].lingshi).toBe(8);
  });
});

describe('成就派生与称号', () => {
  it('荣誉总分 340；称号阈值 0/30/100/240', () => {
    const state = computeAchievementState(createInitialSave());
    expect(state.honor).toBe(0);
    expect(titleForHonor(0)).toBe('行脚僧');
    expect(titleForHonor(29)).toBe('行脚僧');
    expect(titleForHonor(30)).toBe('取经人');
    expect(titleForHonor(100)).toBe('齐天大圣');
    expect(titleForHonor(240)).toBe('灵山行者');
    expect(titleForHonor(339)).toBe('灵山行者');
  });

  it('地狱全完美只认 rawPerfects：护体满分不算；乱序不生效', () => {
    // 81 难全部地狱 9 对 1 错 1 护体 → 10.0 分但 rawPerfects 为空 → 不算
    let save = createInitialSave();
    for (let nan = 1; nan <= 81; nan += 1) {
      save = passLevel(save, nan, '基础', 3, 3);
      save = applyVictory(save, {
        nan,
        difficulty: '地狱',
        correctCount: 9,
        totalQuestions: 10,
        shieldedWrongCount: 1,
      }).save;
    }
    expect(computeAchievementState(save).unlockedIds).not.toContain('hell-perfect');
    // 全部改为原始全对 → 达成
    for (let nan = 1; nan <= 81; nan += 1) {
      save = applyVictory(save, {
        nan,
        difficulty: '地狱',
        correctCount: 10,
        totalQuestions: 10,
        shieldedWrongCount: 0,
      }).save;
      save = applyVictory(save, {
        nan,
        difficulty: '困难',
        correctCount: 5,
        totalQuestions: 5,
        shieldedWrongCount: 0,
      }).save;
    }
    expect(computeAchievementState(save).unlockedIds).toContain('hell-perfect');
    expect(computeAchievementState(save).unlockedIds).toContain('all-perfect');
    expect(computeTitle(save)).toBe('灵山行者');
    expect(computeAchievementState(save).honor).toBe(340);
  });
});
