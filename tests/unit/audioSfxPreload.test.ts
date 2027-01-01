import { afterEach, describe, expect, it, vi } from 'vitest';

// 与 audioManifest.test.ts 相同：Node 环境只 mock Phaser.Loader.Events，避免真实 Phaser 依赖 window。
vi.mock('phaser', () => ({
  default: {
    Loader: {
      Events: {
        COMPLETE: 'complete',
        FILE_LOAD_ERROR: 'loaderror',
      },
    },
  },
}));

import { audio, SFX_TRACE_LIMIT, type SfxTraceEntry } from '../../src/services/audio';

/**
 * AudioManager.preloadSfx / playSfx 可选选项 / getSfxTrace / epoch 隔离（issue #1 P2 #6）。
 * 使用可手动 flush 的 mock Phaser Loader：不依赖真实音频输出，所有时序由测试控制。
 */

type LoaderHandler = (...args: any[]) => void;

function flushRuntime(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface AudioEnvOptions {
  failKeys?: string[];
}

function makeAudioEnv(options: AudioEnvOptions = {}) {
  const failKeys = new Set(options.failKeys ?? []);
  const listeners = new Map<string, Set<LoaderHandler>>();
  const audioCalls: Array<{ key: string; urls: string[] }> = [];
  const playedKeys: string[] = [];
  const spritePlays: string[] = [];
  const cacheKeys = new Set<string>();
  let pending: Array<{ key: string; urls: string[] }> = [];
  let startCalls = 0;

  const emit = (event: string, ...args: unknown[]): void => {
    for (const handler of [...(listeners.get(event) ?? [])]) handler(...args);
  };

  const loader = {
    on: vi.fn((event: string, handler: LoaderHandler) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
    }),
    off: vi.fn((event: string, handler: LoaderHandler) => {
      listeners.get(event)?.delete(handler);
    }),
    audio: vi.fn((key: string, urls: string[]) => {
      audioCalls.push({ key, urls: [...urls] });
      pending.push({ key, urls: [...urls] });
    }),
    start: vi.fn(() => {
      startCalls += 1;
      // 手动模式：测试调用 env.flush() 才会完成当前批次（仍模拟“加载中 start 不重复触发批次”）。
    }),
  };

  const spriteSound = {
    play: vi.fn((marker: string) => {
      spritePlays.push(String(marker));
      return true;
    }),
    addMarker: vi.fn(),
  };

  const manager = {
    play: vi.fn((key: string) => {
      playedKeys.push(key);
      return true;
    }),
    get: vi.fn(() => null),
    add: vi.fn(() => spriteSound),
  };

  const scene = {
    sound: manager,
    load: loader,
    cache: { audio: { exists: (key: string) => cacheKeys.has(key) } },
    sys: { isActive: () => true },
  };

  /** 完成当前 Loader 批次：成功的 key 写入 cache，然后触发一次 COMPLETE。 */
  const flush = (): void => {
    const batch = pending;
    pending = [];
    for (const file of batch) {
      if (!failKeys.has(file.key)) cacheKeys.add(file.key);
    }
    emit('complete');
  };

  return {
    scene,
    loader,
    audioCalls,
    playedKeys,
    spritePlays,
    cacheKeys,
    flush,
    get startCalls(): number {
      return startCalls;
    },
    listenerCount(event: string): number {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

interface AudioInternals {
  loaded: Set<string>;
  failed: Set<string>;
  spriteMarkers: Map<string, unknown>;
  inflight: Map<string, unknown>;
  sfxTrace: SfxTraceEntry[];
}

/** 每个用例从干净的缓存/trace 开始；attach 会中止上一用例遗留批次并递增 epoch。 */
function resetAudioFor(env: ReturnType<typeof makeAudioEnv>): void {
  audio.attach(env.scene as never);
  const internal = audio as unknown as AudioInternals;
  internal.loaded.clear();
  internal.failed.clear();
  internal.spriteMarkers.clear();
  internal.inflight.clear();
  internal.sfxTrace.length = 0;
  audio.setTrackEnabled('sfx', true);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AudioManager.preloadSfx 批量预加载（P2 #6）', () => {
  it('三类来源一次 Loader 批次加载完成、不播放；已 loaded 第二次跳过', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);

    const pending = audio.preloadSfx(['boss-liuer-enter', 'combat2-whoosh', 'ui-click', 'ui-confirm']);
    // 音频精灵多帧共享同一个 key：4 个 id 只产生 3 个文件，且只 start 一次。
    expect(env.audioCalls.map((call) => call.key)).toEqual([
      'sfx-boss-liuer-enter',
      'combat-sfx-combat2-whoosh',
      'sfx-sprite-audio',
    ]);
    expect(env.startCalls).toBe(1);
    expect(env.audioCalls[0]!.urls[0]).toContain('audio/sfx/');
    expect(env.audioCalls[0]!.urls).toHaveLength(2);
    expect(env.audioCalls[1]!.urls).toEqual(['audio/combat/combat2-whoosh.wav']);
    expect(env.audioCalls[2]!.urls).toEqual(['audio/sprite/sfx_sprite.ogg', 'audio/sprite/sfx_sprite.mp3']);
    // 预加载不触发任何播放（不经过 manager.play / 音频精灵 play）。
    expect(env.playedKeys).toEqual([]);
    expect(env.spritePlays).toEqual([]);
    expect(env.listenerCount('complete')).toBe(1);

    env.flush();
    await pending;
    expect(env.playedKeys).toEqual([]);
    expect(env.spritePlays).toEqual([]);
    expect(env.listenerCount('complete')).toBe(0);

    // 已 loaded：再次预加载直接跳过，不再请求、不再 start。
    await audio.preloadSfx(['boss-liuer-enter', 'combat2-whoosh', 'ui-click']);
    expect(env.audioCalls).toHaveLength(3);
    expect(env.startCalls).toBe(1);
  });

  it('预加载后 playSfx 同步播放且 lazy=false；trace 字段完整可 JSON 序列化', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);

    const pending = audio.preloadSfx(['boss-liuer-enter', 'combat2-hit', 'ui-click']);
    env.flush();
    await pending;

    const results: SfxTraceEntry[] = [];
    audio.playSfx('boss-liuer-enter', { onResult: (result) => results.push(result) });
    audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) });
    audio.playSfx('ui-click', { onResult: (result) => results.push(result) });

    // 全部同步播放，不新增加载请求。
    expect(env.audioCalls).toHaveLength(3);
    expect(env.playedKeys).toEqual(['sfx-boss-liuer-enter', 'combat-sfx-combat2-hit']);
    expect(env.spritePlays).toEqual(['sfx-sprite-audio-ui-click']);
    expect(results).toHaveLength(3);

    const trace = audio.getSfxTrace();
    expect(trace).toHaveLength(3);
    expect(trace[0]).toMatchObject({
      id: 'boss-liuer-enter',
      key: 'sfx-boss-liuer-enter',
      source: 'boss',
      status: 'played',
      lazy: false,
      lateMs: expect.any(Number),
      readyAt: expect.any(Number),
      startedAt: expect.any(Number),
      detail: null,
    });
    expect(trace[1]).toMatchObject({
      id: 'combat2-hit',
      key: 'combat-sfx-combat2-hit',
      source: 'combat',
      status: 'played',
      lazy: false,
    });
    expect(trace[2]).toMatchObject({
      id: 'ui-click',
      key: 'sfx-sprite-audio',
      source: 'sprite',
      status: 'played',
      lazy: false,
    });

    for (const entry of trace) {
      expect(entry.readyAt!).toBeGreaterThanOrEqual(entry.requestedAt);
      expect(entry.startedAt!).toBeGreaterThanOrEqual(entry.readyAt!);
      expect(entry.lateMs).toBe(entry.startedAt! - entry.requestedAt);
      expect(entry.lateMs).toBeGreaterThanOrEqual(0);
      expect(JSON.parse(JSON.stringify(entry))).toEqual(entry);
    }
    // 回调得到的是独立副本：改返回值不影响内部 trace。
    results[0]!.status = 'failed';
    expect(audio.getSfxTrace()[0]!.status).toBe('played');
  });

  it('重复 preload 与 play/preload 并发：in-flight 去重、只请求一次、只 start 一次', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);

    const first = audio.preloadSfx(['combat2-hit', 'atk-tang-t1']);
    // 同 tick 的第二个预加载与 playSfx 都应并入当前激活批次。
    const second = audio.preloadSfx(['combat2-hit', 'atk-tang-t1', 'boss-liuer-enter']);
    audio.playSfx('combat2-hit');

    expect(env.audioCalls.map((call) => call.key)).toEqual([
      'combat-sfx-combat2-hit',
      'combat-sfx-atk-tang-t1',
      'sfx-boss-liuer-enter',
    ]);
    expect(env.startCalls).toBe(1);
    expect(env.playedKeys).toEqual([]);
    expect(audio.getSfxTrace()).toHaveLength(1);
    expect(audio.getSfxTrace()[0]).toMatchObject({ status: 'queued', lazy: true, readyAt: null, startedAt: null });

    env.flush();
    await Promise.all([first, second]);
    await flushRuntime();

    // playSfx 在加载完成后只播放一次，且 trace 为迟到/懒加载语义。
    expect(env.playedKeys).toEqual(['combat-sfx-combat2-hit']);
    expect(env.audioCalls).toHaveLength(3);
    expect(audio.getSfxTrace()[0]).toMatchObject({
      id: 'combat2-hit',
      key: 'combat-sfx-combat2-hit',
      status: 'played',
      lazy: true,
      lateMs: expect.any(Number),
    });

    // 再次预加载全部已加载：不新增请求。
    await audio.preloadSfx(['combat2-hit', 'atk-tang-t1', 'boss-liuer-enter']);
    expect(env.audioCalls).toHaveLength(3);
    expect(env.startCalls).toBe(1);
  });

  it('同一个未就绪音效被 playSfx 连续调用两次：只加载一次，但两次请求各播一次', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);

    const results: SfxTraceEntry[] = [];
    audio.playSfx('sig-jingubang-fa', { onResult: (result) => results.push(result) });
    audio.playSfx('sig-jingubang-fa', { onResult: (result) => results.push(result) });

    expect(env.audioCalls).toHaveLength(1);
    expect(env.startCalls).toBe(1);
    expect(env.playedKeys).toEqual([]);
    expect(audio.getSfxTrace().map((entry) => entry.status)).toEqual(['queued', 'queued']);

    env.flush();
    await flushRuntime();

    expect(env.audioCalls).toHaveLength(1);
    expect(env.playedKeys).toEqual(['combat-sfx-sig-jingubang-fa', 'combat-sfx-sig-jingubang-fa']);
    expect(results).toHaveLength(2);
    expect(results.every((entry) => entry.status === 'played' && entry.lazy === true)).toBe(true);
  });

  it('Loader.start() 同步完成时，preloadSfx 仍把所有键合为一批、只 start 一次', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    // 极端 mock：start() 内同步完成整批并触发 COMPLETE。
    env.loader.start.mockImplementation(() => {
      env.flush();
    });

    await audio.preloadSfx(['combat2-hit', 'atk-tang-t1', 'ui-click']);
    expect(env.audioCalls.map((call) => call.key)).toEqual([
      'combat-sfx-combat2-hit',
      'combat-sfx-atk-tang-t1',
      'sfx-sprite-audio',
    ]);
    expect(env.loader.start).toHaveBeenCalledTimes(1);
    expect(env.listenerCount('complete')).toBe(0);

    audio.playSfx('combat2-hit');
    expect(env.playedKeys).toEqual(['combat-sfx-combat2-hit']);
    expect(audio.getSfxTrace()[0]).toMatchObject({ status: 'played', lazy: false });
  });

  it('playSfx 先触发懒加载后，同 tick 的 preloadSfx 追加到同一批次（不额外 start）', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);

    audio.playSfx('combat2-hit');
    const pending = audio.preloadSfx(['atk-tang-t1', 'ui-click']);
    expect(env.audioCalls.map((call) => call.key)).toEqual([
      'combat-sfx-combat2-hit',
      'combat-sfx-atk-tang-t1',
      'sfx-sprite-audio',
    ]);
    expect(env.startCalls).toBe(1);

    env.flush();
    await pending;
    await flushRuntime();
    expect(env.playedKeys).toEqual(['combat-sfx-combat2-hit']);
    expect(env.listenerCount('complete')).toBe(0);
    expect(audio.getSfxTrace()[0]).toMatchObject({ status: 'played', lazy: true });
  });
});

