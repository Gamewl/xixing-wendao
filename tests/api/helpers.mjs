/**
 * tests/api 公共辅助：临时库 + 随机端口起真实服务、HTTP 请求封装、Cookie 解析、v4 存档构造（含 v3 旧夹具）。
 * 所有测试均使用系统临时目录下的独立 SQLite 文件与随机端口，不接触 server-data/，不占用 8080。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/app.mjs';
import { LEGACY_TREASURE_IDS, computeDerived, createEmptySaveV4 } from '../../server/progress.mjs';

export const HIGH_RATE_LIMITS = Object.freeze({
  register: { max: 100000, windowMs: 15 * 60 * 1000 },
  login: { max: 100000, windowMs: 15 * 60 * 1000 },
  loginFailures: { max: 100000, windowMs: 15 * 60 * 1000 },
});

let usernameCounter = 0;

/** 生成合法的唯一用户名（2–20 字符，字母数字下划线）。 */
export function uniqueUsername(prefix = 'user') {
  usernameCounter += 1;
  return `${prefix}_${usernameCounter}`;
}

export function makeTempDir(prefix = 'xixing-api-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * 启动一套临时服务（临时 SQLite + 随机端口 + 127.0.0.1）。
 * @param {object} [options]
 * @param {boolean} [options.clock] 使用可注入时钟（手动 setNow/advance）
 * @param {number} [options.clockStart] 手动时钟起点（ms）
 * @param {string} [options.dbPath] 复用已有数据库文件（不自动清理目录）
 * @param {object} [options.rateLimits] 覆盖限流配置（默认对测试放宽）
 * @param {object} [options.appOptions] 其它 createApp 选项（staticDir/portal/healthExtras 等）
 */
export async function startTestServer(options = {}) {
  const { clock = false, clockStart = Date.UTC(2026, 0, 1, 0, 0, 0), appOptions = {}, rateLimits } = options;
  let dir = null;
  let dbPath = options.dbPath;
  if (!dbPath) {
    dir = makeTempDir();
    dbPath = path.join(dir, 'xixing-test.sqlite');
  }
  let clockMs = clockStart;

  const make = async (extra = {}) => {
    const instance = createApp({
      dbPath,
      staticDir: null,
      host: '127.0.0.1',
      port: 0,
      mode: 'production',
      logger: null,
      rateLimits: rateLimits ?? HIGH_RATE_LIMITS,
      ...(clock ? { now: () => clockMs } : {}),
      ...appOptions,
      ...extra,
    });
    await instance.listen();
    return instance;
  };

  const ctx = {
    dir,
    dbPath,
    clock,
    app: null,
    baseUrl: null,
    port: null,
    get now() {
      return clock ? clockMs : Date.now();
    },
    setNow(ms) {
      if (!clock) throw new Error('该测试服务未启用可注入时钟（clock: true）');
      clockMs = ms;
    },
    advance(ms) {
      if (!clock) throw new Error('该测试服务未启用可注入时钟（clock: true）');
      clockMs += ms;
    },
    /** 关闭当前服务并用同一数据库重新打开（验证重启持久化 / 新连接）。 */
    async restart(extra = {}) {
      await ctx.app.close();
      ctx.app = await make(extra);
      ctx.baseUrl = ctx.app.baseUrl;
      ctx.port = ctx.app.port;
      return ctx;
    },
    async close() {
      if (ctx.app) await ctx.app.close();
      ctx.app = null;
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  };
  ctx.app = await make();
  ctx.baseUrl = ctx.app.baseUrl;
  ctx.port = ctx.app.port;
  return ctx;
}

/**
 * 发送 HTTP 请求（基于 fetch）。非 GET/HEAD 默认带 X-Requested-With；有 JSON body 时默认带 Content-Type。
 * @param {string} baseUrl
 * @param {string} pathname
 * @param {{ method?: string, body?: unknown, rawBody?: string | Buffer, cookie?: string, headers?: Record<string,string|undefined>, withXrw?: boolean, json?: boolean }} [options]
 */
export async function request(baseUrl, pathname, options = {}) {
  const { method = 'GET', body, rawBody, cookie, headers = {}, withXrw = true, json = true } = options;
  const finalHeaders = {};
  if (withXrw && method !== 'GET' && method !== 'HEAD') finalHeaders['X-Requested-With'] = 'xixing-wendao';
  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
  } else if (body !== undefined) {
    payload = json ? JSON.stringify(body) : body;
    if (json) finalHeaders['Content-Type'] = 'application/json';
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) delete finalHeaders[key];
    else finalHeaders[key] = value;
  }
  if (cookie) finalHeaders.Cookie = cookie;
  const response = await fetch(baseUrl + pathname, { method, headers: finalHeaders, body: payload, redirect: 'manual' });
  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  return { status: response.status, headers: response.headers, text, json: parsed, setCookies };
}

/** 用 node:http 发原始请求（用于 chunked 请求体、未规范化路径等 fetch 不便构造的场景）。 */
export function rawRequest(baseUrl, pathname, { method = 'GET', headers = {}, chunks = [] } = {}) {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: url.hostname, port: url.port, path: pathname, method, headers },
      (res) => {
        const buffers = [];
        res.on('data', (chunk) => buffers.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(buffers);
          const text = buffer.toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer, text, json });
        });
      },
    );
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

/** 从响应的 Set-Cookie 中取出 xixing_session 令牌（不含 Cookie 名）。 */
export function cookieToken(response) {
  const entry = response.setCookies.find((item) => item.startsWith('xixing_session='));
  if (!entry) return null;
  return entry.split(';')[0].slice('xixing_session='.length);
}

/** 构造请求头用的 Cookie 值。 */
export function cookieFor(token) {
  return `xixing_session=${token}`;
}

