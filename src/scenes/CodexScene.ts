import Phaser from 'phaser';
import { patchDebug, resetDebugScene } from '../app/debug';
import type {
  DebugButton,
  DebugCodexCard,
  DebugCodexDetail,
  DebugTreasureCodex,
  Rect,
} from '../app/debug';
import { runtime } from '../app/runtime';
import type { CodexData } from '../app/sceneData';
import { GAME_HEIGHT, GAME_WIDTH, MAP_GROUPS, TOTAL_LEVELS, TREASURES_CONFIG } from '../config/gameConfig';
import type { TreasureDef } from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import {
  createInitialSaveV4,
  getClearedDifficultiesV4,
  getLitCountV4,
  isLevelClearedV4,
  normalizeSaveV4,
} from '../domain/rpg/progress';
import type { SaveDataV4 } from '../domain/rpg/progress';
import { assetLookup, portraitUrlsForNames, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback, loadOptionalTexture } from '../services/assetLoader';
import type { AssetEntry } from '../services/assetLoader';
import { getLevelCast, getLevelExtraCast } from '../services/levelCast';
import { audio } from '../services/audio';
import { getSystemPrefersReducedMotion, loadFxSettings, resolveReducedMotion } from '../services/fxSettings';
import {
  createButton,
  createScreenFrame,
  drawDivider,
  drawPanel,
} from '../ui/components';
import type { ButtonHandle } from '../ui/components';
import { spaced, wrapTextByWidth } from '../ui/text';
import { COLORS, CSS, FONTS } from '../ui/theme';
import { TreasureCodexPanel, sanitizeTreasureCatalog } from '../ui/treasureCodex';
import type { TreasureLoadout } from '../ui/treasureCodex';

const PAGE_SIZE = 12;
const GRID_COLS = 6;
const CARD_W = 190;
const CARD_H = 170;
const GRID_GAP_X = 13.6;
const GRID_GAP_Y = 190;
const GRID_MARGIN_X = (GAME_WIDTH - (GRID_COLS * CARD_W + (GRID_COLS - 1) * GRID_GAP_X)) / 2;
const GRID_ROW_1_Y = 302;
const GRID_ROW_2_Y = GRID_ROW_1_Y + GRID_GAP_Y;
const CODEX_CARD_KEY = 'codexCardBase';
const CODEX_LOCKED_KEY = 'codexLockedBase';
const TAB_LEVELS_X = 288;
const TAB_TREASURES_X = 446;
const TAB_Y = 48;
const TAB_W = 148;
const TAB_H = 46;

const GROUP_LABELS = ['全部', '一程', '二程', '三程', '四程', '五程', '六程', '七程', '八程'] as const;

interface CodexCard {
  nan: number;
  name: string;
  summary: string;
  characters: string;
  tag: string;
  groupOrdinal: string;
  groupTitle: string;
  unlocked: boolean;
  bestStars: number | null;
  clearedDifficulties: Difficulty[];
}

interface GroupButtonEntry {
  label: string;
  ordinal: string | null;
  debugKey: string;
  handle: ButtonHandle;
}

function groupForNan(nan: number): number {
  return MAP_GROUPS.findIndex((group) => nan >= group.from && nan <= group.to);
}

/**
 * 图鉴页（横屏 1280×720 · V2.4）：
 * - 顶层页签「八十一难图鉴 / 西游法宝录」；默认进入关卡图鉴，也支持 `{ tab: 'treasures' }`；
 * - 八十一难：顶部返回/标题/X·81；八程筛选 9 按钮；6×2 网格每页 12 卡；分页与 ←/→ 翻页；
 *   详情横屏弹层（左立绘 + 名牌，右难号/程横幅/摘要/人物/标签/最佳星级）；只读不写档；
 * - 西游法宝录：交给 TreasureCodexPanel（3 槽宝物栏 + 收集/稀有度筛选 + 4×2 动画卡 + 详情 +
 *   槽位选择弹层），携带/卸下/替换即时写 V4 档；
 * - 切页签/翻页/关闭详情会销毁旧序列帧与纹理，离场时全部清理。
 */
export class CodexScene extends Phaser.Scene {
  private generation = 0;
  private transitioning = false;
  private save!: SaveDataV4;
  private requestedTab: 'levels' | 'treasures' = 'levels';
  private activeTab: 'levels' | 'treasures' = 'levels';
  private cards: CodexCard[] = [];
  private filtered: CodexCard[] = [];
  private collected = 0;
  private groupFilter: string | null = null;
  private page = 1;
  private totalPages = 1;
  private fatalError: string | null = null;
  private sharedAttempted = false;
  private backButton?: ButtonHandle;
  private tabLevelsButton?: ButtonHandle;
  private tabTreasuresButton?: ButtonHandle;
  private titleText?: Phaser.GameObjects.Text;
  private countText?: Phaser.GameObjects.Text;
  private treasureSummary = '';
  private fatalText?: Phaser.GameObjects.Text;
  private treasurePanel: TreasureCodexPanel | null = null;
  private treasureCatalog: readonly TreasureDef[] = [];
  private groupButtons: GroupButtonEntry[] = [];
  private prevButton?: ButtonHandle;
  private nextButton?: ButtonHandle;
  private pageText?: Phaser.GameObjects.Text;
  private paginationHint?: Phaser.GameObjects.Text;
  private gridRoot: Phaser.GameObjects.Container | null = null;
  private cardRects = new Map<number, Rect>();
  private detailRoot: Phaser.GameObjects.Container | null = null;
  private detailContent: Phaser.GameObjects.Container | null = null;
  private detailCard: CodexCard | null = null;
  private detailClose?: ButtonHandle;
  private portraitBox: Phaser.GameObjects.Container | null = null;

