import type { Page } from '@playwright/test';
import { SAVE_KEY } from './helpers';

/**
 * E2E 存档预置（v3 横屏回合制）：
 * - 默认每测试独立 browser context，localStorage 天然为空 = 新档；
 * - clearSave 用于「失败零写入」等需要显式清档的用例（每次导航前执行）；
 * - seedSave 用于注入预置档（仅在 key 不存在时写入）。
 */

/** 每次导航前清空存档 key（显式新档）。 */
export async function clearSave(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    window.localStorage.removeItem(key);
  }, SAVE_KEY);
}

/** 仅在存档 key 不存在时注入预置档。 */
export async function seedSave(page: Page, save: unknown): Promise<void> {
  await page.addInitScript(
    ({ key, value }) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, JSON.stringify(value));
    },
    { key: SAVE_KEY, value: save },
  );
}

export interface V3PresetOptions {
  /** 前 N 难已点亮「基础」（bestEval 3★），exp 按 N×40 累积。 */
  nanCount?: number;
  finaleSeen?: boolean;
  lingshi?: number;
  jingwen?: number;
}

/** 构造 v3 档（顺序点亮前 N 难基础）。 */
export function makeSaveV3(options: V3PresetOptions = {}): Record<string, unknown> {
  const { nanCount = 0, finaleSeen = false, lingshi = 0, jingwen = 0 } = options;
  const cleared: Record<string, string[]> = {};
  const bestEval: Record<string, { 基础: number }> = {};
  for (let nan = 1; nan <= nanCount; nan += 1) {
    cleared[String(nan)] = ['基础'];
    bestEval[String(nan)] = { 基础: 3 };
  }
  return {
    schemaVersion: 3,
    exp: nanCount * 40,
    cleared,
    bestEval,
    inventory: { lingshi, jingwen },
    finaleSeen,
    updatedAt: '2026-12-30T00:00:00.000Z',
  };
}
