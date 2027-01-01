import { COMBAT_RULES } from '../../config/gameConfig';
import type { CombatRole, EnemyLevelDef, TreasureStats } from '../../config/gameConfig';
import type { Difficulty } from '../../data/types';
import { mitigation, type DamageType } from './power';
import type { PassiveLoadoutEntry, PassiveSourceMap, PassiveTriggerRef } from './passiveTriggers';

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
 * 横屏回合制战斗纯逻辑（v0.3.0）：
 * - 行动以 1 道题判定：答对命中（连对 1.25/1.5/2.0 倍）、答错落空并遭反击；
 * - 敌方回合可对受击目标做「防守判定」（答对减伤 60%，连对达标完全格挡；跳过/答错全额受击）；
 * - 胜利 = 敌方全灭；失败 = 唐僧倒地（不写档）；逃跑 = 主动认负；
 * - 战斗评价 1–5★ 只影响奖励，不作通关门槛。
 * 全部函数纯函数（rng 可注入），表现层只负责演出。
 */

export type RandomSource = () => number;

export interface SourceRef {
  chapter: string;
  quote: string;
  audit: 'candidate' | 'approved';
}

export interface BasicAction {
  kind: 'physical' | 'spell';
  label?: string;
  power: number;
}

export interface StatBlock {
  hp: number;
  mp: number;
  atk: number;
  mag: number;
  def: number;
  mdef: number;
  spd: number;
}

export interface UnitTemplate {
  id: string;
  name: string;
  portraitKey: string;
  isCore: boolean;
  base: StatBlock;
  growth: StatBlock;
  /** 基础动作（攻击/诵经）；缺省物理 1.0×ATK */
  basicAction?: BasicAction;
  /** 我方定位（可选，用于展示/快照） */
  combatRole?: CombatRole;
}

export interface UnitStats {
  id: string;
  name: string;
  portraitKey: string;
  level: number;
  maxHp: number;
  hp: number;
  mp: number;
  maxMp: number;
  atk: number;
  mag: number;
  def: number;
  mdef: number;
  spd: number;
  isCore: boolean;
  isEnemy: boolean;
  /** 敌方种族（来自 enemies.json kind；用于对妖增伤等判定） */
  kind?: EnemyLevelDef['kind'];
  /** 我方定位（mage/striker/guardian/warden/reserve） */
  combatRole?: CombatRole;
  /** 基础动作（唐僧为 0.7×MAG 诵经） */
  basicAction?: BasicAction;
  statuses: StatusEffect[];
  /**
   * 常驻修正（四体系被动聚合：装备/被动神通）。由 systems.applyPassiveLoadout 写入；
   * 引擎伤害/回复计算时读取。不可变共享对象（浅拷贝安全）。
   */
  mods: UnitMods;
}

export interface UnitMods {
  /** 攻击无视防御比例 0–1 */
  ignoreDefPct: number;
  /** 连对伤害加成比例（对连对 ≥2 层生效） */
  comboDamagePct: number;
  /** 对妖类伤害加成比例 */
  dmgVsDemonPct: number;
  /** 受击减伤比例 */
  dmgTakenPct: number;
  /** 元素伤害减免（火/水/风），0–1 */
  elementReduce: Record<string, number>;
  /** 免疫的元素列表 */
  immuneTo: string[];
  /** 每回合开始为队伍气池回复的比例（0–1，旧共享气池，保留兼容） */
  qiRegenPct: number;
  /** 每回合全队回蓝比例（0–1；P3 法力经济接线，P1 仅聚合） */
  mpRegenPct: number;
}

export function emptyMods(): UnitMods {
  return {
    ignoreDefPct: 0,
    comboDamagePct: 0,
    dmgVsDemonPct: 0,
    dmgTakenPct: 0,
    elementReduce: {},
    immuneTo: [],
    qiRegenPct: 0,
    mpRegenPct: 0,
  };
}

export type StatusKind =
  | 'stun'
  | 'shield'
  | 'attackUp'
  | 'defenseUp'
  | 'burn'
  | 'dodge'
  | 'sealed'
  | 'attackDown'
  | 'counter'
  | 'guard';

export interface StatusEffect {
  kind: StatusKind;
  turnsLeft: number;
  magnitude: number;
}

export type ActionKind = 'attack' | 'skill' | 'artifact' | 'divine' | 'item' | 'defend' | 'flee';

export interface ActionIntent {
  kind: ActionKind;
  actorId: string;
  targetId: string | null;
  entryId?: string;
}

export interface CombatEvent {
  type:
    | 'action-start'
    | 'hit'
    | 'critical'
    | 'miss'
    | 'countered'
    | 'damage'
    | 'heal'
    | 'ko'
    | 'defending'
    | 'defense-offered'
    | 'blocked'
    | 'partial-block'
    | 'status'
    | 'qi'
    | 'enemy-turn'
    | 'victory'
    | 'defeat'
    | 'fled'
    | 'info';
  actorId?: string;
  targetId?: string;
  amount?: number;
  text?: string;
  /**
   * 打斗表现层元数据（可选，不参与任何规则/数值计算）：
   * 供时间轴把事件精确映射到动作、特效与音效；既有规则测试不依赖这些字段。
   */
  actionKind?: ActionKind;
  entryId?: string;
  entryName?: string;
  skillName?: string;
  element?: string;
  cause?: 'basic' | 'skill' | 'artifact' | 'divine' | 'item' | 'counter' | 'burn' | 'enemy-skill' | 'enemy-basic' | 'death-save';
  shielded?: boolean;
  revive?: boolean;
  deathSave?: boolean;
  infoKind?: 'dodge' | 'guard-intercept' | 'immune' | 'skill-cast' | 'reveal' | 'other';
  /**
   * 被动触发归因（仅表现层使用，不参与规则/数值/事件数量的计算）：
   * 只在对应被动确实生效的事件上出现；没有归因时保持 undefined。
   */
  passiveTriggers?: PassiveTriggerRef[];
  /**
   * 仅表现层归因（V2.4.1）：该伤害事件来自条目附加效果（extraEffects 的第 2 项起）。
   * 不参与规则/数值/事件数量；时间轴据此把「附加伤害」与主效果/主命中分开演出。
   */
  fromExtraEffect?: boolean;
}

