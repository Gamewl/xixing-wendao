import { describe, expect, it } from 'vitest';
import {
  buildHonorProfile,
  computeAchievementState,
  countRawPerfectHell,
  diffNewAchievements,
  evaluateAchievement,
  getAchievementDef,
  getAchievementDefs,
  getTitleDefs,
  titleForHonor,
} from '../../src/domain/achievements';
import { applyVictory, createInitialSave, normalizeSave, type SaveData } from '../../src/domain/progression';

function basic(save: SaveData, nan: number): SaveData {
  return applyVictory(save, { nan, difficulty: '基础', correctCount: 3, totalQuestions: 3 }).save;
}

describe('成就定义与荣誉', () => {
  it('11 项成就、总荣誉 340、id 唯一且条件合法', () => {
    const defs = getAchievementDefs();
    expect(defs).toHaveLength(11);
    expect(new Set(defs.map((d) => d.id)).size).toBe(11);
    expect(defs.reduce((sum, d) => sum + d.honor, 0)).toBe(340);
    for (const def of defs) {
      expect(def.name.trim().length).toBeGreaterThan(0);
      expect(def.condition.value).toBeGreaterThan(0);
      expect(getAchievementDef(def.id)?.name).toBe(def.name);
    }
  });

  it('称号阈值 0/30/100/240 且取最高', () => {
    expect(getTitleDefs().map((t) => t.minHonor)).toEqual([0, 30, 100, 240]);
    expect(titleForHonor(0)).toBe('行脚僧');
    expect(titleForHonor(30)).toBe('取经人');
    expect(titleForHonor(99)).toBe('取经人');
    expect(titleForHonor(100)).toBe('齐天大圣');
    expect(titleForHonor(239)).toBe('齐天大圣');
    expect(titleForHonor(240)).toBe('灵山行者');
  });

  it('初入西行 / 十难皆明 / 白骨克星 / 火焰山征服者 / 五十难破 / 八十一难全通 由点亮数判定', () => {
    const first = computeAchievementState(basic(createInitialSave(), 1));
    expect(first.unlockedIds).toContain('first-light');
    expect(first.unlockedIds).not.toContain('ten-lit');

    let ten = createInitialSave();
    for (let nan = 1; nan <= 10; nan += 1) ten = basic(ten, nan);
    expect(computeAchievementState(ten).unlockedIds).toEqual(
      expect.arrayContaining(['first-light', 'ten-lit']),
    );

    let twenty = ten;
    for (let nan = 11; nan <= 20; nan += 1) twenty = basic(twenty, nan);
    expect(computeAchievementState(twenty).unlockedIds).toContain('bone-demon');

    let fifty = twenty;
    for (let nan = 21; nan <= 50; nan += 1) fifty = basic(fifty, nan);
    const fiftyState = computeAchievementState(fifty);
    expect(fiftyState.unlockedIds).toEqual(expect.arrayContaining(['flame-mountain', 'fifty-lit']));
    expect(fiftyState.unlockedIds).not.toContain('all-lit');

    let all = fifty;
    for (let nan = 51; nan <= 81; nan += 1) all = basic(all, nan);
    expect(computeAchievementState(all).unlockedIds).toContain('all-lit');
  });

  it('三难皆明 / 地狱初行 / 无提示通关大师 / 全图圆满 / 地狱全完美 条件', () => {
    const fresh = computeAchievementState(createInitialSave());
    expect(fresh.honor).toBe(0);
    expect(fresh.unlockedIds).toEqual([]);

    // 1 关三档 + 2 关基础：三难皆明、地狱初行；无提示组合 3+2=5 个 → 未达 10
    let save = basic(createInitialSave(), 1);
    save = applyVictory(save, { nan: 1, difficulty: '困难', correctCount: 3, totalQuestions: 5 }).save;
    save = applyVictory(save, { nan: 1, difficulty: '地狱', correctCount: 6, totalQuestions: 10 }).save;
    save = basic(save, 2);
    save = basic(save, 3);
    const state = computeAchievementState(save);
    expect(state.unlockedIds).toEqual(expect.arrayContaining(['any-perfect', 'first-hell']));
    expect(state.unlockedIds).not.toContain('no-hint-master');

    // 补到 10 个无提示组合 → 达成
    for (let nan = 4; nan <= 10; nan += 1) save = basic(save, nan);
    expect(computeAchievementState(save).unlockedIds).toContain('no-hint-master');

    // 用了手动提示的组合不算无提示
    const hinted = applyVictory(createInitialSave(), {
      nan: 1,
      difficulty: '基础',
      correctCount: 3,
      totalQuestions: 3,
      hintsUsed: 1,
    }).save;
    expect(evaluateAchievement(hinted, getAchievementDef('no-hint-master')!)).toBe(false);

    // 地狱全完美只认 rawPerfects；81 个地狱原始全对才达成
    const notPerfect = applyVictory(createInitialSave(), {
      nan: 1,
      difficulty: '地狱',
      correctCount: 9,
      totalQuestions: 10,
      shieldedWrongCount: 1,
    }).save;
    expect(countRawPerfectHell(notPerfect)).toBe(0);
    expect(evaluateAchievement(notPerfect, getAchievementDef('hell-perfect')!)).toBe(false);

    let perfectHell = createInitialSave();
    for (let nan = 1; nan <= 81; nan += 1) {
      perfectHell = basic(perfectHell, nan);
      perfectHell = applyVictory(perfectHell, {
        nan,
        difficulty: '地狱',
        correctCount: 10,
        totalQuestions: 10,
      }).save;
      perfectHell = applyVictory(perfectHell, {
        nan,
        difficulty: '困难',
        correctCount: 5,
        totalQuestions: 5,
      }).save;
    }
    const full = computeAchievementState(perfectHell);
    expect(full.unlockedIds).toContain('hell-perfect');
    expect(full.unlockedIds).toContain('all-perfect');
    expect(full.honor).toBe(340);
    expect(buildHonorProfile(perfectHell)).toMatchObject({
      title: '灵山行者',
      honor: 340,
      litCount: 81,
      perfectCount: 81,
      hellClearCount: 81,
      hellRawPerfectCount: 81,
    });
  });

  it('旧乱序记录不越级：前缀外的成绩不计入成就', () => {
    // v1 乱序：第 5 难已通关但 2–4 缺
    const legacy = applyVictory(createInitialSave(), {
      nan: 1,
      difficulty: '基础',
      correctCount: 3,
      totalQuestions: 3,
    }).save;
    const withOutOfOrder = {
      ...legacy,
      cleared: { ...legacy.cleared, '5': ['基础'] },
      bestScores: { ...legacy.bestScores, '5': { 基础: 10 } },
    };
    const save = normalizeSave(withOutOfOrder);
    expect(save.unlockedNan).toBe(2);
    expect(computeAchievementState(save).unlockedIds).not.toContain('fifty-lit');
    expect(evaluateAchievement(save, getAchievementDef('bone-demon')!)).toBe(false);
  });

  it('diffNewAchievements 只返回本次新增；历史成就不当新解锁', () => {
    const before = computeAchievementState(basic(createInitialSave(), 1)); // first-light
    let save = basic(createInitialSave(), 1);
    save = basic(save, 2);
    const after = computeAchievementState(save);
    const added = diffNewAchievements(before, after);
    expect(added.map((d) => d.id)).not.toContain('first-light');
    expect(added).toHaveLength(0);

    // 从 9 难补到 10 难 → 新增 ten-lit
    let nine = createInitialSave();
    for (let nan = 1; nan <= 9; nan += 1) nine = basic(nine, nan);
    const beforeTen = computeAchievementState(nine);
    const ten = computeAchievementState(basic(nine, 10));
    expect(diffNewAchievements(beforeTen, ten).map((d) => d.id)).toEqual(['ten-lit', 'no-hint-master']);
  });
});
