import Phaser from 'phaser';
import { patchDebug, resetDebugScene } from '../app/debug';
import type { DebugButton, DebugRankingRow } from '../app/debug';
import { runtime } from '../app/runtime';
import {
  DIFFICULTY_ORDER,
  GAME_HEIGHT,
  GAME_WIDTH,
  TOTAL_LEVELS,
} from '../config/gameConfig';
import type { Difficulty } from '../data/types';
import { getRecommendedNanV3 } from '../domain/rpg/progress';
import type { AccountState } from '../services/account';
import { audio } from '../services/audio';
import {
  closeAccountDialog,
  isAccountDialogOpen,
  openAccountDialog,
} from '../ui/accountDialog';
import { TEX } from '../ui/art';
import {
  createButton,
  createScreenFrame,
  drawDiamond,
  drawPanel,
} from '../ui/components';
import type { ButtonHandle } from '../ui/components';
import { addMotes } from '../ui/fx';
import { spaced } from '../ui/text';
import { COLORS, CSS, FONTS } from '../ui/theme';

/**
 * 西行榜（横屏 1280×720 · 全服公开榜）：
 * - 顶部：返回山门 / 标题 / 账号摘要；页签「总榜 / 单关榜」+ 刷新 + 同步状态提示；
 * - 总榜：每页 10 行（名次、行者+称号、荣誉、星数 x/1215、通关难度 x/243、等级）；
 * - 单关榜：难度三段 + 关卡前后切换 + 9×9 选关盘；每页 10 行（名次、行者、★ 实心/空心、服务器达成时间）；
 * - 底部：自己的名次条（me 不在本页也显示全局名次；游客/关闭上榜/未上榜/过期各有提示）+ 上一页/下一页；
 * - 加载/失败/空榜均显示真实状态，不展示假数据；失败提供重试；请求带 6 秒超时与请求序号，丢弃过期响应；
 * - 账号弹层：游客/过期可登录注册，已登录可进账号设置；打开时暂停本场景键盘与指针输入，关闭恢复；
 * - 每次状态变化 patchDebug('RankingScene')，buttons 使用稳定 key 供 E2E 点击。
 *
 * 排行接口（同源 GET，公开）：
 *   总榜   GET /api/rankings/overall?page=N&pageSize=10
 *   单关榜 GET /api/rankings/level?nan=1..81&difficulty=基础|困难|地狱&page=N&pageSize=10
 */

type RankingTab = 'overall' | 'level';
type RankingStatus = 'loading' | 'ready' | 'error';
type RankingFetchErrorKind = 'network' | 'http' | 'parse' | 'invalid';

interface RankingRow {
  rank: number;
  nickname: string;
  isSelf: boolean;
  title?: string;
  honor?: number;
  totalStars?: number;
  clearedCombos?: number;
  litLevels?: number;
  playerLevel?: number;
  stars?: number;
  achievedAt?: string;
}

interface RankingQuery {
  tab: RankingTab;
  page: number;
  nan: number;
  difficulty: Difficulty;
}

interface ParsedRanking {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  rows: RankingRow[];
  me: RankingRow | null;
  generatedAt: string;
}

class RankingFetchError extends Error {
  readonly kind: RankingFetchErrorKind;
  readonly status: number;

