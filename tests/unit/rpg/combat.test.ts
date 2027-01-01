import { describe, expect, it } from 'vitest';
import {
  applyEnemyStep,
  beginEnemyStep,
  comboMultiplier,
  computeEvaluation,
  createCombat,
  qiGainFor,
  resolvePartyAction,
  rhythmicDamage,
  scaleEnemyForDifficulty,
  statsForLevel,
  emptyMods,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import { partyForNan, partyUnitsForNan, teamLevelFromExp } from '../../../src/domain/rpg/team';
import { createBattlePool } from '../../../src/domain/rpg/questionPools';
import { loadQuestionBank } from '../../../src/data/questionBank';
import { prepareParty } from '../../../src/domain/rpg/systems';

function enemy(id: string, name: string, hp: number, atk: number, def: number, isCore = false): UnitStats {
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
    isCore,
    isEnemy: true,
    statuses: [],
    mods: emptyMods(),
  };
}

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

function battle(over: { party?: UnitStats[]; enemies?: UnitStats[]; roundsFactor?: number } = {}): CombatState {
  return createCombat({
    nan: 8,
    difficulty: '基础',
    party: over.party ?? [statsForLevel(tang, 1), statsForLevel(wukong, 1)],
    enemies: over.enemies ?? [enemy('e1', '虎先锋', 40, 18, 5)],
    rng: () => 0.5,
    roundsFactor: over.roundsFactor,
  });
}

describe('属性公式伤害与连对倍率（issue #5 P1）', () => {
  it('系数：命中 1.0、连对 2/3/4+ 依次 1.25/1.5/2.0；落空 0', () => {
    expect(comboMultiplier(1)).toBe(1);
    expect(comboMultiplier(2)).toBe(1.25);
    expect(comboMultiplier(3)).toBe(1.5);
    expect(comboMultiplier(4)).toBe(2);
    expect(comboMultiplier(10)).toBe(2);
    expect(comboMultiplier(0)).toBe(0);
  });

  it('答对伤害 = ATK × power × 连对 × (1−r物)：受攻击/防御数值影响', () => {
    const state = battle();
    resolvePartyAction(state, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    const e = state.enemies[0]!;
    // 悟空 Lv1 ATK 30；目标 DEF 5、K(1)=130 → r=5/135；round(30×(1−5/135))=29
    expect(e.hp).toBe(40 - 29);
    expect(state.combo).toBe(1);
    expect(state.qi).toBe(20);
    // 同一目标不同连对系数（目标血量不参与伤害公式）
    const target = enemy('x', 'X', 3000, 0, 5);
    expect(rhythmicDamage(state, state.party[1]!, target, 1, 1)).toBe(29);
    expect(rhythmicDamage(state, state.party[1]!, target, 1, 1.25)).toBe(36);
    expect(rhythmicDamage(state, state.party[1]!, target, 1, 1.5)).toBe(43);
    expect(rhythmicDamage(state, state.party[1]!, target, 1, 2)).toBe(58);
    // 更高防御 → 更低伤害；更高攻击 → 更高伤害
    const highDef = enemy('d', 'D', 3000, 0, 100);
    expect(rhythmicDamage(state, state.party[1]!, highDef, 1, 1)).toBeLessThan(29);
    const strong = { ...state.party[1]!, atk: 60 };
    expect(rhythmicDamage(state, strong, target, 1, 1)).toBeGreaterThan(29);
  });

  it('3 回合全对可击杀：单人/双人队按属性公式结算', () => {
    const solo = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 90, 0, 0)] });
    for (let i = 0; i < 3; i += 1) {
      resolvePartyAction(solo, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
      if (solo.phase === 'enemy' && !solo.result) {
        const p = beginEnemyStep(solo);
        if (p) applyEnemyStep(solo, p, { correct: false, skipped: true });
      }
    }
    expect(solo.result).toBe('victory');
    const dmg = solo.events.filter((e) => e.type === 'damage' && e.targetId === 'e1').map((e) => e.amount);
    expect(dmg).toEqual([30, 38, 45]); // ATK 30 × 连对 1.0 / 1.25 / 1.5，DEF 0

    const duo = battle({ enemies: [enemy('e1', '妖', 140, 0, 0)] });
    let guard = 0;
    while (!duo.result && guard++ < 12) {
      if (duo.phase === 'party') {
        const actor = duo.party[duo.activePartyIndex]!;
        resolvePartyAction(duo, { kind: 'attack', actorId: actor.id, targetId: 'e1' }, true);
      } else if (duo.phase === 'enemy') {
        const p = beginEnemyStep(duo);
        if (p) applyEnemyStep(duo, p, { correct: false, skipped: true });
      }
    }
    expect(duo.result).toBe('victory');
    expect(duo.round).toBeLessThanOrEqual(3);
  });

  it('答错落空并遭反击：反击 = 敌将 ATK × 0.6 × (1 − r物)，连对归零', () => {
    const state = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 40, 18, 5)] });
    resolvePartyAction(state, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(state.combo).toBe(1);
    if (state.phase === 'enemy') {
      const skip = beginEnemyStep(state);
      if (skip) applyEnemyStep(state, skip, { correct: false, skipped: true });
    }
    const hpBefore = state.party.find((u) => u.id === 'wukong')!.hp;
    resolvePartyAction(state, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, false);
    const wukongUnit = state.party.find((u) => u.id === 'wukong')!;
    // 敌 ATK 18 × 0.6 × (1 − 12/(12+130)) = 9.89 → 10
    expect(wukongUnit.hp).toBe(hpBefore - 10);
    expect(state.combo).toBe(0);
    expect(state.enemies[0]!.hp).toBe(40 - 29); // 首击 29，未再受伤
  });

  it('气上限 100；答对 +20、连对每层 +10', () => {
    expect(qiGainFor(1)).toBe(20);
    expect(qiGainFor(2)).toBe(30);
    expect(qiGainFor(4)).toBe(50);
    const state = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 1000, 5, 0)] });
    state.qi = 95;
    resolvePartyAction(state, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(state.qi).toBe(100); // 95+20 → 封顶 100
  });
});

