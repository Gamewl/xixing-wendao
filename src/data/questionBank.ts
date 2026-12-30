import { DIFFICULTY_ORDER, DIFFICULTY_RULES, TOTAL_LEVELS } from '../config/gameConfig';
import { isDifficulty, type Difficulty } from './types';
import { isInteger, isNonEmptyString, isRecord } from '../utils/guards';

export interface LevelInfo {
  id: number;
  name: string;
  summary: string;
  characters: string;
  tag: string;
}

/**
 * 展示层的选项模型。
 * key 保留源 JSON 的原始选项字母；options 已去除空选项与重复文本，
 * 因此源题中的「判断题 C/D = null」与「同题出现两个相同选项文本」不会造成空按钮或误判。
 */
export interface QuestionOption {
  key: string;
  text: string;
  isCorrect: boolean;
}

export interface Question {
  id: string;
  nan: number;
  difficulty: Difficulty;
  type: string;
  stem: string;
  tag: string;
  options: QuestionOption[];
  /** 源 JSON 中记录的答案字母（保留用于追溯/测试） */
  answerKey: string;
  /** 正确答案的展示文本 */
  answerText: string;
  analysis: string;
  /** 行动标签（攻击/技能/法宝/神通/防守/识破）；源题库未标注时由战斗层确定性推导。 */
  actionTag?: string;
  /** 是否为根据关卡资料派生的补充题（用于测试与内容追溯；原题保留 derived=false） */
  derived: boolean;
}

export interface BankCounts {
  levels: number;
  questions: number;
  byDifficulty: Record<Difficulty, number>;
}

export interface BankSourceInfo {
  /** v3 精编源的总题数（2916）；旧字段名保留以兼容现有调试快照与日志。 */
  originalQuestions: number;
  /** 校验保留的精编题数（2916，等于 originalQuestions；无模板衍生题）。 */
  keptSourceQuestions: number;
  /** 精编源丢弃的重复行数（0）。 */
  droppedDuplicateRows: number;
  /** 自动补足/衍生题数（0）。 */
  generatedQuestions: number;
}

export interface QuestionBank {
  readonly project: string;
  readonly version: string;
  readonly counts: BankCounts;
  readonly sourceInfo: BankSourceInfo | null;
  readonly levels: readonly LevelInfo[];
  readonly questions: readonly Question[];
  getLevels(): readonly LevelInfo[];
  getLevel(nan: number): LevelInfo | undefined;
  getQuestion(id: string): Question | undefined;
  /** 返回指定难号与难度的全部题目（精编题按生成顺序）。每关题池为 9 / 12 / 15 且组内不重复；对局按 config 抽 3 / 5 / 10。 */
  getQuestions(nan: number, difficulty: Difficulty): Question[];
}

function fail(message: string): never {
  throw new Error(`[题库] ${message}`);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) fail(message);
}

