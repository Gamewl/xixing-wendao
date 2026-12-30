import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAVE_KEY } from '../../src/config/gameConfig';
import { applyVictory, createInitialSave, isLevelLit } from '../../src/domain/progression';
import { SaveStore, type StorageLike } from '../../src/services/saveStore';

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
