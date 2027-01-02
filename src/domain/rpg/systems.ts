import {
  COMBAT_RULES,
  DIVINE_ARTS_CONFIG,
  EQUIPMENT_CONFIG,
  SKILLS_RPG_CONFIG,
  TREASURES_CONFIG,
} from '../../config/gameConfig';
import type {
  DivineArtDef,
  EquipmentDef,
  EquipmentPassive,
  SkillRpgDef,
  SystemEffectSpec,
  TreasureDef,
  TreasureStats,
} from '../../config/gameConfig';
import {
  addStatus,
  alive,
  applyControlStatus,
  counterDamage,
  damageUnit,
  emptyMods,
  enterForm,
  healUnit,
  maybeCloneFollowUp,
  push,
  registerSystemActionExecutor,
  registerSystemActionValidator,
  removeStatus,
  reviveUnit,
  rhythmicDamage,
  unitById,
} from './combat';
import type { ActionIntent, CombatState, StatusEffect, StatusKind, UnitMods, UnitStats } from './combat';
import { createEmptyPassiveSourceMap } from './passiveTriggers';
import type {
  PassiveLoadoutEntry,
  PassiveSourceMap,
  PassiveTriggerRef,
} from './passiveTriggers';
import {
  applyTreasureStatsToUnits,
  carriedTreasureIds,
  normalizeTreasureLoadout,
  sumTreasureStats,
} from './treasureDrop';

export type {
  PassiveGroup,
  PassiveLoadoutEntry,
  PassiveSourceMap,
  PassiveSourceRef,
  PassiveTriggerOn,
  PassiveTriggerReason,
  PassiveTriggerRef,
} from './passiveTriggers';

/**
 * 四大体系纯逻辑（v0.3.0）：
 * - 目录：全部条目（含候选）供修行页展示；audit=approved 才在战斗中生效；
 * - 技能：消耗气（答对全耗、答错按 skillFailQiFactor 折耗）；效果 = 伤害/治疗/增益/守护/反击；
 * - 宝物（原法宝，V2.4）：每场限次，答错也消耗一次；强控/群伤/识破；仅本场携带且已拥有的条目可执行；
 * - 神通：被动常驻（觔斗云/避火避水/火眼金睛），主动答错被打断按普攻处理；
 * - 装备/道具：passive 常驻聚合（入队即装备），item 类主动使用（救命毫毛/定风丹/蟠桃/人参果）；
 * - 免死（锦襕袈裟）与识破（火眼金睛）注入战斗状态，由引擎在受击/出题时消费。
 * 全部纯函数、catalog 可注入（单测用 approved 副本验证执行路径）。
 */

export interface SystemCatalogs {
  skills: readonly SkillRpgDef[];
  equipment: readonly EquipmentDef[];
  treasures: readonly TreasureDef[];
  divineArts: readonly DivineArtDef[];
}

export const DEFAULT_CATALOGS: SystemCatalogs = {
  skills: SKILLS_RPG_CONFIG.skills,
  equipment: EQUIPMENT_CONFIG.equipment,
  treasures: TREASURES_CONFIG.treasures,
  divineArts: DIVINE_ARTS_CONFIG.divineArts,
};

/** 运行时目录（测试可注入 approved 副本验证执行路径）。 */
let runtimeCatalogs: SystemCatalogs = DEFAULT_CATALOGS;

export function setRuntimeCatalogs(catalogs: SystemCatalogs): void {
  runtimeCatalogs = catalogs;
}

export interface DeathSaveEntry {
  entryId: string;
  holderId: string;
  healPct: number;
}

// ---------------------------------------------------------------------------
// 目录与过滤（candidate 不生效、仅展示）
// ---------------------------------------------------------------------------

export function isApproved(entry: { source: { audit: string } }): boolean {
  return entry.source.audit === 'approved';
}

export function getSkillEntries(catalogs: SystemCatalogs = DEFAULT_CATALOGS): readonly SkillRpgDef[] {
  return catalogs.skills;
}

export function getEquipmentEntries(catalogs: SystemCatalogs = DEFAULT_CATALOGS): readonly EquipmentDef[] {
  return catalogs.equipment;
}

export function getTreasureEntries(catalogs: SystemCatalogs = DEFAULT_CATALOGS): readonly TreasureDef[] {
  return catalogs.treasures;
}

export function getDivineArtEntries(catalogs: SystemCatalogs = DEFAULT_CATALOGS): readonly DivineArtDef[] {
  return catalogs.divineArts;
}

/** 该角色可用（approved）的主动技能。 */
export function activeSkillsFor(holderId: string, catalogs: SystemCatalogs = DEFAULT_CATALOGS): SkillRpgDef[] {
  return catalogs.skills.filter((s) => s.holder === holderId && isApproved(s));
}

/** 队伍宝物（原法宝；approved、holder=party，供目录/图鉴展示；战斗可用性由 state.treasureLoadout 决定）。 */
export function activeTreasures(catalogs: SystemCatalogs = DEFAULT_CATALOGS): TreasureDef[] {
  return catalogs.treasures.filter((t) => t.holder === 'party' && isApproved(t));
}

/** 该角色可用（approved）的主动神通。 */
export function activeDivineArtsFor(holderId: string, catalogs: SystemCatalogs = DEFAULT_CATALOGS): DivineArtDef[] {
  return catalogs.divineArts.filter((d) => d.holder === holderId && d.mode === 'active' && isApproved(d));
}

/** 该角色可用（approved）的道具（holder=party 或本人）。 */
export function activeItemsFor(holderId: string, catalogs: SystemCatalogs = DEFAULT_CATALOGS): EquipmentDef[] {
  return catalogs.equipment.filter(
    (e) => e.type === 'item' && (e.holder === holderId || e.holder === 'party') && isApproved(e),
  );
}

// ---------------------------------------------------------------------------
// 被动聚合（装备 + 被动神通）
// ---------------------------------------------------------------------------

