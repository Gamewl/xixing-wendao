import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { DebugSnapshot, Rect } from '../../src/app/debug';
import type { Difficulty } from '../../src/data/types';
import {
  BANK,
  SAVE_KEY,
  chooseCombatOption,
  clickButton,
  clickRect,
  collectErrors,
  expectNoErrors,
  fightToEnd,
  gotoCombat,
  gotoMenu,
  readStoredSave,
  saveScreenshot,
  snapshot,
  waitForCombat,
  waitForScene,
} from './helpers';
import { makeLegacySaveV3, makeSaveV4, seedSave } from './presets';

/**
 * V2.4 西游法宝录 / 宝物掉落 E2E（issue #3）：
 * - t1 图鉴：18 件目录（17 可掉 + 旧版照妖镜）、4×2 分页、动态序列帧、筛选、未获得详情禁用携带、旧版标识、Esc 回原页；
 * - t2 宝物栏：实档保存（updatedAt）、槽位选择/交换/卸下、详情携带、三项持久化与 reload 保持；
 * - t3 战斗携带/使用（属性公式、仅列携带、答对生效/答错消耗/用尽禁用/未携带置灰、次数重置）；
 * - t4 掉落与结算：第 11 难基础首通必掉黑缨枪、自动入槽、结算卡、刷新不重抽、非首通/无锚点不掉落、满槽不替换、失败零写入；
 * - t5 极品仅地狱首通（第 62 难地狱必掉阴阳二气瓶；基础/困难权重 0 不掉）；
 * - t6 减弱动效静帧；无素材态见 no-assets.spec.ts；
 * - t7 存档 v4：v3 旧档迁移（读档不写档 → 旧 9 件 + 默认三槽 → 首次写档才落 v4）；
 * - 云存档（owned 并集 / loadout 较新 / 旧客户端 v3 PUT 不清空云端宝物）由 tests/api/progress、saves 与 unit 覆盖，
 *   本文件不重复 E2E；E2E 云合并回归见 account.spec.ts u1–u5。
 */

interface CatalogTreasure {
  id: string;
  name: string;
  rarity: string;
  legacy?: boolean;
  usesPerBattle: number;
  stats: { atkPct: number; defPct: number; hpPct: number };
  drop: { enabled: boolean; levels: number[]; enemyIds: string[]; weight: number };
  effect?: { kind: string; status?: string; scope?: string };
  extraEffects?: { kind: string; status?: string }[];
  description?: string;
}

const CATALOG = (
  JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'config/treasures.json'), 'utf8')) as {
    treasures: CatalogTreasure[];
  }
).treasures;
const CATALOG_IDS = CATALOG.map((t) => t.id);
const COLLECTIBLE = CATALOG.filter((t) => !t.legacy && t.drop.enabled);
const LEGACY_IDS = CATALOG.filter((t) => t.legacy === true).map((t) => t.id);
const FX_SETTINGS_KEY = 'xixing_wendao_fx_settings_v1';

const SAFE = 24;
const W = 1280;
const H = 720;

/** 断言矩形完全落在 1280×720 画框安全区内（Rect 为中心点 + 宽高）。 */
function expectInSafeFrame(rect: Rect, label: string, margin = SAFE): void {
  expect(rect.width, `${label} 宽应为正`).toBeGreaterThan(0);
  expect(rect.height, `${label} 高应为正`).toBeGreaterThan(0);
  expect(rect.x - rect.width / 2, `${label} 左越出安全区`).toBeGreaterThanOrEqual(margin);
  expect(rect.x + rect.width / 2, `${label} 右越出安全区`).toBeLessThanOrEqual(W - margin);
  expect(rect.y - rect.height / 2, `${label} 上越出安全区`).toBeGreaterThanOrEqual(margin);
  expect(rect.y + rect.height / 2, `${label} 下越出安全区`).toBeLessThanOrEqual(H - margin);
}

/** 断言 inner 完全落在 outer 内（margin 为内缩）。 */
function expectWithin(inner: Rect, outer: Rect, label: string, margin = 8): void {
  expect(inner.x - inner.width / 2, `${label} 左越出容器`).toBeGreaterThanOrEqual(outer.x - outer.width / 2 + margin);
  expect(inner.x + inner.width / 2, `${label} 右越出容器`).toBeLessThanOrEqual(outer.x + outer.width / 2 - margin);
  expect(inner.y - inner.height / 2, `${label} 上越出容器`).toBeGreaterThanOrEqual(outer.y - outer.height / 2 + margin);
  expect(inner.y + inner.height / 2, `${label} 下越出容器`).toBeLessThanOrEqual(outer.y + outer.height / 2 - margin);
}

function codexTreasures(snap: DebugSnapshot) {
  const treasures = snap.codex?.treasures;
  expect(treasures, 'codex.treasures 应存在（宝物页签）').toBeTruthy();
  return treasures!;
}

/** 等待宝物页签切换完成并渲染出首屏卡片。 */
async function openTreasureTab(page: Page): Promise<DebugSnapshot> {
  await page.waitForFunction(
    () => {
      const s = window.__XIXING__?.getSnapshot();
      return s?.scene === 'CodexScene' && s.codex?.tab === 'treasures' && s.codex.treasures !== null;
    },
    null,
    { timeout: 15_000 },
  );
  await expect
    .poll(async () => codexTreasures(await snapshot(page)).animatedCount, { timeout: 12_000 })
    .toBeGreaterThan(0);
  await page.waitForTimeout(260);
  return snapshot(page);
}

/** 等待当前页全部卡片动画都启动（减弱动效/缺素材场景不适用）。 */
async function waitAnimatedCount(page: Page, expected: number): Promise<void> {
  await expect.poll(async () => codexTreasures(await snapshot(page)).animatedCount, { timeout: 12_000 }).toBe(expected);
}

/** 连续两次采样，断言给定取帧函数的返回值在 400ms 内发生变化（序列帧真循环）。 */
async function expectFramesAdvance(page: Page, read: (snap: DebugSnapshot) => number | null | undefined, label: string): Promise<void> {
  const first = read(await snapshot(page));
  expect(typeof first, `${label} 应可读帧号`).toBe('number');
  await expect
    .poll(async () => read(await snapshot(page)), { timeout: 5000, message: `${label} 帧号应持续变化（非静帧）` })
    .not.toBe(first);
}

async function gotoCodexFromMenu(page: Page): Promise<DebugSnapshot> {
  const menu = await gotoMenu(page);
  expect(menu.buttons.codex, '主菜单应有图鉴入口').toBeTruthy();
  await clickButton(page, menu.buttons.codex!, 300);
  await waitForScene(page, 'CodexScene');
  await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex !== null, null, { timeout: 10_000 });
  await page.waitForTimeout(300);
  return snapshot(page);
}

/** 等待战斗可操作（入场/演出结束、无题卷/菜单、当前行动者普攻按钮可用）。 */
async function waitCombatReady(page: Page): Promise<DebugSnapshot> {
  await page.waitForFunction(
    () => {
      const c = window.__XIXING__?.getSnapshot().combat;
      if (!c || c.presentationBusy || c.question || c.menu || c.result) return false;
      if (!c.rosterEntrance.done) return false;
      return Boolean(c.actions.find((a) => a.kind === 'attack')?.enabled);
    },
    null,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(200);
  return snapshot(page);
}

/** 与领域同口径的宝物属性合计（单件 clamp 0.08、合计 clamp 0.20）。 */
function combatTreasureStats(ids: readonly string[]): { atkPct: number; defPct: number; hpPct: number } {
  let atk = 0;
  let def = 0;
  let hp = 0;
  for (const id of ids) {
    const s = CATALOG.find((t) => t.id === id)!.stats;
    atk += Math.min(0.08, Math.max(0, s.atkPct));
    def += Math.min(0.08, Math.max(0, s.defPct));
    hp += Math.min(0.08, Math.max(0, s.hpPct));
  }
  return { atkPct: Math.min(0.2, atk), defPct: Math.min(0.2, def), hpPct: Math.min(0.2, hp) };
}

/** 打开宝物子菜单并等待渲染完成。 */
async function openArtifactMenu(page: Page): Promise<DebugSnapshot> {
  await waitCombatReady(page);
  const snap = await snapshot(page);
  const action = snap.combat!.actions.find((a) => a.kind === 'artifact');
  expect(action, '应有宝物行动').toBeTruthy();
  expect(action!.enabled, '携带宝物时「宝物」行动应可用').toBe(true);
  await clickButton(page, snap.buttons['action-artifact']!, 200);
  await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.menu !== null, null, { timeout: 8000 });
  await page.waitForTimeout(200);
  return snapshot(page);
}

/** 在宝物子菜单中点选一件并等待题卷打开（返回题卷打开时的快照）。 */
async function chooseArtifact(page: Page, id: string): Promise<DebugSnapshot> {
  const snap = await snapshot(page);
  expect(snap.combat!.menu?.kind, '应处于宝物子菜单').toBe('artifact');
  const entry = snap.combat!.menu!.entries.find((e) => e.id === id);
  expect(entry, `宝物菜单应列出 ${id}`).toBeTruthy();
  expect(entry!.enabled, `${id} 菜单项应可点`).toBe(true);
  expect(snap.buttons[`menu-${id}`], `应有按钮 menu-${id}`).toBeTruthy();
  await clickButton(page, snap.buttons[`menu-${id}`]!, 200);
  await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 8000 });
  await page.waitForTimeout(140);
  return snapshot(page);
}

