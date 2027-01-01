import { expect, test, type Page } from '@playwright/test';
import {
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

    // 唐僧先动：无残影、无静态被动提示（其被动为事件驱动）。
    const first = await startAttack(page, true);
    expect(first.actorId).toBe('tang-sanzang');
    expect(first.plan.beats.some((b) => b.source === 'passive')).toBe(false);
    await finishAttack(page);

    // 悟空第一次行动：5 条静态身份提示 + 连对≥2 的神珍显威（真实归因）；残影实际生成。
    const second = await startAttack(page, true);
    expect(second.actorId).toBe('sun-wukong');
    expect(second.plan.passiveCues.map((cue) => cue.entryId).sort()).toEqual(
      ['fengchi-zijinguan', 'huoyan-jinjing', 'jindou-yun', 'jingubang', 'ousi-buyunlv', 'suozi-huangjinjia'],
    );
    expect(second.plan.passiveCues.filter((cue) => cue.mode === 'static')).toHaveLength(5);
    expect(second.plan.passiveCues.find((cue) => cue.entryId === 'jingubang')?.mode).toBe('event');
    expect(second.plan.beats.some((b) => b.channel === 'label' && b.source === 'passive' && b.text === '被动 · 觔斗云')).toBe(true);
    expect(second.plan.beats.some((b) => b.channel === 'fx' && b.source === 'passive' && b.fx === 'fx-passive-jindou-yun')).toBe(true);
    expect(second.plan.beats.some((b) => b.channel === 'sfx' && b.source === 'passive' && b.sfx === 'combat2-whoosh')).toBe(true);
    // 残影：等幽灵图真正生成后截图（位于 strike 阶段），并核对调试统计。
    await page.waitForFunction(() => (window.__XIXING__?.getSnapshot().combat?.afterimages.spawned ?? 0) > 0, null, { timeout: 5000 });
    await saveScreenshot(page, testInfo, '27-afterimages-wukong');
    await finishAttack(page);
    let snap = await snapshot(page);
    expect(snap.combat!.afterimages.spawned).toBeGreaterThan(0);
    expect(snap.combat!.afterimages.lastMotion).toBe(second.plan.actorMotion);
    expect(snap.combat!.passiveTriggered).toEqual(
      expect.arrayContaining(['fengchi-zijinguan', 'huoyan-jinjing', 'jindou-yun', 'jingubang', 'ousi-buyunlv', 'suozi-huangjinjia']),
    );
    expect(snap.combat!.combatFx.runsStarted).toBeGreaterThan(0);
    expect(snap.combat!.combatFx.objectsActive).toBeGreaterThanOrEqual(0);

    // 第三位白龙马：不重复任何已播被动（无新被动提示）。
    const third = await startAttack(page, true);
    expect(third.actorId).toBe('bailongma');
    expect(third.plan.passiveCues).toHaveLength(0);
    expect(third.plan.beats.some((b) => b.source === 'passive')).toBe(false);
    await finishAttack(page);
    snap = await snapshot(page);
    expect(snap.combat!.passiveTriggered).toEqual(expect.arrayContaining(['jindou-yun', 'jingubang']));
    expectNoErrors(collector);
  });

  test('f2 · 音效预加载时序：延迟 WAV 下首击音效仍准时播放，无 lazy 排队/迟到补播', async ({ page }) => {
    // 只延迟唐僧一段攻击音：若未预加载会走懒加载并在 500ms 后才响（trace.lazy=true / lateMs 很大）。
    await page.route(/atk-tang-t1\.wav(?:\?.*)?$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.continue();
    });
    await forceFullPerformanceEnv(page);
    const collector = collectErrors(page);
    await gotoCombat(page, 17, '基础');
    await waitForPresentationIdle(page);
    const started = await startAttack(page, true);
    expect(started.plan.sfx).toContain('atk-tang-t1');
    const snap = await finishAttack(page);
    const trace = snap.combat!.sfxTrace;
    expect(trace.length).toBeGreaterThan(0);
    const combatTrace = trace.filter((entry) => !entry.id.startsWith('ui-'));
    expect(combatTrace.every((entry) => entry.lazy === false), '所有战斗音效都应在播放前就绪（无懒加载排队）').toBe(true);
    expect(combatTrace.some((entry) => entry.status === 'queued')).toBe(false);
    for (const id of ['atk-tang-t1', 'combat2-hit', 'combat2-hurt-enemy']) {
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

    const first = await startAttack(page, true);
    expect(first.actorId).toBe('tang-sanzang');
    await finishAttack(page);

    const second = await startAttack(page, true);
    expect(second.actorId).toBe('sun-wukong');
    expect(second.plan.mode).toBe('reduced');
    expect(second.plan.reduced).toBe(true);
    expect(second.plan.beats.every((b) => ['label', 'sfx', 'flash', 'popup', 'sync'].includes(b.channel))).toBe(true);
    expect(second.plan.beats.some((b) => b.channel === 'fx' && b.source === 'passive')).toBe(false);
    expect(second.plan.beats.some((b) => b.channel === 'label' && b.source === 'passive' && b.text === '被动 · 觔斗云')).toBe(true);
    expect(second.plan.passiveCues.some((cue) => cue.entryId === 'jindou-yun' && cue.mode === 'static')).toBe(true);
    expect(second.plan.sfx).toContain('combat2-whoosh');
    await finishAttack(page);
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
    const tangBefore = before.combat!.party.find((unit) => unit.id === 'tang-sanzang')!.hp;

    const started = await startAttack(page, false);
    const finalHp = started.running.combat!.party.find((unit) => unit.id === 'tang-sanzang')!.hp;
    expect(started.actorId).toBe('tang-sanzang');
    expect(finalHp).toBeLessThan(tangBefore);
    expect(started.plan.reactions.some((r) => r.kind === 'countered')).toBe(true);
    // 规则已在点击瞬间扣血（真实状态），但演出刚开始时显示仍是旧血：
    expect(started.running.combat!.displayedHp['tang-sanzang']).toBe(tangBefore);
    expect(started.running.combat!.lastSyncView?.hp['tang-sanzang']).toBe(tangBefore);
    // 计划内每个 sync beat 都有投影：首个 sync 仍是旧血，最后一个 sync 才是反击后的血量。
    const syncBeats = started.plan.beats.filter((b) => b.channel === 'sync');
    expect(syncBeats.length).toBeGreaterThanOrEqual(2);
    expect(syncBeats.every((b) => Boolean(b.view))).toBe(true);
    expect(syncBeats[0]!.view!.hp['tang-sanzang']).toBe(tangBefore);
    expect(syncBeats[syncBeats.length - 1]!.view!.hp['tang-sanzang']).toBe(finalHp);

    // 命中帧（落空反应）之后：仍未显示反击扣血。
    await page.waitForTimeout(started.plan.hitFrame + 40);
    let mid = await snapshot(page);
    expect(mid.combat!.displayedHp['tang-sanzang']).toBe(tangBefore);

    // 反击反应时刻（约 hitFrame+210ms）之后：屏幕血量才更新为真实扣血值，且这时演出尚未结束。
    await page.waitForFunction(
      (target) => window.__XIXING__?.getSnapshot().combat?.displayedHp['tang-sanzang'] === target,
      finalHp,
      { timeout: 4000 },
    );
    mid = await snapshot(page);
    expect(mid.combat!.presentationBusy).toBe(true);
    expect(mid.combat!.displayedHp['tang-sanzang']).toBe(finalHp);

    const after = await finishAttack(page);
    expect(after.combat!.presentationBusy).toBe(false);
    expect(after.combat!.displayedHp['tang-sanzang']).toBe(finalHp);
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
