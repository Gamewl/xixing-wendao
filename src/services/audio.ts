import Phaser from 'phaser';
import audioManifest from '../../config/audio_manifest.json';

/**
 * 三轨音频管理器（v0.3.0）：
 * - BGM / SFX / VO 独立开关与音量，设置持久化到本地（与存档分离）；
 * - BGM 交叉淡入淡出循环；SFX 走音频精灵（38 帧）+ Boss 专属独立文件 + 战斗音效 combatSfx（独立 wav）+ 形态专用 formSfx（独立 wav）；
 * - playSfx 解析顺序：既有 sfx Boss 独立文件 → combatSfx → formSfx → sprite.frames；任一文件缺失/加载失败静默降级；
 * - preloadSfx 批量预加载（同一解析顺序、一次 Loader 批次、in-flight 去重），避免首次命中帧懒加载晚响；
 * - getSfxTrace 记录计划/实际播放时序，区分同步播放、懒加载排队与迟到播放；
 * - 首次用户手势解锁 WebAudio；缺素材/解码失败一律静默降级（console.warn 一次，不阻塞游戏）；
 * - VO 暂无素材：playVoice 静默空实现（第 2 批语音）。
 */

export type AudioTrack = 'bgm' | 'sfx' | 'voice';

type VolumedSound = Phaser.Sound.BaseSound & { setVolume: (value: number) => void; volume: number };

export interface AudioSettings {
  bgmEnabled: boolean;
  sfxEnabled: boolean;
  voiceEnabled: boolean;
  bgmVolume: number;
  sfxVolume: number;
  voiceVolume: number;
}

/** 战斗音效语义分类（audio_manifest.combatSfx[*].role，与 configValidation 的允许集合一致）。 */
export type CombatSfxRole =
  | 'attack'
  | 'signature'
  | 'cast'
  | 'hit'
  | 'hurt'
  | 'block'
  | 'perfect-block'
  | 'dodge'
  | 'shield'
  | 'heal'
  | 'revive'
  | 'dot'
  | 'status'
  | 'buff'
  | 'debuff'
  | 'guard'
  | 'defend'
  | 'counter'
  | 'miss'
  | 'death'
  | 'captured'
  | 'boss'
  | 'whoosh';

/**
 * combatSfx 条目：程序化原创战斗音效的独立文件。
 * 清单当前只提供 wav（22050Hz/单声道/16-bit PCM）；ogg/mp3 为未来压缩候选预留，加载时按 ogg → mp3 → wav 顺序选取设备可播的第一个。
 */
export interface CombatSfxEntry {
  name: string;
  role: CombatSfxRole;
  wav: string;
  ogg?: string;
  mp3?: string;
  license?: string;
}

interface AudioManifest {
  version: number;
  bgm: Record<string, { name: string; ogg: string; mp3: string; loop: boolean; loopStart: number; loopEnd: number }>;
  sprite: { ogg: string; mp3: string; frames: Record<string, { start: number; end: number }> };
  sfx: Record<string, { name: string; ogg: string; mp3: string }>;
  /** 战斗音效（issue #1）：独立 wav 文件；旧清单可能缺省，按未注册处理并静默降级。 */
  combatSfx?: Record<string, CombatSfxEntry>;
  combatLicense?: { status: string; source: string; note: string };
  /** 变化形态专用音效（V2.4.4）：收形/形态普攻/形态招式，独立 wav；与 190 条程序化 combatSfx 分表登记。 */
  formSfx?: Record<string, CombatSfxEntry>;
  formLicense?: { status: string; source: string; note: string };
  license: { status: string; source: string; registry: string };
}

/** SFX 来源类型（与 playSfx 的解析顺序一致：Boss → combatSfx → formSfx → sprite）。 */
export type SfxSourceKind = 'boss' | 'combat' | 'form' | 'sprite';

/**
 * SFX trace 状态：
 * - queued：请求时尚未就绪，已进入懒加载队列（lazy=true），之后可能变为 played/failed/muted/skipped；
 * - played：已调用播放器（lazy=false 表示请求时已就绪；lazy=true 表示经过加载，lateMs 可判断迟到）；
 * - failed：加载失败/未注册/播放器抛错；missing：未注册；muted：SFX 关闭；skipped：无场景/无音频管理器/禁止懒加载/场景切换。
 */
export type SfxTraceStatus = 'played' | 'queued' | 'failed' | 'missing' | 'muted' | 'skipped';

