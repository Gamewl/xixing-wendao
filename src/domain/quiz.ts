import { DIFFICULTY_RULES } from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import type { LevelInfo, Question, QuestionBank } from '../data/questionBank';

export type RandomSource = () => number;

export interface AttemptOption {
  /** 展示顺序对应的字母（A/B/C/D） */
  displayKey: string;
  /** 源 JSON 中的选项字母，用于追溯 */
  sourceKey: string;
  text: string;
  isCorrect: boolean;
}

export interface AttemptQuestion {
  id: string;
  nan: number;
  difficulty: Difficulty;
  type: string;
  stem: string;
  tag: string;
  analysis: string;
  answerKey: string;
  answerText: string;
  options: AttemptOption[];
}

export interface QuizAttempt {
  nan: number;
  level: LevelInfo;
  difficulty: Difficulty;
  totalQuestions: number;
  questions: AttemptQuestion[];
}

const DISPLAY_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;

export function shuffle<T>(items: readonly T[], rng: RandomSource = Math.random): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = result[i]!;
    result[i] = result[j]!;
    result[j] = tmp;
  }
  return result;
}

function contentKey(question: Question): string {
  return JSON.stringify([
    question.stem.trim(),
    question.options.map((option) => option.text.trim()).sort(),
    question.answerText.trim(),
    question.analysis.trim(),
  ]);
}

/** 运行时兜底去重：即便题池被外部替换，也不允许同一局抽到内容重复的题。 */
function uniqueByContent(questions: readonly Question[]): Question[] {
  const seen = new Set<string>();
  const result: Question[] = [];
  for (const question of questions) {
    const key = contentKey(question);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(question);
  }
  return result;
}

/**
 * 按「难号 + 难度」抽题：严格来自该组题池，数量取 config 中的 3 / 5 / 10。
 * 题池由生成脚本保证内容唯一；此处再做一次运行时去重兜底，不足所需题量则抛错，
 * 绝不通过重复题凑数。抽中后仅随机题序。
 */
export function pickQuestionsForAttempt(
  bank: QuestionBank,
  nan: number,
  difficulty: Difficulty,
  rng: RandomSource = Math.random,
): Question[] {
  const need = DIFFICULTY_RULES[difficulty].count;
  const pool = bank.getQuestions(nan, difficulty);
  const uniquePool = uniqueByContent(pool);
  if (uniquePool.length < need) {
    throw new Error(
      `第 ${nan} 难「${difficulty}」不重复题量不足：需要 ${need} 题，现有唯一题 ${uniquePool.length} 题（原始 ${pool.length} 行）`,
    );
  }
  return shuffle(uniquePool, rng).slice(0, need);
}

/**
 * 生成一局答题数据：
 * - 题目来自 bank 的对应难号 + 难度；
 * - 题序随机，且同局题目内容不重复；
 * - 选项顺序随机，展示字母重新分配（A/B/C/D），判分依据 isCorrect 而非位置或 A/B/C/D；
 * - 每局/每次重试均重新洗牌。
 */
export function buildQuizAttempt(
  bank: QuestionBank,
  nan: number,
  difficulty: Difficulty,
  rng: RandomSource = Math.random,
): QuizAttempt {
  const level = bank.getLevel(nan);
  if (!level) throw new Error(`关卡 ${nan} 不存在`);

  const picked = pickQuestionsForAttempt(bank, nan, difficulty, rng);
  const questions: AttemptQuestion[] = picked.map((question) => {
    const shuffledOptions = shuffle(question.options, rng);
    return {
      id: question.id,
      nan: question.nan,
      difficulty: question.difficulty,
      type: question.type,
      stem: question.stem,
      tag: question.tag,
      analysis: question.analysis,
      answerKey: question.answerKey,
      answerText: question.answerText,
      options: shuffledOptions.map((option, index) => ({
        displayKey: DISPLAY_KEYS[index] ?? String(index + 1),
        sourceKey: option.key,
        text: option.text,
        isCorrect: option.isCorrect,
      })),
    };
  });

  return {
    nan,
    level,
    difficulty,
    totalQuestions: questions.length,
    questions,
  };
}
