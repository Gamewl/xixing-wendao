import type { ActionKind, CombatEvent } from './combat';
import type { ExtraCueKind, ExtraEffectCueInput } from './effectCues';
import {
  ELEMENT_KINDS,
  ENEMY_ARCHETYPES,
  FX_SHAPES,
  REACTION_KINDS,
  SCENE_THEMES,
} from './presentationTypes';
import type {
  ActionProfile,
  AnimConfig,
  AttackProfile,
  BossEntranceDef,
  BurstDef,
  ComboTier,
  ComboTierDef,
  CombatPresentationConfig,
  ElementKind,
  EnemyArchetypeDef,
  EnemyPresentationConfig,
  EntryPresentationDef,
  FxPreset,
  MotionPreset,
  PartyActorDef,
  ReactionDef,
  ReactionKind,
  SafeArea,
  TargetMode,
} from './presentationTypes';
export type {
  AnimConfig,
  CombatPresentationConfig,
  EnemyPresentationConfig,
  EntryPresentationDef,
  FxPreset,
  ReactionKind,
  SafeArea,
} from './presentationTypes';
export type { ExtraCueKind, ExtraEffectCueInput } from './effectCues';
import skillsRpgConfig from '../../../config/skills_rpg.json';
import treasuresConfig from '../../../config/treasures.json';
import divineArtsConfig from '../../../config/divine_arts.json';
import equipmentConfig from '../../../config/equipment.json';
import enemiesConfig from '../../../config/enemies.json';

/**
 * 打斗表现时间轴/状态机（issue #1 v2，纯逻辑、可单测）：
 * - 输入战斗事件 + 行动上下文 + 配置，输出按时间排序的演出 beat 序列；
 * - hitFrame（命中帧）统一触发招式特效/命中音/受击反应/飘字/血条同步；
 * - 快速战斗跳过全部演出（仅保留关键音效）；减弱动效仅保留闪白/飘字/关键音效；
 * - 低端机关闭镜头/残影并限制粒子数；未知配置一律降级不抛错。
 * 场景层（CombatScene）只负责按 beat 播放，不写死动作/音效/特效。
 */

export type FailFn = (message: string) => never;

export const PARTY_ACTOR_IDS = ['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing'] as const;

export const DEFAULT_SAFE_AREA: SafeArea = { x: 72, y: 132, width: 1136, height: 472 };

const FALLBACK_MOTION: MotionPreset = {
  windup: { duration: 140 },
  strike: { advance: 48, duration: 100 },
  recover: { duration: 180 },
};

const FALLBACK_FX: FxPreset = {
  shape: 'impact-star',
  color: '0xffd76b',
  count: 6,
  size: 42,
  duration: 260,
  blend: 'ADD',
};

const BEAT_PRIORITY: Record<BeatChannel, number> = {
  label: 0,
  motion: 1,
  sfx: 2,
  fx: 3,
  camera: 4,
  // 先刷新血条/气条（sync），再闪白/飘字，避免 updateRoster 清掉受击 tint。
  sync: 5,
  flash: 6,
  popup: 7,
};

export type BeatChannel = 'label' | 'motion' | 'sfx' | 'fx' | 'camera' | 'flash' | 'popup' | 'sync';

/** 演出 beat 的来源分类（V2.4.1 新增 'extra'：来自条目附加效果的标签/附加伤害演出）。 */
export type BeatSource = 'action' | 'reaction' | 'status' | 'end' | 'info' | 'passive' | 'extra';

/**
 * 附加效果 cue 的 beat 载荷（V2.4.1，可序列化；供场景/调试直接读取展示图标、说明与作用对象）。
 * 仅 `source === 'extra'` 的 label beat 携带。
 */
export interface PlannedExtraCue {
  label: string;
  detail: string;
  icon: string;
  tone: string;
  kind: ExtraCueKind;
  status?: string;
  targetIds: string[];
}

export type PopupTone =
  | 'damage'
  | 'heal'
  | 'crit'
  | 'block'
  | 'perfect'
  | 'dodge'
  | 'shield'
  | 'revive'
  | 'status'
  | 'miss'
  | 'info';

/** 形态立绘切换（仅表现层）：formId=null 表示恢复常身立绘。 */
export interface PlannedFormChange {
  unitId: string;
  formId: string | null;
}

export interface PlannedBeat {
  /** 相对动作开始的毫秒偏移 */
  at: number;
  channel: BeatChannel;
  actorId?: string;
  targetId?: string;
  motion?: string;
  phase?: 'windup' | 'strike' | 'recover';
  /** 特效 preset id（anims.fx 或 combat_presentation.fx） */
  fx?: string;
  sfx?: string;
  /** 镜头 preset id */
  camera?: string;
  /** 浮字内容/色调（popup） */
  text?: string;
  tone?: PopupTone;
  /** 该 beat 属于哪类受击/状态反应（便于测试与调试） */
  reaction?: ReactionKind;
  amount?: number;
  intensity?: number;
  duration?: number;
  /** 闪白/染色（flash） */
  color?: string;
  source?: BeatSource;
  /** V2.4.1：附加效果 cue 载荷（仅 source='extra' 的 label beat；可序列化） */
  extra?: PlannedExtraCue;
  /** 被动 trigger 演出的条目与触发模式（仅 source=passive 的 beat） */
  passiveEntryId?: string;
  passiveMode?: 'event' | 'static';
  /** 变化形态立绘切换（挂在 form-enter / form-exit 的 label beat 上，供场景同步换图） */
  formChange?: PlannedFormChange;
  /** 覆盖素材镜像策略（被动特效始终按我方基准朝右，不随敌方演出翻转） */
  mirrorAssetX?: boolean;
  /**
   * 同步帧（sync）的投影视图：按该时刻之前已发生的伤害/治疗事件推算，
   * 避免预结算规则的延迟事件（反击/灼烧/免死）在首个命中帧提前剧透终态。
   * 仅当 PerformanceInput.snapshot 提供时生成。
   */
  view?: PlannedSyncView;
}

export interface PlannedSyncView {
  /** 该时刻各单位应显示的气血（含 0 血倒地） */
  hp: Record<string, number>;
  /** 该时刻应显示的气（未提供快照时缺省） */
  qi?: number;
  /** 该时刻应显示的连对层数 */
  combo?: number;
  /** 该时刻应显示的回合数（回合推进延后到演出结束同步） */
  round?: number;
}

export interface PlanReactionSummary {
  at: number;
  targetId: string;
  kind: ReactionKind;
  amount?: number;
}

/** 被动 trigger 的一次实际播出记录（事件归因或装备/被动身份展示）。 */
export interface PlanPassiveCue {
  entryId: string;
  holderId: string;
  mode: 'event' | 'static';
  label: string;
  at: number;
  reason?: string;
  element?: string;
}

/** 场景决定的被动身份展示输入（仅经 loadout/条件筛选后的候选，是否播出仍由 animator 去重判定）。 */
export interface PassiveCueInput {
  entryId: string;
  holderId: string;
  /** 覆盖展示文案（静态身份展示用「被动 · 名称」避免宣称未生效数值） */
  label?: string;
}

export interface PerformancePlan {
  id: string;
  kind: 'party-action' | 'enemy-action' | 'enemy-skill' | 'phase-events' | 'boss-entrance' | 'end';
  action: string;
  actorId: string | null;
  targetIds: string[];
  entryId: string | null;
  entryName: string | null;
  element: ElementKind;
  combo: number;
  tier: ComboTier | null;
  tierLabel: string | null;
  hitFrame: number;
  duration: number;
  mode: 'full' | 'reduced' | 'fast';
  reduced: boolean;
  lowEnd: boolean;
  fast: boolean;
  fallback: boolean;
  beats: PlannedBeat[];
  /** 按执行顺序去重后的音效序列 */
  sfx: string[];
  /** 命中帧同刻触发的音效（用于测试“命中帧音效分发”） */
  hitSfx: string[];
  actorMotion: string | null;
  burstFx: string | null;
  signatureSfx: string | null;
  reactions: PlanReactionSummary[];
  /** 本次演出实际播出的被动 trigger 条目（场景据此做每场一次去重/调试） */
  passiveCues: PlanPassiveCue[];
  bossName: string | null;
}

export interface AnimatorOptions {
  fastCombat?: boolean;
  reducedMotion?: boolean;
  lowEnd?: boolean;
}

export interface AnimatorState {
  fastCombat: boolean;
  reducedMotion: boolean;
  lowEnd: boolean;
  /** 同一时刻只允许一个主动作（状态机互斥） */
  busy: boolean;
  activeActorId: string | null;
  activePlanId: string | null;
  completed: number;
}

export function createCombatAnimator(options: AnimatorOptions = {}): AnimatorState {
  return {
    fastCombat: options.fastCombat ?? false,
    reducedMotion: options.reducedMotion ?? false,
    lowEnd: options.lowEnd ?? false,
    busy: false,
    activeActorId: null,
    activePlanId: null,
    completed: 0,
  };
}

export function updateCombatAnimator(animator: AnimatorState, options: AnimatorOptions): void {
  if (options.fastCombat !== undefined) animator.fastCombat = options.fastCombat;
  if (options.reducedMotion !== undefined) animator.reducedMotion = options.reducedMotion;
  if (options.lowEnd !== undefined) animator.lowEnd = options.lowEnd;
}

export function beginPerformance(animator: AnimatorState, plan: PerformancePlan): boolean {
  if (animator.busy) return false;
  animator.busy = true;
  animator.activeActorId = plan.actorId;
  animator.activePlanId = plan.id;
  return true;
}

export function completePerformance(animator: AnimatorState, planId?: string): void {
  if (planId !== undefined && animator.activePlanId !== planId) return;
  animator.busy = false;
  animator.activeActorId = null;
  animator.activePlanId = null;
  animator.completed += 1;
}

export interface PerformanceProfile {
  mode: 'full' | 'reduced' | 'fast';
  fast: boolean;
  reduced: boolean;
  lowEnd: boolean;
  durationScale: number;
  minHitFrame: number;
  maxParticles: number;
  camera: boolean;
  afterimages: boolean;
  ambient: boolean;
  ambientFactor: number;
  keepSfx: string[];
}

export function resolvePerformanceProfile(animator: AnimatorState, config: AnimConfig): PerformanceProfile {
  const degrade = config.degrade;
  const keepSfx = [...(config.fastCombat?.keepSfx ?? [])];
  // 注意：fastCombat.skipAllSteps 描述的是“开启快速战斗时跳过全部步骤”，
  // 不能在没有开启快速战斗时反向把常规模式判成 fast。
  if (animator.fastCombat) {
    return {
      mode: 'fast',
      fast: true,
      reduced: false,
      lowEnd: animator.lowEnd,
      durationScale: 0,
      minHitFrame: 0,
      maxParticles: 0,
      camera: false,
      afterimages: false,
      ambient: false,
      ambientFactor: 0,
      keepSfx,
    };
  }
  if (animator.reducedMotion) {
    const reduced = degrade?.reducedMotion;
    return {
      mode: 'reduced',
      fast: false,
      reduced: true,
      lowEnd: animator.lowEnd,
      durationScale: reduced?.durationScale ?? 0.35,
      minHitFrame: reduced?.minHitFrame ?? 60,
      maxParticles: 0,
      camera: reduced?.camera ?? false,
      afterimages: false,
      ambient: reduced?.ambient ?? false,
      ambientFactor: 0,
      keepSfx,
    };
  }
  if (animator.lowEnd) {
    const low = degrade?.lowEnd;
    const rawScale = low?.durationScale ?? 0.9;
    const durationScale = Math.min(1, Math.max(0.5, rawScale));
    return {
      mode: 'full',
      fast: false,
      reduced: false,
      lowEnd: true,
      durationScale,
      minHitFrame: 0,
      maxParticles: low?.maxParticles ?? 4,
      camera: low?.camera ?? false,
      afterimages: low?.afterimages ?? false,
      ambient: true,
      ambientFactor: low?.ambientFactor ?? 0.4,
      keepSfx,
    };
  }
  return {
    mode: 'full',
    fast: false,
    reduced: false,
    lowEnd: false,
    durationScale: 1,
    minHitFrame: 0,
    maxParticles: Number.POSITIVE_INFINITY,
    camera: true,
    afterimages: true,
    ambient: true,
    ambientFactor: 1,
    keepSfx,
  };
}

/**
 * 残影数量解析（纯逻辑，供场景与单测共用）：
 * - 仅常规/非减弱/非快速且 profile.afterimages 允许时生效（低端机默认关闭，配置可改）；
 * - 读取 motion.afterimages（1–3），缺失为 0；越界钳制到 0–3，避免异常配置拖垮表现层。
 */
export function resolveAfterimageCount(preset: MotionPreset | undefined, profile: PerformanceProfile): number {
  if (!preset || !profile.afterimages || profile.reduced || profile.fast) return 0;
  const configured = preset.afterimages ?? 0;
  if (!Number.isFinite(configured) || configured <= 0) return 0;
  return Math.max(0, Math.min(3, Math.round(configured)));
}

export function resolveComboTier(combo: number, config: AnimConfig): ComboTierDef {
  const tiers = [...(config.comboTiers ?? [])].sort((a, b) => a.minCombo - b.minCombo);
  let current = tiers[0];
  for (const tier of tiers) {
    if (combo >= tier.minCombo) current = tier;
  }
  return current ?? { tier: 1, minCombo: 1, label: '直击', intensity: 1 };
}

// ---------------------------------------------------------------------------
// 场景输入与内部视图
// ---------------------------------------------------------------------------

export interface PlanUnit {
  id: string;
  team: 'party' | 'enemy';
  alive?: boolean;
  isCore?: boolean;
  isBoss?: boolean;
  archetype?: string;
  attackVariant?: number;
}

export interface PerformanceInput {
  kind: 'party-action' | 'enemy-action' | 'enemy-skill';
  actionKind?: ActionKind;
  actorId: string;
  targetId?: string | null;
  enemyId?: string | null;
  enemySkillName?: string | null;
  entryId?: string | null;
  entryName?: string | null;
  correct: boolean;
  skipped?: boolean;
  combo: number;
  events: readonly CombatEvent[];
  units: Record<string, PlanUnit>;
  shieldedIds?: readonly string[];
  defendingIds?: readonly string[];
  eligibleTargetIds?: readonly string[];
  /**
   * 结算前捕获的显示快照（气血/气/连对/回合）。提供后 animator 会把每个 sync beat 的
   * 投影视图写进 PlannedBeat.view；不提供则保持旧行为（无 view）。
   */
  snapshot?: PerformanceSnapshot;
  /** 本场已播出过的被动条目（每场首次触发/身份展示一次） */
  triggeredPassives?: readonly string[];
  /** 场景筛选出的静态被动身份展示候选（只会在本次演出播出尚未触发过的条目） */
  passiveCues?: readonly PassiveCueInput[];
  /**
   * V2.4.1：条目 extraEffects 对应的演出 cue（由 effectCues.buildExtraEffectCues 生成，顺序与配置一致）。
   * 仅 party-action 成功且未被格挡/闪避时播出：非伤害 cue 生成「附加效果 · 标签」label；
   * 状态反应飘字增强；附加伤害事件（fromExtraEffect）独立演出。缺省时原有逻辑完全不变。
   */
  extraEffects?: ExtraEffectCueInput[];
  /**
   * V2.4.1：主效果状态反应的飘字增强映射（status kind → 文案，如 stun → 「定身 2 回合」、
   * shield → 「护盾 1 回合」）。由场景按条目主效果生成；缺省时沿用既有默认飘字（旧行为不变）。
   * 与 extraEffects 中同 status 的 cue 冲突时，以附加效果 cue 的 popupText 优先。
   */
  statusPopups?: Record<string, string>;
}

export interface PhaseEventsInput {
  events: readonly CombatEvent[];
  units: Record<string, PlanUnit>;
  snapshot?: PerformanceSnapshot;
  triggeredPassives?: readonly string[];
}

export interface PerformanceSnapshotUnit {
  hp: number;
  maxHp: number;
}

/** 规则结算前的显示快照（仅用于可见层投影，不改规则状态）。 */
export interface PerformanceSnapshot {
  units: Record<string, PerformanceSnapshotUnit>;
  qi: number;
  maxQi: number;
  combo: number;
  round: number;
}

export interface EndSequenceInput {
  outcome: 'victory' | 'defeat' | 'fled';
  units: Record<string, PlanUnit>;
}

interface ActorView {
  team: 'party' | 'enemy';
  attacks: AttackProfile[];
  defend?: AttackProfile;
  cast: AttackProfile;
  hurt: AttackProfile;
  guard: AttackProfile;
  dodge: AttackProfile;
  victory?: AttackProfile;
  down?: AttackProfile;
  revive?: AttackProfile;
  death?: AttackProfile;
  label: string;
}

function actorViewFor(unit: PlanUnit | undefined, config: AnimConfig): ActorView | null {
  if (!unit) return null;
  if (unit.team === 'party') {
    const def: PartyActorDef | undefined = config.actors?.party?.[unit.id];
    if (!def) return null;
    return {
      team: 'party',
      attacks: [def.attacks['1'], def.attacks['2'], def.attacks['3'], def.attacks['4']],
      defend: def.defend,
      cast: def.cast,
      hurt: def.hurt,
      guard: def.guard,
      dodge: def.dodge,
      victory: def.victory,
      down: def.down,
      revive: def.revive,
      death: def.down,
      label: def.name,
    };
  }
  const archKey = unit.archetype && config.actors?.enemyArchetypes?.[unit.archetype] ? unit.archetype : 'demon';
  const def: EnemyArchetypeDef | undefined = config.actors?.enemyArchetypes?.[archKey];
  if (!def) return null;
  return {
    team: 'enemy',
    attacks: def.attacks,
    cast: def.cast,
    hurt: def.hurt,
    guard: def.guard,
    dodge: def.dodge,
    death: def.death,
    down: def.death,
    revive: def.cast,
    label: def.label,
  };
}