export interface CombatState {
  nan: number;
  difficulty: Difficulty;
  round: number;
  phase: 'party' | 'enemy' | 'ended';
  result: 'victory' | 'defeat' | null;
  party: UnitStats[];
  enemies: UnitStats[];
  /** 队伍共享气池 */
  qi: number;
  maxQi: number;
  /** 当前连对层数（连续答对次数，答错归零） */
  combo: number;
  maxCombo: number;
  /** 行动角色索引（party 阶段） */
  activePartyIndex: number;
  /** 敌方行动队列（enemy 阶段） */
  enemyQueue: number[];
  /** 本轮已行动的我方角色 id（全部行动完进入敌方阶段） */
  actedPartyIds: Set<string>;
  defendingIds: Set<string>;
  judgments: { correct: number; total: number };
  events: CombatEvent[];
  rng: RandomSource;
  /** 每难每难度战斗评价（结算时写入） */
  stars: number | null;
  /** 宝物（原法宝）本场已用次数（key = 宝物 id；每场新 state 为空） */
  artifactUses: Record<string, number>;
  /** 道具本场已用次数（key = 道具 id） */
  itemUses: Record<string, number>;
  /** 免死条目（由 systems 注入：锦襕袈裟等） */
  deathSaveEntries: { entryId: string; holderId: string; healPct: number }[];
  /** 已触发过的免死条目 id */
  deathSavesUsed: string[];
  /** 识破（火眼金睛）：本场剩余次数 */
  seeThrough: { usesLeft: number; maxPerBattle: number };
  /** 照妖镜等：本场「识破」类判定必对 */
  revealActive: boolean;
  /** 敌方技能表（enemyId → 技能，由 enemies 配置经审核后注入） */
  enemySkills: Record<string, EnemySkillSpec[]>;
  /** 本场 approved 被动 loadout（由 systems.prepareParty 生成，场景注入；仅元数据） */
  passiveLoadout: PassiveLoadoutEntry[];
  /** holderId → 被动来源归因（由 systems.prepareParty 生成，场景注入；仅元数据） */
  passiveSources: Record<string, PassiveSourceMap>;
  /**
   * 本场携带的宝物 id（V2.4，经 systems.prepareParty 规范化后注入；槽位顺序，仅合法且已拥有的条目）。
   * 宝物行动只允许使用其中的 id（领域层兜底，不能只靠 UI 隐藏）。
   */
  treasureLoadout: string[];
  /** 本场携带宝物合计属性（V2.4，由 systems.prepareParty 求和并封顶后注入；仅展示/元数据） */
  treasureStats: TreasureStats;
}

export interface EnemySkillSpec {
  name: string;
  power: number;
  element?: 'fire' | 'water' | 'wind';
  /** 可选：缺省按 element 判定（有 element=magic，否则 physical） */
  damageType?: DamageType;
  status?: StatusKind;
  magnitude?: number;
  turns?: number;
}

export function comboMultiplier(consecutiveCorrect: number): number {
  const tiers = COMBAT_RULES.comboMultipliers;
  if (consecutiveCorrect <= 0) return 0;
  return tiers[Math.min(consecutiveCorrect - 1, tiers.length - 1)] ?? tiers[tiers.length - 1] ?? 1;
}

export function qiGainFor(consecutiveCorrect: number): number {
  if (consecutiveCorrect <= 0) return 0;
  return COMBAT_RULES.qiGainCorrect + COMBAT_RULES.qiGainComboBonus * Math.max(0, consecutiveCorrect - 1);
}

/** 取整采用四舍六入五成双（与 issue #5 §6.2 面板/CP 锚点表一致：Lv.50 八戒 MAG 30.5→30）。 */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff > 0.5) return floor + 1;
  if (diff < 0.5) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

export function statsForLevel(template: UnitTemplate, level: number): UnitStats {
  const l = Math.max(1, Math.floor(level));
  const scale = (value: number, growth: number): number => roundHalfEven(value + growth * (l - 1));
  const hp = Math.max(1, scale(template.base.hp, template.growth.hp));
  const mp = Math.max(0, scale(template.base.mp, template.growth.mp));
  return {
    id: template.id,
    name: template.name,
    portraitKey: template.portraitKey,
    level: l,
    maxHp: hp,
    hp,
    maxMp: mp,
    mp,
    atk: Math.max(1, scale(template.base.atk, template.growth.atk)),
    mag: Math.max(0, scale(template.base.mag, template.growth.mag)),
    def: Math.max(0, scale(template.base.def, template.growth.def)),
    mdef: Math.max(0, scale(template.base.mdef, template.growth.mdef)),
    spd: Math.max(0, scale(template.base.spd, template.growth.spd)),
    isCore: template.isCore,
    isEnemy: false,
    combatRole: template.combatRole,
    basicAction: template.basicAction ? { ...template.basicAction } : undefined,
    statuses: [],
    mods: emptyMods(),
  };
}

export function cloneUnit(unit: UnitStats): UnitStats {
  return {
    ...unit,
    statuses: unit.statuses.map((s) => ({ ...s })),
    mods: { ...unit.mods, elementReduce: { ...unit.mods.elementReduce }, immuneTo: [...unit.mods.immuneTo] },
    ...(unit.basicAction ? { basicAction: { ...unit.basicAction } } : {}),
  };
}