/** 题卷收起/演出结束后，等待下一位行动者或敌方阶段就绪。 */
async function settleAfterQuestion(page: Page): Promise<DebugSnapshot> {
  await page.waitForFunction(
    () => {
      const c = window.__XIXING__?.getSnapshot().combat;
      if (!c || c.presentationBusy || c.question || c.menu || c.result) return false;
      if (c.phase === 'enemy') return true;
      return Boolean(c.actions.find((a) => a.kind === 'attack')?.enabled);
    },
    null,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(200);
  return snapshot(page);
}

/** 快速战斗全对（含防守答对）通关指定关卡。 */
async function winFast(page: Page, nan: number, difficulty: Difficulty): Promise<DebugSnapshot> {
  let snap = await gotoCombat(page, nan, difficulty);
  await waitCombatReady(page);
  await clickButton(page, snap.buttons['fast-toggle']!, 200);
  snap = await snapshot(page);
  expect(snap.combat?.fastCombat).toBe(true);
  snap = await fightToEnd(page, { correct: true, defense: 'correct', maxSteps: 120 });
  expect(snap.combat?.result, `第 ${nan} 难${difficulty}应胜利`).toBe('victory');
  return snap;
}

// ===========================================================================
// t1 · 西游法宝录图鉴
// ===========================================================================

test.describe('V2.4 西游法宝录 · 宝物图鉴', () => {
  test('t1 · 新档图鉴：18 件目录 / 4×2 分页 / 序列帧循环 / 筛选 / 未获得详情禁用携带 / 旧版照妖镜 / Esc 回原页', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    let snap = await gotoMenu(page);
    // 新档：空宝物、schemaVersion 4。
    expect(snap.save).toMatchObject({ schemaVersion: 4, treasures: { owned: [], loadout: [null, null, null] } });
    expect(CATALOG).toHaveLength(18);
    expect(COLLECTIBLE).toHaveLength(17);
    expect(LEGACY_IDS).toEqual(['zhaoyao-jing']);
    // 旧版照妖镜新效果：attackDown（不再 reveal）；火尖枪文案/效果不含错误倍率「1200%」。
    const zhaoyao = CATALOG.find((t) => t.id === 'zhaoyao-jing')!;
    expect(zhaoyao.effect).toMatchObject({ kind: 'debuff', status: 'attackDown' });
    expect(zhaoyao.effect?.scope).toBe('all-enemies');
    expect(zhaoyao.description).toContain('攻击下降 35%');
    const huojian = CATALOG.find((t) => t.id === 'huojian-qiang')!;
    expect(huojian.effect).toMatchObject({ kind: 'damage', power: 1.4 });
    expect(huojian.extraEffects).toEqual([{ kind: 'debuff', status: 'burn', magnitude: 12, turns: 2 }]);
    expect(JSON.stringify(huojian)).not.toContain('1200%');
    expect(huojian.description).toContain('140%');

    snap = await gotoCodexFromMenu(page);
    // 默认页签为关卡图鉴（既有语义保持），页签按钮齐备。
    expect(snap.codex).toMatchObject({ tab: 'levels', treasures: null, collected: 0, total: 81, page: 1, totalPages: 7 });
    expect(snap.buttons['tab-levels']?.label).toBe('八十一难图鉴');
    expect(snap.buttons['tab-treasures']?.label).toBe('西游法宝录');

    // 切到「西游法宝录」。
    await clickButton(page, snap.buttons['tab-treasures']!, 200);
    snap = await openTreasureTab(page);
    let codex = codexTreasures(snap);
    expect(snap.title).toBe('西游法宝录');
    expect(codex).toMatchObject({
      filter: 'all',
      rarityFilter: null,
      page: 1,
      totalPages: 3,
      pageSize: 8,
      ownedCount: 0,
      collectibleTotal: 17,
      catalogTotal: 18,
      legacyCount: 1,
      loadout: [null, null, null],
      detail: null,
    });
    // 4×2=8 张/页；首屏为目录前 8 件。
    expect(codex.cards.map((c) => c.id)).toEqual(CATALOG_IDS.slice(0, 8));
    expect(codex.cards).toHaveLength(8);
    expect(codex.cards.every((c) => c.owned === false)).toBe(true);
    expect(codex.cards.every((c) => c.equippedSlot === null)).toBe(true);
    // 旧版照妖镜在首屏可见、标旧版、不可掉落、不计入分母。
    const legacyCard = codex.cards.find((c) => c.id === 'zhaoyao-jing');
    expect(legacyCard, '首屏应有旧版照妖镜').toBeTruthy();
    expect(legacyCard).toMatchObject({ name: '照妖镜', rarity: 'rare', stars: 3, legacy: true, droppable: false, owned: false });
    expect(codex.cards.filter((c) => c.legacy)).toHaveLength(1);
    // 卡片几何：4 列 × 2 行、全部在安全区、互不重叠。
    expectInSafeFrame(codex.cards[0]!.rect, '宝物卡片[0]');
    const xs = [...new Set(codex.cards.map((c) => c.rect.x))];
    const ys = [...new Set(codex.cards.map((c) => c.rect.y))];
    expect(xs).toHaveLength(4);
    expect(ys).toHaveLength(2);
    for (const card of codex.cards) expectInSafeFrame(card.rect, `宝物卡片 ${card.id}`);
    for (let i = 0; i < codex.cards.length; i += 1) {
      for (let j = i + 1; j < codex.cards.length; j += 1) {
        const a = codex.cards[i]!.rect;
        const b = codex.cards[j]!.rect;
        const overlapX = Math.abs(a.x - b.x) < (a.width + b.width) / 2 - 0.5;
        const overlapY = Math.abs(a.y - b.y) < (a.height + b.height) / 2 - 0.5;
        expect(overlapX && overlapY, `卡片 ${codex.cards[i]!.id} 与 ${codex.cards[j]!.id} 重叠`).toBe(false);
      }
    }
    // 顶部 3 槽 + 筛选/稀有度/分页按钮都在画框内。
    expect(codex.slotRects).toHaveLength(3);
    codex.slotRects.forEach((rect, index) => expectInSafeFrame(rect, `宝栏槽位 ${index}`));
    for (const key of ['treasure-slot-0', 'treasure-slot-1', 'treasure-slot-2', 'treasure-prev', 'treasure-next']) {
      expect(snap.buttons[key], `缺少按钮 ${key}`).toBeTruthy();
      expectInSafeFrame(snap.buttons[key]!, key);
    }
    expect(snap.buttons['treasure-prev']!.enabled).toBe(false);
    expect(snap.buttons['treasure-next']!.enabled).toBe(true);
    for (const key of ['treasure-filter-all', 'treasure-filter-owned', 'treasure-filter-missing', 'treasure-rarity-all', 'treasure-rarity-common', 'treasure-rarity-fine', 'treasure-rarity-rare', 'treasure-rarity-epic', 'treasure-rarity-legendary']) {
      expect(snap.buttons[key], `缺少筛选按钮 ${key}`).toBeTruthy();
      expectInSafeFrame(snap.buttons[key]!, key);
    }

    // 序列帧真循环：8 张卡全部 animated，帧号持续变化。
    await waitAnimatedCount(page, 8);
    codex = codexTreasures(await snapshot(page));
    expect(codex.cards.every((c) => c.animated)).toBe(true);
    await expectFramesAdvance(page, (s) => codexTreasures(s).cards[0]!.currentFrame, '卡片[0]');
    await expectFramesAdvance(page, (s) => codexTreasures(s).cards[5]!.currentFrame, '卡片[5](照妖镜)');
    expect(codex.cards[0]!.currentFrame).toBeGreaterThanOrEqual(0);
    expect(codex.cards[0]!.currentFrame).toBeLessThan(10);
    await page.waitForTimeout(300);
    await saveScreenshot(page, testInfo, 'v24-t1-codex-overview');

    // 分页：翻到第 2 页 → 旧页动画销毁（animatedCount 仍为 8，而非 16），新页首屏内容正确。
    await clickButton(page, snap.buttons['treasure-next']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.page === 2, null, { timeout: 8000 });
    await waitAnimatedCount(page, 8);
    codex = codexTreasures(await snapshot(page));
    expect(codex.cards.map((c) => c.id)).toEqual(CATALOG_IDS.slice(8, 16));
    expect(codex.cards.every((c) => c.animated)).toBe(true);
    await expectFramesAdvance(page, (s) => codexTreasures(s).cards[1]!.currentFrame, '第 2 页卡片[1]');
    // 第 3 页只剩 2 件：animatedCount === 2（旧页 8 个动画已销毁）。
    await clickButton(page, snap.buttons['treasure-next']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.page === 3, null, { timeout: 8000 });
    await waitAnimatedCount(page, 2);
    snap = await snapshot(page);
    codex = codexTreasures(await snapshot(page));
    expect(codex.cards.map((c) => c.id)).toEqual(CATALOG_IDS.slice(16, 18));
    expect(snap.buttons['treasure-next']!.enabled).toBe(false);
    // 回到第 1 页。
    await clickButton(page, snap.buttons['treasure-prev']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.page === 2, null, { timeout: 8000 });
    await clickButton(page, snap.buttons['treasure-prev']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.page === 1, null, { timeout: 8000 });
    await waitAnimatedCount(page, 8);

    // 稀有度筛选：极品 4 件。
    await clickButton(page, snap.buttons['treasure-rarity-legendary']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.rarityFilter === 'legendary', null, { timeout: 8000 });
    await waitAnimatedCount(page, 4);
    snap = await snapshot(page);
    codex = codexTreasures(snap);
    expect(codex.filter).toBe('all');
    expect(codex.cards.map((c) => c.id)).toEqual(['jingang-zhuo', 'bajiao-shan', 'renzhong-dai', 'yinyang-erqi-ping']);
    expect(codex.cards.every((c) => c.rarity === 'legendary' && c.stars === 5)).toBe(true);
    expect(codex.totalPages).toBe(1);
    expect(codex.page).toBe(1);
    await page.waitForTimeout(320);
    await saveScreenshot(page, testInfo, 'v24-t1-codex-filter-legendary');

    // 筛选组合：已拥有（新档 0 件 → 空态）与未获得（18 件 → 3 页）。
    await clickButton(page, snap.buttons['treasure-rarity-all']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.rarityFilter === null, null, { timeout: 8000 });
    await clickButton(page, snap.buttons['treasure-filter-owned']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.filter === 'owned', null, { timeout: 8000 });
    await expect.poll(async () => codexTreasures(await snapshot(page)).cards.length, { timeout: 8000 }).toBe(0);
    codex = codexTreasures(await snapshot(page));
    expect(codex).toMatchObject({ filter: 'owned', ownedCount: 0, totalPages: 1, page: 1 });
    await clickButton(page, snap.buttons['treasure-filter-missing']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.filter === 'missing', null, { timeout: 8000 });
    await expect.poll(async () => codexTreasures(await snapshot(page)).cards.length, { timeout: 8000 }).toBe(8);
    codex = codexTreasures(await snapshot(page));
    expect(codex).toMatchObject({ filter: 'missing', totalPages: 3, ownedCount: 0 });
    await clickButton(page, snap.buttons['treasure-filter-all']!, 120);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.filter === 'all', null, { timeout: 8000 });
    await waitAnimatedCount(page, 8);
    snap = await snapshot(page);
    codex = codexTreasures(snap);
    expect(codex.cards.map((c) => c.id)).toEqual(CATALOG_IDS.slice(0, 8));

    // 未获得卡片可开详情（旧版照妖镜）：完整详情 + 携带禁用。
    const legacyRect = codex.cards.find((c) => c.id === 'zhaoyao-jing')!.rect;
    await clickRect(page, legacyRect, 200);
    await page.waitForFunction(
      () => window.__XIXING__?.getSnapshot().codex?.treasures?.detail?.id === 'zhaoyao-jing',
      null,
      { timeout: 8000 },
    );
    await expect
      .poll(async () => codexTreasures(await snapshot(page)).detail?.animated === true, { timeout: 10_000 })
      .toBe(true);
    await page.waitForTimeout(180);
    snap = await snapshot(page);
    codex = codexTreasures(snap);
    let detail = codex.detail!;
    expect(detail).toMatchObject({
      id: 'zhaoyao-jing',
      name: '照妖镜',
      rarity: 'rare',
      stars: 3,
      owned: false,
      legacy: true,
      droppable: false,
      animated: true,
      frameCount: 10,
      loadoutEnabled: false,
    });
    expectInSafeFrame(detail.panelRect, '宝物详情面板');
    expectWithin(detail.panelRect, { x: W / 2, y: H / 2, width: W, height: H }, '宝物详情面板', SAFE);
    // 详情大动画 10 帧循环：animatedCount 为 8 卡 + 1 详情 = 9；详情帧号持续变化。
    expect(codex.animatedCount).toBe(9);
    await expectFramesAdvance(page, (s) => codexTreasures(s).detail?.currentFrame ?? null, '详情立绘');
    // 关闭按钮与携带按钮都在详情面板内；未获得时携带禁用（点击不写档）。
    const closeBtn = snap.buttons['treasure-detail-close'];
    const toggleBtn = snap.buttons['treasure-loadout-toggle'];
    expect(closeBtn, '详情应有「treasure-detail-close」').toBeTruthy();
    expect(toggleBtn, '详情应有「treasure-loadout-toggle」').toBeTruthy();
    expectWithin(closeBtn!, detail.panelRect, '详情关闭按钮', 10);
    expectWithin(toggleBtn!, detail.panelRect, '详情携带按钮', 10);
    await page.waitForTimeout(260);
    await saveScreenshot(page, testInfo, 'v24-t1-codex-detail-legacy');
    const beforeToggle = { save: (await snapshot(page)).save, stored: await readStoredSave(page) };
    await clickRect(page, toggleBtn!, 320);
    snap = await snapshot(page);
    expect(codexTreasures(snap).loadout).toEqual([null, null, null]);
    expect(snap.save?.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(await readStoredSave(page)).toEqual(beforeToggle.stored);
    expect(codexTreasures(snap).detail).not.toBeNull();

    // Esc 关闭详情回原页（第 1 页、全部筛选），详情动画销毁，卡片动画继续。
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.detail === null, null, { timeout: 8000 });
    await page.waitForTimeout(260);
    snap = await snapshot(page);
    codex = codexTreasures(snap);
    expect(codex).toMatchObject({ page: 1, filter: 'all', rarityFilter: null, detail: null });
    expect(codex.cards.map((c) => c.id)).toEqual(CATALOG_IDS.slice(0, 8));
    await waitAnimatedCount(page, 8);

    // 切回关卡图鉴：宝物运行态清空（离屏销毁），关卡图鉴仍为 81 难 12/页。
    await clickButton(page, snap.buttons['tab-levels']!, 200);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.tab === 'levels', null, { timeout: 8000 });
    await page.waitForTimeout(260);
    snap = await snapshot(page);
    expect(snap.codex).toMatchObject({ tab: 'levels', treasures: null, total: 81, page: 1, totalPages: 7, pageSize: 12 });
    expect(snap.codex!.cards).toHaveLength(12);
    expectNoErrors(collector);
  });

  test('t2 · 宝物栏：训练页真实携带状态 → 前往西游法宝录 → 槽位选择/交换/替换/卸下/三槽不重复 → 详情携带 → reload 保持', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const collector = collectErrors(page);
    const seed = makeSaveV4({
      nanCount: 12,
      treasures: { owned: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'qixing-jian'], loadout: [] },
    });
    await seedSave(page, seed);
    let snap = await gotoMenu(page);
    expect(snap.save).toMatchObject({
      schemaVersion: 4,
      treasures: {
        owned: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'qixing-jian'],
        loadout: [null, null, null],
      },
    });
    expect(snap.save?.updatedAt).toBe('2026-12-30T00:00:00.000Z');

    // 修行页「宝物」卡：显示真实携带状态（0/3 未携带）+ 前往西游法宝录入口。
    await clickButton(page, snap.buttons.training!, 400);
    await waitForScene(page, 'TrainingScene');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().training !== null, null, { timeout: 10_000 });
    await page.waitForTimeout(300);
    snap = await snapshot(page);
    expect(snap.training!.treasureLoadout).toEqual([null, null, null]);
    expect(snap.training!.treasureStats).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });
    const gotoButton = snap.buttons['goto-treasures'];
    expect(gotoButton, '修行页应有「前往西游法宝录」按钮').toBeTruthy();
    expect(gotoButton!.enabled).toBe(true);
    expectInSafeFrame(gotoButton!, 'goto-treasures');
    await saveScreenshot(page, testInfo, 'v24-t2-training-empty');

    await clickButton(page, gotoButton!, 300);
    snap = await openTreasureTab(page);
    let codex = codexTreasures(snap);
    expect(codex).toMatchObject({ ownedCount: 4, loadout: [null, null, null], page: 1, filter: 'all' });
    // 4 件已拥有均在第 1 页且卡片标记 owned；未拥有卡片不标已携带。
    expect(codex.cards.filter((c) => c.owned).map((c) => c.id)).toEqual(['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu']);
    expect(codex.cards.every((c) => c.equippedSlot === null)).toBe(true);

    /** 等待 loadout 变为期望值，并校验快照 / localStorage / updatedAt 同步更新。 */
    const expectLoadout = async (expected: (string | null)[]): Promise<DebugSnapshot> => {
      await page.waitForFunction(
        (want) => {
          const t = window.__XIXING__?.getSnapshot().codex?.treasures;
          return t ? JSON.stringify(t.loadout) === JSON.stringify(want) : false;
        },
        expected,
        { timeout: 8000 },
      );
      await page.waitForTimeout(240);
      const current = await snapshot(page);
      expect(codexTreasures(current).loadout).toEqual(expected);
      expect(current.save?.treasures.loadout).toEqual(expected);
      const stored = await readStoredSave(page);
      expect(stored?.schemaVersion).toBe(4);
      expect((stored?.treasures as { loadout: unknown }).loadout).toEqual(expected);
      expect(stored?.updatedAt).toBe(current.save?.updatedAt);
      expect(String(current.save?.updatedAt)).not.toBe('2026-12-30T00:00:00.000Z');
      expect(Number.isNaN(Date.parse(String(current.save?.updatedAt)))).toBe(false);
      return current;
    };

    // 槽 1：打开选择弹层，仅列出 4 件已拥有宝物；选金刚琢。
    await clickButton(page, snap.buttons['treasure-slot-0']!, 250);
    await page.waitForFunction(
      () => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-option-jingang-zhuo']),
      null,
      { timeout: 8000 },
    );
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    for (const id of ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'qixing-jian']) {
      expect(snap.buttons[`treasure-slot-option-${id}`], `弹层应列出已拥有 ${id}`).toBeTruthy();
    }
    // 未拥有/旧版宝物不可选。
    expect(snap.buttons['treasure-slot-option-zhaoyao-jing']).toBeUndefined();
    expect(snap.buttons['treasure-slot-option-heiying-qiang']).toBeUndefined();
    expect(snap.buttons['treasure-slot-option-jinnao']).toBeUndefined();
    await saveScreenshot(page, testInfo, 'v24-t2-slot-picker');
    await clickButton(page, snap.buttons['treasure-slot-option-jingang-zhuo']!, 300);
    snap = await expectLoadout(['jingang-zhuo', null, null]);
    // 选择后弹层关闭。
    expect(Object.keys(snap.buttons).some((key) => key.startsWith('treasure-slot-option-'))).toBe(false);

    // 槽 2：选七星剑。
    await clickButton(page, snap.buttons['treasure-slot-1']!, 250);
    await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-option-qixing-jian']), null, { timeout: 8000 });
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['treasure-slot-option-qixing-jian']!, 300);
    snap = await expectLoadout(['jingang-zhuo', 'qixing-jian', null]);

    // 槽 3：选紫金红葫芦 → 三槽已满。
    await clickButton(page, snap.buttons['treasure-slot-2']!, 250);
    await page.waitForFunction(
      () => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-option-zijin-honghulu']),
      null,
      { timeout: 8000 },
    );
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['treasure-slot-option-zijin-honghulu']!, 300);
    snap = await expectLoadout(['jingang-zhuo', 'qixing-jian', 'zijin-honghulu']);
    expect(codexTreasures(snap).cards.find((c) => c.id === 'jingang-zhuo')!.equippedSlot).toBe(0);
    expect(codexTreasures(snap).cards.find((c) => c.id === 'zijin-honghulu')!.equippedSlot).toBe(2);
    // 槽位标签显示真实携带（七星剑在第 2 页，用槽位标签核对）。
    expect(snap.buttons['treasure-slot-0']!.label).toBe('槽 1 · 金刚琢');
    expect(snap.buttons['treasure-slot-1']!.label).toBe('槽 2 · 七星剑');
    expect(snap.buttons['treasure-slot-2']!.label).toBe('槽 3 · 紫金红葫芦');
    await page.waitForTimeout(260);
    await saveScreenshot(page, testInfo, 'v24-t2-codex-loadout-3');

    // 替换：点击槽 1 改选芭蕉扇 → 替换掉金刚琢（被替换者仍保留在 owned）。
    await clickButton(page, snap.buttons['treasure-slot-0']!, 250);
    await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-option-bajiao-shan']), null, { timeout: 8000 });
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['treasure-slot-option-bajiao-shan']!, 300);
    snap = await expectLoadout(['bajiao-shan', 'qixing-jian', 'zijin-honghulu']);
    expect(snap.save!.treasures.owned).toEqual(['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'qixing-jian']);

    // 卸下槽 2：通过选择弹层「卸下当前槽」。
    await clickButton(page, snap.buttons['treasure-slot-1']!, 250);
    await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-unequip']), null, { timeout: 8000 });
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['treasure-slot-unequip']!, 300);
    snap = await expectLoadout(['bajiao-shan', null, 'zijin-honghulu']);
    expect(snap.buttons['treasure-slot-unequip']).toBeUndefined();

    // 不重复携带：把已携带的紫金红葫芦选入空槽 2 → 与槽 3 交换（无重复、不丢失）。
    await clickButton(page, snap.buttons['treasure-slot-1']!, 250);
    await page.waitForFunction(
      () => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-option-zijin-honghulu']),
      null,
      { timeout: 8000 },
    );
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['treasure-slot-option-zijin-honghulu']!, 300);
    snap = await expectLoadout(['bajiao-shan', 'zijin-honghulu', null]);
    expect(new Set(snap.save!.treasures.loadout.filter(Boolean)).size).toBe(2);

    // 再选七星剑放槽 3 → 满 3 槽且互不重复。
    await clickButton(page, snap.buttons['treasure-slot-2']!, 250);
    await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-option-qixing-jian']), null, { timeout: 8000 });
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['treasure-slot-option-qixing-jian']!, 300);
    snap = await expectLoadout(['bajiao-shan', 'zijin-honghulu', 'qixing-jian']);
    expect(new Set(snap.save!.treasures.loadout.filter(Boolean)).size).toBe(3);
    expect(snap.save!.treasures.loadout.every((id) => id !== null)).toBe(true);

    // 详情内携带/卸下：打开已拥有的芭蕉扇详情 → 已携带 → 点「卸下」→ 空出槽 1 → 再点「携带」放回槽 1。
    const card = codexTreasures(snap).cards.find((c) => c.id === 'bajiao-shan')!;
    await clickRect(page, card.rect, 250);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.detail?.id === 'bajiao-shan', null, { timeout: 8000 });
    await page.waitForTimeout(260);
    snap = await snapshot(page);
    expect(codexTreasures(snap).detail).toMatchObject({ id: 'bajiao-shan', owned: true, legacy: false, droppable: true, loadoutEnabled: true, frameCount: 10, animated: true });
    expect(codexTreasures(snap).animatedCount).toBe(9);
    await expectFramesAdvance(page, (s) => codexTreasures(s).detail?.currentFrame ?? null, '已拥有宝物详情立绘');
    const toggle = snap.buttons['treasure-loadout-toggle'];
    expect(toggle).toBeTruthy();
    expectWithin(toggle!, codexTreasures(snap).detail!.panelRect, '详情携带按钮', 10);
    await saveScreenshot(page, testInfo, 'v24-t2-codex-detail-owned');
    await clickRect(page, toggle!, 300);
    await page.waitForFunction(
      () => window.__XIXING__?.getSnapshot().codex?.treasures?.loadout?.[0] === null,
      null,
      { timeout: 8000 },
    );
    await page.waitForTimeout(260);
    snap = await snapshot(page);
    expect(codexTreasures(snap).loadout).toEqual([null, 'zijin-honghulu', 'qixing-jian']);
    expect(snap.save?.treasures.loadout).toEqual([null, 'zijin-honghulu', 'qixing-jian']);
    // 详情保持打开（操作后重建）；再次点击携带 → 放回第一个空槽（槽 1）。
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.detail?.id === 'bajiao-shan', null, { timeout: 8000 });
    snap = await snapshot(page);
    await clickRect(page, snap.buttons['treasure-loadout-toggle']!, 300);
    await page.waitForFunction(
      () => window.__XIXING__?.getSnapshot().codex?.treasures?.loadout?.[0] === 'bajiao-shan',
      null,
      { timeout: 8000 },
    );
    await page.waitForTimeout(240);
    snap = await snapshot(page);
    expect(snap.save?.treasures.loadout).toEqual(['bajiao-shan', 'zijin-honghulu', 'qixing-jian']);
    // Esc 关闭详情回原页。
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.detail === null, null, { timeout: 8000 });
    await page.waitForTimeout(240);

    // 重新加载页面：localStorage 保持，修行页/图鉴均显示持久化后的携带。
    const persisted = (await snapshot(page)).save!;
    await page.reload({ waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    await page.waitForTimeout(350);
    snap = await snapshot(page);
    expect(snap.save).toMatchObject({
      schemaVersion: 4,
      treasures: { owned: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'qixing-jian'], loadout: ['bajiao-shan', 'zijin-honghulu', 'qixing-jian'] },
      updatedAt: persisted.updatedAt,
    });
    await clickButton(page, snap.buttons.training!, 400);
    await waitForScene(page, 'TrainingScene');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().training !== null, null, { timeout: 10_000 });
    await page.waitForTimeout(300);
    snap = await snapshot(page);
    expect(snap.training!.treasureLoadout).toEqual(['bajiao-shan', 'zijin-honghulu', 'qixing-jian']);
    // 芭蕉扇(0.06/0.03/0.05) + 紫金红葫芦(0.03/0.03/0.04) + 七星剑(0.03/0.01/0.02) = 0.12/0.07/0.11。
    expect(snap.training!.treasureStats.atkPct).toBeCloseTo(0.12, 6);
    expect(snap.training!.treasureStats.defPct).toBeCloseTo(0.07, 6);
    expect(snap.training!.treasureStats.hpPct).toBeCloseTo(0.11, 6);
    await saveScreenshot(page, testInfo, 'v24-t2-training-loaded');
    await clickButton(page, snap.buttons['goto-treasures']!, 300);
    snap = await openTreasureTab(page);
    expect(codexTreasures(snap)).toMatchObject({
      ownedCount: 4,
      loadout: ['bajiao-shan', 'zijin-honghulu', 'qixing-jian'],
    });
    expect(codexTreasures(snap).cards.find((c) => c.id === 'bajiao-shan')!.equippedSlot).toBe(0);
    await page.waitForTimeout(260);
    await saveScreenshot(page, testInfo, 'v24-t2-codex-reloaded');
    expectNoErrors(collector);
  });

  test('t6a · 减弱动效（手动 FX 设置）：图鉴卡片/详情仅首帧静帧，无动画定时器与报错', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const collector = collectErrors(page);
    await page.addInitScript((key) => {
      window.localStorage.setItem(key, JSON.stringify({ reducedMotion: true }));
    }, FX_SETTINGS_KEY);
    let snap = await gotoCodexFromMenu(page);
    await clickButton(page, snap.buttons['tab-treasures']!, 200);
    await page.waitForFunction(
      () => {
        const s = window.__XIXING__?.getSnapshot();
        return s?.codex?.tab === 'treasures' && s.codex.treasures !== null;
      },
      null,
      { timeout: 15_000 },
    );
    // 等素材加载完成（静帧也要确认不是“还没加载”）：详情帧数应识别为 10。
    await page.waitForTimeout(1200);
    snap = await snapshot(page);
    let codex = codexTreasures(snap);
    expect(codex.page).toBe(1);
    expect(codex.cards).toHaveLength(8);
    expect(codex.cards.every((c) => c.animated === false)).toBe(true);
    expect(codex.cards.every((c) => c.currentFrame === 0)).toBe(true);
    expect(codex.animatedCount).toBe(0);
    const still = codex.cards.map((c) => c.currentFrame).join(',');
    await page.waitForTimeout(700);
    expect((await snapshot(page)).codex!.treasures!.cards.map((c) => c.currentFrame).join(',')).toBe(still);
    await saveScreenshot(page, testInfo, 'v24-t6-codex-reduced-motion');
    // 详情同样静帧。
    await clickRect(page, codex.cards[0]!.rect, 250);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.detail !== null, null, { timeout: 8000 });
    await page.waitForTimeout(500);
    snap = await snapshot(page);
    codex = codexTreasures(snap);
    expect(codex.detail).toMatchObject({ id: codex.cards[0]!.id, animated: false, currentFrame: 0, frameCount: 10 });
    expect(codex.animatedCount).toBe(0);
    await page.waitForTimeout(500);
    expect(codexTreasures(await snapshot(page)).detail!.currentFrame).toBe(0);
    expectNoErrors(collector);
  });

  test('t6b · 减弱动效（系统 prefers-reduced-motion，未手动设置）：图鉴自动跟随静帧', async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const collector = collectErrors(page);
    let snap = await gotoCodexFromMenu(page);
    await clickButton(page, snap.buttons['tab-treasures']!, 200);
    await page.waitForFunction(
      () => {
        const s = window.__XIXING__?.getSnapshot();
        return s?.codex?.tab === 'treasures' && s.codex.treasures !== null;
      },
      null,
      { timeout: 15_000 },
    );
    await page.waitForTimeout(1200);
    const codex = codexTreasures(await snapshot(page));
    expect(codex.animatedCount).toBe(0);
    expect(codex.cards.every((c) => !c.animated && c.currentFrame === 0)).toBe(true);
    // 未手动写 FX key（跟随系统，不落盘）。
    expect(await page.evaluate((key) => window.localStorage.getItem(key), FX_SETTINGS_KEY)).toBeNull();
    expectNoErrors(collector);
  });

  test('t7 · 存档 v4：v3 旧档迁移读档不写档 → 旧 9 件 owned + 目录顺序默认三槽 → 首次写档才落 v4（reload 保持）', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const collector = collectErrors(page);
    await seedSave(page, makeLegacySaveV3({ nanCount: 2 }));
    let snap = await gotoMenu(page);
    // 读档即迁移（内存视图 v4）：进度保留 + 旧 9 件 + 默认三槽（目录顺序前 3 件）。
    expect(snap.save).toMatchObject({ schemaVersion: 4, exp: 80, unlockedNan: 3 });
    expect(snap.save?.cleared['2']).toContain('基础');
    const expectedLegacy = ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'yangzhi-yujingping', 'huangjin-sheng', 'zhaoyao-jing', 'zijin-ling', 'renzhong-dai', 'jinnao'];
    expect(snap.save!.treasures.owned).toEqual(expectedLegacy);
    expect(snap.save!.treasures.loadout).toEqual(['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu']);
    // 读档不写档：localStorage 仍是原始 v3（无 treasures）。
    let stored = await readStoredSave(page);
    expect(stored?.schemaVersion).toBe(3);
    expect(stored?.treasures).toBeUndefined();

    // 进入修行页 → 宝物卡展示真实携带（旧档迁移后的 3 件）；点「前往西游法宝录」。
    await clickButton(page, snap.buttons.training!, 400);
    await waitForScene(page, 'TrainingScene');
    snap = await snapshot(page);
    expect(snap.training!.treasureLoadout).toEqual(['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu']);
    // 三件属性和：攻 0.04+0.06+0.03=0.13；防 0.06+0.03+0.03=0.12；血 0.04+0.05+0.04=0.13（均未触及 0.20 封顶）。
    expect(snap.training!.treasureStats.atkPct).toBeCloseTo(0.13, 6);
    expect(snap.training!.treasureStats.defPct).toBeCloseTo(0.12, 6);
    expect(snap.training!.treasureStats.hpPct).toBeCloseTo(0.13, 6);
    await saveScreenshot(page, testInfo, 'v24-t7-training-legacy-loadout');
    await clickButton(page, snap.buttons['goto-treasures']!, 300);
    snap = await openTreasureTab(page);
    let codex = codexTreasures(snap);
    expect(codex).toMatchObject({ ownedCount: 9, collectibleTotal: 17, catalogTotal: 18, loadout: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'] });
    // 仍只读：进图鉴仍未写档。
    expect((await readStoredSave(page))?.schemaVersion).toBe(3);

    // 卸下第 1 槽（槽位 0 → 选择弹层 → 卸下当前槽）→ 首次写档落 v4。
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.loadout?.[0] === 'jingang-zhuo', null, { timeout: 8000 });
    await clickButton(page, snap.buttons['treasure-slot-0']!, 250);
    await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-option-zhaoyao-jing']), null, { timeout: 8000 });
    await page.waitForTimeout(160);
    snap = await snapshot(page);
    // 选择弹层列出全部 9 件已拥有宝物（含旧版照妖镜），可选项齐全。
    for (const id of expectedLegacy) {
      expect(snap.buttons[`treasure-slot-option-${id}`], `选择弹层应列出已拥有 ${id}`).toBeTruthy();
    }
    expect(snap.buttons['treasure-slot-unequip']).toBeTruthy();
    await page.waitForTimeout(200);
    await saveScreenshot(page, testInfo, 'v24-t7-slot-picker-legacy');
    await clickButton(page, snap.buttons['treasure-slot-unequip']!, 300);
    await page.waitForFunction(
      () => {
        const t = window.__XIXING__?.getSnapshot().codex?.treasures;
        return t ? t.loadout[0] === null : false;
      },
      null,
      { timeout: 8000 },
    );
    await page.waitForTimeout(350);
    snap = await snapshot(page);
    expect(codexTreasures(snap).loadout).toEqual([null, 'bajiao-shan', 'zijin-honghulu']);
    stored = await readStoredSave(page);
    expect(stored?.schemaVersion).toBe(4);
    expect(stored?.treasures).toEqual({ owned: expectedLegacy, loadout: [null, 'bajiao-shan', 'zijin-honghulu'] });
    expect(typeof stored?.updatedAt).toBe('string');
    expect((stored?.updatedAt as string) > '2026-12-30T00:00:00.000Z').toBe(true);
    expect(snap.save?.treasures.owned).toEqual(expectedLegacy);
    expect(snap.save?.treasures.loadout).toEqual([null, 'bajiao-shan', 'zijin-honghulu']);

    // reload：v4 已落盘，携带保持；旧进度、旧 9 件 owned 不丢。
    await page.reload({ waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    await page.waitForTimeout(350);
    snap = await snapshot(page);
    expect(snap.save).toMatchObject({ schemaVersion: 4, unlockedNan: 3, treasures: { owned: expectedLegacy, loadout: [null, 'bajiao-shan', 'zijin-honghulu'] } });
    expect(snap.save?.cleared['2']).toContain('基础');
    expectNoErrors(collector);
  });
});

