import { GAME_VERSION } from '../config/gameConfig';
import type { TreasureRarity, TreasureStats } from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import type { SaveDataV4 } from '../domain/rpg/progress';
import type { SfxTraceEntry } from '../services/audio';
import type { CombatFxRuntimeStats } from '../ui/combatFx';
import { runtime } from './runtime';

/** 所有坐标均为 720×1280 设计坐标，x/y 表示矩形中心点。 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DebugButton extends Rect {
  label: string;
  enabled?: boolean;
  /** V2.4.1：左侧小图标（行动菜单：attack/skill/artifact/divine/item/defend/flee） */
  icon?: string;
}

export type DebugSceneName =
  | 'BootScene'
  | 'BootError'
  | 'MainMenuScene'
  | 'RankingScene'
  | 'WorldMapScene'
  | 'BattleScene'
  | 'TrainingScene'
  | 'CodexScene'
  | 'CombatScene';

/** 账号与同步调试状态（不含任何密码/令牌）。 */
export interface DebugAccount {
  phase: 'checking' | 'guest' | 'authenticated' | 'expired';
  userId: string | null;
  username: string | null;
  nickname: string | null;
  rankingVisible: boolean | null;
  sync: 'guest' | 'synced' | 'syncing' | 'pending' | 'offline' | 'error' | 'auth-expired';
  serviceAvailable: boolean;
  error: string | null;
  lastSyncedAt: string | null;
}

export interface DebugRankingRow {
  rank: number;
  nickname: string;
  isSelf: boolean;
  title?: string;
  honor?: number;
  totalStars?: number;
  clearedCombos?: number;
  litLevels?: number;
  playerLevel?: number;
  stars?: number;
  achievedAt?: string;
}

export interface DebugRanking {
  tab: 'overall' | 'level';
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  rows: DebugRankingRow[];
  me: DebugRankingRow | null;
  nan: number;
  difficulty: Difficulty;
  pickerOpen: boolean;
}

export interface DebugMenu {
  litCount: number;
  progressTotal: number;
  recommendedNan: number;
  /** 主菜单三轨音频开关状态（无面板时为 null） */
  audio: { bgmEnabled: boolean; sfxEnabled: boolean; voiceEnabled: boolean } | null;
}

export interface DebugMapNode {
  id: number;
  name: string;
  /** 当前屏幕坐标（已应用滚动），同时写入 width/height 便于点击 */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 是否已按顺序解锁并可点击 */
  unlocked: boolean;
  /** 仍不可点击时的原因：progress=未通过上一难；scope=第 11–81 难后续开放；null=可点击 */
  lockReason: 'progress' | 'scope' | null;
  clickable: boolean;
  cleared: boolean;
  clearedDifficulties: Difficulty[];
  suggested: boolean;
  /** 该关历史最高星评（0–5，无成绩为 null），用于节点星标 */
  bestStars: number | null;
}

export interface DebugDifficultyOption {
  difficulty: Difficulty;
  count: number;
  selected: boolean;
  cleared: boolean;
  bestScore: number | null;
  bestStars: number | null;
  rect: Rect;
}

export interface DebugMapModal {
  nan: number;
  levelName: string;
  summary: string;
  characters: string;
  tag: string;
  selectedDifficulty: Difficulty;
  options: DebugDifficultyOption[];
  startButton: DebugButton;
  closeButton: DebugButton;
  backButton: DebugButton;
}

export interface DebugMap {
  nodes: DebugMapNode[];
  scroll: number;
  maxScroll: number;
  contentHeight: number;
  viewportTop: number;
  viewportBottom: number;
  modal: DebugMapModal | null;
  /** 劫难简报是否打开（含难号与关卡名） */
  brief: { nan: number; levelName: string; cast: string[]; foe: string | null } | null;
  /** 终章卡状态 */
  finale: {
    visible: boolean;
    litCount: number;
    perfectCount: number;
    close: DebugButton | null;
  } | null;
  /** 筋斗云跳转面板是否打开 */
  jumpOpen: boolean;
}

export type DebugOptionState = 'idle' | 'correct' | 'wrong' | 'dimmed';

