import { afterEach, describe, expect, it } from 'vitest';
import {
  addStatus,
  applyEnemyStep,
  beginEnemyStep,
  checkEnd,
  createCombat,
  emptyMods,
  resolvePartyAction,
  statsForLevel,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import {
  activeDivineArtsFor,
  activeItemsFor,
  activeSkillsFor,
  activeTreasures,
  DEFAULT_CATALOGS,
  passiveTotalsFor,
  prepareParty,
  setRuntimeCatalogs,
  spendSeeThrough,
  type SystemCatalogs,
} from '../../../src/domain/rpg/systems';
import { partyUnitsForNan } from '../../../src/domain/rpg/team';
import {
  validateDivineArts,
  validateEquipment,
  validateSkillsRpg,
  validateTreasures,
} from '../../../src/services/configValidation';
import skillsRpgConfig from '../../../config/skills_rpg.json';
import equipmentConfig from '../../../config/equipment.json';
import treasuresConfig from '../../../config/treasures.json';
import divineArtsConfig from '../../../config/divine_arts.json';

const tang = { id: 'tang', name: '唐僧', portraitKey: '唐僧', isCore: true, base: { hp: 60, atk: 12, def: 8, hit: 92 }, growth: { hp: 8, atk: 2, def: 1, hit: 0.1 } };
const wukong = { id: 'wukong', name: '孙悟空', portraitKey: '孙悟空', isCore: false, base: { hp: 100, atk: 30, def: 12, hit: 95 }, growth: { hp: 12, atk: 3, def: 1.5, hit: 0.1 } };

function enemy(id: string, name: string, hp: number, atk: number, def: number): UnitStats {
  return { id, name, portraitKey: name, level: 1, maxHp: hp, hp, atk, def, hit: 90, isCore: false, isEnemy: true, statuses: [], mods: emptyMods() };
}

function battle(over: { party?: UnitStats[]; enemies?: UnitStats[]; rng?: () => number } = {}): CombatState {
  return createCombat({
    nan: 8,
    difficulty: '基础',
    party: over.party ?? [statsForLevel(tang, 1), statsForLevel(wukong, 1)],
    enemies: over.enemies ?? [enemy('e1', '虎先锋', 40, 18, 5)],
    rng: over.rng ?? (() => 0.5),
  });
}

/** 候选区副本（2026-12-30 夜起真实配置已全部 approved；候选语义用本副本验证）。 */
function candidateCatalogs(): SystemCatalogs {
  const candidate = <T extends { source: { audit: string } }>(entry: T): T => ({
    ...entry,
    source: { ...entry.source, audit: 'candidate' as const },
  });
  return {
    skills: DEFAULT_CATALOGS.skills.map(candidate),
    equipment: DEFAULT_CATALOGS.equipment.map(candidate),
    treasures: DEFAULT_CATALOGS.treasures.map(candidate),
    divineArts: DEFAULT_CATALOGS.divineArts.map(candidate),
  };
}

afterEach(() => {
  setRuntimeCatalogs(DEFAULT_CATALOGS);
});

describe('四大体系：目录与候选语义', () => {
  it('真实配置已全部启用（approved）；每条带 source.chapter', () => {
    const all = [
      ...DEFAULT_CATALOGS.skills,
      ...DEFAULT_CATALOGS.equipment,
      ...DEFAULT_CATALOGS.treasures,
      ...DEFAULT_CATALOGS.divineArts,
    ];
    expect(all.length).toBeGreaterThanOrEqual(30);
    for (const entry of all) {
      expect(entry.source.audit).toBe('approved');
      expect(entry.source.chapter.trim().length).toBeGreaterThan(0);
    }
    expect(activeSkillsFor('sun-wukong').map((s) => s.id)).toContain('jingubang-fa');
    // issue #4：定身法等五条自神通迁入技能；主动神通只剩法天象地/三头六臂
    expect(activeSkillsFor('sun-wukong').map((s) => s.id)).toContain('dingshen-fa');
    expect(activeTreasures()).toHaveLength(9);
    expect(activeDivineArtsFor('sun-wukong').map((d) => d.id)).toEqual(['santou-liubi', 'fatian-xiangdi']);
    expect(activeItemsFor('sun-wukong').map((e) => e.id)).toEqual(['jiuming-haomao', 'dingfeng-dan', 'pantao', 'renshen-guo']);
  });

  it('候选条目（audit=candidate）不生效、战斗中按普攻兜底', () => {
    const cats = candidateCatalogs();
    expect(activeSkillsFor('sun-wukong', cats)).toHaveLength(0);
    expect(activeTreasures(cats)).toHaveLength(0);
    setRuntimeCatalogs(cats);
    const s = battle();
    s.qi = 60;
    const before = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'jingubang-fa' }, true);
    // 兜底普攻：ceil(40 × 1/6 × 1) = 7；不耗气
    expect(s.enemies[0]!.hp).toBe(before - 7);
    expect(s.qi).toBe(80);
  });

  it('Boot 校验：真实配置通过；无 chapter 条目被拦截', () => {
    expect(() => validateSkillsRpg(skillsRpgConfig as never)).not.toThrow();
    expect(() => validateEquipment(equipmentConfig as never)).not.toThrow();
    expect(() => validateTreasures(treasuresConfig as never)).not.toThrow();
    expect(() => validateDivineArts(divineArtsConfig as never)).not.toThrow();

    const broken = {
      version: 1,
      skills: [{ ...skillsRpgConfig.skills[0], id: 'no-source', source: { chapter: '', quote: '', audit: 'candidate' } }],
    };
    expect(() => validateSkillsRpg(broken as never)).toThrow(/原著出处/);
    const badHolder = {
      version: 1,
      skills: [{ ...skillsRpgConfig.skills[0], holder: 'unknown-hero' }],
    };
    expect(() => validateSkillsRpg(badHolder as never)).toThrow(/holder/);
  });
});

