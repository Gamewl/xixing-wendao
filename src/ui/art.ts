import type Phaser from 'phaser';
import { FONTS } from './theme';

/**
 * 全部视觉资源均由 Canvas 2D 在启动时程序化绘制：
 * 不依赖外部图片/字体/CDN，既符合「色块 + 文字占位」的阶段目标，
 * 也用规范书的齐天金、袈裟红、深空蓝、卷轴米与云雾青建立了统一气质。
 */

const W = 720;
const H = 1280;
/** 横屏回合制（v0.3.0）设计分辨率；旧竖屏纹理保持不变。 */
const LW = 1280;
const LH = 720;

export const TEX = {
  menuBg: 'bg-menu',
  mapBg: 'bg-map',
  battleBg: 'bg-battle',
  rpgMenuBg: 'bg-rpg-menu',
  rpgMapBg: 'bg-rpg-map',
  rpgBattleBg: 'bg-rpg-battle',
  title: 'title-xixing',
  glow: 'fx-glow',
  mist: 'fx-mist',
  heartFull: 'fx-heart-full',
  heartEmpty: 'fx-heart-empty',
  rays: 'fx-rays',
  lingShan: 'map-ling-shan',
  starFull: 'fx-star-full',
  starHalf: 'fx-star-half',
  starEmpty: 'fx-star-empty',
} as const;

type Ctx = CanvasRenderingContext2D;
type GradientStop = [offset: number, color: string];

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function createTexture(
  scene: Phaser.Scene,
  key: string,
  width: number,
  height: number,
  paint: (ctx: Ctx, width: number, height: number) => void,
): void {
  if (scene.textures.exists(key)) scene.textures.remove(key);
  const texture = scene.textures.createCanvas(key, width, height);
  if (!texture) throw new Error(`无法创建画布纹理：${key}`);
  const ctx = texture.getContext();
  paint(ctx, width, height);
  texture.refresh();
}

function linear(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, stops: GradientStop[]): CanvasGradient {
  const gradient = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  return gradient;
}

function radial(
  ctx: Ctx,
  cx: number,
  cy: number,
  radius: number,
  stops: GradientStop[],
  innerRadius = 0,
): CanvasGradient {
  const gradient = ctx.createRadialGradient(cx, cy, innerRadius, cx, cy, radius);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  return gradient;
}

function fillBackdrop(ctx: Ctx, stops: GradientStop[], height = H, width = W): void {
  ctx.fillStyle = linear(ctx, 0, 0, 0, height, stops);
  ctx.fillRect(0, 0, width, height);
}

function glowBlob(
  ctx: Ctx,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  alpha = 1,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = radial(ctx, cx, cy, radius, [
    [0, color],
    [0.55, color.replace(/[\d.]+\)$/, '0.35)')],
    [1, color.replace(/[\d.]+\)$/, '0)')],
  ]);
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.restore();
}

function paintStars(
  ctx: Ctx,
  count: number,
  seed: number,
  options: {
    maxY?: number;
    minY?: number;
    maxX?: number;
    color?: string;
    alpha?: number;
    sparkles?: number;
  } = {},
): void {
  const { maxY = 560, minY = 0, maxX = W, color = '#f7e6bd', alpha = 0.55, sparkles = 5 } = options;
  const rnd = makeRng(seed);
  for (let i = 0; i < count; i += 1) {
    const x = rnd() * maxX;
    const y = minY + rnd() * (maxY - minY);
    const r = 0.5 + rnd() * 1.5;
    ctx.globalAlpha = alpha * (0.25 + rnd() * 0.65);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < sparkles; i += 1) {
    const x = 30 + rnd() * (maxX - 60);
    const y = minY + 20 + rnd() * Math.max(40, maxY - minY - 40);
    paintSparkle(ctx, x, y, 3 + rnd() * 5, color, alpha * (0.45 + rnd() * 0.4));
  }
  ctx.globalAlpha = 1;
}

function paintSparkle(ctx: Ctx, x: number, y: number, r: number, color = '#ffe8af', alpha = 0.8): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(r * 0.14, -r * 0.14, r, 0);
  ctx.quadraticCurveTo(r * 0.14, r * 0.14, 0, r);
  ctx.quadraticCurveTo(-r * 0.14, r * 0.14, -r, 0);
  ctx.quadraticCurveTo(-r * 0.14, -r * 0.14, 0, -r);
  ctx.fill();
  ctx.restore();
}

function paintMistBand(
  ctx: Ctx,
  y: number,
  height: number,
  color: string,
  alpha: number,
  seed: number,
  maxX = W,
): void {
  const rnd = makeRng(seed);
  ctx.save();
  for (let i = 0; i < 12; i += 1) {
    const x = -80 + rnd() * (maxX + 160);
    const cy = y + (rnd() - 0.5) * height * 0.7;
    const radius = 90 + rnd() * 130;
    ctx.save();
    ctx.translate(x, cy);
    ctx.scale(1.9 + rnd() * 1.2, 0.18 + rnd() * 0.14);
    ctx.globalAlpha = alpha * (0.34 + rnd() * 0.55);
    ctx.fillStyle = radial(ctx, 0, 0, radius, [
      [0, color],
      [0.55, color],
      [1, 'rgba(255,255,255,0)'],
    ]);
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function paintRidge(
  ctx: Ctx,
  points: ReadonlyArray<readonly [number, number]>,
  topColor: string,
  bottomColor: string,
  options: { bottom?: number; right?: number; rim?: string; rimAlpha?: number } = {},
): void {
  const { bottom = H, right = W, rim, rimAlpha = 1 } = options;
  const minY = Math.min(...points.map((point) => point[1]));
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(points[0]![0], points[0]![1]);
  for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i]![0], points[i]![1]);
  ctx.lineTo(right, points[points.length - 1]![1]);
  ctx.lineTo(right, bottom);
  ctx.lineTo(0, bottom);
  ctx.closePath();
  ctx.fillStyle = linear(ctx, 0, minY, 0, bottom, [
    [0, topColor],
    [1, bottomColor],
  ]);
  ctx.fill();
  if (rim) {
    ctx.beginPath();
    ctx.moveTo(points[0]![0], points[0]![1]);
    for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i]![0], points[i]![1]);
    ctx.strokeStyle = rim;
    ctx.globalAlpha = rimAlpha;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  ctx.restore();
}

