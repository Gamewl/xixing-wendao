import Phaser from 'phaser';
import { COLORS, CSS, FONTS } from './theme';
import {
  entryIconGlyph,
  iconToneColors,
  statusIconMeta,
  type EntryIconSpec,
  type IconTone,
  type IconToneColors,
} from './entryIconMeta';

/**
 * V2.4.1 战斗图标体系 · Phaser 渲染层。
 *
 * 设计语言（与「西行问道」玄墨/暗青/描金/朱砂统一）：
 * - 宝物：优先真实序列帧首帧（纹理 key `treasure-<id>`，帧名 0..9，128×128/帧）；
 *   外框 = 玄墨底 + 鎏金外框 + 稀有度色内环/光晕 + 四角金点；无纹理时回退「描金印章 + 首字」。
 * - 技能：八角符印（金调为主）；神通：圆形法印（天青/紫/火/玉等）；道具：圆角锦囊牌；
 *   三者中央放单字意象字形（楷体粗体），色调由 entryIconMeta 决定。
 * - 行动按钮：24px 左右矢量 Graphics 线描/小面积填色，颜色跟随按钮文字色（深青 ghost 用米金、
 *   金底按钮用深褐、朱砂 primary 用浅金），不使用 emoji 字体。
 * - 状态：小药丸（默认高 20px，宽自适应 ~36px）：玄墨+状态色 24% 混色底、1px 状态色描边、
 *   状态单字（12px bold）+ 剩余回合数（11px 米白）；emphasize 提亮（新附加高亮）。
 *
 * 约束：
 * - 不 import treasureCodex.ts（避免环依赖）；不加载外部图片/字体/音频；仅用 Graphics / Text / Sprite；
 * - 所有函数返回的容器中心均为 (0,0)，调用方直接 setPosition / setScale / setAlpha；
 * - 不依赖场景状态（不读存档、不改纹理缓存之外的东西）；重复调用不产生持久副作用。
 */

// ---------------------------------------------------------------------------
// 色调 / 颜色工具
// ---------------------------------------------------------------------------

/** 宝物序列帧纹理前缀（与 treasureCodex 的 `treasure-<id>` 一致）。 */
export const TREASURE_ICON_TEXTURE_PREFIX = 'treasure-';

/** 宝物的序列帧纹理 key；id 为空返回 null。 */
export function treasureIconTextureKey(id: string | undefined | null): string | null {
  const trimmed = typeof id === 'string' ? id.trim() : '';
  return trimmed.length > 0 ? `${TREASURE_ICON_TEXTURE_PREFIX}${trimmed}` : null;
}

