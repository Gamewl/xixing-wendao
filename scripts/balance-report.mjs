#!/usr/bin/env node
/**
 * 战力平衡报告（issue #5 §10.1）
 *
 * 输入：config/party.json、config/enemies.json、config/combat_rules.json、
 *       config/equipment.json、config/skills_rpg.json、config/divine_arts.json（仅 seeThrough）、
 *       config/progression_rules.json
 * 输出：
 *   - 控制台摘要
 *   - docs/27_战力平衡报告.md（人读）
 *   - docs/27_战力平衡报告.json（机器读）
 *
 * 用法：
 *   node scripts/balance-report.mjs              生成报告（不校验）
 *   node scripts/balance-report.mjs --check      额外按 §10.1 阈值校验（超阈值退出码 1）
 *   node scripts/balance-report.mjs --quiet      只写文件，不打印摘要
 *
 * 模型口径（issue #5 P1 · 属性公式 + 主动技能策略）：
 *   - 我方每回合每名存活角色执行一次行动（1 题）：
 *     「合理技能」贪心策略——气够时施放该角色期望伤害最高的已审核主动技能（伤害技能按 power×hits 估算；
 *     治疗类技能在队友气血 <50% 时优先；多人队且任一队员气血 <50% 且无护盾时唐僧施放袈裟护体），否则执行基础动作
 *     （basicAction：悟空/八戒/沙僧/白龙马 物理 1.0×ATK，唐僧 法术「诵经」0.7×MAG，0 MP）；
 *   - 技能按 systems.ts executeSystemAction 同口径结算：共享气池（上限 100；答对 +20、连对每层额外 +10；
 *     回合结束全队回气 = ceil(100×Σ qiRegenPct/mpRegenPct)，九环锡杖 8% → +8）；
 *     技能答对扣 cost、伤害 = 属性 × power × (1 + skillComboBonusPerLayer×(连对−1)) × (1+增伤) × (1−r)，
 *     支持 hits 多段 / ignoreDefPct 叠加破防（上限 0.8）/ 护盾（全队减伤）/ 护法 / 反击 / 治疗 / vsTrait 特攻；
 *     技能答错按 skillFailQiFactor 折耗气（ceil(cost×0.2)），不生效、不遭反击（与引擎非神通分支一致）；
 *   - 装备/被动按与 systems.prepareParty 相同口径叠加（atkFlat/magFlat/defFlat/mdefFlat/spdFlat/mpFlat/hpPct、
 *     ignoreDefPct/comboDamagePct/dmgVsDemonPct/mpRegenPct；四体系仅技能入模，见下）；
 *   - issue #4 对齐（V2.4.3 合并后）：我方技能读 `effects` 多效果波次（与 systems.effectsOf 同口径，
 *     缺省回退单 effect），遵守 cooldownTurns/usesPerBattle（答对方登记，按行动者自己的行动 tick）；
 *     敌方技能按引擎 pickEnemySkill 同口径抽取（冷却/每场次数/气血门槛/phaseMin 过滤后按 weight 加权，
 *     scope=all 时一次防守判定全体结算）；Boss 阶段按阈值进入（每场每阈值一次、单次受击最多一阶段、
 *     致命跨阶段留 1 血），atkPct/dmgTakenPct 累计生效；伪装阶段在队伍带火眼金睛（seeThrough，神通
 *     被动中仅此一项影响数值）时被识破、该阶段攻防加成失效；
 *   - 仍不建模（与 P1 基线一致的范围外项）：双方状态效果（灼烧/中毒/眩晕/减攻等 status）、毫毛分身、
 *     变化形态、宝物/主动神通/道具；敌方 status 技能按 power=0 白卷近似其节奏成本；
 *   - 减伤 K(L)=120+10L、r=min(0.75, DEF_eff/(DEF_eff+K))，破防上限 0.8；
 *   - 答错遭反击 = max(1, round(敌将 ATK × 0.6 × (1 − r物)))（§5.3 counterPower）；
 *   - 敌方普攻/技能用同一属性公式（普攻 1.0×ATK 物理；技能按 power 与 damageType，
 *     缺省有 element=法术/否则物理），对目标 DEF/MDEF 减伤；难度只缩放敌将数值，不乘伤害百分比；
 *   - 敌方按 enemies.json 本关 base × 等级成长（HP+12%/级、ATK/MAG+10%、DEF/MDEF+8%、SPD+0.2/级）
 *     × 难度倍率（HP/ATK/MAG/DEF/MDEF，SPD 不变）；mag/mdef 缺省派生 mag=atk、mdef=def（§4/§9 P1 过渡）；
 *   - 答对概率按 accuracy 注入：全对 / 85% / 70%；防守题同样按该概率答对；
 *   - 等级：按「每难基础难度首通 +40 灵力」推算进入第 N 难时的期望队伍等级（与 src/domain 同口径）；
 *   - 战力：与 src/domain/rpg/power.ts computeCombatPower 同一口径（含装备/被动叠加后的实际面板；
 *     total = round(3×(ATK+MAG)) + round(EHP) + SPD + round(0.3×MP)），每关输出队伍 CP 与敌方 CP；
 *   - 剩余气血：全对 1 次的剩余气血 + 85%/70% 各 300 次**胜场**的平均剩余气血（败场按 0 不参与均值）；
 *   - 建模范围（四体系）：仅「技能」体系（skills_rpg.json 20 条）与敌方技能入模；法宝（宝物）/神通/道具
 *     暂不建模（需要携带/拥有/每场次数等存档假设；P1 退出条件为「先用现有技能」）；
 *     当前技能配置无主动治疗技能（治疗类效果已实现并在出现时启用；蟠桃/人参果属道具，暂不建模）。
 *   - 阈值口径（issue #5 维护者已确认 · 方案 A）：回合目标只在「基础」难度校验，困难/地狱只校验
 *     三档单调 + 70% 胜率区间；见 THRESHOLD_POLICY_NOTE 与 issue #5 评论 8285359291。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const COMBAT_RULES = readJson('config/combat_rules.json');
const PROGRESSION = readJson('config/progression_rules.json');
const PARTY = readJson('config/party.json');
const ENEMIES = readJson('config/enemies.json');
const EQUIPMENT = readJson('config/equipment.json');
const SKILLS_RPG = readJson('config/skills_rpg.json');
const DIVINE_ARTS = readJson('config/divine_arts.json');

const DIFFICULTIES = ['基础', '困难', '地狱'];
const TRIALS = 300;
const ROUND_CAP = 200;
const TOTAL_LEVELS = 81;
const REPORT_MD = 'docs/27_战力平衡报告.md';
const REPORT_JSON = 'docs/27_战力平衡报告.json';

// 目标阈值（issue #5 §5.5 / §10.1；阈值口径经 issue #5 维护者确认，方案 A）
// 确认记录：https://github.com/Gamewl/xixing-wendao/issues/5#issuecomment-8285359291
// 口径（已确认）：
//   1) §5.5 回合目标只作为「基础」难度的验收标准：单敌 3 回合 / 多敌 3–4 回合 / Boss 4–5 回合（全对）；
//      困难/地狱不套用回合硬上限（§9.3 难度只缩放敌人数值，基础 1.0 / 困难 1.4 / 地狱 2.0）。
//   2) 困难/地狱逐关、三档之间校验：全对回合单调（基础 ≤ 困难 ≤ 地狱）；
//      85% 正确率胜率单调不升（允许 ±5 个百分点蒙特卡洛容差）；
//      三档 70% 正确率胜率均在 5%–98% 内（无必败关、无一键通关）。
//   3) 地狱 Boss 全对 6–7 回合是该口径下的预期现象（不是缺陷）；若未来超 7 回合需回 #5 重
//      新说明，不得在脚本里静默放宽。
const WIN_RATE85_TOLERANCE = 0.05; // 蒙特卡洛 ±5 个百分点容差（已确认口径）
const THRESHOLD_POLICY_NOTE =
  '阈值口径（issue #5 维护者已确认 · 方案 A · ' +
  'https://github.com/Gamewl/xixing-wendao/issues/5#issuecomment-8285359291）：' +
  '§5.5 回合目标只作为**基础难度**的验收标准（单敌 3 回合 / 多敌 3–4 回合 / Boss 4–5 回合，全对）；' +
  '困难/地狱不套用回合硬上限，只校验：① 全对回合单调（基础 ≤ 困难 ≤ 地狱）；' +
  '② 85% 正确率胜率单调不升（允许 ±5 个百分点蒙特卡洛容差）；' +
  '③ 三档 70% 正确率胜率均在 5%–98% 内。' +
  '地狱 Boss 全对回合高于基础属预期现象（基础 Boss 4–5 回合、地狱敌人数值 ×2.0），不是缺陷；' +
  '若未来地狱 Boss 超过 7 回合需回 issue #5 重新说明，不得在脚本里静默放宽。';
const TARGETS = {
  normalSingleRounds: [3, 3],   // 单敌普通关：全对约 3 回合
  normalMultiRounds: [3, 4],    // 多敌普通关：全对 3–4 回合
  bossRounds: [4, 5],           // Boss 关：全对 4–5 回合
  minWinRate70: 0.05,           // 任何关卡不可必败
  maxWinRate70: 0.98,           // 任何关卡不可一键胜利
  minAllCorrectRounds: 2,
  roundsOnlyOnBaseDifficulty: true,
};

// ---------------------------------------------------------------------------
// 基础工具（与 src/domain 同口径的纯 JS 复刻；基线阶段故意不 import TS，遵循仓库
// scripts/*.mjs 的约定：脚本自带口径并在这里写明来源函数）
// ---------------------------------------------------------------------------

/** 确定性伪随机（mulberry32） */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 同 src/domain/progression.ts expForLevel */
function expForLevel(level) {
  if (!Number.isInteger(level) || level <= 1) return 0;
  const capped = Math.min(level, PROGRESSION.maxLevel);
  const t1 = PROGRESSION.tier1;
  const t2 = PROGRESSION.tier2;
  if (capped <= t1.to) return t1.perLevel * (capped - 1);
  const k = capped - t2.anchorLevel;
  return t2.anchorExp + t2.linear * k + (t2.quadratic * k * (k + 1)) / 2;
}