export interface DebugQuizOption {
  displayKey: string;
  sourceKey: string;
  text: string;
  state: DebugOptionState;
  /** 是否已被手动提示排除 */
  excluded: boolean;
  /** 是否被火眼金睛自动排除 */
  autoExcluded: boolean;
  rect: Rect;
}

export interface DebugConfirm {
  continueButton: DebugButton;
  leaveButton: DebugButton;
}

export interface DebugQuiz {
  nan: number;
  levelName: string;
  difficulty: Difficulty;
  questionIndex: number;
  totalQuestions: number;
  /** 当前进程分值（从 10.0 起，每错一题按比例扣减） */
  score: number;
  /** 剩余手动提示次数 */
  hintsRemaining: number;
  /** 已消耗的手动提示次数 */
  hintsUsed: number;
  /** 剩余护体次数（未装备为 0） */
  shieldRemaining: number;
  /** 已触发的护体抵消次数 */
  shieldedWrongCount: number;
  /** 火眼金睛剩余自动排除次数 */
  autoExclusionsLeft: number;
  /** 提示按钮（无提示容量或不可用时为 null/disabled） */
  hintButton: DebugButton | null;
  /** 本关应劫者（敌方）人名：foe 优先，无 foe 取 cast 首位；无人物时为 null */
  enemyName: string | null;
  phase: 'answering' | 'feedback';
  ended: boolean;
  questionId: string;
  questionType: string;
  stem: string;
  tag: string;
  analysis: string;
  analysisVisible: boolean;
  selectedDisplayKey: string | null;
  correctCount: number;
  options: DebugQuizOption[];
  nextButton: DebugButton | null;
  confirm: DebugConfirm | null;
}

export interface DebugResult {
  outcome: 'victory' | 'failure';
  title: string;
  nan: number;
  levelName: string;
  difficulty: Difficulty;
  correctCount: number;
  totalQuestions: number;
  /** 最终得分 0–10（一位小数） */
  score: number;
  /** 最终星级 0–5（0.5 步进） */
  stars: number;
  expGain: number;
  firstClear: boolean;
  previousLevel: number;
  newLevel: number;
  leveledUp: boolean;
  persistenceWarning: boolean;
  /** 结算页底部状态说明（升级 / 首次点亮解锁 / 三难皆明 / 十难皆明 / 重复通关等） */
  note: string;
  shieldedWrongCount: number;
  hintsUsed: number;
  expBonus: number;
  lingshiGain: number;
  jingwenGain: number;
  newAchievements: { id: string; name: string; honor: number }[];
  newTitle: string | null;
  finalePending: boolean;
  /** 结算页展示的本关人物名（同 quiz.enemyName） */
  enemyName: string | null;
  buttons: Record<string, DebugButton>;
}

export interface DebugTrainingSkill {
  id: string;
  name: string;
  glyph: string;
  level: number;
  maxLevel: number;
  unlocked: boolean;
  unlockReason: string | null;
  unlockCost: { lingshi: number; jingwen: number } | null;
  canUpgrade: boolean;
  upgradeReason: string | null;
  upgradeCost: { lingshi: number; jingwen: number } | null;
  upgradeRequireLevel: number | null;
  equipped: boolean;
  /** 效果说明（{level} 已替换为当前等级） */
  effect: string;
  /** 主操作按钮：解锁 / 升级 / 装备 / 卸下 / 禁用 */
  button: DebugButton;
  /** 素材图标相对 URL（缺失为 null → 程序化占位） */
  icon: string | null;
}

export interface DebugTrainingAchievement {
  id: string;
  name: string;
  description: string;
  honor: number;
  unlocked: boolean;
}

export interface DebugTraining {
  playerLevel: number;
  exp: number;
  /** 下一级所需累计灵力；已满级为 -1 */
  nextLevelExp: number;
  maxLevel: number;
  slots: number;
  equippedCount: number;
  title: string;
  honor: number;
  lingshi: number;
  jingwen: number;
  activeTab: 'skills' | 'honor';
  /** V2.4：宝物栏真实携带状态（3 槽）与属性合计 */
  treasureLoadout: (string | null)[];
  treasureStats: TreasureStats;
  skills: DebugTrainingSkill[];
  achievements: DebugTrainingAchievement[];
  profile: {
    litCount: number;
    perfectCount: number;
    hellClearCount: number;
    hellRawPerfectCount: number;
  };
}