/** CSS/0x 颜色 → Phaser 数值色；非法值回退 fallback。 */
function parseColorNumber(value: string | undefined, fallback: number): number {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim().replace(/^#/, '').replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(normalized)) return fallback;
  const full =
    normalized.length === 3
      ? normalized
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : normalized;
  const parsed = Number.parseInt(full, 16);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** 两色线性混色（t=0 → a，t=1 → b）。 */
function mixColor(a: number, b: number, t: number): number {
  const ratio = Math.max(0, Math.min(1, t));
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * ratio);
  const g = Math.round(ag + (bg - ag) * ratio);
  const bl = Math.round(ab + (bb - ab) * ratio);
  return (r << 16) | (g << 8) | bl;
}

// ---------------------------------------------------------------------------
// 公共类型
// ---------------------------------------------------------------------------

export interface EntryBadgeHandle {
  /** 容器中心为 (0,0)；调用方按需 setPosition / setScale。 */
  container: Phaser.GameObjects.Container;
  /** 实际使用的徽章尺寸（已规整为 ≥16 的整数）。 */
  size: number;
  /** 宝物是否使用了真实序列帧（`treasure-<id>` 纹理存在且为 artifact）。 */
  usesArt: boolean;
  /** 当前字形（宝物用真实图时仍回报回退字形，便于调试/无障碍文本）。 */
  glyph: string;
  /** 当前色调 key（gold/fire/water/...）。 */
  tone: string;
}

// ---------------------------------------------------------------------------
// 通用绘制小工具
// ---------------------------------------------------------------------------

/**
 * 透明占位矩形：让 `Container.getBounds()` 能返回完整徽章/图标/胶囊尺寸。
 * （Phaser 的 Graphics 不参与 Container.getBounds 的并集计算；没有它时状态胶囊的 getBounds
 * 只覆盖文字宽度，集成方按 bounds 排版会重叠。占位矩形 alpha=0，不参与视觉/输入。）
 */
function addBoundsBox(
  scene: Phaser.Scene,
  container: Phaser.GameObjects.Container,
  width: number,
  height: number,
): void {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const box = scene.add.rectangle(0, 0, w, h, 0x000000, 0);
  box.setOrigin(0.5, 0.5);
  container.add(box);
  container.setSize(w, h);
}

function addGlyph(
  scene: Phaser.Scene,
  container: Phaser.GameObjects.Container,
  glyph: string,
  fontSize: number,
  colorCss: string,
  yOffset = 0,
): Phaser.GameObjects.Text {
  const text = scene.add
    .text(0, yOffset, glyph, {
      fontFamily: FONTS.kai,
      fontSize: `${Math.max(10, Math.round(fontSize))}px`,
      fontStyle: 'bold',
      color: colorCss,
      align: 'center',
    })
    .setOrigin(0.5);
  text.setShadow(0, Math.max(1, fontSize * 0.07), 'rgba(0,0,0,0.78)', Math.max(1, fontSize * 0.14), false, true);
  container.add(text);
  return text;
}

function addDiamond(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  radius: number,
  color: number,
  alpha = 1,
): void {
  g.fillStyle(color, alpha);
  g.beginPath();
  g.moveTo(x, y - radius);
  g.lineTo(x + radius, y);
  g.lineTo(x, y + radius);
  g.lineTo(x - radius, y);
  g.closePath();
  g.fillPath();
}

function tracePolygon(g: Phaser.GameObjects.Graphics, points: readonly [number, number][]): void {
  g.beginPath();
  points.forEach((point, index) => {
    if (index === 0) g.moveTo(point[0], point[1]);
    else g.lineTo(point[0], point[1]);
  });
  g.closePath();
}

/** 宝物真实图外框：玄墨底 + 鎏金外框 + 稀有度色内环/光晕 + 四角金点。 */
function drawArtifactFrame(
  scene: Phaser.Scene,
  container: Phaser.GameObjects.Container,
  size: number,
  palette: IconToneColors,
  dim: boolean,
): void {
  const g = scene.add.graphics();
  container.add(g);
  const half = size / 2;
  const radius = size * 0.24;
  const soft = parseColorNumber(palette.soft, 0x1b2634);
  // 稀有度色柔光（略大于外框，叠在深色底上不刺眼）
  g.fillStyle(palette.main, dim ? 0.09 : 0.18);
  g.fillCircle(0, 0, size * 0.53);
  g.fillStyle(palette.main, dim ? 0.05 : 0.09);
  g.fillCircle(0, 0, size * 0.58);
  // 投影
  g.fillStyle(0x000000, dim ? 0.3 : 0.44);
  g.fillRoundedRect(-half + 1, -half + 2.2, size - 2, size - 2, radius);
  // 玄墨底
  g.fillStyle(COLORS.inkDeep, 0.98);
  g.fillRoundedRect(-half + 1, -half + 1, size - 2, size - 2, radius);
  // 稀有度色内底
  g.fillStyle(soft, dim ? 0.5 : 0.78);
  g.fillRoundedRect(-half + size * 0.1, -half + size * 0.1, size * 0.8, size * 0.8, radius * 0.62);
  // 鎏金外框
  g.lineStyle(Math.max(1.3, size * 0.055), COLORS.gold, dim ? 0.55 : 0.96);
  g.strokeRoundedRect(-half + 1, -half + 1, size - 2, size - 2, radius);
  // 稀有度色内环
  g.lineStyle(Math.max(1, size * 0.028), palette.main, dim ? 0.5 : 0.92);
  g.strokeRoundedRect(
    -half + size * 0.105,
    -half + size * 0.105,
    size * 0.79,
    size * 0.79,
    radius * 0.62,
  );
  // 四角金点（小尺寸省略，避免糊在一起）
  if (size >= 30) {
    g.fillStyle(COLORS.goldBright, dim ? 0.45 : 0.9);
    const inset = half - size * 0.085;
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      g.fillCircle(sx * inset, sy * inset, Math.max(1, size * 0.027));
    }
  }
}

