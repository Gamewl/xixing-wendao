import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDebugState } from '../../src/app/debug';
import { SAVE_KEY } from '../../src/config/gameConfig';
import {
  createInitialSaveV4,
  normalizeSaveV4,
  type SaveDataV4,
} from '../../src/domain/rpg/progress';
import { defaultLegacyLoadout, legacyOwnedTreasureIds } from '../../src/domain/rpg/treasureDrop';
import {
  ACCOUNT_MESSAGES,
  AccountError,
  AccountService,
  type AccountServiceOptions,
  type AccountState,
  type AccountUser,
} from '../../src/services/account';
import { SaveStore, type StorageLike } from '../../src/services/saveStore';

// ---------------------------------------------------------------------------
// 测试替身：内存存储 / 假后端 / 可注入定时器
// ---------------------------------------------------------------------------

class FakeStorage implements StorageLike {
  readonly map = new Map<string, string>();
  failWrites = false;

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

interface RecordedCall {
  method: string;
  path: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  credentials: RequestCredentials | undefined;
  signal: AbortSignal | null | undefined;
}

type Handler = (call: RecordedCall) => Response | Promise<Response>;

function normalizeHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headers) return result;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) result[key] = value;
    return result;
  }
  return { ...headers };
}

/** 极简假后端：按 `METHOD path` 路由并记录每次请求（请求体解析为 JSON）。 */
class TestBackend {
  readonly calls: RecordedCall[] = [];
  private readonly handlers = new Map<string, Handler>();
  private readonly apiBase: string;

  constructor(apiBase = '/api') {
    this.apiBase = apiBase.replace(/\/+$/, '');
  }

  on(method: string, path: string, handler: Handler): this {
    this.handlers.set(`${method.toUpperCase()} ${path}`, handler);
    return this;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.startsWith(this.apiBase) ? url.slice(this.apiBase.length) : url;
    const headers = normalizeHeaders(init?.headers);
    let body: unknown;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: RecordedCall = {
      method,
      path,
      url,
      headers,
      body,
      credentials: init?.credentials,
      signal: init?.signal,
    };
    this.calls.push(call);
    const handler = this.handlers.get(`${method} ${path}`);
    if (!handler) throw new Error(`未配置的请求：${method} ${url}`);
    return handler(call);
  };

  callsTo(method: string, path: string): RecordedCall[] {
    return this.calls.filter((call) => call.method === method.toUpperCase() && call.path === path);
  }
}

function makeResponse(status: number, payload?: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (payload === undefined) throw new Error('no body');
      return payload;
    },
  } as unknown as Response;
}

const ok = (payload: unknown, status = 200): Response => makeResponse(status, payload);
const noContent = (): Response => makeResponse(204);

function apiError(
  status: number,
  code: string,
  message: string,
  fields?: Record<string, string>,
): Response {
  return makeResponse(status, { error: { code, message, ...(fields ? { fields } : {}) } });
}

// ---------------------------------------------------------------------------
// 测试数据
// ---------------------------------------------------------------------------

const SESSION_SYNCED_AT = '2026-01-02T03:04:05.000Z';

function makeUser(overrides: Partial<AccountUser> = {}): AccountUser {
  return {
    id: 'u1',
    username: 'wukong',
    nickname: '悟空',
    rankingVisible: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const USER_A = makeUser();
const USER_B = makeUser({ id: 'u2', username: 'bajie', nickname: '八戒' });

type ClearedMap = Record<string, ('基础' | '困难' | '地狱')[]>;

function clearedSave(
  exp: number,
  cleared: ClearedMap = {},
  updatedAt = '2026-01-01T00:00:00.000Z',
): SaveDataV4 {
  return normalizeSaveV4({
    ...createInitialSaveV4(),
    exp,
    cleared,
    inventory: { lingshi: exp, jingwen: 0 },
    updatedAt,
  });
}

/** 真实目录中的旧版宝物（用于 v4 宝物夹具；前 3 件也是旧档默认 loadout）。 */
const TEST_TREASURES = legacyOwnedTreasureIds();
const T_A = TEST_TREASURES[0]!;
const T_B = TEST_TREASURES[1]!;
const T_C = TEST_TREASURES[2]!;

/** 在 v4 存档上写入指定 owned/loadout（规范化后返回）。 */
function withTreasures(
  base: SaveDataV4,
  owned: string[],
  loadout: (string | null)[] = [],
): SaveDataV4 {
  return normalizeSaveV4({
    ...base,
    treasures: {
      owned,
      loadout: [loadout[0] ?? null, loadout[1] ?? null, loadout[2] ?? null],
    },
  });
}

/** 旧服务端可能返回的降级 v3 响应存档（无 treasures、schemaVersion 3）。 */
function legacyV3ResponseSave(base: SaveDataV4): Record<string, unknown> {
  return {
    schemaVersion: 3,
    exp: base.exp,
    cleared: base.cleared,
    bestEval: base.bestEval,
    inventory: base.inventory,
    finaleSeen: base.finaleSeen,
    updatedAt: base.updatedAt,
  };
}

function sessionPayload(
  user: AccountUser,
  save: SaveDataV4,
  syncedAt = SESSION_SYNCED_AT,
): { user: AccountUser; save: SaveDataV4; revision: number; syncedAt: string } {
  return { user, save, revision: 1, syncedAt };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface ScheduledTimer {
  fn: () => void;
  ms: number;
  cancelled: boolean;
  fired: boolean;
}

const activeServices: AccountService[] = [];

interface HarnessOptions {
  storage?: FakeStorage;
  retryDelays?: number[];
  /** 不注入 retryDelays，使用默认 [2000, 5000, 15000, 30000]（由假定时器捕获，不会真实等待）。 */
  useDefaultRetryDelays?: boolean;
  timeoutMs?: number;
  apiBase?: string;
}

function harness(options: HarnessOptions = {}) {
  const storage = options.storage ?? new FakeStorage();
  const saveStore = new SaveStore({ storage });
  const backend = new TestBackend(options.apiBase);
  const timers: ScheduledTimer[] = [];
  const schedule = (fn: () => void, ms: number): unknown => {
    const timer: ScheduledTimer = { fn, ms, cancelled: false, fired: false };
    timers.push(timer);
    return timer;
  };
  const clearSchedule = (handle: unknown): void => {
    const timer = handle as ScheduledTimer | null;
    if (timer && typeof timer === 'object') timer.cancelled = true;
  };
  const serviceOptions: AccountServiceOptions = {
    saveStore,
    fetchImpl: backend.fetch,
    schedule,
    clearSchedule,
  };
  if (options.retryDelays !== undefined) {
    serviceOptions.retryDelays = options.retryDelays;
  } else if (!options.useDefaultRetryDelays) {
    // 测试默认不自动重试；重试由用例显式触发，避免真实等待。
    serviceOptions.retryDelays = [];
  }
  if (options.timeoutMs !== undefined) serviceOptions.timeoutMs = options.timeoutMs;
  if (options.apiBase !== undefined) serviceOptions.apiBase = options.apiBase;
  const service = new AccountService(serviceOptions);
  activeServices.push(service);
  return { storage, saveStore, backend, service, timers };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function waitUntil(predicate: () => boolean, maxTicks = 40): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return;
    await tick();
  }
  throw new Error('waitUntil 超时：条件未满足');
}

function fireTimer(timer: ScheduledTimer | undefined): void {
  if (!timer) throw new Error('没有可触发的定时器');
  expect(timer.cancelled).toBe(false);
  timer.fired = true;
  timer.fn();
}

async function catchAccountError(promise: Promise<unknown>): Promise<AccountError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AccountError);
    return error as AccountError;
  }
  throw new Error('预期抛出 AccountError，但请求成功');
}

async function loginSynced(
  h: ReturnType<typeof harness>,
  user: AccountUser = USER_A,
  serverSave: SaveDataV4 = clearedSave(30, { '1': ['基础'] }),
): Promise<void> {
  h.backend.on('POST', '/auth/login', () => ok(sessionPayload(user, serverSave)));
  await h.service.login({ username: user.username, password: 'password123' });
  expect(h.service.state.phase).toBe('authenticated');
  expect(h.service.state.sync).toBe('synced');
}

function expectDebugMatches(service: AccountService): void {
  const state = service.state;
  expect(getDebugState().account).toEqual({
    phase: state.phase,
    userId: state.user?.id ?? null,
    username: state.user?.username ?? null,
    nickname: state.user?.nickname ?? null,
    rankingVisible: state.user?.rankingVisible ?? null,
    sync: state.sync,
    serviceAvailable: state.serviceAvailable,
    error: state.error,
    lastSyncedAt: state.lastSyncedAt,
  });
}