describe('防御 / 防守判定 / 敌方回合', () => {
  it('防御姿态：答对进入防御，下次受击 −30%；答错不进入', () => {
    const state = battle();
    resolvePartyAction(state, { kind: 'defend', actorId: 'tang', targetId: null }, true);
    expect(state.defendingIds.has('tang')).toBe(true);
    resolvePartyAction(state, { kind: 'defend', actorId: 'wukong', targetId: null }, false);
    expect(state.defendingIds.has('wukong')).toBe(false);
  });

  it('防守判定：答对减伤 60%；跳过全额；完美连对（连对≥3）完全格挡', () => {
    // 敌方 ATK 18 打我 2 号位悟空（DEF 12，Lv1）：round(18×(1−12/142))=16；答对减伤 60% → ceil(16×0.4)=7
    const s1 = battle({ enemies: [enemy('e1', '妖', 500, 18, 0)] });
    for (const id of ['tang', 'wukong']) {
      resolvePartyAction(s1, { kind: 'defend', actorId: id, targetId: null }, false); // 连对归零、无反击
    }
    expect(s1.phase).toBe('enemy');
    const p1 = beginEnemyStep(s1);
    expect(p1).toBeTruthy();
    const target1 = s1.party.find((u) => u.id === p1!.targetId)!;
    const hpBefore = target1.hp;
    applyEnemyStep(s1, p1!, { correct: true, skipped: false });
    const raw1 = 16;
    expect(target1.hp).toBe(hpBefore - Math.ceil(raw1 * (1 - 0.6)));

    // 跳过全额
    const s2 = battle({ enemies: [enemy('e1', '妖', 500, 18, 0)] });
    for (const id of ['tang', 'wukong']) {
      resolvePartyAction(s2, { kind: 'defend', actorId: id, targetId: null }, false);
    }
    const p2 = beginEnemyStep(s2);
    const target2 = s2.party.find((u) => u.id === p2!.targetId)!;
    const hpBefore2 = target2.hp;
    applyEnemyStep(s2, p2!, { correct: false, skipped: true });
    expect(target2.hp).toBe(hpBefore2 - 16);

    // 完美格挡：单人队，先两次攻击答对攒连对 2，第三次防御答对 → 连对 3，防守判定答对 → 连对 4 ≥ 3 → 完全格挡
    const s3 = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 500, 8, 0)] });
    for (let i = 0; i < 2; i += 1) {
      resolvePartyAction(s3, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
      if (s3.phase === 'enemy') {
        const skip = beginEnemyStep(s3);
        if (skip) applyEnemyStep(s3, skip, { correct: false, skipped: true });
      }
    }
    expect(s3.combo).toBe(2);
    resolvePartyAction(s3, { kind: 'defend', actorId: 'wukong', targetId: null }, true);
    expect(s3.combo).toBe(3);
    expect(s3.phase).toBe('enemy');
    const p3 = beginEnemyStep(s3);
    expect(p3).toBeTruthy();
    const target3 = s3.party.find((u) => u.id === p3!.targetId)!;
    const hpBefore3 = target3.hp;
    applyEnemyStep(s3, p3!, { correct: true, skipped: false });
    expect(target3.hp).toBe(hpBefore3);
    expect(s3.events.some((e) => e.type === 'blocked')).toBe(true);
  });

  it('敌方回合逐个行动；我方阶段回合切换正确', () => {
    const state = battle({ enemies: [enemy('e1', '甲', 100, 10, 0), enemy('e2', '乙', 100, 10, 0)] });
    // 我方两人攻击后进入敌方阶段
    resolvePartyAction(state, { kind: 'attack', actorId: 'tang', targetId: 'e1' }, true);
    expect(state.phase).toBe('party');
    resolvePartyAction(state, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(state.phase).toBe('enemy');
    expect(state.enemyQueue).toHaveLength(2);
    const p1 = beginEnemyStep(state);
    expect(p1).toBeTruthy();
    applyEnemyStep(state, p1!, { correct: false, skipped: true });
    expect(state.enemyQueue).toHaveLength(1);
    const p2 = beginEnemyStep(state);
    applyEnemyStep(state, p2!, { correct: false, skipped: true });
    expect(state.phase).toBe('party');
    expect(state.round).toBe(2);
  });
});