export interface PassiveTotals {
  atkFlat: number;
  defFlat: number;
  magFlat: number;
  mdefFlat: number;
  spdFlat: number;
  mpFlat: number;
  hpPct: number;
  mods: UnitMods;
  deathSave: { entryId: string; healPct: number } | null;
  /** 该 holder 实际装备/生效的 approved 被动条目（仅元数据；不含候选） */
  passiveLoadout: PassiveLoadoutEntry[];
  /** 数值来源归因（与 mods 同源，仅元数据） */
  passiveSources: PassiveSourceMap;
}

export function passiveTotalsFor(holderId: string, catalogs: SystemCatalogs = DEFAULT_CATALOGS): PassiveTotals {
  const totals: PassiveTotals = {
    atkFlat: 0,
    defFlat: 0,
    magFlat: 0,
    mdefFlat: 0,
    spdFlat: 0,
    mpFlat: 0,
    hpPct: 0,
    mods: emptyMods(),
    deathSave: null,
    passiveLoadout: [],
    passiveSources: createEmptyPassiveSourceMap(),
  };
  const mergePassive = (passive: EquipmentPassive | undefined, entryId: string): void => {
    if (!passive) return;
    totals.atkFlat += passive.atkFlat ?? 0;
    totals.defFlat += passive.defFlat ?? 0;
    totals.magFlat += passive.magFlat ?? 0;
    totals.mdefFlat += passive.mdefFlat ?? 0;
    totals.spdFlat += passive.spdFlat ?? 0;
    totals.mpFlat += passive.mpFlat ?? 0;
    totals.hpPct += passive.hpPct ?? 0;
    if (passive.atkFlat) totals.passiveSources.atkFlat.push({ entryId, value: passive.atkFlat });
    if (passive.defFlat) totals.passiveSources.defFlat.push({ entryId, value: passive.defFlat });
    if (passive.magFlat) totals.passiveSources.magFlat.push({ entryId, value: passive.magFlat });
    if (passive.mdefFlat) totals.passiveSources.mdefFlat.push({ entryId, value: passive.mdefFlat });
    if (passive.spdFlat) totals.passiveSources.spdFlat.push({ entryId, value: passive.spdFlat });
    if (passive.mpFlat) totals.passiveSources.mpFlat.push({ entryId, value: passive.mpFlat });
    if (passive.hpPct) totals.passiveSources.hpPct.push({ entryId, value: passive.hpPct });
    totals.mods.ignoreDefPct = Math.min(1, totals.mods.ignoreDefPct + (passive.ignoreDefPct ?? 0));
    totals.mods.comboDamagePct += passive.comboDamagePct ?? 0;
    totals.mods.dmgVsDemonPct += passive.dmgVsDemonPct ?? 0;
    totals.mods.qiRegenPct += passive.qiRegenPct ?? 0;
    totals.mods.mpRegenPct += passive.mpRegenPct ?? 0;
    if (passive.ignoreDefPct) totals.passiveSources.ignoreDefPct.push({ entryId, value: passive.ignoreDefPct });
    if (passive.comboDamagePct) totals.passiveSources.comboDamagePct.push({ entryId, value: passive.comboDamagePct });
    if (passive.dmgVsDemonPct) totals.passiveSources.dmgVsDemonPct.push({ entryId, value: passive.dmgVsDemonPct });
    if (passive.qiRegenPct) totals.passiveSources.qiRegenPct.push({ entryId, value: passive.qiRegenPct });
    if (passive.mpRegenPct) totals.passiveSources.mpRegenPct.push({ entryId, value: passive.mpRegenPct });
    for (const element of passive.immuneTo ?? []) {
      if (!totals.mods.immuneTo.includes(element)) totals.mods.immuneTo.push(element);
      const list = (totals.passiveSources.immuneTo[element] ??= []);
      if (!list.includes(entryId)) list.push(entryId);
    }
    if (passive.deathSave && !totals.deathSave) {
      totals.deathSave = { entryId, healPct: passive.deathSaveHealPct ?? 0.5 };
      totals.passiveSources.deathSave = entryId;
    }
    if (passive.bindJinguzhou && !totals.passiveSources.bindJinguzhou) {
      totals.passiveSources.bindJinguzhou = entryId;
    }
  };
  for (const equipment of catalogs.equipment) {
    if (equipment.holder !== holderId || !isApproved(equipment)) continue;
    if (equipment.passive) {
      totals.passiveLoadout.push({ entryId: equipment.id, holderId, group: 'equipment' });
    }
    mergePassive(equipment.passive, equipment.id);
  }
  for (const art of catalogs.divineArts) {
    if (art.holder !== holderId || art.mode !== 'passive' || !isApproved(art) || !art.passive) continue;
    totals.passiveLoadout.push({ entryId: art.id, holderId, group: 'divine' });
    if (art.passive.firstStrike && !totals.passiveSources.firstStrike) {
      totals.passiveSources.firstStrike = art.id;
    }
    if (art.passive.seeThrough && !totals.passiveSources.seeThrough) {
      totals.passiveSources.seeThrough = art.id;
    }
    for (const [element, reduce] of Object.entries(art.passive.elementReduce ?? {})) {
      const previous = totals.mods.elementReduce[element] ?? 0;
      totals.mods.elementReduce[element] = Math.max(previous, reduce);
      if (reduce <= 0) continue;
      if (reduce > previous) {
        totals.passiveSources.elementReduce[element] = [{ entryId: art.id, value: reduce }];
      } else if (reduce === previous) {
        const list = totals.passiveSources.elementReduce[element] ?? [];
        if (!list.some((source) => source.entryId === art.id)) {
          list.push({ entryId: art.id, value: reduce });
          totals.passiveSources.elementReduce[element] = list;
        }
      }
    }
    // 铜头铁臂：物理（无元素）伤害减免
    if (art.passive.physicalReduce && art.passive.physicalReduce > 0) {
      totals.mods.physicalReduce = Math.max(totals.mods.physicalReduce, art.passive.physicalReduce);
      if (!totals.passiveSources.physicalReduce.some((source) => source.entryId === art.id)) {
        totals.passiveSources.physicalReduce.push({ entryId: art.id, value: art.passive.physicalReduce });
      }
    }
    // 天蓬水战/流沙水将：水域战斗攻防加成
    if (art.passive.waterBattle) {
      const atkPct = art.passive.waterBattle.atkPct ?? 0;
      const dmgTakenPct = art.passive.waterBattle.dmgTakenPct ?? 0;
      totals.mods.waterBattleAtkPct += atkPct;
      totals.mods.waterBattleTakenPct += dmgTakenPct;
      if (atkPct > 0 || dmgTakenPct > 0) {
        totals.passiveSources.waterBattle.push({ entryId: art.id, value: Math.max(atkPct, dmgTakenPct) });
      }
    }
  }
  return totals;
}