/** 八角符印（技能）：玄墨底 + 色调外描边 + 金内环 + 左右金菱。 */
function drawOctagonSeal(
  scene: Phaser.Scene,
  container: Phaser.GameObjects.Container,
  size: number,
  palette: IconToneColors,
  dim: boolean,
): void {
  const g = scene.add.graphics();
  container.add(g);
  const half = size * 0.47;
  const cut = size * 0.2;
  const octagon = (h: number, c: number): [number, number][] => [
    [-h + c, -h],
    [h - c, -h],
    [h, -h + c],
    [h, h - c],
    [h - c, h],
    [-h + c, h],
    [-h, h - c],
    [-h, -h + c],
  ];
  const outer = octagon(half, cut);
  const soft = parseColorNumber(palette.soft, 0x3a2c12);
  // 投影
  g.fillStyle(0x000000, dim ? 0.3 : 0.42);
  tracePolygon(g, outer.map(([x, y]) => [x, y + 1.8] as [number, number]));
  g.fillPath();
  // 玄墨底 + 色调暗底
  g.fillStyle(COLORS.inkDeep, 0.98);
  tracePolygon(g, outer);
  g.fillPath();
  g.fillStyle(soft, dim ? 0.55 : 0.92);
  tracePolygon(g, octagon(half * 0.86, cut * 0.86));
  g.fillPath();
  // 色调外描边 + 鎏金内环
  g.lineStyle(Math.max(1.5, size * 0.072), palette.main, dim ? 0.55 : 0.98);
  tracePolygon(g, outer);
  g.strokePath();
  g.lineStyle(Math.max(1, size * 0.026), COLORS.gold, dim ? 0.35 : 0.62);
  tracePolygon(g, octagon(half * 0.84, cut * 0.84));
  g.strokePath();
  if (size >= 32) {
    const dx = half * 0.74;
    addDiamond(g, -dx, 0, Math.max(1.1, size * 0.034), COLORS.goldBright, dim ? 0.45 : 0.92);
    addDiamond(g, dx, 0, Math.max(1.1, size * 0.034), COLORS.goldBright, dim ? 0.45 : 0.92);
  }
}

/** 圆形法印（神通 / 通用回退）：玄墨底 + 色调外环 + 金内环 + 四斜金点。 */
function drawRoundSeal(
  scene: Phaser.Scene,
  container: Phaser.GameObjects.Container,
  size: number,
  palette: IconToneColors,
  dim: boolean,
): void {
  const g = scene.add.graphics();
  container.add(g);
  const radius = size * 0.47;
  const soft = parseColorNumber(palette.soft, 0x12283e);
  g.fillStyle(0x000000, dim ? 0.3 : 0.42);
  g.fillCircle(0, 1.8, radius);
  g.fillStyle(COLORS.inkDeep, 0.98);
  g.fillCircle(0, 0, radius);
  g.fillStyle(soft, dim ? 0.55 : 0.92);
  g.fillCircle(0, 0, radius * 0.85);
  g.lineStyle(Math.max(1.5, size * 0.072), palette.main, dim ? 0.55 : 0.98);
  g.strokeCircle(0, 0, radius);
  g.lineStyle(Math.max(1, size * 0.026), COLORS.gold, dim ? 0.35 : 0.62);
  g.strokeCircle(0, 0, radius * 0.83);
  if (size >= 32) {
    const off = radius * 0.62;
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      addDiamond(g, sx * off, sy * off, Math.max(1, size * 0.03), COLORS.goldBright, dim ? 0.45 : 0.9);
    }
  }
}

