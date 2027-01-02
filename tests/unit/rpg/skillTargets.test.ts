import { afterEach, describe, expect, it } from 'vitest';
import {
  createCombat,
  emptyMods,
  resolvePartyAction,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { DEFAULT_CATALOGS, setRuntimeCatalogs } from '../../../src/domain/rpg/systems';
import type { SkillRpgDef } from '../../../src/config/gameConfig';

function ally(id: string, hp = 100, maxHp = 100): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp, hp, atk: 30, def: 10, hit: 90, isCore: false, isEnemy: false, statuses: [], mods: emptyMods() };
}

function foe(id: string, hp = 600): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 10, def: 0, hit: 90, isCore: false, isEnemy: true, statuses: [], mods: emptyMods() };
}

function skill(over: Partial<SkillRpgDef>): SkillRpgDef {
  return {
    id: 'test-skill',
    name: '测试技',
    holder: 'wukong',
    cost: 10,
    description: '测试',
    effect: { kind: 'damage', power: 1 },
    source: { chapter: '第一回', quote: 'q', audit: 'approved' },
    ...over,
  };
}

function battle(skills: SkillRpgDef[], party: UnitStats[], enemies: UnitStats[], rng: () => number = () => 0.5): CombatState {
  setRuntimeCatalogs({ skills, equipment: [], treasures: [], divineArts: [] });
  const s = createCombat({ nan: 8, difficulty: '基础', party, enemies, rng });
  s.qi = 60;
  return s;
}

function damageTargets(s: CombatState): (string | undefined)[] {
  return s.events.filter((e) => e.type === 'damage' && e.actorId && !e.cause).map((e) => e.targetId);
}

afterEach(() => {
  setRuntimeCatalogs(DEFAULT_CATALOGS);
});

