/**
 * 战斗特效执行器（issue #1 · 打斗表现体系）。
 *
 * 设计约定：
 * - 全部图元都是「低分辨率像素遮罩纹理 + 最近邻过滤 + 整数倍/任意缩放 + tint 着色」，
 *   由 Canvas 逐像素写出硬边透明像素（无抗锯齿、无写实粒子、无体积光、无血腥）；
 * - 43 种 FxShape 用同一套像素图元（星、环、弧、条、火焰、水波、风线、云团、爪痕、羽、叶、根、
 *   十字、盾、光柱、剑影、符文环、道具剪影等）组合构图，按 color / color2 / color3 分层着色；
 * - 所有临时对象都显式设置 depth（300–360，低于题目 UI 的 400、结算 600），在生命周期结束时
 *   destroy；scene 非 active / 已 shutdown 时安全退出；
 * - 所有构图都限制在以参数 safeArea 为边界的包围盒内：先按形状的半径倍率（extX/extY）计算
 *   最大半宽/半高，超界时收缩半径并把中心平移回安全区，再开始生成图元；
 * - lowEnd 时 count 裁剪为 min(maxParticles ?? 4, count)，并减少非必要的装饰层；
 * - reducedMotion 时只画一个约 80ms 的白色像素闪光（无位移/粒子），或由场景自行处理闪白；
 * - assetKey（或 preset.asset）命中已有纹理时用单张素材图覆盖程序化形状；
 * - durationMs 可覆盖 preset.duration（调用方传入已缩放好的最终展示时长，例如 lowEnd.durationScale）；
 *   reducedMotion 仍强制 80ms 短闪；不传时保持旧行为。固定 delay 不参与缩放；
 * - 运行时统计（run/对象/tween 计数与最后一次运行信息）通过 getCombatFxRuntimeStats() /
 *   resetCombatFxRuntimeStats() 暴露，返回可 JSON 序列化的快照，供 CombatScene debug 与 E2E 使用；
 * - 本文件只用 `import type Phaser`：Phaser 运行时在 Node 中会因缺少 window 无法导入，
 *   这样纯函数（clampFxRect / resolveCombatFxPlan / 计数与时长解析等）可被 vitest（node 环境）直接导入。
 *   BlendModes / FilterMode 使用 Phaser 3.90 的数值常量（NORMAL=0、ADD=1、SCREEN=3；FilterMode.NEAREST=1）。
 */
import type Phaser from 'phaser';
import type { FxPreset, FxShape, SafeArea } from '../domain/rpg/presentationTypes';
import { FONTS } from './theme';

// ---------------------------------------------------------------------------
// 对外类型 / 常量
// ---------------------------------------------------------------------------

export interface FxSpawnOptions {
  /** 演出安全区；默认 { x: 72, y: 132, width: 1136, height: 472 }（避开顶部 HUD 与底部行动菜单）。 */
  safeArea?: SafeArea;
  /** 朝向：1 向右（我方），-1 向左（敌方）；影响运动/弧光/镜像。 */
  facing?: 1 | -1;
  /** 减弱动效：只做一个约 80ms 的极短闪白（或由场景自行处理）；不做位移与粒子。 */
  reducedMotion?: boolean;
  /** 低端机：count 裁剪到 min(maxParticles ?? 4, count)，减少装饰层。 */
  lowEnd?: boolean;
  /** 低端机粒子上限；若传入则无论 lowEnd 与否都会作为 count 上限。 */
  maxParticles?: number;
  /**
   * 调用方已缩放好的最终展示时长（毫秒；例如已乘 lowEnd.durationScale），用于覆盖 preset.duration。
   * 仍会钳制在 [90, 4000]；非法/缺省时回退到 preset.duration 的旧行为。
   * reducedMotion 优先：无论是否传入 durationMs 都只做 80ms 短闪；delay 不参与缩放。
   */
  durationMs?: number;
  /** 强度（默认 1，钳制在 0.5–2）：缩放主图元尺寸与数量，保持上限。 */
  intensity?: number;
  /** asset_map.fx 解析后的纹理 key；纹理存在时以单张素材图覆盖程序化形状。 */
  assetKey?: string;
  /** 素材图是否随敌方演出水平镜像（程序化形状仍由 facing 控制，不受此项影响）。 */
  mirrorAssetX?: boolean;
  /**
   * 特效基准 depth：默认 320（战斗特效落在 300–360，低于题目 UI 400 / 结算 600）；
   * 场景可显式覆盖（例如环境层传 80 使其位于角色之后），统一钳制在 0–360。
   */
  depth?: number;
  /** 生命周期结束（或 reducedMotion 短闪结束）后回调一次；scene 已 shutdown 时不回调。 */
  onComplete?: () => void;
}

/** 轴对齐矩形（特效包围盒 / clampFxRect 输入输出）。 */
export interface FxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 运行时统计中的“最后一次运行”信息（可 JSON 序列化）。 */
export interface CombatFxLastRunStats {
  /** 解析后的形状（未知 shape 回退为 impact-star）。 */
  shape: FxShape;
  /** 实际使用的素材 key；程序化路径与 reducedMotion 短闪为 null。 */
  asset: string | null;
  /** 最终图元/粒子数量（素材路径与 reducedMotion 短闪为 0）。 */
  count: number;
  lowEnd: boolean;
  /** 最终展示时长（已应用 durationMs 覆盖、reduced 80ms 与边界钳制）。 */
  durationMs: number;
  /** 本次运行创建过的图元总数（销毁后保留，用于回收核对）。 */
  objects: number;
}

/** 战斗特效运行时统计快照（可 JSON 序列化；每次调用返回独立副本）。 */
export interface CombatFxRuntimeStats {
  runsStarted: number;
  runsCompleted: number;
  runsAborted: number;
  activeRuns: number;
  objectsCreated: number;
  objectsDestroyed: number;
  objectsActive: number;
  peakObjects: number;
  tweensCreated: number;
  tweensActive: number;
  lastRun: CombatFxLastRunStats | null;
}

/** 默认演出安全区：避开顶部 HUD（0–108）与底部行动菜单（640–720）及两侧按钮。 */
export const DEFAULT_FX_SAFE_AREA: SafeArea = { x: 72, y: 132, width: 1136, height: 472 };

/** 战斗特效层默认区间下限（高于场景背景/角色/环境层；显式 depth 覆盖时可低于此值）。 */
export const FX_MIN_DEPTH = 300;
/** 特效层 depth 上限（低于题目气泡 400 与结算 600）。 */
export const FX_MAX_DEPTH = 360;

/** 所有程序化纹理 key 的统一前缀。 */
export const COMBAT_FX_TEXTURE_PREFIX = 'cfx-';

/** preset.duration 钳制下限（毫秒）。 */
export const FX_MIN_DURATION_MS = 90;
/** preset.duration / durationMs 钳制上限（毫秒）。 */
export const FX_MAX_DURATION_MS = 4000;
/** reducedMotion 的固定展示时长（毫秒；优先于 durationMs）。 */
export const FX_REDUCED_DURATION_MS = 80;
/** 默认特效基准 depth。 */
export const FX_DEFAULT_DEPTH = 320;
/** lowEnd 未显式传 maxParticles 时的粒子上限。 */
export const FX_LOW_END_MAX_PARTICLES = 4;

export type FxBlendName = 'ADD' | 'SCREEN' | 'NORMAL';

// Phaser 3.90 枚举数值：见 node_modules/phaser/src/renderer/BlendModes.js 与 src/textures/const.js。
const BLEND_NORMAL = 0 as Phaser.BlendModes;
const BLEND_ADD = 1 as Phaser.BlendModes;
const BLEND_SCREEN = 3 as Phaser.BlendModes;
const FILTER_NEAREST = 1 as Phaser.Textures.FilterMode;

const BLEND_BY_NAME: Record<FxBlendName, Phaser.BlendModes> = {
  NORMAL: BLEND_NORMAL,
  ADD: BLEND_ADD,
  SCREEN: BLEND_SCREEN,
};

// ---------------------------------------------------------------------------
// 纯数学 / 颜色 / 安全区工具（无 Phaser 运行时依赖，可被 node 单测复用）
// ---------------------------------------------------------------------------

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readSafeArea(input?: SafeArea | null): SafeArea {
  if (!input || typeof input !== 'object') return { ...DEFAULT_FX_SAFE_AREA };
  const x = finiteNumber(input.x, DEFAULT_FX_SAFE_AREA.x);
  const y = finiteNumber(input.y, DEFAULT_FX_SAFE_AREA.y);
  const width = Math.max(0, finiteNumber(input.width, DEFAULT_FX_SAFE_AREA.width));
  const height = Math.max(0, finiteNumber(input.height, DEFAULT_FX_SAFE_AREA.height));
  return { x, y, width, height };
}

/**
 * 纯函数：把轴对齐矩形钳制到安全区。
 * - 尺寸超过安全区时先收缩到安全区大小（保持左上对齐安全区，即中心回到安全区中心）；
 * - 否则保持宽高不变，仅平移 x / y 使其完全落入安全区；
 * - 非法数值安全回退（宽高非有限/负值按 0，位置非有限居中）。
 */
export function clampFxRect(rect: FxRect, safeArea: SafeArea = DEFAULT_FX_SAFE_AREA): FxRect {
  const safe = readSafeArea(safeArea);
  const width = clampNumber(finiteNumber(rect?.width, 0), 0, safe.width);
  const height = clampNumber(finiteNumber(rect?.height, 0), 0, safe.height);
  const rawX = finiteNumber(rect?.x, safe.x + (safe.width - width) / 2);
  const rawY = finiteNumber(rect?.y, safe.y + (safe.height - height) / 2);
  const x = clampNumber(rawX, safe.x, safe.x + safe.width - width);
  const y = clampNumber(rawY, safe.y, safe.y + safe.height - height);
  return { x, y, width, height };
}

export interface CombatFxDurationInput {
  /** preset.duration（任意值；缺省/非法时回退到 fallbackDuration）。 */
  duration?: unknown;
  /** 形状默认时长（毫秒）。 */
  fallbackDuration: number;
  /** 调用方已缩放好的最终展示时长（毫秒）；非法值忽略，回退到 preset.duration。 */
  durationMs?: unknown;
  /** 减弱动效：强制 80ms 短闪（优先级最高，覆盖 durationMs）。 */
  reducedMotion?: boolean;
}

export interface CombatFxDurationResolution {
  /** preset.duration 经 [90, 4000] 钳制后的原时长（未应用 durationMs / reducedMotion）。 */
  rawDurationMs: number;
  /** 最终展示时长（已应用 durationMs 覆盖、reduced 80ms 与 [90, 4000] 钳制）。 */
  durationMs: number;
  /** 是否由 reducedMotion 强制为 80ms。 */
  reduced: boolean;
  /** 最终时长是否来自 durationMs 覆盖（reduced 或非法覆盖时为 false）。 */
  overridden: boolean;
}

/**
 * 纯函数：解析最终展示时长。
 * - preset.duration 非法时回退 fallbackDuration，再钳制到 [90, 4000]（旧行为）；
 * - durationMs 为有限数字时覆盖原时长并同样钳制；非法/缺省时保持旧行为；
 * - reducedMotion 优先：始终 80ms（忽略 durationMs）；
 * - 不涉及 delay（固定延迟由调用方另行钳制，不随 durationMs 缩放）。
 */
export function resolveCombatFxDuration(input: CombatFxDurationInput): CombatFxDurationResolution {
  const fallback = clampNumber(finiteNumber(input?.fallbackDuration, FX_MIN_DURATION_MS), FX_MIN_DURATION_MS, FX_MAX_DURATION_MS);
  const rawDurationMs = clampNumber(
    finiteNumber(input?.duration, fallback),
    FX_MIN_DURATION_MS,
    FX_MAX_DURATION_MS,
  );
  if (input?.reducedMotion === true) {
    return { rawDurationMs, durationMs: FX_REDUCED_DURATION_MS, reduced: true, overridden: false };
  }
  const override = input?.durationMs;
  if (typeof override === 'number' && Number.isFinite(override)) {
    return {
      rawDurationMs,
      durationMs: clampNumber(override, FX_MIN_DURATION_MS, FX_MAX_DURATION_MS),
      reduced: false,
      overridden: true,
    };
  }
  return { rawDurationMs, durationMs: rawDurationMs, reduced: false, overridden: false };
}

export interface CombatFxCountInput {
  /** preset.count（任意值；缺省/非法时回退 fallbackCount）。 */
  count?: unknown;
  /** 形状默认数量。 */
  fallbackCount: number;
  /** 强度（默认 1，钳制 0.5–2）；影响数量倍率 0.85–1.25。 */
  intensity?: unknown;
  /** 额外粒子上限（非法值忽略；负值按 0，小数向下取整）。 */
  maxParticles?: unknown;
  /** 低端机：上限为 min(maxParticles ?? 4, count)。 */
  lowEnd?: boolean;
}

/**
 * 纯函数：解析最终粒子/图元数量（与 spawnCombatFx 既有算法一致）。
 * preset.count 先钳制到 1–18，再乘强度倍率并钳制到 1–24；
 * 然后应用 maxParticles / lowEnd 上限（lowEnd 未传 maxParticles 时默认 4），最终可为 0。
 */
export function resolveCombatFxCount(input: CombatFxCountInput): number {
  const intensity = clampNumber(finiteNumber(input?.intensity, 1), 0.5, 2);
  const fallback = clampNumber(Math.round(finiteNumber(input?.fallbackCount, 1)), 1, 18);
  const baseCount = clampNumber(Math.round(finiteNumber(input?.count, fallback)), 1, 18);
  const countMul = clampNumber(0.78 + 0.22 * intensity, 0.85, 1.25);
  let count = clampNumber(Math.round(baseCount * countMul), 1, 24);
  const maxRaw = finiteNumber(input?.maxParticles, NaN);
  const maxParticles = Number.isFinite(maxRaw) ? Math.max(0, Math.floor(maxRaw)) : undefined;
  if (input?.lowEnd === true) count = Math.min(count, maxParticles ?? FX_LOW_END_MAX_PARTICLES);
  else if (maxParticles !== undefined) count = Math.min(count, maxParticles);
  return Math.max(0, count);
}

/** 纯函数：特效基准 depth 解析（非法值回退 320，四舍五入并钳制在 0–360）。 */
export function clampCombatFxDepth(value: unknown, fallback: number = FX_DEFAULT_DEPTH): number {
  const depth = clampNumber(Math.round(finiteNumber(value, fallback)), 0, FX_MAX_DEPTH);
  // 归一化 Math.round(-0.4) 产生的 -0，保证统计/JSON/断言中都是 0。
  return depth === 0 ? 0 : depth;
}

