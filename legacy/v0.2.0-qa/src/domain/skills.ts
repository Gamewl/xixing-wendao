import { DIFFICULTY_RULES, PROGRESSION_RULES, SKILLS_CONFIG } from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import type { SkillDef } from '../config/gameConfig';
import { computeAchievementState } from './achievements';
import { countHellClears, countValidPerfects, getLitCount } from './levelState';
import type { SaveData } from './progression';

/**
 * 六项技能的解锁、购买、升级、装备均为原子操作：先完整校验，
 * 再基于同一份新状态扣费与返回；任何不满足都不扣资源、不改等级。
 * 写档由调用方（场景）执行，本模块只产出确定的新状态与失败原因。
 */

export function getSkillDefs(): readonly SkillDef[] {
  return SKILLS_CONFIG.skills;
}

export function getSkillDef(id: string): SkillDef | undefined {
  return SKILLS_CONFIG.skills.find((skill) => skill.id === id);
}

export function isKnownSkillId(id: unknown): id is string {
  return typeof id === 'string' && SKILLS_CONFIG.skills.some((skill) => skill.id === id);
}

export function getSkillLevel(save: SaveData, id: string): number {
  const level = save.skills[id];
  return typeof level === 'number' && Number.isInteger(level) && level >= 1 ? level : 0;
}

export function isSkillEquipped(save: SaveData, id: string): boolean {
  return save.equippedSkills.includes(id);
}

/** 技能槽数量：Lv.1–9 为 2 个，Lv.10 起 3 个（由配置驱动）。 */
export function slotsForLevel(level: number): number {
  for (const range of PROGRESSION_RULES.slots) {
    if (level >= range.fromLevel && level <= range.toLevel) return range.count;
  }
  return PROGRESSION_RULES.slots[PROGRESSION_RULES.slots.length - 1]?.count ?? 2;
}

/** 免费提示的等级奖励：Lv.10/20/30/40/50 各 +1（累计最多 +5）。 */
export function freeHintBonusForLevel(level: number): number {
  return PROGRESSION_RULES.freeHintBonusLevels.filter((threshold) => level >= threshold).length;
}

/**
 * 每局免费提示次数（开局确定）：
 *   基础 = 1 + 等级奖励 + 观音提示等级；困难/地狱 = 0 + 观音提示等级。
 * 等级奖励只叠加到 hintFree>0 的基础难度，防止高难度免费提示溢出。
 */
export function hintCapacityFor(
  difficulty: Difficulty,
  playerLevel: number,
  guanyinLevel: number,
): number {
  const hintFree = DIFFICULTY_RULES[difficulty].hintFree;
  const levelBonus = hintFree > 0 ? freeHintBonusForLevel(playerLevel) : 0;
  return hintFree + levelBonus + Math.max(0, guanyinLevel);
}

/** 已装备技能中「观音提示」的等级（未装备为 0）。 */
export function equippedGuanyinLevel(save: SaveData): number {
  return isSkillEquipped(save, 'guanyin-hint') ? getSkillLevel(save, 'guanyin-hint') : 0;
}

/** 开局装备快照中某技能的等级（未装备/未拥有为 0）。 */
export function snapshotSkillLevel(save: SaveData, equipped: readonly string[], id: string): number {
  return equipped.includes(id) ? getSkillLevel(save, id) : 0;
}

export interface UnlockCheck {
  unlocked: boolean;
  reason: string | null;
}

