/**
 * 持久化与数据库结构测试：PRAGMA、表结构/外键、关闭重开数据仍在、双实例共享同一 SQLite 并发、
 * 账号删除级联（API 删除 + 外键 ON DELETE CASCADE）及删除后从榜单消失。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../server/app.mjs';
import {
  HIGH_RATE_LIMITS,
  expectErrorEnvelope,
  loginUser,
  makeTempDir,
  putSave,
  registerUser,
  request,
  saveFromClears,
  startTestServer,
  uniqueUsername,
} from './helpers.mjs';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

function iso(ms) {
  return new Date(ms).toISOString();
}

function columns(app, table) {
  return app.db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => ({ name: row.name, type: row.type, notnull: row.notnull, dflt_value: row.dflt_value, pk: row.pk }));
}

function foreignKeys(app, table) {
  return app.db
    .prepare(`PRAGMA foreign_key_list(${table})`)
    .all()
    .map((row) => ({ table: row.table, from: row.from, to: row.to, on_delete: row.on_delete }));
}

function count(app, sql, ...params) {
  return Number(Object.values(app.db.prepare(sql).get(...params))[0]);
}

describe('SQLite 结构与 PRAGMA', () => {
  it('user_version=1、WAL、foreign_keys=ON、busy_timeout；四张表字段/主键/外键/默认值符合契约', async () => {
    const ctx = await startTestServer();
    try {
      const { app } = ctx;
      expect(app.db.prepare('PRAGMA user_version').get().user_version).toBe(1);
      expect(app.db.prepare('PRAGMA journal_mode').get().journal_mode).toBe('wal');
      expect(app.db.prepare('PRAGMA foreign_keys').get().foreign_keys).toBe(1);
      expect(app.db.prepare('PRAGMA busy_timeout').get().timeout).toBe(5000);

      const tables = app.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((row) => row.name);
      expect(tables).toEqual(['level_records', 'saves', 'sessions', 'users']);

      expect(columns(app, 'users')).toEqual([
        { name: 'id', type: 'TEXT', notnull: 0, dflt_value: null, pk: 1 },
        { name: 'username', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'username_ci', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'nickname', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'password_hash', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'ranking_visible', type: 'INTEGER', notnull: 1, dflt_value: '1', pk: 0 },
        { name: 'created_at', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'updated_at', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
      ]);
      expect(columns(app, 'sessions')).toEqual([
        { name: 'token_hash', type: 'TEXT', notnull: 0, dflt_value: null, pk: 1 },
        { name: 'user_id', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'created_at', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'expires_at', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
      ]);
      expect(columns(app, 'saves')).toEqual([
        { name: 'user_id', type: 'TEXT', notnull: 0, dflt_value: null, pk: 1 },
        { name: 'save_json', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'revision', type: 'INTEGER', notnull: 1, dflt_value: '0', pk: 0 },
        { name: 'updated_at', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
      ]);
      expect(columns(app, 'level_records')).toEqual([
        { name: 'user_id', type: 'TEXT', notnull: 1, dflt_value: null, pk: 1 },
        { name: 'nan', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 2 },
        { name: 'difficulty', type: 'TEXT', notnull: 1, dflt_value: null, pk: 3 },
        { name: 'stars', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
        { name: 'achieved_at', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
      ]);

      expect(foreignKeys(app, 'sessions')).toEqual([{ table: 'users', from: 'user_id', to: 'id', on_delete: 'CASCADE' }]);
      expect(foreignKeys(app, 'saves')).toEqual([{ table: 'users', from: 'user_id', to: 'id', on_delete: 'CASCADE' }]);
      expect(foreignKeys(app, 'level_records')).toEqual([{ table: 'users', from: 'user_id', to: 'id', on_delete: 'CASCADE' }]);

      // 外键级联：直接删除 users 行，sessions/saves/level_records 自动清空。
      const reg = await registerUser(ctx.baseUrl);
      expect((await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 5]]))).status).toBe(200);
      expect(count(app, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', reg.user.id)).toBe(1);
      app.db.prepare('DELETE FROM users WHERE id = ?').run(reg.user.id);
      expect(count(app, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', reg.user.id)).toBe(0);
      expect(count(app, 'SELECT COUNT(*) AS c FROM saves WHERE user_id = ?', reg.user.id)).toBe(0);
      expect(count(app, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', reg.user.id)).toBe(0);
    } finally {
      await ctx.close();
    }
  });
});

describe('重启后数据仍在', () => {
  it('关闭服务重开同一数据库：会话 Cookie、云存档、revision、单关时间、榜单全部保留', async () => {
    const ctx = await startTestServer({ clock: true, clockStart: T0 });
    try {
      const username = 'persist_user';
      const password = 'Persist_123';
      const reg = await registerUser(ctx.baseUrl, { username, nickname: '持久测试', password });
      ctx.setNow(T0 + 1000);
      const save = saveFromClears([[1, '基础', 5], [1, '困难', 4], [2, '基础', 3]], { exp: 260, inventory: { lingshi: 7, jingwen: 2 } });
      const put = await putSave(ctx.baseUrl, reg.cookie, save);
      expect(put.status).toBe(200);
      expect(put.json.revision).toBe(1);
      const savedSnapshot = put.json.save;

      ctx.setNow(T0 + 2000);
      const overallBefore = await request(ctx.baseUrl, '/api/rankings/overall', { cookie: reg.cookie });
      ctx.setNow(T0 + 3000);
      const levelBefore = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`, { cookie: reg.cookie });
      expect(levelBefore.json.me).toEqual({ rank: 1, nickname: '持久测试', stars: 5, achievedAt: iso(T0 + 1000), isSelf: true });

      // 关闭并重开（同一数据库文件、全新连接与 HTTP 服务）。
      await ctx.restart();
      expect(ctx.app.db.prepare('PRAGMA user_version').get().user_version).toBe(1);
      expect(ctx.app.db.prepare('PRAGMA journal_mode').get().journal_mode).toBe('wal');
      expect(ctx.app.db.prepare('PRAGMA foreign_keys').get().foreign_keys).toBe(1);

      // 原 Cookie 仍有效（会话持久化）。
      ctx.setNow(T0 + 4000);
      const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
      expect(session.status).toBe(200);
      expect(session.json.user).toMatchObject({ id: reg.user.id, username, nickname: '持久测试' });
      expect(session.json.save).toEqual(savedSnapshot);
      expect(session.json.revision).toBe(1);
      expect(session.json.syncedAt).toBe(iso(T0 + 4000));

      // 重新登录同样拿到云存档。
      const login = await loginUser(ctx.baseUrl, username, password);
      expect(login.res.status).toBe(200);
      expect(login.save).toEqual(savedSnapshot);
      expect(login.revision).toBe(1);
      expect(login.token).not.toBe(reg.token); // 新会话，旧会话仍有效

      // 榜单数据（含 achievedAt）保留，顺序一致。
      ctx.setNow(T0 + 5000);
      const overallAfter = await request(ctx.baseUrl, '/api/rankings/overall', { cookie: reg.cookie });
      expect(overallAfter.json.total).toBe(overallBefore.json.total);
      expect(overallAfter.json.rows).toEqual(overallBefore.json.rows);
      expect(overallAfter.json.me).toEqual(overallBefore.json.me);
      expect(overallAfter.json.generatedAt).toBe(iso(T0 + 5000));
      const levelAfter = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`, { cookie: reg.cookie });
      expect(levelAfter.json.rows).toEqual(levelBefore.json.rows);
      expect(levelAfter.json.me).toEqual(levelBefore.json.me);
      expect(levelAfter.json.rows[0].achievedAt).toBe(iso(T0 + 1000));

      // 重启后继续写入：旧设备迟到不降进度；新进度 revision 递增。
      ctx.setNow(T0 + 6000);
      const stale = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 2]], { exp: 10 }));
      expect(stale.json.revision).toBe(1);
      expect(stale.json.save).toEqual(savedSnapshot);
      const next = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 5], [1, '困难', 5], [2, '基础', 3]], { exp: 300 }));
      expect(next.json.revision).toBe(2);
      expect(next.json.save.updatedAt).toBe(iso(T0 + 6000));
      expect(next.json.save.bestEval['1']).toEqual({ 基础: 5, 困难: 5 });
      expect(next.json.save.playerLevel).toBe(4);
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', reg.user.id)).toBe(3);
    } finally {
      await ctx.close();
    }
  });
});

describe('双实例共享同一 SQLite 文件（WAL + BEGIN IMMEDIATE）', () => {
  it('两个服务进程/实例并发接收 PUT：并集与最大值不丢，revision 按实际改变累加', async () => {
    const dir = makeTempDir('xixing-two-apps-');
    const dbPath = path.join(dir, 'shared.sqlite');
    let clock = T0 + 10000;
    const make = async () => {
      const app = createApp({
        dbPath,
        staticDir: null,
        host: '127.0.0.1',
        port: 0,
        logger: null,
        rateLimits: HIGH_RATE_LIMITS,
        now: () => clock,
      });
      await app.listen();
      return app;
    };
    let appA;
    let appB;
    try {
      appA = await make();
      appB = await make();
      const reg = await registerUser(appA.baseUrl, { username: 'dual_user', password: 'DualPass_123' });
      expect(reg.res.status).toBe(201);
      const cookie = reg.cookie;

      // 12 个并发 PUT 交替发往两个服务实例，各自带不同关卡组合/经验/资源。
      const requests = Array.from({ length: 12 }, (_, index) => {
        const nan = index + 1;
        const baseUrl = index % 2 === 0 ? appA.baseUrl : appB.baseUrl;
        const save = saveFromClears([[nan, '基础', (index % 5) + 1]], {
          exp: nan * 10,
          inventory: { lingshi: nan, jingwen: nan * 2 },
        });
        return putSave(baseUrl, cookie, save);
      });
      const responses = await Promise.all(requests);
      for (const res of responses) expect(res.status, res.text).toBe(200);

      // 从另一个实例读取最终结果。
      const session = await request(appB.baseUrl, '/api/auth/session', { cookie });
      expect(session.status).toBe(200);
      expect(session.json.revision).toBe(12);
      expect(session.json.save.unlockedNan).toBe(13);
      expect(session.json.save.exp).toBe(120);
      expect(session.json.save.inventory).toEqual({ lingshi: 12, jingwen: 24 });
      for (let nan = 1; nan <= 12; nan += 1) {
        expect(session.json.save.cleared[String(nan)]).toEqual(['基础']);
        expect(session.json.save.bestEval[String(nan)].基础).toBe(((nan - 1) % 5) + 1);
      }
      expect(session.json.save.updatedAt).toBe(iso(clock));

      // 两个连接都看到一致的 DB 状态。
      expect(count(appA, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', reg.user.id)).toBe(12);
      expect(count(appB, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', reg.user.id)).toBe(12);
      const fromA = await request(appA.baseUrl, '/api/auth/session', { cookie });
      expect(fromA.json.save).toEqual(session.json.save);
      expect(fromA.json.revision).toBe(12);
    } finally {
      if (appA) await appA.close();
      if (appB) await appB.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});

describe('注销账号后从榜消失（并级联清理）', () => {
  it('删除账号后 users/sessions/saves/level_records 清零，总榜与单关榜立即移除，其他账号不受影响，重启后仍保持', async () => {
    const ctx = await startTestServer({ clock: true, clockStart: T0 + 100000 });
    try {
      const keep = await registerUser(ctx.baseUrl, { username: uniqueUsername('keep'), nickname: '保留者', password: 'KeepPass_123' });
      const gone = await registerUser(ctx.baseUrl, { username: uniqueUsername('gone'), nickname: '将注销者', password: 'GonePass_123' });
      ctx.setNow(T0 + 101000);
      expect((await putSave(ctx.baseUrl, keep.cookie, saveFromClears([[1, '基础', 4]]))).status).toBe(200);
      expect((await putSave(ctx.baseUrl, gone.cookie, saveFromClears([[1, '基础', 5], [1, '困难', 3]]))).status).toBe(200);

      const overallBefore = await request(ctx.baseUrl, '/api/rankings/overall');
      expect(overallBefore.json.rows.map((row) => row.nickname)).toContain('将注销者');
      const levelBefore = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`);
      expect(levelBefore.json.rows.map((row) => row.nickname)).toEqual(['将注销者', '保留者']);
      expect(levelBefore.json.total).toBe(2);

      const deleted = await request(ctx.baseUrl, '/api/me/delete', {
        method: 'POST',
        cookie: gone.cookie,
        body: { password: 'GonePass_123' },
      });
      expect(deleted.status).toBe(204);

      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM users WHERE id = ?', gone.user.id)).toBe(0);
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?', gone.user.id)).toBe(0);
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM saves WHERE user_id = ?', gone.user.id)).toBe(0);
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', gone.user.id)).toBe(0);
      // 保留者数据完好。
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM users WHERE id = ?', keep.user.id)).toBe(1);
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM saves WHERE user_id = ?', keep.user.id)).toBe(1);
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', keep.user.id)).toBe(1);

      ctx.setNow(T0 + 102000);
      const overallAfter = await request(ctx.baseUrl, '/api/rankings/overall', { cookie: gone.cookie });
      expect(overallAfter.json.rows.map((row) => row.nickname)).toEqual(['保留者']);
      expect(overallAfter.json.total).toBe(1);
      expect(overallAfter.json.me).toBeNull(); // 已删除账号的旧 Cookie 视为游客
      const levelAfter = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`);
      expect(levelAfter.json.rows.map((row) => row.nickname)).toEqual(['保留者']);
      expect(levelAfter.json.rows[0]).toMatchObject({ rank: 1, stars: 4, isSelf: false });
      expect(levelAfter.json.total).toBe(1);
      // 保留者 me 仍在。
      const asKeep = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`, { cookie: keep.cookie });
      expect(asKeep.json.me).toMatchObject({ rank: 1, nickname: '保留者', isSelf: true });

      // 重启后删除仍生效。
      await ctx.restart();
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM users WHERE id = ?', gone.user.id)).toBe(0);
      expect(count(ctx.app, 'SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?', gone.user.id)).toBe(0);
      const afterRestart = await request(ctx.baseUrl, '/api/rankings/overall');
      expect(afterRestart.json.rows.map((row) => row.nickname)).toEqual(['保留者']);
      // 被删账号的旧 Cookie 在重启后依然无效。
      const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: gone.cookie });
      expectErrorEnvelope(expect, session, { status: 401, code: 'UNAUTHENTICATED' });
    } finally {
      await ctx.close();
    }
  });
});

describe('读取容错', () => {
  it('GET /api/rankings 对损坏存档行容错：跳过而不 500，其他用户正常上榜', async () => {
    const ctx = await startTestServer({ clock: true, clockStart: T0 + 200000 });
    try {
      const good = await registerUser(ctx.baseUrl, { nickname: '正常用户', password: 'GoodPass_123' });
      expect((await putSave(ctx.baseUrl, good.cookie, saveFromClears([[1, '基础', 5]]))).status).toBe(200);
      const bad = await registerUser(ctx.baseUrl, { nickname: '损坏存档', password: 'BadPass_123' });
      ctx.app.db.prepare('UPDATE saves SET save_json = ? WHERE user_id = ?').run('{not valid json', bad.user.id);
      const overall = await request(ctx.baseUrl, '/api/rankings/overall');
      expect(overall.status).toBe(200);
      expect(overall.json.rows.map((row) => row.nickname)).toEqual(['正常用户']);
      expect((await request(ctx.baseUrl, '/api/auth/session', { cookie: bad.cookie })).status).toBe(200);
    } finally {
      await ctx.close();
    }
  });
});
