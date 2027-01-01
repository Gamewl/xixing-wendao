/**
 * 打斗表现的用户偏好与低端机检测（无 Phaser 依赖，可在 Node 单测中注入环境信息）：
 * - 「减弱动效」开关：持久化到 localStorage（与音频设置、存档分离）；未手动设置时跟随系统 prefers-reduced-motion；
 * - 低端机检测：CPU 核数 / 设备内存 / 省流模式；只做表现降级，不影响任何战斗逻辑与数值。
 */

export const FX_SETTINGS_KEY = 'xixing_wendao_fx_settings_v1';

export interface FxSettings {
  /** null = 跟随系统 prefers-reduced-motion；true/false = 用户显式设置 */
  reducedMotion: boolean | null;
}

export interface LowEndThresholds {
  maxHardwareConcurrency: number;
  maxDeviceMemory: number;
  saveData: boolean;
}

export interface PerformanceEnvironmentInfo {
  prefersReducedMotion?: boolean;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  saveData?: boolean;
}

const DEFAULT_SETTINGS: FxSettings = { reducedMotion: null };

export function defaultFxSettings(): FxSettings {
  return { ...DEFAULT_SETTINGS };
}

/** 纯函数：用户偏好 + 系统媒体查询 → 是否减弱动效。 */
export function resolveReducedMotion(preference: boolean | null | undefined, systemPrefersReducedMotion: boolean): boolean {
  if (typeof preference === 'boolean') return preference;
  return systemPrefersReducedMotion;
}

/** 纯函数：按阈值判断是否低端机（缺省值不触发；仅在明确低配置/省流时降级）。 */
export function detectLowEnd(info: PerformanceEnvironmentInfo, thresholds: LowEndThresholds): boolean {
  if (thresholds.saveData && info.saveData === true) return true;
  if (typeof info.hardwareConcurrency === 'number' && info.hardwareConcurrency > 0 && info.hardwareConcurrency <= thresholds.maxHardwareConcurrency) {
    return true;
  }
  if (typeof info.deviceMemory === 'number' && info.deviceMemory > 0 && info.deviceMemory <= thresholds.maxDeviceMemory) {
    return true;
  }
  return false;
}

export function loadFxSettings(): FxSettings {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return defaultFxSettings();
    const raw = window.localStorage.getItem(FX_SETTINGS_KEY);
    if (!raw) return defaultFxSettings();
    const parsed = JSON.parse(raw) as { reducedMotion?: unknown };
    return { reducedMotion: typeof parsed.reducedMotion === 'boolean' ? parsed.reducedMotion : null };
  } catch {
    return defaultFxSettings();
  }
}

export function saveFxSettings(settings: FxSettings): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(FX_SETTINGS_KEY, JSON.stringify({ reducedMotion: settings.reducedMotion }));
    }
  } catch {
    // 存储不可用则仅本次会话生效。
  }
}

export function getSystemPrefersReducedMotion(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  } catch {
    // 忽略：无法读取媒体查询时按未开启处理。
  }
  return false;
}

export function readRuntimePerformanceEnvironment(): PerformanceEnvironmentInfo {
  if (typeof navigator === 'undefined') return {};
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };
  let prefersReducedMotion = false;
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  } catch {
    prefersReducedMotion = false;
  }
  return {
    prefersReducedMotion,
    hardwareConcurrency: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : undefined,
    deviceMemory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    saveData: nav.connection?.saveData === true,
  };
}

export interface EffectivePerformancePrefs {
  reducedMotion: boolean;
  lowEnd: boolean;
  systemPrefersReducedMotion: boolean;
  preference: boolean | null;
}

export function resolveEffectivePerformancePrefs(
  settings: FxSettings,
  environment: PerformanceEnvironmentInfo,
  thresholds: LowEndThresholds,
): EffectivePerformancePrefs {
  const systemPrefersReducedMotion = environment.prefersReducedMotion === true;
  return {
    reducedMotion: resolveReducedMotion(settings.reducedMotion, systemPrefersReducedMotion),
    lowEnd: detectLowEnd(environment, thresholds),
    systemPrefersReducedMotion,
    preference: settings.reducedMotion,
  };
}
