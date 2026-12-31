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
  DIFFICULTY_ORDER,
  GAME_HEIGHT,
  GAME_WIDTH,
} from '../config/gameConfig';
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
import { buildEnemyUnits } from '../domain/rpg/enemies';
import { battleBackgroundKeysForNan } from '../domain/rpg/sceneMap';
import { createBattlePool, type BattleQuestionPool } from '../domain/rpg/questionPools';
import { tagForActionKind } from '../domain/rpg/actionTags';
import {
  createAnimator,
  drainQueue,
  enqueueActionStep,
  enqueueEventSteps,
  type AnimatorState,
  type PlannedStep,
} from '../domain/rpg/animator';
import type { AnimConfig } from '../domain/rpg/animator';
import animsConfig from '../../config/anims.json';
import { applyCombatVictory, type SaveDataV3 } from '../domain/rpg/progress';
import { assetLookup, portraitUrlsForNames, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback } from '../services/assetLoader';
import { TEX } from '../ui/art';
import { createButton, drawPanel, showToast, type ButtonHandle } from '../ui/components';
import { audio } from '../services/audio';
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
const BOSS_SFX: Record<string, string> = {
  黄风怪: 'boss-huangfeng',
  白骨精: 'boss-baigu',
  青牛精: 'boss-qingniu',
  六耳猕猴: 'boss-liuer',
  牛魔王: 'boss-niumo',
  青狮精: 'boss-qingshi',
  白象精: 'boss-baixiang',
  大鹏金翅雕: 'boss-dapeng',
};
const ANIMS = animsConfig as unknown as AnimConfig;

interface UnitView {
  unit: UnitStats;
  container: Phaser.GameObjects.Container;
  /** 抠图立绘（透明底，素材缺失时为 null → 显示名字牌剪影） */
  art: Phaser.GameObjects.Image | null;
  /** 素材缺失时的名字牌剪影 */
  fallback: Phaser.GameObjects.Container;
  artBaseY: number;
  artHeight: number;
  hpBar: Phaser.GameObjects.Graphics;
  hpText: Phaser.GameObjects.Text;
  frame: Phaser.GameObjects.Graphics;
  idleTween?: Phaser.Tweens.Tween;
  baseX: number;
  baseY: number;
}

