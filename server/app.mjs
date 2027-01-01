/**
 * 《西行问道》账号 / 云存档 / 本服全服榜 HTTP 服务核心（Node 24 内置模块，无第三方依赖）。
 *
 * - server/index.mjs：正式入口（静态 dist + API；不暴露测试台）；
 * - scripts/serve-device.mjs：真机测试服务（复用本核心，挂 /test、/qr*.png、旧版 /health 字段）；
 * - 测试：createApp({ dbPath: 临时库, staticDir: null, port: 0, host: '127.0.0.1' }) 后 app.listen()。
 *
 * 安全约定：
 *  - 所有 /api 非 GET/HEAD 请求必须带 `X-Requested-With: xixing-wendao`；有请求体时 Content-Type 必须为 application/json；
 *  - 请求体上限 64 KiB（超出 413）；不设置任何 CORS 放行头；
 *  - 会话令牌只在 Cookie 返回，DB 只存 SHA-256；密码只存 scrypt 哈希；日志不打印密码、Cookie、完整存档；
 *  - 错误统一 `{ error: { code, message, fields? } }`，错误响应不含 password_hash / 令牌 / 其他账号用户名。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {
  ROOT,
  DIST_DIR,
  DEFAULT_DB_PATH,
  DEFAULT_HOST,
  DEFAULT_PORT,
  COOKIE_SECURE_ENV,
} from './paths.mjs';
import { ApiError, validationError } from './errors.mjs';
import {
  openDatabase,
  withTransaction,
  toIso,
  isUniqueConstraintError,
  isBusyError,
  resolveDbPath,
  USER_SCHEMA_VERSION,
  findUserByUsernameCi,
  readSaveRow,
} from './db.mjs';
import {
  SAVE_KEY,
  SAVE_SCHEMA_VERSION,
  createEmptySaveV4,
  parseSaveV4,
  mergeSavesV4,
  computeDerived,
  getEffectiveCombos,
} from './progress.mjs';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  validateUsername,
  validateNickname,
  validatePassword,
  normalizeUsername,
  usernameLookupKey,
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
  generateSessionToken,
  hashSessionToken,
  getCookie,
  serializeSessionCookie,
  serializeClearSessionCookie,
} from './auth.mjs';
import { SlidingWindowLimiter, DEFAULT_RATE_LIMITS } from './rateLimit.mjs';
import { parseOverallQuery, parseLevelQuery, computeOverallRanking, computeLevelRanking } from './rankings.mjs';

const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
export const APP_VERSION = PACKAGE_JSON.version ?? '0.0.0';

export const MAX_BODY_BYTES = 64 * 1024;

/** 可选环境变量：JSON 形式的限流覆盖（默认值不变），便于本地联调/E2E 放宽内存限流。 */
export const RATE_LIMITS_ENV = 'XIXING_RATE_LIMITS';

const RATE_LIMIT_KEYS = ['register', 'login', 'loginFailures'];

/** 解析 XIXING_RATE_LIMITS（例如 {"register":{"max":1000},"login":{"max":1000}}）；非法内容忽略。 */
function parseRateLimitOverrides(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isPlainObject(parsed)) return {};
  const result = {};
  for (const key of RATE_LIMIT_KEYS) {
    const value = parsed[key];
    if (!isPlainObject(value)) continue;
    const entry = {};
    if (Number.isFinite(value.max) && value.max > 0) entry.max = Math.floor(value.max);
    if (Number.isFinite(value.windowMs) && value.windowMs > 0) entry.windowMs = Math.floor(value.windowMs);
    if (Object.keys(entry).length > 0) result[key] = entry;
  }
  return result;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};
const COMPRESSIBLE_EXTS = ['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map'];

const STATIC_MISSING_HINT = '前端资源尚未就绪：请先执行 npm run build 后刷新；账号 API 仍可使用（/health、/api/*）。';

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clientIp(req) {
  const address = req.socket?.remoteAddress ?? 'unknown';
  return address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
}

function parseContentType(header) {
  if (typeof header !== 'string') return '';
  return header.split(';')[0].trim().toLowerCase();
}

function requestHasBody(req) {
  const lengthHeader = req.headers['content-length'];
  if (lengthHeader !== undefined) {
    const length = Number(lengthHeader);
    if (Number.isFinite(length) && length > 0) return true;
  }
  return Boolean(req.headers['transfer-encoding']);
}

