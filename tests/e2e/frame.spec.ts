import { expect, test, type Page } from '@playwright/test';
import {
  chooseCombatOption,
  clickButton,
  clickRect,
  collectErrors,
  expectNoErrors,
  gotoCombat,
  gotoMenu,
  snapshot,
  waitForScene,
} from './helpers';
import type { DebugButton } from '../../src/app/debug';

/** 画框内线安全区（createScreenFrame：外框 inset 14，内线 21；按钮须在 24 边距内）。 */
const SAFE = 24;
const W = 1280;
const H = 720;

async function assertButtonsInFrame(page: Page, scene: string, filter?: (name: string) => boolean): Promise<void> {
  const snap = await snapshot(page);
  for (const [name, button] of Object.entries(snap.buttons)) {
    if (!button || typeof button.x !== 'number') continue;
    if (filter && !filter(name)) continue;
    const b = button as DebugButton;
    const l = b.x - b.width / 2;
    const r = b.x + b.width / 2;
    const t = b.y - b.height / 2;
    const bo = b.y + b.height / 2;
    expect(l, `${scene} · ${name} 左越界`).toBeGreaterThanOrEqual(SAFE);
    expect(r, `${scene} · ${name} 右越界`).toBeLessThanOrEqual(W - SAFE);
    expect(t, `${scene} · ${name} 上越界`).toBeGreaterThanOrEqual(SAFE);
    expect(bo, `${scene} · ${name} 下越界`).toBeLessThanOrEqual(H - SAFE);
  }
}

/** 弹出面板内的按钮须收在面板自身的画框内（含 margin 内边距）。 */
async function assertButtonsWithin(
  page: Page,
  scene: string,
  names: string[],
  box: { x: number; y: number; width: number; height: number },
  margin = 14,
): Promise<void> {
  const snap = await snapshot(page);
  const left = box.x + margin;
  const right = box.x + box.width - margin;
  const top = box.y + margin;
  const bottom = box.y + box.height - margin;
  for (const name of names) {
    const b = snap.buttons[name];
    if (!b || typeof b.x !== 'number') continue;
    expect(b.x - b.width / 2, `${scene} · ${name} 左越出面板`).toBeGreaterThanOrEqual(left);
    expect(b.x + b.width / 2, `${scene} · ${name} 右越出面板`).toBeLessThanOrEqual(right);
    expect(b.y - b.height / 2, `${scene} · ${name} 上越出面板`).toBeGreaterThanOrEqual(top);
    expect(b.y + b.height / 2, `${scene} · ${name} 下越出面板`).toBeLessThanOrEqual(bottom);
  }
}

