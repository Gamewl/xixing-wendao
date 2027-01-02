import { describe, expect, it } from 'vitest';
import {
  applyControlStatus,
  createCombat,
  damageUnit,
  emptyMods,
  enterForm,
  resolvePartyAction,
  type CombatState,
  type UnitStats,
} from '../../../src/domain/rpg/combat';
import '../../../src/domain/rpg/systems'; // 注册四体系行动执行器
import { COMBAT_FORMS_CONFIG } from '../../../src/config/gameConfig';
import type { CombatFormDef } from '../../../src/config/gameConfig';

function ally(id: string, hp = 100): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, mp: 0, maxMp: 0, atk: 30, mag: 30, def: 10, mdef: 10, spd: 90, isCore: false, isEnemy: false, statuses: [], mods: emptyMods() };
}

function foe(id: string, hp = 600): UnitStats {
  return { id, name: id, portraitKey: id, level: 1, maxHp: hp, hp, mp: 0, maxMp: 0, atk: 10, mag: 10, def: 0, mdef: 0, spd: 90, isCore: false, isEnemy: true, statuses: [], mods: emptyMods() };
}

function formsById(): Record<string, CombatFormDef> {
  return Object.fromEntries(COMBAT_FORMS_CONFIG.forms.map((f) => [f.id, f]));
}

/** 单人队（dpq = 1/3），注入全部形态定义，气 100。 */
function battle(actorId: string, enemyHp = 600): CombatState {
  const s = createCombat({
    nan: 8,
    difficulty: '基础',
    party: [ally(actorId)],
    enemies: [foe('e1', enemyHp)],
    rng: () => 0.5,
  });
  s.formDefs = formsById();
  s.qi = 100;
  return s;
}

function lastInfo(s: CombatState, kind: string) {
  return [...s.events].reverse().find((e) => e.type === 'info' && e.infoKind === kind);
}