export function emptyTreasureStats(): TreasureStats {
  return { atkPct: 0, defPct: 0, hpPct: 0 };
}

export function createCombat(options: {
  nan: number;
  difficulty: Difficulty;
  party: UnitStats[];
  enemies: UnitStats[];
  rng?: RandomSource;
  /** 已废弃：新属性公式不再使用比例制回合系数（保留入参兼容旧调用方）。 */
  roundsFactor?: number;
  /** 本场携带的宝物 id（V2.4 可选；缺省为空，场景可在 createCombat 后设置）。 */
  treasureLoadout?: readonly string[];
  /** 本场宝物合计属性（V2.4 可选；缺省为零值）。 */
  treasureStats?: TreasureStats;
}): CombatState {
  const rng = options.rng ?? Math.random;
  const enemies = options.enemies.map(cloneUnit);
  return {
    nan: options.nan,
    difficulty: options.difficulty,
    round: 1,
    phase: 'party',
    result: null,
    party: options.party.map(cloneUnit),
    enemies,
    qi: 0,
    maxQi: COMBAT_RULES.maxQi,
    combo: 0,
    maxCombo: 0,
    activePartyIndex: 0,
    enemyQueue: [],
    actedPartyIds: new Set<string>(),
    defendingIds: new Set<string>(),
    judgments: { correct: 0, total: 0 },
    events: [],
    rng,
    stars: null,
    artifactUses: {},
    itemUses: {},
    deathSaveEntries: [],
    deathSavesUsed: [],
    seeThrough: { usesLeft: 0, maxPerBattle: 0 },
    revealActive: false,
    enemySkills: {},
    passiveLoadout: [],
    passiveSources: {},
    treasureLoadout: [...(options.treasureLoadout ?? [])],
    treasureStats: { ...(options.treasureStats ?? emptyTreasureStats()) },
  };
}

export function alive(units: UnitStats[]): UnitStats[] {
  return units.filter((u) => u.hp > 0);
}

export function push(state: CombatState, event: CombatEvent): void {
  state.events.push(event);
}

/** 状态查找/叠加/移除（供 systems 与引擎共用）。 */
export function addStatus(unit: UnitStats, status: StatusEffect): void {
  const existing = unit.statuses.find((s) => s.kind === status.kind);
  if (existing) {
    existing.turnsLeft = Math.max(existing.turnsLeft, status.turnsLeft);
    existing.magnitude = status.magnitude;
  } else {
    unit.statuses.push({ ...status });
  }
}

export function removeStatus(unit: UnitStats, kind: StatusKind): void {
  unit.statuses = unit.statuses.filter((s) => s.kind !== kind);
}

/** 攻击力（含攻/守与增减益修正）。 */
export function effectiveAtk(unit: UnitStats): number {
  let atk = unit.atk;
  for (const status of unit.statuses) {
    if (status.kind === 'attackUp') atk *= 1 + status.magnitude;
    if (status.kind === 'attackDown') atk *= 1 - Math.min(1, status.magnitude);
  }
  return Math.max(1, atk);
}

/** 法强（含攻/守与增减益修正；attackUp/attackDown 同时作用于法术输出）。 */
export function effectiveMag(unit: UnitStats): number {
  let mag = unit.mag;
  for (const status of unit.statuses) {
    if (status.kind === 'attackUp') mag *= 1 + status.magnitude;
    if (status.kind === 'attackDown') mag *= 1 - Math.min(1, status.magnitude);
  }
  return Math.max(0, mag);
}

/** 防御力（含防御增益修正）。 */
export function effectiveDef(unit: UnitStats): number {
  let def = unit.def;
  for (const status of unit.statuses) {
    if (status.kind === 'defenseUp') def *= 1 + status.magnitude;
  }
  return Math.max(0, def);
}

export interface DamageOptions {
  damageType?: DamageType;
  /** 技能级破防（与装备 mods.ignoreDefPct 相加后按 ignoreDefCap 封顶） */
  ignoreDefPct?: number;
}

/**
 * 属性入公式（issue #5 §5.2）：
 * 物理 = ATK_eff × power × comboMult × (1 + 增伤修正) × (1 − r物)
 * 法术 = MAG_eff × power × comboMult × (1 + 增伤修正) × (1 − r法)
 * 增伤修正 = comboDamagePct（连对 ≥2）+ dmgVsDemonPct（目标 kind=demon/boss）；
 * attackUp/attackDown 已含在 ATK_eff/MAG_eff；破防作用于目标 DEF/MDEF（上限 ignoreDefCap）。
 */
export function computeDamage(
  state: CombatState,
  actor: UnitStats,
  target: UnitStats,
  power = 1,
  comboMult = 1,
  options: DamageOptions = {},
  outPassiveTriggers?: PassiveTriggerRef[],
): number {
  const damageType: DamageType = options.damageType ?? 'physical';
  const attribute = damageType === 'magic' ? effectiveMag(actor) : effectiveAtk(actor);
  let bonus = 0;
  if (state.combo >= 2 && actor.mods.comboDamagePct > 0) {
    bonus += actor.mods.comboDamagePct;
    if (outPassiveTriggers) {
      for (const source of state.passiveSources?.[actor.id]?.comboDamagePct ?? []) {
        outPassiveTriggers.push({
          entryId: source.entryId,
          on: 'onHit',
          holderId: actor.id,
          reason: 'combo-bonus',
          amount: source.value,
        });
      }
    }
  }
  if (actor.mods.dmgVsDemonPct > 0 && (target.kind === 'demon' || target.kind === 'boss')) {
    bonus += actor.mods.dmgVsDemonPct;
  }
  const ignoreDefPct = (actor.mods.ignoreDefPct ?? 0) + (options.ignoreDefPct ?? 0);
  const resistance = mitigation(
    damageType === 'magic' ? target.mdef : target.def,
    target.level,
    ignoreDefPct,
  );
  const raw = attribute * Math.max(0.1, power) * Math.max(1, comboMult) * (1 + bonus) * (1 - resistance);
  return Math.max(1, Math.round(raw));
}