describe('AudioManager.playSfx 懒加载 trace / 选项', () => {
  it('冷启动懒加载：queued(lazy=true) → played(lazy=true)，lateMs 记录等待；onResult 仅一次', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    const results: SfxTraceEntry[] = [];

    audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) });
    const queued = audio.getSfxTrace()[0]!;
    expect(queued).toMatchObject({
      id: 'combat2-hit',
      key: 'combat-sfx-combat2-hit',
      source: 'combat',
      status: 'queued',
      lazy: true,
      readyAt: null,
      startedAt: null,
      lateMs: null,
      detail: null,
    });
    expect(results).toHaveLength(0);
    expect(env.playedKeys).toEqual([]);

    env.flush();
    await flushRuntime();

    const played = audio.getSfxTrace()[0]!;
    expect(played).toMatchObject({ status: 'played', lazy: true });
    expect(played.readyAt).toEqual(expect.any(Number));
    expect(played.startedAt).toEqual(expect.any(Number));
    expect(played.startedAt!).toBeGreaterThanOrEqual(played.readyAt!);
    expect(played.lateMs).toBe(played.startedAt! - played.requestedAt);
    expect(env.playedKeys).toEqual(['combat-sfx-combat2-hit']);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: 'played', lazy: true });
  });

  it('allowLazyPlay=false：未就绪立即 skipped 且不发起加载；预加载后可同步播放', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    const results: SfxTraceEntry[] = [];

    audio.playSfx('atk-tang-t1', { allowLazyPlay: false, onResult: (result) => results.push(result) });
    expect(env.audioCalls).toEqual([]);
    expect(env.startCalls).toBe(0);
    expect(env.playedKeys).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: 'atk-tang-t1',
      key: 'combat-sfx-atk-tang-t1',
      status: 'skipped',
      lazy: false,
      readyAt: null,
      startedAt: null,
      detail: 'not-ready',
    });

    const pending = audio.preloadSfx(['atk-tang-t1']);
    env.flush();
    await pending;

    audio.playSfx('atk-tang-t1', { allowLazyPlay: false, onResult: (result) => results.push(result) });
    expect(env.playedKeys).toEqual(['combat-sfx-atk-tang-t1']);
    expect(results).toHaveLength(2);
    expect(results[1]).toMatchObject({ status: 'played', lazy: false });
    expect(audio.getSfxTrace()).toHaveLength(2);
  });

  it('trace 使用注入时钟；环形缓冲不超过上限；getSfxTrace 返回独立副本', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    let tick = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      tick += 10;
      return tick;
    });

    const preload = audio.preloadSfx(['combat2-hit']);
    env.flush();
    await preload;
    // preload 不产生 trace。
    expect(audio.getSfxTrace()).toEqual([]);

    const results: SfxTraceEntry[] = [];
    audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) });
    const [entry] = audio.getSfxTrace();
    expect(entry).toMatchObject({
      requestedAt: 1010,
      readyAt: 1020,
      startedAt: 1030,
      lateMs: 20,
      status: 'played',
      lazy: false,
    });
    expect(results[0]).toMatchObject({ requestedAt: 1010, readyAt: 1020, startedAt: 1030 });

    // 环形缓冲上限（已加载状态，连续同步播放，不再产生加载）。
    for (let i = 0; i < SFX_TRACE_LIMIT + 7; i += 1) audio.playSfx('combat2-hit');
    const trace = audio.getSfxTrace();
    expect(trace).toHaveLength(SFX_TRACE_LIMIT);
    expect(trace.every((item) => item.status === 'played' && item.lazy === false)).toBe(true);
    expect(clock).toHaveBeenCalled();

    // 返回副本：外部修改不影响内部记录。
    trace[0]!.status = 'failed';
    trace.push(trace[0]!);
    expect(audio.getSfxTrace()).toHaveLength(SFX_TRACE_LIMIT);
    expect(audio.getSfxTrace()[0]!.status).toBe('played');
  });
});

