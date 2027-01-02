import { describe, expect, it } from 'vitest';
import animsConfig from '../../../config/anims.json';
import combatPresentationConfig from '../../../config/combat_presentation.json';
import skillsRpgConfig from '../../../config/skills_rpg.json';
import divineArtsConfig from '../../../config/divine_arts.json';
import equipmentConfig from '../../../config/equipment.json';
import treasuresConfig from '../../../config/treasures.json';
import {
  beginPerformance,
  completePerformance,
  createCombatAnimator,
  planBossEntrance,
  planEndSequence,
  planPerformance,
  planPhaseEvents,
  resolveComboTier,
  resolvePerformanceProfile,
  type AnimConfig,
  type CombatPresentationConfig,
  type PerformanceInput,
  type PlanUnit,
} from '../../../src/domain/rpg/animator';
import {
  createCombat,
  emptyMods,
  resolvePartyAction,
  type CombatEvent,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { buildExtraEffectCues } from '../../../src/domain/rpg/effectCues';
// 注册四体系执行器：让 resolvePartyAction 走真实宝物/技能执行路径（与运行时一致）。
import '../../../src/domain/rpg/systems';
import type { SystemEffectSpec } from '../../../src/config/gameConfig';

const ANIMS = animsConfig as unknown as AnimConfig;
const PRES = combatPresentationConfig as unknown as CombatPresentationConfig;
const TREASURE_CATALOG = (treasuresConfig as unknown as {
  treasures: { id: string; name: string; extraEffects?: SystemEffectSpec[] }[];
}).treasures;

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

function motionOf(actor: 'tang-sanzang' | 'sun-wukong' | 'bailongma' | 'zhu-bajie' | 'sha-wujing', tier: 1 | 2 | 3 | 4) {
  return ANIMS.actors.party[actor].attacks[String(tier) as '1' | '2' | '3' | '4'];
}

describe('打斗表现时间轴（issue #1，纯逻辑）', () => {
  it('模式解析：常规/低端/减弱/快速 的裁剪策略正确', () => {
    const full = resolvePerformanceProfile(createCombatAnimator(), ANIMS);
    expect(full.mode).toBe('full');
    expect(full.camera).toBe(true);
    expect(full.maxParticles).toBe(Number.POSITIVE_INFINITY);

    const low = resolvePerformanceProfile(createCombatAnimator({ lowEnd: true }), ANIMS);
    expect(low.mode).toBe('full');
    expect(low.lowEnd).toBe(true);
    expect(low.camera).toBe(false);
    expect(low.maxParticles).toBe(ANIMS.degrade.lowEnd.maxParticles);

    const reduced = resolvePerformanceProfile(createCombatAnimator({ reducedMotion: true }), ANIMS);
    expect(reduced.mode).toBe('reduced');
    expect(reduced.camera).toBe(false);
    expect(reduced.maxParticles).toBe(0);
    expect(reduced.durationScale).toBe(ANIMS.degrade.reducedMotion.durationScale);

    const fast = resolvePerformanceProfile(createCombatAnimator({ fastCombat: true }), ANIMS);
    expect(fast.mode).toBe('fast');
    expect(fast.durationScale).toBe(0);
    expect(fast.keepSfx).toEqual(ANIMS.fastCombat.keepSfx);
  });

  it('连对段位：1→4 档依次递增，段位标签/强度递进', () => {
    const tiers = [1, 2, 3, 4].map((combo) => resolveComboTier(combo, ANIMS));
    expect(tiers.map((t) => t.tier)).toEqual([1, 2, 3, 4]);
    expect(new Set(tiers.map((t) => t.label)).size).toBe(4);
    for (let i = 1; i < tiers.length; i += 1) {
      expect(tiers[i]!.intensity).toBeGreaterThan(tiers[i - 1]!.intensity);
    }
  });

  it('普攻命中帧：前摇 → 命中帧（招式音/特效/受击/飘字/同步）→ 收势，顺序严格', () => {
    const input = partyInput({
      actorId: 'sun-wukong',
      combo: 1,
      events: [
        { type: 'action-start', actorId: 'sun-wukong', targetId: 'e1', actionKind: 'attack' },
        { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 17 },
        { type: 'hit', actorId: 'sun-wukong', targetId: 'e1', amount: 17 },
      ],
    });
    const plan = planPerformance(createCombatAnimator(), input, ANIMS, PRES);
    const atk = motionOf('sun-wukong', 1);
    const motion = ANIMS.motions[atk.motion]!;
    expect(plan.fallback).toBe(false);
    expect(plan.hitFrame).toBe(motion.windup.duration);
    expect(plan.duration).toBeGreaterThan(plan.hitFrame);
    expect(plan.actorMotion).toBe(atk.motion);
    expect(plan.burstFx).toBe(atk.fx);
    expect(plan.signatureSfx).toBe(atk.sfx);
    expect(plan.tier).toBe(1);
    expect(plan.sfx[0]).toBe('combat2-whoosh');
    expect(plan.hitSfx).toEqual(expect.arrayContaining([atk.sfx, 'combat2-hurt-enemy', 'combat2-hit']));
    expect(plan.reactions).toEqual([{ at: plan.hitFrame, targetId: 'e1', kind: 'hit', amount: 17 }]);

    const beats = plan.beats;
    for (let i = 1; i < beats.length; i += 1) expect(beats[i]!.at).toBeGreaterThanOrEqual(beats[i - 1]!.at);
    const windup = beats.find((b) => b.channel === 'motion' && b.phase === 'windup');
    expect(windup?.at).toBe(0);
    expect(windup?.motion).toBe(atk.motion);
    const atHit = beats.filter((b) => b.at === plan.hitFrame);
    expect(atHit.some((b) => b.channel === 'motion' && b.phase === 'strike')).toBe(true);
    expect(atHit.some((b) => b.channel === 'fx' && b.fx === atk.fx)).toBe(true);
    expect(atHit.some((b) => b.channel === 'sfx' && b.sfx === atk.sfx)).toBe(true);
    expect(atHit.some((b) => b.channel === 'sync')).toBe(true);
    expect(atHit.some((b) => b.channel === 'flash' && b.targetId === 'e1')).toBe(true);
    expect(atHit.some((b) => b.channel === 'popup' && b.text === '-17' && b.tone === 'damage')).toBe(true);
    // 命中帧之前不得出现命中特效/飘字/闪白/同步（仅起手标签/动作/起手音）
    const before = beats.filter((b) => b.at < plan.hitFrame);
    expect(before.every((b) => ['label', 'motion', 'sfx'].includes(b.channel))).toBe(true);
    const recover = beats.find((b) => b.channel === 'motion' && b.phase === 'recover');
    expect(recover).toBeTruthy();
    expect(recover!.at).toBeGreaterThan(plan.hitFrame);
    expect(plan.duration).toBeGreaterThanOrEqual(recover!.at);
  });

  it('连对 2/3/4 段：每档切换不同动作/特效/音效，并加连击/暴击音', () => {
    for (const actor of ['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing'] as const) {
      const seen = new Set<string>();
      for (const combo of [1, 2, 3, 4] as const) {
        const atk = motionOf(actor, combo);
        const events: CombatEvent[] = [
          { type: 'action-start', actorId: actor, targetId: 'e1', actionKind: 'attack' },
          { type: 'damage', actorId: actor, targetId: 'e1', amount: 10 },
          ...(combo >= 4 ? [{ type: 'critical' as const, actorId: actor, targetId: 'e1' }] : []),
          { type: 'hit', actorId: actor, targetId: 'e1', amount: 10 },
        ];
        const plan = planPerformance(
          createCombatAnimator(),
          partyInput({ actorId: actor, combo, events, units: baseUnits() }),
          ANIMS,
          PRES,
        );
        expect(plan.tier).toBe(combo);
        expect(plan.actorMotion).toBe(atk.motion);
        expect(plan.burstFx).toBe(atk.fx);
        expect(plan.signatureSfx).toBe(atk.sfx);
        expect(plan.sfx).toContain(atk.sfx);
        expect(plan.fallback).toBe(false);
        if (combo === 2 || combo === 3) expect(plan.sfx).toContain('combat-combo');
        if (combo >= 4) {
          expect(plan.sfx).toContain('combat-crit');
          expect(plan.reactions.some((r) => r.kind === 'critical')).toBe(true);
        }
        seen.add(`${atk.motion}|${atk.fx}|${atk.sfx}`);
      }
      expect(seen.size).toBe(4);
    }
  });

  it('我方 5 人攻击动作矩阵：动作/特效/音效两两不同（武器与招式可区分）', () => {
    const signatures = new Set<string>();
    for (const actor of ['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing'] as const) {
      for (const tier of [1, 2, 3, 4] as const) {
        const atk = motionOf(actor, tier);
        signatures.add(`${atk.motion}|${atk.fx}|${atk.sfx}`);
      }
    }
    expect(signatures.size).toBe(20);
  });

  it('我方 5 人 61 条四体系（active 43 = 技能 20 + 宝物 18 + 神通 2 + 道具 3；passive 18）：均有独立 windup/burst/recover 与唯一签名音/专属特效', () => {
    const units = baseUnits();
    const holderOfSkill = new Map(skillsRpgConfig.skills.map((s) => [s.id, s.holder]));
    const holderOfDivine = new Map(divineArtsConfig.divineArts.map((d) => [d.id, d.holder]));
    const holderOfEquip = new Map(equipmentConfig.equipment.map((e) => [e.id, e.holder]));
    const activeEntries = Object.entries(PRES.entries).filter(([, e]) => e.active);
    expect(activeEntries).toHaveLength(43);
    expect(Object.values(PRES.entries).filter((e) => !e.active)).toHaveLength(18);
    expect(Object.keys(PRES.entries)).toHaveLength(61);
    expect(activeEntries.filter(([, e]) => e.group === 'treasure'), '宝物 18 件（含旧版照妖镜）均应有表现条目').toHaveLength(18);
    // 敌方技能矩阵（issue #4 M3 波次落盘：38 妖类专属技能 + 旧 11 条）
    expect(Object.keys(PRES.enemySkills)).toHaveLength(80);
    expect(Object.keys(PRES.bosses)).toHaveLength(12);

    const sigs = new Set<string>();
    const burstFxs = new Set<string>();
    for (const [id, entry] of activeEntries) {
      let actorId = 'tang-sanzang';
      let actionKind: PerformanceInput['actionKind'] = 'skill';
      if (entry.group === 'skill') {
        actorId = holderOfSkill.get(id) ?? 'sun-wukong';
        actionKind = 'skill';
      } else if (entry.group === 'treasure') {
        actorId = 'tang-sanzang';
        actionKind = 'artifact';
      } else if (entry.group === 'divine') {
        actorId = holderOfDivine.get(id) ?? 'sun-wukong';
        actionKind = 'divine';
      } else if (entry.group === 'equipment') {
        const holder = holderOfEquip.get(id) ?? 'party';
        actorId = holder === 'party' ? 'tang-sanzang' : holder;
        actionKind = 'item';
      }
      const events: CombatEvent[] = [{ type: 'action-start', actorId, actionKind }];
      const plan = planPerformance(
        createCombatAnimator(),
        partyInput({ actorId, actionKind, targetId: 'e1', entryId: id, entryName: entry.name, events, units }),
        ANIMS,
        PRES,
      );
      expect(plan.fallback, `${id} 不应走通用回退`).toBe(false);
      expect(plan.entryName).toBe(entry.name);
      expect(plan.signatureSfx).toBe(`sig-${id}`);
      expect(plan.sfx).toContain(`sig-${id}`);
      expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === entry.burst!.fx)).toBe(true);
      expect(plan.beats.some((b) => b.at === 0 && (b.channel === 'sfx' || b.channel === 'fx'))).toBe(true);
      expect(plan.hitFrame).toBeGreaterThan(0);
      expect(plan.duration).toBeGreaterThan(plan.hitFrame);
      expect(plan.beats.some((b) => b.channel === 'motion' && b.phase === 'windup')).toBe(true);
      expect(plan.beats.some((b) => b.channel === 'motion' && b.phase === 'strike')).toBe(true);
      expect(plan.beats.some((b) => b.channel === 'motion' && b.phase === 'recover')).toBe(true);
      sigs.add(plan.signatureSfx!);
      burstFxs.add(entry.burst!.fx);
    }
    expect(sigs.size).toBe(43);
    expect(burstFxs.size).toBe(43);

    // 80 条敌方技能签名（issue #4 M3 落盘后全量）
    const enemySigs = new Set<string>();
    for (const [name, entry] of Object.entries(PRES.enemySkills)) {
      const plan = planPerformance(
        createCombatAnimator(),
        enemyInput({
          actorId: 'e1',
          kind: 'enemy-skill',
          targetId: 'tang-sanzang',
          enemySkillName: name,
          events: [
            { type: 'defense-offered', actorId: 'e1', targetId: 'tang-sanzang' },
            { type: 'status', actorId: 'e1', skillName: name, cause: 'enemy-skill' },
          ],
          units: baseUnits(),
        }),
        ANIMS,
        PRES,
      );
      expect(plan.kind).toBe('enemy-skill');
      expect(plan.fallback, `${name} 不应回退`).toBe(false);
      expect(plan.signatureSfx).toBe(entry.burst!.sfx);
      expect(plan.sfx).toContain(entry.burst!.sfx);
      expect(plan.sfx).toContain('combat2-boss-ult');
      expect(plan.duration).toBeGreaterThan(plan.hitFrame);
      enemySigs.add(entry.burst!.sfx);
    }
    expect(enemySigs.size).toBe(80);
    expect(new Set([...sigs, ...enemySigs]).size).toBe(123);
  });

  it('敌方普通攻击按种族模板表现（11 种族均可用且互不相同）', () => {
    const seen = new Set<string>();
    for (const [archetype] of Object.entries(ANIMS.actors.enemyArchetypes)) {
      const units = baseUnits(archetype);
      const plan = planPerformance(
        createCombatAnimator(),
        enemyInput({
          actorId: 'e1',
          units,
          events: [
            { type: 'defense-offered', actorId: 'e1', targetId: 'tang-sanzang' },
            { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 9 },
          ],
        }),
        ANIMS,
        PRES,
      );
      expect(plan.fallback).toBe(false);
      expect(plan.actorMotion).toMatch(/^enemy-/);
      expect(plan.reactions.some((r) => r.targetId === 'tang-sanzang' && r.kind === 'hit')).toBe(true);
      seen.add(`${plan.actorMotion}|${plan.burstFx}|${plan.signatureSfx}`);
    }
    expect(seen.size).toBe(11);
  });

  it('受击与状态反应：普通/暴击/格挡/完美格挡/闪避/护盾/治疗/复活/灼烧/阵亡/被擒 均有独立演出', () => {
    const units = baseUnits();

    // 普通受击（防守跳过/失败）
    const hitPlan = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [{ type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 8 }],
      }),
      ANIMS,
      PRES,
    );
    expect(hitPlan.reactions.map((r) => r.kind)).toContain('hit');
    expect(hitPlan.sfx).toContain('combat2-hurt-ally');
    expect(hitPlan.beats.some((b) => b.channel === 'popup' && b.text === '-8')).toBe(true);

    // 暴击
    const critPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        combo: 4,
        events: [
          { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 33 },
          { type: 'critical', actorId: 'sun-wukong', targetId: 'e1' },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(critPlan.reactions.some((r) => r.kind === 'critical')).toBe(true);
    expect(critPlan.sfx).toContain('combat-crit');
    expect(critPlan.beats.some((b) => b.channel === 'popup' && b.text === '暴击 -33' && b.tone === 'crit')).toBe(true);

    // 格挡（减伤 60%）与完美格挡
    const partial = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [
          { type: 'partial-block', actorId: 'tang-sanzang' },
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 4 },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(partial.reactions.map((r) => r.kind)).toEqual(expect.arrayContaining(['partial-block']));
    expect(partial.sfx).toContain('combat2-block');
    expect(partial.sfx).not.toContain('combat2-hurt-ally');
    expect(partial.beats.some((b) => b.channel === 'popup' && b.text === '格挡 -4' && b.tone === 'block')).toBe(true);

    const perfect = planPerformance(
      createCombatAnimator(),
      enemyInput({ actorId: 'e1', units, events: [{ type: 'blocked', actorId: 'tang-sanzang' }] }),
      ANIMS,
      PRES,
    );
    expect(perfect.reactions.map((r) => r.kind)).toContain('perfect-block');
    expect(perfect.sfx).toContain('combat2-perfect-block');
    expect(perfect.sfx).not.toContain('combat2-hurt-ally');
    expect(perfect.beats.some((b) => b.channel === 'popup' && b.text === '完美格挡' && b.tone === 'perfect')).toBe(true);
    // 敌方“应对”：攻击被格挡时攻击者使用种族 guard 动作收招（仅表现）。
    expect(perfect.beats.some((b) => b.channel === 'motion' && b.actorId === 'e1' && b.reaction === 'guard')).toBe(true);

    // 闪避（变化规避）
    const dodge = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [{ type: 'info', targetId: 'tang-sanzang', infoKind: 'dodge', text: '唐僧 变化规避，攻击落空' }],
      }),
      ANIMS,
      PRES,
    );
    expect(dodge.reactions.map((r) => r.kind)).toContain('dodge');
    expect(dodge.sfx).toContain('combat2-dodge');
    expect(dodge.sfx).not.toContain('combat2-hurt-ally');

    // 护盾优先于直接受击
    const shielded = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [{ type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 6, shielded: true }],
      }),
      ANIMS,
      PRES,
    );
    expect(shielded.reactions.map((r) => r.kind)).toContain('shield');
    expect(shielded.reactions.map((r) => r.kind)).not.toContain('hit');
    expect(shielded.sfx).toContain('combat2-shield');
    expect(shielded.beats.some((b) => b.channel === 'popup' && b.text === '护盾 -6')).toBe(true);

    // 治疗（蟠桃：全队回复）
    const healPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        actionKind: 'item',
        entryId: 'pantao',
        entryName: '蟠桃（一次性）',
        targetId: 'e1',
        events: [
          { type: 'action-start', actorId: 'tang-sanzang', actionKind: 'item', entryId: 'pantao' },
          { type: 'heal', targetId: 'tang-sanzang', amount: 30 },
          { type: 'heal', targetId: 'sun-wukong', amount: 40 },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(healPlan.reactions.filter((r) => r.kind === 'heal')).toHaveLength(2);
    expect(healPlan.sfx).toContain('combat2-heal');
    expect(healPlan.beats.some((b) => b.channel === 'popup' && b.text === '+30' && b.tone === 'heal')).toBe(true);

    // 复活（救命毫毛）
    const reviveUnits = baseUnits();
    reviveUnits['tang-sanzang'] = { ...reviveUnits['tang-sanzang']!, alive: false };
    const revivePlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        actionKind: 'item',
        entryId: 'jiuming-haomao',
        entryName: '救命毫毛',
        units: reviveUnits,
        events: [
          { type: 'action-start', actorId: 'sun-wukong', actionKind: 'item', entryId: 'jiuming-haomao' },
          { type: 'heal', targetId: 'tang-sanzang', amount: 30, revive: true },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(revivePlan.reactions.map((r) => r.kind)).toContain('revive');
    expect(revivePlan.sfx).toContain('combat2-revive');
    expect(revivePlan.beats.some((b) => b.channel === 'popup' && b.text === '复活 +30' && b.tone === 'revive')).toBe(true);

    // 灼烧持续伤害（三昧真火）
    const burnPlan = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        kind: 'enemy-skill',
        enemySkillName: '三昧真火',
        units,
        events: [
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 12, element: 'fire' },
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 5, cause: 'burn' },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(burnPlan.reactions.some((r) => r.kind === 'burn')).toBe(true);
    expect(burnPlan.sfx).toContain('combat2-burn');
    const burnAt = burnPlan.reactions.find((r) => r.kind === 'burn')!.at;
    expect(burnAt).toBeGreaterThan(burnPlan.hitFrame);
    expect(burnPlan.beats.some((b) => b.channel === 'popup' && b.text === '灼烧 -5')).toBe(true);

    // 阵亡（敌方消散）与唐僧被擒
    const koEnemy = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        events: [
          { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 50 },
          { type: 'ko', targetId: 'e1' },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(koEnemy.reactions.some((r) => r.kind === 'ko-enemy')).toBe(true);
    expect(koEnemy.sfx).toContain('combat2-death-enemy');

    const captured = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 99 },
          { type: 'ko', targetId: 'tang-sanzang' },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(captured.reactions.some((r) => r.kind === 'captured')).toBe(true);
    expect(captured.sfx).toContain('combat2-captured');
    expect(captured.beats.some((b) => b.channel === 'popup' && b.text === '师父被擒')).toBe(true);
  });

  it('敌方应对：我方落空时目标闪避；格挡时攻击者收招（种族模板 guard/dodge 真正被使用）', () => {
    const units = baseUnits('beast');
    const missPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        correct: false,
        combo: 0,
        units,
        events: [
          { type: 'action-start', actorId: 'sun-wukong', targetId: 'e1', actionKind: 'attack' },
          { type: 'miss', actorId: 'sun-wukong', targetId: 'e1', text: '孙悟空 攻击落空' },
          { type: 'damage', actorId: 'e1', targetId: 'sun-wukong', amount: 5 },
          { type: 'countered', actorId: 'e1', targetId: 'sun-wukong', amount: 5, text: 'e1 反击' },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(missPlan.fallback).toBe(false);
    expect(missPlan.reactions.some((r) => r.kind === 'miss' && r.targetId === 'sun-wukong')).toBe(true);
    expect(missPlan.reactions.some((r) => r.kind === 'dodge' && r.targetId === 'e1')).toBe(true);
    const guardMotion = ANIMS.actors.enemyArchetypes.beast!.dodge.motion;
    expect(missPlan.beats.some((b) => b.channel === 'motion' && b.actorId === 'e1' && b.motion === guardMotion && b.reaction === 'dodge')).toBe(true);
    expect(missPlan.sfx).toEqual(expect.arrayContaining(['combat2-miss', 'combat2-dodge', 'combat2-counter']));

    const blockedPlan = planPerformance(
      createCombatAnimator(),
      enemyInput({
        actorId: 'e1',
        units,
        events: [
          { type: 'defense-offered', actorId: 'e1', targetId: 'tang-sanzang' },
          { type: 'partial-block', actorId: 'tang-sanzang' },
          { type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 4 },
        ],
      }),
      ANIMS,
      PRES,
    );
    const expectedGuard = ANIMS.actors.enemyArchetypes.beast!.guard.motion;
    expect(blockedPlan.fallback).toBe(false);
    expect(blockedPlan.beats.some((b) => b.channel === 'motion' && b.actorId === 'e1' && b.motion === expectedGuard && b.reaction === 'guard')).toBe(true);
    expect(blockedPlan.duration).toBeGreaterThan(blockedPlan.hitFrame);
  });

  it('技能附加状态（护盾/定身/封禁/反击/变化/金光/攻击下降）由映射驱动独立反应', () => {
    const cases: { entryId: string; actor: string; kind: PerformanceInput['actionKind']; expected: string[]; targets: string[] }[] = [
      { entryId: 'jiasha-huti', actor: 'tang-sanzang', kind: 'skill', expected: ['shield'], targets: ['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing'] },
      { entryId: 'daoda-yipa', actor: 'zhu-bajie', kind: 'skill', expected: ['counter'], targets: ['zhu-bajie'] },
      { entryId: 'juanlian-hufa', actor: 'sha-wujing', kind: 'skill', expected: ['guard'], targets: ['sha-wujing'] },
      { entryId: 'dingshen-fa', actor: 'sun-wukong', kind: 'skill', expected: ['stun'], targets: ['e1'] },
      { entryId: 'jingang-zhuo', actor: 'tang-sanzang', kind: 'artifact', expected: ['stun'], targets: ['e1', 'e2'] },
      // V2.4.2：七十二变/三十六变入形只保留自身净化，旧 dodge/defenseUp 叠加已移除（规则/表现同源）。
      { entryId: 'qishier-bian', actor: 'sun-wukong', kind: 'skill', expected: ['purify'], targets: ['sun-wukong'] },
      { entryId: 'zhaoyao-jing', actor: 'tang-sanzang', kind: 'artifact', expected: ['attackDown'], targets: ['e1', 'e2'] },
      { entryId: 'jinguzhou', actor: 'tang-sanzang', kind: 'skill', expected: ['attackUp', 'purify'], targets: ['sun-wukong'] },
      { entryId: 'sanshiliu-bian', actor: 'zhu-bajie', kind: 'skill', expected: ['purify'], targets: ['zhu-bajie'] },
      { entryId: 'fatian-xiangdi', actor: 'sun-wukong', kind: 'divine', expected: ['attackUp', 'shield'], targets: ['sun-wukong'] },
    ];
    for (const testCase of cases) {
      const plan = planPerformance(
        createCombatAnimator(),
        partyInput({
          actorId: testCase.actor,
          actionKind: testCase.kind,
          entryId: testCase.entryId,
          entryName: PRES.entries[testCase.entryId]!.name,
          events: [{ type: 'action-start', actorId: testCase.actor, actionKind: testCase.kind, entryId: testCase.entryId }],
        }),
        ANIMS,
        PRES,
      );
      const reactions = plan.reactions.filter((r) => r.kind !== 'hit' && r.kind !== 'critical');
      for (const expectedKind of testCase.expected) {
        const matches = reactions.filter((r) => r.kind === expectedKind);
        expect(matches.length, `${testCase.entryId} 缺少状态反应 ${expectedKind}`).toBeGreaterThan(0);
        for (const match of matches) expect(testCase.targets).toContain(match.targetId);
      }
    }
  });

  it('快速战斗：跳过全部动作/特效/镜头/飘字，仅保留关键音效', () => {
    const input = partyInput({
      actorId: 'sun-wukong',
      actionKind: 'skill',
      entryId: 'jingubang-fa',
      entryName: '如意金箍棒法',
      events: [
        { type: 'action-start', actorId: 'sun-wukong', actionKind: 'skill', entryId: 'jingubang-fa' },
        { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 20 },
        { type: 'hit', actorId: 'sun-wukong', targetId: 'e1', amount: 20 },
      ],
    });
    const normal = planPerformance(createCombatAnimator(), input, ANIMS, PRES);
    const fast = planPerformance(createCombatAnimator({ fastCombat: true }), input, ANIMS, PRES);
    expect(fast.mode).toBe('fast');
    expect(fast.fast).toBe(true);
    expect(fast.beats).toHaveLength(0);
    expect(fast.duration).toBe(0);
    expect(fast.hitFrame).toBe(0);
    expect(fast.sfx.length).toBeGreaterThan(0);
    expect(fast.sfx.every((id) => ANIMS.fastCombat.keepSfx.includes(id))).toBe(true);
    expect(fast.sfx).not.toContain('sig-jingubang-fa');
    expect(fast.sfx).not.toContain('combat2-cast');
    expect(fast.sfx).not.toContain('combat2-whoosh');
    expect(normal.sfx).toContain('sig-jingubang-fa');
    expect(fast.sfx).toContain('combat2-hurt-enemy');
  });

  it('减弱动效：仅保留简短闪白/飘字/关键音效，无位移/粒子/镜头/残影', () => {
    const input = partyInput({
      actorId: 'sun-wukong',
      combo: 4,
      events: [
        { type: 'action-start', actorId: 'sun-wukong', targetId: 'e1', actionKind: 'attack' },
        { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 40 },
        { type: 'critical', actorId: 'sun-wukong', targetId: 'e1' },
      ],
    });
    const normal = planPerformance(createCombatAnimator(), input, ANIMS, PRES);
    const reduced = planPerformance(createCombatAnimator({ reducedMotion: true }), input, ANIMS, PRES);
    expect(reduced.mode).toBe('reduced');
    expect(reduced.reduced).toBe(true);
    expect(reduced.beats.every((b) => ['label', 'sfx', 'flash', 'popup', 'sync'].includes(b.channel))).toBe(true);
    expect(reduced.beats.some((b) => b.channel === 'motion')).toBe(false);
    expect(reduced.beats.some((b) => b.channel === 'fx')).toBe(false);
    expect(reduced.beats.some((b) => b.channel === 'camera')).toBe(false);
    expect(reduced.beats.some((b) => b.channel === 'flash')).toBe(true);
    expect(reduced.beats.some((b) => b.channel === 'popup')).toBe(true);
    expect(reduced.duration).toBeLessThan(normal.duration);
    expect(reduced.hitFrame).toBeLessThan(normal.hitFrame);
    // 仍保留招式/受击/暴击等关键音效（不丢失听觉识别）
    expect(reduced.sfx).toEqual(expect.arrayContaining(['combat-crit', 'combat2-hurt-enemy', 'combat2-hit']));
    expect(reduced.sfx).toContain(motionOf('sun-wukong', 4).sfx);
  });

  it('低端机：保留动作与特效但去掉镜头 beat、标记 lowEnd（粒子由执行器按上限裁剪）', () => {
    const input = partyInput({
      actorId: 'sun-wukong',
      combo: 1,
      events: [
        { type: 'action-start', actorId: 'sun-wukong', targetId: 'e1', actionKind: 'attack' },
        { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 12 },
      ],
    });
    const normal = planPerformance(createCombatAnimator(), input, ANIMS, PRES);
    const low = planPerformance(createCombatAnimator({ lowEnd: true }), input, ANIMS, PRES);
    expect(normal.beats.some((b) => b.channel === 'camera')).toBe(true);
    expect(low.beats.some((b) => b.channel === 'camera')).toBe(false);
    expect(low.lowEnd).toBe(true);
    expect(low.mode).toBe('full');
    expect(low.sfx).toEqual(normal.sfx);
    expect(low.beats.some((b) => b.channel === 'fx')).toBe(true);
    expect(low.beats.some((b) => b.channel === 'motion')).toBe(true);
    expect(low.fallback).toBe(false);
  });

  it('状态机互斥：同一时刻只允许一个主动作，完成后释放', () => {
    const animator = createCombatAnimator();
    const plan = planPerformance(
      animator,
      partyInput({ actorId: 'sun-wukong', events: [{ type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 5 }] }),
      ANIMS,
      PRES,
    );
    const plan2 = planPerformance(animator, partyInput({ actorId: 'tang-sanzang' }), ANIMS, PRES);
    expect(plan.id).not.toBe(plan2.id);
    expect(beginPerformance(animator, plan)).toBe(true);
    expect(animator.busy).toBe(true);
    expect(animator.activeActorId).toBe('sun-wukong');
    expect(beginPerformance(animator, plan2)).toBe(false);
    expect(animator.activePlanId).toBe(plan.id);
    completePerformance(animator, plan.id);
    expect(animator.busy).toBe(false);
    expect(animator.completed).toBe(1);
    expect(beginPerformance(animator, plan2)).toBe(true);
    completePerformance(animator, plan2.id);
    expect(animator.completed).toBe(2);
  });

  it('Boss 入场：12 个 Boss 均有专属标题/特效/入场音效；快速跳过、减弱短接', () => {
    const units = { ...baseUnits('beast') };
    units.e1 = { ...units.e1!, isBoss: true };
    for (const [name, boss] of Object.entries(PRES.bosses)) {
      const plan = planBossEntrance(createCombatAnimator(), name, 'e1', units, ANIMS, PRES);
      expect(plan, `${name} 入场计划缺失`).toBeTruthy();
      expect(plan!.fallback).toBe(false);
      expect(plan!.bossName).toBe(name);
      expect(plan!.entryName).toBe(boss.name);
      expect(plan!.duration).toBeGreaterThan(300);
      expect(plan!.beats.some((b) => b.channel === 'label' && b.text === boss.label)).toBe(true);
      expect(plan!.sfx).toContain(boss.sfx);
      expect(plan!.beats.some((b) => b.channel === 'fx' && b.fx === boss.fx)).toBe(true);
    }
    const reduced = planBossEntrance(createCombatAnimator({ reducedMotion: true }), '黄风怪', 'e1', units, ANIMS, PRES)!;
    expect(reduced.reduced).toBe(true);
    expect(reduced.duration).toBeLessThan(planBossEntrance(createCombatAnimator(), '黄风怪', 'e1', units, ANIMS, PRES)!.duration);
    expect(reduced.beats.some((b) => b.channel === 'fx')).toBe(false);
    const fast = planBossEntrance(createCombatAnimator({ fastCombat: true }), '黄风怪', 'e1', units, ANIMS, PRES)!;
    expect(fast.fast).toBe(true);
    expect(fast.beats).toHaveLength(0);
    expect(planBossEntrance(createCombatAnimator(), '不存在', 'e1', units, ANIMS, PRES)).toBeNull();
  });

  it('战斗结束收束：胜利/失败/唐僧被擒/撤退；快速战斗只留关键音效', () => {
    const units = baseUnits();
    const victory = planEndSequence(createCombatAnimator(), { outcome: 'victory', units }, ANIMS, PRES);
    expect(victory.kind).toBe('end');
    expect(victory.sfx).toContain('sys-victory');
    expect(victory.beats.some((b) => b.channel === 'motion' && b.reaction === 'victory')).toBe(true);
    expect(victory.duration).toBeGreaterThan(300);

    const defeatUnits = { ...baseUnits() };
    defeatUnits['tang-sanzang'] = { ...defeatUnits['tang-sanzang']!, alive: false };
    const defeat = planEndSequence(createCombatAnimator(), { outcome: 'defeat', units: defeatUnits }, ANIMS, PRES);
    expect(defeat.sfx).toEqual(expect.arrayContaining(['sys-fail', 'combat2-captured', 'enemy-tang-alert']));
    expect(defeat.reactions.some((r) => r.kind === 'captured' && r.targetId === 'tang-sanzang')).toBe(true);
    expect(defeat.beats.some((b) => b.channel === 'popup' && b.text === '师父被擒')).toBe(true);

    const fled = planEndSequence(createCombatAnimator(), { outcome: 'fled', units }, ANIMS, PRES);
    expect(fled.sfx).toContain('combat2-miss');

    const fastVictory = planEndSequence(createCombatAnimator({ fastCombat: true }), { outcome: 'victory', units }, ANIMS, PRES);
    expect(fastVictory.fast).toBe(true);
    expect(fastVictory.beats).toHaveLength(0);
    expect(fastVictory.sfx).toEqual(['sys-victory']);

    const reducedDefeat = planEndSequence(createCombatAnimator({ reducedMotion: true }), { outcome: 'defeat', units: defeatUnits }, ANIMS, PRES);
    expect(reducedDefeat.reduced).toBe(true);
    expect(reducedDefeat.beats.every((b) => ['label', 'sfx', 'flash', 'popup', 'sync'].includes(b.channel))).toBe(true);
    expect(reducedDefeat.duration).toBeLessThan(defeat.duration);
  });

  it('回合阶段事件（灼烧/定身跳过/倒地）独立成时间轴，不依赖出招动作', () => {
    const units = baseUnits();
    const events: CombatEvent[] = [
      { type: 'status', targetId: 'e2', text: 'e2 被定住，无法行动' },
      { type: 'damage', targetId: 'tang-sanzang', amount: 4, cause: 'burn', text: '唐僧 被灼烧' },
    ];
    const plan = planPhaseEvents(createCombatAnimator(), { events, units }, ANIMS, PRES);
    expect(plan).toBeTruthy();
    expect(plan!.kind).toBe('phase-events');
    expect(plan!.reactions.some((r) => r.kind === 'stun' && r.targetId === 'e2')).toBe(true);
    expect(plan!.reactions.some((r) => r.kind === 'burn' && r.targetId === 'tang-sanzang')).toBe(true);
    expect(plan!.sfx).toEqual(expect.arrayContaining(['combat2-stun', 'combat2-burn']));
    expect(planPhaseEvents(createCombatAnimator(), { events: [{ type: 'info', text: '第 3 回合 · 我方行动' }], units }, ANIMS, PRES)).toBeNull();
    const fast = planPhaseEvents(createCombatAnimator({ fastCombat: true }), { events, units }, ANIMS, PRES)!;
    expect(fast.beats).toHaveLength(0);
    expect(fast.sfx.every((id) => ANIMS.fastCombat.keepSfx.includes(id))).toBe(true);
  });

  it('未知/未映射条目安全回退（不抛错、标记 fallback）', () => {
    const plan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        actionKind: 'skill',
        entryId: 'not-exist',
        entryName: '未知技能',
        events: [{ type: 'action-start', actorId: 'sun-wukong', actionKind: 'skill' }],
      }),
      ANIMS,
      PRES,
    );
    expect(plan.fallback).toBe(true);
    expect(plan.hitFrame).toBeGreaterThan(0);
    expect(plan.duration).toBeGreaterThan(0);
    expect(plan.beats.length).toBeGreaterThan(0);
  });

  it('防守分支：主动防御特效锚定施术者；跳过与答错可区分；防御失败只出一条 popup', () => {
    const units = baseUnits();
    // 主动防御：护身特效与镜头不得落在敌人身上
    const defend = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        actionKind: 'defend',
        targetId: 'e1',
        events: [
          { type: 'action-start', actorId: 'tang-sanzang', targetId: 'e1', actionKind: 'defend' },
          { type: 'defending', actorId: 'tang-sanzang', text: '唐僧 摆出防御姿态' },
        ],
      }),
      ANIMS,
      PRES,
    );
    const defendFx = defend.beats.filter((b) => b.channel === 'fx' && b.fx === 'fx-defend-aura');
    expect(defendFx.length).toBeGreaterThan(0);
    expect(defendFx.every((b) => b.targetId === 'tang-sanzang' || b.actorId === 'tang-sanzang')).toBe(true);
    expect(defend.beats.some((b) => (b.channel === 'fx' || b.channel === 'camera') && b.targetId === 'e1')).toBe(false);

    // 敌方防守判定：答错=硬受击；跳过=同样全额受击，但额外显示“放弃防守”并播 miss 提示音
    const hurtEvents: CombatEvent[] = [{ type: 'damage', actorId: 'e1', targetId: 'tang-sanzang', amount: 8 }];
    const wrong = planPerformance(
      createCombatAnimator(),
      enemyInput({ actorId: 'e1', units, correct: false, skipped: false, events: hurtEvents }),
      ANIMS,
      PRES,
    );
    const skipped = planPerformance(
      createCombatAnimator(),
      enemyInput({ actorId: 'e1', units, correct: false, skipped: true, events: hurtEvents }),
      ANIMS,
      PRES,
    );
    expect(wrong.reactions.map((r) => r.kind)).toContain('hit');
    expect(skipped.reactions.map((r) => r.kind)).toContain('hit');
    expect(wrong.sfx).not.toContain('combat2-miss');
    expect(skipped.sfx).toContain('combat2-miss');
    expect(wrong.beats.some((b) => b.channel === 'label' && b.text === '放弃防守')).toBe(false);
    expect(skipped.beats.some((b) => b.channel === 'label' && b.text === '放弃防守')).toBe(true);

    // 主动防御失败：规则只发一条 info；表现层不应同刻叠两条“防御失败”文案
    const defendFail = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'tang-sanzang',
        actionKind: 'defend',
        correct: false,
        combo: 0,
        events: [
          { type: 'action-start', actorId: 'tang-sanzang', targetId: 'e1', actionKind: 'defend' },
          { type: 'info', actorId: 'tang-sanzang', text: '唐僧 防御失败，未进入姿态' },
        ],
      }),
      ANIMS,
      PRES,
    );
    const failPopups = defendFail.beats.filter((b) => b.channel === 'popup' && b.targetId === 'tang-sanzang');
    expect(failPopups).toHaveLength(1);
    expect(failPopups[0]?.text).toBe('防御失败');
  });

  it('回合阶段定身/封禁：按 actorId 生成自身状态反应，绝不生成虚假招式或敌方受击', () => {
    const units = baseUnits();
    const stunned = planPhaseEvents(
      createCombatAnimator(),
      {
        units,
        events: [{ type: 'status', actorId: 'tang-sanzang', text: '唐僧 被定身，无法行动' }],
      },
      ANIMS,
      PRES,
    );
    expect(stunned, '定身跳过应有自身状态演出').toBeTruthy();
    expect(stunned!.reactions.some((r) => r.kind === 'stun' && r.targetId === 'tang-sanzang')).toBe(true);
    expect(stunned!.reactions.some((r) => r.targetId === 'e1' || r.targetId === 'e2')).toBe(false);
    expect(stunned!.sfx.some((id) => id.startsWith('atk-tang-') || id.startsWith('sig-'))).toBe(false);
    expect(stunned!.burstFx).toBeNull();

    const sealed = planPhaseEvents(
      createCombatAnimator(),
      {
        units,
        events: [{ type: 'status', actorId: 'sun-wukong', text: '孙悟空 兵器被收，无法行动' }],
      },
      ANIMS,
      PRES,
    );
    expect(sealed).toBeTruthy();
    expect(sealed!.reactions.some((r) => r.kind === 'seal' && r.targetId === 'sun-wukong')).toBe(true);
    expect(sealed!.reactions.some((r) => r.targetId === 'e1' || r.targetId === 'e2')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// V2.4.1 附加效果演出（effectCues → 时间轴；真实 PRES 映射 + 真实领域事件）
// ---------------------------------------------------------------------------

function extraCuesFor(entryId: string) {
  return buildExtraEffectCues(TREASURE_CATALOG.find((t) => t.id === entryId)?.extraEffects);
}

interface ExtraDomain {
  events: CombatEvent[];
  units: Record<string, PlanUnit>;
  actorId: string;
  targetId: string;
}

/** 用真实领域引擎跑一次宝物行动，拿到真实事件顺序（含 fromExtraEffect 归因）与单位存活快照。 */
function extraDomain(
  entryId: string,
  options: { correct?: boolean; enemyMaxHp?: number; enemyHp?: number } = {},
): ExtraDomain {
  const actorId = 'sun-wukong';
  const targetId = 'e1';
  const actor: UnitStats = {
    id: actorId,
    name: '孙悟空',
    portraitKey: '孙悟空',
    level: 1,
    maxHp: 160,
    hp: 160,
    mp: 0,
    maxMp: 0,
    atk: 40,
    mag: 0,
    def: 20,
    mdef: 0,
    spd: 0,
    isCore: false,
    isEnemy: false,
    statuses: [],
    mods: emptyMods(),
  };
  const enemyMaxHp = options.enemyMaxHp ?? 600;
  const enemyHp = options.enemyHp ?? enemyMaxHp;
  const enemyUnit: UnitStats = {
    id: 'e1',
    name: '妖',
    portraitKey: '妖',
    level: 1,
    maxHp: enemyMaxHp,
    hp: enemyHp,
    mp: 0,
    maxMp: 0,
    atk: 20,
    mag: 0,
    def: 5,
    mdef: 0,
    spd: 0,
    isCore: false,
    isEnemy: true,
    statuses: [],
    mods: emptyMods(),
  };
  const state = createCombat({
    nan: 30,
    difficulty: '基础',
    party: [actor],
    enemies: [enemyUnit],
    rng: () => 0.5,
  });
  state.treasureLoadout = [entryId];
  resolvePartyAction(state, { kind: 'artifact', actorId, targetId, entryId }, options.correct ?? true);
  const units: Record<string, PlanUnit> = {};
  for (const unit of [...state.party, ...state.enemies]) {
    units[unit.id] = { id: unit.id, team: unit.isEnemy ? 'enemy' : 'party', alive: unit.hp > 0 };
  }
  return { events: state.events, units, actorId, targetId };
}

function artifactInput(entryId: string, domain: ExtraDomain, overrides: Partial<PerformanceInput> = {}): PerformanceInput {
  const def = TREASURE_CATALOG.find((t) => t.id === entryId);
  return partyInput({
    actorId: domain.actorId,
    actionKind: 'artifact',
    targetId: domain.targetId,
    entryId,
    entryName: def?.name ?? entryId,
    correct: true,
    combo: 1,
    events: domain.events,
    units: domain.units,
    eligibleTargetIds: ['e1'],
    extraEffects: extraCuesFor(entryId),
    ...overrides,
  });
}

describe('V2.4.1 附加效果演出：effectCues → 时间轴（真实 PRES 映射 + 实际事件）', () => {
  it('火尖枪：burn cue 标签在 hitFrame+64、目标 e1、payload 完整；灼烧反应飘字增强为「灼烧 12/回合」', () => {
    const domain = extraDomain('huojian-qiang');
    expect(domain.events.filter((e) => e.type === 'damage')).toHaveLength(1);
    const plan = planPerformance(createCombatAnimator(), artifactInput('huojian-qiang', domain), ANIMS, PRES);

    const cueBeats = plan.beats.filter((b) => b.channel === 'label' && b.source === 'extra');
    expect(cueBeats).toHaveLength(1);
    const cue = cueBeats[0]!;
    expect(cue).toMatchObject({
      at: plan.hitFrame + 64,
      actorId: 'sun-wukong',
      targetId: 'e1',
      text: '附加效果 · 灼烧',
      extra: {
        label: '灼烧',
        detail: '每回合 12 点伤害 · 持续 2 回合',
        icon: 'burn',
        tone: 'fire',
        kind: 'status',
        status: 'burn',
        targetIds: ['e1'],
      },
    });
    expect(cue.extra!.detail).toContain('每回合 12 点伤害');
    expect(cue.extra!.detail).toContain('持续 2 回合');
    // 主命中仍在 hitFrame；burn 反应仍在（目标/时刻不变），仅 popup 文本被增强。
    const hitReactions = plan.reactions.filter((r) => r.kind === 'hit');
    expect(hitReactions).toHaveLength(1);
    expect(hitReactions[0]).toMatchObject({ at: plan.hitFrame, targetId: 'e1' });
    const burnReactions = plan.reactions.filter((r) => r.kind === 'burn');
    expect(burnReactions).toHaveLength(1);
    expect(burnReactions[0]).toMatchObject({ targetId: 'e1', at: plan.hitFrame + 80 });
    const burnPopups = plan.beats.filter((b) => b.channel === 'popup' && b.reaction === 'burn');
    expect(burnPopups).toHaveLength(1);
    expect(burnPopups[0]).toMatchObject({ targetId: 'e1', text: '灼烧 12/回合', at: burnReactions[0]!.at });
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-burn-flames' && b.at === burnReactions[0]!.at)).toBe(true);
    expect(plan.duration).toBeGreaterThan(plan.hitFrame);
  });

  it('蟠龙拐杖：guard cue 目标=行动者、detail 含「替队友挡下攻击」；护法反应 target=self 且飘字「护法 2 回合」', () => {
    const domain = extraDomain('panlong-guaizhang');
    const plan = planPerformance(createCombatAnimator(), artifactInput('panlong-guaizhang', domain), ANIMS, PRES);
    const cue = plan.beats.find((b) => b.channel === 'label' && b.source === 'extra')!;
    expect(cue).toBeTruthy();
    expect(cue).toMatchObject({
      at: plan.hitFrame + 64,
      actorId: 'sun-wukong',
      targetId: 'sun-wukong',
      text: '附加效果 · 护法',
      extra: {
        label: '护法',
        detail: '替队友挡下攻击 · 持续 2 回合',
        icon: 'guard',
        tone: 'guard',
        kind: 'status',
        status: 'guard',
        targetIds: ['sun-wukong'],
      },
    });
    expect(cue.extra!.detail).toContain('替队友挡下攻击');
    const guardReactions = plan.reactions.filter((r) => r.kind === 'guard');
    expect(guardReactions).toHaveLength(1);
    expect(guardReactions[0]).toMatchObject({ targetId: 'sun-wukong', at: plan.hitFrame + 80 });
    const guardPopups = plan.beats.filter((b) => b.channel === 'popup' && b.reaction === 'guard');
    expect(guardPopups).toHaveLength(1);
    expect(guardPopups[0]).toMatchObject({ targetId: 'sun-wukong', text: '护法 2 回合', at: guardReactions[0]!.at });
    // 护法反应自身的特效/目标仍是自身（未被附加 cue 的 target 解析改到敌方）。
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-guard-aura' && b.targetId === 'sun-wukong')).toBe(true);
  });

  it('阴阳二气瓶：附加火伤独立演出（hitFrame+220），cue 火伤 / 火焰 FX / 灼烧音 / 「附加火伤 -N」/ hpOps 投影 / duration 延长', () => {
    const domain = extraDomain('yinyang-erqi-ping');
    const extraEvent = domain.events.find((e) => e.type === 'damage' && e.fromExtraEffect)!;
    expect(extraEvent).toMatchObject({ targetId: 'e1', element: 'fire', fromExtraEffect: true });
    const amount = extraEvent.amount!;
    expect(amount).toBe(46); // 属性公式：ATK 40 × 1.2 × (1 − 5/135) = round(46.22) = 46（非 240 比例制）
    const snapshot = {
      units: { 'sun-wukong': { hp: 160, maxHp: 160 }, e1: { hp: 600, maxHp: 600 } },
      qi: 0,
      maxQi: 100,
      combo: 1,
      round: 1,
    };
    const plan = planPerformance(
      createCombatAnimator(),
      artifactInput('yinyang-erqi-ping', domain, { snapshot }),
      ANIMS,
      PRES,
    );
    const at = plan.hitFrame + 220;
    expect(at).toBeGreaterThan(plan.hitFrame + 150);

    // 附加伤害不占主命中：hitFrame 无 hit 反应；唯一 hit 反应在 at。
    const hitReactions = plan.reactions.filter((r) => r.kind === 'hit');
    expect(hitReactions).toHaveLength(1);
    expect(hitReactions[0]).toMatchObject({ at, targetId: 'e1', amount });
    // 主效果眩晕反应仍在 +80，未被附加伤害替换。
    expect(plan.reactions.some((r) => r.kind === 'stun' && r.targetId === 'e1' && r.at === plan.hitFrame + 80)).toBe(true);

    // cue label 在 at-20：附加效果 · 火伤（kind damage / icon fire / tone fire / 无 status）。
    const cue = plan.beats.find((b) => b.channel === 'label' && b.source === 'extra')!;
    expect(cue).toBeTruthy();
    expect(cue).toMatchObject({
      at: at - 20,
      actorId: 'sun-wukong',
      targetId: 'e1',
      text: '附加效果 · 火伤',
      extra: {
        label: '火伤',
        detail: '120% 火属性伤害',
        icon: 'fire',
        tone: 'fire',
        kind: 'damage',
        targetIds: ['e1'],
      },
    });
    expect(cue.extra!.status).toBeUndefined();

    // 主题 FX/SFX（source=extra）+ addReaction 的受击/命中音（source=reaction）。
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-burn-flames' && b.at === at && b.source === 'extra')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'sfx' && b.sfx === 'combat2-burn' && b.at === at && b.source === 'extra')).toBe(true);
    expect(plan.sfx).toContain('combat2-burn');
    expect(plan.sfx).toContain('combat2-hit');
    expect(plan.sfx).toContain('combat2-hurt-enemy');

    // 飘字「附加火伤 -240」在 at（hit 反应；tone=damage）。
    const popups = plan.beats.filter((b) => b.channel === 'popup' && b.reaction === 'hit');
    expect(popups).toHaveLength(1);
    expect(popups[0]).toMatchObject({ at, targetId: 'e1', text: `附加火伤 -${amount}`, amount, tone: 'damage' });

    // hpOps 投影：hitFrame / +80 仍为 600；at 时扣至 600-amount。
    const syncs = plan.beats.filter((b) => b.channel === 'sync' && b.view);
    expect(syncs.find((b) => b.at === plan.hitFrame)!.view!.hp.e1).toBe(600);
    expect(syncs.find((b) => b.at === plan.hitFrame + 80)!.view!.hp.e1).toBe(600);
    const syncExtra = syncs.find((b) => b.at === at);
    expect(syncExtra, '附加伤害时刻应有 sync 投影').toBeTruthy();
    expect(syncExtra!.view!.hp.e1).toBe(600 - amount);

    // duration 覆盖附加伤害与其收势。
    expect(plan.duration).toBeGreaterThan(at);
  });

  it('阴阳二气瓶击杀：KO 排在附加伤害之后（at+220 → KO at+300），duration 覆盖 KO', () => {
    const domain = extraDomain('yinyang-erqi-ping', { enemyMaxHp: 100, enemyHp: 40 });
    const extraEvent = domain.events.find((e) => e.type === 'damage' && e.fromExtraEffect)!;
    expect(extraEvent.amount).toBe(46); // 属性公式：ATK 40 × 1.2 × (1 − 5/135) = 46 > 40 → 击杀
    expect(domain.events.some((e) => e.type === 'ko' && e.targetId === 'e1')).toBe(true);
    const plan = planPerformance(createCombatAnimator(), artifactInput('yinyang-erqi-ping', domain), ANIMS, PRES);
    const hit = plan.reactions.find((r) => r.kind === 'hit' && r.targetId === 'e1')!;
    const ko = plan.reactions.find((r) => r.kind === 'ko-enemy' && r.targetId === 'e1')!;
    expect(hit.at).toBe(plan.hitFrame + 220);
    expect(ko).toBeTruthy();
    expect(ko.at).toBeGreaterThan(hit.at);
    expect(ko.at).toBeGreaterThanOrEqual(hit.at + 80);
    expect(plan.duration).toBeGreaterThan(ko.at);
    expect(plan.beats.some((b) => b.channel === 'label' && b.source === 'extra' && b.text === '附加效果 · 火伤')).toBe(true);
  });

  it('非伤害 cue 顺序：跳过 damage cue，多个非伤害 cue 按 hitFrame+64+idx*90 递增；target 按 statusTargets/target 解析', () => {
    const domain = extraDomain('huojian-qiang');
    const burn = extraCuesFor('huojian-qiang')[0]!;
    const guard = extraCuesFor('panlong-guaizhang')[0]!;
    const fireDamage = extraCuesFor('yinyang-erqi-ping')[0]!;
    const plan = planPerformance(
      createCombatAnimator(),
      artifactInput('huojian-qiang', domain, { extraEffects: [burn, fireDamage, guard] }),
      ANIMS,
      PRES,
    );
    const cueBeats = plan.beats.filter((b) => b.channel === 'label' && b.source === 'extra');
    expect(cueBeats.map((b) => b.text)).toEqual(['附加效果 · 灼烧', '附加效果 · 护法']);
    expect(cueBeats.map((b) => b.at)).toEqual([plan.hitFrame + 64, plan.hitFrame + 154]);
    expect(cueBeats[0]).toMatchObject({ targetId: 'e1', extra: { label: '灼烧', targetIds: ['e1'] } });
    // 火尖枪 entry 无 guard 的 statusTargets → 回退 cue.target='self' → 目标为行动者。
    expect(cueBeats[1]).toMatchObject({ targetId: 'sun-wukong', extra: { label: '护法', targetIds: ['sun-wukong'] } });
  });

  it('失败答题：无 cue label、无附加反应/飘字（合成 fromExtraEffect 事件在失败时同样被抑制）', () => {
    const domain = extraDomain('huojian-qiang', { correct: false });
    // 失败：敌方目标不受伤害（仅我方被反击，属既有规则）；无 fromExtraEffect 事件。
    expect(domain.events.some((e) => e.type === 'damage' && e.targetId === 'e1')).toBe(false);
    expect(domain.events.some((e) => e.type === 'damage' && e.fromExtraEffect)).toBe(false);
    const plan = planPerformance(
      createCombatAnimator(),
      artifactInput('huojian-qiang', domain, { correct: false, combo: 0 }),
      ANIMS,
      PRES,
    );
    expect(plan.beats.some((b) => b.source === 'extra')).toBe(false);
    expect(plan.beats.some((b) => b.channel === 'label' && (b.text ?? '').includes('附加效果'))).toBe(false);
    expect(plan.beats.some((b) => b.channel === 'popup' && b.text === '灼烧 12/回合')).toBe(false);
    expect(plan.reactions.some((r) => r.kind === 'burn')).toBe(false);

    const synthetic = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        actionKind: 'artifact',
        entryId: 'yinyang-erqi-ping',
        entryName: '阴阳二气瓶',
        correct: false,
        combo: 0,
        events: [{ type: 'damage', targetId: 'e1', amount: 120, element: 'fire', fromExtraEffect: true }],
        extraEffects: extraCuesFor('yinyang-erqi-ping'),
      }),
      ANIMS,
      PRES,
    );
    expect(synthetic.beats.some((b) => b.source === 'extra')).toBe(false);
    expect(synthetic.reactions.some((r) => r.kind === 'hit')).toBe(false);
    expect(synthetic.beats.some((b) => b.channel === 'popup' && (b.text ?? '').includes('附加火伤'))).toBe(false);
  });

  it('reduced：附加 cue label 归 0 且保留 extra payload；灼烧/附加火伤 popup 保留；通道仍在允许集合、无 fx', () => {
    const firePlan = planPerformance(
      createCombatAnimator({ reducedMotion: true }),
      artifactInput('huojian-qiang', extraDomain('huojian-qiang')),
      ANIMS,
      PRES,
    );
    expect(firePlan.mode).toBe('reduced');
    expect(firePlan.beats.every((b) => ['label', 'sfx', 'flash', 'popup', 'sync'].includes(b.channel))).toBe(true);
    const fireCue = firePlan.beats.find((b) => b.channel === 'label' && b.source === 'extra')!;
    expect(fireCue).toBeTruthy();
    expect(fireCue.at).toBe(0);
    expect(fireCue.extra).toMatchObject({
      label: '灼烧',
      detail: '每回合 12 点伤害 · 持续 2 回合',
      icon: 'burn',
      tone: 'fire',
      kind: 'status',
      status: 'burn',
      targetIds: ['e1'],
    });
    const burnPopup = firePlan.beats.find((b) => b.channel === 'popup' && b.reaction === 'burn')!;
    expect(burnPopup).toMatchObject({ text: '灼烧 12/回合' });

    const yinDomain = extraDomain('yinyang-erqi-ping');
    const extraAmount = yinDomain.events.find((e) => e.type === 'damage' && e.fromExtraEffect)!.amount!;
    const yinPlan = planPerformance(
      createCombatAnimator({ reducedMotion: true }),
      artifactInput('yinyang-erqi-ping', yinDomain),
      ANIMS,
      PRES,
    );
    expect(yinPlan.beats.some((b) => b.channel === 'fx')).toBe(false);
    expect(
      yinPlan.beats.some((b) => b.channel === 'label' && b.source === 'extra' && b.text === '附加效果 · 火伤' && b.at === 0),
    ).toBe(true);
    expect(
      yinPlan.beats.some((b) => b.channel === 'popup' && b.reaction === 'hit' && b.text === `附加火伤 -${extraAmount}`),
    ).toBe(true);
  });

  it('fast：beats 清空、仅保留 keepSfx；无附加 cue 演出', () => {
    const firePlan = planPerformance(
      createCombatAnimator({ fastCombat: true }),
      artifactInput('huojian-qiang', extraDomain('huojian-qiang')),
      ANIMS,
      PRES,
    );
    expect(firePlan.fast).toBe(true);
    expect(firePlan.beats).toHaveLength(0);
    expect(firePlan.duration).toBe(0);
    expect(firePlan.sfx.every((id) => ANIMS.fastCombat.keepSfx.includes(id))).toBe(true);

    const yinPlan = planPerformance(
      createCombatAnimator({ fastCombat: true }),
      artifactInput('yinyang-erqi-ping', extraDomain('yinyang-erqi-ping')),
      ANIMS,
      PRES,
    );
    expect(yinPlan.fast).toBe(true);
    expect(yinPlan.beats).toHaveLength(0);
    expect(yinPlan.sfx.every((id) => ANIMS.fastCombat.keepSfx.includes(id))).toBe(true);
  });

  it('无附加效果条目（紫金红葫芦）：传/不传 cues 计划完全一致，无 source=extra beat、不改默认眩晕飘字', () => {
    const domain = extraDomain('zijin-honghulu');
    expect(extraCuesFor('zijin-honghulu')).toEqual([]);
    const withCues = planPerformance(createCombatAnimator(), artifactInput('zijin-honghulu', domain), ANIMS, PRES);
    const withoutCues = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        actionKind: 'artifact',
        targetId: 'e1',
        entryId: 'zijin-honghulu',
        entryName: '紫金红葫芦',
        correct: true,
        combo: 1,
        events: domain.events,
        units: domain.units,
        eligibleTargetIds: ['e1'],
      }),
      ANIMS,
      PRES,
    );
    expect(withCues.duration).toBe(withoutCues.duration);
    expect(withCues.hitFrame).toBe(withoutCues.hitFrame);
    expect(withCues.reactions).toEqual(withoutCues.reactions);
    expect(withCues.beats).toEqual(withoutCues.beats);
    expect(withCues.sfx).toEqual(withoutCues.sfx);
    expect(withCues.beats.some((b) => b.source === 'extra' || b.extra !== undefined)).toBe(false);
    expect(withCues.reactions.some((r) => r.kind === 'stun' && r.targetId === 'e1')).toBe(true);
    // 无附加 cue 的条目：眩晕飘字不被「附加效果」口径改写（保持原默认文案，不是「定身 2 回合」）。
    const stunPopup = withCues.beats.find((b) => b.channel === 'popup' && b.reaction === 'stun');
    expect(stunPopup?.text).toBeTruthy();
    expect(stunPopup?.text).not.toBe('定身 2 回合');
  });

  it('主效果状态飘字增强：传 statusPopups 时打上回合数（定身 1 回合 / 护盾 1 回合），缺省保持旧默认', () => {
    const domain = extraDomain('zijin-honghulu');
    const plain = planPerformance(createCombatAnimator(), artifactInput('zijin-honghulu', domain), ANIMS, PRES);
    const enriched = planPerformance(
      createCombatAnimator(),
      artifactInput('zijin-honghulu', domain, { statusPopups: { stun: '定身 1 回合' } }),
      ANIMS,
      PRES,
    );
    const plainStun = plain.beats.find((b) => b.channel === 'popup' && b.reaction === 'stun');
    const enrichedStun = enriched.beats.find((b) => b.channel === 'popup' && b.reaction === 'stun');
    expect(plainStun?.text).toBeTruthy();
    expect(plainStun?.text).not.toBe('定身 1 回合');
    expect(enrichedStun).toMatchObject({ text: '定身 1 回合', reaction: 'stun', targetId: 'e1' });
    // 反应 kind/目标/时刻与不传时完全一致（只改飘字文本）。
    expect(enriched.reactions).toEqual(plain.reactions);

    // 全队护盾（袈裟护体）：5 名队员飘字统一为「护盾 1 回合」（不改目标/时刻）。
    const skillInput = (extra: Partial<PerformanceInput> = {}): PerformanceInput =>
      partyInput({
        actorId: 'tang-sanzang',
        actionKind: 'skill',
        entryId: 'jiasha-huti',
        entryName: '袈裟护体',
        events: [{ type: 'action-start', actorId: 'tang-sanzang', actionKind: 'skill', entryId: 'jiasha-huti', text: '' }],
        ...extra,
      });
    const shieldPlain = planPerformance(createCombatAnimator(), skillInput(), ANIMS, PRES);
    const shieldEnriched = planPerformance(
      createCombatAnimator(),
      skillInput({ statusPopups: { shield: '护盾 1 回合' } }),
      ANIMS,
      PRES,
    );
    const enrichedShieldPopups = shieldEnriched.beats.filter((b) => b.channel === 'popup' && b.reaction === 'shield');
    expect(enrichedShieldPopups.length).toBeGreaterThanOrEqual(4);
    expect(enrichedShieldPopups.every((b) => b.text === '护盾 1 回合')).toBe(true);
    expect(shieldPlain.beats.filter((b) => b.channel === 'popup' && b.reaction === 'shield').every((b) => b.text !== '护盾 1 回合')).toBe(true);
    expect(shieldEnriched.reactions).toEqual(shieldPlain.reactions);
  });
});

