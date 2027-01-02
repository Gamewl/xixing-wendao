import { describe, expect, it } from 'vitest';
import {
  applyEnemyStep,
  beginEnemyStep,
  createCombat,
  damageUnit,
  emptyMods,
  enemyHitDamage,
  type CombatState,
  type EnemySkillSpec,
  type UnitStats,
} from '../../../src/domain/rpg/combat';

function ally(id: string, hp = 500): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 30, def: 10, hit: 90, isCore: false, isEnemy: false, statuses: [], mods: emptyMods() };
}

function foe(id: string, hp = 1000, over: Partial<UnitStats> = {}): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 10, def: 0, hit: 90, isCore: false, isEnemy: true, statuses: [], mods: emptyMods(), ...over };
}

/** 记录 rng 调用次数的可注入序列。 */
function rngSpy(values: number[]): { rng: () => number; calls: () => number } {
  let count = 0;
  return {
    rng: () => {
      const v = values[count % values.length] ?? 0.5;
      count += 1;
      return v;
    },
    calls: () => count,
  };
}

function aiBattle(skills: EnemySkillSpec[], rngValues: number[], partyIds = ['a', 'b']): { s: CombatState; calls: () => number } {
  const spy = rngSpy(rngValues);
  const s = createCombat({
    nan: 8,
    difficulty: '基础',
    party: partyIds.map((id) => ally(id)),
    enemies: [foe('e1')],
    rng: spy.rng,
  });
  s.enemySkills['e1'] = skills;
  s.phase = 'enemy';
  s.enemyQueue = [0];
  return { s, calls: spy.calls };
}