/**
 * 我方伤害（新属性公式，默认物理；兼容旧调用名）。
 * actor 可为 null（极端兜底）：退化为 1×power 的固定基础值。
 */
export function rhythmicDamage(
  state: CombatState,
  actor: UnitStats | null,
  target: UnitStats,
  power = 1,
  comboMult = 1,
  outPassiveTriggers?: PassiveTriggerRef[],
  options: DamageOptions = {},
): number {
  if (!actor) {
    const r = mitigation(target.def, target.level, options.ignoreDefPct ?? 0);
    return Math.max(1, Math.round(Math.max(0.1, power) * Math.max(1, comboMult) * (1 - r)));
  }
  return computeDamage(state, actor, target, power, comboMult, options, outPassiveTriggers);
}

/** 敌方技能伤害类型缺省口径：有 element 视为法术，否则物理（可显式 damageType 覆盖）。 */
export function resolveEnemySkillDamageType(skill: Pick<EnemySkillSpec, 'element' | 'damageType'>): DamageType {
  return skill.damageType ?? (skill.element ? 'magic' : 'physical');
}

/**
 * 敌方普攻/技能伤害（与 §5.2 同一公式）：
 * 用敌方 ATK（物理）或 MAG（法术）× power，对目标 DEF/MDEF 减伤；
 * 不再使用受击者最大气血比例，也不再乘难度百分比（难度只缩放敌人数值本身）。
 */
export function enemyHitDamage(
  state: CombatState,
  enemy: UnitStats,
  target: UnitStats,
  power = 1,
  damageType: DamageType = 'physical',
): number {
  void state;
  const attribute = damageType === 'magic' ? effectiveMag(enemy) : effectiveAtk(enemy);
  const resistance = mitigation(damageType === 'magic' ? target.mdef : target.def, target.level, 0);
  const raw = attribute * Math.max(0.1, power) * (1 - resistance);
  return Math.max(1, Math.round(raw));
}

/**
 * 答错遭反击：max(1, round(敌将 ATK_eff × counterPower × (1 − r物)))（§5.2 / §5.3）。
 * 攻击方走 effectiveAtk（含 attackUp/attackDown），与敌方普攻同一口径。
 */
export function counterDamage(
  state: CombatState,
  enemy: UnitStats,
  target: UnitStats,
): number {
  void state;
  const resistance = mitigation(target.def, target.level, 0);
  return Math.max(1, Math.round(effectiveAtk(enemy) * COMBAT_RULES.counterPower * (1 - resistance)));
}

function tickStatuses(units: UnitStats[], state: CombatState): void {
  for (const unit of units) {
    unit.statuses = unit.statuses.filter((status) => {
      if (status.kind === 'burn' && unit.hp > 0) {
        const amount = Math.max(1, Math.ceil(status.magnitude));
        unit.hp = Math.max(0, unit.hp - amount);
        push(state, { type: 'damage', targetId: unit.id, amount, cause: 'burn', text: `${unit.name} 被灼烧` });
        if (unit.hp === 0) push(state, { type: 'ko', targetId: unit.id, text: `${unit.name} 倒下` });
      }
      // 定身/封禁在轮到该单位行动时消耗（敌方在 beginEnemyStep、我方在 resolvePartyAction）。
      if (status.kind === 'stun' || status.kind === 'sealed') return true;
      status.turnsLeft -= 1;
      return status.turnsLeft > 0;
    });
  }
}

export function unitById(state: CombatState, id: string): UnitStats | null {
  return state.party.find((u) => u.id === id) ?? state.enemies.find((u) => u.id === id) ?? null;
}

function isDefending(state: CombatState, unitId: string): boolean {
  return state.defendingIds.has(unitId);
}

/** 记录判定并维护连对层数。 */
function recordJudgment(state: CombatState, correct: boolean): number {
  state.judgments.total += 1;
  if (correct) {
    state.judgments.correct += 1;
    state.combo += 1;
    state.maxCombo = Math.max(state.maxCombo, state.combo);
    const qi = qiGainFor(state.combo);
    state.qi = Math.min(state.maxQi, state.qi + qi);
    if (qi > 0) push(state, { type: 'qi', amount: qi, text: `气 +${qi}` });
  } else {
    state.combo = 0;
  }
  return state.combo;
}

/**
 * 结算一次伤害：目标护盾减伤 → 目标常驻减伤 → 元素减免/免疫 → 至少 1 点。
 * source 为攻击方（用于命中率修正等扩展）；element 为伤害元素。
 */
