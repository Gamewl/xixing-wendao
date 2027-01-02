import { expect, test, type Page } from '@playwright/test';
import type { DebugCombatPlan, DebugCombatPlanBeat, DebugCombatPopup, DebugCombatQuestion, DebugSnapshot, Rect } from '../../src/app/debug';
import {
  chooseCombatOption,
  clickButton,
  clickRect,
  collectErrors,
  expectNoErrors,
  gotoCombat,
  saveScreenshot,
  skipDefense,
  snapshot,
} from './helpers';
import { makeSaveV4, seedSave } from './presets';

/**
 * V2.4.1「战斗图标 + 附加效果演出」E2E（i1–i9）：
 * - i1 行动栏 7 图标 + 技能菜单（4 行：口诵三技 + 袈裟护体）/技能题卷 headerIcon；无附加效果条目无 extra 演出；
 * - i2 宝物菜单：3 行真图徽章/glyph/稀有度/次数 + 主/附加胶囊 + 安全区；
 * - i3 火尖枪：headerIcon 宝物 + 题卷 textFit；附加灼烧 cue/label beat/popup 增强/fx-burn-flames/持久 burn 徽章；
 * - i4 阴阳二气瓶：附加火伤独立延迟反应（hitFrame+220、附加火伤 -N、fx-burn-flames、combat2-burn/hit/hurt）+ 定身徽章；
 * - i5 蟠龙拐杖：附加护法 cue（targetIds=施放者）/guard 反应/护法 2 回合飘字/guard 徽章；
 * - i6 神通菜单 2 行（臂/法）+ 法天象地：headerIcon 神通 + 附加护盾 cue + attackUp/shield 徽章；
 * - i7 减弱动效：静态提示卡（1500ms）、plan.mode=reduced、持久 burn 徽章；
 * - i8 快速战斗：plan.mode=fast、extraCuesShown=0、伤害与 burn 徽章仍生效；
 * - i9 无素材：宝物菜单回退印章字（火/蟠/阴，iconUsesArt=false）、chips 仍在、题卷头部图标仍可用。
 *
 * 存档：seed 已通 1–10 难（Lv.5），进入第 11 难基础（黑熊精单敌；我方 3 人：唐僧/悟空/白龙马）。
 * 携带 3 件：火尖枪（fine，附加灼烧）、蟠龙拐杖（fine，附加护法）、阴阳二气瓶（legendary，附加火伤）。
 * 时序：作答 → 200ms 盖章 → 演出；cue 用 waitForFunction 轮询（不用固定短 sleep），
 *       普通/减弱 cue 停留 1750ms/1500ms，快速战斗不显示（extraCuesShown=0）。
 */

const FIRE = 'huojian-qiang';
const PANLONG = 'panlong-guaizhang';
const YINYANG = 'yinyang-erqi-ping';
const CARRY = [FIRE, PANLONG, YINYANG];
const ENEMY_NAME = '黑熊精';
/** 第 2 回合队首（第 1 回合首动为悟空·觔斗云 firstStrike；第 2 回合从队首唐僧开始）。 */
const ACTOR = 'tang-sanzang';
const WUKONG = 'sun-wukong';
/** 第 1 回合首动悟空之后的下一位行动者（party 顺序：唐僧 → 孙悟空 → 白龙马）。 */
const NEXT_AFTER_WUKONG = 'bailongma';
const FIXED_PANEL: Rect = { x: 640, y: 405, width: 600, height: 550 };

/** 携带 3 件宝物（loadout 顺序 火尖枪→蟠龙拐杖→阴阳二气瓶）的 v4 档；默认已通 1–10 难。 */
function carriedSave(nanCount = 10): Record<string, unknown> {
  return makeSaveV4({ nanCount, treasures: { owned: CARRY, loadout: CARRY } });
}

// ---------------------------------------------------------------------------
// 通用 helper
// ---------------------------------------------------------------------------

function expectInSafeFrame(rect: Rect, label: string, margin = 24): void {
  expect(rect.width, `${label} 宽应为正`).toBeGreaterThan(0);
  expect(rect.height, `${label} 高应为正`).toBeGreaterThan(0);
  expect(rect.x - rect.width / 2, `${label} 左越出安全区`).toBeGreaterThanOrEqual(margin);
  expect(rect.x + rect.width / 2, `${label} 右越出安全区`).toBeLessThanOrEqual(1280 - margin);
  expect(rect.y - rect.height / 2, `${label} 上越出安全区`).toBeGreaterThanOrEqual(margin);
  expect(rect.y + rect.height / 2, `${label} 下越出安全区`).toBeLessThanOrEqual(720 - margin);
}

function expectWithin(inner: Rect, outer: Rect, label: string, margin = 6): void {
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

/** 等待下一行动者/敌方防守题就绪（不要求 question 一定为 null：最后一位行动者后会直接出防守题）。 */
async function settleAfter(page: Page): Promise<DebugSnapshot> {
  await page.waitForFunction(
    () => {
      const c = window.__XIXING__?.getSnapshot().combat;
      if (!c || c.presentationBusy || c.menu || c.result) return false;
      if (c.phase === 'enemy') return c.question === null || c.question.kind === 'defense';
      if (c.question) return false;
      return Boolean(c.actions.find((a) => a.kind === 'attack')?.enabled);
    },
    null,
    { timeout: 16_000 },
  );
  await page.waitForTimeout(180);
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
  await page.waitForTimeout(150);
  return snapshot(page);
}

async function openAttackQuestion(page: Page): Promise<DebugSnapshot> {
  const before = await waitCombatReady(page);
  expect(before.combat!.actions.find((a) => a.kind === 'attack')!.enabled, '普攻应可用').toBe(true);
  await clickButton(page, before.buttons['action-attack']!, 160);
  await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 9000 });
  await page.waitForTimeout(140);
  return snapshot(page);
}

async function openMenu(page: Page, kind: 'skill' | 'artifact' | 'divine' | 'item'): Promise<DebugSnapshot> {
  await waitCombatReady(page);
  const snap = await snapshot(page);
  expect(snap.combat!.actions.find((a) => a.kind === kind)?.enabled, `${kind} 行动应可用`).toBe(true);
  await clickButton(page, snap.buttons[`action-${kind}`]!, 200);
  await page.waitForFunction(
    (k) => {
      const m = window.__XIXING__?.getSnapshot().combat?.menu;
      return Boolean(m) && m!.kind === k;
    },
    kind,
    { timeout: 9000 },
  );
  await page.waitForTimeout(200);
  return snapshot(page);
}

/** 宝物菜单真图徽章是异步加载的（加载完成后会重建菜单）；等待 3 行都 iconUsesArt=true。 */
async function waitArtifactIcons(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const s = await snapshot(page);
        const m = s.combat?.menu;
        return Boolean(m && m.kind === 'artifact' && m.entries.length === CARRY.length && m.entries.every((e) => e.iconUsesArt === true));
      },
      { timeout: 12_000, message: '宝物真图徽章应加载完成（iconUsesArt=true）' },
    )
    .toBe(true);
  await page.waitForTimeout(140);
}

async function chooseEntry(page: Page, entryId: string): Promise<DebugSnapshot> {
  const snap = await snapshot(page);
  const entry = snap.combat!.menu?.entries.find((e) => e.id === entryId);
  expect(entry, `菜单应列出 ${entryId}`).toBeTruthy();
  expect(entry!.enabled, `${entryId} 应可点`).toBe(true);
  await clickButton(page, snap.buttons[`menu-${entryId}`]!, 200);
  await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 9000 });
  await page.waitForTimeout(160);
  return snapshot(page);
}

/** 点正确选项并等到本次演出计划开始（presentationBusy=true 且 lastPlan 更新），返回运行中的计划与快照。 */
async function answerAndGetRunningPlan(
  page: Page,
  entryId: string,
): Promise<{ plan: DebugCombatPlan; snap: DebugSnapshot }> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const cur = await snapshot(page);
    const c = cur.combat!;
    if (c.presentationBusy && c.lastPlan && c.lastPlan.entryId === entryId) {
      return { plan: c.lastPlan, snap: cur };
    }
    const q = c.question;
    expect(q, '应有判定题').toBeTruthy();
    const prevPlanId = c.lastPlan?.id ?? null;
    // 题卷打开有入场动画窗口；稍等后再取一次快照，保证点击坐标与可交互状态已稳定。
    await page.waitForTimeout(attempt === 0 ? 150 : 260);
    const settled = await snapshot(page);
    const settledQ = settled.combat!.question;
    if (!settledQ) continue;
    const correct = settledQ.options.find((o) => o.isCorrect)!;
    expect(correct, '应有正确选项').toBeTruthy();
    await clickRect(page, correct.rect, 0);
    try {
      await page.waitForFunction(
        ({ prev, id }) => {
          const cc = window.__XIXING__?.getSnapshot().combat;
          return (
            Boolean(cc) &&
            cc!.presentationBusy === true &&
            Boolean(cc!.lastPlan) &&
            cc!.lastPlan!.id !== prev &&
            cc!.lastPlan!.entryId === id
          );
        },
        { prev: prevPlanId, id: entryId },
        { timeout: 4_000 },
      );
      const snap = await snapshot(page);
      expect(snap.combat!.lastPlan, '演出计划应已写入').toBeTruthy();
      expect(snap.combat!.lastPlan!.entryId, `本次演出应为 ${entryId}`).toBe(entryId);
      return { plan: snap.combat!.lastPlan!, snap };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`未能进入演出：${entryId}`);
}

