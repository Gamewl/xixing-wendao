import type { Rect } from '../app/debug';
import { FONTS } from './theme';

/**
 * V2.4 答题题卷（固定单一题卷）纯布局计算：
 * - 不依赖 Phaser / DOM，可在 node 环境单测（浏览器下默认用 Canvas 测量真实字宽，Node 下用估算）；
 * - 负责：头部「问道题卷 · 攻/技/宝/通/守」+ 判定角色/来敌、题干换行、2×2/4 行选项、
 *   动态高度、可滚动题卷（滚轮/上下键/拖动滚动条）、跳过按钮与帮助行；
 * - 任何情况下不截断题干/标题/选项（不生成省略号），最小字号 ≥ 12px（题干/选项 ≥ 16px）；
 * - 同时导出单位「题卷收拢」站位纯函数（题卷打开时把队伍向两侧收拢，名字牌/血条保持原尺寸可读）。
 */

export type QuestionKind = 'action' | 'defense';
export type QuestionActionKind = 'attack' | 'skill' | 'artifact' | 'divine' | 'item' | 'defend';
export type QuestionFontFamily = 'title' | 'body' | 'kai';
export type QuestionTextWeight = 'normal' | 'bold';
export type QuestionMeasure = (
  text: string,
  fontSize: number,
  family: QuestionFontFamily,
  weight?: QuestionTextWeight,
) => number;

export type QuestionLayoutMode = 'grid' | 'list';

/**
 * 题卷默认几何（1280×720 安全区 24px 内）：x 340..940，y 130..680（底部操作菜单在题卷打开时隐藏）。
 * 题卷尺寸固定：panelRect 恒为 { x: 640, y: 405, width: 600, height: 550 }，不随题目/角色移动或缩放。
 */
export const QUESTION_PANEL_DEFAULTS = {
  screenWidth: 1280,
  screenHeight: 720,
  safeMargin: 24,
  x: 340,
  width: 600,
  top: 130,
  minHeight: 380,
  maxHeight: 550,
} as const;

/** 字号档位（题干/选项最小 16px；帮助行 13px；均 ≥ 12px）。 */
export const QUESTION_FONT_SIZES = {
  title: 26,
  header: 20,
  headerLong: 18,
  stem: [26, 22, 20, 18] as readonly number[],
  option: [22, 20, 18, 16] as readonly number[],
  help: 13,
  skip: 17,
  key: 15,
  minBody: 16,
  minAny: 13,
} as const;

export const QUESTION_HELP_TEXT = {
  action: '点击选项作答 · 也可按 A–D / 1–4 · Esc 收起题卷',
  defense: '点击选项作答 · 也可按 A–D / 1–4 · Esc 跳过防守',
  scrollPrefix: '滚轮 / 上下键滚动 · ',
  defenseScrollable: '点击或按 A–D 作答 · Esc 跳过防守',
} as const;

export const QUESTION_TITLE_PREFIX = '问道题卷';

/** 五档行动类型文案（攻/技/宝/通/守）；道具行动额外用「具」。 */
const ACTION_WORD: Record<QuestionActionKind, string> = {
  attack: '攻击',
  skill: '技能',
  artifact: '宝物',
  divine: '神通',
  item: '道具',
  defend: '防御',
};

const ACTION_SEAL: Record<QuestionActionKind, string> = {
  attack: '攻',
  skill: '技',
  artifact: '宝',
  divine: '通',
  item: '具',
  defend: '守',
};

const ACTION_ACCENT: Record<QuestionActionKind, string> = {
  attack: '#ffd76b',
  skill: '#8fd6ff',
  artifact: '#ffc857',
  divine: '#c9a8ff',
  item: '#9fe7b0',
  defend: '#9fe7f5',
};

/** 敌方来袭（防守题）使用朱砂警示色，与行动题的金/青区分。 */
export const QUESTION_DEFENSE_ACCENT = '#ff9d8a';

function parseCssColor(css: string, fallback: number): number {
  const normalized = css.trim().replace(/^#/, '');
  const value = Number.parseInt(normalized, 16);
  return Number.isFinite(value) ? value : fallback;
}

// ---------------------------------------------------------------------------
// 文本测量 & 换行（不截断）
// ---------------------------------------------------------------------------

function charWidth(ch: string, fontSize: number): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code <= 0x20) return fontSize * 0.33;
  if (code < 0x7f) {
    if ("ilI.,:;!|'`".includes(ch)) return fontSize * 0.3;
    if ('mwMW@'.includes(ch)) return fontSize * 0.86;
    return fontSize * 0.58;
  }
  return fontSize;
}

/** 估算字宽（Node/无 Canvas 环境下的确定性兜底）。 */
export function estimateTextWidth(text: string, fontSize: number, weight: QuestionTextWeight = 'normal'): number {
  let width = 0;
  for (const ch of Array.from(text)) width += charWidth(ch, fontSize);
  return weight === 'bold' ? width * 1.03 : width;
}

let measureCanvas: HTMLCanvasElement | null = null;
let measureCtx: CanvasRenderingContext2D | null = null;