export interface DebugCodexCard {
  nan: number;
  name: string;
  unlocked: boolean;
  groupOrdinal: string;
  bestStars: number | null;
  rect: Rect;
}

export interface DebugCodexDetail {
  nan: number;
  name: string;
  summary: string;
  characters: string;
  tag: string;
  groupOrdinal: string;
  groupTitle: string;
  bestStars: number | null;
  clearedDifficulties: Difficulty[];
}

export interface DebugCodex {
  collected: number;
  total: number;
  /** 当前八程筛选（ordinal，如「第一程」）；null = 全部 */
  groupFilter: string | null;
  page: number;
  totalPages: number;
  pageSize: number;
  cards: DebugCodexCard[];
  detail: DebugCodexDetail | null;
  groupButtons: DebugButton[];
  /** V2.4 顶层页签：关卡图鉴 / 西游法宝录 */
  tab: 'levels' | 'treasures';
  /** V2.4 宝物图鉴运行态（关卡页签时为 null） */
  treasures: DebugTreasureCodex | null;
}

export interface DebugTreasureDrop {
  id: string;
  name: string;
  rarity: TreasureRarity;
  stars: number;
  autoCarried: boolean;
  slotIndex: number | null;
  sourceLine: string;
  ownedCount: number;
  firstClear: boolean;
}

export interface DebugTreasureCard {
  id: string;
  name: string;
  rarity: TreasureRarity;
  stars: number;
  owned: boolean;
  legacy: boolean;
  droppable: boolean;
  equippedSlot: number | null;
  animated: boolean;
  currentFrame: number;
  rect: Rect;
}

export interface DebugTreasureDetail {
  id: string;
  name: string;
  rarity: TreasureRarity;
  stars: number;
  owned: boolean;
  legacy: boolean;
  droppable: boolean;
  animated: boolean;
  currentFrame: number;
  frameCount: number;
  panelRect: Rect;
  loadoutEnabled: boolean;
}

export interface DebugTreasureCodex {
  filter: 'all' | 'owned' | 'missing';
  rarityFilter: TreasureRarity | null;
  page: number;
  totalPages: number;
  pageSize: number;
  ownedCount: number;
  collectibleTotal: number;
  catalogTotal: number;
  legacyCount: number;
  loadout: (string | null)[];
  cards: DebugTreasureCard[];
  detail: DebugTreasureDetail | null;
  slotRects: Rect[];
  animatedCount: number;
}

export interface DebugCombatUnit {
  id: string;
  name: string;
  level: number;
  /** V2.4：当前实际参与战斗计算的攻击/防御（含装备被动与宝物加成，供验收公式） */
  atk: number;
  def: number;
  hp: number;
  maxHp: number;
  isCore: boolean;
  isEnemy: boolean;
  defending: boolean;
  statuses: string[];
  /** V2.4.1：状态徽章（图标字 + 剩余回合；与画面上的持久徽章一致） */
  statusChips?: { kind: string; label: string; glyph: string; turns: number; color: string }[];
  /** 当前容器显示变换（验证入场/动作落位/透明度） */
  x?: number;
  y?: number;
  alpha?: number;
  /** V2.4.4：当前画面实际显示的形态立绘 id（null = 常身；缺图回退常身也记 null） */
  portraitFormId?: string | null;
}

export interface DebugCombatOption {
  displayKey: string;
  text: string;
  isCorrect: boolean;
  rect: Rect;
}

/** V2.4：题卷文本实测贴合（Phaser Text 实际高度；防多行文本越出卡片/底板回归；坐标=设计坐标，含当前滚动偏移）。 */
export interface DebugCombatTextFitBox {
  top: number;
  bottom: number;
  /** 题卷上沿（设计坐标，恒 130） */
  panelTop: number;
  /** 题卷下沿（设计坐标，恒 680） */
  panelBottom: number;
  ok: boolean;
}

export interface DebugCombatTextFitOption {
  key: string;
  top: number;
  bottom: number;
  cardTop: number;
  cardBottom: number;
  ok: boolean;
}