export function damageUnit(
  state: CombatState,
  target: UnitStats,
  rawAmount: number,
  source: UnitStats | null,
  element?: string,
  /**
   * 调用方已确认实际生效的被动归因（如连对 comboDamagePct）；
   * 元素减免/免疫的归因由本函数从 state.passiveSources 读取。
   */
  extraPassiveTriggers?: readonly PassiveTriggerRef[],
  /**
   * 仅表现层归因（V2.4.1）：附加效果造成的伤害传 `{ fromExtraEffect: true }`，事件带同名标记；
   * 既有调用方不传，事件保持原样（无该字段）。
   */
  meta?: { fromExtraEffect?: boolean },
): void {
  if (target.hp <= 0) return;
  let raw = rawAmount;
  const elementPassiveTriggers: PassiveTriggerRef[] = [];
  if (element) {
    if (target.mods.immuneTo.includes(element)) {
      for (const entryId of state.passiveSources?.[target.id]?.immuneTo?.[element] ?? []) {
        elementPassiveTriggers.push({
          entryId,
          on: 'elementReduce',
          holderId: target.id,
          reason: 'element-immune',
          element,
        });
      }
      push(state, {
        type: 'info',
        targetId: target.id,
        element,
        infoKind: 'immune',
        text: `${target.name} 免疫${element === 'fire' ? '火' : element === 'water' ? '水' : '风'}系伤害`,
        ...(elementPassiveTriggers.length > 0 ? { passiveTriggers: elementPassiveTriggers } : {}),
      });
      return;
    }
    const reduce = target.mods.elementReduce[element] ?? 0;
    if (reduce > 0) {
      raw *= 1 - Math.min(1, reduce);
      for (const sourceRef of state.passiveSources?.[target.id]?.elementReduce?.[element] ?? []) {
        elementPassiveTriggers.push({
          entryId: sourceRef.entryId,
          on: 'elementReduce',
          holderId: target.id,
          reason: 'element-reduce',
          element,
          amount: sourceRef.value,
        });
      }
    }
  }
  const shield = target.statuses.find((s) => s.kind === 'shield');
  if (shield) raw *= 1 - Math.min(1, shield.magnitude);
  const defenseUp = target.statuses.find((s) => s.kind === 'defenseUp');
  if (defenseUp) raw *= 1 - Math.min(0.75, defenseUp.magnitude * 0.5);
  if (target.mods.dmgTakenPct > 0) raw *= 1 - Math.min(1, target.mods.dmgTakenPct);
  const amount = Math.max(1, Math.ceil(raw));
  target.hp = Math.max(0, target.hp - amount);
  const passiveTriggers = [...elementPassiveTriggers, ...(extraPassiveTriggers ?? [])];
  push(state, {
    type: 'damage',
    actorId: source?.id,
    targetId: target.id,
    amount,
    element,
    shielded: shield !== undefined,
    text: `${target.name} 受到 ${amount} 点伤害`,
    ...(passiveTriggers.length > 0 ? { passiveTriggers } : {}),
    ...(meta?.fromExtraEffect ? { fromExtraEffect: true } : {}),
  });
  if (target.hp === 0) push(state, { type: 'ko', targetId: target.id, text: `${target.name} 被击败` });
}

/** 治疗：不超过最大气血。 */
export function healUnit(state: CombatState, target: UnitStats, amount: number): void {
  if (target.hp <= 0) return;
  const before = target.hp;
  target.hp = Math.min(target.maxHp, target.hp + Math.max(1, Math.ceil(amount)));
  const healed = target.hp - before;
  if (healed > 0) push(state, { type: 'heal', targetId: target.id, amount: healed, text: `${target.name} 回复 ${healed} 点气血` });
}

/** 复活倒地单位（救命毫毛等）：以最大气血比例起身。 */
export function reviveUnit(state: CombatState, target: UnitStats, healPct: number): void {
  if (target.hp > 0) return;
  target.hp = Math.max(1, Math.ceil(target.maxHp * Math.max(0.01, healPct)));
  push(state, { type: 'heal', targetId: target.id, amount: target.hp, revive: true, text: `${target.name} 死而复生！` });
}