/** 注册并返回会话信息（默认使用高限流测试服务）。 */
export async function registerUser(baseUrl, overrides = {}) {
  const username = overrides.username ?? uniqueUsername('u');
  const nickname = overrides.nickname ?? '测试行者';
  const password = overrides.password ?? 'password123';
  const res = await request(baseUrl, '/api/auth/register', {
    method: 'POST',
    body: { username, nickname, password },
    ...overrides.requestOptions,
  });
  const token = cookieToken(res);
  return {
    res,
    token,
    cookie: token ? cookieFor(token) : null,
    user: res.json?.user ?? null,
    save: res.json?.save ?? null,
    revision: res.json?.revision,
    username,
    nickname,
    password,
  };
}

export async function loginUser(baseUrl, username, password) {
  const res = await request(baseUrl, '/api/auth/login', { method: 'POST', body: { username, password } });
  const token = cookieToken(res);
  return { res, token, cookie: token ? cookieFor(token) : null, user: res.json?.user ?? null, save: res.json?.save ?? null, revision: res.json?.revision };
}

/** PUT /api/save；可选自定义 method/headers 等（直接透传给 request）。 */
export async function putSave(baseUrl, cookie, save, options = {}) {
  const { bodyExtra, ...rest } = options;
  return request(baseUrl, '/api/save', {
    method: 'PUT',
    cookie,
    body: { save, ...(bodyExtra ?? {}) },
    ...rest,
  });
}

const TREASURE_CATALOG = JSON.parse(
  fs.readFileSync(new URL('../../config/treasures.json', import.meta.url), 'utf8'),
).treasures;

/**
 * 旧档迁移期望（独立按契约从 config/treasures.json 推导，不复用服务端实现）：
 * 旧 9 件中「目录存在且 approved」按目录顺序进入 owned；loadout 取目录顺序前 3 件有效。
 */
export function legacyTreasureExpectation() {
  const legacySet = new Set(LEGACY_TREASURE_IDS);
  const owned = TREASURE_CATALOG.filter(
    (treasure) => legacySet.has(treasure.id) && treasure.source?.audit === 'approved',
  ).map((treasure) => treasure.id);
  return {
    owned,
    loadout: [owned[0] ?? null, owned[1] ?? null, owned[2] ?? null],
  };
}

/** 用 v4 存档的部分字段构造规范存档（派生字段由服务端/客户端同规则计算）；未传 treasures 时为空宝物。 */
export function buildSave(partial = {}) {
  const base = createEmptySaveV4();
  const merged = {
    ...base,
    ...partial,
    inventory: { ...base.inventory, ...(partial.inventory ?? {}) },
    treasures: partial.treasures ?? base.treasures,
    updatedAt: partial.updatedAt ?? null,
  };
  return computeDerived(merged);
}

/**
 * 快捷构造：clears 为 [nan, difficulty, stars?] 列表；星数默认 5。
 * 例如 saveFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 120 })。
 */
export function saveFromClears(clears, extra = {}) {
  const cleared = {};
  const bestEval = {};
  for (const [nan, difficulty, stars = 5] of clears) {
    const key = String(nan);
    if (!cleared[key]) cleared[key] = [];
    if (!cleared[key].includes(difficulty)) cleared[key].push(difficulty);
    if (!bestEval[key]) bestEval[key] = {};
    bestEval[key][difficulty] = stars;
  }
  return buildSave({ cleared, bestEval, ...extra });
}

/**
 * 构造旧客户端 schemaVersion 3 原始存档（无 treasures 字段；用于旧客户端 PUT / 旧存储迁移测试）。
 * 与 saveFromClears 同参数形态，但输出未派生/未迁移的 v3 原始结构。
 */
export function legacyV3SaveFromClears(clears = [], extra = {}) {
  const cleared = {};
  const bestEval = {};
  for (const [nan, difficulty, stars = 5] of clears) {
    const key = String(nan);
    if (!cleared[key]) cleared[key] = [];
    if (!cleared[key].includes(difficulty)) cleared[key].push(difficulty);
    if (!bestEval[key]) bestEval[key] = {};
    bestEval[key][difficulty] = stars;
  }
  return {
    schemaVersion: 3,
    exp: 0,
    playerLevel: 1,
    unlockedNan: 1,
    cleared,
    perfect: [],
    honor: 0,
    inventory: { lingshi: 0, jingwen: 0 },
    bestEval,
    finaleSeen: false,
    updatedAt: null,
    ...extra,
  };
}

/** 基础 v4 存档（客户端/服务端空档：schemaVersion 4、空宝物）。 */
export function emptySave() {
  return createEmptySaveV4();
}

/** 断言错误响应形状，返回 error 对象；同时确保没有敏感字段/堆栈。 */
export function expectErrorEnvelope(expect, response, { status, code } = {}) {
  if (status !== undefined) expect(response.status).toBe(status);
  expect(response.json).toBeTruthy();
  expect(Object.keys(response.json)).toEqual(['error']);
  const error = response.json.error;
  expect(typeof error.code).toBe('string');
  expect(typeof error.message).toBe('string');
  expect(error.message.length).toBeGreaterThan(0);
  expect(/[\u4e00-\u9fff]/.test(error.message)).toBe(true);
  if (code !== undefined) expect(error.code).toBe(code);
  expect(Object.keys(error).every((key) => ['code', 'message', 'fields'].includes(key))).toBe(true);
  expect(response.text).not.toMatch(/password_hash|passwordHash|scrypt\$|xixing_session=|stack/i);
  return error;
}

/** 简单等待（仅用于真实时钟下让毫秒时间戳前进）。 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 找一个当前空闲的本机端口（供子进程入口冒烟使用）。 */
export function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}
