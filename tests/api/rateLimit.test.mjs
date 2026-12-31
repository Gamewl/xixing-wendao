/**
 * 限流与会话过期测试（注入时钟，确定性验证窗口滑出、连续失败清零、Retry-After、过期清理）。
 * 默认限流：注册按 IP 30 次/15 分钟；登录按 IP 120 次/15 分钟；同一用户名连续失败 8 次/15 分钟。
 */
import { describe, expect, it } from 'vitest';
import {
  HIGH_RATE_LIMITS,
  cookieFor,
  cookieToken,
  expectErrorEnvelope,
  loginUser,
  registerUser,
  request,
  startTestServer,
  uniqueUsername,
} from './helpers.mjs';
import { DEFAULT_RATE_LIMITS, FIFTEEN_MINUTES_MS, SlidingWindowLimiter } from '../../server/rateLimit.mjs';
import { SESSION_MAX_AGE_SEC, SESSION_TTL_MS } from '../../server/auth.mjs';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);
const FIFTEEN_MIN = FIFTEEN_MINUTES_MS;

function dbCount(app, sql, ...params) {
  return Number(Object.values(app.db.prepare(sql).get(...params))[0]);
}

describe('限流默认值与滑动窗口算法', () => {
  it('默认配置：注册 30/15min、登录 120/15min、同用户名失败 8/15min', () => {
    expect(DEFAULT_RATE_LIMITS.register).toEqual({ max: 30, windowMs: 15 * 60 * 1000 });
    expect(DEFAULT_RATE_LIMITS.login).toEqual({ max: 120, windowMs: 15 * 60 * 1000 });
    expect(DEFAULT_RATE_LIMITS.loginFailures).toEqual({ max: 8, windowMs: 15 * 60 * 1000 });
    expect(FIFTEEN_MINUTES_MS).toBe(900000);
  });

  it('SlidingWindowLimiter：达到上限后返回 Retry-After，窗口滑出后恢复，reset 清零', () => {
    let now = 1000;
    const limiter = new SlidingWindowLimiter({ max: 2, windowMs: 1000, now: () => now });
    expect(limiter.check('k')).toEqual({ limited: false });
    limiter.consume('k');
    now = 1200;
    limiter.consume('k');
    const blocked = limiter.check('k');
    expect(blocked).toEqual({ limited: true, retryAfterSec: 1 });
    // 被拒绝的请求不记录（不延长窗口）。
    expect(limiter.check('k')).toEqual({ limited: true, retryAfterSec: 1 });
    now = 2001; // 第一条（1000 + 1000）已滑出
    expect(limiter.check('k')).toEqual({ limited: false });
    limiter.reset('k');
    expect(limiter.check('k')).toEqual({ limited: false });
  });
});

describe('限流配置注入', () => {
  it('环境变量 XIXING_RATE_LIMITS 可覆盖默认值（便于本地联调/E2E）；显式 createApp 注入优先', async () => {
    const previous = process.env.XIXING_RATE_LIMITS;
    process.env.XIXING_RATE_LIMITS = JSON.stringify({
      register: { max: 2, windowMs: 60000 },
      login: { max: 3 },
      loginFailures: { max: 4 },
      bogus: { max: 999 },
    });
    let ctx;
    try {
      ctx = await startTestServer({ clock: true, clockStart: T0, rateLimits: {} });
      expect(ctx.app.rateLimiters.register.max).toBe(2);
      expect(ctx.app.rateLimiters.register.windowMs).toBe(60000);
      expect(ctx.app.rateLimiters.login.max).toBe(3);
      expect(ctx.app.rateLimiters.login.windowMs).toBe(FIFTEEN_MINUTES_MS);
      expect(ctx.app.rateLimiters.loginFailures.max).toBe(4);
      expect(ctx.app.rateLimiters.loginFailures.windowMs).toBe(FIFTEEN_MINUTES_MS);

      expect((await registerUser(ctx.baseUrl)).res.status).toBe(201);
      expect((await registerUser(ctx.baseUrl)).res.status).toBe(201);
      expect((await registerUser(ctx.baseUrl)).res.status).toBe(429);
      ctx.advance(60000);
      expect((await registerUser(ctx.baseUrl)).res.status).toBe(201);
    } finally {
      if (ctx) await ctx.close();
      if (previous === undefined) delete process.env.XIXING_RATE_LIMITS;
      else process.env.XIXING_RATE_LIMITS = previous;
    }

    // 无效 JSON 被忽略，回退默认值；显式注入优先于环境变量。
    process.env.XIXING_RATE_LIMITS = '{bad json';
    let ctx2;
    try {
      ctx2 = await startTestServer({ rateLimits: { register: { max: 7 } } });
      expect(ctx2.app.rateLimiters.register.max).toBe(7);
      expect(ctx2.app.rateLimiters.login.max).toBe(120);
    } finally {
      if (ctx2) await ctx2.close();
      if (previous === undefined) delete process.env.XIXING_RATE_LIMITS;
      else process.env.XIXING_RATE_LIMITS = previous;
    }
  });
});

