import { describe, expect, it } from 'vitest';
import {
  applyEnemyStep,
  beginEnemyStep,
  checkEnd,
  createCombat,
  damageUnit,
  emptyMods,
  resolvePartyAction,
  rhythmicDamage,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { prepareParty, type PreparedParty } from '../../../src/domain/rpg/systems';
import { partyUnitsForNan } from '../../../src/domain/rpg/team';
import type { PassiveTriggerRef } from '../../../src/domain/rpg/passiveTriggers';

function enemy(id = 'enemy-17-0', hp = 9999, atk = 10): UnitStats {
  return {
    id,
    name: '测试妖',
    portraitKey: '测试妖',
    level: 1,
    maxHp: hp,
    hp,
    mp: 0,
    maxMp: 0,
    atk,
    mag: atk,
    def: 0,
    mdef: 0,
    spd: 90,
    isCore: false,
    isEnemy: true,
    statuses: [],
    mods: emptyMods(),
  };
}

function preparedParty(): PreparedParty {
  return prepareParty(partyUnitsForNan(17, 1));
}

/** withSources=false 时保留 prepared 的数值 mods，只不注入归因元数据。 */
function makeState(prepared: PreparedParty, withSources: boolean, enemyHp = 9999): CombatState {
  const state = createCombat({
    nan: 17,
    difficulty: '基础',
    party: prepared.units,
    enemies: [enemy('enemy-17-0', enemyHp)],
    rng: () => 0.5,
  });
  state.deathSaveEntries = prepared.deathSaves;
  state.seeThrough = prepared.seeThrough;
  if (withSources) {
    state.passiveLoadout = prepared.passiveLoadout;
    state.passiveSources = prepared.passiveSources;
  }
  return state;
}

function runFire(withSources: boolean): CombatState {
  const state = makeState(preparedParty(), withSources);
  const wukong = state.party.find((unit) => unit.id === 'sun-wukong')!;
  damageUnit(state, wukong, 100, state.enemies[0]!, 'fire');
  return state;
}

function runWind(withSources: boolean): CombatState {
  const state = makeState(preparedParty(), withSources);
  const wukong = state.party.find((unit) => unit.id === 'sun-wukong')!;
  damageUnit(state, wukong, 100, state.enemies[0]!, 'wind');
  return state;
}

function runCombo(withSources: boolean): CombatState {
  const state = makeState(preparedParty(), withSources);
  const enemyId = state.enemies[0]!.id;
  // 唐僧连对 1 → 悟空连对 2：第二击实际获得 jingubang 的 comboDamagePct
  resolvePartyAction(state, { kind: 'attack', actorId: 'tang-sanzang', targetId: enemyId }, true);
  resolvePartyAction(state, { kind: 'attack', actorId: 'sun-wukong', targetId: enemyId }, true);
  return state;
}

function runQi(withSources: boolean): CombatState {
  const state = makeState(preparedParty(), withSources);
  state.phase = 'enemy';
  state.enemyQueue = [0];
  const pending = beginEnemyStep(state)!;
  applyEnemyStep(state, pending, { correct: false, skipped: true });
  return state;
}

function runDeathSave(withSources: boolean): CombatState {
  const state = makeState(preparedParty(), withSources);
  const tang = state.party.find((unit) => unit.isCore)!;
  tang.hp = 0;
  checkEnd(state);
  return state;
}

function lastDamageBy(state: CombatState, actorId: string) {
  return [...state.events].reverse().find((event) => event.type === 'damage' && event.actorId === actorId);
}

/** 去掉 passiveTriggers 后的可比较快照：用于证明归因不改变任何规则/数值/事件序列。 */
function numericSnapshot(state: CombatState) {
  return {
    party: state.party.map((unit) => ({
      id: unit.id,
      hp: unit.hp,
      maxHp: unit.maxHp,
      statuses: unit.statuses.map((status) => ({ ...status })),
    })),
    enemies: state.enemies.map((unit) => ({
      id: unit.id,
      hp: unit.hp,
      maxHp: unit.maxHp,
      statuses: unit.statuses.map((status) => ({ ...status })),
    })),
    qi: state.qi,
    combo: state.combo,
    maxCombo: state.maxCombo,
    round: state.round,
    phase: state.phase,
    result: state.result,
    judgments: { ...state.judgments },
    deathSavesUsed: [...state.deathSavesUsed],
    events: state.events.map(({ passiveTriggers: _passiveTriggers, ...rest }) => rest),
  };
}

describe('被动触发归因（仅元数据，不改变数值）', () => {
  it('createCombat 初始化空的 passiveLoadout / passiveSources', () => {
    const state = createCombat({
      nan: 17,
      difficulty: '基础',
      party: partyUnitsForNan(17, 1),
      enemies: [enemy()],
      rng: () => 0.5,
    });
    expect(state.passiveLoadout).toEqual([]);
    expect(state.passiveSources).toEqual({});
  });

  it('元素减伤：bihuo-bishui 只在火系伤害实际减伤时归因', () => {
    const withSources = runFire(true);
    const without = runFire(false);
    const damageEvent = [...withSources.events].reverse().find((e) => e.type === 'damage' && e.targetId === 'sun-wukong')!;
    expect(damageEvent.amount).toBe(50); // 100 × (1 − 0.5)
    expect(damageEvent.passiveTriggers).toEqual([
      {
        entryId: 'bihuo-bishui',
        on: 'elementReduce',
        holderId: 'sun-wukong',
        reason: 'element-reduce',
        element: 'fire',
        amount: 0.5,
      },
    ]);
    // 同数值、同事件数；未注入来源时没有归因
    const withoutEvent = [...without.events].reverse().find((e) => e.type === 'damage' && e.targetId === 'sun-wukong')!;
    expect(withoutEvent.amount).toBe(50);
    expect(withoutEvent.passiveTriggers).toBeUndefined();
    expect(withSources.events).toHaveLength(without.events.length);
  });

  it('元素免疫：dingfeng-dan 只在风系伤害被 immune 提前返回时归因', () => {
    const withSources = runWind(true);
    const without = runWind(false);
    const immune = [...withSources.events].reverse().find((e) => e.type === 'info' && e.infoKind === 'immune')!;
    expect(immune.targetId).toBe('sun-wukong');
    expect(immune.element).toBe('wind');
    expect(immune.passiveTriggers).toEqual([
      {
        entryId: 'dingfeng-dan',
        on: 'elementReduce',
        holderId: 'sun-wukong',
        reason: 'element-immune',
        element: 'wind',
      },
    ]);
    const wukong = withSources.party.find((unit) => unit.id === 'sun-wukong')!;
    expect(wukong.hp).toBe(wukong.maxHp);
    expect(withSources.events.some((e) => e.type === 'damage' && e.targetId === 'sun-wukong')).toBe(false);
    const withoutImmune = [...without.events].reverse().find((e) => e.type === 'info' && e.infoKind === 'immune')!;
    expect(withoutImmune.passiveTriggers).toBeUndefined();
    expect(withSources.events).toHaveLength(without.events.length);
  });

  it('连对加成：combo≥2 且 jingubang.comboDamagePct 实际参与时归因，combo=1 不归因', () => {
    const withSources = runCombo(true);
    const without = runCombo(false);
    const wukongDamage = lastDamageBy(withSources, 'sun-wukong')!;
    expect(wukongDamage.passiveTriggers).toEqual([
      { entryId: 'jingubang', on: 'onHit', holderId: 'sun-wukong', reason: 'combo-bonus', amount: 0.15 },
    ]);
    // 唐僧首击（连对 1）没有悟空被动归因
    expect(lastDamageBy(withSources, 'tang-sanzang')!.passiveTriggers).toBeUndefined();
    const withoutDamage = lastDamageBy(without, 'sun-wukong')!;
    expect(withoutDamage.amount).toBe(wukongDamage.amount);
    expect(withoutDamage.passiveTriggers).toBeUndefined();

    // 连对 1 的悟空攻击：即使有 comboDamagePct 配置，倍率未启用，不得归因
    const state = makeState(preparedParty(), true);
    const enemyId = state.enemies[0]!.id;
    resolvePartyAction(state, { kind: 'attack', actorId: 'sun-wukong', targetId: enemyId }, true);
    expect(state.combo).toBe(1);
    expect(lastDamageBy(state, 'sun-wukong')!.passiveTriggers).toBeUndefined();
  });

  it('回合结束回气：jiuhuan-xizhang（mpRegenPct 过渡回气 8%）归因到 qi 事件，数值与事件数不变', () => {
    const withSources = runQi(true);
    const without = runQi(false);
    const qiEvents = withSources.events.filter((e) => e.type === 'qi');
    expect(qiEvents).toHaveLength(1);
    expect(withSources.qi).toBe(8);
    expect(qiEvents[0]!.amount).toBe(8);
    expect(qiEvents[0]!.passiveTriggers).toEqual([
      { entryId: 'jiuhuan-xizhang', on: 'passive', holderId: 'tang-sanzang', reason: 'qi-regen', amount: 8 },
    ]);
    const withoutQi = without.events.filter((e) => e.type === 'qi');
    expect(withoutQi).toHaveLength(1);
    expect(withoutQi[0]!.amount).toBe(8);
    expect(withoutQi[0]!.passiveTriggers).toBeUndefined();
    expect(without.qi).toBe(8);
  });

  it('免死：jinlan-jiasha 在 applyDeathSaves 的 heal 事件上带 entryId 归因', () => {
    const withSources = runDeathSave(true);
    const without = runDeathSave(false);
    const heal = withSources.events.find((e) => e.type === 'heal' && e.targetId === 'tang-sanzang')!;
    expect(heal.deathSave).toBe(true);
    expect(heal.revive).toBe(true);
    expect(heal.cause).toBe('death-save');
    // 唐僧 Lv1 最终气血 85（含袈裟/钵盂不改气血）→ ceil(85 × 0.5) = 43
    expect(heal.amount).toBe(43);
    expect(heal.passiveTriggers).toEqual([
      { entryId: 'jinlan-jiasha', on: 'deathSave', holderId: 'tang-sanzang', reason: 'death-save', amount: 43 },
    ]);
    expect(withSources.deathSavesUsed).toEqual(['jinlan-jiasha']);
    expect(withSources.result).toBeNull();
    const withoutHeal = without.events.find((e) => e.type === 'heal' && e.targetId === 'tang-sanzang')!;
    expect(withoutHeal.deathSave).toBe(true);
    expect(withoutHeal.amount).toBe(43);
    // 免死归因来自规则已注入的 deathSaveEntries（含 entryId），不依赖 passiveSources 是否注入
    expect(withoutHeal.passiveTriggers).toEqual(heal.passiveTriggers);
    expect(without.deathSavesUsed).toEqual(['jinlan-jiasha']);
    expect(without.result).toBeNull();
  });

  it('无免死条目时不产生 heal 事件与 jinlan 归因', () => {
    const state = makeState(preparedParty(), true);
    state.deathSaveEntries = [];
    const tang = state.party.find((unit) => unit.isCore)!;
    tang.hp = 0;
    expect(checkEnd(state)).toBe(true);
    expect(state.result).toBe('defeat');
    expect(state.events.some((event) => event.type === 'heal')).toBe(false);
    expect(state.events.some((event) => event.passiveTriggers?.length)).toBe(false);
  });

  it('无对应被动/未注入来源时不产生任何归因', () => {
    // 完全未准备（无 mods、无来源）的队伍
    const plain = createCombat({
      nan: 17,
      difficulty: '基础',
      party: partyUnitsForNan(17, 1),
      enemies: [enemy()],
      rng: () => 0.5,
    });
    const plainWukong = plain.party.find((unit) => unit.id === 'sun-wukong')!;
    damageUnit(plain, plainWukong, 10, plain.enemies[0]!, 'fire');
    damageUnit(plain, plainWukong, 10, plain.enemies[0]!, 'wind');
    resolvePartyAction(plain, { kind: 'attack', actorId: 'tang-sanzang', targetId: plain.enemies[0]!.id }, true);
    resolvePartyAction(plain, { kind: 'attack', actorId: 'sun-wukong', targetId: plain.enemies[0]!.id }, true);
    expect(plain.events.every((event) => !event.passiveTriggers)).toBe(true);

    // 有被动数值但未注入 passiveSources：玩法结果仍相同，但不产生归因
    const unattributed = makeState(preparedParty(), false);
    const wukong = unattributed.party.find((unit) => unit.id === 'sun-wukong')!;
    damageUnit(unattributed, wukong, 10, unattributed.enemies[0]!, 'fire');
    damageUnit(unattributed, wukong, 10, unattributed.enemies[0]!, 'wind');
    resolvePartyAction(unattributed, { kind: 'attack', actorId: 'tang-sanzang', targetId: unattributed.enemies[0]!.id }, true);
    resolvePartyAction(unattributed, { kind: 'attack', actorId: 'sun-wukong', targetId: unattributed.enemies[0]!.id }, true);
    expect(unattributed.events.every((event) => !event.passiveTriggers)).toBe(true);
  });

  it('数值金测试：是否带归因元数据，HP/气/事件 amount/事件序列完全一致', () => {
    const scenarios: [string, (withSources: boolean) => CombatState][] = [
      ['bihuo-bishui', runFire],
      ['dingfeng-dan', runWind],
      ['jingubang', runCombo],
      ['jiuhuan-xizhang', runQi],
      ['jinlan-jiasha', runDeathSave],
    ];
    for (const [name, run] of scenarios) {
      const withSources = run(true);
      const without = run(false);
      expect(numericSnapshot(withSources), `${name} 应改变数值/事件`).toEqual(numericSnapshot(without));
      expect(withSources.events.some((event) => (event.passiveTriggers?.length ?? 0) > 0), `${name} 应产生归因`).toBe(true);
      if (name === 'jinlan-jiasha') {
        // 免死条目的 entryId 由 deathSaveEntries 直接提供，注入来源与否都会归因
        expect(without.events.some((event) => (event.passiveTriggers?.length ?? 0) > 0), `${name} 免死应始终归因`).toBe(true);
      } else {
        expect(without.events.some((event) => (event.passiveTriggers?.length ?? 0) > 0), `${name} 无来源不应归因`).toBe(false);
      }
    }
  });

  it('rhythmicDamage 可选归因参数不改变返回值', () => {
    const state = makeState(preparedParty(), true);
    state.combo = 2;
    const wukong = state.party.find((unit) => unit.id === 'sun-wukong')!;
    const enemyUnit = state.enemies[0]!;
    const triggers: PassiveTriggerRef[] = [];
    const withAttribution = rhythmicDamage(state, wukong, enemyUnit, 1, 1, triggers);
    const withoutAttribution = rhythmicDamage(state, wukong, enemyUnit, 1, 1);
    expect(withAttribution).toBe(withoutAttribution);
    expect(triggers).toEqual([
      { entryId: 'jingubang', on: 'onHit', holderId: 'sun-wukong', reason: 'combo-bonus', amount: 0.15 },
    ]);
  });
});
