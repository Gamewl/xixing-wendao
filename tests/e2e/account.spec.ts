import { expect, test, type Page } from '@playwright/test';
import {
  SAVE_KEY,
  clickButton,
  collectErrors,
  expectNoErrors,
  fightToEnd,
  gotoCombat,
  readStoredSave,
  snapshot,
  waitForScene,
} from './helpers';
import {
  E2E_PASSWORD,
  getSessionOnPage,
  makeStreakSave,
  registerOnPage,
  uniqueUsername,
} from './accountApi';

async function bootMenu(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'networkidle' });
  await waitForScene(page, 'MainMenuScene');
  await page.waitForTimeout(350);
}

async function openAccount(page: Page): Promise<void> {
  const snap = await snapshot(page);
  expect(snap.buttons.account, '主菜单应有账号入口').toBeTruthy();
  await clickButton(page, snap.buttons.account!, 400);
  await expect(page.locator('#account-dialog')).toBeVisible();
}

async function closeAccount(page: Page): Promise<void> {
  if (await page.locator('#account-dialog').isVisible().catch(() => false)) {
    await page.locator('[data-testid="account-close"]').click();
  }
  await expect(page.locator('#account-dialog')).toBeHidden();
}

async function loginInDialog(page: Page, username: string, password: string): Promise<void> {
  await page.locator('[data-testid="account-login-username"]').fill(username);
  await page.locator('[data-testid="account-login-password"]').fill(password);
  await page.locator('[data-testid="account-login-submit"]').click();
  // 有游客进度时先弹“并入游客进度”确认；无游客进度时弹层直接关闭。
  await page.waitForFunction(
    () => {
      const dialog = document.querySelector<HTMLDialogElement>('#account-dialog');
      const prompt = document.querySelector('[data-testid="account-import-prompt"]');
      return !dialog || !dialog.open || Boolean(prompt);
    },
    null,
    { timeout: 20_000 },
  );
}

async function preloadGuest(page: Page, throughNan = 2): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.evaluate(
    ({ key, save }) => window.localStorage.setItem(key, JSON.stringify(save)),
    { key: SAVE_KEY, save: makeStreakSave(throughNan, 5) },
  );
  await page.reload({ waitUntil: 'networkidle' });
  await waitForScene(page, 'MainMenuScene');
  await page.waitForTimeout(350);
}

