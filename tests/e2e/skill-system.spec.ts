import { expect, test, type Page } from '@playwright/test';
import type { DebugSnapshot } from '../../src/app/debug';
import {
  chooseCombatOption,
  clickButton,
  collectErrors,
  expectNoErrors,
  fightToEnd,
  gotoCombat,
  gotoMenu,
  saveScreenshot,
  snapshot,
  waitForScene,
} from './helpers';
import { makeSaveV3, seedSave } from './presets';

/**
 * 技能系统（issue #4 / docs/22 §10.3 验收口径）E2E，全确定性路径（全部答对）：
 * s1 技能册菜单分组与「气不足」禁用、攒气后解禁；s2 七十二变形态面板/徽标/收法回常身/形态招式；
 * s3 三十六变巨猪：普攻变「巨豕冲拱」+ 钉钯技形态限制；s4 毫毛分身徽标/冷却与追加攻击表现；
 * s5 唐僧口诵：紧箍咒自动锁定悟空、多心经全队护盾、度亡真言目标点选（V2.4.2：非亡灵目标仅净化、无伤害）；
 * s6 白龙马银鬃冲阵；s7 红孩儿 Boss 阶段「五辆车阵」与敌技预警；
 * s8 白骨精跨阶段致命留 1 血进「解尸法」；s9 非妖对局（刘洪）普攻流程回归；
 * s10 修行页角色技能册明细。
 * 断言全部走 debug 快照（window.__XIXING__.getSnapshot()）。
 *
 * 口径说明（如实）：
 * - 悟空持觔斗云（firstStrike），多人队伍首动是悟空而非唐僧；本轮序差异已计入各用例流程。
 * - 战斗技能菜单的「气耗/冷却/次数/目标类型」明细渲染在菜单行副标题，debug 快照的
 *   menu.entries 只暴露 id/label/enabled/reason/group，故气耗类断言经 reason 文案
 *   （气不足（需 N）/冷却中（剩N）/形态限制）覆盖；修行页技能册明细层的出处文本同理，
 *   只经行名按钮（sys-detail-*）断言。
 */

/** nan 28（红孩儿+牛魔王 双妖）常驻演练场：五人全员在线（沙僧第 16 难后入队）。 */
const NAN_ARENA = 28;

/** 等待战斗快照满足页面上下文表达式（s = 当前快照，仅 combat 非空时求值）。 */
async function waitCombatExpr(page: Page, expr: string, timeout = 10_000): Promise<void> {
  await page.waitForFunction(
    (expression) => {
      const s = window.__XIXING__?.getSnapshot();
      if (!s?.combat) return false;
      // 表达式仅引用本快照字段（如 s.combat.question !== null）。
      return Boolean(eval(expression));
    },
    expr,
    { timeout },
  );
}

/** 等待我方行动可操作（行动按钮可用 = 无题/无面板/无演出），返回快照。 */
async function awaitPartyTurn(page: Page): Promise<DebugSnapshot> {
  await page.waitForFunction(
    () => {
      const s = window.__XIXING__?.getSnapshot();
      return (
        s?.scene === 'CombatScene' &&
        Boolean(s.combat) &&
        !s.combat!.result &&
        s.buttons['action-attack']?.enabled === true
      );
    },
    null,
    { timeout: 15_000 },
  );
  await page.waitForTimeout(120);
  return snapshot(page);
}

/** 点击行动按钮后等待判定题出现并答对。 */
async function clickActionAndAnswer(page: Page, buttonId: string): Promise<DebugSnapshot> {
  const snap = await awaitPartyTurn(page);
  const button = snap.buttons[buttonId];
  expect(button?.enabled, `${buttonId} 应可点击`).toBe(true);
  await clickButton(page, button!, 150);
  await waitCombatExpr(page, `s.combat.question !== null`, 8_000);
  await page.waitForTimeout(120);
  return chooseCombatOption(page, true);
}

/** 当前行动者普攻（答对）。 */
async function doAttack(page: Page): Promise<DebugSnapshot> {
  return clickActionAndAnswer(page, 'action-attack');
}

/** 当前行动者防御（答对，用于攒气/让位/保敌方不死）。 */
async function doDefend(page: Page): Promise<DebugSnapshot> {
  return clickActionAndAnswer(page, 'action-defend');
}

/** 打开技能子菜单（断言已打开），返回快照。 */
async function openSkillMenu(page: Page): Promise<DebugSnapshot> {
  const snap = await awaitPartyTurn(page);
  expect(snap.buttons['action-skill']?.enabled, '技能按钮应可用').toBe(true);
  await clickButton(page, snap.buttons['action-skill']!, 150);
  await waitCombatExpr(page, `s.combat.menu?.kind === 'skill'`, 6_000);
  await page.waitForTimeout(150);
  return snapshot(page);
}

/** 关闭技能子菜单。 */
async function closeSkillMenu(page: Page): Promise<DebugSnapshot> {
  const snap = await snapshot(page);
  await clickButton(page, snap.buttons['menu-close']!, 150);
  await waitCombatExpr(page, `s.combat.menu === null`, 6_000);
  return snapshot(page);
}