export interface DebugCombatQuestionTextFit {
  /** 任一项不贴合即为 true；overflow=false 要求所有项 ok（含题干/头部/帮助/全部选项） */
  overflow: boolean;
  /** 题干渲染块 vs 题干底板（同时校验在题卷内；≥4px 余量） */
  stem: DebugCombatTextFitBox;
  /** 各选项渲染块 vs 各自卡片（≥4px 余量） */
  options: DebugCombatTextFitOption[];
  /** 头部上下文 vs 头部区（题卷顶～分隔线） */
  header: DebugCombatTextFitBox;
  /** 帮助行 vs 题卷 */
  help: DebugCombatTextFitBox;
}

export interface DebugCombatQuestion {
  id: string;
  stem: string;
  tag: string;
  options: DebugCombatOption[];
  kind: 'action' | 'defense';
  /** 防守判定可跳过 */
  skippable: boolean;
  /** V2.4 固定题卷：头部「攻/技/宝/通/守」+ 判定角色/来敌 */
  header: string;
  /** 题卷容器（中心点 + 宽高），必须位于安全区内 */
  panelRect: Rect;
  /** 作答后锁定（连点/键盘重复不再结算） */
  locked: boolean;
  layout: 'grid' | 'list';
  scrollable: boolean;
  feedback: 'none' | 'correct' | 'wrong' | 'skipped';
  /** V2.4：Phaser 实测文本贴合（Q0349 6 行 B 选项越卡回归断言用；overflow=false 表示全项 ok） */
  textFit: DebugCombatQuestionTextFit;
  /** V2.4.1：头部条目图标（技能/宝物/神通/道具；攻击/防守为 null） */
  headerIcon?: { kind: 'skill' | 'artifact' | 'divine' | 'item'; id: string; name?: string } | null;
}

export interface DebugCombatAction {
  kind: 'attack' | 'skill' | 'artifact' | 'divine' | 'item' | 'defend' | 'flee';
  label: string;
  enabled: boolean;
  rect: Rect;
  /** V2.4.1：行动按钮左侧小图标键（与按钮一致） */
  icon?: string;
  /** 置灰原因/提示（如未携带宝物） */
  hint?: string;
}

export interface DebugCombatMenuEntry {
  id: string;
  label: string;
  enabled: boolean;
  rect: Rect;
  sub?: string;
  usesLeft?: number;
  maxUses?: number;
  slot?: number;
  /** V2.4.1：条目图标与效果标签（E2E 断言用） */
  iconKind?: 'artifact' | 'skill' | 'divine' | 'item';
  iconGlyph?: string;
  iconUsesArt?: boolean;
  iconTone?: string;
  rarity?: string;
  effectChips?: { key: 'main' | 'extra'; text: string; tone: string }[];
  /** 技能菜单（issue #4 M2-UI）：禁用原因/分组标记（只增字段） */
  reason?: string | null;
  group?: string;
}

export interface DebugCombatPlanBeat {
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
  /** V2.4.4：形态换图拍（入形→formId，收形→null） */
  formChange?: { unitId: string; formId: string | null };
  /** V2.3 定稿：sync beat 的投影视图（该时刻应显示的气血/气/连对/回合） */
  view?: { hp: Record<string, number>; qi?: number; combo?: number; round?: number };
  /** V2.4.1：附加效果提示 beat 的载荷（source='extra'） */
  extra?: { label: string; detail: string; icon: string; tone: string; kind: string; status?: string; targetIds: string[] };
}

export interface DebugCombatPlan {
  id: string;
  kind: string;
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
  passiveCues: { entryId: string; holderId: string; mode: string; label: string; at: number; reason?: string; element?: string }[];
  beats: DebugCombatPlanBeat[];
  bossName: string | null;
}