describe('胜负与评价', () => {
  it('敌方全灭 = 胜利；唐僧倒地 = 失败；逃跑 = 认负', () => {
    const win = battle({ enemies: [enemy('e1', '妖', 1, 10, 0)] });
    resolvePartyAction(win, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    expect(win.result).toBe('victory');
    expect(win.phase).toBe('ended');

    const lose = battle();
    // 唐僧攻击落空遭反击 → 反击打回唐僧 → 唐僧倒地 → 失败
    lose.party.find((u) => u.id === 'tang')!.hp = 1;
    resolvePartyAction(lose, { kind: 'attack', actorId: 'tang', targetId: 'e1' }, false);
    expect(lose.result).toBe('defeat');

    const flee = battle();
    resolvePartyAction(flee, { kind: 'flee', actorId: 'tang', targetId: null }, false);
    expect(flee.result).toBe('defeat');
    expect(flee.events.some((e) => e.type === 'fled')).toBe(true);
  });

  it('战斗评价 1–5★：全对速胜 = 5★，纯挂机被击 = 1★', () => {
    const perfect = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 500, 0, 0)] });
    perfect.result = 'victory';
    perfect.phase = 'ended';
    perfect.judgments = { correct: 5, total: 5 };
    perfect.maxCombo = 5;
    perfect.round = 1;
    const evalPerfect = computeEvaluation(perfect);
    expect(evalPerfect.stars).toBe(5);

    const poor = battle({ enemies: [enemy('e1', '妖', 500, 5, 0)] });
    poor.judgments = { correct: 0, total: 8 };
    poor.maxCombo = 0;
    poor.round = 8;
    poor.party.forEach((u) => { u.hp = 1; });
    expect(computeEvaluation(poor).stars).toBe(1);
  });

  it('难度缩放：困难 ×1.4、地狱 ×2.0（向上取整，至少 1）；MAG/MDEF 同步、SPD 不变', () => {
    const base = enemy('e1', '妖', 40, 18, 5);
    expect(scaleEnemyForDifficulty(base, '基础').maxHp).toBe(40);
    expect(scaleEnemyForDifficulty(base, '困难').maxHp).toBe(56);
    expect(scaleEnemyForDifficulty(base, '地狱').maxHp).toBe(80);
    expect(scaleEnemyForDifficulty(base, '地狱').atk).toBe(36);
    expect(scaleEnemyForDifficulty(base, '地狱').mag).toBe(36);
    expect(scaleEnemyForDifficulty(base, '地狱').def).toBe(10);
    expect(scaleEnemyForDifficulty(base, '地狱').mdef).toBe(10);
    expect(scaleEnemyForDifficulty(base, '地狱').spd).toBe(90);
  });

  it('伤害不再使用比例制：目标最大气血与 roundsFactor 不影响单次伤害', () => {
    const s = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 1000, 0, 5)], roundsFactor: 1.5 });
    resolvePartyAction(s, { kind: 'attack', actorId: 'wukong', targetId: 'e1' }, true);
    const dmg = s.events.filter((e) => e.type === 'damage' && e.targetId === 'e1').pop()!.amount!;
    expect(dmg).toBe(29); // ATK 30 vs DEF 5，与 1000 最大气血无关
  });
});

