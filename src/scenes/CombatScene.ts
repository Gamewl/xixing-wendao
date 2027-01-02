import Phaser from 'phaser';
import {
  patchDebug,
  resetDebugScene,
  type DebugButton,
  type DebugCombat,
  type DebugCombatExtraCue,
  type DebugCombatOption,
  type DebugCombatPopup,
  type DebugCombatQuestion,
  type DebugCombatUnit,
  type DebugTreasureDrop,
  type Rect,
} from '../app/debug';
import { runtime } from '../app/runtime';
import type { CombatData } from '../app/sceneData';
import {
  COMBAT_FORMS_CONFIG,
  DIFFICULTY_ORDER,
  ENEMIES_CONFIG,
  GAME_HEIGHT,
  GAME_WIDTH,
} from '../config/gameConfig';
import type { CombatFormDef, SkillCategory, SkillRpgDef, SkillTarget } from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import {
  applyEnemyStep,
  beginEnemyStep,
  computeEvaluation,
  createCombat,
  resolvePartyAction,
  type ActionKind,
  type CombatState,
  type UnitStats,
} from '../domain/rpg/combat';
import { partyUnitsForNan, teamLevelFromExp } from '../domain/rpg/team';
import {
  activeDivineArtsFor,
  activeItemsFor,
  activeSkillsFor,
  activeTreasures,
  getDivineArtEntries,
  getEquipmentEntries,
  getSkillEntries,
  getTreasureEntries,
  prepareParty,
} from '../domain/rpg/systems';
import { buildEnemyUnits, getEnemyConfig } from '../domain/rpg/enemies';
import { battleBackgroundKeysForNan } from '../domain/rpg/sceneMap';
import { createBattlePool, type BattleQuestionPool } from '../domain/rpg/questionPools';
import { tagForActionKind } from '../domain/rpg/actionTags';
import {
  beginPerformance,
  completePerformance,
  createCombatAnimator,
  planBossEntrance,
  planEndSequence,
  planPerformance,
  planPhaseEvents,
  resolveAfterimageCount,
  resolvePerformanceProfile,
  type AnimConfig,
  type AnimatorState,
  type CombatPresentationConfig,
  type EnemyPresentationConfig,
  type PerformanceInput,
  type PerformancePlan,
  type PerformanceSnapshot,
  type PassiveCueInput,
  type PlanUnit,
  type PlannedBeat,
  type PlannedSyncView,
} from '../domain/rpg/animator';
import type { EntryPresentationDef, FxPreset, ReactionKind, ThemeDef } from '../domain/rpg/presentationTypes';
import animsConfig from '../../config/anims.json';
import combatPresentationConfig from '../../config/combat_presentation.json';
import enemyPresentationConfig from '../../config/enemy_presentation.json';
import { applyCombatVictory, type SaveDataV4 } from '../domain/rpg/progress';
import { rollTreasureDrop } from '../domain/rpg/treasureDrop';
import { TREASURE_RARITY_META, treasureSourceLine } from '../domain/rpg/treasureMeta';
import { assetLookup, portraitUrlsForNames, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback } from '../services/assetLoader';
import { TEX } from '../ui/art';
import { createButton, drawCornerBrackets, drawDiamond, drawPanel, showToast, type ButtonHandle } from '../ui/components';
import { entryEffectChips, type EntryEffectChip } from '../ui/combatEffectChips';
import { createActionIcon, createEntryBadge, createStatusChip, createStatusGlyph } from '../ui/entryIcons';
import { rarityTone, statusIconMeta, type EntryIconSpec } from '../ui/entryIconMeta';
import { loadTreasureSpritesheets, treasureTextureKey } from '../ui/treasureCodex';
import { buildExtraEffectCues, type ExtraEffectCueInput } from '../domain/rpg/effectCues';
import { audio } from '../services/audio';
import {
  loadFxSettings,
  readRuntimePerformanceEnvironment,
  resolveEffectivePerformancePrefs,
  saveFxSettings,
} from '../services/fxSettings';
import {
  ensureCombatFxTextures,
  getCombatFxRuntimeStats,
  resetCombatFxRuntimeStats,
  spawnCombatFx,
} from '../ui/combatFx';
import { measureTextWidth, spaced, wrapTextByWidth } from '../ui/text';
import { choosePopupY, popupRectAt, type PopupRect } from '../ui/popupLayout';
import { COLORS, CSS, FONTS } from '../ui/theme';
import {
  QUESTION_ENEMY_ART_SCALE,
  QUESTION_PARTY_ART_SCALE,
  buildQuestionHeader,
  computeQuestionRosterDock,
  createQuestionPanel,
  defaultQuestionMeasure,
  type QuestionActionKind,
  type QuestionPanelHandle,
  type QuestionRosterSlot,
} from '../ui/questionPanel';

const ACTIONS: { kind: ActionKind; label: string }[] = [
  { kind: 'attack', label: '攻击' },
  { kind: 'skill', label: '技能' },
  { kind: 'artifact', label: '宝物' },
  { kind: 'divine', label: '神通' },
  { kind: 'item', label: '道具' },
  { kind: 'defend', label: '防御' },
  { kind: 'flee', label: '逃跑' },
];
const ACTION_LABELS: Record<ActionKind, string> = {
  attack: '攻击',
  skill: '技能',
  artifact: '宝物',
  divine: '神通',
  item: '道具',
  defend: '防御',
  flee: '逃跑',
};
/** 未携带宝物时的轻提示（行动菜单底部 + 宝物置灰原因 + 键盘触发提示）。 */
const NO_TREASURE_HINT = '未携带宝物 · 可在图鉴 → 西游法宝录配置';
/** 题卷盖章/收卷反馈时长（180–240ms；减弱动效/快速战斗即时）。 */
const QUESTION_FEEDBACK_MS = 200;
const SYSTEM_KINDS: ActionKind[] = ['skill', 'artifact', 'divine', 'item'];
/**
 * 规则数值尚未接入的装备/被动：仅做「被动 · 名称」身份展示（不宣称未生效效果）。
 * 事件归因已真实生效的条目（避火诀/避水诀/铜头铁臂/水战被动/jingubang/jiuhuan-xizhang/jinlan-jiasha/dingfeng-dan）
 * 由 CombatEvent.passiveTriggers 驱动；jingu-er 在首次施放紧箍儿咒时展示。
 */
