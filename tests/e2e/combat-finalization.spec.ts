import { expect, test, type Page } from '@playwright/test';
import {
  chooseCombatOption,
  clickButton,
  clickRect,
  collectErrors,
  expectNoErrors,
  gotoCombat,
  saveScreenshot,
  snapshot,
  waitForPresentationIdle,
} from './helpers';
import type { DebugSnapshot } from '../../src/app/debug';

type Plan = NonNullable<NonNullable<DebugSnapshot['combat']>['lastPlan']>;

/** 跨回合时推进敌方阶段：防守题一律答对，直到我方行动再次可用。 */
async function advanceEnemyPhase(page: Page): Promise<void> {
  for (let step = 0; step < 12; step += 1) {
    const snap = await snapshot(page);
    const combat = snap.combat!;
    if (combat.result) return;
    if (combat.question) {
      await chooseCombatOption(page, true);
      continue;
    }
    if (snap.buttons['action-attack']?.enabled) return;
    await page.waitForTimeout(200);
  }
}

/** 固定桌面高配环境：避免不同机器/CI 的 hardwareConcurrency/deviceMemory 差异触发低端机降级。 */
async function forceFullPerformanceEnv(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, get: () => 8 });
      Object.defineProperty(navigator, 'deviceMemory', { configurable: true, get: () => 8 });
    } catch {
      // 属性不可覆盖时忽略，测试环境按默认配置运行。
    }
  });
}

async function waitForAttackReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const c = window.__XIXING__?.getSnapshot().combat;
      if (!c || c.presentationBusy || c.question || c.result) return false;
      return Boolean(c.actions.find((a) => a.kind === 'attack')?.enabled);
    },
    null,
    { timeout: 12_000 },
  );
  await page.waitForTimeout(160);
}

interface StartedAttack {
  actorId: string;
  plan: Plan;
  running: DebugSnapshot;
  before: DebugSnapshot;
}

/** 发起一次普攻并作答，等到本次演出计划正式记录（presentationBusy=true 且 lastPlan 已更新）。 */
async function startAttack(page: Page, correct: boolean): Promise<StartedAttack> {
  await waitForAttackReady(page);
  const before = await snapshot(page);
  const actorId = before.combat!.activeActorId!;
  const prevPlanId = before.combat!.lastPlan?.id ?? null;
  await clickButton(page, before.buttons['action-attack']!, 80);
  await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 8000 });
  await page.waitForTimeout(70);
  const qSnap = await snapshot(page);
  const question = qSnap.combat!.question!;
  const option = question.options.find((entry) => entry.isCorrect === correct);
  expect(option, `应有${correct ? '正确' : '错误'}选项`).toBeTruthy();
  await clickRect(page, option!.rect, 0);
  await page.waitForFunction(
    (prev) => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return Boolean(c) && c!.presentationBusy === true && Boolean(c!.lastPlan) && c!.lastPlan!.id !== prev;
    },
    prevPlanId,
    { timeout: 8000 },
  );
  const running = await snapshot(page);
  return { actorId, before, running, plan: running.combat!.lastPlan! };
}

async function finishAttack(page: Page): Promise<DebugSnapshot> {
  await waitForPresentationIdle(page);
  await page.waitForTimeout(160);
  return snapshot(page);
}