export interface PreparedParty {
  units: UnitStats[];
  deathSaves: DeathSaveEntry[];
  seeThrough: { usesLeft: number; maxPerBattle: number };
  /** 本场已装备/生效的被动条目（按队伍顺序、每人装备配置顺序再神通配置顺序；仅元数据） */
  passiveLoadout: PassiveLoadoutEntry[];
  /** holderId → 被动来源归因（每个 prepared 单位都有条目；仅元数据） */
  passiveSources: Record<string, PassiveSourceMap>;
  /** 本场携带的宝物 id（V2.4；槽位顺序，已按 owned+approved 清洗去重，最多 3 件） */
  treasureLoadout: string[];
  /** 本场携带宝物合计属性（V2.4；单件 ≤8%、三槽合计 ≤20% 封顶后；未携带时全 0） */
  treasureStats: TreasureStats;
}

export interface TreasureLoadoutSelection {
  /** 宝物栏（可含 null/非法 id；由领域层统一清洗） */
  loadout?: readonly (string | null)[];
  /** 已拥有宝物 id；缺省时把 loadout 中 approved 条目视为已拥有 */
  owned?: readonly string[];
}

/**
 * 上阵准备：装备/被动神通落盘到单位属性与 mods，收集免死与识破能力，
 * 最后把本场携带宝物的合计属性作用于全队（V2.4）。
 */
export function prepareParty(
  units: UnitStats[],
  catalogs: SystemCatalogs = DEFAULT_CATALOGS,
  treasure?: TreasureLoadoutSelection,
): PreparedParty {
  const prepared = units.map((unit) => {
    const totals = passiveTotalsFor(unit.id, catalogs);
    const clone: UnitStats = {
      ...unit,
      mods: totals.mods,
      statuses: unit.statuses.map((s) => ({ ...s })),
    };
    clone.atk += totals.atkFlat;
    clone.mag += totals.magFlat;
    clone.def += totals.defFlat;
    clone.mdef += totals.mdefFlat;
    clone.spd += totals.spdFlat;
    if (totals.mpFlat > 0) {
      clone.maxMp += totals.mpFlat;
      clone.mp += totals.mpFlat;
    }
    if (totals.hpPct > 0) {
      const bonus = Math.round(clone.maxHp * totals.hpPct);
      clone.maxHp += bonus;
      clone.hp += bonus;
    }
    return clone;
  });

  // V2.4 宝物属性：必须在装备/被动（atkFlat/defFlat/hpPct 等）全部应用之后才对全队生效。
  // 携带列表经 normalizeTreasureLoadout 清洗（仅 owned + approved、去重、保序、补足 3 槽），
  // 再由 carriedTreasureIds 取实际携带 id；sumTreasureStats 负责单件 ≤8% 与合计 ≤20% 封顶。
  const treasureCatalog = catalogs.treasures;
  const rawLoadout = treasure?.loadout ?? [];
  // owned 缺省：loadout 中目录存在且 approved 的条目视为拥有（仍会去重、≤3 槽）。
  const owned = treasure?.owned ?? carriedTreasureIds(rawLoadout, undefined, treasureCatalog);
  const normalizedLoadout = normalizeTreasureLoadout(rawLoadout, owned, treasureCatalog);
  const treasureLoadout = carriedTreasureIds(normalizedLoadout, owned, treasureCatalog);
  const treasureStats = sumTreasureStats(treasureLoadout, treasureCatalog);
  const finalUnits = applyTreasureStatsToUnits(prepared, treasureStats);

  const deathSaves: DeathSaveEntry[] = [];
  const passiveLoadout: PassiveLoadoutEntry[] = [];
  const passiveSources: Record<string, PassiveSourceMap> = {};
  for (const unit of finalUnits) {
    const totals = passiveTotalsFor(unit.id, catalogs);
    passiveLoadout.push(...totals.passiveLoadout);
    passiveSources[unit.id] = totals.passiveSources;
    if (totals.deathSave) {
      deathSaves.push({ entryId: totals.deathSave.entryId, holderId: unit.id, healPct: totals.deathSave.healPct });
    }
  }
  let seeThrough = { usesLeft: 0, maxPerBattle: 0 };
  for (const unit of finalUnits) {
    for (const art of catalogs.divineArts) {
      if (art.holder !== unit.id || art.mode !== 'passive' || !isApproved(art) || !art.passive?.seeThrough) continue;
      seeThrough = { usesLeft: art.passive.seeThrough, maxPerBattle: art.passive.seeThrough };
    }
  }
  return { units: finalUnits, deathSaves, seeThrough, passiveLoadout, passiveSources, treasureLoadout, treasureStats };
}

/** 识破消耗（火眼金睛）：场景对「识破」类题出题前调用。 */
export function spendSeeThrough(state: CombatState): boolean {
  if (state.seeThrough.usesLeft <= 0) return false;
  state.seeThrough.usesLeft -= 1;
  return true;
}

// ---------------------------------------------------------------------------
// 行动执行（由 combat.ts 的 resolvePartyAction 经注册器调用）
// ---------------------------------------------------------------------------

interface ResolvedEntry {
  group: 'skill' | 'artifact' | 'divine' | 'item';
  entry: SkillRpgDef | TreasureDef | DivineArtDef | EquipmentDef;
}