  constructor(kind: RankingFetchErrorKind, status = 0) {
    super(`ranking-fetch-${kind}`);
    this.name = 'RankingFetchError';
    this.kind = kind;
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// 布局常量（所有按钮均在 24px 安全框内、主面板 x=40..1240 / y=82..696 内）
// ---------------------------------------------------------------------------

const PAGE_SIZE = 10;
const FETCH_TIMEOUT_MS = 6000;
const STAR_MAX = TOTAL_LEVELS * DIFFICULTY_ORDER.length * 5; // 1215
const CLEARED_MAX = TOTAL_LEVELS * DIFFICULTY_ORDER.length; // 243

const SAFE_LEFT = 64;
const SAFE_RIGHT = 1216;
const ROW1_Y = 126; // 页签 / 刷新
const ROW2_Y = 170; // 总体说明 / 单关难度与关卡
const TABLE_HEADER_Y = 206;
const TABLE_HEADER_TOP = 190;
const TABLE_BOTTOM = 222;
const ROWS_TOP = 222;
const ROW_H = 34;
const ME_BAR = { x: 64, y: 570, width: 1152, height: 42 } as const;
const ME_TEXT_X = 94;
const ME_TEXT_MAX = 974;
const ACCOUNT_BTN = { x: 1150, y: 591, width: 120, height: 34 } as const;
const PAGER_Y = 640;
const RETRY_Y = 492;

const PICKER = { x: 350, y: 86, width: 580, height: 602 } as const;
const PICKER_COLS = 9;
const PICKER_BTN = 44;
const PICKER_GAP = 8;
const PICKER_GRID_LEFT = 410;
const PICKER_GRID_TOP_CENTER = 188;

const OVERALL_COLS = {
  rank: 100,
  name: 146,
  nameMax: 410,
  selfTag: 580,
  honor: 700,
  stars: 838,
  cleared: 975,
  level: 1105,
} as const;

const LEVEL_COLS = {
  rank: 100,
  name: 160,
  nameMax: 400,
  selfTag: 584,
  starsStart: 672,
  starGap: 24,
  stars: 720,
  time: 1030,
} as const;

// ---------------------------------------------------------------------------
// 纯函数工具
// ---------------------------------------------------------------------------

function pad2(value: number): string {
  return String(Math.trunc(value)).padStart(2, '0');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;
}

function formatLocalDateTime(value: string | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 16);
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatClockTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function clampStars(stars: number | undefined): number {
  const value = typeof stars === 'number' && Number.isFinite(stars) ? Math.round(stars) : 0;
  return Math.max(0, Math.min(5, value));
}

function starGlyphs(stars: number | undefined): string {
  const filled = clampStars(stars);
  return '★'.repeat(filled) + '☆'.repeat(5 - filled);
}

function rankColor(rank: number, isSelf: boolean): string {
  if (rank === 1) return '#ffe58f';
  if (rank === 2) return '#eef4fb';
  if (rank === 3) return '#ffd0a6';
  return isSelf ? '#ffe08a' : '#e6d7b6';
}

function parseRankingRow(raw: unknown, tab: RankingTab): RankingRow | null {
  if (!isRecord(raw)) return null;
  const rank = toInt(raw.rank);
  const nickname = typeof raw.nickname === 'string' ? raw.nickname.trim() : '';
  if (rank === null || rank < 1 || nickname.length === 0) return null;
  const isSelf = raw.isSelf === true;
  if (tab === 'overall') {
    return {
      rank,
      nickname,
      isSelf,
      title: typeof raw.title === 'string' ? raw.title : '',
      honor: toInt(raw.honor) ?? 0,
      totalStars: toInt(raw.totalStars) ?? 0,
      clearedCombos: toInt(raw.clearedCombos) ?? 0,
      litLevels: toInt(raw.litLevels) ?? 0,
      playerLevel: toInt(raw.playerLevel) ?? 1,
    };
  }
  return {
    rank,
    nickname,
    isSelf,
    stars: clampStars(toInt(raw.stars) ?? 0),
    achievedAt: typeof raw.achievedAt === 'string' ? raw.achievedAt : '',
  };
}

function parseRankingResponse(body: unknown, query: RankingQuery): ParsedRanking {
  if (!isRecord(body)) throw new RankingFetchError('invalid');
  const expectedScope = query.tab === 'overall' ? 'overall' : 'level';
  if (body.scope !== expectedScope) throw new RankingFetchError('invalid');
  const page = toInt(body.page);
  const pageSize = toInt(body.pageSize);
  const total = toInt(body.total);
  const totalPages = toInt(body.totalPages);
  if (page === null || pageSize === null || total === null || totalPages === null) {
    throw new RankingFetchError('invalid');
  }
  if (page < 1 || pageSize < 1 || total < 0 || totalPages < 0) throw new RankingFetchError('invalid');
  if (!Array.isArray(body.rows)) throw new RankingFetchError('invalid');
  if (query.tab === 'level') {
    if (toInt(body.nan) !== query.nan || body.difficulty !== query.difficulty) {
      throw new RankingFetchError('invalid');
    }
  }
  const rows: RankingRow[] = [];
  for (const raw of body.rows) {
    const row = parseRankingRow(raw, query.tab);
    if (!row) throw new RankingFetchError('invalid');
    rows.push(row);
  }
  let me: RankingRow | null = null;
  if (body.me !== null && body.me !== undefined) {
    const parsedMe = parseRankingRow(body.me, query.tab);
    if (!parsedMe) throw new RankingFetchError('invalid');
    me = parsedMe;
  }
  const generatedAt = typeof body.generatedAt === 'string' ? body.generatedAt : '';
  return { page, pageSize, total, totalPages, rows, me, generatedAt };
}

function describeFetchError(error: unknown, timedOut: boolean): string {
  if (timedOut) return '请求超时，榜单服务暂不可用，请检查网络或稍后重试。';
  if (error instanceof RankingFetchError) {
    if (error.kind === 'network') return '榜单服务暂不可用，请检查网络或稍后重试。';
    if (error.kind === 'parse' || error.kind === 'invalid') return '榜单服务返回异常数据，请稍后重试。';
    if (error.kind === 'http') {
      const status = error.status;
      if (status === 404) return '榜单接口暂不可用（HTTP 404），请确认服务端已启动。';
      if (status === 429) return '榜单查询过于频繁（HTTP 429），请稍后重试。';
      if (status === 400 || status === 422) return `榜单请求参数不被接受（HTTP ${status}），请刷新后重试。`;
      if (status >= 500) return `榜单服务暂不可用（HTTP ${status}），请稍后重试。`;
      return `榜单请求失败（HTTP ${status}），请稍后重试。`;
    }
  }
  return '榜单服务暂不可用，请检查网络或稍后重试。';
}

// ---------------------------------------------------------------------------
// 场景
// ---------------------------------------------------------------------------

export class RankingScene extends Phaser.Scene {
  private generation = 0;
  private requestSeq = 0;
  private abortController: AbortController | null = null;
  private transitioning = false;
  private dialogOpen = false;
  private unsubscribeAccount: (() => void) | null = null;

  private tab: RankingTab = 'overall';
  private status: RankingStatus = 'loading';
  private errorMessage: string | null = null;
  private nan = 1;
  private difficulty: Difficulty = '基础';
  /** 用户是否已手动切过关卡；未手动切过时，登录/导入等账号变化后默认关卡跟随推荐前沿。 */
  private levelTouched = false;
  /** 当前展示/调试页码：loading 时为请求页；ready 空榜与 error 时为 0；ready 有数据时 1..totalPages。 */
  private page = 1;
  /** 下一次请求要用的页码（刷新 / 重试沿用；切 tab、切关、切难度时重置为 1）。 */
  private reqPage = 1;
  private total = 0;
  private totalPages = 0;
  private rows: RankingRow[] = [];
  private me: RankingRow | null = null;
  private generatedAt: string | null = null;

  private pickerOpen = false;
  private pickerRoot: Phaser.GameObjects.Container | null = null;
  private pickerButtons: { nan: number; handle: ButtonHandle }[] = [];
  private pickerCloseButton?: ButtonHandle;

  private backButton?: ButtonHandle;
  private tabOverall?: ButtonHandle;
  private tabLevel?: ButtonHandle;
  private refreshButton?: ButtonHandle;
  private accountButton?: ButtonHandle;
  private prevPage?: ButtonHandle;
  private nextPage?: ButtonHandle;
  private retryButton?: ButtonHandle;
  private prevLevel?: ButtonHandle;
  private nextLevel?: ButtonHandle;
  private levelPicker?: ButtonHandle;
  private difficultyButtons = new Map<Difficulty, ButtonHandle>();

  private pageText?: Phaser.GameObjects.Text;
  private topHint?: Phaser.GameObjects.Text;
  private overallInfo?: Phaser.GameObjects.Text;
  private levelTitle?: Phaser.GameObjects.Text;
  private levelHint?: Phaser.GameObjects.Text;
  private accountSummary?: Phaser.GameObjects.Text;
  private meText?: Phaser.GameObjects.Text;
  private tableRoot: Phaser.GameObjects.Container | null = null;
  private spinner: Phaser.GameObjects.Graphics | null = null;

  constructor() {
    super('RankingScene');
  }

  init(): void {
    this.transitioning = false;
    this.dialogOpen = false;
    this.unsubscribeAccount = null;
    this.abortController = null;
    this.tab = 'overall';
    this.status = 'loading';
    this.errorMessage = null;
    this.nan = 1;
    this.difficulty = '基础';
    this.levelTouched = false;
    this.page = 1;
    this.reqPage = 1;
    this.total = 0;
    this.totalPages = 0;
    this.rows = [];
    this.me = null;
    this.generatedAt = null;
    this.pickerOpen = false;
    this.pickerRoot = null;
    this.pickerButtons = [];
    this.pickerCloseButton = undefined;
    this.backButton = undefined;
    this.tabOverall = undefined;
    this.tabLevel = undefined;
    this.refreshButton = undefined;
    this.accountButton = undefined;
    this.prevPage = undefined;
    this.nextPage = undefined;
    this.retryButton = undefined;
    this.prevLevel = undefined;
    this.nextLevel = undefined;
    this.levelPicker = undefined;
    this.difficultyButtons = new Map();
    this.pageText = undefined;
    this.topHint = undefined;
    this.overallInfo = undefined;
    this.levelTitle = undefined;
    this.levelHint = undefined;
    this.accountSummary = undefined;
    this.meText = undefined;
    this.tableRoot = null;
    this.spinner = null;
  }

  create(): void {
    resetDebugScene('RankingScene', '西行榜');
    this.generation += 1;
    this.cameras.main.setBackgroundColor('#06121f');
    this.cameras.main.fadeIn(220, 6, 17, 31);
    audio.attach(this);
    audio.playBgm('menu');

    this.nan = this.defaultNan();
    this.buildBackdrop();
    createScreenFrame(this, { alpha: 0.34 });
    this.buildHeader();
    this.buildPanel();
    this.buildTopControls();
    this.buildLevelControls();
    this.buildPagination();
    this.buildMeBar();
    this.renderTabs();
    this.renderDifficultyButtons();
    this.updateLevelLabel();
    this.updateLevelControlsVisibility();
    this.updateAccountUi();
    this.setupInput();
    this.setupAccountSubscription();
    this.updateDebug();
    void this.loadRanking();
  }

  // -------------------------------------------------------------------------
  // 账号 / 默认关卡
  // -------------------------------------------------------------------------

  private defaultNan(): number {
    const service = runtime.account;
    const store = runtime.saveStore;
    if (!service || !store) return 1;
    try {
      const state = service.state;
      if (state.phase !== 'authenticated' || !state.user) return 1;
      const recommended = getRecommendedNanV3(store.loadV3());
      return Phaser.Math.Clamp(Math.round(recommended), 1, TOTAL_LEVELS);
    } catch {
      return 1;
    }
  }

  private accountState(): Readonly<AccountState> {
    const service = runtime.account;
    if (!service) {
      return {
        phase: 'guest',
        user: null,
        sync: 'guest',
        serviceAvailable: false,
        error: null,
        lastSyncedAt: null,
      };
    }
    try {
      return service.state;
    } catch {
      return {
        phase: 'guest',
        user: null,
        sync: 'guest',
        serviceAvailable: false,
        error: null,
        lastSyncedAt: null,
      };
    }
  }

  private setupAccountSubscription(): void {
    const service = runtime.account;
    if (!service) return;
    try {
      this.unsubscribeAccount = service.subscribe(() => {
        if (!this.sys.isActive()) return;
        this.handleAccountStateChange();
      });
    } catch {
      this.unsubscribeAccount = null;
    }
  }

  private handleAccountStateChange(): void {
    this.updateAccountUi();
    this.updateDebug();
  }

  private updateAccountUi(): void {
    const state = this.accountState();
    const user = state.user;
    let summary = '游客浏览';
    if (state.phase === 'checking') summary = '账号检查中…';
    else if (state.phase === 'expired') summary = '登录已过期';
    else if (state.phase === 'authenticated' && user) summary = `行者：${user.nickname}`;
    this.accountSummary?.setText(summary);

    let accountLabel = '登录/注册';
    if (state.phase === 'expired') accountLabel = '重新登录';
    else if (state.phase === 'authenticated' && user) accountLabel = '账号设置';
    this.accountButton?.setLabel(accountLabel);

    this.updateTopHint();
    this.updateMeBar();
  }

  private updateTopHint(): void {
    if (!this.topHint) return;
    const state = this.accountState();
    let text = '成绩以服务器同步为准 · 公开榜单';
    let warn = false;
    if (this.status === 'ready' && this.generatedAt) {
      const clock = formatClockTime(this.generatedAt);
      if (clock) text = `成绩以服务器同步为准 · 更新于 ${clock}`;
    }
    if (state.phase === 'expired') {
      text = '登录已过期，请重新登录后继续同步';
      warn = true;
    } else if (state.phase === 'authenticated') {
      if (state.sync === 'pending') {
        text = '本机有成绩待同步，同步后榜单更新';
        warn = true;
      } else if (state.sync === 'offline') {
        text = '当前离线，本机有成绩待同步，同步后榜单更新';
        warn = true;
      } else if (state.sync === 'error') {
        text = '成绩同步失败，本机有成绩待同步，同步后榜单更新';
        warn = true;
      } else if (state.sync === 'syncing') {
        text = '正在同步成绩，榜单稍后更新';
        warn = true;
      }
    }
    this.topHint.setText(text);
    this.topHint.setColor(warn ? '#ffd28a' : CSS.mist);
    this.topHint.setAlpha(warn ? 0.98 : 0.86);
  }

  private updateMeBar(): void {
    if (!this.meText) return;
    const state = this.accountState();
    const user = state.user;
    let message: string;
    if (state.phase === 'authenticated' && user) {
      if (!user.rankingVisible) {
        message = '你已关闭上榜，可在账号设置开启';
      } else if (this.status === 'loading') {
        message = '正在读取我的名次…';
      } else if (this.status === 'error') {
        message = '榜单读取失败，暂时无法显示我的名次';
      } else if (this.me) {
        message = this.formatMeLine(this.me);
      } else if (this.tab === 'overall') {
        message = '尚未上榜，通关任意一难后即可上榜';
      } else {
        message = '本关尚未上榜，通关并同步后即可上榜';
      }
    } else if (state.phase === 'expired') {
      message = '登录已过期，本机账号存档保留 · 请重新登录后参与排名';
    } else if (state.phase === 'checking') {
      message = '正在检查账号状态…';
    } else {
      message = '游客可看榜 · 登录/注册后参与排名';
    }
    this.fitText(this.meText, message, ME_TEXT_MAX);
  }

  private formatMeLine(me: RankingRow): string {
    const nickname = me.nickname || '—';
    if (this.tab === 'overall') {
      return `我的名次：第 ${me.rank} 名 · ${nickname} · 荣誉 ${me.honor ?? 0} · 星数 ${me.totalStars ?? 0}/${STAR_MAX}`;
    }
    const time = formatLocalDateTime(me.achievedAt);
    return `我的名次：第 ${me.rank} 名 · ${nickname} · ${starGlyphs(me.stars)} · 达成 ${time || '—'}`;
  }

  private openAccount(): void {
    if (this.dialogOpen || this.transitioning) return;
    this.closePicker(false);
    if (this.pickerRoot) return;
    audio.playSfx('ui-click');
    const state = this.accountState();
    const initialView = state.phase === 'authenticated' && state.user ? 'profile' : 'login';
    openAccountDialog({
      initialView,
      onOpen: () => {
        this.dialogOpen = true;
        this.setSceneInputEnabled(false);
      },
      onClose: () => {
        this.dialogOpen = false;
        if (!this.sys.isActive()) return;
        this.setSceneInputEnabled(true);
        this.updateAccountUi();
        this.updateDebug();
      },
      onAuthChange: () => {
        if (!this.sys.isActive()) return;
        this.applyDefaultLevelIfUntouched();
        this.updateAccountUi();
        void this.loadRanking();
      },
    });
    // 兜底：若弹层此前已由外部打开而未触发本次 onOpen，则同样暂停本场景输入。
    if (!this.dialogOpen && isAccountDialogOpen()) {
      this.dialogOpen = true;
      this.setSceneInputEnabled(false);
    }
  }

  private setSceneInputEnabled(enabled: boolean): void {
    this.input.enabled = enabled;
    const keyboard = this.input.keyboard;
    if (!keyboard) return;
    keyboard.enabled = enabled;
    if (!enabled) {
      try {
        keyboard.resetKeys();
      } catch {
        // 忽略：键盘插件重置失败不影响输入禁用。
      }
    }
  }

  // -------------------------------------------------------------------------
  // 背景 / 头部 / 主面板
  // -------------------------------------------------------------------------

  private buildBackdrop(): void {
    if (this.textures.exists(TEX.rpgMenuBg)) {
      this.add
        .image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.rpgMenuBg)
        .setDisplaySize(GAME_WIDTH, GAME_HEIGHT)
        .setAlpha(0.34);
    }
    const shade = this.add.graphics();
    shade.fillGradientStyle(0x05111d, 0x05111d, 0x081c2e, 0x081c2e, 0.74);
    shade.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    shade.fillStyle(0x1a2a4a, 0.22);
    shade.fillCircle(170, 190, 280);
    shade.fillStyle(0xffcf7a, 0.05);
    shade.fillCircle(1040, 150, 320);
    shade.fillStyle(0x10263a, 0.3);
    shade.fillCircle(1120, 600, 300);
    addMotes(this, { count: 14, seed: 20261231, tint: 0xffd77a, minY: 90, maxY: 680, alpha: 0.24 });
  }

  private buildHeader(): void {
    this.backButton = createButton(this, {
      x: 90,
      y: 46,
      width: 128,
      height: 42,
      label: '返回山门',
      variant: 'ghost',
      fontSize: 20,
      plain: true,
      onClick: () => this.goMenu(),
    });
    this.backButton.container.setDepth(30);

    this.add
      .text(640, 37, spaced('西行榜'), {
        fontFamily: FONTS.title,
        fontSize: '34px',
        fontStyle: 'bold',
        color: CSS.goldPale,
      })
      .setOrigin(0.5)
      .setShadow(0, 2, 'rgba(0,0,0,0.62)', 6)
      .setDepth(30);

    const deco = this.add.graphics().setDepth(29);
    drawDiamond(deco, 548, 38, 4, COLORS.gold, 0.8);
    drawDiamond(deco, 732, 38, 4, COLORS.gold, 0.8);
    deco.lineStyle(1, COLORS.gold, 0.42);
    deco.beginPath();
    deco.moveTo(562, 38);
    deco.lineTo(594, 38);
    deco.moveTo(686, 38);
    deco.lineTo(718, 38);
    deco.strokePath();

    this.add
      .text(640, 68, spaced('问道者名录', ' '), {
        fontFamily: FONTS.body,
        fontSize: '13px',
        color: '#e3d2a8',
      })
      .setOrigin(0.5)
      .setAlpha(0.82)
      .setDepth(30);

    this.accountSummary = this.add
      .text(SAFE_RIGHT, 46, '游客浏览', {
        fontFamily: FONTS.body,
        fontSize: '14px',
        color: '#e9d7a8',
      })
      .setOrigin(1, 0.5)
      .setAlpha(0.92)
      .setDepth(30);
  }

  private buildPanel(): void {
    const g = this.add.graphics().setDepth(5);
    drawPanel(g, {
      x: 40,
      y: 82,
      width: 1200,
      height: 614,
      fill: COLORS.ink,
      fillAlpha: 0.94,
      border: COLORS.gold,
      borderAlpha: 0.86,
      borderWidth: 2,
      radius: 18,
      shadow: true,
      shadowAlpha: 0.42,
      innerBorder: true,
      innerBorderAlpha: 0.3,
      innerInset: 8,
      corners: true,
      cornerLength: 18,
    });

    // 顶栏下分隔
    g.lineStyle(1, COLORS.gold, 0.16);
    g.beginPath();
    g.moveTo(SAFE_LEFT, 150);
    g.lineTo(SAFE_RIGHT, 150);
    g.strokePath();
    drawDiamond(g, 640, 150, 3, COLORS.gold, 0.5);

    // 我的名次条底
    g.fillStyle(0x0e2740, 0.9);
    g.fillRoundedRect(ME_BAR.x, ME_BAR.y, ME_BAR.width, ME_BAR.height, 10);
    g.lineStyle(1.2, COLORS.gold, 0.32);
    g.strokeRoundedRect(ME_BAR.x, ME_BAR.y, ME_BAR.width, ME_BAR.height, 10);
    drawDiamond(g, 80, 591, 4.5, COLORS.goldBright, 0.85);
  }

  private buildTopControls(): void {
    this.refreshButton = createButton(this, {
      x: 1166,
      y: ROW1_Y,
      width: 100,
      height: 40,
      label: '刷新',
      variant: 'ghost',
      fontSize: 17,
      plain: true,
      onClick: () => this.refresh(),
    });
    this.refreshButton.container.setDepth(30);

    this.topHint = this.add
      .text(336, ROW1_Y, '成绩以服务器同步为准 · 公开榜单', {
        fontFamily: FONTS.body,
        fontSize: '13px',
        color: CSS.mist,
      })
      .setOrigin(0, 0.5)
      .setAlpha(0.86)
      .setDepth(20);

    this.overallInfo = this.add
      .text(
        SAFE_LEFT,
        ROW2_Y,
        `星数满分 ${STAR_MAX}（${TOTAL_LEVELS} 难 × ${DIFFICULTY_ORDER.length} 难度 × 5 星）· 通关难度满分 ${CLEARED_MAX}（${TOTAL_LEVELS} 难 × ${DIFFICULTY_ORDER.length} 难度）· 每页 ${PAGE_SIZE} 位`,
        {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: '#b9c9da',
        },
      )
      .setOrigin(0, 0.5)
      .setDepth(20)
      .setAlpha(0.92);
  }

  private buildLevelControls(): void {
    this.prevLevel = createButton(this, {
      x: 398,
      y: ROW2_Y,
      width: 92,
      height: 36,
      label: '上一难',
      variant: 'ghost',
      fontSize: 15,
      plain: true,
      onClick: () => this.stepLevel(-1),
    });
    this.nextLevel = createButton(this, {
      x: 846,
      y: ROW2_Y,
      width: 92,
      height: 36,
      label: '下一难',
      variant: 'ghost',
      fontSize: 15,
      plain: true,
      onClick: () => this.stepLevel(1),
    });
    this.levelPicker = createButton(this, {
      x: 966,
      y: ROW2_Y,
      width: 100,
      height: 36,
      label: '选关',
      variant: 'ghost',
      fontSize: 15,
      plain: true,
      onClick: () => this.openPicker(),
    });
    this.prevLevel.container.setDepth(30);
    this.nextLevel.container.setDepth(30);
    this.levelPicker.container.setDepth(30);

    this.levelTitle = this.add
      .text(622, ROW2_Y, '', {
        fontFamily: FONTS.title,
        fontSize: '17px',
        fontStyle: 'bold',
        color: '#ffe9b8',
      })
      .setOrigin(0.5)
      .setDepth(20)
      .setShadow(0, 1, 'rgba(0,0,0,0.5)', 3);

    this.levelHint = this.add
      .text(SAFE_RIGHT, ROW2_Y, '达成时间以服务器记录为准', {
        fontFamily: FONTS.body,
        fontSize: '12px',
        color: CSS.mist,
      })
      .setOrigin(1, 0.5)
      .setAlpha(0.82)
      .setDepth(20);
  }

  private buildPagination(): void {
    this.prevPage = createButton(this, {
      x: 480,
      y: PAGER_Y,
      width: 136,
      height: 38,
      label: '上一页',
      variant: 'ghost',
      fontSize: 17,
      plain: true,
      enabled: false,
      onClick: () => this.goPage(this.page - 1),
    });
    this.nextPage = createButton(this, {
      x: 800,
      y: PAGER_Y,
      width: 136,
      height: 38,
      label: '下一页',
      variant: 'ghost',
      fontSize: 17,
      plain: true,
      enabled: false,
      onClick: () => this.goPage(this.page + 1),
    });
    this.prevPage.container.setDepth(30);
    this.nextPage.container.setDepth(30);

    this.pageText = this.add
      .text(640, PAGER_Y, '', {
        fontFamily: FONTS.body,
        fontSize: '15px',
        color: CSS.cream,
      })
      .setOrigin(0.5)
      .setDepth(20);

    this.retryButton = createButton(this, {
      x: 640,
      y: RETRY_Y,
      width: 168,
      height: 42,
      label: '重试',
      variant: 'primary',
      fontSize: 18,
      onClick: () => this.refresh(),
    });
    this.retryButton.container.setDepth(32);
    this.retryButton.setVisible(false);
  }

  private buildMeBar(): void {
    this.meText = this.add
      .text(ME_TEXT_X, 591, '', {
        fontFamily: FONTS.body,
        fontSize: '15px',
        color: '#f4e7c8',
      })
      .setOrigin(0, 0.5)
      .setDepth(20);

    this.accountButton = createButton(this, {
      x: ACCOUNT_BTN.x,
      y: ACCOUNT_BTN.y,
      width: ACCOUNT_BTN.width,
      height: ACCOUNT_BTN.height,
      label: '登录/注册',
      variant: 'ghost',
      fontSize: 14,
      plain: true,
      onClick: () => this.openAccount(),
    });
    this.accountButton.container.setDepth(40);
  }

  private renderTabs(): void {
    this.tabOverall?.destroy();
    this.tabLevel?.destroy();
    this.tabOverall = createButton(this, {
      x: 124,
      y: ROW1_Y,
      width: 120,
      height: 40,
      label: '总榜',
      variant: this.tab === 'overall' ? 'gold' : 'ghost',
      fontSize: 18,
      plain: true,
      onClick: () => this.setTab('overall'),
    });
    this.tabLevel = createButton(this, {
      x: 254,
      y: ROW1_Y,
      width: 120,
      height: 40,
      label: '单关榜',
      variant: this.tab === 'level' ? 'gold' : 'ghost',
      fontSize: 18,
      plain: true,
      onClick: () => this.setTab('level'),
    });
    this.tabOverall.container.setDepth(30);
    this.tabLevel.container.setDepth(30);
  }

  private renderDifficultyButtons(): void {
    for (const handle of this.difficultyButtons.values()) handle.destroy();
    this.difficultyButtons.clear();
    DIFFICULTY_ORDER.forEach((difficulty, index) => {
      const handle = createButton(this, {
        x: 106 + index * 92,
        y: ROW2_Y,
        width: 84,
        height: 36,
        label: difficulty,
        variant: this.difficulty === difficulty ? 'gold' : 'ghost',
        fontSize: 15,
        plain: true,
        onClick: () => this.setDifficulty(difficulty),
      });
      handle.container.setDepth(30);
      handle.setVisible(this.tab === 'level');
      this.difficultyButtons.set(difficulty, handle);
    });
  }

  private updateLevelControlsVisibility(): void {
    const showLevel = this.tab === 'level';
    this.overallInfo?.setVisible(!showLevel);
    this.prevLevel?.setVisible(showLevel);
    this.nextLevel?.setVisible(showLevel);
    this.levelPicker?.setVisible(showLevel);
    this.levelTitle?.setVisible(showLevel);
    this.levelHint?.setVisible(showLevel);
    for (const handle of this.difficultyButtons.values()) handle.setVisible(showLevel);
  }

  private updateLevelLabel(): void {
    const name = runtime.bank?.getLevel(this.nan)?.name ?? '';
    this.levelTitle?.setText(name ? `第 ${pad2(this.nan)} 难 · ${name}` : `第 ${pad2(this.nan)} 难`);
    const hasPrev = this.nan > 1;
    const hasNext = this.nan < TOTAL_LEVELS;
    this.prevLevel?.setEnabled(hasPrev);
    this.prevLevel?.container.setAlpha(hasPrev ? 1 : 0.46);
    this.nextLevel?.setEnabled(hasNext);
    this.nextLevel?.container.setAlpha(hasNext ? 1 : 0.46);
  }

  // -------------------------------------------------------------------------
  // 输入
  // -------------------------------------------------------------------------

  private setupInput(): void {
    this.input.topOnly = true;
    this.input.enabled = true;
    const keyboard = this.input.keyboard;
    if (keyboard) {
      keyboard.enabled = true;
      keyboard.on('keydown', this.handleKey, this);
    }
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.handleShutdown, this);
  }

