import { COMBAT_RULES, ENEMIES_CONFIG } from '../../config/gameConfig';
import type { EnemyLevelDef } from '../../config/gameConfig';
import type { Difficulty } from '../../data/types';
import { emptyMods } from './combat';
import type { BossPhaseSpec, EnemySkillSpec, UnitStats } from './combat';

/**
 * 81 难敌方生成（v0.3.0 M3）：
 * - 读取 config/enemies.json（主敌 foe / 不重复阵容 foes / 数量 / 基础属性 / 元素 / 弱点 / Boss 机制 / 出处）；
 * - 同一关卡内每个角色只出现一次：多敌关卡使用 foes 中的不同角色（如镇元大仙 + 清风 + 明月），绝不按数量复制主敌；
 * - 属性按队伍等级与难度缩放（配置为基础值 Lv.1）；
 * - Boss 技能仅在 audit=approved 后注入战斗（候选区仅展示，机制不生效），且只挂给主敌（foes[0]），
 *   其他同名/同行敌人不会冒用主敌技能；
 * - 配置缺失时回退旧的程序化配平，保证永不白屏。
 */

export interface EnemyBuildResult {
  units: UnitStats[];
  skills: Record<string, EnemySkillSpec[]>;
  isBoss: boolean;
  bossName: string | null;
  mechanic: { name: string; description: string; breakBy: string } | null;
  /** Boss 阶段配置（enemyId → 阶段列表；场景注入 state.bossPhaseSpecs） */
  phases: Record<string, BossPhaseSpec[]>;
}

export function getEnemyConfig(
  nan: number,
  config: { levels: Record<string, EnemyLevelDef> } = ENEMIES_CONFIG,
): EnemyLevelDef | undefined {
  return config.levels[String(nan)];
}

/** 本关实际出场的敌方阵容（去重后的角色名列表；简报与战斗同一口径）。 */
export function enemyLineupForNan(
  nan: number,
  config: { levels: Record<string, EnemyLevelDef> } = ENEMIES_CONFIG,
): string[] {
  const entry = getEnemyConfig(nan, config);
  if (!entry) return [];
  const lineup = Array.isArray(entry.foes)
    ? entry.foes.filter((name): name is string => typeof name === 'string' && name.trim().length > 0).map((name) => name.trim())
    : [];
  if (lineup.length > 0) return [...new Set(lineup)];
  return entry.foe ? [entry.foe] : [];
}

/** 敌方数量（单源口径：简报与战斗共用，取本关阵容长度，避免复制同名敌人）。 */
export function enemyCountForNan(nan: number, config: { levels: Record<string, EnemyLevelDef> } = ENEMIES_CONFIG): number {
  const entry = getEnemyConfig(nan, config);
  if (entry) return Math.max(1, enemyLineupForNan(nan, config).length);
  return nan <= 16 ? 1 : nan % 3 === 0 ? 3 : 2;
}

/** 敌方等级缩放（配置为基础值 Lv.1）。 */
function scaleForLevel(base: number, level: number, perLevel: number): number {
  return Math.ceil(base * (1 + Math.max(0, level - 1) * perLevel));
}