function resolveEntry(intent: ActionIntent, catalogs: SystemCatalogs): ResolvedEntry | null {
  const id = intent.entryId;
  if (!id) return null;
  const approved = (entry: { source: { audit: string } }): boolean => isApproved(entry);
  if (intent.kind === 'skill') {
    const entry = catalogs.skills.find((s) => s.id === id && approved(s));
    return entry ? { group: 'skill', entry } : null;
  }
  if (intent.kind === 'artifact') {
    const entry = catalogs.treasures.find((t) => t.id === id && approved(t));
    return entry ? { group: 'artifact', entry } : null;
  }
  if (intent.kind === 'divine') {
    const entry = catalogs.divineArts.find((d) => d.id === id && d.mode === 'active' && approved(d));
    return entry ? { group: 'divine', entry } : null;
  }
  if (intent.kind === 'item') {
    const entry = catalogs.equipment.find((e) => e.id === id && e.type === 'item' && approved(e));
    return entry ? { group: 'item', entry } : null;
  }
  return null;
}

function costOf(entry: ResolvedEntry['entry']): number {
  return 'cost' in entry ? (entry.cost ?? 0) : 0;
}

function usesOf(entry: ResolvedEntry['entry']): number | undefined {
  return 'usesPerBattle' in entry ? entry.usesPerBattle : undefined;
}

function effectsOf(entry: ResolvedEntry['entry']): SystemEffectSpec[] {
  // 技能多效果：与旧 effect 并存时优先 effects
  if ('effects' in entry && Array.isArray(entry.effects) && entry.effects.length > 0) {
    return entry.effects.filter((e): e is SystemEffectSpec => Boolean(e));
  }
  if ('extraEffects' in entry && Array.isArray(entry.extraEffects)) {
    return [entry.effect, ...entry.extraEffects].filter((e): e is SystemEffectSpec => Boolean(e));
  }
  if ('effect' in entry && entry.effect) return [entry.effect];
  if ('active' in entry && entry.active) return [entry.active];
  return [];
}

/**
 * 执行四体系行动；返回 true 表示已处理（含「次数已尽/气不足」等无效情况），
 * false 表示无对应条目（引擎按普攻兜底）。
 */