describe('同一用户名连续登录失败限流', () => {
  it('8 次失败后第 9 次（即使密码正确）429 + Retry-After；窗口滑出恢复；成功登录清零', async () => {
    const ctx = await startTestServer({ clock: true, clockStart: T0, rateLimits: {} });
    try {
      const reg = await registerUser(ctx.baseUrl, { username: 'lock_target', password: 'Correct_123' });
      expect(reg.res.status).toBe(201);

      for (let attempt = 1; attempt <= 8; attempt += 1) {
        const fail = await loginUser(ctx.baseUrl, 'lock_target', 'Wrong_12345');
        expect(fail.res.status, `第 ${attempt} 次失败`).toBe(401);
        expectErrorEnvelope(expect, fail.res, { status: 401, code: 'INVALID_CREDENTIALS' });
        expect(fail.res.setCookies.length).toBe(0);
      }
      // 第 9 次即使密码正确也 429（连续失败 8 次 / 15 分钟）。
      const blocked = await loginUser(ctx.baseUrl, 'lock_target', 'Correct_123');
      const error = expectErrorEnvelope(expect, blocked.res, { status: 429, code: 'RATE_LIMITED' });
      expect(error.fields).toBeUndefined();
      expect(blocked.res.headers.get('retry-after')).toBe('900');
      expect(blocked.res.headers.get('cache-control')).toBe('no-store');
      expect(blocked.res.setCookies.length).toBe(0);
      // 没有创建新会话（只保留注册时那 1 个）。
      expect(dbCount(ctx.app, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', reg.user.id)).toBe(1);

      // 窗口未完全滑出（差 1 秒）：仍 429，Retry-After = 1。
      ctx.advance(FIFTEEN_MIN - 1000);
      const almost = await loginUser(ctx.baseUrl, 'lock_target', 'Correct_123');
      expect(almost.res.status).toBe(429);
      expect(almost.res.headers.get('retry-after')).toBe('1');

      // 窗口滑出：恢复登录成功。
      ctx.advance(1000);
      const allowed = await loginUser(ctx.baseUrl, 'lock_target', 'Correct_123');
      expect(allowed.res.status).toBe(200);
      expect(cookieToken(allowed.res)).toBeTruthy();

      // 成功登录清零失败计数：4 次失败 → 成功 → 4 次失败 → 成功（若未清零第 8 次失败后的成功会被限流）。
      for (let i = 0; i < 4; i += 1) {
        expect((await loginUser(ctx.baseUrl, 'lock_target', 'Wrong_12345')).res.status).toBe(401);
      }
      expect((await loginUser(ctx.baseUrl, 'lock_target', 'Correct_123')).res.status).toBe(200);
      for (let i = 0; i < 4; i += 1) {
        expect((await loginUser(ctx.baseUrl, 'lock_target', 'Wrong_12345')).res.status).toBe(401);
      }
      expect((await loginUser(ctx.baseUrl, 'lock_target', 'Correct_123')).res.status).toBe(200);
    } finally {
      await ctx.close();
    }
  });

  it('不存在的用户名同样按 8 次失败限流，避免枚举账号', async () => {
    const ctx = await startTestServer({ clock: true, clockStart: T0, rateLimits: {} });
    try {
      const ghost = uniqueUsername('ghost');
      for (let i = 0; i < 8; i += 1) {
        const res = await loginUser(ctx.baseUrl, ghost, 'Wrong_12345');
        expect(res.res.status).toBe(401);
        expect(res.res.json.error.code).toBe('INVALID_CREDENTIALS');
      }
      const blocked = await loginUser(ctx.baseUrl, ghost, 'Wrong_12345');
      expectErrorEnvelope(expect, blocked.res, { status: 429, code: 'RATE_LIMITED' });
      expect(blocked.res.headers.get('retry-after')).toBe('900');
    } finally {
      await ctx.close();
    }
  });
});

describe('登录按 IP 限流', () => {
  it('超过 IP 上限后 429 + Retry-After，即使密码正确也拒绝；窗口滑出恢复', async () => {
    const ctx = await startTestServer({
      clock: true,
      clockStart: T0,
      rateLimits: { ...HIGH_RATE_LIMITS, login: { max: 3, windowMs: 60000 }, loginFailures: { max: 100, windowMs: 60000 } },
    });
    try {
      const reg = await registerUser(ctx.baseUrl, { username: 'ip_login_user', password: 'Correct_123' });
      expect(reg.res.status).toBe(201);
      // 3 次失败消耗 IP 配额（用户名失败上限已调高到 100，不触发用户名锁定）。
      for (let i = 0; i < 3; i += 1) {
        expect((await loginUser(ctx.baseUrl, 'ip_login_user', 'Wrong_12345')).res.status).toBe(401);
      }
      const blocked = await loginUser(ctx.baseUrl, 'ip_login_user', 'Correct_123');
      expectErrorEnvelope(expect, blocked.res, { status: 429, code: 'RATE_LIMITED' });
      expect(blocked.res.headers.get('retry-after')).toBe('60');
      expect(blocked.res.setCookies.length).toBe(0);

      ctx.advance(59000);
      const almost = await loginUser(ctx.baseUrl, 'ip_login_user', 'Correct_123');
      expect(almost.res.status).toBe(429);
      expect(almost.res.headers.get('retry-after')).toBe('1');

      ctx.advance(1000);
      const allowed = await loginUser(ctx.baseUrl, 'ip_login_user', 'Correct_123');
      expect(allowed.res.status).toBe(200);
    } finally {
      await ctx.close();
    }
  });
});

describe('注册按 IP 限流', () => {
  it('默认 30 次/15 分钟：前 30 次成功，第 31 次 429 + Retry-After，不创建账号', async () => {
    const ctx = await startTestServer({ rateLimits: {} }); // 使用 createApp 默认限流（register 30/15min）
    try {
      // 默认限流器实际装配到服务（注册 30、登录 120、同用户名失败 8）。
      expect(ctx.app.rateLimiters.register.max).toBe(30);
      expect(ctx.app.rateLimiters.login.max).toBe(120);
      expect(ctx.app.rateLimiters.loginFailures.max).toBe(8);
      for (const limiter of Object.values(ctx.app.rateLimiters)) expect(limiter.windowMs).toBe(15 * 60 * 1000);
      let last;
      for (let i = 1; i <= 30; i += 1) {
        last = await request(ctx.baseUrl, '/api/auth/register', {
          method: 'POST',
          body: { username: uniqueUsername('regfill'), nickname: '批量注册', password: 'BulkPass_123' },
        });
        expect(last.status, `第 ${i} 次注册`).toBe(201);
      }
      const blocked = await request(ctx.baseUrl, '/api/auth/register', {
        method: 'POST',
        body: { username: uniqueUsername('regfill'), nickname: '批量注册', password: 'BulkPass_123' },
      });
      expectErrorEnvelope(expect, blocked, { status: 429, code: 'RATE_LIMITED' });
      const retryAfter = Number(blocked.headers.get('retry-after'));
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      expect(retryAfter).toBeLessThanOrEqual(900);
      expect(blocked.setCookies.length).toBe(0);
      expect(dbCount(ctx.app, 'SELECT COUNT(*) AS c FROM users')).toBe(30);
    } finally {
      await ctx.close();
    }
  }, 30000);

  it('窗口滑出后恢复注册（可注入配置）', async () => {
    const ctx = await startTestServer({
      clock: true,
      clockStart: T0,
      rateLimits: { ...HIGH_RATE_LIMITS, register: { max: 2, windowMs: 60000 } },
    });
    try {
      const first = await registerUser(ctx.baseUrl);
      const second = await registerUser(ctx.baseUrl);
      expect(first.res.status).toBe(201);
      expect(second.res.status).toBe(201);
      const blocked = await registerUser(ctx.baseUrl);
      expectErrorEnvelope(expect, blocked.res, { status: 429, code: 'RATE_LIMITED' });
      expect(blocked.res.headers.get('retry-after')).toBe('60');
      ctx.advance(60000);
      const allowed = await registerUser(ctx.baseUrl);
      expect(allowed.res.status).toBe(201);
    } finally {
      await ctx.close();
    }
  });
});

describe('会话过期（30 天）与过期清理', () => {
  it('到期前 1ms 仍有效、到期即 401 并删除会话行；重新登录生成新会话', async () => {
    const ctx = await startTestServer({ clock: true, clockStart: T0 });
    try {
      const reg = await registerUser(ctx.baseUrl, { username: 'expiry_user', password: 'Expiry_123' });
      expect(reg.res.status).toBe(201);
      const userId = reg.user.id;
      const created = Date.parse(reg.res.json.syncedAt);
      const row = ctx.app.db.prepare('SELECT created_at, expires_at FROM sessions WHERE user_id = ?').get(userId);
      expect(Number(row.expires_at) - Number(row.created_at)).toBe(SESSION_TTL_MS);
      expect(Number(row.expires_at)).toBe(created + SESSION_TTL_MS);
      expect(SESSION_MAX_AGE_SEC).toBe(2592000);

      ctx.setNow(created + SESSION_TTL_MS - 1);
      const stillValid = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
      expect(stillValid.status).toBe(200);

      ctx.setNow(created + SESSION_TTL_MS);
      const expired = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
      const error = expectErrorEnvelope(expect, expired, { status: 401, code: 'UNAUTHENTICATED' });
      expect(error.fields).toBeUndefined();
      expect(dbCount(ctx.app, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', userId)).toBe(0);
      expect(dbCount(ctx.app, 'SELECT COUNT(*) AS c FROM users WHERE id = ?', userId)).toBe(1); // 账号与存档保留

      // 重新登录：新令牌可用，旧令牌仍无效。
      const login = await loginUser(ctx.baseUrl, 'expiry_user', 'Expiry_123');
      expect(login.res.status).toBe(200);
      expect(login.token).not.toBe(reg.token);
      expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie })).status).toBe(401);
      expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: cookieFor(login.token) })).status).toBe(200);
    } finally {
      await ctx.close();
    }
  });

  it('登录时顺手清理所有过期会话（即便对应账号未发起请求）', async () => {
    const ctx = await startTestServer({ clock: true, clockStart: T0 });
    try {
      const x = await registerUser(ctx.baseUrl, { username: 'expired_x', password: 'Expiry_123' });
      const y = await registerUser(ctx.baseUrl, { username: 'expired_y', password: 'Expiry_123' });
      expect(x.user.id).not.toBe(y.user.id);
      ctx.advance(SESSION_TTL_MS + 1000);
      const loginY = await loginUser(ctx.baseUrl, 'expired_y', 'Expiry_123');
      expect(loginY.res.status).toBe(200);
      // X 的过期会话已在 Y 登录时被清理。
      expect(dbCount(ctx.app, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', x.user.id)).toBe(0);
      // Y 的旧会话也已过期清理，只剩刚登录的新会话。
      expect(dbCount(ctx.app, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', y.user.id)).toBe(1);
      expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: x.cookie })).status).toBe(401);
      expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: y.cookie })).status).toBe(401);
      expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: loginY.cookie })).status).toBe(200);
    } finally {
      await ctx.close();
    }
  });
});