/** 等待指定飘字出现（轮询快照，替代固定 sleep，避免命中帧时序差异）。 */
async function waitPopup(
  page: Page,
  match: (popups: DebugCombatPopup[]) => boolean,
  label: string,
): Promise<DebugSnapshot> {
  await expect
    .poll(
      async () => {
        const s = await snapshot(page);
        const popups = s.combat?.popups ?? [];
        return match(popups);
      },
      { timeout: 9_000, message: `应出现飘字：${label}` },
    )
    .toBe(true);
  return snapshot(page);
}

/** 等待指定附加效果提示卡可见（轮询，不固定 sleep）。 */
async function waitCue(page: Page, label: string): Promise<DebugSnapshot> {
  await page.waitForFunction(
    (want) => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return Boolean(c?.extraCue && c.extraCue.visible && c.extraCue.label === want);
    },
    label,
    { timeout: 9000 },
  );
  return snapshot(page);
}

/** 等待指定提示卡淡出/结束（visible=false）。 */
async function waitCueHidden(page: Page, label: string): Promise<DebugSnapshot> {
  await page.waitForFunction(
    (want) => {
      const c = window.__XIXING__?.getSnapshot().combat;
      return Boolean(c?.extraCue) && c!.extraCue!.label === want && c!.extraCue!.visible === false;
    },
    label,
    { timeout: 8000 },
  );
  await page.waitForTimeout(140);
  return snapshot(page);
}

function enemyOf(snap: DebugSnapshot, name = ENEMY_NAME) {
  const enemy = snap.combat!.enemies.find((e) => e.name === name);
  expect(enemy, `应存在敌人 ${name}`).toBeTruthy();
  return enemy!;
}

function partyOf(snap: DebugSnapshot, id: string) {
  const unit = snap.combat!.party.find((u) => u.id === id);
  expect(unit, `应存在队员 ${id}`).toBeTruthy();
  return unit!;
}

/** 题卷固定几何 + textFit 渲染贴合 + 选项在卷内（V2.4.1 头部图标不得挤坏头部文本）。 */
function assertQuestionBase(q: DebugCombatQuestion, label: string): void {
  expect(q.panelRect, `${label} 固定题卷几何`).toEqual(FIXED_PANEL);
  expect(q.textFit.overflow, `${label} textFit.overflow 应为 false`).toBe(false);
  for (const [key, box] of [
    ['stem', q.textFit.stem],
    ['header', q.textFit.header],
    ['help', q.textFit.help],
  ] as const) {
    expect(box.ok, `${label} ${key} 渲染块应贴合`).toBe(true);
  }
  expect(q.textFit.options).toHaveLength(q.options.length);
  for (const option of q.options) {
    expectInSafeFrame(option.rect, `${label} 选项 ${option.displayKey}`);
    expectWithin(option.rect, q.panelRect, `${label} 选项 ${option.displayKey}`);
    const fit = q.textFit.options.find((entry) => entry.key === option.displayKey);
    expect(fit, `${label} 选项 ${option.displayKey} 应有 textFit`).toBeTruthy();
    expect(fit!.ok, `${label} 选项 ${option.displayKey} 应贴合卡片`).toBe(true);
    expect(fit!.top).toBeGreaterThanOrEqual(fit!.cardTop + 4 - 0.02);
    expect(fit!.bottom).toBeLessThanOrEqual(fit!.cardBottom - 4 + 0.02);
  }
}

function extraLabelBeats(plan: DebugCombatPlan): DebugCombatPlanBeat[] {
  return plan.beats.filter((b) => b.channel === 'label' && b.source === 'extra');
}

/**
 * 物理伤害（issue #5 §5.2 属性公式，与引擎 computeDamage/enemyHitDamage 同口径）：
 * max(1, round(ATK × power × comboMult × (1 − r物)))，r物 = min(0.75, DEF / (DEF + 120 + 10×等级))。
 * 宝物主效果与附加伤害按首答（combo=1）、无攻击增减益/破防结算，伤害与队伍人数、敌方最大气血无关。
 */
function expectedPhysicalDamage(
  actor: { atk: number },
  target: { def: number; level: number },
  power: number,
  comboMult = 1,
): number {
  const k = 120 + 10 * target.level;
  const def = Math.max(0, target.def);
  const r = def <= 0 ? 0 : Math.min(0.75, def / (def + k));
  return Math.max(1, Math.round(actor.atk * power * comboMult * (1 - r)));
}

interface PopupView {
  text: string;
  tone: string;
  reaction: string | null;
  targetId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  at: number;
  until: number;
}

/**
 * V2.4.1 飘字避让断言（防「袈裟护体 4 人护盾 1 回合叠成一排」「法天象地双状态/阴阳定身+附加火伤同点重叠」回归）：
 * - 所有存活飘字收在 24px 安全画框内（24..1256 / 24..696）；
 * - 任意两枚飘字矩形至少相隔 4px（与 choosePopupY 的 gap 口径一致）。
 */
function expectPopupsClean(popups: readonly PopupView[], label: string): void {
  for (const p of popups) {
    expect(p.width, `${label} 飘字「${p.text}」宽应为正`).toBeGreaterThan(0);
    expect(p.height, `${label} 飘字「${p.text}」高应为正`).toBeGreaterThan(0);
    expect(p.x - p.width / 2, `${label} 飘字「${p.text}」左越出安全区`).toBeGreaterThanOrEqual(24);
    expect(p.x + p.width / 2, `${label} 飘字「${p.text}」右越出安全区`).toBeLessThanOrEqual(1256);
    expect(p.y - p.height / 2, `${label} 飘字「${p.text}」上越出安全区`).toBeGreaterThanOrEqual(24);
    expect(p.y + p.height / 2, `${label} 飘字「${p.text}」下越出安全区`).toBeLessThanOrEqual(696);
  }
  for (let i = 0; i < popups.length; i += 1) {
    for (let j = i + 1; j < popups.length; j += 1) {
      const a = popups[i]!;
      const b = popups[j]!;
      const separated =
        a.x + a.width / 2 + 4 <= b.x - b.width / 2 ||
        b.x + b.width / 2 + 4 <= a.x - a.width / 2 ||
        a.y + a.height / 2 + 4 <= b.y - b.height / 2 ||
        b.y + b.height / 2 + 4 <= a.y - a.height / 2;
      expect(
        separated,
        `${label} 飘字「${a.text}」(target=${a.targetId}) 与「${b.text}」(target=${b.targetId}) 重叠或间距不足 4px：` +
          `a={x:${a.x},y:${a.y},w:${a.width},h:${a.height}} b={x:${b.x},y:${b.y},w:${b.width},h:${b.height}}`,
      ).toBe(true);
    }
  }
}

/** 打开第 11 难基础（黑熊精单敌，我方 3 人），等待入场/可操作。 */
async function enterNan11(page: Page, save: Record<string, unknown>): Promise<DebugSnapshot> {
  await seedSave(page, save);
  await gotoCombat(page, 11, '基础');
  return waitCombatReady(page);
}

// ===========================================================================
// i1 · 行动栏 7 图标 + 技能菜单 + 技能题卷头部图标
// ===========================================================================

