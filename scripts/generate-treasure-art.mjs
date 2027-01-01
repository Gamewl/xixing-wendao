#!/usr/bin/env node
// ============================================================================
// 西行问道 · 西游法宝录 · 宝物待机序列帧生成器
// scripts/generate-treasure-art.mjs
//
// 产物：
//   assets/treasures/<id>_idle_10f.png   18 张横向序列帧精灵表（1280×128，10 帧 × 128×128，RGBA 透明底，9fps）
//   docs/treasure-art/preview-contact-sheet.png   18 件 × 2 帧 @2× 最近邻放大、深色底预览
//   docs/treasure-art/preview-all-frames-1x.png   18 件 × 10 帧 @1× 全帧总览
//   docs/treasure-art/preview-thumbnails.png      48px / 64px 真实缩略 + 放大检查
//   docs/treasure-art/strips/<id>_2x5.png         单件 10 帧（2×5 宫格，2× 最近邻）
//   config/asset_map.json                         仅追加/校正顶层 treasureAnimations
//
// 约束：
//   - 仅使用 Node 内置模块（node:zlib / node:fs / node:path / node:url）；自写 RGBA 画布与 PNG 编码。
//   - 不读取任何外部图片、字体、素材包；全部造型由本文件内几何与调色板程序化绘制，属原创像素美术。
//   - 确定性：不使用 Math.random / Date；同一份代码重复运行输出逐字节一致的 PNG。
//   - 硬边像素：所有形状按整数像素取值，无抗锯齿、无模糊、无渐变插值；明暗用分段色阶 + 有序抖动表现。
//   - 无缝循环：每件 10 帧，全部运动以 p=f/10 的整数倍 2π 周期函数或取模事件驱动，第 9 帧→第 0 帧连续。
//
// 用法：
//   node scripts/generate-treasure-art.mjs                  # 生成全部 18 件 + 全部预览 + 校验映射
//   node scripts/generate-treasure-art.mjs --only=jinnao    # 仅重绘某件（调试用，仍写该件精灵表与单件 strip）
//   node scripts/generate-treasure-art.mjs --no-previews    # 只写精灵表与映射，不重建预览
// ============================================================================

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const ASSETS_DIR = join(ROOT, 'assets', 'treasures');
const DOC_DIR = join(ROOT, 'docs', 'treasure-art');
const STRIP_DIR = join(DOC_DIR, 'strips');
const ASSET_MAP_PATH = join(ROOT, 'config', 'asset_map.json');

const FRAME = 128;
const FRAMES = 10;
const FPS = 9;
const MARGIN = 8; // 设计要求 6–10px 安全边距；本脚本目标 8px
const TAU = Math.PI * 2;

// ============================================================================
// 1. 基础工具
// ============================================================================

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };
const fract = (v) => v - Math.floor(v);
const wrapPi = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
const hp = (p, k = 1, off = 0) => Math.sin(TAU * (p * k + off));
const hc = (p, k = 1, off = 0) => Math.cos(TAU * (p * k + off));
// 周期脉冲：以 center 为峰、半宽 width（0..0.5），首尾无缝
const pulse = (p, center, width) => {
  let d = Math.abs(p - center); if (d > 0.5) d = 1 - d;
  if (d >= width) return 0;
  return 0.5 + 0.5 * Math.cos((d / width) * Math.PI);
};
// 0..1 周期脉冲 (cos 型)
const bump = (p, center, width, power = 1) => Math.pow(pulse(p, center, width), power);

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x, y) => BAYER[((y & 3) << 2) | (x & 3)] / 16;

let _seed = 0x9e3779b9;
function srand(seed) { _seed = seed >>> 0; }
function srandNext() {
  // xorshift32：仅用于静态纹理/固定粒子布局，不参与循环相位
  _seed ^= _seed << 13; _seed >>>= 0;
  _seed ^= _seed >>> 17;
  _seed ^= _seed << 5; _seed >>>= 0;
  return _seed / 4294967296;
}

// ============================================================================
// 2. 颜色与调色板（取自项目现有像素立绘/特效用色：暗墨勾边、暖金、青玉、朱砂）
// ============================================================================

const _hexCache = new Map();
function rgbOf(hex) {
  let c = _hexCache.get(hex);
  if (!c) {
    c = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
    _hexCache.set(hex, c);
  }
  return c;
}

// 统一暗墨勾边（偏暖的墨色，与现有角色立绘的 #110000 系描边同调）
const INK = '#18130f';
const INK_COOL = '#0e1418';
const INK_WARM = '#1b0f0b';

const PAL = {
  // 金属
  gold: ['#3a2309', '#5d3a0e', '#845512', '#ae7419', '#d39727', '#f0b83f', '#ffd76b', '#fff0a8', '#fffbe4'],
  goldDeep: ['#261707', '#3f270b', '#5d3b10', '#805314', '#a66d1e', '#c98a2c', '#e6ac45', '#f8ce72', '#ffe9a6'],
  goldGreen: ['#22300f', '#3e4a12', '#626218', '#8a7d20', '#b69a2e', '#d8bb4a', '#f2d873', '#fff0a6'],
  steel: ['#17222c', '#283947', '#3f5668', '#5c7688', '#7f9aa9', '#a8c0cb', '#cfe0e7', '#eef7fa', '#ffffff'],
  silver: ['#26323d', '#3d4f5d', '#5f7584', '#8499a7', '#aabcc7', '#cfdde5', '#eef5f8', '#ffffff'],
  bronze: ['#1e140b', '#352413', '#51371b', '#705026', '#916a33', '#b48a49', '#d3ac66', '#efd090', '#fff0c8'],
  copper: ['#2a0e0a', '#48160f', '#6b2116', '#92301d', '#b84228', '#d95c36', '#f27c4b', '#ffa66e', '#ffd2ac'],
  iron: ['#090c10', '#12181e', '#1e2831', '#2d3a46', '#41505e', '#5a6c7c', '#7b8fa0', '#a6b8c7', '#d2e0ea'],
  darkGold: ['#1d1207', '#32200a', '#4c3010', '#6b4518', '#8c5e22', '#ad7b30', '#cfa04a', '#efc574', '#ffeca8'],
  // 宝玉 / 石
  jade: ['#0c2e2a', '#154840', '#20655a', '#2f8473', '#46a58c', '#68c6a9', '#97e4c8', '#d2fff0'],
  jadeWhite: ['#183c37', '#2b5c52', '#447c6e', '#649d8c', '#8dbdab', '#b5dccb', '#dcf3e7', '#fbfffc'],
  whiteJade: ['#2b3f4b', '#476270', '#688592', '#8ea9af', '#b6cbcc', '#d8e8e3', '#f1faf6', '#ffffff'],
  // 叶 / 木
  leaf: ['#082e27', '#0d4338', '#155b4a', '#1e775e', '#2a9473', '#44b389', '#6bd3a6', '#a6f2cb', '#e2fff0'],
  leafGold: ['#2c3c12', '#4c5a16', '#72761c', '#9a9226', '#c2b23a', '#e4d25e', '#fff08c'],
  wood: ['#120c08', '#24170e', '#3a2616', '#53371f', '#6f4c2c', '#8d653d', '#ac8556', '#cdab7c'],
  woodGreen: ['#0f1a12', '#1d2c1b', '#2e4227', '#425b34', '#5a7644', '#769459', '#98b676'],
  // 布 / 纸
  cream: ['#3a3329', '#584d3c', '#796a52', '#9b8969', '#bca985', '#d7c6a2', '#eddfbf', '#fff7e0', '#ffffff'],
  // 艳色系
  red: ['#290b10', '#451016', '#66171d', '#8a2024', '#ae2c2b', '#d04035', '#ec5b44', '#ff8a68', '#ffc2a4', '#ffe4d4'],
  redDeep: ['#1f080c', '#380c12', '#541018', '#76161d', '#992023', '#bb2c29', '#d84337', '#f06550', '#ffa082'],
  purple: ['#190c2b', '#2a1545', '#402064', '#582e86', '#7440ab', '#925aca', '#b380e2', '#d6b2f5', '#f0ddff', '#ffffff'],
  purpleDeep: ['#120821', '#201036', '#32184f', '#472269', '#5f3087', '#7b43a8', '#9c60c8', '#c28be4', '#e6c4fa'],
  magenta: ['#280c24', '#431338', '#641d50', '#882a6b', '#ae3a88', '#d054a8', '#ee79c8', '#ffa8e0', '#ffdcf6'],
  cyan: ['#082c36', '#0e4552', '#166273', '#208396', '#2ea6b9', '#4fc9d8', '#86e7ef', '#c4fafc', '#f0ffff'],
  inkBlue: ['#070f19', '#0d1c2e', '#152d48', '#204566', '#2f6188', '#4582ae', '#6aa8ce', '#a4d4ec', '#e2f7ff'],
  // 火
  fire: ['#3a0d05', '#651a07', '#92290a', '#c03f0e', '#e35e14', '#f88424', '#ffab3e', '#ffcf6e', '#fff0b0', '#fffbe8'],
  smoke: ['#2a2632', '#403a4b', '#5b5167', '#7a6d88', '#9b8ca8', '#bdb0c8', '#dcd2e2'],
  rust: ['#2c140d', '#4a2114', '#6d311b', '#8f4423', '#b05b2b', '#c9793e'],
};

// 默认灵光色
const AURA = {
  gold: '#ffd76b', goldPale: '#fff3b0', white: '#fffbe8', jade: '#9fe8c0', jadePale: '#e2fff2',
  cyan: '#9fe3ff', cyanPale: '#e6faff', purple: '#c9a6ff', purpleDeep: '#8a63d9', magenta: '#e08cff',
  red: '#ff8a68', orange: '#ffb35a', ember: '#ff9e3d', green: '#58c29a', steel: '#bfe3ff',
  smoke: '#cbbfe0', sand: '#ffe08a',
};

// 分段色阶 + 4×4 Bayer 有序抖动（硬边像素的明暗过渡；不是平滑渐变）
function rampPick(ramp, t, x, y, ditherStrength = 0.5) {
  const n = ramp.length;
  let f = clamp01(t) * (n - 1);
  f += (bayer(x, y) - 0.46875) * ditherStrength;
  const i = clamp(Math.round(f), 0, n - 1);
  return ramp[i];
}

// 椭球受光：左上光，返回值 0..1（0 最暗，1 最亮）
function ballLight(lx, ly, cx, cy, rx, ry) {
  const u = (lx - cx) / rx, v = (ly - cy) / ry;
  const d = u * u + v * v;
  if (d >= 1) return 0.18;
  const nz = Math.sqrt(1 - d);
  return clamp01(0.50 + 0.70 * (u * -0.50 + v * -0.60 + nz * 0.62));
}

// 圆柱受光：off 为横向归一化偏移（-1..1），正方向为背光侧
function cylLight(off, base = 0.55, gain = 0.45) {
  const nz = Math.sqrt(Math.max(0, 1 - Math.min(1, off * off)));
  return clamp01(base - gain * off * 0.7 + gain * 0.25 * nz);
}

// ============================================================================
// 3. 像素画布、合成与描边
// ============================================================================

function makeLayer(w = FRAME, h = FRAME) {
  return { w, h, data: new Uint8ClampedArray(w * h * 4) };
}

function newCanvas(w, h, bgHex) {
  const L = makeLayer(w, h);
  const c = rgbOf(bgHex);
  for (let i = 0; i < L.data.length; i += 4) {
    L.data[i] = c[0]; L.data[i + 1] = c[1]; L.data[i + 2] = c[2]; L.data[i + 3] = 255;
  }
  return L;
}

// 写入/混合一个像素。color 可为 '#rrggbb' 或 [r,g,b] / [r,g,b,a]；aMul 为额外透明度系数。
function put(L, x, y, color, aMul = 1) {
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= L.w || y >= L.h) return;
  let r, g, b, a;
  if (typeof color === 'string') {
    const c = rgbOf(color); r = c[0]; g = c[1]; b = c[2]; a = 255;
  } else {
    r = color[0]; g = color[1]; b = color[2]; a = color[3] === undefined ? 255 : color[3];
  }
  const sa = clamp01((a / 255) * aMul);
  if (sa <= 0) return;
  const i = (y * L.w + x) * 4, d = L.data;
  const da = d[i + 3] / 255;
  if (sa >= 1 || da <= 0) {
    if (sa >= 1) { d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; }
    else { d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = Math.round(sa * 255); }
    return;
  }
  const oa = sa + da * (1 - sa);
  d[i] = Math.round((r * sa + d[i] * da * (1 - sa)) / oa);
  d[i + 1] = Math.round((g * sa + d[i + 1] * da * (1 - sa)) / oa);
  d[i + 2] = Math.round((b * sa + d[i + 2] * da * (1 - sa)) / oa);
  d[i + 3] = Math.round(oa * 255);
}

// 在当前层直接叠加（用于高光/纹饰/小细节），不产生新的外描边
function fillWorld(L, x0, y0, x1, y1, fn) {
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(L.w - 1, Math.ceil(x1)); y1 = Math.min(L.h - 1, Math.ceil(y1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const c = fn(x, y);
      if (c) put(L, x, y, c);
    }
  }
}

// 把整层按 4 邻域外扩 1px 暗墨描边（只描透明/未填充的邻接像素，不覆盖已画像素）
function outlineLayer(L, ink = INK) {
  const { w, h, data } = L;
  const todo = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] >= 128) continue;
      let near = false;
      if (x > 0 && data[i - 1] >= 128) near = true;
      else if (x < w - 1 && data[i + 7] >= 128) near = true;
      else if (y > 0 && data[i - w * 4 + 3] >= 128) near = true;
      else if (y < h - 1 && data[i + w * 4 + 3] >= 128) near = true;
      if (near) todo.push(x, y);
    }
  }
  const c = rgbOf(ink);
  for (let k = 0; k < todo.length; k += 2) {
    const j = (todo[k + 1] * w + todo[k]) * 4;
    data[j] = c[0]; data[j + 1] = c[1]; data[j + 2] = c[2]; data[j + 3] = 255;
  }
}

// 将 src 正常混合到 dst
function composite(dst, src) {
  const sw = src.w, sh = src.h, dw = dst.w, dh = dst.h;
  const sd = src.data, dd = dst.data;
  for (let y = 0; y < sh; y++) {
    if (y >= dh) break;
    for (let x = 0; x < sw; x++) {
      if (x >= dw) break;
      const i = (y * sw + x) * 4;
      const a = sd[i + 3];
      if (a === 0) continue;
      const j = (y * dw + x) * 4;
      if (a === 255) {
        dd[j] = sd[i]; dd[j + 1] = sd[i + 1]; dd[j + 2] = sd[i + 2]; dd[j + 3] = 255;
        continue;
      }
      const sa = a / 255, da = dd[j + 3] / 255, oa = sa + da * (1 - sa);
      if (oa <= 0) continue;
      dd[j] = Math.round((sd[i] * sa + dd[j] * da * (1 - sa)) / oa);
      dd[j + 1] = Math.round((sd[i + 1] * sa + dd[j + 1] * da * (1 - sa)) / oa);
      dd[j + 2] = Math.round((sd[i + 2] * sa + dd[j + 2] * da * (1 - sa)) / oa);
      dd[j + 3] = Math.round(oa * 255);
    }
  }
}

// 画一个"部件"：独立成层 → 4 邻域暗墨描边 → 合成到 dst（前层自然遮住后层并形成内轮廓）
function part(dst, paint, ink = INK) {
  const L = makeLayer(dst.w, dst.h);
  paint(L);
  if (ink) outlineLayer(L, ink);
  composite(dst, L);
  return L;
}

// ============================================================================
// 4. 仿射坐标（像素按整数世界坐标采样，形状在局部坐标里定义）
// ============================================================================

function makeXf({ x = 64, y = 64, rot = 0, ox = 0, oy = 0, scale = 1 } = {}) {
  const c = Math.cos(rot), s = Math.sin(rot);
  return {
    x, y, rot, c, s, ox, oy, scale,
    toWorld(lx, ly) {
      const dx = lx - ox, dy = ly - oy;
      return [x + (dx * c - dy * s) * scale, y + (dx * s + dy * c) * scale];
    },
    toLocal(wx, wy) {
      const dx = (wx - x) / scale, dy = (wy - y) / scale;
      return [ox + dx * c + dy * s, oy - dx * s + dy * c];
    },
  };
}

// 世界坐标恒等变换（需要直接用世界坐标做管状绘制时使用）
const WORLD = makeXf({ x: 0, y: 0 });

// 清除局部判定区域内的所有像素（用于给圆环/中空结构"打孔"，让洞真正透明）
function clearXf(L, xf, pred) {
  for (let y = 0; y < L.h; y++) {
    for (let x = 0; x < L.w; x++) {
      const i = (y * L.w + x) * 4;
      if (L.data[i + 3] === 0) continue;
      const [lx, ly] = xf.toLocal(x, y);
      if (pred(lx, ly)) { L.data[i] = 0; L.data[i + 1] = 0; L.data[i + 2] = 0; L.data[i + 3] = 0; }
    }
  }
}

// 阿基米德螺线命中判定：画祥云卷纹/云气金线（局部坐标）
function spiralHit(lx, ly, cx, cy, r0, r1, turns, a0, dir = 1, width = 1.5) {
  const dx = lx - cx, dy = ly - cy;
  const r = Math.hypot(dx, dy);
  if (r < r0 - width - 1 || r > r1 + width + 1) return false;
  const t = clamp01((r - r0) / Math.max(0.001, r1 - r0));
  const a = a0 + dir * turns * TAU * t;
  const diff = Math.abs(wrapPi(Math.atan2(dy, dx) - a));
  return diff * Math.max(1, r) <= width;
}

// 按局部坐标填充：fn(lx, ly, x, y) → 颜色或 null
function fillXf(L, xf, x0, y0, x1, y1, fn) {
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(L.w - 1, Math.ceil(x1)); y1 = Math.min(L.h - 1, Math.ceil(y1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const [lx, ly] = xf.toLocal(x, y);
      const c = fn(lx, ly, x, y);
      if (c) put(L, x, y, c);
    }
  }
}

// 局部坐标下的小图案（回纹/铭文/星点），可绕中心旋转；返回以 (lx,ly) 为基准的局部像素列表
function patternPixels(rows, cx, cy, angle = 0) {
  const out = [];
  const h = rows.length, w = rows[0].length;
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let r = 0; r < h; r++) {
    for (let q = 0; q < w; q++) {
      if (rows[r][q] !== '#') continue;
      const dx = q - (w - 1) / 2, dy = r - (h - 1) / 2;
      out.push([cx + dx * c - dy * s, cy + dx * s + dy * c]);
    }
  }
  return out;
}

// ============================================================================
// 5. 几何辅助（局部坐标的命中判定与距离）
// ============================================================================

const inEllipse = (x, y, cx, cy, rx, ry) => {
  const u = (x - cx) / rx, v = (y - cy) / ry;
  return u * u + v * v <= 1;
};
const inRotEllipse = (x, y, cx, cy, rx, ry, ang) => {
  const dx = x - cx, dy = y - cy, c = Math.cos(ang), s = Math.sin(ang);
  const u = (dx * c + dy * s) / rx, v = (-dx * s + dy * c) / ry;
  return u * u + v * v <= 1;
};
const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = clamp(x, x0 + r, x1 - r), cy = clamp(y, y0 + r, y1 - r);
  return (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r + 0.01;
};
function inPoly(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
function distSeg(x, y, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
  t = clamp01(t);
  const px = ax + dx * t, py = ay + dy * t;
  const ex = x - px, ey = y - py;
  return { d: Math.hypot(ex, ey), t, px, py };
}
// 胶囊体：线段 a→b，半径 ra→rb 线性变化
function capsuleDist(x, y, ax, ay, bx, by, ra, rb) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / l2 : 0;
  t = clamp01(t);
  const px = ax + dx * t, py = ay + dy * t;
  return { d: Math.hypot(x - px, y - py), r: ra + (rb - ra) * t, t };
}

// ============================================================================
// 6. 路径采样与管状绘制（绳索 / 龙身 / 气旋 / 流苏）
// ============================================================================

// Catmull-Rom 样条采样为稠密折线，附带累计弧长 s、归一化 u、单位切向 (tx,ty)
function samplePath(points, sub = 8) {
  const src = points.map((p) => [p[0], p[1]]);
  const ext = [src[0], ...src, src[src.length - 1]];
  const raw = [];
  for (let i = 0; i < ext.length - 3; i++) {
    const p0 = ext[i], p1 = ext[i + 1], p2 = ext[i + 2], p3 = ext[i + 3];
    const n = i === ext.length - 4 ? sub + 1 : sub;
    for (let j = 0; j < n; j++) {
      const t = j / sub, t2 = t * t, t3 = t2 * t;
      const x = 0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y = 0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      raw.push([x, y]);
    }
  }
  const out = [];
  let s = 0;
  for (let i = 0; i < raw.length; i++) {
    if (i > 0) s += Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]);
    out.push({ x: raw[i][0], y: raw[i][1], s });
  }
  for (let i = 0; i < out.length; i++) {
    const a = out[Math.max(0, i - 1)], b = out[Math.min(out.length - 1, i + 1)];
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
    out[i].tx = dx / l; out[i].ty = dy / l;
  }
  const total = s || 1;
  for (const o of out) o.u = o.s / total;
  out.total = total;
  return out;
}

function nearestOnPath(path, x, y) {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < path.length; i++) {
    const dx = x - path[i].x, dy = y - path[i].y, d2 = dx * dx + dy * dy;
    if (d2 < bd) { bd = d2; bi = i; }
  }
  const p = path[bi];
  const ox = x - p.x, oy = y - p.y;
  const nx = -p.ty, ny = p.tx;
  return { d: Math.sqrt(bd), lat: ox * nx + oy * ny, p };
}

// 管状部件：沿局部路径 pts 的"带粗细"实体，radius 可为中心值或 u→半径函数。
// colorFn({ u, s, lat, d, lx, ly, tx, ty, total }) → 颜色或 null；lat 为横向归一化偏移（-1..1）。
// 返回路径采样，方便后续定位端点。
function tube(L, xf, pts, opts) {
  const { radius = 5, colorFn, sub = 10, bbox = [6, 6, 121, 121], step = 0 } = opts;
  const path = samplePath(pts, sub);
  const radAt = typeof radius === 'function' ? radius : () => radius;
  let maxR = 0;
  for (let i = 0; i <= 20; i++) maxR = Math.max(maxR, radAt(i / 20));
  // 将局部路径外扩 maxR 后的包围盒映射到世界坐标，减少无谓采样
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const p of path) {
    minx = Math.min(minx, p.x); maxx = Math.max(maxx, p.x);
    miny = Math.min(miny, p.y); maxy = Math.max(maxy, p.y);
  }
  const corners = [];
  for (const lx of [minx - maxR - 2, maxx + maxR + 2]) {
    for (const ly of [miny - maxR - 2, maxy + maxR + 2]) corners.push(xf.toWorld(lx, ly));
  }
  let x0 = Math.floor(Math.min(...corners.map((c) => c[0])));
  let x1 = Math.ceil(Math.max(...corners.map((c) => c[0])));
  let y0 = Math.floor(Math.min(...corners.map((c) => c[1])));
  let y1 = Math.ceil(Math.max(...corners.map((c) => c[1])));
  x0 = Math.max(bbox[0], x0); y0 = Math.max(bbox[1], y0);
  x1 = Math.min(bbox[2], x1); y1 = Math.min(bbox[3], y1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const [lx, ly] = xf.toLocal(x, y);
      let bi = -1, bd2 = Infinity;
      for (let i = 0; i < path.length; i++) {
        const dx = lx - path[i].x, dy = ly - path[i].y, d2 = dx * dx + dy * dy;
        if (d2 < bd2) { bd2 = d2; bi = i; }
      }
      const p = path[bi];
      const r = radAt(p.u);
      const d = Math.sqrt(bd2);
      if (d > r) continue;
      const nx = -p.ty, ny = p.tx;
      const lat = ((lx - p.x) * nx + (ly - p.y) * ny) / Math.max(0.001, r);
      const c = colorFn({ u: p.u, s: p.s, lat, d, lx, ly, tx: p.tx, ty: p.ty, total: path.total });
      if (c) put(L, x, y, c);
    }
  }
  return path;
}

// ============================================================================
// 7. 光效积木（硬边、有序抖动，无模糊）
// ============================================================================

// 椭圆形分层灵光：内亮外暗、边缘抖动，只画半透明像素，不会破坏主体
function halo(L, cx, cy, rx, ry, hex, strength = 0.32, power = 1.5) {
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(L.w - 1, Math.ceil(cx + rx));
  const y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(L.h - 1, Math.ceil(cy + ry));
  const c = rgbOf(hex);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      const d = Math.hypot(dx, dy);
      if (d >= 1) continue;
      const t = 1 - d;
      let a = strength * Math.pow(t, power);
      if (a < 0.028) continue;
      // 抖动量化：内圈实、外圈散点，保持像素颗粒
      const q = 0.5 + 0.5 * bayer(x, y);
      a = strength * Math.pow(t, power) * (0.55 + 0.85 * q);
      const quant = Math.round(a * 36) / 36;
      if (quant < 0.028) continue;
      put(L, x, y, [c[0], c[1], c[2], 255], quant);
    }
  }
}

// 四芒星闪光（硬边像素）
function spark(L, x, y, arm, rayHex = AURA.goldPale, coreHex = AURA.white, alpha = 1) {
  x = Math.round(x); y = Math.round(y);
  if (arm < 1) { put(L, x, y, coreHex, alpha); return; }
  for (let i = 1; i <= arm; i++) {
    const a = alpha * (1 - (i - 1) / (arm + 1) * 0.55);
    put(L, x + i, y, rayHex, a); put(L, x - i, y, rayHex, a);
    put(L, x, y + i, rayHex, a); put(L, x, y - i, rayHex, a);
  }
  put(L, x, y, coreHex, alpha);
  if (arm >= 3) {
    const d = alpha * 0.6;
    put(L, x + 1, y + 1, rayHex, d); put(L, x - 1, y + 1, rayHex, d);
    put(L, x + 1, y - 1, rayHex, d); put(L, x - 1, y - 1, rayHex, d);
  }
}

// 悬浮光点（微粒）
function mote(L, x, y, r, coreHex, glowHex = null, strength = 0.33) {
  if (glowHex) halo(L, x, y, r * 3.2, r * 3.2, glowHex, strength, 1.8);
  const cx = Math.round(x), cy = Math.round(y);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy <= r * r + 0.3) put(L, cx + dx, cy + dy, coreHex, 0.95);
    }
  }
  put(L, cx, cy, '#ffffff', 0.95);
}