function trimOptional(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 展示层选项归一化：
 * 1. 过滤 null / 空字符串（判断题只有 A、B 两项）；
 * 2. 合并文本完全相同的选项。若重复组中含有正确答案字母，则保留正确答案字母，
 *    避免出现「文本正确但字母不是 answer」的误判；
 * 3. 保留源顺序，后续抽题/乱序由 domain/quiz 完成。
 */
export function normalizeOptions(
  rawOptions: Record<string, unknown>,
  answerKey: string,
): QuestionOption[] {
  const byText = new Map<string, { key: string; text: string }>();
  for (const [key, rawText] of Object.entries(rawOptions)) {
    if (typeof rawText !== 'string') continue;
    const text = rawText.trim();
    if (!text) continue;
    const existing = byText.get(text);
    if (!existing) {
      byText.set(text, { key, text });
    } else if (key === answerKey) {
      // 让正确答案的源字母在合并后仍然有效（Map 覆盖不改变插入顺序）。
      byText.set(text, { key, text });
    }
  }
  return [...byText.values()].map((option) => ({
    ...option,
    isCorrect: option.key === answerKey,
  }));
}

function normalizeRawQuestion(raw: unknown, index: number): Question {
  const where = `questions[${index}]`;
  assert(isRecord(raw), `${where} 必须是对象`);
  assert(isNonEmptyString(raw.id), `${where} 缺少 id`);
  const id = raw.id.trim();
  assert(isNonEmptyString(raw.type), `${id} 缺少题型 type`);
  assert(isNonEmptyString(raw.stem), `${id} 缺少题干 stem`);
  assert(isNonEmptyString(raw.analysis), `${id} 缺少解析 analysis`);
  assert(isNonEmptyString(raw.answer), `${id} 缺少答案 answer`);
  assert(isDifficulty(raw.difficulty), `${id} 的 difficulty 非法：${String(raw.difficulty)}`);
  assert(isInteger(raw.nan) && raw.nan >= 1 && raw.nan <= TOTAL_LEVELS, `${id} 的 nan 非法`);
  assert(isRecord(raw.options), `${id} 的 options 必须是对象`);

  const rawOptions = raw.options;
  const answerKey = raw.answer.trim();
  assert(
    typeof rawOptions[answerKey] === 'string' && rawOptions[answerKey].trim().length > 0,
    `${id} 的答案字母 ${answerKey} 未指向有效选项`,
  );

  const options = normalizeOptions(rawOptions, answerKey);
  assert(options.length >= 2, `${id} 的有效选项不足 2 个`);
  const correct = options.filter((option) => option.isCorrect);
  assert(correct.length === 1, `${id} 必须恰有一个正确选项（实际 ${correct.length} 个）`);

  return {
    id,
    nan: raw.nan,
    difficulty: raw.difficulty,
    type: raw.type.trim(),
    stem: raw.stem.trim(),
    tag: trimOptional(raw.tag),
    options,
    answerKey,
    answerText: correct[0]!.text,
    analysis: raw.analysis.trim(),
    actionTag: typeof raw.actionTag === 'string' && raw.actionTag.trim() ? raw.actionTag.trim() : undefined,
    derived: raw.derived === true,
  };
}

function normalizeRawLevel(raw: unknown, index: number): LevelInfo {
  const where = `levels[${index}]`;
  assert(isRecord(raw), `${where} 必须是对象`);
  assert(isInteger(raw.id) && raw.id >= 1 && raw.id <= TOTAL_LEVELS, `${where} 的 id 非法`);
  assert(isNonEmptyString(raw.name), `${where} 缺少关卡名 name`);
  return {
    id: raw.id,
    name: raw.name.trim(),
    summary: trimOptional(raw.summary),
    characters: trimOptional(raw.characters),
    tag: trimOptional(raw.tag),
  };
}

export function validateRawQuestionBank(raw: unknown): void {
  assert(isRecord(raw), '题库根节点必须是对象');
  assert(isNonEmptyString(raw.project), '缺少 project');
  assert(isNonEmptyString(raw.version), '缺少 version');
  assert(Array.isArray(raw.levels), 'levels 必须是数组');
  assert(Array.isArray(raw.questions), 'questions 必须是数组');
  assert(isRecord(raw.meta), 'meta 必须是对象');

  const meta = raw.meta;
  assert(
    isInteger(meta.total_levels) && meta.total_levels === TOTAL_LEVELS,
    `meta.total_levels 应为 ${TOTAL_LEVELS}，实际为 ${String(meta.total_levels)}`,
  );
  assert(
    isInteger(meta.total_questions) && meta.total_questions === raw.questions.length,
    `meta.total_questions=${String(meta.total_questions)} 与实际题数 ${raw.questions.length} 不一致`,
  );
  assert(isRecord(meta.difficulty_rule), 'meta.difficulty_rule 必须是对象');

  for (const difficulty of DIFFICULTY_ORDER) {
    const ruleCount = DIFFICULTY_RULES[difficulty].count;
    const metaCount = meta.difficulty_rule[difficulty];
    assert(
      metaCount === ruleCount,
      `meta.difficulty_rule["${difficulty}"]=${String(metaCount)} 与 config 题量 ${ruleCount} 不一致`,
    );
  }

  // levels：校验 1..81 连续
  const levelIds = new Set<number>();
  raw.levels.forEach((level, index) => {
    const normalized = normalizeRawLevel(level, index);
    assert(!levelIds.has(normalized.id), `levels 出现重复 id：${normalized.id}`);
    levelIds.add(normalized.id);
  });
  assert(raw.levels.length === TOTAL_LEVELS, `levels 数量应为 ${TOTAL_LEVELS}，实际 ${raw.levels.length}`);
  for (let id = 1; id <= TOTAL_LEVELS; id += 1) {
    assert(levelIds.has(id), `levels 缺少第 ${id} 难`);
  }

  // questions：结构、答案、去重规则与题量分布
  const ids = new Set<string>();
  const pairCounts = new Map<string, number>();
  const pairStems = new Map<string, Set<string>>();
  raw.questions.forEach((question, index) => {
    const normalized = normalizeRawQuestion(question, index);
    assert(!ids.has(normalized.id), `questions 出现重复 id：${normalized.id}`);
    ids.add(normalized.id);
    const pairKey = `${normalized.nan}|${normalized.difficulty}`;
    pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
    const stems = pairStems.get(pairKey) ?? new Set<string>();
    assert(
      !stems.has(normalized.stem),
      `第 ${normalized.nan} 难「${normalized.difficulty}」出现重复题目：「${normalized.stem}」`,
    );
    stems.add(normalized.stem);
    pairStems.set(pairKey, stems);
  });

  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    for (const difficulty of DIFFICULTY_ORDER) {
      const need = DIFFICULTY_RULES[difficulty].count;
      const actual = pairCounts.get(`${nan}|${difficulty}`) ?? 0;
      assert(actual >= need, `第 ${nan} 难「${difficulty}」需要 ${need} 题，实际只有 ${actual} 题`);
    }
  }
}

