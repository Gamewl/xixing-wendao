import Phaser from 'phaser';
import {
  patchDebug,
  resetDebugScene,
  type DebugButton,
  type DebugConfirm,
  type DebugOptionState,
  type DebugResult,
} from '../app/debug';
import { runtime } from '../app/runtime';
import type { BattleData, WorldMapData } from '../app/sceneData';
import {
  DIFFICULTY_META,
  DIFFICULTY_ORDER,
  GAME_HEIGHT,
  GAME_WIDTH,
  MAX_SCORE,
  TOTAL_LEVELS,
} from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import {
  applyVictory,
  createInitialSave,
  getBestScore,
  getClearedDifficulties,
  getLitCount,
  gradeAttempt,
  levelFromExp,
  runningScore,
  type SaveData,
} from '../domain/progression';
import { createLedger, applyManualHint, canUseManualHint, tryAutoExclusion, type HintLedger } from '../domain/hintRules';
import { hintCapacityFor, snapshotSkillLevel } from '../domain/skills';
import { characterPortraitUrls, assetLookup, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback } from '../services/assetLoader';
import { groupForNan } from '../domain/codex';
import { getLevelFoe } from '../services/levelCast';
import { buildQuizAttempt, type AttemptQuestion, type QuizAttempt } from '../domain/quiz';
import { TEX } from '../ui/art';
import {
  createButton,
  createScreenFrame,
  createSeal,
  drawCornerBrackets,
  drawDiamond,
  drawDivider,
  drawPanel,
  showToast,
  type ButtonHandle,
} from '../ui/components';
import { addMist, addMotes } from '../ui/fx';
import { spaced, wrapTextByWidth } from '../ui/text';
import { COLORS, CSS, FONTS } from '../ui/theme';

const OPTION_TOP = 494;
const OPTION_WIDTH = 632;
const OPTION_HEIGHT = 96;
const OPTION_GAP = 14;
const CARD = { x: 36, y: 166, width: 648, height: 304 } as const;
const FEEDBACK = { x: 36, y: 940, width: 648, height: 304 } as const;
const MODAL_PANEL = { x: 48, y: 142, width: 624, height: 996 } as const;

interface OptionView {
  index: number;
  displayKey: string;
  sourceKey: string;
  text: string;
  isCorrect: boolean;
  container: Phaser.GameObjects.Container;
  bg: Phaser.GameObjects.Graphics;
  badge: Phaser.GameObjects.Graphics;
  letter: Phaser.GameObjects.Text;
  textObj: Phaser.GameObjects.Text;
  mark: Phaser.GameObjects.Text;
  zone: Phaser.GameObjects.Zone;
  centerY: number;
  state: DebugOptionState;
}

interface ConfirmUi {
  root: Phaser.GameObjects.Container;
  continueButton: ButtonHandle;
  leaveButton: ButtonHandle;
}

type ResultRole = 'map' | 'retry';

interface ResultUi {
  root: Phaser.GameObjects.Container;
  primary: ButtonHandle;
  secondary: ButtonHandle;
  primaryRole: ResultRole;
  secondaryRole: ResultRole;
}

interface ResultInfo {
  outcome: 'victory' | 'failure';
  title: string;
  score: number;
  stars: number;
  /** 本局是否首次点亮该难（决定 Toast 是否提示「已解锁下一难」） */
  levelJustLit: boolean;
  /** 结算页底部说明（由 buildResultOverlay 写入，调试快照同步暴露） */
  note?: string;
  expGain: number;
  expBonus: number;
  lingshiGain: number;
  jingwenGain: number;
  shieldedWrongCount: number;
  hintsUsed: number;
  newAchievements: { id: string; name: string; honor: number }[];
  newTitle: string | null;
  finalePending: boolean;
  firstClear: boolean;
  previousLevel: number;
  newLevel: number;
  leveledUp: boolean;
  persistenceWarning: boolean;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function optionCenterY(index: number): number {
  return OPTION_TOP + OPTION_HEIGHT / 2 + index * (OPTION_HEIGHT + OPTION_GAP);
}

/**
 * 答题场景：
 * - 每局 buildQuizAttempt 按难号 + 难度抽 3/5/10 题；同局题目不重复；题序、选项位置均随机，判分依据 isCorrect；
 * - 每关 10 分制：从 10.0 分起，每答错一题按比例扣减；全对 5 星，达 3 星（6.0 分）通关；
 * - 答错不会立即失败，可答完所有题；最终星级不足 3 星才失败；
 * - 达 3 星即时写入 localStorage（首次通关发放灵力、累计 cleared、更新最佳分并解锁下一难），回到舆图点亮节点；
 * - 结算页展示 5 星评价、得分、历史最佳、灵力与答对题数，支持再次挑战或返回地图；失败可重试。
 */
export class BattleScene extends Phaser.Scene {
  private incoming: Partial<BattleData> = {};
  private attempt!: QuizAttempt;
  private questionIndex = 0;
  private correctCount = 0;
  private answers: Array<boolean | null> = [];
  private phase: 'answering' | 'feedback' | 'result' = 'answering';
  private ended = false;
  private selectedDisplayKey: string | null = null;
  private transitioning = false;
  private nextShown = false;

  private optionViews: OptionView[] = [];
  private optionsLayer!: Phaser.GameObjects.Container;
  private hintContainer!: Phaser.GameObjects.Container;
  private feedbackContainer!: Phaser.GameObjects.Container;
  private feedbackIconG!: Phaser.GameObjects.Graphics;
  private feedbackGlyph!: Phaser.GameObjects.Text;
  private feedbackTitle!: Phaser.GameObjects.Text;
  private feedbackAnalysis!: Phaser.GameObjects.Text;
  private nextButton!: ButtonHandle;
  private backButton!: ButtonHandle;
  private scoreHudText!: Phaser.GameObjects.Text;
  private progressG!: Phaser.GameObjects.Graphics;
  private tagG!: Phaser.GameObjects.Graphics;
  private tagText!: Phaser.GameObjects.Text;
  private typeText!: Phaser.GameObjects.Text;
  private countText!: Phaser.GameObjects.Text;
  private stemText!: Phaser.GameObjects.Text;
  private stageTitle!: Phaser.GameObjects.Text;
  private stageSub!: Phaser.GameObjects.Text;

  private resultInfo: ResultInfo | null = null;
  private resultUi: ResultUi | null = null;
  private resultSave: SaveData | null = null;
  private confirmUi: ConfirmUi | null = null;
  private fatal = false;

  // ---- 第二阶段：技能装备快照、提示、护体、自动排除 ----
  private equipSave!: SaveData;
  private equippedSkills: string[] = [];
  private hintLedger!: HintLedger;
  private shieldRemaining = 0;
  private shieldedWrongCount = 0;
  private hintsUsed = 0;
  private bananaLevel = 0;
  private hintButton?: ButtonHandle;
  private shieldText?: Phaser.GameObjects.Text;
  private enemyPortrait?: Phaser.GameObjects.Image;
  private enemyName: string | null = null;
  private enemyNameText?: Phaser.GameObjects.Text;
  private questionExclusions: Array<{ excluded: string[]; auto: string[] }> = [];

  constructor() {
    super('BattleScene');
  }

  init(data: Partial<BattleData>): void {
    this.incoming = data ?? {};
    this.questionIndex = 0;
    this.correctCount = 0;
    this.answers = [];
    this.phase = 'answering';
    this.ended = false;
    this.selectedDisplayKey = null;
    this.transitioning = false;
    this.nextShown = false;
    this.optionViews = [];
    this.resultInfo = null;
    this.resultUi = null;
    this.resultSave = null;
    this.confirmUi = null;
    this.fatal = false;
    this.equippedSkills = [];
    this.shieldRemaining = 0;
    this.shieldedWrongCount = 0;
    this.hintsUsed = 0;
    this.bananaLevel = 0;
    this.hintButton = undefined;
    this.shieldText = undefined;
    this.enemyPortrait = undefined;
    this.enemyName = null;
    this.enemyNameText = undefined;
    this.questionExclusions = [];
  }