afterEach(() => {
  for (const service of activeServices.splice(0)) service.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// initialize 会话恢复
// ---------------------------------------------------------------------------

describe('AccountService · initialize 会话恢复', () => {
  it('200 无缓存：采用服务器存档、写账号缓存、切账号槽并同步调试字段；subscribe 立即回调随后通知', async () => {
    const h = harness();
    const serverSave = clearedSave(30, { '1': ['基础'] });
    const syncedAt = '2026-03-01T00:00:00.000Z';
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, serverSave, syncedAt)));

    const states: AccountState[] = [];
    const unsubscribe = h.service.subscribe((state) => states.push(state));
    expect(states).toHaveLength(1);
    // 构造后默认游客；initialize 开始时会发出 checking。
    expect(states[0]!.phase).toBe('guest');

    await expect(h.service.initialize()).resolves.toBeUndefined();
    unsubscribe();
    const state = h.service.state;
    expect(state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: syncedAt,
    });
    expect(state.user).toEqual(USER_A);
    expect(states[states.length - 1]).toBe(state);
    expect(states.some((entry) => entry.phase === 'checking')).toBe(true);
    expect(states.some((entry) => entry.phase === 'authenticated')).toBe(true);

    // GET 会话请求：同源 Cookie、无 CSRF 头/无 body；无缓存不 PUT。
    const calls = h.backend.callsTo('GET', '/auth/session');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/api/auth/session');
    expect(calls[0]!.credentials).toBe('same-origin');
    expect(calls[0]!.headers['X-Requested-With']).toBeUndefined();
    expect(calls[0]!.body).toBeUndefined();
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);

    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.activeUserId).toBe('u1');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(serverSave));
    expect(h.storage.map.has(SAVE_KEY)).toBe(false);
    expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(serverSave),
    );
    expect(h.service.lastRevision).toBe(1);
    expectDebugMatches(h.service);

    // 已登录后再次 initialize 幂等：不重置状态、不重复请求。
    await h.service.initialize();
    expect(h.backend.calls).toHaveLength(1);
    expect(h.service.state).toMatchObject({ phase: 'authenticated', sync: 'synced' });
  });

  it('401：游客、服务可用、无错误；不加载未验证的账号缓存，游客档保持活动', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(60, { '1': ['基础'] });
    const accountCache = clearedSave(999, { '1': ['基础', '困难', '地狱'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(accountCache));
    const h = harness({ storage });
    h.backend.on('GET', '/auth/session', () => apiError(401, 'UNAUTHENTICATED', '未登录'));

    await expect(h.service.initialize()).resolves.toBeUndefined();
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    // 未验证的账号缓存保持原样，既未加载也未删除。
    expect(h.storage.map.get(`${SAVE_KEY}:user:u1`)).toBe(JSON.stringify(accountCache));
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
    expect(h.service.lastRevision).toBeNull();
    expectDebugMatches(h.service);
  });

  const unavailableCases: [string, Handler][] = [
    [
      '网络失败',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
    ['503 服务不可用', () => apiError(503, 'SERVICE_UNAVAILABLE', '账号服务维护中')],
    ['200 但响应体异常', () => ok({ unexpected: true })],
  ];

  it.each(unavailableCases)(
    'initialize %s：以游客继续、serviceAvailable=false、中文友好提示、不抛错、不加载缓存',
    async (_label, handler) => {
      const storage = new FakeStorage();
      const guestSave = clearedSave(45, { '1': ['基础'] });
      const accountCache = clearedSave(888, { '1': ['基础', '困难', '地狱'] });
      storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
      storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(accountCache));
      const h = harness({ storage });
      h.backend.on('GET', '/auth/session', handler);

      await expect(h.service.initialize()).resolves.toBeUndefined();
      expect(h.service.state).toMatchObject({
        phase: 'guest',
        user: null,
        sync: 'guest',
        serviceAvailable: false,
        error: ACCOUNT_MESSAGES.serviceUnavailable,
        lastSyncedAt: null,
      });
      expect(h.saveStore.activeSlotKind).toBe('guest');
      expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
      expect(h.storage.map.get(`${SAVE_KEY}:user:u1`)).toBe(JSON.stringify(accountCache));
      expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
      expect(h.service.lastRevision).toBeNull();
    },
  );

  it('initialize 会话超时：约 2500ms 兜底回退游客不可用，不抛错、不挂起', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.backend.on('GET', '/auth/session', () => new Promise<Response>(() => undefined));
    let settled = false;
    const started = h.service.initialize();
    void started.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(2499);
    expect(settled).toBe(false);
    expect(h.service.state.phase).toBe('checking');

    await vi.advanceTimersByTimeAsync(1);
    await started;
    expect(settled).toBe(true);
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.serviceUnavailable,
    });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
  });

  it('initialize 带缓存且首次合并 PUT 挂起：仍在约 2500ms 总预算内返回，登录成功并标记 offline/pending、采用本地缓存', async () => {
    vi.useFakeTimers();
    const storage = new FakeStorage();
    const localCache = clearedSave(90, { '1': ['基础', '困难'] });
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(localCache));
    const h = harness({ storage, retryDelays: [] });
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, clearedSave(30))));
    h.backend.on('PUT', '/save', () => new Promise<Response>(() => undefined));
    let settled = false;
    const started = h.service.initialize();
    void started.then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(2500);
    await started;
    expect(settled).toBe(true);
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'offline',
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.syncOffline,
    });
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(localCache));
    expect(h.timers).toHaveLength(0); // retryDelays=[]：不自动重试，但保留待上传进度
  });

  it('200 且有本地缓存：先 PUT 合并（含离线成绩）再采用服务器 canonical；游客档不动', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(12, { '1': ['基础'] });
    const localCache = clearedSave(90, { '1': ['基础', '困难'] });
    const serverSave = clearedSave(30, { '1': ['基础'] });
    const canonical = clearedSave(160, { '1': ['基础', '困难', '地狱'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(localCache));
    const h = harness({ storage });
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, serverSave)));
    h.backend.on('PUT', '/save', (call) => {
      expect((call.body as { save: SaveDataV4 }).save).toEqual(normalizeSaveV4(localCache));
      return ok({ save: canonical, revision: 3, syncedAt: '2026-03-01T00:00:05.000Z' });
    });

    await h.service.initialize();
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: '2026-03-01T00:00:05.000Z',
    });
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.backend.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /auth/session',
      'PUT /save',
    ]);
    const putCall = h.backend.callsTo('PUT', '/save')[0]!;
    expect(putCall.headers['X-Requested-With']).toBe('xixing-wendao');
    expect(putCall.headers['Content-Type']).toBe('application/json');
    expect(putCall.credentials).toBe('same-origin');

    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.activeUserId).toBe('u1');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(canonical));
    expect(h.service.lastRevision).toBe(3);
    // 游客档原样保留。
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
  });

  it('200 有缓存但 PUT 合并失败（网络）：登录仍成功、采用本地缓存为活动存档、标记 offline 并退避重试，恢复后采用 canonical', async () => {
    const storage = new FakeStorage();
    const localCache = clearedSave(90, { '1': ['基础', '困难'] });
    const serverSave = clearedSave(30, { '1': ['基础'] });
    const canonical = clearedSave(200, { '1': ['基础', '困难', '地狱'] });
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(localCache));
    const h = harness({ storage, retryDelays: [25, 50] });
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, serverSave)));
    let putAttempts = 0;
    h.backend.on('PUT', '/save', () => {
      putAttempts += 1;
      if (putAttempts === 1) throw new TypeError('Failed to fetch');
      return ok({ save: canonical, revision: 3, syncedAt: '2026-03-01T00:00:09.000Z' });
    });

    await h.service.initialize();
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'offline',
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.syncOffline,
      lastSyncedAt: SESSION_SYNCED_AT,
    });
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(localCache));
    expect(h.service.lastRevision).toBe(1); // 合并未成功时保留 Session 的 revision
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]!.ms).toBe(25);
    expect(h.timers[0]!.cancelled).toBe(false);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(1);

    // 退避后重试成功：采用服务器 canonical。
    fireTimer(h.timers[0]);
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(2);
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: '2026-03-01T00:00:09.000Z',
    });
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(canonical));
  });

  it('200 有缓存但 PUT 返回 5xx：登录成功、采用本地缓存、sync=error、serviceAvailable=false 并可重试', async () => {
    const storage = new FakeStorage();
    const localCache = clearedSave(90, { '1': ['基础', '困难'] });
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(localCache));
    const h = harness({ storage, retryDelays: [10] });
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, clearedSave(30))));
    h.backend.on('PUT', '/save', () => apiError(500, 'INTERNAL_ERROR', '服务器开小差了'));

    await h.service.initialize();
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'error',
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.syncError,
    });
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(localCache));
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]!.ms).toBe(10);
  });

  it('游客且服务不可用后再次 initialize 可重试会话：恢复成功则进入已登录并清错误', async () => {
    const h = harness();
    let sessionCalls = 0;
    h.backend.on('GET', '/auth/session', () => {
      sessionCalls += 1;
      if (sessionCalls === 1) throw new TypeError('Failed to fetch');
      return ok(sessionPayload(USER_A, clearedSave(30)));
    });
    await h.service.initialize();
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.serviceUnavailable,
    });

    const phases: string[] = [];
    const unsubscribe = h.service.subscribe((state) => phases.push(state.phase));
    await h.service.initialize();
    unsubscribe();
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      serviceAvailable: true,
      error: null,
    });
    expect(phases).toContain('checking');
    expect(sessionCalls).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 登录 / 注册
// ---------------------------------------------------------------------------