test.describe('V2.1 用户系统（游客可选 · 服务器存档 · 弹层）', () => {
  test('u1 · 游客注册 → 选择并入游客进度 → 游客档保留 → 退出再登录恢复', async ({ page }) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    await preloadGuest(page, 2);
    let snap = await snapshot(page);
    expect(snap.menu?.litCount).toBe(2);
    expect(snap.account?.phase).toBe('guest');

    const username = uniqueUsername('u1');
    const nickname = `并入行者${username.slice(-3)}`;
    await openAccount(page);
    await page.locator('[data-testid="account-tab-register"]').click();
    await page.locator('[data-testid="account-register-username"]').fill(username);
    await page.locator('[data-testid="account-register-nickname"]').fill(nickname);
    await page.locator('[data-testid="account-register-password"]').fill(E2E_PASSWORD);
    await page.locator('[data-testid="account-register-confirm"]').fill(E2E_PASSWORD);
    await page.locator('[data-testid="account-register-submit"]').click();

    const prompt = page.locator('[data-testid="account-import-prompt"]');
    await expect(prompt).toBeVisible({ timeout: 20_000 });
    await page.locator('[data-testid="account-import-accept"]').click();
    await expect(prompt).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('[data-testid="account-profile"]')).toBeVisible();
    await expect
      .poll(async () => (await snapshot(page)).account?.sync, { timeout: 20_000 })
      .toBe('synced');

    snap = await snapshot(page);
    expect(snap.account?.phase).toBe('authenticated');
    expect(snap.account?.nickname).toBe(nickname);
    expect(snap.save?.cleared?.['2']).toContain('基础');
    const session = await getSessionOnPage(page);
    expect(session.status).toBe(200);
    expect(session.data?.save.cleared['2']).toContain('基础');
    expect(session.data?.save.cleared['1']).toEqual(expect.arrayContaining(['基础', '困难', '地狱']));

    // 关闭弹层 → 主菜单用账号存档重绘（进度已并入）
    await closeAccount(page);
    await page.waitForTimeout(700);
    await waitForScene(page, 'MainMenuScene');
    await expect
      .poll(async () => (await snapshot(page)).menu?.litCount, { timeout: 15_000 })
      .toBe(2);
    snap = await snapshot(page);
    expect(snap.account?.phase).toBe('authenticated');
    expect(snap.buttons.continue?.label).toBe('继续西行 · 第 03 难');

    // 游客档未被删除，内容保持原样（V2.4：游客档为 v4，新档不预送宝物）
    const guest = await readStoredSave(page);
    expect(guest?.schemaVersion).toBe(4);
    expect(guest?.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect((guest?.cleared as Record<string, string[]>)['2']).toContain('基础');
    await expect
      .poll(async () => page.evaluate(() => Object.keys(window.localStorage).some((k) => k.startsWith('xixing_wendao_save_v1:user:'))))
      .toBe(true);

    // 退出 → 回到游客档（仍有 2 难进度）
    await openAccount(page);
    await page.locator('[data-testid="account-logout"]').click();
    await expect(page.locator('#account-dialog')).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (await snapshot(page)).account?.phase, { timeout: 15_000 })
      .toBe('guest');
    await page.waitForTimeout(700);
    await waitForScene(page, 'MainMenuScene');
    await expect
      .poll(async () => (await snapshot(page)).menu?.litCount, { timeout: 15_000 })
      .toBe(2);

    // 再登录：本机游客档仍有进度 → 出现并入询问；拒绝后关闭并记住拒绝
    await openAccount(page);
    await loginInDialog(page, username, E2E_PASSWORD);
    await expect(page.locator('[data-testid="account-import-prompt"]')).toBeVisible({ timeout: 20_000 });
    await page.locator('[data-testid="account-import-decline"]').click();
    await expect(page.locator('#account-dialog')).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (await snapshot(page)).account?.phase, { timeout: 15_000 })
      .toBe('authenticated');
    await page.waitForTimeout(700);
    await waitForScene(page, 'MainMenuScene');
    snap = await snapshot(page);
    expect(snap.account?.nickname).toBe(nickname);
    expect(snap.save?.cleared?.['2']).toContain('基础');
    expectNoErrors(collector);
  });

  test('u2 · 跨设备云存档：设备 A 实战胜利并同步，设备 B 登录恢复同一进度', async ({ page, browser }) => {
    test.setTimeout(240_000);
    const collector = collectErrors(page);
    await bootMenu(page);
    const username = uniqueUsername('u2');
    const nickname = `云行${username.slice(-3)}`;
    await registerOnPage(page, { username, nickname });
    await page.reload({ waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    await expect
      .poll(async () => (await snapshot(page)).account?.phase, { timeout: 15_000 })
      .toBe('authenticated');

    // 实战（第 1 难基础，快速战斗）胜利：客户端本地保存后由账号服务上传合并。
    let snap = await gotoCombat(page, 1, '基础');
    if (snap.buttons['fast-toggle']) await clickButton(page, snap.buttons['fast-toggle'], 200);
    const ended = await fightToEnd(page, { correct: true, defense: 'skip', maxSteps: 160 });
    expect(ended.combat?.result).toBe('victory');
    await expect
      .poll(async () => (await snapshot(page)).save?.cleared?.['1'], { timeout: 20_000 })
      .toContain('基础');
    await expect
      .poll(async () => (await snapshot(page)).account?.sync, { timeout: 20_000 })
      .toBe('synced');
    await expect
      .poll(
        async () => {
          const session = await getSessionOnPage(page);
          return session.status === 200 && Boolean(session.data?.save.cleared['1']?.includes('基础'));
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    const revision = (await getSessionOnPage(page)).data?.revision ?? 0;
    expect(revision).toBeGreaterThanOrEqual(1);

    // 设备 B：全新上下文，无本地缓存/游客档 → 通过界面登录后应取回云端进度。
    const contextB = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const pageB = await contextB.newPage();
    try {
      await bootMenu(pageB);
      let snapB = await snapshot(pageB);
      expect(snapB.account?.phase).toBe('guest');
      await openAccount(pageB);
      await loginInDialog(pageB, username, E2E_PASSWORD);
      await expect(pageB.locator('#account-dialog')).toBeHidden({ timeout: 20_000 });
      await expect
        .poll(async () => (await snapshot(pageB)).account?.phase, { timeout: 15_000 })
        .toBe('authenticated');
      await pageB.waitForTimeout(700);
      await waitForScene(pageB, 'MainMenuScene');
      snapB = await snapshot(pageB);
      expect(snapB.account?.nickname).toBe(nickname);
      expect(snapB.save?.cleared?.['1']).toContain('基础');
      expect(snapB.menu?.litCount).toBe(1);
      expect(snapB.buttons.continue?.label).toBe('继续西行 · 第 02 难');
    } finally {
      await contextB.close();
    }

    // 回到设备 A：重新载入仍为同一份合并后的服务器存档。
    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    await expect
      .poll(async () => (await snapshot(page)).account?.phase, { timeout: 15_000 })
      .toBe('authenticated');
    await waitForScene(page, 'MainMenuScene');
    snap = await snapshot(page);
    expect(snap.save?.cleared?.['1']).toContain('基础');
    expect(snap.menu?.litCount).toBe(1);
    expectNoErrors(collector);
  });

  test('u3 · 资料页：修改昵称、上榜开关、修改密码，关闭后主菜单与状态同步', async ({ page, browser }) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    await bootMenu(page);
    const username = uniqueUsername('u3');
    const nickname = `原著名${username.slice(-3)}`;
    await registerOnPage(page, { username, nickname });
    await page.reload({ waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    await expect
      .poll(async () => (await snapshot(page)).account?.phase, { timeout: 15_000 })
      .toBe('authenticated');

    await openAccount(page);
    await expect(page.locator('[data-testid="account-profile"]')).toBeVisible();
    await expect(page.locator('[data-testid="account-profile-username"]')).toContainText(username);

    const newNickname = `改名${username.slice(-3)}`;
    await page.locator('[data-testid="account-nickname-input"]').fill(newNickname);
    await page.locator('[data-testid="account-nickname-save"]').click();
    await expect(page.locator('#account-status')).toContainText('昵称已更新', { timeout: 7_000 });
    await expect
      .poll(async () => (await snapshot(page)).account?.nickname, { timeout: 15_000 })
      .toBe(newNickname);

    const toggle = page.locator('[data-testid="account-ranking-toggle"]');
    await expect(toggle).toContainText('参与排行榜：开');
    await toggle.click();
    await expect
      .poll(async () => (await snapshot(page)).account?.rankingVisible, { timeout: 15_000 })
      .toBe(false);
    await expect(toggle).toContainText('参与排行榜：关');
    await toggle.click();
    await expect
      .poll(async () => (await snapshot(page)).account?.rankingVisible, { timeout: 15_000 })
      .toBe(true);
    await expect(toggle).toContainText('参与排行榜：开');

    // 修改密码（当前设备保持登录）
    const newPassword = `${E2E_PASSWORD}-new`;
    await page.locator('[data-testid="account-current-password"]').fill(E2E_PASSWORD);
    await page.locator('[data-testid="account-new-password"]').fill(newPassword);
    await page.locator('[data-testid="account-confirm-password"]').fill(newPassword);
    await page.locator('[data-testid="account-change-password-submit"]').click();
    await expect(page.locator('#account-status')).toContainText('密码已修改', { timeout: 10_000 });

    await closeAccount(page);
    await page.waitForTimeout(700);
    await waitForScene(page, 'MainMenuScene');
    const snap = await snapshot(page);
    expect(snap.account?.nickname).toBe(newNickname);
    expect(snap.buttons.account?.label).toContain(newNickname);
    expect(snap.account?.sync).toBe('synced');

    // 旧密码登录应失败（独立上下文，验证密码确实被服务端更新）
    const probe = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const pageOld = await probe.newPage();
    try {
      await bootMenu(pageOld);
      await openAccount(pageOld);
      await pageOld.locator('[data-testid="account-login-username"]').fill(username);
      await pageOld.locator('[data-testid="account-login-password"]').fill(E2E_PASSWORD);
      await pageOld.locator('[data-testid="account-login-submit"]').click();
      await expect(pageOld.locator('#account-error')).toContainText('用户名或密码', { timeout: 10_000 });
      await expect
        .poll(async () => (await snapshot(pageOld)).account?.phase, { timeout: 10_000 })
        .toBe('guest');
      // 新密码可登录（游客档与新上下文均为空，成功后弹层关闭）
      await pageOld.locator('[data-testid="account-login-password"]').fill(newPassword);
      await pageOld.locator('[data-testid="account-login-submit"]').click();
      await expect(pageOld.locator('#account-dialog')).toBeHidden({ timeout: 20_000 });
      await expect
        .poll(async () => (await snapshot(pageOld)).account?.phase, { timeout: 15_000 })
        .toBe('authenticated');
    } finally {
      await probe.close();
    }
    expectNoErrors(collector);
  });

  test('u4 · 注销账号：校验密码、云端与缓存清除，游客档保留', async ({ page }) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    await preloadGuest(page, 1);
    const username = uniqueUsername('u4');
    const nickname = `注销${username.slice(-3)}`;
    await registerOnPage(page, { username, nickname });
    await page.reload({ waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    await expect
      .poll(async () => (await snapshot(page)).account?.phase, { timeout: 15_000 })
      .toBe('authenticated');
    const accountId = (await snapshot(page)).account?.userId;
    expect(accountId).toBeTruthy();
    await expect
      .poll(async () =>
        page.evaluate(
          (id) => Object.keys(window.localStorage).some((k) => k.includes(`:user:${id}`)),
          accountId,
        ),
      )
      .toBe(true);

    await openAccount(page);
    await expect(page.locator('[data-testid="account-profile"]')).toBeVisible();
    await page.locator('[data-testid="account-delete-open"]').click();
    await expect(page.locator('[data-testid="account-delete-confirm-view"]')).toBeVisible();
    await page.locator('[data-testid="account-delete-password"]').fill(E2E_PASSWORD);
    await page.locator('[data-testid="account-delete-confirm"]').click();
    await expect(page.locator('#account-dialog')).toBeHidden({ timeout: 20_000 });
    await expect
      .poll(async () => (await snapshot(page)).account?.phase, { timeout: 15_000 })
      .toBe('guest');
    await page.waitForTimeout(700);
    await waitForScene(page, 'MainMenuScene');

    // 账号缓存已清除、游客档仍可继续（1 难点亮）
    const localKeys = await page.evaluate(() => Object.keys(window.localStorage));
    expect(localKeys.some((k) => k.includes(`:user:${accountId}`))).toBe(false);
    const guest = await readStoredSave(page);
    expect((guest?.cleared as Record<string, string[]>)['1']).toEqual(expect.arrayContaining(['基础', '困难', '地狱']));
    const snap = await snapshot(page);
    expect(snap.menu?.litCount).toBe(1);
    expect(snap.account?.phase).toBe('guest');
    // 注销后的会话无效（当前为游客，服务器侧同一 Cookie 已清）
    expect((await getSessionOnPage(page)).status).toBe(401);
    expectNoErrors(collector);
  });

  test('u5 · 错误凭据与服务不可用：提示真实，游客仍可继续', async ({ page, browser }) => {
    test.setTimeout(120_000);
    await page.route('**/api/auth/session', (route) => route.abort());
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForScene(page, 'MainMenuScene');
    await page.waitForTimeout(400);
    let snap = await snapshot(page);
    expect(snap.account?.phase).toBe('guest');
    expect(snap.account?.serviceAvailable).toBe(false);
    expect(snap.account?.error).toContain('账号服务暂不可用');

    await openAccount(page);
    await expect(page.locator('#account-service-banner')).toBeVisible();
    await expect(page.locator('#account-service-banner')).toContainText('账号服务');
    await closeAccount(page);
    await page.unroute('**/api/auth/session');

    // 服务不可用时依然可进入舆图（游客模式）
    snap = await snapshot(page);
    await clickButton(page, snap.buttons.start!, 700);
    await waitForScene(page, 'WorldMapScene');

    // 错误凭据：弹层保留、游客态不变、错误消息可读
    const otherContext = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const pageWrong = await otherContext.newPage();
    try {
      await bootMenu(pageWrong);
      await openAccount(pageWrong);
      await pageWrong.locator('[data-testid="account-login-username"]').fill(uniqueUsername('nouser'));
      await pageWrong.locator('[data-testid="account-login-password"]').fill('wrong-password-1');
      await pageWrong.locator('[data-testid="account-login-submit"]').click();
      await expect(pageWrong.locator('#account-error')).toContainText('用户名或密码', { timeout: 12_000 });
      await expect
        .poll(async () => (await snapshot(pageWrong)).account?.phase, { timeout: 10_000 })
        .toBe('guest');
      await expect(pageWrong.locator('#account-dialog')).toBeVisible();
      // 空表单校验（不依赖服务端）
      await pageWrong.locator('[data-testid="account-login-username"]').fill('');
      await pageWrong.locator('[data-testid="account-login-password"]').fill('');
      await pageWrong.locator('[data-testid="account-login-submit"]').click();
      await expect(pageWrong.locator('.acct-field-error').first()).toBeVisible();
    } finally {
      await otherContext.close();
    }
  });
});