// 小火焰（世界坐标，硬边分层）：x,y 为火根中心；w,h 为最大宽高；phase 控制抖动；dir=-1 向上
function flame(L, x, y, w, h, phase, ramp, seed = 0, dir = -1, alpha = 1) {
  const sway = Math.sin(TAU * phase + seed * 1.7) * w * 0.16;
  const sway2 = Math.sin(TAU * phase * 2 + seed * 0.9 + 0.6) * w * 0.10;
  const tipX = x + sway + sway2;
  const x0 = Math.floor(x - w * 0.9), x1 = Math.ceil(x + w * 0.9);
  const y0 = Math.floor(dir < 0 ? y - h * 1.25 : y - h * 0.25), y1 = Math.ceil(dir < 0 ? y + h * 0.25 : y + h * 1.25);
  for (let py = Math.max(0, y0); py <= Math.min(L.h - 1, y1); py++) {
    for (let px = Math.max(0, x0); px <= Math.min(L.w - 1, x1); px++) {
      const v = dir < 0 ? (y - py) / h : (py - y) / h; // 0 根部 → 1 尖端
      if (v < 0 || v > 1) continue;
      const cxr = lerp(x, tipX, Math.pow(v, 1.6));
      const halfW = w * 0.5 * Math.pow(1 - v, 0.75) * (0.72 + 0.28 * Math.sin(TAU * phase + v * 5 + seed));
      const d = Math.abs(px - cxr);
      if (d > Math.max(0.6, halfW)) continue;
      const core = 1 - Math.min(1, d / Math.max(0.8, halfW));
      let t = clamp01(core * 0.72 + (1 - v) * 0.34 + 0.05);
      // 火舌内部：中轴亮、外缘暗
      const c = ramp[clamp(Math.round(t * (ramp.length - 1)), 0, ramp.length - 1)];
      put(L, px, py, c, alpha);
    }
  }
}

// 流苏/穗子：多条细穗从 (x,y) 向下散开，逐帧摆动；自带墨色剪影底以保证暗底可读
function tassel(L, { x, y, len = 20, spread = 10, count = 5, sway = 3, phase = 0, ramp = PAL.red, ink = INK, inkW = 1.0, taper = 1 }) {
  const strands = [];
  for (let k = 0; k < count; k++) {
    const f = count === 1 ? 0 : k / (count - 1) - 0.5;
    const base = x + f * spread * 0.35;
    const mid = x + f * spread * 1.05 + Math.sin(TAU * phase + k * 0.8) * sway * 0.55;
    const endX = x + f * spread * 1.6 + Math.sin(TAU * phase + k * 0.8 + 0.55) * sway;
    const endY = y + len * (0.92 + 0.08 * Math.cos(k * 1.9 + 0.4));
    strands.push([[base, y], [lerp(base, mid, 0.55), y + len * 0.36], [mid, y + len * 0.72], [endX, endY]]);
  }
  for (const pts of strands) {
    tube(L, WORLD, pts, { radius: (u) => inkW + lerp(1.25, 0.45, u) * taper, sub: 8, bbox: [2, 2, 125, 125], colorFn: () => ink });
  }
  for (let k = 0; k < strands.length; k++) {
    const pts = strands[k];
    tube(L, WORLD, pts, {
      radius: (u) => lerp(1.75, 0.72, u) * taper, sub: 8, bbox: [2, 2, 125, 125],
      colorFn: ({ lat, u, lx, ly }) => {
        const t = 0.64 - 0.12 * (k / Math.max(1, count - 1)) + 0.16 * lat + 0.12 * (1 - u);
        return rampPick(ramp, clamp01(t), Math.round(lx), Math.round(ly), 0.35);
      },
    });
  }
}

// ============================================================================
// 8. 文本与预览图（仅 ASCII 像素字体，用于联系表标注；中文名见 README / 任务书）
// ============================================================================

const FONT = {
  A: '0E11111F111111', B: '1E11111E11111E', C: '0E11101010110E', D: '1E11111111111E',
  E: '1F10101E10101F', F: '1F10101E101010', G: '0E11101711110F', H: '1111111F111111',
  I: '0E04040404040E', J: '0702020202120C', K: '11121418141211', L: '1010101010101F',
  M: '111B1515111111', N: '11191513111111', O: '0E11111111110E', P: '1E11111E101010',
  Q: '0E11111115120D', R: '1E11111E141211', S: '0F10100E01011E', T: '1F040404040404',
  U: '1111111111110E', V: '11111111110A04', W: '11111115151B11', X: '11110A040A1111',
  Y: '11110A04040404', Z: '1F01020408101F',
  0: '0E11131519110E', 1: '040C040404040E', 2: '0E11010204081F', 3: '1E01010E01011E',
  4: '02060A121F0202', 5: '1F101E0101110E', 6: '0608101E11110E', 7: '1F010204080808',
  8: '0E11110E11110E', 9: '0E11110F01020C',
  ' ': '00000000000000', '-': '0000001F000000', '.': '00000000000C0C', '/': '01020204080810',
  ':': '000C0C000C0C00', '#': '0A1F0A0A1F0A00', '+': '0004041F040400', '>': '08040201020408',
  '<': '02040810080402', '_': '0000000000001F', '=': '00001F001F0000', '|': '04040404040404',
  '(': '02040808080402', ')': '08040202020408', '!': '04040404040004', '?': '0E110102040004',
  '&': '0C12140A15120D', "'": '04040800000000', ',': '000000000C0408', '*': '000A041F040A00',
};
// 将字符 5×7 点阵（十六进制压缩）绘制到画布；非字母自动转大写
function drawText(L, text, x, y, scale = 1, hex = '#e8dcc0', shadowHex = null) {
  const s = String(text).toUpperCase();
  let cx = x;
  for (const ch of s) {
    const g = FONT[ch] || FONT['?'];
    if (shadowHex) {
      for (let r = 0; r < 7; r++) {
        const bits = parseInt(g.slice(r * 2, r * 2 + 2), 16);
        for (let q = 0; q < 5; q++) {
          if (bits & (1 << (4 - q))) {
            for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) put(L, cx + q * scale + sx + scale, y + r * scale + sy + scale, shadowHex);
          }
        }
      }
    }
    for (let r = 0; r < 7; r++) {
      const bits = parseInt(g.slice(r * 2, r * 2 + 2), 16);
      for (let q = 0; q < 5; q++) {
        if (bits & (1 << (4 - q))) {
          for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) put(L, cx + q * scale + sx, y + r * scale + sy, hex);
        }
      }
    }
    cx += 6 * scale;
  }
  return cx;
}
const textWidth = (text, scale = 1) => String(text).length * 6 * scale - scale;

function rect(L, x, y, w, h, hex, alpha = 1) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) put(L, xx, yy, hex, alpha);
}
function rectLine(L, x, y, w, h, hex, alpha = 1) {
  for (let xx = x; xx < x + w; xx++) { put(L, xx, y, hex, alpha); put(L, xx, y + h - 1, hex, alpha); }
  for (let yy = y; yy < y + h; yy++) { put(L, x, yy, hex, alpha); put(L, x + w - 1, yy, hex, alpha); }
}

// 将一帧按最近邻放大 scale 倍后合成到 dst（透明处露出 dst 的深色底）
function blitFrame(dst, src, dx, dy, scale = 1) {
  const sw = src.w, sh = src.h, sd = src.data;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const a = sd[i + 3];
      if (a === 0) continue;
      const sa = a / 255;
      for (let sy = 0; sy < scale; sy++) {
        const ty = dy + y * scale + sy;
        if (ty < 0 || ty >= dst.h) continue;
        for (let sx = 0; sx < scale; sx++) {
          const tx = dx + x * scale + sx;
          if (tx < 0 || tx >= dst.w) continue;
          const j = (ty * dst.w + tx) * 4, dd = dst.data;
          const da = dd[j + 3] / 255;
          if (da === 0) {
            dd[j] = sd[i]; dd[j + 1] = sd[i + 1]; dd[j + 2] = sd[i + 2]; dd[j + 3] = a;
            continue;
          }
          const oa = sa + da * (1 - sa);
          dd[j] = Math.round((sd[i] * sa + dd[j] * da * (1 - sa)) / oa);
          dd[j + 1] = Math.round((sd[i + 1] * sa + dd[j + 1] * da * (1 - sa)) / oa);
          dd[j + 2] = Math.round((sd[i + 2] * sa + dd[j + 2] * da * (1 - sa)) / oa);
          dd[j + 3] = Math.round(oa * 255);
        }
      }
    }
  }
}

// 最近邻缩小一帧到 n×n（用于 48/64px 可读性检查）
function shrinkFrame(src, n) {
  const out = makeLayer(n, n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const sx = Math.min(src.w - 1, Math.floor((x + 0.5) * src.w / n));
      const sy = Math.min(src.h - 1, Math.floor((y + 0.5) * src.h / n));
      const i = (sy * src.w + sx) * 4, j = (y * n + x) * 4;
      out.data[j] = src.data[i]; out.data[j + 1] = src.data[i + 1]; out.data[j + 2] = src.data[i + 2]; out.data[j + 3] = src.data[i + 3];
    }
  }
  return out;
}

// 统计两帧差异（用于选择联系表海报帧与自检报告）
function diffFrames(a, b) {
  let all = 0, opaque = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const aa = a.data[i + 3], ba = b.data[i + 3];
    const diff = a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2] || aa !== ba;
    if (diff) {
      all++;
      if (aa >= 200 || ba >= 200) opaque++;
    }
  }
  return { all, opaque };
}

// ============================================================================
// 9. PNG 编码（RGBA8 / 无交错 / filter 0，自写 CRC32 与 chunk）
// ============================================================================

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function encodePNG(w, h, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // deflate / adaptive filter / no interlace
  const stride = w * 4 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0; // filter type 0 (None)
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * stride + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

// ============================================================================
// 10. 宝物绘制：18 件（每件 10 帧，p = f/10）
// ============================================================================
// 说明：每件 draw 函数返回一帧 128×128 RGBA 图层；p 驱动全部周期运动。
//      先画灵光/后景 → 逐部件（各自描边）→ 高光/纹饰/闪光/火星。

const ITEMS = [];
const item = (id, cn, draw, meta = {}) => ITEMS.push({ id, cn, draw, ...meta });

// ---------- 01 金刚琢 jingang-zhuo ----------
// 银白钢圈 + 鎏金包边 + 环身回纹铭文；绕中心轻摆，铭文流转，寒光绕环一周。
item('jingang-zhuo', '金刚琢', (f) => {
  const p = f / FRAMES;
  const bob = 1.7 * hp(p, 1, 0.15);
  const rot = 0.14 * hp(p, 1, 0.0);
  const xf = makeXf({ x: 64, y: 64 + bob, rot });
  const L = makeLayer();

  // 灵光：冷银 + 淡金
  halo(L, 64, 64 + bob, 55, 53, AURA.gold, 0.20, 1.6);
  halo(L, 64, 64 + bob, 50, 48, '#dff3ff', 0.14, 1.8);

  const ORX = 45, ORY = 37, IRX = 27, IRY = 20, ICY = -4;
  const glintA = -2.35 + TAU * p; // 寒光绕环一周
  const runeShift = TAU * p * 0.375; // 8 枚铭文旋转 3 格（135°），首尾对称无缝

  const ringMask = (lx, ly) => {
    const eo = (lx * lx) / (ORX * ORX) + (ly * ly) / (ORY * ORY);
    const ei = (lx * lx) / (IRX * IRX) + ((ly - ICY) * (ly - ICY)) / (IRY * IRY);
    return eo <= 1 && ei >= 1;
  };

  part(L, (P) => {
    fillXf(P, xf, 10, 10, 118, 118, (lx, ly, x, y) => {
      if (!ringMask(lx, ly)) return null;
      const eo = Math.sqrt((lx * lx) / (ORX * ORX) + (ly * ly) / (ORY * ORY));
      const ei = Math.sqrt((lx * lx) / (IRX * IRX) + ((ly - ICY) * (ly - ICY)) / (IRY * IRY));
      const edgeOuter = (1 - eo) * 37;
      const edgeInner = (ei - 1) * 23;
      const ang = Math.atan2((ly - ICY) / 28.5, lx / 36);
      const gd = Math.abs(wrapPi(ang - glintA));

      // 主体钢圈：左上受光、右下压暗、前下缘略暖反光
      let t = 0.56 - 0.34 * (lx / ORX) - 0.42 * (ly / ORY);
      if (edgeInner < 3.4) t += ly < 0 ? -0.24 : 0.09;
      if (edgeOuter < 3.0) t += (lx < -4 && ly < 8) ? 0.26 : 0.05;
      if (lx > 4 && ly > 6) t += 0.10;
      // 寒光扫过
      if (gd < 0.30) t += 0.50 * Math.pow(1 - gd / 0.30, 1.4);
      // 外缘 1px 亮边（金属倒角）
      if (edgeOuter < 1.3 && ly < 14) t += 0.22;
      t = clamp01(t);

      // 鎏金包边（外缘 2.6px、内缘 2.8px）
      if (edgeOuter < 2.6) {
        const gt = clamp01(0.60 - 0.36 * (lx / ORX) - 0.42 * (ly / ORY) + (edgeOuter < 1.2 ? 0.18 : 0) + (gd < 0.3 ? 0.3 : 0));
        return rampPick(PAL.gold, gt, x, y, 0.32);
      }
      if (edgeInner < 2.8) {
        const gt = clamp01(0.54 - 0.34 * (lx / ORX) - 0.40 * (ly / ORY) + (ly > 0 ? 0.14 : -0.10));
        return rampPick(PAL.goldDeep, gt, x, y, 0.32);
      }
      // 圈面细刻暗纹：两道同心细线
      const band = (ei - 1) * 23;
      if (Math.abs(band - 6.2) < 0.6 || Math.abs(band - 12.2) < 0.6) {
        return rampPick(PAL.steel, clamp01(t - 0.28), x, y, 0.2);
      }
      return rampPick(PAL.steel, t, x, y, 0.48);
    });
  }, INK_COOL);

  // 8 枚鎏金铭文（回纹/雷纹/菱纹交替）
  const glyphs = [
    ['#####', '#...#', '#.#.#', '#...#', '#####'],
    ['.#.#.', '#####', '.#.#.', '#####', '.#.#.'],
    ['..#..', '.###.', '#####', '.###.', '..#..'],
    ['#####', '#.#.#', '.#.#.', '#.#.#', '#####'],
  ];
  for (let k = 0; k < 8; k++) {
    const a = runeShift + (k * TAU) / 8;
    const lx = 36 * Math.cos(a), ly = -2 + 28.5 * Math.sin(a);
    const tan = Math.atan2(28.5 * Math.cos(a), -36 * Math.sin(a));
    const [wx, wy] = xf.toWorld(lx, ly);
    const pat = glyphs[k % glyphs.length];
    // 暗金底影
    for (const [px, py] of patternPixels(pat, lx + 0.6, ly + 0.9, tan)) {
      const [tx, ty] = xf.toWorld(px, py);
      put(L, tx, ty, '#4b300d', 0.92);
    }
    for (const [px, py] of patternPixels(pat, lx, ly, tan)) {
      const [tx, ty] = xf.toWorld(px, py);
      put(L, tx, ty, k % 2 ? '#ffe38a' : '#ffd76b', 0.98);
    }
  }
  // 连珠琢头：八颗银白鎏金连珠（原文"原来像一个连珠琢头模样"）
  for (let k = 0; k < 8; k++) {
    const a = runeShift + ((k + 0.5) * TAU) / 8;
    const lx = 36 * Math.cos(a), ly = -2 + 28.5 * Math.sin(a);
    const [wx, wy] = xf.toWorld(lx, ly);
    // 珠底暗影
    for (let dy = -3; dy <= 4; dy++) for (let dx = -3; dx <= 4; dx++) {
      if (dx * dx + dy * dy <= 12.5) put(L, wx + dx + 1, wy + dy + 1, '#3a2a12', 0.9);
    }
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const d = Math.hypot(dx, dy);
        if (d > 3.35) continue;
        if (d > 2.15) {
          put(L, wx + dx, wy + dy, rampPick(PAL.gold, clamp01(0.66 - 0.3 * (dx / 3.4) - 0.32 * (dy / 3.4)), Math.round(wx + dx), Math.round(wy + dy), 0.3));
        } else {
          put(L, wx + dx, wy + dy, rampPick(PAL.silver, clamp01(0.86 - 0.42 * (dx / 2.2) - 0.45 * (dy / 2.2)), Math.round(wx + dx), Math.round(wy + dy), 0.3));
        }
      }
    }
    put(L, wx - 1, wy - 1, '#fffbef', 0.98);
  }

  // 寒光星芒
  const [gx, gy] = xf.toWorld(36 * Math.cos(glintA), -2 + 28.5 * Math.sin(glintA));
  const garm = 4 + Math.round(2 * Math.abs(hp(p, 1, 0.1)));
  spark(L, gx, gy, garm, '#fff3b0', '#ffffff', 0.95);
  spark(L, gx, gy, Math.max(2, garm - 2), '#dff3ff', '#ffffff', 0.85);

  // 绕环光点（3 颗，周期轨道）
  for (let k = 0; k < 3; k++) {
    const a = TAU * (p + k / 3) + 0.4;
    const ox = 55 * Math.cos(a), oy = 51 * Math.sin(a) + 0.8 * hp(p, 2, k * 0.2);
    const s = 1 + Math.round(1.2 * (0.5 + 0.5 * hp(p, 2, k * 0.33)));
    if (k === 1) spark(L, 64 + ox, 64 + bob + oy, s + 1, AURA.goldPale, AURA.white, 0.9);
    else mote(L, 64 + ox, 64 + bob + oy, 1, k === 0 ? '#fffbe4' : AURA.gold, AURA.gold, 0.25);
  }
  // 圈内下侧细碎灵屑
  for (let k = 0; k < 4; k++) {
    const a = TAU * (0.18 + k * 0.25) + TAU * p * 0.25;
    const rr = 15 + 6 * (0.5 + 0.5 * hp(p, 1, k * 0.31));
    const px = 64 + rr * Math.cos(a), py = 64 + bob + 2 + rr * 0.8 * Math.sin(a);
    put(L, px, py, k % 2 ? '#ffe9a6' : '#d9f2ff', 0.72);
  }
  // 中孔打孔：让"琢"真正中空透明，而不是被灵光填成实心盘
  clearXf(L, xf, (lx, ly) => inEllipse(lx, ly, 0, ICY, IRX - 1.2, IRY - 1.2));
  return L;
}, {
  palette: '银白钢圈（亮灼灼白森森）/ 鎏金包边 / 八颗连珠琢头 / 冷白寒光',
  motion: '悬浮起伏 + 绕中心轻摆，8 枚回纹铭文与 8 颗连珠绕环流转 135°，寒光绕环一周并带星芒，3 颗金白光点公转。',
});

// ---------- 02 芭蕉扇（铁扇公主） ----------
// 五瓣翠绿芭蕉叶扇 + 金绿主叶脉 + 鎏金扇缘 + 金柄红穗；绕柄端轻摆，风叶与光点绕扇公转。
item('bajiao-shan', '芭蕉扇（铁扇公主）', (f) => {
  const p = f / FRAMES;
  const bob = 1.5 * hp(p, 1, 0.2);
  const rot = 0.05 * hp(p, 1, 0.05);
  const xf = makeXf({ x: 64, y: 110 + bob, rot, ox: 0, oy: 46 });
  const L = makeLayer();
  halo(L, 64, 60 + bob * 0.5, 54, 50, AURA.green, 0.16, 1.6);
  halo(L, 64, 60 + bob * 0.5, 46, 44, AURA.gold, 0.08, 1.8);

  // 金柄
  part(L, (P) => {
    fillXf(P, xf, 20, 40, 110, 122, (lx, ly, x, y) => {
      if (ly < 22 || ly > 52) return null;
      const hw = 5.2 + 1.5 * Math.exp(-Math.pow((ly - 26) / 4.2, 2)) + 1.0 * smooth((ly - 47) / 4);
      if (Math.abs(lx) > hw) return null;
      // 中段缠红丝（原文：扇柄上有第七缕红丝）
      if (ly >= 29.2 && ly <= 45.0) {
        let rt = 0.58 - 0.40 * (lx / hw) + 0.24 * Math.exp(-Math.pow((lx + hw * 0.42) / 1.2, 2));
        const wrap = Math.sin(ly * 2.35 + lx * 0.85 + 0.6);
        if (wrap > 0.25) rt -= 0.15;
        else if (wrap < -0.55) rt += 0.11;
        return rampPick(PAL.red, clamp01(rt), x, y, 0.35);
      }
      let t = 0.60 - 0.42 * (lx / hw);
      t += 0.24 * Math.exp(-Math.pow((lx + hw * 0.42) / 1.3, 2));
      for (const ry of [27.5, 45.8]) {
        if (Math.abs(ly - ry) < 1.15) t -= 0.26;
        if (Math.abs(ly - ry - 1.9) < 0.85) t += 0.13;
      }
      return rampPick(PAL.gold, clamp01(t), x, y, 0.32);
    });
  }, INK_WARM);

  // 五瓣芭蕉叶
  const BY = 24, AMAX = 0.96, RMAX = 72;
  const LEAF = ['#072a22', '#0c4133', '#125846', '#197157', '#248d68', '#37ab80', '#57c79a', '#8be2b8', '#d2ffe8'];
  const leafInfo = (lx, ly) => {
    const up = BY - ly;
    if (up < 0) return null;
    const r = Math.hypot(lx, up);
    if (r < 0.15) return { t: 0, r: 0.15, R: RMAX };
    const t = Math.atan2(lx, up) / AMAX;
    if (Math.abs(t) > 1) return null;
    const R = RMAX * (0.82 + 0.18 * Math.pow(Math.cos(2.5 * Math.PI * t), 2));
    if (r > R) return null;
    return { t, r, R };
  };
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 122, 120, (lx, ly, x, y) => {
      const li = leafInfo(lx, ly);
      if (!li) return null;
      const { t, r, R } = li;
      const u = t / 0.2;
      const uNear = Math.round(u);
      const bandIdx = Math.floor(u + 5 + 1e-6);
      const pleat = bandIdx % 2 === 0 ? 0.075 : -0.075;
      let lt = 0.55 - 0.20 * (lx / 50) - 0.22 * ((ly - BY) / RMAX) + pleat;
      if (lx > 10) lt -= 0.05 * (lx / 50);
      const ribDist = Math.abs(u - uNear) * 0.2 * AMAX * Math.max(r, 1);
      const edge = R - r;
      if (edge < 2.4) {
        const gt = clamp01(0.64 - 0.20 * (lx / 50) - 0.20 * ((ly - BY) / RMAX) + (edge < 1.1 ? 0.16 : 0));
        return rampPick(edge < 1.3 ? PAL.gold : PAL.leafGold, gt, x, y, 0.3);
      }
      if (uNear % 2 === 0 && Math.abs(uNear) <= 4) {
        if (ribDist < 2.5) {
          const gt = clamp01(0.56 + 0.22 * (1 - r / R) - 0.16 * (lx / 50) + (ribDist < 1.0 ? 0.18 : 0));
          return rampPick(PAL.leafGold, gt, x, y, 0.3);
        }
      } else {
        if (ribDist < 1.5) lt -= 0.20;
        else if (ribDist < 2.9) lt += 0.07;
      }
      if (edge < 4.2) lt += 0.10;
      return rampPick(LEAF, clamp01(lt), x, y, 0.55);
    });
  }, '#0c1a14');

  // 扇箍（金 + 青玉）盖住柄叶接头
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      if (!inEllipse(lx, ly, 0, 25.5, 10.5, 5.6)) return null;
      let t = 0.62 - 0.36 * (lx / 10.5) - 0.24 * ((ly - 25.5) / 5.6);
      if (inEllipse(lx, ly, 0, 25.2, 3.4, 2.8)) {
        const jt = 0.62 - 0.34 * (lx / 3.4) - 0.30 * ((ly - 25.2) / 2.8);
        return rampPick(PAL.jade, clamp01(jt), x, y, 0.3);
      }
      if (Math.abs(Math.abs(lx) - 7.4) < 0.9) t -= 0.22;
      return rampPick(PAL.gold, clamp01(t), x, y, 0.32);
    });
  }, INK_WARM);

  // 柄上金环 + 红穗
  const [rx0, ry0] = xf.toWorld(9.5, 33);
  part(L, (P) => {
    fillWorld(P, rx0 - 6, ry0 - 6, rx0 + 6, ry0 + 6, (x, y) => {
      const d = Math.hypot(x - rx0, y - ry0);
      if (d > 4.8 || d < 2.0) return null;
      const t = 0.62 - 0.34 * ((x - rx0) / 4.8) - 0.34 * ((y - ry0) / 4.8) + 0.20 * Math.exp(-Math.pow((x - rx0 + 1.6) / 0.9, 2));
      return rampPick(PAL.gold, clamp01(t), x, y, 0.3);
    });
  }, INK_WARM);
  // 七缕红丝结（原文：柄上第七缕红丝，捻住念咒可长一丈二尺）
  tassel(L, { x: rx0 + 1, y: ry0 + 4, len: 16, spread: 10, count: 7, sway: 3.0, phase: p, ramp: PAL.red, inkW: 0.55, taper: 0.85 });
  // 红穗束口金箍
  part(L, (P) => {
    fillWorld(P, rx0 - 6, ry0 - 2, rx0 + 8, ry0 + 10, (x, y) => {
      if (!inRoundRect(x, y, rx0 - 1.2, ry0 + 4, rx0 + 5.2, ry0 + 8, 1.6)) return null;
      return rampPick(PAL.goldDeep, clamp01(0.62 - 0.3 * (x - rx0) / 5 + 0.2 * (y - ry0 - 6) / 4), x, y, 0.3);
    });
  }, INK_WARM);

  // 风叶与灵屑（沿椭圆轨道公转）
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.55;
    const px = 64 + 50 * Math.cos(a), py = 58 + 42 * Math.sin(a);
    if (k < 2) {
      const ang = a + 0.7;
      part(L, (P) => {
        fillWorld(P, px - 5, py - 5, px + 5, py + 5, (x, y) => {
          const dx = x - px, dy = y - py, c = Math.cos(ang), s = Math.sin(ang);
          const u = (dx * c + dy * s) / 4.2, v = (-dx * s + dy * c) / 2.2;
          if (u * u + v * v > 1) return null;
          return rampPick(PAL.leaf, clamp01(0.72 - 0.3 * v), x, y, 0.35);
        });
      }, '#0c1a14');
    } else {
      spark(L, px, py, 1 + Math.round(1.5 * (0.5 + 0.5 * hp(p, 2, k * 0.2))), '#fff3b0', '#ffffff', 0.9);
    }
  }
  // 扇面流光星点（沿中脉往返）+ 叶面闪光
  const glintR = 26 + 22 * (0.5 + 0.5 * hp(p, 1, 0.15));
  const [gx, gy] = xf.toWorld(0, BY - glintR);
  spark(L, gx, gy, 4, '#fff3b0', '#ffffff', 0.95);
  if (hp(p, 1, 0.45) > 0.2) {
    const [g2x, g2y] = xf.toWorld(-27, -25);
    spark(L, g2x, g2y, 2, '#d2ffe8', '#ffffff', 0.8);
  }
  // 金柄流动高光
  if (hp(p, 1, 0.55) > -0.2) {
    const [hgx, hgy] = xf.toWorld(-2.5, 29 + 12 * (0.5 + 0.5 * hp(p, 1, 0.55)));
    put(L, hgx, hgy, '#fffbe4', 0.95);
  }
  return L;
}, {
  palette: '翠绿/青玉扇叶、金绿主叶脉、鎏金扇缘、金柄缠红丝 + 七缕红丝结',
  motion: '整扇绕柄端轻摆约 ±2.9°，五瓣叶面随光位移明暗变化；中脉流光往返，两片小风叶 + 光点绕扇公转，七缕红丝摇动。',
});