describe('AccountService · 注册与登录', () => {
  it('login 成功：请求契约（trim 用户名、同源 Cookie、CSRF/JSON 头）、无缓存直接采用服务器档，不自动导入游客', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(45, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage });
    const serverSave = clearedSave(70, { '1': ['基础', '困难'] });
    const normalizedUser = makeUser({ nickname: '齐天大圣' });
    h.backend.on('POST', '/auth/login', (call) => {
      expect(call.headers['X-Requested-With']).toBe('xixing-wendao');
      expect(call.headers['Content-Type']).toBe('application/json');
      expect(call.credentials).toBe('same-origin');
      // 用户名提交前 trim；密码保持原样（含首尾空格）。
      expect(call.body).toEqual({ username: 'wukong', password: ' secret pass ' });
      return ok(sessionPayload(normalizedUser, serverSave, '2026-04-01T00:00:00.000Z'));
    });

    await h.service.login({ username: '  wukong  ', password: ' secret pass ' });
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: '2026-04-01T00:00:00.000Z',
    });
    // 以服务器返回的 user 为准（昵称已规范化）。
    expect(h.service.state.user).toEqual(normalizedUser);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.activeUserId).toBe('u1');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(serverSave));
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
    // 不自动导入游客：游客档保持原样且仍被 hasGuestProgress 识别。
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
    expect(h.service.hasGuestProgress()).toBe(true);
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(serverSave),
    );
    expectDebugMatches(h.service);
  });

  it('login 失败（401 凭据错误 / 422 字段错误 / 网络失败）：抛 AccountError，保持游客阶段、活动槽、游客档与账号缓存不变', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(30, { '1': ['基础'] });
    const accountCache = clearedSave(500, { '1': ['基础', '困难', '地狱'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(accountCache));
    const h = harness({ storage });
    let attempts = 0;
    h.backend.on('POST', '/auth/login', () => {
      attempts += 1;
      if (attempts === 1) return apiError(401, 'INVALID_CREDENTIALS', '用户名或密码错误');
      if (attempts === 2) {
        return apiError(422, 'VALIDATION_ERROR', '输入不符合要求', {
          username: '用户名格式不正确',
          password: '密码长度需为 8–128 位',
        });
      }
      throw new TypeError('Failed to fetch');
    });
    const stateBefore = h.service.state;

    const wrong = await catchAccountError(
      h.service.login({ username: 'wukong', password: 'wrong-pass' }),
    );
    expect(wrong.code).toBe('INVALID_CREDENTIALS');
    expect(wrong.status).toBe(401);
    expect(wrong.message).toBe('用户名或密码错误');
    expect(wrong.fields).toBeUndefined();
    expect(h.service.state).toBe(stateBefore);
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
    });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(storage.map.get(`${SAVE_KEY}:user:u1`)).toBe(JSON.stringify(accountCache));

    const invalid = await catchAccountError(
      h.service.login({ username: 'wukong', password: 'x' }),
    );
    expect(invalid.code).toBe('VALIDATION_ERROR');
    expect(invalid.status).toBe(422);
    expect(invalid.message).toBe('输入不符合要求');
    expect(invalid.fields).toEqual({
      username: '用户名格式不正确',
      password: '密码长度需为 8–128 位',
    });
    expect(h.service.state).toBe(stateBefore);

    const network = await catchAccountError(
      h.service.login({ username: 'wukong', password: 'x' }),
    );
    expect(network.code).toBe('NETWORK');
    expect(network.status).toBe(0);
    expect(network.message).toBe(ACCOUNT_MESSAGES.network);
    expect(h.service.state).toBe(stateBefore);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
  });

  it('register 成功（201）：trim 用户名提交、采用新账号并写缓存，不自动导入游客', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(55, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage });
    const serverSave = clearedSave(20, { '1': ['基础'] });
    h.backend.on('POST', '/auth/register', (call) => {
      expect(call.headers['X-Requested-With']).toBe('xixing-wendao');
      expect(call.headers['Content-Type']).toBe('application/json');
      expect(call.credentials).toBe('same-origin');
      expect(call.body).toEqual({ username: 'bajie', nickname: '八戒', password: 'password123' });
      return ok(sessionPayload(USER_B, serverSave, '2026-04-02T00:00:00.000Z'), 201);
    });

    await h.service.register({
      username: '  bajie ',
      nickname: '八戒',
      password: 'password123',
    });
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: '2026-04-02T00:00:00.000Z',
    });
    expect(h.service.state.user).toEqual(USER_B);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.activeUserId).toBe('u2');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(serverSave));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u2`)!)).toEqual(
      normalizeSaveV4(serverSave),
    );
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
  });

  it('register 失败（409 重名）：抛 AccountError 保留中文提示，仍为游客且不切换活动槽', async () => {
    const h = harness();
    h.backend.on('POST', '/auth/register', () =>
      apiError(409, 'USERNAME_TAKEN', '该用户名已被占用，请换一个试试'),
    );
    const error = await catchAccountError(
      h.service.register({ username: 'wukong', nickname: '悟空', password: 'password123' }),
    );
    expect(error.code).toBe('USERNAME_TAKEN');
    expect(error.status).toBe(409);
    expect(error.message).toBe('该用户名已被占用，请换一个试试');
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
    });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
    expect(h.storage.map.has(`${SAVE_KEY}:user:u1`)).toBe(false);
  });

  it('普通请求超时（login）：超时中止请求并抛 TIMEOUT(status=0)，状态与活动槽不变', async () => {
    vi.useFakeTimers();
    const h = harness({ timeoutMs: 30 });
    let capturedSignal: AbortSignal | null | undefined;
    h.backend.on('POST', '/auth/login', (call) => {
      capturedSignal = call.signal;
      return new Promise<Response>(() => undefined);
    });
    const loginPromise = h.service.login({ username: 'wukong', password: 'password123' });
    let settled = false;
    void loginPromise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(29);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await catchAccountError(loginPromise);
    expect(settled).toBe(true);
    expect(error.code).toBe('TIMEOUT');
    expect(error.status).toBe(0);
    expect(error.message).toBe(ACCOUNT_MESSAGES.timeout);
    expect(capturedSignal?.aborted).toBe(true);
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
    });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.storage.map.has(`${SAVE_KEY}:user:u1`)).toBe(false);
    expect(h.service.lastRevision).toBeNull();
  });

  it('支持注入 apiBase（默认 /api），请求 URL 随之切换', async () => {
    const h = harness({ apiBase: '/custom-api/' });
    h.backend.on('POST', '/auth/login', () => ok(sessionPayload(USER_B, clearedSave(10))));
    await h.service.login({ username: 'bajie', password: 'password123' });
    const calls = h.backend.callsTo('POST', '/auth/login');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/custom-api/auth/login');
    expect(h.service.state.phase).toBe('authenticated');
  });
});

// ---------------------------------------------------------------------------
// 同步队列
// ---------------------------------------------------------------------------

describe('AccountService · 账号槽保存与同步队列', () => {
  it('本地保存触发串行上传：最新优先，旧响应不覆盖较新本地存档，最终采用最新 canonical 且回写不再触发上传', async () => {
    const h = harness();
    await loginSynced(h);
    const putDeferred: Deferred<Response>[] = [];
    h.backend.on('PUT', '/save', () => {
      const pending = deferred<Response>();
      putDeferred.push(pending);
      return pending.promise;
    });

    const saveA = clearedSave(50, { '1': ['基础'] });
    const saveB = clearedSave(120, { '1': ['基础', '困难'] });
    const canonicalA = clearedSave(180, { '1': ['基础'] });
    const canonicalB = clearedSave(260, { '1': ['基础', '困难', '地狱'] });

    // 本地保存 A → 立即入队，先落本地再上传；状态 syncing。
    expect(h.saveStore.saveV4(saveA)).toBe(true);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(saveA));
    await waitUntil(() => putDeferred.length === 1);
    expect(h.service.state.sync).toBe('syncing');
    expect(h.service.state.error).toBeNull();
    expect((h.backend.callsTo('PUT', '/save')[0]!.body as { save: SaveDataV4 }).save).toEqual(
      normalizeSaveV4(saveA),
    );

    // 上传进行中又保存 B：最新状态优先，旧响应不得覆盖 B；串行不并发 PUT。
    expect(h.saveStore.saveV4(saveB)).toBe(true);
    expect(h.service.state.sync).toBe('pending');
    expect(putDeferred).toHaveLength(1);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(saveB));

    // 旧请求返回 canonical A（与本地 B 不同）：不得覆盖本地 B，继续上传 B。
    putDeferred[0]!.resolve(
      ok({ save: canonicalA, revision: 2, syncedAt: '2026-05-01T00:00:01.000Z' }),
    );
    await waitUntil(() => putDeferred.length === 2);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(saveB));
    expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(saveB));
    expect((h.backend.callsTo('PUT', '/save')[1]!.body as { save: SaveDataV4 }).save).toEqual(
      normalizeSaveV4(saveB),
    );
    expect(h.service.state.sync).toBe('syncing');
    expect(h.service.state.lastSyncedAt).toBe('2026-05-01T00:00:01.000Z');
    expect(h.service.lastRevision).toBe(2);

    // 最新请求返回 canonical B：采用并写回账号缓存，状态 synced。
    putDeferred[1]!.resolve(
      ok({ save: canonicalB, revision: 3, syncedAt: '2026-05-01T00:00:05.000Z' }),
    );
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonicalB));
    expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(canonicalB),
    );
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      error: null,
      serviceAvailable: true,
      lastSyncedAt: '2026-05-01T00:00:05.000Z',
    });
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(2);
    expect(h.service.lastRevision).toBe(3);

    // canonical 回写（直接写缓存）不触发再次上传；游客档不受影响。
    await tick();
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(2);
    expect(h.saveStore.loadGuestSaveV4()).toEqual(createInitialSaveV4());
  });

  it('默认退避序列 2000/5000/15000/30000 后持续 30000；网络失败 offline 后重试成功采用 canonical', async () => {
    const h = harness({ useDefaultRetryDelays: true });
    await loginSynced(h);
    const localSave = clearedSave(80, { '1': ['基础'] });
    const canonical = clearedSave(200, { '1': ['基础', '困难'] });
    let willFail = true;
    let puts = 0;
    h.backend.on('PUT', '/save', () => {
      puts += 1;
      if (willFail) throw new TypeError('Failed to fetch');
      return ok({ save: canonical, revision: 2, syncedAt: '2026-06-01T00:00:00.000Z' });
    });

    h.saveStore.saveV4(localSave);
    await waitUntil(() => h.service.state.sync === 'offline');
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      user: expect.objectContaining({ id: 'u1' }),
      sync: 'offline',
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.syncOffline,
    });
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(localSave));
    expect(puts).toBe(1);
    expect(h.timers.map((timer) => timer.ms)).toEqual([2000]);

    const expectedDelays = [2000, 5000, 15000, 30000, 30000];
    for (let i = 1; i < expectedDelays.length; i += 1) {
      fireTimer(h.timers[i - 1]);
      await waitUntil(() => puts === i + 1 && h.service.state.sync === 'offline');
      expect(h.timers.map((timer) => timer.ms)).toEqual(expectedDelays.slice(0, i + 1));
    }

    willFail = false;
    fireTimer(h.timers[expectedDelays.length - 1]);
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(puts).toBe(6);
    expect(h.service.state).toMatchObject({
      serviceAvailable: true,
      error: null,
      lastSyncedAt: '2026-06-01T00:00:00.000Z',
    });
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(canonical),
    );
  });

  it('注入 retryDelays 生效；本地新保存与 flush 立即重试并取消等待中的定时器', async () => {
    const h = harness({ retryDelays: [10, 20] });
    await loginSynced(h);
    const canonical = clearedSave(300, { '1': ['基础', '困难', '地狱'] });
    let willFail = true;
    let puts = 0;
    h.backend.on('PUT', '/save', () => {
      puts += 1;
      if (willFail) throw new TypeError('Failed to fetch');
      return ok({ save: canonical, revision: 4, syncedAt: '2026-06-02T00:00:00.000Z' });
    });

    h.saveStore.saveV4(clearedSave(40, { '1': ['基础'] }));
    await waitUntil(() => h.service.state.sync === 'offline');
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]!.ms).toBe(10);

    // 新保存到达：立即上传并取消旧定时器（不等 10ms）。
    willFail = false;
    h.saveStore.saveV4(clearedSave(60, { '1': ['基础', '困难'] }));
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(h.timers[0]!.cancelled).toBe(true);
    expect(puts).toBe(2);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(h.service.state.lastSyncedAt).toBe('2026-06-02T00:00:00.000Z');

    // flush 在待重试时立即重试（再次离线），取消等待中的定时器。
    willFail = true;
    h.saveStore.saveV4(clearedSave(70, { '1': ['基础'] }));
    await waitUntil(() => h.service.state.sync === 'offline');
    const timersBefore = h.timers.length;
    expect(h.timers[timersBefore - 1]!.ms).toBe(10);
    willFail = false;
    await expect(h.service.flush()).resolves.toBe(true);
    // flush 立即上传并取消等待中的定时器，不会再排新的定时器。
    expect(h.timers).toHaveLength(timersBefore);
    expect(h.timers[timersBefore - 1]!.ms).toBe(10);
    expect(h.timers[timersBefore - 1]!.cancelled).toBe(true);
    expect(puts).toBe(4);
    expect(h.service.state.sync).toBe('synced');
  });

  it('window online/focus 事件立即重试；dispose 解绑监听', async () => {
    const windowListeners = new Map<string, Set<() => void>>();
    const fakeWindow = {
      addEventListener: (type: string, listener: () => void): void => {
        if (!windowListeners.has(type)) windowListeners.set(type, new Set());
        windowListeners.get(type)!.add(listener);
      },
      removeEventListener: (type: string, listener: () => void): void => {
        windowListeners.get(type)?.delete(listener);
      },
    };
    vi.stubGlobal('window', fakeWindow);
    const h = harness({ retryDelays: [5000] });
    expect(windowListeners.get('online')?.size).toBe(1);
    expect(windowListeners.get('focus')?.size).toBe(1);
    await loginSynced(h);

    const canonical = clearedSave(140, { '1': ['基础', '困难'] });
    let willFail = true;
    let puts = 0;
    h.backend.on('PUT', '/save', () => {
      puts += 1;
      if (willFail) throw new TypeError('Failed to fetch');
      return ok({ save: canonical, revision: 3, syncedAt: '2026-06-03T00:00:00.000Z' });
    });
    h.saveStore.saveV4(clearedSave(60, { '1': ['基础'] }));
    await waitUntil(() => h.service.state.sync === 'offline');
    expect(h.timers[0]!.ms).toBe(5000);

    // online：立即重试（仍失败）→ 旧定时器取消并重新排期。
    for (const listener of [...(windowListeners.get('online') ?? [])]) listener();
    await waitUntil(() => puts === 2 && h.service.state.sync === 'offline');
    expect(h.timers[0]!.cancelled).toBe(true);

    // focus：立即重试成功。
    willFail = false;
    for (const listener of [...(windowListeners.get('focus') ?? [])]) listener();
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(puts).toBe(3);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(h.service.state.lastSyncedAt).toBe('2026-06-03T00:00:00.000Z');

    h.service.dispose();
    expect(windowListeners.get('online')?.size).toBe(0);
    expect(windowListeners.get('focus')?.size).toBe(0);
    expect(h.timers.every((timer) => timer.cancelled || timer.fired)).toBe(true);
  });

  it('同步失败状态：网络 → offline（serviceAvailable=false）；5xx → error（serviceAvailable=false）；其他 4xx → error（serviceAvailable=true）', async () => {
    const h = harness({ retryDelays: [100] });
    await loginSynced(h);
    let mode: 'network' | '500' | '422' = 'network';
    h.backend.on('PUT', '/save', () => {
      if (mode === 'network') throw new TypeError('Failed to fetch');
      if (mode === '500') return apiError(500, 'INTERNAL_ERROR', '服务器开小差了');
      return apiError(422, 'VALIDATION_ERROR', '存档数据不合法');
    });

    h.saveStore.saveV4(clearedSave(40, { '1': ['基础'] }));
    await waitUntil(() => h.service.state.sync === 'offline');
    expect(h.service.state).toMatchObject({
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.syncOffline,
    });

    mode = '500';
    fireTimer(h.timers[h.timers.length - 1]);
    await waitUntil(() => h.service.state.sync === 'error');
    expect(h.service.state).toMatchObject({
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.syncError,
    });
    // 服务器 5xx 也保留待上传进度，可继续退避重试。
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(clearedSave(40, { '1': ['基础'] })));

    mode = '422';
    fireTimer(h.timers[h.timers.length - 1]);
    await waitUntil(() => {
      const state = h.service.state;
      return state.sync === 'error' && state.serviceAvailable === true;
    });
    expect(h.service.state.error).toBe(ACCOUNT_MESSAGES.syncError);
  });
});

// ---------------------------------------------------------------------------
// 登录过期（401）与重新登录合并
// ---------------------------------------------------------------------------

describe('AccountService · 登录过期（expired）', () => {
  it('同步 PUT 返回 401 → expired/auth-expired：保留用户、账号槽与离线进度，停止重试；同账号重新登录先 PUT 合并本地缓存', async () => {
    const h = harness({ retryDelays: [1000] });
    await loginSynced(h, USER_A, clearedSave(30, { '1': ['基础'] }));
    h.backend.on('PUT', '/save', () => apiError(401, 'UNAUTHENTICATED', '登录已过期'));
    const saveA = clearedSave(70, { '1': ['基础', '困难'] });
    const saveB = clearedSave(130, { '1': ['基础', '困难', '地狱'] });

    h.saveStore.saveV4(saveA);
    await waitUntil(() => h.service.state.phase === 'expired');
    expect(h.service.state).toMatchObject({
      phase: 'expired',
      sync: 'auth-expired',
      serviceAvailable: true,
      error: ACCOUNT_MESSAGES.authExpired,
      lastSyncedAt: SESSION_SYNCED_AT,
    });
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.activeUserId).toBe('u1');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(saveA));
    expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(saveA));
    expect(h.timers).toHaveLength(0); // 401 停止重试
    expect(h.service.lastRevision).toBe(1);
    expectDebugMatches(h.service);

    // 过期后继续离线游玩：写入账号缓存、保持 expired、不发起 PUT、不排重试。
    const putsBefore = h.backend.callsTo('PUT', '/save').length;
    h.saveStore.saveV4(saveB);
    await tick();
    expect(h.service.state.phase).toBe('expired');
    expect(h.service.state.sync).toBe('auth-expired');
    expect(h.service.state.error).toBe(ACCOUNT_MESSAGES.authExpired);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(putsBefore);
    expect(h.timers).toHaveLength(0);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(saveB));
    await expect(h.service.flush()).resolves.toBe(false);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(putsBefore);

    // 同一账号重新登录：读取账号缓存（含过期后离线进度）先 PUT 合并，采用 canonical。
    const canonical = clearedSave(260, { '1': ['基础', '困难', '地狱'] });
    h.backend.on('POST', '/auth/login', () =>
      ok(sessionPayload(USER_A, clearedSave(30), '2026-07-01T00:00:00.000Z')),
    );
    let putBody: SaveDataV4 | null = null;
    h.backend.on('PUT', '/save', (call) => {
      putBody = (call.body as { save: SaveDataV4 }).save;
      return ok({ save: canonical, revision: 9, syncedAt: '2026-07-01T00:00:09.000Z' });
    });
    await h.service.login({ username: 'wukong', password: 'password123' });
    expect(putBody).toEqual(normalizeSaveV4(saveB));
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: '2026-07-01T00:00:09.000Z',
    });
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(canonical),
    );
    expect(h.service.lastRevision).toBe(9);
  });

  it('expired 状态退出：服务端 logout 返回 401 也视为完成，强制切游客，保留账号缓存与游客档', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(15, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage, retryDelays: [] });
    await loginSynced(h);
    h.backend.on('PUT', '/save', () => apiError(401, 'UNAUTHENTICATED', '登录已过期'));
    const offlineSave = clearedSave(75, { '1': ['基础', '困难'] });
    h.saveStore.saveV4(offlineSave);
    await waitUntil(() => h.service.state.phase === 'expired');

    h.backend.on('POST', '/auth/logout', () => apiError(401, 'UNAUTHENTICATED', '登录已过期'));
    await expect(h.service.logout()).resolves.toEqual({ loggedOut: true, pending: false });
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
    expect(h.service.lastRevision).toBeNull();
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(offlineSave),
    );
    expect(h.backend.callsTo('POST', '/auth/logout')).toHaveLength(1);
  });

  it('expired 状态退出：服务端 logout 网络失败也强制切游客，保留缓存', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(16, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage, retryDelays: [] });
    await loginSynced(h);
    h.backend.on('PUT', '/save', () => apiError(401, 'UNAUTHENTICATED', '登录已过期'));
    const offlineSave = clearedSave(76, { '1': ['基础', '困难'] });
    h.saveStore.saveV4(offlineSave);
    await waitUntil(() => h.service.state.phase === 'expired');
    h.backend.on('POST', '/auth/logout', () => {
      throw new TypeError('Failed to fetch');
    });

    await expect(h.service.logout()).resolves.toEqual({ loggedOut: true, pending: false });
    expect(h.service.state).toMatchObject({ phase: 'guest', user: null, sync: 'guest' });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(offlineSave),
    );
  });
});

// ---------------------------------------------------------------------------
// 退出登录
// ---------------------------------------------------------------------------

describe('AccountService · 退出登录', () => {
  it('有未同步进度且 force=false：返回 pending 且不改状态；force=true 先尽力 flush（失败也继续）再 logout，切游客并保留账号缓存与游客档', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(20, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage, retryDelays: [5000] });
    await loginSynced(h);
    h.backend.on('PUT', '/save', () => {
      throw new TypeError('Failed to fetch');
    });
    let logoutCalls = 0;
    h.backend.on('POST', '/auth/logout', () => {
      logoutCalls += 1;
      return noContent();
    });
    const offlineSave = clearedSave(85, { '1': ['基础', '困难'] });
    h.saveStore.saveV4(offlineSave);
    await waitUntil(() => h.service.state.sync === 'offline');

    const stateBefore = h.service.state;
    await expect(h.service.logout()).resolves.toEqual({ loggedOut: false, pending: true });
    expect(h.service.state).toBe(stateBefore);
    expect(logoutCalls).toBe(0);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.service.state.error).toBe(ACCOUNT_MESSAGES.syncOffline);

    // force：再尝试一次 flush（仍失败）→ 继续 POST logout → 切游客。
    await expect(h.service.logout({ force: true })).resolves.toEqual({
      loggedOut: true,
      pending: false,
    });
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(2);
    expect(logoutCalls).toBe(1);
    expect(h.backend.calls.map((call) => `${call.method} ${call.path}`).slice(-2)).toEqual([
      'PUT /save',
      'POST /auth/logout',
    ]);
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
    expect(h.service.lastRevision).toBeNull();
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(offlineSave),
    );
    expect(h.timers.every((timer) => timer.cancelled || timer.fired)).toBe(true);
    expectDebugMatches(h.service);
  });

  it('logout({force:true}) 且 flush 成功：先上传 canonical 再 POST logout；账号缓存保留 canonical，游客档不动', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(21, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage, retryDelays: [1000] });
    await loginSynced(h);
    const offlineSave = clearedSave(86, { '1': ['基础', '困难'] });
    const canonical = clearedSave(220, { '1': ['基础', '困难', '地狱'] });
    let fail = true;
    h.backend.on('PUT', '/save', () => {
      if (fail) throw new TypeError('Failed to fetch');
      return ok({ save: canonical, revision: 4, syncedAt: '2026-08-02T00:00:00.000Z' });
    });
    h.backend.on('POST', '/auth/logout', () => noContent());
    h.saveStore.saveV4(offlineSave);
    await waitUntil(() => h.service.state.sync === 'offline');
    fail = false;

    await expect(h.service.logout({ force: true })).resolves.toEqual({
      loggedOut: true,
      pending: false,
    });
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(2);
    expect(h.backend.calls.map((call) => `${call.method} ${call.path}`).slice(-2)).toEqual([
      'PUT /save',
      'POST /auth/logout',
    ]);
    expect(h.service.state).toMatchObject({ phase: 'guest', user: null, sync: 'guest' });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    // 上传成功后的 canonical 保留在账号缓存，供下次登录继续合并。
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(canonical),
    );
  });

  it('force 退出时 flush 遇 401：转 expired 后仍强制切游客，保留本地缓存', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(22, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage, retryDelays: [1000] });
    await loginSynced(h);
    const putDeferred: Deferred<Response>[] = [];
    h.backend.on('PUT', '/save', () => {
      const pending = deferred<Response>();
      putDeferred.push(pending);
      return pending.promise;
    });
    h.backend.on('POST', '/auth/logout', () => apiError(401, 'UNAUTHENTICATED', '登录已过期'));
    const offlineSave = clearedSave(87, { '1': ['基础', '困难'] });
    h.saveStore.saveV4(offlineSave);
    await waitUntil(() => putDeferred.length === 1);

    const phases: string[] = [];
    h.service.subscribe((state) => phases.push(state.phase));
    const logoutPromise = h.service.logout({ force: true });
    putDeferred[0]!.resolve(apiError(401, 'UNAUTHENTICATED', '登录已过期'));
    await expect(logoutPromise).resolves.toEqual({ loggedOut: true, pending: false });
    // flush 先转入 expired，随后按过期退出流程 POST logout 并强制切游客。
    expect(phases).toContain('expired');
    expect(h.backend.callsTo('POST', '/auth/logout')).toHaveLength(1);
    expect(h.service.state).toMatchObject({ phase: 'guest', user: null, sync: 'guest' });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(offlineSave),
    );
  });

  it('无待同步时 logout：POST 契约（无 body、带 CSRF 头、无 Content-Type），切游客并保留账号缓存和游客档', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(23, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage });
    const serverSave = clearedSave(33, { '1': ['基础'] });
    await loginSynced(h, USER_A, serverSave);
    h.backend.on('POST', '/auth/logout', (call) => {
      expect(call.headers['X-Requested-With']).toBe('xixing-wendao');
      expect(call.headers['Content-Type']).toBeUndefined();
      expect(call.body).toBeUndefined();
      expect(call.credentials).toBe('same-origin');
      return noContent();
    });
    await expect(h.service.logout()).resolves.toEqual({ loggedOut: true, pending: false });
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(serverSave),
    );
    // 不删账号缓存。
    expect(storage.map.has(`${SAVE_KEY}:user:u1`)).toBe(true);
  });

  it('logout 请求失败：抛 AccountError，保持登录状态、账号槽与存档不变（不假装退出）', async () => {
    const h = harness();
    const serverSave = clearedSave(33, { '1': ['基础'] });
    await loginSynced(h, USER_A, serverSave);
    h.backend.on('POST', '/auth/logout', () =>
      apiError(503, 'SERVICE_UNAVAILABLE', '账号服务暂不可用，请稍后再试'),
    );
    const stateBefore = h.service.state;
    const error = await catchAccountError(h.service.logout());
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
    expect(error.status).toBe(503);
    expect(error.message).toBe('账号服务暂不可用，请稍后再试');
    expect(h.service.state).toBe(stateBefore);
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      user: USER_A,
      sync: 'synced',
    });
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(serverSave));
    expect(h.backend.callsTo('POST', '/auth/logout')).toHaveLength(1);
  });

  it('force 退出时 logout 请求失败：抛错并保持登录、账号槽与本地缓存；禁用自动重试时不额外发起请求', async () => {
    const h = harness({ retryDelays: [] });
    const serverSave = clearedSave(34, { '1': ['基础'] });
    await loginSynced(h, USER_A, serverSave);
    h.backend.on('PUT', '/save', () => {
      throw new TypeError('Failed to fetch');
    });
    h.backend.on('POST', '/auth/logout', () =>
      apiError(503, 'SERVICE_UNAVAILABLE', '账号服务暂不可用，请稍后再试'),
    );
    const offlineSave = clearedSave(88, { '1': ['基础', '困难'] });
    h.saveStore.saveV4(offlineSave);
    await waitUntil(() => h.service.state.sync === 'offline');

    const error = await catchAccountError(h.service.logout({ force: true }));
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
    expect(error.status).toBe(503);
    expect(error.message).toBe('账号服务暂不可用，请稍后再试');
    // 初次保存失败 + force flush 再次失败；logout 失败后不额外抢跑重试。
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(2);
    expect(h.backend.callsTo('POST', '/auth/logout')).toHaveLength(1);
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      user: USER_A,
      sync: 'offline',
      serviceAvailable: false,
      error: ACCOUNT_MESSAGES.syncOffline,
    });
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(offlineSave));
    expect(h.timers).toHaveLength(0);

    // 之后手动 flush 仍可成功并恢复 synced。
    h.backend.on('PUT', '/save', () =>
      ok({ save: offlineSave, revision: 4, syncedAt: '2026-08-03T00:00:00.000Z' }),
    );
    await expect(h.service.flush()).resolves.toBe(true);
    expect(h.service.state.sync).toBe('synced');
    expect(h.service.lastRevision).toBe(4);
  });

  it('游客状态下 logout 直接返回已退出且不发请求', async () => {
    const h = harness();
    await expect(h.service.logout()).resolves.toEqual({ loggedOut: true, pending: false });
    expect(h.service.state.phase).toBe('guest');
    expect(h.backend.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 资料 / 改密 / 删除账号
// ---------------------------------------------------------------------------

describe('AccountService · 资料、密码与删除账号', () => {
  it('updateProfile：只更新 user（采用服务器规范化值），不影响存档与同步状态；422 字段错误/网络失败抛错且保持原状态', async () => {
    const h = harness();
    await loginSynced(h);
    const saveBefore = h.saveStore.loadV4();
    const lastSyncedBefore = h.service.state.lastSyncedAt;
    const updatedUser = makeUser({
      nickname: '斗战胜佛',
      rankingVisible: false,
      updatedAt: '2026-09-01T00:00:00.000Z',
    });
    h.backend.on('PATCH', '/me', (call) => {
      expect(call.headers['X-Requested-With']).toBe('xixing-wendao');
      expect(call.headers['Content-Type']).toBe('application/json');
      expect(call.credentials).toBe('same-origin');
      expect(call.body).toEqual({ nickname: ' 斗战胜佛 ', rankingVisible: false });
      return ok({ user: updatedUser });
    });

    await h.service.updateProfile({ nickname: ' 斗战胜佛 ', rankingVisible: false });
    expect(h.service.state.user).toEqual(updatedUser);
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: lastSyncedBefore,
    });
    expect(h.saveStore.loadV4()).toEqual(saveBefore);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
    expectDebugMatches(h.service);

    const stateBeforeFail = h.service.state;
    h.backend.on('PATCH', '/me', () =>
      apiError(422, 'VALIDATION_ERROR', '资料不符合要求', {
        nickname: '昵称需为 1–12 个字符',
      }),
    );
    const invalid = await catchAccountError(h.service.updateProfile({ nickname: '' }));
    expect(invalid.code).toBe('VALIDATION_ERROR');
    expect(invalid.status).toBe(422);
    expect(invalid.message).toBe('资料不符合要求');
    expect(invalid.fields).toEqual({ nickname: '昵称需为 1–12 个字符' });
    expect(h.service.state).toBe(stateBeforeFail);

    h.backend.on('PATCH', '/me', () => {
      throw new TypeError('Failed to fetch');
    });
    const network = await catchAccountError(h.service.updateProfile({ rankingVisible: true }));
    expect(network.code).toBe('NETWORK');
    expect(network.status).toBe(0);
    expect(h.service.state).toBe(stateBeforeFail);

    // 空 patch 不发请求。
    const callsBefore = h.backend.calls.length;
    await h.service.updateProfile({});
    expect(h.backend.calls.length).toBe(callsBefore);
  });

  it('changePassword：POST 契约、204 后保持已登录；403/422 抛错并保持状态', async () => {
    const h = harness();
    await loginSynced(h);
    h.backend.on('POST', '/me/password', (call) => {
      expect(call.headers['X-Requested-With']).toBe('xixing-wendao');
      expect(call.headers['Content-Type']).toBe('application/json');
      expect(call.credentials).toBe('same-origin');
      expect(call.body).toEqual({ currentPassword: 'old-password', newPassword: 'new-password' });
      return noContent();
    });

    await h.service.changePassword({ currentPassword: 'old-password', newPassword: 'new-password' });
    expect(h.service.state.phase).toBe('authenticated');
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.service.state.sync).toBe('synced');
    expect(h.backend.callsTo('POST', '/auth/logout')).toHaveLength(0);
    expect(h.backend.callsTo('POST', '/me/password')).toHaveLength(1);

    const stateBeforeFail = h.service.state;
    h.backend.on('POST', '/me/password', () =>
      apiError(403, 'INVALID_PASSWORD', '当前密码不正确'),
    );
    const wrong = await catchAccountError(
      h.service.changePassword({ currentPassword: 'bad', newPassword: 'new-password' }),
    );
    expect(wrong.code).toBe('INVALID_PASSWORD');
    expect(wrong.status).toBe(403);
    expect(wrong.message).toBe('当前密码不正确');
    expect(h.service.state).toBe(stateBeforeFail);

    h.backend.on('POST', '/me/password', () =>
      apiError(422, 'VALIDATION_ERROR', '新密码不符合要求', {
        newPassword: '密码长度需为 8–128 位',
      }),
    );
    const invalid = await catchAccountError(
      h.service.changePassword({ currentPassword: 'old-password', newPassword: 'short' }),
    );
    expect(invalid.code).toBe('VALIDATION_ERROR');
    expect(invalid.status).toBe(422);
    expect(invalid.message).toBe('新密码不符合要求');
    expect(invalid.fields).toEqual({ newPassword: '密码长度需为 8–128 位' });
    expect(h.service.state).toBe(stateBeforeFail);
    expect(h.service.state.phase).toBe('authenticated');
  });

  it('deleteAccount 成功：清该用户账号缓存、切游客并重置状态；游客档与其他账号缓存不动', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(45, { '1': ['基础'] });
    const otherCache = clearedSave(70, { '1': ['困难'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    storage.map.set(`${SAVE_KEY}:user:u2`, JSON.stringify(otherCache));
    const h = harness({ storage });
    await loginSynced(h);
    h.backend.on('POST', '/me/delete', (call) => {
      expect(call.headers['X-Requested-With']).toBe('xixing-wendao');
      expect(call.headers['Content-Type']).toBe('application/json');
      expect(call.credentials).toBe('same-origin');
      expect(call.body).toEqual({ password: 'my-password' });
      return noContent();
    });

    await h.service.deleteAccount('my-password');
    expect(h.service.state).toMatchObject({
      phase: 'guest',
      user: null,
      sync: 'guest',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: null,
    });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(guestSave));
    expect(storage.map.has(`${SAVE_KEY}:user:u1`)).toBe(false);
    expect(storage.map.has(`${SAVE_KEY}:user:u2`)).toBe(true);
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u2`)!)).toEqual(
      normalizeSaveV4(otherCache),
    );
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
    expect(h.service.hasGuestProgress()).toBe(true);
    expectDebugMatches(h.service);
  });

  it('deleteAccount 失败（403 密码错误 / 503 服务不可用）：抛错并保持登录、账号槽、缓存与存档不变', async () => {
    const h = harness({ retryDelays: [] });
    const serverSave = clearedSave(35, { '1': ['基础'] });
    await loginSynced(h, USER_A, serverSave);
    const stateBefore = h.service.state;
    const cacheBefore = h.storage.map.get(`${SAVE_KEY}:user:u1`);

    h.backend.on('POST', '/me/delete', () => apiError(403, 'INVALID_PASSWORD', '密码不正确'));
    const wrong = await catchAccountError(h.service.deleteAccount('bad-password'));
    expect(wrong.code).toBe('INVALID_PASSWORD');
    expect(wrong.status).toBe(403);
    expect(wrong.message).toBe('密码不正确');
    expect(h.service.state).toBe(stateBefore);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.storage.map.get(`${SAVE_KEY}:user:u1`)).toBe(cacheBefore);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(serverSave));

    h.backend.on('POST', '/me/delete', () =>
      apiError(503, 'SERVICE_UNAVAILABLE', '账号服务暂不可用，请稍后再试'),
    );
    const down = await catchAccountError(h.service.deleteAccount('my-password'));
    expect(down.code).toBe('SERVICE_UNAVAILABLE');
    expect(down.status).toBe(503);
    expect(h.service.state).toBe(stateBefore);
    expect(h.service.state.phase).toBe('authenticated');
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.storage.map.has(`${SAVE_KEY}:user:u1`)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 游客进度 / 导入
// ---------------------------------------------------------------------------

