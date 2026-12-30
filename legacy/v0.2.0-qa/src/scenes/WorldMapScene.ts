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
import type { BattleData, ClearedInfo, WorldMapData } from '../app/sceneData';
import {
  DIFFICULTY_META,
  DIFFICULTY_ORDER,
  DIFFICULTY_RULES,
  GAME_HEIGHT,
  GAME_WIDTH,
  TOTAL_LEVELS,
} from '../config/gameConfig';
import type { LevelInfo } from '../data/questionBank';
import type { Difficulty } from '../data/types';
import {
  getBestScore,
  getBestStars,
  getClearedDifficulties,
  getLevelBestStars,
  getLitCount,
  getRecommendedNan,
  hasLegacyOutOfOrder,
  isLevelCleared,
  isLevelLit,
  isLevelUnlocked,
  markFinaleSeen,
  shouldShowFinale,
  type SaveData,
} from '../domain/progression';
import { buildHonorProfile } from '../domain/achievements';
import { getSkillLevel, isSkillEquipped } from '../domain/skills';
import { assetLookup, portraitUrlsForNames, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback } from '../services/assetLoader';
import { getLevelCast } from '../services/levelCast';
import { TEX } from '../ui/art';
import {
  createButton,
  drawCornerBrackets,
  drawDiamond,
  drawLineDiamond,
  drawPanel,
  showToast,
  type ButtonHandle,
} from '../ui/components';
import { buildMapLayout, type MapLayout, type MapNodeLayout } from '../ui/mapLayout';
import { spaced } from '../ui/text';
import { COLORS, CSS, FONTS, LAYOUT } from '../ui/theme';

const VIEW_TOP = LAYOUT.mapHeaderHeight;
const VIEW_BOTTOM = GAME_HEIGHT - LAYOUT.mapFooterHeight;
const VIEW_HEIGHT = VIEW_BOTTOM - VIEW_TOP;
const DRAG_THRESHOLD = 7;

/** 本会话（页面加载期间）已自动展示过劫难简报的难号：跨场景实例存活、不写档。 */
const sessionBriefSeen = new Set<number>();

/** 难度弹层固定布局（720×1280 设计坐标）。 */
const MODAL = {
  panel: { x: 42, y: 196, width: 636, height: 930 },
  cards: DIFFICULTY_ORDER.map((_, index) => ({
    x: 88,
    y: 512 + index * 136,
    width: 544,
    height: 124,
  })),
  start: { x: 360, y: 980, width: 420, height: 82 },
  back: { x: 360, y: 1060, width: 216, height: 52 },
  close: { x: 638, y: 240, width: 42, height: 42 },
} as const;

interface NodeView {
  layout: MapNodeLayout;
  level: LevelInfo;
  container: Phaser.GameObjects.Container;
  glow: Phaser.GameObjects.Image;
  bg: Phaser.GameObjects.Graphics;
  number: Phaser.GameObjects.Text;
  label: Phaser.GameObjects.Text;
  pips: Phaser.GameObjects.Graphics;
  badge: Phaser.GameObjects.Container;
  badgeBg: Phaser.GameObjects.Graphics;
  badgeText: Phaser.GameObjects.Text;
  /** 是否属于本阶段开放范围（前 10 难） */
  inScope: boolean;
  /** 是否已按顺序解锁（可点击） */
  unlocked: boolean;
  cleared: boolean;
  bestStars: number;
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
  close: ButtonHandle;
  level: LevelInfo;
}

interface DragState {
  pointerId: number;
  startY: number;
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
 * 世界地图（西行舆图）：
 * - 以 data/questions_full.json 的 81 个 levels 绘制全部节点，滚动可达第 81 难；
 * - 前 10 难可点击，11–81 难为「未开放」，点击给出提示；
 * - 节点三态：可挑战（卷轴米+朱环）、已点亮（朱红+金环+金尘光晕）、未开放（淡墨）；
 * - 点击可挑战节点弹出难度选择层；通关返回时传入 justCleared 播放点亮脉冲与提示。
 */
export class WorldMapScene extends Phaser.Scene {
  private incoming: WorldMapData = {};
  private layout!: MapLayout;
  private save!: SaveData;
  private scroll = 0;
  private transitioning = false;
  private content!: Phaser.GameObjects.Container;
  private maskShape?: Phaser.GameObjects.Graphics;
  private nodeViews: NodeView[] = [];
  private nodeViewById = new Map<number, NodeView>();
  private scrollBar?: Phaser.GameObjects.Graphics;
  private backButton?: ButtonHandle;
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
  private jumpUi: Phaser.GameObjects.Container | null = null;
  private locateButton?: ButtonHandle;
  private jumpButton?: ButtonHandle;
  private finaleReviewButton?: ButtonHandle;

  constructor() {
    super('WorldMapScene');
  }

  init(data: WorldMapData): void {
    this.incoming = data ?? {};
    this.transitioning = false;
    this.scroll = 0;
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
    this.jumpUi = null;
    this.locateButton = undefined;
    this.jumpButton = undefined;
    this.finaleReviewButton = undefined;
    this.nodeViews = [];
    this.nodeViewById.clear();
    this.backButton = undefined;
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
    this.save = store.load();
    this.layout = buildMapLayout();

    this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.mapBg);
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
    if (hasLegacyOutOfOrder(this.save)) {
      showToast(this, '检测到旧版越级记录，补齐前面的劫难后即恢复生效', { y: 1128, duration: 2600 });
    }
    if (shouldShowFinale(this.save) && !this.finaleUi) {
      this.time.delayedCall(650, () => this.showFinaleCard(false));
    }
  }

  // -------------------------------------------------------------------------
  // 舆图内容
  // -------------------------------------------------------------------------

