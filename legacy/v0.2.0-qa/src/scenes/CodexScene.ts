import Phaser from 'phaser';
import { patchDebug, resetDebugScene } from '../app/debug';
import type { DebugButton, DebugCodexCard, DebugCodexDetail, Rect } from '../app/debug';
import { runtime } from '../app/runtime';
import { GAME_HEIGHT, GAME_WIDTH, MAP_GROUPS, TOTAL_LEVELS } from '../config/gameConfig';
import { buildCodexCards, codexCollectedCount } from '../domain/codex';
import type { CodexCard } from '../domain/codex';
import { createInitialSave } from '../domain/progression';
import type { SaveData } from '../domain/progression';
import { assetLookup, resolveAssetUrl } from '../services/assetMap';
import { loadAssetsWithFallback, loadOptionalTexture } from '../services/assetLoader';
import type { AssetEntry } from '../services/assetLoader';
import { getLevelCast } from '../services/levelCast';
import {
  createButton,
  createScreenFrame,
  drawDivider,
  drawPanel,
  showToast,
} from '../ui/components';
import type { ButtonHandle } from '../ui/components';
import { spaced, wrapTextByWidth } from '../ui/text';
import { COLORS, CSS, FONTS } from '../ui/theme';

const PAGE_SIZE = 8;
const CARD_W = 164;
const CARD_H = 190;
const GRID_COL_X = [99, 273, 447, 621] as const;
const GRID_ROW_Y = [285, 491] as const;
const GROUP_LABELS = ['全部', '一程', '二程', '三程', '四程', '五程', '六程', '七程', '八程'] as const;
const CODEX_CARD_KEY = 'codexCardBase';
const CODEX_LOCKED_KEY = 'codexLockedBase';

interface GroupButtonEntry {
  label: string;
  ordinal: string | null;
  debugKey: string;
  handle: ButtonHandle;
}

/**
 * 图鉴页：八程筛选 + 分页网格（4×2，每页 8 张卡）+ 详情弹层。
 * 卡底/星星纹理与详情立绘全部按需懒加载，缺失一律回退程序化绘制；
 * 详情只读，不写档。
 */
export class CodexScene extends Phaser.Scene {
  private generation = 0;
  private transitioning = false;
  private save!: SaveData;
  private cards: CodexCard[] = [];
  private filtered: CodexCard[] = [];
  private collected = 0;
  private groupFilter: string | null = null;
  private page = 1;
  private totalPages = 1;
  private fatalError: string | null = null;
  private sharedAttempted = false;
  private backButton?: ButtonHandle;
  private groupButtons: GroupButtonEntry[] = [];
  private prevButton?: ButtonHandle;
  private nextButton?: ButtonHandle;
  private pageText?: Phaser.GameObjects.Text;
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

  init(): void {
    this.transitioning = false;
    this.cards = [];
    this.filtered = [];
    this.collected = 0;
    this.groupFilter = null;
    this.page = 1;
    this.totalPages = 1;
    this.fatalError = null;
    this.sharedAttempted = false;
    this.backButton = undefined;
    this.groupButtons = [];
    this.prevButton = undefined;
    this.nextButton = undefined;
    this.pageText = undefined;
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
    this.save = runtime.saveStore ? runtime.saveStore.load() : createInitialSave();

    this.buildProceduralBackground();
    createScreenFrame(this, { alpha: 0.32 });
    const levels = runtime.bank ? [...runtime.bank.getLevels()] : [];
    this.cards = buildCodexCards(this.save, levels);
    this.collected = codexCollectedCount(this.save);
    this.fatalError = levels.length === 0 ? '题库尚未就绪，图鉴暂不可用' : null;

    this.buildHeader();
    this.buildPagination();
    this.renderFilterBar();
    this.setGroupFilter(null);
    this.setupInput();
    void this.loadBackground();
    if (this.fatalError) {
      this.add
        .text(360, 940, this.fatalError, {
          fontFamily: FONTS.body,
          fontSize: '20px',
          fontStyle: 'bold',
          color: CSS.danger,
        })
        .setOrigin(0.5)
        .setDepth(20);
      showToast(this, this.fatalError, { y: 1128 });
    }
    this.updateDebug();
  }

