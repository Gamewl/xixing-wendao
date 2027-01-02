import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { DebugCombatQuestion, DebugSnapshot, Rect } from '../../src/app/debug';
import type { Difficulty } from '../../src/data/types';
import { makeSaveV4, seedSave } from './presets';
import {
  chooseCombatOption,
  clickButton,
  clickRect,
  collectErrors,
  expectNoErrors,
  fightToEnd,
  gotoCombat,
  saveScreenshot,
  snapshot,
  waitForScene,
} from './helpers';

/**
 * V2.4 题卷 E2E（issue #3）：
 * - q1 行动题卷：固定位置/头部/选项在卷内/菜单与字幕隐藏/不随角色移动/点原行动按钮不触发新题；
 * - q2 防守题卷：header「防守 · 敌人来袭」、skipButton 在卷内、跳过=全额受击、答对=减伤 60%、连对达标=完美格挡；
 * - q3 键盘/锁定/反馈：A–D、1–4、作答即锁、连点连按只结算一次、答对/答错盖章截图、Esc 行动收卷；q3b 防守 Esc=跳过；
 * - q4 真实长题干/长选项（Q1431 nan=40 地狱 70 字题干；Q0349 nan=10 地狱 60 字选项）：全文与题库逐字一致、不截断、在卷内；
 * - q5 状态恢复：连续 4 次行动 + 防守后回合/连击/血量/判定/HUD 与按钮位置无错位，结算三按钮可点并返回舆图。
 */

interface BankQuestion {
  id: string;
  nan: number;
  difficulty: string;
  stem: string;
  options: Record<string, string>;
  answer: string;
}

const CURATED = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'data/questions_curated.json'), 'utf8'),
) as { questions: BankQuestion[] };
const QUESTION_BY_ID = new Map(CURATED.questions.map((q) => [q.id, q]));
const LONG_STEM_ID = 'Q1431';
const LONG_OPTION_ID = 'Q0349';

const SAFE = 24;
const W = 1280;
const H = 720;
/** V2.4 固定题卷几何（1280×720 安全区内；x 340..940 / y 130..680，不随题目/角色变化）。 */
const FIXED_PANEL: Rect = { x: 640, y: 405, width: 600, height: 550 };

/**
 * 属性公式减伤（issue #5 §5.1，与引擎 power.mitigation 同口径）：
 * r = min(0.75, DEF / (DEF + K))，K = 120 + 10 × 等级。
 */
function mitigationRate(def: number, level: number): number {
  const k = 120 + 10 * level;
  const d = Math.max(0, def);
  return d <= 0 ? 0 : Math.min(0.75, d / (d + k));
}

/** 物理伤害（issue #5 §5.2）：max(1, round(ATK × power × (1 − r物)))。 */
function physicalDamage(attackerAtk: number, target: { def: number; level: number }, power = 1): number {
  return Math.max(1, Math.round(attackerAtk * power * (1 - mitigationRate(target.def, target.level))));
}

/** 答错遭反击（issue #5 §5.3）：max(1, round(敌 ATK × counterPower 0.6 × (1 − r物)))。 */
function counterDamage(enemyAtk: number, target: { def: number; level: number }): number {
  return physicalDamage(enemyAtk, target, 0.6);
}

function expectInSafeFrame(rect: Rect, label: string, margin = SAFE): void {
  expect(rect.width, `${label} 宽应为正`).toBeGreaterThan(0);
  expect(rect.height, `${label} 高应为正`).toBeGreaterThan(0);
  expect(rect.x - rect.width / 2, `${label} 左越出安全区`).toBeGreaterThanOrEqual(margin);
  expect(rect.x + rect.width / 2, `${label} 右越出安全区`).toBeLessThanOrEqual(W - margin);
  expect(rect.y - rect.height / 2, `${label} 上越出安全区`).toBeGreaterThanOrEqual(margin);
  expect(rect.y + rect.height / 2, `${label} 下越出安全区`).toBeLessThanOrEqual(H - margin);
}

function expectWithin(inner: Rect, outer: Rect, label: string, margin = 8): void {
  expect(inner.x - inner.width / 2, `${label} 左越出容器`).toBeGreaterThanOrEqual(outer.x - outer.width / 2 + margin);
  expect(inner.x + inner.width / 2, `${label} 右越出容器`).toBeLessThanOrEqual(outer.x + outer.width / 2 - margin);
  expect(inner.y - inner.height / 2, `${label} 上越出容器`).toBeGreaterThanOrEqual(outer.y - outer.height / 2 + margin);
  expect(inner.y + inner.height / 2, `${label} 下越出容器`).toBeLessThanOrEqual(outer.y + outer.height / 2 - margin);
}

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

/** 等待下一位行动者/敌方阶段就绪（题卷收起且演出结束）。 */
async function waitNextReady(page: Page): Promise<DebugSnapshot> {
  await page.waitForFunction(
    () => {
      const c = window.__XIXING__?.getSnapshot().combat;
      if (!c || c.presentationBusy || c.menu || c.result) return false;
      // 最后一位行动者答对后可能直接进入敌方回合并已打开防守题卷：允许 enemy 阶段（题卷为空或防守题）。
      if (c.phase === 'enemy') return c.question === null || c.question.kind === 'defense';
      if (c.question) return false;
      return Boolean(c.actions.find((a) => a.kind === 'attack')?.enabled);
    },
    null,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(180);
  return snapshot(page);
}

async function openAttackQuestion(page: Page): Promise<DebugSnapshot> {
  const before = await waitCombatReady(page);
  expect(before.combat!.actions.find((a) => a.kind === 'attack')!.enabled, '普攻行动应可用').toBe(true);
  let opened = false;
  for (let attempt = 0; attempt < 4 && !opened; attempt += 1) {
    await page.waitForTimeout(attempt === 0 ? 120 : 220);
    const cur = await waitCombatReady(page);
    await clickButton(page, cur.buttons['action-attack']!, 0);
    try {
      await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 2_500 });
      opened = true;
    } catch {
      // 点击落在入场/动画窗口时重试
    }
  }
  expect(opened, '普攻题卷应打开').toBe(true);
  await page.waitForTimeout(160);
  return snapshot(page);
}

