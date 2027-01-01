import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAVE_KEY, TREASURES_CONFIG } from '../../src/config/gameConfig';
import { applyVictory, createInitialSave, isLevelLit } from '../../src/domain/progression';
import {
  createInitialSaveV4,
  normalizeSaveV4,
  type SaveDataV4,
  type SaveTreasures,
} from '../../src/domain/rpg/progress';
import { LEGACY_OWNED_TREASURE_IDS } from '../../src/domain/rpg/treasureDrop';
import {
  accountSaveKey,
  SaveStore,
  type SaveV4ChangeEvent,
  type SaveV3ChangeEvent,
  type StorageLike,
} from '../../src/services/saveStore';

class FakeStorage implements StorageLike {
  readonly map = new Map<string, string>();
  failWrites = false;

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** 独立按契约推导的旧档迁移期望（目录顺序旧 9 件 + 默认 loadout 前 3 件）。 */
function expectedLegacyTreasures(): SaveTreasures {
  const legacySet = new Set(LEGACY_OWNED_TREASURE_IDS);
  const owned = TREASURES_CONFIG.treasures
    .filter((treasure) => legacySet.has(treasure.id) && treasure.source?.audit === 'approved')
    .map((treasure) => treasure.id);
  return { owned, loadout: [owned[0] ?? null, owned[1] ?? null, owned[2] ?? null] };
}

describe('SaveStore（localStorage 适配器）', () => {
  it('使用 config 中的存档 key，写入后新建实例仍可读取（模拟刷新）', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    expect(store.key).toBe(SAVE_KEY);
    expect(SAVE_KEY).toBe('xixing_wendao_save_v1');
    expect(store.persistenceAvailable).toBe(true);

    const initial = store.load();
    expect(initial.cleared).toEqual({});
    const victory = applyVictory(initial, {
      nan: 1,
      difficulty: '基础',
      correctCount: 3,
      totalQuestions: 3,
    });
    expect(store.save(victory.save)).toBe(true);
    expect(storage.map.has(SAVE_KEY)).toBe(true);

    const reloaded = new SaveStore({ storage }).load();
    expect(reloaded.cleared).toEqual({ '1': ['基础'] });
    expect(reloaded.bestScores['1']?.基础).toBe(10);
    expect(reloaded.unlockedNan).toBe(2);
    expect(isLevelLit(reloaded, 1)).toBe(true);
  });

  it('坏 JSON / 损坏字段不会抛错，回退新档并发出警告', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new FakeStorage();
    storage.map.set(SAVE_KEY, '{bad json');
    const store = new SaveStore({ storage });
    expect(store.load()).toEqual(createInitialSave());
    expect(warn).toHaveBeenCalledOnce();

    storage.map.set(SAVE_KEY, JSON.stringify({ cleared: { '1': ['基础'] }, exp: 'oops' }));
    const partiallyDamaged = store.load();
    expect(partiallyDamaged.cleared).toEqual({ '1': ['基础'] });
    expect(partiallyDamaged.exp).toBe(0);
    expect(partiallyDamaged.playerLevel).toBe(1);
  });

  it('写入异常时返回 false 且不抛出', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new FakeStorage();
    storage.failWrites = true;
    const store = new SaveStore({ storage });
    expect(store.save(createInitialSave())).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('localStorage 不可用时退回内存：同一实例仍能读回，但 save() 返回 false 表示未持久化', () => {
    const store = new SaveStore({ storage: null });
    expect(store.persistenceAvailable).toBe(false);
    const victory = applyVictory(createInitialSave(), {
      nan: 1,
      difficulty: '基础',
      correctCount: 3,
      totalQuestions: 3,
    });
    expect(store.save(victory.save)).toBe(false);
    expect(store.load().cleared).toEqual({ '1': ['基础'] });
    // 新实例无共享存储，模拟刷新后丢失（与真实 localStorage 行为区分）
    expect(new SaveStore({ storage: null }).load().cleared).toEqual({});
  });

  it('reset 可清除本地存档', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    store.save(
      applyVictory(createInitialSave(), {
        nan: 1,
        difficulty: '基础',
        correctCount: 3,
        totalQuestions: 3,
      }).save,
    );
    expect(store.load().cleared).toEqual({ '1': ['基础'] });
    store.reset();
    expect(store.load().cleared).toEqual({});
    expect(storage.map.has(SAVE_KEY)).toBe(false);
  });
});

