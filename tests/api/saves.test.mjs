/**
 * 云存档 PUT /api/save 测试：严格校验、派生字段重算、单调合并、幂等、并发并集、单关记录、游客导入。
 * 使用可注入时钟，确定性验证服务器时间（updatedAt/revision/syncedAt/achievedAt）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildSave,
  expectErrorEnvelope,
  loginUser,
  putSave,
  registerUser,
  request,
  saveFromClears,
  startTestServer,
} from './helpers.mjs';
import {
  computeUnlockedNan,
  createEmptySaveV3,
  getEffectiveCombos,
  getRankingSummary,
  parseSaveV3,
} from '../../server/progress.mjs';
import { normalizeSaveV3, toAchievementView as clientToAchievementView } from '../../src/domain/rpg/progress';
import { computeAchievementState, titleForHonor } from '../../src/domain/achievements';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);

let ctx;

beforeAll(async () => {
  ctx = await startTestServer({ clock: true, clockStart: T0 });
});

afterAll(async () => {
  await ctx.close();
});

function saveRow(userId) {
  return ctx.app.db.prepare('SELECT * FROM saves WHERE user_id = ?').get(userId);
}

function levelRecords(userId, order = 'nan ASC, difficulty ASC') {
  return ctx.app.db
    .prepare(`SELECT nan, difficulty, stars, achieved_at FROM level_records WHERE user_id = ? ORDER BY ${order}`)
    .all(userId)
    .map((row) => ({ nan: row.nan, difficulty: row.difficulty, stars: row.stars, achieved_at: row.achieved_at }));
}

function isoAt(ms) {
  return new Date(ms).toISOString();
}

describe('PUT /api/save：校验、派生字段重算、服务器时间', () => {
  it('首次上传游客进度：忽略伪造派生字段与客户端时间，服务器重算并返回规范存档', async () => {
    const reg = await registerUser(ctx.baseUrl, { nickname: '存档测试一' });
    expect(reg.res.status).toBe(201);
    expect(reg.revision).toBe(0);
    expect(reg.save).toEqual(createEmptySaveV3());

    const at = T0 + 1000;
    ctx.setNow(at);
    const validRaw = saveFromClears(
      [
        [1, '基础', 5],
        [1, '困难', 4],
        [2, '基础', 3],
      ],
      { exp: 260, inventory: { lingshi: 7, jingwen: 2 }, finaleSeen: false },
    );
    const forgedRaw = {
      ...validRaw,
      playerLevel: 50,
      unlockedNan: 81,
      perfect: [1, 2, 3],
      honor: 99999,
      updatedAt: '1999-01-01T00:00:00.000Z',
      unknownField: { malicious: true },
    };
    const res = await putSave(ctx.baseUrl, reg.cookie, forgedRaw, { bodyExtra: { revision: 999, extraParent: 'ignored' } });
    expect(res.status).toBe(200);
    expect(Object.keys(res.json).sort()).toEqual(['revision', 'save', 'syncedAt']);
    expect(res.json.revision).toBe(1);
    expect(res.json.syncedAt).toBe(isoAt(at));

    const saved = res.json.save;
    expect(Object.keys(saved).sort()).toEqual([
      'bestEval',
      'cleared',
      'exp',
      'finaleSeen',
      'honor',
      'inventory',
      'perfect',
      'playerLevel',
      'schemaVersion',
      'unlockedNan',
      'updatedAt',
    ]);
    expect(saved.schemaVersion).toBe(3);
    expect(saved.exp).toBe(260);
    expect(saved.playerLevel).toBe(3); // 通过客户端同规则等级曲线重算，而非客户端伪造的 50
    expect(saved.unlockedNan).toBe(3); // 1、2 有通关，第 3 难为空 → 3
    expect(saved.cleared).toEqual({ '1': ['基础', '困难'], '2': ['基础'] });
    expect(saved.bestEval).toEqual({ '1': { 基础: 5, 困难: 4 }, '2': { 基础: 3 } });
    expect(saved.perfect).toEqual([]);
    // 有效前缀 1、2；成就：初入西行 5（2 个通关组合，无三档圆满/地狱/无提示 10 组合）。
    expect(saved.honor).toBe(5);
    expect(titleForHonor(saved.honor)).toBe('行脚僧');
    expect(saved.inventory).toEqual({ lingshi: 7, jingwen: 2 });
    expect(saved.finaleSeen).toBe(false);
    expect(saved.updatedAt).toBe(isoAt(at)); // 服务器时间，忽略客户端 updatedAt
    expect(saved.updatedAt).toBe(res.json.syncedAt);
    expect(Object.keys(saved)).not.toContain('unknownField');

    // 与客户端 normalizeSaveV3 对账（服务器输出可被客户端宽容清洗且不丢字段）。
    expect(normalizeSaveV3(saved)).toEqual(saved);

    // 数据库落库：revision 与 updated_at 使用服务器时间；save_json 即规范存档。
    const row = saveRow(reg.user.id);
    expect(Number(row.revision)).toBe(1);
    expect(Number(row.updated_at)).toBe(at);
    expect(JSON.parse(row.save_json)).toEqual(saved);

    // 单关记录：有效前缀内三个组合均以当前服务器时间达成。
    expect(levelRecords(reg.user.id)).toEqual([
      { nan: 1, difficulty: '困难', stars: 4, achieved_at: at },
      { nan: 1, difficulty: '基础', stars: 5, achieved_at: at },
      { nan: 2, difficulty: '基础', stars: 3, achieved_at: at },
    ]);
  });

  it('幂等：相同进度（含字段顺序不同/伪造派生/客户端 updatedAt 不同）不增加 revision、不改 updatedAt 与单关时间', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const at = T0 + 2000;
    ctx.setNow(at);
    const raw = saveFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 100, inventory: { lingshi: 10, jingwen: 2 }, finaleSeen: false });
    const first = await putSave(ctx.baseUrl, reg.cookie, raw);
    expect(first.status).toBe(200);
    expect(first.json.revision).toBe(1);
    const rowAfterFirst = saveRow(reg.user.id);
    const recordsAfterFirst = levelRecords(reg.user.id);

    // 时间前进后再上传同一进度：revision/updatedAt/单关时间均不变，syncedAt 为本次服务器时间。
    const later = at + 5000;
    ctx.setNow(later);
    const second = await putSave(ctx.baseUrl, reg.cookie, raw);
    expect(second.status).toBe(200);
    expect(second.json.revision).toBe(1);
    expect(second.json.save).toEqual(first.json.save);
    expect(second.json.save.updatedAt).toBe(isoAt(at));
    expect(second.json.syncedAt).toBe(isoAt(later));
    expect(saveRow(reg.user.id)).toEqual(rowAfterFirst);
    expect(levelRecords(reg.user.id)).toEqual(recordsAfterFirst);

    // 字段顺序打乱 + 只改客户端 updatedAt / 伪造派生字段 → 规范内容未变，revision 仍为 1。
    const reordered = Object.fromEntries(Object.entries(raw).reverse());
    const forged = {
      ...reordered,
      playerLevel: 50,
      unlockedNan: 81,
      perfect: [1, 2],
      honor: 123456,
      updatedAt: '2099-12-31T23:59:59.000Z',
    };
    const third = await putSave(ctx.baseUrl, reg.cookie, forged);
    expect(third.status).toBe(200);
    expect(third.json.revision).toBe(1);
    expect(third.json.save.updatedAt).toBe(isoAt(at));
    expect(saveRow(reg.user.id)).toEqual(rowAfterFirst);

    // 旧设备迟到提交更低进度：不降低任何字段，revision 不变。
    const stale = saveFromClears([[1, '基础', 2]], { exp: 1, inventory: { lingshi: 1, jingwen: 0 }, finaleSeen: false });
    const fourth = await putSave(ctx.baseUrl, reg.cookie, stale);
    expect(fourth.status).toBe(200);
    expect(fourth.json.revision).toBe(1);
    expect(fourth.json.save).toEqual(first.json.save);
    expect(saveRow(reg.user.id)).toEqual(rowAfterFirst);
  });

  it('合并单调且不累加：cleared 并集、bestEval 取大、exp/资源取大、finaleSeen 取或', async () => {
    const reg = await registerUser(ctx.baseUrl);
    ctx.setNow(T0 + 3000);
    const base = saveFromClears([[1, '基础', 5], [1, '困难', 4], [2, '基础', 3]], {
      exp: 100,
      inventory: { lingshi: 10, jingwen: 2 },
      finaleSeen: false,
    });
    const first = await putSave(ctx.baseUrl, reg.cookie, base);
    expect(first.json.revision).toBe(1);

    ctx.setNow(T0 + 4000);
    const incoming = saveFromClears(
      [
        [1, '困难', 5],
        [1, '地狱', 4],
        [2, '地狱', 2],
        [3, '基础', 2],
      ],
      { exp: 80, inventory: { lingshi: 5, jingwen: 20 }, finaleSeen: true },
    );
    const second = await putSave(ctx.baseUrl, reg.cookie, incoming);
    expect(second.status).toBe(200);
    expect(second.json.revision).toBe(2);
    const merged = second.json.save;
    expect(merged.cleared).toEqual({ '1': ['基础', '困难', '地狱'], '2': ['基础', '地狱'], '3': ['基础'] });
    expect(merged.bestEval).toEqual({
      '1': { 基础: 5, 困难: 5, 地狱: 4 },
      '2': { 基础: 3, 地狱: 2 },
      '3': { 基础: 2 },
    });
    expect(merged.exp).toBe(100); // max(100, 80)
    expect(merged.inventory).toEqual({ lingshi: 10, jingwen: 20 }); // 分别取大，不累加
    expect(merged.finaleSeen).toBe(true);
    expect(merged.unlockedNan).toBe(4);
    expect(merged.playerLevel).toBe(2);
    expect(merged.honor).toBe(25); // 初入西行 5 + 三难皆明（第 1 难三档）10 + 地狱初行 10
    expect(merged.updatedAt).toBe(isoAt(T0 + 4000));
    expect(merged).toEqual(normalizeSaveV3(merged));
    expect(parseSaveV3(merged).save).toEqual({ ...merged, updatedAt: null });

    // 迟到但带更高资源/更低星数的旧设备：资源取大、星数不降、并集不丢。
    ctx.setNow(T0 + 5000);
    const staleWithResources = saveFromClears([[1, '基础', 1], [2, '基础', 2]], {
      exp: 50,
      inventory: { lingshi: 100, jingwen: 0 },
      finaleSeen: false,
    });
    const third = await putSave(ctx.baseUrl, reg.cookie, staleWithResources);
    expect(third.json.revision).toBe(3);
    expect(third.json.save.exp).toBe(100);
    expect(third.json.save.inventory).toEqual({ lingshi: 100, jingwen: 20 });
    expect(third.json.save.cleared).toEqual(merged.cleared);
    expect(third.json.save.bestEval).toEqual(merged.bestEval);
    expect(third.json.save.finaleSeen).toBe(true);
    expect(third.json.save.updatedAt).toBe(isoAt(T0 + 5000));

    // 再来一份完全被包含的旧进度：无变化。
    const fourth = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 5]], { exp: 10 }));
    expect(fourth.json.revision).toBe(3);
    expect(fourth.json.save).toEqual(third.json.save);
  });
});

describe('单关记录（level_records）', () => {
  it('星数严格更高才更新 stars 与 achievedAt；同星/低星/旧设备迟到不改时间', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const userId = reg.user.id;
    const t1 = T0 + 10000;
    ctx.setNow(t1);
    const firstSave = saveFromClears([[1, '基础', 4]], { exp: 30 });
    const first = await putSave(ctx.baseUrl, reg.cookie, firstSave);
    expect(first.json.revision).toBe(1);
    expect(levelRecords(userId)).toEqual([{ nan: 1, difficulty: '基础', stars: 4, achieved_at: t1 }]);

    // 同星、进度未变：不改时间；即使有其它字段变化（exp）也不重置时间。
    ctx.setNow(t1 + 1000);
    const second = await putSave(ctx.baseUrl, reg.cookie, firstSave);
    expect(second.json.revision).toBe(1);
    expect(levelRecords(userId)).toEqual([{ nan: 1, difficulty: '基础', stars: 4, achieved_at: t1 }]);

    ctx.setNow(t1 + 2000);
    const third = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 4]], { exp: 60 }));
    expect(third.json.revision).toBe(2);
    expect(levelRecords(userId)).toEqual([{ nan: 1, difficulty: '基础', stars: 4, achieved_at: t1 }]);

    // 星数严格更高 → stars 与 achieved_at 更新为本次合并时间。
    const t4 = t1 + 3000;
    ctx.setNow(t4);
    const fourth = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 5]], { exp: 60 }));
    expect(fourth.json.revision).toBe(3);
    expect(levelRecords(userId)).toEqual([{ nan: 1, difficulty: '基础', stars: 5, achieved_at: t4 }]);

    // 旧设备迟到的低星/同星存档：服务端合并后仍为 5★，不降星、不改时间。
    ctx.setNow(t4 + 1000);
    const fifth = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 4]], { exp: 0 }));
    expect(fifth.json.revision).toBe(3);
    expect(fifth.json.save.bestEval['1'].基础).toBe(5);
    expect(levelRecords(userId)).toEqual([{ nan: 1, difficulty: '基础', stars: 5, achieved_at: t4 }]);

    // 后续有新进度（其它组合）但该组合仍为 5★：achievedAt 保持首次达到 5★ 的时间。
    ctx.setNow(t4 + 2000);
    const sixth = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 5], [1, '困难', 3]], { exp: 90 }));
    expect(sixth.json.revision).toBe(4);
    expect(levelRecords(userId)).toEqual([
      { nan: 1, difficulty: '困难', stars: 3, achieved_at: t4 + 2000 },
      { nan: 1, difficulty: '基础', stars: 5, achieved_at: t4 },
    ]);
  });

  it('cleared 缺 bestEval 时按 3★ 记录（与客户端 toAchievementView 默认一致）', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const at = T0 + 20000;
    ctx.setNow(at);
    const res = await putSave(ctx.baseUrl, reg.cookie, { schemaVersion: 3, exp: 0, cleared: { '1': ['基础'] }, bestEval: {} });
    expect(res.status).toBe(200);
    expect(res.json.save.bestEval).toEqual({});
    expect(levelRecords(reg.user.id)).toEqual([{ nan: 1, difficulty: '基础', stars: 3, achieved_at: at }]);
    expect(getRankingSummary(res.json.save)).toMatchObject({ totalStars: 3, clearedCombos: 1, honor: 5 });

    // 单关榜同样按 3★ 展示。
    const me = await request(ctx.baseUrl, `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`, { cookie: reg.cookie });
    expect(me.json.me).toMatchObject({ stars: 3, isSelf: true });
    expect(me.json.rows.find((row) => row.isSelf)?.stars).toBe(3);
  });

  it('前缀外乱序组合先不记录；补齐前缀后首次进入有效前缀时补记（achievedAt=补齐时的服务器时间）', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const userId = reg.user.id;
    const t1 = T0 + 30000;
    ctx.setNow(t1);
    // 只有第 4 难（前缀外）：unlockedNan=1，不记录、不进单关榜。
    const first = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[4, '基础', 5]], { exp: 10 }));
    expect(first.status).toBe(200);
    expect(first.json.revision).toBe(1);
    expect(levelRecords(userId)).toEqual([]);
    expect(getEffectiveCombos(first.json.save)).toEqual([]);
    const early = await request(ctx.baseUrl, `/api/rankings/level?nan=4&difficulty=${encodeURIComponent('基础')}`, { cookie: reg.cookie });
    expect(early.json.total).toBe(0);
    expect(early.json.me).toBeNull();

    // 补齐前缀 1–3 难（3★）：第 4 难首次进入有效前缀 → 记录 5★ 与当前服务器时间。
    const t2 = t1 + 5000;
    ctx.setNow(t2);
    const fill = saveFromClears([[1, '基础', 3], [2, '基础', 3], [3, '基础', 3]], { exp: 10 });
    const second = await putSave(ctx.baseUrl, reg.cookie, fill);
    expect(second.status).toBe(200);
    expect(second.json.revision).toBe(2);
    expect(second.json.save.cleared).toEqual({ '1': ['基础'], '2': ['基础'], '3': ['基础'], '4': ['基础'] });
    expect(second.json.save.unlockedNan).toBe(5);
    expect(second.json.save.bestEval).toEqual({ '1': { 基础: 3 }, '2': { 基础: 3 }, '3': { 基础: 3 }, '4': { 基础: 5 } });
    expect(levelRecords(userId)).toEqual([
      { nan: 1, difficulty: '基础', stars: 3, achieved_at: t2 },
      { nan: 2, difficulty: '基础', stars: 3, achieved_at: t2 },
      { nan: 3, difficulty: '基础', stars: 3, achieved_at: t2 },
      { nan: 4, difficulty: '基础', stars: 5, achieved_at: t2 },
    ]);
    const board4 = await request(ctx.baseUrl, `/api/rankings/level?nan=4&difficulty=${encodeURIComponent('基础')}`, { cookie: reg.cookie });
    expect(board4.json.total).toBe(1);
    expect(board4.json.rows[0]).toMatchObject({ rank: 1, stars: 5, achievedAt: isoAt(t2), isSelf: true });
    expect(board4.json.me).toMatchObject({ rank: 1, stars: 5, achievedAt: isoAt(t2), isSelf: true });
  });
});

describe('并发与重试', () => {
  it('12 个并发 PUT 各带不同组合：并集/最大值不丢，revision 按实际改变次数累加', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const userId = reg.user.id;
    const at = T0 + 40000;
    ctx.setNow(at);
    const requests = Array.from({ length: 12 }, (_, index) => {
      const nan = index + 1;
      const stars = (index % 5) + 1;
      const save = saveFromClears([[nan, '基础', stars]], {
        exp: nan * 10,
        inventory: { lingshi: nan, jingwen: nan * 2 },
        finaleSeen: nan === 12,
      });
      return putSave(ctx.baseUrl, reg.cookie, save);
    });
    const responses = await Promise.all(requests);
    for (const res of responses) expect(res.status).toBe(200);

    const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(session.status).toBe(200);
    const finalSave = session.json.save;
    expect(session.json.revision).toBe(12);
    expect(finalSave.unlockedNan).toBe(13);
    expect(finalSave.exp).toBe(120);
    expect(finalSave.inventory).toEqual({ lingshi: 12, jingwen: 24 });
    expect(finalSave.finaleSeen).toBe(true);
    for (let nan = 1; nan <= 12; nan += 1) {
      expect(finalSave.cleared[String(nan)], `第 ${nan} 难`).toEqual(['基础']);
      expect(finalSave.bestEval[String(nan)].基础).toBe(((nan - 1) % 5) + 1);
    }
    expect(finalSave.updatedAt).toBe(isoAt(at));
    const records = levelRecords(userId);
    expect(records.length).toBe(12);
    expect(records.every((row) => row.achieved_at === at)).toBe(true);
    expect(getRankingSummary(finalSave)).toMatchObject({ clearedCombos: 12, litLevels: 12 });

    // 并发之后再收到旧设备的单组合存档：并集仍完整、revision 不再增加。
    ctx.setNow(at + 1000);
    const stale = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 1]], { exp: 1, inventory: { lingshi: 1, jingwen: 0 } }));
    expect(stale.status).toBe(200);
    expect(stale.json.revision).toBe(12);
    expect(stale.json.save).toEqual(finalSave);
  });

  it('同一份存档并发重试 6 次：只产生一次实际改变（revision=1）', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const at = T0 + 50000;
    ctx.setNow(at);
    const save = saveFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 100, inventory: { lingshi: 8, jingwen: 0 } });
    const responses = await Promise.all(Array.from({ length: 6 }, () => putSave(ctx.baseUrl, reg.cookie, save)));
    for (const res of responses) expect(res.status).toBe(200);
    expect(responses.some((res) => res.json.revision === 1)).toBe(true);
    const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(session.json.revision).toBe(1);
    expect(session.json.save).toEqual({ ...save, updatedAt: isoAt(at) });
    expect(levelRecords(reg.user.id).length).toBe(2);
    expect(saveRow(reg.user.id).revision).toBe(1);
  });
});

describe('游客导入与多设备合并', () => {
  it('新注册账号立即导入游客进度；已有账号登录后导入游客进度按并集合并', async () => {
    // A. 新账号：注册即登录（空档 revision 0）→ 立即 PUT 游客本地进度。
    const fresh = await registerUser(ctx.baseUrl);
    expect(fresh.save).toEqual(createEmptySaveV3());
    const guestSave = saveFromClears([[1, '基础', 5], [2, '基础', 3]], { exp: 60, inventory: { lingshi: 4, jingwen: 0 } });
    const imported = await putSave(ctx.baseUrl, fresh.cookie, guestSave);
    expect(imported.status).toBe(200);
    expect(imported.json.revision).toBe(1);
    expect(imported.json.save).toMatchObject({
      exp: 60,
      unlockedNan: 3,
      cleared: { '1': ['基础'], '2': ['基础'] },
      bestEval: { '1': { 基础: 5 }, '2': { 基础: 3 } },
      inventory: { lingshi: 4, jingwen: 0 },
    });

    // B. 已有账号：先有云存档，换设备登录后上传该设备上的游客进度 → 合并取并集/最大值。
    const existing = await registerUser(ctx.baseUrl, { username: 'import_guest_user', password: 'Import_123' });
    ctx.setNow(T0 + 60000);
    const cloud = saveFromClears([[1, '基础', 5], [1, '困难', 4]], { exp: 80, inventory: { lingshi: 10, jingwen: 0 } });
    expect((await putSave(ctx.baseUrl, existing.cookie, cloud)).json.revision).toBe(1);
    const device = await loginUser(ctx.baseUrl, 'import_guest_user', 'Import_123');
    expect(device.res.status).toBe(200);
    expect(device.save).toEqual({ ...cloud, updatedAt: isoAt(T0 + 60000) });

    ctx.setNow(T0 + 61000);
    const guestOnDevice = saveFromClears(
      [[1, '基础', 4], [1, '困难', 5], [2, '基础', 5]],
      { exp: 50, inventory: { lingshi: 6, jingwen: 3 }, finaleSeen: true },
    );
    const merged = await putSave(ctx.baseUrl, device.cookie, guestOnDevice);
    expect(merged.status).toBe(200);
    expect(merged.json.revision).toBe(2);
    expect(merged.json.save).toMatchObject({
      exp: 80,
      unlockedNan: 3,
      cleared: { '1': ['基础', '困难'], '2': ['基础'] },
      bestEval: { '1': { 基础: 5, 困难: 5 }, '2': { 基础: 5 } },
      inventory: { lingshi: 10, jingwen: 3 }, // 灵石取大（不累加），经文取大
      finaleSeen: true,
    });
    expect(merged.json.save.updatedAt).toBe(isoAt(T0 + 61000));
    // 两端会话看到同一份云存档。
    const sessionOriginal = await request(ctx.baseUrl, '/api/auth/session', { cookie: existing.cookie });
    expect(sessionOriginal.json.save).toEqual(merged.json.save);
    expect(sessionOriginal.json.revision).toBe(2);
  });
});

describe('非法请求零写入', () => {
  it('422/400/403/415/413 均不改动已保存存档与单关记录', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const userId = reg.user.id;
    const baselineAt = T0 + 70000;
    ctx.setNow(baselineAt);
    const baseline = saveFromClears([[1, '基础', 4]], { exp: 100, inventory: { lingshi: 5, jingwen: 1 } });
    const baselineRes = await putSave(ctx.baseUrl, reg.cookie, baseline);
    expect(baselineRes.status).toBe(200);
    expect(baselineRes.json.revision).toBe(1);
    const beforeRow = saveRow(userId);
    const beforeRecords = levelRecords(userId);

    ctx.setNow(baselineAt + 10000);
    const invalidSaves = [
      ['save=null', { save: null }],
      ['save=数组', { save: [] }],
      ['save=字符串', { save: 'not-a-save' }],
      ['schemaVersion=2', { save: { schemaVersion: 2, exp: 0 } }],
      ['exp 负数', { save: { schemaVersion: 3, exp: -1 } }],
      ['cleared 非法难度', { save: { schemaVersion: 3, cleared: { '1': ['噩梦'] } } }],
      ['cleared 非法难号', { save: { schemaVersion: 3, cleared: { '82': ['基础'] } } }],
      ['bestEval 星数 6', { save: { schemaVersion: 3, bestEval: { '1': { 基础: 6 } } } }],
      ['inventory 小数', { save: { schemaVersion: 3, inventory: { lingshi: 1.5 } } }],
      ['finaleSeen 字符串', { save: { schemaVersion: 3, finaleSeen: 'yes' } }],
      ['缺少 save 字段', { foo: 1 }],
    ];
    for (const [name, body] of invalidSaves) {
      const res = await request(ctx.baseUrl, '/api/save', { method: 'PUT', cookie: reg.cookie, body });
      const error = expectErrorEnvelope(expect, res, { status: 422, code: 'VALIDATION_ERROR' });
      expect(error.fields?.save, name).toBeTruthy();
      expect(res.setCookies.length).toBe(0);
    }

    // 坏 JSON → 400；非对象 JSON → 422。
    const badJson = await request(ctx.baseUrl, '/api/save', {
      method: 'PUT',
      cookie: reg.cookie,
      rawBody: '{not json',
      headers: { 'Content-Type': 'application/json' },
    });
    expectErrorEnvelope(expect, badJson, { status: 400, code: 'INVALID_JSON' });
    const nonObject = await request(ctx.baseUrl, '/api/save', { method: 'PUT', cookie: reg.cookie, body: [] });
    expectErrorEnvelope(expect, nonObject, { status: 422, code: 'VALIDATION_ERROR' });

    // 缺自定义头 → 403；Content-Type 非 JSON → 415；缺 Content-Type → 415。
    const noHeader = await request(ctx.baseUrl, '/api/save', { method: 'PUT', cookie: reg.cookie, body: { save: baseline }, withXrw: false });
    expectErrorEnvelope(expect, noHeader, { status: 403, code: 'INVALID_REQUEST_HEADER' });
    const wrongType = await request(ctx.baseUrl, '/api/save', {
      method: 'PUT',
      cookie: reg.cookie,
      rawBody: JSON.stringify({ save: baseline }),
      headers: { 'Content-Type': 'text/plain' },
    });
    expectErrorEnvelope(expect, wrongType, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });
    const missingType = await request(ctx.baseUrl, '/api/save', {
      method: 'PUT',
      cookie: reg.cookie,
      // Buffer 作为 body 时 fetch 不会自动补 Content-Type，可用于验证「缺少 Content-Type → 415」。
      rawBody: Buffer.from(JSON.stringify({ save: baseline }), 'utf8'),
    });
    expectErrorEnvelope(expect, missingType, { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' });

    // 超过 64KiB → 413。
    const oversized = await request(ctx.baseUrl, '/api/save', {
      method: 'PUT',
      cookie: reg.cookie,
      rawBody: JSON.stringify({ save: baseline, pad: 'x'.repeat(70 * 1024) }),
      headers: { 'Content-Type': 'application/json' },
    });
    expectErrorEnvelope(expect, oversized, { status: 413, code: 'PAYLOAD_TOO_LARGE' });

    // 未认证 → 401（带合法头与 body）。
    const unauth = await request(ctx.baseUrl, '/api/save', { method: 'PUT', body: { save: baseline } });
    expectErrorEnvelope(expect, unauth, { status: 401, code: 'UNAUTHENTICATED' });

    // 以上全部失败请求均未改动存档与单关记录。
    expect(saveRow(userId)).toEqual(beforeRow);
    expect(levelRecords(userId)).toEqual(beforeRecords);
    const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(session.json.revision).toBe(1);
    expect(session.json.save).toEqual(baselineRes.json.save);

    // 失败之后合法请求仍可正常推进：revision 从 1 → 2。
    const after = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 5], [2, '基础', 3]], { exp: 130 }));
    expect(after.status).toBe(200);
    expect(after.json.revision).toBe(2);
    expect(after.json.save.cleared).toEqual({ '1': ['基础'], '2': ['基础'] });
    expect(levelRecords(userId)).toEqual([
      { nan: 1, difficulty: '基础', stars: 5, achieved_at: baselineAt + 10000 },
      { nan: 2, difficulty: '基础', stars: 3, achieved_at: baselineAt + 10000 },
    ]);
  });
});

describe('其他存档细节', () => {
  it('save JSON 规范形与客户端一致（键排序/难度顺序），且返回内容无多余字段', async () => {
    const reg = await registerUser(ctx.baseUrl);
    ctx.setNow(T0 + 80000);
    const raw = {
      schemaVersion: 3,
      exp: 0,
      cleared: { '2': ['地狱', '基础'], '1': ['困难', '基础', '困难'] },
      bestEval: { '2': { 地狱: 2, 基础: 3 }, '1': { 基础: 5, 困难: 4 } },
      inventory: { jingwen: 1, lingshi: 2 },
    };
    const res = await putSave(ctx.baseUrl, reg.cookie, raw);
    expect(res.status).toBe(200);
    expect(Object.keys(res.json.save.cleared)).toEqual(['1', '2']);
    expect(res.json.save.cleared).toEqual({ '1': ['基础', '困难'], '2': ['基础', '地狱'] });
    expect(Object.keys(res.json.save.bestEval['1'])).toEqual(['基础', '困难']);
    expect(res.json.save).toEqual(normalizeSaveV3(res.json.save));
    expect(parseSaveV3(res.json.save).save).toEqual({ ...res.json.save, updatedAt: null });
    expect(res.json.save.unlockedNan).toBe(computeUnlockedNan(res.json.save.cleared));
  });

  it('服务器永不返回客户端提交的 updatedAt；syncedAt 每次为当前服务器时间', async () => {
    const reg = await registerUser(ctx.baseUrl);
    ctx.setNow(T0 + 90000);
    const first = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 3]], { exp: 30, updatedAt: '1990-01-01T00:00:00.000Z' }));
    expect(first.json.save.updatedAt).toBe(isoAt(T0 + 90000));
    expect(first.json.syncedAt).toBe(isoAt(T0 + 90000));
    ctx.setNow(T0 + 95000);
    const same = await putSave(ctx.baseUrl, reg.cookie, saveFromClears([[1, '基础', 3]], { exp: 30 }));
    expect(same.json.save.updatedAt).toBe(isoAt(T0 + 90000));
    expect(same.json.syncedAt).toBe(isoAt(T0 + 95000));
    // 登录响应也返回服务器保存的 updatedAt，syncedAt 为登录时服务器时间。
    ctx.setNow(T0 + 96000);
    const login = await loginUser(ctx.baseUrl, reg.username, reg.password);
    expect(login.save.updatedAt).toBe(isoAt(T0 + 90000));
    expect(login.res.json.syncedAt).toBe(isoAt(T0 + 96000));
    expect(login.revision).toBe(1);
  });

  it('有效通关组合同时驱动总榜统计（即时由存档计算，无积分表）', async () => {
    const reg = await registerUser(ctx.baseUrl);
    ctx.setNow(T0 + 100000);
    const save = saveFromClears([[1, '基础', 5], [1, '困难', 4], [2, '基础', 3]], { exp: 260, inventory: { lingshi: 12, jingwen: 3 } });
    const res = await putSave(ctx.baseUrl, reg.cookie, save);
    const summary = getRankingSummary(res.json.save);
    const expectedView = normalizeSaveV3(res.json.save);
    // 与客户端成就模块对账。
    const clientHonor = computeAchievementState(clientToAchievementView(expectedView)).honor;
    expect(summary.honor).toBe(clientHonor);
    expect(summary).toMatchObject({ honor: 5, title: '行脚僧', totalStars: 12, clearedCombos: 3, litLevels: 2, playerLevel: 3 });
    // 对外榜单行反映同一份统计。
    const board = await request(ctx.baseUrl, '/api/rankings/overall', { cookie: reg.cookie });
    const self = board.json.rows.find((row) => row.isSelf === true);
    expect(self).toMatchObject({ honor: 5, title: '行脚僧', totalStars: 12, clearedCombos: 3, litLevels: 2, playerLevel: 3 });
    expect(board.json.me).toEqual(self);
    // 内部辅助覆盖。
    expect(buildSave({ exp: 260 }).playerLevel).toBe(3);
    expect(createEmptySaveV3().schemaVersion).toBe(3);
  });
});