export function checkSkillUnlocked(save: SaveData, def: SkillDef): UnlockCheck {
  const { type, value = 0 } = def.unlock;
  switch (type) {
    case 'initial':
      return { unlocked: true, reason: null };
    case 'playerLevel':
      return save.playerLevel >= value
        ? { unlocked: true, reason: null }
        : { unlocked: false, reason: `需行者 Lv.${value}` };
    case 'honor': {
      const honor = computeAchievementState(save).honor;
      return honor >= value
        ? { unlocked: true, reason: null }
        : { unlocked: false, reason: `需荣誉 ${value}` };
    }
    case 'codex': {
      const collected = getLitCount(save);
      return collected >= value
        ? { unlocked: true, reason: null }
        : { unlocked: false, reason: `需图鉴收集 ${value} 难` };
    }
    case 'hellClear': {
      const hell = countHellClears(save);
      return hell >= value
        ? { unlocked: true, reason: null }
        : { unlocked: false, reason: '需至少通关 1 个地狱难度' };
    }
    case 'anyPerfect': {
      const perfect = countValidPerfects(save);
      return perfect >= value
        ? { unlocked: true, reason: null }
        : { unlocked: false, reason: '需至少 1 关三档通关' };
    }
    default:
      return { unlocked: false, reason: '未知解锁条件' };
  }
}

export interface SkillStatus {
  def: SkillDef;
  /** 已拥有等级（0 = 未拥有）。 */
  level: number;
  unlocked: boolean;
  unlockReason: string | null;
  unlockCost: { lingshi: number; jingwen: number } | null;
  canUpgrade: boolean;
  upgradeReason: string | null;
  upgradeCost: { lingshi: number; jingwen: number } | null;
  upgradeRequireLevel: number | null;
  equipped: boolean;
  equippedEffectLevel: number;
}

export function getSkillStatus(save: SaveData, def: SkillDef): SkillStatus {
  const level = getSkillLevel(save, def.id);
  const unlock = checkSkillUnlocked(save, def);
  const nextUpgrade = def.upgrades.find((upgrade) => upgrade.toLevel === level + 1) ?? null;
  let canUpgrade = level > 0 && level < def.maxLevel && nextUpgrade !== null;
  let upgradeReason: string | null = null;
  if (level > 0 && level < def.maxLevel) {
    if (nextUpgrade === null) {
      canUpgrade = false;
      upgradeReason = '缺少升级配置';
    } else if (save.playerLevel < nextUpgrade.requireLevel) {
      canUpgrade = false;
      upgradeReason = `升级需行者 Lv.${nextUpgrade.requireLevel}`;
    } else if (!canAfford(save, nextUpgrade.cost)) {
      canUpgrade = false;
      upgradeReason = '灵石或经文碎片不足';
    }
  } else if (level >= def.maxLevel) {
    upgradeReason = '已满级';
  } else {
    upgradeReason = '尚未解锁';
  }
  return {
    def,
    level,
    unlocked: unlock.unlocked,
    unlockReason: unlock.reason,
    unlockCost: def.unlockCost ? { lingshi: def.unlockCost.lingshi ?? 0, jingwen: def.unlockCost.jingwen ?? 0 } : null,
    canUpgrade,
    upgradeReason,
    upgradeCost: nextUpgrade
      ? { lingshi: nextUpgrade.cost.lingshi ?? 0, jingwen: nextUpgrade.cost.jingwen ?? 0 }
      : null,
    upgradeRequireLevel: nextUpgrade ? nextUpgrade.requireLevel : null,
    equipped: isSkillEquipped(save, def.id),
    equippedEffectLevel: isSkillEquipped(save, def.id) ? level : 0,
  };
}

function canAfford(save: SaveData, cost: { lingshi?: number; jingwen?: number }): boolean {
  return (
    getResource(save, 'lingshi') >= (cost.lingshi ?? 0) &&
    getResource(save, 'jingwen') >= (cost.jingwen ?? 0)
  );
}