describe('队伍时间线与题池', () => {
  it('入队时间线（收服关不含被收服者）：1–8 唐僧独行、9 悟空、12 白龙马、16 八戒、17 沙僧', () => {
    expect(partyForNan(1).map((c) => c.id)).toEqual(['tang-sanzang']);
    expect(partyForNan(7).map((c) => c.id)).toEqual(['tang-sanzang']);
    // 第 8 难两界山是收服悟空之战：战斗时队伍只有唐僧，悟空是对手
    expect(partyForNan(8).map((c) => c.id)).toEqual(['tang-sanzang']);
    expect(partyForNan(9).map((c) => c.id)).toEqual(['tang-sanzang', 'sun-wukong']);
    expect(partyForNan(12).map((c) => c.id)).toEqual(['tang-sanzang', 'sun-wukong', 'bailongma']);
    expect(partyForNan(16).map((c) => c.id)).toEqual(['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie']);
    expect(partyForNan(17).map((c) => c.id)).toEqual(['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing']);
    expect(partyForNan(81)).toHaveLength(5);
  });

  it('队伍等级沿灵力曲线派生；出战单位属性随等级成长（7 维）', () => {
    expect(teamLevelFromExp(0)).toBe(1);
    expect(teamLevelFromExp(2400)).toBe(25);
    const units = partyUnitsForNan(13, 10);
    expect(units.map((u) => u.id)).toEqual(['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie']);
    const tangUnit = units.find((u) => u.id === 'tang-sanzang')!;
    expect(tangUnit.isCore).toBe(true);
    expect(tangUnit.maxMp).toBe(Math.round(130 + 9 * 9));
    expect(tangUnit.basicAction?.kind).toBe('spell');
    const wukongUnit = units.find((u) => u.id === 'sun-wukong')!;
    expect(wukongUnit.atk).toBe(Math.round(36 + 4.2 * 9));
    expect(wukongUnit.spd).toBe(Math.round(118 + 0.4 * 9));
    expect(wukongUnit.mag).toBe(Math.round(8 + 0.8 * 9));
    expect('hit' in wukongUnit).toBe(false);
  });

  it('战斗题池：答对不再出现、答错放回可重复；rng 可注入', async () => {
    const bank = await loadQuestionBank();
    const rngValues = [0.1, 0.5, 0.9, 0.3, 0.7, 0.2, 0.6, 0.4, 0.8, 0.15];
    let cursor = 0;
    const pool = createBattlePool(bank, 8, '基础', () => {
      const value = rngValues[cursor % rngValues.length] ?? 0.5;
      cursor += 1;
      return value;
    });
    expect(pool.total).toBe(9);
    const first = Array.from({ length: 9 }, () => pool.draw().id);
    expect(new Set(first).size).toBe(9); // 未回写结果时整池首轮不重复
    // 前 8 题答对（不再出现）、第 9 题答错（放回可重复）
    first.slice(0, 8).forEach((id) => pool.markAnswered(id, true));
    pool.markAnswered(first[8]!, false);
    expect(pool.answeredCorrectCount()).toBe(8);
    for (let i = 0; i < 4; i += 1) {
      const q = pool.draw();
      expect(q.id).toBe(first[8]); // 只剩答错的那题循环出现
      pool.markAnswered(q.id, false); // 答错 → 放回，可重复
    }
  });
});

