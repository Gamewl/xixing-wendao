import { beforeAll, describe, expect, it } from 'vitest';
import {
  DIFFICULTY_ORDER,
  DIFFICULTY_RULES,
  PLAYABLE_LIMIT,
  TOTAL_LEVELS,
} from '../../src/config/gameConfig';
import type { Difficulty } from '../../src/data/types';
import { loadQuestionBank, type QuestionBank } from '../../src/data/questionBank';
import { buildQuizAttempt, pickQuestionsForAttempt } from '../../src/domain/quiz';
import { seededRng } from '../helpers/rng';

let bank: QuestionBank;

beforeAll(async () => {
  bank = await loadQuestionBank();
});

function attemptFor(nan: number, difficulty: Difficulty, seed = 42) {
  return buildQuizAttempt(bank, nan, difficulty, seededRng(seed));
}

describe('按难号 + 难度抽题（每局仍为 3 / 5 / 10）', () => {
  it('第 1 关三档分别抽 3 / 5 / 10 题，全部来自更大的对应题池', () => {
    for (const difficulty of DIFFICULTY_ORDER) {
      const attempt = attemptFor(1, difficulty);
      const pool = bank.getQuestions(1, difficulty);
      expect(pool).toHaveLength({ 基础: 9, 困难: 12, 地狱: 15 }[difficulty]);
      expect(attempt.nan).toBe(1);
      expect(attempt.difficulty).toBe(difficulty);
      expect(attempt.level.name).toBe('金蝉遭贬');
      expect(attempt.totalQuestions).toBe(DIFFICULTY_RULES[difficulty].count);
      expect(attempt.questions).toHaveLength(DIFFICULTY_RULES[difficulty].count);
      const poolIds = new Set(pool.map((q) => q.id));
      expect(attempt.questions.every((q) => poolIds.has(q.id))).toBe(true);
      for (const question of attempt.questions) {
        expect(question.nan).toBe(1);
        expect(question.difficulty).toBe(difficulty);
      }
    }
  });

  it('遍历全部 81 关 × 三档难度：题量恒为 3 / 5 / 10，同一局题 ID、题干与内容均不重复', () => {
    const rng = seededRng(7);
    for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
      for (const difficulty of DIFFICULTY_ORDER) {
        const attempt = buildQuizAttempt(bank, nan, difficulty, rng);
        expect(attempt.questions).toHaveLength(DIFFICULTY_RULES[difficulty].count);
        expect(attempt.questions.every((q) => q.nan === nan)).toBe(true);
        expect(attempt.questions.every((q) => q.difficulty === difficulty)).toBe(true);

        const ids = attempt.questions.map((q) => q.id);
        expect(new Set(ids).size).toBe(ids.length);

        const stems = attempt.questions.map((q) => q.stem.trim());
        expect(new Set(stems).size).toBe(stems.length);

        const signatures = attempt.questions.map((q) =>
          JSON.stringify([q.stem.trim(), q.options.map((o) => o.text).sort(), q.answerText, q.analysis]),
        );
        expect(new Set(signatures).size).toBe(signatures.length);
      }
    }
  });

  it('第 1 关困难 5 题、地狱 10 题均为不重复题，且来自对应 12 / 15 题池', () => {
    const hard = attemptFor(1, '困难');
    expect(hard.questions).toHaveLength(5);
    expect(new Set(hard.questions.map((q) => q.stem)).size).toBe(5);
    const hardPoolIds = new Set(bank.getQuestions(1, '困难').map((q) => q.id));
    expect(hard.questions.every((q) => hardPoolIds.has(q.id))).toBe(true);

    const hell = attemptFor(1, '地狱');
    expect(hell.questions).toHaveLength(10);
    expect(new Set(hell.questions.map((q) => q.stem)).size).toBe(10);
    const hellPoolIds = new Set(bank.getQuestions(1, '地狱').map((q) => q.id));
    expect(hell.questions.every((q) => hellPoolIds.has(q.id))).toBe(true);
    expect(hellPoolIds.size).toBe(15);
  });

  it('基础 / 困难 / 地狱三档题池互不重叠（第 1 关全面校验，其余关卡校验题干）', () => {
    expect(bank.getQuestions(1, '基础')).toHaveLength(9);
    const baseIds = new Set(attemptFor(1, '基础').questions.map((q) => q.id));
    const hardIds = new Set(attemptFor(1, '困难').questions.map((q) => q.id));
    const hellIds = new Set(attemptFor(1, '地狱').questions.map((q) => q.id));
    expect([...baseIds].filter((id) => hardIds.has(id) || hellIds.has(id))).toEqual([]);
    expect([...hardIds].filter((id) => hellIds.has(id))).toEqual([]);

    for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
      const stems = new Set<string>();
      for (const difficulty of DIFFICULTY_ORDER) {
        for (const question of bank.getQuestions(nan, difficulty)) {
          expect(stems.has(question.stem), `第 ${nan} 难跨难度重复题干：${question.stem}`).toBe(false);
          stems.add(question.stem);
        }
      }
      expect(stems.size).toBe(36);
    }
  });

  it('选项乱序后展示字母为 A/B/C/D，判分以 isCorrect 为准，而不是位置', () => {
    let sawCorrectNotAtA = false;
    for (let seed = 1; seed <= 30; seed += 1) {
      const attempt = attemptFor(1, '基础', seed);
      for (const question of attempt.questions) {
        expect(question.options.map((option) => option.displayKey)).toEqual(
          question.options.map((_, index) => 'ABCD'[index]),
        );
        const correct = question.options.filter((option) => option.isCorrect);
        expect(correct).toHaveLength(1);
        expect(correct[0]!.text).toBe(question.answerText);
        expect(new Set(question.options.map((option) => option.text)).size).toBe(
          question.options.length,
        );
        if (correct[0]!.displayKey !== 'A') sawCorrectNotAtA = true;
      }
    }
    expect(sawCorrectNotAtA).toBe(true);
  });

  it('每次尝试都重新洗牌：不同随机源得到不同题目组合/排列，但全部来自同一题池', () => {
    const a = attemptFor(2, '基础', 1);
    const b = attemptFor(2, '基础', 2);
    const poolIds = new Set(bank.getQuestions(2, '基础').map((q) => q.id));
    expect(a.questions.every((q) => poolIds.has(q.id))).toBe(true);
    expect(b.questions.every((q) => poolIds.has(q.id))).toBe(true);
    expect(JSON.stringify(a.questions)).not.toBe(JSON.stringify(b.questions));
  });

  it('判断题只渲染两个选项；地狱等题目的选项不含 null/空白/重复文本', () => {
    const judgmentQuestion = bank.questions.find((question) => question.type === '判断');
    expect(judgmentQuestion).toBeDefined();
    const attempt = attemptFor(judgmentQuestion!.nan, judgmentQuestion!.difficulty);
    const judgment = attempt.questions.find((question) => question.type === '判断');
    // 若随机抽样恰好未抽中判断题，则直接以题库中的判断题校验归一化结果。
    const inspected = judgment ?? {
      options: judgmentQuestion!.options.map((option, index) => ({
        displayKey: 'ABCD'[index]!,
        text: option.text,
        isCorrect: option.isCorrect,
      })),
    };
    expect(inspected.options).toHaveLength(2);
    expect(inspected.options.map((option) => option.displayKey)).toEqual(['A', 'B']);
    expect(inspected.options.filter((option) => option.isCorrect)).toHaveLength(1);
    expect(inspected.options.map((option) => option.text).sort()).toEqual(['正确', '错误']);

    for (const question of attemptFor(1, '地狱').questions) {
      expect(question.options.length).toBeGreaterThanOrEqual(2);
      expect(new Set(question.options.map((option) => option.text)).size).toBe(
        question.options.length,
      );
      expect(question.options.every((option) => option.text && option.text !== 'null')).toBe(true);
      expect(question.options.filter((option) => option.isCorrect)).toHaveLength(1);
    }
  });

  it('运行时兜底：即使外部题池返回重复题，也不会用重复内容凑题量', () => {
    const sample = bank.getQuestions(1, '基础')[0]!;
    const duplicatedBank = {
      getQuestions: () => [sample, sample, sample],
    } as unknown as QuestionBank;
    expect(() => pickQuestionsForAttempt(duplicatedBank, 1, '基础', seededRng(1))).toThrow(
      /不重复题量不足/,
    );
  });

  it('无效难号/难度会抛出明确错误', () => {
    expect(() => pickQuestionsForAttempt(bank, 999, '基础')).toThrow(/不重复题量不足/);
    expect(() => attemptFor(999, '基础')).toThrow(/不存在/);
    expect(() => attemptFor(1, '噩梦' as Difficulty)).toThrow();
  });

  it('81 难全部进入可玩范围（顺序解锁由存档领域逻辑控制）', () => {
    expect(PLAYABLE_LIMIT).toBe(81);
    expect(bank.getLevels().filter((level) => level.id <= PLAYABLE_LIMIT)).toHaveLength(81);
  });
});
