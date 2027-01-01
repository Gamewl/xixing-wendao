import Phaser from 'phaser';
import type {
  DebugCombatQuestionTextFit,
  DebugCombatTextFitBox,
  DebugCombatTextFitOption,
  Rect,
} from '../app/debug';
import {
  buildQuestionHeader,
  calibratedLineSpacing,
  clampQuestionScroll,
  computeQuestionPanelLayout,
  defaultQuestionMeasure,
  resolveQuestionOptionRects,
  textBlockFits,
  type QuestionKind,
  type QuestionMeasure,
  type QuestionHeaderIconInput,
  type QuestionOptionLayout,
  type QuestionPanelLayout,
  type QuestionPanelOptionInput,
} from './combatQuestionLayout';
import {
  createButton,
  drawCornerBrackets,
  drawDiamond,
  drawDivider,
  drawPanel,
  type ButtonHandle,
} from './components';
import { createEntryBadge } from './entryIcons';
import { rarityTone, type EntryIconSpec } from './entryIconMeta';
import { CSS, FONTS } from './theme';

export * from './combatQuestionLayout';
export { buildQuestionHeader, computeQuestionPanelLayout };

/**
 * V2.4 固定单一题卷（Phaser 组件）：
 * - 固定位置（默认 x 340..940，y 130..680，安全区 24px 内），不跟随角色移动；
 * - 行动/防守/技能/神通/宝物共用同一组件，仅切头部、配色与是否显示「跳过防守」；
 * - 玄墨/暗青底 + 描金细线 + 回纹角花 + 云纹 + 朱砂印章 + 米白正文；
 * - 2×2 等宽卡片优先；超长改 4 行列表；仍放不下时启用可滚动题卷（滚轮 / 上下键 / 拖动滚动条）；
 * - 作答即锁（选项/跳过/滚动全部失效）；答对/答错/跳过在题卷内显示盖章反馈，时长由场景控制。
 */

export type QuestionFeedbackState = 'none' | 'correct' | 'wrong' | 'skipped';

export interface QuestionPanelOptions {
  kind: QuestionKind;
  /** 头部上下文（buildQuestionHeader().header） */
  header: string;
  /** V2.4.1：头部条目图标（技能/宝物/神通/道具；显示于头部文案左侧） */
  headerIcon?: QuestionHeaderIconInput;
  seal?: string;
  stem: string;
  options: readonly QuestionPanelOptionInput[];
  skipLabel?: string;
  reducedMotion: boolean;
  fastCombat: boolean;
  measureText?: QuestionMeasure;
  onAnswer: (correct: boolean, optionIndex: number | null, skipped: boolean) => void;
  onCancel: () => void;
  /** 滚动后通知场景刷新调试快照 */
  onScroll?: () => void;
}

export interface QuestionPanelDebugInfo {
  panelRect: Rect;
  locked: boolean;
  layout: 'grid' | 'list';
  scrollable: boolean;
  feedback: QuestionFeedbackState;
  skipRect: Rect | null;
  scrollOffset: number;
  maxScroll: number;
  /** V2.4：Phaser Text 实测贴合（题干/选项/头部/帮助 vs 卡片/底板；防多行溢出回归） */
  textFit: DebugCombatQuestionTextFit;
}

export interface QuestionPanelHandle {
  readonly root: Phaser.GameObjects.Container;
  readonly layout: QuestionPanelLayout;
  readonly scrollable: boolean;
  readonly locked: boolean;
  readonly feedback: QuestionFeedbackState;
  /** 立即锁定全部输入（选项/跳过/滚动）；幂等。 */
  lock(): void;
  /** 在题卷内显示答对/答错/跳过盖章反馈（180–240ms 由场景计时；减弱/快速传 immediate）。 */
  showFeedback(correct: boolean, skipped: boolean, optionIndex: number | null, immediate: boolean): void;
  scrollBy(delta: number): void;
  setScroll(offset: number): void;
  /** 处理滚动键（↑↓/PageUp/PageDown/Home/End）；返回 true 表示已消费。 */
  handleScrollKey(event: KeyboardEvent): boolean;
  /** 当前可见点击区（滚动后裁剪到视口；不可见项为视口底边零高矩形）。 */
  getOptionRects(): Rect[];
  getDebugInfo(): QuestionPanelDebugInfo;
  destroy(): void;
}

type CardVisualState = 'idle' | 'hover' | 'pressed' | 'disabled' | 'correct' | 'wrong';

interface CardPalette {
  fill: number;
  fillAlpha: number;
  border: number;
  borderAlpha: number;
  text: string;
  badgeFill: number;
  badgeText: string;
  badgeBorder: number;
}

