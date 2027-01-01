import Phaser from 'phaser';
import type { TreasureDef, TreasureRarity, TreasureStats } from '../config/gameConfig';
import { GAME_HEIGHT, GAME_WIDTH, TREASURE_DROP_RULES_CONFIG } from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import type { SaveDataV4 } from '../domain/rpg/progress';
import {
  TREASURE_LOADOUT_SLOTS,
  TREASURE_RARITY_META,
  TREASURE_RARITY_ORDER,
  formatTreasureStats,
  rarityColor,
  rarityLabel,
  starsForRarity,
  treasureAnchorSummary,
} from '../domain/rpg/treasureMeta';
import { isCollectibleTreasure, isDroppableTreasure, sumTreasureStats } from '../domain/rpg/treasureDrop';
import type {
  DebugButton,
  DebugTreasureCard,
  DebugTreasureCodex,
  DebugTreasureDetail,
  Rect,
} from '../app/debug';
import { assetLookup, resolveAssetUrl } from '../services/assetMap';
import { COLORS, CSS, FONTS } from './theme';
import { createButton, drawPanel } from './components';
import type { ButtonHandle } from './components';
import { wrapTextByWidth } from './text';
import { effectSummary, effectTargetLabel } from './treasureEffectText';

// ---------------------------------------------------------------------------
// 布局常量（1280×720 安全区；所有带框按钮均满足 24px 画框安全边距）
// ---------------------------------------------------------------------------

export const TREASURE_CODEX_PAGE_SIZE = 8;
export const TREASURE_CODEX_GRID_COLS = 4;
const CARD_W = 263;
const CARD_H = 194;
const CARD_GAP_X = 16;
const CARD_GAP_Y = 6;
const GRID_LEFT = 90;
const GRID_TOP = 244;
const CARD_CENTERS_X = [0, 1, 2, 3].map((col) => GRID_LEFT + CARD_W / 2 + col * (CARD_W + CARD_GAP_X));
const CARD_CENTERS_Y = [0, 1].map((row) => GRID_TOP + CARD_H / 2 + row * (CARD_H + CARD_GAP_Y));

const SLOT_W = 356;
const SLOT_H = 84;
const SLOT_GAP = 16;
const SLOT_Y = 128;
const SLOT_CENTERS_X = [0, 1, 2].map((slot) => GRID_LEFT + SLOT_W / 2 + slot * (SLOT_W + SLOT_GAP));

const FILTER_Y = 214;
const PAGINATION_Y = 663;
const HINT_Y = 697;
const PAGE_HINT = '点击卡片查看详情 · 点击槽位更换携带 · ← / → 翻页';

export const TREASURE_DETAIL_PANEL = { x: 90, y: 50, width: 1100, height: 620 } as const;
export const TREASURE_DETAIL_PANEL_RECT: Rect = {
  x: TREASURE_DETAIL_PANEL.x + TREASURE_DETAIL_PANEL.width / 2,
  y: TREASURE_DETAIL_PANEL.y + TREASURE_DETAIL_PANEL.height / 2,
  width: TREASURE_DETAIL_PANEL.width,
  height: TREASURE_DETAIL_PANEL.height,
};
const DETAIL_CX = 255;
const DETAIL_PORTRAIT_CY = 196;
const DETAIL_PORTRAIT_SIZE = 256;
const DETAIL_CONTENT_X = 430;
const DETAIL_CONTENT_TOP = 118;
const DETAIL_CONTENT_BOTTOM = 624;
const DETAIL_CONTENT_WIDTH = 700;
const DETAIL_VIEW_HEIGHT = DETAIL_CONTENT_BOTTOM - DETAIL_CONTENT_TOP;
const DETAIL_MASK = { x: 414, y: DETAIL_CONTENT_TOP, width: 744, height: DETAIL_VIEW_HEIGHT };
const DETAIL_SCROLLBAR_X = 1152;

const PICKER_PANEL = { x: 240, y: 70, width: 800, height: 580 } as const;
const PICKER_OPTION_W = 240;
const PICKER_OPTION_H = 62;
const PICKER_COL_XS = [390, 640, 890];
const PICKER_ROW_CENTERS = [195, 265, 335, 405, 475, 545];
const PICKER_MAX_OPTIONS = 18;

const PAGE_FEEDBACK_MS = 2400;

// ---------------------------------------------------------------------------
// 纯函数：类型与过滤 / 分页 / 携带栏
// ---------------------------------------------------------------------------

export type TreasureFilter = 'all' | 'owned' | 'missing';
export type TreasureLoadout = [string | null, string | null, string | null];

export interface TreasureCatalogEntry {
  treasure: TreasureDef;
  owned: boolean;
  legacy: boolean;
  droppable: boolean;
  collectible: boolean;
}

/** 运行期兜底：只接受字段完整、稀有度合法的目录条目（旧配置/坏数据不白屏）。 */
export function isRenderableTreasure(raw: unknown): raw is TreasureDef {
  if (!raw || typeof raw !== 'object') return false;
  const t = raw as Partial<TreasureDef>;
  if (typeof t.id !== 'string' || t.id.length === 0) return false;
  if (typeof t.name !== 'string' || t.name.length === 0) return false;
  if (typeof t.rarity !== 'string' || !(t.rarity in TREASURE_RARITY_META)) return false;
  if (!t.stats || typeof t.stats !== 'object') return false;
  if (!t.drop || typeof t.drop !== 'object') return false;
  if (!t.source || typeof t.source !== 'object') return false;
  return true;
}

