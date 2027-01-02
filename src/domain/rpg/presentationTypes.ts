/**
 * 打斗表现体系（issue #1）共享数据类型：
 * - 纯数据 schema，供 config/anims.json、config/combat_presentation.json、
 *   config/enemy_presentation.json 校验、时间轴规划（animator.ts）与场景特效执行（ui/combatFx.ts）共用；
 * - 本文件只包含类型，不引入 Phaser 或任何运行时依赖，保证域层单测可直接引用。
 */

export type ElementKind = 'gold' | 'fire' | 'water' | 'wind' | 'dark' | 'wood' | 'spirit' | 'neutral';

export type PresentationMode = 'full' | 'reduced' | 'fast';

export type ComboTier = 1 | 2 | 3 | 4;

export type TargetMode = 'enemy' | 'all-enemies' | 'self' | 'party' | 'lowest' | 'ally' | 'fallen' | 'none';

/** 受击/状态反应类型（覆盖 issue 验收要求中的全部结果与状态）。 */
export type ReactionKind =
  | 'hit'
  | 'critical'
  | 'partial-block'
  | 'perfect-block'
  | 'dodge'
  | 'shield'
  | 'heal'
  | 'revive'
  | 'burn'
  | 'stun'
  | 'seal'
  | 'attackUp'
  | 'attackDown'
  | 'defenseUp'
  | 'guard'
  | 'counter'
  | 'ko-enemy'
  | 'ko-party'
  | 'captured'
  | 'miss'
  | 'countered'
  | 'immune'
  | 'buff'
  | 'debuff'
  | 'reveal'
  | 'purify'
  | 'victory'
  | 'defeat'
  | 'fled';

/**
 * 程序化像素特效的形状（全部由 ui/combatFx.ts 以硬边像素图元绘制，禁止写实粒子）。
 * 配置只能引用这些形状；未知形状会在 Boot 校验被拦截。
 */
export type FxShape =
  | 'slash-arc'
  | 'thrust-streak'
  | 'sweep-arc'
  | 'spin-ring'
  | 'smash'
  | 'impact-star'
  | 'ring-pulse'
  | 'flame'
  | 'water-wave'
  | 'wind-lines'
  | 'gold-cloud'
  | 'dark-mist'
  | 'seal-ring'
  | 'heal-plus'
  | 'shield-bubble'
  | 'revive-rays'
  | 'stun-stars'
  | 'burn-flames'
  | 'roots'
  | 'claw-rake'
  | 'feather-burst'
  | 'lightning'
  | 'orbs'
  | 'dissolve'
  | 'lotus'
  | 'eye'
  | 'bell'
  | 'bag'
  | 'mirror'
  | 'gourd'
  | 'rope'
  | 'fan'
  | 'staff'
  | 'rake'
  | 'crescent'
  | 'sigil'
  | 'flash'
  | 'dust'
  | 'sparkle'
  | 'aura'
  | 'pillar'
  | 'blade-storm'
  | 'barrier';

export const FX_SHAPES: readonly FxShape[] = [
  'slash-arc',
  'thrust-streak',
  'sweep-arc',
  'spin-ring',
  'smash',
  'impact-star',
  'ring-pulse',
  'flame',
  'water-wave',
  'wind-lines',
  'gold-cloud',
  'dark-mist',
  'seal-ring',
  'heal-plus',
  'shield-bubble',
  'revive-rays',
  'stun-stars',
  'burn-flames',
  'roots',
  'claw-rake',
  'feather-burst',
  'lightning',
  'orbs',
  'dissolve',
  'lotus',
  'eye',
  'bell',
  'bag',
  'mirror',
  'gourd',
  'rope',
  'fan',
  'staff',
  'rake',
  'crescent',
  'sigil',
  'flash',
  'dust',
  'sparkle',
  'aura',
  'pillar',
  'blade-storm',
  'barrier',
];

export const REACTION_KINDS: readonly ReactionKind[] = [
  'hit',
  'critical',
  'partial-block',
  'perfect-block',
  'dodge',
  'shield',
  'heal',
  'revive',
  'burn',
  'stun',
  'seal',
  'attackUp',
  'attackDown',
  'defenseUp',
  'guard',
  'counter',
  'ko-enemy',
  'ko-party',
  'captured',
  'miss',
  'countered',
  'immune',
  'buff',
  'debuff',
  'reveal',
  'purify',
  'victory',
  'defeat',
  'fled',
];

