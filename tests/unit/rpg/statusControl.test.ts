import { afterEach, describe, expect, it } from 'vitest';
import {
  addStatus,
  applyControlStatus,
  applyEnemyStep,
  beginEnemyStep,
  createCombat,
  damageUnit,
  emptyMods,
  enemyHitDamage,
  resolvePartyAction,
  rhythmicDamage,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { DEFAULT_CATALOGS, setRuntimeCatalogs } from '../../../src/domain/rpg/systems';
import type { SkillRpgDef } from '../../../src/config/gameConfig';

function ally(id: string, hp = 500): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 30, def: 10, hit: 90, isCore: false, isEnemy: false, statuses: [], mods: emptyMods() };
}

function foe(id: string, hp = 600, over: Partial<UnitStats> = {}): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 10, def: 0, hit: 90, isCore: false, isEnemy: true, statuses: [], mods: emptyMods(), ...over };
}

function battle(party: UnitStats[], enemies: UnitStats[]): CombatState {
  return createCombat({ nan: 8, difficulty: '基础', party, enemies, rng: () => 0 });
}

function purifySkill(scope: string): SkillRpgDef {
  return {
    id: 'test-purify',
    name: '测试净化',
    holder: 'wukong',
    cost: 0,
    description: 't',
    target: scope === 'target' ? 'single-enemy' : 'none',
    effect: { kind: 'purify', scope: scope as never },
    source: { chapter: 'c', quote: 'q', audit: 'approved' },
  };
}

afterEach(() => {
  setRuntimeCatalogs(DEFAULT_CATALOGS);
});