/** 单次 playSfx 请求的可 JSON 序列化时序记录（getSfxTrace / onResult 使用）。 */
export interface SfxTraceEntry {
  id: string;
  /** 实际缓存/加载 key；未解析（未注册/静音/无场景）时为 null。 */
  key: string | null;
  source: SfxSourceKind | null;
  /** 调用 playSfx 的时刻（ms；优先 performance.now()）。 */
  requestedAt: number;
  /** 音频就绪（已缓存或加载完成）的时刻；未就绪/失败为 null。 */
  readyAt: number | null;
  /** 实际调用播放器的时刻；未播放为 null。 */
  startedAt: number | null;
  status: SfxTraceStatus;
  /** 是否经过懒加载队列（请求时未就绪）。true 即可能产生迟到播放，lateMs 记录迟到量。 */
  lazy: boolean;
  /** startedAt - requestedAt；未播放为 null。 */
  lateMs: number | null;
  /** 附加说明（如 unregistered / not-ready / aborted / sfx-disabled 等）。 */
  detail: string | null;
}

export interface PlaySfxOptions {
  /** 默认 true。false 时仅在音频已加载时立即播放；未就绪直接 skipped，不发起懒加载、不迟到补播。 */
  allowLazyPlay?: boolean;
  /**
   * 最终结果回调：played/failed/missing/muted/skipped 各只回调一次（参数为 JSON 安全副本）。
   * 懒加载中的 queued 中间态不回调，可通过 getSfxTrace() 观察。
   */
  onResult?: (result: SfxTraceEntry) => void;
}

/** trace 环形缓冲上限（超出丢弃最旧记录）。 */
export const SFX_TRACE_LIMIT = 200;

const SETTINGS_KEY = 'xixing_wendao_audio_settings_v1';
const SPRITE_KEY = 'sfx-sprite-audio';

type SfxLoadOutcome = 'loaded' | 'failed' | 'aborted';

interface ResolvedSfxSource {
  id: string;
  key: string;
  urls: string[];
  kind: SfxSourceKind;
  frame?: { start: number; end: number };
}

interface SfxWaiter {
  key: string;
  urls: string[];
  promise: Promise<SfxLoadOutcome>;
  resolve: (outcome: SfxLoadOutcome) => void;
}

interface ActiveSfxBatch {
  epoch: number;
  loader: Phaser.Loader.LoaderPlugin;
  waiters: SfxWaiter[];
  urlsByKey: Map<string, string[]>;
  /** 是否已调用 loader.start()；preloadSfx 会先收集本批全部 key，再统一 start 一次。 */
  started: boolean;
  settled: boolean;
  cleanup: () => void;
}

function nowMs(): number {
  try {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  } catch {
    // 回退 Date.now()
  }
  return Date.now();
}

function nonEmptyUrls(urls: ReadonlyArray<string | undefined>): string[] {
  return urls.filter((url): url is string => typeof url === 'string' && url.trim().length > 0);
}

function defaultSettings(): AudioSettings {
  return { bgmEnabled: true, sfxEnabled: true, voiceEnabled: true, bgmVolume: 0.8, sfxVolume: 0.9, voiceVolume: 1 };
}

class AudioManager {
  private scene: Phaser.Scene | null = null;
  private settings: AudioSettings = defaultSettings();
  private bgmId: string | null = null;
  private bgmSound: Phaser.Sound.BaseSound | null = null;
  private fadingSound: Phaser.Sound.BaseSound | null = null;
  private pendingBgm: { id: string; fadeMs?: number } | null = null;
  private loaded = new Set<string>();
  private failed = new Set<string>();
  private spriteMarkers = new Map<string, { start: number; duration: number }>();
  private manifest = audioManifest as AudioManifest;
  /** attach 代次：场景切换/restart 递增；旧代次的加载完成回调不得影响新场景或误播。 */
  private epoch = 0;
  /** 正在加载或已排队等待加载的 key → 共享 outcome promise（in-flight 去重）。 */
  private inflight = new Map<string, { epoch: number; promise: Promise<SfxLoadOutcome> }>();
  /** 当前正在进行的 Loader 音频批次；同批次内后续请求直接追加，只调用一次 start()。 */
  private activeSfxBatch: ActiveSfxBatch | null = null;
  /** 最近 SFX 播放 trace（环形缓冲）。 */
  private sfxTrace: SfxTraceEntry[] = [];

  constructor() {
    this.loadSettings();
  }