interface QuestionUi {
  root: Phaser.GameObjects.Container;
  options: { displayKey: string; text: string; isCorrect: boolean; rect: Rect; zone: Phaser.GameObjects.Zone }[];
  skip: ButtonHandle | null;
  kind: 'action' | 'defense';
  questionId: string;
  stem: string;
  tag: string;
  pending: { intent: { kind: ActionKind; actorId: string; targetId: string | null; entryId?: string }; correct?: undefined } | { defense: Parameters<typeof applyEnemyStep>[1] } | null;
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
    rows: { id: string; label: string; enabled: boolean; rect: Rect }[];
    closeRect: Rect;
  } | null = null;
  private animator!: AnimatorState;
  private playedEventCount = 0;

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
    this.bossName = null;
    this.bossMechanic = null;
    this.ticker = undefined;
    this.tickerTween = undefined;
    this.playedEventCount = 0;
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
    this.animator = createAnimator(false);
    const enemyLevel = Math.max(1, teamLevelFromExp(this.save.exp));
    const prepared = prepareParty(partyUnitsForNan(nan, enemyLevel));
    const enemies = buildEnemyUnits(nan, enemyLevel, difficulty as Difficulty);
    this.state = createCombat({
      nan,
      difficulty: difficulty as Difficulty,
      party: prepared.units,
      enemies: enemies.units,
      // Boss 关拉长节奏：约 4.5 回合全对可击杀（普通关 3 回合）
      roundsFactor: enemies.isBoss ? 1.5 : 1,
    });
    this.state.deathSaveEntries = prepared.deathSaves;
    this.state.seeThrough = prepared.seeThrough;
    this.state.enemySkills = enemies.skills;
    this.bossName = enemies.bossName;
    this.bossMechanic = enemies.mechanic;
    audio.playBgm(enemies.isBoss ? 'boss' : 'battle');
    if (enemies.isBoss) {
      const key = BOSS_SFX[enemies.bossName ?? ''];
      if (key) {
        audio.playSfx(`${key}-enter`);
        this.time.delayedCall(750, () => audio.playSfx(`${key}-roar`));
      } else {
        audio.playSfx('enemy-boss-enter');
        this.time.delayedCall(750, () => audio.playSfx('enemy-boss-roar'));
      }
    }

    this.buildBackdrop(nan);
    this.buildHud(nan, difficulty as Difficulty);
    this.buildRoster();
    this.buildActionMenu();
    this.updateRoster();

    this.input.keyboard?.on('keydown', this.handleKeyDown, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off('keydown', this.handleKeyDown, this);
    });
    this.updateDebug();
  }

  private buildBackdrop(nan: number): void {
    // V2.0：每关专属横屏背景（81 张）→ 缺失回退 8 张地点场景 → 再回退程序化横屏底 + 环境动效
    const fallback = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.rpgBattleBg).setDepth(-100);
    fallback.setScale(Math.max(GAME_WIDTH / (fallback.width || 1), GAME_HEIGHT / (fallback.height || 1)));
    const candidates = battleBackgroundKeysForNan(nan)
      .map((key) => ({ key, path: assetLookup.scenePath(key) }))
      .filter((entry): entry is { key: string; path: string } => Boolean(entry.path));
    const applyBg = (index: number): void => {
      if (index >= candidates.length) return;
      const { key, path } = candidates[index]!;
      const textureKey = `combat-bg-${nan}-${index}`;
      void loadAssetsWithFallback(this, [{ key: textureKey, path: resolveAssetUrl(path) }]).then((loaded) => {
        if (!this.sys.isActive()) return;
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
        this.tweens.add({
          targets: image,
          scale: cover * (key.startsWith('level:') ? 1.05 : 1.07),
          x: GAME_WIDTH / 2 - (key.startsWith('level:') ? 10 : 16),
          duration: 17000,
          yoyo: true,
          repeat: -1,
          ease: 'Sine.easeInOut',
        });
        fallback.setAlpha(0);
      });
    };
    applyBg(0);
    this.buildAtmosphere(candidates.length > 0);
  }

  /** 氛围层：漂移雾带 + 上浮金尘 + 上下暗角（保证 HUD / 题干可读）。 */
  private buildAtmosphere(hasScene: boolean): void {
    const mist1 = this.add
      .image(GAME_WIDTH / 2, 350, TEX.mist)
      .setDepth(-80)
      .setAlpha(hasScene ? 0.10 : 0.16)
      .setTint(0xbfd8ec)
      .setBlendMode(Phaser.BlendModes.SCREEN);
    mist1.setDisplaySize(GAME_WIDTH * 1.35, 250);
    this.tweens.add({ targets: mist1, x: GAME_WIDTH / 2 + 72, duration: 16000, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    const mist2 = this.add
      .image(GAME_WIDTH / 2 - 40, 500, TEX.mist)
      .setDepth(-78)
      .setAlpha(hasScene ? 0.08 : 0.13)
      .setTint(0x9fb9d0)
      .setBlendMode(Phaser.BlendModes.SCREEN);
    mist2.setDisplaySize(GAME_WIDTH * 1.55, 280);
    this.tweens.add({ targets: mist2, x: GAME_WIDTH / 2 - 110, duration: 21000, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
    // 金尘光点（16 颗）
    let seed = 20261230;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x1_0000_0000;
    };
    for (let i = 0; i < 16; i += 1) {
      const x = 40 + rnd() * (GAME_WIDTH - 80);
      const y = 190 + rnd() * 430;
      const baseAlpha = 0.10 + rnd() * 0.22;
      const scale = 0.05 + rnd() * 0.12;
      const mote = this.add
        .image(x, y, TEX.glow)
        .setDepth(-70)
        .setTint(i % 5 === 0 ? 0xffb37a : 0xffe2a0)
        .setAlpha(baseAlpha)
        .setScale(scale)
        .setBlendMode(Phaser.BlendModes.ADD);
      this.tweens.add({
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
      this.add
        .text(640, 92, `妖王临世 · ${this.bossName}${this.bossMechanic ? ` ｜ 机制「${this.bossMechanic.name}」` : ''}`, {
          fontFamily: FONTS.kai, fontSize: '15px', color: '#ff9d8a',
        })
        .setOrigin(0.5);
    }

    this.qiBar = this.add.graphics();
    this.roundText = this.add.text(1140, 34, '', { fontFamily: FONTS.body, fontSize: '20px', fontStyle: 'bold', color: '#ffe2a0' }).setOrigin(0.5);
    this.comboText = this.add.text(1000, 64, '', { fontFamily: FONTS.body, fontSize: '16px', color: '#ffd98a' }).setOrigin(0.5);
    this.fastButton = createButton(this, {
      x: 1196, y: 74, width: 112, height: 36, label: '快速战斗', variant: 'ghost', fontSize: 15, plain: true,
      onClick: () => {
        this.fastCombat = !this.fastCombat;
        if (this.animator) this.animator.fastCombat = this.fastCombat;
        this.fastButton.setLabel(this.fastCombat ? '快速战斗 · 开' : '快速战斗');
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
    enemies.forEach((unit, index) => {
      const x = 960 - ((enemies.length - 1) * 156) / 2 + index * 156;
      const view = this.createUnitView(unit, x, 442, 148);
      this.unitViews.set(unit.id, view);
      void this.loadUnitPortrait(unit, view, index + party.length);
    });
    // 入场动效：我方自左滑入、敌方自右滑入（快速战斗跳过）
    if (!this.fastCombat) {
      for (const view of this.unitViews.values()) {
        const isEnemy = view.unit.isEnemy;
        const baseX = view.baseX;
        view.container.setX(baseX + (isEnemy ? 110 : -110)).setAlpha(0);
        this.tweens.add({
          targets: view.container,
          x: baseX,
          alpha: 1,
          duration: 420,
          delay: isEnemy ? 220 : 70,
          ease: 'Cubic.easeOut',
        });
      }
    }
  }

  /** 抠图立绘直接悬浮站位（无卡牌框）：地面影子 + 立绘 + 名字/血条；素材缺失回退名字牌剪影。 */
  private createUnitView(unit: UnitStats, x: number, y: number, artHeight: number): UnitView {
    const container = this.add.container(x, y);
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
    const coreMark = this.add
      .text(-46, -artHeight - 8, unit.isCore ? '核' : '', { fontFamily: FONTS.kai, fontSize: '16px', fontStyle: 'bold', color: '#ff9d8a' })
      .setOrigin(0.5);
    // 名牌底板：小圆角深色片（只垫在名字/血条下，不包围人物）
    const plate = this.add.graphics();
    plate.fillStyle(0x06121f, 0.46);
    plate.fillRoundedRect(-52, 8, 104, 60, 10);
    container.add([frame, shadow, fallback, plate, name, hpBar, hpText, coreMark]);
    const view: UnitView = { unit, container, art: null, fallback, artBaseY: 2, artHeight, hpBar, hpText, frame, baseX: x, baseY: y };
    return view;
  }

  private async loadUnitPortrait(unit: UnitStats, view: UnitView, index = 0): Promise<void> {
    const urls = portraitUrlsForNames([unit.portraitKey], 1);
    if (!urls[0]) {
      this.startIdle(view, index);
      return;
    }
    const key = `combat-portrait-${unit.id}`;
    const loaded = await loadAssetsWithFallback(this, [{ key, path: urls[0] }]);
    if (!this.sys.isActive() || !loaded.has(key)) {
      this.startIdle(view, index);
      return;
    }
    const image = this.add.image(0, view.artBaseY, key).setOrigin(0.5, 1);
    const h = view.artHeight;
    const scale = Math.min(h / (image.height || 1), (h * 0.98) / (image.width || 1), 1.2);
    image.setScale(scale);
    image.setAlpha(0);
    view.container.addAt(image, 2); // 影子(1)之上、名字(3)之下
    // 剪影占位在立绘就绪后隐藏
    view.fallback.setVisible(false);
    view.art = image;
    this.tweens.add({ targets: image, alpha: 1, duration: 280, delay: 100 + index * 45, ease: 'Sine.easeOut' });
    this.startIdle(view, index);
  }

  /** 待机动效：我方呼吸起伏、敌方悬浮轻晃（快速战斗跳过）。 */
  private startIdle(view: UnitView, index: number): void {
    if (!view.art || this.fastCombat || !this.sys.isActive()) return;
    const art = view.art;
    const amp = view.unit.isEnemy ? 6 : 4;
    const duration = 1600 + (index % 3) * 220;
    view.idleTween?.remove();
    view.idleTween = this.tweens.add({
      targets: art,
      y: view.artBaseY - amp,
      duration,
      delay: index * 140,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
    if (view.unit.isEnemy) {
      this.tweens.add({
        targets: art,
        angle: index % 2 === 0 ? 1.8 : -1.8,
        duration: duration * 1.5,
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

  private updateHud(): void {
    const g = this.qiBar;
    g.clear();
    g.fillStyle(0x0a1a2a, 0.9);
    g.fillRoundedRect(170, 24, 320, 16, 8);
    g.lineStyle(1, 0xd4a017, 0.7);
    g.strokeRoundedRect(170, 24, 320, 16, 8);
    const ratio = this.state ? Math.min(1, this.state.qi / this.state.maxQi) : 0;
    if (ratio > 0) {
      g.fillStyle(0xffd76b, 0.95);
      g.fillRoundedRect(172, 26, 316 * ratio, 12, 6);
    }
    if (this.state) {
      this.roundText.setText(`第 ${this.state.round} 回合`);
      this.comboText.setText(this.state.combo > 0 ? `连对 ×${this.state.combo}` : '');
    }
  }

  private updateRoster(): void {
    for (const [id, view] of this.unitViews) {
      const unit = this.state.party.find((u) => u.id === id) ?? this.state.enemies.find((u) => u.id === id);
      if (!unit) continue;
      view.hpBar.clear();
      const ratio = Math.max(0, unit.hp / unit.maxHp);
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
      view.hpText.setText(`${Math.max(0, unit.hp)} / ${unit.maxHp}`);
      const down = unit.hp <= 0;
      view.container.setAlpha(down ? 0.4 : 1);
      if (view.art) {
        if (down) {
          view.art.setTint(0x6a6a6a);
          view.idleTween?.pause();
        } else {
          view.art.clearTint();
          view.idleTween?.resume();
        }
      }
    }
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
    if (this.transitioning || this.state.phase !== 'party' || this.state.result) return;
    if (this.questionUi || this.menuUi) return;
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
    if (this.menuUi || this.questionUi || this.state.phase !== 'party' || this.state.result) return;
    const actor = this.state.party[this.state.activePartyIndex];
    if (!actor) return;
    const rows: { id: string; label: string; enabled: boolean; sub: string }[] = [];
    if (kind === 'skill') {
      const approvedIds = new Set(activeSkillsFor(actor.id).map((s) => s.id));
      for (const skill of getSkillEntries().filter((s) => s.holder === actor.id)) {
        const approved = approvedIds.has(skill.id);
        rows.push({
          id: skill.id,
          label: skill.name,
          enabled: approved && this.state.qi >= skill.cost,
          sub: approved ? (this.state.qi >= skill.cost ? `气 ${skill.cost} · ${skill.description}` : `气不足（需 ${skill.cost}）`) : '待核（候选区 · 内容审核中）',
        });
      }
    } else if (kind === 'artifact') {
      const approvedIds = new Set(activeTreasures().map((t) => t.id));
      for (const treasure of getTreasureEntries()) {
        const approved = approvedIds.has(treasure.id);
        const usesLeft = treasure.usesPerBattle - (this.state.artifactUses[treasure.id] ?? 0);
        rows.push({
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
        rows.push({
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
        rows.push({
          id: item.id,
          label: item.name,
          enabled: approved && usesLeft > 0,
          sub: approved ? (usesLeft > 0 ? `次数 ${usesLeft}/${item.usesPerBattle} · ${item.description}` : '次数已尽') : '待核（候选区 · 内容审核中）',
        });
      }
    }

    const titleMap: Record<string, string> = { skill: '技能', artifact: '法宝', divine: '神通', item: '道具' };
    const title = titleMap[kind] ?? '';
    const rowCount = Math.min(10, rows.length);
    const panelH = 120 + Math.max(1, rowCount) * 56 + (rows.length === 0 ? 60 : 0);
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
    const menuRows: { id: string; label: string; enabled: boolean; rect: Rect }[] = [];
    if (rows.length === 0) {
      root.add(
        this.add
          .text(640, (GAME_HEIGHT - panelH) / 2 + 120, '该体系暂无条目（待内容审核入库）', {
            fontFamily: FONTS.body, fontSize: '18px', color: CSS.mist,
          })
          .setOrigin(0.5),
      );
    } else {
      rows.slice(0, 10).forEach((row, index) => {
        const y = (GAME_HEIGHT - panelH) / 2 + 92 + index * 56;
        const rect = { x: 640, y, width: 540, height: 46 };
        const rg = this.add.graphics();
        rg.fillStyle(row.enabled ? 0x1a3248 : 0x0e1d2c, 1);
        rg.fillRoundedRect(370, y - 23, 540, 46, 10);
        rg.lineStyle(1.4, row.enabled ? 0xd4a017 : 0x3c4f63, row.enabled ? 0.9 : 0.5);
        rg.strokeRoundedRect(370, y - 23, 540, 46, 10);
        root.add(rg);
        root.add(
          this.add
            .text(392, y - 10, row.label + (row.enabled ? '' : ' · 待核'), {
              fontFamily: FONTS.title, fontSize: '19px', fontStyle: 'bold',
              color: row.enabled ? CSS.paperWarm : '#8fa3b3',
            })
            .setOrigin(0, 0.5),
        );
        root.add(
          this.add
            .text(392, y + 11, wrapTextByWidth(row.sub, 500, { fontFamily: FONTS.body, fontSize: 12 }).join(' '), {
              fontFamily: FONTS.body, fontSize: '12px', color: row.enabled ? CSS.mist : '#5f7487',
            })
            .setOrigin(0, 0.5),
        );
        const zone = this.add.zone(640, y, 540, 46).setInteractive({ useHandCursor: row.enabled });
        root.add(zone);
        if (row.enabled) {
          zone.on('pointerup', () => this.chooseSystemEntry(kind, actor.id, row.id));
        }
        menuRows.push({ id: row.id, label: row.label, enabled: row.enabled, rect });
      });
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
    audio.playSfx('ui-confirm');
    this.closeSystemMenu();
    const question = this.pool.draw(tagForActionKind(kind));
    this.openQuestion(this.toDisplayQuestion(question), {
      intent: { kind, actorId, targetId: this.firstAliveEnemyId(), entryId },
    });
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
    // 题干：画面正中央（紧凑半透明底板，无大面板）
    const stemFontSize = question.stem.length > 64 ? 20 : question.stem.length > 48 ? 22 : 25;
    const stemLines = wrapTextByWidth(question.stem, 660, {
      fontFamily: FONTS.title,
      fontSize: stemFontSize,
      fontStyle: 'bold',
    });
    const stemText = this.add
      .text(640, 142, stemLines.join('\n'), {
        fontFamily: FONTS.title, fontSize: `${stemFontSize}px`, fontStyle: 'bold', color: '#fff6e0',
        align: 'center', lineSpacing: stemFontSize > 22 ? 3 : 6,
      })
      .setOrigin(0.5, 0)
      .setShadow(0, 2, 'rgba(0,0,0,0.85)', 6);
    const stemH = stemText.height;
    const sg = this.add.graphics();
    sg.fillStyle(0x06121f, 0.74);
    sg.fillRoundedRect(640 - 350, 126, 700, stemH + 38, 16);
    sg.lineStyle(1.2, 0xd4a017, 0.55);
    sg.strokeRoundedRect(640 - 350, 126, 700, stemH + 38, 16);
    root.add(sg);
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
  }

  private answerQuestion(correct: boolean, skipped = false): void {
    const ui = this.questionUi;
    if (!ui || this.transitioning) return;
    this.closeQuestion();

    if (ui.kind === 'action' && ui.pending && 'intent' in ui.pending) {
      const intent = ui.pending.intent;
      const actor = this.state.party.find((u) => u.id === intent.actorId);
      this.pool.markAnswered(ui.questionId, correct);
      this.state = resolvePartyAction(this.state, intent, correct);
      if (intent.kind !== 'flee') enqueueActionStep(this.animator, intent.kind, actor?.id ?? intent.actorId, ANIMS);
      this.playActionEffects(ui, correct, actor);
      this.afterAction(ui.kind, correct);
    } else if (ui.kind === 'defense' && ui.pending && 'defense' in ui.pending) {
      const pending = ui.pending.defense;
      this.pool.markAnswered(ui.questionId, correct && !skipped);
      this.state = applyEnemyStep(this.state, pending, { correct, skipped });
      this.playDefenseEffects(pending.targetId, correct, skipped);
      this.afterAction(ui.kind, correct, skipped);
    }
  }

  private afterAction(kind: 'action' | 'defense', correct: boolean, skipped = false): void {
    void kind;
    void correct;
    void skipped;
    const newEvents = this.state.events.slice(this.playedEventCount);
    enqueueEventSteps(this.animator, newEvents, ANIMS);
    this.playedEventCount = this.state.events.length;
    this.playPlannedSteps(drainQueue(this.animator));
    const latest = this.state.events[this.state.events.length - 1];
    if (latest?.text) this.setTicker(latest.text);
    this.updateRoster();
    this.paintActiveActor();
    this.updateHud();
    if (this.state.result) {
      this.finishBattle();
      return;
    }
    if (this.state.phase === 'enemy') {
      this.runNextEnemyStep();
    }
    this.updateDebug();
  }

  private runNextEnemyStep(): void {
    if (this.state.phase !== 'enemy' || this.state.result) return;
    const pending = beginEnemyStep(this.state);
    if (!pending) {
      this.updateRoster();
      this.paintActiveActor();
      this.updateDebug();
      return;
    }
    this.pendingStep = pending;
    this.setTicker(`第 ${this.state.round} 回合 · 敌方来袭！点击头顶选项防守：答对减伤 60%，连对 3 次完美格挡；可跳过（全额受击）`);
    const question = this.pool.draw('defense');
    this.openQuestion(this.toDisplayQuestion(question), { defense: pending });
    this.updateDebug();
  }

  // ---------------------------------------------------------------------------
  // M4 演出执行（tween/粒子程序化兜底；快速战斗跳过）
  // ---------------------------------------------------------------------------

  private playPlannedSteps(steps: PlannedStep[]): void {
    if (this.fastCombat || steps.length === 0) return;
    let offset = 0;
    for (const step of steps) {
      this.time.delayedCall(offset, () => this.playStep(step));
      offset += Math.min(step.spec.duration, 260) + 60;
    }
  }

  private playStep(step: PlannedStep): void {
    if (!this.sys.isActive() || this.fastCombat) return;
    if (step.spec.sfx) audio.playSfx(step.spec.sfx);
    const unit = (step.targetId ? this.unitViews.get(step.targetId) : undefined) ?? (step.actorId ? this.unitViews.get(step.actorId) : undefined);
    if (!unit) {
      if (step.text) this.popupText(640, 380, step.text, '#ffd76b');
      return;
    }
    const container = unit.container;
    const base = { x: container.x, y: container.y, scale: container.scaleX, alpha: container.alpha };
    const spec = step.spec;
    switch (spec.motion) {
      case 'lunge': {
        const dir = unit.unit.isEnemy ? -1 : 1;
        this.tweens.add({ targets: container, x: base.x + (spec.distance ?? 64) * dir, duration: spec.duration, yoyo: spec.yoyo ?? true, ease: 'Sine.easeOut' });
        break;
      }
      case 'shake': {
        this.tweens.add({
          targets: container,
          x: base.x + (spec.amplitude ?? 6),
          duration: Math.min(70, spec.duration / 3),
          yoyo: true,
          repeat: 2,
          onComplete: () => container.setPosition(base.x, base.y),
        });
        if (spec.flash) this.flashUnit(unit.unit.id, Number.parseInt(spec.flash, 16));
        break;
      }
      case 'transform': {
        this.tweens.add({ targets: container, scale: base.scale * (spec.scale ?? 1.18), duration: spec.duration, yoyo: spec.yoyo ?? true, ease: 'Back.easeOut' });
        break;
      }
      case 'rise': {
        this.tweens.add({ targets: container, y: base.y - (spec.distance ?? 22), duration: spec.duration, yoyo: spec.yoyo ?? true, ease: 'Sine.easeOut' });
        break;
      }
      case 'guard': {
        this.tweens.add({ targets: container, scale: base.scale * (spec.scale ?? 1.06), duration: spec.duration, yoyo: spec.yoyo ?? true });
        break;
      }
      case 'fade': {
        this.tweens.add({ targets: container, alpha: spec.alpha ?? 0.18, duration: spec.duration, yoyo: true });
        break;
      }
      case 'spark': {
        this.spawnSpark(container.x, container.y - 64, spec);
        break;
      }
      default: {
        if (step.text) this.popupText(640, 380, step.text, '#ffd76b');
      }
    }
  }

  /** 程序化粒子兜底：金色光点向外迸散。 */
  private spawnSpark(x: number, y: number, spec: PlannedStep['spec']): void {
    const count = Math.max(4, Math.min(24, spec.count ?? 14));
    const color = spec.color ? Number.parseInt(spec.color, 16) : 0xffd76b;
    for (let i = 0; i < count; i += 1) {
      const angle = (Math.PI * 2 * i) / count;
      const dot = this.add.circle(x, y, 4, color, 0.95).setDepth(500);
      this.tweens.add({
        targets: dot,
        x: x + Math.cos(angle) * 70,
        y: y + Math.sin(angle) * 70,
        alpha: 0,
        scale: 0.3,
        duration: spec.duration,
        ease: 'Cubic.easeOut',
        onComplete: () => dot.destroy(),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 演出（判定先行；快速战斗跳过动画）
  // ---------------------------------------------------------------------------

  private popupText(x: number, y: number, text: string, color: string): void {
    if (this.fastCombat) return;
    const label = this.add
      .text(x, y, text, { fontFamily: FONTS.title, fontSize: '24px', fontStyle: 'bold', color })
      .setOrigin(0.5)
      .setDepth(500);
    this.tweens.add({
      targets: label,
      y: y - 46,
      alpha: 0,
      duration: 700,
      ease: 'Cubic.easeOut',
      onComplete: () => label.destroy(),
    });
  }

  private playActionEffects(ui: QuestionUi, correct: boolean, actor?: UnitStats): void {
    void ui;
    if (correct) {
      this.popupText(640, 380, '命中！', '#8c1f2c');
      audio.playWeaponSfx(actor?.id ?? '', true);
      if (this.state.combo >= 2) audio.playSfx('combat-combo');
      if (this.state.combo >= 4) audio.playSfx('combat-crit');
      const target = this.state.enemies.find((u) => u.hp > 0);
      if (target && !this.fastCombat) this.flashUnit(target.id, 0xffffff);
    } else {
      this.popupText(640, 380, '落空 · 遭反击', '#c4473b');
      audio.playWeaponSfx(actor?.id ?? '', false);
      audio.playSfx('enemy-counter');
      if (actor && !this.fastCombat) this.flashUnit(actor.id, 0xff6a5e);
    }
  }

  private playDefenseEffects(targetId: string, correct: boolean, skipped: boolean): void {
    if (skipped) {
      this.popupText(640, 380, '放弃防守 · 全额受击', '#c4473b');
      audio.playSfx('enemy-defense-fail');
      audio.playSfx('enemy-hit');
      this.flashUnit(targetId, 0xff6a5e);
      return;
    }
    if (correct) {
      this.popupText(640, 380, '格挡成功', '#2f8a68');
      audio.playSfx('combat-block');
      audio.playSfx('enemy-defense-ok');
      this.flashUnit(targetId, 0x8ff2c8);
    } else {
      this.popupText(640, 380, '防守失败', '#c4473b');
      audio.playSfx('enemy-defense-fail');
      audio.playSfx('enemy-hit');
      this.flashUnit(targetId, 0xff6a5e);
    }
  }

  private flashUnit(id: string, color: number): void {
    if (this.fastCombat) return;
    const view = this.unitViews.get(id);
    if (!view) return;
    this.tweens.add({ targets: view.container, x: view.container.x + 6, duration: 50, yoyo: true, repeat: 2, ease: 'Quad.easeIn' });
    view.container.list.forEach((child) => {
      if (child instanceof Phaser.GameObjects.Image) {
        child.setTint(color);
        this.tweens.add({ targets: child, alpha: 0.75, duration: 70, yoyo: true, onComplete: () => child.clearTint() });
      }
    });
  }

  private finishBattle(): void {
    const outcome = this.state.result === 'victory' ? 'victory' : 'defeat';
    audio.playBgm(outcome === 'victory' ? 'victory' : 'defeat', { restart: true });
    audio.playSfx(outcome === 'victory' ? 'sys-victory' : 'sys-fail');
    const tang = this.state.party.find((u) => u.isCore);
    if (outcome === 'defeat' && tang && tang.hp <= 0) audio.playSfx('enemy-tang-alert');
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
    this.showResult(outcome);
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
    if (this.transitioning || this.state.result) return;
    if (this.fleeing) {
      this.fleeing = false;
      this.state = resolvePartyAction(this.state, {
        kind: 'flee',
        actorId: this.state.party[this.state.activePartyIndex]?.id ?? '',
        targetId: null,
      }, false);
      this.finishBattle();
      return;
    }
    this.fleeing = true;
    showToast(this, '再点一次「逃跑」即主动认负（不写档）', { y: 700, duration: 1800 });
  }

  // ---------------------------------------------------------------------------
  // 键盘 / 调试
  // ---------------------------------------------------------------------------

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.transitioning || event.repeat) return;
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
    const party: DebugCombatUnit[] = this.state.party.map((u) => ({
      id: u.id, name: u.name, level: u.level, hp: u.hp, maxHp: u.maxHp,
      isCore: u.isCore, isEnemy: false, defending: this.state.defendingIds.has(u.id),
      statuses: u.statuses.map((s) => s.kind),
    }));
    const enemies: DebugCombatUnit[] = this.state.enemies.map((u) => ({
      id: u.id, name: u.name, level: u.level, hp: u.hp, maxHp: u.maxHp,
      isCore: false, isEnemy: true, defending: false,
      statuses: u.statuses.map((s) => s.kind),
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
          !this.menuUi,
        rect: { x: 103 + index * 176, y: 668, width: 158, height: 52 },
      })),
      menu: this.menuUi
        ? { kind: this.menuUi.kind, title: this.menuUi.title, entries: this.menuUi.rows }
        : null,
      targetOptions: this.state.enemies.filter((u) => u.hp > 0).map((u) => {
        const view = this.unitViews.get(u.id);
        const h = view?.artHeight ?? 128;
        return { enemyId: u.id, rect: { x: view?.baseX ?? 0, y: (view?.baseY ?? 0) - h / 2, width: 96, height: h } };
      }),
      judgments: { ...this.state.judgments },
      stars: this.state.stars,
      fastCombat: this.fastCombat,
      skipButton: this.questionUi?.skip ? { ...this.questionUi.skip.rect, enabled: true } : null,
    };
    const buttons: Record<string, DebugButton> = {};
    buttons.back = { ...this.backButton.rect, enabled: true };
    buttons['fast-toggle'] = { ...this.fastButton.rect, enabled: true };
    ACTIONS.forEach((action, index) => {
      buttons[`action-${action.kind}`] = {
        x: 103 + index * 176, y: 668, width: 158, height: 52,
        label: action.label,
        enabled:
          this.baseActionEnabled(action.kind) &&
          this.state.phase === 'party' &&
          !this.questionUi &&
          !this.resultUi &&
          !this.menuUi,
      };
    });
    if (this.menuUi) {
      buttons['menu-close'] = { ...this.menuUi.closeRect, label: '返回', enabled: true };
      for (const row of this.menuUi.rows) {
        buttons[`menu-${row.id}`] = { ...row.rect, label: row.label, enabled: row.enabled };
      }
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
