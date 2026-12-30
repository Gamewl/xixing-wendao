#!/usr/bin/env node
/**
 * 将人工精编源题库 data/questions_curated.json 校验并发布为运行时题库
 * data/questions_expanded.json。
 *
 * 口径（v0.3 题库第三版）：
 *  - 81 关 × 36 题 = 2916 题；每关题池：基础 9 / 困难 12 / 地狱 15；
 *  - 每题均来自《西游记》原著知识点，带具体知识点与回目依据，不再自动派生模板题；
 *  - 对局抽题规则不变：运行时仍按 config/difficulty_rules.json 从本关本难度题池抽题；
 *  - 本脚本只做确定性校验与发布，不修改源题库、不读取网络、不写随机内容。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'data', 'questions_curated.json');
const OUTPUT = path.join(ROOT, 'data', 'questions_expanded.json');
const DIFFICULTIES = ['基础', '困难', '地狱'];
const POOL = { 基础: 9, 困难: 12, 地狱: 15 };
const RULES = { 基础: 3, 困难: 5, 地狱: 10 };
const TOTAL_LEVELS = 81;
const EXPECTED_TOTAL = 2916;
const CATEGORIES = new Set(['人物', '情节', '主题', '艺术', '文化', '语言', '阅读', '应用']);

function fail(message) {
  throw new Error(`[题库] ${message}`);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function cleanOptions(options) {
  return Object.entries(options)
    .filter(([, text]) => isNonEmptyString(text))
    .map(([key, text]) => [key, text.trim()]);
}

const BANNED_STEMS = [
  [/第[一二三四五六七八九十百零〇0-9]+难/, '不得出现难号'],
  [/(上一难|下一难|前一难|后一难|上一关|下一关|前关|后关|本关|本难|这一难|这一关|哪一关|哪一难|第几关|第几难)/, '不得出现关卡元信息'],
  [/(紧接|相邻|属于哪一程|哪一程|难簿|难号|题量|本题库|知识标签|精确位置)/, '不得出现题库结构信息'],
  [/八十一难/, '不直接考八十一难编号/顺序'],
  [/下列说法|以下说法/, '不得使用空泛模板题干'],
  [/(以上|以下).{0,4}(都对|都不对|均正确|均错误|都正确|都错误)/, '不得使用以上都对/都不对'],
];
const GENERIC_TAGS = new Set(['人物', '情节', '主题', '艺术', '文化', '语言', '阅读', '应用', '常识', '原著依据', '难号', '难簿', '阶段']);

const raw = JSON.parse(fs.readFileSync(SOURCE, 'utf8'));
assert(isRecord(raw), '源题库根节点必须是对象');
assert(raw.project === '西行问道', 'project 必须为“西行问道”');
assert(isNonEmptyString(raw.version), '缺少 version');
assert(Array.isArray(raw.levels), 'levels 必须是数组');
assert(Array.isArray(raw.questions), 'questions 必须是数组');
assert(isRecord(raw.meta), 'meta 必须是对象');

const { meta } = raw;
assert(meta.total_levels === TOTAL_LEVELS, `meta.total_levels 应为 ${TOTAL_LEVELS}`);
assert(meta.total_questions === raw.questions.length, 'meta.total_questions 与实际题数不一致');
for (const difficulty of DIFFICULTIES) {
  assert(meta.difficulty_rule?.[difficulty] === RULES[difficulty], `meta.difficulty_rule.${difficulty} 应为 ${RULES[difficulty]}`);
  assert(meta.pool_size?.[difficulty] === POOL[difficulty], `meta.pool_size.${difficulty} 应为 ${POOL[difficulty]}`);
}

// levels: 1..81 连续、无重复。
const levelIds = new Set();
for (const [index, level] of raw.levels.entries()) {
  const where = `levels[${index}]`;
  assert(isRecord(level), `${where} 必须是对象`);
  assert(Number.isInteger(level.id) && level.id >= 1 && level.id <= TOTAL_LEVELS, `${where}.id 非法`);
  assert(!levelIds.has(level.id), `levels 出现重复 id：${level.id}`);
  levelIds.add(level.id);
  assert(isNonEmptyString(level.name), `第 ${level.id} 关缺少 name`);
  assert(isNonEmptyString(level.summary), `第 ${level.id} 关缺少 summary`);
  assert(isNonEmptyString(level.characters), `第 ${level.id} 关缺少 characters`);
  assert(isNonEmptyString(level.tag), `第 ${level.id} 关缺少 tag`);
  assert(Array.isArray(level.chapters) && level.chapters.length > 0, `第 ${level.id} 关缺少 chapters`);
  for (const chapter of level.chapters) {
    assert(Number.isInteger(chapter) && chapter >= 1 && chapter <= 100, `第 ${level.id} 关原著回目非法：${chapter}`);
  }
}
assert(raw.levels.length === TOTAL_LEVELS, `levels 数量应为 ${TOTAL_LEVELS}`);
for (let id = 1; id <= TOTAL_LEVELS; id += 1) assert(levelIds.has(id), `levels 缺少第 ${id} 关`);

const ids = new Set();
const globalStems = new Map();
const pairCounts = new Map();
const pairStems = new Map();
const pairSignatures = new Map();
const tagCounts = new Map();
const typeCounts = new Map();
let judgmentCount = 0;

for (const [index, q] of raw.questions.entries()) {
  const where = `questions[${index}]`;
  assert(isRecord(q), `${where} 必须是对象`);
  for (const field of ['id', 'nan', 'difficulty', 'type', 'stem', 'options', 'answer', 'analysis', 'tag']) {
    assert(field in q, `${where} 缺少 ${field}`);
  }
  assert(isNonEmptyString(q.id) && /^Q\d{4}$/.test(q.id), `${where}.id 必须形如 Q0001`);
  assert(!ids.has(q.id), `questions 出现重复 id：${q.id}`);
  ids.add(q.id);
  const id = q.id;
  assert(Number.isInteger(q.nan) && q.nan >= 1 && q.nan <= TOTAL_LEVELS, `${id} 的 nan 非法`);
  assert(DIFFICULTIES.includes(q.difficulty), `${id} 的 difficulty 非法：${q.difficulty}`);
  assert(['单选', '判断'].includes(q.type), `${id} 的 type 非法：${q.type}`);
  assert(isNonEmptyString(q.stem), `${id} 缺少题干`);
  assert(q.stem.trim().length >= 8 && q.stem.trim().length <= 120, `${id} 题干长度异常（应为 8–120 字）`);
  for (const [pattern, reason] of BANNED_STEMS) {
    assert(!pattern.test(q.stem), `${id} ${reason}：${q.stem}`);
  }
  assert(isRecord(q.options), `${id} 的 options 必须是对象`);
  assert(isNonEmptyString(q.answer), `${id} 缺少答案`);
  const answer = q.answer.trim();
  assert(isNonEmptyString(q.analysis), `${id} 缺少解析`);
  assert(isNonEmptyString(q.tag), `${id} 缺少知识点 tag`);

  let optionTexts;
  if (q.type === '判断') {
    judgmentCount += 1;
    assert(q.options.A === '正确' && q.options.B === '错误', `${id} 判断题选项必须为 A 正确 / B 错误`);
    for (const key of ['C', 'D']) assert(q.options[key] === null || q.options[key] === undefined, `${id} 判断题 C/D 必须为空`);
    assert(answer === 'A' || answer === 'B', `${id} 判断题答案只能为 A/B`);
    optionTexts = ['正确', '错误'];
  } else {
    assert(['A', 'B', 'C', 'D'].every((key) => isNonEmptyString(q.options[key])), `${id} 单选题必须有 A–D 四个非空选项`);
    optionTexts = ['A', 'B', 'C', 'D'].map((key) => q.options[key].trim());
    assert(new Set(optionTexts).size === 4, `${id} 四个选项必须互不相同`);
    assert(/^[A-D]$/.test(answer), `${id} 单选题答案必须为 A–D`);
    for (const text of optionTexts) {
      assert(!/(以上都对|以上都不对|以上均对|以上均错|以上皆对|以上皆错)/.test(text), `${id} 选项不得使用“以上都对/都不对”`);
    }
  }
  assert(Object.prototype.hasOwnProperty.call(q.options, answer) && isNonEmptyString(q.options[answer]), `${id} 答案 ${answer} 未指向有效选项`);
  const correctText = q.options[answer].trim();
  assert(optionTexts.includes(correctText), `${id} 正确答案文本无效`);

  assert(/第[一二三四五六七八九十百零〇0-9]+回/.test(q.analysis), `${id} 解析缺少回目依据（如“第14回：”）`);
  assert(q.analysis.trim().length >= 35 && q.analysis.trim().length <= 240, `${id} 解析长度异常（应为 35–240 字）`);

  const tag = q.tag.trim();
  const dot = tag.indexOf('·');
  assert(dot > 0, `${id} 知识点格式应为“类别·具体知识点”：${tag}`);
  const category = tag.slice(0, dot);
  const detail = tag.slice(dot + 1).trim();
  assert(CATEGORIES.has(category), `${id} 知识点类别非法：${category}`);
  assert(detail.length > 0 && !GENERIC_TAGS.has(detail), `${id} 知识点过于笼统：${tag}`);
  assert(tag.length <= 24, `${id} 知识点 tag 过长：${tag}`);

  const pairKey = `${q.nan}|${q.difficulty}`;
  pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
  const pairStemSet = pairStems.get(pairKey) ?? new Set();
  assert(!pairStemSet.has(q.stem.trim()), `第 ${q.nan} 关「${q.difficulty}」出现重复题干：${q.stem}`);
  pairStemSet.add(q.stem.trim());
  pairStems.set(pairKey, pairStemSet);
  const normalizedGlobalStem = q.stem.replace(/\s+/g, '').trim();
  assert(!globalStems.has(normalizedGlobalStem), `全库出现重复题干（${globalStems.get(normalizedGlobalStem)} 与 ${id}）：${q.stem}`);
  globalStems.set(normalizedGlobalStem, id);
  const signature = JSON.stringify([q.stem.trim(), cleanOptions(q.options), q.analysis.trim()]);
  const pairSignatureSet = pairSignatures.get(pairKey) ?? new Set();
  assert(!pairSignatureSet.has(signature), `第 ${q.nan} 关「${q.difficulty}」出现内容重复题：${q.stem}`);
  pairSignatureSet.add(signature);
  pairSignatures.set(pairKey, pairSignatureSet);
  const tagKey = `${q.nan}|${tag}`;
  tagCounts.set(tagKey, (tagCounts.get(tagKey) ?? 0) + 1);
  assert(tagCounts.get(tagKey) === 1, `第 ${q.nan} 关知识点 tag 重复：${tag}`);
  typeCounts.set(q.type, (typeCounts.get(q.type) ?? 0) + 1);
}

assert(raw.questions.length === EXPECTED_TOTAL, `总题量应为 ${EXPECTED_TOTAL}，实际 ${raw.questions.length}`);
for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
  for (const difficulty of DIFFICULTIES) {
    const key = `${nan}|${difficulty}`;
    const actual = pairCounts.get(key) ?? 0;
    assert(actual === POOL[difficulty], `第 ${nan} 关「${difficulty}」题池应为 ${POOL[difficulty]} 题，实际 ${actual} 题`);
  }
}
assert(judgmentCount > 0, '题库应至少包含判断题');

const expanded = {
  project: raw.project,
  version: raw.version,
  levels: raw.levels,
  questions: raw.questions,
  meta: {
    total_levels: TOTAL_LEVELS,
    total_questions: raw.questions.length,
    difficulty_rule: { ...RULES },
    pool_size: { ...POOL },
    source: {
      file: 'data/questions_curated.json',
      original_questions: raw.questions.length,
      unique_source_questions_kept: raw.questions.length,
      dropped_duplicate_source_rows: 0,
      generated_questions: 0,
      generator: 'scripts/build-question-bank.mjs',
      content_base: '《西游记》百回本原著（公版文本）；回目与文本核对',
      editorial: '全部题目为原著知识点精编题，无“衍生·”模板题；题目不考关卡编号、上下难或题库结构。',
    },
    composition: {
      基础: { curated: POOL.基础 * TOTAL_LEVELS, generated: 0 },
      困难: { curated: POOL.困难 * TOTAL_LEVELS, generated: 0 },
      地狱: { curated: POOL.地狱 * TOTAL_LEVELS, generated: 0 },
    },
  },
};

fs.writeFileSync(OUTPUT, `${JSON.stringify(expanded, null, 2)}\n`, 'utf8');

console.log('[build-question-bank] 已生成 data/questions_expanded.json');
console.log(
  `  总题量：${raw.questions.length}（基础 ${POOL.基础 * TOTAL_LEVELS} / 困难 ${POOL.困难 * TOTAL_LEVELS} / 地狱 ${POOL.地狱 * TOTAL_LEVELS}）`,
);
console.log('  题池：每关 基础 9 / 困难 12 / 地狱 15；对局抽题规则仍由 config 配置决定');
console.log(`  题型：${[...typeCounts.entries()].map(([type, count]) => `${type} ${count}`).join(' / ')}；判断 ${judgmentCount} 题`);
console.log('  内容：全部为原著知识点精编题；重复题干 0，重复 ID 0，重复知识点 0，衍生题 0');
console.log('  源题库：data/questions_full.json（972 行旧版）只读保留；当前源为 data/questions_curated.json');
