/**
 * 西行榜（全服榜）查询与排序。
 *
 * 总榜：即时由服务器存档重算（不另存积分表）——
 *   仅 ranking_visible=1 且有效通关组合数 > 0 的账号；
 *   按 honor DESC、totalStars DESC、clearedCombos DESC 排序；
 *   三项完全相同者并列同一名次（如 1,2,2,4），并列内部按昵称/用户 id 稳定排序。
 *   行字段：{rank, nickname, title, honor, totalStars, clearedCombos, litLevels, playerLevel, isSelf}。
 *
 * 单关榜：仅 ranking_visible=1 且 level_records 中有该 (nan, difficulty) 的用户；
 *   按 stars DESC、achieved_at ASC 排序；stars 与 achieved_at 都相同则并列；
 *   行字段：{rank, nickname, stars, achievedAt(ISO), isSelf}。
 *
 * 榜单不返回 username / id（isSelf 只标记当前会话用户）；me 仅在已登录、当前用户可见且符合资格时返回。
 */
import { validationError } from './errors.mjs';
import { toIso } from './db.mjs';
import { DIFFICULTIES, getRankingSummary } from './progress.mjs';

const NAN_QUERY_PATTERN = /^(?:[1-9]|[1-7]\d|8[01])$/;
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;
const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 50;

function compareText(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function parsePagination(params, fields) {
  let page = 1;
  const pageRaw = params.get('page');
  if (pageRaw !== null) {
    if (!POSITIVE_INT_PATTERN.test(pageRaw) || !Number.isSafeInteger(Number(pageRaw))) {
      fields.page = 'page 必须是正整数';
    } else {
      page = Number(pageRaw);
    }
  }
  let pageSize = DEFAULT_PAGE_SIZE;
  const pageSizeRaw = params.get('pageSize');
  if (pageSizeRaw !== null) {
    const parsed = Number(pageSizeRaw);
    if (!POSITIVE_INT_PATTERN.test(pageSizeRaw) || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_PAGE_SIZE) {
      fields.pageSize = `pageSize 必须是 1–${MAX_PAGE_SIZE} 的正整数`;
    } else {
      pageSize = parsed;
    }
  }
  return { page, pageSize };
}

/** 解析总榜查询参数；非法抛 422 VALIDATION_ERROR（fields 指出具体参数）。 */
export function parseOverallQuery(params) {
  const fields = {};
  const { page, pageSize } = parsePagination(params, fields);
  if (Object.keys(fields).length > 0) throw validationError(fields, '查询参数不合法');
  return { page, pageSize };
}

/** 解析单关榜查询参数（nan、difficulty 必填；格式错误 422）。 */
export function parseLevelQuery(params) {
  const fields = {};
  const nanRaw = params.get('nan');
  let nan = null;
  if (nanRaw === null || !NAN_QUERY_PATTERN.test(nanRaw)) {
    fields.nan = 'nan 必须是 1–81 的整数';
  } else {
    nan = Number(nanRaw);
  }
  const difficulty = params.get('difficulty');
  if (difficulty === null || !DIFFICULTIES.includes(difficulty)) {
    fields.difficulty = 'difficulty 必须是 基础、困难 或 地狱';
  }
  const { page, pageSize } = parsePagination(params, fields);
  if (Object.keys(fields).length > 0) throw validationError(fields, '查询参数不合法');
  return { nan, difficulty, page, pageSize };
}

function totalPagesFor(total, pageSize) {
  return total === 0 ? 0 : Math.ceil(total / pageSize);
}

/**
 * 计算总榜（全量排序后按页切片，同时得到本人行）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ page: number, pageSize: number, currentUserId?: string | null }} options
 */
export function computeOverallRanking(db, { page, pageSize, currentUserId = null }) {
  const candidates = db
    .prepare(
      `SELECT u.id AS user_id, u.nickname AS nickname, s.save_json AS save_json
         FROM users u
         JOIN saves s ON s.user_id = u.id
        WHERE u.ranking_visible = 1`,
    )
    .all();

  const entries = [];
  for (const row of candidates) {
    let summary;
    try {
      summary = getRankingSummary(JSON.parse(row.save_json));
    } catch {
      // 损坏的存档行不参与榜单（不泄露内容）；不影响其他玩家。
      continue;
    }
    if (summary.clearedCombos <= 0) continue;
    entries.push({
      userId: row.user_id,
      nickname: row.nickname,
      title: summary.title,
      honor: summary.honor,
      totalStars: summary.totalStars,
      clearedCombos: summary.clearedCombos,
      litLevels: summary.litLevels,
      playerLevel: summary.playerLevel,
    });
  }

  entries.sort(
    (a, b) =>
      b.honor - a.honor ||
      b.totalStars - a.totalStars ||
      b.clearedCombos - a.clearedCombos ||
      compareText(a.nickname, b.nickname) ||
      compareText(a.userId, b.userId),
  );

  // 三项指标完全相同并列同一名次；名次 = 该成绩第一次出现的位置 + 1（1,2,2,4）。
  let rank = 0;
  let previous = null;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (
      !previous ||
      entry.honor !== previous.honor ||
      entry.totalStars !== previous.totalStars ||
      entry.clearedCombos !== previous.clearedCombos
    ) {
      rank = index + 1;
    }
    entry.rank = rank;
    previous = entry;
  }

  const toRow = (entry, isSelf) => ({
    rank: entry.rank,
    nickname: entry.nickname,
    title: entry.title,
    honor: entry.honor,
    totalStars: entry.totalStars,
    clearedCombos: entry.clearedCombos,
    litLevels: entry.litLevels,
    playerLevel: entry.playerLevel,
    isSelf,
  });

  const total = entries.length;
  const totalPages = totalPagesFor(total, pageSize);
  const rows = page > totalPages ? [] : entries.slice((page - 1) * pageSize, page * pageSize).map((entry) => toRow(entry, currentUserId !== null && entry.userId === currentUserId));
  const selfEntry = currentUserId === null ? null : entries.find((entry) => entry.userId === currentUserId);
  const me = selfEntry ? toRow(selfEntry, true) : null;

  return { rows, me, total, totalPages };
}