// ---------- 03 紫金红葫芦 ----------
// 红身金口金腰的双球葫芦：口沿/腰箍/祥云金卷纹，紫金暗部；悬浮轻摆，红穗、金紫灵点与星芒流转。
item('zijin-honghulu', '紫金红葫芦', (f) => {
  const p = f / FRAMES;
  const bob = 1.8 * hp(p, 1, 0.35);
  const rot = 0.045 * hp(p, 1, 0.0);
  const xf = makeXf({ x: 64, y: 65 + bob, rot });
  const L = makeLayer();
  halo(L, 64, 64 + bob, 54, 53, '#ff9e5a', 0.20, 1.6);
  halo(L, 64, 64 + bob, 47, 48, '#ffd76b', 0.10, 1.8);

  const GOURD = ['#2a0a12', '#420c16', '#5c101a', '#7b171f', '#9f2024', '#c22c28', '#e04633', '#f86b4c', '#ffa07c', '#ffd9c6'];
  const bodyMask = (lx, ly) => inEllipse(lx, ly, 0, 22, 31, 30) || inEllipse(lx, ly, 0, -15, 20, 21) || inEllipse(lx, ly, 0, 2, 13.5, 11);
  // 主体
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      if (!bodyMask(lx, ly)) return null;
      const tb = ballLight(lx, ly, 0, 22, 31, 30);
      const tt = ballLight(lx, ly, 0, -15, 20, 21);
      const w = smooth((ly + 2) / 14);
      let t = lerp(tt, tb, w);
      const rb = Math.pow(clamp01((lx - 2) / 30), 2) * Math.pow(clamp01((ly - 6) / 36), 1.5);
      t += 0.10 * rb;
      return rampPick(GOURD, clamp01(t), x, y, 0.52);
    });
  }, INK_WARM);

  // 金腰箍 + 祥云金卷纹（贴金，无墨边）
  fillXf(L, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
    if (!bodyMask(lx, ly)) return null;
    if (Math.abs(ly - 1) <= 4.6 && Math.abs(lx) <= 15.5) {
      const bandEdge = Math.abs(ly - 1);
      let gt = 0.62 - 0.30 * (lx / 15) + (bandEdge > 3.6 ? 0.10 : 0) + 0.07 * hp(p, 1, 0.2);
      const notch = ((Math.round(lx) + 40) % 4 === 0) && bandEdge < 3.0;
      // 紫金腰箍：金底 + 紫金回纹嵌饰
      if (notch) return rampPick(PAL.purple, clamp01(0.60 - 0.28 * (lx / 15) - 0.22 * (bandEdge / 3)), x, y, 0.3);
      return rampPick(PAL.gold, clamp01(gt + 0.05), x, y, 0.3);
    }
    const curl = spiralHit(lx, ly, -10, 30, 2.2, 10.6, 1.35, 0.6, 1, 1.7)
      || spiralHit(lx, ly, 11, 35, 1.8, 8.4, 1.2, 2.4, -1, 1.65)
      || spiralHit(lx, ly, 5, -11, 1.4, 7.4, 1.1, 0.4, 1, 1.55);
    if (curl) {
      const t = 0.72 - 0.26 * (lx / 31) - 0.30 * ((ly - 20) / 30) + 0.10 * hp(p, 1, 0.3);
      return rampPick(PAL.gold, clamp01(t), x, y, 0.3);
    }
    return null;
  });

  // 玉质/漆面高光
  fillXf(L, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
    if (!bodyMask(lx, ly)) return null;
    if (inRotEllipse(lx, ly, -14, 11, 4.2, 11.5, 0.32)) {
      return rampPick(['#ff8d6c', '#ffb08e', '#ffd2bb', '#fff0e4'], 0.74, x, y, 0.3);
    }
    if (inRotEllipse(lx, ly, -8, -22, 3.2, 6.5, 0.32)) return '#ffd2bb';
    if (inRotEllipse(lx, ly, -8, -22, 1.5, 3.4, 0.32)) return '#fff6ec';
    return null;
  });

  // 金口、金颈、金盖
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      const lip = inEllipse(lx, ly, 0, -40.5, 14, 5.6);
      const neck = Math.abs(lx) <= 7.6 && ly >= -42 && ly <= -33;
      const stopper = inEllipse(lx, ly, 0, -46.5, 9.2, 4.6) || inEllipse(lx, ly, 0, -50, 4.0, 3.0);
      if (!lip && !neck && !stopper) return null;
      if (inEllipse(lx, ly, 0, -51.6, 1.8, 1.3)) return '#fff3b0';
      let gt;
      if (stopper) gt = 0.64 - 0.34 * (lx / 9) - 0.22 * ((ly + 46) / 6);
      else if (lip) gt = 0.64 - 0.34 * (lx / 14) - 0.22 * ((ly + 40.5) / 6);
      else gt = 0.58 - 0.42 * (lx / 7.6);
      // 紫金口沿：口沿嵌紫金细带
      if (lip && Math.abs(ly + 42.8) < 0.9) return rampPick(PAL.purple, clamp01(0.62 - 0.30 * (lx / 14)), x, y, 0.3);
      if (neck && Math.abs(lx) > 5.6) gt -= 0.12;
      gt += 0.07 * hp(p, 1, 0.45);
      if (gt < 0.34) return rampPick(PAL.purpleDeep, clamp01(0.3 + gt * 0.9), x, y, 0.3);
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
    });
  }, INK_WARM);
  // 盖顶紫金宝珠
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      if (!inEllipse(lx, ly, 0, -47.2, 2.5, 2.2)) return null;
      return rampPick(PAL.purple, clamp01(0.7 - 0.4 * (lx / 2.5) - 0.3 * ((ly + 47.2) / 2.2)), x, y, 0.25);
    });
  }, INK_WARM);

  // 腰侧金环 + 红穗
  const [ax, ay] = xf.toWorld(15, 2.5);
  part(L, (P) => {
    fillWorld(P, ax - 7, ay - 7, ax + 7, ay + 7, (x, y) => {
      const d = Math.hypot(x - ax, y - ay);
      if (d > 4.6 || d < 1.8) return null;
      return rampPick(PAL.gold, clamp01(0.62 - 0.34 * ((x - ax) / 4.6) - 0.34 * ((y - ay) / 4.6) + 0.2 * Math.exp(-Math.pow((x - ax + 1.4) / 0.8, 2))), x, y, 0.3);
    });
  }, INK_WARM);
  tassel(L, { x: ax + 1, y: ay + 5, len: 23, spread: 8, count: 4, sway: 3.4, phase: p, ramp: PAL.red });

  // 灵点公转（金 / 紫金交替）
  for (let k = 0; k < 5; k++) {
    const a = TAU * (p + k / 5) + 0.35;
    const px = 64 + 51 * Math.cos(a), py = 64 + bob + 49 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2 + (k === 0 ? 1 : 0), k === 0 ? '#fff3b0' : '#e9c8ff', '#ffffff', 0.92);
    else mote(L, px, py, 1, k === 1 ? '#ffe38a' : '#d6b2f5', k === 1 ? AURA.gold : AURA.purple, 0.26);
  }
  // 葫芦身星芒（随帧游走）
  const [gx, gy] = xf.toWorld(-18 + 5 * hp(p, 1, 0.1), 8 + 4 * hp(p, 1, 0.3));
  spark(L, gx, gy, 4, '#fff3b0', '#ffffff', 0.92);
  if (hp(p, 1, 0.55) > 0.1) {
    const [sx, sy] = xf.toWorld(7, -43);
    spark(L, sx, sy, 2, '#fff3b0', '#ffffff', 0.85);
  }
  return L;
}, {
  palette: '朱红/紫金葫芦身、紫金口沿与腰箍（金底紫金回纹嵌饰）、金祥云卷纹、红穗',
  motion: '悬浮起伏 ±1.8px 并轻摆 ±2.6°；腰侧红穗摇动，五颗金/紫金灵点绕身公转，高光星芒沿肚面游走，金口闪光。',
});

// ---------- 04 羊脂玉净瓶 ----------
// 细颈鼓腹羊脂白玉瓶 + 金口/金颈箍/金圈足 + 金云卷纹 + 红穗玉坠；冷青玉光、露珠环绕。
item('yangzhi-yujingping', '羊脂玉净瓶', (f) => {
  const p = f / FRAMES;
  const bob = 1.8 * hp(p, 1, 0.1);
  const rot = 0.036 * hp(p, 1, 0.12);
  const xf = makeXf({ x: 64, y: 64 + bob, rot });
  const L = makeLayer();
  halo(L, 64, 64 + bob, 54, 52, '#ffe9a6', 0.17, 1.6);
  halo(L, 64, 64 + bob, 47, 47, '#e2fff2', 0.10, 1.8);

  const JADE = ['#2e414c', '#4d6873', '#708b91', '#96b1b2', '#bdd1cd', '#dfeae2', '#f7faf2', '#ffffff'];
  const neckHW = (ly) => {
    if (ly < -42 || ly > -8) return 0;
    return 6.0 + 2.2 * smooth((ly + 16) / 8);
  };
  const bodyMask = (lx, ly) => inEllipse(lx, ly, 0, 14, 28, 28) || inEllipse(lx, ly, 0, -8, 18, 15.5) || (ly >= -42 && ly <= -8 && Math.abs(lx) <= neckHW(ly));

  // 瓶身
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      if (!bodyMask(lx, ly)) return null;
      let t;
      if (ly >= 0) t = ballLight(lx, ly, 0, 14, 28, 28);
      else if (ly < -12 && Math.abs(lx) <= 12) {
        t = cylLight(lx / Math.max(1, neckHW(ly)), 0.58, 0.46) + 0.10 * smooth((-ly - 12) / 20);
      } else t = ballLight(lx, ly, 0, -8, 18, 15.5);
      const rx = clamp01((lx - 4) / 28);
      t += 0.10 * rx * rx; // 右侧冷青环境反光
      return rampPick(JADE, clamp01(t), x, y, 0.52);
    });
  }, '#111b20');

  // 玉质高光 + 金饰（颈箍、腹下祥云卷纹、口沿、圈足）
  fillXf(L, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
    if (!bodyMask(lx, ly)) return null;
    // 细颈小口：颈箍（回纹金带）
    if (Math.abs(ly + 28.0) <= 2.5) {
      let gt = 0.63 - 0.36 * (lx / 12) + (Math.abs(ly + 28.0) > 1.8 ? 0.08 : 0) + 0.06 * hp(p, 1, 0.2);
      const notch = ((Math.round(lx) + 40) % 3 === 0) && Math.abs(ly + 28.0) < 1.7;
      if (notch) gt -= 0.28;
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.3);
    }
    // 腹下金祥云卷纹（素雅：一大一小两朵）
    const curl = spiralHit(lx, ly, -9, 27, 2.2, 9.6, 1.3, 0.8, 1, 1.5)
      || spiralHit(lx, ly, 10, 33, 1.8, 6.8, 1.15, 2.1, -1, 1.35);
    if (curl) {
      const t = 0.74 - 0.28 * (lx / 28) - 0.32 * ((ly - 20) / 28) + 0.10 * hp(p, 1, 0.35);
      return rampPick(PAL.gold, clamp01(t), x, y, 0.3);
    }
    // 玉质高光：大肚左上斜向柔光
    if (inRotEllipse(lx, ly, -13, 7, 4.2, 12, 0.28)) {
      return rampPick(['#eaf5ef', '#f8fcf7', '#ffffff'], 0.72, x, y, 0.3);
    }
    if (inRotEllipse(lx, ly, -14, 3.5, 2.1, 7, 0.28)) return '#ffffff';
    if (inRotEllipse(lx, ly, -9, -15, 2.3, 5, 0.25)) return '#f4fbf7';
    return null;
  });

  // 金圈足
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      if (!(inEllipse(lx, ly, 0, 45, 16.5, 4.2) || (Math.abs(lx) <= 14.5 && ly >= 38 && ly <= 45))) return null;
      let gt = 0.62 - 0.36 * (lx / 16.5) - 0.18 * ((ly - 42) / 6) + 0.07 * hp(p, 1, 0.55);
      if (Math.abs(ly - 42.4) < 0.9) gt -= 0.24;
      if (ly > 46.8) gt -= 0.18;
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
    });
  }, INK_WARM);

  // 金口沿 + 瓶口深处
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      if (inEllipse(lx, ly, 0, -44.0, 6.9, 2.6)) {
        if (inEllipse(lx, ly, 0, -43.6, 4.4, 1.4)) {
          const dt = Math.hypot((lx + 1.6) / 4.4, (ly + 44.6) / 1.4);
          return rampPick(['#082326', '#0d3a3c', '#175a58', '#2c8a83', '#6fd3c8'], clamp01(0.8 - dt * 0.8), x, y, 0.3);
        }
        return rampPick(PAL.goldDeep, clamp01(0.45 - 0.25 * (lx / 7)), x, y, 0.3);
      }
      if (!inEllipse(lx, ly, 0, -43.5, 10.8, 4.6)) return null;
      let gt = 0.66 - 0.36 * (lx / 10.8) - 0.24 * ((ly + 43.5) / 4.6) + 0.08 * hp(p, 1, 0.4);
      if (inEllipse(lx, ly, 0, -45.0, 7.6, 1.4)) gt += 0.16;
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
    });
  }, INK_WARM);

  // 颈侧金环玉坠 + 红穗（随瓶摆动）
  const [ax, ay] = xf.toWorld(7.2, -27.0);
  part(L, (P) => {
    fillWorld(P, ax - 8, ay - 8, ax + 16, ay + 26, (x, y) => {
      const d = Math.hypot(x - ax, y - ay);
      if (d <= 4.6 && d >= 1.9) {
        return rampPick(PAL.gold, clamp01(0.64 - 0.34 * ((x - ax) / 4.6) - 0.34 * ((y - ay) / 4.6)), x, y, 0.3);
      }
      return null;
    });
    // 金链
    tube(P, WORLD, [[ax + 2, ay + 3], [ax + 8, ay + 8], [ax + 10, ay + 14]], {
      radius: 1.55, colorFn: ({ lat, lx, ly }) => rampPick(PAL.gold, clamp01(0.66 - 0.3 * lat + 0.1 * Math.sin(ly * 1.3)), Math.round(lx), Math.round(ly), 0.3),
    });
  }, INK_WARM);
  // 玉珠
  part(L, (P) => {
    const bx = ax + 10, by = ay + 18;
    fillWorld(P, bx - 6, by - 6, bx + 6, by + 6, (x, y) => {
      const dx = x - bx, dy = y - by;
      if (dx * dx + dy * dy > 4.6 * 4.6) return null;
      return rampPick(PAL.jadeWhite, ballLight(dx, dy, 0, 0, 4.6, 4.6), x, y, 0.35);
    });
  }, '#10201f');
  tassel(L, { x: ax + 10, y: ay + 23, len: 16, spread: 7, count: 4, sway: 3.4, phase: p, ramp: PAL.gold });

  // 露珠与净水灵点（公转）
  for (let k = 0; k < 3; k++) {
    const a = TAU * (p + k / 3) + 0.65;
    const px = 64 + 51 * Math.cos(a), py = 62 + bob + 47 * Math.sin(a);
    halo(L, px, py, 6, 6, '#bff0ff', 0.32, 1.6);
    fillWorld(L, px - 3, py - 4, px + 3, py + 4, (x, y) => {
      const dx = (x - px) / (2.0 + 0.5 * (k === 0 ? 1 : 0)), dy = (y - py) / (2.8 + 0.5 * (k === 0 ? 1 : 0));
      if (dx * dx + dy * dy > 1) return null;
      return rampPick(['#5ec8ff', '#9fe8ff', '#e6fbff', '#ffffff'], clamp01(0.75 - 0.5 * dy - 0.3 * dx), x, y, 0.2);
    });
  }
  // 瓶身游走寒光
  const [gx, gy] = xf.toWorld(-12 + 5 * hp(p, 1, 0.12), 8 + 5 * hp(p, 1, 0.37));
  spark(L, gx, gy, 4, '#dff8ff', '#ffffff', 0.92);
  spark(L, gx, gy, 2, '#9fe3ff', '#ffffff', 0.8);
  return L;
}, {
  palette: '羊脂白玉瓶身（冷青阴影/暖白高光）、细颈小口、鎏金口沿·颈箍·圈足、素雅金云纹、青玉珠金穗',
  motion: '悬浮起伏 ±1.8px、轻摆 ±2.1°；寒光沿肚面游走，三颗露珠 / 净水光点绕瓶公转，颈侧玉坠金穗摇动。',
});

// ---------- 05 幌金绳 ----------
// 金色三股编织绳盘成 8 字大环，中央打结、垂下双穗；无头无眼（明确不是蛇/鞭），金丝光泽沿绳游走。
item('huangjin-sheng', '幌金绳', (f) => {
  const p = f / FRAMES;
  const bob = 1.6 * hp(p, 1, 0.1);
  const tilt = -0.30 + 0.04 * hp(p, 1, 0.0);
  const xf = makeXf({ x: 64, y: 64 + bob, rot: tilt });
  const L = makeLayer();
  halo(L, 64, 64 + bob, 54, 51, AURA.gold, 0.22, 1.6);
  halo(L, 64, 64 + bob, 47, 45, '#fff3b0', 0.10, 1.8);

  const ROPE = ['#3a2309', '#5d3a0e', '#845512', '#ae7419', '#d39727', '#f0b83f', '#ffd76b', '#fff0a8', '#fffbe4'];
  const glintT = TAU * p;
  const A = 39 * (1 + 0.055 * hp(p, 1, 0.12));
  const B = 45 * (1 + 0.06 * hp(p, 1, 0.38));
  const glintLocal = [A * Math.cos(glintT), B * Math.sin(glintT) * Math.cos(glintT)];
  const loopPts = [];
  const N = 72;
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * TAU;
    let x = A * Math.cos(t);
    let y = B * Math.sin(t) * Math.cos(t);
    x += 1.6 * Math.sin(TAU * p + 2 * t);
    y += 2.0 * Math.sin(TAU * p + 2 * t + 0.8);
    loopPts.push([x, y]);
  }
  // 三股编织斜纹 + 沿绳高光
  const ropeColor = ({ u, s, lat, lx, ly, tx, ty }) => {
    const Nx = -ty, Ny = tx;
    const nd = lat * (0.58 * Ny - 0.68 * Nx);
    const twist = s * 0.86 + lat * 3.0;
    const groove = Math.max(0, Math.sin(twist) - 0.25);
    const ridge = Math.max(0, -Math.sin(twist + 0.9) - 0.2);
    let t = 0.58 + 0.40 * nd + 0.10 * (1 - Math.abs(lat)) - 0.26 * groove + 0.14 * ridge;
    const gd = Math.hypot(lx - glintLocal[0], ly - glintLocal[1]);
    if (gd < 11) t += 0.42 * Math.pow(1 - gd / 11, 1.5);
    if (Math.abs(lat) > 0.82) t -= 0.20;
    return rampPick(ROPE, clamp01(t), Math.round(lx), Math.round(ly), 0.42);
  };
  part(L, (P) => {
    tube(P, xf, loopPts, { radius: 7.2, sub: 1, colorFn: ropeColor });
  }, INK_WARM);

  // 两条垂尾
  const tailL = [[-2, 4], [-9, 16], [-17, 26], [-24 + 1.5 * hp(p, 1, 0.2), 33 + 0.9 * hp(p, 1, 0.35)]];
  const tailR = [[2, 4], [10, 15], [21, 25], [31 + 1.5 * hp(p, 1, 0.55), 32 + 0.9 * hp(p, 1, 0.7)]];
  part(L, (P) => {
    tube(P, xf, tailL, { radius: 6.4, sub: 12, colorFn: ropeColor });
    tube(P, xf, tailR, { radius: 6.4, sub: 12, colorFn: ropeColor });
  }, INK_WARM);

  // 中央绳结（金丝盘结 + 深金勒痕）
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (!inRoundRect(lx, ly, -10, -6.5, 10, 10.5, 7)) return null;
      const brace = Math.abs((((lx + ly) % 6) + 6) % 6 - 3);
      let t = 0.58 - 0.34 * (lx / 12) - 0.36 * ((ly - 1) / 10);
      if (brace < 0.8) t -= 0.26;
      const gd = Math.hypot(lx, ly);
      if (gd < 8) t += 0.20 * (1 - gd / 8);
      if (Math.abs(lx) > 8.2 || Math.abs(ly - 2) > 7) t -= 0.16;
      return rampPick(ROPE, clamp01(t), x, y, 0.4);
    });
  }, INK_WARM);

  // 尾端红绳束口 + 金圈（原文：收紧时"原是一个金圈子套住"）
  const ringDefs = [
    { cx: -28.5 + 1.5 * hp(p, 1, 0.2), cy: 37.0 + 0.9 * hp(p, 1, 0.35), ex: -23.5 + 1.5 * hp(p, 1, 0.2), ey: 32.0 + 0.9 * hp(p, 1, 0.35) },
    { cx: 34.5 + 1.5 * hp(p, 1, 0.55), cy: 35.5 + 0.9 * hp(p, 1, 0.7), ex: 30.0 + 1.5 * hp(p, 1, 0.55), ey: 31.0 + 0.9 * hp(p, 1, 0.7) },
  ];
  for (const r of ringDefs) {
    // 红绳束口（缠在绳尾）
    const [ex, ey] = xf.toWorld(r.ex, r.ey);
    part(L, (P) => {
      fillWorld(P, ex - 7, ey - 5, ex + 7, ey + 7, (x, y) => {
        if (!inRoundRect(x, y, ex - 3.6, ey - 2.2, ex + 3.6, ey + 2.4, 1.6)) return null;
        return rampPick(PAL.red, clamp01(0.64 - 0.3 * ((x - ex) / 3.6) - 0.2 * ((y - ey) / 2.4)), x, y, 0.3);
      });
    }, INK_WARM);
    // 金圈（小环）
    part(L, (P) => {
      fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
        const dx = lx - r.cx, dy = ly - r.cy;
        const d = Math.hypot(dx, dy);
        if (d > 7.3 || d < 3.5) return null;
        let t = 0.64 - 0.38 * (dx / 7.3) - 0.42 * (dy / 7.3);
        if (d > 6.2) t += (dy < 2 && dx < 2) ? 0.24 : 0.06;
        if (d < 4.6) t += dy > 0 ? 0.16 : -0.08;
        t += 0.10 * hp(p, 1, 0.3 + r.cx * 0.02);
        return rampPick(PAL.gold, clamp01(t), x, y, 0.32);
      });
    }, INK_WARM);
  }

  // 沿绳游走的高光星芒
  const [gx, gy] = xf.toWorld(glintLocal[0], glintLocal[1]);
  spark(L, gx, gy, 4, '#fff3b0', '#ffffff', 0.95);
  spark(L, gx, gy, 2, '#ffd76b', '#ffffff', 0.85);
  // 金丝灵屑绕绳环公转
  for (let k = 0; k < 5; k++) {
    const a = TAU * (p + k / 5) + 1.1;
    const px = 64 + 52 * Math.cos(a), py = 62 + bob + 46 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2, '#fff0a8', '#ffffff', 0.9);
    else mote(L, px, py, 1, '#ffe38a', AURA.gold, 0.25);
  }
  return L;
}, {
  palette: '暖金绳体（深金暗部/金白高光）、三股斜向编织绞纹、双尾金圈 + 红绳束口',
  motion: '8 字大环随呼吸缩放 ±5.5% 并波浪游动，双尾与两只金圈摆动；金丝高光沿绳环走完一周，5 颗金屑绕环公转。',
});

