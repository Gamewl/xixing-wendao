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
  createEmptySaveV4,
  getEffectiveCombos,
  getRankingSummary,
  legacyOwnedTreasureIds,
  parseSaveV4,
} from '../../server/progress.mjs';
import { normalizeSaveV4, toAchievementView as clientToAchievementView } from '../../src/domain/rpg/progress';
import { computeAchievementState, titleForHonor } from '../../src/domain/achievements';
import { LEGACY_OWNED_TREASURE_IDS } from '../../src/domain/rpg/treasureDrop';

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
    expect(reg.save).toEqual(createEmptySaveV4());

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
      'treasures',
      'unlockedNan',
      'updatedAt',
    ]);
    expect(saved.schemaVersion).toBe(4);
    expect(saved.treasures).toEqual({ owned: [], loadout: [null, null, null] }); // 新档空宝物、不预送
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

    // 与客户端 normalizeSaveV4 对账（服务器输出可被客户端宽容清洗且不丢字段）。
    expect(normalizeSaveV4(saved)).toEqual(saved);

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
    expect(merged.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(merged).toEqual(normalizeSaveV4(merged));
    expect(parseSaveV4(merged).save).toEqual(merged);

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
    // 旧客户端 v3 PUT（无 treasures）：进度按旧规则合并，响应 v4 且云端宝物保持空（不预送旧 9 件）。
    const res = await putSave(ctx.baseUrl, reg.cookie, { schemaVersion: 3, exp: 0, cleared: { '1': ['基础'] }, bestEval: {} });
    expect(res.status).toBe(200);
    expect(res.json.save.schemaVersion).toBe(4);
    expect(res.json.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });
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
    expect(fresh.save).toEqual(createEmptySaveV4());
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
      ['schemaVersion=5', { save: { schemaVersion: 5, exp: 0 } }],
      ['exp 负数（v4）', { save: { schemaVersion: 4, exp: -1 } }],
      ['cleared 非法难度（v4）', { save: { schemaVersion: 4, cleared: { '1': ['噩梦'] } } }],
      ['cleared 非法难号（v4）', { save: { schemaVersion: 4, cleared: { '82': ['基础'] } } }],
      ['bestEval 星数 6（v4）', { save: { schemaVersion: 4, bestEval: { '1': { 基础: 6 } } } }],
      ['inventory 小数（v4）', { save: { schemaVersion: 4, inventory: { lingshi: 1.5 } } }],
      ['finaleSeen 字符串（v4）', { save: { schemaVersion: 4, finaleSeen: 'yes' } }],
      // v4 宝物结构错误（容器类型 / 槽位上限）→ 422；内容层未知/重复仍宽读清洗。
      ['treasures 字符串', { save: { schemaVersion: 4, treasures: 'bad' } }],
      ['treasures 数组', { save: { schemaVersion: 4, treasures: [] } }],
      ['treasures.owned 非数组', { save: { schemaVersion: 4, treasures: { owned: 'zhaoyao-jing' } } }],
      ['treasures.loadout 非数组', { save: { schemaVersion: 4, treasures: { owned: [], loadout: 'zhaoyao-jing' } } }],
      ['treasures.loadout 超 3 槽', { save: { schemaVersion: 4, treasures: { owned: [], loadout: ['a', 'b', 'c', 'd'] } } }],
      // 旧客户端 v3 同样严格校验进度字段。
      ['exp 负数（v3 旧客户端）', { save: { schemaVersion: 3, exp: -1 } }],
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
  it('save JSON 规范形与客户端一致（键排序/难度顺序/宝物宽读清洗），且返回内容无多余字段', async () => {
    const reg = await registerUser(ctx.baseUrl);
    ctx.setNow(T0 + 80000);
    const raw = {
      schemaVersion: 4,
      exp: 0,
      cleared: { '2': ['地狱', '基础'], '1': ['困难', '基础', '困难'] },
      bestEval: { '2': { 地狱: 2, 基础: 3 }, '1': { 基础: 5, 困难: 4 } },
      inventory: { jingwen: 1, lingshi: 2 },
      updatedAt: '2026-06-01T00:00:00.000Z',
      treasures: {
        owned: ['unknown-id', 'zhaoyao-jing', 'zhaoyao-jing', 'jingang-zhuo'],
        loadout: ['unknown-id', 'zhaoyao-jing', 'jingang-zhuo'],
      },
    };
    const res = await putSave(ctx.baseUrl, reg.cookie, raw);
    expect(res.status).toBe(200);
    expect(res.json.save.schemaVersion).toBe(4);
    expect(Object.keys(res.json.save.cleared)).toEqual(['1', '2']);
    expect(res.json.save.cleared).toEqual({ '1': ['基础', '困难'], '2': ['基础', '地狱'] });
    expect(Object.keys(res.json.save.bestEval['1'])).toEqual(['基础', '困难']);
    // 宝物：未知清除、去重、目录顺序（jingang-zhuo 在 zhaoyao-jing 前）；loadout 原位保槽（槽 0 unknown → null）。
    expect(res.json.save.treasures).toEqual({
      owned: ['jingang-zhuo', 'zhaoyao-jing'],
      loadout: [null, 'zhaoyao-jing', 'jingang-zhuo'],
    });
    expect(Object.keys(res.json.save).sort()).toEqual([
      'bestEval',
      'cleared',
      'exp',
      'finaleSeen',
      'honor',
      'inventory',
      'perfect',
      'playerLevel',
      'schemaVersion',
      'treasures',
      'unlockedNan',
      'updatedAt',
    ]);
    expect(res.json.save).toEqual(normalizeSaveV4(res.json.save));
    expect(parseSaveV4(res.json.save).save).toEqual(res.json.save);
    expect(res.json.save.updatedAt).toBe(isoAt(T0 + 80000)); // 客户端 updatedAt 只用于 loadout 比较，不落库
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
    const expectedView = normalizeSaveV4(res.json.save);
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
    expect(createEmptySaveV4().schemaVersion).toBe(4);
    expect(createEmptySaveV4().treasures).toEqual({ owned: [], loadout: [null, null, null] });
  });
});