/**
 * 计算单关榜（读取 level_records；achieved_at 为服务器记录时间）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ nan: number, difficulty: string, page: number, pageSize: number, currentUserId?: string | null }} options
 */
export function computeLevelRanking(db, { nan, difficulty, page, pageSize, currentUserId = null }) {
  const entries = db
    .prepare(
      `SELECT lr.user_id AS user_id, u.nickname AS nickname, lr.stars AS stars, lr.achieved_at AS achieved_at
         FROM level_records lr
         JOIN users u ON u.id = lr.user_id
        WHERE lr.nan = ? AND lr.difficulty = ? AND u.ranking_visible = 1`,
    )
    .all(nan, difficulty);

  entries.sort(
    (a, b) =>
      b.stars - a.stars ||
      a.achieved_at - b.achieved_at ||
      compareText(a.nickname, b.nickname) ||
      compareText(a.user_id, b.user_id),
  );

  // 星数与达成时间严格相同才并列；名次按首次出现位置（1,2,2,4）。
  let rank = 0;
  let previous = null;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!previous || entry.stars !== previous.stars || entry.achieved_at !== previous.achieved_at) {
      rank = index + 1;
    }
    entry.rank = rank;
    previous = entry;
  }

  const toRow = (entry, isSelf) => ({
    rank: entry.rank,
    nickname: entry.nickname,
    stars: entry.stars,
    achievedAt: toIso(entry.achieved_at),
    isSelf,
  });

  const total = entries.length;
  const totalPages = totalPagesFor(total, pageSize);
  const rows = page > totalPages ? [] : entries.slice((page - 1) * pageSize, page * pageSize).map((entry) => toRow(entry, currentUserId !== null && entry.user_id === currentUserId));
  const selfEntry = currentUserId === null ? null : entries.find((entry) => entry.user_id === currentUserId);
  const me = selfEntry ? toRow(selfEntry, true) : null;

  return { rows, me, total, totalPages };
}

export { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE };
