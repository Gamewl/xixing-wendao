import { expect, test, type Browser, type Page } from '@playwright/test';
import type { DebugSnapshot } from '../../src/app/debug';
import {
  clickButton,
  collectErrors,
  expectNoErrors,
  snapshot,
  waitForScene,
} from './helpers';
import {
  E2E_PASSWORD,
  apiOnPage,
  makeStreakSave,
  uniqueUsername,
} from './accountApi';

const W = 1280;
const H = 720;
const SAFE = 24;

async function bootMenu(page: Page): Promise<DebugSnapshot> {
  await page.goto('/', { waitUntil: 'networkidle' });
  await waitForScene(page, 'MainMenuScene');
  await page.waitForTimeout(350);
  return snapshot(page);
}

async function openAccount(page: Page): Promise<void> {
  const snap = await snapshot(page);
  await clickButton(page, snap.buttons.account!, 400);
  await expect(page.locator('#account-dialog')).toBeVisible();
}

async function loginViaDialog(page: Page, username: string, password: string): Promise<void> {
  await openAccount(page);
  await page.locator('[data-testid="account-login-username"]').fill(username);
  await page.locator('[data-testid="account-login-password"]').fill(password);
  await page.locator('[data-testid="account-login-submit"]').click();
  await page.waitForFunction(
    () => {
      const dialog = document.querySelector<HTMLDialogElement>('#account-dialog');
      const prompt = document.querySelector('[data-testid="account-import-prompt"]');
      return !dialog || !dialog.open || Boolean(prompt);
    },
    null,
    { timeout: 20_000 },
  );
  await expect(page.locator('#account-dialog')).toBeHidden({ timeout: 20_000 });
  await expect
    .poll(async () => (await snapshot(page)).account?.phase, { timeout: 15_000 })
    .toBe('authenticated');
  await page.waitForTimeout(700);
  await waitForScene(page, 'MainMenuScene');
}

async function openRanking(page: Page): Promise<void> {
  const snap = await snapshot(page);
  await clickButton(page, snap.buttons.ranking!, 600);
  await waitForScene(page, 'RankingScene');
  await waitForRanking(page, (r) => r.status === 'ready' || r.status === 'error');
}

async function waitForRanking(
  page: Page,
  predicate: (ranking: NonNullable<DebugSnapshot['ranking']>) => boolean,
): Promise<void> {
  await expect
    .poll(async () => {
      const ranking = (await snapshot(page)).ranking;
      return ranking ? predicate(ranking) : false;
    }, { timeout: 15_000 })
    .toBe(true);
}

async function seedAccount(
  browser: Browser,
  origin: string,
  username: string,
  nickname: string,
  save: ReturnType<typeof makeStreakSave>,
): Promise<void> {
  const context = await browser.newContext({ baseURL: origin });
  try {
    const register = await context.request.post('/api/auth/register', {
      headers: { 'X-Requested-With': 'xixing-wendao' },
      data: { username, nickname, password: E2E_PASSWORD },
    });
    expect(register.status(), `注册种子账号失败：${await register.text()}`).toBe(201);
    const put = await context.request.put('/api/save', {
      headers: { 'X-Requested-With': 'xixing-wendao' },
      data: { save },
    });
    expect(put.status(), `写种子存档失败：${await put.text()}`).toBe(200);
  } finally {
    await context.close();
  }
}

function assertAllButtonsInFrame(snap: DebugSnapshot, label: string): void {
  for (const [name, button] of Object.entries(snap.buttons)) {
    if (!button || typeof button.x !== 'number') continue;
    expect(button.x - button.width / 2, `${label} · ${name} 左越界`).toBeGreaterThanOrEqual(SAFE);
    expect(button.x + button.width / 2, `${label} · ${name} 右越界`).toBeLessThanOrEqual(W - SAFE);
    expect(button.y - button.height / 2, `${label} · ${name} 上越界`).toBeGreaterThanOrEqual(SAFE);
    expect(button.y + button.height / 2, `${label} · ${name} 下越界`).toBeLessThanOrEqual(H - SAFE);
  }
}

async function pickLevel(page: Page, nan: number): Promise<void> {
  let snap = await snapshot(page);
  await clickButton(page, snap.buttons['rank-level-picker']!, 300);
  await waitForRanking(page, (r) => r.pickerOpen);
  snap = await snapshot(page);
  await clickButton(page, snap.buttons[`rank-picker-${nan}`]!, 300);
  await waitForRanking(page, (r) => r.nan === nan && !r.pickerOpen && r.status === 'ready');
}