describe('显式目标解析（docs/31 §3 target）', () => {
  it('single-enemy：目标必须明确且为存活敌方；缺失/指定友方时拒绝且不消耗行动/资源', () => {
    const s = battle(
      [skill({ target: 'single-enemy' })],
      [ally('wukong')],
      [foe('e1'), foe('e2')],
    );
    const qi = s.qi;
    const judgments = { ...s.judgments };
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: null, entryId: 'test-skill' }, true);
    expect(damageTargets(s)).toEqual([]);
    expect(s.events.some((e) => e.text?.includes('没有合法目标'))).toBe(true);
    expect(s.qi).toBe(qi);
    expect(s.judgments).toEqual(judgments);
    // 指定友方同样非法；不再静默回退首敌
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'wukong', entryId: 'test-skill' }, true);
    expect(damageTargets(s)).toEqual([]);
    expect(s.qi).toBe(qi);
  });

  it('all-enemies：作用于全体存活敌', () => {
    const s = battle(
      [skill({ target: 'all-enemies', effect: { kind: 'damage', power: 1, scope: 'all-enemies' } })],
      [ally('wukong')],
      [foe('e1'), foe('e2'), foe('e3')],
    );
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: null, entryId: 'test-skill' }, true);
    expect(damageTargets(s)).toEqual(['e1', 'e2', 'e3']);
  });

  it('random-enemy：用注入 rng 随机选择（可复现）', () => {
    const s = battle(
      [skill({ target: 'random-enemy' })],
      [ally('wukong')],
      [foe('e1'), foe('e2'), foe('e3')],
      () => 0.6, // floor(0.6 × 3) = 1 → e2
    );
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: null, entryId: 'test-skill' }, true);
    expect(damageTargets(s)).toEqual(['e2']);
  });

  it('self：目标为自己（反击姿态挂自己）', () => {
    const s = battle(
      [skill({ target: 'self', effect: { kind: 'counter', turns: 2, power: 0.8 } })],
      [ally('wukong')],
      [foe('e1')],
    );
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    expect(s.party[0]!.statuses.some((x) => x.kind === 'counter')).toBe(true);
    expect(s.enemies[0]!.hp).toBe(600); // 不误伤敌人
  });

  it('single-ally + targetHolder：紧箍只能对悟空，选别人则提示且不消耗资源', () => {
    const jinguzhou = skill({
      id: 'jinguzhou',
      name: '紧箍儿咒',
      holder: 'tang-sanzang',
      target: 'single-ally',
      effect: { kind: 'buff', status: 'attackUp', magnitude: 0.3, turns: 2, scope: 'target', targetHolder: 'sun-wukong' },
    });
    const party = [ally('tang-sanzang'), ally('sun-wukong'), ally('zhu-bajie')];
    // 选了八戒 → 非法
    const bad = battle([jinguzhou], party, [foe('e1')]);
    const qi = bad.qi;
    resolvePartyAction(bad, { kind: 'skill', actorId: 'tang-sanzang', targetId: 'zhu-bajie', entryId: 'jinguzhou' }, true);
    expect(bad.events.some((e) => e.text?.includes('没有合法目标'))).toBe(true);
    expect(bad.qi).toBe(qi); // 被拒绝：不记判定、不回气、不耗行动
    expect(bad.party.every((u) => !u.statuses.some((x) => x.kind === 'attackUp'))).toBe(true);

    // 选悟空 → 生效
    const good = battle([jinguzhou], party, [foe('e1')]);
    resolvePartyAction(good, { kind: 'skill', actorId: 'tang-sanzang', targetId: 'sun-wukong', entryId: 'jinguzhou' }, true);
    expect(good.party.find((u) => u.id === 'sun-wukong')!.statuses.some((x) => x.kind === 'attackUp')).toBe(true);

    // 未指定目标 → 默认落到 targetHolder（悟空）
    const dft = battle([jinguzhou], party, [foe('e1')]);
    resolvePartyAction(dft, { kind: 'skill', actorId: 'tang-sanzang', targetId: null, entryId: 'jinguzhou' }, true);
    expect(dft.party.find((u) => u.id === 'sun-wukong')!.statuses.some((x) => x.kind === 'attackUp')).toBe(true);
  });

  it('single-ally：targetHolder 指向的角色阵亡 → 无合法目标', () => {
    const jinguzhou = skill({
      id: 'jinguzhou',
      name: '紧箍儿咒',
      holder: 'tang-sanzang',
      target: 'single-ally',
      effect: { kind: 'buff', status: 'attackUp', magnitude: 0.3, turns: 2, scope: 'target', targetHolder: 'sun-wukong' },
    });
    const dead = ally('sun-wukong');
    dead.hp = 0;
    const s = battle([jinguzhou], [ally('tang-sanzang'), dead], [foe('e1')]);
    const qi = s.qi;
    resolvePartyAction(s, { kind: 'skill', actorId: 'tang-sanzang', targetId: null, entryId: 'jinguzhou' }, true);
    expect(s.events.some((e) => e.text?.includes('没有合法目标'))).toBe(true);
    expect(s.qi).toBe(qi);
  });

  it('lowest-ally：治疗落到气血比例最低的队友', () => {
    const heal = skill({
      id: 'test-heal',
      name: '测试治疗',
      target: 'lowest-ally',
      effect: { kind: 'heal', power: 0.5, scope: 'lowest' },
    });
    const s = battle(
      [heal],
      [ally('wukong', 90, 100), ally('tang', 20, 100), ally('bajie', 60, 100)],
      [foe('e1')],
    );
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: null, entryId: 'test-heal' }, true);
    const tang = s.party.find((u) => u.id === 'tang')!;
    expect(tang.hp).toBe(20 + 50); // 最低血队友 +50%
    expect(s.party.find((u) => u.id === 'bajie')!.hp).toBe(60);
  });

  it('none：不选目标（伤害效果按 scope 兜底到首存活敌）', () => {
    const s = battle(
      [skill({ target: 'none', effect: { kind: 'damage', power: 0.8 } })],
      [ally('wukong')],
      [foe('e1'), foe('e2')],
    );
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: null, entryId: 'test-skill' }, true);
    expect(damageTargets(s)).toEqual(['e1']);
  });
});