  // -------------------------------------------------------------------------
  // 背景
  // -------------------------------------------------------------------------

  private buildProceduralBackground(): void {
    const g = this.add.graphics();
    g.fillGradientStyle(0x06121f, 0x06121f, 0x0c2032, 0x0c2032, 1);
    g.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    g.fillStyle(0x1a2a4a, 0.3);
    g.fillCircle(140, 400, 280);
    g.fillStyle(0x10263a, 0.35);
    g.fillCircle(620, 1000, 320);
    g.fillStyle(0x113246, 0.2);
    g.fillCircle(360, 700, 380);
  }

  private async loadBackground(): Promise<void> {
    const gen = this.generation;
    const raw = assetLookup.scenePath('pageCodex');
    const loaded = await loadOptionalTexture(
      this,
      'page-codex-bg',
      raw ? resolveAssetUrl(raw) : null,
    );
    if (gen !== this.generation || !this.scene.isActive() || !loaded) return;
    this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, loaded).setDepth(1);
  }

  // -------------------------------------------------------------------------
  // 头部 / 筛选 / 分页
  // -------------------------------------------------------------------------

  private buildHeader(): void {
    this.backButton = createButton(this, {
      x: 96,
      y: 42,
      width: 150,
      height: 48,
      label: '返回山门',
      variant: 'ghost',
      fontSize: 20,
      onClick: () => this.goMenu(),
    });
    this.backButton.container.setDepth(30);
    this.add
      .text(360, 42, spaced('图鉴'), {
        fontFamily: FONTS.title,
        fontSize: '36px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.6)', 6)
      .setDepth(30);
    this.add
      .text(600, 42, `${this.collected} / ${TOTAL_LEVELS}`, {
        fontFamily: FONTS.body,
        fontSize: '17px',
        fontStyle: 'bold',
        color: CSS.goldBright,
      })
      .setOrigin(0.5)
      .setDepth(30);
  }

  private renderFilterBar(): void {
    for (const entry of this.groupButtons) entry.handle.destroy();
    this.groupButtons = GROUP_LABELS.map((label, index) => {
      const ordinal = index === 0 ? null : MAP_GROUPS[index - 1]!.ordinal;
      const active = this.groupFilter === ordinal;
      const handle = createButton(this, {
        x: 48 + index * 78,
        y: 106,
        width: 70,
        height: 44,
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
      x: 240,
      y: 660,
      width: 140,
      height: 52,
      label: '上一页',
      variant: 'ghost',
      fontSize: 19,
      enabled: false,
      onClick: () => this.goPage(this.page - 1),
    });
    this.pageText = this.add
      .text(360, 660, '', { fontFamily: FONTS.body, fontSize: '17px', color: CSS.cream })
      .setOrigin(0.5);
    this.nextButton = createButton(this, {
      x: 480,
      y: 660,
      width: 140,
      height: 52,
      label: '下一页',
      variant: 'ghost',
      fontSize: 19,
      enabled: false,
      onClick: () => this.goPage(this.page + 1),
    });
    this.prevButton.container.setDepth(30);
    this.nextButton.container.setDepth(30);
    this.add
      .text(360, 730, '点击卡片查看图鉴详情 · ← / → 翻页', {
        fontFamily: FONTS.body,
        fontSize: '13px',
        color: CSS.mist,
      })
      .setOrigin(0.5)
      .setAlpha(0.66);
  }

  private setGroupFilter(ordinal: string | null): void {
    this.groupFilter = ordinal;
    this.filtered =
      ordinal === null ? [...this.cards] : this.cards.filter((card) => card.groupOrdinal === ordinal);
    this.totalPages = Math.max(1, Math.ceil(this.filtered.length / PAGE_SIZE));
    this.page = 1;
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
  // 卡片网格（懒加载卡底 / 星星纹理）
  // -------------------------------------------------------------------------

  private ensureSharedTextures(): Promise<void> {
    if (this.sharedAttempted) return Promise.resolve();
    this.sharedAttempted = true;
    const entries: AssetEntry[] = [];
    const add = (raw: string | null, key: string): void => {
      if (raw && !this.textures.exists(key)) entries.push({ key, path: resolveAssetUrl(raw) });
    };
    add(assetLookup.iconPath('codexCard'), CODEX_CARD_KEY);
    add(assetLookup.iconPath('codexLocked'), CODEX_LOCKED_KEY);
    add(assetLookup.iconPath('star:full'), 'star:full');
    add(assetLookup.iconPath('star:half'), 'star:half');
    add(assetLookup.iconPath('star:empty'), 'star:empty');
    if (entries.length === 0) return Promise.resolve();
    return loadAssetsWithFallback(this, entries).then(() => undefined);
  }

  private renderGrid(): void {
    this.gridRoot?.destroy(true);
    this.gridRoot = this.add.container(0, 0).setDepth(10);
    this.cardRects.clear();
    const gen = this.generation;
    const pageCards = this.currentPageCards();
    pageCards.forEach((card, index) => {
      const cx = GRID_COL_X[index % 4]!;
      const cy = GRID_ROW_Y[Math.floor(index / 4)]!;
      this.buildCard(card, cx, cy);
    });
    if (!this.sharedAttempted) {
      void this.ensureSharedTextures().then(() => {
        if (gen === this.generation && this.scene.isActive() && this.sharedAttempted) {
          this.renderGrid();
        }
      });
    }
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
        .text(cx, cy - 62, `第 ${String(card.nan).padStart(2, '0')} 难`, {
          fontFamily: FONTS.title,
          fontSize: '16px',
          fontStyle: 'bold',
          color: card.unlocked ? '#5a4630' : '#6b5a44',
        })
        .setOrigin(0.5),
    );
    if (card.unlocked) {
      const lines = wrapTextByWidth(card.name, 146, {
        fontFamily: FONTS.body,
        fontSize: 16,
      }).slice(0, 2);
      root.add(
        this.add
          .text(cx, cy - 16, lines.join('\n'), {
            fontFamily: FONTS.body,
            fontSize: '16px',
            fontStyle: 'bold',
            color: '#2f261a',
            align: 'center',
            lineSpacing: 4,
          })
          .setOrigin(0.5),
      );
      if (card.bestStars !== null) this.buildStars(cx, cy + 46, card.bestStars);
    } else {
      root.add(this.drawLockGlyph(cx, cy + 4));
      root.add(
        this.add
          .text(cx, cy + 50, '未解锁', { fontFamily: FONTS.body, fontSize: '15px', color: '#5d4f3c' })
          .setOrigin(0.5),
      );
    }
    const zone = this.add.zone(cx, cy, CARD_W, CARD_H).setOrigin(0.5);
    root.add(zone);
    zone.setInteractive({ useHandCursor: true });
    zone.on('pointerup', () => this.openDetail(card.nan));
    this.cardRects.set(card.nan, { x: cx, y: cy, width: CARD_W, height: CARD_H });
  }

  private buildStars(cx: number, cy: number, stars: number): void {
    const modes: Array<'full' | 'half' | 'empty'> = [];
    for (let i = 0; i < 5; i += 1) {
      modes.push(stars >= i + 1 ? 'full' : stars >= i + 0.5 ? 'half' : 'empty');
    }
    const root = this.gridRoot;
    if (!root) return;
    if (modes.every((mode) => this.textures.exists(`star:${mode}`))) {
      modes.forEach((mode, index) => {
        root.add(
          this.add.image(cx - 44 + index * 22, cy, `star:${mode}`).setDisplaySize(22, 22),
        );
      });
    } else {
      root.add(
        this.add
          .text(cx, cy, `★${stars.toFixed(1)}`, {
            fontFamily: FONTS.body,
            fontSize: '16px',
            fontStyle: 'bold',
            color: CSS.goldBright,
          })
          .setOrigin(0.5),
      );
    }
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
  // 详情弹层（只读，不写档）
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
    const blockZone = this.add.zone(360, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT).setOrigin(0.5);
    blockZone.setInteractive();
    root.add(blockZone);
    const panelG = this.add.graphics();
    drawPanel(panelG, {
      x: 36,
      y: 120,
      width: 648,
      height: 1040,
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
        .text(360, 186, `第 ${String(card.nan).padStart(2, '0')} 难 · ${card.name}`, {
          fontFamily: FONTS.title,
          fontSize: '24px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0.5)
        .setShadow(0, 2, 'rgba(0,0,0,0.55)', 5),
    );
    content.add(
      this.add
        .text(360, 222, `${card.groupOrdinal} · ${card.groupTitle}`, {
          fontFamily: FONTS.body,
          fontSize: '15px',
          color: CSS.mist,
        })
        .setOrigin(0.5),
    );
    // 章节横幅：按卡所在程加载（缺失回退文字题签，不阻塞）
    void this.loadDetailBanner(card, content);
    const dividerG = this.add.graphics();
    drawDivider(dividerG, 150, 570, 248, COLORS.gold, 0.55);
    content.add(dividerG);

    this.renderPortraits(card);

    const summaryText = card.unlocked ? card.summary : '此难尚未点亮，通关后解锁图鉴';
    const fullLines = wrapTextByWidth(summaryText, 560, {
      fontFamily: FONTS.body,
      fontSize: 16,
    });
    const shown = fullLines.slice(0, 8);
    content.add(
      this.add
        .text(360, 556, shown.join('\n') + (fullLines.length > 8 ? '…' : ''), {
          fontFamily: FONTS.body,
          fontSize: '16px',
          color: card.unlocked ? CSS.cream : CSS.mist,
          align: 'center',
          lineSpacing: 8,
        })
        .setOrigin(0.5, 0),
    );
    const castNames = getLevelCast(card.nan, card.characters).cast;
    const characterLines = wrapTextByWidth(castNames.join(' / '), 560, {
      fontFamily: FONTS.body,
      fontSize: 15,
    });
    content.add(
      this.add
        .text(360, 762, `人物：${characterLines.join('\n')}`, {
          fontFamily: FONTS.body,
          fontSize: '15px',
          color: CSS.goldPale,
          align: 'center',
          lineSpacing: 6,
        })
        .setOrigin(0.5, 0),
    );
    content.add(
      this.add
        .text(360, 808, `标签：${card.tag}`, {
          fontFamily: FONTS.body,
          fontSize: '14px',
          color: CSS.mist,
        })
        .setOrigin(0.5),
    );
    const bestStars = card.unlocked && card.bestStars !== null ? `★${card.bestStars.toFixed(1)}` : '—';
    content.add(
      this.add
        .text(360, 850, `最佳星级 ${bestStars}`, {
          fontFamily: FONTS.body,
          fontSize: '17px',
          fontStyle: 'bold',
          color: CSS.goldBright,
        })
        .setOrigin(0.5),
    );

    this.detailClose = createButton(this, {
      x: 360,
      y: 960,
      width: 220,
      height: 60,
      label: '关闭',
      variant: 'primary',
      fontSize: 24,
      parent: root,
      onClick: () => this.closeDetail(),
    });
    this.updateDebug();
  }

  private renderPortraits(card: CodexCard): void {
    const content = this.detailContent;
    if (!content) return;
    const names = getLevelCast(card.nan, card.characters).cast;
    const paths = names.flatMap((name) => assetLookup.characterPaths(name, 2)).slice(0, 2);
    const xs = paths.length >= 2 ? [250, 470] : [360];
    const cy = 391;
    const box = this.add.container(0, 0);
    let missing = false;
    for (let i = 0; i < xs.length; i += 1) {
      const key = `codex-char-${card.nan}-${i}`;
      if (paths[i] && this.textures.exists(key)) {
        box.add(this.add.image(xs[i]!, cy, key).setDisplaySize(190, 250));
      } else {
        box.add(this.drawPortraitFallback(xs[i]!, cy));
        if (paths[i]) missing = true;
      }
      box.add(
        this.add
          .text(xs[i]!, cy + 145, names[i] ?? '', {
            fontFamily: FONTS.body,
            fontSize: '15px',
            color: CSS.goldPale,
          })
          .setOrigin(0.5),
      );
    }
    content.add(box);
    this.portraitBox = box;
    if (missing && paths.length > 0) {
      void this.loadPortraitBatch(card).then(() => {
        if (this.detailCard?.nan !== card.nan || !this.portraitBox) return;
        const anyLoaded = paths.some((_path, index) =>
          this.textures.exists(`codex-char-${card.nan}-${index}`),
        );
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
    g.fillRoundedRect(cx - 95, cy - 125, 190, 250, 14);
    g.lineStyle(1.5, COLORS.gold, 0.5);
    g.strokeRoundedRect(cx - 95, cy - 125, 190, 250, 14);
    // 剪影：头 + 肩
    g.fillStyle(COLORS.navyLight, 1);
    g.fillCircle(cx, cy - 62, 34);
    g.fillRoundedRect(cx - 58, cy - 20, 116, 90, 20);
    box.add(g);
    return box;
  }

  private async loadPortraitBatch(card: CodexCard): Promise<void> {
    const gen = this.generation;
    const names = getLevelCast(card.nan, card.characters).cast;
    const paths = names.flatMap((name) => assetLookup.characterPaths(name, 2)).slice(0, 2);
    const entries: AssetEntry[] = paths.map((path, index) => ({
      key: `codex-char-${card.nan}-${index}`,
      path: resolveAssetUrl(path),
    }));
    if (entries.length === 0) return;
    await loadAssetsWithFallback(this, entries);
    if (gen !== this.generation || !this.scene.isActive()) return;
  }

  /** 图鉴详情顶部章横幅（像素横幅缺失时静默回退）。 */
  private async loadDetailBanner(card: CodexCard, content: Phaser.GameObjects.Container): Promise<void> {
    const groupIndex = MAP_GROUPS.findIndex((group) => card.nan >= group.from && card.nan <= group.to);
    if (groupIndex < 0) return;
    const path = assetLookup.bannerPath(String(groupIndex + 1));
    if (!path) return;
    const key = `codex-banner-${groupIndex + 1}`;
    const loaded = await loadAssetsWithFallback(this, [{ key, path: resolveAssetUrl(path) }]);
    if (!this.scene.isActive() || this.detailCard?.nan !== card.nan) return;
    if (loaded.has(key)) {
      content.add(this.add.image(360, 152, key).setDisplaySize(420, 50));
    }
  }

  private closeDetail(): void {
    if (!this.detailRoot) return;
    this.detailRoot.destroy(true);
    this.detailRoot = null;
    this.detailContent = null;
    this.detailCard = null;
    this.detailClose = undefined;
    this.portraitBox = null;
    this.updateDebug();
  }

  // -------------------------------------------------------------------------
  // 输入
  // -------------------------------------------------------------------------

  private setupInput(): void {
    this.input.keyboard?.on('keydown', this.handleKey, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.input.keyboard?.off('keydown', this.handleKey, this);
    });
  }

  private handleKey(event: KeyboardEvent): void {
    if (this.transitioning) return;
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
    if (this.prevButton) buttons.prev = { ...this.prevButton.rect };
    if (this.nextButton) buttons.next = { ...this.nextButton.rect };
    for (const entry of this.groupButtons) {
      buttons[`group-${entry.debugKey}`] = { ...entry.handle.rect };
    }
    if (this.detailClose) buttons['detail-close'] = { ...this.detailClose.rect };

    const cards: DebugCodexCard[] = this.currentPageCards().map((card) => {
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
    if (this.detailCard) {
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
      title: '图鉴',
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
        groupButtons: this.groupButtons.map((entry) => ({ ...entry.handle.rect })),
      },
      map: null,
      quiz: null,
      result: null,
      training: null,
      error: this.fatalError,
    });
  }
}
