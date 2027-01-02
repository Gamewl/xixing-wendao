import Phaser from 'phaser';
import {
  patchDebug,
  resetDebugScene,
  type DebugButton,
  type DebugCombat,
  type DebugCombatOption,
  type DebugCombatQuestion,
  type DebugCombatUnit,
  type Rect,
} from '../app/debug';
import { runtime } from '../app/runtime';
import type { CombatData } from '../app/sceneData';
import {
  COMBAT_FORMS_CONFIG,
  DIFFICULTY_ORDER,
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
import { applyCombatVictory, type SaveDataV3 } from '../domain/rpg/progress';
import { assetLookup, portraitUrlsForNames, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback } from '../services/assetLoader';
import { TEX } from '../ui/art';
import { createButton, drawPanel, showToast, type ButtonHandle } from '../ui/components';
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
import { spaced, wrapTextByWidth } from '../ui/text';
import { COLORS, CSS, FONTS } from '../ui/theme';

const ACTIONS: { kind: ActionKind; label: string }[] = [
  { kind: 'attack', label: '攻击' },
  { kind: 'skill', label: '技能' },
  { kind: 'artifact', label: '法宝' },
  { kind: 'divine', label: '神通' },
  { kind: 'item', label: '道具' },
  { kind: 'defend', label: '防御' },
  { kind: 'flee', label: '逃跑' },
];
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
  idleTween?: Phaser.Tweens.Tween;
  idleSwayTween?: Phaser.Tweens.Tween;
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
    view?: { hp: Record<string, number>; qi?: number; combo?: number; round?: number };
  }[];
  passiveCues: { entryId: string; holderId: string; mode: string; label: string; at: number; reason?: string; element?: string }[];
  bossName: string | null;
}

