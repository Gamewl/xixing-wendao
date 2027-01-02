import { describe, expect, it } from 'vitest';
import {
  createCombat,
  emptyMods,
  enemyHitDamage,
  resolvePartyAction,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { executeSystemAction } from '../../../src/domain/rpg/systems';

/**
 * V2.4 照妖镜真实效果回归：旧 `reveal` 在引擎未接线，修订为已实现的
 * `debuff attackDown all-enemies 0.35 × 2`。本文件用真实目录验证主动效果确实生效、
 * 答错只耗次数不生效，并与引擎的 enemyHitDamage 联动（不是「只弹提示」的假效果）。
 */

function partyUnit(): UnitStats {
  return {
    id: 'tang-sanzang',
    name: '唐僧',
    portraitKey: '唐僧',
    level: 1,
    maxHp: 200,
    hp: 200,
    mp: 0,
    maxMp: 0,
    atk: 20,
    mag: 0,
    def: 10,
    mdef: 0,
    spd: 0,
    isCore: true,
    isEnemy: false,
    statuses: [],
    mods: emptyMods(),
  };
}

function enemyUnit(id = 'e1'): UnitStats {
  return {
    id,
    name: '青牛精',
    portraitKey: '青牛精',
    level: 1,
    maxHp: 500,
    hp: 500,
    mp: 0,
    maxMp: 0,
    atk: 80,
    mag: 0,
    def: 20,
    mdef: 0,
    spd: 0,
    isCore: false,
    isEnemy: true,
    statuses: [],
    mods: emptyMods(),
  };
}

function stateWithTreasure(loadout: string[] = ['zhaoyao-jing']) {
  const state = createCombat({
    nan: 39,
    difficulty: '基础',
    party: [partyUnit()],
    enemies: [enemyUnit('e1'), enemyUnit('e2')],
  });
  state.treasureLoadout = [...loadout];
  return state;
}

describe('V2.4 旧版照妖镜：attackDown 真实生效', () => {
  it('答对：敌方全体攻击下降 35% × 2 回合，次数 +1，且敌方伤害计算真实下降', () => {
    const state = stateWithTreasure();
    const before = enemyHitDamage(state, state.enemies[0]!, state.party[0]!, 1);

    const handled = executeSystemAction(
      state,
      { kind: 'artifact', actorId: 'tang-sanzang', targetId: 'e1', entryId: 'zhaoyao-jing' },
      true,
    );
    expect(handled).toBe(true);
    expect(state.artifactUses['zhaoyao-jing']).toBe(1);
    for (const enemy of state.enemies) {
      const status = enemy.statuses.find((s) => s.kind === 'attackDown');
      expect(status, `${enemy.id} 应被照出本相（attackDown）`).toBeTruthy();
      expect(status!.magnitude).toBeCloseTo(0.35, 6);
      expect(status!.turnsLeft).toBe(2);
    }
    const after = enemyHitDamage(state, state.enemies[0]!, state.party[0]!, 1);
    expect(after).toBeLessThan(before);
    // 敌 ATK 80×0.65=52 → round(52 × (1 − 10/(10+130))) = round(48.0) = 48（新属性公式四舍五入）
    expect(after).toBe(48);
    // 本场已用 1 次（usesPerBattle=1）：再次使用被拒绝为「次数已尽」，不再追加状态。
    const again = executeSystemAction(
      state,
      { kind: 'artifact', actorId: 'tang-sanzang', targetId: 'e1', entryId: 'zhaoyao-jing' },
      true,
    );
    expect(again).toBe(true);
    expect(state.artifactUses['zhaoyao-jing']).toBe(1);
  });

  it('答错：消耗使用次数但不施加 attackDown；未携带时领域层拒绝（不耗次数/不生效）', () => {
    const wrong = stateWithTreasure();
    executeSystemAction(
      wrong,
      { kind: 'artifact', actorId: 'tang-sanzang', targetId: 'e1', entryId: 'zhaoyao-jing' },
      false,
    );
    expect(wrong.artifactUses['zhaoyao-jing']).toBe(1);
    expect(wrong.enemies.every((e) => e.statuses.length === 0)).toBe(true);

    const uncarried = stateWithTreasure([]);
    const handled = executeSystemAction(
      uncarried,
      { kind: 'artifact', actorId: 'tang-sanzang', targetId: 'e1', entryId: 'zhaoyao-jing' },
      true,
    );
    expect(handled).toBe(true);
    expect(uncarried.artifactUses['zhaoyao-jing']).toBeUndefined();
    expect(uncarried.enemies.every((e) => e.statuses.length === 0)).toBe(true);
  });

  it('战斗流程：resolvePartyAction 使用照妖镜后敌方受 attackDown 影响（非纯提示）', () => {
    const state = stateWithTreasure();
    // 直接使用领域流程（不经过表现层）：当前行动者为唐僧。
    const next = resolvePartyAction(
      state,
      { kind: 'artifact', actorId: 'tang-sanzang', targetId: 'e1', entryId: 'zhaoyao-jing' },
      true,
    );
    expect(next.enemies.every((e) => e.statuses.some((s) => s.kind === 'attackDown'))).toBe(true);
    expect(next.artifactUses['zhaoyao-jing']).toBe(1);
    expect(next.judgments.total).toBe(1);
    expect(next.combo).toBe(1);
  });
});