// ---------- 06 照妖镜 ----------
// 古铜圆镜 + 云纹青铜框（八乳钉、回纹、铜绿斑）+ 冷蓝镜面（旋转雾卷、寒光扫掠）+ 铜柄红穗；轻摆生寒光。
item('zhaoyao-jing', '照妖镜', (f) => {
  const p = f / FRAMES;
  const bob = 1.6 * hp(p, 1, 0.05);
  const rot = 0.075 * hp(p, 1, 0.02);
  const xf = makeXf({ x: 64, y: 102 + bob, rot, ox: 0, oy: 44 });
  const L = makeLayer();
  const DCX = 0, DCY = -8, RO = 37, RI = 26;
  halo(L, 64, 54 + bob, 52, 45, '#9fc8ff', 0.18, 1.6);
  halo(L, 64, 54 + bob, 45, 39, '#dff3ff', 0.09, 1.8);

  const BRONZE = ['#1a1b12', '#2c2a17', '#463a1f', '#63502b', '#82683a', '#a4864d', '#c4a463', '#e4c886', '#f9e7b4'];

  // 铜柄
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (ly < 22 || ly > 43) return null;
      const hw = 7.2 - 2.2 * smooth((ly - 22) / 21);
      if (Math.abs(lx) > hw) return null;
      let t = 0.60 - 0.42 * (lx / hw);
      t += 0.22 * Math.exp(-Math.pow((lx + hw * 0.45) / 1.3, 2));
      if (Math.abs(ly - 27.5) < 1.1 || Math.abs(ly - 34.5) < 1.0) t -= 0.24;
      if (Math.abs(ly - 29) < 0.8 || Math.abs(ly - 36) < 0.8) t += 0.14;
      return rampPick(BRONZE, clamp01(t), x, y, 0.32);
    });
  }, INK_WARM);
  // 柄尾环（中空）
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const d = Math.hypot(lx, ly - 45.5);
      if (d > 6.4 || d < 2.9) return null;
      return rampPick(PAL.gold, clamp01(0.62 - 0.38 * (lx / 6.4) - 0.34 * ((ly - 45.5) / 6.4) + 0.2 * Math.exp(-Math.pow((lx + 2.4) / 1.2, 2))), x, y, 0.3);
    });
  }, INK_WARM);
  // 红穗
  const [tx, ty] = xf.toWorld(0, 47.2);
  tassel(L, { x: tx, y: ty, len: 10, spread: 6, count: 4, sway: 2.8, phase: p, ramp: PAL.red });

  // 古铜镜框：回纹、乳钉、铜绿锈斑
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const dx = lx - DCX, dy = ly - DCY;
      const rr = Math.hypot(dx, dy);
      if (rr > RO || rr < RI) return null;
      let t = 0.56 - 0.34 * (dx / RO) - 0.38 * (dy / RO);
      if (rr > RO - 2.2) t += (dy < 8 && dx < 14) ? 0.30 : 0.08;
      if (rr < RI + 2.6) t += dy > 0 ? 0.24 : -0.06;
      const mid = (RO + RI) / 2;
      if (Math.abs(rr - mid - 2.6) < 0.7) t -= 0.26;
      // 回纹缺口
      const ang = Math.atan2(dy, dx);
      if (rr > mid + 3.6 && rr < RO - 2.4) {
        const seg = Math.floor(((ang + Math.PI) / TAU) * 24);
        if (seg % 2 === 0) t -= 0.22;
        if (seg % 4 === 1 && rr < mid + 6.5) t += 0.12;
      }
      // 铜绿锈斑
      const pat = Math.sin(dx * 0.75 + dy * 0.35 + 1.7) + Math.sin(dy * 0.9 - dx * 0.28);
      if (pat > 1.25 && rr > RI + 4 && rr < RO - 3) t -= 0.24;
      // 八颗鎏金乳钉
      for (let k = 0; k < 8; k++) {
        const a = (k * TAU) / 8 + 0.39;
        const sx = mid * Math.cos(a), sy = mid * Math.sin(a);
        const d = Math.hypot(dx - sx, dy - sy);
        if (d < 3.0) {
          const ht = clamp01(0.74 - 0.36 * ((dx - sx) / 3) - 0.38 * ((dy - sy) / 3) + 0.08 * hp(p, 1, 0.2 + k * 0.12));
          return rampPick(PAL.gold, ht, x, y, 0.3);
        }
      }
      return rampPick(BRONZE, clamp01(t), x, y, 0.42);
    });
  }, INK_WARM);

  // 镜框顶部如意云纹钮 + 底部瑞兽云首（背纹/镜钮意象）
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const top = inEllipse(lx, ly, 0, -40.6, 8.4, 3.4) || inEllipse(lx, ly, -7.2, -39.2, 3.8, 2.9) || inEllipse(lx, ly, 7.2, -39.2, 3.8, 2.9) || inEllipse(lx, ly, 0, -37.8, 2.8, 2.4);
      const bot = inEllipse(lx, ly, 0, 27.6, 9.4, 5.6) || inEllipse(lx, ly, -6.4, 28.8, 4.2, 3.2) || inEllipse(lx, ly, 6.4, 28.8, 4.2, 3.2);
      if (!top && !bot) return null;
      let gt = 0.68 - 0.36 * (lx / 10) - 0.36 * ((ly - (top ? -40 : 28)) / 6) + 0.08 * hp(p, 1, 0.35);
      if (top) {
        if (Math.abs(lx) < 1.3 || (Math.abs(lx) > 4.2 && Math.abs(lx) < 5.6) || Math.abs(ly + 41.8) < 1.0) gt -= 0.26;
      } else {
        if (Math.abs(lx) < 1.2 || (Math.abs(lx) > 3.6 && Math.abs(lx) < 5.0) || Math.abs(ly - 29.2) < 1.0) gt -= 0.26;
      }
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.3);
    });
  }, INK_WARM);

  // 冷蓝镜面：旋转雾卷 + 寒光扫带
  const glintU = 17 * hp(p, 1, 0.08);
  const a0 = TAU * p * 2;
  const GLASS = ['#0c1c30', '#122b48', '#1b4164', '#275d85', '#3a7ea5', '#5aa4c4', '#88c9de', '#bdeaf5', '#eefcff', '#ffffff'];
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const dx = lx - DCX, dy = ly - DCY;
      const rr = Math.hypot(dx, dy);
      if (rr > RI) return null;
      let t = 0.54 - 0.10 * (dx / RI) + 0.20 * (dy / RI);
      const spiral = spiralHit(lx, ly, DCX, DCY, 3, RI - 3, 1.6, a0, 1, 3.4)
        || spiralHit(lx, ly, DCX, DCY, 4, RI - 5, 1.4, a0 + Math.PI, -1, 2.8);
      if (spiral) t += 0.26;
      const band = dx * 0.62 + dy * 0.78;
      const gd = Math.abs(band - glintU);
      if (gd < 6.5) t += 0.42 * Math.pow(1 - gd / 6.5, 1.6);
      // 镜面泛金的水光涟漪（缓缓反向旋转，金/水二光并现）
      if (spiralHit(lx, ly, DCX, DCY, 7.5, RI - 5.5, 0.85, a0 + 1.2, -1, 1.3)) {
        return rampPick(PAL.gold, clamp01(0.68 - 0.16 * (dx / RI) + 0.25 * hp(p, 1, 0.3)), x, y, 0.3);
      }
      if (rr > RI - 3.4) t += (dy > 0 || dx < 0) ? 0.20 : -0.14;
      if (rr > RI - 1.2) return rampPick(PAL.steel, 0.85, x, y, 0.2);
      return rampPick(GLASS, clamp01(t), x, y, 0.4);
    });
  }, '#0b1620');

  // 镜面寒光星芒
  const [gx, gy] = xf.toWorld(DCX + 0.62 * glintU, DCY + 0.78 * glintU);
  spark(L, gx, gy, 6, '#dff3ff', '#ffffff', 0.95);
  spark(L, gx, gy, 3, '#9fc8ff', '#ffffff', 0.85);
  // 镜框上旋转的冷光点
  for (let k = 0; k < 2; k++) {
    const a = TAU * p + 0.7 + k * Math.PI;
    const [fx, fy] = xf.toWorld(DCX + 31.5 * Math.cos(a), DCY + 31.5 * Math.sin(a));
    spark(L, fx, fy, 2, '#dff3ff', '#ffffff', 0.85);
  }
  // 绕镜冷灵屑
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.4;
    const px = 64 + 50 * Math.cos(a), py = 54 + bob + 43 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2, '#bdeaf5', '#ffffff', 0.85);
    else mote(L, px, py, 1, '#dff3ff', '#9fc8ff', 0.24);
  }
  return L;
}, {
  palette: '古铜（带铜绿锈斑）+ 鎏金乳钉回纹/如意云纹钮、冷蓝镜面泛金水光、朱红流苏',
  motion: '绕柄端轻摆 ±4.3°、悬浮 ±1.6px；镜面雾卷与金色水纹反向旋转、寒光带左右扫掠；两颗冷光点绕镜框旋转，红穗摇动。',
});

// ---------- 07 紫金铃（三只） ----------
// 必须三只：左（火）/ 中（烟）/ 右（沙），紫金铃身 + 金箍金口 + 金祥云纹；三铃各自绕吊环摆动。
item('zijin-ling', '紫金铃', (f) => {
  const p = f / FRAMES;
  const bob = 1.4 * hp(p, 1, 0.15);
  const L = makeLayer();
  halo(L, 64, 58 + bob, 52, 50, '#b98cff', 0.18, 1.6);
  halo(L, 64, 58 + bob, 44, 44, '#ffd76b', 0.08, 1.8);

  const specs = [
    { bx: 27, by: 68, sc: 0.86, swing: 0.07 * hp(p, 1, 0.02), idx: 0 },   // 左：火（拳头大）
    { bx: 64, by: 51, sc: 1.02, swing: 0.055 * hp(p, 1, 0.42), idx: 1 },  // 中：烟（茶锺大）
    { bx: 101, by: 68, sc: 0.86, swing: 0.07 * hp(p, 1, 0.74), idx: 2 },  // 右：沙（拳头大）
  ];
  for (const s of specs) {
    s.xf = makeXf({ x: s.bx, y: s.by + bob - 21, rot: s.swing, ox: 0, oy: -21, scale: s.sc });
    s.loop = s.xf.toWorld(0, -20.5);
  }
  // 三根红丝绳（原文三铃以红绳相连；先画，末端没入吊环）
  const cordColor = ({ lat, lx, ly }) => rampPick(PAL.red, clamp01(0.66 - 0.36 * lat + 0.14 * Math.sin((lx + ly) * 1.2)), Math.round(lx), Math.round(ly), 0.3);
  for (const s of specs) {
    const start = [64, 21 + bob];
    const end = s.loop;
    let pts;
    if (s.idx === 1) pts = [start, [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2 + 1.5], end];
    else {
      const dir = s.idx === 0 ? -1 : 1;
      pts = [start, [64 + dir * 10, 25 + bob], [end[0] - dir * 9, end[1] - 13], end];
    }
    const inkP = { radius: 2.3, sub: 10, bbox: [4, 4, 123, 123], colorFn: () => INK_WARM };
    const goldP = { radius: 1.4, sub: 10, bbox: [4, 4, 123, 123], colorFn: cordColor };
    tube(L, WORLD, pts.map((q) => [q[0], q[1] - 0.7]), inkP);
    tube(L, WORLD, pts.map((q) => [q[0], q[1] - 0.7]), goldP);
  }

  // 单只紫金铃
  const drawBell = (s) => {
    const xf = s.xf;
    // 钟体（紫金钟身 + 金箍 + 金云纹）
    part(L, (P) => {
      fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
        const hw = 4.6 + 10.2 * smooth((ly + 16) / 24);
        const bottom = 10.2 - 1.6 * Math.pow(lx / 15.2, 2);
        const inBody = (ly >= -16 && ly <= 8.4 && Math.abs(lx) <= hw) || (ly > 8.4 && ly <= bottom && Math.abs(lx) <= 15.2);
        if (!inBody) return null;
        if (ly >= 4.6) {
          if (ly > bottom - 1.7) return rampPick(PAL.darkGold, clamp01(0.34 - 0.22 * (lx / 15.2)), x, y, 0.25);
          let gt = 0.64 - 0.36 * (lx / 15.2) - 0.24 * ((ly - 4.6) / 5.8) + 0.07 * hp(p, 1, 0.15 + s.idx * 0.2);
          if (Math.abs(Math.abs(lx) - 4.2) < 1.0 && Math.abs(ly - 7.2) < 1.5) gt -= 0.24;
          return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
        }
        if (ly < -11.4) {
          let gt = 0.62 - 0.36 * (lx / 11) + 0.06 * hp(p, 1, 0.3 + s.idx * 0.2);
          if (Math.abs(Math.abs(lx) - 3.0) < 0.8 && ly > -14.6 && ly < -12.4) gt -= 0.24;
          return rampPick(PAL.gold, clamp01(gt), x, y, 0.3);
        }
        let t = 0.56 - 0.36 * (lx / 14) - 0.30 * ((ly - 2) / 16);
        t += 0.30 * Math.exp(-Math.pow((lx + 6.2) / 2.0, 2)) * (ly < 4 ? 1 : 0.3);
        if (spiralHit(lx, ly, -4.4, 0.4, 1.2, 5.0, 1.15, 0.4, 1, 1.2) || spiralHit(lx, ly, 5.4, 1.6, 1.1, 4.4, 1.1, 2.6, -1, 1.1)) {
          const gt = 0.68 - 0.30 * (lx / 14) - 0.28 * ((ly - 1) / 12) + 0.10 * hp(p, 1, 0.25 + s.idx * 0.2);
          return rampPick(PAL.gold, clamp01(gt), x, y, 0.3);
        }
        return rampPick(PAL.purple, clamp01(t), x, y, 0.46);
      });
    }, INK_WARM);
    // 吊环
    part(L, (P) => {
      fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
        const d = Math.hypot(lx, ly + 20.5);
        if (d > 4.8 || d < 2.0) return null;
        return rampPick(PAL.gold, clamp01(0.64 - 0.36 * (lx / 4.8) - 0.34 * ((ly + 20.5) / 4.8)), x, y, 0.3);
      });
    }, INK_WARM);
    // 钟口暗腔
    part(L, (P) => {
      fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
        if (!inEllipse(lx, ly, 0, 8.9, 13.6, 2.4)) return null;
        return rampPick(['#140a20', '#1f0f30', '#2c1543'], clamp01(0.5 - 0.4 * (ly - 8.9) / 2.4), x, y, 0.3);
      });
    }, INK_WARM);
    // 金铃舌
    part(L, (P) => {
      fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
        const dx = lx, dy = ly - 12.2;
        if (dx * dx + dy * dy > 3.0 * 3.0) return null;
        return rampPick(PAL.gold, ballLight(dx, dy, 0, 0, 3.0, 3.0), x, y, 0.3);
      });
    }, INK_WARM);
  };
  for (const s of specs) drawBell(s);

  // 顶部金如意结 + 红宝珠
  part(L, (P) => {
    fillWorld(P, 44, 4, 84, 34, (x, y) => {
      const yy = y - bob;
      const m = inEllipse(x, yy, 64, 17, 6.6, 6.2) || inEllipse(x, yy, 54.5, 19.5, 7.6, 4.8) || inEllipse(x, yy, 73.5, 19.5, 7.6, 4.8)
        || inEllipse(x, yy, 64, 11.5, 3.4, 3.4) || inEllipse(x, yy, 49, 16.5, 3.2, 3.2) || inEllipse(x, yy, 79, 16.5, 3.2, 3.2);
      if (!m) return null;
      let t = 0.62 - 0.36 * ((x - 64) / 20) - 0.34 * ((yy - 17) / 11);
      if (spiralHit(x - 64, yy - 18, -9, 0, 1.2, 4.2, 1.1, 0.2, 1, 1.1) || spiralHit(x - 64, yy - 18, 9, 0, 1.2, 4.2, 1.1, 2.4, -1, 1.1)) t -= 0.24;
      return rampPick(PAL.gold, clamp01(t), x, y, 0.32);
    });
  }, INK_WARM);
  part(L, (P) => {
    fillWorld(P, 58, 8, 70, 24, (x, y) => {
      const dx = x - 64, dy = y - (17 + bob);
      if (dx * dx + dy * dy > 3.3 * 3.3) return null;
      return rampPick(PAL.red, ballLight(dx, dy, 0, 0, 3.3, 3.3), x, y, 0.3);
    });
  }, INK_WARM);

  // 左铃：火焰（三簇火舌自铃下升起）
  flame(L, 17 + 1.5 * hp(p, 1, 0.2), 97 + bob * 0.4, 9, 19, p, PAL.fire, 0.3);
  flame(L, 26 + 1.0 * hp(p, 1, 0.55), 101 + bob * 0.4, 10, 18, p, PAL.fire, 0.9);
  flame(L, 35 + 1.2 * hp(p, 1, 0.8), 99 + bob * 0.4, 7, 13, p, PAL.fire, 1.5);
  // 火舌内芯（亮黄）
  flame(L, 17 + 1.0 * hp(p, 1, 0.25), 95 + bob * 0.4, 4.4, 11, p, ['#e35e14', '#ffab3e', '#ffe27a', '#fff8d2'], 0.4);
  flame(L, 26, 99 + bob * 0.4, 4.8, 10, p, ['#e35e14', '#ffab3e', '#ffe27a', '#fff8d2'], 0.95);
  for (let k = 0; k < 3; k++) {
    const age = fract(p + k / 3);
    const ex = 15 + k * 7 + 5 * Math.sin(age * 3.3 + k * 2);
    const ey = 83 - 26 * age + bob * 0.4;
    if (age < 0.82) {
      put(L, ex, ey, k === 0 ? '#ffd76b' : '#ffab3e', 0.95);
      put(L, ex, ey + 1, '#e35e14', 0.8);
    }
  }
  // 中铃：烟雾（四团烟自铃下升起、旋转）
  const SMOKE = ['#4b4160', '#665a7c', '#83759a', '#a293b6', '#c0b1cf', '#dccfe6', '#f4ecfa'];
  for (let k = 0; k < 4; k++) {
    const age = fract(p + k / 4);
    const px = 64 + 11 * Math.sin(age * 4.2 + k * 2.2) * (0.5 + 0.5 * age);
    const py = 69 - 27 * age + bob * 0.5;
    const rr = 2.8 + 4.6 * age;
    const alpha = Math.sin(Math.PI * Math.min(1, age * 1.08)) * 0.88;
    if (alpha <= 0.04) continue;
    fillWorld(L, px - rr - 2, py - rr - 2, px + rr + 2, py + rr + 2, (x, y) => {
      const d = Math.hypot(x - px, (y - py) * 1.15);
      const edge = rr * (0.62 + 0.38 * bayer(x, y));
      if (d > edge) return null;
      const c = rgbOf(rampPick(SMOKE, clamp01(0.70 - 0.32 * ((x - px) / rr) - 0.38 * ((y - py) / rr)), x, y, 0.35));
      return [c[0], c[1], c[2], Math.round(255 * alpha)];
    });
  }
  // 右铃：飞沙（金砂绕右下旋舞 + 散落颗粒）
  for (let k = 0; k < 11; k++) {
    const a = TAU * (p + k / 11) + 0.3;
    const rr = 0.5 + 0.5 * ((k % 3) / 2);
    const px = 101 + 13 * rr * Math.cos(a);
    const py = 86 + bob * 0.5 + 10 * rr * Math.sin(a) + 1.5 * hp(p, 2, k * 0.17);
    if (k % 3 === 0) spark(L, px, py, 2, AURA.sand, '#fffbe4', 0.95);
    else {
      put(L, px, py, '#ffe08a', 0.95);
      put(L, px + 1, py + 1, '#c98a2c', 0.85);
      if (k % 2) put(L, px - 1, py, '#fff3b0', 0.8);
    }
  }
  // 铃口洒落的几粒金砂
  for (let k = 0; k < 3; k++) {
    const age = fract(p + k / 3);
    const px = 97 + k * 4 + 3 * Math.sin(age * 3.2 + k);
    const py = 80 + 13 * age;
    put(L, px, py, '#ffd76b', 0.92 * (1 - age * 0.55));
    put(L, px, py + 1, '#c98a2c', 0.85 * (1 - age * 0.55));
  }
  // 金口流光星芒（三铃各一，轮转）
  for (let k = 0; k < 3; k++) {
    const s = specs[k];
    const bright = 0.5 + 0.5 * Math.cos(TAU * (p - k / 3));
    if (bright < 0.45) continue;
    const [gx, gy] = s.xf.toWorld(-7.5 + k * 1.5, 5.8);
    spark(L, gx, gy, 2 + (bright > 0.8 ? 1 : 0), '#fff3b0', '#ffffff', 0.9);
  }
  // 紫金灵屑
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.9;
    const px = 64 + 51 * Math.cos(a), py = 56 + bob + 43 * Math.sin(a);
    if (k % 2 === 0) mote(L, px, py, 1, '#f0ddff', AURA.purple, 0.28);
    else spark(L, px, py, 1, '#ffe08a', '#ffffff', 0.85);
  }
  return L;
}, {
  palette: '紫金铃身 + 鎏金口/顶箍/祥云纹 + 红丝绳；中铃（茶锺大）大于两侧（拳头大）；左火（橙红）、中烟（灰紫）、右沙（金砂）',
  motion: '三铃各自绕吊环摆动（左/右 ±4.0°、中 ±3.2°）；火焰逐帧摇曳、烟团上旋、金砂绕右铃公转；金口星芒轮转，整体悬浮。',
});

// ---------- 08 人种袋 ----------
// 米白旧布袋 + 暗红锦缎圆补 + 金绳束口；袋口翻边内是旋转吸力漩涡，金紫灵粒被吸入，红穗摇动。
item('renzhong-dai', '人种袋', (f) => {
  const p = f / FRAMES;
  const bob = 1.8 * hp(p, 1, 0.2);
  const rot = 0.035 * hp(p, 1, 0.05);
  const xf = makeXf({ x: 64, y: 65 + bob, rot });
  const L = makeLayer();
  halo(L, 64, 62 + bob, 54, 51, '#b98cff', 0.20, 1.6);
  halo(L, 64, 62 + bob, 47, 45, '#ffd76b', 0.08, 1.8);

  const CLOTH = ['#2b251d', '#463b2e', '#655542', '#877257', '#a89170', '#c9b48d', '#e4d3ad', '#f6ebcd', '#fffbea'];
  const bagMask = (lx, ly) => inEllipse(lx, ly, 0, 20, 33, 28) || inEllipse(lx, ly, 0, -6, 25, 20) || (ly >= -28 && ly <= -8 && Math.abs(lx) <= 16 + 6 * smooth((ly + 28) / 20));
  // 袋身
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      if (!bagMask(lx, ly)) return null;
      let t = 0.55 - 0.26 * (lx / 33) - 0.22 * ((ly - 8) / 38);
      const f1 = Math.exp(-Math.pow((lx + 15 + 4 * Math.sin(ly * 0.17 + 0.5)) / 3.4, 2));
      const f2 = Math.exp(-Math.pow((lx - 17 + 3.5 * Math.sin(ly * 0.19 + 1.2)) / 3.2, 2));
      const f3 = Math.exp(-Math.pow((lx - 2 + 3 * Math.sin(ly * 0.15 + 2.4)) / 2.8, 2));
      t -= 0.12 * f1 + 0.10 * f2 + 0.06 * f3;
      t -= 0.12 * smooth((ly - 30) / 18);
      t += 0.10 * Math.exp(-Math.pow((lx + 22) / 7, 2)) * smooth((ly + 6) / 24);
      t += 0.035 * Math.sin(lx * 2.1 + ly * 1.3);
      return rampPick(CLOTH, clamp01(t), x, y, 0.56);
    });
  }, INK_WARM);

  // 旧白布上的两块粗布补丁（暗红 + 灰蓝）与米白粗针脚；磨损旧袋，不做华丽锦囊
  const BLUEPATCH = ['#243a40', '#34525a', '#496c73', '#64888c', '#86a7a6', '#b0c8c2', '#d5e2da'];
  fillXf(L, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
    if (!bagMask(lx, ly)) return null;
    // 补丁 A：暗红粗布（左腹），微斜
    {
      const dx = lx + 10, dy = ly - 26;
      const c = Math.cos(-0.16), s = Math.sin(-0.16);
      const ux = dx * c - dy * s, uy = dx * s + dy * c;
      if (Math.abs(ux) <= 9.4 && Math.abs(uy) <= 7.6) {
        if (Math.abs(ux) > 8.1 || Math.abs(uy) > 6.3) {
          const along = Math.abs(ux) > 8.1 ? uy : ux;
          if (Math.abs(((along + 40) % 4)) < 2.1) return rampPick(PAL.cream, 0.72, x, y, 0.2);
          return null;
        }
        if (Math.abs(ux) < 3.6 && Math.abs(uy) < 2.8 && (Math.abs(ux - uy) < 0.7 || Math.abs(ux + uy) < 0.7)) return '#d9c8a2';
        let t = 0.56 - 0.26 * (ux / 9) - 0.24 * (uy / 7);
        t += 0.04 * Math.sin((ux + uy) * 1.7);
        return rampPick(PAL.redDeep, clamp01(t), x, y, 0.42);
      }
    }
    // 补丁 B：灰蓝旧布（右肩），微斜
    {
      const dx = lx - 13, dy = ly - 5;
      const c = Math.cos(0.3), s = Math.sin(0.3);
      const ux = dx * c - dy * s, uy = dx * s + dy * c;
      if (Math.abs(ux) <= 6.6 && Math.abs(uy) <= 6.0) {
        if (Math.abs(ux) > 5.5 || Math.abs(uy) > 4.9) {
          const along = Math.abs(ux) > 5.5 ? uy : ux;
          if (Math.abs(((along + 40) % 3.6)) < 1.9) return rampPick(PAL.cream, 0.62, x, y, 0.2);
          return null;
        }
        const t = 0.56 - 0.25 * (ux / 6.6) - 0.22 * (uy / 6);
        return rampPick(BLUEPATCH, clamp01(t), x, y, 0.42);
      }
    }
    return null;
  });

  // 金绳束口（沿袋颈弧线）
  fillXf(L, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
    if (!bagMask(lx, ly)) return null;
    const cy = -17.2 + 0.004 * lx * lx;
    const d = Math.abs(ly - cy);
    if (d > 2.0 || Math.abs(lx) > 25) return null;
    const braid = Math.sin(lx * 1.55 + ly * 1.0) * 0.5 + 0.5;
    let t = 0.62 - 0.32 * (lx / 25) - 0.16 * (d / 2) + 0.1 * braid + 0.06 * hp(p, 1, 0.15);
    if (d > 1.5) t -= 0.2;
    return rampPick(PAL.gold, clamp01(t), x, y, 0.32);
  });

  // 束口红穗（右侧，两束）
  const [ax, ay] = xf.toWorld(24, -15.5);
  part(L, (P) => {
    fillWorld(P, ax - 8, ay - 8, ax + 16, ay + 12, (x, y) => {
      const d = Math.hypot(x - ax, y - ay);
      if (d > 5.0 || d < 2.0) return null;
      return rampPick(PAL.gold, clamp01(0.62 - 0.34 * ((x - ax) / 5) - 0.34 * ((y - ay) / 5) + 0.2 * Math.exp(-Math.pow((x - ax + 1.5) / 0.9, 2))), x, y, 0.3);
    });
  }, INK_WARM);
  tassel(L, { x: ax + 1, y: ay + 5, len: 21, spread: 8, count: 4, sway: 3.6, phase: p, ramp: PAL.red });
  tassel(L, { x: ax + 7, y: ay + 7, len: 15, spread: 6, count: 3, sway: 3.2, phase: p + 0.16, ramp: PAL.gold });

  // 袋口翻边（暗红布 + 金线滚边）
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      const eo = Math.pow(lx / 24.5, 2) + Math.pow((ly + 32.5) / 12.6, 2);
      const ei = Math.pow(lx / 19.8, 2) + Math.pow((ly + 32.5) / 9.8, 2);
      if (eo > 1 || ei < 1) return null;
      if (eo < 0.9) {
        const gt = 0.66 - 0.34 * (lx / 24.5) - 0.28 * ((ly + 32.5) / 12.6) + 0.07 * hp(p, 1, 0.3);
        return rampPick(PAL.gold, clamp01(gt), x, y, 0.3);
      }
      // 外层旧白布卷边 + 内层暗红衬里
      if (eo > 0.952) {
        const ct = 0.62 - 0.28 * (lx / 24.5) - 0.34 * ((ly + 32.5) / 12.6) - 0.10 * ((eo - 0.952) / 0.048);
        return rampPick(CLOTH, clamp01(ct), x, y, 0.42);
      }
      let t = 0.56 - 0.26 * (lx / 24.5) - 0.32 * ((ly + 32.5) / 12.6);
      if (eo > 0.90 && eo < 0.925) t += 0.18; // 布边高光
      return rampPick(PAL.redDeep, clamp01(t), x, y, 0.45);
    });
  }, INK_WARM);

  // 袋口吸力漩涡（旋转紫金涡流）
  const vortexA = TAU * p * 2;
  const VORTEX = ['#100718', '#1f0e35', '#34195a', '#52268a', '#7439b5', '#9a56db', '#c07ff2', '#e2b5ff', '#fff3ff', '#ffffff'];
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 122, (lx, ly, x, y) => {
      const dx = lx / 19.8, dy = (ly + 32.5) / 9.8;
      const rr = Math.hypot(dx, dy);
      if (rr > 1) return null;
      const ang = Math.atan2(dy, dx);
      const arm = 0.5 + 0.5 * Math.cos(ang * 2 - rr * 7.0 - vortexA);
      let t = 0.14 + 0.60 * Math.pow(arm, 2.2) * (0.35 + 0.65 * rr) + 0.30 * Math.pow(1 - rr, 2.0);
      if (rr < 0.28) t += 0.35 * (1 - rr / 0.28);
      t -= 0.30 * smooth((rr - 0.82) / 0.18);
      return rampPick(VORTEX, clamp01(t), x, y, 0.4);
    });
  }, '#0c0714');
  // 吸力光晕 + 被吸入的灵粒
  halo(L, 64, 41 + bob, 29, 22, '#e2b5ff', 0.16, 1.8);
  for (let k = 0; k < 6; k++) {
    const age = fract(p + k / 6);
    const ang = k * 2.4 + age * 5.2;
    const rr = 1.02 - 0.9 * age;
    const [px, py] = xf.toWorld(19.8 * rr * Math.cos(ang), -32.5 + 9.8 * rr * Math.sin(ang));
    const fade = Math.sin(Math.PI * Math.min(1, age * 1.1 + 0.08));
    if (fade <= 0.08) continue;
    if (k % 2 === 0) {
      halo(L, px, py, 5.5, 5.5, '#e2b5ff', 0.34 * fade, 1.6);
      put(L, px, py, '#fff3ff', 0.95 * fade);
      put(L, px + 1, py, '#ffe38a', 0.9 * fade);
      put(L, px, py + 1, '#ffe38a', 0.9 * fade);
    } else {
      put(L, px, py, '#ffe38a', 0.95);
      put(L, px - 1, py, '#c07ff2', 0.85);
    }
  }
  // 袋口两侧吸力星芒
  spark(L, 64 - 21 + 2 * hp(p, 1, 0.2), 41 + bob, 2, '#e2b5ff', '#ffffff', 0.85);
  spark(L, 64 + 21 + 2 * hp(p, 1, 0.6), 41 + bob, 2, '#ffe38a', '#ffffff', 0.85);
  // 绕袋灵屑（金 / 紫金）
  for (let k = 0; k < 5; k++) {
    const a = TAU * (p + k / 5) + 0.5;
    const px = 64 + 51 * Math.cos(a), py = 62 + bob + 45 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2, '#ffe38a', '#ffffff', 0.9);
    else mote(L, px, py, 1, '#f0ddff', AURA.purple, 0.26);
  }
  // 袋口吸力流光（随漩涡明灭）
  const gi = 0.5 + 0.5 * hp(p, 1, 0.4);
  if (gi > 0.55) {
    const [gx, gy] = xf.toWorld(-24.5 + 2 * hp(p, 1, 0.2), -34);
    spark(L, gx, gy, 2, '#e2b5ff', '#ffffff', 0.88);
  }
  return L;
}, {
  palette: '米白旧粗布（暖褐阴影/褶皱磨损）+ 暗红粗布补丁 + 灰蓝补丁 + 米白针脚 + 金绳束口、紫金吸力漩涡、红/金穗',
  motion: '整袋悬浮 ±1.8px、轻摆 ±2.0°；袋口漩涡旋臂每循环转两圈、6 颗灵粒由外向内被吸入；红穗/金穗摇动，吸力星芒明灭。',
});