/** 默认测量：浏览器走 Canvas 2D 真实字宽（与 Phaser Text 同字体栈）；Node 走估算。 */
export const defaultQuestionMeasure: QuestionMeasure = (text, fontSize, family, weight = 'normal') => {
  if (typeof document === 'undefined') return estimateTextWidth(text, fontSize, weight);
  try {
    if (!measureCanvas) {
      measureCanvas = document.createElement('canvas');
      measureCtx = measureCanvas.getContext('2d');
    }
    if (measureCtx) {
      measureCtx.font = `${weight === 'bold' ? 'bold ' : ''}${fontSize}px ${FONTS[family]}`;
      return measureCtx.measureText(text).width;
    }
  } catch {
    // 无法测量时回退估算，不影响布局可用性。
  }
  return estimateTextWidth(text, fontSize, weight);
};

const NO_LINE_START = new Set('，。、；：？！）》」』】…,.!?;:%)'.split(''));
const NO_LINE_END = new Set('（《「『【('.split(''));

/**
 * 按像素宽度逐字换行（中文友好、标点避头尾）：
 * - 绝不截断、绝不添加省略号，`lines.join('') === text.replace(/\r\n?/g, '\n').replace(/\n/g, '')`；
 * - 显式换行保留为空行；
 * - 单字符 + 标点无法避头时允许该行略超宽，也绝不丢字。
 */
export function wrapQuestionText(
  text: string,
  maxWidth: number,
  fontSize: number,
  family: QuestionFontFamily = 'body',
  measure: QuestionMeasure = defaultQuestionMeasure,
  weight: QuestionTextWeight = 'normal',
): string[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines: string[] = [];
  for (const paragraph of normalized.split('\n')) {
    if (paragraph.length === 0) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const char of Array.from(paragraph)) {
      if (!line) {
        line = char;
        continue;
      }
      if (measure(line + char, fontSize, family, weight) <= maxWidth) {
        line += char;
        continue;
      }
      if (NO_LINE_START.has(char)) {
        const chars = Array.from(line);
        if (chars.length > 1) {
          const last = chars.pop()!;
          lines.push(chars.join(''));
          line = last + char;
        } else {
          line += char;
          lines.push(line);
          line = '';
        }
        continue;
      }
      const chars = Array.from(line);
      const last = chars[chars.length - 1];
      if (last && NO_LINE_END.has(last) && chars.length > 1) {
        chars.pop();
        lines.push(chars.join(''));
        line = last + char;
      } else {
        lines.push(line);
        line = char;
      }
    }
    lines.push(line);
  }
  return lines.length > 0 ? lines : [''];
}

/** 文本块与卡片/底板的最小安全余量（px）：Phaser 实测文本块须落在容器内并留 ≥4px。 */
export const QUESTION_TEXT_FIT_MARGIN = 4;

/**
 * 校准 Phaser Text 行距（纯函数，可单测）：
 * Phaser 实际行高 = 字体度量自然行高（text.height / 行数，取 actualBoundingBoxAscent+Descent）
 * + strokeThickness + lineSpacing；旧实现把 lineHeight - fontSize 当 lineSpacing，
 * 会因自然行高（如 body 20px≈26px）大于字号而让实际行距超出布局预留（6 行可溢出 30px+）。
 * 统一做法：lineSpacing=0 创建 → naturalPitch = 实测高度 / 行数 → 补 targetLineHeight - naturalPitch，
 * 使实际行距 == 布局 targetLineHeight（自然行高已超过目标时不压缩，交由 textFit 报 overflow）。
 */
export function calibratedLineSpacing(measuredHeight: number, lineCount: number, targetLineHeight: number): number {
  if (!Number.isFinite(measuredHeight) || !Number.isFinite(targetLineHeight)) return 0;
  if (lineCount <= 1) return 0;
  const naturalPitch = measuredHeight / lineCount;
  return Math.max(0, targetLineHeight - naturalPitch);
}

/**
 * 文本块实测边界是否收在容器内并留 ≥margin 余量（浮点容差 0.01）：
 * top/bottom 为设计坐标；containerTop/containerBottom 为卡片或底板上下沿。
 */
export function textBlockFits(
  top: number,
  bottom: number,
  containerTop: number,
  containerBottom: number,
  margin: number = QUESTION_TEXT_FIT_MARGIN,
): boolean {
  const eps = 0.01;
  if (![top, bottom, containerTop, containerBottom].every((value) => Number.isFinite(value))) return false;
  return top >= containerTop + margin - eps && bottom <= containerBottom - margin + eps;
}

// ---------------------------------------------------------------------------
// 头部文案（行动/防守共用组件，仅切头部/配色/跳过）
// ---------------------------------------------------------------------------

export interface QuestionHeaderInput {
  kind: QuestionKind;
  /** 行动角色名（行动题） */
  actorName?: string;
  /** 行动类型（行动题） */
  actionKind?: QuestionActionKind;
  /** 宝物/技能/神通/道具名（有则带名称） */
  entryName?: string;
  /** 攻击目标（行动题） */
  targetName?: string;
  /** 来袭敌人名（防守题） */
  enemyName?: string;
  /** 敌方技能名（防守题，有则带名称） */
  skillName?: string;
}