/** 我方行动判定：答对/答错决定行动结果。 */
export function resolvePartyAction(
  state: CombatState,
  intent: ActionIntent,
  correct: boolean,
): CombatState {
  if (state.phase !== 'party' || state.result) return state;
  const explicitIndex = state.party.findIndex((u) => u.id === intent.actorId);
  const actor = (explicitIndex >= 0 ? state.party[explicitIndex] : state.party[state.activePartyIndex]) ?? state.party[state.activePartyIndex];
  if (!actor || actor.hp <= 0) return state;
  if (state.actedPartyIds.has(actor.id)) return state; // 同一轮不能重复行动
  // 被封禁（金刚琢收兵等）：本回合无法行动，消耗状态并让位。
  if (actor.statuses.some((s) => s.kind === 'sealed')) {
    removeStatus(actor, 'sealed');
    push(state, { type: 'status', actorId: actor.id, text: `${actor.name} 兵器被收，无法行动` });
    if (checkEnd(state)) return state;
    advanceToNextPartyActor(state, actor.id);
    return state;
  }
  if (actor.statuses.some((s) => s.kind === 'stun')) {
    const status = actor.statuses.find((s) => s.kind === 'stun')!;
    status.turnsLeft -= 1;
    if (status.turnsLeft <= 0) removeStatus(actor, 'stun');
    push(state, { type: 'status', actorId: actor.id, text: `${actor.name} 被定身，无法行动` });
    if (checkEnd(state)) return state;
    advanceToNextPartyActor(state, actor.id);
    return state;
  }
  // 宝物行动必须来自本场携带列表（V2.4 领域层兜底）：未携带/伪造/缺 entryId 一律按无效行动处理，
  // 不记判定、不改变连对、不触发反击/伤害/次数消耗，但仍消耗该角色本回合并推进。
  if (intent.kind === 'artifact' && (!intent.entryId || !state.treasureLoadout?.includes(intent.entryId))) {
    push(state, { type: 'info', actorId: actor.id, text: '未携带该宝物，行动无效' });
    advanceToNextPartyActor(state, actor.id);
    return state;
  }
  const target = intent.targetId ? unitById(state, intent.targetId) : null;
  push(state, {
    type: 'action-start',
    actorId: actor.id,
    targetId: target?.id,
    actionKind: intent.kind,
    entryId: intent.entryId,
    text: `${actor.name} 使用「${actionLabel(intent.kind)}」`,
  });

  if (intent.kind === 'flee') {
    state.phase = 'ended';
    state.result = 'defeat';
    push(state, { type: 'fled', text: '队伍撤退，本场作罢（不写档）' });
    return state;
  }

  const combo = recordJudgment(state, correct);

  if (intent.kind === 'defend') {
    if (correct) {
      state.defendingIds.add(actor.id);
      push(state, { type: 'defending', actorId: actor.id, text: `${actor.name} 摆出防御姿态（下次受击 −30%）` });
    } else {
      state.defendingIds.delete(actor.id);
      push(state, { type: 'info', actorId: actor.id, text: `${actor.name} 防御失败，未进入姿态` });
    }
    if (checkEnd(state)) return state;
    advanceToNextPartyActor(state, actor.id);
    return state;
  }

  if (intent.kind === 'attack') {
    const enemy = target ?? alive(state.enemies)[0];
    if (!enemy) {
      advanceToNextPartyActor(state, actor.id);
      return state;
    }
    if (!correct) {
      push(state, { type: 'miss', actorId: actor.id, targetId: enemy.id, text: `${actor.name} 攻击落空` });
      const counter = counterDamage(state, enemy, actor);
      damageUnit(state, actor, counter, enemy);
      push(state, { type: 'countered', actorId: enemy.id, targetId: actor.id, amount: counter, text: `${enemy.name} 反击` });
      if (checkEnd(state)) return state;
    } else {
      const mult = comboMultiplier(combo);
      const passiveTriggers: PassiveTriggerRef[] = [];
      const basic = actor.basicAction ?? { kind: 'physical' as const, power: 1 };
      const raw = computeDamage(
        state,
        actor,
        enemy,
        basic.power,
        mult,
        { damageType: basic.kind === 'spell' ? 'magic' : 'physical' },
        passiveTriggers,
      );
      damageUnit(state, enemy, raw, actor, undefined, passiveTriggers);
      if (mult >= 2) push(state, { type: 'critical', actorId: actor.id, targetId: enemy.id, text: '暴击！' });
      else push(state, { type: 'hit', actorId: actor.id, targetId: enemy.id, amount: raw });
    }
    state.defendingIds.delete(actor.id);
    if (checkEnd(state)) return state;
    advanceToNextPartyActor(state, actor.id);
    return state;
  }

  // 技能/宝物/神通/道具：M2 起交给四体系执行器（systems.ts 注册）；未注册或无条目时按普攻兜底。
  if (systemActionExecutor) {
    const handled = systemActionExecutor(state, intent, correct);
    if (handled) {
      if (checkEnd(state)) return state;
      advanceToNextPartyActor(state, actor.id);
      return state;
    }
  }
  const enemy = target ?? alive(state.enemies)[0];
  if (enemy && correct) {
    const passiveTriggers: PassiveTriggerRef[] = [];
    const basic = actor.basicAction ?? { kind: 'physical' as const, power: 1 };
    const raw = computeDamage(
      state,
      actor,
      enemy,
      basic.power,
      comboMultiplier(combo),
      { damageType: basic.kind === 'spell' ? 'magic' : 'physical' },
      passiveTriggers,
    );
    damageUnit(state, enemy, raw, actor, undefined, passiveTriggers);
    push(state, { type: 'hit', actorId: actor.id, targetId: enemy.id, amount: raw, text: `${actor.name} 行动奏效` });
  } else if (enemy) {
    push(state, { type: 'miss', actorId: actor.id, targetId: enemy.id, text: `${actor.name} 行动失败` });
    const counter = counterDamage(state, enemy, actor);
    damageUnit(state, actor, counter, enemy);
    push(state, { type: 'countered', actorId: enemy.id, targetId: actor.id, amount: counter, text: `${enemy.name} 反击` });
  }
  if (checkEnd(state)) return state;
  advanceToNextPartyActor(state, actor.id);
  return state;
}

/**
 * 四体系行动执行器（systems.ts 注册）。返回 true 表示已处理（引擎负责回合推进），
 * false 表示无对应条目（引擎按普攻兜底）。type-only 依赖避免与 systems 的运行时循环。
 */
export type SystemActionExecutor = (state: CombatState, intent: ActionIntent, correct: boolean) => boolean;

let systemActionExecutor: SystemActionExecutor | null = null;

export function registerSystemActionExecutor(executor: SystemActionExecutor): void {
  systemActionExecutor = executor;
}

function actionLabel(kind: ActionKind): string {
  switch (kind) {
    case 'attack': return '攻击';
    case 'skill': return '技能';
    case 'artifact': return '宝物';
    case 'divine': return '神通';
    case 'item': return '道具';
    case 'defend': return '防御';
    case 'flee': return '逃跑';
  }
}

/** 我方阶段：轮到下一个存活角色；全部行动完进入敌方阶段。 */
function advanceToNextPartyActor(state: CombatState, actedId: string): void {
  state.actedPartyIds.add(actedId);
  const members = state.party;
  for (let step = 1; step <= members.length; step += 1) {
    const index = (state.activePartyIndex + step) % members.length;
    const member = members[index];
    if (member && member.hp > 0 && !state.actedPartyIds.has(member.id)) {
      state.activePartyIndex = index;
      return;
    }
  }
  beginEnemyTurn(state);
}

function beginEnemyTurn(state: CombatState): void {
  if (checkEnd(state)) return;
  state.actedPartyIds.clear();
  state.round += 1;
  state.phase = 'enemy';
  state.enemyQueue = alive(state.enemies).map((enemy) => state.enemies.indexOf(enemy));
  push(state, { type: 'enemy-turn', text: `第 ${state.round} 回合 · 敌方行动` });
}

export interface PendingEnemyStep {
  enemyId: string;
  targetId: string;
  skill?: EnemySkillSpec;
}

