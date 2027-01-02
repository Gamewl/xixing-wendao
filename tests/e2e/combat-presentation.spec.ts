import { expect, test, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  clickButton,
  clickRect,
  collectErrors,
  expectNoErrors,
  gotoCombat,
  saveScreenshot,
  skipDefense,
  snapshot,
  startBasicAttack,
  waitForPresentationIdle,
} from './helpers';

const ANIMS = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'config/anims.json'), 'utf8')) as {
  actors: {
    party: Record<string, { name: string; attacks: Record<string, { motion: string; fx: string; sfx: string }> }>;
  };
  motions: Record<string, { windup: { duration: number }; strike: { duration: number }; recover: { duration: number } }>;
  comboTiers: { tier: number; label: string; intensity: number }[];
  degrade: {
    lowEnd: { durationScale: number; thresholds: { maxHardwareConcurrency: number; maxDeviceMemory: number; saveData: boolean } };
    reducedMotion: { minHitFrame: number };
  };
};
const ASSET_MAP = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'config/asset_map.json'), 'utf8')) as {
  fx?: Record<string, string>;
};

const FX_SETTINGS_KEY = 'xixing_wendao_fx_settings_v1';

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
      if (!c || c.presentationBusy || c.question || c.menu || c.result) return false;
      if (!c.rosterEntrance?.done) return false;
      return Boolean(c.actions.find((a) => a.kind === 'attack')?.enabled);
    },
    null,
    { timeout: 12_000 },
  );
  await page.waitForTimeout(160);
}

interface AttackCapture {
  actorId: string;
  plan: NonNullable<NonNullable<Awaited<ReturnType<typeof snapshot>>['combat']>['lastPlan']>;
}

/** 打开普攻并答对，在命中帧后截图；等待本次演出结束并返回其计划。 */
async function performAttackCapture(page: Page, testInfo: TestInfo, shotName: string): Promise<AttackCapture> {
  const { actorId, running } = await startBasicAttack(page);
  const hitFrame = running.combat!.lastPlan!.hitFrame;
  await page.waitForTimeout(hitFrame + 30);
  await saveScreenshot(page, testInfo, shotName);
  await waitForPresentationIdle(page);
  await page.waitForTimeout(150);
  const after = await snapshot(page);
  return { actorId, plan: after.combat!.lastPlan! };
}