  private loadSettings(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const raw = window.localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<AudioSettings>;
      const base = defaultSettings();
      this.settings = {
        bgmEnabled: typeof parsed.bgmEnabled === 'boolean' ? parsed.bgmEnabled : base.bgmEnabled,
        sfxEnabled: typeof parsed.sfxEnabled === 'boolean' ? parsed.sfxEnabled : base.sfxEnabled,
        voiceEnabled: typeof parsed.voiceEnabled === 'boolean' ? parsed.voiceEnabled : base.voiceEnabled,
        bgmVolume: clampVolume(parsed.bgmVolume, base.bgmVolume),
        sfxVolume: clampVolume(parsed.sfxVolume, base.sfxVolume),
        voiceVolume: clampVolume(parsed.voiceVolume, base.voiceVolume),
      };
    } catch {
      this.settings = defaultSettings();
    }
  }

  private persistSettings(): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
      }
    } catch {
      // 存储不可用则仅内存生效。
    }
  }

  private get sound(): Phaser.Sound.BaseSoundManager | null {
    if (!this.scene) return null;
    return this.scene.sound ?? null;
  }

  /**
   * 每个场景 create 时绑定宿主场景（懒加载音频经其 loader）。
   * 每次 attach 都开启新代次并中止旧代次未完成的 SFX 批次：
   * - 旧 Loader 的 COMPLETE 监听立即移除，旧加载不再 resolve 为可播放；
   * - 旧场景排队/加载中的 playSfx 不会在新场景误播，也不会把旧失败写入新场景的 failed；
   * - loaded/failed 缓存跨场景保留（Phaser 音频缓存为全局）。
   */
  attach(scene: Phaser.Scene): void {
    this.scene = scene;
    this.epoch += 1;
    const active = this.activeSfxBatch;
    if (active) this.abortSfxBatch(active);
    // 丢弃旧代次的 in-flight 映射，避免新场景请求等待旧代次 promise。
    for (const [key, entry] of [...this.inflight]) {
      if (entry.epoch !== this.epoch) this.inflight.delete(key);
    }
  }

  /** 首次用户手势解锁 WebAudio（在 main 启动时挂全局监听）。 */
  resumeOnGesture(): void {
    const manager = this.scene?.sound;
    if (!manager) return;
    try {
      const m = manager as Phaser.Sound.BaseSoundManager & { unlock?: () => void; context?: AudioContext };
      m.unlock?.();
      if (m.context && m.context.state === 'suspended') void m.context.resume();
    } catch {
      // 忽略：解锁失败保持静默。
    }
    // 解锁后补播待播 BGM（浏览器自动播放限制下首次 create 时可能被挂起）。
    if (this.pendingBgm && !this.bgmSound && this.settings.bgmEnabled) {
      const pending = this.pendingBgm;
      this.pendingBgm = null;
      this.playBgm(pending.id, { fadeMs: pending.fadeMs });
    }
  }

  getSettings(): AudioSettings {
    return { ...this.settings };
  }

  setTrackEnabled(track: AudioTrack, enabled: boolean): void {
    if (track === 'bgm') this.settings.bgmEnabled = enabled;
    else if (track === 'sfx') this.settings.sfxEnabled = enabled;
    else this.settings.voiceEnabled = enabled;
    this.persistSettings();
    if (track === 'bgm' && !enabled) this.stopBgm();
  }

  setTrackVolume(track: AudioTrack, volume: number): void {
    const value = clampVolume(volume, 1);
    if (track === 'bgm') this.settings.bgmVolume = value;
    else if (track === 'sfx') this.settings.sfxVolume = value;
    else this.settings.voiceVolume = value;
    this.persistSettings();
    if (track === 'bgm' && this.bgmSound) (this.bgmSound as VolumedSound).setVolume(value);
  }

  // -------------------------------------------------------------------------
  // BGM
  // -------------------------------------------------------------------------

  playBgm(id: string, options: { fadeMs?: number; restart?: boolean } = {}): void {
    if (!this.settings.bgmEnabled || !this.scene) return;
    if (this.bgmId === id && !options.restart) return;
    const entry = this.manifest.bgm[id];
    if (!entry) {
      console.warn(`[西行问道] 未注册的 BGM：${id}`);
      return;
    }
    const manager = this.sound;
    if (!manager) return;
    const locked = (manager as Phaser.Sound.BaseSoundManager & { locked?: boolean }).locked === true;
    if (locked) {
      this.pendingBgm = { id, fadeMs: options.fadeMs };
      return;
    }
    const key = `bgm-${id}`;
    if (this.loaded.has(key)) {
      this.startBgm(key, entry.loop, options.fadeMs);
      return;
    }
    if (this.failed.has(key)) return;
    const epoch = this.epoch;
    this.loadAudio(key, [entry.ogg, entry.mp3]).then((ok) => {
      // 场景切换后旧 BGM 加载不得在新场景补播，也不污染 failed。
      if (epoch !== this.epoch) return;
      if (ok) {
        this.loaded.add(key);
        if (this.scene?.sys.isActive() !== false && this.settings.bgmEnabled) {
          this.startBgm(key, entry.loop, options.fadeMs);
        }
      } else {
        this.failed.add(key);
      }
    });
  }

  private startBgm(key: string, loop: boolean, fadeMs?: number): void {
    const manager = this.sound;
    if (!manager) return;
    if ((manager as Phaser.Sound.BaseSoundManager & { locked?: boolean }).locked === true) return;
    const previous = this.bgmSound;
    const next = manager.add(key, { loop, volume: 0 }) as VolumedSound;
    next.setVolume(this.settings.bgmVolume);
    try {
      next.play();
    } catch {
      next.destroy();
      return;
    }
    this.bgmId = key.replace('bgm-', '');
    this.bgmSound = next;
    if (previous) {
      this.fadingSound = previous;
      const old = previous as VolumedSound;
      const fade = fadeMs ?? 800;
      this.scene?.tweens.addCounter({
        from: typeof old.volume === 'number' ? old.volume : 0.8,
        to: 0,
        duration: fade,
        onUpdate: (tween) => old.setVolume(tween.getValue() ?? 0),
        onComplete: () => {
          old.stop?.();
          old.destroy?.();
          if (this.fadingSound === old) this.fadingSound = null;
        },
      });
    }
  }

  stopBgm(fadeMs = 600): void {
    const current = this.bgmSound;
    this.bgmId = null;
    this.bgmSound = null;
    if (!current) return;
    const old = current as VolumedSound;
    this.scene?.tweens.addCounter({
      from: typeof old.volume === 'number' ? old.volume : 0.5,
      to: 0,
      duration: fadeMs,
      onUpdate: (tween) => old.setVolume(tween.getValue() ?? 0),
      onComplete: () => {
        old.stop?.();
        old.destroy?.();
      },
    });
  }

  // -------------------------------------------------------------------------
  // SFX（音频精灵 + Boss 独立文件 + 战斗音效 combatSfx）
  // -------------------------------------------------------------------------

  /**
   * 批量预加载 SFX：按 playSfx 的同一解析优先级（Boss 独立 sfx → combatSfx → formSfx → 音频精灵帧）加载缺失项。
   * - 同一批/加载期间的缺失 key 合入同一个 Loader 批次（只调用一次 start()），不会播放；
   * - in-flight 去重与并发收敛：重复请求共享同一个 promise，不会重复 loader.audio；
   * - 已 loaded / 已 failed 直接跳过；未注册 id、空 URL、加载失败均只 warn 一次并记 failed；
   * - 永远 resolve（不 reject、不抛错）；sfxEnabled=false 或未 attach 场景时不发起加载；
   *   场景存在但无 Loader 时按加载失败降级（warn 一次并记 failed）。
   */
  async preloadSfx(ids: readonly string[]): Promise<void> {
    if (!this.settings.sfxEnabled) return;
    if (!this.scene) return;
    if (!Array.isArray(ids) || ids.length === 0) return;
    const epoch = this.epoch;
    const tasks = new Map<string, Promise<SfxLoadOutcome>>();
    try {
      for (const id of ids) {
        const source = this.resolveSfxSource(id);
        if (!source) {
          this.markUnregisteredMissing(id);
          continue;
        }
        if (this.loaded.has(source.key) || this.failed.has(source.key)) continue;
        if (!tasks.has(source.key)) {
          tasks.set(
            source.key,
            // 先全部入同一个（可能尚未 start 的）批次，循环结束后统一 start 一次，
            // 即使 Loader 的 start() 同步完成也不会拆成多批。
            this.ensureSfxLoaded({ id: source.id, key: source.key, urls: source.urls }, epoch, true),
          );
        }
      }
    } catch {
      // ensureSfxLoaded/批次内部已兜底；即使解析异常也继续走 finally 统一 start。
    }
    // 无论循环是否异常，都把本批已入队的 key 统一 start 一次。
    this.flushDeferredSfxBatch(epoch);
    try {
      if (tasks.size > 0) await Promise.all([...tasks.values()]);
    } catch {
      // ensureSfxLoaded/批次内部已兜底；这里再兜一层，保证 preloadSfx 永远 resolve。
    }
  }

  /** 返回最近 SFX 播放 trace 的 JSON 安全副本（旧 → 新，受 SFX_TRACE_LIMIT 限制）。 */
  getSfxTrace(): SfxTraceEntry[] {
    return this.sfxTrace.map((entry) => ({ ...entry }));
  }

  /**
   * 播放音效。解析顺序（spec §3）：
   * 1) 既有 `manifest.sfx` Boss 独立文件；
   * 2) `manifest.combatSfx` 战斗音效独立 wav（可选 ogg/mp3 候选优先）；
   * 3) `manifest.formSfx` 变化形态专用独立 wav（可选 ogg/mp3 候选优先）；
   * 4) `manifest.sprite.frames` 音频精灵帧。
   * 单参调用与旧语义完全兼容；可选 options 提供 allowLazyPlay / onResult。
   * 缺失或加载失败只记录一次 failed，后续静默跳过，不抛错、不阻塞战斗。
   * 每次调用写入 getSfxTrace()：未就绪进入懒加载时为 queued(lazy=true)，最终变为 played/failed/skipped 等。
   */
  playSfx(id: string, options: PlaySfxOptions = {}): void {
    const opts: PlaySfxOptions = options && typeof options === 'object' ? options : {};
    const requestedAt = nowMs();
    const record = this.createSfxTrace(id, requestedAt);
    let finalized = false;
    const finish = (patch: Partial<SfxTraceEntry>): void => {
      if (finalized) return;
      finalized = true;
      Object.assign(record, patch);
      this.emitSfxResult(opts.onResult, record);
    };

    if (!this.settings.sfxEnabled) {
      finish({ key: null, source: null, status: 'muted', lazy: false, detail: 'sfx-disabled' });
      return;
    }
    if (!this.scene) {
      finish({ key: null, source: null, status: 'skipped', lazy: false, detail: 'no-scene' });
      return;
    }
    const manager = this.sound;
    if (!manager) {
      finish({ key: null, source: null, status: 'skipped', lazy: false, detail: 'no-sound-manager' });
      return;
    }
    const source = this.resolveSfxSource(id);
    if (!source) {
      // 若 preloadSfx 已把该未注册 id 记为 failed（并 warn 过），后续 playSfx 不重复警告；
      // 未经过 preload 的未知 id 保持既有“每次调用 warn”语义。
      if (this.failed.has(`unregistered:${id}`)) {
        finish({ key: null, source: null, status: 'failed', lazy: false, detail: 'unregistered' });
        return;
      }
      console.warn(`[西行问道] 未注册的音效：${id}`);
      finish({ key: null, source: null, status: 'missing', lazy: false, detail: 'unregistered' });
      return;
    }
    record.key = source.key;
    record.source = source.kind;
    const epoch = this.epoch;
    const allowLazyPlay = opts.allowLazyPlay !== false;

    // 已加载：同步播放（lazy=false），不经过任何加载队列。
    if (this.loaded.has(source.key)) {
      const readyAt = nowMs();
      const started = this.startSfxPlayback(source);
      const startedAt = nowMs();
      if (started) {
        finish({ status: 'played', readyAt, startedAt, lazy: false, lateMs: Math.max(0, startedAt - requestedAt) });
      } else {
        finish({ status: 'failed', readyAt, startedAt: null, lazy: false, detail: 'playback-failed' });
      }
      return;
    }
    if (this.failed.has(source.key)) {
      finish({ status: 'failed', readyAt: null, startedAt: null, lazy: false, detail: 'load-failed' });
      return;
    }
    if (!allowLazyPlay) {
      // 只允许同步播放：未就绪不发起加载、不迟到补播。
      finish({ status: 'skipped', readyAt: null, startedAt: null, lazy: false, detail: 'not-ready' });
      return;
    }

    // 懒加载路径：先记为 queued，加载完成后播放或静默失败。
    record.status = 'queued';
    record.lazy = true;
    record.readyAt = null;
    record.startedAt = null;
    record.lateMs = null;
    void this.ensureSfxLoaded({ id, key: source.key, urls: source.urls }, epoch)
      .then((outcome) => {
        if (outcome === 'aborted' || epoch !== this.epoch) {
          finish({
            status: 'skipped',
            readyAt: null,
            startedAt: null,
            lazy: true,
            detail: outcome === 'aborted' ? 'aborted' : 'scene-switched',
          });
          return;
        }
        if (outcome === 'failed') {
          finish({ status: 'failed', readyAt: null, startedAt: null, lazy: true, detail: 'load-failed' });
          return;
        }
        const readyAt = nowMs();
        if (!this.settings.sfxEnabled) {
          finish({ status: 'muted', readyAt, startedAt: null, lazy: true, detail: 'sfx-disabled-after-queue' });
          return;
        }
        if (!this.scene || !this.sound) {
          finish({ status: 'skipped', readyAt, startedAt: null, lazy: true, detail: 'scene-unavailable' });
          return;
        }
        const started = this.startSfxPlayback(source);
        const startedAt = nowMs();
        if (!started) {
          finish({ status: 'failed', readyAt, startedAt: null, lazy: true, detail: 'playback-failed' });
          return;
        }
        finish({
          status: 'played',
          readyAt,
          startedAt,
          lazy: true,
          lateMs: Math.max(0, startedAt - requestedAt),
        });
      })
      .catch(() => {
        // 理论上不会走到；确保不会产生未处理的 rejected promise。
        finish({ status: 'failed', readyAt: null, startedAt: null, lazy: true, detail: 'load-error' });
      });
  }

  /** 按现有优先级解析音效来源；未注册返回 null。 */
  private resolveSfxSource(id: string): ResolvedSfxSource | null {
    // 1) 既有 Boss 独立文件优先（不在精灵内）
    const bossEntry = this.manifest.sfx[id];
    if (bossEntry) {
      return { id, key: `sfx-${id}`, urls: nonEmptyUrls([bossEntry.ogg, bossEntry.mp3]), kind: 'boss' };
    }
    // 2) 战斗音效：独立 wav 文件（缓存键与 sfx 命名空间隔离）
    const combatEntry = this.manifest.combatSfx?.[id];
    if (combatEntry) {
      return {
        id,
        key: `combat-sfx-${id}`,
        urls: nonEmptyUrls([combatEntry.ogg, combatEntry.mp3, combatEntry.wav]),
        kind: 'combat',
      };
    }
    // 3) 变化形态专用音效：独立 wav 文件（与 combatSfx 分表，缓存 key 隔离）
    const formEntry = this.manifest.formSfx?.[id];
    if (formEntry) {
      return {
        id,
        key: `form-sfx-${id}`,
        urls: nonEmptyUrls([formEntry.ogg, formEntry.mp3, formEntry.wav]),
        kind: 'form',
      };
    }
    // 4) 回退到音频精灵帧（多个帧共享同一个 sprite 音频 key）
    const frame = this.manifest.sprite.frames[id];
    if (frame) {
      return {
        id,
        key: SPRITE_KEY,
        urls: nonEmptyUrls([this.manifest.sprite.ogg, this.manifest.sprite.mp3]),
        kind: 'sprite',
        frame: { start: frame.start, end: frame.end },
      };
    }
    return null;
  }

  private createSfxTrace(id: string, requestedAt: number): SfxTraceEntry {
    const record: SfxTraceEntry = {
      id,
      key: null,
      source: null,
      requestedAt,
      readyAt: null,
      startedAt: null,
      status: 'queued',
      lazy: true,
      lateMs: null,
      detail: null,
    };
    this.sfxTrace.push(record);
    if (this.sfxTrace.length > SFX_TRACE_LIMIT) {
      this.sfxTrace.splice(0, this.sfxTrace.length - SFX_TRACE_LIMIT);
    }
    return record;
  }

  private emitSfxResult(callback: PlaySfxOptions['onResult'], record: SfxTraceEntry): void {
    if (typeof callback !== 'function') return;
    try {
      callback({ ...record });
    } catch {
      // 回调异常不影响音频/战斗链路。
    }
  }

  private markSfxMissing(key: string, hint?: string): void {
    // failed 同时作为“已失败且已告警”的幂等标记：清空 failed 后可重新尝试/告警。
    if (this.failed.has(key)) return;
    this.failed.add(key);
    console.warn(`[西行问道] 音频缺失，静默降级：${hint ?? key}`);
  }

  private markUnregisteredMissing(id: string): void {
    const missingKey = `unregistered:${id}`;
    if (this.failed.has(missingKey)) return;
    this.failed.add(missingKey);
    console.warn(`[西行问道] 未注册的音效：${id}`);
  }

  /**
   * 确保音频 key 已加载；返回 loaded / failed / aborted（永不 reject）。
   * 同 key 在 in-flight 时共享 promise；新 key 追加到当前激活批次（只加载一次）。
   */
  private ensureSfxLoaded(
    entry: { id: string; key: string; urls: string[] },
    epoch: number,
    deferStart = false,
  ): Promise<SfxLoadOutcome> {
    if (epoch !== this.epoch) return Promise.resolve('aborted');
    if (this.loaded.has(entry.key)) return Promise.resolve('loaded');
    if (this.failed.has(entry.key)) return Promise.resolve('failed');
    const existing = this.inflight.get(entry.key);
    if (existing && existing.epoch === epoch) return existing.promise;
    const urls = nonEmptyUrls(entry.urls);
    if (urls.length === 0) {
      this.markSfxMissing(entry.key, entry.id);
      return Promise.resolve('failed');
    }
    let resolve!: (outcome: SfxLoadOutcome) => void;
    const promise = new Promise<SfxLoadOutcome>((res) => {
      resolve = res;
    });
    this.inflight.set(entry.key, { epoch, promise });
    const waiter: SfxWaiter = { key: entry.key, urls, promise, resolve };
    try {
      if (this.activeSfxBatch && this.activeSfxBatch.epoch === epoch) {
        this.appendSfxToBatch(this.activeSfxBatch, waiter);
        // 若调用方是 playSfx（非预加载）而当前批次尚未 start，则立即启动，避免延迟。
        if (!deferStart) this.flushDeferredSfxBatch(epoch);
      } else {
        this.startSfxBatch(epoch, waiter, deferStart);
      }
    } catch {
      this.markSfxMissing(entry.key, urls[0]);
      this.finishSfxWaiter(waiter, 'failed');
    }
    return promise;
  }

  /**
   * 创建音频批次：默认首键即同步 start()（playSfx 懒加载使用，保持既有单次 flush 时序）；
   * deferStart=true 时先不 start，由 preloadSfx 在本批全部 key 入队后统一 start 一次。
   * 后续同代次请求追加到同一批次，只调用一次 start()。
   */
  private startSfxBatch(epoch: number, first: SfxWaiter, deferStart = false): void {
    const scene = this.scene;
    const loader = scene?.load;
    if (!scene || !loader || typeof loader.audio !== 'function' || typeof loader.start !== 'function') {
      this.markSfxMissing(first.key, first.urls[0]);
      this.finishSfxWaiter(first, 'failed');
      return;
    }
    let onComplete: () => void = () => {};
    const batch: ActiveSfxBatch = {
      epoch,
      loader,
      waiters: [],
      urlsByKey: new Map(),
      started: false,
      settled: false,
      cleanup: () => {
        try {
          loader.off(Phaser.Loader.Events.COMPLETE, onComplete);
        } catch {
          // 场景/加载器已销毁时 off 可能不可用，忽略。
        }
      },
    };
    onComplete = (): void => {
      if (batch.settled) return;
      batch.settled = true;
      batch.cleanup();
      this.settleSfxBatch(batch, false);
    };
    this.activeSfxBatch = batch;
    batch.waiters.push(first);
    batch.urlsByKey.set(first.key, first.urls);
    try {
      loader.on(Phaser.Loader.Events.COMPLETE, onComplete);
      loader.audio(first.key, first.urls);
      if (!deferStart) this.startSfxBatchLoader(batch);
    } catch {
      if (!batch.settled) {
        batch.settled = true;
        batch.cleanup();
        this.settleSfxBatch(batch, false, true);
      }
    }
  }

  /** 调用当前批次的 loader.start() 一次；失败时按失败结算整批。 */
  private startSfxBatchLoader(batch: ActiveSfxBatch): void {
    if (batch.settled || batch.started) return;
    batch.started = true;
    try {
      batch.loader.start();
    } catch {
      if (!batch.settled) {
        batch.settled = true;
        batch.cleanup();
        this.settleSfxBatch(batch, false, true);
      }
    }
  }

  /** 启动由 preloadSfx 延迟的批次（已 start/已结算/代次不符时 no-op）。 */
  private flushDeferredSfxBatch(epoch: number): void {
    const batch = this.activeSfxBatch;
    if (batch && batch.epoch === epoch && !batch.settled && !batch.started) {
      this.startSfxBatchLoader(batch);
    }
  }

  private appendSfxToBatch(batch: ActiveSfxBatch, waiter: SfxWaiter): void {
    if (batch.settled) {
      this.startSfxBatch(batch.epoch, waiter);
      return;
    }
    batch.waiters.push(waiter);
    batch.urlsByKey.set(waiter.key, waiter.urls);
    try {
      batch.loader.audio(waiter.key, waiter.urls);
    } catch {
      // 单个文件入队失败不拖垮同批次其它音效。
      batch.waiters = batch.waiters.filter((item) => item !== waiter);
      batch.urlsByKey.delete(waiter.key);
      this.markSfxMissing(waiter.key, waiter.urls[0]);
      this.finishSfxWaiter(waiter, 'failed');
    }
  }

  /** 批次结束/中止：按各 key 的缓存存在性结算；旧 epoch 或主动中止一律 aborted，不写 loaded/failed、不 warn。 */
  private settleSfxBatch(batch: ActiveSfxBatch, aborted: boolean, forceFailed = false): void {
    if (this.activeSfxBatch === batch) this.activeSfxBatch = null;
    const stale = aborted || batch.epoch !== this.epoch;
    for (const waiter of batch.waiters) {
      let outcome: SfxLoadOutcome;
      if (stale) {
        outcome = 'aborted';
      } else if (forceFailed) {
        outcome = 'failed';
      } else {
        let exists = false;
        try {
          exists = this.scene?.cache?.audio?.exists(waiter.key) ?? false;
        } catch {
          exists = false;
        }
        outcome = exists ? 'loaded' : 'failed';
      }
      if (outcome === 'loaded') {
        this.loaded.add(waiter.key);
      } else if (outcome === 'failed') {
        this.markSfxMissing(waiter.key, batch.urlsByKey.get(waiter.key)?.[0]);
      }
      this.finishSfxWaiter(waiter, outcome);
    }
  }

  private abortSfxBatch(batch: ActiveSfxBatch): void {
    if (batch.settled) return;
    batch.settled = true;
    batch.cleanup();
    this.settleSfxBatch(batch, true);
  }

  private finishSfxWaiter(waiter: SfxWaiter, outcome: SfxLoadOutcome): void {
    const current = this.inflight.get(waiter.key);
    if (current?.promise === waiter.promise) this.inflight.delete(waiter.key);
    waiter.resolve(outcome);
  }

  private startSfxPlayback(source: ResolvedSfxSource): boolean {
    if (source.kind === 'sprite' && source.frame) {
      return this.playSpriteFrame(source.id, source.frame.start, source.frame.end);
    }
    return this.playOneShot(source.key);
  }

  private playOneShot(key: string): boolean {
    const manager = this.sound;
    if (!manager) return false;
    try {
      const played = manager.play(key, { volume: this.settings.sfxVolume }) as unknown;
      return played !== false;
    } catch {
      return false;
    }
  }

  private playSpriteFrame(id: string, startMs: number, endMs: number): boolean {
    const manager = this.sound;
    if (!manager) return false;
    try {
      const markerKey = `${SPRITE_KEY}-${id}`;
      const sound = (manager.get(SPRITE_KEY) as Phaser.Sound.BaseSound | null) ?? manager.add(SPRITE_KEY, { loop: false });
      if (!this.spriteMarkers.has(markerKey)) {
        sound.addMarker({ name: markerKey, start: startMs / 1000, duration: Math.max(0.02, (endMs - startMs) / 1000) });
        this.spriteMarkers.set(markerKey, { start: startMs / 1000, duration: Math.max(0.02, (endMs - startMs) / 1000) });
      }
      const played = sound.play(markerKey, { volume: this.settings.sfxVolume }) as unknown;
      return played !== false;
    } catch {
      return false;
    }
  }

  /** VO 暂无素材：静默空实现（第 2 批语音上线后接入）。 */
  playVoice(_id: string): void {
    // 预留
  }

  /** 战斗中武器音效：按角色映射。 */
  playWeaponSfx(actorId: string, hit: boolean): void {
    if (!hit) {
      this.playSfx('combat-miss');
      return;
    }
    const map: Record<string, string> = {
      'sun-wukong': 'combat-staff',
      'zhu-bajie': 'combat-rake',
      'sha-wujing': 'combat-wand',
      'tang-sanzang': 'combat-crozier',
      'bailongma': 'combat-staff',
    };
    this.playSfx(map[actorId] ?? 'combat-staff');
  }

  private loadAudio(key: string, urls: string[]): Promise<boolean> {
    return new Promise((resolve) => {
      const loader = this.scene?.load;
      const candidates = urls.filter((url) => typeof url === 'string' && url.trim().length > 0);
      if (!loader || candidates.length === 0) {
        resolve(false);
        return;
      }
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      const onError = (file: Phaser.Loader.File): void => {
        if (file.key === key) console.warn(`[西行问道] 音频缺失，静默降级：${file.url}`);
      };
      const onComplete = (): void => {
        loader.off(Phaser.Loader.Events.COMPLETE, onComplete);
        loader.off(Phaser.Loader.Events.FILE_LOAD_ERROR, onError);
        finish(this.scene?.cache.audio.exists(key) ?? false);
      };
      try {
        loader.on(Phaser.Loader.Events.FILE_LOAD_ERROR, onError);
        loader.once(Phaser.Loader.Events.COMPLETE, onComplete);
        loader.audio(key, candidates);
        loader.start();
      } catch {
        // 加载器不可用/队列异常：清理监听并静默降级为加载失败，绝不抛错。
        loader.off(Phaser.Loader.Events.COMPLETE, onComplete);
        loader.off(Phaser.Loader.Events.FILE_LOAD_ERROR, onError);
        finish(false);
      }
    });
  }
}

function clampVolume(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

/** 全局单例：各场景 attach 后直接调用。 */
export const audio = new AudioManager();

/** main 启动时注册手势解锁与首帧 attach。 */
export function installAudioGestureUnlock(): void {
  if (typeof window === 'undefined') return;
  const unlock = (): void => audio.resumeOnGesture();
  window.addEventListener('pointerdown', unlock, { once: false });
  window.addEventListener('keydown', unlock);
}