describe('四大体系：技能/法宝/神通/道具执行', () => {
  it('技能答对：气消耗全额，伤害 = 敌方最大气血 × 每题比例 × 倍率', () => {
    const s = battle();
    s.qi = 60;
    const before = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'jingubang-fa' }, true);
    expect(s.qi).toBe(40); // 60 + 20 − 40
    // ceil(40 × 1/6 × 1.3) = 9
    expect(s.enemies[0]!.hp).toBe(before - 9);
  });

  it('技能答错：只消耗少量气（0.2 折），不命中', () => {
    const s = battle();
    s.qi = 60;
    const before = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'jingubang-fa' }, false);
    expect(s.qi).toBe(60 - Math.ceil(40 * 0.2));
    expect(s.enemies[0]!.hp).toBe(before);
  });

  it('气不足：技能不执行，仅提示', () => {
    const s = battle();
    s.qi = 10;
    const before = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'jingubang-fa' }, true);
    expect(s.enemies[0]!.hp).toBe(before);
    expect(s.events.some((e) => e.text?.includes('气不足'))).toBe(true);
  });

  it('法宝：答对强控（定身跳回合）并消耗次数；次数尽后无效', () => {
    const s = battle();
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'jingang-zhuo' }, true);
    expect(s.artifactUses['jingang-zhuo']).toBe(1);
    expect(s.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(true);
    resolvePartyAction(s, { kind: 'attack', actorId: 'tang', targetId: 'e1' }, true);
    expect(s.phase).toBe('enemy');
    const pending = beginEnemyStep(s);
    expect(pending).toBeNull();
    expect(s.phase).toBe('party');
    expect(s.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(false);
  });

  it('法宝答错也消耗一次使用次数', () => {
    const s = battle();
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'zijin-honghulu' }, false);
    expect(s.artifactUses['zijin-honghulu']).toBe(1);
    expect(s.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(false);
  });

  it('法宝次数用尽：提示且不生效', () => {
    const s = battle();
    s.artifactUses['jingang-zhuo'] = 1;
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'jingang-zhuo' }, true);
    expect(s.artifactUses['jingang-zhuo']).toBe(1);
    expect(s.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(false);
    expect(s.events.some((e) => e.text?.includes('次数已尽'))).toBe(true);
  });

  it('神通答错被打断：按普攻处理（落空遭反击）', () => {
    const s = battle();
    s.qi = 100;
    const before = s.party[1]!.hp;
    // issue #4：dingshen-fa 已迁入技能（答错不遭反击）；神通失败规则用留存的三头六臂验证
    resolvePartyAction(s, { kind: 'divine', actorId: 'wukong', targetId: 'e1', entryId: 'santou-liubi' }, false);
    // 反击 = ceil(100 × 0.08) = 8
    expect(s.party[1]!.hp).toBe(before - 8);
    expect(s.qi).toBe(100 - Math.ceil(70 * 0.2));
  });

  it('道具：蟠桃全队回血 50% 上限封顶，次数消耗', () => {
    const s = battle();
    s.party[0]!.hp = 10;
    s.party[1]!.hp = 20;
    resolvePartyAction(s, { kind: 'item', actorId: 'wukong', targetId: null, entryId: 'pantao' }, true);
    expect(s.party[0]!.hp).toBe(10 + 30); // 60 × 0.5
    expect(s.party[1]!.hp).toBe(20 + 50); // 100 × 0.5
    expect(s.itemUses['pantao']).toBe(1);
    // 人参果：最低血队友回复 100%
    const tangUnit = s.party[0]!;
    const wukongUnit = s.party[1]!;
    const lowestBefore = tangUnit.hp / tangUnit.maxHp <= wukongUnit.hp / wukongUnit.maxHp ? tangUnit : wukongUnit;
    resolvePartyAction(s, { kind: 'item', actorId: 'tang', targetId: null, entryId: 'renshen-guo' }, true);
    expect(lowestBefore.hp).toBe(lowestBefore.maxHp);
  });

  it('救命毫毛：复活第一个倒地队友', () => {
    const s = battle();
    s.party[0]!.hp = 0;
    resolvePartyAction(s, { kind: 'item', actorId: 'wukong', targetId: null, entryId: 'jiuming-haomao' }, true);
    expect(s.party[0]!.hp).toBe(Math.ceil(60 * 0.5));
    expect(s.itemUses['jiuming-haomao']).toBe(1);
  });
});