/** 同 src/domain/progression.ts levelFromExp */
function levelFromExp(exp) {
  const value = Math.max(0, Math.floor(exp));
  let level = 1;
  for (let candidate = 2; candidate <= PROGRESSION.maxLevel; candidate += 1) {
    if (expForLevel(candidate) <= value) level = candidate;
    else break;
  }
  return level;
}

/** 进入第 nan 难时的期望队伍等级：前 nan-1 难按基础难度首通（每难 +40 灵力）推算 */
function expectedLevelForNan(nan) {
  const expPerClear = Math.ceil(COMBAT_RULES.expReward.base * COMBAT_RULES.difficultyMultipliers['基础']) +
    COMBAT_RULES.expReward.firstClearBonus; // 40
  return levelFromExp(Math.max(0, nan - 1) * expPerClear);
}

function partyForNan(nan) {
  return PARTY.characters
    .filter((c) => c.joinNan === 1 || nan > c.joinNan)
    .sort((a, b) => a.joinNan - b.joinNan);
}

/** 同 src/domain/rpg/combat.ts roundHalfEven（§4.3 / §6.2 面板锚点取整） */
function roundHalfEven(value) {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

function scaleStat(base, growth, level) {
  return roundHalfEven(base + growth * (Math.max(1, level) - 1));
}

/** 同 src/domain/rpg/systems.ts passiveTotalsFor（只聚合 approved 装备被动） */
function passiveTotalsFor(holderId) {
  const totals = {
    atkFlat: 0, magFlat: 0, defFlat: 0, mdefFlat: 0, spdFlat: 0, mpFlat: 0, hpPct: 0,
    ignoreDefPct: 0, comboDamagePct: 0, dmgVsDemonPct: 0, qiRegenPct: 0, mpRegenPct: 0,
  };
  for (const item of EQUIPMENT.equipment) {
    if (item.holder !== holderId) continue;
    if (!item.source || item.source.audit !== 'approved') continue;
    const p = item.passive;
    if (!p) continue;
    totals.atkFlat += p.atkFlat ?? 0;
    totals.magFlat += p.magFlat ?? 0;
    totals.defFlat += p.defFlat ?? 0;
    totals.mdefFlat += p.mdefFlat ?? 0;
    totals.spdFlat += p.spdFlat ?? 0;
    totals.mpFlat += p.mpFlat ?? 0;
    totals.hpPct += p.hpPct ?? 0;
    totals.ignoreDefPct = Math.min(1, totals.ignoreDefPct + (p.ignoreDefPct ?? 0));
    totals.comboDamagePct += p.comboDamagePct ?? 0;
    totals.dmgVsDemonPct += p.dmgVsDemonPct ?? 0;
    totals.qiRegenPct += p.qiRegenPct ?? 0;
    totals.mpRegenPct += p.mpRegenPct ?? 0;
  }
  return totals;
}

/** 该角色已审核的主动技能（同 systems.activeSkillsFor）。 */
function approvedSkillsFor(holderId) {
  return SKILLS_RPG.skills.filter((s) => s.holder === holderId && s.source && s.source.audit === 'approved');
}

/** 技能效果波次：同 systems.effectsOf（effects 非空时优先，否则回退单 effect）。 */
function skillEffectsOf(skill) {
  if (Array.isArray(skill.effects) && skill.effects.length > 0) return skill.effects.filter(Boolean);
  return [skill.effect].filter(Boolean);
}

/** 贪心估算伤害：伤害波次 power×hits 求和（vsTrait 特攻倍率不计入估价，结算时生效）。 */
function estimateSkillDamage(skill) {
  let total = 0;
  for (const e of skillEffectsOf(skill)) {
    if (e.kind === 'damage') total += (e.power ?? 1) * Math.max(1, Math.min(6, e.hits ?? 1));
  }
  return total;
}

/** 技能首个伤害波次的破防（贪心 tiebreak 用）。 */
function skillIgnoreDef(skill) {
  const wave = skillEffectsOf(skill).find((e) => e.kind === 'damage');
  return wave?.ignoreDefPct ?? 0;
}

/** 技能首个治疗波次 power（贪心估价用）。 */
function skillHealPower(skill) {
  const wave = skillEffectsOf(skill).find((e) => e.kind === 'heal');
  return wave?.power ?? 0;
}

/** 技能是否含全体护盾波次（袈裟护体/多心经）。 */
function skillHasPartyShield(skill) {
  return skillEffectsOf(skill).some((e) => e.kind === 'buff' && e.status === 'shield');
}

/** 同 src/domain/rpg/combat.ts statsForLevel + systems.prepareParty */
function buildPartyUnits(nan, level) {
  return partyForNan(nan).map((c) => {
    const totals = passiveTotalsFor(c.id);
    const maxHpBase = scaleStat(c.base.hp, c.growth.hp, level);
    const bonus = totals.hpPct > 0 ? Math.round(maxHpBase * totals.hpPct) : 0;
    const maxHp = maxHpBase + bonus;
    const maxMp = scaleStat(c.base.mp, c.growth.mp, level) + totals.mpFlat;
    return {
      id: c.id,
      name: c.name,
      isCore: c.role === 'core',
      level,
      maxHp,
      hp: maxHp,
      maxMp,
      mp: maxMp,
      atk: scaleStat(c.base.atk, c.growth.atk, level) + totals.atkFlat,
      mag: scaleStat(c.base.mag, c.growth.mag, level) + totals.magFlat,
      def: scaleStat(c.base.def, c.growth.def, level) + totals.defFlat,
      mdef: scaleStat(c.base.mdef, c.growth.mdef, level) + totals.mdefFlat,
      spd: scaleStat(c.base.spd, c.growth.spd, level) + totals.spdFlat,
      basicAction: c.basicAction,
      ignoreDefPct: totals.ignoreDefPct,
      comboDamagePct: totals.comboDamagePct,
      dmgVsDemonPct: totals.dmgVsDemonPct,
      regenPct: totals.qiRegenPct + totals.mpRegenPct,
      skills: approvedSkillsFor(c.id),
      shield: null,
    };
  });
}

/** 同 src/domain/rpg/power.ts mitigation */
function mitigation(def, level, ignoreDefPct = 0) {
  const cap = COMBAT_RULES.ignoreDefCap;
  const ignore = Math.min(cap, Math.max(0, ignoreDefPct));
  const effective = Math.max(0, def) * (1 - ignore);
  if (effective <= 0) return 0;
  const k = COMBAT_RULES.defenseKBase + COMBAT_RULES.defenseKPerLevel * Math.max(0, level);
  return Math.min(COMBAT_RULES.maxMitigation, effective / (effective + k));
}

/** 同 src/domain/rpg/power.ts effectiveHp + combatPowerBreakdown（total = 已舍入分项之和） */
function combatPowerBreakdown(unit) {
  const rPhys = mitigation(unit.def, unit.level);
  const rMagic = mitigation(unit.mdef, unit.level);
  const ehp = unit.maxHp * 0.5 * (1 / (1 - rPhys) + 1 / (1 - rMagic));
  const offense = Math.round(3 * (unit.atk + unit.mag));
  const survival = Math.round(ehp);
  const initiative = unit.spd;
  const mana = Math.round(0.3 * (unit.maxMp ?? 0));
  return { offense, survival, initiative, mana, total: offense + survival + initiative + mana };
}

/** 同 src/domain/rpg/combat.ts qiGainFor */
function qiGainFor(consecutiveCorrect) {
  if (consecutiveCorrect <= 0) return 0;
  return COMBAT_RULES.qiGainCorrect + COMBAT_RULES.qiGainComboBonus * Math.max(0, consecutiveCorrect - 1);
}

/** 同 src/domain/rpg/combat.ts comboMultiplier */
function comboMultiplier(consecutiveCorrect) {
  const tiers = COMBAT_RULES.comboMultipliers;
  if (consecutiveCorrect <= 0) return 0;
  return tiers[Math.min(consecutiveCorrect - 1, tiers.length - 1)] ?? tiers[tiers.length - 1] ?? 1;
}

/** 同 src/domain/rpg/combat.ts computeDamage（无状态 buff 版本；ignoreDef 可叠加技能级破防） */
function attributeDamage(actor, target, power, comboMult, damageType, extraIgnoreDefPct = 0) {
  const attr = damageType === 'magic' ? actor.mag : actor.atk;
  let bonus = 0;
  if (comboMult > 1 && actor.comboState >= 2 && actor.comboDamagePct > 0) bonus += actor.comboDamagePct;
  if (actor.dmgVsDemonPct > 0 && (target.kind === 'demon' || target.kind === 'boss')) bonus += actor.dmgVsDemonPct;
  const ignoreDefPct = (actor.ignoreDefPct ?? 0) + extraIgnoreDefPct;
  const r = mitigation(damageType === 'magic' ? target.mdef : target.def, target.level, ignoreDefPct);
  return Math.max(1, Math.round(attr * Math.max(0.1, power) * Math.max(1, comboMult) * (1 + bonus) * (1 - r)));
}

// ── Boss 阶段（同 combat.ts checkBossPhase/bossPhaseAtkPct/bossPhaseTakenPct 口径） ──

/** 已进入阶段中未识破部分的累计 atkPct。 */
function bossPhaseAtkPct(enemy) {
  const specs = enemy.phaseSpecs;
  if (!specs) return 0;
  const index = enemy.phaseIndex ?? 0;
  const revealed = enemy.revealedPhases ?? new Set();
  return specs.slice(0, index).reduce((sum, spec, i) => sum + (revealed.has(i) ? 0 : (spec.atkPct ?? 0)), 0);
}

/** 已进入阶段中未识破部分的累计 dmgTakenPct。 */
function bossPhaseTakenPct(enemy) {
  const specs = enemy.phaseSpecs;
  if (!specs) return 0;
  const index = enemy.phaseIndex ?? 0;
  const revealed = enemy.revealedPhases ?? new Set();
  return specs.slice(0, index).reduce((sum, spec, i) => sum + (revealed.has(i) ? 0 : (spec.dmgTakenPct ?? 0)), 0);
}

/** 敌将受击统一出口：Boss 阶段受击减免 + 阈值跨阶段（致命跨阶段留 1 血；伪装阶段消耗识破次数）。 */
function damageEnemy(ctx, enemy, rawDmg) {
  const takenPct = bossPhaseTakenPct(enemy);
  const dmg = takenPct > 0 ? Math.max(1, Math.ceil(rawDmg * (1 - Math.min(1, takenPct)))) : rawDmg;
  enemy.hp = Math.max(0, enemy.hp - dmg);
  const specs = enemy.phaseSpecs;
  if (!specs || specs.length === 0 || enemy.maxHp <= 0) return;
  const index = enemy.phaseIndex ?? 0;
  const spec = specs[index];
  if (!spec || enemy.hp / enemy.maxHp > spec.thresholdPct) return;
  // 致命伤害跨阶段：留 1 点气血并进入下一阶段（引擎同口径，阶段耗尽后不再续命）。
  if (enemy.hp <= 0) enemy.hp = 1;
  enemy.phaseIndex = index + 1;
  if (spec.disguise && ctx.seeThroughLeft > 0) {
    ctx.seeThroughLeft -= 1;
    (enemy.revealedPhases ??= new Set()).add(index);
  }
}

/**
 * 同 src/domain/rpg/systems.ts applyEffect（技能/主动条目主要效果，按 effects 波次依次执行）：
 * damage（power/hits/ignoreDefPct/damageType/scope/vsTrait）、heal（party/lowest/self）、
 * buff（shield scope）、guard、counter、revive；debuff/control/purify 不产生数值结算（状态不入模）。
 */
function applySkillEffect(actor, skill, target, combo, party, enemies, ctx) {
  for (const effect of skillEffectsOf(skill)) {
    applySkillWave(actor, effect, target, combo, party, enemies, ctx);
  }
}

function applySkillWave(actor, effect, target, combo, party, enemies, ctx) {
  if (!effect) return;
  if (effect.kind === 'damage') {
    const targets = effect.scope === 'all-enemies'
      ? enemies.filter((e) => e.hp > 0)
      : [target].filter((e) => e && e.hp > 0);
    const hits = Math.max(1, Math.min(6, effect.hits ?? 1));
    const skillBonus = 1 + COMBAT_RULES.skillComboBonusPerLayer * Math.max(0, combo - 1);
    const damageType = effect.damageType ?? 'physical';
    const vsTrait = effect.vsTrait;
    for (const enemy of targets) {
      // 度亡真言等 vsTrait：非特性目标不结算伤害（引擎同口径）。
      if (vsTrait && !(enemy.traits ?? []).includes(vsTrait.trait)) continue;
      const traitMult = vsTrait ? (vsTrait.powerMultiplier ?? 1) : 1;
      for (let hit = 0; hit < hits; hit += 1) {
        if (enemy.hp <= 0) break;
        const dmg = attributeDamage(
          actor,
          enemy,
          (effect.power ?? 1) * skillBonus * traitMult,
          1,
          damageType,
          effect.ignoreDefPct ?? 0,
        );
        damageEnemy(ctx, enemy, dmg);
      }
    }
    return;
  }
  if (effect.kind === 'heal') {
    let targets;
    if (effect.scope === 'party') targets = party.filter((p) => p.hp > 0);
    else if (effect.scope === 'lowest') {
      const lowest = party
        .filter((p) => p.hp > 0)
        .reduce((acc, p) => (acc === null || p.hp / p.maxHp < acc.hp / acc.maxHp ? p : acc), null);
      targets = lowest ? [lowest] : [];
    } else targets = [actor];
    for (const unit of targets) {
      unit.hp = Math.min(unit.maxHp, unit.hp + Math.max(1, Math.ceil(unit.maxHp * (effect.power ?? 0.5))));
    }
    return;
  }
  if (effect.kind === 'buff' || effect.kind === 'debuff') {
    if (effect.kind === 'buff' && effect.status === 'shield') {
      const units = effect.scope === 'party' ? party.filter((p) => p.hp > 0) : [actor];
      for (const unit of units) {
        const turns = effect.turns ?? 1;
        if (!unit.shield || unit.shield.turns < turns) {
          unit.shield = { magnitude: effect.magnitude ?? 0.3, turns };
        }
      }
    }
    return;
  }
  if (effect.kind === 'guard') {
    actor.guardTurns = Math.max(actor.guardTurns ?? 0, effect.turns ?? 2);
    return;
  }
  if (effect.kind === 'counter') {
    actor.counterTurns = Math.max(actor.counterTurns ?? 0, effect.turns ?? 2);
    actor.counterPower = effect.power ?? 0.8;
    return;
  }
  if (effect.kind === 'revive') {
    const fallen = party.find((p) => p.hp <= 0);
    if (fallen) fallen.hp = Math.max(1, Math.ceil(fallen.maxHp * (effect.healPct ?? 0.5)));
  }
}

/**
 * 同 systems.ts executeSystemAction 前的策略选择（「合理技能」，不追求最优）：
 * - 伤害技能：气够时选期望伤害最高的（power × hits）；
 * - 治疗技能：任一存活队友气血 <50% 且气够时优先；
 * - 护盾类（袈裟护体）：无队友已有护盾且气够时施放；
 * - guard/counter 等防御型技能已建模效果，但贪心输出基线不主动选择（会占用共享气，见报告假设）；
 * 无可用技能返回 null → 执行基础动作。
 */
function chooseSkill(actor, qi, party) {
  // 引擎门禁同口径：气够用 + 冷却就绪（按行动者自己的行动 tick）+ 每场次数未尽。
  const usable = (actor.skills ?? []).filter((s) =>
    (s.cost ?? 0) <= qi &&
    (actor.cooldowns?.[s.id] ?? 0) <= 0 &&
    (s.usesPerBattle === undefined || (actor.skillUses?.[s.id] ?? 0) < s.usesPerBattle));
  if (usable.length === 0) return null;
  const lowestRatio = party
    .filter((p) => p.hp > 0)
    .reduce((min, p) => Math.min(min, p.hp / p.maxHp), 1);
  if (lowestRatio < 0.5) {
    const heal = usable
      .filter((s) => skillEffectsOf(s).some((e) => e.kind === 'heal'))
      .sort((a, b) => skillHealPower(b) - skillHealPower(a))[0];
    if (heal) return heal;
  }
  const damage = usable
    .filter((s) => estimateSkillDamage(s) > 0)
    .sort((a, b) => {
      const sa = estimateSkillDamage(a);
      const sb = estimateSkillDamage(b);
      if (sb !== sa) return sb - sa;
      return skillIgnoreDef(b) - skillIgnoreDef(a);
    })[0];
  if (damage) return damage;
  // 护盾（袈裟护体/多心经）：非伤害技能，仅在多人队且有队员气血 <50% 时施放（单人/满血时不浪费共享气，
  // 避免挤占唐僧输出循环导致低等级单挑反而更差）。
  const aliveCount = party.filter((p) => p.hp > 0).length;
  const shielded = party.some((p) => p.hp > 0 && p.shield);
  if (!shielded && aliveCount > 1 && lowestRatio < 0.5) {
    const shield = usable.find((s) => skillHasPartyShield(s));
    if (shield) return shield;
  }
  return null;
}

/** 冷却表 tick（同引擎 tickCooldownMap：−1，归零移除）。 */
function tickCooldowns(map) {
  if (!map) return;
  for (const key of Object.keys(map)) {
    const next = (map[key] ?? 0) - 1;
    if (next <= 0) delete map[key];
    else map[key] = next;
  }
}

/** 技能施放成功登记冷却/次数（同引擎：cooldownTurns+1，行动结束 tick 后恰为 cooldownTurns）。 */
function registerSkillUse(actor, skill) {
  if (skill.cooldownTurns !== undefined) (actor.cooldowns ??= {})[skill.id] = skill.cooldownTurns + 1;
  if (skill.usesPerBattle !== undefined) {
    const uses = (actor.skillUses ??= {});
    uses[skill.id] = (uses[skill.id] ?? 0) + 1;
  }
}

/** 敌方技能抽取：同引擎 pickEnemySkill（冷却/次数/气血区间/阶段过滤后按 weight 加权，恰好一次 rng）。 */
function pickEnemySkill(enemy, rng) {
  const skills = enemy.skills ?? [];
  if (skills.length === 0) return undefined;
  const hpRatio = enemy.maxHp > 0 ? enemy.hp / enemy.maxHp : 0;
  const phase = enemy.phaseIndex ?? 0;
  const eligible = skills.filter((s) => {
    const key = s.id ?? s.name;
    if ((enemy.cooldowns?.[key] ?? 0) > 0) return false;
    if (s.usesPerBattle !== undefined && (enemy.skillUses?.[key] ?? 0) >= s.usesPerBattle) return false;
    if (s.hpBelowPct !== undefined && hpRatio > s.hpBelowPct) return false;
    if (s.hpAbovePct !== undefined && hpRatio < s.hpAbovePct) return false;
    if (s.phaseMin !== undefined && phase < s.phaseMin) return false;
    return true;
  });
  if (eligible.length === 0) return undefined;
  const weights = eligible.map((s) => Math.max(0, s.weight ?? 1));
  let total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    weights.fill(1);
    total = eligible.length;
  }
  let roll = rng() * total;
  for (let i = 0; i < eligible.length; i += 1) {
    roll -= weights[i];
    if (roll < 0) return eligible[i];
  }
  return eligible[eligible.length - 1];
}