  private buildContent(): void {
    const bank = runtime.bank!;
    const container = this.add.container(0, VIEW_TOP - this.scroll);
    this.content = container;

    // 路线（在节点之下）
    const route = this.add.graphics();
    container.add(route);
    this.drawRoute(route);

    // 八程题签
    const bannerLines = this.add.graphics();
    container.add(bannerLines);
    for (const group of this.layout.groups) {
      const open = group.from <= TOTAL_LEVELS;
      const centerY = group.bannerTop + 22;
      const accent = open ? 0xa82b31 : 0x8b7457;
      const titleColor = open ? '#33271a' : '#6b5a44';
      const lineColor = open ? 0xa82b31 : 0x8b7457;
      drawDiamond(bannerLines, 48, centerY, 6, accent, open ? 0.95 : 0.6);
      drawDiamond(bannerLines, 48, centerY, 10, accent, open ? 0.35 : 0.22);
      bannerLines.lineStyle(1.2, lineColor, open ? 0.55 : 0.26);
      bannerLines.beginPath();
      bannerLines.moveTo(48, group.bannerTop + 46);
      bannerLines.lineTo(672, group.bannerTop + 46);
      bannerLines.strokePath();
      drawDiamond(bannerLines, 672, group.bannerTop + 46, 3, accent, open ? 0.6 : 0.3);

      container.add(
        this.add
          .text(64, centerY, group.ordinal, {
            fontFamily: FONTS.title,
            fontSize: '20px',
            fontStyle: 'bold',
            color: open ? '#a32a31' : '#8b7457',
          })
          .setOrigin(0, 0.5),
      );
      container.add(
        this.add
          .text(146, centerY, group.title, {
            fontFamily: FONTS.title,
            fontSize: '26px',
            fontStyle: 'bold',
            color: titleColor,
          })
          .setOrigin(0, 0.5),
      );
      container.add(
        this.add
          .text(672, centerY, `${pad2(group.from)} — ${pad2(group.to)}`, {
            fontFamily: FONTS.body,
            fontSize: '17px',
            color: '#8a775c',
          })
          .setOrigin(1, 0.5),
      );
    }

    // 81 个节点
    const recommended = getRecommendedNan(this.save);
    for (const nodeLayout of this.layout.nodes) {
      const level = bank.getLevel(nodeLayout.nan);
      if (!level) continue;
      const inScope = nodeLayout.nan <= TOTAL_LEVELS;
      const unlocked = isLevelUnlocked(this.save, nodeLayout.nan);
      const clearedDifficulties = getClearedDifficulties(this.save, nodeLayout.nan);
      const cleared = unlocked && clearedDifficulties.length > 0;
      const suggested = unlocked && !cleared && nodeLayout.nan === recommended;
      const bestStars = cleared ? getLevelBestStars(this.save, nodeLayout.nan) : 0;
      const node = this.createNode(nodeLayout, level, {
        inScope,
        unlocked,
        cleared,
        clearedDifficulties,
        suggested,
        bestStars,
      });
      this.nodeViews.push(node);
      this.nodeViewById.set(nodeLayout.nan, node);
      container.add(node.container);
    }

    // 卷尾灵山
    const lingShan = this.add.image(360, this.layout.lingShanTop + 170, TEX.lingShan);
    container.add(lingShan);
    const lingTitle = this.add
      .text(360, this.layout.lingShanTop + 356, spaced('灵山胜境'), {
        fontFamily: FONTS.title,
        fontSize: '28px',
        fontStyle: 'bold',
        color: '#6f4c1c',
      })
      .setOrigin(0.5);
    container.add(lingTitle);
    const lingSub = this.add
      .text(360, this.layout.lingShanTop + 386, spaced('大雷音寺 · 功成圆满'), {
        fontFamily: FONTS.body,
        fontSize: '17px',
        color: '#7c684a',
      })
      .setOrigin(0.5)
      .setAlpha(0.9);
    container.add(lingSub);

    // 内容裁剪视口：防止滚动节点盖到题头/底栏
    const maskShape = this.make.graphics({ x: 0, y: 0 }, false);
    maskShape.fillStyle(0xffffff, 1);
    maskShape.fillRect(0, VIEW_TOP, GAME_WIDTH, VIEW_HEIGHT);
    this.maskShape = maskShape;
    container.setMask(maskShape.createGeometryMask());
    container.setPosition(0, VIEW_TOP - this.scroll);
  }

