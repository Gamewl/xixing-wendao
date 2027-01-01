import { patchDebug } from '../app/debug';
import { normalizeSaveV4, type SaveDataV4 } from '../domain/rpg/progress';
import { isRecord } from '../utils/guards';
import type { SaveStore, SaveV4ChangeEvent } from './saveStore';

// ---------------------------------------------------------------------------
// 对外类型（账号弹层 / 排行场景 / 调试快照共用）
// ---------------------------------------------------------------------------

export interface AccountUser {
  id: string;
  username: string;
  nickname: string;
  rankingVisible: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AccountPhase = 'checking' | 'guest' | 'authenticated' | 'expired';

export type AccountSyncStatus =
  | 'guest'
  | 'synced'
  | 'syncing'
  | 'pending'
  | 'offline'
  | 'error'
  | 'auth-expired';

export interface AccountState {
  phase: AccountPhase;
  user: AccountUser | null;
  sync: AccountSyncStatus;
  serviceAvailable: boolean;
  /** 当前需要展示的中文友好错误/提示；无问题时为 null。 */
  error: string | null;
  lastSyncedAt: string | null;
}

/** 账号接口错误：message 为可直接展示的中文文案；网络/超时映射为 NETWORK/TIMEOUT（status=0）。 */
export class AccountError extends Error {
  code: string;
  status: number;
  fields?: Record<string, string>;

  constructor(code: string, message: string, status = 0, fields?: Record<string, string>) {
    super(message);
    this.name = 'AccountError';
    this.code = code;
    this.status = status;
    if (fields) this.fields = fields;
  }
}

export interface AccountServiceOptions {
  saveStore: SaveStore;
  fetchImpl?: typeof fetch;
  /** 默认 `/api`，同源 Cookie 会话。 */
  apiBase?: string;
  /** 普通接口超时（毫秒），默认 12000；initialize 的会话恢复最长约 2500ms。 */
  timeoutMs?: number;
  /** 同步失败后的退避序列（毫秒），默认 [2000, 5000, 15000, 30000] 后持续 30000；传 [] 表示不自动重试。 */
  retryDelays?: number[];
  schedule?: (fn: () => void, ms: number) => unknown;
  clearSchedule?: (handle: unknown) => void;
}

// ---------------------------------------------------------------------------
// 常量 / 文案（UI 最终展示 AccountError.message 或 state.error）
// ---------------------------------------------------------------------------

export const ACCOUNT_MESSAGES = {
  serviceUnavailable: '账号服务暂不可用，当前以游客继续',
  authExpired: '登录已过期，请重新登录',
  syncOffline: '网络不可用，进度已保存在本机，恢复后会自动同步',
  syncError: '云端同步失败，进度已保存在本机，稍后会自动重试',
  saveSchemaTooOld: '云端存档版本过旧，已保留本机进度，请稍后重试',
  network: '网络连接失败，请检查网络后重试',
  timeout: '请求超时，请稍后重试',
  badResponse: '账号服务返回异常，请稍后重试',
  notAuthenticated: '请先登录账号',
  notReady: '账号正在连接中，请稍后再试',
  importPending: '当前账号进度尚未同步，请稍后再导入',
  disposed: '账号服务已关闭',
} as const;

const DEFAULT_API_BASE = '/api';
const DEFAULT_TIMEOUT_MS = 12000;
/** initialize 的会话恢复总预算（会话请求 + 本地缓存首次合并）。 */
const SESSION_TIMEOUT_MS = 2500;
const DEFAULT_RETRY_DELAYS: readonly number[] = [2000, 5000, 15000, 30000];
const CSRF_HEADER = 'X-Requested-With';
const CSRF_VALUE = 'xixing-wendao';

const DEFAULT_ERROR_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'VALIDATION_FAILED',
  429: 'RATE_LIMITED',
  500: 'SERVER_ERROR',
  503: 'SERVICE_UNAVAILABLE',
};

const DEFAULT_STATUS_MESSAGES: Record<number, string> = {
  400: '请求有误，请检查后重试',
  401: '登录已过期，请重新登录',
  403: '没有权限执行此操作',
  404: '请求的内容不存在',
  409: '数据存在冲突，请刷新后重试',
  413: '提交的数据过大',
  415: '请求格式不受支持',
  422: '提交的内容不符合要求，请检查后重试',
  429: '操作过于频繁，请稍后再试',
  500: '账号服务出了点问题，请稍后再试',
  503: '账号服务暂不可用，请稍后再试',
};

// ---------------------------------------------------------------------------
// 纯工具
// ---------------------------------------------------------------------------

function badResponseError(): AccountError {
  return new AccountError('BAD_RESPONSE', ACCOUNT_MESSAGES.badResponse, 0);
}

/**
 * 服务器返回了降级/过旧的存档（schemaVersion 缺失或 < 4，或 v4 响应缺少 treasures 结构）。
 * 必须视为同步错误：保留本机 pending，绝不把降级格式写回缓存或覆盖本地。
 */
function saveSchemaTooOldError(): AccountError {
  return new AccountError('UNSUPPORTED_SAVE_SCHEMA', ACCOUNT_MESSAGES.saveSchemaTooOld, 0);
}

function asAccountError(error: unknown): AccountError {
  if (error instanceof AccountError) return error;
  return new AccountError('NETWORK', ACCOUNT_MESSAGES.network, 0);
}

function isNetworkError(error: AccountError): boolean {
  return error.code === 'NETWORK' || error.code === 'TIMEOUT' || error.code === 'ABORTED';
}