describe('新状态原语：blind / poison / capture（docs/31 §8）', () => {
  it('blind：我方造成伤害 ×(1−magnitude)（rhythmicDamage 接入）', () => {
    const s = battle([ally('wukong')], [foe('e1', 600)]);
    const wukong = s.party[0]!;
    expect(rhythmicDamage(s, wukong, s.enemies[0]!, 1, 1)).toBe(200);
    addStatus(wukong, { kind: 'blind', turnsLeft: 2, magnitude: 0.5 });
    expect(rhythmicDamage(s, wukong, s.enemies[0]!, 1, 1)).toBe(100);
  });

  it('blind：敌方造成伤害同样减免（enemyHitDamage 接入）', () => {
    const s = battle([ally('tang', 100)], [foe('e1')]);
    const enemy = s.enemies[0]!;
    expect(enemyHitDamage(s, enemy, s.party[0]!)).toBe(12);
    addStatus(enemy, { kind: 'blind', turnsLeft: 2, magnitude: 0.5 });
    expect(enemyHitDamage(s, enemy, s.party[0]!)).toBe(6);
  });

  it('poison：与 burn 并列独立结算（cause=poison、文案「中毒」）', () => {
    const s = battle([ally('tang')], [foe('e1', 600)]);
    addStatus(s.enemies[0]!, { kind: 'poison', turnsLeft: 2, magnitude: 5 });
    addStatus(s.enemies[0]!, { kind: 'burn', turnsLeft: 2, magnitude: 3 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const pending = beginEnemyStep(s)!;
    applyEnemyStep(s, pending, { correct: false, skipped: true });
    // 敌方回合结束 tick：毒 5 + 灼烧 3 各自独立结算
    const dots = s.events.filter((e) => e.type === 'damage' && (e.cause === 'poison' || e.cause === 'burn'));
    expect(dots.map((e) => `${e.cause}:${e.amount}`)).toEqual(['poison:5', 'burn:3']);
    expect(s.events.find((e) => e.cause === 'poison')!.text).toContain('中毒');
    expect(s.enemies[0]!.hp).toBe(600 - 8); // 毒 5 + 灼烧 3
    expect(s.party[0]!.hp).toBe(500 - 60); // 敌方普攻
    expect(s.enemies[0]!.statuses.find((x) => x.kind === 'poison')!.turnsLeft).toBe(1);
  });

  it('tickStatuses 不扣 capture/stun/sealed 层数', () => {
    const s = battle([ally('tang')], [foe('e1')]);
    addStatus(s.party[0]!, { kind: 'capture', turnsLeft: 5, magnitude: 0, sourceId: 'e1' });
    addStatus(s.enemies[0]!, { kind: 'stun', turnsLeft: 4, magnitude: 0 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    // 敌方被定身跳过；回合结束 tick 不得扣 capture/stun
    beginEnemyStep(s);
    expect(s.party[0]!.statuses.find((x) => x.kind === 'capture')!.turnsLeft).toBe(5);
    // 敌方的 stun 在轮到其行动时消耗（beginEnemyStep 已消耗 1 层）
    expect(s.enemies[0]!.statuses.find((x) => x.kind === 'stun')!.turnsLeft).toBe(3);
  });

  it('capture：敌方轮到行动时消耗 1 层并跳过，层尽恢复行动', () => {
    const s = battle([ally('tang')], [foe('e1')]);
    addStatus(s.enemies[0]!, { kind: 'capture', turnsLeft: 2, magnitude: 0, sourceId: 'tang' });
    const step = (): void => {
      s.phase = 'enemy';
      s.enemyQueue = [0];
    };
    step();
    expect(beginEnemyStep(s)).toBeNull();
    expect(s.events.some((e) => e.text?.includes('被擒住'))).toBe(true);
    expect(s.enemies[0]!.statuses.find((x) => x.kind === 'capture')!.turnsLeft).toBe(1);
    step();
    expect(beginEnemyStep(s)).toBeNull();
    expect(s.enemies[0]!.statuses.some((x) => x.kind === 'capture')).toBe(false);
    step();
    expect(beginEnemyStep(s)).not.toBeNull();
  });

  it('capture：我方轮到行动时消耗 1 层并跳过让位', () => {
    const s = battle([ally('wukong'), ally('tang')], [foe('e1')]);
    addStatus(s.party[0]!, { kind: 'capture', turnsLeft: 1, magnitude: 0, sourceId: 'e1' });
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(s.events.some((e) => e.text?.includes('被擒获，无法行动'))).toBe(true);
    expect(s.party[0]!.statuses.some((x) => x.kind === 'capture')).toBe(false);
    expect(s.actedPartyIds.has('wukong')).toBe(true);
    expect(s.enemies[0]!.hp).toBe(600); // 未出手
  });

  it('捕获者被击败时释放其 sourceId 指向的所有 capture（推 info）', () => {
    const s = battle([ally('wukong'), ally('tang')], [foe('e1'), foe('e2')]);
    addStatus(s.party[0]!, { kind: 'capture', turnsLeft: 5, magnitude: 0, sourceId: 'e1' });
    addStatus(s.party[1]!, { kind: 'capture', turnsLeft: 5, magnitude: 0, sourceId: 'e2' });
    damageUnit(s, s.enemies[0]!, 9999, s.party[0]!);
    // e1 倒下：只释放它捕获的悟空
    expect(s.party[0]!.statuses.some((x) => x.kind === 'capture')).toBe(false);
    expect(s.party[1]!.statuses.some((x) => x.kind === 'capture')).toBe(true);
    const release = s.events.find((e) => e.type === 'info' && e.infoKind === 'capture')!;
    expect(release.targetId).toBe('wukong');
    expect(release.text).toContain('挣脱');
  });
});

describe('purify 阵营分路（docs/31 §8）', () => {
  it('对友方：驱散减益/控制（burn/poison/blind/attackDown/stun/sealed/capture），保留增益', () => {
    setRuntimeCatalogs({ skills: [purifySkill('party')], equipment: [], treasures: [], divineArts: [] });
    const s = battle([ally('wukong'), ally('tang')], [foe('e1')]);
    // 状态挂在 tang 身上（wukong 自己带控制会跳过行动）
    const tang = s.party[1]!;
    for (const kind of ['burn', 'poison', 'blind', 'attackDown', 'stun', 'sealed', 'capture', 'attackUp', 'shield'] as const) {
      addStatus(tang, { kind, turnsLeft: 2, magnitude: 0.3 });
    }
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: null, entryId: 'test-purify' }, true);
    const kinds = tang.statuses.map((x) => x.kind);
    expect(kinds).toEqual(['attackUp', 'shield']);
    expect(s.events.some((e) => e.text?.includes('被净化'))).toBe(true);
  });

  it('对敌方：驱散增益白名单，保留减益', () => {
    setRuntimeCatalogs({ skills: [purifySkill('target')], equipment: [], treasures: [], divineArts: [] });
    const s = battle([ally('wukong')], [foe('e1')]);
    const enemy = s.enemies[0]!;
    for (const kind of ['attackUp', 'defenseUp', 'shield', 'dodge', 'counter', 'guard', 'burn', 'poison'] as const) {
      addStatus(enemy, { kind, turnsLeft: 2, magnitude: 0.3 });
    }
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-purify' }, true);
    expect(enemy.statuses.map((x) => x.kind)).toEqual(['burn', 'poison']);
    expect(s.events.some((e) => e.text?.includes('增益被变化化解'))).toBe(true);
  });
});

describe('度亡真言特攻 vsTrait（任务 11）', () => {
  it('命中 traits 含指定值的敌人才结算伤害并 ×= powerMultiplier；非亡灵目标只保留次级净化、不受伤', () => {
    const duwang = {
      id: 'duwang-test',
      name: '度亡真言',
      holder: 'wukong',
      cost: 0,
      description: 't',
      target: 'single-enemy',
      effect: { kind: 'damage', power: 1.2, vsTrait: { trait: 'undead', powerMultiplier: 2 } },
      source: { chapter: 'c', quote: 'q', audit: 'approved' },
    } as unknown as SkillRpgDef;
    setRuntimeCatalogs({ skills: [duwang], equipment: [], treasures: [], divineArts: [] });
    const s = battle([ally('wukong')], [foe('undead-1', 600, { traits: ['undead'] }), foe('e2', 600)]);
    // 亡灵目标：600/3 × 1.2 × 2 = 480
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'undead-1', entryId: 'duwang-test' }, true);
    expect(s.enemies[0]!.hp).toBe(600 - 480);
    // 非亡灵目标：不结算伤害（只执行后续净化类效果）
    const s2 = battle([ally('wukong')], [foe('undead-1', 600, { traits: ['undead'] }), foe('e2', 600)]);
    resolvePartyAction(s2, { kind: 'skill', actorId: 'wukong', targetId: 'e2', entryId: 'duwang-test' }, true);
    expect(s2.enemies[1]!.hp).toBe(600);
    expect(s2.events.some((e) => e.type === 'damage' && e.targetId === 'e2')).toBe(false);
  });
});