test.describe('V2.4.1 战斗图标与附加效果演出（E2E）', () => {
  test('i1 · 行动栏 7 图标（rect 不变）+ 技能菜单袈裟护体（iconKind/glyph/主胶囊）+ 4 人「护盾 1 回合」飘字不重叠 + 技能题卷 headerIcon；无附加效果无 extra 演出', async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const collector = collectErrors(page);
    // 第 16 难基础（沙僧单敌；我方 4 人：唐僧/悟空/白龙马/猪八戒）——同时覆盖 4 人全队护盾飘字避让（曾叠成一排的回归点）。
    await seedSave(page, carriedSave(15));
    await gotoCombat(page, 16, '基础');
    let snap = await waitCombatReady(page);
    const kinds = ['attack', 'skill', 'artifact', 'divine', 'item', 'defend', 'flee'] as const;
    expect(snap.combat!.actions.map((a) => a.kind)).toEqual([...kinds]);
    expect(snap.combat!.party.map((u) => u.name)).toEqual(['唐僧', '孙悟空', '白龙马', '猪八戒']);
    expect(snap.combat!.enemies.map((e) => e.name)).toEqual(['沙僧']);
    // 7 个行动按钮均有小图标；rect 与旧布局一致（x=103+i*176, y=668, 158×52），在安全区。
    kinds.forEach((kind, index) => {
      const action = snap.combat!.actions[index]!;
      const btn = snap.buttons[`action-${kind}`]!;
      expect(action.icon, `actions[${kind}].icon`).toBe(kind);
      expect(btn.icon, `buttons[action-${kind}].icon`).toBe(kind);
      expect(btn.label).toBe(action.label);
      expect(btn).toMatchObject({ x: 103 + index * 176, y: 668, width: 158, height: 52 });
      expectInSafeFrame(btn, `action-${kind}`);
      expect(btn.enabled).toBe(action.enabled);
    });
    // 携带 3 件宝物：宝物按钮可用且无 hint；其余按钮按各自条件可用。
    expect(snap.buttons['action-artifact']).toMatchObject({ label: '宝物', enabled: true, icon: 'artifact' });
    expect(snap.combat!.actions.find((a) => a.kind === 'artifact')!.hint).toBeUndefined();
    await saveScreenshot(page, testInfo, 'v241-01-action-icons');

    // 第 1 回合：4 人普攻全对；攻击题头部无条目图标。
    for (let i = 0; i < 4; i += 1) {
      snap = await openAttackQuestion(page);
      const q = snap.combat!.question!;
      expect(q.kind).toBe('action');
      expect(q.header).toContain('攻击');
      expect(q.headerIcon ?? null, '攻击题不应有 headerIcon').toBeNull();
      assertQuestionBase(q, `攻击题 #${i + 1}`);
      await chooseCombatOption(page, true);
      await settleAfter(page);
    }
    // 敌方回合：防守题（无 headerIcon）→ 跳过；回到第 2 回合唐僧（气≥50）。
    snap = await waitDefenseQuestion(page);
    expect(snap.combat!.question!.headerIcon ?? null, '防守题不应有 headerIcon').toBeNull();
    await skipDefense(page);
    snap = await settleAfter(page);
    expect(snap.combat!.phase).toBe('party');
    expect(snap.combat!.round).toBe(2);
    expect(snap.combat!.activeActorId).toBe(ACTOR);
    expect(snap.combat!.qi).toBe(100);

    // 技能菜单：V2.4.2 唐僧有 4 条主动技（口诵三技 + 袈裟护体）；袈裟图标（印章字「袈」）+ 主效果胶囊（护盾）。
    snap = await openMenu(page, 'skill');
    const menu = snap.combat!.menu!;
    expect(menu.kind).toBe('skill');
    expect(menu.title).toBe('技能');
    expect(menu.entries.map((e) => e.id)).toEqual(['jinguzhou', 'duoxin-jing', 'duwang-zhenyan', 'jiasha-huti']);
    expect(menu.entries.map((e) => e.label)).toEqual(['定心真言·紧箍儿咒', '诵《多心经》', '度亡真言', '袈裟护体']);
    expect(menu.entries.map((e) => e.group)).toEqual(['口诵', '口诵', '口诵', '装备护持']);
    const expectedGlyphs: Record<string, { glyph: string; tone: string }> = {
      jinguzhou: { glyph: '箍', tone: 'gold' },
      'duoxin-jing': { glyph: '经', tone: 'azure' },
      'duwang-zhenyan': { glyph: '度', tone: 'gold' },
      'jiasha-huti': { glyph: '袈', tone: 'gold' },
    };
    for (const row of menu.entries) {
      expect(row, `技能行 ${row.id}`).toMatchObject({
        enabled: true,
        iconKind: 'skill',
        iconGlyph: expectedGlyphs[row.id]!.glyph,
        iconUsesArt: false,
        iconTone: expectedGlyphs[row.id]!.tone,
      });
      expect(row.effectChips, `${row.id} 主效果胶囊`).toHaveLength(1);
      expect(row.effectChips![0]!.key).toBe('main');
      expect(row.effectChips![0]!.text.startsWith('主：')).toBe(true);
      expectInSafeFrame(row.rect, `技能菜单行 ${row.id}`);
      expect(row.rect.x).toBe(640);
      expect(row.rect.width).toBe(620);
      expectInSafeFrame(snap.buttons[`menu-${row.id}`]!, `技能菜单行按钮 ${row.id}`);
    }
    const entry = menu.entries.find((e) => e.id === 'jiasha-huti')!;
    expect(entry).toMatchObject({
      id: 'jiasha-huti',
      label: '袈裟护体',
      enabled: true,
      iconKind: 'skill',
      iconGlyph: '袈',
      iconUsesArt: false,
      iconTone: 'gold',
    });
    expect(entry.sub, '旧 sub 文案保留').toContain('气 50');
    expect(entry.effectChips).toHaveLength(1);
    expect(entry.effectChips![0]!.key).toBe('main');
    expect(entry.effectChips![0]!.text.startsWith('主：')).toBe(true);
    expect(entry.effectChips![0]!.text).toContain('护盾');
    expectInSafeFrame(snap.buttons['menu-close']!, '技能菜单返回');
    expect(snap.combat!.actions.every((a) => a.enabled === false), '菜单打开时行动按钮禁用').toBe(true);
    expect(snap.combat!.activeActorId).toBeNull();
    await saveScreenshot(page, testInfo, 'v241-03-skill-menu');

    // 选袈裟护体 → 技能题卷：headerIcon（skill/袈裟护体）、固定题卷、textFit 贴合。
    const beforeExtra = snap.combat!.extraCuesShown;
    snap = await chooseEntry(page, 'jiasha-huti');
    const q = snap.combat!.question!;
    expect(q.kind).toBe('action');
    expect(q.header).toContain('唐僧');
    expect(q.header).toContain('技能');
    expect(q.header).toContain('袈裟护体');
    expect(q.headerIcon).toEqual({ kind: 'skill', id: 'jiasha-huti', name: '袈裟护体' });
    assertQuestionBase(q, '技能题卷');
    await saveScreenshot(page, testInfo, 'v241-05b-skill-question-header');
    // 状态药丸瞬间：全队 4 人「护盾 1 回合」必须错层避让、互不重叠（V2.4.1 回归点）。
    const { plan: skillRunningPlan } = await answerAndGetRunningPlan(page, 'jiasha-huti');
    expect(skillRunningPlan.mode).toBe('full');
    await page.waitForTimeout(skillRunningPlan.hitFrame + 230);
    const popupSnap = await snapshot(page);
    const shieldPopups = popupSnap.combat!.popups.filter((p) => p.text === '护盾 1 回合');
    expect(shieldPopups, '4 名队员应各有一枚「护盾 1 回合」飘字').toHaveLength(4);
    expect(new Set(shieldPopups.map((p) => p.targetId))).toEqual(new Set(['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie']));
    expect(shieldPopups.every((p) => p.reaction === 'shield' && p.tone === 'shield')).toBe(true);
    expectPopupsClean(popupSnap.combat!.popups, '袈裟护体 4 人护盾飘字');
    await saveScreenshot(page, testInfo, 'v241-03b-skill-status-popups');
    snap = await settleAfter(page);
    const plan = snap.combat!.lastPlan!;
    expect(plan.action).toBe('skill');
    expect(plan.entryId).toBe('jiasha-huti');
    expect(plan.entryName).toBe('袈裟护体');
    // 无附加效果条目：行为与旧版一致——不产生 source='extra' 的 label beat / extraCue，extraCuesShown 不增。
    expect(extraLabelBeats(plan), '袈裟护体无附加效果，不应有 extra label beat').toEqual([]);
    expect(plan.beats.every((b) => b.extra === undefined), '不应有带 extra 载荷的 beat').toBe(true);
    expect(snap.combat!.extraCuesShown, '无附加效果不增 extraCuesShown').toBe(beforeExtra);
    expect(snap.combat!.extraCue, '无附加效果不应产生 extraCue').toBeNull();
    // 主效果护盾照旧：全队 shield 状态 + 持久徽章（盾/护盾/1 回合）。
    expect(snap.combat!.party.every((u) => u.statuses.includes('shield'))).toBe(true);
    for (const unit of snap.combat!.party) {
      const chip = unit.statusChips?.find((c) => c.kind === 'shield');
      expect(chip, `${unit.name} 应有护盾徽章`).toBeTruthy();
      expect(chip).toMatchObject({ kind: 'shield', label: '护盾', glyph: '盾', turns: 1 });
      expect(typeof chip!.color).toBe('string');
      expect(chip!.color.length).toBeGreaterThan(0);
    }
    expectNoErrors(collector);
  });

  // =========================================================================
  // i2 · 宝物菜单
  // =========================================================================

  test('i2 · 宝物菜单：3 行真图徽章（iconUsesArt/火蟠阴/稀有度色调）+ 主/附加胶囊逐字 + 安全区', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const collector = collectErrors(page);
    await enterNan11(page, carriedSave());
    let snap = await openMenu(page, 'artifact');
    await waitArtifactIcons(page);
    snap = await snapshot(page);
    const menu = snap.combat!.menu!;
    expect(menu.kind).toBe('artifact');
    expect(menu.title).toBe('宝物');
    expect(menu.entries.map((e) => e.id)).toEqual(CARRY);
    expect(menu.entries.map((e) => e.label)).toEqual(['火尖枪', '蟠龙拐杖', '阴阳二气瓶']);
    const expected = [
      {
        id: FIRE,
        glyph: '火',
        rarity: 'fine',
        tone: 'jade',
        extraTone: 'fire',
        extra: '附加：灼烧 · 每回合 12 点伤害 · 持续 2 回合',
        mainHas: '140%',
      },
      {
        id: PANLONG,
        glyph: '蟠',
        rarity: 'fine',
        tone: 'jade',
        extraTone: 'guard',
        extra: '附加：护法 · 替队友挡下攻击 · 持续 2 回合',
        mainHas: '130%',
      },
      {
        id: YINYANG,
        glyph: '阴',
        rarity: 'legendary',
        tone: 'gold',
        extraTone: 'fire',
        extra: '附加：火伤 · 120% 火属性伤害',
        mainHas: '眩晕',
      },
    ];
    menu.entries.forEach((entry, index) => {
      const e = expected[index]!;
      expect(entry, `宝物行 ${e.id}`).toMatchObject({
        id: e.id,
        enabled: true,
        iconKind: 'artifact',
        iconGlyph: e.glyph,
        iconUsesArt: true,
        iconTone: e.tone,
        rarity: e.rarity,
        usesLeft: 1,
        maxUses: 1,
        slot: index,
      });
      // 旧 sub/usesLeft/maxUses/slot 保留。
      expect(entry.sub, '旧 sub 文案保留').toContain('次数 1/1');
      expect(entry.sub).toContain('次数');
      // 主效果 + 附加效果胶囊（逐字）。
      expect(entry.effectChips, `${e.id} 应有主+附加两枚胶囊`).toHaveLength(2);
      expect(entry.effectChips![0]!.key).toBe('main');
      expect(entry.effectChips![0]!.text.startsWith('主：')).toBe(true);
      expect(entry.effectChips![0]!.text).toContain(e.mainHas);
      expect(entry.effectChips![1]).toMatchObject({ key: 'extra', tone: e.extraTone });
      expect(entry.effectChips![1]!.text, `${e.id} 附加胶囊逐字`).toBe(e.extra);
      // 行几何：620 宽、居中、在 24px 安全画框内；按钮表同步。
      expect(entry.rect.x).toBe(640);
      expect(entry.rect.width).toBe(620);
      expectInSafeFrame(entry.rect, `宝物菜单行 ${e.id}`);
      expectInSafeFrame(snap.buttons[`menu-${e.id}`]!, `menu-${e.id}`);
    });
    expectInSafeFrame(snap.buttons['menu-close']!, '宝物菜单返回');
    expect(snap.combat!.actions.every((a) => a.enabled === false), '菜单打开时行动按钮禁用').toBe(true);
    expect(snap.combat!.activeActorId).toBeNull();
    await page.waitForTimeout(180);
    await saveScreenshot(page, testInfo, 'v241-02-artifact-menu');
    expectNoErrors(collector);
  });

  // =========================================================================
  // i3 · 火尖枪：附加灼烧 cue + 飘字增强 + 持久 burn 徽章
  // =========================================================================

  test('i3 · 火尖枪：题卷 headerIcon(宝物) + textFit；答对后「附加效果 · 灼烧」cue（detail/targetIds/1750ms）/popup 灼烧 12/回合/fx-burn-flames；结束 burn 徽章（火/2）', async ({
    page,
  }, testInfo) => {
    test.setTimeout(140_000);
    const collector = collectErrors(page);
    let snap = await enterNan11(page, carriedSave());
    const enemyBefore = enemyOf(snap);
    const partySize = snap.combat!.party.length;
    expect(partySize).toBe(3);
    const maxHp = enemyBefore.maxHp;
    const expectedMain = expectedPhysicalDamage(partyOf(snap, WUKONG), enemyBefore, 1.4); // 首动为悟空（觔斗云 firstStrike）
    const enemyId = enemyBefore.id;
    await openMenu(page, 'artifact');
    await waitArtifactIcons(page);
    snap = await chooseEntry(page, FIRE);
    let q = snap.combat!.question!;
    expect(q.kind).toBe('action');
    // 第 1 回合首动悟空（觔斗云 firstStrike）。
    expect(q.header).toContain('孙悟空');
    expect(q.header).toContain('宝物');
    expect(q.header).toContain('火尖枪');
    expect(q.headerIcon).toEqual({ kind: 'artifact', id: FIRE, name: '火尖枪' });
    assertQuestionBase(q, '火尖枪题卷');
    await saveScreenshot(page, testInfo, 'v241-05-question-header');

    // 答对 → 轮询等到命中帧后的辅助效果飘字出现（「灼烧 12/回合」+ 主伤害），替代固定 sleep。
    const { snap: running } = await answerAndGetRunningPlan(page, FIRE);
    expect(running.combat!.lastPlan!.entryId).toBe(FIRE);
    expect(running.combat!.lastPlan!.mode).toBe('full');
    const popupSnap = await waitPopup(
      page,
      (popups) => popups.some((p) => p.reaction === 'burn' && p.targetId === enemyId && p.text === '灼烧 12/回合'),
      '灼烧 12/回合',
    );
    const burnPopupNow = popupSnap.combat!.popups.find((p) => p.reaction === 'burn' && p.targetId === enemyId);
    expect(burnPopupNow, '命中帧后应有「灼烧 12/回合」药丸').toBeTruthy();
    expect(burnPopupNow!.text).toBe('灼烧 12/回合');
    expectPopupsClean(popupSnap.combat!.popups, '火尖枪命中帧飘字（主伤害 + 灼烧）');
    await saveScreenshot(page, testInfo, 'v241-06a-fire-action-label-popup');
    // 等附加效果提示卡可见（普通模式 ~1.75s 停留）。
    snap = await waitCue(page, '灼烧');
    expect(snap.combat!.extraCuesShown).toBe(1);
    const cue = snap.combat!.extraCue!;
    expect(cue).toMatchObject({
      visible: true,
      label: '灼烧',
      detail: '每回合 12 点伤害 · 持续 2 回合',
      icon: 'burn',
      tone: 'fire',
      kind: 'status',
      status: 'burn',
      targetIds: [enemyId],
      sequence: 1,
    });
    expect(cue.holdUntil - cue.shownAt, '普通模式提示卡停留 1750ms').toBeCloseTo(1750, 1);
    expect(typeof cue.shownAt).toBe('number');
    // 时间轴：label(source=extra) / popup 增强 / fx / sfx / 反应；招式名 label 保持原样。
    const plan = snap.combat!.lastPlan!;
    expect(plan.action).toBe('artifact');
    expect(plan.entryId).toBe(FIRE);
    expect(plan.entryName).toBe('火尖枪');
    expect(plan.mode).toBe('full');
    expect(plan.hitFrame).toBeGreaterThan(0);
    const nameBeat = plan.beats.find((b) => b.channel === 'label' && b.source !== 'extra' && b.text === '火尖枪');
    expect(nameBeat, '招式名 label beat 仍为「火尖枪」（source 非 extra）').toBeTruthy();
    expect(nameBeat!.extra).toBeUndefined();
    const extraBeats = extraLabelBeats(plan);
    expect(extraBeats, '应有且仅有 1 条附加效果 label beat').toHaveLength(1);
    expect(extraBeats[0]).toMatchObject({ text: '附加效果 · 灼烧', at: plan.hitFrame + 64, actorId: WUKONG, targetId: enemyId });
    expect(extraBeats[0]!.extra).toMatchObject({
      label: '灼烧',
      detail: '每回合 12 点伤害 · 持续 2 回合',
      icon: 'burn',
      tone: 'fire',
      kind: 'status',
      status: 'burn',
      targetIds: [enemyId],
    });
    // 状态反应飘字增强：灼烧 12/回合（原「灼烧」），tone=damage，来源 status。
    const burnPopup = plan.beats.find((b) => b.channel === 'popup' && b.reaction === 'burn');
    expect(burnPopup, '应有 burn 状态飘字').toBeTruthy();
    expect(burnPopup).toMatchObject({ text: '灼烧 12/回合', targetId: enemyId, tone: 'damage', source: 'status' });
    expect(burnPopup!.at).toBe(plan.hitFrame + 80);
    // 火焰特效/音效与 burn 反应（主命中 hit 反应仍在）。
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-burn-flames' && b.targetId === enemyId && b.reaction === 'burn')).toBe(true);
    expect(plan.sfx).toContain('combat2-burn');
    expect(plan.reactions.some((r) => r.kind === 'burn' && r.targetId === enemyId)).toBe(true);
    expect(plan.reactions.some((r) => r.kind === 'hit' && r.targetId === enemyId)).toBe(true);
    // 提示卡可见时截图（含动作标签图标 + 灼烧飘字/火焰 + cue 卡）。
    await page.waitForTimeout(120);
    await saveScreenshot(page, testInfo, 'v241-06-fire-extra-callout');

    // 提示卡淡出结束后：持久状态徽章（敌方 burn/火/2）；血量 = 初始 − 火尖枪主伤害（灼烧尚未跳伤）。
    snap = await waitCueHidden(page, '灼烧');
    expect(snap.combat!.extraCue).toMatchObject({ label: '灼烧', visible: false });
    snap = await settleAfter(page);
    const enemyAfter = enemyOf(snap);
    expect(enemyAfter.statuses).toContain('burn');
    const burnChip = enemyAfter.statusChips?.find((c) => c.kind === 'burn');
    expect(burnChip, '敌方应有持久灼烧徽章').toBeTruthy();
    expect(burnChip).toMatchObject({ kind: 'burn', label: '灼烧', glyph: '火', turns: 2 });
    expect(typeof burnChip!.color).toBe('string');
    expect(burnChip!.color.length).toBeGreaterThan(0);
    expect(enemyAfter.hp, '火尖枪主伤害应真实生效').toBe(maxHp - expectedMain);
    expect(snap.combat!.extraCuesShown).toBe(1);
    expect(snap.combat!.activeActorId).toBe(NEXT_AFTER_WUKONG);
    await page.waitForTimeout(200);
    await saveScreenshot(page, testInfo, 'v241-07-fire-status-badge');
    expectNoErrors(collector);
  });

  // =========================================================================
  // i4 · 阴阳二气瓶：附加火伤独立延迟反应 + 定身徽章
  // =========================================================================

  test('i4 · 阴阳二气瓶：答对后「附加效果 · 火伤」cue（120% 火属性/1750ms）；hitFrame+220 独立 hit 反应与「附加火伤 -N」、fx-burn-flames、combat2-burn/hit/hurt；定身徽章（定/2）', async ({
    page,
  }, testInfo) => {
    test.setTimeout(140_000);
    const collector = collectErrors(page);
    let snap = await enterNan11(page, carriedSave());
    const enemyBefore = enemyOf(snap);
    const maxHp = enemyBefore.maxHp;
    const enemyId = enemyBefore.id;
    // 附加火伤 120%（物理属性公式，combo=1）。
    const expectedExtra = expectedPhysicalDamage(partyOf(snap, WUKONG), enemyBefore, 1.2); // 首动为悟空（觔斗云 firstStrike）
    await openMenu(page, 'artifact');
    await waitArtifactIcons(page);
    snap = await chooseEntry(page, YINYANG);
    const q = snap.combat!.question!;
    expect(q.header).toContain('阴阳二气瓶');
    expect(q.headerIcon).toEqual({ kind: 'artifact', id: YINYANG, name: '阴阳二气瓶' });
    assertQuestionBase(q, '阴阳二气瓶题卷');

    // 答对 → 轮询等到附加火伤命中帧（hitFrame+220）后的「附加火伤 -N」飘字与定身药丸同框，替代固定 sleep。
    const { snap: running } = await answerAndGetRunningPlan(page, YINYANG);
    expect(running.combat!.lastPlan!.entryId).toBe(YINYANG);
    expect(running.combat!.lastPlan!.mode).toBe('full');
    const popupSnap = await waitPopup(
      page,
      (popups) =>
        popups.some((p) => p.reaction === 'stun' && p.targetId === enemyId && p.text === '定身 2 回合') &&
        popups.some((p) => p.reaction === 'hit' && p.targetId === enemyId && p.text === `附加火伤 -${expectedExtra}`),
      `定身 2 回合 + 附加火伤 -${expectedExtra}`,
    );
    const stunPopupNow = popupSnap.combat!.popups.find((p) => p.reaction === 'stun' && p.targetId === enemyId);
    const firePopupNow = popupSnap.combat!.popups.find((p) => p.reaction === 'hit' && p.targetId === enemyId && p.text === `附加火伤 -${expectedExtra}`);
    expect(stunPopupNow, '此刻应仍有「定身 2 回合」药丸').toBeTruthy();
    expect(stunPopupNow!.text).toBe('定身 2 回合');
    expect(firePopupNow, '此刻应有「附加火伤 -N」药丸').toBeTruthy();
    expectPopupsClean(popupSnap.combat!.popups, '阴阳二气瓶定身 + 附加火伤飘字');
    await saveScreenshot(page, testInfo, 'v241-08a-yinyang-extra-hit');
    snap = await waitCue(page, '火伤');
    expect(snap.combat!.extraCuesShown).toBe(1);
    const cue = snap.combat!.extraCue!;
    expect(cue).toMatchObject({
      visible: true,
      label: '火伤',
      detail: '120% 火属性伤害',
      icon: 'fire',
      tone: 'fire',
      kind: 'damage',
      status: null,
      targetIds: [enemyId],
      sequence: 1,
    });
    expect(cue.holdUntil - cue.shownAt, '普通模式提示卡停留 1750ms').toBeCloseTo(1750, 1);
    const plan = snap.combat!.lastPlan!;
    expect(plan.entryId).toBe(YINYANG);
    expect(plan.entryName).toBe('阴阳二气瓶');
    expect(plan.mode).toBe('full');
    const extraAt = plan.hitFrame + 220;
    // 附加伤害 cue 排在 hitFrame+200（at=hitFrame+220-20）。
    const extraBeats = extraLabelBeats(plan);
    expect(extraBeats).toHaveLength(1);
    expect(extraBeats[0]).toMatchObject({ text: '附加效果 · 火伤', at: plan.hitFrame + 200, targetId: enemyId });
    expect(extraBeats[0]!.extra).toMatchObject({
      label: '火伤',
      detail: '120% 火属性伤害',
      icon: 'fire',
      tone: 'fire',
      kind: 'damage',
      targetIds: [enemyId],
    });
    expect(extraBeats[0]!.extra!.status).toBeUndefined();
    // 独立延迟反应：at = hitFrame+220；popup「附加火伤 -N」；amount = 实际火伤。
    const extraPopup = plan.beats.find((b) => b.channel === 'popup' && b.text === `附加火伤 -${expectedExtra}`);
    expect(extraPopup, `应有「附加火伤 -${expectedExtra}」飘字`).toBeTruthy();
    expect(extraPopup!.at, '附加火伤飘字应晚于主命中（> hitFrame+150）').toBeGreaterThan(plan.hitFrame + 150);
    expect(extraPopup!.at).toBe(extraAt);
    expect(extraPopup).toMatchObject({ targetId: enemyId, tone: 'damage', reaction: 'hit', source: 'reaction', amount: expectedExtra });
    const extraReaction = plan.reactions.find((r) => r.kind === 'hit' && r.targetId === enemyId && r.at === extraAt);
    expect(extraReaction, 'hitFrame+220 应有独立 hit 反应').toBeTruthy();
    expect(extraReaction!.amount).toBe(expectedExtra);
    // 主题 fx/sfx：fx-burn-flames + fx-hit-spark；combat2-burn + combat2-hit + combat2-hurt-enemy。
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-burn-flames' && b.at === extraAt && b.targetId === enemyId && b.source === 'extra')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-hit-spark' && b.at === extraAt && b.targetId === enemyId)).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'sfx' && b.sfx === 'combat2-burn' && b.at === extraAt)).toBe(true);
    expect(plan.sfx).toEqual(expect.arrayContaining(['combat2-burn', 'combat2-hit', 'combat2-hurt-enemy']));
    // 主效果定身（stun）反应仍在：定身 2 回合。
    expect(plan.reactions.some((r) => r.kind === 'stun' && r.targetId === enemyId)).toBe(true);
    // 主效果状态飘字也带回合数（V2.4.1 终稿）：定身 2 回合（tone=status，药丸图标由 showBeatPopup 绘制）。
    expect(plan.beats.some((b) => b.channel === 'popup' && b.reaction === 'stun' && b.text === '定身 2 回合' && b.tone === 'status' && b.targetId === enemyId)).toBe(true);
    await page.waitForTimeout(120);
    await saveScreenshot(page, testInfo, 'v241-08-yinyang-extra-damage');

    snap = await waitCueHidden(page, '火伤');
    snap = await settleAfter(page);
    const enemyAfter = enemyOf(snap);
    expect(enemyAfter.statuses).toContain('stun');
    expect(enemyAfter.statuses).not.toContain('burn'); // 本用例未先用火尖枪
    const stunChip = enemyAfter.statusChips?.find((c) => c.kind === 'stun');
    expect(stunChip, '敌方应有定身徽章').toBeTruthy();
    expect(stunChip).toMatchObject({ kind: 'stun', label: '定身', glyph: '定', turns: 2 });
    expect(enemyAfter.hp, '主效果定身无伤害；附加火伤 = 实际值').toBe(maxHp - expectedExtra);
    expect(snap.combat!.extraCuesShown).toBe(1);
    expect(snap.combat!.activeActorId).toBe(NEXT_AFTER_WUKONG);
    expectNoErrors(collector);
  });

  // =========================================================================
  // i5 · 蟠龙拐杖：附加护法（作用对象=施放者）
  // =========================================================================

  test('i5 · 蟠龙拐杖：答对后「附加效果 · 护法」cue（替队友挡下攻击 · 持续 2 回合 / targetIds=[孙悟空]）；guard 反应与「护法 2 回合」飘字；结束悟空 guard 徽章（护/2）', async ({
    page,
  }, testInfo) => {
    test.setTimeout(140_000);
    const collector = collectErrors(page);
    let snap = await enterNan11(page, carriedSave());
    const enemyBefore = enemyOf(snap);
    const maxHp = enemyBefore.maxHp;
    const expectedMain = expectedPhysicalDamage(partyOf(snap, WUKONG), enemyBefore, 1.3); // 首动为悟空（觔斗云 firstStrike）
    await openMenu(page, 'artifact');
    await waitArtifactIcons(page);
    snap = await chooseEntry(page, PANLONG);
    const q = snap.combat!.question!;
    expect(q.header).toContain('蟠龙拐杖');
    expect(q.headerIcon).toEqual({ kind: 'artifact', id: PANLONG, name: '蟠龙拐杖' });
    assertQuestionBase(q, '蟠龙拐杖题卷');

    // 护法飘字瞬间截图（「护法 2 回合」+ 招式名图标 + cue 同框）。
    await answerAndGetRunningPlan(page, PANLONG);
    // 第 1 回合首动悟空（觔斗云 firstStrike）；护法作用对象=本回合施放者。
    const popupSnap = await waitPopup(
      page,
      (popups) => popups.some((p) => p.reaction === 'guard' && p.targetId === WUKONG && p.text === '护法 2 回合'),
      '护法 2 回合',
    );
    const guardPopupNow = popupSnap.combat!.popups.find((p) => p.reaction === 'guard' && p.targetId === WUKONG);
    expect(guardPopupNow, '此刻应有「护法 2 回合」药丸').toBeTruthy();
    expect(guardPopupNow!.text).toBe('护法 2 回合');
    expectPopupsClean(popupSnap.combat!.popups, '蟠龙拐杖命中帧飘字（主伤害 + 护法）');
    await saveScreenshot(page, testInfo, 'v241-09a-panlong-popup');
    snap = await waitCue(page, '护法');
    expect(snap.combat!.extraCuesShown).toBe(1);
    const cue = snap.combat!.extraCue!;
    expect(cue).toMatchObject({
      visible: true,
      label: '护法',
      detail: '替队友挡下攻击 · 持续 2 回合',
      icon: 'guard',
      tone: 'guard',
      kind: 'status',
      status: 'guard',
      targetIds: [WUKONG],
      sequence: 1,
    });
    expect(cue.holdUntil - cue.shownAt, '普通模式提示卡停留 1750ms').toBeCloseTo(1750, 1);
    const plan = snap.combat!.lastPlan!;
    expect(plan.entryId).toBe(PANLONG);
    expect(plan.entryName).toBe('蟠龙拐杖');
    const extraBeats = extraLabelBeats(plan);
    expect(extraBeats).toHaveLength(1);
    expect(extraBeats[0]).toMatchObject({ text: '附加效果 · 护法', at: plan.hitFrame + 64, actorId: WUKONG, targetId: WUKONG });
    expect(extraBeats[0]!.extra).toMatchObject({
      label: '护法',
      detail: '替队友挡下攻击 · 持续 2 回合',
      icon: 'guard',
      tone: 'guard',
      kind: 'status',
      status: 'guard',
      targetIds: [WUKONG],
    });
    // 护法反应落在施放者自身；飘字增强为「护法 2 回合」。
    const guardPopup = plan.beats.find((b) => b.channel === 'popup' && b.reaction === 'guard');
    expect(guardPopup, '应有 guard 状态飘字').toBeTruthy();
    expect(guardPopup).toMatchObject({ text: '护法 2 回合', targetId: WUKONG, tone: 'status', source: 'status', at: plan.hitFrame + 80 });
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-guard-aura' && b.targetId === WUKONG && b.reaction === 'guard')).toBe(true);
    expect(plan.sfx).toContain('combat2-guard');
    expect(plan.reactions.some((r) => r.kind === 'guard' && r.targetId === WUKONG)).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'popup' && b.reaction === 'hit' && b.targetId === enemyBefore.id)).toBe(true);
    await page.waitForTimeout(120);
    await saveScreenshot(page, testInfo, 'v241-09-panlong-guard');

    snap = await waitCueHidden(page, '护法');
    snap = await settleAfter(page);
    const wukong = partyOf(snap, WUKONG);
    expect(wukong.statuses).toContain('guard');
    const guardChip = wukong.statusChips?.find((c) => c.kind === 'guard');
    expect(guardChip, '悟空应有护法徽章').toBeTruthy();
    expect(guardChip).toMatchObject({ kind: 'guard', label: '护法', glyph: '护', turns: 2 });
    for (const other of snap.combat!.party.filter((u) => u.id !== WUKONG)) {
      expect(other.statuses, `${other.name} 不应获得护法（作用对象仅施放者）`).not.toContain('guard');
    }
    expect(enemyOf(snap).hp, '蟠龙拐杖主伤害应真实生效').toBe(maxHp - expectedMain);
    expect(snap.combat!.extraCuesShown).toBe(1);
    expect(snap.combat!.activeActorId).toBe(NEXT_AFTER_WUKONG);
    expectNoErrors(collector);
  });

  // =========================================================================
  // i6 · 神通菜单 2 行（主动神通）+ 法天象地（主攻击提升 + 附加护盾）
  // =========================================================================

  test('i6 · 神通菜单：悟空 2 行（臂/法，iconKind divine/胶囊）全在安全区；法天象地：headerIcon(神通) + 附加护盾 cue + attackUp/shield 徽章（升1/盾1）', async ({
    page,
  }, testInfo) => {
    test.setTimeout(200_000);
    const collector = collectErrors(page);
    let snap = await enterNan11(page, makeSaveV4({ nanCount: 10 })); // 不携带宝物，专注神通
    expect(snap.combat!.party.map((u) => u.name)).toEqual(['唐僧', '孙悟空', '白龙马']);

    // 第 1 回合：3 人普攻全对 → 敌方防守答对（凑气 + 进入第 2 回合）。
    for (let i = 0; i < 3; i += 1) {
      snap = await openAttackQuestion(page);
      await chooseCombatOption(page, true);
      await settleAfter(page);
    }
    snap = await waitDefenseQuestion(page);
    expect(snap.combat!.question!.headerIcon ?? null, '防守题无 headerIcon').toBeNull();
    await chooseCombatOption(page, true);
    snap = await settleAfter(page);
    expect(snap.combat!.round).toBe(2);
    expect(snap.combat!.activeActorId).toBe(ACTOR);
    expect(snap.combat!.qi).toBeGreaterThanOrEqual(90);
    // 第 2 回合：唐僧普攻答对 → 轮到悟空（气应满 100）。
    snap = await openAttackQuestion(page);
    await chooseCombatOption(page, true);
    snap = await settleAfter(page);
    expect(snap.combat!.activeActorId).toBe(WUKONG);
    expect(snap.combat!.qi, '悟空行动时气应满 100').toBe(100);

    // 神通菜单：V2.4.2 悟空仅 2 个主动神通（三头六臂/法天象地）；七十二变/身外身法/定身法已迁入技能，其余为被动。
    snap = await openMenu(page, 'divine');
    const menu = snap.combat!.menu!;
    expect(menu.kind).toBe('divine');
    expect(menu.title).toBe('神通');
    expect(menu.entries.map((e) => e.id)).toEqual(['santou-liubi', 'fatian-xiangdi']);
    expect(menu.entries.map((e) => e.label)).toEqual(['三头六臂', '法天象地']);
    const expectedRows = [
      { id: 'santou-liubi', glyph: '臂', tone: 'rose', chips: 1 },
      { id: 'fatian-xiangdi', glyph: '法', tone: 'gold', chips: 2, extra: '附加：护盾 · 减伤 30% · 1 回合' },
    ];
    menu.entries.forEach((entry, index) => {
      const e = expectedRows[index]!;
      expect(entry, `神通行 ${e.id}`).toMatchObject({
        id: e.id,
        enabled: true,
        iconKind: 'divine',
        iconGlyph: e.glyph,
        iconUsesArt: false,
        iconTone: e.tone,
      });
      expect(entry.effectChips, `${e.id} 胶囊数量`).toHaveLength(e.chips);
      expect(entry.effectChips![0]!.key).toBe('main');
      expect(entry.effectChips![0]!.text.startsWith('主：')).toBe(true);
      if (e.extra) {
        expect(entry.effectChips![1]).toMatchObject({ key: 'extra' });
        expect(entry.effectChips![1]!.text, `${e.id} 附加胶囊逐字`).toBe(e.extra);
      }
      expectInSafeFrame(entry.rect, `神通行 ${e.id}`);
      expect(entry.rect.x).toBe(640);
      expect(entry.rect.width).toBe(620);
      expectInSafeFrame(snap.buttons[`menu-${e.id}`]!, `menu-${e.id}`);
    });
    expectInSafeFrame(snap.buttons['menu-close']!, '神通菜单返回');
    expect(snap.combat!.actions.every((a) => a.enabled === false)).toBe(true);
    expect(snap.combat!.activeActorId).toBeNull();
    await page.waitForTimeout(180);
    await saveScreenshot(page, testInfo, 'v241-04-divine-menu');

    // 选法天象地 → 题卷 headerIcon（divine）+ textFit；答对 → 附加护盾 cue + attackUp/shield 徽章。
    snap = await chooseEntry(page, 'fatian-xiangdi');
    const q = snap.combat!.question!;
    expect(q.kind).toBe('action');
    expect(q.header).toContain('孙悟空');
    expect(q.header).toContain('神通');
    expect(q.header).toContain('法天象地');
    expect(q.headerIcon).toEqual({ kind: 'divine', id: 'fatian-xiangdi', name: '法天象地' });
    assertQuestionBase(q, '法天象地题卷');
    // 同目标双状态药丸瞬间截图（攻击提升 1 回合 + 护盾 1 回合；V2.4.1 药丸避让回归证据）。
    const { plan: divineRunningPlan } = await answerAndGetRunningPlan(page, 'fatian-xiangdi');
    expect(divineRunningPlan.mode).toBe('full');
    await page.waitForTimeout(divineRunningPlan.hitFrame + 170);
    const popupSnap = await snapshot(page);
    const upPopupNow = popupSnap.combat!.popups.find((p) => p.reaction === 'attackUp' && p.targetId === WUKONG);
    const shieldPopupNow = popupSnap.combat!.popups.find((p) => p.reaction === 'shield' && p.targetId === WUKONG);
    expect(upPopupNow, '此刻应有「攻击提升 1 回合」药丸').toBeTruthy();
    expect(upPopupNow!.text).toBe('攻击提升 1 回合');
    expect(shieldPopupNow, '此刻应有「护盾 1 回合」药丸').toBeTruthy();
    expect(shieldPopupNow!.text).toBe('护盾 1 回合');
    // 同一目标（悟空）两枚状态药丸必须错层避让、互不重叠（曾第一枚被第二枚盖住的回归点）。
    expectPopupsClean(popupSnap.combat!.popups, '法天象地同目标双状态飘字');
    await saveScreenshot(page, testInfo, 'v241-14a-divine-status-popups');
    snap = await waitCue(page, '护盾');
    expect(snap.combat!.extraCuesShown).toBe(1);
    const cue = snap.combat!.extraCue!;
    expect(cue).toMatchObject({
      visible: true,
      label: '护盾',
      detail: '减伤 30% · 1 回合',
      icon: 'shield',
      tone: 'buff',
      kind: 'status',
      status: 'shield',
      targetIds: [WUKONG],
      sequence: 1,
    });
    expect(cue.holdUntil - cue.shownAt, '普通模式提示卡停留 1750ms').toBeCloseTo(1750, 1);
    const plan = snap.combat!.lastPlan!;
    expect(plan.action).toBe('divine');
    expect(plan.entryId).toBe('fatian-xiangdi');
    expect(plan.entryName).toBe('法天象地');
    const extraBeats = extraLabelBeats(plan);
    expect(extraBeats).toHaveLength(1);
    expect(extraBeats[0]).toMatchObject({ text: '附加效果 · 护盾', at: plan.hitFrame + 64, actorId: WUKONG, targetId: WUKONG });
    expect(extraBeats[0]!.extra).toMatchObject({
      label: '护盾',
      detail: '减伤 30% · 1 回合',
      icon: 'shield',
      tone: 'buff',
      kind: 'status',
      status: 'shield',
      targetIds: [WUKONG],
    });
    // 主效果（攻击提升）与附加护盾的状态反应/飘字均在，且落在悟空自身。
    expect(plan.reactions.some((r) => r.kind === 'attackUp' && r.targetId === WUKONG)).toBe(true);
    expect(plan.reactions.some((r) => r.kind === 'shield' && r.targetId === WUKONG)).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'popup' && b.reaction === 'attackUp' && b.targetId === WUKONG && b.text === '攻击提升 1 回合')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'popup' && b.reaction === 'shield' && b.targetId === WUKONG && b.text === '护盾 1 回合')).toBe(true);
    await page.waitForTimeout(120);
    await saveScreenshot(page, testInfo, 'v241-14-divine-shield-callout');

    snap = await waitCueHidden(page, '护盾');
    snap = await settleAfter(page);
    const wukong = partyOf(snap, WUKONG);
    expect(wukong.statuses).toEqual(expect.arrayContaining(['attackUp', 'shield']));
    const upChip = wukong.statusChips?.find((c) => c.kind === 'attackUp');
    const shieldChip = wukong.statusChips?.find((c) => c.kind === 'shield');
    expect(upChip, '悟空应有攻击提升徽章').toBeTruthy();
    // V2.4.2 审核修复：attackUp/blind 施加时 +1，保证跨过回合末 tick 后仍覆盖受影响单位的下一次行动；
    // 徽章 turns 为存储值（法天象地配置 1 回合 → 施加后 2），描述/飘字仍按配置文案显示「1 回合」。
    expect(upChip).toMatchObject({ kind: 'attackUp', label: '攻击提升', glyph: '升', turns: 2 });
    expect(shieldChip, '悟空应有护盾徽章').toBeTruthy();
    expect(shieldChip).toMatchObject({ kind: 'shield', label: '护盾', glyph: '盾', turns: 1 });
    // 其余队员不受法天象地影响（self）。
    for (const other of snap.combat!.party.filter((u) => u.id !== WUKONG)) {
      expect(other.statuses).not.toContain('attackUp');
      expect(other.statuses).not.toContain('shield');
    }
    expect(snap.combat!.qi, '法天象地消耗 100 气').toBe(0);
    expect(snap.combat!.extraCuesShown).toBe(1);
    await page.waitForTimeout(200);
    await saveScreenshot(page, testInfo, 'v241-15-divine-status-badge');
    expectNoErrors(collector);
  });

  // =========================================================================
  // i7 · 减弱动效：静态提示卡
  // =========================================================================

  test('i7 · 减弱动效 + 火尖枪：plan.mode=reduced、提示卡静态停留 1500ms（visible 且无淡出）、extraCuesShown≥1、结束 burn 徽章；无报错', async ({
    page,
  }, testInfo) => {
    test.setTimeout(140_000);
    const collector = collectErrors(page);
    let snap = await enterNan11(page, carriedSave());
    const enemyBefore = enemyOf(snap);
    await clickButton(page, snap.buttons['motion-toggle']!, 220);
    snap = await snapshot(page);
    expect(snap.combat!.reducedMotion).toBe(true);
    await openMenu(page, 'artifact');
    await waitArtifactIcons(page);
    snap = await chooseEntry(page, FIRE);
    await chooseCombatOption(page, true);
    snap = await waitCue(page, '灼烧');
    expect(snap.combat!.extraCuesShown).toBeGreaterThanOrEqual(1);
    const cue = snap.combat!.extraCue!;
    expect(cue).toMatchObject({
      visible: true,
      label: '灼烧',
      detail: '每回合 12 点伤害 · 持续 2 回合',
      icon: 'burn',
      tone: 'fire',
      kind: 'status',
      status: 'burn',
      targetIds: [enemyBefore.id],
    });
    expect(cue.holdUntil - cue.shownAt, '减弱动效提示卡静态停留 1500ms').toBeCloseTo(1500, 1);
    const plan = snap.combat!.lastPlan!;
    expect(plan.mode).toBe('reduced');
    expect(plan.reduced).toBe(true);
    expect(plan.fast).toBe(false);
    expect(plan.entryId).toBe(FIRE);
    expect(plan.beats.some((b) => b.channel === 'motion' || b.channel === 'fx'), 'reduced 计划不应有 motion/fx beat').toBe(false);
    // 附加效果 label beat 仍保留（reduced 把 label 归到 at=0），payload 完整。
    const extraBeats = extraLabelBeats(plan);
    expect(extraBeats).toHaveLength(1);
    expect(extraBeats[0]).toMatchObject({ text: '附加效果 · 灼烧', at: 0 });
    expect(extraBeats[0]!.extra).toMatchObject({ label: '灼烧', status: 'burn', targetIds: [enemyBefore.id] });
    // 静态提示卡可见时截图（无进入/淡出 tween）。
    await page.waitForTimeout(120);
    await saveScreenshot(page, testInfo, 'v241-10-reduced-motion');
    snap = await waitCueHidden(page, '灼烧');
    snap = await settleAfter(page);
    const burnChip = enemyOf(snap).statusChips?.find((c) => c.kind === 'burn');
    expect(burnChip, '减弱动效下持久灼烧徽章仍生效').toBeTruthy();
    expect(burnChip).toMatchObject({ kind: 'burn', label: '灼烧', glyph: '火', turns: 2 });
    expect(enemyOf(snap).statuses).toContain('burn');
    expect(snap.combat!.presentationBusy).toBe(false);
    expect(snap.combat!.extraCuesShown).toBe(1);
    expectNoErrors(collector);
  });

  // =========================================================================
  // i8 · 快速战斗：不显示提示卡，但伤害与状态徽章仍生效
  // =========================================================================

  test('i8 · 快速战斗 + 火尖枪：plan.mode=fast、extraCuesShown=0、extraCue=null；敌方 HP 仍按公式下降且 burn 徽章（火/2）生效', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const collector = collectErrors(page);
    let snap = await enterNan11(page, carriedSave());
    const enemyBefore = enemyOf(snap);
    const maxHp = enemyBefore.maxHp;
    const expectedMain = expectedPhysicalDamage(partyOf(snap, WUKONG), enemyBefore, 1.4); // 首动为悟空（觔斗云 firstStrike）
    await clickButton(page, snap.buttons['fast-toggle']!, 200);
    snap = await snapshot(page);
    expect(snap.combat!.fastCombat).toBe(true);
    await openMenu(page, 'artifact');
    await expect
      .poll(async () => (await snapshot(page)).combat?.menu?.entries.map((e) => e.id).join(',') ?? '', { timeout: 10_000 })
      .toBe(CARRY.join(','));
    snap = await chooseEntry(page, FIRE);
    expect(snap.combat!.question!.headerIcon).toEqual({ kind: 'artifact', id: FIRE, name: '火尖枪' });
    await chooseCombatOption(page, true);
    snap = await settleAfter(page);
    const plan = snap.combat!.lastPlan!;
    expect(plan.mode).toBe('fast');
    expect(plan.fast).toBe(true);
    expect(plan.beats, '快速战斗不排演出 beat').toHaveLength(0);
    expect(snap.combat!.extraCuesShown, '快速战斗不显示附加效果提示卡').toBe(0);
    expect(snap.combat!.extraCue, '快速战斗不应产生 extraCue').toBeNull();
    expect(snap.combat!.popups, '快速战斗不产生飘字（popups 为空）').toEqual([]);
    // 数值/状态仍生效：主伤害 + burn（灼烧尚未跳伤）。
    const enemyAfter = enemyOf(snap);
    expect(enemyAfter.hp, '快速战斗下火尖枪主伤害仍按公式生效').toBe(maxHp - expectedMain);
    expect(enemyAfter.statuses).toContain('burn');
    const burnChip = enemyAfter.statusChips?.find((c) => c.kind === 'burn');
    expect(burnChip, '快速战斗下 burn 徽章仍生效').toBeTruthy();
    expect(burnChip).toMatchObject({ kind: 'burn', label: '灼烧', glyph: '火', turns: 2 });
    expect(snap.combat!.activeActorId).toBe(NEXT_AFTER_WUKONG);
    await page.waitForTimeout(220);
    await saveScreenshot(page, testInfo, 'v241-12-fast-status-badge');
    expectNoErrors(collector);
  });

  // =========================================================================
  // i9 · 无素材：印章字回退 + chips 仍在 + 题卷头部图标仍可用
  // =========================================================================

  test('i9 · 无素材（abort 全部图片/音频）：宝物菜单 3 行 iconUsesArt=false、glyph 火/蟠/阴、chips 仍 2 条；题卷 headerIcon 仍可用；无 pageerror', async ({
    page,
  }, testInfo) => {
    test.setTimeout(160_000);
    await page.route(/\.(?:png|jpe?g|webp|gif|svg|mp3|ogg|wav|m4a|mp4|webm)(?:\?.*)?$/i, (route) => route.abort());
    const collector = collectErrors(page);
    await seedSave(page, carriedSave());
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await gotoCombat(page, 11, '基础');
    let snap = await waitCombatReady(page);
    // 无素材下行动按钮图标仍为矢量（不依赖图片）；宝物按钮可用（携带 3 件）。
    for (const kind of ['attack', 'skill', 'artifact', 'divine', 'item', 'defend', 'flee']) {
      expect(snap.buttons[`action-${kind}`]!.icon, `无素材下 action-${kind} 图标`).toBe(kind);
    }
    await openMenu(page, 'artifact');
    await expect
      .poll(
        async () => {
          const s = await snapshot(page);
          const m = s.combat?.menu;
          return Boolean(m && m.kind === 'artifact' && m.entries.length === 3 && m.entries.every((e) => e.iconUsesArt === false));
        },
        { timeout: 12_000, message: '无素材下宝物菜单应回退印章字（iconUsesArt=false）' },
      )
      .toBe(true);
    await page.waitForTimeout(500);
    snap = await snapshot(page);
    const menu = snap.combat!.menu!;
    expect(menu.entries.map((e) => e.id)).toEqual(CARRY);
    const glyphs = ['火', '蟠', '阴'];
    const extras = [
      '附加：灼烧 · 每回合 12 点伤害 · 持续 2 回合',
      '附加：护法 · 替队友挡下攻击 · 持续 2 回合',
      '附加：火伤 · 120% 火属性伤害',
    ];
    menu.entries.forEach((entry, index) => {
      expect(entry, `无素材宝物行 ${entry.id}`).toMatchObject({
        enabled: true,
        iconKind: 'artifact',
        iconGlyph: glyphs[index],
        iconUsesArt: false,
      });
      expect(entry.effectChips, '无素材下效果胶囊仍完整').toHaveLength(2);
      expect(entry.effectChips![0]!.key).toBe('main');
      expect(entry.effectChips![1]!.text).toBe(extras[index]);
      expectInSafeFrame(entry.rect, `无素材宝物行 ${entry.id}`);
    });
    expect(menu.entries.every((e) => e.iconUsesArt === false), '全程不误报真图').toBe(true);
    await page.waitForTimeout(150);
    await saveScreenshot(page, testInfo, 'v241-11-no-assets-fallback');

    // 无素材下题卷头部图标仍可用（宝物题 headerIcon artifact）；textFit 仍贴合、题卷固定。
    await clickButton(page, snap.buttons[`menu-${FIRE}`]!, 200);
    await page.waitForFunction(() => window.__XIXING__?.getSnapshot().combat?.question !== null, null, { timeout: 9000 });
    await page.waitForTimeout(160);
    snap = await snapshot(page);
    const q = snap.combat!.question!;
    expect(q.kind).toBe('action');
    expect(q.header).toContain('宝物');
    expect(q.header).toContain('火尖枪');
    expect(q.headerIcon).toEqual({ kind: 'artifact', id: FIRE, name: '火尖枪' });
    assertQuestionBase(q, '无素材火尖枪题卷');
    await saveScreenshot(page, testInfo, 'v241-11b-no-assets-question');
    expect(collector.errors.filter((entry) => entry.includes('[pageerror]')), '无素材态不应有页面级异常').toEqual([]);
    expect(
      collector.errors.filter(
        (entry) => entry.includes('[console.error]') && !/Failed to load resource|net::ERR|ERR_ABORTED/i.test(entry),
      ),
    ).toEqual([]);
  });
});