export const ELEMENT_KINDS: readonly ElementKind[] = [
  'gold',
  'fire',
  'water',
  'wind',
  'dark',
  'wood',
  'spirit',
  'neutral',
];

export const ENEMY_ARCHETYPES: readonly string[] = [
  'human',
  'demon',
  'beast',
  'dragon',
  'bird',
  'tree',
  'insect',
  'snake',
  'undead',
  'celestial',
  'spirit',
];

export const SCENE_THEMES: readonly string[] = [
  'ink',
  'river',
  'forest',
  'fire',
  'wind',
  'gold',
  'cloud',
  'spirit',
];

export interface FxPreset {
  /** 程序化像素特效形状 */
  shape: FxShape;
  /** 主色（"0xffd76b" 或 "#ffd76b" 均可） */
  color: string;
  color2?: string;
  color3?: string;
  /** 粒子/图元数量（低端机会被上限裁剪） */
  count?: number;
  /** 主图元尺寸（像素；会按 2 倍整数倍放大以保持像素质感） */
  size?: number;
  /** 覆盖范围半径 */
  radius?: number;
  /** 持续时间（毫秒） */
  duration?: number;
  blend?: 'ADD' | 'SCREEN' | 'NORMAL';
  /** sigil / seal-ring 等形状上显示的单字或短句 */
  glyph?: string;
  direction?: 'forward' | 'back' | 'up' | 'down' | 'out' | 'in';
  delay?: number;
  /** 像素块大小（默认 3） */
  pixel?: number;
  /** 可选：asset_map.fx 中的 key；素材存在时用独立素材图覆盖程序化形状 */
  asset?: string;
  /** 可选：未来动作帧/特效图集的说明标记 */
  note?: string;
}

export interface MotionKey {
  /** 沿面朝方向的水平位移（正数朝对手；我方朝右、敌方朝左） */
  advance?: number;
  /** 垂直位移（负数向上） */
  lift?: number;
  /** 身体倾斜角度（度） */
  lean?: number;
  /** 相对基础缩放 */
  scale?: number;
  /** 目标透明度（默认 1） */
  alpha?: number;
  duration: number;
  ease?: string;
}

export interface MotionPreset {
  windup: MotionKey;
  strike: MotionKey;
  recover: MotionKey;
  /** 残影数量（超高速重击类动作可选） */
  afterimages?: number;
}

export interface ActionProfile {
  motion?: string;
  fx?: string;
  fx2?: string;
  sfx?: string;
  windupSfx?: string;
  camera?: string;
  label?: string;
}

export interface AttackProfile extends ActionProfile {
  motion: string;
  fx: string;
  sfx: string;
}

export interface PartyActorDef {
  name: string;
  weapon: string;
  weaponSfx: string;
  idle: { bob: number; period: number; sway?: number; delay?: number };
  /** 连对段位 1→4 的普攻动作（直击→横扫→旋转重击→高连击强化） */
  attacks: Record<'1' | '2' | '3' | '4', AttackProfile>;
  defend: AttackProfile;
  cast: AttackProfile;
  hurt: AttackProfile;
  guard: AttackProfile;
  dodge: AttackProfile;
  victory: AttackProfile;
  down: AttackProfile;
  revive: AttackProfile;
}

export interface EnemyArchetypeDef {
  label: string;
  body: string;
  palette: string;
  idle: { bob: number; period: number; sway?: number; delay?: number };
  /** 普通攻击动作变体（按关卡分配 attackVariant 取用） */
  attacks: AttackProfile[];
  cast: AttackProfile;
  hurt: AttackProfile;
  guard: AttackProfile;
  dodge: AttackProfile;
  death: AttackProfile;
}

export interface ReactionDef {
  /** 动作别名：hurt/guard/dodge/down/death/revive/cast，或 anims.motions 中的显式 motion id */
  motion?: string;
  fx?: string;
  fx2?: string;
  sfx?: string;
  /** 第二层音效（如命中冲击 + 受击声；实际顺序由时间轴规划） */
  sfx2?: string;
  camera?: string;
  /** 闪白/染色（"0xffffff" / "#ffffff"） */
  flash?: string;
  popup?: 'damage' | 'heal' | 'crit' | 'miss' | 'block' | 'perfect' | 'dodge' | 'shield' | 'revive' | 'status';
  duration?: number;
}

export interface CameraPreset {
  duration: number;
  /** 震屏强度（0–1，运行时再被 camera.maxIntensity 钳制） */
  intensity: number;
}