function motionForAlias(view: ActorView | null, alias: string | undefined, config: AnimConfig): string | null {
  if (!alias) return null;
  if (view) {
    const map: Record<string, string | undefined> = {
      hurt: view.hurt.motion,
      guard: view.guard.motion,
      dodge: view.dodge.motion,
      down: (view.down ?? view.hurt).motion,
      death: (view.death ?? view.hurt).motion,
      revive: (view.revive ?? view.cast).motion,
      cast: view.cast.motion,
      defend: (view.defend ?? view.guard).motion,
      victory: (view.victory ?? view.cast).motion,
      attack: (view.attacks[0] ?? view.cast).motion,
    };
    if (map[alias]) return map[alias]!;
  }
  if (config.motions?.[alias]) return alias;
  return null;
}

interface ActorProfileSource {
  attacks: AttackProfile[];
  defend?: AttackProfile;
  cast: ActionProfile;
  hurt: AttackProfile;
  guard: AttackProfile;
  dodge: AttackProfile;
  victory?: ActionProfile;
  down?: ActionProfile;
  revive?: ActionProfile;
  death?: AttackProfile;
}

function viewFromSource(source: ActorProfileSource, config: AnimConfig, label: string): ActorView | null {
  void config;
  void label;
  // ActorView 的字段与来源结构一致（attacks 已为数组）；该辅助仅用于保持类型清晰。
  return {
    team: 'party',
    attacks: source.attacks,
    defend: source.defend,
    cast: source.cast as AttackProfile,
    hurt: source.hurt,
    guard: source.guard,
    dodge: source.dodge,
    victory: source.victory as AttackProfile | undefined,
    down: source.down as AttackProfile | undefined,
    revive: source.revive as AttackProfile | undefined,
    death: (source.death ?? source.down) as AttackProfile | undefined,
    label,
  };
}
void viewFromSource;

interface FxCatalog {
  fx: Record<string, FxPreset>;
  motions: Record<string, MotionPreset>;
  camera: AnimConfig['camera'];
  reactions: AnimConfig['reactions'];
}

function catalogFor(config: AnimConfig, presentation: CombatPresentationConfig): FxCatalog {
  return {
    fx: { ...(config.fx ?? {}), ...(presentation.fx ?? {}) },
    motions: config.motions ?? {},
    camera: config.camera,
    reactions: config.reactions ?? {},
  };
}

function resolveMotion(catalog: FxCatalog, motionId: string | undefined): { preset: MotionPreset; id: string; fallback: boolean } {
  if (motionId && catalog.motions[motionId]) {
    return { preset: catalog.motions[motionId]!, id: motionId, fallback: false };
  }
  const first = Object.keys(catalog.motions)[0];
  if (first) return { preset: catalog.motions[first]!, id: first, fallback: true };
  return { preset: FALLBACK_MOTION, id: 'fallback', fallback: true };
}

function resolveFx(catalog: FxCatalog, fxId: string | undefined): { preset: FxPreset; id: string; fallback: boolean } {
  if (fxId && catalog.fx[fxId]) return { preset: catalog.fx[fxId]!, id: fxId, fallback: false };
  const fallbackId = Object.keys(catalog.fx).find((id) => id.includes('hit')) ?? Object.keys(catalog.fx)[0];
  if (fallbackId) return { preset: catalog.fx[fallbackId]!, id: fallbackId, fallback: true };
  return { preset: FALLBACK_FX, id: 'fallback', fallback: true };
}

function cameraPreset(catalog: FxCatalog, name: string | undefined, fallbackName = 'hit'): string | null {
  if (!name) return null;
  if (catalog.camera?.presets?.[name]) return name;
  if (catalog.camera?.presets?.[fallbackName]) return fallbackName;
  return null;
}

const REACTION_DEFAULT_MOTION: Partial<Record<ReactionKind, string>> = {
  hit: 'hurt',
  critical: 'hurt',
  'partial-block': 'guard',
  'perfect-block': 'guard',
  dodge: 'dodge',
  shield: 'guard',
  heal: 'react-heal',
  revive: 'revive',
  burn: 'react-burn',
  stun: 'hurt',
  seal: 'guard',
  guard: 'guard',
  counter: 'guard',
  'ko-enemy': 'death',
  'ko-party': 'down',
  captured: 'down',
  countered: 'hurt',
  buff: 'cast',
  attackUp: 'cast',
  attackDown: 'hurt',
  defenseUp: 'guard',
  immune: 'guard',
  debuff: 'hurt',
  purify: 'hurt',
  fled: 'dodge',
  reveal: 'cast',
  victory: 'victory',
  defeat: 'down',
};

const REACTION_POPUP_LABEL: Partial<Record<ReactionKind, string>> = {
  miss: '落空',
  'partial-block': '格挡',
  'perfect-block': '完美格挡',
  dodge: '闪避',
  shield: '护盾',
  heal: '治疗',
  revive: '复活',
  burn: '灼烧',
  stun: '定身',
  seal: '封禁',
  attackUp: '攻击提升',
  attackDown: '攻击下降',
  defenseUp: '防御提升',
  guard: '护法',
  counter: '蓄势反击',
  'ko-enemy': '消散',
  'ko-party': '倒地',
  captured: '师父被擒',
  immune: '免疫',
  buff: '增益',
  debuff: '减益',
  reveal: '照妖',
  purify: '净化',
  fled: '撤退',
};

const REACTION_TONE: Partial<Record<ReactionKind, PopupTone>> = {
  hit: 'damage',
  critical: 'crit',
  'partial-block': 'block',
  'perfect-block': 'perfect',
  dodge: 'dodge',
  shield: 'shield',
  heal: 'heal',
  revive: 'revive',
  burn: 'damage',
  stun: 'status',
  seal: 'status',
  attackUp: 'status',
  attackDown: 'status',
  defenseUp: 'status',
  guard: 'status',
  counter: 'status',
  'ko-enemy': 'status',
  'ko-party': 'damage',
  captured: 'status',
  miss: 'miss',
  countered: 'damage',
  immune: 'info',
  buff: 'status',
  debuff: 'status',
  reveal: 'status',
  purify: 'status',
  victory: 'status',
  defeat: 'status',
  fled: 'miss',
};

interface ReactionOptions {
  amount?: number;
  text?: string;
  source?: 'action' | 'reaction' | 'status' | 'info';
  /** 是否自动叠加阵营受击音（默认按反应类型） */
  hurtSfx?: boolean;
}

interface HpOp {
  at: number;
  targetId: string;
  amount: number;
  kind: 'damage' | 'heal';
}

interface QiOp {
  at: number;
  amount: number;
}

interface Builder {
  config: AnimConfig;
  presentation: CombatPresentationConfig;
  catalog: FxCatalog;
  profile: PerformanceProfile;
  input: PerformanceInput;
  units: Record<string, PlanUnit>;
  beats: PlannedBeat[];
  reactions: PlanReactionSummary[];
  fallback: boolean;
  /** 最近一次受击/技能结算的时间（用于收势起点） */
  lastImpactAt: number;
  /** 其他角色（反击/反应）收势结束时间 */
  otherRecoverEnd: number;
  /** 每个反应目标最后一次动作，用于追加统一收势 */
  reactionMotionLast: Map<string, { at: number; motionId: string; dead: boolean }>;
  actorTeam: 'party' | 'enemy';
  /** 时间轴上实际发生的气血变化（用于 sync 投影视图；不改规则状态） */
  hpOps: HpOp[];
  /** 时间轴上实际发生的气变化（用于 sync 投影视图） */
  qiOps: QiOp[];
  /** 本场已播出过的被动条目 + 本次演出内已排入的被动条目 */
  seenPassives: Set<string>;
  /** 本次演出实际排入的被动 trigger 记录 */
  passiveCues: PlanPassiveCue[];
}

function pushBeat(builder: Builder, beat: PlannedBeat): void {
  builder.beats.push(beat);
}

function addSfx(
  builder: Builder,
  at: number,
  sfx: string | null | undefined,
  opts: { actorId?: string; targetId?: string; source?: PlannedBeat['source']; reaction?: ReactionKind; channel?: BeatChannel } = {},
): void {
  if (!sfx) return;
  pushBeat(builder, {
    at: Math.max(0, Math.round(at)),
    channel: opts.channel ?? 'sfx',
    sfx,
    actorId: opts.actorId,
    targetId: opts.targetId,
    source: opts.source,
    reaction: opts.reaction,
  });
}

function addFx(
  builder: Builder,
  at: number,
  fxId: string | null | undefined,
  opts: { actorId?: string; targetId?: string; source?: PlannedBeat['source']; reaction?: ReactionKind; intensity?: number } = {},
): void {
  if (!fxId) return;
  const resolved = resolveFx(builder.catalog, fxId);
  if (resolved.fallback) builder.fallback = true;
  const def = resolved.preset;
  const duration = def.duration ?? 320;
  pushBeat(builder, {
    at: Math.max(0, Math.round(at)),
    channel: 'fx',
    fx: resolved.id,
    actorId: opts.actorId,
    targetId: opts.targetId,
    reaction: opts.reaction,
    intensity: opts.intensity,
    duration,
    source: opts.source,
  });
}

function addCamera(
  builder: Builder,
  at: number,
  presetName: string | undefined,
  opts: { actorId?: string; targetId?: string; source?: PlannedBeat['source'] } = {},
): void {
  if (!builder.profile.camera) return;
  const name = cameraPreset(builder.catalog, presetName);
  if (!name) return;
  pushBeat(builder, {
    at: Math.max(0, Math.round(at)),
    channel: 'camera',
    camera: name,
    actorId: opts.actorId,
    targetId: opts.targetId,
    source: opts.source,
  });
}

function addFlash(builder: Builder, at: number, targetId: string, color: string | undefined, reaction?: ReactionKind): void {
  pushBeat(builder, {
    at: Math.max(0, Math.round(at)),
    channel: 'flash',
    targetId,
    color: color ?? '0xffffff',
    reaction,
  });
}

function addPopup(
  builder: Builder,
  at: number,
  targetId: string | undefined,
  text: string,
  tone: PopupTone,
  opts: { reaction?: ReactionKind; actorId?: string; source?: PlannedBeat['source']; amount?: number } = {},
): void {
  if (!text) return;
  pushBeat(builder, {
    at: Math.max(0, Math.round(at)),
    channel: 'popup',
    targetId,
    actorId: opts.actorId,
    text,
    tone,
    reaction: opts.reaction,
    amount: opts.amount,
    source: opts.source,
  });
}

function addSync(builder: Builder, at: number): void {
  pushBeat(builder, { at: Math.max(0, Math.round(at)), channel: 'sync' });
}

function addLabel(
  builder: Builder,
  at: number,
  actorId: string | undefined,
  text: string,
  formChange?: PlannedFormChange,
): void {
  if (!text) return;
  pushBeat(builder, {
    at: Math.max(0, Math.round(at)),
    channel: 'label',
    actorId,
    text,
    tone: 'info',
    ...(formChange ? { formChange } : {}),
  });
}

/**
 * 附加效果 cue 的标签 beat（V2.4.1）：`附加效果 · ${label}`，source='extra'，并携带可序列化 payload。
 * 非伤害 cue 的 targetId 为解析出的首个目标（无目标回退行动者）；附加伤害 cue 的 targetId 为事件目标。
 */
function addExtraCueBeat(
  builder: Builder,
  at: number,
  actorId: string,
  targetId: string,
  cue: ExtraEffectCueInput,
  targetIds: readonly string[],
): void {
  pushBeat(builder, {
    at: Math.max(0, Math.round(at)),
    channel: 'label',
    actorId,
    targetId,
    text: `附加效果 · ${cue.label}`,
    tone: 'info',
    source: 'extra',
    extra: {
      label: cue.label,
      detail: cue.detail,
      icon: cue.icon,
      tone: cue.tone,
      kind: cue.kind,
      ...(cue.status ? { status: cue.status } : {}),
      targetIds: [...targetIds],
    },
  });
}

function addMotion(
  builder: Builder,
  at: number,
  actorId: string,
  motionId: string,
  phase: 'windup' | 'strike' | 'recover',
  duration: number,
  reaction?: ReactionKind,
): void {
  pushBeat(builder, {
    at: Math.max(0, Math.round(at)),
    channel: 'motion',
    actorId,
    motion: motionId,
    phase,
    duration,
    reaction,
  });
}

function popupTextForReaction(
  kind: ReactionKind,
  amount: number | undefined,
  reactionDef: ReactionDef | undefined,
  explicitText: string | undefined,
): { text: string; tone: PopupTone } | null {
  if (explicitText) return { text: explicitText, tone: REACTION_TONE[kind] ?? 'status' };
  const tone = REACTION_TONE[kind] ?? 'status';
  if (amount !== undefined) {
    if (kind === 'heal') return { text: `+${amount}`, tone: 'heal' };
    if (kind === 'revive') return { text: `复活 +${amount}`, tone: 'revive' };
    if (kind === 'critical') return { text: `暴击 -${amount}`, tone: 'crit' };
    if (kind === 'partial-block') return { text: `格挡 -${amount}`, tone: 'block' };
    if (kind === 'shield') return { text: `护盾 -${amount}`, tone: 'shield' };
    if (kind === 'burn') return { text: `灼烧 -${amount}`, tone: 'damage' };
    if (kind === 'countered') return { text: `反击 -${amount}`, tone: 'damage' };
    if (kind === 'hit') return { text: `-${amount}`, tone: 'damage' };
  }
  if (reactionDef?.popup === 'damage' && amount === undefined) {
    // 没有数值的伤害类反应不额外冒字（由调用方传入 text）。
    const fallback = REACTION_POPUP_LABEL[kind];
    return fallback ? { text: fallback, tone } : null;
  }
  const label = REACTION_POPUP_LABEL[kind];
  return label ? { text: label, tone } : null;
}

/**
 * 将一个受击/状态反应展开为动作、特效、音效、闪白、飘字 beat。
 * 同一目标的多段反应共享最终收势（在时间轴收尾统一补 recover）。
 */
function addReaction(
  builder: Builder,
  at: number,
  targetId: string,
  kind: ReactionKind,
  opts: ReactionOptions = {},
): void {
  const targetUnit = builder.units[targetId];
  const targetView = actorViewFor(targetUnit, builder.config);
  const reactionDef: ReactionDef | undefined = builder.catalog.reactions[kind];
  const source = opts.source ?? 'reaction';
  builder.reactions.push({ at: Math.max(0, Math.round(at)), targetId, kind, amount: opts.amount });
  builder.lastImpactAt = Math.max(builder.lastImpactAt, at);

  // 1) 受击/状态动作
  const alias = reactionDef?.motion ?? REACTION_DEFAULT_MOTION[kind];
  const dead = kind === 'ko-enemy' || kind === 'ko-party' || kind === 'captured';
  const motionId = motionForAlias(targetView, alias, builder.config);
  if (motionId) {
    const resolved = resolveMotion(builder.catalog, motionId);
    if (resolved.fallback) builder.fallback = true;
    const strike = resolved.preset.strike;
    addMotion(builder, at, targetId, resolved.id, 'strike', strike.duration, kind);
    builder.reactionMotionLast.set(targetId, { at, motionId: resolved.id, dead });
    builder.otherRecoverEnd = Math.max(builder.otherRecoverEnd, at + strike.duration);
  }

  // 2) 特效
  addFx(builder, at, reactionDef?.fx, { targetId, source, reaction: kind, intensity: opts.amount ? Math.min(2, 0.8 + opts.amount / 60) : 1 });
  addFx(builder, at, reactionDef?.fx2, { targetId, source, reaction: kind });

  // 3) 音效（分工：反应音 + 阵营受击音；格挡/护盾/闪避/治疗/复活/阵亡互不复用）
  const hurtSfx = opts.hurtSfx ?? (kind === 'hit' || kind === 'critical' || kind === 'countered');
  if (hurtSfx) {
    const team = targetUnit?.team ?? 'party';
    addSfx(builder, at, team === 'enemy' ? 'combat2-hurt-enemy' : 'combat2-hurt-ally', { targetId, source, reaction: kind });
  }
  addSfx(builder, at, reactionDef?.sfx, { targetId, source, reaction: kind });
  addSfx(builder, at, reactionDef?.sfx2, { targetId, source, reaction: kind });

  // 4) 镜头
  if (!dead && reactionDef?.camera) addCamera(builder, at, reactionDef.camera, { targetId, source });

  // 5) 闪白/染色
  addFlash(builder, at, targetId, reactionDef?.flash, kind);

  // 6) 飘字
  const popup = popupTextForReaction(kind, opts.amount, reactionDef, opts.text);
  if (popup) addPopup(builder, at, targetId, popup.text, popup.tone, { reaction: kind, amount: opts.amount, source });

  // 7) 同刻同步血条/气条（场景层读取最新状态）
  addSync(builder, at);
}

/**
 * 带盾且防守正确（partial-block + shielded）时的护盾副层：
 * 主反应仍按防守成功表现（partial-block：格挡动作/特效/音效/闪白/合并飘字），
 * 再追加护盾受击特效与音效，不再叠 motion/sync/flash，避免与主反应抢动作或双飘字。
 */
function addShieldSubLayer(builder: Builder, at: number, targetId: string): void {
  const def: ReactionDef | undefined = builder.catalog.reactions.shield;
  addFx(builder, at, def?.fx, { targetId, source: 'reaction', reaction: 'shield' });
  addSfx(builder, at, def?.sfx, { targetId, source: 'reaction', reaction: 'shield' });
}

/**
 * 被动 trigger 演出：把配置的 label/fx/sfx 挂到时间轴，并对同一场战斗去重（每场一次）。
 * - event 模式：由 CombatEvent.passiveTriggers 的真实归因驱动（元素减伤/免疫、连对加成、回气、免死）；
 * - static 模式：仅用于规则数值未接入的装备/被动身份展示，文案由场景提供「被动 · 名称」，不宣称未生效效果。
 * 不新增事件类型、不改 reactions 摘要与数值，只追加 source='passive' 的 label/fx/sfx beat。
 */
