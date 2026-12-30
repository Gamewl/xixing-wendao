import { beforeAll, describe, expect, it } from 'vitest';
import sourceData from '../../data/questions_full.json';
import expandedData from '../../data/questions_expanded.json';
import { DIFFICULTY_ORDER, DIFFICULTY_RULES, TOTAL_LEVELS } from '../../src/config/gameConfig';
import { createQuestionBank, loadQuestionBank, type QuestionBank } from '../../src/data/questionBank';

let bank: QuestionBank;

beforeAll(async () => {
  bank = await loadQuestionBank();
});

function sourceSignature(question: (typeof sourceData.questions)[number]): string {
  return JSON.stringify([
    question.stem.trim(),
    Object.entries(question.options)
      .filter(([, value]) => typeof value === 'string' && value.trim())
      .map(([key, value]) => [key, String(value).trim()]),
    question.answer,
    question.analysis.trim(),
  ]);
}

describe('源题库（data/questions_full.json，只读保留）', () => {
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

  it('源题库的重复行与选项重复现状保持未改动（只读校验）', () => {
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

describe('运行时题库（data/questions_expanded.json，去重 + 衍生补足）', () => {
  it('加载 81 关 / 1458 题：基础 243、困难 405、地狱 810', () => {
    expect(bank.counts).toEqual({
      levels: 81,
      questions: 1458,
      byDifficulty: { 基础: 243, 困难: 405, 地狱: 810 },
    });
    expect(bank.questions).toHaveLength(1458);
    expect(bank.levels).toHaveLength(81);
    expect(bank.levels[0]).toMatchObject({ id: 1, name: '金蝉遭贬' });
    expect(bank.levels[80]).toMatchObject({ id: 81, name: '圆满归真' });
    expect(bank.sourceInfo).toEqual({
      originalQuestions: 972,
      keptSourceQuestions: 423,
      droppedDuplicateRows: 549,
      generatedQuestions: 1035,
    });
  });

  it('每关每难度题量恰好为 3 / 5 / 10，与 config 一致', () => {
    expect(DIFFICULTY_RULES['基础'].count).toBe(3);
    expect(DIFFICULTY_RULES['困难'].count).toBe(5);
    expect(DIFFICULTY_RULES['地狱'].count).toBe(10);
    let total = 0;
    for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
      for (const difficulty of DIFFICULTY_ORDER) {
        const questions = bank.getQuestions(nan, difficulty);
        expect(questions).toHaveLength(DIFFICULTY_RULES[difficulty].count);
        for (const question of questions) {
          expect(question.nan).toBe(nan);
          expect(question.difficulty).toBe(difficulty);
        }
        total += questions.length;
      }
    }
    expect(total).toBe(1458);
  });

  it('每关同难度题干与内容不重复；同一关跨难度题干也不重复', () => {
    for (let nan = 1; nan <= 81; nan += 1) {
      const levelQuestions = expandedData.questions.filter((q) => q.nan === nan);
      expect(levelQuestions).toHaveLength(3 + 5 + 10);
      const levelStems = levelQuestions.map((q) => q.stem);
      expect(new Set(levelStems).size).toBe(18);
      for (const difficulty of DIFFICULTY_ORDER) {
        const pair = bank.getQuestions(nan, difficulty);
        const stems = pair.map((q) => q.stem);
        expect(new Set(stems).size).toBe(pair.length);
        const signatures = pair.map((q) =>
          JSON.stringify([q.stem, q.options.map((o) => o.text).sort(), q.answerText, q.analysis]),
        );
        expect(new Set(signatures).size).toBe(pair.length);
      }
    }
  });

  it('保留 423 道源题并去掉重复行；补足 1035 道衍生题（困难 312、地狱 723）', () => {
    const derived = bank.questions.filter((question) => question.derived);
    const sourceKept = bank.questions.filter((question) => !question.derived);
    expect(derived).toHaveLength(1035);
    expect(sourceKept).toHaveLength(423);
    expect(derived.filter((q) => q.difficulty === '基础')).toHaveLength(0);
    expect(derived.filter((q) => q.difficulty === '困难')).toHaveLength(312);
    expect(derived.filter((q) => q.difficulty === '地狱')).toHaveLength(723);
    expect(bank.questions.filter((q) => q.difficulty === '基础').every((q) => !q.derived)).toBe(true);
    for (const question of derived) {
      expect(question.tag.startsWith('衍生·')).toBe(true);
      expect(question.analysis).toContain('依据');
      expect(question.options).toHaveLength(4);
      expect(question.type).toBe('单选');
    }
    // 源题去重：每个完整内容签名只保留首次出现的那一行。
    const keptIds = new Set(sourceKept.map((q) => q.id));
    const expectedUniqueIds = new Set<string>();
    for (const question of sourceData.questions) {
      if (!expectedUniqueIds.has(sourceSignature(question))) {
        expectedUniqueIds.add(sourceSignature(question));
        expect(keptIds.has(question.id)).toBe(true);
      }
    }
    expect(expectedUniqueIds.size).toBe(423);
    expect(keptIds.size).toBe(423);
  });

  it('第 1 关：基础 Q001–Q003；困难 5 题含 Q004–Q006 + 2 衍生；地狱 10 题含 Q008 + 9 衍生；Q007/Q009–Q012 重复行不进入运行时', () => {
    const basic = bank.getQuestions(1, '基础');
    expect(basic.map((q) => q.id)).toEqual(['Q001', 'Q002', 'Q003']);
    expect(basic.map((q) => q.answerKey)).toEqual(['A', 'B', 'B']);
    expect(basic[0]!.stem).toBe('唐僧前世是谁？');

    const hard = bank.getQuestions(1, '困难');
    expect(hard).toHaveLength(5);
    expect(hard.filter((q) => !q.derived).map((q) => q.id).sort()).toEqual(['Q004', 'Q005', 'Q006']);
    expect(hard.filter((q) => q.derived)).toHaveLength(2);
    expect(hard.every((q) => q.stem && q.answerText && q.analysis)).toBe(true);

    const hell = bank.getQuestions(1, '地狱');
    expect(hell).toHaveLength(10);
    expect(hell.filter((q) => !q.derived).map((q) => q.id)).toEqual(['Q008']);
    expect(hell.filter((q) => q.derived)).toHaveLength(9);
    expect(bank.getQuestion('Q007')).toBeUndefined();
    for (const removed of ['Q009', 'Q010', 'Q011', 'Q012']) {
      expect(bank.getQuestion(removed)).toBeUndefined();
    }
    // 第 1 关三档之间没有任何重复题干
    const allStems = [...basic, ...hard, ...hell].map((q) => q.stem);
    expect(new Set(allStems).size).toBe(18);
  });

  it('所有题目的展示选项：无空项、无重复文本、恰有一个正确项', () => {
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
      expect(question.analysis.trim().length).toBeGreaterThan(0);
      // 源题允许判断题只有 2 项；其余题应为 3–4 项
      if (!question.derived && question.options.length === 2) {
        expect(question.type).toBe('判断');
      } else {
        expect(question.options.length).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('判断题过滤 null 选项：Q015 仅保留「正确 / 错误」两项；全库仍然保留 75 道判断', () => {
    const q015 = bank.getQuestion('Q015');
    expect(q015?.type).toBe('判断');
    expect(q015?.options.map((option) => option.text)).toEqual(['正确', '错误']);
    expect(q015?.options.map((option) => option.key)).toEqual(['A', 'B']);
    expect(q015?.answerText).toBe('正确');
    expect(bank.questions.filter((q) => q.type === '判断')).toHaveLength(75);
    for (const question of bank.questions.filter((q) => q.type === '判断')) {
      expect(question.options).toHaveLength(2);
    }
  });

  it('重复选项文本按文本合并并保留正确答案：Q008/Q488/Q956/Q968', () => {
    const q008 = bank.getQuestion('Q008');
    expect(q008?.options.map((option) => option.text)).toEqual(['1', '2', '81']);
    expect(q008?.answerText).toBe('1');

    const q488 = bank.getQuestion('Q488');
    expect(q488?.options.map((option) => option.text)).toEqual(['41', '6', '99']);
    expect(q488?.answerText).toBe('41');

    const q956 = bank.getQuestion('Q956');
    expect(q956?.options.map((option) => option.text)).toEqual(['80', '81', '79']);
    expect(q956?.answerText).toBe('80');
    expect(q956?.options.filter((option) => option.text === '81')).toHaveLength(1);

    const q968 = bank.getQuestion('Q968');
    expect(q968?.options.map((option) => option.text)).toEqual(['81', '82', '80']);
    expect(q968?.answerText).toBe('81');

    for (const removed of ['Q489', 'Q957', 'Q969']) {
      expect(bank.getQuestion(removed)).toBeUndefined();
    }
  });

  it('未知查询返回空，不抛异常', () => {
    expect(bank.getQuestions(999, '基础')).toEqual([]);
    expect(bank.getLevel(999)).toBeUndefined();
    expect(bank.getQuestion('Q9999')).toBeUndefined();
    expect(bank.getQuestion('Q001')).toBeDefined();
  });

  it('校验器能拒绝题量不足或同组重复题干的题库', () => {
    const missing = JSON.parse(JSON.stringify(expandedData)) as typeof expandedData;
    missing.questions = missing.questions.filter((q) => !(q.nan === 81 && q.difficulty === '地狱' && q.id === 'G081-9'));
    missing.meta.total_questions = missing.questions.length;
    expect(() => createQuestionBank(missing)).toThrow(/第 81 难|需要 10 题/);

    const duplicate = JSON.parse(JSON.stringify(expandedData)) as typeof expandedData;
    const target = duplicate.questions.find((q) => q.id === 'G081-2');
    const source = duplicate.questions.find((q) => q.id === 'G081-1');
    if (!target || !source) throw new Error('测试数据缺少 G081 题目');
    target.stem = source.stem;
    expect(() => createQuestionBank(duplicate)).toThrow(/重复题目/);
  });
});
