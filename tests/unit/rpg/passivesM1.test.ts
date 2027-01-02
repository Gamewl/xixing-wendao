import { describe, expect, it } from 'vitest';
import {
  createCombat,
  damageUnit,
  emptyMods,
  rhythmicDamage,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { prepareParty } from '../../../src/domain/rpg/systems';
import { partyUnitsForNan } from '../../../src/domain/rpg/team';
import type { PassiveTriggerRef } from '../../../src/domain/rpg/passiveTriggers';

function foe(id = 'e1', hp = 1500): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 10, def: 0, hit: 90, isCore: false, isEnemy: true, statuses: [], mods: emptyMods() };
}

/** 第 17 难满编队伍（含铜头铁臂/天蓬水战/流沙水将/觔斗云被动）。 */
function preparedState(over: { environment?: 'water' | null; firstStrikeHolderId?: string } = {}): CombatState {
  const prepared = prepareParty(partyUnitsForNan(17, 1));
  const s = createCombat({
    nan: 17,
    difficulty: '基础',
    party: prepared.units,
    enemies: [foe()],
    rng: () => 0.5,
    environment: over.environment,
    firstStrikeHolderId: over.firstStrikeHolderId,
  });
  s.passiveLoadout = prepared.passiveLoadout;
  s.passiveSources = prepared.passiveSources;
  return s;
}

function unit(s: CombatState, id: string): UnitStats {
  return s.party.find((u) => u.id === id)!;
}

describe('铜头铁臂 physicalReduce（docs/31 §10）', () => {
  it('prepareParty 聚合：悟空 mods.physicalReduce = 0.25 且记录来源', () => {
    const s = preparedState();
    const wukong = unit(s, 'sun-wukong');
    expect(wukong.mods.physicalReduce).toBeCloseTo(0.25);
    expect(s.passiveSources['sun-wukong']!.physicalReduce).toEqual([{ entryId: 'tongtou-tiebi', value: 0.25 }]);
    expect(unit(s, 'zhu-bajie').mods.physicalReduce).toBe(0);
  });

  it('无元素伤害减免 25% 并归因（on:passive / physical-reduce）；元素伤害不走物理减免', () => {
    const s = preparedState();
    const wukong = unit(s, 'sun-wukong');
    damageUnit(s, wukong, 100, s.enemies[0]!);
    const event = [...s.events].reverse().find((e) => e.type === 'damage' && e.targetId === 'sun-wukong')!;
    expect(event.amount).toBe(75);
    expect(event.passiveTriggers).toEqual([
      { entryId: 'tongtou-tiebi', on: 'passive', holderId: 'sun-wukong', reason: 'physical-reduce', amount: 0.25 },
    ]);
    // 元素伤害仍走元素减免（避火诀 0.5），不叠加物理减免
    damageUnit(s, wukong, 100, s.enemies[0]!, 'fire');
    const fireEvent = [...s.events].reverse().find((e) => e.type === 'damage' && e.targetId === 'sun-wukong')!;
    expect(fireEvent.amount).toBe(50);
    expect(fireEvent.passiveTriggers?.every((t) => t.reason !== 'physical-reduce')).toBe(true);
  });

  it('未注入 passiveSources 时数值一致但不归因', () => {
    const prepared = prepareParty(partyUnitsForNan(17, 1));
    const s = createCombat({ nan: 17, difficulty: '基础', party: prepared.units, enemies: [foe()], rng: () => 0.5 });
    const wukong = unit(s, 'sun-wukong');
    damageUnit(s, wukong, 100, s.enemies[0]!);
    const event = [...s.events].reverse().find((e) => e.type === 'damage' && e.targetId === 'sun-wukong')!;
    expect(event.amount).toBe(75);
    expect(event.passiveTriggers).toBeUndefined();
  });
});