/** 敌方回合开始一个行动：返回待防守判定的目标（供场景出题）。 */
export function beginEnemyStep(state: CombatState): PendingEnemyStep | null {
  if (state.phase !== 'enemy' || state.result) return null;
  for (;;) {
    const index = state.enemyQueue[0];
    if (index === undefined) {
      endEnemyTurn(state);
      return null;
    }
    state.enemyQueue.shift();
    const enemy = state.enemies[index];
    if (!enemy || enemy.hp <= 0) continue;
    // 定身/强控：跳过本回合行动并消耗状态（Boss 免疫由 M3 敌方配置决定）。
    const stun = enemy.statuses.findIndex((s) => s.kind === 'stun');
    if (stun >= 0) {
      const status = enemy.statuses[stun]!;
      status.turnsLeft -= 1;
      if (status.turnsLeft <= 0) enemy.statuses.splice(stun, 1);
      push(state, { type: 'status', targetId: enemy.id, text: `${enemy.name} 被定住，无法行动` });
      continue;
    }
    const targets = alive(state.party);
    const target = targets.length > 0 ? targets[Math.floor(state.rng() * targets.length)] ?? targets[0]! : null;
    if (!target) continue;
    push(state, { type: 'defense-offered', actorId: enemy.id, targetId: target.id, text: `${enemy.name} 攻击 ${target.name}！` });
    const skills = state.enemySkills[enemy.id] ?? [];
    const skill = skills.length > 0 ? skills[Math.floor(state.rng() * skills.length)] : undefined;
    if (skill) {
      push(state, {
        type: 'status',
        actorId: enemy.id,
        skillName: skill.name,
        element: skill.element,
        cause: 'enemy-skill',
        text: `${enemy.name} 施展「${skill.name}」！`,
      });
    }
    return { enemyId: enemy.id, targetId: target.id, skill };
  }
}

/** 应用敌方一步：传入防守判定结果（跳过 = skipped）。 */
export function applyEnemyStep(
  state: CombatState,
  pending: PendingEnemyStep,
  defenseJudgment: { correct: boolean; skipped: boolean },
): CombatState {
  if (state.phase !== 'enemy' || state.result) return state;
  const enemy = unitById(state, pending.enemyId);
  const target = unitById(state, pending.targetId);
  if (!enemy || !target || enemy.hp <= 0 || target.hp <= 0) {
    if (state.enemyQueue.length === 0) endEnemyTurn(state);
    return state;
  }
  // 变化规避（七十二变等）：本次攻击落空。
  if (target.statuses.some((s) => s.kind === 'dodge')) {
    removeStatus(target, 'dodge');
    push(state, { type: 'info', targetId: target.id, infoKind: 'dodge', text: `${target.name} 变化规避，攻击落空` });
    if (state.enemyQueue.length === 0) endEnemyTurn(state);
    return state;
  }
  // 护法挡伤（卷帘护法/化龙护主）：伤害转移到守护者。
  const guarder = alive(state.party).find(
    (u) => u.id !== target.id && u.statuses.some((s) => s.kind === 'guard'),
  );
  const hitTarget = guarder ?? target;
  if (guarder) push(state, { type: 'info', actorId: guarder.id, infoKind: 'guard-intercept', text: `${guarder.name} 为 ${target.name} 挡下攻击` });
  const skillPower = pending.skill?.power && pending.skill.power > 0 ? pending.skill.power : 1;
  const skillDamageType = pending.skill ? resolveEnemySkillDamageType(pending.skill) : 'physical';
  const raw = enemyHitDamage(state, enemy, hitTarget, skillPower, skillDamageType);
  const wasDefending = isDefending(state, target.id);
  let damage = raw;
  if (wasDefending) {
    damage = Math.max(1, Math.ceil(raw * (1 - COMBAT_RULES.defendDamageReduction)));
  }
  if (!defenseJudgment.skipped) {
    const combo = recordJudgment(state, defenseJudgment.correct);
    if (defenseJudgment.correct && combo >= COMBAT_RULES.perfectBlockCombo) {
      push(state, { type: 'blocked', actorId: hitTarget.id, text: `${hitTarget.name} 完美格挡！` });
      state.defendingIds.delete(target.id);
      if (state.enemyQueue.length === 0) endEnemyTurn(state);
      return state;
    }
    if (defenseJudgment.correct) {
      damage = Math.max(1, Math.ceil(damage * (1 - COMBAT_RULES.defenseReduction)));
      push(state, { type: 'partial-block', actorId: hitTarget.id, text: `${hitTarget.name} 格挡，减伤 60%` });
    }
  }
  if (pending.skill?.power === 0) {
    // 纯控制技能（收兵/收人）：不造成直接伤害。
    push(state, { type: 'status', targetId: hitTarget.id, skillName: pending.skill.name, element: pending.skill.element, cause: 'enemy-skill', text: `「${pending.skill.name}」命中 ${hitTarget.name}` });
  } else {
    damageUnit(state, hitTarget, damage, enemy, pending.skill?.element);
  }
  if (pending.skill?.status && hitTarget.hp > 0) {
    addStatus(hitTarget, {
      kind: pending.skill.status,
      turnsLeft: pending.skill.turns ?? 1,
      magnitude: pending.skill.magnitude ?? 0.3,
    });
  }
  state.defendingIds.delete(target.id);
  if (checkEnd(state)) return state;
  // 受击反击（倒打一耙）：每受击一次反击一次。
  const counterStatus = hitTarget.statuses.find((s) => s.kind === 'counter');
  if (counterStatus && hitTarget.hp > 0 && enemy.hp > 0) {
    const passiveTriggers: PassiveTriggerRef[] = [];
    const counter = computeDamage(
      state,
      hitTarget,
      enemy,
      counterStatus.magnitude,
      1,
      { damageType: 'physical' },
      passiveTriggers,
    );
    damageUnit(state, enemy, counter, hitTarget, undefined, passiveTriggers);
    push(state, { type: 'countered', actorId: hitTarget.id, targetId: enemy.id, amount: counter, text: `${hitTarget.name} 倒打一耙` });
    if (checkEnd(state)) return state;
  }
  if (state.enemyQueue.length === 0) endEnemyTurn(state);
  return state;
}