export function buildEnemyUnits(
  nan: number,
  enemyLevel: number,
  difficulty: Difficulty,
  config: { levels: Record<string, EnemyLevelDef> } = ENEMIES_CONFIG,
): EnemyBuildResult {
  const entry = getEnemyConfig(nan, config);
  const mult = COMBAT_RULES.difficultyMultipliers[difficulty];
  const level = Math.max(1, Math.floor(enemyLevel));

  if (!entry) {
    // 配置缺失回退（应与旧程序化配平一致）。
    const count = enemyCountForNan(nan);
    const units: UnitStats[] = [];
    for (let i = 0; i < count; i += 1) {
      const hp = Math.max(24, Math.round((46 + nan * 1.6) * (1 + level * 0.12)));
      const atk = Math.max(8, Math.round((12 + nan * 0.55) * (1 + level * 0.1)));
      const def = Math.max(2, Math.round((3 + nan * 0.22) * (1 + level * 0.08)));
      units.push({
        id: `enemy-${nan}-${i}`,
        name: count > 1 ? `劫主${i + 1}` : '劫主',
        portraitKey: '劫主',
        level,
        maxHp: Math.ceil(hp * mult),
        hp: Math.ceil(hp * mult),
        mp: 0,
        maxMp: 0,
        atk: Math.ceil(atk * mult),
        mag: Math.ceil(atk * mult),
        def: Math.ceil(def * mult),
        mdef: Math.ceil(def * mult),
        spd: Math.ceil(90 + 0.2 * (level - 1)),
        isCore: false,
        isEnemy: true,
        statuses: [],
        mods: emptyMods(),
      });
    }
    return { units, skills: {}, isBoss: false, bossName: null, mechanic: null, phases: {} };
  }

  // Boss 以 kind=boss 或配置了阶段机制（如第 1 难心魔）为准，避免原典外的教学 Boss 漏掉阶段/抗性。
  const isBoss = entry.kind === 'boss' || (entry.mechanic?.phases?.length ?? 0) > 0;
  // 阵容以 foes 为准；缺失时退回单个主敌，绝不按 count 复制同名角色。
  const lineup = enemyLineupForNan(nan, config);
  const names = lineup.length > 0 ? lineup : [entry.foe];
  const units: UnitStats[] = [];
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i]!;
    const hp = scaleForLevel(entry.base.hp, level, 0.12);
    const atk = scaleForLevel(entry.base.atk, level, 0.1);
    const def = scaleForLevel(entry.base.def, level, 0.08);
    // P1 派生默认：enemies.json 暂未配置 mag/mdef/spd 时，mag=atk、mdef=def、spd=90（+0.2/级）；
    // P2 敌方名册（enemy_roster）会为每个敌将覆盖独立值。
    const mag = scaleForLevel(entry.base.mag ?? entry.base.atk, level, 0.1);
    const mdef = scaleForLevel(entry.base.mdef ?? entry.base.def, level, 0.08);
    const spd = Math.ceil((entry.base.spd ?? 90) + 0.2 * (level - 1));
    units.push({
      id: `enemy-${nan}-${i}`,
      name,
      portraitKey: name,
      level,
      maxHp: Math.ceil(hp * mult),
      hp: Math.ceil(hp * mult),
      mp: 0,
      maxMp: 0,
      atk: Math.ceil(atk * mult),
      mag: Math.ceil(mag * mult),
      def: Math.ceil(def * mult),
      mdef: Math.ceil(mdef * mult),
      spd,
      isCore: false,
      isEnemy: true,
      kind: entry.kind,
      // Boss 关单位：Boss 标记 + 控制抗性（同种控制一场最多 2 次且截断 1 回合）
      ...(isBoss ? { isBoss: true, controlResist: true } : {}),
      ...(entry.traits && entry.traits.length > 0 ? { traits: [...entry.traits] } : {}),
      statuses: [],
      mods: emptyMods(),
    });
  }
  // Boss/主敌技能仅审核后生效（候选区只展示机制说明），且只注入主敌（阵容首位），
  // 同行其他角色不使用主敌的招牌技能。
  const skills: Record<string, EnemySkillSpec[]> = {};
  const phases: Record<string, BossPhaseSpec[]> = {};
  if (entry.source.audit === 'approved') {
    const approved = entry.skills.filter((s) => s.source.audit === 'approved');
    const primary = units[0];
    if (approved.length > 0 && primary) {
      skills[primary.id] = approved.map((s) => ({
        id: s.id,
        name: s.name,
        power: s.power,
        element: s.element ?? undefined,
        damageType: s.damageType,
        status: (s.status as EnemySkillSpec['status']) ?? undefined,
        magnitude: s.magnitude,
        turns: s.turns,
        scope: s.scope,
        weight: s.weight,
        cooldownTurns: s.cooldownTurns,
        usesPerBattle: s.usesPerBattle,
        hpBelowPct: s.hpBelowPct,
        hpAbovePct: s.hpAbovePct,
        phaseMin: s.phaseMin,
      }));
    }
    if (primary && entry.mechanic?.phases && entry.mechanic.phases.length > 0) {
      phases[primary.id] = entry.mechanic.phases;
    }
  }
  return {
    units,
    skills,
    isBoss,
    bossName: isBoss ? entry.foe : null,
    mechanic: entry.mechanic,
    phases,
  };
}