test.describe('V2.3 定稿 · 打斗表现收口（E2E）', () => {
  test('f1 · 残影与被动提示：悟空首动生成残影，5 条静态 + 连对事件被动各播一次', async ({ page }, testInfo) => {
    const collector = collectErrors(page);
    await forceFullPerformanceEnv(page);
    await gotoCombat(page, 17, '基础');
    await waitForPresentationIdle(page);

    // V2.4（docs/22 §10）：觔斗云 firstStrike 生效，首动为悟空（原口径唐僧先动已随技能系统接线更新）。
    // 悟空首动（连对 1）：5 条静态身份提示（神珍显威为事件归因、需连对≥2，本击不播）；残影实际生成。
    const first = await startAttack(page, true);
    expect(first.actorId).toBe('sun-wukong');
    expect(first.plan.passiveCues.map((cue) => cue.entryId).sort()).toEqual(
      ['fengchi-zijinguan', 'huoyan-jinjing', 'jindou-yun', 'ousi-buyunlv', 'suozi-huangjinjia'],
    );
    expect(first.plan.passiveCues.filter((cue) => cue.mode === 'static')).toHaveLength(5);
    expect(first.plan.beats.some((b) => b.channel === 'label' && b.source === 'passive' && b.text === '被动 · 觔斗云')).toBe(true);
    expect(first.plan.beats.some((b) => b.channel === 'fx' && b.source === 'passive' && b.fx === 'fx-passive-jindou-yun')).toBe(true);
    expect(first.plan.beats.some((b) => b.channel === 'sfx' && b.source === 'passive' && b.sfx === 'combat2-whoosh')).toBe(true);
    // 残影：等幽灵图真正生成后截图（位于 strike 阶段），并核对调试统计。
    await page.waitForFunction(() => (window.__XIXING__?.getSnapshot().combat?.afterimages.spawned ?? 0) > 0, null, { timeout: 5000 });
    await saveScreenshot(page, testInfo, '27-afterimages-wukong');
    await finishAttack(page);
    let snap = await snapshot(page);
    expect(snap.combat!.afterimages.spawned).toBeGreaterThan(0);
    expect(snap.combat!.afterimages.lastMotion).toBe(first.plan.actorMotion);
    expect(snap.combat!.passiveTriggered).toEqual(
      expect.arrayContaining(['fengchi-zijinguan', 'huoyan-jinjing', 'jindou-yun', 'ousi-buyunlv', 'suozi-huangjinjia']),
    );
    expect(snap.combat!.combatFx.runsStarted).toBeGreaterThan(0);
    expect(snap.combat!.combatFx.objectsActive).toBeGreaterThanOrEqual(0);

    // 白龙马/八戒/沙僧：只播本人尚未播过的静态身份提示（八戒九齿钉钯等首动各播一次），不重复他人已播被动。
    for (const actorId of ['bailongma', 'zhu-bajie', 'sha-wujing']) {
      const attack = await startAttack(page, true);
      expect(attack.actorId).toBe(actorId);
      expect(
        attack.plan.passiveCues.every((cue) => cue.holderId === actorId && cue.mode === 'static'),
        `${actorId} 只应播本人静态身份提示`,
      ).toBe(true);
      await finishAttack(page);
    }

    // 唐僧：其被动为事件驱动，普攻无残影、无静态被动提示。
    const tang = await startAttack(page, true);
    expect(tang.actorId).toBe('tang-sanzang');
    expect(tang.plan.beats.some((b) => b.source === 'passive')).toBe(false);
    await finishAttack(page);

    // 敌方回合（防守题答对）后进入第二轮（唐僧 → 悟空，连对≥2）：
    // 神珍显威事件归因补播一次，静态身份提示不重复。
    await advanceEnemyPhase(page);
    const tangSecondRound = await startAttack(page, true);
    expect(tangSecondRound.actorId).toBe('tang-sanzang');
    await finishAttack(page);
    const wukongSecondRound = await startAttack(page, true);
    expect(wukongSecondRound.actorId).toBe('sun-wukong');
    expect(wukongSecondRound.plan.passiveCues.map((cue) => cue.entryId)).toEqual(['jingubang']);
    expect(wukongSecondRound.plan.passiveCues[0]?.mode).toBe('event');
    await finishAttack(page);
    snap = await snapshot(page);
    expect(snap.combat!.passiveTriggered).toEqual(expect.arrayContaining(['jindou-yun', 'jingubang']));
    expectNoErrors(collector);
  });

  test('f2 · 音效预加载时序：延迟 WAV 下首击音效仍准时播放，无 lazy 排队/迟到补播', async ({ page }) => {
    // 只延迟首动者一段攻击音（V2.4 起首动为悟空·觔斗云 firstStrike，原为唐僧）：
    // 若未预加载会走懒加载并在 500ms 后才响（trace.lazy=true / lateMs 很大）。
    await page.route(/atk-wukong-t1\.wav(?:\?.*)?$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.continue();
    });
    await forceFullPerformanceEnv(page);
    const collector = collectErrors(page);
    await gotoCombat(page, 17, '基础');
    await waitForPresentationIdle(page);
    const started = await startAttack(page, true);
    expect(started.plan.sfx).toContain('atk-wukong-t1');
    const snap = await finishAttack(page);
    const trace = snap.combat!.sfxTrace;
    expect(trace.length).toBeGreaterThan(0);
    const combatTrace = trace.filter((entry) => !entry.id.startsWith('ui-'));
    expect(combatTrace.every((entry) => entry.lazy === false), '所有战斗音效都应在播放前就绪（无懒加载排队）').toBe(true);
    expect(combatTrace.some((entry) => entry.status === 'queued')).toBe(false);
    for (const id of ['atk-wukong-t1', 'combat2-hit', 'combat2-hurt-enemy']) {
      const entry = [...trace].reverse().find((item) => item.id === id && item.status === 'played');
      expect(entry, `${id} 应实际播放`).toBeTruthy();
      expect(entry!.lazy).toBe(false);
      expect(entry!.lateMs).not.toBeNull();
      expect(entry!.lateMs!, `${id} 迟到`).toBeLessThan(150);
    }
    expectNoErrors(collector);
  });

  test('f3 · 减弱动效：悟空不生成残影，被动提示仅保留文字与关键音效，环境层保持暂停', async ({ page }) => {
    await forceFullPerformanceEnv(page);
    const collector = collectErrors(page);
    await gotoCombat(page, 17, '基础');
    await waitForPresentationIdle(page);
    let snap = await snapshot(page);
    await clickButton(page, snap.buttons['motion-toggle']!, 200);
    snap = await snapshot(page);
    expect(snap.combat!.reducedMotion).toBe(true);
    expect(snap.combat!.ambient.paused).toBe(snap.combat!.ambient.tweens);

    // V2.4（docs/22 §10）：觔斗云 firstStrike 生效，首动为悟空（原口径唐僧先动已随技能系统接线更新）。
    const first = await startAttack(page, true);
    expect(first.actorId).toBe('sun-wukong');
    expect(first.plan.mode).toBe('reduced');
    expect(first.plan.reduced).toBe(true);
    expect(first.plan.beats.every((b) => ['label', 'sfx', 'flash', 'popup', 'sync'].includes(b.channel))).toBe(true);
    expect(first.plan.beats.some((b) => b.channel === 'fx' && b.source === 'passive')).toBe(false);
    expect(first.plan.beats.some((b) => b.channel === 'label' && b.source === 'passive' && b.text === '被动 · 觔斗云')).toBe(true);
    expect(first.plan.passiveCues.some((cue) => cue.entryId === 'jindou-yun' && cue.mode === 'static')).toBe(true);
    expect(first.plan.sfx).toContain('combat2-whoosh');
    await finishAttack(page);

    // 其余角色依次行动（含唐僧），均为减弱模式且不生成残影。
    for (const actorId of ['bailongma', 'zhu-bajie', 'sha-wujing', 'tang-sanzang']) {
      const attack = await startAttack(page, true);
      expect(attack.actorId).toBe(actorId);
      expect(attack.plan.reduced).toBe(true);
      await finishAttack(page);
    }
    snap = await snapshot(page);
    expect(snap.combat!.afterimages.spawned).toBe(0);
    expect(snap.combat!.ambient.paused).toBe(snap.combat!.ambient.tweens);
    expectNoErrors(collector);
  });

  test('f4 · 命中帧投影：答错反击延迟扣血，规则已结算但屏幕不提前剧透终态', async ({ page }) => {
    await forceFullPerformanceEnv(page);
    const collector = collectErrors(page);
    await gotoCombat(page, 17, '基础');
    await waitForPresentationIdle(page);
    const before = await snapshot(page);
    // V2.4（docs/22 §10）：觔斗云 firstStrike 生效，首动为悟空（原口径唐僧先动已随技能系统接线更新）；
    // 答错反击作用于行动者本人，故投影断言跟随悟空。
    const wukongBefore = before.combat!.party.find((unit) => unit.id === 'sun-wukong')!.hp;

    const started = await startAttack(page, false);
    const finalHp = started.running.combat!.party.find((unit) => unit.id === 'sun-wukong')!.hp;
    expect(started.actorId).toBe('sun-wukong');
    expect(finalHp).toBeLessThan(wukongBefore);
    expect(started.plan.reactions.some((r) => r.kind === 'countered')).toBe(true);
    // 规则已在点击瞬间扣血（真实状态），但演出刚开始时显示仍是旧血：
    expect(started.running.combat!.displayedHp['sun-wukong']).toBe(wukongBefore);
    expect(started.running.combat!.lastSyncView?.hp['sun-wukong']).toBe(wukongBefore);
    // 计划内每个 sync beat 都有投影：首个 sync 仍是旧血，最后一个 sync 才是反击后的血量。
    const syncBeats = started.plan.beats.filter((b) => b.channel === 'sync');
    expect(syncBeats.length).toBeGreaterThanOrEqual(2);
    expect(syncBeats.every((b) => Boolean(b.view))).toBe(true);
    expect(syncBeats[0]!.view!.hp['sun-wukong']).toBe(wukongBefore);
    expect(syncBeats[syncBeats.length - 1]!.view!.hp['sun-wukong']).toBe(finalHp);

    // 命中帧（落空反应）之后：仍未显示反击扣血。
    await page.waitForTimeout(started.plan.hitFrame + 40);
    let mid = await snapshot(page);
    expect(mid.combat!.displayedHp['sun-wukong']).toBe(wukongBefore);

    // 反击反应时刻（约 hitFrame+210ms）之后：屏幕血量才更新为真实扣血值，且这时演出尚未结束。
    await page.waitForFunction(
      (target) => window.__XIXING__?.getSnapshot().combat?.displayedHp['sun-wukong'] === target,
      finalHp,
      { timeout: 4000 },
    );
    mid = await snapshot(page);
    expect(mid.combat!.presentationBusy).toBe(true);
    expect(mid.combat!.displayedHp['sun-wukong']).toBe(finalHp);

    const after = await finishAttack(page);
    expect(after.combat!.presentationBusy).toBe(false);
    expect(after.combat!.displayedHp['sun-wukong']).toBe(finalHp);
    // 演出结束对齐真实状态：投影视图清空，之后显示真实气血。
    expect(after.combat!.lastSyncView).toBeNull();
    expectNoErrors(collector);
  });

  test('f5 · 敌方阵容去重：同名怪物只出现一次，多敌关卡使用本关不同角色', async ({ page }, testInfo) => {
    await forceFullPerformanceEnv(page);
    const collector = collectErrors(page);
    const cases: { nan: number; names: string[]; shot?: string }[] = [
      { nan: 17, names: ['黎山老母', '观音菩萨'] },
      { nan: 18, names: ['镇元大仙', '清风', '明月'], shot: '28-enemy-lineup-zhenyuan' },
      { nan: 20, names: ['白骨精'] },
      { nan: 33, names: ['虎力大仙', '鹿力大仙', '羊力大仙'] },
      { nan: 60, names: ['青狮精', '白象精', '大鹏金翅雕'] },
      { nan: 66, names: ['金鼻白毛老鼠精'] },
    ];
    for (const item of cases) {
      const snap = await gotoCombat(page, item.nan, '基础');
      const names = snap.combat!.enemies.map((enemy) => enemy.name);
      expect(names, `第 ${item.nan} 难敌方阵容`).toEqual(item.names);
      expect(new Set(names).size, `第 ${item.nan} 难出现同名敌人：${names.join('/')}`).toBe(names.length);
      expect(names.some((name) => /\d$/.test(name)), `第 ${item.nan} 难出现编号副本：${names.join('/')}`).toBe(false);
      if (item.shot) {
        await waitForPresentationIdle(page);
        await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.rosterEntrance.done === true, null, { timeout: 5000 });
        await page.waitForTimeout(500);
        await saveScreenshot(page, testInfo, item.shot);
      }
    }
    expectNoErrors(collector);
  });
});
