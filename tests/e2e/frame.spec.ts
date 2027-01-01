import { expect, test, type Page } from '@playwright/test';
import {
  chooseCombatOption,
  clickButton,
  clickRect,
  collectErrors,
  expectNoErrors,
  gotoCombat,
  gotoMenu,
  skipDefense,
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

/** 单个矩形在 1280×720 画框安全区内。 */
function expectRectInFrame(rect: { x: number; y: number; width: number; height: number }, label: string): void {
  expect(rect.x - rect.width / 2, `${label} 左越界`).toBeGreaterThanOrEqual(SAFE);
  expect(rect.x + rect.width / 2, `${label} 右越界`).toBeLessThanOrEqual(W - SAFE);
  expect(rect.y - rect.height / 2, `${label} 上越界`).toBeGreaterThanOrEqual(SAFE);
  expect(rect.y + rect.height / 2, `${label} 下越界`).toBeLessThanOrEqual(H - SAFE);
}

/** 内层矩形完全收在外层矩形内（margin 内缩）。 */
function expectRectInside(
  inner: { x: number; y: number; width: number; height: number },
  outer: { x: number; y: number; width: number; height: number },
  label: string,
  margin = 6,
): void {
  expect(inner.x - inner.width / 2, `${label} 左越出容器`).toBeGreaterThanOrEqual(outer.x - outer.width / 2 + margin);
  expect(inner.x + inner.width / 2, `${label} 右越出容器`).toBeLessThanOrEqual(outer.x + outer.width / 2 - margin);
  expect(inner.y - inner.height / 2, `${label} 上越出容器`).toBeGreaterThanOrEqual(outer.y - outer.height / 2 + margin);
  expect(inner.y + inner.height / 2, `${label} 下越出容器`).toBeLessThanOrEqual(outer.y + outer.height / 2 - margin);
}

/** V2.4 题卷几何：固定单一容器 {x:640,y:405,width:600,height:550}；选项/跳过须在卷内、选项点击区 ≥44px。 */
function assertQuestionInFrame(
  snap: Awaited<ReturnType<typeof snapshot>>,
  label: string,
): void {
  const q = snap.combat?.question;
  expect(q, `${label} 应有题卷`).toBeTruthy();
  expectRectInFrame(q!.panelRect, `${label} 题卷面板`);
  expect(q!.panelRect.width, `${label} 题卷宽`).toBe(600);
  expect(q!.panelRect.height, `${label} 题卷高`).toBe(550);
  expect(q!.panelRect.x, `${label} 题卷中心 x`).toBe(640);
  expect(q!.panelRect.y, `${label} 题卷中心 y`).toBe(405);
  for (const option of q!.options) {
    expectRectInside(option.rect, q!.panelRect, `${label} 选项 ${option.displayKey}`);
    expectRectInFrame(option.rect, `${label} 选项 ${option.displayKey}`);
    expect(option.rect.height, `${label} 选项 ${option.displayKey} 点击区高度`).toBeGreaterThanOrEqual(44);
  }
  // V2.4 渲染实测：题卷文字（题干/头部/帮助/选项）实际高度不得越出各自容器。
  const fit = q!.textFit;
  expect(fit, `${label} 应提供 textFit 渲染实测`).toBeTruthy();
  expect(fit.overflow, `${label} 文本渲染不得溢出（textFit.overflow=false）`).toBe(false);
  for (const option of fit.options) {
    expect(option.ok, `${label} 选项 ${option.key} 渲染块应贴合卡片`).toBe(true);
  }
  // 题卷打开时底部行动菜单隐藏（全部 disabled），activeActorId 为 null（题卷不挂角色）。
  expect(snap.combat!.actions.every((a) => a.enabled === false), `${label} 行动菜单应隐藏/禁用`).toBe(true);
  expect(snap.buttons['action-attack']!.enabled, `${label} action-attack 应禁用`).toBe(false);
  expect(snap.combat!.activeActorId, `${label} 题卷打开时 activeActorId 应为 null`).toBeNull();
  if (q!.kind === 'defense') {
    expect(snap.combat!.skipButton, `${label} 防守题应有跳过按钮`).toBeTruthy();
    expectRectInside(snap.combat!.skipButton!, q!.panelRect, `${label} 跳过按钮`);
    expectRectInFrame(snap.combat!.skipButton!, `${label} 跳过按钮`);
  } else {
    expect(snap.combat!.skipButton, `${label} 行动题不应有跳过按钮`).toBeNull();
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
    // V2.4：修行页「前往西游法宝录」入口同样在画框内。
    expect(snap.buttons['goto-treasures']?.enabled, '修行页应有可点的「前往西游法宝录」').toBe(true);
    await assertButtonsInFrame(page, '修行(宝物入口)', (name) => name === 'goto-treasures' || !name.startsWith('sys-detail-'));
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

    // V2.4 西游法宝录：页签 / 槽位 / 筛选 / 分页 / 槽位选择弹层 / 未获得详情按钮全部在画框安全区内。
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.detail === null, null, { timeout: 8_000 });
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['tab-treasures']!, 400);
    await page.waitForFunction(
      () => {
        const s = window.__XIXING__?.getSnapshot();
        return s?.codex?.tab === 'treasures' && s.codex.treasures !== null;
      },
      null,
      { timeout: 12_000 },
    );
    await page.waitForTimeout(600);
    await assertButtonsInFrame(page, '图鉴(西游法宝录)');
    snap = await snapshot(page);
    const treasureCodex = snap.codex!.treasures!;
    expect(treasureCodex.cards).toHaveLength(8);
    for (const card of treasureCodex.cards) expectRectInFrame(card.rect, `宝物卡片 ${card.id}`);
    for (const slot of treasureCodex.slotRects) expectRectInFrame(slot, '宝物槽位');
    // 槽位选择弹层（新档未拥有 → 空态弹层）：关闭按钮在画框内。
    await clickButton(page, snap.buttons['treasure-slot-0']!, 350);
    await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().buttons['treasure-slot-picker-close']), null, {
      timeout: 8_000,
    });
    await page.waitForTimeout(220);
    await assertButtonsInFrame(page, '图鉴(宝物槽位弹层)');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.__XIXING__?.getSnapshot().buttons['treasure-slot-picker-close'], null, {
      timeout: 8_000,
    });
    await page.waitForTimeout(220);
    // 未获得旧版照妖镜详情：关闭/携带按钮（在详情面板内且不越画框）。
    snap = await snapshot(page);
    const legacyCard = snap.codex!.treasures!.cards.find((card) => card.id === 'zhaoyao-jing')!;
    expect(legacyCard, '首屏应有旧版照妖镜').toBeTruthy();
    await clickRect(page, legacyCard.rect, 350);
    await page.waitForFunction(
      () => window.__XIXING__?.getSnapshot().codex?.treasures?.detail?.id === 'zhaoyao-jing',
      null,
      { timeout: 8_000 },
    );
    await page.waitForTimeout(320);
    await assertButtonsInFrame(page, '图鉴(宝物详情)');
    snap = await snapshot(page);
    expectRectInFrame(snap.codex!.treasures!.detail!.panelRect, '宝物详情面板');
    expectRectInside(snap.buttons['treasure-detail-close']!, snap.codex!.treasures!.detail!.panelRect, '详情关闭按钮', 10);
    expectRectInside(snap.buttons['treasure-loadout-toggle']!, snap.codex!.treasures!.detail!.panelRect, '详情携带按钮', 10);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.treasures?.detail === null, null, { timeout: 8_000 });
    expectNoErrors(collector);
  });

  test('l2 · 战斗（技能菜单/固定题卷/防守跳过/结算）：按钮在画框内、题卷元素在卷内、行动菜单隐藏', async ({ page }) => {
    const collector = collectErrors(page);
    let snap = await gotoCombat(page, 16, '基础');
    await page.waitForFunction(
      () => {
        const c = window.__XIXING__?.getSnapshot().combat;
        return Boolean(c) && !c!.presentationBusy && c!.rosterEntrance.done && Boolean(c!.actions.find((a) => a.kind === 'attack')?.enabled);
      },
      null,
      { timeout: 15_000 },
    );
    await page.waitForTimeout(220);
    await assertButtonsInFrame(page, '战斗');
    // 技能菜单
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['action-skill']!, 400);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.menu !== null, null, { timeout: 8_000 });
    await page.waitForTimeout(180);
    snap = await snapshot(page);
    await assertButtonsInFrame(page, '战斗(技能菜单)');
    expect(snap.combat!.actions.every((a) => a.enabled === false), '菜单打开时行动按钮应禁用').toBe(true);
    expect(snap.combat!.activeActorId, '菜单打开时 activeActorId 应为 null').toBeNull();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.menu === null, null, { timeout: 6_000 });
    await page.waitForTimeout(250);
    // 行动题卷：固定题卷在安全区；选项/跳过全部在卷内；打开时底部行动菜单隐藏（disabled）。
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['action-attack']!, 400);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 8_000 });
    await page.waitForTimeout(160);
    snap = await snapshot(page);
    const firstQuestion = snap.combat!.question!;
    assertQuestionInFrame(snap, '战斗(行动题卷)');
    // 题卷打开时点原「攻击」按钮位置：不开启新题、不结算、不关闭题卷。
    await clickRect(page, snap.combat!.actions.find((a) => a.kind === 'attack')!.rect, 340);
    snap = await snapshot(page);
    expect(snap.combat!.question, '题卷打开时点原行动按钮不得关闭题卷').not.toBeNull();
    expect(snap.combat!.question!.id).toBe(firstQuestion.id);
    expect(snap.combat!.judgments.total).toBe(0);
    await chooseCombatOption(page, true);
    // 快速战斗打完整场；期间逐题验证题卷/选项/跳过在卷内与画框内，行动菜单隐藏。
    snap = await snapshot(page);
    if (snap.buttons['fast-toggle']) await clickButton(page, snap.buttons['fast-toggle']!, 200);
    let sawDefense = false;
    let sawQuestion = 0;
    for (let i = 0; i < 110; i += 1) {
      snap = await snapshot(page);
      if (snap.combat?.result) break;
      if (snap.combat?.question) {
        sawQuestion += 1;
        assertQuestionInFrame(snap, `战斗(题卷#${sawQuestion})`);
        if (snap.combat.question.kind === 'defense') {
          sawDefense = true;
          await skipDefense(page);
        } else {
          await chooseCombatOption(page, true);
        }
        continue;
      }
      const attack = snap.combat?.actions.find((a) => a.kind === 'attack');
      if (attack?.enabled) await clickRect(page, attack.rect, 140);
      else await page.waitForTimeout(120);
    }
    await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().buttons['result-primary']), null, {
      timeout: 12_000,
    });
    await page.waitForTimeout(300);
    snap = await snapshot(page);
    expect(snap.combat?.result, '应打完一场').toBeTruthy();
    expect(sawDefense, '整场应至少出现一次防守题卷（验证 skipButton 在卷内）').toBe(true);
    expect(sawQuestion).toBeGreaterThanOrEqual(2);
    // 题卷关闭 / 结算后：行动菜单恢复可点（或结算面板接管）；结算按钮全部在画框与旧结算面板内。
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