describe('控制抗性（docs/31 §9）', () => {
  it('controlResist 目标被施加 stun/sealed/capture/blind 时截断为 1 回合', () => {
    const s = battle([ally('wukong')], [foe('boss', 1000, { isBoss: true, controlResist: true })]);
    const boss = s.enemies[0]!;
    applyControlStatus(s, boss, { kind: 'stun', turnsLeft: 3, magnitude: 0 });
    expect(boss.statuses.find((x) => x.kind === 'stun')!.turnsLeft).toBe(1);
    // 非抗性目标不截断
    const plain = battle([ally('wukong')], [foe('e1')]);
    applyControlStatus(plain, plain.enemies[0]!, { kind: 'stun', turnsLeft: 3, magnitude: 0 });
    expect(plain.enemies[0]!.statuses.find((x) => x.kind === 'stun')!.turnsLeft).toBe(3);
  });

  it('同种控制一场最多生效 2 次，超出推「抗性」info 不施加；不同种类分别计数', () => {
    const s = battle([ally('wukong')], [foe('boss', 1000, { isBoss: true, controlResist: true })]);
    const boss = s.enemies[0]!;
    applyControlStatus(s, boss, { kind: 'stun', turnsLeft: 1, magnitude: 0 });
    boss.statuses = boss.statuses.filter((x) => x.kind !== 'stun');
    applyControlStatus(s, boss, { kind: 'stun', turnsLeft: 1, magnitude: 0 });
    boss.statuses = boss.statuses.filter((x) => x.kind !== 'stun');
    // 第 3 次：抵抗
    applyControlStatus(s, boss, { kind: 'stun', turnsLeft: 1, magnitude: 0 });
    expect(boss.statuses.some((x) => x.kind === 'stun')).toBe(false);
    const resist = s.events.find((e) => e.type === 'info' && e.infoKind === 'resist')!;
    expect(resist.text).toContain('抗性');
    expect(s.controlResistUsed['boss']).toEqual({ stun: 2 });
    // blind 独立计数仍可施加
    applyControlStatus(s, boss, { kind: 'blind', turnsLeft: 2, magnitude: 0.5 });
    expect(boss.statuses.find((x) => x.kind === 'blind')!.turnsLeft).toBe(1);
  });

  it('技能控制效果经抗性截断（定身法打 Boss 只定 1 回合）', () => {
    setRuntimeCatalogs({
      skills: [{
        id: 'test-stun',
        name: '定身法',
        holder: 'wukong',
        cost: 0,
        description: 't',
        target: 'single-enemy',
        effect: { kind: 'control', status: 'stun', turns: 2 },
        source: { chapter: 'c', quote: 'q', audit: 'approved' },
      }],
      equipment: [],
      treasures: [],
      divineArts: [],
    });
    const s = battle([ally('wukong')], [foe('boss', 1000, { isBoss: true, controlResist: true })]);
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'boss', entryId: 'test-stun' }, true);
    expect(s.enemies[0]!.statuses.find((x) => x.kind === 'stun')!.turnsLeft).toBe(1);
  });
});
