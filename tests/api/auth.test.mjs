/**
 * 认证与会话接口测试：注册 / 登录 / 会话 / 退出 / 资料 / 改密 / 注销 / Cookie 属性 / 密码哈希存储。
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cookieFor,
  expectErrorEnvelope,
  loginUser,
  putSave,
  registerUser,
  request,
  saveFromClears,
  startTestServer,
  uniqueUsername,
} from './helpers.mjs';
import { SESSION_TTL_MS } from '../../server/auth.mjs';
import { createEmptySaveV3 } from '../../server/progress.mjs';

const SCRYPT_HASH_PATTERN = /^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/;

function cookieAttrs(setCookie) {
  const attrs = {};
  for (const part of setCookie.split(';').slice(1)) {
    const index = part.indexOf('=');
    const key = (index < 0 ? part : part.slice(0, index)).trim().toLowerCase();
    attrs[key] = index < 0 ? '' : part.slice(index + 1).trim();
  }
  return attrs;
}

function sessionCookie(res) {
  const raw = res.setCookies.find((entry) => entry.startsWith('xixing_session='));
  if (!raw) return null;
  const pair = raw.split(';')[0];
  const value = pair.slice('xixing_session='.length);
  return { raw, value, attrs: cookieAttrs(raw) };
}

function dbCount(ctx, sql, ...params) {
  const row = ctx.app.db.prepare(sql).get(...params);
  return Number(Object.values(row)[0]);
}

function makePassword(length, char = 'p') {
  return char.repeat(length);
}

let ctx;

beforeAll(async () => {
  ctx = await startTestServer();
});

afterAll(async () => {
  await ctx.close();
});

describe('注册', () => {
  it('201 + SessionResponse + 会话 Cookie + 数据库只存哈希与 SHA-256 令牌', async () => {
    const username = uniqueUsername('reg');
    const password = 'Register_123';
    const res = await request(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username, nickname: '  悟空   大师  ', password },
    });
    expect(res.status).toBe(201);
    expect(Object.keys(res.json).sort()).toEqual(['revision', 'save', 'syncedAt', 'user']);
    expect(res.json.revision).toBe(0);
    expect(res.json.save).toEqual(createEmptySaveV3());
    expect(res.json.user).toMatchObject({ username, nickname: '悟空 大师', rankingVisible: true });
    expect(Object.keys(res.json.user).sort()).toEqual(['createdAt', 'id', 'nickname', 'rankingVisible', 'updatedAt', 'username']);
    expect(Number.isNaN(Date.parse(res.json.user.createdAt))).toBe(false);
    expect(res.json.user.updatedAt).toBe(res.json.user.createdAt);
    expect(res.json.syncedAt).toBe(res.json.user.createdAt);

    const cookie = sessionCookie(res);
    expect(cookie).toBeTruthy();
    expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/); // randomBytes(32) base64url
    expect(cookie.attrs.httponly).toBe('');
    expect(cookie.attrs.samesite).toBe('Lax');
    expect(cookie.attrs.path).toBe('/');
    expect(cookie.attrs['max-age']).toBe('2592000');
    expect('secure' in cookie.attrs).toBe(false); // 本机 HTTP 默认不 Secure

    // 响应体不泄露令牌、密码或哈希。
    expect(res.text).not.toContain(cookie.value);
    expect(res.text).not.toContain(password);
    expect(res.text).not.toMatch(/scrypt\$|password_hash|passwordHash/);

    // 数据库：用户名规范化、密码 scrypt 哈希（独立盐）、会话只存 SHA-256。
    const userRow = ctx.app.db.prepare('SELECT * FROM users WHERE id = ?').get(res.json.user.id);
    expect(userRow.username).toBe(username);
    expect(userRow.username_ci).toBe(username.toLowerCase());
    expect(userRow.nickname).toBe('悟空 大师');
    expect(userRow.ranking_visible).toBe(1);
    expect(userRow.password_hash).toMatch(SCRYPT_HASH_PATTERN);
    expect(userRow.password_hash).not.toContain(password);

    const sessionRow = ctx.app.db.prepare('SELECT * FROM sessions WHERE user_id = ?').get(userRow.id);
    expect(sessionRow.token_hash).toBe(crypto.createHash('sha256').update(cookie.value).digest('hex'));
    expect(sessionRow.token_hash).not.toBe(cookie.value);
    expect(Number(sessionRow.expires_at) - Number(sessionRow.created_at)).toBe(SESSION_TTL_MS);
    expect(Number(sessionRow.expires_at)).toBe(Date.parse(res.json.syncedAt) + SESSION_TTL_MS);

    const saveRow = ctx.app.db.prepare('SELECT * FROM saves WHERE user_id = ?').get(userRow.id);
    expect(Number(saveRow.revision)).toBe(0);
    expect(JSON.parse(saveRow.save_json)).toEqual(createEmptySaveV3());
  });

  it('用户名 NFKC 规范化 + 大小写不敏感唯一；登录大小写不敏感', async () => {
    const suffix = Math.random().toString(36).slice(2, 8);
    const asciiName = `Alice${suffix}`;
    const fullwidthName = `Ａｌｉｃｅ${suffix}`; // 全角 Ａｌｉｃｅ → NFKC 后 Alice
    const first = await request(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: fullwidthName, nickname: '全角测试', password: 'Password_123' },
    });
    expect(first.status).toBe(201);
    expect(first.json.user.username).toBe(asciiName); // 存 NFKC 结果
    expect(first.json.user.nickname).toBe('全角测试');

    // 大小写不同的同名 → 409 USERNAME_TAKEN。
    const uppercase = await request(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: asciiName.toUpperCase(), nickname: '重名', password: 'Password_123' },
    });
    expectErrorEnvelope(expect, uppercase, { status: 409, code: 'USERNAME_TAKEN' });
    // 全角/大小写组合再注册 → 409。
    const again = await request(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: fullwidthName.toLowerCase(), nickname: '重名', password: 'Password_123' },
    });
    expectErrorEnvelope(expect, again, { status: 409, code: 'USERNAME_TAKEN' });
    expect(first.setCookies.length).toBe(1);
    expect(uppercase.setCookies.length).toBe(0);

    // 登录：小写/全角/混合大小写 + NFKC 均可命中同一账号。
    for (const candidate of [asciiName.toLowerCase(), asciiName.toUpperCase(), fullwidthName, `ａｌｉｃｅ${suffix}`]) {
      const login = await request(ctx.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { username: candidate, password: 'Password_123' },
      });
      expect(login.status, `login as ${candidate}`).toBe(200);
      expect(login.json.user.username).toBe(asciiName);
      expect(login.json.user.id).toBe(first.json.user.id);
    }
  });

  it('非法输入返回 422 + fields，且不创建账号', async () => {
    const before = dbCount(ctx, 'SELECT COUNT(*) AS c FROM users');
    const base = { username: uniqueUsername('bad'), nickname: '测试', password: 'password123' };
    const cases = [
      ['用户名 1 字符', { ...base, username: 'a' }, ['username']],
      ['用户名 21 字符', { ...base, username: 'a'.repeat(21) }, ['username']],
      ['用户名含空格', { ...base, username: 'bad name' }, ['username']],
      ['用户名含连字符', { ...base, username: 'bad-name' }, ['username']],
      ['用户名含点', { ...base, username: 'bad.name' }, ['username']],
      ['用户名含换行', { ...base, username: 'bad\nname' }, ['username']],
      ['用户名非字符串', { ...base, username: 123 }, ['username']],
      ['用户名缺失', { ...base, username: undefined }, ['username']],
      ['昵称为空', { ...base, nickname: '' }, ['nickname']],
      ['昵称纯空白', { ...base, nickname: '   ' }, ['nickname']],
      ['昵称 13 字符', { ...base, nickname: '一'.repeat(13) }, ['nickname']],
      ['昵称含换行', { ...base, nickname: '悟\n空' }, ['nickname']],
      ['昵称含制表符', { ...base, nickname: '悟\t空' }, ['nickname']],
      ['昵称含 NUL 控制字符', { ...base, nickname: 'a\u0000b' }, ['nickname']],
      ['昵称非字符串', { ...base, nickname: 123 }, ['nickname']],
      ['密码 7 字符', { ...base, password: '1234567' }, ['password']],
      ['密码 7 个 emoji（码点计数）', { ...base, password: '😀'.repeat(7) }, ['password']],
      ['密码 129 字符', { ...base, password: 'a'.repeat(129) }, ['password']],
      ['密码非字符串', { ...base, password: 12345678 }, ['password']],
      ['密码缺失', { ...base, password: undefined }, ['password']],
      ['全部缺失', {}, ['username', 'nickname', 'password']],
    ];
    for (const [name, body, expectedFields] of cases) {
      const res = await request(ctx.baseUrl, '/api/auth/register', { method: 'POST', body });
      const error = expectErrorEnvelope(expect, res, { status: 422, code: 'VALIDATION_ERROR' });
      expect(Object.keys(error.fields).sort(), name).toEqual([...expectedFields].sort());
      for (const field of expectedFields) expect(typeof error.fields[field], `${name}.${field}`).toBe('string');
      expect(res.setCookies.length, name).toBe(0);
    }
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM users')).toBe(before);
  });

  it('合法边界：2/20 字符用户名、12 个 emoji 昵称、8/128 码点密码、昵称空白折叠且不要求唯一', async () => {
    const before = dbCount(ctx, 'SELECT COUNT(*) AS c FROM users');
    const suffix = Math.random().toString(36).slice(2, 7);
    const cases = [
      { username: '行者', nickname: '  悟空　 大师  ', password: '一二三四五六七八' },
      { username: 'a'.repeat(20), nickname: '😀'.repeat(12), password: '😀'.repeat(8) },
      { username: `Case_${suffix}`, nickname: '同名昵称', password: makePassword(128, 'x') },
      { username: `other_${suffix}`, nickname: '同名昵称', password: makePassword(8, 'y') },
    ];
    const results = [];
    for (const body of cases) {
      const res = await request(ctx.baseUrl, '/api/auth/register', { method: 'POST', body });
      expect(res.status, body.username).toBe(201);
      results.push(res.json.user);
    }
    expect(results[0]).toMatchObject({ username: '行者', nickname: '悟空 大师' });
    expect(results[1].nickname).toBe('😀'.repeat(12));
    expect(results[2].nickname).toBe('同名昵称');
    expect(results[3].nickname).toBe('同名昵称'); // 昵称不唯一
    expect(results[2].id).not.toBe(results[3].id);
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM users')).toBe(before + cases.length);
  });
});

describe('登录', () => {
  it('正确密码登录返回 SessionResponse 与当前云存档，Cookie 为新会话', async () => {
    const reg = await registerUser(ctx.baseUrl, { password: 'LoginPass_123', nickname: '登录测试' });
    const save = saveFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 100 });
    const saved = await putSave(ctx.baseUrl, reg.cookie, save);
    expect(saved.status).toBe(200);
    expect(saved.json.revision).toBe(1);

    const login = await request(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: reg.username.toUpperCase(), password: 'LoginPass_123' },
    });
    expect(login.status).toBe(200);
    expect(Object.keys(login.json).sort()).toEqual(['revision', 'save', 'syncedAt', 'user']);
    expect(login.json.user.id).toBe(reg.user.id);
    expect(login.json.user.username).toBe(reg.username);
    expect(login.json.save).toEqual(saved.json.save);
    expect(login.json.revision).toBe(1);
    const cookie = sessionCookie(login);
    expect(cookie).toBeTruthy();
    expect(cookie.value).not.toBe(reg.token);
    expect(cookie.attrs.httponly).toBe('');
    expect(cookie.attrs.samesite).toBe('Lax');
    expect(cookie.attrs.path).toBe('/');
    expect(cookie.attrs['max-age']).toBe('2592000');
    expect(login.text).not.toContain(cookie.value);
    expect(login.text).not.toMatch(/scrypt\$|password_hash/);
    // 两个会话互不影响。
    const session1 = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(session1.status).toBe(200);
    const session2 = await request(ctx.baseUrl, '/api/auth/session', { cookie: cookieFor(cookie.value) });
    expect(session2.status).toBe(200);
  });

  it('密码错误与用户不存在统一 401 INVALID_CREDENTIALS，不泄露账号是否存在', async () => {
    const reg = await registerUser(ctx.baseUrl, { password: 'RightPass_123' });
    const wrong = await request(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: reg.username, password: 'WrongPass_123' },
    });
    const unknownName = uniqueUsername('ghost');
    const unknown = await request(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: unknownName, password: 'Whatever_123' },
    });
    const wrongError = expectErrorEnvelope(expect, wrong, { status: 401, code: 'INVALID_CREDENTIALS' });
    const unknownError = expectErrorEnvelope(expect, unknown, { status: 401, code: 'INVALID_CREDENTIALS' });
    expect(wrongError.message).toBe(unknownError.message);
    expect(wrongError.fields).toBeUndefined();
    expect(unknownError.fields).toBeUndefined();
    expect(wrong.setCookies.length).toBe(0);
    expect(unknown.setCookies.length).toBe(0);
    expect(unknown.text).not.toContain(unknownName);
    expect(wrong.text).not.toContain(reg.username);
    // 失败的登录不会解析出任何用户字段。
    expect(Object.keys(wrong.json.error).sort()).toEqual(['code', 'message']);
  });

  it('登录字段缺失/类型错误 422；空请求体 422；不写会话', async () => {
    const cases = [
      [{ password: 'whatever123' }, ['username']],
      [{ username: 'someone' }, ['password']],
      [{ username: 123, password: 'whatever123' }, ['username']],
      [{ username: 'someone', password: 12345678 }, ['password']],
      [{ username: '', password: 'whatever123' }, ['username']],
      [{ username: 'someone', password: '' }, ['password']],
    ];
    for (const [body, fields] of cases) {
      const res = await request(ctx.baseUrl, '/api/auth/login', { method: 'POST', body });
      const error = expectErrorEnvelope(expect, res, { status: 422, code: 'VALIDATION_ERROR' });
      expect(Object.keys(error.fields).sort()).toEqual(fields);
    }
    const emptyBody = await request(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      rawBody: '',
      headers: { 'Content-Type': 'application/json' },
    });
    expectErrorEnvelope(expect, emptyBody, { status: 422, code: 'VALIDATION_ERROR' });
  });
});

describe('会话与退出', () => {
  it('GET /api/auth/session：Cookie 有效 200；缺失/未知/过期/畸形 401 JSON', async () => {
    const reg = await registerUser(ctx.baseUrl, { nickname: '会话测试' });
    const save = saveFromClears([[1, '基础', 5]], { exp: 30 });
    const put = await putSave(ctx.baseUrl, reg.cookie, save);
    expect(put.status).toBe(200);

    const ok = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(ok.status).toBe(200);
    expect(Object.keys(ok.json).sort()).toEqual(['revision', 'save', 'syncedAt', 'user']);
    expect(ok.json.user.username).toBe(reg.username);
    // 会话响应返回服务器保存的存档（updatedAt 为服务器时间）。
    expect(ok.json.save).toEqual(put.json.save);
    expect(ok.json.save).toEqual({ ...save, updatedAt: put.json.save.updatedAt });
    expect(ok.json.revision).toBe(1);
    expect(ok.setCookies.length).toBe(0);

    // 多个 Cookie 中正确解析 xixing_session。
    const mixed = await request(ctx.baseUrl, '/api/auth/session', {
      cookie: `theme=dark; xixing_session=${reg.token}; other=1`,
    });
    expect(mixed.status).toBe(200);

    for (const [name, cookie] of [
      ['无 Cookie', undefined],
      ['未知令牌', cookieFor('A'.repeat(43))],
      ['畸形令牌', 'xixing_session=%%%'],
      ['其它 Cookie', 'theme=dark'],
    ]) {
      const res = await request(ctx.baseUrl, '/api/auth/session', { cookie });
      const error = expectErrorEnvelope(expect, res, { status: 401, code: 'UNAUTHENTICATED' });
      expect(error.fields, name).toBeUndefined();
      expect(res.setCookies.length).toBe(0);
    }
    // GET 接口不需要 X-Requested-With；HEAD 也可用（无响应体）。
    const head = await request(ctx.baseUrl, '/api/auth/session', { method: 'HEAD', cookie: reg.cookie });
    expect(head.status).toBe(200);
    expect(head.text).toBe('');
    expect(head.headers.get('content-type')).toContain('application/json');
  });

  it('logout：204、清 Cookie、仅注销当前会话；无会话也 204；缺自定义头 403 不注销', async () => {
    const reg = await registerUser(ctx.baseUrl, { password: 'Logout_123' });
    const second = await loginUser(ctx.baseUrl, reg.username, 'Logout_123');

    // 缺 X-Requested-With → 403，不注销会话。
    const forbidden = await request(ctx.baseUrl, '/api/auth/logout', { method: 'POST', cookie: reg.cookie, withXrw: false });
    expectErrorEnvelope(expect, forbidden, { status: 403, code: 'INVALID_REQUEST_HEADER' });
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie })).status).toBe(200);

    const out = await request(ctx.baseUrl, '/api/auth/logout', { method: 'POST', cookie: reg.cookie });
    expect(out.status).toBe(204);
    expect(out.text).toBe('');
    expect(out.headers.get('content-type')).toBeNull();
    const clear = sessionCookie(out);
    expect(clear).toBeTruthy();
    expect(clear.value).toBe('');
    expect(clear.attrs.httponly).toBe('');
    expect(clear.attrs.samesite).toBe('Lax');
    expect(clear.attrs.path).toBe('/');
    expect(clear.attrs['max-age']).toBe('0');
    expect(clear.attrs.expires).toContain('1970');
    expect('secure' in clear.attrs).toBe(false);

    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie })).status).toBe(401);
    // 其它设备的会话不受影响。
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: second.cookie })).status).toBe(200);
    // 重复退出 / 无会话退出 / 未知令牌退出均 204。
    for (const cookie of [reg.cookie, undefined, cookieFor('B'.repeat(43))]) {
      const res = await request(ctx.baseUrl, '/api/auth/logout', { method: 'POST', cookie });
      expect(res.status).toBe(204);
      expect(sessionCookie(res).attrs['max-age']).toBe('0');
    }
  });
});

describe('资料 PATCH /api/me', () => {
  it('修改昵称/排行可见性并返回 {user}；会话与登录响应同步新昵称', async () => {
    const reg = await registerUser(ctx.baseUrl, { nickname: '旧昵称' });
    const before = reg.user;

    const noAuth = await request(ctx.baseUrl, '/api/me', { method: 'PATCH', body: { nickname: '新昵称' } });
    expectErrorEnvelope(expect, noAuth, { status: 401, code: 'UNAUTHENTICATED' });

    const patched = await request(ctx.baseUrl, '/api/me', {
      method: 'PATCH',
      cookie: reg.cookie,
      body: { nickname: '  新   昵称  ' },
    });
    expect(patched.status).toBe(200);
    expect(Object.keys(patched.json)).toEqual(['user']);
    expect(patched.json.user).toMatchObject({
      id: before.id,
      username: reg.username,
      nickname: '新 昵称',
      rankingVisible: true,
      createdAt: before.createdAt,
    });
    expect(Object.keys(patched.json.user).sort()).toEqual(['createdAt', 'id', 'nickname', 'rankingVisible', 'updatedAt', 'username']);
    expect(Number.isNaN(Date.parse(patched.json.user.updatedAt))).toBe(false);

    const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(session.json.user.nickname).toBe('新 昵称');
    const login = await loginUser(ctx.baseUrl, reg.username, reg.password);
    expect(login.user.nickname).toBe('新 昵称');

    const hidden = await request(ctx.baseUrl, '/api/me', { method: 'PATCH', cookie: reg.cookie, body: { rankingVisible: false } });
    expect(hidden.status).toBe(200);
    expect(hidden.json.user.rankingVisible).toBe(false);
    expect(hidden.json.user.nickname).toBe('新 昵称');
    expect(ctx.app.db.prepare('SELECT ranking_visible FROM users WHERE id = ?').get(before.id).ranking_visible).toBe(0);

    // 同时修改两项 + 忽略未知字段。
    const both = await request(ctx.baseUrl, '/api/me', {
      method: 'PATCH',
      cookie: reg.cookie,
      body: { nickname: '改名', rankingVisible: true, extra: 'ignored' },
    });
    expect(both.status).toBe(200);
    expect(both.json.user).toMatchObject({ nickname: '改名', rankingVisible: true });
    expect(ctx.app.db.prepare('SELECT ranking_visible FROM users WHERE id = ?').get(before.id).ranking_visible).toBe(1);
  });

  it('未提供字段/字段非法/未认证/坏请求头 422/403', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const cases = [
      [{}, 422, 422, []],
      [{ foo: 1 }, 422, 422, []],
      [{ nickname: '' }, 422, 422, ['nickname']],
      [{ nickname: '一'.repeat(13) }, 422, 422, ['nickname']],
      [{ nickname: 'a\nb' }, 422, 422, ['nickname']],
      [{ nickname: 123 }, 422, 422, ['nickname']],
      [{ rankingVisible: 'yes' }, 422, 422, ['rankingVisible']],
      [{ rankingVisible: 1 }, 422, 422, ['rankingVisible']],
      [{ nickname: '', rankingVisible: 'x' }, 422, 422, ['nickname', 'rankingVisible']],
    ];
    for (const [body, _a, status, fields] of cases) {
      const res = await request(ctx.baseUrl, '/api/me', { method: 'PATCH', cookie: reg.cookie, body });
      const error = expectErrorEnvelope(expect, res, { status, code: 'VALIDATION_ERROR' });
      if (fields.length > 0) expect(Object.keys(error.fields).sort(), JSON.stringify(body)).toEqual([...fields].sort());
      else expect(error.fields).toBeUndefined();
    }
    const withXrw = await request(ctx.baseUrl, '/api/me', { method: 'PATCH', cookie: reg.cookie, body: { nickname: 'ok' } });
    expect(withXrw.status).toBe(200);

    const badHeader = await request(ctx.baseUrl, '/api/me', {
      method: 'PATCH',
      cookie: reg.cookie,
      body: { nickname: 'hack' },
      headers: { 'X-Requested-With': 'evil' },
    });
    expectErrorEnvelope(expect, badHeader, { status: 403, code: 'INVALID_REQUEST_HEADER' });
    const badType = await request(ctx.baseUrl, '/api/me', {
      method: 'PATCH',
      cookie: reg.cookie,
      body: JSON.stringify({ nickname: 'hack' }),
      json: false,
      headers: { 'Content-Type': 'text/plain' },
    });
    expectErrorEnvelope(expect, badType, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
    const unauth = await request(ctx.baseUrl, '/api/me', { method: 'PATCH', body: { nickname: 'hack' } });
    expectErrorEnvelope(expect, unauth, { status: 401, code: 'UNAUTHENTICATED' });
  });
});

describe('修改密码', () => {
  it('校验旧密码、校验新密码；成功后轮换 Cookie 并注销其他会话', async () => {
    const oldPassword = 'OldPass_123';
    const newPassword = 'NewPass_456';
    const reg = await registerUser(ctx.baseUrl, { password: oldPassword });
    const second = await loginUser(ctx.baseUrl, reg.username, oldPassword);
    expect(second.res.status).toBe(200);

    // 未认证。
    const unauth = await request(ctx.baseUrl, '/api/me/password', {
      method: 'POST',
      body: { currentPassword: oldPassword, newPassword },
    });
    expectErrorEnvelope(expect, unauth, { status: 401, code: 'UNAUTHENTICATED' });

    // 新密码非法 → 422。
    for (const [body, fields] of [
      [{ currentPassword: oldPassword, newPassword: 'short' }, ['newPassword']],
      [{ currentPassword: oldPassword, newPassword: 'x'.repeat(129) }, ['newPassword']],
      [{ newPassword }, ['currentPassword']],
      [{ currentPassword: '', newPassword }, ['currentPassword']],
      [{ currentPassword: oldPassword, newPassword: 12345678 }, ['newPassword']],
    ]) {
      const res = await request(ctx.baseUrl, '/api/me/password', { method: 'POST', cookie: reg.cookie, body });
      const error = expectErrorEnvelope(expect, res, { status: 422, code: 'VALIDATION_ERROR' });
      expect(Object.keys(error.fields).sort(), JSON.stringify(body)).toEqual([...fields].sort());
    }

    // 旧密码错误 → 403 INVALID_PASSWORD，原密码与会话不受影响。
    const wrong = await request(ctx.baseUrl, '/api/me/password', {
      method: 'POST',
      cookie: reg.cookie,
      body: { currentPassword: 'WrongPass_789', newPassword },
    });
    expectErrorEnvelope(expect, wrong, { status: 403, code: 'INVALID_PASSWORD' });
    expect(wrong.setCookies.length).toBe(0);
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie })).status).toBe(200);
    expect((await loginUser(ctx.baseUrl, reg.username, oldPassword)).res.status).toBe(200);

    // 成功改密：204 + 新 Cookie；旧 Cookie（含另一设备）全部失效。
    const changed = await request(ctx.baseUrl, '/api/me/password', {
      method: 'POST',
      cookie: reg.cookie,
      body: { currentPassword: oldPassword, newPassword },
    });
    expect(changed.status).toBe(204);
    expect(changed.text).toBe('');
    const rotated = sessionCookie(changed);
    expect(rotated).toBeTruthy();
    expect(rotated.value).not.toBe(reg.token);
    expect(rotated.value).not.toBe(second.token);
    expect(rotated.attrs.httponly).toBe('');
    expect(rotated.attrs.samesite).toBe('Lax');
    expect(rotated.attrs.path).toBe('/');
    expect(rotated.attrs['max-age']).toBe('2592000');

    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', reg.user.id)).toBe(1);
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie })).status).toBe(401);
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: second.cookie })).status).toBe(401);
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: cookieFor(rotated.value) })).status).toBe(200);

    // 旧密码失效、新密码可登录。
    expect((await loginUser(ctx.baseUrl, reg.username, oldPassword)).res.status).toBe(401);
    expect((await loginUser(ctx.baseUrl, reg.username, newPassword)).res.status).toBe(200);

    // 数据库只存新密码哈希，且不等于旧哈希。
    const row = ctx.app.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(reg.user.id);
    expect(row.password_hash).toMatch(SCRYPT_HASH_PATTERN);
    expect(row.password_hash).not.toContain(newPassword);
  });
});

describe('注销账号', () => {
  it('验密码；成功后级联删除用户/会话/存档/单关记录、清 Cookie、从榜单消失、可重新注册同名', async () => {
    const password = 'DeletePass_123';
    const reg = await registerUser(ctx.baseUrl, { password, nickname: '注销测试者' });
    const save = saveFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 70 });
    expect((await putSave(ctx.baseUrl, reg.cookie, save)).status).toBe(200);
    const userId = reg.user.id;

    // 删除前：榜单可见（总榜 + 单关榜）且单关记录已建立。
    const overallBefore = await request(ctx.baseUrl, '/api/rankings/overall');
    expect(overallBefore.json.rows.some((row) => row.nickname === '注销测试者')).toBe(true);
    const levelBefore = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`);
    expect(levelBefore.json.rows.some((row) => row.nickname === '注销测试者')).toBe(true);
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', userId)).toBe(2);

    // 未认证 / 缺字段 / 密码错误。
    const unauth = await request(ctx.baseUrl, '/api/me/delete', { method: 'POST', body: { password } });
    expectErrorEnvelope(expect, unauth, { status: 401, code: 'UNAUTHENTICATED' });
    const missing = await request(ctx.baseUrl, '/api/me/delete', { method: 'POST', cookie: reg.cookie, body: {} });
    expectErrorEnvelope(expect, missing, { status: 422, code: 'VALIDATION_ERROR' });
    const wrong = await request(ctx.baseUrl, '/api/me/delete', {
      method: 'POST',
      cookie: reg.cookie,
      body: { password: 'WrongPass_999' },
    });
    expectErrorEnvelope(expect, wrong, { status: 403, code: 'INVALID_PASSWORD' });
    expect(wrong.setCookies.length).toBe(0);
    // 账号仍在、会话仍有效、数据未被删。
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM users WHERE id = ?', userId)).toBe(1);
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie })).status).toBe(200);
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM saves WHERE user_id = ?', userId)).toBe(1);
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', userId)).toBe(2);

    // 正确密码 → 204 + 清 Cookie。
    const deleted = await request(ctx.baseUrl, '/api/me/delete', {
      method: 'POST',
      cookie: reg.cookie,
      body: { password },
    });
    expect(deleted.status).toBe(204);
    expect(deleted.text).toBe('');
    const clear = sessionCookie(deleted);
    expect(clear).toBeTruthy();
    expect(clear.attrs['max-age']).toBe('0');
    expect(clear.attrs.httponly).toBe('');

    // 级联清理。
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM users WHERE id = ?', userId)).toBe(0);
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', userId)).toBe(0);
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM saves WHERE user_id = ?', userId)).toBe(0);
    expect(dbCount(ctx, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', userId)).toBe(0);

    // 旧会话/旧密码失效；榜单消失。
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie })).status).toBe(401);
    expect((await loginUser(ctx.baseUrl, reg.username, password)).res.status).toBe(401);
    const overallAfter = await request(ctx.baseUrl, '/api/rankings/overall');
    expect(overallAfter.json.rows.some((row) => row.nickname === '注销测试者')).toBe(false);
    const levelAfter = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`);
    expect(levelAfter.json.rows.some((row) => row.nickname === '注销测试者')).toBe(false);

    // 用户名释放，可重新注册（新 id）。
    const again = await registerUser(ctx.baseUrl, { username: reg.username, password: 'NewLife_123' });
    expect(again.res.status).toBe(201);
    expect(again.user.id).not.toBe(userId);
    expect(again.user.username).toBe(reg.username);
  });
});

describe('Cookie Secure（环境变量 XIXING_COOKIE_SECURE=1）', () => {
  it('设置后会话 Cookie 与清除 Cookie 均带 Secure', async () => {
    const previous = process.env.XIXING_COOKIE_SECURE;
    process.env.XIXING_COOKIE_SECURE = '1';
    let secureCtx;
    try {
      secureCtx = await startTestServer();
      const reg = await registerUser(secureCtx.baseUrl);
      const setCookie = sessionCookie(reg.res);
      expect(setCookie.attrs.secure).toBe('');
      expect(setCookie.attrs.httponly).toBe('');
      expect(setCookie.attrs.samesite).toBe('Lax');
      const out = await request(secureCtx.baseUrl, '/api/auth/logout', { method: 'POST', cookie: reg.cookie });
      expect(sessionCookie(out).attrs.secure).toBe('');
    } finally {
      if (secureCtx) await secureCtx.close();
      if (previous === undefined) delete process.env.XIXING_COOKIE_SECURE;
      else process.env.XIXING_COOKIE_SECURE = previous;
    }
  });
});