/** 敌方技能使用登记（键 = id ?? name，同引擎 enemySkillKey）。 */
function registerEnemySkillUse(enemy, skill) {
  const key = skill.id ?? skill.name;
  if (skill.cooldownTurns !== undefined) (enemy.cooldowns ??= {})[key] = skill.cooldownTurns + 1;
  const uses = (enemy.skillUses ??= {});
  uses[key] = (uses[key] ?? 0) + 1;
}

/** 队伍识破次数（神通被动仅火眼金睛影响数值：见 docs/31；引擎取最后匹配条目，配置唯一）。 */
function partySeeThroughUses(party) {
  let uses = 0;
  for (const member of party) {
    for (const art of DIVINE_ARTS.divineArts) {
      if (art.holder === member.id && art.mode === 'passive' && art.source?.audit === 'approved' && art.passive?.seeThrough) {
        uses = art.passive.seeThrough;
      }
    }
  }
  return uses;
}

/** 同 src/domain/rpg/enemies.ts buildEnemyUnits（等级 × 难度缩放；P1 派生默认 mag=atk、mdef=def、spd=90+0.2/级） */
const ENEMY_GROWTH = { hp: 0.12, atk: 0.1, mag: 0.1, def: 0.08, mdef: 0.08 };

function buildEnemies(nan, enemyLevel, difficulty) {
  const entry = ENEMIES.levels[String(nan)];
  const mult = COMBAT_RULES.difficultyMultipliers[difficulty];
  const level = Math.max(1, Math.floor(enemyLevel));
  const isBoss = entry.kind === 'boss';
  const lineup = Array.isArray(entry.foes) && entry.foes.length
    ? [...new Set(entry.foes.filter((n) => typeof n === 'string' && n.trim().length > 0).map((n) => n.trim()))]
    : [entry.foe];
  const names = lineup.length ? lineup : [entry.foe];
  const scaleForLevel = (base, rate) => Math.ceil(base * (1 + Math.max(0, level - 1) * rate));
  const hpBase = scaleForLevel(entry.base.hp, ENEMY_GROWTH.hp);
  const atkBase = scaleForLevel(entry.base.atk, ENEMY_GROWTH.atk);
  const defBase = scaleForLevel(entry.base.def, ENEMY_GROWTH.def);
  const magBase = scaleForLevel(entry.base.mag ?? entry.base.atk, ENEMY_GROWTH.mag);
  const mdefBase = scaleForLevel(entry.base.mdef ?? entry.base.def, ENEMY_GROWTH.mdef);
  const spd = Math.ceil((entry.base.spd ?? 90) + 0.2 * (level - 1));

  // 敌方技能：仅 approved（与 enemies.ts 同口径），只挂给主敌（阵容首位）
  const approvedSkills = (entry.source && entry.source.audit === 'approved')
    ? (entry.skills || []).filter((s) => s.source && s.source.audit === 'approved')
    : [];
  // Boss 阶段：同 enemies.ts（仅 approved 且只挂主敌）
  const approvedPhases = (entry.source && entry.source.audit === 'approved' && entry.mechanic && Array.isArray(entry.mechanic.phases))
    ? entry.mechanic.phases
    : [];

  const units = names.map((name, i) => ({
    id: `enemy-${nan}-${i}`,
    name,
    isPrimary: i === 0,
    level,
    kind: entry.kind,
    traits: Array.isArray(entry.traits) ? [...entry.traits] : [],
    maxHp: Math.ceil(hpBase * mult),
    hp: Math.ceil(hpBase * mult),
    mp: 0,
    maxMp: 0,
    atk: Math.ceil(atkBase * mult),
    mag: Math.ceil(magBase * mult),
    def: Math.ceil(defBase * mult),
    mdef: Math.ceil(mdefBase * mult),
    spd,
    skills: i === 0 ? approvedSkills : [],
    phaseSpecs: i === 0 ? approvedPhases : [],
    phaseIndex: 0,
  }));
  return { units, isBoss, names };
}