describe('AccountService · 游客进度与导入', () => {
  it('hasGuestProgress：只看游客档通关/exp（不看 updatedAt）；活动槽为账号时仍读游客 key', () => {
    const storage = new FakeStorage();
    const h = harness({ storage });
    expect(h.service.hasGuestProgress()).toBe(false);

    // 仅 updatedAt 变化不算进度。
    h.saveStore.saveV4({ ...createInitialSaveV4(), updatedAt: '2026-10-01T00:00:00.000Z' });
    expect(h.service.hasGuestProgress()).toBe(false);

    // 至少一次通关 → true。
    h.saveStore.saveV4(clearedSave(0, { '1': ['基础'] }));
    expect(h.service.hasGuestProgress()).toBe(true);

    // exp>0 → true。
    h.saveStore.saveV4({ ...createInitialSaveV4(), exp: 10, updatedAt: '2026-10-01T00:00:00.000Z' });
    expect(h.service.hasGuestProgress()).toBe(true);

    // v4：仅 owned 非空（无通关/exp）也算有意义进度（宝物逐出进度判断）。
    h.saveStore.saveV4(
      withTreasures({ ...createInitialSaveV4(), updatedAt: '2026-10-01T00:00:00.000Z' }, [T_A], [T_A]),
    );
    expect(h.service.hasGuestProgress()).toBe(true);

    // 清空游客档后，即便账号槽有大量进度也不影响游客进度判断（仍只看游客 key）。
    h.saveStore.useGuest();
    h.saveStore.reset();
    h.saveStore.useAccount('u1');
    h.saveStore.writeAccountCache('u1', clearedSave(500, { '1': ['基础', '困难', '地狱'] }));
    expect(h.service.hasGuestProgress()).toBe(false);

    // 切回游客槽有进度但活动槽为账号时，仍能正确识别游客档。
    h.saveStore.useGuest();
    h.saveStore.saveV4(clearedSave(65, { '1': ['基础'] }));
    h.saveStore.useAccount('u1');
    expect(h.service.hasGuestProgress()).toBe(true);
  });

  it('importGuestSave：未登录抛错；游客档无有意义进度返回 {imported:false} 且不发请求', async () => {
    const h = harness();
    const unauth = await catchAccountError(h.service.importGuestSave());
    expect(unauth.code).toBe('NOT_AUTHENTICATED');
    expect(unauth.status).toBe(401);
    expect(unauth.message).toBe(ACCOUNT_MESSAGES.notAuthenticated);
    expect(h.backend.calls).toHaveLength(0);

    h.storage.map.set(
      SAVE_KEY,
      JSON.stringify({ ...createInitialSaveV4(), updatedAt: '2026-10-01T00:00:00.000Z' }),
    );
    await loginSynced(h);
    const callsBefore = h.backend.calls.length;
    await expect(h.service.importGuestSave()).resolves.toEqual({ imported: false });
    expect(h.backend.calls.length).toBe(callsBefore);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
    expect(h.service.state.sync).toBe('synced');
    expect(h.service.hasGuestProgress()).toBe(false);
  });

  it('importGuestSave 成功：PUT 游客档与服务器合并，采用 canonical 为活动存档/账号缓存，游客档绝不删除', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(65, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage });
    const accountServerSave = clearedSave(30, { '1': ['基础'] });
    await loginSynced(h, USER_A, accountServerSave);
    const mergedCanonical = clearedSave(200, { '1': ['基础', '困难'] });
    h.backend.on('PUT', '/save', (call) => {
      expect((call.body as { save: SaveDataV4 }).save).toEqual(normalizeSaveV4(guestSave));
      return ok({ save: mergedCanonical, revision: 6, syncedAt: '2026-11-01T00:00:00.000Z' });
    });

    await expect(h.service.importGuestSave()).resolves.toEqual({ imported: true });
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: '2026-11-01T00:00:00.000Z',
    });
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(mergedCanonical));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(mergedCanonical),
    );
    // 游客档原样保留：不删除、不修改。
    expect(storage.map.has(SAVE_KEY)).toBe(true);
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
    expect(h.saveStore.loadGuestSaveV4()).toEqual(normalizeSaveV4(guestSave));
    expect(h.service.hasGuestProgress()).toBe(true);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(1);
    expect(h.backend.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
    expect(h.service.lastRevision).toBe(6);
  });

  it('importGuestSave 失败：抛错且不破坏现有活动存档/游客档；账号有未同步进度时先 flush，flush 失败则不导入', async () => {
    // Case A：服务端 500。
    const storage = new FakeStorage();
    const guestSave = clearedSave(65, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage });
    const accountServerSave = clearedSave(30, { '1': ['基础'] });
    await loginSynced(h, USER_A, accountServerSave);
    h.backend.on('PUT', '/save', () => apiError(500, 'INTERNAL_ERROR', '服务器开小差了'));

    const error = await catchAccountError(h.service.importGuestSave());
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.status).toBe(500);
    expect(error.message).toBe('服务器开小差了');
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
    });
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(accountServerSave));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(accountServerSave),
    );
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));

    // Case B：账号有离线待同步进度，flush 仍失败 → 不导入、保留本地账号进度与游客档。
    const h2 = harness({ retryDelays: [] });
    await loginSynced(h2);
    const pendingLocal = clearedSave(95, { '1': ['基础', '困难'] });
    h2.storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    h2.backend.on('PUT', '/save', () => {
      throw new TypeError('Failed to fetch');
    });
    h2.saveStore.saveV4(pendingLocal);
    await waitUntil(() => h2.service.state.sync === 'offline');
    const putsBefore = h2.backend.callsTo('PUT', '/save').length;

    const pendingError = await catchAccountError(h2.service.importGuestSave());
    expect(pendingError.code).toBe('SYNC_PENDING');
    expect(pendingError.status).toBe(0);
    expect(pendingError.message).toBe(ACCOUNT_MESSAGES.importPending);
    expect(h2.backend.callsTo('PUT', '/save')).toHaveLength(putsBefore + 1);
    expect(h2.service.state.phase).toBe('authenticated');
    expect(h2.service.state.sync).toBe('offline');
    expect(h2.saveStore.activeSlotKind).toBe('account');
    expect(h2.saveStore.loadV4()).toEqual(normalizeSaveV4(pendingLocal));
    expect(JSON.parse(h2.storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
    expect(h2.storage.map.has(`${SAVE_KEY}:user:u1`)).toBe(true);
  });

  it('importGuestSave 遇 PUT 401：转 expired 并抛错，保留活动账号存档、账号缓存与游客档', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(66, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage, retryDelays: [] });
    const accountServerSave = clearedSave(31, { '1': ['基础'] });
    await loginSynced(h, USER_A, accountServerSave);
    h.backend.on('PUT', '/save', () => apiError(401, 'UNAUTHENTICATED', '登录已过期'));

    const error = await catchAccountError(h.service.importGuestSave());
    expect(error.status).toBe(401);
    expect(h.service.state).toMatchObject({
      phase: 'expired',
      sync: 'auth-expired',
      serviceAvailable: true,
      error: ACCOUNT_MESSAGES.authExpired,
    });
    expect(h.service.state.user).toEqual(USER_A);
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(accountServerSave));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(accountServerSave),
    );
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
    expect(h.timers).toHaveLength(0);
  });

  it('导入期间又有新本地进度：不采用较旧 canonical 覆盖新进度，保留本地新档并继续上传最新（服务端已合并游客档）', async () => {
    const storage = new FakeStorage();
    const guestSave = clearedSave(65, { '1': ['基础'] });
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage });
    await loginSynced(h, USER_A, clearedSave(30, { '1': ['基础'] }));
    const putDeferred: Deferred<Response>[] = [];
    h.backend.on('PUT', '/save', () => {
      const pending = deferred<Response>();
      putDeferred.push(pending);
      return pending.promise;
    });

    const importPromise = h.service.importGuestSave();
    await waitUntil(() => putDeferred.length === 1);
    // 导入 PUT 尚未返回时，玩家又完成一场战斗（本地新进度）。
    const newerLocal = clearedSave(110, { '1': ['基础', '困难'] });
    expect(h.saveStore.saveV4(newerLocal)).toBe(true);
    expect(h.service.state.sync).toBe('pending');
    expect(putDeferred).toHaveLength(1); // 导入期间挂起自动上传，不并发 PUT

    // 服务器返回的 canonical 已含游客档，但不含最新本地进度。
    const importCanonical = clearedSave(200, { '1': ['基础'] });
    putDeferred[0]!.resolve(
      ok({ save: importCanonical, revision: 3, syncedAt: '2026-11-02T00:00:00.000Z' }),
    );
    await expect(importPromise).resolves.toEqual({ imported: true });
    // 不用较旧 canonical 覆盖最新本地存档；立即上传最新本地（服务器会与含游客档的 canonical 再合并）。
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(newerLocal));
    await waitUntil(() => putDeferred.length === 2);
    expect((h.backend.callsTo('PUT', '/save')[1]!.body as { save: SaveDataV4 }).save).toEqual(
      normalizeSaveV4(newerLocal),
    );

    const finalCanonical = clearedSave(320, { '1': ['基础', '困难', '地狱'] });
    putDeferred[1]!.resolve(
      ok({ save: finalCanonical, revision: 4, syncedAt: '2026-11-02T00:00:05.000Z' }),
    );
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(finalCanonical));
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(
      normalizeSaveV4(finalCanonical),
    );
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
    expect(h.service.state.lastSyncedAt).toBe('2026-11-02T00:00:05.000Z');
  });
});

