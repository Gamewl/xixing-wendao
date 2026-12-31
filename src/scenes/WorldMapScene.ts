import Phaser from 'phaser';
import {
  patchDebug,
  resetDebugScene,
  type DebugButton,
  type DebugDifficultyOption,
  type DebugMap,
  type DebugMapModal,
  type DebugMapNode,
} from '../app/debug';
import { runtime } from '../app/runtime';
import type { ClearedInfo, CombatData, WorldMapData } from '../app/sceneData';
import {
  COMBAT_RULES,
  DIFFICULTY_META,
  DIFFICULTY_ORDER,
  GAME_HEIGHT,
  GAME_WIDTH,
  TOTAL_LEVELS,
} from '../config/gameConfig';
import type { LevelInfo } from '../data/questionBank';
import type { Difficulty } from '../data/types';
import {
  getClearedDifficultiesV3,
  getLitCountV3,
  getRecommendedNanV3,
  getTitleV3,
  isLevelClearedV3,
  markFinaleSeenV3,
  shouldShowFinaleV3,
  type SaveDataV3,
} from '../domain/rpg/progress';
import { assetLookup, portraitUrlsForNames, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback } from '../services/assetLoader';
import { getLevelCast, getLevelExtraCast } from '../services/levelCast';
import { audio } from '../services/audio';
import { enemyCountForNan, getEnemyConfig } from '../domain/rpg/enemies';
import { TEX } from '../ui/art';
import {
  createButton,
  drawCornerBrackets,
  drawDiamond,
  drawDivider,
  drawLineDiamond,
  drawPanel,
  showToast,
  type ButtonHandle,
} from '../ui/components';
import { buildMapLayout, type MapLayout, type MapNodeLayout } from '../ui/mapLayout';
import { spaced, wrapTextByWidth } from '../ui/text';
import { COLORS, CSS, FONTS, LAYOUT } from '../ui/theme';

const VIEW_TOP = LAYOUT.mapHeaderHeight; // 96
const VIEW_BOTTOM = GAME_HEIGHT - LAYOUT.mapFooterHeight; // 648
const NODE_RADIUS = LAYOUT.mapNodeRadius; // 30
const LOCKED_RADIUS = LAYOUT.mapLockedRadius; // 22
const DRAG_THRESHOLD = 7;
const TOAST_Y = 620;

/** 难度弹层固定布局（横屏 1280×720 设计坐标）。 */
const MODAL = {
  panel: { x: 150, y: 90, width: 980, height: 540 },
  cards: [
    { x: 190, y: 250, width: 280, height: 240 },
    { x: 500, y: 250, width: 280, height: 240 },
    { x: 810, y: 250, width: 280, height: 240 },
  ],
  start: { x: 470, y: 556, width: 280, height: 54 },
  back: { x: 780, y: 556, width: 190, height: 54 },
  brief: { x: 1005, y: 556, width: 140, height: 54 },
} as const;

/** 劫难简报（横屏剧情卡）固定布局。 */
const BRIEF = {
  panel: { x: 170, y: 120, width: 940, height: 470 },
  textLeft: 560,
  textWidth: 480,
} as const;

/** 本会话（页面加载期间）已自动展示过劫难简报的难号：跨场景实例存活、不写档。 */
const sessionBriefSeen = new Set<number>();

interface NodeView {
  layout: MapNodeLayout;
  level: LevelInfo;
  container: Phaser.GameObjects.Container;
  glow: Phaser.GameObjects.Image;
  pulseGlow: Phaser.GameObjects.Image;
  bg: Phaser.GameObjects.Graphics;
  number: Phaser.GameObjects.Text;
  label: Phaser.GameObjects.Text;
  pips: Phaser.GameObjects.Graphics;
  badge: Phaser.GameObjects.Container;
  badgeBg: Phaser.GameObjects.Graphics;
  badgeText: Phaser.GameObjects.Text;
  /** 是否已按顺序解锁（可点击） */
  unlocked: boolean;
  cleared: boolean;
  bestStars: number | null;
  perfect: boolean;
  suggested: boolean;
  /** 建议脉冲 tween（视口裁剪时暂停/恢复） */
  pulseTween: Phaser.Tweens.Tween | null;
}

interface ModalUi {
  root: Phaser.GameObjects.Container;
  cards: Phaser.GameObjects.Graphics[];
  cardHover: number | null;
  start: ButtonHandle;
  back: ButtonHandle;
  viewBrief: ButtonHandle;
  close: ButtonHandle;
  level: LevelInfo;
}

interface DragState {
  pointerId: number;
  startX: number;
  startScroll: number;
  moved: boolean;
}

interface BriefUi {
  root: Phaser.GameObjects.Container;
  nan: number;
  fromModal: boolean;
}

interface FinaleUi {
  root: Phaser.GameObjects.Container;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 沿折线等距落点，形成手绘虚线路线。 */
function drawDottedPolyline(
  g: Phaser.GameObjects.Graphics,
  points: ReadonlyArray<readonly [number, number]>,
  color: number,
  alpha: number,
  radius = 2.4,
  step = 13,
): void {
  let carry = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x1, y1] = points[i]!;
    const [x2, y2] = points[i + 1]!;
    const length = Math.hypot(x2 - x1, y2 - y1);
    if (length < 1) continue;
    let distance = carry;
    while (distance <= length) {
      const t = distance / length;
      g.fillStyle(color, alpha);
      g.fillCircle(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, radius);
      distance += step;
    }
    carry = distance - length;
  }
}

/**
 * 世界地图（西行舆图 · 横屏长卷）：
 * - 八十一难自左向右排成八程长卷，横向滚动（拖拽 / 滚轮 / 方向键）；
 * - 节点四态：未解锁（淡墨）、可挑战（米色+朱环）、已点亮（朱红+金环+星标）、圆满（三档全通）；
 * - 点击已解锁节点：本会话首次先展示劫难简报（不写档），随后进难度弹层；
 * - 通关返回播报点亮提示，第 81 难首次点亮后展示终章卡（写 finaleSeen，失败不假装已读）。
 */
export class WorldMapScene extends Phaser.Scene {
  private incoming: WorldMapData = {};
  private layout!: MapLayout;
  private save!: SaveDataV3;
  private scrollX = 0;
  private transitioning = false;
  private content!: Phaser.GameObjects.Container;
  private maskShape?: Phaser.GameObjects.Graphics;
  private nodeViews: NodeView[] = [];
  private nodeViewById = new Map<number, NodeView>();
  private scrollBar?: Phaser.GameObjects.Graphics;
  private backButton?: ButtonHandle;
  private locateButton?: ButtonHandle;
  private finaleReviewButton?: ButtonHandle;
  private hoveredNan: number | null = null;
  private drag: DragState | null = null;
  private pointerStartedInModal = false;
  private modalUi: ModalUi | null = null;
  private modalNan: number | null = null;
  private modalSelected: Difficulty = '基础';
  private briefUi: BriefUi | null = null;
  private briefButtons: { start: ButtonHandle; skip: ButtonHandle } | null = null;
  private finaleUi: FinaleUi | null = null;
  private finaleCloseButton?: ButtonHandle;

  constructor() {
    super('WorldMapScene');
  }

  init(data: WorldMapData): void {
    this.incoming = data ?? {};
    this.transitioning = false;
    this.scrollX = 0;
    this.hoveredNan = null;
    this.drag = null;
    this.pointerStartedInModal = false;
    this.modalUi = null;
    this.modalNan = null;
    this.modalSelected = '基础';
    this.briefUi = null;
    this.briefButtons = null;
    this.finaleUi = null;
    this.finaleCloseButton = undefined;
    this.nodeViews = [];
    this.nodeViewById.clear();
    this.backButton = undefined;
    this.locateButton = undefined;
    this.finaleReviewButton = undefined;
    this.maskShape = undefined;
    this.scrollBar = undefined;
  }

  create(): void {
    resetDebugScene('WorldMapScene', '西行舆图');
    this.cameras.main.setBackgroundColor('#e9dabd');
    this.cameras.main.fadeIn(220, 6, 17, 31);

    const bank = runtime.bank;
    const store = runtime.saveStore;
    if (!bank || !store) {
      this.showFatalError('题库或存档尚未就绪，请返回山门重新进入。');
      return;
    }
    this.save = store.loadV3();
    audio.attach(this);
    audio.playBgm('map');
    this.layout = buildMapLayout();

    this.buildBackdrop();
    this.buildContent();
    this.buildHeader();
    this.buildFooter();
    this.buildScrollBar();
    this.setupInput();
    this.setScroll(0);
    this.updateDebugMap();

    if (this.incoming.justCleared) {
      this.celebrateJustCleared(this.incoming.justCleared);
    }
    if (shouldShowFinaleV3(this.save) && !this.finaleUi) {
      this.time.delayedCall(650, () => {
        if (this.sys.isActive() && !this.finaleUi) this.showFinaleCard(false);
      });
    }
  }

  // -------------------------------------------------------------------------
  // 背景与舆图内容
  // -------------------------------------------------------------------------

