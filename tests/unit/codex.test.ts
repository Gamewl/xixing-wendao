import { describe, expect, it } from 'vitest';
import {
  buildCodexCards,
  buildCodexGroupStats,
  codexCollectedCount,
  groupForNan,
} from '../../src/domain/codex';
import { applyVictory, createInitialSave } from '../../src/domain/progression';
import { loadQuestionBank } from '../../src/data/questionBank';

async function loadLevels() {
  const bank = await loadQuestionBank();
  return bank.getLevels();
}

function basic(save: ReturnType<typeof createInitialSave>, nan: number) {
  return applyVictory(save, { nan, difficulty: '基础', correctCount: 3, totalQuestions: 3 }).save;
}

describe('81 难图鉴投影', () => {
  it('生成 81 张卡，按难号排序，八程归属正确，未点亮不展示有效内容', async () => {
    const levels = await loadLevels();
    const save = createInitialSave();
    const cards = buildCodexCards(save, levels);
    expect(cards).toHaveLength(81);
    expect(cards.map((card) => card.nan)).toEqual(Array.from({ length: 81 }, (_, index) => index + 1));
    expect(cards[0]).toMatchObject({
      nan: 1,
      unlocked: false,
      clearedDifficulties: [],
      bestStars: null,
      groupOrdinal: '第一程',
    });
    expect(groupForNan(1).title).toBe('缘起与初难');
    expect(groupForNan(81).title).toBe('最终与圆满');
    expect(groupForNan(20).ordinal).toBe('第二程');
    expect(cards[80]?.groupOrdinal).toBe('第八程');
  });

  it('有效点亮才解锁卡片；旧乱序（前缀外）不算有效收集；收集数与八程统计一致', async () => {
    const levels = await loadLevels();
    let save = basic(createInitialSave(), 1);
    save = basic(save, 2);
    // 乱序注入第 5 难成绩（前缀外）
    save = {
      ...save,
      cleared: { ...save.cleared, '5': ['基础'] },
      bestScores: { ...save.bestScores, '5': { 基础: 10 } },
    };
    const cards = buildCodexCards(save, levels);
    expect(cards[0]?.unlocked).toBe(true);
    expect(cards[1]?.unlocked).toBe(true);
    expect(cards[4]?.unlocked).toBe(false); // 第 5 难乱序不生效
    expect(codexCollectedCount(save)).toBe(2);

    const stats = buildCodexGroupStats(save);
    expect(stats).toHaveLength(8);
    expect(stats[0]).toMatchObject({ ordinal: '第一程', collected: 2, total: 10 });
    expect(stats.reduce((sum, group) => sum + group.collected, 0)).toBe(2);
    expect(stats.reduce((sum, group) => sum + group.total, 0)).toBe(81);
  });

  it('卡片包含元数据与最佳星级；三档数据不另存', async () => {
    const levels = await loadLevels();
    let save = basic(createInitialSave(), 1);
    save = applyVictory(save, { nan: 1, difficulty: '困难', correctCount: 5, totalQuestions: 5 }).save;
    const cards = buildCodexCards(save, levels);
    expect(cards[0]).toMatchObject({
      nan: 1,
      name: '金蝉遭贬',
      unlocked: true,
      clearedDifficulties: ['基础', '困难'],
      bestStars: 5,
    });
  });
});