function paintVignette(ctx: Ctx, strength = 0.55, tint = '3, 9, 16', width = W, height = H): void {
  ctx.save();
  ctx.fillStyle = radial(ctx, width / 2, height * 0.47, height * 0.78, [
    [0, `rgba(${tint}, 0)`],
    [0.58, `rgba(${tint}, 0)`],
    [1, `rgba(${tint}, ${strength})`],
  ]);
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

function paintGrain(
  ctx: Ctx,
  seed: number,
  count: number,
  lightAlpha = 0.035,
  darkAlpha = 0.045,
  width = W,
  height = H,
): void {
  const rnd = makeRng(seed);
  ctx.save();
  for (let i = 0; i < count; i += 1) {
    const x = rnd() * width;
    const y = rnd() * height;
    const size = 0.6 + rnd() * 1.8;
    ctx.globalAlpha = rnd() * (rnd() > 0.5 ? lightAlpha : darkAlpha);
    ctx.fillStyle = rnd() > 0.5 ? '#fff7e3' : '#000000';
    ctx.fillRect(x, y, size, size);
  }
  ctx.restore();
}

function paintPine(ctx: Ctx, x: number, y: number, scale: number, color = '#06151f'): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  ctx.fillRect(-2.5, -48, 5, 48);
  for (let i = 0; i < 4; i += 1) {
    const top = -102 + i * 18;
    const bottom = -48 + i * 16;
    const halfWidth = 12 + i * 7;
    ctx.beginPath();
    ctx.moveTo(0, top);
    ctx.lineTo(halfWidth, bottom);
    ctx.lineTo(-halfWidth, bottom);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

interface PagodaPalette {
  platform: string;
  bodyTop: string;
  bodyBottom: string;
  roofTop: string;
  roofBottom: string;
  roofStroke: string;
  rim: string;
  window: string;
  windowGlow: string;
  pillar: string;
  outline: string;
}

const DARK_PAGODA: PagodaPalette = {
  platform: '#081A26',
  bodyTop: '#173749',
  bodyBottom: '#0A1F2D',
  roofTop: '#21495A',
  roofBottom: '#0C2433',
  roofStroke: 'rgba(245, 204, 124, 0.58)',
  rim: 'rgba(255, 222, 150, 0.7)',
  window: '#FFD27B',
  windowGlow: 'rgba(255, 197, 105, 0.34)',
  pillar: 'rgba(226, 178, 97, 0.62)',
  outline: 'rgba(4, 13, 20, 0.65)',
};

const GOLDEN_PAGODA: PagodaPalette = {
  platform: '#B88A45',
  bodyTop: '#FFF0C9',
  bodyBottom: '#E4BB72',
  roofTop: '#DFB05B',
  roofBottom: '#A36D25',
  roofStroke: '#5B3A16',
  rim: '#FFF2C2',
  window: '#FFD680',
  windowGlow: 'rgba(255, 206, 116, 0.5)',
  pillar: '#8F2E2D',
  outline: 'rgba(76, 45, 15, 0.7)',
};

function paintPagodaTier(
  ctx: Ctx,
  bodyTop: number,
  bodyHeight: number,
  bodyWidth: number,
  roofWidth: number,
  roofY: number,
  roofHeight: number,
  palette: PagodaPalette,
): void {
  ctx.save();
  // 墙体
  ctx.fillStyle = linear(ctx, 0, bodyTop, 0, bodyTop + bodyHeight, [
    [0, palette.bodyTop],
    [1, palette.bodyBottom],
  ]);
  ctx.fillRect(-bodyWidth / 2, bodyTop, bodyWidth, bodyHeight);
  ctx.strokeStyle = palette.outline;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-bodyWidth / 2, bodyTop, bodyWidth, bodyHeight);
  // 立柱
  ctx.fillStyle = palette.pillar;
  ctx.fillRect(-bodyWidth / 2, bodyTop, 2.4, bodyHeight);
  ctx.fillRect(bodyWidth / 2 - 2.4, bodyTop, 2.4, bodyHeight);
  // 窗
  const windows = bodyWidth >= 58 ? 3 : bodyWidth >= 38 ? 2 : 1;
  const winW = windows === 3 ? 7 : 8;
  const winH = Math.max(8, bodyHeight * 0.42);
  const gap = bodyWidth / (windows + 1);
  for (let i = 0; i < windows; i += 1) {
    const cx = -bodyWidth / 2 + gap * (i + 1);
    ctx.fillStyle = palette.windowGlow;
    ctx.beginPath();
    ctx.arc(cx, bodyTop + bodyHeight * 0.56, winW * 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.window;
    ctx.fillRect(cx - winW / 2, bodyTop + bodyHeight * 0.56 - winH / 2, winW, winH);
    ctx.strokeStyle = palette.outline;
    ctx.lineWidth = 0.9;
    ctx.strokeRect(cx - winW / 2, bodyTop + bodyHeight * 0.56 - winH / 2, winW, winH);
  }
  // 飞檐
  const eaveDrop = roofHeight * 0.72;
  ctx.beginPath();
  ctx.moveTo(-roofWidth / 2, roofY + eaveDrop);
  ctx.quadraticCurveTo(-roofWidth / 2 + roofWidth * 0.16, roofY + eaveDrop * 0.52, -bodyWidth / 2 - 9, roofY + roofHeight);
  ctx.lineTo(bodyWidth / 2 + 9, roofY + roofHeight);
  ctx.quadraticCurveTo(roofWidth / 2 - roofWidth * 0.16, roofY + eaveDrop * 0.52, roofWidth / 2, roofY + eaveDrop);
  ctx.quadraticCurveTo(roofWidth / 2 - 11, roofY + roofHeight * 0.32, bodyWidth / 2 + 2, roofY + 1.5);
  ctx.lineTo(-bodyWidth / 2 - 2, roofY + 1.5);
  ctx.quadraticCurveTo(-roofWidth / 2 + 11, roofY + roofHeight * 0.32, -roofWidth / 2, roofY + eaveDrop);
  ctx.closePath();
  ctx.fillStyle = linear(ctx, 0, roofY, 0, roofY + roofHeight, [
    [0, palette.roofTop],
    [1, palette.roofBottom],
  ]);
  ctx.fill();
  ctx.strokeStyle = palette.roofStroke;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // 屋脊高光
  ctx.beginPath();
  ctx.moveTo(-bodyWidth / 2 - 2, roofY + 1.5);
  ctx.lineTo(bodyWidth / 2 + 2, roofY + 1.5);
  ctx.strokeStyle = palette.rim;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function paintPagoda(
  ctx: Ctx,
  cx: number,
  baseY: number,
  scale = 1,
  palette: PagodaPalette = DARK_PAGODA,
): void {
  ctx.save();
  ctx.translate(cx, baseY);
  ctx.scale(scale, scale);

  // 小山台与地基
  ctx.fillStyle = palette.platform;
  ctx.beginPath();
  ctx.ellipse(0, 5, 68, 15, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(-46, -13, 92, 13);
  ctx.fillRect(-54, -5, 108, 7);
  ctx.strokeStyle = palette.outline;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-46, -13, 92, 13);

  // 三层楼阁
  paintPagodaTier(ctx, -64, 52, 62, 114, -82, 22, palette);
  paintPagodaTier(ctx, -112, 42, 46, 90, -128, 20, palette);
  paintPagodaTier(ctx, -154, 36, 32, 70, -169, 17, palette);

  // 塔刹
  ctx.strokeStyle = palette.roofStroke;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(0, -168);
  ctx.lineTo(0, -214);
  ctx.stroke();
  ctx.fillStyle = palette.roofTop;
  for (let i = 0; i < 3; i += 1) {
    ctx.beginPath();
    ctx.ellipse(0, -180 - i * 9, 7 - i * 1.4, 2.7, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, -216, 4.2, 0, Math.PI * 2);
  ctx.fillStyle = palette.rim;
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// 主菜单 · 长夜灵山
// ---------------------------------------------------------------------------

function paintTitleTexture(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);
  const chars = Array.from('西行问道');
  const xs = [141, 287, 433, 579];
  const font = `900 134px ${FONTS.title}`;

  // 背后柔光
  const halo = radial(ctx, 360, 126, 310, [
    [0, 'rgba(255, 206, 112, 0.28)'],
    [0.45, 'rgba(255, 196, 88, 0.1)'],
    [1, 'rgba(255, 196, 88, 0)'],
  ]);
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, width, height);

  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 深色投影
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 11;
  ctx.fillStyle = 'rgba(12, 9, 5, 0.92)';
  chars.forEach((char, index) => ctx.fillText(char, xs[index]!, 128));
  ctx.restore();

  // 深墨外描边 + 古铜中描边
  chars.forEach((char, index) => {
    ctx.strokeStyle = '#1D1309';
    ctx.lineWidth = 15;
    ctx.strokeText(char, xs[index]!, 128);
  });
  chars.forEach((char, index) => {
    ctx.strokeStyle = '#815416';
    ctx.lineWidth = 8;
    ctx.strokeText(char, xs[index]!, 128);
  });

  // 金箔渐变填充
  const gold = linear(ctx, 0, 48, 0, 214, [
    [0, '#FFFBE9'],
    [0.2, '#FFEFA9'],
    [0.42, '#FFD76B'],
    [0.58, '#E4AC3E'],
    [0.72, '#C58B27'],
    [0.86, '#F5D478'],
    [1, '#FFE9A3'],
  ]);
  chars.forEach((char, index) => {
    ctx.fillStyle = gold;
    ctx.fillText(char, xs[index]!, 128);
  });

  // 金边高光
  chars.forEach((char, index) => {
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = '#FFF6D6';
    ctx.lineWidth = 1.4;
    ctx.strokeText(char, xs[index]!, 126.5);
    ctx.restore();
  });

  // 零星金屑
  paintSparkle(ctx, 72, 100, 7, '#ffe9ad', 0.82);
  paintSparkle(ctx, 655, 90, 5, '#ffe9ad', 0.66);
  paintSparkle(ctx, 625, 208, 4, '#ffe9ad', 0.58);
  paintSparkle(ctx, 96, 202, 3.5, '#ffe9ad', 0.48);
}

function paintMenuBackground(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);

  // 夜空：深空蓝 → 墨青 → 深海
  fillBackdrop(ctx, [
    [0, '#050f1b'],
    [0.3, '#0b2032'],
    [0.56, '#113246'],
    [0.76, '#0c2638'],
    [1, '#050f19'],
  ]);

  // 天幕光晕
  glowBlob(ctx, 360, 660, 470, 'rgba(255, 186, 90, 0.2)');
  glowBlob(ctx, 70, 220, 440, 'rgba(58, 115, 146, 0.28)');
  glowBlob(ctx, 680, 180, 340, 'rgba(112, 68, 112, 0.2)');

  paintStars(ctx, 120, 20261229, { maxY: 590, sparkles: 7 });

  // 云气（高空薄霭）
  paintMistBand(ctx, 470, 120, 'rgba(168, 204, 226, 0.72)', 0.13, 11);
  paintMistBand(ctx, 560, 100, 'rgba(255, 207, 132, 0.8)', 0.17, 12);

  // 一轮金月/落日：位于标题之下、山脊之后
  ctx.save();
  ctx.fillStyle = radial(ctx, 360, 632, 330, [
    [0, 'rgba(255, 204, 108, 0.45)'],
    [0.36, 'rgba(255, 184, 84, 0.22)'],
    [0.7, 'rgba(255, 168, 70, 0.07)'],
    [1, 'rgba(255, 168, 70, 0)'],
  ]);
  ctx.fillRect(0, 250, width, 760);

  const sunRadius = 146;
  ctx.fillStyle = radial(ctx, 328, 590, sunRadius * 1.55, [
    [0, '#FFF4C8'],
    [0.42, '#FFE094'],
    [0.78, '#F3C262'],
    [1, '#D99B39'],
  ]);
  ctx.beginPath();
  ctx.arc(360, 632, sunRadius, 0, Math.PI * 2);
  ctx.fill();

  // 月面细环与暗纹
  ctx.strokeStyle = 'rgba(255, 247, 215, 0.42)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(360, 632, sunRadius - 12, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(166, 111, 41, 0.16)';
  ctx.lineWidth = 1.2;
  for (let ring = 0; ring < 3; ring += 1) {
    ctx.beginPath();
    ctx.arc(348 + ring * 8, 620 + ring * 6, 60 + ring * 26, Math.PI * 0.2, Math.PI * 1.15);
    ctx.stroke();
  }
  ctx.restore();

  // 远处轻云掠过月面
  paintMistBand(ctx, 618, 80, 'rgba(255, 236, 200, 0.8)', 0.13, 14);

  // 远山
  paintRidge(
    ctx,
    [
      [0, 808], [46, 774], [100, 746], [156, 776], [210, 738], [264, 762],
      [320, 712], [372, 750], [426, 724], [482, 762], [534, 702], [588, 738],
      [636, 718], [682, 748], [720, 724],
    ],
    '#1D4658',
    '#0A202E',
    { rim: 'rgba(255, 211, 132, 0.28)', rimAlpha: 0.9 },
  );

  // 山脊小丘、松树与远处楼阁
  ctx.save();
  ctx.fillStyle = '#153847';
  ctx.beginPath();
  ctx.ellipse(582, 734, 68, 24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  paintPagoda(ctx, 584, 730, 0.74, DARK_PAGODA);
  paintPine(ctx, 126, 764, 0.56, '#0e2a38');
  paintPine(ctx, 172, 774, 0.42, '#0e2a38');
  paintPine(ctx, 662, 750, 0.48, '#0d2836');

  // 中山
  paintRidge(
    ctx,
    [
      [0, 912], [52, 880], [108, 892], [166, 846], [232, 872], [300, 836],
      [362, 866], [428, 812], [490, 852], [552, 824], [616, 858], [680, 830], [720, 858],
    ],
    '#113043',
    '#071826',
    { rim: 'rgba(255, 206, 128, 0.2)', rimAlpha: 0.85 },
  );
  paintPine(ctx, 98, 884, 0.82, '#081b27');
  paintPine(ctx, 143, 870, 0.58, '#081b27');
  paintPine(ctx, 646, 848, 0.72, '#071a25');
  paintMistBand(ctx, 832, 100, 'rgba(215, 232, 242, 0.82)', 0.18, 21);

  // 近山与前景
  paintRidge(
    ctx,
    [
      [0, 1092], [66, 1040], [132, 1058], [196, 1000], [260, 1032], [324, 996],
      [386, 1028], [448, 972], [514, 1008], [574, 980], [634, 1020], [690, 988], [720, 1014],
    ],
    '#0A1E2C',
    '#040D16',
    { rim: 'rgba(231, 185, 109, 0.14)', rimAlpha: 0.8 },
  );
  paintMistBand(ctx, 950, 110, 'rgba(200, 224, 238, 0.78)', 0.12, 31);
  paintMistBand(ctx, 1040, 120, 'rgba(255, 204, 128, 0.74)', 0.08, 32);

  // 底部渐暗，保证按钮/文字对比度
  ctx.fillStyle = linear(ctx, 0, 840, 0, 1280, [
    [0, 'rgba(6, 17, 28, 0)'],
    [0.48, 'rgba(5, 14, 23, 0.38)'],
    [1, 'rgba(3, 9, 15, 0.92)'],
  ]);
  ctx.fillRect(0, 840, width, 440);

  // 前景松影
  paintPine(ctx, 44, 1228, 1.9, '#030c13');
  paintPine(ctx, 690, 1208, 1.7, '#030c13');
  paintPine(ctx, 112, 1248, 1.2, '#040e16');

  // 暗角、纸纹颗粒
  paintVignette(ctx, 0.62);
  paintGrain(ctx, 7, 5200);
}

// ---------------------------------------------------------------------------
// 舆图 · 古卷山河
// ---------------------------------------------------------------------------

function paintCompass(ctx: Ctx, cx: number, cy: number, radius: number, color: string, alpha: number): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.2;
  for (const r of [radius, radius * 0.72, radius * 0.42]) {
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (let i = 0; i < 8; i += 1) {
    ctx.save();
    ctx.rotate((Math.PI / 4) * i);
    const long = i % 2 === 0 ? radius * 1.15 : radius * 0.84;
    const half = i % 2 === 0 ? radius * 0.12 : radius * 0.08;
    ctx.beginPath();
    ctx.moveTo(0, -long);
    ctx.lineTo(half, 0);
    ctx.lineTo(0, radius * 0.22);
    ctx.lineTo(-half, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.07, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function paintMapBackground(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);

  // 古纸底色
  ctx.fillStyle = linear(ctx, 0, 0, 0, height, [
    [0, '#F7EFDA'],
    [0.35, '#F1E5CA'],
    [0.72, '#EBDDBD'],
    [1, '#E7D6B2'],
  ]);
  ctx.fillRect(0, 0, width, height);

  // 纸面暖冷色斑
  glowBlob(ctx, 140, 500, 360, 'rgba(164, 123, 72, 0.16)');
  glowBlob(ctx, 610, 920, 400, 'rgba(120, 87, 51, 0.13)');
  glowBlob(ctx, 380, 700, 420, 'rgba(255, 247, 226, 0.5)');

  // 舆图等高线
  const rnd = makeRng(812);
  ctx.save();
  ctx.strokeStyle = 'rgba(126, 97, 61, 0.085)';
  ctx.lineWidth = 1.1;
  for (let line = 0; line < 9; line += 1) {
    ctx.beginPath();
    const baseY = 250 + line * 108;
    for (let x = -20; x <= W + 20; x += 20) {
      const y =
        baseY +
        Math.sin(x * 0.011 + line * 1.7 + rnd() * 0.4) * 26 +
        Math.sin(x * 0.026 + line * 0.6) * 10;
      if (x === -20) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  ctx.restore();

  // 纸上点阵与纤维
  ctx.save();
  for (let i = 0; i < 4800; i += 1) {
    const x = rnd() * W;
    const y = 168 + rnd() * 1020;
    const light = rnd() > 0.55;
    ctx.globalAlpha = 0.025 + rnd() * 0.055;
    ctx.fillStyle = light ? '#fffaf0' : '#6b4d29';
    const size = 0.6 + rnd() * 1.5;
    ctx.fillRect(x, y, size, size);
  }
  for (let i = 0; i < 90; i += 1) {
    const x = rnd() * W;
    const y = 190 + rnd() * 970;
    ctx.globalAlpha = 0.04 + rnd() * 0.05;
    ctx.strokeStyle = rnd() > 0.5 ? '#7b5c37' : '#fff9ea';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 6 + rnd() * 28, y + (rnd() - 0.5) * 6);
    ctx.stroke();
  }
  ctx.restore();

  // 固定水印：罗盘与淡墨远山
  paintCompass(ctx, 602, 1010, 92, '#8B6B41', 0.14);
  ctx.save();
  ctx.globalAlpha = 0.08;
  paintRidge(
    ctx,
    [[0, 1150], [70, 1110], [140, 1130], [210, 1088], [280, 1122], [360, 1096], [440, 1128], [520, 1090], [600, 1120], [670, 1100], [720, 1118]],
    '#6D5C44',
    '#B9A684',
    { bottom: 1188 },
  );
  ctx.restore();

  // 顶部深蓝题头
  ctx.fillStyle = linear(ctx, 0, 0, 0, 168, [
    [0, '#0E263B'],
    [0.55, '#0A1C2E'],
    [1, '#071522'],
  ]);
  ctx.fillRect(0, 0, W, 168);
  // 题头暗纹：星点、金线、山影
  const headerRnd = makeRng(91);
  for (let i = 0; i < 42; i += 1) {
    ctx.globalAlpha = 0.12 + headerRnd() * 0.32;
    ctx.fillStyle = '#ffe4ac';
    ctx.beginPath();
    ctx.arc(headerRnd() * W, 10 + headerRnd() * 140, 0.6 + headerRnd() * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.save();
  ctx.globalAlpha = 0.32;
  paintRidge(
    ctx,
    [[0, 156], [70, 140], [140, 152], [220, 132], [300, 150], [390, 130], [470, 150], [560, 136], [640, 152], [720, 138]],
    '#173A4F',
    '#0B2233',
    { bottom: 168 },
  );
  ctx.restore();
  ctx.fillStyle = 'rgba(240, 200, 120, 0.86)';
  ctx.fillRect(0, 167, W, 2);
  ctx.fillStyle = 'rgba(240, 200, 120, 0.24)';
  ctx.fillRect(0, 172, W, 1);
  // 题头两侧角饰
  paintHeaderCorner(ctx, 0, 0, 1, 1);
  paintHeaderCorner(ctx, W, 0, -1, 1);

  // 底部深蓝栏
  ctx.fillStyle = linear(ctx, 0, 1188, 0, 1280, [
    [0, '#0E2236'],
    [0.5, '#0A1A2B'],
    [1, '#061320'],
  ]);
  ctx.fillRect(0, 1188, W, 92);
  ctx.fillStyle = 'rgba(240, 200, 120, 0.78)';
  ctx.fillRect(0, 1188, W, 1.6);
  ctx.fillStyle = 'rgba(240, 200, 120, 0.18)';
  ctx.fillRect(0, 1184, W, 1);
  // 底栏云端暗纹
  paintMistBand(ctx, 1238, 60, 'rgba(151, 190, 214, 0.7)', 0.1, 51);
  paintFooterCorner(ctx, 0, H, 1, -1);
  paintFooterCorner(ctx, W, H, -1, -1);

  // 纸边暗角
  paintVignette(ctx, 0.24, '36, 23, 8');
  // 题头/底栏上下一层压暗，确保文字可读
  ctx.fillStyle = linear(ctx, 0, 168, 0, 240, [
    [0, 'rgba(34, 22, 8, 0.14)'],
    [1, 'rgba(34, 22, 8, 0)'],
  ]);
  ctx.fillRect(0, 168, W, 72);
  ctx.fillStyle = linear(ctx, 0, 1120, 0, 1188, [
    [0, 'rgba(34, 22, 8, 0)'],
    [1, 'rgba(34, 22, 8, 0.18)'],
  ]);
  ctx.fillRect(0, 1120, W, 68);
}

function paintHeaderCorner(ctx: Ctx, x: number, y: number, sx: number, sy: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, sy);
  ctx.strokeStyle = 'rgba(241, 203, 126, 0.72)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(18, 46);
  ctx.lineTo(18, 18);
  ctx.lineTo(46, 18);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(241, 203, 126, 0.28)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(26, 40);
  ctx.lineTo(26, 26);
  ctx.lineTo(40, 26);
  ctx.stroke();
  ctx.restore();
}

function paintFooterCorner(ctx: Ctx, x: number, y: number, sx: number, sy: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, sy);
  ctx.strokeStyle = 'rgba(241, 203, 126, 0.5)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(18, -32);
  ctx.lineTo(18, -18);
  ctx.lineTo(44, -18);
  ctx.stroke();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// 灵山胜境 · 舆图卷尾
// ---------------------------------------------------------------------------

function paintLingShan(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);
  const cx = 360;
  const haloY = 136;

  // 祥光
  ctx.fillStyle = radial(ctx, cx, haloY, 250, [
    [0, 'rgba(255, 210, 112, 0.58)'],
    [0.38, 'rgba(255, 201, 98, 0.26)'],
    [0.74, 'rgba(255, 201, 98, 0.07)'],
    [1, 'rgba(255, 201, 98, 0)'],
  ]);
  ctx.fillRect(0, 0, width, height);

  // 金色光芒
  ctx.save();
  ctx.translate(cx, haloY);
  for (let i = 0; i < 18; i += 1) {
    const angle = (Math.PI * 2 * i) / 18 + 0.08;
    const inner = 42;
    const outer = 190 + (i % 3) * 24;
    const spread = 0.035 + (i % 2) * 0.018;
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle - spread) * inner, Math.sin(angle - spread) * inner);
    ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
    ctx.lineTo(Math.cos(angle + spread) * inner, Math.sin(angle + spread) * inner);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 222, 148, 0.17)';
    ctx.fill();
  }
  ctx.restore();

  // 远峰（青绿）
  const leftPeak: Array<[number, number]> = [
    [0, 258], [36, 208], [72, 224], [112, 168], [150, 204], [188, 142],
    [226, 196], [268, 170], [308, 226], [334, 262],
  ];
  const rightPeak: Array<[number, number]> = [
    [386, 262], [414, 224], [450, 172], [486, 202], [524, 140], [562, 190],
    [604, 158], [642, 214], [680, 192], [720, 246],
  ];
  for (const peaks of [leftPeak, rightPeak]) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(peaks[0]![0], height);
    for (const [x, y] of peaks) ctx.lineTo(x, y);
    ctx.lineTo(peaks[peaks.length - 1]![0], height);
    ctx.closePath();
    ctx.fillStyle = linear(ctx, 0, 130, 0, height, [
      [0, 'rgba(63, 111, 119, 0.62)'],
      [0.6, 'rgba(47, 91, 101, 0.42)'],
      [1, 'rgba(47, 91, 101, 0.08)'],
    ]);
    ctx.fill();
    ctx.strokeStyle = 'rgba(230, 192, 118, 0.5)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < peaks.length; i += 1) {
      if (i === 0) ctx.moveTo(peaks[i]![0], peaks[i]![1]);
      else ctx.lineTo(peaks[i]![0], peaks[i]![1]);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 祥云托底：用柔和径向云团代替硬边圆，避免「气泡感」。
  const cloudRnd = makeRng(52);
  const cloudPuff = (x: number, y: number, r: number, warm: number): void => {
    const puff = ctx.createRadialGradient(x - r * 0.26, y - r * 0.42, r * 0.08, x, y, r);
    puff.addColorStop(0, 'rgba(255, 251, 237, 0.97)');
    puff.addColorStop(0.5, warm > 0.5 ? 'rgba(255, 235, 193, 0.9)' : 'rgba(255, 244, 220, 0.88)');
    puff.addColorStop(1, 'rgba(255, 241, 208, 0)');
    ctx.fillStyle = puff;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  // 后层云海
  for (let i = 0; i < 22; i += 1) {
    const x = -20 + cloudRnd() * (width + 40);
    const y = 222 + cloudRnd() * 46;
    const r = 30 + cloudRnd() * 36;
    cloudPuff(x, y, r, cloudRnd());
  }
  // 云台暖光
  ctx.fillStyle = linear(ctx, 0, 232, 0, 298, [
    [0, 'rgba(255, 241, 210, 0)'],
    [0.52, 'rgba(255, 238, 202, 0.62)'],
    [1, 'rgba(255, 244, 220, 0)'],
  ]);
  ctx.fillRect(0, 228, width, 82);

  // 大雷音寺
  paintPagoda(ctx, cx, 236, 1.16, GOLDEN_PAGODA);

  // 前层云海：遮住台基，留下「云中浮寺」的层次
  for (let i = 0; i < 36; i += 1) {
    const x = -30 + cloudRnd() * (width + 60);
    const y = 262 + cloudRnd() * 46;
    const r = 18 + cloudRnd() * 38;
    cloudPuff(x, y, r, cloudRnd());
  }
  // 几笔金线云纹，收住云海轮廓
  for (let i = 0; i < 6; i += 1) {
    const x = 74 + i * 112 + (i % 2) * 18;
    const y = 282 + (i % 3) * 7;
    ctx.strokeStyle = 'rgba(184, 132, 58, 0.28)';
    ctx.lineWidth = 1.7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, 16, Math.PI * 0.15, Math.PI * 1.05);
    ctx.arc(x + 20, y + 3, 9, Math.PI * 0.9, Math.PI * 1.8);
    ctx.stroke();
  }

  // 莲台光点与金尘
  const dustRnd = makeRng(77);
  for (let i = 0; i < 26; i += 1) {
    const x = 80 + dustRnd() * (width - 160);
    const y = 40 + dustRnd() * 230;
    paintSparkle(ctx, x, y, 2 + dustRnd() * 4, '#FFF1C3', 0.35 + dustRnd() * 0.5);
  }
  for (let i = 0; i < 9; i += 1) {
    const angle = (Math.PI * 2 * i) / 9;
    ctx.fillStyle = 'rgba(255, 245, 222, 0.88)';
    ctx.beginPath();
    ctx.ellipse(cx + Math.cos(angle) * 30, 286 + Math.sin(angle) * 11, 9, 4, angle, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------------------------------------------------------------------------
// 答题 · 墨夜问心
// ---------------------------------------------------------------------------

function paintBattleBackground(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);

  fillBackdrop(ctx, [
    [0, '#06111d'],
    [0.34, '#0c2032'],
    [0.6, '#142432'],
    [0.82, '#0e1b27'],
    [1, '#050e17'],
  ]);

  // 远处天光与劫云暖色
  glowBlob(ctx, 360, 420, 480, 'rgba(196, 75, 54, 0.2)');
  glowBlob(ctx, 360, 40, 450, 'rgba(255, 197, 108, 0.2)');
  glowBlob(ctx, 90, 900, 360, 'rgba(38, 94, 121, 0.22)');
  glowBlob(ctx, 660, 760, 320, 'rgba(160, 56, 48, 0.16)');

  // 自天际垂下的光束
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 9; i += 1) {
    const xTop = 160 + i * 50;
    const spread = 70 + (i % 3) * 28;
    const alpha = 0.028 + (i % 3) * 0.012;
    ctx.beginPath();
    ctx.moveTo(xTop - 8, -20);
    ctx.lineTo(xTop + 8, -20);
    ctx.lineTo(xTop + spread + 150, 760);
    ctx.lineTo(xTop - spread + 150, 760);
    ctx.closePath();
    ctx.fillStyle = linear(ctx, 0, 0, 0, 760, [
      [0, `rgba(255, 220, 150, ${alpha * 2.4})`],
      [1, 'rgba(255, 220, 150, 0)'],
    ]);
    ctx.fill();
  }
  ctx.restore();

  // 夜空中隐约的圆相
  ctx.save();
  ctx.strokeStyle = 'rgba(238, 202, 130, 0.1)';
  ctx.lineWidth = 2;
  for (const r of [236, 292, 340]) {
    ctx.beginPath();
    ctx.arc(360, 392, r, 0.08 * Math.PI, 0.92 * Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(360, 392, r, 1.08 * Math.PI, 1.92 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();

  // 巨大淡墨字「渡」
  ctx.save();
  ctx.globalAlpha = 0.035;
  ctx.fillStyle = '#FFDF9C';
  ctx.font = `900 420px ${FONTS.title}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('渡', 588, 770);
  ctx.restore();

  paintStars(ctx, 46, 31415, { minY: 20, maxY: 720, alpha: 0.3, sparkles: 2, color: '#ffe8b8' });

  // 远山
  paintRidge(
    ctx,
    [
      [0, 1012], [48, 950], [104, 978], [168, 900], [230, 950], [292, 916],
      [352, 952], [420, 894], [476, 930], [540, 886], [598, 938], [658, 904], [720, 950],
    ],
    '#153141',
    '#081722',
    { rim: 'rgba(235, 165, 104, 0.24)', rimAlpha: 0.8 },
  );
  paintMistBand(ctx, 920, 130, 'rgba(190, 208, 222, 0.7)', 0.11, 61);
  paintMistBand(ctx, 960, 110, 'rgba(235, 150, 110, 0.65)', 0.1, 62);

  // 两侧山石与松影
  paintRidge(
    ctx,
    [
      [0, 1210], [40, 1120], [74, 1148], [108, 1060], [150, 1110], [196, 1070],
      [244, 1132], [300, 1110], [360, 1160], [420, 1120], [486, 1170], [548, 1124],
      [610, 1160], [668, 1098], [690, 1130], [720, 1090],
    ],
    '#0B1E2C',
    '#040C14',
    { rim: 'rgba(219, 157, 99, 0.16)', rimAlpha: 0.7 },
  );
  paintPine(ctx, 42, 1112, 1.9, '#040e17');
  paintPine(ctx, 692, 1118, 1.8, '#040e17');

  // 火星/金尘
  const rnd = makeRng(666);
  for (let i = 0; i < 30; i += 1) {
    const x = rnd() * W;
    const y = 580 + rnd() * 600;
    const color = rnd() > 0.45 ? 'rgba(255, 196, 108, 0.55)' : 'rgba(238, 116, 80, 0.42)';
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 0.8 + rnd() * 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // 底部压暗（反馈面板与结算区）
  ctx.fillStyle = linear(ctx, 0, 760, 0, 1280, [
    [0, 'rgba(4, 11, 18, 0)'],
    [0.55, 'rgba(4, 11, 18, 0.5)'],
    [1, 'rgba(3, 9, 15, 0.9)'],
  ]);
  ctx.fillRect(0, 760, width, 520);

  paintVignette(ctx, 0.6);
  paintGrain(ctx, 23, 4600);
}

// ---------------------------------------------------------------------------
// 横屏回合制（v0.3.0）· 1280×720 程序化底图
// ---------------------------------------------------------------------------

/** 主菜单 · 横屏长夜灵山：深空蓝渐变 + 金月 + 灵山剪影。 */
function paintRpgMenuBackground(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);

  fillBackdrop(
    ctx,
    [
      [0, '#050f1b'],
      [0.3, '#0b2032'],
      [0.56, '#113246'],
      [0.78, '#0c2638'],
      [1, '#050f19'],
    ],
    height,
    width,
  );

  glowBlob(ctx, width * 0.78, height * 0.5, 420, 'rgba(255, 186, 90, 0.2)');
  glowBlob(ctx, width * 0.16, height * 0.42, 380, 'rgba(58, 115, 146, 0.26)');
  glowBlob(ctx, width * 0.55, height * 0.18, 300, 'rgba(112, 68, 112, 0.16)');

  paintStars(ctx, 90, 20261229, { maxY: 430, maxX: width, sparkles: 6 });
  paintMistBand(ctx, 300, 70, 'rgba(168, 204, 226, 0.72)', 0.12, 11, width);
  paintMistBand(ctx, 380, 60, 'rgba(255, 207, 132, 0.8)', 0.15, 12, width);

  // 一轮金月（右上）
  const moonX = width * 0.78;
  const moonY = height * 0.46;
  const sunRadius = 104;
  ctx.save();
  ctx.fillStyle = radial(ctx, moonX, moonY, sunRadius * 1.6, [
    [0, 'rgba(255, 204, 108, 0.42)'],
    [0.4, 'rgba(255, 184, 84, 0.2)'],
    [0.72, 'rgba(255, 168, 70, 0.06)'],
    [1, 'rgba(255, 168, 70, 0)'],
  ]);
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = radial(ctx, moonX, moonY, sunRadius * 1.5, [
    [0, '#FFF4C8'],
    [0.42, '#FFE094'],
    [0.78, '#F3C262'],
    [1, '#D99B39'],
  ]);
  ctx.beginPath();
  ctx.arc(moonX, moonY, sunRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 247, 215, 0.42)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(moonX, moonY, sunRadius - 10, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(166, 111, 41, 0.15)';
  ctx.lineWidth = 1.1;
  for (let ring = 0; ring < 3; ring += 1) {
    ctx.beginPath();
    ctx.arc(moonX - 8 + ring * 7, moonY - 8 + ring * 5, 44 + ring * 20, Math.PI * 0.2, Math.PI * 1.15);
    ctx.stroke();
  }
  ctx.restore();

  paintMistBand(ctx, moonY + 34, 56, 'rgba(255, 236, 200, 0.8)', 0.12, 14, width);

  // 远山
  paintRidge(
    ctx,
    [
      [0, 470], [90, 440], [170, 462], [250, 428], [330, 452], [420, 414],
      [510, 444], [600, 420], [690, 448], [780, 410], [870, 438], [960, 414],
      [1050, 442], [1140, 424], [1230, 448], [1280, 430],
    ],
    '#1D4658',
    '#0A202E',
    { rim: 'rgba(255, 211, 132, 0.28)', rimAlpha: 0.9, right: width },
  );

  // 灵山剪影：山脊小丘、楼阁与松影
  ctx.save();
  ctx.fillStyle = '#153847';
  ctx.beginPath();
  ctx.ellipse(760, 436, 60, 20, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  paintPagoda(ctx, 762, 432, 0.62, DARK_PAGODA);
  paintPine(ctx, 120, 448, 0.5, '#0e2a38');
  paintPine(ctx, 190, 458, 0.4, '#0e2a38');
  paintPine(ctx, 1130, 446, 0.44, '#0d2836');

  // 中山
  paintRidge(
    ctx,
    [
      [0, 560], [80, 532], [160, 546], [250, 512], [340, 534], [430, 502],
      [520, 530], [610, 498], [700, 528], [790, 500], [880, 528], [970, 504],
      [1060, 532], [1150, 510], [1240, 534], [1280, 520],
    ],
    '#113043',
    '#071826',
    { rim: 'rgba(255, 206, 128, 0.2)', rimAlpha: 0.85, right: width },
  );
  paintPine(ctx, 60, 546, 0.8, '#081b27');
  paintPine(ctx, 160, 532, 0.55, '#081b27');
  paintPine(ctx, 1200, 530, 0.7, '#071a25');
  paintMistBand(ctx, 520, 80, 'rgba(215, 232, 242, 0.82)', 0.17, 21, width);

  // 近山
  paintRidge(
    ctx,
    [
      [0, 640], [70, 610], [150, 626], [240, 594], [330, 616], [420, 588],
      [510, 612], [600, 584], [690, 610], [780, 586], [870, 612], [960, 592],
      [1050, 616], [1140, 596], [1230, 618], [1280, 604],
    ],
    '#0A1E2C',
    '#040D16',
    { rim: 'rgba(231, 185, 109, 0.14)', rimAlpha: 0.8, right: width },
  );
  paintMistBand(ctx, 600, 80, 'rgba(200, 224, 238, 0.78)', 0.12, 31, width);
  paintMistBand(ctx, 650, 80, 'rgba(255, 204, 128, 0.74)', 0.08, 32, width);

  // 底部渐暗，保证菜单按钮/文字对比度
  ctx.fillStyle = linear(ctx, 0, 500, 0, height, [
    [0, 'rgba(6, 17, 28, 0)'],
    [0.55, 'rgba(5, 14, 23, 0.4)'],
    [1, 'rgba(3, 9, 15, 0.9)'],
  ]);
  ctx.fillRect(0, 500, width, height - 500);

  paintPine(ctx, 40, 706, 1.5, '#030c13');
  paintPine(ctx, 1240, 700, 1.45, '#030c13');
  paintPine(ctx, 120, 716, 1.0, '#040e16');

  paintVignette(ctx, 0.62, '3, 9, 16', width, height);
  paintGrain(ctx, 7, 4200, 0.035, 0.045, width, height);
}

/** 舆图 · 横向水墨长卷底：宣纸底色 + 三层远山起伏 + 云雾带。 */
function paintRpgMapBackground(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);

  ctx.fillStyle = linear(ctx, 0, 0, 0, height, [
    [0, '#EDE4CF'],
    [0.3, '#E7DCC2'],
    [0.62, '#DED2B4'],
    [1, '#D3C6A6'],
  ]);
  ctx.fillRect(0, 0, width, height);

  glowBlob(ctx, width * 0.2, height * 0.42, 380, 'rgba(164, 123, 72, 0.14)');
  glowBlob(ctx, width * 0.75, height * 0.55, 420, 'rgba(120, 87, 51, 0.11)');
  glowBlob(ctx, width * 0.5, height * 0.35, 460, 'rgba(255, 247, 226, 0.5)');

  // 纸面点阵与纤维
  const rnd = makeRng(812);
  ctx.save();
  for (let i = 0; i < 4200; i += 1) {
    const x = rnd() * width;
    const y = rnd() * height;
    const light = rnd() > 0.55;
    ctx.globalAlpha = 0.025 + rnd() * 0.05;
    ctx.fillStyle = light ? '#fffaf0' : '#6b4d29';
    const size = 0.6 + rnd() * 1.5;
    ctx.fillRect(x, y, size, size);
  }
  ctx.restore();

  // 远山（淡墨）
  ctx.save();
  ctx.globalAlpha = 0.5;
  paintRidge(
    ctx,
    [
      [0, 360], [70, 300], [150, 330], [230, 270], [320, 312], [410, 262],
      [500, 306], [590, 272], [680, 316], [770, 284], [860, 322], [950, 276],
      [1040, 318], [1130, 290], [1220, 330], [1280, 300],
    ],
    '#8FA8B8',
    '#B9C6CE',
    { bottom: 420, right: width },
  );
  ctx.restore();
  paintMistBand(ctx, 380, 70, 'rgba(214, 226, 232, 0.85)', 0.3, 61, width);

  // 中山（青墨）
  ctx.save();
  ctx.globalAlpha = 0.72;
  paintRidge(
    ctx,
    [
      [0, 470], [90, 420], [180, 448], [270, 396], [360, 434], [450, 388],
      [540, 430], [630, 394], [720, 438], [810, 402], [900, 442], [990, 396],
      [1080, 436], [1170, 410], [1260, 444], [1280, 420],
    ],
    '#5C7A8C',
    '#7E99A6',
    { bottom: 520, right: width },
  );
  ctx.restore();
  paintMistBand(ctx, 470, 76, 'rgba(226, 234, 236, 0.9)', 0.34, 62, width);

  // 近山（浓墨）
  paintRidge(
    ctx,
    [
      [0, 590], [80, 540], [170, 570], [260, 516], [350, 556], [440, 508],
      [530, 552], [620, 512], [710, 556], [800, 520], [890, 558], [980, 514],
      [1070, 554], [1160, 526], [1250, 560], [1280, 536],
    ],
    '#3E5568',
    '#24384A',
    { bottom: 660, right: width },
  );
  paintMistBand(ctx, 570, 84, 'rgba(240, 243, 238, 0.95)', 0.36, 63, width);
  paintMistBand(ctx, 620, 70, 'rgba(255, 252, 240, 0.9)', 0.3, 64, width);

  paintPine(ctx, 90, 560, 0.5, '#2c4152');
  paintPine(ctx, 1180, 552, 0.56, '#2c4152');

  // 顶部淡墨压暗（头部信息栏对比度）
  ctx.fillStyle = linear(ctx, 0, 0, 0, 96, [
    [0, 'rgba(26, 20, 12, 0.22)'],
    [1, 'rgba(26, 20, 12, 0)'],
  ]);
  ctx.fillRect(0, 0, width, 96);
  // 底部渐暗（底栏对比度）
  ctx.fillStyle = linear(ctx, 0, 620, 0, height, [
    [0, 'rgba(34, 22, 8, 0)'],
    [1, 'rgba(26, 18, 8, 0.34)'],
  ]);
  ctx.fillRect(0, 620, width, height - 620);

  // 罗盘水印
  paintCompass(ctx, width - 110, height - 84, 74, '#6D5C44', 0.1);

  paintVignette(ctx, 0.24, '36, 23, 8', width, height);
}

/** 战斗 · 横屏战场：夜幕 + 低垂金月 + 横贯山脊 + 地面带与两侧山影。 */
function paintRpgBattleBackground(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);
  const horizonY = height * 0.72;

  fillBackdrop(
    ctx,
    [
      [0, '#06111d'],
      [0.4, '#0c2032'],
      [0.66, '#142432'],
      [0.84, '#0e1b27'],
      [1, '#050e17'],
    ],
    height,
    width,
  );

  glowBlob(ctx, width * 0.5, height * 0.34, 430, 'rgba(255, 197, 108, 0.2)');
  glowBlob(ctx, width * 0.18, horizonY - 30, 300, 'rgba(196, 75, 54, 0.18)');
  glowBlob(ctx, width * 0.82, horizonY - 40, 280, 'rgba(38, 94, 121, 0.2)');

  paintStars(ctx, 70, 31415, {
    minY: 10,
    maxY: horizonY - 90,
    maxX: width,
    alpha: 0.32,
    sparkles: 3,
    color: '#ffe8b8',
  });

  // 低垂月相
  ctx.save();
  const moonX = width * 0.24;
  const moonY = horizonY - 120;
  ctx.fillStyle = radial(ctx, moonX, moonY, 190, [
    [0, 'rgba(255, 214, 140, 0.34)'],
    [0.5, 'rgba(255, 196, 112, 0.14)'],
    [1, 'rgba(255, 196, 112, 0)'],
  ]);
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = radial(ctx, moonX, moonY, 96, [
    [0, '#FFEFB8'],
    [0.5, '#F7D98A'],
    [1, '#D9B26A'],
  ]);
  ctx.beginPath();
  ctx.arc(moonX, moonY, 64, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 远景山脊（夜色中横贯）
  paintRidge(
    ctx,
    [
      [0, horizonY + 46], [90, horizonY - 10], [180, horizonY + 22], [280, horizonY - 30],
      [380, horizonY + 16], [480, horizonY - 22], [580, horizonY + 20], [680, horizonY - 26],
      [780, horizonY + 18], [880, horizonY - 18], [980, horizonY + 26], [1080, horizonY - 14],
      [1180, horizonY + 24], [1280, horizonY + 4],
    ],
    '#153141',
    '#081722',
    { rim: 'rgba(235, 165, 104, 0.24)', rimAlpha: 0.8, right: width },
  );
  paintMistBand(ctx, horizonY - 6, 90, 'rgba(190, 208, 222, 0.7)', 0.11, 61, width);
  paintMistBand(ctx, horizonY + 26, 80, 'rgba(235, 150, 110, 0.65)', 0.1, 62, width);

  // 地面带
  ctx.fillStyle = linear(ctx, 0, horizonY, 0, height, [
    [0, '#182B3C'],
    [0.3, '#13222F'],
    [0.72, '#0C1822'],
    [1, '#060E15'],
  ]);
  ctx.fillRect(0, horizonY, width, height - horizonY);
  // 地面横向岩层线
  ctx.save();
  ctx.strokeStyle = 'rgba(217, 168, 108, 0.12)';
  ctx.lineWidth = 1.4;
  const strataRnd = makeRng(90);
  for (let i = 0; i < 6; i += 1) {
    const y = horizonY + 16 + i * 28 + strataRnd() * 10;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= width; x += 40) {
      ctx.lineTo(x, y + Math.sin(x * 0.02 + i * 1.9) * 4);
    }
    ctx.stroke();
  }
  ctx.restore();

  // 两侧近山影
  paintRidge(
    ctx,
    [
      [0, height], [34, horizonY + 60], [70, horizonY + 96], [104, horizonY + 40],
      [140, horizonY + 92], [180, horizonY + 62], [218, horizonY + 108], [240, horizonY + 84],
    ],
    '#0B1E2C',
    '#040C14',
    { rim: 'rgba(219, 157, 99, 0.16)', rimAlpha: 0.7, right: width },
  );
  paintRidge(
    ctx,
    [
      [1040, horizonY + 84], [1082, horizonY + 108], [1120, horizonY + 62], [1156, horizonY + 92],
      [1192, horizonY + 40], [1226, horizonY + 96], [1260, horizonY + 60], [1280, height],
    ],
    '#0B1E2C',
    '#040C14',
    { rim: 'rgba(219, 157, 99, 0.16)', rimAlpha: 0.7, right: width },
  );
  paintPine(ctx, 52, horizonY + 92, 1.35, '#040e17');
  paintPine(ctx, 1230, horizonY + 96, 1.3, '#040e17');

  // 战场余烬
  const rnd = makeRng(666);
  for (let i = 0; i < 34; i += 1) {
    const x = rnd() * width;
    const y = horizonY + 14 + rnd() * (height - horizonY - 30);
    const color = rnd() > 0.45 ? 'rgba(255, 196, 108, 0.55)' : 'rgba(238, 116, 80, 0.42)';
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 0.8 + rnd() * 2, 0, Math.PI * 2);
    ctx.fill();
  }

  // 淡墨大字「战」
  ctx.save();
  ctx.globalAlpha = 0.04;
  ctx.fillStyle = '#FFDF9C';
  ctx.font = `900 300px ${FONTS.title}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('战', width * 0.82, horizonY + 60);
  ctx.restore();

  // 底部压暗（行动菜单区）
  ctx.fillStyle = linear(ctx, 0, height - 200, 0, height, [
    [0, 'rgba(4, 11, 18, 0)'],
    [0.6, 'rgba(4, 11, 18, 0.5)'],
    [1, 'rgba(3, 9, 15, 0.86)'],
  ]);
  ctx.fillRect(0, height - 200, width, 200);

  paintVignette(ctx, 0.6, '3, 9, 16', width, height);
  paintGrain(ctx, 23, 3800, 0.035, 0.045, width, height);
}

// ---------------------------------------------------------------------------
// 小型特效纹理
// ---------------------------------------------------------------------------

function paintGlow(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = radial(ctx, width / 2, height / 2, width / 2, [
    [0, 'rgba(255, 255, 255, 0.95)'],
    [0.22, 'rgba(255, 255, 255, 0.56)'],
    [0.52, 'rgba(255, 255, 255, 0.18)'],
    [1, 'rgba(255, 255, 255, 0)'],
  ]);
  ctx.fillRect(0, 0, width, height);
}

function paintMistTexture(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);
  const rnd = makeRng(2026);
  for (let i = 0; i < 10; i += 1) {
    const x = rnd() * width;
    const y = height * (0.35 + rnd() * 0.3);
    const r = 70 + rnd() * 130;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(2.2, 0.32);
    ctx.fillStyle = radial(ctx, 0, 0, r, [
      [0, 'rgba(255, 255, 255, 0.8)'],
      [0.5, 'rgba(255, 255, 255, 0.38)'],
      [1, 'rgba(255, 255, 255, 0)'],
    ]);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function heartPath(ctx: Ctx): void {
  ctx.beginPath();
  ctx.moveTo(36, 61);
  ctx.bezierCurveTo(30, 54, 7, 38, 7, 22);
  ctx.bezierCurveTo(7, 9, 24, 5, 36, 19);
  ctx.bezierCurveTo(48, 5, 65, 9, 65, 22);
  ctx.bezierCurveTo(65, 38, 42, 54, 36, 61);
  ctx.closePath();
}

function paintHeart(ctx: Ctx, filled: boolean): void {
  ctx.clearRect(0, 0, 72, 72);
  ctx.save();
  if (filled) {
    ctx.shadowColor = 'rgba(255, 126, 88, 0.75)';
    ctx.shadowBlur = 10;
    heartPath(ctx);
    ctx.fillStyle = linear(ctx, 12, 10, 58, 62, [
      [0, '#FF7A6C'],
      [0.45, '#E0433D'],
      [1, '#A91F35'],
    ]);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = '#F3CE7C';
    ctx.lineWidth = 2.6;
    heartPath(ctx);
    ctx.stroke();
    // 高光
    ctx.fillStyle = 'rgba(255, 240, 214, 0.5)';
    ctx.beginPath();
    ctx.ellipse(23, 21, 7, 4.4, -0.55, 0, Math.PI * 2);
    ctx.fill();
    // 内描边
    ctx.strokeStyle = 'rgba(255, 232, 190, 0.3)';
    ctx.lineWidth = 1.2;
    heartPath(ctx);
    ctx.stroke();
  } else {
    heartPath(ctx);
    ctx.fillStyle = 'rgba(8, 22, 35, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(210, 190, 148, 0.58)';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(210, 190, 148, 0.16)';
    ctx.lineWidth = 1;
    heartPath(ctx);
    ctx.stroke();
  }
  ctx.restore();
}

function paintRays(ctx: Ctx, width: number, height: number): void {
  ctx.clearRect(0, 0, width, height);
  const cx = width / 2;
  const cy = height / 2;
  ctx.fillStyle = radial(ctx, cx, cy, width * 0.5, [
    [0, 'rgba(255, 221, 145, 0.42)'],
    [0.34, 'rgba(255, 203, 112, 0.18)'],
    [0.72, 'rgba(255, 196, 96, 0.04)'],
    [1, 'rgba(255, 196, 96, 0)'],
  ]);
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 22; i += 1) {
    const angle = (Math.PI * 2 * i) / 22 + 0.07;
    const spread = 0.022 + (i % 3) * 0.012;
    const inner = 74;
    const outer = 300 + (i % 4) * 32;
    ctx.beginPath();
    ctx.moveTo(Math.cos(angle - spread) * inner, Math.sin(angle - spread) * inner);
    ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
    ctx.lineTo(Math.cos(angle + spread) * inner, Math.sin(angle + spread) * inner);
    ctx.closePath();
    ctx.fillStyle = linear(ctx, Math.cos(angle) * inner, Math.sin(angle) * inner, Math.cos(angle) * outer, Math.sin(angle) * outer, [
      [0, 'rgba(255, 233, 177, 0.3)'],
      [0.6, 'rgba(255, 216, 134, 0.12)'],
      [1, 'rgba(255, 216, 134, 0)'],
    ]);
    ctx.fill();
  }
  ctx.restore();
}

function starPath(ctx: Ctx, cx: number, cy: number, outer: number, inner: number): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = -Math.PI / 2 + (Math.PI * i) / 5;
    const px = cx + Math.cos(angle) * radius;
    const py = cy + Math.sin(angle) * radius;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

function paintStar(ctx: Ctx, mode: 'full' | 'half' | 'empty'): void {
  ctx.clearRect(0, 0, 72, 72);
  const drawFull = (): void => {
    ctx.save();
    ctx.shadowColor = 'rgba(214, 150, 35, 0.5)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 2;
    starPath(ctx, 36, 38, 30, 13.5);
    ctx.fillStyle = linear(ctx, 14, 10, 58, 62, [
      [0, '#FFF6CC'],
      [0.36, '#FFE08A'],
      [0.72, '#F0B93F'],
      [1, '#C98B27'],
    ]);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = '#8B5A16';
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.stroke();
    // 高光
    ctx.strokeStyle = 'rgba(255, 251, 225, 0.7)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(36, 13);
    ctx.lineTo(42, 27);
    ctx.stroke();
    ctx.restore();
  };
  const drawEmpty = (): void => {
    ctx.save();
    starPath(ctx, 36, 38, 30, 13.5);
    ctx.fillStyle = linear(ctx, 14, 10, 58, 62, [
      [0, '#EFE4CC'],
      [1, '#DCCBAA'],
    ]);
    ctx.fill();
    ctx.strokeStyle = '#B29A72';
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 250, 236, 0.4)';
    ctx.lineWidth = 1;
    starPath(ctx, 36, 38, 24, 11);
    ctx.stroke();
    ctx.restore();
  };

  if (mode === 'full') {
    drawFull();
  } else if (mode === 'empty') {
    drawEmpty();
  } else {
    drawEmpty();
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, 36, 72);
    ctx.clip();
    drawFull();
    ctx.restore();
    // 重描完整轮廓，保证半星有清晰边界
    ctx.save();
    starPath(ctx, 36, 38, 30, 13.5);
    ctx.strokeStyle = '#8B5A16';
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }
}

/** 启动时一次性生成全部程序化贴图；重复调用会先移除旧贴图。 */
export function createAllArt(scene: Phaser.Scene): void {
  createTexture(scene, TEX.menuBg, W, H, paintMenuBackground);
  createTexture(scene, TEX.mapBg, W, H, paintMapBackground);
  createTexture(scene, TEX.battleBg, W, H, paintBattleBackground);
  createTexture(scene, TEX.rpgMenuBg, LW, LH, paintRpgMenuBackground);
  createTexture(scene, TEX.rpgMapBg, LW, LH, paintRpgMapBackground);
  createTexture(scene, TEX.rpgBattleBg, LW, LH, paintRpgBattleBackground);
  createTexture(scene, TEX.title, W, 260, paintTitleTexture);
  createTexture(scene, TEX.glow, 128, 128, paintGlow);
  createTexture(scene, TEX.mist, 720, 150, paintMistTexture);
  createTexture(scene, TEX.heartFull, 72, 72, (ctx) => paintHeart(ctx, true));
  createTexture(scene, TEX.heartEmpty, 72, 72, (ctx) => paintHeart(ctx, false));
  createTexture(scene, TEX.starFull, 72, 72, (ctx) => paintStar(ctx, 'full'));
  createTexture(scene, TEX.starHalf, 72, 72, (ctx) => paintStar(ctx, 'half'));
  createTexture(scene, TEX.starEmpty, 72, 72, (ctx) => paintStar(ctx, 'empty'));
  createTexture(scene, TEX.rays, 760, 760, paintRays);
  createTexture(scene, TEX.lingShan, W, 340, paintLingShan);
}
