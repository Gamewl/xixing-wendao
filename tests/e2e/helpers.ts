import { expect, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { DebugButton, DebugSnapshot, Rect } from '../../src/app/debug';
import type { Difficulty } from '../../src/data/types';

/** 横屏 1280×720 设计分辨率（v0.3.0）。 */
export const DESIGN_WIDTH = 1280;
export const DESIGN_HEIGHT = 720;
export const SAVE_KEY = 'xixing_wendao_save_v1';

export interface RawLevel {
  id: number;
  name: string;
  summary: string;
  characters: string;
  tag: string;
}

interface RawBank {
  levels: RawLevel[];
  questions: unknown[];
}

// 题库由 dev 的 predev（scripts 生成器）发布；helpers 只读关卡名用于断言。
const bankPath = path.resolve(process.cwd(), 'data/questions_expanded.json');
export const BANK = JSON.parse(fs.readFileSync(bankPath, 'utf8')) as RawBank;

export interface ErrorCollector {
  errors: string[];
  infos: string[];
  warns: string[];
}

/** 收集控制台 error、未捕获异常、非中止的网络失败与 HTTP ≥ 400；warn/info 单独记录。 */
export function collectErrors(page: Page): ErrorCollector {
  const collector: ErrorCollector = { errors: [], infos: [], warns: [] };
  page.on('pageerror', (error) => {
    collector.errors.push(`[pageerror] ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      // 游客启动时的会话探测按契约返回 401，Chromium 会把资源 401 记成 console.error；
      // HTTP 响应本身另由下方 response 监听核对，这里不把预期的会话探测算作页面错误。
      if (/Failed to load resource: the server responded with a status of 401/i.test(message.text())) {
        collector.warns.push(`[expected 401 resource] ${message.text()}`);
      } else {
        collector.errors.push(`[console.error] ${message.text()}`);
      }
    }
    else if (message.type() === 'warning') collector.warns.push(message.text());
    else if (message.type() === 'info') collector.infos.push(message.text());
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? '';
    // 页面重载可能中止尚未完成的请求，属于导航行为而非应用错误。
    if (!failure.includes('ERR_ABORTED')) {
      collector.errors.push(`[requestfailed] ${request.url()} ${failure}`);
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      const url = response.url();
      // V2.1：未登录时 GET /api/auth/session 返回 401 是正常游客态。
      if (response.status() === 401 && /\/api\/auth\/session(?:\?|$)/.test(url)) {
        collector.warns.push(`[expected guest session 401] ${url}`);
      } else {
        collector.errors.push(`[http ${response.status()}] ${url}`);
      }
    }
  });
  return collector;
}

export function expectNoErrors(collector: ErrorCollector): void {
  expect(collector.errors, '控制台 / 页面不应有报错').toEqual([]);
}

export async function snapshot(page: Page): Promise<DebugSnapshot> {
  const value = await page.evaluate(() => window.__XIXING__?.getSnapshot());
  expect(value, 'window.__XIXING__.getSnapshot() 应可用').toBeTruthy();
  return value as DebugSnapshot;
}

export async function waitForScene(page: Page, scene: DebugSnapshot['scene']): Promise<void> {
  await page.waitForFunction(
    (name) => window.__XIXING__?.getSnapshot().scene === name,
    scene,
    { timeout: 25_000 },
  );
  await page.waitForTimeout(260);
}

/** 等待战斗快照就绪（combat 非空且匹配难号/难度）。 */
export async function waitForCombat(
  page: Page,
  nan?: number,
  difficulty?: Difficulty,
): Promise<DebugSnapshot> {
  await page.waitForFunction(
    ({ n, d }) => {
      const s = window.__XIXING__?.getSnapshot();
      return (
        s?.scene === 'CombatScene' &&
        Boolean(s.combat) &&
        (n === undefined || s.combat?.nan === n) &&
        (d === undefined || s.combat?.difficulty === d)
      );
    },
    { n: nan, d: difficulty },
    { timeout: 25_000 },
  );
  await page.waitForTimeout(300);
  return snapshot(page);
}

/** 主菜单（新 context 无存档 → 新档）。 */
export async function gotoMenu(page: Page): Promise<DebugSnapshot> {
  await page.goto('/', { waitUntil: 'networkidle' });
  await waitForScene(page, 'MainMenuScene');
  await page.waitForTimeout(400);
  return snapshot(page);
}

/** Boot 直达战斗：?scene=combat&nan=N&diff=难度。 */
export async function gotoCombat(
  page: Page,
  nan = 8,
  difficulty: Difficulty = '基础',
): Promise<DebugSnapshot> {
  await page.goto(`/?scene=combat&nan=${nan}&diff=${encodeURIComponent(difficulty)}`, {
    waitUntil: 'networkidle',
  });
  return waitForCombat(page, nan, difficulty);
}

/** 把 1280×720 设计坐标换算为当前页面坐标（适配 FIT 缩放与居中留白）。 */
export async function designPoint(
  page: Page,
  x: number,
  y: number,
): Promise<{ x: number; y: number }> {
  const box = await page.locator('canvas').boundingBox();
  expect(box, 'canvas 应已渲染').not.toBeNull();
  if (!box) return { x, y };
  return {
    x: box.x + (x / DESIGN_WIDTH) * box.width,
    y: box.y + (y / DESIGN_HEIGHT) * box.height,
  };
}

export async function designClick(page: Page, x: number, y: number): Promise<void> {
  const point = await designPoint(page, x, y);
  await page.mouse.click(point.x, point.y);
}

export async function clickRect(page: Page, rect: Rect, waitMs = 180): Promise<void> {
  await designClick(page, rect.x, rect.y);
  await page.waitForTimeout(waitMs);
}

export async function clickButton(page: Page, button: DebugButton, waitMs = 180): Promise<void> {
  await clickRect(page, button, waitMs);
}

export async function readStoredSave(page: Page): Promise<Record<string, unknown> | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  }, SAVE_KEY);
}

export async function saveScreenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

// ---------------------------------------------------------------------------
// 战斗（CombatScene）操作
// ---------------------------------------------------------------------------

/** 发起一次普攻并作答，等到演出计划开始（或 fast 模式计划更新）；点击落空/题卷入场的动画窗口自动重试。 */
export interface StartedBasicAttack {
  actorId: string;
  before: DebugSnapshot;
  running: DebugSnapshot;
  plan: NonNullable<NonNullable<DebugSnapshot['combat']>['lastPlan']>;
}

export async function startBasicAttack(
  page: Page,
  options: { correct?: boolean; fast?: boolean } = {},
): Promise<StartedBasicAttack> {
  const { correct = true, fast = false } = options;
  await page.waitForFunction(
    () => {
      const c = window.__XIXING__?.getSnapshot().combat;
      if (!c || c.presentationBusy || c.question || c.menu || c.result) return false;
      if (!c.rosterEntrance?.done) return false;
      return Boolean(c.actions.find((a) => a.kind === 'attack')?.enabled);
    },
    null,
    { timeout: 12_000 },
  );
  await page.waitForTimeout(150);
  const before = await snapshot(page);
  const actorId = before.combat!.activeActorId!;
  const prevPlanId = before.combat!.lastPlan?.id ?? null;

  let questionOpen = Boolean(before.combat!.question);
  for (let attempt = 0; attempt < 4 && !questionOpen; attempt += 1) {
    await page.waitForTimeout(attempt === 0 ? 120 : 220);
    const cur = await snapshot(page);
    if (cur.combat!.question) {
      questionOpen = true;
      break;
    }
    const button = cur.buttons['action-attack'];
    expect(button?.enabled, '攻击按钮应可用').toBe(true);
    await clickButton(page, button!, 0);
    try {
      await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 2_500 });
      questionOpen = true;
    } catch {
      // 点击被入场/动画窗口吞掉时重试
    }
  }
  expect(questionOpen, '普攻题卷应打开').toBe(true);

  let running: DebugSnapshot | null = null;
  for (let attempt = 0; attempt < 4 && !running; attempt += 1) {
    await page.waitForTimeout(attempt === 0 ? 160 : 260);
    const cur = await snapshot(page);
    const c = cur.combat!;
    if (c.lastPlan && c.lastPlan.id !== prevPlanId && (fast ? c.lastPlan.mode === 'fast' : c.presentationBusy === true)) {
      running = cur;
      break;
    }
    const question = c.question;
    if (!question) continue;
    const option = question.options.find((entry) => entry.isCorrect === correct);
    expect(option, `应有${correct ? '正确' : '错误'}选项可点`).toBeTruthy();
    await clickRect(page, option!.rect, 0);
    try {
      await page.waitForFunction(
        ({ prev, fastMode }) => {
          const cc = window.__XIXING__?.getSnapshot().combat;
          if (!cc?.lastPlan || cc.lastPlan.id === prev) return false;
          return fastMode ? cc.lastPlan.mode === 'fast' : cc.presentationBusy === true;
        },
        { prev: prevPlanId, fastMode: fast },
        { timeout: 3_500 },
      );
      running = await snapshot(page);
    } catch {
      // 题卷入场动画期间点击未生效时重试
    }
  }
  expect(running, '普攻演出应开始').toBeTruthy();
  return { actorId, before, running: running!, plan: running!.combat!.lastPlan! };
}

/** 点击判定题中「正确/错误」的某个选项（按 isCorrect 查找），并等待题目翻篇。 */
export async function chooseCombatOption(page: Page, correct: boolean): Promise<DebugSnapshot> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const snap = await snapshot(page);
    const question = snap.combat?.question;
    expect(question, '应有战斗判定题').toBeTruthy();
    // 题卷打开时有入场动画窗口；稍等后重新取坐标，点击被吞时重试。
    await page.waitForTimeout(attempt === 0 ? 140 : 280);
    const settled = await snapshot(page);
    const settledQuestion = settled.combat?.question;
    if (!settledQuestion) {
      await waitForPresentationIdle(page);
      return snapshot(page);
    }
    const option = settledQuestion.options.find((entry) => entry.isCorrect === correct);
    expect(option, `应有${correct ? '正确' : '错误'}选项可点`).toBeTruthy();
    await clickRect(page, option!.rect, 0);
    try {
      await waitQuestionResolved(page, settledQuestion.id, 6_000);
      return snapshot(page);
    } catch (error) {
      lastError = error;
      const after = await snapshot(page);
      if (after.combat?.question?.id !== settledQuestion.id) {
        await waitForPresentationIdle(page).catch(() => undefined);
        return snapshot(page);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('选项点击未能生效');
}

/** 防守判定「跳过防守」（全额受击）。题卷/按钮可能仍在入场动画，轮询到可用并重试点击。 */
export async function skipDefense(page: Page): Promise<DebugSnapshot> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.waitForFunction(
      () => {
        const s = window.__XIXING__?.getSnapshot();
        return (
          s?.combat?.presentationBusy === false &&
          s?.combat?.question?.kind === 'defense' &&
          s?.combat?.skipButton?.enabled === true
        );
      },
      null,
      { timeout: 12_000 },
    );
    await page.waitForTimeout(attempt === 0 ? 200 : 320);
    const snap = await snapshot(page);
    const question = snap.combat?.question;
    expect(question?.kind, '当前应是防守判定题').toBe('defense');
    const skip = snap.combat!.skipButton;
    expect(skip?.enabled, '跳过防守按钮应可用').toBe(true);
    await clickButton(page, skip!, 0);
    try {
      await waitQuestionResolved(page, question!.id, 6_000);
      return snapshot(page);
    } catch (error) {
      lastError = error;
      // 点击已生效（题卷已关闭/换题）但等待窗口超时：等演出空闲后返回，避免误以为题卷仍在而重等。
      const after = await snapshot(page);
      if (after.combat?.question?.id !== question!.id) {
        await waitForPresentationIdle(page).catch(() => undefined);
        return snapshot(page);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('跳过防守点击未能生效');
}

/** 等待当前判定题被处理（题目消失 / 换题 / 战斗结束）。 */
async function waitQuestionResolved(page: Page, prevId: string, timeout = 12_000): Promise<void> {
  await page.waitForFunction(
    (id) => {
      const s = window.__XIXING__?.getSnapshot();
      const q = s?.combat?.question;
      // issue #1：一次判定后的动作/受击/结算收束演出播放完成（presentationBusy=false）后才算处理完，
      // 避免后续断言在命中帧之前读到旧 UI 状态。
      if (s?.combat?.presentationBusy) return false;
      return s?.combat?.result !== null || q === null || q?.id !== id;
    },
    prevId,
    { timeout },
  );
  await page.waitForTimeout(160);
}

/** 等待当前打斗演出（含结束收束）播完。 */
export async function waitForPresentationIdle(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return Boolean(c) && c!.presentationBusy === false;
    },
    null,
    { timeout: 12_000 },
  );
}

export interface FightOptions {
  /** 行动判定答对（true）/ 全错（false）。 */
  correct?: boolean;
  /** 防守判定：skip=点跳过（默认）；correct=答对减伤（Boss 关求稳用）。 */
  defense?: 'skip' | 'correct';
  /** 最大循环步数（防止死循环）。 */
  maxSteps?: number;
}

/** 自动打完整场战斗：循环处理判定题与行动菜单，直到 result 非空。 */
export async function fightToEnd(page: Page, options: FightOptions = {}): Promise<DebugSnapshot> {
  const { correct = true, defense = 'skip', maxSteps = 120 } = options;
  for (let step = 1; step <= maxSteps; step += 1) {
    const snap = await snapshot(page);
    const combat = snap.combat;
    expect(combat, '战斗快照应存在').toBeTruthy();
    if (combat!.result) {
      // issue #1：结算面板在胜利/失败/被擒收束演出后出现；等按钮出现再返回，确保存档已写入。
      await page.waitForFunction(
        () => {
          const s = window.__XIXING__?.getSnapshot();
          return Boolean(s?.combat?.result) && Boolean(s?.buttons['result-primary'] || s?.buttons['result-secondary']);
        },
        null,
        { timeout: 12_000 },
      );
      await page.waitForTimeout(120);
      return snapshot(page);
    }
    if (combat!.question) {
      if (combat!.question.kind === 'defense' && defense === 'skip' && combat!.skipButton) {
        await skipDefense(page);
      } else {
        await chooseCombatOption(page, correct);
      }
      continue;
    }
    const attack = combat!.actions.find((action) => action.kind === 'attack');
    if (attack?.enabled) {
      await clickRect(page, attack.rect, 200);
      await page.waitForFunction(
        () => {
          const s = window.__XIXING__?.getSnapshot();
          return s?.combat?.question !== null || s?.combat?.result !== null;
        },
        null,
        { timeout: 8_000 },
      );
      await page.waitForTimeout(160);
      continue;
    }
    // 敌方阶段进行中：稍候再轮询。
    await page.waitForTimeout(200);
  }
  throw new Error(`战斗未在 ${maxSteps} 步内结束`);
}