describe('形态引擎（docs/31 §4）', () => {
  it('入形：按 intent.formId 进入，remaining = durationOwnTurns（入形当回合结束 tick 后），推 form-enter；dodgeFirstHit 挂 dodge', () => {
    const s = battle('sun-wukong');
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'qishier-bian', formId: 'wukong-sparrow' }, true);
    expect(s.forms['sun-wukong']).toEqual({ formId: 'wukong-sparrow', remaining: 3 }); // 4 − 1
    const enter = lastInfo(s, 'form-enter')!;
    expect(enter.entryId).toBe('form-wukong-sparrow');
    expect(enter.text).toContain('麻雀');
    expect(s.party[0]!.statuses.some((x) => x.kind === 'dodge')).toBe(true);
    // 变化技能自身冷却/次数照常登记
    expect(s.skillCooldowns['sun-wukong']).toEqual({ 'qishier-bian': 4 });
    expect(s.skillUses['sun-wukong']).toEqual({ 'qishier-bian': 1 });
  });

  it('formId 不在 formChoices 或未指定：变化未成，无形态', () => {
    const s = battle('sun-wukong');
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'qishier-bian', formId: 'bajie-boar' }, true);
    expect(s.forms['sun-wukong']).toBeUndefined();
    expect(s.events.some((e) => e.text?.includes('变化未成'))).toBe(true);
    const s2 = battle('sun-wukong');
    resolvePartyAction(s2, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'qishier-bian' }, true);
    expect(s2.forms['sun-wukong']).toBeUndefined();
  });

  it('替换形态：先推 form-exit 再推 form-enter，旧形态修正不叠加', () => {
    const s = battle('sun-wukong');
    const wukong = s.party[0]!;
    enterForm(s, wukong, 'wukong-sparrow');
    enterForm(s, wukong, 'wukong-fish');
    const infos = s.events.filter((e) => e.type === 'info' && (e.infoKind === 'form-enter' || e.infoKind === 'form-exit'));
    expect(infos.map((e) => `${e.infoKind}:${e.entryId}`)).toEqual([
      'form-enter:form-wukong-sparrow',
      'form-exit:form-wukong-sparrow',
      'form-enter:form-wukong-fish',
    ]);
    expect(lastInfo(s, 'form-exit')?.formExitReason, '替换形态不应触发收形音').toBe('replace');
    expect(s.forms['sun-wukong']!.formId).toBe('wukong-fish');
  });

  it('收法：dismissForm 不答题不耗气，解除形态并让位', () => {
    const s = createCombat({
      nan: 8,
      difficulty: '基础',
      party: [ally('sun-wukong'), ally('tang')],
      enemies: [foe('e1')],
      rng: () => 0.5,
    });
    s.formDefs = formsById();
    enterForm(s, s.party[0]!, 'wukong-sparrow');
    const judgments = { ...s.judgments };
    const qi = s.qi;
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: null, dismissForm: true }, true);
    expect(s.forms['sun-wukong']).toBeUndefined();
    expect(lastInfo(s, 'form-exit')).toBeTruthy();
    expect(lastInfo(s, 'form-exit')!.formExitReason, '主动收法应标记 dismiss').toBe('dismiss');
    expect(s.judgments).toEqual(judgments);
    expect(s.qi).toBe(qi);
    expect(s.actedPartyIds.has('sun-wukong')).toBe(true);
  });

  it('形态普攻：改用 basicAttack（power/element），action-start 带 form-<formId>', () => {
    const s = battle('zhu-bajie');
    enterForm(s, s.party[0]!, 'bajie-boar');
    resolvePartyAction(s, { kind: 'attack', actorId: 'zhu-bajie', targetId: 'e1' }, true);
    const start = s.events.find((e) => e.type === 'action-start')!;
    expect(start.entryId).toBe('form-bajie-boar');
    // 属性公式：30 × 1.5（basicAttack）× 1.4（形态 atkPct 0.4）= 63
    expect(s.enemies[0]!.hp).toBe(600 - 63);
  });

  it('形态修正：dmgTakenPct 减伤（上限口径同 defenseUp）', () => {
    const s = battle('zhu-bajie');
    const bajie = s.party[0]!;
    enterForm(s, bajie, 'bajie-boar'); // atkPct 0.4 / dmgTakenPct 0.3
    damageUnit(s, bajie, 100, s.enemies[0]!);
    expect(bajie.hp).toBe(100 - 70); // 100 × (1 − 0.3)
  });

  it('形态减伤数值：山石 40% 减免', () => {
    const s = battle('zhu-bajie');
    const bajie = s.party[0]!;
    enterForm(s, bajie, 'bajie-rock');
    damageUnit(s, bajie, 100, s.enemies[0]!);
    expect(bajie.hp).toBe(100 - 60);
  });

  it('形态到期：按自己行动计归零自动解除（form-exit）', () => {
    const s = battle('sun-wukong');
    resolvePartyAction(s, { kind: 'skill', actorId: 'sun-wukong', targetId: null, entryId: 'qishier-bian', formId: 'wukong-bug' }, true);
    expect(s.forms['sun-wukong']).toEqual({ formId: 'wukong-bug', remaining: 2 }); // duration 2：3 − 1
    s.phase = 'party';
    s.actedPartyIds.clear();
    resolvePartyAction(s, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, true);
    expect(s.forms['sun-wukong']).toEqual({ formId: 'wukong-bug', remaining: 1 });
    // 蟭蟟虫普攻 0.7 × 连对 1.25（属性公式）：round(30 × 0.7 × 1.25) = 26
    expect(s.enemies[0]!.hp).toBe(600 - 26);
    s.phase = 'party';
    s.actedPartyIds.clear();
    resolvePartyAction(s, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, true);
    expect(s.forms['sun-wukong']).toBeUndefined();
    expect(lastInfo(s, 'form-exit')).toBeTruthy();
    expect(lastInfo(s, 'form-exit')!.formExitReason, '自然到期应标记 expire').toBe('expire');
  });

  it('形态中禁用 limitations 列出的技能：提示且不消耗资源', () => {
    const s = battle('zhu-bajie');
    enterForm(s, s.party[0]!, 'bajie-boar');
    s.qi = 50;
    const qi = s.qi;
    const hp = s.enemies[0]!.hp;
    resolvePartyAction(s, { kind: 'skill', actorId: 'zhu-bajie', targetId: 'e1', entryId: 'jiuchi-hengpa' }, true);
    expect(s.events.some((e) => e.text?.includes('形态中无法施展'))).toBe(true);
    expect(s.qi).toBe(qi); // 被拒绝：不记判定、不回气、不耗行动
    expect(s.enemies[0]!.hp).toBe(hp);
  });

  it('形态招式：formskill:<formId>:<index> 执行（气耗 0、无冷却/次数、1 题判定）', () => {
    const s = battle('zhu-bajie');
    enterForm(s, s.party[0]!, 'bajie-boar');
    s.qi = 50;
    const qi = s.qi;
    resolvePartyAction(s, { kind: 'skill', actorId: 'zhu-bajie', targetId: 'e1', entryId: 'formskill:bajie-boar:0' }, true);
    // 拱开稀柿（属性公式）：round(30 × 1.8 × 1.4) = 76
    expect(s.enemies[0]!.hp).toBe(600 - 76);
    expect(s.qi).toBe(qi + 20); // 不耗气
    expect(s.events.some((e) => e.text?.includes('拱开稀柿'))).toBe(true);
    // 答错仅落空
    const s2 = battle('zhu-bajie');
    enterForm(s2, s2.party[0]!, 'bajie-boar');
    const hp2 = s2.enemies[0]!.hp;
    s2.actedPartyIds.clear();
    s2.phase = 'party';
    resolvePartyAction(s2, { kind: 'skill', actorId: 'zhu-bajie', targetId: 'e1', entryId: 'formskill:bajie-boar:0' }, false);
    expect(s2.enemies[0]!.hp).toBe(hp2);
    expect(s2.events.some((e) => e.type === 'miss' && e.text?.includes('拱开稀柿'))).toBe(true);
  });

  it('无对应形态时形态招式不可用（提示且不消耗）', () => {
    const s = battle('zhu-bajie');
    resolvePartyAction(s, { kind: 'skill', actorId: 'zhu-bajie', targetId: 'e1', entryId: 'formskill:bajie-boar:0' }, true);
    expect(s.events.some((e) => e.text?.includes('形态招式当前不可用'))).toBe(true);
    expect(s.enemies[0]!.hp).toBe(600);
  });

  it('KO 自动解除形态（form-exit）', () => {
    const s = battle('sun-wukong');
    const wukong = s.party[0]!;
    enterForm(s, wukong, 'wukong-sparrow');
    damageUnit(s, wukong, 9999, s.enemies[0]!);
    expect(s.forms['sun-wukong']).toBeUndefined();
    expect(lastInfo(s, 'form-exit')).toBeTruthy();
    expect(lastInfo(s, 'form-exit')!.formExitReason, '阵亡解除不应触发收形音').toBe('ko');
  });

  it('被擒自动解除形态', () => {
    const s = battle('sun-wukong');
    const wukong = s.party[0]!;
    enterForm(s, wukong, 'wukong-sparrow');
    applyControlStatus(s, wukong, { kind: 'capture', turnsLeft: 2, magnitude: 0, sourceId: 'e1' });
    expect(s.forms['sun-wukong']).toBeUndefined();
    expect(lastInfo(s, 'form-exit')).toBeTruthy();
    expect(lastInfo(s, 'form-exit')!.formExitReason, '被擒解除不应触发收形音').toBe('capture');
    expect(wukong.statuses.some((x) => x.kind === 'capture')).toBe(true);
  });

  it('战斗结束自然清理形态', () => {
    const s = battle('sun-wukong');
    enterForm(s, s.party[0]!, 'wukong-sparrow');
    damageUnit(s, s.enemies[0]!, 9999, s.party[0]!);
    expect(s.result).toBeNull(); // damageUnit 不判胜负
    resolvePartyAction(s, { kind: 'attack', actorId: 'sun-wukong', targetId: 'e1' }, true);
    expect(s.result).toBe('victory');
    expect(s.forms).toEqual({});
  });
});