// ---------------------------------------------------------------------------
// V2.4 存档 v4：宝物 owned/loadout、云合并、旧客户端保护、v3 旧存储迁移
// ---------------------------------------------------------------------------

const A = 'heiying-qiang';
const B = 'huojian-qiang';
const C = 'jingang-zhuo';
const D = 'bajiao-shan';

/** 旧档迁移期望（独立按契约/目录推导）：旧 9 件 owned（目录顺序）+ 默认 loadout 前 3 件。 */
const LEGACY_EXPECTED = (() => {
  const owned = legacyOwnedTreasureIds();
  return { owned, loadout: [owned[0], owned[1], owned[2]] };
})();

/** 构造 v4 PUT 存档（可指定宝物/进度/客户端 updatedAt）；treasures 省略时不带该字段。 */
function v4Save({
  cleared = { '1': ['基础'] },
  bestEval,
  exp = 50,
  lingshi = 0,
  jingwen = 0,
  updatedAt,
  treasures,
}) {
  const evals = bestEval ?? Object.fromEntries(Object.entries(cleared).map(([nan, diffs]) => [nan, Object.fromEntries(diffs.map((d) => [d, 5]))]));
  const raw = {
    schemaVersion: 4,
    exp,
    cleared,
    bestEval: evals,
    inventory: { lingshi, jingwen },
    finaleSeen: false,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(treasures !== undefined ? { treasures } : {}),
  };
  return raw;
}

