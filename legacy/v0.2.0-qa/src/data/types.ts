export const DIFFICULTIES = ['基础', '困难', '地狱'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === 'string' && (DIFFICULTIES as readonly string[]).includes(value);
}

/** data/questions_full.json 中单题的原始结构（只读，不修改源数据）。 */
export interface RawQuestion {
  id: string;
  nan: number;
  difficulty: string;
  type: string;
  stem: string;
  options: Record<string, string | null>;
  answer: string;
  analysis: string;
  tag: string;
}

export interface RawLevel {
  id: number;
  name: string;
  summary?: string;
  characters?: string;
  tag?: string;
}

export interface RawQuestionBank {
  project: string;
  version: string;
  levels: RawLevel[];
  questions: RawQuestion[];
  meta: {
    total_levels: number;
    total_questions: number;
    difficulty_rule: Record<string, number>;
  };
}