  private buildBackdrop(): void {
    const bg = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.mapBg);
    bg.setScale(Math.max(GAME_WIDTH / (bg.width || 1), GAME_HEIGHT / (bg.height || 1)));
    bg.setAlpha(0.42);
  }

  private buildContent(): void {
    const bank = runtime.bank!;
    const container = this.add.container(0, VIEW_TOP);
    this.content = container;

    // 路线（在节点之下）
    const route = this.add.graphics();
    container.add(route);
    this.drawRoute(route);

    // 八程题签横幅
    this.buildBanners(container);

    // 81 个节点
    const recommended = getRecommendedNanV3(this.save);
    for (const nodeLayout of this.layout.nodes) {
      const level = bank.getLevel(nodeLayout.nan);
      if (!level) continue;
      const clearedDifficulties = getClearedDifficultiesV3(this.save, nodeLayout.nan);
      const unlocked = nodeLayout.nan <= this.save.unlockedNan;
      const cleared = unlocked && clearedDifficulties.length > 0;
      const suggested = unlocked && !cleared && nodeLayout.nan === recommended;
      const bestStars = cleared ? this.levelBestStars(nodeLayout.nan) : null;
      const perfect = cleared && clearedDifficulties.length >= DIFFICULTY_ORDER.length;
      const node = this.createNode(nodeLayout, level, {
        unlocked,
        cleared,
        clearedDifficulties,
        suggested,
        bestStars,
        perfect,
      });
      this.nodeViews.push(node);
      this.nodeViewById.set(nodeLayout.nan, node);
      container.add(node.container);
    }

    // 卷尾灵山
    this.buildLingShan(container);

    // 内容裁剪视口：防止滚动节点盖到题头/底栏
    const maskShape = this.make.graphics({ x: 0, y: 0 }, false);
    maskShape.fillStyle(0xffffff, 1);
    maskShape.fillRect(0, VIEW_TOP, GAME_WIDTH, VIEW_BOTTOM - VIEW_TOP);
    this.maskShape = maskShape;
    container.setMask(maskShape.createGeometryMask());
    container.setPosition(-this.scrollX, VIEW_TOP);
  }

  private buildBanners(container: Phaser.GameObjects.Container): void {
    const lines = this.add.graphics();
    container.add(lines);
    this.layout.groups.forEach((group, index) => {
      const centerX = group.left + 230;
      const centerY = group.bannerY + 26;
      const accent = 0xa82b31;
      lines.lineStyle(1.2, accent, 0.5);
      lines.beginPath();
      lines.moveTo(group.left + 6, group.bannerY + 50);
      lines.lineTo(group.right - 6, group.bannerY + 50);
      lines.strokePath();
      drawDiamond(lines, group.left + 6, group.bannerY + 50, 3, accent, 0.6);
      drawDiamond(lines, group.right - 6, group.bannerY + 50, 3, accent, 0.6);
      drawDiamond(lines, group.left + 14, centerY, 5, accent, 0.95);
      container.add(
        this.add
          .text(group.left + 24, centerY, group.ordinal, {
            fontFamily: FONTS.title,
            fontSize: '19px',
            fontStyle: 'bold',
            color: '#a32a31',
          })
          .setOrigin(0, 0.5),
      );
      container.add(
        this.add
          .text(group.right - 14, centerY, `${pad2(group.from)}—${pad2(group.to)}`, {
            fontFamily: FONTS.body,
            fontSize: '14px',
            color: '#8a775c',
          })
          .setOrigin(1, 0.5),
      );
      const drawTitle = (): void => {
        container.add(
          this.add
            .text(centerX, centerY, group.title, {
              fontFamily: FONTS.title,
              fontSize: '20px',
              fontStyle: 'bold',
              color: '#33271a',
            })
            .setOrigin(0.5),
        );
      };
      const bannerPath = assetLookup.bannerPath(String(index + 1));
      if (!bannerPath) {
        drawTitle();
        return;
      }
      // 像素横幅缺失/加载失败时回退文字题签（不阻塞布局）。
      const key = `map-banner-${index}`;
      void loadAssetsWithFallback(this, [{ key, path: resolveAssetUrl(bannerPath) }]).then((loaded) => {
        if (!this.sys.isActive() || this.content !== container) return;
        if (loaded.has(key)) {
          container.add(this.add.image(centerX, centerY, key).setDisplaySize(230, 42));
        } else {
          drawTitle();
        }
      });
    });
  }

  private buildLingShan(container: Phaser.GameObjects.Container): void {
    const cx = this.layout.lingShanX + 160;
    container.add(this.add.image(cx, 258, TEX.lingShan).setDisplaySize(280, 132).setAlpha(0.96));
    container.add(
      this.add
        .text(cx, 336, spaced('灵山胜境'), {
          fontFamily: FONTS.title,
          fontSize: '26px',
          fontStyle: 'bold',
          color: '#6f4c1c',
        })
        .setOrigin(0.5),
    );
    container.add(
      this.add
        .text(cx, 364, '大雷音寺 · 功成圆满', {
          fontFamily: FONTS.body,
          fontSize: '15px',
          color: '#7c684a',
        })
        .setOrigin(0.5)
        .setAlpha(0.9),
    );
  }

  private createNode(
    layout: MapNodeLayout,
    level: LevelInfo,
    state: {
      unlocked: boolean;
      cleared: boolean;
      clearedDifficulties: Difficulty[];
      suggested: boolean;
      bestStars: number | null;
      perfect: boolean;
    },
  ): NodeView {
    const container = this.add.container(layout.x, layout.y);
    const pulseGlow = this.add
      .image(0, 0, TEX.glow)
      .setTint(0xffc55e)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setAlpha(0)
      .setScale(0.78);
    const glow = this.add
      .image(0, 0, TEX.glow)
      .setTint(0xffcf73)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setVisible(false);
    const bg = this.add.graphics();
    const number = this.add
      .text(0, -9, pad2(layout.nan), {
        fontFamily: FONTS.title,
        fontSize: '20px',
        fontStyle: 'bold',
        color: '#942530',
      })
      .setOrigin(0.5);
    const label = this.add
      .text(0, 46, level.name, {
        fontFamily: FONTS.title,
        fontSize: '15px',
        fontStyle: 'bold',
        color: '#382d1e',
      })
      .setOrigin(0.5);
    const pips = this.add.graphics().setY(15);
    const badge = this.add.container(24, -30);
    const badgeBg = this.add.graphics();
    const badgeText = this.add
      .text(0, -1, '启', {
        fontFamily: FONTS.title,
        fontSize: '13px',
        fontStyle: 'bold',
        color: '#fff0c9',
      })
      .setOrigin(0.5);
    badge.add([badgeBg, badgeText]);

    container.add([pulseGlow, glow, bg, number, label, pips, badge]);

    const view: NodeView = {
      layout,
      level,
      container,
      glow,
      pulseGlow,
      bg,
      number,
      label,
      pips,
      badge,
      badgeBg,
      badgeText,
      unlocked: state.unlocked,
      cleared: state.cleared,
      bestStars: state.bestStars,
      perfect: state.perfect,
      suggested: state.suggested,
      pulseTween: null,
    };
    this.paintNode(view, false, state.clearedDifficulties);

    if (state.suggested) {
      pulseGlow.setAlpha(0.3);
      view.pulseTween = this.tweens.add({
        targets: pulseGlow,
        alpha: { from: 0.28, to: 0.58 },
        scale: { from: 0.78, to: 1.08 },
        duration: 1700,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
    }

    return view;
  }

  private paintNode(
    view: NodeView,
    hovered: boolean,
    clearedDifficulties: Difficulty[] = getClearedDifficultiesV3(this.save, view.layout.nan),
  ): void {
    const { bg, unlocked, cleared, perfect, suggested } = view;
    const g = bg;
    g.clear();
    view.badgeBg.clear();
    view.badge.setVisible(false);
    const r = unlocked ? NODE_RADIUS : LOCKED_RADIUS;

    // 主光晕（已点亮或悬停）
    if (unlocked && cleared) {
      view.glow
        .setVisible(true)
        .setTint(hovered ? 0xffe19a : 0xffcb70)
        .setAlpha(hovered ? 0.75 : 0.56)
        .setScale(hovered ? 1.06 : 0.94);
      g.fillStyle(0xffd77a, hovered ? 0.24 : 0.16);
      g.fillCircle(0, 0, r + 13);
      g.lineStyle(1.4, 0xffe6a8, hovered ? 0.9 : 0.62);
      g.strokeCircle(0, 0, r + 9);
    } else if (unlocked) {
      view.glow.setVisible(hovered).setTint(0xffd98a).setAlpha(0.42).setScale(1);
      if (hovered) {
        g.fillStyle(0xffdf9a, 0.3);
        g.fillCircle(0, 0, r + 12);
      }
    } else {
      view.glow.setVisible(false);
    }

    if (unlocked) {
      // 地面投影
      g.fillStyle(0x3b2c19, 0.2);
      g.fillEllipse(0, r + 4, r * 1.7, r * 0.5);
      if (cleared) {
        g.fillStyle(0x5c111b, 0.4);
        g.fillCircle(0, 4, r + 1);
        g.fillStyle(perfect ? 0xb32337 : 0x9e1c2c, 1);
        g.fillCircle(0, 0, r);
        g.fillStyle(0x7a1623, 0.55);
        g.fillCircle(0, r * 0.25, r * 0.82);
        g.lineStyle(3, 0xf3cb76, 1);
        g.strokeCircle(0, 0, r - 1.5);
        g.lineStyle(1.2, 0xffe9b0, 0.5);
        g.strokeCircle(0, 0, r - 8);
        // 四角金点
        for (let i = 0; i < 4; i += 1) {
          const angle = (Math.PI / 2) * i + Math.PI / 4;
          drawDiamond(g, Math.cos(angle) * (r + 1.5), Math.sin(angle) * (r + 1.5), 3, 0xffe5a3, 0.95);
        }
        view.number.setFontSize(20).setColor('#fff1cf');
        view.label.setFontSize(15).setColor('#2c2115').setFontStyle('bold');
        view.badge.setPosition(24, -30);
      } else {
        // 可挑战：米色 + 朱环
        g.fillStyle(0x3b2c19, 0.26);
        g.fillCircle(0, 3, r + 2);
        g.fillStyle(hovered ? 0xfffdf5 : 0xfff7e6, 1);
        g.fillCircle(0, 0, r);
        g.lineStyle(hovered ? 3.5 : 3, hovered ? 0xd4a017 : 0x9e2f31, 1);
        g.strokeCircle(0, 0, r - 1.6);
        g.lineStyle(1.2, 0xd4a017, hovered ? 0.85 : 0.55);
        g.strokeCircle(0, 0, r - 8);
        g.lineStyle(1, 0xb78b4d, 0.35);
        g.strokeCircle(0, 0, r - 13);
        view.number.setFontSize(20).setColor(hovered ? '#a4242e' : '#942530');
        view.label.setFontSize(15).setColor('#382d1e').setFontStyle('bold');
        view.badge.setPosition(24, -30);
      }
      // 三档进度珠（点亮后位于圆内下方）
      view.pips.setVisible(true).clear();
      DIFFICULTY_ORDER.forEach((difficulty, index) => {
        const x = (index - 1) * 16;
        const has = clearedDifficulties.includes(difficulty);
        if (cleared && has) {
          view.pips.fillStyle(0xfff7e4, 0.9);
          view.pips.fillCircle(x, 0, 5.2);
          view.pips.fillStyle(DIFFICULTY_META[difficulty].accent, 1);
          view.pips.fillCircle(x, 0, 4.2);
          view.pips.lineStyle(1, 0x5b4426, 0.5);
          view.pips.strokeCircle(x, 0, 4.2);
        } else {
          view.pips.fillStyle(0xfff7e4, 0.6);
          view.pips.fillCircle(x, 0, 3.8);
          view.pips.lineStyle(1.2, 0x9b8464, 0.65);
          view.pips.strokeCircle(x, 0, 3.8);
        }
      });
      if (cleared) {
        // 星标：该关历史最高评价
        const w = 62;
        const h = 22;
        view.badgeBg.fillStyle(0x2a1b08, 0.94);
        view.badgeBg.fillRoundedRect(-w / 2, -h / 2, w, h, 11);
        view.badgeBg.lineStyle(1.3, 0xf3cd77, 0.88);
        view.badgeBg.strokeRoundedRect(-w / 2, -h / 2, w, h, 11);
        view.badgeText
          .setText(`★${view.bestStars ?? 3}`)
          .setFontSize(13)
          .setColor('#ffe6a3')
          .setFontStyle('bold')
          .setPosition(0, -1);
        view.badge.setVisible(true);
      } else if (suggested) {
        view.badgeBg.fillStyle(0xb32337, 1);
        view.badgeBg.fillCircle(0, 0, 11);
        view.badgeBg.lineStyle(1.4, 0xf5d48c, 0.95);
        view.badgeBg.strokeCircle(0, 0, 11);
        view.badgeText
          .setText('启')
          .setFontSize(13)
          .setColor('#fff0c9')
          .setFontStyle('bold')
          .setPosition(0, -1);
        view.badge.setVisible(true);
      }
    } else {
      // 未解锁：淡墨节点 + 「未解锁」标记
      g.fillStyle(0x3b2c19, 0.14);
      g.fillCircle(0, 3, r + 1);
      g.fillStyle(0xe4d4b5, 0.93);
      g.fillCircle(0, 0, r);
      g.lineStyle(2, 0xb49c78, 0.95);
      g.strokeCircle(0, 0, r - 1);
      g.lineStyle(1, 0xfff8ea, 0.35);
      g.strokeCircle(0, 0, r - 6);
      view.number.setFontSize(16).setColor('#8b775b');
      view.label.setFontSize(14).setColor('#8b7a63').setFontStyle('normal');
      view.pips.setVisible(false).clear();
      view.badge.setPosition(18, -24);
      const w = 56;
      const h = 20;
      view.badgeBg.fillStyle(0x3d3328, 0.96);
      view.badgeBg.fillRoundedRect(-w / 2, -h / 2, w, h, 10);
      view.badgeBg.lineStyle(1.2, 0xd0b27a, 0.68);
      view.badgeBg.strokeRoundedRect(-w / 2, -h / 2, w, h, 10);
      view.badgeText
        .setText('未解锁')
        .setFontSize(10)
        .setColor('#f0dfbd')
        .setFontStyle('normal')
        .setPosition(0, 0);
      view.badge.setVisible(true);
    }
  }

  private drawRoute(g: Phaser.GameObjects.Graphics): void {
    for (let gi = 0; gi < this.layout.groups.length; gi += 1) {
      const group = this.layout.groups[gi]!;
      for (let i = 0; i < group.nodes.length - 1; i += 1) {
        const from = group.nodes[i]!;
        const to = group.nodes[i + 1]!;
        const fromUnlocked = from.nan <= this.save.unlockedNan;
        const toUnlocked = to.nan <= this.save.unlockedNan;
        const activePair = fromUnlocked && toUnlocked;
        const fromLit = fromUnlocked && isLevelClearedV3(this.save, from.nan);
        const toLit = toUnlocked && isLevelClearedV3(this.save, to.nan);
        let color = 0xa98a5e;
        let alpha = 0.4;
        if (activePair) {
          if (fromLit && toLit) {
            color = 0xc44343;
            alpha = 0.86;
          } else if (fromLit || toLit) {
            color = 0xc98939;
            alpha = 0.82;
          } else {
            color = 0xba813d;
            alpha = 0.74;
          }
        } else {
          color = 0xac8e61;
          alpha = 0.32;
        }
        if (from.row === to.row) {
          drawDottedPolyline(g, [[from.x + 30, from.y], [to.x - 30, to.y]], color, alpha);
        } else {
          // 换行时从右侧列间空隙绕行，避免虚线穿过关名。
          const detourX = from.x - 62;
          drawDottedPolyline(
            g,
            [
              [from.x, from.y],
              [detourX, from.y],
              [detourX, to.y],
              [to.x, to.y],
            ],
            color,
            alpha,
          );
        }
      }
      // 程间连线
      const next = this.layout.groups[gi + 1];
      if (next) {
        const from = group.nodes[group.nodes.length - 1]!;
        const to = next.nodes[0]!;
        drawDottedPolyline(g, [[from.x + 30, from.y], [to.x - 30, to.y]], 0xac8e61, 0.36);
      }
    }

    // 第 81 难通往卷尾灵山
    const last = this.layout.nodes[this.layout.nodes.length - 1];
    if (last) {
      drawDottedPolyline(
        g,
        [
          [last.x + 30, last.y],
          [this.layout.lingShanX - 30, last.y],
        ],
        0xc19a55,
        0.58,
        2.5,
        14,
      );
      drawDiamond(g, this.layout.lingShanX - 18, last.y, 4, 0xc19a55, 0.7);
    }
  }

  // -------------------------------------------------------------------------
  // 固定题头 · 底栏 · 滚动条
  // -------------------------------------------------------------------------

  private buildHeader(): void {
    const litCount = getLitCountV3(this.save);

    const band = this.add.graphics();
    band.fillStyle(0x0a1c2e, 1);
    band.fillRect(0, 0, GAME_WIDTH, VIEW_TOP);
    band.fillStyle(0x173a4f, 0.5);
    band.fillRect(0, VIEW_TOP - 22, GAME_WIDTH, 22);
    band.fillStyle(0xf0c878, 0.86);
    band.fillRect(0, VIEW_TOP - 1.6, GAME_WIDTH, 1.6);
    band.fillStyle(0xf0c878, 0.24);
    band.fillRect(0, VIEW_TOP + 3, GAME_WIDTH, 1);
    for (let i = 0; i < 26; i += 1) {
      const x = 40 + ((i * 47) % 1200);
      const y = 10 + ((i * 31) % 68);
      band.fillStyle(0xffe4ac, 0.15);
      band.fillCircle(x, y, 1);
    }

    this.backButton = createButton(this, {
      x: 90,
      y: 46,
      width: 128,
      height: 42,
      label: '返回山门',
      variant: 'ghost',
      fontSize: 20,
      plain: true,
      onClick: () => this.goMenu(),
    });

    this.add
      .text(GAME_WIDTH / 2, 28, spaced('西行舆图'), {
        fontFamily: FONTS.title,
        fontSize: '34px',
        fontStyle: 'bold',
        color: '#ffe2a0',
      })
      .setOrigin(0.5)
      .setShadow(0, 3, 'rgba(0, 0, 0, 0.65)', 7);

    this.add
      .text(1220, 28, `已点亮 ${litCount} / ${TOTAL_LEVELS}`, {
        fontFamily: FONTS.body,
        fontSize: '18px',
        fontStyle: 'bold',
        color: '#f0dcae',
      })
      .setOrigin(1, 0.5);

    // 八程进度珠（一程一珠：全亮实心、部分空心、未达淡墨）
    const pips = this.add.graphics();
    pips.lineStyle(1, 0xd4a017, 0.25);
    pips.beginPath();
    pips.moveTo(500, 68);
    pips.lineTo(780, 68);
    pips.strokePath();
    this.layout.groups.forEach((group, index) => {
      const x = 500 + index * 40;
      let litCountInGroup = 0;
      for (let nan = group.from; nan <= group.to; nan += 1) {
        if (isLevelClearedV3(this.save, nan)) litCountInGroup += 1;
      }
      if (litCountInGroup >= group.to - group.from + 1) {
        drawDiamond(pips, x, 68, 8, 0xffd76b, 0.24);
        drawDiamond(pips, x, 68, 5.2, 0xffd76b, 0.98);
      } else if (litCountInGroup > 0) {
        drawLineDiamond(pips, x, 68, 5, 0xffd76b, 0.9, 1.7);
      } else {
        drawLineDiamond(pips, x, 68, 4.5, 0xd8bf88, 0.32, 1.4);
      }
    });

    this.add
      .text(310, 68, '自长安启程 · 历八十一难 · 抵灵山取经', {
        fontFamily: FONTS.body,
        fontSize: '15px',
        color: '#e7d4ab',
      })
      .setOrigin(0.5)
      .setAlpha(0.86);

    // 回到当前难：定位顺序前沿
    this.locateButton = createButton(this, {
      x: 1165,
      y: 66,
      width: 170,
      height: 40,
      label: '回到当前难',
      variant: 'ghost',
      fontSize: 16,
      plain: true,
      onClick: () => this.locateCurrent(),
    });
  }

  private buildFooter(): void {
    const g = this.add.graphics();
    g.fillStyle(0x0a1a2b, 1);
    g.fillRect(0, VIEW_BOTTOM, GAME_WIDTH, LAYOUT.mapFooterHeight);
    g.fillStyle(0xf0c878, 0.78);
    g.fillRect(0, VIEW_BOTTOM, GAME_WIDTH, 1.6);
    g.fillStyle(0xf0c878, 0.18);
    g.fillRect(0, VIEW_BOTTOM + 5, GAME_WIDTH, 1);

    this.add
      .text(170, 688, '拖拽 / 滚轮 / 方向键 · 纵览八十一难', {
        fontFamily: FONTS.body,
        fontSize: '14px',
        color: '#d7c49e',
      })
      .setOrigin(0.5)
      .setAlpha(0.85);

    // 八十一难全部点亮且终章已读后：可从舆图重看终章。
    if (getLitCountV3(this.save) >= TOTAL_LEVELS && !shouldShowFinaleV3(this.save)) {
      this.finaleReviewButton = createButton(this, {
        x: 1160,
        y: 672,
        width: 180,
        height: 40,
        label: '终章回顾',
        variant: 'ghost',
        fontSize: 16,
        plain: true,
        onClick: () => this.showFinaleCard(true),
      });
      return;
    }

    // 图例（终章回顾按钮出现时让位）
    const legend: Array<{ x: number; label: string; kind: 'open' | 'lit' | 'perfect' | 'progress' }> = [
      { x: 962, label: '可挑战', kind: 'open' },
      { x: 1026, label: '已点亮', kind: 'lit' },
      { x: 1090, label: '圆满', kind: 'perfect' },
      { x: 1138, label: '未解锁', kind: 'progress' },
    ];
    for (const item of legend) {
      if (item.kind === 'open') {
        g.fillStyle(0xfff7e6, 1);
        g.fillCircle(item.x, 688, 7);
        g.lineStyle(2, 0xc44343, 1);
        g.strokeCircle(item.x, 688, 7);
      } else if (item.kind === 'lit') {
        g.fillStyle(0xffd76b, 0.25);
        g.fillCircle(item.x, 688, 10);
        g.fillStyle(0xb32337, 1);
        g.fillCircle(item.x, 688, 7);
        g.lineStyle(2, 0xf3cb76, 1);
        g.strokeCircle(item.x, 688, 7);
      } else if (item.kind === 'perfect') {
        g.fillStyle(0xffd76b, 0.3);
        g.fillCircle(item.x, 688, 10);
        g.fillStyle(0xb32337, 1);
        g.fillCircle(item.x, 688, 7);
        g.lineStyle(2, 0xf3cb76, 1);
        g.strokeCircle(item.x, 688, 7);
        drawDiamond(g, item.x, 675, 3, 0xffd76b, 0.95);
      } else {
        g.fillStyle(0xe4d4b5, 0.95);
        g.fillCircle(item.x, 688, 7);
        g.lineStyle(1.8, 0xb49c78, 0.95);
        g.strokeCircle(item.x, 688, 7);
      }
      this.add
        .text(item.x + 13, 688, item.label, {
          fontFamily: FONTS.body,
          fontSize: '12px',
          color: '#efe0bd',
        })
        .setOrigin(0, 0.5)
        .setAlpha(0.92);
    }
  }

  private buildScrollBar(): void {
    this.scrollBar = this.add.graphics();
    this.drawScrollBar();
  }

  private drawScrollBar(): void {
    const g = this.scrollBar;
    if (!g) return;
    g.clear();
    if (this.layout.maxScrollX <= 0) return;
    const trackLeft = 340;
    const trackRight = 940;
    const trackWidth = trackRight - trackLeft;
    const y = 688;
    const thumbWidth = Math.max(80, (GAME_WIDTH / this.layout.contentWidth) * trackWidth);
    const progress = this.layout.maxScrollX > 0 ? this.scrollX / this.layout.maxScrollX : 0;
    const thumbLeft = trackLeft + progress * (trackWidth - thumbWidth);
    g.fillStyle(0x6e512b, 0.16);
    g.fillRoundedRect(trackLeft - 2, y - 2, trackWidth + 4, 4, 2);
    g.fillStyle(0x8f6a34, 0.2);
    g.fillRoundedRect(trackLeft - 3, y - 3, trackWidth + 6, 6, 3);
    g.fillStyle(0xd4a017, 0.78);
    g.fillRoundedRect(thumbLeft, y - 3, thumbWidth, 6, 3);
    g.fillStyle(0xffe7ad, 0.55);
    g.fillRoundedRect(thumbLeft + 4, y - 1.5, Math.min(24, thumbWidth - 8), 3, 1.5);
  }

  // -------------------------------------------------------------------------
  // 指针 / 滚轮 / 键盘
  // -------------------------------------------------------------------------

  private setupInput(): void {
    this.input.on('pointerdown', this.handlePointerDown, this);
    this.input.on('pointermove', this.handlePointerMove, this);
    this.input.on('pointerup', this.handlePointerUp, this);
    this.input.on('pointerupoutside', this.handlePointerUpOutside, this);
    this.input.on('wheel', this.handleWheel, this);
    this.input.keyboard?.on('keydown', this.handleKeyDown, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.off('pointerdown', this.handlePointerDown, this);
      this.input.off('pointermove', this.handlePointerMove, this);
      this.input.off('pointerup', this.handlePointerUp, this);
      this.input.off('pointerupoutside', this.handlePointerUpOutside, this);
      this.input.off('wheel', this.handleWheel, this);
      this.input.keyboard?.off('keydown', this.handleKeyDown, this);
      this.maskShape?.destroy();
      this.game.canvas.style.cursor = 'default';
    });
  }

  private isInsideViewport(x: number, y: number): boolean {
    return x >= 0 && x <= GAME_WIDTH && y >= VIEW_TOP && y <= VIEW_BOTTOM;
  }

  private isInsideModalPanel(x: number, y: number): boolean {
    const p = MODAL.panel;
    return x >= p.x && x <= p.x + p.width && y >= p.y && y <= p.y + p.height;
  }

  private setCanvasCursor(cursor: string): void {
    this.game.canvas.style.cursor = cursor;
  }

  private findNodeAt(px: number, py: number): NodeView | null {
    for (let index = this.nodeViews.length - 1; index >= 0; index -= 1) {
      const view = this.nodeViews[index]!;
      const sx = view.layout.x - this.scrollX;
      const sy = VIEW_TOP + view.layout.y;
      const dx = px - sx;
      const dy = py - sy;
      const r = view.unlocked ? NODE_RADIUS : LOCKED_RADIUS;
      if (dx * dx + dy * dy <= (r + 13) * (r + 13)) return view;
      const labelHalf = view.unlocked ? 54 : 44;
      if (Math.abs(dx) <= labelHalf && dy >= r - 6 && dy <= r + 46) return view;
    }
    return null;
  }

  private setHovered(node: NodeView | null): void {
    const next = node && node.unlocked ? node.layout.nan : null;
    if (this.hoveredNan === next) {
      if (this.drag && !this.drag.moved) this.setCanvasCursor('grabbing');
      else if (this.modalUi) this.setCanvasCursor('default');
      else if (next !== null) this.setCanvasCursor('pointer');
      else this.setCanvasCursor('grab');
      return;
    }
    if (this.hoveredNan !== null) {
      const previous = this.nodeViewById.get(this.hoveredNan);
      if (previous) this.paintNode(previous, false);
    }
    this.hoveredNan = next;
    if (next !== null) {
      const current = this.nodeViewById.get(next);
      if (current) this.paintNode(current, true);
    }
    if (this.modalUi) this.setCanvasCursor('default');
    else if (next !== null) this.setCanvasCursor('pointer');
    else this.setCanvasCursor('grab');
  }

  private handlePointerDown(pointer: Phaser.Input.Pointer): void {
    if (this.transitioning) return;
    if (this.briefUi || this.finaleUi) return;
    if (this.modalUi) {
      this.pointerStartedInModal = true;
      return;
    }
    this.pointerStartedInModal = false;
    if (pointer.button === 2) return;
    if (!this.isInsideViewport(pointer.x, pointer.y)) return;
    this.drag = {
      pointerId: pointer.id,
      startX: pointer.x,
      startScroll: this.scrollX,
      moved: false,
    };
    this.setCanvasCursor('grabbing');
  }

  private handlePointerMove(pointer: Phaser.Input.Pointer): void {
    if (this.transitioning) return;
    if (this.briefUi || this.finaleUi) return;
    if (this.drag && this.drag.pointerId === pointer.id) {
      const deltaX = pointer.x - this.drag.startX;
      if (!this.drag.moved && Math.abs(deltaX) > DRAG_THRESHOLD) {
        this.drag.moved = true;
        if (this.hoveredNan !== null) {
          const previous = this.nodeViewById.get(this.hoveredNan);
          if (previous) this.paintNode(previous, false);
          this.hoveredNan = null;
        }
        this.setCanvasCursor('grabbing');
      }
      if (this.drag.moved) this.setScroll(this.drag.startScroll - deltaX);
      return;
    }
    if (this.modalUi) return;
    if (!this.isInsideViewport(pointer.x, pointer.y)) {
      this.setHovered(null);
      this.setCanvasCursor('default');
      return;
    }
    this.setHovered(this.findNodeAt(pointer.x, pointer.y));
  }

  private handlePointerUp(pointer: Phaser.Input.Pointer): void {
    if (this.briefUi || this.finaleUi) {
      this.pointerStartedInModal = false;
      this.drag = null;
      return;
    }
    if (this.pointerStartedInModal) {
      this.pointerStartedInModal = false;
      this.drag = null;
      return;
    }
    const drag = this.drag;
    if (!drag || drag.pointerId !== pointer.id) {
      this.drag = null;
      return;
    }
    this.drag = null;
    const inside = this.isInsideViewport(pointer.x, pointer.y);
    if (!drag.moved && inside) {
      this.handleMapClick(pointer.x, pointer.y);
    }
    this.setCanvasCursor(this.modalUi ? 'default' : inside ? 'grab' : 'default');
  }

  private handlePointerUpOutside(pointer: Phaser.Input.Pointer): void {
    if (this.briefUi || this.finaleUi) {
      this.drag = null;
      return;
    }
    if (this.pointerStartedInModal) {
      this.pointerStartedInModal = false;
      this.drag = null;
      return;
    }
    if (this.drag && this.drag.pointerId === pointer.id) {
      this.drag = null;
      this.setCanvasCursor('default');
    }
  }

  private handleWheel(
    pointer: Phaser.Input.Pointer,
    _currentlyOver: Phaser.GameObjects.GameObject[],
    deltaX: number,
    deltaY: number,
    _deltaZ: number,
  ): void {
    if (this.transitioning || this.modalUi || this.briefUi || this.finaleUi) return;
    if (!this.isInsideViewport(pointer.x, pointer.y)) return;
    const delta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
    this.setScroll(this.scrollX + delta * 0.82);
  }

  private handleMapClick(px: number, py: number): void {
    if (this.modalUi || this.transitioning) return;
    const node = this.findNodeAt(px, py);
    if (!node) return;
    if (node.unlocked) {
      this.openNode(node.layout.nan);
    } else {
      this.setHovered(null);
      this.setCanvasCursor('default');
      showToast(this, '先通过上一难，方可解锁此难', { y: TOAST_Y, duration: 1900 });
    }
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.transitioning || event.repeat) return;
    if (this.finaleUi) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeFinaleCard();
      }
      return;
    }
    if (this.briefUi) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeBrief();
      }
      return;
    }
    if (this.modalUi) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeModal();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        this.startBattle();
        return;
      }
      const index = ['1', '2', '3'].indexOf(event.key);
      if (index >= 0) {
        event.preventDefault();
        this.selectDifficulty(DIFFICULTY_ORDER[index]!);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.goMenu();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.setScroll(this.scrollX - 120);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.setScroll(this.scrollX + 120);
    } else if (event.key === 'PageUp') {
      event.preventDefault();
      this.setScroll(this.scrollX - GAME_WIDTH * 0.8);
    } else if (event.key === 'PageDown') {
      event.preventDefault();
      this.setScroll(this.scrollX + GAME_WIDTH * 0.8);
    } else if (event.key === 'Home') {
      event.preventDefault();
      this.setScroll(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      this.setScroll(this.layout.maxScrollX);
    }
  }

  private setScroll(next: number): void {
    const clamped = Phaser.Math.Clamp(next, 0, this.layout.maxScrollX);
    this.scrollX = clamped;
    if (this.content) this.content.x = -clamped;
    this.applyViewportCulling();
    this.drawScrollBar();
    if (this.hoveredNan !== null) {
      const current = this.nodeViewById.get(this.hoveredNan);
      if (current) {
        const sx = current.layout.x - this.scrollX;
        if (sx < 0 || sx > GAME_WIDTH) this.setHovered(null);
      }
    }
    if (!this.modalUi) this.updateDebugMap();
  }

  /** 视口裁剪：只对当前视口及相邻缓冲区内的节点做渲染与补间，滚出视口暂停无意义动画。 */
  private applyViewportCulling(): void {
    const buffer = 200;
    for (const view of this.nodeViews) {
      const sx = view.layout.x - this.scrollX;
      const visible = sx > -buffer && sx < GAME_WIDTH + buffer;
      if (view.container.visible !== visible) {
        view.container.setVisible(visible);
        if (view.pulseTween) {
          if (visible) view.pulseTween.resume();
          else view.pulseTween.pause();
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 难度选择弹层
  // -------------------------------------------------------------------------

  private openDifficultyModal(nan: number): void {
    if (this.modalUi || this.transitioning) return;
    const bank = runtime.bank;
    const store = runtime.saveStore;
    if (!bank || !store) return;
    const level = bank.getLevel(nan);
    if (!level) return;
    this.save = store.loadV3();
    if (nan > this.save.unlockedNan) {
      showToast(this, '先通过上一难，方可解锁此难', { y: TOAST_Y, duration: 1700 });
      this.updateDebugMap();
      return;
    }
    const cleared = getClearedDifficultiesV3(this.save, nan);
    this.modalSelected = DIFFICULTY_ORDER.find((difficulty) => !cleared.includes(difficulty)) ?? '基础';
    if (this.hoveredNan !== null) {
      const previous = this.nodeViewById.get(this.hoveredNan);
      if (previous) this.paintNode(previous, false);
    }
    this.hoveredNan = null;
    this.modalNan = nan;
    this.buildModal(level);
    this.setCanvasCursor('default');
    this.updateDebugMap();
  }

  private buildModal(level: LevelInfo): void {
    const root = this.add.container(0, 0).setDepth(300).setAlpha(0);

    const scrim = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040b13, 0.78)
      .setInteractive();
    root.add(scrim);
    scrim.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (this.modalUi && !this.isInsideModalPanel(pointer.x, pointer.y)) this.closeModal();
    });

    const p = MODAL.panel;
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      fill: 0x0b1d30,
      fillAlpha: 0.985,
      border: COLORS.gold,
      borderAlpha: 0.92,
      borderWidth: 2.2,
      radius: 26,
      shadow: true,
      shadowAlpha: 0.55,
      innerBorder: true,
      innerBorderAlpha: 0.38,
      innerInset: 10,
      corners: true,
      cornerLength: 24,
    });
    drawDiamond(panelG, 640, p.y, 8, 0x0b1d30, 1);
    drawDiamond(panelG, 640, p.y, 6, COLORS.goldBright, 0.95);
    drawLineDiamond(panelG, 640, p.y, 12, COLORS.gold, 0.6, 1.4);
    root.add(panelG);

    const tag = level.tag ? ` · ${level.tag}` : '';
    root.add(
      this.add
        .text(640, 132, `第 ${pad2(level.id)} 难${tag}`, {
          fontFamily: FONTS.body,
          fontSize: '17px',
          fontStyle: 'bold',
          color: '#eacb89',
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(640, 170, level.name, {
          fontFamily: FONTS.title,
          fontSize: '36px',
          fontStyle: 'bold',
          color: '#fdf0cf',
        })
        .setOrigin(0.5)
        .setShadow(0, 4, 'rgba(0, 0, 0, 0.55)', 8),
    );
    const dividerG = this.add.graphics();
    drawDivider(dividerG, 250, 1030, 212, COLORS.gold, 0.38);
    root.add(dividerG);

    // 三档难度卡片（横排）
    const cards: Phaser.GameObjects.Graphics[] = [];
    const cleared = getClearedDifficultiesV3(this.save, level.id);
    DIFFICULTY_ORDER.forEach((difficulty, index) => {
      const rect = MODAL.cards[index]!;
      const meta = DIFFICULTY_META[difficulty];
      const g = this.add.graphics();
      cards.push(g);
      root.add(g);

      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      const isCleared = cleared.includes(difficulty);
      const stars = this.save.bestEval[String(level.id)]?.[difficulty] ?? null;
      const mult = COMBAT_RULES.difficultyMultipliers[difficulty];

      root.add(
        this.add
          .text(cx, rect.y + 52, meta.glyph, {
            fontFamily: FONTS.title,
            fontSize: '26px',
            fontStyle: 'bold',
            color: difficulty === '困难' ? '#2a1b08' : '#fff4dd',
          })
          .setOrigin(0.5),
      );
      root.add(
        this.add
          .text(cx, rect.y + 102, difficulty, {
            fontFamily: FONTS.title,
            fontSize: '27px',
            fontStyle: 'bold',
            color: '#f8e9c6',
          })
          .setOrigin(0.5),
      );
      root.add(
        this.add
          .text(cx, rect.y + 134, `敌方强度 ×${mult.toFixed(1)}`, {
            fontFamily: FONTS.body,
            fontSize: '16px',
            color: '#b9c9d5',
          })
          .setOrigin(0.5),
      );
      root.add(
        this.add
          .text(cx, rect.y + 160, '每行动 1 题', {
            fontFamily: FONTS.title,
            fontSize: '15px',
            fontStyle: 'bold',
            color: '#f5dfa8',
          })
          .setOrigin(0.5),
      );
      root.add(
        this.add
          .text(cx, rect.y + 194, isCleared ? `${stars ?? 3}★ 最佳` : '未通关', {
            fontFamily: FONTS.body,
            fontSize: '16px',
            color: isCleared ? '#78d0b2' : '#91a3b3',
          })
          .setOrigin(0.5),
      );

      const zone = this.add
        .zone(cx, cy, rect.width, rect.height)
        .setOrigin(0.5)
        .setInteractive({ useHandCursor: true });
      root.add(zone);
      zone.on('pointerover', () => {
        if (!this.modalUi) return;
        this.modalUi.cardHover = index;
        this.paintCards();
      });
      zone.on('pointerout', () => {
        if (!this.modalUi) return;
        this.modalUi.cardHover = null;
        this.paintCards();
      });
      zone.on('pointerup', () => this.selectDifficulty(difficulty));
    });

    root.add(
      this.add
        .text(640, 602, '三档同难 · 胜利按评价记录 1–5 星 · 失败零写入', {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: '#c8b78f',
        })
        .setOrigin(0.5)
        .setAlpha(0.9),
    );

    const start = createButton(this, {
      x: MODAL.start.x,
      y: MODAL.start.y,
      width: MODAL.start.width,
      height: MODAL.start.height,
      label: '开始战斗',
      variant: 'primary',
      fontSize: 24,
      parent: root,
      onClick: () => this.startBattle(),
    });
    const back = createButton(this, {
      x: MODAL.back.x,
      y: MODAL.back.y,
      width: MODAL.back.width,
      height: MODAL.back.height,
      label: '返回舆图',
      variant: 'ghost',
      fontSize: 19,
      plain: true,
      parent: root,
      onClick: () => this.closeModal(),
    });
    const viewBrief = createButton(this, {
      x: MODAL.brief.x,
      y: MODAL.brief.y,
      width: MODAL.brief.width,
      height: MODAL.brief.height,
      label: '查看劫难',
      variant: 'ghost',
      fontSize: 17,
      plain: true,
      parent: root,
      onClick: () => this.openBrief(level.id, true),
    });
    const close = createButton(this, {
      x: 1098,
      y: 122,
      width: 36,
      height: 36,
      label: '✕',
      variant: 'ghost',
      fontFamily: FONTS.body,
      fontSize: 18,
      plain: true,
      parent: root,
      onClick: () => this.closeModal(),
    });
    root.add(viewBrief.container);
    this.modalUi = { root, cards, cardHover: null, start, back, viewBrief, close, level };
    this.paintCards();

    this.tweens.add({ targets: root, alpha: 1, duration: 170, ease: 'Sine.easeOut' });
  }

  private paintCards(): void {
    const ui = this.modalUi;
    if (!ui) return;
    DIFFICULTY_ORDER.forEach((difficulty, index) => {
      const g = ui.cards[index]!;
      const rect = MODAL.cards[index]!;
      const meta = DIFFICULTY_META[difficulty];
      const selected = this.modalSelected === difficulty;
      const hovered = ui.cardHover === index;
      const x = rect.x;
      const y = rect.y;
      const w = rect.width;
      const h = rect.height;
      g.clear();
      if (selected) {
        g.fillStyle(0xd4a017, 0.16);
        g.fillRoundedRect(x - 3, y - 3, w + 6, h + 6, 21);
      }
      g.fillStyle(0x000000, 0.28);
      g.fillRoundedRect(x, y + 5, w, h, 18);
      g.fillStyle(selected ? 0x173b50 : hovered ? 0x153248 : 0x10273b, 1);
      g.fillRoundedRect(x, y, w, h, 18);
      g.lineStyle(
        selected ? 2.6 : 1.5,
        selected ? 0xffd76b : 0xd4a017,
        selected ? 1 : hovered ? 0.8 : 0.38,
      );
      g.strokeRoundedRect(x, y, w, h, 18);
      if (selected) {
        g.lineStyle(1, 0xffe6a6, 0.36);
        g.strokeRoundedRect(x + 6, y + 6, w - 12, h - 12, 13);
        drawCornerBrackets(g, x + 10, y + 10, w - 20, h - 20, 0xffe3a0, 0.8, 15);
      }
      // 左侧难度色条
      g.fillStyle(meta.accent, selected ? 1 : 0.72);
      g.fillRoundedRect(x + 14, y + 24, 4, h - 48, 2);
      // 顶部圆形印记
      const iconX = x + w / 2;
      const iconY = y + 52;
      g.fillStyle(0x000000, 0.3);
      g.fillCircle(iconX, iconY + 3, 30);
      g.fillStyle(meta.accent, selected ? 1 : 0.86);
      g.fillCircle(iconX, iconY, 28);
      g.lineStyle(2, selected ? 0xffe6a6 : 0xd4a017, selected ? 0.95 : 0.5);
      g.strokeCircle(iconX, iconY, 28);
      g.lineStyle(1, 0x0b1d30, 0.2);
      g.strokeCircle(iconX, iconY, 22);
      if (selected) {
        g.fillStyle(0xffd76b, 1);
        g.fillCircle(x + w - 24, y + 24, 10);
        g.lineStyle(2.2, 0x1d2b35, 1);
        g.beginPath();
        g.moveTo(x + w - 29, y + 24);
        g.lineTo(x + w - 25.5, y + 28);
        g.lineTo(x + w - 19, y + 20.5);
        g.strokePath();
      }
    });
  }

  private selectDifficulty(difficulty: Difficulty): void {
    if (!this.modalUi || this.modalSelected === difficulty) return;
    this.modalSelected = difficulty;
    this.paintCards();
    this.updateDebugMap();
  }

  private closeModal(): void {
    if (!this.modalUi) return;
    const root = this.modalUi.root;
    this.modalUi = null;
    this.modalNan = null;
    root.destroy(true);
    this.setCanvasCursor('grab');
    this.updateDebugMap();
  }

  private startBattle(): void {
    if (this.transitioning || !this.modalUi || this.modalNan === null) return;
    this.transitioning = true;
    const data: CombatData = { nan: this.modalNan, difficulty: this.modalSelected };
    this.scene.start('CombatScene', data);
  }

  // -------------------------------------------------------------------------
  // 劫难简报（剧情卡）· 终章卡 · 回到当前难
  // -------------------------------------------------------------------------

  /** 点击已解锁节点：本会话首次进入先展示劫难简报（内存去重、不写档），之后直接进难度弹层。 */
  private openNode(nan: number): void {
    if (sessionBriefSeen.has(nan)) {
      this.openDifficultyModal(nan);
      return;
    }
    sessionBriefSeen.add(nan);
    this.openBrief(nan, false);
  }

  /** 敌方数量展示（与 CombatScene 共用 enemies 配置口径，仅展示不参与逻辑）。 */
  private foeCount(nan: number): number {
    return enemyCountForNan(nan);
  }

  private openBrief(nan: number, fromModal: boolean): void {
    if (this.briefUi || this.transitioning) return;
    audio.playBgm('brief');
    const bank = runtime.bank;
    if (!bank) return;
    const level = bank.getLevel(nan);
    if (!level) return;
    const node = this.nodeViewById.get(nan);
    const group = node ? this.layout.groups[node.layout.groupIndex] : undefined;

    const root = this.add.container(0, 0).setDepth(420).setAlpha(0);
    const scrim = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040b13, 0.8)
      .setInteractive();
    root.add(scrim);

    const p = BRIEF.panel;
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      fill: 0x0b1d30,
      fillAlpha: 0.985,
      border: COLORS.gold,
      borderAlpha: 0.92,
      borderWidth: 2.2,
      radius: 26,
      shadow: true,
      shadowAlpha: 0.55,
      innerBorder: true,
      innerBorderAlpha: 0.38,
      innerInset: 10,
      corners: true,
      cornerLength: 24,
    });
    drawDiamond(panelG, 640, p.y, 8, 0x0b1d30, 1);
    drawDiamond(panelG, 640, p.y, 6, COLORS.goldBright, 0.95);
    root.add(panelG);

    root.add(
      this.add
        .text(640, 152, spaced('劫 难 简 报', ' '), {
          fontFamily: FONTS.title,
          fontSize: '22px',
          fontStyle: 'bold',
          color: '#eacb89',
        })
        .setOrigin(0.5),
    );

    const cast = getLevelCast(nan, level.characters);
    const names = cast.cast.slice(0, 2);
    const urls = portraitUrlsForNames(names, 2);

    // 左：人物立绘（1–2 张）+ 名牌；缺失回退命名剪影
    this.paintBriefCast(root, nan, names, urls);
    // 其他人物（题库行文中已补齐立绘、但不在出场表 cast 中的角色，最多 4 人）：小立绘行
    this.paintBriefExtraCast(root, nan, getLevelExtraCast(nan, level.characters, 5));

    // 右：关卡名 / 程引言 / 摘要 / 同行人物 / 知识标签 / 敌方预告 / 三档题量
    const x0 = BRIEF.textLeft;
    root.add(
      this.add
        .text(x0, 186, level.name, {
          fontFamily: FONTS.title,
          fontSize: '30px',
          fontStyle: 'bold',
          color: '#fdf0cf',
        })
        .setOrigin(0, 0.5)
        .setShadow(0, 3, 'rgba(0, 0, 0, 0.55)', 6),
    );
    root.add(
      this.add
        .text(
          x0,
          226,
          group ? `${group.ordinal} · ${group.title} · 第 ${pad2(nan)} 难` : `第 ${pad2(nan)} 难`,
          {
            fontFamily: FONTS.body,
            fontSize: '16px',
            color: '#b9c9d5',
          },
        )
        .setOrigin(0, 0.5),
    );
    if (level.summary) {
      const summaryLines = this.clipLines(
        wrapTextByWidth(level.summary, BRIEF.textWidth, { fontFamily: FONTS.body, fontSize: 17 }),
        3,
      );
      root.add(
        this.add
          .text(x0, 258, summaryLines.join('\n'), {
            fontFamily: FONTS.body,
            fontSize: '17px',
            color: '#c6d4de',
            lineSpacing: 6,
          })
          .setOrigin(0, 0),
      );
    }
    const castText = cast.cast.length > 0 ? `同行人物 · ${cast.cast.join(' / ')}` : '同行人物 · 无记录';
    const castFontSize = 16;
    const castLines = this.clipLines(
      wrapTextByWidth(castText, BRIEF.textWidth, { fontFamily: FONTS.body, fontSize: castFontSize }),
      2,
    );
    root.add(
      this.add
        .text(x0, 356, castLines.join('\n'), {
          fontFamily: FONTS.body,
          fontSize: `${castFontSize}px`,
          color: '#e7d4ab',
          lineSpacing: 4,
        })
        .setOrigin(0, 0)
        .setAlpha(0.9),
    );
    root.add(
      this.add
        .text(x0, 424, level.tag ? `知识标签 · ${level.tag}` : '知识标签 · 无', {
          fontFamily: FONTS.body,
          fontSize: '15px',
          color: '#c8b78f',
        })
        .setOrigin(0, 0.5),
    );
    // 敌方以 enemies.json 为准（战斗同一口径：第 1 难心魔、第 7 难老虎、第 61/62 难白象精/大鹏等）
    const foeName = getEnemyConfig(nan)?.foe ?? cast.foe ?? cast.cast[0] ?? '劫主';
    root.add(
      this.add
        .text(x0, 452, `本关遭遇 · ${foeName} ×${this.foeCount(nan)}`, {
          fontFamily: FONTS.title,
          fontSize: '18px',
          fontStyle: 'bold',
          color: CSS.dangerSoft,
        })
        .setOrigin(0, 0.5),
    );
    root.add(
      this.add
        .text(
          x0,
          482,
          '三档敌方强度 ×1.0 / ×1.4 / ×2.0 · 每次行动以 1 题判定',
          {
            fontFamily: FONTS.body,
            fontSize: '15px',
            color: '#9fb2c0',
          },
        )
        .setOrigin(0, 0.5),
    );

    const primaryLabel = fromModal ? '返回难度选择' : '开始选关';
    const start = createButton(this, {
      x: 770,
      y: 545,
      width: 220,
      height: 52,
      label: primaryLabel,
      variant: 'primary',
      fontSize: 21,
      parent: root,
      onClick: () => {
        const wasFromModal = this.briefUi?.fromModal === true;
        this.closeBrief();
        if (wasFromModal) return;
        this.openDifficultyModal(nan);
      },
    });
    const skip = createButton(this, {
      x: 1020,
      y: 545,
      width: 120,
      height: 52,
      label: '跳过',
      variant: 'ghost',
      fontSize: 18,
      plain: true,
      parent: root,
      onClick: () => {
        const wasFromModal = this.briefUi?.fromModal === true;
        this.closeBrief();
        if (wasFromModal) return;
        this.openDifficultyModal(nan);
      },
    });
    root.add(start.container);
    root.add(skip.container);

    this.briefUi = { root, nan, fromModal };
    this.briefButtons = { start, skip };
    this.tweens.add({ targets: root, alpha: 1, duration: 170, ease: 'Sine.easeOut' });
    this.updateDebugMap();
  }

  /** 简报左栏：剪影占位先行，立绘按需加载成功后覆盖（键按难号+序号隔离，避免跨关串图）。 */
  private paintBriefCast(
    root: Phaser.GameObjects.Container,
    nan: number,
    names: string[],
    urls: string[],
  ): void {
    const xs = names.length >= 2 ? [300, 470] : [385];
    names.slice(0, 2).forEach((name, index) => {
      const x = xs[index] ?? 385;
      const g = this.add.graphics();
      g.fillStyle(0x123049, 0.9);
      g.fillRoundedRect(x - 62, 262, 124, 158, 12);
      g.lineStyle(1.5, 0xd4a017, 0.6);
      g.strokeRoundedRect(x - 62, 262, 124, 158, 12);
      g.fillStyle(0x274a66, 1);
      g.fillCircle(x, 300, 22);
      g.fillRoundedRect(x - 34, 318, 68, 86, 14);
      root.add(g);
      root.add(
        this.add
          .text(x, 448, name, {
            fontFamily: FONTS.title,
            fontSize: '17px',
            fontStyle: 'bold',
            color: '#f3d79d',
          })
          .setOrigin(0.5),
      );
    });
    const entries = urls.map((url, index) => ({ key: `brief-portrait-${nan}-${index}`, path: url }));
    if (entries.length === 0) return;
    void loadAssetsWithFallback(this, entries).then((loaded) => {
      if (!this.sys.isActive() || !this.briefUi || this.briefUi.root !== root) return;
      urls.slice(0, 2).forEach((_url, index) => {
        const key = entries[index]?.key;
        if (!key || !loaded.has(key)) return;
        const x = xs[index] ?? 385;
        const image = this.add.image(x, 420, key).setOrigin(0.5, 1);
        const scale = Math.min(140 / (image.width || 1), 160 / (image.height || 1), 1);
        image.setScale(scale);
        root.add(image);
      });
    });
  }

  private closeBrief(): void {
    if (!this.briefUi) return;
    const root = this.briefUi.root;
    this.briefUi = null;
    this.briefButtons = null;
    root.destroy(true);
    audio.playBgm('map');
    this.updateDebugMap();
  }

  /** 简报左栏下方「其他人物」小立绘行（cast 第 3 位起，最多 4 人；素材缺失回退首字牌）。 */
  private paintBriefExtraCast(root: Phaser.GameObjects.Container, nan: number, names: string[]): void {
    if (names.length === 0) return;
    root.add(
      this.add
        .text(190, 468, `其他人物 · ${names.length} 位`, {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: '#c8b88f',
        })
        .setOrigin(0, 0.5),
    );
    const entries: { key: string; path: string }[] = [];
    names.forEach((name, j) => {
      const cx = 202 + j * 78;
      const url = portraitUrlsForNames([name], 1)[0];
      if (url) entries.push({ key: `brief-x-${nan}-${j}`, path: url });
      root.add(
        this.add
          .text(cx, 552, name, {
            fontFamily: FONTS.body,
            fontSize: '11px',
            color: '#e7d4ab',
          })
          .setOrigin(0.5, 0.5),
      );
    });
    if (entries.length === 0) return;
    void loadAssetsWithFallback(this, entries).then((loaded) => {
      if (!this.sys.isActive() || !this.briefUi || this.briefUi.root !== root) return;
      names.forEach((_name, j) => {
        const key = `brief-x-${nan}-${j}`;
        if (!loaded.has(key)) return;
        const image = this.add.image(202 + j * 78, 542, key).setOrigin(0.5, 1);
        const scale = Math.min(56 / (image.width || 1), 68 / (image.height || 1), 0.9);
        image.setScale(scale);
        root.add(image);
      });
    });
  }

  /** 回到当前难：定位顺序前沿（满 81 难定位第 81 难）。 */
  private locateCurrent(): void {
    const nan = getRecommendedNanV3(this.save);
    const view = this.nodeViewById.get(nan);
    if (!view) return;
    this.setScroll(view.layout.x - GAME_WIDTH / 2);
  }

  /** 终章卡：首次展示写 finaleSeen=true（写失败不假装已读，下次进入仍会展示）；回顾不再写档。 */
  private showFinaleCard(review: boolean): void {
    if (this.finaleUi || this.transitioning) return;
    if (!review && !shouldShowFinaleV3(this.save)) return;
    audio.playBgm('finale');
    audio.playSfx('sys-finale-bell');
    const litCount = getLitCountV3(this.save);
    const perfectCount = this.save.perfect.length;
    const title = getTitleV3(this.save);

    const root = this.add.container(0, 0).setDepth(500).setAlpha(0);
    const scrim = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x030b13, 0.88)
      .setInteractive();
    root.add(scrim);
    const p = { x: 340, y: 150, width: 600, height: 420 };
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      fill: 0x0b1d30,
      fillAlpha: 0.985,
      border: COLORS.gold,
      borderAlpha: 0.95,
      borderWidth: 2.4,
      radius: 26,
      shadow: true,
      shadowAlpha: 0.6,
      corners: true,
      cornerLength: 24,
    });
    drawDiamond(panelG, 640, p.y, 8, 0x0b1d30, 1);
    drawDiamond(panelG, 640, p.y, 6, COLORS.goldBright, 0.95);
    root.add(panelG);

    root.add(
      this.add
        .text(640, 210, spaced('八十一难圆满'), {
          fontFamily: FONTS.title,
          fontSize: '44px',
          fontStyle: 'bold',
          color: '#ffe2a0',
        })
        .setOrigin(0.5)
        .setShadow(0, 4, 'rgba(0, 0, 0, 0.6)', 8),
    );
    root.add(
      this.add
        .text(640, 262, '灵山在望 · 功成圆满 · 归真问心', {
          fontFamily: FONTS.body,
          fontSize: '20px',
          color: '#c6d4de',
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(
          640,
          326,
          [`已点亮 ${litCount} / ${TOTAL_LEVELS} 难`, `三档圆满 ${perfectCount} 关`, `荣誉称号「${title}」`].join(
            '\n',
          ),
          {
            fontFamily: FONTS.body,
            fontSize: '21px',
            color: '#f5e7c3',
            align: 'center',
            lineSpacing: 12,
          },
        )
        .setOrigin(0.5, 0),
    );
    root.add(
      this.add
        .text(640, 448, '终章演出与正式取经动画属第三阶段', {
          fontFamily: FONTS.body,
          fontSize: '15px',
          color: '#9fb2c0',
        })
        .setOrigin(0.5),
    );
    const close = createButton(this, {
      x: 640,
      y: 496,
      width: 340,
      height: 58,
      label: review ? '归去舆图' : '圆满归真 · 归去舆图',
      variant: 'primary',
      fontSize: 22,
      parent: root,
      onClick: () => this.closeFinaleCard(),
    });
    root.add(close.container);
    this.finaleUi = { root };
    this.finaleCloseButton = close;

    if (!review && shouldShowFinaleV3(this.save)) {
      const store = runtime.saveStore;
      if (store) {
        const marked = markFinaleSeenV3(this.save);
        const ok = store.saveV3(marked);
        if (ok) {
          this.save = store.loadV3();
          this.ensureFinaleReviewButton();
        } else {
          showToast(this, '终章状态未能保存，下次进入仍会展示', { y: TOAST_Y, duration: 2600 });
        }
      }
    }
    this.tweens.add({ targets: root, alpha: 1, duration: 200, ease: 'Sine.easeOut' });
    this.updateDebugMap();
  }

  /** 终章已读后即时出现「终章回顾」按钮（不用等重进舆图）。 */
  private ensureFinaleReviewButton(): void {
    if (this.finaleReviewButton) return;
    if (getLitCountV3(this.save) < TOTAL_LEVELS || shouldShowFinaleV3(this.save)) return;
    this.finaleReviewButton = createButton(this, {
      x: 1160,
      y: 672,
      width: 180,
      height: 40,
      label: '终章回顾',
      variant: 'ghost',
      fontSize: 16,
      plain: true,
      onClick: () => this.showFinaleCard(true),
    });
    this.updateDebugMap();
  }

  private closeFinaleCard(): void {
    if (!this.finaleUi) return;
    const root = this.finaleUi.root;
    this.finaleUi = null;
    this.finaleCloseButton = undefined;
    root.destroy(true);
    audio.playBgm('map');
    this.updateDebugMap();
  }

  // -------------------------------------------------------------------------
  // 返回、庆祝、调试快照
  // -------------------------------------------------------------------------

  private goMenu(): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.start('MainMenuScene');
  }

  private levelBestStars(nan: number): number | null {
    const clearedDifficulties = getClearedDifficultiesV3(this.save, nan);
    if (clearedDifficulties.length === 0) return null;
    const evals = this.save.bestEval[String(nan)] ?? {};
    let best = 0;
    for (const difficulty of clearedDifficulties) {
      best = Math.max(best, evals[difficulty] ?? 3);
    }
    return best;
  }

  private celebrateJustCleared(info: ClearedInfo): void {
    audio.playSfx('ui-node-lit');
    if (info.nan < 81) audio.playSfx('ui-unlock');
    const view = this.nodeViewById.get(info.nan);
    if (view) {
      const sx = view.layout.x - this.scrollX;
      if (sx < 90 || sx > GAME_WIDTH - 90) {
        this.setScroll(view.layout.x - GAME_WIDTH / 2);
      }
      const pulse = this.add
        .image(0, 0, TEX.glow)
        .setTint(0xffd77a)
        .setBlendMode(Phaser.BlendModes.ADD)
        .setAlpha(0.85)
        .setScale(0.8);
      view.container.addAt(pulse, 0);
      this.tweens.add({
        targets: pulse,
        scale: 2.4,
        alpha: 0,
        duration: 920,
        repeat: 2,
        ease: 'Cubic.easeOut',
        onComplete: () => pulse.destroy(),
      });
      this.tweens.add({
        targets: view.container,
        scale: 1.075,
        duration: 280,
        yoyo: true,
        repeat: 2,
        ease: 'Sine.easeInOut',
        onComplete: () => view.container.setScale(1),
      });
      this.paintNode(view, false);
    }

    const litCount = getLitCountV3(this.save);
    const stars = Math.max(1, Math.min(5, Math.round(info.stars ?? 1)));
    let message: string;
    if (info.nan === TOTAL_LEVELS && litCount >= TOTAL_LEVELS) {
      message = '第 81 难已点亮 · 八十一难圆满';
    } else {
      message = `第 ${pad2(info.nan)} 难已点亮 · ${stars}★ · 第 ${pad2(info.nan + 1)} 难已解锁`;
    }
    showToast(this, message, { y: TOAST_Y, duration: 2800 });
    this.updateDebugMap();
  }

  private clipLines(lines: string[], maxLines: number): string[] {
    if (lines.length <= maxLines) return lines;
    const kept = lines.slice(0, maxLines);
    const last = kept[kept.length - 1] ?? '';
    kept[kept.length - 1] = `${last.slice(0, Math.max(0, last.length - 1))}…`;
    return kept;
  }

  private showFatalError(message: string): void {
    console.error(`[西行问道] ${message}`);
    resetDebugScene('BootError', '舆图未展');
    patchDebug({ scene: 'BootError', title: '舆图未展', error: message });
    this.add
      .text(GAME_WIDTH / 2, 320, message, {
        fontFamily: FONTS.body,
        fontSize: '24px',
        color: CSS.mistPale,
        align: 'center',
        wordWrap: { width: 760 },
      })
      .setOrigin(0.5);
    this.add
      .text(GAME_WIDTH / 2, 400, '刷新页面或返回山门重试', {
        fontFamily: FONTS.body,
        fontSize: '20px',
        color: CSS.goldPale,
      })
      .setOrigin(0.5);
  }

  private buildDebugModal(): DebugMapModal | null {
    const ui = this.modalUi;
    const nan = this.modalNan;
    if (!ui || nan === null) return null;
    const level = ui.level;
    const cleared = getClearedDifficultiesV3(this.save, nan);
    const options: DebugDifficultyOption[] = DIFFICULTY_ORDER.map((difficulty, index) => {
      const rect = MODAL.cards[index]!;
      const stars = this.save.bestEval[String(nan)]?.[difficulty] ?? null;
      return {
        difficulty,
        // v0.3：count = 该难该难度战斗题池大小（每行动 1 题，用尽洗牌）
        count: runtime.bank ? runtime.bank.getQuestions(nan, difficulty).length : 0,
        selected: this.modalSelected === difficulty,
        cleared: cleared.includes(difficulty),
        bestScore: stars === null ? null : stars * 2,
        bestStars: stars,
        rect: {
          x: rect.x + rect.width / 2,
          y: rect.y + rect.height / 2,
          width: rect.width,
          height: rect.height,
        },
      };
    });
    const debugButton = (rect: DebugButton): DebugButton => ({ ...rect, enabled: true });
    return {
      nan,
      levelName: level.name,
      summary: level.summary,
      characters: level.characters,
      tag: level.tag,
      selectedDifficulty: this.modalSelected,
      options,
      startButton: debugButton(ui.start.rect),
      closeButton: debugButton(ui.close.rect),
      backButton: debugButton(ui.back.rect),
    };
  }

  private updateDebugMap(): void {
    if (!this.layout) return;
    const recommended = getRecommendedNanV3(this.save);
    const nodes: DebugMapNode[] = this.layout.nodes.map((node) => {
      const view = this.nodeViewById.get(node.nan);
      const clearedDifficulties = getClearedDifficultiesV3(this.save, node.nan);
      const unlocked = node.nan <= this.save.unlockedNan;
      const cleared = unlocked && clearedDifficulties.length > 0;
      const hitRadius = (unlocked ? NODE_RADIUS : LOCKED_RADIUS) + 13;
      return {
        id: node.nan,
        name: view?.level.name ?? '',
        x: node.x - this.scrollX,
        y: VIEW_TOP + node.y,
        width: hitRadius * 2,
        height: hitRadius * 2,
        unlocked,
        lockReason: unlocked ? null : 'progress',
        clickable: unlocked,
        cleared,
        clearedDifficulties: cleared ? clearedDifficulties : [],
        suggested: unlocked && !cleared && node.nan === recommended,
        bestStars: cleared ? this.levelBestStars(node.nan) : null,
      };
    });
    const briefNan = this.briefUi?.nan;
    const briefLevel = briefNan === undefined || briefNan === null ? undefined : this.nodeViewById.get(briefNan)?.level;
    const map: DebugMap = {
      nodes,
      scroll: this.scrollX,
      maxScroll: this.layout.maxScrollX,
      contentHeight: this.layout.contentHeight,
      viewportTop: VIEW_TOP,
      viewportBottom: VIEW_BOTTOM,
      modal: this.buildDebugModal(),
      brief:
        this.briefUi && briefNan !== null && briefNan !== undefined
          ? {
              nan: briefNan,
              levelName: briefLevel?.name ?? '',
              cast: getLevelCast(briefNan, briefLevel?.characters ?? '').cast,
        foe: getEnemyConfig(briefNan)?.foe ?? getLevelCast(briefNan, briefLevel?.characters ?? '').foe,
            }
          : null,
      finale: this.finaleUi
        ? {
            visible: true,
            litCount: getLitCountV3(this.save),
            perfectCount: this.save.perfect.length,
            close: this.finaleCloseButton ? { ...this.finaleCloseButton.rect, enabled: true } : null,
          }
        : null,
      jumpOpen: false,
    };
    const buttons: Record<string, DebugButton> = {};
    if (this.backButton) buttons.back = { ...this.backButton.rect, enabled: true };
    if (this.locateButton) buttons.locate = { ...this.locateButton.rect, enabled: true };
    if (this.finaleReviewButton) buttons['finale-review'] = { ...this.finaleReviewButton.rect, enabled: true };
    if (this.briefButtons) {
      buttons['brief-start'] = { ...this.briefButtons.start.rect, enabled: true };
      buttons['brief-skip'] = { ...this.briefButtons.skip.rect, enabled: true };
    }
    patchDebug({
      scene: 'WorldMapScene',
      title: '西行舆图',
      buttons,
      map,
      quiz: null,
      result: null,
      combat: null,
      training: null,
      codex: null,
      error: null,
    });
  }
}