describe('v4 云存档：owned/loadout 合并、旧客户端保护与 v3 旧存储迁移', () => {
  it('新账号注册返回 v4 空宝物；首次 v4 PUT 带宝物落库并返回 v4（不预送旧 9 件）', async () => {
    const reg = await registerUser(ctx.baseUrl, { nickname: '法宝测试一' });
    expect(reg.res.status).toBe(201);
    expect(reg.save).toEqual(createEmptySaveV4());
    expect(reg.save.schemaVersion).toBe(4);
    expect(reg.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(reg.save.treasures.owned).toEqual([]);

    const at = T0 + 200000;
    ctx.setNow(at);
    const raw = v4Save({
      cleared: { '1': ['基础'] },
      exp: 60,
      updatedAt: new Date(T0 + 190000).toISOString(),
      treasures: { owned: [B, 'unknown-treasure', A, B], loadout: [A, B] },
    });
    const res = await putSave(ctx.baseUrl, reg.cookie, raw);
    expect(res.status).toBe(200);
    expect(res.json.revision).toBe(1);
    expect(res.json.syncedAt).toBe(isoAt(at));
    const saved = res.json.save;
    expect(saved.schemaVersion).toBe(4);
    // owned 目录顺序（heiying-qiang 在 huojian-qiang 前；均非旧 9 件）+ 去重 + 未知清除；loadout 保留。
    expect(saved.treasures).toEqual({ owned: [A, B], loadout: [A, B, null] });
    expect(saved.treasures.owned).not.toContain('zhaoyao-jing');
    expect(saved.treasures.owned).toHaveLength(2);
    expect(saved.updatedAt).toBe(isoAt(at)); // 服务器时间（客户端 updatedAt 仅用于 loadout 新旧比较）
    expect(saved.cleared).toEqual({ '1': ['基础'] });
    expect(saved.exp).toBe(60);
    expect(parseSaveV4(saved).save).toEqual(saved);
    expect(JSON.parse(saveRow(reg.user.id).save_json)).toEqual(saved);
    expect(Number(saveRow(reg.user.id).revision)).toBe(1);
  });

  it('v4 宝物宽读清洗：未知/重复/未拥有 loadout 清空（原位保槽）、目录顺序', async () => {
    const reg = await registerUser(ctx.baseUrl);
    ctx.setNow(T0 + 210000);
    const res = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 30,
        updatedAt: new Date(T0 + 209000).toISOString(),
        treasures: {
          owned: ['unknown-id', 'zhaoyao-jing', 'zhaoyao-jing', C, 7, null],
          loadout: ['unknown-id', 'zhaoyao-jing', D], // D 未拥有 → 清空；zhaoyao-jing/C 已拥有
        },
      }),
    );
    expect(res.status).toBe(200);
    // 目录顺序：C=jingang-zhuo 在 zhaoyao-jing 前；loadout 原位保槽：
    // 槽 0 unknown → null；槽 1 zhaoyao-jing 保留；槽 2 D 未拥有 → null（不压缩成 [zhaoyao-jing, null, null]）。
    expect(res.json.save.treasures).toEqual({
      owned: [C, 'zhaoyao-jing'],
      loadout: [null, 'zhaoyao-jing', null],
    });
    expect(res.json.save.treasures.loadout).toHaveLength(3);
    // 下一次相同提交（updatedAt 不足以改变 loadout）幂等。
    const repeat = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 30,
        updatedAt: new Date(T0 + 211000).toISOString(),
        treasures: {
          owned: ['unknown-id', 'zhaoyao-jing', 'zhaoyao-jing', C],
          loadout: ['unknown-id', 'zhaoyao-jing', D],
        },
      }),
    );
    expect(repeat.status).toBe(200);
    expect(repeat.json.revision).toBe(res.json.revision);
    expect(repeat.json.save.treasures).toEqual(res.json.save.treasures);
  });

  it('owned 并集只增不减；loadout 取双方有效 updatedAt 较新一方（旧设备迟到不降级/不丢宝物）', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const userId = reg.user.id;
    const t1 = T0 + 220000;
    const t2 = t1 + 1000;
    const t3 = t2 + 1000;

    // 设备 1（较旧）：owned [A]、携带 [A]。
    ctx.setNow(t1);
    const first = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t1 - 1000),
        treasures: { owned: [A], loadout: [A] },
      }),
    );
    expect(first.status).toBe(200);
    expect(first.json.revision).toBe(1);
    expect(first.json.save.treasures).toEqual({ owned: [A], loadout: [A, null, null] });

    // 设备 2（较新）：owned [B, C]、携带 [B, C] → owned 并集按目录顺序 [C, A, B]，loadout 取设备 2 [B, C]。
    ctx.setNow(t2);
    const second = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '2': ['基础'] },
        exp: 60,
        // 比云端写入时间 t1 更新（客户端 updatedAt 用于 loadout 新旧比较；服务器仍按当前时间落库）。
        updatedAt: isoAt(t2 - 500),
        treasures: { owned: [B, C], loadout: [B, C] },
      }),
    );
    expect(second.status).toBe(200);
    expect(second.json.revision).toBe(2);
    expect(second.json.save.treasures).toEqual({
      owned: [C, A, B],
      loadout: [B, C, null],
    });
    expect(second.json.save.exp).toBe(60);
    expect(second.json.save.cleared).toEqual({ '1': ['基础'], '2': ['基础'] });
    expect(second.json.save.updatedAt).toBe(isoAt(t2));

    // 设备 1 迟到（updatedAt 更旧）：owned 并集保留 C/B；loadout 仍为较新设备 2 的 [B, C]；进度无新内容 → 不变。
    ctx.setNow(t2 + 500);
    const stale = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t1 - 5000),
        treasures: { owned: [A], loadout: [A] },
      }),
    );
    expect(stale.status).toBe(200);
    expect(stale.json.revision).toBe(2);
    expect(stale.json.save).toEqual(second.json.save);
    expect(stale.json.save.treasures.owned).toEqual([C, A, B]);
    expect(stale.json.save.treasures.loadout).toEqual([B, C, null]);

    // 设备 1 之后更新（updatedAt 较新）但只拥有 A：owned 仍并集只增不减；loadout 采用较新一方 [A]。
    ctx.setNow(t3);
    const newer = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t3 - 500),
        treasures: { owned: [A], loadout: [A] },
      }),
    );
    expect(newer.status).toBe(200);
    expect(newer.json.revision).toBe(3);
    expect(newer.json.save.treasures.owned).toEqual([C, A, B]);
    expect(newer.json.save.treasures.loadout).toEqual([A, null, null]);
    expect(newer.json.save.updatedAt).toBe(isoAt(t3));
    expect(JSON.parse(saveRow(userId).save_json).treasures).toEqual({
      owned: [C, A, B],
      loadout: [A, null, null],
    });

    // 相同 updatedAt（与当前服务器写入时间相等）→ 保留 current loadout；同内容幂等不涨 revision。
    const sameTime = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t3),
        treasures: { owned: [B], loadout: [B] },
      }),
    );
    expect(sameTime.status).toBe(200);
    expect(sameTime.json.revision).toBe(3);
    expect(sameTime.json.save.treasures).toEqual({ owned: [C, A, B], loadout: [A, null, null] });

    // 旧 updatedAt / 缺失 / 非法 ISO → 不抢 current loadout；但 owned 仍只增不减。
    for (const badTime of [isoAt(t1 - 1000), undefined, 'not-a-date']) {
      const res = await putSave(
        ctx.baseUrl,
        reg.cookie,
        v4Save({
          cleared: { '1': ['基础'] },
          exp: 50,
          ...(badTime !== undefined ? { updatedAt: badTime } : {}),
          treasures: { owned: [C], loadout: [C] },
        }),
      );
      expect(res.status, `updatedAt=${String(badTime)}`).toBe(200);
      expect(res.json.revision, `updatedAt=${String(badTime)}`).toBe(3);
      expect(res.json.save.treasures, `updatedAt=${String(badTime)}`).toEqual({
        owned: [C, A, B],
        loadout: [A, null, null],
      });
    }
  });

  it('loadout 取较新一方后再清洗：未拥有/未知只清本槽（原位保槽）；owned 并集保留', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const t1 = T0 + 230000;
    const t2 = t1 + 1000;
    const t3 = t2 + 1000;
    ctx.setNow(t1);
    const first = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t1 - 1000),
        treasures: { owned: [A, B], loadout: [A, B] },
      }),
    );
    expect(first.json.revision).toBe(1);
    expect(first.json.save.treasures).toEqual({ owned: [A, B], loadout: [A, B, null] });

    // 较新设备：owned [C]，loadout 槽 0 未知、槽 1 C、槽 2 未拥有的 A（旧携带）→ 入站清洗后 [null, C, null]；
    // 并集 owned 保留 A/B（若压缩会得到 [C, null, null]）。
    ctx.setNow(t2);
    const second = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t2 - 500),
        treasures: { owned: [C, C], loadout: ['unknown-id', C, A] },
      }),
    );
    expect(second.status).toBe(200);
    expect(second.json.revision).toBe(2);
    expect(second.json.save.treasures).toEqual({
      owned: [C, A, B],
      loadout: [null, C, null],
    });

    // 再较新：owned [A, B, C]，loadout [A, C] → 全部合法保留顺序。
    ctx.setNow(t3);
    const third = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t3 - 500),
        treasures: { owned: [A, B, C], loadout: [A, C] },
      }),
    );
    expect(third.status).toBe(200);
    expect(third.json.revision).toBe(3);
    expect(third.json.save.treasures).toEqual({ owned: [C, A, B], loadout: [A, C, null] });

    // 较新一方明确未携带（loadout 空）→ 以较新一方为准清空携带；owned 仍并集。
    ctx.setNow(t3 + 1500);
    const fourth = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t3 + 500),
        treasures: { owned: [A, B, C], loadout: [] },
      }),
    );
    expect(fourth.status).toBe(200);
    expect(fourth.json.revision).toBe(4);
    expect(fourth.json.save.treasures).toEqual({ owned: [C, A, B], loadout: [null, null, null] });
  });

  it('仅宝物变化：loadout 较新变更/owned 新增均 +1 revision 并更新 updatedAt；重复提交幂等', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const userId = reg.user.id;
    const t1 = T0 + 240000;
    ctx.setNow(t1);
    const first = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t1 - 1000),
        treasures: { owned: [A, B], loadout: [A] },
      }),
    );
    expect(first.json.revision).toBe(1);
    expect(first.json.save.treasures).toEqual({ owned: [A, B], loadout: [A, null, null] });
    expect(first.json.save.updatedAt).toBe(isoAt(t1));

    // 仅 loadout 改变（updatedAt 较新）→ revision 2、updatedAt 更新为服务器时间。
    const t2 = t1 + 1000;
    ctx.setNow(t2);
    const second = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t2 - 500),
        treasures: { owned: [A, B], loadout: [B] },
      }),
    );
    expect(second.json.revision).toBe(2);
    expect(second.json.save.treasures).toEqual({ owned: [A, B], loadout: [B, null, null] });
    expect(second.json.save.updatedAt).toBe(isoAt(t2));
    expect(second.json.save.cleared).toEqual({ '1': ['基础'] });
    expect(second.json.save.exp).toBe(50);
    expect(JSON.parse(saveRow(userId).save_json).revision ?? 0).toBeGreaterThanOrEqual(0);
    expect(Number(saveRow(userId).revision)).toBe(2);

    // 重复同一提交（客户端 updatedAt 已旧于服务器写入时间）→ 不再改变，不涨 revision。
    ctx.setNow(t2 + 1000);
    const repeat = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t2 - 500),
        treasures: { owned: [A, B], loadout: [B] },
      }),
    );
    expect(repeat.json.revision).toBe(2);
    expect(repeat.json.save).toEqual(second.json.save);
    expect(repeat.json.save.updatedAt).toBe(isoAt(t2));

    // 新增 owned（即使 loadout 不变）→ revision 3。
    const t3 = t2 + 1000;
    ctx.setNow(t3);
    const third = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t3 - 500),
        treasures: { owned: [A, B, C], loadout: [B, C] },
      }),
    );
    expect(third.json.revision).toBe(3);
    expect(third.json.save.treasures).toEqual({ owned: [C, A, B], loadout: [B, C, null] });
    expect(third.json.save.updatedAt).toBe(isoAt(t3));
  });

  it('旧客户端 v3 PUT（无 treasures）绝不清空云端 owned/loadout；v4 缺 treasures / treasures:null 同样保护', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const userId = reg.user.id;
    const t1 = T0 + 250000;
    ctx.setNow(t1);
    const first = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础'] },
        exp: 50,
        updatedAt: isoAt(t1 - 1000),
        treasures: { owned: [A, B], loadout: [B] },
      }),
    );
    expect(first.json.revision).toBe(1);
    expect(first.json.save.treasures).toEqual({ owned: [A, B], loadout: [B, null, null] });

    // 旧客户端 v3：进度更新（新增困难通关/exp），无 treasures 字段；updatedAt 比云端新也不得改变宝物。
    const t2 = t1 + 1000;
    ctx.setNow(t2);
    const v3Raw = {
      schemaVersion: 3,
      exp: 70,
      cleared: { '1': ['基础', '困难'] },
      bestEval: { '1': { 基础: 5, 困难: 4 } },
      inventory: { lingshi: 9, jingwen: 1 },
      updatedAt: isoAt(t2 + 5000),
    };
    const oldClient = await putSave(ctx.baseUrl, reg.cookie, v3Raw);
    expect(oldClient.status).toBe(200);
    expect(oldClient.json.revision).toBe(2);
    expect(oldClient.json.save.schemaVersion).toBe(4);
    expect(oldClient.json.save.cleared).toEqual({ '1': ['基础', '困难'] });
    expect(oldClient.json.save.exp).toBe(70);
    expect(oldClient.json.save.inventory).toEqual({ lingshi: 9, jingwen: 1 });
    expect(oldClient.json.save.treasures).toEqual({ owned: [A, B], loadout: [B, null, null] });
    expect(oldClient.json.save.updatedAt).toBe(isoAt(t2));

    // 旧客户端重复提交（进度完全被包含）→ changed=false，宝物/updatedAt/revision 均不变。
    ctx.setNow(t2 + 1000);
    const oldRepeat = await putSave(ctx.baseUrl, reg.cookie, v3Raw);
    expect(oldRepeat.status).toBe(200);
    expect(oldRepeat.json.revision).toBe(2);
    expect(oldRepeat.json.save).toEqual(oldClient.json.save);

    // v4 新客户端但缺 treasures 字段（旧客户端保护）：进度继续合并，宝物保留。
    const t3 = t2 + 2000;
    ctx.setNow(t3);
    const missingTreasures = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础', '困难'], '2': ['基础'] },
        bestEval: { '1': { 基础: 5, 困难: 4 }, '2': { 基础: 3 } },
        exp: 80,
        updatedAt: isoAt(t3 + 5000),
      }),
    );
    expect(missingTreasures.status).toBe(200);
    expect(missingTreasures.json.revision).toBe(3);
    expect(missingTreasures.json.save.exp).toBe(80);
    expect(missingTreasures.json.save.cleared).toEqual({ '1': ['基础', '困难'], '2': ['基础'] });
    expect(missingTreasures.json.save.treasures).toEqual({ owned: [A, B], loadout: [B, null, null] });

    // v4 的 treasures:null 也视为缺省（保护云端）；进度变化照常合并。
    const t4 = t3 + 1000;
    ctx.setNow(t4);
    const nullTreasures = await putSave(
      ctx.baseUrl,
      reg.cookie,
      v4Save({
        cleared: { '1': ['基础', '困难'], '2': ['基础'], '3': ['基础'] },
        bestEval: { '1': { 基础: 5, 困难: 4 }, '2': { 基础: 3 }, '3': { 基础: 3 } },
        exp: 90,
        updatedAt: isoAt(t4 + 5000),
        treasures: null,
      }),
    );
    expect(nullTreasures.status).toBe(200);
    expect(nullTreasures.json.revision).toBe(4);
    expect(nullTreasures.json.save.treasures).toEqual({ owned: [A, B], loadout: [B, null, null] });
    expect(JSON.parse(saveRow(userId).save_json).treasures).toEqual({ owned: [A, B], loadout: [B, null, null] });

    // 旧客户端 PUT 到全新账号：不因解析迁移而预送旧 9 件，云端保持空宝物。
    const fresh = await registerUser(ctx.baseUrl);
    ctx.setNow(t4 + 1000);
    const freshRes = await putSave(ctx.baseUrl, fresh.cookie, v3Raw);
    expect(freshRes.status).toBe(200);
    expect(freshRes.json.revision).toBe(1);
    expect(freshRes.json.save.schemaVersion).toBe(4);
    expect(freshRes.json.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(freshRes.json.save.cleared).toEqual({ '1': ['基础', '困难'] });

    // 异常/恶意旧客户端：v3 存档内嵌 treasures（如 qixing-jian）→ 一律忽略，不采信、不清空云端。
    const embeddedV3 = {
      schemaVersion: 3,
      exp: 100,
      cleared: { '1': ['基础', '困难'], '2': ['基础', '困难'], '3': ['基础'] },
      bestEval: { '1': { 基础: 5, 困难: 4 }, '2': { 基础: 3, 困难: 4 }, '3': { 基础: 3 } },
      inventory: { lingshi: 9, jingwen: 1 },
      updatedAt: isoAt(t4 + 9000),
      treasures: { owned: ['qixing-jian'], loadout: ['qixing-jian', null, null] },
    };
    ctx.setNow(t4 + 2000);
    const embeddedOnExisting = await putSave(ctx.baseUrl, reg.cookie, embeddedV3);
    expect(embeddedOnExisting.status).toBe(200);
    expect(embeddedOnExisting.json.revision).toBe(5);
    expect(embeddedOnExisting.json.save.exp).toBe(100);
    expect(embeddedOnExisting.json.save.cleared['2']).toEqual(['基础', '困难']);
    // 云端 owned/loadout 原样保留；内嵌 qixing-jian 不进入。
    expect(embeddedOnExisting.json.save.treasures).toEqual({ owned: [A, B], loadout: [B, null, null] });
    expect(embeddedOnExisting.json.save.treasures.owned).not.toContain('qixing-jian');
    expect(JSON.parse(saveRow(userId).save_json).treasures).toEqual({ owned: [A, B], loadout: [B, null, null] });

    // 全新账号收到带内嵌 treasures 的 v3 PUT：仍保持空宝物（不预送旧 9 件，也不采信 qixing-jian）。
    const freshEmbedded = await registerUser(ctx.baseUrl);
    ctx.setNow(t4 + 3000);
    const freshEmbeddedRes = await putSave(ctx.baseUrl, freshEmbedded.cookie, embeddedV3);
    expect(freshEmbeddedRes.status).toBe(200);
    expect(freshEmbeddedRes.json.revision).toBe(1);
    expect(freshEmbeddedRes.json.save.schemaVersion).toBe(4);
    expect(freshEmbeddedRes.json.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(freshEmbeddedRes.json.save.treasures.owned).not.toContain('qixing-jian');
  });

  it('v3 旧存储读入迁移为 v4（旧 9 件 + 默认 loadout），读不写档；旧客户端 PUT 后规范落库为 v4', async () => {
    const reg = await registerUser(ctx.baseUrl);
    const userId = reg.user.id;
    const storedAt = T0 + 260000;
    const v3Stored = {
      schemaVersion: 3,
      exp: 120,
      playerLevel: 1, // 伪造：读取时应重算
      unlockedNan: 81,
      cleared: { '1': ['基础', '困难'], '2': ['基础'] },
      perfect: [1],
      honor: 9999,
      inventory: { lingshi: 7, jingwen: 2 },
      bestEval: { '1': { 基础: 5, 困难: 4 }, '2': { 基础: 3 } },
      finaleSeen: false,
      updatedAt: isoAt(storedAt),
      // 回归：旧库异常/恶意行内嵌新版宝物——读入时必须忽略并迁移旧 9 件（与旧客户端 PUT 同口径）。
      treasures: { owned: ['qixing-jian'], loadout: ['qixing-jian', null, null] },
    };
    ctx.app.db
      .prepare('UPDATE saves SET save_json = ?, revision = ?, updated_at = ? WHERE user_id = ?')
      .run(JSON.stringify(v3Stored), 3, storedAt, userId);
    const rawRowBefore = saveRow(userId).save_json;

    // 读取（session）：迁移为 v4，读不写档。
    const session = await request(ctx.baseUrl, '/api/auth/session', { cookie: reg.cookie });
    expect(session.status).toBe(200);
    expect(session.json.revision).toBe(3);
    const save = session.json.save;
    expect(save.schemaVersion).toBe(4);
    expect(save.exp).toBe(120);
    expect(save.playerLevel).toBe(2); // exp 100–199 → Lv.2，不信任伪造值
    expect(save.unlockedNan).toBe(3);
    expect(save.cleared).toEqual({ '1': ['基础', '困难'], '2': ['基础'] });
    expect(save.bestEval).toEqual({ '1': { 基础: 5, 困难: 4 }, '2': { 基础: 3 } });
    expect(save.inventory).toEqual({ lingshi: 7, jingwen: 2 });
    expect(save.perfect).toEqual([]);
    expect(save.honor).toBe(5); // 初入西行 5
    expect(save.updatedAt).toBe(isoAt(storedAt));
    expect(save.treasures).toEqual(LEGACY_EXPECTED);
    expect(save.treasures.owned).toEqual([...LEGACY_OWNED_TREASURE_IDS]);
    expect(save.treasures.owned).toHaveLength(9);
    expect(save.treasures.owned).not.toContain('qixing-jian'); // v3 内嵌宝物不被采信
    expect(LEGACY_EXPECTED.loadout).toEqual([LEGACY_EXPECTED.owned[0], LEGACY_EXPECTED.owned[1], LEGACY_EXPECTED.owned[2]]);
    // 响应可被客户端/服务端严格解析往返。
    expect(normalizeSaveV4(save)).toEqual(save);
    expect(parseSaveV4(save).save).toEqual(save);
    // 读档不写档：DB 行仍是原 v3 JSON。
    expect(saveRow(userId).save_json).toBe(rawRowBefore);
    expect(JSON.parse(saveRow(userId).save_json).schemaVersion).toBe(3);

    // 排行/成就/称号只由进度派生：与同进度 v4 空宝物存档逐项相同。
    const progressOnlyV4 = saveFromClears(
      [
        [1, '基础', 5],
        [1, '困难', 4],
        [2, '基础', 3],
      ],
      { exp: 120, inventory: { lingshi: 7, jingwen: 2 } },
    );
    expect(getRankingSummary(save)).toEqual(getRankingSummary(progressOnlyV4));
    expect(save.honor).toBe(getRankingSummary(progressOnlyV4).honor);
    const overall = await request(ctx.baseUrl, '/api/rankings/overall', { cookie: reg.cookie });
    const selfRow = overall.json.me;
    expect(selfRow).toMatchObject({ honor: 5, title: '行脚僧', totalStars: 12, clearedCombos: 3, litLevels: 2, playerLevel: 2 });

    // 旧客户端仅提交已有进度（无新内容）→ changed=false：不涨 revision、不改 updatedAt，但落库规范为 v4。
    ctx.setNow(storedAt + 5000);
    const sameProgressV3 = {
      schemaVersion: 3,
      exp: 120,
      cleared: { '1': ['基础', '困难'], '2': ['基础'] },
      bestEval: { '1': { 基础: 5, 困难: 4 }, '2': { 基础: 3 } },
      inventory: { lingshi: 7, jingwen: 2 },
      updatedAt: isoAt(storedAt + 5000),
    };
    const oldContained = await putSave(ctx.baseUrl, reg.cookie, sameProgressV3);
    expect(oldContained.status).toBe(200);
    expect(oldContained.json.revision).toBe(3);
    expect(oldContained.json.save.updatedAt).toBe(isoAt(storedAt));
    expect(oldContained.json.save.treasures).toEqual(LEGACY_EXPECTED);
    const rowAfterCanonical = saveRow(userId);
    expect(Number(rowAfterCanonical.revision)).toBe(3);
    expect(Number(rowAfterCanonical.updated_at)).toBe(storedAt);
    expect(JSON.parse(rowAfterCanonical.save_json).schemaVersion).toBe(4);
    expect(JSON.parse(rowAfterCanonical.save_json).treasures).toEqual(LEGACY_EXPECTED);

    // 旧客户端带来新进度（新增第 1 难地狱 / 更高 exp）→ revision 4；云端旧 9 件与 loadout 保持。
    ctx.setNow(storedAt + 7000);
    const oldNewProgress = await putSave(ctx.baseUrl, reg.cookie, {
      schemaVersion: 3,
      exp: 150,
      cleared: { '1': ['基础', '困难', '地狱'], '2': ['基础'] },
      bestEval: { '1': { 基础: 5, 困难: 4, 地狱: 4 }, '2': { 基础: 3 } },
      inventory: { lingshi: 20, jingwen: 2 },
      updatedAt: isoAt(storedAt + 9000),
    });
    expect(oldNewProgress.status).toBe(200);
    expect(oldNewProgress.json.revision).toBe(4);
    expect(oldNewProgress.json.save.schemaVersion).toBe(4);
    expect(oldNewProgress.json.save.exp).toBe(150);
    expect(oldNewProgress.json.save.cleared['1']).toEqual(['基础', '困难', '地狱']);
    expect(oldNewProgress.json.save.treasures).toEqual(LEGACY_EXPECTED);
    expect(oldNewProgress.json.save.updatedAt).toBe(isoAt(storedAt + 7000));
    expect(JSON.parse(saveRow(userId).save_json).schemaVersion).toBe(4);
    expect(JSON.parse(saveRow(userId).save_json).treasures).toEqual(LEGACY_EXPECTED);
  });

  it('排行/成就/称号不读宝物：同进度「宝物齐全」与「空宝物」两个账号的榜单行逐项相同', async () => {
    const rich = await registerUser(ctx.baseUrl, { nickname: '宝物齐全' });
    const plain = await registerUser(ctx.baseUrl, { nickname: '空宝物' });
    const at = T0 + 270000;
    ctx.setNow(at);
    const cleared = {};
    const bestEval = {};
    for (let nan = 1; nan <= 10; nan += 1) {
      cleared[String(nan)] = ['基础'];
      bestEval[String(nan)] = { 基础: 5 };
    }
    const progress = { cleared, bestEval, exp: 300, lingshi: 50, jingwen: 10, updatedAt: isoAt(at - 1000) };
    const richSave = v4Save({
      ...progress,
      treasures: {
        owned: [...LEGACY_EXPECTED.owned, A, B, C, D],
        loadout: [A, B, C],
      },
    });
    const plainSave = v4Save({ ...progress });
    const richRes = await putSave(ctx.baseUrl, rich.cookie, richSave);
    const plainRes = await putSave(ctx.baseUrl, plain.cookie, plainSave);
    expect(richRes.status).toBe(200);
    expect(plainRes.status).toBe(200);
    expect(richRes.json.save.treasures.owned.length).toBeGreaterThan(plainRes.json.save.treasures.owned.length);
    expect(plainRes.json.save.treasures).toEqual({ owned: [], loadout: [null, null, null] });

    // 服务器派生统计逐项相同（宝物不参与排行/成就/称号）。
    expect(getRankingSummary(richRes.json.save)).toEqual(getRankingSummary(plainRes.json.save));
    expect(richRes.json.save.honor).toBe(plainRes.json.save.honor);
    expect(richRes.json.save.playerLevel).toBe(plainRes.json.save.playerLevel);
    expect(getRankingSummary(richRes.json.save)).toMatchObject({
      honor: 30,
      title: '取经人',
      totalStars: 50,
      clearedCombos: 10,
      litLevels: 10,
      playerLevel: 4,
    });

    // 总榜：两个账号的「我的行」（me，不受分页影响；除 nickname/rank 外）逐项相同。
    const richBoard = await request(ctx.baseUrl, '/api/rankings/overall', { cookie: rich.cookie });
    const plainBoard = await request(ctx.baseUrl, '/api/rankings/overall', { cookie: plain.cookie });
    expect(richBoard.status).toBe(200);
    expect(plainBoard.status).toBe(200);
    const richRow = richBoard.json.me;
    const plainRow = plainBoard.json.me;
    expect(richRow).toBeTruthy();
    expect(plainRow).toBeTruthy();
    const metrics = ({ nickname: _n, rank: _r, isSelf: _s, ...rest }) => rest;
    expect(metrics(richRow)).toEqual(metrics(plainRow));
    expect(metrics(richRow)).toMatchObject({ honor: 30, title: '取经人', totalStars: 50, clearedCombos: 10, litLevels: 10, playerLevel: 4 });

    // 单关榜：同为 5★。
    const richLevelBoard = await request(
      ctx.baseUrl,
      `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`,
      { cookie: rich.cookie },
    );
    const plainLevelBoard = await request(
      ctx.baseUrl,
      `/api/rankings/level?nan=1&difficulty=${encodeURIComponent('基础')}`,
      { cookie: plain.cookie },
    );
    const richLevelRow = richLevelBoard.json.me;
    const plainLevelRow = plainLevelBoard.json.me;
    expect(richLevelRow).toMatchObject({ stars: 5 });
    expect(plainLevelRow).toMatchObject({ stars: 5 });
  });
});