/** 圆角印章牌（道具 / 宝物无素材回退）：玄墨底 + 色调描边 + 内环/角饰。 */
function drawRoundedSeal(
  scene: Phaser.Scene,
  container: Phaser.GameObjects.Container,
  size: number,
  palette: IconToneColors,
  dim: boolean,
  variant: 'item' | 'artifact',
): void {
  const g = scene.add.graphics();
  container.add(g);
  const half = size * 0.47;
  const radius = size * 0.22;
  const soft = parseColorNumber(palette.soft, 0x10302a);
  g.fillStyle(0x000000, dim ? 0.3 : 0.42);
  g.fillRoundedRect(-half, -half + 1.8, half * 2, half * 2, radius);
  g.fillStyle(COLORS.inkDeep, 0.98);
  g.fillRoundedRect(-half, -half, half * 2, half * 2, radius);
  g.fillStyle(soft, dim ? 0.55 : 0.92);
  g.fillRoundedRect(-half + size * 0.085, -half + size * 0.085, size * 0.69, size * 0.69, radius * 0.72);
  // 宝物回退：鎏金外框 + 稀有度内环（与真实图外框一致）；道具：色调外框 + 金内环。
  if (variant === 'artifact') {
    g.lineStyle(Math.max(1.4, size * 0.06), COLORS.gold, dim ? 0.55 : 0.96);
    g.strokeRoundedRect(-half, -half, half * 2, half * 2, radius);
    g.lineStyle(Math.max(1, size * 0.028), palette.main, dim ? 0.5 : 0.9);
    g.strokeRoundedRect(-half + size * 0.09, -half + size * 0.09, size * 0.68, size * 0.68, radius * 0.72);
  } else {
    g.lineStyle(Math.max(1.5, size * 0.072), palette.main, dim ? 0.55 : 0.98);
    g.strokeRoundedRect(-half, -half, half * 2, half * 2, radius);
    g.lineStyle(Math.max(1, size * 0.026), COLORS.gold, dim ? 0.35 : 0.62);
    g.strokeRoundedRect(-half + size * 0.09, -half + size * 0.09, size * 0.68, size * 0.68, radius * 0.72);
  }
  if (size >= 32) {
    const off = half * 0.7;
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const) {
      addDiamond(g, sx * off, sy * off, Math.max(1, size * 0.03), COLORS.goldBright, dim ? 0.45 : 0.9);
    }
  }
}

function glyphFontSizeFor(size: number): number {
  return Math.max(12, Math.round(size * 0.56));
}

// ---------------------------------------------------------------------------
// 条目徽章（技能 / 宝物 / 神通 / 道具）
// ---------------------------------------------------------------------------

/**
 * 绘制条目徽章，返回中心 (0,0) 的容器。
 * - `spec.kind === 'artifact'` 且场景纹理 `treasure-<id>` 存在：显示真实序列帧（`opts.frame` 默认 0；
 *   最近邻、缩放至约 size×0.78 居中、外套鎏金圆角方框 + 稀有度色光晕/内环），`usesArt = true`。
 * - 其余情况（含宝物无纹理）：程序化印章徽章（技能八角符印 / 神通圆形法印 / 道具圆角锦囊牌 /
 *   宝物回退鎏金印章），中央为 entryIconGlyph 给出的单字，`usesArt = false`。
 * - `opts.dim`：降亮/去饱和（禁用、未拥有、非当前目标等），文字/描边/图仍可辨。
 */