describe('V2.4 宝物：CombatState 字段与 resolvePartyAction 携带保护', () => {
  it('createCombat 默认初始化空 treasureLoadout 与零值 treasureStats；可选参数可注入且与调用方隔离', () => {
    const s = battle();
    expect(s.treasureLoadout).toEqual([]);
    expect(s.treasureStats).toEqual({ atkPct: 0, defPct: 0, hpPct: 0 });

    const ids = ['jingang-zhuo'];
    const stats = { atkPct: 0.08, defPct: 0.04, hpPct: 0.06 };
    const injected = createCombat({
      nan: 8,
      difficulty: '基础',
      party: [statsForLevel(wukong, 1)],
      enemies: [enemy('e1', '妖', 40, 18, 5)],
      rng: () => 0.5,
      treasureLoadout: ids,
      treasureStats: stats,
    });
    ids.push('bajiao-shan');
    stats.atkPct = 0.2;
    expect(injected.treasureLoadout).toEqual(['jingang-zhuo']);
    expect(injected.treasureStats).toEqual({ atkPct: 0.08, defPct: 0.04, hpPct: 0.06 });
  });

  it('未携带宝物（真实 approved 但不在 loadout）：无效行动，不记判定/连对、不耗次数、不触发效果/反击，仍推进回合', () => {
    const state = battle();
    state.combo = 2;
    state.maxCombo = 2;
    const tangHp = state.party[0]!.hp;
    const enemyHp = state.enemies[0]!.hp;
    resolvePartyAction(state, { kind: 'artifact', actorId: 'tang', targetId: 'e1', entryId: 'bajiao-shan' }, true);

    expect(state.events).toEqual([{ type: 'info', actorId: 'tang', text: '未携带该宝物，行动无效' }]);
    expect(state.judgments).toEqual({ correct: 0, total: 0 });
    expect(state.combo).toBe(2);
    expect(state.maxCombo).toBe(2);
    expect(state.qi).toBe(0);
    expect(state.artifactUses).toEqual({});
    expect(state.party[0]!.hp).toBe(tangHp);
    expect(state.enemies[0]!.hp).toBe(enemyHp);
    expect(state.enemies[0]!.statuses).toEqual([]);
    expect(state.phase).toBe('party');
    expect(state.actedPartyIds.has('tang')).toBe(true);
    expect(state.activePartyIndex).toBe(1); // 轮到悟空，本回合已被消耗
  });

  it('伪造/缺失 entryId 答错：不清空连对、不遭反击/伤害，仍消耗本回合', () => {
    const forged = battle();
    forged.combo = 1;
    forged.maxCombo = 1;
    const tangHp = forged.party[0]!.hp;
    resolvePartyAction(forged, { kind: 'artifact', actorId: 'tang', targetId: 'e1', entryId: 'not-a-real-treasure' }, false);
    expect(forged.events.some((e) => e.type === 'info' && e.text === '未携带该宝物，行动无效')).toBe(true);
    expect(forged.party[0]!.hp).toBe(tangHp);
    expect(forged.combo).toBe(1);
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

  it('未携带宝物作为本回合最后行动：推进到敌方阶段，但不造成伤害/反击/连对变化', () => {
    const state = battle({ party: [statsForLevel(wukong, 1)], enemies: [enemy('e1', '妖', 600, 18, 5)] });
    state.combo = 1;
    state.maxCombo = 1;
    resolvePartyAction(state, { kind: 'artifact', actorId: 'wukong', targetId: 'e1', entryId: 'jingang-zhuo' }, false);
    expect(state.phase).toBe('enemy');
    expect(state.round).toBe(2);
    expect(state.judgments).toEqual({ correct: 0, total: 0 });
    expect(state.combo).toBe(1);
    expect(state.party[0]!.hp).toBe(100);
    expect(state.enemies[0]!.hp).toBe(600);
    expect(state.events.some((e) => e.type === 'damage' || e.type === 'countered' || e.type === 'miss')).toBe(false);
    expect(state.events.some((e) => e.type === 'enemy-turn')).toBe(true);
  });

  it('合法携带的宝物正常执行：记判定/连对、消耗次数并触发效果；actionLabel 为「宝物」', () => {
    const prepared = prepareParty(partyUnitsForNan(17, 1), undefined, {
      loadout: ['jingang-zhuo', null, null],
      owned: ['jingang-zhuo'],
    });
    expect(prepared.treasureLoadout).toEqual(['jingang-zhuo']);
    const state = createCombat({
      nan: 17,
      difficulty: '基础',
      party: prepared.units,
      enemies: [enemy('e1', '妖', 600, 18, 5)],
      rng: () => 0.5,
    });
    state.treasureLoadout = prepared.treasureLoadout;
    state.treasureStats = prepared.treasureStats;
    resolvePartyAction(state, { kind: 'artifact', actorId: 'sun-wukong', targetId: 'e1', entryId: 'jingang-zhuo' }, true);

    expect(state.judgments).toEqual({ correct: 1, total: 1 });
    expect(state.combo).toBe(1);
    expect(state.artifactUses['jingang-zhuo']).toBe(1);
    expect(state.enemies[0]!.statuses.some((x) => x.kind === 'stun')).toBe(true);
    const start = state.events.find((e) => e.type === 'action-start');
    expect(start).toMatchObject({
      actionKind: 'artifact',
      entryId: 'jingang-zhuo',
      actorId: 'sun-wukong',
      text: '孙悟空 使用「宝物」',
    });
    expect(state.events.some((e) => e.text?.includes('法宝'))).toBe(false);
    expect(state.phase).toBe('party');
    expect(state.activePartyIndex).toBe(2); // 唐僧 → 悟空（已行动）→ 白龙马
  });

  it('未携带宝物时其他行动不回归：攻击/防御仍正常记判定并结算', () => {
    const state = battle();
    resolvePartyAction(state, { kind: 'attack', actorId: 'tang', targetId: 'e1' }, true);
    // 唐僧 ATK 12 × power 1 × (1 − 5/135) = round(11.56) = 12 → 40 − 12 = 28
    expect(state.enemies[0]!.hp).toBe(28);
    expect(state.judgments).toEqual({ correct: 1, total: 1 });
    expect(state.combo).toBe(1);
    resolvePartyAction(state, { kind: 'defend', actorId: 'wukong', targetId: null }, true);
    expect(state.defendingIds.has('wukong')).toBe(true);
    expect(state.judgments).toEqual({ correct: 2, total: 2 });
    expect(state.combo).toBe(2);
    expect(state.phase).toBe('enemy');
  });
});