export function executeSystemAction(
  state: CombatState,
  intent: ActionIntent,
  correct: boolean,
  catalogs: SystemCatalogs = DEFAULT_CATALOGS,
): boolean {
  // 形态招式入口：formskill:<formId>:<index>（气耗 0、无冷却/次数、走正常 1 题判定）
  if (intent.kind === 'skill' && intent.entryId?.startsWith('formskill:')) {
    return executeFormSkill(state, intent, correct);
  }
  const actor = unitById(state, intent.actorId);
  // V2.4 宝物兜底：必须在本场携带列表中；未携带/伪造/缺 entryId 一律拒绝，
  // 不消耗次数、不触发效果（含 extraEffects），由引擎消耗该角色本回合。
  if (intent.kind === 'artifact' && (!intent.entryId || !state.treasureLoadout?.includes(intent.entryId))) {
    push(state, { type: 'info', ...(actor ? { actorId: actor.id } : {}), text: '未携带该宝物，行动无效' });
    return true;
  }
  const resolved = resolveEntry(intent, catalogs);
  // 携带列表中的 id 若在目录中不存在/未批准（正常 state 构造不会出现），同样拒绝而不回落普攻。
  if (intent.kind === 'artifact' && (!resolved || resolved.group !== 'artifact')) {
    push(state, { type: 'info', ...(actor ? { actorId: actor.id } : {}), text: '未携带该宝物，行动无效' });
    return true;
  }
  if (!resolved) return false;
  if (!actor || actor.hp <= 0) return true;
  const target = intent.targetId ? unitById(state, intent.targetId) : null;
  const { group, entry } = resolved;

  // 技能门禁（引擎兜底；UI 会提前禁用）：形态禁用 → 次数 → 冷却 → 目标 → 气。
  let effectTarget = target;
  if (group === 'skill') {
    const skill = entry as SkillRpgDef;
    const actorForm = state.forms[actor.id];
    const actorFormDef = actorForm ? state.formDefs[actorForm.formId] : undefined;
    if (actorFormDef) {
      const limitations = actorFormDef.limitations;
      const category = skill.category ?? '招式';
      if ((limitations.disabledSkillIds ?? []).includes(skill.id) || (limitations.disabledCategories ?? []).includes(category)) {
        push(state, { type: 'info', actorId: actor.id, text: `「${skill.name}」在「${actorFormDef.name}」形态中无法施展` });
        return true;
      }
    }
    if (actor.statuses.some((s) => s.kind === 'sealed') && (skill.category ?? '招式') === '招式') {
      push(state, { type: 'info', actorId: actor.id, text: `${actor.name} 兵器被收，无法施展「${skill.name}」` });
      return true;
    }
    if (skill.usesPerBattle !== undefined && (state.skillUses[actor.id]?.[skill.id] ?? 0) >= skill.usesPerBattle) {
      push(state, { type: 'info', actorId: actor.id, text: `「${skill.name}」次数已尽` });
      return true;
    }
    if ((state.skillCooldowns[actor.id]?.[skill.id] ?? 0) > 0) {
      push(state, { type: 'info', actorId: actor.id, text: `「${skill.name}」尚在冷却中` });
      return true;
    }
    const resolution = resolveSkillTarget(state, actor, skill, target);
    if (!resolution.ok) {
      push(state, { type: 'info', actorId: actor.id, text: `「${skill.name}」没有合法目标` });
      return true;
    }
    effectTarget = resolution.primary;
    // 变化类必须选择合法形态：未指定/非法时不扣气、不登记冷却与次数。
    if (skill.category === '变化' && (skill.formChoices?.length ?? 0) > 0) {
      const formId = intent.formId ?? null;
      if (!formId || !(skill.formChoices ?? []).includes(formId) || !state.formDefs[formId]) {
        push(state, { type: 'info', actorId: actor.id, text: `${actor.name} 未指定有效形态，变化未成` });
        return true;
      }
    }
  } else {
    if (group === 'divine') {
      const art = entry as DivineArtDef;
      const actorForm = state.forms[actor.id];
      const actorFormDef = actorForm ? state.formDefs[actorForm.formId] : undefined;
      if (actorFormDef?.limitations.disabledDivineIds?.includes(art.id)) {
        push(state, { type: 'info', actorId: actor.id, text: `「${art.name}」在「${actorFormDef.name}」形态中无法施展` });
        return true;
      }
    }
    // 次数检查（法宝/道具/神通每场限次）。
    const perBattle = usesOf(entry);
    if (perBattle !== undefined && intent.entryId) {
      const usedKey = group === 'artifact' ? state.artifactUses : group === 'item' ? state.itemUses : null;
      if (usedKey) {
        const used = usedKey[intent.entryId] ?? 0;
        if (used >= perBattle) {
          push(state, { type: 'info', actorId: actor.id, text: `「${entry.name}」次数已尽` });
          return true;
        }
        usedKey[intent.entryId] = used + 1;
      } else {
        // 神通按已行动回合计次（简化：每场限次也走 itemUses 之外的独立计数 → 复用 artifactUses）。
        const used = state.artifactUses[intent.entryId] ?? 0;
        if (used >= perBattle) {
          push(state, { type: 'info', actorId: actor.id, text: `「${entry.name}」次数已尽` });
          return true;
        }
        state.artifactUses[intent.entryId] = used + 1;
      }
    }
  }

  // 气消耗（技能/主动神通）。
  if (group === 'skill' || group === 'divine') {
    const cost = costOf(entry);
    if (cost > state.qi) {
      push(state, { type: 'info', actorId: actor.id, text: '气不足，无法施展' });
      return true;
    }
    const paid = correct ? cost : Math.max(1, Math.ceil(cost * COMBAT_RULES.skillFailQiFactor));
    state.qi = Math.max(0, state.qi - paid);
    push(state, { type: 'qi', amount: -paid, text: `气 −${paid}` });
  }

  if (!correct) {
    if (group === 'divine') {
      // 神通被打断：本回合按普攻处理（落空并遭反击）。
      const enemy = target ?? alive(state.enemies)[0];
      if (enemy) {
        push(state, { type: 'miss', actorId: actor.id, targetId: enemy.id, text: `${actor.name} 神通被打断` });
        const counter = counterDamage(state, enemy, actor);
        damageUnit(state, actor, counter, enemy);
        push(state, { type: 'countered', actorId: enemy.id, targetId: actor.id, amount: counter, text: `${enemy.name} 反击` });
      }
    } else {
      push(state, { type: 'miss', actorId: actor.id, text: `「${entry.name}」${group === 'artifact' ? '落空，消耗一次使用次数' : '失败'}` });
    }
    return true;
  }

  // 技能成功：登记冷却（cooldownTurns+1，当回合结束 tick 后恰为 cooldownTurns）与次数。
  if (group === 'skill') {
    const skill = entry as SkillRpgDef;
    if (skill.cooldownTurns !== undefined) {
      (state.skillCooldowns[actor.id] ??= {})[skill.id] = skill.cooldownTurns + 1;
    }
    if (skill.usesPerBattle !== undefined) {
      const uses = (state.skillUses[actor.id] ??= {});
      uses[skill.id] = (uses[skill.id] ?? 0) + 1;
    }
  }

  const combo = state.combo;
  // 带索引遍历：index 0 为主效果，index > 0 为 extraEffects 附加效果（仅表现层归因，规则数值/事件数量不变）。
  const effects = effectsOf(entry);
  for (let index = 0; index < effects.length; index += 1) {
    applyEffect(state, actor, effectTarget, effects[index]!, {
      combo,
      skillCombo: group === 'skill',
      extra: index > 0,
    });
  }
  push(state, { type: 'status', actorId: actor.id, text: `${actor.name} 施展「${entry.name}」` });

  if (group === 'skill') {
    const skill = entry as SkillRpgDef;
    // 变化入形：按 intent.formId（须 ∈ formChoices）
    if (skill.category === '变化') {
      const formId = intent.formId ?? null;
      if (formId && (skill.formChoices ?? []).includes(formId)) {
        if (!enterForm(state, actor, formId)) {
          push(state, { type: 'info', actorId: actor.id, text: `${actor.name} 变化未成（未知形态）` });
        }
      } else {
        push(state, { type: 'info', actorId: actor.id, text: `${actor.name} 未指定形态，变化未成` });
      }
    }
    // 毫毛分身：召唤/刷新并补到上限（召唤当回合不触发追加攻击）
    if (skill.clones) {
      const spec = skill.clones;
      const current = state.clones[actor.id];
      const count = Math.min(spec.maxCount, (current?.count ?? 0) + spec.count);
      state.clones[actor.id] = { count, remaining: spec.durationOwnTurns + 1, power: spec.power };
      push(state, { type: 'info', actorId: actor.id, infoKind: 'clone', text: `${actor.name} 唤出 ${count} 个毫毛分身` });
    } else if (effects.some((effect) => effect.kind === 'damage')) {
      // 答对且造成伤害的主动技结算后触发分身追加攻击（每次行动最多一轮）
      const followTarget = effectTarget && effectTarget.isEnemy ? effectTarget : alive(state.enemies)[0];
      maybeCloneFollowUp(state, actor, followTarget);
    }
  }
  return true;
}

/**
 * 形态招式：从 state.formDefs 解析 intent.entryId=formskill:<formId>:<index>，
 * 气耗 0、无冷却/次数，答错仅落空。
 */
