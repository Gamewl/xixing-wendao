/**
 * 维护 CLI（scripts/account-admin.mjs）测试：list / reset-password / delete --yes、--db 含空格路径、
 * 与线上同一套哈希/规范化规则、临时密码可登录且旧密码/旧会话失效、级联删除、不打印哈希。
 * 通过子进程真实调用 CLI（临时目录 + 临时数据库，不接触正式 server-data/）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cookieFor,
  expectErrorEnvelope,
  loginUser,
  makeTempDir,
  putSave,
  registerUser,
  request,
  saveFromClears,
  startTestServer,
} from './helpers.mjs';
import { openDatabase } from '../../server/db.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLI = path.join(ROOT, 'scripts', 'account-admin.mjs');

function runCli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 30000 });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function extractTempPassword(stdout) {
  const match = /一次性临时密码：([A-Za-z0-9]+)/.exec(stdout);
  return match ? match[1] : null;
}

function withDb(fn) {
  const db = openDatabase(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

let dir;
let dbPath;
let alice;
let bob;
let aliceToken1;
let aliceToken2;
let bobToken;
let aliceHashBefore;
let aliceSaveJson;
let aliceRecords;

beforeAll(async () => {
  // 路径故意包含空格（Windows 下验证引号/参数传递）。
  dir = makeTempDir('xixing admin cli ');
  dbPath = path.join(dir, 'accounts db.sqlite');
  const setup = await startTestServer({ dbPath });
  alice = await registerUser(setup.baseUrl, { username: 'alice', nickname: '阿甲', password: 'AdminPass_123' });
  bob = await registerUser(setup.baseUrl, { username: 'bob', nickname: '阿乙', password: 'BobPass_123' });
  expect((await putSave(setup.baseUrl, alice.cookie, saveFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 120 }))).status).toBe(200);
  expect((await putSave(setup.baseUrl, bob.cookie, saveFromClears([[1, '基础', 4]], { exp: 30 }))).status).toBe(200);
  const second = await loginUser(setup.baseUrl, 'alice', 'AdminPass_123');
  expect(second.res.status).toBe(200);
  aliceToken1 = alice.token;
  aliceToken2 = second.token;
  bobToken = bob.token;
  aliceHashBefore = setup.app.db.prepare('SELECT password_hash FROM users WHERE username_ci = ?').get('alice').password_hash;
  aliceSaveJson = setup.app.db.prepare('SELECT save_json FROM saves WHERE user_id = ?').get(alice.user.id).save_json;
  aliceRecords = setup.app.db
    .prepare('SELECT nan, difficulty, stars, achieved_at FROM level_records WHERE user_id = ? ORDER BY nan, difficulty')
    .all(alice.user.id)
    .map((row) => ({ nan: row.nan, difficulty: row.difficulty, stars: row.stars, achieved_at: row.achieved_at }));
  await setup.close();
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('account-admin list / 帮助 / 参数校验', () => {
  it('list 打印账号概况（不含密码/哈希/令牌）；--help 与错误参数退出码正确', () => {
    const listed = runCli(['--db', dbPath, 'list']);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain(dbPath);
    expect(listed.stdout).toContain('账号总数：2');
    expect(listed.stdout).toContain('alice');
    expect(listed.stdout).toContain('阿甲');
    expect(listed.stdout).toContain('bob');
    expect(listed.stdout).toContain('阿乙');
    // 绝不打印密码、哈希、会话令牌。
    for (const secret of ['AdminPass_123', 'BobPass_123', aliceHashBefore, aliceToken1, aliceToken2, bobToken]) {
      expect(listed.stdout).not.toContain(secret);
    }
    expect(listed.stdout).not.toMatch(/scrypt\$/);
    expect(listed.stdout).not.toContain('password_hash');

    // --db=<路径> 形式同样可用。
    const equalsForm = runCli([`--db=${dbPath}`, 'list']);
    expect(equalsForm.status).toBe(0);
    expect(equalsForm.stdout).toContain('账号总数：2');

    const help = runCli(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('用法');
    expect(help.stdout).toContain('reset-password');
    expect(help.stdout).toContain('delete');

    expect(runCli([]).status).toBe(1);
    expect(runCli(['unknown-command']).status).toBe(1);
    expect(runCli(['--db']).status).toBe(1);
    expect(runCli(['--db', dbPath, 'list', 'extra']).status).toBe(1);
    expect(runCli(['--db', dbPath, '--bogus', 'list']).status).toBe(1);
    const missing = runCli(['--db', dbPath, 'reset-password']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('用法');
  });

  it('空库/不存在账号的操作给出中文错误且不崩溃', () => {
    const emptyDir = makeTempDir('xixing admin empty ');
    const emptyDb = path.join(emptyDir, 'empty.sqlite');
    try {
      const listed = runCli(['--db', emptyDb, 'list']);
      expect(listed.status).toBe(0);
      expect(listed.stdout).toContain('账号总数：0');
      expect(listed.stdout).toContain('暂无账号');
      const ghostReset = runCli(['--db', emptyDb, 'reset-password', 'ghost']);
      expect(ghostReset.status).toBe(1);
      expect(ghostReset.stderr).toContain('账号不存在');
      const ghostDelete = runCli(['--db', emptyDb, 'delete', 'ghost', '--yes']);
      expect(ghostDelete.status).toBe(1);
      expect(ghostDelete.stderr).toContain('账号不存在');
      const noYes = runCli(['--db', emptyDb, 'delete', 'ghost']);
      expect(noYes.status).toBe(1);
      expect(noYes.stderr).toContain('--yes');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});

describe('account-admin reset-password', () => {
  let tempPassword;

  it('生成一次性随机临时密码、更新同一套 scrypt 哈希、注销全部会话、不打印哈希；用户名大小写不敏感', async () => {
    const res = runCli(['--db', dbPath, 'reset-password', 'ALICE']);
    expect(res.status).toBe(0);
    tempPassword = extractTempPassword(res.stdout);
    expect(tempPassword).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(res.stdout).toContain('已重置账号「alice」的密码');
    expect(res.stdout).not.toContain('AdminPass_123');
    expect(res.stdout).not.toContain('scrypt$');
    // 密码规则：8–128 码点。
    expect(tempPassword.length).toBeGreaterThanOrEqual(8);
    expect(tempPassword.length).toBeLessThanOrEqual(128);

    withDb((db) => {
      const row = db.prepare('SELECT id, nickname, ranking_visible, password_hash FROM users WHERE username_ci = ?').get('alice');
      expect(row.password_hash).not.toBe(aliceHashBefore);
      expect(row.password_hash).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/);
      expect(row.password_hash).not.toContain(tempPassword);
      expect(row.nickname).toBe('阿甲');
      expect(row.ranking_visible).toBe(1);
      // 该用户全部会话注销；其他用户会话不受影响。
      expect(Number(Object.values(db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(alice.user.id))[0])).toBe(0);
      expect(Number(Object.values(db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(bob.user.id))[0])).toBe(1);
      // 存档与单关记录原样保留。
      expect(db.prepare('SELECT save_json FROM saves WHERE user_id = ?').get(alice.user.id).save_json).toBe(aliceSaveJson);
      const records = db
        .prepare('SELECT nan, difficulty, stars, achieved_at FROM level_records WHERE user_id = ? ORDER BY nan, difficulty')
        .all(alice.user.id)
        .map((row) => ({ nan: row.nan, difficulty: row.difficulty, stars: row.stars, achieved_at: row.achieved_at }));
      expect(records).toEqual(aliceRecords);
    });

    // 重启服务验证：旧会话/旧密码失效，临时密码可登录，新会话正常。
    const srv = await startTestServer({ dbPath });
    try {
      expectErrorEnvelope(expect, await request(srv.baseUrl, '/api/auth/session', { cookie: cookieFor(aliceToken1) }), {
        status: 401,
        code: 'UNAUTHENTICATED',
      });
      expectErrorEnvelope(expect, await request(srv.baseUrl, '/api/auth/session', { cookie: cookieFor(aliceToken2) }), {
        status: 401,
        code: 'UNAUTHENTICATED',
      });
      // 其他用户会话不受影响。
      expect((await request(srv.baseUrl, '/api/auth/session', { cookie: cookieFor(bobToken) })).status).toBe(200);
      expect((await loginUser(srv.baseUrl, 'alice', 'AdminPass_123')).res.status).toBe(401);
      const login = await loginUser(srv.baseUrl, 'alice', tempPassword);
      expect(login.res.status).toBe(200);
      expect(login.user.id).toBe(alice.user.id);
      expect(login.save.updatedAt).not.toBeNull();
    } finally {
      await srv.close();
    }
  });

  it('服务运行中直接重置（同一 SQLite，WAL）：生成不同临时密码，上一次临时密码随即失效', async () => {
    // 运维场景：服务端进程保持运行，CLI 另开连接直接改库。
    const srv = await startTestServer({ dbPath });
    try {
      const before = await loginUser(srv.baseUrl, 'alice', tempPassword);
      expect(before.res.status).toBe(200); // 服务运行中旧临时密码仍可用
      const res = runCli(['--db', dbPath, 'reset-password', 'alice']);
      expect(res.status).toBe(0);
      const nextPassword = extractTempPassword(res.stdout);
      expect(nextPassword).toMatch(/^[A-Za-z0-9]{20}$/);
      expect(nextPassword).not.toBe(tempPassword);
      // 运行中的服务立即感知：旧密码/旧会话失效，新临时密码可登录。
      expect((await loginUser(srv.baseUrl, 'alice', tempPassword)).res.status).toBe(401);
      expect((await request(srv.baseUrl, '/api/auth/session', { cookie: before.cookie })).status).toBe(401);
      expect((await loginUser(srv.baseUrl, 'alice', nextPassword)).res.status).toBe(200);
      tempPassword = nextPassword;
    } finally {
      await srv.close();
    }
  });
});

describe('account-admin delete', () => {
  it('必须带 --yes；带 --yes 后级联删除会话/云存档/单关记录，从榜单消失，用户名释放', async () => {
    const refused = runCli(['--db', dbPath, 'delete', 'bob']);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('--yes');
    expect(refused.stderr).toContain('未做任何修改');
    withDb((db) => {
      expect(Number(Object.values(db.prepare('SELECT COUNT(*) AS c FROM users WHERE username_ci = ?').get('bob'))[0])).toBe(1);
      expect(Number(Object.values(db.prepare('SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?').get(bob.user.id))[0])).toBe(1);
    });

    // 删除前：bob 在总榜与单关榜。
    let srv = await startTestServer({ dbPath });
    try {
      const overall = await request(srv.baseUrl, '/api/rankings/overall');
      expect(overall.json.rows.map((row) => row.nickname).sort()).toEqual(['阿乙', '阿甲'].sort());
      const level = await request(srv.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`);
      expect(level.json.rows.map((row) => row.nickname).sort()).toEqual(['阿乙', '阿甲'].sort());
    } finally {
      await srv.close();
    }

    const removed = runCli(['--db', dbPath, 'delete', 'bob', '--yes']);
    expect(removed.status).toBe(0);
    expect(removed.stdout).toContain('已删除账号「bob」');
    expect(removed.stdout).not.toContain('scrypt$');
    expect(removed.stdout).not.toContain('BobPass_123');

    withDb((db) => {
      for (const [table, param] of [
        ['users', 'id'],
        ['sessions', 'user_id'],
        ['saves', 'user_id'],
        ['level_records', 'user_id'],
      ]) {
        const count = Number(Object.values(db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${param} = ?`).get(bob.user.id))[0]);
        expect(count, table).toBe(0);
      }
      // alice 的数据不受影响。
      expect(Number(Object.values(db.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(alice.user.id))[0])).toBe(1);
      expect(Number(Object.values(db.prepare('SELECT COUNT(*) AS c FROM level_records WHERE user_id = ?').get(alice.user.id))[0])).toBe(2);
      expect(db.prepare('SELECT save_json FROM saves WHERE user_id = ?').get(alice.user.id).save_json).toBe(aliceSaveJson);
    });

    // 重启后：榜单只剩 alice；bob 旧会话/旧密码失效；同名可重新注册（新 id）。
    srv = await startTestServer({ dbPath });
    try {
      const overall = await request(srv.baseUrl, '/api/rankings/overall');
      expect(overall.json.rows.map((row) => row.nickname)).toEqual(['阿甲']);
      const level = await request(srv.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`);
      expect(level.json.rows.map((row) => row.nickname)).toEqual(['阿甲']);
      expect(level.json.rows[0]).toMatchObject({ stars: 5, rank: 1, isSelf: false });
      expectErrorEnvelope(expect, await request(srv.baseUrl, '/api/auth/session', { cookie: cookieFor(bobToken) }), {
        status: 401,
        code: 'UNAUTHENTICATED',
      });
      expect((await loginUser(srv.baseUrl, 'bob', 'BobPass_123')).res.status).toBe(401);
      const again = await registerUser(srv.baseUrl, { username: 'bob', nickname: '新阿乙', password: 'NewBob_123' });
      expect(again.res.status).toBe(201);
      expect(again.user.id).not.toBe(bob.user.id);
    } finally {
      await srv.close();
    }

    const listed = runCli(['--db', dbPath, 'list']);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain('账号总数：2');
    expect(listed.stdout).toContain('新阿乙');
    expect(listed.stdout).not.toContain('scrypt$');
  });
});