const STATIC_PASSIVE_ENTRIES = new Set([
  'jindou-yun',
  'huoyan-jinjing',
  'jiuchi-dingpa',
  'xiangyao-baozhang',
  'suozi-huangjinjia',
  'fengchi-zijinguan',
  'ousi-buyunlv',
]);
const ANIMS = animsConfig as unknown as AnimConfig;
const PRESENTATION = combatPresentationConfig as unknown as CombatPresentationConfig;
const ENEMY_PRESENTATION = enemyPresentationConfig as unknown as EnemyPresentationConfig;
const FX_CATALOG: Record<string, FxPreset> = { ...ANIMS.fx, ...PRESENTATION.fx };
const FORM_ART_IDS = COMBAT_FORMS_CONFIG.forms.map((form) => form.id);
const formSpriteTextureKey = (formId: string): string => `combat-form-${formId}`;
const formIconTextureKey = (formId: string): string => `form-icon-${formId}`;
function parseColorValue(color: string | undefined, fallback: number): number {
  if (!color) return fallback;
  const normalized = color.trim().replace(/^#/, '').replace(/^0x/i, '');
  const value = Number.parseInt(normalized, 16);
  return Number.isFinite(value) ? value : fallback;
}

function aliveIdsOf(units: Record<string, PlanUnit>, team: 'party' | 'enemy'): string[] {
  return Object.values(units)
    .filter((u) => u.team === team && u.alive !== false)
    .map((u) => u.id);
}


const POPUP_COLORS: Record<string, string> = {
  damage: '#ffb199',
  crit: '#ffd24a',
  heal: '#8ff2c8',
  block: '#9fe7f5',
  perfect: '#d8fff4',
  dodge: '#bfe8ff',
  shield: '#8fc7ff',
  revive: '#ffe08a',
  status: '#ffe2a0',
  miss: '#c9d3dd',
  info: '#cfe3f2',
};

/** V2.4.1：状态类反应飘字需要加状态小图标（与持久状态徽章一致的图标字）。 */
const STATUS_POPUP_ICON_KEYS = new Set([
  'burn', 'stun', 'guard', 'shield', 'counter', 'attackDown', 'attackUp', 'defenseUp', 'dodge', 'sealed',
]);
/** 条目主效果/附加效果的结构（只取 effectCues 需要的字段）。 */
type EffectSpecLike = NonNullable<Parameters<typeof buildExtraEffectCues>[0]>[number];

interface UnitView {
  unit: UnitStats;
  container: Phaser.GameObjects.Container;
  /** 名字牌/血条/选中环叠加层（depth 340）：始终高于打斗特效，保证特效不遮挡血条与名字。 */
  ui: Phaser.GameObjects.Container;
  /** 抠图立绘（透明底，素材缺失时为 null → 显示名字牌剪影） */
  art: Phaser.GameObjects.Image | null;
  /** 素材缺失时的名字牌剪影 */
  fallback: Phaser.GameObjects.Container;
  artBaseY: number;
  artHeight: number;
  hpBar: Phaser.GameObjects.Graphics;
  hpText: Phaser.GameObjects.Text;
  /** 状态徽标行（灼/毒/盲/定/封/擒/盾/避 + 形态/分身；血条下方小字） */
  badges: Phaser.GameObjects.Text;
  frame: Phaser.GameObjects.Graphics;
  /** V2.4.1：持久状态徽章行（图标字 + 剩余回合；位于血条下方） */
  statusRow: Phaser.GameObjects.Container;
  idleTween?: Phaser.Tweens.Tween;
  idleSwayTween?: Phaser.Tweens.Tween;
  /** 常身立绘纹理 key（形态换图/收形回收时回退用） */
  baseTextureKey: string | null;
  /** 当前画面上实际显示的形态 id；null = 常身（缺图也回退常身） */
  displayedFormId: string | null;
  /** 立绘基础缩放（动作缩放以它为基准） */
  baseScale: number;
  /** 该角色进行中的动作 tween，便于同一角色只保留一个主动作 */
  motionTweens: Phaser.Tweens.Tween[];
  baseX: number;
  baseY: number;
}

interface DebugPresentationPlan {
  id: string;
  kind: PerformancePlan['kind'];
  action: string;
  actorId: string | null;
  targetIds: string[];
  entryId: string | null;
  entryName: string | null;
  element: string;
  combo: number;
  tier: number | null;
  tierLabel: string | null;
  hitFrame: number;
  duration: number;
  mode: 'full' | 'reduced' | 'fast';
  reduced: boolean;
  lowEnd: boolean;
  fast: boolean;
  fallback: boolean;
  actorMotion: string | null;
  burstFx: string | null;
  signatureSfx: string | null;
  sfx: string[];
  hitSfx: string[];
  reactions: { at: number; targetId: string; kind: string; amount?: number }[];
  beats: {
    at: number;
    channel: string;
    actorId?: string;
    targetId?: string;
    motion?: string;
    phase?: string;
    fx?: string;
    sfx?: string;
    camera?: string;
    text?: string;
    tone?: string;
    reaction?: string;
    amount?: number;
    duration?: number;
    color?: string;
    source?: string;
  passiveEntryId?: string;
  passiveMode?: string;
  formChange?: { unitId: string; formId: string | null };
    view?: { hp: Record<string, number>; qi?: number; combo?: number; round?: number };
    /** V2.4.1：附加效果提示载荷（source='extra' 的 label beat） */
    extra?: { label: string; detail: string; icon: string; tone: string; kind: string; status?: string; targetIds: string[] };
  }[];
  passiveCues: { entryId: string; holderId: string; mode: string; label: string; at: number; reason?: string; element?: string }[];
  bossName: string | null;
}

interface QuestionUi {
  /** V2.4：固定单一题卷组件（选项/跳过/帮助/滚动/反馈全部在其内部） */
  panel: QuestionPanelHandle;
  options: { displayKey: string; text: string; isCorrect: boolean; rect: Rect }[];
  kind: 'action' | 'defense';
  questionId: string;
  stem: string;
  tag: string;
  /** 头部上下文，如「孙悟空 · 宝物 · 紫金红葫芦」「防守 · 红孩儿来袭」 */
  header: string;
  /** V2.4.1：头部条目图标（技能/宝物/神通/道具；攻击/防守为 null） */
  headerIcon: { kind: 'skill' | 'artifact' | 'divine' | 'item'; id: string; name?: string } | null;
  /** 作答后立即锁定（连点/键盘重复只结算一次） */
  locked: boolean;
  pending: { intent: { kind: ActionKind; actorId: string; targetId: string | null; entryId?: string; formId?: string | null }; correct?: undefined } | { defense: Parameters<typeof applyEnemyStep>[1] } | null;
}

/**
 * 横屏回合制战斗（v0.3.0）：
 * - 左我方队伍 / 右敌方；每行动以 1 题判定（答对命中/连对暴击/答错反击）；
 * - 敌方回合对被攻击者出「防守判定题」（可跳过）；
 * - 胜利写存档 v3（评价星级只影响奖励）；失败零写入；
 * - 表现与逻辑解耦：判定先行，动画 0.3–0.8s；快速战斗即时结算。
 */
export class CombatScene extends Phaser.Scene {
  private incoming: Partial<CombatData> = {};
  private save!: SaveDataV4;
  private state!: CombatState;
  private pool!: BattleQuestionPool;
  private levelName = '';
  private fastCombat = false;
  private bossName: string | null = null;
  private bossMechanic: { name: string; description: string; breakBy: string } | null = null;
  private ticker?: Phaser.GameObjects.Text;
  private tickerTween?: Phaser.Tweens.Tween;

  private unitViews = new Map<string, UnitView>();
  private qiBar!: Phaser.GameObjects.Graphics;
  private comboText!: Phaser.GameObjects.Text;
  private roundText!: Phaser.GameObjects.Text;
  private questionUi: QuestionUi | null = null;
  private questionTimer: Phaser.Time.TimerEvent | null = null;
  private actionButtons: ButtonHandle[] = [];
  private noTreasureHint: Phaser.GameObjects.Text | null = null;
  private rosterEntranceTweens: Phaser.Tweens.Tween[] = [];
  private rosterCompactTweens: Phaser.Tweens.Tween[] = [];
  /** 本场携带宝物槽位（含 null，与 save.treasures.loadout 对应，用于调试与槽位号） */
  private battleTreasureSlots: (string | null)[] = [null, null, null];
  private pendingStep: { enemyId: string; targetId: string } | null = null;
  private transitioning = false;
  private backButton!: ButtonHandle;
  private fastButton!: ButtonHandle;
  private skipButtonLabel = '跳过防守';
  private resultUi: { root: Phaser.GameObjects.Container; stars: number; outcome: 'victory' | 'defeat' } | null = null;
  private resultReward: ReturnType<typeof applyCombatVictory>['reward'] | null = null;
  /** V2.4：本场胜利掉落的新宝物（含补全后的来源行；失败/无掉落为 null） */
  private resultTreasure: DebugTreasureDrop | null = null;
  private resultTreasureVisual: {
    sprite: Phaser.GameObjects.Sprite | null;
    placeholder: Phaser.GameObjects.Container | null;
    timer: Phaser.Time.TimerEvent | null;
    textureKey: string | null;
    frames: number;
    fps: number;
    frameIndex: number;
  } | null = null;
  private fleeing = false;
  private menuUi: {
    root: Phaser.GameObjects.Container;
    kind: 'skill' | 'artifact' | 'divine' | 'item';
    title: string;
    rows: {
      id: string;
      label: string;
      enabled: boolean;
      rect: Rect;
      sub?: string;
      usesLeft?: number;
      maxUses?: number;
      slot?: number;
      /** V2.4.1：条目图标/效果标签（调试与渲染共用） */
      iconKind?: 'artifact' | 'skill' | 'divine' | 'item';
      iconGlyph?: string;
      iconUsesArt?: boolean;
      iconTone?: string;
      rarity?: string;
      effectChips?: { key: 'main' | 'extra'; text: string; tone: string }[];
      reason?: string | null;
      group?: string;
    }[];
    closeRect: Rect;
  } | null = null;
  /** 技能目标选择态（issue #4 §8.1）：合法目标高亮可点，Esc/点空白取消不耗资源 */
  private targetPickUi: {
    root: Phaser.GameObjects.Container;
    entryId: string;
    formId: string | null;
    legalTargetIds: string[];
  } | null = null;
  /** 变化形态选择面板（选技能后、答题前；取消不耗资源） */
  private formPickUi: {
    root: Phaser.GameObjects.Container;
    skillId: string;
    formIds: string[];
    /** 已挂到选择卡上的形态图标 id（加载完成后异步补齐；debug 可断言） */
    iconIds: string[];
  } | null = null;
  /** Boss 行 HUD（阶段名追加）与敌方技能预警文案 */
  private bossLineText: Phaser.GameObjects.Text | null = null;
  private enemySkillWarn: string | null = null;
  private animator!: AnimatorState;
  private playedEventCount = 0;
  private reducedMotion = false;
  private lowEnd = false;
  private levelTheme = 'ink';
  private enemyArchetype = 'demon';
  private enemyAttackVariant = 0;
  private enemyScale = 1;
  private isBossLevel = false;
  private motionButton!: ButtonHandle;
  private presentationBusy = false;
  private lastPlanDebug: DebugPresentationPlan | null = null;
  /** V2.4.1：本场已加载的宝物图标（序列帧）id；用于徽章真图/回退 */
  private treasureArtLoaded = new Set<string>();
  /** V2.4.1：当前屏幕上的「附加效果」提示卡（可能多条；带自动销毁计时） */
  private extraCueCards: { container: Phaser.GameObjects.Container; timer: Phaser.Time.TimerEvent | null }[] = [];
  private extraCueDebug: DebugCombatExtraCue | null = null;
  private extraCuesShown = 0;
  private extraCueSeq = 0;
  /** V2.4.1：每个单位上一次的状态徽章签名（避免重复重建/tween 抖动） */
  private statusBadgeSignatures = new Map<string, string>();
  /** V2.4.1：当前存活飘字（用于避让与 debug.popups；含初始矩形、文案与销毁时刻） */
  private activePopups: (DebugCombatPopup & PopupRect)[] = [];
  private failedFxWarned = new Set<string>();
  private sfxLog: string[] = [];
  private hitMarkers: { at: number; action: string; planId: string; sfx: string[] }[] = [];
  private finishing = false;
  private ambientEvent?: Phaser.Time.TimerEvent;
  private loadedFxAssets = new Set<string>();
  /** 场景内图片特效与音频预加载共用的串行队列（同一 Phaser Loader 不能并发叠批）。 */
  private assetQueue: Promise<void> = Promise.resolve();
  private fxRunToken = 0;
  private fxAssetsUsed = new Set<string>();
  private fxGlyphsUsed = new Set<string>();
  private lastFxAsset: string | null = null;
  private lastFxAssetMirrored = false;
  private lastFxAssetGlyph: string | null = null;
  private ambientRand = 20270101;
  /** 环境层（背景推近/雾带/金尘）tween 注册表：减弱动效/快速战斗时统一暂停，恢复后可继续。 */
  private ambientTweens: Phaser.Tweens.Tween[] = [];
  /** 背景异步加载代次：防止旧场景/旧候选在延迟后叠加到新背景上。 */
  private backdropToken = 0;
  /** 入场 tween 完成信号：Boss 入场与首次演出要等角色入场到位后再开始，避免抢 x/alpha。 */
  private rosterEntrance: { startedAt: number; doneAt: number | null; count: number; done: boolean } = {
    startedAt: 0, doneAt: null, count: 0, done: true,
  };
  private rosterEntrancePromise: Promise<void> | null = null;
  private resolveRosterEntrance: (() => void) | null = null;
  /** Boss 入场演出时序（调试/验收）。 */
  private bossEntrance: { planAt: number | null; startedAt: number | null; doneAt: number | null } = {
    planAt: null, startedAt: null, doneAt: null,
  };
  /** 最近一次 fx beat 实际触发时刻（用于验证 Boss 入场特效不会早于入场完成）。 */
  private lastFxTriggeredAt: number | null = null;
  /** 残影（afterimages）：active 幽灵图与延迟采样计时器。 */
  private afterimages: { image: Phaser.GameObjects.Image; actorId: string; motionId: string }[] = [];
  private afterimageTimers: { timer: Phaser.Time.TimerEvent; actorId: string }[] = [];
  private afterimageStats = { spawned: 0, lastMotion: null as string | null };
  /** 最近一次 sync 投影视图（调试与受击闪白收尾判定用）。 */
  private lastSyncView: PlannedSyncView | null = null;
  /** 延迟发布的事件文本：避免演出开始前就提前把终态/胜负写进滚动字幕。 */
  private pendingTicker: string | null = null;
  /** 本场已真实触发的被动条目（归因展示/调试用）。 */
  private passiveTriggered = new Set<string>();
  /** 被动提示条 slot 占用（避免同一时刻多条被动提示重叠）。 */
  private passiveCueSlots: boolean[] = [];
  /** 主题环境像素层的延迟启动器（减弱动效关闭后可恢复）。 */
  private ambientStarter: (() => void) | null = null;
  /** 场景内图片素材加载计数：音频预加载需等图片加载批次全部结束后再启动 Phaser Loader 音频批次。 */
  private pendingArtLoads = 0;
  private artIdleWaiters: (() => void)[] = [];

  constructor() {
    super('CombatScene');
  }

  init(data: Partial<CombatData>): void {
    this.incoming = data ?? {};
    this.unitViews.clear();
    this.questionUi = null;
    this.questionTimer = null;
    this.actionButtons = [];
    this.noTreasureHint = null;
    this.rosterEntranceTweens = [];
    this.rosterCompactTweens = [];
    this.battleTreasureSlots = [null, null, null];
    this.pendingStep = null;
    this.resultUi = null;
    this.resultReward = null;
    this.resultTreasure = null;
    this.resultTreasureVisual = null;
    this.transitioning = false;
    this.fleeing = false;
    this.fastCombat = false;
    this.menuUi = null;
    this.targetPickUi = null;
    this.formPickUi = null;
    this.bossLineText = null;
    this.enemySkillWarn = null;
    this.bossName = null;
    this.bossMechanic = null;
    this.ticker = undefined;
    this.tickerTween = undefined;
    this.playedEventCount = 0;
    this.presentationBusy = false;
    this.lastPlanDebug = null;
    this.treasureArtLoaded = new Set<string>();
    this.extraCueCards = [];
    this.extraCueDebug = null;
    this.extraCuesShown = 0;
    this.extraCueSeq = 0;
    this.statusBadgeSignatures = new Map<string, string>();
    this.activePopups = [];
    this.failedFxWarned = new Set<string>();
    this.sfxLog = [];
    this.hitMarkers = [];
    this.finishing = false;
    this.ambientEvent = undefined;
    this.loadedFxAssets = new Set<string>();
    this.assetQueue = Promise.resolve();
    this.fxRunToken += 1;
    this.fxAssetsUsed = new Set<string>();
    this.fxGlyphsUsed = new Set<string>();
    this.lastFxAsset = null;
    this.lastFxAssetMirrored = false;
    this.lastFxAssetGlyph = null;
    this.ambientRand = 20270101;
    this.ambientTweens = [];
    this.backdropToken += 1;
    this.rosterEntrance = { startedAt: 0, doneAt: null, count: 0, done: true };
    this.resolveRosterEntrance = null;
    this.rosterEntrancePromise = null;
    this.bossEntrance = { planAt: null, startedAt: null, doneAt: null };
    this.lastFxTriggeredAt = null;
    this.afterimages = [];
    this.afterimageTimers = [];
    this.afterimageStats = { spawned: 0, lastMotion: null };
    this.lastSyncView = null;
    this.pendingTicker = null;
    this.passiveTriggered = new Set<string>();
    this.passiveCueSlots = [];
    this.ambientStarter = null;
    this.pendingArtLoads = 0;
    this.artIdleWaiters = [];
    resetCombatFxRuntimeStats();
    this.levelTheme = 'ink';
    this.enemyArchetype = 'demon';
    this.enemyAttackVariant = 0;
    this.enemyScale = 1;
    this.isBossLevel = false;
  }

  create(): void {
    resetDebugScene('CombatScene', '问心破劫');
    this.cameras.main.setBackgroundColor('#06121f');
    const bank = runtime.bank;
    const store = runtime.saveStore;
    const { nan, difficulty } = this.incoming;
    if (!bank || !store || typeof nan !== 'number' || nan < 1 || nan > 81 || !DIFFICULTY_ORDER.includes(difficulty as Difficulty)) {
      this.showFatal('无法开始战斗：关卡或难度数据无效。');
      return;
    }
    this.save = store.loadV4();
    audio.attach(this);
    const level = bank.getLevel(nan);
    if (!level) {
      this.showFatal('关卡数据缺失。');
      return;
    }
    this.levelName = level.name;
    this.pool = createBattlePool(bank, nan, difficulty as Difficulty);
    // 关卡 → 种族模板 / 场景主题（config/enemy_presentation.json，81 关全覆盖）
    const presentation = ENEMY_PRESENTATION.levels[String(nan)];
    this.levelTheme = presentation?.theme && ANIMS.themes[presentation.theme] ? presentation.theme : 'ink';
    this.enemyArchetype = presentation?.archetype && ANIMS.actors.enemyArchetypes[presentation.archetype] ? presentation.archetype : 'demon';
    this.enemyAttackVariant = presentation?.attackVariant ?? 0;
    this.enemyScale = presentation?.scale ?? 1;
    const prefs = resolveEffectivePerformancePrefs(
      loadFxSettings(),
      readRuntimePerformanceEnvironment(),
      ANIMS.degrade.lowEnd.thresholds,
    );
    this.reducedMotion = prefs.reducedMotion;
    this.lowEnd = prefs.lowEnd;
    this.animator = createCombatAnimator({ fastCombat: this.fastCombat, reducedMotion: this.reducedMotion, lowEnd: this.lowEnd });
    const enemyLevel = Math.max(1, teamLevelFromExp(this.save.exp));
    const prepared = prepareParty(partyUnitsForNan(nan, enemyLevel), undefined, {
      loadout: this.save.treasures.loadout,
      owned: this.save.treasures.owned,
    });
    const enemies = buildEnemyUnits(nan, enemyLevel, difficulty as Difficulty);
    // 觔斗云 firstStrike：从被动归因找持有者；水战环境：本关敌将或带名招式含水系
    const firstStrikeHolderId = Object.entries(prepared.passiveSources).find(([, map]) => Boolean(map.firstStrike))?.[0];
    const levelConfig = getEnemyConfig(nan);
    const levelElement = levelConfig?.element ?? null;
    const hasWaterSkill = (levelConfig?.skills ?? []).some(
      (skill) => skill.element === 'water' && skill.source?.audit === 'approved',
    );
    this.state = createCombat({
      nan,
      difficulty: difficulty as Difficulty,
      party: prepared.units,
      enemies: enemies.units,
      // Boss 关拉长节奏：约 4.5 回合全对可击杀（普通关 3 回合）
      roundsFactor: enemies.isBoss ? 1.5 : 1,
      environment: levelElement === 'water' || hasWaterSkill ? 'water' : null,
      firstStrikeHolderId,
    });
    // V2.4：本场携带宝物与属性合计（由 prepareParty 规范化后注入；领域层兜底只认 state.treasureLoadout）
    this.state.treasureLoadout = [...prepared.treasureLoadout];
    this.state.treasureStats = { ...prepared.treasureStats };
    {
      const carried = new Set(prepared.treasureLoadout);
      const slots: (string | null)[] = [null, null, null];
      for (let i = 0; i < 3; i += 1) {
        const id = this.save.treasures.loadout[i] ?? null;
        slots[i] = id && carried.has(id) ? id : null;
      }
      this.battleTreasureSlots = slots;
    }
    this.state.deathSaveEntries = prepared.deathSaves;
    this.state.seeThrough = prepared.seeThrough;
    this.state.passiveLoadout = prepared.passiveLoadout;
    this.state.passiveSources = prepared.passiveSources;
    this.state.enemySkills = enemies.skills;
    // 变化形态定义表（issue #4：菜单/形态选择/表现共用同一份配置）
    this.state.formDefs = Object.fromEntries(COMBAT_FORMS_CONFIG.forms.map((form) => [form.id, form]));
    this.state.bossPhaseSpecs = enemies.phases;
    this.bossName = enemies.bossName;
    this.bossMechanic = enemies.mechanic;
    this.isBossLevel = enemies.isBoss;
    audio.playBgm(enemies.isBoss ? 'boss' : 'battle');

    ensureCombatFxTextures(this);
    this.buildBackdrop(nan);
    this.buildHud(nan, difficulty as Difficulty);
    this.buildRoster();
    this.buildActionMenu();
    this.preloadTreasureIcons();
    void this.warmFormArt();
    this.updateRoster();
    this.updateDebug();

    this.input.keyboard?.on('keydown', this.handleKeyDown, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off('keydown', this.handleKeyDown, this);
      this.destroyQuestionOnShutdown();
      this.clearResultTreasureVisuals();
      this.rosterEntranceTweens = [];
      this.rosterCompactTweens = [];
      this.actionButtons = [];
      this.ambientEvent?.remove(false);
      this.ambientEvent = undefined;
      this.ambientStarter = null;
      this.fxRunToken += 1;
      this.backdropToken += 1;
      this.finishRosterEntrance();
      this.releaseArtIdleWaiters();
      this.clearExtraCueCards();
      this.extraCueDebug = null;
      this.statusBadgeSignatures.clear();
      this.activePopups = [];
      this.pendingArtLoads = 0;
      this.pendingTicker = null;
      this.lastSyncView = null;
      this.clearAfterimages();
      this.ambientTweens = [];
    });
    // Boss 入场演出（专属标题/特效/入场与咆哮音效；快速战斗跳过、减弱动效短接）。
    // 延后到下一帧：Phaser 在 create() 执行期间场景尚未切到 ACTIVE，playPerformance 的 isActive 守卫会跳过。
    this.time.delayedCall(0, () => this.playBossEntrance());
    if (this.rosterEntrance.done) this.time.delayedCall(0, () => void this.warmSfxHotSet());
  }

  private buildBackdrop(nan: number): void {
    // V2.0：每关专属横屏背景（81 张）→ 缺失回退 8 张地点场景 → 再回退程序化横屏底 + 环境动效
    const fallback = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.rpgBattleBg).setDepth(-100);
    fallback.setScale(Math.max(GAME_WIDTH / (fallback.width || 1), GAME_HEIGHT / (fallback.height || 1)));
    const candidates = battleBackgroundKeysForNan(nan)
      .map((key) => ({ key, path: assetLookup.scenePath(key) }))
      .filter((entry): entry is { key: string; path: string } => Boolean(entry.path));
    const token = ++this.backdropToken;
    const applyBg = (index: number): void => {
      if (index >= candidates.length) return;
      const { key, path } = candidates[index]!;
      const textureKey = `combat-bg-${nan}-${index}`;
      void this.trackArtLoad([{ key: textureKey, path: resolveAssetUrl(path) }]).then((loaded) => {
        if (!this.sys.isActive() || token !== this.backdropToken) return;
        if (!loaded.has(textureKey)) {
          applyBg(index + 1);
          return;
        }
        const image = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, textureKey).setDepth(-90);
        const cover = Math.max(GAME_WIDTH / (image.width || 1), GAME_HEIGHT / (image.height || 1));
        image.setScale(cover);
        image.setAlpha(0);
        // 缓慢推近（Ken Burns）：让静态背景有呼吸感
        this.tweens.add({ targets: image, alpha: 1, duration: 520, ease: 'Sine.easeOut' });
        const pan = this.tweens.add({
          targets: image,
          scale: cover * (key.startsWith('level:') ? 1.05 : 1.07),
          x: GAME_WIDTH / 2 - (key.startsWith('level:') ? 10 : 16),
          duration: 17000,
          yoyo: true,
          repeat: -1,
          ease: 'Sine.easeInOut',
        });
        this.registerAmbientTween(pan);
        fallback.setAlpha(0);
      });
    };
    applyBg(0);
    this.buildAtmosphere(candidates.length > 0);
  }

  /** 氛围层：按关卡主题（8 主题）驱动雾带/尘光/环境像素特效 + 上下暗角（保证 HUD / 题干可读）。 */
  private buildAtmosphere(hasScene: boolean): void {
    const theme: ThemeDef = ANIMS.themes[this.levelTheme] ?? ANIMS.themes.ink ?? {
      label: '墨色妖雾',
      mistTint: '0xbfd8ec',
      moteTint: '0xffe2a0',
    };
    const mistTint = parseColorValue(theme.mistTint, 0xbfd8ec);
    const moteTint = parseColorValue(theme.moteTint, 0xffe2a0);
    const profile = this.animator ? resolvePerformanceProfile(this.animator, ANIMS) : null;
    const ambientOn = !this.reducedMotion && (profile?.ambient ?? true);
    const ambientFactor = profile?.ambientFactor ?? 1;
    const mist1 = this.add
      .image(GAME_WIDTH / 2, 350, TEX.mist)
      .setDepth(-80)
      .setAlpha(hasScene ? 0.10 : 0.16)
      .setTint(mistTint)
      .setBlendMode(Phaser.BlendModes.SCREEN);
    mist1.setDisplaySize(GAME_WIDTH * 1.35, 250);
    // 减弱动效/快速战斗时暂停而不是不创建：关闭后可直接恢复，不重建场景。
    const mist1Tween = this.tweens.add({ targets: mist1, x: GAME_WIDTH / 2 + 72, duration: 16000, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    this.registerAmbientTween(mist1Tween);
    const mist2 = this.add
      .image(GAME_WIDTH / 2 - 40, 500, TEX.mist)
      .setDepth(-78)
      .setAlpha(hasScene ? 0.08 : 0.13)
      .setTint(mistTint)
      .setBlendMode(Phaser.BlendModes.SCREEN);
    mist2.setDisplaySize(GAME_WIDTH * 1.55, 280);
    const mist2Tween = this.tweens.add({ targets: mist2, x: GAME_WIDTH / 2 - 110, duration: 21000, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    this.registerAmbientTween(mist2Tween);
    // 主题尘光/余烬/水光（低端机按 ambientFactor 减少；减弱动效/静态模板不循环）
    let seed = 20261230;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    const moteCount = this.reducedMotion ? 6 : Math.max(2, Math.round(16 * ambientFactor));
    for (let i = 0; i < moteCount; i += 1) {
      const x = 40 + rnd() * (GAME_WIDTH - 80);
      const y = 190 + rnd() * 430;
      const baseAlpha = 0.10 + rnd() * 0.22;
      const scale = 0.05 + rnd() * 0.12;
      const mote = this.add
        .image(x, y, TEX.glow)
        .setDepth(-70)
        .setTint(i % 5 === 0 ? parseColorValue(theme.mistTint, 0xffb37a) : moteTint)
        .setAlpha(baseAlpha)
        .setScale(scale)
        .setBlendMode(Phaser.BlendModes.ADD);
      const moteTween = this.tweens.add({
        targets: mote,
        y: y - 40 - rnd() * 90,
        x: x + (rnd() - 0.5) * 60,
        alpha: baseAlpha * 0.2,
        duration: 3200 + rnd() * 3600,
        delay: rnd() * 2400,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
      this.registerAmbientTween(moteTween);
    }
    // 主题环境像素层：余烬/水光/风线/落叶/云絮等（低端机/减弱动效自动降频或关闭）
    if (theme.ambientFx && ANIMS.fx[theme.ambientFx]) {
      const ambientFxId = theme.ambientFx;
      const ambientPreset = ANIMS.fx[ambientFxId]!;
      const spawnAmbient = (): void => {
        if (!this.sys.isActive() || this.reducedMotion || this.fastCombat || this.resultUi) return;
        this.ambientRand = (Math.imul(this.ambientRand, 1664525) + 1013904223) >>> 0;
        const r1 = this.ambientRand / 0x1_0000_0000;
        this.ambientRand = (Math.imul(this.ambientRand, 1664525) + 1013904223) >>> 0;
        const r2 = this.ambientRand / 0x1_0000_0000;
        const x = 120 + r1 * (GAME_WIDTH - 240);
        const y = 180 + r2 * 360;
        const ambientAssetId = ambientPreset.asset;
        const ambientAssetKey = ambientAssetId ? `fx-asset-${ambientAssetId}` : null;
        const assetKey =
          ambientAssetId && ambientAssetKey && this.loadedFxAssets.has(ambientAssetId) && this.textures.exists(ambientAssetKey)
            ? ambientAssetKey
            : undefined;
        spawnCombatFx(this, ambientPreset, x, y, {
          safeArea: ANIMS.safeArea,
          lowEnd: this.lowEnd,
          maxParticles: Math.max(2, Math.round((ambientPreset.count ?? 4) * ambientFactor)),
          depth: 80,
          assetKey,
          mirrorAssetX: false,
        });
      };
      const interval = Math.max(900, Math.round((theme.ambientCount ? 3600 / Math.max(1, theme.ambientCount) : 900) / Math.max(0.35, ambientFactor)));
      const token = this.fxRunToken;
      const startAmbient = (): void => {
        if (!this.sys.isActive() || this.reducedMotion || this.fastCombat || this.resultUi || this.ambientEvent) return;
        this.ambientEvent = this.time.addEvent({ delay: interval, loop: true, callback: spawnAmbient });
        spawnAmbient();
      };
      const startAmbientLayer = (): void => {
        if (!this.sys.isActive() || this.reducedMotion || this.fastCombat || this.resultUi || this.ambientEvent) return;
        if (ambientPreset.asset) {
          void this.ensureFxAssets([ambientFxId], token).then(() => {
            if (!this.sys.isActive() || this.reducedMotion || this.fastCombat || token !== this.fxRunToken) return;
            startAmbient();
          });
        } else {
          startAmbient();
        }
      };
      this.ambientStarter = startAmbientLayer;
      if (ambientOn) startAmbientLayer();
    }
    // 上下暗角
    this.add.rectangle(GAME_WIDTH / 2, 54, GAME_WIDTH, 108, 0x040d16, 0.5).setDepth(-60);
    this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT - 46, GAME_WIDTH, 92, 0x040d16, 0.52).setDepth(-60);
  }

  private buildHud(nan: number, difficulty: Difficulty): void {
    this.backButton = createButton(this, {
      x: 90, y: 47, width: 120, height: 44, label: '撤退', variant: 'ghost', fontSize: 20, plain: true,
      onClick: () => this.requestFlee(),
    });
    this.add
      .text(640, 34, `第 ${String(nan).padStart(2, '0')} 难 · ${this.levelName}`, {
        fontFamily: FONTS.title, fontSize: '26px', fontStyle: 'bold', color: '#f9ebc8',
      })
      .setOrigin(0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.6)', 5);
    this.add
      .text(640, 64, `${difficulty}难度 · 敌方 ${this.state.enemies.length} 名`, {
        fontFamily: FONTS.body, fontSize: '16px', color: '#c8d5de',
      })
      .setOrigin(0.5);
    if (this.bossName) {
      this.bossLineText = this.add
        .text(640, 92, this.bossLineContent(), {
          fontFamily: FONTS.kai, fontSize: '15px', color: '#ff9d8a',
        })
        .setOrigin(0.5);
    }

    this.qiBar = this.add.graphics();
    this.roundText = this.add.text(1140, 34, '', { fontFamily: FONTS.body, fontSize: '20px', fontStyle: 'bold', color: '#ffe2a0' }).setOrigin(0.5);
    this.comboText = this.add.text(980, 34, '', { fontFamily: FONTS.body, fontSize: '16px', color: '#ffd98a' }).setOrigin(0.5);
    this.motionButton = createButton(this, {
      x: 1016, y: 74, width: 112, height: 36, label: this.reducedMotion ? '减弱动效 · 开' : '减弱动效', variant: 'ghost', fontSize: 15, plain: true,
      onClick: () => {
        // 演出进行中不切换：避免当前计划只切换一半（动作/特效已被裁剪）导致姿态残留或叠播。
        if (this.presentationBusy) return;
        this.reducedMotion = !this.reducedMotion;
        saveFxSettings({ reducedMotion: this.reducedMotion });
        if (this.animator) this.animator.reducedMotion = this.reducedMotion;
        this.motionButton.setLabel(this.reducedMotion ? '减弱动效 · 开' : '减弱动效');
        this.applyPresentationToggles();
        this.updateDebug();
      },
    });
    this.fastButton = createButton(this, {
      x: 1196, y: 74, width: 112, height: 36, label: '快速战斗', variant: 'ghost', fontSize: 15, plain: true,
      onClick: () => {
        if (this.presentationBusy) return;
        this.fastCombat = !this.fastCombat;
        if (this.animator) this.animator.fastCombat = this.fastCombat;
        this.fastButton.setLabel(this.fastCombat ? '快速战斗 · 开' : '快速战斗');
        this.applyPresentationToggles();
        this.updateDebug();
      },
    });
    // 滚动字幕：行动提示 / 最新战况，自右向左滚动，不挡画面
    this.ticker = this.add
      .text(1290, 116, '', { fontFamily: FONTS.body, fontSize: '15px', color: '#9fc3d8' })
      .setOrigin(0, 0.5)
      .setDepth(60);
    this.setTicker('西行问道 · 问心破劫 —— 每次行动以 1 题判定：答对命中（连对伤害递增），答错落空遭反击');
    this.updateHud();
  }

  /** 注册背景/雾带/金尘循环 tween：减弱动效或快速战斗时创建即暂停，恢复后统一继续。 */
  private registerAmbientTween(tween: Phaser.Tweens.Tween): void {
    this.ambientTweens.push(tween);
    if (this.reducedMotion || this.fastCombat) {
      try {
        tween.pause();
      } catch {
        // 已销毁/不可暂停
      }
    }
  }

  /** 切换「减弱动效 / 快速战斗」时同步暂停/恢复待机与环境层（不改当前已开始的演出）。 */
  private applyPresentationToggles(): void {
    const freezeAmbient = this.reducedMotion || this.fastCombat;
    if (this.ambientEvent) this.ambientEvent.paused = freezeAmbient;
    for (const tween of this.ambientTweens) {
      try {
        if (freezeAmbient) tween.pause();
        else tween.resume();
      } catch {
        // 已结束/已销毁的 tween 忽略
      }
    }
    if (!freezeAmbient) this.ambientStarter?.();
    for (const view of this.unitViews.values()) {
      if (freezeAmbient) {
        view.idleTween?.pause();
        view.idleSwayTween?.pause();
      } else if (view.unit.hp > 0 && !this.presentationBusy) {
        view.idleTween?.resume();
        view.idleSwayTween?.resume();
      }
    }
  }

  /** 设置滚动字幕并重新起滚。 */
  private setTicker(text: string): void {
    if (!this.ticker) return;
    this.ticker.setText(`　${text}　◆　`);
    this.tickerTween?.remove();
    this.ticker.setX(1290);
    const width = this.ticker.width || 600;
    this.tickerTween = this.tweens.add({
      targets: this.ticker,
      x: -(width + 40),
      duration: Math.max(7000, (1290 + width) * 14),
      repeat: -1,
      onRepeat: () => this.ticker?.setX(1290),
    });
  }

  private buildRoster(): void {
    // 站位：我方左下（以 x=320 居中），敌方右侧（以 x=960 居中）；脚底基线 y 即容器位置
    const party = this.state.party;
    party.forEach((unit, index) => {
      const x = 320 - ((party.length - 1) * 112) / 2 + index * 112;
      const view = this.createUnitView(unit, x, 500, 152);
      this.unitViews.set(unit.id, view);
      void this.loadUnitPortrait(unit, view, index);
    });
    const enemies = this.state.enemies;
    const enemyArtHeight = 148 * Math.max(0.86, Math.min(1.2, this.enemyScale || 1));
    enemies.forEach((unit, index) => {
      const x = 960 - ((enemies.length - 1) * 156) / 2 + index * 156;
      const view = this.createUnitView(unit, x, 442, enemyArtHeight);
      this.unitViews.set(unit.id, view);
      void this.loadUnitPortrait(unit, view, index + party.length);
    });
    // 入场动效：我方自左滑入、敌方自右滑入（快速战斗跳过；减弱动效仅淡入）
    if (this.fastCombat || this.unitViews.size === 0) {
      this.rosterEntrance = { startedAt: this.time.now, doneAt: this.time.now, count: 0, done: true };
      return;
    }
    // 入场 tween 完成信号：Boss 入场演出/首次演出必须等全部角色到位后再开始，避免动作 tween 与入场 tween 抢 x/alpha。
    const count = this.unitViews.size;
    this.rosterEntrance = { startedAt: this.time.now, doneAt: null, count, done: false };
    this.rosterEntrancePromise = new Promise<void>((resolve) => {
      this.resolveRosterEntrance = resolve;
    });
    let remaining = count;
    const finishOne = (): void => {
      remaining -= 1;
      this.rosterEntrance.count = Math.max(0, remaining);
      if (remaining > 0) return;
      this.rosterEntrance.done = true;
      this.rosterEntrance.doneAt = this.time.now;
      this.resolveRosterEntrance?.();
      this.resolveRosterEntrance = null;
      this.updateDebug();
      void this.warmSfxHotSet();
    };
    for (const view of this.unitViews.values()) {
      const isEnemy = view.unit.isEnemy;
      const baseX = view.baseX;
      const startX = this.reducedMotion ? baseX : baseX + (isEnemy ? 110 : -110);
      view.container.setX(startX).setAlpha(0);
      view.ui.setX(startX).setAlpha(0);
      const entranceTween = this.tweens.add({
        targets: [view.container, view.ui],
        x: baseX,
        alpha: 1,
        duration: this.reducedMotion ? 160 : 420,
        delay: isEnemy ? 220 : 70,
        ease: 'Cubic.easeOut',
        onComplete: () => {
          // 入场结束显式还原位置/透明度，防止后续动作 tween 或重开会话遗留偏移。
          view.container.setPosition(baseX, view.baseY).setAlpha(1);
          view.ui.setX(baseX).setAlpha(1);
          finishOne();
        },
      });
      this.rosterEntranceTweens.push(entranceTween);
    }
  }

  /** 结束/中断入场等待（场景关闭或外部兜底），避免 async 演出永久挂起。 */
  private finishRosterEntrance(): void {
    if (this.rosterEntrance.done) {
      this.resolveRosterEntrance?.();
      this.resolveRosterEntrance = null;
      return;
    }
    this.rosterEntrance.done = true;
    this.rosterEntrance.doneAt = this.rosterEntrance.doneAt ?? this.time.now;
    this.rosterEntrance.count = 0;
    this.resolveRosterEntrance?.();
    this.resolveRosterEntrance = null;
  }

  /** 抠图立绘直接悬浮站位（无卡牌框）：地面影子 + 立绘 + 名字/血条；素材缺失回退名字牌剪影。 */
  private createUnitView(unit: UnitStats, x: number, y: number, artHeight: number): UnitView {
    const container = this.add.container(x, y);
    // 名字牌/血条放在更高深度的叠加层：打斗特效（depth 300–360 中的 300 段）不会遮住血条与名字；
    // 角色本体位移/缩放/倾斜时，名牌与血条保持在站位上方不跟着穿帮。
    const ui = this.add.container(x, y).setDepth(340);
    const frame = this.add.graphics();
    const shadow = this.add.ellipse(0, 2, artHeight * 0.62, artHeight * 0.15, 0x02070d, 0.4);
    const fallback = this.add.container(0, -artHeight * 0.5);
    fallback.add([
      this.add.circle(0, 0, 40, 0x123049, 0.5).setStrokeStyle(1.5, 0xd4a017, 0.42),
      this.add.text(0, 0, unit.name.slice(0, 1), { fontFamily: FONTS.title, fontSize: '34px', fontStyle: 'bold', color: '#f5e2b3' }).setOrigin(0.5),
      this.add.text(0, 48, unit.name, { fontFamily: FONTS.kai, fontSize: '14px', color: '#d8c79a' }).setOrigin(0.5),
    ]);
    const name = this.add
      .text(0, 19, unit.name, { fontFamily: FONTS.title, fontSize: '16px', fontStyle: 'bold', color: '#f7e6b8' })
      .setOrigin(0.5)
      .setShadow(0, 1, 'rgba(0,0,0,0.9)', 4);
    const hpBar = this.add.graphics();
    const hpText = this.add
      .text(0, 58, '', { fontFamily: FONTS.body, fontSize: '13px', color: '#e8e0cc' })
      .setOrigin(0.5)
      .setShadow(0, 1, 'rgba(0,0,0,0.85)', 3);
    const badges = this.add
      .text(0, 74, '', { fontFamily: FONTS.body, fontSize: '12px', fontStyle: 'bold', color: '#ffd98a' })
      .setOrigin(0.5, 0)
      .setShadow(0, 1, 'rgba(0,0,0,0.85)', 3);
    const coreMark = this.add
      .text(-46, -artHeight - 8, unit.isCore ? '核' : '', { fontFamily: FONTS.kai, fontSize: '16px', fontStyle: 'bold', color: '#ff9d8a' })
      .setOrigin(0.5);
    // V2.4.1：状态徽章行（位于血条/气血数字下方；随单位收拢一起移动）。
    const statusRow = this.add.container(0, 78);
    // 名牌底板：小圆角深色片（只垫在名字/血条下，不包围人物）
    const plate = this.add.graphics();
    plate.fillStyle(0x06121f, 0.46);
    plate.fillRoundedRect(-52, 8, 104, 60, 10);
    container.add([shadow, fallback]);
    ui.add([frame, plate, name, hpBar, hpText, coreMark, statusRow]);
    const view: UnitView = {
      unit,
      container,
      ui,
      art: null,
      fallback,
      artBaseY: 2,
      artHeight,
      baseTextureKey: null,
      displayedFormId: null,
      hpBar,
      hpText,
      badges,
      frame,
      statusRow,
      baseScale: 1,
      motionTweens: [],
      baseX: x,
      baseY: y,
    };
    return view;
  }

  private async loadUnitPortrait(unit: UnitStats, view: UnitView, index = 0): Promise<void> {
    const urls = portraitUrlsForNames([unit.portraitKey], 1);
    if (!urls[0]) {
      this.startIdle(view, index);
      return;
    }
    const key = `combat-portrait-${unit.id}`;
    const loaded = await this.trackArtLoad([{ key, path: urls[0] }]);
    if (!this.sys.isActive() || !loaded.has(key)) {
      this.startIdle(view, index);
      return;
    }
    const image = this.add.image(0, view.artBaseY, key).setOrigin(0.5, 1);
    const h = view.artHeight;
    const scale = Math.min(h / (image.height || 1), (h * 0.98) / (image.width || 1), 1.2);
    image.setScale(scale);
    view.baseScale = scale;
    image.setAlpha(0);
    view.container.add(image); // 影子/剪影之上
    // 剪影占位在立绘就绪后隐藏
    view.fallback.setVisible(false);
    view.art = image;
    view.baseTextureKey = key;
    view.displayedFormId = null;
    if (this.questionUi) {
      // 题卷已打开时立绘才加载完成：直接按收拢缩放落位（容器已在收拢位置）。
      const compactScale = unit.isEnemy ? QUESTION_ENEMY_ART_SCALE : QUESTION_PARTY_ART_SCALE;
      image.setScale(scale * compactScale);
    }
    this.tweens.add({ targets: image, alpha: 1, duration: 280, delay: 100 + index * 45, ease: 'Sine.easeOut' });
    this.startIdle(view, index);
  }

  /** 待机动效：按角色/种族配置的呼吸、悬浮与摇摆（快速战斗/减弱动效跳过）。 */
  private startIdle(view: UnitView, index: number): void {
    if (!view.art || this.fastCombat || this.reducedMotion || !this.sys.isActive()) return;
    const art = view.art;
    const partyDef = !view.unit.isEnemy ? ANIMS.actors.party[view.unit.id] : undefined;
    const archDef = view.unit.isEnemy ? ANIMS.actors.enemyArchetypes[this.enemyArchetype] : undefined;
    const idle = partyDef?.idle ?? archDef?.idle ?? { bob: view.unit.isEnemy ? 6 : 4, period: 1700, sway: view.unit.isEnemy ? 1.8 : 0 };
    const duration = idle.period || 1700;
    view.idleTween?.remove();
    view.idleSwayTween?.remove();
    view.idleTween = this.tweens.add({
      targets: art,
      y: view.artBaseY - (idle.bob ?? 4),
      duration,
      delay: idle.delay ?? index * 140,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
    const sway = idle.sway ?? (view.unit.isEnemy ? 1.8 : 0);
    if (sway > 0) {
      view.idleSwayTween = this.tweens.add({
        targets: art,
        angle: index % 2 === 0 ? sway : -sway,
        duration: duration * 1.5,
        delay: idle.delay ?? index * 140,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
    }
  }

  /** V2.4.1：条目图标规格（宝物带稀有度色调；技能/神通/道具走印章字映射）。 */
  private entryIconSpec(
    kind: 'skill' | 'artifact' | 'divine' | 'item' | ActionKind,
    id: string | null | undefined,
    name?: string,
  ): EntryIconSpec {
    if (kind === 'artifact' && id) {
      const treasure = getTreasureEntries().find((t) => t.id === id);
      const rarity = treasure?.rarity;
      return { kind: 'artifact', id, name: treasure?.name ?? name, rarity, tone: rarityTone(rarity) };
    }
    const normalized = kind === 'skill' || kind === 'divine' || kind === 'item' ? kind : 'skill';
    return { kind: normalized, id: id ?? undefined, name };
  }

  /**
   * V2.4.1：预加载本场携带宝物的序列帧（图标徽章优先用真实宝物首帧）。
   * 缺失/加载失败只回退为印章字徽章，不影响战斗；加载完成后若宝物菜单正开着则重建以换上真图。
   */
  private preloadTreasureIcons(): void {
    const ids = [0, 1, 2]
      .map((index) => this.battleTreasureSlots[index] ?? null)
      .filter((id): id is string => Boolean(id));
    if (ids.length === 0) return;
    for (const id of ids) if (this.textures.exists(treasureTextureKey(id))) this.treasureArtLoaded.add(id);
    const missing = ids.filter((id) => !this.treasureArtLoaded.has(id));
    if (missing.length === 0) return;
    void loadTreasureSpritesheets(this, missing)
      .then((loaded) => {
        if (!this.sys.isActive()) return;
        for (const id of loaded) this.treasureArtLoaded.add(id);
        if (loaded.size > 0 && this.menuUi?.kind === 'artifact') {
          this.closeSystemMenu();
          this.openSystemMenu('artifact');
          this.updateDebug();
        }
      })
      .catch(() => {
        // 图标只是增强；加载失败回退印章徽章。
      });
  }

  /** 形态立绘/图标加载清单：key 与 asset_map 映射一一对应；缺失项由调用方回退常身/文字。 */
  private formArtEntries(
    kinds: readonly ('sprite' | 'icon')[],
    formIds: readonly string[],
  ): { key: string; path: string }[] {
    const entries: { key: string; path: string }[] = [];
    for (const formId of formIds) {
      if (kinds.includes('sprite')) {
        const path = assetLookup.formSpritePath(formId);
        if (path) entries.push({ key: formSpriteTextureKey(formId), path: resolveAssetUrl(path) });
      }
      if (kinds.includes('icon')) {
        const path = assetLookup.iconPath(`form:${formId}`);
        if (path) entries.push({ key: formIconTextureKey(formId), path: resolveAssetUrl(path) });
      }
    }
    return entries.filter((entry) => !this.textures.exists(entry.key));
  }

  /** 串行加载形态素材（与音频/其它图片批次共享队列，避免 Loader COMPLETE 串批）。失败只回退，不抛错。 */
  private async ensureFormArt(
    kinds: readonly ('sprite' | 'icon')[],
    formIds: readonly string[],
    token: number,
  ): Promise<void> {
    const entries = this.formArtEntries(kinds, formIds);
    if (entries.length === 0) return;
    try {
      await this.enqueueAssetTask(async () => {
        if (!this.sys.isActive() || token !== this.fxRunToken) return new Set<string>();
        await this.waitForArtLoadsIdle();
        if (!this.sys.isActive() || token !== this.fxRunToken) return new Set<string>();
        return this.trackArtLoad(entries);
      });
    } catch (error) {
      console.warn('[西行问道] 形态素材加载异常，已回退常身立绘/文字：', error);
    }
  }

  /** 开战即预热全部形态立绘与选择卡图标；失败不影响常身战斗与文字选择面板。 */
  private async warmFormArt(): Promise<void> {
    const token = this.fxRunToken;
    await this.ensureFormArt(['sprite', 'icon'], FORM_ART_IDS, token);
    if (!this.sys.isActive() || token !== this.fxRunToken) return;
    this.syncFormPortraits();
    this.updateDebug();
  }

  /** 按当前规则态同步场上形态立绘（非演出中调用；缺图回退常身但保留文字徽标）。 */
  private syncFormPortraits(): void {
    if (!this.state) return;
    for (const [unitId, view] of this.unitViews) {
      this.syncUnitFormPortrait(view, this.state.forms?.[unitId]?.formId ?? null);
    }
  }

  /** 切换单个单位立绘：formId 有图则换形态图，否则回退常身图；保持当前动作 tween 不被打断。 */
  private syncUnitFormPortrait(view: UnitView, formId: string | null): void {
    if (!view.art) return;
    const formKey = formId ? formSpriteTextureKey(formId) : null;
    const useForm = Boolean(formKey && this.textures.exists(formKey));
    const targetKey = useForm ? formKey! : view.baseTextureKey;
    if (!targetKey || !this.textures.exists(targetKey)) return;
    if (view.art.texture.key !== targetKey) {
      view.art.setTexture(targetKey);
    }
    view.displayedFormId = useForm ? formId : null;
    const width = view.art.width || 1;
    const height = view.art.height || 1;
    const scale = Math.min(view.artHeight / height, (view.artHeight * 0.98) / width, 1.2);
    view.baseScale = scale;
    // 演出中可能正被 action motion tween 驱动，等演出结束后由 updateRoster→syncFormPortraits 归一化缩放。
    if (!this.presentationBusy && !view.motionTweens.some((tween) => tween.isPlaying())) {
      view.art.setScale(scale);
    }
  }

  /** 执行时间轴上的形态换图拍：入形→形态立绘；收形→常身立绘（与入形/收形特效同拍）。 */
  private applyFormChange(change: { unitId: string; formId: string | null }): void {
    const view = this.unitViews.get(change.unitId);
    if (!view) return;
    this.syncUnitFormPortrait(view, change.formId);
    this.updateDebug();
  }

  /** 形态选择卡左侧挂图（56×56）；缺图不占位、保留文字；加载完成后可异步补挂。 */
  private mountFormPickIcon(formId: string): void {
    const ui = this.formPickUi;
    if (!ui || ui.iconIds.includes(formId)) return;
    const index = ui.formIds.indexOf(formId);
    if (index < 0) return;
    const iconKey = formIconTextureKey(formId);
    if (!this.textures.exists(iconKey)) return;
    const cardH = 96;
    const gap = 8;
    const panelH = 92 + ui.formIds.length * (cardH + gap) + 66;
    const top = (GAME_HEIGHT - panelH) / 2;
    const cardTop = top + 62 + index * (cardH + gap);
    const icon = this.add.image(344, cardTop + cardH / 2, iconKey).setOrigin(0.5);
    icon.setDisplaySize(56, 56);
    ui.root.add(icon);
    ui.iconIds.push(formId);
  }

  private buildActionMenu(): void {
    this.actionButtons = [];
    ACTIONS.forEach((action, index) => {
      const handle = createButton(this, {
        x: 103 + index * 176,
        y: 668,
        width: 158,
        height: 52,
        label: action.label,
        variant: 'ghost',
        fontSize: 21,
        icon: action.kind,
        onClick: () => this.chooseAction(action.kind),
        enabled: this.baseActionEnabled(action.kind),
      });
      this.actionButtons.push(handle);
    });
    // 未携带宝物：行动菜单上方一行轻提示（不遮按钮/画框内/不挡血条；题卷打开时隐藏）。
    if (this.state.treasureLoadout.length === 0) {
      this.noTreasureHint = this.add
        .text(640, 628, NO_TREASURE_HINT, {
          fontFamily: FONTS.body, fontSize: '14px', color: '#9fc3d8',
        })
        .setOrigin(0.5)
        .setDepth(65)
        .setAlpha(0.92);
    }
  }

  /** 显示/隐藏底部行动菜单（题卷打开时隐藏，关闭后恢复原位置/尺寸）。 */
  private setActionMenuVisible(visible: boolean): void {
    for (const handle of this.actionButtons) handle.setVisible(visible);
    if (visible) {
      if (this.noTreasureHint && !this.resultUi && this.state.treasureLoadout.length === 0) {
        this.noTreasureHint.setVisible(true).setAlpha(0.92).setScale(1);
      }
    } else {
      this.noTreasureHint?.setVisible(false);
    }
  }

  /** 键盘触发「宝物」但未携带：轻提示脉冲 + 浮层提示（不黑屏、不误推进回合）。 */
  private pulseNoTreasureHint(): void {
    const hint = this.noTreasureHint;
    if (hint && hint.visible) {
      this.tweens.killTweensOf(hint);
      hint.setAlpha(1).setScale(1);
      this.tweens.add({ targets: hint, scale: 1.08, duration: 130, yoyo: true, repeat: 1, ease: 'Sine.easeInOut' });
    }
    showToast(this, NO_TREASURE_HINT, { y: 604, duration: 1600 });
  }

  /** Boss HUD 行：机制名 + 当前阶段名（阶段事件后刷新）。 */
  private bossLineContent(): string {
    const base = `妖王临世 · ${this.bossName}${this.bossMechanic ? ` ｜ 机制「${this.bossMechanic.name}」` : ''}`;
    const phase = this.currentBossPhaseName();
    return phase ? `${base} ｜ 阶段「${phase}」` : base;
  }

  /** Boss 当前已进入的最高阶段名（无阶段/非 Boss 为 null）。 */
  private currentBossPhaseName(): string | null {
    if (!this.state) return null;
    for (const enemy of this.state.enemies) {
      const index = this.state.bossPhaseIndex[enemy.id] ?? 0;
      const specs = this.state.bossPhaseSpecs[enemy.id];
      if (index > 0 && specs?.[index - 1]) return specs[index - 1]!.name;
    }
    return null;
  }

  private updateHud(syncView?: PlannedSyncView | null): void {
    if (this.bossLineText) this.bossLineText.setText(this.bossLineContent());
    const g = this.qiBar;
    g.clear();
    g.fillStyle(0x0a1a2a, 0.9);
    g.fillRoundedRect(170, 24, 320, 16, 8);
    g.lineStyle(1, 0xd4a017, 0.7);
    g.strokeRoundedRect(170, 24, 320, 16, 8);
    const shownQi = syncView?.qi !== undefined ? syncView.qi : this.state?.qi ?? 0;
    const ratio = this.state ? Math.min(1, shownQi / this.state.maxQi) : 0;
    if (ratio > 0) {
      g.fillStyle(0xffd76b, 0.95);
      g.fillRoundedRect(172, 26, 316 * ratio, 12, 6);
    }
    if (this.state) {
      const shownRound = syncView?.round !== undefined ? syncView.round : this.state.round;
      const shownCombo = syncView?.combo !== undefined ? syncView.combo : this.state.combo;
      this.roundText.setText(`第 ${shownRound} 回合`);
      this.comboText.setText(shownCombo > 0 ? `连对 ×${shownCombo}` : '');
    }
  }

  private updateRoster(syncView?: PlannedSyncView | null): void {
    if (!this.presentationBusy) this.syncFormPortraits();
    for (const [id, view] of this.unitViews) {
      const unit = this.state.party.find((u) => u.id === id) ?? this.state.enemies.find((u) => u.id === id);
      if (!unit) continue;
      // 有投影视图时按时间轴此刻应显示的气血渲染；无视图时直接读真实状态。
      const shownHp = syncView?.hp && id in syncView.hp ? syncView.hp[id]! : unit.hp;
      view.hpBar.clear();
      const ratio = Math.max(0, shownHp / unit.maxHp);
      const w = view.unit.isEnemy ? 92 : 84;
      view.hpBar.fillStyle(0x0a1a2a, 0.88);
      view.hpBar.fillRoundedRect(-w / 2, 35, w, 8, 4);
      view.hpBar.lineStyle(1, 0xd4a017, 0.6);
      view.hpBar.strokeRoundedRect(-w / 2, 35, w, 8, 4);
      const color = ratio > 0.5 ? 0x4fc97a : ratio > 0.25 ? 0xe8a33d : 0xd9483f;
      if (ratio > 0) {
        view.hpBar.fillStyle(color, 1);
        view.hpBar.fillRoundedRect(-w / 2 + 1, 36, (w - 2) * ratio, 6, 3);
      }
      view.hpText.setText(`${Math.max(0, Math.round(shownHp))} / ${unit.maxHp}`);
      view.badges.setText(this.unitBadgeTexts(unit).join(' '));
      const down = shownHp <= 0;
      view.container.setAlpha(down ? 0.4 : 1);
      if (view.art) {
        if (down) {
          view.art.setTint(0x6a6a6a);
          view.idleTween?.pause();
          view.idleSwayTween?.pause();
        } else {
          view.art.clearTint();
          // 演出期间/减弱动效/快速战斗不得恢复待机，否则会和主动作叠播或破坏降级。
          if (!this.presentationBusy && !this.reducedMotion && !this.fastCombat) {
            view.idleTween?.resume();
            view.idleSwayTween?.resume();
          } else {
            view.idleTween?.pause();
            view.idleSwayTween?.pause();
          }
        }
      }
      // V2.4.1：状态徽章（图标字 + 剩余回合）——演出进行中保持旧徽章，演出结束后统一刷新（避免提前剧透）。
      if (!this.presentationBusy) this.updateStatusBadges(view, unit);
    }
  }

  /**
   * V2.4.1：持久状态徽章（图标字 + 剩余回合）。
   * - 位于血条/气血数字下方，随单位收拢一起移动；最多显示 5 个（当前配置实际 ≤3）。
   * - 演出进行中不刷新（updateRoster 仅在 !presentationBusy 时调用），避免在附加效果演出前提前剧透；
   *   演出结束后的 updateRoster 统一重建，新附加状态以轻微弹入强调（减弱动效/快速战斗即时）。
   */
  private updateStatusBadges(view: UnitView, unit: UnitStats): void {
    const statuses = unit.hp > 0 ? unit.statuses.filter((s) => s.turnsLeft > 0).slice(0, 5) : [];
    const sig = statuses.map((s) => `${s.kind}:${s.turnsLeft}`).join('|');
    if (this.statusBadgeSignatures.get(unit.id) === sig) return;
    const prevSig = this.statusBadgeSignatures.get(unit.id) ?? '';
    const prevKinds = new Set(prevSig.split('|').filter(Boolean).map((part) => part.split(':')[0]!));
    this.statusBadgeSignatures.set(unit.id, sig);
    view.statusRow.removeAll(true);
    if (statuses.length === 0) return;
    const chips: { chip: Phaser.GameObjects.Container; width: number; kind: string }[] = [];
    for (const status of statuses) {
      const isNew = !prevKinds.has(status.kind);
      const chip = createStatusChip(this, status.kind, status.turnsLeft, { height: 20, emphasize: isNew });
      const bounds = chip.getBounds();
      const w = Number.isFinite(bounds.width) && bounds.width > 0 ? bounds.width : 34;
      const h = Number.isFinite(bounds.height) && bounds.height > 0 ? bounds.height : 20;
      chip.setSize(w, h);
      chips.push({ chip, width: w, kind: status.kind });
    }
    const gap = 4;
    const total = chips.reduce((sum, c) => sum + c.width, 0) + gap * (chips.length - 1);
    let cursor = -total / 2;
    for (const { chip, width, kind } of chips) {
      chip.setPosition(cursor + width / 2, 0);
      view.statusRow.add(chip);
      cursor += width + gap;
      const isNew = !prevKinds.has(kind);
      if (isNew && !this.reducedMotion && !this.fastCombat && (prevSig !== '' || this.lastPlanDebug !== null)) {
        chip.setScale(1.32);
        this.tweens.add({ targets: chip, scale: 1, duration: 230, ease: 'Back.easeOut' });
      }
    }
    view.statusRow.setY(78);
  }

  /** 状态徽标单字（灼/毒/盲/定/封/擒/盾/避/增减益），与剩余回合同行。 */
  private static readonly STATUS_BADGES: Record<string, string> = {
    burn: '灼',
    poison: '毒',
    blind: '盲',
    stun: '定',
    sealed: '封',
    capture: '擒',
    shield: '盾',
    dodge: '避',
    attackUp: '攻↑',
    defenseUp: '防↑',
    attackDown: '攻↓',
    counter: '反',
    guard: '护',
  };

  /** 单位徽标文案：状态（带剩余回合）+ 当前形态（剩余行动数）+ 毫毛分身（数量与剩余）。 */
  private unitBadgeTexts(unit: UnitStats): string[] {
    const badges: string[] = [];
    for (const status of unit.statuses) {
      const label = CombatScene.STATUS_BADGES[status.kind];
      if (label) badges.push(`${label}${status.turnsLeft}`);
    }
    const form = this.state?.forms[unit.id];
    if (form) {
      const def = this.state.formDefs[form.formId];
      badges.push(`「${def?.name ?? form.formId}」剩${Math.max(0, form.remaining - 1)}`);
    }
    const clone = this.state?.clones[unit.id];
    if (clone && clone.count > 0) {
      badges.push(`毫毛×${clone.count}·剩${Math.max(0, clone.remaining - 1)}`);
    }
    return badges;
  }

  private paintActiveActor(): void {
    const active = this.state.party[this.state.activePartyIndex];
    for (const [id, view] of this.unitViews) {
      const isActive = id === active?.id && this.state.phase === 'party' && this.state.result === null;
      view.frame.clear();
      if (isActive) {
        // 选中光环：地面椭圆（不再用方框卡牌）
        view.frame.fillStyle(0xffd76b, 0.14);
        view.frame.fillEllipse(0, 3, 118, 28);
        view.frame.lineStyle(3, 0xffd76b, 0.95);
        view.frame.strokeEllipse(0, 3, 118, 28);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 行动流程
  // ---------------------------------------------------------------------------

  private chooseAction(kind: ActionKind): void {
    if (this.transitioning || this.state.phase !== 'party' || this.state.result || this.presentationBusy) return;
    if (this.questionUi || this.menuUi || this.targetPickUi || this.formPickUi) return;
    const activeActor = this.state.party[this.state.activePartyIndex];
    if (activeActor && this.isIncapacitated(activeActor)) {
      this.resolveIncapacitatedPartyTurn();
      return;
    }
    if (kind === 'flee') {
      this.requestFlee();
      return;
    }
    const actor = this.state.party[this.state.activePartyIndex];
    if (!actor) return;
    if (kind === 'attack' && actor.statuses.some((status) => status.kind === 'sealed')) {
      audio.playSfx('ui-click');
      showToast(this, `${actor.name} 兵器被收，无法普通攻击；可改用其他体系或防御`, { y: 700, duration: 1800 });
      return;
    }
    if (kind === 'defend' && !this.baseActionEnabled('defend')) {
      audio.playSfx('ui-click');
      showToast(this, `${actor.name} 当前形态无法防御`, { y: 700, duration: 1600 });
      return;
    }
    if (SYSTEM_KINDS.includes(kind)) {
      if (kind === 'artifact' && !this.baseActionEnabled('artifact')) {
        // 未携带宝物：按钮已置灰；键盘触发只给提示，不打开菜单、不推进回合（领域层也会拒绝）。
        audio.playSfx('ui-click');
        this.pulseNoTreasureHint();
        return;
      }
      audio.playSfx('ui-click');
      this.openSystemMenu(kind as 'skill' | 'artifact' | 'divine' | 'item');
      return;
    }
    audio.playSfx('ui-confirm');
    this.setTicker(`第 ${this.state.round} 回合 · 轮到 ${actor.name} ${ACTION_LABELS[kind] ?? kind} —— 答对生效，连对更强`);
    const question = this.pool.draw(tagForActionKind(kind));
    this.openQuestion(this.toDisplayQuestion(question), {
      intent: { kind, actorId: actor.id, targetId: this.firstAliveEnemyId() },
    });
  }

  /** 四体系行动是否可进入子菜单（含候选区条目；候选在菜单内标记待核不可选）。 */
  private baseActionEnabled(kind: ActionKind): boolean {
    if (kind === 'flee') return true;
    const actor = this.state?.party[this.state.activePartyIndex];
    if (!actor) return false;
    if (kind === 'attack') return !actor.statuses.some((status) => status.kind === 'sealed');
    if (kind === 'defend') {
      const form = this.state.forms[actor.id];
      const formDef = form ? this.state.formDefs[form.formId] : undefined;
      return formDef?.limitations.allowDefend !== false;
    }
    if (kind === 'skill') return getSkillEntries().some((s) => s.holder === actor.id);
    // 宝物只认本场携带列表（state.treasureLoadout 由 prepareParty 清洗后注入）。
    if (kind === 'artifact') return (this.state?.treasureLoadout?.length ?? 0) > 0;
    if (kind === 'divine') return getDivineArtEntries().some((d) => d.holder === actor.id && d.mode === 'active');
    if (kind === 'item') {
      return getEquipmentEntries().some((e) => e.type === 'item' && (e.holder === actor.id || e.holder === 'party'));
    }
    return false;
  }

  /** V2.4.1：效果胶囊配色（主效果鎏金 / 附加效果按 tone 区分：火、护法、控制、增益、治疗等）。 */
  private effectChipColors(tone: string, enabled: boolean): { bg: number; border: number; text: string } {
    if (!enabled) return { bg: 0x0e1a26, border: 0x3c4f63, text: '#7f93a5' };
    switch (tone) {
      case 'fire':
        return { bg: 0x3a1a0e, border: 0xff8a3d, text: '#ffd2ad' };
      case 'guard':
        return { bg: 0x0f2e2a, border: 0x55b99f, text: '#b8f2e2' };
      case 'damage':
        return { bg: 0x3a1418, border: 0xff7a6a, text: '#ffc4b8' };
      case 'buff':
        return { bg: 0x14304a, border: 0x6fb7ff, text: '#c6e4ff' };
      case 'control':
        return { bg: 0x2a2550, border: 0xb79cff, text: '#e0d4ff' };
      case 'heal':
        return { bg: 0x123a2a, border: 0x7fe08f, text: '#c8f5d0' };
      case 'water':
        return { bg: 0x122c44, border: 0x6fc5ff, text: '#c9e9ff' };
      case 'wind':
        return { bg: 0x12352c, border: 0x8fe3b0, text: '#cff5df' };
      case 'gold':
        return { bg: 0x3a2c12, border: 0xd4a017, text: '#ffe7ae' };
      default:
        return { bg: 0x1a3248, border: 0x8fb7d4, text: '#dcebf5' };
    }
  }

  private openSystemMenu(kind: 'skill' | 'artifact' | 'divine' | 'item'): void {
    if (this.menuUi || this.questionUi || this.targetPickUi || this.formPickUi || this.state.phase !== 'party' || this.state.result) return;
    const actor = this.state.party[this.state.activePartyIndex];
    if (!actor) return;
    if (this.isIncapacitated(actor)) {
      this.resolveIncapacitatedPartyTurn();
      return;
    }
    // 未携带宝物：不打开宝物子菜单（按钮置灰；键盘触发已在 chooseAction 中提示）。
    if (kind === 'artifact' && this.state.treasureLoadout.length === 0) return;
    interface MenuRow {
      id: string;
      label: string;
      enabled: boolean;
      sub: string;
      pending?: boolean;
      exhausted?: boolean;
      usesLeft?: number;
      maxUses?: number;
      slot?: number;
      iconSpec: EntryIconSpec;
      iconSize: number;
      titleRight: string;
      titleRightTone: 'normal' | 'warn';
      stars?: string;
      starsColor?: string;
      legacy?: boolean;
      chips: EntryEffectChip[];
      desc: string;
      descColor: string;
      rarity?: string;
      reason?: string | null;
      group?: string;
    }
    type RawSlot = { kind: 'header'; label: string } | { kind: 'row'; row: MenuRow };
    const slots: RawSlot[] = [];
    const pushRow = (row: MenuRow): void => {
      slots.push({ kind: 'row', row });
    };
    if (kind === 'skill') {
      // 技能册：按 category 分组（招式/变化/口诵/分身/装备护持），禁用行显示原因（docs/31 §8.1）
      const approvedIds = new Set(activeSkillsFor(actor.id).map((s) => s.id));
      const actorForm = this.state.forms[actor.id];
      const actorFormDef = actorForm ? this.state.formDefs[actorForm.formId] : undefined;
      const CATEGORY_ORDER: SkillCategory[] = ['招式', '变化', '口诵', '分身', '装备护持'];
      const byCategory = new Map<string, SkillRpgDef[]>();
      for (const skill of getSkillEntries().filter((s) => s.holder === actor.id)) {
        const category = skill.category ?? '招式';
        const list = byCategory.get(category) ?? [];
        list.push(skill);
        byCategory.set(category, list);
      }
      for (const category of CATEGORY_ORDER) {
        const skills = byCategory.get(category);
        if (!skills || skills.length === 0) continue;
        slots.push({ kind: 'header', label: category });
        for (const skill of skills) {
          const approved = approvedIds.has(skill.id);
          const availability = approved
            ? this.skillAvailability(skill, actor)
            : { enabled: false, reason: '待核（候选区 · 内容审核中）' };
          const reformNote = category === '变化' && actorFormDef && availability.enabled ? ` · 重选将替换「${actorFormDef.name}」` : '';
          const enabled = availability.enabled;
          const titleRight = !approved
            ? '待核'
            : enabled
              ? `气 ${skill.cost}`
              : availability.reason?.startsWith('形态限制')
                ? '形态限制'
                : availability.reason?.startsWith('气不足')
                  ? `气不足 · 需 ${skill.cost}`
                  : (availability.reason ?? '不可用');
          pushRow({
            id: skill.id,
            label: skill.name,
            enabled,
            pending: !approved,
            sub: enabled ? `${this.skillRowMeta(skill, actor)}${reformNote}` : (availability.reason ?? ''),
            iconSpec: this.entryIconSpec('skill', skill.id, skill.name),
            iconSize: 36,
            titleRight,
            titleRightTone: enabled ? 'normal' : 'warn',
            chips: entryEffectChips(skill),
            desc: '',
            descColor: enabled ? CSS.mist : '#5f7487',
            reason: availability.reason,
            group: category,
          });
        }
        // 已入形：变化组内追加「收法回常身」（不答题不耗气）
        if (category === '变化' && actorFormDef) {
          pushRow({
            id: '__dismiss__',
            label: `收法回常身（解除「${actorFormDef.name}」）`,
            enabled: true,
            sub: '不耗气不答题，解除形态并让位',
            iconSpec: this.entryIconSpec('skill', '__dismiss__', '收法回常身'),
            iconSize: 36,
            titleRight: '不耗气',
            titleRightTone: 'normal',
            chips: [],
            desc: '',
            descColor: CSS.mist,
            reason: null,
            group: category,
          });
        }
      }
      // 形态招式（formskill:<formId>:<index>，气耗 0）
      if (actorFormDef) {
        slots.push({ kind: 'header', label: `形态招式 · ${actorFormDef.name}` });
        actorFormDef.formSkills.forEach((formSkill, index) => {
          pushRow({
            id: `formskill:${actorFormDef.id}:${index}`,
            label: formSkill.name,
            enabled: true,
            sub: `气 0 · ${formSkill.description}`,
            iconSpec: this.entryIconSpec('skill', `formskill:${actorFormDef.id}:${index}`, formSkill.name),
            iconSize: 36,
            titleRight: '气 0',
            titleRightTone: 'normal',
            chips: [],
            desc: '',
            descColor: CSS.mist,
            reason: null,
            group: '形态招式',
          });
        });
      }
    } else if (kind === 'artifact') {
      // 只列本场携带的宝物（槽位顺序；仅 approved 条目），不再列全目录/未携带/未拥有。
      const approvedIds = new Set(activeTreasures().map((t) => t.id));
      const catalog = getTreasureEntries();
      const carried = this.state.treasureLoadout;
      for (let order = 0; order < carried.length; order += 1) {
        const id = carried[order]!;
        if (!approvedIds.has(id)) continue;
        const treasure = catalog.find((t) => t.id === id);
        if (!treasure) continue;
        const maxUses = treasure.usesPerBattle;
        const usesLeft = Math.max(0, maxUses - (this.state.artifactUses[treasure.id] ?? 0));
        const rarityMeta = TREASURE_RARITY_META[treasure.rarity];
        const slotIndex = this.battleTreasureSlots.indexOf(id);
        pushRow({
          id: treasure.id,
          label: treasure.name,
          enabled: usesLeft > 0,
          sub: usesLeft > 0 ? `次数 ${usesLeft}/${maxUses} · ${treasure.description}` : '次数已尽',
          exhausted: usesLeft <= 0,
          usesLeft,
          maxUses,
          slot: slotIndex >= 0 ? slotIndex : order,
          iconSpec: this.entryIconSpec('artifact', treasure.id, treasure.name),
          iconSize: 44,
          titleRight: usesLeft > 0 ? `次数 ${usesLeft}/${maxUses}` : '次数已尽',
          titleRightTone: usesLeft > 0 ? 'normal' : 'warn',
          stars: '★'.repeat(rarityMeta?.stars ?? 1),
          starsColor: rarityMeta?.color ?? CSS.goldBright,
          legacy: treasure.legacy === true,
          chips: entryEffectChips(treasure),
          desc: treasure.description,
          descColor: usesLeft > 0 ? CSS.mist : '#5f7487',
          rarity: treasure.rarity,
        });
      }
    } else if (kind === 'divine') {
      const approvedIds = new Set(activeDivineArtsFor(actor.id).map((d) => d.id));
      const actorForm = this.state.forms[actor.id];
      const actorFormDef = actorForm ? this.state.formDefs[actorForm.formId] : undefined;
      for (const art of getDivineArtEntries().filter((d) => d.holder === actor.id && d.mode === 'active')) {
        const approved = approvedIds.has(art.id);
        const cost = art.cost ?? 0;
        const maxUses = art.usesPerBattle ?? 0;
        const usesLeft = maxUses - (this.state.artifactUses[art.id] ?? 0);
        const afford = this.state.qi >= cost;
        const formBlocked = Boolean(actorFormDef?.limitations.disabledDivineIds?.includes(art.id));
        const ready = approved && usesLeft > 0 && afford && !formBlocked;
        pushRow({
          id: art.id,
          label: art.name,
          enabled: ready,
          pending: !approved,
          sub: formBlocked
            ? `形态限制（「${actorFormDef!.name}」中不可用）`
            : approved
              ? usesLeft <= 0
                ? '次数已尽'
                : !afford
                  ? `气不足（需 ${cost}）`
                  : `气 ${cost} · 次数 ${usesLeft}/${maxUses}`
              : '待核（候选区 · 内容审核中）',
          iconSpec: this.entryIconSpec('divine', art.id, art.name),
          iconSize: 36,
          titleRight: formBlocked
            ? '形态限制'
            : !approved
              ? '待核'
              : usesLeft <= 0
                ? '次数已尽'
                : afford
                  ? `气 ${cost} · 次数 ${usesLeft}/${maxUses}`
                  : `气不足 · 需 ${cost}`,
          titleRightTone: ready ? 'normal' : 'warn',
          chips: entryEffectChips(art),
          desc: approved ? (art.description ?? '') : '候选区 · 内容审核中',
          descColor: ready ? CSS.mist : '#5f7487',
        });
      }
    } else {
      const approvedIds = new Set(activeItemsFor(actor.id).map((e) => e.id));
      for (const item of getEquipmentEntries().filter((e) => e.type === 'item' && (e.holder === actor.id || e.holder === 'party'))) {
        const approved = approvedIds.has(item.id);
        const maxUses = item.usesPerBattle ?? 0;
        const usesLeft = maxUses - (this.state.itemUses[item.id] ?? 0);
        const ready = approved && usesLeft > 0;
        pushRow({
          id: item.id,
          label: item.name,
          enabled: ready,
          pending: !approved,
          sub: approved ? (usesLeft > 0 ? `次数 ${usesLeft}/${maxUses} · ${item.description}` : '次数已尽') : '待核（候选区 · 内容审核中）',
          iconSpec: this.entryIconSpec('item', item.id, item.name),
          iconSize: 36,
          titleRight: !approved ? '待核' : usesLeft > 0 ? `次数 ${usesLeft}/${maxUses}` : '次数已尽',
          titleRightTone: ready ? 'normal' : 'warn',
          chips: entryEffectChips(item),
          desc: approved ? (item.description ?? '') : '候选区 · 内容审核中',
          descColor: ready ? CSS.mist : '#5f7487',
        });
      }
    }
    if (kind === 'artifact' && slots.length === 0) return;

    const titleMap: Record<string, string> = { skill: '技能', artifact: '宝物', divine: '神通', item: '道具' };
    const title = titleMap[kind] ?? '';
    const panelWidth = 680;
    const panelLeft = 640 - panelWidth / 2;
    const rowWidth = 620;
    const rowLeft = 640 - rowWidth / 2;
    const textX = rowLeft + 72;
    const textWidth = rowWidth - 72 - 16;
    const chipFont = { fontFamily: FONTS.body, fontSize: 11, fontStyle: 'bold' };
    const rowGap = kind === 'skill' ? 4 : 8;
    const headerHeight = 24;
    const chipLinesFor = (chips: EntryEffectChip[]): { chip: EntryEffectChip; x: number; width: number }[][] => {
      const chipWidths = chips.map((chip) => measureTextWidth(chip.text, chipFont) + 16);
      const lines: { chip: EntryEffectChip; x: number; width: number }[][] = [];
      let current: { chip: EntryEffectChip; x: number; width: number }[] = [];
      let cursorX = 0;
      chips.forEach((chip, index) => {
        const width = chipWidths[index]!;
        if (current.length > 0 && cursorX + width > textWidth) {
          lines.push(current);
          current = [];
          cursorX = 0;
        }
        current.push({ chip, x: cursorX, width });
        cursorX += width + 8;
      });
      if (current.length > 0) lines.push(current);
      return lines;
    };
    const prepared = slots.map((slot) => {
      if (slot.kind === 'header') {
        return { kind: 'header' as const, label: slot.label, height: headerHeight };
      }
      const row = slot.row;
      const chipLines = chipLinesFor(row.chips);
      if (kind === 'skill') {
        const chipsHeight = chipLines.length > 0 ? chipLines.length * 24 : 0;
        const height = Math.max(56, row.iconSize + 16, 34 + chipsHeight + 4);
        return { kind: 'row' as const, row, height, descLines: [] as string[], chipLines, descTop: 32 };
      }
      const descLines = row.desc ? wrapTextByWidth(row.desc, textWidth, { fontFamily: FONTS.body, fontSize: 12 }) : [];
      const chipsHeight = chipLines.length > 0 ? chipLines.length * 20 + (chipLines.length - 1) * 4 : 0;
      const descTop = 32 + (chipsHeight > 0 ? chipsHeight + 6 : 0);
      const descHeight = descLines.length * 16;
      const rowHeight = Math.max(56, descTop + descHeight + 8, row.iconSize + 16);
      return { kind: 'row' as const, row, height: rowHeight, descLines, chipLines, descTop };
    });
    const contentTop = kind === 'skill' ? 82 : 96;
    const footerSpace = kind === 'skill' ? 62 : 70;
    const blockHeight = (count: number): number =>
      prepared
        .slice(0, count)
        .reduce((sum, slot, index) => sum + slot.height + (index > 0 ? rowGap : 0), 0);
    let fitCount = prepared.length;
    while (fitCount > 1 && contentTop + blockHeight(fitCount) + footerSpace > GAME_HEIGHT - 12) fitCount -= 1;
    const fitted = prepared.slice(0, fitCount);
    const rowsHeight = blockHeight(fitCount);
    const panelH = contentTop + (fitted.length > 0 ? rowsHeight : 48) + footerSpace;
    const panelTop = Math.round((GAME_HEIGHT - panelH) / 2);
    const root = this.add.container(0, 0).setDepth(420).setAlpha(0);
    const scrim = this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040b13, 0.7).setInteractive();
    scrim.on('pointerup', () => this.closeSystemMenu());
    root.add(scrim);
    const g = this.add.graphics();
    drawPanel(g, {
      x: panelLeft, y: panelTop, width: panelWidth, height: panelH, fill: COLORS.ink, fillAlpha: 0.98,
      border: COLORS.gold, borderAlpha: 0.9, borderWidth: 2, radius: 18, shadow: true, shadowAlpha: 0.5,
      innerBorder: true, innerBorderAlpha: 0.3, innerInset: 8, corners: true, cornerLength: 14,
    });
    root.add(g);
    const titleLabel = spaced(`${title} · ${actor.name}`, ' ');
    const titleObj = this.add
      .text(640, panelTop + 46, titleLabel, {
        fontFamily: FONTS.title, fontSize: '26px', fontStyle: 'bold', color: CSS.goldPale,
      })
      .setOrigin(0.5);
    root.add(titleObj);
    // 菜单标题左侧类别小图标（技能/宝物/神通/道具），与行动按钮图标同一套矢量图形。
    const categoryIcon = createActionIcon(this, kind, 24, CSS.goldPale);
    categoryIcon.setPosition(640 - titleObj.width / 2 - 22, panelTop + 46);
    root.add(categoryIcon);
    const menuRows: NonNullable<CombatScene['menuUi']>['rows'] = [];
    if (fitted.length === 0) {
      root.add(
        this.add
          .text(640, panelTop + 120, '该体系暂无条目（待内容审核入库）', {
            fontFamily: FONTS.body, fontSize: '18px', color: CSS.mist,
          })
          .setOrigin(0.5),
      );
    } else {
      let cursor = panelTop + contentTop;
      for (const slot of fitted) {
        if (slot.kind === 'header') {
          root.add(
            this.add
              .text(rowLeft + 6, cursor + slot.height / 2, `— ${slot.label} —`, {
                fontFamily: FONTS.kai, fontSize: '14px', fontStyle: 'bold', color: CSS.goldPale,
              })
              .setOrigin(0, 0.5),
          );
          cursor += slot.height + rowGap;
          continue;
        }
        const row = slot.row;
        const rowTop = cursor;
        cursor += slot.height + rowGap;
        const rect = { x: 640, y: rowTop + slot.height / 2, width: rowWidth, height: slot.height };
        const rg = this.add.graphics();
        rg.fillStyle(row.enabled ? 0x1a3248 : 0x0e1d2c, 1);
        rg.fillRoundedRect(rowLeft, rowTop, rowWidth, slot.height, 10);
        rg.lineStyle(1.4, row.enabled ? 0xd4a017 : 0x3c4f63, row.enabled ? 0.9 : 0.5);
        rg.strokeRoundedRect(rowLeft, rowTop, rowWidth, slot.height, 10);
        root.add(rg);
        // V2.4.1：条目图标（宝物真图徽章 / 技能·神通·道具印章字）；置灰条目整体降透明。
        const badge = createEntryBadge(this, row.iconSpec, row.iconSize, { dim: !row.enabled });
        badge.container.setPosition(rowLeft + 12 + row.iconSize / 2, rowTop + 12 + row.iconSize / 2);
        root.add(badge.container);
        const labelText = row.label + (row.pending ? ' · 待核' : '');
        const titleColor = row.enabled ? CSS.paperWarm : '#8fa3b3';
        root.add(
          this.add
            .text(textX, rowTop + 18, labelText, {
              fontFamily: FONTS.title, fontSize: '19px', fontStyle: 'bold', color: titleColor,
            })
            .setOrigin(0, 0.5),
        );
        // 名称后的星级 / 旧版标签
        let suffixX = textX + measureTextWidth(labelText, { fontFamily: FONTS.title, fontSize: 19, fontStyle: 'bold' }) + 8;
        if (row.stars) {
          const starsText = this.add
            .text(suffixX, rowTop + 19, row.stars, {
              fontFamily: FONTS.body, fontSize: '13px', color: row.starsColor ?? CSS.goldBright,
            })
            .setOrigin(0, 0.5);
          root.add(starsText);
          suffixX += starsText.width + 8;
        }
        if (row.legacy) {
          const legacyText = this.add
            .text(suffixX, rowTop + 19, '旧版珍藏', {
              fontFamily: FONTS.body, fontSize: '11px', color: '#ffd76b',
              backgroundColor: 'rgba(212,160,23,0.16)', padding: { left: 5, right: 5, top: 2, bottom: 2 },
            })
            .setOrigin(0, 0.5);
          root.add(legacyText);
          suffixX += legacyText.width + 8;
        }
        // 右侧资源/状态（气、次数、不足/待核/次数已尽）
        root.add(
          this.add
            .text(rowLeft + rowWidth - 14, rowTop + 19, row.titleRight, {
              fontFamily: FONTS.body, fontSize: '12px', fontStyle: 'bold',
              color: row.titleRightTone === 'warn' ? '#ffb3a8' : (row.enabled ? CSS.goldPale : '#8fa3b3'),
            })
            .setOrigin(1, 0.5),
        );
        // 效果胶囊：主效果 + 附加效果（附加效果单独高亮，不再只埋在长描述里）
        let chipTop = rowTop + 34;
        for (const line of slot.chipLines) {
          for (const chipItem of line) {
            const colors = this.effectChipColors(chipItem.chip.tone, row.enabled);
            const cg = this.add.graphics();
            cg.fillStyle(colors.bg, 0.95);
            cg.fillRoundedRect(textX + chipItem.x, chipTop, chipItem.width, 20, 5);
            cg.lineStyle(1, colors.border, 0.9);
            cg.strokeRoundedRect(textX + chipItem.x, chipTop, chipItem.width, 20, 5);
            root.add(cg);
            root.add(
              this.add
                .text(textX + chipItem.x + 8, chipTop + 10, chipItem.chip.text, {
                  fontFamily: FONTS.body, fontSize: '11px', fontStyle: 'bold', color: colors.text,
                })
                .setOrigin(0, 0.5),
            );
          }
          chipTop += 24;
        }
        if (slot.descLines.length > 0) {
          const descText = this.add
            .text(textX, rowTop + slot.descTop, slot.descLines.join('\n'), {
              fontFamily: FONTS.body, fontSize: '12px', color: row.descColor, align: 'left', lineSpacing: 0,
            })
            .setOrigin(0, 0);
          // 行距校准到 16px（Phaser 自然行高≈15px；避免旧版 rowHeight 按 16 预留却实际 18px 的溢出）。
          const naturalPitch = descText.height / slot.descLines.length;
          descText.setLineSpacing(Math.max(0, 16 - naturalPitch));
          root.add(descText);
        }
        const zone = this.add.zone(640, rowTop + slot.height / 2, rowWidth, slot.height).setInteractive({ useHandCursor: row.enabled });
        root.add(zone);
        if (row.enabled) {
          zone.on('pointerup', () => this.chooseSystemEntry(kind, actor.id, row.id));
        }
        menuRows.push({
          id: row.id,
          label: row.label,
          enabled: row.enabled,
          rect,
          sub: row.sub,
          ...(row.usesLeft !== undefined ? { usesLeft: row.usesLeft } : {}),
          ...(row.maxUses !== undefined ? { maxUses: row.maxUses } : {}),
          ...(row.slot !== undefined ? { slot: row.slot } : {}),
          iconKind: kind,
          iconGlyph: badge.glyph,
          iconUsesArt: badge.usesArt,
          iconTone: badge.tone,
          ...(row.rarity ? { rarity: row.rarity } : {}),
          effectChips: row.chips.map((chip) => ({ key: chip.key, text: chip.text, tone: chip.tone })),
          reason: row.reason ?? null,
          group: row.group,
        });
      }
    }
    const closeButton = createButton(this, {
      x: 640,
      y: panelTop + panelH - 36,
      width: 160,
      height: 40,
      label: '返回',
      variant: 'ghost',
      fontSize: 18,
      plain: true,
      parent: root,
      onClick: () => this.closeSystemMenu(),
    });
    this.menuUi = { root, kind, title, rows: menuRows, closeRect: { ...closeButton.rect } };
    this.tweens.add({ targets: root, alpha: 1, duration: 140, ease: 'Sine.easeOut' });
    this.updateDebug();
  }

  private chooseSystemEntry(kind: 'skill' | 'artifact' | 'divine' | 'item', actorId: string, entryId: string): void {
    if (!this.menuUi || this.state.phase !== 'party') return;
    // 伪造保护：宝物必须在本场携带列表中（领域层 resolvePartyAction / executeSystemAction 亦会兜底拒绝）。
    if (kind === 'artifact' && !this.state.treasureLoadout.includes(entryId)) {
      this.closeSystemMenu();
      return;
    }
    const actor = this.state.party.find((u) => u.id === actorId);
    if (actor && this.isIncapacitated(actor)) {
      this.closeSystemMenu();
      this.resolveIncapacitatedPartyTurn();
      return;
    }
    audio.playSfx('ui-confirm');
    if (kind === 'skill') {
      // 收法回常身：不答题不耗气
      if (entryId === '__dismiss__') {
        this.closeSystemMenu();
        this.resolveDismissForm(actorId);
        return;
      }
      const skill = getSkillEntries().find((s) => s.id === entryId);
      this.closeSystemMenu();
      // 变化类：先出形态选择子面板（取消不消耗）；其余技能进入目标/答题流程
      if (skill && (skill.formChoices ?? []).length > 0) {
        this.openFormPick(actorId, skill);
        return;
      }
      this.beginSkillTargetFlow(actorId, entryId, null);
      return;
    }
    this.closeSystemMenu();
    const entryName = this.entryNameFor(kind, entryId);
    if (entryName) {
      this.setTicker(`第 ${this.state.round} 回合 · ${actor?.name ?? ''} ${ACTION_LABELS[kind]}「${entryName}」—— 答对生效，连对更强`);
    }
    const question = this.pool.draw(tagForActionKind(kind));
    this.openQuestion(this.toDisplayQuestion(question), {
      intent: { kind, actorId, targetId: this.firstAliveEnemyId(), entryId },
    });
  }

  // ---------------------------------------------------------------------------
  // 技能册：可用性 / 目标与形态选择流程（issue #4 §8.1）
  // ---------------------------------------------------------------------------

  /** 目标类型标签（菜单行显示用）。 */
  private static readonly TARGET_LABELS: Record<SkillTarget, string> = {
    'single-enemy': '单体敌方',
    'all-enemies': '全体敌方',
    'random-enemy': '随机敌方',
    self: '自身',
    'single-ally': '单体友方',
    'all-allies': '全体友方',
    'lowest-ally': '濒危友方',
    none: '无目标',
  };

  /** 缺省 target 推导（与引擎 deriveSkillTarget 同口径；仅显示用，执行仍以引擎为准）。 */
  private skillTargetType(skill: SkillRpgDef): SkillTarget {
    if (skill.target) return skill.target;
    const effect = (skill.effects?.length ? skill.effects : [skill.effect])[0];
    const scope = effect?.scope;
    if (scope === 'all-enemies') return 'all-enemies';
    if (scope === 'party') return 'all-allies';
    if (scope === 'lowest') return 'lowest-ally';
    if (scope === 'self') return 'self';
    if (effect && (effect.kind === 'heal' || effect.kind === 'buff' || effect.kind === 'revive')) return 'single-ally';
    return 'single-enemy';
  }

  /** 技能合法目标（单体类）；targetHolder（紧箍咒 → 仅悟空）在此过滤。 */
  private legalTargetsForSkill(skill: SkillRpgDef): { needsPick: boolean; ids: string[] } {
    const type = this.skillTargetType(skill);
    if (type === 'single-enemy') {
      return { needsPick: true, ids: this.state.enemies.filter((u) => u.hp > 0).map((u) => u.id) };
    }
    if (type === 'single-ally') {
      const holder = (skill.effects?.length ? skill.effects : [skill.effect]).find((effect) => effect?.targetHolder)?.targetHolder;
      const ids = this.state.party.filter((u) => u.hp > 0 && (!holder || u.id === holder)).map((u) => u.id);
      return { needsPick: true, ids };
    }
    return { needsPick: false, ids: [] };
  }

  /** 菜单行可用性与禁用原因（顺序与引擎门禁一致：形态 → 次数 → 冷却 → 目标 → 气）。 */
  private skillAvailability(skill: SkillRpgDef, actor: UnitStats): { enabled: boolean; reason: string | null } {
    const actorForm = this.state.forms[actor.id];
    const formDef = actorForm ? this.state.formDefs[actorForm.formId] : undefined;
    if (formDef) {
      const category = skill.category ?? '招式';
      const limited =
        (formDef.limitations.disabledSkillIds ?? []).includes(skill.id) ||
        (formDef.limitations.disabledCategories ?? []).includes(category);
      if (limited) return { enabled: false, reason: `形态限制（「${formDef.name}」中不可用）` };
    }
    if (actor.statuses.some((status) => status.kind === 'sealed') && (skill.category ?? '招式') === '招式') {
      return { enabled: false, reason: '兵器被收（无法使用招式）' };
    }
    if (skill.usesPerBattle !== undefined && (this.state.skillUses[actor.id]?.[skill.id] ?? 0) >= skill.usesPerBattle) {
      return { enabled: false, reason: '次数已尽' };
    }
    const cooldown = this.state.skillCooldowns[actor.id]?.[skill.id] ?? 0;
    if (cooldown > 0) return { enabled: false, reason: `冷却中（剩${cooldown}）` };
    const targets = this.legalTargetsForSkill(skill);
    if (targets.needsPick && targets.ids.length === 0) return { enabled: false, reason: '无合法目标' };
    if (this.state.qi < skill.cost) return { enabled: false, reason: `气不足（需 ${skill.cost}）` };
    return { enabled: true, reason: null };
  }

  /** 菜单行元信息：气耗 / 冷却（存储值即剩余自己行动数）/ 本场剩余次数 / 目标类型 / 一句话效果。 */
  private skillRowMeta(skill: SkillRpgDef, actor: UnitStats): string {
    const parts = [`气 ${skill.cost}`];
    if (skill.cooldownTurns !== undefined) parts.push(`冷却 ${skill.cooldownTurns}`);
    if (skill.usesPerBattle !== undefined) {
      const used = this.state.skillUses[actor.id]?.[skill.id] ?? 0;
      parts.push(`本场剩 ${Math.max(0, skill.usesPerBattle - used)}/${skill.usesPerBattle}`);
    }
    parts.push(CombatScene.TARGET_LABELS[this.skillTargetType(skill)]);
    return `${parts.join(' · ')} · ${skill.description}`;
  }

  /** 形态招式是否需要敌方单体选择（damage/debuff/control 且非自身/全体）。 */
  private formSkillNeedsTarget(effect: CombatFormDef['formSkills'][number]['effect']): boolean {
    if (effect.kind !== 'damage' && effect.kind !== 'debuff' && effect.kind !== 'control') return false;
    return effect.scope !== 'self' && effect.scope !== 'all-enemies';
  }

  /** 选技能（或选完形态）后的目标流程：单目标自动选中，多目标高亮点选，无目标直接答题。 */
  private beginSkillTargetFlow(actorId: string, entryId: string, formId: string | null): void {
    const actor = this.state.party.find((u) => u.id === actorId);
    if (!actor) return;
    let needsPick = false;
    let legalIds: string[] = [];
    const formSkillMatch = /^formskill:([^:]+):(\d+)$/.exec(entryId);
    if (formSkillMatch) {
      const formDef = this.state.formDefs[formSkillMatch[1]!];
      const spec = formDef?.formSkills[Number(formSkillMatch[2])];
      if (!spec) return;
      if (this.formSkillNeedsTarget(spec.effect)) {
        needsPick = true;
        legalIds = this.state.enemies.filter((u) => u.hp > 0).map((u) => u.id);
      }
    } else {
      const skill = getSkillEntries().find((s) => s.id === entryId);
      if (!skill) return;
      const targets = this.legalTargetsForSkill(skill);
      needsPick = targets.needsPick;
      legalIds = targets.ids;
    }
    if (needsPick && legalIds.length === 0) {
      showToast(this, '无合法目标', { y: 700, duration: 1600 });
      return;
    }
    if (needsPick && legalIds.length > 1) {
      this.openTargetPick(actorId, entryId, formId, legalIds);
      return;
    }
    const targetId = needsPick ? (legalIds[0] ?? null) : this.defaultSkillTargetId(actorId, entryId);
    this.openSkillQuestion(actorId, entryId, targetId, formId);
  }

  /** 非单体选择的默认目标（保持旧行为：敌方类取首个存活敌人；自身取行动者；其余交给引擎解析）。 */
  private defaultSkillTargetId(actorId: string, entryId: string): string | null {
    const skill = getSkillEntries().find((s) => s.id === entryId);
    if (!skill) return null;
    const type = this.skillTargetType(skill);
    if (type === 'all-enemies' || type === 'random-enemy') return this.firstAliveEnemyId();
    if (type === 'self') return actorId;
    return null;
  }

  /** 进入技能答题（intent 携带 targetId/formId；答错按技能失败规则结算）。 */
  private openSkillQuestion(actorId: string, entryId: string, targetId: string | null, formId: string | null): void {
    const actor = this.state.party.find((u) => u.id === actorId);
    if (!actor) return;
    const entryName = this.entryNameFor('skill', entryId);
    this.setTicker(`第 ${this.state.round} 回合 · ${actor.name} 施展「${entryName}」—— 点击其头顶选项作答`);
    const question = this.pool.draw(tagForActionKind('skill'));
    this.openQuestion(this.toDisplayQuestion(question), {
      intent: { kind: 'skill', actorId, targetId, entryId, ...(formId ? { formId } : {}) },
    });
  }

  /** 目标选择态：合法目标加高亮框与可点 zone；Esc/点空白取消（不消耗任何资源）。 */
  private openTargetPick(actorId: string, entryId: string, formId: string | null, legalIds: string[]): void {
    const root = this.add.container(0, 0).setDepth(390);
    // 点空白取消（后加的合法目标 zone 在其之上，优先响应）
    const cancelZone = this.add.zone(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT).setInteractive();
    cancelZone.on('pointerup', () => this.cancelTargetPick());
    root.add(cancelZone);
    const entryName = this.entryNameFor('skill', entryId);
    for (const id of legalIds) {
      const view = this.unitViews.get(id);
      if (!view) continue;
      const highlight = this.add.graphics();
      highlight.fillStyle(0xffd76b, 0.12);
      highlight.fillEllipse(view.baseX, view.baseY + 2, 126, 32);
      highlight.lineStyle(2.4, 0xffd76b, 0.95);
      highlight.strokeEllipse(view.baseX, view.baseY + 2, 126, 32);
      root.add(highlight);
      root.add(
        this.add
          .text(view.baseX, view.baseY - view.artHeight - 26, '目标', {
            fontFamily: FONTS.title, fontSize: '16px', fontStyle: 'bold', color: '#ffe7ae',
            stroke: '#1a0f08', strokeThickness: 3,
          })
          .setOrigin(0.5),
      );
      const zone = this.add
        .zone(view.baseX, view.baseY - view.artHeight / 2, 130, view.artHeight + 46)
        .setInteractive({ useHandCursor: true });
      zone.on('pointerup', (_pointer: Phaser.Input.Pointer, _x: number, _y: number, event: Phaser.Types.Input.EventData) => {
        event.stopPropagation();
        this.confirmTargetPick(actorId, entryId, formId, id);
      });
      root.add(zone);
    }
    root.add(
      this.add
        .text(640, 616, `选择「${entryName}」的目标 · 点高亮单位选定，Esc/点空白取消（不消耗）`, {
          fontFamily: FONTS.body, fontSize: '15px', color: '#ffe7ae',
          stroke: '#1a0f08', strokeThickness: 3,
        })
        .setOrigin(0.5),
    );
    this.targetPickUi = { root, entryId, formId, legalTargetIds: legalIds };
    this.setTicker(`第 ${this.state.round} 回合 · 选择「${entryName}」的目标（取消不消耗气/次数）`);
    this.updateDebug();
  }

  private confirmTargetPick(actorId: string, entryId: string, formId: string | null, targetId: string): void {
    if (!this.targetPickUi) return;
    audio.playSfx('ui-confirm');
    this.targetPickUi.root.destroy(true);
    this.targetPickUi = null;
    this.openSkillQuestion(actorId, entryId, targetId, formId);
  }

  private cancelTargetPick(): void {
    if (!this.targetPickUi) return;
    audio.playSfx('ui-click');
    this.targetPickUi.root.destroy(true);
    this.targetPickUi = null;
    this.updateDebug();
  }

  /** 形态选择子面板：名称/出处/持续/属性增减/形态招式/禁用提示；取消不消耗。 */
  private openFormPick(actorId: string, skill: SkillRpgDef): void {
    const forms = (skill.formChoices ?? [])
      .map((id) => this.state.formDefs[id])
      .filter((form): form is CombatFormDef => Boolean(form));
    if (forms.length === 0) {
      this.beginSkillTargetFlow(actorId, skill.id, null);
      return;
    }
    const cardH = 96;
    const gap = 8;
    const panelH = 92 + forms.length * (cardH + gap) + 66;
    const top = (GAME_HEIGHT - panelH) / 2;
    const root = this.add.container(0, 0).setDepth(430).setAlpha(0);
    const scrim = this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040b13, 0.7).setInteractive();
    scrim.on('pointerup', () => this.cancelFormPick());
    root.add(scrim);
    const g = this.add.graphics();
    drawPanel(g, {
      x: 280, y: top, width: 720, height: panelH, fill: COLORS.ink, fillAlpha: 0.98,
      border: COLORS.gold, borderAlpha: 0.9, borderWidth: 2, radius: 18, shadow: true, shadowAlpha: 0.5,
      innerBorder: true, innerBorderAlpha: 0.3, innerInset: 8, corners: true, cornerLength: 14,
    });
    root.add(g);
    root.add(
      this.add
        .text(640, top + 36, spaced(`变化 · ${skill.name} · 选择形态`, ' '), {
          fontFamily: FONTS.title, fontSize: '24px', fontStyle: 'bold', color: CSS.goldPale,
        })
        .setOrigin(0.5),
    );
    this.formPickUi = { root, skillId: skill.id, formIds: forms.map((form) => form.id), iconIds: [] };
    forms.forEach((form, index) => {
      const cardTop = top + 62 + index * (cardH + gap);
      const cg = this.add.graphics();
      cg.fillStyle(0x1a3248, 1);
      cg.fillRoundedRect(308, cardTop, 664, cardH, 12);
      cg.lineStyle(1.4, 0xd4a017, 0.85);
      cg.strokeRoundedRect(308, cardTop, 664, cardH, 12);
      root.add(cg);
      const chapter = form.source.chapter.split('「')[0] ?? form.source.chapter;
      root.add(
        this.add
          .text(392, cardTop + 20, `${form.name} · ${chapter}`, {
            fontFamily: FONTS.title, fontSize: '18px', fontStyle: 'bold', color: CSS.paperWarm,
          })
          .setOrigin(0, 0.5),
      );
      root.add(
        this.add
          .text(952, cardTop + 20, `持续 ${form.durationOwnTurns} 行动`, {
            fontFamily: FONTS.body, fontSize: '13px', color: CSS.goldPale,
          })
          .setOrigin(1, 0.5),
      );
      const statParts: string[] = [];
      if (form.statMods.atkPct) statParts.push(`攻 +${Math.round(form.statMods.atkPct * 100)}%`);
      if (form.statMods.dmgTakenPct) statParts.push(`受击 −${Math.round(form.statMods.dmgTakenPct * 100)}%`);
      if (form.statMods.dodgeFirstHit) statParts.push('首击必闪');
      const stats = statParts.length > 0 ? statParts.join(' · ') : '无属性增减';
      root.add(
        this.add
          .text(392, cardTop + 44, `${stats} · 普攻「${form.basicAttack.name}」`, {
            fontFamily: FONTS.body, fontSize: '13px', color: CSS.mist,
          })
          .setOrigin(0, 0.5),
      );
      const skillNames = form.formSkills.map((formSkill) => formSkill.name).join('、') || '无';
      const disabledNames = (form.limitations.disabledSkillIds ?? [])
        .map((id) => getSkillEntries().find((s) => s.id === id)?.name ?? id)
        .join('、');
      const limitedParts = [
        ...(form.limitations.disabledCategories ?? []).map((category) => `${category}类`),
        ...(disabledNames ? [disabledNames] : []),
        ...(form.limitations.allowDefend === false ? ['防御'] : []),
      ];
      root.add(
        this.add
          .text(392, cardTop + 66, `招式：${skillNames} ｜ 禁用：${limitedParts.length > 0 ? limitedParts.join('、') : '无'}`, {
            fontFamily: FONTS.body, fontSize: '12px', color: CSS.mist,
          })
          .setOrigin(0, 0.5),
      );
      this.mountFormPickIcon(form.id);
      const zone = this.add.zone(640, cardTop + cardH / 2, 664, cardH).setInteractive({ useHandCursor: true });
      root.add(zone);
      zone.on('pointerup', () => this.confirmFormPick(actorId, skill.id, form.id));
    });
    createButton(this, {
      x: 640, y: top + panelH - 34, width: 160, height: 40, label: '取消', variant: 'ghost', fontSize: 18, plain: true,
      parent: root, onClick: () => this.cancelFormPick(),
    });
    const missingIconIds = forms.map((form) => form.id).filter((id) => !this.formPickUi?.iconIds.includes(id));
    if (missingIconIds.length > 0) {
      const token = this.fxRunToken;
      void this.ensureFormArt(['icon'], missingIconIds, token).then(() => {
        if (!this.sys.isActive() || token !== this.fxRunToken || this.formPickUi?.root !== root) return;
        for (const formId of missingIconIds) this.mountFormPickIcon(formId);
        this.updateDebug();
      });
    }
    this.tweens.add({ targets: root, alpha: 1, duration: 140, ease: 'Sine.easeOut' });
    this.setTicker(`第 ${this.state.round} 回合 · 选择「${skill.name}」的变化形态（取消不消耗）`);
    this.updateDebug();
  }

  private confirmFormPick(actorId: string, skillId: string, formId: string): void {
    if (!this.formPickUi) return;
    audio.playSfx('ui-confirm');
    this.formPickUi.root.destroy(true);
    this.formPickUi = null;
    // 变化类 target 为 none：选定形态后直接进入答题（需要目标时仍走目标流程）
    this.beginSkillTargetFlow(actorId, skillId, formId);
  }

  private cancelFormPick(): void {
    if (!this.formPickUi) return;
    audio.playSfx('ui-click');
    this.formPickUi.root.destroy(true);
    this.formPickUi = null;
    this.updateDebug();
  }

  /** 收法回常身：不答题不耗气，直接解除形态并让位（事件走阶段演出管线）。 */
  private resolveDismissForm(actorId: string): void {
    if (this.state.phase !== 'party' || this.state.result || this.presentationBusy) return;
    const eventsStart = this.state.events.length;
    const snapshot = this.capturePerformanceSnapshot();
    this.state = resolvePartyAction(this.state, { kind: 'skill', actorId, targetId: null, dismissForm: true }, false);
    const newEvents = this.state.events.slice(eventsStart);
    this.playedEventCount = this.state.events.length;
    const latest = this.state.events[this.state.events.length - 1];
    this.pendingTicker = latest?.text ?? null;
    this.animator.fastCombat = this.fastCombat;
    this.animator.reducedMotion = this.reducedMotion;
    this.animator.lowEnd = this.lowEnd;
    const phasePlan = planPhaseEvents(
      this.animator,
      { events: newEvents, units: this.buildUnits(), snapshot, triggeredPassives: [...this.passiveTriggered] },
      ANIMS,
      PRESENTATION,
    );
    this.notePlanPassiveCues(phasePlan);
    if (phasePlan) {
      this.lastSyncView = this.snapshotSyncView(snapshot);
      this.playPerformance(phasePlan, () => this.afterPerformance());
      return;
    }
    this.updateRoster();
    this.updateHud();
    this.paintActiveActor();
    this.flushPendingTicker();
    if (this.state.result) {
      this.finishBattle();
      return;
    }
    if (this.state.phase === 'enemy') {
      this.runNextEnemyStep();
      return;
    }
    if (this.resolveIncapacitatedPartyTurn()) return;
    this.updateDebug();
  }

  private closeSystemMenu(): void {
    if (!this.menuUi) return;
    this.menuUi.root.destroy(true);
    this.menuUi = null;
    this.updateDebug();
  }

  private toDisplayQuestion(question: { id: string; stem: string; tag: string; options: { text: string; isCorrect: boolean }[] }): {
    id: string;
    stem: string;
    tag: string;
    options: { displayKey: string; text: string; isCorrect: boolean }[];
  } {
    return {
      id: question.id,
      stem: question.stem,
      tag: question.tag,
      options: question.options.map((option, index) => ({
        displayKey: String.fromCharCode(65 + index),
        text: option.text,
        isCorrect: option.isCorrect,
      })),
    };
  }

  private firstAliveEnemyId(): string | null {
    const alive = this.state.enemies.find((u) => u.hp > 0);
    return alive?.id ?? null;
  }

  /** 题卷头部上下文：行动=角色 · 行动类型[ · 名称/目标]；防守=防守 · 来敌来袭[ · 敌方技能]。 */
  private headerInfoFor(pending: QuestionUi['pending']): ReturnType<typeof buildQuestionHeader> {
    if (pending && 'intent' in pending) {
      const intent = pending.intent;
      const actor = this.state.party.find((u) => u.id === intent.actorId);
      const target = intent.targetId ? this.state.enemies.find((u) => u.id === intent.targetId) : undefined;
      const actionKind: QuestionActionKind = intent.kind === 'flee' ? 'attack' : intent.kind;
      return buildQuestionHeader({
        kind: 'action',
        actorName: actor?.name ?? '',
        actionKind,
        entryName: this.entryNameFor(intent.kind, intent.entryId ?? null),
        targetName: target?.name ?? this.state.enemies.find((u) => u.hp > 0)?.name ?? '',
        enemyName: target?.name,
      });
    }
    const defense = pending && 'defense' in pending ? pending.defense : null;
    const enemy = defense ? this.state.enemies.find((u) => u.id === defense.enemyId) : undefined;
    return buildQuestionHeader({
      kind: 'defense',
      enemyName: enemy?.name ?? '',
      skillName: defense?.skill?.name,
    });
  }

  /** 题卷打开时：隐藏底部行动菜单、暂停/隐藏滚动字幕与旧提示；单位向两侧收拢。 */
  private hideUiForQuestion(): void {
    this.setActionMenuVisible(false);
    if (this.ticker) {
      this.ticker.setVisible(false);
      try {
        this.tickerTween?.pause();
      } catch {
        // tween 已结束/已销毁
      }
    }
    this.noTreasureHint?.setVisible(false);
    this.compactRosterForQuestion();
  }

  /** 题卷关闭后恢复行动菜单/提示/字幕，并把收拢的单位还原到原站位（保证动作演出坐标正确）。 */
  private restoreUiAfterQuestion(): void {
    this.restoreRosterAfterQuestion();
    this.setActionMenuVisible(true);
    if (this.ticker) {
      this.ticker.setVisible(true);
      try {
        this.tickerTween?.resume();
      } catch {
        // tween 已结束/已销毁
      }
    }
  }

  private stopRosterCompactTweens(): void {
    for (const tween of this.rosterCompactTweens) {
      try {
        tween.stop();
      } catch {
        // 已结束
      }
    }
    this.rosterCompactTweens = [];
  }

  /** 若入场 tween 尚未完成（极早作答/开局立刻开卷），先落到基础站位并结束入场等待，避免与收拢 tween 抢 x。 */
  private finishRosterEntranceNow(): void {
    if (this.rosterEntrance.done) return;
    for (const tween of this.rosterEntranceTweens) {
      try {
        tween.stop();
      } catch {
        // 已结束
      }
    }
    this.rosterEntranceTweens = [];
    for (const view of this.unitViews.values()) {
      view.container.setPosition(view.baseX, view.baseY).setAlpha(1);
      view.ui.setPosition(view.baseX, view.baseY).setAlpha(1);
    }
    this.finishRosterEntrance();
  }

  /** 题卷打开时收拢单位：我方在左（4/5 人两排）、敌方在右；名字牌/血条保持原尺寸，立绘缩放 0.72/0.85。 */
  private compactRosterForQuestion(): void {
    this.finishRosterEntranceNow();
    this.stopRosterCompactTweens();
    const dock = computeQuestionRosterDock(this.state.party.length, this.state.enemies.length);
    const duration = this.reducedMotion || this.fastCombat ? 0 : 160;
    const place = (view: UnitView, slot: QuestionRosterSlot): void => {
      for (const tween of view.motionTweens) {
        try {
          tween.stop();
        } catch {
          // 已结束
        }
      }
      view.motionTweens = [];
      view.container.setPosition(view.baseX, view.baseY);
      view.ui.setPosition(view.baseX, view.baseY);
      if (view.art) view.art.setScale(view.baseScale).setAngle(0);
      view.fallback.setScale(1);
      const compactScale = slot.artScale;
      if (duration <= 0) {
        view.container.setPosition(slot.x, slot.y);
        view.ui.setPosition(slot.x, slot.y);
        if (view.art) view.art.setScale(view.baseScale * compactScale);
        else view.fallback.setScale(compactScale);
        return;
      }
      const moveContainer = this.tweens.add({
        targets: view.container,
        x: slot.x,
        y: slot.y,
        duration,
        ease: 'Sine.easeOut',
        // 收拢动画结束后刷新调试快照（单位 x/y 反映题卷打开时的收拢站位）。
        onComplete: () => {
          if (this.sys.isActive() && this.questionUi) this.updateDebug();
        },
      });
      const moveUi = this.tweens.add({ targets: view.ui, x: slot.x, y: slot.y, duration, ease: 'Sine.easeOut' });
      this.rosterCompactTweens.push(moveContainer, moveUi);
      if (view.art) {
        const scaleTween = this.tweens.add({
          targets: view.art, scaleX: view.baseScale * compactScale, scaleY: view.baseScale * compactScale, duration, ease: 'Sine.easeOut',
        });
        this.rosterCompactTweens.push(scaleTween);
      } else {
        const scaleTween = this.tweens.add({ targets: view.fallback, scaleX: compactScale, scaleY: compactScale, duration, ease: 'Sine.easeOut' });
        this.rosterCompactTweens.push(scaleTween);
      }
    };
    this.state.party.forEach((unit, index) => {
      const view = this.unitViews.get(unit.id);
      const slot = dock.party[index];
      if (view && slot) place(view, slot);
    });
    this.state.enemies.forEach((unit, index) => {
      const view = this.unitViews.get(unit.id);
      const slot = dock.enemies[index];
      if (view && slot) place(view, slot);
    });
  }

  /** 关闭题卷：立即还原单位站位/立绘缩放（演出前必须回到 baseX/baseY，不能等 tween）。 */
  private restoreRosterAfterQuestion(): void {
    this.stopRosterCompactTweens();
    for (const view of this.unitViews.values()) {
      for (const tween of view.motionTweens) {
        try {
          tween.stop();
        } catch {
          // 已结束
        }
      }
      view.motionTweens = [];
      view.container.setPosition(view.baseX, view.baseY);
      view.ui.setPosition(view.baseX, view.baseY);
      if (view.art) view.art.setScale(view.baseScale);
      view.fallback.setScale(1);
    }
  }

  /** 场景关闭时清理题卷（不恢复 UI、不写调试）。 */
  private destroyQuestionOnShutdown(): void {
    if (this.questionTimer) {
      try {
        this.questionTimer.remove(false);
      } catch {
        // 已触发
      }
      this.questionTimer = null;
    }
    const ui = this.questionUi;
    this.questionUi = null;
    try {
      ui?.panel.destroy();
    } catch {
      // 已销毁
    }
    this.stopRosterCompactTweens();
    for (const tween of this.rosterEntranceTweens) {
      try {
        tween.stop();
      } catch {
        // 已结束
      }
    }
    this.rosterEntranceTweens = [];
  }

  private openQuestion(
    question: { id: string; stem: string; tag: string; options: { displayKey: string; text: string; isCorrect: boolean }[] },
    pending: QuestionUi['pending'],
  ): void {
    if (this.questionUi || !this.sys.isActive()) return;
    const kind = pending && 'intent' in pending ? 'action' : 'defense';
    const info = this.headerInfoFor(pending);
    // V2.4.1：技能/宝物/神通/道具题卷头部显示条目小图标（宝物用真图徽章、技能等用印章字）。
    const intent = pending && 'intent' in pending ? pending.intent : null;
    const entryKind = intent && (intent.kind === 'skill' || intent.kind === 'artifact' || intent.kind === 'divine' || intent.kind === 'item')
      ? intent.kind
      : null;
    const headerIcon = entryKind && intent?.entryId
      ? {
          kind: entryKind,
          id: intent.entryId,
          name: this.entryNameFor(entryKind, intent.entryId) || undefined,
        }
      : null;
    // 固定单一题卷：不跟随角色移动；打开时收起底部行动菜单/字幕/旧提示，单位向两侧收拢。
    this.hideUiForQuestion();
    // 渲染用头部图标规格：宝物带稀有度色调；技能/神通/道具走印章字映射色（与菜单/招式名一致）。
    const headerIconSpec = headerIcon ? this.entryIconSpec(headerIcon.kind, headerIcon.id, headerIcon.name) : null;
    const headerIconRender = headerIcon && headerIconSpec
      ? { kind: headerIcon.kind, id: headerIcon.id, name: headerIcon.name, rarity: headerIconSpec.rarity }
      : undefined;
    const panel = createQuestionPanel(this, {
      kind,
      header: info.header,
      headerIcon: headerIconRender,
      seal: info.seal,
      stem: question.stem,
      options: question.options,
      skipLabel: this.skipButtonLabel,
      reducedMotion: this.reducedMotion,
      fastCombat: this.fastCombat,
      onAnswer: (correct, optionIndex, skipped) => this.answerQuestion(correct, skipped, optionIndex),
      onCancel: () => {
        if (!this.questionUi?.locked) this.closeQuestion();
      },
      onScroll: () => this.updateDebug(),
    });
    const optionRects = panel.getOptionRects();
    const options: QuestionUi['options'] = question.options.map((option, index) => ({
      displayKey: option.displayKey,
      text: option.text,
      isCorrect: option.isCorrect,
      rect: optionRects[index] ?? { x: GAME_WIDTH / 2, y: GAME_HEIGHT / 2, width: 0, height: 0 },
    }));
    this.questionUi = {
      panel,
      options,
      kind,
      questionId: question.id,
      stem: question.stem,
      tag: question.tag,
      header: info.header,
      headerIcon,
      locked: false,
      pending,
    };
    this.updateDebug();
  }

  /**
   * 收卷：销毁题卷、清理计时器并恢复菜单/字幕/单位站位。
   * @param notifyDebug 默认 true（Esc 收卷等不结算场景立即刷新调试）；
   *   作答结算路径传 false——由随后的 resolve + playPerformance 统一刷新，
   *   避免暴露「question=null 但状态尚未结算 / presentationBusy 仍 false」的瞬态快照。
   */
  private closeQuestion(notifyDebug = true): void {
    if (this.questionTimer) {
      try {
        this.questionTimer.remove(false);
      } catch {
        // 已触发
      }
      this.questionTimer = null;
    }
    const ui = this.questionUi;
    if (!ui) return;
    this.questionUi = null;
    this.enemySkillWarn = null;
    try {
      ui.panel.destroy();
    } catch {
      // 已销毁
    }
    if (this.sys.isActive()) this.restoreUiAfterQuestion();
    if (notifyDebug) this.updateDebug();
  }

  private answerQuestion(correct: boolean, skipped = false, optionIndex: number | null = null): void {
    const ui = this.questionUi;
    if (!ui || ui.locked || this.transitioning || this.presentationBusy || this.finishing) return;
    // 作答即锁：选项/跳过/滚动/键盘立即失效（连点与重复按键只结算一次）。
    ui.locked = true;
    ui.panel.lock();
    const immediate = this.reducedMotion || this.fastCombat;
    ui.panel.showFeedback(correct, skipped, optionIndex, immediate);
    this.updateDebug();
    if (immediate) {
      // 减弱动效/快速战斗：反馈即时，立刻收卷并进入原结算/演出流程。
      this.finishQuestionAnswer(ui, correct, skipped);
      return;
    }
    // 常规：盖章/收卷 200ms（180–240ms 口径），期间题卷仍在（locked=true，debug.feedback 可读），完成后关闭并演出。
    this.questionTimer = this.time.delayedCall(QUESTION_FEEDBACK_MS, () => {
      this.questionTimer = null;
      if (this.questionUi !== ui) return;
      this.finishQuestionAnswer(ui, correct, skipped);
    });
  }

  /** 盖章反馈结束：收卷 → 执行原判定/连击/伤害/计分流程 → 原演出计划（事件/数值不变）。 */
  private finishQuestionAnswer(ui: QuestionUi, correct: boolean, skipped: boolean): void {
    if (this.questionUi !== ui) return;
    if (this.transitioning || this.presentationBusy || this.finishing) {
      this.closeQuestion();
      return;
    }
    const eventsStart = this.playedEventCount;
    const shieldedIds = this.collectShieldedIds();
    const defendingIds = [...this.state.defendingIds];
    // 结算前捕获显示快照：animator 用它把延迟事件（反击/灼烧/免死）投影到各自 sync 时刻。
    const snapshot = this.capturePerformanceSnapshot();
    const intent = ui.kind === 'action' && ui.pending && 'intent' in ui.pending ? ui.pending.intent : null;
    const defense = ui.kind === 'defense' && ui.pending && 'defense' in ui.pending ? ui.pending.defense : null;
    const actorId = intent?.actorId ?? defense?.enemyId ?? '';
    const targetId = intent ? intent.targetId : defense?.targetId ?? null;
    const entryId = intent?.entryId ?? null;
    const actionKind = intent?.kind;
    let entryName = actionKind ? this.entryNameFor(actionKind, entryId) : '';
    // 形态中的普攻：标签用形态普攻名（表现层按 entryId='form-<id>' 走 forms 区块）
    if (actionKind === 'attack') {
      const form = this.state.forms[actorId];
      const formDef = form ? this.state.formDefs[form.formId] : undefined;
      if (formDef) entryName = formDef.basicAttack.name;
    }
    // V2.4.1：附加效果（额外状态/额外伤害）清单——驱动时间轴「附加效果」提示与独立演出。
    const extraEffects = actionKind ? this.extraCuesForEntry(actionKind, entryId) : [];
    // V2.4.1：主效果状态飘字增强（如 定身 2 回合 / 护盾 1 回合 / 攻击提升 1 回合）；额外效果 cue 优先。
    const statusPopups = actionKind ? this.mainStatusPopupsForEntry(actionKind, entryId) : {};
    // 不在此处刷新调试：先完成规则结算，再由 playPerformance 以新状态 + presentationBusy=true 刷新，
    // 旧 E2E 的 waitQuestionResolved / waitNextReady 才不会在结算前误判为「已处理完」。
    this.closeQuestion(false);
    this.pendingStep = null;

    if (intent) {
      this.pool.markAnswered(ui.questionId, correct);
      this.state = resolvePartyAction(this.state, intent, correct);
    } else if (defense) {
      this.pool.markAnswered(ui.questionId, correct && !skipped);
      this.state = applyEnemyStep(this.state, defense, { correct, skipped });
    } else {
      return;
    }
    const newEvents = this.state.events.slice(eventsStart);
    this.playedEventCount = this.state.events.length;
    const units = this.buildUnits();
    const passiveCues = intent ? this.staticPassiveCuesFor(actorId, actionKind, entryId) : [];
    const triggeredPassives = [...this.passiveTriggered];
    const input: PerformanceInput = intent
      ? {
          kind: 'party-action',
          actionKind,
          actorId,
          targetId,
          entryId,
          entryName,
          extraEffects,
          statusPopups,
          correct,
          skipped,
          combo: this.state.combo,
          events: newEvents,
          units,
          shieldedIds,
          defendingIds,
          eligibleTargetIds: aliveIdsOf(units, 'enemy'),
          snapshot,
          triggeredPassives,
          passiveCues,
        }
      : {
          kind: defense?.skill ? 'enemy-skill' : 'enemy-action',
          actorId,
          targetId,
          enemyId: defense?.enemyId ?? actorId,
          enemySkillName: defense?.skill?.name ?? null,
          correct,
          skipped,
          combo: this.state.combo,
          events: newEvents,
          units,
          shieldedIds,
          defendingIds,
          eligibleTargetIds: aliveIdsOf(units, 'party'),
          snapshot,
          triggeredPassives,
        };
    const latest = this.state.events[this.state.events.length - 1];
    // 事件文本推迟到演出结束再滚动，避免开局就把终态/胜负写进字幕。
    // V2.4.1：答对且带附加效果时，在滚动字幕末尾补「· 附加：灼烧」等，演出结束后仍可见。
    const extraSuffix = correct && extraEffects.length > 0 ? ` · 附加：${extraEffects.map((cue) => cue.label).join('、')}` : '';
    this.pendingTicker = latest?.text ? `${latest.text}${extraSuffix}` : null;
    this.animator.fastCombat = this.fastCombat;
    this.animator.reducedMotion = this.reducedMotion;
    this.animator.lowEnd = this.lowEnd;
    const plan = planPerformance(this.animator, input, ANIMS, PRESENTATION);
    this.notePlanPassiveCues(plan);
    this.lastSyncView = this.snapshotSyncView(snapshot);
    this.playPerformance(plan, () => this.afterPerformance());
  }

  /** 当前存活单位 → 时间轴单位快照（含种族/变体/Boss 标记）。 */
  private buildUnits(): Record<string, PlanUnit> {
    const units: Record<string, PlanUnit> = {};
    for (const unit of this.state.party) {
      units[unit.id] = {
        id: unit.id,
        team: 'party',
        alive: unit.hp > 0,
        isCore: unit.isCore,
      };
    }
    for (const unit of this.state.enemies) {
      units[unit.id] = {
        id: unit.id,
        team: 'enemy',
        alive: unit.hp > 0,
        archetype: this.enemyArchetype,
        attackVariant: this.enemyAttackVariant,
        isBoss: this.isBossLevel,
      };
    }
    return units;
  }

  private collectShieldedIds(): string[] {
    return [...this.state.party, ...this.state.enemies]
      .filter((u) => u.statuses.some((s) => s.kind === 'shield'))
      .map((u) => u.id);
  }

  /** 规则结算前的显示快照（气血/气/连对/回合）：仅用于时间轴投影，不改规则状态。 */
  private capturePerformanceSnapshot(): PerformanceSnapshot {
    const units: PerformanceSnapshot['units'] = {};
    for (const unit of [...this.state.party, ...this.state.enemies]) {
      units[unit.id] = { hp: unit.hp, maxHp: unit.maxHp };
    }
    return { units, qi: this.state.qi, maxQi: this.state.maxQi, combo: this.state.combo, round: this.state.round };
  }

  /** 结算前快照 → 首次 sync 之前屏幕上应显示的视图（准备/等待预加载期间不提前显示终态）。 */
  private snapshotSyncView(snapshot: PerformanceSnapshot): PlannedSyncView {
    const hp: Record<string, number> = {};
    for (const [id, unit] of Object.entries(snapshot.units)) hp[id] = unit.hp;
    return { hp, qi: snapshot.qi, combo: snapshot.combo, round: snapshot.round };
  }

  /** 演出结束后发布延迟的事件文本（滚动字幕不再提前剧透）。 */
  private flushPendingTicker(): void {
    if (!this.pendingTicker) return;
    const text = this.pendingTicker;
    this.pendingTicker = null;
    this.setTicker(text);
  }

  /**
   * 静态被动身份展示候选：只在持有者首次行动（或首次施放紧箍儿咒）时给出，
   * 且已展示过的条目不再重复；实际是否排入由 animator 结合 presentation.entries.*.trigger 判定。
   */
  private staticPassiveCuesFor(actorId: string, actionKind: ActionKind | undefined, entryId: string | null): PassiveCueInput[] {
    if (!actionKind || actionKind === 'flee') return [];
    const cues: PassiveCueInput[] = [];
    for (const entry of this.state.passiveLoadout ?? []) {
      if (this.passiveTriggered.has(entry.entryId)) continue;
      const def = PRESENTATION.entries?.[entry.entryId];
      const trigger = def?.trigger;
      if (!def || !trigger) continue;
      const shortName = def.name.replace(/（[^）]*）/g, '').trim() || def.name;
      const label = `被动 · ${shortName}`;
      if (entry.entryId === 'jingu-er') {
        // 紧箍儿（剧情绑定）：首次施放「紧箍儿咒 / 定心真言」时联动展示（不虚构规则数值）。
        // 紧箍已迁入技能（docs/22 §11），兼容旧的 divine 调用。
        if ((actionKind === 'skill' || actionKind === 'divine') && entryId === 'jinguzhou') {
          cues.push({ entryId: entry.entryId, holderId: entry.holderId, label });
        }
        continue;
      }
      if (!STATIC_PASSIVE_ENTRIES.has(entry.entryId)) continue;
      if (entry.holderId === actorId) cues.push({ entryId: entry.entryId, holderId: entry.holderId, label });
    }
    return cues;
  }

  /** 记录本次计划实际播出的被动 trigger 条目（每场一次去重/调试）。 */
  private notePlanPassiveCues(plan: PerformancePlan | null): void {
    if (!plan) return;
    for (const cue of plan.passiveCues ?? []) this.passiveTriggered.add(cue.entryId);
  }

  private entryNameFor(kind: ActionKind, entryId: string | null): string {
    if (!entryId) return '';
    if (kind === 'skill') {
      // 形态招式：formskill:<formId>:<index> → 形态招式名
      const formSkillMatch = /^formskill:([^:]+):(\d+)$/.exec(entryId);
      if (formSkillMatch) {
        const formDef = this.state.formDefs[formSkillMatch[1]!];
        return formDef?.formSkills[Number(formSkillMatch[2])]?.name ?? '';
      }
      return getSkillEntries().find((s) => s.id === entryId)?.name ?? '';
    }
    if (kind === 'artifact') {
      // 只认本场携带条目（未携带/未拥有的 id 不给出名称，领域层亦会拒绝）。
      if (!this.state.treasureLoadout.includes(entryId)) return '';
      return getTreasureEntries().find((t) => t.id === entryId)?.name ?? '';
    }
    if (kind === 'divine') return getDivineArtEntries().find((d) => d.id === entryId)?.name ?? '';
    if (kind === 'item') return getEquipmentEntries().find((e) => e.id === entryId)?.name ?? '';
    return '';
  }

  /**
   * V2.4.1：取该条目（宝物/神通等）的附加效果展示清单。
   * 仅来自配置 extraEffects（不改变规则）；宝物未携带/伪造时不返回任何 cue。
   */
  private extraCuesForEntry(kind: ActionKind, entryId: string | null): ExtraEffectCueInput[] {
    if (!entryId) return [];
    let entry: { extraEffects?: Parameters<typeof buildExtraEffectCues>[0] } | undefined;
    if (kind === 'skill') entry = getSkillEntries().find((s) => s.id === entryId) as typeof entry;
    else if (kind === 'artifact') {
      if (!this.state.treasureLoadout.includes(entryId)) return [];
      entry = getTreasureEntries().find((t) => t.id === entryId) as typeof entry;
    } else if (kind === 'divine') entry = getDivineArtEntries().find((d) => d.id === entryId) as typeof entry;
    else if (kind === 'item') entry = getEquipmentEntries().find((e) => e.id === entryId) as typeof entry;
    return buildExtraEffectCues(entry?.extraEffects);
  }

  /**
   * V2.4.1：主效果状态反应的飘字增强映射（status kind → 「定身 2 回合」「护盾 1 回合」等）。
   * 用与附加效果相同的 effectCues 映射，保证「主效果 / 附加效果」飘字口径一致；
   * 无状态主效果（纯伤害/治疗等）返回空对象；未携带宝物/未知条目不产生映射。
   */
  private mainStatusPopupsForEntry(kind: ActionKind, entryId: string | null): Record<string, string> {
    if (!entryId) return {};
    let entry: { effect?: EffectSpecLike; active?: EffectSpecLike } | undefined;
    if (kind === 'skill') entry = getSkillEntries().find((s) => s.id === entryId) as typeof entry;
    else if (kind === 'artifact') {
      if (!this.state.treasureLoadout.includes(entryId)) return {};
      entry = getTreasureEntries().find((t) => t.id === entryId) as typeof entry;
    } else if (kind === 'divine') entry = getDivineArtEntries().find((d) => d.id === entryId) as typeof entry;
    else if (kind === 'item') entry = getEquipmentEntries().find((e) => e.id === entryId) as typeof entry;
    const mainEffect = entry?.effect ?? entry?.active;
    if (!mainEffect) return {};
    const popups: Record<string, string> = {};
    for (const cue of buildExtraEffectCues([mainEffect])) {
      if (cue.status && cue.popupText) popups[cue.status] = cue.popupText;
    }
    return popups;
  }

  /** 一次演出结束后的流程推进：结算/敌方回合/回到我方行动。 */
  private afterPerformance(): void {
    if (!this.sys.isActive()) return;
    this.flushPendingTicker();
    this.lastSyncView = null;
    this.updateRoster();
    this.updateHud();
    this.paintActiveActor();
    if (this.state.result) {
      this.finishBattle();
      return;
    }
    if (this.state.phase === 'enemy') {
      this.runNextEnemyStep();
      return;
    }
    if (this.resolveIncapacitatedPartyTurn()) return;
    this.updateDebug();
  }

  private isIncapacitated(actor: UnitStats): boolean {
    // 定身/擒获需跳过出题并在引擎消耗层数；封禁只封武器，不再让整回合无法行动。
    return actor.hp > 0 && actor.statuses.some((s) => s.kind === 'stun' || s.kind === 'capture');
  }

  /**
   * 定身/封禁的我方角色轮到行动：不开题、不播放虚假的招式与目标状态，
   * 按规则消耗状态并让位，用 phase-events 只播放“无法行动”等自身状态反馈。
   */
  private resolveIncapacitatedPartyTurn(): boolean {
    if (this.state.phase !== 'party' || this.state.result || this.presentationBusy) return false;
    if (this.questionUi || this.menuUi || this.targetPickUi || this.formPickUi) return false;
    const actor = this.state.party[this.state.activePartyIndex];
    if (!actor || !this.isIncapacitated(actor)) return false;
    const eventsStart = this.state.events.length;
    const snapshot = this.capturePerformanceSnapshot();
    // 规则层在定身/封禁分支会忽略具体 intent；这里只用于触发让位与状态消耗。
    this.state = resolvePartyAction(this.state, { kind: 'defend', actorId: actor.id, targetId: null }, false);
    const newEvents = this.state.events.slice(eventsStart);
    this.playedEventCount = this.state.events.length;
    const latest = this.state.events[this.state.events.length - 1];
    this.pendingTicker = latest?.text ?? null;
    this.animator.fastCombat = this.fastCombat;
    this.animator.reducedMotion = this.reducedMotion;
    this.animator.lowEnd = this.lowEnd;
    const phasePlan = planPhaseEvents(
      this.animator,
      { events: newEvents, units: this.buildUnits(), snapshot, triggeredPassives: [...this.passiveTriggered] },
      ANIMS,
      PRESENTATION,
    );
    this.notePlanPassiveCues(phasePlan);
    if (phasePlan) {
      this.lastSyncView = this.snapshotSyncView(snapshot);
      this.playPerformance(phasePlan, () => this.afterPerformance());
      return true;
    }
    this.updateRoster();
    this.updateHud();
    this.paintActiveActor();
    this.flushPendingTicker();
    if (this.state.result) {
      this.finishBattle();
      return true;
    }
    if (this.state.phase === 'enemy') {
      this.runNextEnemyStep();
      return true;
    }
    if (this.resolveIncapacitatedPartyTurn()) return true;
    this.updateDebug();
    return true;
  }

  private runNextEnemyStep(): void {
    if (this.state.phase !== 'enemy' || this.state.result || this.presentationBusy) return;
    const prePhaseSnapshot = this.capturePerformanceSnapshot();
    const pending = beginEnemyStep(this.state);
    if (!pending) {
      const newEvents = this.state.events.slice(this.playedEventCount);
      this.playedEventCount = this.state.events.length;
      const latestText = this.state.events[this.state.events.length - 1]?.text ?? null;
      // 先规划阶段事件（灼烧/定身/免死/倒地）再判断胜负：即使本回合结算已置 result，
      // 也要先播完阶段事件（如灼烧致死、倒地/被擒），再进入收束演出。
      const phasePlan = planPhaseEvents(
        this.animator,
        {
          events: newEvents,
          units: this.buildUnits(),
          snapshot: prePhaseSnapshot,
          triggeredPassives: [...this.passiveTriggered],
        },
        ANIMS,
        PRESENTATION,
      );
      this.notePlanPassiveCues(phasePlan);
      if (phasePlan && (phasePlan.beats.length > 0 || phasePlan.fast)) {
        this.pendingTicker = latestText;
        this.lastSyncView = this.snapshotSyncView(prePhaseSnapshot);
        this.playPerformance(phasePlan, () => {
          this.flushPendingTicker();
          this.lastSyncView = null;
          this.updateRoster();
          this.updateHud();
          this.paintActiveActor();
          if (this.state.result) this.finishBattle();
          else if (this.resolveIncapacitatedPartyTurn()) return;
          else this.updateDebug();
        });
        return;
      }
      this.pendingTicker = latestText;
      this.flushPendingTicker();
      if (this.state.result) {
        this.updateRoster();
        this.updateHud();
        this.finishBattle();
        return;
      }
      this.updateRoster();
      this.updateHud();
      this.paintActiveActor();
      if (this.state.result) this.finishBattle();
      else if (this.resolveIncapacitatedPartyTurn()) return;
      else this.updateDebug();
      return;
    }
    this.pendingStep = pending;
    // 敌方技能预警（issue #4 §8.2）：防守作答前可见技能名与范围提示，不遮挡选项
    const enemy = this.state.enemies.find((u) => u.id === pending.enemyId);
    this.enemySkillWarn = pending.skill
      ? `${enemy?.name ?? '敌方'} 施展「${pending.skill.name}」${pending.skill.scope === 'all' ? '（全体）' : ''} —— 防守作答`
      : null;
    this.setTicker(
      this.enemySkillWarn ??
        `第 ${this.state.round} 回合 · 敌方来袭！答对减伤 60%，连对 3 次完美格挡；可跳过（全额受击）`,
    );
    const question = this.pool.draw('defense');
    this.openQuestion(this.toDisplayQuestion(question), { defense: pending });
    this.updateDebug();
  }

  // ---------------------------------------------------------------------------
  // M4 演出执行（tween/粒子程序化兜底；快速战斗跳过）
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // 打斗表现执行（时间轴 beat → 动作/特效/音效/飘字/镜头/同步；issue #1）
  // ---------------------------------------------------------------------------

  /** 一次演出实际会用到的非 sigil 特效（含起手/爆发/反应/收势），用于按需预加载。 */
  private fxIdsForPlan(plan: PerformancePlan): string[] {
    const ids = new Set<string>();
    for (const beat of plan.beats) {
      if (beat.channel !== 'fx' || !beat.fx) continue;
      if (FX_CATALOG[beat.fx]?.asset) ids.add(beat.fx);
    }
    return [...ids];
  }

  /** 一次演出会用到的形态立绘（form-enter 的 formChange.formId）；用于演出前按需预加载。 */
  private formIdsForPlan(plan: PerformancePlan): string[] {
    const ids = new Set<string>();
    for (const beat of plan.beats) {
      if (beat.formChange?.formId) ids.add(beat.formChange.formId);
    }
    return [...ids];
  }

  // ---------------------------------------------------------------------------
  // 素材 / 音效加载协调（图片与音频共用 Phaser Loader：串行，避免 COMPLETE 串批）
  // ---------------------------------------------------------------------------

  /** 记录一次图片素材加载；用于音频预加载前等待图片批次全部结束。 */
  private trackArtLoad(entries: { key: string; path: string }[]): Promise<Set<string>> {
    this.pendingArtLoads += 1;
    return loadAssetsWithFallback(this, entries).finally(() => {
      this.pendingArtLoads = Math.max(0, this.pendingArtLoads - 1);
      if (this.pendingArtLoads === 0) this.releaseArtIdleWaiters();
    });
  }

  private releaseArtIdleWaiters(): void {
    const waiters = this.artIdleWaiters;
    this.artIdleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private waitForArtLoadsIdle(): Promise<void> {
    if (this.pendingArtLoads <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.artIdleWaiters.push(resolve);
    });
  }

  /** 把一次 Phaser Loader 批次（特效图或音频）排入场景串行队列。 */
  private enqueueAssetTask<T>(task: () => Promise<T>): Promise<T> {
    const run = this.assetQueue.then(task, task);
    this.assetQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  /** 限时等待（异常/超时不阻塞战斗；超时后音频仍以 allowLazyPlay=false 播放，不迟到补播）。 */
  private withTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
    return Promise.race([
      promise.then(() => undefined, () => undefined),
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms);
      }),
    ]);
  }

  /**
   * 演出前预加载计划内全部音效（含起手/招式/反应/受击/关键音效）。
   * 队列串行 + 等待图片加载空闲，防止多个 Loader 批次互相触发 COMPLETE；
   * 音频缺失/失败/超时都会 resolve，调用方随后用 allowLazyPlay=false 播放，绝不迟到补播。
   */
  private ensureSfxPreloaded(ids: readonly string[], token: number): Promise<void> {
    const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
    if (unique.length === 0) return Promise.resolve();
    const run = this.enqueueAssetTask(async () => {
      if (!this.sys.isActive() || token !== this.fxRunToken) return;
      await this.waitForArtLoadsIdle();
      if (!this.sys.isActive() || token !== this.fxRunToken) return;
      await this.withTimeout(audio.preloadSfx(unique), 1200);
      if (this.sys.isActive() && token === this.fxRunToken) this.updateDebug();
    });
    return run;
  }

  /** 本场战斗的“热音效”集合：开战后预加载，覆盖首轮最常用的起手/招式/受击/反应。 */
  private hotSfxIds(): string[] {
    const ids = new Set<string>();
    const add = (value: string | undefined | null): void => {
      if (typeof value === 'string' && value) ids.add(value);
    };
    const addProfile = (profile: { sfx?: string; sfx2?: string; windupSfx?: string } | undefined): void => {
      if (!profile) return;
      add(profile.sfx);
      add(profile.sfx2);
      add(profile.windupSfx);
    };
    const addEntry = (def: EntryPresentationDef | undefined): void => {
      if (!def) return;
      addProfile(def.windup);
      addProfile(def.burst);
      addProfile(def.recover);
    };
    for (const id of ANIMS.fastCombat?.keepSfx ?? []) add(id);
    for (const unit of this.state.party) {
      const def = ANIMS.actors.party[unit.id];
      if (!def) continue;
      for (const atk of Object.values(def.attacks ?? {})) addProfile(atk);
      for (const action of ['defend', 'cast', 'hurt', 'guard', 'dodge', 'victory', 'down', 'revive'] as const) {
        addProfile(def[action]);
      }
    }
    const arch = ANIMS.actors.enemyArchetypes[this.enemyArchetype];
    if (arch) {
      for (const atk of arch.attacks ?? []) addProfile(atk);
      for (const action of ['cast', 'hurt', 'guard', 'dodge', 'death'] as const) addProfile(arch[action]);
    }
    for (const def of Object.values(ANIMS.reactions ?? {})) addProfile(def as { sfx?: string; sfx2?: string });
    for (const skills of Object.values(this.state.enemySkills ?? {})) {
      for (const skill of skills ?? []) addEntry(PRESENTATION.enemySkills?.[skill.name]);
    }
    if (this.bossName) {
      const def = PRESENTATION.bosses?.[this.bossName];
      if (def) {
        add(def.sfx);
        add(def.roarSfx);
      }
    }
    for (const unit of this.state.party) {
      for (const entry of activeSkillsFor(unit.id)) addEntry(PRESENTATION.entries?.[entry.id]);
      for (const art of activeDivineArtsFor(unit.id)) addEntry(PRESENTATION.entries?.[art.id]);
      for (const item of activeItemsFor(unit.id)) addEntry(PRESENTATION.entries?.[item.id]);
    }
    for (const treasure of activeTreasures()) addEntry(PRESENTATION.entries?.[treasure.id]);
    // 变化形态条目（入形签名 + 形态普攻/形态招式/收形专用音）
    for (const formEntry of Object.values(PRESENTATION.forms ?? {})) {
      addEntry(formEntry);
      add(formEntry.formBasicSfx);
      for (const id of formEntry.formSkillSfx ?? []) add(id);
      add(formEntry.formRevertSfx);
    }
    return [...ids];
  }

  /** 开战预热热音效（不阻塞战斗流程；失败静默降级）。 */
  private warmSfxHotSet(): Promise<void> {
    const ids = this.hotSfxIds();
    if (ids.length === 0) return Promise.resolve();
    const token = this.fxRunToken;
    return this.ensureSfxPreloaded(ids, token);
  }

  /**
   * 按需加载独立特效图（V2.3.0 后续）：
   * 只加载当前演出实际用到的 fx，不一次预载 170 张；缺图/失败继续回退程序化。
   * 通过队列串行调用 Phaser Loader，避免与背景/角色立绘加载交错导致 COMPLETE 事件串批。
   */
  private async ensureFxAssets(fxIds: readonly string[], token: number): Promise<void> {
    const entries: { key: string; path: string; assetId: string }[] = [];
    const queued = new Set<string>();
    for (const fxId of fxIds) {
      const preset = FX_CATALOG[fxId];
      const assetId = preset?.asset;
      if (!assetId || this.loadedFxAssets.has(assetId)) continue;
      const textureKey = `fx-asset-${assetId}`;
      if (this.sys.isActive() && this.textures.exists(textureKey)) {
        this.loadedFxAssets.add(assetId);
        continue;
      }
      if (queued.has(assetId)) continue;
      const path = assetLookup.fxPath(assetId);
      if (!path) continue;
      queued.add(assetId);
      entries.push({ key: textureKey, path: resolveAssetUrl(path), assetId });
    }
    if (entries.length === 0) return;
    const batch = this.enqueueAssetTask(async () => {
      if (token !== this.fxRunToken || !this.sys.isActive()) return new Set<string>();
      await this.waitForArtLoadsIdle();
      if (token !== this.fxRunToken || !this.sys.isActive()) return new Set<string>();
      return this.trackArtLoad(entries.map(({ key, path }) => ({ key, path })));
    });
    try {
      const loaded = await batch;
      if (!this.sys.isActive() || token !== this.fxRunToken) return;
      for (const entry of entries) {
        if (loaded.has(entry.key)) this.loadedFxAssets.add(entry.assetId);
      }
      this.updateDebug();
    } catch (error) {
      console.warn('[西行问道] 特效素材预加载异常，已回退程序化：', error);
    }
  }

  /** Boss 入场演出（专属标题 / 特效 / 入场与咆哮音效；快速战斗跳过、减弱动效短接、低端机关闭镜头）。 */
  private playBossEntrance(): void {
    if (!this.bossName || !this.isBossLevel) {
      this.updateDebug();
      return;
    }
    const actorId = this.state.enemies[0]?.id;
    if (!actorId) {
      this.updateDebug();
      return;
    }
    this.animator.fastCombat = this.fastCombat;
    this.animator.reducedMotion = this.reducedMotion;
    this.animator.lowEnd = this.lowEnd;
    const plan = planBossEntrance(this.animator, this.bossName, actorId, this.buildUnits(), ANIMS, PRESENTATION);
    if (!plan) {
      this.updateDebug();
      return;
    }
    this.bossEntrance = { planAt: this.time.now, startedAt: null, doneAt: null };
    this.playPerformance(plan, () => {
      this.bossEntrance.doneAt = this.time.now;
      this.updateRoster();
      this.updateHud();
      this.paintActiveActor();
      this.updateDebug();
      this.flushPendingTicker();
    });
  }

  /** 记录最近一次演出计划与音效/命中帧日志（供调试快照与 E2E 断言）。 */
  private recordPlanDebug(plan: PerformancePlan): void {
    const debugPlan: DebugPresentationPlan = {
      id: plan.id,
      kind: plan.kind,
      action: plan.action,
      actorId: plan.actorId,
      targetIds: [...plan.targetIds],
      entryId: plan.entryId,
      entryName: plan.entryName,
      element: plan.element,
      combo: plan.combo,
      tier: plan.tier,
      tierLabel: plan.tierLabel,
      hitFrame: plan.hitFrame,
      duration: plan.duration,
      mode: plan.mode,
      reduced: plan.reduced,
      lowEnd: plan.lowEnd,
      fast: plan.fast,
      fallback: plan.fallback,
      actorMotion: plan.actorMotion,
      burstFx: plan.burstFx,
      signatureSfx: plan.signatureSfx,
      sfx: [...plan.sfx],
      hitSfx: [...plan.hitSfx],
      reactions: plan.reactions.map((r) => ({ ...r })),
      beats: plan.beats.map((b) => ({
        at: b.at,
        channel: b.channel,
        ...(b.actorId ? { actorId: b.actorId } : {}),
        ...(b.targetId ? { targetId: b.targetId } : {}),
        ...(b.motion ? { motion: b.motion } : {}),
        ...(b.phase ? { phase: b.phase } : {}),
        ...(b.fx ? { fx: b.fx } : {}),
        ...(b.sfx ? { sfx: b.sfx } : {}),
        ...(b.camera ? { camera: b.camera } : {}),
        ...(b.text ? { text: b.text } : {}),
        ...(b.tone ? { tone: b.tone } : {}),
        ...(b.reaction ? { reaction: b.reaction } : {}),
        ...(b.amount !== undefined ? { amount: b.amount } : {}),
        ...(b.duration !== undefined ? { duration: b.duration } : {}),
        ...(b.color ? { color: b.color } : {}),
        ...(b.source ? { source: b.source } : {}),
        ...(b.extra
          ? {
              extra: {
                label: b.extra.label,
                detail: b.extra.detail,
                icon: b.extra.icon,
                tone: b.extra.tone,
                kind: b.extra.kind,
                ...(b.extra.status ? { status: b.extra.status } : {}),
                targetIds: [...b.extra.targetIds],
              },
            }
          : {}),
        ...(b.passiveEntryId ? { passiveEntryId: b.passiveEntryId } : {}),
        ...(b.passiveMode ? { passiveMode: b.passiveMode } : {}),
        ...(b.formChange ? { formChange: { ...b.formChange } } : {}),
        ...(b.view ? { view: { hp: { ...b.view.hp }, ...(b.view.qi !== undefined ? { qi: b.view.qi } : {}), ...(b.view.combo !== undefined ? { combo: b.view.combo } : {}), ...(b.view.round !== undefined ? { round: b.view.round } : {}) } } : {}),
      })),
      passiveCues: (plan.passiveCues ?? []).map((cue) => ({
        entryId: cue.entryId,
        holderId: cue.holderId,
        mode: cue.mode,
        label: cue.label,
        at: cue.at,
        ...(cue.reason ? { reason: cue.reason } : {}),
        ...(cue.element ? { element: cue.element } : {}),
      })),
      bossName: plan.bossName,
    };
    this.lastPlanDebug = debugPlan;
    this.sfxLog.push(...plan.sfx);
    if (this.sfxLog.length > 80) this.sfxLog = this.sfxLog.slice(-80);
    this.hitMarkers.push({
      at: Math.round(this.time.now + plan.hitFrame),
      action: plan.action,
      planId: plan.id,
      sfx: [...plan.hitSfx],
    });
    if (this.hitMarkers.length > 24) this.hitMarkers = this.hitMarkers.slice(-24);
  }

  private playSfxTracked(id: string, source: string): void {
    void source;
    // 演出前已预加载本计划音效；此处禁止懒加载补播，避免加载完成后在错误节拍迟到响。
    audio.playSfx(id, { allowLazyPlay: false });
  }

  /**
   * 执行时间轴计划：
   * - 快速战斗/无 beat：立即播放保留的关键音效并结束；
   * - 常规/减弱/低端：按 beat.at 定时执行，命中帧触发受击/飘字/血条同步，收势结束后回调；
   * - 同一时刻只允许一个主动作（beginPerformance 互斥，避免叠播穿帮）。
   */
  private playPerformance(plan: PerformancePlan | null, onDone: () => void, assetsPrepared = false): void {
    if (!plan || !this.sys.isActive()) {
      onDone();
      return;
    }
    // V2.3.0 定稿：非快速演出开始前统一等待「角色入场完成 + 特效图按需加载 + 本计划音效预加载」。
    // 等待期间维持演出占用（presentationBusy），完成后才正式开始时间轴——
    // lastPlan/hitFrame 从正式开始起算，入场、特效图与命中音都先于/同步于首个 beat。
    // 加载失败/超时仍会进入下一步：特效回退程序化形状，音效以 allowLazyPlay=false 静默跳过、不迟到补播。
    if (!assetsPrepared && !plan.fast) {
      const token = this.fxRunToken;
      const fxIds = plan.reduced ? [] : this.fxIdsForPlan(plan);
      const needsFx = fxIds.some((fxId) => {
        const assetId = FX_CATALOG[fxId]?.asset;
        return Boolean(assetId && !this.loadedFxAssets.has(assetId) && assetLookup.fxPath(assetId));
      });
      const formIds = this.formIdsForPlan(plan);
      const needsFormArt = formIds.some(
        (formId) => !this.textures.exists(formSpriteTextureKey(formId)) && Boolean(assetLookup.formSpritePath(formId)),
      );
      const needsSfx = plan.sfx.length > 0;
      const needsEntrance = !this.rosterEntrance.done;
      if (needsFx || needsFormArt || needsSfx || needsEntrance) {
        this.presentationBusy = true;
        this.updateDebug();
        const waits: Promise<unknown>[] = [this.rosterEntrancePromise ?? Promise.resolve()];
        if (needsFx) waits.push(this.ensureFxAssets(fxIds, token));
        if (needsFormArt) waits.push(this.ensureFormArt(['sprite'], formIds, token));
        if (needsSfx) waits.push(this.ensureSfxPreloaded(plan.sfx, token));
        void Promise.all(waits).then(() => {
          if (!this.sys.isActive() || token !== this.fxRunToken) return;
          this.presentationBusy = false;
          this.playPerformance(plan, onDone, true);
        });
        return;
      }
    }
    if (!assetsPrepared && this.presentationBusy) {
      // 场景层已用 presentationBusy 串行化；若仍冲突则短暂延后，避免叠播。
      this.time.delayedCall(60, () => this.playPerformance(plan, onDone));
      return;
    }
    if (!beginPerformance(this.animator, plan)) {
      this.presentationBusy = false;
      this.time.delayedCall(60, () => this.playPerformance(plan, onDone));
      return;
    }
    this.presentationBusy = true;
    this.recordPlanDebug(plan);
    if (plan.kind === 'boss-entrance') this.bossEntrance.startedAt = this.time.now;
    this.updateDebug();
    if (plan.beats.length === 0 || plan.fast || plan.duration <= 0) {
      for (const id of plan.sfx) this.playSfxTracked(id, 'fast');
      this.lastSyncView = null;
      this.updateRoster();
      this.updateHud();
      completePerformance(this.animator, plan.id);
      this.presentationBusy = false;
      onDone();
      return;
    }
    for (const beat of plan.beats) {
      this.time.delayedCall(Math.max(0, beat.at), () => {
        if (this.sys.isActive()) this.executeBeat(beat, plan);
      });
    }
    this.time.delayedCall(Math.max(1, plan.duration), () => {
      if (!this.sys.isActive()) return;
      completePerformance(this.animator, plan.id);
      this.presentationBusy = false;
      this.updateDebug();
      onDone();
    });
  }

  private executeBeat(beat: PlannedBeat, plan: PerformancePlan): void {
    switch (beat.channel) {
      case 'label':
        if (beat.formChange) this.applyFormChange(beat.formChange);
        if (beat.source === 'extra') {
          // V2.4.1：附加效果醒目提示（图标 + 名称 + 数值/回合），单独于招式名与飘字。
          this.showExtraEffectCallout(beat, plan);
        } else if (beat.actorId) {
          if (beat.source === 'passive') this.showPassiveCue(beat);
          else this.showActionLabel(beat.actorId, beat.text ?? '', this.entryLabelBadge(beat, plan));
        }
        break;
      case 'motion':
        if (beat.actorId && beat.motion && beat.phase) {
          this.playMotionBeat(beat.actorId, beat.motion, beat.phase, beat.duration ?? 160);
        }
        break;
      case 'sfx':
        if (beat.sfx) this.playSfxTracked(beat.sfx, plan.kind);
        break;
      case 'fx':
        if (beat.fx) this.executeFxBeat(beat, plan);
        break;
      case 'camera':
        if (beat.camera) this.shakeCamera(beat.camera);
        break;
      case 'flash':
        if (beat.targetId) this.flashUnit(beat.targetId, parseColorValue(beat.color, 0xffffff), beat.reaction);
        break;
      case 'popup':
        this.showBeatPopup(beat);
        break;
      case 'sync':
        // 预结算 + 时间轴投影：按该时刻应显示的气血/气/连对/回合刷新，避免提前剧透延迟事件终态；
        // 演出结束后的 afterPerformance 再对齐真实 state。
        if (beat.view) {
          this.lastSyncView = beat.view;
          this.updateRoster(beat.view);
          this.updateHud(beat.view);
        } else {
          this.lastSyncView = null;
          this.updateRoster();
          this.updateHud();
        }
        this.updateDebug();
        break;
    }
  }

  private executeFxBeat(beat: PlannedBeat, plan: PerformancePlan): void {
    const preset = beat.fx ? FX_CATALOG[beat.fx] : undefined;
    if (!preset) {
      if (beat.fx) this.warnFxOnce(`fx:${beat.fx}`);
      return;
    }
    this.lastFxTriggeredAt = this.time.now;
    const anchorId = beat.targetId ?? beat.actorId ?? plan.actorId ?? undefined;
    const view = anchorId ? this.unitViews.get(anchorId) : undefined;
    let x = view ? view.baseX : GAME_WIDTH / 2;
    let y = view ? view.baseY - view.artHeight * 0.48 : 380;
    const facing: 1 | -1 = view?.unit.isEnemy ? -1 : 1;
    if (preset.direction === 'forward' || preset.direction === 'back') {
      x += (preset.direction === 'forward' ? 1 : -1) * facing * Math.min(90, (preset.radius ?? 70) * 0.7);
    } else if (preset.direction === 'up') {
      y -= Math.min(80, (preset.radius ?? 60) * 0.6);
    } else if (preset.direction === 'down') {
      y += Math.min(60, (preset.radius ?? 60) * 0.4);
    }
    const profile = resolvePerformanceProfile(this.animator, ANIMS);
    // 素材基准统一朝右；敌方出手/Boss 入场时水平翻转，程序化形状仍由 facing 控制。
    const mirrorAssetX =
      beat.mirrorAssetX ?? (plan.kind === 'enemy-action' || plan.kind === 'enemy-skill' || plan.kind === 'boss-entrance');
    let assetKey: string | undefined;
    if (preset.asset && this.loadedFxAssets.has(preset.asset)) {
      const textureKey = `fx-asset-${preset.asset}`;
      if (this.textures.exists(textureKey)) {
        assetKey = textureKey;
        this.fxAssetsUsed.add(preset.asset);
        if (preset.glyph) this.fxGlyphsUsed.add(preset.glyph);
        this.lastFxAsset = preset.asset;
        this.lastFxAssetMirrored = mirrorAssetX;
        this.lastFxAssetGlyph = preset.glyph ?? null;
      }
    }
    spawnCombatFx(this, preset, x, y, {
      safeArea: ANIMS.safeArea,
      facing,
      lowEnd: profile.lowEnd,
      maxParticles: profile.maxParticles,
      intensity: beat.intensity ?? 1,
      assetKey,
      mirrorAssetX,
      depth: 300,
      // 传入已缩放好的最终展示时长（lowEnd.durationScale / full 原时长），避免执行器二次缩放。
      durationMs: beat.duration,
    });
  }

  private shakeCamera(name: string): void {
    if (this.reducedMotion || this.lowEnd) return;
    const preset = ANIMS.camera.presets[name] ?? ANIMS.camera.presets.hit;
    if (!preset) return;
    const intensity = Math.min(ANIMS.camera.maxIntensity, Math.max(0, preset.intensity));
    const duration = Math.max(20, Math.min(260, preset.duration));
    try {
      this.cameras.main.shake(duration, intensity);
    } catch {
      // 忽略镜头反馈异常，不影响战斗流程。
    }
  }

  /** 按 motion preset 的 windup/strike/recover 关键帧驱动角色容器位移与立绘倾斜/缩放/透明度。 */
  private playMotionBeat(actorId: string, motionId: string, phase: 'windup' | 'strike' | 'recover', duration: number): void {
    if (this.fastCombat || this.reducedMotion) return;
    const view = this.unitViews.get(actorId);
    if (!view) return;
    const preset = ANIMS.motions[motionId];
    if (!preset) {
      this.warnFxOnce(`motion:${motionId}`);
      return;
    }
    for (const tween of view.motionTweens) {
      try {
        tween.stop();
      } catch {
        // 已结束
      }
    }
    view.motionTweens = [];
    const dir = view.unit.isEnemy ? -1 : 1;
    const key = preset[phase];
    const ease = this.safeEase(key.ease);
    const body = (view.art ?? view.fallback) as unknown as {
      angle: number;
      scaleX: number;
      scaleY: number;
      alpha: number;
    };
    const baseScale = view.art ? view.baseScale : 1;
    const targetAlpha = key.alpha ?? 1;
    const targetX = view.baseX + (key.advance ?? 0) * dir;
    const targetY = view.baseY + (key.lift ?? 0);
    const targetAngle = (key.lean ?? 0) * dir;
    const targetScale = baseScale * (key.scale ?? 1);
    const dur = Math.max(20, Math.round(duration || key.duration));
    if (phase === 'windup' || phase === 'strike') {
      view.idleTween?.pause();
      view.idleSwayTween?.pause();
    }
    if (phase === 'strike') {
      // 残影：仅配置了 afterimages 的 motion（悟空/白龙马/部分敌种族重击）在常规演出生效；
      // 低端机（lowEnd.afterimages=false）、减弱动效、快速战斗均为 0。
      const profile = resolvePerformanceProfile(this.animator, ANIMS);
      const count = resolveAfterimageCount(preset, profile);
      if (count > 0) this.spawnAfterimages(view, motionId, count, dur);
    }
    const tweens: Phaser.Tweens.Tween[] = [];
    tweens.push(
      this.tweens.add({
        targets: view.container,
        x: targetX,
        y: targetY,
        duration: dur,
        ease,
      }),
    );
    tweens.push(
      this.tweens.add({
        targets: body,
        angle: targetAngle,
        scaleX: targetScale,
        scaleY: targetScale,
        alpha: targetAlpha,
        duration: dur,
        ease,
        onComplete: () => {
          if (phase === 'recover') {
            view.container.setPosition(view.baseX, view.baseY);
            body.angle = 0;
            body.scaleX = baseScale;
            body.scaleY = baseScale;
            body.alpha = 1;
            if (view.unit.hp > 0 && !this.presentationBusy && !this.reducedMotion && !this.fastCombat) {
              view.idleTween?.resume();
              view.idleSwayTween?.resume();
            } else {
              view.idleTween?.pause();
              view.idleSwayTween?.pause();
            }
          }
        },
      }),
    );
    view.motionTweens = tweens;
  }

  /** 清理残影延迟采样计时器（可按角色过滤）。 */
  private clearAfterimageTimers(actorId?: string): void {
    const keep: { timer: Phaser.Time.TimerEvent; actorId: string }[] = [];
    for (const entry of this.afterimageTimers) {
      if (actorId && entry.actorId !== actorId) {
        keep.push(entry);
        continue;
      }
      try {
        entry.timer.remove(false);
      } catch {
        // 已结束
      }
    }
    this.afterimageTimers = keep;
  }

  /** 清理全部残影与计时器（新动作/战斗结束/场景关闭）。 */
  private clearAfterimages(actorId?: string): void {
    this.clearAfterimageTimers(actorId);
    const keep: typeof this.afterimages = [];
    for (const entry of this.afterimages) {
      if (actorId && entry.actorId !== actorId) {
        keep.push(entry);
        continue;
      }
      try {
        entry.image.destroy();
      } catch {
        // 已销毁
      }
    }
    this.afterimages = keep;
  }

  /**
   * 在 strike 阶段按 motion.afterimages 采样克隆立绘生成残影（半透明叠加、短促淡出）：
   * 位置/缩放/角度跟随动作中的当前姿态，depth 在角色之后、特效之前；不参与规则与命中判定。
   */
  private spawnAfterimages(view: UnitView, motionId: string, count: number, strikeDur: number): void {
    const art = view.art;
    if (!art || count <= 0) return;
    this.clearAfterimages(view.unit.id);
    const ratios = count === 1 ? [0.4] : count === 2 ? [0.28, 0.55] : [0.2, 0.4, 0.6];
    ratios.slice(0, count).forEach((ratio, index) => {
      const at = Math.max(18, Math.round(strikeDur * ratio));
      const timer = this.time.delayedCall(at, () => {
        if (!this.sys.isActive() || this.fastCombat || this.reducedMotion) return;
        const currentArt = view.art;
        if (!currentArt) return;
        const ghost = this.add
          .image(view.container.x + currentArt.x, view.container.y + currentArt.y, currentArt.texture.key, currentArt.frame.name)
          .setOrigin(currentArt.originX, currentArt.originY)
          .setScale(currentArt.scaleX, currentArt.scaleY)
          .setAngle(currentArt.angle)
          .setAlpha(0.34 - index * 0.06)
          .setDepth(-1)
          .setBlendMode(Phaser.BlendModes.ADD);
        this.afterimages.push({ image: ghost, actorId: view.unit.id, motionId });
        this.afterimageStats.spawned += 1;
        this.afterimageStats.lastMotion = motionId;
        this.tweens.add({
          targets: ghost,
          alpha: 0,
          duration: 210,
          ease: 'Sine.easeOut',
          onComplete: () => {
            this.afterimages = this.afterimages.filter((entry) => entry.image !== ghost);
            try {
              ghost.destroy();
            } catch {
              // 已完成
            }
            this.updateDebug();
          },
        });
        this.updateDebug();
      });
      this.afterimageTimers.push({ timer, actorId: view.unit.id });
    });
  }

  private safeEase(ease: string | undefined): string {
    const name = ease || 'Sine.easeOut';
    return /^[A-Za-z][A-Za-z0-9]*\.ease(In|Out|InOut)$/.test(name) || name === 'Linear' ? name : 'Sine.easeOut';
  }

  private warnFxOnce(key: string): void {
    if (this.failedFxWarned.has(key)) return;
    this.failedFxWarned.add(key);
    console.warn(`[西行问道] 未定义表现项，已跳过：${key}`);
  }

  /** 受击闪白/闪色（减弱动效下作为主要反馈），不改变角色基础位置。 */
  private flashUnit(id: string, color: number, reaction?: ReactionKind): void {
    if (this.fastCombat) return;
    const view = this.unitViews.get(id);
    if (!view) return;
    const body = view.art;
    if (body) {
      body.setTint(color);
      this.tweens.add({
        targets: body,
        alpha: 0.72,
        duration: 65,
        yoyo: true,
        onComplete: () => {
          body.clearTint();
          body.setAlpha(1);
          const unit = this.state.party.find((u) => u.id === id) ?? this.state.enemies.find((u) => u.id === id);
          // 用当前显示投影判定是否应保持倒地灰化（避免预结算终态提前灰化/复活后仍灰化）。
          const shownHp = this.lastSyncView?.hp && id in this.lastSyncView.hp ? this.lastSyncView.hp[id]! : unit?.hp ?? 0;
          if (unit && shownHp <= 0) body.setTint(0x6a6a6a);
        },
      });
    } else {
      const fb = view.fallback;
      this.tweens.add({
        targets: fb,
        alpha: 0.45,
        duration: 65,
        yoyo: true,
        onComplete: () => fb.setAlpha(1),
      });
    }
    if (reaction === 'ko-enemy' || reaction === 'ko-party' || reaction === 'captured') {
      this.tweens.add({ targets: view.container, alpha: 0.28, duration: 220, ease: 'Sine.easeOut' });
    }
  }

  /** 清理已过期的飘字登记（按 until；场景销毁/结算时整体清空）。 */
  private pruneActivePopups(): void {
    const now = this.time.now;
    this.activePopups = this.activePopups.filter((popup) => popup.until > now);
  }

  /**
   * V2.4.1：为一枚新飘字选位——以 baseY 为初始锚点，按 activePopups 做纵向避让
   * （先向下错层、再向上；间距 38px），并保证收在 24px 画框安全区内。
   * 返回最终中心 y 与登记记录；记录用于后续飘字避让与 debug.popups 断言。
   */
  private placePopup(
    text: string,
    tone: string,
    reaction: string | null,
    targetId: string | null,
    x: number,
    baseY: number,
    width: number,
    height: number,
    duration: number,
  ): { y: number; record: DebugCombatPopup & PopupRect } {
    this.pruneActivePopups();
    const safeTop = ANIMS.safeArea.y;
    const safeBottom = ANIMS.safeArea.y + ANIMS.safeArea.height;
    const minY = Math.min(safeTop + height / 2 + 4, safeBottom);
    const maxY = Math.max(safeBottom - height / 2 - 4, minY);
    const y = choosePopupY(baseY, x, width, height, this.activePopups, { minY, maxY }, 4);
    const rect = popupRectAt(x, y, width, height);
    const now = this.time.now;
    const record: DebugCombatPopup & PopupRect = {
      ...rect,
      text,
      tone,
      reaction,
      targetId,
      x,
      y,
      width,
      height,
      at: now,
      until: now + duration + 60,
    };
    this.activePopups.push(record);
    return { y, record };
  }

  /**
   * 飘字（伤害/暴击/格挡/闪避/护盾/治疗/复活/状态），收在画框安全区内、depth 低于题目 UI。
   * V2.4.1：状态/附加伤害飘字为「图标 + 文案」药丸，宽度变大；多目标/多状态时由 placePopup 错层避让，
   * 避免全队护盾（袈裟护体）或同目标双状态（法天象地/阴阳二气瓶）叠成一团。
   */
  private showBeatPopup(beat: PlannedBeat): void {
    if (this.fastCombat) return;
    const view = beat.targetId ? this.unitViews.get(beat.targetId) : undefined;
    let baseX = view ? view.baseX : GAME_WIDTH / 2;
    // V2.4.1：飘字起点比旧版略低（+10 而非 -18），为头顶的招式名/被动提示与「附加效果」提示卡留出空间；
    // 配合较小的上浮幅度（24px），避免药丸在生命周期后段飘进招式名/提示卡区域。
    let baseY = view ? view.baseY - view.artHeight + 10 : 360;
    baseY = Math.max(ANIMS.safeArea.y + 22, Math.min(ANIMS.safeArea.y + ANIMS.safeArea.height - 34, baseY));
    const tone = beat.tone ?? 'damage';
    const color = POPUP_COLORS[tone] ?? '#ffe2a0';
    const large = tone === 'crit' || tone === 'perfect' || tone === 'revive';
    const size = large ? 30 : tone === 'status' || tone === 'info' ? 20 : 24;
    const text = beat.text ?? '';
    if (!text) return;
    const duration = tone === 'status' || tone === 'info' ? 620 : 760;
    // V2.4.1：状态类飘字前缀状态小图标（灼烧/定身/护法/护盾/反击/攻防变化/闪避/封印），与持久徽章呼应；
    // 「附加火伤 -N」等附加伤害飘字同样用图标药丸承载，避免叠在亮色特效上读不清。
    const extraDamagePopup = /^附加/.test(text);
    const statusKey = beat.reaction && STATUS_POPUP_ICON_KEYS.has(beat.reaction)
      ? beat.reaction
      : extraDamagePopup
        ? 'fire'
        : null;
    const rise = statusKey ? (extraDamagePopup ? 20 : 24) : tone === 'crit' ? 38 : 24;
    // 状态/附加伤害药丸信息量更大（图标+名称+回合/数值）：停留更久（前 ~420ms 全亮再淡出），便于阅读。
    const visibleMs = statusKey ? 900 : duration;
    if (!statusKey) {
      baseX = Math.max(130, Math.min(GAME_WIDTH - 130, baseX));
      const label = this.add
        .text(baseX, baseY, text, {
          fontFamily: FONTS.title,
          fontSize: `${size}px`,
          fontStyle: 'bold',
          color,
          stroke: '#1a0f08',
          strokeThickness: tone === 'crit' ? 5 : 4,
        })
        .setOrigin(0.5)
        .setDepth(360);
      // 普通伤害/信息飘字也参与避让并登记（窄飘字先占位，后续状态药丸会让开）。
      const place = this.placePopup(
        text,
        tone,
        beat.reaction ?? null,
        beat.targetId ?? null,
        baseX,
        baseY,
        Math.max(44, label.width + 10),
        large ? 44 : 34,
        visibleMs,
      );
      label.setY(place.y);
      const record = place.record;
      this.tweens.add({
        targets: label,
        y: place.y - rise,
        alpha: 0,
        duration,
        ease: 'Cubic.easeOut',
        onComplete: () => {
          record.until = 0;
          label.destroy();
        },
      });
      // 飘字生成后立即刷新调试快照，保证 combat.popups 在演出中途也可读（sync beat 先于 popup 执行）。
      this.updateDebug();
      return;
    }
    const iconSize = 22;
    const gap = 5;
    const padX = 7;
    const container = this.add.container(baseX, baseY).setDepth(360);
    const label = this.add
      .text(0, 0, text, {
        fontFamily: FONTS.title,
        fontSize: `${size}px`,
        fontStyle: 'bold',
        color,
        stroke: '#1a0f08',
        strokeThickness: tone === 'crit' ? 5 : 4,
      })
      .setOrigin(0, 0.5);
    const totalW = padX * 2 + iconSize + gap + label.width;
    const half = totalW / 2;
    const cx = Math.max(24 + half, Math.min(GAME_WIDTH - 24 - half, baseX));
    container.setX(cx);
    const bg = this.add.graphics();
    bg.fillStyle(0x06121f, extraDamagePopup ? 0.86 : 0.74);
    bg.fillRoundedRect(-half, -16, totalW, 32, 8);
    bg.lineStyle(1, extraDamagePopup ? 0xff8a3d : 0xd4a017, extraDamagePopup ? 0.7 : 0.36);
    bg.strokeRoundedRect(-half, -16, totalW, 32, 8);
    const glyph = createStatusGlyph(this, statusKey, iconSize);
    glyph.setPosition(-half + padX + iconSize / 2, 0);
    label.setPosition(-half + padX + iconSize + gap, 0);
    container.add([bg, glyph, label]);
    const place = this.placePopup(text, tone, beat.reaction ?? null, beat.targetId ?? null, cx, baseY, totalW, 32, visibleMs);
    container.setY(place.y);
    const record = place.record;
    this.tweens.add({ targets: container, y: place.y - rise, duration: visibleMs, ease: 'Cubic.easeOut' });
    this.tweens.add({
      targets: container,
      alpha: 0,
      delay: 420,
      duration: Math.max(120, visibleMs - 420),
      ease: 'Quad.easeIn',
      onComplete: () => {
        record.until = 0;
        container.destroy(true);
      },
    });
    this.updateDebug();
  }

  /** 招式/段位/防御标签（小字浮于角色头顶，不遮挡 UI；减弱动效保留）。V2.4.1：四体系条目名带图标徽章。 */
  private showActionLabel(actorId: string, text: string, badge?: EntryIconSpec): void {
    if (this.fastCombat || !text) return;
    const view = this.unitViews.get(actorId);
    const x = Math.max(150, Math.min(GAME_WIDTH - 150, view ? view.baseX : GAME_WIDTH / 2));
    const y = Math.max(ANIMS.safeArea.y + 26, view ? view.baseY - view.artHeight - 52 : 300);
    const long = text.length > 9;
    if (badge) {
      const fontSize = long ? 23 : 21;
      const iconSize = 24;
      const gap = 7;
      const padX = 10;
      const padY = 5;
      const textObj = this.add
        .text(0, 0, text, {
          fontFamily: FONTS.title,
          fontSize: `${fontSize}px`,
          fontStyle: 'bold',
          color: '#ffe7ae',
          stroke: '#1a0f08',
          strokeThickness: 4,
        })
        .setOrigin(0, 0.5);
      const w = padX * 2 + iconSize + gap + textObj.width;
      const h = Math.max(34, textObj.height + padY * 2);
      const half = w / 2;
      const container = this.add
        .container(Math.max(24 + half, Math.min(GAME_WIDTH - 24 - half, x)), y)
        .setDepth(350);
      const bg = this.add.graphics();
      bg.fillStyle(0x06121f, 0.84);
      bg.fillRoundedRect(-half, -h / 2, w, h, 9);
      bg.lineStyle(1, 0xd4a017, 0.5);
      bg.strokeRoundedRect(-half, -h / 2, w, h, 9);
      const badgeHandle = createEntryBadge(this, badge, iconSize, { dim: false });
      badgeHandle.container.setPosition(-half + padX + iconSize / 2, 0);
      textObj.setPosition(-half + padX + iconSize + gap, 0);
      container.add([bg, badgeHandle.container, textObj]);
      // 图标招式名多停留一会儿（先上浮，再延迟淡出），让「哪个宝物/技能 + 图标」看得清。
      this.tweens.add({ targets: container, y: y - 26, duration: 900, ease: 'Cubic.easeOut' });
      this.tweens.add({
        targets: container,
        alpha: 0,
        delay: 320,
        duration: 600,
        ease: 'Quad.easeIn',
        onComplete: () => container.destroy(true),
      });
      return;
    }
    const label = this.add
      .text(x, y, text, {
        fontFamily: FONTS.title,
        fontSize: long ? '23px' : '21px',
        fontStyle: 'bold',
        color: '#ffe7ae',
        stroke: '#1a0f08',
        strokeThickness: 4,
        backgroundColor: 'rgba(6, 18, 31, 0.72)',
        padding: { left: 10, right: 10, top: 4, bottom: 5 },
      })
      .setOrigin(0.5)
      .setDepth(350);
    this.tweens.add({
      targets: label,
      y: y - 26,
      alpha: 0,
      duration: 820,
      ease: 'Cubic.easeOut',
      onComplete: () => label.destroy(),
    });
  }

  /** V2.4.1：招式名为四体系条目名时返回图标规格（行动菜单 / 题卷头 / 招式标签三处一致）。 */
  private entryLabelBadge(beat: PlannedBeat, plan: PerformancePlan): EntryIconSpec | undefined {
    if (plan.kind !== 'party-action' || beat.at !== 0) return undefined;
    const kind = plan.action;
    if (kind !== 'skill' && kind !== 'artifact' && kind !== 'divine' && kind !== 'item') return undefined;
    if (!plan.entryId || !plan.entryName) return undefined;
    if ((beat.text ?? '') !== plan.entryName) return undefined;
    return this.entryIconSpec(kind, plan.entryId, plan.entryName);
  }

  /** V2.4.1：附加效果提示的色调（火焰橙 / 护法青玉 / 控制紫 / 增益蓝 / 伤害朱 / 治疗绿）。 */
  private cueToneHex(tone: string): { color: number; css: string } {
    switch (tone) {
      case 'fire':
        return { color: 0xff8a3d, css: '#ffb27a' };
      case 'guard':
        return { color: 0x55b99f, css: '#8fe8d2' };
      case 'damage':
        return { color: 0xff7a6a, css: '#ffb0a6' };
      case 'buff':
        return { color: 0x6fb7ff, css: '#a8d6ff' };
      case 'control':
        return { color: 0xb79cff, css: '#d5c4ff' };
      case 'heal':
        return { color: 0x7fe08f, css: '#b2f0bd' };
      case 'water':
        return { color: 0x6fc5ff, css: '#a8ddff' };
      case 'wind':
        return { color: 0x8fe3b0, css: '#b8f0cd' };
      case 'gold':
        return { color: 0xd4a017, css: '#ffe7ae' };
      default:
        return { color: 0xd4a017, css: '#ffe7ae' };
    }
  }

  private pruneExtraCueCards(): void {
    this.extraCueCards = this.extraCueCards.filter((card) => Boolean(card.container.scene));
  }

  /** 清理屏幕上的附加效果提示卡（场景关闭 / 结算 / 初始化时调用，避免遗留定时器与对象）。 */
  private clearExtraCueCards(): void {
    for (const card of this.extraCueCards) {
      card.timer?.remove(false);
      try {
        card.container.destroy(true);
      } catch {
        // 已销毁
      }
    }
    this.extraCueCards = [];
  }

  /**
   * V2.4.1：附加效果提示卡——[状态图标] 附加效果 · 灼烧 / 每回合 12 点伤害 · 持续 2 回合。
   * - 贴近作用目标上方（我方/敌方均可），不遮挡题卷（题卷已收）；多条时向上错层；
   * - 常规模式轻弹入 + 停留 ~1.75s + 淡出；减弱动效静态停留（无位移/淡出 tween）；快速战斗不演；
   * - 调试：combat.extraCue（visible/label/detail/targetIds/…）与 lastPlan.beats(source='extra')。
   */
  private showExtraEffectCallout(beat: PlannedBeat, plan: PerformancePlan): void {
    if (this.fastCombat) return;
    const cue = beat.extra;
    if (!cue) return;
    this.pruneExtraCueCards();
    const anchorId = beat.targetId ?? beat.actorId ?? plan.actorId ?? undefined;
    const view = anchorId ? this.unitViews.get(anchorId) : undefined;
    const tone = this.cueToneHex(cue.tone);
    const iconSize = 30;
    const padX = 12;
    const gap = 10;
    const titleFontSize = 13;
    const labelFontSize = 19;
    const detailFontSize = 14;
    const title = '附加效果';
    const labelW = measureTextWidth(cue.label, { fontFamily: FONTS.title, fontSize: labelFontSize, fontStyle: 'bold' });
    const titleW = measureTextWidth(title, { fontFamily: FONTS.body, fontSize: titleFontSize, fontStyle: 'bold' });
    const detailW = measureTextWidth(cue.detail, { fontFamily: FONTS.body, fontSize: detailFontSize });
    const headerW = titleW + 8 + labelW;
    const cardW = Math.min(460, Math.max(230, Math.ceil(padX * 2 + iconSize + gap + Math.max(headerW, detailW))));
    const cardH = 70;
    let x = view ? view.baseX : GAME_WIDTH / 2;
    x = Math.max(24 + cardW / 2, Math.min(GAME_WIDTH - 24 - cardW / 2, x));
    const stack = this.extraCueCards.length;
    const baseY = view ? view.baseY - view.artHeight - 98 : 220;
    const y = Math.max(ANIMS.safeArea.y + cardH / 2 + 10, Math.min(600, baseY - stack * 78));
    const container = this.add.container(x, y).setDepth(380);
    const bg = this.add.graphics();
    bg.fillStyle(0x02070d, 0.38);
    bg.fillRoundedRect(-cardW / 2, -cardH / 2 + 4, cardW, cardH, 12);
    bg.fillStyle(0x081620, 0.96);
    bg.fillRoundedRect(-cardW / 2, -cardH / 2, cardW, cardH, 12);
    bg.lineStyle(1.8, tone.color, 0.95);
    bg.strokeRoundedRect(-cardW / 2, -cardH / 2, cardW, cardH, 12);
    bg.lineStyle(1, tone.color, 0.3);
    bg.strokeRoundedRect(-cardW / 2 + 4, -cardH / 2 + 4, cardW - 8, cardH - 8, 9);
    bg.fillStyle(tone.color, 0.95);
    bg.fillRoundedRect(-cardW / 2 + 1, -cardH / 2 + 12, 3, cardH - 24, 2);
    container.add(bg);
    const glyph = createStatusGlyph(this, cue.icon, iconSize);
    glyph.setPosition(-cardW / 2 + padX + iconSize / 2, 0);
    container.add(glyph);
    const textX = -cardW / 2 + padX + iconSize + gap;
    const titleObj = this.add
      .text(textX, -cardH / 2 + 24, title, {
        fontFamily: FONTS.body, fontSize: `${titleFontSize}px`, fontStyle: 'bold', color: '#ffe7ae',
      })
      .setOrigin(0, 0.5);
    const labelObj = this.add
      .text(textX + titleW + 8, -cardH / 2 + 23, cue.label, {
        fontFamily: FONTS.title, fontSize: `${labelFontSize}px`, fontStyle: 'bold', color: tone.css,
      })
      .setOrigin(0, 0.5);
    const detailObj = this.add
      .text(textX, -cardH / 2 + 50, cue.detail, {
        fontFamily: FONTS.body, fontSize: `${detailFontSize}px`, color: '#e4eef8',
      })
      .setOrigin(0, 0.5);
    container.add([titleObj, labelObj, detailObj]);
    const holdMs = this.reducedMotion ? 1500 : 1750;
    const card: { container: Phaser.GameObjects.Container; timer: Phaser.Time.TimerEvent | null } = { container, timer: null };
    this.extraCueCards.push(card);
    this.extraCuesShown += 1;
    this.extraCueSeq += 1;
    const seq = this.extraCueSeq;
    this.extraCueDebug = {
      visible: true,
      label: cue.label,
      detail: cue.detail,
      icon: cue.icon,
      tone: cue.tone,
      kind: cue.kind,
      status: cue.status ?? null,
      targetIds: [...cue.targetIds],
      shownAt: this.time.now,
      holdUntil: this.time.now + holdMs,
      sequence: seq,
    };
    this.updateDebug();
    const finish = (): void => {
      card.timer = null;
      this.extraCueCards = this.extraCueCards.filter((item) => item !== card);
      if (!container.scene) {
        if (this.extraCueDebug?.sequence === seq) {
          this.extraCueDebug = { ...this.extraCueDebug, visible: false };
          this.updateDebug();
        }
        return;
      }
      if (this.reducedMotion) {
        container.destroy(true);
        if (this.extraCueDebug?.sequence === seq) {
          this.extraCueDebug = { ...this.extraCueDebug, visible: false };
          this.updateDebug();
        }
        return;
      }
      this.tweens.add({
        targets: container,
        y: container.y - 14,
        alpha: 0,
        duration: 240,
        ease: 'Sine.easeIn',
        onComplete: () => {
          try {
            container.destroy(true);
          } catch {
            // 已销毁
          }
          if (this.extraCueDebug?.sequence === seq) {
            this.extraCueDebug = { ...this.extraCueDebug, visible: false };
            this.updateDebug();
          }
        },
      });
    };
    if (this.reducedMotion) {
      container.setAlpha(1);
    } else {
      container.setAlpha(0).setY(y + 10);
      this.tweens.add({ targets: container, y, alpha: 1, duration: 170, ease: 'Sine.easeOut' });
    }
    card.timer = this.time.delayedCall(holdMs, finish);
  }

  /** 被动 trigger 提示（独立青蓝条，按 slot 向上错层，避免与行动标签/多条被动提示重叠）。 */
  private showPassiveCue(beat: PlannedBeat): void {
    if (this.fastCombat || !beat.text) return;
    const view = beat.actorId ? this.unitViews.get(beat.actorId) : undefined;
    let slot = this.passiveCueSlots.findIndex((busy) => !busy);
    if (slot < 0) {
      slot = this.passiveCueSlots.length;
      if (slot > 5) slot = slot % 6;
    }
    this.passiveCueSlots[slot] = true;
    const x = Math.max(180, Math.min(GAME_WIDTH - 180, view ? view.baseX : GAME_WIDTH / 2));
    // 位于行动标签上方（行动标签在 -52 处并上浮 26px），避免两类文字重叠。
    const baseY = view ? view.baseY - view.artHeight - 104 : 300;
    const y = Math.max(ANIMS.safeArea.y + 24, baseY - slot * 30);
    const label = this.add
      .text(x, y, beat.text, {
        fontFamily: FONTS.kai,
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#a8ecff',
        stroke: '#06121f',
        strokeThickness: 4,
        backgroundColor: 'rgba(7, 24, 40, 0.78)',
        padding: { left: 10, right: 10, top: 3, bottom: 4 },
      })
      .setOrigin(0.5)
      .setDepth(352);
    this.tweens.add({
      targets: label,
      y: y - 18,
      alpha: 0,
      duration: 820,
      ease: 'Cubic.easeOut',
      onComplete: () => {
        this.passiveCueSlots[slot] = false;
        label.destroy();
      },
    });
  }

  private finishBattle(fled = false): void {
    if (this.finishing) return;
    this.finishing = true;
    this.clearExtraCueCards();
    this.extraCueDebug = null;
    this.statusBadgeSignatures.clear();
    this.activePopups = [];
    this.resultTreasure = null;
    this.clearAfterimages();
    this.ambientEvent?.remove(false);
    this.ambientEvent = undefined;
    const outcome = this.state.result === 'victory' ? 'victory' : 'defeat';
    audio.playBgm(outcome === 'victory' ? 'victory' : 'defeat', { restart: true });
    if (outcome === 'victory') {
      const evaluation = computeEvaluation(this.state);
      this.state.stars = evaluation.stars;
      const store = runtime.saveStore;
      if (store) {
        try {
          const nan = this.state.nan;
          const difficulty = this.state.difficulty;
          // 掉落时序（issue #3）：写入前算首通 → 抽掉落（快速战斗/减弱动效同样执行）→ 同一次写入存档。
          const firstClear = !(this.save.cleared[String(nan)] ?? []).includes(difficulty);
          const drop = rollTreasureDrop({
            nan,
            difficulty,
            firstClear,
            owned: this.save.treasures.owned,
            rng: Math.random,
          });
          const outcomeV = applyCombatVictory(this.save, {
            nan,
            difficulty,
            stars: evaluation.stars,
            droppedTreasureId: drop.treasure?.id ?? null,
          });
          const persisted = store.saveV4(outcomeV.save);
          this.save = outcomeV.save;
          const reward = outcomeV.reward;
          const dropReward = reward.treasureDrop;
          if (dropReward) {
            // 来源行：progress 只带难号/来敌；这里补全关卡名（按实际来敌选择对应锚点难号）。
            const def = getTreasureEntries().find((t) => t.id === dropReward.id);
            const foe = ENEMIES_CONFIG.levels[String(nan)]?.foe ?? this.state.enemies[0]?.name ?? '';
            // 第 4 参传实际作战难号：单敌多难锚点（如 39/40 青牛精）按本场难号显示，不误显首个锚点。
            const sourceLine = def
              ? treasureSourceLine(def, this.levelName, foe, nan)
              : dropReward.sourceLine;
            this.resultTreasure = { ...dropReward, sourceLine };
            this.resultReward = { ...reward, treasureDrop: this.resultTreasure };
          } else {
            this.resultTreasure = null;
            this.resultReward = reward;
          }
          if (!persisted) showToast(this, '本地存储不可用，进度可能无法保留', { y: 700, duration: 2200 });
        } catch (error) {
          console.warn('[西行问道] 胜利结算未写入：', error);
          this.resultTreasure = null;
          showToast(this, '该难尚未解锁，战绩未记录', { y: 700, duration: 2200 });
        }
      }
    }
    // 结算前收束演出：胜利亮相 / 失败倒地与唐僧被擒；结束或快速模式由时间轴决定时长。
    this.animator.fastCombat = this.fastCombat;
    this.animator.reducedMotion = this.reducedMotion;
    this.animator.lowEnd = this.lowEnd;
    const endPlan = planEndSequence(
      this.animator,
      { outcome: fled ? 'fled' : outcome, units: this.buildUnits() },
      ANIMS,
      PRESENTATION,
    );
    this.playPerformance(endPlan, () => {
      this.updateRoster();
      this.updateHud();
      this.showResult(outcome);
      this.updateDebug();
    });
  }

  private showResult(outcome: 'victory' | 'defeat'): void {
    if (this.resultUi) return;
    this.noTreasureHint?.setVisible(false);
    const root = this.add.container(0, 0).setDepth(600).setAlpha(0);
    const scrim = this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x030b13, 0.86).setInteractive();
    root.add(scrim);
    const g = this.add.graphics();
    const victory = outcome === 'victory';
    const reward = victory ? this.resultReward : null;
    const drop = victory ? this.resultTreasure : null;
    const withDrop = Boolean(reward && drop);
    if (withDrop) {
      // 有掉落：放大面板容纳「获得新宝物」奖励卡（x 170..1110，y 24..622，安全区 24 内；三按钮仍保持旧画框约束）。
      drawPanel(g, {
        x: 170, y: 24, width: 940, height: 598, fill: COLORS.paperWarm, fillAlpha: 1,
        border: 0xc39b56, borderAlpha: 0.95, borderWidth: 2.4, radius: 24, shadow: true, shadowAlpha: 0.55,
        innerBorder: true, innerBorderAlpha: 0.4, innerInset: 10, corners: true, cornerLength: 20,
      });
    } else {
      // 无掉落：保持原结算布局（不占位、不改变位置）。
      drawPanel(g, {
        x: 260, y: 110, width: 760, height: 500, fill: COLORS.paperWarm, fillAlpha: 1,
        border: 0xc39b56, borderAlpha: 0.95, borderWidth: 2.4, radius: 24, shadow: true, shadowAlpha: 0.55,
        innerBorder: true, innerBorderAlpha: 0.4, innerInset: 10, corners: true, cornerLength: 18,
      });
    }
    root.add(g);
    root.add(
      this.add
        .text(640, withDrop ? 72 : 168, victory ? '此难已渡' : '师父被擒', {
          fontFamily: FONTS.title, fontSize: '46px', fontStyle: 'bold', color: victory ? '#8c1f2c' : '#4c4133',
        })
        .setOrigin(0.5)
        .setShadow(0, 3, 'rgba(90,60,20,0.18)', 4),
    );
    if (victory && reward) {
      const lines = [
        `战斗评价 ${reward.stars}★ ｜ 灵力 +${reward.expGain} ｜ 灵石 +${reward.lingshiGain}`,
        reward.jingwenGain > 0 ? `经文碎片 +${reward.jingwenGain}（三难皆明）` : '',
        reward.leveledUp ? `行者境界提升 · Lv.${reward.previousLevel} → Lv.${reward.newLevel}` : '',
        reward.newAchievements.length > 0 ? `新成就 · ${reward.newAchievements.map((a) => a.name).join(' · ')}` : '',
        reward.newTitle ? `新称号「${reward.newTitle}」` : '',
        reward.finalePending ? '八十一难圆满 · 返回舆图见终章' : '',
      ].filter(Boolean);
      const rewardText = this.add
        .text(640, withDrop ? 104 : 236, lines.join('\n'), {
          fontFamily: FONTS.body, fontSize: '21px', color: '#4c3d28', align: 'center', lineSpacing: withDrop ? 10 : 12,
        })
        .setOrigin(0.5, 0);
      if (withDrop) {
        // 成就/称号行较长时允许换行，避免越出加宽后的面板（奖励卡固定在其下方）。
        rewardText.setWordWrapWidth(880, true);
        // 6 行全满 + 换行时自动降一档字号，确保奖励文本底边始终高于卡片顶边（y=314）。
        if (104 + rewardText.height > 304) {
          rewardText.setFontSize(18);
          rewardText.setLineSpacing(7);
          rewardText.setWordWrapWidth(900, true);
          rewardText.setY(104);
        }
      }
      root.add(rewardText);
      if (withDrop && drop) this.buildTreasureRewardCard(root, drop);
      // 星级
      const stars = this.add
        .text(640, withDrop ? 508 : 420, '★★★★★'.slice(0, reward.stars) + '☆☆☆☆☆'.slice(0, 5 - reward.stars), {
          fontFamily: FONTS.body, fontSize: '38px', color: '#d4a017',
        })
        .setOrigin(0.5);
      root.add(stars);
    } else {
      root.add(
        this.add
          .text(640, 260, victory ? '' : '本场失败：不写进度、不扣资源，可立即再战。', {
            fontFamily: FONTS.body, fontSize: '22px', color: '#6b5a43', align: 'center',
          })
          .setOrigin(0.5, 0),
      );
    }
    const primaryLabel = victory ? '返回世界地图' : '重新挑战';
    const secondaryLabel = victory ? '再战一次' : '返回世界地图';
    const hasNext = victory && this.state.nan < 81;
    const threeWay = victory && hasNext;
    const buttonY = withDrop ? 560 : 540;
    // 三按钮须收在旧结算面板（x 260–1020，y 110–610；frame.spec 以 margin 14 校验 274–1006 / 124–596）之内；
    // 有掉落时面板加宽加高，但按钮仍保持在原约束内。
    createButton(this, {
      x: threeWay ? 398 : 480, y: buttonY, width: threeWay ? 232 : 300, height: 56, label: primaryLabel, variant: 'primary', fontSize: threeWay ? 20 : 24,
      parent: root, onClick: () => (victory ? this.returnToMap() : this.retry()),
    });
    createButton(this, {
      x: threeWay ? 632 : 830, y: buttonY, width: threeWay ? 204 : 260, height: 56, label: secondaryLabel, variant: 'paperOutline', fontSize: threeWay ? 20 : 22,
      parent: root, onClick: () => (victory ? this.retry() : this.returnToMap()),
    });
    if (threeWay) {
      createButton(this, {
        x: 874, y: buttonY, width: 248, height: 56, label: '开始下一关挑战 →', variant: 'gold', fontSize: 19,
        parent: root, onClick: () => this.nextLevel(),
      });
    }
    this.resultUi = { root, stars: this.state.stars ?? 1, outcome };
    this.tweens.add({ targets: root, alpha: 1, duration: 200, ease: 'Sine.easeOut' });
    this.updateDebug();
  }

  /** 结算「获得新宝物」奖励卡（面板内，不遮按钮；无掉落时不创建、不占位）。 */
  private buildTreasureRewardCard(root: Phaser.GameObjects.Container, drop: DebugTreasureDrop): void {
    const meta = TREASURE_RARITY_META[drop.rarity];
    const cardX = 210;
    const cardY = 314;
    const cardW = 860;
    const cardH = 172;
    const measure = defaultQuestionMeasure;
    const card = this.add.container(0, 0);
    root.add(card);
    const g = this.add.graphics();
    card.add(g);
    // 米白纸笺 + 稀有度描边 + 描金内线 + 四角描金括号 + 稀有度竖条
    g.fillStyle(0x000000, 0.16);
    g.fillRoundedRect(cardX + 2, cardY + 5, cardW, cardH, 14);
    g.fillStyle(0xfff7e6, 1);
    g.fillRoundedRect(cardX, cardY, cardW, cardH, 14);
    g.fillStyle(meta.colorHex, 0.08);
    g.fillRoundedRect(cardX + 6, cardY + 6, cardW - 12, 40, 10);
    g.lineStyle(2.4, meta.colorHex, 0.95);
    g.strokeRoundedRect(cardX, cardY, cardW, cardH, 14);
    g.lineStyle(1, 0xd4a017, 0.4);
    g.strokeRoundedRect(cardX + 5, cardY + 5, cardW - 10, cardH - 10, 10);
    drawCornerBrackets(g, cardX + 9, cardY + 9, cardW - 18, cardH - 18, 0xb98a3c, 0.72, 16);
    g.fillStyle(meta.colorHex, 0.95);
    g.fillRoundedRect(cardX + 9, cardY + 14, 4, cardH - 28, 2);
    // 立绘框（真实序列帧 / 程序化占位均置于此：约 104px 展示，位于 96–120px 建议区间内）
    const boxX = 230;
    const boxY = 344;
    const boxSize = 112;
    g.fillStyle(0x06121f, 0.97);
    g.fillRoundedRect(boxX, boxY, boxSize, boxSize, 12);
    g.lineStyle(2, meta.colorHex, 0.95);
    g.strokeRoundedRect(boxX, boxY, boxSize, boxSize, 12);
    g.lineStyle(1, 0xd4a017, 0.38);
    g.strokeRoundedRect(boxX + 5, boxY + 5, boxSize - 10, boxSize - 10, 8);
    drawCornerBrackets(g, boxX + 8, boxY + 8, boxSize - 16, boxSize - 16, 0xffe2a0, 0.58, 11);

    const textX = 362;
    // 小标题
    drawDiamond(g, textX - 10, 337, 4, 0xc41e3a, 0.95);
    card.add(
      this.add
        .text(textX, 337, '获得新宝物', { fontFamily: FONTS.body, fontSize: '17px', fontStyle: 'bold', color: '#8c1f2c' })
        .setOrigin(0, 0.5),
    );
    // 名称（深墨）+ 稀有度徽章（颜色 + 中文标签 + ★ 三者齐全；深底彩字保证凡品色也清晰）
    const nameText = this.add
      .text(textX, 368, drop.name, { fontFamily: FONTS.title, fontSize: '28px', fontStyle: 'bold', color: '#3a2817' })
      .setOrigin(0, 0.5);
    card.add(nameText);
    const badgeText = `${meta.label} ${'★'.repeat(meta.stars)}`;
    const badgeFont = 16;
    const badgeTextW = measure(badgeText, badgeFont, 'body', 'bold');
    const badgeX = textX + nameText.width + 16;
    const badgeY = 368;
    const badgeW = badgeTextW + 30;
    const badgeH = 28;
    g.fillStyle(0x2a1b10, 0.97);
    g.fillRoundedRect(badgeX, badgeY - badgeH / 2, badgeW, badgeH, 14);
    g.lineStyle(1.8, meta.colorHex, 0.98);
    g.strokeRoundedRect(badgeX, badgeY - badgeH / 2, badgeW, badgeH, 14);
    drawDiamond(g, badgeX + 11, badgeY, 3, meta.colorHex, 0.95);
    card.add(
      this.add
        .text(badgeX + 20, badgeY, badgeText, { fontFamily: FONTS.body, fontSize: `${badgeFont}px`, fontStyle: 'bold', color: meta.color })
        .setOrigin(0, 0.5),
    );
    // 来源行（第 N 难 · 关卡名 · foe 处获得）
    drawDiamond(g, textX - 9, 400, 3.2, 0xb98a3c, 0.9);
    card.add(
      this.add
        .text(textX, 400, drop.sourceLine, { fontFamily: FONTS.body, fontSize: '15px', color: '#6b5a43' })
        .setOrigin(0, 0.5),
    );
    // 收录 + 自动携带提示（+ 已收录件数）
    const statusY = 426;
    let cursorX = textX;
    card.add(
      this.add
        .text(cursorX, statusY, '已收入西游法宝录', { fontFamily: FONTS.body, fontSize: '16px', fontStyle: 'bold', color: '#1f6f5b' })
        .setOrigin(0, 0.5),
    );
    cursorX += measure('已收入西游法宝录', 16, 'body', 'bold') + 16;
    drawDiamond(g, cursorX - 8, statusY, 2.6, 0xb98a3c, 0.85);
    const carryText = drop.autoCarried
      ? `已自动携带 · 第 ${(drop.slotIndex ?? 0) + 1} 槽`
      : '三槽已满，未替换原有携带';
    card.add(
      this.add
        .text(cursorX, statusY, carryText, { fontFamily: FONTS.body, fontSize: '16px', fontStyle: 'bold', color: drop.autoCarried ? '#8a5a12' : '#7a4a2a' })
        .setOrigin(0, 0.5),
    );
    cursorX += measure(carryText, 16, 'body', 'bold') + 16;
    drawDiamond(g, cursorX - 8, statusY, 2.6, 0xb98a3c, 0.85);
    card.add(
      this.add
        .text(cursorX, statusY + 1, `已收录 ${drop.ownedCount} 件`, { fontFamily: FONTS.body, fontSize: '14px', color: '#6b5a43' })
        .setOrigin(0, 0.5),
    );
    // 一行原文/小识（截断显示、不强制阅读；完整考据见西游法宝录）
    const def = getTreasureEntries().find((t) => t.id === drop.id);
    const quote = (def?.source?.quote ?? '').replace(/\s+/g, ' ').trim();
    const quoteMaxW = 1054 - textX;
    const quoteLine = quote.length > 0 ? `原文 · ${quote}` : '原文暂缺 · 可于西游法宝录查看考据';
    card.add(
      this.add
        .text(textX, 452, this.truncateResultLine(quoteLine, quoteMaxW, 14), {
          fontFamily: FONTS.body, fontSize: '14px', color: '#746653',
        })
        .setOrigin(0, 0.5),
    );
    // 动态立绘（失败回退程序化占位；离场/关闭销毁动画与 timer）
    this.startResultTreasureAnimation(card, root, drop, boxX + boxSize / 2, boxY + boxSize / 2, 104);
  }

  private truncateResultLine(text: string, maxWidth: number, fontSize: number): string {
    if (defaultQuestionMeasure(text, fontSize, 'body', 'normal') <= maxWidth) return text;
    let out = '';
    for (const ch of Array.from(text)) {
      if (defaultQuestionMeasure(`${out}${ch}…`, fontSize, 'body', 'normal') > maxWidth) break;
      out += ch;
    }
    return out.length > 0 ? `${out}…` : '…';
  }

  /**
   * 结算奖励卡动态立绘：按 assetLookup.treasureAnimation(id) 加载横向序列帧 PNG，
   * 手动切帧并逐帧循环；减弱动效/快速战斗仅显示首帧；缺图/加载失败回退程序化占位，不崩。
   */
  private startResultTreasureAnimation(
    card: Phaser.GameObjects.Container,
    root: Phaser.GameObjects.Container,
    drop: DebugTreasureDrop,
    cx: number,
    cy: number,
    displaySize: number,
  ): void {
    this.clearResultTreasureVisuals();
    const anim = assetLookup.treasureAnimation(drop.id);
    const path = assetLookup.treasureAnimationPath(drop.id);
    if (!anim || !path) {
      this.addResultTreasurePlaceholder(card, drop, cx, cy, displaySize);
      return;
    }
    const textureKey = `treasure-result-${drop.id}`;
    const visual: NonNullable<CombatScene['resultTreasureVisual']> = {
      sprite: null,
      placeholder: null,
      timer: null,
      textureKey,
      frames: Math.max(1, anim.frames),
      fps: Math.max(1, anim.fps),
      frameIndex: 0,
    };
    this.resultTreasureVisual = visual;
    const token = this.fxRunToken;
    // 与背景/特效/音效共用串行队列，避免同一 Phaser Loader 并发叠批。
    const run = this.enqueueAssetTask(async () => {
      if (!this.sys.isActive() || token !== this.fxRunToken) return new Set<string>();
      await this.waitForArtLoadsIdle();
      if (!this.sys.isActive() || token !== this.fxRunToken) return new Set<string>();
      return this.trackArtLoad([{ key: textureKey, path: resolveAssetUrl(path) }]);
    });
    void run
      .then((loaded) => {
        if (!this.sys.isActive() || token !== this.fxRunToken) return;
        if (!this.resultUi || this.resultUi.root !== root) return;
        if (this.resultTreasureVisual !== visual) return;
        if (!loaded.has(textureKey) || !this.textures.exists(textureKey)) {
          this.addResultTreasurePlaceholder(card, drop, cx, cy, displaySize);
          return;
        }
        const texture = this.textures.get(textureKey);
        // loadAssetsWithFallback 以整图加载横向序列帧：手动切成 frames 帧（帧名 0..frames-1），供逐帧循环。
        for (let i = 0; i < visual.frames; i += 1) {
          if (!texture.has(String(i))) texture.add(String(i), 0, i * anim.frameWidth, 0, anim.frameWidth, anim.frameHeight);
        }
        try {
          texture.setFilter(Phaser.Textures.FilterMode.NEAREST);
        } catch {
          // 滤镜设置失败不影响显示
        }
        const sprite = this.add.sprite(cx, cy, textureKey, '0');
        sprite.setScale(displaySize / Math.max(1, anim.frameWidth));
        card.add(sprite);
        visual.sprite = sprite;
        if (!this.reducedMotion && !this.fastCombat && visual.frames > 1) {
          const frameDelay = Math.max(40, Math.round(1000 / visual.fps));
          visual.timer = this.time.addEvent({
            delay: frameDelay,
            loop: true,
            callback: () => {
              if (!this.sys.isActive() || this.resultTreasureVisual !== visual || !visual.sprite) return;
              visual.frameIndex = (visual.frameIndex + 1) % visual.frames;
              try {
                visual.sprite.setFrame(String(visual.frameIndex));
              } catch {
                // 纹理已销毁/帧缺失
              }
            },
          });
        }
      })
      .catch(() => {
        if (!this.sys.isActive()) return;
        if (!this.resultUi || this.resultUi.root !== root) return;
        if (this.resultTreasureVisual !== visual) return;
        this.addResultTreasurePlaceholder(card, drop, cx, cy, displaySize);
      });
  }

  /** 立绘缺失/加载失败时的程序化占位（稀有度色菱形 + 名称首二字，不崩）。 */
  private addResultTreasurePlaceholder(
    card: Phaser.GameObjects.Container,
    drop: DebugTreasureDrop,
    cx: number,
    cy: number,
    size: number,
  ): void {
    if (!this.sys.isActive()) return;
    const meta = TREASURE_RARITY_META[drop.rarity];
    const container = this.add.container(cx, cy);
    const g = this.add.graphics();
    g.fillStyle(0x0a1a2a, 0.92);
    g.fillRoundedRect(-size / 2, -size / 2, size, size, 12);
    g.lineStyle(2, meta.colorHex, 0.9);
    g.strokeRoundedRect(-size / 2, -size / 2, size, size, 12);
    drawDiamond(g, 0, -size * 0.14, size * 0.2, meta.colorHex, 0.95);
    g.lineStyle(1.4, 0xffe2a0, 0.7);
    g.strokeCircle(0, -size * 0.14, size * 0.26);
    container.add(g);
    container.add(
      this.add
        .text(0, size * 0.24, Array.from(drop.name).slice(0, 2).join(''), {
          fontFamily: FONTS.title, fontSize: '22px', fontStyle: 'bold', color: meta.color,
        })
        .setOrigin(0.5),
    );
    card.add(container);
    if (this.resultTreasureVisual) this.resultTreasureVisual.placeholder = container;
  }

  /** 销毁结算卡动态立绘的 timer / sprite / 占位 / 纹理（离场、重开、关闭结算时调用）。 */
  private clearResultTreasureVisuals(): void {
    const visual = this.resultTreasureVisual;
    this.resultTreasureVisual = null;
    if (!visual) return;
    try {
      visual.timer?.remove(false);
    } catch {
      // 已触发/已移除
    }
    try {
      visual.sprite?.destroy();
    } catch {
      // 已销毁
    }
    try {
      visual.placeholder?.destroy(true);
    } catch {
      // 已销毁
    }
    if (visual.textureKey) {
      try {
        if (this.textures.exists(visual.textureKey)) this.textures.remove(visual.textureKey);
      } catch {
        // 纹理已销毁
      }
    }
  }

  private retry(): void {
    if (this.transitioning) return;
    this.clearResultTreasureVisuals();
    this.transitioning = true;
    this.scene.restart({ nan: this.state.nan, difficulty: this.state.difficulty } satisfies CombatData);
  }

  /** 达到通关条件（胜利）且未到第 81 难：直接开下一关（沿用当前难度）。 */
  private nextLevel(): void {
    if (this.transitioning) return;
    if (this.state.result !== 'victory' || this.state.nan >= 81) return;
    this.clearResultTreasureVisuals();
    this.transitioning = true;
    this.scene.restart({ nan: this.state.nan + 1, difficulty: this.state.difficulty } satisfies CombatData);
  }

  private returnToMap(): void {
    if (this.transitioning) return;
    this.clearResultTreasureVisuals();
    this.transitioning = true;
    this.scene.start('WorldMapScene', {
      justCleared:
        this.state.result === 'victory'
          ? { nan: this.state.nan, difficulty: this.state.difficulty, stars: this.state.stars ?? 1 }
          : undefined,
    } satisfies import('../app/sceneData').WorldMapData);
  }

  private requestFlee(): void {
    if (this.transitioning || this.state.result || this.presentationBusy || this.finishing) return;
    // 题卷/子菜单打开时不接受逃跑（避免题卷与结算叠层；先作答或 Esc 收起题卷）。
    if (this.questionUi || this.menuUi) return;
    if (this.fleeing) {
      this.fleeing = false;
      this.state = resolvePartyAction(this.state, {
        kind: 'flee',
        actorId: this.state.party[this.state.activePartyIndex]?.id ?? '',
        targetId: null,
      }, false);
      this.playedEventCount = this.state.events.length;
      this.finishBattle(true);
      return;
    }
    this.fleeing = true;
    showToast(this, '再点一次「逃跑」即主动认负（不写档）', { y: 700, duration: 1800 });
  }

  // ---------------------------------------------------------------------------
  // 键盘 / 调试
  // ---------------------------------------------------------------------------

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.transitioning || event.repeat || this.presentationBusy) return;
    if (this.resultUi) {
      if (event.key === 'Enter') {
        event.preventDefault();
        if (this.resultUi.outcome === 'victory') this.returnToMap();
        else this.retry();
      } else if (event.key.toLowerCase() === 'n' && this.resultUi.outcome === 'victory' && this.state.nan < 81) {
        event.preventDefault();
        this.nextLevel();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.returnToMap();
      }
      return;
    }
    if (this.formPickUi) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.cancelFormPick();
        return;
      }
      // 数字键快捷选形态（顺序与面板一致）
      const index = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].indexOf(event.key);
      if (index >= 0 && index < this.formPickUi.formIds.length) {
        event.preventDefault();
        const actor = this.state.party[this.state.activePartyIndex];
        if (actor) this.confirmFormPick(actor.id, this.formPickUi.skillId, this.formPickUi.formIds[index]!);
      }
      return;
    }
    if (this.targetPickUi) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.cancelTargetPick();
      }
      return;
    }
    if (this.menuUi) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeSystemMenu();
        return;
      }
      const key = event.key.toLowerCase();
      const index = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].indexOf(key);
      if (index >= 0) {
        const enabledRows = this.menuUi.rows.filter((r) => r.enabled);
        if (index < enabledRows.length) {
          event.preventDefault();
          const actor = this.state.party[this.state.activePartyIndex];
          if (actor) this.chooseSystemEntry(this.menuUi.kind, actor.id, enabledRows[index]!.id);
        }
      }
      return;
    }
    if (this.questionUi) {
      // 锁定/盖章反馈期间：忽略选项、跳过与 Esc（滚动键也不再生效），避免连点/重复结算。
      if (this.questionUi.locked) return;
      if (this.questionUi.panel.handleScrollKey(event)) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        if (this.questionUi.kind === 'defense') this.answerQuestion(false, true, null);
        else this.closeQuestion();
      } else {
        const key = event.key.toLowerCase();
        let index = ['1', '2', '3', '4'].indexOf(key);
        if (index < 0) index = ['a', 'b', 'c', 'd'].indexOf(key);
        if (index >= 0 && index < this.questionUi.options.length) {
          event.preventDefault();
          this.answerQuestion(this.questionUi.options[index]!.isCorrect, false, index);
        }
      }
      return;
    }
    if (this.state.phase === 'party') {
      const key = event.key.toLowerCase();
      let index = ['1', '2', '3', '4', '5', '6', '7'].indexOf(key);
      if (index >= 0 && index < ACTIONS.length) {
        event.preventDefault();
        this.chooseAction(ACTIONS[index]!.kind);
      } else if (key === 'q') {
        event.preventDefault();
        this.chooseAction('attack');
      } else if (key === 'f') {
        event.preventDefault();
        this.requestFlee();
      }
    }
  }

  private showFatal(message: string): void {
    console.error(`[西行问道] ${message}`);
    resetDebugScene('BootError', '问心台未启');
    patchDebug({ scene: 'BootError', title: '问心台未启', error: message });
    this.add.text(GAME_WIDTH / 2, 300, '问 心 台 未 启', { fontFamily: FONTS.title, fontSize: '48px', fontStyle: 'bold', color: CSS.goldPale }).setOrigin(0.5);
    this.add.text(GAME_WIDTH / 2, 380, message, { fontFamily: FONTS.body, fontSize: '22px', color: CSS.mistPale, align: 'center', wordWrap: { width: 900 } }).setOrigin(0.5, 0);
    createButton(this, {
      x: GAME_WIDTH / 2, y: 500, width: 300, height: 64, label: '返回舆图', variant: 'primary', fontSize: 24,
      onClick: () => this.scene.start('WorldMapScene', {}),
    });
  }

  private updateDebug(): void {
    if (!this.state) return;
    const displayTransform = (id: string): { x?: number; y?: number; alpha?: number } => {
      const view = this.unitViews.get(id);
      if (!view) return {};
      return { x: view.container.x, y: view.container.y, alpha: view.container.alpha };
    };
    const statusChipsOf = (u: UnitStats): { kind: string; label: string; glyph: string; turns: number; color: string }[] =>
      u.statuses
        .filter((s) => s.turnsLeft > 0)
        .map((s) => {
          const meta = statusIconMeta(s.kind);
          return { kind: s.kind, label: meta.label, glyph: meta.glyph, turns: s.turnsLeft, color: meta.css };
        });
    const party: DebugCombatUnit[] = this.state.party.map((u) => ({
      id: u.id, name: u.name, level: u.level, atk: u.atk, def: u.def, hp: u.hp, maxHp: u.maxHp,
      isCore: u.isCore, isEnemy: false, defending: this.state.defendingIds.has(u.id),
      statuses: u.statuses.map((s) => s.kind),
      statusChips: statusChipsOf(u),
      portraitFormId: this.unitViews.get(u.id)?.displayedFormId ?? null,
      ...displayTransform(u.id),
    }));
    const enemies: DebugCombatUnit[] = this.state.enemies.map((u) => ({
      id: u.id, name: u.name, level: u.level, atk: u.atk, def: u.def, hp: u.hp, maxHp: u.maxHp,
      isCore: false, isEnemy: true, defending: false,
      statuses: u.statuses.map((s) => s.kind),
      statusChips: statusChipsOf(u),
      portraitFormId: this.unitViews.get(u.id)?.displayedFormId ?? null,
      ...displayTransform(u.id),
    }));
    let question: DebugCombatQuestion | null = null;
    if (this.questionUi) {
      const info = this.questionUi.panel.getDebugInfo();
      const liveRects = this.questionUi.panel.getOptionRects();
      const options: DebugCombatOption[] = this.questionUi.options.map((o, index) => ({
        displayKey: o.displayKey, text: o.text, isCorrect: o.isCorrect, rect: liveRects[index] ?? o.rect,
      }));
      question = {
        id: this.questionUi.questionId,
        stem: this.questionUi.stem,
        tag: this.questionUi.tag,
        options,
        kind: this.questionUi.kind,
        skippable: this.questionUi.kind === 'defense',
        header: this.questionUi.header,
        panelRect: info.panelRect,
        locked: this.questionUi.locked,
        layout: info.layout,
        scrollable: info.scrollable,
        feedback: info.feedback,
        textFit: info.textFit,
        headerIcon: this.questionUi.headerIcon,
      };
    }
    const noTreasure = this.state.treasureLoadout.length === 0;
    const active = this.state.party[this.state.activePartyIndex];
    const combat: DebugCombat = {
      nan: this.state.nan,
      difficulty: this.state.difficulty,
      round: this.state.round,
      phase: this.state.phase,
      result: this.state.result,
      party,
      enemies,
      qi: this.state.qi,
      maxQi: this.state.maxQi,
      combo: this.state.combo,
      maxCombo: this.state.maxCombo,
      // 题卷或子菜单打开时：操作已锁，activeActorId 置 null（与题卷一致；关闭后恢复当前行动者）。
      activeActorId: this.state.phase === 'party' && !this.questionUi && !this.menuUi ? (active?.id ?? null) : null,
      pendingTargetId: this.pendingStep?.targetId ?? null,
      question,
      actions: ACTIONS.map((action, index) => ({
        kind: action.kind,
        label: action.label,
        enabled:
          this.baseActionEnabled(action.kind) &&
          this.state.phase === 'party' &&
          !this.questionUi &&
          !this.resultUi &&
          !this.menuUi &&
          !this.targetPickUi &&
          !this.formPickUi &&
          !this.presentationBusy,
        rect: { x: 103 + index * 176, y: 668, width: 158, height: 52 },
        icon: action.kind,
        ...(action.kind === 'artifact' && noTreasure ? { hint: NO_TREASURE_HINT } : {}),
      })),
      menu: this.menuUi
        ? { kind: this.menuUi.kind, title: this.menuUi.title, entries: this.menuUi.rows.map((row) => ({ ...row })) }
        : null,
      // 技能系统（issue #4 M2-UI，只增字段）：目标/形态选择态、状态徽标、敌技预警、Boss 阶段
      targetPick: this.targetPickUi
        ? { entryId: this.targetPickUi.entryId, formId: this.targetPickUi.formId, legalTargetIds: [...this.targetPickUi.legalTargetIds] }
        : null,
      formPick: this.formPickUi
        ? { skillId: this.formPickUi.skillId, formIds: [...this.formPickUi.formIds] }
        : null,
      formArt: {
        spritesLoaded: FORM_ART_IDS.filter((id) => this.textures.exists(formSpriteTextureKey(id))),
        iconsLoaded: FORM_ART_IDS.filter((id) => this.textures.exists(formIconTextureKey(id))),
        pickIconsShown: this.formPickUi ? [...this.formPickUi.iconIds] : [],
      },
      unitBadges: Object.fromEntries(
        [...this.state.party, ...this.state.enemies].map((unit) => [unit.id, this.unitBadgeTexts(unit)]),
      ),
      enemySkillWarn: this.enemySkillWarn,
      bossPhaseName: this.currentBossPhaseName(),
      environment: this.state.environment,
      targetOptions: this.state.enemies.filter((u) => u.hp > 0).map((u) => {
        const view = this.unitViews.get(u.id);
        const h = view?.artHeight ?? 128;
        return { enemyId: u.id, rect: { x: view?.baseX ?? 0, y: (view?.baseY ?? 0) - h / 2, width: 96, height: h } };
      }),
      judgments: { ...this.state.judgments },
      stars: this.state.stars,
      fastCombat: this.fastCombat,
      skipButton: (() => {
        if (!this.questionUi) return null;
        const skipRect = this.questionUi.panel.getDebugInfo().skipRect;
        if (!skipRect) return null;
        return { ...skipRect, label: this.skipButtonLabel, enabled: !this.questionUi.locked };
      })(),
      reducedMotion: this.reducedMotion,
      lowEnd: this.lowEnd,
      presentationBusy: this.presentationBusy,
      lastPlan: this.lastPlanDebug,
      sfxLog: [...this.sfxLog],
      hitMarkers: this.hitMarkers.map((m) => ({ ...m, sfx: [...m.sfx] })),
      fxAssetsLoaded: this.loadedFxAssets.size,
      fxAssetsTotal: assetLookup.fxKeys().length,
      fxAssetsUsed: [...this.fxAssetsUsed].sort(),
      fxGlyphsUsed: [...this.fxGlyphsUsed].sort(),
      lastFxAsset: this.lastFxAsset,
      lastFxAssetMirrored: this.lastFxAssetMirrored,
      lastFxAssetGlyph: this.lastFxAssetGlyph,
      rosterEntrance: { ...this.rosterEntrance },
      bossEntrance: { ...this.bossEntrance },
      lastFxTriggeredAt: this.lastFxTriggeredAt,
      displayedHp: Object.fromEntries(
        [...this.state.party, ...this.state.enemies].map((unit) => [
          unit.id,
          this.lastSyncView?.hp && unit.id in this.lastSyncView.hp ? this.lastSyncView.hp[unit.id]! : unit.hp,
        ]),
      ),
      lastSyncView: this.lastSyncView
        ? {
            hp: { ...this.lastSyncView.hp },
            ...(this.lastSyncView.qi !== undefined ? { qi: this.lastSyncView.qi } : {}),
            ...(this.lastSyncView.combo !== undefined ? { combo: this.lastSyncView.combo } : {}),
            ...(this.lastSyncView.round !== undefined ? { round: this.lastSyncView.round } : {}),
          }
        : null,
      afterimages: {
        spawned: this.afterimageStats.spawned,
        active: this.afterimages.length,
        lastMotion: this.afterimageStats.lastMotion,
      },
      ambient: {
        tweens: this.ambientTweens.length,
        paused: this.ambientTweens.filter((tween) => (tween as unknown as { paused?: boolean }).paused === true).length,
        eventActive: Boolean(this.ambientEvent),
        eventPaused: Boolean(this.ambientEvent?.paused),
      },
      combatFx: getCombatFxRuntimeStats(),
      sfxTrace: audio.getSfxTrace().slice(-60),
      passiveLoadout: (this.state.passiveLoadout ?? []).map((entry) => ({ ...entry })),
      passiveTriggered: [...this.passiveTriggered].sort(),
      treasureLoadout: [0, 1, 2].map((index) => this.battleTreasureSlots[index] ?? null),
      treasureStats: { ...this.state.treasureStats },
      artifactUses: { ...this.state.artifactUses },
      resultTreasure: this.resultTreasure ? { ...this.resultTreasure } : null,
      extraCue: this.extraCueDebug
        ? { ...this.extraCueDebug, targetIds: [...this.extraCueDebug.targetIds] }
        : null,
      extraCuesShown: this.extraCuesShown,
      popups: (() => {
        const now = this.time.now;
        return this.activePopups
          .filter((popup) => popup.until > now)
          .map((popup) => ({
            text: popup.text,
            tone: popup.tone,
            reaction: popup.reaction,
            targetId: popup.targetId,
            x: Math.round(popup.x * 100) / 100,
            y: Math.round(popup.y * 100) / 100,
            width: popup.width,
            height: popup.height,
            at: popup.at,
            until: popup.until,
          }));
      })(),
    };
    const buttons: Record<string, DebugButton> = {};
    buttons.back = { ...this.backButton.rect, enabled: true };
    buttons['fast-toggle'] = { ...this.fastButton.rect, enabled: true };
    buttons['motion-toggle'] = { ...this.motionButton.rect, enabled: true };
    ACTIONS.forEach((action, index) => {
      buttons[`action-${action.kind}`] = {
        x: 103 + index * 176, y: 668, width: 158, height: 52,
        label: action.label,
        icon: action.kind,
        enabled:
          this.baseActionEnabled(action.kind) &&
          this.state.phase === 'party' &&
          !this.questionUi &&
          !this.resultUi &&
          !this.menuUi &&
          !this.targetPickUi &&
          !this.formPickUi &&
          !this.presentationBusy,
      };
    });
    if (this.menuUi) {
      buttons['menu-close'] = { ...this.menuUi.closeRect, label: '返回', enabled: true };
      for (const row of this.menuUi.rows) {
        buttons[`menu-${row.id}`] = { ...row.rect, label: row.label, enabled: row.enabled };
      }
    }
    if (this.targetPickUi) {
      // 目标选择态可点目标（rect 以单位站位为中心）
      for (const id of this.targetPickUi.legalTargetIds) {
        const view = this.unitViews.get(id);
        if (!view) continue;
        buttons[`target-${id}`] = {
          x: view.baseX, y: view.baseY - view.artHeight / 2, width: 130, height: view.artHeight + 46,
          label: '目标', enabled: true,
        };
      }
    }
    if (this.formPickUi) {
      // 形态选择面板卡片（与 openFormPick 布局一致）
      const cardH = 96;
      const gap = 8;
      const panelH = 92 + this.formPickUi.formIds.length * (cardH + gap) + 66;
      const top = (GAME_HEIGHT - panelH) / 2;
      this.formPickUi.formIds.forEach((formId, index) => {
        buttons[`form-${formId}`] = {
          x: 640, y: top + 62 + index * (cardH + gap) + cardH / 2, width: 664, height: cardH,
          label: this.state.formDefs[formId]?.name ?? formId, enabled: true,
        };
      });
    }
    if (this.resultUi) {
      const threeWay = this.resultUi.outcome === 'victory' && this.state.nan < 81;
      const resultButtonY = this.resultTreasure ? 560 : 540;
      buttons['result-primary'] = {
        x: threeWay ? 398 : 480, y: resultButtonY, width: threeWay ? 232 : 300, height: 56,
        label: this.resultUi.outcome === 'victory' ? '返回世界地图' : '重新挑战', enabled: true,
      };
      buttons['result-secondary'] = {
        x: threeWay ? 632 : 830, y: resultButtonY, width: threeWay ? 204 : 260, height: 56,
        label: this.resultUi.outcome === 'victory' ? '再战一次' : '返回世界地图', enabled: true,
      };
      if (threeWay) {
        buttons['result-next'] = { x: 874, y: resultButtonY, width: 248, height: 56, label: '开始下一关挑战 →', enabled: true };
      }
    }
    patchDebug({
      scene: 'CombatScene',
      title: `第 ${String(this.state.nan).padStart(2, '0')} 难 · ${this.levelName}`,
      buttons,
      combat,
      map: null,
      quiz: null,
      result: null,
      training: null,
      codex: null,
      error: null,
    });
  }
}