// ---------- 09 金铙 ----------
// 两片金铙上下合扣：下片为仰面金钵，上片为覆面金铙盖；开合间缝隙金光迸射、金环脉冲；红绸穿心、金面回纹云纹。
item('jinnao', '金铙', (f) => {
  const p = f / FRAMES;
  const bob = 1.8 * hp(p, 1, 0.1);
  const xf = makeXf({ x: 64, y: 64 + bob, rot: 0.02 * hp(p, 1, 0.25) });
  const L = makeLayer();
  halo(L, 64, 62 + bob, 53, 50, '#ffb347', 0.22, 1.6);
  halo(L, 64, 62 + bob, 46, 44, '#fff3b0', 0.10, 1.8);

  // 开合：lift 0（合扣）→ 14（张开）
  const lift = 7 + 7 * Math.cos(TAU * p);
  const open01 = lift / 14;
  const gapGlow = Math.pow(1 - open01, 1.4);
  const cyU = -14 - lift * 0.95;
  const cyL = 26;

  const GOLDP = ['#33200a', '#54340d', '#7a4d12', '#a56a19', '#cf8e25', '#efb63e', '#ffd76b', '#fff0a8', '#fffbe4'];

  // 缝隙金光（在两片之间）
  halo(L, 64, 64 + bob + 4, 37, 12, '#fff3b0', 0.30 + 0.45 * gapGlow, 1.4);

  // 下片：仰面金钵
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const e = Math.pow((lx - 0) / 41, 2) + Math.pow((ly - cyL) / 23, 2);
      if (e > 1) return null;
      const rr = Math.sqrt(e);
      const ang = Math.atan2(ly - cyL, lx);
      // 外沿 / 内钵
      if (rr > 0.83) {
        let gt = 0.66 - 0.34 * (lx / 41) - 0.30 * ((ly - cyL) / 23) + (rr > 0.95 ? 0.12 : 0);
        const seg = Math.floor(((ang + Math.PI) / TAU) * 28);
        if (seg % 2 === 0 && rr < 0.93 && rr > 0.85) gt -= 0.26;
        if (rr < 0.855) gt -= 0.18;
        return rampPick(GOLDP, clamp01(gt), x, y, 0.32);
      }
      // 内钵：受上片遮挡，整体偏暗，左上稍亮
      let t = 0.36 - 0.16 * (lx / 34) - 0.22 * ((ly - cyL) / 18);
      // 同心刻环
      if (Math.abs(rr - 0.62) < 0.028 || Math.abs(rr - 0.42) < 0.024) t -= 0.22;
      // 中心凸台
      const boss = Math.hypot(lx, ly - cyL + 1) / 9.0;
      if (boss < 1) {
        const bt = 0.62 - 0.34 * ((lx) / 9) - 0.34 * ((ly - cyL + 1) / 9) + 0.10 * gapGlow;
        if (spiralHit(lx, ly, 0, cyL - 1, 1.2, 5.6, 1.2, 0.4, 1, 1.3)) return rampPick(PAL.goldDeep, 0.9, x, y, 0.3);
        return rampPick(GOLDP, clamp01(bt), x, y, 0.32);
      }
      // 钵内云纹
      if (spiralHit(lx, ly, -19, cyL - 1, 1.4, 7.0, 1.15, 0.8, 1, 1.3) || spiralHit(lx, ly, 19, cyL - 1, 1.4, 7.0, 1.15, 2.2, -1, 1.3)) {
        return rampPick(PAL.goldDeep, clamp01(t + 0.32), x, y, 0.3);
      }
      // 上片投下的阴影
      t -= 0.18 * smooth((cyL - 8 - ly) / 10) * (1 - open01 * 0.5);
      return rampPick(GOLDP, clamp01(t), x, y, 0.45);
    });
  }, INK_WARM);

  // 缝隙亮光染在下片上表面
  fillXf(L, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
    if (Math.pow(lx / 36, 2) + Math.pow((ly - (cyL - 4)) / 9, 2) > 1) return null;
    const a = (0.10 + 0.38 * gapGlow) * (0.55 + 0.45 * bayer(x, y));
    return [255, 240, 170, Math.round(255 * a)];
  });

  // 上片：覆面金铙盖（金面回纹 + 云纹 + 中心凸钮）
  const a0 = TAU * p * 0.6;
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const e = Math.pow(lx / 39, 2) + Math.pow((ly - cyU) / 21, 2);
      if (e > 1) return null;
      const rr = Math.sqrt(e);
      const ang = Math.atan2(ly - cyU, lx);
      let t = 0.62 - 0.34 * (lx / 39) - 0.38 * ((ly - cyU) / 21);
      // 外沿回纹带
      if (rr > 0.84) {
        let gt = 0.68 - 0.36 * (lx / 39) - 0.34 * ((ly - cyU) / 21) + (rr > 0.95 ? 0.12 : 0) + 0.08 * gapGlow;
        const seg = Math.floor(((ang + Math.PI) / TAU) * 26);
        if (seg % 2 === 0 && rr > 0.865 && rr < 0.945) gt -= 0.28;
        if (rr < 0.855) gt -= 0.18;
        return rampPick(GOLDP, clamp01(gt), x, y, 0.32);
      }
      // 金面刻环
      if (Math.abs(rr - 0.70) < 0.028 || Math.abs(rr - 0.48) < 0.024) t -= 0.24;
      // 云纹双卷
      if (spiralHit(lx, ly, -17, cyU + 1, 1.6, 8.2, 1.25, 0.6 + a0, 1, 1.35) || spiralHit(lx, ly, 17, cyU + 1, 1.6, 8.2, 1.25, 2.7 - a0, -1, 1.35)
        || spiralHit(lx, ly, 0, cyU + 8.5, 1.3, 6.2, 1.1, 1.5, 1, 1.25)) {
        return rampPick(PAL.goldDeep, clamp01(t + 0.40), x, y, 0.3);
      }
      // 中心凸钮（分瓣金钮）
      const boss = Math.hypot(lx, ly - (cyU - 0.5)) / 8.6;
      if (boss < 1) {
        let bt = 0.66 - 0.36 * (lx / 8.6) - 0.40 * ((ly - cyU + 0.5) / 8.6);
        const seg = Math.floor((Math.atan2(ly - cyU + 0.5, lx) + Math.PI) / TAU * 8);
        if (seg % 2 === 0 && boss > 0.72) bt -= 0.22;
        if (boss < 0.28) bt += 0.2;
        return rampPick(GOLDP, clamp01(bt), x, y, 0.3);
      }
      // 光影：左上高光、下缘反光
      t += 0.12 * Math.exp(-Math.pow((lx + 18) / 9, 2)) * Math.exp(-Math.pow((ly - cyU + 4) / 7, 2));
      t += 0.16 * gapGlow * Math.pow(clamp01(1 - Math.hypot(lx / 39, (ly - cyU - 18) / 8)), 2);
      return rampPick(GOLDP, clamp01(t), x, y, 0.44);
    });
  }, INK_WARM);

  // 上片中心红绸结 + 两条飘带（随开合摆动）
  const [kx, ky] = xf.toWorld(0, cyU - 4);
  part(L, (P) => {
    fillWorld(P, kx - 8, ky - 8, kx + 8, ky + 8, (x, y) => {
      const d = Math.hypot(x - kx, y - ky);
      if (d > 4.7) return null;
      return rampPick(PAL.red, clamp01(0.68 - 0.38 * ((x - kx) / 4.7) - 0.38 * ((y - ky) / 4.7)), x, y, 0.3);
    });
  }, INK_WARM);
  const ribbonPhase = TAU * p;
  const ribbonA = [[kx + 2, ky + 2], [kx + 12, ky + 6 + 2 * Math.sin(ribbonPhase)], [kx + 20, ky + 16 + 3 * Math.sin(ribbonPhase + 0.6)], [kx + 25, ky + 24 + 4 * Math.sin(ribbonPhase + 1.1)]];
  const ribbonB = [[kx - 1, ky + 2], [kx - 5, ky + 9 + 1.5 * Math.sin(ribbonPhase + 1.8)], [kx - 2, ky + 16 + 2.5 * Math.sin(ribbonPhase + 2.3)], [kx + 6, ky + 22 + 3.0 * Math.sin(ribbonPhase + 2.9)]];
  for (const [pts, rr0] of [[ribbonA, PAL.red], [ribbonB, PAL.redDeep]]) {
    tube(L, WORLD, pts, { radius: 2.05, sub: 10, bbox: [4, 4, 123, 123], colorFn: () => INK_WARM });
    tube(L, WORLD, pts, {
      radius: 1.35, sub: 10, bbox: [4, 4, 123, 123],
      colorFn: ({ u, lat, lx, ly }) => rampPick(rr0, clamp01(0.62 - 0.28 * lat - 0.18 * u + 0.1 * Math.sin(u * 9 + p * TAU)), Math.round(lx), Math.round(ly), 0.32),
    });
  }
  // 合扣时的金环冲击波（clap 在 p=0.5 附近）
  const age = ((f - 4 + FRAMES) % FRAMES) / FRAMES;
  if (age < 0.46) {
    const k = age / 0.46;
    const rxp = 34 + 16 * k, ryp = 11 + 6.5 * k;
    fillWorld(L, 64 - rxp - 2, 64 + bob + 8 - ryp - 2, 64 + rxp + 2, 64 + bob + 8 + ryp + 2, (x, y) => {
      const dx = (x - 64) / rxp, dy = (y - (64 + bob + 8)) / ryp;
      const d = Math.hypot(dx, dy);
      if (Math.abs(d - 1) > 0.08) return null;
      // 不透明金环（抖动），避免半透明金在深底上发灰发绿
      const bright = clamp01(0.92 - 0.52 * k + (bayer(x, y) - 0.4) * 0.22);
      if (d > 1) return rampPick(PAL.goldDeep, bright, x, y, 0.3);
      return rampPick(PAL.gold, bright, x, y, 0.3);
    });
  }
  // 开合星芒（合扣瞬间最亮）
  const [sx, sy] = xf.toWorld(0, 3);
  spark(L, sx, sy, 4 + Math.round(2 * gapGlow), '#fff3b0', '#ffffff', 0.6 + 0.35 * gapGlow);
  spark(L, 64 - 34, 64 + bob + 8, 2, '#fff0a8', '#ffffff', 0.5 + 0.4 * gapGlow);
  spark(L, 64 + 34, 64 + bob + 8, 2, '#fff0a8', '#ffffff', 0.5 + 0.4 * gapGlow);
  // 金屑绕铙
  for (let k = 0; k < 5; k++) {
    const a = TAU * (p + k / 5) + 0.35;
    const px = 64 + 51 * Math.cos(a), py = 63 + bob + 46 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2, '#fff0a8', '#ffffff', 0.9);
    else mote(L, px, py, 1, '#ffe38a', AURA.gold, 0.26);
  }
  return L;
}, {
  palette: '鎏金（深金暗部/金白高光）、金面回纹云纹、红绸结与飘带',
  motion: '上片随呼吸开合 0–14px（p=0.5 合扣），缝隙金光随开合明灭；合扣后金环冲击波扩散，红绸飘带摆动，5 颗金屑公转。',
});

// ---------- 10 七星剑 ----------
// 古朴长剑：冰冷青钢剑身嵌北斗七星连珠纹，暗金云纹剑格（青玉宝石），深青缠柄，朱红剑穗；悬浮轻摆，七星依次明灭。
item('qixing-jian', '七星剑', (f) => {
  const p = f / FRAMES;
  const bob = 1.6 * hp(p, 1, 0.12);
  const A = -0.84 + 0.032 * hp(p, 1, 0.05);
  const xf = makeXf({ x: 64, y: 64 + bob, rot: A });
  const L = makeLayer();
  halo(L, 64, 60 + bob, 52, 51, '#9fd8ff', 0.17, 1.6);
  halo(L, 64, 60 + bob, 45, 45, '#ffe9a6', 0.08, 1.8);
  const BLADE = ['#163048', '#274a66', '#3d6582', '#5c89a4', '#85afc6', '#b3d4e2', '#dff2f8', '#ffffff'];
  const GRIP = ['#0b1e2a', '#123040', '#1c4658', '#286277', '#3a8197', '#5aa6b8', '#8fcbd6'];

  // 朱红剑穗（先画，被剑首压住）
  const [tx, ty] = xf.toWorld(-38, 0);
  tassel(L, { x: tx, y: ty, len: 21, spread: 9, count: 5, sway: 3.6, phase: p, ramp: PAL.red });

  // 深青缠柄 + 金丝斜缠
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (lx < -29 || lx > 1) return null;
      const hw = 5.4 + 0.6 * smooth((lx + 29) / 8);
      if (Math.abs(ly) > hw) return null;
      let t = 0.56 - 0.38 * (ly / hw);
      t += 0.22 * Math.exp(-Math.pow((ly + hw * 0.45) / 1.2, 2));
      const wrap = Math.abs((((lx + ly * 1.1) % 7) + 7) % 7 - 3.5);
      if (wrap < 0.95) return rampPick(PAL.goldDeep, clamp01(0.64 - 0.30 * (ly / hw) + 0.06 * hp(p, 1, 0.2)), x, y, 0.3);
      if (wrap < 1.7) t -= 0.10;
      return rampPick(GRIP, clamp01(t), x, y, 0.42);
    });
  }, INK_WARM);

  // 暗金如意剑首
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const m = inEllipse(lx, ly, -35, 0, 8.6, 7.4) || inEllipse(lx, ly, -43.5, 0, 4.8, 4.4) || inEllipse(lx, ly, -34, 0, 4.6, 3.0);
      if (!m) return null;
      let t = 0.64 - 0.36 * ((lx + 36) / 9) - 0.40 * (ly / 8) + 0.08 * hp(p, 1, 0.3);
      if (spiralHit(lx, ly, -35, 0, 1.2, 5.4, 1.1, 0.5, 1, 1.2)) t -= 0.24;
      return rampPick(PAL.goldDeep, clamp01(t), x, y, 0.32);
    });
  }, INK_WARM);

  // 剑身：青钢双刃，中脊分明
  const bladeHW = (u) => {
    if (u < 5 || u > 69) return 0;
    if (u < 9) return 7.8 + 1.4 * smooth((u - 5) / 4);
    return 9.4 * Math.pow(clamp01(1 - (u - 9) / 60), 0.58);
  };
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const hw = bladeHW(lx);
      if (hw <= 0 || Math.abs(ly) > hw) return null;
      let t = 0.60 - 0.42 * (ly / hw);
      if (ly < 0) t += 0.10;
      t += 0.10 * (1 - (lx - 9) / 60);
      if (Math.abs(ly) < 1.1) t -= 0.22;
      if (Math.abs(ly + 1.5) < 0.8) t += 0.16;
      if (Math.abs(ly) > hw - 1.3) t += ly < 0 ? 0.30 : 0.12;
      if (hw < 2.2) t += 0.15;
      if (ly < -(hw - 1.2) && lx > 20) return rampPick(PAL.silver, clamp01(0.72 + 0.2 * hp(p, 1, 0.2)), x, y, 0.25);
      return rampPick(BLADE, clamp01(t), x, y, 0.4);
    });
  }, '#0a1620');

  // 北斗七星连珠纹（剑身嵌星 + 连线，依次明灭）
  const STARS = [[13.5, -2.6], [20.5, 2.0], [27.5, -1.0], [35, 3.1], [43.5, -3.0], [51, 2.6], [58, -2.2]];
  fillXf(L, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
    for (let k = 0; k < STARS.length - 1; k++) {
      const a = STARS[k], b = STARS[k + 1];
      if (distSeg(lx, ly, a[0], a[1], b[0], b[1]).d < 0.58) return '#9fe8ff';
    }
    for (let k = 0; k < STARS.length; k++) {
      const [su, sv] = STARS[k];
      const d = Math.hypot(lx - su, ly - sv);
      const tw = 0.68 + 0.32 * Math.pow(0.5 + 0.5 * Math.cos(TAU * (p * 2 - k / 7)), 2);
      if (d < 1.45) return tw > 0.86 ? '#ffffff' : '#fff3b0';
      if (d < 2.35) return tw > 0.82 ? '#ffe38a' : '#e8b84b';
      if (d < 3.15 && tw > 0.9) return '#fff0a8';
      if (d < 3.6 && ((Math.round(lx + ly) & 1) === 0)) return '#9fc8ff';
    }
    return null;
  });

  // 暗金云纹剑格 + 青玉宝石
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const m = inEllipse(lx, ly, 3, 0, 5.4, 16.5) || inEllipse(lx, ly, 6.5, -14, 5.4, 5.4) || inEllipse(lx, ly, 6.5, 14, 5.4, 5.4) || inEllipse(lx, ly, 5.0, 0, 4.8, 5.2);
      if (!m) return null;
      if (inEllipse(lx, ly, 4.6, 0, 3.4, 3.8)) {
        if (inEllipse(lx, ly, 4.0, -0.8, 1.3, 1.5)) return '#f0fff6';
        return rampPick(PAL.jade, clamp01(0.72 - 0.38 * ((lx - 4.6) / 3.4) - 0.36 * (ly / 3.8)), x, y, 0.3);
      }
      let t = 0.64 - 0.36 * (lx / 8) - 0.40 * (ly / 17) + 0.08 * hp(p, 1, 0.4);
      if (Math.abs(ly) < 1.2) t -= 0.25;
      if (spiralHit(lx, ly, 6.2, -13.5, 1.0, 4.2, 1.0, 0.4, 1, 1.15) || spiralHit(lx, ly, 6.2, 13.5, 1.0, 4.2, 1.0, 2.4, -1, 1.15)) t -= 0.24;
      return rampPick(PAL.goldDeep, clamp01(t), x, y, 0.32);
    });
  }, INK_WARM);

  // 剑刃流光 + 最亮星芒 + 绕剑星屑
  const gu = 14 + 44 * (0.5 + 0.5 * hp(p, 1, 0.3));
  const [gx, gy] = xf.toWorld(gu, -bladeHW(gu) + 1.4);
  spark(L, gx, gy, 4, '#dff3ff', '#ffffff', 0.95);
  let bk = 0, bv = -1;
  for (let k = 0; k < STARS.length; k++) {
    const tw = 0.5 + 0.5 * Math.cos(TAU * (p * 2 - k / 7));
    if (tw > bv) { bv = tw; bk = k; }
  }
  const [sx, sy] = xf.toWorld(STARS[bk][0], STARS[bk][1]);
  spark(L, sx, sy, 2 + Math.round(2 * bv), '#fff3b0', '#ffffff', 0.7 + 0.3 * bv);
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.5;
    const px = 64 + 50 * Math.cos(a), py = 60 + bob + 42 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2, '#ffe38a', '#ffffff', 0.9);
    else mote(L, px, py, 1, '#dff2ff', '#9fd8ff', 0.25);
  }
  return L;
}, {
  palette: '冰冷青钢剑身 + 北斗七星金白连珠星纹（恒亮+依次明灭）、暗金云纹剑格 + 青玉、深青缠柄、朱红剑穗',
  motion: '悬浮 ±1.6px、绕心轻摆 ±1.8°；七颗金星按北斗顺序依次明灭（每循环两轮），剑刃流光上下移动，剑穗摇动，星屑绕剑公转。',
});

// ---------- 11 黑缨枪 ----------
// 乌铁枪头 + 深色长杆 + 纯黑蓬松枪缨（识别点）+ 青铜箍；整体沉黑冷峻，不画红缨、不发光。
item('heiying-qiang', '黑缨枪', (f) => {
  const p = f / FRAMES;
  const bob = 1.5 * hp(p, 1, 0.2);
  const A = -0.92 + 0.03 * hp(p, 1, 0.1);
  const xf = makeXf({ x: 64, y: 64 + bob, rot: A });
  const L = makeLayer();
  halo(L, 64, 62 + bob, 51, 51, '#8fa9c4', 0.12, 1.8);
  halo(L, 64, 62 + bob, 44, 46, '#ffe9a6', 0.05, 2.0);
  const IRON = ['#070a0e', '#0e1319', '#151d24', '#1f2a33', '#2c3a45', '#3e4f5c', '#566a78', '#788c9a', '#a4b6c2'];
  const SHAFT = ['#0a1317', '#12252a', '#1b363c', '#274c52', '#37666b', '#52888a', '#7fb0ac'];

  // 枪杆：深墨青乌木杆 + 细缠 + 青铜箍
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (lx < -48 || lx > 33) return null;
      const hw = 4.9 + 0.6 * smooth((lx + 48) / 10) + 1.2 * smooth((lx - 24) / 9);
      if (Math.abs(ly) > hw) return null;
      let t = 0.56 - 0.38 * (ly / hw);
      t += 0.24 * Math.exp(-Math.pow((ly + hw * 0.45) / 1.1, 2));
      const wrap = Math.abs((((lx * 1.15 + ly * 1.3) % 9) + 9) % 9 - 4.5);
      if (wrap < 0.75) t -= 0.13;
      if ((lx > 26.5 && lx < 33) || (lx > -48 && lx < -43)) {
        let gt = 0.60 - 0.36 * (ly / hw) + 0.08 * hp(p, 1, 0.3);
        if (Math.abs(ly) < 0.9) gt -= 0.2;
        return rampPick(PAL.bronze, clamp01(gt), x, y, 0.32);
      }
      return rampPick(SHAFT, clamp01(t), x, y, 0.42);
    });
  }, INK);

  // 乌铁枪头：叶形，暗铁底色 + 银青刃口寒光
  const headHW = (u) => {
    if (u < 30 || u > 66) return 0;
    if (u < 44) return 3.8 + 4.8 * smooth((u - 30) / 14);
    return 8.6 * Math.pow(clamp01(1 - (u - 44) / 22), 0.72);
  };
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const hw = headHW(lx);
      if (hw <= 0.2 || Math.abs(ly) > hw) return null;
      let t = 0.56 - 0.40 * (ly / hw);
      if (ly < 0) t += 0.10;
      if (Math.abs(ly) < 0.9) t -= 0.22;
      if (ly < -(hw - 1.4)) t += 0.38;
      if (ly > hw - 1.0) t += 0.10;
      t += 0.10 * smooth((lx - 48) / 16);
      if (ly < -(hw - 1.3) && lx > 34) return rampPick(PAL.silver, clamp01(0.78 + 0.22 * hp(p, 1, 0.25)), x, y, 0.28);
      return rampPick(IRON, clamp01(t + 0.16), x, y, 0.38);
    });
  }, INK);

  // 纯黑枪缨：十一道黑马尾丝，自铜箍处垂散、随风摆动
  const [rx, ry] = xf.toWorld(27.2, 0);
  const STRANDS = 11;
  const strandPts = [];
  for (let k = 0; k < STRANDS; k++) {
    const f = k / (STRANDS - 1) - 0.5;
    const len = 27 + 6 * Math.cos(k * 1.9 + 0.4) + 2 * Math.sin(k * 2.3);
    const wave = Math.sin(TAU * p + k * 0.62);
    strandPts.push([
      [rx + f * 9, ry + 1],
      [rx + f * 13.5 + wave * 1.6, ry + len * 0.35],
      [rx + f * 20 + Math.sin(TAU * p + k * 0.62 + 0.6) * 3.0, ry + len * 0.68],
      [rx + f * 25.5 + Math.sin(TAU * p + k * 0.62 + 1.1) * 4.4, ry + len * 0.96],
    ]);
  }
  for (const pts of strandPts) tube(L, WORLD, pts, { radius: (u) => lerp(4.0, 1.7, u), sub: 10, bbox: [4, 4, 123, 123], colorFn: () => '#05080c' });
  const HAIR = ['#05070a', '#0b0f14', '#141c23', '#212e38', '#334653', '#4a5f6e', '#687f90', '#93a9b8'];
  for (let k = 0; k < strandPts.length; k++) {
    const pts = strandPts[k];
    tube(L, WORLD, pts, {
      radius: (u) => lerp(3.1, 1.0, u), sub: 10, bbox: [4, 4, 123, 123],
      colorFn: ({ u, lat, lx, ly, tx, ty }) => {
        const Nx = -ty, Ny = tx;
        const nd = lat * (-0.55 * Nx - 0.75 * Ny);
        let t = 0.34 + 0.34 * nd + 0.22 * (1 - u) + 0.08 * Math.sin(k * 1.7 + lx * 0.5);
        if (lat < -0.35) t += 0.18;
        return rampPick(HAIR, clamp01(t), Math.round(lx), Math.round(ly), 0.38);
      },
    });
  }
  // 缨根束结（黑缨扎口）
  part(L, (P) => {
    fillWorld(P, rx - 8, ry - 6, rx + 8, ry + 9, (x, y) => {
      if (!inEllipse(x, y, rx, ry + 1.5, 5.9, 5.2)) return null;
      return rampPick(HAIR, clamp01(0.56 - 0.38 * ((x - rx) / 5.9) - 0.40 * ((y - ry - 1.5) / 5.2) + 0.14), x, y, 0.36);
    });
  }, '#05080c');

  // 枪头寒光 + 风屑
  const [gx, gy] = xf.toWorld(50, -3.5);
  spark(L, gx, gy, 4, '#dff3ff', '#ffffff', 0.92);
  const [g2x, g2y] = xf.toWorld(61, -0.6);
  if (hp(p, 1, 0.35) > 0.1) spark(L, g2x, g2y, 2, '#bfe3ff', '#ffffff', 0.8);
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.8;
    const px = 62 + 47 * Math.cos(a), py = 62 + bob + 42 * Math.sin(a);
    if (k % 2 === 0) mote(L, px, py, 1, '#cfdce6', '#8fa9c4', 0.22);
    else put(L, px, py, '#a4b6c2', 0.8);
  }
  // 冷风斜丝（极淡的横风线）
  for (let k = 0; k < 3; k++) {
    const y = 70 + k * 8 + bob;
    const off = 26 * Math.sin(TAU * p + k * 1.4);
    for (let i = 0; i < 7; i++) put(L, 68 + i * 2 + off, y + (i >> 1), '#8fa9c4', 0.32);
  }
  return L;
}, {
  palette: '乌铁枪头（暗铁 + 银青刃口）、深墨青枪杆、青铜箍、纯黑蓬松枪缨',
  motion: '悬浮 ±1.5px、枪身轻摆 ±1.7°；十一股黑缨丝逐股随风摆动，枪头寒光游走，少量冷风屑掠过。',
});