export function createEntryBadge(
  scene: Phaser.Scene,
  spec: EntryIconSpec,
  size: number,
  opts: { frame?: number; dim?: boolean } = {},
): EntryBadgeHandle {
  const safeSize = Math.max(16, Math.round(size));
  const dim = opts.dim === true;
  const meta = entryIconGlyph(spec);
  const tone: IconTone = meta.tone;
  const palette = iconToneColors(tone);
  const container = scene.add.container(0, 0);
  addBoundsBox(scene, container, safeSize, safeSize);
  // 置灰条目整体降透明（与 CombatScene「置灰条目整体降透明」口径一致），内部描边/图再各自降亮。
  if (dim) container.setAlpha(0.66);

  if (spec.kind === 'artifact') {
    const key = treasureIconTextureKey(spec.id);
    const texture = key !== null && scene.textures.exists(key) ? scene.textures.get(key) : null;
    if (key !== null && texture !== null) {
      drawArtifactFrame(scene, container, safeSize, palette, dim);
      const frameNames = texture.getFrameNames();
      const requested = Math.max(0, Math.floor(Number.isFinite(opts.frame ?? 0) ? (opts.frame ?? 0) : 0));
      let frameName: string | undefined;
      if (frameNames.length > 0) {
        const wanted = String(requested);
        frameName = frameNames.includes(wanted) ? wanted : frameNames[0];
      }
      const sprite = scene.add.sprite(0, 0, key, frameName);
      try {
        // 像素序列帧最近邻，避免缩放后发糊（纹理通常已是 NEAREST，这里兜底）。
        texture.setFilter(Phaser.Textures.FilterMode.NEAREST);
      } catch {
        // 滤镜设置失败不影响展示。
      }
      const frameWidth = Math.max(1, sprite.width || 128);
      sprite.setScale((safeSize * 0.78) / frameWidth);
      if (dim) {
        sprite.setTint(0x59677a);
        sprite.setAlpha(0.82);
      }
      container.add(sprite);
      return { container, size: safeSize, usesArt: true, glyph: meta.glyph, tone };
    }
    drawRoundedSeal(scene, container, safeSize, palette, dim, 'artifact');
    addGlyph(scene, container, meta.glyph, glyphFontSizeFor(safeSize) * 0.94, palette.css, -safeSize * 0.01);
    return { container, size: safeSize, usesArt: false, glyph: meta.glyph, tone };
  }

  if (spec.kind === 'skill') {
    drawOctagonSeal(scene, container, safeSize, palette, dim);
  } else if (spec.kind === 'divine') {
    drawRoundSeal(scene, container, safeSize, palette, dim);
  } else if (spec.kind === 'item') {
    drawRoundedSeal(scene, container, safeSize, palette, dim, 'item');
  } else {
    // attack / defend / flee：若被直接用于徽章，按圆形法印处理。
    drawRoundSeal(scene, container, safeSize, palette, dim);
  }
  addGlyph(scene, container, meta.glyph, glyphFontSizeFor(safeSize), palette.css, safeSize * 0.015);
  return { container, size: safeSize, usesArt: false, glyph: meta.glyph, tone };
}

// ---------------------------------------------------------------------------
// 行动按钮图标（矢量 Graphics，7 种）
// ---------------------------------------------------------------------------

/** 行动按钮图标键（与 entryIconMeta.ACTION_ICON_KEYS 一致）。 */
export type ActionIconKey = 'attack' | 'skill' | 'artifact' | 'divine' | 'item' | 'defend' | 'flee';

/**
 * 行动按钮前方的小图标（攻击/技能/宝物/神通/道具/防御/逃跑）。
 * - 24px 左右清晰可辨；颜色使用传入 `colorCss`（通常为按钮文字色），深色/金色按钮底都可读；
 * - 纯 Graphics 线描 + 小面积填色，不依赖 emoji/外部字体；返回中心 (0,0) 的容器。
 */