describe('四大体系：装备被动与免死/识破', () => {
  it('prepareParty 聚合装备被动：金箍棒/龙宫防具/避火诀/锡杖回气', () => {
    const units = partyUnitsForNan(16, 1);
    const prepared = prepareParty(units);
    const w = prepared.units.find((u) => u.id === 'sun-wukong')!;
    expect(w.atk).toBe(40); // 30 + 10
    expect(w.def).toBe(20); // 12 + 8
    expect(w.maxHp).toBe(112); // 100 × 1.12
    expect(w.hit).toBe(98); // 95 + 3
    expect(w.mods.comboDamagePct).toBeCloseTo(0.15);
    expect(w.mods.elementReduce['fire']).toBeCloseTo(0.5);
    const tangUnit = prepared.units.find((u) => u.id === 'tang-sanzang')!;
    expect(tangUnit.mods.qiRegenPct).toBeCloseTo(0.1);
    expect(prepared.deathSaves.some((d) => d.holderId === 'tang-sanzang' && d.entryId === 'jinlan-jiasha')).toBe(true);
    expect(prepared.seeThrough).toEqual({ usesLeft: 3, maxPerBattle: 3 });
  });

  it('候选副本：prepareParty 不注入任何被动', () => {
    const units = partyUnitsForNan(16, 1);
    const prepared = prepareParty(units, candidateCatalogs());
    expect(prepared.deathSaves).toHaveLength(0);
    expect(prepared.seeThrough.usesLeft).toBe(0);
    const w = prepared.units.find((u) => u.id === 'sun-wukong')!;
    expect(w.atk).toBe(30);
    expect(passiveTotalsFor('sun-wukong', candidateCatalogs()).mods.ignoreDefPct).toBe(0);
  });

  it('免死（锦襕袈裟）：致命伤起身一次，第二次真正倒地判负', () => {
    const units = partyUnitsForNan(16, 1);
    const prepared = prepareParty(units);
    const s = createCombat({
      nan: 16,
      difficulty: '基础',
      party: prepared.units,
      enemies: [enemy('e1', '妖王', 999, 200, 0)],
      rng: () => 0,
    });
    s.deathSaveEntries = prepared.deathSaves;
    s.seeThrough = prepared.seeThrough;
    const tangUnit = s.party.find((u) => u.id === 'tang-sanzang')!;
    tangUnit.hp = 0;
    expect(checkEnd(s)).toBe(false);
    expect(s.deathSavesUsed).toContain('jinlan-jiasha');
    expect(tangUnit.hp).toBe(Math.ceil(tangUnit.maxHp * 0.5));
    expect(s.result).toBeNull();
    // 第二次致命伤：免死已消耗 → 师父被擒
    tangUnit.hp = 0;
    expect(checkEnd(s)).toBe(true);
    expect(s.result).toBe('defeat');
  });

  it('识破：火眼金睛每场限 3 次，spendSeeThrough 递减', () => {
    const s = battle();
    s.seeThrough = { usesLeft: 3, maxPerBattle: 3 };
    expect(spendSeeThrough(s)).toBe(true);
    expect(spendSeeThrough(s)).toBe(true);
    expect(s.seeThrough.usesLeft).toBe(1);
    expect(spendSeeThrough(s)).toBe(true);
    expect(spendSeeThrough(s)).toBe(false);
  });

  it('锡杖回气：敌方回合结束后队伍回气 10%', () => {
    const units = partyUnitsForNan(16, 1);
    const prepared = prepareParty(units);
    const s = createCombat({
      nan: 16,
      difficulty: '基础',
      party: prepared.units,
      enemies: [enemy('e1', '妖', 999, 10, 0)],
      rng: () => 0.5,
    });
    s.deathSaveEntries = prepared.deathSaves;
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    applyEnemyStep(s, p, { correct: false, skipped: true });
    expect(s.qi).toBe(10); // ceil(100 × 0.1)
  });
});

