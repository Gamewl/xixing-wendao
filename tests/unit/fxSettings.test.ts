import { describe, expect, it } from 'vitest';
import animsConfig from '../../config/anims.json';
import {
  defaultFxSettings,
  detectLowEnd,
  resolveEffectivePerformancePrefs,
  resolveReducedMotion,
} from '../../src/services/fxSettings';

const thresholds = (animsConfig as { degrade: { lowEnd: { thresholds: { maxHardwareConcurrency: number; maxDeviceMemory: number; saveData: boolean } } } }).degrade.lowEnd.thresholds;

describe('打斗表现偏好与低端机检测', () => {
  it('减弱动效：显式设置优先于系统；未设置时跟随 prefers-reduced-motion', () => {
    expect(resolveReducedMotion(false, true)).toBe(false);
    expect(resolveReducedMotion(true, false)).toBe(true);
    expect(resolveReducedMotion(null, true)).toBe(true);
    expect(resolveReducedMotion(null, false)).toBe(false);
    expect(resolveReducedMotion(undefined, true)).toBe(true);
  });

  it('低端机：低核数/低内存/省流触发；正常配置与缺省值不误伤', () => {
    expect(detectLowEnd({ hardwareConcurrency: 2 }, thresholds)).toBe(true);
    expect(detectLowEnd({ deviceMemory: 1 }, thresholds)).toBe(true);
    expect(detectLowEnd({ saveData: true }, thresholds)).toBe(true);
    expect(detectLowEnd({ hardwareConcurrency: 8, deviceMemory: 8, saveData: false }, thresholds)).toBe(false);
    expect(detectLowEnd({}, thresholds)).toBe(false);
    expect(detectLowEnd({ hardwareConcurrency: 4, deviceMemory: 4 }, thresholds)).toBe(false);
  });

  it('有效配置解析：auto 跟随系统，显式减弱覆盖，低端机独立标记', () => {
    const autoReduced = resolveEffectivePerformancePrefs(defaultFxSettings(), { prefersReducedMotion: true }, thresholds);
    expect(autoReduced.reducedMotion).toBe(true);
    expect(autoReduced.lowEnd).toBe(false);
    expect(autoReduced.preference).toBeNull();

    const explicitFull = resolveEffectivePerformancePrefs({ reducedMotion: false }, { prefersReducedMotion: true }, thresholds);
    expect(explicitFull.reducedMotion).toBe(false);
    expect(explicitFull.systemPrefersReducedMotion).toBe(true);

    const lowEnd = resolveEffectivePerformancePrefs({ reducedMotion: false }, { hardwareConcurrency: 2, prefersReducedMotion: false }, thresholds);
    expect(lowEnd.reducedMotion).toBe(false);
    expect(lowEnd.lowEnd).toBe(true);
  });
});