// ---------------------------------------------------------------------------
// 单场模拟
// ---------------------------------------------------------------------------

function resolveEnemySkillDamageType(skill) {
  return skill.damageType ?? (skill.element ? 'magic' : 'physical');
}

/**
 * @returns {{ result: 'win'|'lose'|'timeout', rounds: number, hpLeftPct: number }}
 */
function simulate(nan, difficulty, accuracy, seed) {
  const rng = mulberry32(seed);
  const level = expectedLevelForNan(nan);
  const party = buildPartyUnits(nan, level);
  const { units: enemies } = buildEnemies(nan, level, difficulty);
  // 战斗上下文：伪装阶段识破次数（火眼金睛；神通被动中唯一影响数值的项）。
  const ctx = { seeThroughLeft: partySeeThroughUses(party) };

  let qi = 0;
  let combo = 0;
  let round = 0;

  const aliveParty = () => party.filter((p) => p.hp > 0);
  const aliveEnemies = () => enemies.filter((e) => e.hp > 0);
  const coreDown = () => party.some((p) => p.isCore && p.hp <= 0) || aliveParty().length === 0;

  while (round < ROUND_CAP) {
    round += 1;

    // —— 我方阶段：每名存活角色执行一次行动（1 题；合理技能优先，否则基础动作）——
    for (const actor of party) {
      if (actor.hp <= 0) continue;
      if (aliveEnemies().length === 0) break;
      const target = aliveEnemies()[0];
      // 决策在作答前（同 UI：当前气够才可选技能）。
      const skill = chooseSkill(actor, qi, party);
      if (rng() < accuracy) {
        combo += 1;
        actor.comboState = combo;
        qi = Math.min(COMBAT_RULES.maxQi, qi + qiGainFor(combo));
        if (skill) {
          qi = Math.max(0, qi - (skill.cost ?? 0));
          registerSkillUse(actor, skill); // 答对才登记冷却/次数（引擎同口径）
          applySkillEffect(actor, skill, target, combo, party, enemies, ctx);
        } else {
          const basic = actor.basicAction ?? { kind: 'physical', power: 1.0 };
          const damageType = basic.kind === 'spell' ? 'magic' : 'physical';
          const dmg = attributeDamage(actor, target, basic.power, comboMultiplier(combo), damageType);
          damageEnemy(ctx, target, dmg);
        }
      } else {
        combo = 0;
        actor.comboState = 0;
        if (skill) {
          // 技能答错：按 skillFailQiFactor 折耗气，不生效、不遭反击（同 executeSystemAction）。
          qi = Math.max(0, qi - Math.max(1, Math.ceil((skill.cost ?? 0) * COMBAT_RULES.skillFailQiFactor)));
        } else {
          // 答错遭反击 = max(1, round(敌将 ATK_eff × 0.6 × (1 − r物)))
          const enemy = aliveEnemies()[0];
          if (enemy) {
            const r = mitigation(actor.def, actor.level, 0);
            const counter = Math.max(1, Math.round(enemy.atk * COMBAT_RULES.counterPower * (1 - r)));
            actor.hp -= counter;
            if (actor.hp <= 0) actor.hp = 0;
          }
        }
      }
      // 行动结束：该角色技能冷却按自己的行动 tick（引擎 tickPartyActionTimers 同口径）。
      tickCooldowns(actor.cooldowns);
      if (aliveEnemies().length === 0 || coreDown()) break;
    }

    if (aliveEnemies().length === 0) {
      const totalMax = party.reduce((s, p) => s + p.maxHp, 0);
      const totalHp = party.reduce((s, p) => s + Math.max(0, p.hp), 0);
      return { result: 'win', rounds: round, hpLeftPct: totalMax > 0 ? totalHp / totalMax : 0 };
    }
    if (coreDown()) return { result: 'lose', rounds: round, hpLeftPct: 0 };

    // —— 敌方阶段：每只存活敌人攻击一次（我方答防守题）——
    for (const enemy of enemies) {
      if (enemy.hp <= 0) continue;
      const targets = aliveParty();
      if (targets.length === 0) break;
      // 技能抽取：同引擎 pickEnemySkill（冷却/次数/气血/阶段过滤 + weight 加权）；
      // 阶段攻击加成（atkPct 累计，伪装被识破后失效）。
      const skill = pickEnemySkill(enemy, rng);
      if (skill) registerEnemySkillUse(enemy, skill);
      const phaseMult = 1 + bossPhaseAtkPct(enemy);
      const power = skill && skill.power && skill.power > 0 ? skill.power : (skill ? 0 : 1);
      const damageType = skill ? resolveEnemySkillDamageType(skill) : 'physical';
      const scopeAll = skill?.scope === 'all';
      const hitTargets = scopeAll ? targets : [targets[Math.floor(rng() * targets.length)]];
      // 范围技能一次防守判定共用（引擎 applyEnemyAllScopeStep 同口径）。
      const defended = rng() < accuracy;
      if (defended) {
        combo += 1;
        qi = Math.min(COMBAT_RULES.maxQi, qi + qiGainFor(combo));
      } else {
        combo = 0;
      }
      const perfect = defended && combo >= COMBAT_RULES.perfectBlockCombo;
      for (const target of hitTargets) {
        let raw = 0;
        if (power > 0) {
          const attr = damageType === 'magic' ? enemy.mag : enemy.atk;
          const r = mitigation(damageType === 'magic' ? target.mdef : target.def, target.level, 0);
          raw = Math.max(1, Math.round(attr * power * phaseMult * (1 - r)));
        }
        let dmg = raw;
        if (perfect) {
          dmg = 0; // 完美格挡
        } else if (defended) {
          dmg = raw === 0 ? 0 : Math.max(1, Math.ceil(raw * (1 - COMBAT_RULES.defenseReduction)));
        }
        // 护盾（袈裟护体等）：目标侧减伤在防守减伤之后结算（damageUnit 顺序）。
        if (dmg > 0 && target.shield) {
          dmg = Math.max(1, Math.ceil(dmg * (1 - Math.min(1, target.shield.magnitude))));
        }
        if (dmg > 0) {
          target.hp -= dmg;
          if (target.hp <= 0) target.hp = 0;
        }
        // 受击反击（倒打一耙）：策略不主动选，但若有则按真实效果结算；范围攻击不触发（引擎同口径）。
        if (!scopeAll && dmg > 0 && target.hp > 0 && target.counterTurns > 0 && enemy.hp > 0) {
          const counterDmg = attributeDamage(target, enemy, target.counterPower ?? 0.8, 1, 'physical');
          damageEnemy(ctx, enemy, counterDmg);
        }
      }
      // 敌方行动结算结束统一 tick 其技能冷却（引擎 finish() 同口径）。
      tickCooldowns(enemy.cooldowns);
      if (coreDown()) break;
    }

    if (coreDown()) return { result: 'lose', rounds: round, hpLeftPct: 0 };
    if (aliveEnemies().length === 0) {
      const totalMax = party.reduce((s, p) => s + p.maxHp, 0);
      const totalHp = party.reduce((s, p) => s + Math.max(0, p.hp), 0);
      return { result: 'win', rounds: round, hpLeftPct: totalMax > 0 ? totalHp / totalMax : 0 };
    }

    // 回合结束：状态回合递减（ shields/counter/guard）+ 全队回气（九环锡杖 8% → +8）。
    for (const p of party) {
      if (p.shield) {
        p.shield.turns -= 1;
        if (p.shield.turns <= 0) p.shield = null;
      }
      if (p.counterTurns > 0) p.counterTurns -= 1;
      if (p.guardTurns > 0) p.guardTurns -= 1;
    }
    const regenPct = aliveParty().reduce((sum, p) => sum + (p.regenPct ?? 0), 0);
    if (regenPct > 0) {
      const gain = Math.ceil(COMBAT_RULES.maxQi * Math.min(1, regenPct));
      qi = Math.min(COMBAT_RULES.maxQi, qi + gain);
    }
  }
  return { result: 'timeout', rounds: ROUND_CAP, hpLeftPct: 0 };
}

