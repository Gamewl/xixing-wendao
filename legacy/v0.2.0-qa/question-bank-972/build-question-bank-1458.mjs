#!/usr/bin/env node
/**
 * 由原始题库 + 关卡资料生成可运行题库（不修改 data/questions_full.json）。
 *
 * 背景：
 *  - 需求调整后，每关需要 基础 3 / 困难 5 / 地狱 10 题，且同一局内不得出现重复题目；
 *  - 源题库每关实际只有 3 道基础、4 行困难、5 行地狱；且大部分关卡的困难/地狱是重复行，
 *    去重后每关仅有 1–3 道困难、1–3 道地狱，全部难度合计也仅 5–9 道不重复题；
 *  - 在不编造原著情节、不擅自改写原题的前提下，用 levels 元数据（难号、难名、摘要、人物、标签）
 *    与八十一难顺序/分程，派生补充题补足到目标题量。
 *
 * 生成内容：
 *  - 保留源题库中所有不重复的原题（按内容签名去重，保留首次出现）；
 *  - 基础：使用源题（每关 3 题，本身无重复）；
 *  - 困难：源困难去重题 + 派生题（剧情摘要、关键人物、知识标签、难号→名称、摘要→难名）；
 *  - 地狱：源地獄去重题 + 派生题（相邻难、前后第二/第三难、前后排序、相邻判断、分程、程内位置/题量）；
 *  - 所有派生题都直接来自 JSON levels / map_groups / 难号顺序，analysis 写明依据，tag 以「衍生·」开头。
 *
 * 输出：data/questions_expanded.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (relativePath) => JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));

const source = readJson('data/questions_full.json');
const rules = readJson('config/difficulty_rules.json');
const groups = readJson('config/map_groups.json');

const DIFFICULTIES = ['基础', '困难', '地狱'];
const TARGET = {
  基础: Number(rules['基础'].count),
  困难: Number(rules['困难'].count),
  地狱: Number(rules['地狱'].count),
};
const EXPECTED = { 基础: 3, 困难: 5, 地狱: 10 };
for (const difficulty of DIFFICULTIES) {
  if (TARGET[difficulty] !== EXPECTED[difficulty]) {
    throw new Error(`config/difficulty_rules.json 中「${difficulty}」题量应为 ${EXPECTED[difficulty]}，实际 ${TARGET[difficulty]}`);
  }
}

const levels = [...source.levels].sort((a, b) => a.id - b.id);
const levelById = new Map(levels.map((level) => [level.id, level]));
const groupByNan = new Map();
for (const group of groups) {
  for (let nan = group.from; nan <= group.to; nan += 1) {
    if (groupByNan.has(nan)) throw new Error(`map_groups 中第 ${nan} 难重复归属`);
    groupByNan.set(nan, group);
  }
}
if (groupByNan.size !== 81) throw new Error(`map_groups 应覆盖 81 难，实际 ${groupByNan.size}`);

const namePool = levels.map((level) => level.name);
const summaryPool = levels.map((level) => level.summary);
const tagPool = [...new Set(levels.map((level) => level.tag))];
const charactersPool = [...new Set(levels.map((level) => level.characters))];
const groupLabels = groups.map((group) => `${group.ordinal} · ${group.title}`);
const groupFirstNames = groups.map((group) => levelById.get(group.from).name);
const groupLastNames = groups.map((group) => levelById.get(group.to).name);

function hashSeed(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function makeRng(seedText) {
  let state = hashSeed(seedText) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, rng) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function uniqueNonEmpty(items) {
  return [...new Set(items.map((item) => String(item ?? '').trim()).filter(Boolean))];
}

function pickDistinct(pool, count, excluded = [], rng) {
  const blocked = new Set(excluded.map((item) => String(item)));
  const candidates = uniqueNonEmpty(pool).filter((item) => !blocked.has(item));
  if (candidates.length < count) {
    throw new Error(`候选项不足：需要 ${count}，只有 ${candidates.length}（排除 ${excluded.join(' / ')}）`);
  }
  return shuffle(candidates, rng).slice(0, count);
}

function cleanOptions(options) {
  return Object.entries(options)
    .filter(([, text]) => typeof text === 'string' && text.trim().length > 0)
    .map(([key, text]) => [key, text.trim()]);
}

function contentSignature(question) {
  return JSON.stringify([question.stem.trim(), cleanOptions(question.options), question.answer, question.analysis.trim()]);
}

function splitCharacters(value) {
  return String(value)
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean);
}

function charactersWithoutOverlap(correct, rng) {
  const correctParts = new Set(splitCharacters(correct));
  const disjoint = charactersPool.filter(
    (value) => value !== correct && !splitCharacters(value).some((part) => correctParts.has(part)),
  );
  const pool = disjoint.length >= 3 ? disjoint : charactersPool;
  return pickDistinct(pool, 3, [correct], rng);
}

const KEYS = ['A', 'B', 'C', 'D'];

function makeChoiceQuestion({ id, nan, difficulty, stem, correct, distractors, analysis, tag, rng }) {
  const all = uniqueNonEmpty([correct, ...distractors]);
  if (all.length !== 4) {
    throw new Error(`${id} 选项数量异常：正确项 + 3 个干扰项应为 4 个不同文本，实际 ${all.length}`);
  }
  const shuffled = shuffle(all, rng);
  const options = {};
  shuffled.forEach((text, index) => {
    options[KEYS[index]] = text;
  });
  const answer = KEYS[shuffled.indexOf(String(correct).trim())];
  return {
    id,
    nan,
    difficulty,
    type: '单选',
    stem: stem.trim(),
    options,
    answer,
    analysis: analysis.trim(),
    tag,
    derived: true,
  };
}

// ---------------------------------------------------------------------------
// 1. 源题按「关 + 难度」去重（保留第一次出现的原题）
// ---------------------------------------------------------------------------
const sourceByPair = new Map();
const sourceUniqueByPair = new Map();
const sourceStats = { original: source.questions.length, kept: 0, droppedDuplicateRows: 0 };

for (const question of source.questions) {
  const pairKey = `${question.nan}|${question.difficulty}`;
  if (!sourceByPair.has(pairKey)) sourceByPair.set(pairKey, []);
  sourceByPair.get(pairKey).push(question);
}

for (let nan = 1; nan <= 81; nan += 1) {
  for (const difficulty of DIFFICULTIES) {
    const pairKey = `${nan}|${difficulty}`;
    const seen = new Set();
    const unique = [];
    for (const question of sourceByPair.get(pairKey) ?? []) {
      const signature = contentSignature(question);
      if (seen.has(signature)) continue;
      seen.add(signature);
      unique.push({ ...question });
    }
    sourceUniqueByPair.set(pairKey, unique);
    sourceStats.kept += unique.length;
    sourceStats.droppedDuplicateRows += (sourceByPair.get(pairKey)?.length ?? 0) - unique.length;
  }
}

// ---------------------------------------------------------------------------
// 2. 派生题模板
// ---------------------------------------------------------------------------

function hardCandidates(level, sourceHard, rng) {
  const { id, name, summary, characters, tag } = level;
  const sourceStems = sourceHard.map((question) => question.stem);
  const hasCharactersQuestion = sourceStems.some((stem) => /人物|对手|角色/.test(stem));
  const hasSummaryQuestion = sourceStems.some((stem) => /摘要|剧情/.test(stem));
  const hasTagQuestion = sourceStems.some((stem) => /标签/.test(stem));
  const candidates = [];

  if (!hasSummaryQuestion) {
    candidates.push({
      key: 'summary',
      stem: `「${name}」的剧情摘要与下列哪一项相符？`,
      correct: summary,
      distractors: pickDistinct(summaryPool, 3, [summary], rng),
      analysis: `依据关卡资料：「${name}」的剧情摘要为“${summary}”。`,
      tag: '衍生·剧情',
    });
  }
  if (!hasCharactersQuestion) {
    candidates.push({
      key: 'characters',
      stem: `根据关卡资料，「${name}」的关键人物是？`,
      correct: characters,
      distractors: charactersWithoutOverlap(characters, rng),
      analysis: `依据关卡资料：「${name}」的关键人物为“${characters}”。`,
      tag: '衍生·人物',
    });
  }
  if (!hasTagQuestion) {
    candidates.push({
      key: 'tag',
      stem: `「${name}」在本题库中的知识标签是？`,
      correct: tag,
      distractors: pickDistinct(tagPool, 3, [tag], rng),
      analysis: `依据关卡资料：「${name}」的知识标签为“${tag}”。`,
      tag: '衍生·标签',
    });
  }
  candidates.push(
    {
      key: 'idToName',
      stem: `八十一难中，第 ${id} 难的名称是？`,
      correct: name,
      distractors: pickDistinct(namePool, 3, [name], rng),
      analysis: `依据关卡资料：第 ${id} 难为「${name}」。`,
      tag: '衍生·难号',
    },
    {
      key: 'summaryToName',
      stem: `剧情“${summary}”对应八十一难中的哪一难？`,
      correct: name,
      distractors: pickDistinct(namePool, 3, [name], rng),
      analysis: `依据关卡资料：剧情“${summary}”对应第 ${id} 难「${name}」。`,
      tag: '衍生·剧情',
    },
  );
  return candidates;
}

function hellCandidates(level, group, rng) {
  const { id, name } = level;
  const groupLabel = `${group.ordinal} · ${group.title}`;
  const groupSize = group.to - group.from + 1;
  const groupRank = id - group.from + 1;
  const candidates = [];
  const add = (key, candidate) => {
    if (candidate) candidates.push({ key, ...candidate });
  };
  const neighborNames = (offset) => {
    const target = levelById.get(id + offset);
    return target ? target.name : null;
  };
  const nameDistractors = (correct, exclude = []) => pickDistinct(namePool, 3, [correct, name, ...exclude], rng);
  const otherGroupNames = (groupFilter) =>
    levels.filter((item) => item.id !== id && groupFilter(groupByNan.get(item.id))).map((item) => item.name);

  // 紧邻
  if (id < 81) {
    const next = neighborNames(1);
    add('next1', {
      stem: `在八十一难顺序中，紧接在「${name}」之后的一难是？`,
      correct: next,
      distractors: nameDistractors(next),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，紧接其后的是第 ${id + 1} 难「${next}」。`,
      tag: '衍生·顺序',
    });
  }
  if (id > 1) {
    const prev = neighborNames(-1);
    add('prev1', {
      stem: `在八十一难顺序中，紧接在「${name}」之前的一难是？`,
      correct: prev,
      distractors: nameDistractors(prev),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，紧接其前的是第 ${id - 1} 难「${prev}」。`,
      tag: '衍生·顺序',
    });
  }

  // 分程：所属程
  add('groupOrdinal', {
    stem: `「${name}」属于八十一难中的哪一程？`,
    correct: groupLabel,
    distractors: pickDistinct(groupLabels, 3, [groupLabel], rng),
    analysis: `依据八十一难分程：「${name}」属于“${groupLabel}”。`,
    tag: '衍生·分程',
  });

  // 前后第二位 / 第三位
  if (id <= 79) {
    const target = neighborNames(2);
    add('next2', {
      stem: `在八十一难顺序中，排在「${name}」之后第二位（中间隔一难）的是哪一难？`,
      correct: target,
      distractors: nameDistractors(target),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，之后第二位是第 ${id + 2} 难「${target}」。`,
      tag: '衍生·顺序',
    });
  }
  if (id >= 3) {
    const target = neighborNames(-2);
    add('prev2', {
      stem: `在八十一难顺序中，排在「${name}」之前第二位（中间隔一难）的是哪一难？`,
      correct: target,
      distractors: nameDistractors(target),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，之前第二位是第 ${id - 2} 难「${target}」。`,
      tag: '衍生·顺序',
    });
  }

  // 同程
  const groupMembers = levels.filter((item) => groupByNan.get(item.id) === group && item.id !== id);
  const companions = groupMembers.sort((a, b) => Math.abs(a.id - id) - Math.abs(b.id - id));
  add('sameGroup', {
    stem: `以下哪一难与「${name}」属于同一程？`,
    correct: companions[0].name,
    distractors: pickDistinct(otherGroupNames((itemGroup) => itemGroup !== group), 3, [companions[0].name], rng),
    analysis: `依据八十一难分程：「${name}」与「${companions[0].name}」同属“${groupLabel}”。`,
    tag: '衍生·分程',
  });

  // 本程起首 / 收尾
  if (id !== group.from) {
    const first = levelById.get(group.from).name;
    add('groupFirst', {
      stem: `「${name}」所在那一程的起首一难是？`,
      correct: first,
      distractors: pickDistinct(groupFirstNames, 3, [first], rng),
      analysis: `依据八十一难分程：“${groupLabel}”以第 ${group.from} 难「${first}」起首。`,
      tag: '衍生·分程',
    });
  }
  if (id !== group.to) {
    const last = levelById.get(group.to).name;
    add('groupLast', {
      stem: `「${name}」所在那一程的收尾一难是？`,
      correct: last,
      distractors: pickDistinct(groupLastNames, 3, [last], rng),
      analysis: `依据八十一难分程：“${groupLabel}”以第 ${group.to} 难「${last}」收尾。`,
      tag: '衍生·分程',
    });
  }

  // 排序类：某难之前 / 之后
  if (id >= 4 && id < 81) {
    const correct = neighborNames(1);
    const earlier = levels.filter((item) => item.id < id).map((item) => item.name);
    add('broadAfter', {
      stem: `以下哪一难排在「${name}」之后？`,
      correct,
      distractors: pickDistinct(earlier, 3, [correct], rng),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，${correct}为第 ${id + 1} 难，排在其后。`,
      tag: '衍生·顺序',
    });
  }
  if (id > 1 && id <= 78) {
    const correct = neighborNames(-1);
    const later = levels.filter((item) => item.id > id).map((item) => item.name);
    add('broadBefore', {
      stem: `以下哪一难排在「${name}」之前？`,
      correct,
      distractors: pickDistinct(later, 3, [correct], rng),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，${correct}为第 ${id - 1} 难，排在其前。`,
      tag: '衍生·顺序',
    });
  }

  // 相邻判断
  {
    const correct = id < 81 ? neighborNames(1) : neighborNames(-1);
    const excluded = [correct, name];
    if (id > 1) excluded.push(neighborNames(-1));
    if (id < 81) excluded.push(neighborNames(1));
    add('adjacent', {
      stem: `以下哪一难与「${name}」相邻（紧前或紧后）？`,
      correct,
      distractors: pickDistinct(namePool, 3, excluded, rng),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，与其相邻的难包括「${correct}」。`,
      tag: '衍生·顺序',
    });
  }

  // 程内位置与程内题量
  {
    const numeric = Array.from({ length: groupSize }, (_, index) => String(index + 1));
    add('groupRank', {
      stem: `「${name}」在本程中排第几难？`,
      correct: String(groupRank),
      distractors: pickDistinct(numeric, 3, [String(groupRank)], rng),
      analysis: `依据八十一难分程：「${name}」是“${groupLabel}”的第 ${groupRank} 难。`,
      tag: '衍生·分程',
    });
  }
  {
    const counts = ['8', '9', '10', '11', '12', '13'].filter((value) => value !== String(groupSize));
    add('groupSize', {
      stem: `「${name}」所在的那一程共有几难？`,
      correct: String(groupSize),
      distractors: pickDistinct(counts, 3, [String(groupSize)], rng),
      analysis: `依据八十一难分程：“${groupLabel}”共包含第 ${group.from}–${group.to} 难，共 ${groupSize} 难。`,
      tag: '衍生·分程',
    });
  }

  if (id <= 78) {
    const target = neighborNames(3);
    add('next3', {
      stem: `在八十一难顺序中，排在「${name}」之后第三位的是哪一难？`,
      correct: target,
      distractors: nameDistractors(target),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，之后第三位是第 ${id + 3} 难「${target}」。`,
      tag: '衍生·顺序',
    });
  }
  if (id >= 4) {
    const target = neighborNames(-3);
    add('prev3', {
      stem: `在八十一难顺序中，排在「${name}」之前第三位的是哪一难？`,
      correct: target,
      distractors: nameDistractors(target),
      analysis: `依据八十一难顺序：「${name}」为第 ${id} 难，之前第三位是第 ${id - 3} 难「${target}」。`,
      tag: '衍生·顺序',
    });
  }

  return candidates;
}

const HELL_PRIORITY = [
  'next1',
  'prev1',
  'groupOrdinal',
  'next2',
  'prev2',
  'sameGroup',
  'groupFirst',
  'groupLast',
  'broadAfter',
  'broadBefore',
  'adjacent',
  'groupRank',
  'groupSize',
  'next3',
  'prev3',
];

// ---------------------------------------------------------------------------
// 3. 生成每关题池
// ---------------------------------------------------------------------------
const expandedQuestions = [];
const stats = {
  base: 0,
  hardSource: 0,
  hardGenerated: 0,
  hellSource: 0,
  hellGenerated: 0,
  perDifficulty: { 基础: 0, 困难: 0, 地狱: 0 },
};
const generatedIds = new Set();

for (let nan = 1; nan <= 81; nan += 1) {
  const level = levelById.get(nan);
  const group = groupByNan.get(nan);
  if (!level || !group) throw new Error(`第 ${nan} 难资料缺失`);
  const usedStems = new Set();
  const levelQuestions = [];

  const addSource = (difficulty) => {
    const sourceQuestions = sourceUniqueByPair.get(`${nan}|${difficulty}`) ?? [];
    if (sourceQuestions.length > TARGET[difficulty]) {
      throw new Error(`第 ${nan} 难「${difficulty}」源题去重后 ${sourceQuestions.length} 题，超过目标 ${TARGET[difficulty]}`);
    }
    for (const question of sourceQuestions) {
      if (usedStems.has(question.stem.trim())) {
        throw new Error(`第 ${nan} 难源题题干在本关内重复：「${question.stem}」`);
      }
      usedStems.add(question.stem.trim());
      levelQuestions.push({ ...question });
      stats.perDifficulty[difficulty] += 1;
    }
    return sourceQuestions.length;
  };

  // 基础：需求 3 题，源题去重后恰好 3 题；若不足/过多都说明源题库异常。
  const baseCount = addSource('基础');
  if (baseCount !== TARGET['基础']) {
    throw new Error(`第 ${nan} 难基础源题去重后为 ${baseCount} 题，要求恰好 ${TARGET['基础']} 题`);
  }
  stats.base += baseCount;

  // 困难：实现 5 题
  const hardSource = addSource('困难');
  stats.hardSource += hardSource;
  const needHard = TARGET['困难'] - hardSource;
  if (needHard > 0) {
    const rng = makeRng(`H|${nan}`);
    const candidates = hardCandidates(level, sourceUniqueByPair.get(`${nan}|困难`) ?? [], rng);
    let added = 0;
    for (const candidate of candidates) {
      if (added >= needHard) break;
      if (usedStems.has(candidate.stem.trim())) continue;
      const id = `H${String(nan).padStart(3, '0')}-${added + 1}`;
      const question = makeChoiceQuestion({
        id,
        nan,
        difficulty: '困难',
        stem: candidate.stem,
        correct: candidate.correct,
        distractors: candidate.distractors,
        analysis: candidate.analysis,
        tag: candidate.tag,
        rng: makeRng(`${id}|opts`),
      });
      usedStems.add(question.stem.trim());
      levelQuestions.push(question);
      generatedIds.add(id);
      added += 1;
      stats.hardGenerated += 1;
      stats.perDifficulty['困难'] += 1;
    }
    if (added < needHard) {
      throw new Error(`第 ${nan} 难困难题补足失败：需要 ${needHard} 道衍生题，仅生成 ${added} 道`);
    }
  }

  // 地狱：实现 10 题
  const hellSource = addSource('地狱');
  stats.hellSource += hellSource;
  const needHell = TARGET['地狱'] - hellSource;
  if (needHell > 0) {
    const rng = makeRng(`G|${nan}`);
    const candidateMap = new Map(hellCandidates(level, group, rng).map((candidate) => [candidate.key, candidate]));
    let added = 0;
    for (const key of HELL_PRIORITY) {
      if (added >= needHell) break;
      const candidate = candidateMap.get(key);
      if (!candidate) continue;
      if (usedStems.has(candidate.stem.trim())) continue;
      const id = `G${String(nan).padStart(3, '0')}-${added + 1}`;
      const question = makeChoiceQuestion({
        id,
        nan,
        difficulty: '地狱',
        stem: candidate.stem,
        correct: candidate.correct,
        distractors: candidate.distractors,
        analysis: candidate.analysis,
        tag: candidate.tag,
        rng: makeRng(`${id}|opts`),
      });
      usedStems.add(question.stem.trim());
      levelQuestions.push(question);
      generatedIds.add(id);
      added += 1;
      stats.hellGenerated += 1;
      stats.perDifficulty['地狱'] += 1;
    }
    if (added < needHell) {
      throw new Error(`第 ${nan} 难地狱题补足失败：需要 ${needHell} 道衍生题，仅生成 ${added} 道`);
    }
  }

  expandedQuestions.push(...levelQuestions);
}

// ---------------------------------------------------------------------------
// 4. 校验并写出
// ---------------------------------------------------------------------------
const allIds = new Set(expandedQuestions.map((question) => question.id));
if (allIds.size !== expandedQuestions.length) throw new Error('生成后出现重复题目 ID');

for (let nan = 1; nan <= 81; nan += 1) {
  const levelQuestions = expandedQuestions.filter((question) => question.nan === nan);
  const levelStems = levelQuestions.map((question) => question.stem.trim());
  if (new Set(levelStems).size !== levelStems.length) throw new Error(`第 ${nan} 难存在跨难度重复题干`);
  for (const difficulty of DIFFICULTIES) {
    const pair = levelQuestions.filter((question) => question.difficulty === difficulty);
    if (pair.length !== TARGET[difficulty]) {
      throw new Error(`第 ${nan} 难「${difficulty}」题量应为 ${TARGET[difficulty]}，实际 ${pair.length}`);
    }
    const stems = pair.map((question) => question.stem.trim());
    if (new Set(stems).size !== stems.length) throw new Error(`第 ${nan} 难「${difficulty}」存在重复题干`);
    const signatures = pair.map((question) => contentSignature(question));
    if (new Set(signatures).size !== signatures.length) throw new Error(`第 ${nan} 难「${difficulty}」存在内容重复题`);
    for (const question of pair) {
      const options = cleanOptions(question.options);
      if (options.length < 2) throw new Error(`${question.id} 有效选项不足`);
      const answerText = question.options[question.answer];
      if (typeof answerText !== 'string' || !answerText.trim()) throw new Error(`${question.id} 答案无效`);
      if (new Set(cleanOptions(question.options).filter(([, text]) => text)).size !== cleanOptions(question.options).filter(([, text]) => text).length && question.derived) {
        throw new Error(`${question.id} 衍生题选项文本重复`);
      }
    }
  }
}

const sourceKept = stats.base + stats.hardSource + stats.hellSource;
const generated = stats.hardGenerated + stats.hellGenerated;
if (sourceKept !== sourceStats.kept) {
  throw new Error(`源题保留数量不一致：统计 ${sourceKept}，去重结果 ${sourceStats.kept}`);
}
if (generated !== stats.hardGenerated + stats.hellGenerated || generatedIds.size !== generated) {
  throw new Error('衍生题数量统计异常');
}

const expanded = {
  project: source.project,
  version: `${source.version}+mvp2-expanded`,
  levels: source.levels,
  questions: expandedQuestions,
  meta: {
    total_levels: 81,
    total_questions: expandedQuestions.length,
    difficulty_rule: { ...TARGET },
    source: {
      file: 'data/questions_full.json',
      original_questions: sourceStats.original,
      unique_source_questions_kept: sourceStats.kept,
      dropped_duplicate_source_rows: sourceStats.droppedDuplicateRows,
      generated_questions: generated,
      generator: 'scripts/build-question-bank.mjs',
    },
    composition: {
      基础: { source: stats.base, generated: 0 },
      困难: { source: stats.hardSource, generated: stats.hardGenerated },
      地狱: { source: stats.hellSource, generated: stats.hellGenerated },
    },
  },
};

const outputPath = path.join(ROOT, 'data', 'questions_expanded.json');
fs.writeFileSync(outputPath, `${JSON.stringify(expanded, null, 2)}\n`, 'utf8');

console.log('[build-question-bank] 已生成 data/questions_expanded.json');
console.log(
  `  总题量：${expandedQuestions.length}（基础 ${stats.perDifficulty['基础']} / 困难 ${stats.perDifficulty['困难']} / 地狱 ${stats.perDifficulty['地狱']}）`,
);
console.log(
  `  源题：原始 ${sourceStats.original} 行 → 去重保留 ${sourceStats.kept} 道（丢弃重复行 ${sourceStats.droppedDuplicateRows}）；衍生题 ${generated} 道`,
);
console.log(
  `  困难：源题 ${stats.hardSource} + 衍生 ${stats.hardGenerated}；地狱：源题 ${stats.hellSource} + 衍生 ${stats.hellGenerated}`,
);
console.log(`  每关：${TARGET['基础']} / ${TARGET['困难']} / ${TARGET['地狱']} 题，全部同关同难度题干与内容唯一；跨难度题干亦唯一`);