describe('AudioManager 失败/静音/旧 epoch 与解析顺序', () => {
  it('加载失败：preloadSfx 永远 resolve、warn 一次、记 failed、后续不重试也不播放', async () => {
    const env = makeAudioEnv({ failKeys: ['combat-sfx-combat2-heal'] });
    resetAudioFor(env);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const first = audio.preloadSfx(['combat2-heal']);
    const second = audio.preloadSfx(['combat2-heal']);
    expect(env.audioCalls).toHaveLength(1);
    expect(env.startCalls).toBe(1);
    env.flush();
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(env.playedKeys).toEqual([]);
    expect(audio.getSfxTrace()).toEqual([]);

    // 已 failed：playSfx 不重试、不 warn、不播放，trace 明确失败。
    const results: SfxTraceEntry[] = [];
    expect(() => audio.playSfx('combat2-heal', { onResult: (result) => results.push(result) })).not.toThrow();
    expect(env.audioCalls).toHaveLength(1);
    expect(env.startCalls).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(env.playedKeys).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: 'combat2-heal',
      key: 'combat-sfx-combat2-heal',
      source: 'combat',
      status: 'failed',
      lazy: false,
      readyAt: null,
      startedAt: null,
    });

    // 再次预加载仍是 no-op。
    await audio.preloadSfx(['combat2-heal']);
    expect(env.audioCalls).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('未注册 id / 空 URL：preloadSfx 永远 resolve、warn 一次、记 failed、无 Loader 请求', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internal = audio as unknown as { manifest: { combatSfx: Record<string, { name: string; role: string; wav: string }> } };
    internal.manifest.combatSfx['zz-empty-url'] = { name: '空 URL', role: 'hit', wav: '   ' };
    try {
      await expect(audio.preloadSfx(['does-not-exist', 'zz-empty-url'])).resolves.toBeUndefined();
      expect(env.audioCalls).toEqual([]);
      expect(env.startCalls).toBe(0);
      expect(warn).toHaveBeenCalledTimes(2); // 未注册 1 次 + 空 URL 1 次

      // 再次预加载不会重复 warn；playSfx 对未注册 id 保持既有 warns 语义，但不加载。
      await audio.preloadSfx(['does-not-exist', 'zz-empty-url']);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(env.audioCalls).toEqual([]);

      audio.playSfx('zz-empty-url');
      expect(audio.getSfxTrace()[0]).toMatchObject({ status: 'failed', key: 'combat-sfx-zz-empty-url', lazy: false });
      expect(env.audioCalls).toEqual([]);

      // 预加载已把未注册 id 记为 failed 并 warn 过：后续 playSfx 不再重复 warn。
      const before = audio.getSfxTrace().length;
      audio.playSfx('does-not-exist');
      expect(warn).toHaveBeenCalledTimes(2);
      expect(audio.getSfxTrace()[before]).toMatchObject({
        id: 'does-not-exist',
        key: null,
        status: 'failed',
        lazy: false,
        detail: 'unregistered',
      });
      expect(env.audioCalls).toEqual([]);
    } finally {
      delete internal.manifest.combatSfx['zz-empty-url'];
    }
  });

  it('Loader 抛错/入队异常：preloadSfx 仍 resolve，warn 一次并记 failed，不抛错', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    env.loader.start.mockImplementationOnce(() => {
      throw new Error('loader unavailable');
    });

    await expect(audio.preloadSfx(['combat2-hit'])).resolves.toBeUndefined();
    expect(env.audioCalls).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    // 已 failed：后续预加载/播放不重试、不重复 warn；playSfx 不抛错。
    await expect(audio.preloadSfx(['combat2-hit'])).resolves.toBeUndefined();
    const results: SfxTraceEntry[] = [];
    expect(() => audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) })).not.toThrow();
    expect(env.audioCalls).toHaveLength(1);
    expect(env.playedKeys).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(results[0]).toMatchObject({ status: 'failed', lazy: false, detail: 'load-failed' });
  });

  it('同一批混合成功/失败：按 key 独立结算，成功可播放、失败不拖累且只 warn 一次', async () => {
    const env = makeAudioEnv({ failKeys: ['combat-sfx-combat2-heal'] });
    resetAudioFor(env);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pending = audio.preloadSfx(['combat2-heal', 'combat2-hit', 'ui-click']);
    expect(env.audioCalls.map((call) => call.key)).toEqual([
      'combat-sfx-combat2-heal',
      'combat-sfx-combat2-hit',
      'sfx-sprite-audio',
    ]);
    expect(env.startCalls).toBe(1);
    env.flush();
    await pending;
    expect(warn).toHaveBeenCalledTimes(1);

    const results: SfxTraceEntry[] = [];
    audio.playSfx('combat2-heal', { onResult: (result) => results.push(result) });
    audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) });
    audio.playSfx('ui-click', { onResult: (result) => results.push(result) });
    expect(env.playedKeys).toEqual(['combat-sfx-combat2-hit']);
    expect(env.spritePlays).toEqual(['sfx-sprite-audio-ui-click']);
    expect(results.map((entry) => entry.status)).toEqual(['failed', 'played', 'played']);
    expect(audio.getSfxTrace().map((entry) => entry.lazy)).toEqual([false, false, false]);
    expect(env.audioCalls).toHaveLength(3);
  });

  it('sfxEnabled=false：preloadSfx/playSfx 不加载不播放，trace 为 muted；重新开启后可预加载', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    const results: SfxTraceEntry[] = [];

    audio.setTrackEnabled('sfx', false);
    await expect(audio.preloadSfx(['combat2-hit', 'ui-click'])).resolves.toBeUndefined();
    expect(env.audioCalls).toEqual([]);
    expect(env.startCalls).toBe(0);

    audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) });
    expect(env.audioCalls).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      id: 'combat2-hit',
      key: null,
      source: null,
      status: 'muted',
      lazy: false,
      readyAt: null,
      startedAt: null,
      detail: 'sfx-disabled',
    });

    audio.setTrackEnabled('sfx', true);
    const pending = audio.preloadSfx(['combat2-hit']);
    expect(env.audioCalls).toHaveLength(1);
    env.flush();
    await pending;
    audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) });
    expect(env.playedKeys).toEqual(['combat-sfx-combat2-hit']);
    expect(results[1]).toMatchObject({ status: 'played', lazy: false });
  });

  it('加载途中关闭 SFX：完成回调不播放，trace 记 muted(lazy=true)', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    const results: SfxTraceEntry[] = [];

    audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) });
    expect(audio.getSfxTrace()[0]!.status).toBe('queued');
    audio.setTrackEnabled('sfx', false);
    env.flush();
    await flushRuntime();

    expect(env.playedKeys).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      status: 'muted',
      lazy: true,
      readyAt: expect.any(Number),
      startedAt: null,
      detail: 'sfx-disabled-after-queue',
    });
  });

  it('旧 epoch：attach 新场景中止旧批次、移除 COMPLETE 监听、旧排队请求不误播；新场景可重新加载', async () => {
    const envA = makeAudioEnv();
    const envB = makeAudioEnv();
    resetAudioFor(envA);
    const results: SfxTraceEntry[] = [];

    const pendingPreload = audio.preloadSfx(['combat2-hit']);
    audio.playSfx('combat2-hit', { onResult: (result) => results.push(result) });
    expect(envA.audioCalls).toHaveLength(1);
    expect(envA.startCalls).toBe(1);
    expect(envA.listenerCount('complete')).toBe(1);
    expect(audio.getSfxTrace()[0]).toMatchObject({ status: 'queued', lazy: true });

    // 场景切换：旧批次被中止，旧 Loader 的 COMPLETE 监听被移除。
    audio.attach(envB.scene as never);
    expect(envA.listenerCount('complete')).toBe(0);
    expect(envB.listenerCount('complete')).toBe(0);

    // 旧 Loader 迟到的 COMPLETE 不得回调、不得误播/污染 failed/loaded。
    envA.flush();
    await flushRuntime();
    await expect(pendingPreload).resolves.toBeUndefined();
    expect(envA.playedKeys).toEqual([]);
    expect(envB.playedKeys).toEqual([]);
    expect(envB.audioCalls).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ status: 'skipped', lazy: true, startedAt: null, detail: 'aborted' });

    // 新场景重新预加载：必须真的发起请求（说明旧加载未污染 loaded/failed）。
    const pB = audio.preloadSfx(['combat2-hit', 'ui-click']);
    expect(envB.audioCalls.map((call) => call.key)).toEqual(['combat-sfx-combat2-hit', 'sfx-sprite-audio']);
    expect(envB.startCalls).toBe(1);
    expect(envB.listenerCount('complete')).toBe(1);
    envB.flush();
    await pB;
    expect(envB.listenerCount('complete')).toBe(0);
    audio.playSfx('combat2-hit');
    audio.playSfx('ui-click');
    expect(envB.playedKeys).toEqual(['combat-sfx-combat2-hit']);
    expect(envB.spritePlays).toEqual(['sfx-sprite-audio-ui-click']);
    expect(envA.playedKeys).toEqual([]);
    expect(audio.getSfxTrace().at(-1)).toMatchObject({ id: 'ui-click', status: 'played', lazy: false });
  });

  it('解析顺序对三种来源均有效（含重叠 id 的优先级）：preload 与 play 都遵循 Boss → combatSfx → 精灵帧', async () => {
    const env = makeAudioEnv();
    resetAudioFor(env);
    const internal = audio as unknown as {
      manifest: {
        sfx: Record<string, { name: string; ogg: string; mp3: string }>;
        combatSfx: Record<string, { name: string; role: string; wav: string }>;
        sprite: { frames: Record<string, { start: number; end: number }> };
      };
    };
    const m = internal.manifest;
    m.sfx['zz-boss-combat-sprite'] = {
      name: '三层重叠',
      ogg: 'audio/sfx/zz-boss.ogg',
      mp3: 'audio/sfx/zz-boss.mp3',
    };
    m.combatSfx['zz-boss-combat-sprite'] = { name: '三层重叠', role: 'hit', wav: 'audio/combat/zz-boss.wav' };
    m.sprite.frames['zz-boss-combat-sprite'] = { start: 100, end: 300 };
    m.combatSfx['zz-combat-sprite'] = { name: '两层重叠', role: 'hit', wav: 'audio/combat/zz-combat.wav' };
    m.sprite.frames['zz-combat-sprite'] = { start: 400, end: 600 };
    m.sprite.frames['zz-sprite-only'] = { start: 700, end: 900 };

    try {
      const pending = audio.preloadSfx(['zz-boss-combat-sprite', 'zz-combat-sprite', 'zz-sprite-only']);
      expect(env.audioCalls.map((call) => call.key)).toEqual([
        'sfx-zz-boss-combat-sprite',
        'combat-sfx-zz-combat-sprite',
        'sfx-sprite-audio',
      ]);
      expect(env.audioCalls[0]!.urls).toEqual(['audio/sfx/zz-boss.ogg', 'audio/sfx/zz-boss.mp3']);
      expect(env.audioCalls[1]!.urls).toEqual(['audio/combat/zz-combat.wav']);
      expect(env.audioCalls[2]!.urls).toEqual(['audio/sprite/sfx_sprite.ogg', 'audio/sprite/sfx_sprite.mp3']);
      expect(env.startCalls).toBe(1);
      env.flush();
      await pending;

      audio.playSfx('zz-boss-combat-sprite');
      audio.playSfx('zz-combat-sprite');
      audio.playSfx('zz-sprite-only');
      expect(env.playedKeys).toEqual(['sfx-zz-boss-combat-sprite', 'combat-sfx-zz-combat-sprite']);
      expect(env.spritePlays).toEqual(['sfx-sprite-audio-zz-sprite-only']);
      const trace = audio.getSfxTrace();
      expect(trace.map((entry) => entry.source)).toEqual(['boss', 'combat', 'sprite']);
      expect(trace.every((entry) => entry.status === 'played' && entry.lazy === false)).toBe(true);
      expect(env.audioCalls).toHaveLength(3);
    } finally {
      delete m.sfx['zz-boss-combat-sprite'];
      delete m.combatSfx['zz-boss-combat-sprite'];
      delete m.combatSfx['zz-combat-sprite'];
      delete m.sprite.frames['zz-boss-combat-sprite'];
      delete m.sprite.frames['zz-combat-sprite'];
      delete m.sprite.frames['zz-sprite-only'];
    }
  });
});