test.describe('画框约束（V2.0：有框按钮须在画框内）', () => {
  test('l1 · 主菜单（含音频面板）/ 舆图 / 修行 / 图鉴：全部按钮在画框内', async ({ page }) => {
    const collector = collectErrors(page);
    let snap = await gotoMenu(page);
    await assertButtonsInFrame(page, '主菜单');
    await clickButton(page, snap.buttons['audio-toggle']!, 320);
    snap = await snapshot(page);
    expect(snap.buttons['audio-close']).toBeTruthy();
    await assertButtonsInFrame(page, '主菜单(音频面板)');
    await assertButtonsWithin(page, '主菜单(音频面板)', ['audio-bgm', 'audio-sfx', 'audio-voice', 'audio-close'], {
      x: 860, y: 418, width: 280, height: 262,
    });
    await clickButton(page, snap.buttons['audio-close']!, 260);

    await clickButton(page, snap.buttons.start!, 400);
    await waitForScene(page, 'WorldMapScene');
    await page.waitForTimeout(400);
    await assertButtonsInFrame(page, '舆图');

    await clickRect(page, (await snapshot(page)).map!.nodes[0]!, 320);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().map?.brief !== null, null, { timeout: 8_000 });
    await page.waitForTimeout(200);
    await assertButtonsInFrame(page, '舆图(简报)');
    await assertButtonsWithin(page, '舆图(简报)', ['brief-start', 'brief-skip'], { x: 170, y: 120, width: 940, height: 470 });
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['brief-start']!, 260);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().map?.modal !== null, null, { timeout: 8_000 });
    await page.waitForTimeout(200);
    await assertButtonsInFrame(page, '舆图(难度弹层)');
    // 难度弹层：弹层自身面板内的按钮/卡片（debug 记录在 map.modal 下，不在 buttons 表）
    {
      const modalSnap = await snapshot(page);
      const modal = modalSnap.map!.modal!;
      const mLeft = 150 + 14;
      const mRight = 150 + 980 - 14;
      const mTop = 90 + 14;
      const mBottom = 90 + 540 - 14;
      const rects = [modal.startButton, modal.closeButton, modal.backButton, ...modal.options.map((o) => o.rect)];
      for (const r of rects) {
        expect(r.x - r.width / 2, '弹层按钮左越出面板').toBeGreaterThanOrEqual(mLeft);
        expect(r.x + r.width / 2, '弹层按钮右越出面板').toBeLessThanOrEqual(mRight);
        expect(r.y - r.height / 2, '弹层按钮上越出面板').toBeGreaterThanOrEqual(mTop);
        expect(r.y + r.height / 2, '弹层按钮下越出面板').toBeLessThanOrEqual(mBottom);
      }
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await waitForScene(page, 'MainMenuScene');

    snap = await snapshot(page);
    await clickButton(page, snap.buttons.training!, 600);
    await waitForScene(page, 'TrainingScene');
    await assertButtonsInFrame(page, '修行', (name) => !name.startsWith('sys-detail-'));
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['sys-skill']!, 450);
    await page.waitForTimeout(260);
    // 修行明细：滚动行由遮罩裁剪，仅校验常驻按钮（关闭等）
    await assertButtonsInFrame(page, '修行(明细)', (name) => !name.startsWith('sys-detail-'));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await waitForScene(page, 'MainMenuScene');

    snap = await snapshot(page);
    await clickButton(page, snap.buttons.codex!, 600);
    await waitForScene(page, 'CodexScene');
    await assertButtonsInFrame(page, '图鉴');
    snap = await snapshot(page);
    await clickRect(page, snap.codex!.cards[0]!.rect, 400);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.detail !== null, null, { timeout: 8_000 });
    await page.waitForTimeout(200);
    await assertButtonsInFrame(page, '图鉴(详情)');
    expectNoErrors(collector);
  });

  test('l2 · 战斗（含四体系菜单/选项气泡/结算）：全部按钮在画框内', async ({ page }) => {
    const collector = collectErrors(page);
    let snap = await gotoCombat(page, 16, '基础');
    await assertButtonsInFrame(page, '战斗');
    // 技能菜单
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['action-skill']!, 400);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.menu !== null, null, { timeout: 8_000 });
    await assertButtonsInFrame(page, '战斗(技能菜单)');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    // 行动判定：选项气泡须在画框内
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['action-attack']!, 400);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 8_000 });
    snap = await snapshot(page);
    for (const option of snap.combat!.question!.options) {
      const { rect } = option;
      expect(rect.x - rect.width / 2, '选项气泡左越界').toBeGreaterThanOrEqual(SAFE);
      expect(rect.x + rect.width / 2, '选项气泡右越界').toBeLessThanOrEqual(W - SAFE);
      expect(rect.y - rect.height / 2, '选项气泡上越界').toBeGreaterThanOrEqual(SAFE);
      expect(rect.y + rect.height / 2, '选项气泡下越界').toBeLessThanOrEqual(H - SAFE);
    }
    await chooseCombatOption(page, true);
    // 快速战斗打完整场 → 结算按钮
    snap = await snapshot(page);
    if (snap.buttons['fast-toggle']) await clickButton(page, snap.buttons['fast-toggle']!, 200);
    for (let i = 0; i < 90; i += 1) {
      snap = await snapshot(page);
      if (snap.combat?.result) break;
      if (snap.combat?.question) {
        if (snap.combat.question.kind === 'defense') await clickRect(page, snap.combat.skipButton!, 120);
        else {
          const correct = snap.combat.question.options.find((o) => o.isCorrect)!;
          await clickRect(page, correct.rect, 120);
        }
        continue;
      }
      const attack = snap.combat?.actions.find((a) => a.kind === 'attack');
      if (attack?.enabled) await clickRect(page, attack.rect, 140);
      else await page.waitForTimeout(120);
    }
    await page.waitForTimeout(300);
    snap = await snapshot(page);
    expect(snap.combat?.result).toBeTruthy();
    expect(snap.buttons['result-primary']).toBeTruthy();
    await assertButtonsInFrame(page, '战斗(结算)');
    await assertButtonsWithin(
      page,
      '战斗(结算)',
      Object.keys(snap.buttons).filter((n) => n.startsWith('result-')),
      { x: 260, y: 110, width: 760, height: 500 },
    );
    expectNoErrors(collector);
  });
});