// ===========================================================================
// t3 · 战斗携带与使用
// ===========================================================================

test.describe('V2.4 宝物战斗与掉落', () => {
  test('t3 · 战斗携带：属性公式与全队加成 / 菜单只列携带 / 答对生效（眩晕）/ 答错消耗次数无效果 / 用尽禁用 / 重进重置 / 伤害+灼烧', async ({
    page,
    browser,
  }, testInfo) => {
    test.setTimeout(300_000);
    const carried = ['zijin-honghulu', 'huojian-qiang', 'jinnao'];
    const stats = combatTreasureStats(carried);
    expect(stats.atkPct).toBeCloseTo(0.07, 6);
    expect(stats.defPct).toBeCloseTo(0.08, 6);
    expect(stats.hpPct).toBeCloseTo(0.09, 6);
    const collector = collectErrors(page);

    // 基线：同存档、同关卡、同等级，但空 loadout；用于对比 atk/def/maxHp/hp。
    const baselineCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const basePage = await baselineCtx.newPage();
    const baseCollector = collectErrors(basePage);
    let baseSnap: DebugSnapshot;
    try {
      await seedSave(basePage, makeSaveV4({ nanCount: 27 }));
      await gotoCombat(basePage, 28, '基础');
      baseSnap = await waitCombatReady(basePage);
      expect(baseSnap.combat!.party).toHaveLength(5);
      expect(baseSnap.combat!.enemies.map((e) => e.name)).toEqual(['红孩儿', '牛魔王']);
      expect(baseSnap.combat!.treasureLoadout).toEqual([null, null, null]);
      expect(baseSnap.combat!.treasureStats).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });
      // 未携带：宝物行动置灰 + hint。
      const baseArtifact = baseSnap.combat!.actions.find((a) => a.kind === 'artifact')!;
      expect(baseArtifact).toMatchObject({ label: '宝物', enabled: false });
      expect(baseArtifact.hint).toContain('未携带宝物');
      expect(baseArtifact.hint).toContain('西游法宝录');
      // 其余行动仍可用；hint 只挂在宝物行动上。
      expect(baseSnap.combat!.actions.find((a) => a.kind === 'attack')!.enabled).toBe(true);
      expect(baseSnap.combat!.actions.find((a) => a.kind === 'defend')!.enabled).toBe(true);
      expect(baseSnap.combat!.actions.filter((a) => a.kind !== 'artifact').every((a) => a.hint === undefined)).toBe(true);
    } finally {
      // 先保留 baseSnap 数据；context 结束前关闭。
      await baselineCtx.close();
    }
    const baseParty = baseSnap!.combat!.party.map((u) => ({ ...u }));
    const baseEnemies = baseSnap!.combat!.enemies.map((u) => ({ ...u }));

    // 携带档：owned 与 loadout 同为 3 件。
    await seedSave(page, makeSaveV4({ nanCount: 27, treasures: { owned: carried, loadout: carried } }));
    await gotoCombat(page, 28, '基础');
    let snap = await waitCombatReady(page);
    // owned 按目录稳定顺序清洗；loadout 保序（槽位顺序即菜单顺序）。
    const ownedByCatalog = CATALOG_IDS.filter((id) => carried.includes(id));
    expect(ownedByCatalog).toEqual(['zijin-honghulu', 'jinnao', 'huojian-qiang']);
    expect(snap.save!.treasures).toEqual({ owned: ownedByCatalog, loadout: carried });
    expect(snap.combat!.treasureLoadout).toEqual(carried);
    expect(snap.combat!.treasureStats.atkPct).toBeCloseTo(stats.atkPct, 6);
    expect(snap.combat!.treasureStats.defPct).toBeCloseTo(stats.defPct, 6);
    expect(snap.combat!.treasureStats.hpPct).toBeCloseTo(stats.hpPct, 6);
    expect(snap.combat!.party.map((u) => u.name)).toEqual(baseParty.map((u) => u.name));

    // 属性公式：全员 atk/def/maxHp = round(x*(1+合计))，hp += 增量（初始满血）。
    for (const base of baseParty) {
      const unit = snap.combat!.party.find((u) => u.id === base.id);
      expect(unit, `应存在队员 ${base.name}`).toBeTruthy();
      const expectedAtk = Math.round(base.atk * (1 + stats.atkPct));
      const expectedDef = Math.round(base.def * (1 + stats.defPct));
      const expectedMaxHp = Math.round(base.maxHp * (1 + stats.hpPct));
      expect(unit!.atk, `${base.name} 攻击应应用宝物合计`).toBe(expectedAtk);
      expect(unit!.def, `${base.name} 防御应应用宝物合计`).toBe(expectedDef);
      expect(unit!.maxHp, `${base.name} 气血上限应应用宝物合计`).toBe(expectedMaxHp);
      expect(unit!.hp, `${base.name} 初始气血应同步为满血`).toBe(expectedMaxHp);
      expect(unit!.hp - base.hp).toBe(unit!.maxHp - base.maxHp);
    }
    // 敌方不吃宝物加成。
    for (const base of baseEnemies) {
      const enemy = snap.combat!.enemies.find((e) => e.id === base.id)!;
      expect({ atk: enemy.atk, def: enemy.def, maxHp: enemy.maxHp, hp: enemy.hp }).toEqual({
        atk: base.atk,
        def: base.def,
        maxHp: base.maxHp,
        hp: base.hp,
      });
    }

    // 行动/按钮一致：label「宝物」可用且无 hint；actions 与 buttons 对齐。
    let artifactAction = snap.combat!.actions.find((a) => a.kind === 'artifact')!;
    expect(artifactAction).toMatchObject({ label: '宝物', enabled: true });
    expect(artifactAction.hint).toBeUndefined();
    for (const action of snap.combat!.actions) {
      const btn = snap.buttons[`action-${action.kind}`];
      expect(btn, `应有按钮 action-${action.kind}`).toBeTruthy();
      expect({ x: btn!.x, y: btn!.y, width: btn!.width, height: btn!.height, enabled: btn!.enabled }).toEqual({
        x: action.rect.x,
        y: action.rect.y,
        width: action.rect.width,
        height: action.rect.height,
        enabled: action.enabled,
      });
    }

    // 宝物子菜单：只列携带的 3 件（按槽位顺序），含 usesLeft/maxUses/slot；未携带的宝物不出现。
    snap = await openArtifactMenu(page);
    let menu = snap.combat!.menu!;
    expect(menu.kind).toBe('artifact');
    expect(menu.title).toBe('宝物');
    expect(menu.entries.map((e) => e.id)).toEqual(carried);
    menu.entries.forEach((entry, index) => {
      const def = CATALOG.find((t) => t.id === carried[index])!;
      expect(entry).toMatchObject({
        id: def.id,
        label: def.name,
        enabled: true,
        usesLeft: def.usesPerBattle,
        maxUses: def.usesPerBattle,
        slot: index,
      });
      expect(entry.sub).toContain(`次数 ${def.usesPerBattle}/${def.usesPerBattle}`);
      expect(entry.sub).toContain('次数');
      expect(snap.buttons[`menu-${entry.id}`], `应注册按钮 menu-${entry.id}`).toBeTruthy();
      expect(snap.buttons[`menu-${entry.id}`]!.enabled).toBe(true);
      expectInSafeFrame(entry.rect, `宝物菜单项 ${entry.id}`);
    });
    for (const other of ['qixing-jian', 'jingang-zhuo', 'bajiao-shan', 'zhaoyao-jing', 'jinnao-x']) {
      expect(menu.entries.some((e) => e.id === other), `菜单不应列出未携带 ${other}`).toBe(false);
      expect(snap.buttons[`menu-${other}`]).toBeUndefined();
    }
    // 菜单打开时行动按钮全部禁用、activeActorId=null（V2.4 定稿：question 或 menu 打开时均为 null）。
    expect(snap.combat!.actions.every((a) => a.enabled === false)).toBe(true);
    expect(snap.buttons['action-attack']!.enabled).toBe(false);
    expect(snap.combat!.activeActorId).toBeNull();
    await saveScreenshot(page, testInfo, 'v24-t3-artifact-menu');

    const enemyHp = (s: DebugSnapshot, name: string): number => s.combat!.enemies.find((e) => e.name === name)!.hp;
    const partyHp = (s: DebugSnapshot): Record<string, number> => Object.fromEntries(s.combat!.party.map((u) => [u.id, u.hp]));
    const hpBefore = partyHp(snap);
    const hongBefore = enemyHp(snap, '红孩儿');
    const niuBefore = enemyHp(snap, '牛魔王');

    // V2.4.2：悟空持觔斗云 firstStrike，第 1 回合顺序为 悟空 → 白龙马 → 猪八戒 → 沙僧 → 唐僧（第 2 回合起从队首唐僧开始）。
    // ---- 第 1 件：紫金红葫芦（悟空，答对）→ 红孩儿眩晕，次数 +1，无伤害。
    snap = await chooseArtifact(page, 'zijin-honghulu');
    let question = snap.combat!.question!;
    expect(question.kind).toBe('action');
    expect(question.header).toContain('孙悟空');
    expect(question.header).toContain('宝物');
    expect(question.header).toContain('紫金红葫芦');
    expect(question.locked).toBe(false);
    expect(question.feedback).toBe('none');
    expect(question.stem.length).toBeGreaterThan(0);
    expectInSafeFrame(question.panelRect, '宝物题卷');
    for (const option of question.options) {
      expect(option.text.length).toBeGreaterThan(0);
      expectWithin(option.rect, question.panelRect, `题卷选项 ${option.displayKey}`, 6);
    }
    expect(snap.combat!.actions.every((a) => a.enabled === false)).toBe(true);
    expect(snap.combat!.activeActorId).toBeNull();
    expect(snap.combat!.menu).toBeNull();
    await saveScreenshot(page, testInfo, 'v24-t3-artifact-question');
    await chooseCombatOption(page, true);
    snap = await settleAfterQuestion(page);
    expect(snap.combat!.artifactUses).toEqual({ 'zijin-honghulu': 1 });
    expect(snap.combat!.judgments).toEqual({ correct: 1, total: 1 });
    expect(snap.combat!.combo).toBe(1);
    expect(snap.combat!.round).toBe(1);
    expect(snap.combat!.activeActorId).toBe('bailongma');
    expect(snap.combat!.enemies.find((e) => e.name === '红孩儿')!.statuses).toContain('stun');
    expect(enemyHp(snap, '红孩儿')).toBe(hongBefore);
    expect(enemyHp(snap, '牛魔王')).toBe(niuBefore);
    expect(partyHp(snap)).toEqual(hpBefore);
    expect(snap.combat!.lastPlan?.action).toBe('artifact');
    expect(snap.combat!.lastPlan?.entryId).toBe('zijin-honghulu');
    expect(snap.combat!.lastPlan?.entryName).toBe('紫金红葫芦');

    // ---- 第 2 件：火尖枪（白龙马，答错）→ 次数仍消耗（+1），无伤害/无灼烧、我方不受反击。
    snap = await openArtifactMenu(page);
    menu = snap.combat!.menu!;
    expect(menu.entries.find((e) => e.id === 'zijin-honghulu')).toMatchObject({ enabled: false, usesLeft: 0, maxUses: 1, slot: 0 });
    expect(menu.entries.find((e) => e.id === 'zijin-honghulu')!.sub).toBe('次数已尽');
    expect(snap.buttons['menu-zijin-honghulu']!.enabled).toBe(false);
    expect(menu.entries.find((e) => e.id === 'huojian-qiang')).toMatchObject({ enabled: true, usesLeft: 1 });
    expect(menu.entries.find((e) => e.id === 'jinnao')).toMatchObject({ enabled: true, usesLeft: 1 });
    // 点击已用尽的条目：不打开题卷、不推进回合。
    await clickButton(page, snap.buttons['menu-zijin-honghulu']!, 300);
    snap = await snapshot(page);
    expect(snap.combat!.question).toBeNull();
    expect(snap.combat!.menu).not.toBeNull();
    expect(snap.combat!.activeActorId, '菜单打开时 activeActorId=null').toBeNull();
    expect(snap.combat!.judgments).toEqual({ correct: 1, total: 1 });
    snap = await chooseArtifact(page, 'huojian-qiang');
    question = snap.combat!.question!;
    expect(question.header).toContain('白龙马');
    expect(question.header).toContain('宝物');
    expect(question.header).toContain('火尖枪');
    await chooseCombatOption(page, false);
    snap = await settleAfterQuestion(page);
    expect(snap.combat!.artifactUses).toEqual({ 'zijin-honghulu': 1, 'huojian-qiang': 1 });
    expect(snap.combat!.judgments).toEqual({ correct: 1, total: 2 });
    expect(snap.combat!.combo).toBe(0);
    expect(snap.combat!.activeActorId).toBe('zhu-bajie');
    // 答错：无伤害、无 burn；宝物落空不触发敌方反击。
    expect(enemyHp(snap, '红孩儿')).toBe(hongBefore);
    expect(snap.combat!.enemies.find((e) => e.name === '红孩儿')!.statuses).not.toContain('burn');
    expect(partyHp(snap)).toEqual(hpBefore);
    expect(snap.combat!.lastPlan?.action).toBe('artifact');
    expect(snap.combat!.lastPlan?.entryId).toBe('huojian-qiang');

    // ---- 第 3 件：金铙（猪八戒，答对）→ 红孩儿眩晕加深（仍为 stun），次数 +1。
    snap = await openArtifactMenu(page);
    expect(snap.combat!.menu!.entries.find((e) => e.id === 'huojian-qiang')).toMatchObject({ enabled: false, usesLeft: 0 });
    expect(snap.combat!.menu!.entries.find((e) => e.id === 'jinnao')).toMatchObject({ enabled: true, usesLeft: 1 });
    snap = await chooseArtifact(page, 'jinnao');
    question = snap.combat!.question!;
    expect(question.header).toContain('猪八戒');
    expect(question.header).toContain('宝物');
    expect(question.header).toContain('金铙');
    await chooseCombatOption(page, true);
    snap = await settleAfterQuestion(page);
    expect(snap.combat!.artifactUses).toEqual({ 'zijin-honghulu': 1, 'huojian-qiang': 1, jinnao: 1 });
    expect(snap.combat!.judgments).toEqual({ correct: 2, total: 3 });
    expect(snap.combat!.combo).toBe(1);
    expect(snap.combat!.activeActorId).toBe('sha-wujing');
    expect(snap.combat!.enemies.find((e) => e.name === '红孩儿')!.statuses).toContain('stun');
    expect(enemyHp(snap, '红孩儿')).toBe(hongBefore);

    // ---- 三件用尽：轮到沙僧，打开菜单全部 disabled +「次数已尽」，连点/点条目均无效。
    snap = await openArtifactMenu(page);
    menu = snap.combat!.menu!;
    expect(menu.entries).toHaveLength(3);
    for (const entry of menu.entries) {
      expect(entry).toMatchObject({ enabled: false, usesLeft: 0, maxUses: 1 });
      expect(entry.sub).toBe('次数已尽');
      expect(snap.buttons[`menu-${entry.id}`]!.enabled).toBe(false);
    }
    await page.waitForTimeout(240);
    await saveScreenshot(page, testInfo, 'v24-t3-artifact-exhausted');
    const totalBefore = snap.combat!.judgments.total;
    await clickButton(page, snap.buttons['menu-jinnao']!, 320);
    await clickButton(page, snap.buttons['menu-huojian-qiang']!, 120);
    snap = await snapshot(page);
    expect(snap.combat!.menu).not.toBeNull();
    expect(snap.combat!.question).toBeNull();
    expect(snap.combat!.judgments.total).toBe(totalBefore);
    expect(snap.combat!.activeActorId, '菜单打开时 activeActorId=null').toBeNull();
    // Esc 关闭菜单 → 行动菜单恢复，仍是沙僧的回合（未推进）。
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.menu === null, null, { timeout: 6000 });
    await page.waitForTimeout(240);
    snap = await snapshot(page);
    expect(snap.combat!.activeActorId).toBe('sha-wujing');
    expect(snap.combat!.actions.find((a) => a.kind === 'attack')!.enabled).toBe(true);
    expect(snap.buttons['action-attack']!.enabled).toBe(true);
    expect(snap.combat!.judgments.total).toBe(totalBefore);

    // ---- 重进关卡：次数重置（artifactUses 清空，菜单恢复 1/1）；火尖枪答对 → 真实伤害 + 灼烧。
    await gotoCombat(page, 28, '基础');
    snap = await waitCombatReady(page);
    expect(snap.combat!.artifactUses).toEqual({});
    expect(snap.combat!.treasureLoadout).toEqual(carried);
    snap = await openArtifactMenu(page);
    for (const entry of snap.combat!.menu!.entries) {
      expect(entry).toMatchObject({ enabled: true, usesLeft: 1, maxUses: 1 });
    }
    const hpBeforeBurn = enemyHp(snap, '红孩儿');
    snap = await chooseArtifact(page, 'huojian-qiang');
    expect(snap.combat!.question!.header).toContain('火尖枪');
    await chooseCombatOption(page, true);
    snap = await settleAfterQuestion(page);
    expect(snap.combat!.artifactUses).toEqual({ 'huojian-qiang': 1 });
    const burned = snap.combat!.enemies.find((e) => e.name === '红孩儿')!;
    expect(burned.hp, '火尖枪答对应造成真实伤害').toBeLessThan(hpBeforeBurn);
    expect(burned.statuses).toContain('burn');
    expect(snap.combat!.judgments).toEqual({ correct: 1, total: 1 });
    expect(snap.combat!.lastPlan?.action).toBe('artifact');
    expect(snap.combat!.lastPlan?.entryId).toBe('huojian-qiang');
    await page.waitForTimeout(260);
    await saveScreenshot(page, testInfo, 'v24-t3-artifact-burn');
    expectNoErrors(collector);
    expectNoErrors(baseCollector);
  });

  test('t3b · 未携带宝物：按钮置灰 + 明确提示；点击与键盘 3 均不打开菜单、不推进回合', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const collector = collectErrors(page);
    await seedSave(
      page,
      makeSaveV4({ nanCount: 27, treasures: { owned: ['zijin-honghulu', 'huojian-qiang', 'jinnao'], loadout: [] } }),
    );
    await gotoCombat(page, 28, '基础');
    let snap = await waitCombatReady(page);
    expect(snap.save!.treasures).toEqual({
      owned: ['zijin-honghulu', 'jinnao', 'huojian-qiang'],
      loadout: [null, null, null],
    });
    expect(snap.combat!.treasureLoadout).toEqual([null, null, null]);
    expect(snap.combat!.treasureStats).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });
    const artifactAction = snap.combat!.actions.find((a) => a.kind === 'artifact')!;
    expect(artifactAction).toMatchObject({ label: '宝物', enabled: false });
    // V2.4.1：未携带宝物时按钮/行动仍带 icon（artifact），只是禁用 + hint。
    expect(artifactAction.icon).toBe('artifact');
    expect(snap.buttons['action-artifact']!.icon).toBe('artifact');
    expect(artifactAction.hint).toContain('未携带宝物');
    expect(artifactAction.hint).toContain('西游法宝录');
    expect(snap.buttons['action-artifact']!.enabled).toBe(false);
    expect(snap.buttons['action-artifact']!.label).toBe('宝物');
    // 未携带但已拥有 ≠ 可携带：按钮仍置灰。
    expect(snap.buttons['action-attack']!.enabled).toBe(true);
    expect(snap.buttons['action-defend']!.enabled).toBe(true);
    await saveScreenshot(page, testInfo, 'v24-t3-artifact-disabled');

    const before = {
      actor: snap.combat!.activeActorId,
      judgments: { ...snap.combat!.judgments },
      round: snap.combat!.round,
      combo: snap.combat!.combo,
    };
    // 鼠标点击置灰的「宝物」：不打开菜单/题卷、不推进回合。
    await clickButton(page, snap.buttons['action-artifact']!, 360);
    snap = await snapshot(page);
    expect(snap.combat!.menu).toBeNull();
    expect(snap.combat!.question).toBeNull();
    expect(snap.combat!.activeActorId).toBe(before.actor);
    expect(snap.combat!.judgments).toEqual(before.judgments);
    expect(snap.combat!.round).toBe(before.round);
    expect(snap.combat!.combo).toBe(before.combo);
    // 键盘 3（宝物快捷键）同样只给提示，不打开菜单。
    await page.keyboard.press('3');
    await page.waitForTimeout(360);
    snap = await snapshot(page);
    expect(snap.combat!.menu).toBeNull();
    expect(snap.combat!.question).toBeNull();
    expect(snap.combat!.activeActorId).toBe(before.actor);
    expect(snap.combat!.judgments).toEqual(before.judgments);
    expect(snap.combat!.round).toBe(before.round);
    // 再点可用的普攻仍能正常出题（未携带提示不阻塞其他行动）；第 1 回合首动为悟空。
    await clickButton(page, snap.buttons['action-attack']!, 200);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question?.kind === 'action', null, { timeout: 8000 });
    snap = await snapshot(page);
    expect(snap.combat!.question).not.toBeNull();
    expect(snap.combat!.question!.header).toContain('孙悟空');
    expect(snap.combat!.question!.header).toContain('攻击');
    expectNoErrors(collector);
  });

  // =========================================================================
  // t4 · 掉落与结算
  // =========================================================================

  test('t4a · 第 11 难基础首通（快速全对）必掉黑缨枪：自动入槽 / 写档 v4 / 结算卡 / 刷新不重抽；再次通关无掉落', async ({
    page,
  }, testInfo) => {
    test.setTimeout(200_000);
    const collector = collectErrors(page);
    await seedSave(page, makeSaveV4({ nanCount: 10 }));
    let snap = await gotoMenu(page);
    expect(snap.save).toMatchObject({
      schemaVersion: 4,
      exp: 400,
      treasures: { owned: [], loadout: [null, null, null] },
    });
    expect(snap.save!.cleared['11']).toBeUndefined();
    const seedUpdatedAt = snap.save!.updatedAt!;

    let ended = await winFast(page, 11, '基础');
    const drop = ended.combat!.resultTreasure;
    expect(drop, '第 11 难基础首通必掉黑缨枪').toBeTruthy();
    expect(drop).toMatchObject({
      id: 'heiying-qiang',
      name: '黑缨枪',
      rarity: 'common',
      stars: 1,
      autoCarried: true,
      slotIndex: 0,
      ownedCount: 1,
      firstClear: true,
    });
    // 来源行：第 11 难 · 关卡名 · 黑熊精处获得。
    expect(drop!.sourceLine).toContain('第 11 难');
    expect(drop!.sourceLine).toContain(BANK.levels[10]!.name);
    expect(drop!.sourceLine).toContain('黑熊精');
    expect(drop!.sourceLine).toContain('获得');
    // 同一次写入：owned + 自动入空槽 0 + 进度 + updatedAt。
    expect(ended.save).toMatchObject({
      schemaVersion: 4,
      treasures: { owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] },
    });
    expect(ended.save!.cleared['11']).toEqual(['基础']);
    expect(ended.save!.updatedAt).not.toBe(seedUpdatedAt);
    expect(Date.parse(String(ended.save!.updatedAt))).toBeGreaterThan(Date.parse(seedUpdatedAt));
    for (const key of ['result-primary', 'result-secondary', 'result-next']) {
      expect(ended.buttons[key], `有掉落结算仍应有 ${key}`).toBeTruthy();
    }
    const stored = await readStoredSave(page);
    expect(stored).toMatchObject({
      schemaVersion: 4,
      treasures: { owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] },
    });
    expect(stored?.updatedAt).toBe(ended.save!.updatedAt);
    expect(((stored?.cleared as Record<string, string[]>)['11'])).toEqual(['基础']);
    await page.waitForTimeout(320);
    await saveScreenshot(page, testInfo, 'v24-t4-result-treasure');

    // 刷新：owned/loadout/进度仍在，不会重复发放/重抽。
    // 注意：?scene=combat 直达 URL 刷新后会重新进入同一关战斗（不是主菜单）；正好验证「重开同一关不重抽」。
    await page.reload({ waitUntil: 'networkidle' });
    snap = await waitForCombat(page, 11, '基础');
    expect(snap.save).toMatchObject({
      schemaVersion: 4,
      treasures: { owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] },
    });
    expect(snap.save!.cleared['11']).toEqual(['基础']);
    expect(snap.combat!.result).toBeNull();
    expect(snap.combat!.resultTreasure).toBeNull();
    const updatedAtBeforeSecond = snap.save!.updatedAt!;

    // 再次通关同一关（非首通、唯一候选已拥有）→ 无掉落、resultTreasure===null、奖励结构不重复入库。
    ended = await winFast(page, 11, '基础');
    expect(ended.combat!.result).toBe('victory');
    expect(ended.combat!.resultTreasure).toBeNull();
    expect(ended.save!.treasures).toEqual({ owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] });
    expect(ended.save!.cleared['11']).toEqual(['基础']);
    expect(Date.parse(String(ended.save!.updatedAt))).toBeGreaterThan(Date.parse(String(updatedAtBeforeSecond)));
    expect(ended.buttons['result-primary']).toBeTruthy();
    expect(ended.buttons['result-next']).toBeTruthy();
    await page.waitForTimeout(200);
    await saveScreenshot(page, testInfo, 'v24-t4-result-no-drop');
    expectNoErrors(collector);
  });

  test('t4b · 三槽已满时首通掉落不替换：第 11 难基础首通掉黑缨枪 → owned 入库、loadout 原样、autoCarried=false', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const collector = collectErrors(page);
    const owned = ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'];
    await seedSave(page, makeSaveV4({ nanCount: 10, treasures: { owned, loadout: owned } }));
    let snap = await gotoMenu(page);
    expect(snap.save!.treasures).toEqual({ owned, loadout: owned });
    const ended = await winFast(page, 11, '基础');
    const drop = ended.combat!.resultTreasure;
    expect(drop).toBeTruthy();
    expect(drop).toMatchObject({
      id: 'heiying-qiang',
      name: '黑缨枪',
      rarity: 'common',
      stars: 1,
      autoCarried: false,
      slotIndex: null,
      ownedCount: 4,
      firstClear: true,
    });
    // owned 增加黑缨枪（目录稳定顺序）；三槽携带不被替换。
    expect(ended.save!.treasures).toEqual({
      owned: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'heiying-qiang'],
      loadout: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'],
    });
    const stored = await readStoredSave(page);
    expect(stored).toMatchObject({
      schemaVersion: 4,
      treasures: {
        owned: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'heiying-qiang'],
        loadout: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'],
      },
    });
    await page.waitForTimeout(320);
    await saveScreenshot(page, testInfo, 'v24-t4-result-full-slots');
    // 刷新保持。
    await page.reload({ waitUntil: 'networkidle' });
    snap = await waitForCombat(page, 11, '基础');
    expect(snap.save!.treasures).toEqual({
      owned: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu', 'heiying-qiang'],
      loadout: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'],
    });
    expect(snap.combat!.result).toBeNull();
    expectNoErrors(collector);
  });

  test('t4c · 失败局零写入：已通 1–10 的 v4 档，第 11 难基础全错+跳过防守 → defeat，本地存储逐字节不变、owned 仍空', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    await seedSave(page, makeSaveV4({ nanCount: 10 }));
    let snap = await gotoMenu(page);
    const rawBefore = await page.evaluate((key) => window.localStorage.getItem(key), SAVE_KEY);
    expect(rawBefore).toBeTruthy();
    await gotoCombat(page, 11, '基础');
    snap = await waitCombatReady(page);
    snap = await fightToEnd(page, { correct: false, defense: 'skip', maxSteps: 160 });
    expect(snap.combat?.result).toBe('defeat');
    expect(snap.combat?.phase).toBe('ended');
    expect(snap.combat?.resultTreasure).toBeNull();
    expect(snap.save).toMatchObject({
      schemaVersion: 4,
      treasures: { owned: [], loadout: [null, null, null] },
    });
    expect(snap.save!.cleared['11']).toBeUndefined();
    expect(snap.buttons['result-next']).toBeUndefined();
    const rawAfter = await page.evaluate((key) => window.localStorage.getItem(key), SAVE_KEY);
    expect(rawAfter, '失败局不得写 localStorage（逐字节不变）').toBe(rawBefore);
    expect(await readStoredSave(page)).toEqual(JSON.parse(rawBefore!));
    await page.waitForTimeout(200);
    await saveScreenshot(page, testInfo, 'v24-t4-defeat-no-write');
    expectNoErrors(collector);
  });

  test('t4d · 无锚点关卡（第 3 难基础首通）→ 无掉落、resultTreasure===null、无奖励卡占位、owned 仍空', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    await seedSave(page, makeSaveV4({ nanCount: 2 }));
    const before = await gotoMenu(page);
    const ended = await winFast(page, 3, '基础');
    expect(ended.combat!.result).toBe('victory');
    expect(ended.combat!.resultTreasure).toBeNull();
    expect(ended.save!.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(ended.save!.cleared['3']).toEqual(['基础']);
    expect(Date.parse(String(ended.save!.updatedAt))).toBeGreaterThan(Date.parse(String(before.save!.updatedAt)));
    for (const key of ['result-primary', 'result-secondary', 'result-next']) {
      expect(ended.buttons[key], `无掉落结算仍应有 ${key}`).toBeTruthy();
    }
    await page.waitForTimeout(300);
    await saveScreenshot(page, testInfo, 'v24-t4-result-no-anchor');
    expectNoErrors(collector);
  });

  // =========================================================================
  // t5 · 极品仅地狱 / 首通保底
  // =========================================================================

  test('t5a · 极品仅地狱：第 39 难地狱首通（快速全对）必掉金刚琢（legendary 5★，自动入槽）', async ({ page }, testInfo) => {
    test.setTimeout(200_000);
    const collector = collectErrors(page);
    await seedSave(page, makeSaveV4({ nanCount: 38 }));
    let snap = await gotoMenu(page);
    expect(snap.save!.cleared['39']).toBeUndefined();
    const ended = await winFast(page, 39, '地狱');
    const drop = ended.combat!.resultTreasure;
    expect(drop, '地狱首通必掉极品').toBeTruthy();
    expect(drop).toMatchObject({
      id: 'jingang-zhuo',
      name: '金刚琢',
      rarity: 'legendary',
      stars: 5,
      autoCarried: true,
      slotIndex: 0,
      ownedCount: 1,
      firstClear: true,
    });
    expect(drop!.sourceLine).toContain('第 39 难');
    expect(drop!.sourceLine).toContain('青牛精');
    expect(ended.save!.treasures).toEqual({ owned: ['jingang-zhuo'], loadout: ['jingang-zhuo', null, null] });
    expect(ended.save!.cleared['39']).toEqual(['地狱']);
    const stored = await readStoredSave(page);
    expect(stored).toMatchObject({
      schemaVersion: 4,
      treasures: { owned: ['jingang-zhuo'], loadout: ['jingang-zhuo', null, null] },
    });
    await page.waitForTimeout(320);
    await saveScreenshot(page, testInfo, 'v24-t5-result-legendary-hell');
    expectNoErrors(collector);
  });

  test('t5b · 极品基础/困难权重为 0：第 39 难基础/困难首通均不掉落金刚琢（首通保底不跨界补发）', async ({ page }) => {
    test.setTimeout(240_000);
    const collector = collectErrors(page);
    await seedSave(page, makeSaveV4({ nanCount: 38 }));
    let snap = await gotoMenu(page);
    expect(snap.save!.cleared['39']).toBeUndefined();

    // 基础首通：唯一锚点宝物金刚琢是 legendary，基础权重为 0 → 无候选 → 无掉落。
    let ended = await winFast(page, 39, '基础');
    expect(ended.combat!.resultTreasure).toBeNull();
    expect(ended.save!.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(ended.save!.cleared['39']).toEqual(['基础']);

    // 困难首通：legendary 权重仍为 0 → 同样无掉落（首通保底不跨界补发）。
    ended = await winFast(page, 39, '困难');
    expect(ended.combat!.result).toBe('victory');
    expect(ended.combat!.resultTreasure).toBeNull();
    expect(ended.save!.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(ended.save!.cleared['39']).toEqual(['基础', '困难']);
    const stored = await readStoredSave(page);
    expect(stored).toMatchObject({ schemaVersion: 4, treasures: { owned: [], loadout: [null, null, null] } });
    expectNoErrors(collector);
  });
});