class QuestionBankImpl implements QuestionBank {
  readonly project: string;
  readonly version: string;
  readonly counts: BankCounts;
  readonly sourceInfo: BankSourceInfo | null;
  readonly levels: readonly LevelInfo[];
  readonly questions: readonly Question[];

  private readonly levelById: Map<number, LevelInfo>;
  private readonly questionById: Map<string, Question>;
  private readonly byPair: Map<string, Question[]>;

  constructor(raw: Record<string, unknown>) {
    const rawLevels = raw.levels as unknown[];
    const rawQuestions = raw.questions as unknown[];
    const meta = raw.meta as Record<string, unknown>;

    this.project = String(raw.project);
    this.version = String(raw.version);
    this.levels = rawLevels
      .map((level, index) => normalizeRawLevel(level, index))
      .sort((a, b) => a.id - b.id);
    this.questions = rawQuestions.map((question, index) => normalizeRawQuestion(question, index));

    const byDifficulty = Object.fromEntries(
      DIFFICULTY_ORDER.map((difficulty) => [
        difficulty,
        this.questions.filter((question) => question.difficulty === difficulty).length,
      ]),
    ) as Record<Difficulty, number>;

    this.counts = {
      levels: this.levels.length,
      questions: this.questions.length,
      byDifficulty,
    };
    const rawSource = isRecord(meta.source) ? meta.source : null;
    this.sourceInfo =
      rawSource &&
      typeof rawSource.original_questions === 'number' &&
      typeof rawSource.unique_source_questions_kept === 'number' &&
      typeof rawSource.dropped_duplicate_source_rows === 'number' &&
      typeof rawSource.generated_questions === 'number'
        ? {
            originalQuestions: rawSource.original_questions,
            keptSourceQuestions: rawSource.unique_source_questions_kept,
            droppedDuplicateRows: rawSource.dropped_duplicate_source_rows,
            generatedQuestions: rawSource.generated_questions,
          }
        : null;
    this.levelById = new Map(this.levels.map((level) => [level.id, level]));
    this.questionById = new Map(this.questions.map((question) => [question.id, question]));
    this.byPair = new Map();
    for (const question of this.questions) {
      const key = `${question.nan}|${question.difficulty}`;
      const list = this.byPair.get(key);
      if (list) list.push(question);
      else this.byPair.set(key, [question]);
    }

    // meta 已校验，这里仅确保 total_questions 数值与加载数量一致。
    const total = Number(meta.total_questions);
    if (total !== this.questions.length) {
      fail(`题量校验失败：meta=${total}，实际=${this.questions.length}`);
    }
  }

  getLevels(): readonly LevelInfo[] {
    return this.levels;
  }

  getLevel(nan: number): LevelInfo | undefined {
    return this.levelById.get(nan);
  }

  getQuestion(id: string): Question | undefined {
    return this.questionById.get(id);
  }

  getQuestions(nan: number, difficulty: Difficulty): Question[] {
    return [...(this.byPair.get(`${nan}|${difficulty}`) ?? [])];
  }
}

export function createQuestionBank(raw: unknown): QuestionBank {
  validateRawQuestionBank(raw);
  return new QuestionBankImpl(raw as Record<string, unknown>);
}

/**
 * 运行时加载 data/questions_expanded.json。
 * 该文件由 scripts/build-question-bank.mjs 从人工精编的 data/questions_curated.json 校验后发布：
 * 81 关 × 36 题（每关题池 基础 9 / 困难 12 / 地狱 15），全部为带知识点与回目依据的原著精编题；
 * 对局仍按 config/difficulty_rules.json 从对应题池抽题，运行时题池大于单局题量，不影响原有抽题逻辑。
 * 用动态 import 让 Vite 直接打包根目录下的题库文件，dev 与 build 均无需复制数据；题目内容不进入源码。
 */
export async function loadQuestionBank(): Promise<QuestionBank> {
  const module = await import('../../data/questions_expanded.json');
  return createQuestionBank(module.default as unknown);
}