describe('被动 loadout 与来源归因（仅元数据）', () => {
  it('prepareParty 返回完整 17 条 loadout（entryId/holderId/group）', () => {
    const prepared = prepareParty(partyUnitsForNan(17, 1));
    expect(prepared.passiveLoadout).toHaveLength(17);
    expect(
      prepared.passiveLoadout.map((entry) => `${entry.entryId}|${entry.holderId}|${entry.group}`),
    ).toEqual([
      'jiuhuan-xizhang|tang-sanzang|equipment',
      'jinlan-jiasha|tang-sanzang|equipment',
      'jingubang|sun-wukong|equipment',
      'suozi-huangjinjia|sun-wukong|equipment',
      'fengchi-zijinguan|sun-wukong|equipment',
      'ousi-buyunlv|sun-wukong|equipment',
      'jingu-er|sun-wukong|equipment',
      'dingfeng-dan|sun-wukong|equipment',
      'jindou-yun|sun-wukong|divine',
      'bihuo-jue|sun-wukong|divine',
      'bishui-jue|sun-wukong|divine',
      'tongtou-tiebi|sun-wukong|divine',
      'huoyan-jinjing|sun-wukong|divine',
      'jiuchi-dingpa|zhu-bajie|equipment',
      'tianpeng-shuizhan|zhu-bajie|divine',
      'xiangyao-baozhang|sha-wujing|equipment',
      'liusha-shuijiang|sha-wujing|divine',
    ]);
    expect(new Set(prepared.passiveLoadout.map((entry) => entry.entryId)).size).toBe(17);
    // 候选目录不应进入 loadout
    expect(prepareParty(partyUnitsForNan(17, 1), candidateCatalogs()).passiveLoadout).toHaveLength(0);
  });

  it('passiveSources 按持有人记录 elementReduce/immuneTo/comboDamagePct/qiRegenPct 等来源', () => {
    const prepared = prepareParty(partyUnitsForNan(17, 1));
    const wukong = prepared.passiveSources['sun-wukong']!;
    expect(wukong.atkFlat).toEqual([{ entryId: 'jingubang', value: 10 }]);
    expect(wukong.defFlat).toEqual([{ entryId: 'suozi-huangjinjia', value: 8 }]);
    expect(wukong.hpPct).toEqual([{ entryId: 'fengchi-zijinguan', value: 0.12 }]);
    expect(wukong.hitFlat).toEqual([{ entryId: 'ousi-buyunlv', value: 3 }]);
    expect(wukong.comboDamagePct).toEqual([{ entryId: 'jingubang', value: 0.15 }]);
    expect(wukong.ignoreDefPct).toEqual([]);
    expect(wukong.dmgVsDemonPct).toEqual([]);
    expect(wukong.qiRegenPct).toEqual([]);
    expect(wukong.elementReduce).toEqual({
      fire: [{ entryId: 'bihuo-jue', value: 0.5 }],
      water: [{ entryId: 'bishui-jue', value: 0.5 }],
    });
    expect(wukong.immuneTo).toEqual({ wind: ['dingfeng-dan'] });
    expect(wukong.firstStrike).toBe('jindou-yun');
    expect(wukong.seeThrough).toBe('huoyan-jinjing');
    expect(wukong.bindJinguzhou).toBe('jingu-er');
    expect(wukong.deathSave).toBeUndefined();

    const tang = prepared.passiveSources['tang-sanzang']!;
    expect(tang.qiRegenPct).toEqual([{ entryId: 'jiuhuan-xizhang', value: 0.1 }]);
    expect(tang.deathSave).toBe('jinlan-jiasha');
    expect(tang.elementReduce).toEqual({});
    expect(tang.immuneTo).toEqual({});

    expect(prepared.passiveSources['zhu-bajie']!.ignoreDefPct).toEqual([{ entryId: 'jiuchi-dingpa', value: 0.15 }]);
    expect(prepared.passiveSources['sha-wujing']!.dmgVsDemonPct).toEqual([{ entryId: 'xiangyao-baozhang', value: 0.15 }]);

    const bailongma = prepared.passiveSources['bailongma']!;
    expect(bailongma).toBeTruthy();
    expect(bailongma.atkFlat).toEqual([]);
    expect(bailongma.elementReduce).toEqual({});
    expect(bailongma.immuneTo).toEqual({});

    // 候选目录：每个 prepared 单位仍返回来源映射，但全部为空
    const candidate = prepareParty(partyUnitsForNan(17, 1), candidateCatalogs());
    expect(Object.keys(candidate.passiveSources).sort()).toEqual([
      'bailongma',
      'sha-wujing',
      'sun-wukong',
      'tang-sanzang',
      'zhu-bajie',
    ]);
    for (const sources of Object.values(candidate.passiveSources)) {
      expect(sources.comboDamagePct).toEqual([]);
      expect(sources.elementReduce).toEqual({});
      expect(sources.immuneTo).toEqual({});
      expect(sources.deathSave).toBeUndefined();
    }
  });
});