  constructor() {
    super('CodexScene');
  }

  init(data?: CodexData): void {
    this.transitioning = false;
    this.requestedTab = data && data.tab === 'treasures' ? 'treasures' : 'levels';
    this.activeTab = this.requestedTab;
    this.cards = [];
    this.filtered = [];
    this.collected = 0;
    this.groupFilter = null;
    this.page = 1;
    this.totalPages = 1;
    this.fatalError = null;
    this.sharedAttempted = false;
    this.backButton = undefined;
    this.tabLevelsButton = undefined;
    this.tabTreasuresButton = undefined;
    this.titleText = undefined;
    this.countText = undefined;
    this.treasureSummary = '';
    this.fatalText = undefined;
    this.treasurePanel = null;
    this.treasureCatalog = [];
    this.groupButtons = [];
    this.prevButton = undefined;
    this.nextButton = undefined;
    this.pageText = undefined;
    this.paginationHint = undefined;
    this.gridRoot = null;
    this.cardRects.clear();
    this.detailRoot = null;
    this.detailContent = null;
    this.detailCard = null;
    this.detailClose = undefined;
    this.portraitBox = null;
  }

  create(): void {
    resetDebugScene('CodexScene', '图鉴');
    this.generation += 1;
    this.cameras.main.setBackgroundColor('#06121f');
    this.cameras.main.fadeIn(220, 6, 17, 31);
    this.save = runtime.saveStore ? runtime.saveStore.loadV4() : createInitialSaveV4();
    audio.attach(this);
    audio.playBgm('training');

    this.buildProceduralBackground();
    createScreenFrame(this, { alpha: 0.32 });
    this.treasureCatalog = sanitizeTreasureCatalog(TREASURES_CONFIG?.treasures);
    const levels = runtime.bank ? [...runtime.bank.getLevels()] : [];
    this.cards = levels.map((level) => {
      const unlocked = isLevelClearedV4(this.save, level.id);
      const groupIndex = groupForNan(level.id);
      const group = MAP_GROUPS[groupIndex];
      const bestEval = this.save.bestEval[String(level.id)] ?? {};
      const stars = Object.values(bestEval);
      return {
        nan: level.id,
        name: level.name,
        summary: level.summary,
        characters: level.characters,
        tag: level.tag,
        groupOrdinal: group?.ordinal ?? '未分程',
        groupTitle: group?.title ?? '',
        unlocked,
        bestStars: stars.length > 0 ? Math.max(...stars) : null,
        clearedDifficulties: getClearedDifficultiesV4(this.save, level.id),
      };
    });
    this.collected = getLitCountV4(this.save);
    // 即使直接从「西游法宝录」进入，也保持旧关卡图鉴字段（page/totalPages）为真实状态。
    this.recomputeLevelsFiltered();
    this.fatalError = levels.length === 0 ? '题库尚未就绪，图鉴暂不可用' : null;

    this.buildHeader();
    this.buildActiveTab();
    this.setupInput();
    void this.loadSceneAssets();
    if (this.fatalError) {
      this.fatalText = this.add
        .text(640, 620, this.fatalError, {
          fontFamily: FONTS.body,
          fontSize: '20px',
          fontStyle: 'bold',
          color: CSS.danger,
        })
        .setOrigin(0.5)
        .setDepth(20);
      this.fatalText.setVisible(this.activeTab === 'levels');
    }
    this.updateDebug();
  }

  // -------------------------------------------------------------------------
  // 背景与素材
  // -------------------------------------------------------------------------

  private buildProceduralBackground(): void {
    const g = this.add.graphics();
    g.fillGradientStyle(0x06121f, 0x06121f, 0x0c2032, 0x0c2032, 1);
    g.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    g.fillStyle(0x1a2a4a, 0.3);
    g.fillCircle(160, 240, 260);
    g.fillStyle(0x10263a, 0.35);
    g.fillCircle(1140, 560, 300);
    g.fillStyle(0x113246, 0.2);
    g.fillCircle(640, 400, 340);
  }