describe('天蓬水战/流沙水将 waterBattle（docs/31 §10）', () => {
  it('prepareParty 聚合：八戒 +15%/−15%，沙僧 +10%/−20%，并记录来源', () => {
    const s = preparedState();
    expect(unit(s, 'zhu-bajie').mods.waterBattleAtkPct).toBeCloseTo(0.15);
    expect(unit(s, 'zhu-bajie').mods.waterBattleTakenPct).toBeCloseTo(0.15);
    expect(unit(s, 'sha-wujing').mods.waterBattleAtkPct).toBeCloseTo(0.1);
    expect(unit(s, 'sha-wujing').mods.waterBattleTakenPct).toBeCloseTo(0.2);
    expect(s.passiveSources['zhu-bajie']!.waterBattle).toEqual([{ entryId: 'tianpeng-shuizhan', value: 0.15 }]);
    expect(s.passiveSources['sha-wujing']!.waterBattle).toEqual([{ entryId: 'liusha-shuijiang', value: 0.2 }]);
  });

  it('水域环境：持有者攻击 ×(1+atkPct) 并归因；非水域不生效', () => {
    const water = preparedState({ environment: 'water' });
    const bajie = unit(water, 'zhu-bajie');
    const triggers: PassiveTriggerRef[] = [];
    // dpq = 1/15（5 人队）：1500/15 × 1.15（水战）× 1.15（九齿钉钯破防）= 133
    expect(rhythmicDamage(water, bajie, water.enemies[0]!, 1, 1, triggers)).toBe(133);
    expect(triggers).toEqual([
      { entryId: 'tianpeng-shuizhan', on: 'passive', holderId: 'zhu-bajie', reason: 'water-battle', amount: 0.15 },
    ]);
    const dry = preparedState();
    const dryTriggers: PassiveTriggerRef[] = [];
    // 非水域：水战不生效，但破防仍生效 → 1500/15 × 1.15 = 115
    expect(rhythmicDamage(dry, unit(dry, 'zhu-bajie'), dry.enemies[0]!, 1, 1, dryTriggers)).toBe(115);
    expect(dryTriggers).toEqual([]);
  });

  it('水域环境：持有者受击减免 dmgTakenPct 并归因；非持有者不受影响', () => {
    const s = preparedState({ environment: 'water' });
    damageUnit(s, unit(s, 'zhu-bajie'), 100, s.enemies[0]!);
    const bajieEvent = [...s.events].reverse().find((e) => e.type === 'damage' && e.targetId === 'zhu-bajie')!;
    expect(bajieEvent.amount).toBe(85);
    expect(bajieEvent.passiveTriggers).toEqual([
      { entryId: 'tianpeng-shuizhan', on: 'passive', holderId: 'zhu-bajie', reason: 'water-battle', amount: 0.15 },
    ]);
    damageUnit(s, unit(s, 'tang-sanzang'), 100, s.enemies[0]!);
    const tangEvent = [...s.events].reverse().find((e) => e.type === 'damage' && e.targetId === 'tang-sanzang')!;
    expect(tangEvent.amount).toBe(100);
    expect(tangEvent.passiveTriggers).toBeUndefined();
    // 非水域：八戒全额受击
    const dry = preparedState();
    damageUnit(dry, unit(dry, 'zhu-bajie'), 100, dry.enemies[0]!);
    const dryEvent = [...dry.events].reverse().find((e) => e.type === 'damage' && e.targetId === 'zhu-bajie')!;
    expect(dryEvent.amount).toBe(100);
  });
});

describe('觔斗云 firstStrike（docs/31 §10）', () => {
  it('firstStrikeHolderId 注入时初始行动角色指向持有者；缺省为队首', () => {
    const s = preparedState({ firstStrikeHolderId: 'sun-wukong' });
    expect(s.party[s.activePartyIndex]!.id).toBe('sun-wukong');
    const dft = preparedState();
    expect(dft.party[dft.activePartyIndex]!.id).toBe('tang-sanzang');
    // 未注入任何新事件
    expect(s.events).toHaveLength(0);
  });
});