// ---------- 12 火尖枪 ----------
// 丈八火尖枪：赤铜暗红枪杆 + 金丝缠纹 + 朱红枪缨 + 火焰形枪头（三簇火舌逐帧摇曳）+ 火星上浮。
item('huojian-qiang', '火尖枪', (f) => {
  const p = f / FRAMES;
  const bob = 1.6 * hp(p, 1, 0.18);
  const A = -0.88 + 0.03 * hp(p, 1, 0.1);
  const xf = makeXf({ x: 64, y: 64 + bob, rot: A });
  const L = makeLayer();
  halo(L, 64, 60 + bob, 52, 51, '#ff9e3d', 0.22, 1.6);
  halo(L, 64, 58 + bob, 43, 43, '#fff3b0', 0.10, 1.8);

  // 赤铜/暗红枪杆 + 金丝缠纹 + 金箍
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (lx < -48 || lx > 26) return null;
      const hw = 4.4 + 0.8 * smooth((lx + 48) / 10) + 0.8 * smooth((lx - 14) / 10);
      if (Math.abs(ly) > hw) return null;
      if ((lx > 20 && lx < 26) || (lx > -48 && lx < -43)) {
        let gt = 0.64 - 0.36 * (ly / hw) + 0.08 * hp(p, 1, 0.25);
        if (Math.abs(ly) < 0.9) gt -= 0.2;
        return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
      }
      let t = 0.56 - 0.40 * (ly / hw);
      t += 0.24 * Math.exp(-Math.pow((ly + hw * 0.45) / 1.1, 2));
      const wrap = Math.abs((((lx * 1.1 + ly * 1.4) % 8) + 8) % 8 - 4);
      if (wrap < 0.8) return rampPick(PAL.goldDeep, clamp01(0.64 - 0.34 * (ly / hw) + 0.06 * hp(p, 1, 0.3)), x, y, 0.3);
      if (wrap < 1.6) t -= 0.10;
      return rampPick(PAL.redDeep, clamp01(t), x, y, 0.42);
    });
  }, INK_WARM);

  // 朱红枪缨（火焰枪头之下）
  const [rx, ry] = xf.toWorld(22.5, 0);
  tassel(L, { x: rx, y: ry + 2, len: 22, spread: 11, count: 6, sway: 4.2, phase: p, ramp: PAL.red });
  // 缨根金箍
  part(L, (P) => {
    fillWorld(P, rx - 8, ry - 6, rx + 8, ry + 9, (x, y) => {
      if (!inEllipse(x, y, rx, ry + 1.5, 5.2, 4.6)) return null;
      return rampPick(PAL.gold, clamp01(0.66 - 0.38 * ((x - rx) / 5.2) - 0.40 * ((y - ry - 1.5) / 4.6)), x, y, 0.32);
    });
  }, INK_WARM);

  // 火焰形枪头：三簇火舌（主尖 + 上下分叉），逐帧摇曳出不同焰形
  const tongues = [
    { a: [27, 0], b: [64 + 2.4 * hp(p, 1, 0.2), 2.2 * hp(p, 2, 0.1)], ra: 9.6, rb: 0.9, curve: 2.4 * hp(p, 1, 0.4), w: 1.0 },
    { a: [30, -4], b: [54 + 2.2 * hp(p, 1, 0.55), -11.5 + 3.2 * hp(p, 1, 0.3)], ra: 5.8, rb: 0.8, curve: -2.4, w: 0.92 },
    { a: [30, 4], b: [52 + 2.2 * hp(p, 1, 0.8), 11.5 + 3.2 * hp(p, 1, 0.6)], ra: 5.6, rb: 0.8, curve: 2.4, w: 0.92 },
    { a: [29, 8], b: [42 + 1.6 * hp(p, 1, 0.65), 15.5 + 2.2 * hp(p, 1, 0.45)], ra: 3.8, rb: 0.6, curve: 1.6, w: 0.8 },
  ];
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      let best = 0, bestT = 0;
      for (const tg of tongues) {
        const a = tg.a, b = tg.b;
        const t = clamp01((lx - a[0]) / (b[0] - a[0]));
        if (t <= 0 || t >= 1) continue;
        const cy = lerp(a[1], b[1], t) + tg.curve * Math.sin(Math.PI * t) * 0.6;
        const hw = (tg.ra * (1 - t) + tg.rb * t) * (0.86 + 0.14 * Math.sin(TAU * p + t * 4 + tg.a[1]));
        const d = Math.abs(ly - cy);
        if (d > hw) continue;
        const heat = (1 - d / hw) * tg.w * (0.72 + 0.28 * (1 - t));
        if (heat > best) { best = heat; bestT = t; }
      }
      if (best <= 0) return null;
      const t = clamp01(0.26 + 0.80 * best + 0.14 * (1 - bestT));
      return rampPick(PAL.fire, t, x, y, 0.36);
    });
  }, '#3a0d05');
  // 焰心高光
  fillXf(L, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
    if (Math.hypot((lx - 41) / 10.5, (ly - 0.6) / 3.6) < 1) {
      return [255, 250, 220, Math.round(170 + 60 * hp(p, 1, 0.2))];
    }
    return null;
  });

  // 火星上浮
  for (let k = 0; k < 7; k++) {
    const age = fract(p + k / 7);
    const bx = 84 + k * 3.0 + 5 * Math.sin(age * 4.4 + k * 1.7);
    const by = 36 - 16 * age - k * 0.7;
    const alpha = Math.sin(Math.PI * Math.min(1, age * 1.05 + 0.04));
    if (alpha < 0.08) continue;
    const c = k % 3 === 0 ? '#fff3b0' : k % 3 === 1 ? '#ffab3e' : '#ff7a3c';
    put(L, bx, by, c, alpha * 0.95);
    put(L, bx, by + 1, '#c03f0e', alpha * 0.8);
    if (k % 2 === 0) halo(L, bx, by, 4.5, 4.5, '#ff9e3d', 0.28 * alpha, 1.6);
  }
  // 枪头流光 + 枪杆高光
  const [gx, gy] = xf.toWorld(40, -2.5);
  spark(L, gx, gy, 4 + Math.round(1.5 * (0.5 + 0.5 * hp(p, 1, 0.3))), '#fff3b0', '#ffffff', 0.95);
  const [g2x, g2y] = xf.toWorld(14 + 9 * (0.5 + 0.5 * hp(p, 1, 0.4)), -2.6);
  spark(L, g2x, g2y, 2, '#ffe38a', '#ffffff', 0.85);
  // 绕枪火屑
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.35;
    const px = 64 + 50 * Math.cos(a), py = 62 + bob + 43 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2, '#ffe38a', '#ffffff', 0.9);
    else mote(L, px, py, 1, '#ffab3e', '#ff9e3d', 0.28);
  }
  return L;
}, {
  palette: '火焰枪头（赤红→橙→金白焰心）、赤铜暗红枪杆 + 金丝缠纹、朱红枪缨、金箍',
  motion: '悬浮 ±1.6px、枪身轻摆 ±1.7°；三簇火舌逐帧改变焰形，焰心明灭，火星上浮，朱红枪缨摇动，4 颗火星绕枪公转。',
});

// ---------- 13 九瓣赤铜锤 ----------
// 九瓣莲苞锤头（4 后瓣 + 5 前瓣层叠抱合，尖端可数）→ 九子莲蓬铜箍 → 暗红缠绳短柄；赤铜金边，绝非圆头锤。
item('jiuban-chitong-chui', '九瓣赤铜锤', (f) => {
  const p = f / FRAMES;
  const bob = 1.7 * hp(p, 1, 0.25);
  const rot = 0.045 * hp(p, 1, 0.08);
  const xf = makeXf({ x: 64, y: 64 + bob, rot });
  const L = makeLayer();
  halo(L, 64, 60 + bob, 52, 52, '#ff8a5a', 0.18, 1.6);
  halo(L, 64, 62 + bob, 46, 46, '#ffd76b', 0.08, 1.8);
  const COPPER = ['#2a0c08', '#45140d', '#641d12', '#852818', '#a7361e', '#c64a27', '#e26437', '#f7864f', '#ffb27d', '#ffe0c4'];

  // 短柄：暗红缠绳 + 金箍 + 尾环
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (ly < 20 || ly > 52) return null;
      const hw = 5.2 + 0.8 * smooth((ly - 20) / 5) + 1.8 * smooth((ly - 46) / 5);
      if (Math.abs(lx) > hw) return null;
      if (ly > 26.5 && ly < 46) {
        let rt = 0.56 - 0.38 * (lx / hw) + 0.22 * Math.exp(-Math.pow((lx + hw * 0.42) / 1.1, 2));
        const wrap = Math.abs((((ly * 1.9 + lx * 0.9) % 5) + 5) % 5 - 2.5);
        if (wrap < 0.8) rt -= 0.16;
        else if (wrap > 1.9) rt += 0.08;
        return rampPick(PAL.redDeep, clamp01(rt), x, y, 0.4);
      }
      let gt = 0.64 - 0.40 * (lx / hw) + 0.22 * Math.exp(-Math.pow((lx + hw * 0.42) / 1.2, 2));
      if (Math.abs(ly - 23.5) < 1.0 || Math.abs(ly - 47.6) < 1.2) gt -= 0.24;
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
    });
  }, INK_WARM);

  // 莲瓣判定：由瓣基指向瓣尖的锥形叶片，中部最宽、两端收尖
  const petalInfo = (lx, ly, bx, by, tipX, tipY, wMax) => {
    const dx = tipX - bx, dy = tipY - by;
    const l2 = dx * dx + dy * dy;
    const t = ((lx - bx) * dx + (ly - by) * dy) / l2;
    if (t < 0.03 || t > 1) return null;
    const px = bx + dx * t, py = by + dy * t;
    const d = Math.hypot(lx - px, ly - py);
    const hw = wMax * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.82)), 0.72) + 0.35;
    if (d > hw) return null;
    const nx = -dy / Math.sqrt(l2), ny = dx / Math.sqrt(l2);
    const lat = ((lx - px) * nx + (ly - py) * ny) / Math.max(0.001, hw);
    return { t, lat };
  };
  const petalList = [];
  // 后瓣 4：±46°、±18°
  for (const [ang, len, w] of [[-46, 47, 8.6], [46, 47, 8.6], [-18, 54, 8.8], [18, 54, 8.8]]) {
    const a = (ang * Math.PI) / 180;
    petalList.push({ back: true, bx: 0, by: 12, tipX: Math.sin(a) * len, tipY: 12 - Math.cos(a) * len, w, ph: ang * 0.03 });
  }
  // 前瓣 5：±55°、±27°、0°
  for (const [ang, len, w] of [[-55, 48, 8.2], [55, 48, 8.2], [-27, 56, 9.2], [27, 56, 9.2], [0, 61, 9.8]]) {
    const a = (ang * Math.PI) / 180;
    petalList.push({ back: false, bx: 0, by: 12, tipX: Math.sin(a) * len, tipY: 12 - Math.cos(a) * len, w, ph: ang * 0.03 });
  }
  petalList.forEach((pt, pi) => {
    const sway = 1.1 * Math.sin(TAU * p + pt.ph + pi * 0.7);
    const tipX = pt.tipX + sway * 0.8, tipY = pt.tipY - sway * 0.4;
    part(L, (P) => {
      fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
        const info = petalInfo(lx, ly, pt.bx, pt.by, tipX, tipY, pt.w);
        if (!info) return null;
        const { t, lat } = info;
        const edge = Math.abs(lat);
        if (!pt.back && edge > 0.86) {
          return rampPick(PAL.gold, clamp01(0.62 - 0.28 * lat - 0.30 * (1 - t) + 0.10 * hp(p, 1, 0.3 + pi * 0.12)), x, y, 0.3);
        }
        if (pt.back && edge > 0.88) return rampPick(PAL.goldDeep, clamp01(0.36 - 0.2 * lat), x, y, 0.3);
        let lt = 0.55 - 0.30 * lat + 0.20 * (1 - t) + (pt.back ? -0.15 : 0.05);
        if (Math.abs(lat) < 0.24) lt += 0.20;
        if (edge > 0.75) lt -= 0.10;
        if (t > 0.86) lt += 0.12;
        lt += 0.10 * hp(p, 1, pi * 0.13 + 0.2);
        return rampPick(COPPER, clamp01(lt), x, y, 0.42);
      });
    }, INK_WARM);
  });

  // 九子莲蓬铜箍（九颗金钉，逐颗点亮）
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const m = inEllipse(lx, ly, 0, 16.5, 14.5, 7.6) || (Math.abs(lx) <= 11.5 && ly >= 18 && ly <= 24);
      if (!m) return null;
      let lt = 0.56 - 0.34 * (lx / 14.5) - 0.32 * ((ly - 17) / 8) + 0.05 * hp(p, 1, 0.3);
      if (Math.abs(ly - 20.5) < 0.9) lt -= 0.22;
      for (let k = 0; k < 9; k++) {
        const a = ((-76 + k * 19) * Math.PI) / 180;
        const sx = 12.0 * Math.sin(a), sy = 15.6 + 3.4 * Math.cos(a);
        if (Math.hypot(lx - sx, ly - sy) < 2.0) {
          const bt = clamp01(0.74 - 0.42 * ((lx - sx) / 2.0) - 0.42 * ((ly - sy) / 2.0) + 0.14 * Math.max(0, Math.cos(TAU * (p - k / 9))));
          return rampPick(PAL.gold, bt, x, y, 0.25);
        }
      }
      return rampPick(COPPER, clamp01(lt), x, y, 0.42);
    });
  }, INK_WARM);

  // 金色锤底环
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (ly < 46 || ly > 53) return null;
      const hw = 7.8 - 2.4 * smooth((ly - 50) / 3);
      if (Math.abs(lx) > hw) return null;
      return rampPick(PAL.gold, clamp01(0.66 - 0.40 * (lx / hw) - 0.24 * ((ly - 48) / 5) + 0.08 * hp(p, 1, 0.4)), x, y, 0.32);
    });
  }, INK_WARM);

  // 瓣尖金芒（前五瓣轮转）+ 绕锤铜花与灵屑
  for (let k = 0; k < 5; k++) {
    const pt = petalList[4 + k];
    const bright = 0.5 + 0.5 * Math.cos(TAU * (p - k / 5));
    if (bright < 0.52) continue;
    const [sx, sy] = xf.toWorld(pt.tipX, pt.tipY + 2);
    spark(L, sx, sy, 2 + (bright > 0.8 ? 1 : 0), '#fff3b0', '#ffffff', 0.7 + 0.28 * bright);
  }
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.6;
    const px = 64 + 50 * Math.cos(a), py = 62 + bob + 44 * Math.sin(a);
    if (k < 2) {
      const ang = a + 0.9;
      part(L, (P) => {
        fillWorld(P, px - 5, py - 5, px + 5, py + 5, (x, y) => {
          const dx = x - px, dy = y - py, c = Math.cos(ang), s = Math.sin(ang);
          const u = (dx * c + dy * s) / 4.4, v = (-dx * s + dy * c) / 2.3;
          if (u * u + v * v > 1) return null;
          return rampPick(COPPER, clamp01(0.70 - 0.34 * v), x, y, 0.35);
        });
      }, INK_WARM);
    } else {
      spark(L, px, py, 2, '#ffe38a', '#ffffff', 0.88);
    }
  }
  return L;
}, {
  palette: '赤铜九瓣莲苞（4 后瓣 + 5 前瓣，鎏金瓣缘）、九子莲蓬金钉铜箍、暗红缠绳短柄、金底环',
  motion: '悬浮 ±1.7px、轻摆 ±2.6°；九瓣瓣尖随呼吸微张合，前五瓣金芒轮转，九颗莲蓬金钉依次点亮，铜花瓣与金屑绕锤公转。',
});

// ---------- 14 蟠龙拐杖 ----------
// 深褐九节枯藤杖身（九处节疤）+ 杖身盘绕的古金蟠龙（鳞纹清晰、龙首为杖头、角/须/目俱全）+ 小玉坠红穗；古朴无华。
item('panlong-guaizhang', '蟠龙拐杖', (f) => {
  const p = f / FRAMES;
  const bob = 1.4 * hp(p, 1, 0.12);
  const rot = 0.028 * hp(p, 1, 0.06);
  const xf = makeXf({ x: 64, y: 64 + bob, rot });
  const L = makeLayer();
  halo(L, 62, 60 + bob, 52, 52, '#ffd76b', 0.11, 1.8);
  halo(L, 62, 60 + bob, 45, 46, '#9fe8c0', 0.06, 2.0);
  const WOOD = ['#0f0a06', '#1f140b', '#332212', '#4a3019', '#644224', '#805a32', '#9f7848', '#bf9c6a', '#e0c292'];
  const DRAGON = ['#1c1206', '#30200b', '#4a3210', '#684817', '#89621f', '#aa7e2c', '#c99a42', '#e6bd68', '#ffe9ad'];

  // 枯藤杖身（上部被盘龙缠绕）
  const shaftPts = [[-13, 46.5], [-12, 40], [-9, 34], [-8, 26], [-10, 19], [-6, 11], [-4, 3], [-5, -5], [-2, -14], [1, -22], [4, -30], [6, -36]];
  part(L, (P) => {
    tube(P, xf, shaftPts, {
      radius: (u) => lerp(6.7, 4.7, u), sub: 10,
      colorFn: ({ u, s, lat, lx, ly, tx, ty }) => {
        const nl = -0.58 * (-ty) - 0.68 * tx;
        let t = 0.54 + 0.36 * lat * nl + 0.12 * (1 - u);
        const bark = Math.sin(s * 1.35 + lat * 2.6) * 0.5 + 0.5;
        const groove = Math.pow(Math.abs(Math.sin(s * 0.55 + lat * 1.6)), 3);
        t -= 0.16 * groove;
        if (bark > 0.72) t += 0.10;
        if (lat > 0.62) t -= 0.14;
        if (lat < -0.5) t += 0.12;
        return rampPick(WOOD, clamp01(t), Math.round(lx), Math.round(ly), 0.42);
      },
    });
  }, INK_WARM);
  // 九处枯藤节疤
  const knots = [[-15.5, 43.5], [-6.5, 39.5], [-12, 35], [-4.5, 31], [-10, 26], [-3.5, 21], [-8.5, 16], [-1.5, 11], [2.5, 7.5]];
  for (let k = 0; k < knots.length; k++) {
    const [kx0, ky0] = knots[k];
    const kx = kx0 + 0.6 * Math.sin(TAU * p + k * 0.7), ky = ky0;
    part(L, (P) => {
      fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
        const dx = lx - kx, dy = ly - ky;
        if ((dx * dx) / 15.0 + (dy * dy) / 24.0 > 1) return null;
        let t = 0.60 - 0.44 * (dx / 4.1) - 0.34 * (dy / 5.2);
        if (Math.abs(dx + 0.6) < 1.0 && Math.abs(dy + 0.8) < 1.6) t += 0.22;
        if (dx * dx + dy * dy > 8) t -= 0.16;
        return rampPick(WOOD, clamp01(t), x, y, 0.35);
      });
    }, INK_WARM);
  }

  // 盘龙身：自杖身下部盘绕而上，越过杖顶作拐钩，龙首探向右侧
  const coilPts = [
    [9, 12], [4, 8], [-4, 5], [-9, 0], [-10, -7], [-6, -13], [1, -15], [7, -17],
    [9, -22], [5, -28], [-1, -31], [-5, -36], [-3, -42], [3, -46], [13, -48], [23, -46],
    [31, -39], [34, -31],
  ];
  part(L, (P) => {
    tube(P, xf, coilPts, {
      radius: (u) => lerp(5.3, 4.5, smooth(u * 1.1)),
      colorFn: ({ u, s, lat, lx, ly, tx, ty }) => {
        const nl = -0.58 * (-ty) - 0.68 * tx;
        let t = 0.54 + 0.36 * lat * nl + 0.10 * (1 - Math.abs(lat));
        // 鳞片：斜向环带 + 错位叠鳞
        const sc = Math.sin(s * 1.05 + lat * 2.1);
        if (sc > 0.52) t -= 0.16;
        else if (sc < -0.55) t += 0.11;
        // 背脊（龙鳍）暗红金
        if (lat < -0.68) {
          const fin = Math.sin(s * 0.9) > 0.2;
          return fin ? rampPick(PAL.redDeep, clamp01(0.56 - 0.3 * (lat + 0.68)), Math.round(lx), Math.round(ly), 0.34) : rampPick(DRAGON, clamp01(t), Math.round(lx), Math.round(ly), 0.36);
        }
        if (Math.abs(lat + 0.18) < 0.14) t += 0.18;
        return rampPick(DRAGON, clamp01(t), Math.round(lx), Math.round(ly), 0.4);
      },
    });
  }, INK_WARM);

  // 龙首：吻部、上下颚、双角、鬃、目、须
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const skull = inRotEllipse(lx, ly, 34, -32, 9.2, 6.8, -0.28);
      const sn = capsuleDist(lx, ly, 37.5, -31, 46.5, -26.5, 4.6, 2.6);
      const jw = capsuleDist(lx, ly, 37, -28.2, 44, -22.8, 3.0, 1.6);
      const h1 = capsuleDist(lx, ly, 32.5, -36.5, 28.2, -43.5, 2.0, 0.7);
      const h2 = capsuleDist(lx, ly, 35.2, -37, 33.8, -44.8, 1.8, 0.7);
      const m1 = capsuleDist(lx, ly, 29, -35.5, 24, -39.5, 2.2, 0.6);
      const m2 = capsuleDist(lx, ly, 28.5, -32, 23.2, -32.5, 2.0, 0.6);
      const m3 = capsuleDist(lx, ly, 29.5, -29, 25, -25.8, 1.9, 0.6);
      const isSnout = sn.d <= sn.r || skull;
      const isJaw = jw.d <= jw.r;
      const isHorn = h1.d <= h1.r || h2.d <= h2.r;
      const isMane = m1.d <= m1.r || m2.d <= m2.r || m3.d <= m3.r;
      if (!isSnout && !isJaw && !isHorn && !isMane) return null;
      if (isHorn) return rampPick(['#2a1d0b', '#443216', '#634a20', '#83652f', '#a78542', '#c9a85e', '#eed48c'], clamp01(0.66 - 0.34 * (lx - 33) / 8 - 0.3 * (ly + 41) / 8), x, y, 0.35);
      if (isMane) return rampPick(PAL.redDeep, clamp01(0.62 - 0.3 * (lx - 26) / 8 - 0.25 * (ly + 33) / 8), x, y, 0.35);
      if (isJaw) return rampPick(DRAGON, clamp01(0.48 - 0.34 * ((lx - 37) / 9) - 0.32 * ((ly + 28) / 8)), x, y, 0.35);
      let t = 0.62 - 0.36 * ((lx - 34) / 14) - 0.38 * ((ly + 32) / 10);
      if (Math.sin(lx * 0.95 + ly * 0.7) > 0.35) t -= 0.14;
      if (ly < -35 && lx < 37) t -= 0.14;
      if (inEllipse(lx, ly, 41.5, -29.5, 3.2, 2.4)) t += 0.16;
      return rampPick(DRAGON, clamp01(t), x, y, 0.36);
    });
  }, INK_WARM);
  // 口部暗腔 + 牙 + 龙目（青翠发光）
  fillXf(L, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
    if (inRotEllipse(lx, ly, 42.2, -25.2, 3.0, 1.6, -0.4)) return '#2a0b0e';
    if (Math.hypot(lx - 44.2, ly - 26.3) < 1.0) return '#fff3d0';
    if (Math.hypot(lx - 43.2, ly - 23.4) < 0.9) return '#ffe6b8';
    return null;
  });
  const eyePulse = 0.65 + 0.35 * hp(p, 1, 0.3);
  const [ex, ey] = xf.toWorld(35.2, -33.6);
  halo(L, ex, ey, 7, 7, '#9fe8c0', 0.30 + 0.18 * eyePulse, 1.6);
  fillWorld(L, ex - 3, ey - 3, ex + 3, ey + 3, (x, y) => {
    const dx = x - ex, dy = y - ey;
    if (dx * dx + dy * dy > 3.2) return null;
    return rampPick(['#0c3b30', '#1e7a5d', '#58c29a', '#b6ffe0', '#ffffff'], clamp01(0.82 - 0.5 * dx / 1.8 - 0.5 * dy / 1.8), x, y, 0.25);
  });
  // 龙须（两根，随风摆动）
  const [w0x, w0y] = xf.toWorld(46, -27.5);
  const [w1x, w1y] = xf.toWorld(46, -26.5);
  const wA = [[w0x, w0y], [w0x + 4, w0y - 4 + 1.4 * Math.sin(TAU * p)], [w0x + 7 + 1.5 * Math.sin(TAU * p + 0.6), w0y - 8 + 2.6 * Math.sin(TAU * p + 0.4)]];
  const wB = [[w1x, w1y], [w1x + 4, w1y + 4 + 1.4 * Math.sin(TAU * p + 1.6)], [w1x + 6 + 1.5 * Math.sin(TAU * p + 2.0), w1y + 9 + 2.6 * Math.sin(TAU * p + 1.8)]];
  for (const pts of [wA, wB]) {
    tube(L, WORLD, pts, { radius: 1.7, sub: 10, bbox: [4, 4, 123, 123], colorFn: () => INK_WARM });
    tube(L, WORLD, pts, { radius: 0.95, sub: 10, bbox: [4, 4, 123, 123], colorFn: ({ lx, ly }) => rampPick(DRAGON, 0.78 + 0.1 * hp(p, 1, 0.3), Math.round(lx), Math.round(ly), 0.25) });
  }

  // 杖身小玉坠 + 红穗（挂在杖身右侧节疤旁）
  const [ax, ay] = xf.toWorld(-2.8, 21.5);
  part(L, (P) => {
    fillWorld(P, ax - 8, ay - 8, ax + 8, ay + 20, (x, y) => {
      const d = Math.hypot(x - ax, y - ay);
      if (d <= 4.4 && d >= 1.8) return rampPick(PAL.gold, clamp01(0.64 - 0.36 * ((x - ax) / 4.4) - 0.36 * ((y - ay) / 4.4)), x, y, 0.3);
      const bx = ax + 1, by = ay + 8;
      if (inEllipse(x, y, bx, by, 4.2, 3.6) || inEllipse(x, y, bx, by + 4.2, 5.6, 4.6)) {
        const dx = x - bx, dy = y - by;
        return rampPick(PAL.jade, clamp01(0.68 - 0.36 * (dx / 6) - 0.38 * (dy / 7)), x, y, 0.35);
      }
      return null;
    });
  }, '#0e1714');
  tassel(L, { x: ax + 1, y: ay + 16, len: 14, spread: 7, count: 4, sway: 3.4, phase: p, ramp: PAL.red });

  // 龙鳞流光 + 古金灵屑
  const [gx, gy] = xf.toWorld(9, -21);
  spark(L, gx, gy, 2 + Math.round(1.5 * (0.5 + 0.5 * hp(p, 1, 0.2))), '#fff0a8', '#ffffff', 0.88);
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.9;
    const px = 62 + 50 * Math.cos(a), py = 60 + bob + 46 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2, '#ffe38a', '#ffffff', 0.86);
    else mote(L, px, py, 1, '#b6ffe0', '#58c29a', 0.24);
  }
  return L;
}, {
  palette: '深褐九节枯藤 + 古金蟠龙（暗红背鳍/青翠龙目）、小玉坠红穗',
  motion: '整杖绕心轻摆 ±1.6°、悬浮 ±1.4px；龙身盘绕九节枯藤、龙首探出作杖钩，龙目明灭，龙须与玉坠红穗摇动，古金灵屑绕杖公转。',
});