test.describe('V2.1 西行榜（总榜 + 单关榜）', () => {
  test('r1 · 真实数据：总榜排序、单关榜星数排序、选关盘与游客看榜', async ({ page, browser }) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    await bootMenu(page);
    const origin = new URL(page.url()).origin;
    const suffix = uniqueUsername('r1').slice(-5);
    const nameA = `榜甲_${suffix}`;
    const nameB = `榜乙_${suffix}`;
    const userA = `r1a_${suffix}`;
    const userB = `r1b_${suffix}`;
    // 甲：81 难三档 5★；乙：前 70 难三档通关（地狱 4★），两者都必然位于真实总榜前二。
    await seedAccount(browser, origin, userA, nameA, makeStreakSave(81, 5));
    await seedAccount(browser, origin, userB, nameB, makeStreakSave(70, 4));

    await openRanking(page);
    let snap = await snapshot(page);
    expect(snap.ranking?.status).toBe('ready');
    expect(snap.ranking?.tab).toBe('overall');
    expect(snap.ranking?.rows[0]?.nickname).toBe(nameA);
    expect(snap.ranking?.rows[1]?.nickname).toBe(nameB);
    expect(snap.ranking?.rows[0]?.rank).toBe(1);
    expect(snap.ranking?.rows[1]?.rank).toBe(2);
    expect(snap.ranking?.rows[0]?.isSelf).toBe(false);
    expect(snap.ranking?.me).toBeNull();
    expect(snap.ranking?.rows[0]?.honor).toBeGreaterThan(snap.ranking?.rows[1]?.honor ?? 0);
    expect(snap.ranking?.rows[0]?.totalStars).toBe(81 * 3 * 5);
    expect(snap.ranking?.rows[0]?.clearedCombos).toBe(81 * 3);
    assertAllButtonsInFrame(snap, '排行(总榜)');

    // 单关榜：选择 第 70 难 · 地狱（9×9 选关盘）；甲 5★、乙 4★，名次确定。
    await clickButton(page, snap.buttons['rank-tab-level']!, 300);
    await waitForRanking(page, (r) => r.tab === 'level' && r.status === 'ready');
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['rank-difficulty-地狱']!, 300);
    await waitForRanking(page, (r) => r.tab === 'level' && r.difficulty === '地狱' && r.status === 'ready');
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['rank-level-picker']!, 300);
    await waitForRanking(page, (r) => r.pickerOpen);
    snap = await snapshot(page);
    expect(snap.ranking?.pickerOpen).toBe(true);
    expect(snap.buttons['rank-picker-70']).toBeTruthy();
    assertAllButtonsInFrame(snap, '排行(选关盘)');
    await clickButton(page, snap.buttons['rank-picker-70']!, 300);
    await waitForRanking(page, (r) => r.tab === 'level' && r.nan === 70 && !r.pickerOpen && r.status === 'ready');
    snap = await snapshot(page);
    expect(snap.ranking?.nan).toBe(70);
    expect(snap.ranking?.total).toBe(2);
    expect(snap.ranking?.rows.map((row) => row.nickname)).toEqual([nameA, nameB]);
    expect(snap.ranking?.rows.map((row) => row.stars)).toEqual([5, 4]);
    expect(snap.ranking?.rows[0]?.achievedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(snap.ranking?.me).toBeNull();
    expect(snap.buttons['rank-prev-page']?.enabled).toBe(false);
    expect(snap.buttons['rank-next-page']?.enabled).toBe(false);
    assertAllButtonsInFrame(snap, '排行(单关榜)');

    // 关卡前后切换（70 → 71），保留当前难度
    await clickButton(page, snap.buttons['rank-next-level']!, 300);
    await waitForRanking(page, (r) => r.nan === 71 && r.status === 'ready');
    snap = await snapshot(page);
    expect(snap.ranking?.nan).toBe(71);
    expect(snap.ranking?.difficulty).toBe('地狱');
    expect(snap.ranking?.rows[0]?.nickname).toBe(nameA);
    expectNoErrors(collector);
  });

  test('r2 · 登录者自己的名次、isSelf 高亮、关闭上榜后从总榜与单关榜消失，再开启恢复', async ({ page, browser }) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    await bootMenu(page);
    const origin = new URL(page.url()).origin;
    const suffix = uniqueUsername('r2').slice(-5);
    const username = `r2_${suffix}`;
    const nickname = `自测_${suffix}`;
    await seedAccount(browser, origin, username, nickname, makeStreakSave(3, 5));
    await loginViaDialog(page, username, E2E_PASSWORD);
    let snap = await snapshot(page);
    expect(snap.account?.rankingVisible).toBe(true);

    await openRanking(page);
    snap = await snapshot(page);
    expect(snap.ranking?.status).toBe('ready');
    expect(snap.ranking?.me?.nickname).toBe(nickname);
    expect(snap.ranking?.me?.rank).toBeGreaterThan(0);
    const selfRow = snap.ranking?.rows.find((row) => row.isSelf);
    expect(selfRow?.nickname).toBe(nickname);
    assertAllButtonsInFrame(snap, '排行(本人登录)');

    // 单关榜（第 1 难基础）：同样能定位到本人行
    await clickButton(page, snap.buttons['rank-tab-level']!, 300);
    await waitForRanking(page, (r) => r.tab === 'level' && r.status === 'ready');
    snap = await snapshot(page);
    // 已登录时默认定位到自己的推荐前沿（前 3 难全通 → 第 4 难，尚无成绩）
    expect(snap.ranking?.nan).toBe(4);
    await pickLevel(page, 1);
    snap = await snapshot(page);
    expect(snap.ranking?.me?.nickname).toBe(nickname);
    expect(snap.ranking?.rows.find((row) => row.isSelf)?.nickname).toBe(nickname);

    // 关闭上榜（直接调用 PATCH 后重新载入，让客户端账号状态与服务器一致）
    const off = await apiOnPage(page, 'PATCH', '/api/me', { rankingVisible: false });
    expect(off.status).toBe(200);
    await page.reload({ waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    await expect
      .poll(async () => (await snapshot(page)).account?.rankingVisible, { timeout: 15_000 })
      .toBe(false);
    await openRanking(page);
    snap = await snapshot(page);
    expect(snap.ranking?.status).toBe('ready');
    expect(snap.ranking?.me).toBeNull();
    expect(snap.ranking?.rows.some((row) => row.nickname === nickname)).toBe(false);

    await clickButton(page, snap.buttons['rank-tab-level']!, 300);
    await waitForRanking(page, (r) => r.tab === 'level' && r.status === 'ready');
    await pickLevel(page, 1);
    snap = await snapshot(page);
    expect(snap.ranking?.me).toBeNull();
    expect(snap.ranking?.rows.some((row) => row.nickname === nickname)).toBe(false);

    // 重新开启后恢复（同样重新载入以同步账号状态）
    const on = await apiOnPage(page, 'PATCH', '/api/me', { rankingVisible: true });
    expect(on.status).toBe(200);
    await page.reload({ waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    await expect
      .poll(async () => (await snapshot(page)).account?.rankingVisible, { timeout: 15_000 })
      .toBe(true);
    await openRanking(page);
    snap = await snapshot(page);
    expect(snap.ranking?.me?.nickname).toBe(nickname);
    expect(snap.ranking?.rows.some((row) => row.isSelf)).toBe(true);
    expectNoErrors(collector);
  });

  test('r3 · 榜单状态：分页、并列名次、空榜、服务失败与重试（拦截响应）', async ({ page }) => {
    test.setTimeout(120_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    let mode: 'ok' | 'empty' | 'error' = 'ok';
    const fetches: string[] = [];
    const overallRows = Array.from({ length: 21 }, (_, index) => {
      const rankOrder = [1, 2, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
      const rank = rankOrder[index] ?? index + 1;
      return {
        rank,
        nickname: `榜上${String(index + 1).padStart(2, '0')}`,
        title: index % 2 === 0 ? '齐天大圣' : '取经人',
        honor: 300 - index,
        totalStars: 1215 - index * 3,
        clearedCombos: 243 - index,
        litLevels: 81,
        playerLevel: 50,
        isSelf: false,
      };
    });
    const levelRows = [
      { rank: 1, nickname: '卷首行者', stars: 5, achievedAt: '2026-12-30T10:00:00.000Z', isSelf: false },
      { rank: 2, nickname: '卷次行者', stars: 4, achievedAt: '2026-12-30T11:00:00.000Z', isSelf: false },
    ];
    await page.route('**/api/rankings/**', async (route) => {
      const url = new URL(route.request().url());
      fetches.push(url.pathname + url.search);
      if (mode === 'error') {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: '榜单服务暂不可用' } }),
        });
        return;
      }
      const pageNo = Number(url.searchParams.get('page') ?? '1');
      const pageSize = 10;
      if (url.pathname.endsWith('/overall')) {
        const rows = mode === 'empty' ? [] : overallRows.slice((pageNo - 1) * pageSize, pageNo * pageSize);
        const total = mode === 'empty' ? 0 : overallRows.length;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            scope: 'overall',
            page: pageNo,
            pageSize,
            total,
            totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
            rows,
            me: null,
            generatedAt: '2026-12-31T15:00:00.000Z',
          }),
        });
        return;
      }
      const rows = mode === 'empty' ? [] : levelRows;
      const total = mode === 'empty' ? 0 : levelRows.length;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          scope: 'level',
          nan: Number(url.searchParams.get('nan') ?? '1'),
          difficulty: url.searchParams.get('difficulty') ?? '基础',
          page: pageNo,
          pageSize,
          total,
          totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
          rows,
          me: null,
          generatedAt: '2026-12-31T15:00:00.000Z',
        }),
      });
    });

    await bootMenu(page);
    await openRanking(page);
    let snap = await snapshot(page);
    expect(snap.ranking?.status).toBe('ready');
    expect(snap.ranking?.total).toBe(21);
    expect(snap.ranking?.totalPages).toBe(3);
    expect(snap.ranking?.page).toBe(1);
    expect(snap.ranking?.rows).toHaveLength(10);
    // 并列名次按后端给定，前端原样展示（1,2,2,4,...）
    expect(snap.ranking?.rows.slice(0, 4).map((row) => row.rank)).toEqual([1, 2, 2, 4]);
    expect(snap.buttons['rank-prev-page']?.enabled).toBe(false);
    expect(snap.buttons['rank-next-page']?.enabled).toBe(true);
    assertAllButtonsInFrame(snap, '排行(总榜)');

    await clickButton(page, snap.buttons['rank-next-page']!, 300);
    await waitForRanking(page, (r) => r.page === 2 && r.status === 'ready');
    snap = await snapshot(page);
    expect(snap.ranking?.rows[0]?.nickname).toBe('榜上11');
    expect(snap.ranking?.rows).toHaveLength(10);
    expect(snap.buttons['rank-prev-page']?.enabled).toBe(true);
    expect(snap.buttons['rank-next-page']?.enabled).toBe(true);
    expect(fetches.some((entry) => entry.includes('/api/rankings/overall') && entry.includes('page=2'))).toBe(true);

    await clickButton(page, snap.buttons['rank-next-page']!, 300);
    await waitForRanking(page, (r) => r.page === 3 && r.status === 'ready');
    snap = await snapshot(page);
    expect(snap.ranking?.rows).toHaveLength(1);
    expect(snap.ranking?.rows[0]?.nickname).toBe('榜上21');
    expect(snap.buttons['rank-next-page']?.enabled).toBe(false);
    assertAllButtonsInFrame(snap, '排行(第3页)');

    // 服务失败：显示错误状态与重试按钮，不崩溃
    mode = 'error';
    await clickButton(page, snap.buttons['rank-refresh']!, 500);
    await waitForRanking(page, (r) => r.status === 'error');
    snap = await snapshot(page);
    expect(snap.ranking?.error).toBeTruthy();
    expect(snap.buttons['rank-retry']).toBeTruthy();
    expect(snap.ranking?.rows).toEqual([]);
    assertAllButtonsInFrame(snap, '排行(错误)');

    // 重试成功（仍显示出错前所在的第 3 页）
    mode = 'ok';
    await clickButton(page, snap.buttons['rank-retry']!, 500);
    await waitForRanking(page, (r) => r.status === 'ready');
    snap = await snapshot(page);
    expect(snap.ranking?.page).toBe(3);
    expect(snap.ranking?.rows[0]?.nickname).toBe('榜上21');
    expect(snap.buttons['rank-retry']).toBeFalsy();

    // 空榜（总榜）
    mode = 'empty';
    await clickButton(page, snap.buttons['rank-refresh']!, 500);
    await waitForRanking(page, (r) => r.status === 'ready' && r.total === 0);
    snap = await snapshot(page);
    expect(snap.ranking?.rows).toEqual([]);
    expect(snap.ranking?.me).toBeNull();
    expect(snap.buttons['rank-prev-page']?.enabled).toBe(false);
    expect(snap.buttons['rank-next-page']?.enabled).toBe(false);
    assertAllButtonsInFrame(snap, '排行(空榜)');

    // 空榜（单关榜）
    await clickButton(page, snap.buttons['rank-tab-level']!, 300);
    await waitForRanking(page, (r) => r.tab === 'level' && r.status === 'ready' && r.total === 0);
    snap = await snapshot(page);
    expect(snap.ranking?.rows).toEqual([]);
    assertAllButtonsInFrame(snap, '排行(单关空榜)');
    expect(pageErrors, '排行页失败/空态不应有页面级异常').toEqual([]);
  });
});