const CARD_PALETTES: Record<CardVisualState, CardPalette> = {
  idle: {
    fill: 0x102b40, fillAlpha: 0.96, border: 0xcaa45c, borderAlpha: 0.72, text: '#f4ecd8',
    badgeFill: 0xd4a017, badgeText: '#1a1206', badgeBorder: 0xffe6a6,
  },
  hover: {
    fill: 0x17405c, fillAlpha: 0.98, border: 0xffe08a, borderAlpha: 1, text: '#fff6e0',
    badgeFill: 0xffd76b, badgeText: '#1a1206', badgeBorder: 0xfff3cf,
  },
  pressed: {
    fill: 0x0a2032, fillAlpha: 0.98, border: 0xd4a017, borderAlpha: 1, text: '#fff3d9',
    badgeFill: 0xb8860b, badgeText: '#1a1206', badgeBorder: 0xe9c06a,
  },
  disabled: {
    fill: 0x0b1d2c, fillAlpha: 0.9, border: 0x3c5166, borderAlpha: 0.55, text: '#7f92a3',
    badgeFill: 0x31485b, badgeText: '#9fb0c0', badgeBorder: 0x4a6076,
  },
  correct: {
    fill: 0x113f36, fillAlpha: 0.98, border: 0x6fe0b8, borderAlpha: 1, text: '#eafff5',
    badgeFill: 0x55b99f, badgeText: '#06231b', badgeBorder: 0xd8fff4,
  },
  wrong: {
    fill: 0x3a1822, fillAlpha: 0.98, border: 0xff8a7a, borderAlpha: 1, text: '#ffe9e5',
    badgeFill: 0xd9483f, badgeText: '#fff0ee', badgeBorder: 0xffc4b8,
  },
};

// ---------------------------------------------------------------------------
// 硬边像素装饰（Graphics）
// ---------------------------------------------------------------------------

function drawIconCheck(g: Phaser.GameObjects.Graphics, cx: number, cy: number, size: number, color: number, width?: number): void {
  g.lineStyle(width ?? Math.max(3.5, size * 0.19), color, 1);
  g.beginPath();
  g.moveTo(cx - size * 0.4, cy + size * 0.02);
  g.lineTo(cx - size * 0.1, cy + size * 0.32);
  g.lineTo(cx + size * 0.44, cy - size * 0.34);
  g.strokePath();
}

function drawIconCross(g: Phaser.GameObjects.Graphics, cx: number, cy: number, size: number, color: number, width?: number): void {
  g.lineStyle(width ?? Math.max(3.5, size * 0.19), color, 1);
  g.beginPath();
  g.moveTo(cx - size * 0.34, cy - size * 0.34);
  g.lineTo(cx + size * 0.34, cy + size * 0.34);
  g.moveTo(cx + size * 0.34, cy - size * 0.34);
  g.lineTo(cx - size * 0.34, cy + size * 0.34);
  g.strokePath();
}

