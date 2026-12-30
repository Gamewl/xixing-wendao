import { expect, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DebugButton, DebugMapNode, DebugSnapshot, Rect } from '../../src/app/debug';
import type { Difficulty } from '../../src/data/types';

// Playwright 以 ESM 运行测试；src/domain 依赖 JSON 配置，直接 import 会因
// 缺少 JSON import attribute 失败，这里经 createRequire（CJS require 钩子）加载。
const require = createRequire(import.meta.url);
const progressionModule = require('../../src/domain/progression') as typeof import('../../src/domain/progression');
const codexModule = require('../../src/domain/codex') as typeof import('../../src/domain/codex');
const achievementsModule = require('../../src/domain/achievements') as typeof import('../../src/domain/achievements');

/** 域函数（断言用）：存档规范化 / 解锁 / 点亮 / 图鉴与成就派生。 */
export const domain = {
  normalizeSave: progressionModule.normalizeSave,
  isLevelCleared: progressionModule.isLevelCleared,
  getLitCount: progressionModule.getLitCount,
  getUnlockedNan: progressionModule.getUnlockedNan,
  codexCollectedCount: codexModule.codexCollectedCount,
  buildCodexCards: codexModule.buildCodexCards,
  computeAchievementState: achievementsModule.computeAchievementState,
};

export const DESIGN_WIDTH = 720;
export const DESIGN_HEIGHT = 1280;
export const SAVE_KEY = 'xixing_wendao_save_v1';
export const APP_URL = 'http://127.0.0.1:4173';

export interface RawQuestion {
  id: string;
  nan: number;
  difficulty: Difficulty;
  type: string;
  stem: string;
  options: Record<string, string | null>;
  answer: string;
  analysis: string;
  tag: string;
}

export interface RawLevel {
  id: number;
  name: string;
  summary: string;
  characters: string;
  tag: string;
}

interface RawBank {
  levels: RawLevel[];
  questions: RawQuestion[];
}

// 运行时题库由 scripts/build-question-bank.mjs 从 questions_full.json + 关卡资料生成。
const bankPath = path.resolve(process.cwd(), 'data/questions_expanded.json');
export const BANK = JSON.parse(fs.readFileSync(bankPath, 'utf8')) as RawBank;
export const QUESTIONS = new Map(BANK.questions.map((question) => [question.id, question]));

export interface ErrorCollector {
  errors: string[];
  infos: string[];
  warns: string[];
}