function parseUser(raw: unknown): AccountUser {
  if (!isRecord(raw)) throw badResponseError();
  const rawId = raw.id;
  const id =
    typeof rawId === 'string'
      ? rawId.trim()
      : typeof rawId === 'number' && Number.isFinite(rawId)
        ? String(rawId)
        : '';
  const username = typeof raw.username === 'string' ? raw.username : '';
  if (!id || !username) throw badResponseError();
  const nickname =
    typeof raw.nickname === 'string' && raw.nickname.trim().length > 0 ? raw.nickname : username;
  const rankingVisible = typeof raw.rankingVisible === 'boolean' ? raw.rankingVisible : true;
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : '';
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : createdAt;
  return Object.freeze({ id, username, nickname, rankingVisible, createdAt, updatedAt });
}

function freezeState(state: AccountState): Readonly<AccountState> {
  return Object.freeze({ ...state, user: state.user ? Object.freeze({ ...state.user }) : null });
}

interface SessionPayload {
  user: AccountUser;
  save: SaveDataV4;
  syncedAt: string;
  revision: number | null;
}

interface SavePutResult {
  save: SaveDataV4;
  syncedAt: string;
  revision: number | null;
}

interface RequestOptions {
  body?: unknown;
  timeoutMs?: number;
  fallbackMessages?: Record<number, string>;
}

/** 游客档是否有意义进度：至少一次通关、exp>0 或已拥有宝物（不看 updatedAt）。 */
function hasMeaningfulProgress(save: SaveDataV4): boolean {
  if (save.exp > 0) return true;
  if (Object.values(save.cleared).some((difficulties) => difficulties.length > 0)) return true;
  return Array.isArray(save.treasures?.owned) && save.treasures.owned.length > 0;
}

// ---------------------------------------------------------------------------
// AccountService
// ---------------------------------------------------------------------------

/**
 * 客户端账号服务（可选账号，保留游客）：
 * - 会话恢复 / 注册 / 登录 / 退出 / 资料 / 改密 / 删除账号；
 * - 账号本地缓存与服务器存档的合并（adopt 流程）；
 * - 账号槽本地保存 → 串行上传队列（最新优先，旧响应不覆盖较新本地进度）；
 * - 失败退避重试、online/focus/flush 立即重试、401 转 expired 并保留离线进度。
 *
 * 不保存任何令牌：会话完全依赖浏览器同源 Cookie（credentials: 'same-origin'）。
 */
export class AccountService {
  private readonly saveStore: SaveStore;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly sessionTimeoutMs: number;
  private readonly retryDelays: readonly number[];
  private readonly scheduleFn: (fn: () => void, ms: number) => unknown;
  private readonly clearScheduleFn: (handle: unknown) => void;
  private readonly listeners = new Set<(state: AccountState) => void>();
  private readonly unsubscribeSave: () => void;
  private readonly activeControllers = new Set<AbortController>();

  private currentState: Readonly<AccountState>;
  private currentUser: AccountUser | null = null;
  /** 最新待上传的账号存档（本地改动或 adopt 合并失败的缓存）。 */
  private pendingSave: SaveDataV4 | null = null;
  /** 本地改动版本号：每次本地保存/待合并替换递增，用于丢弃过期响应。 */
  private localVersion = 0;
  private retryAttempt = 0;
  private retryTimer: unknown = null;
  private retryTimerActive = false;
  private uploadPromise: Promise<boolean> | null = null;
  private initPromise: Promise<void> | null = null;
  private sessionEpoch = 0;
  /** 最近一次 Session/PUT 响应里的存档 revision（仅调试/后续并发控制预留；请求不发送它）。 */
  private lastKnownRevision: number | null = null;
  /** 退出/删除/导入期间挂起自动上传；importGuestSave 需要串行执行合并。 */
  private suspendUploads = false;
  /** 挂起期间是否又产生了新的本地保存（恢复后需立即上传最新）。 */
  private queuedWhileSuspended = false;
  private disposed = false;
  private windowBound = false;

  private readonly handleOnline = (): void => {
    void this.flush().catch(() => undefined);
  };

  private readonly handleFocus = (): void => {
    void this.flush().catch(() => undefined);
  };

  /** SaveStore 活动槽保存监听：只有当前登录账号的活动槽保存才进入上传队列。 */
  private readonly handleSaveEvent = (event: SaveV4ChangeEvent): void => {
    if (this.disposed) return;
    const userId = this.currentUser?.id ?? null;
    if (userId === null) return;
    if (event.slot !== 'account' || event.userId !== userId) return;
    // 云同步不依赖本机存储是否写入成功：即使 saveV4 因 localStorage 异常返回 false，这里仍入队。
    this.pendingSave = event.save;
    this.localVersion += 1;
    if (this.currentState.phase === 'expired') return; // 保留离线进度，待重新登录后合并；保持 auth-expired
    if (this.currentState.phase !== 'authenticated') return;
    if (this.suspendUploads) {
      this.queuedWhileSuspended = true;
      this.syncState({ sync: 'pending' });
      return;
    }
    this.retryAttempt = 0; // 新进度到达：立即尝试上传并重置退避
    if (this.uploadPromise) {
      // 上传进行中又出现更新：当前请求结果不得覆盖较新本地存档，队列继续上传最新。
      this.syncState({ sync: 'pending' });
      return;
    }
    this.kickUpload();
  };