/** 回纹角花：自面板内角向内的方形螺旋折线（硬边像素风）。 */
function drawMeanderCorner(
  g: Phaser.GameObjects.Graphics,
  cornerX: number,
  cornerY: number,
  dirX: number,
  dirY: number,
  size: number,
  color: number,
  alpha: number,
): void {
  const points: [number, number][] = [
    [0, 1],
    [0, 0],
    [1, 0],
    [1, 0.82],
    [0.26, 0.82],
    [0.26, 0.26],
    [0.74, 0.26],
    [0.74, 0.58],
    [0.5, 0.58],
  ];
  g.lineStyle(1.5, color, alpha);
  g.beginPath();
  points.forEach(([u, v], index) => {
    const x = cornerX + dirX * u * size;
    const y = cornerY + dirY * v * size;
    if (index === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  });
  g.strokePath();
}

/** 云纹：三叠硬边小云头（用于分隔线两端与面板角饰）。 */
function drawCloudCurl(g: Phaser.GameObjects.Graphics, x: number, y: number, dir: 1 | -1, color: number, alpha: number): void {
  g.fillStyle(color, alpha);
  g.fillRect(x - dir * 2, y - 1.5, 12, 3);
  g.fillRect(x + dir * 8, y - 5, 7, 4);
  g.fillRect(x + dir * 15, y - 8, 5, 4);
  g.fillStyle(color, alpha * 0.7);
  g.fillRect(x + dir * 20, y - 4, 4, 3);
}

function drawQuestionChrome(g: Phaser.GameObjects.Graphics, layout: QuestionPanelLayout, accent: number): void {
  const left = layout.panelLeft;
  const top = layout.panelTop;
  const width = layout.panelWidth;
  const height = layout.panelHeight;
  const right = left + width;
  const bottom = top + height;

  // 玄墨/暗青底、描金细线、投影、四角回纹（不截断文字；面板内 24px 安全边距）
  drawPanel(g, {
    x: left, y: top, width, height,
    fill: 0x07141f, fillAlpha: 0.974,
    border: 0xd4a017, borderAlpha: 0.92, borderWidth: 2.2, radius: 18,
    shadow: true, shadowAlpha: 0.56,
    innerBorder: true, innerBorderAlpha: 0.32, innerInset: 7,
    corners: false,
  });
  // 内层暗青渐变（硬边分层，替代渐变）
  g.fillStyle(0x0b2233, 0.72);
  g.fillRoundedRect(left + 8, top + 8, width - 16, height - 16, 13);
  g.fillStyle(0x0e2b3f, 0.58);
  g.fillRoundedRect(left + 10, top + 10, width - 20, 76, 11);
  g.fillStyle(accent, 0.08);
  g.fillRoundedRect(left + 10, top + 10, width - 20, 40, 11);
  g.fillStyle(0x0a1e2e, 0.55);
  g.fillRoundedRect(left + 10, top + 86, width - 20, height - 96, 9);
  // 顶部描金高光线 + 底部装饰线
  g.lineStyle(1, 0xffe6a6, 0.28);
  g.beginPath();
  g.moveTo(left + 26, top + 10.5);
  g.lineTo(right - 26, top + 10.5);
  g.strokePath();
  // 左右中点小菱形
  drawDiamond(g, left + 9, top + height / 2, 3.5, 0xffd76b, 0.72);
  drawDiamond(g, right - 9, top + height / 2, 3.5, 0xffd76b, 0.72);
  // 四角回纹 + 描金括号
  drawCornerBrackets(g, left + 8, top + 8, width - 16, height - 16, 0xffd76b, 0.78, 22);
  const inset = 19;
  drawMeanderCorner(g, left + inset, top + inset, 1, 1, 14, 0xf5d992, 0.62);
  drawMeanderCorner(g, right - inset, top + inset, -1, 1, 14, 0xf5d992, 0.62);
  drawMeanderCorner(g, left + inset, bottom - inset, 1, -1, 14, 0xf5d992, 0.62);
  drawMeanderCorner(g, right - inset, bottom - inset, -1, -1, 14, 0xf5d992, 0.62);

  // 头部与题干之间的分隔线 + 云纹
  drawDivider(g, left + 30, right - 30, layout.dividerY, 0xd4a017, 0.55);
  drawCloudCurl(g, left + 26, layout.dividerY, 1, 0xf5d992, 0.65);
  drawCloudCurl(g, right - 26, layout.dividerY, -1, 0xf5d992, 0.65);

  // 题干底板：暗青纸笺 + 左侧主题色竖线 + 细描金
  const plate = layout.stemPlate;
  const plateLeft = plate.x - plate.width / 2;
  const plateTop = plate.y - plate.height / 2;
  g.fillStyle(0x0a2133, 0.86);
  g.fillRoundedRect(plateLeft, plateTop, plate.width, plate.height, 10);
  g.lineStyle(1.3, accent, 0.42);
  g.strokeRoundedRect(plateLeft, plateTop, plate.width, plate.height, 10);
  g.lineStyle(1, 0xd4a017, 0.22);
  g.strokeRoundedRect(plateLeft + 4, plateTop + 4, plate.width - 8, plate.height - 8, 7);
  g.fillStyle(accent, 0.9);
  g.fillRoundedRect(plateLeft + 6, plateTop + 10, 3, Math.max(8, plate.height - 20), 2);
  drawDiamond(g, plateLeft + plate.width - 12, plateTop + 10, 3, 0xffd76b, 0.55);
  drawDiamond(g, plateLeft + 12, plateTop + plate.height - 10, 3, 0xffd76b, 0.4);
}

// ---------------------------------------------------------------------------
// 组件
// ---------------------------------------------------------------------------

export function createQuestionPanel(scene: Phaser.Scene, config: QuestionPanelOptions): QuestionPanelHandle {
  const layout = computeQuestionPanelLayout({
    kind: config.kind,
    header: config.header,
    seal: config.seal,
    headerIcon: config.headerIcon,
    stem: config.stem,
    options: config.options,
    skipLabel: config.skipLabel,
    measureText: config.measureText,
  });
  const measure = config.measureText ?? defaultQuestionMeasure;
  const reduced = config.reducedMotion || config.fastCombat;
  const root = scene.add.container(0, 0).setDepth(400).setAlpha(reduced ? 1 : 0);
  let destroyed = false;
  let locked = false;
  let feedbackState: QuestionFeedbackState = 'none';
  let scrollOffset = 0;
  let dragging = false;
  const timers: Phaser.Time.TimerEvent[] = [];
  const tweens: Phaser.Tweens.Tween[] = [];
  let rootFadeTween: Phaser.Tweens.Tween | null = null;
  // 实测贴合（textFit）所需的文本引用（创建后赋值；均为 root 直接子节点，坐标即设计坐标）
  let headerText: Phaser.GameObjects.Text | null = null;
  let stemText: Phaser.GameObjects.Text | null = null;
  let helpText: Phaser.GameObjects.Text | null = null;

  // ---- 静态外框与头部 ----
  const chrome = scene.add.graphics();
  drawQuestionChrome(chrome, layout, 0xffd76b);
  root.add(chrome);

  // 左侧朱砂小印「问」
  {
    const seal = scene.add.container(layout.sealRect.x, layout.sealRect.y).setAngle(-4);
    const sg = scene.add.graphics();
    sg.fillStyle(0x1a0709, 0.4);
    sg.fillRoundedRect(-14, -13, 32, 32, 6);
    sg.fillStyle(0xb32337, 1);
    sg.fillRoundedRect(-16, -16, 32, 32, 6);
    sg.lineStyle(1.5, 0xf0c879, 0.92);
    sg.strokeRoundedRect(-13, -13, 26, 26, 4);
    const st = scene.add
      .text(0, 0, '问', { fontFamily: FONTS.kai, fontSize: '20px', fontStyle: 'bold', color: '#ffe8b2' })
      .setOrigin(0.5);
    seal.add([sg, st]);
    root.add(seal);
  }
  // 题签：「问道题卷 · 攻/技/宝/通/守」
  {
    const prefix = '问道题卷';
    const prefixWidth = measure(prefix, layout.title.fontSize, 'title', 'bold');
    const prefixText = scene.add
      .text(layout.title.x, layout.title.y, prefix, {
        fontFamily: FONTS.title, fontSize: `${layout.title.fontSize}px`, fontStyle: 'bold', color: CSS.goldPale,
      })
      .setOrigin(0, 0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.65)', 4);
    const suffixText = scene.add
      .text(layout.title.x + prefixWidth + 10, layout.title.y, `· ${layout.seal}`, {
        fontFamily: FONTS.title, fontSize: `${layout.title.fontSize}px`, fontStyle: 'bold', color: config.kind === 'defense' ? '#ffb7a6' : '#ffd76b',
      })
      .setOrigin(0, 0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.65)', 4);
    root.add([prefixText, suffixText]);
  }
  // 右上朱砂小印「西行」
  {
    const stamp = scene.add.container(layout.stamp.x, layout.stamp.y).setAngle(6);
    const sg = scene.add.graphics();
    sg.fillStyle(0x1a0709, 0.35);
    sg.fillRoundedRect(-14, -13, 32, 32, 6);
    sg.fillStyle(0x8f1c2e, 0.96);
    sg.fillRoundedRect(-16, -16, 32, 32, 6);
    sg.lineStyle(1.4, 0xf0c879, 0.85);
    sg.strokeRoundedRect(-13, -13, 26, 26, 4);
    const st = scene.add
      .text(0, 0, '西\n行', { fontFamily: FONTS.kai, fontSize: '12px', fontStyle: 'bold', color: '#ffe8b2', align: 'center', lineSpacing: -3 })
      .setOrigin(0.5);
    stamp.add([sg, st]);
    root.add(stamp);
  }

  // 头部上下文（判定角色/来敌，完整换行不截断）
  // 行距校准：lineSpacing=0 创建 → naturalPitch = 实测高度 / 行数 → 补足到布局 targetLineHeight。
  if (layout.header.icon) {
    const iconLayout = layout.header.icon;
    const badge = createEntryBadge(
      scene,
      {
        kind: iconLayout.kind,
        id: iconLayout.id,
        name: iconLayout.name,
        rarity: iconLayout.rarity as EntryIconSpec['rarity'],
        // 仅宝物带稀有度色调；技能/神通/道具不覆盖映射表色调（与菜单/招式名三处一致）。
        ...(iconLayout.rarity ? { tone: rarityTone(iconLayout.rarity) } : {}),
      },
      iconLayout.size,
    );
    badge.container.setPosition(iconLayout.x, iconLayout.y);
    root.add(badge.container);
  }
  {
    headerText = scene.add
      .text(layout.header.x, layout.header.y - layout.header.lineHeight / 2, layout.header.lines.join('\n'), {
        fontFamily: FONTS.title,
        fontSize: `${layout.header.fontSize}px`,
        fontStyle: 'bold',
        color: layout.header.accentCss,
        align: 'left',
        lineSpacing: 0,
      })
      .setOrigin(0, 0)
      .setShadow(0, 2, 'rgba(0,0,0,0.7)', 4);
    headerText.setLineSpacing(calibratedLineSpacing(headerText.height, layout.header.lines.length, layout.header.lineHeight));
    root.add(headerText);
  }

  // 题干（完整换行、无省略号）：top = 首行中心 - 布局行高/2（首行中心→顶），实测行距校准到布局行高。
  {
    stemText = scene.add
      .text(layout.stem.x, layout.stem.y - layout.stem.lineHeight / 2, layout.stem.lines.join('\n'), {
        fontFamily: FONTS.title,
        fontSize: `${layout.stem.fontSize}px`,
        fontStyle: 'bold',
        color: '#fff6e0',
        align: 'left',
        lineSpacing: 0,
      })
      .setOrigin(0, 0)
      .setShadow(0, 2, 'rgba(0,0,0,0.78)', 5);
    stemText.setLineSpacing(calibratedLineSpacing(stemText.height, layout.stem.lines.length, layout.stem.lineHeight));
    root.add(stemText);
  }

  // 帮助行（题卷内，保持 top 锚定；行距按实测自然行高校准）
  {
    const helpTop = layout.help.y - layout.help.height / 2;
    helpText = scene.add
      .text(layout.help.x, helpTop, layout.help.lines.join('\n'), {
        fontFamily: FONTS.body,
        fontSize: `${layout.help.fontSize}px`,
        color: '#a9c6da',
        align: layout.help.align,
        lineSpacing: 0,
      })
      .setOrigin(layout.help.align === 'center' ? 0.5 : 0, 0);
    helpText.setLineSpacing(calibratedLineSpacing(helpText.height, layout.help.lines.length, layout.help.lineHeight));
    root.add(helpText);
  }

  // ---- 选项区（可滚动时裁剪到视口） ----
  const contentRoot = scene.add.container(0, 0);
  root.add(contentRoot);
  let maskShape: Phaser.GameObjects.Graphics | null = null;
  let geometryMask: Phaser.Display.Masks.GeometryMask | null = null;
  if (layout.scrollable) {
    maskShape = scene.make.graphics({ x: 0, y: 0 }, false);
    maskShape.fillStyle(0xffffff, 1);
    const clipLeft = layout.panelLeft + 16;
    const clipTop = layout.viewport.y - layout.viewport.height / 2 - 8;
    maskShape.fillRect(clipLeft, clipTop, layout.panelWidth - 32, layout.viewport.height + 16);
    geometryMask = maskShape.createGeometryMask();
    contentRoot.setMask(geometryMask);
  }

  const pointInViewport = (x: number, y: number): boolean => {
    if (!layout.scrollable) return true;
    const left = layout.viewport.x - layout.viewport.width / 2 - 2;
    const right = layout.viewport.x + layout.viewport.width / 2 + 2;
    const top = layout.viewport.y - layout.viewport.height / 2 - 2;
    const bottom = layout.viewport.y + layout.viewport.height / 2 + 2;
    return x >= left && x <= right && y >= top && y <= bottom;
  };

  interface CardView {
    option: QuestionOptionLayout;
    isCorrect: boolean;
    container: Phaser.GameObjects.Container;
    graphics: Phaser.GameObjects.Graphics;
    keyText: Phaser.GameObjects.Text;
    optionText: Phaser.GameObjects.Text;
    zone: Phaser.GameObjects.Zone;
    state: CardVisualState;
    setState(next: CardVisualState): void;
  }

  const cards: CardView[] = layout.options.map((option, index) => {
    const input = config.options[index]!;
    const container = scene.add.container(option.rect.x, option.rect.y);
    const graphics = scene.add.graphics();
    const keyText = scene.add
      .text(option.badgeX - option.rect.x, option.badgeY - option.rect.y, option.displayKey, {
        fontFamily: FONTS.title, fontSize: '15px', fontStyle: 'bold', color: '#1a1206',
      })
      .setOrigin(0.5);
    // 行距按 Phaser 实测自然行高校准；垂直居中以 origin(0,0.5) 置于卡片中心（textY）由 Phaser 按实际高度居中，
    // 不再用「字号×行数」估算文本高度（估算会低估实际行高，导致 6 行文本溢出卡片）。
    const optionText = scene.add
      .text(option.textX - option.rect.x, option.textY - option.rect.y, option.lines.join('\n'), {
        fontFamily: FONTS.body,
        fontSize: `${option.fontSize}px`,
        color: '#f4ecd8',
        align: 'left',
        lineSpacing: 0,
      })
      .setOrigin(0, 0.5);
    optionText.setLineSpacing(calibratedLineSpacing(optionText.height, option.lines.length, option.lineHeight));
    container.add([graphics, keyText, optionText]);
    contentRoot.add(container);
    const zone = scene.add
      .zone(option.rect.x, option.rect.y, option.cardWidth, option.cardHeight)
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    contentRoot.add(zone);

    const card: CardView = {
      option,
      isCorrect: Boolean(input.isCorrect),
      container,
      graphics,
      keyText,
      optionText,
      zone,
      state: 'idle',
      setState(next: CardVisualState) {
        if (card.state === next) return;
        card.state = next;
        redrawCard(card);
      },
    };

    const redrawCard = (view: CardView): void => {
      const palette = CARD_PALETTES[view.state];
      const w = view.option.cardWidth;
      const h = view.option.cardHeight;
      const hw = w / 2;
      const hh = h / 2;
      const g2 = view.graphics;
      g2.clear();
      // 投影 + 底板
      g2.fillStyle(0x01070c, 0.42);
      g2.fillRoundedRect(-hw + 1, -hh + 3, w, h, 12);
      g2.fillStyle(palette.fill, palette.fillAlpha);
      g2.fillRoundedRect(-hw, -hh, w, h, 12);
      // 顶部柔光
      g2.fillStyle(0xffffff, view.state === 'disabled' ? 0.018 : 0.055);
      g2.fillRoundedRect(-hw + 3, -hh + 3, w - 6, Math.min(20, h * 0.42), 8);
      // 描边（状态色）
      const strong = view.state === 'hover' || view.state === 'correct' || view.state === 'wrong';
      g2.lineStyle(strong ? 2.4 : 1.6, palette.border, palette.borderAlpha);
      g2.strokeRoundedRect(-hw, -hh, w, h, 12);
      g2.lineStyle(1, palette.border, view.state === 'disabled' ? 0.12 : 0.22);
      g2.strokeRoundedRect(-hw + 4, -hh + 4, w - 8, h - 8, 9);
      // 左侧主题色竖条（硬边像素）
      const stripColor =
        view.state === 'correct' ? 0x6fe0b8 : view.state === 'wrong' ? 0xff8a7a : view.state === 'disabled' ? 0x3c5166 : 0xd4a017;
      g2.fillStyle(stripColor, view.state === 'disabled' ? 0.35 : 0.85);
      g2.fillRoundedRect(-hw + 5, -hh + 11, 3, Math.max(8, h - 22), 2);
      // 选项键徽章
      const bx = view.option.badgeX - view.option.rect.x;
      const by = view.option.badgeY - view.option.rect.y;
      g2.fillStyle(palette.badgeFill, 1);
      g2.fillCircle(bx, by, 13);
      g2.lineStyle(1.4, palette.badgeBorder, 0.95);
      g2.strokeCircle(bx, by, 13);
      if (view.state === 'correct') drawIconCheck(g2, bx, by, 15, 0x06231b, 3.2);
      else if (view.state === 'wrong') drawIconCross(g2, bx, by, 12, 0x2a0707, 3.2);
      // 文字
      view.keyText
        .setVisible(view.state !== 'correct' && view.state !== 'wrong')
        .setColor(palette.badgeText);
      view.optionText.setColor(palette.text);
      view.container.setScale(view.state === 'hover' ? 1.01 : view.state === 'pressed' ? 0.985 : 1);
    };

    zone.on('pointerover', () => {
      if (locked || destroyed) return;
      if (card.state === 'idle') card.setState('hover');
    });
    zone.on('pointerout', () => {
      if (locked || destroyed) return;
      if (card.state === 'hover' || card.state === 'pressed') card.setState('idle');
    });
    zone.on('pointerdown', () => {
      if (locked || destroyed) return;
      card.setState('pressed');
    });
    zone.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (locked || destroyed) return;
      if (!pointInViewport(pointer.x, pointer.y)) {
        card.setState('idle');
        return;
      }
      card.setState('hover');
      config.onAnswer(card.isCorrect, index, false);
    });
    redrawCard(card);
    return card;
  });

  // ---- 跳过防守（仅在题卷内；行动题不存在） ----
  let skipButton: ButtonHandle | null = null;
  if (layout.skip) {
    skipButton = createButton(scene, {
      x: layout.skip.rect.x,
      y: layout.skip.rect.y,
      width: layout.skip.rect.width,
      height: layout.skip.rect.height,
      label: layout.skip.label,
      variant: 'ghost',
      fontSize: layout.skip.fontSize,
      plain: true,
      parent: root,
      onClick: () => {
        if (locked || destroyed) return;
        config.onAnswer(false, null, true);
      },
    });
  }

  // ---- 滚动条（可滚动时） ----
  const scrollbarGraphics = scene.add.graphics();
  root.add(scrollbarGraphics);
  let trackZone: Phaser.GameObjects.Zone | null = null;
  const redrawScrollbar = (): void => {
    scrollbarGraphics.clear();
    const bar = layout.scrollbar;
    if (!bar) return;
    const trackLeft = bar.track.x - bar.track.width / 2;
    const trackTop = bar.track.y - bar.track.height / 2;
    scrollbarGraphics.fillStyle(0x06121f, 0.82);
    scrollbarGraphics.fillRoundedRect(trackLeft, trackTop, bar.track.width, bar.track.height, 4);
    scrollbarGraphics.lineStyle(1, 0xd4a017, 0.4);
    scrollbarGraphics.strokeRoundedRect(trackLeft, trackTop, bar.track.width, bar.track.height, 4);
    // 上下箭头（硬边小三角）
    drawDiamond(scrollbarGraphics, bar.track.x, trackTop - 1, 3, 0xffd76b, 0.85);
    drawDiamond(scrollbarGraphics, bar.track.x, trackTop + bar.track.height + 1, 3, 0xffd76b, 0.85);
    const travel = Math.max(1, bar.track.height - bar.thumbHeight);
    const ratio = layout.maxScroll > 0 ? scrollOffset / layout.maxScroll : 0;
    const thumbTop = trackTop + ratio * travel;
    scrollbarGraphics.fillStyle(0xd4a017, 0.95);
    scrollbarGraphics.fillRoundedRect(trackLeft - 1, thumbTop, bar.track.width + 2, bar.thumbHeight, 5);
    scrollbarGraphics.lineStyle(1, 0xffe6a6, 0.85);
    scrollbarGraphics.strokeRoundedRect(trackLeft - 1, thumbTop, bar.track.width + 2, bar.thumbHeight, 5);
    scrollbarGraphics.fillStyle(0x7c5310, 0.8);
    scrollbarGraphics.fillRect(bar.track.x - 1.5, thumbTop + bar.thumbHeight / 2 - 6, 3, 12);
  };
  if (layout.scrollbar) {
    const bar = layout.scrollbar;
    trackZone = scene.add
      .zone(bar.track.x, bar.track.y, 30, bar.track.height)
      .setOrigin(0.5)
      .setInteractive({ useHandCursor: true });
    root.add(trackZone);
    trackZone.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (locked || destroyed) return;
      dragging = true;
      applyTrackPointer(pointer.y);
    });
  }
  const applyTrackPointer = (pointerY: number): void => {
    const bar = layout.scrollbar;
    if (!bar || layout.maxScroll <= 0) return;
    const trackTop = bar.track.y - bar.track.height / 2;
    const travel = Math.max(1, bar.track.height - bar.thumbHeight);
    const ratio = (pointerY - trackTop - bar.thumbHeight / 2) / travel;
    setScroll(ratio * layout.maxScroll);
  };
  const onPointerMove = (pointer: Phaser.Input.Pointer): void => {
    if (!dragging || locked || destroyed) return;
    applyTrackPointer(pointer.y);
  };
  const onPointerUp = (): void => {
    dragging = false;
  };
  const onWheel = (pointer: Phaser.Input.Pointer, _objects: unknown, _deltaX: number, deltaY: number): void => {
    if (locked || destroyed || !layout.scrollable) return;
    const px = pointer.x;
    const py = pointer.y;
    const left = layout.panelLeft - 8;
    const right = layout.panelLeft + layout.panelWidth + 8;
    const top = layout.panelTop - 8;
    const bottom = layout.panelTop + layout.panelHeight + 8;
    if (px < left || px > right || py < top || py > bottom) return;
    if (!Number.isFinite(deltaY) || deltaY === 0) return;
    scrollBy(Math.sign(deltaY) * 72);
  };
  scene.input.on('wheel', onWheel);
  scene.input.on('pointermove', onPointerMove);
  scene.input.on('pointerup', onPointerUp);
  scene.input.on('pointerupoutside', onPointerUp);

  function setScroll(offset: number): void {
    if (destroyed) return;
    const next = clampQuestionScroll(layout, offset);
    scrollOffset = next;
    contentRoot.setY(-next);
    redrawScrollbar();
    config.onScroll?.();
  }
  function scrollBy(delta: number): void {
    if (destroyed || locked || !layout.scrollable) return;
    setScroll(scrollOffset + delta);
  }
  redrawScrollbar();

  // 打开动效（减弱动效/快速战斗即时）
  if (!reduced) {
    rootFadeTween = scene.tweens.add({ targets: root, alpha: 1, duration: 140, ease: 'Sine.easeOut' });
  } else {
    root.setAlpha(1);
  }

  const stampTexts: Record<Exclude<QuestionFeedbackState, 'none'>, string> = {
    correct: '答对了',
    wrong: '答错了',
    skipped: '跳过',
  };

  const roundFit = (value: number): number => Math.round(value * 100) / 100;
  const panelTopFit = layout.panelTop;
  const panelBottomFit = layout.panelTop + layout.panelHeight;
  const boxFor = (
    text: Phaser.GameObjects.Text | null,
    containerTop: number,
    containerBottom: number,
  ): DebugCombatTextFitBox => {
    if (!text) {
      return { top: 0, bottom: 0, panelTop: panelTopFit, panelBottom: panelBottomFit, ok: false };
    }
    const top = text.y - text.originY * text.height;
    const bottom = top + text.height;
    const ok =
      textBlockFits(top, bottom, containerTop, containerBottom) &&
      textBlockFits(top, bottom, panelTopFit, panelBottomFit);
    return {
      top: roundFit(top),
      bottom: roundFit(bottom),
      panelTop: panelTopFit,
      panelBottom: panelBottomFit,
      ok,
    };
  };
  /**
   * 实测贴合（textFit，防回归）：数值全部来自 Phaser Text 实际 height（校准后）与容器坐标；
   * - 题干 vs 题干底板（并校验在题卷内）≥4px；头部 vs 头部区（顶～分隔线）；帮助 vs 题卷；
   * - 选项 vs 各自卡片 ≥4px；选项坐标含当前滚动偏移（contentRoot.y），top/bottom 与 cardTop/cardBottom 同步移动。
   */
  const computeTextFit = (): DebugCombatQuestionTextFit => {
    const stem = boxFor(
      stemText,
      layout.stemPlate.y - layout.stemPlate.height / 2,
      layout.stemPlate.y + layout.stemPlate.height / 2,
    );
    const header = boxFor(headerText, panelTopFit, layout.dividerY);
    const help = boxFor(helpText, panelTopFit, panelBottomFit);
    const options: DebugCombatTextFitOption[] = cards.map((card) => {
      const text = card.optionText;
      const scaleY = card.container.scaleY || 1;
      const centerY = contentRoot.y + card.container.y + card.optionText.y;
      const top = centerY - text.originY * text.height * scaleY;
      const bottom = top + text.height * scaleY;
      const cardTop = contentRoot.y + card.option.contentTop;
      const cardBottom = cardTop + card.option.cardHeight;
      return {
        key: card.option.displayKey,
        top: roundFit(top),
        bottom: roundFit(bottom),
        cardTop: roundFit(cardTop),
        cardBottom: roundFit(cardBottom),
        ok: textBlockFits(top, bottom, cardTop, cardBottom),
      };
    });
    return {
      overflow: !stem.ok || !header.ok || !help.ok || options.some((option) => !option.ok),
      stem,
      options,
      header,
      help,
    };
  };

  const handle: QuestionPanelHandle = {
    root,
    layout,
    get scrollable() {
      return layout.scrollable;
    },
    get locked() {
      return locked;
    },
    get feedback() {
      return feedbackState;
    },
    lock(): void {
      if (locked) return;
      locked = true;
      dragging = false;
      for (const card of cards) {
        card.zone.disableInteractive();
        if (card.state === 'hover' || card.state === 'pressed') card.setState('idle');
        if (card.state !== 'correct' && card.state !== 'wrong') card.setState('disabled');
      }
      skipButton?.setEnabled(false);
      if (trackZone?.input) trackZone.input.enabled = false;
    },
    showFeedback(correct: boolean, skipped: boolean, optionIndex: number | null, immediate: boolean): void {
      if (destroyed) return;
      feedbackState = skipped ? 'skipped' : correct ? 'correct' : 'wrong';
      for (const card of cards) {
        if (card.state !== 'correct' && card.state !== 'wrong') card.setState('disabled');
      }
      if (optionIndex !== null && cards[optionIndex]) {
        cards[optionIndex]!.setState(feedbackState === 'correct' ? 'correct' : 'wrong');
      }
      if (rootFadeTween) {
        rootFadeTween.stop();
        rootFadeTween = null;
        root.setAlpha(1);
      }
      // 盖章：朱砂（答错/跳过）或青玉（答对），带文字与勾/叉图形（不只靠颜色）。
      const size = layout.feedback.size;
      const half = size / 2;
      const stamp = scene.add.container(layout.feedback.x, layout.feedback.y).setAngle(layout.feedback.rotate);
      const g = scene.add.graphics();
      const fill = feedbackState === 'correct' ? 0x1b6f5b : feedbackState === 'skipped' ? 0x9a2a35 : 0xb32337;
      g.fillStyle(0x02070c, 0.38);
      g.fillRoundedRect(-half + 4, -half + 6, size, size, 12);
      g.fillStyle(fill, 0.97);
      g.fillRoundedRect(-half, -half, size, size, 12);
      g.lineStyle(3, 0xffe2a0, 0.96);
      g.strokeRoundedRect(-half, -half, size, size, 12);
      g.lineStyle(1.4, 0xffe2a0, 0.62);
      g.strokeRoundedRect(-half + 7, -half + 7, size - 14, size - 14, 8);
      drawCornerBrackets(g, -half + 13, -half + 13, size - 26, size - 26, 0xffe2a0, 0.62, 14);
      drawDiamond(g, -size * 0.3, -size * 0.32, 4, 0xffe2a0, 0.85);
      drawDiamond(g, size * 0.3, -size * 0.32, 4, 0xffe2a0, 0.85);
      const label = stampTexts[feedbackState];
      const text = scene.add
        .text(0, -size * 0.14, label, {
          fontFamily: FONTS.kai,
          fontSize: `${Math.round(size * 0.25)}px`,
          fontStyle: 'bold',
          color: feedbackState === 'correct' ? '#eafff5' : '#fff0e8',
          align: 'center',
        })
        .setOrigin(0.5)
        .setShadow(0, 2, 'rgba(0,0,0,0.35)', 3);
      if (feedbackState === 'correct') drawIconCheck(g, 0, size * 0.24, size * 0.22, 0xffe9a8, 8);
      else drawIconCross(g, 0, size * 0.24, size * 0.16, 0xffe9a8, 8);
      // 底部小字：答对/答错/跳过均带明确文字说明
      const caption = scene.add
        .text(0, size * 0.4, feedbackState === 'correct' ? '答对生效' : feedbackState === 'skipped' ? '放弃防守' : '再接再厉', {
          fontFamily: FONTS.body, fontSize: '13px', color: '#ffe9c8', align: 'center',
        })
        .setOrigin(0.5);
      stamp.add([g, text, caption]);
      root.add(stamp);
      if (immediate) {
        stamp.setAlpha(0.98).setScale(1);
        return;
      }
      stamp.setAlpha(0).setScale(1.55);
      const inTween = scene.tweens.add({
        targets: stamp,
        alpha: 0.98,
        scale: 1,
        duration: 130,
        ease: 'Cubic.easeOut',
      });
      tweens.push(inTween);
      const outTimer = scene.time.delayedCall(148, () => {
        if (destroyed) return;
        const outTween = scene.tweens.add({ targets: [stamp, root], alpha: 0, duration: 52, ease: 'Sine.easeIn' });
        tweens.push(outTween);
      });
      timers.push(outTimer);
    },
    scrollBy,
    setScroll,
    handleScrollKey(event: KeyboardEvent): boolean {
      if (destroyed || locked || !layout.scrollable) return false;
      if (event.key === 'ArrowUp') {
        scrollBy(-64);
        return true;
      }
      if (event.key === 'ArrowDown') {
        scrollBy(64);
        return true;
      }
      if (event.key === 'PageUp') {
        scrollBy(-Math.max(80, layout.viewport.height * 0.8));
        return true;
      }
      if (event.key === 'PageDown') {
        scrollBy(Math.max(80, layout.viewport.height * 0.8));
        return true;
      }
      if (event.key === 'Home') {
        setScroll(0);
        return true;
      }
      if (event.key === 'End') {
        setScroll(layout.maxScroll);
        return true;
      }
      return false;
    },
    getOptionRects(): Rect[] {
      return resolveQuestionOptionRects(layout, scrollOffset).map((entry) => entry.rect);
    },
    getDebugInfo(): QuestionPanelDebugInfo {
      return {
        panelRect: { ...layout.panel },
        locked,
        layout: layout.layout,
        scrollable: layout.scrollable,
        feedback: feedbackState,
        skipRect: layout.skip ? { ...layout.skip.rect } : null,
        scrollOffset,
        maxScroll: layout.maxScroll,
        textFit: computeTextFit(),
      };
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      dragging = false;
      if (rootFadeTween) {
        rootFadeTween.stop();
        rootFadeTween = null;
      }
      for (const timer of timers) {
        try {
          timer.remove(false);
        } catch {
          // 已触发/已移除
        }
      }
      timers.length = 0;
      for (const tween of tweens) {
        try {
          tween.stop();
        } catch {
          // 已结束
        }
      }
      tweens.length = 0;
      try {
        scene.input.off('wheel', onWheel);
        scene.input.off('pointermove', onPointerMove);
        scene.input.off('pointerup', onPointerUp);
        scene.input.off('pointerupoutside', onPointerUp);
      } catch {
        // 场景输入已销毁
      }
      try {
        contentRoot.clearMask();
        geometryMask?.destroy();
        maskShape?.destroy();
      } catch {
        // 遮罩已清理
      }
      maskShape = null;
      geometryMask = null;
      try {
        root.destroy(true);
      } catch {
        // 已销毁
      }
    },
  };

  return handle;
}