export interface QuestionHeaderInfo {
  kind: QuestionKind;
  /** 例如「孙悟空 · 宝物 · 紫金红葫芦」「防守 · 红孩儿来袭」「孙悟空 · 攻击 · 红孩儿」 */
  header: string;
  /** 印章单字：攻/技/宝/通/具/守 */
  seal: string;
  /** 题签：「问道题卷 · 攻」 */
  title: string;
  accent: string;
  accentHex: number;
}

function trimmed(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 题卷头部文案（纯函数，可单测）：
 * - 行动：`角色 · 攻击/技能/宝物/神通/道具[ · 目标/名称]`；
 * - 防守：`防守 · 敌人来袭[ · 敌方技能]`；
 * - 五档印章：攻/技/宝/通/守（道具行动用「具」）。
 */
export function buildQuestionHeader(input: QuestionHeaderInput): QuestionHeaderInfo {
  if (input.kind === 'defense') {
    const enemy = trimmed(input.enemyName);
    const skill = trimmed(input.skillName);
    const parts = ['防守'];
    if (enemy) parts.push(`${enemy}来袭`);
    if (skill) parts.push(skill);
    return {
      kind: 'defense',
      header: parts.join(' · '),
      seal: '守',
      title: `${QUESTION_TITLE_PREFIX} · 守`,
      accent: QUESTION_DEFENSE_ACCENT,
      accentHex: parseCssColor(QUESTION_DEFENSE_ACCENT, 0xff9d8a),
    };
  }
  const actionKind: QuestionActionKind = input.actionKind ?? 'attack';
  const actor = trimmed(input.actorName) || '我方';
  const word = ACTION_WORD[actionKind];
  const seal = ACTION_SEAL[actionKind];
  const parts = [actor, word];
  if (actionKind === 'attack') {
    const target = trimmed(input.targetName) || trimmed(input.enemyName);
    if (target) parts.push(target);
  } else if (actionKind !== 'defend') {
    const entry = trimmed(input.entryName);
    if (entry) parts.push(entry);
  }
  const accent = ACTION_ACCENT[actionKind];
  return {
    kind: 'action',
    header: parts.join(' · '),
    seal,
    title: `${QUESTION_TITLE_PREFIX} · ${seal}`,
    accent,
    accentHex: parseCssColor(accent, 0xffd76b),
  };
}

// ---------------------------------------------------------------------------
// 题卷布局
// ---------------------------------------------------------------------------

export interface QuestionPanelOptionInput {
  displayKey: string;
  text: string;
  isCorrect?: boolean;
}

/** V2.4.1：题卷头部条目图标（技能/宝物/神通/道具；攻击/防守/逃跑不显示）。 */
export interface QuestionHeaderIconInput {
  kind: 'skill' | 'artifact' | 'divine' | 'item';
  id: string;
  name?: string;
  rarity?: string;
}

export interface QuestionHeaderIconLayout extends QuestionHeaderIconInput {
  /** 图标徽章中心（设计坐标） */
  x: number;
  y: number;
  size: number;
}

export interface QuestionPanelLayoutInput {
  kind: QuestionKind;
  /** 头部上下文（buildQuestionHeader().header） */
  header: string;
  /** 印章单字；缺省按 kind 取「攻」/「守」 */
  seal?: string;
  /** 头部条目图标；有则头部文本右侧让位并整体位于题卷内 */
  headerIcon?: QuestionHeaderIconInput;
  stem: string;
  options: readonly QuestionPanelOptionInput[];
  skipLabel?: string;
  screenWidth?: number;
  screenHeight?: number;
  safeMargin?: number;
  panelWidth?: number;
  panelTop?: number;
  minPanelHeight?: number;
  maxPanelHeight?: number;
  measureText?: QuestionMeasure;
}

export interface QuestionTextLayout {
  text: string;
  lines: string[];
  /** 左对齐文本的起始 x；居中文本为居中 x（由 align 决定） */
  x: number;
  /** 垂直中心 y（单行）或首行中心 y（多行时组件按 lineHeight 排布） */
  y: number;
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
  align: 'left' | 'center';
}

export interface QuestionOptionLayout {
  index: number;
  displayKey: string;
  text: string;
  /** 完整换行结果（绝不截断） */
  lines: string[];
  fontSize: number;
  lineHeight: number;
  /** 未滚动时的卡片矩形（中心点 + 宽高） */
  rect: Rect;
  /** 卡片顶边 y（未滚动） */
  contentTop: number;
  cardWidth: number;
  cardHeight: number;
  row: number;
  col: number;
  textX: number;
  textY: number;
  textWidth: number;
  badgeX: number;
  badgeY: number;
  badgeSize: number;
  /** scroll=0 时是否可见 */
  visible: boolean;
  /** scroll=0 时可见（裁剪到视口）的点击区；非滚动模式等于 rect */
  visibleRect: Rect;
}

export interface QuestionScrollbarLayout {
  /** 轨道矩形（中心点 + 宽高） */
  track: Rect;
  /** 滑块高度（px） */
  thumbHeight: number;
}

export interface QuestionPanelLayout {
  kind: QuestionKind;
  screenWidth: number;
  screenHeight: number;
  safeMargin: number;
  /** 题卷容器（中心点 + 宽高），位于安全区内 */
  panel: Rect;
  panelLeft: number;
  panelTop: number;
  panelWidth: number;
  panelHeight: number;
  seal: string;
  /** 左侧朱砂小印（「问」）位置 */
  sealRect: Rect;
  title: { text: string; x: number; y: number; width: number; fontSize: number };
  /** 右上角朱砂小印（「西行」）位置 */
  stamp: { x: number; y: number; size: number };
  header: QuestionTextLayout & { accent: number; accentCss: string; accentBar: Rect; icon: QuestionHeaderIconLayout | null };
  dividerY: number;
  stem: QuestionTextLayout;
  stemPlate: Rect;
  options: QuestionOptionLayout[];
  layout: QuestionLayoutMode;
  optionFontSize: number;
  scrollable: boolean;
  /** 选项视口（中心点 + 宽高）；可滚动时选项内容被裁剪于此 */
  viewport: Rect;
  contentHeight: number;
  maxScroll: number;
  scrollbar: QuestionScrollbarLayout | null;
  skip: { rect: Rect; label: string; fontSize: number } | null;
  help: QuestionTextLayout;
  /** 答对/答错/跳过印章的位置与尺寸 */
  feedback: { x: number; y: number; size: number; rotate: number };
  fonts: { title: number; header: number; stem: number; option: number; help: number; skip: number };
  minTouch: number;
}

const OPTION_GAP_X = 12;
const OPTION_GAP_Y = 8;
const OPTION_PAD_Y = 8;
const OPTION_MIN_HEIGHT = 56;
const OPTION_BADGE_SIZE = 28;
const OPTION_PAD_LEFT = 12;
const OPTION_PAD_RIGHT = 12;
const OPTION_BADGE_GAP = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function pickStemFont(text: string): number {
  const length = Array.from(text.replace(/\s+/g, ' ').trim()).length;
  if (length <= 32) return QUESTION_FONT_SIZES.stem[0]!;
  if (length <= 60) return QUESTION_FONT_SIZES.stem[1]!;
  if (length <= 96) return QUESTION_FONT_SIZES.stem[2]!;
  return QUESTION_FONT_SIZES.stem[3]!;
}

interface OptionTrialItem {
  lines: string[];
  linesHeight: number;
  cardHeight: number;
  cardWidth: number;
  row: number;
  col: number;
  textWidth: number;
}

interface OptionTrial {
  layout: QuestionLayoutMode;
  fontSize: number;
  lineHeight: number;
  items: OptionTrialItem[];
  rowHeights: number[];
  contentHeight: number;
}

function trialOptions(
  options: readonly QuestionPanelOptionInput[],
  contentWidth: number,
  layout: QuestionLayoutMode,
  fontSize: number,
  measure: QuestionMeasure,
): OptionTrial {
  const cols = layout === 'grid' ? 2 : 1;
  const cardWidth = cols === 2 ? (contentWidth - OPTION_GAP_X) / 2 : contentWidth;
  const textWidth = cardWidth - OPTION_PAD_LEFT - OPTION_BADGE_SIZE - OPTION_BADGE_GAP - OPTION_PAD_RIGHT;
  const lineHeight = Math.round(fontSize * 1.45);
  const items: OptionTrialItem[] = options.map((option, index) => {
    const lines = wrapQuestionText(option.text, textWidth, fontSize, 'body', measure, 'normal');
    const linesHeight = lines.length * lineHeight;
    const cardHeight = Math.max(OPTION_MIN_HEIGHT, linesHeight + OPTION_PAD_Y * 2);
    return {
      lines,
      linesHeight,
      cardHeight,
      cardWidth,
      row: Math.floor(index / cols),
      col: index % cols,
      textWidth,
    };
  });
  const rowCount = Math.max(1, Math.ceil(items.length / cols));
  const rowHeights: number[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    const heights = items.filter((item) => item.row === row).map((item) => item.cardHeight);
    rowHeights.push(heights.length > 0 ? Math.max(...heights) : 0);
  }
  const contentHeight =
    rowHeights.reduce((sum, height) => sum + height, 0) + Math.max(0, rowCount - 1) * OPTION_GAP_Y;
  return { layout, fontSize, lineHeight, items, rowHeights, contentHeight };
}

function optionTopOf(trial: OptionTrial, row: number): number {
  let top = 0;
  for (let r = 0; r < row; r += 1) top += trial.rowHeights[r] ?? 0;
  return top + row * OPTION_GAP_Y;
}

const OPTION_TRIALS: readonly { layout: QuestionLayoutMode; fontSize: number }[] = [
  { layout: 'grid', fontSize: 22 },
  { layout: 'grid', fontSize: 20 },
  { layout: 'grid', fontSize: 18 },
  { layout: 'list', fontSize: 22 },
  { layout: 'list', fontSize: 20 },
  { layout: 'list', fontSize: 18 },
  { layout: 'list', fontSize: 16 },
  { layout: 'grid', fontSize: 16 },
];

/**
 * 计算固定题卷布局（纯函数）：
 * - 面板宽度默认 600（可 540..640），顶部固定 130，高度固定 550（底边 680），安全区 24；
 * - 题干+选项在正文区垂直居中（短题不堆顶部、长题铺满）；放不下时改 4 行列表/可滚动，绝不截断；
 * - 选项优先 2×2 等宽卡片（22→20→18px），放不下改 4 行列表（22→20→18px），再尝试 16px；
 * - 仍放不下时启用可滚动题卷（4 行列表 16px，带滚动条与视口裁剪）；
 * - 标题/题干/选项全部完整换行，不生成省略号。
 */
export function computeQuestionPanelLayout(input: QuestionPanelLayoutInput): QuestionPanelLayout {
  const screenWidth = input.screenWidth ?? QUESTION_PANEL_DEFAULTS.screenWidth;
  const screenHeight = input.screenHeight ?? QUESTION_PANEL_DEFAULTS.screenHeight;
  const safeMargin = Math.max(QUESTION_PANEL_DEFAULTS.safeMargin, input.safeMargin ?? 0);
  const measure = input.measureText ?? defaultQuestionMeasure;

  const requestedWidth = input.panelWidth ?? QUESTION_PANEL_DEFAULTS.width;
  // 题卷两侧要给「收拢后的队伍/敌人」留出可读区域，宽度限制在 540..640 且不得越出安全区。
  const maxWidthForScreen = Math.max(360, screenWidth - safeMargin * 2 - 200);
  const panelWidth = Math.round(clamp(requestedWidth, 540, Math.min(640, maxWidthForScreen)));
  const panelLeft = Math.round((screenWidth - panelWidth) / 2);
  const panelTop = Math.round(input.panelTop ?? QUESTION_PANEL_DEFAULTS.top);
  // V2.4 固定题卷：高度恒为 maxHeight（默认 550，底边 680），不随题目内容/角色变化；
  // 题干+选项作为整体在「分隔线以下、帮助/跳过行以上」的正文区内垂直居中；超长时改为可滚动（不截断）。
  const panelHeight = Math.round(
    Math.max(
      240,
      Math.min(input.maxPanelHeight ?? QUESTION_PANEL_DEFAULTS.maxHeight, screenHeight - safeMargin - panelTop),
    ),
  );
  const panelBottom = panelTop + panelHeight;
  const panel: Rect = {
    x: panelLeft + panelWidth / 2,
    y: panelTop + panelHeight / 2,
    width: panelWidth,
    height: panelHeight,
  };

  const contentX = panelLeft + 24;
  const contentWidth = panelWidth - 48;
  const seal = input.seal ?? (input.kind === 'defense' ? '守' : '攻');
  const titleFont = QUESTION_FONT_SIZES.title;
  const titleText = `${QUESTION_TITLE_PREFIX} · ${seal}`;
  const titleWidth = measure(titleText, titleFont, 'title', 'bold');
  const sealRect: Rect = { x: panelLeft + 24 + 16, y: panelTop + 14 + 16, width: 32, height: 32 };
  const title = {
    text: titleText,
    x: panelLeft + 70,
    y: panelTop + 30,
    width: titleWidth,
    fontSize: titleFont,
  };
  const stamp = { x: panelLeft + panelWidth - 24 - 16, y: panelTop + 30, size: 32 };

  // ---- 头部上下文 ----
  const accentBarWidth = 4;
  const accentGap = 8;
  // V2.4.1：有条目图标时，头部左侧让出图标徽章位置（图标在「角色 · 宝物 · 名称」之前）。
  const headerIconInput = input.kind === 'action' ? input.headerIcon : undefined;
  const headerIconSize = 28;
  const headerIconGap = 8;
  const headerIconX = contentX + accentBarWidth + accentGap + headerIconSize / 2;
  const headerX = headerIconInput ? headerIconX + headerIconSize / 2 + headerIconGap : contentX + accentBarWidth + accentGap;
  const headerWidth = contentX + contentWidth - headerX;
  let headerFont: number = QUESTION_FONT_SIZES.header;
  let headerLines = wrapQuestionText(input.header, headerWidth, headerFont, 'title', measure, 'bold');
  if (headerLines.length > 2) {
    headerFont = QUESTION_FONT_SIZES.headerLong;
    headerLines = wrapQuestionText(input.header, headerWidth, headerFont, 'title', measure, 'bold');
  }
  const headerLineHeight = Math.round(headerFont * 1.45);
  const headerY = panelTop + 52;
  const headerHeight = headerLines.length * headerLineHeight;
  const headerIcon: QuestionHeaderIconLayout | null = headerIconInput
    ? {
        ...headerIconInput,
        x: headerIconX,
        y: headerY + headerLineHeight / 2,
        size: headerIconSize,
      }
    : null;
  const header: QuestionPanelLayout['header'] = {
    text: input.header,
    lines: headerLines,
    x: headerX,
    y: headerY + headerLineHeight / 2,
    width: headerWidth,
    height: headerHeight,
    fontSize: headerFont,
    lineHeight: headerLineHeight,
    align: 'left',
    accent: 0xffd76b,
    accentCss: '#ffd76b',
    icon: headerIcon,
    accentBar: {
      x: contentX + accentBarWidth / 2,
      y: headerY + Math.min(headerLineHeight, 24) / 2,
      width: accentBarWidth,
      height: Math.min(headerHeight, 24),
    },
  };
  const dividerY = Math.round(headerY + headerHeight + 10);

  // ---- 正文区几何（题干 + 选项）；底部帮助行/跳过按钮贴底 ----
  const defense = input.kind === 'defense';
  const bottomPad = 12;
  const skipWidth = 168;
  const skipHeight = 46;
  const bottomBarHeight = defense ? skipHeight : 30;
  const optionsMaxBottom = panelBottom - bottomPad - bottomBarHeight - 8;
  const bodyTop = dividerY + 12;

  // ---- 题干换行与高度（y 待选项布局确定后回填）----
  const stemFont = pickStemFont(input.stem);
  const stemLineHeight = Math.round(stemFont * 1.5);
  const stemPlateX = panelLeft + 20;
  const stemPlateWidth = panelWidth - 40;
  const stemTextX = stemPlateX + 16;
  const stemTextWidth = stemPlateWidth - 32;
  const stemLines = wrapQuestionText(input.stem, stemTextWidth, stemFont, 'title', measure, 'bold');
  const stemHeight = stemLines.length * stemLineHeight;
  const stemBlockHeight = stemHeight + 8 + 10; // 底板下沿 + 与选项区间距
  const availableForOptions = Math.max(0, optionsMaxBottom - (bodyTop + stemBlockHeight));

  // ---- 选项：优先 2×2 → 4 行列表 → 可滚动（字号 22→20→18→16，绝不截断）----
  let trial: OptionTrial | null = null;
  let scrollable = false;
  for (const candidate of OPTION_TRIALS) {
    const attempt = trialOptions(input.options, contentWidth, candidate.layout, candidate.fontSize, measure);
    if (attempt.contentHeight <= availableForOptions) {
      trial = attempt;
      break;
    }
  }
  if (!trial) {
    scrollable = true;
    trial = trialOptions(input.options, contentWidth, 'list', 16, measure);
  }

  // 非滚动：题干+选项在正文区垂直居中（短题不堆在顶部、长题自然铺满）；滚动：题干贴正文区顶部，仅选项内容滚动。
  const bodyAvailable = optionsMaxBottom - bodyTop;
  const naturalHeight = stemBlockHeight + trial.contentHeight;
  const verticalOffset = scrollable ? 0 : Math.max(0, Math.floor((bodyAvailable - naturalHeight) / 2));
  const stemTop = bodyTop + verticalOffset;
  const stem: QuestionPanelLayout['stem'] = {
    text: input.stem,
    lines: stemLines,
    x: stemTextX,
    y: stemTop + stemLineHeight / 2,
    width: stemTextWidth,
    height: stemHeight,
    fontSize: stemFont,
    lineHeight: stemLineHeight,
    align: 'left',
  };
  const stemPlate: Rect = {
    x: stemPlateX + stemPlateWidth / 2,
    y: stemTop - 8 + (stemHeight + 16) / 2,
    width: stemPlateWidth,
    height: stemHeight + 16,
  };
  const optionsTop = Math.round(stemTop + stemHeight + 8 + 10);

  const viewportHeight = scrollable
    ? Math.max(60, optionsMaxBottom - optionsTop)
    : Math.max(1, trial.contentHeight);
  const viewport: Rect = {
    x: contentX + contentWidth / 2,
    y: optionsTop + viewportHeight / 2,
    width: contentWidth,
    height: viewportHeight,
  };
  const contentHeight = trial.contentHeight;
  const maxScroll = scrollable ? Math.max(0, contentHeight - viewportHeight) : 0;
  // 理论上进入滚动分支时 contentHeight > viewportHeight；若边界取整导致相等则退回非滚动。
  const reallyScrollable = scrollable && maxScroll > 0;

  const options: QuestionOptionLayout[] = trial.items.map((item, index) => {
    const option = input.options[index]!;
    const cardTop = optionsTop + optionTopOf(trial!, item.row);
    const cardLeft = contentX + item.col * (item.cardWidth + OPTION_GAP_X);
    // 2×2 同行卡片等高（取该行最高卡片），保证同行上下沿对齐。
    const cardHeight = trial!.rowHeights[item.row] ?? item.cardHeight;
    const rect: Rect = {
      x: cardLeft + item.cardWidth / 2,
      y: cardTop + cardHeight / 2,
      width: item.cardWidth,
      height: cardHeight,
    };
    const badgeX = cardLeft + OPTION_PAD_LEFT + OPTION_BADGE_SIZE / 2;
    const badgeY = cardTop + cardHeight / 2;
    const textX = cardLeft + OPTION_PAD_LEFT + OPTION_BADGE_SIZE + OPTION_BADGE_GAP;
    return {
      index,
      displayKey: option.displayKey,
      text: option.text,
      lines: item.lines,
      fontSize: trial!.fontSize,
      lineHeight: trial!.lineHeight,
      rect,
      contentTop: cardTop,
      cardWidth: item.cardWidth,
      cardHeight,
      row: item.row,
      col: item.col,
      textX,
      textY: cardTop + cardHeight / 2,
      textWidth: item.textWidth,
      badgeX,
      badgeY,
      badgeSize: OPTION_BADGE_SIZE,
      visible: true,
      visibleRect: { ...rect },
    };
  });

  // ---- 跳过/帮助 ----
  let skip: QuestionPanelLayout['skip'] = null;
  let helpText: string;
  if (defense) {
    const base = reallyScrollable ? QUESTION_HELP_TEXT.defenseScrollable : QUESTION_HELP_TEXT.defense;
    helpText = reallyScrollable ? `${QUESTION_HELP_TEXT.scrollPrefix}${base}` : base;
  } else {
    helpText = reallyScrollable
      ? `${QUESTION_HELP_TEXT.scrollPrefix}${QUESTION_HELP_TEXT.action}`
      : QUESTION_HELP_TEXT.action;
  }
  const helpLineHeight = 19;
  const helpFont = QUESTION_FONT_SIZES.help;
  let help: QuestionPanelLayout['help'];
  if (defense) {
    const skipY = panelBottom - bottomPad - skipHeight / 2;
    skip = {
      rect: { x: contentX + skipWidth / 2, y: skipY, width: skipWidth, height: skipHeight },
      label: input.skipLabel ?? '跳过防守',
      fontSize: QUESTION_FONT_SIZES.skip,
    };
    const helpX = contentX + skipWidth + 14;
    const helpWidth = contentWidth - skipWidth - 14;
    const helpLines = wrapQuestionText(helpText, helpWidth, helpFont, 'body', measure, 'normal');
    help = {
      text: helpText,
      lines: helpLines,
      x: helpX,
      y: skipY,
      width: helpWidth,
      height: helpLines.length * helpLineHeight,
      fontSize: helpFont,
      lineHeight: helpLineHeight,
      align: 'left',
    };
  } else {
    const helpLines = wrapQuestionText(helpText, contentWidth, helpFont, 'body', measure, 'normal');
    help = {
      text: helpText,
      lines: helpLines,
      x: panelLeft + panelWidth / 2,
      y: panelBottom - bottomPad - 12,
      width: contentWidth,
      height: helpLines.length * helpLineHeight,
      fontSize: helpFont,
      lineHeight: helpLineHeight,
      align: 'center',
    };
  }

  // ---- 滚动条 ----
  let scrollbar: QuestionScrollbarLayout | null = null;
  if (reallyScrollable) {
    const thumbHeight = Math.max(36, Math.round(viewportHeight * (viewportHeight / Math.max(1, contentHeight))));
    scrollbar = {
      track: {
        x: panelLeft + panelWidth - 14,
        y: optionsTop + viewportHeight / 2,
        width: 8,
        height: viewportHeight,
      },
      thumbHeight,
    };
  }

  const feedback = {
    x: panelLeft + panelWidth / 2,
    y: panelTop + Math.round(panelHeight * 0.56),
    size: Math.min(168, panelWidth - 220),
    rotate: -5,
  };

  return {
    kind: input.kind,
    screenWidth,
    screenHeight,
    safeMargin,
    panel,
    panelLeft,
    panelTop,
    panelWidth,
    panelHeight,
    seal,
    sealRect,
    title,
    stamp,
    header,
    dividerY,
    stem,
    stemPlate,
    options,
    layout: trial.layout,
    optionFontSize: trial.fontSize,
    scrollable: reallyScrollable,
    viewport,
    contentHeight,
    maxScroll,
    scrollbar,
    skip,
    help,
    feedback,
    fonts: {
      title: titleFont,
      header: headerFont,
      stem: stemFont,
      option: trial.fontSize,
      help: helpFont,
      skip: QUESTION_FONT_SIZES.skip,
    },
    minTouch: 44,
  };
}

// ---------------------------------------------------------------------------
// 滚动 / 可见点击区
// ---------------------------------------------------------------------------

export function clampQuestionScroll(layout: QuestionPanelLayout, scroll: number): number {
  if (!layout.scrollable) return 0;
  if (!Number.isFinite(scroll)) return 0;
  return Math.max(0, Math.min(layout.maxScroll, scroll));
}

export interface QuestionOptionRectState {
  rect: Rect;
  visible: boolean;
}

/**
 * 某滚动偏移下各选项的可见点击区（裁剪到题卷视口）：
 * - 非滚动题卷：返回完整 rect；
 * - 滚动题卷：返回内容随滚动上移后的可见交集；完全移出视口的项 visible=false（rect 退化为视口底边零高）。
 */
export function resolveQuestionOptionRects(layout: QuestionPanelLayout, scroll: number): QuestionOptionRectState[] {
  const offset = clampQuestionScroll(layout, scroll);
  if (!layout.scrollable) {
    return layout.options.map((option) => ({ rect: { ...option.rect }, visible: true }));
  }
  const vpLeft = layout.viewport.x - layout.viewport.width / 2;
  const vpRight = layout.viewport.x + layout.viewport.width / 2;
  const vpTop = layout.viewport.y - layout.viewport.height / 2;
  const vpBottom = layout.viewport.y + layout.viewport.height / 2;
  return layout.options.map((option) => {
    const moved: Rect = { ...option.rect, y: option.rect.y - offset };
    const left = Math.max(moved.x - moved.width / 2, vpLeft);
    const right = Math.min(moved.x + moved.width / 2, vpRight);
    const top = Math.max(moved.y - moved.height / 2, vpTop);
    const bottom = Math.min(moved.y + moved.height / 2, vpBottom);
    if (right - left <= 0 || bottom - top <= 0.5) {
      return {
        rect: { x: moved.x, y: vpBottom, width: moved.width, height: 0 },
        visible: false,
      };
    }
    return {
      rect: { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top },
      visible: true,
    };
  });
}

/**
 * 滚动到指定偏移后，返回「完整可见（可点区域 ≥44px 高）」的选项 rect；不可见/被裁剪的不在结果中。
 * 供 E2E 辅助与单测使用：滚动后可定位真正可点击的选项。
 */
export function visibleQuestionOptionRects(
  layout: QuestionPanelLayout,
  scroll: number,
): { index: number; rect: Rect }[] {
  const resolved = resolveQuestionOptionRects(layout, scroll);
  const result: { index: number; rect: Rect }[] = [];
  layout.options.forEach((_option, index) => {
    const state = resolved[index]!;
    if (!state.visible) return;
    if (scroll > 0 && state.rect.height < 44 - 0.01) return;
    result.push({ index, rect: state.rect });
  });
  return result;
}

// ---------------------------------------------------------------------------
// 题卷打开时单位收拢站位（保持名字牌/血条原尺寸可读，立绘适度缩小）
// ---------------------------------------------------------------------------

export interface QuestionRosterSlot {
  /** 单元容器/名字牌的新 x（名字牌不缩放） */
  x: number;
  /** 单元容器/名字牌的新 y */
  y: number;
  /** 立绘缩放系数（相对 baseScale；名字牌/血条保持 1） */
  artScale: number;
}

export interface QuestionRosterDock {
  /** 与 state.party 顺序一致：前 2 名在靠后一排，其余在前排 */
  party: QuestionRosterSlot[];
  /** 与 state.enemies 顺序一致 */
  enemies: QuestionRosterSlot[];
}

export interface QuestionPanelGeometry {
  x: number;
  width: number;
  top: number;
}

export const QUESTION_PARTY_ART_SCALE = 0.72;
export const QUESTION_ENEMY_ART_SCALE = 0.85;
/** 名字牌半宽（createUnitView 中底板宽 104） */
export const QUESTION_PLATE_HALF_WIDTH = 52;

function rowCenterXs(minCenter: number, maxCenter: number, count: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [Math.round((minCenter + maxCenter) / 2)];
  const spacing = Math.min(100, (maxCenter - minCenter) / (count - 1));
  const total = spacing * (count - 1);
  const start = (minCenter + maxCenter) / 2 - total / 2;
  return Array.from({ length: count }, (_, index) => Math.round(start + spacing * index));
}

/**
 * 题卷打开时把单位收拢到题卷两侧（固定题卷不随角色移动）：
 * - 我方在左：1–3 人单排（y=500）；4 人 2+2 两排；5 人 2+3 两排（后排 y=352、前排 y=540）；
 * - 敌方在右：单排 y=442；名字牌/血条保持原尺寸（16px/13px），立绘缩到 0.72 / 0.85；
 * - 所有名字牌完整落在安全区（≥24px）且与题卷留 ≥12px 间隙；默认 600 宽题卷下 3 人一排间距 100px
 *   （名字 48px、血条 84px 均不重叠；仅半透明底板边缘相接 4px），520/640 等宽度下名字与血条文字仍不重叠。
 */
export function computeQuestionRosterDock(
  partyCount: number,
  enemyCount: number,
  geometry: QuestionPanelGeometry = {
    x: QUESTION_PANEL_DEFAULTS.x,
    width: QUESTION_PANEL_DEFAULTS.width,
    top: QUESTION_PANEL_DEFAULTS.top,
  },
  screenWidth: number = QUESTION_PANEL_DEFAULTS.screenWidth,
  safeMargin: number = QUESTION_PANEL_DEFAULTS.safeMargin,
): QuestionRosterDock {
  const safe = Math.max(QUESTION_PANEL_DEFAULTS.safeMargin, safeMargin);
  const gap = 12;
  const half = QUESTION_PLATE_HALF_WIDTH;
  const leftMin = safe + half;
  const leftMax = geometry.x - gap - half;
  const rightMin = geometry.x + geometry.width + gap + half;
  const rightMax = screenWidth - safe - half;

  const party: QuestionRosterSlot[] = [];
  const n = Math.max(0, Math.floor(partyCount));
  if (n > 0) {
    const rows: number[] = [];
    if (n <= 3) {
      rows.push(n);
    } else {
      rows.push(2);
      let remaining = n - 2;
      while (remaining > 0) {
        const take = Math.min(3, remaining);
        rows.push(take);
        remaining -= take;
      }
    }
    const rowYs =
      rows.length === 1 ? [500] : rows.length === 2 ? [352, 540] : rows.map((_, index) => 300 + index * 120);
    rows.forEach((count, rowIndex) => {
      const xs = rowCenterXs(leftMin, leftMax, count);
      for (const x of xs) {
        party.push({ x, y: rowYs[rowIndex]!, artScale: QUESTION_PARTY_ART_SCALE });
      }
    });
  }

  const enemies: QuestionRosterSlot[] = [];
  const m = Math.max(0, Math.floor(enemyCount));
  if (m > 0) {
    const xs = rowCenterXs(rightMin, rightMax, m);
    for (const x of xs) {
      enemies.push({ x, y: 442, artScale: QUESTION_ENEMY_ART_SCALE });
    }
  }

  return { party, enemies };
}
