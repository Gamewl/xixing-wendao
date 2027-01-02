import { expect, test } from '@playwright/test';
import {
  SAVE_KEY,
  clickButton,
  clickRect,
  collectErrors,
  fightToEnd,
  gotoCombat,
  gotoMenu,
  readStoredSave,
  saveScreenshot,
  snapshot,
  waitForScene,
} from './helpers';
import { makeSaveV4, seedSave } from './presets';

/**
 * M4 验收：有/无素材两态全流程通过。
 * 本文件验证「无素材态」——拦截并中止全部图片/音频请求（立绘/背景/特效/音频全部 abort），
 * 游戏必须走程序化回退完成整场战斗并正常写档，且无页面级异常。
 */
test.describe('无素材两态（M4 验收）', () => {
  test('k · 断掉全部素材请求：战斗直达可打、胜利写档、无页面级异常', async ({ page }) => {
    // Vite publicDir 的内容（chars/scenes/fx/audio 等）直接挂在根路径，不能只拦 /assets/**。
    await page.route(/\.(?:png|jpe?g|webp|gif|svg|mp3|ogg|wav|m4a|mp4|webm)(?:\?.*)?$/i, (route) => route.abort());
    const collector = collectErrors(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.evaluate((key) => window.localStorage.removeItem(key), SAVE_KEY);
    await gotoCombat(page, 1, '基础');
    const result = await fightToEnd(page, { correct: true, defense: 'skip' });
    expect(result.combat?.result, '无素材态战斗应仍可胜利').toBe('victory');
    // issue #1：无素材时动作/特效走程序化像素回退、音效静默降级；演出计划仍应完整且无 fallback。
    expect(result.combat?.presentationBusy).toBe(false);
    expect(result.combat?.lastPlan?.kind).toBe('end');
    expect(result.combat?.lastPlan?.fallback).toBe(false);
    expect(result.combat?.sfxLog.length).toBeGreaterThan(0);
    // V2.3.0 后续：独立特效图请求全部失败时不得误记为已加载/已使用，仍走程序化回退。
    expect(result.combat?.fxAssetsLoaded).toBe(0);
    // V2.4 技能系统：asset_map.fx 170 → 257（+69 敌技 +1 敌方施法共享 +19 技能/形态/被动 −2 删除）。
    expect(result.combat?.fxAssetsTotal).toBe(257);
    expect(result.combat?.fxAssetsUsed).toEqual([]);
    const stored = await readStoredSave(page);
    expect(stored?.schemaVersion).toBe(4);
    expect(stored?.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect((stored?.cleared as Record<string, string[]> | undefined)?.['1']).toContain('基础');
    const pageErrors = collector.errors.filter((entry) => entry.includes('[pageerror]'));
    expect(pageErrors, '无素材态不应有页面级异常').toEqual([]);
  });

  test('t6c · 无素材态宝物链路：断全部图片/音频 → 第 11 难基础首通仍掉黑缨枪并写 v4；西游法宝录占位显示不崩溃、无动画、仍可卸下携带', async ({
    page,
  }, testInfo) => {
    test.setTimeout(200_000);
    await page.route(/\.(?:png|jpe?g|webp|gif|svg|mp3|ogg|wav|m4a|mp4|webm)(?:\?.*)?$/i, (route) => route.abort());
    const collector = collectErrors(page);
    await seedSave(page, makeSaveV4({ nanCount: 10 }));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await gotoCombat(page, 11, '基础');
    await page.waitForFunction(
      () => {
        const c = window.__XIXING__?.getSnapshot().combat;
        return Boolean(c) && !c!.presentationBusy && c!.rosterEntrance.done && Boolean(c!.actions.find((a) => a.kind === 'attack')?.enabled);
      },
      null,
      { timeout: 20_000 },
    );
    await page.waitForTimeout(220);
    let snap = await snapshot(page);
    await clickButton(page, snap.buttons['fast-toggle']!, 200);
    snap = await snapshot(page);
    expect(snap.combat?.fastCombat).toBe(true);
    snap = await fightToEnd(page, { correct: true, defense: 'correct', maxSteps: 120 });
    expect(snap.combat?.result, '无素材态战斗仍应胜利').toBe('victory');
    // 掉落/写档是纯逻辑，不依赖图片/音频素材：首通仍必掉黑缨枪、自动入槽并写 v4。
    expect(snap.combat?.resultTreasure).toMatchObject({
      id: 'heiying-qiang',
      name: '黑缨枪',
      rarity: 'common',
      stars: 1,
      autoCarried: true,
      slotIndex: 0,
      ownedCount: 1,
      firstClear: true,
    });
    expect(snap.save?.treasures).toEqual({ owned: ['heiying-qiang'], loadout: ['heiying-qiang', null, null] });
    const stored = await readStoredSave(page);
    expect(stored?.schemaVersion).toBe(4);
    expect((stored?.treasures as { owned: string[]; loadout: unknown[] }).owned).toEqual(['heiying-qiang']);
    expect((stored?.treasures as { loadout: unknown[] }).loadout).toEqual(['heiying-qiang', null, null]);

    // 回主菜单 → 图鉴 → 西游法宝录（图片请求仍全部中止 → 程序化占位）。
    await gotoMenu(page);
    snap = await snapshot(page);
    await clickButton(page, snap.buttons.codex!, 350);
    await waitForScene(page, 'CodexScene');
    await page.waitForTimeout(300);
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['tab-treasures']!, 350);
    await page.waitForFunction(
      () => {
        const s = window.__XIXING__?.getSnapshot();
        return s?.codex?.tab === 'treasures' && s.codex.treasures !== null;
      },
      null,
      { timeout: 15_000 },
    );
    await page.waitForTimeout(1600);
    snap = await snapshot(page);
    let codex = snap.codex!.treasures!;
    expect(codex).toMatchObject({ ownedCount: 1, collectibleTotal: 17, catalogTotal: 18, legacyCount: 1, page: 1, totalPages: 3 });
    expect(codex.cards).toHaveLength(8);
    // 无素材：不进入序列帧循环（占位静帧），不崩。
    expect(codex.animatedCount).toBe(0);
    expect(codex.cards.every((c) => c.animated === false && c.currentFrame === 0)).toBe(true);
    for (const card of codex.cards) {
      expect(card.rect.width, `卡片 ${card.id} 仍应布局`).toBeGreaterThan(0);
      expect(card.rect.height).toBeGreaterThan(0);
    }
    // 黑缨枪在第 2 页：翻页后应显示已拥有/已携带状态；无素材仍渲染占位。
    await clickButton(page, snap.buttons['treasure-next']!, 300);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.page === 2, null, { timeout: 8000 });
    await page.waitForTimeout(1200);
    snap = await snapshot(page);
    codex = snap.codex!.treasures!;
    expect(codex.animatedCount).toBe(0);
    expect(codex.cards).toHaveLength(8);
    const droppedCard = codex.cards.find((c) => c.id === 'heiying-qiang');
    expect(droppedCard, '第 2 页应有黑缨枪').toBeTruthy();
    expect(droppedCard).toMatchObject({ name: '黑缨枪', owned: true, equippedSlot: 0, animated: false, currentFrame: 0 });
    await saveScreenshot(page, testInfo, 'v24-t6-no-assets-codex');

    // 无素材态仍可打开详情：立绘走占位（无动画），携带按钮可用（owned）。
    await clickRect(page, droppedCard!.rect, 350);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.detail?.id === 'heiying-qiang', null, {
      timeout: 8000,
    });
    await page.waitForTimeout(500);
    snap = await snapshot(page);
    codex = snap.codex!.treasures!;
    expect(codex.detail).toMatchObject({
      id: 'heiying-qiang',
      name: '黑缨枪',
      owned: true,
      legacy: false,
      droppable: true,
      loadoutEnabled: true,
      animated: false,
      currentFrame: 0,
    });
    // frameCount 是目录/精灵表声明的帧数（10）；无素材时真正判据是 animated=false 且 currentFrame 恒 0（静帧）。
    expect(codex.detail!.frameCount).toBe(10);
    expect(codex.animatedCount).toBe(0);
    expect(snap.buttons['treasure-detail-close']).toBeTruthy();
    expect(snap.buttons['treasure-loadout-toggle']).toBeTruthy();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.detail === null, null, { timeout: 8000 });
    await page.waitForTimeout(260);

    // 无素材态仍可卸下携带并即时写档（操作不依赖图片/音效素材）。
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['treasure-slot-0']!, 350);
    await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-unequip']), null, {
      timeout: 8000,
    });
    await page.waitForTimeout(180);
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['treasure-slot-unequip']!, 350);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.loadout?.[0] === null, null, {
      timeout: 8000,
    });
    await page.waitForTimeout(320);
    snap = await snapshot(page);
    expect(codexTreasuresOf(snap).loadout).toEqual([null, null, null]);
    expect(snap.save?.treasures).toEqual({ owned: ['heiying-qiang'], loadout: [null, null, null] });
    expect((await readStoredSave(page))?.treasures).toEqual({ owned: ['heiying-qiang'], loadout: [null, null, null] });
    // 无素材下的资源失败属既定降级；不得出现页面级异常/脚本报错。
    expect(collector.errors.filter((entry) => entry.includes('[pageerror]'))).toEqual([]);
    expect(
      collector.errors.filter(
        (entry) => entry.includes('[console.error]') && !/Failed to load resource|net::ERR|ERR_ABORTED/i.test(entry),
      ),
    ).toEqual([]);
  });
});

function codexTreasuresOf(snap: Awaited<ReturnType<typeof snapshot>>) {
  const treasures = snap.codex?.treasures;
  expect(treasures, 'codex.treasures 应存在').toBeTruthy();
  return treasures!;
}