function addPassiveCue(
  builder: Builder,
  at: number,
  entryId: string,
  holderId: string,
  mode: 'event' | 'static',
  opts: { label?: string; reason?: string; element?: string } = {},
): boolean {
  if (builder.seenPassives.has(entryId)) return false;
  const entry = builder.presentation.entries?.[entryId];
  const trigger = entry?.trigger;
  if (!trigger) return false;
  builder.seenPassives.add(entryId);
  const label = opts.label ?? trigger.label ?? entry.name ?? entryId;
  const cueAt = Math.max(0, Math.round(at));
  pushBeat(builder, {
    at: cueAt,
    channel: 'label',
    actorId: holderId,
    text: label,
    tone: 'info',
    source: 'passive',
    passiveEntryId: entryId,
    passiveMode: mode,
  });
  let fxDuration = 0;
  if (trigger.fx) {
    const resolved = resolveFx(builder.catalog, trigger.fx);
    if (resolved.fallback) builder.fallback = true;
    const duration = resolved.preset.duration ?? 320;
    fxDuration = duration;
    pushBeat(builder, {
      at: cueAt,
      channel: 'fx',
      fx: resolved.id,
      actorId: holderId,
      targetId: holderId,
      duration,
      source: 'passive',
      passiveEntryId: entryId,
      passiveMode: mode,
      mirrorAssetX: false,
    });
  }
  if (trigger.sfx) {
    pushBeat(builder, {
      at: cueAt,
      channel: 'sfx',
      sfx: trigger.sfx,
      actorId: holderId,
      source: 'passive',
      passiveEntryId: entryId,
      passiveMode: mode,
    });
  }
  // 被动提示演出计入总时长：最后一条 beat 后仍留出收势余量。
  builder.lastImpactAt = Math.max(builder.lastImpactAt, cueAt + Math.max(fxDuration, 720));
  builder.passiveCues.push({
    entryId,
    holderId,
    mode,
    label,
    at: cueAt,
    ...(opts.reason ? { reason: opts.reason } : {}),
    ...(opts.element ? { element: opts.element } : {}),
  });
  return true;
}

/**
 * 把「结算前快照 + 时间轴上的 HP/气变化」投影到每个 sync beat：
 * - 伤害/治疗事件在其反应时刻生效（反击/灼烧/免死等延迟事件不会提前显示）；
 * - 气的判定回复在命中帧生效；回合结束的回气/回合数推进延后到演出结束对齐；
 * - 连对层数在命中帧更新；未提供快照时不生成视图（旧行为完全不变）。
 */
function attachSyncViews(plan: PerformancePlan, builder: Builder): void {
  const snap = builder.input.snapshot;
  if (!snap) return;
  const hpOps = [...builder.hpOps].sort((a, b) => a.at - b.at);
  const qiOps = [...builder.qiOps].sort((a, b) => a.at - b.at);
  const current: Record<string, number> = {};
  const maxHp: Record<string, number> = {};
  for (const [id, unit] of Object.entries(snap.units)) {
    current[id] = unit.hp;
    maxHp[id] = unit.maxHp;
  }
  let qi = snap.qi;
  let hpIdx = 0;
  let qiIdx = 0;
  const syncBeats = plan.beats.filter((b) => b.channel === 'sync').sort((a, b) => a.at - b.at);
  const usesCombo = plan.kind === 'party-action' || plan.kind === 'enemy-action' || plan.kind === 'enemy-skill';
  for (const beat of syncBeats) {
    while (hpIdx < hpOps.length && hpOps[hpIdx]!.at <= beat.at) {
      const op = hpOps[hpIdx]!;
      hpIdx += 1;
      if (!(op.targetId in current)) continue;
      if (op.kind === 'damage') {
        current[op.targetId] = Math.max(0, (current[op.targetId] ?? 0) - op.amount);
      } else {
        current[op.targetId] = Math.min(maxHp[op.targetId] ?? Number.MAX_SAFE_INTEGER, (current[op.targetId] ?? 0) + op.amount);
      }
    }
    while (qiIdx < qiOps.length && qiOps[qiIdx]!.at <= beat.at) {
      qi = Math.min(snap.maxQi, qi + qiOps[qiIdx]!.amount);
      qiIdx += 1;
    }
    beat.view = {
      hp: { ...current },
      qi,
      combo: usesCombo ? (beat.at >= plan.hitFrame ? plan.combo : snap.combo) : snap.combo,
      round: snap.round,
    };
  }
}

function teamOf(input: PerformanceInput, id: string): 'party' | 'enemy' {
  return input.units[id]?.team ?? (input.kind === 'party-action' ? 'party' : 'enemy');
}

/** 目标在事件序列中最后一次复活/免死的位置（-1 表示没有）；用于区分「先倒地后复活」与「复活后又被击杀」。 */
function lastReviveIndexOf(events: readonly CombatEvent[], targetId: string): number {
  let index = -1;
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]!;
    if (ev.type === 'heal' && ev.targetId === targetId && (ev.revive || ev.deathSave)) index = i;
  }
  return index;
}

function resolveEntryTargets(
  builder: Builder,
  mode: TargetMode | undefined,
  entry: EntryPresentationDef | null,
  events: readonly CombatEvent[],
): string[] {
  const input = builder.input;
  const units = builder.units;
  const actorTeam = builder.actorTeam;
  const oppTeam: 'party' | 'enemy' = actorTeam === 'party' ? 'enemy' : 'party';
  const all = Object.values(units);
  const aliveIds = (team: 'party' | 'enemy'): string[] => all.filter((u) => u.team === team && u.alive !== false).map((u) => u.id);
  const eventTargets = events
    .filter((e) => (e.type === 'damage' || e.type === 'heal' || e.type === 'ko') && e.targetId)
    .map((e) => e.targetId!);
  const statusTargets = events.filter((e) => e.type === 'status' && e.targetId).map((e) => e.targetId!);
  switch (mode) {
    case 'self':
      return [input.actorId];
    case 'party':
      return aliveIds(actorTeam);
    case 'all-enemies':
      return aliveIds(oppTeam);
    case 'enemy': {
      const candidates = [...new Set([...eventTargets, ...statusTargets])].filter((id) => units[id]?.team === oppTeam);
      if (candidates.length > 0) return candidates;
      if (input.targetId && units[input.targetId]?.team === oppTeam) return [input.targetId];
      const eligible = (input.eligibleTargetIds ?? []).filter((id) => units[id]?.team === oppTeam);
      if (eligible.length > 0) return [eligible[0]!];
      const alive = aliveIds(oppTeam);
      return alive.length > 0 ? [alive[0]!] : [];
    }
    case 'lowest': {
      const healed = [...new Set(eventTargets.filter((id) => units[id]?.team === actorTeam))];
      if (healed.length > 0) return healed;
      if (input.targetId && units[input.targetId]?.team === actorTeam) return [input.targetId];
      return aliveIds(actorTeam).slice(0, 1);
    }
    case 'ally': {
      if (entry?.targetHolder) return [entry.targetHolder];
      if (input.targetId && units[input.targetId]?.team === actorTeam) return [input.targetId];
      return [input.actorId];
    }
    case 'fallen': {
      const revived = [...new Set(events.filter((e) => e.type === 'heal' && e.revive && e.targetId).map((e) => e.targetId!))];
      if (revived.length > 0) return revived;
      return all.filter((u) => u.team === actorTeam && u.alive === false).map((u) => u.id);
    }
    case 'none':
    default:
      return [];
  }
}

interface Blueprint {
  action: string;
  entry: EntryPresentationDef | null;
  motionId: string;
  windupOverride?: number;
  windupSfx?: string | null;
  windupFx?: string | null;
  burstFx?: string | null;
  burstFx2?: string | null;
  burstSfx?: string | null;
  burstCamera?: string | null;
  burstIntensity: number;
  tier: ComboTierDef | null;
  element: ElementKind;
  label?: string | null;
  fallback: boolean;
  /** 阵营内受击/技能奖励音（如连对、暴击） */
  extraHitSfx?: string[];
}

function buildBlueprint(
  builder: Builder,
  events: readonly CombatEvent[],
): Blueprint {
  const { input, config, presentation } = builder;
  const actorUnit: PlanUnit = builder.units[input.actorId] ?? {
    id: input.actorId,
    team: builder.actorTeam,
    alive: true,
  };
  const view = actorViewFor(actorUnit, config);
  if (input.kind === 'party-action') {
    const actionKind = input.actionKind ?? 'attack';
    if (actionKind === 'attack') {
      // 变化形态中的普攻：entryId='form-<id>'（引擎按形态注入 action-start），用 forms 区块做形态专属表现
      const formEntryId = input.entryId ?? events.find((e) => e.type === 'action-start')?.entryId ?? null;
      const formEntry = formEntryId ? presentation.forms?.[formEntryId] : undefined;
      if (formEntry && formEntry.active && formEntry.burst) {
        const tier = resolveComboTier(input.combo, config);
        const tierIndex = Math.max(0, Math.min(3, tier.tier - 1));
        const atk = view?.attacks[tierIndex] ?? view?.attacks[0];
        const isCrit = input.combo >= 4 || events.some((e) => e.type === 'critical');
        return {
          action: 'attack',
          entry: formEntry,
          motionId: formEntry.windup?.motion ?? atk?.motion ?? 'fallback',
          windupOverride: formEntry.windup?.duration,
          windupSfx: formEntry.windup?.sfx ?? atk?.windupSfx ?? 'combat2-whoosh',
          windupFx: formEntry.windup?.fx ?? null,
          burstFx: formEntry.burst.fx,
          burstFx2: formEntry.burst.fx2,
          burstSfx: formEntry.formBasicSfx ?? formEntry.burst.sfx,
          burstCamera: formEntry.burst.camera ?? (isCrit ? 'crit' : 'hit'),
          burstIntensity: formEntry.burst.intensity ?? tier.intensity,
          tier,
          element: formEntry.element,
          label: input.entryName ?? formEntry.name,
          fallback: !atk,
          extraHitSfx: input.combo >= 2 ? [isCrit ? 'combat-crit' : 'combat-combo'] : [],
        };
      }
      const tier = resolveComboTier(input.combo, config);
      const tierIndex = Math.max(0, Math.min(3, tier.tier - 1));
      const atk = view?.attacks[tierIndex] ?? view?.attacks[0];
      if (!atk) {
        return { action: 'attack', entry: null, motionId: 'fallback', burstIntensity: 1, tier, element: 'neutral', fallback: true };
      }
      const isCrit = input.combo >= 4 || events.some((e) => e.type === 'critical');
      return {
        action: 'attack',
        entry: null,
        motionId: atk.motion,
        windupSfx: atk.windupSfx ?? 'combat2-whoosh',
        windupFx: null,
        burstFx: atk.fx,
        burstFx2: atk.fx2,
        burstSfx: atk.sfx,
        burstCamera: atk.camera ?? (isCrit ? 'crit' : 'hit'),
        burstIntensity: tier.intensity,
        tier,
        element: 'neutral',
        label: input.combo >= 2 ? `连对×${input.combo} · ${tier.label}` : tier.label,
        fallback: false,
        extraHitSfx: input.combo >= 2 ? [isCrit ? 'combat-crit' : 'combat-combo'] : [],
      };
    }
    if (actionKind === 'defend') {
      const defend = view?.defend ?? view?.guard;
      return {
        action: 'defend',
        entry: null,
        motionId: defend?.motion ?? 'fallback',
        windupSfx: defend?.sfx ?? 'combat2-defend',
        windupFx: null,
        burstFx: defend?.fx,
        burstFx2: defend?.fx2,
        burstSfx: null,
        burstCamera: defend?.camera ?? 'guard',
        burstIntensity: 1,
        tier: null,
        element: 'neutral',
        label: '防御',
        fallback: !defend,
      };
    }
    // 四体系主动条目（形态招式 formskill:<formId>:<i> 映射到该形态的 forms 条目表现）
    const formSkillMatch = input.entryId ? /^formskill:([^:]+):(\d+)$/.exec(input.entryId) : null;
    const formSkillFormId = formSkillMatch?.[1];
    const formSkillIndex = formSkillMatch ? Number(formSkillMatch[2]) : null;
    const formSkillEntry = formSkillFormId ? presentation.forms?.[`form-${formSkillFormId}`] : undefined;
    const entry = input.entryId
      ? presentation.entries[input.entryId] ?? formSkillEntry
      : undefined;
    if (entry && entry.active && entry.burst) {
      const cast = view?.cast;
      const formSkillSfx =
        formSkillEntry && formSkillIndex !== null
          ? formSkillEntry.formSkillSfx?.[formSkillIndex] ?? formSkillEntry.burst?.sfx
          : undefined;
      return {
        action: actionKind,
        entry,
        motionId: entry.windup?.motion ?? cast?.motion ?? 'fallback',
        windupOverride: entry.windup?.duration,
        windupSfx: entry.windup?.sfx ?? cast?.sfx ?? 'combat2-cast',
        windupFx: entry.windup?.fx ?? cast?.fx ?? null,
        burstFx: entry.burst.fx,
        burstFx2: entry.burst.fx2,
        burstSfx: formSkillSfx ?? entry.burst.sfx,
        burstCamera: entry.burst.camera ?? 'crit',
        burstIntensity: entry.burst.intensity ?? 1.2,
        tier: null,
        element: entry.element,
        // 形态招式共享形态条目表现，但标签用场景传入的招式名
        label: input.entryName ?? entry.name,
        fallback: false,
      };
    }
    // 未映射 active 条目：降级为通用施法（Boot 校验应拦截真实配置缺项）
    const cast = view?.cast;
    return {
      action: actionKind,
      entry: entry ?? null,
      motionId: cast?.motion ?? 'fallback',
      windupSfx: 'combat2-cast',
      windupFx: cast?.fx ?? null,
      burstFx: Object.keys(builder.catalog.fx).find((id) => id.includes('hit')) ?? null,
      burstFx2: null,
      burstSfx: 'combat2-hit',
      burstCamera: 'hit',
      burstIntensity: 1,
      tier: null,
      element: entry?.element ?? 'neutral',
      label: entry?.name ?? input.entryName ?? null,
      fallback: true,
    };
  }

  // 敌方行动（普通攻击 / 敌方技能）
  const skillName = input.enemySkillName ?? null;
  if (input.kind === 'enemy-skill' || skillName) {
    const entry = skillName ? presentation.enemySkills[skillName] : undefined;
    if (entry && entry.active && entry.burst) {
      const cast = view?.cast;
      return {
        action: 'enemy-skill',
        entry,
        motionId: entry.windup?.motion ?? cast?.motion ?? 'fallback',
        windupOverride: entry.windup?.duration,
        windupSfx: entry.windup?.sfx ?? 'combat2-enemy-cast',
        windupFx: entry.windup?.fx ?? cast?.fx ?? null,
        burstFx: entry.burst.fx,
        burstFx2: entry.burst.fx2,
        burstSfx: entry.burst.sfx,
        burstCamera: entry.burst.camera ?? 'boss',
        burstIntensity: entry.burst.intensity ?? 1.5,
        tier: null,
        element: entry.element,
        label: entry.name,
        fallback: false,
        extraHitSfx: ['combat2-boss-ult'],
      };
    }
    return {
      action: 'enemy-skill',
      entry: entry ?? null,
      motionId: view?.cast.motion ?? 'fallback',
      windupSfx: 'combat2-enemy-cast',
      windupFx: view?.cast.fx ?? null,
      burstFx: Object.keys(builder.catalog.fx).find((id) => id.includes('hit')) ?? null,
      burstFx2: null,
      burstSfx: 'combat2-hit',
      burstCamera: 'boss',
      burstIntensity: 1.4,
      tier: null,
      element: entry?.element ?? 'neutral',
      label: entry?.name ?? skillName,
      fallback: true,
    };
  }
  const variant = Math.max(0, actorUnit.attackVariant ?? 0);
  const attacks = view?.attacks ?? [];
  const atk = attacks.length > 0 ? attacks[Math.min(variant, attacks.length - 1)] ?? attacks[0]! : null;
  if (!atk) {
    return { action: 'enemy-basic', entry: null, motionId: 'fallback', burstIntensity: 1, tier: null, element: 'neutral', fallback: true };
  }
  return {
    action: 'enemy-basic',
    entry: null,
    motionId: atk.motion,
    windupSfx: atk.windupSfx ?? 'combat2-whoosh',
    windupFx: null,
    burstFx: atk.fx,
    burstFx2: atk.fx2,
    burstSfx: atk.sfx,
    burstCamera: atk.camera ?? 'hit',
    burstIntensity: 1,
    tier: null,
    element: 'neutral',
    label: null,
    fallback: false,
  };
}

/** 添加一次反击动作（答错遭反击 / 倒打一耙）：攻击者动作 + 招式音效 + 受击反应。 */
function addCounterAttack(
  builder: Builder,
  at: number,
  attackerId: string,
  targetId: string,
  amount: number | undefined,
  text: string,
  reactionKind: ReactionKind,
): void {
  const attackerUnit = builder.units[attackerId];
  const attackerView = actorViewFor(attackerUnit, builder.config);
  const isParty = attackerUnit?.team === 'party';
  const tier = isParty ? resolveComboTier(1, builder.config) : null;
  const attack = attackerView
    ? isParty
      ? attackerView.attacks[0]
      : attackerView.attacks[Math.min(attackerUnit?.attackVariant ?? 0, attackerView.attacks.length - 1)] ?? attackerView.attacks[0]
    : undefined;
  const launchAt = Math.max(0, at - 40);
  if (attack) {
    const motion = resolveMotion(builder.catalog, attack.motion);
    if (motion.fallback) builder.fallback = true;
    addSfx(builder, launchAt, attack.windupSfx ?? 'combat2-whoosh', { actorId: attackerId, source: 'action' });
    addMotion(builder, launchAt, attackerId, motion.id, 'strike', motion.preset.strike.duration);
    addFx(builder, at, attack.fx, { actorId: attackerId, targetId, source: 'action', intensity: 1 });
    addFx(builder, at, attack.fx2, { actorId: attackerId, targetId, source: 'action' });
    addSfx(builder, at, attack.sfx, { actorId: attackerId, targetId, source: 'action' });
    addCamera(builder, at, attack.camera ?? 'hit', { actorId: attackerId, targetId, source: 'action' });
    const recoverAt = at + motion.preset.strike.duration + 50;
    addMotion(builder, recoverAt, attackerId, motion.id, 'recover', motion.preset.recover.duration);
    builder.otherRecoverEnd = Math.max(builder.otherRecoverEnd, recoverAt + motion.preset.recover.duration);
    if (tier && tier.tier >= 2) addSfx(builder, at, 'combat-combo', { source: 'action' });
  }
  addReaction(builder, at + 30, targetId, reactionKind, { amount, text, source: 'reaction' });
}

