import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEnemyStep,
  beginEnemyStep,
  createCombat,
  emptyMods,
  resolvePartyAction,
  type CombatState,
  type EnemySkillSpec,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { DEFAULT_CATALOGS, setRuntimeCatalogs, type SystemCatalogs } from '../../../src/domain/rpg/systems';
import type { SkillRpgDef } from '../../../src/config/gameConfig';

function ally(id: string, hp = 100): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 30, def: 10, hit: 90, isCore: false, isEnemy: false, statuses: [], mods: emptyMods() };
}

function foe(id: string, hp = 1000): UnitStats {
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
    target: 'single-enemy',
    source: { chapter: '第一回', quote: 'q', audit: 'approved' },
    ...over,
  };
}

function catalogs(skills: SkillRpgDef[]): SystemCatalogs {
  return { skills, equipment: [], treasures: [], divineArts: [] };
}

function battle(skills: SkillRpgDef[], enemyHp = 1000): CombatState {
  setRuntimeCatalogs(catalogs(skills));
  const s = createCombat({
    nan: 8,
    difficulty: '基础',
    party: [ally('tang'), ally('wukong')],
    enemies: [foe('e1', enemyHp)],
    rng: () => 0.5,
  });
  s.qi = 50;
  return s;
}

/** 走完当前敌方阶段（防守一律跳过）。 */
function runEnemyPhase(s: CombatState): void {
  let guard = 0;
  while (s.phase === 'enemy' && !s.result && guard++ < 20) {
    const pending = beginEnemyStep(s);
    if (!pending) break;
    applyEnemyStep(s, pending, { correct: false, skipped: true });
  }
}

/** 队友（tang）行动一次让位（答错防御以重置连对，保证回气固定 +20）。 */
function tangActs(s: CombatState): void {
  resolvePartyAction(s, { kind: 'defend', actorId: 'tang', targetId: null }, false);
}

afterEach(() => {
  setRuntimeCatalogs(DEFAULT_CATALOGS);
});