// ---------------------------------------------------------------------------
// 81 关 × 3 难度 汇总
// ---------------------------------------------------------------------------

function levelKind(nan) {
  const entry = ENEMIES.levels[String(nan)];
  const foes = Array.isArray(entry.foes) && entry.foes.length ? new Set(entry.foes).size : 1;
  if (entry.kind === 'boss') return 'boss';
  return foes > 1 ? 'multi' : 'single';
}

function run() {
  const rows = [];
  let seedBase = 0x51ad0000;

  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    for (const difficulty of DIFFICULTIES) {
      const level = expectedLevelForNan(nan);
      const kind = levelKind(nan);
      const { units } = buildEnemies(nan, level, difficulty);
      const partyUnits = buildPartyUnits(nan, level);
      const partyCp = partyUnits.reduce((sum, u) => sum + combatPowerBreakdown(u).total, 0);
      const enemyCp = units.reduce((sum, u) => sum + combatPowerBreakdown(u).total, 0);

      // 全对（确定性，跑 1 次）
      const allCorrect = simulate(nan, difficulty, 1, (seedBase += 1));

      const winRates = {};
      const avgRoundsByAcc = {};
      const avgHpLeftByAcc = {};
      for (const acc of [0.85, 0.7]) {
        let wins = 0;
        let roundsSum = 0;
        let hpLeftSum = 0;
        for (let t = 0; t < TRIALS; t += 1) {
          const r = simulate(nan, difficulty, acc, seedBase + t * 7919 + Math.round(acc * 1000));
          if (r.result === 'win') {
            wins += 1;
            roundsSum += r.rounds;
            hpLeftSum += r.hpLeftPct;
          }
        }
        winRates[acc] = wins / TRIALS;
        avgRoundsByAcc[acc] = wins > 0 ? roundsSum / wins : null;
        avgHpLeftByAcc[acc] = wins > 0 ? hpLeftSum / wins : null;
      }
      seedBase += TRIALS * 7919;

      rows.push({
        nan,
        difficulty,
        kind,
        level,
        partySize: partyForNan(nan).length,
        partyCp,
        enemyCp,
        enemies: units.map((u) => ({
          name: u.name,
          maxHp: u.maxHp,
          atk: u.atk,
          mag: u.mag,
          def: u.def,
          mdef: u.mdef,
          spd: u.spd,
          cp: combatPowerBreakdown(u).total,
        })),
        allCorrectRounds: allCorrect.rounds,
        allCorrectResult: allCorrect.result,
        hpLeftPctAllCorrect: allCorrect.hpLeftPct,
        winRate85: winRates[0.85],
        winRate70: winRates[0.7],
        avgRounds85: avgRoundsByAcc[0.85],
        avgRounds70: avgRoundsByAcc[0.7],
        avgHpLeftPct85: avgHpLeftByAcc[0.85],
        avgHpLeftPct70: avgHpLeftByAcc[0.7],
      });
    }
  }

  return rows;
}