/** 读取原始请求体；超过上限立即 413（不把超大请求读进内存）。 */
function readRawBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const declaredHeader = req.headers['content-length'];
    const declared = declaredHeader === undefined ? null : Number(declaredHeader);
    if (declared !== null && Number.isFinite(declared) && declared > limitBytes) {
      reject(new ApiError(413, 'PAYLOAD_TOO_LARGE', `请求体过大（上限 ${Math.floor(limitBytes / 1024)} KiB）`));
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    const finishError = (error) => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      reject(error);
    };
    const onData = (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limitBytes) {
        finishError(new ApiError(413, 'PAYLOAD_TOO_LARGE', `请求体过大（上限 ${Math.floor(limitBytes / 1024)} KiB）`));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    };
    const onError = () => finishError(new ApiError(400, 'INVALID_REQUEST', '请求体读取失败'));
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', () => finishError(new ApiError(400, 'INVALID_REQUEST', '请求体读取中断')));
  });
}

function parseJson(rawBody) {
  if (!rawBody || rawBody.length === 0) return undefined;
  let text = rawBody.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'INVALID_JSON', '请求体不是合法的 JSON');
  }
}

function requireJsonObject(rawBody) {
  const value = parseJson(rawBody);
  if (value === undefined) throw new ApiError(422, 'VALIDATION_ERROR', '请求体不能为空');
  if (!isPlainObject(value)) throw new ApiError(422, 'VALIDATION_ERROR', '请求体必须是 JSON 对象');
  return value;
}