function finalizeReactionRecoveries(builder: Builder, hitFrame: number, strikeDur: number): number {
  let end = hitFrame + strikeDur;
  for (const [actorId, last] of builder.reactionMotionLast) {
    if (last.dead) {
      end = Math.max(end, last.at);
      continue;
    }
    const resolved = resolveMotion(builder.catalog, last.motionId);
    const recoverAt = last.at + resolved.preset.strike.duration + 40;
    addMotion(builder, recoverAt, actorId, resolved.id, 'recover', resolved.preset.recover.duration);
    end = Math.max(end, recoverAt + resolved.preset.recover.duration);
  }
  return end;
}

function applyModeTransform(builder: Builder, plan: PerformancePlan, opts: { windupDur: number; strikeDur: number; recoverDur: number }): void {
  const profile = builder.profile;
  const beats = plan.beats;
  const allSfx = beats
    .filter((b) => b.channel === 'sfx' && b.sfx)
    .sort((a, b) => a.at - b.at || BEAT_PRIORITY.sfx - BEAT_PRIORITY.sfx)
    .map((b) => b.sfx!) as string[];
  if (profile.fast) {
    const kept = allSfx.filter((id) => profile.keepSfx.includes(id));
    plan.beats = [];
    plan.sfx = dedupeConsecutive(kept);
    plan.hitSfx = plan.sfx;
    plan.duration = 0;
    plan.hitFrame = 0;
    plan.mode = 'fast';
    plan.fast = true;
    plan.reduced = false;
    return;
  }
  if (profile.reduced) {
    const scale = Math.max(0.1, profile.durationScale);
    const newHit = Math.max(profile.minHitFrame, Math.round(opts.windupDur * scale));
    const mapAt = (at: number): number => {
      if (at <= 0) return 0;
      if (at < opts.windupDur) return Math.round(at * scale);
      return newHit + Math.max(0, Math.round((at - opts.windupDur) * scale));
    };
    const reducedBeats: PlannedBeat[] = [];
    for (const beat of beats) {
      if (beat.channel === 'label') {
        reducedBeats.push({ ...beat, at: 0 });
      } else if (beat.channel === 'sfx') {
        reducedBeats.push({ ...beat, at: mapAt(beat.at) });
      } else if (beat.channel === 'popup') {
        reducedBeats.push({ ...beat, at: mapAt(beat.at) });
      } else if (beat.channel === 'sync') {
        reducedBeats.push({ ...beat, at: mapAt(beat.at) });
      } else if (beat.channel === 'flash') {
        reducedBeats.push({ ...beat, at: mapAt(beat.at) });
      }
    }
    // 保证主受击目标在命中帧有闪白
    const reactionTargets = new Set(plan.reactions.map((r) => r.targetId));
    for (const targetId of reactionTargets) {
      if (!reducedBeats.some((b) => b.channel === 'flash' && b.targetId === targetId)) {
        reducedBeats.push({ at: newHit, channel: 'flash', targetId, color: '0xffffff' });
      }
    }
    if (plan.actorId && !reducedBeats.some((b) => b.channel === 'flash' && b.targetId === plan.actorId)) {
      reducedBeats.push({ at: newHit, channel: 'flash', targetId: plan.actorId, color: '0xffffff' });
    }
    reducedBeats.sort(compareBeats);
    plan.beats = dedupeSfxBeats(reducedBeats);
    plan.hitFrame = newHit;
    const tail = Math.max(60, Math.round((plan.duration - opts.windupDur) * scale));
    plan.duration = newHit + tail;
    plan.sfx = sfxListOf(plan.beats);
    plan.hitSfx = [...new Set(plan.beats.filter((b) => b.channel === 'sfx' && b.at === newHit && b.sfx).map((b) => b.sfx!))];
    plan.mode = 'reduced';
    plan.reduced = true;
    plan.fast = false;
    return;
  }
  if (profile.lowEnd) {
    plan.lowEnd = true;
    const scale = Math.min(1, Math.max(0.5, profile.durationScale || 0.9));
    const withoutCamera = plan.beats.filter((b) => b.channel !== 'camera');
    if (scale < 1) {
      // 低端机：时间轴与动作/特效展示时长按低端倍率整体压缩（镜头已在裁剪中移除）；
      // 投影视图挂在 beat 对象上，随 beat 一起平移，不受缩放影响。
      const newHit = Math.round(opts.windupDur * scale);
      const mapAt = (at: number): number => {
        if (at <= 0) return 0;
        if (opts.windupDur > 0 && at < opts.windupDur) return Math.round(at * scale);
        return newHit + Math.round(Math.max(0, at - opts.windupDur) * scale);
      };
      const scaledBeats: PlannedBeat[] = withoutCamera.map((beat) => {
        const next: PlannedBeat = { ...beat, at: mapAt(beat.at) };
        if ((beat.channel === 'motion' || beat.channel === 'fx') && beat.duration !== undefined) {
          next.duration = Math.max(beat.channel === 'motion' ? 20 : 40, Math.round(beat.duration * scale));
        }
        return next;
      });
      plan.beats = dedupeSfxBeats(scaledBeats);
      plan.hitFrame = newHit;
      const tail = Math.max(60, Math.round((plan.duration - opts.windupDur) * scale));
      plan.duration = newHit + tail;
      plan.reactions = plan.reactions.map((reaction) => ({ ...reaction, at: mapAt(reaction.at) }));
    } else {
      plan.beats = dedupeSfxBeats(withoutCamera);
    }
  }
  if (plan.beats.length === 0) {
    plan.duration = 0;
    plan.hitFrame = 0;
  }
  if (!plan.reduced && !plan.fast) {
    plan.beats = dedupeSfxBeats(plan.beats.sort(compareBeats));
    plan.sfx = sfxListOf(plan.beats);
    plan.hitSfx = [...new Set(plan.beats.filter((b) => b.channel === 'sfx' && b.at === plan.hitFrame && b.sfx).map((b) => b.sfx!))];
    plan.mode = 'full';
  }
}

function compareBeats(a: PlannedBeat, b: PlannedBeat): number {
  return a.at - b.at || BEAT_PRIORITY[a.channel] - BEAT_PRIORITY[b.channel];
}