// ---------------------------------------------------------------------------
// 报告输出
// ---------------------------------------------------------------------------

const kindLabel = { single: '单敌普通', multi: '多敌普通', boss: 'Boss' };

function summarize(rows) {
  const out = {};
  for (const difficulty of DIFFICULTIES) {
    const rs = rows.filter((r) => r.difficulty === difficulty);
    const byKind = {};
    for (const kind of ['single', 'multi', 'boss']) {
      const ks = rs.filter((r) => r.kind === kind);
      if (ks.length === 0) continue;
      const rounds = ks.map((r) => r.allCorrectRounds).sort((a, b) => a - b);
      const w85 = ks.map((r) => r.winRate85);
      const w70 = ks.map((r) => r.winRate70);
      const mean = (values) => {
        const valid = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
        return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
      };
      byKind[kind] = {
        count: ks.length,
        roundsMin: rounds[0],
        roundsMedian: rounds[Math.floor(rounds.length / 2)],
        roundsMax: rounds[rounds.length - 1],
        winRate85Avg: w85.reduce((a, b) => a + b, 0) / w85.length,
        winRate70Avg: w70.reduce((a, b) => a + b, 0) / w70.length,
        winRate70Min: Math.min(...w70),
        winRate70MinNan: ks[w70.indexOf(Math.min(...w70))].nan,
        winRate85Min: Math.min(...w85),
        winRate85MinNan: ks[w85.indexOf(Math.min(...w85))].nan,
        partyCpAvg: mean(ks.map((r) => r.partyCp)),
        enemyCpAvg: mean(ks.map((r) => r.enemyCp)),
        avgHpLeftPct85: mean(ks.map((r) => r.avgHpLeftPct85)),
        avgHpLeftPct70: mean(ks.map((r) => r.avgHpLeftPct70)),
      };
    }
    out[difficulty] = byKind;
  }
  return out;
}

