import { describe, expect, it } from 'vitest';
import animsConfig from '../../../config/anims.json';
import combatPresentationConfig from '../../../config/combat_presentation.json';
import {
  createCombatAnimator,
  planBossEntrance,
  planEndSequence,
  planPerformance,
  planPhaseEvents,
  resolveAfterimageCount,
  resolvePerformanceProfile,
  type AnimConfig,
  type CombatPresentationConfig,
  type PerformanceInput,
  type PerformanceSnapshot,
  type PlanUnit,
} from '../../../src/domain/rpg/animator';
import { REACTION_KINDS } from '../../../src/domain/rpg/presentationTypes';
import type { CombatEvent, PassiveTriggerRef } from '../../../src/domain/rpg/combat';

const ANIMS = animsConfig as unknown as AnimConfig;
const PRES = combatPresentationConfig as unknown as CombatPresentationConfig;

const TRIGGER_ENTRIES = Object.entries(PRES.entries)
  .filter(([, entry]) => Boolean(entry.trigger))
  .map(([id, entry]) => ({ id, entry, trigger: entry.trigger! }));

function baseUnits(archetype = 'demon'): Record<string, PlanUnit> {
  return {
    'tang-sanzang': { id: 'tang-sanzang', team: 'party', alive: true, isCore: true },
    'sun-wukong': { id: 'sun-wukong', team: 'party', alive: true },
    bailongma: { id: 'bailongma', team: 'party', alive: true },
    'zhu-bajie': { id: 'zhu-bajie', team: 'party', alive: true },
    'sha-wujing': { id: 'sha-wujing', team: 'party', alive: true },
    e1: { id: 'e1', team: 'enemy', alive: true, archetype, attackVariant: 0, isBoss: false },
    e2: { id: 'e2', team: 'enemy', alive: true, archetype, attackVariant: 0, isBoss: false },
  };
}

function snapshotOf(hp: Record<string, number>, extra: Partial<PerformanceSnapshot> = {}): PerformanceSnapshot {
  const units: PerformanceSnapshot['units'] = {};
  for (const [id, value] of Object.entries(hp)) units[id] = { hp: value, maxHp: 100 };
  return { units, qi: 20, maxQi: 100, combo: 0, round: 1, ...extra };
}

function partyInput(overrides: Partial<PerformanceInput> & Pick<PerformanceInput, 'actorId'>): PerformanceInput {
  return {
    kind: 'party-action',
    actionKind: 'attack',
    targetId: 'e1',
    correct: true,
    combo: 1,
    events: [],
    units: baseUnits(),
    eligibleTargetIds: ['e1', 'e2'],
    ...overrides,
  };
}

function enemyInput(overrides: Partial<PerformanceInput> & Pick<PerformanceInput, 'actorId'>): PerformanceInput {
  return {
    kind: 'enemy-action',
    targetId: 'tang-sanzang',
    enemyId: overrides.actorId,
    correct: true,
    combo: 0,
    events: [],
    units: baseUnits(),
    eligibleTargetIds: ['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing'],
    ...overrides,
  };
}

function triggerRef(entryId: string, holderId: string, on: PassiveTriggerRef['on'], reason: PassiveTriggerRef['reason'], extra: Partial<PassiveTriggerRef> = {}): PassiveTriggerRef {
  return { entryId, holderId, on, reason, ...extra };
}