// ---------------------------------------------------------------------------
// 其他：本地存储异常 / dispose
// ---------------------------------------------------------------------------

describe('AccountService · 存储异常与 dispose', () => {
  it('localStorage 写入失败不阻塞云同步：saveV4 返回 false 但账号保存仍上传并最终 synced', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new FakeStorage();
    const h = harness({ storage });
    await loginSynced(h);
    const canonical = clearedSave(250, { '1': ['基础', '困难'] });
    h.backend.on('PUT', '/save', () => ok({ save: canonical, revision: 2, syncedAt: '2026-12-01T00:00:00.000Z' }));

    storage.failWrites = true;
    const localSave = clearedSave(95, { '1': ['基础', '困难'] });
    expect(h.saveStore.saveV4(localSave)).toBe(false);
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(1);
    expect((h.backend.callsTo('PUT', '/save')[0]!.body as { save: SaveDataV4 }).save).toEqual(
      normalizeSaveV4(localSave),
    );
    // 写入失败期间 canonical 也写不进 localStorage，但请求已完成且状态同步。
    expect(h.service.state.lastSyncedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(warn).toHaveBeenCalled();

    // 存储恢复后，下一次保存正常落盘并同步。
    storage.failWrites = false;
    const localSave2 = clearedSave(120, { '1': ['基础', '困难', '地狱'] });
    expect(h.saveStore.saveV4(localSave2)).toBe(true);
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(2);
  });

  it('dispose：清除重试定时器、解绑存档监听；之后不再上传/初始化，状态不变', async () => {
    const h = harness({ retryDelays: [1000] });
    await loginSynced(h);
    let puts = 0;
    h.backend.on('PUT', '/save', () => {
      puts += 1;
      throw new TypeError('Failed to fetch');
    });
    h.saveStore.saveV4(clearedSave(50, { '1': ['基础'] }));
    await waitUntil(() => h.service.state.sync === 'offline');
    expect(h.timers).toHaveLength(1);

    h.service.dispose();
    expect(h.timers[0]!.cancelled).toBe(true);
    const stateAfterDispose = h.service.state;

    // 已解绑保存监听：后续本地保存不再入队、不再请求、不改状态。
    h.saveStore.saveV4(clearedSave(70, { '1': ['基础', '困难'] }));
    await tick();
    expect(puts).toBe(1);
    expect(h.service.state).toBe(stateAfterDispose);

    await expect(h.service.flush()).resolves.toBe(false);
    await expect(h.service.initialize()).resolves.toBeUndefined();
    expect(puts).toBe(1);
    expect(h.service.state).toBe(stateAfterDispose);
  });

  it('dispose 会中止在途同步请求：不再回写状态/缓存', async () => {
    const h = harness();
    await loginSynced(h);
    const putDeferred: Deferred<Response>[] = [];
    h.backend.on('PUT', '/save', () => {
      const pending = deferred<Response>();
      putDeferred.push(pending);
      return pending.promise;
    });
    const localSave = clearedSave(50, { '1': ['基础'] });
    h.saveStore.saveV4(localSave);
    await waitUntil(() => putDeferred.length === 1);
    const stateBefore = h.service.state;
    const cacheBefore = h.storage.map.get(`${SAVE_KEY}:user:u1`);

    const inFlight = h.service.flush();
    h.service.dispose();
    await expect(inFlight).resolves.toBe(false);
    await tick();
    expect(h.service.state).toBe(stateBefore);
    expect(h.storage.map.get(`${SAVE_KEY}:user:u1`)).toBe(cacheBefore);
    expect(h.service.state.phase).toBe('authenticated');
  });

  it('dispose 会中止在途的 adopt 合并请求：不再切换账号槽、不写入账号状态/缓存', async () => {
    const storage = new FakeStorage();
    const localCache = clearedSave(90, { '1': ['基础', '困难'] });
    const serverSave = clearedSave(30, { '1': ['基础'] });
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(localCache));
    const h = harness({ storage, retryDelays: [] });
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, serverSave)));
    const putDeferred: Deferred<Response>[] = [];
    h.backend.on('PUT', '/save', () => {
      const pending = deferred<Response>();
      putDeferred.push(pending);
      return pending.promise;
    });
    const initPromise = h.service.initialize();
    await waitUntil(() => putDeferred.length === 1);
    const stateBefore = h.service.state;
    const cacheBefore = storage.map.get(`${SAVE_KEY}:user:u1`);

    h.service.dispose();
    await expect(initPromise).resolves.toBeUndefined();
    expect(h.service.state).toBe(stateBefore);
    expect(h.service.state.phase).toBe('checking');
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(storage.map.get(`${SAVE_KEY}:user:u1`)).toBe(cacheBefore);
    expect(h.timers).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// V2.4 存档 v4 + 账号/云合并（宝物 owned/loadout 语义）