export function createActionIcon(
  scene: Phaser.Scene,
  key: ActionIconKey,
  size: number,
  colorCss: string,
): Phaser.GameObjects.Container {
  const s = Math.max(12, Number.isFinite(size) ? size : 24);
  const color = parseColorNumber(colorCss, COLORS.goldPale);
  const container = scene.add.container(0, 0);
  addBoundsBox(scene, container, s, s);
  const g = scene.add.graphics();
  container.add(g);
  const lw = Math.max(1.6, s * 0.09);

  const fillPolygon = (points: readonly [number, number][], alpha = 0.96): void => {
    g.fillStyle(color, alpha);
    tracePolygon(g, points);
    g.fillPath();
  };
  const strokeLine = (points: readonly [number, number][], width = lw, alpha = 1): void => {
    g.lineStyle(width, color, alpha);
    g.beginPath();
    points.forEach((point, index) => {
      if (index === 0) g.moveTo(point[0], point[1]);
      else g.lineTo(point[0], point[1]);
    });
    g.strokePath();
  };
  const strokePolygon = (points: readonly [number, number][], width = lw, alpha = 1): void => {
    g.lineStyle(width, color, alpha);
    tracePolygon(g, points);
    g.strokePath();
  };
  const P = (x: number, y: number): [number, number] => [x * s, y * s];

  switch (key) {
    case 'attack': {
      // 斜剑：剑身（实心）+ 护手 + 握柄 + 剑首。
      fillPolygon([P(0.39, -0.39), P(0.047, 0.087), P(-0.087, -0.047)]);
      strokeLine([P(-0.155, -0.115), P(0.115, 0.155)], lw * 1.08);
      strokeLine([P(-0.02, 0.02), P(-0.24, 0.24)], lw * 0.95);
      g.fillStyle(color, 1);
      g.fillCircle(-0.28 * s, 0.28 * s, Math.max(1.4, s * 0.055));
      break;
    }
    case 'skill': {
      // 四芒星符纹 + 小星 + 光点（与宝物的葫芦/宝珠明显区分）。
      const star = (cx: number, cy: number, outer: number, inner: number): [number, number][] => [
        P(cx, cy - outer),
        P(cx + inner, cy - inner),
        P(cx + outer, cy),
        P(cx + inner, cy + inner),
        P(cx, cy + outer),
        P(cx - inner, cy + inner),
        P(cx - outer, cy),
        P(cx - inner, cy - inner),
      ];
      fillPolygon(star(0, 0, 0.41, 0.105), 1);
      fillPolygon(star(0.285, -0.285, 0.135, 0.038), 0.95);
      g.fillStyle(color, 0.92);
      g.fillCircle(-0.3 * s, 0.3 * s, Math.max(1.2, s * 0.038));
      g.fillCircle(-0.33 * s, -0.2 * s, Math.max(1, s * 0.026));
      break;
    }
    case 'artifact': {
      // 国风葫芦：上下两球（相交成腰）+ 藤柄 + 高光弧 + 底珠点。
      g.lineStyle(lw, color, 1);
      g.strokeCircle(0, 0.15 * s, 0.25 * s);
      g.strokeCircle(0, -0.17 * s, 0.155 * s);
      strokeLine([P(0, -0.325), P(0.045, -0.375), P(0.09, -0.39)], lw * 0.85);
      g.lineStyle(Math.max(1.1, s * 0.055), color, 0.72);
      g.beginPath();
      g.arc(0, 0.15 * s, 0.165 * s, Math.PI * 1.02, Math.PI * 1.48, false);
      g.strokePath();
      g.fillStyle(color, 0.95);
      g.fillCircle(-0.07 * s, 0.1 * s, Math.max(1.2, s * 0.045));
      break;
    }
    case 'divine': {
      // 祥云 + 法印小菱形（神通）。
      g.fillStyle(color, 0.96);
      g.fillRoundedRect(-0.34 * s, 0.1 * s, 0.68 * s, 0.22 * s, 0.11 * s);
      g.fillCircle(-0.2 * s, 0.15 * s, 0.15 * s);
      g.fillCircle(0, 0.04 * s, 0.21 * s);
      g.fillCircle(0.22 * s, 0.16 * s, 0.14 * s);
      addDiamond(g, 0.31 * s, -0.32 * s, 0.075 * s, color, 1);
      addDiamond(g, -0.34 * s, -0.26 * s, 0.045 * s, color, 0.8);
      break;
    }
    case 'item': {
      // 锦囊：束口圆囊 + 束带 + 收口 + 双结 + 囊心点。
      g.lineStyle(lw, color, 1);
      g.strokeCircle(0, 0.13 * s, 0.26 * s);
      strokeLine([P(-0.17, -0.08), P(0.17, -0.08)], lw);
      strokeLine([P(-0.12, -0.09), P(-0.06, -0.3)], lw * 0.9);
      strokeLine([P(0.12, -0.09), P(0.06, -0.3)], lw * 0.9);
      g.fillStyle(color, 0.96);
      g.fillCircle(-0.09 * s, -0.345 * s, 0.058 * s);
      g.fillCircle(0.09 * s, -0.345 * s, 0.058 * s);
      g.fillCircle(0, 0.14 * s, Math.max(1.2, s * 0.05));
      break;
    }
    case 'defend': {
      // 盾牌：盾形描边 + 半透填色 + 十字护纹。
      const shield: [number, number][] = [
        P(-0.3, -0.32),
        P(0.3, -0.32),
        P(0.31, 0.03),
        P(0.21, 0.25),
        P(0, 0.43),
        P(-0.21, 0.25),
        P(-0.31, 0.03),
      ];
      fillPolygon(shield, 0.24);
      strokePolygon(shield, lw * 1.05);
      strokeLine([P(0, -0.19), P(0, 0.3)], Math.max(1.2, s * 0.065), 0.95);
      strokeLine([P(-0.17, -0.055), P(0.17, -0.055)], Math.max(1.2, s * 0.065), 0.95);
      break;
    }
    case 'flee': {
      // 令旗：旗杆 + 旗首 + 燕尾旗面 + 两道动势线。
      strokeLine([P(-0.24, 0.4), P(-0.24, -0.4)], lw * 1.05);
      g.fillStyle(color, 1);
      g.fillCircle(-0.24 * s, -0.4 * s, Math.max(1.4, s * 0.058));
      fillPolygon(
        [P(-0.24, -0.34), P(0.34, -0.28), P(0.22, -0.16), P(0.34, -0.04), P(-0.24, -0.02)],
        0.95,
      );
      strokeLine([P(-0.38, -0.1), P(-0.32, -0.1)], Math.max(1.1, s * 0.05), 0.55);
      strokeLine([P(-0.4, 0.06), P(-0.32, 0.06)], Math.max(1.1, s * 0.05), 0.55);
      break;
    }
    default: {
      // 运行时兜底：四芒星。
      addDiamond(g, 0, 0, 0.36 * s, color, 0.95);
      break;
    }
  }
  return container;
}

