#!/usr/bin/env node
/**
 * 战力平衡报告（issue #5 §10.1）
 *
 * 输入：config/party.json、config/enemies.json、config/combat_rules.json、
 *       config/difficulty_rules.json、config/progression_rules.json（与游戏同一份数据）
 * 输出：
 *   - 控制台摘要
 *   - docs/26_战力平衡报告.md（人读）
 *   - docs/26_战力平衡报告.json（机器读）
 *
 * 用法：
 *   node scripts/balance-report.mjs              生成报告（不校验）
 *   node scripts/balance-report.mjs --check      额外按 §10.1 阈值校验（超阈值退出码 1）
 *   node scripts/balance-report.mjs --quiet      只写文件，不打印摘要
 *
 * 模型口径（基线 · V2.3 比例制）：
 *   - 我方每回合每名存活角色普攻一次（每行动答 1 题）；敌方每只存活敌人攻击一次（我方答防守题）；
 *   - 答对概率按 accuracy 注入：全对 / 85% / 70%；防守题同样按该概率答对；
 *   - 基线不模拟四体系（技能/法宝/神通/装备被动）——它是「只靠普攻」的下限；
 *   - 敌方按 enemies.json 本关 base × 等级成长 × 难度倍率（与 src/domain/rpg/enemies.ts 同口径）；
 *   - 等级：按「每难基础难度首通 +40 灵力」（progression_rules / levelFromExp）推算进入第 N 难时
 *     的期望队伍等级。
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

const DIFFICULTIES = ['基础', '困难', '地狱'];
const TRIALS = 300;
const ROUND_CAP = 200;
const TOTAL_LEVELS = 81;
const REPORT_MD = 'docs/26_战力平衡报告.md';
const REPORT_JSON = 'docs/26_战力平衡报告.json';

// 目标阈值（issue #5 §5.5 / §10.1；最终以评审冻结为准）
const TARGETS = {
  normalSingleRounds: [3, 3],   // 单敌普通关：全对约 3 回合
  normalMultiRounds: [3, 4],    // 多敌普通关：全对 3–4 回合
  bossRounds: [4, 5],           // Boss 关：全对 4–5 回合
  minWinRate70: 0.05,           // 任何关卡不可必败
  maxWinRate70: 0.98,           // 任何关卡不可一键胜利
  minAllCorrectRounds: 2,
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

/** 同 src/domain/rpg/combat.ts statsForLevel（基线：hp/atk/def/hit 线性成长） */
function partyForNan(nan) {
  return PARTY.characters
    .filter((c) => c.joinNan === 1 || nan > c.joinNan)
    .sort((a, b) => a.joinNan - b.joinNan);
}

/** 同 src/domain/rpg/enemies.ts buildEnemyUnits（等级 × 难度缩放） */
const ENEMY_GROWTH = { hp: 0.12, atk: 0.1, def: 0.08 };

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

  // 敌方技能：仅 approved（与 enemies.ts 同口径），只挂给主敌（阵容首位）
  const approvedSkills = (entry.source && entry.source.audit === 'approved')
    ? (entry.skills || []).filter((s) => s.source && s.source.audit === 'approved')
    : [];

  const units = names.map((name, i) => ({
    id: `enemy-${nan}-${i}`,
    name,
    isPrimary: i === 0,
    maxHp: Math.ceil(hpBase * mult),
    hp: Math.ceil(hpBase * mult),
    atk: Math.ceil(atkBase * mult),
    def: Math.ceil(defBase * mult),
    skills: i === 0 ? approvedSkills : [],
  }));
  return { units, isBoss, names };
}

/** 同 src/domain/rpg/combat.ts comboMultiplier */
function comboMultiplier(consecutiveCorrect) {
  const tiers = COMBAT_RULES.comboMultipliers;
  if (consecutiveCorrect <= 0) return 0;
  return tiers[Math.min(consecutiveCorrect - 1, tiers.length - 1)] ?? tiers[tiers.length - 1] ?? 1;
}

/** 同 src/domain/rpg/combat.ts rhythmicDamage（基线：pct 制 · 普攻 power=1） */
function rhythmicDamage(targetMaxHp, pct, comboMult) {
  return Math.max(1, Math.ceil(targetMaxHp * pct * Math.max(1, comboMult)));
}

