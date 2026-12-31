import { SAVE_KEY } from '../config/gameConfig';
import {
  createInitialSave,
  normalizeSave,
  type SaveData,
} from '../domain/progression';
import {
  createInitialSaveV3,
  normalizeSaveV3,
  type SaveDataV3,
} from '../domain/rpg/progress';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

class MemoryStorage implements StorageLike {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

function resolveBrowserStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const probeKey = '__xixing_wendao_probe__';
    window.localStorage.setItem(probeKey, '1');
    window.localStorage.removeItem(probeKey);
    return window.localStorage;
  } catch {
    return null;
  }
}

export interface SaveStoreOptions {
  storage?: StorageLike | null;
  key?: string;
}

export type SaveSlotKind = 'guest' | 'account';

export interface SaveSlot {
  kind: SaveSlotKind;
  /** 账号槽所属用户 id；游客槽为 null。 */
  userId: string | null;
}

/** `saveV3` 成功规范化后的本地保存事件（云同步监听使用）。 */
export interface SaveV3ChangeEvent {
  /** 本次写入的规范化 v3 存档。 */
  save: SaveDataV3;
  /** 本次写入的活动槽：guest 或 account。 */
  slot: SaveSlotKind;
  /** 活动槽为用户账号时的 userId；游客槽为 null。 */
  userId: string | null;
  /** 是否成功持久化到真实存储；false 表示仅内存或写入异常，但事件仍会发出。 */
  persisted: boolean;
}

export type SaveV3Listener = (event: SaveV3ChangeEvent) => void;

/** 账号本地缓存 key 的固定片段：`<游客存档 key>:user:<userId>`。 */
export const ACCOUNT_SAVE_KEY_SEGMENT = ':user:';

export function isValidAccountUserId(userId: unknown): userId is string {
  return typeof userId === 'string' && userId.trim().length > 0;
}

/** 账号本地缓存 key（与游客 key 隔离，避免互相覆盖）。 */
export function accountSaveKey(baseKey: string, userId: string): string {
  if (!isValidAccountUserId(userId)) {
    throw new Error('账号存档槽需要有效的用户 id');
  }
  return `${baseKey}${ACCOUNT_SAVE_KEY_SEGMENT}${encodeURIComponent(userId)}`;
}

/**
 * 本地存档适配器：默认使用浏览器 localStorage（游客 key 来自 config/project.config.json）。
 * - 游客槽 key 固定为 `SAVE_KEY`（xixing_wendao_save_v1），v1→v2→v3 迁移仍走原有读取链；
 * - 账号槽 key 为 `xixing_wendao_save_v1:user:<id>`，每个账号独立缓存；
 * - `loadV3()/saveV3()` 作用于当前活动槽；`useGuest()/useAccount(userId)` 切换活动槽。
 * 读档失败/坏档回退为新档；存储不可用时退回内存，并通过返回值提示无法持久化。
 */
export class SaveStore {
  private readonly storage: StorageLike;
  private readonly memoryFallback = new MemoryStorage();
  /** 游客槽 key（构造时的 base key，默认 SAVE_KEY）。 */
  readonly key: string;
  private activeSlotValue: SaveSlot = { kind: 'guest', userId: null };
  private readonly saveV3Listeners = new Set<SaveV3Listener>();

  constructor(options: SaveStoreOptions = {}) {
    const chosen =
      options.storage !== undefined ? options.storage : resolveBrowserStorage();
    this.storage = chosen ?? this.memoryFallback;
    this.key = options.key ?? SAVE_KEY;
  }

  get persistenceAvailable(): boolean {
    return this.storage !== this.memoryFallback;
  }

  /** 当前活动槽（返回副本，避免外部修改内部状态）。 */
  get slot(): SaveSlot {
    return { ...this.activeSlotValue };
  }

  get activeSlotKind(): SaveSlotKind {
    return this.activeSlotValue.kind;
  }

  /** 当前活动槽所属用户 id；游客槽为 null。 */
  get activeUserId(): string | null {
    return this.activeSlotValue.userId;
  }

  /** 当前活动槽对应的存储 key。 */
  get activeKey(): string {
    return this.keyForSlot(this.activeSlotValue);
  }

  /** 切回游客槽：后续 loadV3()/saveV3() 读写游客档，游客档内容不变。 */
  useGuest(): void {
    this.activeSlotValue = { kind: 'guest', userId: null };
  }

  /** 切到指定账号槽：后续 loadV3()/saveV3() 读写该账号本地缓存。 */
  useAccount(userId: string): void {
    if (!isValidAccountUserId(userId)) {
      throw new Error('账号存档槽需要有效的用户 id');
    }
    this.activeSlotValue = { kind: 'account', userId };
  }

  /** 账号本地缓存 key（只读计算，不要求当前活动槽是该账号）。 */
  accountKey(userId: string): string {
    return accountSaveKey(this.key, userId);
  }

  private keyForSlot(slot: SaveSlot): string {
    return slot.kind === 'account' && slot.userId !== null
      ? accountSaveKey(this.key, slot.userId)
      : this.key;
  }