export interface DebugCombat {
  nan: number;
  difficulty: Difficulty;
  round: number;
  phase: 'party' | 'enemy' | 'ended';
  result: 'victory' | 'defeat' | null;
  party: DebugCombatUnit[];
  enemies: DebugCombatUnit[];
  qi: number;
  maxQi: number;
  combo: number;
  maxCombo: number;
  activeActorId: string | null;
  pendingTargetId: string | null;
  /** 当前行动/防守判定题（无题时为 null） */
  question: DebugCombatQuestion | null;
  /** 我方行动菜单（party 阶段选择行动时可用） */
  actions: DebugCombatAction[];
  /** 四体系子菜单（技能/法宝/神通/道具选择中；无则为 null） */
  menu: { kind: 'skill' | 'artifact' | 'divine' | 'item'; title: string; entries: DebugCombatMenuEntry[] } | null;
  /** 选目标阶段可点的敌方（rect 为中心） */
  targetOptions: { enemyId: string; rect: Rect }[];
  judgments: { correct: number; total: number };
  stars: number | null;
  fastCombat: boolean;
  skipButton: DebugButton | null;
  /** 打斗表现（issue #1）：减弱动效/低端机/当前演出与命中帧音效日志 */
  reducedMotion: boolean;
  lowEnd: boolean;
  presentationBusy: boolean;
  lastPlan: DebugCombatPlan | null;
  sfxLog: string[];
  hitMarkers: { at: number; action: string; planId: string; sfx: string[] }[];
  /** V2.3.0 后续：独立特效图按需加载/使用情况（验收用） */
  fxAssetsLoaded: number;
  fxAssetsTotal: number;
  fxAssetsUsed: string[];
  fxGlyphsUsed: string[];
  lastFxAsset: string | null;
  lastFxAssetMirrored: boolean;
  lastFxAssetGlyph: string | null;
  /** V2.3 定稿：入场/预加载/投影/残影/音效时序与运行指标（验收用） */
  rosterEntrance: { startedAt: number; doneAt: number | null; count: number; done: boolean };
  bossEntrance: { planAt: number | null; startedAt: number | null; doneAt: number | null };
  lastFxTriggeredAt: number | null;
  displayedHp: Record<string, number>;
  lastSyncView: { hp: Record<string, number>; qi?: number; combo?: number; round?: number } | null;
  afterimages: { spawned: number; active: number; lastMotion: string | null };
  ambient: { tweens: number; paused: number; eventActive: boolean; eventPaused: boolean };
  combatFx: CombatFxRuntimeStats;
  sfxTrace: SfxTraceEntry[];
  /** 被动 loadout 与已触发（真实归因）的条目 */
  passiveLoadout: { entryId: string; holderId: string; group: string }[];
  passiveTriggered: string[];
  /** V2.4：本场携带宝物（槽位顺序，含 null）与属性合计 */
  treasureLoadout: (string | null)[];
  treasureStats: TreasureStats;
  /** V2.4：本场宝物使用次数计数（key = 宝物 id；答错也消耗） */
  artifactUses: Record<string, number>;
  /** V2.4：本场胜利掉落的新宝物（无掉落/失败为 null） */
  resultTreasure: DebugTreasureDrop | null;
  /** V2.4.1：最近一次「附加效果」提示（callout）运行态（无则 null） */
  extraCue: DebugCombatExtraCue | null;
  /** V2.4.1：本场累计展示过的附加效果提示次数 */
  extraCuesShown: number;
  /** V2.4.1：当前存活飘字（图标药丸/文字）的初始矩形与文案——用于断言多目标/多状态不重叠、在安全区 */
  popups: DebugCombatPopup[];
  /** 技能系统（issue #4 M2-UI，只增字段）：目标选择态（可选目标 id 列表） */
  targetPick?: { entryId: string; formId: string | null; legalTargetIds: string[] } | null;
  /** 形态选择面板（可选形态 id 列表） */
  formPick?: { skillId: string; formIds: string[] } | null;
  /** V2.4.4：形态图片资源与选择卡图标挂载状态（验收用） */
  formArt?: { spritesLoaded: string[]; iconsLoaded: string[]; pickIconsShown: string[] };
  /** 单位状态徽标数据（unitId → 徽标文案：状态/形态/分身，与 HUD 同口径） */
  unitBadges?: Record<string, string[]>;
  /** 敌方技能预警文案（防守题题干板上方一行；无则为 null） */
  enemySkillWarn?: string | null;
  /** Boss 当前阶段名（未进入阶段/Boss 关以外为 null） */
  bossPhaseName?: string | null;
  /** 战斗环境（水域；非水战为 null） */
  environment?: 'water' | null;
}

