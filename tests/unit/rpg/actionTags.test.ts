import { describe, expect, it } from 'vitest';
import { actionTagFor, isActionTag, tagForActionKind, type ActionTag } from '../../../src/domain/rpg/actionTags';
import { createBattlePool } from '../../../src/domain/rpg/questionPools';
import { loadQuestionBank } from '../../../src/data/questionBank';
import type { Question } from '../../../src/data/questionBank';

function makeQuestion(over: Partial<Question> = {}): Question {
  return {
    id: 'Q-test',
    nan: 8,
    difficulty: '基础',
    type: '单选',
    stem: '',
    tag: '',
    options: [],
    answerKey: 'A',
    answerText: '',
    analysis: '',
    derived: false,
    ...over,
  };
}

describe('行动标签管线（原生标注优先，关键词推导确定性兜底）', () => {
  it('原生 actionTag 合法时直接透传；非法值回退推导', () => {
    expect(actionTagFor(makeQuestion({ actionTag: 'divine' }))).toBe('divine');
    expect(actionTagFor(makeQuestion({ actionTag: '不合法' }))).toBe('attack'); // 无关键词 → 哈希兜底
    expect(isActionTag('attack')).toBe(true);
    expect(isActionTag('不合法')).toBe(false);
  });

  it('关键词推导：神通/识破/法宝/技能/防守', () => {
    expect(actionTagFor(makeQuestion({ stem: '悟空使定身法定住七仙女' }))).toBe('divine');
    expect(actionTagFor(makeQuestion({ tag: '情节·照妖镜辨伪' }))).toBe('see-through');
    expect(actionTagFor(makeQuestion({ stem: '金刚琢收走金箍棒' }))).toBe('artifact');
    expect(actionTagFor(makeQuestion({ stem: '悟空一路棒法舞得虎虎生风' }))).toBe('skill');
    expect(actionTagFor(makeQuestion({ stem: '沙僧招架敌枪' }))).toBe('defense');
  });

  it('推导确定性：同一题跨会话永远同一标签', () => {
    const a = makeQuestion({ id: 'Q-001', stem: '某道普通情节题', tag: '情节·过河' });
    const b = makeQuestion({ id: 'Q-001', stem: '某道普通情节题', tag: '情节·过河' });
    expect(actionTagFor(a)).toBe(actionTagFor(b));
    const keys = ['attack', 'skill', 'artifact', 'divine', 'defense', 'see-through'] as const;
    expect(keys).toContain(actionTagFor(a));
  });

  it('行动类型映射：技能/法宝/神通/防守/识破/其余攻击；道具复用攻击池', () => {
    expect(tagForActionKind('skill')).toBe('skill');
    expect(tagForActionKind('artifact')).toBe('artifact');
    expect(tagForActionKind('divine')).toBe('divine');
    expect(tagForActionKind('defend')).toBe('defense');
    expect(tagForActionKind('defense')).toBe('defense');
    expect(tagForActionKind('see-through')).toBe('see-through');
    expect(tagForActionKind('attack')).toBe('attack');
    expect(tagForActionKind('item')).toBe('attack');
  });
});

describe('按行动标签分组抽题（用尽洗牌）', () => {
  it('标签池划分整池：countsByTag 合计 = total；抽题来自对应标签', async () => {
    const bank = await loadQuestionBank();
    const rngValues = [0.1, 0.5, 0.9, 0.3, 0.7, 0.2, 0.6, 0.4, 0.8, 0.15, 0.11, 0.55];
    let cursor = 0;
    const pool = createBattlePool(bank, 20, '基础', () => {
      const value = rngValues[cursor % rngValues.length] ?? 0.5;
      cursor += 1;
      return value;
    });
    expect(pool.total).toBe(9);
    const counts = pool.countsByTag();
    expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBe(9);
    for (const tag of pool.availableTags()) {
      expect(counts[tag]).toBeGreaterThan(0);
      const drawn = Array.from({ length: Math.min(3, counts[tag]!) }, () => pool.draw(tag));
      for (const question of drawn) {
        expect(actionTagFor(question)).toBe(tag);
      }
    }
  });

  it('标签池用尽前不重复，用尽后洗牌循环；整池兜底不受影响', async () => {
    const bank = await loadQuestionBank();
    let cursor = 0;
    const rng = () => {
      const values = [0.1, 0.5, 0.9, 0.3, 0.7, 0.2, 0.6, 0.4, 0.8];
      const value = values[cursor % values.length] ?? 0.5;
      cursor += 1;
      return value;
    };
    const pool = createBattlePool(bank, 8, '基础', rng);
    expect(pool.total).toBe(9);
    const first = Array.from({ length: 9 }, () => pool.draw().id);
    expect(new Set(first).size).toBe(9); // 整池首轮不重复
    const second = pool.draw();
    expect(first).toContain(second.id); // 洗牌循环
    expect(pool.drawnCount()).toBe(10);
    // 指定标签：首轮不重复；标签池用尽后回退到整关剩余题（不局限标签）
    const tags = pool.availableTags() as ActionTag[];
    const tag = tags.find((t) => (pool.countsByTag()[t] ?? 0) >= 2)!;
    const tagBagSize = pool.countsByTag()[tag]!;
    const tagDraws = Array.from({ length: tagBagSize }, () => pool.draw(tag).id);
    expect(new Set(tagDraws).size).toBe(tagBagSize);
    const fallback = pool.draw(tag);
    expect(first).toContain(fallback.id); // 回退抽取的仍是本关题目
  });
});
