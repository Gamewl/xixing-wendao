import type { Page } from '@playwright/test';
import { SAVE_KEY } from './helpers';

/**
 * E2E 存档预置（V2.4 存档 v4 横屏回合制 + 西游法宝录）：
 * - 默认每测试独立 browser context，localStorage 天然为空 = 新档；
 * - clearSave 用于「失败零写入」等需要显式清档的用例（每次导航前执行）；
 * - seedSave 用于注入预置档（仅在 key 不存在时写入）；
 * - makeSaveV4：v4 新档夹具（schemaVersion 4；treasures.owned=[]、loadout=[null,null,null]，不预送）；
 * - makeLegacySaveV3 / makeSaveV3：v3 旧档迁移夹具（schemaVersion 3、无 treasures，用于验证旧 9 件+默认 loadout 迁移与旧客户端 PUT 保护）。
 *
 * 存档 v4 断言清单（历史清单；QA 已按 4 更新这些断言，本文件不改其他 spec）：
 * - tests/e2e/game.spec.ts:68（新档 toMatchObject.schemaVersion → 4）、:194/:196（胜利写档 schemaVersion → 4）、
 *   :202/:206（readStoredSave schemaVersion → 4；并断言新档/未掉落时 treasures 空）、:232（失败零写入快照 schemaVersion → 4）；
 * - tests/e2e/account.spec.ts:118（退出后游客档 schemaVersion → 4）；
 * - tests/e2e/no-assets.spec.ts:35（无素材态写档 schemaVersion → 4）；
 * - 新增 v4 断言：新档 snap.save.treasures === { owned: [], loadout: [null,null,null] }；
 *   第 11 难基础首通快速战斗掉落黑缨枪后 owned 含 'heiying-qiang'、loadout 第 1 槽自动携带、刷新结算不重抽；
 *   账号合并/旧客户端 PUT 后云端 owned 不清空（可用 makeLegacySaveV3 + /api/save 验证）。
 * 注意 loadout 语义：原位保槽（0/1/2 即槽位；卸下 0 槽保持 [null, B, C]；不压缩、不前移）。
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

export interface V4PresetOptions {
  /** 前 N 难已点亮「基础」（bestEval 3★），exp 按 N×40 累积。 */
  nanCount?: number;
  finaleSeen?: boolean;
  lingshi?: number;
  jingwen?: number;
  /** 可选宝物预置；缺省为空宝物（新档不预送）。 */
  treasures?: { owned?: string[]; loadout?: (string | null)[] };
  /** 便捷别名：与 treasures.owned / treasures.loadout 等价（同时给出时以 treasures 为准）。 */
  owned?: string[];
  loadout?: (string | null)[];
}

/** 构造 v4 档（顺序点亮前 N 难基础；默认空宝物）。 */
export function makeSaveV4(options: V4PresetOptions = {}): Record<string, unknown> {
  const { nanCount = 0, finaleSeen = false, lingshi = 0, jingwen = 0, treasures } = options;
  const cleared: Record<string, string[]> = {};
  const bestEval: Record<string, { 基础: number }> = {};
  for (let nan = 1; nan <= nanCount; nan += 1) {
    cleared[String(nan)] = ['基础'];
    bestEval[String(nan)] = { 基础: 3 };
  }
  const owned = [...(treasures?.owned ?? options.owned ?? [])];
  const rawLoadout = treasures?.loadout ?? options.loadout ?? [];
  const loadout: (string | null)[] = [null, null, null];
  for (let index = 0; index < 3; index += 1) loadout[index] = rawLoadout[index] ?? null;
  return {
    schemaVersion: 4,
    exp: nanCount * 40,
    cleared,
    bestEval,
    inventory: { lingshi, jingwen },
    finaleSeen,
    treasures: { owned, loadout },
    updatedAt: '2026-12-30T00:00:00.000Z',
  };
}

export interface V3PresetOptions {
  /** 前 N 难已点亮「基础」（bestEval 3★），exp 按 N×40 累积。 */
  nanCount?: number;
  finaleSeen?: boolean;
  lingshi?: number;
  jingwen?: number;
}

/**
 * 构造旧版 v3 档（schemaVersion 3、无 treasures 字段）：用于迁移/E2E 旧客户端保护验证。
 * 读入客户端或服务端后应迁移为 v4：旧进度保留 + 旧 9 件 owned + 默认 loadout（目录顺序前 3 件）。
 */
export function makeLegacySaveV3(options: V3PresetOptions = {}): Record<string, unknown> {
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

/** v3 旧档迁移夹具（schemaVersion 3、无 treasures）。*/
export function makeSaveV3(options: V3PresetOptions = {}): Record<string, unknown> {
  return makeLegacySaveV3(options);
}