// ---------- 15 混铁棍 ----------
// 乌黑粗重混铁长棍：棍身无华丽装饰，锻打痕、暗红锈斑、两端略粗的旧金箍；沉铁质感、低明度、不发光神兵。
item('huntie-gun', '混铁棍', (f) => {
  const p = f / FRAMES;
  const bob = 1.4 * hp(p, 1, 0.25);
  const A = -0.90 + 0.024 * hp(p, 1, 0.1);
  const xf = makeXf({ x: 64, y: 64 + bob, rot: A });
  const L = makeLayer();
  halo(L, 64, 62 + bob, 50, 50, '#c98a4a', 0.10, 2.0);
  halo(L, 64, 62 + bob, 44, 45, '#8a5a2a', 0.06, 2.2);
  const IRON = ['#040505', '#08090a', '#0d0f11', '#13171a', '#1b2125', '#252e33', '#333f45', '#48565e', '#687880'];
  const RUST = ['#1a0b08', '#2b110c', '#3e180f', '#542114', '#6a2c18', '#7f3a1e', '#954a27'];
  const OLDGOLD = ['#160f06', '#261a08', '#3a290c', '#513a12', '#6a4d19', '#836224', '#9d7b36', '#b89650'];

  // 棍身：两端略粗、旧金箍、锻打痕与暗红锈光
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const au = Math.abs(lx);
      if (au > 52) return null;
      // 棍形：中段粗壮，两端略粗并收圆
      let hw;
      if (au <= 45) hw = 8.1 + 1.2 * smooth((au - 38) / 7);
      else if (au <= 50.2) hw = 9.3 + 0.5 * Math.sin(Math.PI * clamp01((au - 45) / 5.2));
      else { const k = (au - 50.2) / 1.8; hw = 9.3 * Math.sqrt(Math.max(0, 1 - k * k)); }
      if (Math.abs(ly) > hw) return null;
      let t = 0.50 - 0.44 * (ly / hw);
      t += 0.15 * Math.exp(-Math.pow((ly + hw * 0.42) / 1.5, 2));
      // 锻打凹凸
      const forge = Math.sin(lx * 0.62 + ly * 0.9) + Math.sin(ly * 1.3 - lx * 0.24 + 1.2);
      if (forge > 0.95) t += 0.11;
      else if (forge < -1.05) t -= 0.12;
      // 两端旧金箍（暗金，不夺主）
      if (au >= 45.4) {
        let gt = 0.46 - 0.40 * (ly / hw) + 0.10 * Math.exp(-Math.pow((ly + hw * 0.4) / 1.3, 2));
        if (Math.abs(au - 46.9) < 0.8 || Math.abs(au - 49.7) < 0.8) gt -= 0.22;
        // 金箍上的锻点与锈蚀
        if (Math.sin(lx * 1.1 + ly * 0.9) > 0.72) gt -= 0.22;
        if (forge < -0.9) return rampPick(RUST, clamp01(0.42 + gt * 0.3), x, y, 0.36);
        return rampPick(OLDGOLD, clamp01(gt), x, y, 0.36);
      }
      // 暗红锈斑（局部，不盖满）
      const rustMask = Math.sin(lx * 0.46 + 1.1) + Math.sin(ly * 1.0 + lx * 0.24 + 0.4) + Math.sin(lx * 0.21 - ly * 0.6);
      if (rustMask > 1.42 && au > 10 && au < 40) {
        const rt = clamp01(0.30 + 0.24 * (forge * 0.5 + 0.5) - 0.20 * (ly / hw));
        return rampPick(RUST, rt, x, y, 0.44);
      }
      // 中段一道粗锻箍
      if (Math.abs(au - 7) < 1.3) {
        t -= 0.18;
        if (Math.abs(au - 7) < 0.45) t += 0.18;
      }
      // 两端近箍处暗影
      if (au > 41) t -= 0.10 * smooth((au - 41) / 4);
      return rampPick(IRON, clamp01(t), x, y, 0.46);
    });
  }, INK);

  // 棍身钝光（低亮度，随帧扫过）
  const gu = -36 + 72 * (0.5 + 0.5 * hp(p, 1, 0.3));
  const [gx, gy] = xf.toWorld(gu, -5.6);
  spark(L, gx, gy, 3, '#ffe9b0', '#fff6d8', 0.58);
  // 旧金箍上的暗金反光（两端交替）
  for (let k = 0; k < 2; k++) {
    const bright = 0.5 + 0.5 * Math.cos(TAU * (p - k * 0.5));
    if (bright < 0.5) continue;
    const [sx, sy] = xf.toWorld(k === 0 ? -47.5 : 47.5, -3.2);
    spark(L, sx, sy, 2, '#ffe9b0', '#fff6d8', 0.42 + 0.22 * bright);
  }
  // 沉重铁屑 / 锈尘下沉（慢速，首尾无缝）
  for (let k = 0; k < 5; k++) {
    const age = fract(p + k / 5);
    const px = 34 + k * 14 + 3 * Math.sin(age * 3 + k * 1.4);
    const py = 58 + 34 * age + (k % 2) * 4;
    const alpha = Math.sin(Math.PI * Math.min(1, age * 1.05 + 0.03));
    if (alpha < 0.1) continue;
    put(L, px, py, k % 3 === 0 ? '#b85f32' : '#728795', alpha * 0.8);
    put(L, px + 1, py, '#3c4d5a', alpha * 0.7);
  }
  // 绕棍暗金灵屑（极少、克制）
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.6;
    const px = 64 + 48 * Math.cos(a), py = 62 + bob + 43 * Math.sin(a);
    if (k === 0) spark(L, px, py, 2, '#ffe9b0', '#ffffff', 0.78);
    else mote(L, px, py, 1, '#dcb56a', '#c98a4a', 0.22);
  }
  return L;
}, {
  palette: '乌黑混铁（沉黑铁灰 + 局部暗红锈斑 + 锻打凹凸）、两端略粗的旧暗金箍',
  motion: '沉重悬浮 ±1.4px、缓慢轻摆 ±1.4°；钝光沿棍扫过，两端旧金箍交替暗闪，铁屑 / 锈尘缓慢下沉，少量暗金灵屑绕行。',
});

// ---------- 16 阴阳二气瓶 ----------
// 二尺四寸宝瓶：白瓷阳面 / 玄青阴面阴阳分界，腹嵌旋转太极鱼与八卦纹；冷青、赤金二气螺旋环绕，金口封印（符纸）、金圈足。
item('yinyang-erqi-ping', '阴阳二气瓶', (f) => {
  const p = f / FRAMES;
  const bob = 1.5 * hp(p, 1, 0.2);
  const rot = 0.03 * hp(p, 1, 0.1);
  const xf = makeXf({ x: 64, y: 64 + bob, rot });
  const L = makeLayer();
  halo(L, 64, 62 + bob, 53, 51, '#9fe3ff', 0.13, 1.8);
  halo(L, 64, 62 + bob, 51, 49, '#ff9e3d', 0.11, 1.8);

  const CYANQ = ['#0c3a4a', '#155f73', '#278ba0', '#49b6c7', '#7fe0e8', '#c4fafc', '#ffffff'];
  const FIREQ = ['#3a0d05', '#6b1a08', '#9c2a0b', '#cd4010', '#ef6218', '#ff8a2e', '#ffb84e', '#ffdd88', '#fff6c8'];
  // 两条倾斜的环绕气带：前半自瓶前下方掠过（不遮太极），后半绕到瓶后
  const makeRibbon = (phase, tilt, rx, ry) => {
    const arr = [];
    const n = 72;
    const c = Math.cos(tilt), s = Math.sin(tilt);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const ang = phase + t * TAU;
      const bx = rx * Math.cos(ang), by = ry * Math.sin(ang);
      arr.push({
        x: 64 + bx * c - by * s,
        y: 64 + bob + 7 + bx * s + by * c,
        front: Math.sin(ang) >= 0,
        t,
      });
    }
    return arr;
  };
  // 将气带按"在瓶后/在瓶前"分段绘制；后半先在瓶身之前画，前半在瓶身之后画
  const ribbon = (arr, ramp, front) => {
    let run = [];
    const flush = () => {
      if (run.length >= 3) {
        const pts = run.map((q) => [q.x, q.y]);
        const gc = rgbOf(ramp[Math.floor(ramp.length * 0.62)]);
        // 气带外晕（半透明，柔和发光）
        tube(L, WORLD, pts, { radius: 5.6, sub: 1, bbox: [4, 4, 123, 123], colorFn: ({ lat }) => [gc[0], gc[1], gc[2], Math.round(72 * Math.max(0, 1 - Math.abs(lat) * 0.72))] });
        tube(L, WORLD, pts, { radius: 3.1, sub: 1, bbox: [4, 4, 123, 123], colorFn: () => INK_WARM });
        tube(L, WORLD, pts, {
          radius: 2.05, sub: 1, bbox: [4, 4, 123, 123],
          colorFn: ({ u, lat, lx, ly, tx, ty }) => {
            const Nx = -ty, Ny = tx;
            const nd = lat * (0.58 * Ny - 0.68 * Nx);
            let t = 0.60 + 0.36 * nd + 0.34 * Math.pow(1 - Math.abs(lat), 2) + 0.10 * Math.sin(u * 16 + TAU * p);
            if (Math.abs(lat) < 0.34) t += 0.24;
            return rampPick(ramp, clamp01(t), Math.round(lx), Math.round(ly), 0.34);
          },
        });
      }
      run = [];
    };
    for (const q of arr) {
      if (q.front === front) run.push(q);
      else flush();
    }
    flush();
  };
  const rbCyan = makeRibbon(TAU * p, 0.34, 45, 23);
  const rbFire = makeRibbon(TAU * p + Math.PI, -0.34, 45, 23);
  ribbon(rbCyan, CYANQ, false);
  ribbon(rbFire, FIREQ, false);

  // 瓶身：白瓷阳面 + 玄青阴面（S 形阴阳分界）
  const LIGHT = ['#3a4e58', '#5b737c', '#809799', '#a8bcb9', '#cddcd5', '#eaf3ec', '#fbfef9', '#ffffff'];
  const DARK = ['#070f19', '#0c1a2b', '#12283f', '#1b3c5c', '#28557d', '#3a74a0', '#5b9bc2', '#93c9e2', '#dcf5ff'];
  const split = (lx, ly) => lx - 4.2 * Math.sin((ly - 10) / 9.0);
  const bodyMask = (lx, ly) => inEllipse(lx, ly, 0, 12, 25, 26) || inEllipse(lx, ly, 0, -10, 18, 15) || (Math.abs(lx) <= 7.6 && ly >= -28 && ly <= -10);
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (!bodyMask(lx, ly)) return null;
      const s = split(lx, ly);
      let t;
      if (ly < -12 && Math.abs(lx) <= 10) t = cylLight(lx / Math.max(1, 7.6), 0.58, 0.46) + 0.10 * smooth((-ly - 12) / 16);
      else t = ballLight(lx, ly, 0, 12, 25, 26);
      if (s < 0) {
        let tt = t - 0.06;
        if (s > -1.6) tt -= 0.18;
        return rampPick(LIGHT, clamp01(tt), x, y, 0.46);
      }
      let tt = 0.24 + 0.62 * t;
      if (s < 1.4) tt -= 0.10;
      return rampPick(DARK, clamp01(tt), x, y, 0.44);
    });
  }, '#0b1218');

  // 金颈箍（回纹嵌饰：阳面青、阴面紫）
  fillXf(L, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
    if (!bodyMask(lx, ly)) return null;
    if (Math.abs(ly + 20.5) <= 2.8) {
      let gt = 0.64 - 0.38 * (lx / 11) + (Math.abs(ly + 20.5) > 1.9 ? 0.08 : 0) + 0.07 * hp(p, 1, 0.25);
      const notch = ((Math.round(lx) + 40) % 4 === 0) && Math.abs(ly + 20.5) < 1.8;
      if (notch) return rampPick(split(lx, ly) < 0 ? PAL.cyan : PAL.purple, clamp01(0.48 - 0.18 * (lx / 11)), x, y, 0.3);
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
    }
    return null;
  });

  // 八卦纹：八组三爻（阳爻实线 / 阴爻断线），绕瓶腹一圈
  for (let k = 0; k < 8; k++) {
    const a = (k * TAU) / 8 + 0.25;
    const cx = 18.2 * Math.cos(a), cy = 11 + 18.2 * Math.sin(a);
    const bits = [k & 1, (k >> 1) & 1, (k >> 2) & 1];
    const rows = bits.map((b) => (b ? '#####' : '##.##'));
    const tan = a + Math.PI / 2;
    const bright = 0.55 + 0.45 * Math.pow(0.5 + 0.5 * Math.cos(TAU * (p - k / 8)), 2);
    for (const [ux, uy] of patternPixels(rows, cx, cy, tan)) {
      if (!bodyMask(ux, uy)) continue;
      const [wx, wy] = xf.toWorld(ux, uy);
      put(L, wx + 1, wy + 1, '#33230b', 0.86);
      put(L, wx, wy, rampPick(PAL.gold, 0.56 + 0.34 * bright, Math.round(wx), Math.round(wy), 0.3), 0.98);
    }
  }

  // 太极鱼（阴鱼阳眼、阳鱼阴眼；整枚随帧旋转一周）
  const taijiA = TAU * p;
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const dx = lx, dy = ly - 11.5;
      const rr = Math.hypot(dx, dy);
      if (rr > 12.4) return null;
      if (rr > 10.6) {
        let gt = 0.66 - 0.38 * (dx / 12.4) - 0.40 * (dy / 12.4) + 0.08 * hp(p, 1, 0.3);
        if (Math.abs(rr - 11.5) < 0.6) gt -= 0.2;
        return rampPick(PAL.gold, clamp01(gt), x, y, 0.3);
      }
      const c = Math.cos(taijiA), s = Math.sin(taijiA);
      const tx = dx * c + dy * s, ty = -dx * s + dy * c;
      const xb = 4.4 * Math.sin((Math.PI * ty) / 10.6);
      const isLight = tx > xb;
      if (isLight) {
        if (Math.hypot(tx, ty + 5.3) < 2.1) return rampPick(DARK, clamp01(0.46 + 0.2 * (tx / 2.1)), x, y, 0.3);
        return rampPick(LIGHT, clamp01(ballLight(tx, ty, 0, 0, 10.6, 10.6) + 0.06), x, y, 0.35);
      }
      if (Math.hypot(tx, ty - 5.3) < 2.1) return '#f4fbf7';
      return rampPick(DARK, clamp01(0.30 + 0.62 * ballLight(tx, ty, 0, 0, 10.6, 10.6)), x, y, 0.35);
    });
  }, '#0b1218');

  // 金圈足
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (!(inEllipse(lx, ly, 0, 39.5, 16.5, 4.4) || (Math.abs(lx) <= 14.5 && ly >= 33 && ly <= 39.5))) return null;
      let gt = 0.62 - 0.38 * (lx / 16.5) - 0.2 * ((ly - 37) / 6) + 0.07 * hp(p, 1, 0.4);
      if (Math.abs(ly - 37.4) < 0.9) gt -= 0.24;
      if (ly > 41.2) gt -= 0.18;
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
    });
  }, INK_WARM);

  // 金口沿 + 封口金盖
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const lip = inEllipse(lx, ly, 0, -30, 12.0, 5.0);
      const cap = inEllipse(lx, ly, 0, -34.5, 9.2, 4.6) || inEllipse(lx, ly, 0, -38.5, 4.4, 3.2);
      if (!lip && !cap) return null;
      let gt;
      if (cap) gt = 0.66 - 0.36 * (lx / 9.2) - 0.24 * ((ly + 34.5) / 6);
      else gt = 0.66 - 0.38 * (lx / 12) - 0.24 * ((ly + 30) / 5);
      if (lip && Math.abs(ly + 32.2) < 0.9) gt -= 0.24;
      gt += 0.07 * hp(p, 1, 0.55);
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
    });
  }, INK_WARM);

  // 封印符纸（米金纸 + 朱砂抽象符纹，自瓶口垂至颈下，轻微飘动；不写可读文字）
  const flut = 1.2 * Math.sin(TAU * p + 0.4);
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      const fy = ly + 27.8;
      if (fy < -6 || fy > 12) return null;
      const off = flut * smooth(fy / 12) + 1.4 * Math.sin((fy / 12) * Math.PI);
      const ux = lx - off;
      if (Math.abs(ux) > 4.9) return null;
      if (fy < -4.5 || fy > 10.5 || Math.abs(ux) > 4.0) {
        return rampPick(PAL.gold, clamp01(0.68 - 0.34 * (ux / 5)), x, y, 0.3);
      }
      if (fy > -3 && fy < 8.6 && Math.abs(ux) < 2.6) {
        const stripe = Math.sin(fy * 1.3 + ux * 0.7) + Math.sin(ux * 1.8 - fy * 0.4);
        if (stripe > 0.55 || Math.abs(ux) < 0.7) return rampPick(PAL.red, clamp01(0.62 - 0.22 * (ux / 2.6)), x, y, 0.3);
      }
      return rampPick(['#8a6a2a', '#b89344', '#dcb866', '#f3d98c', '#fdeeb8', '#fffbe8'], clamp01(0.72 - 0.30 * (ux / 4) - 0.12 * (fy / 11) + 0.05 * bayer(x, y)), x, y, 0.32);
    });
  }, INK_WARM);

  // 二气前半
  ribbon(rbCyan, CYANQ, true);
  ribbon(rbFire, FIREQ, true);

  // 赤金气带上的火舌与冷青气带上的冰屑
  for (const idx of [48, 58]) {
    const q = rbFire[idx];
    if (q.front) {
      halo(L, q.x, q.y - 4, 9, 9, '#ff9e3d', 0.22, 1.6);
      flame(L, q.x, q.y - 1, 5.4, 9.5, p, PAL.fire, 0.8 + idx * 0.05);
    }
  }
  for (const idx of [16, 28]) {
    const q = rbCyan[idx];
    if (q.front) spark(L, q.x, q.y - 2, 2, '#c4fafc', '#ffffff', 0.88);
  }
  // 瓶顶二气灵粒（冷青 / 赤金交替上升）
  for (let k = 0; k < 6; k++) {
    const age = fract(p + k / 6);
    const px = 64 + (k - 2.5) * 7 + 5 * Math.sin(age * 4.4 + k * 1.9);
    const py = 27 - 16 * age;
    const alpha = Math.sin(Math.PI * Math.min(1, age * 1.05 + 0.04));
    if (alpha < 0.1) continue;
    if (k % 2 === 0) {
      halo(L, px, py, 5, 5, '#9fe3ff', 0.26 * alpha, 1.6);
      put(L, px, py, '#e6faff', alpha * 0.95);
    } else {
      halo(L, px, py, 5, 5, '#ff9e3d', 0.28 * alpha, 1.6);
      put(L, px, py, '#ffe08a', alpha * 0.95);
      put(L, px, py + 1, '#ff8a3c', alpha * 0.85);
    }
  }
  // 太极/八卦星芒
  const [gx, gy] = xf.toWorld(-2 + 3 * hp(p, 1, 0.2), 11.5);
  spark(L, gx, gy, 3, '#ffe38a', '#ffffff', 0.9);
  const kStar = Math.floor(p * 8 + 0.25) % 8;
  const ka = (kStar * TAU) / 8 + 0.25;
  const [bx0, by0] = xf.toWorld(18.2 * Math.cos(ka), 11 + 18.2 * Math.sin(ka));
  spark(L, bx0, by0, 2, '#ffe38a', '#ffffff', 0.82);
  // 绕瓶二气灵屑（冷青 / 赤金）
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.2;
    const px = 64 + 50 * Math.cos(a), py = 62 + bob + 45 * Math.sin(a);
    if (k % 2 === 0) mote(L, px, py, 1, '#c4fafc', '#9fe3ff', 0.24);
    else spark(L, px, py, 2, '#ffe38a', '#ffffff', 0.86);
  }
  return L;
}, {
  palette: '白瓷阳面 / 玄青阴面、旋转太极鱼、八组三爻八卦金纹、金颈箍/口沿/圈足/封盖、朱砂封符、冷青 + 赤金二气',
  motion: '悬浮 ±1.5px、轻摆 ±1.7°；冷青与赤金两条倾斜气带每循环绕瓶一周（后半绕到瓶后、前半自瓶前下方掠过），太极鱼同步旋转一周，八卦与瓶顶二气灵粒轮转明灭，赤金气带火舌摇曳。',
});

// ---------- 17 捣药杵 ----------
// 羊脂白玉短杵：一端粗圆杵头、一端收细握柄，玉面云纹/弦月、金箍、红绳穗；在浅青玉臼上方上下捣击，玉屑飞溅（臼仅承托，非宝物本体）。
item('daoyao-chu', '捣药杵', (f) => {
  const p = f / FRAMES;
  const L = makeLayer();
  halo(L, 64, 66, 52, 52, '#a6ebcd', 0.16, 1.6);
  halo(L, 64, 66, 45, 45, '#ffe9a6', 0.08, 1.8);
  const JADE = ['#183c37', '#2b5c52', '#447c6e', '#649d8c', '#8dbdab', '#b5dccb', '#dcf3e7', '#fbfffc'];
  const CELADON = ['#0c2420', '#143a33', '#1f5348', '#2e6f5f', '#43907a', '#62b398', '#8cd3b6', '#c2f0d9'];

  // 浅青玉臼（承托之器，非宝物本体）
  part(L, (P) => {
    fillWorld(P, 40, 92, 88, 120, (x, y) => {
      const dx = x - 64;
      const bowl = inEllipse(x, y, 64, 106, 21, 8.6) || (Math.pow(dx / 21.5, 2) + Math.pow((y - 108) / 8.6, 2) <= 1 && y >= 104);
      if (!bowl) return null;
      const inner = Math.pow(dx / 16.5, 2) + Math.pow((y - 104.5) / 5.4, 2) <= 1;
      if (inner) {
        if (y > 105.0 && Math.sin(dx * 1.9 + y * 1.1) > 0.1) {
          return rampPick(['#6f9f86', '#95c6a6', '#c2e8c8', '#e6fbe2', '#f8fff2'], clamp01(0.58 + 0.25 * hp(p, 2, 0.2 + dx * 0.06) + 0.1 * ((x - 64) / 16.5)), x, y, 0.4);
        }
        return rampPick(CELADON, clamp01(0.28 - 0.14 * (dx / 16.5) - 0.16 * ((y - 104.5) / 5.4)), x, y, 0.4);
      }
      let t = 0.56 - 0.38 * (dx / 21.5) - 0.26 * ((y - 106) / 11);
      if (y > 112) t -= 0.14;
      if (Math.pow(dx / 21.5, 2) + Math.pow((y - 106) / 8.6, 2) > 0.74 && y < 106.5) t += 0.22;
      if (y > 104.5 && y < 107.2 && Math.abs(dx) > 15 && Math.abs(dx) < 20) t += 0.12;
      return rampPick(CELADON, clamp01(t), x, y, 0.42);
    });
  }, '#081714');
  // 臼口暗金镶边（一小段）
  fillWorld(L, 42, 96, 86, 110, (x, y) => {
    const dx = x - 64;
    if (Math.pow(dx / 21.2, 2) + Math.pow((y - 106) / 8.9, 2) > 1) return null;
    if (Math.pow(dx / 20.4, 2) + Math.pow((y - 106) / 8.3, 2) <= 1) return null;
    if (y > 108.5) return null;
    return rampPick(PAL.goldDeep, clamp01(0.62 - 0.3 * (dx / 21) - 0.22 * ((y - 103) / 6)), x, y, 0.3);
  });
  // 药叶两片
  for (const [lx0, ly0, rot] of [[-9, 102, -0.6], [7, 102.5, 0.5]]) {
    const ang = rot + 0.12 * hp(p, 1, 0.4 + lx0 * 0.05);
    fillWorld(L, 64 + lx0 - 8, ly0 - 6, 64 + lx0 + 8, ly0 + 6, (x, y) => {
      const dx = x - (64 + lx0), dy = y - ly0, c = Math.cos(ang), s = Math.sin(ang);
      const u = (dx * c + dy * s) / 6.2, v = (-dx * s + dy * c) / 2.3;
      if (u * u + v * v > 1) return null;
      return rampPick(PAL.leaf, clamp01(0.72 - 0.32 * v - 0.2 * u), x, y, 0.35);
    });
  }

  // 玉杵：上上下下捣击（p=0 落杵、p=0.5 提起），轻微摆动
  const dy = 6 * Math.cos(TAU * p);
  const px = makeXf({ x: 64, y: 59 + dy, rot: 0.04 * hp(p, 1, 0.18) });
  const pestleHW = (ly) => {
    if (ly < -39.6 || ly > 39) return 0;
    if (ly < -32.4) return 5.4 * Math.sqrt(Math.max(0, 1 - Math.pow((ly + 36) / 3.6, 2)));
    if (ly <= 10) return 5.6 + 2.6 * clamp01((ly + 36) / 46);
    const k = (ly - 23) / 16;
    return 12.8 * Math.sqrt(Math.max(0, 1 - k * k));
  };
  part(L, (P) => {
    fillXf(P, px, 8, 8, 120, 120, (lx, ly, x, y) => {
      const hw = pestleHW(ly);
      if (hw <= 0.2 || Math.abs(lx) > hw) return null;
      let t = 0.58 - 0.42 * (lx / hw);
      t += 0.30 * Math.exp(-Math.pow((lx + hw * 0.42) / Math.max(1.4, hw * 0.24), 2));
      if (lx > hw * 0.52) t += 0.16 * smooth((lx - hw * 0.52) / (hw * 0.48));
      if (ly > 30) t -= 0.12 * smooth((ly - 30) / 9);
      // 玉面浅雕云纹
      if (spiralHit(lx, ly, -2, 24, 1.6, 7.6, 1.25, 0.5, 1, 1.3) || spiralHit(lx, ly, 3.5, 28, 1.2, 5.2, 1.0, 2.4, -1, 1.15)) t -= 0.14;
      return rampPick(JADE, clamp01(t), x, y, 0.46);
    });
  }, '#0c2420');

  // 金箍（握手处、杵颈）+ 弦月纹（玉兔捣药意象）+ 红绳缠柄
  fillXf(L, px, 8, 8, 120, 120, (lx, ly, x, y) => {
    const hw = pestleHW(ly);
    if (hw <= 0.2 || Math.abs(lx) > hw) return null;
    if (Math.abs(ly + 14.5) <= 2.3 || Math.abs(ly - 8.2) <= 2.0) {
      const cyb = Math.abs(ly + 14.5) <= 2.3 ? -14.5 : 8.2;
      let gt = 0.64 - 0.42 * (lx / hw) + 0.08 * hp(p, 1, 0.3);
      if (Math.abs(ly - cyb) > 1.5) gt -= 0.18;
      if (((Math.round(lx) + 40) % 4) === 0 && Math.abs(ly - cyb) < 1.5) gt -= 0.24;
      return rampPick(PAL.gold, clamp01(gt), x, y, 0.32);
    }
    if (inEllipse(lx, ly, -0.4, -24, 4.0, 4.0) && !inEllipse(lx, ly, 1.4, -24.8, 3.4, 3.4)) {
      return rampPick(PAL.gold, clamp01(0.74 - 0.24 * ((lx + 0.4) / 4) - 0.24 * ((ly + 24) / 4)), x, y, 0.25);
    }
    if (ly > -33.5 && ly < -29.5) {
      let rt = 0.58 - 0.40 * (lx / hw) + 0.22 * Math.exp(-Math.pow((lx + hw * 0.42) / 1.0, 2));
      const wrap = Math.abs((((ly * 2.2 + lx * 0.9) % 3) + 3) % 3 - 1.5);
      if (wrap < 0.55) rt -= 0.16;
      return rampPick(PAL.red, clamp01(rt), x, y, 0.35);
    }
    return null;
  });
  // 红穗
  const [ax, ay] = px.toWorld(5.2, -31.5);
  tassel(L, { x: ax, y: ay + 2, len: 15, spread: 7, count: 4, sway: 3.0, phase: p, ramp: PAL.red });

  // 落杵冲击波与玉屑（p≈0 落杵，随后 5 帧内扩散消散）
  if (p < 0.56) {
    const k = p / 0.56;
    const rxp = 13 + 27 * k, ryp = 5 + 9 * k;
    const alpha = Math.pow(1 - k, 0.8) * 0.92;
    halo(L, 64, 104, 24 + 12 * k, 12 + 6 * k, '#b6ffe0', 0.30 * (1 - k), 1.6);
    fillWorld(L, 64 - rxp - 2, 104 - ryp - 2, 64 + rxp + 2, 104 + ryp + 2, (x, y) => {
      const dx = (x - 64) / rxp, dy = (y - 104) / ryp;
      const d = Math.hypot(dx, dy);
      if (Math.abs(d - 1) > 0.075) return null;
      return [196, 255, 228, Math.round(255 * alpha * (0.62 + 0.38 * bayer(x, y)))];
    });
  }
  if (p < 0.5) {
    const ag = p / 0.5;
    for (let i = 0; i < 7; i++) {
      const vx = (i - 3) * 4.8;
      const cx = 64 + vx * ag * 2.7 + 2 * Math.sin(i * 1.9);
      const cy = 101 - (9 + (i % 3) * 3.5) * ag * 2.0 + 17 * ag * ag;
      const al = Math.min(1, (1 - ag) * 1.9);
      if (al <= 0.06) continue;
      put(L, cx, cy, i % 2 ? '#eaf7ee' : '#b5dccb', al * 0.96);
      put(L, cx + 1, cy, '#8dbdab', al * 0.9);
      put(L, cx, cy + 1, '#447c6e', al * 0.85);
      if (i % 2 === 0) halo(L, cx, cy, 4.5, 4.5, '#a6ebcd', 0.25 * al, 1.6);
    }
  }
  // 杵头星芒与灵屑
  const [gx, gy] = px.toWorld(-4 + 5 * hp(p, 1, 0.25), 24 + 4 * hp(p, 1, 0.6));
  spark(L, gx, gy, 4, '#e2fff2', '#ffffff', 0.92);
  const [g2x, g2y] = px.toWorld(-2, -22 + 3 * hp(p, 1, 0.45));
  if (hp(p, 1, 0.45) > -0.2) spark(L, g2x, g2y, 2, '#e2fff2', '#ffffff', 0.8);
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.6;
    const qx = 64 + 50 * Math.cos(a), qy = 62 + 46 * Math.sin(a);
    if (k % 2 === 0) spark(L, qx, qy, 2, '#c2f0d9', '#ffffff', 0.86);
    else mote(L, qx, qy, 1, '#e2fff2', '#a6ebcd', 0.25);
  }
  return L;
}, {
  palette: '羊脂白玉短杵（青白阴影/暖白高光，玉面云纹/弦月）、金箍、红绳穗；浅青玉臼与药叶、金线口沿',
  motion: '玉杵上下捣击 12px 行程（p=0 落杵、p=0.5 提起）并轻摆 ±2.3°；落杵时玉屑飞溅、翠白冲击环扩散，杵头星芒游走，玉屑灵点绕行。',
});