/** 同 src/domain/rpg/combat.ts enemyHitDamage（基线：目标最大气血 × enemyDamagePct × 难度 × power） */
function enemyHitDamage(targetMaxHp, difficulty, power) {
  const pct = COMBAT_RULES.enemyDamagePct * COMBAT_RULES.difficultyMultipliers[difficulty] * Math.max(0.1, power);
  return Math.max(1, Math.ceil(targetMaxHp * pct));
}

// ---------------------------------------------------------------------------
// 单场模拟
// ---------------------------------------------------------------------------

/**
 * @returns {{ result: 'win'|'lose'|'timeout', rounds: number, hpLeftPct: number }}
 */
function simulate(nan, difficulty, accuracy, seed) {
  const rng = mulberry32(seed);
  const diffMult = COMBAT_RULES.difficultyMultipliers[difficulty];
  const level = expectedLevelForNan(nan);
  const chars = partyForNan(nan);
  const scale = (v, g) => Math.round(v + g * (level - 1));

  const party = chars.map((c) => {
    const maxHp = scale(c.base.hp, c.growth.hp);
    return {
      id: c.id,
      name: c.name,
      isCore: c.role === 'core',
      maxHp,
      hp: maxHp,
    };
  });
  const { units: enemies, isBoss } = buildEnemies(nan, level, difficulty);

  const partySize = Math.max(1, party.length);
  const roundsFactor = isBoss ? 1.5 : 1;
  const pct = 1 / (3 * partySize * roundsFactor);

  let combo = 0;
  let round = 0;

  const aliveParty = () => party.filter((p) => p.hp > 0);
  const aliveEnemies = () => enemies.filter((e) => e.hp > 0);
  const coreDown = () => party.some((p) => p.isCore && p.hp <= 0) || aliveParty().length === 0;

  while (round < ROUND_CAP) {
    round += 1;

    // —— 我方阶段：每名存活角色行动一次（普攻，每行动 1 题）——
    for (const actor of party) {
      if (actor.hp <= 0) continue;
      if (aliveEnemies().length === 0) break;
      if (rng() < accuracy) {
        combo += 1;
        const target = aliveEnemies()[0];
        const dmg = rhythmicDamage(target.maxHp, pct, comboMultiplier(combo));
        target.hp -= dmg;
        if (target.hp <= 0) target.hp = 0;
      } else {
        combo = 0; // 答错 → 连对清零 + 遭反击（counterPct × 难度）
        const counter = Math.max(1, Math.ceil(actor.maxHp * COMBAT_RULES.counterPct * diffMult));
        actor.hp -= counter;
        if (actor.hp <= 0) actor.hp = 0;
      }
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
      const target = targets[Math.floor(rng() * targets.length)];
      let power = 1;
      if (enemy.skills.length > 0) {
        const skill = enemy.skills[Math.floor(rng() * enemy.skills.length)];
        power = skill.power && skill.power > 0 ? skill.power : 0;
      }
      const raw = power === 0 ? 0 : enemyHitDamage(target.maxHp, difficulty, power);
      let dmg = raw;
      const defended = rng() < accuracy;
      if (defended) {
        combo += 1;
        if (combo >= COMBAT_RULES.perfectBlockCombo) {
          dmg = 0; // 完美格挡
        } else {
          dmg = raw === 0 ? 0 : Math.max(1, Math.ceil(raw * (1 - COMBAT_RULES.defenseReduction)));
        }
      } else {
        combo = 0;
      }
      if (dmg > 0) {
        target.hp -= dmg;
        if (target.hp <= 0) target.hp = 0;
      }
      if (coreDown()) break;
    }

    if (coreDown()) return { result: 'lose', rounds: round, hpLeftPct: 0 };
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

      // 全对（确定性，跑 1 次）
      const allCorrect = simulate(nan, difficulty, 1, (seedBase += 1));

      const winRates = {};
      const avgRoundsByAcc = {};
      for (const acc of [0.85, 0.7]) {
        let wins = 0;
        let roundsSum = 0;
        for (let t = 0; t < TRIALS; t += 1) {
          const r = simulate(nan, difficulty, acc, seedBase + t * 7919 + Math.round(acc * 1000));
          if (r.result === 'win') {
            wins += 1;
            roundsSum += r.rounds;
          }
        }
        winRates[acc] = wins / TRIALS;
        avgRoundsByAcc[acc] = wins > 0 ? roundsSum / wins : null;
      }
      seedBase += TRIALS * 7919;

      rows.push({
        nan,
        difficulty,
        kind,
        level,
        partySize: partyForNan(nan).length,
        enemies: units.map((u) => ({ name: u.name, maxHp: u.maxHp, atk: u.atk, def: u.def })),
        allCorrectRounds: allCorrect.rounds,
        allCorrectResult: allCorrect.result,
        hpLeftPctAllCorrect: allCorrect.hpLeftPct,
        winRate85: winRates[0.85],
        winRate70: winRates[0.7],
        avgRounds85: avgRoundsByAcc[0.85],
        avgRounds70: avgRoundsByAcc[0.7],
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
      // 目标区间在「基础」难度上校验；困难/地狱通过单调性检查
      if (r.allCorrectRounds < lo || r.allCorrectRounds > hi) {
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
      if (rs[i].winRate85 > rs[i - 1].winRate85 + 0.05) {
        problems.push(`第 ${nan} 难：${DIFFICULTIES[i]} 85% 胜率 ${(rs[i].winRate85 * 100).toFixed(1)}% > ${DIFFICULTIES[i - 1]} ${(rs[i - 1].winRate85 * 100).toFixed(1)}%（难度不单调）`);
      }
    }
  }
  return problems;
}

function renderMarkdown(rows, summary, problems) {
  const lines = [];
  lines.push('# 战力平衡报告（西行战力录 · issue #5 P1）');
  lines.push('');
  lines.push('> 本文件由 `node scripts/balance-report.mjs` 生成，请勿手改。');
  lines.push('> 输入：`config/party.json`、`config/enemies.json`、`config/combat_rules.json`、`config/progression_rules.json`（与游戏同一份数据）。');
  lines.push('> 口径：按「每难基础难度首通 +40 灵力」推算进入第 N 难的期望队伍等级；对 81 关 × 3 难度各跑 300 次（85% / 70% 正确率）与 1 次全对；每回合每名角色普攻一次（1 题），敌方每只存活敌人攻击一次（我方答防守题）。');
  lines.push('> 基线：V2.3.x 比例制（伤害 = 目标最大气血 × 每题比例；敌方伤害 = 目标最大气血 × 12% × 难度）；**不含四体系技能/法宝/神通/装备被动**，是「只靠普攻」的下限。');
  lines.push('');
  lines.push('## 1. 摘要（按难度 × 关卡类型）');
  lines.push('');
  lines.push('| 难度 | 类型 | 关数 | 全对回合数（min / 中位 / max） | 85% 胜率均值 | 70% 胜率均值（最低关） |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const d of DIFFICULTIES) {
    for (const kind of ['single', 'multi', 'boss']) {
      const b = summary[d][kind];
      if (!b) continue;
      lines.push(`| ${d} | ${kindLabel[kind]} | ${b.count} | ${b.roundsMin} / ${b.roundsMedian} / ${b.roundsMax} | ${(b.winRate85Avg * 100).toFixed(1)}% | ${(b.winRate70Avg * 100).toFixed(1)}%（第 ${b.winRate70MinNan} 难 ${(b.winRate70Min * 100).toFixed(1)}%） |`);
    }
  }
  lines.push('');
  lines.push('## 2. 阈值校验（§10.1）');
  lines.push('');
  if (problems.length === 0) {
    lines.push('校验通过：无问题。');
  } else {
    lines.push(`**未通过：共 ${problems.length} 条。**`);
    lines.push('');
    for (const p of problems.slice(0, 60)) lines.push(`- ${p}`);
    if (problems.length > 60) lines.push(`- …（其余 ${problems.length - 60} 条见 JSON）`);
  }
  lines.push('');
  lines.push('## 3. 逐关明细（81 关 × 3 难度）');
  lines.push('');
  lines.push('| 难 | 类型 | 队伍等级 | 人数 | 难度 | 全对回合 | 全对剩余气血 | 85% 胜率 | 70% 胜率 | 敌将（HP） |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    const foes = r.enemies.map((e) => `${e.name}(${e.maxHp})`).join(' ');
    lines.push(`| ${r.nan} | ${kindLabel[r.kind]} | Lv.${r.level} | ${r.partySize} | ${r.difficulty} | ${r.allCorrectRounds} | ${(r.hpLeftPctAllCorrect * 100).toFixed(0)}% | ${(r.winRate85 * 100).toFixed(0)}% | ${(r.winRate70 * 100).toFixed(0)}% | ${foes} |`);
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
  const json = { generatedBy: 'scripts/balance-report.mjs', targets: TARGETS, trials: TRIALS, summary, problems, rows };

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

main();
