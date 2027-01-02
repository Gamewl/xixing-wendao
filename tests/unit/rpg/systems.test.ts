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
  type ActionIntent,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import {
  activeDivineArtsFor,
  activeItemsFor,
  activeSkillsFor,
  activeTreasures,
  DEFAULT_CATALOGS,
  executeSystemAction,
  passiveTotalsFor,
  prepareParty,
  setRuntimeCatalogs,
  spendSeeThrough,
  type SystemCatalogs,
} from '../../../src/domain/rpg/systems';
import { partyUnitsForNan } from '../../../src/domain/rpg/team';
import type { TreasureDef, TreasureStats } from '../../../src/config/gameConfig';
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

const tang = {
  id: 'tang',
  name: '唐僧',
  portraitKey: '唐僧',
  isCore: true,
  base: { hp: 60, mp: 100, atk: 12, mag: 20, def: 8, mdef: 12, spd: 60 },
  growth: { hp: 8, mp: 8, atk: 2, mag: 3, def: 1, mdef: 1, spd: 0.1 },
  basicAction: { kind: 'physical' as const, power: 1 },
};
const wukong = {
  id: 'wukong',
  name: '孙悟空',
  portraitKey: '孙悟空',
  isCore: false,
  base: { hp: 100, mp: 60, atk: 30, mag: 8, def: 12, mdef: 8, spd: 100 },
  growth: { hp: 12, mp: 5, atk: 3, mag: 1, def: 1.5, mdef: 1, spd: 0.5 },
  basicAction: { kind: 'physical' as const, power: 1 },
};