// ---------- 18 随心铁杆兵 ----------
// 六耳猕猴的随心铁杆兵：较混铁棍纤细，暗铁色长杆 + 暗金缠枝云纹 + 回纹腰环 + 两端暗金如意云头箍（錾云纹）；与亮金红缨的金箍棒明确区分。
item('suixin-tieguan-bing', '随心铁杆兵', (f) => {
  const p = f / FRAMES;
  const bob = 1.8 * hp(p, 1, 0.15);
  const A = -1.02 + 0.05 * hp(p, 1, 0.06);
  const xf = makeXf({ x: 64, y: 64 + bob, rot: A });
  const L = makeLayer();
  halo(L, 64, 62 + bob, 50, 51, '#ffd76b', 0.13, 1.8);
  halo(L, 64, 62 + bob, 44, 46, '#9fc8ff', 0.06, 2.0);
  const IRON = ['#070b10', '#0e141b', '#17212a', '#24323e', '#354756', '#4c6070', '#6b8090', '#93a7b5', '#c4d3dc'];
  const DGOLD = ['#1d1207', '#32200a', '#4c3010', '#6b4518', '#8c5e22', '#ad7b30', '#cfa04a', '#efc574', '#ffeca8'];

  // 杆身：黑铁 + 暗金缠枝云纹 + 腰环回纹
  part(L, (P) => {
    fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
      if (Math.abs(lx) > 44) return null;
      const hw = 6.0 + 1.0 * smooth((Math.abs(lx) - 30) / 10);
      if (Math.abs(ly) > hw) return null;
      let t = 0.56 - 0.42 * (ly / hw);
      t += 0.22 * Math.exp(-Math.pow((ly + hw * 0.42) / 1.2, 2));
      // 暗金缠枝云纹（两组斜向金线交织）
      const s1 = Math.abs(((((lx * 0.17 + ly * 0.55) % 1) + 1) % 1) - 0.5);
      const s2 = Math.abs(((((lx * 0.17 - ly * 0.55) % 1) + 1) % 1) - 0.5);
      if (s1 < 0.085 || s2 < 0.075) {
        let gt = 0.62 - 0.40 * (ly / hw) + 0.09 * Math.sin(lx * 0.7 + TAU * p);
        if (Math.abs(ly) > hw - 1.2) gt -= 0.2;
        return rampPick(DGOLD, clamp01(gt), x, y, 0.32);
      }
      // 腰环暗金回纹
      if (Math.abs(lx) < 5.6) {
        let gt = 0.64 - 0.42 * (ly / hw) + 0.07 * hp(p, 1, 0.25);
        if (Math.abs(ly) < 1.1) gt -= 0.24;
        if (((Math.round(ly) + 20) % 3 === 0) && Math.abs(lx) < 4.4) gt -= 0.22;
        return rampPick(DGOLD, clamp01(gt), x, y, 0.32);
      }
      return rampPick(IRON, clamp01(t), x, y, 0.42);
    });
  }, INK);
  // 两端暗金如意云头箍 + 云纹錾刻
  for (const sgn of [-1, 1]) {
    part(L, (P) => {
      fillXf(P, xf, 8, 8, 120, 120, (lx, ly, x, y) => {
        const au = Math.abs(lx);
        let inCap = false;
        if (au >= 42.5 && au <= 56.5) {
          let hw;
          if (au <= 52.5) hw = 7.8 + 1.2 * Math.sin(Math.PI * clamp01((au - 43) / 9.5));
          else { const k = (au - 52.5) / 4.0; hw = 7.8 * Math.sqrt(Math.max(0, 1 - k * k)); }
          if (Math.abs(ly) <= hw + 0.2) inCap = true;
        } else if (inEllipse(lx, ly, sgn * 54.3, 0, 3.4, 3.8)) inCap = true;
        if (!inCap) return null;
        const u = lx * sgn, v = ly;
        let gt = 0.66 - 0.40 * (v / 8.2) + 0.10 * Math.cos((au - 48) * 0.5) - 0.16 * smooth((au - 51) / 6) + 0.06 * hp(p, 1, 0.3 + sgn * 0.2);
        if (Math.abs(au - 45.2) < 0.85 || Math.abs(au - 52.6) < 0.85) gt -= 0.24;
        // 如意云纹錾刻（铁色凹槽）
        if (spiralHit(u, v, 48.9, 0, 1.5, 5.0, 1.25, 0.5, 1, 1.35) || spiralHit(u, v, 48.9, 0, 1.2, 4.4, 1.1, 3.4, -1, 1.1)) {
          return rampPick(IRON, clamp01(0.34 - 0.22 * (v / 8) + 0.16), x, y, 0.35);
        }
        return rampPick(DGOLD, clamp01(gt), x, y, 0.34);
      });
    }, INK);
  }
  // 流光 + 暗金灵屑
  const gu = -36 + 72 * (0.5 + 0.5 * hp(p, 1, 0.25));
  const [gx, gy] = xf.toWorld(gu, -5.2);
  spark(L, gx, gy, 3 + Math.round(1.2 * (0.5 + 0.5 * hp(p, 1, 0.4))), '#ffe9b0', '#ffffff', 0.9);
  for (let k = 0; k < 2; k++) {
    const bright = 0.5 + 0.5 * Math.cos(TAU * (p - k * 0.5));
    if (bright < 0.45) continue;
    const [sx, sy] = xf.toWorld(k === 0 ? -49 : 49, -4);
    spark(L, sx, sy, 2 + (bright > 0.8 ? 1 : 0), '#fff3b0', '#ffffff', 0.6 + 0.3 * bright);
  }
  for (let k = 0; k < 4; k++) {
    const a = TAU * (p + k / 4) + 0.5;
    const px = 64 + 49 * Math.cos(a), py = 62 + bob + 46 * Math.sin(a);
    if (k % 2 === 0) spark(L, px, py, 2, '#ffe38a', '#ffffff', 0.88);
    else mote(L, px, py, 1, '#efc574', '#c98a4a', 0.24);
  }
  return L;
}, {
  palette: '暗铁色长杆 + 暗金缠枝云纹 + 暗金回纹腰环、两端暗金如意云头箍（錾云纹）',
  motion: '悬浮 ±1.8px、绕心摆动 ±2.9°；流光沿杆扫过，两端云头金箍交替闪光，暗金灵屑绕杆公转；整体较混铁棍纤细华贵，与金箍棒亮金红缨明确区分。',
});

// __ITEMS_END__

// ============================================================================
// 11. 预览图构建
// ============================================================================

const UI = {
  bg: '#061215', panel: '#0c1e23', panel2: '#0a191d', line: '#1c3a41', lineSoft: '#142b30',
  gold: '#e6b85a', goldDim: '#9a7a38', text: '#efe4c8', dim: '#8ea5a5', dim2: '#5f777a',
  jade: '#6fd3b1', ink: '#061215',
};

function buildStrip(itemDef, frames) {
  const cols = 5, rows = 2;
  const cellW = 256, cellH = 256, gapX = 12, gapY = 12;
  const left = 28, top = 74, bottom = 24;
  const W = left + cols * cellW + (cols - 1) * gapX + left;
  const H = top + rows * (cellH + 18) + (rows - 1) * gapY + bottom;
  const L = newCanvas(W, H, UI.bg);
  // 顶部标题
  rect(L, 28, 22, 4, 30, UI.gold);
  drawText(L, `#${String(itemDef.index + 1).padStart(2, '0')}  ${itemDef.id}`, 44, 22, 3, UI.gold, '#3a2a10');
  drawText(L, 'TREASURE IDLE LOOP  /  10 FRAMES  /  128X128  /  9 FPS  /  2X NEAREST  /  RGBA', 44, 50, 1, UI.dim);
  drawText(L, 'XIXING WENDAO - TREASURE CODEX', W - 28 - textWidth('XIXING WENDAO - TREASURE CODEX', 1), 50, 1, UI.dim2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const x = left + c * (cellW + gapX), y = top + r * (cellH + 18 + gapY);
      rect(L, x - 2, y - 2, cellW + 4, cellH + 4, UI.line);
      rect(L, x, y, cellW, cellH, UI.panel);
      blitFrame(L, frames[idx], x, y, 2);
      drawText(L, `F${idx}`, x + 2, y - 14, 1, idx === 0 ? UI.gold : UI.dim);
      drawText(L, `P=${(idx / FRAMES).toFixed(1)}`, x + cellW - 2 - textWidth(`P=${(idx / FRAMES).toFixed(1)}`, 1), y - 14, 1, UI.dim2);
    }
  }
  return L;
}

function buildContactSheet(items, framesMap, posters) {
  const cols = 3, rows = Math.ceil(items.length / cols);
  const cellW = 544, cellH = 300, gap = 16, left = 28, top = 84, bottom = 30;
  const W = left * 2 + cols * cellW + (cols - 1) * gap;
  const H = top + rows * cellH + (rows - 1) * gap + bottom;
  const L = newCanvas(W, H, UI.bg);
  // 顶栏
  rect(L, 0, 0, W, 68, '#081a1e');
  rect(L, 0, 68, W, 1, UI.line);
  rect(L, 28, 20, 5, 34, UI.gold);
  drawText(L, 'XIXING WENDAO  /  TREASURE CODEX', 46, 18, 3, UI.gold, '#3a2a10');
  drawText(L, '18 ORIGINAL PIXEL TREASURES - IDLE LOOPS - 128X128 FRAMES - 9 FPS - 2X NEAREST - DARK BG', 46, 48, 1, UI.dim);
  drawText(L, '18 / 18', W - 28 - textWidth('18 / 18', 2), 26, 2, UI.jade);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const c = i % cols, r = Math.floor(i / cols);
    const x = left + c * (cellW + gap), y = top + r * (cellH + gap);
    rect(L, x, y, cellW, cellH, UI.panel);
    rectLine(L, x, y, cellW, cellH, UI.line);
    // 金色角标
    rect(L, x, y, 12, 2, UI.goldDim); rect(L, x, y, 2, 12, UI.goldDim);
    rect(L, x + cellW - 12, y, 12, 2, UI.goldDim); rect(L, x + cellW - 2, y, 2, 12, UI.goldDim);
    drawText(L, `${String(i + 1).padStart(2, '0')}`, x + 10, y + 8, 2, UI.gold);
    drawText(L, it.id, x + 42, y + 10, 2, UI.text);
    const poster = posters[i];
    const lab = `F0 / F${poster}`;
    drawText(L, lab, x + cellW - 10 - textWidth(lab, 1), y + 15, 1, UI.dim);
    const fx = x + 12, fy = y + 32;
    rect(L, fx - 1, fy - 1, 258, 258, UI.lineSoft);
    rect(L, fx, fy, 256, 256, UI.panel2);
    blitFrame(L, framesMap[it.id][0], fx, fy, 2);
    const sx = x + 12 + 256 + 8;
    rect(L, sx - 1, fy - 1, 258, 258, UI.lineSoft);
    rect(L, sx, fy, 256, 256, UI.panel2);
    blitFrame(L, framesMap[it.id][poster], sx, fy, 2);
  }
  // 页脚
  drawText(L, 'FRAMES SHOWN: F0 + PEAK-DIFF FRAME  |  1X ALL-FRAME SHEET & 48/64PX THUMB CHECKS IN docs/treasure-art/', left, H - 22, 1, UI.dim2);
  return L;
}

function buildAllFrames1x(items, framesMap) {
  const labelW = 172, cell = 128, gap = 2, left = 20, top = 64, rowGap = 6, bottom = 20;
  const W = left + labelW + FRAMES * (cell + gap) + left;
  const H = top + items.length * (cell + rowGap) + bottom;
  const L = newCanvas(W, H, UI.bg);
  rect(L, 0, 0, W, 50, '#081a1e');
  rect(L, 0, 50, W, 1, UI.line);
  rect(L, left, 14, 4, 26, UI.gold);
  drawText(L, 'ALL 18 TREASURES  /  10 FRAMES EACH  /  1X NATIVE (128X128)', left + 14, 14, 2, UI.gold);
  drawText(L, 'F0 ... F9  ->  SEAMLESS LOOP TO F0', W - left - textWidth('F0 ... F9  ->  SEAMLESS LOOP TO F0', 1), 30, 1, UI.dim);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const y = top + i * (cell + rowGap);
    rect(L, left, y, W - left * 2, cell, i % 2 ? UI.panel2 : UI.panel);
    drawText(L, `#${String(i + 1).padStart(2, '0')}`, left + 8, y + 16, 2, UI.gold);
    drawText(L, it.id, left + 8, y + 46, 1, UI.text);
    drawText(L, `${FRAMES}F 128X128`, left + 8, y + 60, 1, UI.dim2);
    for (let f = 0; f < FRAMES; f++) {
      const x = left + labelW + f * (cell + gap);
      if (f === 0) rect(L, x - 1, y, 1, cell, UI.goldDim);
      blitFrame(L, framesMap[it.id][f], x, y, 1);
    }
  }
  return L;
}

function buildThumbnails(items, framesMap, posters) {
  // 每个单元格：48px 原生、48px×3 放大、64px 原生、64px×2 放大
  const cols = 3, rows = Math.ceil(items.length / cols);
  const cellW = 484, cellH = 208, gap = 14, left = 24, top = 76, bottom = 24;
  const W = left * 2 + cols * cellW + (cols - 1) * gap;
  const H = top + rows * cellH + (rows - 1) * gap + bottom;
  const L = newCanvas(W, H, UI.bg);
  rect(L, 0, 0, W, 62, '#081a1e');
  rect(L, 0, 62, W, 1, UI.line);
  rect(L, left, 16, 4, 30, UI.gold);
  drawText(L, 'THUMBNAIL READABILITY CHECK  /  48PX & 64PX NATIVE + ZOOM', left + 14, 15, 2, UI.gold);
  drawText(L, 'NO RESAMPLING IN THE NATIVE TILES: EACH TILE IS THE EXACT PIXELS SHOWN AT 48PX / 64PX', left + 14, 40, 1, UI.dim);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const c = i % cols, r = Math.floor(i / cols);
    const x = left + c * (cellW + gap), y = top + r * (cellH + gap);
    rect(L, x, y, cellW, cellH, UI.panel);
    rectLine(L, x, y, cellW, cellH, UI.line);
    drawText(L, `#${String(i + 1).padStart(2, '0')}  ${it.id}`, x + 10, y + 8, 1, UI.gold);
    drawText(L, `F${posters[i]}`, x + cellW - 10 - textWidth(`F${posters[i]}`, 1), y + 8, 1, UI.dim);
    const fr = framesMap[it.id][posters[i]];
    const t48 = shrinkFrame(fr, 48), t64 = shrinkFrame(fr, 64);
    // 48 native
    let gx = x + 12, gy = y + 30;
    rect(L, gx - 2, gy - 2, 52, 52, UI.lineSoft);
    blitFrame(L, t48, gx, gy, 1);
    drawText(L, '48', gx + 2, gy + 56, 1, UI.dim2);
    // 48 * 3
    gx = x + 76;
    rect(L, gx - 2, gy - 2, 148, 148, UI.lineSoft);
    rect(L, gx, gy, 144, 144, UI.panel2);
    blitFrame(L, t48, gx, gy, 3);
    drawText(L, '48 X3', gx + 2, gy + 152, 1, UI.dim2);
    // 64 native
    gx = x + 238;
    rect(L, gx - 2, gy - 2, 68, 68, UI.lineSoft);
    blitFrame(L, t64, gx, gy, 1);
    drawText(L, '64', gx + 2, gy + 72, 1, UI.dim2);
    // 64 * 2
    gx = x + 316;
    rect(L, gx - 2, gy - 2, 132, 132, UI.lineSoft);
    rect(L, gx, gy, 128, 128, UI.panel2);
    blitFrame(L, t64, gx, gy, 2);
    drawText(L, '64 X2', gx + 2, gy + 136, 1, UI.dim2);
  }
  return L;
}

// ============================================================================
// 12. 精灵表、映射与主流程
// ============================================================================

function renderItemFrames(itemDef) {
  const frames = [];
  for (let f = 0; f < FRAMES; f++) {
    const layer = itemDef.draw(f);
    if (!layer || layer.w !== FRAME || layer.h !== FRAME) throw new Error(`${itemDef.id}: draw() 未返回 128×128 图层`);
    frames.push(layer);
  }
  return frames;
}

function buildSheet(frames) {
  const sheet = makeLayer(FRAME * FRAMES, FRAME);
  for (let f = 0; f < FRAMES; f++) {
    const fr = frames[f];
    for (let y = 0; y < FRAME; y++) {
      const srcOff = y * FRAME * 4;
      const dstOff = (y * FRAME * FRAMES + f * FRAME) * 4;
      sheet.data.set(fr.data.subarray(srcOff, srcOff + FRAME * 4), dstOff);
    }
  }
  return sheet;
}

function pickPoster(frames) {
  let best = 1, bestDiff = -1;
  for (let f = 1; f < FRAMES; f++) {
    const d = diffFrames(frames[0], frames[f]);
    const score = d.opaque * 1.2 + d.all * 0.25;
    if (score > bestDiff) { bestDiff = score; best = f; }
  }
  return best;
}

function expectedMapping() {
  const out = {};
  for (const it of ITEMS) {
    out[it.id] = { sheet: `treasures/${it.id}_idle_10f.png`, frameWidth: FRAME, frameHeight: FRAME, frames: FRAMES, fps: FPS, loop: true };
  }
  return out;
}

// 仅向 config/asset_map.json 追加/校正 treasureAnimations；不重排、不改写任何其它键与字节。
function updateAssetMap() {
  const raw = readFileSync(ASSET_MAP_PATH, 'utf8');
  const expected = expectedMapping();
  const parsed = JSON.parse(raw);
  if (parsed.treasureAnimations && JSON.stringify(parsed.treasureAnimations) === JSON.stringify(expected)) {
    return 'unchanged';
  }
  const block = `"treasureAnimations": ${JSON.stringify(expected, null, 2).split('\n').map((l, i) => (i === 0 ? l : '  ' + l)).join('\n')}`;
  let next;
  const keyRe = /"treasureAnimations"\s*:\s*\{/;
  const m = keyRe.exec(raw);
  if (m && parsed.treasureAnimations !== undefined) {
    // 定位该键值的配对花括号（处理字符串与转义），只替换这一个块
    let i = raw.indexOf('{', m.index), depth = 0, inStr = false, esc = false, end = -1;
    for (; i < raw.length; i++) {
      const ch = raw[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) throw new Error('asset_map.json: treasureAnimations 块括号不匹配');
    next = raw.slice(0, m.index) + block + raw.slice(end + 1);
  } else {
    const idx = raw.lastIndexOf('}');
    if (idx < 0) throw new Error('asset_map.json: 无法定位顶层对象结尾');
    const before = raw.slice(0, idx).replace(/\s*$/, '');
    next = before + ',\n  ' + block.split('\n').join('\n  ') + '\n}\n';
  }
  // 安全校验：解析结果必须深度相等，且原有键逐一不变
  const after = JSON.parse(next);
  for (const k of Object.keys(parsed)) {
    if (k === 'treasureAnimations') continue;
    if (JSON.stringify(parsed[k]) !== JSON.stringify(after[k])) throw new Error(`asset_map.json: 追加后键 ${k} 发生变化，已中止写入`);
  }
  if (JSON.stringify(after.treasureAnimations) !== JSON.stringify(expected)) throw new Error('asset_map.json: treasureAnimations 校验失败');
  writeFileSync(ASSET_MAP_PATH, next, 'utf8');
  return 'updated';
}

async function main() {
  const args = process.argv.slice(2);
  const onlyArg = args.find((a) => a.startsWith('--only='));
  const only = onlyArg ? onlyArg.slice(7).split(',').map((s) => s.trim()).filter(Boolean) : null;
  const noPreviews = args.includes('--no-previews');

  ITEMS.forEach((it, i) => { it.index = i; });
  if (!onlyArg && ITEMS.length !== 18) throw new Error(`内部错误：ITEMS 应为 18 件，当前 ${ITEMS.length} 件`);
  if (only) {
    for (const id of only) if (!ITEMS.some((it) => it.id === id)) throw new Error(`未知宝物 id: ${id}`);
  }

  mkdirSync(ASSETS_DIR, { recursive: true });
  mkdirSync(STRIP_DIR, { recursive: true });

  const targets = only ? ITEMS.filter((it) => only.includes(it.id)) : ITEMS;
  const framesMap = {};
  for (const it of targets) {
    const frames = renderItemFrames(it);
    framesMap[it.id] = frames;
    const poster = pickPoster(frames);
    it.poster = poster;
    const sheet = buildSheet(frames);
    const png = encodePNG(sheet.w, sheet.h, sheet.data);
    writeFileSync(join(ASSETS_DIR, `${it.id}_idle_10f.png`), png);
    const strip = buildStrip(it, frames);
    writeFileSync(join(STRIP_DIR, `${it.id}_2x5.png`), encodePNG(strip.w, strip.h, strip.data));
    console.log(`  [${String(it.index + 1).padStart(2, '0')}] ${it.id.padEnd(20)} ${String(png.length).padStart(6)} bytes  poster=F${poster}`);
  }

  if (!only) {
    const mapState = updateAssetMap();
    console.log(`asset_map.json: ${mapState}`);
    if (!noPreviews) {
      const posters = ITEMS.map((it) => it.poster);
      const contact = buildContactSheet(ITEMS, framesMap, posters);
      writeFileSync(join(DOC_DIR, 'preview-contact-sheet.png'), encodePNG(contact.w, contact.h, contact.data));
      const all1x = buildAllFrames1x(ITEMS, framesMap);
      writeFileSync(join(DOC_DIR, 'preview-all-frames-1x.png'), encodePNG(all1x.w, all1x.h, all1x.data));
      const thumbs = buildThumbnails(ITEMS, framesMap, posters);
      writeFileSync(join(DOC_DIR, 'preview-thumbnails.png'), encodePNG(thumbs.w, thumbs.h, thumbs.data));
      console.log(`previews: contact ${contact.w}x${contact.h}, all1x ${all1x.w}x${all1x.h}, thumbs ${thumbs.w}x${thumbs.h}, 18 strips`);
    }
  } else {
    console.log(`--only 模式：仅输出 ${targets.length} 件精灵表与单件 2×5 strip（未改 asset_map / 未重建联系表）`);
  }
}

main().catch((err) => {
  console.error('生成失败：' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