  create(): void {
    resetDebugScene('BattleScene', '问心答题');
    this.cameras.main.setBackgroundColor('#06121f');
    this.cameras.main.fadeIn(220, 6, 17, 31);

    const bank = runtime.bank;
    const store = runtime.saveStore;
    const { nan, difficulty } = this.incoming;
    if (
      !bank ||
      !store ||
      typeof nan !== 'number' ||
      nan < 1 ||
      nan > TOTAL_LEVELS ||
      typeof difficulty !== 'string' ||
      !DIFFICULTY_ORDER.includes(difficulty as Difficulty)
    ) {
      this.showFatalError('无法开始本场试炼：关卡或难度数据无效。');
      return;
    }

    try {
      this.attempt = buildQuizAttempt(bank, nan, difficulty as Difficulty);
    } catch (error) {
      this.showFatalError(error instanceof Error ? error.message : String(error));
      return;
    }
    this.answers = new Array<boolean | null>(this.attempt.totalQuestions).fill(null);

    // 开局固定装备快照：答题中不能换技能；重试沿用当前装备，回舆图/修行调整后下一局生效。
    this.equipSave = store.load();
    this.equippedSkills = [...this.equipSave.equippedSkills];
    const guanyinLevel = snapshotSkillLevel(this.equipSave, this.equippedSkills, 'guanyin-hint');
    const hintCapacity = hintCapacityFor(difficulty as Difficulty, this.equipSave.playerLevel, guanyinLevel);
    const fieryLevel = snapshotSkillLevel(this.equipSave, this.equippedSkills, 'fiery-eyes');
    this.bananaLevel = snapshotSkillLevel(this.equipSave, this.equippedSkills, 'banana-fan');
    this.shieldRemaining = snapshotSkillLevel(this.equipSave, this.equippedSkills, 'headband-shield');
    this.hintLedger = createLedger(hintCapacity, fieryLevel);
    this.questionExclusions = new Array<number>(this.attempt.totalQuestions)
      .fill(0)
      .map(() => ({ excluded: [], auto: [] }));

    this.buildBackdrop();
    this.buildHud();
    this.buildQuestionCard();
    this.buildFeedbackPanel();
    this.buildHint();
    void this.loadBattleAssets();

    this.input.keyboard?.on('keydown', this.handleKeyDown, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off('keydown', this.handleKeyDown, this);
      this.game.canvas.style.cursor = 'default';
    });

    this.loadQuestion();
  }

  // -------------------------------------------------------------------------
  // 静态界面
  // -------------------------------------------------------------------------

