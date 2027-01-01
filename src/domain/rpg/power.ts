import { COMBAT_RULES } from '../../config/gameConfig';
import type { UnitStats } from './combat';

/**
 * 战力（CP）与防御减伤（issue #5 §5.1 / §6）。
 * 唯一口径：战斗伤害、敌人减伤、CP 与平衡脚本共用同一套 K(L)/r 公式。
 * - K(L) = defenseKBase + defenseKPerLevel × L（默认 120 + 10L）
 * - r物 = min(maxMitigation, DEF_eff / (DEF_eff + K))，r法同理用 MDEF_eff
 * - EHP = HP × 0.5 × [1/(1−r物) + 1/(1−r法)]
 * - CP = round(3×(ATK+MAG) + EHP + SPD + 0.3×MP)
 */

export type DamageType = 'physical' | 'magic';

export function mitigationK(level: number): number {
  return COMBAT_RULES.defenseKBase + COMBAT_RULES.defenseKPerLevel * Math.max(0, level);
}

/** 防御减伤率：ignoreDefPct 先按 ignoreDefCap 封顶后作用于 DEF。 */
export function mitigation(def: number, level: number, ignoreDefPct = 0): number {
  const cap = COMBAT_RULES.ignoreDefCap;
  const ignore = Math.min(cap, Math.max(0, ignoreDefPct));
  const effective = Math.max(0, def) * (1 - ignore);
  if (effective <= 0) return 0;
  return Math.min(COMBAT_RULES.maxMitigation, effective / (effective + mitigationK(level)));
}

/** 按伤害类型取对应减伤率（物理 → DEF，法术 → MDEF）。 */
export function mitigationFor(
  unit: Pick<UnitStats, 'def' | 'mdef' | 'level'>,
  damageType: DamageType,
  ignoreDefPct = 0,
): number {
  return damageType === 'magic'
    ? mitigation(unit.mdef, unit.level, ignoreDefPct)
    : mitigation(unit.def, unit.level, ignoreDefPct);
}

/** 有效气血（物理/法术平均）：CP 生存分与 EHP。 */
export function effectiveHp(unit: Pick<UnitStats, 'maxHp' | 'def' | 'mdef' | 'level'>): number {
  const rPhys = mitigation(unit.def, unit.level);
  const rMagic = mitigation(unit.mdef, unit.level);
  return unit.maxHp * 0.5 * (1 / (1 - rPhys) + 1 / (1 - rMagic));
}

export interface CombatPowerBreakdown {
  /** 输出分 = round(3×(ATK+MAG)) */
  offense: number;
  /** 生存分 = round(EHP) */
  survival: number;
  /** 先手分 = SPD */
  initiative: number;
  /** 法力分 = round(0.3×MP) */
  mana: number;
  total: number;
}

/**
 * 分项展示（修行页/详情）：§6.1 / §10.2「分项相加等于总分」。
 * 口径（PR #7 复审统一）：先各分项四舍五入，再 total = offense + survival + initiative + mana，
 * 保证 UI 展示的分项之和与总分严格一致（原「未舍入分项求和后再 round」在 Lv.1–50 会出现 53/250 处分项和≠总分）。
 * 锚点表因此有少量微调（以实际计算为准）：沙僧 Lv.20 665→664、悟空 Lv.4 508→507 等；
 * Lv.1/7/20/50 五人锚点中仅沙僧 Lv.20 受影响（其余锚点值不变）。
 */
export function combatPowerBreakdown(
  unit: Pick<UnitStats, 'maxHp' | 'atk' | 'mag' | 'def' | 'mdef' | 'spd' | 'maxMp' | 'level'>,
): CombatPowerBreakdown {
  const offenseRaw = 3 * (unit.atk + unit.mag);
  const ehp = effectiveHp(unit);
  const manaRaw = 0.3 * unit.maxMp;
  const offense = Math.round(offenseRaw);
  const survival = Math.round(ehp);
  const initiative = unit.spd;
  const mana = Math.round(manaRaw);
  return {
    offense,
    survival,
    initiative,
    mana,
    total: offense + survival + initiative + mana,
  };
}

/** 统一战力函数：我方与敌方共用（敌方 MP=0 时公式不变）。 */
export function computeCombatPower(
  unit: Pick<UnitStats, 'maxHp' | 'atk' | 'mag' | 'def' | 'mdef' | 'spd' | 'maxMp' | 'level'>,
): number {
  return combatPowerBreakdown(unit).total;
}