function executeFormSkill(state: CombatState, intent: ActionIntent, correct: boolean): boolean {
  const actor = unitById(state, intent.actorId);
  if (!actor || actor.hp <= 0) return true;
  const match = /^formskill:([^:]+):(\d+)$/.exec(intent.entryId ?? '');
  const formId = match?.[1];
  const index = match ? Number(match[2]) : Number.NaN;
  const current = state.forms[actor.id];
  const def = formId ? state.formDefs[formId] : undefined;
  const spec = def?.formSkills[index];
  if (!current || current.formId !== formId || !def || !spec) {
    push(state, { type: 'info', actorId: actor.id, text: '形态招式当前不可用' });
    return true;
  }
  const target = intent.targetId ? unitById(state, intent.targetId) : null;
  if (formEffectNeedsEnemyTarget(spec.effect) && (!target || !target.isEnemy || target.hp <= 0)) {
    push(state, { type: 'info', actorId: actor.id, text: `「${spec.name}」没有合法目标` });
    return true;
  }
  if (!correct) {
    push(state, { type: 'miss', actorId: actor.id, text: `「${spec.name}」失败` });
    return true;
  }
  applyEffect(state, actor, target, spec.effect, { combo: state.combo, skillCombo: true });
  push(state, { type: 'status', actorId: actor.id, entryId: `formskill:${formId}:${index}`, text: `${actor.name} 施展「${spec.name}」` });
  if (spec.effect.kind === 'damage') {
    maybeCloneFollowUp(state, actor, target ?? alive(state.enemies)[0]);
  }
  return true;
}

/** 形态招式是否必须选中存活敌方（单体伤害/减益/控制）。 */
function formEffectNeedsEnemyTarget(effect: SystemEffectSpec): boolean {
  if (effect.kind !== 'damage' && effect.kind !== 'debuff' && effect.kind !== 'control') return false;
  return effect.scope !== 'self' && effect.scope !== 'all-enemies' && effect.scope !== 'party';
}

/** 技能目标解析结果：primary 为传给各 effect 的主目标（scope 语义由各 effect 维持）。 */
interface SkillTargetResolution {
  ok: boolean;
  primary: UnitStats | null;
}

/** 缺省 target 推导：按首个效果的 scope/kind 推断（向后兼容旧配置）。 */
function deriveSkillTarget(skill: SkillRpgDef): NonNullable<SkillRpgDef['target']> {
  const effect = (skill.effects?.length ? skill.effects : [skill.effect])[0];
  const scope = effect?.scope;
  if (scope === 'all-enemies') return 'all-enemies';
  if (scope === 'party') return 'all-allies';
  if (scope === 'lowest') return 'lowest-ally';
  if (scope === 'self') return 'self';
  if (effect && (effect.kind === 'heal' || effect.kind === 'buff' || effect.kind === 'revive')) return 'single-ally';
  return 'single-enemy';
}

/** 按 SkillRpgDef.target 校验/选择目标；无合法目标时 ok=false（不消耗资源）。 */
function resolveSkillTarget(
  state: CombatState,
  actor: UnitStats,
  skill: SkillRpgDef,
  intentTarget: UnitStats | null,
): SkillTargetResolution {
  const fail: SkillTargetResolution = { ok: false, primary: null };
  const targetType = skill.target ?? deriveSkillTarget(skill);
  const foes = alive(state.enemies);
  const allies = alive(state.party);
  switch (targetType) {
    case 'single-enemy': {
      // 单体技能必须明确选中存活敌方；非法/缺失目标不再静默回退首敌。
      if (!intentTarget || !intentTarget.isEnemy || intentTarget.hp <= 0) return fail;
      return { ok: true, primary: intentTarget };
    }
    case 'all-enemies': {
      if (foes.length === 0) return fail;
      const primary = intentTarget && intentTarget.isEnemy && intentTarget.hp > 0 ? intentTarget : foes[0]!;
      return { ok: true, primary };
    }
    case 'random-enemy': {
      if (foes.length === 0) return fail;
      const chosen = foes[Math.floor(state.rng() * foes.length)] ?? foes[0]!;
      return { ok: true, primary: chosen };
    }
    case 'self':
      return { ok: true, primary: actor };
    case 'single-ally': {
      // 尊重 effect.targetHolder（如紧箍咒只能对 sun-wukong）
      const effects = skill.effects?.length ? skill.effects : [skill.effect];
      const holder = effects.find((effect) => effect?.targetHolder)?.targetHolder;
      let chosen = intentTarget && !intentTarget.isEnemy && intentTarget.hp > 0 ? intentTarget : null;
      if (!chosen) chosen = holder ? allies.find((u) => u.id === holder) ?? null : actor;
      if (!chosen) return fail;
      if (holder && chosen.id !== holder) return fail;
      return { ok: true, primary: chosen };
    }
    case 'all-allies':
      return allies.length > 0 ? { ok: true, primary: actor } : fail;
    case 'lowest-ally': {
      const lowest = allies.reduce<UnitStats | null>(
        (acc, u) => (acc === null || u.hp / u.maxHp < acc.hp / acc.maxHp ? u : acc),
        null,
      );
      return lowest ? { ok: true, primary: lowest } : fail;
    }
    case 'none':
      return { ok: true, primary: null };
  }
}

interface EffectContext {
  combo: number;
  skillCombo: boolean;
  /** 仅表现层归因（V2.4.1）：true=该效果来自 extraEffects（index > 0），伤害事件带 fromExtraEffect。 */
  extra?: boolean;
}