  /** 单批加载：场景背景 + 图鉴卡底两张。就绪后刷新网格与背景。 */
  private async loadSceneAssets(): Promise<void> {
    const gen = this.generation;
    const bgKey = 'page-codex-bg';
    await loadOptionalTexture(
      this,
      bgKey,
      assetLookup.scenePath('pageCodex') ? resolveAssetUrl(assetLookup.scenePath('pageCodex')!) : null,
    );
    if (gen !== this.generation || !this.scene.isActive()) return;
    if (this.textures.exists(bgKey)) {
      this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, bgKey).setDisplaySize(GAME_WIDTH, GAME_HEIGHT).setDepth(1);
    }
    if (!this.sharedAttempted) {
      this.sharedAttempted = true;
      const entries: AssetEntry[] = [];
      const add = (raw: string | null, key: string): void => {
        if (raw && !this.textures.exists(key)) entries.push({ key, path: resolveAssetUrl(raw) });
      };
      add(assetLookup.iconPath('codexCard'), CODEX_CARD_KEY);
      add(assetLookup.iconPath('codexLocked'), CODEX_LOCKED_KEY);
      if (entries.length > 0) await loadAssetsWithFallback(this, entries);
      if (gen === this.generation && this.scene.isActive() && this.activeTab === 'levels') this.renderGrid();
    }
  }

  // -------------------------------------------------------------------------
  // 头部 / 筛选 / 分页
  // -------------------------------------------------------------------------

  private buildHeader(): void {
    this.backButton = createButton(this, {
      x: 118,
      y: 48,
      width: 150,
      height: 48,
      label: '返回山门',
      variant: 'ghost',
      fontSize: 20,
      onClick: () => this.goMenu(),
    });
    this.backButton.container.setDepth(30);
    this.titleText = this.add
      .text(640, 40, spaced('图鉴'), {
        fontFamily: FONTS.title,
        fontSize: '34px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.6)', 6)
      .setDepth(30);
    this.countText = this.add
      .text(1200, 40, `${this.collected} / ${TOTAL_LEVELS}`, {
        fontFamily: FONTS.body,
        fontSize: '17px',
        fontStyle: 'bold',
        color: CSS.goldBright,
      })
      .setOrigin(0.5)
      .setDepth(30);
    this.renderTabs();
    this.updateHeaderForTab();
  }

  /** 顶层页签：八十一难图鉴 / 西游法宝录（切页签重建以更新选中态）。 */
  private renderTabs(): void {
    this.tabLevelsButton?.destroy();
    this.tabTreasuresButton?.destroy();
    this.tabLevelsButton = createButton(this, {
      x: TAB_LEVELS_X,
      y: TAB_Y,
      width: TAB_W,
      height: TAB_H,
      label: '八十一难图鉴',
      variant: this.activeTab === 'levels' ? 'gold' : 'ghost',
      fontSize: 17,
      onClick: () => this.switchTab('levels'),
    });
    this.tabTreasuresButton = createButton(this, {
      x: TAB_TREASURES_X,
      y: TAB_Y,
      width: TAB_W,
      height: TAB_H,
      label: '西游法宝录',
      variant: this.activeTab === 'treasures' ? 'gold' : 'ghost',
      fontSize: 17,
      onClick: () => this.switchTab('treasures'),
    });
    this.tabLevelsButton.container.setDepth(30);
    this.tabTreasuresButton.container.setDepth(30);
  }

  private updateHeaderForTab(): void {
    if (this.activeTab === 'treasures') {
      this.titleText?.setText(spaced('西游法宝录'));
      this.titleText?.setFontSize(32);
      const panel = this.treasurePanel;
      const summary = panel
        ? `已收录 ${panel.collectibleOwned} / ${panel.collectibleTotal} · 旧版珍藏 ${panel.legacyCount}`
        : '西游法宝录';
      if (summary !== this.treasureSummary) {
        this.treasureSummary = summary;
        this.countText?.setText(summary);
        this.countText?.setOrigin(1, 0.5);
        this.countText?.setPosition(1240, 40);
      }
    } else {
      this.titleText?.setText(spaced('图鉴'));
      this.titleText?.setFontSize(34);
      const summary = `${this.collected} / ${TOTAL_LEVELS}`;
      if (summary !== this.treasureSummary) {
        this.treasureSummary = summary;
        this.countText?.setText(summary);
        this.countText?.setOrigin(0.5);
        this.countText?.setPosition(1200, 40);
      }
    }
    this.fatalText?.setVisible(this.activeTab === 'levels' && this.fatalError !== null);
  }

  /** 构造当前页签的 UI（关卡图鉴或西游法宝录）。 */
  private buildActiveTab(): void {
    if (this.activeTab === 'treasures') this.mountTreasurePanel();
    else this.buildLevelsUi();
    this.updateHeaderForTab();
  }

  private switchTab(tab: 'levels' | 'treasures'): void {
    if (this.transitioning || this.activeTab === tab) return;
    if (this.activeTab === 'treasures') this.destroyTreasurePanel();
    else this.destroyLevelsUi();
    this.activeTab = tab;
    this.renderTabs();
    this.buildActiveTab();
    this.updateDebug();
  }

  private mountTreasurePanel(): void {
    const panel = new TreasureCodexPanel({
      scene: this,
      save: this.save,
      catalog: this.treasureCatalog,
      reducedMotion: resolveReducedMotion(loadFxSettings().reducedMotion, getSystemPrefersReducedMotion()),
      persistLoadout: (loadout) => this.persistTreasureLoadout(loadout),
      onChange: () => {
        this.updateHeaderForTab();
        this.updateDebug();
      },
    });
    this.treasurePanel = panel;
    panel.mount();
  }

  private destroyTreasurePanel(): void {
    this.treasurePanel?.destroy();
    this.treasurePanel = null;
    this.treasureSummary = '';
  }

  /**
   * 宝物栏写档：携带/卸下/替换即时落盘。
   * - 更新时间戳，确保云端合并按 updatedAt 较新一方采用 loadout；
   * - normalizeSaveV4 清洗后 saveV4（触发 onSaveV4 云同步监听）；读档不写档。
   */
  private persistTreasureLoadout(loadout: TreasureLoadout): { save: SaveDataV4; persisted: boolean } {
    const next = normalizeSaveV4({
      ...this.save,
      treasures: { ...this.save.treasures, loadout },
      updatedAt: new Date().toISOString(),
    });
    this.save = next;
    const persisted = runtime.saveStore ? runtime.saveStore.saveV4(next) : false;
    return { save: next, persisted };
  }

  /** 关卡图鉴：按当前八程筛选/页码重建筛选栏、分页与网格（保留既有状态）。 */
  private buildLevelsUi(): void {
    this.recomputeLevelsFiltered();
    this.renderFilterBar();
    this.buildPagination();
    this.renderGrid();
    this.updatePagination();
  }

  private recomputeLevelsFiltered(): void {
    this.filtered =
      this.groupFilter === null ? [...this.cards] : this.cards.filter((card) => card.groupOrdinal === this.groupFilter);
    this.totalPages = Math.max(1, Math.ceil(this.filtered.length / PAGE_SIZE));
    this.page = Phaser.Math.Clamp(this.page, 1, this.totalPages);
  }

  /** 销毁关卡图鉴 UI（切到宝物页签/离场时）；不重置关卡筛选与页码状态。 */
  private destroyLevelsUi(): void {
    for (const entry of this.groupButtons) entry.handle.destroy();
    this.groupButtons = [];
    this.prevButton?.destroy();
    this.prevButton = undefined;
    this.nextButton?.destroy();
    this.nextButton = undefined;
    this.pageText?.destroy();
    this.pageText = undefined;
    this.paginationHint?.destroy();
    this.paginationHint = undefined;
    this.gridRoot?.destroy(true);
    this.gridRoot = null;
    this.cardRects.clear();
    this.destroyLevelDetail();
  }

  private destroyLevelDetail(): void {
    if (this.detailRoot) this.detailRoot.destroy(true);
    this.detailRoot = null;
    this.detailContent = null;
    this.detailCard = null;
    this.detailClose = undefined;
    this.portraitBox = null;
  }

  private renderFilterBar(): void {
    for (const entry of this.groupButtons) entry.handle.destroy();
    this.groupButtons = GROUP_LABELS.map((label, index) => {
      const ordinal = index === 0 ? null : MAP_GROUPS[index - 1]!.ordinal;
      const active = this.groupFilter === ordinal;
      const handle = createButton(this, {
        x: 192 + index * 112,
        y: 116,
        width: 104,
        height: 42,
        label,
        variant: active ? 'gold' : 'ghost',
        fontSize: 15,
        onClick: () => this.setGroupFilter(ordinal),
      });
      handle.container.setDepth(30);
      return { label, ordinal, debugKey: ordinal ?? '全部', handle };
    });
  }

  private buildPagination(): void {
    this.prevButton = createButton(this, {
      x: 560,
      y: 640,
      width: 150,
      height: 48,
      label: '上一页',
      variant: 'ghost',
      fontSize: 19,
      enabled: false,
      onClick: () => this.goPage(this.page - 1),
    });
    this.pageText = this.add
      .text(640, 640, '', { fontFamily: FONTS.body, fontSize: '17px', color: CSS.cream })
      .setOrigin(0.5);
    this.nextButton = createButton(this, {
      x: 720,
      y: 640,
      width: 150,
      height: 48,
      label: '下一页',
      variant: 'ghost',
      fontSize: 19,
      enabled: false,
      onClick: () => this.goPage(this.page + 1),
    });
    this.prevButton.container.setDepth(30);
    this.nextButton.container.setDepth(30);
    this.paginationHint = this.add
      .text(640, 690, '点击卡片查看图鉴详情 · ← / → 翻页', {
        fontFamily: FONTS.body,
        fontSize: '13px',
        color: CSS.mist,
      })
      .setOrigin(0.5)
      .setAlpha(0.66);
  }

  private setGroupFilter(ordinal: string | null): void {
    if (this.activeTab !== 'levels') return;
    this.groupFilter = ordinal;
    this.page = 1;
    this.recomputeLevelsFiltered();
    this.renderFilterBar();
    this.renderGrid();
    this.updatePagination();
    this.updateDebug();
  }

  private updatePagination(): void {
    this.pageText?.setText(`第 ${this.page} / ${this.totalPages} 页`);
    this.prevButton?.setEnabled(this.page > 1);
    this.nextButton?.setEnabled(this.page < this.totalPages);
  }

  private goPage(page: number): void {
    if (this.activeTab !== 'levels') return;
    const next = Phaser.Math.Clamp(page, 1, this.totalPages);
    if (next === this.page) return;
    this.page = next;
    this.renderGrid();
    this.updatePagination();
    this.updateDebug();
  }

  private currentPageCards(): CodexCard[] {
    const start = (this.page - 1) * PAGE_SIZE;
    return this.filtered.slice(start, start + PAGE_SIZE);
  }

  // -------------------------------------------------------------------------
  // 卡片网格（6×2，每页 12 张）
  // -------------------------------------------------------------------------

  private renderGrid(): void {
    this.gridRoot?.destroy(true);
    this.gridRoot = this.add.container(0, 0).setDepth(10);
    this.cardRects.clear();
    this.currentPageCards().forEach((card, index) => {
      const col = index % GRID_COLS;
      const row = Math.floor(index / GRID_COLS);
      const cx = GRID_MARGIN_X + CARD_W / 2 + col * (CARD_W + GRID_GAP_X);
      const cy = (row === 0 ? GRID_ROW_1_Y : GRID_ROW_2_Y);
      this.buildCard(card, cx, cy);
    });
  }

  private buildCard(card: CodexCard, cx: number, cy: number): void {
    const root = this.gridRoot;
    if (!root) return;
    const key = card.unlocked ? CODEX_CARD_KEY : CODEX_LOCKED_KEY;
    if (this.textures.exists(key)) {
      root.add(this.add.image(cx, cy, key).setDisplaySize(CARD_W, CARD_H));
    } else {
      const g = this.add.graphics();
      drawPanel(g, {
        x: cx - CARD_W / 2,
        y: cy - CARD_H / 2,
        width: CARD_W,
        height: CARD_H,
        fill: card.unlocked ? COLORS.ink : COLORS.inkDeep,
        fillAlpha: 0.94,
        radius: 14,
        corners: false,
        shadow: false,
      });
      root.add(g);
    }
    root.add(
      this.add
        .text(cx, cy - 52, `第 ${String(card.nan).padStart(2, '0')} 难`, {
          fontFamily: FONTS.title,
          fontSize: '15px',
          fontStyle: 'bold',
          color: card.unlocked ? '#5a4630' : '#6b5a44',
        })
        .setOrigin(0.5),
    );
    if (card.unlocked) {
      const lines = wrapTextByWidth(card.name, CARD_W - 36, {
        fontFamily: FONTS.body,
        fontSize: 15,
      }).slice(0, 2);
      root.add(
        this.add
          .text(cx, cy - 8, lines.join('\n'), {
            fontFamily: FONTS.body,
            fontSize: '15px',
            fontStyle: 'bold',
            color: '#2f261a',
            align: 'center',
            lineSpacing: 4,
          })
          .setOrigin(0.5),
      );
      root.add(
        this.add
          .text(cx, cy + 42, card.bestStars !== null ? `★${card.bestStars.toFixed(1)}` : '★—', {
            fontFamily: FONTS.body,
            fontSize: '16px',
            fontStyle: 'bold',
            color: CSS.goldBright,
          })
          .setOrigin(0.5),
      );
    } else {
      root.add(this.drawLockGlyph(cx, cy + 2));
    }
    const zone = this.add.zone(cx, cy, CARD_W, CARD_H).setOrigin(0.5);
    root.add(zone);
    zone.setInteractive({ useHandCursor: true });
    zone.on('pointerup', () => this.openDetail(card.nan));
    this.cardRects.set(card.nan, { x: cx, y: cy, width: CARD_W, height: CARD_H });
  }

  private drawLockGlyph(cx: number, cy: number): Phaser.GameObjects.Graphics {
    const g = this.add.graphics();
    g.lineStyle(4, COLORS.mist, 0.8);
    g.beginPath();
    g.arc(cx, cy - 10, 10, Math.PI, 0, false);
    g.strokePath();
    g.fillStyle(COLORS.navyLight, 1);
    g.fillRoundedRect(cx - 15, cy - 8, 30, 26, 5);
    g.lineStyle(1.5, COLORS.mist, 0.7);
    g.strokeRoundedRect(cx - 15, cy - 8, 30, 26, 5);
    g.fillStyle(COLORS.inkDeep, 1);
    g.fillCircle(cx, cy + 4, 3.5);
    return g;
  }

  // -------------------------------------------------------------------------
  // 详情弹层（横屏：左立绘 + 右信息；只读不写档）
  // -------------------------------------------------------------------------

  private openDetail(nan: number): void {
    if (this.detailRoot) return;
    const card = this.cards.find((entry) => entry.nan === nan);
    if (!card) return;
    const root = this.add.container(0, 0).setDepth(200);
    const scrim = this.add.graphics();
    scrim.fillStyle(COLORS.inkDeep, 0.84);
    scrim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(scrim);
    const blockZone = this.add.zone(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT).setOrigin(0.5);
    blockZone.setInteractive();
    root.add(blockZone);
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: 90,
      y: 60,
      width: 1100,
      height: 600,
      fill: COLORS.ink,
      fillAlpha: 0.97,
      radius: 20,
      corners: false,
    });
    root.add(panelG);
    const content = this.add.container(0, 0);
    root.add(content);
    this.detailRoot = root;
    this.detailContent = content;
    this.detailCard = card;
    this.portraitBox = null;

    content.add(
      this.add
        .text(860, 118, `第 ${String(card.nan).padStart(2, '0')} 难 · ${card.name}`, {
          fontFamily: FONTS.title,
          fontSize: '26px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0.5)
        .setShadow(0, 2, 'rgba(0,0,0,0.55)', 5),
    );
    content.add(
      this.add
        .text(860, 152, `${card.groupOrdinal} · ${card.groupTitle}`, {
          fontFamily: FONTS.body,
          fontSize: '15px',
          color: CSS.mist,
        })
        .setOrigin(0.5),
    );
    // 章节横幅：先放文字题签回退，素材到位后替换为横幅图（不阻塞）。
    const bannerFallback = this.add
      .text(860, 192, `── ${card.groupOrdinal} · ${card.groupTitle} ──`, {
        fontFamily: FONTS.title,
        fontSize: '18px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5)
      .setAlpha(0.9);
    content.add(bannerFallback);
    void this.loadDetailBanner(card, content, bannerFallback);
    const dividerG = this.add.graphics();
    drawDivider(dividerG, 590, 1130, 236, COLORS.gold, 0.55);
    content.add(dividerG);

    this.renderPortraits(card);

    const summaryText = card.unlocked ? card.summary : '此难尚未点亮，通关后解锁图鉴';
    const fullLines = wrapTextByWidth(summaryText, 560, {
      fontFamily: FONTS.body,
      fontSize: 16,
    });
    const shown = fullLines.slice(0, 7);
    content.add(
      this.add
        .text(580, 258, shown.join('\n') + (fullLines.length > 7 ? '…' : ''), {
          fontFamily: FONTS.body,
          fontSize: '16px',
          color: card.unlocked ? CSS.cream : CSS.mist,
          align: 'left',
          lineSpacing: 8,
        })
        .setOrigin(0, 0),
    );
    const castNames = getLevelCast(card.nan, card.characters).cast;
    const characterLines = wrapTextByWidth(castNames.join(' / '), 560, {
      fontFamily: FONTS.body,
      fontSize: 15,
    });
    content.add(
      this.add
        .text(580, 442, `人物：${characterLines.join('\n')}`, {
          fontFamily: FONTS.body,
          fontSize: '15px',
          color: CSS.goldPale,
          align: 'left',
          lineSpacing: 6,
        })
        .setOrigin(0, 0),
    );
    content.add(
      this.add
        .text(580, 512, `标签：${card.tag}`, {
          fontFamily: FONTS.body,
          fontSize: '14px',
          color: CSS.mist,
        })
        .setOrigin(0, 0),
    );
    const bestStars = card.unlocked && card.bestStars !== null ? `★${card.bestStars.toFixed(1)}` : '—';
    content.add(
      this.add
        .text(580, 546, `最佳星级 ${bestStars}`, {
          fontFamily: FONTS.body,
          fontSize: '17px',
          fontStyle: 'bold',
          color: CSS.goldBright,
        })
        .setOrigin(0, 0),
    );

    this.detailClose = createButton(this, {
      x: 860,
      y: 616,
      width: 200,
      height: 52,
      label: '关闭',
      variant: 'primary',
      fontSize: 22,
      parent: root,
      onClick: () => this.closeDetail(),
    });
    this.updateDebug();
  }

  private renderPortraits(card: CodexCard): void {
    const content = this.detailContent;
    if (!content) return;
    const names = getLevelCast(card.nan, card.characters).cast;
    const bigNames = names.slice(0, 2);
    const urls = portraitUrlsForNames(bigNames, 2);
    const xs = urls.length >= 2 ? [250, 430] : [270];
    const cy = 336;
    const box = this.add.container(0, 0);
    let missing = false;
    for (let i = 0; i < xs.length; i += 1) {
      const key = `codex-char-${card.nan}-${i}`;
      if (urls[i] && this.textures.exists(key)) {
        box.add(this.add.image(xs[i]!, cy, key).setDisplaySize(150, 200));
      } else {
        box.add(this.drawPortraitFallback(xs[i]!, cy));
        if (urls[i]) missing = true;
      }
      box.add(
        this.add
          .text(xs[i]!, cy + 118, bigNames[i] ?? '', {
            fontFamily: FONTS.body,
            fontSize: '15px',
            color: CSS.goldPale,
          })
          .setOrigin(0.5),
      );
    }
    // 其他人物（题库行文中已补齐立绘、但不在出场表 cast 中的角色，最多 4 人）：小立绘 + 名字
    const extras = getLevelExtraCast(card.nan, card.characters, 5);
    if (extras.length > 0) {
      box.add(
        this.add
          .text(150, 484, `其他人物 · ${extras.length} 位`, {
            fontFamily: FONTS.body,
            fontSize: '13px',
            color: CSS.mist,
          })
          .setOrigin(0, 0.5),
      );
      extras.forEach((name, j) => {
        const cx = 176 + j * 90;
        const key = `codex-char-${card.nan}-x-${j}`;
        if (this.textures.exists(key)) {
          const image = this.add.image(cx, 566, key).setOrigin(0.5, 1);
          const scale = Math.min(58 / (image.width || 1), 74 / (image.height || 1), 0.9);
          image.setScale(scale);
          box.add(image);
        } else {
          const g = this.add.graphics();
          g.fillStyle(COLORS.inkSoft, 1);
          g.fillRoundedRect(cx - 28, 492, 56, 74, 8);
          g.lineStyle(1.2, COLORS.gold, 0.45);
          g.strokeRoundedRect(cx - 28, 492, 56, 74, 8);
          g.fillStyle(COLORS.navyLight, 1);
          g.fillCircle(cx, 516, 14);
          g.fillRoundedRect(cx - 18, 530, 36, 28, 8);
          box.add(g);
          if (portraitUrlsForNames([name], 1).length > 0) missing = true;
        }
        box.add(
          this.add
            .text(cx, 584, name, {
              fontFamily: FONTS.body,
              fontSize: '12px',
              color: CSS.goldPale,
            })
            .setOrigin(0.5),
        );
      });
    }
    content.add(box);
    this.portraitBox = box;
    if (missing && (urls.length > 0 || extras.length > 0)) {
      void this.loadPortraitBatch(card).then(() => {
        if (this.detailCard?.nan !== card.nan || !this.portraitBox) return;
        const anyLoaded =
          urls.some((_url, index) => this.textures.exists(`codex-char-${card.nan}-${index}`)) ||
          extras.some((_name, j) => this.textures.exists(`codex-char-${card.nan}-x-${j}`));
        if (!anyLoaded) return;
        this.portraitBox.destroy(true);
        this.portraitBox = null;
        this.renderPortraits(card);
      });
    }
  }

  private drawPortraitFallback(cx: number, cy: number): Phaser.GameObjects.Container {
    const box = this.add.container(0, 0);
    const g = this.add.graphics();
    g.fillStyle(COLORS.inkSoft, 1);
    g.fillRoundedRect(cx - 75, cy - 100, 150, 200, 14);
    g.lineStyle(1.5, COLORS.gold, 0.5);
    g.strokeRoundedRect(cx - 75, cy - 100, 150, 200, 14);
    g.fillStyle(COLORS.navyLight, 1);
    g.fillCircle(cx, cy - 46, 28);
    g.fillRoundedRect(cx - 46, cy - 10, 92, 72, 16);
    box.add(g);
    return box;
  }

  private async loadPortraitBatch(card: CodexCard): Promise<void> {
    const gen = this.generation;
    const names = getLevelCast(card.nan, card.characters).cast;
    const urls = portraitUrlsForNames(names.slice(0, 2), 2);
    const entries: AssetEntry[] = urls.map((url, index) => ({
      key: `codex-char-${card.nan}-${index}`,
      path: url,
    }));
    getLevelExtraCast(card.nan, card.characters, 5).forEach((name, j) => {
      const url = portraitUrlsForNames([name], 1)[0];
      if (url) entries.push({ key: `codex-char-${card.nan}-x-${j}`, path: url });
    });
    if (entries.length === 0) return;
    await loadAssetsWithFallback(this, entries);
    if (gen !== this.generation || !this.scene.isActive()) return;
  }

  /** 图鉴详情顶部章横幅（像素横幅缺失时静默回退文字题签）。 */
  private async loadDetailBanner(
    card: CodexCard,
    content: Phaser.GameObjects.Container,
    fallback: Phaser.GameObjects.Text,
  ): Promise<void> {
    const groupIndex = groupForNan(card.nan);
    if (groupIndex < 0) {
      fallback.setVisible(true);
      return;
    }
    const path = assetLookup.bannerPath(String(groupIndex + 1));
    if (!path) {
      fallback.setVisible(true);
      return;
    }
    const key = `codex-banner-${groupIndex + 1}`;
    const loaded = await loadAssetsWithFallback(this, [{ key, path: resolveAssetUrl(path) }]);
    if (!this.scene.isActive() || this.detailCard?.nan !== card.nan) return;
    if (loaded.has(key)) {
      content.add(this.add.image(860, 192, key).setDisplaySize(480, 60));
      fallback.destroy();
    }
  }

  private closeDetail(): void {
    if (!this.detailRoot) return;
    this.destroyLevelDetail();
    this.updateDebug();
  }

  // -------------------------------------------------------------------------
  // 输入
  // -------------------------------------------------------------------------

  private setupInput(): void {
    this.input.keyboard?.on('keydown', this.handleKey, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off('keydown', this.handleKey, this);
      this.treasurePanel?.destroy();
      this.treasurePanel = null;
      this.destroyLevelDetail();
    });
  }

  /** 宝物页的序列帧由场景 update 驱动（仅当前可见页 + 详情）；关卡页签无逐帧逻辑。 */
  update(_time: number, delta: number): void {
    if (this.activeTab === 'treasures') this.treasurePanel?.update(delta);
  }

  private handleKey(event: KeyboardEvent): void {
    if (this.transitioning) return;
    if (this.activeTab === 'treasures') {
      if (this.treasurePanel?.handleKey(event)) return;
      if (event.key === 'Escape' || event.key === 'Backspace') {
        event.preventDefault();
        this.goMenu();
      }
      return;
    }
    if (event.key === 'Escape' || event.key === 'Backspace') {
      event.preventDefault();
      if (this.detailRoot) this.closeDetail();
      else this.goMenu();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.goPage(this.page - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.goPage(this.page + 1);
    }
  }

  private goMenu(): void {
    if (this.transitioning) return;
    this.transitioning = true;
    this.scene.start('MainMenuScene', {});
  }

  // -------------------------------------------------------------------------
  // 调试快照
  // -------------------------------------------------------------------------

  private updateDebug(): void {
    const buttons: Record<string, DebugButton> = {};
    if (this.backButton) buttons.back = { ...this.backButton.rect, enabled: true };
    if (this.tabLevelsButton) {
      buttons['tab-levels'] = { ...this.tabLevelsButton.rect, enabled: true, label: '八十一难图鉴' };
    }
    if (this.tabTreasuresButton) {
      buttons['tab-treasures'] = { ...this.tabTreasuresButton.rect, enabled: true, label: '西游法宝录' };
    }
    const isTreasures = this.activeTab === 'treasures';
    let treasureDebug: DebugTreasureCodex | null = null;
    if (isTreasures && this.treasurePanel) {
      const panelDebug = this.treasurePanel.getDebug();
      treasureDebug = panelDebug.treasures;
      Object.assign(buttons, panelDebug.buttons);
    } else {
      if (this.prevButton) buttons.prev = { ...this.prevButton.rect };
      if (this.nextButton) buttons.next = { ...this.nextButton.rect };
      for (const entry of this.groupButtons) {
        buttons[`group-${entry.debugKey}`] = { ...entry.handle.rect };
      }
      if (this.detailClose) buttons['detail-close'] = { ...this.detailClose.rect };
    }

    // 关卡图鉴字段保持原语义；宝物页签下卡片/详情不渲染，置空（当前页数据见 codex.treasures）。
    const cards: DebugCodexCard[] = (isTreasures ? [] : this.currentPageCards()).map((card) => {
      const rect = this.cardRects.get(card.nan) ?? { x: 0, y: 0, width: 0, height: 0 };
      return {
        nan: card.nan,
        name: card.name,
        unlocked: card.unlocked,
        groupOrdinal: card.groupOrdinal,
        bestStars: card.bestStars,
        rect,
      };
    });
    let detail: DebugCodexDetail | null = null;
    if (!isTreasures && this.detailCard) {
      const card = this.detailCard;
      detail = {
        nan: card.nan,
        name: card.name,
        summary: card.unlocked ? card.summary : '',
        characters: getLevelCast(card.nan, card.characters).cast.join(' / '),
        tag: card.tag,
        groupOrdinal: card.groupOrdinal,
        groupTitle: card.groupTitle,
        bestStars: card.bestStars,
        clearedDifficulties: [...card.clearedDifficulties],
      };
    }
    patchDebug({
      scene: 'CodexScene',
      title: isTreasures ? '西游法宝录' : '图鉴',
      buttons,
      codex: {
        collected: this.collected,
        total: TOTAL_LEVELS,
        groupFilter: this.groupFilter,
        page: this.page,
        totalPages: this.totalPages,
        pageSize: PAGE_SIZE,
        cards,
        detail,
        groupButtons: isTreasures ? [] : this.groupButtons.map((entry) => ({ ...entry.handle.rect })),
        tab: this.activeTab,
        treasures: treasureDebug,
      },
      map: null,
      quiz: null,
      result: null,
      training: null,
      error: this.fatalError,
    });
  }
}