export function sanitizeTreasureCatalog(raw: readonly TreasureDef[] | undefined | null): TreasureDef[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TreasureDef[] = [];
  for (const item of raw) {
    if (!isRenderableTreasure(item)) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function filterTreasureCatalog(
  catalog: readonly TreasureDef[],
  owned: ReadonlySet<string>,
  filter: TreasureFilter,
  rarityFilter: TreasureRarity | null,
): TreasureDef[] {
  return catalog.filter((t) => {
    if (rarityFilter !== null && t.rarity !== rarityFilter) return false;
    if (filter === 'owned') return owned.has(t.id);
    if (filter === 'missing') return !owned.has(t.id);
    return true;
  });
}

export function totalTreasurePages(itemCount: number): number {
  return Math.max(1, Math.ceil(itemCount / TREASURE_CODEX_PAGE_SIZE));
}

export function treasureCardRect(index: number): Rect {
  const col = index % TREASURE_CODEX_GRID_COLS;
  const row = Math.floor(index / TREASURE_CODEX_GRID_COLS);
  return {
    x: CARD_CENTERS_X[col] ?? CARD_CENTERS_X[0]!,
    y: CARD_CENTERS_Y[row] ?? CARD_CENTERS_Y[0]!,
    width: CARD_W,
    height: CARD_H,
  };
}

export function treasureSlotRects(): Rect[] {
  return SLOT_CENTERS_X.map((x) => ({ x, y: SLOT_Y, width: SLOT_W, height: SLOT_H }));
}

export function emptyTreasureLoadout(): TreasureLoadout {
  return [null, null, null];
}

export function slotOfTreasure(loadout: readonly (string | null)[], id: string): number | null {
  for (let i = 0; i < TREASURE_LOADOUT_SLOTS; i += 1) {
    if (loadout[i] === id) return i;
  }
  return null;
}

/** 已携带的宝物 id（保序、去重、最多 3 个）。 */
export function carriedIdsOf(loadout: readonly (string | null)[]): string[] {
  const out: string[] = [];
  for (const id of loadout) {
    if (typeof id === 'string' && id.length > 0 && !out.includes(id)) out.push(id);
    if (out.length >= TREASURE_LOADOUT_SLOTS) break;
  }
  return out;
}

/**
 * 把已拥有的宝物放入指定槽：
 * - 同槽重复选择 → 原样返回；
 * - 该宝物已在别的槽 → 与目标槽内容交换（不可重复携带，且不凭空丢失）；
 * - 否则直接放入/替换目标槽。
 */
export function pickTreasureForSlot(
  loadout: readonly (string | null)[],
  id: string,
  slotIndex: number,
): TreasureLoadout {
  const next = normalizeLoadoutSlots(loadout);
  if (slotIndex < 0 || slotIndex >= TREASURE_LOADOUT_SLOTS) return next;
  const existing = slotOfTreasure(next, id);
  if (existing === slotIndex) return next;
  if (existing !== null) {
    const previous = next[slotIndex] ?? null;
    next[existing] = previous;
    next[slotIndex] = id;
    return next;
  }
  for (let i = 0; i < TREASURE_LOADOUT_SLOTS; i += 1) {
    if (next[i] === id) next[i] = null;
  }
  next[slotIndex] = id;
  return next;
}

/** 卸下指定槽。 */
export function unequipTreasureSlot(loadout: readonly (string | null)[], slotIndex: number): TreasureLoadout {
  const next = normalizeLoadoutSlots(loadout);
  if (slotIndex >= 0 && slotIndex < TREASURE_LOADOUT_SLOTS) next[slotIndex] = null;
  return next;
}

/**
 * 详情内「携带」：优先放入第一个空槽；三槽已满则替换第 3 槽（并回报被替换者）。
 * 已携带则原样返回。
 */
export function equipTreasure(
  loadout: readonly (string | null)[],
  id: string,
): { loadout: TreasureLoadout; slotIndex: number; replacedId: string | null } {
  const next = normalizeLoadoutSlots(loadout);
  const existing = slotOfTreasure(next, id);
  if (existing !== null) return { loadout: next, slotIndex: existing, replacedId: null };
  for (let i = 0; i < TREASURE_LOADOUT_SLOTS; i += 1) {
    if (next[i] === null) {
      next[i] = id;
      return { loadout: next, slotIndex: i, replacedId: null };
    }
  }
  const slotIndex = TREASURE_LOADOUT_SLOTS - 1;
  const replacedId = next[slotIndex] ?? null;
  next[slotIndex] = id;
  return { loadout: next, slotIndex, replacedId };
}

function normalizeLoadoutSlots(raw: readonly (string | null)[] | null | undefined): TreasureLoadout {
  const out: TreasureLoadout = [null, null, null];
  if (!Array.isArray(raw)) return out;
  const seen = new Set<string>();
  for (let i = 0; i < TREASURE_LOADOUT_SLOTS; i += 1) {
    const value = raw[i];
    if (typeof value !== 'string' || value.length === 0 || seen.has(value)) continue;
    seen.add(value);
    out[i] = value;
  }
  return out;
}

/** 当前已拥有且可掉落（legacy 不计入分母）的收集数。 */
export function collectibleOwnedCount(catalog: readonly TreasureDef[], owned: ReadonlySet<string>): number {
  return catalog.filter((t) => isCollectibleTreasure(t) && owned.has(t.id)).length;
}

export function eligibleDifficultiesFor(t: TreasureDef): Difficulty[] {
  if (!isDroppableTreasure(t)) return [];
  const weights = TREASURE_DROP_RULES_CONFIG?.rarityWeights;
  const out: Difficulty[] = [];
  for (const difficulty of ['基础', '困难', '地狱'] as Difficulty[]) {
    const weight = weights?.[difficulty]?.[t.rarity];
    if (typeof weight === 'number' && Number.isFinite(weight) && weight > 0) out.push(difficulty);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 纯函数：主动效果 / 属性文本
// ---------------------------------------------------------------------------

export { effectSummary, effectTargetLabel } from './treasureEffectText';

/** 面板/卡片通用兜底：预算好的属性文本（无加成时回退说明）。 */
export function treasureStatsText(stats: TreasureStats | undefined | null): string {
  return formatTreasureStats(stats ?? { atkPct: 0, defPct: 0, hpPct: 0 });
}

// ---------------------------------------------------------------------------
// 序列帧：按需加载 / 离屏销毁 / 逐帧播放器
// ---------------------------------------------------------------------------

export const TREASURE_TEXTURE_PREFIX = 'treasure-';

export function treasureTextureKey(id: string): string {
  return `${TREASURE_TEXTURE_PREFIX}${id}`;
}

/** 调试/展示用帧数：配置帧数或实际帧数（取较小者；已加载时以实际帧为准）。 */
export function treasureFrameCount(scene: Phaser.Scene, id: string): number {
  const anim = assetLookup.treasureAnimation(id);
  if (!anim) return 0;
  const key = treasureTextureKey(id);
  if (!scene.textures.exists(key)) return anim.frames;
  const texture = scene.textures.get(key);
  const available = texture.getFrameNames().length;
  return available > 0 ? Math.max(1, Math.min(anim.frames, available)) : 1;
}

/**
 * 加载宝物序列帧（Phaser spritesheet）。任一失败只 warn 并走程序化占位，绝不抛错。
 * 返回成功加载的宝物 id 集合；只处理传入 id，不扫描全目录。
 */
export function loadTreasureSpritesheets(scene: Phaser.Scene, ids: readonly string[]): Promise<Set<string>> {
  const entries: { id: string; key: string; path: string; frameWidth: number; frameHeight: number }[] = [];
  for (const id of ids) {
    const key = treasureTextureKey(id);
    if (scene.textures.exists(key)) continue;
    if (entries.some((entry) => entry.id === id)) continue;
    const anim = assetLookup.treasureAnimation(id);
    if (!anim) {
      console.warn(`[西行问道] 宝物动态立绘未映射，已回退程序化占位：${id}`);
      continue;
    }
    entries.push({
      id,
      key,
      path: resolveAssetUrl(anim.sheet),
      frameWidth: Math.max(1, Math.round(anim.frameWidth)),
      frameHeight: Math.max(1, Math.round(anim.frameHeight)),
    });
  }
  if (entries.length === 0) return Promise.resolve(new Set<string>());

  const loader = scene.load;
  return new Promise((resolve) => {
    const loaded = new Set<string>();
    const onFileError = (file: Phaser.Loader.File): void => {
      console.warn(`[西行问道] 宝物动态立绘缺失，已回退程序化占位：${file.url}`);
    };
    const onComplete = (): void => {
      loader.off(Phaser.Loader.Events.FILE_LOAD_ERROR, onFileError);
      loader.off(Phaser.Loader.Events.COMPLETE, onComplete);
      for (const entry of entries) {
        if (!scene.textures.exists(entry.key)) continue;
        loaded.add(entry.id);
        try {
          scene.textures.get(entry.key).setFilter(Phaser.Textures.FilterMode.NEAREST);
        } catch {
          // 滤镜设置失败不影响展示。
        }
      }
      resolve(loaded);
    };
    loader.on(Phaser.Loader.Events.FILE_LOAD_ERROR, onFileError);
    loader.once(Phaser.Loader.Events.COMPLETE, onComplete);
    for (const entry of entries) {
      loader.spritesheet(entry.key, entry.path, {
        frameWidth: entry.frameWidth,
        frameHeight: entry.frameHeight,
      });
    }
    loader.start();
  });
}

/** 本页/详情纹理管理器：按需加载、离屏即销毁，失败只记录一次避免重试风暴。 */
export class TreasureSheetManager {
  private readonly pending = new Set<string>();
  private readonly failed = new Set<string>();
  private disposed = false;

  constructor(private readonly scene: Phaser.Scene) {}

  /** 尚未加载、未在加载、未失败（未映射也算失败）的 id。 */
  missing(ids: readonly string[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
      if (out.includes(id)) continue;
      const key = treasureTextureKey(id);
      if (this.scene.textures.exists(key)) continue;
      if (this.pending.has(key) || this.failed.has(key)) continue;
      if (!assetLookup.treasureAnimation(id)) {
        this.failed.add(key);
        continue;
      }
      out.push(id);
    }
    return out;
  }

  async load(ids: readonly string[]): Promise<void> {
    if (this.disposed) return;
    const targets = this.missing(ids);
    if (targets.length === 0) return;
    for (const id of targets) this.pending.add(treasureTextureKey(id));
    try {
      const loaded = await loadTreasureSpritesheets(this.scene, targets);
      for (const id of targets) {
        if (!loaded.has(id)) this.failed.add(treasureTextureKey(id));
      }
    } finally {
      for (const id of targets) this.pending.delete(treasureTextureKey(id));
      if (this.disposed) this.destroyExcept(new Set());
    }
  }

  /** 销毁不在 keep 中且未在加载中的宝物纹理（离开页/关闭详情/切页签/离场）。 */
  destroyExcept(keep: ReadonlySet<string>): void {
    let keys: string[] = [];
    try {
      keys = this.scene.textures.getTextureKeys();
    } catch {
      return;
    }
    for (const key of keys) {
      if (!key.startsWith(TREASURE_TEXTURE_PREFIX)) continue;
      if (this.pending.has(key)) continue;
      const id = key.slice(TREASURE_TEXTURE_PREFIX.length);
      if (keep.has(id)) continue;
      if (this.scene.textures.exists(key)) this.scene.textures.remove(key);
    }
  }

  destroyAll(): void {
    this.destroyExcept(new Set());
  }

  dispose(): void {
    this.disposed = true;
    this.destroyExcept(new Set());
  }
}

interface AnimatorEntry {
  kind: 'card' | 'detail';
  id: string;
  sprite: Phaser.GameObjects.Sprite;
  frames: number;
  fps: number;
  loop: boolean;
  frame: number;
  elapsed: number;
}

/**
 * 宝物序列帧播放器：由场景 update(delta) 驱动，仅遍历当前可见页 + 详情中的少量精灵，
 * 不创建全局 anims、不每帧扫描目录；销毁精灵时必须同步移除条目。
 */
export class TreasureAnimator {
  private entries: AnimatorEntry[] = [];

  add(entry: {
    kind: 'card' | 'detail';
    id: string;
    sprite: Phaser.GameObjects.Sprite;
    frames: number;
    fps: number;
    loop: boolean;
  }): void {
    if (entry.frames <= 1) return;
    this.entries.push({ ...entry, frame: 0, elapsed: 0 });
  }

  has(kind: 'card' | 'detail', id: string): boolean {
    return this.entries.some((entry) => entry.kind === kind && entry.id === id);
  }

  frame(kind: 'card' | 'detail', id: string): number | null {
    const entry = this.entries.find((item) => item.kind === kind && item.id === id);
    return entry ? entry.frame : null;
  }

  count(): number {
    return this.entries.length;
  }

  reset(): void {
    this.entries = [];
  }

  removeKind(kind: 'card' | 'detail'): void {
    this.entries = this.entries.filter((entry) => entry.kind !== kind);
  }

  /** 推进帧计时；返回本 tick 是否有可见帧变化（用于刷新调试快照）。 */
  update(deltaMs: number): boolean {
    if (this.entries.length === 0) return false;
    const delta = Math.max(0, Math.min(deltaMs, 250));
    let changed = false;
    for (const entry of this.entries) {
      if (!entry.sprite.active) continue;
      const interval = 1000 / Math.max(1, entry.fps);
      entry.elapsed += delta;
      let guard = 0;
      while (entry.elapsed >= interval && guard < 8) {
        entry.elapsed -= interval;
        guard += 1;
        if (entry.frame + 1 < entry.frames) {
          entry.frame += 1;
          entry.sprite.setFrame(entry.frame);
          changed = true;
        } else if (entry.loop) {
          entry.frame = 0;
          entry.sprite.setFrame(0);
          changed = true;
        } else {
          entry.elapsed = 0;
          break;
        }
      }
      if (entry.elapsed >= interval) entry.elapsed = 0;
    }
    return changed;
  }
}

// ---------------------------------------------------------------------------
// 绘制小工具
// ---------------------------------------------------------------------------

interface PillStyle {
  fill: number;
  fillAlpha: number;
  border: number;
  borderAlpha: number;
  textColor: string;
  fontSize: string;
  height: number;
  paddingX: number;
}

function addPill(
  scene: Phaser.Scene,
  parent: Phaser.GameObjects.Container,
  anchorX: number,
  centerY: number,
  text: string,
  style: PillStyle,
  align: 'left' | 'center' | 'right',
): number {
  const label = scene.add
    .text(0, 0, text, {
      fontFamily: FONTS.body,
      fontSize: style.fontSize,
      fontStyle: 'bold',
      color: style.textColor,
    })
    .setOrigin(0, 0.5);
  const width = Math.ceil(label.width) + style.paddingX * 2;
  const x0 = align === 'left' ? anchorX : align === 'right' ? anchorX - width : anchorX - width / 2;
  const g = scene.add.graphics();
  g.fillStyle(style.fill, style.fillAlpha);
  g.fillRoundedRect(x0, centerY - style.height / 2, width, style.height, style.height / 2);
  g.lineStyle(1, style.border, style.borderAlpha);
  g.strokeRoundedRect(x0, centerY - style.height / 2, width, style.height, style.height / 2);
  label.setPosition(x0 + style.paddingX, centerY + 0.5);
  parent.add(g);
  parent.add(label);
  return width;
}

const CARD_BADGE_HEIGHT = 20;

/** 程序化宝物徽记占位（素材缺失/加载中时仍可读、可点；不依赖任何图片）。 */
function createTreasureEmblem(
  scene: Phaser.Scene,
  x: number,
  y: number,
  size: number,
  t: TreasureDef,
  options: { dim?: boolean } = {},
): Phaser.GameObjects.Container {
  const rarity = TREASURE_RARITY_META[t.rarity] ?? TREASURE_RARITY_META.common;
  const box = scene.add.container(0, 0);
  const g = scene.add.graphics();
  const half = size / 2;
  const radius = Math.max(8, size * 0.12);
  g.fillStyle(COLORS.inkDeep, 0.92);
  g.fillRoundedRect(x - half, y - half, size, size, radius);
  g.fillStyle(rarity.colorHex, options.dim ? 0.07 : 0.14);
  g.fillCircle(x, y, half * 0.8);
  g.fillStyle(rarity.colorHex, options.dim ? 0.1 : 0.22);
  g.beginPath();
  g.moveTo(x, y - half * 0.62);
  g.lineTo(x + half * 0.62, y);
  g.lineTo(x, y + half * 0.62);
  g.lineTo(x - half * 0.62, y);
  g.closePath();
  g.fillPath();
  g.lineStyle(Math.max(1.2, size * 0.018), rarity.colorHex, options.dim ? 0.45 : 0.85);
  g.strokeRoundedRect(x - half + 1, y - half + 1, size - 2, size - 2, radius);
  box.add(g);
  const glyph = scene.add
    .text(x, y, Array.from(t.name)[0] ?? '宝', {
      fontFamily: FONTS.kai,
      fontSize: `${Math.max(18, Math.round(size * 0.4))}px`,
      fontStyle: 'bold',
      color: rarity.color,
    })
    .setOrigin(0.5)
    .setAlpha(options.dim ? 0.62 : 0.96);
  box.add(glyph);
  if (size >= 160) {
    box.add(
      scene.add
        .text(x, y + half - 22, '动态立绘占位', {
          fontFamily: FONTS.body,
          fontSize: '11px',
          color: CSS.mist,
        })
        .setOrigin(0.5)
        .setAlpha(0.7),
    );
  }
  return box;
}

// ---------------------------------------------------------------------------
// 整页控制器
// ---------------------------------------------------------------------------

export interface TreasureCodexPanelOptions {
  scene: Phaser.Scene;
  save: SaveDataV4;
  catalog: readonly TreasureDef[];
  reducedMotion: boolean;
  /** 写档回调：场景负责 normalizeSaveV4 + saveV4 + updatedAt，并返回最新存档与是否落盘。 */
  persistLoadout: (loadout: TreasureLoadout) => { save: SaveDataV4; persisted: boolean };
  /** 状态变化（筛选/翻页/详情/携带/动画帧）后通知场景刷新页头与调试快照。 */
  onChange: () => void;
}

export interface TreasureCodexPanelDebug {
  treasures: DebugTreasureCodex;
  buttons: Record<string, DebugButton>;
}

/**
 * 「西游法宝录」页签的完整 UI（宝物栏 + 筛选 + 4×2 卡片 + 分页 + 详情弹层 + 槽位选择）：
 * - 只读 save.treasures，携带/卸下/替换通过 persistLoadout 即时写档；
 * - 序列帧只加载当前页 + 详情的 sprite sheet，离开页/关详情/切页签/销毁场景时同步销毁；
 * - 减弱动效时只显示首帧，不计入 animatedCount；
 * - 长文详情在面板内滚动（滚轮/拖拽/↑↓/PageUp/PageDown），按钮固定不遮挡。
 */
export class TreasureCodexPanel {
  private readonly scene: Phaser.Scene;
  private readonly catalog: readonly TreasureDef[];
  private readonly catalogById = new Map<string, TreasureDef>();
  private readonly reducedMotion: boolean;
  private readonly persistLoadout: (loadout: TreasureLoadout) => { save: SaveDataV4; persisted: boolean };
  private readonly onChange: () => void;

  private save: SaveDataV4;
  private ownedSet = new Set<string>();
  private filter: TreasureFilter = 'all';
  private rarityFilter: TreasureRarity | null = null;
  private page = 1;
  private totalPages = 1;
  private destroyed = false;

  private readonly sheetManager: TreasureSheetManager;
  private readonly animator = new TreasureAnimator();
  private artLoading = false;
  private artDirty = false;
  private gridMissingArt = false;
  private detailMissingArt = false;

  private baseRoot: Phaser.GameObjects.Container | null = null;
  private slotRoot: Phaser.GameObjects.Container | null = null;
  private gridRoot: Phaser.GameObjects.Container | null = null;
  private paginationPageText: Phaser.GameObjects.Text | null = null;
  private hintText: Phaser.GameObjects.Text | null = null;
  private feedbackTimer: Phaser.Time.TimerEvent | null = null;

  private collectButtons: { key: string; filter: TreasureFilter; handle: ButtonHandle }[] = [];
  private rarityButtons: { key: string; rarity: TreasureRarity | null; handle: ButtonHandle }[] = [];
  private prevButton: ButtonHandle | null = null;
  private nextButton: ButtonHandle | null = null;

  private slotRects: Rect[] = [];
  private slotLabels: string[] = [];
  private cardRects = new Map<string, Rect>();

  private detailRoot: Phaser.GameObjects.Container | null = null;
  private detailContent: Phaser.GameObjects.Container | null = null;
  private detailMask: Phaser.GameObjects.Graphics | null = null;
  private detailScrollbar: Phaser.GameObjects.Graphics | null = null;
  private detailFooter: Phaser.GameObjects.Text | null = null;
  private detailTreasure: TreasureDef | null = null;
  private detailScroll = 0;
  private detailContentHeight = 0;
  private detailFrameCount = 0;
  private detailCloseButton: ButtonHandle | null = null;
  private detailToggleButton: ButtonHandle | null = null;
  private detailDrag: { pointerId: number; startY: number; startScroll: number } | null = null;

  private pickerRoot: Phaser.GameObjects.Container | null = null;
  private pickerSlot: number | null = null;
  private pickerOptionRects: { key: string; rect: Rect; label: string; enabled: boolean }[] = [];
  private pickerUnequipButton: ButtonHandle | null = null;
  private pickerCloseButton: ButtonHandle | null = null;

  private readonly handleWheel = (
    pointer: Phaser.Input.Pointer,
    _over: Phaser.GameObjects.GameObject[],
    _deltaX: number,
    deltaY: number,
    _deltaZ: number,
  ): void => {
    if (this.destroyed || !this.detailRoot || this.pickerRoot) return;
    if (!this.isInDetailPanel(pointer.x, pointer.y)) return;
    this.applyDetailScroll(this.detailScroll + deltaY * 0.8);
  };

  private readonly handlePointerDown = (pointer: Phaser.Input.Pointer): void => {
    if (this.destroyed || !this.detailRoot || this.pickerRoot) return;
    if (!this.isInDetailViewport(pointer.x, pointer.y)) return;
    this.detailDrag = { pointerId: pointer.id, startY: pointer.y, startScroll: this.detailScroll };
  };

  private readonly handlePointerMove = (pointer: Phaser.Input.Pointer): void => {
    const drag = this.detailDrag;
    if (!drag || drag.pointerId !== pointer.id) return;
    this.applyDetailScroll(drag.startScroll - (pointer.y - drag.startY));
  };

  private readonly handlePointerUp = (pointer: Phaser.Input.Pointer): void => {
    if (this.detailDrag?.pointerId === pointer.id) this.detailDrag = null;
  };

  constructor(options: TreasureCodexPanelOptions) {
    this.scene = options.scene;
    this.catalog = options.catalog;
    for (const t of options.catalog) this.catalogById.set(t.id, t);
    this.save = options.save;
    this.reducedMotion = options.reducedMotion;
    this.persistLoadout = options.persistLoadout;
    this.onChange = options.onChange;
    this.sheetManager = new TreasureSheetManager(this.scene);
  }

  // ---- 只读状态 ----------------------------------------------------------

  /** 已收录的目录条目数（含旧版珍藏；调试字段口径，QA 旧档迁移 9 件时 = 9）。 */
  get ownedCount(): number {
    return this.catalog.filter((t) => this.ownedSet.has(t.id)).length;
  }

  /** 已收录的可掉落宝物数（收集进度分子；旧版珍藏不计入 17 件分母口径）。 */
  get collectibleOwned(): number {
    return collectibleOwnedCount(this.catalog, this.ownedSet);
  }

  get collectibleTotal(): number {
    return this.catalog.filter((t) => isCollectibleTreasure(t)).length;
  }

  get catalogTotal(): number {
    return this.catalog.length;
  }

  get legacyCount(): number {
    return this.catalog.filter((t) => t.legacy === true).length;
  }

  private get loadout(): TreasureLoadout {
    const raw = this.save?.treasures?.loadout;
    const out: TreasureLoadout = [null, null, null];
    if (!Array.isArray(raw)) return out;
    const seen = new Set<string>();
    for (let i = 0; i < TREASURE_LOADOUT_SLOTS; i += 1) {
      const value = raw[i];
      if (typeof value !== 'string' || seen.has(value)) continue;
      if (!this.ownedSet.has(value) || !this.catalogById.has(value)) continue;
      seen.add(value);
      out[i] = value;
    }
    return out;
  }

  private get filtered(): TreasureDef[] {
    return filterTreasureCatalog(this.catalog, this.ownedSet, this.filter, this.rarityFilter);
  }

  private currentPageTreasures(): TreasureDef[] {
    const start = (this.page - 1) * TREASURE_CODEX_PAGE_SIZE;
    return this.filtered.slice(start, start + TREASURE_CODEX_PAGE_SIZE);
  }

  private nameOf(id: string | null): string {
    if (!id) return '';
    return this.catalogById.get(id)?.name ?? id;
  }

  private refreshOwned(): void {
    const raw = this.save?.treasures?.owned;
    this.ownedSet = new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);
  }

  private recomputePagination(): void {
    this.totalPages = totalTreasurePages(this.filtered.length);
    this.page = Phaser.Math.Clamp(this.page, 1, this.totalPages);
  }

  // ---- 生命周期 ----------------------------------------------------------

  mount(): void {
    this.refreshOwned();
    this.recomputePagination();
    this.baseRoot = this.scene.add.container(0, 0).setDepth(20);
    const captionStyle = {
      fontFamily: FONTS.body,
      fontSize: '12.5px',
      fontStyle: 'bold',
      color: '#dcc9a2',
    };
    this.baseRoot.add(
      this.scene.add.text(92, FILTER_Y, '收集', captionStyle).setOrigin(0, 0.5).setShadow(0, 1, 'rgba(0,0,0,0.85)', 3),
    );
    this.baseRoot.add(
      this.scene.add.text(468, FILTER_Y, '稀有度', captionStyle).setOrigin(0, 0.5).setShadow(0, 1, 'rgba(0,0,0,0.85)', 3),
    );
    this.hintText = this.scene.add
      .text(640, HINT_Y, PAGE_HINT, {
        fontFamily: FONTS.body,
        fontSize: '11.5px',
        color: CSS.mist,
      })
      .setOrigin(0.5)
      .setAlpha(0.74);
    this.baseRoot.add(this.hintText);

    this.renderSlots();
    this.renderCollectButtons();
    this.renderRarityButtons();
    this.createPagination();
    this.renderGrid();
    this.updatePagination();
    this.bindInput();
    this.ensureTreasureArt();
    this.emitChange();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unbindInput();
    this.feedbackTimer?.remove(false);
    this.feedbackTimer = null;
    this.destroyPickerInternal();
    this.destroyDetailRoot();
    this.animator.reset();
    this.sheetManager.dispose();
    for (const entry of this.collectButtons) entry.handle.destroy();
    this.collectButtons = [];
    for (const entry of this.rarityButtons) entry.handle.destroy();
    this.rarityButtons = [];
    this.prevButton?.destroy();
    this.prevButton = null;
    this.nextButton?.destroy();
    this.nextButton = null;
    this.paginationPageText?.destroy();
    this.paginationPageText = null;
    this.gridRoot?.destroy(true);
    this.gridRoot = null;
    this.slotRoot?.destroy(true);
    this.slotRoot = null;
    this.baseRoot?.destroy(true);
    this.baseRoot = null;
    this.hintText = null;
    this.cardRects.clear();
    this.slotRects = [];
    this.slotLabels = [];
    this.detailCloseButton = null;
    this.detailToggleButton = null;
    this.detailFooter = null;
    this.detailScrollbar = null;
    this.detailContent = null;
    this.detailMask = null;
    this.pickerUnequipButton = null;
    this.pickerCloseButton = null;
    this.pickerOptionRects = [];
    this.pickerSlot = null;
  }

  /** 由场景 update 驱动：推进可见序列帧，帧变化时刷新调试快照。 */
  update(deltaMs: number): void {
    if (this.destroyed) return;
    if (this.animator.update(deltaMs)) this.emitChange();
  }

  /** 键盘路由：返回 true 表示已消费（场景不再处理）。 */
  handleKey(event: KeyboardEvent): boolean {
    if (this.destroyed) return false;
    if (this.pickerRoot) {
      if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault();
        this.closeSlotPicker();
        return true;
      }
      if (
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'PageUp' ||
        event.key === 'PageDown'
      ) {
        event.preventDefault();
        return true;
      }
      return false;
    }
    if (this.detailRoot) {
      if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault();
        this.closeDetail();
        return true;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.navigateDetail(-1);
        return true;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        this.navigateDetail(1);
        return true;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        this.applyDetailScroll(this.detailScroll - 56);
        return true;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.applyDetailScroll(this.detailScroll + 56);
        return true;
      }
      if (event.key === 'PageUp') {
        event.preventDefault();
        this.applyDetailScroll(this.detailScroll - DETAIL_VIEW_HEIGHT * 0.8);
        return true;
      }
      if (event.key === 'PageDown') {
        event.preventDefault();
        this.applyDetailScroll(this.detailScroll + DETAIL_VIEW_HEIGHT * 0.8);
        return true;
      }
      return false;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.goPage(this.page - 1);
      return true;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.goPage(this.page + 1);
      return true;
    }
    return false;
  }

  private emitChange(): void {
    if (!this.destroyed) this.onChange();
  }

  // ---- 筛选 / 分页 / 槽位栏 ----------------------------------------------

  private renderCollectButtons(): void {
    for (const entry of this.collectButtons) entry.handle.destroy();
    this.collectButtons = [];
    const defs: { key: string; filter: TreasureFilter; label: string; x: number }[] = [
      { key: 'treasure-filter-all', filter: 'all', label: '全部', x: 184 },
      { key: 'treasure-filter-owned', filter: 'owned', label: '已拥有', x: 292 },
      { key: 'treasure-filter-missing', filter: 'missing', label: '未获得', x: 400 },
    ];
    for (const def of defs) {
      const handle = createButton(this.scene, {
        x: def.x,
        y: FILTER_Y,
        width: 100,
        height: 44,
        label: def.label,
        variant: this.filter === def.filter ? 'gold' : 'ghost',
        fontSize: 15,
        onClick: () => this.setFilter(def.filter),
      });
      handle.container.setDepth(30);
      this.collectButtons.push({ key: def.key, filter: def.filter, handle });
    }
  }

  private renderRarityButtons(): void {
    for (const entry of this.rarityButtons) entry.handle.destroy();
    this.rarityButtons = [];
    const defs: { key: string; rarity: TreasureRarity | null; label: string; x: number }[] = [
      { key: 'treasure-rarity-all', rarity: null, label: '全部', x: 566 },
      ...TREASURE_RARITY_ORDER.map((rarity, index) => ({
        key: `treasure-rarity-${rarity}`,
        rarity,
        label: rarityLabel(rarity),
        x: 672 + index * 106,
      })),
    ];
    for (const def of defs) {
      const handle = createButton(this.scene, {
        x: def.x,
        y: FILTER_Y,
        width: 100,
        height: 44,
        label: def.label,
        variant: this.rarityFilter === def.rarity ? 'gold' : 'ghost',
        fontSize: 15,
        onClick: () => this.setRarityFilter(def.rarity),
      });
      handle.container.setDepth(30);
      this.rarityButtons.push({ key: def.key, rarity: def.rarity, handle });
    }
  }

  private setFilter(filter: TreasureFilter): void {
    if (this.destroyed || this.filter === filter) return;
    this.filter = filter;
    this.page = 1;
    this.recomputePagination();
    this.renderCollectButtons();
    this.renderGrid();
    this.updatePagination();
    this.ensureTreasureArt();
    this.emitChange();
  }

  private setRarityFilter(rarity: TreasureRarity | null): void {
    if (this.destroyed || this.rarityFilter === rarity) return;
    this.rarityFilter = rarity;
    this.page = 1;
    this.recomputePagination();
    this.renderRarityButtons();
    this.renderGrid();
    this.updatePagination();
    this.ensureTreasureArt();
    this.emitChange();
  }

  private createPagination(): void {
    this.prevButton = createButton(this.scene, {
      x: 520,
      y: PAGINATION_Y,
      width: 150,
      height: 44,
      label: '上一页',
      variant: 'ghost',
      fontSize: 18,
      enabled: false,
      onClick: () => this.goPage(this.page - 1),
    });
    this.nextButton = createButton(this.scene, {
      x: 760,
      y: PAGINATION_Y,
      width: 150,
      height: 44,
      label: '下一页',
      variant: 'ghost',
      fontSize: 18,
      enabled: false,
      onClick: () => this.goPage(this.page + 1),
    });
    this.prevButton.container.setDepth(30);
    this.nextButton.container.setDepth(30);
    this.paginationPageText = this.scene.add
      .text(640, PAGINATION_Y, '', { fontFamily: FONTS.body, fontSize: '16px', color: CSS.cream })
      .setOrigin(0.5)
      .setDepth(30);
  }

  private updatePagination(): void {
    this.paginationPageText?.setText(`第 ${this.page} / ${this.totalPages} 页`);
    this.prevButton?.setEnabled(this.page > 1);
    this.nextButton?.setEnabled(this.page < this.totalPages);
  }

  private goPage(target: number): void {
    if (this.destroyed) return;
    const next = Phaser.Math.Clamp(target, 1, this.totalPages);
    if (next === this.page) return;
    this.page = next;
    this.renderGrid();
    this.updatePagination();
    this.ensureTreasureArt();
    this.emitChange();
  }

  private renderSlots(): void {
    this.slotRoot?.destroy(true);
    this.slotRoot = this.scene.add.container(0, 0).setDepth(20);
    this.slotRects = [];
    this.slotLabels = [];
    const rects = treasureSlotRects();
    const loadout = this.loadout;
    for (let i = 0; i < TREASURE_LOADOUT_SLOTS; i += 1) {
      const rect = rects[i]!;
      this.slotRects.push({ ...rect });
      const left = rect.x - rect.width / 2;
      const top = rect.y - rect.height / 2;
      const right = rect.x + rect.width / 2;
      const carriedId = loadout[i];
      const treasure = carriedId ? this.catalogById.get(carriedId) ?? null : null;
      const rarity = treasure ? TREASURE_RARITY_META[treasure.rarity] ?? TREASURE_RARITY_META.common : null;
      const border = rarity ? rarity.colorHex : COLORS.goldDark;
      const g = this.scene.add.graphics();
      drawPanel(g, {
        x: left,
        y: top,
        width: rect.width,
        height: rect.height,
        fill: treasure ? COLORS.ink : COLORS.inkDeep,
        fillAlpha: 0.94,
        border,
        borderAlpha: treasure ? 0.92 : 0.55,
        borderWidth: treasure ? 2 : 1.4,
        radius: 14,
        corners: false,
        shadow: true,
        shadowAlpha: 0.26,
        innerBorder: true,
        innerBorderAlpha: 0.24,
      });
      this.slotRoot.add(g);
      this.slotRoot.add(
        this.scene.add
          .text(left + 14, top + 10, `槽 ${i + 1}`, {
            fontFamily: FONTS.body,
            fontSize: '11px',
            fontStyle: 'bold',
            color: treasure ? CSS.goldPale : CSS.mist,
          })
          .setOrigin(0, 0),
      );
      // 左侧宝物徽记（静态；不参与 animatedCount）
      const emblemX = left + 14;
      const emblemY = top + 30;
      const emblemSize = 42;
      const eg = this.scene.add.graphics();
      eg.fillStyle(treasure && rarity ? rarity.colorHex : COLORS.navyLight, treasure ? 0.24 : 0.7);
      eg.fillRoundedRect(emblemX, emblemY, emblemSize, emblemSize, 10);
      eg.lineStyle(1.4, treasure && rarity ? rarity.colorHex : COLORS.goldDark, treasure ? 0.9 : 0.6);
      eg.strokeRoundedRect(emblemX, emblemY, emblemSize, emblemSize, 10);
      this.slotRoot.add(eg);
      this.slotRoot.add(
        this.scene.add
          .text(emblemX + emblemSize / 2, emblemY + emblemSize / 2, treasure ? Array.from(treasure.name)[0] ?? '宝' : '空', {
            fontFamily: FONTS.kai,
            fontSize: treasure ? '21px' : '16px',
            fontStyle: 'bold',
            color: treasure && rarity ? rarity.color : CSS.mist,
          })
          .setOrigin(0.5)
          .setAlpha(treasure ? 0.96 : 0.55),
      );
      if (treasure && rarity) {
        this.slotRoot.add(
          this.scene.add
            .text(left + 68, top + 20, treasure.name, {
              fontFamily: FONTS.body,
              fontSize: '16px',
              fontStyle: 'bold',
              color: CSS.cream,
            })
            .setOrigin(0, 0),
        );
        const rarityText = this.scene.add
          .text(left + 68, top + 42, `${rarityLabel(treasure.rarity)} ${'★'.repeat(starsForRarity(treasure.rarity))}`, {
            fontFamily: FONTS.title,
            fontSize: '12px',
            fontStyle: 'bold',
            color: rarity.color,
          })
          .setOrigin(0, 0);
        this.slotRoot.add(rarityText);
        const statLines = wrapTextByWidth(treasureStatsText(treasure.stats), 216, {
          fontFamily: FONTS.body,
          fontSize: 10.5,
        });
        this.slotRoot.add(
          this.scene.add
            .text(left + 68, top + 60, statLines.length > 1 ? `${statLines[0] ?? ''}…` : (statLines[0] ?? ''), {
              fontFamily: FONTS.body,
              fontSize: '10.5px',
              color: '#d9c9a8',
            })
            .setOrigin(0, 0),
        );
        this.slotRoot.add(
          this.scene.add
            .text(right - 14, top + 61, '更换 ▸', {
              fontFamily: FONTS.body,
              fontSize: '10.5px',
              fontStyle: 'bold',
              color: CSS.gold,
            })
            .setOrigin(1, 0)
            .setAlpha(0.85),
        );
        this.slotLabels.push(`槽 ${i + 1} · ${treasure.name}`);
      } else {
        this.slotRoot.add(
          this.scene.add
            .text(left + 68, top + 24, '未携带', {
              fontFamily: FONTS.body,
              fontSize: '16px',
              fontStyle: 'bold',
              color: CSS.mist,
            })
            .setOrigin(0, 0),
        );
        this.slotRoot.add(
          this.scene.add
            .text(left + 68, top + 48, '可在下方已收录宝物中选择', {
              fontFamily: FONTS.body,
              fontSize: '11.5px',
              color: CSS.mist,
            })
            .setOrigin(0, 0)
            .setAlpha(0.82),
        );
        this.slotRoot.add(
          this.scene.add
            .text(right - 14, top + 61, '选择 ▸', {
              fontFamily: FONTS.body,
              fontSize: '10.5px',
              fontStyle: 'bold',
              color: CSS.gold,
            })
            .setOrigin(1, 0)
            .setAlpha(0.8),
        );
        this.slotLabels.push(`槽 ${i + 1} · 未携带`);
      }
      const hover = this.scene.add.graphics();
      this.slotRoot.add(hover);
      const zone = this.scene.add.zone(rect.x, rect.y, rect.width, rect.height).setOrigin(0.5);
      this.slotRoot.add(zone);
      zone.setInteractive({ useHandCursor: true });
      zone.on('pointerover', () => {
        hover.lineStyle(2, 0xffe6a6, 0.9);
        hover.strokeRoundedRect(left + 3, top + 3, rect.width - 6, rect.height - 6, 12);
      });
      zone.on('pointerout', () => hover.clear());
      zone.on('pointerup', () => this.openSlotPicker(i));
    }
  }

  // ---- 卡片网格 ----------------------------------------------------------

  private renderGrid(): void {
    this.animator.removeKind('card');
    this.gridRoot?.destroy(true);
    this.gridRoot = this.scene.add.container(0, 0).setDepth(20);
    this.cardRects.clear();
    this.gridMissingArt = false;
    const items = this.currentPageTreasures();
    items.forEach((t, index) => this.buildCard(t, index));
    if (items.length === 0) this.buildEmptyState();
  }

  private buildEmptyState(): void {
    const root = this.gridRoot;
    if (!root) return;
    let title = '尚未收录任何宝物';
    let hint = '击败对应劫难的妖王，有机会获得宝物；旧版珍藏不计入收录进度。';
    if (this.catalog.length === 0) {
      title = '宝物目录尚未就绪';
      hint = '典籍仍在整理中，请稍后再来翻阅。';
    } else if (this.filter === 'owned' && this.rarityFilter !== null) {
      title = '此稀有度下尚未收录宝物';
      hint = '切换筛选条件，或通关对应劫难获取宝物。';
    } else if (this.filter === 'owned') {
      title = '尚未收录任何宝物';
      hint = '击败对应劫难的妖王，有机会获得宝物；旧版珍藏不计入收录进度。';
    } else if (this.filter === 'missing') {
      title = '符合条件的宝物均已收录';
      hint = '可切换「全部」回顾已收录与旧版珍藏。';
    } else if (this.rarityFilter !== null) {
      title = '此稀有度暂无符合条件的宝物';
      hint = '切换稀有度或收集筛选后再看看。';
    }
    root.add(
      this.scene.add
        .text(640, 418, title, {
          fontFamily: FONTS.title,
          fontSize: '22px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0.5),
    );
    root.add(
      this.scene.add
        .text(640, 456, hint, {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: CSS.mist,
        })
        .setOrigin(0.5)
        .setAlpha(0.85),
    );
  }

  private buildCard(t: TreasureDef, index: number): void {
    const root = this.gridRoot;
    if (!root) return;
    const rect = treasureCardRect(index);
    this.cardRects.set(t.id, rect);
    const cx = rect.x;
    const top = rect.y - CARD_H / 2;
    const left = cx - CARD_W / 2;
    const right = cx + CARD_W / 2;
    const rarity = TREASURE_RARITY_META[t.rarity] ?? TREASURE_RARITY_META.common;
    const owned = this.ownedSet.has(t.id);
    const legacy = t.legacy === true;
    const slot = slotOfTreasure(this.loadout, t.id);
    const rarityCss = rarityColor(t.rarity);

    const panel = this.scene.add.graphics();
    drawPanel(panel, {
      x: left,
      y: top,
      width: CARD_W,
      height: CARD_H,
      fill: owned ? COLORS.ink : 0x081522,
      fillAlpha: 0.96,
      border: rarity.colorHex,
      borderAlpha: owned ? 0.95 : 0.5,
      borderWidth: owned ? 2.2 : 1.6,
      radius: 14,
      corners: false,
      shadow: true,
      shadowAlpha: 0.28,
      innerBorder: true,
      innerBorderAlpha: owned ? 0.26 : 0.16,
    });
    root.add(panel);

    // 稀有度柔光 + 序列帧 / 占位
    const artCx = cx;
    const artCy = top + 64;
    const artSize = 104;
    const glow = this.scene.add.graphics();
    glow.fillStyle(rarity.colorHex, owned ? 0.12 : 0.06);
    glow.fillCircle(artCx, artCy, 52);
    root.add(glow);

    const anim = assetLookup.treasureAnimation(t.id);
    const key = treasureTextureKey(t.id);
    if (anim && this.scene.textures.exists(key)) {
      const frameW = Math.max(1, anim.frameWidth);
      const sprite = this.scene.add.sprite(artCx, artCy, key, 0);
      sprite.setScale(artSize / frameW);
      if (!owned) {
        sprite.setTint(0x59677a);
        sprite.setAlpha(0.82);
      }
      root.add(sprite);
      if (!this.reducedMotion && treasureFrameCount(this.scene, t.id) > 1) {
        this.animator.add({
          kind: 'card',
          id: t.id,
          sprite,
          frames: treasureFrameCount(this.scene, t.id),
          fps: Math.max(1, anim.fps || 9),
          loop: anim.loop !== false,
        });
      } else {
        sprite.setFrame(0);
      }
    } else {
      root.add(createTreasureEmblem(this.scene, artCx, artCy, artSize, t, { dim: !owned }));
      this.gridMissingArt = true;
    }

    // 状态徽标（左上）：已携带 · 槽 N / 已收录 / 未获得
    if (slot !== null) {
      addPill(
        this.scene,
        root,
        left + 8,
        top + 20,
        `已携带·槽${slot + 1}`,
        {
          fill: 0xc41e3a,
          fillAlpha: 0.96,
          border: COLORS.goldBright,
          borderAlpha: 0.9,
          textColor: '#fff2d2',
          fontSize: '10.5px',
          height: CARD_BADGE_HEIGHT,
          paddingX: 6,
        },
        'left',
      );
    } else if (owned) {
      addPill(
        this.scene,
        root,
        left + 8,
        top + 20,
        '已收录',
        {
          fill: 0x1d4a44,
          fillAlpha: 0.95,
          border: 0x55b99f,
          borderAlpha: 0.8,
          textColor: '#d6f5ea',
          fontSize: '10.5px',
          height: CARD_BADGE_HEIGHT,
          paddingX: 6,
        },
        'left',
      );
    } else {
      addPill(
        this.scene,
        root,
        left + 8,
        top + 20,
        '未获得',
        {
          fill: 0x16283a,
          fillAlpha: 0.95,
          border: 0x65788f,
          borderAlpha: 0.8,
          textColor: '#c2d2e6',
          fontSize: '10.5px',
          height: CARD_BADGE_HEIGHT,
          paddingX: 6,
        },
        'left',
      );
    }
    if (legacy) {
      addPill(
        this.scene,
        root,
        right - 8,
        top + 20,
        '旧版珍藏',
        {
          fill: 0x3a2a12,
          fillAlpha: 0.96,
          border: COLORS.gold,
          borderAlpha: 0.9,
          textColor: '#ffe9b8',
          fontSize: '10.5px',
          height: CARD_BADGE_HEIGHT,
          paddingX: 6,
        },
        'right',
      );
    }

    // 名称
    const nameSize = Array.from(t.name).length >= 8 ? 14 : 16;
    root.add(
      this.scene.add
        .text(cx, top + 127, t.name, {
          fontFamily: FONTS.body,
          fontSize: `${nameSize}px`,
          fontStyle: 'bold',
          color: owned ? CSS.cream : '#c9d3df',
        })
        .setOrigin(0.5)
        .setShadow(0, 1, 'rgba(0,0,0,0.55)', 3),
    );

    // 稀有度标签 + ★（+ 旧版珍藏文字）——颜色之外还有中文标签与星级
    const rarityParts: { text: string; style: Phaser.Types.GameObjects.Text.TextStyle; gapAfter?: number }[] = [
      {
        text: `${rarity.label} ${'★'.repeat(starsForRarity(t.rarity))}`,
        style: {
          fontFamily: FONTS.title,
          fontSize: '13px',
          fontStyle: 'bold',
          color: rarityCss,
        },
        gapAfter: 2,
      },
    ];
    if (legacy) {
      rarityParts.push({
        text: '· 旧版珍藏',
        style: {
          fontFamily: FONTS.body,
          fontSize: '11px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        },
      });
    }
    this.addCenteredParts(root, cx, top + 146, rarityParts);

    // 攻 / 防 / 血属性（formatTreasureStats）
    const statLines = wrapTextByWidth(treasureStatsText(t.stats), 242, {
      fontFamily: FONTS.body,
      fontSize: 10.5,
    });
    root.add(
      this.scene.add
        .text(cx, top + 158, statLines.join('\n'), {
          fontFamily: FONTS.body,
          fontSize: '10.5px',
          color: owned ? '#e3d3b3' : '#a9b6c6',
          align: 'center',
          lineSpacing: 2,
        })
        .setOrigin(0.5, 0),
    );

    // 交互：整卡可点（≥44px），不依赖拖拽
    const hover = this.scene.add.graphics();
    root.add(hover);
    const zone = this.scene.add.zone(cx, rect.y, CARD_W, CARD_H).setOrigin(0.5);
    root.add(zone);
    zone.setInteractive({ useHandCursor: true });
    zone.on('pointerover', () => {
      hover.lineStyle(2, 0xffe6a6, 0.9);
      hover.strokeRoundedRect(left + 3, top + 3, CARD_W - 6, CARD_H - 6, 12);
    });
    zone.on('pointerout', () => hover.clear());
    zone.on('pointerup', () => this.openDetailById(t.id));
  }

  private addCenteredParts(
    parent: Phaser.GameObjects.Container,
    cx: number,
    y: number,
    parts: { text: string; style: Phaser.Types.GameObjects.Text.TextStyle; gapAfter?: number }[],
  ): void {
    const objects = parts.map((part) => this.scene.add.text(0, y, part.text, part.style).setOrigin(0, 0.5));
    const total =
      objects.reduce((sum, obj) => sum + obj.width, 0) +
      parts.reduce((sum, part) => sum + (part.gapAfter ?? 0), 0);
    let x = cx - total / 2;
    objects.forEach((obj, index) => {
      obj.setX(x);
      x += obj.width + (parts[index]?.gapAfter ?? 0);
      parent.add(obj);
    });
  }

  // ---- 序列帧加载调度 ----------------------------------------------------

  private currentNeededTreasureIds(): Set<string> {
    const ids = new Set<string>();
    for (const t of this.currentPageTreasures()) ids.add(t.id);
    if (this.detailTreasure) ids.add(this.detailTreasure.id);
    return ids;
  }

  private ensureTreasureArt(): void {
    if (this.destroyed) return;
    const needed = this.currentNeededTreasureIds();
    this.sheetManager.destroyExcept(needed);
    const missing = this.sheetManager.missing([...needed]);
    if (missing.length === 0) return;
    this.artDirty = true;
    if (this.artLoading) return;
    void this.runArtLoop();
  }

  private async runArtLoop(): Promise<void> {
    this.artLoading = true;
    try {
      while (this.artDirty && !this.destroyed) {
        this.artDirty = false;
        const needed = [...this.currentNeededTreasureIds()];
        await this.sheetManager.load(needed);
        if (this.destroyed) {
          this.sheetManager.destroyAll();
          break;
        }
        this.sheetManager.destroyExcept(this.currentNeededTreasureIds());
        this.refreshMissingArt();
      }
    } finally {
      this.artLoading = false;
    }
  }

  /** 序列帧到位后，仅重建仍在占位的卡片/详情立绘（保留滚动位置）。 */
  private refreshMissingArt(): void {
    if (this.gridMissingArt) this.renderGrid();
    if (this.detailMissingArt && this.detailTreasure) {
      const keep = this.detailTreasure;
      const scroll = this.detailScroll;
      this.destroyDetailRoot();
      this.detailTreasure = keep;
      this.buildDetail();
      this.applyDetailScroll(scroll);
    }
    this.emitChange();
  }

  // ---- 详情弹层 ----------------------------------------------------------

  private openDetailById(id: string): void {
    if (this.destroyed) return;
    const t = this.catalogById.get(id);
    if (!t) return;
    this.closeSlotPickerInternal();
    this.destroyDetailRoot();
    this.detailTreasure = t;
    this.detailScroll = 0;
    this.detailMissingArt = false;
    this.buildDetail();
    this.ensureTreasureArt();
    this.emitChange();
  }

  private closeDetail(): void {
    if (!this.detailRoot) return;
    this.destroyDetailRoot();
    this.ensureTreasureArt();
    this.emitChange();
  }

  private destroyDetailRoot(): void {
    this.animator.removeKind('detail');
    if (this.detailRoot) this.detailRoot.destroy(true);
    this.detailMask?.destroy();
    this.detailMask = null;
    this.detailRoot = null;
    this.detailContent = null;
    this.detailScrollbar = null;
    this.detailFooter = null;
    this.detailCloseButton = null;
    this.detailToggleButton = null;
    this.detailTreasure = null;
    this.detailScroll = 0;
    this.detailContentHeight = 0;
    this.detailFrameCount = 0;
    this.detailMissingArt = false;
    this.detailDrag = null;
  }

  private navigateDetail(direction: number): void {
    const list = this.filtered;
    if (list.length === 0) return;
    const current = this.detailTreasure;
    const index = current ? list.findIndex((t) => t.id === current.id) : -1;
    const nextIndex = Phaser.Math.Clamp(index + direction, 0, list.length - 1);
    if (index >= 0 && nextIndex === index) return;
    const target = list[nextIndex];
    if (!target) return;
    const nextPage = Math.floor(nextIndex / TREASURE_CODEX_PAGE_SIZE) + 1;
    if (nextPage !== this.page) {
      this.page = nextPage;
      this.renderGrid();
      this.updatePagination();
    }
    this.openDetailById(target.id);
  }

  private isInDetailPanel(x: number, y: number): boolean {
    return (
      x >= TREASURE_DETAIL_PANEL.x &&
      x <= TREASURE_DETAIL_PANEL.x + TREASURE_DETAIL_PANEL.width &&
      y >= TREASURE_DETAIL_PANEL.y &&
      y <= TREASURE_DETAIL_PANEL.y + TREASURE_DETAIL_PANEL.height
    );
  }

  private isInDetailViewport(x: number, y: number): boolean {
    return (
      x >= DETAIL_MASK.x &&
      x <= DETAIL_MASK.x + DETAIL_MASK.width &&
      y >= DETAIL_MASK.y &&
      y <= DETAIL_MASK.y + DETAIL_MASK.height
    );
  }

  private detailHintInfo(t: TreasureDef): { text: string; color: string } {
    const owned = this.ownedSet.has(t.id);
    const slot = slotOfTreasure(this.loadout, t.id);
    if (owned) {
      if (slot !== null) {
        return { text: `正在携带 · 第 ${slot + 1} 槽（三槽合计每项封顶 +20%）`, color: CSS.goldPale };
      }
      if (this.loadout.every((value) => value !== null)) {
        return { text: '三槽已满：点「携带」将替换第 3 槽', color: CSS.goldPale };
      }
      return { text: '携带后开战全队生效（最多携带 3 件）', color: CSS.mist };
    }
    if (t.legacy) {
      return { text: '旧版珍藏，已停止掉落，仅旧记录保留', color: '#e8c98a' };
    }
    if (isDroppableTreasure(t)) {
      const difficulties = eligibleDifficultiesFor(t).join(' / ');
      return {
        text: `获取：第 ${t.drop.levels.join('、')} 难 · ${t.drop.enemyIds.join(' / ')} 掉落（${difficulties || '—'}）`,
        color: CSS.goldPale,
      };
    }
    return { text: '暂未开放获取', color: CSS.mist };
  }

  private buildDetail(): void {
    const t = this.detailTreasure;
    if (!t) return;
    const scene = this.scene;
    const rarity = TREASURE_RARITY_META[t.rarity] ?? TREASURE_RARITY_META.common;
    const rarityCss = rarityColor(t.rarity);
    const owned = this.ownedSet.has(t.id);
    const legacy = t.legacy === true;
    const droppable = isDroppableTreasure(t);
    const slot = slotOfTreasure(this.loadout, t.id);
    this.detailMissingArt = false;

    const root = scene.add.container(0, 0).setDepth(200);
    const scrim = scene.add.graphics();
    scrim.fillStyle(COLORS.inkDeep, 0.86);
    scrim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(scrim);
    const blockZone = scene.add.zone(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT).setOrigin(0.5);
    blockZone.setInteractive();
    blockZone.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (this.detailRoot !== root) return;
      if (!this.isInDetailPanel(pointer.x, pointer.y)) this.closeDetail();
    });
    root.add(blockZone);
    const panelG = scene.add.graphics();
    drawPanel(panelG, {
      x: TREASURE_DETAIL_PANEL.x,
      y: TREASURE_DETAIL_PANEL.y,
      width: TREASURE_DETAIL_PANEL.width,
      height: TREASURE_DETAIL_PANEL.height,
      fill: COLORS.ink,
      fillAlpha: 0.98,
      radius: 20,
      corners: true,
      cornerLength: 26,
    });
    root.add(panelG);

    // ---- 左列：大动态立绘 + 名称/别名/稀有度/状态/标识 + 携带按钮 ----
    const frameG = scene.add.graphics();
    frameG.fillStyle(rarity.colorHex, 0.07);
    frameG.fillCircle(DETAIL_CX, DETAIL_PORTRAIT_CY, 142);
    frameG.fillStyle(rarity.colorHex, 0.06);
    frameG.fillCircle(DETAIL_CX, DETAIL_PORTRAIT_CY, 128);
    drawPanel(frameG, {
      x: DETAIL_CX - 136,
      y: DETAIL_PORTRAIT_CY - 136,
      width: 272,
      height: 272,
      fill: COLORS.inkDeep,
      fillAlpha: 0.94,
      border: rarity.colorHex,
      borderAlpha: 0.92,
      borderWidth: 2,
      radius: 16,
      corners: true,
      cornerLength: 16,
      shadow: true,
      shadowAlpha: 0.3,
      innerBorder: true,
      innerBorderAlpha: 0.3,
    });
    root.add(frameG);

    const anim = assetLookup.treasureAnimation(t.id);
    const key = treasureTextureKey(t.id);
    if (anim && scene.textures.exists(key)) {
      const frameW = Math.max(1, anim.frameWidth);
      const sprite = scene.add.sprite(DETAIL_CX, DETAIL_PORTRAIT_CY, key, 0);
      sprite.setScale(DETAIL_PORTRAIT_SIZE / frameW);
      if (!owned) {
        sprite.setTint(0x59677a);
        sprite.setAlpha(0.84);
      }
      root.add(sprite);
      this.detailFrameCount = treasureFrameCount(scene, t.id);
      if (!this.reducedMotion && this.detailFrameCount > 1) {
        this.animator.add({
          kind: 'detail',
          id: t.id,
          sprite,
          frames: this.detailFrameCount,
          fps: Math.max(1, anim.fps || 9),
          loop: anim.loop !== false,
        });
      } else {
        sprite.setFrame(0);
      }
    } else {
      root.add(createTreasureEmblem(scene, DETAIL_CX, DETAIL_PORTRAIT_CY, DETAIL_PORTRAIT_SIZE, t, { dim: !owned }));
      this.detailMissingArt = true;
      this.detailFrameCount = anim ? anim.frames : 0;
    }

    let ly = 342;
    const nameSize = Array.from(t.name).length >= 8 ? 22 : 25;
    const nameLines = wrapTextByWidth(t.name, 286, { fontFamily: FONTS.title, fontSize: nameSize });
    const nameText = scene.add
      .text(DETAIL_CX, ly, nameLines.join('\n'), {
        fontFamily: FONTS.title,
        fontSize: `${nameSize}px`,
        fontStyle: 'bold',
        color: CSS.goldPale,
        align: 'center',
        lineSpacing: 4,
      })
      .setOrigin(0.5, 0)
      .setShadow(0, 2, 'rgba(0,0,0,0.6)', 5);
    root.add(nameText);
    ly += nameText.height + 3;

    if (Array.isArray(t.aliases) && t.aliases.length > 0) {
      const aliasLines = wrapTextByWidth(`别名 · ${t.aliases.join(' / ')}`, 286, {
        fontFamily: FONTS.body,
        fontSize: 12,
      });
      const shown = aliasLines.slice(0, 3);
      if (aliasLines.length > 3) shown[2] = `${shown[2] ?? ''}…`;
      const aliasText = scene.add
        .text(DETAIL_CX, ly, shown.join('\n'), {
          fontFamily: FONTS.body,
          fontSize: '12px',
          color: CSS.mist,
          align: 'center',
          lineSpacing: 4,
        })
        .setOrigin(0.5, 0);
      root.add(aliasText);
      ly += aliasText.height + 6;
    }

    const rarityParts: { text: string; style: Phaser.Types.GameObjects.Text.TextStyle; gapAfter?: number }[] = [
      {
        text: `${rarity.label} ${'★'.repeat(starsForRarity(t.rarity))}`,
        style: {
          fontFamily: FONTS.title,
          fontSize: '17px',
          fontStyle: 'bold',
          color: rarityCss,
        },
        gapAfter: 2,
      },
    ];
    if (legacy) {
      rarityParts.push({
        text: '· 旧版珍藏',
        style: {
          fontFamily: FONTS.body,
          fontSize: '13px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        },
      });
    }
    this.addCenteredParts(root, DETAIL_CX, ly + 11, rarityParts);
    ly += 24;

    const statusText = owned
      ? slot !== null
        ? `已收录 · 已携带（第 ${slot + 1} 槽）`
        : '已收录 · 未携带'
      : '未获得';
    root.add(
      scene.add
        .text(DETAIL_CX, ly + 9, statusText, {
          fontFamily: FONTS.body,
          fontSize: '13px',
          fontStyle: 'bold',
          color: owned ? (slot !== null ? CSS.goldBright : '#8be2bf') : CSS.mist,
        })
        .setOrigin(0.5, 0.5),
    );
    ly += 22;

    if (rarity.legendaryOnlyHell) {
      addPill(
        scene,
        root,
        DETAIL_CX,
        ly + 13,
        '地狱专属 · 极品',
        {
          fill: 0x7d1626,
          fillAlpha: 0.96,
          border: COLORS.goldBright,
          borderAlpha: 0.9,
          textColor: '#ffe9b8',
          fontSize: '12.5px',
          height: 26,
          paddingX: 14,
        },
        'center',
      );
      ly += 32;
    } else if (legacy) {
      addPill(
        scene,
        root,
        DETAIL_CX,
        ly + 13,
        '旧版珍藏',
        {
          fill: 0x3a2a12,
          fillAlpha: 0.96,
          border: COLORS.gold,
          borderAlpha: 0.9,
          textColor: '#ffe9b8',
          fontSize: '12.5px',
          height: 26,
          paddingX: 14,
        },
        'center',
      );
      ly += 32;
    }

    const toggleLabel = owned ? (slot !== null ? '卸下' : '携带') : '未获得 · 无法携带';
    this.detailToggleButton = createButton(scene, {
      x: DETAIL_CX,
      y: 590,
      width: 260,
      height: 46,
      label: toggleLabel,
      variant: owned && slot === null ? 'primary' : 'ghost',
      fontSize: 17,
      enabled: owned,
      parent: root,
      onClick: () => this.toggleDetailLoadout(),
    });

    const hint = this.detailHintInfo(t);
    const hintLines = wrapTextByWidth(hint.text, 256, { fontFamily: FONTS.body, fontSize: 11.5 });
    const shownHint = hintLines.slice(0, 2);
    if (hintLines.length > 2) shownHint[1] = `${shownHint[1] ?? ''}…`;
    root.add(
      scene.add
        .text(DETAIL_CX, 621, shownHint.join('\n'), {
          fontFamily: FONTS.body,
          fontSize: '11.5px',
          color: hint.color,
          align: 'center',
          lineSpacing: 3,
        })
        .setOrigin(0.5, 0),
    );

    this.detailCloseButton = createButton(scene, {
      x: 1122,
      y: 88,
      width: 100,
      height: 44,
      label: '关闭',
      variant: 'ghost',
      fontSize: 18,
      parent: root,
      onClick: () => this.closeDetail(),
    });

    // ---- 右列：可滚动完整考据信息 ----
    const content = scene.add.container(0, 0);
    root.add(content);
    this.detailContent = content;
    const X = DETAIL_CONTENT_X;
    const W = DETAIL_CONTENT_WIDTH;
    let y = DETAIL_CONTENT_TOP;
    let firstBlock = true;

    const addHeading = (label: string): void => {
      if (!firstBlock) y += 12;
      firstBlock = false;
      const text = scene.add.text(X, y, `◆ ${label}`, {
        fontFamily: FONTS.title,
        fontSize: '15px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      });
      content.add(text);
      y += text.height + 4;
      const line = scene.add.graphics();
      line.lineStyle(1, COLORS.gold, 0.32);
      line.beginPath();
      line.moveTo(X, y);
      line.lineTo(X + W, y);
      line.strokePath();
      content.add(line);
      y += 8;
    };
    const addParagraph = (
      value: string,
      options: { size?: number; color?: string; gap?: number; lineSpacing?: number } = {},
    ): void => {
      const text = (value ?? '').trim();
      if (!text) return;
      const size = options.size ?? 13;
      const lines = wrapTextByWidth(text, W, { fontFamily: FONTS.body, fontSize: size });
      const obj = scene.add.text(X, y, lines.join('\n'), {
        fontFamily: FONTS.body,
        fontSize: `${size}px`,
        color: options.color ?? CSS.cream,
        align: 'left',
        lineSpacing: options.lineSpacing ?? 5,
      });
      content.add(obj);
      y += obj.height + (options.gap ?? 6);
    };
    const addKV = (label: string, value: string, options: { valueColor?: string; size?: number } = {}): void => {
      const text = (value ?? '').trim();
      if (!text) return;
      const size = options.size ?? 13;
      const labelObj = scene.add.text(X, y, label, {
        fontFamily: FONTS.body,
        fontSize: `${size}px`,
        fontStyle: 'bold',
        color: CSS.goldPale,
      });
      content.add(labelObj);
      const valueWidth = Math.max(120, W - labelObj.width - 4);
      const lines = wrapTextByWidth(text, valueWidth, { fontFamily: FONTS.body, fontSize: size });
      const valueObj = scene.add.text(X + labelObj.width + 4, y, lines.join('\n'), {
        fontFamily: FONTS.body,
        fontSize: `${size}px`,
        color: options.valueColor ?? CSS.cream,
        align: 'left',
        lineSpacing: 5,
      });
      content.add(valueObj);
      y += Math.max(labelObj.height, valueObj.height) + 5;
    };
    const addQuote = (value: string): void => {
      const text = (value ?? '').trim();
      if (!text) return;
      const innerWidth = W - 24;
      const lines = wrapTextByWidth(text, innerWidth, { fontFamily: FONTS.body, fontSize: 13 });
      const obj = scene.add.text(X + 12, y + 9, lines.join('\n'), {
        fontFamily: FONTS.body,
        fontSize: '13px',
        color: '#ffe9c4',
        align: 'left',
        lineSpacing: 7,
      });
      const bg = scene.add.graphics();
      bg.fillStyle(COLORS.inkSoft, 0.75);
      bg.fillRoundedRect(X - 6, y, W + 12, obj.height + 18, 10);
      bg.lineStyle(1, COLORS.gold, 0.35);
      bg.strokeRoundedRect(X - 6, y, W + 12, obj.height + 18, 10);
      bg.fillStyle(rarity.colorHex, 0.9);
      bg.fillRoundedRect(X - 6, y + 8, 4, obj.height + 2, 2);
      content.add(bg);
      content.add(obj);
      y += obj.height + 18 + 10;
    };

    addHeading('收集与携带');
    addParagraph(
      `收集状态：${statusText}${legacy ? ' · 旧版珍藏' : ''}`,
      { size: 13, color: owned ? (slot !== null ? CSS.goldBright : CSS.cream) : CSS.mist },
    );
    addParagraph(
      `收录进度：已收录 ${this.collectibleOwned} / ${this.collectibleTotal} 件可掉落宝物；旧版珍藏（${this.legacyCount} 件）不计入分母，始终展示。`,
      { size: 11.5, color: CSS.mist, gap: 4 },
    );

    addHeading('属性（全队加成）');
    addKV('单件属性：', treasureStatsText(t.stats));
    addKV('三槽合计：', treasureStatsText(sumTreasureStats(this.loadout, this.catalog)));
    addParagraph('口径：单件每项上限 +8%，三槽合计每项封顶 +20%；开战作用于全队每人（在装备/被动之后结算），仅本场生效。', {
      size: 11.5,
      color: CSS.mist,
      gap: 4,
    });

    addHeading('主动效果');
    addParagraph(t.description, { size: 13.5, color: CSS.paperWarm, gap: 6 });
    const targetLabels = [effectTargetLabel(t.effect)];
    for (const extra of t.extraEffects ?? []) {
      const label = effectTargetLabel(extra);
      if (!targetLabels.includes(label)) targetLabels.push(label);
    }
    addKV('目标：', targetLabels.join(' / '));
    addKV('每场次数：', `${t.usesPerBattle} 次（答对生效；答错仍消耗次数且不生效）`);
    addKV('核心效果：', effectSummary(t.effect));
    (t.extraEffects ?? []).forEach((extra, index) => {
      const label = (t.extraEffects?.length ?? 0) > 1 ? `附加效果 ${index + 1}：` : '附加效果：';
      addKV(label, `${effectSummary(extra)}（${effectTargetLabel(extra)}）`);
    });

    addHeading('来源与考据');
    if (droppable) {
      addKV('掉落锚点：', treasureAnchorSummary(t));
      const difficulties = eligibleDifficultiesFor(t);
      addKV(
        '可出现难度：',
        `${difficulties.length > 0 ? difficulties.join(' / ') : '—'}${rarity.legendaryOnlyHell ? '（地狱专属 · 极品）' : ''}`,
      );
      const levels = Array.isArray(t.drop.levels) ? t.drop.levels : [];
      if (levels.length > 0) addKV('难号白名单：', `第 ${levels.join('、')} 难`);
      const enemies = Array.isArray(t.drop.enemyIds) ? t.drop.enemyIds : [];
      if (enemies.length > 0) addKV('妖怪白名单：', enemies.join(' / '));
      addKV('掉落规则：', `首通必掉；非首通按难度概率掉落，单场最多 1 件，已拥有不重复入库`);
    } else if (legacy) {
      addKV('掉落状态：', '旧版珍藏，已停止掉落，仅旧记录保留');
      addKV('可出现难度：', '不可掉落（旧版珍藏，不计入 17 件收集进度）');
      addKV('旧版说明：', '旧存档迁移时可继续获得；新档不再掉落，但仍可在本录中查看与携带。');
    } else {
      addKV('掉落状态：', '暂未开放获取');
      addKV('掉落锚点：', treasureAnchorSummary(t));
    }
    addKV('原持有者：', t.source.originalOwner);
    addKV('来历回目：', t.source.originChapter);
    addKV('遭遇回目：', t.source.encounterChapter);
    addKV('底本 / 版本：', t.source.edition);
    addKV('考据状态：', t.source.audit === 'approved' ? '已审核（原文摘录逐字校读）' : '待复核（暂不生效）');

    addHeading('原文摘录');
    addQuote(t.source.quote);
    addHeading('外观');
    addParagraph(t.source.appearance, { size: 13 });
    addHeading('原始功用');
    addParagraph(t.source.originalFunction, { size: 13 });
    addHeading('游戏机制 / 抽象');
    addParagraph(t.source.gameMechanism ?? t.description, { size: 13, gap: 8 });
    y += 14;
    this.detailContentHeight = Math.max(0, y - DETAIL_CONTENT_TOP);

    const maskG = scene.make.graphics({ x: 0, y: 0 }, false);
    maskG.fillStyle(0xffffff, 1);
    maskG.fillRect(DETAIL_MASK.x, DETAIL_MASK.y, DETAIL_MASK.width, DETAIL_MASK.height);
    content.setMask(maskG.createGeometryMask());
    this.detailMask = maskG;

    this.detailScrollbar = scene.add.graphics();
    root.add(this.detailScrollbar);
    this.detailFooter = scene.add
      .text(640, 648, '', {
        fontFamily: FONTS.body,
        fontSize: '11.5px',
        color: CSS.mist,
        align: 'center',
      })
      .setOrigin(0.5)
      .setAlpha(0.78);
    root.add(this.detailFooter);

    this.detailRoot = root;
    this.detailScroll = 0;
    this.detailDrag = null;
    this.applyDetailScroll(0);
  }

  private maxDetailScroll(): number {
    return Math.max(0, this.detailContentHeight - DETAIL_VIEW_HEIGHT);
  }

  private applyDetailScroll(next: number): void {
    if (!this.detailRoot) return;
    this.detailScroll = Phaser.Math.Clamp(next, 0, this.maxDetailScroll());
    if (this.detailContent) this.detailContent.y = -this.detailScroll;
    this.paintDetailScrollbar();
  }

  private paintDetailScrollbar(): void {
    const g = this.detailScrollbar;
    if (!g) return;
    g.clear();
    const max = this.maxDetailScroll();
    if (max <= 0) {
      this.detailFooter?.setText('← → 切换宝物 · Esc 关闭');
      return;
    }
    this.detailFooter?.setText('滚轮 / ↑ ↓ 阅读长文 · ← → 切换宝物 · Esc 关闭');
    g.fillStyle(0x10263a, 0.92);
    g.fillRoundedRect(DETAIL_SCROLLBAR_X, DETAIL_CONTENT_TOP, 6, DETAIL_VIEW_HEIGHT, 3);
    const trackInner = DETAIL_VIEW_HEIGHT - 4;
    const thumbHeight = Math.max(36, Math.round(trackInner * (DETAIL_VIEW_HEIGHT / this.detailContentHeight)));
    const ratio = max > 0 ? this.detailScroll / max : 0;
    const thumbY = DETAIL_CONTENT_TOP + 2 + Math.round((trackInner - thumbHeight) * ratio);
    g.fillStyle(COLORS.gold, 0.86);
    g.fillRoundedRect(DETAIL_SCROLLBAR_X, thumbY, 6, thumbHeight, 3);
  }

  /** 详情弹层内「携带 / 卸下」。 */
  private toggleDetailLoadout(): void {
    const t = this.detailTreasure;
    if (!t || !this.ownedSet.has(t.id)) return;
    const currentSlot = slotOfTreasure(this.loadout, t.id);
    if (currentSlot !== null) {
      this.applyLoadout(unequipTreasureSlot(this.loadout, currentSlot), `已卸下「${t.name}」`);
      return;
    }
    const result = equipTreasure(this.loadout, t.id);
    if (result.replacedId) {
      this.applyLoadout(
        result.loadout,
        `三槽已满：已将「${t.name}」放入第 ${result.slotIndex + 1} 槽（替换「${this.nameOf(result.replacedId)}」）`,
      );
    } else {
      this.applyLoadout(result.loadout, `已将「${t.name}」放入第 ${result.slotIndex + 1} 槽`);
    }
  }

  // ---- 槽位选择弹层 ------------------------------------------------------

  private openSlotPicker(slotIndex: number): void {
    if (this.destroyed) return;
    this.closeSlotPickerInternal();
    this.pickerSlot = Phaser.Math.Clamp(slotIndex, 0, TREASURE_LOADOUT_SLOTS - 1);
    const scene = this.scene;
    const slot = this.pickerSlot;
    const loadout = this.loadout;
    const currentId = loadout[slot] ?? null;
    const root = scene.add.container(0, 0).setDepth(220);
    const scrim = scene.add.graphics();
    scrim.fillStyle(COLORS.inkDeep, 0.84);
    scrim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(scrim);
    const blockZone = scene.add.zone(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT).setOrigin(0.5);
    blockZone.setInteractive();
    blockZone.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (this.pickerRoot !== root) return;
      const inside =
        pointer.x >= PICKER_PANEL.x &&
        pointer.x <= PICKER_PANEL.x + PICKER_PANEL.width &&
        pointer.y >= PICKER_PANEL.y &&
        pointer.y <= PICKER_PANEL.y + PICKER_PANEL.height;
      if (!inside) this.closeSlotPicker();
    });
    root.add(blockZone);
    const panelG = scene.add.graphics();
    drawPanel(panelG, {
      x: PICKER_PANEL.x,
      y: PICKER_PANEL.y,
      width: PICKER_PANEL.width,
      height: PICKER_PANEL.height,
      fill: COLORS.ink,
      fillAlpha: 0.98,
      radius: 18,
      corners: true,
      cornerLength: 22,
    });
    root.add(panelG);

    root.add(
      scene.add
        .text(270, 104, `选择携带宝物 · 第 ${slot + 1} 槽`, {
          fontFamily: FONTS.title,
          fontSize: '20px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0, 0.5),
    );
    root.add(
      scene.add
        .text(270, 128, '点击已收录宝物放入或替换此槽；已携带的宝物将交换槽位，不可重复携带。', {
          fontFamily: FONTS.body,
          fontSize: '11.5px',
          color: CSS.mist,
        })
        .setOrigin(0, 0),
    );
    createButton(scene, {
      x: 986,
      y: 104,
      width: 80,
      height: 40,
      label: '关闭',
      variant: 'ghost',
      fontSize: 16,
      parent: root,
      onClick: () => this.closeSlotPicker(),
    });

    const ownedList = this.catalog.filter((t) => this.ownedSet.has(t.id)).slice(0, PICKER_MAX_OPTIONS);
    this.pickerOptionRects = [];
    if (ownedList.length === 0) {
      root.add(
        scene.add
          .text(640, 330, '尚未收录任何宝物', {
            fontFamily: FONTS.title,
            fontSize: '20px',
            fontStyle: 'bold',
            color: CSS.goldPale,
          })
          .setOrigin(0.5),
      );
      root.add(
        scene.add
          .text(640, 366, '击败对应劫难的妖王，有机会获得宝物；旧版珍藏不计入收录进度。', {
            fontFamily: FONTS.body,
            fontSize: '13px',
            color: CSS.mist,
          })
          .setOrigin(0.5),
      );
    } else {
      ownedList.forEach((t, index) => {
        const col = index % 3;
        const row = Math.floor(index / 3);
        const rect: Rect = {
          x: PICKER_COL_XS[col] ?? PICKER_COL_XS[0]!,
          y: PICKER_ROW_CENTERS[row] ?? PICKER_ROW_CENTERS[PICKER_ROW_CENTERS.length - 1]!,
          width: PICKER_OPTION_W,
          height: PICKER_OPTION_H,
        };
        const left = rect.x - rect.width / 2;
        const top = rect.y - rect.height / 2;
        const rarity = TREASURE_RARITY_META[t.rarity] ?? TREASURE_RARITY_META.common;
        const carriedSlot = slotOfTreasure(loadout, t.id);
        const isCurrentSlot = carriedSlot === slot;
        const g = scene.add.graphics();
        drawPanel(g, {
          x: left,
          y: top,
          width: rect.width,
          height: rect.height,
          fill: isCurrentSlot ? 0x2b2616 : COLORS.inkSoft,
          fillAlpha: 0.94,
          border: isCurrentSlot ? COLORS.goldBright : carriedSlot !== null ? 0x55b99f : rarity.colorHex,
          borderAlpha: 0.9,
          borderWidth: 1.8,
          radius: 12,
          corners: false,
          shadow: false,
          innerBorder: false,
        });
        g.fillStyle(rarity.colorHex, 0.95);
        g.fillRoundedRect(left + 5, top + 8, 4, rect.height - 16, 2);
        root.add(g);
        root.add(
          scene.add
            .text(left + 18, rect.y - 11, t.name, {
              fontFamily: FONTS.body,
              fontSize: '15px',
              fontStyle: 'bold',
              color: isCurrentSlot ? CSS.goldBright : CSS.cream,
            })
            .setOrigin(0, 0.5),
        );
        const rarityTxt = scene.add
          .text(left + 18, rect.y + 11, `${rarity.label} ${'★'.repeat(starsForRarity(t.rarity))}`, {
            fontFamily: FONTS.title,
            fontSize: '11px',
            fontStyle: 'bold',
            color: rarity.color,
          })
          .setOrigin(0, 0.5);
        root.add(rarityTxt);
        const statusLabel = isCurrentSlot
          ? '当前槽'
          : carriedSlot !== null
            ? `已携带 · 第 ${carriedSlot + 1} 槽`
            : '未携带';
        root.add(
          scene.add
            .text(left + 18 + rarityTxt.width + 10, rect.y + 11, statusLabel, {
              fontFamily: FONTS.body,
              fontSize: '11px',
              fontStyle: 'bold',
              color: isCurrentSlot ? CSS.goldBright : carriedSlot !== null ? '#8be2bf' : CSS.mist,
            })
            .setOrigin(0, 0.5),
        );
        const hover = scene.add.graphics();
        root.add(hover);
        const zone = scene.add.zone(rect.x, rect.y, rect.width, rect.height).setOrigin(0.5);
        root.add(zone);
        zone.setInteractive({ useHandCursor: true });
        zone.on('pointerover', () => {
          hover.lineStyle(2, 0xffe6a6, 0.95);
          hover.strokeRoundedRect(left + 2, top + 2, rect.width - 4, rect.height - 4, 11);
        });
        zone.on('pointerout', () => hover.clear());
        zone.on('pointerup', () => this.pickSlotOption(t.id));
        this.pickerOptionRects.push({
          key: `treasure-slot-option-${t.id}`,
          rect,
          label: t.name,
          enabled: true,
        });
      });
    }

    const occupied = currentId !== null;
    this.pickerUnequipButton = createButton(scene, {
      x: 390,
      y: 610,
      width: 220,
      height: 44,
      label: occupied ? '卸下当前槽' : '当前槽为空',
      variant: 'ghost',
      fontSize: 16,
      enabled: occupied,
      parent: root,
      onClick: () => this.unequipPickerSlot(),
    });
    this.pickerCloseButton = createButton(scene, {
      x: 900,
      y: 610,
      width: 200,
      height: 44,
      label: '关闭',
      variant: 'ghost',
      fontSize: 16,
      parent: root,
      onClick: () => this.closeSlotPicker(),
    });

    this.pickerRoot = root;
    this.emitChange();
  }

  private closeSlotPicker(): void {
    if (!this.pickerRoot) return;
    this.closeSlotPickerInternal();
    this.emitChange();
  }

  private closeSlotPickerInternal(): void {
    if (this.pickerRoot) this.pickerRoot.destroy(true);
    this.pickerRoot = null;
    this.pickerSlot = null;
    this.pickerOptionRects = [];
    this.pickerUnequipButton = null;
    this.pickerCloseButton = null;
  }

  private destroyPickerInternal(): void {
    this.closeSlotPickerInternal();
  }

  private pickSlotOption(id: string): void {
    const slot = this.pickerSlot;
    if (slot === null) return;
    const t = this.catalogById.get(id);
    if (!t || !this.ownedSet.has(id)) return;
    const current = this.loadout;
    if (current[slot] === id) {
      this.closeSlotPicker();
      return;
    }
    const fromSlot = slotOfTreasure(current, id);
    const replacedId = current[slot] ?? null;
    const next = pickTreasureForSlot(current, id, slot);
    this.closeSlotPickerInternal();
    let message: string;
    if (fromSlot !== null) {
      message = `已交换「${t.name}」至第 ${slot + 1} 槽`;
    } else if (replacedId) {
      message = `已将「${t.name}」放入第 ${slot + 1} 槽（替换「${this.nameOf(replacedId)}」）`;
    } else {
      message = `已将「${t.name}」放入第 ${slot + 1} 槽`;
    }
    this.applyLoadout(next, message);
  }

  private unequipPickerSlot(): void {
    const slot = this.pickerSlot;
    if (slot === null) return;
    const currentId = this.loadout[slot] ?? null;
    if (!currentId) return;
    const name = this.nameOf(currentId);
    this.closeSlotPickerInternal();
    this.applyLoadout(unequipTreasureSlot(this.loadout, slot), `已卸下「${name}」`);
  }

  // ---- 写档与反馈 --------------------------------------------------------

  private applyLoadout(next: TreasureLoadout, feedback: string): void {
    if (this.destroyed) return;
    const result = this.persistLoadout(next);
    this.save = result.save;
    this.refreshOwned();
    this.recomputePagination();
    this.renderSlots();
    this.renderGrid();
    this.updatePagination();
    if (this.detailRoot && this.detailTreasure) {
      const keep = this.detailTreasure;
      const scroll = this.detailScroll;
      this.destroyDetailRoot();
      this.detailTreasure = keep;
      this.buildDetail();
      this.applyDetailScroll(scroll);
    }
    this.ensureTreasureArt();
    this.setFeedback(result.persisted ? feedback : '本地存储不可用，携带变更可能无法保留', !result.persisted);
    this.emitChange();
  }

  private setFeedback(message: string, isWarning: boolean): void {
    this.feedbackTimer?.remove(false);
    this.feedbackTimer = null;
    const text = this.hintText;
    if (!text) return;
    text.setText(message).setColor(isWarning ? CSS.dangerSoft : CSS.goldPale).setAlpha(0.96);
    this.feedbackTimer = this.scene.time.delayedCall(PAGE_FEEDBACK_MS, () => {
      this.feedbackTimer = null;
      if (this.destroyed || !this.hintText) return;
      this.hintText.setText(PAGE_HINT).setColor(CSS.mist).setAlpha(0.74);
    });
  }

  // ---- 输入绑定 ----------------------------------------------------------

  private bindInput(): void {
    this.scene.input.on('wheel', this.handleWheel);
    this.scene.input.on('pointerdown', this.handlePointerDown);
    this.scene.input.on('pointermove', this.handlePointerMove);
    this.scene.input.on('pointerup', this.handlePointerUp);
    this.scene.input.on('pointerupoutside', this.handlePointerUp);
  }

  private unbindInput(): void {
    this.scene.input.off('wheel', this.handleWheel);
    this.scene.input.off('pointerdown', this.handlePointerDown);
    this.scene.input.off('pointermove', this.handlePointerMove);
    this.scene.input.off('pointerup', this.handlePointerUp);
    this.scene.input.off('pointerupoutside', this.handlePointerUp);
  }

  // ---- 调试快照 ----------------------------------------------------------

  getDebug(): TreasureCodexPanelDebug {
    const pageItems = this.currentPageTreasures();
    const cards: DebugTreasureCard[] = pageItems.map((t) => ({
      id: t.id,
      name: t.name,
      rarity: t.rarity,
      stars: starsForRarity(t.rarity),
      owned: this.ownedSet.has(t.id),
      legacy: t.legacy === true,
      droppable: isDroppableTreasure(t),
      equippedSlot: slotOfTreasure(this.loadout, t.id),
      animated: this.animator.has('card', t.id),
      currentFrame: this.animator.frame('card', t.id) ?? 0,
      rect: this.cardRects.get(t.id) ?? { x: 0, y: 0, width: 0, height: 0 },
    }));

    let detail: DebugTreasureDetail | null = null;
    if (this.detailTreasure) {
      const t = this.detailTreasure;
      detail = {
        id: t.id,
        name: t.name,
        rarity: t.rarity,
        stars: starsForRarity(t.rarity),
        owned: this.ownedSet.has(t.id),
        legacy: t.legacy === true,
        droppable: isDroppableTreasure(t),
        animated: this.animator.has('detail', t.id),
        currentFrame: this.animator.frame('detail', t.id) ?? 0,
        frameCount: this.detailFrameCount,
        panelRect: { ...TREASURE_DETAIL_PANEL_RECT },
        loadoutEnabled: this.ownedSet.has(t.id),
      };
    }

    const buttons: Record<string, DebugButton> = {};
    for (const entry of this.collectButtons) {
      buttons[entry.key] = { ...entry.handle.rect, enabled: true };
    }
    for (const entry of this.rarityButtons) {
      buttons[entry.key] = { ...entry.handle.rect, enabled: true };
    }
    if (this.prevButton) buttons['treasure-prev'] = { ...this.prevButton.rect, enabled: this.page > 1 };
    if (this.nextButton) buttons['treasure-next'] = { ...this.nextButton.rect, enabled: this.page < this.totalPages };
    this.slotRects.forEach((rect, index) => {
      buttons[`treasure-slot-${index}`] = {
        ...rect,
        label: this.slotLabels[index] ?? `槽 ${index + 1}`,
        enabled: true,
      };
    });
    if (this.detailCloseButton) buttons['treasure-detail-close'] = { ...this.detailCloseButton.rect, enabled: true };
    if (this.detailToggleButton) buttons['treasure-loadout-toggle'] = { ...this.detailToggleButton.rect };
    for (const option of this.pickerOptionRects) {
      buttons[option.key] = { ...option.rect, label: option.label, enabled: option.enabled };
    }
    if (this.pickerUnequipButton) buttons['treasure-slot-unequip'] = { ...this.pickerUnequipButton.rect };
    if (this.pickerCloseButton) buttons['treasure-slot-picker-close'] = { ...this.pickerCloseButton.rect };

    return {
      treasures: {
        filter: this.filter,
        rarityFilter: this.rarityFilter,
        page: this.page,
        totalPages: this.totalPages,
        pageSize: TREASURE_CODEX_PAGE_SIZE,
        ownedCount: this.ownedCount,
        collectibleTotal: this.collectibleTotal,
        catalogTotal: this.catalogTotal,
        legacyCount: this.legacyCount,
        loadout: [...this.loadout],
        cards,
        detail,
        slotRects: this.slotRects.map((rect) => ({ ...rect })),
        animatedCount: this.animator.count(),
      },
      buttons,
    };
  }
}

/** 供场景/其他 UI 复用的属性合计文本（训练页等处使用同一口径）。 */
export function treasureLoadoutStatsText(loadout: readonly (string | null)[]): string {
  return treasureStatsText(sumTreasureStats(loadout));
}