/** 推进战斗直到轮到指定角色行动（其余角色一律防御答对；敌方防守题一律答对）。 */
async function advanceToActor(page: Page, actorId: string, maxSteps = 80): Promise<DebugSnapshot> {
  for (let step = 0; step < maxSteps; step += 1) {
    const snap = await snapshot(page);
    const combat = snap.combat;
    expect(combat, '战斗快照应存在').toBeTruthy();
    if (combat!.result) throw new Error(`战斗已结束（${combat!.result}），未等到 ${actorId} 行动`);
    if (combat!.question) {
      await chooseCombatOption(page, true);
      continue;
    }
    if (snap.buttons['action-attack']?.enabled) {
      if (combat!.activeActorId === actorId) return snap;
      await doDefend(page);
      continue;
    }
    await page.waitForTimeout(200);
  }
  throw new Error(`未在 ${maxSteps} 步内等到 ${actorId} 行动`);
}

/** 从技能菜单点选技能；视流程弹形态面板/目标面板则一并点选，最后答对判定题。 */
async function castSkillFromMenu(
  page: Page,
  entryId: string,
  options: { formId?: string; targetId?: string } = {},
): Promise<DebugSnapshot> {
  const menu = await openSkillMenu(page);
  const button = menu.buttons[`menu-${entryId}`];
  expect(button, `技能菜单应有 ${entryId}`).toBeTruthy();
  expect(button!.enabled, `${entryId} 应可用`).toBe(true);
  await clickButton(page, button!, 200);
  if (options.formId) {
    await waitCombatExpr(page, `s.combat.formPick != null`, 6_000);
    await page.waitForTimeout(150);
    const pick = await snapshot(page);
    const formButton = pick.buttons[`form-${options.formId}`];
    expect(formButton, `形态面板应有 ${options.formId}`).toBeTruthy();
    await clickButton(page, formButton!, 200);
  }
  if (options.targetId) {
    await waitCombatExpr(page, `s.combat.targetPick != null`, 6_000);
    await page.waitForTimeout(150);
    const pick = await snapshot(page);
    const targetButton = pick.buttons[`target-${options.targetId}`];
    expect(targetButton, `目标面板应有 ${options.targetId}`).toBeTruthy();
    await clickButton(page, targetButton!, 200);
  }
  await waitCombatExpr(page, `s.combat.question !== null`, 8_000);
  await page.waitForTimeout(120);
  await chooseCombatOption(page, true);
  return snapshot(page);
}

/** 开启快速战斗加速（演出加速不影响快照断言口径）。 */
async function enableFastCombat(page: Page): Promise<void> {
  const snap = await snapshot(page);
  if (snap.combat?.fastCombat) return;
  expect(snap.buttons['fast-toggle']).toBeTruthy();
  await clickButton(page, snap.buttons['fast-toggle']!, 200);
}

/** 关闭快速战斗：fast 模式会清空 plan.beats（仅保留关键音效），beats 级断言前须临时关快速。 */
async function disableFastCombat(page: Page): Promise<void> {
  const snap = await snapshot(page);
  if (!snap.combat?.fastCombat) return;
  await clickButton(page, snap.buttons['fast-toggle']!, 200);
}