test.describe('打斗表现体系（issue #1）', () => {
  test('p1 · 连对 1→4 段：动作/特效/音效逐档递进，命中帧同步血条与飘字', async ({ page }, testInfo) => {
    const collector = collectErrors(page);
    await forceFullPerformanceEnv(page);
    await gotoCombat(page, 17, '基础');
    await waitForPresentationIdle(page);
    let snap = await snapshot(page);
    expect(snap.combat?.presentationBusy).toBe(false);
    // V2.4 技能系统：asset_map.fx 170 → 257（+69 敌技 +1 敌方施法共享 +19 技能/形态/被动 −2 删除）。
    expect(snap.combat?.fxAssetsTotal).toBe(257);

    const seenMotions = new Set<string>();
    const seenSfx = new Set<string>();
    const expectedExternalFx = new Set<string>();
    for (let tier = 1; tier <= 4; tier += 1) {
      const { actorId, plan } = await performAttackCapture(page, testInfo, `20-attack-tier-${tier}`);
      const atk = ANIMS.actors.party[actorId]!.attacks[String(tier)]!;
      expect(plan.kind).toBe('party-action');
      expect(plan.action).toBe('attack');
      expect(plan.actorId).toBe(actorId);
      expect(plan.tier, `第 ${tier} 次连对段位`).toBe(tier);
      expect(plan.tierLabel).toBe(ANIMS.comboTiers.find((t) => t.tier === tier)!.label);
      expect(plan.mode).toBe('full');
      expect(plan.fallback).toBe(false);
      expect(plan.actorMotion).toBe(atk.motion);
      expect(plan.burstFx).toBe(atk.fx);
      expect(plan.signatureSfx).toBe(atk.sfx);
      expect(plan.sfx).toContain(atk.sfx);
      expect(plan.sfx[0]).toBe('combat2-whoosh');
      // 命中帧同一时刻：招式音 + 受击/冲击音 + 血条同步 + 飘字 + 闪白
      expect(plan.hitSfx).toEqual(expect.arrayContaining([atk.sfx, 'combat2-hurt-enemy']));
      const atHit = plan.beats.filter((b) => b.at === plan.hitFrame);
      expect(atHit.some((b) => b.channel === 'sfx' && b.sfx === atk.sfx)).toBe(true);
      expect(atHit.some((b) => b.channel === 'fx' && b.fx === atk.fx)).toBe(true);
      expect(atHit.some((b) => b.channel === 'sync')).toBe(true);
      expect(atHit.some((b) => b.channel === 'flash' && b.targetId?.startsWith('enemy-'))).toBe(true);
      if (tier === 4) {
        expect(atHit.some((b) => b.channel === 'popup' && b.tone === 'crit')).toBe(true);
      } else {
        expect(atHit.some((b) => b.channel === 'popup' && b.tone === 'damage')).toBe(true);
      }
      expect(plan.reactions.some((r) => r.kind === 'hit' || r.kind === 'critical')).toBe(true);
      // V2.3 定稿：每个 sync beat 都带投影视图（命中帧按该时刻显示，不提前显示终态）。
      expect(plan.beats.filter((b) => b.channel === 'sync').every((b) => Boolean(b.view))).toBe(true);
      expect(plan.hitFrame).toBeGreaterThan(0);
      expect(plan.duration).toBeGreaterThan(plan.hitFrame);
      if (tier === 4) {
        expect(plan.sfx).toContain('combat-crit');
        expect(plan.reactions.some((r) => r.kind === 'critical')).toBe(true);
        expect(atHit.some((b) => b.channel === 'popup' && b.tone === 'crit' && b.text?.startsWith('暴击'))).toBe(true);
      } else if (tier >= 2) {
        expect(plan.sfx).toContain('combat-combo');
      }
      seenMotions.add(plan.actorMotion!);
      seenSfx.add(atk.sfx);
      if (plan.burstFx && ASSET_MAP.fx?.[plan.burstFx]) expectedExternalFx.add(plan.burstFx);
      snap = await snapshot(page);
    }
    expect(seenMotions.size).toBe(4);
    expect(seenSfx.size).toBe(4);
    // V2.3.0 后续：外部特效图按演出实际加载，burst 使用对应素材；唐僧四段符环叠加「镇」字。
    expect(expectedExternalFx.size).toBeGreaterThan(0);
    for (const fxId of expectedExternalFx) {
      expect(snap.combat!.fxAssetsUsed, `未使用外部特效图 ${fxId}`).toContain(fxId);
    }
    expect(snap.combat!.lastFxAssetMirrored).toBe(false);
    expect(snap.combat!.fxAssetsLoaded).toBeGreaterThanOrEqual(expectedExternalFx.size);
    if (expectedExternalFx.has('fx-tang-t4')) expect(snap.combat!.fxGlyphsUsed).toContain('镇');
    // 音效分发：起手、招式、连击/暴击、受击、命中分工不同 ID
    for (const id of ['combat2-whoosh', 'combat2-hit', 'combat2-hurt-enemy', 'combat-combo', 'combat-crit']) {
      expect(snap.combat!.sfxLog, `sfxLog 缺少 ${id}`).toContain(id);
    }
    // V2.3 定稿：音效预加载先于时间轴；实际播放 trace 无 lazy 排队/迟到补播。
    expect(snap.combat!.sfxTrace.length).toBeGreaterThan(0);
    // 界面点击音（ui-*）不属于战斗演出；战斗音效一律在时间轴开始前预加载，不应出现懒加载排队。
    const combatTrace = snap.combat!.sfxTrace.filter((entry) => !entry.id.startsWith('ui-'));
    expect(combatTrace.length).toBeGreaterThan(0);
    expect(combatTrace.every((entry) => entry.lazy === false), '不应出现懒加载排队音效').toBe(true);
    const playedTrace = snap.combat!.sfxTrace.filter((entry) => entry.status === 'played');
    // V2.4（docs/22 §10）：觔斗云 firstStrike 生效，首段连对由悟空打出（原口径为唐僧 atk-tang-t1）。
    expect(playedTrace.some((entry) => entry.id === 'atk-wukong-t1' && entry.lateMs !== null && entry.lateMs < 150)).toBe(true);
    // 命中帧日志（最近 4 次普攻均记录招式签名音）
    const attackMarkers = snap.combat!.hitMarkers.slice(-4);
    expect(attackMarkers).toHaveLength(4);
    for (const marker of attackMarkers) {
      expect(marker.action).toBe('attack');
      expect(marker.sfx.length).toBeGreaterThan(0);
    }
    // 连续 4 次答对后进入敌方回合，防守判定题应在前一动作演出结束后才出现
    await page.waitForFunction(() => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return c?.presentationBusy === false && (c?.question?.kind === 'defense' || c?.phase === 'party');
    }, null, { timeout: 12_000 });
    expectNoErrors(collector);
  });

  test('p2 · Boss 入场：红孩儿专属标题/特效/入场与咆哮音效，随后可正常行动', async ({ page }, testInfo) => {
    const collector = collectErrors(page);
    await forceFullPerformanceEnv(page);
    await gotoCombat(page, 30, '基础');
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.lastPlan?.kind === 'boss-entrance', null, { timeout: 8000 });
    let snap = await snapshot(page);
    const plan = snap.combat!.lastPlan!;
    expect(plan.bossName).toBe('红孩儿');
    expect(plan.entryName).toBe('红孩儿');
    expect(plan.fallback).toBe(false);
    expect(plan.sfx).toEqual(expect.arrayContaining(['boss-honghai-er-enter', 'enemy-boss-roar']));
    expect(plan.beats.some((b) => b.channel === 'label' && b.text?.includes('红孩儿'))).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'fx')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'camera' && b.camera === 'boss')).toBe(true);
    expect(plan.duration).toBeGreaterThan(400);
    expect(snap.combat!.rosterEntrance.done).toBe(true);
    expect(snap.combat!.bossEntrance.startedAt).not.toBeNull();
    await saveScreenshot(page, testInfo, '21-boss-entrance-honghai');
    await waitForPresentationIdle(page);
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    expect(snap.combat!.presentationBusy).toBe(false);
    expect(snap.buttons['action-attack']?.enabled).toBe(true);
    expect(snap.combat!.sfxLog).toEqual(expect.arrayContaining(['boss-honghai-er-enter', 'enemy-boss-roar']));
    // V2.3.0 后续：Boss 入场使用独立特效图，并按敌方演出水平镜像。
    expect(snap.combat!.fxAssetsUsed).toContain('fx-boss-entrance-honghai');
    expect(snap.combat!.lastFxAsset).toBe('fx-boss-entrance-honghai');
    expect(snap.combat!.lastFxAssetMirrored).toBe(true);
    // V2.3 定稿：Boss 入场演出等待角色入场 tween 完成后再开始（特效不早于入场完成），入场后落位/透明度正确。
    const entranceDoneAt = snap.combat!.rosterEntrance.doneAt;
    expect(entranceDoneAt).not.toBeNull();
    expect(snap.combat!.bossEntrance.startedAt!).toBeGreaterThanOrEqual(entranceDoneAt!);
    expect(snap.combat!.lastFxTriggeredAt).not.toBeNull();
    expect(snap.combat!.lastFxTriggeredAt!).toBeGreaterThanOrEqual(entranceDoneAt!);
    const enemyCount = snap.combat!.enemies.length;
    snap.combat!.enemies.forEach((enemy, index) => {
      const baseX = 960 - ((enemyCount - 1) * 156) / 2 + index * 156;
      expect(Math.abs((enemy.x ?? 0) - baseX), `敌人 ${index} 入场后 x 应回到站位`).toBeLessThan(1);
      expect(enemy.alpha ?? 0, `敌人 ${index} 入场后应完全显现`).toBeGreaterThan(0.99);
    });
    expectNoErrors(collector);
  });

  test('p3 · 技能签名：袈裟护体 windup→burst→recover + 全队护盾反应 + 独立音效/特效', async ({ page }, testInfo) => {
    const collector = collectErrors(page);
    test.setTimeout(150_000);
    await forceFullPerformanceEnv(page);
    await gotoCombat(page, 16, '基础');
    await waitForPresentationIdle(page);
    // 第 1 回合 4 人普攻答对攒气（每次点击都用轮询+重试，避免题卷入场的动画窗口吞掉点击）
    const attackOnce = async (): Promise<void> => {
      await waitForAttackReady(page);
      let opened = false;
      for (let attempt = 0; attempt < 4 && !opened; attempt += 1) {
        await page.waitForTimeout(attempt === 0 ? 120 : 220);
        const before = await snapshot(page);
        await clickButton(page, before.buttons['action-attack']!, 0);
        try {
          await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 2_500 });
          opened = true;
        } catch {
          // 点击被入场/锁定窗口吞掉时重试
        }
      }
      expect(opened, '攻击题应打开').toBe(true);
      let answered = false;
      for (let attempt = 0; attempt < 4 && !answered; attempt += 1) {
        await page.waitForTimeout(attempt === 0 ? 200 : 280);
        const cur = await snapshot(page);
        const question = cur.combat!.question;
        if (!question) {
          answered = true;
          break;
        }
        const prevPlanId = cur.combat!.lastPlan?.id ?? null;
        const option = question.options.find((o) => o.isCorrect)!;
        await clickRect(page, option.rect, 0);
        try {
          await page.waitForFunction(
            (prev) => {
              const c = window.__XIXING__?.getSnapshot().combat;
              return Boolean(c) && ((c!.presentationBusy === true && Boolean(c!.lastPlan) && c!.lastPlan!.id !== prev) || c!.question === null || c!.result !== null);
            },
            prevPlanId,
            { timeout: 2_500 },
          );
          answered = true;
        } catch {
          // 题卷仍在入场动画时重试点击
        }
      }
      expect(answered, '普攻题应已作答').toBe(true);
      await waitForPresentationIdle(page);
      await page.waitForTimeout(160);
    };
    for (let i = 0; i < 4; i += 1) {
      await attackOnce();
    }
    // 敌方回合防守：跳过（skipDefense 内部等待按钮可用并重试）
    await page.waitForFunction(() => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return c?.presentationBusy === false && c?.question?.kind === 'defense';
    }, null, { timeout: 12_000 });
    await skipDefense(page);
    await page.waitForFunction(() => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return c?.presentationBusy === false && c?.phase === 'party' && c?.question === null && c?.activeActorId === 'tang-sanzang';
    }, null, { timeout: 12_000 });
    let snap = await snapshot(page);
    expect(snap.combat!.qi).toBeGreaterThanOrEqual(50);
    // 打开技能菜单，选择袈裟护体（点击前等待按钮/行可交互；被吞时重试）
    let menuOpen = false;
    for (let attempt = 0; attempt < 4 && !menuOpen; attempt += 1) {
      await page.waitForFunction(() => {
        const c = window.__XIXING__?.getSnapshot().combat;
        return Boolean(c) && c!.presentationBusy === false && c!.question === null && Boolean(c!.actions.find((a) => a.kind === 'skill')?.enabled);
      }, null, { timeout: 8_000 });
      await page.waitForTimeout(attempt === 0 ? 120 : 220);
      const cur = await snapshot(page);
      await clickButton(page, cur.buttons['action-skill']!, 0);
      try {
        await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.menu?.kind === 'skill', null, { timeout: 3_000 });
        menuOpen = true;
      } catch {
        // 重试
      }
    }
    expect(menuOpen, '技能菜单应打开').toBe(true);
    let questionOpen = false;
    for (let attempt = 0; attempt < 4 && !questionOpen; attempt += 1) {
      await page.waitForFunction(() => {
        const m = window.__XIXING__?.getSnapshot().combat?.menu;
        return Boolean(m?.kind === 'skill' && m.entries.some((e) => e.id === 'jiasha-huti' && e.enabled));
      }, null, { timeout: 4_000 });
      await page.waitForTimeout(attempt === 0 ? 160 : 260);
      const cur = await snapshot(page);
      const entry = cur.combat!.menu!.entries.find((e) => e.id === 'jiasha-huti')!;
      expect(entry?.enabled).toBe(true);
      await clickRect(page, entry.rect, 0);
      try {
        await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 3_000 });
        questionOpen = true;
      } catch {
        // 菜单行点击被入场动画吞掉时重试
      }
    }
    expect(questionOpen, '袈裟护体题卷应打开').toBe(true);
    let planStarted = false;
    for (let attempt = 0; attempt < 4 && !planStarted; attempt += 1) {
      await page.waitForTimeout(attempt === 0 ? 180 : 280);
      const qSnap = await snapshot(page);
      const cur = qSnap.combat!;
      if (cur.presentationBusy && cur.lastPlan?.entryId === 'jiasha-huti') {
        planStarted = true;
        break;
      }
      const question = cur.question;
      if (!question) continue;
      const prevPlanId = cur.lastPlan?.id ?? null;
      const option = question.options.find((o) => o.isCorrect)!;
      await clickRect(page, option.rect, 0);
      try {
        await page.waitForFunction(
          (prev) => {
            const c = window.__XIXING__?.getSnapshot().combat;
            return Boolean(c) && c!.presentationBusy === true && c!.lastPlan?.entryId === 'jiasha-huti' && c!.lastPlan!.id !== prev;
          },
          prevPlanId,
          { timeout: 3_500 },
        );
        planStarted = true;
      } catch {
        // 题卷入场动画期间点击未生效时重试
      }
    }
    expect(planStarted, '袈裟护体演出应开始').toBe(true);
    const running = await snapshot(page);
    const plan = running.combat!.lastPlan!;
    expect(plan.kind).toBe('party-action');
    expect(plan.action).toBe('skill');
    expect(plan.entryId).toBe('jiasha-huti');
    expect(plan.entryName).toBe('袈裟护体');
    expect(plan.mode).toBe('full');
    expect(plan.fallback).toBe(false);
    expect(plan.signatureSfx).toBe('sig-jiasha-huti');
    expect(plan.sfx).toContain('sig-jiasha-huti');
    expect(plan.sfx).toContain('combat2-cast');
    expect(plan.burstFx).toBe('fx-skill-jiasha-huti');
    // windup / burst / recover 三段 beat 齐全
    expect(plan.beats.some((b) => b.at === 0 && (b.channel === 'sfx' || b.channel === 'fx'))).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'motion' && b.phase === 'windup')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'motion' && b.phase === 'strike')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'motion' && b.phase === 'recover' && b.at > plan.hitFrame)).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-skill-jiasha-huti' && b.at === plan.hitFrame)).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-sigil-jiasha-huti' && b.at === plan.hitFrame)).toBe(true);
    // 全队护盾反应（4 名队员）
    const shieldReactions = plan.reactions.filter((r) => r.kind === 'shield');
    expect(shieldReactions).toHaveLength(4);
    // 命中帧触发招式签名音；护盾状态反应在命中帧后 80ms 起依次落到 4 名队员（同一命中帧之后的状态 beat）。
    expect(plan.hitSfx).toContain('sig-jiasha-huti');
    expect(plan.sfx).toEqual(expect.arrayContaining(['sig-jiasha-huti', 'combat2-shield']));
    expect(plan.beats.some((b) => b.channel === 'sfx' && b.sfx === 'combat2-shield' && b.at > plan.hitFrame)).toBe(true);
    expect(plan.sfx).not.toContain('combat2-hurt-ally');
    await page.waitForTimeout(plan.hitFrame + 30);
    await saveScreenshot(page, testInfo, '22-skill-jiasha-huti');
    await waitForPresentationIdle(page);
    await page.waitForTimeout(180);
    snap = await snapshot(page);
    // 逻辑结果不变：全队获得 shield 且气 −50（沿用既有规则）
    expect(snap.combat!.party.every((u) => u.statuses.includes('shield'))).toBe(true);
    expect(snap.combat!.qi).toBeGreaterThanOrEqual(0);
    expect(snap.combat!.sfxLog).toEqual(expect.arrayContaining(['sig-jiasha-huti', 'combat2-cast', 'combat2-shield']));
    expectNoErrors(collector);
  });

  test('p4 · 减弱动效：战斗内开关落盘，演出仅保留闪白/飘字/关键音效', async ({ page }, testInfo) => {
    const collector = collectErrors(page);
    await forceFullPerformanceEnv(page);
    await gotoCombat(page, 1, '基础');
    await waitForPresentationIdle(page);
    let snap = await snapshot(page);
    expect(snap.combat?.reducedMotion).toBe(false);
    expect(snap.buttons['motion-toggle']?.label).toBe('减弱动效');
    expect(snap.combat!.ambient.tweens).toBeGreaterThan(0);
    expect(snap.combat!.ambient.paused).toBe(0);
    await clickButton(page, snap.buttons['motion-toggle']!, 200);
    snap = await snapshot(page);
    expect(snap.combat?.reducedMotion).toBe(true);
    expect(snap.buttons['motion-toggle']?.label).toBe('减弱动效 · 开');
    // 减弱动效开启：已在运行的背景推近/雾带/金尘循环全部暂停。
    expect(snap.combat!.ambient.paused).toBe(snap.combat!.ambient.tweens);
    const stored = await page.evaluate((key) => window.localStorage.getItem(key), FX_SETTINGS_KEY);
    expect(stored).toBeTruthy();
    expect(JSON.parse(stored!).reducedMotion).toBe(true);

    const { running } = await startBasicAttack(page);
    const plan = running.combat!.lastPlan!;
    expect(plan.mode).toBe('reduced');
    expect(plan.reduced).toBe(true);
    expect(plan.fast).toBe(false);
    expect(plan.fallback).toBe(false);
    expect(plan.hitFrame).toBeGreaterThanOrEqual(ANIMS.degrade.reducedMotion.minHitFrame);
    expect(plan.duration).toBeLessThan(800);
    expect(plan.beats.every((b) => ['label', 'sfx', 'flash', 'popup', 'sync'].includes(b.channel))).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'motion')).toBe(false);
    expect(plan.beats.some((b) => b.channel === 'fx')).toBe(false);
    expect(plan.beats.some((b) => b.channel === 'camera')).toBe(false);
    expect(plan.beats.some((b) => b.channel === 'flash')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'popup' && b.tone === 'damage')).toBe(true);
    // 减弱动效只裁剪视觉演出；音效保留（含起手/招式/受击），保证靠听觉仍可识别招式。
    expect(plan.sfx).toContain('atk-tang-t1');
    expect(plan.sfx).toContain('combat2-hurt-enemy');
    expect(plan.sfx).toContain('combat2-hit');
    await page.waitForTimeout(plan.hitFrame + 30);
    await saveScreenshot(page, testInfo, '23-reduced-motion');
    await waitForPresentationIdle(page);
    // 关闭减弱动效：环境层 tween 恢复运行（不是永久丢失）。
    await clickButton(page, snap.buttons['motion-toggle']!, 200);
    snap = await snapshot(page);
    expect(snap.combat?.reducedMotion).toBe(false);
    expect(snap.combat!.ambient.paused).toBe(0);
    expectNoErrors(collector);
  });

  test('p5 · 系统 prefers-reduced-motion 自动跟随（未手动设置时）', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await forceFullPerformanceEnv(page);
    const collector = collectErrors(page);
    const snap = await gotoCombat(page, 1, '基础');
    expect(snap.combat?.reducedMotion).toBe(true);
    expect(snap.combat?.lowEnd).toBe(false);
    expect(snap.buttons['motion-toggle']?.label).toBe('减弱动效 · 开');
    // 初始即为减弱动效：环境循环已创建但全部暂停；关闭后可恢复。
    expect(snap.combat!.ambient.tweens).toBeGreaterThan(0);
    expect(snap.combat!.ambient.paused).toBe(snap.combat!.ambient.tweens);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.presentationBusy === false, null, { timeout: 8000 });
    await clickButton(page, snap.buttons['motion-toggle']!, 220);
    let resumed = await snapshot(page);
    expect(resumed.combat?.reducedMotion).toBe(false);
    expect(resumed.combat!.ambient.paused).toBe(0);
    await clickButton(page, resumed.buttons['motion-toggle']!, 220);
    resumed = await snapshot(page);
    expect(resumed.combat?.reducedMotion).toBe(true);
    expect(resumed.combat!.ambient.paused).toBe(resumed.combat!.ambient.tweens);
    expectNoErrors(collector);
  });

  test('p6 · 低端机模拟：自动降级但保留动作/特效/签名音，关闭镜头与残影，无报错', async ({ page }, testInfo) => {
    await page.addInitScript(
      ({ hw, mem }) => {
        Object.defineProperty(navigator, 'hardwareConcurrency', { configurable: true, get: () => hw });
        Object.defineProperty(navigator, 'deviceMemory', { configurable: true, get: () => mem });
      },
      { hw: ANIMS.degrade.lowEnd.thresholds.maxHardwareConcurrency, mem: ANIMS.degrade.lowEnd.thresholds.maxDeviceMemory },
    );
    const collector = collectErrors(page);
    await gotoCombat(page, 17, '基础');
    await waitForPresentationIdle(page);
    let snap = await snapshot(page);
    expect(snap.combat?.lowEnd).toBe(true);
    expect(snap.combat?.reducedMotion).toBe(false);
    const { actorId, plan } = await performAttackCapture(page, testInfo, '24-low-end');
    expect(plan.lowEnd).toBe(true);
    expect(plan.mode).toBe('full');
    expect(plan.fallback).toBe(false);
    expect(plan.beats.some((b) => b.channel === 'camera')).toBe(false);
    expect(plan.beats.some((b) => b.channel === 'motion')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'fx')).toBe(true);
    expect(plan.sfx).toContain(plan.signatureSfx);
    // V2.3 定稿：lowEnd.durationScale 实际生效（hitFrame 与动作/特效时长按 0.9 缩放）。
    const lowScale = ANIMS.degrade.lowEnd.durationScale;
    const lowMotion = ANIMS.motions[plan.actorMotion!]!;
    expect(plan.hitFrame).toBe(Math.round(lowMotion.windup.duration * lowScale));
    expect(plan.beats.find((b) => b.channel === 'motion' && b.phase === 'windup')?.duration).toBe(Math.round(lowMotion.windup.duration * lowScale));
    expect(plan.beats.find((b) => b.channel === 'motion' && b.phase === 'strike')?.duration).toBe(Math.round(lowMotion.strike.duration * lowScale));
    // V2.4（docs/22 §10）：觔斗云 firstStrike 生效，首动为悟空（原口径唐僧先动已随技能系统接线更新）；
    // 悟空 motion 配置 afterimages>0，低端机下仍不得生成残影；静态被动身份提示仍保留。
    expect(actorId).toBe('sun-wukong');
    expect(plan.passiveCues.some((cue) => cue.entryId === 'jindou-yun' && cue.mode === 'static')).toBe(true);
    snap = await snapshot(page);
    expect(snap.combat?.presentationBusy).toBe(false);
    expect(snap.combat?.afterimages.spawned).toBe(0);
    // 下一位白龙马（motion 配置 afterimages>0）在低端机下同样不得生成残影。
    const second = await performAttackCapture(page, testInfo, '24b-low-end-bailongma');
    expect(second.actorId).toBe('bailongma');
    expect(second.plan.lowEnd).toBe(true);
    snap = await snapshot(page);
    expect(snap.combat?.afterimages.spawned).toBe(0);
    expectNoErrors(collector);
  });

  test('p7 · 快速战斗跳过全部演出：仅保留关键音效，逻辑结果不变', async ({ page }, testInfo) => {
    await forceFullPerformanceEnv(page);
    const collector = collectErrors(page);
    let snap = await gotoCombat(page, 8, '基础');
    await waitForPresentationIdle(page);
    await clickButton(page, snap.buttons['fast-toggle']!, 180);
    snap = await snapshot(page);
    expect(snap.combat?.fastCombat).toBe(true);
    expect(snap.combat!.ambient.paused).toBe(snap.combat!.ambient.tweens);
    const { running } = await startBasicAttack(page, { fast: true });
    snap = running;
    const plan = snap.combat!.lastPlan!;
    expect(plan.mode).toBe('fast');
    expect(plan.fast).toBe(true);
    expect(plan.beats).toHaveLength(0);
    expect(plan.duration).toBe(0);
    expect(plan.fallback).toBe(false);
    expect(plan.sfx.length).toBeGreaterThan(0);
    const allowed = ['combat2-hit', 'combat2-hurt-ally', 'combat2-hurt-enemy', 'combat2-death-enemy', 'combat2-death-ally', 'combat2-captured', 'sys-victory', 'sys-fail'];
    expect(plan.sfx.every((id) => allowed.includes(id))).toBe(true);
    expect(plan.sfx).not.toContain('combat2-whoosh');
    expect(plan.sfx).not.toContain('atk-tang-t1');
    expect(plan.hitSfx).toEqual(expect.arrayContaining(['combat2-hit', 'combat2-hurt-enemy']));
    expect(snap.combat!.afterimages.spawned).toBe(0);
    expect(snap.combat!.sfxTrace.filter((entry) => !entry.id.startsWith('ui-')).every((entry) => entry.lazy === false)).toBe(true);
    await saveScreenshot(page, testInfo, '25-fast-mode');
    expectNoErrors(collector);
  });

  test('p8 · 防守分支：主动防御特效落在己方，跳过显示「放弃防守」并与答错区分', async ({ page }) => {
    const collector = collectErrors(page);
    test.setTimeout(150_000);
    await forceFullPerformanceEnv(page);

    const defendAndReachDefenseQuestion = async (): Promise<NonNullable<NonNullable<Awaited<ReturnType<typeof snapshot>>['combat']>['lastPlan']>> => {
      // 等待战斗可交互：入场完成、无演出/题卷/菜单、防御按钮可用（本机慢时入场 tween 会吞掉过早点击）。
      await page.waitForFunction(
        () => {
          const c = window.__XIXING__?.getSnapshot().combat;
          if (!c || c.presentationBusy || !c.rosterEntrance?.done) return false;
          if (c.question || c.menu || c.result) return false;
          return Boolean(c.actions.find((action) => action.kind === 'defend')?.enabled);
        },
        null,
        { timeout: 12_000 },
      );
      let questionOpen = false;
      for (let attempt = 0; attempt < 4 && !questionOpen; attempt += 1) {
        await page.waitForTimeout(attempt === 0 ? 140 : 240);
        const before = await snapshot(page);
        const defendAction = before.combat!.actions.find((action) => action.kind === 'defend');
        expect(defendAction?.enabled, '防御行动应可用').toBe(true);
        await clickRect(page, defendAction!.rect, 0);
        try {
          await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question?.kind === 'action', null, { timeout: 2_500 });
          questionOpen = true;
        } catch {
          // 点击落在入场/动画窗口时重试
        }
      }
      expect(questionOpen, '防御行动题卷应打开').toBe(true);
      let plan: NonNullable<NonNullable<Awaited<ReturnType<typeof snapshot>>['combat']>['lastPlan']> | null = null;
      let running: Awaited<ReturnType<typeof snapshot>> | null = null;
      for (let attempt = 0; attempt < 4 && !plan; attempt += 1) {
        await page.waitForTimeout(attempt === 0 ? 190 : 280);
        const cur = await snapshot(page);
        const c = cur.combat!;
        if (c.presentationBusy && c.lastPlan?.action === 'defend') {
          plan = c.lastPlan;
          running = cur;
          break;
        }
        const qSnap = cur.combat!.question;
        if (!qSnap) continue;
        const prevPlanId = cur.combat!.lastPlan?.id ?? null;
        const right = qSnap.options.find((option) => option.isCorrect)!;
        await clickRect(page, right.rect, 0);
        try {
          await page.waitForFunction(
            (prev) => {
              const cc = window.__XIXING__?.getSnapshot().combat;
              return Boolean(cc) && cc!.presentationBusy === true && cc!.lastPlan?.action === 'defend' && cc!.lastPlan!.id !== prev;
            },
            prevPlanId,
            { timeout: 3_500 },
          );
          running = await snapshot(page);
          plan = running.combat!.lastPlan!;
        } catch {
          // 题卷入场动画期间点击未生效时重试
        }
      }
      expect(plan, '防御演出应开始').toBeTruthy();
      expect(running).toBeTruthy();
      expect(plan!.kind).toBe('party-action');
      expect(plan!.action).toBe('defend');
      expect(plan!.actorId).toBe('tang-sanzang');
      // 主动防御的护身特效、镜头都锚在施术者唐僧身上，不能落到敌人身上。
      const defendFx = plan!.beats.filter((b) => b.channel === 'fx' && b.fx === 'fx-defend-aura');
      expect(defendFx.length).toBeGreaterThan(0);
      expect(defendFx.every((b) => b.actorId === 'tang-sanzang' || b.targetId === 'tang-sanzang')).toBe(true);
      const enemyIds = new Set(running!.combat!.enemies.map((enemy) => enemy.id));
      expect(plan!.beats.some((b) => (b.channel === 'fx' || b.channel === 'camera') && Boolean(b.targetId) && enemyIds.has(b.targetId!))).toBe(false);
      // 防御成功（答对）后进入敌方回合并出现防守判定题。
      await waitForPresentationIdle(page);
      await page.waitForFunction(
        () => {
          const c = window.__XIXING__?.getSnapshot().combat;
          return Boolean(c) && c!.presentationBusy === false && c!.question?.kind === 'defense';
        },
        null,
        { timeout: 12_000 },
      );
      return plan!;
    };

    const answerDefense = async (mode: 'skip' | 'wrong'): Promise<NonNullable<NonNullable<Awaited<ReturnType<typeof snapshot>>['combat']>['lastPlan']>> => {
      let plan: NonNullable<NonNullable<Awaited<ReturnType<typeof snapshot>>['combat']>['lastPlan']> | null = null;
      for (let attempt = 0; attempt < 4 && !plan; attempt += 1) {
        await page.waitForFunction(
          () => {
            const c = window.__XIXING__?.getSnapshot().combat;
            return Boolean(c) && c!.presentationBusy === false && c!.question?.kind === 'defense';
          },
          null,
          { timeout: 12_000 },
        );
        await page.waitForTimeout(attempt === 0 ? 200 : 320);
        const before = await snapshot(page);
        const q = before.combat!.question!;
        const prevPlanId = before.combat!.lastPlan?.id ?? null;
        if (mode === 'skip') {
          const skip = before.combat!.skipButton!;
          expect(skip?.enabled, '跳过防守按钮应可用').toBe(true);
          await clickButton(page, skip, 0);
        } else {
          const wrong = q.options.find((option) => !option.isCorrect)!;
          expect(wrong, '应有错误选项可点').toBeTruthy();
          await clickRect(page, wrong.rect, 0);
        }
        try {
          await page.waitForFunction(
            (prev) => {
              const c = window.__XIXING__?.getSnapshot().combat;
              return Boolean(c) && c!.presentationBusy === true && Boolean(c!.lastPlan) && c!.lastPlan!.id !== prev;
            },
            prevPlanId,
            { timeout: 3_500 },
          );
          const snapAfter = await snapshot(page);
          plan = snapAfter.combat!.lastPlan!;
        } catch {
          // 题卷入场动画期间点击未生效时重试
        }
      }
      expect(plan, '防守判定应产生新演出').toBeTruthy();
      await waitForPresentationIdle(page);
      return plan!;
    };

    // 第一场：防守判定选“跳过”
    await gotoCombat(page, 1, '基础');
    await defendAndReachDefenseQuestion();
    const skippedPlan = await answerDefense('skip');
    expect(['enemy-action', 'enemy-skill']).toContain(skippedPlan.kind);
    expect(skippedPlan.reactions.some((r) => r.kind === 'hit')).toBe(true);
    expect(skippedPlan.sfx).toContain('combat2-miss');
    expect(skippedPlan.beats.some((b) => b.channel === 'label' && b.text === '放弃防守')).toBe(true);

    // 第二场：同一关、同一路线，防守判定答错 → 硬受击，但没有“放弃防守”标签与 miss 音。
    await gotoCombat(page, 1, '基础');
    await defendAndReachDefenseQuestion();
    const wrongPlan = await answerDefense('wrong');
    expect(['enemy-action', 'enemy-skill']).toContain(wrongPlan.kind);
    expect(wrongPlan.reactions.some((r) => r.kind === 'hit')).toBe(true);
    expect(wrongPlan.sfx).not.toContain('combat2-miss');
    expect(wrongPlan.beats.some((b) => b.channel === 'label' && b.text === '放弃防守')).toBe(false);
    expectNoErrors(collector);
  });
});