describe('四大体系：战斗状态交互（守护/反击/规避/减伤）', () => {
  it('护法挡伤：攻击转移到守护者', () => {
    const s = battle({ rng: () => 0 });
    s.party[1]!.statuses.push({ kind: 'guard', turnsLeft: 2, magnitude: 0 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    expect(p.targetId).toBe('tang');
    applyEnemyStep(s, p, { correct: false, skipped: true });
    expect(s.party[0]!.hp).toBe(60); // 唐僧未受伤
    expect(s.party[1]!.hp).toBe(88); // 悟空挡伤 ceil(100 × 0.12) = 12
  });

  it('受击反击：倒打一耙对攻击者造成比例伤害', () => {
    const s = battle({ rng: () => 0 });
    s.party[0]!.statuses.push({ kind: 'counter', turnsLeft: 2, magnitude: 0.8 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    const enemyHp = s.enemies[0]!.hp;
    applyEnemyStep(s, p, { correct: false, skipped: true });
    expect(s.party[0]!.hp).toBe(52); // ceil(60 × 0.12) = 8
    // 反击 = ceil(40 × 1/6 × 0.8) = 6
    expect(s.enemies[0]!.hp).toBe(enemyHp - 6);
  });

  it('变化规避：dodge 让本次攻击落空并消耗状态', () => {
    const s = battle({ rng: () => 0 });
    s.party[0]!.statuses.push({ kind: 'dodge', turnsLeft: 1, magnitude: 0 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    applyEnemyStep(s, p, { correct: false, skipped: true });
    expect(s.party[0]!.hp).toBe(60);
    expect(s.party[0]!.statuses.some((x) => x.kind === 'dodge')).toBe(false);
  });

  it('袈裟护体盾：受击减伤 30%', () => {
    const s = battle({ rng: () => 0 });
    s.party[0]!.statuses.push({ kind: 'shield', turnsLeft: 1, magnitude: 0.3 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    applyEnemyStep(s, p, { correct: false, skipped: true });
    // ceil(60 × 0.12) = 8 → ×0.7 = 5.6 → ceil 6
    expect(s.party[0]!.hp).toBe(54);
  });

  it('幌金绳：敌方攻击减半 2 回合（attackDown）', () => {
    const s = battle({ rng: () => 0 });
    s.enemies[0]!.statuses.push({ kind: 'attackDown', turnsLeft: 2, magnitude: 0.5 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    applyEnemyStep(s, p, { correct: false, skipped: true });
    // ceil(60 × 0.12 × 0.5) = 4
    expect(s.party[0]!.hp).toBe(56);
  });

  it('attackUp（法天象地 ×2）与连对加成作用在比例伤害上', () => {
    const s = battle({ enemies: [enemy('e1', '妖', 600, 18, 5)] });
    addStatus(s.party[1]!, { kind: 'attackUp', turnsLeft: 1, magnitude: 1.0 });
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    // ceil(600 × 1/6 × 1 × 2) = 200
    expect(s.enemies[0]!.hp).toBe(400);
  });
});