function applyEffect(
  state: CombatState,
  actor: UnitStats,
  target: UnitStats | null,
  effect: SystemEffectSpec,
  ctx: EffectContext,
): void {
  switch (effect.kind) {
    case 'damage': {
      const enemies = effect.scope === 'all-enemies' ? alive(state.enemies) : [target ?? alive(state.enemies)[0]].filter((u): u is UnitStats => Boolean(u));
      const hits = Math.max(1, Math.min(6, effect.hits ?? 1));
      const skillBonus = ctx.skillCombo ? 1 + COMBAT_RULES.skillComboBonusPerLayer * Math.max(0, ctx.combo - 1) : 1;
      // 度亡真言特攻：命中带指定 traits 的敌人时倍率提升（引擎侧结构兼容读取）
      const vsTrait = (effect as SystemEffectSpec & { vsTrait?: { trait: string; powerMultiplier: number } }).vsTrait;
      for (const enemy of enemies) {
        if (enemy.hp <= 0) continue;
        // 度亡真言等带 vsTrait 的效果只对匹配特性/复活机制的敌人造成伤害；非目标仅执行后续净化。
        if (vsTrait && !enemy.traits?.includes(vsTrait.trait)) continue;
        const traitMult = vsTrait && enemy.traits?.includes(vsTrait.trait) ? vsTrait.powerMultiplier : 1;
        for (let hit = 0; hit < hits; hit += 1) {
          if (enemy.hp <= 0) break;
          const passiveTriggers: PassiveTriggerRef[] = [];
          const raw = rhythmicDamage(state, actor, enemy, (effect.power ?? 1) * skillBonus * traitMult, 1, passiveTriggers, {
            damageType: effect.damageType ?? 'physical',
            ignoreDefPct: effect.ignoreDefPct ?? 0,
          });
          damageUnit(
            state,
            enemy,
            raw,
            actor,
            effect.element,
            passiveTriggers,
            ctx.extra ? { fromExtraEffect: true } : undefined,
          );
        }
      }
      break;
    }
    case 'heal': {
      let targets: UnitStats[];
      if (effect.scope === 'party') targets = alive(state.party);
      else if (effect.scope === 'lowest') {
        const lowest = alive(state.party).reduce<UnitStats | null>(
          (acc, u) => (acc === null || u.hp / u.maxHp < acc.hp / acc.maxHp ? u : acc),
          null,
        );
        targets = lowest ? [lowest] : [];
      } else targets = [target && state.party.includes(target) ? target : actor];
      for (const unit of targets) {
        healUnit(state, unit, unit.maxHp * (effect.power ?? 0.5));
      }
      break;
    }
    case 'buff':
    case 'debuff': {
      const status = makeStatus(effect);
      if (!status) return;
      if (effect.kind === 'buff') {
        const units =
          effect.scope === 'party'
            ? alive(state.party)
            : effect.targetHolder
              ? state.party.filter((u) => u.id === effect.targetHolder)
              : [target && state.party.includes(target) ? target : actor];
        for (const unit of units) addStatus(unit, status);
      } else {
        const units =
          effect.scope === 'all-enemies'
            ? alive(state.enemies)
            : effect.scope === 'self'
              ? [actor]
              : [target].filter((u): u is UnitStats => Boolean(u));
        for (const unit of units) {
          // attackDown 若施加给我方（如变宫娥的代价），同样需要覆盖下一次我方行动；
          // 施加给敌方时保持 turns 原值（由敌方回合末 tick 消耗）。
          const adjusted = status.kind === 'attackDown' && !unit.isEnemy
            ? { ...status, turnsLeft: status.turnsLeft + 1 }
            : status;
          applyControlStatus(state, unit, adjusted);
        }
      }
      break;
    }
    case 'control': {
      const status = makeStatus(effect);
      if (!status) return;
      const units = effect.scope === 'all-enemies' ? alive(state.enemies) : [target].filter((u): u is UnitStats => Boolean(u));
      for (const unit of units) {
        applyControlStatus(state, unit, status.kind === 'capture' ? { ...status, sourceId: actor.id } : status);
      }
      break;
    }
    case 'guard': {
      addStatus(actor, { kind: 'guard', turnsLeft: effect.turns ?? 2, magnitude: 0 });
      push(state, { type: 'status', actorId: actor.id, text: `${actor.name} 摆出护法姿态` });
      break;
    }
    case 'counter': {
      addStatus(actor, { kind: 'counter', turnsLeft: effect.turns ?? 2, magnitude: effect.power ?? 0.8 });
      push(state, { type: 'status', actorId: actor.id, text: `${actor.name} 蓄势待发（受击反击）` });
      break;
    }
    case 'revive': {
      const fallen = state.party.find((u) => u.hp <= 0);
      if (fallen) {
        reviveUnit(state, fallen, effect.healPct ?? 0.5);
      } else {
        push(state, { type: 'info', actorId: actor.id, text: '没有倒地的队友' });
      }
      break;
    }
    case 'purify': {
      // 阵营分路：对友方驱散减益/控制，对敌方驱散增益。
      let units: UnitStats[];
      if (effect.scope === 'all-enemies') units = state.enemies;
      else if (effect.scope === 'party') units = alive(state.party);
      else if (effect.scope === 'self') units = [actor];
      else if (effect.scope === 'lowest') {
        const lowest = alive(state.party).reduce<UnitStats | null>(
          (acc, u) => (acc === null || u.hp / u.maxHp < acc.hp / acc.maxHp ? u : acc),
          null,
        );
        units = lowest ? [lowest] : [];
      } else units = [target].filter((u): u is UnitStats => Boolean(u));
      for (const unit of units) {
        if (unit.isEnemy) {
          for (const kind of ['attackUp', 'defenseUp', 'shield', 'dodge', 'counter', 'guard'] as const) {
            if (unit.statuses.some((s) => s.kind === kind)) {
              removeStatus(unit, kind);
              push(state, { type: 'status', targetId: unit.id, text: `${unit.name} 的增益被变化化解` });
            }
          }
        } else {
          for (const kind of ['burn', 'poison', 'blind', 'attackDown', 'stun', 'sealed', 'capture'] as const) {
            if (unit.statuses.some((s) => s.kind === kind)) {
              removeStatus(unit, kind);
              push(state, { type: 'status', targetId: unit.id, text: `${unit.name} 的异常被净化` });
            }
          }
        }
      }
      break;
    }
    case 'reveal': {
      state.revealActive = true;
      push(state, { type: 'status', text: '照妖镜：本场「识破」判定必对' });
      break;
    }
  }
}