function dedupeSfxBeats(beats: PlannedBeat[]): PlannedBeat[] {
  const seen = new Set<string>();
  const out: PlannedBeat[] = [];
  for (const beat of beats) {
    if (beat.channel === 'sfx' && beat.sfx) {
      const key = `${beat.at}|${beat.sfx}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(beat);
  }
  return out;
}

function sfxListOf(beats: readonly PlannedBeat[]): string[] {
  return dedupeConsecutive(
    beats
      .filter((b) => b.channel === 'sfx' && b.sfx)
      .sort((a, b) => a.at - b.at)
      .map((b) => b.sfx!),
  );
}

function dedupeConsecutive(ids: string[]): string[] {
  const out: string[] = [];
  for (const id of ids) {
    if (out[out.length - 1] !== id) out.push(id);
  }
  return out;
}

/**
 * 招式/技能主特效的锚点目标：
 * - 攻击/敌方技能/敌方普攻 → 目标；
 * - 自我增益/护法/治疗/复活/友方强化 → 施法者或指定友方（避免把队伍增益特效打到敌方身上）；
 * - 群体敌方技能 → 首个目标（其余目标由受击反应补齐）。
 */
function burstAnchorTarget(
  input: PerformanceInput,
  entry: EntryPresentationDef | null,
  action: string,
  events: readonly CombatEvent[],
): string | undefined {
  if (input.kind === 'party-action') {
    if (action === 'attack') return input.targetId ?? input.actorId;
    // 防御是自身姿态（护身光环落在施术者身上），不能锚到敌人。
    if (action === 'defend') return input.actorId;
    if (!entry) return input.targetId ?? input.actorId;
    // 形态招式共享形态条目（target=self），但伤害/控制类招式的爆发应锚到所选目标
    if (input.entryId?.startsWith('formskill:')) return input.targetId ?? input.actorId;
    switch (entry.target) {
      case 'self':
      case 'party':
      case 'lowest':
      case 'fallen':
      case 'none':
        return input.actorId;
      case 'ally':
        return entry.targetHolder ?? input.actorId;
      default: {
        const eventTarget = events.find((e) => (e.type === 'damage' || e.type === 'status') && e.targetId && e.targetId !== input.actorId)?.targetId;
        return input.targetId ?? eventTarget ?? input.actorId;
      }
    }
  }
  if (input.kind === 'enemy-skill' && entry) {
    if (entry.target === 'self' || entry.target === 'party') return input.actorId;
    return input.targetId ?? events.find((e) => e.targetId)?.targetId ?? input.actorId;
  }
  return input.targetId ?? input.actorId;
}

function basePlan(
  animator: AnimatorState,
  kind: PerformancePlan['kind'],
  action: string,
  actorId: string | null,
  config: AnimConfig,
): PerformancePlan {
  void config;
  return {
    id: `plan-${animator.completed + 1}-${kind}-${action}-${actorId ?? 'none'}`,
    kind,
    action,
    actorId,
    targetIds: [],
    entryId: null,
    entryName: null,
    element: 'neutral',
    combo: 0,
    tier: null,
    tierLabel: null,
    hitFrame: 0,
    duration: 0,
    mode: 'full',
    reduced: false,
    lowEnd: false,
    fast: false,
    fallback: false,
    beats: [],
    sfx: [],
    hitSfx: [],
    actorMotion: null,
    burstFx: null,
    signatureSfx: null,
    reactions: [],
    passiveCues: [],
    bossName: null,
  };
}

/**
 * 规划一次我方行动 / 敌方行动 / 敌方技能的表现时间轴。
 */
export function planPerformance(
  animator: AnimatorState,
  input: PerformanceInput,
  config: AnimConfig,
  presentation: CombatPresentationConfig,
): PerformancePlan {
  const profile = resolvePerformanceProfile(animator, config);
  const catalog = catalogFor(config, presentation);
  const actorTeam: 'party' | 'enemy' = input.kind === 'party-action' ? 'party' : 'enemy';
  const builder: Builder = {
    config,
    presentation,
    catalog,
    profile,
    input,
    units: input.units,
    beats: [],
    reactions: [],
    fallback: false,
    lastImpactAt: 0,
    otherRecoverEnd: 0,
    reactionMotionLast: new Map(),
    actorTeam,
    hpOps: [],
    qiOps: [],
    seenPassives: new Set(input.triggeredPassives ?? []),
    passiveCues: [],
  };
  const events = input.events;
  const blueprint = buildBlueprint(builder, events);
  const plan = basePlan(animator, input.kind === 'enemy-skill' || input.enemySkillName ? 'enemy-skill' : input.kind, blueprint.action, input.actorId, config);
  plan.entryId = input.entryId ?? null;
  plan.entryName = blueprint.entry?.name ?? input.entryName ?? null;
  plan.element = blueprint.element;
  plan.combo = input.combo;
  plan.tier = blueprint.tier?.tier ?? null;
  plan.tierLabel = blueprint.tier?.label ?? null;
  plan.fallback = blueprint.fallback;
  plan.bossName = null;

  const motion = resolveMotion(catalog, blueprint.motionId);
  if (motion.fallback) builder.fallback = true;
  const windupDur = Math.max(1, Math.round(blueprint.windupOverride ?? motion.preset.windup.duration));
  const strikeDur = Math.max(1, Math.round(motion.preset.strike.duration));
  const recoverDur = Math.max(1, Math.round(motion.preset.recover.duration));
  const hitFrame = windupDur;
  plan.actorMotion = motion.id;
  plan.burstFx = blueprint.burstFx ?? null;
  plan.signatureSfx = blueprint.burstSfx ?? null;

  const isPartyAction = input.kind === 'party-action';
  const actionKind = input.actionKind ?? 'attack';
  const failed = isPartyAction && !input.correct;
  const suppressBurst = failed && actionKind !== 'defend';
  const suppressDefendFx = actionKind === 'defend' && !input.correct;
  const burstTargetId = burstAnchorTarget(input, blueprint.entry, blueprint.action, events);

  // 起手
  if (blueprint.label) addLabel(builder, 0, input.actorId, blueprint.label);
  addMotion(builder, 0, input.actorId, motion.id, 'windup', windupDur);
  addSfx(builder, 0, blueprint.windupSfx, { actorId: input.actorId, source: 'action' });
  addFx(builder, 0, blueprint.windupFx, { actorId: input.actorId, source: 'action', intensity: 0.8 });

  // 命中帧：主角色的 strike 动作（失败也保留出手/落空动作）
  addMotion(builder, hitFrame, input.actorId, motion.id, 'strike', strikeDur);
  if (isPartyAction && !suppressBurst && !suppressDefendFx) {
    addFx(builder, hitFrame, blueprint.burstFx, { actorId: input.actorId, targetId: burstTargetId, source: 'action', intensity: blueprint.burstIntensity });
    addFx(builder, hitFrame, blueprint.burstFx2, { actorId: input.actorId, targetId: burstTargetId, source: 'action', intensity: blueprint.burstIntensity });
    addSfx(builder, hitFrame, blueprint.burstSfx, { actorId: input.actorId, targetId: burstTargetId, source: 'action' });
    addCamera(builder, hitFrame, blueprint.burstCamera ?? undefined, { actorId: input.actorId, targetId: burstTargetId, source: 'action' });
    for (const extra of blueprint.extraHitSfx ?? []) addSfx(builder, hitFrame, extra, { actorId: input.actorId, source: 'action' });
  }
  if (!isPartyAction) {
    // 敌方行动即使被格挡/闪避也先演出攻击；命中帧同步由后续反应 beat 触发。
    addFx(builder, hitFrame, blueprint.burstFx, { actorId: input.actorId, targetId: burstTargetId, source: 'action', intensity: blueprint.burstIntensity });
    addFx(builder, hitFrame, blueprint.burstFx2, { actorId: input.actorId, targetId: burstTargetId, source: 'action' });
    addSfx(builder, hitFrame, blueprint.burstSfx, { actorId: input.actorId, targetId: burstTargetId, source: 'action' });
    addCamera(builder, hitFrame, blueprint.burstCamera ?? 'hit', { actorId: input.actorId, targetId: burstTargetId, source: 'action' });
    for (const extra of blueprint.extraHitSfx ?? []) addSfx(builder, hitFrame, extra, { actorId: input.actorId, source: 'action' });
  }
  addSync(builder, hitFrame);

  // 防守判定的「跳过」是主动放弃，和答错区分：仍按规则全额受击，
  // 但额外给目标「放弃防守」标签与 miss 提示音；答错只保留受击反馈。
  if (!isPartyAction && input.skipped && !input.correct) {
    addLabel(builder, hitFrame, input.targetId ?? input.actorId, '放弃防守');
    addSfx(builder, hitFrame, 'combat2-miss', { targetId: input.targetId ?? undefined, source: 'action' });
  }

  // 事件 → 受击/状态反应
  const entry = blueprint.entry;
  const staggerMs = Math.max(30, Math.round(entry?.burst?.staggerMs ?? 90));
  const eventsList = [...events];
  const isCritical = eventsList.some((e) => e.type === 'critical') || (actionKind === 'attack' && input.combo >= 4);
  const perfectBlockedTargets = new Set(eventsList.filter((e) => e.type === 'blocked' && e.actorId).map((e) => e.actorId!));
  const partialBlockedTargets = new Set(eventsList.filter((e) => e.type === 'partial-block' && e.actorId).map((e) => e.actorId!));
  // V2.4.1 附加效果演出：仅 party-action 成功且未被格挡/闪避（与 entry 状态反应同条件）。
  const success = input.kind === 'party-action' ? input.correct : true;
  const blockedOrDodged =
    perfectBlockedTargets.size > 0 || eventsList.some((e) => e.type === 'info' && e.infoKind === 'dodge');
  const extraActive = isPartyAction && success && !suppressBurst && !blockedOrDodged;
  const extraCueList = (input.extraEffects ?? []).filter(
    (cue): cue is ExtraEffectCueInput => Boolean(cue) && typeof cue.kind === 'string',
  );
  const extraDamageCues = extraCueList.filter((cue) => cue.kind === 'damage');
  const counteredEvents = eventsList.filter((e) => e.type === 'countered');
  const counterTargets = new Map<string, { at: number; amount?: number; text: string; kind: ReactionKind; attackerId: string }>();
  for (const ev of counteredEvents) {
    if (!ev.targetId) continue;
    const attackerId = ev.actorId ?? input.actorId;
    const attackerTeam = teamOf(input, attackerId);
    const isPartyCounter = attackerTeam === 'party';
    const at = isPartyCounter ? hitFrame + 300 : hitFrame + 210;
    const kind: ReactionKind = isPartyCounter ? 'countered' : 'countered';
    const text = isPartyCounter ? `倒打一耙 -${ev.amount ?? 0}` : `反击 -${ev.amount ?? 0}`;
    counterTargets.set(ev.targetId, { at, amount: ev.amount, text, kind, attackerId });
  }
  for (const [targetId, counter] of counterTargets) {
    addCounterAttack(builder, counter.at, counter.attackerId, targetId, counter.amount, counter.text, counter.kind);
  }
  // 反击/倒打一耙造成的实际气血变化发生在延迟反应时刻（若带盾则记录事件实际扣血值）。
  for (const ev of eventsList) {
    if (ev.type !== 'damage' || !ev.targetId || ev.fromExtraEffect || !counterTargets.has(ev.targetId)) continue;
    if (ev.amount === undefined || ev.amount <= 0) continue;
    const counter = counterTargets.get(ev.targetId)!;
    builder.hpOps.push({ at: counter.at, targetId: ev.targetId, amount: ev.amount, kind: 'damage' });
    for (const trigger of ev.passiveTriggers ?? []) {
      addPassiveCue(builder, counter.at, trigger.entryId, trigger.holderId, 'event', {
        reason: trigger.reason,
        element: trigger.element,
      });
    }
  }

  const lastReactionAt = new Map<string, number>();
  const markReaction = (targetId: string, at: number): void => {
    lastReactionAt.set(targetId, Math.max(lastReactionAt.get(targetId) ?? 0, at));
  };

  // 伤害事件
  let distinctTargetIdx = 0;
  const firstTargetIdx = new Map<string, number>();
  const hitCount = new Map<string, number>();
  for (const ev of eventsList) {
    if (ev.type !== 'damage' || !ev.targetId) continue;
    const targetId = ev.targetId;
    if (ev.fromExtraEffect) continue; // V2.4.1：附加效果伤害由下方专用块演出（不占主命中时刻/反应）
    if (counterTargets.has(targetId)) continue;
    const targetTeam = teamOf(input, targetId);
    if (ev.cause === 'burn') continue; // 灼烧在下方延迟处理
    const isMainHit = targetTeam !== builder.actorTeam;
    let at = hitFrame;
    if (isMainHit) {
      if (!firstTargetIdx.has(targetId)) firstTargetIdx.set(targetId, distinctTargetIdx++);
      const count = hitCount.get(targetId) ?? 0;
      at = hitFrame + count * staggerMs + (firstTargetIdx.get(targetId) ?? 0) * 32;
      hitCount.set(targetId, count + 1);
    } else {
      at = hitFrame + 200;
    }
    if (ev.amount !== undefined && ev.amount > 0) {
      builder.hpOps.push({ at, targetId, amount: ev.amount, kind: 'damage' });
    }
    for (const trigger of ev.passiveTriggers ?? []) {
      addPassiveCue(builder, at, trigger.entryId, trigger.holderId, 'event', {
        reason: trigger.reason,
        element: trigger.element,
      });
    }
    let kind: ReactionKind = 'hit';
    // 优先级：完美格挡 → 格挡（防守成功）→ 护盾 → 反击/暴击/普通受击。
    // 带盾且防守正确时主反应为 partial-block，再叠加护盾副层（只加护盾特效/音效），
    // 这样与无盾格挡 / 带盾失败都能从动作、音效与飘字上区分。
    if (perfectBlockedTargets.has(targetId)) kind = 'perfect-block';
    else if (partialBlockedTargets.has(targetId)) kind = 'partial-block';
    else if (ev.shielded) kind = 'shield';
    else if (!isMainHit) kind = 'countered';
    else if (isCritical && actionKind === 'attack') kind = 'critical';
    if (kind === 'critical') addSfx(builder, at, 'combat-crit', { targetId, source: 'reaction' });
    const blockWithShield = kind === 'partial-block' && ev.shielded === true;
    addReaction(builder, at, targetId, kind, {
      amount: ev.amount,
      source: 'reaction',
      hurtSfx: kind === 'hit' || kind === 'critical',
      ...(blockWithShield ? { text: `格挡 -${ev.amount ?? 0} · 护盾` } : {}),
    });
    if (blockWithShield) addShieldSubLayer(builder, at, targetId);
    markReaction(targetId, at);
  }

  // 完美格挡（无伤害事件）
  for (const targetId of perfectBlockedTargets) {
    addReaction(builder, hitFrame, targetId, 'perfect-block', { source: 'reaction' });
    markReaction(targetId, hitFrame);
  }
  // 毫毛分身追加攻击：伤害走主受击反应，这里追加签名单元的弱化版（既有残影 fx，低强度，不新增配置条目）
  let cloneFollowUpIdx = 0;
  for (const ev of eventsList) {
    if (ev.type !== 'hit' || ev.cause !== 'skill' || ev.skillName !== '毫毛化身' || !ev.targetId) continue;
    const at = hitFrame + 120 + cloneFollowUpIdx * 60;
    addFx(builder, at, 'fx-dodge-afterimage', { actorId: ev.actorId ?? input.actorId, targetId: ev.targetId, source: 'action', intensity: 0.6 });
    addSfx(builder, at, 'combat2-whoosh', { actorId: ev.actorId ?? input.actorId, targetId: ev.targetId, source: 'action' });
    cloneFollowUpIdx += 1;
  }
  // 敌方“应对/防御”：攻击被格挡或完美格挡时，攻击者用自身种族模板的 guard 动作后撤/收招（仅表现，不改判定）。
  if (!isPartyAction && (perfectBlockedTargets.size > 0 || partialBlockedTargets.size > 0)) {
    const attackerUnit = builder.units[input.actorId] ?? { id: input.actorId, team: 'enemy' as const };
    const attackerView = actorViewFor(attackerUnit, config);
    const guardMotion = motionForAlias(attackerView, 'guard', config);
    if (guardMotion) {
      const gm = resolveMotion(catalog, guardMotion);
      if (gm.fallback) builder.fallback = true;
      addMotion(builder, hitFrame + 55, input.actorId, gm.id, 'strike', gm.preset.strike.duration, 'guard');
      builder.lastImpactAt = Math.max(builder.lastImpactAt, hitFrame + 55 + gm.preset.strike.duration);
    }
  }

  // 灼烧等持续伤害：延迟到主命中之后
  let burnIdx = 0;
  for (const ev of eventsList) {
    if (ev.type !== 'damage' || ev.cause !== 'burn' || ev.fromExtraEffect || !ev.targetId) continue;
    const at = input.kind === 'party-action' ? hitFrame + 320 + burnIdx * 140 : hitFrame + 380 + burnIdx * 140;
    if (ev.amount !== undefined && ev.amount > 0) {
      builder.hpOps.push({ at, targetId: ev.targetId, amount: ev.amount, kind: 'damage' });
    }
    for (const trigger of ev.passiveTriggers ?? []) {
      addPassiveCue(builder, at, trigger.entryId, trigger.holderId, 'event', {
        reason: trigger.reason,
        element: trigger.element,
      });
    }
    addReaction(builder, at, ev.targetId, 'burn', { amount: ev.amount, source: 'status' });
    markReaction(ev.targetId, at);
    burnIdx += 1;
  }

  // 治疗 / 复活 / 免死
  let healIdx = 0;
  for (const ev of eventsList) {
    if (ev.type !== 'heal' || !ev.targetId) continue;
    const revive = Boolean(ev.revive || ev.deathSave);
    const at = revive
      ? Math.max(hitFrame + (input.kind === 'party-action' ? 160 : 320), (lastReactionAt.get(ev.targetId) ?? hitFrame) + 120)
      : hitFrame + 86 + healIdx * 46;
    if (ev.amount !== undefined && ev.amount > 0) {
      builder.hpOps.push({ at, targetId: ev.targetId, amount: ev.amount, kind: 'heal' });
    }
    for (const trigger of ev.passiveTriggers ?? []) {
      addPassiveCue(builder, at, trigger.entryId, trigger.holderId, 'event', {
        reason: trigger.reason,
        element: trigger.element,
      });
    }
    addReaction(builder, at, ev.targetId, revive ? 'revive' : 'heal', { amount: ev.amount, source: revive ? 'status' : 'action' });
    markReaction(ev.targetId, at);
    if (!revive) healIdx += 1;
  }

  // V2.4.1 附加效果（伤害类）：events 中 fromExtraEffect 的伤害事件与主命中分开演出。
  // 时序：at = hitFrame + 220 + idx*130；at-20 显示「附加效果 · 火伤」cue；命中处播主题 FX/SFX + hit 反应；
  // markReaction 使后续 KO 排在附加伤害之后；hpOps 参与 sync 投影。无 extraEffects/事件时零影响。
  if (extraActive) {
    let extraDamageIdx = 0;
    let extraDamageCueIdx = 0;
    for (const ev of eventsList) {
      if (ev.type !== 'damage' || !ev.fromExtraEffect || !ev.targetId) continue;
      const targetId = ev.targetId;
      const at = hitFrame + 220 + extraDamageIdx * 130;
      const cue = extraDamageCues[extraDamageCueIdx];
      if (cue) extraDamageCueIdx += 1;
      if (cue) addExtraCueBeat(builder, at - 20, input.actorId, targetId, cue, [targetId]);
      if (ev.amount !== undefined && ev.amount > 0) {
        builder.hpOps.push({ at, targetId, amount: ev.amount, kind: 'damage' });
      }
      for (const trigger of ev.passiveTriggers ?? []) {
        addPassiveCue(builder, at, trigger.entryId, trigger.holderId, 'event', {
          reason: trigger.reason,
          element: trigger.element,
        });
      }
      const extraElement = ev.element ?? cue?.element;
      const fireExtra = extraElement === 'fire';
      // 附加伤害的主题反馈：火伤优先灼烧火焰 FX/灼烧音；无该 FX 时回退命中火花；其它元素用命中火花/命中音。
      const extraFxId = fireExtra
        ? builder.catalog.fx['fx-burn-flames']
          ? 'fx-burn-flames'
          : 'fx-hit-spark'
        : 'fx-hit-spark';
      addFx(builder, at, extraFxId, { targetId, source: 'extra', reaction: 'hit' });
      addSfx(builder, at, fireExtra ? 'combat2-burn' : 'combat2-hit', { targetId, source: 'extra', reaction: 'hit' });
      // addReaction 自带受击动作/闪白/受击音/命中音/飘字/sync；显式 text 生成「附加火伤 -120」。
      addReaction(builder, at, targetId, 'hit', {
        amount: ev.amount,
        text: `附加${cue?.label ?? '伤害'} -${ev.amount ?? 0}`,
        source: 'reaction',
      });
      markReaction(targetId, at);
      extraDamageIdx += 1;
    }
  }

  // 阵亡 / 被擒：若目标之后还有复活/免死则跳过该次倒地（避免与复活叠播）；
  // 若先免死复活、随后又被灼烧等击杀，则后面的 ko 事件仍需正常播放倒地。
  for (let koIndex = 0; koIndex < eventsList.length; koIndex += 1) {
    const ev = eventsList[koIndex]!;
    if (ev.type !== 'ko' || !ev.targetId) continue;
    const targetId = ev.targetId;
    if (lastReviveIndexOf(eventsList, targetId) > koIndex) continue;
    const unit = builder.units[targetId];
    const targetTeam = teamOf(input, targetId);
    let kind: ReactionKind;
    if (targetTeam === 'enemy') kind = 'ko-enemy';
    else if (unit?.isCore) kind = 'captured';
    else kind = 'ko-party';
    const at = Math.max(hitFrame + 90, (lastReactionAt.get(targetId) ?? hitFrame) + 80);
    if (!builder.reactions.some((r) => r.targetId === targetId && (r.kind === 'ko-enemy' || r.kind === 'ko-party' || r.kind === 'captured'))) {
      addReaction(builder, at, targetId, kind, { amount: undefined, source: 'reaction', hurtSfx: false });
      markReaction(targetId, at);
    }
  }

  // 闪避 / 免疫 / 护法挡伤 / 防御姿态 / 信息
  for (const ev of eventsList) {
    if (ev.type === 'info') {
      if (ev.infoKind === 'dodge' && ev.targetId) {
        addReaction(builder, hitFrame, ev.targetId, 'dodge', { text: '闪避', source: 'reaction', hurtSfx: false });
        markReaction(ev.targetId, hitFrame);
      } else if (ev.infoKind === 'immune' && ev.targetId) {
        addReaction(builder, hitFrame, ev.targetId, 'immune', { text: ev.text ?? '免疫', source: 'reaction', hurtSfx: false });
        for (const trigger of ev.passiveTriggers ?? []) {
          addPassiveCue(builder, hitFrame, trigger.entryId, trigger.holderId, 'event', {
            reason: trigger.reason,
            element: trigger.element,
          });
        }
        markReaction(ev.targetId, hitFrame);
      } else if (ev.infoKind === 'guard-intercept' && ev.actorId) {
        addPopup(builder, hitFrame, ev.actorId, ev.text ?? '护法挡伤', 'info', { actorId: ev.actorId, source: 'info' });
      } else if (ev.infoKind === 'form-enter' && ev.actorId) {
        // 入形：形态专属 fx/签名音（combat_presentation.forms）+ 形态名横幅
        const formEntry = ev.entryId ? presentation.forms?.[ev.entryId] : undefined;
        const enterFormId = ev.entryId?.startsWith('form-') ? ev.entryId.slice(5) : null;
        addLabel(
          builder,
          hitFrame + 30,
          ev.actorId,
          ev.text ?? formEntry?.name ?? '变化',
          enterFormId ? { unitId: ev.actorId, formId: enterFormId } : undefined,
        );
        addFx(builder, hitFrame + 30, formEntry?.burst?.fx, { targetId: ev.actorId, source: 'info', intensity: formEntry?.burst?.intensity ?? 1.1 });
        addFx(builder, hitFrame + 60, formEntry?.burst?.fx2, { targetId: ev.actorId, source: 'info' });
        addSfx(builder, hitFrame + 30, formEntry?.burst?.sfx, { targetId: ev.actorId, source: 'info' });
        builder.lastImpactAt = Math.max(builder.lastImpactAt, hitFrame + 120);
      } else if (ev.infoKind === 'form-exit' && ev.actorId) {
        // 收法/形态到期/替换/阵亡/被擒：轻量提示 + 恢复常身立绘；仅主动收法/自然到期播复原音
        const formEntry = ev.entryId ? presentation.forms?.[ev.entryId] : undefined;
        addLabel(builder, hitFrame + 30, ev.actorId, ev.text ?? '现出本相', { unitId: ev.actorId, formId: null });
        addPopup(builder, hitFrame + 30, ev.actorId, ev.text ?? '现出本相', 'info', { actorId: ev.actorId, source: 'info' });
        if ((ev.formExitReason === 'dismiss' || ev.formExitReason === 'expire') && formEntry?.formRevertSfx) {
          addSfx(builder, hitFrame + 30, formEntry.formRevertSfx, { targetId: ev.actorId, source: 'info' });
        }
      } else if (ev.infoKind === 'clone' && (ev.actorId ?? ev.targetId)) {
        // 毫毛分身出现/击散/消散：复用残影特效的轻量辨识（不新增配置条目）
        const anchor = (ev.actorId ?? ev.targetId)!;
        addPopup(builder, hitFrame + 40, anchor, ev.text ?? '毫毛分身', 'info', { actorId: ev.actorId, source: 'info' });
        addFx(builder, hitFrame + 40, 'fx-dodge-afterimage', { targetId: anchor, source: 'info', intensity: 0.8 });
      } else if (ev.infoKind === 'phase' && ev.targetId) {
        // Boss 阶段转换：阶段名横幅 + Boss 级镜头 + 金色闪光 + 台词浮字
        addLabel(builder, hitFrame + 60, ev.targetId, ev.skillName ? `「${ev.skillName}」` : (ev.text ?? '阶段转换'));
        addCamera(builder, hitFrame + 60, 'boss', { targetId: ev.targetId, source: 'info' });
        addFlash(builder, hitFrame + 60, ev.targetId, '0xffd76b');
        addPopup(builder, hitFrame + 90, ev.targetId, ev.text ?? ev.skillName ?? '阶段转换', 'info', { source: 'info' });
        builder.lastImpactAt = Math.max(builder.lastImpactAt, hitFrame + 160);
      } else if (ev.infoKind === 'resist' && ev.targetId) {
        // 控制抗性：映射 immune 反应（文案用引擎提供的抗性提示）
        addReaction(builder, hitFrame + 40, ev.targetId, 'immune', { text: ev.text ?? '抗性', source: 'info', hurtSfx: false });
        markReaction(ev.targetId, hitFrame + 40);
      } else if (ev.infoKind === 'capture' && (ev.targetId ?? ev.actorId)) {
        addPopup(builder, hitFrame + 40, ev.targetId ?? ev.actorId, ev.text ?? '擒获', 'info', { actorId: ev.actorId, source: 'info' });
      } else if (
        (ev.actorId || ev.targetId) &&
        ev.text &&
        !/第 \d+ 回合/.test(ev.text) &&
        !(isPartyAction && actionKind === 'defend' && !input.correct && ev.actorId === input.actorId)
      ) {
        // 我方主动防御失败由下方统一的「防御失败」popup 负责，避免同刻叠两条文案。
        addPopup(builder, hitFrame, ev.targetId ?? ev.actorId, ev.text, 'info', { actorId: ev.actorId, source: 'info' });
      }
    } else if (ev.type === 'defending' && ev.actorId) {
      addPopup(builder, hitFrame, ev.actorId, ev.text ?? '防御姿态', 'status', { actorId: ev.actorId, source: 'action' });
    } else if (ev.type === 'miss') {
      if (isPartyAction) {
        const text = ev.text?.includes('落空') ? '落空' : ev.text?.includes('中断') ? '神通被打断' : ev.text ?? '落空';
        addReaction(builder, hitFrame, input.actorId, 'miss', { text, source: 'action', hurtSfx: false });
        markReaction(input.actorId, hitFrame);
        // 敌方“应对”：我方落空/被打断时，目标侧身闪避（使用其种族模板 dodge 动作；仅表现，不改判定）。
        const evadeId = ev.targetId && builder.units[ev.targetId]?.team === 'enemy'
          ? ev.targetId
          : input.targetId && builder.units[input.targetId]?.team === 'enemy'
            ? input.targetId
            : null;
        if (evadeId) {
          addReaction(builder, hitFrame + 40, evadeId, 'dodge', { text: '闪避', source: 'reaction', hurtSfx: false });
          markReaction(evadeId, hitFrame + 40);
        }
      }
    } else if (ev.type === 'status') {
      // 回合开始被定身而跳过行动（属于敌方舞台提示，不是命中伤害）
      if (ev.targetId && builder.units[ev.targetId]?.team === builder.actorTeam && !ev.skillName) {
        const at = 20;
        addReaction(builder, at, ev.targetId, 'stun', { text: ev.text ?? '定身', source: 'status', hurtSfx: false });
        markReaction(ev.targetId, at);
      }
    }
  }

  // 条目的附加状态（控制/增益/减益/护盾/护法/反击/变化等）
  if (entry && entry.statuses && success && !blockedOrDodged && !suppressBurst) {
    let statusIdx = 0;
    for (const status of entry.statuses) {
      // 治疗/复活由 heal 事件驱动（含数值与目标），避免与映射重复叠加。
      if (status === 'heal' || status === 'revive') continue;
      const kind = REACTION_KINDS.includes(status as ReactionKind) ? (status as ReactionKind) : null;
      if (!kind) continue;
      const mode = entry.statusTargets?.[status] ?? entry.target;
      const targets = resolveEntryTargets(builder, mode, entry, eventsList);
      for (const targetId of targets) {
        const at = hitFrame + 80 + statusIdx * 42;
        const existing = builder.reactions.some((r) => r.targetId === targetId && r.kind === kind && Math.abs(r.at - at) < 90);
        if (existing) continue;
        // V2.4.1：增强状态反应飘字（只改文案与图标，反应 kind/目标/时刻不变）：
        // - 附加效果 cue 的 popupText 优先（如 灼烧 12/回合、护法 2 回合）；
        // - 主效果状态用场景传入的 statusPopups（如 定身 2 回合、护盾 1 回合）；
        // - 两者都没有时沿用旧默认飘字（不传 statusPopups 的旧调用方计划完全不变）。
        const popupCue = extraCueList.find(
          (cue) => cue.kind !== 'damage' && cue.status === status && Boolean(cue.popupText),
        );
        const popupText = popupCue?.popupText ?? input.statusPopups?.[status];
        addReaction(builder, at, targetId, kind, {
          source: 'status',
          hurtSfx: false,
          ...(popupText ? { text: popupText } : {}),
        });
        markReaction(targetId, at);
      }
      statusIdx += 1;
    }
  }

  // V2.4.1 附加效果（状态/非伤害类）：按 extraEffects 顺序跳过伤害 cue，在主命中后依次显示
  // 「附加效果 · 标签」（at = hitFrame + 64 + idx*90）；目标与 entry 状态反应同源解析。
  if (extraActive && extraCueList.length > 0) {
    let extraLabelIdx = 0;
    for (const cue of extraCueList) {
      if (cue.kind === 'damage') continue;
      const mode = cue.status ? entry?.statusTargets?.[cue.status] ?? cue.target : cue.target;
      const targets = resolveEntryTargets(builder, mode, entry, eventsList);
      const at = hitFrame + 64 + extraLabelIdx * 90;
      addExtraCueBeat(builder, at, input.actorId, targets[0] ?? input.actorId, cue, targets);
      extraLabelIdx += 1;
    }
  }

  // 防守失败 / 技能失败等 popup 兜底（事件已覆盖 miss/defending）
  if (isPartyAction && actionKind === 'defend' && !input.correct) {
    const text = eventsList.find((e) => e.type === 'info' && e.actorId === input.actorId)?.text ?? '防御失败';
    addPopup(builder, hitFrame, input.actorId, text.replace(/^.*?防御失败.*$/, '防御失败'), 'miss', { source: 'action' });
  }

  // 气的投影：判定回复在命中帧显示；回合结束的回气（qi-regen）延后到演出结束对齐真实状态。
  for (const ev of eventsList) {
    if (ev.type !== 'qi' || ev.amount === undefined || ev.amount <= 0) continue;
    if (ev.passiveTriggers?.some((trigger) => trigger.reason === 'qi-regen')) continue;
    builder.qiOps.push({ at: hitFrame, amount: ev.amount });
  }

  // 被动 trigger：回气（九环锡杖）发生在回合结束，排在灼烧/免死之后；每场只提示首次真实生效。
  let qiCueIdx = 0;
  for (const ev of eventsList) {
    if (ev.type !== 'qi' || !(ev.passiveTriggers?.length)) continue;
    const at = Math.max(hitFrame + 460, builder.lastImpactAt + 80) + qiCueIdx * 140;
    let added = false;
    for (const trigger of ev.passiveTriggers) {
      if (
        addPassiveCue(builder, at, trigger.entryId, trigger.holderId, 'event', {
          reason: trigger.reason,
          element: trigger.element,
        })
      ) {
        added = true;
      }
    }
    if (added) qiCueIdx += 1;
  }

  // 静态身份展示（规则数值尚未接入的装备/被动）：仅在持有者首次行动（或首次紧箍咒）时展示一次，
  // 文案由场景给为「被动 · 名称」；不伪造已生效数值。
  if (isPartyAction && input.actionKind !== 'flee' && input.passiveCues?.length) {
    let staticIdx = 0;
    for (const cue of input.passiveCues) {
      if (cue.entryId === 'jingu-er') {
        // 紧箍儿联动只在首次施放「紧箍儿咒 / 定心真言」时展示（即使调用方误传也不会提前/错误播出）。
        // 紧箍已迁入技能（docs/22 §11），兼容旧的 divine 调用。
        if (!((input.actionKind === 'skill' || input.actionKind === 'divine') && input.entryId === 'jinguzhou')) continue;
      } else if (cue.holderId !== input.actorId) {
        continue;
      }
      const at = hitFrame + 40 + staticIdx * 280;
      if (addPassiveCue(builder, at, cue.entryId, cue.holderId, 'static', cue.label ? { label: cue.label } : {})) {
        staticIdx += 1;
      }
    }
  }

  // 收势与总时长
  const reactionRecoverEnd = finalizeReactionRecoveries(builder, hitFrame, strikeDur);
  let lastAt = builder.lastImpactAt;
  for (const beat of builder.beats) {
    if (beat === undefined) continue;
    lastAt = Math.max(lastAt, beat.at);
  }
  const recoveryStart = Math.max(hitFrame + strikeDur + 20, lastAt + 70, builder.otherRecoverEnd - recoverDur * 0.5);
  addMotion(builder, recoveryStart, input.actorId, motion.id, 'recover', recoverDur);
  let duration = Math.max(recoveryStart + recoverDur, builder.otherRecoverEnd, reactionRecoverEnd);

  // 汇总
  plan.duration = Math.round(duration);
  plan.targetIds = [...new Set([...builder.reactions.map((r) => r.targetId), ...resolveEntryTargets(builder, entry?.target, entry, eventsList)])];
  plan.reactions = builder.reactions.sort((a, b) => a.at - b.at);
  plan.passiveCues = builder.passiveCues.sort((a, b) => a.at - b.at);
  plan.fallback = plan.fallback || builder.fallback;
  plan.beats = dedupeSfxBeats(builder.beats.sort(compareBeats));
  plan.sfx = sfxListOf(plan.beats);
  plan.hitSfx = [...new Set(plan.beats.filter((b) => b.channel === 'sfx' && b.at === hitFrame && b.sfx).map((b) => b.sfx!))];
  plan.hitFrame = hitFrame;
  attachSyncViews(plan, builder);
  applyModeTransform(builder, plan, { windupDur, strikeDur, recoverDur });
  // 由 buildBlueprint 重新确认 id 中的 action
  plan.action = blueprint.action;
  plan.kind = input.kind === 'party-action' ? 'party-action' : input.enemySkillName ? 'enemy-skill' : 'enemy-action';
  return plan;
}

/**
 * 敌方回合结束/回合开始的事件演出（灼烧、免死、定身跳过、倒地等），不属于某次出招。
 */
export function planPhaseEvents(
  animator: AnimatorState,
  input: PhaseEventsInput,
  config: AnimConfig,
  presentation: CombatPresentationConfig,
): PerformancePlan | null {
  const profile = resolvePerformanceProfile(animator, config);
  const catalog = catalogFor(config, presentation);
  const events = input.events;
  const plan = basePlan(animator, 'phase-events', 'phase-events', null, config);
  const builder: Builder = {
    config,
    presentation,
    catalog,
    profile,
    input: {
      kind: 'enemy-action',
      actorId: '',
      correct: true,
      combo: 0,
      events,
      units: input.units,
      snapshot: input.snapshot,
    },
    units: input.units,
    beats: [],
    reactions: [],
    fallback: false,
    lastImpactAt: 0,
    otherRecoverEnd: 0,
    reactionMotionLast: new Map(),
    actorTeam: 'enemy',
    hpOps: [],
    qiOps: [],
    seenPassives: new Set(input.triggeredPassives ?? []),
    passiveCues: [],
  };
  let idx = 0;
  for (const ev of events) {
    if (ev.type === 'damage' && ev.cause === 'burn' && ev.targetId) {
      const at = 90 + idx * 150;
      if (ev.amount !== undefined && ev.amount > 0) {
        builder.hpOps.push({ at, targetId: ev.targetId, amount: ev.amount, kind: 'damage' });
      }
      for (const trigger of ev.passiveTriggers ?? []) {
        addPassiveCue(builder, at, trigger.entryId, trigger.holderId, 'event', {
          reason: trigger.reason,
          element: trigger.element,
        });
      }
      addReaction(builder, at, ev.targetId, 'burn', { amount: ev.amount, source: 'status' });
      idx += 1;
    } else if (ev.type === 'heal' && ev.targetId) {
      const revive = Boolean(ev.revive || ev.deathSave);
      const at = 90 + idx * 150;
      if (ev.amount !== undefined && ev.amount > 0) {
        builder.hpOps.push({ at, targetId: ev.targetId, amount: ev.amount, kind: 'heal' });
      }
      for (const trigger of ev.passiveTriggers ?? []) {
        addPassiveCue(builder, at, trigger.entryId, trigger.holderId, 'event', {
          reason: trigger.reason,
          element: trigger.element,
        });
      }
      addReaction(builder, at, ev.targetId, revive ? 'revive' : 'heal', { amount: ev.amount, source: 'status' });
      idx += 1;
    } else if (ev.type === 'qi' && ev.passiveTriggers?.length) {
      const at = 90 + idx * 150;
      for (const trigger of ev.passiveTriggers) {
        addPassiveCue(builder, at, trigger.entryId, trigger.holderId, 'event', {
          reason: trigger.reason,
          element: trigger.element,
        });
      }
      idx += 1;
    } else if (ev.type === 'info' && ev.infoKind && ev.text && (ev.actorId ?? ev.targetId)) {
      // 形态收放/分身消散/阶段/抗性/擒获（收法回常身、形态到期、KO 解除等场景事件）：
      // 只给横幅与信息浮字，不生成受击反应；普通回合提示（无 infoKind）仍不产出计划。
      const anchor = (ev.actorId ?? ev.targetId)!;
      const at = 60 + idx * 120;
      const formEntry = ev.entryId ? presentation.forms?.[ev.entryId] : undefined;
      const enterFormId = ev.infoKind === 'form-enter' && ev.entryId?.startsWith('form-') ? ev.entryId.slice(5) : null;
      if (ev.infoKind === 'form-enter' || ev.infoKind === 'form-exit' || ev.infoKind === 'phase') {
        addLabel(
          builder,
          at,
          anchor,
          ev.infoKind === 'phase' && ev.skillName ? `「${ev.skillName}」` : ev.text,
          ev.infoKind === 'form-enter' && enterFormId
            ? { unitId: anchor, formId: enterFormId }
            : ev.infoKind === 'form-exit'
              ? { unitId: anchor, formId: null }
              : undefined,
        );
      }
      if (ev.infoKind === 'form-enter' || ev.infoKind === 'clone') {
        addFx(builder, at, 'fx-dodge-afterimage', { targetId: anchor, source: 'info', intensity: 0.8 });
      }
      if (ev.infoKind === 'form-exit' && (ev.formExitReason === 'dismiss' || ev.formExitReason === 'expire') && formEntry?.formRevertSfx) {
        addSfx(builder, at, formEntry.formRevertSfx, { targetId: anchor, source: 'info' });
      }
      addPopup(builder, at, anchor, ev.text, 'info', { actorId: ev.actorId, source: 'info' });
      idx += 1;
    } else if (ev.type === 'status' && !ev.skillName && (ev.targetId || ev.actorId)) {
      // 回合阶段/行动让位时的定身、封禁：事件可能只有 actorId（自身无法行动）。
      // 定身 → stun 反应；封禁（兵器被收）→ seal 反应，均不造成伤害。
      const target = ev.targetId ?? ev.actorId!;
      const isSeal = /兵器被收|封禁/.test(ev.text ?? '');
      addReaction(builder, 40 + idx * 120, target, isSeal ? 'seal' : 'stun', {
        text: ev.text ?? (isSeal ? '封禁' : '定身'),
        source: 'status',
        hurtSfx: false,
      });
      idx += 1;
    }
  }
  for (let koIndex = 0; koIndex < events.length; koIndex += 1) {
    const ev = events[koIndex]!;
    if (ev.type !== 'ko' || !ev.targetId) continue;
    if (lastReviveIndexOf(events, ev.targetId) > koIndex) continue;
    const unit = input.units[ev.targetId];
    const kind: ReactionKind = unit?.team === 'enemy' ? 'ko-enemy' : unit?.isCore ? 'captured' : 'ko-party';
    addReaction(builder, 220 + idx * 100, ev.targetId, kind, { source: 'reaction', hurtSfx: false });
    idx += 1;
  }
  if (builder.reactions.length === 0 && builder.passiveCues.length === 0 && builder.beats.length === 0) return null;
  const end = finalizeReactionRecoveries(builder, 90, 120);
  builder.lastImpactAt = Math.max(builder.lastImpactAt, 90);
  plan.duration = Math.round(Math.max(end, builder.lastImpactAt + 260));
  plan.targetIds = [...new Set(builder.reactions.map((r) => r.targetId))];
  plan.reactions = builder.reactions.sort((a, b) => a.at - b.at);
  plan.passiveCues = builder.passiveCues.sort((a, b) => a.at - b.at);
  plan.fallback = builder.fallback;
  plan.beats = dedupeSfxBeats(builder.beats.sort(compareBeats));
  plan.sfx = sfxListOf(plan.beats);
  plan.hitFrame = 90;
  plan.hitSfx = [...new Set(plan.beats.filter((b) => b.channel === 'sfx' && b.at === 90 && b.sfx).map((b) => b.sfx!))];
  attachSyncViews(plan, builder);
  applyModeTransform(builder, plan, { windupDur: 90, strikeDur: 120, recoverDur: 120 });
  plan.kind = 'phase-events';
  plan.action = 'phase-events';
  return plan;
}

/**
 * Boss 入场演出（专属标题 + 入场特效/音效 + 咆哮 + 镜头）。
 */
export function planBossEntrance(
  animator: AnimatorState,
  bossName: string,
  actorId: string,
  units: Record<string, PlanUnit>,
  config: AnimConfig,
  presentation: CombatPresentationConfig,
): PerformancePlan | null {
  const def: BossEntranceDef | undefined = presentation.bosses?.[bossName];
  if (!def) return null;
  const profile = resolvePerformanceProfile(animator, config);
  const catalog = catalogFor(config, presentation);
  const unit: PlanUnit = units[actorId] ?? { id: actorId, team: 'enemy', isBoss: true, archetype: def.archetype };
  const view = actorViewFor({ ...unit, team: 'enemy', archetype: def.archetype }, config);
  const plan = basePlan(animator, 'boss-entrance', 'boss-entrance', actorId, config);
  plan.bossName = bossName;
  plan.entryName = def.name;
  const builder: Builder = {
    config,
    presentation,
    catalog,
    profile,
    input: { kind: 'enemy-action', actorId, correct: true, combo: 0, events: [], units },
    units,
    beats: [],
    reactions: [],
    fallback: false,
    lastImpactAt: 0,
    otherRecoverEnd: 0,
    reactionMotionLast: new Map(),
    actorTeam: 'enemy',
    hpOps: [],
    qiOps: [],
    seenPassives: new Set(),
    passiveCues: [],
  };
  const motionId = def.motion ?? view?.cast.motion ?? 'fallback';
  const motion = resolveMotion(catalog, motionId);
  if (motion.fallback) plan.fallback = true;
  const total = Math.max(360, Math.round(def.duration ?? 900));
  const hitFrame = Math.min(Math.round(total * 0.42), Math.max(180, motion.preset.windup.duration));
  const strikeDur = Math.min(motion.preset.strike.duration, Math.max(120, Math.round(total * 0.25)));
  const recoverDur = Math.max(120, total - hitFrame - strikeDur);
  addLabel(builder, 0, actorId, def.label ?? def.name ?? bossName);
  addMotion(builder, 0, actorId, motion.id, 'windup', hitFrame);
  addMotion(builder, hitFrame, actorId, motion.id, 'strike', strikeDur);
  addMotion(builder, hitFrame + strikeDur, actorId, motion.id, 'recover', recoverDur);
  if (!profile.reduced) {
    addFx(builder, Math.min(100, Math.round(hitFrame * 0.6)), def.fx, { actorId, source: 'action', intensity: 1.4 });
    addFx(builder, Math.min(140, Math.round(hitFrame * 0.8)), def.fx2, { actorId, source: 'action', intensity: 1.2 });
    addCamera(builder, Math.min(160, hitFrame), def.camera ?? 'boss', { actorId, source: 'action' });
  }
  addSfx(builder, Math.min(80, hitFrame), def.sfx, { actorId, source: 'action' });
  if (def.roarSfx) addSfx(builder, def.roarAt ?? hitFrame, def.roarSfx, { actorId, source: 'action' });
  addFlash(builder, hitFrame, actorId, '0xffe0a0');
  plan.duration = total;
  plan.hitFrame = hitFrame;
  plan.actorMotion = motion.id;
  plan.burstFx = def.fx;
  plan.beats = dedupeSfxBeats(builder.beats.sort(compareBeats));
  plan.sfx = sfxListOf(plan.beats);
  plan.hitSfx = [...new Set(plan.beats.filter((b) => b.channel === 'sfx' && b.at === hitFrame && b.sfx).map((b) => b.sfx!))];
  plan.reactions = [];
  applyModeTransform(builder, plan, { windupDur: hitFrame, strikeDur, recoverDur });
  plan.kind = 'boss-entrance';
  plan.action = 'boss-entrance';
  return plan;
}

/**
 * 战斗结束收束演出：胜利亮相 / 失败倒地+唐僧被擒；随后由场景显示结算面板。
 */
export function planEndSequence(
  animator: AnimatorState,
  input: EndSequenceInput,
  config: AnimConfig,
  presentation: CombatPresentationConfig,
): PerformancePlan {
  const profile = resolvePerformanceProfile(animator, config);
  const catalog = catalogFor(config, presentation);
  const units = input.units;
  const plan = basePlan(animator, 'end', input.outcome, null, config);
  const builder: Builder = {
    config,
    presentation,
    catalog,
    profile,
    input: { kind: 'enemy-action', actorId: '', correct: true, combo: 0, events: [], units },
    units,
    beats: [],
    reactions: [],
    fallback: false,
    lastImpactAt: 0,
    otherRecoverEnd: 0,
    reactionMotionLast: new Map(),
    actorTeam: 'party',
    hpOps: [],
    qiOps: [],
    seenPassives: new Set(),
    passiveCues: [],
  };
  const party = Object.values(units).filter((u) => u.team === 'party');
  if (input.outcome === 'victory') {
    addSfx(builder, 0, 'sys-victory', { source: 'end' });
    addCamera(builder, 80, 'crit', { source: 'end' });
    addFlash(builder, 80, party[0]?.id ?? '', '0xfff2c4');
    party.forEach((unit, index) => {
      const view = actorViewFor(unit, config);
      const victory = view?.victory ?? view?.cast;
      if (!victory) return;
      const motion = resolveMotion(catalog, victory.motion);
      const at = 60 + index * 90;
      addMotion(builder, at, unit.id, motion.id, 'strike', motion.preset.strike.duration, 'victory');
      addFx(builder, at, victory.fx, { actorId: unit.id, source: 'end', reaction: 'victory' });
      addFx(builder, at, victory.fx2, { actorId: unit.id, source: 'end', reaction: 'victory' });
      const recoverAt = at + motion.preset.strike.duration + 80;
      addMotion(builder, recoverAt, unit.id, motion.id, 'recover', motion.preset.recover.duration, 'victory');
      builder.otherRecoverEnd = Math.max(builder.otherRecoverEnd, recoverAt + motion.preset.recover.duration);
    });
  } else if (input.outcome === 'defeat') {
    addSfx(builder, 0, 'sys-fail', { source: 'end' });
    addCamera(builder, 80, 'boss', { source: 'end' });
    const tang = party.find((u) => u.isCore);
    party.forEach((unit, index) => {
      const at = unit.id === tang?.id ? 140 : 60 + index * 70;
      const kind: ReactionKind = unit.id === tang?.id ? 'captured' : 'ko-party';
      builder.reactions.push({ at, targetId: unit.id, kind });
      const view = actorViewFor(unit, config);
      const down = view?.down ?? view?.hurt;
      if (down) {
        const motion = resolveMotion(catalog, down.motion);
        addMotion(builder, at, unit.id, motion.id, 'strike', motion.preset.strike.duration, kind);
        builder.reactionMotionLast.set(unit.id, { at, motionId: motion.id, dead: true });
      }
      addFx(builder, at, kind === 'captured' ? 'fx-captured' : 'fx-down', { targetId: unit.id, source: 'end', reaction: kind });
      if (kind === 'captured') {
        addFx(builder, at + 60, 'fx-capture-ring', { targetId: unit.id, source: 'end', reaction: kind });
        addSfx(builder, at, 'combat2-captured', { targetId: unit.id, source: 'end', reaction: kind });
        addSfx(builder, at + 60, 'enemy-tang-alert', { targetId: unit.id, source: 'end', reaction: kind });
        addFlash(builder, at, unit.id, '0xffd0b0', kind);
        addPopup(builder, at, unit.id, '师父被擒', 'status', { reaction: kind, source: 'end' });
      } else {
        addSfx(builder, at, 'combat2-death-ally', { targetId: unit.id, source: 'end', reaction: kind });
        addFlash(builder, at, unit.id, '0xffffff', kind);
      }
      builder.lastImpactAt = Math.max(builder.lastImpactAt, at);
    });
  } else {
    addSfx(builder, 0, 'combat2-miss', { source: 'end' });
    party.slice(0, 1).forEach((unit) => addFlash(builder, 60, unit.id, '0xffffff'));
  }
  plan.targetIds = [...new Set(builder.reactions.map((r) => r.targetId))];
  plan.reactions = builder.reactions.sort((a, b) => a.at - b.at);
  plan.fallback = builder.fallback;
  const end = Math.max(builder.otherRecoverEnd, builder.lastImpactAt + 260, 520);
  plan.duration = Math.round(end);
  plan.beats = dedupeSfxBeats(builder.beats.sort(compareBeats));
  plan.sfx = sfxListOf(plan.beats);
  plan.hitFrame = 0;
  plan.hitSfx = [...new Set(plan.beats.filter((b) => b.channel === 'sfx' && b.at === 0 && b.sfx).map((b) => b.sfx!))];
  applyModeTransform(builder, plan, { windupDur: 0, strikeDur: 0, recoverDur: 0 });
  plan.kind = 'end';
  plan.action = input.outcome;
  return plan;
}

// ---------------------------------------------------------------------------
// 配置校验（Boot 拦截；单测可直接调用）
// ---------------------------------------------------------------------------

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function checkRef(
  map: Record<string, unknown> | undefined,
  id: unknown,
  where: string,
  fail: FailFn,
): void {
  if (typeof id !== 'string' || !id) fail(`${where} 必须是非空字符串`);
  if (!map || !map[id]) fail(`${where} 引用了未定义项：${String(id)}`);
}

function validateMotionMap(motions: Record<string, MotionPreset>, fail: FailFn): void {
  for (const [id, motion] of Object.entries(motions)) {
    if (!isObj(motion)) fail(`anims.motions.${id} 非法`);
    for (const phase of ['windup', 'strike', 'recover'] as const) {
      const key = motion[phase];
      if (!isObj(key)) fail(`anims.motions.${id}.${phase} 缺失`);
      if (!isNum(key.duration) || key.duration <= 0 || key.duration > 3000) {
        fail(`anims.motions.${id}.${phase}.duration 必须为 1–3000`);
      }
      for (const field of ['advance', 'lift', 'lean', 'scale', 'alpha'] as const) {
        if (key[field] !== undefined && !isNum(key[field])) fail(`anims.motions.${id}.${phase}.${field} 必须为数字`);
      }
    }
    if (motion.afterimages !== undefined && (!isNum(motion.afterimages) || motion.afterimages < 0 || motion.afterimages > 6)) {
      fail(`anims.motions.${id}.afterimages 必须为 0–6`);
    }
  }
}

function validateFxMap(fx: Record<string, FxPreset>, where: string, fail: FailFn): void {
  if (!isObj(fx)) fail(`${where} 缺失`);
  for (const [id, preset] of Object.entries(fx)) {
    if (!isObj(preset)) fail(`${where}.${id} 非法`);
    if (!FX_SHAPES.includes(preset.shape)) fail(`${where}.${id}.shape 非法：${String(preset.shape)}`);
    if (typeof preset.color !== 'string' || !preset.color.trim()) fail(`${where}.${id}.color 缺失`);
    for (const field of ['count', 'size', 'radius', 'duration', 'pixel', 'delay'] as const) {
      if (preset[field] !== undefined && (!isNum(preset[field]) || (preset[field] as number) < 0)) {
        fail(`${where}.${id}.${field} 必须为非负数字`);
      }
    }
    if (preset.blend !== undefined && !['ADD', 'SCREEN', 'NORMAL'].includes(preset.blend)) {
      fail(`${where}.${id}.blend 非法`);
    }
    if (preset.asset !== undefined && (typeof preset.asset !== 'string' || !preset.asset.trim())) {
      fail(`${where}.${id}.asset 必须为非空字符串`);
    }
  }
}

function validateActionProfile(
  profile: ActionProfile | undefined,
  where: string,
  ctx: { motions: Record<string, MotionPreset>; fx: Record<string, FxPreset>; cameras: Record<string, unknown>; knownSfx?: ReadonlySet<string> },
  fail: FailFn,
  requiredMotion = true,
): void {
  if (!isObj(profile)) fail(`${where} 缺失`);
  if (requiredMotion) checkRef(ctx.motions, profile.motion, `${where}.motion`, fail);
  else if (profile.motion !== undefined) checkRef(ctx.motions, profile.motion, `${where}.motion`, fail);
  for (const [field, map] of [['fx', ctx.fx], ['fx2', ctx.fx], ['camera', ctx.cameras]] as const) {
    const value = profile[field];
    if (value !== undefined && value !== null) checkRef(map, value, `${where}.${field}`, fail);
  }
  for (const field of ['sfx', 'sfx2', 'windupSfx'] as const) {
    const value = (profile as unknown as Record<string, unknown>)[field];
    if (value !== undefined && value !== null) {
      if (typeof value !== 'string') fail(`${where}.${field} 必须为字符串`);
      if (ctx.knownSfx && !ctx.knownSfx.has(value)) fail(`${where}.${field} 引用了未注册音效：${value}`);
    }
  }
}

export function validateAnimConfig(config: unknown, fail: FailFn, knownSfx?: ReadonlySet<string>): void {
  if (!isObj(config)) fail('anims 配置缺失');
  const raw = config as unknown as Partial<AnimConfig>;
  if (raw.version !== 2) fail('anims.version 必须为 2');
  const safe = raw.safeArea;
  if (!isObj(safe) || !isNum(safe.x) || !isNum(safe.y) || !isNum(safe.width) || !isNum(safe.height) || safe.width <= 0 || safe.height <= 0) {
    fail('anims.safeArea 非法');
  }
  if (!isObj(raw.camera) || !isNum(raw.camera.maxIntensity) || raw.camera.maxIntensity <= 0 || raw.camera.maxIntensity > 0.05) {
    fail('anims.camera.maxIntensity 必须为 (0, 0.05]');
  }
  if (!isObj(raw.camera.presets) || Object.keys(raw.camera.presets).length === 0) fail('anims.camera.presets 缺失');
  for (const [id, preset] of Object.entries(raw.camera.presets ?? {})) {
    if (!isObj(preset) || !isNum(preset.duration) || preset.duration <= 0 || !isNum(preset.intensity) || preset.intensity < 0) {
      fail(`anims.camera.presets.${id} 非法`);
    }
  }
  if (!isObj(raw.fastCombat) || typeof raw.fastCombat.skipAllSteps !== 'boolean' || !Array.isArray(raw.fastCombat.keepSfx)) {
    fail('anims.fastCombat 非法');
  }
  if (knownSfx) {
    for (const id of raw.fastCombat.keepSfx) {
      if (typeof id !== 'string' || !knownSfx.has(id)) fail(`anims.fastCombat.keepSfx 音频未注册：${String(id)}`);
    }
  }
  if (!isObj(raw.degrade) || !isObj(raw.degrade.reducedMotion) || !isObj(raw.degrade.lowEnd)) fail('anims.degrade 非法');
  const reduced = raw.degrade?.reducedMotion;
  if (!isObj(reduced) || !isNum(reduced.durationScale) || reduced.durationScale <= 0 || reduced.durationScale > 1) {
    fail('anims.degrade.reducedMotion.durationScale 必须为 (0,1]');
  }
  const low = raw.degrade?.lowEnd;
  if (!isObj(low) || !isNum(low.maxParticles) || low.maxParticles < 0 || !isObj(low.thresholds)) {
    fail('anims.degrade.lowEnd 非法');
  }
  if (!isNum(low.durationScale) || low.durationScale <= 0 || low.durationScale > 1) {
    fail('anims.degrade.lowEnd.durationScale 必须为 (0,1]');
  }
  if (typeof low.camera !== 'boolean' || typeof low.afterimages !== 'boolean') {
    fail('anims.degrade.lowEnd.camera/afterimages 必须为布尔值');
  }
  if (!isNum(low.ambientFactor) || low.ambientFactor < 0 || low.ambientFactor > 1) {
    fail('anims.degrade.lowEnd.ambientFactor 必须为 [0,1]');
  }
  if (!Array.isArray(raw.comboTiers) || raw.comboTiers.length < 4) fail('anims.comboTiers 至少 4 档');
  const tiers = (raw.comboTiers ?? []) as ComboTierDef[];
  for (let i = 1; i <= 4; i += 1) {
    if (!tiers.some((t) => t.tier === i && isNum(t.minCombo) && typeof t.label === 'string' && t.label)) {
      fail(`anims.comboTiers 缺少第 ${i} 档`);
    }
  }
  validateFxMap(raw.fx as Record<string, FxPreset>, 'anims.fx', fail);
  if (!isObj(raw.motions) || Object.keys(raw.motions).length === 0) fail('anims.motions 缺失');
  validateMotionMap(raw.motions as Record<string, MotionPreset>, fail);

  const fxMap = raw.fx as Record<string, FxPreset>;
  const motionMap = raw.motions as Record<string, MotionPreset>;
  const cameras = raw.camera?.presets ?? {};
  const ctx = { motions: motionMap, fx: fxMap, cameras: cameras as Record<string, unknown>, ...(knownSfx ? { knownSfx } : {}) };

  // actors.party
  if (!isObj(raw.actors) || !isObj(raw.actors.party) || !isObj(raw.actors.enemyArchetypes)) fail('anims.actors 非法');
  const party = raw.actors?.party ?? {};
  for (const id of PARTY_ACTOR_IDS) {
    if (!party[id]) fail(`anims.actors.party 缺少角色：${id}`);
  }
  const requiredActions = ['defend', 'cast', 'hurt', 'guard', 'dodge', 'victory', 'down', 'revive'] as const;
  for (const [id, actor] of Object.entries(party)) {
    if (!isObj(actor)) fail(`anims.actors.party.${id} 非法`);
    if (typeof actor.name !== 'string' || !actor.name) fail(`anims.actors.party.${id}.name 缺失`);
    if (typeof actor.weapon !== 'string' || !actor.weapon) fail(`anims.actors.party.${id}.weapon 缺失`);
    const idle = actor.idle;
    if (!isObj(idle) || !isNum(idle.bob) || !isNum(idle.period) || idle.period <= 0) fail(`anims.actors.party.${id}.idle 非法`);
    if (!isObj(actor.attacks)) fail(`anims.actors.party.${id}.attacks 缺失`);
    for (const key of ['1', '2', '3', '4'] as const) {
      const atk = actor.attacks?.[key];
      validateActionProfile(atk, `anims.actors.party.${id}.attacks.${key}`, ctx, fail, true);
      if (!atk?.fx || !atk?.sfx) fail(`anims.actors.party.${id}.attacks.${key} 必须含 fx/sfx`);
    }
    for (const action of requiredActions) {
      validateActionProfile(actor[action], `anims.actors.party.${id}.${action}`, ctx, fail, true);
    }
  }
  // 唯一性：我方每人动作 motion 不复用（保证角色间动作独立）
  const partyMotions = new Map<string, string>();
  for (const [id, actor] of Object.entries(party)) {
    for (const action of ['1', '2', '3', '4', ...requiredActions] as const) {
      const profile = action === '1' || action === '2' || action === '3' || action === '4'
        ? actor.attacks?.[action]
        : (actor as unknown as Record<string, ActionProfile>)[action];
      const motionId = profile?.motion;
      if (!motionId) continue;
      if (partyMotions.has(motionId)) fail(`anims.actors.party 动作 motion 复用：${id}.${action} 与 ${partyMotions.get(motionId)} 共用 ${motionId}`);
      partyMotions.set(motionId, `${id}.${action}`);
    }
  }

  // actors.enemyArchetypes
  const archetypes = raw.actors?.enemyArchetypes ?? {};
  for (const id of ENEMY_ARCHETYPES) {
    if (!archetypes[id]) fail(`anims.actors.enemyArchetypes 缺少种族：${id}`);
  }
  for (const [id, arch] of Object.entries(archetypes)) {
    if (!isObj(arch)) fail(`anims.actors.enemyArchetypes.${id} 非法`);
    for (const field of ['label', 'body', 'palette'] as const) {
      if (typeof arch[field] !== 'string' || !arch[field]) fail(`anims.actors.enemyArchetypes.${id}.${field} 缺失`);
    }
    const idle = arch.idle;
    if (!isObj(idle) || !isNum(idle.bob) || !isNum(idle.period) || idle.period <= 0) fail(`anims.actors.enemyArchetypes.${id}.idle 非法`);
    if (!Array.isArray(arch.attacks) || arch.attacks.length === 0) fail(`anims.actors.enemyArchetypes.${id}.attacks 至少 1 个`);
    arch.attacks.forEach((atk, index) => validateActionProfile(atk, `anims.actors.enemyArchetypes.${id}.attacks[${index}]`, ctx, fail, true));
    for (const action of ['cast', 'hurt', 'guard', 'dodge', 'death'] as const) {
      validateActionProfile(arch[action], `anims.actors.enemyArchetypes.${id}.${action}`, ctx, fail, true);
    }
  }

  // reactions：必须覆盖全部结果类型，且引用有效
  // 说明：reactions.motion 既可以是角色动作别名（hurt/guard/dodge/down/death/revive/cast/victory/attack/defend），
  // 也可以是 anims.motions 中的显式 motion id（时间轴按目标角色 profile 解析）。
  const REACTION_MOTION_ALIASES = ['hurt', 'guard', 'dodge', 'down', 'death', 'revive', 'cast', 'victory', 'attack', 'defend'];
  const reactions = raw.reactions ?? {};
  for (const kind of REACTION_KINDS) {
    const def = reactions[kind];
    if (!def) fail(`anims.reactions 缺少反应：${kind}`);
    if (typeof def.motion === 'string' && def.motion && !REACTION_MOTION_ALIASES.includes(def.motion) && !motionMap[def.motion]) {
      fail(`anims.reactions.${kind}.motion 引用了未定义动作：${def.motion}`);
    }
    validateActionProfile({ ...(def as unknown as ActionProfile), motion: undefined }, `anims.reactions.${kind}`, ctx, fail, false);
    for (const field of ['sfx', 'sfx2'] as const) {
      const value = def[field];
      if (value !== undefined && value !== null) {
        if (typeof value !== 'string') fail(`anims.reactions.${kind}.${field} 必须为字符串`);
        if (knownSfx && !knownSfx.has(value)) fail(`anims.reactions.${kind}.${field} 引用了未注册音效：${value}`);
      }
    }
  }

  // themes：8 主题齐全，ambientFx 有效
  if (!isObj(raw.themes)) fail('anims.themes 缺失');
  for (const theme of SCENE_THEMES) {
    const def = raw.themes?.[theme];
    if (!def) fail(`anims.themes 缺少场景主题：${theme}`);
    if (typeof def.label !== 'string' || !def.label) fail(`anims.themes.${theme}.label 缺失`);
    if (def.ambientFx !== undefined) checkRef(fxMap, def.ambientFx, `anims.themes.${theme}.ambientFx`, fail);
  }

  // 动作配置中不允许未知步骤/越界参数（保持旧版兼容语义）
  for (const [id, motion] of Object.entries(motionMap)) {
    for (const phase of ['windup', 'strike', 'recover'] as const) {
      const key = motion[phase];
      if (key.scale !== undefined && (key.scale <= 0 || key.scale > 3)) fail(`anims.motions.${id}.${phase}.scale 越界`);
      if (key.alpha !== undefined && (key.alpha < 0 || key.alpha > 1)) fail(`anims.motions.${id}.${phase}.alpha 越界`);
    }
  }
}

export interface PresentationExpectations {
  activeEntries: Record<string, 'skill' | 'treasure' | 'divine' | 'equipment'>;
  passiveEntries: Record<string, 'skill' | 'treasure' | 'divine' | 'equipment'>;
  enemySkills: readonly string[];
  bosses: readonly string[];
}

/** 从四体系/敌方源配置推导映射覆盖期望（Boot 校验与测试共用）。 */
export function derivePresentationExpectations(): PresentationExpectations {
  const activeEntries: PresentationExpectations['activeEntries'] = {};
  const passiveEntries: PresentationExpectations['passiveEntries'] = {};
  for (const s of (skillsRpgConfig as { skills: { id: string }[] }).skills) activeEntries[s.id] = 'skill';
  for (const t of (treasuresConfig as { treasures: { id: string }[] }).treasures) activeEntries[t.id] = 'treasure';
  for (const d of (divineArtsConfig as { divineArts: { id: string; mode: string }[] }).divineArts) {
    if (d.mode === 'active') activeEntries[d.id] = 'divine';
    else passiveEntries[d.id] = 'divine';
  }
  for (const e of (equipmentConfig as { equipment: { id: string; type: string; active?: unknown }[] }).equipment) {
    if (e.active) activeEntries[e.id] = 'equipment';
    else passiveEntries[e.id] = 'equipment';
  }
  const skillNames = new Set<string>();
  const bossNames = new Set<string>();
  const levels = (enemiesConfig as { levels: Record<string, { kind: string; foe: string; skills: { name: string }[] }> }).levels;
  for (const level of Object.values(levels)) {
    if (level.kind === 'boss') bossNames.add(level.foe);
    for (const skill of level.skills ?? []) skillNames.add(skill.name);
  }
  return {
    activeEntries,
    passiveEntries,
    enemySkills: [...skillNames],
    bosses: [...bossNames],
  };
}

function validateEntry(
  entry: EntryPresentationDef | undefined,
  where: string,
  expectedActive: boolean,
  fxCatalog: Record<string, FxPreset>,
  knownSfx: ReadonlySet<string> | undefined,
  fail: FailFn,
  cameras: Record<string, unknown>,
): void {
  if (!isObj(entry)) fail(`${where} 缺失`);
  if (typeof entry.name !== 'string' || !entry.name) fail(`${where}.name 缺失`);
  if (typeof entry.group !== 'string' || !entry.group) fail(`${where}.group 缺失`);
  if (typeof entry.active !== 'boolean') fail(`${where}.active 必须为布尔值`);
  if (!ELEMENT_KINDS.includes(entry.element)) fail(`${where}.element 非法：${String(entry.element)}`);
  const sfxOk = (id: unknown): boolean => typeof id === 'string' && (!knownSfx || knownSfx.has(id));
  if (entry.active !== expectedActive) fail(`${where}.active 与源配置不一致`);
  if (expectedActive) {
    if (!isObj(entry.burst)) fail(`${where}.burst 缺失（active 条目必须配置 windup/burst/recover）`);
    const burst = entry.burst as BurstDef;
    for (const phase of ['windup', 'recover'] as const) {
      if (!isObj(entry[phase])) fail(`${where}.${phase} 缺失（active 条目必须配置 windup/burst/recover）`);
    }
    for (const field of ['fx', 'fx2'] as const) {
      const value = field === 'fx' ? burst.fx : burst.fx2;
      if (value !== undefined) checkRef(fxCatalog, value, `${where}.burst.${field}`, fail);
    }
    if (!sfxOk(burst.sfx)) fail(`${where}.burst.sfx 未注册：${String(burst.sfx)}`);
    if (burst.camera !== undefined) checkRef(cameras, burst.camera, `${where}.burst.camera`, fail);
    if (burst.intensity !== undefined && (!isNum(burst.intensity) || burst.intensity <= 0 || burst.intensity > 3)) {
      fail(`${where}.burst.intensity 越界`);
    }
    if (burst.staggerMs !== undefined && (!isNum(burst.staggerMs) || burst.staggerMs < 20 || burst.staggerMs > 400)) {
      fail(`${where}.burst.staggerMs 越界`);
    }
    for (const phase of ['windup', 'recover'] as const) {
      const p = entry[phase];
      if (!p) continue;
      if (p.fx !== undefined) checkRef(fxCatalog, p.fx, `${where}.${phase}.fx`, fail);
      if (p.fx2 !== undefined) checkRef(fxCatalog, p.fx2, `${where}.${phase}.fx2`, fail);
      if (p.sfx !== undefined && !sfxOk(p.sfx)) fail(`${where}.${phase}.sfx 未注册：${String(p.sfx)}`);
      if (p.duration !== undefined && (!isNum(p.duration) || p.duration < 1 || p.duration > 1500)) fail(`${where}.${phase}.duration 越界`);
    }
    if (entry.target === undefined) fail(`${where}.target 缺失`);
    if (entry.statuses !== undefined) {
      if (!Array.isArray(entry.statuses)) fail(`${where}.statuses 必须为数组`);
      for (const status of entry.statuses) {
        if (!REACTION_KINDS.includes(status as ReactionKind)) fail(`${where}.statuses 含未知反应：${String(status)}`);
      }
    }
  } else {
    if (!isObj(entry.trigger)) fail(`${where}.trigger 缺失（passive 条目必须配置触发演出）`);
    const trigger = entry.trigger;
    if (!trigger || typeof trigger.on !== 'string' || !trigger.on) fail(`${where}.trigger.on 缺失`);
    if (trigger?.fx !== undefined) checkRef(fxCatalog, trigger.fx, `${where}.trigger.fx`, fail);
    if (trigger?.fx2 !== undefined) checkRef(fxCatalog, trigger.fx2, `${where}.trigger.fx2`, fail);
    if (trigger?.sfx !== undefined && !sfxOk(trigger.sfx)) fail(`${where}.trigger.sfx 未注册：${String(trigger.sfx)}`);
  }
}

export function validateCombatPresentation(
  config: unknown,
  animConfig: unknown,
  knownSfx: ReadonlySet<string> | undefined,
  fail: FailFn,
  expectations: PresentationExpectations = derivePresentationExpectations(),
): void {
  if (!isObj(config)) fail('combat_presentation 配置缺失');
  const raw = config as unknown as Partial<CombatPresentationConfig>;
  if (raw.version !== 1) fail('combat_presentation.version 必须为 1');
  if (!isObj(raw.fx)) fail('combat_presentation.fx 缺失');
  validateFxMap(raw.fx as Record<string, FxPreset>, 'combat_presentation.fx', fail);

  const anim = animConfig as AnimConfig;
  const animFx = anim?.fx ?? {};
  for (const id of Object.keys(raw.fx ?? {})) {
    if (animFx[id]) fail(`combat_presentation.fx 与 anims.fx 重复定义：${id}`);
  }
  const fxCatalog: Record<string, FxPreset> = { ...animFx, ...(raw.fx as Record<string, FxPreset>) };
  const cameras: Record<string, unknown> = anim?.camera?.presets ?? {};
  const entries = raw.entries ?? {};
  const enemySkills = raw.enemySkills ?? {};
  const bosses = raw.bosses ?? {};
  const formEntries = raw.forms ?? {};

  // 变化形态专用音效（formBasicSfx / formSkillSfx / formRevertSfx）：引用必须已注册，缺项由 animator 回退。
  for (const [id, entry] of Object.entries(formEntries)) {
    if (!isObj(entry)) fail(`combat_presentation.forms.${id} 非法`);
    for (const field of ['formBasicSfx', 'formRevertSfx'] as const) {
      const value = entry[field];
      if (value !== undefined && (typeof value !== 'string' || (knownSfx && !knownSfx.has(value)))) {
        fail(`combat_presentation.forms.${id}.${field} 未注册：${String(value)}`);
      }
    }
    if (entry.formSkillSfx !== undefined) {
      if (!Array.isArray(entry.formSkillSfx)) fail(`combat_presentation.forms.${id}.formSkillSfx 应为数组`);
      for (const [index, value] of entry.formSkillSfx.entries()) {
        if (typeof value !== 'string' || (knownSfx && !knownSfx.has(value))) {
          fail(`combat_presentation.forms.${id}.formSkillSfx[${index}] 未注册：${String(value)}`);
        }
      }
    }
  }

  // 条目覆盖（active/passive）
  for (const [id, group] of Object.entries(expectations.activeEntries)) {
    const entry = entries[id];
    validateEntry(entry, `combat_presentation.entries.${id}`, true, fxCatalog, knownSfx, fail, cameras);
    if (entry && entry.group !== group) fail(`combat_presentation.entries.${id}.group 应为 ${group}，实际 ${entry.group}`);
  }
  for (const [id, group] of Object.entries(expectations.passiveEntries)) {
    const entry = entries[id];
    validateEntry(entry, `combat_presentation.entries.${id}`, false, fxCatalog, knownSfx, fail, cameras);
    if (entry && entry.group !== group) fail(`combat_presentation.entries.${id}.group 应为 ${group}，实际 ${entry.group}`);
  }
  for (const id of Object.keys(entries)) {
    if (!expectations.activeEntries[id] && !expectations.passiveEntries[id]) {
      fail(`combat_presentation.entries 含未知条目：${id}`);
    }
  }
  // 敌方技能覆盖
  for (const name of expectations.enemySkills) {
    const entry = enemySkills[name];
    validateEntry(entry, `combat_presentation.enemySkills.${name}`, true, fxCatalog, knownSfx, fail, cameras);
    if (entry && entry.group !== 'enemy-skill') fail(`combat_presentation.enemySkills.${name}.group 应为 enemy-skill`);
  }
  for (const name of Object.keys(enemySkills)) {
    if (!expectations.enemySkills.includes(name)) fail(`combat_presentation.enemySkills 含未知技能：${name}`);
  }
  // Boss 入场覆盖
  for (const name of expectations.bosses) {
    const boss = bosses[name];
    if (!isObj(boss)) fail(`combat_presentation.bosses 缺少 Boss：${name}`);
    if (boss.name !== name) fail(`combat_presentation.bosses.${name}.name 必须与 key 一致`);
    if (!ENEMY_ARCHETYPES.includes(boss.archetype)) fail(`combat_presentation.bosses.${name}.archetype 非法`);
    checkRef(fxCatalog, boss.fx, `combat_presentation.bosses.${name}.fx`, fail);
    if (boss.fx2 !== undefined) checkRef(fxCatalog, boss.fx2, `combat_presentation.bosses.${name}.fx2`, fail);
    if (boss.motion !== undefined) checkRef(anim?.motions ?? {}, boss.motion, `combat_presentation.bosses.${name}.motion`, fail);
    for (const field of ['sfx', 'roarSfx'] as const) {
      const id = boss[field];
      if (id === undefined) continue;
      if (typeof id !== 'string' || (knownSfx && !knownSfx.has(id))) fail(`combat_presentation.bosses.${name}.${field} 未注册：${String(id)}`);
    }
    if (boss.camera !== undefined) checkRef(cameras, boss.camera, `combat_presentation.bosses.${name}.camera`, fail);
    if (boss.duration !== undefined && (!isNum(boss.duration) || boss.duration < 300 || boss.duration > 2000)) {
      fail(`combat_presentation.bosses.${name}.duration 越界`);
    }
  }
  for (const name of Object.keys(bosses)) {
    if (!expectations.bosses.includes(name)) fail(`combat_presentation.bosses 含未知 Boss：${name}`);
  }

  // 每个 active 条目的签名音/专属 burst fx 必须唯一（禁止通用占位蒙混）
  const sigSfx = new Map<string, string>();
  const burstFx = new Map<string, string>();
  const activeList: [string, EntryPresentationDef][] = [
    ...Object.entries(entries).filter(([, e]) => e?.active),
    ...Object.entries(enemySkills).filter(([, e]) => e?.active),
  ];
  for (const [id, entry] of activeList) {
    const sfx = entry.burst?.sfx;
    if (typeof sfx !== 'string' || !sfx.startsWith('sig-')) fail(`active 条目 ${id} 的 burst.sfx 必须为签名音 sig-*，实际 ${String(sfx)}`);
    if (sigSfx.has(sfx)) fail(`active 条目 ${id} 与 ${sigSfx.get(sfx)} 共用签名音 ${sfx}`);
    sigSfx.set(sfx, id);
    const fx = entry.burst?.fx;
    if (typeof fx !== 'string' || !fx) fail(`active 条目 ${id} 缺少专属 burst.fx`);
    if (burstFx.has(fx)) fail(`active 条目 ${id} 与 ${burstFx.get(fx)} 共用 burst.fx ${fx}`);
    burstFx.set(fx, id);
  }
  // 我方 active 的签名音必须与 entryId 对应（防止错配）
  for (const [id, entry] of Object.entries(entries)) {
    if (!entry?.active) continue;
    const expected = `sig-${id}`;
    if (entry.burst?.sfx !== expected) fail(`条目 ${id} 的签名音应为 ${expected}，实际 ${String(entry.burst?.sfx)}`);
  }
}

export function validateEnemyPresentation(
  config: unknown,
  enemyPresentation: { levels: Record<string, unknown> },
  animConfig: unknown,
  fail: FailFn,
): void {
  if (!isObj(config)) fail('enemy_presentation 配置缺失');
  const raw = config as unknown as Partial<EnemyPresentationConfig>;
  if (raw.version !== 1) fail('enemy_presentation.version 必须为 1');
  if (!isObj(raw.levels)) fail('enemy_presentation.levels 缺失');
  const anim = animConfig as AnimConfig;
  const archetypes = anim?.actors?.enemyArchetypes ?? {};
  const levels = raw.levels ?? {};
  const expected = Object.keys(enemyPresentation.levels);
  for (const nan of expected) {
    const entry = levels[nan];
    if (!isObj(entry)) fail(`enemy_presentation.levels 缺少第 ${nan} 难`);
    if (!ENEMY_ARCHETYPES.includes(entry.archetype)) fail(`enemy_presentation.levels.${nan}.archetype 非法`);
    if (!archetypes[entry.archetype]) fail(`enemy_presentation.levels.${nan}.archetype 在 anims 中不存在：${entry.archetype}`);
    if (!SCENE_THEMES.includes(entry.theme)) fail(`enemy_presentation.levels.${nan}.theme 非法`);
    if (!anim?.themes?.[entry.theme]) fail(`enemy_presentation.levels.${nan}.theme 在 anims.themes 中不存在：${entry.theme}`);
    if (entry.attackVariant !== undefined && entry.attackVariant !== 0 && entry.attackVariant !== 1) {
      fail(`enemy_presentation.levels.${nan}.attackVariant 必须为 0 或 1`);
    }
    const arch = archetypes[entry.archetype] as EnemyArchetypeDef | undefined;
    const variant = entry.attackVariant ?? 0;
    if (arch && !arch.attacks?.[variant]) fail(`enemy_presentation.levels.${nan}.attackVariant=${variant} 超出 ${entry.archetype}.attacks 范围`);
    if (entry.scale !== undefined && (!isNum(entry.scale) || entry.scale < 0.7 || entry.scale > 1.4)) {
      fail(`enemy_presentation.levels.${nan}.scale 越界`);
    }
    if (typeof entry.note !== 'string' || !entry.note) fail(`enemy_presentation.levels.${nan}.note 缺失`);
  }
  for (const nan of Object.keys(levels)) {
    if (!expected.includes(nan)) fail(`enemy_presentation.levels 含未知关卡：${nan}`);
  }
}