describe('V2.3 定稿 · 时间轴/表现收口（纯逻辑）', () => {
  it('低端机 durationScale：动作/特效时长与 beat 时刻整体压缩，去镜头，模式仍 full', () => {
    const atk = ANIMS.actors.party['tang-sanzang'].attacks['1'];
    const motion = ANIMS.motions[atk.motion]!;
    const full = planPerformance(createCombatAnimator(), partyInput({ actorId: 'tang-sanzang' }), ANIMS, PRES);
    const low = planPerformance(createCombatAnimator({ lowEnd: true }), partyInput({ actorId: 'tang-sanzang' }), ANIMS, PRES);
    expect(low.mode).toBe('full');
    expect(low.lowEnd).toBe(true);
    expect(low.fast).toBe(false);
    expect(low.reduced).toBe(false);
    expect(resolvePerformanceProfile(createCombatAnimator({ lowEnd: true }), ANIMS).durationScale).toBe(ANIMS.degrade.lowEnd.durationScale);
    expect(low.beats.some((b) => b.channel === 'camera')).toBe(false);
    // 数值检查：windup 160→144（E2E p6 同源）
    expect(full.hitFrame).toBe(motion.windup.duration);
    expect(low.hitFrame).toBe(Math.round(motion.windup.duration * 0.9));
    for (const phase of ['windup', 'strike', 'recover'] as const) {
      const lowBeat = low.beats.find((b) => b.channel === 'motion' && b.actorId === 'tang-sanzang' && b.phase === phase);
      const fullBeat = full.beats.find((b) => b.channel === 'motion' && b.actorId === 'tang-sanzang' && b.phase === phase);
      expect(lowBeat, `缺少 ${phase}`).toBeTruthy();
      expect(lowBeat!.duration).toBe(Math.round(fullBeat!.duration! * 0.9));
    }
    const fxFull = full.beats.find((b) => b.channel === 'fx')!;
    const fxLow = low.beats.find((b) => b.channel === 'fx')!;
    expect(fxLow.duration).toBe(Math.round(fxFull.duration! * 0.9));
    expect(low.sfx).toEqual(full.sfx);
    expect(low.hitSfx).toContain(atk.sfx);
    const expectedDuration = low.hitFrame + Math.max(60, Math.round((full.duration - full.hitFrame) * 0.9));
    expect(low.duration).toBe(expectedDuration);
    expect(low.duration).toBeLessThan(full.duration);
    // 反应摘要时刻同样按倍率映射
    for (const reaction of low.reactions) {
      expect(reaction.at).toBeGreaterThanOrEqual(0);
    }
  });

  it('低端机：Boss 入场/阶段事件/收束演出的 hitFrame 与 duration 同步缩放，不出现 0 时长异常', () => {
    const fullAnimator = createCombatAnimator();
    const lowAnimator = createCombatAnimator({ lowEnd: true });
    const units = baseUnits('beast');
    units.e1 = { ...units.e1!, isBoss: true };
    const bossFull = planBossEntrance(fullAnimator, '红孩儿', 'e1', units, ANIMS, PRES)!;
    const bossLow = planBossEntrance(lowAnimator, '红孩儿', 'e1', units, ANIMS, PRES)!;
    expect(bossLow.lowEnd).toBe(true);
    expect(bossLow.hitFrame).toBe(Math.round(bossFull.hitFrame * 0.9));
    expect(bossLow.duration).toBeLessThan(bossFull.duration);
    expect(bossLow.beats.some((b) => b.channel === 'camera')).toBe(false);
    expect(bossLow.beats.some((b) => b.channel === 'fx')).toBe(true);

    const victoryUnits = baseUnits();
    const endFull = planEndSequence(fullAnimator, { outcome: 'victory', units: victoryUnits }, ANIMS, PRES);
    const endLow = planEndSequence(lowAnimator, { outcome: 'victory', units: victoryUnits }, ANIMS, PRES);
    expect(endLow.hitFrame).toBe(0);
    expect(endLow.duration).toBeGreaterThan(0);
    expect(endLow.duration).toBeLessThan(endFull.duration);

    const phaseEvents: CombatEvent[] = [
      { type: 'damage', targetId: 'e1', amount: 2, cause: 'burn' },
      { type: 'status', targetId: 'e2', text: 'e2 被定住，无法行动' },
    ];
    const phaseFull = planPhaseEvents(fullAnimator, { events: phaseEvents, units: baseUnits() }, ANIMS, PRES)!;
    const phaseLow = planPhaseEvents(lowAnimator, { events: phaseEvents, units: baseUnits() }, ANIMS, PRES)!;
    expect(phaseLow.lowEnd).toBe(true);
    expect(phaseLow.hitFrame).toBe(Math.round(phaseFull.hitFrame * 0.9));
    expect(phaseLow.duration).toBeLessThan(phaseFull.duration);
    const burnFull = phaseFull.beats.find((b) => b.channel === 'motion' && b.reaction === 'burn')!;
    const burnLow = phaseLow.beats.find((b) => b.channel === 'motion' && b.reaction === 'burn')!;
    expect(burnLow.duration).toBe(Math.round(burnFull.duration! * 0.9));
  });

  it('残影解析：仅常规模式读取 motion.afterimages，低端机/减弱/快速恒为 0', () => {
    const wukong4 = ANIMS.motions[ANIMS.actors.party['sun-wukong'].attacks['4'].motion]!;
    expect(wukong4.afterimages).toBeGreaterThan(0);
    const full = resolvePerformanceProfile(createCombatAnimator(), ANIMS);
    const low = resolvePerformanceProfile(createCombatAnimator({ lowEnd: true }), ANIMS);
    const reduced = resolvePerformanceProfile(createCombatAnimator({ reducedMotion: true }), ANIMS);
    const fast = resolvePerformanceProfile(createCombatAnimator({ fastCombat: true }), ANIMS);
    expect(resolveAfterimageCount(wukong4, full)).toBe(Math.min(3, wukong4.afterimages!));
    expect(resolveAfterimageCount(wukong4, low)).toBe(0);
    expect(resolveAfterimageCount(wukong4, reduced)).toBe(0);
    expect(resolveAfterimageCount(wukong4, fast)).toBe(0);
    const noAfterimage = ANIMS.motions[ANIMS.actors.party['tang-sanzang'].attacks['1'].motion]!;
    expect(noAfterimage.afterimages).toBeUndefined();
    expect(resolveAfterimageCount(noAfterimage, full)).toBe(0);
    expect(resolveAfterimageCount(undefined, full)).toBe(0);
    // 越界配置钳制到 0–3
    expect(resolveAfterimageCount({ ...wukong4, afterimages: 99 }, full)).toBe(3);
    expect(resolveAfterimageCount({ ...wukong4, afterimages: -2 }, full)).toBe(0);
  });

  it('反应动作补齐：29 种反应中 28 种有独立/别名动作，miss 保留挥空收招例外', () => {
    const missing = REACTION_KINDS.filter((kind) => !ANIMS.reactions[kind]?.motion);
    expect(missing).toEqual(['miss']);
    expect(ANIMS.motions['react-heal']).toBeTruthy();
    expect(ANIMS.motions['react-burn']).toBeTruthy();
    // 运行时：治疗/灼烧/免疫反应能产出动作 beat
    const healPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        actionKind: 'item',
        entryId: 'pantao',
        events: [{ type: 'heal', targetId: 'sun-wukong', amount: 10 }],
      }),
      ANIMS,
      PRES,
    );
    expect(healPlan.beats.some((b) => b.channel === 'motion' && b.reaction === 'heal' && b.motion === 'react-heal')).toBe(true);
    const burnPlan = planPhaseEvents(
      createCombatAnimator(),
      { events: [{ type: 'damage', targetId: 'e1', amount: 3, cause: 'burn' }], units: baseUnits() },
      ANIMS,
      PRES,
    )!;
    expect(burnPlan.beats.some((b) => b.channel === 'motion' && b.reaction === 'burn' && b.motion === 'react-burn')).toBe(true);
    const immunePlan = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        events: [{ type: 'info', targetId: 'sun-wukong', infoKind: 'immune', text: '悟空 免疫风系伤害' }],
      }),
      ANIMS,
      PRES,
    );
    expect(immunePlan.beats.some((b) => b.channel === 'motion' && b.reaction === 'immune')).toBe(true);
  });

  it('带盾且防守正确：主反应改用 partial-block，并叠加护盾副层（不叠动作/同步/飘字）', () => {
    const units = baseUnits();
    const plan = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [
          { type: 'partial-block', actorId: 'tang-sanzang', text: '唐僧 格挡，减伤 60%' },
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 4, shielded: true },
        ],
        shieldedIds: ['tang-sanzang'],
      }),
      ANIMS,
      PRES,
    );
    expect(plan.reactions.map((r) => r.kind)).toContain('partial-block');
    expect(plan.reactions.map((r) => r.kind)).not.toContain('hit');
    expect(plan.reactions.map((r) => r.kind)).not.toContain('shield');
    // 飘字合并，不出现两条重叠飘字
    const popups = plan.beats.filter((b) => b.channel === 'popup' && b.targetId === 'tang-sanzang');
    expect(popups.some((b) => b.text === '格挡 -4 · 护盾' && b.tone === 'block')).toBe(true);
    expect(popups.some((b) => b.text === '护盾 -4')).toBe(false);
    // 格挡主特效/音 + 护盾副层特效/音同时存在
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-guard-spark')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-shield-hit' && b.reaction === 'shield')).toBe(true);
    expect(plan.sfx).toContain('combat2-block');
    expect(plan.sfx).toContain('combat2-shield');
    // 不重复动作/sync：格挡只触发一次 guard 动作；护盾副层不额外增加 sync
    const guardMotions = plan.beats.filter((b) => b.channel === 'motion' && b.targetId !== 'e1' && b.reaction === 'partial-block');
    expect(guardMotions).toHaveLength(1);
    const plainPartial = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [
          { type: 'partial-block', actorId: 'tang-sanzang', text: '唐僧 格挡，减伤 60%' },
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 4 },
        ],
      }),
      ANIMS,
      PRES,
    );
    const syncsAtHit = plan.beats.filter((b) => b.channel === 'sync' && b.at === plan.hitFrame);
    const plainSyncsAtHit = plainPartial.beats.filter((b) => b.channel === 'sync' && b.at === plainPartial.hitFrame);
    expect(syncsAtHit).toHaveLength(plainSyncsAtHit.length);
    // 完美格挡（无伤害）不叠护盾层
    const perfect = planPerformance(
      createCombatAnimator(),
      enemyInput({ actorId: 'e1', units, events: [{ type: 'blocked', actorId: 'tang-sanzang' }], shieldedIds: ['tang-sanzang'] }),
      ANIMS,
      PRES,
    );
    expect(perfect.reactions.map((r) => r.kind)).toContain('perfect-block');
    expect(perfect.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-shield-hit')).toBe(false);
    // 无格挡但带盾（防守失败）仍是 shield 主反应
    const shieldOnly = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [{ type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 6, shielded: true }],
        shieldedIds: ['tang-sanzang'],
      }),
      ANIMS,
      PRES,
    );
    expect(shieldOnly.reactions.map((r) => r.kind)).toContain('shield');
    expect(shieldOnly.beats.some((b) => b.channel === 'popup' && b.text === '护盾 -6')).toBe(true);
  });

  it('sync 投影视图：反击/灼烧/免死按各自时刻显示，不提前剧透终态', () => {
    // 免死：先归零（命中帧）→ 延迟复活（revive 时刻）
    const deathSave = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        targetId: 'sun-wukong',
        events: [
          { type: 'damage', actorId: 'e1', targetId: 'sun-wukong', amount: 25 },
          { type: 'ko', targetId: 'sun-wukong' },
          { type: 'heal', targetId: 'sun-wukong', amount: 50, revive: true, deathSave: true },
        ],
        snapshot: snapshotOf({ 'tang-sanzang': 80, 'sun-wukong': 25, e1: 100, e2: 100 }),
      }),
      ANIMS,
      PRES,
    );
    const deathSyncs = deathSave.beats.filter((b) => b.channel === 'sync');
    expect(deathSyncs.length).toBeGreaterThanOrEqual(2);
    const firstSync = deathSyncs[0]!;
    expect(firstSync.at).toBe(deathSave.hitFrame);
    expect(firstSync.view!.hp['sun-wukong']).toBe(0);
    const reviveSync = deathSyncs.find((b) => b.at > deathSave.hitFrame)!;
    expect(reviveSync.view!.hp['sun-wukong']).toBe(50);
    expect(reviveSync.view!.hp['tang-sanzang']).toBe(80);

    // 反击：主命中帧只扣主伤害；反击伤害在反击时刻才显示
    const counter = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        correct: false,
        events: [
          { type: 'miss', actorId: 'tang-sanzang', targetId: 'e1', text: '唐僧 攻击落空' },
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 7 },
          { type: 'countered', actorId: 'e1', targetId: 'tang-sanzang', amount: 7, text: 'e1 反击' },
        ],
        snapshot: snapshotOf({ 'tang-sanzang': 30, e1: 60, e2: 100 }),
      }),
      ANIMS,
      PRES,
    );
    const cSyncs = counter.beats.filter((b) => b.channel === 'sync').sort((a, b) => a.at - b.at);
    expect(cSyncs.length).toBeGreaterThanOrEqual(2);
    expect(cSyncs[0]!.view!.hp['tang-sanzang']).toBe(30);
    expect(cSyncs[cSyncs.length - 1]!.view!.hp['tang-sanzang']).toBe(23);

    // 灼烧：命中帧先扣直伤，延迟到灼烧时刻再扣持续伤害
    const burn = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        events: [
          { type: 'damage', actorId: 'tang-sanzang', targetId: 'e1', amount: 10 },
          { type: 'damage', targetId: 'e1', amount: 3, cause: 'burn' },
        ],
        snapshot: snapshotOf({ 'tang-sanzang': 80, e1: 40, e2: 100 }),
      }),
      ANIMS,
      PRES,
    );
    const bSyncs = burn.beats.filter((b) => b.channel === 'sync').sort((a, b) => a.at - b.at);
    expect(bSyncs[0]!.view!.hp.e1).toBe(30);
    expect(bSyncs[bSyncs.length - 1]!.view!.hp.e1).toBe(27);

    // 气的投影：判定回气在命中帧；回合结束回气延后（sync 仍显示快照气）
    const qiPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        events: [
          { type: 'damage', actorId: 'tang-sanzang', targetId: 'e1', amount: 10 },
          { type: 'qi', amount: 10, text: '气 +10' },
        ],
        combo: 2,
        snapshot: snapshotOf({ 'tang-sanzang': 80, e1: 40, e2: 100 }, { qi: 20, combo: 1 }),
      }),
      ANIMS,
      PRES,
    );
    const qiSync = qiPlan.beats.find((b) => b.channel === 'sync' && b.at === qiPlan.hitFrame)!;
    expect(qiSync.view!.qi).toBe(30);
    expect(qiSync.view!.combo).toBe(2);
    const qiRegenPlan = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        events: [
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 5 },
          { type: 'qi', amount: 10, text: '锡杖安禅 · 气 +10', passiveTriggers: [triggerRef('jiuhuan-xizhang', 'tang-sanzang', 'passive', 'qi-regen', { amount: 10 })] },
        ],
        snapshot: snapshotOf({ 'tang-sanzang': 80, e1: 60, e2: 100 }, { qi: 20, round: 3 }),
      }),
      ANIMS,
      PRES,
    );
    const regenSync = qiRegenPlan.beats.find((b) => b.channel === 'sync')!;
    expect(regenSync.view!.qi).toBe(20);
    expect(regenSync.view!.round).toBe(3);

    // 未提供快照：不产生 view（旧行为完全兼容）
    const noSnap = planPerformance(createCombatAnimator(), partyInput({ actorId: 'tang-sanzang', events: [{ type: 'damage', actorId: 'tang-sanzang', targetId: 'e1', amount: 10 }] }), ANIMS, PRES);
    expect(noSnap.beats.every((b) => b.view === undefined)).toBe(true);
  });

  it('被动 trigger 18/18：5 条真实归因事件 + 12 条装备/被动身份展示 + 紧箍儿首次施咒联动', () => {
    expect(TRIGGER_ENTRIES).toHaveLength(18);
    const eventEntries: { id: string; holder: string; events: CombatEvent[]; label: string; kind?: 'party' | 'enemy'; actor: string }[] = [
      {
        id: 'bihuo-jue',
        holder: 'sun-wukong',
        actor: 'e1',
        kind: 'enemy',
        label: PRES.entries['bihuo-jue']!.trigger!.label!,
        events: [{ type: 'damage', actorId: 'e1', targetId: 'sun-wukong', amount: 5, element: 'fire', passiveTriggers: [triggerRef('bihuo-jue', 'sun-wukong', 'elementReduce', 'element-reduce', { element: 'fire', amount: 0.5 })] }],
      },
      {
        id: 'jingubang',
        holder: 'sun-wukong',
        actor: 'sun-wukong',
        label: PRES.entries['jingubang']!.trigger!.label!,
        events: [{ type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 20, passiveTriggers: [triggerRef('jingubang', 'sun-wukong', 'onHit', 'combo-bonus', { amount: 0.15 })] }],
      },
      {
        id: 'jiuhuan-xizhang',
        holder: 'tang-sanzang',
        actor: 'e1',
        kind: 'enemy',
        label: PRES.entries['jiuhuan-xizhang']!.trigger!.label!,
        events: [{ type: 'qi', amount: 10, text: '锡杖安禅 · 气 +10', passiveTriggers: [triggerRef('jiuhuan-xizhang', 'tang-sanzang', 'passive', 'qi-regen', { amount: 10 })] }],
      },
      {
        id: 'jinlan-jiasha',
        holder: 'tang-sanzang',
        actor: 'e1',
        kind: 'enemy',
        label: PRES.entries['jinlan-jiasha']!.trigger!.label!,
        events: [
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 30 },
          { type: 'heal', targetId: 'tang-sanzang', amount: 40, revive: true, deathSave: true, passiveTriggers: [triggerRef('jinlan-jiasha', 'tang-sanzang', 'deathSave', 'death-save', { amount: 40 })] },
        ],
      },
      {
        id: 'dingfeng-dan',
        holder: 'sun-wukong',
        actor: 'e1',
        kind: 'enemy',
        label: PRES.entries['dingfeng-dan']!.trigger!.label!,
        events: [{ type: 'info', targetId: 'sun-wukong', infoKind: 'immune', text: '悟空 免疫风系伤害', passiveTriggers: [triggerRef('dingfeng-dan', 'sun-wukong', 'elementReduce', 'element-immune', { element: 'wind' })] }],
      },
    ];
    for (const testCase of eventEntries) {
      const input = testCase.kind === 'enemy'
        ? enemyInput({ actorId: testCase.actor, events: testCase.events, units: baseUnits(), triggeredPassives: [] })
        : partyInput({ actorId: testCase.actor, events: testCase.events, units: baseUnits(), triggeredPassives: [] });
      const plan = planPerformance(createCombatAnimator(), input, ANIMS, PRES);
      const cue = plan.passiveCues.find((entry) => entry.entryId === testCase.id);
      expect(cue, `${testCase.id} 未播出被动 trigger`).toBeTruthy();
      expect(cue!.mode).toBe('event');
      expect(cue!.label).toBe(testCase.label);
      expect(plan.beats.some((b) => b.channel === 'label' && b.source === 'passive' && b.text === testCase.label && b.actorId === testCase.holder)).toBe(true);
      expect(plan.beats.some((b) => b.channel === 'fx' && b.source === 'passive' && b.fx === PRES.entries[testCase.id]!.trigger!.fx)).toBe(true);
      expect(plan.sfx).toContain(PRES.entries[testCase.id]!.trigger!.sfx);
      // 每场一次：已触发过后不再重复
      const again = planPerformance(createCombatAnimator(), { ...input, triggeredPassives: [testCase.id] }, ANIMS, PRES);
      expect(again.passiveCues.some((entry) => entry.entryId === testCase.id)).toBe(false);
    }

    // 12 条装备/被动身份展示 + 紧箍儿（首次定心真言·紧箍儿咒）
    const staticIds = ['jindou-yun', 'huoyan-jinjing', 'bishui-jue', 'tongtou-tiebi', 'tianpeng-shuizhan', 'liusha-shuijiang', 'jiuchi-dingpa', 'xiangyao-baozhang', 'suozi-huangjinjia', 'fengchi-zijinguan', 'ousi-buyunlv', 'zijin-boyu'];
    for (const id of staticIds) {
      const entry = PRES.entries[id]!;
      const holder = id === 'jiuchi-dingpa' || id === 'tianpeng-shuizhan' ? 'zhu-bajie' : id === 'xiangyao-baozhang' || id === 'liusha-shuijiang' ? 'sha-wujing' : id === 'zijin-boyu' ? 'tang-sanzang' : 'sun-wukong';
      const label = `被动 · ${entry.name}`;
      const actorId = holder;
      const plan = planPerformance(
        createCombatAnimator(),
        partyInput({ actorId, units: baseUnits(), passiveCues: [{ entryId: id, holderId: holder, label }], triggeredPassives: [] }),
        ANIMS,
        PRES,
      );
      const cue = plan.passiveCues.find((item) => item.entryId === id);
      expect(cue, `${id} 静态身份展示缺失`).toBeTruthy();
      expect(cue!.mode).toBe('static');
      expect(cue!.label).toBe(label);
      expect(plan.beats.some((b) => b.channel === 'label' && b.source === 'passive' && b.text === label)).toBe(true);
      expect(plan.beats.some((b) => b.channel === 'fx' && b.source === 'passive' && b.fx === entry.trigger!.fx)).toBe(true);
      expect(plan.sfx).toContain(entry.trigger!.sfx);
    }
    const jinguLabel = `被动 · ${PRES.entries['jingu-er']!.name}`;
    const jinguPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        actionKind: 'divine',
        entryId: 'jinguzhou',
        units: baseUnits(),
        passiveCues: [{ entryId: 'jingu-er', holderId: 'sun-wukong', label: jinguLabel }],
        triggeredPassives: [],
      }),
      ANIMS,
      PRES,
    );
    expect(jinguPlan.passiveCues.some((cue) => cue.entryId === 'jingu-er' && cue.holderId === 'sun-wukong' && cue.mode === 'static')).toBe(true);
    expect(jinguPlan.beats.some((b) => b.channel === 'fx' && b.fx === PRES.entries['jingu-er']!.trigger!.fx && b.targetId === 'sun-wukong')).toBe(true);
    // 紧箍已迁入技能（docs/22 §11）：skill 调用同样联动紧箍儿展示
    const jinguSkillPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        actionKind: 'skill',
        entryId: 'jinguzhou',
        units: baseUnits(),
        passiveCues: [{ entryId: 'jingu-er', holderId: 'sun-wukong', label: jinguLabel }],
        triggeredPassives: [],
      }),
      ANIMS,
      PRES,
    );
    expect(jinguSkillPlan.passiveCues.some((cue) => cue.entryId === 'jingu-er' && cue.holderId === 'sun-wukong' && cue.mode === 'static')).toBe(true);
    // 未施放紧箍儿咒时不展示紧箍儿
    const noJingu = planPerformance(
      createCombatAnimator(),
      partyInput({ actorId: 'tang-sanzang', units: baseUnits(), passiveCues: [{ entryId: 'jingu-er', holderId: 'sun-wukong', label: jinguLabel }], triggeredPassives: [] }),
      ANIMS,
      PRES,
    );
    expect(noJingu.passiveCues.some((cue) => cue.entryId === 'jingu-er')).toBe(false);
  });

  it('被动提示计入演出时长：静态多条错峰，低端机下时长/时刻同步缩放，减弱下只留提示与音效', () => {
    const cues = [
      { entryId: 'jindou-yun', holderId: 'sun-wukong', label: '被动 · 觔斗云' },
      { entryId: 'suozi-huangjinjia', holderId: 'sun-wukong', label: '被动 · 锁子黄金甲' },
    ];
    const base = planPerformance(createCombatAnimator(), partyInput({ actorId: 'sun-wukong', events: [{ type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 20 }] }), ANIMS, PRES);
    const withCues = planPerformance(
      createCombatAnimator(),
      partyInput({ actorId: 'sun-wukong', events: [{ type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 20 }], passiveCues: cues, triggeredPassives: [] }),
      ANIMS,
      PRES,
    );
    expect(withCues.passiveCues).toHaveLength(2);
    const cueBeats = withCues.beats.filter((b) => b.channel === 'label' && b.source === 'passive').sort((a, b) => a.at - b.at);
    expect(cueBeats).toHaveLength(2);
    expect(cueBeats[1]!.at - cueBeats[0]!.at).toBe(280);
    expect(withCues.duration).toBeGreaterThan(base.duration);

    const low = planPerformance(
      createCombatAnimator({ lowEnd: true }),
      partyInput({ actorId: 'sun-wukong', events: [{ type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 20 }], passiveCues: cues, triggeredPassives: [] }),
      ANIMS,
      PRES,
    );
    const lowCues = low.beats.filter((b) => b.channel === 'label' && b.source === 'passive').sort((a, b) => a.at - b.at);
    expect(lowCues).toHaveLength(2);
    const fullCues = cueBeats;
    const mapAt = (at: number): number => (at <= 0 ? 0 : at < base.hitFrame ? Math.round(at * 0.9) : Math.round(base.hitFrame * 0.9) + Math.round((at - base.hitFrame) * 0.9));
    expect(lowCues[0]!.at).toBe(mapAt(fullCues[0]!.at));
    expect(lowCues[1]!.at).toBe(mapAt(fullCues[1]!.at));

    const reduced = planPerformance(
      createCombatAnimator({ reducedMotion: true }),
      partyInput({ actorId: 'sun-wukong', events: [{ type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 20 }], passiveCues: cues, triggeredPassives: [] }),
      ANIMS,
      PRES,
    );
    expect(reduced.reduced).toBe(true);
    expect(reduced.passiveCues).toHaveLength(2);
    expect(reduced.beats.some((b) => b.channel === 'fx' && b.source === 'passive')).toBe(false);
    expect(reduced.beats.some((b) => b.channel === 'label' && b.source === 'passive')).toBe(true);
    expect(reduced.sfx).toEqual(expect.arrayContaining([PRES.entries['jindou-yun']!.trigger!.sfx, PRES.entries['suozi-huangjinjia']!.trigger!.sfx]));
  });

  it('边界：先免死复活、随后被灼烧击杀时，仍播放倒地反应并按时刻投影（不会因曾复活而吞掉 ko）', () => {
    const events: CombatEvent[] = [
      { type: 'damage', targetId: 'sun-wukong', amount: 30, cause: 'burn' },
      { type: 'ko', targetId: 'sun-wukong' },
      { type: 'heal', targetId: 'sun-wukong', amount: 40, revive: true, deathSave: true },
      { type: 'damage', targetId: 'sun-wukong', amount: 40, cause: 'burn' },
      { type: 'ko', targetId: 'sun-wukong' },
    ];
    const plan = planPhaseEvents(
      createCombatAnimator(),
      { events, units: baseUnits(), snapshot: snapshotOf({ 'sun-wukong': 30, e1: 60 }) },
      ANIMS,
      PRES,
    )!;
    // 第一次 ko 后有复活 → 跳过；第二次 ko 前已复活 → 播出倒地
    expect(plan.reactions.filter((r) => r.kind === 'ko-party')).toHaveLength(1);
    expect(plan.reactions.map((r) => r.kind)).toEqual(expect.arrayContaining(['burn', 'revive', 'ko-party']));
    const syncs = plan.beats.filter((b) => b.channel === 'sync').sort((a, b) => a.at - b.at);
    expect(syncs.length).toBeGreaterThanOrEqual(3);
    expect(syncs[0]!.view!.hp['sun-wukong']).toBe(0);
    expect(syncs[1]!.view!.hp['sun-wukong']).toBe(40);
    expect(syncs[syncs.length - 1]!.view!.hp['sun-wukong']).toBe(0);
  });
});