function makeStatus(effect: SystemEffectSpec): StatusEffect | null {
  const kinds: StatusKind[] = [
    'stun',
    'shield',
    'attackUp',
    'defenseUp',
    'burn',
    'dodge',
    'sealed',
    'attackDown',
    'counter',
    'guard',
    'blind',
    'poison',
    'capture',
  ];
  if (!effect.status || !kinds.includes(effect.status as StatusKind)) return null;
  const kind = effect.status as StatusKind;
  const turns = effect.turns ?? 1;
  // attackUp/blind 由受影响单位下一次行动消费；回合末统一 tick −1，
  // 故施加时 +1，确保配置的 turns 真正覆盖相应次数的行动（法天象地、变宫娥代价等）。
  const adjusted = kind === 'attackUp' || kind === 'blind' ? turns + 1 : turns;
  return { kind, turnsLeft: adjusted, magnitude: effect.magnitude ?? 0.3 };
}

/**
 * 四体系行动只读前置校验（与 executeSystemAction 的门禁同序）：
 * 形态限制/封禁 → 次数 → 冷却 → 形态选择 → 目标 → 气。
 * 返回 ok=false 时由引擎拒绝且不消耗行动、不记判定、不回气。
 */
export function validateSystemActionIntent(
  state: CombatState,
  intent: ActionIntent,
  catalogs: SystemCatalogs = runtimeCatalogs,
): { ok: boolean; reason?: string } {
  const actor = unitById(state, intent.actorId);
  if (!actor || actor.hp <= 0) return { ok: false, reason: '行动角色不可用' };
  if (intent.kind === 'skill' && intent.entryId?.startsWith('formskill:')) {
    const match = /^formskill:([^:]+):(\d+)$/.exec(intent.entryId);
    const formId = match?.[1];
    const index = match ? Number(match[2]) : Number.NaN;
    const current = state.forms[actor.id];
    const def = formId ? state.formDefs[formId] : undefined;
    const spec = def?.formSkills[index];
    if (!current || current.formId !== formId || !def || !spec) {
      return { ok: false, reason: '形态招式当前不可用' };
    }
    if (formEffectNeedsEnemyTarget(spec.effect)) {
      const target = intent.targetId ? unitById(state, intent.targetId) : null;
      if (!target || !target.isEnemy || target.hp <= 0) return { ok: false, reason: `「${spec.name}」没有合法目标` };
    }
    return { ok: true };
  }
  if (intent.dismissForm) return { ok: true };
  const resolved = resolveEntry(intent, catalogs);
  // 未找到 approved 条目时沿用既有兜底（普攻）；由执行器决定。
  if (!resolved) return { ok: true };
  const { group, entry } = resolved;
  const target = intent.targetId ? unitById(state, intent.targetId) : null;
  if (group === 'skill') {
    const skill = entry as SkillRpgDef;
    const actorForm = state.forms[actor.id];
    const formDef = actorForm ? state.formDefs[actorForm.formId] : undefined;
    if (formDef) {
      const category = skill.category ?? '招式';
      if (
        (formDef.limitations.disabledSkillIds ?? []).includes(skill.id) ||
        (formDef.limitations.disabledCategories ?? []).includes(category)
      ) {
        return { ok: false, reason: `「${skill.name}」在「${formDef.name}」形态中无法施展` };
      }
    }
    if (actor.statuses.some((s) => s.kind === 'sealed') && (skill.category ?? '招式') === '招式') {
      return { ok: false, reason: `${actor.name} 兵器被收，无法施展「${skill.name}」` };
    }
    if (skill.usesPerBattle !== undefined && (state.skillUses[actor.id]?.[skill.id] ?? 0) >= skill.usesPerBattle) {
      return { ok: false, reason: `「${skill.name}」次数已尽` };
    }
    if ((state.skillCooldowns[actor.id]?.[skill.id] ?? 0) > 0) {
      return { ok: false, reason: `「${skill.name}」尚在冷却中` };
    }
    if (skill.category === '变化' && (skill.formChoices?.length ?? 0) > 0) {
      const formId = intent.formId ?? null;
      if (!formId || !(skill.formChoices ?? []).includes(formId) || !state.formDefs[formId]) {
        return { ok: false, reason: `${actor.name} 未指定有效形态，变化未成` };
      }
    }
    const targetType = skill.target ?? deriveSkillTarget(skill);
    if (targetType === 'random-enemy') {
      if (alive(state.enemies).length === 0) return { ok: false, reason: `「${skill.name}」没有合法目标` };
    } else {
      const resolution = resolveSkillTarget(state, actor, skill, target);
      if (!resolution.ok) return { ok: false, reason: `「${skill.name}」没有合法目标` };
    }
    if (state.qi < costOf(entry)) return { ok: false, reason: '气不足，无法施展' };
    return { ok: true };
  }
  if (group === 'divine') {
    const art = entry as DivineArtDef;
    const actorForm = state.forms[actor.id];
    const formDef = actorForm ? state.formDefs[actorForm.formId] : undefined;
    if (formDef?.limitations.disabledDivineIds?.includes(art.id)) {
      return { ok: false, reason: `「${art.name}」在「${formDef.name}」形态中无法施展` };
    }
    const perBattle = usesOf(entry);
    if (perBattle !== undefined && intent.entryId && (state.artifactUses[intent.entryId] ?? 0) >= perBattle) {
      return { ok: false, reason: `「${entry.name}」次数已尽` };
    }
    if (state.qi < costOf(entry)) return { ok: false, reason: '气不足，无法施展' };
    return { ok: true };
  }
  const perBattle = usesOf(entry);
  if (perBattle !== undefined && intent.entryId) {
    const usedKey = group === 'artifact' ? state.artifactUses : state.itemUses;
    if ((usedKey[intent.entryId] ?? 0) >= perBattle) return { ok: false, reason: `「${entry.name}」次数已尽` };
  }
  return { ok: true };
}

// 注册到引擎：resolvePartyAction 的 skill/artifact/divine/item 分支由此执行。
registerSystemActionExecutor((state, intent, correct) => executeSystemAction(state, intent, correct, runtimeCatalogs));
registerSystemActionValidator((state, intent) => validateSystemActionIntent(state, intent, runtimeCatalogs));
