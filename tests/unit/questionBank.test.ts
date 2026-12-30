import { beforeAll, describe, expect, it } from 'vitest';
import sourceData from '../../data/questions_full.json';
import expandedData from '../../data/questions_expanded.json';
import { DIFFICULTY_ORDER, DIFFICULTY_RULES, TOTAL_LEVELS } from '../../src/config/gameConfig';
import { createQuestionBank, loadQuestionBank, type QuestionBank } from '../../src/data/questionBank';

let bank: QuestionBank;

const POOL = { 基础: 9, 困难: 12, 地狱: 15 } as const;
const CATEGORIES = new Set(['人物', '情节', '主题', '艺术', '文化', '语言', '阅读', '应用']);
const BANNED_STEMS = [
  /第[一二三四五六七八九十百零〇0-9]+难/,
  /(上一难|下一难|前一难|后一难|上一关|下一关|本关|本难|这一难|这一关|哪一关|哪一难|第几关|第几难)/,
  /(紧接|相邻|属于哪一程|哪一程|难簿|难号|题量|本题库|知识标签|精确位置)/,
  /八十一难/,
  /(下列说法|以下说法)/,
];

beforeAll(async () => {
  bank = await loadQuestionBank();
});

describe('旧版源题库（data/questions_full.json，只读归档）', () => {
  it('原文件仍为 81 关 / 972 题，基础 3 / 困难 4 / 地狱 5', () => {
    expect(sourceData.levels).toHaveLength(81);
    expect(sourceData.questions).toHaveLength(972);
    expect(sourceData.meta.difficulty_rule).toEqual({ 基础: 3, 困难: 4, 地狱: 5 });
    for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
      expect(sourceData.questions.filter((q) => q.nan === nan && q.difficulty === '基础')).toHaveLength(3);
      expect(sourceData.questions.filter((q) => q.nan === nan && q.difficulty === '困难')).toHaveLength(4);
      expect(sourceData.questions.filter((q) => q.nan === nan && q.difficulty === '地狱')).toHaveLength(5);
    }
  });

  it('旧题的重复行与选项重复保留原样，作为历史对照', () => {
    const q007 = sourceData.questions.find((q) => q.id === 'Q007');
    const q006 = sourceData.questions.find((q) => q.id === 'Q006');
    expect(q007?.stem).toBe(q006?.stem);
    expect(q007?.options).toEqual(q006?.options);
    const q009 = sourceData.questions.find((q) => q.id === 'Q009');
    expect(q009?.options.A).toBe('1');
    expect(q009?.options.C).toBe('1');
    const q015 = sourceData.questions.find((q) => q.id === 'Q015');
    expect(q015?.options).toMatchObject({ A: '正确', B: '错误', C: null, D: null });
  });
});