const ACCOUNT_U1 = `${SAVE_KEY}:user:u1`;
const ACCOUNT_U2 = `${SAVE_KEY}:user:u2`;

function expSave(
  exp: number,
  cleared: Record<string, ('基础' | '困难' | '地狱')[]> = {},
  treasures?: SaveTreasures,
): SaveDataV4 {
  return normalizeSaveV4({
    ...createInitialSaveV4(),
    exp,
    cleared,
    ...(treasures !== undefined ? { treasures } : {}),
    updatedAt: '2026-02-02T02:02:02.000Z',
  });
}

function legacyV3Raw(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 3,
    exp: 150,
    playerLevel: 2,
    unlockedNan: 2,
    cleared: { '1': ['基础', '困难', '地狱'] },
    perfect: [1],
    honor: 25,
    inventory: { lingshi: 14, jingwen: 1 },
    bestEval: { '1': { 基础: 5, 困难: 4, 地狱: 3 } },
    finaleSeen: false,
    updatedAt: '2026-12-30T00:00:00.000Z',
    ...extra,
  };
}

describe('SaveStore v4 读写与迁移（读档不写档）', () => {
  it('缺失存档 → loadV4 返回 v4 新档（空宝物）；写入后 schemaVersion 4', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    expect(store.loadV4()).toEqual(createInitialSaveV4());
    expect(store.loadV4().schemaVersion).toBe(4);
    expect(store.loadV4().treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(storage.map.has(SAVE_KEY)).toBe(false); // 读档不写档
  });

  it('旧 v2 档：loadV4 迁移为 v4（进度保留 + 旧 9 件 + 默认 loadout），读档不写档，首次写入才落 v4', () => {
    const storage = new FakeStorage();
    storage.map.set(
      SAVE_KEY,
      JSON.stringify({
        schemaVersion: 2,
        exp: 150,
        playerLevel: 2,
        unlockedNan: 2,
        cleared: { '1': ['基础', '困难', '地狱'] },
        perfect: [1],
        skills: { 'guanyin-hint': 2, 'staff-strike': 1 },
        equippedSkills: ['guanyin-hint'],
        honor: 25,
        inventory: { lingshi: 14, jingwen: 1 },
        bestScores: { '1': { 基础: 10, 困难: 8, 地狱: 6 } },
        noHintClears: ['1:基础', '1:困难', '1:地狱'],
        rawPerfects: ['1:基础'],
        finaleSeen: false,
        updatedAt: '2026-12-30T00:00:00.000Z',
      }),
    );
    const rawBefore = storage.map.get(SAVE_KEY);
    const store = new SaveStore({ storage });
    const migrated = store.loadV4();
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.exp).toBe(150);
    expect(migrated.cleared).toEqual({ '1': ['基础', '困难', '地狱'] });
    expect(migrated.bestEval['1']).toEqual({ 基础: 5, 困难: 4, 地狱: 3 });
    expect(migrated.unlockedNan).toBe(2);
    expect(migrated.honor).toBe(25);
    expect(migrated.treasures).toEqual(expectedLegacyTreasures());
    // 读档不写档：localStorage 里的旧 v2 原始内容不变，没有额外创建账号缓存。
    expect(storage.map.get(SAVE_KEY)).toBe(rawBefore);
    expect(storage.map.has(ACCOUNT_U1)).toBe(false);

    // 首次写入（saveV4）才落 v4。
    expect(store.saveV4(migrated)).toBe(true);
    const stored = JSON.parse(storage.map.get(SAVE_KEY)!) as SaveDataV4;
    expect(stored.schemaVersion).toBe(4);
    expect(stored.treasures).toEqual(expectedLegacyTreasures());
    expect(stored.treasures.owned.length).toBeGreaterThan(0);
    expect(stored.bestEval['1']).toEqual({ 基础: 5, 困难: 4, 地狱: 3 });
    expect(store.loadV4()).toEqual(stored);
  });

  it('旧 v3 档：loadV4 迁移为 v4（进度完整 + 旧 9 件 + 默认 loadout），读档不写档；saveV3 兼容别名同样落 v4', () => {
    const storage = new FakeStorage();
    const rawV3 = legacyV3Raw({ treasures: { owned: ['heiying-qiang'], loadout: ['heiying-qiang'] } });
    storage.map.set(SAVE_KEY, JSON.stringify(rawV3));
    const rawBefore = storage.map.get(SAVE_KEY);
    const store = new SaveStore({ storage });

    const migrated = store.loadV4();
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.exp).toBe(150);
    expect(migrated.cleared).toEqual({ '1': ['基础', '困难', '地狱'] });
    expect(migrated.perfect).toEqual([1]);
    expect(migrated.inventory).toEqual({ lingshi: 14, jingwen: 1 });
    expect(migrated.honor).toBe(25);
    expect(migrated.treasures).toEqual(expectedLegacyTreasures());
    expect(migrated.treasures.owned).not.toContain('heiying-qiang'); // v3 内嵌伪宝物不采信
    expect(storage.map.get(SAVE_KEY)).toBe(rawBefore); // 读档不写档
    expect(store.loadGuestSaveV4()).toEqual(migrated);

    // 旧名 loadV3 现在返回同样的 v4 存档。
    expect(store.loadV3()).toEqual(migrated);

    // 旧名 saveV3 委托 saveV4：落盘 schemaVersion 4。
    expect(store.saveV3(migrated)).toBe(true);
    const stored = JSON.parse(storage.map.get(SAVE_KEY)!) as SaveDataV4;
    expect(stored.schemaVersion).toBe(4);
    expect(stored.treasures).toEqual(expectedLegacyTreasures());
  });

  it('v4 存档读写往返：own/loadout 保留并规范化；缺/坏 treasures 宽读为空；写入前清洗未知/重复/未拥有', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    const legacy = expectedLegacyTreasures();
    const [a, b] = legacy.owned;
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();

    const save = expSave(220, { '1': ['基础', '困难'] }, {
      owned: [b!, 'unknown-id', a!, b!],
      loadout: ['unknown-id', b!, a!],
    });
    expect(store.saveV4(save)).toBe(true);
    const stored = JSON.parse(storage.map.get(SAVE_KEY)!) as SaveDataV4;
    expect(stored.schemaVersion).toBe(4);
    // 目录稳定顺序 + 去重 + 未知清除；loadout 原位保槽（仅 owned 保留在原槽，其余槽 null）。
    const expectedOwned = TREASURES_CONFIG.treasures
      .filter((t) => t.source?.audit === 'approved' && [a!, b!].includes(t.id))
      .map((t) => t.id);
    expect(stored.treasures.owned).toEqual(expectedOwned);
    // loadout 原位保槽：槽 0 unknown → null；槽 1 b、槽 2 a 原位保留（不压缩成 [b, a, null]）。
    expect(stored.treasures.loadout).toEqual([null, b!, a!]);
    expect(store.loadV4()).toEqual(stored);
    expect(store.loadV4().treasures.loadout).toHaveLength(3);

    // 缺/坏 treasures 的 v4 原始档：宽读为空宝物，不报错、不迁移旧 9 件。
    const broken = { ...createInitialSaveV4(), exp: 80, cleared: { '1': ['基础'] }, treasures: undefined };
    storage.map.set(SAVE_KEY, JSON.stringify(broken));
    const loaded = store.loadV4();
    expect(loaded.exp).toBe(80);
    expect(loaded.cleared).toEqual({ '1': ['基础'] });
    expect(loaded.treasures).toEqual({ owned: [], loadout: [null, null, null] });

    storage.map.set(SAVE_KEY, JSON.stringify({ ...createInitialSaveV4(), treasures: 'oops' }));
    expect(store.loadV4().treasures).toEqual({ owned: [], loadout: [null, null, null] });
  });

  it('损坏的 v4 JSON：回退新档（空宝物）并警告；原坏档文本不被改写', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new FakeStorage();
    storage.map.set(SAVE_KEY, '{broken v4');
    const store = new SaveStore({ storage });
    expect(store.loadV4()).toEqual(createInitialSaveV4());
    expect(storage.map.get(SAVE_KEY)).toBe('{broken v4');
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('SaveStore 双存档槽（游客 + 账号缓存）', () => {
  it('游客 key 保持 SAVE_KEY，账号缓存 key 独立；旧 v2 档仍经迁移链', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    expect(store.key).toBe(SAVE_KEY);
    expect(store.accountKey('u1')).toBe(ACCOUNT_U1);
    expect(accountSaveKey(SAVE_KEY, 'u1')).toBe('xixing_wendao_save_v1:user:u1');
    expect(store.activeKey).toBe(SAVE_KEY);
    expect(store.activeSlotKind).toBe('guest');
    expect(store.activeUserId).toBeNull();

    // 旧 v2 档（10 分制）写入游客 key：loadV4 迁移为 v4，旧进度不丢。
    storage.map.set(
      SAVE_KEY,
      JSON.stringify({
        schemaVersion: 2,
        exp: 150,
        playerLevel: 2,
        unlockedNan: 2,
        cleared: { '1': ['基础', '困难', '地狱'] },
        perfect: [1],
        skills: { 'guanyin-hint': 2 },
        equippedSkills: ['guanyin-hint'],
        honor: 25,
        inventory: { lingshi: 14, jingwen: 1 },
        bestScores: { '1': { 基础: 10, 困难: 8, 地狱: 6 } },
        noHintClears: ['1:基础', '1:困难', '1:地狱'],
        rawPerfects: ['1:基础'],
        finaleSeen: false,
        updatedAt: '2026-12-30T00:00:00.000Z',
      }),
    );
    const migrated = store.loadV4();
    expect(migrated.schemaVersion).toBe(4);
    expect(migrated.exp).toBe(150);
    expect(migrated.cleared).toEqual({ '1': ['基础', '困难', '地狱'] });
    expect(migrated.bestEval['1']).toEqual({ 基础: 5, 困难: 4, 地狱: 3 });
    expect(migrated.unlockedNan).toBe(2);
    expect(migrated.honor).toBe(25);
    expect(migrated.treasures).toEqual(expectedLegacyTreasures());
    // 迁移不会额外创建/污染账号缓存
    expect(storage.map.has(ACCOUNT_U1)).toBe(false);
  });

  it('useGuest/useAccount 切换活动槽：读写隔离，账号保存不覆盖游客档，服务端 canonical 可直写活动缓存（v4 宝物保留）', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    const legacy = expectedLegacyTreasures();
    const guestSave = expSave(30, { '1': ['基础'] });
    const accountSave = expSave(80, { '1': ['基础', '困难'] }, {
      owned: [legacy.owned[0]!],
      loadout: [legacy.owned[0]!, null, null],
    });
    const canonical = expSave(120, { '1': ['基础', '困难', '地狱'] }, {
      owned: [...legacy.owned.slice(0, 2)],
      loadout: [legacy.owned[1]!, legacy.owned[0]!, null],
    });

    store.saveV4(guestSave);
    // 直接写 u1 缓存：不改变活动槽
    expect(store.writeAccountCache('u1', accountSave)).toBe(true);
    expect(store.activeSlotKind).toBe('guest');
    expect(store.activeKey).toBe(SAVE_KEY);
    expect(store.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(storage.map.get(SAVE_KEY)).toBe(JSON.stringify(normalizeSaveV4(guestSave)));
    expect(storage.map.get(ACCOUNT_U1)).toBe(JSON.stringify(normalizeSaveV4(accountSave)));

    store.useAccount('u1');
    expect(store.slot).toEqual({ kind: 'account', userId: 'u1' });
    expect(store.activeSlotKind).toBe('account');
    expect(store.activeUserId).toBe('u1');
    expect(store.activeKey).toBe(ACCOUNT_U1);
    expect(store.loadV4()).toEqual(normalizeSaveV4(accountSave));
    expect(store.loadV4().treasures).toEqual(accountSave.treasures);
    expect(store.loadAccountSaveV4('u1')).toEqual(normalizeSaveV4(accountSave));
    expect(store.loadGuestSaveV4()).toEqual(normalizeSaveV4(guestSave));
    expect(store.hasAccountCache('u1')).toBe(true);
    expect(store.hasAccountCache('nobody')).toBe(false);
    expect(store.loadAccountSaveV4('nobody')).toBeNull();

    // 账号槽保存只写账号 key，游客 key 与游客读取不变；宝物随 canonical 落盘。
    store.saveV4(canonical);
    expect(storage.map.get(SAVE_KEY)).toBe(JSON.stringify(normalizeSaveV4(guestSave)));
    expect(storage.map.get(ACCOUNT_U1)).toBe(JSON.stringify(normalizeSaveV4(canonical)));
    expect(store.loadGuestSaveV4()).toEqual(normalizeSaveV4(guestSave));
    expect(store.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(store.loadV4().treasures).toEqual(canonical.treasures);

    // 切回游客槽后 loadV4 读回游客档（模拟退出/删除账号后的场景）。
    store.useGuest();
    expect(store.activeKey).toBe(SAVE_KEY);
    expect(store.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(new SaveStore({ storage }).loadV4()).toEqual(normalizeSaveV4(guestSave));

    // 服务端 canonical 写活动账号缓存：直接写、不切换槽、立即可读（含宝物清洗规范化）。
    store.useAccount('u1');
    const serverCanonical = expSave(999, { '1': ['基础'] }, {
      owned: [legacy.owned[0]!, 'unknown-id'],
      loadout: [legacy.owned[0]!, 'unknown-id', null],
    });
    expect(store.writeAccountCache('u1', serverCanonical)).toBe(true);
    expect(store.loadV4()).toEqual(normalizeSaveV4(serverCanonical));
    expect(store.loadV4().treasures.loadout).toEqual([legacy.owned[0]!, null, null]);
    expect(JSON.parse(storage.map.get(ACCOUNT_U1)!).treasures).toEqual(
      normalizeSaveV4(serverCanonical).treasures,
    );
  });

  it('onSaveV4 只在活动槽保存时触发；直接写账号缓存/canonical 不触发；取消订阅生效；旧 onSaveV3 别名同样收到 V4 事件', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    const events: SaveV4ChangeEvent[] = [];
    const aliasEvents: SaveV3ChangeEvent[] = [];
    const unsubscribe = store.onSaveV4((event) => events.push(event));
    const unsubscribeAlias = store.onSaveV3((event) => aliasEvents.push(event));

    const guestSave = expSave(30);
    store.saveV4(guestSave);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ slot: 'guest', userId: null, persisted: true });
    expect(events[0]!.save).toEqual(normalizeSaveV4(guestSave));
    expect(events[0]!.save.schemaVersion).toBe(4);
    expect(events[0]!.save.treasures).toEqual(guestSave.treasures);
    expect(aliasEvents).toHaveLength(1);
    expect(aliasEvents[0]).toEqual(events[0]);

    // 非活动账号缓存写入：不触发保存监听（不会误上传）。
    store.writeAccountCache('u2', expSave(50));
    store.writeAccountCache('u1', expSave(60));
    expect(events).toHaveLength(1);
    expect(aliasEvents).toHaveLength(1);

    store.useAccount('u1');
    const accountSave = expSave(70, {}, {
      owned: [expectedLegacyTreasures().owned[0]!],
      loadout: [expectedLegacyTreasures().owned[0]!, null, null],
    });
    store.saveV4(accountSave);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ slot: 'account', userId: 'u1', persisted: true });
    expect(events[1]!.save).toEqual(normalizeSaveV4(accountSave));
    expect(events[1]!.save.treasures).toEqual(accountSave.treasures);
    expect(aliasEvents).toHaveLength(2);

    // 服务端 canonical 回写活动账号缓存：不触发上传监听（避免同步死循环）。
    store.writeAccountCache('u1', expSave(80));
    expect(events).toHaveLength(2);
    expect(store.loadV4()).toEqual(normalizeSaveV4(expSave(80)));

    // 写另一个账号缓存也不触发。
    store.writeAccountCache('u2', expSave(90));
    expect(events).toHaveLength(2);

    unsubscribe();
    unsubscribeAlias();
    store.saveV4(expSave(100));
    expect(events).toHaveLength(2);
    expect(aliasEvents).toHaveLength(2);
  });

  it('旧 saveV3 别名触发 onSaveV4（云同步链路不回归）', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    const events: SaveV4ChangeEvent[] = [];
    store.onSaveV4((event) => events.push(event));
    const save = expSave(30, { '1': ['基础'] });
    expect(store.saveV3(save)).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]!.save.schemaVersion).toBe(4);
    expect(events[0]!.save).toEqual(normalizeSaveV4(save));
  });

  it('监听器抛错不影响 saveV4 结果与后续监听器', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    const seen: SaveV4ChangeEvent[] = [];
    store.onSaveV4(() => {
      throw new Error('listener boom');
    });
    store.onSaveV4((event) => seen.push(event));
    const save = expSave(30);
    expect(store.saveV4(save)).toBe(true);
    expect(seen).toHaveLength(1);
    expect(store.loadV4()).toEqual(normalizeSaveV4(save));
    expect(warn).toHaveBeenCalledOnce();
  });

  it('存储不可用/写入异常时 saveV4 仍通知监听（persisted=false）且不抛错；本地不假装已保存', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const memoryStore = new SaveStore({ storage: null });
    const memoryEvents: SaveV4ChangeEvent[] = [];
    memoryStore.onSaveV4((event) => memoryEvents.push(event));
    const save = expSave(30, {}, {
      owned: [expectedLegacyTreasures().owned[0]!],
      loadout: [expectedLegacyTreasures().owned[0]!, null, null],
    });
    expect(memoryStore.saveV4(save)).toBe(false);
    expect(memoryEvents).toHaveLength(1);
    expect(memoryEvents[0]).toMatchObject({ slot: 'guest', userId: null, persisted: false });
    expect(memoryEvents[0]!.save).toEqual(normalizeSaveV4(save));
    expect(memoryEvents[0]!.save.treasures).toEqual(save.treasures);
    // 内存回退仍可读回（与原行为一致）。
    expect(memoryStore.loadV4()).toEqual(normalizeSaveV4(save));

    const storage = new FakeStorage();
    storage.failWrites = true;
    const failStore = new SaveStore({ storage });
    const failEvents: SaveV4ChangeEvent[] = [];
    failStore.onSaveV4((event) => failEvents.push(event));
    expect(failStore.saveV4(save)).toBe(false);
    expect(failEvents).toHaveLength(1);
    expect(failEvents[0]).toMatchObject({ slot: 'guest', userId: null, persisted: false });
    // 写入异常时本地仍是旧档，但事件携带本次规范化存档供云同步使用。
    expect(failStore.loadV4()).toEqual(createInitialSaveV4());
    expect(failEvents[0]!.save).toEqual(normalizeSaveV4(save));
    expect(failEvents[0]!.save.treasures).toEqual(save.treasures);
    expect(warn).toHaveBeenCalled();
  });

  it('clearAccountCache 只清指定账号缓存，不动游客档；reset 清当前活动槽', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage });
    const guestSave = expSave(30, { '1': ['基础'] });
    store.saveV4(guestSave);
    store.writeAccountCache('u1', expSave(50));
    store.writeAccountCache('u2', expSave(60));

    store.clearAccountCache('u1');
    expect(storage.map.has(ACCOUNT_U1)).toBe(false);
    expect(storage.map.has(ACCOUNT_U2)).toBe(true);
    expect(storage.map.has(SAVE_KEY)).toBe(true);
    expect(store.loadGuestSaveV4()).toEqual(normalizeSaveV4(guestSave));

    // clearAccountCache 不改变活动槽（调用方负责切游客）；缓存已清时读出新档。
    store.useAccount('u2');
    store.clearAccountCache('u2');
    expect(store.activeSlotKind).toBe('account');
    expect(store.loadV4()).toEqual(createInitialSaveV4());

    // reset 清当前活动槽：账号槽时不动游客 key。
    store.writeAccountCache('u2', expSave(70));
    store.reset();
    expect(storage.map.has(ACCOUNT_U2)).toBe(false);
    expect(storage.map.has(SAVE_KEY)).toBe(true);
    expect(store.loadGuestSaveV4()).toEqual(normalizeSaveV4(guestSave));

    // 游客槽时 reset 仍清游客 key（既有语义）。
    store.useGuest();
    store.reset();
    expect(storage.map.has(SAVE_KEY)).toBe(false);
  });

  it('损坏的账号缓存视为无缓存：loadAccountSaveV4 返回 null、不抛错、不改为新档覆盖', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new FakeStorage();
    storage.map.set(ACCOUNT_U1, '{broken json');
    const store = new SaveStore({ storage });
    expect(store.hasAccountCache('u1')).toBe(true);
    expect(store.loadAccountSaveV4('u1')).toBeNull();
    expect(storage.map.get(ACCOUNT_U1)).toBe('{broken json');
    expect(warn).toHaveBeenCalledOnce();
  });

  it('账号缓存 key 基于自定义 key 并编码特殊字符；非法 userId 被拒绝', () => {
    const storage = new FakeStorage();
    const store = new SaveStore({ storage, key: 'custom_save' });
    expect(store.key).toBe('custom_save');
    expect(store.accountKey('a:b')).toBe('custom_save:user:a%3Ab');
    store.writeAccountCache('a:b', expSave(30));
    expect(storage.map.has('custom_save:user:a%3Ab')).toBe(true);
    expect(storage.map.has('custom_save')).toBe(false);
    store.useAccount('a:b');
    expect(store.loadV4()).toEqual(normalizeSaveV4(expSave(30)));
    expect(() => store.useAccount('  ')).toThrow();
    expect(() => accountSaveKey(SAVE_KEY, '')).toThrow();
  });
});