describe('技能系统表现接线（issue #4 M2-UI）', () => {
  it('形态普攻：entryId=form-<id> 走 forms 区块（专属 fx/签名音），标签用形态普攻名', () => {
    const input = partyInput({
      actorId: 'sun-wukong',
      entryId: 'form-wukong-sparrow',
      entryName: '啄击',
      events: [
        { type: 'action-start', actorId: 'sun-wukong', targetId: 'e1', actionKind: 'attack', entryId: 'form-wukong-sparrow' },
        { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 17 },
        { type: 'hit', actorId: 'sun-wukong', targetId: 'e1', amount: 17 },
      ],
    });
    const plan = planPerformance(createCombatAnimator(), input, ANIMS, PRES);
    expect(plan.fallback).toBe(false);
    expect(plan.burstFx).toBe('fx-form-wukong-sparrow');
    expect(plan.signatureSfx).toBe('atk-form-wukong-sparrow');
    expect(plan.beats.some((b) => b.channel === 'label' && b.text === '啄击')).toBe(true);
    expect(plan.reactions.some((r) => r.targetId === 'e1' && r.kind === 'hit')).toBe(true);
  });

  it('形态普攻：input 未带 entryId 时按 action-start 事件的 entryId 识别 forms 区块', () => {
    const input = partyInput({
      actorId: 'sun-wukong',
      events: [
        { type: 'action-start', actorId: 'sun-wukong', targetId: 'e1', actionKind: 'attack', entryId: 'form-bajie-boar' },
        { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 20 },
      ],
    });
    const plan = planPerformance(createCombatAnimator(), input, ANIMS, PRES);
    expect(plan.burstFx).toBe('fx-form-bajie-boar');
    expect(plan.signatureSfx).toBe('atk-form-bajie-boar');
  });

  it('形态招式：formskill:<formId>:<i> 映射到该形态 forms 条目，标签用招式名', () => {
    const input = partyInput({
      actorId: 'sun-wukong',
      actionKind: 'skill',
      entryId: 'formskill:wukong-sparrow:0',
      entryName: '穿林疾啄',
      events: [
        { type: 'action-start', actorId: 'sun-wukong', targetId: 'e1', actionKind: 'skill', entryId: 'formskill:wukong-sparrow:0' },
        { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 15 },
        { type: 'status', actorId: 'sun-wukong', entryId: 'formskill:wukong-sparrow:0', text: '孙悟空 施展「穿林疾啄」' },
      ],
    });
    const plan = planPerformance(createCombatAnimator(), input, ANIMS, PRES);
    expect(plan.burstFx).toBe('fx-form-wukong-sparrow');
    expect(plan.signatureSfx).toBe('sig-formskill-wukong-sparrow-0');
    expect(plan.beats.some((b) => b.channel === 'label' && b.text === '穿林疾啄')).toBe(true);
    // 伤害类形态招式的爆发锚在目标身上（形态条目 target=self 不应把 fx 打到施法者）
    expect(plan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-form-wukong-sparrow' && b.targetId === 'e1')).toBe(true);
  });

  it('入形/收法/分身事件：form-enter 专属 fx+签名音+横幅；form-exit/clone 轻量提示', () => {
    const enterPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        actionKind: 'skill',
        entryId: 'qishier-bian',
        events: [
          { type: 'action-start', actorId: 'sun-wukong', actionKind: 'skill', entryId: 'qishier-bian' },
          { type: 'info', actorId: 'sun-wukong', infoKind: 'form-enter', entryId: 'form-wukong-sparrow', text: '孙悟空 化作「麻雀」' },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(enterPlan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-form-wukong-sparrow')).toBe(true);
    expect(enterPlan.sfx).toContain('sig-form-wukong-sparrow');
    expect(enterPlan.beats.some((b) => b.channel === 'label' && b.text === '孙悟空 化作「麻雀」')).toBe(true);
    expect(enterPlan.beats.find((b) => b.channel === 'label' && b.text === '孙悟空 化作「麻雀」')?.formChange).toEqual({
      unitId: 'sun-wukong',
      formId: 'wukong-sparrow',
    });

    const exitPlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        events: [{ type: 'info', actorId: 'sun-wukong', infoKind: 'form-exit', entryId: 'form-wukong-sparrow', formExitReason: 'dismiss', text: '孙悟空 现出本相' }],
      }),
      ANIMS,
      PRES,
    );
    expect(exitPlan.beats.some((b) => b.channel === 'popup' && b.text === '孙悟空 现出本相')).toBe(true);
    expect(exitPlan.sfx).toContain('form-revert');
    expect(exitPlan.beats.find((b) => b.channel === 'label' && b.text === '孙悟空 现出本相')?.formChange).toEqual({
      unitId: 'sun-wukong',
      formId: null,
    });

    const clonePlan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        events: [{ type: 'info', actorId: 'sun-wukong', infoKind: 'clone', text: '孙悟空 唤出 2 个毫毛分身' }],
      }),
      ANIMS,
      PRES,
    );
    expect(clonePlan.beats.some((b) => b.channel === 'popup' && b.text === '孙悟空 唤出 2 个毫毛分身')).toBe(true);
    expect(clonePlan.beats.some((b) => b.channel === 'fx' && b.fx === 'fx-dodge-afterimage')).toBe(true);
  });

  it('Boss 阶段与抗性：phase 事件映射横幅/镜头/闪光，resist 映射 immune 反应', () => {
    const units = {
      ...baseUnits(),
      e1: { id: 'e1', team: 'enemy' as const, alive: true, archetype: 'demon', attackVariant: 0, isBoss: true },
    };
    const plan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        units,
        events: [
          { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 30 },
          { type: 'info', targetId: 'e1', infoKind: 'phase', skillName: '狂风暴起', text: '黄风怪 狂风大作，进入「狂风暴起」' },
          { type: 'info', targetId: 'e1', infoKind: 'resist', text: '黄风怪 以抗性抵住了控制' },
        ],
      }),
      ANIMS,
      PRES,
    );
    expect(plan.beats.some((b) => b.channel === 'label' && b.text === '「狂风暴起」')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'camera' && b.targetId === 'e1')).toBe(true);
    expect(plan.beats.some((b) => b.channel === 'flash' && b.targetId === 'e1')).toBe(true);
    expect(plan.reactions.some((r) => r.kind === 'immune' && r.targetId === 'e1')).toBe(true);
  });

  it('毫毛分身追加攻击：弱化残影 fx 辨识（不新增配置条目、不抢主受击表现）', () => {
    const plan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        events: [
          { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 20 },
          { type: 'hit', actorId: 'sun-wukong', targetId: 'e1', amount: 20 },
          { type: 'damage', actorId: 'sun-wukong', targetId: 'e1', amount: 6 },
          { type: 'hit', actorId: 'sun-wukong', targetId: 'e1', amount: 6, cause: 'skill', skillName: '毫毛化身', text: '毫毛分身追加攻击' },
        ],
      }),
      ANIMS,
      PRES,
    );
    const cloneFx = plan.beats.filter((b) => b.channel === 'fx' && b.fx === 'fx-dodge-afterimage' && b.targetId === 'e1');
    expect(cloneFx.length).toBeGreaterThanOrEqual(1);
    expect(cloneFx.every((b) => (b.intensity ?? 1) < 1)).toBe(true);
    // 主受击反应仍按伤害事件生成（分身伤害不额外冒反应）
    expect(plan.reactions.filter((r) => r.targetId === 'e1' && r.kind === 'hit')).toHaveLength(2);
  });

  it('阶段事件：form-exit/clone 信息给横幅浮字；普通回合提示仍不产出计划', () => {
    const units = baseUnits();
    const plan = planPhaseEvents(
      createCombatAnimator(),
      { events: [{ type: 'info', actorId: 'sun-wukong', infoKind: 'form-exit', text: '孙悟空 现出本相' }], units },
      ANIMS,
      PRES,
    );
    expect(plan).toBeTruthy();
    expect(plan!.beats.some((b) => b.channel === 'popup' && b.text === '孙悟空 现出本相')).toBe(true);
    expect(plan!.beats.some((b) => b.channel === 'label' && b.text === '孙悟空 现出本相')).toBe(true);
    expect(plan!.reactions).toHaveLength(0);
    expect(planPhaseEvents(createCombatAnimator(), { events: [{ type: 'info', text: '第 3 回合 · 我方行动' }], units }, ANIMS, PRES)).toBeNull();
  });

  it('收形音只在主动收法/自然到期播放：替换、KO、被擒不误播 form-revert', () => {
    const exitCases: Array<{ reason: 'dismiss' | 'expire' | 'replace' | 'ko' | 'capture'; expectRevert: boolean }> = [
      { reason: 'dismiss', expectRevert: true },
      { reason: 'expire', expectRevert: true },
      { reason: 'replace', expectRevert: false },
      { reason: 'ko', expectRevert: false },
      { reason: 'capture', expectRevert: false },
    ];
    for (const { reason, expectRevert } of exitCases) {
      const plan = planPerformance(
        createCombatAnimator(),
        partyInput({
          actorId: 'sun-wukong',
          events: [{ type: 'info', actorId: 'sun-wukong', infoKind: 'form-exit', entryId: 'form-wukong-sparrow', formExitReason: reason, text: '孙悟空 现出本相' }],
        }),
        ANIMS,
        PRES,
      );
      expect(plan.sfx.includes('form-revert'), `${reason} 收形音`).toBe(expectRevert);
    }
    const phaseDismiss = planPhaseEvents(
      createCombatAnimator(),
      {
        events: [{ type: 'info', actorId: 'sun-wukong', infoKind: 'form-exit', entryId: 'form-wukong-sparrow', formExitReason: 'dismiss', text: '孙悟空 现出本相' }],
        units: baseUnits(),
      },
      ANIMS,
      PRES,
    );
    expect(phaseDismiss?.sfx).toContain('form-revert');
    const phaseCapture = planPhaseEvents(
      createCombatAnimator(),
      {
        events: [{ type: 'info', actorId: 'sun-wukong', infoKind: 'form-exit', entryId: 'form-wukong-sparrow', formExitReason: 'capture', text: '孙悟空 现出本相' }],
        units: baseUnits(),
      },
      ANIMS,
      PRES,
    );
    expect(phaseCapture?.sfx ?? []).not.toContain('form-revert');
  });

  it('替换形态：先收形后入形，同拍 formChange 依次清空/落到新形态且只播新入形签名音', () => {
    const plan = planPerformance(
      createCombatAnimator(),
      partyInput({
        actorId: 'sun-wukong',
        actionKind: 'skill',
        entryId: 'qishier-bian',
        events: [
          { type: 'action-start', actorId: 'sun-wukong', actionKind: 'skill', entryId: 'qishier-bian' },
          { type: 'info', actorId: 'sun-wukong', infoKind: 'form-exit', entryId: 'form-wukong-sparrow', formExitReason: 'replace', text: '孙悟空 现出本相' },
          { type: 'info', actorId: 'sun-wukong', infoKind: 'form-enter', entryId: 'form-wukong-fish', text: '孙悟空 化作「游鱼」' },
        ],
      }),
      ANIMS,
      PRES,
    );
    const changes = plan.beats
      .filter((b) => b.channel === 'label' && b.formChange)
      .map((b) => b.formChange!);
    expect(changes).toEqual([
      { unitId: 'sun-wukong', formId: null },
      { unitId: 'sun-wukong', formId: 'wukong-fish' },
    ]);
    expect(plan.sfx).not.toContain('form-revert');
    expect(plan.sfx).toContain('sig-form-wukong-fish');
  });
});