function enemy(id: string, name: string, hp: number, atk: number, def: number): UnitStats {
  return {
    id,
    name,
    portraitKey: name,
    level: 1,
    maxHp: hp,
    hp,
    mp: 0,
    maxMp: 0,
    atk,
    mag: atk,
    def,
    mdef: def,
    spd: 90,
    isCore: false,
    isEnemy: true,
    statuses: [],
    mods: emptyMods(),
  };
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

/** 仅单测：在真实目录副本上覆盖指定宝物的字段（不改真实配置/数值）。 */
function treasureCatalogs(patches: Record<string, Partial<TreasureDef>>): SystemCatalogs {
  return {
    ...DEFAULT_CATALOGS,
    treasures: DEFAULT_CATALOGS.treasures.map((treasure) => ({ ...treasure, ...(patches[treasure.id] ?? {}) })),
  };
}

const ZERO_TREASURE_STATS: TreasureStats = { atkPct: 0, defPct: 0, hpPct: 0 };

afterEach(() => {
  setRuntimeCatalogs(DEFAULT_CATALOGS);
});

describe('四大体系：目录与候选语义', () => {
  it('真实配置已全部启用（approved）；技能/装备/神通带 source.chapter，宝物带来历与原文等出处', () => {
    const all = [
      ...DEFAULT_CATALOGS.skills,
      ...DEFAULT_CATALOGS.equipment,
      ...DEFAULT_CATALOGS.treasures,
      ...DEFAULT_CATALOGS.divineArts,
    ];
    expect(all.length).toBeGreaterThanOrEqual(30);
    for (const entry of all) {
      expect(entry.source.audit).toBe('approved');
    }
    for (const entry of [...DEFAULT_CATALOGS.skills, ...DEFAULT_CATALOGS.equipment, ...DEFAULT_CATALOGS.divineArts]) {
      expect(entry.source.chapter.trim().length).toBeGreaterThan(0);
    }
    for (const treasure of DEFAULT_CATALOGS.treasures) {
      // V2.4：宝物出处改为来历/遭遇回目 + 原文等字段（不再有 chapter）
      for (const value of [
        treasure.source.originalOwner,
        treasure.source.originChapter,
        treasure.source.encounterChapter,
        treasure.source.edition,
        treasure.source.quote,
        treasure.source.appearance,
        treasure.source.originalFunction,
      ]) {
        expect(value.trim().length).toBeGreaterThan(0);
      }
    }
    expect(activeSkillsFor('sun-wukong').map((s) => s.id)).toContain('jingubang-fa');
    // issue #4：定身法等五条自神通迁入技能；主动神通只剩法天象地/三头六臂
    expect(activeSkillsFor('sun-wukong').map((s) => s.id)).toContain('dingshen-fa');
    expect(activeTreasures()).toHaveLength(18);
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
    // 兜底普攻：ATK 30 vs DEF 5 → round(30×(1−5/135))=29；不耗气
    expect(s.enemies[0]!.hp).toBe(before - 29);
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

    // hit 残留拦截（§13.1 / §13.5）：装备 passive.hitFlat 与 party/enemies 的 hit 同样被 Boot 校验拒绝。
    const legacyHit = {
      version: 1,
      equipment: [
        { ...equipmentConfig.equipment[0], passive: { ...equipmentConfig.equipment[0].passive, hitFlat: 3 } },
      ],
    };
    expect(() => validateEquipment(legacyHit as never)).toThrow(/hitFlat/);
  });
});

describe('四大体系：技能/宝物/神通/道具执行', () => {
  it('技能答对：气消耗全额，伤害 = ATK × power × (1−r物)', () => {
    const s = battle();
    s.qi = 60;
    const before = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'jingubang-fa' }, true);
    expect(s.qi).toBe(40); // 60 + 20 − 40
    // round(30 × 1.3 × (1 − 5/135)) = 38
    expect(s.enemies[0]!.hp).toBe(before - 38);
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

  it('宝物：答对强控（定身跳回合）并消耗次数；次数尽后无效', () => {
    const s = battle();
    s.treasureLoadout = ['jingang-zhuo'];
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

  it('宝物答错也消耗一次使用次数且不生效', () => {
    const s = battle();
    s.treasureLoadout = ['zijin-honghulu'];
    const before = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'zijin-honghulu' }, false);
    expect(s.artifactUses['zijin-honghulu']).toBe(1);
    expect(s.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(false);
    expect(s.enemies[0]!.statuses).toEqual([]);
    expect(s.enemies[0]!.hp).toBe(before);
    expect(s.events.some((e) => e.type === 'miss' && e.text?.includes('落空，消耗一次使用次数'))).toBe(true);
  });

  it('宝物次数用尽：提示且不生效', () => {
    const s = battle();
    s.treasureLoadout = ['jingang-zhuo'];
    s.artifactUses['jingang-zhuo'] = 1;
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'jingang-zhuo' }, true);
    expect(s.artifactUses['jingang-zhuo']).toBe(1);
    expect(s.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(false);
    expect(s.events.some((e) => e.text?.includes('次数已尽'))).toBe(true);
  });

  it('神通答错被打断：按普攻处理（落空遭反击），反击 = 敌 ATK × 0.6 × (1−r物)', () => {
    const s = battle();
    s.qi = 100;
    const before = s.party[1]!.hp;
    // issue #4：dingshen-fa 已迁入技能（答错不遭反击）；神通失败规则用留存的三头六臂验证
    resolvePartyAction(s, { kind: 'divine', actorId: 'wukong', targetId: 'e1', entryId: 'santou-liubi' }, false);
    // 反击 = round(18 × 0.6 × (1 − 12/142)) = 10（属性公式）
    expect(s.party[1]!.hp).toBe(before - 10);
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
  it('prepareParty 聚合装备被动：金箍棒/龙宫防具/金冠/步云履/锡杖/袈裟/钵盂', () => {
    const units = partyUnitsForNan(16, 1);
    const prepared = prepareParty(units);
    const w = prepared.units.find((u) => u.id === 'sun-wukong')!;
    expect(w.atk).toBe(46); // 36 + 10
    expect(w.def).toBe(14); // 8 + 6
    expect(w.maxHp).toBe(108); // round(96 × 1.12)
    expect(w.spd).toBe(124); // 118 + 6
    expect(w.mods.comboDamagePct).toBeCloseTo(0.15);
    expect(w.mods.elementReduce['fire']).toBeCloseTo(0.5);
    const tangUnit = prepared.units.find((u) => u.id === 'tang-sanzang')!;
    expect(tangUnit.maxMp).toBe(150); // 130 + 20
    expect(tangUnit.mp).toBe(150);
    expect(tangUnit.mag).toBe(32); // 26 + 6
    expect(tangUnit.mdef).toBe(20); // 16 + 4
    expect(tangUnit.mods.mpRegenPct).toBeCloseTo(0.08);
    expect(tangUnit.mods.qiRegenPct).toBe(0);
    expect(prepared.deathSaves.some((d) => d.holderId === 'tang-sanzang' && d.entryId === 'jinlan-jiasha')).toBe(true);
    expect(prepared.seeThrough).toEqual({ usesLeft: 3, maxPerBattle: 3 });
  });

  it('候选副本：prepareParty 不注入任何被动', () => {
    const units = partyUnitsForNan(16, 1);
    const prepared = prepareParty(units, candidateCatalogs());
    expect(prepared.deathSaves).toHaveLength(0);
    expect(prepared.seeThrough.usesLeft).toBe(0);
    const w = prepared.units.find((u) => u.id === 'sun-wukong')!;
    expect(w.atk).toBe(36);
    expect(w.spd).toBe(118);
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

  it('锡杖回气（P1 过渡）：敌方回合结束后队伍回气 8%（mpRegenPct）', () => {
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
    expect(s.qi).toBe(8); // ceil(100 × 0.08)
  });
});

describe('被动 loadout 与来源归因（仅元数据）', () => {
  it('prepareParty 返回完整 18 条 loadout（entryId/holderId/group）', () => {
    const prepared = prepareParty(partyUnitsForNan(17, 1));
    expect(prepared.passiveLoadout).toHaveLength(18);
    expect(
      prepared.passiveLoadout.map((entry) => `${entry.entryId}|${entry.holderId}|${entry.group}`),
    ).toEqual([
      'jiuhuan-xizhang|tang-sanzang|equipment',
      'jinlan-jiasha|tang-sanzang|equipment',
      'zijin-boyu|tang-sanzang|equipment',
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
    expect(new Set(prepared.passiveLoadout.map((entry) => entry.entryId)).size).toBe(18);
    // 候选目录不应进入 loadout
    expect(prepareParty(partyUnitsForNan(17, 1), candidateCatalogs()).passiveLoadout).toHaveLength(0);
  });

  it('passiveSources 按持有人记录新属性/元素/连对/回蓝等来源', () => {
    const prepared = prepareParty(partyUnitsForNan(17, 1));
    const wukong = prepared.passiveSources['sun-wukong']!;
    expect(wukong.atkFlat).toEqual([{ entryId: 'jingubang', value: 10 }]);
    expect(wukong.defFlat).toEqual([{ entryId: 'suozi-huangjinjia', value: 6 }]);
    expect(wukong.spdFlat).toEqual([{ entryId: 'ousi-buyunlv', value: 6 }]);
    expect(wukong.hpPct).toEqual([{ entryId: 'fengchi-zijinguan', value: 0.12 }]);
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
    expect(tang.magFlat).toEqual([{ entryId: 'jiuhuan-xizhang', value: 6 }]);
    expect(tang.mdefFlat).toEqual([{ entryId: 'jinlan-jiasha', value: 4 }]);
    expect(tang.mpFlat).toEqual([{ entryId: 'zijin-boyu', value: 20 }]);
    expect(tang.mpRegenPct).toEqual([{ entryId: 'jiuhuan-xizhang', value: 0.08 }]);
    expect(tang.qiRegenPct).toEqual([]);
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
    // 悟空挡伤：round(18 × (1 − 12/142)) = 16
    expect(s.party[1]!.hp).toBe(84);
  });

  it('受击反击（倒打一耙）：按攻击者 ATK 物理公式反击', () => {
    const s = battle({ rng: () => 0 });
    s.party[0]!.statuses.push({ kind: 'counter', turnsLeft: 2, magnitude: 0.8 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    const enemyHp = s.enemies[0]!.hp;
    applyEnemyStep(s, p, { correct: false, skipped: true });
    expect(s.party[0]!.hp).toBe(43); // round(18 × (1 − 8/138)) = 17
    // 反击 round(12 × 0.8 × (1 − 5/135)) = 9
    expect(s.enemies[0]!.hp).toBe(enemyHp - 9);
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
    // raw = round(18 × (1 − 8/138)) = 17 → ceil(17 × 0.7) = 12
    expect(s.party[0]!.hp).toBe(48);
  });

  it('幌金绳：敌方攻击减半 2 回合（attackDown 作用于敌方 ATK）', () => {
    const s = battle({ rng: () => 0 });
    s.enemies[0]!.statuses.push({ kind: 'attackDown', turnsLeft: 2, magnitude: 0.5 });
    s.phase = 'enemy';
    s.enemyQueue = [0];
    const p = beginEnemyStep(s)!;
    applyEnemyStep(s, p, { correct: false, skipped: true });
    // 敌 ATK 18×0.5=9 → round(9 × (1 − 8/138)) = 8
    expect(s.party[0]!.hp).toBe(52);
  });

  it('attackUp（法天象地 ×2）作用在属性伤害上', () => {
    const s = battle({ enemies: [enemy('e1', '妖', 600, 18, 5)] });
    addStatus(s.party[1]!, { kind: 'attackUp', turnsLeft: 1, magnitude: 1.0 });
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    // ATK 30×2=60 → round(60 × (1 − 5/135)) = 58
    expect(s.enemies[0]!.hp).toBe(600 - 58);
  });
});

describe('V2.4 宝物：prepareParty 携带与属性', () => {
  it('携带三件宝物：装备/被动全部应用后再按 ×(1+合计) 四舍五入，hp 同步增量；返回 treasureLoadout/treasureStats', () => {
    const cats = treasureCatalogs({
      'jingang-zhuo': { stats: { atkPct: 0.05, defPct: 0.02, hpPct: 0.04 } },
      'bajiao-shan': { stats: { atkPct: 0.04, defPct: 0.03, hpPct: 0.04 } },
      'zijin-honghulu': { stats: { atkPct: 0.03, defPct: 0.01, hpPct: 0.02 } },
    });
    const units = partyUnitsForNan(16, 1);
    // 让悟空带伤入场：验证宝物 maxHp 增量只加增量，不清空/重置当前气血。
    units.find((u) => u.id === 'sun-wukong')!.hp = 50;
    const snapshot = JSON.parse(JSON.stringify(units)) as UnitStats[];

    const prepared = prepareParty(units, cats, {
      loadout: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'],
      owned: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'],
    });

    expect(prepared.treasureLoadout).toEqual(['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu']);
    expect(prepared.treasureStats.atkPct).toBeCloseTo(0.12, 6);
    expect(prepared.treasureStats.defPct).toBeCloseTo(0.06, 6);
    expect(prepared.treasureStats.hpPct).toBeCloseTo(0.1, 6);

    // 悟空装备后：atk 36+10=46，def 8+6=14，maxHp 96×1.12=108，hp 50+12=62。
    // 宝物后：atk round(46×1.12)=round(51.52)=52；若先乘宝物再加装备会得 round(36×1.12)+10=50。
    // def round(14×1.06)=round(14.84)=15；maxHp round(108×1.10)=round(118.8)=119（若与装备 hpPct 相加会得 118）。
    // hp = 62 + (119−108) = 73。
    const wukong = prepared.units.find((u) => u.id === 'sun-wukong')!;
    expect(wukong.atk).toBe(52);
    expect(wukong.def).toBe(15);
    expect(wukong.maxHp).toBe(119);
    expect(wukong.hp).toBe(73);

    // 全队每人：唐僧 round(8×1.12)=9、round(8×1.06)=8、round(85×1.10)=round(93.5)=94；
    // 白龙马 round(16×1.12)=round(17.92)=18、round(9×1.06)=round(9.54)=10、round(80×1.10)=88；
    // 八戒 round(24×1.12)=round(26.88)=27、round(18×1.06)=round(19.08)=19、round(140×1.10)=154。
    const tangUnit = prepared.units.find((u) => u.id === 'tang-sanzang')!;
    expect(tangUnit.atk).toBe(9);
    expect(tangUnit.def).toBe(8);
    expect(tangUnit.maxHp).toBe(94);
    expect(tangUnit.hp).toBe(94);
    const bailongma = prepared.units.find((u) => u.id === 'bailongma')!;
    expect(bailongma.atk).toBe(18);
    expect(bailongma.def).toBe(10);
    expect(bailongma.maxHp).toBe(88);
    expect(bailongma.hp).toBe(88);
    const bajie = prepared.units.find((u) => u.id === 'zhu-bajie')!;
    expect(bajie.atk).toBe(27);
    expect(bajie.def).toBe(19);
    expect(bajie.maxHp).toBe(154);
    expect(bajie.hp).toBe(154);
    for (const unit of prepared.units) {
      expect(unit.hp).toBeLessThanOrEqual(unit.maxHp);
    }

    // 不改原单位对象；其他体系元数据不受宝物影响。
    expect(units).toEqual(snapshot);
    expect(prepared.deathSaves.some((d) => d.holderId === 'tang-sanzang' && d.entryId === 'jinlan-jiasha')).toBe(true);
    expect(prepared.seeThrough).toEqual({ usesLeft: 3, maxPerBattle: 3 });
    // 第 16 难尚未收沙僧：唐僧 3（含紫金钵盂）+ 悟空 11（4 装备 + 定风丹/紧箍儿 + 5 被动神通）+ 八戒 2 = 16 条被动（与宝物无关）。
    expect(prepared.passiveLoadout).toHaveLength(16);
  });

  it('单件属性超过 8% 按 8% 封顶；三件合计超过 20% 按 20% 封顶', () => {
    // 单件：atk 12%、def 9% 超出单件上限，hp 8% 恰好到顶 → 均按 8% 计。
    const single = treasureCatalogs({
      'jingang-zhuo': { stats: { atkPct: 0.12, defPct: 0.09, hpPct: 0.08 } },
    });
    const p1 = prepareParty(partyUnitsForNan(16, 1), single, {
      loadout: ['jingang-zhuo'],
      owned: ['jingang-zhuo'],
    });
    expect(p1.treasureStats.atkPct).toBeCloseTo(0.08, 6);
    expect(p1.treasureStats.defPct).toBeCloseTo(0.08, 6);
    expect(p1.treasureStats.hpPct).toBeCloseTo(0.08, 6);
    const w1 = p1.units.find((u) => u.id === 'sun-wukong')!;
    expect(w1.atk).toBe(50); // round(46×1.08)=round(49.68)
    expect(w1.def).toBe(15); // round(14×1.08)=round(15.12)
    expect(w1.maxHp).toBe(117); // round(108×1.08)=round(116.64)
    expect(w1.hp).toBe(117);

    // 三件各 8%：原始合计 24% → 每项封顶 20%。
    const capped = treasureCatalogs({
      'jingang-zhuo': { stats: { atkPct: 0.08, defPct: 0.08, hpPct: 0.08 } },
      'bajiao-shan': { stats: { atkPct: 0.08, defPct: 0.08, hpPct: 0.08 } },
      'zijin-honghulu': { stats: { atkPct: 0.08, defPct: 0.08, hpPct: 0.08 } },
    });
    const p2 = prepareParty(partyUnitsForNan(16, 1), capped, {
      loadout: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'],
      owned: ['jingang-zhuo', 'bajiao-shan', 'zijin-honghulu'],
    });
    expect(p2.treasureStats.atkPct).toBeCloseTo(0.2, 6);
    expect(p2.treasureStats.defPct).toBeCloseTo(0.2, 6);
    expect(p2.treasureStats.hpPct).toBeCloseTo(0.2, 6);
    const w2 = p2.units.find((u) => u.id === 'sun-wukong')!;
    expect(w2.atk).toBe(55); // round(46×1.2)=round(55.2)
    expect(w2.def).toBe(17); // round(14×1.2)=round(16.8)
    expect(w2.maxHp).toBe(130); // round(108×1.2)=round(129.6)
    expect(w2.hp).toBe(130);
  });

  it('携带清洗：未拥有/未知/未批准/重复 id 被过滤；owned 缺省时把 loadout 中 approved 项视为拥有', () => {
    const cats = treasureCatalogs({
      'jingang-zhuo': { stats: { atkPct: 0.05, defPct: 0.02, hpPct: 0.04 } },
      'bajiao-shan': { stats: { atkPct: 0.04, defPct: 0.03, hpPct: 0.04 } },
    });

    // 只拥有金刚琢：葫芦未拥有、fake 不存在、重复 id、巴蕉扇未拥有 → 仅金刚琢生效。
    const p1 = prepareParty(partyUnitsForNan(16, 1), cats, {
      loadout: ['jingang-zhuo', 'zijin-honghulu', 'fake-treasure', 'jingang-zhuo', 'bajiao-shan', null],
      owned: ['jingang-zhuo'],
    });
    expect(p1.treasureLoadout).toEqual(['jingang-zhuo']);
    expect(p1.treasureStats.atkPct).toBeCloseTo(0.05, 6);
    expect(p1.treasureStats.defPct).toBeCloseTo(0.02, 6);
    expect(p1.treasureStats.hpPct).toBeCloseTo(0.04, 6);
    const w1 = p1.units.find((u) => u.id === 'sun-wukong')!;
    expect(w1.atk).toBe(48); // round(46×1.05)=round(48.3)；若未拥有/未知项泄漏，数值会变
    expect(w1.maxHp).toBe(112); // round(108×1.04)=round(112.32)

    // owned 缺省：loadout 中 approved 条目视为拥有，按槽位顺序叠加；重复项去重。
    const p2 = prepareParty(partyUnitsForNan(16, 1), cats, {
      loadout: ['bajiao-shan', null, 'jingang-zhuo', 'bajiao-shan'],
    });
    expect(p2.treasureLoadout).toEqual(['bajiao-shan', 'jingang-zhuo']);
    expect(p2.treasureStats.atkPct).toBeCloseTo(0.09, 6);
    expect(p2.treasureStats.defPct).toBeCloseTo(0.05, 6);
    expect(p2.treasureStats.hpPct).toBeCloseTo(0.08, 6);
    const w2 = p2.units.find((u) => u.id === 'sun-wukong')!;
    expect(w2.atk).toBe(50); // round(46×1.09)=round(50.14)
    expect(w2.def).toBe(15); // round(14×1.05)=round(14.7)
    expect(w2.maxHp).toBe(117); // round(108×1.08)=round(116.64)
    expect(w2.hp).toBe(117);

    // 候选目录（全部 candidate）：即使 loadout/owned 有 id 也不携带、不生效。
    const candidate = prepareParty(partyUnitsForNan(16, 1), candidateCatalogs(), {
      loadout: ['jingang-zhuo', 'bajiao-shan', null],
      owned: ['jingang-zhuo', 'bajiao-shan'],
    });
    expect(candidate.treasureLoadout).toEqual([]);
    expect(candidate.treasureStats).toEqual(ZERO_TREASURE_STATS);
    const baseline = prepareParty(partyUnitsForNan(16, 1), candidateCatalogs());
    const shape = (units: UnitStats[]) => units.map((u) => [u.id, u.atk, u.def, u.maxHp, u.hp]);
    expect(shape(candidate.units)).toEqual(shape(baseline.units));
  });

  it('旧调用 prepareParty(units) 不回归：不携带宝物、stats 为零值、单位数值与元数据不变', () => {
    const units = partyUnitsForNan(17, 1);
    const prepared = prepareParty(units);
    expect(prepared.treasureLoadout).toEqual([]);
    expect(prepared.treasureStats).toEqual(ZERO_TREASURE_STATS);
    const w = prepared.units.find((u) => u.id === 'sun-wukong')!;
    expect(w.atk).toBe(46);
    expect(w.def).toBe(14);
    expect(w.maxHp).toBe(108);
    expect(w.hp).toBe(108);
    // 五人齐：3 + 11 + 2 + 2 + 0 = 18（与宝物无关）
    expect(prepared.passiveLoadout).toHaveLength(18);
    expect(prepared.deathSaves).toHaveLength(1);

    // 传空 loadout / 空 owned 也不改变数值。
    const empty = prepareParty(units, undefined, { loadout: [null, null, null], owned: [] });
    expect(empty.treasureLoadout).toEqual([]);
    expect(empty.treasureStats).toEqual(ZERO_TREASURE_STATS);
    const shape = (list: UnitStats[]) => list.map((u) => [u.id, u.atk, u.def, u.maxHp, u.hp]);
    expect(shape(empty.units)).toEqual(shape(prepared.units));
  });
});

describe('V2.4 宝物：executeSystemAction 携带执行与领域兜底', () => {
  it('真实宝物答对：紫金红葫芦 control 定身目标并消耗一次次数（照常记判定/连对）', () => {
    const s = battle();
    s.treasureLoadout = ['zijin-honghulu'];
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'zijin-honghulu' }, true);
    expect(s.artifactUses['zijin-honghulu']).toBe(1);
    expect(s.enemies[0]!.statuses).toEqual([{ kind: 'stun', turnsLeft: 1, magnitude: 0.3 }]);
    expect(s.combo).toBe(1);
    expect(s.judgments).toEqual({ correct: 1, total: 1 });
  });

  it('真实宝物答对：火尖枪 fire damage + extraEffects 灼烧（burn 12×2 回合）正常生效并在敌方回合结算', () => {
    const s = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 600, 18, 5)] });
    s.treasureLoadout = ['huojian-qiang'];
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'huojian-qiang' }, true);
    // 火尖枪：物理 damage power 1.4 fire；ATK 30 × 1.4 × (1 − 5/135) = round(40.44) = 40。
    expect(s.enemies[0]!.hp).toBe(560);
    expect(s.events.some((e) => e.type === 'damage' && e.element === 'fire' && e.amount === 40)).toBe(true);
    expect(s.enemies[0]!.statuses.find((x) => x.kind === 'burn')).toEqual({ kind: 'burn', turnsLeft: 2, magnitude: 12 });
    expect(s.phase).toBe('enemy');
    const pending = beginEnemyStep(s)!;
    expect(pending.enemyId).toBe('e1');
    applyEnemyStep(s, pending, { correct: false, skipped: true });
    // 敌方回合结束：灼烧结算 12 点（cause=burn），560 − 12 = 548。
    expect(s.enemies[0]!.hp).toBe(548);
    expect(s.events.some((e) => e.type === 'damage' && e.cause === 'burn' && e.amount === 12)).toBe(true);
    expect(s.phase).toBe('party');
  });

  it('真实宝物答对：蟠龙拐杖 damage + extraEffects guard（打击并追加护法姿态）', () => {
    const s = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 600, 18, 5)] });
    s.treasureLoadout = ['panlong-guaizhang'];
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'panlong-guaizhang' }, true);
    // 蟠龙拐杖：物理 damage power 1.3；ATK 30 × 1.3 × (1 − 5/135) = round(37.56) = 38。
    expect(s.enemies[0]!.hp).toBe(562);
    expect(s.party[0]!.statuses).toEqual([{ kind: 'guard', turnsLeft: 2, magnitude: 0 }]);
    expect(s.artifactUses['panlong-guaizhang']).toBe(1);
  });

  it('真实宝物答对：阴阳二气瓶 control stun + extraEffects damage fire（强控与伤害两条效果都生效）', () => {
    const s = battle({ enemies: [enemy('e1', '妖', 600, 18, 5)] });
    s.treasureLoadout = ['yinyang-erqi-ping'];
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'yinyang-erqi-ping' }, true);
    // 阴阳二气瓶：control stun 2 回合 + extra damage power 1.2 fire；
    // 物理：ATK 30 × 1.2 × (1 − 5/135) = round(34.67) = 35。
    expect(s.enemies[0]!.hp).toBe(565);
    expect(s.enemies[0]!.statuses).toEqual([{ kind: 'stun', turnsLeft: 2, magnitude: 0.3 }]);
    expect(s.events.some((e) => e.type === 'damage' && e.element === 'fire' && e.amount === 35)).toBe(true);
  });

  it('携带宝物答对：revive 拉起倒地队友（合成宝物效果，验证主动效果走现有引擎）', () => {
    // 当前真实目录没有 revive 类宝物；用合成条目验证「携带 + 答对」可驱动现有引擎的 revive 效果。
    const reviveTreasure: TreasureDef = {
      ...DEFAULT_CATALOGS.treasures.find((t) => t.id === 'zhaoyao-jing')!,
      id: 'test-revive-treasure',
      name: '测试回生宝物',
      usesPerBattle: 1,
      effect: { kind: 'revive', healPct: 0.5 },
      extraEffects: [],
    };
    setRuntimeCatalogs({ ...DEFAULT_CATALOGS, treasures: [...DEFAULT_CATALOGS.treasures, reviveTreasure] });
    const s = battle();
    s.party[0]!.hp = 0; // 唐僧倒地
    s.treasureLoadout = ['test-revive-treasure'];
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: null, entryId: 'test-revive-treasure' }, true);
    expect(s.party[0]!.hp).toBe(30); // ceil(60 × 0.5)
    expect(s.events.some((e) => e.type === 'heal' && e.revive === true && e.targetId === 'tang')).toBe(true);
    expect(s.artifactUses['test-revive-treasure']).toBe(1);
    expect(s.result).toBeNull();
  });

  it('未携带的宝物：resolvePartyAction 按无效行动处理，不记判定/连对、不耗次数、不触发效果，仍消耗本回合', () => {
    const s = battle();
    s.combo = 2;
    s.maxCombo = 2;
    const tangHp = s.party[0]!.hp;
    const enemyHp = s.enemies[0]!.hp;
    // 巴蕉扇是真实 approved 宝物，但不在本场携带列表。
    resolvePartyAction(s, { kind: 'artifact', actorId: 'tang', targetId: 'e1', entryId: 'bajiao-shan' }, true);
    expect(s.events.some((e) => e.type === 'info' && e.text === '未携带该宝物，行动无效')).toBe(true);
    expect(s.judgments).toEqual({ correct: 0, total: 0 });
    expect(s.combo).toBe(2);
    expect(s.maxCombo).toBe(2);
    expect(s.qi).toBe(0);
    expect(s.artifactUses).toEqual({});
    expect(s.party[0]!.hp).toBe(tangHp);
    expect(s.enemies[0]!.hp).toBe(enemyHp);
    expect(s.enemies[0]!.statuses).toEqual([]);
    expect(s.phase).toBe('party');
    expect(s.actedPartyIds.has('tang')).toBe(true);
    expect(s.activePartyIndex).toBe(1); // 轮到悟空
    expect(s.events.some((e) => e.type === 'action-start')).toBe(false);
  });

  it('伪造/缺失 entryId：答错也不触发反击、不清空连对，仍消耗本回合', () => {
    const forged = battle();
    forged.combo = 1;
    forged.maxCombo = 1;
    const tangHp = forged.party[0]!.hp;
    resolvePartyAction(forged, { kind: 'artifact', actorId: 'tang', targetId: 'e1', entryId: 'fake-treasure' }, false);
    expect(forged.events.some((e) => e.type === 'info' && e.text === '未携带该宝物，行动无效')).toBe(true);
    expect(forged.party[0]!.hp).toBe(tangHp); // 不触发反击伤害
    expect(forged.combo).toBe(1); // 不因答错清零
    expect(forged.judgments).toEqual({ correct: 0, total: 0 });
    expect(forged.enemies[0]!.hp).toBe(40);
    expect(forged.activePartyIndex).toBe(1);

    const missing = battle();
    resolvePartyAction(missing, { kind: 'artifact', actorId: 'tang', targetId: 'e1' }, true);
    expect(missing.events.some((e) => e.type === 'info' && e.text === '未携带该宝物，行动无效')).toBe(true);
    expect(missing.judgments).toEqual({ correct: 0, total: 0 });
    expect(missing.artifactUses).toEqual({});
    expect(missing.activePartyIndex).toBe(1);
  });

  it('executeSystemAction 领域兜底：未携带/未知/缺 entryId 返回 true、提示且不耗次数、不生效', () => {
    const s = battle();
    s.treasureLoadout = ['jingang-zhuo'];
    const enemyHp = s.enemies[0]!.hp;
    const intents: ActionIntent[] = [
      { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'bajiao-shan' },
      { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'fake-treasure' },
      { kind: 'artifact', actorId: 'wukong', targetId: 'e1' },
    ];
    for (const intent of intents) {
      expect(executeSystemAction(s, intent, true)).toBe(true);
    }
    expect(s.events.filter((e) => e.text === '未携带该宝物，行动无效')).toHaveLength(3);
    expect(s.artifactUses).toEqual({});
    expect(s.enemies[0]!.hp).toBe(enemyHp);
    expect(s.enemies[0]!.statuses).toEqual([]);
    expect(s.judgments).toEqual({ correct: 0, total: 0 });
  });

  it('已携带但目录未批准/不存在：executeSystemAction 同样拒绝，不回落普攻', () => {
    const s = battle();
    s.treasureLoadout = ['jingang-zhuo'];
    const enemyHp = s.enemies[0]!.hp;
    const handled = executeSystemAction(
      s,
      { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'jingang-zhuo' },
      true,
      candidateCatalogs(),
    );
    expect(handled).toBe(true);
    expect(s.events.some((e) => e.type === 'info' && e.text === '未携带该宝物，行动无效')).toBe(true);
    expect(s.artifactUses).toEqual({});
    expect(s.enemies[0]!.hp).toBe(enemyHp);
    expect(s.enemies[0]!.statuses).toEqual([]);
    expect(s.events.some((e) => e.type === 'hit' || e.type === 'damage')).toBe(false);
  });

  it('次数逐场重置：新 state 的 artifactUses 为空，同一宝物可再次使用', () => {
    const s1 = battle();
    s1.treasureLoadout = ['jingang-zhuo'];
    resolvePartyAction(s1, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'jingang-zhuo' }, true);
    expect(s1.artifactUses['jingang-zhuo']).toBe(1);
    expect(s1.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(true);

    const s2 = battle();
    expect(s2.artifactUses).toEqual({});
    s2.treasureLoadout = ['jingang-zhuo'];
    resolvePartyAction(s2, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'jingang-zhuo' }, true);
    expect(s2.artifactUses['jingang-zhuo']).toBe(1);
    expect(s2.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(true);
  });

  it('未携带宝物无效行动不改变其他体系：后续技能照常耗气/造成伤害', () => {
    const s = battle();
    s.qi = 60;
    // 未携带金刚琢：无效行动只提示并推进回合。
    resolvePartyAction(s, { kind: 'artifact', actorId: 'tang', targetId: 'e1', entryId: 'jingang-zhuo' }, true);
    expect(s.events.some((e) => e.type === 'info' && e.text === '未携带该宝物，行动无效')).toBe(true);
    expect(s.combo).toBe(0);
    expect(s.qi).toBe(60);
    expect(s.activePartyIndex).toBe(1);
    const enemyHp = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'jingubang-fa' }, true);
    expect(s.qi).toBe(40); // 60 + 20 − 40
    // 如意金箍棒法 power 1.3：ATK 30 × 1.3 × (1 − 5/135) = round(37.56) = 38
    expect(s.enemies[0]!.hp).toBe(enemyHp - 38);
    expect(s.combo).toBe(1);
  });
});

