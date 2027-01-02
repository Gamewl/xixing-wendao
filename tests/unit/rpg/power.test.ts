import { describe, expect, it } from 'vitest';
import { PARTY_CONFIG } from '../../../src/config/gameConfig';
import {
  addStatus,
  computeDamage,
  counterDamage,
  createCombat,
  emptyMods,
  enemyHitDamage,
  resolveEnemySkillDamageType,
  resolvePartyAction,
  statsForLevel,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import {
  combatPowerBreakdown,
  computeCombatPower,
  effectiveHp,
  mitigation,
  mitigationK,
} from '../../../src/domain/rpg/power';
import { prepareParty } from '../../../src/domain/rpg/systems';

const LEVELS = [1, 7, 20, 50] as const;

/** 按真实 party.json + 已生效装备/被动准备指定角色（与战斗内同一路径）。 */
function preparedUnit(id: string, level: number): UnitStats {
  const def = PARTY_CONFIG.characters.find((c) => c.id === id)!;
  const unit = statsForLevel(
    {
      id: def.id,
      name: def.name,
      portraitKey: def.portraitKey,
      isCore: def.role === 'core',
      base: def.base,
      growth: def.growth,
      basicAction: def.basicAction,
      combatRole: def.combatRole,
    },
    level,
  );
  return prepareParty([unit]).units[0]!;
}

function enemyUnit(over: Partial<UnitStats> = {}): UnitStats {
  const base: UnitStats = {
    id: 'enemy-1',
    name: '测试敌',
    portraitKey: '测试敌',
    level: 1,
    maxHp: 200,
    hp: 200,
    mp: 0,
    maxMp: 0,
    atk: 30,
    mag: 30,
    def: 20,
    mdef: 20,
    spd: 90,
    isCore: false,
    isEnemy: true,
    kind: 'human',
    statuses: [],
    mods: emptyMods(),
  };
  return { ...base, ...over };
}

function unit(over: Partial<UnitStats> = {}): UnitStats {
  const base: UnitStats = {
    id: 'u1',
    name: '测试',
    portraitKey: '测试',
    level: 1,
    maxHp: 100,
    hp: 100,
    mp: 50,
    maxMp: 50,
    atk: 40,
    mag: 10,
    def: 10,
    mdef: 10,
    spd: 80,
    isCore: false,
    isEnemy: false,
    statuses: [],
    mods: emptyMods(),
  };
  return { ...base, ...over };
}

function stateWith(party: UnitStats[], enemies: UnitStats[]): CombatState {
  return createCombat({ nan: 1, difficulty: '基础', party, enemies, rng: () => 0.5 });
}

describe('防御减伤与 K(L)（§5.1）', () => {
  it('K(L)=120+10L；r=min(0.75, DEF/(DEF+K))；破防封顶 0.8', () => {
    expect(mitigationK(1)).toBe(130);
    expect(mitigationK(7)).toBe(190);
    expect(mitigationK(50)).toBe(620);
    expect(mitigation(0, 7)).toBe(0);
    expect(mitigation(190, 7)).toBeCloseTo(0.5);
    expect(mitigation(150, 7)).toBeCloseTo(150 / 340);
    expect(mitigation(1_000_000, 7)).toBe(0.75); // 减伤上限 0.75
    // 破防 80% 封顶：传入 1.0 与 0.8 等价（仍保留 20% 防御）
    expect(mitigation(190, 7, 1)).toBeCloseTo(mitigation(190, 7, 0.8));
    expect(mitigation(190, 7, 0.8)).toBeCloseTo(38 / (38 + 190));
    // 破防后减伤更低 → 伤害更高
    expect(mitigation(100, 7, 0.5)).toBeLessThan(mitigation(100, 7, 0));
  });
});

describe('CP 公式与五人锚点（§6.1 / §6.2）', () => {
  it('EHP 与分项：输出 3×(ATK+MAG) / 生存 EHP / 先手 SPD / 法力 0.3×MP', () => {
    const u = unit({ level: 10, maxHp: 300, atk: 50, mag: 20, def: 40, mdef: 30, spd: 90, maxMp: 100 });
    const rPhys = mitigation(40, 10);
    const rMagic = mitigation(30, 10);
    const ehp = 300 * 0.5 * (1 / (1 - rPhys) + 1 / (1 - rMagic));
    expect(effectiveHp(u)).toBeCloseTo(ehp);
    const breakdown = combatPowerBreakdown(u);
    expect(breakdown.offense).toBe(3 * (50 + 20));
    expect(breakdown.survival).toBe(Math.round(ehp));
    expect(breakdown.initiative).toBe(90);
    expect(breakdown.mana).toBe(Math.round(0.3 * 100));
    expect(breakdown.total).toBe(computeCombatPower(u));
    // 口径（PR #7 复审统一）：total = 已舍入分项之和，分项相加严格等于总分。
    expect(breakdown.total).toBe(
      breakdown.offense + breakdown.survival + breakdown.initiative + breakdown.mana,
    );
    expect(breakdown.total).toBe(210 + Math.round(ehp) + 90 + 30);
  });

  it('五人 CP 锚点：Lv.1 / 7 / 20 / 50（含装备/被动）', () => {
    // 锚点按「分项之和（total = 已舍入分项之和）」口径微调：沙僧 Lv.20 665→664
    // （分项 213+301+92+58=664）；其余 Lv.1/7/20/50 锚点不变（如悟空 Lv.4 为 507，非锚点等级）。
    const anchors: Record<string, Record<number, number>> = {
      'sun-wukong': { 1: 421, 7: 595, 20: 974, 50: 1847 },
      'zhu-bajie': { 1: 345, 7: 514, 20: 878, 50: 1716 },
      'tang-sanzang': { 1: 321, 7: 473, 20: 801, 50: 1559 },
      'sha-wujing': { 1: 295, 7: 410, 20: 664, 50: 1246 },
      bailongma: { 1: 279, 7: 383, 20: 599, 50: 1107 },
    };
    for (const [id, byLevel] of Object.entries(anchors)) {
      for (const level of LEVELS) {
        expect(computeCombatPower(preparedUnit(id, level)), `${id} Lv.${level}`).toBe(byLevel[level]);
      }
    }
  });

  it('五人 Lv.1–50 全等级：sum(parts) === total（§10.2 分项相加等于总分）', () => {
    for (const id of ['sun-wukong', 'zhu-bajie', 'tang-sanzang', 'sha-wujing', 'bailongma']) {
      for (let level = 1; level <= 50; level += 1) {
        const breakdown = combatPowerBreakdown(preparedUnit(id, level));
        expect(
          breakdown.offense + breakdown.survival + breakdown.initiative + breakdown.mana,
          `${id} Lv.${level} 分项之和应等于总分`,
        ).toBe(breakdown.total);
        expect(computeCombatPower(preparedUnit(id, level)), `${id} Lv.${level} computeCombatPower=breakdown.total`).toBe(
          breakdown.total,
        );
      }
    }
  });

  it('最终面板锚点（Lv.1 / Lv.7）：7 维与装备生效', () => {
    const w1 = preparedUnit('sun-wukong', 1);
    expect([w1.maxHp, w1.maxMp, w1.atk, w1.mag, w1.def, w1.mdef, w1.spd]).toEqual([108, 60, 46, 8, 14, 8, 124]);
    const t7 = preparedUnit('tang-sanzang', 7);
    expect([t7.maxHp, t7.maxMp, t7.atk, t7.mag, t7.def, t7.mdef, t7.spd]).toEqual([127, 204, 15, 54, 14, 31, 63]);
    const b7 = preparedUnit('zhu-bajie', 7);
    expect([b7.maxHp, b7.maxMp, b7.atk, b7.mag, b7.def, b7.mdef, b7.spd]).toEqual([224, 116, 41, 9, 30, 16, 78]);
    const s7 = preparedUnit('sha-wujing', 7);
    expect([s7.maxHp, s7.maxMp, s7.atk, s7.mag, s7.def, s7.mdef, s7.spd]).toEqual([154, 116, 31, 8, 19, 21, 88]);
    const l7 = preparedUnit('bailongma', 7);
    expect([l7.maxHp, l7.maxMp, l7.atk, l7.mag, l7.def, l7.mdef, l7.spd]).toEqual([122, 106, 26, 13, 15, 16, 102]);
  });

  it('用户硬约束：Lv.1/7/20/50 全区间成立', () => {
    for (const level of LEVELS) {
      const w = preparedUnit('sun-wukong', level);
      const b = preparedUnit('zhu-bajie', level);
      const s = preparedUnit('sha-wujing', level);
      const t = preparedUnit('tang-sanzang', level);
      const l = preparedUnit('bailongma', level);
      const all = [w, b, s, t, l];
      // 悟空 ATK > 八戒 ATK（且明显高）
      expect(w.atk, `Lv.${level} 悟空ATK>八戒ATK`).toBeGreaterThan(b.atk);
      expect(w.atk / b.atk, `Lv.${level} 悟空ATK明显更高`).toBeGreaterThanOrEqual(1.5);
      // 八戒 HP/DEF > 悟空
      expect(b.maxHp, `Lv.${level} 八戒HP>悟空HP`).toBeGreaterThan(w.maxHp);
      expect(b.def, `Lv.${level} 八戒DEF>悟空DEF`).toBeGreaterThan(w.def);
      // 沙僧 CP 低于悟空与八戒
      expect(computeCombatPower(s), `Lv.${level} 沙僧CP<悟空`).toBeLessThan(computeCombatPower(w));
      expect(computeCombatPower(s), `Lv.${level} 沙僧CP<八戒`).toBeLessThan(computeCombatPower(b));
      // 唐僧 MAG 全队最高、ATK 全队最低
      expect(Math.max(...all.map((u) => u.mag)), `Lv.${level} 唐僧MAG最高`).toBe(t.mag);
      expect(Math.min(...all.map((u) => u.atk)), `Lv.${level} 唐僧ATK最低`).toBe(t.atk);
      // 白龙马（后备）CP 低于沙僧
      expect(computeCombatPower(l), `Lv.${level} 白龙马CP<沙僧`).toBeLessThan(computeCombatPower(s));
    }
  });

  it('CP 单调：等级提升/装备生效使 CP 增长；敌方同公式（MP=0）', () => {
    expect(computeCombatPower(preparedUnit('sun-wukong', 7))).toBeGreaterThan(computeCombatPower(preparedUnit('sun-wukong', 1)));
    const withGear = preparedUnit('sun-wukong', 1);
    const def = PARTY_CONFIG.characters.find((c) => c.id === 'sun-wukong')!;
    const bare = prepareParty(
      [statsForLevel({ id: def.id, name: def.name, portraitKey: def.portraitKey, isCore: false, base: def.base, growth: def.growth, basicAction: def.basicAction }, 1)],
      { skills: [], equipment: [], treasures: [], divineArts: [] },
    ).units[0]!;
    expect(computeCombatPower(withGear)).toBeGreaterThan(computeCombatPower(bare));
    const enemy = enemyUnit({ level: 7, maxHp: 344, atk: 38, mag: 42, def: 18, mdef: 27, spd: 89, mp: 0, maxMp: 0 });
    expect(computeCombatPower(enemy)).toBe(714); // §5.6 / §6.3 镇元大仙示例
  });
});

describe('属性入伤害公式（§5.2）', () => {
  it('物理读 ATK、法术读 MAG；DEF 减物理、MDEF 减法术', () => {
    const state = stateWith([unit()], [enemyUnit()]);
    const actor = unit({ atk: 40, mag: 100 });
    const target = enemyUnit({ level: 1, def: 20, mdef: 60 });
    const phys = computeDamage(state, actor, target, 1, 1, { damageType: 'physical' });
    const magic = computeDamage(state, actor, target, 1, 1, { damageType: 'magic' });
    expect(phys).toBe(Math.round(40 * (1 - mitigation(20, 1))));
    expect(magic).toBe(Math.round(100 * (1 - mitigation(60, 1))));
    // 提升 ATK 只提高物理伤害；提升 MAG 只提高法术伤害
    const strongerAtk = { ...actor, atk: 80 };
    expect(computeDamage(state, strongerAtk, target, 1, 1, { damageType: 'physical' })).toBeGreaterThan(phys);
    expect(computeDamage(state, strongerAtk, target, 1, 1, { damageType: 'magic' })).toBe(magic);
    const strongerMag = { ...actor, mag: 200 };
    expect(computeDamage(state, strongerMag, target, 1, 1, { damageType: 'magic' })).toBeGreaterThan(magic);
    expect(computeDamage(state, strongerMag, target, 1, 1, { damageType: 'physical' })).toBe(phys);
    // 更高 DEF 降低物理伤害；更高 MDEF 降低法术伤害
    const highPhys = enemyUnit({ level: 1, def: 200, mdef: 60 });
    expect(computeDamage(state, actor, highPhys, 1, 1, { damageType: 'physical' })).toBeLessThan(phys);
    const highMagic = enemyUnit({ level: 1, def: 20, mdef: 300 });
    expect(computeDamage(state, actor, highMagic, 1, 1, { damageType: 'magic' })).toBeLessThan(magic);
  });

  it('破防（ignoreDefPct）与破防上限 0.8 生效', () => {
    const state = stateWith([unit()], [enemyUnit()]);
    const target = enemyUnit({ level: 1, def: 200, mdef: 20 });
    const actor = unit({ atk: 100 });
    const normal = computeDamage(state, actor, target, 1, 1);
    const pierce = { ...actor, mods: { ...emptyMods(), ignoreDefPct: 0.5 } };
    const pierced = computeDamage(state, pierce, target, 1, 1);
    expect(pierced).toBeGreaterThan(normal);
    expect(pierced).toBe(Math.round(100 * (1 - mitigation(200, 1, 0.5))));
    // 技能级破防与装备破防相加
    const skillPierce = computeDamage(state, actor, target, 1, 1, { ignoreDefPct: 0.5 });
    expect(skillPierce).toBe(pierced);
    // 超过 0.8 按 0.8 封顶
    const overcapped = { ...actor, mods: { ...emptyMods(), ignoreDefPct: 2 } };
    const cap = { ...actor, mods: { ...emptyMods(), ignoreDefPct: 0.8 } };
    expect(computeDamage(state, overcapped, target, 1, 1)).toBe(computeDamage(state, cap, target, 1, 1));
  });

  it('对妖增伤 dmgVsDemonPct 仅对 kind=demon/boss 生效；连对 ≥2 才吃 comboDamagePct', () => {
    const state = stateWith([unit()], [enemyUnit()]);
    const actor = unit({ atk: 100, mods: { ...emptyMods(), dmgVsDemonPct: 0.15 } });
    const human = enemyUnit({ level: 1, def: 0, kind: 'human' });
    const demon = enemyUnit({ level: 1, def: 0, kind: 'demon' });
    const boss = enemyUnit({ level: 1, def: 0, kind: 'boss' });
    expect(computeDamage(state, actor, human, 1, 1)).toBe(100);
    expect(computeDamage(state, actor, demon, 1, 1)).toBe(115);
    expect(computeDamage(state, actor, boss, 1, 1)).toBe(115);

    const comboActor = unit({ atk: 100, mods: { ...emptyMods(), comboDamagePct: 0.15 } });
    state.combo = 1;
    expect(computeDamage(state, comboActor, human, 1, 1.25)).toBe(Math.round(100 * 1.25));
    state.combo = 2;
    expect(computeDamage(state, comboActor, human, 1, 1.25)).toBe(Math.round(100 * 1.25 * 1.15));
  });

  it('attackUp/attackDown 作用于攻击方 ATK_eff/MAG_eff，不重复叠乘', () => {
    const state = stateWith([unit()], [enemyUnit()]);
    const actor = unit({ atk: 50, mag: 40 });
    addStatus(actor, { kind: 'attackUp', turnsLeft: 1, magnitude: 1 });
    const target = enemyUnit({ level: 1, def: 0, mdef: 0 });
    expect(computeDamage(state, actor, target, 1, 1)).toBe(100);
    expect(computeDamage(state, actor, target, 1, 1, { damageType: 'magic' })).toBe(80);
    const down = unit({ atk: 50, mag: 40 });
    addStatus(down, { kind: 'attackDown', turnsLeft: 1, magnitude: 0.5 });
    expect(computeDamage(state, down, target, 1, 1)).toBe(25);
  });
});

describe('敌方伤害/反击与唐僧诵经（§5.3 / §7.4）', () => {
  it('敌方普攻/技能用同一公式：ATK/MAG、power、目标 DEF/MDEF，不乘难度百分比', () => {
    const target = unit({ level: 7, def: 30, mdef: 50 });
    const enemy = enemyUnit({ level: 7, atk: 38, mag: 42 });
    const sBase = createCombat({ nan: 1, difficulty: '基础', party: [target], enemies: [enemy] });
    const sHell = createCombat({ nan: 1, difficulty: '地狱', party: [target], enemies: [enemy] });
    expect(enemyHitDamage(sBase, enemy, target, 1, 'physical')).toBe(Math.round(38 * (1 - mitigation(30, 7))));
    expect(enemyHitDamage(sBase, enemy, target, 1.5, 'magic')).toBe(Math.round(42 * 1.5 * (1 - mitigation(50, 7))));
    // 难度不二次缩放伤害：同一面板结果相同（难度只缩敌人数值）
    expect(enemyHitDamage(sHell, enemy, target, 1, 'physical')).toBe(enemyHitDamage(sBase, enemy, target, 1, 'physical'));
    // 更高 DEF/MDEF 减少相应类型伤害
    const tanky = unit({ level: 7, def: 200, mdef: 300 });
    expect(enemyHitDamage(sBase, enemy, tanky, 1, 'physical')).toBeLessThan(enemyHitDamage(sBase, enemy, target, 1, 'physical'));
    expect(enemyHitDamage(sBase, enemy, tanky, 1, 'magic')).toBeLessThan(enemyHitDamage(sBase, enemy, target, 1, 'magic'));
  });

  it('敌方技能伤害类型缺省：有 element=magic，否则 physical；可显式覆盖', () => {
    expect(resolveEnemySkillDamageType({ element: 'fire' })).toBe('magic');
    expect(resolveEnemySkillDamageType({ element: 'wind' })).toBe('magic');
    expect(resolveEnemySkillDamageType({})).toBe('physical');
    expect(resolveEnemySkillDamageType({ element: 'fire', damageType: 'physical' })).toBe('physical');
  });

  it('答错反击 = max(1, round(敌将 ATK_eff × 0.6 × (1 − r物)))；高 DEF 承受更少', () => {
    const s = stateWith([unit()], [enemyUnit({ atk: 100 })]);
    const enemy = enemyUnit({ atk: 100 });
    const squishy = unit({ level: 7, def: 10 });
    const tanky = unit({ level: 7, def: 100 });
    expect(counterDamage(s, enemy, squishy)).toBe(Math.round(100 * 0.6 * (1 - mitigation(10, 7))));
    expect(counterDamage(s, enemy, tanky)).toBeLessThan(counterDamage(s, enemy, squishy));
    // 反击不再看目标最大气血
    const bigHp = unit({ level: 7, def: 10, maxHp: 5000 });
    expect(counterDamage(s, enemy, bigHp)).toBe(counterDamage(s, enemy, squishy));
  });

  it('反击使用有效攻击力 effectiveAtk：敌方 attackDown 后反击随之下降（§5.2 / §5.4）', () => {
    const s = stateWith([unit()], [enemyUnit({ atk: 100 })]);
    const target = unit({ level: 7, def: 10 });
    const enemy = enemyUnit({ atk: 100 });
    const before = counterDamage(s, enemy, target);
    // 50% attackDown：反击与普攻同口径下降（57 → 29）
    const debuffed = enemyUnit({ atk: 100 });
    addStatus(debuffed, { kind: 'attackDown', turnsLeft: 2, magnitude: 0.5 });
    const after = counterDamage(s, debuffed, target);
    expect(after).toBeLessThan(before);
    expect(after).toBe(Math.round(50 * 0.6 * (1 - mitigation(10, 7))));
    // attackUp 同样生效
    const buffed = enemyUnit({ atk: 100 });
    addStatus(buffed, { kind: 'attackUp', turnsLeft: 1, magnitude: 0.5 });
    expect(counterDamage(s, buffed, target)).toBe(Math.round(150 * 0.6 * (1 - mitigation(10, 7))));
  });

  it('唐僧基础动作诵经：0.7×MAG 法术、0 MP、不吃 ATK', () => {
    const tang = preparedUnit('tang-sanzang', 7); // MAG 54（含锡杖）
    const target = enemyUnit({ level: 7, def: 999, mdef: 27 });
    const state = stateWith([tang], [target]);
    const mpBefore = tang.mp;
    resolvePartyAction(state, { kind: 'attack', actorId: tang.id, targetId: target.id }, true);
    const expected = Math.round(tang.mag * 0.7 * (1 - mitigation(target.mdef, target.level)));
    expect(state.enemies[0]!.hp).toBe(target.maxHp - expected);
    expect(state.party[0]!.mp).toBe(mpBefore);
    expect(expected).toBe(33); // 54×0.7×(1−27/217)≈33
    // 走 MAG 而非 ATK（若按物理 ATK 15 结算仅约 14）
    expect(expected).toBeGreaterThan(Math.round(tang.atk * 1.0 * (1 - mitigation(target.def, target.level))));
  });

  it('基础动作：物理角色（悟空）1.0×ATK 物理伤害', () => {
    const wukong = preparedUnit('sun-wukong', 7); // ATK 71
    const target = enemyUnit({ level: 7, def: 18, mdef: 27 });
    const state = stateWith([wukong], [target]);
    resolvePartyAction(state, { kind: 'attack', actorId: wukong.id, targetId: target.id }, true);
    const expected = Math.round(wukong.atk * 1.0 * (1 - mitigation(target.def, target.level)));
    expect(expected).toBe(65); // 71×(1−18/208)≈65，与 §5.6 示例一致
    expect(state.enemies[0]!.hp).toBe(target.maxHp - expected);
  });
});
