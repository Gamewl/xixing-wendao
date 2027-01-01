/**
 * HTTP 安全与传输层测试：自定义头、Content-Type、JSON、64KiB 限制（含 chunked）、方法/路由、
 * 无 CORS、错误形状/隐私、/health、静态资源（含 gzip/路径穿越/缺失 dist）、真机测试台挂载项。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  expectErrorEnvelope,
  loginUser,
  makeTempDir,
  putSave,
  rawRequest,
  registerUser,
  request,
  saveFromClears,
  startTestServer,
  uniqueUsername,
} from './helpers.mjs';

let ctx;

beforeAll(async () => {
  ctx = await startTestServer();
});

afterAll(async () => {
  await ctx.close();
});

function registerBodyWithSize(username, targetBytes) {
  const base = { username, nickname: '大小限制', password: 'SizePass_123', pad: '' };
  const baseLength = Buffer.byteLength(JSON.stringify(base), 'utf8');
  if (targetBytes < baseLength) throw new Error('目标体积过小');
  return JSON.stringify({ ...base, pad: 'x'.repeat(targetBytes - baseLength) });
}

describe('API 安全请求头与 Content-Type', () => {
  it('所有非 GET/HEAD 的 /api 请求必须带 X-Requested-With: xixing-wendao，否则 403 且无副作用', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const save = saveFromClears([[1, '基础', 5]]);
    const cases = [
      ['POST', '/api/auth/register', { username: uniqueUsername('xrw'), nickname: '无头', password: 'Header_123' }, undefined],
      ['POST', '/api/auth/login', { username: reg.username, password: reg.password }, undefined],
      ['POST', '/api/auth/logout', undefined, reg.cookie],
      ['PATCH', '/api/me', { nickname: '改名' }, reg.cookie],
      ['POST', '/api/me/password', { currentPassword: reg.password, newPassword: 'NewPass_123' }, reg.cookie],
      ['POST', '/api/me/delete', { password: reg.password }, reg.cookie],
      ['PUT', '/api/save', { save }, reg.cookie],
    ];
    for (const [method, pathname, body, cookie] of cases) {
      const missing = await request(ctx.baseUrl, pathname, { method, body, cookie, withXrw: false });
      expectErrorEnvelope(expect, missing, { status: 403, code: 'INVALID_REQUEST_HEADER' });
      const wrong = await request(ctx.baseUrl, pathname, { method, body, cookie, headers: { 'X-Requested-With': 'XMLHttpRequest' } });
      expectErrorEnvelope(expect, wrong, { status: 403, code: 'INVALID_REQUEST_HEADER' });
      expect(missing.setCookies.length).toBe(0);
      expect(wrong.setCookies.length).toBe(0);
    }
    // 无副作用：账号/会话/存档未受影响，未创建被拒绝的注册账号。
    expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie })).status).toBe(200);
    const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(session.json.revision).toBe(0);
    expect(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM saves WHERE user_id = ?').get(reg.user.id).c).toBe(1);
    expect(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM users WHERE username LIKE ?').get('xrw_%').c).toBe(0);

    // GET 接口不需要自定义头。
    expect((await request(ctx.baseUrl, '/api/rankings/overall')).status).toBe(200);
    expect((await request(ctx.baseUrl, '/api/rankings/level?nan=1&difficulty=' + encodeURIComponent('基础'))).status).toBe(200);
    expect((await request(ctx.baseUrl, '/api/auth/session')).status).toBe(401);
  });

  it('有请求体时 Content-Type 必须为 application/json（可带 charset），否则 415', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const creds = { username: reg.username, password: reg.password };
    const bodyText = JSON.stringify(creds);
    const wrongTypes = [
      ['text/plain', 'text/plain'],
      ['application/x-www-form-urlencoded', 'application/x-www-form-urlencoded'],
      ['application/json-patch+json', 'application/json-patch+json'],
      ['multipart/form-data; boundary=x', 'multipart/form-data; boundary=x'],
      ['空 Content-Type', ''],
    ];
    for (const [name, contentType] of wrongTypes) {
      const res = await request(ctx.baseUrl, '/api/auth/login', {
        method: 'POST',
        rawBody: bodyText,
        json: false,
        headers: contentType ? { 'Content-Type': contentType } : {},
      });
      expectErrorEnvelope(expect, res, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
      expect(res.setCookies.length, name).toBe(0);
    }
    // 缺少 Content-Type（Buffer body 不会被 fetch 自动补头）→ 415。
    const missing = await request(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      rawBody: Buffer.from(bodyText, 'utf8'),
    });
    expectErrorEnvelope(expect, missing, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });

    // 合法变体：带 charset、大小写混合 → 到达业务处理（凭据错误返回 401，而不是 415）。
    for (const contentType of ['application/json; charset=utf-8', 'APPLICATION/JSON; Charset=UTF-8', 'Application/Json']) {
      const res = await request(ctx.baseUrl, '/api/auth/login', {
        method: 'POST',
        rawBody: bodyText,
        json: false,
        headers: { 'Content-Type': contentType },
      });
      expect(res.status, contentType).toBe(200);
    }
    // 无请求体时无需 Content-Type：POST logout 无 body 可以不带。
    const logout = await request(ctx.baseUrl, '/api/auth/logout', { method: 'POST', cookie: reg.cookie });
    expect(logout.status).toBe(204);
  });

  it('JSON 解析错误 400 INVALID_JSON；JSON 非对象 422；空请求体 422；错误不含堆栈/敏感信息', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const bad = await request(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      rawBody: '{"username": "x", ',
      json: false,
      headers: { 'Content-Type': 'application/json' },
    });
    const badError = expectErrorEnvelope(expect, bad, { status: 400, code: 'INVALID_JSON' });
    expect(badError.fields).toBeUndefined();
    expect(bad.text).not.toMatch(/SyntaxError|at JSON\.parse|node:internal/);

    for (const raw of ['[]', 'null', '"string"', '123', 'true']) {
      const res = await request(ctx.baseUrl, '/api/auth/login', {
        method: 'POST',
        rawBody: raw,
        json: false,
        headers: { 'Content-Type': 'application/json' },
      });
      expectErrorEnvelope(expect, res, { status: 422, code: 'VALIDATION_ERROR' });
    }
    // 有头有 Content-Type 但空 body → 422（不是 500）。
    const empty = await request(ctx.baseUrl, '/api/auth/login', {
      method: 'POST',
      rawBody: '',
      headers: { 'Content-Type': 'application/json' },
    });
    expectErrorEnvelope(expect, empty, { status: 422, code: 'VALIDATION_ERROR' });
    // 无 body 且无 Content-Type 的 POST（login）→ 422（不会因缺 CT 变 415）。
    const noBody = await request(ctx.baseUrl, '/api/auth/login', { method: 'POST' });
    expectErrorEnvelope(expect, noBody, { status: 422, code: 'VALIDATION_ERROR' });
    void reg;
  });
});

describe('请求体上限 64 KiB', () => {
  it('恰好 64 KiB 可注册成功（未知字段忽略）；64 KiB + 1 字节 → 413 且不创建账号', async () => {
    const before = Number(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c);
    const exactly = registerBodyWithSize(uniqueUsername('sizeok'), 64 * 1024);
    expect(Buffer.byteLength(exactly, 'utf8')).toBe(65536);
    const ok = await request(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      rawBody: exactly,
      json: false,
      headers: { 'Content-Type': 'application/json' },
    });
    expect(ok.status).toBe(201);
    expect(ok.json.user.nickname).toBe('大小限制');
    expect(Number(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c)).toBe(before + 1);

    const tooBig = registerBodyWithSize(uniqueUsername('sizebig'), 64 * 1024 + 1);
    expect(Buffer.byteLength(tooBig, 'utf8')).toBe(65537);
    const rejected = await request(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      rawBody: tooBig,
      json: false,
      headers: { 'Content-Type': 'application/json' },
    });
    expectErrorEnvelope(expect, rejected, { status: 413, code: 'PAYLOAD_TOO_LARGE' });
    expect(rejected.setCookies.length).toBe(0);
    expect(Number(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM users').get().c)).toBe(before + 1);

    // 服务仍健康。
    expect((await request(ctx.baseUrl, '/health')).status).toBe(200);
  });

  it('chunked 传输（无 Content-Length）超过上限同样 413', async () => {
    const base = { username: 'chunked_user', nickname: '分块', password: 'Chunk_12345', pad: '' };
    const baseLength = Buffer.byteLength(JSON.stringify(base), 'utf8');
    const payload = Buffer.from(JSON.stringify({ ...base, pad: 'y'.repeat(70 * 1024 - baseLength) }), 'utf8');
    const chunks = [];
    for (let offset = 0; offset < payload.length; offset += 4096) chunks.push(payload.subarray(offset, offset + 4096));
    const res = await rawRequest(ctx.baseUrl, '/api/auth/register', {
      method: 'POST',
      headers: { 'X-Requested-With': 'xixing-wendao', 'Content-Type': 'application/json' },
      chunks,
    });
    expect(res.status).toBe(413);
    expect(res.json?.error?.code).toBe('PAYLOAD_TOO_LARGE');
    expect(typeof res.json.error.message).toBe('string');
    expect(res.headers['content-type']).toContain('application/json');
    expect(ctx.app.db.prepare('SELECT COUNT(*) AS c FROM users WHERE username = ?').get('chunked_user').c).toBe(0);
    expect((await request(ctx.baseUrl, '/health')).status).toBe(200);
  });
});

describe('路由与方法', () => {
  it('已知路径方法不匹配 → 405 JSON + Allow；未知路径 → 404 JSON；OPTIONS 无 CORS', async () => {
    const cases = [
      ['GET', '/api/auth/login', 'POST'],
      ['GET', '/api/auth/register', 'POST'],
      ['GET', '/api/auth/logout', 'POST'],
      ['PUT', '/api/auth/session', 'GET, HEAD'],
      ['PATCH', '/api/auth/session', 'GET, HEAD'],
      ['DELETE', '/api/me', 'PATCH'],
      ['GET', '/api/me', 'PATCH'],
      ['GET', '/api/me/password', 'POST'],
      ['PUT', '/api/me/delete', 'POST'],
      ['DELETE', '/api/save', 'PUT'],
      ['GET', '/api/save', 'PUT'],
      ['POST', '/api/rankings/overall', 'GET, HEAD'],
      ['DELETE', '/api/rankings/level', 'GET, HEAD'],
      ['OPTIONS', '/api/auth/login', 'POST'],
      ['OPTIONS', '/api/save', 'PUT'],
    ];
    for (const [method, pathname, allow] of cases) {
      const res = await request(ctx.baseUrl, pathname, { method, withXrw: true });
      const error = expectErrorEnvelope(expect, res, { status: 405, code: 'METHOD_NOT_ALLOWED' });
      expect(error.fields).toBeUndefined();
      expect(res.headers.get('allow'), `${method} ${pathname}`).toBe(allow);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
      expect(res.headers.get('access-control-allow-methods')).toBeNull();
      expect(res.setCookies.length).toBe(0);
    }
    for (const [method, pathname] of [
      ['GET', '/api'],
      ['GET', '/api/'],
      ['GET', '/api/nope'],
      ['POST', '/api/nope'],
      ['GET', '/api/rankings/level/extra'],
      ['GET', '/api/auth/login/'],
      ['GET', '/api/save/'],
    ]) {
      const res = await request(ctx.baseUrl, pathname, { method, body: method === 'POST' ? { a: 1 } : undefined });
      expectErrorEnvelope(expect, res, { status: 404, code: 'NOT_FOUND' });
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('HEAD 支持：API GET 与 /health 返回同头无响应体；非 API 路由沿用 GET/HEAD 与 405 文本', async () => {
    for (const pathname of ['/api/rankings/overall', '/health']) {
      const get = await request(ctx.baseUrl, pathname);
      const head = await request(ctx.baseUrl, pathname, { method: 'HEAD' });
      expect(get.status, pathname).toBe(200);
      expect(head.status, pathname).toBe(200);
      expect(head.text, pathname).toBe('');
      expect(head.headers.get('content-type'), pathname).toBe(get.headers.get('content-type'));
      expect(head.headers.get('cache-control'), pathname).toBe('no-store');
    }
    const levelHead = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`, { method: 'HEAD' });
    expect(levelHead.status).toBe(200);
    expect(levelHead.text).toBe('');

    // 非 API：POST /health → 405 纯文本 + Allow（保留真机服务旧行为）。
    const postHealth = await request(ctx.baseUrl, '/health', { method: 'POST', withXrw: false });
    expect(postHealth.status).toBe(405);
    expect(postHealth.headers.get('content-type')).toContain('text/plain');
    expect(postHealth.headers.get('allow')).toBe('GET, HEAD');
    expect(postHealth.text).toBe('Method Not Allowed');
    const deleteRoot = await request(ctx.baseUrl, '/', { method: 'DELETE' });
    expect(deleteRoot.status).toBe(405);
    expect(deleteRoot.headers.get('allow')).toBe('GET, HEAD');
  });

  it('所有 API 响应带 no-store/nosniff，且从不设置 CORS 放行头', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const login = await loginUser(ctx.baseUrl, reg.username, reg.password);
    const save = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 5]]));
    const responses = [
      login.res,
      save,
      await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie }),
      await request(ctx.baseUrl, '/api/rankings/overall', { cookie: reg.cookie }),
      await request(ctx.baseUrl, '/api/rankings/overall?page=0'),
      await request(ctx.baseUrl, '/api/nope'),
      await request(ctx.baseUrl, '/api/auth/login', { method: 'POST', body: { username: reg.username, password: 'Wrong_12345' } }),
    ];
    for (const res of responses) {
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      for (const name of res.headers.keys()) {
        expect(name.toLowerCase().startsWith('access-control-')).toBe(false);
      }
    }
  });
});

describe('隐私与错误响应', () => {
  it('排行榜/me 不返回 username、id、令牌或密码；仅本人资料接口出现 username', async () => {
    const username = 'privacy_user_xyz';
    const nickname = '公开昵称XYZ';
    const password = 'Privacy_123';
    const reg = await registerUser(ctx.baseUrl, { username, nickname, password });
    expect((await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 5]]))).status).toBe(200);
    const levels = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`, { cookie: reg.cookie });
    const overall = await request(ctx.baseUrl, '/api/rankings/overall', { cookie: reg.cookie });
    for (const res of [levels, overall]) {
      expect(res.status).toBe(200);
      expect(res.text).toContain(nickname);
      expect(res.text).not.toContain(username);
      expect(res.text).not.toContain(reg.user.id);
      expect(res.text).not.toContain(reg.token);
      expect(res.text).not.toContain(password);
      expect(res.text).not.toMatch(/password_hash|passwordHash|scrypt\$|xixing_session=/);
      expect(res.json.me?.isSelf).toBe(true);
      expect(res.json.me).not.toHaveProperty('username');
      expect(res.json.me).not.toHaveProperty('id');
      expect(res.setCookies.length).toBe(0);
      for (const row of res.json.rows) {
        expect(row).not.toHaveProperty('username');
        expect(row).not.toHaveProperty('id');
      }
    }
    // 本人资料/会话接口包含 username（仅本人）。
    const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(session.json.user.username).toBe(username);
    const patch = await request(ctx.baseUrl, '/api/me', { method: 'PATCH', cookie: reg.cookie, body: { nickname: '公开昵称XYZ2' } });
    expect(patch.json.user.username).toBe(username);
    // 会话 Cookie 的属性正确（再次核对）。
    const setCookie = reg.res.setCookies.find((entry) => entry.startsWith('xixing_session='));
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=2592000');
    expect(setCookie).not.toContain('Secure');
  });

  it('登录失败、重复用户名、非法输入与未认证的错误响应不含密码/哈希/令牌/用户名', async () => {
    const reg = await registerUser(ctx.baseUrl, { password: 'SecretPass_123' });
    const unknownName = uniqueUsername('nobody');
    const probes = [];
    probes.push(await request(ctx.baseUrl, '/api/auth/login', { method: 'POST', body: { username: reg.username, password: 'WrongPass_999' } }));
    probes.push(await request(ctx.baseUrl, '/api/auth/login', { method: 'POST', body: { username: unknownName, password: 'WrongPass_999' } }));
    probes.push(await request(ctx.baseUrl, '/api/auth/register', { method: 'POST', body: { username: reg.username.toUpperCase(), nickname: '重名', password: 'SecretPass_123' } }));
    probes.push(await request(ctx.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'x', nickname: 'a\nb', password: 'short' } }));
    probes.push(await request(ctx.baseUrl, '/api/auth/session'));
    probes.push(await request(ctx.baseUrl, '/api/save', { method: 'PUT', body: { save: { schemaVersion: 3, exp: -1 } } }));
    probes.push(await request(ctx.baseUrl, '/api/auth/login', { method: 'POST', rawBody: '{"username":"a"', json: false, headers: { 'Content-Type': 'application/json' } }));
    const expected = [
      [401, 'INVALID_CREDENTIALS'],
      [401, 'INVALID_CREDENTIALS'],
      [409, 'USERNAME_TAKEN'],
      [422, 'VALIDATION_ERROR'],
      [401, 'UNAUTHENTICATED'],
      [401, 'UNAUTHENTICATED'],
      [400, 'INVALID_JSON'],
    ];
    probes.forEach((res, index) => {
      const error = expectErrorEnvelope(expect, res, { status: expected[index][0], code: expected[index][1] });
      expect(res.text).not.toContain('SecretPass_123');
      expect(res.text).not.toContain('WrongPass_999');
      expect(res.text).not.toContain(reg.token);
      expect(res.text).not.toContain(unknownName);
      if (index === 0 || index === 1) {
        expect(error.fields).toBeUndefined();
        expect(res.text).not.toContain(reg.username);
      }
      expect(res.text).not.toMatch(/scrypt\$|password_hash|passwordHash|xixing_session=/);
    });
  });
});

describe('/health', () => {
  it('无需认证、无敏感字段、包含账号/存档版本信息与原有字段名', async () => {
    const res = await request(ctx.baseUrl, '/health', { withXrw: false });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.json).toMatchObject({
      ok: true,
      app: 'xixing-wendao',
      accounts: true,
      userSchemaVersion: 1,
      saveKey: 'xixing_wendao_save_v1',
      saveSchemaVersion: 4,
      port: ctx.port,
      mode: 'production',
    });
    expect(typeof res.json.version).toBe('string');
    expect(res.json.node).toBe(process.version);
    expect(res.text).not.toMatch(/password|token|cookie|scrypt|secret/i);
    expect(res.setCookies.length).toBe(0);
  });
});

describe('静态资源与真机测试台挂载', () => {
  async function withStaticApp(fn) {
    const parent = makeTempDir('xixing-static-');
    const staticDir = path.join(parent, 'dist');
    fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><body>静态首页标记 INDEX_MARKER</body></html>', 'utf8');
    fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log("STATIC_JS_MARKER");', 'utf8');
    fs.writeFileSync(path.join(staticDir, 'data.json'), '{"hello":"世界","marker":"STATIC_JSON_MARKER"}', 'utf8');
    fs.writeFileSync(path.join(parent, 'secret.txt'), 'TOP_SECRET_OUTSIDE_STATIC', 'utf8');
    const app = await startTestServer({ appOptions: { staticDir, mode: 'production' } });
    try {
      await fn({ app, parent, staticDir });
    } finally {
      await app.close();
      fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }

  it('静态 dist：MIME、no-store、nosniff、gzip、HEAD、404、路径穿越 403、非 GET 405', async () => {
    await withStaticApp(async ({ app, parent }) => {
      const index = await request(app.baseUrl, '/');
      expect(index.status).toBe(200);
      expect(index.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(index.headers.get('cache-control')).toBe('no-store');
      expect(index.headers.get('x-content-type-options')).toBe('nosniff');
      expect(index.headers.get('referrer-policy')).toBe('no-referrer');
      expect(index.text).toContain('INDEX_MARKER');

      const js = await request(app.baseUrl, '/assets/app.js');
      expect(js.status).toBe(200);
      expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(js.text).toContain('STATIC_JS_MARKER');

      const json = await request(app.baseUrl, '/data.json');
      expect(json.status).toBe(200);
      expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8');
      expect(json.json).toEqual({ hello: '世界', marker: 'STATIC_JSON_MARKER' });

      // gzip：请求带 Accept-Encoding: gzip，响应为 gzip 且解压后内容正确。
      const gz = await rawRequest(app.baseUrl, '/assets/app.js', { headers: { 'Accept-Encoding': 'gzip' } });
      expect(gz.status).toBe(200);
      expect(gz.headers['content-encoding']).toBe('gzip');
      expect(gz.headers.vary).toBe('Accept-Encoding');
      expect(zlib.gunzipSync(gz.buffer).toString('utf8')).toContain('STATIC_JS_MARKER');

      // 用原始 http 请求验证 HEAD（不带 Accept-Encoding，避免 gzip 导致 Content-Length 为压缩后长度）。
      const head = await rawRequest(app.baseUrl, '/', { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.buffer.length).toBe(0);
      expect(head.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(head.headers['content-length']).toBe(String(Buffer.byteLength(index.text, 'utf8')));

      const missing = await request(app.baseUrl, '/missing.js');
      expect(missing.status).toBe(404);
      expect(missing.headers.get('content-type')).toContain('text/plain');
      expect(missing.text).toBe('Not Found');
      expect((await request(app.baseUrl, '/test')).status).toBe(404); // 正式模式不暴露测试台

      // 路径穿越（%2f 编码，避免被 fetch/URL 规范化）：解析后越出静态目录 → 403，绝不泄露外部文件。
      for (const evilPath of ['/..%2fsecret.txt', '/assets/..%2f..%2fsecret.txt', '/%2e%2e%2fsecret.txt']) {
        const res = await rawRequest(app.baseUrl, evilPath);
        expect(res.status, evilPath).toBe(403);
        expect(res.text).not.toContain('TOP_SECRET_OUTSIDE_STATIC');
      }
      expect(fs.existsSync(path.join(parent, 'secret.txt'))).toBe(true);

      const post = await request(app.baseUrl, '/', { method: 'POST', body: { a: 1 } });
      expect(post.status).toBe(405);
      expect(post.headers.get('content-type')).toContain('text/plain');
      expect(post.headers.get('allow')).toBe('GET, HEAD');

      // 同一服务上的 API 正常。
      expect((await request(app.baseUrl, '/api/rankings/overall')).status).toBe(200);
    });
  });

  it('dist 不存在（staticDir=null）：API 仍可用，静态请求 404 + 构建提示', async () => {
    const app = await startTestServer({ appOptions: { staticDir: null } });
    try {
      expect((await request(app.baseUrl, '/health')).status).toBe(200);
      expect((await request(app.baseUrl, '/api/rankings/overall')).status).toBe(200);
      const reg = await registerUser(app.baseUrl);
      expect(reg.res.status).toBe(201);
      for (const pathname of ['/', '/index.html', '/test', '/whatever.js']) {
        const res = await request(app.baseUrl, pathname);
        expect(res.status, pathname).toBe(404);
        expect(res.headers.get('content-type')).toContain('text/plain');
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.text).toContain('npm run build');
      }
    } finally {
      await app.close();
    }
  });

  it('真机模式挂载：/test、/qr.png、/qr-portal.png、旧 /health 字段全部保留并增补 accounts/userSchemaVersion', async () => {
    const staticDir = makeTempDir('xixing-device-');
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<html><body>DEVICE_INDEX</body></html>', 'utf8');
    const portalHtml = '<!doctype html><html><body>真机测试台 PORTAL_MARKER</body></html>';
    const qrGame = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const qrPortal = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
    const builtAt = '2026-01-01T00:00:00.000Z';
    const healthExtras = {
      audioSettingsKey: 'xixing_wendao_audio_settings_v1',
      builtAt,
      portalLoadedAt: '2026-01-01T00:00:01.000Z',
      portalBytes: 1234,
      portalPresetCount: 8,
      portalChecklistCount: 22,
      guide: 'docs/15_横屏回合制真机测试指南.md',
      gameUrl: 'http://192.168.1.5:8080/',
      portalUrl: 'http://192.168.1.5:8080/test',
      localGameUrl: 'http://127.0.0.1:8080/',
      localPortalUrl: 'http://127.0.0.1:8080/test',
      lanUrls: [{ name: 'Wi-Fi', address: '192.168.1.5', gameUrl: 'http://192.168.1.5:8080/', portalUrl: 'http://192.168.1.5:8080/test' }],
    };
    const app = await startTestServer({
      appOptions: { staticDir, mode: 'device-test', portal: { html: portalHtml, qrGame, qrPortal }, healthExtras },
    });
    try {
      const health = await request(app.baseUrl, '/health');
      expect(health.status).toBe(200);
      expect(health.json).toMatchObject({
        ok: true,
        app: 'xixing-wendao',
        mode: 'device-test',
        version: expect.any(String),
        saveKey: 'xixing_wendao_save_v1',
        saveSchemaVersion: 4,
        accounts: true,
        userSchemaVersion: 1,
        port: app.port,
        node: process.version,
        ...healthExtras,
      });
      expect(Array.isArray(health.json.lanUrls)).toBe(true);
      expect(health.json.lanUrls[0]).toMatchObject({ name: 'Wi-Fi', address: '192.168.1.5' });

      for (const pathname of ['/test', '/test/']) {
        const page = await request(app.baseUrl, pathname);
        expect(page.status, pathname).toBe(200);
        expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
        expect(page.headers.get('cache-control')).toBe('no-store');
        expect(page.text).toContain('PORTAL_MARKER');
      }
      const qr1 = await rawRequest(app.baseUrl, '/qr.png');
      expect(qr1.status).toBe(200);
      expect(qr1.headers['content-type']).toBe('image/png');
      expect(qr1.headers['cache-control']).toBe('no-store');
      expect(Buffer.compare(qr1.buffer, qrGame)).toBe(0);
      const qr2 = await rawRequest(app.baseUrl, '/qr-portal.png');
      expect(qr2.status).toBe(200);
      expect(Buffer.compare(qr2.buffer, qrPortal)).toBe(0);
      const qrHead = await rawRequest(app.baseUrl, '/qr.png', { method: 'HEAD' });
      expect(qrHead.status).toBe(200);
      expect(qrHead.buffer.length).toBe(0);
      expect(qrHead.headers['content-type']).toBe('image/png');

      // 另有账号 API 与静态首页。
      expect((await request(app.baseUrl, '/')).text).toContain('DEVICE_INDEX');
      const reg = await registerUser(app.baseUrl);
      expect(reg.res.status).toBe(201);
      expect((await request(app.baseUrl, '/api/rankings/overall')).status).toBe(200);
    } finally {
      await app.close();
      fs.rmSync(staticDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