export function getResource(save: SaveData, key: 'lingshi' | 'jingwen'): number {
  const value = save.inventory[key];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export interface PurchaseResult {
  save: SaveData;
  error: string | null;
}

function deduct(save: SaveData, cost: { lingshi?: number; jingwen?: number }): SaveData {
  const inventory = { ...save.inventory };
  inventory.lingshi = getResource(save, 'lingshi') - (cost.lingshi ?? 0);
  inventory.jingwen = getResource(save, 'jingwen') - (cost.jingwen ?? 0);
  return { ...save, inventory };
}

function cloneSave(save: SaveData): SaveData {
  return {
    ...save,
    cleared: { ...save.cleared },
    perfect: [...save.perfect],
    skills: { ...save.skills },
    equippedSkills: [...save.equippedSkills],
    inventory: { ...save.inventory },
    bestScores: { ...save.bestScores },
    noHintClears: [...save.noHintClears],
    rawPerfects: [...save.rawPerfects],
  };
}

/** 解锁（购买）技能：一次到位 Lv.1；已拥有/条件不满足/费用不足都不扣费。 */
export function purchaseSkill(save: SaveData, id: string, now: Date = new Date()): PurchaseResult {
  const def = getSkillDef(id);
  if (!def) return { save, error: '未知技能' };
  if (getSkillLevel(save, id) > 0) return { save, error: '已拥有该技能' };
  const unlock = checkSkillUnlocked(save, def);
  if (!unlock.unlocked) return { save, error: unlock.reason ?? '尚未达到解锁条件' };
  const cost = def.unlockCost;
  if (cost && !canAfford(save, cost)) return { save, error: '灵石不足' };
  const next = cloneSave(save);
  next.skills = { ...next.skills, [id]: 1 };
  if (cost) next.inventory = deduct(next, cost).inventory;
  next.updatedAt = now.toISOString();
  return { save: next, error: null };
}

export function upgradeSkill(save: SaveData, id: string, now: Date = new Date()): PurchaseResult {
  const def = getSkillDef(id);
  if (!def) return { save, error: '未知技能' };
  const level = getSkillLevel(save, id);
  if (level <= 0) return { save, error: '尚未拥有该技能' };
  if (level >= def.maxLevel) return { save, error: '已满级' };
  const upgrade = def.upgrades.find((entry) => entry.toLevel === level + 1);
  if (!upgrade) return { save, error: '缺少升级配置' };
  if (save.playerLevel < upgrade.requireLevel) {
    return { save, error: `升级需行者 Lv.${upgrade.requireLevel}` };
  }
  if (!canAfford(save, upgrade.cost)) return { save, error: '灵石或经文碎片不足' };
  const next = cloneSave(save);
  next.skills = { ...next.skills, [id]: level + 1 };
  next.inventory = deduct(next, upgrade.cost).inventory;
  next.updatedAt = now.toISOString();
  return { save: next, error: null };
}

/** 装备技能：必须已拥有、未重复、槽位未满；调整后下一局生效。 */
export function equipSkill(save: SaveData, id: string, now: Date = new Date()): PurchaseResult {
  const def = getSkillDef(id);
  if (!def) return { save, error: '未知技能' };
  if (getSkillLevel(save, id) <= 0) return { save, error: '尚未拥有该技能' };
  // 已拥有但未解锁只可能是脏档/配置变更：保留技能等级但不允许装备生效。
  const unlock = checkSkillUnlocked(save, def);
  if (!unlock.unlocked) return { save, error: unlock.reason ?? '尚未达到解锁条件' };
  if (isSkillEquipped(save, id)) return { save, error: null };
  const slots = slotsForLevel(save.playerLevel);
  if (save.equippedSkills.length >= slots) return { save, error: `技能槽已满（${slots} 个）` };
  const next = cloneSave(save);
  next.equippedSkills = [...next.equippedSkills, id];
  next.updatedAt = now.toISOString();
  return { save: next, error: null };
}

export function unequipSkill(save: SaveData, id: string, now: Date = new Date()): PurchaseResult {
  if (!isSkillEquipped(save, id)) return { save, error: null };
  const next = cloneSave(save);
  next.equippedSkills = next.equippedSkills.filter((entry) => entry !== id);
  next.updatedAt = now.toISOString();
  return { save: next, error: null };
}

/** 装备快照中「金箍棒怒击」的等级（未装备为 0）。 */
export function staffStrikeLevel(save: SaveData): number {
  return snapshotSkillLevel(save, save.equippedSkills, 'staff-strike');
}