describe('敌方 AI 技能选择（docs/31 §9）', () => {
  it('先按既有顺序选目标再抽技能；weight 加权，恰好一次技能 rng', () => {
    const { s, calls } = aiBattle(
      [
        { id: 'a1', name: '甲', power: 1, weight: 1 },
        { id: 'a2', name: '乙', power: 1, weight: 3 },
      ],
      [0.9, 0.9],
    );
    const pending = beginEnemyStep(s)!;
    expect(pending.targetId).toBe('b'); // 第一次 rng：floor(0.9 × 2) = 1
    expect(pending.skill?.id).toBe('a2'); // 第二次 rng：0.9 × 4 = 3.6 → 越过甲(1)落入乙(3)
    expect(calls()).toBe(2);

    const again = aiBattle(
      [
        { id: 'a1', name: '甲', power: 1, weight: 1 },
        { id: 'a2', name: '乙', power: 1, weight: 3 },
      ],
      [0.9, 0.1],
    );
    expect(beginEnemyStep(again.s)!.skill?.id).toBe('a1'); // 0.1 × 4 = 0.4 < 1 → 甲
  });

  it('旧配置（无 AI 字段）等价均匀抽取：rng 次数与映射不变', () => {
    const { s, calls } = aiBattle(
      [
        { name: '甲', power: 1 },
        { name: '乙', power: 1 },
      ],
      [0.1, 0.6],
    );
    const pending = beginEnemyStep(s)!;
    expect(pending.skill?.name).toBe('乙'); // floor(0.6 × 2) = 1
    expect(calls()).toBe(2);
  });

  it('无合法技能 → 普攻，且不消耗技能 rng', () => {
    const { s, calls } = aiBattle([{ id: 'a1', name: '甲', power: 1, usesPerBattle: 0 }], [0.1, 0.9]);
    const pending = beginEnemyStep(s)!;
    expect(pending.skill).toBeUndefined();
    expect(calls()).toBe(1); // 仅目标抽取
  });

  it('次数尽/冷却中/血量区间/phaseMin 过滤', () => {
    // 次数尽
    const used = aiBattle([{ id: 'a1', name: '甲', power: 1, usesPerBattle: 1 }], [0.1, 0.5]);
    used.s.enemySkillUses['e1'] = { a1: 1 };
    expect(beginEnemyStep(used.s)!.skill).toBeUndefined();
    // 冷却中
    const cd = aiBattle([{ id: 'a1', name: '甲', power: 1, cooldownTurns: 2 }], [0.1, 0.5]);
    cd.s.enemySkillCooldowns['e1'] = { a1: 2 };
    expect(beginEnemyStep(cd.s)!.skill).toBeUndefined();
    // hpBelowPct：满血不可用，半血以下可用
    const hp = aiBattle([{ id: 'a1', name: '甲', power: 1, hpBelowPct: 0.5 }], [0.1, 0.5]);
    expect(beginEnemyStep(hp.s)!.skill).toBeUndefined();
    const hp2 = aiBattle([{ id: 'a1', name: '甲', power: 1, hpBelowPct: 0.5 }], [0.1, 0.5]);
    hp2.s.enemies[0]!.hp = 400; // 0.4 ≤ 0.5
    expect(beginEnemyStep(hp2.s)!.skill?.id).toBe('a1');
    // hpAbovePct：高血可用，低血不可用
    const hp3 = aiBattle([{ id: 'a1', name: '甲', power: 1, hpAbovePct: 0.8 }], [0.1, 0.5]);
    expect(beginEnemyStep(hp3.s)!.skill?.id).toBe('a1');
    const hp4 = aiBattle([{ id: 'a1', name: '甲', power: 1, hpAbovePct: 0.8 }], [0.1, 0.5]);
    hp4.s.enemies[0]!.hp = 500;
    expect(beginEnemyStep(hp4.s)!.skill).toBeUndefined();
    // phaseMin：阶段未到不可用，进入后可用
    const ph = aiBattle([{ id: 'a1', name: '甲', power: 1, phaseMin: 1 }], [0.1, 0.5]);
    expect(beginEnemyStep(ph.s)!.skill).toBeUndefined();
    const ph2 = aiBattle([{ id: 'a1', name: '甲', power: 1, phaseMin: 1 }], [0.1, 0.5]);
    ph2.s.bossPhaseIndex['e1'] = 1;
    expect(beginEnemyStep(ph2.s)!.skill?.id).toBe('a1');
  });

  it('使用技能后登记冷却/次数', () => {
    const { s } = aiBattle([{ id: 'a1', name: '甲', power: 1, cooldownTurns: 2, usesPerBattle: 3 }], [0.1, 0.5]);
    const pending = beginEnemyStep(s)!;
    expect(pending.skill?.id).toBe('a1');
    expect(s.enemySkillUses['e1']).toEqual({ a1: 1 });
    expect(s.enemySkillCooldowns['e1']).toEqual({ a1: 3 });
  });

  it('scope=all：全体存活我方结算，一次防守判定共用', () => {
    const { s } = aiBattle([{ id: 'storm', name: '风暴', power: 1, scope: 'all' }], [0.1, 0.5], ['a', 'b', 'c']);
    const pending = beginEnemyStep(s)!;
    applyEnemyStep(s, pending, { correct: true, skipped: false });
    expect(s.judgments.total).toBe(1);
    for (const member of s.party) {
      expect(member.hp).toBe(500 - Math.ceil(500 * 0.12 * 0.4));
    }
    // 完美格挡：连对 ≥3 全体免伤
    const perfect = aiBattle([{ id: 'storm', name: '风暴', power: 1, scope: 'all' }], [0.1, 0.5], ['a', 'b']);
    perfect.s.combo = 2;
    const p2 = beginEnemyStep(perfect.s)!;
    applyEnemyStep(perfect.s, p2, { correct: true, skipped: false });
    expect(perfect.s.party.every((u) => u.hp === 500)).toBe(true);
    expect(perfect.s.events.some((e) => e.type === 'blocked')).toBe(true);
  });

  it('纯控制技（power=0）不伤血只挂状态', () => {
    const { s } = aiBattle([{ id: 'bag', name: '人种袋', power: 0, status: 'stun', turns: 1 }], [0, 0], ['a']);
    const pending = beginEnemyStep(s)!;
    applyEnemyStep(s, pending, { correct: false, skipped: true });
    expect(s.party[0]!.hp).toBe(500);
    expect(s.party[0]!.statuses.some((x) => x.kind === 'stun')).toBe(true);
  });
});

