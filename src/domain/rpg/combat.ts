import { COMBAT_RULES } from '../../config/gameConfig';
import type { CombatFormDef, CombatRole, EnemyLevelDef, EnemyPhaseDef, TreasureStats } from '../../config/gameConfig';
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
  /** Boss 单位标记（kind==='boss' 的关卡注入） */
  isBoss?: boolean;
  /** 控制抗性（Boss）：stun/sealed/capture/blind 截断为 1 回合且同种一场最多生效 2 次 */
  controlResist?: boolean;
  /** 特性标签（如 undead：度亡真言特攻对象） */
  traits?: string[];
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
  /** 物理（无元素）伤害减免比例 0–1（铜头铁臂） */
  physicalReduce: number;
  /** 水域战斗攻击加成比例（天蓬水战/流沙水将） */
  waterBattleAtkPct: number;
  /** 水域战斗受击减免比例（天蓬水战/流沙水将） */
  waterBattleTakenPct: number;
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
    physicalReduce: 0,
    waterBattleAtkPct: 0,
    waterBattleTakenPct: 0,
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
  | 'guard'
  | 'blind'
  | 'poison'
  | 'capture';

export interface StatusEffect {
  kind: StatusKind;
  turnsLeft: number;
  magnitude: number;
  /** 捕获类状态的捕获者单位 id（捕获者被击败时释放） */
  sourceId?: string;
}

export type ActionKind = 'attack' | 'skill' | 'artifact' | 'divine' | 'item' | 'defend' | 'flee';

export interface ActionIntent {
  kind: ActionKind;
  actorId: string;
  targetId: string | null;
  entryId?: string;
  /** 变化类技能：选择的形态 id（须 ∈ formChoices）；null 表示不入形 */
  formId?: string | null;
  /** 收法：不答题不耗气，解除当前形态并让位 */
  dismissForm?: boolean;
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
  cause?: 'basic' | 'skill' | 'artifact' | 'divine' | 'item' | 'counter' | 'burn' | 'poison' | 'enemy-skill' | 'enemy-basic' | 'death-save';
  shielded?: boolean;
  revive?: boolean;
  deathSave?: boolean;
  infoKind?: 'dodge' | 'guard-intercept' | 'immune' | 'skill-cast' | 'reveal' | 'other' | 'form-enter' | 'form-exit' | 'clone' | 'phase' | 'resist' | 'capture';
  /** 形态解除原因（仅表现层元数据）：仅 dismiss/expire 播 form-revert；替换/阵亡/被擒/其他不播。 */
  formExitReason?: 'replace' | 'ko' | 'capture' | 'dismiss' | 'expire' | 'other';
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
  /** 我方技能冷却（unitId → skillId → 剩余自己行动数；归零即移除） */
  skillCooldowns: Record<string, Record<string, number>>;
  /** 我方技能本场已用次数（unitId → skillId → 次数） */
  skillUses: Record<string, Record<string, number>>;
  /** 敌方技能冷却（enemyId → skillKey → 剩余自己行动数；归零即移除） */
  enemySkillCooldowns: Record<string, Record<string, number>>;
  /** 敌方技能本场已用次数（enemyId → skillKey → 次数；skillKey = id ?? name） */
  enemySkillUses: Record<string, Record<string, number>>;
  /** 变化形态（unitId → 形态与剩余自己行动数；显示值 = remaining − 1） */
  forms: Record<string, { formId: string; remaining: number }>;
  /** 形态定义表（场景注入，缺省 {}） */
  formDefs: Record<string, CombatFormDef>;
  /** 毫毛分身（unitId → 数量/剩余自己行动数/追加倍率） */
  clones: Record<string, { count: number; remaining: number; power: number }>;
  /** 战斗环境（水域时天蓬水战/流沙水将生效；场景注入） */
  environment: 'water' | null;
  /** Boss 阶段配置（enemyId → 阈值阶段列表，场景注入） */
  bossPhaseSpecs: Record<string, BossPhaseSpec[]>;
  /** Boss 已触发阶段数（enemyId → 数；缺省 0） */
  bossPhaseIndex: Record<string, number>;
  /** 已被识破的伪装阶段下标（enemyId → 阶段下标列表；识破后该阶段攻防加成失效） */
  bossPhaseRevealed?: Record<string, number[]>;
  /** 控制抗性已生效计数（unitId → 控制类型 → 次数；同种一场最多 2 次） */
  controlResistUsed: Record<string, Partial<Record<StatusKind, number>>>;
}

/** Boss 阶段（阈值跨越进入，每场每阈值一次）；与配置层 EnemyPhaseDef 同构。 */
export type BossPhaseSpec = EnemyPhaseDef;