  private readV3At(key: string, fallbackToInitial: boolean): SaveDataV3 | null {
    try {
      const raw = this.storage.getItem(key);
      if (!raw) return fallbackToInitial ? createInitialSaveV3() : null;
      return normalizeSaveV3(JSON.parse(raw) as unknown);
    } catch (error) {
      console.warn('[西行问道] 读取本地存档失败，已回退为新档。', error);
      return fallbackToInitial ? createInitialSaveV3() : null;
    }
  }

  load(): SaveData {
    try {
      const raw = this.storage.getItem(this.activeKey);
      if (!raw) return createInitialSave();
      return normalizeSave(JSON.parse(raw) as unknown);
    } catch (error) {
      console.warn('[西行问道] 读取本地存档失败，已回退为新档。', error);
      return createInitialSave();
    }
  }

  /** v3（横屏回合制）读取：宽容清洗 + v1/v2 迁移链；作用于当前活动槽。 */
  loadV3(): SaveDataV3 {
    return this.readV3At(this.activeKey, true) as SaveDataV3;
  }

  /** 无论当前活动槽是什么，读取游客档（不切换活动槽、不触发事件）；缺失/损坏回退新档。 */
  loadGuestSaveV3(): SaveDataV3 {
    return this.readV3At(this.key, true) as SaveDataV3;
  }

  /**
   * 读取指定账号的本地缓存（不切换活动槽、不触发事件）。
   * @returns 无缓存或缓存损坏时返回 null（调用方应改用服务器存档）。
   */
  loadAccountSaveV3(userId: string): SaveDataV3 | null {
    return this.readV3At(accountSaveKey(this.key, userId), false);
  }

  /** 指定账号是否存在本地缓存（不解析内容）。 */
  hasAccountCache(userId: string): boolean {
    try {
      return this.storage.getItem(accountSaveKey(this.key, userId)) !== null;
    } catch {
      return false;
    }
  }

  /**
   * 直接写入指定账号的本地缓存（服务端 canonical 回写等场景）。
   * 不改变活动槽、不触发保存监听，避免同步结果再次入队。
   * @returns 是否已持久化到真实存储；写入异常返回 false 且不抛出。
   */
  writeAccountCache(userId: string, save: SaveDataV3): boolean {
    const key = accountSaveKey(this.key, userId);
    try {
      const normalized = normalizeSaveV3(save);
      this.storage.setItem(key, JSON.stringify(normalized));
      return this.persistenceAvailable;
    } catch (error) {
      console.warn('[西行问道] 写入账号本地缓存失败。', error);
      return false;
    }
  }

  /** 清除指定账号的本地缓存；不影响游客档，不改变活动槽（调用方负责切回游客槽）。 */
  clearAccountCache(userId: string): void {
    const key = accountSaveKey(this.key, userId);
    try {
      this.storage.removeItem(key);
    } catch (error) {
      console.warn('[西行问道] 清除账号本地缓存失败。', error);
    }
  }

  /**
   * 写入本地存档。
   * @returns 是否已持久化到 localStorage；退回内存或写入异常时返回 false。
   */
  save(save: SaveData): boolean {
    try {
      const normalized = normalizeSave(save);
      this.storage.setItem(this.activeKey, JSON.stringify(normalized));
      return this.persistenceAvailable;
    } catch (error) {
      console.warn('[西行问道] 写入本地存档失败。', error);
      return false;
    }
  }

  /**
   * v3 写入（当前活动槽）：先规范化，再写入。
   * - 规范化成功后总是通知 `onSaveV3` 监听（即使 localStorage 写入失败/退回内存），
   *   云同步不应因本机存储不可用而被跳过；
   * - 返回值仍表示是否真正持久化到本地（失败返回 false，不假装已保存）。
   */
  saveV3(save: SaveDataV3): boolean {
    let normalized: SaveDataV3;
    try {
      normalized = normalizeSaveV3(save);
    } catch (error) {
      console.warn('[西行问道] 写入本地存档失败。', error);
      return false;
    }
    const slot = { ...this.activeSlotValue };
    let persisted = false;
    try {
      this.storage.setItem(this.activeKey, JSON.stringify(normalized));
      persisted = this.persistenceAvailable;
    } catch (error) {
      console.warn('[西行问道] 写入本地存档失败。', error);
    }
    this.notifySaveV3({ save: normalized, slot: slot.kind, userId: slot.userId, persisted });
    return persisted;
  }

  /**
   * 订阅活动槽的 v3 保存事件（规范化成功后触发；非活动账号缓存写入不触发）。
   * @returns 取消订阅函数。
   */
  onSaveV3(listener: SaveV3Listener): () => void {
    this.saveV3Listeners.add(listener);
    return () => {
      this.saveV3Listeners.delete(listener);
    };
  }

  private notifySaveV3(event: SaveV3ChangeEvent): void {
    for (const listener of [...this.saveV3Listeners]) {
      try {
        listener({ save: event.save, slot: event.slot, userId: event.userId, persisted: event.persisted });
      } catch (error) {
        // 监听器异常不影响本地保存结果，也不阻断其他监听器。
        console.warn('[西行问道] 存档变更监听执行失败。', error);
      }
    }
  }

  /** 清除当前活动槽的本地存档（游客槽时与原语义一致）。 */
  reset(): void {
    try {
      this.storage.removeItem(this.activeKey);
    } catch (error) {
      console.warn('[西行问道] 清除本地存档失败。', error);
    }
  }
}