// ---------------------------------------------------------------------------
// 状态徽章 / 状态图标
// ---------------------------------------------------------------------------

function turnsLabelFor(turns: number): string {
  if (!Number.isFinite(turns)) return turns > 0 ? '∞' : '';
  if (turns <= 0) return '';
  return String(Math.min(99, Math.round(turns)));
}

/**
 * 状态小药丸（图标+回合数）：默认高 20px、宽自适应（单数字约 36px）。
 * - 底色 = 玄墨 + 状态色 24% 混色；1px 状态色描边；状态单字 12px bold（状态色）+ 回合 11px（米白/金）。
 * - `opts.emphasize`：新附加高亮（底色 42% 混色、描边更亮更粗、外圈金/状态色柔光、数字用暖金）。
 * - `turns <= 0` 不显示回合数（只留状态字）；非有限正数显示 `∞`。
 */
export function createStatusChip(
  scene: Phaser.Scene,
  kind: string,
  turns: number,
  opts: { height?: number; emphasize?: boolean } = {},
): Phaser.GameObjects.Container {
  const meta = statusIconMeta(kind);
  const height = Math.max(16, Math.round(opts.height ?? 20));
  const emphasize = opts.emphasize === true;
  const glyphSize = Math.max(10, Math.round(height * 0.6));
  const numSize = Math.max(9, Math.round(height * 0.55));
  const padX = Math.max(5, Math.round(height * 0.4));
  const gap = Math.max(1, Math.round(height * 0.08));

  const glyphText = scene.add
    .text(0, 0, meta.glyph, {
      fontFamily: FONTS.body,
      fontSize: `${glyphSize}px`,
      fontStyle: 'bold',
      color: meta.css,
      align: 'center',
    })
    .setOrigin(0, 0.5)
    .setShadow(0, 1, 'rgba(0,0,0,0.8)', 2);
  const turnsLabel = turnsLabelFor(turns);
  const numText =
    turnsLabel.length > 0
      ? scene.add
          .text(0, 0, turnsLabel, {
            fontFamily: FONTS.body,
            fontSize: `${numSize}px`,
            fontStyle: 'bold',
            color: emphasize ? '#fff2d2' : '#f4e7c8',
            align: 'center',
          })
          .setOrigin(0, 0.5)
          .setShadow(0, 1, 'rgba(0,0,0,0.8)', 2)
      : null;
  const contentWidth = glyphText.width + (numText ? gap + numText.width : 0);
  const width = Math.max(height, Math.ceil(contentWidth + padX * 2));
  const radius = height / 2;

  const container = scene.add.container(0, 0);
  // 供 Container.getBounds() 返回完整胶囊宽高（含 1px 描边余量）；集成方据此横向排布。
  addBoundsBox(scene, container, width + 2, height + 2);

  const bg = scene.add.graphics();
  const bgDark = mixColor(0x0a1a2a, meta.color, emphasize ? 0.42 : 0.24);
  if (emphasize) {
    // 外圈柔光（新附加高亮）
    bg.lineStyle(2, mixColor(0x0a1a2a, meta.color, 0.6), 0.55);
    bg.strokeRoundedRect(-width / 2 - 1.5, -height / 2 - 1.5, width + 3, height + 3, radius + 1.5);
  }
  bg.fillStyle(0x000000, 0.34);
  bg.fillRoundedRect(-width / 2, -height / 2 + 1.5, width, height, radius);
  bg.fillStyle(bgDark, 0.97);
  bg.fillRoundedRect(-width / 2, -height / 2, width, height, radius);
  bg.lineStyle(emphasize ? 1.8 : 1.2, meta.color, emphasize ? 1 : 0.94);
  bg.strokeRoundedRect(-width / 2, -height / 2, width, height, radius);
  if (emphasize) {
    bg.lineStyle(1, 0xffe6a6, 0.5);
    bg.strokeRoundedRect(-width / 2 + 2.5, -height / 2 + 2.5, width - 5, height - 5, Math.max(2, radius - 2.5));
  }

  container.add(bg);
  let x = -width / 2 + padX;
  glyphText.setPosition(x, 0.5);
  container.add(glyphText);
  x += glyphText.width + gap;
  if (numText) {
    numText.setPosition(x, 0.5);
    container.add(numText);
  }
  return container;
}