/** 敌方阶段结束：清理防御姿态、回合切换回我方。 */
function endEnemyTurn(state: CombatState): void {
  if (checkEnd(state)) return;
  tickStatuses(state.party, state);
  tickStatuses(state.enemies, state);
  if (checkEnd(state)) return;
  // 锡杖等：回合开始回气。P1 过渡期共享气池仍为技能资源，九环锡杖的 mpRegenPct 暂按回气结算；
  // P3 切换每角色法力后改为回蓝（见 issue #5 §8.1）。
  const qiRegenPct = alive(state.party).reduce((sum, u) => sum + u.mods.qiRegenPct + u.mods.mpRegenPct, 0);
  if (qiRegenPct > 0) {
    const gain = Math.ceil(state.maxQi * Math.min(1, qiRegenPct));
    state.qi = Math.min(state.maxQi, state.qi + gain);
    const passiveTriggers: PassiveTriggerRef[] = [];
    for (const unit of alive(state.party)) {
      const sources = [
        ...(state.passiveSources?.[unit.id]?.qiRegenPct ?? []),
        ...(state.passiveSources?.[unit.id]?.mpRegenPct ?? []),
      ];
      for (const source of sources) {
        passiveTriggers.push({
          entryId: source.entryId,
          on: 'passive',
          holderId: unit.id,
          reason: 'qi-regen',
          amount: gain,
        });
      }
    }
    push(state, {
      type: 'qi',
      amount: gain,
      text: `锡杖安禅 · 气 +${gain}`,
      ...(passiveTriggers.length > 0 ? { passiveTriggers } : {}),
    });
  }
  state.defendingIds.clear();
  state.phase = 'party';
  state.actedPartyIds.clear();
  state.activePartyIndex = state.party.findIndex((u) => u.hp > 0);
  if (state.activePartyIndex < 0) state.activePartyIndex = 0;
  push(state, { type: 'info', text: `第 ${state.round} 回合 · 我方行动` });
}

export function checkEnd(state: CombatState): boolean {
  if (state.result) return true;
  // 免死（锦襕袈裟等）：hp 归零且免死未消耗时立即起身。
  applyDeathSaves(state);
  const enemiesAlive = alive(state.enemies).length > 0;
  const tang = state.party.find((u) => u.isCore);
  const tangDown = tang !== undefined && tang.hp <= 0;
  if (!enemiesAlive) {
    state.result = 'victory';
    state.phase = 'ended';
    push(state, { type: 'victory', text: '敌方全灭 · 此难已渡' });
    return true;
  }
  if (tangDown) {
    state.result = 'defeat';
    state.phase = 'ended';
    push(state, { type: 'defeat', text: '师父被擒 · 本场失败（不写档）' });
    return true;
  }
  if (alive(state.party).length === 0) {
    state.result = 'defeat';
    state.phase = 'ended';
    push(state, { type: 'defeat', text: '全队倒地 · 本场失败（不写档）' });
    return true;
  }
  return false;
}

function applyDeathSaves(state: CombatState): void {
  for (const unit of state.party) {
    if (unit.hp > 0) continue;
    const entry = state.deathSaveEntries.find(
      (e) => e.holderId === unit.id && !state.deathSavesUsed.includes(e.entryId),
    );
    if (!entry) continue;
    state.deathSavesUsed.push(entry.entryId);
    reviveUnit(state, unit, entry.healPct);
    const last = state.events[state.events.length - 1];
    if (last && last.type === 'heal') {
      last.deathSave = true;
      last.cause = 'death-save';
      last.passiveTriggers = [
        ...(last.passiveTriggers ?? []),
        {
          entryId: entry.entryId,
          on: 'deathSave',
          holderId: unit.id,
          reason: 'death-save',
          ...(last.amount !== undefined ? { amount: last.amount } : {}),
        },
      ];
    }
  }
}

/** 战斗评价 1–5★（只影响奖励，不作通关门槛）。 */
export function computeEvaluation(state: CombatState): { stars: number; breakdown: { hp: number; accuracy: number; combo: number; round: number } } {
  const weights = COMBAT_RULES.eval;
  const hpRatio = state.party.reduce((sum, u) => sum + Math.max(0, u.hp), 0) /
    Math.max(1, state.party.reduce((sum, u) => sum + u.maxHp, 0));
  const accuracy = state.judgments.total > 0 ? state.judgments.correct / state.judgments.total : 0;
  const comboScore = Math.min(1, state.maxCombo / 5);
  const roundScore = Math.max(0, 1 - state.round / weights.maxBonusRounds);
  const total = hpRatio * weights.hpWeight + accuracy * weights.accuracyWeight + comboScore * weights.comboWeight + roundScore * weights.roundWeight;
  const stars = Math.min(5, Math.max(1, Math.round(total * 5)));
  return { stars, breakdown: { hp: hpRatio, accuracy, combo: comboScore, round: roundScore } };
}

/**
 * 敌方属性按难度倍率缩放（配置化）：
 * 缩放 hp/atk/mag/def/mdef，SPD 不随难度变化（§9.3）；敌方 mp 保持 0。
 */
export function scaleEnemyForDifficulty(stats: UnitStats, difficulty: Difficulty): UnitStats {
  const mult = COMBAT_RULES.difficultyMultipliers[difficulty];
  const scale = (value: number): number => Math.max(1, Math.ceil(value * mult));
  const hp = scale(stats.maxHp);
  return {
    ...cloneUnit(stats),
    maxHp: hp,
    hp,
    atk: scale(stats.atk),
    mag: scale(stats.mag),
    def: scale(stats.def),
    mdef: scale(stats.mdef),
  };
}