  private buildBackdrop(): void {
    this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.battleBg);
    addMotes(this, {
      count: 16,
      seed: 808,
      tint: 0xffb86b,
      minY: 180,
      maxY: 1130,
      alpha: 0.3,
    });
    addMist(this, { y: 902, alpha: 0.085, tint: 0xffb68c, drift: 30, duration: 12000 });
    addMist(this, { y: 1040, alpha: 0.07, tint: 0xaecbe0, drift: -24, duration: 14000 });
    createScreenFrame(this, { alpha: 0.32 });
  }

  private buildHud(): void {
    this.backButton = createButton(this, {
      x: 98,
      y: 52,
      width: 112,
      height: 44,
      label: '返回',
      variant: 'ghost',
      fontSize: 21,
      plain: true,
      onClick: () => this.requestBack(),
    });

    this.stageTitle = this.add
      .text(360, 43, `第 ${pad2(this.attempt.nan)} 难 · ${this.attempt.level.name}`, {
        fontFamily: FONTS.title,
        fontSize: '30px',
        fontStyle: 'bold',
        color: '#f9ebc8',
      })
      .setOrigin(0.5)
      .setShadow(0, 3, 'rgba(0, 0, 0, 0.62)', 7);

    this.stageSub = this.add
      .text(360, 82, `${this.attempt.difficulty}难度 · ${this.attempt.totalQuestions} 题 · 满分 10 分`, {
        fontFamily: FONTS.body,
        fontSize: '18px',
        color: '#c8d5de',
      })
      .setOrigin(0.5)
      .setAlpha(0.88);

    this.scoreHudText = this.add
      .text(696, 53, `积分 ${MAX_SCORE.toFixed(1)} / ${MAX_SCORE}`, {
        fontFamily: FONTS.body,
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#ffe2a0',
      })
      .setOrigin(1, 0.5);

    this.progressG = this.add.graphics();
  }

  private buildQuestionCard(): void {
    // 卷轴底与装饰
    const g = this.add.graphics();
    drawPanel(g, {
      x: CARD.x,
      y: CARD.y,
      width: CARD.width,
      height: CARD.height,
      fill: COLORS.paperWarm,
      fillAlpha: 1,
      border: 0xc39b56,
      borderAlpha: 0.95,
      borderWidth: 2.2,
      radius: 22,
      shadow: true,
      shadowAlpha: 0.42,
      innerBorder: true,
      innerBorderAlpha: 0.4,
      innerInset: 8,
      corners: false,
    });
    drawCornerBrackets(g, CARD.x + 16, CARD.y + 16, CARD.width - 32, CARD.height - 32, 0x9e2f31, 0.72, 20);
    drawDiamond(g, 360, CARD.y + CARD.height - 20, 4.5, 0xb58a4b, 0.65);
    drawDiamond(g, 340, CARD.y + CARD.height - 20, 2, 0xb58a4b, 0.45);
    drawDiamond(g, 380, CARD.y + CARD.height - 20, 2, 0xb58a4b, 0.45);

    this.tagG = this.add.graphics();
    this.tagText = this.add
      .text(0, 0, '', {
        fontFamily: FONTS.body,
        fontSize: '19px',
        fontStyle: 'bold',
        color: '#fff1d5',
      })
      .setOrigin(0.5);
    this.typeText = this.add
      .text(0, 0, '', {
        fontFamily: FONTS.body,
        fontSize: '19px',
        color: '#7e6d58',
      })
      .setOrigin(0, 0.5);
    this.countText = this.add
      .text(556, 200, '', {
        fontFamily: FONTS.body,
        fontSize: '19px',
        color: '#7e6d58',
      })
      .setOrigin(1, 0.5);
    this.stemText = this.add
      .text(329, 330, '', {
        fontFamily: FONTS.title,
        fontSize: '35px',
        fontStyle: 'bold',
        color: CSS.inkText,
        align: 'center',
        lineSpacing: 12,
      })
      .setOrigin(0.5, 0);

    // 右侧敌方立绘框（本关应劫者：foe 优先，无 foe 取 cast 首位）
    const enemyG = this.add.graphics();
    enemyG.fillStyle(0x0a1c2e, 0.88);
    enemyG.fillRoundedRect(600, 200, 80, 240, 12);
    enemyG.lineStyle(1.6, 0xd4a017, 0.8);
    enemyG.strokeRoundedRect(600, 200, 80, 240, 12);
    enemyG.lineStyle(1, 0xffe6a6, 0.32);
    enemyG.strokeRoundedRect(606, 206, 68, 228, 9);
    drawCornerBrackets(enemyG, 604, 204, 72, 232, 0xffd76b, 0.7, 12);
    this.enemyNameText = this.add
      .text(640, 444, '', {
        fontFamily: FONTS.title,
        fontSize: '17px',
        fontStyle: 'bold',
        color: '#f3d79d',
      })
      .setOrigin(0.5);
    this.add.existing(enemyG);

    this.optionsLayer = this.add.container(0, 0);
  }

  private buildHint(): void {
    this.hintContainer = this.add.container(360, 994);
    const g = this.add.graphics();
    g.lineStyle(1, COLORS.gold, 0.3);
    g.beginPath();
    g.moveTo(-210, -40);
    g.lineTo(-24, -40);
    g.moveTo(24, -40);
    g.lineTo(210, -40);
    g.strokePath();
    drawDiamond(g, 0, -40, 5, COLORS.goldBright, 0.7);
    drawDiamond(g, -214, -40, 2.5, COLORS.gold, 0.5);
    drawDiamond(g, 214, -40, 2.5, COLORS.gold, 0.5);
    this.hintContainer.add(g);
    // 提示按钮：作答前可用；达到两选项下限/无剩余次数时禁用。
    this.hintButton = createButton(this, {
      x: 0,
      y: 2,
      width: 216,
      height: 56,
      label: `提示 ×${this.hintLedger.remaining}`,
      variant: 'gold',
      fontSize: 22,
      plain: true,
      parent: this.hintContainer,
      onClick: () => this.useHint(),
    });
    this.shieldText = this.add
      .text(-278, 2, '', {
        fontFamily: FONTS.body,
        fontSize: '17px',
        fontStyle: 'bold',
        color: '#ffd98a',
      })
      .setOrigin(0, 0.5)
      .setVisible(this.shieldRemaining > 0);
    this.hintContainer.add(this.shieldText);
    this.hintContainer.add(
      this.add
        .text(0, 44, '提示只排除错误项 · 不改变得分 · 达 3 星（6.0 分）即可通关', {
          fontFamily: FONTS.body,
          fontSize: '15px',
          color: '#b9c9d6',
        })
        .setOrigin(0.5)
        .setAlpha(0.8),
    );
    this.refreshHintUi();
  }

  private refreshHintUi(): void {
    if (this.hintButton) {
      this.hintButton.setLabel(`提示 ×${this.hintLedger.remaining}`);
      const usable = this.phase === 'answering' && !this.ended && this.canHintNow();
      this.hintButton.setEnabled(usable);
    }
    if (this.shieldText) {
      const level = this.shieldRemaining;
      this.shieldText
        .setText(level > 0 ? `护体 ×${level}` : '')
        .setVisible(level > 0);
    }
  }

  /** 当前题是否还有可排除空间（依据 isCorrect，至少保留两个选项）。 */
  private canHintNow(): boolean {
    if (this.hintLedger.remaining <= 0) return false;
    const question = this.currentQuestion();
    if (!question) return false;
    const exclusion = this.questionExclusions[this.questionIndex];
    return exclusion ? canUseManualHint(question.options, exclusion.excluded) : false;
  }

  private useHint(): void {
    if (this.phase !== 'answering' || this.ended) return;
    const question = this.currentQuestion();
    const exclusion = this.questionExclusions[this.questionIndex];
    if (!exclusion) return;
    const result = applyManualHint(question.options, exclusion.excluded, this.hintLedger, this.bananaLevel);
    if (!result.applied) {
      showToast(this, result.ledger.remaining <= 0 ? '提示次数已用完' : '无可排除的错误项（至少保留两个选项）', { y: 1128, duration: 1700 });
      return;
    }
    this.hintLedger = result.ledger;
    this.hintsUsed = this.hintLedger.used;
    exclusion.excluded = result.excludedKeys;
    this.paintExclusions(this.questionIndex);
    this.refreshHintUi();
    this.updateDebug();
  }

  /** 火眼金睛：每题首次展示时自动排除一个错误项（二选题跳过并顺延、不消耗次数）。 */
  private applyAutoExclusion(index: number): void {
    const question = this.attempt.questions[index];
    if (!question) return;
    const exclusion = this.questionExclusions[index];
    if (!exclusion) return;
    const result = tryAutoExclusion(question.options, exclusion.excluded, this.hintLedger);
    if (!result.applied) return;
    this.hintLedger = result.ledger;
    exclusion.excluded = result.excludedKeys;
    exclusion.auto.push(...result.autoExcludedKeys);
    this.paintExclusions(index);
  }

  private paintExclusions(index: number): void {
    if (index !== this.questionIndex) return;
    const exclusion = this.questionExclusions[index];
    if (!exclusion) return;
    for (const view of this.optionViews) {
      if (!exclusion.excluded.includes(view.displayKey)) continue;
      view.zone.disableInteractive();
      this.paintOption(view, 'dimmed', false);
      view.mark.setText('已排').setColor('#938673').setFontSize(20);
    }
    this.refreshHintUi();
  }

  /** 战斗区素材：本章背景 + 敌方像素立绘；缺失一律回退程序化水墨（不参与规则）。 */
  private async loadBattleAssets(): Promise<void> {
    const group = groupForNan(this.attempt.nan);
    const groupIndex = Math.ceil(group.from / 10);
    const battlePath = assetLookup.scenePath(`battle:${groupIndex}`);
    const foe = getLevelFoe(this.attempt.nan, this.attempt.level.characters);
    this.enemyName = foe;
    if (this.enemyNameText) this.enemyNameText.setText(foe ?? '');
    const foeUrls = foe ? characterPortraitUrls(foe).slice(0, 1) : [];
    const entries: { key: string; path: string }[] = [];
    if (battlePath) entries.push({ key: `battle-bg-${groupIndex}`, path: resolveAssetUrl(battlePath) });
    if (foeUrls[0]) entries.push({ key: `battle-enemy-${this.attempt.nan}`, path: foeUrls[0] });
    if (entries.length === 0) return;
    const loaded = await loadAssetsWithFallback(this, entries);
    if (!this.sys.isActive()) return;
    if (loaded.has(`battle-bg-${groupIndex}`)) {
      const bg = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, `battle-bg-${groupIndex}`);
      const scale = Math.max(GAME_WIDTH / (bg.width || 1), GAME_HEIGHT / (bg.height || 1));
      bg.setScale(scale).setAlpha(0.5);
      this.children.sendToBack(bg);
    }
    if (loaded.has(`battle-enemy-${this.attempt.nan}`)) {
      this.enemyPortrait = this.add
        .image(640, 312, `battle-enemy-${this.attempt.nan}`)
        .setOrigin(0.5, 0.5)
        .setAlpha(1);
      const scale = Math.min(64 / (this.enemyPortrait.width || 1), 180 / (this.enemyPortrait.height || 1), 1);
      this.enemyPortrait.setScale(scale);
    }
  }

  private buildFeedbackPanel(): void {
    const container = this.add.container(0, 0).setVisible(false);
    this.feedbackContainer = container;

    const g = this.add.graphics();
    drawPanel(g, {
      x: FEEDBACK.x,
      y: FEEDBACK.y,
      width: FEEDBACK.width,
      height: FEEDBACK.height,
      fill: 0x0a1c2e,
      fillAlpha: 0.97,
      border: COLORS.gold,
      borderAlpha: 0.86,
      borderWidth: 2,
      radius: 22,
      shadow: true,
      shadowAlpha: 0.4,
      innerBorder: true,
      innerBorderAlpha: 0.28,
      innerInset: 8,
      corners: true,
      cornerLength: 16,
    });
    // 解析标签前的小金标
    g.fillStyle(0xe9c57d, 0.92);
    g.fillRoundedRect(64, 1041, 4, 24, 2);
    drawDiamond(g, 74, 1053, 3, 0xe9c57d, 0.8);
    // 底部饰线
    g.lineStyle(1, COLORS.gold, 0.18);
    g.beginPath();
    g.moveTo(64, 1226);
    g.lineTo(656, 1226);
    g.strokePath();
    drawDiamond(g, 360, 1226, 3.5, COLORS.gold, 0.42);
    container.add(g);

    this.feedbackIconG = this.add.graphics();
    container.add(this.feedbackIconG);
    this.feedbackGlyph = this.add
      .text(72, 982, '', {
        fontFamily: FONTS.body,
        fontSize: '24px',
        fontStyle: 'bold',
        color: '#fff8e8',
      })
      .setOrigin(0.5);
    container.add(this.feedbackGlyph);
    this.feedbackTitle = this.add
      .text(102, 982, '', {
        fontFamily: FONTS.title,
        fontSize: '28px',
        fontStyle: 'bold',
        color: '#a9ebd0',
      })
      .setOrigin(0, 0.5);
    container.add(this.feedbackTitle);
    container.add(
      this.add
        .text(82, 1053, '原著解析', {
          fontFamily: FONTS.body,
          fontSize: '19px',
          fontStyle: 'bold',
          color: '#eacb89',
        })
        .setOrigin(0, 0.5),
    );
    this.feedbackAnalysis = this.add
      .text(66, 1084, '', {
        fontFamily: FONTS.body,
        fontSize: '24px',
        color: '#f2e8d2',
        lineSpacing: 9,
      })
      .setOrigin(0, 0);
    container.add(this.feedbackAnalysis);

    this.nextButton = createButton(this, {
      x: 584,
      y: 982,
      width: 168,
      height: 56,
      label: '下一题',
      variant: 'gold',
      fontSize: 24,
      plain: true,
      parent: container,
      onClick: () => this.advance(),
    });
    this.nextButton.setVisible(false);
    this.nextButton.setEnabled(false);
  }

  // -------------------------------------------------------------------------
  // 题目渲染
  // -------------------------------------------------------------------------

  private currentQuestion(): AttemptQuestion {
    return this.attempt.questions[this.questionIndex]!;
  }

  private loadQuestion(): void {
    this.phase = 'answering';
    this.ended = false;
    this.selectedDisplayKey = null;
    this.nextShown = false;
    this.hideFeedback();
    this.hintContainer.setVisible(true);
    this.destroyOptions();
    this.renderQuestion(this.currentQuestion());
    this.buildOptions(this.currentQuestion());
    this.applyAutoExclusion(this.questionIndex);
    this.updateHud();
    this.refreshHintUi();
    this.updateDebug();
  }

  private renderQuestion(question: AttemptQuestion): void {
    const tag = question.tag || '问道';
    const tagWidth = Math.max(62, Array.from(tag).length * 19 + 28);
    this.tagG.clear();
    this.tagG.fillStyle(0x9d2433, 1);
    this.tagG.fillRoundedRect(62, 183, tagWidth, 34, 17);
    this.tagG.lineStyle(1, 0xe4bf78, 0.68);
    this.tagG.strokeRoundedRect(62, 183, tagWidth, 34, 17);
    this.tagText.setText(tag).setPosition(62 + tagWidth / 2, 201);
    this.typeText.setText(`· ${question.type}`).setPosition(62 + tagWidth + 14, 201);
    this.countText.setText(`第 ${this.questionIndex + 1} / ${this.attempt.totalQuestions} 题`);

    const stemStyle = {
      fontFamily: FONTS.title,
      fontSize: 35,
      fontStyle: 'bold',
      color: CSS.inkText,
      lineSpacing: 12,
    };
    const lines = wrapTextByWidth(question.stem, 440, stemStyle);
    this.stemText.setText(lines.join('\n'));
    const stemY = Math.max(238, 340 - this.stemText.height / 2);
    this.stemText.setPosition(329, stemY);

    this.stageTitle.setText(`第 ${pad2(this.attempt.nan)} 难 · ${this.attempt.level.name}`);
    this.stageSub.setText(
      `${this.attempt.difficulty}难度 · ${this.attempt.totalQuestions} 题 · 满分 10 分`,
    );

    const bottom =
      OPTION_TOP + question.options.length * OPTION_HEIGHT + (question.options.length - 1) * OPTION_GAP;
    this.hintContainer.setPosition(360, bottom + 78);
  }

  private buildOptions(question: AttemptQuestion): void {
    question.options.forEach((option, index) => {
      const centerY = optionCenterY(index);
      const container = this.add.container(360, centerY);
      const bg = this.add.graphics();
      const badge = this.add.graphics();
      const letter = this.add
        .text(-274, -1, option.displayKey, {
          fontFamily: FONTS.title,
          fontSize: '24px',
          fontStyle: 'bold',
          color: '#fff2d4',
        })
        .setOrigin(0.5);

      let fontSize = 28;
      let lines = wrapTextByWidth(option.text, 482, {
        fontFamily: FONTS.title,
        fontSize,
        fontStyle: 'bold',
      });
      if (lines.length > 1) {
        fontSize = 24;
        lines = wrapTextByWidth(option.text, 482, {
          fontFamily: FONTS.title,
          fontSize,
          fontStyle: 'bold',
        });
      }
      const textObj = this.add
        .text(-232, 0, lines.join('\n'), {
          fontFamily: FONTS.title,
          fontSize: `${fontSize}px`,
          fontStyle: 'bold',
          color: CSS.inkText,
          lineSpacing: 4,
        })
        .setOrigin(0, 0.5);
      const mark = this.add
        .text(286, 0, '', {
          fontFamily: FONTS.body,
          fontSize: '28px',
          fontStyle: 'bold',
          color: CSS.inkText,
        })
        .setOrigin(0.5);

      container.add([bg, badge, letter, textObj, mark]);
      const zone = this.add
        .zone(0, 0, OPTION_WIDTH, OPTION_HEIGHT)
        .setOrigin(0.5)
        .setInteractive({ useHandCursor: true });
      container.add(zone);
      this.optionsLayer.add(container);

      const view: OptionView = {
        index,
        displayKey: option.displayKey,
        sourceKey: option.sourceKey,
        text: option.text,
        isCorrect: option.isCorrect,
        container,
        bg,
        badge,
        letter,
        textObj,
        mark,
        zone,
        centerY,
        state: 'idle',
      };
      this.optionViews.push(view);
      this.paintOption(view, 'idle', false);

      zone.on('pointerover', () => {
        if (this.phase !== 'answering' || view.state !== 'idle') return;
        this.paintOption(view, 'idle', true);
        container.setScale(1.012);
      });
      zone.on('pointerout', () => {
        if (this.phase !== 'answering' || view.state !== 'idle') return;
        this.paintOption(view, 'idle', false);
        container.setScale(1);
      });
      zone.on('pointerdown', () => {
        if (this.phase !== 'answering' || view.state !== 'idle') return;
        container.setScale(0.992);
      });
      zone.on('pointerup', () => {
        if (this.phase !== 'answering' || view.state !== 'idle') return;
        container.setScale(1);
        this.chooseOption(view.index);
      });
    });
  }

  private paintOption(view: OptionView, state: DebugOptionState, hovered: boolean): void {
    const g = view.bg;
    g.clear();
    const x = -OPTION_WIDTH / 2;
    const y = -OPTION_HEIGHT / 2;
    const w = OPTION_WIDTH;
    const h = OPTION_HEIGHT;
    let fill = 0xfbf3e1;
    let border = 0xcaa86c;
    let borderWidth = 1.6;
    let textColor: string = CSS.inkText;
    let badgeFill = 0xa52432;
    let badgeStroke = 0xe4bf78;
    let badgeText = '#fff2d4';
    let containerAlpha = 1;

    if (state === 'idle') {
      fill = hovered ? 0xfffdf6 : 0xfbf3e1;
      border = hovered ? 0xd9a93f : 0xcaa86c;
      borderWidth = hovered ? 2.4 : 1.6;
      badgeFill = hovered ? 0xbd2a3b : 0xa52432;
    } else if (state === 'correct') {
      fill = 0xe6f2e4;
      border = 0x3b8a6b;
      borderWidth = 2.4;
      textColor = '#203b2f';
      badgeFill = 0x2f8a68;
      badgeStroke = 0x9bd6b7;
    } else if (state === 'wrong') {
      fill = 0xfaebe5;
      border = 0xc84b3f;
      borderWidth = 2.4;
      textColor = '#5a2a24';
      badgeFill = 0xc4473b;
      badgeStroke = 0xffc2b7;
    } else {
      fill = 0xf1e9d8;
      border = 0xd2c3a8;
      borderWidth = 1.4;
      textColor = '#938673';
      badgeFill = 0xb5aa96;
      badgeStroke = 0xd9cfbd;
      badgeText = '#f6efe0';
      containerAlpha = 0.58;
    }

    g.fillStyle(0x000000, state === 'dimmed' ? 0.15 : 0.3);
    g.fillRoundedRect(x, y + 5, w, h, 16);
    g.fillStyle(fill, 1);
    g.fillRoundedRect(x, y, w, h, 16);
    g.lineStyle(borderWidth, border, 1);
    g.strokeRoundedRect(x, y, w, h, 16);
    if (state === 'idle') {
      g.lineStyle(1, 0xffffff, hovered ? 0.45 : 0.22);
      g.strokeRoundedRect(x + 4, y + 4, w - 8, h - 8, 12);
    }

    view.badge.clear();
    view.badge.fillStyle(0x000000, 0.22);
    view.badge.fillCircle(-274, 2, 23);
    view.badge.fillStyle(badgeFill, 1);
    view.badge.fillCircle(-274, 0, 22);
    view.badge.lineStyle(1.6, badgeStroke, state === 'dimmed' ? 0.5 : 0.95);
    view.badge.strokeCircle(-274, 0, 22);
    view.letter.setColor(badgeText).setAlpha(state === 'dimmed' ? 0.7 : 1);
    view.textObj.setColor(textColor);

    const markText = state === 'correct' ? '✓' : state === 'wrong' ? '✕' : '';
    view.mark.setText(markText).setColor(
      state === 'correct' ? CSS.success : state === 'wrong' ? '#c4473b' : CSS.inkText,
    );
    if (state === 'idle') {
      if (hovered) drawDiamond(g, 286, 0, 6, 0xd4a017, 0.9);
      else drawDiamond(g, 286, 0, 5, 0xb89a65, 0.5);
    }
    view.container.setAlpha(containerAlpha);
    view.state = state;
  }

  private destroyOptions(): void {
    for (const view of this.optionViews) {
      view.container.destroy(true);
    }
    this.optionViews = [];
  }

  private hideFeedback(): void {
    this.feedbackContainer.setVisible(false);
    this.nextShown = false;
    this.nextButton.setVisible(false);
    this.nextButton.setEnabled(false);
  }

  // -------------------------------------------------------------------------
  // 答题与结算
  // -------------------------------------------------------------------------

  private chooseOption(index: number): void {
    if (this.phase !== 'answering') return;
    const view = this.optionViews[index];
    if (!view) return;
    // 提示/火眼已排除的选项不可选（鼠标已禁交互，键盘路径必须同样拦截）。
    const exclusion = this.questionExclusions[this.questionIndex];
    if (exclusion && exclusion.excluded.includes(view.displayKey)) return;
    const question = this.currentQuestion();
    const correct = view.isCorrect;
    let shielded = false;
    if (!correct && this.shieldRemaining > 0) {
      this.shieldRemaining -= 1;
      this.shieldedWrongCount += 1;
      shielded = true;
    }
    this.phase = 'feedback';
    this.selectedDisplayKey = view.displayKey;
    if (correct) {
      this.correctCount += 1;
    }
    this.answers[this.questionIndex] = correct;

    for (const optionView of this.optionViews) {
      optionView.zone.disableInteractive();
      optionView.container.setScale(1);
      let state: DebugOptionState;
      if (optionView.isCorrect) state = 'correct';
      else if (optionView.displayKey === this.selectedDisplayKey) state = 'wrong';
      else state = 'dimmed';
      this.paintOption(optionView, state, false);
    }

    this.updateHud();

    const isLast = this.questionIndex >= this.attempt.totalQuestions - 1;
    if (isLast) {
      this.finalizeOutcome();
      this.ended = true;
    }

    this.showFeedback(question, correct, shielded);
    if (this.enemyPortrait) this.playAnswerTween(correct, shielded);
    this.updateDebug();
  }

  private finalizeOutcome(): void {
    const store = runtime.saveStore;
    const grade = gradeAttempt(this.correctCount, this.attempt.totalQuestions, this.shieldedWrongCount);
    if (grade.passed && store) {
      const before = store.load();
      const wasLit = getClearedDifficulties(before, this.attempt.nan).length > 0;
      const { save, reward } = applyVictory(before, {
        nan: this.attempt.nan,
        difficulty: this.attempt.difficulty,
        correctCount: this.correctCount,
        totalQuestions: this.attempt.totalQuestions,
        shieldedWrongCount: this.shieldedWrongCount,
        hintsUsed: this.hintsUsed,
        equippedSkills: this.equippedSkills,
      });
      const persisted = store.save(save);
      this.resultSave = save;
      this.resultInfo = {
        outcome: 'victory',
        title: '此难已渡',
        score: grade.score,
        stars: grade.stars,
        levelJustLit: !wasLit,
        expGain: reward.expGain,
        expBonus: reward.expBonus,
        lingshiGain: reward.lingshiGain,
        jingwenGain: reward.jingwenGain,
        shieldedWrongCount: reward.shieldedWrongCount,
        hintsUsed: reward.hintsUsed,
        newAchievements: reward.newAchievements,
        newTitle: reward.newTitle,
        finalePending: reward.finalePending,
        firstClear: reward.firstClear,
        previousLevel: reward.previousLevel,
        newLevel: reward.newLevel,
        leveledUp: reward.leveledUp,
        persistenceWarning: !persisted,
      };
    } else {
      const current = store ? store.load() : createInitialSave();
      const level = levelFromExp(current.exp);
      this.resultSave = current;
      this.resultInfo = {
        outcome: 'failure',
        title: '星数未满',
        score: grade.score,
        stars: grade.stars,
        levelJustLit: false,
        expGain: 0,
        expBonus: 0,
        lingshiGain: 0,
        jingwenGain: 0,
        shieldedWrongCount: this.shieldedWrongCount,
        hintsUsed: this.hintsUsed,
        newAchievements: [],
        newTitle: null,
        finalePending: false,
        firstClear: false,
        previousLevel: level,
        newLevel: level,
        leveledUp: false,
        persistenceWarning: false,
      };
    }
  }

  private showFeedback(question: AttemptQuestion, correct: boolean, shielded: boolean): void {
    this.hintContainer.setVisible(false);
    const score = this.currentScore();
    const statusTitle = correct
      ? `答对了 · 当前 ${score.toFixed(1)} 分`
      : shielded
        ? `答错了 · 紧箍护体抵消本次扣分 · 当前 ${score.toFixed(1)} 分`
        : `答错了 · 当前 ${score.toFixed(1)} 分`;
    this.feedbackIconG.clear();
    this.feedbackIconG.fillStyle(correct ? 0x2f8a68 : shielded ? 0xc98a2a : 0xc4473b, 1);
    this.feedbackIconG.fillCircle(72, 982, 17);
    this.feedbackIconG.lineStyle(1.5, correct ? 0xb7ecd4 : shielded ? 0xf2d49a : 0xffc3b8, 0.85);
    this.feedbackIconG.strokeCircle(72, 982, 17);
    this.feedbackGlyph.setText(correct ? '✓' : shielded ? '护' : '✕');
    this.feedbackTitle
      .setText(statusTitle)
      .setColor(correct ? '#a9ebd0' : shielded ? '#f2d49a' : '#ffb4a8');
    if (shielded) this.feedbackTitle.setFontSize(24);
    else this.feedbackTitle.setFontSize(28);

    let fontSize = 24;
    let style = {
      fontFamily: FONTS.body,
      fontSize,
      color: '#f2e8d2',
      lineSpacing: 9,
    };
    let lines = wrapTextByWidth(question.analysis, 584, style);
    if (lines.length > 3) {
      fontSize = 21;
      style = { ...style, fontSize };
      lines = wrapTextByWidth(question.analysis, 584, style);
    }
    this.feedbackAnalysis
      .setFontSize(fontSize)
      .setText(lines.join('\n'))
      .setPosition(66, 1084);

    this.feedbackContainer.setVisible(true);
    this.nextShown = true;
    this.nextButton.setLabel(this.ended ? '查看结算' : '下一题');
    this.nextButton.setVisible(true);
    this.nextButton.setEnabled(true);
    this.setCursor('default');
  }

  private advance(): void {
    if (this.phase !== 'feedback' || this.transitioning) return;
    if (this.ended) {
      this.showResult();
      return;
    }
    this.questionIndex += 1;
    this.loadQuestion();
  }

  private updateHud(): void {
    this.scoreHudText.setText(`积分 ${this.currentScore().toFixed(1)} / ${MAX_SCORE}`);
    this.updateProgress();
    this.refreshHintUi();
  }

  private answeredCount(): number {
    return this.answers.reduce<number>((count, answer) => count + (answer === null ? 0 : 1), 0);
  }

  private currentScore(): number {
    return runningScore(this.correctCount, this.answeredCount(), this.attempt.totalQuestions, this.shieldedWrongCount);
  }

  /** tween 级对错反馈：答对=敌方闪白受击抖动；答错=我方受击红光、敌方得意前压；护体=金光一振；收尾=敌方消散。 */
  private playAnswerTween(correct: boolean, shielded: boolean): void {
    const portrait = this.enemyPortrait;
    if (correct) {
      if (portrait) {
        this.tweens.add({
          targets: portrait,
          x: portrait.x + 12,
          duration: 55,
          yoyo: true,
          repeat: 4,
          ease: 'Quad.easeIn',
        });
        portrait.setTint(0xffffff);
        this.tweens.add({
          targets: portrait,
          alpha: 0.9,
          duration: 90,
          yoyo: true,
          onComplete: () => portrait.clearTint(),
        });
      }
      this.flashScreen(0x8ff2c8, 0.12);
    } else if (shielded) {
      if (portrait) {
        portrait.setTint(0xffd76b);
        this.tweens.add({
          targets: portrait,
          alpha: 0.9,
          duration: 110,
          yoyo: true,
          repeat: 1,
          onComplete: () => portrait.clearTint(),
        });
      }
      this.flashScreen(0xffd76b, 0.14);
    } else {
      this.flashScreen(0xff6a5e, 0.18);
      if (portrait) {
        this.tweens.add({
          targets: portrait,
          x: portrait.x - 10,
          scaleX: portrait.scaleX * 1.08,
          scaleY: portrait.scaleY * 1.08,
          duration: 130,
          yoyo: true,
        });
      }
    }
    // 最后一题收尾：通关时敌方消散淡出。
    if (this.ended && correct && portrait) {
      this.tweens.add({
        targets: portrait,
        alpha: 0,
        scaleX: portrait.scaleX * 0.6,
        scaleY: portrait.scaleY * 0.6,
        duration: 620,
        ease: 'Cubic.easeIn',
      });
    }
  }

  /** 全屏轻闪（答对青绿 / 答错绯红 / 护体金光），100–200ms 级反馈。 */
  private flashScreen(color: number, alpha: number): void {
    const flash = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, color, alpha)
      .setDepth(350);
    this.tweens.add({
      targets: flash,
      alpha: 0,
      duration: 320,
      ease: 'Sine.easeOut',
      onComplete: () => flash.destroy(),
    });
  }

  private updateProgress(): void {
    const g = this.progressG;
    if (!g) return;
    g.clear();
    const total = this.attempt.totalQuestions;
    const startX = 44;
    const fullWidth = 632;
    const gap = 8;
    const width = (fullWidth - gap * (total - 1)) / total;
    for (let index = 0; index < total; index += 1) {
      const x = startX + index * (width + gap);
      const answer = this.answers[index];
      let color = 0x2a4358;
      let alpha = 0.92;
      if (answer === true) {
        color = 0xf0c65a;
        alpha = 1;
      } else if (answer === false) {
        color = 0xd9483f;
        alpha = 1;
      } else if (index === this.questionIndex && this.phase === 'answering') {
        color = 0xf0c65a;
        alpha = 0.62;
      }
      g.fillStyle(color, alpha);
      g.fillRoundedRect(x, 123, width, 6, 3);
      if (index === this.questionIndex && this.phase === 'answering') {
        g.fillStyle(0xffe4a3, 0.55);
        g.fillCircle(x + width / 2, 126, 4.5);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 结算页
  // -------------------------------------------------------------------------

  private showResult(): void {
    if (this.phase === 'result' || !this.resultInfo || !this.resultSave) return;
    this.phase = 'result';
    this.hideFeedback();
    this.hintContainer.setVisible(false);
    for (const view of this.optionViews) view.zone.disableInteractive();
    this.setCursor('default');
    this.buildResultOverlay(this.resultInfo);
    this.updateDebug();
  }

  private buildResultOverlay(info: ResultInfo): void {
    const victory = info.outcome === 'victory';
    const root = this.add.container(0, 0).setDepth(400).setAlpha(0);
    const scrim = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x030b13, 0.86)
      .setInteractive();
    root.add(scrim);

    const rays = this.add
      .image(360, 520, TEX.rays)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setAlpha(victory ? 0.62 : 0.14)
      .setScale(1.25);
    root.add(rays);
    if (victory) {
      this.tweens.add({ targets: rays, angle: 360, duration: 72000, repeat: -1, ease: 'Linear' });
    }

    const p = MODAL_PANEL;
    const g = this.add.graphics();
    drawPanel(g, {
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      fill: COLORS.paperWarm,
      fillAlpha: 1,
      border: 0xc39b56,
      borderAlpha: 0.95,
      borderWidth: 2.4,
      radius: 26,
      shadow: true,
      shadowAlpha: 0.58,
      innerBorder: true,
      innerBorderAlpha: 0.42,
      innerInset: 10,
      corners: false,
    });
    drawCornerBrackets(g, p.x + 18, p.y + 18, p.width - 36, p.height - 36, 0x9e2f31, 0.72, 24);
    root.add(g);

    // 顶部题签
    const eyebrowG = this.add.graphics();
    eyebrowG.lineStyle(1, 0x9e6c2f, 0.5);
    eyebrowG.beginPath();
    eyebrowG.moveTo(114, 190);
    eyebrowG.lineTo(252, 190);
    eyebrowG.moveTo(468, 190);
    eyebrowG.lineTo(606, 190);
    eyebrowG.strokePath();
    drawDiamond(eyebrowG, 106, 190, 4, 0xa97833, 0.8);
    drawDiamond(eyebrowG, 614, 190, 4, 0xa97833, 0.8);
    root.add(eyebrowG);
    root.add(
      this.add
        .text(360, 190, spaced('西行试炼录'), {
          fontFamily: FONTS.body,
          fontSize: '20px',
          fontStyle: 'bold',
          color: '#8e6128',
        })
        .setOrigin(0.5),
    );

    root.add(
      this.add
        .text(360, 262, info.title, {
          fontFamily: FONTS.title,
          fontSize: '62px',
          fontStyle: 'bold',
          color: victory ? '#8c1f2c' : '#4c4133',
        })
        .setOrigin(0.5)
        .setShadow(0, 3, 'rgba(90, 60, 20, 0.18)', 4),
    );
    createSeal(this, 600, 236, victory ? '通关' : '未满', {
      size: 60,
      fontSize: 22,
      rotate: victory ? 6 : -5,
      fill: victory ? 0xb32337 : 0x736a5b,
      color: victory ? '#ffe8b2' : '#f1eadb',
      parent: root,
    });
    // 本关人物立绘（应劫者）：缺失回退命名剪影。
    void this.loadResultPortrait(root, victory);

    root.add(
      this.add
        .text(360, 330, `第 ${pad2(this.attempt.nan)} 难 · ${this.attempt.level.name}`, {
          fontFamily: FONTS.title,
          fontSize: '26px',
          fontStyle: 'bold',
          color: '#35291c',
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(
          360,
          366,
          `${this.attempt.difficulty}难度 · ${this.attempt.totalQuestions} 题 · 行者 Lv.${info.newLevel}`,
          {
            fontFamily: FONTS.body,
            fontSize: '19px',
            color: '#846f50',
          },
        )
        .setOrigin(0.5),
    );

    const divG = this.add.graphics();
    drawDivider(divG, 160, 560, 394, 0xa97935, 0.48);
    root.add(divG);

    // 五星评价：按 0.5 星显示整星 / 半星 / 空星（向下取整到半星，不虚高）。
    for (let index = 0; index < 5; index += 1) {
      const texture =
        info.stars >= index + 1
          ? TEX.starFull
          : info.stars >= index + 0.5
            ? TEX.starHalf
            : TEX.starEmpty;
      const star = this.add.image(252 + index * 54, 438, texture).setDisplaySize(44, 44);
      root.add(star);
      const baseScale = star.scaleX;
      star.setAlpha(0).setScale(baseScale * 0.72);
      this.tweens.add({
        targets: star,
        alpha: 1,
        scaleX: baseScale,
        scaleY: baseScale,
        duration: 260,
        delay: 120 + index * 70,
        ease: 'Back.easeOut',
      });
    }
    root.add(
      this.add
        .text(
          360,
          480,
          `${info.score.toFixed(1)} / 10 分 · ${info.stars.toFixed(1)} 星`,
          {
            fontFamily: FONTS.title,
            fontSize: '22px',
            fontStyle: 'bold',
            color: victory ? '#8c1f2c' : '#5d4d3a',
          },
        )
        .setOrigin(0.5),
    );

    const flavor = victory
      ? this.correctCount === this.attempt.totalQuestions && this.shieldedWrongCount === 0
        ? '诸问皆中，星辉圆满，灵山又近一步。'
        : '已达三星通关线，再战可刷新更高星评。'
      : '未达三星，且整行囊，再续西行。';
    root.add(
      this.add
        .text(360, 514, flavor, {
          fontFamily: FONTS.body,
          fontSize: '22px',
          color: '#6b5a43',
        })
        .setOrigin(0.5),
    );

    // 数据卡片（2 列 × 3 行：原始答对/得分、护体/灵力、灵石/经文）
    const statsTop = 540;
    const statsHeight = 252;
    const statsG = this.add.graphics();
    statsG.fillStyle(0xf0e5cd, 0.86);
    statsG.fillRoundedRect(92, statsTop, 536, statsHeight, 18);
    statsG.lineStyle(1, 0xcdb384, 0.72);
    statsG.strokeRoundedRect(92, statsTop, 536, statsHeight, 18);
    statsG.lineStyle(1, 0xcdb384, 0.42);
    statsG.beginPath();
    statsG.moveTo(360, statsTop + 18);
    statsG.lineTo(360, statsTop + statsHeight - 18);
    statsG.moveTo(114, statsTop + statsHeight / 2);
    statsG.lineTo(606, statsTop + statsHeight / 2);
    statsG.moveTo(114, statsTop + statsHeight * 0.24);
    statsG.lineTo(606, statsTop + statsHeight * 0.24);
    statsG.moveTo(114, statsTop + statsHeight * 0.76);
    statsG.lineTo(606, statsTop + statsHeight * 0.76);
    statsG.strokePath();
    root.add(statsG);

    const bestScore = getBestScore(
      this.resultSave ?? createInitialSave(),
      this.attempt.nan,
      this.attempt.difficulty,
    );
    const stats: Array<{ cx: number; cy: number; label: string; value: string; color: string }> = [
      {
        cx: 226,
        cy: statsTop + 44,
        label: '原始答对',
        value: `${this.correctCount} / ${this.attempt.totalQuestions}`,
        color: '#2f261a',
      },
      {
        cx: 494,
        cy: statsTop + 44,
        label: '本关得分',
        value: `${info.score.toFixed(1)} / 10`,
        color: '#8c1f2c',
      },
      {
        cx: 226,
        cy: statsTop + 128,
        label: '护体抵消',
        value: `${info.shieldedWrongCount} 次`,
        color: info.shieldedWrongCount > 0 ? '#96601c' : '#8f8170',
      },
      {
        cx: 494,
        cy: statsTop + 128,
        label: '获得灵力',
        value: info.expBonus > 0 ? `+${info.expGain}（技能+${info.expBonus}）` : `+${info.expGain}`,
        color: info.expGain > 0 ? '#8d611f' : '#8f8170',
      },
      {
        cx: 226,
        cy: statsTop + 212,
        label: '灵石',
        value: `+${info.lingshiGain}`,
        color: info.lingshiGain > 0 ? '#2f6e52' : '#8f8170',
      },
      {
        cx: 494,
        cy: statsTop + 212,
        label: '经文碎片',
        value: `+${info.jingwenGain}`,
        color: info.jingwenGain > 0 ? '#2f6e52' : '#8f8170',
      },
    ];
    for (const stat of stats) {
      root.add(
        this.add
          .text(stat.cx, stat.cy - 18, stat.label, {
            fontFamily: FONTS.body,
            fontSize: '16px',
            color: '#847155',
          })
          .setOrigin(0.5),
      );
      root.add(
        this.add
          .text(stat.cx, stat.cy + 14, stat.value, {
            fontFamily: FONTS.title,
            fontSize: stat.value.length > 12 ? '24px' : '32px',
            fontStyle: 'bold',
            color: stat.color,
          })
          .setOrigin(0.5),
      );
    }
    if (bestScore !== null) {
      root.add(
        this.add
          .text(360, statsTop + statsHeight - 16, `历史最佳 ${bestScore.toFixed(1)} 分`, {
            fontFamily: FONTS.body,
            fontSize: '16px',
            color: '#8d611f',
          })
          .setOrigin(0.5),
      );
    }
    if (info.hintsUsed > 0) {
      root.add(
        this.add
          .text(360, 812, `本局使用手动提示 ${info.hintsUsed} 次（自动排除不计入）`, {
            fontFamily: FONTS.body,
            fontSize: '16px',
            color: '#8a775c',
          })
          .setOrigin(0.5),
      );
    }
    if (victory && info.newAchievements.length > 0) {
      const names = info.newAchievements
        .map((achievement) => `${achievement.name} +${achievement.honor}`)
        .join(' · ');
      root.add(
        this.add
          .text(360, 838, `新成就 · ${names}`, {
            fontFamily: FONTS.body,
            fontSize: '17px',
            fontStyle: 'bold',
            color: '#96601c',
            align: 'center',
            wordWrap: { width: 540 },
          })
          .setOrigin(0.5),
      );
    }
    if (victory && info.newTitle) {
      root.add(
        this.add
          .text(360, 862, `新称号「${info.newTitle}」`, {
            fontFamily: FONTS.body,
            fontSize: '17px',
            fontStyle: 'bold',
            color: '#8a5a1c',
          })
          .setOrigin(0.5),
      );
    }
    if (victory && info.finalePending) {
      root.add(
        this.add
          .text(360, 886, '八十一难圆满 · 返回舆图见终章', {
            fontFamily: FONTS.body,
            fontSize: '17px',
            fontStyle: 'bold',
            color: '#8a5a1c',
          })
          .setOrigin(0.5),
      );
    }

    // 状态说明
    const savedAfter = this.resultSave ?? createInitialSave();
    const cleared = getClearedDifficulties(savedAfter, this.attempt.nan);
    const litCount = getLitCount(savedAfter);
    let note: string;
    let noteColor = '#7d6b53';
    if (info.leveledUp) {
      note = `行者境界提升 · Lv.${info.previousLevel} → Lv.${info.newLevel}`;
      noteColor = '#96601c';
    } else if (!victory) {
      note = '达到 3 星（6.0 分）即可通关并解锁下一难';
    } else if (info.levelJustLit && litCount >= TOTAL_LEVELS) {
      note = '八十一难圆满 · 灵山在望';
      noteColor = '#8a5a1c';
    } else if (cleared.length >= DIFFICULTY_ORDER.length) {
      note = '三难皆明 · 此难圆满';
      noteColor = '#8a5a1c';
    } else if (info.levelJustLit && this.attempt.nan < TOTAL_LEVELS) {
      note = `首次点亮此难 · 已解锁第 ${pad2(this.attempt.nan + 1)} 难`;
      noteColor = '#36775f';
    } else if (info.levelJustLit) {
      note = '首次点亮此难 · 第 81 难已点亮';
      noteColor = '#36775f';
    } else if (info.firstClear) {
      note = '该难度首次通关 · 本关已点亮';
    } else {
      note = '此难已点亮 · 重复通关不再发放灵力';
    }
    info.note = note;
    root.add(
      this.add
        .text(360, 914, note, {
          fontFamily: FONTS.body,
          fontSize: '21px',
          fontStyle: 'bold',
          color: noteColor,
        })
        .setOrigin(0.5),
    );
    if (info.persistenceWarning) {
      root.add(
        this.add
          .text(360, 940, '本地存储不可用，刷新后进度可能无法保留。', {
            fontFamily: FONTS.body,
            fontSize: '18px',
            color: '#b23a30',
          })
          .setOrigin(0.5),
      );
    }

    // 此难三档点亮标记
    root.add(
      this.add
        .text(360, 966, spaced('点亮难度'), {
          fontFamily: FONTS.body,
          fontSize: '18px',
          fontStyle: 'bold',
          color: '#8b7657',
        })
        .setOrigin(0.5),
    );
    const pillsG = this.add.graphics();
    DIFFICULTY_ORDER.forEach((difficulty, index) => {
      const cx = 256 + index * 104;
      const cy = 1000;
      const isCleared = cleared.includes(difficulty);
      const meta = DIFFICULTY_META[difficulty];
      if (isCleared) {
        pillsG.fillStyle(meta.accent, 1);
        pillsG.fillRoundedRect(cx - 46, cy - 19, 92, 38, 19);
        pillsG.lineStyle(1.6, 0xfff0c9, 0.72);
        pillsG.strokeRoundedRect(cx - 46, cy - 19, 92, 38, 19);
      } else {
        pillsG.fillStyle(0xe9dcc2, 0.7);
        pillsG.fillRoundedRect(cx - 46, cy - 19, 92, 38, 19);
        pillsG.lineStyle(1.2, 0xbca77f, 0.75);
        pillsG.strokeRoundedRect(cx - 46, cy - 19, 92, 38, 19);
      }
    });
    root.add(pillsG);
    DIFFICULTY_ORDER.forEach((difficulty, index) => {
      const cx = 256 + index * 104;
      const cy = 1000;
      const isCleared = cleared.includes(difficulty);
      root.add(
        this.add
          .text(cx, cy - 1, difficulty, {
            fontFamily: FONTS.title,
            fontSize: '21px',
            fontStyle: 'bold',
            color: isCleared ? (difficulty === '困难' ? '#2a1b08' : '#fff7e4') : '#85745d',
          })
          .setOrigin(0.5),
      );
    });

    // 按钮
    const primaryRole: ResultRole = victory ? 'map' : 'retry';
    const secondaryRole: ResultRole = victory ? 'retry' : 'map';
    const primary = createButton(this, {
      x: 360,
      y: 1052,
      width: 448,
      height: 80,
      label: victory ? '返回世界地图' : '重新挑战',
      variant: 'primary',
      fontSize: 31,
      parent: root,
      onClick: () => this.activateResultRole(primaryRole),
    });
    const secondary = createButton(this, {
      x: 360,
      y: 1116,
      width: 288,
      height: 44,
      label: victory ? '再战一次' : '返回世界地图',
      variant: 'paperOutline',
      fontSize: 23,
      plain: true,
      parent: root,
      onClick: () => this.activateResultRole(secondaryRole),
    });
    this.resultUi = { root, primary, secondary, primaryRole, secondaryRole };

    this.tweens.add({ targets: root, alpha: 1, duration: 240, ease: 'Sine.easeOut' });
  }

  /** 结算页本关人物立绘（左上方小框 + 名牌）。 */
  private async loadResultPortrait(root: Phaser.GameObjects.Container, victory: boolean): Promise<void> {
    const name = this.enemyName;
    if (!name) return;
    const url = characterPortraitUrls(name).slice(0, 1)[0] ?? null;
    const g = this.add.graphics();
    g.fillStyle(victory ? 0x0d2235 : 0x151a1c, 0.92);
    g.fillRoundedRect(58, 226, 104, 148, 12);
    g.lineStyle(1.8, victory ? 0xf3cb76 : 0x8a857a, 0.9);
    g.strokeRoundedRect(58, 226, 104, 148, 12);
    g.lineStyle(1, victory ? 0xffe6a6 : 0x9d968a, 0.35);
    g.strokeRoundedRect(64, 232, 92, 136, 9);
    root.add(g);
    const key = `result-foe-${this.attempt.nan}`;
    const loaded = url ? await loadAssetsWithFallback(this, [{ key, path: url }]) : new Set<string>();
    if (!this.sys.isActive() || this.phase !== 'result') return;
    if (loaded.has(key)) {
      const img = this.add.image(110, 300, key).setOrigin(0.5);
      const scale = Math.min(92 / (img.width || 1), 130 / (img.height || 1), 1);
      img.setScale(scale).setAlpha(victory ? 1 : 0.75);
      root.add(img);
    } else {
      const sil = this.add.graphics();
      sil.fillStyle(victory ? 0x1d3a55 : 0x2a2d30, 1);
      sil.fillCircle(110, 268, 22);
      sil.fillRoundedRect(88, 292, 44, 52, 12);
      root.add(sil);
    }
    root.add(
      this.add
        .text(110, 382, name, {
          fontFamily: FONTS.title,
          fontSize: '17px',
          fontStyle: 'bold',
          color: victory ? '#f3d79d' : '#a9a397',
        })
        .setOrigin(0.5),
    );
  }

  private activateResultRole(role: ResultRole): void {
    if (!this.resultInfo || this.transitioning) return;
    if (role === 'retry') {
      this.retryBattle();
    } else {
      this.returnToMap(this.resultInfo.outcome === 'victory');
    }
  }

  private retryBattle(): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.restart({ nan: this.attempt.nan, difficulty: this.attempt.difficulty } satisfies BattleData);
  }

  private returnToMap(justCleared: boolean): void {
    if (this.transitioning) return;
    this.transitioning = true;
    const info = this.resultInfo;
    const data: WorldMapData = justCleared && info
      ? {
          justCleared: {
            nan: this.attempt.nan,
            difficulty: this.attempt.difficulty,
            score: info.score,
            stars: info.stars,
            levelJustLit: info.levelJustLit,
            finalePending: info.finalePending,
          },
        }
      : {};
    this.scene.start('WorldMapScene', data);
  }

  // -------------------------------------------------------------------------
  // 返回确认弹层
  // -------------------------------------------------------------------------

  private requestBack(): void {
    if (this.transitioning || this.phase === 'result') return;
    if (this.ended) {
      this.showResult();
      return;
    }
    if (this.confirmUi) return;
    this.openConfirm();
  }

  private openConfirm(): void {
    if (this.confirmUi || this.phase === 'result') return;
    const root = this.add.container(0, 0).setDepth(500).setAlpha(0);
    const scrim = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x030b13, 0.7)
      .setInteractive();
    root.add(scrim);
    scrim.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (this.confirmUi && (pointer.x < 92 || pointer.x > 628 || pointer.y < 386 || pointer.y > 790)) {
        this.closeConfirm();
      }
    });

    const g = this.add.graphics();
    drawPanel(g, {
      x: 92,
      y: 386,
      width: 536,
      height: 404,
      fill: 0x0b1d30,
      fillAlpha: 0.985,
      border: COLORS.gold,
      borderAlpha: 0.9,
      borderWidth: 2.2,
      radius: 24,
      shadow: true,
      shadowAlpha: 0.55,
      innerBorder: true,
      innerBorderAlpha: 0.34,
      innerInset: 10,
      corners: true,
      cornerLength: 20,
    });
    drawDiamond(g, 360, 386, 7, 0x0b1d30, 1);
    drawDiamond(g, 360, 386, 5, COLORS.goldBright, 0.95);
    root.add(g);

    root.add(
      this.add
        .text(360, 448, spaced('暂别此劫'), {
          fontFamily: FONTS.title,
          fontSize: '38px',
          fontStyle: 'bold',
          color: '#f7e5bd',
        })
        .setOrigin(0.5),
    );
    const dg = this.add.graphics();
    drawDivider(dg, 252, 468, 490, COLORS.gold, 0.45);
    root.add(dg);
    root.add(
      this.add
        .text(360, 528, '当前答题进度不会保留。', {
          fontFamily: FONTS.body,
          fontSize: '23px',
          color: '#d6e0e8',
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(360, 564, '本关积分与已答题目将从头再来。', {
          fontFamily: FONTS.body,
          fontSize: '20px',
          color: '#aebdca',
        })
        .setOrigin(0.5),
    );

    const continueButton = createButton(this, {
      x: 360,
      y: 626,
      width: 360,
      height: 70,
      label: '继续答题',
      variant: 'primary',
      fontSize: 28,
      parent: root,
      onClick: () => this.closeConfirm(),
    });
    const leaveButton = createButton(this, {
      x: 360,
      y: 706,
      width: 260,
      height: 52,
      label: '返回舆图',
      variant: 'ghost',
      fontSize: 22,
      plain: true,
      parent: root,
      onClick: () => this.returnToMap(false),
    });
    this.confirmUi = { root, continueButton, leaveButton };
    this.setCursor('default');
    this.tweens.add({ targets: root, alpha: 1, duration: 160, ease: 'Sine.easeOut' });
    this.updateDebug();
  }

  private closeConfirm(): void {
    if (!this.confirmUi) return;
    this.confirmUi.root.destroy(true);
    this.confirmUi = null;
    this.updateDebug();
  }

  // -------------------------------------------------------------------------
  // 键盘 / 光标 / 调试
  // -------------------------------------------------------------------------

  private setCursor(cursor: string): void {
    this.game.canvas.style.cursor = cursor;
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.transitioning || this.fatal || event.repeat) return;
    if (this.confirmUi) {
      if (event.key === 'Escape' || event.key === 'Enter') {
        event.preventDefault();
        this.closeConfirm();
      }
      return;
    }
    if (this.phase === 'result') {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (this.resultUi) this.activateResultRole(this.resultUi.primaryRole);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.returnToMap(this.resultInfo?.outcome === 'victory');
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.requestBack();
      return;
    }
    if (this.phase === 'answering') {
      if (event.key.toLowerCase() === 'h') {
        event.preventDefault();
        this.useHint();
        return;
      }
      const key = event.key.toLowerCase();
      let index = ['1', '2', '3', '4', '5'].indexOf(key);
      if (index < 0) index = ['a', 'b', 'c', 'd', 'e'].indexOf(key);
      if (index >= 0 && index < this.optionViews.length) {
        event.preventDefault();
        this.chooseOption(index);
      }
    } else if (this.phase === 'feedback' && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      this.advance();
    }
  }

  private showFatalError(message: string): void {
    this.fatal = true;
    console.error(`[西行问道] ${message}`);
    resetDebugScene('BootError', '问心台未启');
    patchDebug({ scene: 'BootError', title: '问心台未启', error: message });
    this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.battleBg).setAlpha(0.62);
    this.add
      .text(360, 500, '问 心 台 未 启', {
        fontFamily: FONTS.title,
        fontSize: '56px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5);
    this.add
      .text(360, 590, message, {
        fontFamily: FONTS.body,
        fontSize: '24px',
        color: CSS.mistPale,
        align: 'center',
        wordWrap: { width: 560 },
        lineSpacing: 8,
      })
      .setOrigin(0.5, 0);
    createButton(this, {
      x: 360,
      y: 760,
      width: 320,
      height: 76,
      label: '返回舆图',
      variant: 'primary',
      fontSize: 28,
      onClick: () => {
        this.transitioning = true;
        this.scene.start('WorldMapScene', {} satisfies WorldMapData);
      },
    });
  }

  private updateDebug(): void {
    if (this.fatal || !this.attempt) return;
    const title = `第 ${pad2(this.attempt.nan)} 难 · ${this.attempt.level.name}`;
    const buttons: Record<string, DebugButton> = {};
    if (this.backButton) buttons.back = { ...this.backButton.rect, enabled: true };

    if (this.phase === 'result' && this.resultInfo && this.resultUi) {
      const mapButton = this.resultUi.primaryRole === 'map' ? this.resultUi.primary : this.resultUi.secondary;
      const retryButton = this.resultUi.primaryRole === 'retry' ? this.resultUi.primary : this.resultUi.secondary;
      const result: DebugResult = {
        outcome: this.resultInfo.outcome,
        title: this.resultInfo.title,
        nan: this.attempt.nan,
        levelName: this.attempt.level.name,
        difficulty: this.attempt.difficulty,
        correctCount: this.correctCount,
        totalQuestions: this.attempt.totalQuestions,
        score: this.resultInfo.score,
        stars: this.resultInfo.stars,
        expGain: this.resultInfo.expGain,
        firstClear: this.resultInfo.firstClear,
        previousLevel: this.resultInfo.previousLevel,
        newLevel: this.resultInfo.newLevel,
        leveledUp: this.resultInfo.leveledUp,
        persistenceWarning: this.resultInfo.persistenceWarning,
        note: this.resultInfo.note ?? '',
        shieldedWrongCount: this.resultInfo.shieldedWrongCount,
        hintsUsed: this.resultInfo.hintsUsed,
        expBonus: this.resultInfo.expBonus,
        lingshiGain: this.resultInfo.lingshiGain,
        jingwenGain: this.resultInfo.jingwenGain,
        newAchievements: this.resultInfo.newAchievements,
        newTitle: this.resultInfo.newTitle,
        finalePending: this.resultInfo.finalePending,
        enemyName: this.enemyName,
        buttons: {
          map: { ...mapButton.rect, enabled: true },
          retry: { ...retryButton.rect, enabled: true },
        },
      };
      patchDebug({
        scene: 'BattleScene',
        title,
        buttons,
        map: null,
        quiz: null,
        result,
        error: null,
      });
      return;
    }

    const question = this.currentQuestion();
    const exclusion = this.questionExclusions[this.questionIndex];
    const excludedSet = new Set(exclusion?.excluded ?? []);
    const autoSet = new Set(exclusion?.auto ?? []);
    const options = this.optionViews.map((view) => ({
      displayKey: view.displayKey,
      sourceKey: view.sourceKey,
      text: view.text,
      state: view.state,
      excluded: excludedSet.has(view.displayKey),
      autoExcluded: autoSet.has(view.displayKey),
      rect: { x: 360, y: view.centerY, width: OPTION_WIDTH, height: OPTION_HEIGHT },
    }));
    let confirm: DebugConfirm | null = null;
    if (this.confirmUi) {
      confirm = {
        continueButton: { ...this.confirmUi.continueButton.rect, enabled: true },
        leaveButton: { ...this.confirmUi.leaveButton.rect, enabled: true },
      };
    }
    patchDebug({
      scene: 'BattleScene',
      title,
      buttons,
      map: null,
      quiz: {
        nan: this.attempt.nan,
        levelName: this.attempt.level.name,
        difficulty: this.attempt.difficulty,
        questionIndex: this.questionIndex,
        totalQuestions: this.attempt.totalQuestions,
        score: this.currentScore(),
        phase: this.phase === 'feedback' ? 'feedback' : 'answering',
        ended: this.ended,
        questionId: question.id,
        questionType: question.type,
        stem: question.stem,
        tag: question.tag,
        analysis: question.analysis,
        analysisVisible: this.phase === 'feedback',
        selectedDisplayKey: this.selectedDisplayKey,
        correctCount: this.correctCount,
        hintsRemaining: this.hintLedger.remaining,
        hintsUsed: this.hintLedger.used,
        shieldRemaining: this.shieldRemaining,
        shieldedWrongCount: this.shieldedWrongCount,
        autoExclusionsLeft: this.hintLedger.autoExclusionsLeft,
        hintButton: this.hintButton
          ? {
              x: this.hintContainer.x + this.hintButton.rect.x,
              y: this.hintContainer.y + this.hintButton.rect.y,
              width: this.hintButton.rect.width,
              height: this.hintButton.rect.height,
              label: this.hintButton.rect.label,
              enabled: this.phase === 'answering' && this.canHintNow(),
            }
          : null,
        enemyName: this.enemyName,
        options,
        nextButton: this.nextShown ? { ...this.nextButton.rect, enabled: true } : null,
        confirm,
      },
      result: null,
      error: null,
    });
  }
}