describe('技能冷却/次数时序（docs/31 §7）', () => {
  it('成功使用置 cooldownTurns+1，当回合结束 tick 后恰为 cooldownTurns；第 N+2 个自己回合可用', () => {
    const s = battle([skill({ cooldownTurns: 2 })]);
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    // 登记 3，行动结束 tick → 2
    expect(s.skillCooldowns['wukong']).toEqual({ 'test-skill': 2 });
    tangActs(s);
    runEnemyPhase(s);
    // 第 1 个后续自己回合：冷却中（不耗行动/不回气/不造成伤害，冷却不因无效行动而 tick）
    const hp1 = s.enemies[0]!.hp;
    const qi1 = s.qi;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    expect(s.events.some((e) => e.text?.includes('冷却中'))).toBe(true);
    expect(s.enemies[0]!.hp).toBe(hp1);
    expect(s.qi).toBe(qi1); // 行动被拒绝：不记判定、不回气
    expect(s.skillCooldowns['wukong']).toEqual({ 'test-skill': 2 });
    // 改用普攻结束本回合：冷却真正 tick 2 → 1
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(s.skillCooldowns['wukong']).toEqual({ 'test-skill': 1 });
    tangActs(s);
    runEnemyPhase(s);
    // 第 2 个后续自己回合：仍冷却中；再次用普攻结束本回合，冷却 1 → 0
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    expect(s.events.some((e) => e.text?.includes('冷却中'))).toBe(true);
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(s.skillCooldowns['wukong']).toEqual({});
    tangActs(s);
    runEnemyPhase(s);
    // 第 3 个后续自己回合（使用当回合起第 N+2=4 个回合跨度）：可用
    const hp2 = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    expect(s.enemies[0]!.hp).toBeLessThan(hp2);
    expect(s.skillCooldowns['wukong']).toEqual({ 'test-skill': 2 });
  });

  it('次数：成功 +1，耗尽后提示次数已尽且不消耗资源', () => {
    const s = battle([skill({ usesPerBattle: 2 })]);
    for (let i = 0; i < 2; i += 1) {
      resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
      tangActs(s);
      runEnemyPhase(s);
    }
    expect(s.skillUses['wukong']).toEqual({ 'test-skill': 2 });
    const hp = s.enemies[0]!.hp;
    const qi = s.qi;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    expect(s.events.some((e) => e.text?.includes('次数已尽'))).toBe(true);
    expect(s.enemies[0]!.hp).toBe(hp);
    expect(s.qi).toBe(qi); // 被拒绝：不记判定/不回气/不耗行动
    expect(s.skillUses['wukong']).toEqual({ 'test-skill': 2 });
  });

  it('答错只折耗气：不扣次数、不进冷却', () => {
    const s = battle([skill({ cooldownTurns: 3, usesPerBattle: 1, cost: 40 })]);
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, false);
    expect(s.qi).toBe(50 - Math.ceil(40 * 0.2));
    expect(s.skillCooldowns['wukong'] ?? {}).toEqual({});
    expect(s.skillUses['wukong'] ?? {}).toEqual({});
    tangActs(s);
    runEnemyPhase(s);
    // 下一回合仍可使用
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    expect(s.skillUses['wukong']).toEqual({ 'test-skill': 1 });
  });

  it('检查顺序：次数 → 冷却 → 气', () => {
    const s = battle([skill({ cooldownTurns: 5, usesPerBattle: 1, cost: 90 })]);
    s.qi = 100;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    tangActs(s);
    runEnemyPhase(s);
    // 次数尽 + 冷却中 + 气不足同时成立 → 先报次数已尽
    s.qi = 0;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    const infos = s.events.filter((e) => e.type === 'info').map((e) => e.text);
    expect(infos.some((t) => t?.includes('次数已尽'))).toBe(true);
    expect(infos.some((t) => t?.includes('冷却中'))).toBe(false);

    // 冷却中 + 气不足（次数未设限）→ 先报冷却中
    const s2 = battle([skill({ cooldownTurns: 5, cost: 90 })]);
    s2.qi = 100;
    resolvePartyAction(s2, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    tangActs(s2);
    runEnemyPhase(s2);
    s2.qi = 0;
    resolvePartyAction(s2, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    const infos2 = s2.events.filter((e) => e.type === 'info').map((e) => e.text);
    expect(infos2.some((t) => t?.includes('冷却中'))).toBe(true);
    expect(infos2.some((t) => t?.includes('气不足'))).toBe(false);
  });

  it('换人/敌方回合不误扣：只有自己行动结束才 tick 自己的冷却', () => {
    const s = battle([skill({ cooldownTurns: 3 })]);
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'test-skill' }, true);
    expect(s.skillCooldowns['wukong']).toEqual({ 'test-skill': 3 });
    // 唐僧行动：悟空冷却不扣
    tangActs(s);
    expect(s.skillCooldowns['wukong']).toEqual({ 'test-skill': 3 });
    // 敌方回合：悟空冷却不扣
    runEnemyPhase(s);
    expect(s.skillCooldowns['wukong']).toEqual({ 'test-skill': 3 });
    // 悟空自己行动（普攻）结束：−1
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(s.skillCooldowns['wukong']).toEqual({ 'test-skill': 2 });
  });

  it('敌方技能：成功使用登记 cooldownTurns+1，行动结算结束 tick；冷却中不可再用', () => {
    const skills: EnemySkillSpec[] = [
      { id: 'roar', name: '咆哮', power: 1, cooldownTurns: 2 },
      { id: 'claw', name: '利爪', power: 1 },
    ];
    const s = createCombat({
      nan: 8,
      difficulty: '基础',
      party: [ally('tang', 500)],
      enemies: [foe('e1', 1000)],
      rng: () => 0, // 目标与技能抽取都取首个
    });
    s.enemySkills['e1'] = skills;
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p1 = beginEnemyStep(s)!;
    expect(p1.skill?.id).toBe('roar');
    expect(s.enemySkillCooldowns['e1']).toEqual({ roar: 3 });
    applyEnemyStep(s, p1, { correct: false, skipped: true });
    // 行动结算结束 tick → 2
    expect(s.enemySkillCooldowns['e1']).toEqual({ roar: 2 });

    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p2 = beginEnemyStep(s)!;
    // 咆哮冷却中 → 选利爪
    expect(p2.skill?.id).toBe('claw');
    applyEnemyStep(s, p2, { correct: false, skipped: true });
    expect(s.enemySkillCooldowns['e1']).toEqual({ roar: 1 });

    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p3 = beginEnemyStep(s)!;
    expect(p3.skill?.id).toBe('claw');
    applyEnemyStep(s, p3, { correct: false, skipped: true });
    expect(s.enemySkillCooldowns['e1']).toEqual({});

    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p4 = beginEnemyStep(s)!;
    expect(p4.skill?.id).toBe('roar'); // 冷却结束恢复可用
  });

  it('敌方被定身跳过行动时同样 tick 技能冷却', () => {
    const s = createCombat({
      nan: 8,
      difficulty: '基础',
      party: [ally('tang', 500)],
      enemies: [foe('e1', 1000)],
      rng: () => 0,
    });
    s.enemySkillCooldowns['e1'] = { roar: 1 };
    s.enemies[0]!.statuses.push({ kind: 'stun', turnsLeft: 1, magnitude: 0 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const pending = beginEnemyStep(s);
    expect(pending).toBeNull(); // 定身跳过后队列空，回合结束
    expect(s.enemySkillCooldowns['e1']).toEqual({});
  });
});
