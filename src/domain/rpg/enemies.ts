import { COMBAT_RULES, ENEMIES_CONFIG } from '../../config/gameConfig';
import type { EnemyLevelDef } from '../../config/gameConfig';
import type { Difficulty } from '../../data/types';
import { emptyMods } from './combat';
import type { EnemySkillSpec, UnitStats } from './combat';

/**
 * 81 难敌方生成（v0.3.0 M3）：
 * - 读取 config/enemies.json（foe/数量/基础属性/元素/弱点/Boss 机制/出处）；
 * - 属性按队伍等级与难度缩放（配置为基础值 Lv.1）；
 * - Boss 技能仅在 audit=approved 后注入战斗（候选区仅展示，机制不生效）；
 * - 配置缺失时回退旧的程序化配平，保证永不白屏。
 */

export interface EnemyBuildResult {
  units: UnitStats[];
  skills: Record<string, EnemySkillSpec[]>;
  isBoss: boolean;
  bossName: string | null;
  mechanic: { name: string; description: string; breakBy: string } | null;
}

export function getEnemyConfig(
  nan: number,
  config: { levels: Record<string, EnemyLevelDef> } = ENEMIES_CONFIG,
): EnemyLevelDef | undefined {
  return config.levels[String(nan)];
}

/** 敌方数量（单源口径：简报与战斗共用，避免两处漂移）。 */
export function enemyCountForNan(nan: number, config: { levels: Record<string, EnemyLevelDef> } = ENEMIES_CONFIG): number {
  const entry = getEnemyConfig(nan, config);
  if (entry && Number.isInteger(entry.count)) return entry.count;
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
        atk: Math.ceil(atk * mult),
        def: Math.ceil(def * mult),
        hit: 90,
        isCore: false,
        isEnemy: true,
        statuses: [],
        mods: emptyMods(),
      });
    }
    return { units, skills: {}, isBoss: false, bossName: null, mechanic: null };
  }

  const isBoss = entry.kind === 'boss';
  const units: UnitStats[] = [];
  for (let i = 0; i < entry.count; i += 1) {
    const hp = scaleForLevel(entry.base.hp, level, 0.12);
    const atk = scaleForLevel(entry.base.atk, level, 0.1);
    const def = scaleForLevel(entry.base.def, level, 0.08);
    units.push({
      id: `enemy-${nan}-${i}`,
      name: entry.count > 1 ? `${entry.foe}${i + 1}` : entry.foe,
      portraitKey: entry.foe,
      level,
      maxHp: Math.ceil(hp * mult),
      hp: Math.ceil(hp * mult),
      atk: Math.ceil(atk * mult),
      def: Math.ceil(def * mult),
      hit: entry.base.hit,
      isCore: false,
      isEnemy: true,
      statuses: [],
      mods: emptyMods(),
    });
  }
  // Boss 技能仅审核后生效（候选区只展示机制说明）。
  const skills: Record<string, EnemySkillSpec[]> = {};
  if (entry.source.audit === 'approved') {
    const approved = entry.skills.filter((s) => s.source.audit === 'approved');
    if (approved.length > 0) {
      for (const unit of units) {
        skills[unit.id] = approved.map((s) => ({
          name: s.name,
          power: s.power,
          element: s.element ?? undefined,
          status: (s.status as EnemySkillSpec['status']) ?? undefined,
          magnitude: s.magnitude,
          turns: s.turns,
        }));
      }
    }
  }
  return {
    units,
    skills,
    isBoss,
    bossName: isBoss ? entry.foe : null,
    mechanic: entry.mechanic,
  };
}