  private handleKey(event: KeyboardEvent): void {
    if (this.transitioning || this.dialogOpen || event.repeat) return;
    if (event.key === 'Escape' || event.key === 'Backspace') {
      event.preventDefault();
      if (this.pickerRoot) this.closePicker();
      else this.goMenu();
    }
  }

  private goMenu(): void {
    if (this.transitioning || this.dialogOpen) return;
    if (this.pickerRoot) {
      this.closePicker();
      return;
    }
    this.transitioning = true;
    this.scene.start('MainMenuScene', {});
  }

  private handleShutdown(): void {
    this.generation += 1;
    this.requestSeq += 1;
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // 忽略中止异常
      }
      this.abortController = null;
    }
    this.input.keyboard?.off('keydown', this.handleKey, this);
    if (this.unsubscribeAccount) {
      try {
        this.unsubscribeAccount();
      } catch {
        // 忽略取消订阅异常
      }
      this.unsubscribeAccount = null;
    }
    if (this.spinner) {
      this.tweens.killTweensOf(this.spinner);
      this.spinner = null;
    }
    if (this.dialogOpen) {
      this.dialogOpen = false;
      closeAccountDialog();
    }
    if (this.pickerRoot) {
      this.tweens.killTweensOf(this.pickerRoot);
      this.pickerRoot.destroy(true);
      this.pickerRoot = null;
      this.pickerButtons = [];
      this.pickerCloseButton = undefined;
      this.pickerOpen = false;
    }
  }

  // -------------------------------------------------------------------------
  // 排行查询
  // -------------------------------------------------------------------------

  private async fetchRanking(query: RankingQuery, signal: AbortSignal): Promise<ParsedRanking> {
    const params = new URLSearchParams();
    if (query.tab === 'level') {
      params.set('nan', String(query.nan));
      params.set('difficulty', query.difficulty);
    }
    params.set('page', String(query.page));
    params.set('pageSize', String(PAGE_SIZE));
    const endpoint = query.tab === 'overall' ? '/api/rankings/overall' : '/api/rankings/level';
    const url = `${endpoint}?${params.toString()}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      });
    } catch {
      throw new RankingFetchError('network');
    }
    if (!response.ok) throw new RankingFetchError('http', response.status);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new RankingFetchError('parse');
    }
    return parseRankingResponse(body, query);
  }

  private async loadRanking(): Promise<void> {
    const generation = this.generation;
    this.requestSeq += 1;
    const seq = this.requestSeq;
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // 忽略旧请求中止异常
      }
    }
    const controller = new AbortController();
    this.abortController = controller;
    const requestPage = Math.max(1, this.reqPage);
    this.reqPage = requestPage;
    const query: RankingQuery = {
      tab: this.tab,
      page: requestPage,
      nan: this.nan,
      difficulty: this.difficulty,
    };
    let timedOut = false;
    const timeoutHandle = window.setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        // 忽略超时中止异常
      }
    }, FETCH_TIMEOUT_MS);

    // loading：清空旧行与本人数据（不展示过期/假数据）；切页时保留 total/totalPages 以维持分页禁用逻辑。
    this.status = 'loading';
    this.errorMessage = null;
    this.rows = [];
    this.me = null;
    this.generatedAt = null;
    this.page = requestPage;
    this.renderTable();
    this.updatePaginationUi();
    this.updateTopHint();
    this.updateMeBar();
    this.updateDebug();

    try {
      const parsed = await this.fetchRanking(query, controller.signal);
      if (generation !== this.generation || seq !== this.requestSeq || !this.sys.isActive()) return;
      this.applyResponse(parsed, requestPage);
    } catch (error) {
      if (generation !== this.generation || seq !== this.requestSeq || !this.sys.isActive()) return;
      this.applyError(describeFetchError(error, timedOut), requestPage);
    } finally {
      window.clearTimeout(timeoutHandle);
      if (this.abortController === controller) this.abortController = null;
    }
  }

  private applyResponse(parsed: ParsedRanking, requestPage: number): void {
    // 数据在请求期间缩水：服务端对 page>totalPages 返回空行，这里回退到最后一页重新拉取。
    if (parsed.totalPages > 0 && parsed.page > parsed.totalPages) {
      if (parsed.totalPages !== requestPage) {
        this.reqPage = parsed.totalPages;
        void this.loadRanking();
        return;
      }
    }
    this.status = 'ready';
    this.errorMessage = null;
    this.total = parsed.total;
    this.totalPages = parsed.totalPages;
    this.page = parsed.totalPages > 0 ? Phaser.Math.Clamp(parsed.page, 1, parsed.totalPages) : 0;
    this.reqPage = this.page > 0 ? this.page : 1;
    this.rows = parsed.rows;
    this.me = parsed.me;
    this.generatedAt = parsed.generatedAt || null;
    this.renderTable();
    this.updatePaginationUi();
    this.updateTopHint();
    this.updateMeBar();
    this.updateDebug();
  }

  private applyError(message: string, requestPage: number): void {
    this.status = 'error';
    this.errorMessage = message;
    this.rows = [];
    this.me = null;
    this.total = 0;
    this.totalPages = 0;
    this.page = 0;
    this.generatedAt = null;
    // 重试沿用出错时的页码；空榜/失败后 debug.page = 0，满足 page ≤ totalPages。
    this.reqPage = Math.max(1, requestPage);
    this.renderTable();
    this.updatePaginationUi();
    this.updateTopHint();
    this.updateMeBar();
    this.updateDebug();
  }

  private refresh(): void {
    if (this.transitioning || this.dialogOpen) return;
    audio.playSfx('ui-click');
    this.reqPage = Math.max(1, this.reqPage);
    void this.loadRanking();
  }

  private goPage(target: number): void {
    if (this.transitioning || this.dialogOpen || this.status !== 'ready') return;
    if (this.totalPages <= 1) return;
    const next = Phaser.Math.Clamp(Math.round(target), 1, this.totalPages);
    if (next === this.page) return;
    audio.playSfx('ui-click');
    this.reqPage = next;
    void this.loadRanking();
  }

  private resetListData(): void {
    this.rows = [];
    this.me = null;
    this.total = 0;
    this.totalPages = 0;
    this.generatedAt = null;
    this.errorMessage = null;
    this.status = 'loading';
    this.page = 1;
    this.reqPage = 1;
  }

  private setTab(next: RankingTab): void {
    if (this.transitioning || this.dialogOpen || this.tab === next) return;
    audio.playSfx('ui-click');
    this.tab = next;
    this.resetListData();
    this.renderTabs();
    this.updateLevelControlsVisibility();
    this.updateLevelLabel();
    void this.loadRanking();
  }

  private setDifficulty(next: Difficulty): void {
    if (this.transitioning || this.dialogOpen || this.tab !== 'level' || this.difficulty === next) return;
    audio.playSfx('ui-click');
    this.difficulty = next;
    this.resetListData();
    this.renderDifficultyButtons();
    this.updateLevelControlsVisibility();
    void this.loadRanking();
  }

  private stepLevel(delta: number): void {
    if (this.transitioning || this.dialogOpen) return;
    const next = Phaser.Math.Clamp(this.nan + delta, 1, TOTAL_LEVELS);
    if (next === this.nan) return;
    audio.playSfx('ui-click');
    this.setLevel(next);
  }

  private setLevel(nextNan: number): void {
    if (this.transitioning || this.dialogOpen) return;
    const next = Phaser.Math.Clamp(Math.round(nextNan), 1, TOTAL_LEVELS);
    if (next === this.nan) return;
    this.levelTouched = true;
    this.nan = next;
    this.resetListData();
    this.updateLevelLabel();
    if (this.tab !== 'level') {
      this.tab = 'level';
      this.renderTabs();
      this.updateLevelControlsVisibility();
    }
    void this.loadRanking();
  }

  /**
   * 未手动切过关卡时，账号变化（登录 / 导入 / 退出）后把默认关卡调整为当前身份的推荐前沿：
   * 已登录 → getRecommendedNanV3；游客 / 过期 → 1。已手动切过关卡则保持用户选择。
   */
  private applyDefaultLevelIfUntouched(): void {
    if (this.levelTouched) return;
    const next = this.defaultNan();
    if (next === this.nan) return;
    this.nan = next;
    this.updateLevelLabel();
  }

  // -------------------------------------------------------------------------
  // 选关盘（9×9）
  // -------------------------------------------------------------------------

  private openPicker(): void {
    if (this.pickerRoot || this.transitioning || this.dialogOpen || this.tab !== 'level') return;
    audio.playSfx('ui-click');
    const root = this.add.container(0, 0).setDepth(300);

    const dim = this.add.graphics();
    dim.fillStyle(0x020a12, 0.76);
    dim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(dim);

    // 全屏拦截点击：点在选关面板外 → 关闭；点在面板空白处 → 不关闭。
    const blockZone = this.add.zone(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT).setOrigin(0.5);
    blockZone.setInteractive();
    blockZone.on('pointerup', (pointer: Phaser.Input.Pointer) => {
      if (!this.pickerRoot) return;
      const inside =
        pointer.x >= PICKER.x &&
        pointer.x <= PICKER.x + PICKER.width &&
        pointer.y >= PICKER.y &&
        pointer.y <= PICKER.y + PICKER.height;
      if (!inside) this.closePicker();
    });
    root.add(blockZone);

    const panel = this.add.graphics();
    drawPanel(panel, {
      x: PICKER.x,
      y: PICKER.y,
      width: PICKER.width,
      height: PICKER.height,
      fill: COLORS.ink,
      fillAlpha: 0.985,
      border: COLORS.gold,
      borderAlpha: 0.9,
      borderWidth: 2,
      radius: 16,
      shadow: true,
      shadowAlpha: 0.5,
      innerBorder: true,
      innerBorderAlpha: 0.32,
      innerInset: 8,
      corners: true,
      cornerLength: 16,
    });
    root.add(panel);

    root.add(
      this.add
        .text(640, 114, spaced('选关盘'), {
          fontFamily: FONTS.title,
          fontSize: '24px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0.5)
        .setShadow(0, 2, 'rgba(0,0,0,0.55)', 5),
    );
    root.add(
      this.add
        .text(640, 142, '九九八十一难 · 点击难号立即切换', {
          fontFamily: FONTS.body,
          fontSize: '12.5px',
          color: CSS.mist,
        })
        .setOrigin(0.5)
        .setAlpha(0.9),
    );
    const rule = this.add.graphics();
    rule.lineStyle(1, COLORS.gold, 0.42);
    rule.beginPath();
    rule.moveTo(430, 158);
    rule.lineTo(620, 158);
    rule.moveTo(660, 158);
    rule.lineTo(850, 158);
    rule.strokePath();
    drawDiamond(rule, 640, 158, 4, COLORS.gold, 0.8);
    root.add(rule);

    this.pickerButtons = [];
    for (let level = 1; level <= TOTAL_LEVELS; level += 1) {
      const index = level - 1;
      const col = index % PICKER_COLS;
      const rowIndex = Math.floor(index / PICKER_COLS);
      const x = PICKER_GRID_LEFT + PICKER_BTN / 2 + col * (PICKER_BTN + PICKER_GAP);
      const y = PICKER_GRID_TOP_CENTER + rowIndex * (PICKER_BTN + PICKER_GAP);
      const handle = createButton(this, {
        x,
        y,
        width: PICKER_BTN,
        height: PICKER_BTN,
        label: String(level),
        variant: level === this.nan ? 'gold' : 'ghost',
        fontSize: 16,
        plain: true,
        parent: root,
        onClick: () => this.selectLevelFromPicker(level),
      });
      this.pickerButtons.push({ nan: level, handle });
    }
    this.pickerCloseButton = createButton(this, {
      x: 640,
      y: 655,
      width: 140,
      height: 38,
      label: '关闭',
      variant: 'ghost',
      fontSize: 16,
      plain: true,
      parent: root,
      onClick: () => this.closePicker(),
    });

    root.setAlpha(0);
    this.tweens.add({ targets: root, alpha: 1, duration: 120, ease: 'Sine.easeOut' });
    this.pickerRoot = root;
    this.pickerOpen = true;
    this.updateDebug();
  }

  private closePicker(playSfx = true): void {
    if (!this.pickerRoot) {
      if (this.pickerOpen) {
        this.pickerOpen = false;
        this.updateDebug();
      }
      return;
    }
    if (playSfx) audio.playSfx('ui-cancel');
    this.tweens.killTweensOf(this.pickerRoot);
    this.pickerRoot.destroy(true);
    this.pickerRoot = null;
    this.pickerButtons = [];
    this.pickerCloseButton = undefined;
    this.pickerOpen = false;
    if (this.sys.isActive()) this.updateDebug();
  }

  private selectLevelFromPicker(level: number): void {
    const changed = level !== this.nan;
    this.closePicker(false);
    if (!changed) {
      audio.playSfx('ui-cancel');
      return;
    }
    audio.playSfx('ui-confirm');
    this.setLevel(level);
  }

  // -------------------------------------------------------------------------
  // 表格渲染
  // -------------------------------------------------------------------------

  private fitText(text: Phaser.GameObjects.Text, content: string, maxWidth: number): Phaser.GameObjects.Text {
    text.setText(content);
    if (text.width <= maxWidth) return text;
    const chars = Array.from(content);
    while (chars.length > 1) {
      chars.pop();
      text.setText(`${chars.join('').trimEnd()}…`);
      if (text.width <= maxWidth) break;
    }
    return text;
  }

  private addFittedText(
    root: Phaser.GameObjects.Container,
    x: number,
    y: number,
    content: string,
    maxWidth: number,
    style: Phaser.Types.GameObjects.Text.TextStyle,
    originX = 0,
    originY = 0.5,
  ): Phaser.GameObjects.Text {
    const text = this.add.text(x, y, '', style).setOrigin(originX, originY);
    this.fitText(text, content, maxWidth);
    root.add(text);
    return text;
  }

  private drawRankBadge(g: Phaser.GameObjects.Graphics, x: number, y: number, rank: number): void {
    if (rank < 1 || rank > 3) return;
    const fill = rank === 1 ? 0x6d4a10 : rank === 2 ? 0x3f4d5c : 0x5c3b22;
    const stroke = rank === 1 ? 0xffd76b : rank === 2 ? 0xc9d6e4 : 0xe0a06a;
    g.fillStyle(fill, 0.96);
    g.fillCircle(x, y, 13.5);
    g.lineStyle(1.4, stroke, 0.95);
    g.strokeCircle(x, y, 13.5);
  }

  private renderTable(): void {
    if (this.spinner) {
      this.tweens.killTweensOf(this.spinner);
      this.spinner = null;
    }
    this.tableRoot?.destroy(true);
    const root = this.add.container(0, 0).setDepth(10);
    this.tableRoot = root;
    this.retryButton?.setVisible(this.status === 'error');
    if (this.status === 'loading') {
      this.renderLoading(root);
      return;
    }
    if (this.status === 'error') {
      this.renderError(root);
      return;
    }
    if (this.rows.length === 0) {
      if (this.total === 0) this.renderEmpty(root);
      else this.renderEmptyPage(root);
      return;
    }
    this.renderReady(root);
  }

  private renderLoading(root: Phaser.GameObjects.Container): void {
    const spinner = this.add.graphics().setPosition(640, 344);
    spinner.lineStyle(2.5, 0xd4a017, 0.24);
    spinner.strokeCircle(0, 0, 18);
    spinner.lineStyle(3, 0xffd76b, 0.95);
    spinner.beginPath();
    spinner.arc(0, 0, 18, -Math.PI * 0.5, Math.PI * 0.5);
    spinner.strokePath();
    this.spinner = spinner;
    this.tweens.add({ targets: spinner, angle: 360, duration: 900, repeat: -1 });
    root.add(spinner);
    root.add(
      this.add
        .text(640, 388, '正在查阅榜单…', {
          fontFamily: FONTS.title,
          fontSize: '18px',
          fontStyle: 'bold',
          color: CSS.goldPale,
        })
        .setOrigin(0.5),
    );
    const subtitle =
      this.tab === 'overall'
        ? '正在汇总全服行者成绩'
        : `正在读取第 ${pad2(this.nan)} 难 · ${this.difficulty}榜`;
    root.add(
      this.add
        .text(640, 418, subtitle, {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: CSS.mist,
        })
        .setOrigin(0.5)
        .setAlpha(0.86),
    );
  }

  private renderEmpty(root: Phaser.GameObjects.Container): void {
    const g = this.add.graphics();
    g.lineStyle(1.5, 0xd4a017, 0.36);
    g.strokeCircle(640, 340, 42);
    g.lineStyle(1, 0xd4a017, 0.18);
    g.strokeCircle(640, 340, 52);
    root.add(g);
    root.add(
      this.add
        .text(640, 340, '榜', {
          fontFamily: FONTS.kai,
          fontSize: '36px',
          fontStyle: 'bold',
          color: '#d9b45c',
        })
        .setOrigin(0.5)
        .setAlpha(0.9),
    );
    const message =
      this.tab === 'overall'
        ? '尚无玩家上榜 · 完成任意一难并同步后即可留名'
        : '本关尚无记录 · 完成本关并同步后即可留名';
    root.add(
      this.add
        .text(640, 430, message, {
          fontFamily: FONTS.body,
          fontSize: '17px',
          fontStyle: 'bold',
          color: CSS.cream,
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(
          640,
          462,
          this.tab === 'overall'
            ? '榜单仅统计已开启上榜并已同步到服务器的成绩'
            : '单关榜以服务器记录的达成时间为准',
          {
            fontFamily: FONTS.body,
            fontSize: '13px',
            color: CSS.mist,
          },
        )
        .setOrigin(0.5)
        .setAlpha(0.8),
    );
  }

  private renderEmptyPage(root: Phaser.GameObjects.Container): void {
    root.add(
      this.add
        .text(640, 380, `本页暂无记录 · 共 ${this.total} 位，请翻页查看`, {
          fontFamily: FONTS.body,
          fontSize: '17px',
          fontStyle: 'bold',
          color: CSS.cream,
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(640, 414, '榜单数据可能刚发生变化，可点击右上角“刷新”重试。', {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: CSS.mist,
        })
        .setOrigin(0.5)
        .setAlpha(0.84),
    );
  }

  private renderError(root: Phaser.GameObjects.Container): void {
    const g = this.add.graphics();
    g.fillStyle(0x7d1626, 0.5);
    g.fillCircle(640, 336, 34);
    g.lineStyle(1.5, 0xe25b50, 0.82);
    g.strokeCircle(640, 336, 34);
    root.add(g);
    root.add(
      this.add
        .text(640, 334, '!', {
          fontFamily: FONTS.body,
          fontSize: '36px',
          fontStyle: 'bold',
          color: '#ffc2b8',
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(640, 398, this.errorMessage ?? '榜单服务暂不可用，请检查网络或稍后重试。', {
          fontFamily: FONTS.body,
          fontSize: '17px',
          fontStyle: 'bold',
          color: '#ffd0c6',
          align: 'center',
          wordWrap: { width: 780 },
          lineSpacing: 6,
        })
        .setOrigin(0.5),
    );
    root.add(
      this.add
        .text(640, 448, '未显示任何缓存或示例数据；请稍后点击“重试”或右上角“刷新”。', {
          fontFamily: FONTS.body,
          fontSize: '13px',
          color: CSS.mist,
        })
        .setOrigin(0.5)
        .setAlpha(0.84),
    );
  }

  private renderReady(root: Phaser.GameObjects.Container): void {
    const g = this.add.graphics();
    root.add(g);

    // 表头底 + 底线
    g.fillStyle(0xd4a017, 0.07);
    g.fillRoundedRect(SAFE_LEFT, TABLE_HEADER_TOP, SAFE_RIGHT - SAFE_LEFT, TABLE_BOTTOM - TABLE_HEADER_TOP, 6);
    g.lineStyle(1, 0xd4a017, 0.3);
    g.beginPath();
    g.moveTo(SAFE_LEFT, TABLE_BOTTOM);
    g.lineTo(SAFE_RIGHT, TABLE_BOTTOM);
    g.strokePath();
    drawDiamond(g, 640, TABLE_BOTTOM, 3.5, COLORS.gold, 0.65);

    const headerStyle: Phaser.Types.GameObjects.Text.TextStyle = {
      fontFamily: FONTS.body,
      fontSize: '13px',
      fontStyle: 'bold',
      color: '#cdb887',
    };

    if (this.tab === 'overall') {
      const c = OVERALL_COLS;
      root.add(this.add.text(c.rank, TABLE_HEADER_Y, '名次', headerStyle).setOrigin(0.5));
      root.add(this.add.text(c.name, TABLE_HEADER_Y, '行者', headerStyle).setOrigin(0, 0.5));
      root.add(this.add.text(c.honor, TABLE_HEADER_Y, '荣誉', headerStyle).setOrigin(0.5));
      root.add(this.add.text(c.stars, TABLE_HEADER_Y, '星数', headerStyle).setOrigin(0.5));
      root.add(this.add.text(c.cleared, TABLE_HEADER_Y, '通关', headerStyle).setOrigin(0.5));
      root.add(this.add.text(c.level, TABLE_HEADER_Y, '等级', headerStyle).setOrigin(0.5));

      this.rows.forEach((row, index) => {
        const top = ROWS_TOP + index * ROW_H;
        const cy = top + ROW_H / 2;
        this.drawRowBackground(g, top, index, row);

        if (row.isSelf) {
          g.fillStyle(0x8e1e2d, 0.96);
          g.fillRoundedRect(c.selfTag - 13, cy - 9, 26, 18, 5);
          g.lineStyle(1, 0xffd76b, 0.72);
          g.strokeRoundedRect(c.selfTag - 13, cy - 9, 26, 18, 5);
          root.add(
            this.add
              .text(c.selfTag, cy, '我', {
                fontFamily: FONTS.body,
                fontSize: '11px',
                fontStyle: 'bold',
                color: '#ffe8b2',
              })
              .setOrigin(0.5),
          );
        }
        this.drawRankBadge(g, c.rank, cy, row.rank);
        root.add(
          this.add
            .text(c.rank, cy, String(row.rank), {
              fontFamily: FONTS.body,
              fontSize: row.rank <= 3 ? '18px' : '17px',
              fontStyle: 'bold',
              color: rankColor(row.rank, row.isSelf),
            })
            .setOrigin(0.5),
        );

        this.addFittedText(root, c.name, cy - 7, row.nickname, c.nameMax, {
          fontFamily: FONTS.body,
          fontSize: '16px',
          fontStyle: 'bold',
          color: row.isSelf ? '#ffe08a' : '#f4e7c8',
        });
        this.addFittedText(
          root,
          c.name,
          cy + 9,
          row.title && row.title.length > 0 ? `称号 · ${row.title}` : '称号 · —',
          c.nameMax,
          {
            fontFamily: FONTS.body,
            fontSize: '11px',
            color: row.isSelf ? '#d9c69b' : '#a9bdd3',
          },
        );

        root.add(
          this.add
            .text(c.honor, cy, String(row.honor ?? 0), {
              fontFamily: FONTS.body,
              fontSize: '15px',
              fontStyle: 'bold',
              color: '#f4e7c8',
            })
            .setOrigin(0.5),
        );
        root.add(
          this.add
            .text(c.stars, cy, `${row.totalStars ?? 0} / ${STAR_MAX}`, {
              fontFamily: FONTS.body,
              fontSize: '14px',
              fontStyle: 'bold',
              color: '#ffd76b',
            })
            .setOrigin(0.5),
        );
        root.add(
          this.add
            .text(c.cleared, cy, `${row.clearedCombos ?? 0} / ${CLEARED_MAX}`, {
              fontFamily: FONTS.body,
              fontSize: '14px',
              color: '#f4e7c8',
            })
            .setOrigin(0.5),
        );
        root.add(
          this.add
            .text(c.level, cy, `Lv.${row.playerLevel ?? 1}`, {
              fontFamily: FONTS.body,
              fontSize: '15px',
              color: '#e9d7a8',
            })
            .setOrigin(0.5),
        );
      });
      return;
    }

    // 单关榜
    const c = LEVEL_COLS;
    root.add(this.add.text(c.rank, TABLE_HEADER_Y, '名次', headerStyle).setOrigin(0.5));
    root.add(this.add.text(c.name, TABLE_HEADER_Y, '行者', headerStyle).setOrigin(0, 0.5));
    root.add(this.add.text(c.stars, TABLE_HEADER_Y, '星级', headerStyle).setOrigin(0.5));
    root.add(this.add.text(c.time, TABLE_HEADER_Y, '达成时间（本地）', headerStyle).setOrigin(0.5));

    this.rows.forEach((row, index) => {
      const top = ROWS_TOP + index * ROW_H;
      const cy = top + ROW_H / 2;
      this.drawRowBackground(g, top, index, row);

      if (row.isSelf) {
        g.fillStyle(0x8e1e2d, 0.96);
        g.fillRoundedRect(c.selfTag - 13, cy - 9, 26, 18, 5);
        g.lineStyle(1, 0xffd76b, 0.72);
        g.strokeRoundedRect(c.selfTag - 13, cy - 9, 26, 18, 5);
        root.add(
          this.add
            .text(c.selfTag, cy, '我', {
              fontFamily: FONTS.body,
              fontSize: '11px',
              fontStyle: 'bold',
              color: '#ffe8b2',
            })
            .setOrigin(0.5),
        );
      }
      this.drawRankBadge(g, c.rank, cy, row.rank);
      root.add(
        this.add
          .text(c.rank, cy, String(row.rank), {
            fontFamily: FONTS.body,
            fontSize: row.rank <= 3 ? '18px' : '17px',
            fontStyle: 'bold',
            color: rankColor(row.rank, row.isSelf),
          })
          .setOrigin(0.5),
      );
      this.addFittedText(root, c.name, cy, row.nickname, c.nameMax, {
        fontFamily: FONTS.body,
        fontSize: '16px',
        fontStyle: 'bold',
        color: row.isSelf ? '#ffe08a' : '#f4e7c8',
      });

      const filled = clampStars(row.stars);
      for (let star = 0; star < 5; star += 1) {
        root.add(
          this.add
            .text(c.starsStart + star * c.starGap, cy, star < filled ? '★' : '☆', {
              fontFamily: FONTS.body,
              fontSize: '20px',
              fontStyle: 'bold',
              color: star < filled ? '#ffd76b' : '#7c90a6',
            })
            .setOrigin(0.5),
        );
      }

      const timeText = formatLocalDateTime(row.achievedAt);
      root.add(
        this.add
          .text(c.time, cy, timeText || '—', {
            fontFamily: FONTS.body,
            fontSize: '15px',
            color: row.isSelf ? '#ffe8b0' : '#e6d7b6',
          })
          .setOrigin(0.5),
      );
    });
  }

  private drawRowBackground(
    g: Phaser.GameObjects.Graphics,
    top: number,
    index: number,
    row: RankingRow,
  ): void {
    if (row.isSelf) {
      g.fillStyle(0xffd76b, 0.13);
      g.fillRoundedRect(SAFE_LEFT, top + 1, SAFE_RIGHT - SAFE_LEFT, ROW_H - 2, 7);
      g.fillStyle(0xffd76b, 0.95);
      g.fillRoundedRect(SAFE_LEFT, top + 5, 3, ROW_H - 10, 2);
    } else if (row.rank <= 3) {
      const tint = row.rank === 1 ? 0xffd76b : row.rank === 2 ? 0xc9d6e4 : 0xe0a06a;
      g.fillStyle(tint, row.rank === 1 ? 0.075 : 0.05);
      g.fillRoundedRect(SAFE_LEFT, top + 1, SAFE_RIGHT - SAFE_LEFT, ROW_H - 2, 8);
    } else if (index % 2 === 1) {
      g.fillStyle(0xffffff, 0.018);
      g.fillRoundedRect(SAFE_LEFT, top + 1, SAFE_RIGHT - SAFE_LEFT, ROW_H - 2, 8);
    }
    if (index < this.rows.length - 1) {
      g.lineStyle(1, 0xd4a017, 0.075);
      g.beginPath();
      g.moveTo(80, top + ROW_H);
      g.lineTo(1200, top + ROW_H);
      g.strokePath();
    }
  }

  private updatePaginationUi(): void {
    const ready = this.status === 'ready';
    const canPrev = ready && this.totalPages > 1 && this.page > 1;
    const canNext = ready && this.totalPages > 1 && this.page < this.totalPages;
    this.prevPage?.setEnabled(canPrev);
    this.prevPage?.container.setAlpha(canPrev ? 1 : 0.46);
    this.nextPage?.setEnabled(canNext);
    this.nextPage?.container.setAlpha(canNext ? 1 : 0.46);

    let label: string;
    if (this.status === 'loading') label = '读取中…';
    else if (this.status === 'error') label = '第 0 / 0 页';
    else if (this.total === 0 || this.totalPages === 0) label = '尚无记录';
    else label = `第 ${this.page} / ${this.totalPages} 页 · 共 ${this.total} 位`;
    this.pageText?.setText(label);
  }

  // -------------------------------------------------------------------------
  // 调试快照
  // -------------------------------------------------------------------------

  private updateDebug(): void {
    const buttons: Record<string, DebugButton> = {};
    const add = (key: string, handle: ButtonHandle | undefined, visible = true): void => {
      if (!handle || !visible) return;
      buttons[key] = { ...handle.rect };
    };

    add('rank-back', this.backButton);
    add('rank-tab-overall', this.tabOverall);
    add('rank-tab-level', this.tabLevel);
    add('rank-refresh', this.refreshButton);
    add('rank-account', this.accountButton);
    if (this.tab === 'level') {
      for (const difficulty of DIFFICULTY_ORDER) {
        add(`rank-difficulty-${difficulty}`, this.difficultyButtons.get(difficulty));
      }
      add('rank-prev-level', this.prevLevel);
      add('rank-next-level', this.nextLevel);
      add('rank-level-picker', this.levelPicker);
    }
    add('rank-prev-page', this.prevPage);
    add('rank-next-page', this.nextPage);
    add('rank-retry', this.retryButton, this.status === 'error');
    if (this.pickerOpen) {
      add('rank-picker-close', this.pickerCloseButton);
      for (const entry of this.pickerButtons) {
        add(`rank-picker-${entry.nan}`, entry.handle);
      }
    }

    const rows: DebugRankingRow[] = this.rows.map((row) => ({ ...row }));
    const me: DebugRankingRow | null = this.me ? { ...this.me } : null;

    patchDebug({
      scene: 'RankingScene',
      title: '西行榜',
      buttons,
      error: this.status === 'error' ? this.errorMessage : null,
      ranking: {
        tab: this.tab,
        status: this.status,
        error: this.status === 'error' ? this.errorMessage : null,
        page: this.page,
        pageSize: PAGE_SIZE,
        total: this.total,
        totalPages: this.totalPages,
        rows,
        me,
        nan: this.nan,
        difficulty: this.difficulty,
        pickerOpen: this.pickerOpen,
      },
      menu: null,
      map: null,
      quiz: null,
      result: null,
      training: null,
      codex: null,
      combat: null,
    });
  }
}
