import { expect, test } from '@playwright/test';
import {
  BANK,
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
  skipDefense,
  snapshot,
  waitForCombat,
  waitForScene,
} from './helpers';
import { clearSave } from './presets';

/**
 * 西行问道 v0.3.0 横屏回合制 E2E（1280×720）：
 * a 竖屏旋转提示；b Boot→主菜单→舆图；c 简报→难度弹层→CombatScene；
 * d 战斗闭环（全对胜利写 v4 档且新档不预送宝物、返回舆图点亮）；e 失败零写入；
 * f 快速战斗；g 四体系菜单（候选区全禁）；h 修行页/图鉴页；i Boss 关（白骨精）；
 * j 主菜单音频面板（三轨开关翻转并落盘）。
 * 断言全部走 debug 快照（window.__XIXING__.getSnapshot()），不依赖像素。
 */

test.describe('西行问道 v0.3.0 · 横屏回合制 E2E', () => {
  test('a · 竖屏旋转提示：#rotate-hint 竖屏可见、横屏隐藏，游戏照常运行', async ({ page }) => {
    const collector = collectErrors(page);
    await page.goto('/', { waitUntil: 'networkidle' });
    await waitForScene(page, 'MainMenuScene');
    const hint = page.locator('#rotate-hint');
    // 横屏加载时提示层尚未创建（dom.ts 仅在需要展示时才 ensure 节点）。
    await expect(hint).toHaveCount(0);
    // 切竖屏（720×1280）：自动创建并可见，提示旋转。
    await page.setViewportSize({ width: 720, height: 1280 });
    await page.waitForTimeout(400);
    await expect(hint).toHaveCount(1);
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('旋转');
    // 竖屏下游戏仍可运行（场景未崩）。
    expect((await snapshot(page)).scene).toBe('MainMenuScene');
    // 切回横屏：隐藏。
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(400);
    await expect(hint).toHaveCount(1);
    await expect(hint).toBeHidden();
    expectNoErrors(collector);
  });

  test('b · Boot→主菜单：新档 litCount=0/recommendedNan=1；点「开始西行」进舆图 81 节点', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    let snap = await gotoMenu(page);
    expect(snap.scene).toBe('MainMenuScene');
    expect(snap.title).toBe('西行问道');
    expect(snap.error).toBeNull();
    expect(snap.menu).toMatchObject({ litCount: 0, progressTotal: 81, recommendedNan: 1 });
    expect(snap.buttons.start?.label).toBe('开始西行');
    expect(snap.buttons.training?.label).toBe('修 行');
    expect(snap.buttons.codex?.label).toBe('图 鉴');
    expect(snap.buttons.continue).toBeUndefined();
    expect(snap.save).toMatchObject({
      schemaVersion: 4,
      exp: 0,
      playerLevel: 1,
      unlockedNan: 1,
      cleared: {},
      bestEval: {},
      finaleSeen: false,
      inventory: { lingshi: 0, jingwen: 0 },
      // V2.4：新档不预送宝物（owned=[]、三槽全空）。
      treasures: { owned: [], loadout: [null, null, null] },
    });
    await saveScreenshot(page, testInfo, '01-menu-landscape');

    await clickButton(page, snap.buttons.start!);
    await waitForScene(page, 'WorldMapScene');
    snap = await snapshot(page);
    expect(snap.map?.nodes).toHaveLength(81);
    expect(snap.map!.nodes.map((node) => node.name)).toEqual(BANK.levels.map((level) => level.name));
    // 新档顺序解锁：仅第 1 难可点（suggested），其余 progress 锁定。
    expect(snap.map!.nodes[0]).toMatchObject({
      id: 1,
      unlocked: true,
      clickable: true,
      lockReason: null,
      cleared: false,
      suggested: true,
      bestStars: null,
    });
    expect(snap.map!.nodes.filter((node) => node.clickable).map((node) => node.id)).toEqual([1]);
    for (const node of snap.map!.nodes.slice(1)) {
      expect(node).toMatchObject({ unlocked: false, clickable: false, lockReason: 'progress' });
    }
    await saveScreenshot(page, testInfo, '02-map-81-nodes');
    expectNoErrors(collector);
  });

  test('c · 舆图点第 1 难：简报首见→难度弹层（题池 9/12/15）→选基础进 CombatScene', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    let snap = await gotoMenu(page);
    await clickButton(page, snap.buttons.start!);
    await waitForScene(page, 'WorldMapScene');
    snap = await snapshot(page);

    // 会话首次点击：先开劫难简报。
    await clickRect(page, snap.map!.nodes[0]!, 320);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().map?.brief !== null, null, {
      timeout: 6_000,
    });
    await page.waitForTimeout(260);
    snap = await snapshot(page);
    expect(snap.map?.brief).toMatchObject({ nan: 1, levelName: BANK.levels[0]!.name });
    expect(snap.map?.brief?.cast.length).toBeGreaterThanOrEqual(1);
    expect(snap.map?.modal).toBeNull();
    expect(snap.buttons['brief-start']?.label).toBe('开始选关');
    expect(snap.buttons['brief-skip']?.label).toBe('跳过');
    await saveScreenshot(page, testInfo, '03-brief-first');

    // 「开始选关」→ 难度弹层（count 为该难该难度题池大小：基础 9 / 困难 12 / 地狱 15）。
    await clickButton(page, snap.buttons['brief-start']!, 200);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().map?.modal !== null, null, {
      timeout: 6_000,
    });
    await page.waitForTimeout(260);
    snap = await snapshot(page);
    const modal = snap.map!.modal!;
    expect(modal).toMatchObject({ nan: 1, levelName: BANK.levels[0]!.name, selectedDifficulty: '基础' });
    expect(modal.options.map((option) => [option.difficulty, option.count, option.selected])).toEqual([
      ['基础', 9, true],
      ['困难', 12, false],
      ['地狱', 15, false],
    ]);
    expect(modal.startButton.label).toBe('开始战斗');
    await saveScreenshot(page, testInfo, '04-difficulty-modal');

    // 开始战斗 → CombatScene。
    await clickButton(page, modal.startButton, 150);
    snap = await waitForCombat(page, 1, '基础');
    expect(snap.combat).toMatchObject({
      nan: 1,
      difficulty: '基础',
      round: 1,
      phase: 'party',
      result: null,
      fastCombat: false,
    });
    expect(snap.combat!.party).toHaveLength(1);
    expect(snap.combat!.party[0]).toMatchObject({ name: '唐僧', isCore: true });
    expect(snap.combat!.enemies).toHaveLength(1);
    expect(snap.combat!.enemies[0]!.name).toBe('心魔'); // 第 1 难为心性考验（非金蝉子本尊对战）
    expect(snap.combat!.question).toBeNull();
    await saveScreenshot(page, testInfo, '05-combat-start');
    expectNoErrors(collector);
  });

  test('d · 战斗闭环：舆图进入 nan=1 全对+跳过防守 → 胜利写 v4 存档（无锚点不掉宝），返回舆图节点点亮', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    let snap = await gotoMenu(page);
    await clickButton(page, snap.buttons.start!);
    await waitForScene(page, 'WorldMapScene');
    snap = await snapshot(page);
    await clickRect(page, snap.map!.nodes[0]!, 320);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().map?.brief !== null, null, {
      timeout: 6_000,
    });
    await page.waitForTimeout(260);
    snap = await snapshot(page);
    await clickButton(page, snap.buttons['brief-start']!, 200);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().map?.modal !== null, null, {
      timeout: 6_000,
    });
    await page.waitForTimeout(260);
    snap = await snapshot(page);
    await clickButton(page, snap.map!.modal!.startButton, 150);
    snap = await waitForCombat(page, 1, '基础');

    // 全部答对 + 防守跳过，直至胜利。
    snap = await fightToEnd(page, { correct: true, defense: 'skip' });
    expect(snap.combat?.result).toBe('victory');
    expect(snap.combat?.phase).toBe('ended');
    const stars = snap.combat!.stars;
    expect(stars).not.toBeNull();
    expect(stars!).toBeGreaterThanOrEqual(1);
    expect(stars!).toBeLessThanOrEqual(5);
    // 胜利写档 v4：cleared['1'] 含基础、bestEval 记录星评、解锁第 2 难；第 1 难无宝物锚点 → 不掉落。
    expect(snap.save).toMatchObject({ schemaVersion: 4, unlockedNan: 2 });
    expect(snap.save?.cleared['1']).toEqual(['基础']);
    expect(snap.save?.bestEval['1']).toMatchObject({ 基础: stars });
    expect(snap.save?.inventory.lingshi).toBeGreaterThanOrEqual(1);
    expect(snap.save?.treasures).toEqual({ owned: [], loadout: [null, null, null] });
    expect(snap.combat?.resultTreasure).toBeNull();
    // 通关后新增「开始下一关挑战」选项（victory 且未到 81 难）。
    expect(snap.buttons['result-next']).toBeTruthy();
    expect(snap.buttons['result-next']!.label).toContain('开始下一关');
    const stored = await readStoredSave(page);
    expect(stored).toMatchObject({ schemaVersion: 4, treasures: { owned: [], loadout: [null, null, null] } });
    expect((stored?.cleared as Record<string, string[]> | undefined)?.['1']).toEqual(['基础']);
    await saveScreenshot(page, testInfo, '06-victory-result');

    // 返回舆图：节点 1 点亮 + 最佳星评；第 2 难解锁。
    await clickButton(page, snap.buttons['result-primary']!, 200);
    await waitForScene(page, 'WorldMapScene');
    await page.waitForTimeout(400);
    snap = await snapshot(page);
    expect(snap.map!.nodes[0]).toMatchObject({ id: 1, cleared: true, suggested: false });
    expect(snap.map!.nodes[0]!.bestStars).toBeGreaterThanOrEqual(1);
    expect(snap.map!.nodes[1]).toMatchObject({ id: 2, unlocked: true, clickable: true, suggested: true });
    expect(snap.toast).toContain('第 01 难已点亮');
    await saveScreenshot(page, testInfo, '07-map-lit');
    expectNoErrors(collector);
  });

  test('e · 战斗失败零写入：直进 nan=1 全错+跳过防守 → defeat，localStorage 无 cleared', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    await clearSave(page);
    let snap = await gotoCombat(page, 1, '基础');
    expect(snap.combat?.result).toBeNull();
    expect(snap.combat?.party).toHaveLength(1);
    snap = await fightToEnd(page, { correct: false, defense: 'skip' });
    expect(snap.combat?.result).toBe('defeat');
    expect(snap.combat?.phase).toBe('ended');
    // 失败零写入：localStorage 仍为空，内存快照亦无进度。
    expect(await readStoredSave(page)).toBeNull();
    expect(snap.save).toMatchObject({
      schemaVersion: 4,
      exp: 0,
      cleared: {},
      bestEval: {},
      unlockedNan: 1,
      treasures: { owned: [], loadout: [null, null, null] },
    });
    // 未达通关条件：不显示「开始下一关」。
    expect(snap.buttons['result-next']).toBeUndefined();
    await saveScreenshot(page, testInfo, '08-defeat-no-write');

    // 失败结算「返回世界地图」回舆图：节点仍未点亮。
    await clickButton(page, snap.buttons['result-secondary']!, 200);
    await waitForScene(page, 'WorldMapScene');
    await page.waitForTimeout(400);
    snap = await snapshot(page);
    expect(snap.map!.nodes[0]).toMatchObject({
      id: 1,
      cleared: false,
      unlocked: true,
      suggested: true,
      bestStars: null,
    });
    expectNoErrors(collector);
  });

  test('f · 快速战斗：fast-toggle 开 → 全对打完一场胜利无报错', async ({ page }, testInfo) => {
    const collector = collectErrors(page);
    let snap = await gotoCombat(page); // nan=8 基础
    expect(snap.combat?.fastCombat).toBe(false);
    expect(snap.buttons['fast-toggle']?.label).toBe('快速战斗');
    await clickButton(page, snap.buttons['fast-toggle']!, 200);
    snap = await snapshot(page);
    expect(snap.combat?.fastCombat).toBe(true);
    expect(snap.buttons['fast-toggle']?.label).toBe('快速战斗 · 开');
    await saveScreenshot(page, testInfo, '09-fast-on');
    snap = await fightToEnd(page, { correct: true, defense: 'skip' });
    expect(snap.combat?.result).toBe('victory');
    await saveScreenshot(page, testInfo, '10-fast-victory');
    expectNoErrors(collector);
  });

  test('g · 四体系已启用（nan=16）：攒气后打开技能菜单、选中技能答题并生效（全队护盾）', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    let snap = await gotoCombat(page, 16, '基础');
    // 第 16 难为收服沙僧之战：沙僧尚未入队（队伍 4 人：唐僧/悟空/白龙马/八戒）
    expect(snap.combat?.party).toHaveLength(4);
    expect(snap.combat!.party.some((u) => u.name === '沙僧')).toBe(false);
    expect(snap.combat!.party[0]!.name).toBe('唐僧');

    // 第 1 回合：4 名队员依次普攻答对（攒气：+20/+30/+40/+50 → 封顶 100）。
    for (let i = 0; i < 4; i += 1) {
      let opened = false;
      for (let attempt = 0; attempt < 4 && !opened; attempt += 1) {
        await page.waitForTimeout(attempt === 0 ? 120 : 220);
        const cur = await snapshot(page);
        await clickButton(page, cur.buttons['action-attack']!, 0);
        try {
          await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 2_500 });
          opened = true;
        } catch {
          // 题卷入场的动画窗口吞掉点击时重试
        }
      }
      expect(opened, '普攻题卷应打开').toBe(true);
      await chooseCombatOption(page, true);
    }
    // 敌方回合：防守题 → 跳过
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question?.kind === 'defense', null, {
      timeout: 8_000,
    });
    await page.waitForTimeout(150);
    await skipDefense(page);
    // 第 2 回合回到唐僧（气 50 ≥ 袈裟护体 50）
    await page.waitForFunction(() => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return c?.phase === 'party' && c.question === null && c.activeActorId === 'tang-sanzang';
    }, null, { timeout: 8_000 });
    snap = await snapshot(page);
    expect(snap.combat?.qi).toBeGreaterThanOrEqual(50);
    expect(snap.buttons['action-skill']?.enabled).toBe(true);

    // 打开技能子菜单：唐僧技能条目可选（已启用）；选中「袈裟护体」答题。
    await clickButton(page, snap.buttons['action-skill']!, 200);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.menu !== null, null, {
      timeout: 6_000,
    });
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    expect(snap.combat?.menu?.kind).toBe('skill');
    const entry = snap.combat!.menu!.entries.find((e) => e.id === 'jiasha-huti');
    expect(entry, '应有袈裟护体条目').toBeTruthy();
    expect(entry!.enabled).toBe(true);
    await saveScreenshot(page, testInfo, '11-skill-menu-enabled');
    await clickRect(page, entry!.rect, 250);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, {
      timeout: 6_000,
    });
    snap = await snapshot(page);
    expect(snap.combat?.menu).toBeNull();
    expect(snap.combat?.question?.kind).toBe('action');
    await chooseCombatOption(page, true);
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    // 袈裟护体生效：全队获得护盾状态（shield），并消耗 50 气。
    expect(snap.combat!.party.every((u) => u.statuses.includes('shield'))).toBe(true);
    expectNoErrors(collector);
  });

  test('h · 修行页/图鉴页：训练 tab 与体系卡可点、图鉴 7 页 12/页、详情开关', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    let snap = await gotoMenu(page);

    // 修行页。
    await clickButton(page, snap.buttons.training!, 150);
    await waitForScene(page, 'TrainingScene');
    snap = await snapshot(page);
    expect(snap.training).toMatchObject({ activeTab: 'skills', playerLevel: 1, exp: 0 });
    expect(snap.training!.profile).toMatchObject({ litCount: 0 });
    // V2.4：修行页展示真实宝物栏（新档三槽全空）+ 前往西游法宝录入口。
    expect(snap.training!.treasureLoadout).toEqual([null, null, null]);
    expect(snap.training!.treasureStats).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });
    expect(snap.buttons['goto-treasures']?.enabled).toBe(true);
    expect(snap.buttons['tab-skills']?.enabled).toBe(true);
    expect(snap.buttons['tab-honor']?.enabled).toBe(true);
    for (const key of ['sys-skill', 'sys-equipment', 'sys-treasure', 'sys-divine']) {
      expect(snap.buttons[key]?.enabled, `${key} 应可点`).toBe(true);
    }
    // 打开技能体系详情 → 关闭。
    await clickButton(page, snap.buttons['sys-skill']!, 200);
    await page.waitForFunction(
      () => window.__XIXING__?.getSnapshot().buttons['sys-detail-close'] !== undefined,
      null,
      { timeout: 6_000 },
    );
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    expect(snap.buttons['sys-detail-close']).toBeTruthy();
    expect(snap.training?.skills.length).toBeGreaterThanOrEqual(1);
    await saveScreenshot(page, testInfo, '12-training-detail');
    await clickButton(page, snap.buttons['sys-detail-close']!, 200);
    await page.waitForFunction(
      () => window.__XIXING__?.getSnapshot().buttons['sys-detail-close'] === undefined,
      null,
      { timeout: 6_000 },
    );

    // Esc 回山门 → 图鉴页。
    await page.keyboard.press('Escape');
    await waitForScene(page, 'MainMenuScene');
    snap = await snapshot(page);
    await clickButton(page, snap.buttons.codex!, 150);
    await waitForScene(page, 'CodexScene');
    snap = await snapshot(page);
    expect(snap.codex).toMatchObject({
      collected: 0,
      total: 81,
      groupFilter: null,
      page: 1,
      totalPages: 7,
      pageSize: 12,
      tab: 'levels',
      treasures: null,
    });
    expect(snap.codex!.cards).toHaveLength(12);
    expect(snap.buttons.prev).toBeTruthy();
    expect(snap.buttons.next).toBeTruthy();
    expect(snap.codex!.groupButtons).toHaveLength(9); // 全部 + 八程
    // 打开第 1 难卡详情 → 关闭。
    await clickRect(page, snap.codex!.cards[0]!.rect, 200);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.detail !== null, null, {
      timeout: 6_000,
    });
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    expect(snap.codex?.detail).toMatchObject({ nan: 1, name: BANK.levels[0]!.name });
    await saveScreenshot(page, testInfo, '13-codex-detail');
    await clickButton(page, snap.buttons['detail-close']!, 200);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().codex?.detail === null, null, {
      timeout: 6_000,
    });
    snap = await snapshot(page);
    expect(snap.codex?.detail).toBeNull();
    expectNoErrors(collector);
  });

  test('i · Boss 关（nan=20 白骨精）：单敌不复制、机制展示不阻塞、全对可打完', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    let snap = await gotoCombat(page, 20, '基础');
    expect(snap.combat?.enemies).toHaveLength(1);
    expect(snap.combat!.enemies.map((enemy) => enemy.name)).toEqual(['白骨精']);
    expect(snap.combat!.party.length).toBeGreaterThanOrEqual(4);
    expect(snap.combat?.result).toBeNull();
    await saveScreenshot(page, testInfo, '14-boss-baigujing');
    // 全对（含防守判定答对 → 连对达标完美格挡）确保可打完。
    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    await saveScreenshot(page, testInfo, '15-boss-victory');
    expectNoErrors(collector);
  });

  test('j · 主菜单音频面板：三轨开关状态、翻转 BGM 落盘、关闭面板', async ({ page }, testInfo) => {
    const AUDIO_KEY = 'xixing_wendao_audio_settings_v1';
    const collector = collectErrors(page);
    let snap = await gotoMenu(page);
    // 面板未开：menu.audio 恒有三轨布尔（默认全开）；面板按钮尚未出现。
    expect(snap.menu?.audio).toEqual({ bgmEnabled: true, sfxEnabled: true, voiceEnabled: true });
    expect(snap.buttons['audio-toggle']?.label).toBe('音');
    expect(snap.buttons['audio-bgm']).toBeUndefined();

    // 打开面板：出现三轨开关与关闭按钮。
    await clickButton(page, snap.buttons['audio-toggle']!, 200);
    await page.waitForFunction(
      () => Boolean(window.__XIXING__?.getSnapshot().buttons['audio-close']),
      null,
      { timeout: 6_000 },
    );
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    expect(snap.buttons['audio-bgm']?.enabled).toBe(true);
    expect(snap.buttons['audio-sfx']?.enabled).toBe(true);
    expect(snap.buttons['audio-voice']?.enabled).toBe(true);
    expect(snap.buttons['audio-close']?.label).toBe('关闭');
    await saveScreenshot(page, testInfo, '16-audio-panel');

    // 翻转 BGM：快照与 localStorage 同步变化。
    await clickButton(page, snap.buttons['audio-bgm']!, 200);
    snap = await snapshot(page);
    expect(snap.menu?.audio?.bgmEnabled).toBe(false);
    expect(snap.menu?.audio?.sfxEnabled).toBe(true);
    const stored = await page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    }, AUDIO_KEY);
    expect(stored?.bgmEnabled).toBe(false);
    expect(stored?.sfxEnabled).toBe(true);

    // 关闭面板：面板按钮消失，设置保留。
    await clickButton(page, snap.buttons['audio-close']!, 200);
    await page.waitForFunction(
      () => !window.__XIXING__?.getSnapshot().buttons['audio-close'],
      null,
      { timeout: 6_000 },
    );
    snap = await snapshot(page);
    expect(snap.buttons['audio-close']).toBeUndefined();
    expect(snap.buttons['audio-bgm']).toBeUndefined();
    expect(snap.menu?.audio?.bgmEnabled).toBe(false);
    expectNoErrors(collector);
  });
});
