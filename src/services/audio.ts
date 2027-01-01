import Phaser from 'phaser';
import audioManifest from '../../config/audio_manifest.json';

/**
 * 三轨音频管理器（v0.3.0）：
 * - BGM / SFX / VO 独立开关与音量，设置持久化到本地（与存档分离）；
 * - BGM 交叉淡入淡出循环；SFX 走音频精灵（38 帧）+ Boss 专属独立文件 + 战斗音效 combatSfx（独立 wav）；
 * - playSfx 解析顺序：既有 sfx Boss 独立文件 → combatSfx → sprite.frames；combatSfx 缺失/加载失败静默降级；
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
  license: { status: string; source: string; registry: string };
}

const SETTINGS_KEY = 'xixing_wendao_audio_settings_v1';
const SPRITE_KEY = 'sfx-sprite-audio';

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

  /** 每个场景 create 时绑定宿主场景（懒加载音频经其 loader）。 */
  attach(scene: Phaser.Scene): void {
    this.scene = scene;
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
    this.loadAudio(key, [entry.ogg, entry.mp3]).then((ok) => {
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
   * 播放音效。解析顺序（spec §3）：
   * 1) 既有 `manifest.sfx` Boss 独立文件；
   * 2) `manifest.combatSfx` 战斗音效独立 wav（可选 ogg/mp3 候选优先）；
   * 3) `manifest.sprite.frames` 音频精灵帧。
   * 缺失或加载失败只记录一次 failed，后续静默跳过，不抛错、不阻塞战斗。
   */
  playSfx(id: string): void {
    if (!this.settings.sfxEnabled || !this.scene) return;
    const manager = this.sound;
    if (!manager) return;
    // 1) 既有 Boss 独立文件优先（不在精灵内）
    const bossEntry = this.manifest.sfx[id];
    if (bossEntry) {
      this.playStandaloneSfx(`sfx-${id}`, [bossEntry.ogg, bossEntry.mp3]);
      return;
    }
    // 2) 战斗音效：独立 wav 文件（缓存键与 sfx 命名空间隔离，避免与精灵帧/既有 sfx 冲突）
    const combatEntry = this.manifest.combatSfx?.[id];
    if (combatEntry) {
      const urls = [combatEntry.ogg, combatEntry.mp3, combatEntry.wav].filter(
        (url): url is string => typeof url === 'string' && url.trim().length > 0,
      );
      this.playStandaloneSfx(`combat-sfx-${id}`, urls);
      return;
    }
    // 3) 回退到音频精灵
    const frame = this.manifest.sprite.frames[id];
    if (!frame) {
      console.warn(`[西行问道] 未注册的音效：${id}`);
      return;
    }
    if (this.loaded.has(SPRITE_KEY)) {
      this.playSpriteFrame(id, frame.start, frame.end);
      return;
    }
    if (this.failed.has(SPRITE_KEY)) return;
    this.loadAudio(SPRITE_KEY, [this.manifest.sprite.ogg, this.manifest.sprite.mp3]).then((ok) => {
      if (ok) {
        this.loaded.add(SPRITE_KEY);
        this.playSpriteFrame(id, frame.start, frame.end);
      } else {
        this.failed.add(SPRITE_KEY);
      }
    });
  }

  /**
   * 独立音频文件的一次性播放：按 key 缓存 loaded/failed；缺失/解码失败静默降级（不抛错），
   * 同一失败 key 不再重复请求。URL 直接使用 manifest 中的相对路径（与既有 sfx 一致）。
   */
  private playStandaloneSfx(key: string, urls: string[]): void {
    if (this.loaded.has(key)) {
      this.playOneShot(key);
      return;
    }
    if (this.failed.has(key)) return;
    if (urls.length === 0) {
      this.failed.add(key);
      return;
    }
    this.loadAudio(key, urls)
      .then((ok) => {
        if (ok) {
          this.loaded.add(key);
          this.playOneShot(key);
        } else {
          this.failed.add(key);
        }
      })
      .catch(() => {
        // loadAudio 已内部兜底；此处再兜一层，确保任何异常都不会逃逸到战斗流程。
        this.failed.add(key);
      });
  }

  private playOneShot(key: string): void {
    const manager = this.sound;
    if (!manager) return;
    try {
      manager.play(key, { volume: this.settings.sfxVolume });
    } catch {
      // 静默降级
    }
  }

  private playSpriteFrame(id: string, startMs: number, endMs: number): void {
    const manager = this.sound;
    if (!manager) return;
    try {
      const markerKey = `${SPRITE_KEY}-${id}`;
      const sound = (manager.get(SPRITE_KEY) as Phaser.Sound.BaseSound | null) ?? manager.add(SPRITE_KEY, { loop: false });
      if (!this.spriteMarkers.has(markerKey)) {
        sound.addMarker({ name: markerKey, start: startMs / 1000, duration: Math.max(0.02, (endMs - startMs) / 1000) });
        this.spriteMarkers.set(markerKey, { start: startMs / 1000, duration: Math.max(0.02, (endMs - startMs) / 1000) });
      }
      sound.play(markerKey, { volume: this.settings.sfxVolume });
    } catch {
      // 静默降级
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