describe('Boss 阶段（docs/31 §9）', () => {
  function bossBattle(): CombatState {
    const s = createCombat({
      nan: 8,
      difficulty: '基础',
      party: [ally('wukong')],
      enemies: [foe('boss', 1000, { isBoss: true, controlResist: true })],
      rng: () => 0,
    });
    s.bossPhaseSpecs['boss'] = [
      { thresholdPct: 0.5, name: '狂暴', text: '妖王狂暴了！', atkPct: 0.5, dmgTakenPct: 0.25 },
      { thresholdPct: 0.2, name: '垂死', text: '妖王垂死挣扎！' },
    ];
    return s;
  }

  it('跨过阈值进入阶段：推 phase info（含阶段名/台词），每阈值一场一次', () => {
    const s = bossBattle();
    const boss = s.enemies[0]!;
    damageUnit(s, boss, 600, s.party[0]!); // hp 400 → 0.4 ≤ 0.5
    expect(s.bossPhaseIndex['boss']).toBe(1);
    const phase = s.events.find((e) => e.type === 'info' && e.infoKind === 'phase')!;
    expect(phase.skillName).toBe('狂暴');
    expect(phase.text).toBe('妖王狂暴了！');
    // 继续在 0.5 以下受击：不重复触发
    damageUnit(s, boss, 50, s.party[0]!);
    expect(s.events.filter((e) => e.infoKind === 'phase')).toHaveLength(1);
    expect(s.bossPhaseIndex['boss']).toBe(1);
  });

  it('一次伤害跨多个阈值：每次受击只进入下一个阶段，不跳过中间阶段', () => {
    const s = bossBattle();
    damageUnit(s, s.enemies[0]!, 850, s.party[0]!); // hp 150 → 0.15 ≤ 0.2
    expect(s.bossPhaseIndex['boss']).toBe(1);
    expect(s.events.filter((e) => e.infoKind === 'phase').map((e) => e.skillName)).toEqual(['狂暴']);
    // 再次受击才进入下一阶段（仍停留在气血阈值下）
    damageUnit(s, s.enemies[0]!, 10, s.party[0]!);
    expect(s.bossPhaseIndex['boss']).toBe(2);
    expect(s.events.filter((e) => e.infoKind === 'phase').map((e) => e.skillName)).toEqual(['狂暴', '垂死']);
  });

  it('本次伤害将致命且跨阈值：先留 1 点气血并只触发下一阶段（不推 ko、不连跳）', () => {
    const s = bossBattle();
    const boss = s.enemies[0]!;
    boss.hp = 400;
    damageUnit(s, boss, 9999, s.party[0]!);
    expect(boss.hp).toBe(1);
    expect(s.bossPhaseIndex['boss']).toBe(1);
    expect(s.events.some((e) => e.type === 'ko')).toBe(false);
    expect(s.result).toBeNull();
    // 下一次受击再进入第二阶段，仍留 1 血直到阶段耗尽
    damageUnit(s, boss, 10, s.party[0]!);
    expect(boss.hp).toBe(1);
    expect(s.bossPhaseIndex['boss']).toBe(2);
    expect(s.events.some((e) => e.type === 'ko')).toBe(false);
  });

  it('阶段数值：atkPct 加入敌方伤害；dmgTakenPct 减免打 Boss 的伤害', () => {
    const s = bossBattle();
    const boss = s.enemies[0]!;
    expect(enemyHitDamage(s, boss, s.party[0]!)).toBe(60); // 500 × 0.12
    s.bossPhaseIndex['boss'] = 1; // 已进入狂暴（atkPct 0.5 / dmgTakenPct 0.25）
    expect(enemyHitDamage(s, boss, s.party[0]!)).toBe(90); // × 1.5
    damageUnit(s, boss, 100, s.party[0]!);
    expect(boss.hp).toBe(1000 - 75); // × 0.75
  });

  it('阶段由 damageUnit 触发后参与 phaseMin 过滤', () => {
    const s = bossBattle();
    s.enemySkills['boss'] = [
      { id: 'normal', name: '普通技', power: 1 },
      { id: 'rage', name: '狂暴技', power: 1, phaseMin: 1 },
    ];
    s.phase = 'enemy';
    s.enemyQueue = [0];
    // 满血：rng 0 → 目标+技能都取首个 → 狂暴技被过滤，只能普通技
    expect(beginEnemyStep(s)!.skill?.id).toBe('normal');
    // 打进狂暴后：rng 取第二命中狂暴技（roll 0.9 × 2 = 1.8 → 越过 normal 落入 rage）
    damageUnit(s, s.enemies[0]!, 600, s.party[0]!);
    expect(s.bossPhaseIndex['boss']).toBe(1);
    s.phase = 'enemy';
    s.enemyQueue = [0];
    s.rng = () => 0.9;
    expect(beginEnemyStep(s)!.skill?.id).toBe('rage');
  });
});