test.describe('技能系统（issue #4 · V2.4）E2E 验收', () => {
  test('s1 · 技能册菜单：分组（招式/变化/分身/口诵/装备护持）、气不足禁用、攒气后解禁', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    await gotoCombat(page, NAN_ARENA, '基础');
    await enableFastCombat(page);

    // 首动悟空（觔斗云 firstStrike，气 0）：菜单分组与气不足禁用原因。
    let snap = await awaitPartyTurn(page);
    expect(snap.combat!.activeActorId).toBe('sun-wukong');
    expect(snap.combat!.qi).toBe(0);
    snap = await openSkillMenu(page);
    expect(snap.combat!.menu!.title).toContain('技能');
    const wukongEntries = snap.combat!.menu!.entries;
    expect(new Set(wukongEntries.map((entry) => entry.group))).toEqual(new Set(['招式', '变化', '分身']));
    expect(wukongEntries.find((e) => e.id === 'jingubang-fa')).toMatchObject({
      group: '招式', enabled: false, reason: '气不足（需 40）',
    });
    expect(wukongEntries.find((e) => e.id === 'qishier-bian')).toMatchObject({
      group: '变化', enabled: false, reason: '气不足（需 50）',
    });
    expect(wukongEntries.find((e) => e.id === 'shenwai-shenfa')).toMatchObject({
      group: '分身', enabled: false, reason: '气不足（需 60）',
    });
    expect(wukongEntries.find((e) => e.id === 'dingshen-fa')).toMatchObject({
      group: '招式', enabled: false, reason: '气不足（需 80）',
    });
    await saveScreenshot(page, testInfo, 's1-skill-menu-low-qi');
    await closeSkillMenu(page);

    // 悟空防御答对攒气（气 0 → 20），其余人防御；轮到唐僧（气满）：口诵/装备护持组全解禁。
    await doDefend(page);
    await advanceToActor(page, 'tang-sanzang');
    snap = await openSkillMenu(page);
    expect(snap.combat!.qi).toBeGreaterThanOrEqual(80);
    const tangEntries = snap.combat!.menu!.entries;
    expect(new Set(tangEntries.map((entry) => entry.group))).toEqual(new Set(['口诵', '装备护持']));
    for (const id of ['jinguzhou', 'duoxin-jing', 'duwang-zhenyan']) {
      const entry = tangEntries.find((item) => item.id === id);
      expect(entry, `应有口诵条目 ${id}`).toBeTruthy();
      expect(entry!.group).toBe('口诵');
      expect(entry!.enabled, `${id} 气够后应解禁`).toBe(true);
      expect(entry!.reason).toBeNull();
    }
    expect(tangEntries.find((item) => item.id === 'jiasha-huti')).toMatchObject({
      group: '装备护持', enabled: true, reason: null,
    });
    await closeSkillMenu(page);
    expectNoErrors(collector);
  });

  test('s2 · 七十二变：5 形态面板 → 麻雀入形 → 徽标/收法回常身/形态招式/棒法禁用', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    await gotoCombat(page, NAN_ARENA, '基础');
    await enableFastCombat(page);

    // 攒气：悟空首轮普攻（气 → 20），次轮气满。
    await advanceToActor(page, 'sun-wukong');
    await doAttack(page);
    await advanceToActor(page, 'sun-wukong');

    // 选七十二变 → 形态选择面板：5 形态，技能 id 与按钮齐全。
    const menu = await openSkillMenu(page);
    await clickButton(page, menu.buttons['menu-qishier-bian']!, 200);
    await waitCombatExpr(page, `s.combat.formPick != null`, 6_000);
    await page.waitForTimeout(150);
    await page.waitForFunction(
      () => (window.__XIXING__?.getSnapshot().combat?.formArt?.pickIconsShown?.length ?? 0) === 5,
      null,
      { timeout: 8_000 },
    );
    let snap = await snapshot(page);
    expect(snap.combat!.formPick).toEqual({
      skillId: 'qishier-bian',
      formIds: ['wukong-sparrow', 'wukong-fish', 'wukong-temple', 'wukong-bug', 'wukong-fake-ox'],
    });
    for (const formId of snap.combat!.formPick!.formIds) {
      expect(snap.buttons[`form-${formId}`], `形态按钮 ${formId}`).toBeTruthy();
    }
    expect([...(snap.combat!.formArt?.pickIconsShown ?? [])].sort()).toEqual(
      [...snap.combat!.formPick!.formIds].sort(),
    );
    expect(snap.combat!.formArt?.iconsLoaded ?? []).toHaveLength(7);
    await saveScreenshot(page, testInfo, 's2-form-pick');
    const qiBefore = snap.combat!.qi;
    await clickButton(page, snap.buttons['form-wukong-sparrow']!, 200);

    // 麻雀入形（变化 target=none，直接答题）→ 徽标出现形态名与剩余行动数，气耗 50。
    await waitCombatExpr(page, `s.combat.question !== null`, 8_000);
    await chooseCombatOption(page, true);
    snap = await snapshot(page);
    expect(snap.combat!.unitBadges?.['sun-wukong']?.some((text) => text.includes('「麻雀」剩'))).toBe(true);
    expect(snap.combat!.qi).toBe(qiBefore - 50);
    expect(
      snap.combat!.party.find((unit) => unit.id === 'sun-wukong')?.portraitFormId,
      '入形后场上立绘应切为麻雀',
    ).toBe('wukong-sparrow');
    await saveScreenshot(page, testInfo, 's2-form-sparrow');

    // 下轮悟空：菜单出现「收法回常身」与形态招式组，金箍棒法被形态限制禁用。
    // （先关快速战斗：fast 模式清空 plan.beats，后面形态招式的 beats 断言需要常规演出；
    //   菜单/面板打开时点 HUD 会落在 scrim 上，须在无面板时切换。）
    await advanceToActor(page, 'sun-wukong');
    await disableFastCombat(page);
    snap = await openSkillMenu(page);
    const entries = snap.combat!.menu!.entries;
    const dismiss = entries.find((entry) => entry.id === '__dismiss__');
    expect(dismiss?.label).toContain('收法回常身');
    expect(dismiss?.label).toContain('麻雀');
    expect(dismiss?.enabled).toBe(true);
    expect(dismiss?.group).toBe('变化');
    const formSkill = entries.find((entry) => entry.id === 'formskill:wukong-sparrow:0');
    expect(formSkill?.label).toBe('穿林疾啄');
    expect(formSkill?.group).toBe('形态招式');
    expect(formSkill?.enabled).toBe(true);
    const staffSkill = entries.find((entry) => entry.id === 'jingubang-fa');
    expect(staffSkill?.enabled).toBe(false);
    expect(staffSkill?.reason).toContain('形态限制');

    // 形态招式「穿林疾啄」：敌方单体 → 目标面板（菜单直选形态招式时 formId 为空，
    // 形态上下文由 entryId 的 formskill:<formId>:<i> 携带）。
    await clickButton(page, snap.buttons['menu-formskill:wukong-sparrow:0']!, 200);
    await waitCombatExpr(page, `s.combat.targetPick != null`, 6_000);
    await page.waitForTimeout(150);
    snap = await snapshot(page);
    expect(snap.combat!.targetPick).toMatchObject({
      entryId: 'formskill:wukong-sparrow:0',
      formId: null,
    });
    expect(snap.combat!.targetPick!.legalTargetIds).toHaveLength(2);
    const targetId = snap.combat!.targetPick!.legalTargetIds[0]!;
    await clickButton(page, snap.buttons[`target-${targetId}`]!, 200);
    await waitCombatExpr(page, `s.combat.question !== null`, 8_000);
    await chooseCombatOption(page, true);
    snap = await snapshot(page);
    // 形内行动表现走 forms 区块（条目名=形态名），起手字幕为形态招式名。
    expect(snap.combat!.lastPlan?.entryName).toBe('麻雀');
    expect(snap.combat!.lastPlan?.beats.some((beat) => beat.text === '穿林疾啄')).toBe(true);
    await enableFastCombat(page);

    // 收尾：整场全对打胜，无报错。
    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    expectNoErrors(collector);
  });

  test('s3 · 三十六变巨猪：入形徽标、普攻变「巨豕冲拱」、钉钯技形态限制禁用', async ({ page }) => {
    const collector = collectErrors(page);
    await gotoCombat(page, NAN_ARENA, '基础');
    await enableFastCombat(page);

    // 八戒首轮（悟空/白龙马防御攒气 → 气 50）→ 三十六变 → 巨猪。
    await advanceToActor(page, 'zhu-bajie');
    const menu = await openSkillMenu(page);
    await clickButton(page, menu.buttons['menu-sanshiliu-bian']!, 200);
    await waitCombatExpr(page, `s.combat.formPick != null`, 6_000);
    await page.waitForTimeout(150);
    await page.waitForFunction(
      () => (window.__XIXING__?.getSnapshot().combat?.formArt?.pickIconsShown?.length ?? 0) === 2,
      null,
      { timeout: 8_000 },
    );
    let snap = await snapshot(page);
    expect(snap.combat!.formPick).toEqual({
      skillId: 'sanshiliu-bian',
      formIds: ['bajie-boar', 'bajie-rock'],
    });
    expect(snap.combat!.formArt?.pickIconsShown).toHaveLength(2);
    await clickButton(page, snap.buttons['form-bajie-boar']!, 200);
    await waitCombatExpr(page, `s.combat.question !== null`, 8_000);
    await chooseCombatOption(page, true);
    snap = await snapshot(page);
    expect(snap.combat!.unitBadges?.['zhu-bajie']?.some((text) => text.includes('「巨猪」剩'))).toBe(true);
    expect(
      snap.combat!.party.find((unit) => unit.id === 'zhu-bajie')?.portraitFormId,
      '入形后场上立绘应切为巨猪',
    ).toBe('bajie-boar');

    // 下轮八戒：钉钯两技被形态限制禁用，形态招式「拱开稀柿」可用。
    await advanceToActor(page, 'zhu-bajie');
    snap = await openSkillMenu(page);
    const entries = snap.combat!.menu!.entries;
    for (const id of ['jiuchi-hengpa', 'daoda-yipa']) {
      const entry = entries.find((item) => item.id === id);
      expect(entry?.enabled, `${id} 巨猪形态中应禁用`).toBe(false);
      expect(entry?.reason).toContain('形态限制');
    }
    expect(entries.find((entry) => entry.id === 'formskill:bajie-boar:0')?.label).toBe('拱开稀柿');
    expect(entries.find((entry) => entry.id === '__dismiss__')?.label).toContain('收法回常身');
    await closeSkillMenu(page);

    // 巨猪形态普攻 → 起手字幕为形态普攻名「巨豕冲拱」（beats 级断言需常规演出，临时关快速战斗）。
    await disableFastCombat(page);
    snap = await doAttack(page);
    expect(snap.combat!.lastPlan?.beats.some((beat) => beat.text === '巨豕冲拱')).toBe(true);
    expect(snap.combat!.lastPlan?.signatureSfx, '巨猪普攻应播专用音而非入形签名').toBe('atk-form-bajie-boar');
    expect(snap.combat!.lastPlan?.sfx).toContain('atk-form-bajie-boar');
    expect(snap.combat!.party.find((unit) => unit.id === 'zhu-bajie')?.portraitFormId).toBe('bajie-boar');
    await enableFastCombat(page);

    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    expectNoErrors(collector);
  });

  test('s4 · 毫毛分身：身外身法召 2 分身 → 徽标「毫毛×2」→ 冷却禁用 → 答对普攻带分身追加表现', async ({
    page,
  }) => {
    const collector = collectErrors(page);
    await gotoCombat(page, NAN_ARENA, '基础');
    await enableFastCombat(page);

    // 攒气：悟空首轮普攻（气 → 20），次轮气满 ≥ 60。
    await advanceToActor(page, 'sun-wukong');
    await doAttack(page);
    await advanceToActor(page, 'sun-wukong');

    // 身外身法（target=none 直接答题）→ 毫毛×2 徽标，气耗 60。
    let snap = await awaitPartyTurn(page);
    const qiBefore = snap.combat!.qi;
    snap = await castSkillFromMenu(page, 'shenwai-shenfa');
    expect(snap.combat!.unitBadges?.['sun-wukong']?.some((text) => text.includes('毫毛×2'))).toBe(true);
    expect(snap.combat!.qi).toBe(qiBefore - 60);

    // 下轮悟空：分身技能进入冷却（菜单禁用原因「冷却中（剩N）」）。
    await advanceToActor(page, 'sun-wukong');
    snap = await openSkillMenu(page);
    const recast = snap.combat!.menu!.entries.find((entry) => entry.id === 'shenwai-shenfa');
    expect(recast?.enabled).toBe(false);
    expect(recast?.reason).toMatch(/^冷却中（剩\d+）$/);
    await closeSkillMenu(page);

    // 答对普攻 → 每个分身追加一击：lastPlan 出现分身追加表现（残影 fx 源=action，每分身一拍；
    // fast 模式清空 beats，临时关快速战斗取完整时间轴）。
    await disableFastCombat(page);
    snap = await doAttack(page);
    const cloneBeats = (snap.combat!.lastPlan?.beats ?? []).filter(
      (beat) => beat.fx === 'fx-dodge-afterimage' && beat.source === 'action',
    );
    expect(cloneBeats.length, '应有 2 拍分身追加表现').toBeGreaterThanOrEqual(2);
    expect(snap.combat!.unitBadges?.['sun-wukong']?.some((text) => text.includes('毫毛×2'))).toBe(true);
    await enableFastCombat(page);

    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    expectNoErrors(collector);
  });

  test('s5 · 唐僧口诵：紧箍咒自动锁定悟空、多心经全队护盾、度亡真言点选目标', async ({ page }) => {
    const collector = collectErrors(page);
    await gotoCombat(page, NAN_ARENA, '基础');
    await enableFastCombat(page);

    // 唐僧首轮普攻（答对），其余人防御攒气；次轮气满。
    await advanceToActor(page, 'tang-sanzang');
    await doAttack(page);
    await advanceToActor(page, 'tang-sanzang');

    // 紧箍儿咒：合法目标仅悟空 → 不弹目标面板直接答题（自动锁定）。
    let snap = await openSkillMenu(page);
    await clickButton(page, snap.buttons['menu-jinguzhou']!, 200);
    await waitCombatExpr(page, `s.combat.question !== null`, 8_000);
    snap = await snapshot(page);
    expect(snap.combat!.targetPick ?? null, '紧箍咒唯一合法目标应自动锁定、不出现目标面板').toBeNull();
    expect(snap.combat!.question?.kind).toBe('action');
    await chooseCombatOption(page, true);
    snap = await snapshot(page);
    expect(snap.combat!.lastPlan?.targetIds).toEqual(['sun-wukong']);
    expect(snap.combat!.party.find((u) => u.id === 'sun-wukong')?.statuses).toContain('attackUp');

    // 多心经（全体友方）：答对后全队护盾。
    await advanceToActor(page, 'tang-sanzang');
    snap = await castSkillFromMenu(page, 'duoxin-jing');
    const aliveParty = snap.combat!.party.filter((u) => u.hp > 0);
    expect(aliveParty.length).toBeGreaterThanOrEqual(4);
    for (const unit of aliveParty) {
      expect(unit.statuses, `${unit.name} 应获得护盾`).toContain('shield');
    }

    // 度亡真言（单体敌方）：目标面板列出全部存活敌方，点选其一。
    await advanceToActor(page, 'tang-sanzang');
    snap = await openSkillMenu(page);
    await clickButton(page, snap.buttons['menu-duwang-zhenyan']!, 200);
    await waitCombatExpr(page, `s.combat.targetPick != null`, 6_000);
    await page.waitForTimeout(150);
    snap = await snapshot(page);
    const aliveEnemies = snap.combat!.enemies.filter((u) => u.hp > 0).map((u) => u.id);
    expect(snap.combat!.targetPick).toMatchObject({ entryId: 'duwang-zhenyan', formId: null });
    expect(snap.combat!.targetPick!.legalTargetIds).toEqual(aliveEnemies);
    expect(aliveEnemies.length).toBe(2);
    const chosen = aliveEnemies[0]!;
    const hpBefore = snap.combat!.enemies.find((u) => u.id === chosen)!.hp;
    await clickButton(page, snap.buttons[`target-${chosen}`]!, 200);
    await waitCombatExpr(page, `s.combat.question !== null`, 8_000);
    await chooseCombatOption(page, true);
    snap = await snapshot(page);
    expect(snap.combat!.lastPlan?.targetIds).toEqual([chosen]);
    expect(snap.combat!.lastPlan?.entryName).toBe('度亡真言');
    // V2.4.2 审核口径：度亡真言仅对带 undead trait 的目标结算伤害（×2）；红孩儿/牛魔王均非亡灵，
    // 仍可选为目标并正常消耗判定，但只保留净化、不造成伤害。
    expect(snap.combat!.enemies.find((u) => u.id === chosen)!.hp, '非亡灵目标不受度亡真言伤害').toBe(hpBefore);

    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    expectNoErrors(collector);
  });

  test('s6 · 白龙马：银鬃冲阵点选目标答对生效（伤害 + 气耗 30）', async ({ page }) => {
    const collector = collectErrors(page);
    await gotoCombat(page, NAN_ARENA, '基础');
    await enableFastCombat(page);

    // 白龙马首轮防御（攒气），次轮气满 → 菜单中银鬃冲阵解禁。
    await advanceToActor(page, 'bailongma');
    await doDefend(page);
    await advanceToActor(page, 'bailongma');
    let snap = await openSkillMenu(page);
    const yinzong = snap.combat!.menu!.entries.find((entry) => entry.id === 'yinzong-chongzhen');
    expect(yinzong?.group).toBe('招式');
    expect(yinzong?.enabled).toBe(true);
    const qiBefore = snap.combat!.qi;
    const hpBefore = snap.combat!.enemies.find((u) => u.id === 'enemy-28-0')!.hp;
    await closeSkillMenu(page);

    // 银鬃冲阵：目标面板点选 → 答对 → 目标掉血、气耗 30、表现名正确。
    snap = await castSkillFromMenu(page, 'yinzong-chongzhen', { targetId: 'enemy-28-0' });
    expect(snap.combat!.lastPlan?.entryName).toBe('银鬃冲阵');
    expect(snap.combat!.lastPlan?.targetIds).toEqual(['enemy-28-0']);
    expect(snap.combat!.enemies.find((u) => u.id === 'enemy-28-0')!.hp).toBeLessThan(hpBefore);
    expect(snap.combat!.qi).toBe(qiBefore - 30);

    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    expectNoErrors(collector);
  });

  test('s7 · 红孩儿（nan 30）：敌技预警显示技能名，血压过 0.55 阈值进「五辆车阵」', async ({ page }) => {
    const collector = collectErrors(page);
    await gotoCombat(page, 30, '基础');
    await enableFastCombat(page);
    let snap = await snapshot(page);
    expect(snap.combat!.enemies.map((u) => u.name)).toEqual(['红孩儿']);
    expect(snap.combat!.bossPhaseName ?? null).toBeNull();

    // 全员普攻全对压血；防守判定题出现时记录敌技预警（红孩儿首动必用技：三昧真火/火尖枪）。
    let warnSeen: string | null = null;
    let phaseSeen: string | null = null;
    for (let step = 0; step < 120 && !phaseSeen; step += 1) {
      snap = await snapshot(page);
      const combat = snap.combat!;
      if (combat.result) break;
      if (combat.bossPhaseName) phaseSeen = combat.bossPhaseName;
      if (combat.question) {
        if (combat.question.kind === 'defense' && combat.enemySkillWarn && !warnSeen) {
          warnSeen = combat.enemySkillWarn;
        }
        await chooseCombatOption(page, true);
        continue;
      }
      if (snap.buttons['action-attack']?.enabled) {
        await doAttack(page);
        continue;
      }
      await page.waitForTimeout(200);
    }
    expect(warnSeen, '敌方首动应用技并显示预警').toBeTruthy();
    expect(warnSeen!).toContain('红孩儿 施展「');
    expect(warnSeen!).toMatch(/三昧真火|火尖枪|烈火浓烟/);
    expect(phaseSeen).toBe('五辆车阵');

    // 阶段后收尾打胜。
    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    expectNoErrors(collector);
  });

  test('s8 · 白骨精（nan 20）：致命一击每次只进下一阶段并留 1 血（二戏→三戏→解尸法），再补刀获胜', async ({
    page,
  }, testInfo) => {
    testInfo.setTimeout(240_000);
    const collector = collectErrors(page);
    await gotoCombat(page, 20, '基础');
    await enableFastCombat(page);
    let snap = await snapshot(page);
    expect(snap.combat!.enemies.map((u) => u.name)).toEqual(['白骨精']);

    /**
     * 确定性脚本（与 V2.4.2 引擎口径一致）：
     * - 连对 < 24 时全员防御攒连对；之后仅悟空进攻，其余防御；
     * - 悟空持如意金箍棒「神珍显威」：连对 ≥2 时伤害 ×1.15（comboDamagePct 0.15，V2.4.1 主线被动）；
     * - 火眼金睛（seeThrough 3）自动识破白骨精三个 disguise 阶段，阶段 dmgTakenPct 均失效（按 0 计）；
     * - 每次受击最多进入下一个阶段：先以普攻把气血压入「二戏·老妇」区间（非致命），
     *   再在 (20%, 45%] 窗口用金箍棒法打出致命一击 → 只进「三戏·老翁」并留 1 血（不直跳解尸法）；
     *   悟空再补一刀 → 进「解尸法」且仍留 1 血；最后一击击败。
     */
    const COMBO_TIERS = [1, 1.25, 1.5, 2];
    const WUKONG_COMBO_BONUS = 1.15; // 如意金箍棒·神珍显威（comboDamagePct，准备阶段已注入）
    let savedAtOne = false;
    let sawJieshifa = false;
    for (let step = 0; step < 300; step += 1) {
      snap = await snapshot(page);
      const combat = snap.combat!;
      if (combat.result) break;
      if (combat.question) {
        await chooseCombatOption(page, true);
        continue;
      }
      if (!snap.buttons['action-attack']?.enabled) {
        await page.waitForTimeout(150);
        continue;
      }
      if (combat.combo < 24) {
        await doDefend(page);
        continue;
      }
      if (combat.activeActorId !== 'sun-wukong') {
        await doDefend(page);
        continue;
      }
      const boss = combat.enemies[0]!;
      const comboNext = combat.combo + 1;
      const normalDmg = Math.ceil(
        (boss.maxHp / 22.5) * COMBO_TIERS[Math.min(comboNext - 1, 3)]! * WUKONG_COMBO_BONUS,
      );
      const skillDmg = Math.ceil((boss.maxHp / 22.5) * 1.3 * (1 + 0.25 * (comboNext - 1)) * WUKONG_COMBO_BONUS);
      const phase = combat.bossPhaseName ?? null;
      if (phase === null) {
        // 进入「二戏·老妇」：只用普攻，确保非致命（保留高气血用于下一步跨两阈值验证）。
        expect(boss.hp, '进入二戏前应保持高气血（普攻不得提前致命）').toBeGreaterThan(normalDmg);
        await doAttack(page);
        continue;
      }
      if (phase === '二戏·老妇') {
        // 在 (20%, 45%] 窗口内打出致命一击：新口径只进「三戏·老翁」并留 1 血，绝不一次跳到解尸法。
        if (!savedAtOne && boss.hp > 0.2 * boss.maxHp && boss.hp <= skillDmg && combat.qi >= 40) {
          snap = await castSkillFromMenu(page, 'jingubang-fa');
          expect(snap.combat!.enemies[0]!.hp, '致命跨阶段应留 1 点气血').toBe(1);
          expect(snap.combat!.bossPhaseName, '每次受击只进入下一个阶段（二戏 → 三戏）').toBe('三戏·老翁');
          savedAtOne = true;
          continue;
        }
        expect(boss.hp, '尚未进入致命窗口时应继续普攻压血').toBeGreaterThan(normalDmg);
        await doAttack(page);
        continue;
      }
      if (phase === '三戏·老翁') {
        // 再补一刀：跨入 0.2 阈值 → 进入解尸法，仍按「致命跨阶段留 1 血」处理。
        snap = await doAttack(page);
        expect(snap.combat!.enemies[0]!.hp, '解尸法阶段同样留 1 点气血').toBe(1);
        expect(snap.combat!.bossPhaseName).toBe('解尸法');
        await saveScreenshot(page, testInfo, 's8-jieshifa-1hp');
        sawJieshifa = true;
        continue;
      }
      if (phase === '解尸法') {
        // 最后一刀：阶段耗尽，正常击杀。
        await doAttack(page);
        continue;
      }
      await doDefend(page);
    }
    expect(savedAtOne, '应触发二戏的致命一击留 1 血并只进下一阶段').toBe(true);
    expect(sawJieshifa, '应由三戏补刀进入解尸法（仍留 1 血）').toBe(true);

    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    expectNoErrors(collector);
  });

  test('s9 · 非妖对局（nan 2 刘洪）：无技能菜单异常、普攻/防守流程与旧版一致', async ({ page }) => {
    const collector = collectErrors(page);
    await gotoCombat(page, 2, '基础');
    await enableFastCombat(page);
    let snap = await snapshot(page);
    expect(snap.combat!.party.map((u) => u.name)).toEqual(['唐僧']);
    expect(snap.combat!.enemies.map((u) => u.name)).toEqual(['刘洪']);

    // 首回合唐僧（气 0）：技能菜单可正常打开，全部条目禁用（紧箍咒因悟空未入队显示「无合法目标」，
    // 其余气不足），无异常。
    snap = await openSkillMenu(page);
    const entries = snap.combat!.menu!.entries;
    expect(new Set(entries.map((entry) => entry.group))).toEqual(new Set(['口诵', '装备护持']));
    for (const entry of entries) {
      expect(entry.enabled).toBe(false);
      expect(entry.reason).toMatch(entry.id === 'jinguzhou' ? /^无合法目标$/ : /^气不足（需 \d+）$/);
    }
    await closeSkillMenu(page);

    // 完整打完：普攻/防守全对；刘洪无技能 → 每次防守判定预警均为 null。
    let defenseChecks = 0;
    for (let step = 0; step < 60; step += 1) {
      snap = await snapshot(page);
      const combat = snap.combat!;
      if (combat.result) break;
      if (combat.question) {
        if (combat.question.kind === 'defense') {
          expect(combat.enemySkillWarn ?? null, '无技敌人防守题不应有预警').toBeNull();
          defenseChecks += 1;
        }
        await chooseCombatOption(page, true);
        continue;
      }
      if (snap.buttons['action-attack']?.enabled) {
        await doAttack(page);
        continue;
      }
      await page.waitForTimeout(200);
    }
    expect(snap.combat?.result).toBe('victory');
    expect(defenseChecks).toBeGreaterThanOrEqual(1);
    expectNoErrors(collector);
  });

  test('s10 · 修行页技能册：角色 slot 打开明细层，分组条目（主动/形态/被动）齐全可关闭', async ({
    page,
  }, testInfo) => {
    const collector = collectErrors(page);
    // 预置前 19 难点亮 → 五人全部入队（角色 slot 才出现）。
    await seedSave(page, makeSaveV3({ nanCount: 19 }));
    await gotoMenu(page);
    let snap = await snapshot(page);
    await clickButton(page, snap.buttons.training!, 400);
    await waitForScene(page, 'TrainingScene');
    snap = await snapshot(page);
    for (const id of ['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing']) {
      expect(snap.buttons[`party-${id}`], `修行页应有角色 slot ${id}`).toBeTruthy();
    }

    // 悟空技能册：主动技 + 5 形态子条目 + 神通被动。
    await clickButton(page, snap.buttons['party-sun-wukong']!, 300);
    await page.waitForFunction(
      () => Boolean(window.__XIXING__?.getSnapshot().buttons['sys-detail-jingubang-fa']),
      null,
      { timeout: 6_000 },
    );
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    expect(snap.buttons['sys-detail-jingubang-fa']?.label).toBe('如意金箍棒法');
    expect(snap.buttons['sys-detail-qishier-bian']?.label).toBe('七十二变');
    expect(snap.buttons['sys-detail-shenwai-shenfa']?.label).toBe('身外身法·毫毛化身');
    expect(snap.buttons['sys-detail-dingshen-fa']?.label).toBe('定身法');
    const wukongForms = Object.keys(snap.buttons).filter((key) => key.startsWith('sys-detail-form:wukong-'));
    expect(wukongForms).toHaveLength(5);
    expect(snap.buttons['sys-detail-form:wukong-sparrow']?.label).toBe('↳ 形态 · 麻雀');
    expect(snap.buttons['sys-detail-form:wukong-temple']?.label).toBe('↳ 形态 · 土地庙');
    const wukongPassives = Object.keys(snap.buttons).filter((key) => key.startsWith('sys-detail-passive:'));
    expect(wukongPassives.length, '悟空应有神通被动条目').toBeGreaterThanOrEqual(1);
    await saveScreenshot(page, testInfo, 's10-skillbook-wukong');
    await clickButton(page, snap.buttons['sys-detail-close']!, 300);
    snap = await snapshot(page);
    expect(snap.buttons['sys-detail-jingubang-fa'], '关闭后明细行应消失').toBeUndefined();

    // 八戒技能册：三十六变与 2 形态子条目。
    await clickButton(page, snap.buttons['party-zhu-bajie']!, 300);
    await page.waitForFunction(
      () => Boolean(window.__XIXING__?.getSnapshot().buttons['sys-detail-sanshiliu-bian']),
      null,
      { timeout: 6_000 },
    );
    await page.waitForTimeout(200);
    snap = await snapshot(page);
    expect(snap.buttons['sys-detail-sanshiliu-bian']?.label).toBe('三十六变');
    expect(snap.buttons['sys-detail-form:bajie-boar']?.label).toBe('↳ 形态 · 巨猪');
    expect(snap.buttons['sys-detail-form:bajie-rock']?.label).toBe('↳ 形态 · 山石');
    await clickButton(page, snap.buttons['sys-detail-close']!, 300);
    expectNoErrors(collector);
  });

  test('s11 · 形态换图与收形音：入形成麻雀立绘 → 主动收法恢复常身并播 form-revert', async ({ page }, testInfo) => {
    testInfo.setTimeout(240_000);
    const collector = collectErrors(page);
    await gotoCombat(page, NAN_ARENA, '基础');
    await enableFastCombat(page);

    // 攒气：悟空首轮普攻（气 → 20），次轮气满 → 七十二变化雀。
    await advanceToActor(page, 'sun-wukong');
    await doAttack(page);
    await advanceToActor(page, 'sun-wukong');
    let snap = await castSkillFromMenu(page, 'qishier-bian', { formId: 'wukong-sparrow' });
    expect(snap.combat!.party.find((unit) => unit.id === 'sun-wukong')?.portraitFormId).toBe('wukong-sparrow');
    await saveScreenshot(page, testInfo, 's11-sparrow-portrait');

    // 下轮悟空：关闭快速战斗后主动收法，查看完整收形拍与 form-revert 音。
    await advanceToActor(page, 'sun-wukong');
    await disableFastCombat(page);
    snap = await openSkillMenu(page);
    expect(snap.buttons['menu-__dismiss__']?.enabled).toBe(true);
    await clickButton(page, snap.buttons['menu-__dismiss__']!, 200);
    await waitCombatExpr(
      page,
      `!s.combat.presentationBusy && !(s.combat.unitBadges?.['sun-wukong'] ?? []).some((t) => t.includes('「麻雀」'))`,
      10_000,
    );
    await page.waitForTimeout(160);
    snap = await snapshot(page);
    expect(snap.combat!.party.find((unit) => unit.id === 'sun-wukong')?.portraitFormId, '收法后应恢复常身立绘').toBeNull();
    expect(snap.combat!.unitBadges?.['sun-wukong']?.some((text) => text.includes('「麻雀」'))).toBe(false);
    expect(snap.combat!.lastPlan?.sfx).toContain('form-revert');
    expect(
      snap.combat!.lastPlan?.beats.some(
        (beat) => beat.formChange?.unitId === 'sun-wukong' && beat.formChange.formId === null,
      ),
    ).toBe(true);
    await saveScreenshot(page, testInfo, 's11-reverted-portrait');

    await enableFastCombat(page);
    snap = await fightToEnd(page, { correct: true, defense: 'correct' });
    expect(snap.combat?.result).toBe('victory');
    expectNoErrors(collector);
  });
});
