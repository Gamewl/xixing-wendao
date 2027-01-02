import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEnemyStep,
  beginEnemyStep,
  createCombat,
  damageUnit,
  emptyMods,
  resolvePartyAction,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { DEFAULT_CATALOGS, setRuntimeCatalogs } from '../../../src/domain/rpg/systems';
import type { SkillRpgDef } from '../../../src/config/gameConfig';

function ally(id: string, hp = 500): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 30, def: 10, hit: 90, isCore: false, isEnemy: false, statuses: [], mods: emptyMods() };
}

function foe(id: string, hp = 3000): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, atk: 10, def: 0, hit: 90, isCore: false, isEnemy: true, statuses: [], mods: emptyMods() };
}

const CLONE_SKILL: SkillRpgDef = {
  id: 'test-clones',
  name: '身外身法·毫毛化身',
  holder: 'sun-wukong',
  cost: 0,
  description: '测试分身',
  category: '分身',
  target: 'none',
  effect: { kind: 'damage', power: 0.8 },
  clones: { count: 2, maxCount: 3, power: 0.35, durationOwnTurns: 3 },
  source: { chapter: '第二回', quote: 'q', audit: 'approved' },
};

function battle(partySize: 1 | 2 = 1, enemyHp = 3000): CombatState {
  setRuntimeCatalogs({ skills: [CLONE_SKILL], equipment: [], treasures: [], divineArts: [] });
  return createCombat({
    nan: 8,
    difficulty: '基础',
    party: partySize === 1 ? [ally('sun-wukong')] : [ally('sun-wukong'), ally('tang')],
    enemies: [foe('e1', enemyHp)],
    rng: () => 0,
  });
}

function cloneHits(s: CombatState) {
  return s.events.filter((e) => e.type === 'hit' && e.skillName === '毫毛化身');
}

/** 让悟空可以再次行动（跳过敌方结算）。 */
function nextRound(s: CombatState): void {
  s.phase = 'party';
  s.actedPartyIds.clear();
}

afterEach(() => {
  setRuntimeCatalogs(DEFAULT_CATALOGS);
});