interface QuestionUi {
  root: Phaser.GameObjects.Container;
  options: { displayKey: string; text: string; isCorrect: boolean; rect: Rect; zone: Phaser.GameObjects.Zone }[];
  skip: ButtonHandle | null;
  kind: 'action' | 'defense';
  questionId: string;
  stem: string;
  tag: string;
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
  private save!: SaveDataV3;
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
  private pendingStep: { enemyId: string; targetId: string } | null = null;
  private transitioning = false;
  private backButton!: ButtonHandle;
  private fastButton!: ButtonHandle;
  private skipButtonLabel = '跳过防守';
  private resultUi: { root: Phaser.GameObjects.Container; stars: number; outcome: 'victory' | 'defeat' } | null = null;
  private resultReward: ReturnType<typeof applyCombatVictory>['reward'] | null = null;
  private fleeing = false;
  private menuUi: {
    root: Phaser.GameObjects.Container;
    kind: 'skill' | 'artifact' | 'divine' | 'item';
    title: string;
    rows: { id: string; label: string; enabled: boolean; rect: Rect; reason?: string | null; group?: string }[];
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
    this.pendingStep = null;
    this.resultUi = null;
    this.resultReward = null;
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
    this.save = store.loadV3();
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
    const prepared = prepareParty(partyUnitsForNan(nan, enemyLevel));
    const enemies = buildEnemyUnits(nan, enemyLevel, difficulty as Difficulty);
    // 觔斗云 firstStrike：从被动归因找持有者；水战环境：本关敌将元素为水系
    const firstStrikeHolderId = Object.entries(prepared.passiveSources).find(([, map]) => Boolean(map.firstStrike))?.[0];
    const levelElement = getEnemyConfig(nan)?.element ?? null;
    this.state = createCombat({
      nan,
      difficulty: difficulty as Difficulty,
      party: prepared.units,
      enemies: enemies.units,
      // Boss 关拉长节奏：约 4.5 回合全对可击杀（普通关 3 回合）
      roundsFactor: enemies.isBoss ? 1.5 : 1,
      environment: levelElement === 'water' ? 'water' : null,
      firstStrikeHolderId,
    });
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
    this.updateRoster();
    this.updateDebug();

    this.input.keyboard?.on('keydown', this.handleKeyDown, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off('keydown', this.handleKeyDown, this);
      this.ambientEvent?.remove(false);
      this.ambientEvent = undefined;
      this.ambientStarter = null;
      this.fxRunToken += 1;
      this.backdropToken += 1;
      this.finishRosterEntrance();
      this.releaseArtIdleWaiters();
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
      this.tweens.add({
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
    // 名牌底板：小圆角深色片（只垫在名字/血条下，不包围人物）
    const plate = this.add.graphics();
    plate.fillStyle(0x06121f, 0.46);
    plate.fillRoundedRect(-52, 8, 104, 60, 10);
    container.add([shadow, fallback]);
    ui.add([frame, plate, name, hpBar, hpText, badges, coreMark]);
    const view: UnitView = {
      unit,
      container,
      ui,
      art: null,
      fallback,
      artBaseY: 2,
      artHeight,
      hpBar,
      hpText,
      badges,
      frame,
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

  private buildActionMenu(): void {
    ACTIONS.forEach((action, index) =>
      createButton(this, {
        x: 103 + index * 176,
        y: 668,
        width: 158,
        height: 52,
        label: action.label,
        variant: 'ghost',
        fontSize: 21,
        onClick: () => this.chooseAction(action.kind),
        enabled: this.baseActionEnabled(action.kind),
      }),
    );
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
    }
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
    if (SYSTEM_KINDS.includes(kind)) {
      audio.playSfx('ui-click');
      this.openSystemMenu(kind as 'skill' | 'artifact' | 'divine' | 'item');
      return;
    }
    audio.playSfx('ui-confirm');
    const kindLabel: Record<string, string> = { attack: '攻击', defend: '防御', skill: '技能', artifact: '法宝', divine: '神通', item: '道具', flee: '逃跑' };
    this.setTicker(`第 ${this.state.round} 回合 · 轮到 ${actor.name} ${kindLabel[kind] ?? kind} —— 点击其头顶选项作答（答对命中，连对伤害更高）`);
    const question = this.pool.draw(tagForActionKind(kind));
    this.openQuestion(this.toDisplayQuestion(question), {
      intent: { kind, actorId: actor.id, targetId: this.firstAliveEnemyId() },
    });
  }

  /** 四体系行动是否可进入子菜单（含候选区条目；候选在菜单内标记待核不可选）。 */
  private baseActionEnabled(kind: ActionKind): boolean {
    if (kind === 'attack' || kind === 'defend' || kind === 'flee') return true;
    const actor = this.state?.party[this.state.activePartyIndex];
    if (!actor) return false;
    if (kind === 'skill') return getSkillEntries().some((s) => s.holder === actor.id);
    if (kind === 'artifact') return getTreasureEntries().length > 0;
    if (kind === 'divine') return getDivineArtEntries().some((d) => d.holder === actor.id && d.mode === 'active');
    if (kind === 'item') {
      return getEquipmentEntries().some((e) => e.type === 'item' && (e.holder === actor.id || e.holder === 'party'));
    }
    return false;
  }

  private openSystemMenu(kind: 'skill' | 'artifact' | 'divine' | 'item'): void {
    if (this.menuUi || this.questionUi || this.targetPickUi || this.formPickUi || this.state.phase !== 'party' || this.state.result) return;
    const actor = this.state.party[this.state.activePartyIndex];
    if (!actor) return;
    if (this.isIncapacitated(actor)) {
      this.resolveIncapacitatedPartyTurn();
      return;
    }
    interface MenuItem {
      type: 'header' | 'row';
      id?: string;
      label: string;
      sub?: string;
      enabled?: boolean;
      reason?: string | null;
      group?: string;
    }
    const items: MenuItem[] = [];
    if (kind === 'skill') {
      // 技能册：按 category 分组（招式/变化/口诵/分身/装备护持），禁用行显示原因（docs/22 §8.1）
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
        items.push({ type: 'header', label: category });
        for (const skill of skills) {
          const approved = approvedIds.has(skill.id);
          const availability = approved
            ? this.skillAvailability(skill, actor)
            : { enabled: false, reason: '待核（候选区 · 内容审核中）' };
          const reformNote = category === '变化' && actorFormDef && availability.enabled ? ` · 重选将替换「${actorFormDef.name}」` : '';
          items.push({
            type: 'row',
            id: skill.id,
            label: skill.name,
            group: category,
            enabled: availability.enabled,
            reason: availability.reason,
            sub: availability.enabled ? `${this.skillRowMeta(skill, actor)}${reformNote}` : (availability.reason ?? ''),
          });
        }
        // 已入形：变化组内追加「收法回常身」（不答题不耗气）
        if (category === '变化' && actorFormDef) {
          items.push({
            type: 'row',
            id: '__dismiss__',
            label: `收法回常身（解除「${actorFormDef.name}」）`,
            group: category,
            enabled: true,
            reason: null,
            sub: '不耗气不答题，解除形态并让位',
          });
        }
      }
      // 形态招式（formskill:<formId>:<index>，气耗 0）
      if (actorFormDef) {
        items.push({ type: 'header', label: `形态招式 · ${actorFormDef.name}` });
        actorFormDef.formSkills.forEach((formSkill, index) => {
          items.push({
            type: 'row',
            id: `formskill:${actorFormDef.id}:${index}`,
            label: formSkill.name,
            group: '形态招式',
            enabled: true,
            reason: null,
            sub: `气 0 · ${formSkill.description}`,
          });
        });
      }
    } else if (kind === 'artifact') {
      const approvedIds = new Set(activeTreasures().map((t) => t.id));
      for (const treasure of getTreasureEntries()) {
        const approved = approvedIds.has(treasure.id);
        const usesLeft = treasure.usesPerBattle - (this.state.artifactUses[treasure.id] ?? 0);
        items.push({
          type: 'row',
          id: treasure.id,
          label: treasure.name,
          enabled: approved && usesLeft > 0,
          sub: approved ? (usesLeft > 0 ? `次数 ${usesLeft}/${treasure.usesPerBattle} · ${treasure.description}` : '次数已尽') : '待核（候选区 · 内容审核中）',
        });
      }
    } else if (kind === 'divine') {
      const approvedIds = new Set(activeDivineArtsFor(actor.id).map((d) => d.id));
      for (const art of getDivineArtEntries().filter((d) => d.holder === actor.id && d.mode === 'active')) {
        const approved = approvedIds.has(art.id);
        const cost = art.cost ?? 0;
        const usesLeft = (art.usesPerBattle ?? 0) - (this.state.artifactUses[art.id] ?? 0);
        items.push({
          type: 'row',
          id: art.id,
          label: art.name,
          enabled: approved && usesLeft > 0 && this.state.qi >= cost,
          sub: approved
            ? usesLeft <= 0
              ? '次数已尽'
              : this.state.qi < cost
                ? `气不足（需 ${cost}）`
                : `气 ${cost} · 次数 ${usesLeft}/${art.usesPerBattle}`
            : '待核（候选区 · 内容审核中）',
        });
      }
    } else {
      const approvedIds = new Set(activeItemsFor(actor.id).map((e) => e.id));
      for (const item of getEquipmentEntries().filter((e) => e.type === 'item' && (e.holder === actor.id || e.holder === 'party'))) {
        const approved = approvedIds.has(item.id);
        const usesLeft = (item.usesPerBattle ?? 0) - (this.state.itemUses[item.id] ?? 0);
        items.push({
          type: 'row',
          id: item.id,
          label: item.name,
          enabled: approved && usesLeft > 0,
          sub: approved ? (usesLeft > 0 ? `次数 ${usesLeft}/${item.usesPerBattle} · ${item.description}` : '次数已尽') : '待核（候选区 · 内容审核中）',
        });
      }
    }

    const titleMap: Record<string, string> = { skill: '技能', artifact: '法宝', divine: '神通', item: '道具' };
    const title = titleMap[kind] ?? '';
    // 分组标题行 26px + 条目行 52px；底部为「返回」按钮预留 68px，面板收在屏幕内
    const HEADER_H = 26;
    const ROW_H = 52;
    const listH = items.reduce((sum, item) => sum + (item.type === 'header' ? HEADER_H : ROW_H), 0);
    const panelH = 156 + Math.max(ROW_H, listH) + (items.length === 0 ? 40 : 0);
    const root = this.add.container(0, 0).setDepth(420).setAlpha(0);
    const scrim = this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040b13, 0.7).setInteractive();
    scrim.on('pointerup', () => this.closeSystemMenu());
    root.add(scrim);
    const g = this.add.graphics();
    drawPanel(g, {
      x: 340, y: (GAME_HEIGHT - panelH) / 2, width: 600, height: panelH, fill: COLORS.ink, fillAlpha: 0.98,
      border: COLORS.gold, borderAlpha: 0.9, borderWidth: 2, radius: 18, shadow: true, shadowAlpha: 0.5,
      innerBorder: true, innerBorderAlpha: 0.3, innerInset: 8, corners: true, cornerLength: 14,
    });
    root.add(g);
    root.add(
      this.add
        .text(640, (GAME_HEIGHT - panelH) / 2 + 46, spaced(`${title} · ${actor.name}`, ' '), {
          fontFamily: FONTS.title, fontSize: '26px', fontStyle: 'bold', color: CSS.goldPale,
        })
        .setOrigin(0.5),
    );
    const menuRows: { id: string; label: string; enabled: boolean; rect: Rect; reason?: string | null; group?: string }[] = [];
    if (items.length === 0) {
      root.add(
        this.add
          .text(640, (GAME_HEIGHT - panelH) / 2 + 120, '该体系暂无条目（待内容审核入库）', {
            fontFamily: FONTS.body, fontSize: '18px', color: CSS.mist,
          })
          .setOrigin(0.5),
      );
    } else {
      let cursorY = (GAME_HEIGHT - panelH) / 2 + 88;
      for (const item of items) {
        if (item.type === 'header') {
          // 分组标题行（技能册：招式/变化/口诵/分身/装备护持/形态招式）
          root.add(
            this.add
              .text(384, cursorY + HEADER_H / 2, `— ${item.label} —`, {
                fontFamily: FONTS.kai, fontSize: '14px', fontStyle: 'bold', color: CSS.goldPale,
              })
              .setOrigin(0, 0.5),
          );
          cursorY += HEADER_H;
          continue;
        }
        const y = cursorY + ROW_H / 2;
        cursorY += ROW_H;
        const rect = { x: 640, y, width: 540, height: 46 };
        const rg = this.add.graphics();
        rg.fillStyle(item.enabled ? 0x1a3248 : 0x0e1d2c, 1);
        rg.fillRoundedRect(370, y - 23, 540, 46, 10);
        rg.lineStyle(1.4, item.enabled ? 0xd4a017 : 0x3c4f63, item.enabled ? 0.9 : 0.5);
        rg.strokeRoundedRect(370, y - 23, 540, 46, 10);
        root.add(rg);
        root.add(
          this.add
            .text(392, y - 10, item.label + (item.enabled || item.group ? '' : ' · 待核'), {
              fontFamily: FONTS.title, fontSize: '19px', fontStyle: 'bold',
              color: item.enabled ? CSS.paperWarm : '#8fa3b3',
            })
            .setOrigin(0, 0.5),
        );
        root.add(
          this.add
            .text(392, y + 11, wrapTextByWidth(item.sub ?? '', 500, { fontFamily: FONTS.body, fontSize: 12 }).join(' '), {
              fontFamily: FONTS.body, fontSize: '12px', color: item.enabled ? CSS.mist : '#5f7487',
            })
            .setOrigin(0, 0.5),
        );
        const zone = this.add.zone(640, y, 540, 46).setInteractive({ useHandCursor: Boolean(item.enabled) });
        root.add(zone);
        if (item.enabled && item.id) {
          const entryId = item.id;
          zone.on('pointerup', () => this.chooseSystemEntry(kind, actor.id, entryId));
        }
        if (item.id) {
          menuRows.push({ id: item.id, label: item.label, enabled: Boolean(item.enabled), rect, reason: item.reason ?? null, group: item.group });
        }
      }
    }
    const closeButton = createButton(this, {
      x: 640, y: (GAME_HEIGHT - panelH) / 2 + panelH - 40, width: 160, height: 40, label: '返回', variant: 'ghost', fontSize: 18, plain: true,
      parent: root, onClick: () => this.closeSystemMenu(),
    });
    this.menuUi = { root, kind, title, rows: menuRows, closeRect: { ...closeButton.rect } };
    this.tweens.add({ targets: root, alpha: 1, duration: 140, ease: 'Sine.easeOut' });
    this.updateDebug();
  }

  private chooseSystemEntry(kind: 'skill' | 'artifact' | 'divine' | 'item', actorId: string, entryId: string): void {
    if (!this.menuUi || this.state.phase !== 'party') return;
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
          .text(328, cardTop + 20, `${form.name} · ${chapter}`, {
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
          .text(328, cardTop + 44, `${stats} · 普攻「${form.basicAttack.name}」`, {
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
          .text(328, cardTop + 66, `招式：${skillNames} ｜ 禁用：${limitedParts.length > 0 ? limitedParts.join('、') : '无'}`, {
            fontFamily: FONTS.body, fontSize: '12px', color: CSS.mist,
          })
          .setOrigin(0, 0.5),
      );
      const zone = this.add.zone(640, cardTop + cardH / 2, 664, cardH).setInteractive({ useHandCursor: true });
      root.add(zone);
      zone.on('pointerup', () => this.confirmFormPick(actorId, skill.id, form.id));
    });
    createButton(this, {
      x: 640, y: top + panelH - 34, width: 160, height: 40, label: '取消', variant: 'ghost', fontSize: 18, plain: true,
      parent: root, onClick: () => this.cancelFormPick(),
    });
    this.formPickUi = { root, skillId: skill.id, formIds: forms.map((form) => form.id) };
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

  private openQuestion(
    question: { id: string; stem: string; tag: string; options: { displayKey: string; text: string; isCorrect: boolean }[] },
    pending: QuestionUi['pending'],
    banner?: string,
  ): void {
    if (this.questionUi) return;
    const kind = pending && 'intent' in pending ? 'action' : 'defense';
    // 行动者（行动判定=当前行动角色；防守判定=被攻击目标）——选项出现在其头顶
    let actorId = '';
    if (kind === 'action' && pending && 'intent' in pending) actorId = pending.intent.actorId;
    else if (kind === 'defense' && pending && 'defense' in pending) actorId = pending.defense.targetId;
    const actorView = this.unitViews.get(actorId);
    const actorUnit = this.state.party.find((u) => u.id === actorId) ?? this.state.enemies.find((u) => u.id === actorId);
    const anchorX = Math.max(165, Math.min(1115, actorView?.container.x ?? 640));
    const baseY = actorView?.container.y ?? 500;
    const root = this.add.container(0, 0).setDepth(400).setAlpha(0);
    void actorUnit;
    // 题干：画面正中央（紧凑半透明底板，无大面板）；敌方技能预警在题干板上方一行，不遮挡选项
    const bannerH = banner ? 26 : 0;
    const stemFontSize = question.stem.length > 64 ? 20 : question.stem.length > 48 ? 22 : 25;
    const stemLines = wrapTextByWidth(question.stem, 660, {
      fontFamily: FONTS.title,
      fontSize: stemFontSize,
      fontStyle: 'bold',
    });
    const stemText = this.add
      .text(640, 142 + bannerH, stemLines.join('\n'), {
        fontFamily: FONTS.title, fontSize: `${stemFontSize}px`, fontStyle: 'bold', color: '#fff6e0',
        align: 'center', lineSpacing: stemFontSize > 22 ? 3 : 6,
      })
      .setOrigin(0.5, 0)
      .setShadow(0, 2, 'rgba(0,0,0,0.85)', 6);
    const stemH = stemText.height;
    const sg = this.add.graphics();
    sg.fillStyle(0x06121f, 0.74);
    sg.fillRoundedRect(640 - 350, 126, 700, bannerH + stemH + 38, 16);
    sg.lineStyle(1.2, 0xd4a017, 0.55);
    sg.strokeRoundedRect(640 - 350, 126, 700, bannerH + stemH + 38, 16);
    root.add(sg);
    if (banner) {
      root.add(
        this.add
          .text(640, 138, banner, {
            fontFamily: FONTS.kai, fontSize: '16px', fontStyle: 'bold', color: '#ffb199',
          })
          .setOrigin(0.5, 0)
          .setShadow(0, 2, 'rgba(0,0,0,0.85)', 5),
      );
    }
    root.add(stemText);

    // 选项：2×2 气泡围绕行动者头顶（紧凑 260×64，位于头顶上方不遮脸）
    const options: QuestionUi['options'] = [];
    question.options.forEach((option, index) => {
      const col = index % 2;
      const row = Math.floor(index / 2);
      // 画框内线安全区（24 边距）：气泡半宽 130 → 中心 clamp 到 [156, 1124]
      const cx = Math.max(156, Math.min(1124, anchorX + (col === 0 ? -133 : 133)));
      const cy = baseY - 250 + row * 68;
      const rect = { x: cx, y: cy, width: 260, height: 64 };
      const og = this.add.graphics();
      og.fillStyle(0x0d2233, 0.94);
      og.fillRoundedRect(cx - 130, cy - 32, 260, 64, 12);
      og.lineStyle(1.6, 0xd4a017, 0.85);
      og.strokeRoundedRect(cx - 130, cy - 32, 260, 64, 12);
      root.add(og);
      root.add(this.add.circle(cx - 112, cy, 12, 0xd4a017, 1));
      root.add(
        this.add
          .text(cx - 112, cy, option.displayKey, { fontFamily: FONTS.title, fontSize: '13px', fontStyle: 'bold', color: '#1a1206' })
          .setOrigin(0.5),
      );
      const fs = option.text.length > 40 ? 12 : option.text.length > 26 ? 13 : 14;
      const lines = wrapTextByWidth(option.text, 196, { fontFamily: FONTS.body, fontSize: fs });
      if (lines.length > 3) {
        lines.length = 3;
        lines[2] = `${lines[2]!.slice(0, -1)}…`;
      }
      root.add(
        this.add
          .text(cx - 92, cy, lines.join('\n'), {
            fontFamily: FONTS.body,
            fontSize: `${fs}px`,
            color: '#f4ecd8',
            lineSpacing: 1,
          })
          .setOrigin(0, 0.5),
      );
      const zone = this.add.zone(cx, cy, 260, 64).setOrigin(0.5).setInteractive({ useHandCursor: true });
      root.add(zone);
      zone.on('pointerup', () => this.answerQuestion(option.isCorrect));
      options.push({ displayKey: option.displayKey, text: option.text, isCorrect: option.isCorrect, rect, zone });
    });
    if (kind === 'action') {
      root.add(
        this.add
          .text(640, 612, '点击角色头顶选项作答 · 答对命中，答错落空遭反击', {
            fontFamily: FONTS.body, fontSize: '14px', color: '#9fc3d8',
          })
          .setOrigin(0.5)
          .setShadow(0, 1, 'rgba(0,0,0,0.7)', 3),
      );
    }

    let skip: ButtonHandle | null = null;
    if (kind === 'defense') {
      skip = createButton(this, {
        x: 640, y: 612, width: 180, height: 36, label: this.skipButtonLabel, variant: 'ghost', fontSize: 16, plain: true,
        parent: root, onClick: () => this.answerQuestion(false, true),
      });
    }
    this.questionUi = { root, options, skip, kind, questionId: question.id, stem: question.stem, tag: question.tag, pending };
    this.tweens.add({ targets: root, alpha: 1, duration: 150, ease: 'Sine.easeOut' });
    this.updateDebug();
  }

  private closeQuestion(): void {
    if (!this.questionUi) return;
    this.questionUi.root.destroy(true);
    this.questionUi = null;
    this.enemySkillWarn = null;
  }

  private answerQuestion(correct: boolean, skipped = false): void {
    const ui = this.questionUi;
    if (!ui || this.transitioning || this.presentationBusy || this.finishing) return;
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
    this.closeQuestion();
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
    this.pendingTicker = latest?.text ?? null;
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
    if (kind === 'artifact') return getTreasureEntries().find((t) => t.id === entryId)?.name ?? '';
    if (kind === 'divine') return getDivineArtEntries().find((d) => d.id === entryId)?.name ?? '';
    if (kind === 'item') return getEquipmentEntries().find((e) => e.id === entryId)?.name ?? '';
    return '';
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
    return actor.hp > 0 && actor.statuses.some((s) => s.kind === 'stun' || s.kind === 'sealed');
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
        `第 ${this.state.round} 回合 · 敌方来袭！点击头顶选项防守：答对减伤 60%，连对 3 次完美格挡；可跳过（全额受击）`,
    );
    const question = this.pool.draw('defense');
    this.openQuestion(this.toDisplayQuestion(question), { defense: pending }, this.enemySkillWarn ?? undefined);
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
    // 变化形态条目（入形/形态普攻/形态招式共用签名音）
    for (const formEntry of Object.values(PRESENTATION.forms ?? {})) addEntry(formEntry);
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
        ...(b.passiveEntryId ? { passiveEntryId: b.passiveEntryId } : {}),
        ...(b.passiveMode ? { passiveMode: b.passiveMode } : {}),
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
      const needsSfx = plan.sfx.length > 0;
      const needsEntrance = !this.rosterEntrance.done;
      if (needsFx || needsSfx || needsEntrance) {
        this.presentationBusy = true;
        this.updateDebug();
        const waits: Promise<unknown>[] = [this.rosterEntrancePromise ?? Promise.resolve()];
        if (needsFx) waits.push(this.ensureFxAssets(fxIds, token));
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
        if (beat.actorId) {
          if (beat.source === 'passive') this.showPassiveCue(beat);
          else this.showActionLabel(beat.actorId, beat.text ?? '');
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

  /** 飘字（伤害/暴击/格挡/闪避/护盾/治疗/复活/状态），clamp 在画框安全区内、depth 低于题目 UI。 */
  private showBeatPopup(beat: PlannedBeat): void {
    if (this.fastCombat) return;
    const view = beat.targetId ? this.unitViews.get(beat.targetId) : undefined;
    let x = view ? view.baseX : GAME_WIDTH / 2;
    let y = view ? view.baseY - view.artHeight - 18 : 360;
    x = Math.max(130, Math.min(GAME_WIDTH - 130, x));
    y = Math.max(ANIMS.safeArea.y + 22, Math.min(ANIMS.safeArea.y + ANIMS.safeArea.height - 34, y));
    const tone = beat.tone ?? 'damage';
    const color = POPUP_COLORS[tone] ?? '#ffe2a0';
    const large = tone === 'crit' || tone === 'perfect' || tone === 'revive';
    const size = large ? 30 : tone === 'status' || tone === 'info' ? 20 : 24;
    const text = beat.text ?? '';
    if (!text) return;
    const label = this.add
      .text(x, y, text, {
        fontFamily: FONTS.title,
        fontSize: `${size}px`,
        fontStyle: 'bold',
        color,
        stroke: '#1a0f08',
        strokeThickness: tone === 'crit' ? 5 : 4,
      })
      .setOrigin(0.5)
      .setDepth(360);
    this.tweens.add({
      targets: label,
      y: y - (tone === 'crit' ? 62 : 44),
      alpha: 0,
      duration: tone === 'status' || tone === 'info' ? 620 : 760,
      ease: 'Cubic.easeOut',
      onComplete: () => label.destroy(),
    });
  }

  /** 招式/段位/防御标签（小字浮于角色头顶，不遮挡 UI；减弱动效保留）。 */
  private showActionLabel(actorId: string, text: string): void {
    if (this.fastCombat || !text) return;
    const view = this.unitViews.get(actorId);
    const x = Math.max(150, Math.min(GAME_WIDTH - 150, view ? view.baseX : GAME_WIDTH / 2));
    const y = Math.max(ANIMS.safeArea.y + 26, view ? view.baseY - view.artHeight - 52 : 300);
    const long = text.length > 9;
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
          const outcomeV = applyCombatVictory(this.save, {
            nan: this.state.nan,
            difficulty: this.state.difficulty,
            stars: evaluation.stars,
          });
          const persisted = store.saveV3(outcomeV.save);
          this.resultReward = outcomeV.reward;
          if (!persisted) showToast(this, '本地存储不可用，进度可能无法保留', { y: 700, duration: 2200 });
        } catch (error) {
          console.warn('[西行问道] 胜利结算未写入：', error);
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
    const root = this.add.container(0, 0).setDepth(600).setAlpha(0);
    const scrim = this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x030b13, 0.86).setInteractive();
    root.add(scrim);
    const g = this.add.graphics();
    drawPanel(g, {
      x: 260, y: 110, width: 760, height: 500, fill: COLORS.paperWarm, fillAlpha: 1,
      border: 0xc39b56, borderAlpha: 0.95, borderWidth: 2.4, radius: 24, shadow: true, shadowAlpha: 0.55,
      innerBorder: true, innerBorderAlpha: 0.4, innerInset: 10, corners: true, cornerLength: 18,
    });
    root.add(g);
    const victory = outcome === 'victory';
    root.add(
      this.add
        .text(640, 168, victory ? '此难已渡' : '师父被擒', {
          fontFamily: FONTS.title, fontSize: '46px', fontStyle: 'bold', color: victory ? '#8c1f2c' : '#4c4133',
        })
        .setOrigin(0.5)
        .setShadow(0, 3, 'rgba(90,60,20,0.18)', 4),
    );
    if (victory && this.resultReward) {
      const reward = this.resultReward;
      const lines = [
        `战斗评价 ${reward.stars}★ ｜ 灵力 +${reward.expGain} ｜ 灵石 +${reward.lingshiGain}`,
        reward.jingwenGain > 0 ? `经文碎片 +${reward.jingwenGain}（三难皆明）` : '',
        reward.leveledUp ? `行者境界提升 · Lv.${reward.previousLevel} → Lv.${reward.newLevel}` : '',
        reward.newAchievements.length > 0 ? `新成就 · ${reward.newAchievements.map((a) => a.name).join(' · ')}` : '',
        reward.newTitle ? `新称号「${reward.newTitle}」` : '',
        reward.finalePending ? '八十一难圆满 · 返回舆图见终章' : '',
      ].filter(Boolean);
      root.add(
        this.add
          .text(640, 236, lines.join('\n'), {
            fontFamily: FONTS.body, fontSize: '21px', color: '#4c3d28', align: 'center', lineSpacing: 12,
          })
          .setOrigin(0.5, 0),
      );
      // 星级
      const stars = this.add
        .text(640, 420, '★★★★★'.slice(0, reward.stars) + '☆☆☆☆☆'.slice(0, 5 - reward.stars), {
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
    // 三按钮须收在结算面板（x 260–1020，内边距 22 → 可用 282–998）之内
    createButton(this, {
      x: threeWay ? 398 : 480, y: 540, width: threeWay ? 232 : 300, height: 56, label: primaryLabel, variant: 'primary', fontSize: threeWay ? 20 : 24,
      parent: root, onClick: () => (victory ? this.returnToMap() : this.retry()),
    });
    createButton(this, {
      x: threeWay ? 632 : 830, y: 540, width: threeWay ? 204 : 260, height: 56, label: secondaryLabel, variant: 'paperOutline', fontSize: threeWay ? 20 : 22,
      parent: root, onClick: () => (victory ? this.retry() : this.returnToMap()),
    });
    if (threeWay) {
      createButton(this, {
        x: 874, y: 540, width: 248, height: 56, label: '开始下一关挑战 →', variant: 'gold', fontSize: 19,
        parent: root, onClick: () => this.nextLevel(),
      });
    }
    this.resultUi = { root, stars: this.state.stars ?? 1, outcome };
    this.tweens.add({ targets: root, alpha: 1, duration: 200, ease: 'Sine.easeOut' });
    this.updateDebug();
  }

  private retry(): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.restart({ nan: this.state.nan, difficulty: this.state.difficulty } satisfies CombatData);
  }

  /** 达到通关条件（胜利）且未到第 81 难：直接开下一关（沿用当前难度）。 */
  private nextLevel(): void {
    if (this.transitioning) return;
    if (this.state.result !== 'victory' || this.state.nan >= 81) return;
    this.transitioning = true;
    this.scene.restart({ nan: this.state.nan + 1, difficulty: this.state.difficulty } satisfies CombatData);
  }

  private returnToMap(): void {
    if (this.transitioning) return;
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
      if (event.key === 'Escape') {
        event.preventDefault();
        if (this.questionUi.kind === 'defense') this.answerQuestion(false, true);
        else this.closeQuestion();
      } else {
        const key = event.key.toLowerCase();
        let index = ['1', '2', '3', '4'].indexOf(key);
        if (index < 0) index = ['a', 'b', 'c', 'd'].indexOf(key);
        if (index >= 0 && index < this.questionUi.options.length) {
          event.preventDefault();
          this.answerQuestion(this.questionUi.options[index]!.isCorrect);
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
    const party: DebugCombatUnit[] = this.state.party.map((u) => ({
      id: u.id, name: u.name, level: u.level, hp: u.hp, maxHp: u.maxHp,
      isCore: u.isCore, isEnemy: false, defending: this.state.defendingIds.has(u.id),
      statuses: u.statuses.map((s) => s.kind),
      ...displayTransform(u.id),
    }));
    const enemies: DebugCombatUnit[] = this.state.enemies.map((u) => ({
      id: u.id, name: u.name, level: u.level, hp: u.hp, maxHp: u.maxHp,
      isCore: false, isEnemy: true, defending: false,
      statuses: u.statuses.map((s) => s.kind),
      ...displayTransform(u.id),
    }));
    let question: DebugCombatQuestion | null = null;
    if (this.questionUi) {
      const options: DebugCombatOption[] = this.questionUi.options.map((o) => ({
        displayKey: o.displayKey, text: o.text, isCorrect: o.isCorrect, rect: o.rect,
      }));
      question = {
        id: this.questionUi.questionId,
        stem: this.questionUi.stem,
        tag: this.questionUi.tag,
        options,
        kind: this.questionUi.kind,
        skippable: this.questionUi.kind === 'defense',
      };
    }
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
      activeActorId: this.state.phase === 'party' && !this.questionUi ? (active?.id ?? null) : null,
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
      skipButton: this.questionUi?.skip ? { ...this.questionUi.skip.rect, enabled: true } : null,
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
    };
    const buttons: Record<string, DebugButton> = {};
    buttons.back = { ...this.backButton.rect, enabled: true };
    buttons['fast-toggle'] = { ...this.fastButton.rect, enabled: true };
    buttons['motion-toggle'] = { ...this.motionButton.rect, enabled: true };
    ACTIONS.forEach((action, index) => {
      buttons[`action-${action.kind}`] = {
        x: 103 + index * 176, y: 668, width: 158, height: 52,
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
      buttons['result-primary'] = {
        x: threeWay ? 398 : 480, y: 540, width: threeWay ? 232 : 300, height: 56,
        label: this.resultUi.outcome === 'victory' ? '返回世界地图' : '重新挑战', enabled: true,
      };
      buttons['result-secondary'] = {
        x: threeWay ? 632 : 830, y: 540, width: threeWay ? 204 : 260, height: 56,
        label: this.resultUi.outcome === 'victory' ? '再战一次' : '返回世界地图', enabled: true,
      };
      if (threeWay) {
        buttons['result-next'] = { x: 874, y: 540, width: 248, height: 56, label: '开始下一关挑战 →', enabled: true };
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
