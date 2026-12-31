/**
 * 西行榜（本服全服榜）HTTP 测试：总榜排序/并列/分页/隐藏/me/越界、单关榜排序/达成时间/前缀/分页。
 * 使用两份独立临时服务（手动时钟）分别验证总榜与单关榜，避免数据互相干扰。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  expectErrorEnvelope,
  loginUser,
  putSave,
  registerUser,
  request,
  saveFromClears,
  startTestServer,
} from './helpers.mjs';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);
const PASSWORD = 'RankPass_123';

function iso(ms) {
  return new Date(ms).toISOString();
}

let overall;
let level;
let empty;

async function seedAccount(ctx, { username, nickname, password = PASSWORD, save, hidden = false }) {
  const reg = await registerUser(ctx.baseUrl, { username, nickname, password });
  expect(reg.res.status, `register ${username}`).toBe(201);
  if (save) {
    const put = await putSave(ctx.baseUrl, reg.cookie, save);
    expect(put.status, `put ${username}`).toBe(200);
  }
  if (hidden) {
    const patch = await request(ctx.baseUrl, '/api/me', { method: 'PATCH', cookie: reg.cookie, body: { rankingVisible: false } });
    expect(patch.status).toBe(200);
    expect(patch.json.user.rankingVisible).toBe(false);
  }
  return reg;
}

const overallAccounts = {};

beforeAll(async () => {
  overall = await startTestServer({ clock: true, clockStart: T0 });
  level = await startTestServer({ clock: true, clockStart: T0 });
  empty = await startTestServer({ clock: true, clockStart: T0 });

  const tenBase5 = saveFromClears(
    Array.from({ length: 10 }, (_, index) => [index + 1, '基础', 5]),
    { exp: 300 },
  );
  // 总榜口令：A=10 基础 5★；B=10 难 11 组合 50 星；C=1 难三档；D/E 同分并列；F/J 同分并列；G 隐藏；H 零进度；I 乱序。
  overallAccounts.a = await seedAccount(overall, { username: 'overall_a', nickname: '甲1', save: tenBase5 });
  const bClears = [
    [1, '基础', 5],
    [1, '困难', 4],
    ...Array.from({ length: 8 }, (_, index) => [index + 2, '基础', 5]),
    [10, '基础', 1],
  ];
  overallAccounts.b = await seedAccount(overall, { username: 'overall_b', nickname: '乙1', save: saveFromClears(bClears, { exp: 300 }) });
  overallAccounts.c = await seedAccount(overall, {
    username: 'overall_c',
    nickname: '丙1',
    save: saveFromClears([[1, '基础', 5], [1, '困难', 5], [1, '地狱', 5]]),
  });
  overallAccounts.d = await seedAccount(overall, { username: 'overall_d', nickname: '丁1', save: saveFromClears([[1, '基础', 5]]) });
  overallAccounts.e = await seedAccount(overall, { username: 'overall_e', nickname: '丁2', save: saveFromClears([[1, '基础', 5]]) });
  overallAccounts.f = await seedAccount(overall, { username: 'overall_f', nickname: '戊1', save: saveFromClears([[1, '基础', 4]]) });
  overallAccounts.g = await seedAccount(overall, { username: 'overall_g', nickname: '隐者', save: tenBase5, hidden: true });
  overallAccounts.h = await seedAccount(overall, { username: 'overall_h', nickname: '无名' });
  overallAccounts.i = await seedAccount(overall, {
    username: 'overall_i',
    nickname: '乱序',
    save: saveFromClears([[3, '基础', 5], [3, '困难', 5], [3, '地狱', 5]], { exp: 90 }),
  });
  overallAccounts.j = await seedAccount(overall, {
    username: 'overall_j',
    nickname: '戊2',
    save: saveFromClears([[1, '基础', 4], [3, '基础', 5], [3, '困难', 5], [3, '地狱', 5]]),
  });
});

let levelAccounts = {};

async function seedLevelBoard() {
  levelAccounts = {};
  // 单关榜（1 难 · 基础）时间线：B/D 同星同时间并列；A/C 同星不同时间；F 3★；E 隐藏；G 先乱序后补前缀。
  level.setNow(T0 + 1000);
  levelAccounts.a = await registerUser(level.baseUrl, { username: 'level_a', nickname: '甲1', password: PASSWORD });
  expect(levelAccounts.a.res.status).toBe(201);
  expect((await putSave(level.baseUrl, levelAccounts.a.cookie, saveFromClears([[1, '基础', 4]]))).status).toBe(200);

  level.setNow(T0 + 2000);
  levelAccounts.b = await registerUser(level.baseUrl, { username: 'level_b', nickname: '甲2', password: PASSWORD });
  levelAccounts.d = await registerUser(level.baseUrl, { username: 'level_d', nickname: '甲4', password: PASSWORD });
  expect((await putSave(level.baseUrl, levelAccounts.b.cookie, saveFromClears([[1, '基础', 5]]))).status).toBe(200);
  expect((await putSave(level.baseUrl, levelAccounts.d.cookie, saveFromClears([[1, '基础', 5]]))).status).toBe(200);

  level.setNow(T0 + 3000);
  levelAccounts.c = await registerUser(level.baseUrl, { username: 'level_c', nickname: '甲3', password: PASSWORD });
  expect((await putSave(level.baseUrl, levelAccounts.c.cookie, saveFromClears([[1, '基础', 4]]))).status).toBe(200);

  level.setNow(T0 + 4000);
  levelAccounts.f = await registerUser(level.baseUrl, { username: 'level_f', nickname: '甲6', password: PASSWORD });
  expect((await putSave(level.baseUrl, levelAccounts.f.cookie, saveFromClears([[1, '基础', 3]]))).status).toBe(200);

  level.setNow(T0 + 5000);
  levelAccounts.e = await registerUser(level.baseUrl, { username: 'level_e', nickname: '甲5', password: PASSWORD });
  expect((await putSave(level.baseUrl, levelAccounts.e.cookie, saveFromClears([[1, '基础', 5]]))).status).toBe(200);
  const hideE = await request(level.baseUrl, '/api/me', { method: 'PATCH', cookie: levelAccounts.e.cookie, body: { rankingVisible: false } });
  expect(hideE.status).toBe(200);

  level.setNow(T0 + 6000);
  levelAccounts.g = await registerUser(level.baseUrl, { username: 'level_g', nickname: '甲7', password: PASSWORD });
  expect((await putSave(level.baseUrl, levelAccounts.g.cookie, saveFromClears([[5, '基础', 5]]))).status).toBe(200);

  level.setNow(T0 + 7000);
  const fillG = saveFromClears([[1, '地狱', 3], [2, '基础', 3], [3, '基础', 3], [4, '基础', 3], [5, '基础', 5]]);
  expect((await putSave(level.baseUrl, levelAccounts.g.cookie, fillG)).status).toBe(200);
}

beforeAll(async () => {
  await seedLevelBoard();
});

afterAll(async () => {
  await Promise.all([overall.close(), level.close(), empty.close()]);
});

describe('总榜 /api/rankings/overall', () => {
  const expectedRows = (isSelfIndex = -1) => [
    { rank: 1, nickname: '乙1', title: '取经人', honor: 30, totalStars: 50, clearedCombos: 11, litLevels: 10, playerLevel: 4, isSelf: isSelfIndex === 0 },
    { rank: 2, nickname: '甲1', title: '取经人', honor: 30, totalStars: 50, clearedCombos: 10, litLevels: 10, playerLevel: 4, isSelf: isSelfIndex === 1 },
    { rank: 3, nickname: '丙1', title: '行脚僧', honor: 25, totalStars: 15, clearedCombos: 3, litLevels: 1, playerLevel: 1, isSelf: isSelfIndex === 2 },
    { rank: 4, nickname: '丁1', title: '行脚僧', honor: 5, totalStars: 5, clearedCombos: 1, litLevels: 1, playerLevel: 1, isSelf: isSelfIndex === 3 },
    { rank: 4, nickname: '丁2', title: '行脚僧', honor: 5, totalStars: 5, clearedCombos: 1, litLevels: 1, playerLevel: 1, isSelf: isSelfIndex === 4 },
    { rank: 6, nickname: '戊1', title: '行脚僧', honor: 5, totalStars: 4, clearedCombos: 1, litLevels: 1, playerLevel: 1, isSelf: isSelfIndex === 5 },
    { rank: 6, nickname: '戊2', title: '行脚僧', honor: 5, totalStars: 4, clearedCombos: 1, litLevels: 1, playerLevel: 1, isSelf: isSelfIndex === 6 },
  ];
  const rowKeys = ['clearedCombos', 'honor', 'isSelf', 'litLevels', 'nickname', 'playerLevel', 'rank', 'title', 'totalStars'];

  it('游客公开访问：按 honor→totalStars→clearedCombos 排序，三项相同并列（1,2,3,4,4,6,6），不泄露 username/id', async () => {
    const res = await request(overall.baseUrl, '/api/rankings/overall');
    expect(res.status).toBe(200);
    expect(Object.keys(res.json).sort()).toEqual(['generatedAt', 'me', 'page', 'pageSize', 'rows', 'scope', 'total', 'totalPages']);
    expect(res.json.scope).toBe('overall');
    expect(res.json.page).toBe(1);
    expect(res.json.pageSize).toBe(10);
    expect(res.json.total).toBe(7);
    expect(res.json.totalPages).toBe(1);
    expect(res.json.rows).toEqual(expectedRows());
    expect(res.json.me).toBeNull();
    expect(res.json.generatedAt).toBe(iso(T0));
    for (const row of res.json.rows) {
      expect(Object.keys(row).sort()).toEqual(rowKeys);
      expect(row).not.toHaveProperty('username');
      expect(row).not.toHaveProperty('id');
      expect(row.isSelf).toBe(false);
    }
    expect(res.setCookies.length).toBe(0);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();

    // 不返回任何账号用户名/用户 id；隐藏、零进度、纯乱序账号均不出现。
    for (const [key, account] of Object.entries(overallAccounts)) {
      expect(res.text, `不应出现用户名 ${account.username}`).not.toContain(account.username);
      expect(res.text, `不应出现用户 id ${key}`).not.toContain(account.user.id);
    }
    const nicknames = res.json.rows.map((row) => row.nickname);
    expect(nicknames).not.toContain('隐者');
    expect(nicknames).not.toContain('无名');
    expect(nicknames).not.toContain('乱序');
    // 并列内部按昵称稳定排序：丁1 在 丁2 前，戊1 在 戊2 前。
    expect(nicknames.indexOf('丁1')).toBeLessThan(nicknames.indexOf('丁2'));
    expect(nicknames.indexOf('戊1')).toBeLessThan(nicknames.indexOf('戊2'));
  });

  it('分页：默认/自定义/最大 pageSize；越界页 rows=[] 但 total/totalPages 不变', async () => {
    const page2 = await request(overall.baseUrl, '/api/rankings/overall?page=2&pageSize=3');
    expect(page2.status).toBe(200);
    expect(page2.json).toMatchObject({ page: 2, pageSize: 3, total: 7, totalPages: 3 });
    expect(page2.json.rows.map((row) => [row.rank, row.nickname])).toEqual([
      [4, '丁1'],
      [4, '丁2'],
      [6, '戊1'],
    ]);

    const page3 = await request(overall.baseUrl, '/api/rankings/overall?page=3&pageSize=3');
    expect(page3.json.rows.map((row) => [row.rank, row.nickname])).toEqual([[6, '戊2']]);

    const page4 = await request(overall.baseUrl, '/api/rankings/overall?page=4&pageSize=3');
    expect(page4.status).toBe(200);
    expect(page4.json).toMatchObject({ page: 4, pageSize: 3, total: 7, totalPages: 3, rows: [], me: null });

    const beyond = await request(overall.baseUrl, '/api/rankings/overall?page=999');
    expect(beyond.json).toMatchObject({ page: 999, pageSize: 10, total: 7, totalPages: 1, rows: [], me: null });

    const maxSize = await request(overall.baseUrl, '/api/rankings/overall?pageSize=50');
    expect(maxSize.status).toBe(200);
    expect(maxSize.json.pageSize).toBe(50);
    expect(maxSize.json.rows.length).toBe(7);

    const size1 = await request(overall.baseUrl, '/api/rankings/overall?page=1&pageSize=1');
    expect(size1.json.rows.map((row) => row.nickname)).toEqual(['乙1']);
    expect(size1.json.totalPages).toBe(7);
  });

  it('me：登录用户可见且合格时返回本人行（含分页外/越界页），isSelf 只标记本人；游客/隐藏/零进度/乱序为 null', async () => {
    const b = await loginUser(overall.baseUrl, 'overall_b', PASSWORD);
    expect(b.res.status).toBe(200);
    const asB = await request(overall.baseUrl, '/api/rankings/overall', { cookie: b.cookie });
    expect(asB.json.rows[0]).toEqual({ ...expectedRows()[0], isSelf: true });
    expect(asB.json.rows.filter((row) => row.isSelf).length).toBe(1);
    expect(asB.json.me).toEqual({ ...expectedRows()[0], isSelf: true });
    expect(Object.keys(asB.json.me).sort()).toEqual(rowKeys);

    const d = await loginUser(overall.baseUrl, 'overall_d', PASSWORD);
    const asDOffPage = await request(overall.baseUrl, '/api/rankings/overall?page=1&pageSize=2', { cookie: d.cookie });
    expect(asDOffPage.json.rows.map((row) => row.nickname)).toEqual(['乙1', '甲1']);
    expect(asDOffPage.json.rows.every((row) => row.isSelf === false)).toBe(true);
    expect(asDOffPage.json.me).toEqual({ ...expectedRows()[3], isSelf: true });
    // 越界页仍返回 me。
    const asDBeyond = await request(overall.baseUrl, '/api/rankings/overall?page=99', { cookie: d.cookie });
    expect(asDBeyond.json.rows).toEqual([]);
    expect(asDBeyond.json.me).toEqual({ ...expectedRows()[3], isSelf: true });

    const onPage2 = await request(overall.baseUrl, '/api/rankings/overall?page=2&pageSize=2', { cookie: d.cookie });
    expect(onPage2.json.rows.map((row) => [row.nickname, row.isSelf])).toEqual([
      ['丙1', false],
      ['丁1', true],
    ]);
    expect(onPage2.json.me).toEqual({ ...expectedRows()[3], isSelf: true });

    // 隐藏用户：不出现在 rows，me=null，所有 isSelf=false。
    const g = await loginUser(overall.baseUrl, 'overall_g', PASSWORD);
    const asG = await request(overall.baseUrl, '/api/rankings/overall', { cookie: g.cookie });
    expect(asG.json.total).toBe(7);
    expect(asG.json.rows.some((row) => row.nickname === '隐者')).toBe(false);
    expect(asG.json.rows.every((row) => row.isSelf === false)).toBe(true);
    expect(asG.json.me).toBeNull();

    // 零进度 / 乱序（有效组合为 0）：me=null。
    for (const username of ['overall_h', 'overall_i']) {
      const login = await loginUser(overall.baseUrl, username, PASSWORD);
      const res = await request(overall.baseUrl, '/api/rankings/overall', { cookie: login.cookie });
      expect(res.json.me, username).toBeNull();
    }

    // 乱序存档 J：有效前缀只有第 1 难基础 4★；与 戊1 同分并列第 6。
    const j = await loginUser(overall.baseUrl, 'overall_j', PASSWORD);
    const asJ = await request(overall.baseUrl, '/api/rankings/overall', { cookie: j.cookie });
    expect(asJ.json.me).toEqual({ ...expectedRows()[6], isSelf: true });
    expect(asJ.json.rows.filter((row) => row.rank === 6).map((row) => [row.nickname, row.isSelf])).toEqual([
      ['戊1', false],
      ['戊2', true],
    ]);
    // J 的有效统计：仅第 1 难基础 4★（第 3 难三档不计入）。
    const jRow = asJ.json.me;
    expect(jRow).toMatchObject({ honor: 5, totalStars: 4, clearedCombos: 1, litLevels: 1 });
  });

  it('隐藏/恢复与昵称修改即时生效', async () => {
    const a = await loginUser(overall.baseUrl, 'overall_a', PASSWORD);
    const hide = await request(overall.baseUrl, '/api/me', { method: 'PATCH', cookie: a.cookie, body: { rankingVisible: false } });
    expect(hide.json.user.rankingVisible).toBe(false);

    const whileHidden = await request(overall.baseUrl, '/api/rankings/overall', { cookie: a.cookie });
    expect(whileHidden.json.total).toBe(6);
    expect(whileHidden.json.me).toBeNull();
    expect(whileHidden.json.rows.map((row) => [row.rank, row.nickname])).toEqual([
      [1, '乙1'],
      [2, '丙1'],
      [3, '丁1'],
      [3, '丁2'],
      [5, '戊1'],
      [5, '戊2'],
    ]);
    expect(whileHidden.json.rows.some((row) => row.nickname === '甲1')).toBe(false);

    const show = await request(overall.baseUrl, '/api/me', { method: 'PATCH', cookie: a.cookie, body: { rankingVisible: true } });
    expect(show.json.user.rankingVisible).toBe(true);
    const restored = await request(overall.baseUrl, '/api/rankings/overall', { cookie: a.cookie });
    expect(restored.json.total).toBe(7);
    expect(restored.json.rows).toEqual(expectedRows(1));
    expect(restored.json.me).toEqual({ ...expectedRows()[1], isSelf: true });

    // 改昵称：榜单显示当前昵称，名次不变（丁0 仍排在 丁2 前）。
    const d = await loginUser(overall.baseUrl, 'overall_d', PASSWORD);
    const rename = await request(overall.baseUrl, '/api/me', { method: 'PATCH', cookie: d.cookie, body: { nickname: '丁0' } });
    expect(rename.status).toBe(200);
    const afterRename = await request(overall.baseUrl, '/api/rankings/overall', { cookie: d.cookie });
    expect(afterRename.json.rows.map((row) => [row.rank, row.nickname])).toEqual([
      [1, '乙1'],
      [2, '甲1'],
      [3, '丙1'],
      [4, '丁0'],
      [4, '丁2'],
      [6, '戊1'],
      [6, '戊2'],
    ]);
    expect(afterRename.json.me).toEqual({ ...expectedRows()[3], nickname: '丁0', isSelf: true });
  });

  it('查询参数校验：非法 page/pageSize 返回 422（fields 指明参数）；空库 total/totalPages 为 0', async () => {
    const emptyRes = await request(empty.baseUrl, '/api/rankings/overall');
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.json).toMatchObject({ scope: 'overall', page: 1, pageSize: 10, total: 0, totalPages: 0, rows: [], me: null });
    const emptyBeyond = await request(empty.baseUrl, '/api/rankings/overall?page=5&pageSize=7');
    expect(emptyBeyond.json).toMatchObject({ total: 0, totalPages: 0, rows: [], me: null });

    const invalid = [
      ['page=0', ['page']],
      ['page=-1', ['page']],
      ['page=1.5', ['page']],
      ['page=abc', ['page']],
      ['page=', ['page']],
      ['page=01', ['page']],
      ['pageSize=0', ['pageSize']],
      ['pageSize=51', ['pageSize']],
      ['pageSize=abc', ['pageSize']],
      ['pageSize=1.5', ['pageSize']],
      ['pageSize=', ['pageSize']],
      ['page=0&pageSize=51', ['page', 'pageSize']],
    ];
    for (const [query, fields] of invalid) {
      const res = await request(empty.baseUrl, `/api/rankings/overall?${query}`);
      const error = expectErrorEnvelope(expect, res, { status: 422, code: 'VALIDATION_ERROR' });
      expect(Object.keys(error.fields).sort(), query).toEqual([...fields].sort());
    }
    // 合法参数与未知参数：未知参数忽略。
    expect((await request(empty.baseUrl, '/api/rankings/overall?page=1&pageSize=50&foo=bar')).status).toBe(200);
    expect((await request(empty.baseUrl, '/api/rankings/overall?foo=bar')).status).toBe(200);
  });
});

describe('单关榜 /api/rankings/level', () => {
  const basePath = `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`;
  const rowKeys = ['achievedAt', 'isSelf', 'nickname', 'rank', 'stars'];
  const meKeys = ['achievedAt', 'isSelf', 'nickname', 'rank', 'stars'];

  it('默认排序：stars DESC、achievedAt ASC；星数与时间严格相同才并列；隐藏用户不出现；不泄露 username/id', async () => {
    const res = await request(level.baseUrl, basePath);
    expect(res.status).toBe(200);
    expect(Object.keys(res.json).sort()).toEqual([
      'difficulty',
      'generatedAt',
      'me',
      'nan',
      'page',
      'pageSize',
      'rows',
      'scope',
      'total',
      'totalPages',
    ]);
    expect(res.json).toMatchObject({
      scope: 'level',
      nan: 1,
      difficulty: '基础',
      page: 1,
      pageSize: 10,
      total: 5,
      totalPages: 1,
      me: null,
    });
    expect(res.json.generatedAt).toBe(iso(T0 + 7000));
    expect(res.json.rows).toEqual([
      { rank: 1, nickname: '甲2', stars: 5, achievedAt: iso(T0 + 2000), isSelf: false },
      { rank: 1, nickname: '甲4', stars: 5, achievedAt: iso(T0 + 2000), isSelf: false },
      { rank: 3, nickname: '甲1', stars: 4, achievedAt: iso(T0 + 1000), isSelf: false },
      { rank: 4, nickname: '甲3', stars: 4, achievedAt: iso(T0 + 3000), isSelf: false },
      { rank: 5, nickname: '甲6', stars: 3, achievedAt: iso(T0 + 4000), isSelf: false },
    ]);
    for (const row of res.json.rows) {
      expect(Object.keys(row).sort()).toEqual(rowKeys);
      expect(row).not.toHaveProperty('username');
      expect(row).not.toHaveProperty('id');
      expect(row).not.toHaveProperty('honor');
    }
    // 隐藏的 甲5 不出现；乱序补记的用户不在 (1,基础)。
    const names = res.json.rows.map((row) => row.nickname);
    expect(names).not.toContain('甲5');
    expect(names).not.toContain('甲7');
    // 不泄露任何用户名/用户 id。
    for (const account of Object.values(levelAccounts)) {
      expect(res.text).not.toContain(account.username);
      expect(res.text).not.toContain(account.user.id);
    }
    expect(res.setCookies.length).toBe(0);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('me / isSelf / 分页 / 越界页 / 空榜：登录用户有记录且可见时返回本人行，否则 null', async () => {
    const a = await loginUser(level.baseUrl, 'level_a', PASSWORD);
    const asA = await request(level.baseUrl, basePath, { cookie: a.cookie });
    expect(asA.json.rows.filter((row) => row.isSelf).map((row) => row.nickname)).toEqual(['甲1']);
    expect(asA.json.me).toEqual({ rank: 3, nickname: '甲1', stars: 4, achievedAt: iso(T0 + 1000), isSelf: true });
    expect(Object.keys(asA.json.me).sort()).toEqual(meKeys);

    const aPage = await request(level.baseUrl, `${basePath}&page=1&pageSize=2`, { cookie: a.cookie });
    expect(aPage.json.rows.map((row) => [row.nickname, row.isSelf])).toEqual([
      ['甲2', false],
      ['甲4', false],
    ]);
    expect(aPage.json.totalPages).toBe(3);
    expect(aPage.json.me).toEqual({ rank: 3, nickname: '甲1', stars: 4, achievedAt: iso(T0 + 1000), isSelf: true });

    const aBeyond = await request(level.baseUrl, `${basePath}&page=99`, { cookie: a.cookie });
    expect(aBeyond.json.rows).toEqual([]);
    expect(aBeyond.json.me).toEqual({ rank: 3, nickname: '甲1', stars: 4, achievedAt: iso(T0 + 1000), isSelf: true });

    const b = await loginUser(level.baseUrl, 'level_b', PASSWORD);
    const asB = await request(level.baseUrl, basePath, { cookie: b.cookie });
    expect(asB.json.me).toEqual({ rank: 1, nickname: '甲2', stars: 5, achievedAt: iso(T0 + 2000), isSelf: true });
    expect(asB.json.rows[0].isSelf).toBe(true);
    expect(asB.json.rows.filter((row) => row.isSelf).length).toBe(1);

    // 隐藏用户：me=null，不出现。
    const e = await loginUser(level.baseUrl, 'level_e', PASSWORD);
    const asE = await request(level.baseUrl, basePath, { cookie: e.cookie });
    expect(asE.json.me).toBeNull();
    expect(asE.json.rows.some((row) => row.nickname === '甲5')).toBe(false);
    expect(asE.json.rows.every((row) => row.isSelf === false)).toBe(true);

    // 无人达成的关卡：total=0、totalPages=0、rows=[]、me=null。
    const emptyBoard = await request(level.baseUrl, `/api/rankings/level?nan=81&difficulty=${encodeURIComponent('地狱')}`, { cookie: a.cookie });
    expect(emptyBoard.status).toBe(200);
    expect(emptyBoard.json).toMatchObject({ total: 0, totalPages: 0, rows: [], me: null, nan: 81, difficulty: '地狱' });
  });

  it('星数提升才改 achievedAt；同星不重置；旧存档迟到不降星', async () => {
    const a = await loginUser(level.baseUrl, 'level_a', PASSWORD);
    // t8：甲1 从 4★ 提升为 5★ → achievedAt=t8，排在两个 t2 的 5★ 之后。
    level.setNow(T0 + 8000);
    const upA = await putSave(level.baseUrl, a.cookie, saveFromClears([[1, '基础', 5]]));
    expect(upA.status).toBe(200);
    let board = await request(level.baseUrl, basePath, { cookie: a.cookie });
    expect(board.json.rows.map((row) => [row.rank, row.nickname, row.stars, row.achievedAt])).toEqual([
      [1, '甲2', 5, iso(T0 + 2000)],
      [1, '甲4', 5, iso(T0 + 2000)],
      [3, '甲1', 5, iso(T0 + 8000)],
      [4, '甲3', 4, iso(T0 + 3000)],
      [5, '甲6', 3, iso(T0 + 4000)],
    ]);
    expect(board.json.me).toMatchObject({ rank: 3, stars: 5, achievedAt: iso(T0 + 8000) });

    // t9：旧设备迟到提交 4★ 存档 → 服务端合并保留 5★，achievedAt 仍为 t8。
    level.setNow(T0 + 9000);
    const stale = await putSave(level.baseUrl, a.cookie, saveFromClears([[1, '基础', 4]]));
    expect(stale.status).toBe(200);
    expect(stale.json.save.bestEval['1'].基础).toBe(5);
    board = await request(level.baseUrl, basePath, { cookie: a.cookie });
    expect(board.json.me).toMatchObject({ rank: 3, stars: 5, achievedAt: iso(T0 + 8000) });

    // t10：甲3 增加第 2 难进度但 (1,基础) 仍为 4★ → 达成时间仍为 t3。
    const c = await loginUser(level.baseUrl, 'level_c', PASSWORD);
    level.setNow(T0 + 10000);
    const cSame = await putSave(level.baseUrl, c.cookie, saveFromClears([[1, '基础', 4], [2, '基础', 3]]));
    expect(cSame.status).toBe(200);
    board = await request(level.baseUrl, basePath, { cookie: c.cookie });
    expect(board.json.rows.find((row) => row.nickname === '甲3')).toMatchObject({ rank: 4, stars: 4, achievedAt: iso(T0 + 3000) });
    expect(board.json.me).toMatchObject({ rank: 4, stars: 4, achievedAt: iso(T0 + 3000) });

    // t11：甲3 提升为 5★ → achievedAt=t11，排在 t8 的甲1 之后。
    level.setNow(T0 + 11000);
    const cUp = await putSave(level.baseUrl, c.cookie, saveFromClears([[1, '基础', 5], [2, '基础', 3]]));
    expect(cUp.status).toBe(200);
    board = await request(level.baseUrl, basePath, { cookie: c.cookie });
    expect(board.json.rows.map((row) => [row.rank, row.nickname, row.stars, row.achievedAt])).toEqual([
      [1, '甲2', 5, iso(T0 + 2000)],
      [1, '甲4', 5, iso(T0 + 2000)],
      [3, '甲1', 5, iso(T0 + 8000)],
      [4, '甲3', 5, iso(T0 + 11000)],
      [5, '甲6', 3, iso(T0 + 4000)],
    ]);
    expect(board.json.me).toMatchObject({ rank: 4, stars: 5, achievedAt: iso(T0 + 11000) });
  });

  it('隐藏恢复后立即上榜；昵称修改显示当前昵称', async () => {
    const e = await loginUser(level.baseUrl, 'level_e', PASSWORD);
    const show = await request(level.baseUrl, '/api/me', { method: 'PATCH', cookie: e.cookie, body: { rankingVisible: true } });
    expect(show.json.user.rankingVisible).toBe(true);
    const shown = await request(level.baseUrl, basePath, { cookie: e.cookie });
    expect(shown.json.total).toBe(6);
    expect(shown.json.rows.map((row) => [row.rank, row.nickname, row.stars, row.achievedAt])).toEqual([
      [1, '甲2', 5, iso(T0 + 2000)],
      [1, '甲4', 5, iso(T0 + 2000)],
      [3, '甲5', 5, iso(T0 + 5000)],
      [4, '甲1', 5, iso(T0 + 8000)],
      [5, '甲3', 5, iso(T0 + 11000)],
      [6, '甲6', 3, iso(T0 + 4000)],
    ]);
    expect(shown.json.me).toEqual({ rank: 3, nickname: '甲5', stars: 5, achievedAt: iso(T0 + 5000), isSelf: true });

    const b = await loginUser(level.baseUrl, 'level_b', PASSWORD);
    const rename = await request(level.baseUrl, '/api/me', { method: 'PATCH', cookie: b.cookie, body: { nickname: '改名甲二' } });
    expect(rename.status).toBe(200);
    const after = await request(level.baseUrl, basePath, { cookie: b.cookie });
    // 同为 t2/5★ 的 甲2→改名甲二 与 甲4 仍并列第 1；并列内部按昵称「改名…」<「甲4」排序。
    expect(after.json.rows.slice(0, 2).map((row) => [row.rank, row.nickname])).toEqual([
      [1, '改名甲二'],
      [1, '甲4'],
    ]);
    expect(after.json.rows.find((row) => row.nickname === '改名甲二').isSelf).toBe(true);
    expect(after.json.me).toMatchObject({ rank: 1, nickname: '改名甲二', stars: 5, achievedAt: iso(T0 + 2000) });
  });

  it('前缀外组合不记录；补齐前缀后首次进入有效前缀才记录并上榜', async () => {
    // 新用户 甲8：t12 只上传第 5 难基础 5★（前缀外）→ 不出现在 (5,基础) 榜。
    level.setNow(T0 + 12000);
    const h = await registerUser(level.baseUrl, { username: 'level_h', nickname: '甲8', password: PASSWORD });
    expect(h.res.status).toBe(201);
    expect((await putSave(level.baseUrl, h.cookie, saveFromClears([[5, '基础', 5]]))).status).toBe(200);
    let board5 = await request(level.baseUrl, `/api/rankings/level?nan=5&difficulty=${encodeURIComponent('基础')}`, { cookie: h.cookie });
    expect(board5.json.total).toBe(1); // 只有 t7 的甲7
    expect(board5.json.rows.map((row) => row.nickname)).toEqual(['甲7']);
    expect(board5.json.me).toBeNull();

    // t13：补齐 1 地狱 + 2/3/4 基础（第 5 难首次进入有效前缀）→ 甲7 达成于 t7 排前，甲8 达成于 t13 排后。
    level.setNow(T0 + 13000);
    const fill = saveFromClears([[1, '地狱', 3], [2, '基础', 3], [3, '基础', 3], [4, '基础', 3], [5, '基础', 5]]);
    const filled = await putSave(level.baseUrl, h.cookie, fill);
    expect(filled.status).toBe(200);
    expect(filled.json.save.unlockedNan).toBe(6);
    board5 = await request(level.baseUrl, `/api/rankings/level?nan=5&difficulty=${encodeURIComponent('基础')}`, { cookie: h.cookie });
    expect(board5.json.total).toBe(2);
    expect(board5.json.rows).toEqual([
      { rank: 1, nickname: '甲7', stars: 5, achievedAt: iso(T0 + 7000), isSelf: false },
      { rank: 2, nickname: '甲8', stars: 5, achievedAt: iso(T0 + 13000), isSelf: true },
    ]);
    expect(board5.json.me).toEqual({ rank: 2, nickname: '甲8', stars: 5, achievedAt: iso(T0 + 13000), isSelf: true });
  });

  it('查询参数校验：nan/difficulty/page/pageSize 格式错误 422；未知参数忽略', async () => {
    const cases = [
      ['', ['nan', 'difficulty']],
      [`nan=1`, ['difficulty']],
      [`difficulty=${encodeURIComponent('基础')}`, ['nan']],
      [`nan=0&difficulty=${encodeURIComponent('基础')}`, ['nan']],
      [`nan=82&difficulty=${encodeURIComponent('基础')}`, ['nan']],
      [`nan=abc&difficulty=${encodeURIComponent('基础')}`, ['nan']],
      [`nan=1.5&difficulty=${encodeURIComponent('基础')}`, ['nan']],
      [`nan=01&difficulty=${encodeURIComponent('基础')}`, ['nan']],
      ['nan=1&difficulty=', ['difficulty']],
      ['nan=1&difficulty=' + encodeURIComponent('噩梦'), ['difficulty']],
      [`nan=1&difficulty=${encodeURIComponent('基础')}&page=0`, ['page']],
      [`nan=1&difficulty=${encodeURIComponent('基础')}&pageSize=51`, ['pageSize']],
      [`nan=0&difficulty=${encodeURIComponent('噩梦')}&page=0&pageSize=0`, ['nan', 'difficulty', 'page', 'pageSize']],
    ];
    for (const [query, fields] of cases) {
      const res = await request(level.baseUrl, `/api/rankings/level${query ? `?${query}` : ''}`);
      const error = expectErrorEnvelope(expect, res, { status: 422, code: 'VALIDATION_ERROR' });
      expect(Object.keys(error.fields).sort(), query).toEqual([...fields].sort());
      expect(res.setCookies.length).toBe(0);
    }
    const valid = await request(level.baseUrl, `${basePath}&page=1&pageSize=50&unknown=1`);
    expect(valid.status).toBe(200);
    expect(valid.json.pageSize).toBe(50);
    expect(valid.json.rows.length).toBe(6);
  });
});
