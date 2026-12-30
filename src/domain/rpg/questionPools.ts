import type { Question, QuestionBank } from '../../data/questionBank';
import type { Difficulty } from '../../data/types';
import { shuffle } from '../quiz';
import { ACTION_TAGS, actionTagFor, type ActionTag } from './actionTags';

/**
 * 战斗答题卷轴（v0.3.0 M3 / v2.0 去重规则）：
 * - 每次行动判定 1 题；优先按（难号 + 难度 + 行动标签）分组抽取；
 * - 用户 2026-12-30 要求：**同一关内答对的题不再出现；答错的题放回可重复出现**；
 * - 某标签池用尽后先回退到「整关尚未答对」的题（不局限标签），全部答对后才重置整池重洗；
 * - 连续两题避免同一题（题池允许时）；rng 可注入，保证测试确定性。
 */

interface TagBag {
  source: Question[];
  pool: Question[];
}

export interface BattleQuestionPool {
  difficulty: Difficulty;
  total: number;
  drawnCount(): number;
  /** 已答对并从题池移除的题数（本场）。 */
  answeredCorrectCount(): number;
  draw(tag?: ActionTag): Question;
  /** 判定结果回写：correct → 本场不再出现；false → 放回题池可重复。 */
  markAnswered(questionId: string, correct: boolean): void;
  /** 各标签题数（供调试快照与测试）。 */
  countsByTag(): Record<string, number>;
  availableTags(): ActionTag[];
}

export function createBattlePool(
  bank: QuestionBank,
  nan: number,
  difficulty: Difficulty,
  rng: () => number = Math.random,
): BattleQuestionPool {
  const source = bank.getQuestions(nan, difficulty);
  if (source.length === 0) {
    throw new Error(`第 ${nan} 难「${difficulty}」无题可考`);
  }
  const byId = new Map(source.map((q) => [q.id, q]));
  const tagged = source.map((question) => ({ question, tag: actionTagFor(question) }));
  const bags = new Map<ActionTag, TagBag>();
  for (const tag of ACTION_TAGS) {
    const list = tagged.filter((item) => item.tag === tag).map((item) => item.question);
    bags.set(tag, { source: list, pool: shuffle(list, rng) });
  }
  const globalBag: TagBag = { source, pool: shuffle(source, rng) };
  const correctIds = new Set<string>();
  let lastDrawnId: string | null = null;
  let drawn = 0;

  const poolOf = (bag: TagBag): Question[] => {
    // 惰性过滤：已答对的题一律不再出现。
    if (bag.pool.some((q) => correctIds.has(q.id))) bag.pool = bag.pool.filter((q) => !correctIds.has(q.id));
    return bag.pool;
  };
  const popAvoidRepeat = (pool: Question[]): Question => {
    const q = pool.pop()!;
    if (q.id === lastDrawnId && pool.length > 0) {
      const alt = pool.pop()!;
      pool.push(q);
      return alt;
    }
    return q;
  };
  const take = (pool: Question[]): Question => {
    const q = popAvoidRepeat(pool);
    lastDrawnId = q.id;
    drawn += 1;
    return q;
  };
  const resetAll = (): void => {
    // 整关全部答对过仍被抽题：重置去重集合与全部题池（兜底重洗）。
    correctIds.clear();
    for (const bag of bags.values()) bag.pool = shuffle(bag.source, rng);
    globalBag.pool = shuffle(source, rng);
  };

  const drawOne = (tag?: ActionTag): Question => {
    if (tag) {
      const bag = bags.get(tag);
      if (bag) {
        const tagPool = poolOf(bag);
        if (tagPool.length > 0) return take(tagPool);
      }
    }
    const globalPool = poolOf(globalBag);
    if (globalPool.length > 0) return take(globalPool);
    resetAll();
    if (tag) {
      const bag = bags.get(tag);
      if (bag && bag.pool.length > 0) return take(bag.pool);
    }
    return take(globalBag.pool);
  };

  return {
    difficulty,
    total: source.length,
    drawnCount: () => drawn,
    answeredCorrectCount: () => correctIds.size,
    draw: (tag?: ActionTag) => drawOne(tag),
    markAnswered: (questionId: string, correct: boolean) => {
      if (correct) {
        correctIds.add(questionId);
        for (const bag of [...bags.values(), globalBag]) {
          bag.pool = bag.pool.filter((q) => q.id !== questionId);
        }
      } else {
        const question = byId.get(questionId);
        if (question) {
          const tag = actionTagFor(question);
          const bag = bags.get(tag);
          if (bag && !bag.pool.some((q) => q.id === questionId)) bag.pool.push(question);
          if (!globalBag.pool.some((q) => q.id === questionId)) globalBag.pool.push(question);
        }
      }
    },
    countsByTag: () => {
      const counts: Record<string, number> = {};
      for (const [key, bag] of bags) counts[key] = bag.source.length;
      return counts;
    },
    availableTags: () => ACTION_TAGS.filter((tag) => (bags.get(tag)?.source.length ?? 0) > 0),
  };
}