async function waitDefenseQuestion(page: Page): Promise<DebugSnapshot> {
  await page.waitForFunction(
    () => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return Boolean(c) && c!.presentationBusy === false && c!.question?.kind === 'defense';
    },
    null,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(160);
  return snapshot(page);
}

/** 等待当前题卷被处理完（题目消失/换题/结算），且演出不忙。 */
async function waitQuestionResolved(page: Page, prevId: string): Promise<void> {
  await page.waitForFunction(
    (id) => {
      const c = window.__XIXING__?.getSnapshot().combat;
      if (!c || c.presentationBusy) return false;
      if (c.result !== null) return true;
      return c.question === null || c.question.id !== id;
    },
    prevId,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(160);
}

function assertQuestionGeometry(q: DebugCombatQuestion, label: string): void {
  expectInSafeFrame(q.panelRect, `${label} 题卷面板`);
  expect(q.panelRect, `${label} 应为固定题卷几何 600×550（不随题目内容/角色变化）`).toEqual(FIXED_PANEL);
  expect(q.panelRect.width, `${label} 题卷宽度应为 540–640`).toBeGreaterThanOrEqual(540);
  expect(q.panelRect.width).toBeLessThanOrEqual(640);
  expect(['grid', 'list']).toContain(q.layout);
  expect(typeof q.scrollable).toBe('boolean');
  for (const option of q.options) {
    expect(option.text.length, `${label} 选项 ${option.displayKey} 不得为空`).toBeGreaterThan(0);
    expect(option.rect.height, `${label} 选项 ${option.displayKey} 点击区高度应 ≥ 44px`).toBeGreaterThanOrEqual(44);
    expectWithin(option.rect, q.panelRect, `${label} 选项 ${option.displayKey}`, 6);
    expectInSafeFrame(option.rect, `${label} 选项 ${option.displayKey}`);
    expect(option.text.endsWith('…'), `${label} 选项 ${option.displayKey} 不得省略号截断`).toBe(false);
  }
  // V2.4 渲染实测贴合（Phaser Text 实际高度）：防 Q0349 6 行 B 选项越出卡片 / Q1431 题干压底边回归。
  // 注意：这里校验的是「渲染包围盒 vs 卡片/底板/题卷」，不再只信 debug rect/全文。
  const fit = q.textFit;
  expect(fit, `${label} 应提供 textFit 渲染实测`).toBeTruthy();
  expect(fit.overflow, `${label} 文本渲染不得溢出（textFit.overflow=false）`).toBe(false);
  for (const [key, box] of [
    ['stem', fit.stem],
    ['header', fit.header],
    ['help', fit.help],
  ] as const) {
    expect(box.ok, `${label} ${key} 渲染块应贴合（≥4px 余量）`).toBe(true);
    expect(box.top, `${label} ${key} 顶部应在题卷内`).toBeGreaterThanOrEqual(box.panelTop + 4 - 0.02);
    expect(box.bottom, `${label} ${key} 底部应在题卷内`).toBeLessThanOrEqual(box.panelBottom - 4 + 0.02);
  }
  expect(fit.options, `${label} textFit.options 应逐个选项给出实测`).toHaveLength(q.options.length);
  for (const option of q.options) {
    const fitOption = fit.options.find((entry) => entry.key === option.displayKey);
    expect(fitOption, `${label} 选项 ${option.displayKey} 应有渲染实测`).toBeTruthy();
    expect(fitOption!.ok, `${label} 选项 ${option.displayKey} 全文应贴合卡片（≥4px 余量）`).toBe(true);
    expect(fitOption!.top, `${label} 选项 ${option.displayKey} 顶部应在卡片内（top ≥ cardTop+4）`).toBeGreaterThanOrEqual(
      fitOption!.cardTop + 4 - 0.02,
    );
    expect(fitOption!.bottom, `${label} 选项 ${option.displayKey} 底部应在卡片内（bottom ≤ cardBottom−4）`).toBeLessThanOrEqual(
      fitOption!.cardBottom - 4 + 0.02,
    );
  }
}

interface CdpLike {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

/** 立即通过 CDP 截屏（不做 Playwright 的稳定性等待），用于抓 200ms 盖章反馈。 */
async function captureNow(cdp: CdpLike, testInfo: TestInfo, name: string): Promise<void> {
  const result = (await cdp.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
  const file = testInfo.outputPath(`${name}.png`);
  fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

interface FoundQuestion {
  snap: DebugSnapshot;
  question: DebugCombatQuestion;
  battles: number;
  attacks: number;
}

/** 用真实题库连续全对作答，直到目标题出现（同一场答对移出题池；必要时重开，最多 maxBattles 场）。 */
async function fightUntilQuestion(
  page: Page,
  nan: number,
  difficulty: Difficulty,
  targetId: string,
  maxBattles = 3,
): Promise<FoundQuestion> {
  let attacks = 0;
  for (let battle = 1; battle <= maxBattles; battle += 1) {
    await gotoCombat(page, nan, difficulty);
    await waitCombatReady(page);
    for (let step = 0; step < 90; step += 1) {
      const snap = await snapshot(page);
      const c = snap.combat!;
      if (c.result) break;
      if (c.question) {
        if (c.question.id === targetId) return { snap, question: c.question, battles: battle, attacks };
        await chooseCombatOption(page, true);
        await waitNextReady(page);
        continue;
      }
      if (c.presentationBusy || c.phase === 'enemy') {
        await page.waitForTimeout(140);
        continue;
      }
      const attack = c.actions.find((a) => a.kind === 'attack');
      if (attack?.enabled) {
        await clickRect(page, attack.rect, 120);
        attacks += 1;
        await page.waitForFunction(
          () => {
            const s = window.__XIXING__?.getSnapshot().combat;
            return Boolean(s) && (s!.question !== null || s!.result !== null);
          },
          null,
          { timeout: 10_000 },
        );
        continue;
      }
      await page.waitForTimeout(140);
    }
  }
  throw new Error(`未在 ${maxBattles} 场内遇到目标题 ${targetId}`);
}

// ===========================================================================
// q1 · 行动题卷
// ===========================================================================

test.describe('V2.4 题卷 · 固定题卷与作答体验（E2E）', () => {
  test('q1 · 行动题卷：固定卷面/头部/选项在卷内/行动菜单隐藏；不随角色移动；点原行动按钮不触发新题', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    await gotoCombat(page, 16, '基础');
    let snap = await waitCombatReady(page);
    expect(snap.combat!.party).toHaveLength(4);
    const actor1 = snap.combat!.activeActorId!;
    const actorName1 = snap.combat!.party.find((u) => u.id === actor1)!.name;
    const enemyName = snap.combat!.enemies[0]!.name;

    snap = await openAttackQuestion(page);
    let q = snap.combat!.question!;
    expect(q.kind).toBe('action');
    expect(q.skippable).toBe(false);
    expect(snap.combat!.skipButton).toBeNull();
    expect(q.header).toContain(actorName1);
    expect(q.header).toContain('攻');
    expect(q.header).toContain(enemyName);
    expect(q.locked).toBe(false);
    expect(q.feedback).toBe('none');
    expect(q.options.length).toBeGreaterThanOrEqual(2);
    assertQuestionGeometry(q, '行动题卷');
    const panelRect = { ...q.panelRect };
    expect(panelRect).toEqual(FIXED_PANEL);
    const header1 = q.header;

    // 题卷打开时：底部行动按钮全部禁用 + 菜单不存在 + activeActorId=null（题卷不挂角色）。
    expect(snap.combat!.actions.every((a) => a.enabled === false)).toBe(true);
    expect(snap.buttons['action-attack']!.enabled).toBe(false);
    expect(snap.buttons['action-defend']!.enabled).toBe(false);
    expect(snap.combat!.menu).toBeNull();
    expect(snap.combat!.activeActorId).toBeNull();
    expect(snap.combat!.phase).toBe('party');
    await saveScreenshot(page, testInfo, 'v24-q1-action-question');

    // 面板固定：间隔 420ms 两次采样位置/尺寸一致。
    await page.waitForTimeout(420);
    q = (await snapshot(page)).combat!.question!;
    expect(q.panelRect).toEqual(panelRect);

    // 点原「攻击」按钮位置：不开启新题、不改变当前题卷、不结算判定。
    const beforeTotal = q.locked ? -1 : (await snapshot(page)).combat!.judgments.total;
    const attackRect = (await snapshot(page)).combat!.actions.find((a) => a.kind === 'attack')!.rect;
    await clickRect(page, attackRect, 380);
    snap = await snapshot(page);
    expect(snap.combat!.question, '题卷打开时点原行动按钮不应关闭题卷').not.toBeNull();
    expect(snap.combat!.question!.id).toBe(q.id);
    expect(snap.combat!.question!.locked).toBe(false);
    expect(snap.combat!.judgments.total).toBe(beforeTotal);
    expect(snap.combat!.activeActorId).toBeNull();
    expect(snap.combat!.actions.every((a) => a.enabled === false)).toBe(true);

    // 答对 → 轮到下一位行动者；题卷面板位置/尺寸保持同一容器（不跟随角色）；头部换人。
    await chooseCombatOption(page, true);
    snap = await waitNextReady(page);
    const actor2 = snap.combat!.activeActorId!;
    expect(actor2).not.toBe(actor1);
    const actorName2 = snap.combat!.party.find((u) => u.id === actor2)!.name;
    expect(snap.combat!.actions.find((a) => a.kind === 'attack')!.enabled).toBe(true);
    snap = await openAttackQuestion(page);
    q = snap.combat!.question!;
    expect(q.panelRect, '不同行动者共用同一固定题卷').toEqual(panelRect);
    expect(q.header).toContain(actorName2);
    expect(q.header).not.toBe(header1);
    expect(q.header).toContain('攻');
    assertQuestionGeometry(q, '下一位题卷');
    await saveScreenshot(page, testInfo, 'v24-q1-action-question-next-actor');
    expectNoErrors(collector);
  });

  // =========================================================================
  // q2 · 防守题卷
  // =========================================================================

  test('q2 · 防守题卷：header「防守 · 敌人来袭」/skip 在卷内；跳过=全额受击并恢复行动菜单；答对=减伤 60%；连对 3 完美格挡', async ({
    page,
  }, testInfo) => {
    test.setTimeout(170_000);
    const collector = collectErrors(page);
    // V2.4.2：第 1 难心魔已配置「轻慢之障」技能（power 0.8）与 Boss 阶段，不再是「无技能倍率」的普攻沙包；
    // 为保持本用例的确定性全额受击口径，改用第 2 难刘洪（同样只有唐僧、单敌、无技能/阶段）。
    await gotoCombat(page, 2, '基础');
    let snap = await waitCombatReady(page);
    expect(snap.combat!.party).toHaveLength(1);
    const enemyName = snap.combat!.enemies[0]!.name;
    const maxHp = snap.combat!.party[0]!.maxHp;
    const tangUnit = snap.combat!.party[0]!;
    const enemyUnit = snap.combat!.enemies[0]!;
    const raw = physicalDamage(enemyUnit.atk, tangUnit); // 基础难度·无技能倍率·全额受击（敌 ATK × (1 − r物)）
    const counter = counterDamage(enemyUnit.atk, tangUnit); // 普攻答错被反击（敌 ATK × 0.6 × (1 − r物)）
    const reduced = Math.max(1, Math.ceil(raw * (1 - 0.6))); // 防守答对减伤 60%
    expect(snap.combat!.party[0]!.hp).toBe(maxHp);

    // 第 1 回合：普攻答对 → 敌方来袭 → 防守题卷。
    snap = await openAttackQuestion(page);
    const attackQuestion = snap.combat!.question!;
    const actionPanel = { ...attackQuestion.panelRect };
    assertQuestionGeometry(attackQuestion, '行动题');
    await chooseCombatOption(page, true);
    snap = await waitDefenseQuestion(page);
    let q = snap.combat!.question!;
    expect(q.kind).toBe('defense');
    expect(q.skippable).toBe(true);
    expect(q.header).toContain('防守');
    expect(q.header).toContain(enemyName);
    expect(q.header).toContain('来袭');
    expect(q.locked).toBe(false);
    expect(q.feedback).toBe('none');
    // 行动/防守共用同一固定题卷容器。
    expect(q.panelRect, '防守题与行动题共用同一固定题卷').toEqual(actionPanel);
    assertQuestionGeometry(q, '防守题卷');
    // skipButton 在题卷内且可用；题卷打开时行动菜单禁用。
    const skip = snap.combat!.skipButton!;
    expect(skip, '防守题应有跳过按钮').toBeTruthy();
    expect(skip.label).toContain('跳过');
    expect(skip.enabled).toBe(true);
    expectWithin(skip, q.panelRect, '跳过按钮', 6);
    expectInSafeFrame(skip, '跳过按钮');
    expect(snap.combat!.actions.every((a) => a.enabled === false)).toBe(true);
    expect(snap.combat!.activeActorId).toBeNull();
    // 我方行动完毕进入敌方回合时 round 已 +1（第 1 回合 → 敌方回合 round=2）；skip 后回到 party 仍是 round=2。
    expect(snap.combat!.round).toBe(2);
    await page.waitForTimeout(200);
    await saveScreenshot(page, testInfo, 'v24-q2-defense-question');

    // 点「跳过」→ 全额受击；瞬间 locked/feedback=skipped，skip 禁用（连点无效）。
    const hpBeforeSkip = snap.combat!.party[0]!.hp;
    const totalBeforeSkip = snap.combat!.judgments.total;
    await clickRect(page, skip, 0);
    const lockedSnap = await snapshot(page);
    expect(lockedSnap.combat!.question?.locked, '点跳过后应立即锁定').toBe(true);
    expect(lockedSnap.combat!.question?.feedback, '跳过反馈应为 skipped').toBe('skipped');
    expect(lockedSnap.combat!.skipButton?.enabled).toBe(false);
    await waitQuestionResolved(page, q.id);
    snap = await waitNextReady(page);
    expect(snap.combat!.question).toBeNull();
    expect(snap.combat!.phase).toBe('party');
    expect(snap.combat!.round).toBe(2);
    expect(snap.combat!.activeActorId).toBe('tang-sanzang');
    expect(snap.combat!.actions.find((a) => a.kind === 'attack')!.enabled, '跳过收卷后行动菜单应恢复可点').toBe(true);
    expect(snap.buttons['action-attack']!.enabled).toBe(true);
    expect(snap.combat!.menu).toBeNull();
    expect(snap.combat!.party[0]!.hp, '跳过防守=全额受击').toBe(hpBeforeSkip - raw);
    expect(snap.combat!.judgments.total, '跳过不计入判定').toBe(totalBeforeSkip);
    expect(snap.combat!.combo).toBe(1); // 第 1 次普攻答对的连对保留
    expect(snap.combat!.skipButton).toBeNull();

    // 第 2 回合：普攻答错（被反击）→ 防守题答对 → 减伤 60%。
    snap = await openAttackQuestion(page);
    await chooseCombatOption(page, false);
    snap = await waitDefenseQuestion(page);
    q = snap.combat!.question!;
    expect(q.kind).toBe('defense');
    expect(q.header).toContain('防守');
    expect(q.panelRect).toEqual(actionPanel);
    const hpAtDefense = snap.combat!.party[0]!.hp;
    const hpBeforeRound2 = hpBeforeSkip - raw;
    expect(hpAtDefense, '普攻答错被反击扣血').toBe(hpBeforeRound2 - counter);
    expect(snap.combat!.judgments).toEqual({ correct: 1, total: 2 });
    expect(snap.combat!.combo).toBe(0);
    await chooseCombatOption(page, true);
    snap = await waitNextReady(page);
    expect(snap.combat!.question).toBeNull();
    expect(snap.combat!.phase).toBe('party');
    expect(snap.combat!.round).toBe(3);
    expect(snap.combat!.activeActorId).toBe('tang-sanzang');
    expect(snap.combat!.actions.find((a) => a.kind === 'attack')!.enabled).toBe(true);
    expect(snap.combat!.party[0]!.hp, '防守答对：减伤 60%').toBe(hpAtDefense - reduced);
    expect(snap.combat!.judgments).toEqual({ correct: 2, total: 3 });
    expect(snap.combat!.combo).toBe(1);

    // 第 3 回合：普攻答对 → 防守答对 → 连对 3 达成完美格挡（零伤害）。
    snap = await openAttackQuestion(page);
    await chooseCombatOption(page, true);
    snap = await waitDefenseQuestion(page);
    q = snap.combat!.question!;
    expect(q.kind).toBe('defense');
    const hpBeforeBlock = snap.combat!.party[0]!.hp;
    expect(snap.combat!.combo).toBe(2);
    expect(hpBeforeBlock).toBe(hpAtDefense - reduced);
    await chooseCombatOption(page, true);
    snap = await waitNextReady(page);
    expect(snap.combat!.round).toBe(4);
    expect(snap.combat!.activeActorId).toBe('tang-sanzang');
    expect(snap.combat!.combo, '防守答对后连对 3').toBe(3);
    expect(snap.combat!.party[0]!.hp, '连对 3 完美格挡：本次防守零伤害').toBe(hpBeforeBlock);
    expect(snap.combat!.judgments).toEqual({ correct: 4, total: 5 });
    expect(snap.combat!.actions.find((a) => a.kind === 'attack')!.enabled).toBe(true);
    expect(snap.combat!.skipButton).toBeNull();
    expectNoErrors(collector);
  });

  // =========================================================================
  // q3 · 键盘 / 锁定 / 反馈
  // =========================================================================

  test('q3a · 键盘与锁定：A–D / 1–4 作答生效；作答瞬间 locked + feedback；连点/连按/Esc 只结算一次；答对/答错盖章截图；Esc 行动收卷', async ({
    page,
  }, testInfo) => {
    test.setTimeout(160_000);
    const collector = collectErrors(page);
    await gotoCombat(page, 16, '基础');
    let snap = await waitCombatReady(page);
    const cdp = (await page.context().newCDPSession(page)) as unknown as CdpLike;
    const startTotal = snap.combat!.judgments.total;
    expect(startTotal).toBe(0);

    // ---- 第 1 题：字母键答对 → 盖章反馈 correct；锁定期间错误键/连点/Esc 全部无效。
    // V2.4.2：悟空持觔斗云 firstStrike，首轮顺序为 悟空 → 白龙马 → 猪八戒 → 唐僧（第 2 回合起从队首唐僧开始）。
    snap = await openAttackQuestion(page);
    let q = snap.combat!.question!;
    const correct = q.options.find((o) => o.isCorrect)!;
    const wrong = q.options.find((o) => !o.isCorrect)!;
    expect(snap.combat!.activeActorId).toBeNull();
    await page.keyboard.press(correct.displayKey.toLowerCase()); // A–D
    const lockedCorrect = await snapshot(page);
    await captureNow(cdp, testInfo, 'v24-q3-feedback-correct');
    expect(lockedCorrect.combat!.question, '反馈期间题卷仍在（盖章）').not.toBeNull();
    expect(lockedCorrect.combat!.question!.locked, '作答瞬间 locked=true').toBe(true);
    expect(lockedCorrect.combat!.question!.feedback, '答对反馈 correct').toBe('correct');
    expect(lockedCorrect.combat!.question!.id).toBe(q.id);
    // 锁定期间：重复按错误键、点错误选项、按 Esc 均不得改变结果。
    await page.keyboard.press(wrong.displayKey.toLowerCase());
    await clickRect(page, wrong.rect, 0);
    await page.keyboard.press('Escape');
    await waitQuestionResolved(page, q.id);
    snap = await waitNextReady(page);
    expect(snap.combat!.judgments, '连点/连按只结算一次').toEqual({ correct: 1, total: 1 });
    expect(snap.combat!.combo).toBe(1);
    expect(snap.combat!.activeActorId).toBe('bailongma');
    expect(snap.combat!.lastPlan?.action).toBe('attack');
    expect(snap.combat!.round).toBe(1);

    // ---- 第 2 题：数字键答错 → 盖章反馈 wrong；连按只结算一次、被反击扣血。
    snap = await openAttackQuestion(page);
    q = snap.combat!.question!;
    expect(q.locked, '新题应解除锁定').toBe(false);
    expect(q.feedback, '新题应清空反馈').toBe('none');
    const wrong2 = q.options.find((o) => !o.isCorrect)!;
    const wrongIndex = q.options.indexOf(wrong2);
    const bailongBefore = snap.combat!.party.find((u) => u.id === 'bailongma')!;
    const hpBeforeWrong = bailongBefore.hp;
    // 答错遭反击（属性公式）：敌 ATK × counterPower 0.6 × (1 − r物)
    const counter = counterDamage(snap.combat!.enemies[0]!.atk, bailongBefore);
    await page.keyboard.press(String(wrongIndex + 1)); // 1–4
    const lockedWrong = await snapshot(page);
    await captureNow(cdp, testInfo, 'v24-q3-feedback-wrong');
    expect(lockedWrong.combat!.question?.locked, '答错也应立即锁定').toBe(true);
    expect(lockedWrong.combat!.question?.feedback, '答错反馈 wrong').toBe('wrong');
    await page.keyboard.press(String(wrongIndex + 1));
    await page.keyboard.press(String(wrongIndex + 1));
    await clickRect(page, wrong2.rect, 0);
    await page.keyboard.press('Escape');
    await waitQuestionResolved(page, q.id);
    snap = await waitNextReady(page);
    expect(snap.combat!.judgments, '答错连按只结算一次').toEqual({ correct: 1, total: 2 });
    expect(snap.combat!.combo).toBe(0);
    expect(snap.combat!.activeActorId).toBe('zhu-bajie');
    expect(snap.combat!.party.find((u) => u.id === 'bailongma')!.hp, '答错被反击').toBe(hpBeforeWrong - counter);
    expect(snap.combat!.round).toBe(1);

    // ---- 第 3 题：Esc 行动收卷（旧语义）→ 不结算、不换人、不推进回合；可再次出题。
    snap = await openAttackQuestion(page);
    q = snap.combat!.question!;
    const totalBeforeEsc = snap.combat!.judgments.total;
    const comboBeforeEsc = snap.combat!.combo;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question === null, null, { timeout: 6000 });
    await page.waitForTimeout(220);
    snap = await snapshot(page);
    expect(snap.combat!.question).toBeNull();
    expect(snap.combat!.judgments.total, 'Esc 收卷不结算').toBe(totalBeforeEsc);
    expect(snap.combat!.judgments.correct).toBe(1);
    expect(snap.combat!.combo).toBe(comboBeforeEsc);
    expect(snap.combat!.activeActorId, 'Esc 收卷后仍是同一位行动者').toBe('zhu-bajie');
    expect(snap.combat!.actions.find((a) => a.kind === 'attack')!.enabled, '收卷后行动菜单恢复').toBe(true);
    expect(snap.buttons['action-attack']!.enabled).toBe(true);
    expect(snap.combat!.round).toBe(1);
    // 再点攻击可正常再次出题（题卷未被破坏）。
    snap = await openAttackQuestion(page);
    q = snap.combat!.question!;
    expect(q.kind).toBe('action');
    expect(q.locked).toBe(false);
    expect(q.feedback).toBe('none');
    assertQuestionGeometry(q, '收卷后重开题卷');
    expectNoErrors(collector);
  });

  test('q3b · 防守 Esc=跳过：锁定瞬间 feedback=skipped，重复 Esc/点击无效，全额受击且不计判定', async ({
    page,
  }, testInfo) => {
    test.setTimeout(100_000);
    const collector = collectErrors(page);
    // 同 q2：第 2 难刘洪为无技能单敌，避免第 1 难心魔的带名技能改变「跳过=全额受击」数值。
    await gotoCombat(page, 2, '基础');
    let snap = await waitCombatReady(page);
    const raw = physicalDamage(snap.combat!.enemies[0]!.atk, snap.combat!.party[0]!);
    const cdp = (await page.context().newCDPSession(page)) as unknown as CdpLike;
    snap = await openAttackQuestion(page);
    await chooseCombatOption(page, true);
    snap = await waitDefenseQuestion(page);
    const q = snap.combat!.question!;
    expect(q.kind).toBe('defense');
    const hpBefore = snap.combat!.party[0]!.hp;
    const totalBefore = snap.combat!.judgments.total;
    await page.keyboard.press('Escape');
    const lockedSnap = await snapshot(page);
    await captureNow(cdp, testInfo, 'v24-q3-feedback-skip');
    expect(lockedSnap.combat!.question?.locked, '防守 Esc 也应立即锁定').toBe(true);
    expect(lockedSnap.combat!.question?.feedback, '防守 Esc 反馈应为 skipped').toBe('skipped');
    // 锁定期间重复 Esc 与点击跳过均无效。
    await page.keyboard.press('Escape');
    const skipButton = lockedSnap.combat!.skipButton;
    if (skipButton) await clickRect(page, skipButton, 0);
    await waitQuestionResolved(page, q.id);
    snap = await waitNextReady(page);
    expect(snap.combat!.question).toBeNull();
    expect(snap.combat!.phase).toBe('party');
    expect(snap.combat!.round).toBe(2);
    expect(snap.combat!.activeActorId).toBe('tang-sanzang');
    expect(snap.combat!.party[0]!.hp, 'Esc 跳过=全额受击').toBe(hpBefore - raw);
    expect(snap.combat!.judgments.total, '跳过不计入判定').toBe(totalBefore);
    expect(snap.combat!.actions.find((a) => a.kind === 'attack')!.enabled).toBe(true);
    expectNoErrors(collector);
  });

  // =========================================================================
  // q4 · 真实长题干 / 长选项
  // =========================================================================

  test('q4a · 真实最长题干（Q1431 第 40 难地狱·70 字）：题干/选项全文与题库逐字一致、无省略号、全部在题卷内', async ({
    page,
  }, testInfo) => {
    test.setTimeout(200_000);
    const collector = collectErrors(page);
    const bank = QUESTION_BY_ID.get(LONG_STEM_ID)!;
    expect(bank, `题库应有 ${LONG_STEM_ID}`).toBeTruthy();
    expect(bank.nan).toBe(40);
    expect(bank.difficulty).toBe('地狱');
    expect(Array.from(bank.stem).length).toBeGreaterThanOrEqual(70);
    const found = await fightUntilQuestion(page, 40, '地狱', LONG_STEM_ID);
    const q = found.question;
    expect(q.id).toBe(LONG_STEM_ID);
    expect(q.kind).toBe('action');
    expect(q.header).toContain('攻击');
    // 题干全文（不截断、不追加省略号）。
    expect(q.stem).toBe(bank.stem);
    expect(Array.from(q.stem).length).toBe(Array.from(bank.stem).length);
    expect(q.stem.endsWith('…')).toBe(false);
    expect(q.stem.endsWith('...')).toBe(false);
    // 选项全文：与题库选项逐字一致（无省略号、无缺字），全部在题卷内且点击区 ≥44px。
    expect(q.options).toHaveLength(Object.keys(bank.options).length);
    for (const option of q.options) {
      const expected = bank.options[option.displayKey];
      expect(expected, `题库应有选项 ${option.displayKey}`).toBeTruthy();
      expect(option.text, `选项 ${option.displayKey} 应为全文`).toBe(expected);
      expect(option.text.endsWith('…')).toBe(false);
      expect(option.text.endsWith('...')).toBe(false);
    }
    assertQuestionGeometry(q, '70 字题干题卷');
    // 显式复核：题干与 4 个选项的渲染包围盒全部贴合（A 选项 4 行不再压底边）。
    expect(q.textFit.overflow, '70 字题干题卷不得有渲染溢出').toBe(false);
    expect(q.textFit.stem.ok, '题干渲染块应落在题干底板内').toBe(true);
    expect(q.textFit.options.every((option) => option.ok), '全部选项渲染块应落在各自卡片内').toBe(true);
    expect(q.panelRect.x - q.panelRect.width / 2).toBeGreaterThanOrEqual(SAFE);
    // 若走滚动列表：面板高度到位且可滚动（本题通常可在 600×550 内完整放下，不强制滚动）。
    if (q.scrollable) {
      expect(q.layout).toBe('list');
      const before = q.options.map((o) => o.rect.y);
      await page.keyboard.press('PageDown');
      await page.waitForTimeout(220);
      const scrolled = (await snapshot(page)).combat!.question!;
      expect(scrolled.panelRect).toEqual(q.panelRect);
      expect(scrolled.options.some((o, i) => o.rect.y < before[i]!)).toBe(true);
    } else {
      expect(['grid', 'list']).toContain(q.layout);
    }
    await page.waitForTimeout(220);
    await saveScreenshot(page, testInfo, 'v24-q4-long-stem');
    expect(found.battles).toBe(1);
    expect(found.attacks).toBeLessThanOrEqual(5);
    expectNoErrors(collector);
  });

  test('q4b · 真实最长选项（Q0349 第 10 难地狱·选项 B 60 字）：选项全文与题库逐字一致、不截断、在题卷内', async ({
    page,
  }, testInfo) => {
    test.setTimeout(200_000);
    const collector = collectErrors(page);
    const bank = QUESTION_BY_ID.get(LONG_OPTION_ID)!;
    expect(bank, `题库应有 ${LONG_OPTION_ID}`).toBeTruthy();
    expect(bank.nan).toBe(10);
    expect(bank.difficulty).toBe('地狱');
    const longest = Math.max(...Object.values(bank.options).map((text) => Array.from(text).length));
    expect(longest).toBeGreaterThanOrEqual(60);
    const found = await fightUntilQuestion(page, 10, '地狱', LONG_OPTION_ID);
    const q = found.question;
    expect(q.id).toBe(LONG_OPTION_ID);
    expect(q.kind).toBe('action');
    expect(q.stem).toBe(bank.stem);
    expect(q.options).toHaveLength(Object.keys(bank.options).length);
    for (const option of q.options) {
      const expected = bank.options[option.displayKey];
      expect(expected).toBeTruthy();
      // 全文一致（尤其最长选项 60 字），绝无省略号/截断。
      expect(option.text, `选项 ${option.displayKey} 应为全文`).toBe(expected);
      expect(option.text.endsWith('…')).toBe(false);
      expect(option.text.endsWith('...')).toBe(false);
    }
    const longOption = q.options.find((o) => Array.from(o.text).length >= 60)!;
    expect(longOption, '应包含 60 字长选项').toBeTruthy();
    // 最长 60 字选项为题库 B 项（不写死字母：按题库全文动态取最长项 key）。
    const longestKey = Object.entries(bank.options).sort((a, b) => Array.from(b[1]).length - Array.from(a[1]).length)[0]![0];
    expect(longestKey).toBe('B');
    expect(longOption.displayKey).toBe(longestKey);
    assertQuestionGeometry(q, '60 字选项题卷');
    // 显式复核（B1 回归）：60 字 B 选项 6 行渲染块完整落在 B 卡片内，且不压到下一行卡片。
    const bFit = q.textFit.options.find((option) => option.key === longOption.displayKey)!;
    expect(bFit, '应有 B 选项渲染实测').toBeTruthy();
    expect(bFit.ok, 'B 选项 6 行应完整贴合卡片').toBe(true);
    expect(bFit.top, 'B 选项顶部应 ≥ cardTop+4').toBeGreaterThanOrEqual(bFit.cardTop + 4 - 0.02);
    expect(bFit.bottom, 'B 选项底部应 ≤ cardBottom−4').toBeLessThanOrEqual(bFit.cardBottom - 4 + 0.02);
    const dFit = q.textFit.options.find((option) => option.key === 'D');
    expect(dFit, '应有 D 选项渲染实测').toBeTruthy();
    if (dFit) expect(bFit.bottom, 'B 选项底部应在 D 行卡片顶边之上').toBeLessThanOrEqual(dFit.cardTop + 0.02);
    expect(q.textFit.overflow, '60 字选项题卷不得有渲染溢出').toBe(false);
    // 长选项卡片应足够高（多行完整换行）：高度 > 单行选项高度；且全部在卷内。
    const otherHeights = q.options.filter((o) => o !== longOption).map((o) => o.rect.height);
    expect(longOption.rect.height).toBeGreaterThan(Math.min(...otherHeights));
    expect(q.panelRect.x - q.panelRect.width / 2).toBeGreaterThanOrEqual(SAFE);
    if (q.scrollable) {
      expect(q.layout).toBe('list');
      const before = q.options.map((o) => o.rect.y);
      await page.keyboard.press('PageDown');
      await page.waitForTimeout(220);
      const scrolled = (await snapshot(page)).combat!.question!;
      expect(scrolled.panelRect).toEqual(q.panelRect);
      expect(scrolled.options.some((o, i) => o.rect.y < before[i]!)).toBe(true);
    } else {
      expect(['grid', 'list']).toContain(q.layout);
    }
    await page.waitForTimeout(220);
    await saveScreenshot(page, testInfo, 'v24-q4-long-option');
    expect(found.battles).toBe(1);
    expect(found.attacks).toBeLessThanOrEqual(3);
    expectNoErrors(collector);
  });

  // =========================================================================
  // q5 · 状态恢复 / 连续行动
  // =========================================================================

  test('q5 · 连续 4 次行动 + 防守：题卷固定、轮转/连击/血量/判定一致，HUD 与按钮无错位；Esc 收卷后状态保持；结算三按钮可点并返回舆图', async ({
    page,
  }, testInfo) => {
    test.setTimeout(200_000);
    const collector = collectErrors(page);
    // 第 16 难需先通 1–15 难才会写档（否则胜利结算判定未解锁而不落盘）；v4 档不预送宝物。
    await seedSave(page, makeSaveV4({ nanCount: 15 }));
    await gotoCombat(page, 16, '基础');
    let snap = await waitCombatReady(page);
    const initialButtons = Object.fromEntries(
      Object.entries(snap.buttons)
        .filter(([key]) => key.startsWith('action-'))
        .map(([key, b]) => [key, { x: b.x, y: b.y, width: b.width, height: b.height }]),
    );
    // V2.4.2：觔斗云 firstStrike → 第 1 回合从悟空开始，随后白龙马、猪八戒、唐僧；第 2 回合从队首唐僧开始。
    const expectedActors = ['sun-wukong', 'bailongma', 'zhu-bajie', 'tang-sanzang'];
    const maxHpBefore = Object.fromEntries(snap.combat!.party.map((u) => [u.id, u.maxHp]));
    const enemyMaxHp = snap.combat!.enemies[0]!.maxHp;
    let panelRect: Rect | null = null;

    for (let i = 0; i < 4; i += 1) {
      snap = await waitCombatReady(page);
      expect(snap.combat!.round, `第 ${i + 1} 次行动应仍在第 1 回合`).toBe(1);
      expect(snap.combat!.activeActorId, `第 ${i + 1} 次行动者`).toBe(expectedActors[i]);
      expect(snap.combat!.judgments).toEqual({ correct: i, total: i });
      expect(snap.combat!.combo).toBe(i);
      // 行动按钮位置/尺寸在连续行动中保持稳定（无错位）。
      for (const [key, rect] of Object.entries(initialButtons)) {
        const btn = snap.buttons[key]!;
        expect({ x: btn.x, y: btn.y, width: btn.width, height: btn.height }, `${key} 位置漂移`).toEqual(rect);
      }
      snap = await openAttackQuestion(page);
      const q = snap.combat!.question!;
      expect(q.kind).toBe('action');
      expect(q.header).toContain(snap.combat!.party.find((u) => u.id === expectedActors[i])!.name);
      if (panelRect === null) panelRect = { ...q.panelRect };
      else expect(q.panelRect, '连续出题题卷应保持同一固定几何').toEqual(panelRect);
      assertQuestionGeometry(q, `第 ${i + 1} 题`);
      await chooseCombatOption(page, true);
      snap = await waitNextReady(page);
      expect(snap.combat!.judgments).toEqual({ correct: i + 1, total: i + 1 });
      expect(snap.combat!.combo).toBe(i + 1);
      // 全对无人掉血；敌方气血按伤害递减。
      for (const unit of snap.combat!.party) {
        expect(unit.hp, `${unit.name} 全对应保持满血`).toBe(unit.maxHp);
        expect(unit.maxHp).toBe(maxHpBefore[unit.id]!);
      }
      expect(snap.combat!.enemies[0]!.hp).toBeLessThanOrEqual(enemyMaxHp);
    }
    // 4 人行动完毕 → 敌方回合并出现防守题卷（同一固定容器）。
    snap = await waitDefenseQuestion(page);
    let q = snap.combat!.question!;
    expect(q.kind).toBe('defense');
    expect(q.panelRect).toEqual(panelRect);
    expect(q.header).toContain('防守');
    expect(q.header).toContain(snap.combat!.enemies[0]!.name);
    const hpBeforeDefense = Object.fromEntries(snap.combat!.party.map((u) => [u.id, u.hp]));
    await chooseCombatOption(page, true);
    snap = await waitNextReady(page);
    expect(snap.combat!.phase).toBe('party');
    expect(snap.combat!.round).toBe(2);
    expect(snap.combat!.activeActorId).toBe('tang-sanzang');
    expect(snap.combat!.judgments).toEqual({ correct: 5, total: 5 });
    expect(snap.combat!.combo).toBe(5);
    // 防守答对：全队均未掉血（连对 5 ≥ 3 完美格挡）。
    for (const unit of snap.combat!.party) {
      expect(unit.hp, `${unit.name} 完美格挡应零伤害`).toBe(hpBeforeDefense[unit.id]!);
    }
    // 行动菜单与 HUD 按钮位置保持初始值（与第 1 回合一致）。
    for (const [key, rect] of Object.entries(initialButtons)) {
      const btn = snap.buttons[key]!;
      expect({ x: btn.x, y: btn.y, width: btn.width, height: btn.height }, `${key} 回合切换后位置漂移`).toEqual(rect);
      // 新档未携带宝物 → 宝物行动按设计保持置灰；V2.4.2 紧箍咒迁入技能后唐僧没有主动神通，
      // action-divine 对无主动神通角色按设计置灰；其余行动恢复可点。
      if (key === 'action-artifact') expect(btn.enabled, '未携带宝物时 action-artifact 保持置灰').toBe(false);
      else if (key === 'action-divine') expect(btn.enabled, '唐僧无主动神通时 action-divine 按设计置灰').toBe(false);
      else expect(btn.enabled, `${key} 新回合应恢复可点`).toBe(true);
    }
    expect(snap.combat!.qi).toBeGreaterThan(0);

    // 第 2 回合：出题 → Esc 收卷 → 状态保持（判定/连击/回合/血量/行动者不变）。
    snap = await openAttackQuestion(page);
    q = snap.combat!.question!;
    expect(q.panelRect).toEqual(panelRect);
    const stateBeforeEsc = {
      judgments: { ...snap.combat!.judgments },
      combo: snap.combat!.combo,
      round: snap.combat!.round,
      hp: Object.fromEntries(snap.combat!.party.map((u) => [u.id, u.hp])),
    };
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question === null, null, { timeout: 6000 });
    await page.waitForTimeout(220);
    snap = await snapshot(page);
    expect(snap.combat!.judgments).toEqual(stateBeforeEsc.judgments);
    expect(snap.combat!.combo).toBe(stateBeforeEsc.combo);
    expect(snap.combat!.round).toBe(stateBeforeEsc.round);
    expect(Object.fromEntries(snap.combat!.party.map((u) => [u.id, u.hp]))).toEqual(stateBeforeEsc.hp);
    expect(snap.combat!.activeActorId).toBe('tang-sanzang');
    expect(snap.combat!.actions.find((a) => a.kind === 'attack')!.enabled).toBe(true);

    // 快速收尾至胜利；结算三按钮可点，主按钮返回舆图并点亮第 16 难。
    await clickButton(page, snap.buttons['fast-toggle']!, 200);
    snap = await snapshot(page);
    expect(snap.combat!.fastCombat).toBe(true);
    snap = await fightToEnd(page, { correct: true, defense: 'correct', maxSteps: 120 });
    expect(snap.combat!.result).toBe('victory');
    for (const key of ['result-primary', 'result-secondary', 'result-next']) {
      const btn = snap.buttons[key];
      expect(btn, `结算应有 ${key}`).toBeTruthy();
      expect(btn!.enabled, `结算按钮 ${key} 应可点`).toBe(true);
    }
    await page.waitForTimeout(260);
    await saveScreenshot(page, testInfo, 'v24-q5-victory-result');
    await clickButton(page, snap.buttons['result-primary']!, 400);
    await waitForScene(page, 'WorldMapScene');
    await page.waitForTimeout(420);
    snap = await snapshot(page);
    expect(snap.map!.nodes[15]).toMatchObject({ id: 16, cleared: true });
    expect(snap.map!.nodes[15]!.bestStars).toBeGreaterThanOrEqual(1);
    expectNoErrors(collector);
  });
});