/** §10.1 阈值校验 */
function check(rows) {
  const problems = [];
  for (const r of rows) {
    const [lo, hi] = r.kind === 'boss' ? TARGETS.bossRounds : r.kind === 'multi' ? TARGETS.normalMultiRounds : TARGETS.normalSingleRounds;
    if (r.kind !== 'boss' && r.kind !== 'multi' && r.kind !== 'single') continue;
    if (r.difficulty === '基础') {
      // 阈值口径：回合目标只在「基础」难度校验；困难/地狱通过单调性 + 胜率区间检查
      // （见 THRESHOLD_POLICY_NOTE：issue #5 评论待确认，现行方案 A）。
      if (TARGETS.roundsOnlyOnBaseDifficulty && (r.allCorrectRounds < lo || r.allCorrectRounds > hi)) {
        problems.push(`第 ${r.nan} 难（${r.difficulty}·${kindLabel[r.kind]}）：全对 ${r.allCorrectRounds} 回合，目标 ${lo}–${hi}`);
      }
    }
    if (r.allCorrectRounds < TARGETS.minAllCorrectRounds) problems.push(`第 ${r.nan} 难（${r.difficulty}）：全对 ${r.allCorrectRounds} 回合，疑似一键胜利`);
    if (r.winRate70 < TARGETS.minWinRate70) problems.push(`第 ${r.nan} 难（${r.difficulty}）：70% 正确率胜率 ${(r.winRate70 * 100).toFixed(1)}%，接近必败`);
    if (r.winRate70 > TARGETS.maxWinRate70) problems.push(`第 ${r.nan} 难（${r.difficulty}）：70% 正确率胜率 ${(r.winRate70 * 100).toFixed(1)}%，几乎一键胜利`);
  }
  // 单调性：同一难，越难不能越简单（全对回合数不下降；85% 胜率不上升）
  for (let nan = 1; nan <= TOTAL_LEVELS; nan += 1) {
    const rs = DIFFICULTIES.map((d) => rows.find((r) => r.nan === nan && r.difficulty === d));
    for (let i = 1; i < rs.length; i += 1) {
      if (rs[i].allCorrectRounds < rs[i - 1].allCorrectRounds) {
        problems.push(`第 ${nan} 难：${DIFFICULTIES[i]} 全对 ${rs[i].allCorrectRounds} 回合 < ${DIFFICULTIES[i - 1]} ${rs[i - 1].allCorrectRounds} 回合（难度不单调）`);
      }
      if (rs[i].winRate85 > rs[i - 1].winRate85 + WIN_RATE85_TOLERANCE) {
        problems.push(`第 ${nan} 难：${DIFFICULTIES[i]} 85% 胜率 ${(rs[i].winRate85 * 100).toFixed(1)}% > ${DIFFICULTIES[i - 1]} ${(rs[i - 1].winRate85 * 100).toFixed(1)}%（难度不单调，容差 ${WIN_RATE85_TOLERANCE * 100}pp）`);
      }
    }
  }
  return problems;
}

function renderMarkdown(rows, summary, problems) {
  const lines = [];
  const pct = (value) => (typeof value === 'number' && Number.isFinite(value) ? `${(value * 100).toFixed(0)}%` : '—');
  lines.push('# 战力平衡报告（西行战力录 · issue #5 P1）');
  lines.push('');
  lines.push('> 本文件由 `node scripts/balance-report.mjs` 生成，请勿手改。');
  lines.push('> 输入：`config/party.json`、`config/enemies.json`、`config/equipment.json`、`config/skills_rpg.json`、`config/divine_arts.json`（仅取火眼金睛 seeThrough）、`config/combat_rules.json`、`config/progression_rules.json`（与游戏同一份数据）。');
  lines.push('> 口径：按「每难基础难度首通 +40 灵力」推算进入第 N 难的期望队伍等级；对 81 关 × 3 难度各跑 300 次（85% / 70% 正确率）与 1 次全对；每回合每名角色执行一次行动（1 题）：气够时按「合理技能」贪心策略施放已审核主动技能（伤害技能按 power×hits 选最高；治疗类技能在队友 <50% 气血时优先；多人队任一队员 <50% 气血且无护盾时唐僧施放袈裟护体），否则执行基础动作（唐僧诵经 0.7×MAG 法术）；敌方每只存活敌人攻击一次（我方答防守题）。');
  lines.push('> 公式：物理 ATK×power×连对×(1+增伤)×(1−r物)、法术 MAG×power×连对×(1+增伤)×(1−r法)，K(L)=120+10L、r=min(0.75, DEF/(DEF+K))；技能计入共享气池（答对 +20、连对每层额外 +10、回合结束九环锡杖回气 8%、技能伤害按 skillComboBonusPerLayer 0.25/连对层计、答错按 20% 折耗气且不遭反击）；反击=敌 ATK_eff×0.6×(1−r物)；敌方伤害同属性公式（不乘难度百分比，难度只缩放敌人数值）；含已生效装备/被动。');
  lines.push('> 战力（CP）：与 `src/domain/rpg/power.ts` `computeCombatPower` 同一口径（含装备/被动叠加后面板，total = 已舍入分项之和）；队伍 CP = 上场队员 CP 之和，敌方 CP = 本关出场敌将 CP 之和。');
  lines.push('> 剩余气血：全对 1 次的剩余气血；85% / 70% 列为各 300 次模拟中**胜场**的平均剩余气血（败场不计入）。');
  lines.push('> 建模范围（四体系）：仅「技能」体系（`skills_rpg.json` 20 条：effects 多效果波次、伤害/多段/破防/vsTrait/护盾/护法/反击/治疗按引擎同口径结算，遵守 cooldownTurns/usesPerBattle）与敌方技能入模（引擎 pickEnemySkill 同口径：冷却/次数/气血门槛/phaseMin/weight 加权，scope=all 全体分摊一次防守判定；Boss 阶段阈值进入 + atkPct/dmgTakenPct 累计 + 致命跨阶段留 1 血 + 伪装被火眼金睛识破后失效）；双方状态效果（灼烧/眩晕/减攻等 status）、毫毛分身、变化形态与法宝（宝物）/主动神通/道具暂不建模（需要携带/拥有/次数假设；P1 退出条件为「先用现有技能」；敌方 status 技能按 power=0 白卷近似其节奏成本）；策略不主动选 guard/counter/变化/分身 类技能（效果已实现的不主动选择）；白龙马按 P1 当前队伍阵容计入。');
  lines.push(`> ${THRESHOLD_POLICY_NOTE}`);
  lines.push('');
  lines.push('## 1. 摘要（按难度 × 关卡类型）');
  lines.push('');
  lines.push('| 难度 | 类型 | 关数 | 全对回合数（min / 中位 / max） | 队伍 CP 均值 | 敌方 CP 均值 | 85% 胜率均值 | 85% 剩血均值 | 70% 胜率均值（最低关） | 70% 剩血均值 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const d of DIFFICULTIES) {
    for (const kind of ['single', 'multi', 'boss']) {
      const b = summary[d][kind];
      if (!b) continue;
      lines.push(`| ${d} | ${kindLabel[kind]} | ${b.count} | ${b.roundsMin} / ${b.roundsMedian} / ${b.roundsMax} | ${b.partyCpAvg !== null ? Math.round(b.partyCpAvg) : '—'} | ${b.enemyCpAvg !== null ? Math.round(b.enemyCpAvg) : '—'} | ${(b.winRate85Avg * 100).toFixed(1)}% | ${pct(b.avgHpLeftPct85)} | ${(b.winRate70Avg * 100).toFixed(1)}%（第 ${b.winRate70MinNan} 难 ${(b.winRate70Min * 100).toFixed(1)}%） | ${pct(b.avgHpLeftPct70)} |`);
    }
  }
  lines.push('');
  lines.push('## 2. 阈值校验（§10.1）');
  lines.push('');
  lines.push(`> ${THRESHOLD_POLICY_NOTE}`);
  lines.push('');
  const baseProblems = problems.filter((p) => p.includes('目标'));
  const otherProblems = problems.filter((p) => !p.includes('目标'));
  lines.push('### 2.1 基础难度 · 回合目标校验（§5.5：单敌 3 / 多敌 3–4 / Boss 4–5，全对）');
  lines.push('');
  lines.push('> 回合目标**仅适用于基础难度**（维护者确认 · 方案 A）；困难/地狱不套回合硬上限。');
  lines.push('');
  if (baseProblems.length === 0) {
    lines.push('基础难度回合目标：**通过**（81 关 × 全对 全部落在目标区间）。');
  } else {
    lines.push(`基础难度回合目标：**未通过 ${baseProblems.length} 条**`);
    lines.push('');
    for (const p of baseProblems.slice(0, 60)) lines.push(`- ${p}`);
    if (baseProblems.length > 60) lines.push(`- …（其余 ${baseProblems.length - 60} 条见 JSON）`);
  }
  lines.push('');
  lines.push('### 2.2 困难/地狱 · 单调与胜率区间校验');
  lines.push('');
  lines.push(`> ① 全对回合单调：基础 ≤ 困难 ≤ 地狱；② 85% 正确率胜率单调不升（容差 ±${Math.round(WIN_RATE85_TOLERANCE * 100)} 个百分点，300 次蒙特卡洛抽样误差，报告中注明）；③ 三档 70% 正确率胜率均在 ${Math.round(TARGETS.minWinRate70 * 100)}%–${Math.round(TARGETS.maxWinRate70 * 100)}% 内；④ 全对回合 ≥ ${TARGETS.minAllCorrectRounds}（杜绝一键通关）。`);
  lines.push('');
  if (otherProblems.length === 0) {
    lines.push('困难/地狱单调与胜率区间：**通过**（81 关 × 三档 无违规）。');
  } else {
    lines.push(`困难/地狱单调与胜率区间：**未通过 ${otherProblems.length} 条**`);
    lines.push('');
    for (const p of otherProblems.slice(0, 60)) lines.push(`- ${p}`);
    if (otherProblems.length > 60) lines.push(`- …（其余 ${otherProblems.length - 60} 条见 JSON）`);
  }
  lines.push('');
  lines.push('### 2.3 口径与已知现象');
  lines.push('');
  lines.push('- **回合目标只适用基础难度**：§9.3 已确认难度只缩放敌人数值（基础 1.0 / 困难 1.4 / 地狱 2.0）；若三档都卡 4–5 回合，基础 Boss 必须压到 2–3 回合，反与 §5.5 冲突。');
  const abyssBoss = rows.filter((r) => r.difficulty === '地狱' && r.kind === 'boss').map((r) => r.allCorrectRounds);
  const abyssBossRange = `${Math.min(...abyssBoss)}–${Math.max(...abyssBoss)}`;
  const hardBoss = rows.filter((r) => r.difficulty === '困难' && r.kind === 'boss').map((r) => r.allCorrectRounds);
  const baseBoss = rows.filter((r) => r.difficulty === '基础' && r.kind === 'boss').map((r) => r.allCorrectRounds);
  lines.push(`- **地狱 Boss 全对回合高于基础属预期现象，不是缺陷**：当前包 基础 Boss ${Math.min(...baseBoss)}–${Math.max(...baseBoss)} 回合 / 困难 ${Math.min(...hardBoss)}–${Math.max(...hardBoss)} / **地狱 Boss ${abyssBossRange} 回合**（维护者确认时点为 6–7；技能入模＋按基础目标重标后回落）。地狱难度来自更长回合、更高数值与更低容错，不靠纯加血拖时长。若未来调整使地狱 Boss 超过 7 回合，需回到 issue #5 重新说明，不得在脚本里静默放宽。`);
  lines.push(`- **85% 胜率单调容差 ±${Math.round(WIN_RATE85_TOLERANCE * 100)} 个百分点**：每格 300 次蒙特卡洛抽样（二项标准差 ≤ 2.9 个百分点），容差覆盖抽样误差；严格单调要求见 2.2 的检查项。`);
  lines.push('- 确认记录：issue #5 评论 https://github.com/Gamewl/xixing-wendao/issues/5#issuecomment-8285359291 （方案 A）。');
  lines.push('');
  lines.push('## 3. 逐关明细（81 关 × 3 难度）');
  lines.push('');
  lines.push('| 难 | 类型 | 队伍等级 | 人数 | 难度 | 队伍 CP | 敌方 CP | 全对回合 | 全对剩余气血 | 85% 胜率 | 85% 剩血 | 70% 胜率 | 70% 剩血 | 敌将（HP / CP） |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    const foes = r.enemies.map((e) => `${e.name}(${e.maxHp}/${e.cp})`).join(' ');
    lines.push(`| ${r.nan} | ${kindLabel[r.kind]} | Lv.${r.level} | ${r.partySize} | ${r.difficulty} | ${r.partyCp} | ${r.enemyCp} | ${r.allCorrectRounds} | ${(r.hpLeftPctAllCorrect * 100).toFixed(0)}% | ${(r.winRate85 * 100).toFixed(0)}% | ${pct(r.avgHpLeftPct85)} | ${(r.winRate70 * 100).toFixed(0)}% | ${pct(r.avgHpLeftPct70)} | ${foes} |`);
  }
  lines.push('');
  return lines.join('\n');
}