describe('V2.4.1 附加效果表现归因：fromExtraEffect 仅标记 extraEffects 的伤害事件', () => {
  it('火尖枪：主伤害事件无 fromExtraEffect（字段不出现）；附加灼烧只加状态、不新增 damage 事件', () => {
    const s = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 600, 18, 5)] });
    s.treasureLoadout = ['huojian-qiang'];
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'huojian-qiang' }, true);
    const damages = s.events.filter((e) => e.type === 'damage');
    expect(damages).toHaveLength(1);
    expect(damages[0]!.fromExtraEffect).toBeUndefined();
    expect('fromExtraEffect' in damages[0]!).toBe(false);
    expect(damages[0]).toMatchObject({ targetId: 'e1', element: 'fire', amount: 40 });
    // 灼烧为 status 类附加效果：不新增 damage 事件（敌方回合 tickStatuses 时才结算）。
    expect(s.enemies[0]!.statuses.find((x) => x.kind === 'burn')).toEqual({ kind: 'burn', turnsLeft: 2, magnitude: 12 });
    expect(s.enemies[0]!.hp).toBe(560);
  });

  it('阴阳二气瓶：主效果控制不产伤害；附加火伤事件 fromExtraEffect===true、element=fire、amount 不变', () => {
    const s = battle({ enemies: [enemy('e1', '妖', 600, 18, 5)] });
    s.treasureLoadout = ['yinyang-erqi-ping'];
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'yinyang-erqi-ping' }, true);
    const damages = s.events.filter((e) => e.type === 'damage');
    // 物理伤害 power 1.2：ATK 30 × 1.2 × (1 − 5/135) = round(34.67) = 35。
    expect(damages).toHaveLength(1);
    expect(damages[0]).toMatchObject({ targetId: 'e1', amount: 35, element: 'fire', fromExtraEffect: true });
    expect(damages.some((e) => e.fromExtraEffect !== true)).toBe(false);
    // 规则结果不变：气血 600−35=565、眩晕 2 回合照常生效。
    expect(s.enemies[0]!.hp).toBe(565);
    expect(s.enemies[0]!.statuses).toEqual([{ kind: 'stun', turnsLeft: 2, magnitude: 0.3 }]);
    expect(s.events.some((e) => e.type === 'ko')).toBe(false);
  });

  it('蟠龙拐杖：主伤害无 fromExtraEffect；附加护法为状态、不产生额外 damage 事件', () => {
    const s = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 600, 18, 5)] });
    s.treasureLoadout = ['panlong-guaizhang'];
    resolvePartyAction(s, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'panlong-guaizhang' }, true);
    const damages = s.events.filter((e) => e.type === 'damage');
    expect(damages).toHaveLength(1);
    expect(damages[0]!.fromExtraEffect).toBeUndefined();
    expect(damages[0]).toMatchObject({ targetId: 'e1', amount: 38 });
    expect(s.party[0]!.statuses).toEqual([{ kind: 'guard', turnsLeft: 2, magnitude: 0 }]);
    expect(s.party[0]!.hp).toBe(s.party[0]!.maxHp);
  });

  it('既有调用方不传 meta：普攻/技能/宝物的主效果伤害事件均保持原样（不带 fromExtraEffect 字段）', () => {
    const attack = battle();
    resolvePartyAction(attack, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    const attackDamage = attack.events.find((e) => e.type === 'damage')!;
    expect(attackDamage.fromExtraEffect).toBeUndefined();
    expect('fromExtraEffect' in attackDamage).toBe(false);

    const skill = battle();
    skill.qi = 60;
    resolvePartyAction(skill, { kind: 'skill', actorId: 'wukong', targetId: 'e1', entryId: 'jingubang-fa' }, true);
    const skillDamage = skill.events.find((e) => e.type === 'damage')!;
    expect(skillDamage.fromExtraEffect).toBeUndefined();
    expect(skillDamage.amount).toBeGreaterThan(0);

    const plainTreasure = battle();
    plainTreasure.treasureLoadout = ['zijin-honghulu'];
    resolvePartyAction(plainTreasure, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'zijin-honghulu' }, true);
    // 紫金红葫芦无 extraEffects：控制效果不产伤害事件。
    expect(plainTreasure.events.some((e) => e.type === 'damage')).toBe(false);
    expect(plainTreasure.enemies[0]!.statuses).toEqual([{ kind: 'stun', turnsLeft: 1, magnitude: 0.3 }]);
  });
});
