import { afterEach, describe, expect, it } from 'vitest';
import {
  addStatus,
  applyEnemyStep,
  beginEnemyStep,
  createCombat,
  damageUnit,
  emptyMods,
  enemyHitDamage,
  enterForm,
  resolvePartyAction,
  rhythmicDamage,
  type CombatState,
  type EnemySkillSpec,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { DEFAULT_CATALOGS, setRuntimeCatalogs } from '../../../src/domain/rpg/systems';
import { mitigation } from '../../../src/domain/rpg/power';
import { COMBAT_FORMS_CONFIG } from '../../../src/config/gameConfig';

function ally(id: string, options: { hp?: number; isCore?: boolean } = {}): UnitStats {
  const hp = options.hp ?? 100;
  return {
    id,
    name: id,
    portraitKey: id,
    level: 1,
    maxHp: hp,
    hp,
    mp: 0,
    maxMp: 0,
    atk: 30,
    mag: 30,
    def: 10,
    mdef: 10,
    spd: 90,
    isCore: options.isCore ?? false,
    isEnemy: false,
    statuses: [],
    mods: emptyMods(),
  };
}

function foe(id: string, hp = 1000): UnitStats {
  return {
    id,
    name: id,
    portraitKey: id,
    level: 1,
    maxHp: hp,
    hp,
    mp: 0,
    maxMp: 0,
    atk: 20,
    mag: 20,
    def: 5,
    mdef: 5,
    spd: 90,
    isCore: false,
    isEnemy: true,
    statuses: [],
    mods: emptyMods(),
  };
}

function enemyActionState(party: UnitStats[], enemySkills: EnemySkillSpec[], enemy = foe('e1')): CombatState {
  const s = createCombat({
    nan: 1,
    difficulty: '基础',
    party,
    enemies: [enemy],
    rng: () => 0,
  });
  s.enemySkills[enemy.id] = enemySkills;
  s.phase = 'enemy';
  s.enemyQueue = [0];
  return s;
}

afterEach(() => {
  setRuntimeCatalogs(DEFAULT_CATALOGS);
});

describe('V2.4.2 审核回归：状态时序与数值口径', () => {
  it('敌方技能施加的 blind/attackDown（turns:1）至少覆盖玩家下一次行动，并真实降低伤害', () => {
    for (const kind of ['attackDown', 'blind'] as const) {
      const s = enemyActionState(
        [ally('wukong')],
        [{ id: 'debuff', name: '减益', power: 0, status: kind, turns: 1, magnitude: 0.5 }],
      );
      const pending = beginEnemyStep(s)!;
      applyEnemyStep(s, pending, { correct: false, skipped: true });
      const actor = s.party[0]!;
      expect(actor.statuses.some((x) => x.kind === kind), `${kind} 在敌方回合末不应过期`).toBe(true);
      expect(actor.statuses.find((x) => x.kind === kind)!.turnsLeft).toBeGreaterThanOrEqual(1);
      const base = rhythmicDamage(s, { ...actor, statuses: [] }, s.enemies[0]!, 1, 1);
      const actual = rhythmicDamage(s, actor, s.enemies[0]!, 1, 1);
      expect(actual, `${kind} 应实际降低玩家伤害`).toBeLessThan(base);
      // 属性公式：ATK 减半后过同一减伤（30 × 0.5 × (1 − r物)，r 由目标 DEF 决定）
      const r = mitigation(s.enemies[0]!.def, s.enemies[0]!.level);
      expect(actual).toBe(Math.max(1, Math.round(actor.atk * 0.5 * (1 - r))));
    }
  });

  it('灼烧/中毒：magnitude<1 按目标最大气血比例逐跳结算（0.15 → 100 气血扣 15）', () => {
    const s = createCombat({
      nan: 1,
      difficulty: '基础',
      party: [ally('wukong', { hp: 100 })],
      enemies: [foe('e1')],
      rng: () => 0,
    });
    addStatus(s.party[0]!, { kind: 'burn', turnsLeft: 1, magnitude: 0.15 });
    addStatus(s.party[0]!, { kind: 'poison', turnsLeft: 1, magnitude: 0.12 });
    s.phase = 'enemy';
    s.enemyQueue = [];
    beginEnemyStep(s); // 队列为空 → endEnemyTurn → tickStatuses
    expect(s.party[0]!.hp).toBe(100 - 15 - 12);
    const burns = s.events.filter((e) => e.type === 'damage' && e.cause === 'burn');
    expect(burns.map((e) => e.amount)).toEqual([15]);
  });

  it('addStatus 不让后放的弱效果覆盖先放的强效果（数值取强、时长取长）', () => {
    const unit = ally('wukong');
    addStatus(unit, { kind: 'attackDown', turnsLeft: 2, magnitude: 0.5 });
    addStatus(unit, { kind: 'attackDown', turnsLeft: 4, magnitude: 0.2 });
    const status = unit.statuses.find((x) => x.kind === 'attackDown')!;
    expect(status.magnitude).toBe(0.5);
    expect(status.turnsLeft).toBe(4);
  });

  it('范围技能不被单个目标 dodge 吞掉（只回避单体首次选中）', () => {
    const s = enemyActionState(
      [ally('wukong', { hp: 100 })],
      [{ id: 'storm', name: '风暴', power: 1, scope: 'all' }],
    );
    addStatus(s.party[0]!, { kind: 'dodge', turnsLeft: 2, magnitude: 0 });
    const pending = beginEnemyStep(s)!;
    applyEnemyStep(s, pending, { correct: false, skipped: true });
    expect(s.party[0]!.hp).toBeLessThan(100);
    // dodge 不因范围技能被消耗（剩余 2 → 回合末 tick 后仍为 1）
    expect(s.party[0]!.statuses.some((x) => x.kind === 'dodge')).toBe(true);
  });

  it('群体捕获按上限最多擒获 2 名非核心我方；唐僧不被优先擒获，不会整队锁死', () => {
    const party = [ally('tang', { isCore: true }), ally('wukong'), ally('bajie'), ally('shaseng'), ally('bailongma')];
    const s = enemyActionState(party, [{ id: 'bag', name: '人种袋', power: 0, status: 'capture', scope: 'all', turns: 1 }]);
    const pending = beginEnemyStep(s)!;
    applyEnemyStep(s, pending, { correct: false, skipped: true });
    const captured = s.party.filter((u) => u.statuses.some((x) => x.kind === 'capture'));
    expect(captured).toHaveLength(2);
    expect(captured.some((u) => u.isCore)).toBe(false);
  });
});

describe('V2.4.2 审核回归：封禁 / 形态 / 识破', () => {
  it('敌方被 sealed：下一次行动只能普攻（不选带名技能）并解除封禁', () => {
    const enemy = foe('e1');
    const s = enemyActionState([ally('wukong')], [{ id: 'skill', name: '妖术', power: 1 }], enemy);
    addStatus(s.enemies[0]!, { kind: 'sealed', turnsLeft: 1, magnitude: 0 });
    const pending = beginEnemyStep(s)!;
    expect(pending.skill).toBeUndefined();
    expect(s.enemies[0]!.statuses.some((x) => x.kind === 'sealed')).toBe(false);
  });

  it('玩家被 sealed：招式技能被拒且不消耗行动/气；非武器行动可用', () => {
    setRuntimeCatalogs(DEFAULT_CATALOGS);
    const s = createCombat({
      nan: 1,
      difficulty: '基础',
      party: [ally('sun-wukong')],
      enemies: [foe('e1')],
      rng: () => 0.5,
    });
    s.qi = 100;
    addStatus(s.party[0]!, { kind: 'sealed', turnsLeft: 1, magnitude: 0 });
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: 'e1', entryId: 'jingubang-fa' }, true);
    expect(s.qi).toBe(100);
    expect(s.actedPartyIds.has('sun-wukong')).toBe(false);
    expect(s.enemies[0]!.hp).toBe(1000);
    // 非武器（防御）可行动并解除封禁
    resolvePartyAction(s, { kind: 'defend', actorId: 'sun-wukong', targetId: null }, true);
    expect(s.phase).toBe('enemy'); // 单人队行动后进入敌方阶段
    expect(s.party[0]!.statuses.some((x) => x.kind === 'sealed')).toBe(false);
  });

  it('形态中禁用常身主动神通（法天象地/三头六臂），不消耗气、不挂状态', () => {
    setRuntimeCatalogs(DEFAULT_CATALOGS);
    const s = createCombat({
      nan: 1,
      difficulty: '基础',
      party: [ally('sun-wukong')],
      enemies: [foe('e1')],
      rng: () => 0.5,
    });
    s.qi = 100;
    s.formDefs = Object.fromEntries(COMBAT_FORMS_CONFIG.forms.map((form) => [form.id, form]));
    enterForm(s, s.party[0]!, 'wukong-sparrow');
    resolvePartyAction(s, { kind: 'divine', actorId: 'sun-wukong', targetId: 'e1', entryId: 'fatian-xiangdi' }, true);
    expect(s.qi).toBe(100);
    expect(s.party[0]!.statuses.some((x) => x.kind === 'attackUp')).toBe(false);
    expect(s.events.some((e) => e.text?.includes('形态中无法施展'))).toBe(true);
  });

  it('火眼金睛：伪装/斗法阶段自动识破（消耗次数），该阶段攻防加成失效', () => {
    const boss = foe('boss');
    const s = createCombat({
      nan: 1,
      difficulty: '基础',
      party: [ally('wukong')],
      enemies: [boss],
      rng: () => 0,
    });
    s.seeThrough = { usesLeft: 2, maxPerBattle: 2 };
    s.bossPhaseSpecs['boss'] = [
      { thresholdPct: 0.5, name: '真假混战', text: '真假难辨', atkPct: 0.5, dmgTakenPct: 0.25, disguise: true },
    ];
    damageUnit(s, boss, 600, s.party[0]!); // 1000 → 400，跨 0.5 阈值
    expect(s.bossPhaseIndex['boss']).toBe(1);
    expect(s.seeThrough.usesLeft).toBe(1);
    expect(s.bossPhaseRevealed?.['boss']).toEqual([0]);
    expect(s.events.some((e) => e.text?.includes('识破'))).toBe(true);
    // 阶段 atkPct 失效（属性公式）：20 × (1 − 10/140) = round(18.57) = 19（未识破时 ×1.5 = 28）
    expect(enemyHitDamage(s, boss, s.party[0]!)).toBe(19);
    // 阶段 dmgTakenPct 失效：100 伤害实扣 100（未识破时为 75）
    const before = boss.hp;
    damageUnit(s, boss, 100, s.party[0]!);
    expect(boss.hp).toBe(before - 100);
  });
});