  constructor(options: AccountServiceOptions) {
    if (!options || !options.saveStore) {
      throw new Error('AccountService 需要 saveStore');
    }
    this.saveStore = options.saveStore;
    this.fetchImpl =
      options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
    this.apiBase = (options.apiBase ?? DEFAULT_API_BASE).replace(/\/+$/, '');
    const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS;
    this.sessionTimeoutMs = Math.max(1, Math.min(this.timeoutMs, SESSION_TIMEOUT_MS));
    this.retryDelays = (options.retryDelays ?? DEFAULT_RETRY_DELAYS).map((delay) =>
      Number.isFinite(delay) && delay > 0 ? delay : 0,
    );
    this.scheduleFn =
      options.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms) as unknown);
    this.clearScheduleFn =
      options.clearSchedule ??
      ((handle: unknown) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      });

    // 构造后默认游客（Boot 随即调用 initialize() 进入 checking 并恢复会话）；
    // 这样在 initialize 之前调用未登录操作会得到明确的中文「请先登录」错误。
    this.currentState = freezeState({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
    this.unsubscribeSave = this.saveStore.onSaveV4(this.handleSaveEvent);
    this.syncDebug();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline);
      window.addEventListener('focus', this.handleFocus);
      this.windowBound = true;
    }
  }

  get state(): Readonly<AccountState> {
    return this.currentState;
  }

  /** 最近一次服务器 Session/PUT 响应中的存档 revision；游客或尚未收到响应时为 null。 */
  get lastRevision(): number | null {
    return this.lastKnownRevision;
  }

  /** 订阅状态变化；会立即回调一次当前状态。返回取消订阅函数。 */
  subscribe(listener: (state: AccountState) => void): () => void {
    this.listeners.add(listener);
    try {
      listener(this.currentState);
    } catch (error) {
      console.warn('[西行问道] 账号状态监听执行失败。', error);
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  // -------------------------------------------------------------------------
  // 初始化 / 会话恢复
  // -------------------------------------------------------------------------

  /**
   * Boot 调用：恢复会话。绝不抛错，最长约 2500ms（会话请求 + 首次本地缓存合并）。
   * - 401 → 游客（服务可用）；
   * - 网络/超时/5xx → 游客（服务不可用 + 中文提示），不加载任何未验证的账号缓存；
   * - 200 → 采用该账号存档；本机有缓存时先 PUT 合并（离线成绩），PUT 失败仍登录取缓存并标记离线/待重试。
   * 已登录/已过期时再次调用不重置状态（幂等）；游客且服务不可用时 UI 可再次调用以重试会话检测。
   */
  initialize(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    if (this.currentState.phase === 'authenticated' || this.currentState.phase === 'expired') {
      return Promise.resolve();
    }
    this.initPromise = this.runInitialize()
      .catch((error) => {
        console.warn('[西行问道] 账号初始化异常，已回退游客。', error);
        if (
          !this.disposed &&
          this.currentState.phase !== 'authenticated' &&
          this.currentState.phase !== 'expired'
        ) {
          this.fallbackToGuest({ serviceAvailable: false, error: ACCOUNT_MESSAGES.serviceUnavailable });
        }
      })
      .finally(() => {
        this.initPromise = null;
      });
    return this.initPromise;
  }

  private async runInitialize(): Promise<void> {
    this.syncState({
      phase: 'checking',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
    this.currentUser = null;
    this.pendingSave = null;
    this.localVersion = 0;
    this.retryAttempt = 0;
    this.suspendUploads = false;
    this.queuedWhileSuspended = false;
    this.lastKnownRevision = null;
    this.clearRetryTimer();
    this.saveStore.useGuest();

    const startedAt = Date.now();
    let body: unknown;
    try {
      body = await this.request<unknown>('GET', '/auth/session', { timeoutMs: this.sessionTimeoutMs });
    } catch (error) {
      if (this.disposed) return;
      const accountError = asAccountError(error);
      if (accountError.status === 401) {
        this.fallbackToGuest({ serviceAvailable: true, error: null });
      } else {
        this.fallbackToGuest({ serviceAvailable: false, error: ACCOUNT_MESSAGES.serviceUnavailable });
      }
      return;
    }
    if (this.disposed) return;

    let session: SessionPayload;
    try {
      session = this.parseSessionPayload(body);
    } catch {
      this.fallbackToGuest({ serviceAvailable: false, error: ACCOUNT_MESSAGES.serviceUnavailable });
      return;
    }

    // 把首次合并也限制在 initialize 的总预算内：合并超时 → 采用本地缓存并排入重试，登录仍成功。
    const remaining = Math.max(1, this.sessionTimeoutMs - (Date.now() - startedAt));
    await this.adoptSession(session, { putTimeoutMs: remaining });
  }

  private fallbackToGuest(params: { serviceAvailable: boolean; error: string | null }): void {
    this.uploadPromise = null;
    this.clearRetryTimer();
    this.pendingSave = null;
    this.localVersion = 0;
    this.retryAttempt = 0;
    this.suspendUploads = false;
    this.queuedWhileSuspended = false;
    this.lastKnownRevision = null;
    this.currentUser = null;
    this.saveStore.useGuest();
    this.syncState({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: params.serviceAvailable,
      error: params.error,
      lastSyncedAt: null,
    });
  }

  // -------------------------------------------------------------------------
  // 注册 / 登录 / 退出
  // -------------------------------------------------------------------------

  async register(input: { username: string; nickname: string; password: string }): Promise<void> {
    this.assertNotDisposed();
    const body = await this.request<unknown>('POST', '/auth/register', {
      // 服务端用户名校验不 trim：提交前去掉首尾空白；昵称/密码由服务端规则处理（密码不 trim）。
      body: { username: input.username.trim(), nickname: input.nickname, password: input.password },
      fallbackMessages: { 409: '该用户名已被占用，请换一个试试' },
    });
    const session = this.parseSessionPayload(body);
    await this.adoptSession(session);
  }

  async login(input: { username: string; password: string }): Promise<void> {
    this.assertNotDisposed();
    const body = await this.request<unknown>('POST', '/auth/login', {
      // 服务端登录只做 NFKC 不 trim：提交前去掉首尾空白；密码保持原样。
      body: { username: input.username.trim(), password: input.password },
      fallbackMessages: { 401: '用户名或密码错误' },
    });
    const session = this.parseSessionPayload(body);
    await this.adoptSession(session);
  }

  /** 采用登录/注册/会话返回：有本地缓存先 PUT 合并，采用 canonical；合并失败仍登录成功并排队重试。 */
  private async adoptSession(session: SessionPayload, options: { putTimeoutMs?: number } = {}): Promise<void> {
    if (this.disposed) return;
    const user = session.user;
    const userId = user.id;
    // 过期后仍在本机继续游玩的进度（若存在）优先于 localStorage 缓存，避免写入异常时丢失。
    const previousPending = this.currentUser?.id === userId ? this.pendingSave : null;

    this.sessionEpoch += 1;
    const adoptEpoch = this.sessionEpoch;
    this.uploadPromise = null;
    this.clearRetryTimer();
    this.pendingSave = null;
    this.localVersion = 0;
    this.retryAttempt = 0;
    this.suspendUploads = false;
    this.queuedWhileSuspended = false;
    this.lastKnownRevision = session.revision;

    const cached = this.saveStore.loadAccountSaveV4(userId);
    const localSave = previousPending ?? cached;

    if (localSave) {
      try {
        const merged = await this.putSave(localSave, options.putTimeoutMs);
        if (this.disposed || this.sessionEpoch !== adoptEpoch) return;
        this.lastKnownRevision = merged.revision ?? this.lastKnownRevision;
        this.saveStore.writeAccountCache(userId, merged.save);
        this.saveStore.useAccount(userId);
        this.finishAdopt(user, {
          sync: 'synced',
          lastSyncedAt: merged.syncedAt,
          serviceAvailable: true,
          error: null,
        });
        return;
      } catch (error) {
        if (this.disposed || this.sessionEpoch !== adoptEpoch) return;
        const accountError = asAccountError(error);
        const offline = isNetworkError(accountError);
        const serviceDown = offline || accountError.status >= 500;
        // 登录仍成功：采用本地缓存作为活动存档，保留待上传进度并退避重试。
        this.saveStore.writeAccountCache(userId, localSave);
        this.saveStore.useAccount(userId);
        this.pendingSave = localSave;
        this.localVersion += 1;
        this.retryAttempt = 0;
        this.finishAdopt(user, {
          sync: offline ? 'offline' : 'error',
          lastSyncedAt: session.syncedAt,
          serviceAvailable: !serviceDown,
          error: offline ? ACCOUNT_MESSAGES.syncOffline : ACCOUNT_MESSAGES.syncError,
        });
        this.scheduleRetry();
        return;
      }
    }

    // 没有本机缓存：直接采用服务器存档，并写入账号缓存，后续作为活动存档。
    this.saveStore.writeAccountCache(userId, session.save);
    this.saveStore.useAccount(userId);
    this.finishAdopt(user, {
      sync: 'synced',
      lastSyncedAt: session.syncedAt,
      serviceAvailable: true,
      error: null,
    });
  }

  private finishAdopt(
    user: AccountUser,
    outcome: {
      sync: AccountSyncStatus;
      lastSyncedAt: string | null;
      serviceAvailable: boolean;
      error: string | null;
    },
  ): void {
    this.currentUser = user;
    this.syncState({
      phase: 'authenticated',
      user,
      sync: outcome.sync,
      serviceAvailable: outcome.serviceAvailable,
      error: outcome.error,
      lastSyncedAt: outcome.lastSyncedAt,
    });
  }

  /**
   * 退出登录。
   * - 有 pending/offline/error/syncing 且 force=false → 返回 { loggedOut:false, pending:true }，不改状态；
   * - 否则先尝试 flush（force 下失败也继续），再 POST /auth/logout；logout 请求失败则抛错并保持登录/存档不变；
   * - 成功后切回游客槽、清内存用户；账号本地缓存保留（下次登录继续合并），游客档不动；
   * - expired 状态：尽力 POST logout（401/204 或其他失败都视为完成），强制切游客，保留缓存与游客档。
   */
  async logout(options: { force?: boolean } = {}): Promise<{ loggedOut: boolean; pending: boolean }> {
    if (this.disposed) return { loggedOut: false, pending: false };
    const force = options.force === true;
    const phase = this.currentState.phase;
    if (phase !== 'authenticated' && phase !== 'expired') {
      // 已是游客（或仍在初始化）：没有可退出的服务端会话，保持游客槽。
      return { loggedOut: true, pending: false };
    }
    if (phase === 'expired') {
      try {
        await this.request<unknown>('POST', '/auth/logout');
      } catch {
        // 会话已过期：服务端 401/网络失败都不阻塞本地退出到游客。
      }
      this.completeLogout();
      return { loggedOut: true, pending: false };
    }

    const pendingNow = this.hasPendingChanges();
    if (pendingNow && !force) {
      return { loggedOut: false, pending: true };
    }
    if (pendingNow) {
      // 仅 force 会走到这里：先尽力上传；失败也继续退出（本地缓存保留，下次登录合并）。
      await this.flush();
      if (this.currentState.phase === 'expired') {
        // 上传时发现会话已过期：按 expired 退出流程，尽力 logout 后强制切游客。
        try {
          await this.request<unknown>('POST', '/auth/logout');
        } catch {
          // 会话已过期：服务端 401/网络失败都不阻塞本地退出到游客。
        }
        this.completeLogout();
        return { loggedOut: true, pending: false };
      }
    }
    this.suspendUploads = true;
    try {
      await this.request<unknown>('POST', '/auth/logout');
    } catch (error) {
      this.suspendUploads = false;
      this.resumeUploadsAfterSuspend();
      throw asAccountError(error);
    }
    this.completeLogout();
    return { loggedOut: true, pending: false };
  }

  private completeLogout(): void {
    this.sessionEpoch += 1;
    this.uploadPromise = null;
    this.clearRetryTimer();
    this.pendingSave = null;
    this.localVersion = 0;
    this.retryAttempt = 0;
    this.suspendUploads = false;
    this.queuedWhileSuspended = false;
    this.lastKnownRevision = null;
    this.currentUser = null;
    this.saveStore.useGuest();
    this.syncState({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
  }

  // -------------------------------------------------------------------------
  // 资料 / 密码 / 删除账号
  // -------------------------------------------------------------------------

  /** 更新昵称/排行可见性：只更新 user，不影响存档；失败抛错并保持原状态。 */
  async updateProfile(patch: { nickname?: string; rankingVisible?: boolean }): Promise<void> {
    this.assertAuthenticated();
    const body: Record<string, unknown> = {};
    if (patch.nickname !== undefined) body.nickname = patch.nickname;
    if (patch.rankingVisible !== undefined) body.rankingVisible = patch.rankingVisible;
    if (Object.keys(body).length === 0) return;

    const raw = await this.request<unknown>('PATCH', '/me', {
      body,
      fallbackMessages: { 422: '提交的资料不符合要求，请检查后重试' },
    });
    if (!isRecord(raw)) throw badResponseError();
    const user = parseUser(raw.user);
    this.currentUser = user;
    this.syncState({ user, serviceAvailable: true });
  }

  /** 修改密码：服务器轮换 Cookie 后本客户端继续处于已登录状态；401/422 按错误提示抛错，状态不变。 */
  async changePassword(input: { currentPassword: string; newPassword: string }): Promise<void> {
    this.assertAuthenticated();
    await this.request<unknown>('POST', '/me/password', {
      body: { currentPassword: input.currentPassword, newPassword: input.newPassword },
      // 后端当前用 403 INVALID_PASSWORD 表示当前密码错误；401/422 也保留兜底文案。
      fallbackMessages: {
        401: '当前密码不正确',
        403: '当前密码不正确',
        422: '新密码不符合要求，请检查后重试',
      },
    });
    this.syncState({ serviceAvailable: true });
  }

  /** 删除账号：成功后清该用户本地缓存、切游客槽；游客档不动。失败抛错并保持原状。 */
  async deleteAccount(password: string): Promise<void> {
    const user = this.assertAuthenticated();
    this.suspendUploads = true;
    try {
      await this.request<unknown>('POST', '/me/delete', {
        body: { password },
        fallbackMessages: {
          401: '密码不正确，请重新输入',
          403: '密码不正确，请重新输入',
          422: '密码不正确，请重新输入',
        },
      });
    } catch (error) {
      this.suspendUploads = false;
      this.resumeUploadsAfterSuspend();
      throw asAccountError(error);
    }
    this.sessionEpoch += 1;
    this.uploadPromise = null;
    this.clearRetryTimer();
    this.pendingSave = null;
    this.localVersion = 0;
    this.retryAttempt = 0;
    this.suspendUploads = false;
    this.queuedWhileSuspended = false;
    this.lastKnownRevision = null;
    this.currentUser = null;
    this.saveStore.clearAccountCache(user.id);
    this.saveStore.useGuest();
    this.syncState({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
  }

  // -------------------------------------------------------------------------
  // 游客档案
  // -------------------------------------------------------------------------

  /** 游客档是否有意义进度：至少一次通关、exp>0 或已拥有宝物（不看 updatedAt）。始终读取游客 key，与当前活动槽无关。 */
  hasGuestProgress(): boolean {
    return hasMeaningfulProgress(this.saveStore.loadGuestSaveV4());
  }

  /**
   * 把游客档合并进当前账号：读取游客档 → PUT /api/save（由服务器合并）→ 采用服务器 canonical。
   * - 未登录（游客/过期）抛错；游客档无意义进度时返回 { imported:false } 且不发请求；
   * - 成功后 canonical 写入账号缓存并成为活动存档，sync=synced；
   * - **不删除游客档**，也绝不修改游客 key（游客进度保留）；
   * - 失败抛错且不破坏现有活动存档/游客档（若账号自身有未上传进度会先 flush，flush 失败则不导入）；
   * - 若导入期间又有新本地进度，则不采用较旧 canonical，保留新本地档并继续上传，服务端已合并游客档。
   */
  async importGuestSave(): Promise<{ imported: boolean }> {
    const user = this.assertAuthenticated();
    const guestSave = this.saveStore.loadGuestSaveV4();
    if (!hasMeaningfulProgress(guestSave)) return { imported: false };

    if (this.hasPendingChanges()) {
      const flushed = await this.flush();
      if (!flushed) {
        // 401 已在 flush 中转为 expired；此处抛出对应中文错误。
        this.assertAuthenticated();
        throw new AccountError('SYNC_PENDING', ACCOUNT_MESSAGES.importPending, 0);
      }
    }
    const activeUser = this.assertAuthenticated();
    if (activeUser.id !== user.id) {
      throw new AccountError('AUTH_EXPIRED', ACCOUNT_MESSAGES.authExpired, 401);
    }

    this.suspendUploads = true;
    const epoch = this.sessionEpoch;
    const startVersion = this.localVersion;
    try {
      const merged = await this.putSave(guestSave);
      if (
        this.disposed ||
        this.sessionEpoch !== epoch ||
        this.currentState.phase !== 'authenticated' ||
        this.currentUser?.id !== user.id
      ) {
        return { imported: false };
      }
      this.lastKnownRevision = merged.revision ?? this.lastKnownRevision;
      if (this.localVersion !== startVersion) {
        // 导入期间又有新的本地进度：服务端已合并游客档，但 canonical 不含最新本地进度。
        // 不覆盖较新本地存档，立即上传最新本地档（服务器会与含游客档的 canonical 再次合并）。
        this.suspendUploads = false;
        this.retryAttempt = 0;
        this.syncState({
          serviceAvailable: true,
          lastSyncedAt: merged.syncedAt,
          error: null,
        });
        this.kickUpload();
        return { imported: true };
      }
      this.saveStore.writeAccountCache(user.id, merged.save);
      this.pendingSave = null;
      this.suspendUploads = false;
      this.retryAttempt = 0;
      this.clearRetryTimer();
      this.syncState({
        sync: 'synced',
        serviceAvailable: true,
        error: null,
        lastSyncedAt: merged.syncedAt,
      });
      return { imported: true };
    } catch (error) {
      if (
        this.disposed ||
        this.sessionEpoch !== epoch ||
        this.currentState.phase !== 'authenticated' ||
        this.currentUser?.id !== user.id
      ) {
        return { imported: false };
      }
      this.suspendUploads = false;
      const accountError = asAccountError(error);
      if (accountError.status === 401) {
        this.handleAuthExpired();
        this.resumeUploadsAfterSuspend();
        throw accountError;
      }
      this.resumeUploadsAfterSuspend();
      throw accountError;
    }
  }

  // -------------------------------------------------------------------------
  // 同步上传
  // -------------------------------------------------------------------------

  /** 立即尝试上传待同步进度；成功（或本来就没有待同步内容）返回 true。游客/过期/关闭时返回 false。 */
  async flush(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.currentState.phase !== 'authenticated' || !this.currentUser) return false;
    if (this.suspendUploads) return false;
    if (!this.pendingSave) return true;
    return this.startUpload(true);
  }

  /** 清理定时器、解绑存档/窗口事件、取消在途请求（测试与卸载用）。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sessionEpoch += 1;
    this.clearRetryTimer();
    try {
      this.unsubscribeSave();
    } catch {
      // ignore
    }
    if (this.windowBound && typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('focus', this.handleFocus);
    }
    this.windowBound = false;
    for (const controller of [...this.activeControllers]) {
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }
    this.activeControllers.clear();
    this.listeners.clear();
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new AccountError('DISPOSED', ACCOUNT_MESSAGES.disposed, 0);
  }

  private assertAuthenticated(): AccountUser {
    this.assertNotDisposed();
    if (this.currentState.phase === 'authenticated' && this.currentUser) return this.currentUser;
    if (this.currentState.phase === 'expired') {
      throw new AccountError('AUTH_EXPIRED', ACCOUNT_MESSAGES.authExpired, 401);
    }
    if (this.currentState.phase === 'checking') {
      throw new AccountError('NOT_READY', ACCOUNT_MESSAGES.notReady, 0);
    }
    throw new AccountError('NOT_AUTHENTICATED', ACCOUNT_MESSAGES.notAuthenticated, 401);
  }

  private hasPendingChanges(): boolean {
    if (this.pendingSave) return true;
    return (
      this.currentState.sync === 'pending' ||
      this.currentState.sync === 'offline' ||
      this.currentState.sync === 'error' ||
      this.currentState.sync === 'syncing'
    );
  }

  private kickUpload(): void {
    if (this.disposed || this.suspendUploads) return;
    if (this.currentState.phase !== 'authenticated' || !this.currentUser) return;
    if (!this.pendingSave) return;
    void this.startUpload(true).catch(() => undefined);
  }

  private resumeUploadsAfterSuspend(): void {
    this.suspendUploads = false;
    const queued = this.queuedWhileSuspended;
    this.queuedWhileSuspended = false;
    if (this.disposed) return;
    if (this.currentState.phase !== 'authenticated') return;
    if (!this.pendingSave) return;
    if (this.uploadPromise || this.retryTimerActive) return;
    if (queued) {
      // 挂起期间产生了新的本地保存：立即上传最新进度。
      void this.startUpload(true).catch(() => undefined);
      return;
    }
    // 否则只恢复原有的退避重试；retryDelays=[]（禁用自动重试）时不会额外发起请求。
    this.scheduleRetry();
  }

  private startUpload(resetBackoff: boolean): Promise<boolean> {
    if (this.disposed || this.suspendUploads) return Promise.resolve(false);
    if (this.currentState.phase !== 'authenticated' || !this.currentUser) return Promise.resolve(false);
    if (!this.pendingSave) return Promise.resolve(true);
    if (this.uploadPromise) return this.uploadPromise;
    this.queuedWhileSuspended = false;
    this.clearRetryTimer();
    if (resetBackoff) this.retryAttempt = 0;
    const run: Promise<boolean> = this.runUploadLoop().finally(() => {
      if (this.uploadPromise === run) this.uploadPromise = null;
    });
    this.uploadPromise = run;
    return this.uploadPromise;
  }

  private async runUploadLoop(): Promise<boolean> {
    for (;;) {
      if (this.disposed || this.suspendUploads) return false;
      if (this.currentState.phase !== 'authenticated' || !this.currentUser) return false;
      const save = this.pendingSave;
      if (!save) return true;
      const userId = this.currentUser.id;
      const version = this.localVersion;
      const epoch = this.sessionEpoch;
      // 上传中且当前没有更新的本地变更 → syncing。
      this.syncState({ sync: 'syncing', error: null });

      let result: SavePutResult;
      try {
        result = await this.putSave(save);
      } catch (error) {
        if (!this.isCurrentUploadContext(epoch, userId)) return false;
        const accountError = asAccountError(error);
        if (accountError.status === 401) {
          this.handleAuthExpired();
          return false;
        }
        if (isNetworkError(accountError)) {
          this.syncState({
            sync: 'offline',
            serviceAvailable: false,
            error: ACCOUNT_MESSAGES.syncOffline,
          });
        } else if (accountError.status >= 500) {
          this.syncState({
            sync: 'error',
            serviceAvailable: false,
            error: ACCOUNT_MESSAGES.syncError,
          });
        } else {
          this.syncState({
            sync: 'error',
            serviceAvailable: true,
            error: ACCOUNT_MESSAGES.syncError,
          });
        }
        this.scheduleRetry();
        return false;
      }

      if (!this.isCurrentUploadContext(epoch, userId)) return false;

      if (this.localVersion !== version) {
        // 响应到达前又有新改动：旧响应（含服务器 canonical）不得覆盖较新的本地进度。
        // 保留本地较新保存，继续上传最新；服务器已合并旧版本，下一次 PUT 会带回合并结果。
        this.retryAttempt = 0;
        this.lastKnownRevision = result.revision ?? this.lastKnownRevision;
        this.syncState({
          serviceAvailable: true,
          lastSyncedAt: result.syncedAt,
          error: null,
        });
        continue;
      }

      // 无更新变更：采用服务器 canonical 回写账号缓存（直接写，不触发保存监听），结束队列。
      this.lastKnownRevision = result.revision ?? this.lastKnownRevision;
      this.saveStore.writeAccountCache(userId, result.save);
      this.pendingSave = null;
      this.retryAttempt = 0;
      this.clearRetryTimer();
      this.syncState({
        sync: 'synced',
        serviceAvailable: true,
        error: null,
        lastSyncedAt: result.syncedAt,
      });
      return true;
    }
  }

  private isCurrentUploadContext(epoch: number, userId: string): boolean {
    return (
      !this.disposed &&
      this.sessionEpoch === epoch &&
      this.currentState.phase === 'authenticated' &&
      this.currentUser?.id === userId
    );
  }

  private handleAuthExpired(): void {
    this.clearRetryTimer();
    this.suspendUploads = false;
    // 保留 currentUser 与活动账号槽/本地待同步进度；不切游客、不丢离线进度。
    this.syncState({
      phase: 'expired',
      sync: 'auth-expired',
      serviceAvailable: true,
      error: ACCOUNT_MESSAGES.authExpired,
    });
  }

  private scheduleRetry(): void {
    this.clearRetryTimer();
    if (this.disposed) return;
    if (this.currentState.phase !== 'authenticated') return;
    if (!this.pendingSave) return;
    if (this.retryDelays.length === 0) return;
    const delay = this.retryDelays[Math.min(this.retryAttempt, this.retryDelays.length - 1)] ?? 0;
    this.retryAttempt += 1;
    this.retryTimerActive = true;
    this.retryTimer = null;
    try {
      const handle = this.scheduleFn(() => {
        this.retryTimerActive = false;
        this.retryTimer = null;
        if (this.disposed || this.suspendUploads) return;
        if (this.currentState.phase !== 'authenticated') return;
        if (!this.pendingSave) return;
        void this.startUpload(false).catch(() => undefined);
      }, delay);
      if (this.retryTimerActive) this.retryTimer = handle;
    } catch (error) {
      this.retryTimerActive = false;
      console.warn('[西行问道] 同步重试定时器创建失败。', error);
    }
  }

  private clearRetryTimer(): void {
    if (!this.retryTimerActive) {
      this.retryTimer = null;
      return;
    }
    const handle = this.retryTimer;
    this.retryTimerActive = false;
    this.retryTimer = null;
    try {
      this.clearScheduleFn(handle);
    } catch {
      // ignore
    }
  }

  // -------------------------------------------------------------------------
  // 状态通知 / 调试
  // -------------------------------------------------------------------------

  private syncState(patch: Partial<AccountState>): void {
    const prev = this.currentState;
    const next = { ...prev, ...patch };
    const changed =
      prev.phase !== next.phase ||
      prev.user !== next.user ||
      prev.sync !== next.sync ||
      prev.serviceAvailable !== next.serviceAvailable ||
      prev.error !== next.error ||
      prev.lastSyncedAt !== next.lastSyncedAt;
    if (!changed) return;
    this.currentState = freezeState(next);
    this.syncDebug();
    for (const listener of [...this.listeners]) {
      try {
        listener(this.currentState);
      } catch (error) {
        console.warn('[西行问道] 账号状态监听执行失败。', error);
      }
    }
  }

  private syncDebug(): void {
    const state = this.currentState;
    patchDebug({
      account: {
        phase: state.phase,
        userId: state.user?.id ?? null,
        username: state.user?.username ?? null,
        nickname: state.user?.nickname ?? null,
        rankingVisible: state.user?.rankingVisible ?? null,
        sync: state.sync,
        serviceAvailable: state.serviceAvailable,
        error: state.error,
        lastSyncedAt: state.lastSyncedAt,
      },
    });
  }

  // -------------------------------------------------------------------------
  // HTTP 请求
  // -------------------------------------------------------------------------

  private parseSessionPayload(body: unknown): SessionPayload {
    if (!isRecord(body)) throw badResponseError();
    const user = parseUser(body.user);
    if (!isRecord(body.save)) throw badResponseError();
    // 会话恢复对旧服务端保持宽容：v3 存档可迁移为 v4（旧 9 件 + 默认 loadout）。
    // 写回路径（putSave）则严格要求 v4，绝不把降级响应写回缓存。
    const save = normalizeSaveV4(body.save);
    const syncedAt =
      typeof body.syncedAt === 'string' && body.syncedAt.length > 0
        ? body.syncedAt
        : new Date().toISOString();
    const revision =
      typeof body.revision === 'number' && Number.isFinite(body.revision) ? body.revision : null;
    return { user, save, syncedAt, revision };
  }

  private async putSave(save: SaveDataV4, timeoutMs?: number): Promise<SavePutResult> {
    const body = await this.request<unknown>('PUT', '/save', {
      body: { save },
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
    if (!isRecord(body) || !isRecord(body.save)) throw badResponseError();
    const rawSave = body.save;
    // 旧服务端/降级响应保护：schemaVersion 缺失或 < 4，或 v4 响应缺少 treasures 结构 → 同步错误。
    // 调用方（adoptSession / runUploadLoop / importGuestSave）会保留本地 pending 并重试，
    // 不会把降级格式写入账号缓存或覆盖本地较新存档。
    const schemaOk = typeof rawSave.schemaVersion === 'number' && rawSave.schemaVersion >= 4;
    const treasuresOk =
      isRecord(rawSave.treasures) &&
      Array.isArray(rawSave.treasures.owned) &&
      Array.isArray(rawSave.treasures.loadout);
    if (!schemaOk || !treasuresOk) throw saveSchemaTooOldError();
    const merged = normalizeSaveV4(rawSave);
    const syncedAt =
      typeof body.syncedAt === 'string' && body.syncedAt.length > 0
        ? body.syncedAt
        : new Date().toISOString();
    const revision =
      typeof body.revision === 'number' && Number.isFinite(body.revision) ? body.revision : null;
    return { save: merged, syncedAt, revision };
  }

  private toHttpError(
    status: number,
    payload: unknown,
    fallbackMessages?: Record<number, string>,
  ): AccountError {
    let code = '';
    let message = '';
    let fields: Record<string, string> | undefined;
    if (isRecord(payload) && isRecord(payload.error)) {
      const rawError = payload.error;
      if (typeof rawError.code === 'string' && rawError.code.trim().length > 0) {
        code = rawError.code.trim();
      }
      if (typeof rawError.message === 'string' && rawError.message.trim().length > 0) {
        message = rawError.message.trim();
      }
      if (isRecord(rawError.fields)) {
        const collected: Record<string, string> = {};
        for (const [key, value] of Object.entries(rawError.fields)) {
          if (typeof value === 'string') collected[key] = value;
        }
        if (Object.keys(collected).length > 0) fields = collected;
      }
    }
    if (!code) code = DEFAULT_ERROR_CODES[status] ?? `HTTP_${status}`;
    if (!message) {
      message =
        fallbackMessages?.[status] ??
        DEFAULT_STATUS_MESSAGES[status] ??
        `请求失败（HTTP ${status}）`;
    }
    return new AccountError(code, message, status, fields);
  }

  private async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    if (this.disposed) throw new AccountError('ABORTED', '请求已取消', 0);
    const { body, fallbackMessages } = options;
    const timeoutMs = Math.max(1, options.timeoutMs ?? this.timeoutMs);
    const url = `${this.apiBase}${path}`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (method !== 'GET') headers[CSRF_HEADER] = CSRF_VALUE;
    const init: RequestInit = {
      method,
      credentials: 'same-origin',
      headers,
      cache: 'no-store',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const controller = new AbortController();
    init.signal = controller.signal;
    this.activeControllers.add(controller);

    let timedOut = false;
    let rejectAbort: ((reason: unknown) => void) | null = null;
    const abortSignal = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    // 避免 abort 在请求已结束后产生未处理的 rejection。
    abortSignal.catch(() => undefined);
    controller.signal.addEventListener(
      'abort',
      () => {
        rejectAbort?.(
          new AccountError(
            timedOut ? 'TIMEOUT' : 'ABORTED',
            timedOut ? ACCOUNT_MESSAGES.timeout : '请求已取消',
            0,
          ),
        );
      },
      { once: true },
    );

    const timer = setTimeout(() => {
      timedOut = true;
      rejectAbort?.(new AccountError('TIMEOUT', ACCOUNT_MESSAGES.timeout, 0));
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }, timeoutMs);

    try {
      let response: Response;
      try {
        const fetchPromise = Promise.resolve().then(() => this.fetchImpl(url, init));
        response = await Promise.race([fetchPromise, abortSignal]);
      } catch (error) {
        if (error instanceof AccountError) throw error;
        if (this.disposed) throw new AccountError('ABORTED', '请求已取消', 0);
        if (timedOut || controller.signal.aborted) {
          throw new AccountError('TIMEOUT', ACCOUNT_MESSAGES.timeout, 0);
        }
        throw new AccountError('NETWORK', ACCOUNT_MESSAGES.network, 0);
      }

      if (!response || typeof response.status !== 'number') {
        throw badResponseError();
      }
      const status = response.status;
      if (status === 204) return undefined as T;

      let payload: unknown = null;
      let parsed = false;
      try {
        payload = await response.json();
        parsed = true;
      } catch {
        parsed = false;
      }
      if (status >= 200 && status < 300) {
        if (!parsed) throw badResponseError();
        return payload as T;
      }
      throw this.toHttpError(status, parsed ? payload : null, fallbackMessages);
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(controller);
    }
  }
}