/**
 * 纯圆形状态图标（供飘字前缀 / 状态栏小标）：深色底 + 状态色描边与内环 + 状态单字。
 * `size` 建议 20–24；返回中心 (0,0) 容器。
 */
export function createStatusGlyph(scene: Phaser.Scene, kind: string, size: number): Phaser.GameObjects.Container {
  const meta = statusIconMeta(kind);
  const s = Math.max(14, Math.round(Number.isFinite(size) ? size : 22));
  const radius = s * 0.46;
  const container = scene.add.container(0, 0);
  addBoundsBox(scene, container, s, s);
  const bg = scene.add.graphics();
  const fill = mixColor(0x06121f, meta.color, 0.22);
  bg.fillStyle(0x000000, 0.34);
  bg.fillCircle(0, 1.2, radius);
  bg.fillStyle(fill, 0.98);
  bg.fillCircle(0, 0, radius);
  bg.lineStyle(Math.max(1.5, s * 0.085), meta.color, 0.96);
  bg.strokeCircle(0, 0, radius);
  bg.lineStyle(1, 0xffe6a6, 0.32);
  bg.strokeCircle(0, 0, radius * 0.78);
  container.add(bg);
  const glyphSize = Math.max(11, Math.round(s * 0.55));
  const glyph = scene.add
    .text(0, 0.5, meta.glyph, {
      fontFamily: FONTS.body,
      fontSize: `${glyphSize}px`,
      fontStyle: 'bold',
      color: meta.css,
      align: 'center',
    })
    .setOrigin(0.5)
    .setShadow(0, 1, 'rgba(0,0,0,0.82)', 2);
  container.add(glyph);
  return container;
}

/** 供调用方调试/无障碍：状态单字与标签（同 statusIconMeta）。 */
export function statusReadableLabel(kind: string): string {
  return statusIconMeta(kind).label;
}

/** 行动键默认图标色（幽灵按钮文字色），供未显式传色时兜底。 */
export const ACTION_ICON_DEFAULT_COLOR = CSS.goldPale;