export interface EnemySkillSpec {
  /** 技能 slug（缺省以 name 作为冷却/次数键） */
  id?: string;
  name: string;
  power: number;
  element?: 'fire' | 'water' | 'wind';
  /** 可选：缺省按 element 判定（有 element=magic，否则 physical） */
  damageType?: DamageType;
  status?: StatusKind;
  magnitude?: number;
  turns?: number;
  /** 作用范围；缺省 single */
  scope?: 'single' | 'all';
  /** AI 抽取权重；缺省 1 */
  weight?: number;
  /** 冷却回合数（按敌方自己的行动回合计） */
  cooldownTurns?: number;
  /** 每场次数 */
  usesPerBattle?: number;
  /** 气血低于该比例（0–1）才可用 */
  hpBelowPct?: number;
  /** 气血高于该比例（0–1）才可用 */
  hpAbovePct?: number;
  /** 至少进入第几阶段才可用 */
  phaseMin?: number;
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
  /** 战斗环境（水域；场景按本关敌将元素判定注入） */
  environment?: 'water' | null;
  /** 觔斗云 firstStrike：首回合初始行动角色（存活时生效） */
  firstStrikeHolderId?: string;
}): CombatState {
  const rng = options.rng ?? Math.random;
  const enemies = options.enemies.map(cloneUnit);
  const party = options.party.map(cloneUnit);
  const firstStrikeIndex = options.firstStrikeHolderId
    ? party.findIndex((u) => u.id === options.firstStrikeHolderId && u.hp > 0)
    : -1;
  return {
    nan: options.nan,
    difficulty: options.difficulty,
    round: 1,
    phase: 'party',
    result: null,
    party,
    enemies,
    qi: 0,
    maxQi: COMBAT_RULES.maxQi,
    combo: 0,
    maxCombo: 0,
    activePartyIndex: firstStrikeIndex >= 0 ? firstStrikeIndex : 0,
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
    skillCooldowns: {},
    skillUses: {},
    enemySkillCooldowns: {},
    enemySkillUses: {},
    forms: {},
    formDefs: {},
    clones: {},
    environment: options.environment ?? null,
    bossPhaseSpecs: {},
    bossPhaseIndex: {},
    bossPhaseRevealed: {},
    controlResistUsed: {},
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
    // 同名状态不因后放的弱效果而降级：取更强数值与更长持续时间。
    existing.magnitude = Math.max(existing.magnitude, status.magnitude);
    if (status.sourceId && (status.turnsLeft >= existing.turnsLeft || !existing.sourceId)) {
      existing.sourceId = status.sourceId;
    }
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
 * #4 扩展（乘区独立）：变化形态 atkPct、水域战斗攻击加成、致盲衰减。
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
  if (actor.mods.dmgVsDemonPct > 0 && target.isEnemy && (target.kind === 'demon' || target.kind === 'boss')) {
    bonus += actor.mods.dmgVsDemonPct;
  }
  // 变化形态攻击修正（乘区独立）
  const form = state.forms[actor.id];
  const formDef = form ? state.formDefs[form.formId] : undefined;
  const formAtkMult = formDef?.statMods.atkPct ? 1 + formDef.statMods.atkPct : 1;
  // 致盲：攻击方伤害衰减
  const blind = actor.statuses.find((s) => s.kind === 'blind');
  const blindMult = blind ? 1 - Math.min(1, blind.magnitude) : 1;
  // 水域战斗攻击加成（天蓬水战/流沙水将）
  let waterMult = 1;
  if (state.environment === 'water' && actor.mods.waterBattleAtkPct > 0) {
    waterMult = 1 + actor.mods.waterBattleAtkPct;
    if (outPassiveTriggers) {
      for (const source of state.passiveSources?.[actor.id]?.waterBattle ?? []) {
        outPassiveTriggers.push({
          entryId: source.entryId,
          on: 'passive',
          holderId: actor.id,
          reason: 'water-battle',
          amount: actor.mods.waterBattleAtkPct,
        });
      }
    }
  }
  const ignoreDefPct = (actor.mods.ignoreDefPct ?? 0) + (options.ignoreDefPct ?? 0);
  const resistance = mitigation(
    damageType === 'magic' ? target.mdef : target.def,
    target.level,
    ignoreDefPct,
  );
  const raw = attribute * Math.max(0.1, power) * Math.max(1, comboMult) * (1 + bonus) * formAtkMult * blindMult * waterMult * (1 - resistance);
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
 * #4 扩展：致盲衰减与 Boss 阶段攻击加成作为独立乘区。
 */
export function enemyHitDamage(
  state: CombatState,
  enemy: UnitStats,
  target: UnitStats,
  power = 1,
  damageType: DamageType = 'physical',
): number {
  const attribute = damageType === 'magic' ? effectiveMag(enemy) : effectiveAtk(enemy);
  let mult = Math.max(0.1, power);
  const blind = enemy.statuses.find((s) => s.kind === 'blind');
  if (blind) mult *= 1 - Math.min(1, blind.magnitude);
  const phaseAtkPct = bossPhaseAtkPct(state, enemy.id);
  if (phaseAtkPct > 0) mult *= 1 + phaseAtkPct;
  const resistance = mitigation(damageType === 'magic' ? target.mdef : target.def, target.level, 0);
  const raw = attribute * mult * (1 - resistance);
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

/** Boss 已进入阶段的累计攻击加成。 */
function bossPhaseAtkPct(state: CombatState, enemyId: string): number {
  const specs = state.bossPhaseSpecs[enemyId];
  if (!specs) return 0;
  const index = state.bossPhaseIndex[enemyId] ?? 0;
  const revealed = new Set(state.bossPhaseRevealed?.[enemyId] ?? []);
  return specs.slice(0, index).reduce((sum, spec, i) => sum + (revealed.has(i) ? 0 : (spec.atkPct ?? 0)), 0);
}

/** Boss 已进入阶段的累计受击减免。 */
function bossPhaseTakenPct(state: CombatState, enemyId: string): number {
  const specs = state.bossPhaseSpecs[enemyId];
  if (!specs) return 0;
  const index = state.bossPhaseIndex[enemyId] ?? 0;
  const revealed = new Set(state.bossPhaseRevealed?.[enemyId] ?? []);
  return specs.slice(0, index).reduce((sum, spec, i) => sum + (revealed.has(i) ? 0 : (spec.dmgTakenPct ?? 0)), 0);
}

/**
 * 持续伤害跳数：magnitude < 1 视为「目标最大气血比例」（敌方技能 0.10–0.15 口径），
 * >= 1 视为绝对值（宝物「每回合 12 点」口径）。至少 1 点。
 */
function dotTickAmount(unit: UnitStats, magnitude: number): number {
  const value = Math.max(0, magnitude);
  const raw = value > 0 && value < 1 ? unit.maxHp * value : value;
  return Math.max(1, Math.ceil(raw));
}

function tickStatuses(units: UnitStats[], state: CombatState): void {
  for (const unit of units) {
    unit.statuses = unit.statuses.filter((status) => {
      if (status.kind === 'burn' && unit.hp > 0) {
        const amount = dotTickAmount(unit, status.magnitude);
        unit.hp = Math.max(0, unit.hp - amount);
        push(state, { type: 'damage', targetId: unit.id, amount, cause: 'burn', text: `${unit.name} 被灼烧` });
        if (unit.hp === 0) {
          push(state, { type: 'ko', targetId: unit.id, text: `${unit.name} 倒下` });
          handleKo(state, unit);
        }
      }
      if (status.kind === 'poison' && unit.hp > 0) {
        const amount = dotTickAmount(unit, status.magnitude);
        unit.hp = Math.max(0, unit.hp - amount);
        push(state, { type: 'damage', targetId: unit.id, amount, cause: 'poison', text: `${unit.name} 中毒` });
        if (unit.hp === 0) {
          push(state, { type: 'ko', targetId: unit.id, text: `${unit.name} 倒下` });
          handleKo(state, unit);
        }
      }
      // 定身/封禁/擒获在轮到该单位行动时消耗（敌方在 beginEnemyStep、我方在 resolvePartyAction）。
      if (status.kind === 'stun' || status.kind === 'sealed' || status.kind === 'capture') return true;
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
   * 元素/物理/水战减免的归因由本函数从 state.passiveSources 读取。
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
  } else if (target.mods.physicalReduce > 0) {
    // 铜头铁臂：物理（无元素）伤害减免
    raw *= 1 - Math.min(1, target.mods.physicalReduce);
    for (const sourceRef of state.passiveSources?.[target.id]?.physicalReduce ?? []) {
      elementPassiveTriggers.push({
        entryId: sourceRef.entryId,
        on: 'passive',
        holderId: target.id,
        reason: 'physical-reduce',
        amount: sourceRef.value,
      });
    }
  }
  const shield = target.statuses.find((s) => s.kind === 'shield');
  if (shield) raw *= 1 - Math.min(1, shield.magnitude);
  const defenseUp = target.statuses.find((s) => s.kind === 'defenseUp');
  if (defenseUp) raw *= 1 - Math.min(0.75, defenseUp.magnitude * 0.5);
  // 变化形态受击减免（与 defenseUp 同口径上限 0.75）
  const targetForm = state.forms[target.id];
  const targetFormDef = targetForm ? state.formDefs[targetForm.formId] : undefined;
  if (targetFormDef?.statMods.dmgTakenPct) raw *= 1 - Math.min(0.75, targetFormDef.statMods.dmgTakenPct);
  if (target.mods.dmgTakenPct > 0) raw *= 1 - Math.min(1, target.mods.dmgTakenPct);
  // 水域战斗受击减免（天蓬水战/流沙水将）
  if (state.environment === 'water' && target.mods.waterBattleTakenPct > 0) {
    raw *= 1 - Math.min(1, target.mods.waterBattleTakenPct);
    for (const sourceRef of state.passiveSources?.[target.id]?.waterBattle ?? []) {
      elementPassiveTriggers.push({
        entryId: sourceRef.entryId,
        on: 'passive',
        holderId: target.id,
        reason: 'water-battle',
        amount: target.mods.waterBattleTakenPct,
      });
    }
  }
  // Boss 阶段受击减免
  const phaseTakenPct = bossPhaseTakenPct(state, target.id);
  if (phaseTakenPct > 0) raw *= 1 - Math.min(1, phaseTakenPct);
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
  checkBossPhase(state, target);
  if (target.hp === 0) {
    push(state, { type: 'ko', targetId: target.id, text: `${target.name} 被击败` });
    handleKo(state, target);
  }
}

/**
 * Boss 阶段检查：气血比例跨过阈值即进入（每场每阈值一次），
 * 每次受击最多进入下一个阶段，避免一次高爆发跳过全部阶段演出。
 * 若本次伤害将致命且跨阈值，先留 1 点气血再触发该阶段。
 */
function checkBossPhase(state: CombatState, unit: UnitStats): void {
  const specs = state.bossPhaseSpecs[unit.id];
  if (!specs || specs.length === 0 || unit.maxHp <= 0) return;
  const index = state.bossPhaseIndex[unit.id] ?? 0;
  const spec = specs[index];
  if (!spec || unit.hp / unit.maxHp > spec.thresholdPct) return;
  // 致命伤害跨阶段：留 1 点气血并进入下一阶段（解尸法/阶段保命）。
  if (unit.hp <= 0) unit.hp = 1;
  state.bossPhaseIndex[unit.id] = index + 1;
  push(state, {
    type: 'info',
    targetId: unit.id,
    infoKind: 'phase',
    skillName: spec.name,
    text: spec.text,
  });
  // 火眼金睛/照妖镜：识破伪装阶段（假身、变化斗法、解尸等），该阶段的攻防加成失效。
  if (spec.disguise) {
    let revealed = false;
    let via = '';
    if (state.revealActive) {
      revealed = true;
      via = '照妖镜';
    } else if (state.seeThrough.usesLeft > 0) {
      state.seeThrough.usesLeft -= 1;
      revealed = true;
      via = '火眼金睛';
    }
    if (revealed) {
      state.bossPhaseRevealed ??= {};
      const list = (state.bossPhaseRevealed[unit.id] ??= []);
      if (!list.includes(index)) list.push(index);
      push(state, {
        type: 'info',
        targetId: unit.id,
        infoKind: 'reveal',
        text: `${unit.name} 的伪装被${via}识破`,
      });
    }
  }
}

/** 单位倒下善后：释放其捕获的单位；解除其形态与毫毛分身。 */
function handleKo(state: CombatState, unit: UnitStats): void {
  for (const other of [...state.party, ...state.enemies]) {
    const capture = other.statuses.find((s) => s.kind === 'capture' && s.sourceId === unit.id);
    if (capture) {
      removeStatus(other, 'capture');
      push(state, { type: 'info', targetId: other.id, infoKind: 'capture', text: `${other.name} 挣脱擒获` });
    }
  }
  exitForm(state, unit, 'ko');
  clearClones(state, unit);
}

/** 清除单位的毫毛分身并推 clone info。 */
function clearClones(state: CombatState, unit: UnitStats): void {
  if (!state.clones[unit.id]) return;
  delete state.clones[unit.id];
  push(state, { type: 'info', actorId: unit.id, infoKind: 'clone', text: `${unit.name} 的毫毛分身消散` });
}

/** 进入变化形态：替换旧形态（先推 form-exit），持续 durationOwnTurns+1 个自己的行动。 */
export function enterForm(state: CombatState, unit: UnitStats, formId: string): boolean {
  const def = state.formDefs[formId];
  if (!def) return false;
  exitForm(state, unit, 'replace');
  state.forms[unit.id] = { formId, remaining: Math.max(1, def.durationOwnTurns) + 1 };
  push(state, {
    type: 'info',
    actorId: unit.id,
    infoKind: 'form-enter',
    entryId: def.presentation.entryId,
    text: `${unit.name} 化作「${def.name}」`,
  });
  // 形态「首次被单体选中可规避」：与形态持续时间对齐，未触发时不因一次范围攻击而提前消失。
  if (def.statMods.dodgeFirstHit) addStatus(unit, { kind: 'dodge', turnsLeft: Math.max(1, def.durationOwnTurns), magnitude: 0 });
  return true;
}

/** 解除变化形态（无形态时静默）。 */
export function exitForm(
  state: CombatState,
  unit: UnitStats,
  reason: NonNullable<CombatEvent['formExitReason']> = 'other',
): void {
  const form = state.forms[unit.id];
  if (!form) return;
  delete state.forms[unit.id];
  const def = state.formDefs[form.formId];
  push(state, {
    type: 'info',
    actorId: unit.id,
    infoKind: 'form-exit',
    entryId: def?.presentation.entryId,
    formExitReason: reason,
    text: `${unit.name} 现出本相`,
  });
}

/** 控制类状态种类（Boss 控制抗性生效范围）。 */
const CONTROL_STATUS_KINDS: readonly StatusKind[] = ['stun', 'sealed', 'capture', 'blind'];

/**
 * 控制类状态施加：目标带 controlResist 时截断为 1 回合，且同种控制一场最多生效 2 次，
 * 超出推「抗性」info 且不施加。被擒时立即解除其形态与分身。
 */
export function applyControlStatus(state: CombatState, unit: UnitStats, status: StatusEffect): void {
  let applied = status;
  if (unit.controlResist && CONTROL_STATUS_KINDS.includes(status.kind)) {
    const used = (state.controlResistUsed[unit.id] ??= {});
    const count = used[status.kind] ?? 0;
    if (count >= 2) {
      push(state, { type: 'info', targetId: unit.id, infoKind: 'resist', text: `${unit.name} 以抗性抵住了控制` });
      return;
    }
    used[status.kind] = count + 1;
    applied = { ...status, turnsLeft: Math.min(1, status.turnsLeft) };
  }
  addStatus(unit, applied);
  if (applied.kind === 'capture') {
    exitForm(state, unit, 'capture');
    clearClones(state, unit);
  }
}

/** 毫毛分身追加攻击：每个分身对同一存活目标追加一击（本身绝不再触发追加）。 */
export function maybeCloneFollowUp(state: CombatState, actor: UnitStats, target: UnitStats | null | undefined): void {
  if (!target || target.hp <= 0 || !target.isEnemy) return;
  const clone = state.clones[actor.id];
  if (!clone || clone.count <= 0) return;
  for (let i = 0; i < clone.count && target.hp > 0; i += 1) {
    const raw = rhythmicDamage(state, actor, target, clone.power, 1);
    damageUnit(state, target, raw, actor);
    push(state, {
      type: 'hit',
      actorId: actor.id,
      targetId: target.id,
      amount: raw,
      cause: 'skill',
      skillName: '毫毛化身',
      text: '毫毛分身追加攻击',
    });
  }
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
  // 封禁（金刚琢收兵/假牛魔王等）：只封武器类攻击与「招式」技能；
  // 仍可防御/使用宝物/神通/道具/口诵等，并在本次行动结束后消耗封禁。
  if (intent.kind === 'attack' && actor.statuses.some((s) => s.kind === 'sealed')) {
    push(state, { type: 'info', actorId: actor.id, text: `${actor.name} 兵器被收，无法进行普通攻击` });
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
  // 被擒获：轮到行动时消耗 1 层并跳过。
  if (actor.statuses.some((s) => s.kind === 'capture')) {
    const status = actor.statuses.find((s) => s.kind === 'capture')!;
    status.turnsLeft -= 1;
    if (status.turnsLeft <= 0) removeStatus(actor, 'capture');
    push(state, { type: 'status', actorId: actor.id, text: `${actor.name} 被擒获，无法行动` });
    if (checkEnd(state)) return state;
    advanceToNextPartyActor(state, actor.id);
    return state;
  }
  // 收法：不答题不耗气，直接解除形态并让位。
  if (intent.dismissForm) {
    exitForm(state, actor, 'dismiss');
    if (checkEnd(state)) return state;
    advanceToNextPartyActor(state, actor.id);
    return state;
  }
  // 行动前校验：技能/神通/道具/宝物在形态限制、次数、冷却、目标、气不足等情况下
  // 不消耗行动、不记判定、不回气、不扣资源（UI 亦会提前禁用）。
  if (
    (intent.kind === 'skill' || intent.kind === 'artifact' || intent.kind === 'divine' || intent.kind === 'item') &&
    systemActionValidator
  ) {
    const check = systemActionValidator(state, intent);
    if (!check.ok) {
      push(state, { type: 'info', actorId: actor.id, text: check.reason ?? '行动无效' });
      return state;
    }
  }
  const target = intent.targetId ? unitById(state, intent.targetId) : null;
  // 形态中普攻改用形态 basicAttack（entryId = form-<formId>）
  const actorForm = state.forms[actor.id];
  const actorFormDef = actorForm ? state.formDefs[actorForm.formId] : undefined;
  if (intent.kind === 'defend' && actorFormDef?.limitations.allowDefend === false) {
    push(state, { type: 'info', actorId: actor.id, text: `${actor.name} 在「${actorFormDef.name}」形态中无法防御` });
    return state;
  }
  push(state, {
    type: 'action-start',
    actorId: actor.id,
    targetId: target?.id,
    actionKind: intent.kind,
    entryId: intent.entryId ?? (intent.kind === 'attack' && actorFormDef ? `form-${actorFormDef.id}` : undefined),
    text: `${actor.name} 使用「${actionLabel(intent.kind)}」`,
  });

  if (intent.kind === 'flee') {
    state.phase = 'ended';
    state.result = 'defeat';
    push(state, { type: 'fled', text: '队伍撤退，本场作罢（不写档）' });
    clearBattleTempStates(state);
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
      // 答错遭敌方反击（属性公式：敌将 ATK_eff × counterPower × (1 − r物)）
      const counter = counterDamage(state, enemy, actor);
      damageUnit(state, actor, counter, enemy);
      push(state, { type: 'countered', actorId: enemy.id, targetId: actor.id, amount: counter, text: `${enemy.name} 反击` });
      if (checkEnd(state)) return state;
    } else {
      const mult = comboMultiplier(combo);
      const passiveTriggers: PassiveTriggerRef[] = [];
      // 形态中普攻改用形态 basicAttack；否则用角色基础动作（唐僧为 0.7×MAG 诵经）
      const basic = actor.basicAction ?? { kind: 'physical' as const, power: 1 };
      const basicPower = actorFormDef ? actorFormDef.basicAttack.power : basic.power;
      const basicDamageType: DamageType = actorFormDef
        ? actorFormDef.basicAttack.element
          ? 'magic'
          : 'physical'
        : basic.kind === 'spell'
          ? 'magic'
          : 'physical';
      const raw = computeDamage(state, actor, enemy, basicPower, mult, { damageType: basicDamageType }, passiveTriggers);
      damageUnit(state, enemy, raw, actor, actorFormDef?.basicAttack.element, passiveTriggers);
      if (mult >= 2) push(state, { type: 'critical', actorId: actor.id, targetId: enemy.id, text: '暴击！' });
      else push(state, { type: 'hit', actorId: actor.id, targetId: enemy.id, amount: raw });
      // 毫毛分身追加攻击（答对且造成伤害；目标仍存活时）
      maybeCloneFollowUp(state, actor, enemy);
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

export interface SystemActionCheck {
  ok: boolean;
  reason?: string;
}

/** 四体系行动前置校验（只读、无副作用）：不合法时不消耗行动/判定/资源。 */
export type SystemActionValidator = (state: CombatState, intent: ActionIntent) => SystemActionCheck;

let systemActionValidator: SystemActionValidator | null = null;

export function registerSystemActionValidator(validator: SystemActionValidator): void {
  systemActionValidator = validator;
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

/** 冷却表统一 tick：−1（下限 0），归零即移除。 */
function tickCooldownMap(map: Record<string, number> | undefined): void {
  if (!map) return;
  for (const key of Object.keys(map)) {
    const next = (map[key] ?? 0) - 1;
    if (next <= 0) delete map[key];
    else map[key] = next;
  }
}

/** 我方角色自己的行动结束：该角色技能冷却/形态/分身按自己回合计 −1。 */
function tickPartyActionTimers(state: CombatState, unitId: string): void {
  tickCooldownMap(state.skillCooldowns[unitId]);
  const form = state.forms[unitId];
  if (form) {
    form.remaining -= 1;
    if (form.remaining <= 0) {
      const unit = unitById(state, unitId);
      if (unit) exitForm(state, unit, 'expire');
      else delete state.forms[unitId];
    }
  }
  const clone = state.clones[unitId];
  if (clone) {
    clone.remaining -= 1;
    if (clone.remaining <= 0) {
      const unit = unitById(state, unitId);
      delete state.clones[unitId];
      push(state, {
        type: 'info',
        actorId: unitId,
        infoKind: 'clone',
        text: `${unit?.name ?? unitId} 的毫毛分身消散`,
      });
    }
  }
}

/** 我方阶段：轮到下一个存活角色；全部行动完进入敌方阶段。 */
function advanceToNextPartyActor(state: CombatState, actedId: string): void {
  const acted = unitById(state, actedId);
  // 封禁状态随该角色本次有效行动结束而解除（被拒绝的武器行动不会走到这里）。
  if (acted?.statuses.some((s) => s.kind === 'sealed')) removeStatus(acted, 'sealed');
  state.actedPartyIds.add(actedId);
  tickPartyActionTimers(state, actedId);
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

/**
 * 敌方技能施加给我方的状态：attackUp/attackDown/blind 在受影响单位的下一次行动时生效，
 * 而状态在敌方回合末统一 tick −1；因此施加时 +1，保证「1 回合」至少覆盖玩家下一次行动。
 * 灼烧/中毒按跳数计，不额外延长。
 */
function enemyAppliedTurns(kind: StatusKind, turns: number): number {
  return kind === 'attackUp' || kind === 'attackDown' || kind === 'blind' ? turns + 1 : turns;
}

/** 敌方技能键：冷却/次数按 id ?? name 记录。 */
function enemySkillKey(skill: EnemySkillSpec): string {
  return skill.id ?? skill.name;
}

/**
 * 敌方技能抽取：冷却就绪 + 次数未尽 + 气血区间匹配 + 阶段匹配后按 weight 加权；
 * 恰好一次 rng 调用；无合法技能返回 undefined（普攻且不消耗技能 rng）。
 */
function pickEnemySkill(state: CombatState, enemy: UnitStats, skills: EnemySkillSpec[]): EnemySkillSpec | undefined {
  if (skills.length === 0) return undefined;
  const hpRatio = enemy.maxHp > 0 ? enemy.hp / enemy.maxHp : 0;
  const phase = state.bossPhaseIndex[enemy.id] ?? 0;
  const eligible = skills.filter((skill) => {
    const key = enemySkillKey(skill);
    if ((state.enemySkillCooldowns[enemy.id]?.[key] ?? 0) > 0) return false;
    if (skill.usesPerBattle !== undefined && (state.enemySkillUses[enemy.id]?.[key] ?? 0) >= skill.usesPerBattle) return false;
    if (skill.hpBelowPct !== undefined && hpRatio > skill.hpBelowPct) return false;
    if (skill.hpAbovePct !== undefined && hpRatio < skill.hpAbovePct) return false;
    if (skill.phaseMin !== undefined && phase < skill.phaseMin) return false;
    return true;
  });
  if (eligible.length === 0) return undefined;
  const weights = eligible.map((skill) => Math.max(0, skill.weight ?? 1));
  let total = weights.reduce((sum, w) => sum + w, 0);
  if (total <= 0) {
    weights.fill(1);
    total = eligible.length;
  }
  let roll = state.rng() * total;
  for (let i = 0; i < eligible.length; i += 1) {
    roll -= weights[i]!;
    if (roll < 0) return eligible[i];
  }
  return eligible[eligible.length - 1];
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
    // 定身/强控：跳过本回合行动并消耗状态（Boss 依控制抗性截断）。
    const stun = enemy.statuses.findIndex((s) => s.kind === 'stun');
    if (stun >= 0) {
      const status = enemy.statuses[stun]!;
      status.turnsLeft -= 1;
      if (status.turnsLeft <= 0) enemy.statuses.splice(stun, 1);
      push(state, { type: 'status', targetId: enemy.id, text: `${enemy.name} 被定住，无法行动` });
      tickCooldownMap(state.enemySkillCooldowns[enemy.id]);
      continue;
    }
    // 被擒获：跳过本回合行动并消耗状态。
    const capture = enemy.statuses.findIndex((s) => s.kind === 'capture');
    if (capture >= 0) {
      const status = enemy.statuses[capture]!;
      status.turnsLeft -= 1;
      if (status.turnsLeft <= 0) enemy.statuses.splice(capture, 1);
      push(state, { type: 'status', targetId: enemy.id, text: `${enemy.name} 被擒住，无法行动` });
      tickCooldownMap(state.enemySkillCooldowns[enemy.id]);
      continue;
    }
    // 封禁（假牛魔王等）：下一次行动只能普攻，不能施展带名技能；消耗该状态。
    const sealed = enemy.statuses.some((s) => s.kind === 'sealed');
    if (sealed) {
      removeStatus(enemy, 'sealed');
      push(state, { type: 'status', targetId: enemy.id, text: `${enemy.name} 兵器被收，只能普通攻击` });
    }
    const targets = alive(state.party);
    const target = targets.length > 0 ? targets[Math.floor(state.rng() * targets.length)] ?? targets[0]! : null;
    if (!target) continue;
    push(state, { type: 'defense-offered', actorId: enemy.id, targetId: target.id, text: `${enemy.name} 攻击 ${target.name}！` });
    const skills = state.enemySkills[enemy.id] ?? [];
    const skill = sealed ? undefined : pickEnemySkill(state, enemy, skills);
    if (skill) {
      const key = enemySkillKey(skill);
      const uses = (state.enemySkillUses[enemy.id] ??= {});
      uses[key] = (uses[key] ?? 0) + 1;
      if (skill.cooldownTurns !== undefined) {
        (state.enemySkillCooldowns[enemy.id] ??= {})[key] = skill.cooldownTurns + 1;
      }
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
  // 敌方行动结算结束统一 tick 其技能冷却（含跳过/落空等提前返回）。
  const finish = (): CombatState => {
    tickCooldownMap(state.enemySkillCooldowns[pending.enemyId]);
    if (state.enemyQueue.length === 0) endEnemyTurn(state);
    return state;
  };
  const enemy = unitById(state, pending.enemyId);
  const target = unitById(state, pending.targetId);
  if (!enemy || !target || enemy.hp <= 0 || target.hp <= 0) {
    return finish();
  }
  // 范围技能：一次防守判定共用，伤害作用于全体存活我方；命中触发毫毛分身击散。
  if (pending.skill?.scope === 'all') {
    return applyEnemyAllScopeStep(state, pending, enemy, target, defenseJudgment, finish);
  }
  // 变化规避（七十二变等）：仅单体攻击可被「首次被单体选中」闪避；范围技能不触发也不消耗。
  if (target.statuses.some((s) => s.kind === 'dodge')) {
    removeStatus(target, 'dodge');
    push(state, { type: 'info', targetId: target.id, infoKind: 'dodge', text: `${target.name} 变化规避，攻击落空` });
    return finish();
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
      return finish();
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
    applyControlStatus(state, hitTarget, {
      kind: pending.skill.status,
      turnsLeft: enemyAppliedTurns(pending.skill.status, pending.skill.turns ?? 1),
      magnitude: pending.skill.magnitude ?? 0.3,
      ...(pending.skill.status === 'capture' ? { sourceId: enemy.id } : {}),
    });
  }
  state.defendingIds.delete(target.id);
  if (checkEnd(state)) return state;
  // 受击反击（倒打一耙）：每受击一次反击一次。
  const counterStatus = hitTarget.statuses.find((s) => s.kind === 'counter');
  if (counterStatus && hitTarget.hp > 0 && enemy.hp > 0) {
    const passiveTriggers: PassiveTriggerRef[] = [];
    const counter = rhythmicDamage(state, hitTarget, enemy, counterStatus.magnitude, 1, passiveTriggers);
    damageUnit(state, enemy, counter, hitTarget, undefined, passiveTriggers);
    push(state, { type: 'countered', actorId: hitTarget.id, targetId: enemy.id, amount: counter, text: `${hitTarget.name} 倒打一耙` });
    if (checkEnd(state)) return state;
  }
  return finish();
}

/**
 * 敌方范围技能（scope='all'）：一次防守判定共用，作用于全体存活我方；
 * 命中后持有毫毛分身的存活我方每人 −1 分身（每次敌方行动每人最多 −1）。
 * 范围攻击不做护法挡伤转移与受击反击。
 */
function applyEnemyAllScopeStep(
  state: CombatState,
  pending: PendingEnemyStep,
  enemy: UnitStats,
  target: UnitStats,
  defenseJudgment: { correct: boolean; skipped: boolean },
  finish: () => CombatState,
): CombatState {
  const skill = pending.skill!;
  let damageFactor = 1;
  if (!defenseJudgment.skipped) {
    const combo = recordJudgment(state, defenseJudgment.correct);
    if (defenseJudgment.correct && combo >= COMBAT_RULES.perfectBlockCombo) {
      push(state, { type: 'blocked', actorId: target.id, text: `${target.name} 完美格挡！` });
      state.defendingIds.delete(target.id);
      return finish();
    }
    if (defenseJudgment.correct) {
      damageFactor = 1 - COMBAT_RULES.defenseReduction;
      push(state, { type: 'partial-block', actorId: target.id, text: '全队格挡，减伤 60%' });
    }
  }
  const power = skill.power > 0 ? skill.power : 1;
  const damageType = resolveEnemySkillDamageType(skill);
  let anyDamage = false;
  for (const member of alive(state.party)) {
    let damage = enemyHitDamage(state, enemy, member, power, damageType);
    if (isDefending(state, member.id)) {
      damage = Math.max(1, Math.ceil(damage * (1 - COMBAT_RULES.defendDamageReduction)));
    }
    damage = Math.max(1, Math.ceil(damage * damageFactor));
    if (skill.power === 0) {
      // 纯控制技能：不造成直接伤害。
      push(state, { type: 'status', targetId: member.id, skillName: skill.name, element: skill.element, cause: 'enemy-skill', text: `「${skill.name}」命中 ${member.name}` });
    } else {
      damageUnit(state, member, damage, enemy, skill.element);
      anyDamage = true;
    }
    if (skill.status && skill.status !== 'capture' && member.hp > 0) {
      applyControlStatus(state, member, {
        kind: skill.status,
        turnsLeft: enemyAppliedTurns(skill.status, skill.turns ?? 1),
        magnitude: skill.magnitude ?? 0.3,
      });
    }
    state.defendingIds.delete(member.id);
  }
  // 群体捕获（人种袋/九口擒人等）：按平衡上限最多擒获 2 名存活我方，优先非核心角色；
  // 已处于捕获状态的角色不重复占用名额，避免整队被锁死。
  if (skill.status === 'capture') {
    const candidates = alive(state.party)
      .filter((member) => !member.statuses.some((s) => s.kind === 'capture'))
      .sort((a, b) => Number(a.isCore) - Number(b.isCore));
    for (const member of candidates.slice(0, 2)) {
      applyControlStatus(state, member, {
        kind: 'capture',
        turnsLeft: Math.max(1, skill.turns ?? 1),
        magnitude: skill.magnitude ?? 0.3,
        sourceId: enemy.id,
      });
    }
  }
  // 击散：被命中的存活我方持有分身者 −1
  if (anyDamage) {
    for (const member of alive(state.party)) {
      const clone = state.clones[member.id];
      if (!clone || clone.count <= 0) continue;
      clone.count -= 1;
      if (clone.count <= 0) delete state.clones[member.id];
      push(state, { type: 'info', actorId: member.id, infoKind: 'clone', text: `${member.name} 的一个毫毛分身被击散` });
    }
  }
  if (checkEnd(state)) return state;
  return finish();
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
    clearBattleTempStates(state);
    return true;
  }
  if (tangDown) {
    state.result = 'defeat';
    state.phase = 'ended';
    push(state, { type: 'defeat', text: '师父被擒 · 本场失败（不写档）' });
    clearBattleTempStates(state);
    return true;
  }
  if (alive(state.party).length === 0) {
    state.result = 'defeat';
    state.phase = 'ended';
    push(state, { type: 'defeat', text: '全队倒地 · 本场失败（不写档）' });
    clearBattleTempStates(state);
    return true;
  }
  return false;
}

/** 战斗结束自然清理战中状态（形态/分身/擒获；不入存档、不推事件）。 */
function clearBattleTempStates(state: CombatState): void {
  state.forms = {};
  state.clones = {};
  for (const unit of [...state.party, ...state.enemies]) removeStatus(unit, 'capture');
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