/** V2.4.1：单枚飘字（坐标/宽高为生成时的初始包围盒；飘字只向上浮动，相对间距保持不变）。 */
export interface DebugCombatPopup {
  text: string;
  tone: string;
  reaction: string | null;
  targetId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 生成时刻（ms，从场景时间轴起算）与预计销毁时刻 */
  at: number;
  until: number;
}

/** V2.4.1：附加效果提示（渲染实测：可见时长为 held 期间；E2E 可断言 label/detail/targetIds）。 */
export interface DebugCombatExtraCue {
  visible: boolean;
  label: string;
  detail: string;
  icon: string;
  tone: string;
  kind: string;
  status: string | null;
  targetIds: string[];
  shownAt: number;
  holdUntil: number;
  sequence: number;
}

export interface DebugSnapshot {
  version: string;
  scene: DebugSceneName;
  title: string | null;
  /** 当前浮层提示（如点亮提示、未开放提示），无提示时为 null */
  toast: string | null;
  buttons: Record<string, DebugButton>;
  menu: DebugMenu | null;
  map: DebugMap | null;
  quiz: DebugQuiz | null;
  result: DebugResult | null;
  training: DebugTraining | null;
  codex: DebugCodex | null;
  combat: DebugCombat | null;
  ranking: DebugRanking | null;
  account: DebugAccount | null;
  error: string | null;
  bank: {
    loaded: boolean;
    levels: number | null;
    questions: number | null;
    byDifficulty: Record<Difficulty, number> | null;
    source: {
      originalQuestions: number;
      keptSourceQuestions: number;
      droppedDuplicateRows: number;
      generatedQuestions: number;
    } | null;
  };
  save: SaveDataV4 | null;
}

interface InternalState {
  scene: DebugSceneName;
  title: string | null;
  toast: string | null;
  buttons: Record<string, DebugButton>;
  menu: DebugMenu | null;
  map: DebugMap | null;
  quiz: DebugQuiz | null;
  result: DebugResult | null;
  training: DebugTraining | null;
  codex: DebugCodex | null;
  combat: DebugCombat | null;
  ranking: DebugRanking | null;
  account: DebugAccount | null;
  error: string | null;
}

const emptyState = (): InternalState => ({
  scene: 'BootScene',
  title: null,
  toast: null,
  buttons: {},
  menu: null,
  map: null,
  quiz: null,
  result: null,
  training: null,
  codex: null,
  combat: null,
  ranking: null,
  account: null,
  error: null,
});

let state: InternalState = emptyState();

/** 每个场景 create() 时调用，清掉上一场景的调试信息。 */
export function resetDebugScene(scene: DebugSceneName, title: string | null = null): void {
  // 账号/同步状态跨场景保留（由账号服务主动 patch，不随场景切换丢失）。
  state = { ...emptyState(), scene, title, account: state.account };
}

export function patchDebug(patch: Partial<InternalState>): void {
  state = { ...state, ...patch };
}

export function getDebugState(): Readonly<InternalState> {
  return state;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function getDebugSnapshot(): DebugSnapshot {
  const bank = runtime.bank;
  const store = runtime.saveStore;
  return clone({
    version: GAME_VERSION,
    scene: state.scene,
    title: state.title,
    toast: state.toast,
    buttons: state.buttons,
    menu: state.menu,
    map: state.map,
    quiz: state.quiz,
    result: state.result,
    training: state.training,
    codex: state.codex,
    combat: state.combat,
    ranking: state.ranking,
    account: state.account,
    error: state.error,
    bank: {
      loaded: bank !== null,
      levels: bank?.counts.levels ?? null,
      questions: bank?.counts.questions ?? null,
      byDifficulty: bank?.counts.byDifficulty ?? null,
      source: bank?.sourceInfo ?? null,
    },
    save: store ? store.loadV4() : null,
  });
}

declare global {
  interface Window {
    __XIXING__?: {
      version: string;
      getSnapshot: () => DebugSnapshot;
    };
  }
}

if (typeof window !== 'undefined') {
  window.__XIXING__ = {
    version: GAME_VERSION,
    getSnapshot: getDebugSnapshot,
  };
}