function main() {
  const args = new Set(process.argv.slice(2));
  const quiet = args.has('--quiet');
  const doCheck = args.has('--check');

  const rows = run();
  const summary = summarize(rows);
  const problems = check(rows);

  const md = renderMarkdown(rows, summary, problems);
  const json = {
    generatedBy: 'scripts/balance-report.mjs',
    targets: TARGETS,
    thresholdPolicyNote: THRESHOLD_POLICY_NOTE,
    modelScope: {
      systemsModeled: ['skills(20,effects-waves,cooldowns,usesPerBattle)', 'enemy-skills(pickEnemySkill: cooldown/uses/hp-gates/phaseMin/weight/scope=all)', 'boss-phases(atkPct/dmgTakenPct/1hp-survival/disguise-reveal)'],
      systemsNotModeled: ['treasures', 'divine-arts-active', 'items', 'status-effects(burn/poison/stun/attackDown/...)', 'clones', 'forms'],
      hpLeftForAccuracy: 'wins-only average hpLeftPct over 300 trials',
      cpFormula: 'computeCombatPower (sum of rounded parts)',
    },
    trials: TRIALS,
    summary,
    problems,
    rows,
  };

  fs.writeFileSync(path.join(ROOT, REPORT_MD), md);
  fs.writeFileSync(path.join(ROOT, REPORT_JSON), JSON.stringify(json, null, 2));

  if (!quiet) {
    console.log(`已写 ${REPORT_MD} / ${REPORT_JSON}`);
    console.log('');
    console.log('难度  类型      全对回合(最小/中位/最大)  85%胜率均值  70%胜率均值');
    for (const d of DIFFICULTIES) {
      for (const kind of ['single', 'multi', 'boss']) {
        const b = summary[d][kind];
        if (!b) continue;
        console.log(`${d.padEnd(4)}  ${kindLabel[kind].padEnd(6)}  ${String(b.roundsMin).padStart(2)} / ${String(b.roundsMedian).padStart(2)} / ${String(b.roundsMax).padStart(2)}          ${(b.winRate85Avg * 100).toFixed(1).padStart(5)}%       ${(b.winRate70Avg * 100).toFixed(1).padStart(5)}%`);
      }
    }
    console.log('');
    console.log(`阈值校验：${problems.length === 0 ? '通过' : `未通过（${problems.length} 条）`}`);
    for (const p of problems.slice(0, 12)) console.log('  - ' + p);
    if (problems.length > 12) console.log(`  … 其余 ${problems.length - 12} 条见 JSON`);
  }

  if (doCheck && problems.length > 0) process.exitCode = 1;
}

export  {
  TARGETS,
  ENEMIES,
  buildEnemies,
  buildPartyUnits,
  check,
  expectedLevelForNan,
  levelKind,
  simulate,
  summarize,
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