function mixColor(a: number, b: number, ratio: number): number {
  const t = clampNumber(ratio, 0, 1);
  const ar = (a >> 16) & 0xff;
  const ag = (a >> 8) & 0xff;
  const ab = a & 0xff;
  const br = (b >> 16) & 0xff;
  const bg = (b >> 8) & 0xff;
  const bb = b & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const bl = Math.round(ab + (bb - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

/** 解析 "0xffd76b" / "#ffd76b" / "ffd76b" / "#fd6" / 数值颜色；非法值返回 fallback。 */
function readColor(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value) & 0xffffff;
  if (typeof value !== 'string') return fallback;
  const raw = value.trim();
  let hex = '';
  if (/^#[0-9a-f]{6}$/i.test(raw)) hex = raw.slice(1);
  else if (/^0x[0-9a-f]{6}$/i.test(raw)) hex = raw.slice(2);
  else if (/^[0-9a-f]{6}$/i.test(raw)) hex = raw;
  else if (/^#[0-9a-f]{3}$/i.test(raw)) {
    hex = raw
      .slice(1)
      .split('')
      .map((part) => part + part)
      .join('');
  }
  if (!hex) return fallback;
  const parsed = Number.parseInt(hex, 16);
  return Number.isFinite(parsed) ? parsed & 0xffffff : fallback;
}

function colorToCss(color: number): string {
  return `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
}

function makeRng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function hashString(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

// ---------------------------------------------------------------------------
// 像素遮罩绘制工具（Canvas ImageData，逐像素硬边）
// ---------------------------------------------------------------------------

/** 返回 0 表示透明，1–255 表示白色/灰度遮罩亮度（后续由 tint 着色）。 */
type FxMask = (x: number, y: number) => number;
type MaskTuple = readonly number[];

interface FxTextureSpec {
  key: string;
  width: number;
  height: number;
  mask: FxMask;
}

function makeStroke(
  points: ReadonlyArray<MaskTuple>,
  widthAt: (t: number) => number,
  shadeAt?: (t: number, distance: number) => number,
): FxMask {
  const segments: { ax: number; ay: number; bx: number; by: number; len: number; start: number }[] = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    segments.push({ ax, ay, bx, by, len, start: total });
    total += len;
  }
  const safeTotal = total || 1;
  return (px, py) => {
    let bestDist = Infinity;
    let bestT = 0;
    for (const s of segments) {
      const vx = s.bx - s.ax;
      const vy = s.by - s.ay;
      const lenSq = s.len * s.len || 1;
      const localT = clampNumber(((px - s.ax) * vx + (py - s.ay) * vy) / lenSq, 0, 1);
      const nx = s.ax + vx * localT;
      const ny = s.ay + vy * localT;
      const dist = Math.hypot(px - nx, py - ny);
      if (dist < bestDist) {
        bestDist = dist;
        bestT = (s.start + localT * s.len) / safeTotal;
      }
    }
    const half = Math.max(0.3, widthAt(bestT) / 2);
    if (bestDist > half) return 0;
    return shadeAt ? shadeAt(bestT, bestDist) : 255;
  };
}

function makePetal(bx: number, by: number, tx: number, ty: number, maxWidth: number, shade: number): FxMask {
  const vx = tx - bx;
  const vy = ty - by;
  const len = Math.hypot(vx, vy) || 1;
  const ux = vx / len;
  const uy = vy / len;
  return (x, y) => {
    const px = x - bx;
    const py = y - by;
    const t = (px * ux + py * uy) / len;
    if (t < 0 || t > 1) return 0;
    const perp = Math.abs(px * uy - py * ux);
    const half = maxWidth * Math.pow(Math.sin(Math.PI * Math.min(1, t)), 0.65);
    return perp <= half ? shade : 0;
  };
}

function makeWindMask(): FxMask {
  const strokes: FxMask[] = [];
  const addWavy = (
    x0: number,
    x1: number,
    baseY: number,
    amp: number,
    curlX: number,
    curlR: number,
    width: number,
  ): void => {
    const pts: [number, number][] = [];
    const steps = Math.max(6, Math.round(x1 - x0));
    for (let i = 0; i <= steps; i += 1) {
      const u = i / steps;
      pts.push([x0 + (x1 - x0) * u, baseY + Math.sin(u * Math.PI * 1.35 + 0.35) * amp]);
    }
    const endY = pts[pts.length - 1][1];
    const cy = endY - curlR;
    for (let deg = 90; deg <= 330; deg += 12) {
      const a = (deg * Math.PI) / 180;
      pts.push([curlX + Math.cos(a) * curlR, cy + Math.sin(a) * curlR]);
    }
    strokes.push(
      makeStroke(
        pts,
        () => width,
        (_t, d) => (d <= width * 0.3 ? 255 : 212),
      ),
    );
  };
  addWavy(2, 46, 9.5, 2.4, 49, 3.0, 2.3);
  addWavy(8, 38, 15.5, 2.0, 41, 2.6, 2.0);
  addWavy(2, 26, 21, 1.6, 29, 2.2, 1.8);
  return (x, y) => {
    let shade = 0;
    for (const stroke of strokes) shade = Math.max(shade, stroke(x, y));
    return shade;
  };
}

// ---------------------------------------------------------------------------
// 程序化像素纹理清单（40 张，全部 cfx-* 前缀；均由 ImageData 写出硬边像素）
// ---------------------------------------------------------------------------

const FX_TEX = {
  pixel: 'cfx-pixel',
  diamond: 'cfx-diamond',
  star: 'cfx-star',
  burst: 'cfx-burst',
  ring: 'cfx-ring',
  ringDash: 'cfx-ring-dash',
  runeRing: 'cfx-rune-ring',
  arc: 'cfx-arc',
  arcWide: 'cfx-arc-wide',
  crescent: 'cfx-crescent',
  streak: 'cfx-streak',
  line: 'cfx-line',
  bar: 'cfx-bar',
  pillar: 'cfx-pillar',
  plus: 'cfx-plus',
  shield: 'cfx-shield',
  hex: 'cfx-hex',
  flame: 'cfx-flame',
  wave: 'cfx-wave',
  wind: 'cfx-wind',
  cloud: 'cfx-cloud',
  puff: 'cfx-puff',
  claw: 'cfx-claw',
  feather: 'cfx-feather',
  leaf: 'cfx-leaf',
  root: 'cfx-root',
  sword: 'cfx-sword',
  staff: 'cfx-staff',
  rake: 'cfx-rake',
  fan: 'cfx-fan',
  bell: 'cfx-bell',
  bag: 'cfx-bag',
  mirror: 'cfx-mirror',
  gourd: 'cfx-gourd',
  rope: 'cfx-rope',
  eye: 'cfx-eye',
  lotus: 'cfx-lotus',
  bolt: 'cfx-bolt',
  orb: 'cfx-orb',
  shard: 'cfx-shard',
  glyphPrefix: 'cfx-glyph-',
} as const;

type FxTextureName = Exclude<keyof typeof FX_TEX, 'glyphPrefix'>;

const FX_TEXTURE_SPECS: readonly FxTextureSpec[] = [
  // --- 基础几何图元 ---------------------------------------------------------
  {
    key: FX_TEX.pixel,
    width: 4,
    height: 4,
    mask: () => 255,
  },
  {
    key: FX_TEX.diamond,
    width: 11,
    height: 11,
    mask: (x, y) => {
      const dx = x - 5;
      const dy = y - 5;
      if (Math.abs(dx) + Math.abs(dy) > 5) return 0;
      return dx + dy > 1 ? 200 : 255;
    },
  },
  {
    key: FX_TEX.star,
    width: 25,
    height: 25,
    mask: (x, y) => {
      const dx = Math.abs(x - 12);
      const dy = Math.abs(y - 12);
      const arm = (d: number): number => (d <= 2 ? 2 : d <= 5 ? 1 : 0);
      const horizontal = dx <= 12 && dy <= arm(dx);
      const vertical = dy <= 12 && dx <= arm(dy);
      const diagonal = dx === dy && dx >= 1 && dx <= 5;
      if (!horizontal && !vertical && !diagonal) return 0;
      return diagonal && !horizontal && !vertical ? 215 : 255;
    },
  },
  {
    key: FX_TEX.burst,
    width: 65,
    height: 65,
    mask: (x, y) => {
      const dx = x - 32;
      const dy = y - 32;
      const d = Math.hypot(dx, dy);
      if (d > 31.5) return 0;
      const phase = (Math.atan2(dy, dx) / (Math.PI * 2)) * 8;
      const frac = ((phase % 1) + 1) % 1;
      const sharp = Math.abs(frac * 2 - 1);
      const reach = 9.5 + 21.5 * Math.pow(sharp, 1.7);
      if (d > reach) return 0;
      return d <= 13 ? 255 : d <= 24 ? 238 : 208;
    },
  },
  {
    key: FX_TEX.ring,
    width: 49,
    height: 49,
    mask: (x, y) => {
      const d = Math.hypot(x - 24, y - 24);
      return d >= 19.4 && d <= 23.6 ? 255 : 0;
    },
  },
  {
    key: FX_TEX.ringDash,
    width: 61,
    height: 61,
    mask: (x, y) => {
      const dx = x - 30;
      const dy = y - 30;
      const d = Math.hypot(dx, dy);
      if (d < 25.2 || d > 29.2) return 0;
      const u = ((((Math.atan2(dy, dx) / (Math.PI * 2)) * 8) % 1) + 1) % 1;
      return u < 0.64 ? 255 : 0;
    },
  },
  {
    key: FX_TEX.runeRing,
    width: 69,
    height: 69,
    mask: (x, y) => {
      const dx = x - 34;
      const dy = y - 34;
      const d = Math.hypot(dx, dy);
      if (d > 34) return 0;
      if (d >= 28 && d <= 31.2) return 255;
      if (d >= 20.2 && d <= 22) return 205;
      const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      if (d >= 23 && d <= 27) {
        const delta = Math.abs(((deg + 15) % 30) - 15) * (Math.PI / 180) * d;
        if (delta <= 1.0) return 240;
      }
      if (d >= 30.5) {
        for (let k = 0; k < 8; k += 1) {
          const a = ((22.5 + k * 45) * Math.PI) / 180;
          const px = 34 + Math.cos(a) * 32.8;
          const py = 34 + Math.sin(a) * 32.8;
          if (Math.abs(x - px) + Math.abs(y - py) <= 1.6) return 255;
        }
      }
      return 0;
    },
  },
  {
    key: FX_TEX.arc,
    width: 65,
    height: 65,
    mask: (x, y) => {
      const dx = x - 32;
      const dy = y - 32;
      const d = Math.hypot(dx, dy);
      if (d > 29.5 || d < 16) return 0;
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (Math.abs(ang) > 68) return 0;
      const q = Math.abs(ang) / 68;
      const thickness = 1.5 + 9.5 * Math.pow(1 - q * q, 0.9);
      if (d < 29.5 - thickness) return 0;
      return d > 26.5 ? 255 : 215;
    },
  },
  {
    key: FX_TEX.arcWide,
    width: 79,
    height: 79,
    mask: (x, y) => {
      const dx = x - 39;
      const dy = y - 39;
      const d = Math.hypot(dx, dy);
      if (d > 36.5 || d < 24) return 0;
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (Math.abs(ang) > 96) return 0;
      const q = Math.abs(ang) / 96;
      const thickness = 1.5 + 7.5 * Math.pow(1 - q * q, 0.8);
      if (d < 36.5 - thickness) return 0;
      return d > 33.5 ? 255 : 215;
    },
  },
  {
    key: FX_TEX.crescent,
    width: 53,
    height: 53,
    mask: (x, y) => {
      const inBig = (x - 24) ** 2 + (y - 27) ** 2 <= 21.5 ** 2;
      if (!inBig) return 0;
      const inCut = (x - 32) ** 2 + (y - 22) ** 2 <= 19.5 ** 2;
      if (inCut) return 0;
      return (x - 24) * 0.25 + (y - 27) * 0.5 > 10 ? 225 : 255;
    },
  },
  {
    key: FX_TEX.streak,
    width: 57,
    height: 13,
    mask: (x, y) => {
      if (x < 0 || x > 56) return 0;
      const half = 0.5 + 4.2 * Math.pow(Math.max(0, Math.sin((Math.PI * x) / 56)), 1.1);
      const dy = Math.abs(y - 6);
      if (dy > half) return 0;
      return dy <= 1.2 ? 255 : 220;
    },
  },
  {
    key: FX_TEX.line,
    width: 41,
    height: 5,
    mask: (x, y) => {
      if (x < 0 || x > 40) return 0;
      const half = 0.4 + 1.6 * Math.pow(Math.max(0, Math.sin((Math.PI * x) / 40)), 1.2);
      const dy = Math.abs(y - 2);
      if (dy > half) return 0;
      return dy <= 0.6 ? 255 : 218;
    },
  },
  {
    key: FX_TEX.bar,
    width: 9,
    height: 61,
    mask: (x, y) => {
      const u = y / 60;
      const half = 0.7 + 3.0 * Math.pow(u, 0.65);
      const dx = Math.abs(x - 4);
      if (dx > half) return 0;
      return dx <= 1.2 ? 255 : 215;
    },
  },
  {
    key: FX_TEX.pillar,
    width: 27,
    height: 71,
    mask: (x, y) => {
      const u = y / 70;
      let half = 1.6 + 9.0 * Math.pow(u, 0.75);
      if (y >= 67) half = Math.max(half, 12);
      const dx = Math.abs(x - 13);
      if (dx > half) return 0;
      return dx <= half * 0.55 ? 255 : 222;
    },
  },
  {
    key: FX_TEX.plus,
    width: 23,
    height: 23,
    mask: (x, y) => {
      const dx = Math.abs(x - 11);
      const dy = Math.abs(y - 11);
      const inH = dx <= 10 && dy <= 3;
      const inV = dy <= 10 && dx <= 3;
      if (!inH && !inV) return 0;
      return dx > 8 || dy > 8 ? 225 : 255;
    },
  },
  {
    key: FX_TEX.shield,
    width: 35,
    height: 43,
    mask: (x, y) => {
      const nx = (x - 17) / 16.2;
      const ny = (y - 21) / 21;
      const inside = (sx: number, sy: number): boolean => {
        if (sy < -1 || sy > 1) return false;
        let w: number;
        if (sy <= 0.05) {
          w = 0.95;
          if (sy < -0.84) {
            const k = (-0.84 - sy) / 0.16;
            w = 0.95 - 0.42 * k * k;
          }
        } else {
          w = 0.95 * Math.pow(Math.max(0, 1 - Math.pow((sy - 0.05) / 0.95, 2)), 0.6);
        }
        return Math.abs(sx) <= w;
      };
      if (!inside(nx, ny)) return 0;
      const inner = inside(nx / 0.72, (ny - 0.03) / 0.72);
      const inPlus =
        (Math.abs(nx) <= 0.17 && Math.abs(ny) <= 0.42) || (Math.abs(ny) <= 0.17 && Math.abs(nx) <= 0.42);
      if (inner && inPlus) return 255;
      if (!inner) return ny > 0.35 ? 220 : 250;
      return 0;
    },
  },
  {
    key: FX_TEX.hex,
    width: 35,
    height: 35,
    mask: (x, y) => {
      const dx = Math.abs(x - 17);
      const dy = Math.abs(y - 17);
      const q = Math.max(dx * 0.866 + dy * 0.5, dy);
      if (q > 15.2) return 0;
      if (q >= 12.4) return 250;
      if (dx + dy <= 4.6) return 255;
      return 0;
    },
  },
  // --- 自然元素图元 ---------------------------------------------------------
  {
    key: FX_TEX.flame,
    width: 21,
    height: 33,
    mask: (x, y) => {
      const u = y / 32;
      const centerX = 10 + Math.sin(u * Math.PI * 1.9 + 0.3) * 3.0 * (1 - u * 0.75);
      const half = 0.4 + 8.4 * Math.pow(u, 1.2);
      const dx = Math.abs(x - centerX);
      if (dx > half) return 0;
      return dx <= half * 0.55 ? 255 : 220;
    },
  },
  {
    key: FX_TEX.wave,
    width: 65,
    height: 27,
    mask: (x, y) => {
      if (x < 0 || x > 64) return 0;
      const base = 13 + Math.sin((x / 64) * Math.PI * 2 + 0.4) * 5.2;
      const half = 0.6 + 3.8 * Math.pow(Math.max(0, Math.sin((Math.PI * x) / 64)), 0.8);
      const dy = Math.abs(y - base);
      if (dy > half) return 0;
      return dy <= half * 0.55 ? 255 : 215;
    },
  },
  {
    key: FX_TEX.wind,
    width: 61,
    height: 25,
    mask: makeWindMask(),
  },
  {
    key: FX_TEX.cloud,
    width: 51,
    height: 29,
    mask: (x, y) => {
      const discs: readonly MaskTuple[] = [
        [12, 16, 7.5],
        [20, 12, 8.5],
        [29, 12, 8],
        [37, 15, 7],
        [42, 19, 5.5],
        [8, 21, 4.5],
        [47, 22, 2.6],
        [49, 22, 1.8],
      ];
      let inside = false;
      for (const [cx, cy, r] of discs) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
          inside = true;
          break;
        }
      }
      if (!inside && x >= 11 && x <= 43 && y >= 17 && y <= 22) inside = true;
      if (!inside) return 0;
      return y >= 20 ? 205 : y >= 17 ? 230 : 255;
    },
  },
  {
    key: FX_TEX.puff,
    width: 31,
    height: 27,
    mask: (x, y) => {
      const discs: readonly MaskTuple[] = [
        [10, 15, 6.6],
        [17, 11, 8],
        [24, 15, 6.6],
        [9, 20, 4.2],
        [25, 21, 4.2],
        [17, 20, 6.2],
        [13, 17, 5.5],
        [21, 17, 5.5],
      ];
      let inside = false;
      for (const [cx, cy, r] of discs) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) {
          inside = true;
          break;
        }
      }
      if (!inside) return 0;
      return y >= 19 ? 205 : y >= 13 ? 230 : 252;
    },
  },
  {
    key: FX_TEX.claw,
    width: 41,
    height: 41,
    mask: (() => {
      const strokes: FxMask[] = [];
      for (let k = 0; k < 3; k += 1) {
        const pts: [number, number][] = [];
        for (let i = 0; i <= 20; i += 1) {
          const t = i / 20;
          const x =
            (1 - t) * (1 - t) * (7 + k * 9) + 2 * (1 - t) * t * (4 + k * 9) + t * t * (22 + k * 9);
          const y = (1 - t) * (1 - t) * 37 + 2 * (1 - t) * t * 20 + t * t * 3;
          pts.push([x, y]);
        }
        strokes.push(
          makeStroke(
            pts,
            (t) => 0.8 + 4.6 * Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.75),
            (_t, d) => (d < 1.2 ? 255 : 220),
          ),
        );
      }
      return (x: number, y: number): number => {
        let shade = 0;
        for (const stroke of strokes) shade = Math.max(shade, stroke(x, y));
        return shade;
      };
    })(),
  },
  {
    key: FX_TEX.feather,
    width: 15,
    height: 29,
    mask: (x, y) => {
      if (y >= 2 && y <= 21) {
        const t = (y - 2) / 19;
        const cx = 7 + Math.sin(t * Math.PI * 1.1) * 1.4;
        const half = 0.4 + 4.8 * Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.7);
        const dx = Math.abs(x - cx);
        if (dx <= half) {
          if (y >= 5 && y <= 17 && dx < 0.75) return 0;
          return dx > half - 1 ? 220 : 255;
        }
      }
      if (x === 7 && y >= 18 && y <= 28) return 255;
      if ((x === 8 && (y === 22 || y === 23)) || (x === 6 && y === 24)) return 230;
      return 0;
    },
  },
  {
    key: FX_TEX.leaf,
    width: 21,
    height: 13,
    mask: (x, y) => {
      if (x >= 1 && x <= 19) {
        const t = (x - 1) / 18;
        const cy = 6 + Math.sin(t * Math.PI) * 0.7;
        const half = 0.4 + 4.7 * Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.75);
        const dy = Math.abs(y - cy);
        if (dy <= half) {
          if (y === Math.round(cy) && x >= 5 && x <= 15) return 0;
          return y < cy ? 255 : 220;
        }
      }
      if (x === 20 && y === 6) return 255;
      return 0;
    },
  },
  {
    key: FX_TEX.root,
    width: 27,
    height: 47,
    mask: (() => {
      const main = makeStroke(
        [
          [13, 46],
          [11, 39],
          [15, 32],
          [11, 24],
          [14, 16],
          [11, 8],
          [12, 2],
        ],
        (t) => 1.0 + 3.8 * (1 - t * 0.85),
        (_t, d) => (d < 1.4 ? 250 : 215),
      );
      const b1 = makeStroke(
        [
          [12, 37],
          [6, 30],
          [3, 24],
          [5, 18],
          [3, 13],
        ],
        (t) => 0.9 + 2.4 * (1 - t),
        (_t, d) => (d < 1.0 ? 245 : 210),
      );
      const b2 = makeStroke(
        [
          [13, 29],
          [19, 23],
          [23, 17],
          [22, 10],
        ],
        (t) => 0.9 + 2.3 * (1 - t),
        (_t, d) => (d < 1.0 ? 245 : 210),
      );
      const b3 = makeStroke(
        [
          [12, 18],
          [7, 13],
          [8, 7],
        ],
        (t) => 0.8 + 1.9 * (1 - t),
        (_t, d) => (d < 0.9 ? 240 : 205),
      );
      const buds: readonly MaskTuple[] = [
        [3, 13, 1.6],
        [22, 10, 1.6],
        [8, 7, 1.5],
        [12, 2, 1.4],
      ];
      return (x: number, y: number): number => {
        let shade = Math.max(main(x, y), b1(x, y), b2(x, y), b3(x, y));
        for (const [cx, cy, r] of buds) {
          if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) shade = Math.max(shade, 245);
        }
        return shade;
      };
    })(),
  },
  // --- 法宝 / 兵器 / 器物剪影 ------------------------------------------------
  {
    key: FX_TEX.sword,
    width: 15,
    height: 47,
    mask: (x, y) => {
      if (y === 0 && x === 7) return 255;
      if (y === 1 && x >= 6 && x <= 8) return 255;
      if (y >= 2 && y <= 28 && x >= 6 && x <= 8) return x === 7 && y > 4 ? 205 : 250;
      if (y === 29 && x >= 5 && x <= 9) return 245;
      if (y === 30 && x >= 3 && x <= 11) return 245;
      if (y === 31 && x >= 1 && x <= 13) return 255;
      if (y === 32 && x >= 2 && x <= 12) return 240;
      if (y >= 33 && y <= 41 && x >= 6 && x <= 8) return x === 7 ? 200 : 235;
      if (y >= 42 && y <= 45 && x >= 5 && x <= 9) return 255;
      if (y === 46 && x >= 6 && x <= 8) return 240;
      return 0;
    },
  },
  {
    key: FX_TEX.staff,
    width: 21,
    height: 69,
    mask: (x, y) => {
      const finial = Math.abs(x - 10) + Math.abs(y - 2) <= 2.2;
      if (finial) return 255;
      const headD = Math.hypot(x - 10, y - 12);
      if (headD <= 8.2 && headD >= 4.4) return 255;
      const sideL = Math.hypot(x - 3, y - 22);
      if (sideL <= 2.6 && sideL >= 1.0) return 245;
      const sideR = Math.hypot(x - 17, y - 22);
      if (sideR <= 2.6 && sideR >= 1.0) return 245;
      if (y >= 28 && y <= 30 && x >= 8 && x <= 12) return 255;
      if (y >= 40 && y <= 42 && x >= 8 && x <= 12) return 255;
      if (y >= 52 && y <= 54 && x >= 8 && x <= 12) return 255;
      if (y >= 20 && y <= 68 && x >= 9 && x <= 11) return x === 10 ? 235 : 255;
      return 0;
    },
  },
  {
    key: FX_TEX.rake,
    width: 35,
    height: 61,
    mask: (x, y) => {
      if (Math.abs(x - 17) + Math.abs(y - 6) <= 3.2) return 255;
      if (y >= 9 && y <= 10 && x >= 16 && x <= 18) return 240;
      if (y >= 10 && y <= 14) {
        if (x < 3 || x > 31) return 0;
        return y === 10 || y === 14 ? 225 : 250;
      }
      if (y >= 15 && y <= 24) {
        for (let i = 0; i < 9; i += 1) {
          const x0 = 4 + i * 3;
          if (x === x0 || x === x0 + 1) {
            if (y >= 22 && x !== x0) continue;
            return y >= 22 ? 225 : 250;
          }
        }
        return 0;
      }
      if (y >= 58 && y <= 60 && x >= 14 && x <= 20) return 250;
      if (y >= 15 && y <= 60 && x >= 16 && x <= 18) return x === 17 ? 235 : 255;
      return 0;
    },
  },
  {
    key: FX_TEX.fan,
    width: 55,
    height: 45,
    mask: (x, y) => {
      if (x >= 25 && x <= 29 && y >= 38) return 235;
      const dx = x - 27;
      const dy = y - 39;
      const d = Math.hypot(dx, dy);
      if (d < 4.5 || d > 28) return 0;
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (ang < -165 || ang > -15) return 0;
      const g = ang + 165;
      if (d > 8 && d < 24.5 && g % 20 < 1.8) return 0;
      return d >= 24.5 ? 250 : d <= 8 ? 255 : 235;
    },
  },
  {
    key: FX_TEX.bell,
    width: 31,
    height: 39,
    mask: (x, y) => {
      const loopD = Math.hypot(x - 15, y - 5);
      if (loopD <= 4.2 && loopD >= 1.7) return 255;
      if (y >= 8 && y <= 34) {
        const u = (y - 8) / 24;
        let half = 4.6 + 7.2 * Math.pow(u, 1.4);
        if (y >= 33) half = 12.6 + (y - 33) * 0.6;
        const dx = Math.abs(x - 15);
        if (dx <= half) {
          if (y === 24 && dx <= half - 3) return 0;
          if (y >= 33) return 245;
          return dx <= half * 0.6 ? 255 : 225;
        }
      }
      if (Math.hypot(x - 15, y - 36.5) <= 2.2) return 255;
      return 0;
    },
  },
  {
    key: FX_TEX.bag,
    width: 39,
    height: 45,
    mask: (x, y) => {
      const earL = ((x - 12.5) / 3.6) ** 2 + ((y - 5) / 4.8) ** 2 <= 1;
      const earR = ((x - 25.5) / 3.6) ** 2 + ((y - 5) / 4.8) ** 2 <= 1;
      if (earL || earR) return 240;
      if (y >= 7 && y <= 11 && x >= 12 && x <= 26) return 245;
      const ex = (x - 19) / 17.2;
      const ey = (y - 27) / 16.8;
      if (y >= 10 && ex * ex + ey * ey <= 1) {
        const dx = x - 19;
        const dy = y - 27;
        const manhattan = Math.abs(dx) + Math.abs(dy);
        if (manhattan <= 3.2) return 255;
        if (manhattan <= 6.5) return 0;
        return dx + dy > 6 ? 212 : 255;
      }
      return 0;
    },
  },
  {
    key: FX_TEX.mirror,
    width: 35,
    height: 51,
    mask: (x, y) => {
      const d = Math.hypot(x - 17, y - 16);
      if (d <= 14.2 && d >= 10.5) return 255;
      if (d < 10.5) {
        if (Math.abs(x - 17 + (y - 16)) <= 0.9 && x >= 10 && x <= 21 && y >= 9 && y <= 21) return 0;
        return 245;
      }
      if (y >= 29 && y <= 31 && x >= 13 && x <= 21) return 245;
      if (y >= 31 && y <= 43 && x >= 15 && x <= 19) return 235;
      if (y >= 43 && y <= 46 && x >= 12 && x <= 22) return 250;
      if (y >= 47 && y <= 49 && x >= 14 && x <= 20) return 240;
      return 0;
    },
  },
  {
    key: FX_TEX.gourd,
    width: 27,
    height: 49,
    mask: (x, y) => {
      if (x >= 13 && x <= 15 && y >= 0 && y <= 5) return 245;
      const leaf = ((x - 20) / 3.2) ** 2 + ((y - 3.2) / 1.8) ** 2 <= 1;
      if (leaf) return 225;
      const topBulb = Math.hypot(x - 13.5, y - 12) <= 7.8;
      const bottomBulb = Math.hypot(x - 13.5, y - 32) <= 12.2;
      const neck = x >= 11 && x <= 16 && y >= 17 && y <= 24;
      if (!topBulb && !bottomBulb && !neck) return 0;
      if ((y === 20 || y === 21) && (x < 11 || x > 16)) return 0;
      const dx = x - 13.5;
      const dy = y - 32;
      if (bottomBulb && dx + dy > 10) return 212;
      return 255;
    },
  },
  {
    key: FX_TEX.rope,
    width: 65,
    height: 25,
    mask: (x, y) => {
      let inside = false;
      if (x >= 1 && x <= 63) {
        const cy = 12 + Math.sin(((x - 1) / 62) * Math.PI * 2) * 3.0;
        if (Math.abs(y - cy) <= 2.6) inside = true;
      }
      const d = Math.hypot(x - 32, y - 12);
      if (d >= 5.4 && d <= 9.4) inside = true;
      if (x >= 31 && x <= 33 && y >= 11 && y <= 13) inside = true;
      if (!inside) return 0;
      if ((x + y) % 5 === 0) return 0;
      return d > 7 ? 255 : 240;
    },
  },
  {
    key: FX_TEX.eye,
    width: 55,
    height: 35,
    mask: (x, y) => {
      const dx = x - 27;
      const dy = y - 18;
      // 睫毛：外侧两撮 + 中央一撮（均在眼睑上方）
      if ((Math.abs(dx) === 18 && dy >= -9 && dy <= -7) || (dx === 0 && dy >= -15 && dy <= -13)) return 255;
      if (Math.abs(dx) <= 24.5) {
        const h = 12.5 * (1 - (dx / 24.5) ** 2);
        const ady = Math.abs(dy);
        if (ady <= h && (h - ady <= 2.4 || h < 2.4)) return 255;
      }
      const d = Math.hypot(dx, dy);
      if (d >= 7.2 && d <= 9.4) return 255;
      if (d <= 3.6) {
        if (x >= 25 && x <= 26 && y >= 16 && y <= 17) return 0;
        return 255;
      }
      return 0;
    },
  },
  {
    key: FX_TEX.lotus,
    width: 57,
    height: 37,
    mask: (() => {
      const bx = 28;
      const by = 34;
      const petals: FxMask[] = [
        makePetal(bx, by, 4, 30, 4.4, 180),
        makePetal(bx, by, 52, 30, 4.4, 180),
        makePetal(bx, by, 9, 14, 6.4, 215),
        makePetal(bx, by, 47, 14, 6.4, 215),
        makePetal(bx, by, 18, 4, 7.0, 240),
        makePetal(bx, by, 38, 4, 7.0, 240),
        makePetal(bx, by, 28, 0, 7.4, 255),
      ];
      return (x: number, y: number): number => {
        let shade = 0;
        for (const petal of petals) shade = Math.max(shade, petal(x, y));
        if (((x - 28) / 11) ** 2 + ((y - 35) / 1.8) ** 2 <= 1) shade = Math.max(shade, 195);
        return shade;
      };
    })(),
  },
  {
    key: FX_TEX.bolt,
    width: 25,
    height: 69,
    mask: (() => {
      const main = makeStroke(
        [
          [14, 1],
          [8, 17],
          [17, 21],
          [8, 40],
          [16, 44],
          [9, 66],
        ],
        (t) => 5.0 - 2.8 * t,
        (_t, d) => (d < 1.2 ? 255 : 215),
      );
      const branch1 = makeStroke(
        [
          [17, 21],
          [23, 28],
          [21, 34],
        ],
        (t) => 2.4 - 1.4 * t,
      );
      const branch2 = makeStroke(
        [
          [8, 40],
          [3, 47],
          [4, 53],
        ],
        (t) => 2.0 - 1.0 * t,
      );
      return (x: number, y: number): number => Math.max(main(x, y), branch1(x, y), branch2(x, y));
    })(),
  },
  {
    key: FX_TEX.orb,
    width: 19,
    height: 19,
    mask: (x, y) => {
      const dx = x - 9;
      const dy = y - 9;
      if (dx * dx + dy * dy > 8.2 * 8.2) return 0;
      return clampNumber(255 - Math.max(0, dx + dy) * 6, 160, 255);
    },
  },
  {
    key: FX_TEX.shard,
    width: 9,
    height: 11,
    mask: (x, y) => {
      const dx = x - 4;
      const dy = y - 5;
      if (dx <= -2 && dy <= -3) return 0;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 4.6 - Math.abs(dx) * 0.85) return 0;
      return dx + dy > 1 ? 190 : 245;
    },
  },
];

// ---------------------------------------------------------------------------
// 纹理创建（幂等；不覆盖既有纹理）
// ---------------------------------------------------------------------------

function paintMaskTexture(scene: Phaser.Scene, spec: FxTextureSpec): void {
  if (!scene || !scene.textures || scene.textures.exists(spec.key)) return;
  let texture: Phaser.Textures.CanvasTexture | null = null;
  try {
    texture = scene.textures.createCanvas(spec.key, spec.width, spec.height);
    if (!texture) return;
    const ctx = texture.getContext();
    const image = ctx.createImageData(spec.width, spec.height);
    const data = image.data;
    for (let y = 0; y < spec.height; y += 1) {
      for (let x = 0; x < spec.width; x += 1) {
        const shade = spec.mask(x, y);
        if (!(shade > 0)) continue;
        const value = clampNumber(Math.round(shade), 0, 255);
        const offset = (y * spec.width + x) * 4;
        data[offset] = value;
        data[offset + 1] = value;
        data[offset + 2] = value;
        data[offset + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    texture.refresh();
    texture.setFilter(FILTER_NEAREST);
  } catch {
    if (texture) {
      try {
        scene.textures.remove(spec.key);
      } catch {
        // 清理失败不影响后续：下次 ensure 会重试创建。
      }
    }
  }
}

/**
 * 幂等创建全部程序化像素纹理（cfx-* 前缀，最近邻过滤，硬边像素块）。
 * 可重复调用；已存在的纹理一律跳过，不覆盖既有纹理；创建失败不会抛错。
 */
export function ensureCombatFxTextures(scene: Phaser.Scene): void {
  if (!scene || !scene.textures) return;
  for (const spec of FX_TEXTURE_SPECS) paintMaskTexture(scene, spec);
}

// ---------------------------------------------------------------------------
// 字形像素遮罩（sigil / seal-ring 用；按需创建并缓存，key 同样为 cfx-* 前缀）
// ---------------------------------------------------------------------------

interface GlyphMask {
  key: string;
  width: number;
  height: number;
}

const GLYPH_FONT_PX = 58;
const GLYPH_THRESHOLD = 96;
const glyphCache = new Map<string, GlyphMask>();

function normalizeGlyph(raw: string, fallback: string): string {
  const source = typeof raw === 'string' && raw.trim().length > 0 ? raw : fallback;
  const chars = Array.from(source.trim()).filter((ch) => !/\s/.test(ch));
  return chars.slice(0, 2).join('') || fallback;
}

/**
 * 把单字/双字用 FONTS.title 大号粗体栅格化到低分辨率画布，按 alpha 阈值二值化后输出白色硬边遮罩，
 * 再以 NEAREST 放大——形成阶梯状像素字。失败（缺 canvas / 字体无字形）时返回 null，由调用方退回 Text。
 */
function ensureGlyphMask(scene: Phaser.Scene, text: string): GlyphMask | null {
  if (!scene || !scene.textures) return null;
  const key = `${FX_TEX.glyphPrefix}${hashString(`${text}|${GLYPH_FONT_PX}|v1`).toString(36)}`;
  const cached = glyphCache.get(key);
  if (cached && scene.textures.exists(key)) return cached;
  if (scene.textures.exists(key)) {
    try {
      const img = scene.textures.get(key).getSourceImage();
      const meta: GlyphMask = { key, width: Math.max(1, Number(img.width) || 64), height: Math.max(1, Number(img.height) || 64) };
      glyphCache.set(key, meta);
      return meta;
    } catch {
      return null;
    }
  }
  if (typeof document === 'undefined') return null;
  try {
    const font = `900 ${GLYPH_FONT_PX}px ${FONTS.title}`;
    const probe = document.createElement('canvas');
    probe.width = 320;
    probe.height = 140;
    const measureCtx = probe.getContext('2d', { willReadFrequently: true });
    if (!measureCtx) return null;
    measureCtx.font = font;
    const measured = Math.max(8, Math.ceil(measureCtx.measureText(text).width) + 16);
    const cw = Math.min(320, measured);
    const ch = 140;
    probe.width = cw;
    probe.height = ch;
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, cw / 2, ch / 2 + 2);
    const pixels = ctx.getImageData(0, 0, cw, ch).data;
    let minX = cw;
    let minY = ch;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < ch; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        if (pixels[(y * cw + x) * 4 + 3] >= GLYPH_THRESHOLD) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    const width = maxX - minX + 1 + 4;
    const height = maxY - minY + 1 + 4;
    const texture = scene.textures.createCanvas(key, width, height);
    if (!texture) return null;
    const targetCtx = texture.getContext();
    const out = targetCtx.createImageData(width, height);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        if (pixels[(y * cw + x) * 4 + 3] < GLYPH_THRESHOLD) continue;
        const offset = ((y - minY + 2) * width + (x - minX + 2)) * 4;
        out.data[offset] = 255;
        out.data[offset + 1] = 255;
        out.data[offset + 2] = 255;
        out.data[offset + 3] = 255;
      }
    }
    targetCtx.putImageData(out, 0, 0);
    texture.refresh();
    texture.setFilter(FILTER_NEAREST);
    const meta: GlyphMask = { key, width, height };
    glyphCache.set(key, meta);
    return meta;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 43 种 FxShape 的默认参数表（build 时由 Record<FxShape, ShapeMeta> 保证无遗漏）
// ---------------------------------------------------------------------------

export type FxDirection = 'forward' | 'back' | 'up' | 'down' | 'out' | 'in';

interface ShapeMeta {
  /** 主图元默认尺寸（像素） */
  size: number;
  /** 默认覆盖半径（像素） */
  radius: number;
  /** 默认粒子/图元数量 */
  count: number;
  /** 默认持续时间（毫秒） */
  duration: number;
  /** 包围盒半宽 / 半高相对 radius 的倍率（含旋转与位移余量） */
  extX: number;
  extY: number;
  /** 默认混合模式（preset.blend 可覆盖） */
  blend: FxBlendName;
  /** color 缺省/非法时的语义回退色 */
  color: number;
  /** sigil / seal-ring 的缺省字 */
  glyph?: string;
}

const SHAPE_META: Record<FxShape, ShapeMeta> = {
  'slash-arc': { size: 100, radius: 92, count: 3, duration: 300, extX: 1.16, extY: 1.16, blend: 'ADD', color: 0xffe08a },
  'thrust-streak': { size: 110, radius: 100, count: 4, duration: 280, extX: 1.34, extY: 1.34, blend: 'ADD', color: 0xfff0b8 },
  'sweep-arc': { size: 115, radius: 104, count: 5, duration: 340, extX: 1.24, extY: 1.24, blend: 'ADD', color: 0xffd76b },
  'spin-ring': { size: 95, radius: 92, count: 6, duration: 440, extX: 1.06, extY: 1.06, blend: 'ADD', color: 0xffd76b },
  smash: { size: 105, radius: 96, count: 8, duration: 400, extX: 1.12, extY: 1.1, blend: 'ADD', color: 0xffc46b },
  'impact-star': { size: 92, radius: 86, count: 8, duration: 300, extX: 1.12, extY: 1.12, blend: 'ADD', color: 0xffd76b },
  'ring-pulse': { size: 100, radius: 96, count: 4, duration: 400, extX: 1.06, extY: 1.06, blend: 'ADD', color: 0xffe08a },
  flame: { size: 82, radius: 86, count: 6, duration: 460, extX: 0.98, extY: 1.08, blend: 'ADD', color: 0xff8a4a },
  'water-wave': { size: 110, radius: 100, count: 5, duration: 420, extX: 1.2, extY: 0.82, blend: 'ADD', color: 0x6fd6ff },
  'wind-lines': { size: 105, radius: 100, count: 6, duration: 360, extX: 1.24, extY: 1.24, blend: 'ADD', color: 0xa6f0d4 },
  'gold-cloud': { size: 100, radius: 96, count: 7, duration: 500, extX: 1.18, extY: 0.88, blend: 'ADD', color: 0xffd76b },
  'dark-mist': { size: 100, radius: 96, count: 8, duration: 540, extX: 1.18, extY: 0.98, blend: 'SCREEN', color: 0xa88cff },
  'seal-ring': { size: 95, radius: 94, count: 5, duration: 500, extX: 1.08, extY: 1.08, blend: 'ADD', color: 0xffd76b, glyph: '封' },
  'heal-plus': { size: 74, radius: 82, count: 6, duration: 500, extX: 0.9, extY: 1.08, blend: 'ADD', color: 0x8ff0a8 },
  'shield-bubble': { size: 90, radius: 86, count: 4, duration: 440, extX: 1.0, extY: 1.06, blend: 'ADD', color: 0x7fe6e0 },
  'revive-rays': { size: 110, radius: 102, count: 10, duration: 600, extX: 1.1, extY: 1.2, blend: 'ADD', color: 0xfff2c4 },
  'stun-stars': { size: 64, radius: 80, count: 3, duration: 600, extX: 0.94, extY: 0.78, blend: 'ADD', color: 0xffe66b },
  'burn-flames': { size: 78, radius: 90, count: 5, duration: 500, extX: 1.15, extY: 0.9, blend: 'ADD', color: 0xff7a3a },
  roots: { size: 90, radius: 86, count: 5, duration: 500, extX: 1.18, extY: 1.08, blend: 'NORMAL', color: 0x8ee06a },
  'claw-rake': { size: 96, radius: 88, count: 4, duration: 280, extX: 1.12, extY: 1.06, blend: 'ADD', color: 0xff9a6a },
  'feather-burst': { size: 64, radius: 96, count: 7, duration: 440, extX: 1.1, extY: 1.08, blend: 'ADD', color: 0xbfe8ff },
  lightning: { size: 110, radius: 100, count: 4, duration: 280, extX: 1.08, extY: 1.2, blend: 'ADD', color: 0xfff08a },
  orbs: { size: 56, radius: 88, count: 6, duration: 460, extX: 1.06, extY: 1.02, blend: 'ADD', color: 0xffd76b },
  dissolve: { size: 74, radius: 84, count: 10, duration: 600, extX: 1.1, extY: 1.1, blend: 'SCREEN', color: 0xb8c4d4 },
  lotus: { size: 100, radius: 88, count: 5, duration: 540, extX: 1.08, extY: 0.9, blend: 'ADD', color: 0xffb8d0 },
  eye: { size: 100, radius: 86, count: 4, duration: 500, extX: 1.08, extY: 0.9, blend: 'ADD', color: 0xd0a8ff },
  bell: { size: 84, radius: 88, count: 4, duration: 420, extX: 1.08, extY: 1.08, blend: 'ADD', color: 0xffd76b },
  bag: { size: 88, radius: 88, count: 4, duration: 460, extX: 1.06, extY: 1.06, blend: 'ADD', color: 0xe8c06a },
  mirror: { size: 84, radius: 88, count: 4, duration: 440, extX: 1.06, extY: 1.1, blend: 'ADD', color: 0xbfe8ff },
  gourd: { size: 82, radius: 84, count: 4, duration: 460, extX: 0.94, extY: 1.1, blend: 'ADD', color: 0xb8e88a },
  rope: { size: 105, radius: 94, count: 4, duration: 440, extX: 1.18, extY: 1.1, blend: 'ADD', color: 0xf0c06a },
  fan: { size: 96, radius: 94, count: 4, duration: 400, extX: 1.2, extY: 1.1, blend: 'ADD', color: 0xa6e8d0 },
  staff: { size: 108, radius: 90, count: 4, duration: 440, extX: 0.84, extY: 1.24, blend: 'ADD', color: 0xffd76b },
  rake: { size: 100, radius: 88, count: 4, duration: 340, extX: 1.06, extY: 1.1, blend: 'ADD', color: 0xffc46b },
  crescent: { size: 100, radius: 88, count: 5, duration: 400, extX: 1.1, extY: 1.0, blend: 'ADD', color: 0xbfe0ff },
  sigil: { size: 108, radius: 104, count: 6, duration: 540, extX: 1.1, extY: 1.1, blend: 'ADD', color: 0xffe08a, glyph: '法' },
  flash: { size: 126, radius: 118, count: 6, duration: 200, extX: 1.14, extY: 1.06, blend: 'ADD', color: 0xfff6d8 },
  dust: { size: 72, radius: 94, count: 7, duration: 500, extX: 1.2, extY: 0.62, blend: 'NORMAL', color: 0xd9c08a },
  sparkle: { size: 52, radius: 92, count: 10, duration: 540, extX: 1.12, extY: 1.08, blend: 'ADD', color: 0xfff0b8 },
  aura: { size: 86, radius: 88, count: 7, duration: 540, extX: 1.08, extY: 1.08, blend: 'ADD', color: 0xffd76b },
  pillar: { size: 104, radius: 96, count: 4, duration: 460, extX: 0.85, extY: 1.35, blend: 'ADD', color: 0xffe8a8 },
  'blade-storm': { size: 82, radius: 98, count: 8, duration: 500, extX: 1.12, extY: 1.1, blend: 'ADD', color: 0xd8ecff },
  barrier: { size: 96, radius: 90, count: 3, duration: 460, extX: 1.08, extY: 1.06, blend: 'ADD', color: 0x8fe8d8 },
};

/** 单个 FxShape 的缺省参数（由内部 SHAPE_META 导出，每次返回独立副本）。 */
export interface CombatFxShapeDefaults {
  /** 主图元默认尺寸（像素）。 */
  size: number;
  /** 默认覆盖半径（像素）。 */
  radius: number;
  /** 默认粒子/图元数量。 */
  count: number;
  /** 默认持续时间（毫秒）。 */
  duration: number;
  /** 包围盒半宽 / 半高相对 radius 的倍率。 */
  extX: number;
  extY: number;
  /** 默认混合模式。 */
  blend: FxBlendName;
  /** color 缺省/非法时的语义回退色。 */
  color: number;
  /** sigil / seal-ring 的缺省字；其余形状为 null。 */
  glyph: string | null;
}

/** 纯函数：读取某个 FxShape 的缺省参数（未知 shape 回退为 impact-star，不抛错）。 */
export function getCombatFxShapeDefaults(shape: FxShape): CombatFxShapeDefaults {
  const meta = Object.prototype.hasOwnProperty.call(SHAPE_META, shape) ? SHAPE_META[shape] : SHAPE_META['impact-star'];
  return {
    size: meta.size,
    radius: meta.radius,
    count: meta.count,
    duration: meta.duration,
    extX: meta.extX,
    extY: meta.extY,
    blend: meta.blend,
    color: meta.color,
    glyph: meta.glyph ?? null,
  };
}

/** reducedMotion 单闪白的布局（中心 + 半径，均在安全区内）。 */
export interface CombatFxReducedFlashPlan {
  cx: number;
  cy: number;
  radius: number;
}

/**
 * 纯函数：把 preset + 位置 + spawn 选项解析为一次运行的完整计划（不触碰 scene / 纹理 / 定时器）。
 * - 未知/非法 shape 回退为 impact-star；
 * - safeArea、尺寸、radius、count、delay、duration（含 durationMs / reduced 80ms）、depth 均做与
 *   spawnCombatFx 既有行为一致的钳制；
 * - centerX/centerY 已按包围盒（halfWidth/halfHeight）钳制进安全区；
 * - skipReason 非 null 表示安全区/包围盒退化，调用方不应创建任何图元（onComplete 仍按旧逻辑处理）。
 */
export interface CombatFxPlan {
  /** 解析后的形状（未知 shape 回退 impact-star）。 */
  shape: FxShape;
  /** 对应形状的缺省参数副本。 */
  defaults: CombatFxShapeDefaults;
  safe: SafeArea;
  facing: 1 | -1;
  lowEnd: boolean;
  reduced: boolean;
  intensity: number;
  /** maxParticles 规范化结果（非法或缺省为 null；非负整数）。 */
  maxParticles: number | null;
  sizeMul: number;
  /** preset.size 钳制到 16–240 后的值。 */
  baseSize: number;
  /** (baseSize × sizeMul) / defaults.size，钳制 0.2–1.6。 */
  sizeScale: number;
  /** 安全区收缩后的布局半径 R。 */
  radius: number;
  /** 包围盒半宽 / 半高（含 sizeScale 与 extX/extY），不超过安全区的一半。 */
  halfWidth: number;
  halfHeight: number;
  /** 钳制进安全区后的特效中心。 */
  centerX: number;
  centerY: number;
  /** 有限化后的原始锚点（非有限 x/y 回退为安全区中心）。 */
  anchorX: number;
  anchorY: number;
  /** 最终粒子/图元数量（已应用 lowEnd / maxParticles）。 */
  count: number;
  /** preset.delay 钳制到 0–1200 后的固定延迟（不受 durationMs 影响）。 */
  delayMs: number;
  /** preset.duration 钳制后的原时长（未应用 durationMs / reduced）。 */
  rawDurationMs: number;
  /** 最终展示时长。 */
  durationMs: number;
  c1: number;
  c2: number;
  c3: number;
  blend: Phaser.BlendModes;
  depth: number;
  direction: FxDirection | null;
  /** 规范化后的字形（最多 2 个非空白字符；无缺省字时为空串）。 */
  glyph: string;
  /** 非 null 表示不应创建图元（safe-area：安全区任一边 < 16；bounds：包围盒退化）。 */
  skipReason: 'safe-area' | 'bounds' | null;
  /** reducedMotion 时的单闪白位置与半径；非 reduced 为 null。 */
  reducedFlash: CombatFxReducedFlashPlan | null;
}

export function resolveCombatFxPlan(
  preset: Partial<FxPreset> | null | undefined,
  x: number,
  y: number,
  options: FxSpawnOptions = {},
): CombatFxPlan {
  const raw: Partial<FxPreset> = preset && typeof preset === 'object' ? preset : {};
  const opts: FxSpawnOptions = options && typeof options === 'object' ? options : {};
  const rawShape = raw.shape;
  const shape: FxShape =
    typeof rawShape === 'string' && Object.prototype.hasOwnProperty.call(SHAPE_META, rawShape)
      ? (rawShape as FxShape)
      : 'impact-star';
  const meta = SHAPE_META[shape];
  const defaults = getCombatFxShapeDefaults(shape);
  const safe = readSafeArea(opts.safeArea);
  const facing: 1 | -1 = opts.facing === -1 ? -1 : 1;
  const lowEnd = opts.lowEnd === true;
  const reduced = opts.reducedMotion === true;
  const intensity = clampNumber(finiteNumber(opts.intensity, 1), 0.5, 2);
  const maxRaw = finiteNumber(opts.maxParticles, NaN);
  const maxParticles = Number.isFinite(maxRaw) ? Math.max(0, Math.floor(maxRaw)) : null;
  const sizeMul = clampNumber(0.82 + 0.18 * intensity, 0.9, 1.35);
  const baseSize = clampNumber(finiteNumber(raw.size, meta.size), 16, 240);
  const sizeScale = clampNumber((baseSize * sizeMul) / meta.size, 0.2, 1.6);
  const radius0 = clampNumber(finiteNumber(raw.radius, meta.radius), 24, 560);
  const boundsMul = Math.max(1, sizeScale);
  const fit = Math.min(
    1,
    safe.width / 2 / Math.max(1e-6, radius0 * meta.extX * boundsMul),
    safe.height / 2 / Math.max(1e-6, radius0 * meta.extY * boundsMul),
  );
  const radius = radius0 * fit;
  const halfWidth = radius * meta.extX * boundsMul;
  const halfHeight = radius * meta.extY * boundsMul;
  const defaultX = safe.x + safe.width / 2;
  const defaultY = safe.y + safe.height / 2;
  const anchorX = finiteNumber(x, defaultX);
  const anchorY = finiteNumber(y, defaultY);
  const centerX = clampNumber(anchorX, safe.x + halfWidth, safe.x + safe.width - halfWidth);
  const centerY = clampNumber(anchorY, safe.y + halfHeight, safe.y + safe.height - halfHeight);
  const count = resolveCombatFxCount({
    count: raw.count,
    fallbackCount: meta.count,
    intensity,
    maxParticles: opts.maxParticles,
    lowEnd,
  });
  const delayMs = clampNumber(finiteNumber(raw.delay, 0), 0, 1200);
  const duration = resolveCombatFxDuration({
    duration: raw.duration,
    fallbackDuration: meta.duration,
    durationMs: opts.durationMs,
    reducedMotion: reduced,
  });
  const c1 = readColor(raw.color, meta.color);
  const c2 = readColor(raw.color2, mixColor(c1, 0xffffff, 0.62));
  const c3 = readColor(raw.color3, mixColor(c1, 0xffffff, 0.86));
  const blend = BLEND_BY_NAME[readBlendName(raw.blend) ?? meta.blend];
  const depth = clampCombatFxDepth(opts.depth);
  const direction = readDirection(raw.direction);
  const glyph = normalizeGlyph(typeof raw.glyph === 'string' ? raw.glyph : '', meta.glyph ?? '');
  const safeOk = safe.width >= 16 && safe.height >= 16;
  const boundsOk = halfWidth > 0.5 && halfHeight > 0.5;
  const skipReason: CombatFxPlan['skipReason'] = !safeOk ? 'safe-area' : !boundsOk ? 'bounds' : null;
  let reducedFlash: CombatFxReducedFlashPlan | null = null;
  if (duration.reduced) {
    const flashR = Math.min(96, safe.width / 2, safe.height / 2);
    reducedFlash = {
      cx: clampNumber(anchorX, safe.x + flashR, safe.x + safe.width - flashR),
      cy: clampNumber(anchorY, safe.y + flashR, safe.y + safe.height - flashR),
      radius: flashR,
    };
  }
  return {
    shape,
    defaults,
    safe,
    facing,
    lowEnd,
    reduced: duration.reduced,
    intensity,
    maxParticles,
    sizeMul,
    baseSize,
    sizeScale,
    radius,
    halfWidth,
    halfHeight,
    centerX,
    centerY,
    anchorX,
    anchorY,
    count,
    delayMs,
    rawDurationMs: duration.rawDurationMs,
    durationMs: duration.durationMs,
    c1,
    c2,
    c3,
    blend,
    depth,
    direction,
    glyph,
    skipReason,
    reducedFlash,
  };
}

// ---------------------------------------------------------------------------
// 运行时统计（可 JSON 序列化；供 debug / E2E 使用）
// ---------------------------------------------------------------------------

interface MutableCombatFxStats {
  epoch: number;
  runsStarted: number;
  runsCompleted: number;
  runsAborted: number;
  objectsCreated: number;
  objectsDestroyed: number;
  peakObjects: number;
  tweensCreated: number;
  tweensActive: number;
  lastRun: CombatFxLastRunStats | null;
  lastRunId: number;
}

const fxRuntimeStats: MutableCombatFxStats = {
  epoch: 0,
  runsStarted: 0,
  runsCompleted: 0,
  runsAborted: 0,
  objectsCreated: 0,
  objectsDestroyed: 0,
  peakObjects: 0,
  tweensCreated: 0,
  tweensActive: 0,
  lastRun: null,
  lastRunId: 0,
};

let nextFxRunId = 1;

/**
 * 单次运行在统计中的归属句柄。
 * reset 之后，旧运行（epoch 不匹配）的后续事件不再计入新快照，避免污染新计数器。
 */
class FxRunStatsHandle {
  private objects = 0;
  private releasedObjects = 0;
  private liveTweens = 0;
  private finished = false;

  constructor(
    private readonly id: number,
    private readonly epoch: number,
  ) {}

  private current(): boolean {
    return this.epoch === fxRuntimeStats.epoch;
  }

  objectCreated(): void {
    this.objects += 1;
    if (!this.current()) return;
    fxRuntimeStats.objectsCreated += 1;
    const active = fxRuntimeStats.objectsCreated - fxRuntimeStats.objectsDestroyed;
    if (active > fxRuntimeStats.peakObjects) fxRuntimeStats.peakObjects = active;
    if (fxRuntimeStats.lastRunId === this.id && fxRuntimeStats.lastRun) {
      fxRuntimeStats.lastRun.objects = this.objects;
    }
  }

  tweenCreated(): void {
    this.liveTweens += 1;
    if (!this.current()) return;
    fxRuntimeStats.tweensCreated += 1;
    fxRuntimeStats.tweensActive += 1;
  }

  tweenReleased(): void {
    if (this.liveTweens <= 0) return;
    this.liveTweens -= 1;
    if (!this.current()) return;
    fxRuntimeStats.tweensActive = Math.max(0, fxRuntimeStats.tweensActive - 1);
  }

  objectsReleased(count: number): void {
    const remaining = Math.max(0, this.objects - this.releasedObjects);
    const released = Math.min(Math.max(0, count), remaining);
    this.releasedObjects += released;
    if (!this.current()) return;
    fxRuntimeStats.objectsDestroyed += released;
  }

  runFinished(completed: boolean): void {
    if (this.finished) return;
    this.finished = true;
    if (!this.current()) return;
    if (completed) fxRuntimeStats.runsCompleted += 1;
    else fxRuntimeStats.runsAborted += 1;
  }
}

function beginRunStats(info: Omit<CombatFxLastRunStats, 'objects'>): FxRunStatsHandle {
  const id = nextFxRunId;
  nextFxRunId += 1;
  fxRuntimeStats.runsStarted += 1;
  fxRuntimeStats.lastRun = {
    shape: info.shape,
    asset: info.asset,
    count: info.count,
    lowEnd: info.lowEnd,
    durationMs: info.durationMs,
    objects: 0,
  };
  fxRuntimeStats.lastRunId = id;
  return new FxRunStatsHandle(id, fxRuntimeStats.epoch);
}

/** 读取运行时统计快照（新对象；修改返回值不影响内部状态；可 JSON 序列化）。 */
export function getCombatFxRuntimeStats(): CombatFxRuntimeStats {
  const last = fxRuntimeStats.lastRun;
  return {
    runsStarted: fxRuntimeStats.runsStarted,
    runsCompleted: fxRuntimeStats.runsCompleted,
    runsAborted: fxRuntimeStats.runsAborted,
    activeRuns: Math.max(0, fxRuntimeStats.runsStarted - fxRuntimeStats.runsCompleted - fxRuntimeStats.runsAborted),
    objectsCreated: fxRuntimeStats.objectsCreated,
    objectsDestroyed: fxRuntimeStats.objectsDestroyed,
    objectsActive: Math.max(0, fxRuntimeStats.objectsCreated - fxRuntimeStats.objectsDestroyed),
    peakObjects: fxRuntimeStats.peakObjects,
    tweensCreated: fxRuntimeStats.tweensCreated,
    tweensActive: fxRuntimeStats.tweensActive,
    lastRun: last
      ? {
          shape: last.shape,
          asset: last.asset,
          count: last.count,
          lowEnd: last.lowEnd,
          durationMs: last.durationMs,
          objects: last.objects,
        }
      : null,
  };
}

/**
 * 清零运行时统计并清空 lastRun。
 * 若调用时仍有活动运行，它们会被标记为旧 epoch：之后的清理/完成不再计入新快照，
 * 因此重置后的计数始终自洽（不会出现负数或旧运行的残留对象）。
 */
export function resetCombatFxRuntimeStats(): void {
  fxRuntimeStats.epoch += 1;
  fxRuntimeStats.runsStarted = 0;
  fxRuntimeStats.runsCompleted = 0;
  fxRuntimeStats.runsAborted = 0;
  fxRuntimeStats.objectsCreated = 0;
  fxRuntimeStats.objectsDestroyed = 0;
  fxRuntimeStats.peakObjects = 0;
  fxRuntimeStats.tweensCreated = 0;
  fxRuntimeStats.tweensActive = 0;
  fxRuntimeStats.lastRun = null;
  fxRuntimeStats.lastRunId = 0;
}

// ---------------------------------------------------------------------------
// 单次特效运行器：统一管理图元 depth、tween、容器/定时器、销毁与 onComplete
// ---------------------------------------------------------------------------

type FxObject = Phaser.GameObjects.Image | Phaser.GameObjects.Text;

interface SpriteOptions {
  angle?: number;
  blend?: Phaser.BlendModes;
  originX?: number;
  originY?: number;
  flipX?: boolean;
}

interface OrbitOptions {
  cx?: number;
  cy?: number;
  rx0: number;
  ry0: number;
  rx1?: number;
  ry1?: number;
  a0: number;
  a1: number;
  at?: number;
  dur: number;
  ease?: string;
  /** 若提供：图元角度 = 世界径向角 + angleOffset（用于剑轮/光珠朝向）。 */
  angleOffset?: number;
}

interface GlyphOptions {
  x: number;
  y: number;
  height: number;
  maxWidth: number;
  tint: number;
  outlineTint: number;
  shadowTint?: number;
  at?: number;
  popFrom?: number;
  popDur?: number;
  drift?: number;
  fadeOutAt: number;
  fadeOutDur: number;
}

interface RunInit {
  scene: Phaser.Scene;
  /** 统计与 lastRun 用：解析后的形状。 */
  shape: FxShape;
  /** 统计与 lastRun 用：素材 key；程序化 / reduced 为 null。 */
  asset: string | null;
  cx: number;
  cy: number;
  R: number;
  sizeScale: number;
  facing: 1 | -1;
  duration: number;
  delay: number;
  c1: number;
  c2: number;
  c3: number;
  blend: Phaser.BlendModes;
  lowEnd: boolean;
  count: number;
  glyph: string;
  depth: number;
  direction: FxDirection | null;
  onComplete?: () => void;
  seed: number;
}

interface TrackedTween {
  tween: Phaser.Tweens.Tween;
  released: boolean;
}

class CombatFxRun {
  readonly scene: Phaser.Scene;
  readonly cx: number;
  readonly cy: number;
  /** 布局半径（已按安全区收缩；位置偏移以 R 为单位）。 */
  readonly R: number;
  /** 主图元基准尺寸（R × sizeScale；预设 size 相对默认值的倍率参与其中）。 */
  readonly S: number;
  readonly facing: 1 | -1;
  readonly duration: number;
  readonly delay: number;
  readonly c1: number;
  readonly c2: number;
  readonly c3: number;
  readonly blend: Phaser.BlendModes;
  readonly lowEnd: boolean;
  readonly count: number;
  readonly glyph: string;
  readonly direction: FxDirection | null;
  readonly rng: () => number;
  private readonly depthBase: number;
  private depthCursor = 0;
  private readonly objects: FxObject[] = [];
  private readonly trackedTweens: TrackedTween[] = [];
  private readonly onComplete?: () => void;
  private readonly stats: FxRunStatsHandle;
  private timer: Phaser.Time.TimerEvent | null = null;
  private finished = false;
  private maxEnd = 0;

  constructor(init: RunInit) {
    this.scene = init.scene;
    this.cx = init.cx;
    this.cy = init.cy;
    this.R = init.R;
    this.S = init.R * init.sizeScale;
    this.facing = init.facing;
    this.duration = init.duration;
    this.delay = init.delay;
    this.c1 = init.c1;
    this.c2 = init.c2;
    this.c3 = init.c3;
    this.blend = init.blend;
    this.lowEnd = init.lowEnd;
    this.count = init.count;
    this.glyph = init.glyph;
    this.direction = init.direction;
    this.depthBase = init.depth;
    this.onComplete = init.onComplete;
    this.rng = makeRng(init.seed);
    this.maxEnd = init.duration;
    this.stats = beginRunStats({
      shape: init.shape,
      asset: init.asset,
      count: init.count,
      lowEnd: init.lowEnd,
      durationMs: init.duration,
    });
  }

  /** 时间辅助：把 0–1 的进度换算为毫秒（至少 1ms）。 */
  at(fraction: number): number {
    return Math.max(1, Math.round(this.duration * fraction));
  }

  /** 朝向镜像：对有方向性的图元（弧光、爪痕等）把朝向角沿竖轴镜像。 */
  mirrorAngle(deg: number): number {
    return this.facing === 1 ? deg : 180 - deg;
  }

  /** 竖立器物的倾斜方向随朝向镜像。 */
  tilt(deg: number): number {
    return deg * this.facing;
  }

  private nextDepth(): number {
    const floor = Math.min(FX_MIN_DEPTH, this.depthBase);
    const depth = clampNumber(this.depthBase + this.depthCursor, floor, FX_MAX_DEPTH);
    this.depthCursor += 1;
    return depth;
  }

  /** 图元一创建即纳入本 run 的对象清单与统计；后续配置若抛错也会被 finish 清理。 */
  private trackObject<T extends FxObject>(obj: T): T {
    this.objects.push(obj);
    this.stats.objectCreated();
    return obj;
  }

  /**
   * 创建 tween 并纳入统计：
   * - 正常自然完成时通过 onComplete 释放 tweensActive（不改变原有动画行为）；
   * - run 结束/销毁时由 finish 统一 stop/remove，并只释放尚未释放的 tween（不重复计数）。
   */
  private createTrackedTween(config: Phaser.Types.Tweens.TweenBuilderConfig): Phaser.Tweens.Tween | null {
    let record: TrackedTween | null = null;
    const previousOnComplete = config.onComplete;
    config.onComplete = (...args: unknown[]) => {
      if (record && !record.released) {
        record.released = true;
        this.stats.tweenReleased();
      }
      if (typeof previousOnComplete === 'function') {
        (previousOnComplete as (...cbArgs: unknown[]) => void)(...args);
      }
    };
    const created = this.scene.tweens.add(config);
    if (!created) return null;
    record = { tween: created, released: false };
    this.trackedTweens.push(record);
    this.stats.tweenCreated();
    return created;
  }

  private addImage(
    key: string,
    localX: number,
    localY: number,
    width: number,
    height: number,
    tint: number,
    alpha: number,
    opts: SpriteOptions = {},
  ): Phaser.GameObjects.Image {
    const usableKey = this.scene.textures.exists(key)
      ? key
      : this.scene.textures.exists(FX_TEX.pixel)
        ? FX_TEX.pixel
        : '__MISSING';
    const image = this.scene.add.image(this.cx + localX * this.facing, this.cy + localY, usableKey);
    this.trackObject(image);
    image.setDisplaySize(Math.max(1, width), Math.max(1, height));
    image.setTint(tint & 0xffffff);
    image.setAlpha(clampNumber(alpha, 0, 1));
    image.setBlendMode(opts.blend ?? this.blend);
    image.setAngle(opts.angle ?? 0);
    if (opts.originX !== undefined || opts.originY !== undefined) {
      image.setOrigin(opts.originX ?? 0.5, opts.originY ?? 0.5);
    }
    if (opts.flipX) image.setFlipX(true);
    image.setDepth(this.nextDepth());
    return image;
  }

  /** 创建一个像素图元；localX 以「面朝方向」为 +x，自动按 facing 镜像；localY 向下为正。 */
  sprite(
    name: FxTextureName,
    localX: number,
    localY: number,
    width: number,
    height: number,
    tint: number,
    alpha = 1,
    opts: SpriteOptions = {},
  ): Phaser.GameObjects.Image {
    return this.addImage(FX_TEX[name], localX, localY, width, height, tint, alpha, opts);
  }

  /** assetKey / preset.asset 命中时使用：单张既有素材图，白 tint 保留原色。 */
  asset(key: string, width: number, height: number, alpha: number, blend: Phaser.BlendModes, flipX = false): Phaser.GameObjects.Image {
    return this.addImage(key, 0, 0, width, height, 0xffffff, alpha, { blend, flipX });
  }

  /** 给已有图元追加 tween；时间 at / dur 都是相对特效起点（毫秒）。 */
  tween(target: FxObject, props: Record<string, number>, at: number, dur: number, ease = 'Quad.easeOut'): void {
    if (this.finished) return;
    const startAt = Math.max(0, at);
    const realDur = Math.max(1, dur);
    const config: Phaser.Types.Tweens.TweenBuilderConfig = {
      targets: target,
      delay: this.delay + startAt,
      duration: realDur,
      ease,
      ...props,
    };
    const created = this.createTrackedTween(config);
    if (created) {
      this.maxEnd = Math.max(this.maxEnd, startAt + realDur);
    }
  }

  /** 椭圆轨道运动（含螺旋半径变化与朝向角）；面向朝向自动镜像。 */
  orbit(img: Phaser.GameObjects.Image, opts: OrbitOptions): void {
    if (this.finished) return;
    const startAt = Math.max(0, opts.at ?? 0);
    const rx1 = opts.rx1 ?? opts.rx0;
    const ry1 = opts.ry1 ?? opts.ry0;
    const centerX = opts.cx ?? 0;
    const centerY = opts.cy ?? 0;
    const state = { t: 0 };
    const assign = (t: number): void => {
      const angle = opts.a0 + (opts.a1 - opts.a0) * t;
      const rx = opts.rx0 + (rx1 - opts.rx0) * t;
      const ry = opts.ry0 + (ry1 - opts.ry0) * t;
      const localX = centerX + Math.cos(angle) * rx;
      const localY = centerY + Math.sin(angle) * ry;
      const worldX = this.cx + localX * this.facing;
      const worldY = this.cy + localY;
      img.setPosition(worldX, worldY);
      if (opts.angleOffset !== undefined) {
        const wcx = this.cx + centerX * this.facing;
        const wcy = this.cy + centerY;
        img.setAngle((Math.atan2(worldY - wcy, worldX - wcx) * 180) / Math.PI + opts.angleOffset);
      }
    };
    assign(0);
    const realDur = Math.max(1, opts.dur);
    const config: Phaser.Types.Tweens.TweenBuilderConfig = {
      targets: state,
      t: 1,
      delay: this.delay + startAt,
      duration: realDur,
      ease: opts.ease ?? 'Linear',
      onUpdate: () => assign(state.t),
    };
    const created = this.createTrackedTween(config);
    if (created) {
      this.maxEnd = Math.max(this.maxEnd, startAt + realDur);
    }
  }

  /** 从 (fromX, fromY) 相对倍率放大到设计尺寸（不产生回弹超界）。 */
  popXY(img: FxObject, fromX: number, fromY: number, at: number, dur: number, ease = 'Cubic.easeOut'): void {
    const baseX = img.scaleX;
    const baseY = img.scaleY;
    img.setScale(baseX * fromX, baseY * fromY);
    this.tween(img, { scaleX: baseX, scaleY: baseY }, at, dur, ease);
  }

  pop(img: FxObject, from: number, at: number, dur: number, ease = 'Cubic.easeOut'): void {
    this.popXY(img, from, from, at, dur, ease);
  }

  /** 从当前尺寸缩到当前尺寸的 factor 倍（用于向内收束的环）。 */
  shrinkTo(img: FxObject, factor: number, at: number, dur: number, ease = 'Cubic.easeIn'): void {
    const baseX = img.scaleX;
    const baseY = img.scaleY;
    this.tween(img, { scaleX: baseX * factor, scaleY: baseY * factor }, at, dur, ease);
  }

  fadeIn(img: FxObject, peak: number, at: number, dur = 70): void {
    img.setAlpha(0);
    this.tween(img, { alpha: clampNumber(peak, 0, 1) }, at, dur, 'Quad.easeOut');
  }

  fadeOut(img: FxObject, at: number, dur: number, ease = 'Quad.easeIn'): void {
    this.tween(img, { alpha: 0 }, at, dur, ease);
  }

  /** local dx 沿面朝方向（正数向前）；dy 向下为正。 */
  moveBy(img: FxObject, dx: number, dy: number, at: number, dur: number, ease = 'Cubic.easeOut'): void {
    this.tween(img, { x: img.x + dx * this.facing, y: img.y + dy }, at, dur, ease);
  }

  rotateTo(img: FxObject, angle: number, at: number, dur: number, ease = 'Cubic.easeOut'): void {
    this.tween(img, { angle }, at, dur, ease);
  }

  rotateBy(img: FxObject, delta: number, at: number, dur: number, ease = 'Linear'): void {
    this.tween(img, { angle: img.angle + delta }, at, dur, ease);
  }

  /**
   * 像素大字（sigil / seal-ring）：用 FONTS.title 的粗体低分辨率遮罩 + 三层着色
   * （深色投影 / 主色描边 / 亮色字面），带阶梯像素边与双色描边。
   */
  addGlyph(opts: GlyphOptions): void {
    const text = normalizeGlyph(this.glyph, '');
    if (!text) return;
    const meta = ensureGlyphMask(this.scene, text);
    if (!meta) {
      this.addGlyphTextFallback(text, opts);
      return;
    }
    let height = Math.max(12, opts.height);
    let width = height * (meta.width / meta.height);
    if (width > opts.maxWidth) {
      width = Math.max(8, opts.maxWidth);
      height = width * (meta.height / meta.width);
    }
    const at = opts.at ?? 0;
    const popDur = opts.popDur ?? Math.max(40, this.duration * 0.24);
    const popFrom = opts.popFrom ?? 0.55;
    const layers: { tint: number; alpha: number; scale: number; dx: number; dy: number }[] = [
      { tint: opts.shadowTint ?? 0x08121e, alpha: 0.62, scale: 1.14, dx: 0.05 * height, dy: 0.07 * height },
      { tint: opts.outlineTint, alpha: 1, scale: 1.12, dx: 0, dy: 0 },
      { tint: opts.tint, alpha: 1, scale: 1, dx: 0, dy: 0 },
    ];
    for (const layer of layers) {
      const img = this.addImage(
        meta.key,
        opts.x + layer.dx,
        opts.y + layer.dy,
        width * layer.scale,
        height * layer.scale,
        layer.tint,
        0,
      );
      this.pop(img, popFrom, at, popDur, 'Cubic.easeOut');
      this.fadeIn(img, layer.alpha, at, Math.min(80, Math.max(30, popDur * 0.6)));
      if (opts.drift) this.moveBy(img, 0, opts.drift, at, this.duration * 0.8, 'Sine.easeOut');
      this.fadeOut(img, opts.fadeOutAt, opts.fadeOutDur, 'Quad.easeIn');
    }
  }

  private addGlyphTextFallback(text: string, opts: GlyphOptions): void {
    const at = opts.at ?? 0;
    const popDur = opts.popDur ?? Math.max(40, this.duration * 0.24);
    let obj: Phaser.GameObjects.Text;
    try {
      obj = this.scene.add.text(this.cx + opts.x * this.facing, this.cy + opts.y, text, {
        fontFamily: FONTS.title,
        fontStyle: 'bold',
        fontSize: `${Math.max(20, Math.round(opts.height))}px`,
        color: colorToCss(opts.tint),
        stroke: colorToCss(opts.outlineTint),
        strokeThickness: Math.max(4, Math.round(opts.height * 0.1)),
        align: 'center',
      });
    } catch {
      return;
    }
    this.trackObject(obj);
    obj.setOrigin(0.5);
    const baseW = Math.max(1, obj.width);
    const baseH = Math.max(1, obj.height);
    const scale = Math.min(opts.height / baseH, opts.maxWidth / baseW);
    obj.setScale(scale * (opts.popFrom ?? 0.55));
    obj.setAlpha(0);
    obj.setBlendMode(this.blend);
    obj.setDepth(this.nextDepth());
    this.tween(obj, { scaleX: scale, scaleY: scale }, at, popDur, 'Cubic.easeOut');
    this.fadeIn(obj, 1, at, Math.min(80, Math.max(30, popDur * 0.6)));
    if (opts.drift) this.moveBy(obj, 0, opts.drift, at, this.duration * 0.8, 'Sine.easeOut');
    this.fadeOut(obj, opts.fadeOutAt, opts.fadeOutDur, 'Quad.easeIn');
  }

  /** reducedMotion：只画一个约 80ms 的白色像素闪光（单一图元，无位移/粒子）。 */
  buildReducedFlash(): void {
    const size = Math.max(12, 1.3 * this.S);
    const flash = this.addImage(FX_TEX.burst, 0, 0, size, size, 0xffffff, 0.82, { blend: BLEND_SCREEN });
    this.fadeOut(flash, 0, Math.min(80, this.duration), 'Quad.easeOut');
  }

  /** 启动生命周期：注册 shutdown 清理监听，定时销毁并回调 onComplete。 */
  launch(): void {
    if (this.finished) return;
    if (!isSceneUsable(this.scene)) {
      this.finish(false);
      return;
    }
    this.scene.events.once('shutdown', this.handleShutdown);
    this.scene.events.once('destroy', this.handleShutdown);
    const total = this.delay + Math.max(this.maxEnd, this.duration, 40) + 40;
    try {
      this.timer = this.scene.time.delayedCall(total, () => {
        this.timer = null;
        this.finish(true);
      });
    } catch {
      this.finish(false);
    }
  }

  /** 异常兜底：立即销毁已建图元；notify=true 时回调 onComplete 保证时间轴继续。 */
  dispose(notify: boolean): void {
    this.finish(notify);
  }

  private readonly handleShutdown = (): void => {
    this.finish(false);
  };

  private finish(completed: boolean): void {
    if (this.finished) return;
    this.finished = true;
    if (this.timer) {
      try {
        this.timer.remove(false);
      } catch {
        // 定时器可能已随 scene shutdown 被销毁。
      }
      this.timer = null;
    }
    try {
      this.scene.events.off('shutdown', this.handleShutdown);
      this.scene.events.off('destroy', this.handleShutdown);
    } catch {
      // scene 已销毁时 events 可能不可用。
    }
    const tweens = this.trackedTweens.splice(0, this.trackedTweens.length);
    for (const record of tweens) {
      try {
        if (!record.tween.isDestroyed()) {
          record.tween.stop();
          record.tween.remove();
        }
      } catch {
        // 忽略已销毁 tween。
      }
      if (!record.released) {
        record.released = true;
        this.stats.tweenReleased();
      }
    }
    const objects = this.objects.splice(0, this.objects.length);
    for (const obj of objects) {
      try {
        if (obj.active) obj.destroy();
      } catch {
        // 忽略已销毁对象。
      }
    }
    // 本 run 已释放所有跟踪对象（含已被外部销毁/销毁抛错的图元），确保计数不泄漏。
    this.stats.objectsReleased(objects.length);
    // 先落统计再回调：onComplete 内读取统计时本次运行已计为 completed/aborted。
    this.stats.runFinished(completed);
    if (completed) {
      try {
        this.onComplete?.();
      } catch (error) {
        console.warn('[combatFx] onComplete 回调异常', error);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// scene 可用性探测（CREATING=4 / RUNNING=5 可生成；PAUSED / SHUTDOWN / DESTROYED 退出）
// ---------------------------------------------------------------------------

function isSceneUsable(scene: Phaser.Scene | null | undefined): scene is Phaser.Scene {
  if (!scene || typeof scene !== 'object') return false;
  const sys = scene.sys;
  if (!sys || !scene.add || !scene.tweens || !scene.textures || !scene.events || !scene.time) return false;
  const status = sys.settings?.status;
  if (typeof status === 'number') return status === 4 || status === 5;
  try {
    return typeof sys.isActive === 'function' ? sys.isActive() : true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 43 种形状的程序化构图（全部为硬边像素图元 + tint 分层；位置以 R 为单位）
// 每个分支的位移/尺寸都控制在 SHAPE_META 的 extX/extY 包围盒内（含旋转余量）。
// ---------------------------------------------------------------------------

function buildComposition(run: CombatFxRun, shape: FxShape): void {
  const { R, S, facing, lowEnd, count: n } = run;
  const c1 = run.c1;
  const c2 = run.c2;
  const c3 = run.c3;
  const T = (fraction: number): number => run.at(fraction);
  const rnd = run.rng;

  switch (shape) {
    // ------------------------------------------------------------------ 斩击类
    case 'slash-arc': {
      const main = run.sprite('arc', -0.28 * R, 0.12 * R, 1.55 * S, 1.55 * S, c1, 0.95, { angle: run.mirrorAngle(-58) });
      run.pop(main, 0.55, 0, T(0.26), 'Cubic.easeOut');
      run.moveBy(main, 0.4 * R, -0.2 * R, 0, T(0.58), 'Cubic.easeOut');
      run.rotateTo(main, run.mirrorAngle(-20), 0, T(0.58), 'Cubic.easeOut');
      run.fadeOut(main, T(0.42), T(0.5), 'Quad.easeIn');

      const accent = run.sprite('arc', -0.16 * R, 0.05 * R, 1.2 * S, 1.2 * S, c2, 0, { angle: run.mirrorAngle(-52) });
      run.fadeIn(accent, 0.9, T(0.03), 60);
      run.pop(accent, 0.6, T(0.03), T(0.24), 'Cubic.easeOut');
      run.moveBy(accent, 0.42 * R, -0.16 * R, T(0.03), T(0.56), 'Cubic.easeOut');
      run.rotateTo(accent, run.mirrorAngle(-22), T(0.03), T(0.56), 'Cubic.easeOut');
      run.fadeOut(accent, T(0.42), T(0.48));

      const core = run.sprite('star', 0.06 * R, -0.02 * R, 0.55 * S, 0.55 * S, c3, 0);
      run.fadeIn(core, 0.95, T(0.08), 70);
      run.pop(core, 0.3, T(0.08), T(0.2));
      run.fadeOut(core, T(0.35), T(0.4));

      const lines = Math.min(3, n);
      for (let i = 0; i < lines; i += 1) {
        const line = run.sprite(
          'line',
          -0.42 * R + i * 0.08 * R,
          0.2 * R + i * 0.13 * R,
          0.75 * S,
          0.12 * S,
          i % 2 === 0 ? c2 : c3,
          0,
          { angle: run.mirrorAngle(-36) },
        );
        const delay = T(0.02 + i * 0.02);
        run.fadeIn(line, 0.6, delay, 60);
        run.popXY(line, 0.45, 1, delay, T(0.2));
        run.moveBy(line, 0.55 * R, -0.32 * R, delay, T(0.42), 'Cubic.easeOut');
        run.fadeOut(line, T(0.32 + i * 0.03), T(0.4));
      }
      for (let i = 0; i < n; i += 1) {
        const u = n > 1 ? i / (n - 1) : 0.5;
        const x = (-0.36 + u * 0.86 + (rnd() - 0.5) * 0.1) * R;
        const y = (0.34 - u * 0.68 + (rnd() - 0.5) * 0.14) * R;
        const size = (0.18 + rnd() * 0.14) * S;
        const delay = T(0.08 + u * 0.12);
        const spark = run.sprite(i % 2 === 0 ? 'star' : 'diamond', x, y, size, size, i % 2 === 0 ? c3 : c2, 0);
        run.fadeIn(spark, 0.95, delay, 60);
        run.pop(spark, 0.3, delay, T(0.2));
        run.moveBy(spark, 0.2 * R, -0.15 * R, delay, T(0.5), 'Quad.easeOut');
        run.fadeOut(spark, T(0.46 + u * 0.08), T(0.36));
      }
      break;
    }

    case 'thrust-streak': {
      const dir = run.direction;
      const ax = dir === 'back' ? -1 : dir === 'up' || dir === 'down' ? 0 : 1;
      const ay = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
      const pxs = -ay;
      const pys = ax;
      const screenAngle = (Math.atan2(ay, ax * facing) * 180) / Math.PI;
      const alongX = (s: number): number => s * R * ax;
      const alongY = (s: number): number => s * R * ay;

      const main = run.sprite('streak', alongX(-0.28), alongY(-0.28), 1.9 * S, 0.42 * S, c1, 0.95, { angle: screenAngle });
      run.pop(main, 0.6, 0, T(0.2), 'Cubic.easeOut');
      run.moveBy(main, 0.58 * R * ax, 0.58 * R * ay, 0, T(0.55), 'Cubic.easeOut');
      run.fadeOut(main, T(0.5), T(0.45));

      const core = run.sprite('streak', alongX(-0.1), alongY(-0.1), 1.2 * S, 0.24 * S, c2, 0, { angle: screenAngle });
      run.fadeIn(core, 0.95, T(0.04), 50);
      run.pop(core, 0.5, T(0.04), T(0.2), 'Cubic.easeOut');
      run.moveBy(core, 0.52 * R * ax, 0.52 * R * ay, T(0.04), T(0.52), 'Cubic.easeOut');
      run.fadeOut(core, T(0.5), T(0.42));

      const tip = run.sprite('star', alongX(0.55), alongY(0.55), 0.6 * S, 0.6 * S, c3, 0);
      run.fadeIn(tip, 0.95, T(0.16), 60);
      run.pop(tip, 0.2, T(0.16), T(0.22));
      run.rotateBy(tip, 90, T(0.16), T(0.5));
      run.fadeOut(tip, T(0.44), T(0.4));

      const lines = Math.min(3, n);
      for (let i = 0; i < lines; i += 1) {
        const lateral = (i - (lines - 1) / 2) * 0.22 * R;
        const x = alongX(-0.32) + pxs * lateral;
        const y = alongY(-0.32) + pys * lateral;
        const line = run.sprite('line', x, y, 0.8 * S, 0.1 * S, i % 2 === 0 ? c2 : c3, 0, { angle: screenAngle });
        const delay = T(0.01 + i * 0.02);
        run.fadeIn(line, 0.65, delay, 50);
        run.popXY(line, 0.4, 1, delay, T(0.18));
        run.moveBy(line, 0.55 * R * ax, 0.55 * R * ay, delay, T(0.45), 'Cubic.easeOut');
        run.fadeOut(line, T(0.36 + i * 0.02), T(0.38));
      }
      const dots = Math.max(0, n - lines);
      for (let i = 0; i < dots; i += 1) {
        const along = -0.16 + rnd() * 0.42;
        const lateral = (rnd() * 2 - 1) * 0.22;
        const x = alongX(along) + pxs * lateral * R;
        const y = alongY(along) + pys * lateral * R;
        const size = (0.14 + rnd() * 0.12) * S;
        const spark = run.sprite(i % 2 === 0 ? 'diamond' : 'pixel', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        const delay = T(0.05 + rnd() * 0.1);
        run.fadeIn(spark, 0.9, delay, 50);
        run.pop(spark, 0.3, delay, T(0.16));
        run.moveBy(spark, 0.42 * R * ax, 0.42 * R * ay, delay, T(0.5), 'Cubic.easeOut');
        run.fadeOut(spark, T(0.48), T(0.36));
      }
      break;
    }

    case 'sweep-arc': {
      const main = run.sprite('arcWide', -0.24 * R, 0.1 * R, 1.85 * S, 1.85 * S, c1, 0.95, { angle: run.mirrorAngle(-26) });
      run.pop(main, 0.6, 0, T(0.25), 'Cubic.easeOut');
      run.moveBy(main, 0.52 * R, -0.2 * R, 0, T(0.62), 'Cubic.easeOut');
      run.rotateTo(main, run.mirrorAngle(10), 0, T(0.62), 'Cubic.easeOut');
      run.fadeOut(main, T(0.45), T(0.5));

      const second = run.sprite('arc', 0.12 * R, -0.02 * R, 1.35 * S, 1.35 * S, c2, 0, { angle: run.mirrorAngle(36) });
      run.fadeIn(second, 0.85, T(0.06), 60);
      run.pop(second, 0.5, T(0.06), T(0.24), 'Cubic.easeOut');
      run.moveBy(second, -0.35 * R, 0.12 * R, T(0.06), T(0.56), 'Cubic.easeOut');
      run.rotateTo(second, run.mirrorAngle(-10), T(0.06), T(0.56), 'Cubic.easeOut');
      run.fadeOut(second, T(0.5), T(0.45));

      const sweep = run.sprite('line', -0.25 * R, 0.1 * R, 1.45 * S, 0.16 * S, c3, 0);
      run.fadeIn(sweep, 0.65, T(0.02), 50);
      run.popXY(sweep, 0.3, 1, T(0.02), T(0.22));
      run.moveBy(sweep, 0.35 * R, -0.08 * R, T(0.02), T(0.55), 'Cubic.easeOut');
      run.fadeOut(sweep, T(0.35), T(0.5));

      const core = run.sprite('star', 0.05 * R, 0.05 * R, 0.5 * S, 0.5 * S, c3, 0);
      run.fadeIn(core, 0.95, T(0.08), 60);
      run.pop(core, 0.25, T(0.08), T(0.22));
      run.fadeOut(core, T(0.38), T(0.42));

      for (let i = 0; i < n; i += 1) {
        const u = n > 1 ? i / (n - 1) : 0.5;
        const ang = ((-55 + u * 110) * Math.PI) / 180;
        const rad = (0.48 + rnd() * 0.18) * R;
        const x = Math.cos(ang) * rad;
        const y = Math.sin(ang) * rad * 0.9 - 0.02 * R;
        const size = (0.2 + rnd() * 0.14) * S;
        const delay = T(0.06 + rnd() * 0.12);
        const spark = run.sprite(i % 2 === 0 ? 'star' : 'diamond', x, y, size, size, i % 2 === 0 ? c3 : c2, 0);
        run.fadeIn(spark, 0.95, delay, 60);
        run.pop(spark, 0.3, delay, T(0.2));
        run.moveBy(spark, 0.22 * R, -0.08 * R, delay, T(0.5));
        run.fadeOut(spark, T(0.52 + u * 0.08), T(0.34));
      }
      break;
    }

    // ------------------------------------------------------------------ 环 / 星爆
    case 'spin-ring': {
      const ring = run.sprite('ring', 0, 0, 1.66 * S, 1.66 * S, c1, 0.95);
      run.pop(ring, 0.45, 0, T(0.22), 'Cubic.easeOut');
      run.rotateTo(ring, 200 * facing, 0, T(0.7), 'Cubic.easeOut');
      run.fadeOut(ring, T(0.62), T(0.38));

      const dash = run.sprite('ringDash', 0, 0, 1.4 * S, 1.4 * S, c2, 0);
      run.fadeIn(dash, 0.9, T(0.05), 60);
      run.pop(dash, 0.5, T(0.05), T(0.24), 'Cubic.easeOut');
      run.rotateTo(dash, -260 * facing, T(0.05), T(0.6), 'Cubic.easeOut');
      run.fadeOut(dash, T(0.56), T(0.4));

      const inner = run.sprite('ring', 0, 0, 1.0 * S, 1.0 * S, c3, 0);
      run.fadeIn(inner, 0.7, T(0.1), 60);
      run.pop(inner, 0.4, T(0.1), T(0.22));
      run.rotateTo(inner, 150 * facing, T(0.1), T(0.55));
      run.fadeOut(inner, T(0.5), T(0.45));

      const core = run.sprite('star', 0, 0, 0.55 * S, 0.55 * S, c3, 0);
      run.fadeIn(core, 0.95, T(0.06), 60);
      run.pop(core, 0.2, T(0.06), T(0.24));
      run.rotateTo(core, 90 * facing, T(0.06), T(0.8));
      run.fadeOut(core, T(0.54), T(0.4));

      const stars = Math.max(1, Math.min(n, 10));
      for (let i = 0; i < stars; i += 1) {
        const a0 = (i / stars) * Math.PI * 2;
        const size = (0.24 + rnd() * 0.1) * S;
        const star = run.sprite(
          'star',
          Math.cos(a0) * 0.68 * R,
          Math.sin(a0) * 0.68 * R,
          size,
          size,
          i % 3 === 0 ? c3 : i % 3 === 1 ? c2 : c1,
          0,
        );
        const delay = T(0.03 + Math.min(i, 6) * 0.02);
        run.fadeIn(star, 0.95, delay, 60);
        run.pop(star, 0.3, delay, T(0.22));
        run.orbit(star, { rx0: 0.68 * R, ry0: 0.68 * R, a0, a1: a0 + 1.9 * Math.PI, at: 0, dur: T(0.9), ease: 'Linear' });
        run.fadeOut(star, T(0.62), T(0.36));
      }
      for (let i = 0; i < 2; i += 1) {
        const a0 = i * Math.PI + 0.6;
        const dot = run.sprite('diamond', Math.cos(a0) * 0.46 * R, Math.sin(a0) * 0.46 * R, 0.2 * S, 0.2 * S, c3, 0);
        run.fadeIn(dot, 0.85, T(0.08), 50);
        run.orbit(dot, { rx0: 0.46 * R, ry0: 0.46 * R, a0, a1: a0 - 2.2 * Math.PI, at: 0, dur: T(0.9), ease: 'Linear' });
        run.fadeOut(dot, T(0.58), T(0.4));
      }
      break;
    }

    case 'smash': {
      const dirY = run.direction === 'up' ? -1 : 1;
      const impactX = 0;
      const impactY = 0.32 * R * dirY;

      for (let i = 0; i < 3; i += 1) {
        const streak = run.sprite('streak', (i - 1) * 0.2 * R, -0.5 * R * dirY, 0.95 * S, 0.2 * S, i === 1 ? c1 : c2, 0, {
          angle: 90 * dirY,
        });
        run.fadeIn(streak, 0.9, 0, 50);
        run.popXY(streak, 0.5, 1, 0, T(0.12));
        run.moveBy(streak, 0, 0.62 * R * dirY, 0, T(0.16), 'Quad.easeIn');
        run.fadeOut(streak, T(0.12), T(0.1));
      }

      const burst = run.sprite('burst', impactX, impactY, 1.36 * S, 1.36 * S, c1, 0.95, { angle: 0 });
      run.pop(burst, 0.35, T(0.12), T(0.2), 'Cubic.easeOut');
      run.rotateTo(burst, 18 * facing, T(0.12), T(0.76), 'Sine.easeOut');
      run.fadeOut(burst, T(0.5), T(0.45));

      const star = run.sprite('star', impactX, impactY, 0.95 * S, 0.95 * S, c2, 0);
      run.fadeIn(star, 0.95, T(0.14), 60);
      run.pop(star, 0.3, T(0.14), T(0.2));
      run.fadeOut(star, T(0.46), T(0.36));

      const ring = run.sprite('ring', impactX, impactY, 1.25 * S, 1.25 * S, c3, 0);
      run.fadeIn(ring, 0.85, T(0.13), 50);
      run.pop(ring, 0.3, T(0.13), T(0.5), 'Cubic.easeOut');
      run.fadeOut(ring, T(0.45), T(0.42));

      if (!lowEnd) {
        const ring2 = run.sprite('ring', impactX, impactY, 0.95 * S, 0.95 * S, c2, 0);
        run.fadeIn(ring2, 0.6, T(0.22), 50);
        run.pop(ring2, 0.3, T(0.22), T(0.46));
        run.fadeOut(ring2, T(0.48), T(0.4));
      }

      for (let i = 0; i < n; i += 1) {
        const phi = ((-170 + (i / Math.max(1, n)) * 160 + (rnd() - 0.5) * 14) * Math.PI) / 180;
        const startR = 0.08 * R;
        const x = impactX + Math.cos(phi) * startR;
        const y = impactY + Math.sin(phi) * startR * 0.8;
        const size = (0.16 + rnd() * 0.14) * S;
        const debris = run.sprite(i % 3 === 0 ? 'shard' : i % 2 === 0 ? 'diamond' : 'pixel', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        const delay = T(0.14 + Math.min(i, 6) * 0.012);
        run.fadeIn(debris, 0.95, delay, 50);
        run.pop(debris, 0.4, delay, T(0.14));
        run.moveBy(debris, Math.cos(phi) * (0.45 + rnd() * 0.15) * R, Math.sin(phi) * (0.4 + rnd() * 0.12) * R, delay, T(0.58), 'Cubic.easeOut');
        run.rotateBy(debris, (rnd() * 2 - 1) * 160, delay, T(0.58));
        run.fadeOut(debris, T(0.5), T(0.42));
      }

      if (!lowEnd) {
        for (let i = 0; i < 2; i += 1) {
          const side = i === 0 ? -1 : 1;
          const dust = run.sprite('puff', side * 0.36 * R, 0.42 * R * dirY, 0.46 * S, 0.38 * S, c3, 0);
          run.fadeIn(dust, 0.55, T(0.14), 60);
          run.pop(dust, 0.5, T(0.14), T(0.28));
          run.moveBy(dust, side * 0.12 * R, -0.08 * R * dirY, T(0.14), T(0.6));
          run.fadeOut(dust, T(0.44), T(0.44));
          if (i === 0) {
            for (let k = 0; k < 2; k += 1) {
              const line = run.sprite('line', (k === 0 ? -0.24 : 0.24) * R, 0.38 * R * dirY, 0.8 * S, 0.12 * S, c2, 0);
              run.fadeIn(line, 0.6, T(0.14), 50);
              run.popXY(line, 0.3, 1, T(0.14), T(0.2));
              run.moveBy(line, (k === 0 ? -1 : 1) * 0.3 * R, 0, T(0.14), T(0.46));
              run.fadeOut(line, T(0.38), T(0.4));
            }
          }
        }
      }
      break;
    }

    case 'impact-star': {
      const inward = run.direction === 'in';
      const burst = run.sprite('burst', 0, 0, 1.7 * S, 1.7 * S, c1, 0.95, { angle: 0 });
      run.pop(burst, 0.28, 0, T(0.22), 'Cubic.easeOut');
      run.rotateTo(burst, 18 * facing, 0, T(0.72), 'Sine.easeOut');
      run.fadeOut(burst, T(0.48), T(0.45));

      const inner = run.sprite('burst', 0, 0, 1.02 * S, 1.02 * S, c2, 0);
      run.fadeIn(inner, 0.95, T(0.04), 50);
      run.pop(inner, 0.2, T(0.04), T(0.2), 'Cubic.easeOut');
      run.rotateTo(inner, -30 * facing, T(0.04), T(0.68), 'Sine.easeOut');
      run.fadeOut(inner, T(0.42), T(0.4));

      const core = run.sprite('star', 0, 0, 0.8 * S, 0.8 * S, c3, 0);
      run.fadeIn(core, 0.98, T(0.03), 50);
      run.pop(core, 0.2, T(0.03), T(0.22));
      run.rotateTo(core, 90 * facing, T(0.03), T(0.7));
      run.fadeOut(core, T(0.4), T(0.4));

      const halo = run.sprite('ringDash', 0, 0, 1.56 * S, 1.56 * S, c2, 0);
      run.fadeIn(halo, 0.7, T(0.02), 50);
      run.pop(halo, 0.3, T(0.02), T(0.55), 'Cubic.easeOut');
      run.rotateTo(halo, 100 * facing, T(0.02), T(0.75));
      run.fadeOut(halo, T(0.38), T(0.55));

      for (let i = 0; i < n; i += 1) {
        const ang = (i / Math.max(1, n)) * Math.PI * 2 + 0.25;
        const startR = inward ? (0.68 + rnd() * 0.08) * R : (0.2 + rnd() * 0.08) * R;
        const endR = inward ? (0.22 + rnd() * 0.06) * R : (0.62 + rnd() * 0.14) * R;
        const x = Math.cos(ang) * startR;
        const y = Math.sin(ang) * startR;
        const size = (0.18 + rnd() * 0.14) * S;
        const spark = run.sprite(i % 2 === 0 ? 'star' : 'diamond', x, y, size, size, i % 2 === 0 ? c3 : c2, 0);
        const delay = T(0.03 + Math.min(i, 8) * 0.01);
        run.fadeIn(spark, 0.95, delay, 50);
        run.pop(spark, 0.3, delay, T(0.2));
        run.moveBy(spark, Math.cos(ang) * (endR - startR), Math.sin(ang) * (endR - startR), delay, T(0.62), 'Quad.easeOut');
        run.fadeOut(spark, T(0.5), T(0.4));
      }
      break;
    }

    case 'ring-pulse': {
      const inward = run.direction === 'in';
      const ringSizes: readonly number[] = [1.6, 1.5, 1.4];
      const tints: readonly number[] = [c1, c2, c3];
      for (let i = 0; i < 3; i += 1) {
        const si = T(0.02 + i * 0.11);
        const ring = run.sprite('ring', 0, 0, ringSizes[i] * S, ringSizes[i] * S, tints[i], inward ? 0 : 0.92);
        if (inward) {
          run.fadeIn(ring, 0.9, si, 50);
          run.shrinkTo(ring, 0.22, si, T(0.62), 'Cubic.easeIn');
          run.fadeOut(ring, si + T(0.2), T(0.42));
        } else {
          run.pop(ring, 0.28, si, T(0.6), 'Cubic.easeOut');
          run.fadeOut(ring, si + T(0.38), T(0.36));
        }
      }
      const core = run.sprite('star', 0, 0, 0.42 * S, 0.42 * S, c3, 0);
      run.fadeIn(core, 0.95, T(0.02), 50);
      run.pop(core, 0.2, T(0.02), T(0.24));
      run.rotateTo(core, 90 * facing, T(0.02), T(0.7));
      run.fadeOut(core, T(0.4), T(0.42));

      for (let i = 0; i < n; i += 1) {
        const ang = (i / Math.max(1, n)) * Math.PI * 2 + rnd() * 0.3;
        const startR = (inward ? 0.76 : 0.52 + rnd() * 0.08) * R;
        const delta = (inward ? -0.22 : 0.14 + rnd() * 0.06) * R;
        const x = Math.cos(ang) * startR;
        const y = Math.sin(ang) * startR;
        const size = (0.16 + rnd() * 0.1) * S;
        const dot = run.sprite(i % 2 === 0 ? 'diamond' : 'pixel', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        const delay = T(0.06 + rnd() * 0.14);
        run.fadeIn(dot, 0.9, delay, 50);
        run.pop(dot, 0.3, delay, T(0.18));
        run.moveBy(dot, Math.cos(ang) * delta, Math.sin(ang) * delta, delay, T(0.55));
        run.fadeOut(dot, T(0.5), T(0.4));
      }
      break;
    }

    // ------------------------------------------------------------------ 自然元素
    case 'flame': {
      if (!lowEnd) {
        const base = run.sprite('ring', 0, 0.36 * R, 1.3 * S, 0.5 * S, c3, 0);
        run.fadeIn(base, 0.45, T(0.03), 60);
        run.pop(base, 0.4, T(0.03), T(0.55));
        run.fadeOut(base, T(0.42), T(0.5));
      }

      const main = run.sprite('flame', 0, 0.12 * R, 0.9 * S, 1.45 * S, c1, 0.95);
      run.pop(main, 0.4, 0, T(0.26), 'Cubic.easeOut');
      run.moveBy(main, 0, -0.14 * R, 0, T(0.75), 'Sine.easeOut');
      run.fadeOut(main, T(0.55), T(0.42));

      const inner = run.sprite('flame', 0, 0.3 * R, 0.5 * S, 0.85 * S, c2, 0);
      run.fadeIn(inner, 0.9, T(0.04), 60);
      run.pop(inner, 0.4, T(0.04), T(0.24));
      run.moveBy(inner, 0, -0.1 * R, T(0.04), T(0.66), 'Sine.easeOut');
      run.fadeOut(inner, T(0.5), T(0.38));

      const flank = lowEnd ? Math.min(2, n) : Math.min(4, Math.max(2, Math.round(n * 0.6)));
      for (let i = 0; i < flank; i += 1) {
        const side = i % 2 === 0 ? -1 : 1;
        const dist = 0.32 + Math.floor(i / 2) * 0.18;
        const w = (0.42 + rnd() * 0.2) * S;
        const delay = T(0.05 + i * 0.04);
        const flame = run.sprite('flame', side * dist * R, (0.28 + rnd() * 0.15) * R, w, w * 1.55, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(flame, 0.9, delay, 60);
        run.pop(flame, 0.4, delay, T(0.24));
        run.moveBy(flame, 0, -0.18 * R, delay, T(0.6), 'Sine.easeOut');
        run.fadeOut(flame, delay + T(0.35), T(0.4));
      }

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.55 * R;
        const y = (0.2 + rnd() * 0.35) * R;
        const size = (0.09 + rnd() * 0.08) * S;
        const delay = T(0.08 + Math.min(i, 7) * 0.02);
        const ember = run.sprite(i % 2 === 0 ? 'pixel' : 'diamond', x, y, size, size, i % 2 === 0 ? c3 : c2, 0);
        run.fadeIn(ember, 0.9, delay, 50);
        run.moveBy(ember, (rnd() - 0.5) * 0.2 * R, -(0.45 + rnd() * 0.35) * R, delay, T(0.62), 'Sine.easeOut');
        run.fadeOut(ember, delay + T(0.34), T(0.36));
      }
      break;
    }

    case 'water-wave': {
      const flow = run.direction === 'back' ? -1 : 1;
      const waves: { x: number; y: number; w: number; h: number; tint: number; alpha: number; delay: number; drift: number; rise: number; size: number }[] = [
        { x: -0.05, y: 0.08, w: 1.85, h: 0.62, tint: c1, alpha: 0.9, delay: 0, drift: 0.12, rise: -0.06, size: 1 },
        { x: 0.05, y: 0.26, w: 1.55, h: 0.52, tint: c2, alpha: 0.8, delay: 0.07, drift: 0.15, rise: -0.04, size: 1 },
        { x: -0.08, y: -0.1, w: 1.4, h: 0.46, tint: c3, alpha: 0.65, delay: 0.13, drift: 0.1, rise: -0.1, size: 1 },
      ];
      for (const spec of waves) {
        const wave = run.sprite('wave', spec.x * R, spec.y * R, spec.w * S, spec.h * S, spec.tint, spec.alpha);
        run.pop(wave, 0.55, T(spec.delay), T(0.3), 'Cubic.easeOut');
        run.moveBy(wave, spec.drift * R * flow, spec.rise * R, T(spec.delay), T(0.78), 'Sine.easeOut');
        run.fadeOut(wave, T(0.5 + spec.delay), T(0.45));
        run.fadeIn(wave, spec.alpha, T(spec.delay), 70);
      }
      const core = run.sprite('star', 0.05 * R, 0.08 * R, 0.5 * S, 0.5 * S, c3, 0);
      run.fadeIn(core, 0.95, T(0.04), 50);
      run.pop(core, 0.2, T(0.04), T(0.22));
      run.rotateTo(core, 90 * facing, T(0.04), T(0.7));
      run.fadeOut(core, T(0.4), T(0.42));

      for (let i = 0; i < n; i += 1) {
        const side = i % 2 === 0 ? -1 : 1;
        const x = (rnd() * 2 - 1) * 0.6 * R;
        const y = (0.26 + rnd() * 0.16) * R;
        const size = (0.15 + rnd() * 0.12) * S;
        const delay = T(0.1 + Math.min(i, 6) * 0.04);
        const bubble = run.sprite(i % 2 === 0 ? 'orb' : 'diamond', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(bubble, 0.9, delay, 50);
        run.pop(bubble, 0.3, delay, T(0.2));
        run.moveBy(bubble, side * (0.06 + rnd() * 0.12) * R + flow * 0.06 * R, -(0.32 + rnd() * 0.34) * R, delay, T(0.58), 'Sine.easeOut');
        run.fadeOut(bubble, delay + T(0.36), T(0.4));
      }
      break;
    }

    case 'wind-lines': {
      const vertical = run.direction === 'up' || run.direction === 'down';
      const vdir = run.direction === 'up' ? -1 : 1;
      const ds = run.direction === 'back' ? -1 : 1;
      const tracks: readonly number[] = [-0.28, 0.02, 0.3];
      const tints: readonly number[] = [c1, c2, c3];
      for (let i = 0; i < 3; i += 1) {
        const delay = T(i * 0.05);
        const lateral = tracks[i] * R;
        const wind = vertical
          ? run.sprite('wind', lateral, -0.2 * R * vdir, 1.25 * S, 0.56 * S, tints[i], 0.9, { angle: 90 * vdir })
          : run.sprite('wind', -0.22 * R * ds, lateral, 1.25 * S, 0.56 * S, tints[i], 0.9, { flipX: ds * facing < 0 });
        run.pop(wind, 0.55, delay, T(0.28), 'Cubic.easeOut');
        if (vertical) run.moveBy(wind, 0, 0.62 * R * vdir, delay, T(0.62), 'Cubic.easeOut');
        else run.moveBy(wind, 0.62 * R * ds, 0, delay, T(0.62), 'Cubic.easeOut');
        run.fadeOut(wind, T(0.5 + i * 0.03), T(0.42));
      }

      const leaves = Math.ceil(n / 2);
      for (let i = 0; i < n; i += 1) {
        const along = (rnd() * 2 - 1) * 0.35 * R;
        const lateral = (rnd() * 2 - 1) * 0.52 * R;
        const delay = T(0.05 + Math.min(i, 7) * 0.03);
        if (i < leaves) {
          const w = (0.3 + rnd() * 0.12) * S;
          const x = vertical ? lateral : along * ds;
          const y = vertical ? along * vdir : lateral;
          const leaf = run.sprite('leaf', x, y, w, w * 0.6, i % 2 === 0 ? c2 : c3, 0, { angle: run.tilt((rnd() * 2 - 1) * 40) });
          run.fadeIn(leaf, 0.95, delay, 50);
          run.pop(leaf, 0.3, delay, T(0.18));
          if (vertical) run.moveBy(leaf, 0, 0.6 * R * vdir, delay, T(0.58), 'Cubic.easeOut');
          else run.moveBy(leaf, 0.6 * R * ds, 0, delay, T(0.58), 'Cubic.easeOut');
          run.rotateBy(leaf, run.tilt((rnd() > 0.5 ? 1 : -1) * 220), delay, T(0.58), 'Sine.easeOut');
          run.fadeOut(leaf, delay + T(0.34), T(0.36));
        } else {
          const x = vertical ? lateral : -0.3 * R * ds;
          const y = vertical ? -0.3 * R * vdir : lateral;
          const line = run.sprite('line', x, y, 0.65 * S, 0.1 * S, c2, 0, { angle: vertical ? 90 * vdir : 0 });
          run.fadeIn(line, 0.7, delay, 50);
          run.popXY(line, 0.4, 1, delay, T(0.18));
          if (vertical) run.moveBy(line, 0, 0.65 * R * vdir, delay, T(0.5), 'Cubic.easeOut');
          else run.moveBy(line, 0.65 * R * ds, 0, delay, T(0.5), 'Cubic.easeOut');
          run.fadeOut(line, T(0.46), T(0.4));
        }
      }
      break;
    }

    case 'gold-cloud': {
      const clouds: { x: number; y: number; w: number; h: number; tint: number; alpha: number; delay: number; driftX: number; driftY: number }[] = [
        { x: 0, y: 0.04, w: 1.9, h: 1.05, tint: c1, alpha: 0.95, delay: 0, driftX: 0, driftY: -0.12 },
        { x: -0.34, y: 0.22, w: 1.05, h: 0.6, tint: c2, alpha: 0.85, delay: 0.08, driftX: -0.1, driftY: -0.18 },
        { x: 0.34, y: -0.06, w: 1.0, h: 0.56, tint: c2, alpha: 0.85, delay: 0.13, driftX: 0.08, driftY: -0.14 },
      ];
      for (const spec of clouds) {
        const cloud = run.sprite('cloud', spec.x * R, spec.y * R, spec.w * S, spec.h * S, spec.tint, spec.alpha);
        run.pop(cloud, 0.55, T(spec.delay), T(0.3), 'Cubic.easeOut');
        run.moveBy(cloud, spec.driftX * R, spec.driftY * R, T(spec.delay), T(0.72), 'Sine.easeOut');
        run.fadeOut(cloud, T(0.56 + spec.delay), T(0.4));
      }
      const star = run.sprite('star', 0, 0.02 * R, 0.6 * S, 0.6 * S, c3, 0);
      run.fadeIn(star, 0.95, T(0.08), 60);
      run.pop(star, 0.2, T(0.08), T(0.24));
      run.rotateTo(star, 90, T(0.08), T(0.72));
      run.fadeOut(star, T(0.46), T(0.4));

      const starCount = Math.ceil(n * 0.6);
      for (let i = 0; i < n; i += 1) {
        const isStar = i < starCount;
        const x = (rnd() * 2 - 1) * 0.72 * R;
        const y = (-0.42 + rnd() * 0.78) * R;
        const size = isStar ? (0.18 + rnd() * 0.2) * S : (0.1 + rnd() * 0.08) * S;
        const delay = T(0.06 + rnd() * 0.2);
        const spark = run.sprite(isStar ? 'star' : i % 2 === 0 ? 'diamond' : 'pixel', x, y, size, size, isStar ? c3 : c2, 0);
        run.fadeIn(spark, 0.95, delay, 60);
        run.pop(spark, 0.2, delay, T(0.22));
        run.moveBy(spark, 0, -0.12 * R, delay, T(0.55), 'Sine.easeOut');
        run.fadeOut(spark, delay + T(0.34), T(0.36));
      }
      break;
    }

    case 'dark-mist': {
      const flanks: { x: number; y: number; w: number; h: number; tint: number; rot: number; driftX: number }[] = [
        { x: -0.42, y: 0.22, w: 1.0, h: 0.85, tint: c2, rot: -12, driftX: -0.06 },
        { x: 0.42, y: 0.06, w: 0.95, h: 0.8, tint: c2, rot: 12, driftX: 0.06 },
        { x: 0.14, y: -0.34, w: 0.9, h: 0.75, tint: c3, rot: -9, driftX: 0.04 },
        { x: -0.2, y: 0.36, w: 0.82, h: 0.68, tint: c1, rot: 10, driftX: -0.04 },
      ];
      const flankN = lowEnd ? 2 : flanks.length;
      for (let i = 0; i < flankN; i += 1) {
        const spec = flanks[i];
        const delay = T(0.06 + i * 0.05);
        const puff = run.sprite('puff', spec.x * R, spec.y * R, spec.w * S, spec.h * S, spec.tint, 0.55, { angle: run.tilt(spec.rot) });
        run.fadeIn(puff, 0.55, delay, 100);
        run.pop(puff, 0.5, delay, T(0.4), 'Sine.easeOut');
        run.moveBy(puff, spec.driftX * R, -0.1 * R, delay, T(0.66), 'Sine.easeOut');
        run.fadeOut(puff, T(0.55 + i * 0.02), T(0.4));
      }

      const main = run.sprite('puff', 0, 0.02 * R, 1.45 * S, 1.25 * S, c1, 0.72, { angle: run.tilt(4) });
      run.pop(main, 0.6, 0, T(0.45), 'Sine.easeOut');
      run.moveBy(main, 0, -0.08 * R, 0, T(0.85), 'Sine.easeOut');
      run.rotateTo(main, run.tilt(10), 0, T(0.9), 'Sine.easeInOut');
      run.fadeOut(main, T(0.55), T(0.42));

      const swirl = run.sprite('ringDash', 0, 0.02 * R, 1.5 * S, 1.5 * S, c2, 0);
      run.fadeIn(swirl, 0.42, T(0.05), 80);
      run.pop(swirl, 0.5, T(0.05), T(0.4), 'Sine.easeOut');
      run.rotateTo(swirl, 120 * facing, T(0.05), T(0.9));
      run.fadeOut(swirl, T(0.5), T(0.45));

      const puffs = Math.ceil(n / 2);
      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.55 * R;
        const y = (-0.2 + rnd() * 0.6) * R;
        const delay = T(0.08 + Math.min(i, 7) * 0.025);
        if (i < puffs) {
          const w = (0.34 + rnd() * 0.16) * S;
          const small = run.sprite('puff', x, y, w, w * 0.85, c3, 0, { angle: run.tilt((rnd() * 2 - 1) * 30) });
          run.fadeIn(small, 0.5, delay, 80);
          run.pop(small, 0.5, delay, T(0.3));
          run.moveBy(small, (rnd() - 0.5) * 0.1 * R, -0.25 * R, delay, T(0.62), 'Sine.easeOut');
          run.fadeOut(small, delay + T(0.34), T(0.36));
        } else {
          const size = (0.12 + rnd() * 0.1) * S;
          const mote = run.sprite(i % 2 === 0 ? 'diamond' : 'pixel', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
          run.fadeIn(mote, 0.8, delay, 60);
          run.pop(mote, 0.3, delay, T(0.2));
          run.moveBy(mote, (rnd() - 0.5) * 0.12 * R, -0.35 * R, delay, T(0.62), 'Sine.easeOut');
          run.fadeOut(mote, delay + T(0.34), T(0.36));
        }
      }
      break;
    }

    // ------------------------------------------------------------------ 法阵 / 治疗 / 护盾
    case 'seal-ring': {
      const outer = run.sprite('runeRing', 0, 0, 1.9 * S, 1.9 * S, c1, 0.95);
      run.pop(outer, 0.42, 0, T(0.28), 'Cubic.easeOut');
      run.rotateTo(outer, 110 * facing, 0, T(0.9), 'Cubic.easeOut');
      run.fadeOut(outer, T(0.62), T(0.36));

      const inner = run.sprite('runeRing', 0, 0, 1.42 * S, 1.42 * S, c2, 0);
      run.fadeIn(inner, 0.85, T(0.06), 60);
      run.pop(inner, 0.5, T(0.06), T(0.26), 'Cubic.easeOut');
      run.rotateTo(inner, -160 * facing, T(0.06), T(0.85), 'Cubic.easeOut');
      run.fadeOut(inner, T(0.58), T(0.38));

      const dash = run.sprite('ringDash', 0, 0, 1.7 * S, 1.7 * S, c3, 0);
      run.fadeIn(dash, 0.62, T(0.03), 60);
      run.pop(dash, 0.5, T(0.03), T(0.28), 'Cubic.easeOut');
      run.rotateTo(dash, 200 * facing, T(0.03), T(0.85), 'Cubic.easeOut');
      run.fadeOut(dash, T(0.55), T(0.4));

      run.addGlyph({
        x: 0,
        y: 0.02 * R,
        height: 0.72 * S,
        maxWidth: 1.35 * S,
        tint: c2,
        outlineTint: c1,
        at: T(0.06),
        popFrom: 0.55,
        popDur: T(0.24),
        drift: -0.04 * R,
        fadeOutAt: T(0.68),
        fadeOutDur: T(0.3),
      });

      for (let i = 0; i < n; i += 1) {
        const a0 = (i / Math.max(1, n)) * Math.PI * 2 + 0.35;
        const size = (0.18 + rnd() * 0.08) * S;
        const mote = run.sprite(i % 2 === 0 ? 'diamond' : 'star', Math.cos(a0) * 0.82 * R, Math.sin(a0) * 0.82 * R, size, size, i % 2 === 0 ? c2 : c3, 0);
        const delay = T(0.1 + Math.min(i, 7) * 0.025);
        run.fadeIn(mote, 0.9, delay, 60);
        run.pop(mote, 0.3, delay, T(0.2));
        run.orbit(mote, { rx0: 0.82 * R, ry0: 0.82 * R, a0, a1: a0 + 0.7, at: T(0.05), dur: T(0.82), ease: 'Sine.easeOut' });
        run.fadeOut(mote, T(0.6), T(0.34));
      }
      break;
    }

    case 'heal-plus': {
      const base = run.sprite('ring', 0, 0.32 * R, 1.2 * S, 1.2 * S, c2, 0);
      run.fadeIn(base, 0.42, T(0.02), 60);
      run.pop(base, 0.3, T(0.02), T(0.6), 'Cubic.easeOut');
      run.fadeOut(base, T(0.4), T(0.5));

      const main = run.sprite('plus', 0, 0.05 * R, 0.85 * S, 0.85 * S, c1, 0.95);
      run.pop(main, 0.35, 0, T(0.26), 'Cubic.easeOut');
      run.moveBy(main, 0, -0.2 * R, 0, T(0.8), 'Sine.easeOut');
      run.fadeOut(main, T(0.58), T(0.4));

      const p2 = run.sprite('plus', -0.34 * R, 0.34 * R, 0.46 * S, 0.46 * S, c2, 0);
      const d2 = T(0.08);
      run.fadeIn(p2, 0.9, d2, 60);
      run.pop(p2, 0.35, d2, T(0.22));
      run.moveBy(p2, 0, -0.18 * R, d2, T(0.66), 'Sine.easeOut');
      run.fadeOut(p2, T(0.58), T(0.4));

      const p3 = run.sprite('plus', 0.33 * R, -0.1 * R, 0.42 * S, 0.42 * S, c3, 0);
      const d3 = T(0.16);
      run.fadeIn(p3, 0.9, d3, 60);
      run.pop(p3, 0.35, d3, T(0.22));
      run.moveBy(p3, 0, -0.16 * R, d3, T(0.6), 'Sine.easeOut');
      run.fadeOut(p3, T(0.58), T(0.4));

      for (let i = 0; i < n; i += 1) {
        const x = (-0.52 + (i / Math.max(1, n - 1)) * 1.04 + (rnd() - 0.5) * 0.1) * R;
        const y = (0.42 + rnd() * 0.12) * R;
        const size = (0.22 + rnd() * 0.14) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.025);
        const plus = run.sprite(i % 3 === 2 ? 'diamond' : 'plus', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(plus, 0.92, delay, 60);
        run.pop(plus, 0.3, delay, T(0.2));
        run.moveBy(plus, (rnd() - 0.5) * 0.08 * R, -(0.45 + rnd() * 0.2) * R, delay, T(0.62), 'Sine.easeOut');
        run.fadeOut(plus, delay + T(0.34), T(0.36));
      }
      break;
    }

    case 'shield-bubble': {
      const bubble = run.sprite('ring', 0, 0, 1.72 * S, 1.72 * S, c1, 0.95);
      run.pop(bubble, 0.35, 0, T(0.25), 'Cubic.easeOut');
      run.fadeOut(bubble, T(0.62), T(0.36));

      const dash = run.sprite('ringDash', 0, 0, 1.86 * S, 1.86 * S, c2, 0);
      run.fadeIn(dash, 0.75, T(0.03), 60);
      run.pop(dash, 0.45, T(0.03), T(0.28), 'Cubic.easeOut');
      run.rotateTo(dash, 180 * facing, T(0.03), T(0.9));
      run.fadeOut(dash, T(0.6), T(0.38));

      const shine1 = run.sprite('arc', -0.55 * R, -0.55 * R, 0.38 * S, 0.38 * S, c3, 0, { angle: run.mirrorAngle(-135) });
      run.fadeIn(shine1, 0.95, T(0.06), 60);
      run.pop(shine1, 0.4, T(0.06), T(0.24));
      run.fadeOut(shine1, T(0.56), T(0.4));
      const shine2 = run.sprite('arc', 0.34 * R, 0.55 * R, 0.32 * S, 0.32 * S, c2, 0, { angle: run.mirrorAngle(45) });
      run.fadeIn(shine2, 0.85, T(0.12), 60);
      run.pop(shine2, 0.4, T(0.12), T(0.24));
      run.fadeOut(shine2, T(0.56), T(0.4));

      const emblem = run.sprite('shield', 0, 0.02 * R, 0.74 * S, 0.9 * S, c2, 0);
      run.fadeIn(emblem, 0.95, T(0.05), 60);
      run.pop(emblem, 0.3, T(0.05), T(0.24));
      run.fadeOut(emblem, T(0.6), T(0.35));

      const glint = run.sprite('star', 0.26 * R, -0.3 * R, 0.34 * S, 0.34 * S, c3, 0);
      run.fadeIn(glint, 0.95, T(0.14), 50);
      run.pop(glint, 0.2, T(0.14), T(0.22));
      run.rotateTo(glint, 90, T(0.14), T(0.6));
      run.fadeOut(glint, T(0.5), T(0.36));

      for (let i = 0; i < n; i += 1) {
        const ang = (i / Math.max(1, n)) * Math.PI * 2 + 0.4;
        const x = Math.cos(ang) * 0.72 * R;
        const y = Math.sin(ang) * 0.72 * R;
        const size = (0.13 + rnd() * 0.09) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.035);
        const mote = run.sprite(i % 2 === 0 ? 'diamond' : 'pixel', x, y, size, size, i % 2 === 0 ? c3 : c2, 0);
        run.fadeIn(mote, 0.9, delay, 50);
        run.pop(mote, 0.3, delay, T(0.18));
        run.moveBy(mote, 0, -0.18 * R, delay, T(0.62), 'Sine.easeOut');
        run.fadeOut(mote, delay + T(0.34), T(0.36));
      }
      break;
    }

    case 'revive-rays': {
      const rays = Math.max(1, n);
      for (let i = 0; i < rays; i += 1) {
        const theta = -Math.PI / 2 + (i / rays) * Math.PI * 2;
        const sx = Math.cos(theta);
        const sy = Math.sin(theta);
        const worldAngle = (Math.atan2(sy, sx * facing) * 180) / Math.PI;
        const tint = i % 3 === 0 ? c3 : i % 2 === 0 ? c2 : c1;
        const ray = run.sprite('bar', sx * 0.38 * R, sy * 0.38 * R, 0.2 * S, 1.0 * S, tint, 0, { angle: worldAngle + 90 });
        const delay = T(0.02 + Math.min(i, 8) * 0.012);
        run.fadeIn(ray, 0.88, delay, 60);
        run.pop(ray, 0.4, delay, T(0.24));
        run.moveBy(ray, sx * 0.18 * R, sy * 0.18 * R, delay, T(0.55), 'Cubic.easeOut');
        run.fadeOut(ray, T(0.46), T(0.42));
      }
      const pillar = run.sprite('pillar', 0, 0.62 * R, 0.72 * S, 1.66 * S, c1, 0.9, { originX: 0.5, originY: 1 });
      run.popXY(pillar, 0.7, 0.12, T(0.02), T(0.28), 'Cubic.easeOut');
      run.fadeOut(pillar, T(0.58), T(0.4));
      const core = run.sprite('bar', 0, 0.58 * R, 0.2 * S, 1.45 * S, c3, 0.95, { originX: 0.5, originY: 1 });
      run.popXY(core, 0.6, 0.1, T(0.03), T(0.26), 'Cubic.easeOut');
      run.fadeOut(core, T(0.56), T(0.4));

      const base = run.sprite('ring', 0, 0.4 * R, 1.6 * S, 0.9 * S, c2, 0);
      run.fadeIn(base, 0.7, T(0.04), 60);
      run.pop(base, 0.3, T(0.04), T(0.6), 'Cubic.easeOut');
      run.fadeOut(base, T(0.45), T(0.5));

      for (let i = 0; i < 2; i += 1) {
        const side = i === 0 ? -1 : 1;
        const delay = T(0.1 + i * 0.08);
        const plus = run.sprite('plus', side * 0.42 * R, 0.3 * R, 0.3 * S, 0.3 * S, i === 0 ? c3 : c2, 0);
        run.fadeIn(plus, 0.95, delay, 60);
        run.pop(plus, 0.3, delay, T(0.2));
        run.moveBy(plus, 0, -0.42 * R, delay, T(0.65), 'Sine.easeOut');
        run.fadeOut(plus, delay + T(0.3), T(0.35));
      }

      const top = run.sprite('star', 0, -0.82 * R, 0.6 * S, 0.6 * S, c3, 0);
      run.fadeIn(top, 0.95, T(0.12), 60);
      run.pop(top, 0.2, T(0.12), T(0.24));
      run.rotateTo(top, 90 * facing, T(0.12), T(0.7));
      run.fadeOut(top, T(0.55), T(0.4));
      break;
    }

    case 'stun-stars': {
      const track = run.sprite('ringDash', 0, -0.16 * R, 1.5 * S, 0.66 * S, c2, 0);
      run.fadeIn(track, 0.55, 0, 70);
      run.pop(track, 0.5, 0, T(0.3), 'Cubic.easeOut');
      run.fadeOut(track, T(0.68), T(0.3));

      const stars = Math.max(1, n);
      for (let i = 0; i < stars; i += 1) {
        const a0 = -Math.PI / 2 + (i / stars) * Math.PI * 2;
        const size = (0.38 + rnd() * 0.08) * S;
        const tint = i % 3 === 0 ? c1 : i % 3 === 1 ? c2 : c3;
        const star = run.sprite('star', Math.cos(a0) * 0.72 * R, -0.16 * R + Math.sin(a0) * 0.3 * R, size, size, tint, 0);
        const delay = T(0.02 + Math.min(i, 6) * 0.03);
        run.fadeIn(star, 0.96, delay, 60);
        run.pop(star, 0.3, delay, T(0.22));
        run.rotateBy(star, run.tilt(160), 0, T(0.86), 'Linear');
        run.orbit(star, { cy: -0.16 * R, rx0: 0.72 * R, ry0: 0.3 * R, a0, a1: a0 + Math.PI * 2.3, at: 0, dur: T(0.88), ease: 'Linear' });
        run.fadeOut(star, T(0.66), T(0.32));
      }
      for (let i = 0; i < 2; i += 1) {
        const side = i === 0 ? -1 : 1;
        const dot = run.sprite('diamond', side * 0.18 * R, -0.08 * R, 0.16 * S, 0.16 * S, c3, 0);
        const delay = T(0.12 + i * 0.08);
        run.fadeIn(dot, 0.85, delay, 50);
        run.pop(dot, 0.3, delay, T(0.2));
        run.fadeOut(dot, T(0.62), T(0.34));
      }
      break;
    }

    case 'burn-flames': {
      const flames = Math.max(1, n);
      for (let i = 0; i < flames; i += 1) {
        const u = flames > 1 ? i / (flames - 1) : 0.5;
        const x = (u - 0.5) * 1.44 * R + (rnd() - 0.5) * 0.08 * R;
        const y = (0.16 + rnd() * 0.1) * R;
        const w = (0.42 + rnd() * 0.18) * S;
        const delay = T(0.02 + Math.min(i, 7) * 0.03);
        const flame = run.sprite('flame', x, y, w, w * (1.65 + rnd() * 0.25), i % 3 === 0 ? c2 : c1, 0, {
          angle: run.tilt((rnd() * 2 - 1) * 8),
        });
        run.fadeIn(flame, 0.94, delay, 60);
        run.pop(flame, 0.35, delay, T(0.24));
        run.moveBy(flame, 0, -0.14 * R, delay, T(0.68), 'Sine.easeOut');
        run.fadeOut(flame, delay + T(0.38), T(0.36));
      }
      const embers = lowEnd ? 2 : Math.min(6, Math.max(2, Math.ceil(flames * 0.5)));
      for (let i = 0; i < embers; i += 1) {
        const x = (rnd() * 2 - 1) * 0.78 * R;
        const y = (0.2 + rnd() * 0.3) * R;
        const size = (0.09 + rnd() * 0.07) * S;
        const delay = T(0.08 + i * 0.02);
        const ember = run.sprite(i % 2 === 0 ? 'pixel' : 'diamond', x, y, size, size, i % 2 === 0 ? c3 : c2, 0);
        run.fadeIn(ember, 0.9, delay, 50);
        run.moveBy(ember, (rnd() - 0.5) * 0.2 * R, -(0.4 + rnd() * 0.25) * R, delay, T(0.62), 'Sine.easeOut');
        run.fadeOut(ember, delay + T(0.32), T(0.36));
      }
      break;
    }

    case 'roots': {
      const roots = Math.max(1, n);
      for (let i = 0; i < roots; i += 1) {
        const u = roots > 1 ? i / (roots - 1) : 0.5;
        const baseX = (u - 0.5) * 0.9 * R;
        const baseY = (0.78 + rnd() * 0.06) * R;
        const angle = run.tilt((u - 0.5) * 40 + (rnd() - 0.5) * 8);
        const delay = T(0.02 + Math.min(i, 5) * 0.035);
        const root = run.sprite('root', baseX, baseY, 0.5 * S, 1.16 * S, i % 2 === 0 ? c1 : c2, 0, {
          originX: 0.5,
          originY: 1,
          angle: 0,
        });
        run.fadeIn(root, 0.96, delay, 70);
        run.popXY(root, 0.75, 0.12, delay, T(0.4), 'Cubic.easeOut');
        run.rotateTo(root, angle, delay, T(0.42), 'Cubic.easeOut');
        run.fadeOut(root, delay + T(0.4), T(0.38));
      }
      const leaves = lowEnd ? 1 : Math.min(3, Math.max(2, Math.ceil(roots / 2)));
      for (let i = 0; i < leaves; i += 1) {
        const side = i % 2 === 0 ? -1 : 1;
        const x = side * (0.5 + i * 0.08) * R;
        const y = (0.06 + i * 0.12) * R;
        const delay = T(0.12 + i * 0.06);
        const w = (0.34 + rnd() * 0.1) * S;
        const leaf = run.sprite('leaf', x, y, w, w * 0.6, c2, 0, { angle: run.tilt(side * -25) });
        run.fadeIn(leaf, 0.9, delay, 60);
        run.pop(leaf, 0.3, delay, T(0.22));
        run.rotateBy(leaf, run.tilt(side * 70), delay, T(0.6), 'Sine.easeOut');
        run.fadeOut(leaf, delay + T(0.32), T(0.34));
      }
      for (let i = 0; i < 2; i += 1) {
        const side = i === 0 ? -1 : 1;
        const dust = run.sprite('puff', side * 0.3 * R, 0.8 * R, 0.5 * S, 0.38 * S, c3, 0);
        const delay = T(0.02 + i * 0.04);
        run.fadeIn(dust, 0.45, delay, 60);
        run.pop(dust, 0.5, delay, T(0.26));
        run.fadeOut(dust, T(0.42), T(0.4));
      }
      break;
    }

    case 'claw-rake': {
      const main = run.sprite('claw', -0.12 * R, 0.04 * R, 1.62 * S, 1.62 * S, c1, 0.95, { angle: run.mirrorAngle(-14) });
      run.pop(main, 0.45, 0, T(0.22), 'Cubic.easeOut');
      run.moveBy(main, 0.36 * R, -0.12 * R, 0, T(0.58), 'Cubic.easeOut');
      run.rotateTo(main, run.mirrorAngle(-2), 0, T(0.58), 'Cubic.easeOut');
      run.fadeOut(main, T(0.42), T(0.5));

      const accent1 = run.sprite('claw', -0.2 * R, 0.14 * R, 1.2 * S, 1.2 * S, c2, 0, { angle: run.mirrorAngle(-6) });
      run.fadeIn(accent1, 0.85, T(0.04), 50);
      run.pop(accent1, 0.5, T(0.04), T(0.2));
      run.moveBy(accent1, 0.38 * R, -0.16 * R, T(0.04), T(0.54), 'Cubic.easeOut');
      run.rotateTo(accent1, run.mirrorAngle(6), T(0.04), T(0.54), 'Cubic.easeOut');
      run.fadeOut(accent1, T(0.4), T(0.44));

      const accent2 = run.sprite('claw', 0.06 * R, -0.08 * R, 0.95 * S, 0.95 * S, c3, 0, { angle: run.mirrorAngle(-24) });
      run.fadeIn(accent2, 0.75, T(0.08), 50);
      run.pop(accent2, 0.5, T(0.08), T(0.2));
      run.moveBy(accent2, 0.34 * R, -0.1 * R, T(0.08), T(0.5), 'Cubic.easeOut');
      run.rotateTo(accent2, run.mirrorAngle(-8), T(0.08), T(0.5), 'Cubic.easeOut');
      run.fadeOut(accent2, T(0.42), T(0.4));

      const flash = run.sprite('star', 0.1 * R, 0, 0.5 * S, 0.5 * S, c3, 0);
      run.fadeIn(flash, 0.95, T(0.1), 50);
      run.pop(flash, 0.2, T(0.1), T(0.2));
      run.rotateBy(flash, 90, T(0.1), T(0.55));
      run.fadeOut(flash, T(0.35), T(0.4));

      for (let i = 0; i < n; i += 1) {
        const u = n > 1 ? i / (n - 1) : 0.5;
        const x = (-0.35 + u * 0.8 + (rnd() - 0.5) * 0.12) * R;
        const y = (0.25 - u * 0.5 + (rnd() - 0.5) * 0.14) * R;
        const size = (0.16 + rnd() * 0.13) * S;
        const delay = T(0.06 + Math.min(i, 7) * 0.015);
        const spark = run.sprite(i % 2 === 0 ? 'star' : 'diamond', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(spark, 0.95, delay, 50);
        run.pop(spark, 0.3, delay, T(0.18));
        run.moveBy(spark, 0.18 * R, -0.12 * R, delay, T(0.45));
        run.fadeOut(spark, T(0.46), T(0.38));
      }
      break;
    }

    case 'feather-burst': {
      const inward = run.direction === 'in';
      const tints: readonly number[] = [c1, c2, c3];
      for (let i = 0; i < n; i += 1) {
        const theta = -Math.PI / 2 + (i / Math.max(1, n)) * Math.PI * 2 + (rnd() - 0.5) * 0.3;
        const sx = Math.cos(theta);
        const sy = Math.sin(theta);
        const startR = (inward ? 0.62 : 0.16) * R;
        const endR = (inward ? 0.16 : 0.62) * R;
        const travelAngle = (Math.atan2(sy, sx * facing) * 180) / Math.PI;
        const feather = run.sprite('feather', sx * startR, sy * startR, 0.34 * S, 0.68 * S, tints[i % 3], 0, {
          angle: travelAngle + 90 + (rnd() - 0.5) * 16,
        });
        const delay = T(0.02 + (i / Math.max(1, n)) * 0.14);
        run.fadeIn(feather, 0.95, delay, 60);
        run.pop(feather, 0.3, delay, T(0.2));
        run.moveBy(feather, sx * (endR - startR), sy * (endR - startR), delay, T(0.62), 'Cubic.easeOut');
        run.rotateBy(feather, run.tilt((rnd() > 0.5 ? 1 : -1) * (80 + rnd() * 70)), delay, T(0.66), 'Sine.easeOut');
        run.fadeOut(feather, delay + T(0.34), T(0.38));
      }
      const ring = run.sprite('ring', 0, 0, 1.2 * S, 1.2 * S, c2, 0);
      run.fadeIn(ring, 0.55, T(0.03), 60);
      run.pop(ring, 0.3, T(0.03), T(0.5), 'Cubic.easeOut');
      run.fadeOut(ring, T(0.38), T(0.45));
      const core = run.sprite('star', 0, 0, 0.6 * S, 0.6 * S, c3, 0);
      run.fadeIn(core, 0.95, T(0.02), 50);
      run.pop(core, 0.2, T(0.02), T(0.22));
      run.rotateBy(core, 120, T(0.02), T(0.7));
      run.fadeOut(core, T(0.36), T(0.4));
      break;
    }

    case 'lightning': {
      const flip = facing < 0;
      const main = run.sprite('bolt', 0, -0.05 * R, 0.54 * S, 1.72 * S, c1, 0.98, { flipX: flip });
      run.popXY(main, 0.35, 0.35, 0, T(0.16), 'Cubic.easeOut');
      run.fadeOut(main, T(0.38), T(0.55), 'Quad.easeIn');

      const left = run.sprite('bolt', -0.34 * R, 0.02 * R, 0.42 * S, 1.35 * S, c2, 0, { angle: run.tilt(-16), flipX: flip });
      run.fadeIn(left, 0.9, T(0.05), 40);
      run.popXY(left, 0.3, 0.3, T(0.05), T(0.14));
      run.fadeOut(left, T(0.36), T(0.48));
      const right = run.sprite('bolt', 0.34 * R, 0.04 * R, 0.37 * S, 1.18 * S, c2, 0, { angle: run.tilt(15), flipX: flip });
      run.fadeIn(right, 0.85, T(0.1), 40);
      run.popXY(right, 0.3, 0.3, T(0.1), T(0.14));
      run.fadeOut(right, T(0.36), T(0.46));

      const impact = run.sprite('star', 0, 0.62 * R, 0.82 * S, 0.82 * S, c3, 0);
      run.fadeIn(impact, 0.98, T(0.1), 40);
      run.pop(impact, 0.2, T(0.1), T(0.2));
      run.rotateBy(impact, 60 * facing, T(0.1), T(0.55));
      run.fadeOut(impact, T(0.34), T(0.5));

      const ring = run.sprite('ring', 0, 0.62 * R, 1.0 * S, 1.0 * S, c2, 0);
      run.fadeIn(ring, 0.75, T(0.1), 40);
      run.pop(ring, 0.25, T(0.1), T(0.4), 'Cubic.easeOut');
      run.fadeOut(ring, T(0.3), T(0.5));

      for (let i = 0; i < n; i += 1) {
        const phi = ((-165 + (i / Math.max(1, n)) * 150 + (rnd() - 0.5) * 20) * Math.PI) / 180;
        const x = Math.cos(phi) * 0.1 * R;
        const y = 0.62 * R + Math.sin(phi) * 0.08 * R;
        const size = (0.14 + rnd() * 0.1) * S;
        const delay = T(0.1 + Math.min(i, 5) * 0.015);
        const spark = run.sprite(i % 2 === 0 ? 'diamond' : 'star', x, y, size, size, i % 2 === 0 ? c3 : c2, 0);
        run.fadeIn(spark, 0.95, delay, 40);
        run.pop(spark, 0.3, delay, T(0.16));
        run.moveBy(spark, Math.cos(phi) * 0.35 * R, Math.sin(phi) * 0.38 * R, delay, T(0.48), 'Cubic.easeOut');
        run.fadeOut(spark, delay + T(0.28), T(0.3));
      }
      break;
    }

    case 'orbs': {
      const dash = run.sprite('ringDash', 0, 0, 1.3 * S, 1.3 * S, c2, 0);
      run.fadeIn(dash, 0.5, 0, 70);
      run.pop(dash, 0.4, 0, T(0.35), 'Cubic.easeOut');
      run.rotateTo(dash, 140 * facing, 0, T(0.86));
      run.fadeOut(dash, T(0.62), T(0.36));
      const core = run.sprite('star', 0, 0, 0.38 * S, 0.38 * S, c3, 0);
      run.fadeIn(core, 0.95, T(0.04), 50);
      run.pop(core, 0.2, T(0.04), T(0.22));
      run.rotateTo(core, 90 * facing, T(0.04), T(0.76));
      run.fadeOut(core, T(0.56), T(0.4));

      const mode = run.direction === 'out' ? 'out' : run.direction === 'in' ? 'in' : 'orbit';
      const tints: readonly number[] = [c1, c2, c3];
      for (let i = 0; i < n; i += 1) {
        const a0 = (i / Math.max(1, n)) * Math.PI * 2 + 0.2;
        const size = (0.38 + rnd() * 0.12) * S;
        let rx0 = 0.62 * R;
        let rx1 = 0.62 * R;
        let sweep = Math.PI * 1.5;
        let ease = 'Linear';
        if (mode === 'out') {
          rx0 = 0.22 * R;
          rx1 = 0.66 * R;
          sweep = Math.PI * 0.7;
          ease = 'Cubic.easeOut';
        } else if (mode === 'in') {
          rx0 = 0.68 * R;
          rx1 = 0.22 * R;
          sweep = -Math.PI * 0.7;
          ease = 'Cubic.easeOut';
        }
        const orb = run.sprite('orb', Math.cos(a0) * rx0, Math.sin(a0) * rx0, size, size, tints[i % 3], 0);
        const delay = T(0.02 + Math.min(i, 6) * 0.025);
        run.fadeIn(orb, 0.96, delay, 60);
        run.pop(orb, 0.3, delay, T(0.22));
        run.orbit(orb, { rx0, ry0: rx0, rx1, ry1: rx1, a0, a1: a0 + sweep, at: 0, dur: T(0.88), ease });
        run.fadeOut(orb, T(0.6), T(0.36));
      }
      break;
    }

    case 'dissolve': {
      const mode = run.direction ?? 'up';
      const ghost = run.sprite('puff', 0, -0.02 * R, 1.25 * S, 1.0 * S, c1, 0.38);
      run.pop(ghost, 0.7, 0, T(0.35), 'Sine.easeOut');
      run.fadeOut(ghost, T(0.3), T(0.6));

      const ring = run.sprite('ringDash', 0, 0, 1.58 * S, 1.58 * S, c2, 0);
      run.fadeIn(ring, 0.55, T(0.04), 60);
      run.pop(ring, 0.35, T(0.04), T(0.55), 'Cubic.easeOut');
      run.rotateTo(ring, 120 * facing, T(0.04), T(0.85));
      run.fadeOut(ring, T(0.42), T(0.5));

      for (let i = 0; i < n; i += 1) {
        const a = (i / Math.max(1, n)) * Math.PI * 2 + (rnd() - 0.5) * 0.5;
        const r = (0.1 + 0.28 * rnd()) * R;
        let x: number;
        let y: number;
        let dx: number;
        let dy: number;
        if (mode === 'forward' || mode === 'back') {
          const dirSign = mode === 'forward' ? 1 : -1;
          x = Math.cos(a) * r * 0.75 - dirSign * 0.18 * R;
          y = 0.05 * R + Math.sin(a) * r * 0.6;
          dx = dirSign * (0.32 + 0.24 * rnd()) * R + Math.cos(a) * 0.08 * R;
          dy = (-0.12 + (rnd() - 0.5) * 0.2) * R;
        } else if (mode === 'out' || mode === 'in') {
          const startR = mode === 'out' ? r : (0.42 + 0.16 * rnd()) * R;
          const endR = mode === 'out' ? (0.34 + 0.2 * rnd()) * R : 0.06 * R;
          x = Math.cos(a) * startR;
          y = 0.02 * R + Math.sin(a) * startR * 0.8;
          dx = Math.cos(a) * (endR - startR);
          dy = Math.sin(a) * (endR - startR) - 0.08 * R;
        } else {
          const down = mode === 'down';
          x = Math.cos(a) * r;
          y = 0.05 * R + Math.sin(a) * r * 0.8;
          dx = (rnd() - 0.5) * 0.2 * R + Math.cos(a) * 0.1 * R;
          dy = (down ? 1 : -1) * (0.26 + 0.22 * rnd()) * R + Math.sin(a) * 0.08 * R;
        }
        const size = (0.14 + 0.13 * rnd()) * S;
        const shard = run.sprite(i % 3 === 0 ? 'shard' : i % 3 === 1 ? 'diamond' : 'pixel', x, y, size, size, i % 3 === 0 ? c2 : i % 2 === 0 ? c3 : c1, 0);
        const delay = T(0.02 + (i / Math.max(1, n)) * 0.22);
        run.fadeIn(shard, 0.95, delay, 60);
        run.pop(shard, 0.4, delay, T(0.18));
        run.moveBy(shard, dx, dy, delay, T(0.62), 'Quad.easeOut');
        run.rotateBy(shard, (rnd() * 2 - 1) * 140, delay, T(0.6));
        run.fadeOut(shard, delay + T(0.32), T(0.36));
      }
      break;
    }

    case 'lotus': {
      const base = run.sprite('ring', 0, 0.36 * R, 1.5 * S, 0.42 * S, c3, 0);
      run.fadeIn(base, 0.55, T(0.03), 60);
      run.pop(base, 0.35, T(0.03), T(0.6), 'Cubic.easeOut');
      run.fadeOut(base, T(0.42), T(0.5));

      const main = run.sprite('lotus', 0, 0.08 * R, 1.68 * S, 1.06 * S, c1, 0.95);
      run.pop(main, 0.45, 0, T(0.26), 'Cubic.easeOut');
      run.moveBy(main, 0, -0.06 * R, 0, T(0.8), 'Sine.easeOut');
      run.fadeOut(main, T(0.6), T(0.38));

      const inner = run.sprite('lotus', 0, 0.24 * R, 0.96 * S, 0.62 * S, c2, 0);
      run.fadeIn(inner, 0.9, T(0.07), 60);
      run.pop(inner, 0.4, T(0.07), T(0.25), 'Cubic.easeOut');
      run.moveBy(inner, 0, -0.04 * R, T(0.07), T(0.7), 'Sine.easeOut');
      run.fadeOut(inner, T(0.58), T(0.38));

      const glint = run.sprite('star', 0.05 * R, -0.28 * R, 0.36 * S, 0.36 * S, c3, 0);
      run.fadeIn(glint, 0.95, T(0.14), 50);
      run.pop(glint, 0.2, T(0.14), T(0.22));
      run.rotateBy(glint, 90, T(0.14), T(0.6));
      run.fadeOut(glint, T(0.52), T(0.38));

      for (let i = 0; i < n; i += 1) {
        const side = i % 2 === 0 ? -1 : 1;
        const x0 = side * (0.5 + rnd() * 0.2) * R;
        const y0 = (0.1 + rnd() * 0.25) * R;
        const w = (0.28 + rnd() * 0.12) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.025);
        const petal = run.sprite('leaf', x0, y0, w, w * 0.58, i % 3 === 0 ? c1 : i % 3 === 1 ? c2 : c3, 0, {
          angle: run.tilt(side * 20),
        });
        run.fadeIn(petal, 0.92, delay, 60);
        run.pop(petal, 0.3, delay, T(0.22));
        run.moveBy(petal, side * 0.1 * R, -(0.3 + rnd() * 0.18) * R, delay, T(0.6), 'Sine.easeOut');
        run.rotateBy(petal, run.tilt(side * (80 + rnd() * 60)), delay, T(0.62), 'Sine.easeOut');
        run.fadeOut(petal, delay + T(0.32), T(0.36));
      }
      break;
    }

    case 'eye': {
      const aura = run.sprite('puff', 0, 0.02 * R, 1.5 * S, 1.0 * S, c2, 0.28);
      run.pop(aura, 0.7, 0, T(0.35), 'Sine.easeOut');
      run.fadeOut(aura, T(0.4), T(0.5));

      const halo = run.sprite('ringDash', 0, 0, 1.6 * S, 1.0 * S, c2, 0);
      run.fadeIn(halo, 0.6, T(0.02), 60);
      run.pop(halo, 0.4, T(0.02), T(0.4), 'Cubic.easeOut');
      run.rotateTo(halo, 120 * facing, T(0.02), T(0.86));
      run.fadeOut(halo, T(0.6), T(0.36));

      const eye = run.sprite('eye', 0, 0, 1.8 * S, 1.16 * S, c1, 0);
      run.fadeIn(eye, 0.96, 0, 60);
      run.popXY(eye, 0.75, 0.08, 0, T(0.24), 'Cubic.easeOut');
      run.fadeOut(eye, T(0.6), T(0.38));

      const glint = run.sprite('star', 0, 0, 0.46 * S, 0.46 * S, c3, 0);
      run.fadeIn(glint, 0.98, T(0.1), 50);
      run.pop(glint, 0.2, T(0.1), T(0.22));
      run.rotateBy(glint, 90, T(0.1), T(0.68));
      run.fadeOut(glint, T(0.5), T(0.4));

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.75 * R;
        const y = (rnd() * 2 - 1) * 0.42 * R;
        const size = (0.12 + rnd() * 0.1) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.04);
        const mote = run.sprite(i % 2 === 0 ? 'diamond' : 'star', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(mote, 0.9, delay, 50);
        run.pop(mote, 0.3, delay, T(0.18));
        run.moveBy(mote, 0, -0.12 * R, delay, T(0.6), 'Sine.easeOut');
        run.fadeOut(mote, delay + T(0.34), T(0.34));
      }
      break;
    }

    case 'bell': {
      const bell = run.sprite('bell', 0, 0.02 * R, 0.95 * S, 1.18 * S, c1, 0.95, { angle: run.tilt(-14) });
      run.pop(bell, 0.4, 0, T(0.22), 'Cubic.easeOut');
      run.rotateTo(bell, run.tilt(10), 0, T(0.36), 'Sine.easeInOut');
      run.rotateTo(bell, run.tilt(-6), T(0.36), T(0.32), 'Sine.easeInOut');
      run.fadeOut(bell, T(0.62), T(0.34));

      const ringSizes: readonly number[] = [1.16, 1.5, 1.86];
      const ringTints: readonly number[] = [c2, c3, c2];
      for (let i = 0; i < 3; i += 1) {
        const delay = T(0.04 + i * 0.1);
        const ring = run.sprite('ring', 0, 0.06 * R, ringSizes[i] * S, ringSizes[i] * S, ringTints[i], 0);
        run.fadeIn(ring, i === 2 ? 0.55 : 0.8, delay, 50);
        run.pop(ring, 0.45, delay, T(0.55), 'Cubic.easeOut');
        run.fadeOut(ring, delay + T(0.22), T(0.4));
      }
      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.68 * R;
        const y = (-0.25 + rnd() * 0.65) * R;
        const size = (0.14 + rnd() * 0.1) * S;
        const delay = T(0.1 + Math.min(i, 6) * 0.04);
        const chime = run.sprite(i % 2 === 0 ? 'diamond' : 'star', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(chime, 0.9, delay, 50);
        run.pop(chime, 0.2, delay, T(0.2));
        run.moveBy(chime, 0, -0.12 * R, delay, T(0.56), 'Sine.easeOut');
        run.fadeOut(chime, delay + T(0.3), T(0.32));
      }
      break;
    }

    case 'bag': {
      const bag = run.sprite('bag', 0, 0.02 * R, 1.0 * S, 1.24 * S, c1, 0.95, { angle: run.tilt(-8) });
      run.pop(bag, 0.45, 0, T(0.24), 'Cubic.easeOut');
      run.rotateTo(bag, run.tilt(6), 0, T(0.34), 'Sine.easeInOut');
      run.rotateTo(bag, run.tilt(-4), T(0.34), T(0.3), 'Sine.easeInOut');
      run.fadeOut(bag, T(0.62), T(0.34));

      const swirl = run.sprite('ringDash', 0, 0, 1.7 * S, 1.7 * S, c2, 0);
      run.fadeIn(swirl, 0.65, T(0.02), 60);
      run.pop(swirl, 0.5, T(0.02), T(0.35), 'Cubic.easeOut');
      run.rotateTo(swirl, -200 * facing, T(0.02), T(0.85));
      run.fadeOut(swirl, T(0.6), T(0.38));

      const arc = run.sprite('arc', 0, 0, 1.2 * S, 1.2 * S, c3, 0, { angle: run.mirrorAngle(-45) });
      run.fadeIn(arc, 0.55, T(0.06), 60);
      run.pop(arc, 0.5, T(0.06), T(0.32), 'Cubic.easeOut');
      run.rotateTo(arc, run.mirrorAngle(20), T(0.06), T(0.72));
      run.fadeOut(arc, T(0.5), T(0.4));

      const glint = run.sprite('star', 0.34 * R, -0.34 * R, 0.34 * S, 0.34 * S, c3, 0);
      run.fadeIn(glint, 0.95, T(0.12), 50);
      run.pop(glint, 0.2, T(0.12), T(0.2));
      run.rotateBy(glint, 90, T(0.12), T(0.55));
      run.fadeOut(glint, T(0.5), T(0.36));

      for (let i = 0; i < n; i += 1) {
        const a0 = (i / Math.max(1, n)) * Math.PI * 2 + 0.5;
        const size = (0.14 + rnd() * 0.12) * S;
        const delay = T(0.04 + Math.min(i, 6) * 0.03);
        const mote = run.sprite(i % 3 === 0 ? 'star' : i % 2 === 0 ? 'diamond' : 'pixel', Math.cos(a0) * 0.74 * R, Math.sin(a0) * 0.74 * R, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(mote, 0.9, delay, 50);
        run.pop(mote, 0.3, delay, T(0.18));
        run.orbit(mote, { rx0: 0.74 * R, ry0: 0.74 * R, rx1: 0.18 * R, ry1: 0.18 * R, a0, a1: a0 - 1.4, at: delay, dur: T(0.6), ease: 'Cubic.easeIn' });
        run.fadeOut(mote, delay + T(0.36), T(0.3));
      }
      break;
    }

    case 'mirror': {
      const mirror = run.sprite('mirror', 0, 0.04 * R, 0.92 * S, 1.3 * S, c1, 0.95, { angle: run.tilt(-7) });
      run.pop(mirror, 0.45, 0, T(0.24), 'Cubic.easeOut');
      run.rotateTo(mirror, run.tilt(5), 0, T(0.34), 'Sine.easeInOut');
      run.rotateTo(mirror, run.tilt(-3), T(0.34), T(0.3), 'Sine.easeInOut');
      run.fadeOut(mirror, T(0.62), T(0.34));

      const halo = run.sprite('ringDash', 0, -0.08 * R, 1.72 * S, 1.72 * S, c2, 0);
      run.fadeIn(halo, 0.65, T(0.02), 60);
      run.pop(halo, 0.45, T(0.02), T(0.35), 'Cubic.easeOut');
      run.rotateTo(halo, 150 * facing, T(0.02), T(0.85));
      run.fadeOut(halo, T(0.6), T(0.38));

      const glint = run.sprite('star', 0, -0.18 * R, 0.8 * S, 0.8 * S, c3, 0);
      run.fadeIn(glint, 0.95, T(0.1), 50);
      run.pop(glint, 0.2, T(0.1), T(0.22));
      run.rotateTo(glint, 90, T(0.1), T(0.7), 'Sine.easeOut');
      run.fadeOut(glint, T(0.5), T(0.4));
      const glint2 = run.sprite('star', -0.22 * R, -0.34 * R, 0.36 * S, 0.36 * S, c2, 0);
      run.fadeIn(glint2, 0.9, T(0.18), 50);
      run.pop(glint2, 0.2, T(0.18), T(0.2));
      run.rotateBy(glint2, 90, T(0.18), T(0.6));
      run.fadeOut(glint2, T(0.52), T(0.36));

      for (let i = 0; i < n; i += 1) {
        const ang = (i / Math.max(1, n)) * Math.PI * 2 + 0.35;
        const size = (0.14 + rnd() * 0.1) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.035);
        const mote = run.sprite(i % 2 === 0 ? 'diamond' : 'star', Math.cos(ang) * 0.72 * R, Math.sin(ang) * 0.72 * R, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(mote, 0.9, delay, 50);
        run.pop(mote, 0.3, delay, T(0.18));
        run.moveBy(mote, 0, -0.12 * R, delay, T(0.6), 'Sine.easeOut');
        run.fadeOut(mote, delay + T(0.34), T(0.34));
      }
      break;
    }

    case 'gourd': {
      const gourd = run.sprite('gourd', 0, 0.02 * R, 0.78 * S, 1.3 * S, c1, 0.95, { angle: run.tilt(-6) });
      run.pop(gourd, 0.45, 0, T(0.24), 'Cubic.easeOut');
      run.rotateTo(gourd, run.tilt(5), 0, T(0.34), 'Sine.easeInOut');
      run.rotateTo(gourd, run.tilt(-2), T(0.34), T(0.3), 'Sine.easeInOut');
      run.fadeOut(gourd, T(0.62), T(0.34));

      const aura = run.sprite('ring', 0, 0.04 * R, 1.36 * S, 1.66 * S, c2, 0);
      run.fadeIn(aura, 0.55, T(0.03), 60);
      run.pop(aura, 0.45, T(0.03), T(0.4), 'Cubic.easeOut');
      run.fadeOut(aura, T(0.6), T(0.36));
      const halo = run.sprite('ringDash', 0, 0.04 * R, 1.62 * S, 1.94 * S, c3, 0);
      run.fadeIn(halo, 0.55, T(0.08), 60);
      run.pop(halo, 0.45, T(0.08), T(0.35), 'Cubic.easeOut');
      run.rotateTo(halo, 140 * facing, T(0.08), T(0.8));
      run.fadeOut(halo, T(0.6), T(0.36));

      const glint = run.sprite('star', 0.27 * R, -0.32 * R, 0.34 * S, 0.34 * S, c3, 0);
      run.fadeIn(glint, 0.95, T(0.12), 50);
      run.pop(glint, 0.2, T(0.12), T(0.2));
      run.rotateBy(glint, 90, T(0.12), T(0.55));
      run.fadeOut(glint, T(0.5), T(0.36));

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.4 * R;
        const y = (0.2 + rnd() * 0.35) * R;
        const size = (0.13 + rnd() * 0.09) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.03);
        const mote = run.sprite(i % 3 === 0 ? 'star' : i % 2 === 0 ? 'diamond' : 'pixel', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(mote, 0.9, delay, 50);
        run.pop(mote, 0.3, delay, T(0.18));
        run.moveBy(mote, 0, -(0.45 + rnd() * 0.2) * R, delay, T(0.64), 'Sine.easeOut');
        run.fadeOut(mote, delay + T(0.32), T(0.36));
      }
      break;
    }

    case 'rope': {
      const main = run.sprite('rope', -0.05 * R, 0.04 * R, 1.86 * S, 0.7 * S, c1, 0.95, { angle: run.tilt(-8) });
      run.pop(main, 0.45, 0, T(0.26), 'Cubic.easeOut');
      run.rotateTo(main, run.tilt(6), 0, T(0.6), 'Sine.easeInOut');
      run.moveBy(main, 0.06 * R, -0.04 * R, 0, T(0.7));
      run.fadeOut(main, T(0.58), T(0.38));

      const rope2 = run.sprite('rope', 0, 0.22 * R, 1.55 * S, 0.6 * S, c2, 0, { angle: run.tilt(14) });
      run.fadeIn(rope2, 0.85, T(0.05), 60);
      run.pop(rope2, 0.5, T(0.05), T(0.26));
      run.rotateTo(rope2, run.tilt(-4), T(0.05), T(0.6), 'Sine.easeInOut');
      run.moveBy(rope2, -0.04 * R, 0, T(0.05), T(0.7));
      run.fadeOut(rope2, T(0.58), T(0.38));

      const rope3 = run.sprite('rope', 0, -0.2 * R, 1.45 * S, 0.56 * S, c3, 0, { angle: run.tilt(-13) });
      run.fadeIn(rope3, 0.75, T(0.1), 60);
      run.pop(rope3, 0.5, T(0.1), T(0.24));
      run.rotateTo(rope3, run.tilt(8), T(0.1), T(0.55), 'Sine.easeInOut');
      run.fadeOut(rope3, T(0.58), T(0.36));

      const star = run.sprite('star', 0, 0, 0.58 * S, 0.58 * S, c3, 0);
      run.fadeIn(star, 0.95, T(0.08), 60);
      run.pop(star, 0.2, T(0.08), T(0.24));
      run.rotateTo(star, 90, T(0.08), T(0.7));
      run.fadeOut(star, T(0.48), T(0.4));

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.72 * R;
        const y = (rnd() * 2 - 1) * 0.35 * R;
        const size = (0.12 + rnd() * 0.08) * S;
        const delay = T(0.1 + Math.min(i, 6) * 0.04);
        const spark = run.sprite(i % 2 === 0 ? 'diamond' : 'star', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(spark, 0.9, delay, 50);
        run.pop(spark, 0.3, delay, T(0.18));
        run.moveBy(spark, (rnd() - 0.5) * 0.25 * R, -0.1 * R, delay, T(0.55));
        run.fadeOut(spark, delay + T(0.28), T(0.32));
      }
      break;
    }

    case 'fan': {
      const fan = run.sprite('fan', 0, 0.04 * R, 1.3 * S, 1.08 * S, c1, 0.95, { angle: run.tilt(-34) });
      run.pop(fan, 0.45, 0, T(0.24), 'Cubic.easeOut');
      run.rotateTo(fan, run.tilt(12), 0, T(0.55), 'Cubic.easeOut');
      run.moveBy(fan, 0.12 * R, -0.05 * R, 0, T(0.66), 'Cubic.easeOut');
      run.fadeOut(fan, T(0.58), T(0.38));

      const windA = run.sprite('wind', 0.1 * R, -0.22 * R, 1.25 * S, 0.56 * S, c2, 0, { flipX: facing < 0 });
      run.fadeIn(windA, 0.8, T(0.08), 60);
      run.pop(windA, 0.5, T(0.08), T(0.24));
      run.moveBy(windA, 0.32 * R, 0, T(0.08), T(0.56), 'Cubic.easeOut');
      run.fadeOut(windA, T(0.5), T(0.4));
      const windB = run.sprite('wind', -0.05 * R, 0.26 * R, 1.1 * S, 0.5 * S, c3, 0, { flipX: facing < 0 });
      run.fadeIn(windB, 0.75, T(0.14), 60);
      run.pop(windB, 0.5, T(0.14), T(0.24));
      run.moveBy(windB, 0.36 * R, 0, T(0.14), T(0.54), 'Cubic.easeOut');
      run.fadeOut(windB, T(0.54), T(0.38));

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.55 * R;
        const y = (rnd() * 2 - 1) * 0.45 * R;
        const isLeaf = i % 2 === 0;
        const w = (0.24 + rnd() * 0.12) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.03);
        const particle = isLeaf
          ? run.sprite('leaf', x, y, w, w * 0.6, c2, 0, { angle: run.tilt((rnd() * 2 - 1) * 30) })
          : run.sprite('diamond', x, y, w * 0.7, w * 0.7, c3, 0);
        run.fadeIn(particle, 0.92, delay, 50);
        run.pop(particle, 0.3, delay, T(0.18));
        run.moveBy(particle, 0.45 * R, -0.12 * R, delay, T(0.55), 'Cubic.easeOut');
        if (isLeaf) run.rotateBy(particle, run.tilt((rnd() > 0.5 ? 1 : -1) * 160), delay, T(0.55));
        run.fadeOut(particle, delay + T(0.3), T(0.34));
      }
      break;
    }

    case 'staff': {
      const staff = run.sprite('staff', 0, 0.02 * R, 0.52 * S, 1.72 * S, c1, 0.95, { angle: run.tilt(-6) });
      run.pop(staff, 0.4, 0, T(0.26), 'Cubic.easeOut');
      run.rotateTo(staff, run.tilt(4), 0, T(0.5), 'Sine.easeInOut');
      run.rotateTo(staff, run.tilt(-2), T(0.5), T(0.4), 'Sine.easeInOut');
      run.fadeOut(staff, T(0.62), T(0.34));

      const ring1 = run.sprite('ring', 0, -0.34 * R, 1.34 * S, 0.46 * S, c2, 0);
      run.fadeIn(ring1, 0.7, T(0.06), 60);
      run.pop(ring1, 0.3, T(0.06), T(0.45), 'Cubic.easeOut');
      run.fadeOut(ring1, T(0.55), T(0.4));
      const ring2 = run.sprite('ring', 0, 0.2 * R, 1.1 * S, 0.38 * S, c3, 0);
      run.fadeIn(ring2, 0.6, T(0.14), 60);
      run.pop(ring2, 0.3, T(0.14), T(0.42), 'Cubic.easeOut');
      run.fadeOut(ring2, T(0.55), T(0.38));

      const halo = run.sprite('ringDash', 0, -0.56 * R, 1.0 * S, 1.0 * S, c2, 0);
      run.fadeIn(halo, 0.65, T(0.04), 60);
      run.pop(halo, 0.4, T(0.04), T(0.35), 'Cubic.easeOut');
      run.rotateTo(halo, 180 * facing, T(0.04), T(0.8));
      run.fadeOut(halo, T(0.58), T(0.36));

      const top = run.sprite('star', 0, -0.8 * R, 0.48 * S, 0.48 * S, c3, 0);
      run.fadeIn(top, 0.95, T(0.1), 50);
      run.pop(top, 0.2, T(0.1), T(0.22));
      run.rotateBy(top, 90, T(0.1), T(0.7));
      run.fadeOut(top, T(0.5), T(0.38));

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.5 * R;
        const y = (-0.55 + rnd()) * R;
        const size = (0.12 + rnd() * 0.09) * S;
        const delay = T(0.1 + Math.min(i, 6) * 0.03);
        const mote = run.sprite(i % 2 === 0 ? 'diamond' : 'star', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(mote, 0.9, delay, 50);
        run.pop(mote, 0.3, delay, T(0.18));
        run.moveBy(mote, 0, -0.18 * R, delay, T(0.58), 'Sine.easeOut');
        run.fadeOut(mote, delay + T(0.32), T(0.34));
      }
      break;
    }

    case 'rake': {
      const rake = run.sprite('rake', -0.06 * R, 0.02 * R, 0.82 * S, 1.34 * S, c1, 0.95, { angle: run.tilt(-26) });
      run.pop(rake, 0.45, 0, T(0.22), 'Cubic.easeOut');
      run.moveBy(rake, 0.26 * R, -0.04 * R, 0, T(0.56), 'Cubic.easeOut');
      run.rotateTo(rake, run.tilt(14), 0, T(0.56), 'Cubic.easeOut');
      run.fadeOut(rake, T(0.46), T(0.48));

      const arc = run.sprite('arc', 0.14 * R, 0.02 * R, 1.35 * S, 1.35 * S, c2, 0, { angle: run.mirrorAngle(-48) });
      run.fadeIn(arc, 0.85, T(0.06), 50);
      run.pop(arc, 0.5, T(0.06), T(0.24));
      run.moveBy(arc, 0.16 * R, -0.14 * R, T(0.06), T(0.5));
      run.rotateTo(arc, run.mirrorAngle(-18), T(0.06), T(0.5));
      run.fadeOut(arc, T(0.42), T(0.44));

      const ring = run.sprite('ring', 0.2 * R, 0.06 * R, 0.9 * S, 0.9 * S, c3, 0);
      run.fadeIn(ring, 0.7, T(0.14), 50);
      run.pop(ring, 0.2, T(0.14), T(0.38));
      run.fadeOut(ring, T(0.4), T(0.42));

      for (let i = 0; i < 2; i += 1) {
        const side = i === 0 ? -1 : 1;
        const delay = T(0.05 + i * 0.02);
        const line = run.sprite('line', -0.25 * R, side * 0.2 * R, 0.7 * S, 0.1 * S, c3, 0, { angle: run.mirrorAngle(-35) });
        run.fadeIn(line, 0.5, delay, 50);
        run.popXY(line, 0.4, 1, delay, T(0.18));
        run.moveBy(line, 0.4 * R, -0.2 * R, delay, T(0.42));
        run.fadeOut(line, T(0.35), T(0.4));
      }

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.55 * R;
        const y = (rnd() * 2 - 1) * 0.5 * R;
        const size = (0.14 + rnd() * 0.1) * S;
        const delay = T(0.1 + Math.min(i, 5) * 0.04);
        const spark = run.sprite(i % 2 === 0 ? 'diamond' : 'star', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(spark, 0.95, delay, 50);
        run.pop(spark, 0.3, delay, T(0.16));
        run.moveBy(spark, (x >= 0 ? 1 : -1) * 0.22 * R, -0.18 * R, delay, T(0.48));
        run.fadeOut(spark, delay + T(0.26), T(0.3));
      }
      break;
    }

    case 'crescent': {
      const moon = run.sprite('crescent', -0.04 * R, 0, 1.45 * S, 1.45 * S, c1, 0.95, { angle: run.mirrorAngle(-38) });
      run.pop(moon, 0.45, 0, T(0.24), 'Cubic.easeOut');
      run.moveBy(moon, 0.2 * R, -0.08 * R, 0, T(0.6), 'Cubic.easeOut');
      run.rotateTo(moon, run.mirrorAngle(22), 0, T(0.6), 'Cubic.easeOut');
      run.fadeOut(moon, T(0.5), T(0.44));

      const moon2 = run.sprite('crescent', 0.12 * R, 0.12 * R, 0.9 * S, 0.9 * S, c2, 0, { angle: run.mirrorAngle(15) });
      run.fadeIn(moon2, 0.8, T(0.06), 60);
      run.pop(moon2, 0.4, T(0.06), T(0.24));
      run.moveBy(moon2, 0.12 * R, 0.04 * R, T(0.06), T(0.55));
      run.rotateTo(moon2, run.mirrorAngle(-20), T(0.06), T(0.55));
      run.fadeOut(moon2, T(0.48), T(0.42));

      const halo = run.sprite('ringDash', 0, 0, 1.68 * S, 1.68 * S, c2, 0);
      run.fadeIn(halo, 0.5, T(0.04), 60);
      run.pop(halo, 0.45, T(0.04), T(0.4), 'Cubic.easeOut');
      run.rotateTo(halo, -140 * facing, T(0.04), T(0.85));
      run.fadeOut(halo, T(0.55), T(0.4));

      const glint = run.sprite('star', 0.05 * R, -0.05 * R, 0.5 * S, 0.5 * S, c3, 0);
      run.fadeIn(glint, 0.95, T(0.12), 50);
      run.pop(glint, 0.2, T(0.12), T(0.22));
      run.rotateBy(glint, 90, T(0.12), T(0.6));
      run.fadeOut(glint, T(0.46), T(0.4));

      for (let i = 0; i < n; i += 1) {
        const ang = -Math.PI / 2 + (i / Math.max(1, n)) * Math.PI * 2 + 0.3;
        const size = (0.18 + rnd() * 0.14) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.035);
        const star = run.sprite(i % 3 === 0 ? 'diamond' : 'star', Math.cos(ang) * 0.68 * R, Math.sin(ang) * 0.68 * R, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(star, 0.95, delay, 50);
        run.pop(star, 0.2, delay, T(0.2));
        run.moveBy(star, 0, -0.1 * R, delay, T(0.56), 'Sine.easeOut');
        run.fadeOut(star, delay + T(0.34), T(0.34));
      }
      break;
    }

    case 'sigil': {
      const outer = run.sprite('runeRing', 0, 0, 2.0 * S, 2.0 * S, c1, 0.9);
      run.pop(outer, 0.4, 0, T(0.3), 'Cubic.easeOut');
      run.rotateTo(outer, 100 * facing, 0, T(0.9), 'Cubic.easeOut');
      run.fadeOut(outer, T(0.64), T(0.34));

      const dash = run.sprite('ringDash', 0, 0, 1.82 * S, 1.82 * S, c3, 0);
      run.fadeIn(dash, 0.6, T(0.04), 60);
      run.pop(dash, 0.5, T(0.04), T(0.3), 'Cubic.easeOut');
      run.rotateTo(dash, -160 * facing, T(0.04), T(0.86), 'Cubic.easeOut');
      run.fadeOut(dash, T(0.6), T(0.36));

      const inner = run.sprite('ring', 0, 0, 1.3 * S, 1.3 * S, c2, 0);
      run.fadeIn(inner, 0.6, T(0.08), 60);
      run.pop(inner, 0.45, T(0.08), T(0.32), 'Cubic.easeOut');
      run.fadeOut(inner, T(0.56), T(0.4));

      for (let k = 0; k < 4; k += 1) {
        const a = (k * Math.PI) / 2;
        const lx = Math.cos(a) * 0.86 * R;
        const ly = Math.sin(a) * 0.86 * R;
        const screenAngle = (Math.atan2(Math.sin(a), Math.cos(a) * facing) * 180) / Math.PI;
        const delay = T(0.12 + k * 0.02);
        const ray = run.sprite('line', lx, ly, 0.42 * S, 0.14 * S, c2, 0, { angle: screenAngle });
        run.fadeIn(ray, 0.75, delay, 50);
        run.popXY(ray, 0.3, 1, delay, T(0.2));
        run.fadeOut(ray, T(0.52), T(0.4));
      }

      for (let i = 0; i < n; i += 1) {
        const ang = -Math.PI / 2 + (i / Math.max(1, n)) * Math.PI * 2 + 0.3;
        const size = (0.2 + rnd() * 0.1) * S;
        const delay = T(0.1 + Math.min(i, 6) * 0.03);
        const star = run.sprite(i % 3 === 0 ? 'diamond' : 'star', Math.cos(ang) * 0.88 * R, Math.sin(ang) * 0.88 * R, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(star, 0.95, delay, 50);
        run.pop(star, 0.2, delay, T(0.2));
        run.fadeOut(star, delay + T(0.32), T(0.32));
      }

      run.addGlyph({
        x: 0,
        y: 0.02 * R,
        height: 0.92 * S,
        maxWidth: 1.68 * S,
        tint: c2,
        outlineTint: c1,
        at: T(0.05),
        popFrom: 0.55,
        popDur: T(0.26),
        drift: -0.05 * R,
        fadeOutAt: T(0.7),
        fadeOutDur: T(0.28),
      });
      break;
    }

    case 'flash': {
      const main = run.sprite('burst', 0, 0, 1.8 * S, 1.8 * S, c1, 0.95);
      run.popXY(main, 0.35, 0.35, 0, T(0.16), 'Cubic.easeOut');
      run.rotateTo(main, 20 * facing, 0, T(0.5));
      run.fadeOut(main, T(0.28), T(0.5));

      const inner = run.sprite('burst', 0, 0, 1.15 * S, 1.15 * S, c3, 0);
      run.fadeIn(inner, 0.95, T(0.03), 40);
      run.pop(inner, 0.25, T(0.03), T(0.14));
      run.rotateTo(inner, -35 * facing, T(0.03), T(0.45));
      run.fadeOut(inner, T(0.3), T(0.44));

      const beamH = run.sprite('line', 0, 0, 1.9 * S, 0.22 * S, c2, 0);
      run.fadeIn(beamH, 0.85, 0, 40);
      run.popXY(beamH, 0.2, 1, 0, T(0.14));
      run.fadeOut(beamH, T(0.22), T(0.42));
      const beamV = run.sprite('line', 0, 0, 1.6 * S, 0.18 * S, c2, 0, { angle: 90 });
      run.fadeIn(beamV, 0.8, T(0.02), 40);
      run.popXY(beamV, 0.2, 1, T(0.02), T(0.14));
      run.fadeOut(beamV, T(0.24), T(0.4));

      const ring = run.sprite('ring', 0, 0, 2.0 * S, 2.0 * S, c2, 0);
      run.fadeIn(ring, 0.7, T(0.02), 40);
      run.pop(ring, 0.35, T(0.02), T(0.36), 'Cubic.easeOut');
      run.fadeOut(ring, T(0.28), T(0.4));

      const core = run.sprite('star', 0, 0, 0.8 * S, 0.8 * S, c3, 0);
      run.fadeIn(core, 0.98, T(0.04), 40);
      run.pop(core, 0.2, T(0.04), T(0.16));
      run.rotateBy(core, 90, T(0.04), T(0.4));
      run.fadeOut(core, T(0.26), T(0.36));

      for (let i = 0; i < n; i += 1) {
        const ang = -Math.PI / 2 + (i / Math.max(1, n)) * Math.PI * 2;
        const size = (0.2 + rnd() * 0.1) * S;
        const delay = T(0.04 + Math.min(i, 6) * 0.02);
        const spark = run.sprite(i % 2 === 0 ? 'star' : 'diamond', Math.cos(ang) * 0.8 * R, Math.sin(ang) * 0.8 * R, size, size, i % 2 === 0 ? c3 : c2, 0);
        run.fadeIn(spark, 0.95, delay, 40);
        run.pop(spark, 0.2, delay, T(0.16));
        run.fadeOut(spark, delay + T(0.2), T(0.3));
      }
      break;
    }

    case 'dust': {
      const dirSign = run.direction === 'forward' ? 1 : run.direction === 'back' ? -1 : 0;
      const centers: readonly number[] = [-0.58, -0.32, 0.32, 0.58];
      const puffTints: readonly number[] = [c1, c2, c3, c1];
      for (let i = 0; i < centers.length; i += 1) {
        const baseX = centers[i];
        const side = i < 2 ? -1 : 1;
        const w = (0.52 + rnd() * 0.14) * S;
        const delay = T(0.02 + i * 0.03);
        const puff = run.sprite('puff', baseX * R, (0.24 + rnd() * 0.04) * R, w, w * 0.72, puffTints[i], 0, { angle: run.tilt(side * 12) });
        run.fadeIn(puff, 0.6, delay, 70);
        run.pop(puff, 0.5, delay, T(0.3));
        run.moveBy(puff, (dirSign !== 0 ? dirSign * 0.2 : side * 0.18) * R, -0.12 * R, delay, T(0.6), 'Cubic.easeOut');
        run.fadeOut(puff, delay + T(0.3), T(0.36));
      }
      if (!lowEnd) {
        const center = run.sprite('puff', 0, 0.34 * R, 0.6 * S, 0.46 * S, c2, 0);
        run.fadeIn(center, 0.45, T(0.06), 70);
        run.pop(center, 0.5, T(0.06), T(0.3));
        run.moveBy(center, 0, -0.1 * R, T(0.06), T(0.6));
        run.fadeOut(center, T(0.38), T(0.42));

        const skid = run.sprite('line', 0, 0.42 * R, 1.5 * S, 0.1 * S, c2, 0);
        run.fadeIn(skid, 0.4, T(0.04), 50);
        run.popXY(skid, 0.2, 1, T(0.04), T(0.3));
        run.fadeOut(skid, T(0.32), T(0.4));
      }
      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.82 * R;
        const side = x >= 0 ? 1 : -1;
        const y = (0.16 + rnd() * 0.12) * R;
        const size = (0.09 + rnd() * 0.07) * S;
        const delay = T(0.05 + Math.min(i, 6) * 0.03);
        const mote = run.sprite(i % 2 === 0 ? 'pixel' : 'diamond', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(mote, 0.85, delay, 50);
        run.pop(mote, 0.3, delay, T(0.16));
        run.moveBy(mote, (dirSign !== 0 ? dirSign : side) * (0.12 + rnd() * 0.1) * R, -(0.1 + rnd() * 0.12) * R, delay, T(0.6), 'Cubic.easeOut');
        run.fadeOut(mote, delay + T(0.32), T(0.32));
      }
      break;
    }

    case 'sparkle': {
      const core = run.sprite('star', 0, 0, 0.72 * S, 0.72 * S, c2, 0);
      run.fadeIn(core, 0.96, 0, 60);
      run.pop(core, 0.2, 0, T(0.28));
      run.rotateTo(core, 90 * facing, 0, T(0.8), 'Sine.easeOut');
      run.fadeOut(core, T(0.56), T(0.4));

      const starCount = n > 0 ? Math.max(1, Math.ceil(n * 0.62)) : 0;
      const tints: readonly number[] = [c1, c2, c3];
      for (let i = 0; i < n; i += 1) {
        if (i < starCount) {
          const r = (0.25 + rnd() * 0.6) * R;
          const a = rnd() * Math.PI * 2;
          const size = (0.24 + rnd() * 0.28) * S;
          const delay = T(0.04 + rnd() * 0.3);
          const star = run.sprite('star', Math.cos(a) * r, Math.sin(a) * r * 0.9, size, size, tints[i % 3], 0);
          run.fadeIn(star, 0.95, delay, 60);
          run.pop(star, 0.15, delay, T(0.22));
          run.rotateBy(star, run.tilt((rnd() > 0.5 ? 1 : -1) * 120), delay, T(0.5));
          run.fadeOut(star, delay + T(0.26), T(0.32));
        } else {
          const r = (0.2 + rnd() * 0.65) * R;
          const a = rnd() * Math.PI * 2;
          const size = (0.1 + rnd() * 0.1) * S;
          const delay = T(0.05 + rnd() * 0.35);
          const dot = run.sprite(i % 2 === 0 ? 'diamond' : 'pixel', Math.cos(a) * r, Math.sin(a) * r * 0.9, size, size, i % 2 === 0 ? c2 : c3, 0);
          run.fadeIn(dot, 0.9, delay, 50);
          run.pop(dot, 0.3, delay, T(0.16));
          run.fadeOut(dot, delay + T(0.24), T(0.3));
        }
      }
      if (!lowEnd) {
        for (let i = 0; i < 2; i += 1) {
          const side = i === 0 ? -1 : 1;
          const delay = T(0.1 + i * 0.14);
          const big = run.sprite('star', side * 0.5 * R, (i === 0 ? -0.35 : 0.3) * R, 0.45 * S, 0.45 * S, c3, 0);
          run.fadeIn(big, 0.92, delay, 60);
          run.pop(big, 0.15, delay, T(0.24));
          run.rotateBy(big, run.tilt(side * 90), delay, T(0.5));
          run.fadeOut(big, delay + T(0.26), T(0.34));
        }
      }
      break;
    }

    case 'aura': {
      const down = run.direction === 'down';
      const ring1 = run.sprite('ring', 0, 0.04 * R, 1.28 * S, 1.74 * S, c1, 0);
      run.fadeIn(ring1, 0.68, 0, 70);
      run.pop(ring1, 0.5, 0, T(0.38));
      run.fadeOut(ring1, T(0.6), T(0.38));
      const ring2 = run.sprite('ringDash', 0, 0.04 * R, 1.46 * S, 1.92 * S, c2, 0);
      run.fadeIn(ring2, 0.55, T(0.06), 60);
      run.pop(ring2, 0.55, T(0.06), T(0.4));
      run.rotateTo(ring2, 120 * facing, T(0.06), T(0.86));
      run.fadeOut(ring2, T(0.6), T(0.36));
      const ring3 = run.sprite('ring', 0, 0.04 * R, 0.9 * S, 1.3 * S, c3, 0);
      run.fadeIn(ring3, 0.45, T(0.12), 60);
      run.pop(ring3, 0.4, T(0.12), T(0.4));
      run.fadeOut(ring3, T(0.6), T(0.36));

      const core = run.sprite('star', 0, 0.02 * R, 0.5 * S, 0.5 * S, c3, 0);
      run.fadeIn(core, 0.95, T(0.06), 50);
      run.pop(core, 0.2, T(0.06), T(0.22));
      run.rotateTo(core, 90 * facing, T(0.06), T(0.7));
      run.fadeOut(core, T(0.52), T(0.4));

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.62 * R;
        const y = down ? (-0.45 + rnd() * 0.3) * R : (0.15 + rnd() * 0.4) * R;
        const size = (0.14 + rnd() * 0.12) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.035);
        const mote = run.sprite(i % 2 === 0 ? 'diamond' : 'star', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(mote, 0.9, delay, 50);
        run.pop(mote, 0.3, delay, T(0.18));
        run.moveBy(mote, (rnd() - 0.5) * 0.1 * R, (down ? 1 : -1) * (0.45 + rnd() * 0.2) * R, delay, T(0.62), 'Sine.easeOut');
        run.rotateBy(mote, run.tilt((rnd() * 2 - 1) * 120), delay, T(0.6));
        run.fadeOut(mote, delay + T(0.32), T(0.36));
      }
      break;
    }

    case 'pillar': {
      const pillar = run.sprite('pillar', 0, 0.68 * R, 0.86 * S, 1.84 * S, c1, 0.9, { originX: 0.5, originY: 1 });
      run.popXY(pillar, 0.7, 0.12, 0, T(0.26), 'Cubic.easeOut');
      run.fadeOut(pillar, T(0.58), T(0.4));
      const core = run.sprite('bar', 0, 0.64 * R, 0.24 * S, 1.6 * S, c3, 0.95, { originX: 0.5, originY: 1 });
      run.popXY(core, 0.6, 0.1, T(0.04), T(0.24), 'Cubic.easeOut');
      run.fadeOut(core, T(0.54), T(0.4));

      const base = run.sprite('ring', 0, 0.55 * R, 1.45 * S, 0.62 * S, c2, 0);
      run.fadeIn(base, 0.7, T(0.04), 60);
      run.pop(base, 0.3, T(0.04), T(0.55), 'Cubic.easeOut');
      run.fadeOut(base, T(0.44), T(0.5));

      for (let i = 0; i < n; i += 1) {
        const x = (rnd() * 2 - 1) * 0.34 * R;
        const y = (0.25 + rnd() * 0.35) * R;
        const size = (0.13 + rnd() * 0.11) * S;
        const delay = T(0.08 + Math.min(i, 6) * 0.03);
        const mote = run.sprite(i % 2 === 0 ? 'diamond' : 'star', x, y, size, size, i % 2 === 0 ? c2 : c3, 0);
        run.fadeIn(mote, 0.9, delay, 50);
        run.pop(mote, 0.3, delay, T(0.18));
        run.moveBy(mote, 0, -(0.5 + rnd() * 0.25) * R, delay, T(0.62), 'Sine.easeOut');
        run.fadeOut(mote, delay + T(0.32), T(0.36));
      }

      const top = run.sprite('star', 0, -0.86 * R, 0.55 * S, 0.55 * S, c3, 0);
      run.fadeIn(top, 0.95, T(0.12), 50);
      run.pop(top, 0.2, T(0.12), T(0.24));
      run.rotateBy(top, 90, T(0.12), T(0.7));
      run.fadeOut(top, T(0.52), T(0.4));
      break;
    }

    case 'blade-storm': {
      const swords = Math.max(1, n);
      const tints: readonly number[] = [c1, c3, c2];
      for (let i = 0; i < swords; i += 1) {
        const a0 = (i / swords) * Math.PI * 2 + 0.2;
        const sizeH = 0.94 * S;
        const sizeW = 0.34 * S;
        const sword = run.sprite('sword', Math.cos(a0) * 0.58 * R, Math.sin(a0) * 0.58 * R, sizeW, sizeH, tints[i % 3], 0.95);
        const delay = T(0.02 + Math.min(i, 8) * 0.025);
        run.fadeIn(sword, 0.96, delay, 60);
        run.pop(sword, 0.4, delay, T(0.22));
        run.orbit(sword, {
          rx0: 0.58 * R,
          ry0: 0.58 * R,
          a0,
          a1: a0 + Math.PI * 1.55,
          at: 0,
          dur: T(0.88),
          ease: 'Cubic.easeInOut',
          angleOffset: 90,
        });
        run.fadeOut(sword, T(0.62), T(0.36));
      }
      const ring = run.sprite('ringDash', 0, 0, 1.3 * S, 1.3 * S, c2, 0);
      run.fadeIn(ring, 0.6, T(0.02), 60);
      run.pop(ring, 0.4, T(0.02), T(0.35), 'Cubic.easeOut');
      run.rotateTo(ring, 200 * facing, T(0.02), T(0.85));
      run.fadeOut(ring, T(0.6), T(0.38));
      const core = run.sprite('star', 0, 0, 0.8 * S, 0.8 * S, c3, 0);
      run.fadeIn(core, 0.92, T(0.04), 50);
      run.pop(core, 0.2, T(0.04), T(0.24));
      run.rotateTo(core, 120 * facing, T(0.04), T(0.8));
      run.fadeOut(core, T(0.52), T(0.4));
      break;
    }

    case 'barrier': {
      const barXs: readonly number[] = [-0.7, -0.23, 0.23, 0.7];
      const barTints: readonly number[] = [c3, c2, c2, c3];
      for (let i = 0; i < barXs.length; i += 1) {
        const delay = T(0.04 + i * 0.03);
        const bar = run.sprite('bar', barXs[i] * R, 0.08 * R, 0.14 * S, 1.06 * S, barTints[i], 0);
        run.fadeIn(bar, 0.55, delay, 60);
        run.popXY(bar, 0.6, 0.25, delay, T(0.3));
        run.fadeOut(bar, T(0.6), T(0.36));
      }
      for (let i = 0; i < 2; i += 1) {
        const side = i === 0 ? -1 : 1;
        const delay = T(0.06 + i * 0.04);
        const shield = run.sprite('shield', side * 0.48 * R, 0.16 * R, 0.5 * S, 0.62 * S, c2, 0, { angle: run.tilt(side * 16) });
        run.fadeIn(shield, 0.9, delay, 60);
        run.pop(shield, 0.4, delay, T(0.22));
        run.fadeOut(shield, T(0.6), T(0.36));
      }
      const ring = run.sprite('ringDash', 0, 0.04 * R, 1.76 * S, 1.76 * S, c2, 0);
      run.fadeIn(ring, 0.6, T(0.02), 60);
      run.pop(ring, 0.45, T(0.02), T(0.4), 'Cubic.easeOut');
      run.rotateTo(ring, 140 * facing, T(0.02), T(0.85));
      run.fadeOut(ring, T(0.6), T(0.36));

      const main = run.sprite('shield', 0, 0.02 * R, 0.82 * S, 1.02 * S, c1, 0.95);
      run.pop(main, 0.4, 0, T(0.24), 'Cubic.easeOut');
      run.fadeOut(main, T(0.62), T(0.34));

      const glint = run.sprite('star', 0.3 * R, -0.36 * R, 0.3 * S, 0.3 * S, c3, 0);
      run.fadeIn(glint, 0.95, T(0.14), 50);
      run.pop(glint, 0.2, T(0.14), T(0.2));
      run.rotateBy(glint, 90, T(0.14), T(0.6));
      run.fadeOut(glint, T(0.54), T(0.36));

      for (let i = 0; i < n; i += 1) {
        const ang = -Math.PI / 2 + (i / Math.max(1, n)) * Math.PI * 2 + 0.3;
        const size = (0.36 + rnd() * 0.06) * S;
        const delay = T(0.1 + Math.min(i, 6) * 0.04);
        const hex = run.sprite('hex', Math.cos(ang) * 0.68 * R, Math.sin(ang) * 0.68 * R, size, size, i % 2 === 0 ? c3 : c2, 0, {
          angle: run.tilt((rnd() * 2 - 1) * 40),
        });
        run.fadeIn(hex, 0.8, delay, 60);
        run.pop(hex, 0.3, delay, T(0.22));
        run.moveBy(hex, 0, -0.1 * R, delay, T(0.55), 'Sine.easeOut');
        run.fadeOut(hex, delay + T(0.3), T(0.32));
      }
      break;
    }
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// 公开入口：spawnCombatFx（+ assetKey 覆盖）
// ---------------------------------------------------------------------------

const FX_DIRECTIONS: readonly FxDirection[] = ['forward', 'back', 'up', 'down', 'out', 'in'];

function readDirection(value: unknown): FxDirection | null {
  return typeof value === 'string' && (FX_DIRECTIONS as readonly string[]).includes(value)
    ? (value as FxDirection)
    : null;
}

function readBlendName(value: unknown): FxBlendName | null {
  return value === 'ADD' || value === 'SCREEN' || value === 'NORMAL' ? value : null;
}

function safeCallComplete(onComplete: (() => void) | undefined): void {
  if (!onComplete) return;
  try {
    onComplete();
  } catch (error) {
    console.warn('[combatFx] onComplete 回调异常', error);
  }
}

function scheduleEmptyComplete(scene: Phaser.Scene, onComplete?: () => void): void {
  if (!onComplete) return;
  try {
    scene.time.delayedCall(0, () => safeCallComplete(onComplete));
  } catch {
    safeCallComplete(onComplete);
  }
}

interface AssetFxParams {
  scene: Phaser.Scene;
  assetKey: string;
  raw: Partial<FxPreset>;
  shape: FxShape;
  /** 形状默认 size（raw.size 非法时的回退值）。 */
  defaultSize: number;
  safe: SafeArea;
  x: number;
  y: number;
  facing: 1 | -1;
  mirrorX: boolean;
  glyph: string;
  c1: number;
  c2: number;
  c3: number;
  duration: number;
  delay: number;
  sizeMul: number;
  depth: number;
  lowEnd: boolean;
  onComplete?: () => void;
}

/** assetKey 覆盖：单张既有素材图，等比例适配安全区，缩放+淡入+淡出，生命周期同 Run。 */
function spawnAssetFx(p: AssetFxParams): boolean {
  const { scene, assetKey, raw, shape, defaultSize, safe, facing, mirrorX, glyph, c1, c2, c3, duration, delay, sizeMul, depth, lowEnd, onComplete } = p;
  let run: CombatFxRun | null = null;
  try {
    if (!scene.textures.exists(assetKey)) return false;
    const texture = scene.textures.get(assetKey);
    const src = texture.getSourceImage();
    const texW = Math.max(1, Number(src.width) || 1);
    const texH = Math.max(1, Number(src.height) || 1);
    const nominal = clampNumber(finiteNumber(raw.size, defaultSize) * 2, 96, 560) * sizeMul;
    const fitScale = Math.min(nominal / Math.max(texW, texH), safe.width / texW, safe.height / texH);
    const dispW = Math.max(1, texW * fitScale);
    const dispH = Math.max(1, texH * fitScale);
    const halfW = dispW / 2;
    const halfH = dispH / 2;
    const defX = safe.x + safe.width / 2;
    const defY = safe.y + safe.height / 2;
    const cx = clampNumber(finiteNumber(p.x, defX), safe.x + halfW, safe.x + safe.width - halfW);
    const cy = clampNumber(finiteNumber(p.y, defY), safe.y + halfH, safe.y + safe.height - halfH);
    const blend = BLEND_BY_NAME[readBlendName(raw.blend) ?? 'NORMAL'];
    run = new CombatFxRun({
      scene,
      shape,
      asset: assetKey,
      cx,
      cy,
      R: Math.max(halfW, halfH),
      sizeScale: 1,
      facing,
      duration,
      delay,
      c1,
      c2,
      c3,
      blend,
      lowEnd,
      count: 0,
      glyph,
      depth,
      direction: null,
      onComplete,
      seed: 1,
    });
    const img = run.asset(assetKey, dispW, dispH, 0, blend, mirrorX);
    run.popXY(img, 0.72, 0.72, 0, run.at(0.28), 'Cubic.easeOut');
    run.fadeIn(img, 0.96, 0, Math.max(40, run.at(0.16)));
    run.fadeOut(img, run.at(0.58), run.at(0.42));
    // 素材符环/箍环内圈留白，由程序叠加汉字（素材本身不出字）。
    if (glyph) {
      run.addGlyph({
        x: 0,
        y: 0,
        height: Math.max(12, run.S * 0.42),
        maxWidth: Math.max(20, run.S * 0.84),
        tint: c2,
        outlineTint: c1,
        at: run.at(0.04),
        popFrom: 0.55,
        popDur: run.at(0.24),
        fadeOutAt: run.at(0.58),
        fadeOutDur: run.at(0.42),
      });
    }
    run.launch();
    return true;
  } catch (error) {
    console.warn('[combatFx] 素材特效生成失败，回退程序化', error);
    run?.dispose(false);
    return false;
  }
}

/**
 * 播放一个战斗特效（全部 43 种 FxShape 程序化硬边像素实现，或 assetKey 素材覆盖）。
 *
 * - 未知/非法 shape 回退为 impact-star，不抛错；
 * - 所有图元深度 300–360，在 safeArea 内；生命周期结束自动销毁并触发 onComplete 一次；
 * - reducedMotion 时只画约 80ms 白色像素闪光；低端机 count 裁剪并减少装饰层；
 * - durationMs（调用方已缩放好的最终展示时长）覆盖 preset.duration 并仍钳制在 [90, 4000]；
 *   reducedMotion 仍优先使用 80ms；delay 保持固定；不传时保持旧行为；
 * - 每次运行/对象/tween 及生命周期结果计入 getCombatFxRuntimeStats()；
 * - scene 非 active / 已 shutdown 时安全退出（不创建对象，不回调 onComplete）。
 */
export function spawnCombatFx(
  scene: Phaser.Scene,
  preset: FxPreset,
  x: number,
  y: number,
  options: FxSpawnOptions = {},
): void {
  if (!isSceneUsable(scene)) return;
  const opts: FxSpawnOptions = options && typeof options === 'object' ? options : {};
  const onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : undefined;
  try {
    ensureCombatFxTextures(scene);
  } catch {
    // 纹理创建失败不阻断：addImage 会退回 cfx-pixel / __MISSING，或由外层安全退出。
  }
  let activeRun: CombatFxRun | null = null;
  try {
    const raw: Partial<FxPreset> = preset && typeof preset === 'object' ? preset : {};
    const plan = resolveCombatFxPlan(raw, x, y, opts);
    if (plan.skipReason) {
      scheduleEmptyComplete(scene, onComplete);
      return;
    }

    // 减弱动效：只做一个约 80ms 的白色像素闪光（优先于素材/字形，不生成粒子/位移）。
    if (plan.reduced) {
      const flash = plan.reducedFlash;
      if (!flash) {
        scheduleEmptyComplete(scene, onComplete);
        return;
      }
      const flashRun = new CombatFxRun({
        scene,
        shape: plan.shape,
        asset: null,
        cx: flash.cx,
        cy: flash.cy,
        R: flash.radius,
        sizeScale: 0.8,
        facing: plan.facing,
        duration: plan.durationMs,
        delay: plan.delayMs,
        c1: 0xffffff,
        c2: 0xffffff,
        c3: 0xffffff,
        blend: plan.blend,
        lowEnd: plan.lowEnd,
        count: 0,
        glyph: '',
        depth: plan.depth,
        direction: null,
        onComplete,
        seed: 1,
      });
      activeRun = flashRun;
      flashRun.buildReducedFlash();
      flashRun.launch();
      return;
    }

    // assetKey（asset_map.fx 覆盖入口）：仅当显式传入 assetKey 且纹理存在时走素材；
    // 未传 assetKey 时兼容 preset.asset；若 assetKey 传入但缺失则回退程序化。
    let assetKey: string | null = null;
    try {
      const explicit = typeof opts.assetKey === 'string' ? opts.assetKey.trim() : '';
      if (explicit) {
        if (scene.textures.exists(explicit)) assetKey = explicit;
      } else if (typeof raw.asset === 'string' && raw.asset.trim() && scene.textures.exists(raw.asset.trim())) {
        assetKey = raw.asset.trim();
      }
    } catch {
      assetKey = null;
    }
    if (assetKey) {
      const used = spawnAssetFx({
        scene,
        assetKey,
        raw,
        shape: plan.shape,
        defaultSize: plan.defaults.size,
        safe: plan.safe,
        x,
        y,
        facing: plan.facing,
        mirrorX: opts.mirrorAssetX === true,
        glyph: plan.glyph,
        c1: plan.c1,
        c2: plan.c2,
        c3: plan.c3,
        duration: plan.durationMs,
        delay: plan.delayMs,
        sizeMul: plan.sizeMul,
        depth: plan.depth,
        lowEnd: plan.lowEnd,
        onComplete,
      });
      if (used) return;
    }

    const run = new CombatFxRun({
      scene,
      shape: plan.shape,
      asset: null,
      cx: plan.centerX,
      cy: plan.centerY,
      R: plan.radius,
      sizeScale: plan.sizeScale,
      facing: plan.facing,
      duration: plan.durationMs,
      delay: plan.delayMs,
      c1: plan.c1,
      c2: plan.c2,
      c3: plan.c3,
      blend: plan.blend,
      lowEnd: plan.lowEnd,
      count: plan.count,
      glyph: plan.glyph,
      depth: plan.depth,
      direction: plan.direction,
      onComplete,
      seed: hashString(
        `${plan.shape}|${Math.round(plan.anchorX)}|${Math.round(plan.anchorY)}|${plan.count}|${plan.facing}|${plan.durationMs}`,
      ),
    });
    activeRun = run;
    try {
      buildComposition(run, plan.shape);
    } catch (error) {
      console.warn('[combatFx] 构图异常，已安全清理', error);
      run.dispose(true);
      return;
    }
    run.launch();
  } catch (error) {
    // 任何未预期异常：先回滚已创建的运行（计入 aborted、销毁图元/停止 tween），再保证时间轴继续。
    activeRun?.dispose(false);
    console.warn('[combatFx] 特效生成异常，已安全退出', error);
    safeCallComplete(onComplete);
  }
}