function rateLimited(message, retryAfterSec) {
  return new ApiError(429, 'RATE_LIMITED', message, { headers: { 'Retry-After': String(Math.max(1, retryAfterSec)) } });
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * 创建账号服务（不自动 listen；调用方使用 await app.listen()）。
 *
 * @param {object} [options]
 * @param {string} [options.dbPath] SQLite 路径（默认 server-data/xixing.sqlite；测试传临时库）
 * @param {string | null} [options.staticDir] 静态资源目录；null 表示仅 API（默认 null，正式入口传 dist）
 * @param {{ html?: string | Buffer, qrGame?: Buffer, qrPortal?: Buffer } | null} [options.portal] 真机测试台挂载项
 * @param {object} [options.healthExtras] 合并进 /health 的附加字段（真机服务保留旧字段用）
 * @param {'production' | 'device-test' | string} [options.mode='production']
 * @param {string} [options.host='0.0.0.0'] 监听地址
 * @param {number} [options.port=8080] 监听端口（0 表示随机端口，测试用）
 * @param {boolean} [options.cookieSecure] 会话 Cookie 是否加 Secure；默认读环境变量 XIXING_COOKIE_SECURE=1
 * @param {number} [options.sessionTtlMs] 会话有效期（默认 30 天）
 * @param {{ register?: {max?: number, windowMs?: number}, login?: {max?: number, windowMs?: number}, loginFailures?: {max?: number, windowMs?: number} }} [options.rateLimits]
 *   限流覆盖（默认值见 rateLimit.mjs）；也可用环境变量 XIXING_RATE_LIMITS 传 JSON，如 {"register":{"max":1000}}
 * @param {() => number} [options.now] 可注入时钟（测试用；默认 Date.now）
 * @param {{ error?: Function, warn?: Function, info?: Function, log?: Function } | null} [options.logger] 日志器；传 null 静默
 * @param {(entry: {method: string, pathname: string, status: number, remote: string, durationMs: number}) => void} [options.logRequest]
 * @param {number} [options.maxBodyBytes=65536]
 * @param {number} [options.cleanupIntervalMs=600000] 过期会话/限流内存定期清理间隔（0 关闭）
 * @param {string} [options.version] /health 的 version 覆盖（默认 package.json version）
 */
export function createApp(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const logger = options.logger === undefined ? console : options.logger;
  const log = (level, ...args) => {
    try {
      logger?.[level]?.(...args);
    } catch {
      // 日志失败不影响请求处理。
    }
  };
  const logRequest = typeof options.logRequest === 'function' ? options.logRequest : null;

  const staticDir = options.staticDir ? path.resolve(options.staticDir) : null;
  const portal = options.portal
    ? {
        html: options.portal.html === undefined ? null : Buffer.isBuffer(options.portal.html) ? options.portal.html : Buffer.from(String(options.portal.html), 'utf8'),
        qrGame: options.portal.qrGame ?? null,
        qrPortal: options.portal.qrPortal ?? null,
      }
    : null;
  const healthExtras = isPlainObject(options.healthExtras) ? options.healthExtras : {};
  const mode = options.mode ?? 'production';
  const appVersion = options.version ?? APP_VERSION;
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = Number.isInteger(options.port) ? options.port : DEFAULT_PORT;
  const cookieSecure = options.cookieSecure ?? process.env[COOKIE_SECURE_ENV] === '1';
  const sessionTtlMs = Number.isFinite(options.sessionTtlMs) && options.sessionTtlMs > 0 ? options.sessionTtlMs : SESSION_TTL_MS;
  const cookieMaxAgeSec = Math.max(1, Math.floor(sessionTtlMs / 1000));
  const maxBodyBytes = Number.isFinite(options.maxBodyBytes) && options.maxBodyBytes > 0 ? options.maxBodyBytes : MAX_BODY_BYTES;
  const cleanupIntervalMs = Number.isFinite(options.cleanupIntervalMs) ? options.cleanupIntervalMs : 10 * 60 * 1000;
  const resolvedDbPath = resolveDbPath(options.dbPath ?? DEFAULT_DB_PATH);

  // 限流优先级：内置默认值 < 环境变量 XIXING_RATE_LIMITS < createApp 的 rateLimits 注入。
  const envRateLimits = parseRateLimitOverrides(process.env[RATE_LIMITS_ENV]);
  const rateLimits = {
    register: { ...DEFAULT_RATE_LIMITS.register, ...(envRateLimits.register ?? {}), ...(options.rateLimits?.register ?? {}) },
    login: { ...DEFAULT_RATE_LIMITS.login, ...(envRateLimits.login ?? {}), ...(options.rateLimits?.login ?? {}) },
    loginFailures: { ...DEFAULT_RATE_LIMITS.loginFailures, ...(envRateLimits.loginFailures ?? {}), ...(options.rateLimits?.loginFailures ?? {}) },
  };
  const registerLimiter = new SlidingWindowLimiter({ ...rateLimits.register, now });
  const loginLimiter = new SlidingWindowLimiter({ ...rateLimits.login, now });
  const loginFailureLimiter = new SlidingWindowLimiter({ ...rateLimits.loginFailures, now });

  const db = openDatabase(resolvedDbPath);

  let actualPort = requestedPort;
  let listening = false;
  let closePromise = null;

  // 定期清理过期会话与限流内存；unref 避免阻止进程退出。
  const cleanupTimer = cleanupIntervalMs > 0
    ? setInterval(() => {
        try {
          db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
        } catch (error) {
          log('error', '[accounts] 清理过期会话失败：', error?.message ?? error);
        }
        registerLimiter.sweep();
        loginLimiter.sweep();
        loginFailureLimiter.sweep();
      }, cleanupIntervalMs)
    : null;
  cleanupTimer?.unref?.();

  // -------------------------------------------------------------------------
  // 响应辅助
  // -------------------------------------------------------------------------

  function buildSessionCookie(token) {
    return serializeSessionCookie(token, { secure: cookieSecure, maxAgeSec: cookieMaxAgeSec });
  }

  function buildClearCookie() {
    return serializeClearSessionCookie({ secure: cookieSecure });
  }

  function sendBuffer(req, res, status, headers, body, { compressible = false } = {}) {
    const outgoing = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...headers };
    let payload = body;
    const acceptEncoding = String(req.headers['accept-encoding'] ?? '');
    if (compressible && body && body.length > 0 && acceptEncoding.includes('gzip')) {
      payload = zlib.gzipSync(body);
      outgoing['Content-Encoding'] = 'gzip';
      outgoing.Vary = 'Accept-Encoding';
    }
    outgoing['Content-Length'] = payload.length;
    res.writeHead(status, outgoing);
    if (req.method === 'HEAD') res.end();
    else res.end(payload);
  }

  function sendJson(req, res, status, payload, extraHeaders = {}) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
      'Content-Length': body.length,
    };
    res.writeHead(status, headers);
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  }

  function sendNoContent(req, res, extraHeaders = {}) {
    res.writeHead(204, {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extraHeaders,
    });
    res.end();
  }

  function sendText(req, res, status, text, extraHeaders = {}) {
    sendBuffer(
      req,
      res,
      status,
      { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders },
      Buffer.from(text, 'utf8'),
    );
  }

  function sendError(req, res, error, extraHeaders = {}) {
    const payload = { error: { code: error.code, message: error.message } };
    if (error.fields && Object.keys(error.fields).length > 0) payload.error.fields = error.fields;
    sendJson(req, res, error.status, payload, { ...(error.headers ?? {}), ...extraHeaders });
  }

  // -------------------------------------------------------------------------
  // 用户 / 会话辅助
  // -------------------------------------------------------------------------

  function toPublicUser(row) {
    return {
      id: row.id,
      username: row.username,
      nickname: row.nickname,
      rankingVisible: row.ranking_visible === 1,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    };
  }

  /** 读取用户存档（不存在时返回空 v4、revision 0）；旧 v3 存储读入时迁移为 v4（旧 9 件 + 默认 loadout）；派生字段按当前规则重算。 */
  function readStoredSave(userId) {
    const row = readSaveRow(db, userId);
    if (!row) return { save: createEmptySaveV4(), revision: 0 };
    let parsed;
    try {
      parsed = JSON.parse(row.save_json);
    } catch (error) {
      log('error', '[accounts] 读取存档失败，按空档返回：', error?.message ?? error);
      parsed = null;
    }
    let save;
    try {
      save = parsed ? computeDerived(parsed) : createEmptySaveV4();
    } catch {
      save = createEmptySaveV4();
    }
    return { save, revision: Number.isInteger(row.revision) ? row.revision : 0 };
  }

  /**
   * 从 Cookie 解析会话：令牌只在 Cookie 中；DB 用 SHA-256 查找并校验过期。
   * 过期会话在请求时删除（另有定期清理）；无/无效/过期返回 null。
   */
  function getSession(req, nowMs) {
    const token = getCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    if (!token || token.length > 256) return null;
    const tokenHash = hashSessionToken(token);
    const row = db
      .prepare(
        `SELECT s.token_hash AS session_token_hash, s.expires_at AS session_expires_at, u.*
           FROM sessions s
           JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ?`,
      )
      .get(tokenHash);
    if (!row) return null;
    if (Number(row.session_expires_at) <= nowMs) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return { token, tokenHash, row };
  }

  function requireSession(req, nowMs) {
    const session = getSession(req, nowMs);
    if (!session) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录');
    return session;
  }

  /** 同一用户名的连续失败计数键：用 SHA-256 避免在内存中保留原始用户名。 */
  function loginFailureKey(normalizedUsername) {
    return crypto.createHash('sha256').update(usernameLookupKey(normalizedUsername), 'utf8').digest('hex');
  }

  /**
   * 每次 PUT 合并后，同事务把有效通关组合同步进 level_records：
   *  - 仅当前已解锁前缀内的通关组合；
   *  - 无记录 → 插入 stars + achieved_at=服务器当前时间；
   *  - 新星数严格更高 → 更新 stars 与 achieved_at=服务器当前时间；
   *  - 同星/低星 → 不改（达成时间不重置，旧设备迟到不会降星）。
   */
  function syncLevelRecords(userId, save, nowMs) {
    const combos = getEffectiveCombos(save);
    const selectRecord = db.prepare('SELECT stars FROM level_records WHERE user_id = ? AND nan = ? AND difficulty = ?');
    const insertRecord = db.prepare(
      'INSERT INTO level_records (user_id, nan, difficulty, stars, achieved_at) VALUES (?, ?, ?, ?, ?)',
    );
    const updateRecord = db.prepare(
      'UPDATE level_records SET stars = ?, achieved_at = ? WHERE user_id = ? AND nan = ? AND difficulty = ?',
    );
    for (const combo of combos) {
      const existing = selectRecord.get(userId, combo.nan, combo.difficulty);
      if (!existing) {
        insertRecord.run(userId, combo.nan, combo.difficulty, combo.stars, nowMs);
      } else if (combo.stars > existing.stars) {
        updateRecord.run(combo.stars, nowMs, userId, combo.nan, combo.difficulty);
      }
    }
  }

  // -------------------------------------------------------------------------
  // API 处理函数
  // -------------------------------------------------------------------------

  async function handleRegister({ req, res, rawBody, nowMs }) {
    const ip = clientIp(req);
    const ipCheck = registerLimiter.check(ip);
    if (ipCheck.limited) throw rateLimited('注册请求过于频繁，请稍后再试', ipCheck.retryAfterSec);
    registerLimiter.consume(ip);

    const body = requireJsonObject(rawBody);
    const fields = {};
    const usernameResult = validateUsername(body.username);
    if (!usernameResult.ok) fields.username = usernameResult.message;
    const nicknameResult = validateNickname(body.nickname);
    if (!nicknameResult.ok) fields.nickname = nicknameResult.message;
    const passwordResult = validatePassword(body.password);
    if (!passwordResult.ok) fields.password = passwordResult.message;
    if (Object.keys(fields).length > 0) throw validationError(fields);

    const existing = findUserByUsernameCi(db, usernameResult.usernameCi);
    if (existing) throw new ApiError(409, 'USERNAME_TAKEN', '该用户名已被使用，请换一个');

    const passwordHash = hashPassword(body.password);
    const userId = crypto.randomUUID();
    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    const emptySave = createEmptySaveV4();
    const createdAtIso = toIso(nowMs);
    const user = {
      id: userId,
      username: usernameResult.username,
      nickname: nicknameResult.nickname,
      rankingVisible: true,
      createdAt: createdAtIso,
      updatedAt: createdAtIso,
    };

    try {
      withTransaction(db, () => {
        db.prepare(
          'INSERT INTO users (id, username, username_ci, nickname, password_hash, ranking_visible, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
        ).run(userId, usernameResult.username, usernameResult.usernameCi, nicknameResult.nickname, passwordHash, nowMs, nowMs);
        db.prepare('INSERT INTO saves (user_id, save_json, revision, updated_at) VALUES (?, ?, 0, ?)').run(
          userId,
          JSON.stringify(emptySave),
          nowMs,
        );
        db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
          tokenHash,
          userId,
          nowMs,
          nowMs + sessionTtlMs,
        );
      });
    } catch (error) {
      // 多进程并发注册同名时由 UNIQUE(username_ci) 兜底，仍返回 409。
      if (isUniqueConstraintError(error)) throw new ApiError(409, 'USERNAME_TAKEN', '该用户名已被使用，请换一个');
      throw error;
    }

    sendJson(req, res, 201, { user, save: emptySave, revision: 0, syncedAt: createdAtIso }, { 'Set-Cookie': buildSessionCookie(token) });
  }

  async function handleLogin({ req, res, rawBody, nowMs }) {
    const ip = clientIp(req);
    const ipCheck = loginLimiter.check(ip);
    if (ipCheck.limited) throw rateLimited('登录尝试过于频繁，请稍后再试', ipCheck.retryAfterSec);
    loginLimiter.consume(ip);

    const body = requireJsonObject(rawBody);
    const fields = {};
    if (typeof body.username !== 'string' || body.username.length === 0) fields.username = '请输入用户名';
    if (typeof body.password !== 'string' || body.password.length === 0) fields.password = '请输入密码';
    if (Object.keys(fields).length > 0) throw validationError(fields);

    // 登录只做 NFKC（大小写不敏感由 username_ci 处理），不校验注册格式，避免泄露账号是否存在。
    const normalizedUsername = normalizeUsername(body.username);
    const failureKey = loginFailureKey(normalizedUsername);
    const failCheck = loginFailureLimiter.check(failureKey);
    if (failCheck.limited) throw rateLimited('该用户名登录失败次数过多，请稍后再试', failCheck.retryAfterSec);

    const userRow = findUserByUsernameCi(db, usernameLookupKey(normalizedUsername));
    let verified = false;
    if (userRow) {
      verified = verifyPassword(body.password, userRow.password_hash);
    } else {
      // 用户不存在也执行一次等价开销的 scrypt，防计时枚举；结果恒为 false。
      verifyDummyPassword(body.password);
    }
    if (!userRow || !verified) {
      loginFailureLimiter.consume(failureKey);
      throw new ApiError(401, 'INVALID_CREDENTIALS', '用户名或密码错误');
    }

    loginFailureLimiter.reset(failureKey);

    // 成功登录顺手清理过期会话，再签发新会话（30 天）。
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowMs);
    const token = generateSessionToken();
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      hashSessionToken(token),
      userRow.id,
      nowMs,
      nowMs + sessionTtlMs,
    );
    const stored = readStoredSave(userRow.id);
    sendJson(
      req,
      res,
      200,
      { user: toPublicUser(userRow), save: stored.save, revision: stored.revision, syncedAt: toIso(nowMs) },
      { 'Set-Cookie': buildSessionCookie(token) },
    );
  }

  async function handleSession({ req, res, nowMs }) {
    const session = requireSession(req, nowMs);
    const stored = readStoredSave(session.row.id);
    sendJson(req, res, 200, {
      user: toPublicUser(session.row),
      save: stored.save,
      revision: stored.revision,
      syncedAt: toIso(nowMs),
    });
  }

  async function handleLogout({ req, res }) {
    const token = getCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    if (token && token.length <= 256) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(token));
    }
    // 即使无会话/未知令牌也返回 204，并清除 Cookie。
    sendNoContent(req, res, { 'Set-Cookie': buildClearCookie() });
  }

  async function handlePatchMe({ req, res, rawBody, nowMs }) {
    const session = requireSession(req, nowMs);
    const body = requireJsonObject(rawBody);
    const hasNickname = hasOwn(body, 'nickname');
    const hasRankingVisible = hasOwn(body, 'rankingVisible');
    if (!hasNickname && !hasRankingVisible) {
      throw validationError(undefined, '至少提供 nickname 或 rankingVisible 之一');
    }
    const fields = {};
    let nickname = session.row.nickname;
    if (hasNickname) {
      const result = validateNickname(body.nickname);
      if (!result.ok) fields.nickname = result.message;
      else nickname = result.nickname;
    }
    let rankingVisible = session.row.ranking_visible === 1;
    if (hasRankingVisible) {
      if (typeof body.rankingVisible !== 'boolean') fields.rankingVisible = 'rankingVisible 必须是布尔值';
      else rankingVisible = body.rankingVisible;
    }
    if (Object.keys(fields).length > 0) throw validationError(fields);

    if (nickname !== session.row.nickname || rankingVisible !== (session.row.ranking_visible === 1)) {
      db.prepare('UPDATE users SET nickname = ?, ranking_visible = ?, updated_at = ? WHERE id = ?').run(
        nickname,
        rankingVisible ? 1 : 0,
        nowMs,
        session.row.id,
      );
    }
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(session.row.id) ?? {
      ...session.row,
      nickname,
      ranking_visible: rankingVisible ? 1 : 0,
    };
    sendJson(req, res, 200, { user: toPublicUser(updated) });
  }

  async function handleChangePassword({ req, res, rawBody, nowMs }) {
    const session = requireSession(req, nowMs);
    const body = requireJsonObject(rawBody);
    const fields = {};
    if (typeof body.currentPassword !== 'string' || body.currentPassword.length === 0) {
      fields.currentPassword = '请输入当前密码';
    }
    const newPasswordResult = validatePassword(body.newPassword);
    if (!newPasswordResult.ok) fields.newPassword = newPasswordResult.message;
    if (Object.keys(fields).length > 0) throw validationError(fields);
    if (!verifyPassword(body.currentPassword, session.row.password_hash)) {
      throw new ApiError(403, 'INVALID_PASSWORD', '当前密码不正确');
    }

    const newPasswordHash = hashPassword(body.newPassword);
    const newToken = generateSessionToken();
    withTransaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        newPasswordHash,
        nowMs,
        session.row.id,
      );
      // 注销该用户全部会话（含当前会话的旧令牌），随后写入轮换后的新会话。
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(session.row.id);
      db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
        hashSessionToken(newToken),
        session.row.id,
        nowMs,
        nowMs + sessionTtlMs,
      );
    });
    sendNoContent(req, res, { 'Set-Cookie': buildSessionCookie(newToken) });
  }

  async function handleDeleteAccount({ req, res, rawBody, nowMs }) {
    const session = requireSession(req, nowMs);
    const body = requireJsonObject(rawBody);
    if (typeof body.password !== 'string' || body.password.length === 0) {
      throw validationError({ password: '请输入密码' });
    }
    if (!verifyPassword(body.password, session.row.password_hash)) {
      throw new ApiError(403, 'INVALID_PASSWORD', '密码不正确，无法注销账号');
    }
    withTransaction(db, () => {
      const userId = session.row.id;
      // 显式清理 + 删除用户；表结构同时有 ON DELETE CASCADE 兜底。
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM level_records WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM saves WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    });
    sendNoContent(req, res, { 'Set-Cookie': buildClearCookie() });
  }

  async function handlePutSave({ req, res, rawBody, nowMs }) {
    const session = requireSession(req, nowMs);
    const body = requireJsonObject(rawBody);
    if (!hasOwn(body, 'save')) throw validationError({ save: '缺少 save 字段' });
    // 接受 v4 新客户端与 v3 旧客户端；treasuresProvided=false 表示旧客户端/缺 treasures，合并时保留云端宝物。
    const parsed = parseSaveV4(body.save);
    if (!parsed.ok) throw validationError({ save: parsed.error }, parsed.error);

    const userId = session.row.id;
    const result = withTransaction(db, () => {
      const row = readSaveRow(db, userId);
      let currentSave;
      let revision;
      let storedJson = null;
      if (row) {
        revision = Number.isInteger(row.revision) ? row.revision : 0;
        storedJson = row.save_json;
        try {
          currentSave = computeDerived(JSON.parse(row.save_json));
        } catch {
          currentSave = createEmptySaveV4();
        }
      } else {
        revision = 0;
        currentSave = createEmptySaveV4();
      }

      const { save: merged, changed } = mergeSavesV4(currentSave, parsed.save, {
        incomingHasTreasures: parsed.treasuresProvided,
      });
      let finalSave;
      let finalRevision = revision;
      if (changed) {
        // 只有规范存档实际改变才 +1；updatedAt 与 revision 使用服务器时间/值。
        finalRevision = revision + 1;
        finalSave = { ...merged, updatedAt: toIso(nowMs) };
      } else {
        finalSave = merged; // 与 current 规范内容一致，保留原 updatedAt
      }
      const finalJson = JSON.stringify(finalSave);

      if (!row) {
        db.prepare('INSERT INTO saves (user_id, save_json, revision, updated_at) VALUES (?, ?, ?, ?)').run(
          userId,
          finalJson,
          finalRevision,
          nowMs,
        );
      } else if (changed) {
        db.prepare('UPDATE saves SET save_json = ?, revision = ?, updated_at = ? WHERE user_id = ?').run(
          finalJson,
          finalRevision,
          nowMs,
          userId,
        );
      } else if (finalJson !== storedJson) {
        // 存档本身未变，只是存储文本规范化/派生字段随配置更新：不改 revision 与 updated_at。
        db.prepare('UPDATE saves SET save_json = ? WHERE user_id = ?').run(finalJson, userId);
      }

      // 同事务更新单关记录（只对当前有效前缀内组合；星数严格更高才改时间）。
      syncLevelRecords(userId, finalSave, nowMs);
      return { save: finalSave, revision: finalRevision };
    });

    sendJson(req, res, 200, { save: result.save, revision: result.revision, syncedAt: toIso(nowMs) });
  }

  async function handleOverallRanking({ req, res, url, nowMs }) {
    const { page, pageSize } = parseOverallQuery(url.searchParams);
    const session = getSession(req, nowMs);
    const currentUserId = session ? session.row.id : null;
    const { rows, me, total, totalPages } = computeOverallRanking(db, { page, pageSize, currentUserId });
    sendJson(req, res, 200, {
      scope: 'overall',
      page,
      pageSize,
      total,
      totalPages,
      rows,
      me,
      generatedAt: toIso(nowMs),
    });
  }

  async function handleLevelRanking({ req, res, url, nowMs }) {
    const query = parseLevelQuery(url.searchParams);
    const session = getSession(req, nowMs);
    const currentUserId = session ? session.row.id : null;
    const { rows, me, total, totalPages } = computeLevelRanking(db, { ...query, currentUserId });
    sendJson(req, res, 200, {
      scope: 'level',
      nan: query.nan,
      difficulty: query.difficulty,
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
      rows,
      me,
      generatedAt: toIso(nowMs),
    });
  }

  const API_ROUTES = {
    '/api/auth/register': { POST: handleRegister },
    '/api/auth/login': { POST: handleLogin },
    '/api/auth/session': { GET: handleSession },
    '/api/auth/logout': { POST: handleLogout },
    '/api/me': { PATCH: handlePatchMe },
    '/api/me/password': { POST: handleChangePassword },
    '/api/me/delete': { POST: handleDeleteAccount },
    '/api/save': { PUT: handlePutSave },
    '/api/rankings/overall': { GET: handleOverallRanking },
    '/api/rankings/level': { GET: handleLevelRanking },
  };

  async function handleApi(req, res, url, pathname) {
    const method = req.method ?? 'GET';
    const route = API_ROUTES[pathname];
    if (!route) {
      sendError(req, res, new ApiError(404, 'NOT_FOUND', '接口不存在'));
      return;
    }
    const effectiveMethod = method === 'HEAD' && route.GET ? 'GET' : method;
    const handler = route[effectiveMethod];
    if (typeof handler !== 'function') {
      const allowed = Object.keys(route)
        .flatMap((candidate) => (candidate === 'GET' ? ['GET', 'HEAD'] : [candidate]))
        .join(', ');
      sendError(
        req,
        res,
        new ApiError(405, 'METHOD_NOT_ALLOWED', '请求方法不被允许', { headers: { Allow: allowed } }),
      );
      return;
    }

    try {
      let rawBody = Buffer.alloc(0);
      if (effectiveMethod !== 'GET') {
        // 非 GET/HEAD 请求必须带自定义头（配合 SameSite Cookie 防 CSRF）；不设 CORS 放行头。
        if (req.headers['x-requested-with'] !== 'xixing-wendao') {
          throw new ApiError(403, 'INVALID_REQUEST_HEADER', '缺少或非法的 X-Requested-With 请求头');
        }
        if (requestHasBody(req) && parseContentType(req.headers['content-type']) !== 'application/json') {
          throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求体必须使用 application/json');
        }
        rawBody = await readRawBody(req, maxBodyBytes);
      }
      const nowMs = now();
      await handler({ req, res, url, rawBody, nowMs });
    } catch (error) {
      if (res.headersSent || res.writableEnded) {
        log('error', `[accounts] 响应已发送后发生异常 ${method} ${pathname}：`, error?.message ?? error);
        try {
          res.end();
        } catch {
          // 忽略。
        }
        return;
      }
      if (error instanceof ApiError) {
        const headers = { ...(error.headers ?? {}) };
        if (error.status === 413) {
          // 不再读取超大请求体：标记关闭连接并丢弃剩余数据。
          headers.Connection = 'close';
        }
        // 丢弃尚未读取的请求体，保证 keep-alive 连接可复用（已读完时是空操作）。
        try {
          req.resume();
        } catch {
          // 忽略。
        }
        sendError(req, res, error, headers);
        return;
      }
      if (isBusyError(error)) {
        sendError(req, res, new ApiError(503, 'SERVICE_UNAVAILABLE', '服务繁忙，请稍后再试', { headers: { 'Retry-After': '1' } }));
        return;
      }
      log('error', `[accounts] 处理 ${method} ${pathname} 失败：`, error?.stack ?? error);
      sendError(req, res, new ApiError(500, 'INTERNAL_ERROR', '服务器内部错误，请稍后再试'));
    }
  }

  // -------------------------------------------------------------------------
  // 非 API：健康检查、真机测试台/二维码、静态资源
  // -------------------------------------------------------------------------

  function handleHealth(req, res) {
    const payload = {
      ok: true,
      app: 'xixing-wendao',
      mode,
      version: appVersion,
      saveKey: SAVE_KEY,
      saveSchemaVersion: SAVE_SCHEMA_VERSION,
      accounts: true,
      userSchemaVersion: USER_SCHEMA_VERSION,
      port: actualPort,
      ...healthExtras,
      node: process.version,
    };
    sendBuffer(
      req,
      res,
      200,
      { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
      Buffer.from(JSON.stringify(payload, null, 2), 'utf8'),
      { compressible: true },
    );
  }

  async function serveStatic(req, res, pathname) {
    if (!staticDir) {
      sendText(req, res, 404, STATIC_MISSING_HINT);
      return;
    }
    const relative = pathname === '/' ? '/index.html' : pathname;
    const filePath = path.resolve(staticDir, `.${relative}`);
    if (filePath !== staticDir && !filePath.startsWith(staticDir + path.sep)) {
      sendText(req, res, 403, 'Forbidden');
      return;
    }
    let stat = null;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile()) {
      let hasIndex = true;
      try {
        await fs.promises.access(path.join(staticDir, 'index.html'));
      } catch {
        hasIndex = false;
      }
      sendText(req, res, 404, hasIndex ? 'Not Found' : STATIC_MISSING_HINT);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const body = await fs.promises.readFile(filePath);
    sendBuffer(
      req,
      res,
      200,
      { 'Content-Type': MIME[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-store' },
      body,
      { compressible: COMPRESSIBLE_EXTS.includes(ext) },
    );
  }

  async function handleRequest(req, res) {
    const method = req.method ?? 'GET';
    let logName = '/';
    const startedAt = Date.now();
    if (logRequest) {
      res.once('finish', () => {
        try {
          logRequest({ method, pathname: logName, status: res.statusCode, remote: clientIp(req), durationMs: Date.now() - startedAt });
        } catch {
          // 日志异常不影响响应。
        }
      });
    }
    try {
      let url;
      let pathname;
      try {
        url = new URL(req.url ?? '/', 'http://localhost');
        pathname = decodeURIComponent(url.pathname);
      } catch {
        sendText(req, res, 400, 'Bad Request');
        return;
      }
      logName = pathname === '/index.html' || pathname === '/' ? '/' : pathname === '/test/' ? '/test' : pathname;

      // API 优先；/api 与 /api/* 均由 JSON 路由处理。
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        await handleApi(req, res, url, pathname);
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        sendText(req, res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
        return;
      }

      if (pathname === '/health') {
        handleHealth(req, res);
        return;
      }

      if (portal) {
        if ((pathname === '/test' || pathname === '/test/') && portal.html) {
          sendBuffer(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, portal.html, {
            compressible: true,
          });
          return;
        }
        if (pathname === '/qr.png' && portal.qrGame) {
          sendBuffer(req, res, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }, portal.qrGame);
          return;
        }
        if (pathname === '/qr-portal.png' && portal.qrPortal) {
          sendBuffer(req, res, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }, portal.qrPortal);
          return;
        }
      }

      await serveStatic(req, res, pathname);
    } catch (error) {
      log('error', `[accounts] 请求处理异常 ${method} ${logName}：`, error?.stack ?? error);
      if (!res.headersSent && !res.writableEnded) {
        try {
          sendText(req, res, 500, 'Internal Server Error');
        } catch {
          // 忽略。
        }
      } else {
        try {
          res.end();
        } catch {
          // 忽略。
        }
      }
    }
  }

  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  async function listen() {
    if (listening) throw new Error('服务已经启动，不能重复 listen。');
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(requestedPort, host);
    });
    listening = true;
    const address = server.address();
    if (address && typeof address === 'object') actualPort = address.port;
    return { port: actualPort, host, baseUrl: `http://127.0.0.1:${actualPort}` };
  }

  /** 关闭 HTTP 服务与数据库（可重复调用）；清理定时器与限流内存。 */
  async function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      if (cleanupTimer) clearInterval(cleanupTimer);
      await new Promise((resolve) => {
        let settled = false;
        let forceTimer = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (forceTimer) clearTimeout(forceTimer);
          resolve();
        };
        forceTimer = setTimeout(() => {
          try {
            server.closeAllConnections?.();
          } catch {
            // 忽略。
          }
          finish();
        }, 2000);
        try {
          server.close(() => finish());
          server.closeIdleConnections?.();
        } catch {
          finish();
        }
      });
      try {
        db.close();
      } catch (error) {
        log('error', '[accounts] 关闭数据库失败：', error?.message ?? error);
      }
    })();
    return closePromise;
  }

  return {
    server,
    db,
    dbPath: resolvedDbPath,
    mode,
    host,
    requestedPort,
    get port() {
      return actualPort;
    },
    get baseUrl() {
      return `http://127.0.0.1:${actualPort}`;
    },
    listen,
    close,
    rateLimiters: { register: registerLimiter, login: loginLimiter, loginFailures: loginFailureLimiter },
    limits: { sessionTtlMs, cookieSecure, maxBodyBytes, rateLimits, cleanupIntervalMs },
  };
}

export { DIST_DIR };