describe('运行时精编题库（data/questions_expanded.json）', () => {
  it('加载 81 关 / 2916 题：基础 729、困难 972、地狱 1215；无模板衍生题', () => {
    expect(bank.counts).toEqual({
      levels: 81,
      questions: 2916,
      byDifficulty: { 基础: 729, 困难: 972, 地狱: 1215 },
    });
    expect(bank.questions).toHaveLength(2916);
    expect(bank.levels).toHaveLength(81);
    expect(bank.levels[0]).toMatchObject({ id: 1, name: '金蝉遭贬', tag: '前世' });
    expect(bank.levels[80]).toMatchObject({ id: 81, name: '圆满归真', tag: '归真' });
    expect(bank.sourceInfo).toEqual({
      originalQuestions: 2916,
      keptSourceQuestions: 2916,
      droppedDuplicateRows: 0,
      generatedQuestions: 0,
    });
    expect(bank.questions.every((question) => question.derived === false)).toBe(true);
    expect(bank.questions.some((question) => question.tag.startsWith('衍生'))).toBe(false);
  });

  it('每关题池恰好为 9 / 12 / 15；对局抽题量仍为 3 / 5 / 10，不被扩池改变', () => {
    expect(DIFFICULTY_RULES['基础'].count).toBe(3);
    expect(DIFFICULTY_RULES['困难'].count).toBe(5);
    expect(DIFFICULTY_RULES['地狱'].count).toBe(10);
    expect(expandedData.meta.pool_size).toEqual(POOL);
    expect(expandedData.meta.difficulty_rule).toEqual({ 基础: 3, 困难: 5, 地狱: 10 });
    let total = 0;
    for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
      for (const difficulty of DIFFICULTY_ORDER) {
        const questions = bank.getQuestions(nan, difficulty);
        expect(questions).toHaveLength(POOL[difficulty]);
        for (const question of questions) {
          expect(question.nan).toBe(nan);
          expect(question.difficulty).toBe(difficulty);
        }
        total += questions.length;
      }
    }
    expect(total).toBe(2916);
  });

  it('每关 36 个题干与 36 个知识点均不重复；全库 2916 个题干唯一', () => {
    const globalStems = new Set<string>();
    for (let nan = 1; nan <= 81; nan += 1) {
      const levelQuestions = expandedData.questions.filter((q) => q.nan === nan);
      expect(levelQuestions).toHaveLength(36);
      const levelStems = levelQuestions.map((q) => q.stem.trim());
      expect(new Set(levelStems).size).toBe(36);
      const levelTags = levelQuestions.map((q) => q.tag.trim());
      expect(new Set(levelTags).size).toBe(36);
      for (const stem of levelStems) {
        expect(globalStems.has(stem)).toBe(false);
        globalStems.add(stem);
      }
      for (const difficulty of DIFFICULTY_ORDER) {
        const pair = bank.getQuestions(nan, difficulty);
        const signatures = pair.map((q) =>
          JSON.stringify([q.stem, q.options.map((o) => o.text).sort(), q.answerText, q.analysis]),
        );
        expect(new Set(signatures).size).toBe(pair.length);
      }
    }
    expect(globalStems.size).toBe(2916);
  });

  it('题目只考原著：无难号/上下难/题量/标签等元信息题，无“下列说法”空壳题', () => {
    for (const question of bank.questions) {
      for (const pattern of BANNED_STEMS) {
        expect(pattern.test(question.stem), `疑似元信息/模板题干：${question.id} ${question.stem}`).toBe(false);
      }
      for (const option of question.options) {
        expect(option.text).not.toMatch(/以上都对|以上都不对|以上均对|以上均错|以上皆对|以上皆错/);
      }
      expect(question.analysis).toMatch(/第[一二三四五六七八九十百零〇0-9]+回/);
      expect(question.analysis.length).toBeGreaterThanOrEqual(35);
    }
  });

  it('每题知识点为“类别·具体知识点”，每关覆盖至少 5 类并包含阅读/应用', () => {
    for (let nan = 1; nan <= 81; nan += 1) {
      const levelQuestions = bank.getQuestions(nan, '基础')
        .concat(bank.getQuestions(nan, '困难'))
        .concat(bank.getQuestions(nan, '地狱'));
      const counts = new Map<string, number>();
      for (const question of levelQuestions) {
        const [category, ...rest] = question.tag.split('·');
        expect(CATEGORIES.has(category ?? '')).toBe(true);
        expect((rest.join('·') ?? '').trim().length).toBeGreaterThan(0);
        counts.set(category ?? '', (counts.get(category ?? '') ?? 0) + 1);
      }
      expect([...counts.keys()].length).toBeGreaterThanOrEqual(5);
      for (const category of ['人物', '情节', '主题', '艺术']) expect(counts.get(category) ?? 0).toBeGreaterThan(0);
      expect((counts.get('文化') ?? 0) + (counts.get('语言') ?? 0)).toBeGreaterThanOrEqual(2);
      expect((counts.get('阅读') ?? 0) + (counts.get('应用') ?? 0)).toBeGreaterThanOrEqual(2);
    }
  });

  it('所有展示选项无空项、无重复文本、恰有一个正确项；判断题只保留两项', () => {
    let judgmentCount = 0;
    const judgmentAnswers = new Set<string>();
    for (const question of bank.questions) {
      expect(question.options.length).toBeGreaterThanOrEqual(2);
      for (const option of question.options) {
        expect(option.text.trim().length).toBeGreaterThan(0);
        expect(option.text).toBe(option.text.trim());
      }
      const texts = question.options.map((option) => option.text);
      expect(new Set(texts).size).toBe(texts.length);
      const correct = question.options.filter((option) => option.isCorrect);
      expect(correct).toHaveLength(1);
      expect(correct[0]!.text).toBe(question.answerText);
      if (question.type === '判断') {
        judgmentCount += 1;
        judgmentAnswers.add(question.answerKey);
        expect(question.options.map((option) => option.text)).toEqual(['正确', '错误']);
      } else {
        expect(question.options).toHaveLength(4);
      }
    }
    expect(judgmentCount).toBeGreaterThan(0);
    expect(judgmentAnswers).toEqual(new Set(['A', 'B']));
  });

  it('答案字母无极端偏置：单选 A/B/C/D 各占合理比例', () => {
    const single = bank.questions.filter((question) => question.type === '单选');
    const counts = { A: 0, B: 0, C: 0, D: 0 };
    for (const question of single) counts[question.answerKey as keyof typeof counts] += 1;
    for (const letter of ['A', 'B', 'C', 'D'] as const) {
      expect(counts[letter] / single.length).toBeGreaterThan(0.18);
      expect(counts[letter] / single.length).toBeLessThan(0.32);
    }
  });

  it('未知查询返回空，不抛异常', () => {
    expect(bank.getQuestions(999, '基础')).toEqual([]);
    expect(bank.getLevel(999)).toBeUndefined();
    expect(bank.getQuestion('Q9999')).toBeUndefined();
    expect(bank.getQuestion('Q0001')).toBeDefined();
  });

  it('校验器能拒绝题量不足或同组重复题干的题库', () => {
    const missing = JSON.parse(JSON.stringify(expandedData)) as typeof expandedData;
    // 地狱每关有 15 道题池，而运行时最低需要 10 道；删到 9 道才应触发校验失败。
    const removedIds = new Set(
      missing.questions
        .filter((q) => q.nan === 81 && q.difficulty === '地狱')
        .slice(0, 6)
        .map((q) => q.id),
    );
    missing.questions = missing.questions.filter((q) => !removedIds.has(q.id));
    missing.meta.total_questions = missing.questions.length;
    expect(() => createQuestionBank(missing)).toThrow(/第 81 难「地狱」需要 10 题/);

    const duplicate = JSON.parse(JSON.stringify(expandedData)) as typeof expandedData;
    const target = duplicate.questions.find((q) => q.id === 'Q2916');
    const source = duplicate.questions.find((q) => q.id === 'Q2915');
    if (!target || !source) throw new Error('测试数据缺少 81 关地狱题');
    target.stem = source.stem;
    expect(() => createQuestionBank(duplicate)).toThrow(/重复题目/);
  });
});