describe('毫毛分身（docs/31 §6）', () => {
  it('施放成功立即 +2 分身（remaining = durationOwnTurns，施放当回合 tick 后），当回合不触发追加攻击', () => {
    const s = battle();
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'test-clones' }, true);
    expect(s.clones['sun-wukong']).toEqual({ count: 2, remaining: 3, power: 0.35 }); // 4 − 1
    expect(s.events.some((e) => e.type === 'info' && e.infoKind === 'clone')).toBe(true);
    expect(cloneHits(s)).toHaveLength(0);
    // 施放本身的 damage 效果仍结算（0.8 倍率，兜底首存活敌）
    expect(s.enemies[0]!.hp).toBe(3000 - Math.ceil(3000 / 3 * 0.8));
  });

  it('答对普攻后每个分身对同目标追加一击（hit 事件带毫毛化身元数据，无递归）', () => {
    const s = battle();
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'test-clones' }, true);
    nextRound(s);
    const hp = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, true);
    // 主击连对 2：ceil(3000/3 × 1.25) = 1250；2 分身各 ceil(3000/3 × 0.35) = 350
    expect(s.enemies[0]!.hp).toBe(hp - 1250 - 350 * 2);
    expect(cloneHits(s)).toHaveLength(2);
    for (const hit of cloneHits(s)) {
      expect(hit.cause).toBe('skill');
      expect(hit.actorId).toBe('sun-wukong');
      expect(hit.targetId).toBe('e1');
    }
    // 追加本身不再触发追加：总 hit 事件 = 1 主击 + 2 追加
    expect(s.events.filter((e) => e.type === 'hit')).toHaveLength(3);
  });

  it('重复施放刷新持续并补到上限 3，不超额；3 分身普攻追加 3 击', () => {
    const s = battle();
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'test-clones' }, true);
    nextRound(s);
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'test-clones' }, true);
    expect(s.clones['sun-wukong']).toEqual({ count: 3, remaining: 3, power: 0.35 });
    // 3 分身追加：独立战斗验证（主击 1000 + 3 × 350 < 3000）
    const s2 = battle();
    s2.clones['sun-wukong'] = { count: 3, remaining: 3, power: 0.35 };
    resolvePartyAction(s2, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, true);
    expect(s2.enemies[0]!.hp).toBe(3000 - 1000 - 350 * 3);
    expect(cloneHits(s2)).toHaveLength(3);
  });

  it('答错/目标已死不触发追加；含 damage 的主动技答对会触发', () => {
    // 答错
    const s1 = battle();
    s1.clones['sun-wukong'] = { count: 2, remaining: 3, power: 0.35 };
    resolvePartyAction(s1, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, false);
    expect(cloneHits(s1)).toHaveLength(0);
    // 目标已死
    const s2 = battle(1, 100);
    s2.enemies[0]!.hp = 10;
    s2.clones['sun-wukong'] = { count: 2, remaining: 3, power: 0.35 };
    resolvePartyAction(s2, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, true);
    expect(s2.enemies[0]!.hp).toBe(0);
    expect(cloneHits(s2)).toHaveLength(0);
    // 含 damage 的主动技：3 分身各追加一击
    const s3 = battle();
    s3.clones['sun-wukong'] = { count: 3, remaining: 3, power: 0.35 };
    resolvePartyAction(s3, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'test-clones' }, true);
    // 本次施放刷新分身（count 补到 3）且作为召唤回合不追加
    expect(cloneHits(s3)).toHaveLength(0);
  });

  it('主动技追加：答对的伤害技能结算完毕后触发一轮', () => {
    const s = battle();
    setRuntimeCatalogs({
      skills: [{
        id: 'test-dmg',
        name: '测试伤害技',
        holder: 'sun-wukong',
        cost: 0,
        description: 't',
        target: 'single-enemy',
        effect: { kind: 'damage', power: 1 },
        source: { chapter: 'c', quote: 'q', audit: 'approved' },
      }],
      equipment: [],
      treasures: [],
      divineArts: [],
    });
    s.clones['sun-wukong'] = { count: 2, remaining: 3, power: 0.35 };
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: 'e1', entryId: 'test-dmg' }, true);
    expect(cloneHits(s)).toHaveLength(2);
  });

  it('击散：敌方范围技能命中后持有分身者 −1（每次敌方行动最多 −1）', () => {
    const s = battle(2);
    s.clones['sun-wukong'] = { count: 2, remaining: 5, power: 0.35 };
    s.enemySkills['e1'] = [{ id: 'storm', name: '飞沙走石', power: 1, scope: 'all' }];
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const pending = beginEnemyStep(s)!;
    expect(pending.skill?.scope).toBe('all');
    applyEnemyStep(s, pending, { correct: false, skipped: true });
    // 两人均受击（500 × 0.12 = 60），悟空分身 −1
    expect(s.party[0]!.hp).toBe(500 - 60);
    expect(s.party[1]!.hp).toBe(500 - 60);
    expect(s.clones['sun-wukong']!.count).toBe(1);
    expect(s.events.some((e) => e.infoKind === 'clone' && e.text?.includes('击散'))).toBe(true);
    expect(s.judgments.total).toBe(0); // 跳过判定不出题
  });

  it('范围技能一次防守判定共用：答对全体减伤 60%', () => {
    const s = battle(2);
    s.enemySkills['e1'] = [{ id: 'storm', name: '飞沙走石', power: 1, scope: 'all' }];
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const pending = beginEnemyStep(s)!;
    applyEnemyStep(s, pending, { correct: true, skipped: false });
    expect(s.judgments.total).toBe(1);
    expect(s.party[0]!.hp).toBe(500 - Math.ceil(60 * 0.4));
    expect(s.party[1]!.hp).toBe(500 - Math.ceil(60 * 0.4));
  });

  it('持续到期清空分身（info 提示）', () => {
    const s = battle();
    s.clones['sun-wukong'] = { count: 2, remaining: 1, power: 0.35 };
    resolvePartyAction(s, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, true);
    expect(s.clones['sun-wukong']).toBeUndefined();
    expect(s.events.some((e) => e.infoKind === 'clone' && e.text?.includes('消散'))).toBe(true);
  });

  it('悟空倒下清空分身', () => {
    const s = battle(2);
    s.clones['sun-wukong'] = { count: 2, remaining: 5, power: 0.35 };
    damageUnit(s, s.party[0]!, 9999, s.enemies[0]!);
    expect(s.clones['sun-wukong']).toBeUndefined();
    expect(s.events.some((e) => e.infoKind === 'clone' && e.text?.includes('消散'))).toBe(true);
  });

  it('战斗结束自然清理分身', () => {
    const s = battle(1, 100);
    s.enemies[0]!.hp = 20;
    s.clones['sun-wukong'] = { count: 2, remaining: 5, power: 0.35 };
    resolvePartyAction(s, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, true);
    expect(s.result).toBe('victory');
    expect(s.clones).toEqual({});
  });
});