/** 收集控制台 error、未捕获异常、非中止的网络失败与 HTTP ≥ 400；warn 单独记录（素材兜底断言用）。 */
export function collectErrors(page: Page): ErrorCollector {
  const collector: ErrorCollector = { errors: [], infos: [], warns: [] };
  page.on('pageerror', (error) => {
    collector.errors.push(`[pageerror] ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') collector.errors.push(`[console.error] ${message.text()}`);
    else if (message.type() === 'warning') collector.warns.push(message.text());
    else if (message.type() === 'info') collector.infos.push(message.text());
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? '';
    // 页面重载可能中止尚未完成的 favicon 请求，这属于导航行为而非应用错误。
    if (!failure.includes('ERR_ABORTED')) {
      collector.errors.push(`[requestfailed] ${request.url()} ${failure}`);
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400) collector.errors.push(`[http ${response.status()}] ${response.url()}`);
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
    { timeout: 20_000 },
  );
  await page.waitForTimeout(280);
}

export async function waitForBattle(
  page: Page,
  difficulty: Difficulty,
  total?: number,
): Promise<DebugSnapshot> {
  await page.waitForFunction(
    ({ d, t }) => {
      const s = window.__XIXING__?.getSnapshot();
      return (
        s?.scene === 'BattleScene' &&
        Boolean(s.quiz) &&
        s.quiz?.difficulty === d &&
        s.quiz?.phase === 'answering' &&
        !s.result &&
        (t === undefined || s.quiz?.totalQuestions === t)
      );
    },
    { d: difficulty, t: total },
    { timeout: 20_000 },
  );
  await page.waitForTimeout(320);
  return snapshot(page);
}

export async function gotoMenu(page: Page): Promise<DebugSnapshot> {
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.waitForFunction(
    () => window.__XIXING__?.getSnapshot().scene === 'MainMenuScene',
    null,
    { timeout: 25_000 },
  );
  await page.waitForTimeout(650);
  return snapshot(page);
}

/** 仅在存档 key 不存在时写入（参考 addInitScript 注入方式）。 */
export async function seedSave(page: Page, save: unknown): Promise<void> {
  await page.addInitScript(
    ({ key, value }) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, JSON.stringify(value));
    },
    { key: SAVE_KEY, value: save },
  );
}

export async function designClick(page: Page, x: number, y: number): Promise<void> {
  const point = await designPoint(page, x, y);
  await page.mouse.click(point.x, point.y);
}

/** 把 720×1280 设计坐标换算为当前页面坐标（适配 FIT 缩放与居中留白）。 */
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

export async function clickRect(page: Page, rect: Rect, waitMs = 180): Promise<void> {
  await designClick(page, rect.x, rect.y);
  await page.waitForTimeout(waitMs);
}

export async function clickButton(page: Page, button: DebugButton, waitMs = 180): Promise<void> {
  await clickRect(page, button, waitMs);
}

/**
 * 点击已解锁节点：可能先出现劫难简报（本会话首次）。
 * autoBrief（默认 true）时自动点「开始选关」进入难度弹层；false 时停在简报页供断言。
 */
export async function openMapNode(
  page: Page,
  nan: number,
  options: { autoBrief?: boolean } = {},
): Promise<DebugSnapshot> {
  const before = await snapshot(page);
  expect(before.scene).toBe('WorldMapScene');
  const node = before.map?.nodes.find((entry) => entry.id === nan);
  expect(node, `节点 ${nan} 应存在`).toBeTruthy();
  await clickRect(page, node as DebugMapNode, 320);
  await page.waitForFunction(
    (target) => {
      const s = window.__XIXING__?.getSnapshot();
      return (
        (s?.map?.brief != null && s.map.brief.nan === target) || s?.map?.modal?.nan === target
      );
    },
    nan,
    { timeout: 6_000 },
  );
  await page.waitForTimeout(260);
  const snap = await snapshot(page);
  if (options.autoBrief !== false && snap.map?.brief) {
    return closeBriefAndStart(page);
  }
  return snap;
}

/** 点简报「开始选关 / 返回难度选择」并等待难度弹层（或返回原弹层）。 */
export async function closeBriefAndStart(page: Page): Promise<DebugSnapshot> {
  const snap = await snapshot(page);
  const start = snap.buttons['brief-start'];
  expect(start, '简报主按钮应存在').toBeTruthy();
  const nan = snap.map?.brief?.nan;
  expect(nan, '简报应有难号').toBeTruthy();
  await clickButton(page, start!, 150);
  await page.waitForFunction(
    (target) => window.__XIXING__?.getSnapshot().map?.modal?.nan === target,
    nan,
    { timeout: 6_000 },
  );
  await page.waitForTimeout(240);
  return snapshot(page);
}

export async function startLevel(
  page: Page,
  nan: number,
  difficulty: Difficulty,
  options: { select?: boolean } = {},
): Promise<DebugSnapshot> {
  let snap = await openMapNode(page, nan);
  const modal = snap.map?.modal;
  expect(modal, '难度弹层应已打开').toBeTruthy();
  if (options.select !== false) {
    const choice = modal!.options.find((entry) => entry.difficulty === difficulty);
    expect(choice, `难度选项 ${difficulty} 应存在`).toBeTruthy();
    await clickRect(page, choice!.rect, 240);
    snap = await snapshot(page);
    expect(snap.map?.modal?.selectedDifficulty).toBe(difficulty);
  }
  const start = snap.map?.modal?.startButton;
  expect(start, '开始答题按钮应存在').toBeTruthy();
  await clickButton(page, start!, 150);
  return waitForBattle(page, difficulty);
}

export function correctText(questionId: string): string {
  const raw = QUESTIONS.get(questionId);
  expect(raw, `题目 ${questionId} 应存在于 JSON`).toBeTruthy();
  const text = raw!.options[raw!.answer];
  expect(typeof text === 'string' && text.trim().length > 0, '正确答案文本应非空').toBe(true);
  return (text as string).trim();
}

export async function chooseCorrect(page: Page, snap: DebugSnapshot): Promise<DebugSnapshot> {
  const quiz = snap.quiz;
  expect(quiz, '应有答题状态').toBeTruthy();
  const text = correctText(quiz!.questionId);
  const option = quiz!.options.find((entry) => entry.text.trim() === text);
  expect(option, `题目 ${quiz!.questionId} 的正确答案「${text}」应显示为选项`).toBeTruthy();
  await clickRect(page, option!.rect, 160);
  await page.waitForFunction(
    () => window.__XIXING__?.getSnapshot().quiz?.phase === 'feedback',
    null,
    { timeout: 5_000 },
  );
  await page.waitForTimeout(160);
  return snapshot(page);
}

/** 挑一个未被排除（excluded/autoExcluded）且仍在 idle 状态的错误选项。 */
export async function chooseWrong(page: Page, snap: DebugSnapshot): Promise<DebugSnapshot> {
  const quiz = snap.quiz;
  expect(quiz, '应有答题状态').toBeTruthy();
  const raw = QUESTIONS.get(quiz!.questionId)!;
  const option = quiz!.options.find(
    (entry) =>
      entry.sourceKey !== raw.answer &&
      entry.state === 'idle' &&
      !entry.excluded &&
      !entry.autoExcluded,
  );
  expect(option, '应有未排除的错误选项可点').toBeTruthy();
  await clickRect(page, option!.rect, 160);
  await page.waitForFunction(
    () => window.__XIXING__?.getSnapshot().quiz?.phase === 'feedback',
    null,
    { timeout: 5_000 },
  );
  await page.waitForTimeout(160);
  return snapshot(page);
}

/** 点击提示按钮（必须可用）：消耗 1 次并停留在作答态，返回新快照。 */
export async function useHint(page: Page, snap: DebugSnapshot): Promise<DebugSnapshot> {
  const quiz = snap.quiz;
  expect(quiz, '应有答题状态').toBeTruthy();
  expect(quiz!.hintButton?.enabled, '提示按钮应可用').toBe(true);
  const remaining = quiz!.hintsRemaining;
  await clickButton(page, quiz!.hintButton!, 200);
  await page.waitForFunction(
    (prev) => window.__XIXING__?.getSnapshot().quiz?.hintsRemaining === prev - 1,
    remaining,
    { timeout: 5_000 },
  );
  await page.waitForTimeout(180);
  return snapshot(page);
}

export async function advanceFeedback(page: Page, snap: DebugSnapshot): Promise<DebugSnapshot> {
  const button = snap.quiz?.nextButton;
  expect(button, '反馈面板应有「下一题 / 查看结算」按钮').toBeTruthy();
  const label = button!.label;
  await clickButton(page, button!, 120);
  if (label === '下一题') {
    const nextIndex = (snap.quiz?.questionIndex ?? 0) + 1;
    await page.waitForFunction(
      (index) => {
        const s = window.__XIXING__?.getSnapshot();
        return s?.quiz?.phase === 'answering' && s.quiz.questionIndex === index;
      },
      nextIndex,
      { timeout: 6_000 },
    );
    await page.waitForTimeout(160);
    return snapshot(page);
  }
  await page.waitForFunction(() => Boolean(window.__XIXING__?.getSnapshot().result), null, {
    timeout: 8_000,
  });
  await page.waitForTimeout(420);
  return snapshot(page);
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
// 视口 / 设计坐标检查（键盘与移动视口套件）
// ---------------------------------------------------------------------------

/** 按钮矩形（中心 + 宽高）必须完整落在 720×1280 设计坐标内。 */
export function expectRectInDesign(
  rect: { x: number; y: number; width: number; height: number },
  label: string,
): void {
  expect(rect.x - rect.width / 2, `${label} 左边界 ≥ 0`).toBeGreaterThanOrEqual(0);
  expect(rect.x + rect.width / 2, `${label} 右边界 ≤ 720`).toBeLessThanOrEqual(DESIGN_WIDTH);
  expect(rect.y - rect.height / 2, `${label} 上边界 ≥ 0`).toBeGreaterThanOrEqual(0);
  expect(rect.y + rect.height / 2, `${label} 下边界 ≤ 1280`).toBeLessThanOrEqual(DESIGN_HEIGHT);
}

/** 两个按钮矩形不得相互遮挡。 */
export function expectNoRectOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  label: string,
): void {
  const overlap =
    Math.abs(a.x - b.x) * 2 < a.width + b.width && Math.abs(a.y - b.y) * 2 < a.height + b.height;
  expect(overlap, `${label} 不应相互遮挡`).toBe(false);
}

/** 游戏画布整体应落在视口内（FIT 缩放 + 居中留白）。 */
export async function expectCanvasFits(
  page: Page,
  viewport: { width: number; height: number },
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator('canvas').boundingBox();
  expect(box, 'canvas 应已渲染').not.toBeNull();
  const result = box!;
  expect(result.x, 'canvas 左边界 ≥ 0').toBeGreaterThanOrEqual(-0.5);
  expect(result.y, 'canvas 上边界 ≥ 0').toBeGreaterThanOrEqual(-0.5);
  expect(result.x + result.width, 'canvas 右边界 ≤ 视口宽').toBeLessThanOrEqual(
    viewport.width + 0.5,
  );
  expect(result.y + result.height, 'canvas 下边界 ≤ 视口高').toBeLessThanOrEqual(
    viewport.height + 0.5,
  );
  return result;
}