  private createNode(
    layout: MapNodeLayout,
    level: LevelInfo,
    state: {
      inScope: boolean;
      unlocked: boolean;
      cleared: boolean;
      clearedDifficulties: Difficulty[];
      suggested: boolean;
      bestStars: number;
    },
  ): NodeView {
    const { inScope, unlocked, cleared, clearedDifficulties, suggested, bestStars } = state;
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
      .text(0, -2, pad2(layout.nan), {
        fontFamily: FONTS.title,
        fontSize: unlocked ? '28px' : inScope ? '23px' : '21px',
        fontStyle: 'bold',
        color: '#8f2630',
      })
      .setOrigin(0.5);
    const label = this.add
      .text(0, unlocked ? 60 : inScope ? 58 : 48, level.name, {
        fontFamily: FONTS.title,
        fontSize: unlocked ? '23px' : inScope ? '21px' : '19px',
        fontStyle: unlocked ? 'bold' : 'normal',
        color: unlocked ? '#382d1e' : inScope ? '#8b7a63' : '#7b6a52',
      })
      .setOrigin(0.5);
    const pips = this.add.graphics().setY(84);

    const badge = this.add.container(26, -33);
    const badgeBg = this.add.graphics();
    const badgeText = this.add
      .text(0, -1, '启', {
        fontFamily: FONTS.title,
        fontSize: '14px',
        fontStyle: 'bold',
        color: '#fff0c9',
      })
      .setOrigin(0.5);
    badge.add(badgeBg);
    badge.add(badgeText);

    container.add([pulseGlow, glow, bg, number, label, pips, badge]);

    const view: NodeView = {
      layout,
      level,
      container,
      glow,
      bg,
      number,
      label,
      pips,
      badge,
      badgeBg,
      badgeText,
      inScope,
      unlocked,
      cleared,
      bestStars,
      suggested,
      pulseTween: null,
    };
    view.cleared = cleared;
    this.paintNode(view, false, clearedDifficulties);

    if (suggested) {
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
    clearedDifficulties: Difficulty[] = getClearedDifficulties(this.save, view.layout.nan),
  ): void {
    const { bg, unlocked, inScope, cleared } = view;
    const g = bg;
    g.clear();
    view.badgeBg.clear();
    view.badge.setVisible(false);
    const r = unlocked ? LAYOUT.mapNodeRadius : inScope ? 33 : LAYOUT.mapLockedRadius;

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
      view.glow.setVisible(hovered).setTint(0xffd98a).setAlpha(0.42).setScale(1.0);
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
        g.fillStyle(0x9e1c2c, 1);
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
        view.number.setFontSize(28).setColor('#fff1cf');
        view.label.setColor('#2c2115').setFontStyle('bold');
      } else {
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
        view.number.setFontSize(28).setColor(hovered ? '#a4242e' : '#942530');
        view.label.setColor('#382d1e').setFontStyle('bold');
      }
      view.pips.setVisible(true).clear();
      DIFFICULTY_ORDER.forEach((difficulty, index) => {
        const x = (index - 1) * 18;
        const clearedDifficulty = clearedDifficulties.includes(difficulty);
        const color = DIFFICULTY_META[difficulty].accent;
        if (clearedDifficulty) {
          g.fillStyle(0xfff7e4, 0.9);
          g.fillCircle(x, 0, 5.4);
          view.pips.fillStyle(color, 1);
          view.pips.fillCircle(x, 0, 4.3);
          view.pips.lineStyle(1, 0x5b4426, 0.5);
          view.pips.strokeCircle(x, 0, 4.3);
        } else {
          view.pips.fillStyle(0xfff7e4, 0.6);
          view.pips.fillCircle(x, 0, 4);
          view.pips.lineStyle(1.2, 0x9b8464, 0.65);
          view.pips.strokeCircle(x, 0, 4);
        }
      });
      view.label.setFontSize(23).setFontStyle('bold');
      // 点亮节点展示历史最高星评；未通关的首个可挑战节点展示「启」。
      if (cleared) {
        const w = 68;
        const h = 24;
        view.badgeBg.fillStyle(0x2a1b08, 0.94);
        view.badgeBg.fillRoundedRect(-w / 2, -h / 2, w, h, 12);
        view.badgeBg.lineStyle(1.3, 0xf3cd77, 0.88);
        view.badgeBg.strokeRoundedRect(-w / 2, -h / 2, w, h, 12);
        view.badgeText
          .setText(`★ ${view.bestStars.toFixed(1)}`)
          .setFontSize(14)
          .setColor('#ffe6a3')
          .setFontStyle('bold')
          .setPosition(0, -1);
        view.badge.setVisible(true);
      } else if (view.suggested) {
        view.badgeBg.fillStyle(0xb32337, 1);
        view.badgeBg.fillCircle(0, 0, 12);
        view.badgeBg.lineStyle(1.4, 0xf5d48c, 0.95);
        view.badgeBg.strokeCircle(0, 0, 12);
        view.badgeText
          .setText('启')
          .setFontSize(14)
          .setColor('#fff0c9')
          .setFontStyle('bold')
          .setPosition(0, -1);
        view.badge.setVisible(true);
      }
    } else if (inScope) {
      // 未到解锁顺序：淡墨节点 + 「未解锁」标记；不可进入。
      g.fillStyle(0x3b2c19, 0.14);
      g.fillCircle(0, 3, r + 1);
      g.fillStyle(0xe4d4b5, 0.93);
      g.fillCircle(0, 0, r);
      g.lineStyle(2, 0xb49c78, 0.95);
      g.strokeCircle(0, 0, r - 1);
      g.lineStyle(1, 0xfff8ea, 0.35);
      g.strokeCircle(0, 0, r - 6);
      view.number.setFontSize(23).setColor('#8b775b');
      view.label.setFontSize(21).setColor('#8b7a63').setFontStyle('normal');
      view.pips.setVisible(false).clear();
      const w = 62;
      const h = 23;
      view.badgeBg.fillStyle(0x3d3328, 0.96);
      view.badgeBg.fillRoundedRect(-w / 2, -h / 2, w, h, 11.5);
      view.badgeBg.lineStyle(1.2, 0xd0b27a, 0.68);
      view.badgeBg.strokeRoundedRect(-w / 2, -h / 2, w, h, 11.5);
      view.badgeText
        .setText('未解锁')
        .setFontSize(12)
        .setColor('#f0dfbd')
        .setFontStyle('normal')
        .setPosition(0, 0);
      view.badge.setVisible(true);
    }
  }

  private drawRoute(g: Phaser.GameObjects.Graphics): void {
    for (const group of this.layout.groups) {
      for (let i = 0; i < group.nodes.length - 1; i += 1) {
        const from = group.nodes[i]!;
        const to = group.nodes[i + 1]!;
        const fromUnlocked = isLevelUnlocked(this.save, from.nan);
        const toUnlocked = isLevelUnlocked(this.save, to.nan);
        const activePair = fromUnlocked && toUnlocked;
        const fromLit = fromUnlocked && isLevelLit(this.save, from.nan);
        const toLit = toUnlocked && isLevelLit(this.save, to.nan);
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
        } else if (from.open && to.open) {
          // 本阶段后续关卡：顺序未到，路线整体淡出。
          color = 0xac8e61;
          alpha = 0.32;
        }

        if (from.row === to.row) {
          drawDottedPolyline(g, [[from.x, from.y], [to.x, to.y]], color, alpha);
        } else {
          // 换行时从外侧绕开节点名，避免虚线穿过文字。
          const side = from.x > 360 ? 1 : -1;
          const detourX = from.x + side * 62;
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
    }

    // 第 81 难通往卷尾灵山
    const last = this.layout.nodes[this.layout.nodes.length - 1];
    if (last) {
      drawDottedPolyline(
        g,
        [
          [last.x, last.y + 96],
          [last.x, this.layout.lingShanTop + 78],
        ],
        0xc19a55,
        0.58,
        2.5,
        14,
      );
      drawDiamond(g, last.x, this.layout.lingShanTop + 78, 4, 0xc19a55, 0.7);
    }
  }

  // -------------------------------------------------------------------------
  // 固定题头 · 底栏 · 滚动条
  // -------------------------------------------------------------------------

  private buildHeader(): void {
    const litCount = getLitCount(this.save);

    this.backButton = createButton(this, {
      x: 104,
      y: 56,
      width: 136,
      height: 44,
      label: '返回山门',
      variant: 'ghost',
      fontSize: 21,
      plain: true,
      onClick: () => this.goMenu(),
    });

    this.add
      .text(360, 52, spaced('西行舆图'), {
        fontFamily: FONTS.title,
        fontSize: '42px',
        fontStyle: 'bold',
        color: '#ffe2a0',
      })
      .setOrigin(0.5)
      .setShadow(0, 3, 'rgba(0, 0, 0, 0.65)', 7);

    this.add
      .text(674, 54, `已点亮 ${litCount} / ${TOTAL_LEVELS}`, {
        fontFamily: FONTS.body,
        fontSize: '19px',
        fontStyle: 'bold',
        color: '#f0dcae',
      })
      .setOrigin(1, 0.5);

    // 八程进度珠（一程一珠：全亮实心、部分空心、未达淡墨）
    const pips = this.add.graphics();
    pips.lineStyle(1, 0xd4a017, 0.25);
    pips.beginPath();
    pips.moveTo(228, 100);
    pips.lineTo(492, 100);
    pips.strokePath();
    const groups = this.layout.groups;
    groups.forEach((group, index) => {
      const x = 234 + index * 36;
      let litCountInGroup = 0;
      for (let nan = group.from; nan <= group.to; nan += 1) {
        if (isLevelCleared(this.save, nan)) litCountInGroup += 1;
      }
      if (litCountInGroup >= group.to - group.from + 1) {
        drawDiamond(pips, x, 100, 8, 0xffd76b, 0.24);
        drawDiamond(pips, x, 100, 5.2, 0xffd76b, 0.98);
      } else if (litCountInGroup > 0) {
        drawLineDiamond(pips, x, 100, 5, 0xffd76b, 0.9, 1.7);
      } else {
        drawLineDiamond(pips, x, 100, 4.5, 0xd8bf88, 0.32, 1.4);
      }
    });

    this.add
      .text(360, 137, '自长安启程 · 历八十一难 · 抵灵山取经', {
        fontFamily: FONTS.body,
        fontSize: '18px',
        color: '#e7d4ab',
      })
      .setOrigin(0.5)
      .setAlpha(0.86);

    // 回到当前难（所有玩家可用）；装备筋斗云后出现「跳转」选点入口。
    this.locateButton = createButton(this, {
      x: 616,
      y: 100,
      width: 180,
      height: 40,
      label: '回到当前难',
      variant: 'ghost',
      fontSize: 17,
      plain: true,
      onClick: () => this.locateCurrent(),
    });
    if (isSkillEquipped(this.save, 'somersault-cloud') && getSkillLevel(this.save, 'somersault-cloud') > 0) {
      this.jumpButton = createButton(this, {
        x: 616,
        y: 144,
        width: 180,
        height: 40,
        label: '筋斗云 · 跳转',
        variant: 'ghost',
        fontSize: 17,
        plain: true,
        onClick: () => this.openJumpPanel(),
      });
    }
  }

  private buildFooter(): void {
    const g = this.add.graphics();
    const y = 1236;
    const legend: Array<{ x: number; label: string; kind: 'open' | 'lit' | 'perfect' | 'progress' }> = [
      { x: 36, label: '可挑战', kind: 'open' },
      { x: 130, label: '已点亮', kind: 'lit' },
      { x: 224, label: '圆满', kind: 'perfect' },
      { x: 302, label: '未解锁', kind: 'progress' },
    ];
    for (const item of legend) {
      if (item.kind === 'open') {
        g.fillStyle(0xfff7e6, 1);
        g.fillCircle(item.x, y, 8);
        g.lineStyle(2, 0xc44343, 1);
        g.strokeCircle(item.x, y, 8);
      } else if (item.kind === 'lit') {
        g.fillStyle(0xffd76b, 0.25);
        g.fillCircle(item.x, y, 11);
        g.fillStyle(0xb32337, 1);
        g.fillCircle(item.x, y, 8);
        g.lineStyle(2, 0xf3cb76, 1);
        g.strokeCircle(item.x, y, 8);
      } else if (item.kind === 'progress') {
        g.fillStyle(0xe4d4b5, 0.95);
        g.fillCircle(item.x, y, 8);
        g.lineStyle(1.8, 0xb49c78, 0.95);
        g.strokeCircle(item.x, y, 8);
      } else {
        g.fillStyle(0xffd76b, 0.3);
        g.fillCircle(item.x, y, 11);
        g.fillStyle(0xb32337, 1);
        g.fillCircle(item.x, y, 8);
        g.lineStyle(2, 0xf3cb76, 1);
        g.strokeCircle(item.x, y, 8);
        drawDiamond(g, item.x, y - 13, 3, 0xffd76b, 0.95);
      }
      this.add
        .text(item.x + 15, y, item.label, {
          fontFamily: FONTS.body,
          fontSize: '17px',
          color: '#efe0bd',
        })
        .setOrigin(0, 0.5)
        .setAlpha(0.92);
    }
    this.add
      .text(676, 1204, '上滑 / 滚轮 · 纵览全图', {
        fontFamily: FONTS.body,
        fontSize: '17px',
        color: '#d7c49e',
      })
      .setOrigin(1, 0.5)
      .setAlpha(0.78);
    // 八十一难全部点亮且终章已读后：可从舆图重看终章。
    if (getLitCount(this.save) >= TOTAL_LEVELS && !shouldShowFinale(this.save)) {
      this.finaleReviewButton = createButton(this, {
        x: 590,
        y: 1244,
        width: 196,
        height: 40,
        label: '终章回顾',
        variant: 'ghost',
        fontSize: 17,
        plain: true,
        onClick: () => this.showFinaleCard(true),
      });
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
    if (this.layout.maxScroll <= 0) return;
    const x = 701;
    const trackTop = VIEW_TOP + 24;
    const trackBottom = VIEW_BOTTOM - 24;
    const trackHeight = trackBottom - trackTop;
    const thumbHeight = Math.max(72, (this.layout.viewportHeight / this.layout.contentHeight) * trackHeight);
    const progress = this.layout.maxScroll > 0 ? this.scroll / this.layout.maxScroll : 0;
    const thumbTop = trackTop + progress * (trackHeight - thumbHeight);
    g.fillStyle(0x6e512b, 0.16);
    g.fillRoundedRect(x - 2, trackTop, 4, trackHeight, 2);
    g.fillStyle(0x8f6a34, 0.2);
    g.fillRoundedRect(x - 3, trackTop, 6, trackHeight, 3);
    g.fillStyle(0xd4a017, 0.78);
    g.fillRoundedRect(x - 2.5, thumbTop, 5, thumbHeight, 2.5);
    g.fillStyle(0xffe7ad, 0.55);
    g.fillRoundedRect(x - 1.5, thumbTop + 5, 3, Math.min(26, thumbHeight - 10), 1.5);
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

  private isInsidePanel(x: number, y: number): boolean {
    const p = MODAL.panel;
    return x >= p.x && x <= p.x + p.width && y >= p.y && y <= p.y + p.height;
  }

  private setCanvasCursor(cursor: string): void {
    this.game.canvas.style.cursor = cursor;
  }

  private screenY(contentY: number): number {
    return VIEW_TOP + contentY - this.scroll;
  }

  private findNodeAt(px: number, py: number): NodeView | null {
    for (let index = this.nodeViews.length - 1; index >= 0; index -= 1) {
      const view = this.nodeViews[index]!;
      const dx = px - view.layout.x;
      const dy = py - this.screenY(view.layout.y);
      const r = view.unlocked ? LAYOUT.mapNodeRadius : view.inScope ? 33 : LAYOUT.mapLockedRadius;
      if (dx * dx + dy * dy <= (r + 13) * (r + 13)) return view;
      const labelHalf = view.inScope ? 54 : 44;
      if (Math.abs(dx) <= labelHalf && dy >= r - 4 && dy <= r + 38) return view;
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
    if (this.briefUi || this.finaleUi || this.jumpUi) return;
    if (this.modalUi) {
      this.pointerStartedInModal = true;
      return;
    }
    this.pointerStartedInModal = false;
    if (pointer.button === 2) return;
    if (!this.isInsideViewport(pointer.x, pointer.y)) return;
    this.drag = {
      pointerId: pointer.id,
      startY: pointer.y,
      startScroll: this.scroll,
      moved: false,
    };
    this.setCanvasCursor('grabbing');
  }

  private handlePointerMove(pointer: Phaser.Input.Pointer): void {
    if (this.transitioning) return;
    if (this.briefUi || this.finaleUi || this.jumpUi) return;
    if (this.drag && this.drag.pointerId === pointer.id) {
      const deltaY = pointer.y - this.drag.startY;
      if (!this.drag.moved && Math.abs(deltaY) > DRAG_THRESHOLD) {
        this.drag.moved = true;
        if (this.hoveredNan !== null) {
          const previous = this.nodeViewById.get(this.hoveredNan);
          if (previous) this.paintNode(previous, false);
          this.hoveredNan = null;
        }
        this.setCanvasCursor('grabbing');
      }
      if (this.drag.moved) this.setScroll(this.drag.startScroll - deltaY);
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
    if (this.briefUi || this.finaleUi || this.jumpUi) {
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
    if (this.briefUi || this.finaleUi || this.jumpUi) {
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
    _deltaX: number,
    deltaY: number,
    _deltaZ: number,
  ): void {
    if (this.transitioning || this.modalUi || this.briefUi || this.finaleUi || this.jumpUi) return;
    if (!this.isInsideViewport(pointer.x, pointer.y)) return;
    this.setScroll(this.scroll + deltaY * 0.82);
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
      showToast(this, '先通过上一难，方可解锁此难', { y: 1128, duration: 1900 });
    }
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.transitioning) return;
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
    if (this.jumpUi) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeJumpPanel();
      }
      return;
    }
    if (this.modalUi) {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.closeModal();
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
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
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.setScroll(this.scroll + 120);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.setScroll(this.scroll - 120);
    } else if (event.key === 'PageDown' || event.key === ' ') {
      event.preventDefault();
      this.setScroll(this.scroll + VIEW_HEIGHT * 0.8);
    } else if (event.key === 'PageUp') {
      event.preventDefault();
      this.setScroll(this.scroll - VIEW_HEIGHT * 0.8);
    } else if (event.key === 'Home') {
      event.preventDefault();
      this.setScroll(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      this.setScroll(this.layout.maxScroll);
    }
  }

  private setScroll(next: number): void {
    const clamped = Phaser.Math.Clamp(next, 0, this.layout.maxScroll);
    this.scroll = clamped;
    if (this.content) this.content.y = VIEW_TOP - this.scroll;
    this.applyViewportCulling();
    this.drawScrollBar();
    if (this.hoveredNan !== null) {
      const current = this.nodeViewById.get(this.hoveredNan);
      if (current) {
        const sy = this.screenY(current.layout.y);
        if (sy < VIEW_TOP || sy > VIEW_BOTTOM) this.setHovered(null);
      }
    }
    if (!this.modalUi) this.updateDebugMap();
  }

  /** 视口裁剪：只对当前视口及相邻缓冲区内的节点做渲染与补间，滚出视口暂停无意义动画。 */
  private applyViewportCulling(): void {
    const buffer = 260;
    for (const view of this.nodeViews) {
      const sy = this.screenY(view.layout.y);
      const visible = sy > VIEW_TOP - buffer && sy < VIEW_BOTTOM + buffer;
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
    this.save = store.load();
    if (!isLevelUnlocked(this.save, nan)) {
      showToast(this, '先通过上一难，方可解锁此难', { y: 1128, duration: 1700 });
      this.updateDebugMap();
      return;
    }
    const cleared = getClearedDifficulties(this.save, nan);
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
      if (this.modalUi && !this.isInsidePanel(pointer.x, pointer.y)) this.closeModal();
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
    // 顶部中央小饰件
    drawDiamond(panelG, 360, p.y, 8, 0x0b1d30, 1);
    drawDiamond(panelG, 360, p.y, 6, COLORS.goldBright, 0.95);
    drawLineDiamond(panelG, 360, p.y, 12, COLORS.gold, 0.6, 1.4);
    root.add(panelG);

    const tag = level.tag ? ` · ${level.tag}` : '';
    root.add(
      this.add
        .text(360, 252, `第 ${pad2(level.id)} 难${tag}`, {
          fontFamily: FONTS.body,
          fontSize: '21px',
          fontStyle: 'bold',
          color: '#eacb89',
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(360, 308, level.name, {
          fontFamily: FONTS.title,
          fontSize: '54px',
          fontStyle: 'bold',
          color: '#fdf0cf',
        })
        .setOrigin(0.5)
        .setShadow(0, 4, 'rgba(0, 0, 0, 0.55)', 8),
    );
    if (level.summary) {
      root.add(
        this.add
          .text(360, 366, level.summary, {
            fontFamily: FONTS.body,
            fontSize: '23px',
            color: '#c6d4de',
            align: 'center',
            wordWrap: { width: 540 },
          })
          .setOrigin(0.5),
      );
    }
    if (level.characters) {
      const modalCast = getLevelCast(level.id, level.characters);
      root.add(
        this.add
          .text(360, 406, `同行人物 · ${modalCast.cast.join(' / ')}`, {
            fontFamily: FONTS.body,
            fontSize: '19px',
            color: '#e7d4ab',
          })
          .setOrigin(0.5)
          .setAlpha(0.82),
      );
    }

    const dividerG = this.add.graphics();
    dividerG.lineStyle(1, COLORS.gold, 0.38);
    dividerG.beginPath();
    dividerG.moveTo(116, 436);
    dividerG.lineTo(314, 436);
    dividerG.moveTo(406, 436);
    dividerG.lineTo(604, 436);
    dividerG.strokePath();
    drawDiamond(dividerG, 360, 436, 5, COLORS.goldBright, 0.85);
    drawDiamond(dividerG, 344, 436, 2.5, COLORS.gold, 0.6);
    drawDiamond(dividerG, 376, 436, 2.5, COLORS.gold, 0.6);
    root.add(dividerG);

    root.add(
      this.add
        .text(360, 472, spaced('择一难度 · 问心而行'), {
          fontFamily: FONTS.title,
          fontSize: '22px',
          fontStyle: 'bold',
          color: '#f3d79d',
        })
        .setOrigin(0.5),
    );

    // 难度卡片
    const cards: Phaser.GameObjects.Graphics[] = [];
    const cleared = getClearedDifficulties(this.save, level.id);

    DIFFICULTY_ORDER.forEach((difficulty, index) => {
      const rect = MODAL.cards[index]!;
      const meta = DIFFICULTY_META[difficulty];
      const rule = DIFFICULTY_RULES[difficulty];
      const g = this.add.graphics();
      cards.push(g);
      root.add(g);

      const centerX = rect.x + rect.width / 2;
      const centerY = rect.y + rect.height / 2;
      const iconX = rect.x + 58;
      const textX = rect.x + 104;
      const rightX = rect.x + rect.width - 28;
      const isCleared = cleared.includes(difficulty);
      const best = getBestScore(this.save, level.id, difficulty);
      const bestStars = getBestStars(this.save, level.id, difficulty);

      root.add(
        this.add
          .text(iconX, centerY - 2, meta.glyph, {
            fontFamily: FONTS.title,
            fontSize: '28px',
            fontStyle: 'bold',
            color: difficulty === '困难' ? '#2a1b08' : '#fff4dd',
          })
          .setOrigin(0.5),
      );
      root.add(
        this.add
          .text(textX, centerY - 28, difficulty, {
            fontFamily: FONTS.title,
            fontSize: '30px',
            fontStyle: 'bold',
            color: '#f8e9c6',
          })
          .setOrigin(0, 0.5),
      );
      root.add(
        this.add
          .text(textX, centerY + 6, meta.description, {
            fontFamily: FONTS.body,
            fontSize: '19px',
            color: '#b9c9d5',
          })
          .setOrigin(0, 0.5),
      );
      root.add(
        this.add
          .text(
            textX,
            centerY + 36,
            isCleared
              ? `已通关 · 最佳 ${(best ?? 0).toFixed(1)} 分 · ${(bestStars ?? 0).toFixed(1)}★`
              : '尚未通关',
            {
              fontFamily: FONTS.body,
              fontSize: '16px',
              color: isCleared ? '#78d0b2' : '#91a3b3',
            },
          )
          .setOrigin(0, 0.5),
      );
      root.add(
        this.add
          .text(rightX, centerY - 16, `${rule.count} 题`, {
            fontFamily: FONTS.title,
            fontSize: '27px',
            fontStyle: 'bold',
            color: '#f5dfa8',
          })
          .setOrigin(1, 0.5),
      );
      root.add(
        this.add
          .text(rightX, centerY + 18, `灵力 ×${rule.rewardMul}`, {
            fontFamily: FONTS.body,
            fontSize: '17px',
            color: '#b7c4cf',
          })
          .setOrigin(1, 0.5),
      );

      const zone = this.add
        .zone(centerX, centerY, rect.width, rect.height)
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
        .text(360, 927, '满分 10 分 · 答错按比例扣分 · 达 3 星通关并解锁下一难', {
          fontFamily: FONTS.body,
          fontSize: '16px',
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
      label: '开始答题',
      variant: 'primary',
      fontSize: 32,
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
      fontSize: 22,
      plain: true,
      parent: root,
      onClick: () => this.closeModal(),
    });
    const viewBrief = createButton(this, {
      x: 148,
      y: 1060,
      width: 168,
      height: 52,
      label: '查看劫难',
      variant: 'ghost',
      fontSize: 19,
      plain: true,
      parent: root,
      onClick: () => this.openBrief(level.id, true),
    });
    const close = createButton(this, {
      x: MODAL.close.x,
      y: MODAL.close.y,
      width: MODAL.close.width,
      height: MODAL.close.height,
      label: '✕',
      variant: 'ghost',
      fontFamily: FONTS.body,
      fontSize: 20,
      plain: true,
      parent: root,
      onClick: () => this.closeModal(),
    });
    root.add(viewBrief.container);
    this.modalUi = { root, cards, cardHover: null, start, back, close, level };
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
      // 左侧难度色条与圆形印记
      g.fillStyle(meta.accent, selected ? 1 : 0.72);
      g.fillRoundedRect(x + 14, y + 28, 4, h - 56, 2);
      const iconX = x + 58;
      const iconY = y + h / 2;
      g.fillStyle(0x000000, 0.3);
      g.fillCircle(iconX, iconY + 3, 34);
      g.fillStyle(meta.accent, selected ? 1 : 0.86);
      g.fillCircle(iconX, iconY, 32);
      g.lineStyle(2, selected ? 0xffe6a6 : 0xd4a017, selected ? 0.95 : 0.5);
      g.strokeCircle(iconX, iconY, 32);
      g.lineStyle(1, 0x0b1d30, 0.2);
      g.strokeCircle(iconX, iconY, 26);
      if (selected) {
        // 右上选中标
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
    const data: BattleData = { nan: this.modalNan, difficulty: this.modalSelected };
    this.scene.start('BattleScene', data);
  }

  // -------------------------------------------------------------------------
  // 劫难简报（剧情卡）· 终章卡 · 筋斗云跳转 · 回到当前难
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

  private openBrief(nan: number, fromModal: boolean): void {
    if (this.briefUi || this.transitioning) return;
    const bank = runtime.bank;
    if (!bank) return;
    const level = bank.getLevel(nan);
    if (!level) return;
    const node = this.nodeViewById.get(nan);
    const group = node ? this.layout.groups[node.layout.groupIndex] : undefined;
    const groupIndex = node ? node.layout.groupIndex : null;

    const root = this.add.container(0, 0).setDepth(420).setAlpha(0);
    const scrim = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040b13, 0.8)
      .setInteractive();
    root.add(scrim);
    const p = { x: 48, y: 140, width: 624, height: 1000 };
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
    root.add(panelG);

    root.add(
      this.add
        .text(360, 196, spaced('劫 难 简 报', ' '), {
          fontFamily: FONTS.title,
          fontSize: '24px',
          fontStyle: 'bold',
          color: '#eacb89',
        })
        .setOrigin(0.5),
    );
    if (group) {
      // 章横幅（像素横幅缺失回退文字题签）
      const bannerPath = groupIndex !== null ? assetLookup.bannerPath(String(groupIndex + 1)) : null;
      if (bannerPath) {
        void loadAssetsWithFallback(this, [{ key: `brief-banner-${groupIndex}`, path: resolveAssetUrl(bannerPath) }]).then(
          (loaded) => {
            if (!this.sys.isActive() || !this.briefUi || groupIndex === null) return;
            const key = `brief-banner-${groupIndex}`;
            if (loaded.has(key)) {
              const banner = this.add.image(360, 226, key).setDisplaySize(440, 44);
              root.add(banner);
            }
          },
        );
      }
      root.add(
        this.add
          .text(360, 262, `${group.ordinal} · ${group.title} · 第 ${pad2(nan)} 难`, {
            fontFamily: FONTS.body,
            fontSize: '18px',
            color: '#b9c9d5',
          })
          .setOrigin(0.5),
      );
    }
    root.add(
      this.add
        .text(360, 296, level.name, {
          fontFamily: FONTS.title,
          fontSize: '48px',
          fontStyle: 'bold',
          color: '#fdf0cf',
        })
        .setOrigin(0.5)
        .setShadow(0, 4, 'rgba(0, 0, 0, 0.55)', 8),
    );
    if (level.summary) {
      root.add(
        this.add
          .text(360, 366, level.summary, {
            fontFamily: FONTS.body,
            fontSize: '22px',
            color: '#c6d4de',
            align: 'center',
            wordWrap: { width: 520 },
            lineSpacing: 8,
          })
          .setOrigin(0.5, 0),
      );
    }

    // 关键人物立绘（逐关出场表 cast，取前 1–2 个；缺失回退命名剪影）
    const cast = getLevelCast(nan, level.characters);
    const portraitNames = cast.cast.slice(0, 2);
    const portraits = portraitUrlsForNames(portraitNames, 2);
    void this.loadBriefPortraits(root, portraits, portraitNames);
    root.add(
      this.add
        .text(
          360,
          660,
          cast.cast.length > 0 ? `同行人物 · ${cast.cast.join(' / ')}` : '同行人物 · 无记录',
          {
          fontFamily: FONTS.body,
          fontSize: '20px',
          color: '#e7d4ab',
          },
        )
        .setOrigin(0.5),
    );
    if (level.tag) {
      root.add(
        this.add
          .text(360, 696, `知识标签 · ${level.tag}`, {
            fontFamily: FONTS.body,
            fontSize: '19px',
            color: '#c8b78f',
          })
          .setOrigin(0.5),
      );
    }
    root.add(
      this.add
        .text(360, 732, '基础 3 题 · 困难 5 题 · 地狱 10 题 · 满分 10 分 · 达 3 星通关', {
          fontFamily: FONTS.body,
          fontSize: '18px',
          color: '#9fb2c0',
        })
        .setOrigin(0.5),
    );

    const primaryLabel = fromModal ? '返回难度选择' : '开始选关';
    const start = createButton(this, {
      x: 360,
      y: 1040,
      width: 420,
      height: 82,
      label: primaryLabel,
      variant: 'primary',
      fontSize: 30,
      parent: root,
      onClick: () => {
        const wasFromModal = this.briefUi?.fromModal === true;
        this.closeBrief();
        if (wasFromModal) return;
        this.openDifficultyModal(nan);
      },
    });
    const skip = createButton(this, {
      x: 360,
      y: 1108,
      width: 240,
      height: 50,
      label: '跳过',
      variant: 'ghost',
      fontSize: 20,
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

  /** 简报人物立绘：按需加载（键按难号+序号隔离，避免跨关串图）；缺失回退命名剪影块（只作视觉，不阻塞）。 */
  private async loadBriefPortraits(
    root: Phaser.GameObjects.Container,
    urls: string[],
    names: string[],
  ): Promise<void> {
    const nan = this.briefUi?.nan ?? 0;
    const entries = urls.map((url, index) => ({ key: `brief-portrait-${nan}-${index}`, path: url }));
    if (entries.length === 0) return;
    const loaded = await loadAssetsWithFallback(this, entries);
    if (!this.briefUi || !this.sys.isActive()) return;
    const spacing = 216;
    const startX = 360 - ((Math.min(urls.length, 2) - 1) * spacing) / 2;
    urls.slice(0, 2).forEach((_url, index) => {
      const key = entries[index]?.key;
      if (!key) return;
      const x = startX + index * spacing;
      if (loaded.has(key)) {
        const image = this.add.image(x, 566, key).setOrigin(0.5, 1);
        const scale = 190 / Math.max(image.width, image.height);
        image.setScale(Math.min(scale, 0.9));
        root.add(image);
      } else {
        const g = this.add.graphics();
        g.fillStyle(0x123049, 0.9);
        g.fillRoundedRect(x - 60, 486, 120, 84, 12);
        g.lineStyle(1.5, 0xd4a017, 0.6);
        g.strokeRoundedRect(x - 60, 486, 120, 84, 12);
        g.fillStyle(0x274a66, 1);
        g.fillCircle(x, 512, 20);
        g.fillRoundedRect(x - 30, 524, 60, 38, 12);
        root.add(g);
      }
      root.add(
        this.add
          .text(x, 588, names[index] ?? '', {
            fontFamily: FONTS.title,
            fontSize: '18px',
            fontStyle: 'bold',
            color: '#f3d79d',
          })
          .setOrigin(0.5),
      );
    });
  }

  private closeBrief(): void {
    if (!this.briefUi) return;
    const root = this.briefUi.root;
    this.briefUi = null;
    this.briefButtons = null;
    root.destroy(true);
    this.updateDebugMap();
  }

  /** 回到当前难：定位顺序前沿（满 81 难定位第 81 难）。 */
  private locateCurrent(): void {
    const nan = getRecommendedNan(this.save);
    const view = this.nodeViewById.get(nan);
    if (!view) return;
    this.setScroll(view.layout.y - VIEW_HEIGHT / 2 + 40);
  }

  private openJumpPanel(): void {
    if (this.jumpUi || this.transitioning || this.modalUi) return;
    const frontier = getRecommendedNan(this.save);
    const root = this.add.container(0, 0).setDepth(400).setAlpha(0);
    const scrim = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x040b13, 0.72)
      .setInteractive();
    root.add(scrim);
    const p = { x: 84, y: 190, width: 552, height: 900 };
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      fill: 0x0b1d30,
      fillAlpha: 0.98,
      border: COLORS.gold,
      borderAlpha: 0.92,
      borderWidth: 2.2,
      radius: 24,
      shadow: true,
      shadowAlpha: 0.5,
      corners: true,
      cornerLength: 20,
    });
    root.add(panelG);
    root.add(
      this.add
        .text(360, 244, '筋斗云 · 已解锁劫难', {
          fontFamily: FONTS.title,
          fontSize: '30px',
          fontStyle: 'bold',
          color: '#f3d79d',
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(360, 288, `仅可跳转至第 1–${frontier} 难（跳转不解锁）`, {
          fontFamily: FONTS.body,
          fontSize: '18px',
          color: '#b9c9d5',
        })
        .setOrigin(0.5),
    );

    const chips = this.add.container(0, 0);
    root.add(chips);
    const cols = 4;
    const chipW = 112;
    const chipH = 44;
    for (let nan = 1; nan <= frontier; nan += 1) {
      const col = (nan - 1) % cols;
      const row = Math.floor((nan - 1) / cols);
      const x = p.x + 56 + col * (chipW + 14);
      const y = 344 + row * (chipH + 10);
      const chip = this.add.graphics();
      const lit = isLevelLit(this.save, nan);
      chip.fillStyle(lit ? 0xb32337 : 0x16344d, 0.95);
      chip.fillRoundedRect(x, y, chipW, chipH, 12);
      chip.lineStyle(1.4, lit ? 0xf3cb76 : 0xd4a017, 0.8);
      chip.strokeRoundedRect(x, y, chipW, chipH, 12);
      chips.add(chip);
      chips.add(
        this.add
          .text(x + chipW / 2, y + chipH / 2 - 1, `第 ${pad2(nan)} 难`, {
            fontFamily: FONTS.body,
            fontSize: '17px',
            fontStyle: 'bold',
            color: lit ? '#fff0c9' : '#d8e2ea',
          })
          .setOrigin(0.5),
      );
      const zone = this.add
        .zone(x + chipW / 2, y + chipH / 2, chipW, chipH)
        .setInteractive({ useHandCursor: true });
      chips.add(zone);
      let pressY = 0;
      zone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
        pressY = pointer.y;
      });
      zone.on('pointerup', (pointer: Phaser.Input.Pointer) => {
        if (Math.abs(pointer.y - pressY) > 8) return; // 拖动滚动不算选点
        this.closeJumpPanel();
        const view = this.nodeViewById.get(nan);
        if (view) this.setScroll(view.layout.y - VIEW_HEIGHT / 2 + 40);
      });
    }
    // 内容超高时用遮罩裁剪；滚轮 + 指针拖动均可翻页（触屏可用）。
    const rows = Math.ceil(frontier / cols);
    const contentHeight = rows * (chipH + 10) + 20;
    const viewportH = 760;
    const maskShape = this.make.graphics({ x: 0, y: 0 }, false);
    maskShape.fillStyle(0xffffff, 1);
    maskShape.fillRect(p.x, 320, p.width, viewportH);
    chips.setMask(maskShape.createGeometryMask());
    let chipScroll = 0;
    const maxScroll = Math.max(0, contentHeight - viewportH);
    const applyScroll = (next: number): void => {
      chipScroll = Phaser.Math.Clamp(next, 0, maxScroll);
      chips.y = 320 - chipScroll + 24;
    };
    const onWheel = (_pointer: Phaser.Input.Pointer, _over: Phaser.GameObjects.GameObject[], _dx: number, deltaY: number): void => {
      applyScroll(chipScroll + deltaY * 0.8);
    };
    let dragStartY: number | null = null;
    let dragStartScroll = 0;
    const inListArea = (pointer: Phaser.Input.Pointer): boolean =>
      pointer.y >= 320 && pointer.y <= 320 + viewportH && pointer.x >= p.x && pointer.x <= p.x + p.width;
    const onDown = (pointer: Phaser.Input.Pointer): void => {
      if (inListArea(pointer)) {
        dragStartY = pointer.y;
        dragStartScroll = chipScroll;
      }
    };
    const onMove = (pointer: Phaser.Input.Pointer): void => {
      if (dragStartY !== null) applyScroll(dragStartScroll - (pointer.y - dragStartY));
    };
    const onUp = (): void => {
      dragStartY = null;
    };
    this.input.on('wheel', onWheel);
    this.input.on('pointerdown', onDown);
    this.input.on('pointermove', onMove);
    this.input.on('pointerup', onUp);
    this.input.on('pointerupoutside', onUp);
    root.once(Phaser.GameObjects.Events.DESTROY, () => {
      this.input.off('wheel', onWheel);
      this.input.off('pointerdown', onDown);
      this.input.off('pointermove', onMove);
      this.input.off('pointerup', onUp);
      this.input.off('pointerupoutside', onUp);
    });

    const close = createButton(this, {
      x: 360,
      y: 1120,
      width: 240,
      height: 52,
      label: '收起',
      variant: 'ghost',
      fontSize: 21,
      plain: true,
      parent: root,
      onClick: () => this.closeJumpPanel(),
    });
    root.add(close.container);
    this.jumpUi = root;
    this.tweens.add({ targets: root, alpha: 1, duration: 160, ease: 'Sine.easeOut' });
    this.updateDebugMap();
  }

  private closeJumpPanel(): void {
    if (!this.jumpUi) return;
    const root = this.jumpUi;
    this.jumpUi = null;
    root.destroy(true);
    this.updateDebugMap();
  }

  /** 轻量终章卡：首次展示写 finaleSeen=true（写失败不假装已读，下次进入仍会展示）。 */
  private showFinaleCard(review: boolean): void {
    if (this.finaleUi || this.transitioning) return;
    // 已展示过终章（finaleSeen 已写）就不再自动弹；回顾走 review=true 不受此限。
    if (!review && !shouldShowFinale(this.save)) return;
    const profile = buildHonorProfile(this.save);
    const root = this.add.container(0, 0).setDepth(500).setAlpha(0);
    const scrim = this.add
      .rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0x030b13, 0.88)
      .setInteractive();
    root.add(scrim);
    const p = { x: 48, y: 300, width: 624, height: 700 };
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
    root.add(panelG);
    root.add(
      this.add
        .text(360, 372, '八 十 一 难 圆 满', {
          fontFamily: FONTS.title,
          fontSize: '52px',
          fontStyle: 'bold',
          color: '#ffe2a0',
        })
        .setOrigin(0.5)
        .setShadow(0, 4, 'rgba(0, 0, 0, 0.6)', 8),
    );
    root.add(
      this.add
        .text(360, 438, '灵山在望 · 功成圆满 · 归真问心', {
          fontFamily: FONTS.body,
          fontSize: '22px',
          color: '#c6d4de',
        })
        .setOrigin(0.5),
    );
    const lines = [
      `已点亮 ${profile.litCount} / 81 难`,
      `三档圆满 ${profile.perfectCount} 关`,
      `地狱通关 ${profile.hellClearCount} 关 · 原始全对 ${profile.hellRawPerfectCount} 关`,
      `荣誉 ${profile.honor} · 称号「${profile.title}」`,
    ];
    root.add(
      this.add
        .text(360, 536, lines.join('\n'), {
          fontFamily: FONTS.body,
          fontSize: '24px',
          color: '#f5e7c3',
          align: 'center',
          lineSpacing: 18,
        })
        .setOrigin(0.5, 0),
    );
    root.add(
      this.add
        .text(360, 762, '终章演出与正式取经动画属第三阶段', {
          fontFamily: FONTS.body,
          fontSize: '17px',
          color: '#9fb2c0',
        })
        .setOrigin(0.5),
    );
    const close = createButton(this, {
      x: 360,
      y: 912,
      width: 380,
      height: 72,
      label: review ? '归去舆图' : '圆满归真 · 归去舆图',
      variant: 'primary',
      fontSize: 27,
      parent: root,
      onClick: () => this.closeFinaleCard(),
    });
    root.add(close.container);
    this.finaleUi = { root };
    this.finaleCloseButton = close;

    if (!review && shouldShowFinale(this.save)) {
      const store = runtime.saveStore;
      if (store) {
        const marked = markFinaleSeen(this.save);
        const ok = store.save(marked);
        if (ok) {
          this.save = store.load();
          this.ensureFinaleReviewButton();
        } else {
          showToast(this, '终章状态未能保存，下次进入仍会展示', { y: 1128, duration: 2600 });
        }
      }
    }
    this.tweens.add({ targets: root, alpha: 1, duration: 200, ease: 'Sine.easeOut' });
    this.updateDebugMap();
  }

  /** 终章已读后即时出现「终章回顾」按钮（不用等重进舆图）。 */
  private ensureFinaleReviewButton(): void {
    if (this.finaleReviewButton) return;
    if (getLitCount(this.save) < TOTAL_LEVELS || shouldShowFinale(this.save)) return;
    this.finaleReviewButton = createButton(this, {
      x: 590,
      y: 1244,
      width: 196,
      height: 40,
      label: '终章回顾',
      variant: 'ghost',
      fontSize: 17,
      plain: true,
      onClick: () => this.showFinaleCard(true),
    });
  }

  private closeFinaleCard(): void {
    if (!this.finaleUi) return;
    const root = this.finaleUi.root;
    this.finaleUi = null;
    this.finaleCloseButton = undefined;
    root.destroy(true);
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

  private celebrateJustCleared(info: ClearedInfo): void {
    const view = this.nodeViewById.get(info.nan);
    if (!view) return;
    // 若目标节点不在视口内（本阶段 1–10 均可见），滚动到其附近。
    const yNow = this.screenY(view.layout.y);
    if (yNow < VIEW_TOP + 90 || yNow > VIEW_BOTTOM - 110) {
      this.setScroll(view.layout.y - VIEW_HEIGHT / 2 + 40);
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

    const litCount = getLitCount(this.save);
    const cleared = getClearedDifficulties(this.save, info.nan);
    const nextNan = info.nan + 1;
    const nextUnlocked = info.nan < TOTAL_LEVELS && isLevelUnlocked(this.save, nextNan);
    const gradeText =
      info.score !== undefined && info.stars !== undefined
        ? `${info.score.toFixed(1)} 分 · ${info.stars.toFixed(1)}★`
        : '';
    const justLit = info.levelJustLit === true;
    let message: string;
    if (justLit && litCount >= TOTAL_LEVELS) {
      message = '第 81 难已点亮 · 八十一难圆满';
    } else if (justLit && nextUnlocked) {
      // 仅在「首次点亮该难」时提示解锁下一难，重复挑战/补全其它难度不再重复报解锁。
      message = `第 ${pad2(info.nan)} 难已点亮${gradeText ? ` · ${gradeText}` : ''} · 第 ${pad2(nextNan)} 难已解锁`;
    } else if (justLit) {
      message = `第 ${pad2(info.nan)} 难已点亮${gradeText ? ` · ${gradeText}` : ''}`;
    } else if (cleared.length >= DIFFICULTY_ORDER.length) {
      message = `第 ${pad2(info.nan)} 难「${view.level.name}」三难皆明${gradeText ? ` · ${gradeText}` : ''}`;
    } else {
      message = `第 ${pad2(info.nan)} 难「${view.level.name}」已通关${gradeText ? ` · ${gradeText}` : ''}`;
    }
    showToast(this, message, { y: 1124, duration: 2800 });
    if (info.finalePending === true && shouldShowFinale(this.save)) {
      this.time.delayedCall(3100, () => this.showFinaleCard(false));
    }
  }

  private showFatalError(message: string): void {
    console.error(`[西行问道] ${message}`);
    resetDebugScene('BootError', '舆图未展');
    patchDebug({ scene: 'BootError', title: '舆图未展', error: message });
    this.add
      .text(360, 600, message, {
        fontFamily: FONTS.body,
        fontSize: '24px',
        color: CSS.mistPale,
        align: 'center',
        wordWrap: { width: 560 },
      })
      .setOrigin(0.5);
    this.add
      .text(360, 690, '刷新页面或返回山门重试', {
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
    const cleared = getClearedDifficulties(this.save, nan);
    const options: DebugDifficultyOption[] = DIFFICULTY_ORDER.map((difficulty, index) => {
      const rect = MODAL.cards[index]!;
      return {
        difficulty,
        count: DIFFICULTY_RULES[difficulty].count,
        selected: this.modalSelected === difficulty,
        cleared: cleared.includes(difficulty),
        bestScore: getBestScore(this.save, nan, difficulty),
        bestStars: getBestStars(this.save, nan, difficulty),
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
    const recommended = getRecommendedNan(this.save);
    const nodes: DebugMapNode[] = this.layout.nodes.map((node) => {
      const view = this.nodeViewById.get(node.nan);
      const clearedDifficulties = getClearedDifficulties(this.save, node.nan);
      const unlocked = isLevelUnlocked(this.save, node.nan);
      const cleared = unlocked && clearedDifficulties.length > 0;
      return {
        id: node.nan,
        name: view?.level.name ?? '',
        x: node.x,
        y: this.screenY(node.y),
        width: unlocked ? 104 : 92,
        height: unlocked ? 124 : 110,
        unlocked,
        lockReason: unlocked ? null : 'progress',
        clickable: unlocked,
        cleared,
        clearedDifficulties: cleared ? clearedDifficulties : [],
        suggested: unlocked && !cleared && node.nan === recommended,
        bestStars: cleared ? getLevelBestStars(this.save, node.nan) : null,
      };
    });
    const map: DebugMap = {
      nodes,
      scroll: this.scroll,
      maxScroll: this.layout.maxScroll,
      contentHeight: this.layout.contentHeight,
      viewportTop: VIEW_TOP,
      viewportBottom: VIEW_BOTTOM,
      modal: this.buildDebugModal(),
      brief: this.briefUi
        ? {
            nan: this.briefUi.nan,
            levelName: this.nodeViewById.get(this.briefUi.nan)?.level.name ?? '',
            cast: getLevelCast(this.briefUi.nan, this.nodeViewById.get(this.briefUi.nan)?.level.characters ?? '').cast,
            foe: getLevelCast(this.briefUi.nan, this.nodeViewById.get(this.briefUi.nan)?.level.characters ?? '').foe,
          }
        : null,
      finale: this.finaleUi
        ? {
            visible: true,
            litCount: getLitCount(this.save),
            perfectCount: this.save.perfect.length,
            close: this.finaleCloseButton ? { ...this.finaleCloseButton.rect, enabled: true } : null,
          }
        : null,
      jumpOpen: this.jumpUi !== null,
    };
    const buttons: Record<string, DebugButton> = {};
    if (this.backButton) buttons.back = { ...this.backButton.rect, enabled: true };
    if (this.locateButton) buttons.locate = { ...this.locateButton.rect, enabled: true };
    if (this.jumpButton) buttons.jump = { ...this.jumpButton.rect, enabled: true };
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
      error: null,
    });
  }
}