// ---------------------------------------------------------------------------

describe('AccountService · 存档 v4 与云合并（宝物）', () => {
  it('会话恢复采用服务器 v4 存档（含宝物）并写账号缓存，不触发 PUT', async () => {
    const h = harness();
    const serverSave = withTreasures(clearedSave(30, { '1': ['基础'] }), [T_A, T_B], [T_B, T_A]);
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, serverSave)));

    await h.service.initialize();
    expect(h.service.state).toMatchObject({ phase: 'authenticated', sync: 'synced', error: null });
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(serverSave));
    expect(h.saveStore.loadV4().schemaVersion).toBe(4);
    expect(h.saveStore.loadV4().treasures).toEqual(serverSave.treasures);
    expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(serverSave));
    expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!).treasures).toEqual(serverSave.treasures);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
  });

  it('旧服务端会话返回 v3 存档：客户端迁移为 v4（旧 9 件 + 默认 loadout）后写缓存，绝不写回 v3', async () => {
    const h = harness();
    const v3Save = {
      schemaVersion: 3,
      exp: 40,
      cleared: { '1': ['基础'] },
      bestEval: { '1': { 基础: 4 } },
      inventory: { lingshi: 3, jingwen: 1 },
      finaleSeen: false,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    h.backend.on('GET', '/auth/session', () =>
      ok(sessionPayload(USER_A, v3Save as unknown as SaveDataV4, '2026-01-02T00:00:00.000Z')),
    );

    await h.service.initialize();
    expect(h.service.state).toMatchObject({ phase: 'authenticated', sync: 'synced', error: null });
    const loaded = h.saveStore.loadV4();
    expect(loaded.schemaVersion).toBe(4);
    expect(loaded.exp).toBe(40);
    expect(loaded.cleared).toEqual({ '1': ['基础'] });
    expect(loaded.bestEval).toEqual({ '1': { 基础: 4 } });
    const expectedOwned = legacyOwnedTreasureIds();
    expect(loaded.treasures).toEqual({ owned: expectedOwned, loadout: defaultLegacyLoadout(expectedOwned) });
    expect(loaded.treasures.owned).toHaveLength(9);

    const cached = JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!) as SaveDataV4;
    expect(cached.schemaVersion).toBe(4);
    expect(cached.treasures).toEqual(loaded.treasures);
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(0);
  });

  it('v4 合并：PUT 发送本地 v4（含宝物），服务器 canonical（宝物并集/较新 loadout）写回缓存且不触发再次上传', async () => {
    const storage = new FakeStorage();
    const localCache = withTreasures(clearedSave(90, { '1': ['基础', '困难'] }), [T_A], [T_A]);
    const serverSave = withTreasures(clearedSave(30, { '1': ['基础'] }), [T_B, T_C], [T_C, T_B]);
    const canonical = withTreasures(clearedSave(200, { '1': ['基础', '困难', '地狱'] }), [T_A, T_B, T_C], [T_C, T_A]);
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(localCache));
    const h = harness({ storage });
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, serverSave)));
    h.backend.on('PUT', '/save', (call) => {
      const body = call.body as { save: SaveDataV4 };
      expect(body.save.schemaVersion).toBe(4);
      expect(body.save.treasures).toEqual(localCache.treasures);
      expect(body.save).toEqual(normalizeSaveV4(localCache));
      return ok({ save: canonical, revision: 5, syncedAt: '2026-03-01T00:00:05.000Z' });
    });

    await h.service.initialize();
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'synced',
      serviceAvailable: true,
      error: null,
      lastSyncedAt: '2026-03-01T00:00:05.000Z',
    });
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(1);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(h.saveStore.loadV4().treasures).toEqual(canonical.treasures);
    expect(h.saveStore.loadV4().treasures.owned).toEqual([T_A, T_B, T_C]); // 并集（目录顺序）
    expect(h.saveStore.loadV4().treasures.loadout).toEqual([T_C, T_A, null]); // canonical 较新 loadout
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(canonical));
    expect(h.service.lastRevision).toBe(5);
    // canonical 回写不触发再次上传。
    await tick();
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(1);
  });

  it('旧服务端 422 拒绝 v4 PUT（登录带本地缓存）：登录成功、采用本地缓存并保留 pending；重试成功采用 canonical', async () => {
    const storage = new FakeStorage();
    const localCache = withTreasures(clearedSave(90, { '1': ['基础', '困难'] }), [T_A], [T_A]);
    const serverSave = withTreasures(clearedSave(30, { '1': ['基础'] }), [T_B], [T_B]);
    const canonical = withTreasures(clearedSave(200, { '1': ['基础', '困难', '地狱'] }), [T_A, T_B], [T_A, T_B]);
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(localCache));
    const h = harness({ storage, retryDelays: [25, 50] });
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, serverSave)));
    let puts = 0;
    h.backend.on('PUT', '/save', (call) => {
      puts += 1;
      const body = call.body as { save: SaveDataV4 };
      // 客户端始终只发 v4，不因旧服务端拒绝而降级为 v3。
      expect(body.save.schemaVersion).toBe(4);
      expect(body.save.treasures).toEqual(localCache.treasures);
      if (puts === 1) return apiError(422, 'VALIDATION_ERROR', '仅支持 schemaVersion 为 3 的 v3 存档');
      return ok({ save: canonical, revision: 4, syncedAt: '2026-03-02T00:00:09.000Z' });
    });

    await h.service.initialize();
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'error',
      serviceAvailable: true,
      error: ACCOUNT_MESSAGES.syncError,
      lastSyncedAt: SESSION_SYNCED_AT,
    });
    expect(h.service.state.user).toEqual(USER_A);
    // 本地 v4（含宝物）未被降级/失败写回覆盖；pending 保留。
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(localCache));
    expect(h.saveStore.loadV4().treasures).toEqual(localCache.treasures);
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(localCache));
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]!.ms).toBe(25);

    // 退避重试成功 → 采用服务器 canonical（含并集宝物）。
    fireTimer(h.timers[0]);
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(puts).toBe(2);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(h.saveStore.loadV4().treasures).toEqual(canonical.treasures);
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(canonical));
    expect(h.service.lastRevision).toBe(4);
  });

  it('adopt 合并 PUT 返回降级响应（schemaVersion 3）：登录成功但采用本地缓存、保留 pending；重试成功采用 canonical', async () => {
    const storage = new FakeStorage();
    const localCache = withTreasures(clearedSave(90, { '1': ['基础', '困难'] }), [T_A, T_B], [T_B]);
    const serverSave = withTreasures(clearedSave(30, { '1': ['基础'] }), [T_C], [T_C]);
    const canonical = withTreasures(
      clearedSave(200, { '1': ['基础', '困难'] }),
      [T_A, T_B, T_C],
      [T_B, T_C],
    );
    const degradedBase = clearedSave(200, { '1': ['基础', '困难'] });
    storage.map.set(`${SAVE_KEY}:user:u1`, JSON.stringify(localCache));
    const h = harness({ storage, retryDelays: [10] });
    h.backend.on('GET', '/auth/session', () => ok(sessionPayload(USER_A, serverSave)));
    let puts = 0;
    h.backend.on('PUT', '/save', () => {
      puts += 1;
      if (puts === 1) {
        // 旧服务端/降级响应：v3 存档（无 treasures）。
        return ok({ save: legacyV3ResponseSave(degradedBase), revision: 3, syncedAt: '2026-03-03T00:00:00.000Z' });
      }
      return ok({ save: canonical, revision: 4, syncedAt: '2026-03-03T00:00:09.000Z' });
    });

    await h.service.initialize();
    expect(h.service.state).toMatchObject({
      phase: 'authenticated',
      sync: 'error',
      serviceAvailable: true,
      error: ACCOUNT_MESSAGES.syncError,
      lastSyncedAt: SESSION_SYNCED_AT,
    });
    // 降级响应绝不写回缓存/覆盖本地。
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(localCache));
    expect(h.saveStore.loadV4().schemaVersion).toBe(4);
    expect(h.saveStore.loadV4().treasures).toEqual(localCache.treasures);
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(localCache));
    expect(h.timers).toHaveLength(1);

    fireTimer(h.timers[0]);
    await waitUntil(() => h.service.state.sync === 'synced');
    expect(puts).toBe(2);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(h.saveStore.loadV4().treasures).toEqual(canonical.treasures);
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(canonical));
  });

  const degradedPutVariants: [string, (canonical: SaveDataV4) => unknown][] = [
    [
      'schemaVersion 3 旧格式',
      (canonical) => ({ save: legacyV3ResponseSave(canonical), revision: 2, syncedAt: '2026-12-03T00:00:00.000Z' }),
    ],
    [
      '缺少 schemaVersion',
      (canonical) => {
        const rest: Record<string, unknown> = { ...canonical };
        delete rest.schemaVersion;
        return { save: rest, revision: 2, syncedAt: '2026-12-03T00:00:00.000Z' };
      },
    ],
    [
      'schemaVersion 为字符串',
      (canonical) => ({
        save: { ...canonical, schemaVersion: '4' },
        revision: 2,
        syncedAt: '2026-12-03T00:00:00.000Z',
      }),
    ],
    [
      'schemaVersion 4 但缺 treasures 结构',
      (canonical) => {
        const rest: Record<string, unknown> = { ...canonical };
        delete rest.treasures;
        return { save: rest, revision: 2, syncedAt: '2026-12-03T00:00:00.000Z' };
      },
    ],
  ];

  it.each(degradedPutVariants)(
    'PUT 降级响应（%s）视为同步错误：不覆盖本地 v4/宝物/缓存、保留 pending；随后成功响应恢复 synced',
    async (_label, makeDegraded) => {
      const h = harness({ retryDelays: [] });
      await loginSynced(h);
      const localSave = withTreasures(clearedSave(95, { '1': ['基础', '困难'] }), [T_A, T_B], [T_B, T_A]);
      const canonical = withTreasures(clearedSave(250, { '1': ['基础', '困难', '地狱'] }), [T_A, T_B, T_C], [T_C]);
      let degraded = true;
      h.backend.on('PUT', '/save', (call) => {
        const body = call.body as { save: SaveDataV4 };
        expect(body.save.schemaVersion).toBe(4);
        expect(body.save.treasures).toEqual(localSave.treasures);
        if (degraded) return ok(makeDegraded(canonical));
        return ok({ save: canonical, revision: 9, syncedAt: '2026-12-03T00:00:05.000Z' });
      });

      expect(h.saveStore.saveV4(localSave)).toBe(true);
      await waitUntil(() => h.service.state.sync === 'error');
      expect(h.service.state).toMatchObject({
        phase: 'authenticated',
        sync: 'error',
        serviceAvailable: true,
        error: ACCOUNT_MESSAGES.syncError,
      });
      // 本地 v4（含宝物）未被降级响应覆盖；pending 保留。
      expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(localSave));
      expect(h.saveStore.loadV4().schemaVersion).toBe(4);
      expect(h.saveStore.loadV4().treasures).toEqual(localSave.treasures);
      const cached = JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!) as SaveDataV4;
      expect(cached).toEqual(normalizeSaveV4(localSave));
      expect(cached.treasures).toEqual(localSave.treasures);
      expect(h.backend.callsTo('PUT', '/save')).toHaveLength(1);

      // 服务端恢复后再次 flush：采用 canonical（含并集宝物），cache 同步更新。
      degraded = false;
      await expect(h.service.flush()).resolves.toBe(true);
      expect(h.service.state).toMatchObject({ phase: 'authenticated', sync: 'synced', error: null });
      expect(h.backend.callsTo('PUT', '/save')).toHaveLength(2);
      expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
      expect(h.saveStore.loadV4().treasures).toEqual(canonical.treasures);
      expect(JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(canonical));
    },
  );

  it('importGuestSave（v4 宝物）：PUT 游客 v4 存档；canonical 宝物并集/loadout 写回；游客档不删不改', async () => {
    const storage = new FakeStorage();
    const guestSave = withTreasures(clearedSave(65, { '1': ['基础'] }), [T_A], [T_A]);
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage });
    const accountServerSave = withTreasures(clearedSave(30, { '1': ['基础'] }), [T_B], [T_B]);
    const canonical = withTreasures(clearedSave(200, { '1': ['基础', '困难'] }), [T_A, T_B], [T_A, T_B]);
    await loginSynced(h, USER_A, accountServerSave);
    h.backend.on('PUT', '/save', (call) => {
      const body = call.body as { save: SaveDataV4 };
      expect(body.save.schemaVersion).toBe(4);
      expect(body.save.treasures).toEqual(guestSave.treasures);
      expect(body.save).toEqual(normalizeSaveV4(guestSave));
      return ok({ save: canonical, revision: 6, syncedAt: '2026-11-01T00:00:00.000Z' });
    });

    await expect(h.service.importGuestSave()).resolves.toEqual({ imported: true });
    expect(h.service.state).toMatchObject({ sync: 'synced', error: null });
    expect(h.backend.callsTo('PUT', '/save')).toHaveLength(1);
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(canonical));
    expect(h.saveStore.loadV4().treasures).toEqual(canonical.treasures);
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(canonical));
    // 游客档原样保留：不删除、不修改（宝物也不动）。
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
    expect(JSON.parse(storage.map.get(SAVE_KEY)!).treasures).toEqual(guestSave.treasures);
    expect(h.saveStore.loadGuestSaveV4().treasures).toEqual(guestSave.treasures);
  });

  it('importGuestSave 遇旧服务端 422：抛错且不破坏现有活动存档/账号缓存/游客档（宝物保持原样）', async () => {
    const storage = new FakeStorage();
    const guestSave = withTreasures(clearedSave(65, { '1': ['基础'] }), [T_A], [T_A]);
    storage.map.set(SAVE_KEY, JSON.stringify(guestSave));
    const h = harness({ storage });
    const accountServerSave = withTreasures(clearedSave(30, { '1': ['基础'] }), [T_B], [T_B]);
    await loginSynced(h, USER_A, accountServerSave);
    h.backend.on('PUT', '/save', () => apiError(422, 'VALIDATION_ERROR', '仅支持 schemaVersion 为 3 的 v3 存档'));

    const error = await catchAccountError(h.service.importGuestSave());
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.status).toBe(422);
    expect(h.service.state).toMatchObject({ phase: 'authenticated', sync: 'synced', error: null });
    expect(h.saveStore.activeSlotKind).toBe('account');
    expect(h.saveStore.loadV4()).toEqual(normalizeSaveV4(accountServerSave));
    expect(h.saveStore.loadV4().treasures).toEqual(accountServerSave.treasures);
    expect(JSON.parse(storage.map.get(`${SAVE_KEY}:user:u1`)!)).toEqual(normalizeSaveV4(accountServerSave));
    expect(JSON.parse(storage.map.get(SAVE_KEY)!)).toEqual(normalizeSaveV4(guestSave));
  });

  it('退出登录后账号缓存保留 v4 宝物，游客档仍为空宝物（下次登录继续合并）', async () => {
    const serverSave = withTreasures(clearedSave(30, { '1': ['基础'] }), [T_A, T_B], [T_B, T_A]);
    const h = harness();
    await loginSynced(h, USER_A, serverSave);
    h.backend.on('POST', '/auth/logout', () => noContent());

    await expect(h.service.logout()).resolves.toEqual({ loggedOut: true, pending: false });
    expect(h.saveStore.activeSlotKind).toBe('guest');
    expect(h.service.state).toMatchObject({ phase: 'guest', sync: 'guest', user: null });
    const cached = JSON.parse(h.storage.map.get(`${SAVE_KEY}:user:u1`)!) as SaveDataV4;
    expect(cached).toEqual(normalizeSaveV4(serverSave));
    expect(cached.treasures).toEqual(serverSave.treasures);
    expect(h.saveStore.loadGuestSaveV4()).toEqual(createInitialSaveV4());
    expect(h.saveStore.loadGuestSaveV4().treasures).toEqual({ owned: [], loadout: [null, null, null] });
  });
});
