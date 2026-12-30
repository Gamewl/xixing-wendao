import { SAVE_KEY } from '../config/gameConfig';
import {
  createInitialSave,
  normalizeSave,
  type SaveData,
} from '../domain/progression';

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

/**
 * 本地存档适配器：默认使用浏览器 localStorage（key 来自 config/project.config.json）。
 * 读档失败/坏档回退为新档；存储不可用时退回内存，并通过 save() 返回值提示无法持久化。
 */
export class SaveStore {
  private readonly storage: StorageLike;
  private readonly memoryFallback = new MemoryStorage();
  readonly key: string;

  constructor(options: SaveStoreOptions = {}) {
    const chosen =
      options.storage !== undefined ? options.storage : resolveBrowserStorage();
    this.storage = chosen ?? this.memoryFallback;
    this.key = options.key ?? SAVE_KEY;
  }

  get persistenceAvailable(): boolean {
    return this.storage !== this.memoryFallback;
  }

  load(): SaveData {
    try {
      const raw = this.storage.getItem(this.key);
      if (!raw) return createInitialSave();
      return normalizeSave(JSON.parse(raw) as unknown);
    } catch (error) {
      console.warn('[西行问道] 读取本地存档失败，已回退为新档。', error);
      return createInitialSave();
    }
  }

  /**
   * 写入本地存档。
   * @returns 是否已持久化到 localStorage；退回内存或写入异常时返回 false。
   */
  save(save: SaveData): boolean {
    try {
      const normalized = normalizeSave(save);
      this.storage.setItem(this.key, JSON.stringify(normalized));
      return this.persistenceAvailable;
    } catch (error) {
      console.warn('[西行问道] 写入本地存档失败。', error);
      return false;
    }
  }

  reset(): void {
    try {
      this.storage.removeItem(this.key);
    } catch (error) {
      console.warn('[西行问道] 清除本地存档失败。', error);
    }
  }
}