export interface ComboTierDef {
  tier: ComboTier;
  minCombo: number;
  label: string;
  intensity: number;
}

export interface ThemeDef {
  label: string;
  mistTint: string;
  moteTint: string;
  ambientFx?: string;
  ambientCount?: number;
  /** 上下暗角色调（可选） */
  vignette?: string;
  note?: string;
}

export interface DegradeConfig {
  reducedMotion: {
    durationScale: number;
    minHitFrame: number;
    camera: boolean;
    ambient: boolean;
    keepFlash: boolean;
    keepPopup: boolean;
    keepSfx: boolean;
  };
  lowEnd: {
    maxParticles: number;
    camera: boolean;
    afterimages: boolean;
    ambientFactor: number;
    durationScale: number;
    thresholds: { maxHardwareConcurrency: number; maxDeviceMemory: number; saveData: boolean };
  };
}

export interface SafeArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnimConfig {
  version: number;
  note?: string;
  safeArea: SafeArea;
  camera: { maxIntensity: number; presets: Record<string, CameraPreset> };
  fastCombat: { skipAllSteps: boolean; keepSfx: string[] };
  degrade: Omit<DegradeConfig, 'fastCombat'>;
  comboTiers: ComboTierDef[];
  fx: Record<string, FxPreset>;
  motions: Record<string, MotionPreset>;
  actors: {
    party: Record<string, PartyActorDef>;
    enemyArchetypes: Record<string, EnemyArchetypeDef>;
  };
  reactions: Partial<Record<ReactionKind, ReactionDef>>;
  themes: Record<string, ThemeDef>;
}

export interface PhaseDef {
  motion?: string;
  fx?: string;
  fx2?: string;
  sfx?: string;
  duration?: number;
  label?: string;
}

export interface BurstDef {
  fx: string;
  fx2?: string;
  sfx: string;
  camera?: string;
  intensity?: number;
  /** 多段命中间隔（毫秒；默认 90） */
  staggerMs?: number;
  label?: string;
}

export interface EntryTriggerDef {
  on: string;
  fx?: string;
  fx2?: string;
  sfx?: string;
  label?: string;
}

export interface EntryPresentationDef {
  name: string;
  group: 'skill' | 'treasure' | 'divine' | 'equipment' | 'enemy-skill' | 'form';
  active: boolean;
  element: ElementKind;
  target?: TargetMode;
  targetHolder?: string;
  hits?: number;
  /** 附加状态（control/buff/debuff/guard/counter/purify/reveal 等）对应的反应类型 */
  statuses?: string[];
  /** 可选：按状态覆盖目标口径（如七十二变：purify→enemy、dodge→self；紧箍咒：attackUp→ally） */
  statusTargets?: Record<string, TargetMode>;
  windup?: PhaseDef;
  burst?: BurstDef;
  recover?: PhaseDef;
  trigger?: EntryTriggerDef;
  /** 变化形态（form-*）：形态普攻专用音；缺省回退入形签名 burst.sfx。 */
  formBasicSfx?: string;
  /** 变化形态（form-*）：各形态招式按 formSkills 顺序对应的专用音；缺项回退入形签名。 */
  formSkillSfx?: string[];
  /** 变化形态（form-*）：主动收法/自然到期的复原音；KO/被擒/替换形态不播。 */
  formRevertSfx?: string;
  note?: string;
}

export interface BossEntranceDef {
  name: string;
  archetype: string;
  motion?: string;
  fx: string;
  fx2?: string;
  sfx: string;
  roarSfx?: string;
  roarAt?: number;
  camera?: string;
  label?: string;
  duration?: number;
}

export interface CombatPresentationConfig {
  version: number;
  note?: string;
  fx: Record<string, FxPreset>;
  entries: Record<string, EntryPresentationDef>;
  /** 变化形态条目（form-<formId>，issue #4）：入形/形态普攻/形态招式共用 */
  forms?: Record<string, EntryPresentationDef>;
  enemySkills: Record<string, EntryPresentationDef>;
  bosses: Record<string, BossEntranceDef>;
}

export interface EnemyLevelPresentation {
  archetype: string;
  theme: string;
  attackVariant?: 0 | 1;
  scale?: number;
  note?: string;
}

export interface EnemyPresentationConfig {
  version: number;
  note?: string;
  levels: Record<string, EnemyLevelPresentation>;
}
