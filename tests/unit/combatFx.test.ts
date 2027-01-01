/**
 * combatFx 独立单测（node 环境；不加载 Phaser 运行时、不依赖 jsdom / 新依赖）。
 *
 * 覆盖：
 * - clampFxRect 与时长/数量/depth/字形/颜色/安全区/围盒等纯函数边界；
 * - 43 个 FxShape 的缺省参数、缺省计划与全量 spawn 冒烟（安全区、depth、清理、回调）；
 * - durationMs 覆盖（程序化 + asset 时间轴）、90–4000 钳制、reduced 80ms 优先、delay 固定；
 * - lowEnd count 上限、safeArea / radius / size / position / depth 钳制；
 * - glyph / asset / mirror / fallback 分支；
 * - 生命周期 timer / onComplete 只触发一次、shutdown 不回调、异常兜底、统计维护与 reset。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Phaser from 'phaser';
import { FX_SHAPES, type FxPreset, type FxShape } from '../../src/domain/rpg/presentationTypes';
import {
  DEFAULT_FX_SAFE_AREA,
  FX_DEFAULT_DEPTH,
  FX_MAX_DEPTH,
  FX_MAX_DURATION_MS,
  FX_MIN_DURATION_MS,
  FX_REDUCED_DURATION_MS,
  clampCombatFxDepth,
  clampFxRect,
  ensureCombatFxTextures,
  getCombatFxRuntimeStats,
  getCombatFxShapeDefaults,
  resetCombatFxRuntimeStats,
  resolveCombatFxCount,
  resolveCombatFxDuration,
  resolveCombatFxPlan,
  spawnCombatFx,
  type CombatFxRuntimeStats,
  type FxSpawnOptions,
} from '../../src/ui/combatFx';
import { createMockCombatFxScene, getMockObjectBounds, type MockCombatFxScene } from '../helpers/combatFxMock';

const EMPTY_STATS: CombatFxRuntimeStats = {
  runsStarted: 0,
  runsCompleted: 0,
  runsAborted: 0,
  activeRuns: 0,
  objectsCreated: 0,
  objectsDestroyed: 0,
  objectsActive: 0,
  peakObjects: 0,
  tweensCreated: 0,
  tweensActive: 0,
  lastRun: null,
};

const ASSET_KEY = 'fx-test-asset';
const PRESET_ASSET_KEY = 'fx-preset-asset';

function asScene(scene: MockCombatFxScene): Phaser.Scene {
  return scene as unknown as Phaser.Scene;
}

function spawn(
  scene: MockCombatFxScene,
  preset: FxPreset,
  x = 640,
  y = 360,
  options: FxSpawnOptions = {},
): void {
  spawnCombatFx(asScene(scene), preset, x, y, options);
}

function flashPreset(overrides: Partial<FxPreset> = {}): FxPreset {
  return { shape: 'flash', color: '#ffd76b', ...overrides };
}

function assetScene(): MockCombatFxScene {
  return createMockCombatFxScene({
    textures: {
      [ASSET_KEY]: { width: 200, height: 100 },
      [PRESET_ASSET_KEY]: { width: 120, height: 80 },
    },
  });
}

function silenceWarn(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(console, 'warn').mockImplementation(() => {});
}

/** 按 combatFx 既有公式推算 timer：delay + max(maxEnd, duration, 40) + 40。 */
function expectedTimerDelay(scene: MockCombatFxScene, delay: number, duration: number): number {
  const maxTweenEnd = scene.tweens.created.reduce((max, tween) => {
    const tweenDelay = Number(tween.config.delay ?? 0);
    const tweenDuration = Number(tween.config.duration ?? 0);
    return Math.max(max, tweenDelay + tweenDuration);
  }, 0);
  return Math.max(maxTweenEnd, delay + duration, delay + 40) + 40;
}

function expectAllCleaned(scene: MockCombatFxScene): void {
  expect(scene.events.listenerCount('shutdown')).toBe(0);
  expect(scene.events.listenerCount('destroy')).toBe(0);
  for (const obj of scene.objects) {
    expect(obj.active).toBe(false);
    expect(obj.destroyCalls).toBe(1);
  }
  for (const tween of scene.tweens.created) {
    expect(tween.stopped).toBe(true);
    expect(tween.removed).toBe(true);
  }
}

beforeEach(() => {
  resetCombatFxRuntimeStats();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 纯函数：clampFxRect / 时长 / 数量 / depth
// ---------------------------------------------------------------------------

describe('clampFxRect 与纯函数边界', () => {
  it('clampFxRect：超界先收缩到安全区，否则仅平移回安全区', () => {
    const safe = { x: 10, y: 20, width: 100, height: 50 };
    expect(clampFxRect({ x: 0, y: 0, width: 200, height: 100 }, safe)).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
    });
    expect(clampFxRect({ x: -50, y: 90, width: 30, height: 20 }, safe)).toEqual({
      x: 10,
      y: 50,
      width: 30,
      height: 20,
    });
    expect(clampFxRect({ x: 500, y: -500, width: 30, height: 20 }, safe)).toEqual({
      x: 80,
      y: 20,
      width: 30,
      height: 20,
    });
    expect(clampFxRect({ x: 30, y: 25, width: 30, height: 20 }, safe)).toEqual({
      x: 30,
      y: 25,
      width: 30,
      height: 20,
    });
  });

  it('clampFxRect：非法数值安全回退，非法安全区回退默认值', () => {
    expect(clampFxRect({ x: NaN, y: Infinity, width: NaN, height: -5 })).toEqual({
      x: DEFAULT_FX_SAFE_AREA.x + DEFAULT_FX_SAFE_AREA.width / 2,
      y: DEFAULT_FX_SAFE_AREA.y + DEFAULT_FX_SAFE_AREA.height / 2,
      width: 0,
      height: 0,
    });
    expect(clampFxRect({ x: 0, y: 0, width: 10, height: 10 }, { x: NaN, y: 10, width: NaN, height: 20 })).toEqual({
      x: 72,
      y: 10,
      width: 10,
      height: 10,
    });
  });

  it('resolveCombatFxDuration：不传 durationMs 时完全保持旧行为并钳制 90–4000', () => {
    expect(resolveCombatFxDuration({ duration: 300, fallbackDuration: 200 })).toEqual({
      rawDurationMs: 300,
      durationMs: 300,
      reduced: false,
      overridden: false,
    });
    expect(resolveCombatFxDuration({ duration: 10, fallbackDuration: 200 })).toEqual({
      rawDurationMs: FX_MIN_DURATION_MS,
      durationMs: FX_MIN_DURATION_MS,
      reduced: false,
      overridden: false,
    });
    expect(resolveCombatFxDuration({ duration: 99_999, fallbackDuration: 200 })).toEqual({
      rawDurationMs: FX_MAX_DURATION_MS,
      durationMs: FX_MAX_DURATION_MS,
      reduced: false,
      overridden: false,
    });
    expect(resolveCombatFxDuration({ duration: NaN, fallbackDuration: 420 }).durationMs).toBe(420);
    expect(resolveCombatFxDuration({ duration: 'bad' as unknown, fallbackDuration: 420 }).durationMs).toBe(420);
    expect(resolveCombatFxDuration({ duration: undefined, fallbackDuration: 50 }).rawDurationMs).toBe(90);
  });

  it('resolveCombatFxDuration：durationMs 覆盖并钳制，非法覆盖回退原时长', () => {
    expect(resolveCombatFxDuration({ duration: 300, fallbackDuration: 200, durationMs: 180 })).toEqual({
      rawDurationMs: 300,
      durationMs: 180,
      reduced: false,
      overridden: true,
    });
    expect(resolveCombatFxDuration({ duration: 300, fallbackDuration: 200, durationMs: 10 }).durationMs).toBe(90);
    expect(resolveCombatFxDuration({ duration: 300, fallbackDuration: 200, durationMs: 99_999 }).durationMs).toBe(4000);
    expect(resolveCombatFxDuration({ duration: 300, fallbackDuration: 200, durationMs: 0 }).durationMs).toBe(90);
    expect(resolveCombatFxDuration({ duration: 300, fallbackDuration: 200, durationMs: -5 }).durationMs).toBe(90);
    for (const invalid of [NaN, Infinity, -Infinity, '180', null, undefined]) {
      const result = resolveCombatFxDuration({ duration: 300, fallbackDuration: 200, durationMs: invalid });
      expect(result.durationMs).toBe(300);
      expect(result.overridden).toBe(false);
    }
  });

  it('resolveCombatFxDuration：reducedMotion 优先固定 80ms，忽略 durationMs，rawDurationMs 保留', () => {
    expect(
      resolveCombatFxDuration({ duration: 300, fallbackDuration: 200, durationMs: 240, reducedMotion: true }),
    ).toEqual({
      rawDurationMs: 300,
      durationMs: FX_REDUCED_DURATION_MS,
      reduced: true,
      overridden: false,
    });
    const forced = resolveCombatFxDuration({ duration: 300, fallbackDuration: 200, durationMs: 10, reducedMotion: true });
    expect(forced.durationMs).toBe(80);
    expect(forced.rawDurationMs).toBe(300);
    expect(resolveCombatFxDuration({ duration: 500, fallbackDuration: 200, durationMs: 180, reducedMotion: false }).durationMs).toBe(180);
  });

  it('resolveCombatFxCount：默认值、强度倍率与 1–24 钳制', () => {
    expect(resolveCombatFxCount({ count: 6, fallbackCount: 6 })).toBe(6);
    expect(resolveCombatFxCount({ fallbackCount: 7 })).toBe(7);
    expect(resolveCombatFxCount({ count: 0, fallbackCount: 6 })).toBe(1);
    expect(resolveCombatFxCount({ count: 99, fallbackCount: 6 })).toBe(18);
    expect(resolveCombatFxCount({ count: 8, fallbackCount: 8, intensity: 9 })).toBe(10);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9 })).toBe(22);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 0.01 })).toBe(16);
    expect(resolveCombatFxCount({ count: 1, fallbackCount: 1, intensity: 0.01 })).toBe(1);
    expect(resolveCombatFxCount({ count: NaN, fallbackCount: 6 })).toBe(6);
    expect(resolveCombatFxCount({ count: 5.6, fallbackCount: 6 })).toBe(6);
  });

  it('resolveCombatFxCount：lowEnd 上限为 min(maxParticles ?? 4, count)，maxParticles 单独生效', () => {
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, lowEnd: true })).toBe(4);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, lowEnd: true, maxParticles: 2 })).toBe(2);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, lowEnd: true, maxParticles: 7 })).toBe(7);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, lowEnd: true, maxParticles: 0 })).toBe(0);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, lowEnd: true, maxParticles: -3 })).toBe(0);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, lowEnd: false, maxParticles: 2 })).toBe(2);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, maxParticles: 2.9 })).toBe(2);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, maxParticles: NaN })).toBe(22);
    expect(resolveCombatFxCount({ count: 18, fallbackCount: 8, intensity: 9, maxParticles: '3' })).toBe(22);
  });

  it('clampCombatFxDepth：默认 320、四舍五入、0–360 钳制与非法回退', () => {
    expect(clampCombatFxDepth(undefined)).toBe(FX_DEFAULT_DEPTH);
    expect(clampCombatFxDepth(NaN)).toBe(320);
    expect(clampCombatFxDepth('300' as unknown)).toBe(320);
    expect(clampCombatFxDepth(-50)).toBe(0);
    expect(clampCombatFxDepth(-0.4)).toBe(0);
    expect(clampCombatFxDepth(999)).toBe(FX_MAX_DEPTH);
    expect(clampCombatFxDepth(300.6)).toBe(301);
    expect(clampCombatFxDepth(300.4)).toBe(300);
    expect(clampCombatFxDepth(360)).toBe(360);
    expect(clampCombatFxDepth(80, 320)).toBe(80);
  });
});

// ---------------------------------------------------------------------------
// 43 shapes：缺省参数、缺省计划
// ---------------------------------------------------------------------------

describe('43 个 FxShape 的缺省参数与计划解析', () => {
  it('43 个 shape 的缺省参数完整且合法', () => {
    expect(FX_SHAPES).toHaveLength(43);
    for (const shape of FX_SHAPES) {
      const d = getCombatFxShapeDefaults(shape);
      expect(Number.isFinite(d.size) && d.size > 0).toBe(true);
      expect(Number.isFinite(d.radius) && d.radius > 0).toBe(true);
      expect(Number.isInteger(d.count) && d.count >= 1 && d.count <= 18).toBe(true);
      expect(d.duration).toBeGreaterThanOrEqual(FX_MIN_DURATION_MS);
      expect(d.duration).toBeLessThanOrEqual(FX_MAX_DURATION_MS);
      expect(d.extX).toBeGreaterThan(0);
      expect(d.extY).toBeGreaterThan(0);
      expect(['ADD', 'SCREEN', 'NORMAL']).toContain(d.blend);
      expect(Number.isInteger(d.color)).toBe(true);
      expect(d.color).toBeGreaterThanOrEqual(0);
      expect(d.color).toBeLessThanOrEqual(0xffffff);
      if (shape === 'sigil' || shape === 'seal-ring') {
        expect(typeof d.glyph).toBe('string');
        expect((d.glyph ?? '').length).toBeGreaterThan(0);
      } else {
        expect(d.glyph).toBeNull();
      }
    }
    expect(getCombatFxShapeDefaults('not-a-shape' as FxShape)).toEqual(getCombatFxShapeDefaults('impact-star'));
    expect(getCombatFxShapeDefaults('toString' as FxShape)).toEqual(getCombatFxShapeDefaults('impact-star'));
  });

  it('43 个 shape 的缺省计划均合法、有限且包围盒/中心在默认安全区内', () => {
    for (const shape of FX_SHAPES) {
      const d = getCombatFxShapeDefaults(shape);
      const plan = resolveCombatFxPlan({ shape }, 640, 360);
      expect(plan.shape).toBe(shape);
      expect(plan.defaults).toEqual(d);
      expect(plan.safe).toEqual(DEFAULT_FX_SAFE_AREA);
      expect(plan.skipReason).toBeNull();
      expect(plan.reduced).toBe(false);
      expect(plan.reducedFlash).toBeNull();
      expect(plan.facing).toBe(1);
      expect(plan.lowEnd).toBe(false);
      expect(plan.intensity).toBe(1);
      expect(plan.maxParticles).toBeNull();
      expect(plan.sizeMul).toBe(1);
      expect(plan.baseSize).toBe(d.size);
      expect(plan.sizeScale).toBe(1);
      expect(plan.count).toBe(d.count);
      expect(plan.delayMs).toBe(0);
      expect(plan.rawDurationMs).toBe(d.duration);
      expect(plan.durationMs).toBe(d.duration);
      expect(plan.depth).toBe(320);
      expect(plan.blend).toBe(d.blend === 'ADD' ? 1 : d.blend === 'SCREEN' ? 3 : 0);
      expect(plan.c1).toBe(d.color);
      expect(Number.isInteger(plan.c2)).toBe(true);
      expect(Number.isInteger(plan.c3)).toBe(true);
      expect(plan.direction).toBeNull();
      expect(plan.glyph).toBe(d.glyph ?? '');
      expect(plan.radius).toBeCloseTo(d.radius, 6);
      expect(plan.halfWidth).toBeCloseTo(d.radius * d.extX, 6);
      expect(plan.halfHeight).toBeCloseTo(d.radius * d.extY, 6);
      expect(plan.halfWidth).toBeLessThanOrEqual(DEFAULT_FX_SAFE_AREA.width / 2 + 1e-6);
      expect(plan.halfHeight).toBeLessThanOrEqual(DEFAULT_FX_SAFE_AREA.height / 2 + 1e-6);
      expect(plan.anchorX).toBe(640);
      expect(plan.anchorY).toBe(360);
      expect(plan.centerX).toBe(640);
      expect(plan.centerY).toBe(360);
      for (const key of [
        'halfWidth',
        'halfHeight',
        'centerX',
        'centerY',
        'anchorX',
        'anchorY',
        'sizeScale',
        'radius',
      ] as const) {
        expect(Number.isFinite(plan[key])).toBe(true);
      }
    }
  });

  it('未知/非法 shape 与空 preset 回退 impact-star（计划与 spawn 均不抛错）', () => {
    expect(resolveCombatFxPlan({ shape: 'not-a-shape' as FxShape, color: '#ffd76b' }, 640, 360).shape).toBe('impact-star');
    expect(resolveCombatFxPlan(null, 640, 360).shape).toBe('impact-star');
    expect(resolveCombatFxPlan(undefined, 640, 360).shape).toBe('impact-star');

    const scene = createMockCombatFxScene();
    let calls = 0;
    spawn(scene, { shape: 'nope' as FxShape, color: '#ffd76b' }, 640, 360, {
      onComplete: () => {
        calls += 1;
      },
    });
    expect(getCombatFxRuntimeStats().lastRun?.shape).toBe('impact-star');
    expect(getCombatFxRuntimeStats().activeRuns).toBe(1);
    scene.fireTimers();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);

    resetCombatFxRuntimeStats();
    scene.resetRecords();
    calls = 0;
    expect(() =>
      spawnCombatFx(asScene(scene), null as unknown as FxPreset, 640, 360, {
        onComplete: () => {
          calls += 1;
        },
      }),
    ).not.toThrow();
    expect(getCombatFxRuntimeStats().lastRun?.shape).toBe('impact-star');
    scene.fireTimers();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);
  });

  it('安全区解析：非法值回退默认；过小安全区跳过且只延迟回调、不产生运行', () => {
    const invalid = resolveCombatFxPlan({ shape: 'flash' }, 640, 360, {
      safeArea: { x: NaN, y: '10' as unknown as number, width: -20, height: Infinity },
    });
    expect(invalid.safe).toEqual({ x: 72, y: 132, width: 0, height: 472 });
    expect(invalid.skipReason).toBe('safe-area');
    expect(invalid.reducedFlash).toBeNull();

    const edge = resolveCombatFxPlan({ shape: 'flash' }, 100, 100, {
      safeArea: { x: 0, y: 0, width: 16, height: 16 },
    });
    expect(edge.skipReason).toBeNull();
    expect(edge.halfWidth).toBeGreaterThan(0.5);
    expect(edge.halfHeight).toBeGreaterThan(0.5);

    const scene = createMockCombatFxScene();
    let calls = 0;
    spawn(scene, flashPreset(), 640, 360, {
      safeArea: { x: 0, y: 0, width: 15, height: 100 },
      onComplete: () => {
        calls += 1;
      },
    });
    expect(scene.objects).toHaveLength(0);
    expect(scene.tweens.created).toHaveLength(0);
    expect(scene.time.created).toHaveLength(1);
    expect(scene.time.created[0]?.delay).toBe(0);
    expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);
    expect(calls).toBe(0);
    scene.fireTimers();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);

    scene.resetRecords();
    spawn(scene, flashPreset(), 640, 360, { safeArea: { x: 0, y: 0, width: 0, height: 0 } });
    expect(scene.time.created).toHaveLength(0);
    expect(scene.objects).toHaveLength(0);
    expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);
  });

  it('计划钳制：safeArea/radius/size/位置/强度/count/delay/duration/depth 的上下界', () => {
    const safe = { x: 100, y: 100, width: 300, height: 160 };
    const plan = resolveCombatFxPlan(
      { shape: 'impact-star', color: '#ff0000', radius: 99_999, size: -100, count: 99, delay: 9_999, duration: 50 },
      9_999,
      -9_999,
      { safeArea: safe, lowEnd: true, maxParticles: 7, intensity: 9, depth: 999, facing: -1 },
    );
    expect(plan.skipReason).toBeNull();
    expect(plan.intensity).toBe(2);
    expect(plan.maxParticles).toBe(7);
    expect(plan.sizeMul).toBeCloseTo(1.18, 10);
    expect(plan.baseSize).toBe(16);
    expect(plan.sizeScale).toBeCloseTo((16 * 1.18) / 92, 6);
    expect(plan.sizeScale).toBeGreaterThanOrEqual(0.2);
    expect(plan.sizeScale).toBeLessThanOrEqual(1.6);
    expect(plan.radius).toBeGreaterThan(0);
    expect(plan.halfWidth).toBeCloseTo(plan.radius * 1.12 * Math.max(1, plan.sizeScale), 6);
    expect(plan.halfHeight).toBeCloseTo(plan.radius * 1.12 * Math.max(1, plan.sizeScale), 6);
    expect(plan.halfWidth).toBeLessThanOrEqual(safe.width / 2 + 1e-6);
    expect(plan.halfHeight).toBeLessThanOrEqual(safe.height / 2 + 1e-6);
    expect(plan.centerX).toBeCloseTo(safe.x + safe.width - plan.halfWidth, 5);
    expect(plan.centerY).toBeCloseTo(safe.y + plan.halfHeight, 5);
    expect(plan.centerX).toBeGreaterThanOrEqual(safe.x);
    expect(plan.centerX).toBeLessThanOrEqual(safe.x + safe.width);
    expect(plan.centerY).toBeGreaterThanOrEqual(safe.y);
    expect(plan.centerY).toBeLessThanOrEqual(safe.y + safe.height);
    expect(plan.count).toBe(7);
    expect(plan.delayMs).toBe(1200);
    expect(plan.rawDurationMs).toBe(90);
    expect(plan.durationMs).toBe(90);
    expect(plan.depth).toBe(360);
    expect(plan.facing).toBe(-1);
    expect(plan.c1).toBe(0xff0000);
    expect(plan.c2).toBe(0xff9e9e);
    expect(plan.c3).toBe(0xffdbdb);
    expect(plan.blend).toBe(1);
    expect(plan.direction).toBeNull();
    expect(plan.reducedFlash).toBeNull();

    const big = resolveCombatFxPlan(
      { shape: 'impact-star', size: 99_999, radius: 0, count: -5 },
      NaN,
      NaN,
      { intensity: 99, maxParticles: 100, safeArea: { x: 0, y: 0, width: 1200, height: 700 }, depth: -50 },
    );
    expect(big.baseSize).toBe(240);
    expect(big.sizeMul).toBe(1.18);
    expect(big.sizeScale).toBe(1.6);
    expect(big.radius).toBe(24);
    expect(big.count).toBe(1);
    expect(big.maxParticles).toBe(100);
    expect(big.depth).toBe(0);
    expect(big.anchorX).toBe(600);
    expect(big.anchorY).toBe(350);
    expect(big.centerX).toBe(600);
    expect(big.centerY).toBe(350);

    const centered = resolveCombatFxPlan({ shape: 'impact-star' }, NaN, NaN);
    expect(centered.anchorX).toBe(640);
    expect(centered.anchorY).toBe(368);
    expect(centered.centerX).toBe(640);
    expect(centered.centerY).toBe(368);
  });

  it('字形/颜色/方向/混合模式/朝向解析保持旧语义', () => {
    expect(resolveCombatFxPlan({ shape: 'sigil' }, 640, 360).glyph).toBe('法');
    expect(resolveCombatFxPlan({ shape: 'seal-ring' }, 640, 360).glyph).toBe('封');
    expect(resolveCombatFxPlan({ shape: 'sigil', glyph: ' 镇 邪 ' }, 640, 360).glyph).toBe('镇邪');
    expect(resolveCombatFxPlan({ shape: 'sigil', glyph: '   ' }, 640, 360).glyph).toBe('法');
    expect(resolveCombatFxPlan({ shape: 'impact-star', glyph: ' 镇 邪 ' }, 640, 360).glyph).toBe('镇邪');
    expect(resolveCombatFxPlan({ shape: 'impact-star' }, 640, 360).glyph).toBe('');
    expect(resolveCombatFxPlan({ shape: 'sigil', glyph: 'abc' }, 640, 360).glyph).toBe('ab');

    const red = resolveCombatFxPlan({ shape: 'flash', color: '#ff0000' }, 640, 360);
    expect(red.c1).toBe(0xff0000);
    expect(red.c2).toBe(0xff9e9e);
    expect(red.c3).toBe(0xffdbdb);
    const custom = resolveCombatFxPlan(
      { shape: 'flash', color: '#abc', color2: '0x123456', color3: '#00ff00' },
      640,
      360,
    );
    expect(custom.c1).toBe(0xaabbcc);
    expect(custom.c2).toBe(0x123456);
    expect(custom.c3).toBe(0x00ff00);
    const bad = resolveCombatFxPlan(
      { shape: 'flame', color: 'nope', color2: '#12', color3: 'bad' },
      640,
      360,
    );
    expect(bad.c1).toBe(0xff8a4a);
    expect(bad.c2).toBe(0xffd3ba);
    expect(bad.c3).toBe(0xffefe6);
    expect(resolveCombatFxPlan({ shape: 'flash', color: 0x123456 as unknown as string }, 640, 360).c1).toBe(0x123456);

    expect(resolveCombatFxPlan({ shape: 'flash' }, 640, 360).blend).toBe(1);
    expect(resolveCombatFxPlan({ shape: 'flash', blend: 'SCREEN' }, 640, 360).blend).toBe(3);
    expect(resolveCombatFxPlan({ shape: 'flash', blend: 'NORMAL' }, 640, 360).blend).toBe(0);
    expect(resolveCombatFxPlan({ shape: 'dark-mist' }, 640, 360).blend).toBe(3);
    expect(resolveCombatFxPlan({ shape: 'dark-mist', blend: 'ADD' }, 640, 360).blend).toBe(1);
    expect(resolveCombatFxPlan({ shape: 'flash', blend: 'BOGUS' as unknown as FxPreset['blend'] }, 640, 360).blend).toBe(1);

    expect(resolveCombatFxPlan({ shape: 'flash', direction: 'up' }, 640, 360).direction).toBe('up');
    expect(resolveCombatFxPlan({ shape: 'flash', direction: 'forward' }, 640, 360).direction).toBe('forward');
    expect(resolveCombatFxPlan({ shape: 'flash', direction: 'diagonal' as unknown as FxPreset['direction'] }, 640, 360).direction).toBeNull();

    expect(resolveCombatFxPlan({ shape: 'flash' }, 640, 360, { facing: -1 }).facing).toBe(-1);
    expect(resolveCombatFxPlan({ shape: 'flash' }, 640, 360, { facing: 1 }).facing).toBe(1);
    expect(resolveCombatFxPlan({ shape: 'flash' }, 640, 360, { facing: 0 as unknown as 1 | -1 }).facing).toBe(1);
    expect(
      resolveCombatFxPlan({ shape: 'flash' }, 640, 360, { facing: 2 as unknown as 1 | -1 }).facing,
    ).toBe(1);
  });

  it('reducedMotion 计划：固定 80ms、flash 半径/位置钳制，非 reduced 无 flash', () => {
    const reduced = resolveCombatFxPlan(
      { shape: 'sigil', duration: 500, glyph: '封', count: 8, delay: 90 },
      9_999,
      -9_999,
      { reducedMotion: true, durationMs: 240, lowEnd: true, depth: 300 },
    );
    expect(reduced.reduced).toBe(true);
    expect(reduced.durationMs).toBe(80);
    expect(reduced.durationMs).toBe(FX_REDUCED_DURATION_MS);
    expect(reduced.rawDurationMs).toBe(500);
    expect(reduced.reducedFlash).toEqual({
      cx: DEFAULT_FX_SAFE_AREA.x + DEFAULT_FX_SAFE_AREA.width - 96,
      cy: DEFAULT_FX_SAFE_AREA.y + 96,
      radius: 96,
    });
    expect(reduced.glyph).toBe('封');
    expect(reduced.count).toBe(4);
    expect(reduced.delayMs).toBe(90);
    expect(reduced.depth).toBe(300);

    const small = resolveCombatFxPlan(
      { shape: 'flash' },
      9_999,
      -9_999,
      { reducedMotion: true, safeArea: { x: 0, y: 0, width: 100, height: 80 } },
    );
    expect(small.reducedFlash).toEqual({ cx: 60, cy: 40, radius: 40 });

    const normal = resolveCombatFxPlan({ shape: 'sigil', duration: 500, delay: 90 }, 640, 360, { durationMs: 240 });
    expect(normal.reduced).toBe(false);
    expect(normal.durationMs).toBe(240);
    expect(normal.rawDurationMs).toBe(500);
    expect(normal.reducedFlash).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// spawn：reduced / 程序化 / asset / glyph / mirror
// ---------------------------------------------------------------------------

describe('spawnCombatFx：reducedMotion 路径', () => {
  it('只创建一张白色 burst，优先于 asset/glyph/durationMs，80ms 短闪且 delay 固定', () => {
    const scene = assetScene();
    let calls = 0;
    spawn(
      scene,
      { shape: 'sigil', color: '#ffd76b', glyph: '封', count: 8, duration: 500, delay: 120 },
      9_999,
      -9_999,
      {
        reducedMotion: true,
        durationMs: 240,
        lowEnd: true,
        assetKey: ASSET_KEY,
        mirrorAssetX: true,
        onComplete: () => {
          calls += 1;
        },
      },
    );
    const stats = getCombatFxRuntimeStats();
    expect(scene.objects).toHaveLength(1);
    expect(scene.add.images).toHaveLength(1);
    expect(scene.add.texts).toHaveLength(0);
    const image = scene.add.images[0];
    expect(image.textureKey).toBe('cfx-burst');
    expect(image.tint).toBe(0xffffff);
    expect(image.blendMode).toBe(3);
    expect(image.depth).toBe(320);
    expect(image.x).toBe(DEFAULT_FX_SAFE_AREA.x + DEFAULT_FX_SAFE_AREA.width - 96);
    expect(image.y).toBe(DEFAULT_FX_SAFE_AREA.y + 96);
    expect(scene.tweens.created).toHaveLength(1);
    expect(scene.tweens.created[0].config.delay).toBe(120);
    expect(scene.tweens.created[0].config.duration).toBe(80);
    expect(scene.time.created).toHaveLength(1);
    expect(scene.time.created[0]?.delay).toBe(120 + 80 + 40);
    expect(stats).toEqual({
      ...EMPTY_STATS,
      runsStarted: 1,
      activeRuns: 1,
      objectsCreated: 1,
      objectsActive: 1,
      peakObjects: 1,
      tweensCreated: 1,
      tweensActive: 1,
      lastRun: { shape: 'sigil', asset: null, count: 0, lowEnd: true, durationMs: 80, objects: 1 },
    });
    expect(calls).toBe(0);
    scene.fireTimers();
    expect(calls).toBe(1);
    const done = getCombatFxRuntimeStats();
    expect(done.runsCompleted).toBe(1);
    expect(done.runsAborted).toBe(0);
    expect(done.activeRuns).toBe(0);
    expect(done.objectsDestroyed).toBe(1);
    expect(done.objectsActive).toBe(0);
    expect(done.tweensActive).toBe(0);
    expect(done.lastRun?.durationMs).toBe(80);
    expectAllCleaned(scene);
  });

  it('reduced 构图抛错时回滚为 aborted、cleanup 并只回调一次', () => {
    const warn = silenceWarn();
    const scene = createMockCombatFxScene({ behavior: { failImageAt: 1 } });
    let calls = 0;
    expect(() =>
      spawn(scene, { shape: 'sigil', color: '#ffd76b', glyph: '封', duration: 500 }, 640, 360, {
        reducedMotion: true,
        durationMs: 240,
        onComplete: () => {
          calls += 1;
        },
      }),
    ).not.toThrow();
    expect(calls).toBe(1);
    expect(scene.objects).toHaveLength(0);
    expect(scene.time.created).toHaveLength(0);
    const stats = getCombatFxRuntimeStats();
    expect(stats.runsStarted).toBe(1);
    expect(stats.runsCompleted).toBe(0);
    expect(stats.runsAborted).toBe(1);
    expect(stats.activeRuns).toBe(0);
    expect(stats.objectsActive).toBe(0);
    expect(stats.tweensActive).toBe(0);
    expect(stats.lastRun).toEqual({ shape: 'sigil', asset: null, count: 0, lowEnd: false, durationMs: 80, objects: 0 });
    expect(warn).toHaveBeenCalledWith('[combatFx] 特效生成异常，已安全退出', expect.any(Error));
  });
});

describe('spawnCombatFx：durationMs 覆盖与时间轴', () => {
  it('程序化路径：durationMs 覆盖 T()/timer，delay 保持固定，不修改 preset', () => {
    const sceneA = createMockCombatFxScene();
    const presetA = flashPreset({ duration: 300, delay: 50 });
    let callsA = 0;
    spawn(sceneA, presetA, 640, 360, {
      durationMs: 160,
      onComplete: () => {
        callsA += 1;
      },
    });
    expect(getCombatFxRuntimeStats().lastRun?.durationMs).toBe(160);
    expect(sceneA.time.created[0]?.delay).toBe(160 + 50 + 40);
    expect(sceneA.time.created[0]?.delay).toBe(expectedTimerDelay(sceneA, 50, 160));
    expect(sceneA.tweens.created[0].config.delay).toBe(50);
    expect(sceneA.tweens.created[0].config.duration).toBe(26);
    expect(presetA.duration).toBe(300);
    expect(sceneA.fireTimers()).toBe(1);
    expect(callsA).toBe(1);

    const sceneB = createMockCombatFxScene();
    let callsB = 0;
    spawn(sceneB, flashPreset({ duration: 300, delay: 50 }), 640, 360, {
      onComplete: () => {
        callsB += 1;
      },
    });
    expect(getCombatFxRuntimeStats().lastRun?.durationMs).toBe(300);
    expect(sceneB.time.created[0]?.delay).toBe(300 + 50 + 40);
    expect(sceneB.time.created[0]?.delay).toBe(expectedTimerDelay(sceneB, 50, 300));
    expect(sceneB.tweens.created[0].config.delay).toBe(50);
    expect(sceneB.tweens.created[0].config.duration).toBe(48);
    sceneB.fireTimers();
    expect(callsB).toBe(1);
  });

  it('durationMs 在 spawn 中按 [90, 4000] 钳制；非法值回退旧行为', () => {
    const scene = assetScene();
    const runWith = (durationMs: number | undefined): number => {
      resetCombatFxRuntimeStats();
      scene.resetRecords();
      spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, { assetKey: ASSET_KEY, durationMs });
      const timer = scene.time.created[0];
      expect(timer).toBeDefined();
      scene.fireTimers();
      return getCombatFxRuntimeStats().lastRun?.durationMs ?? -1;
    };

    expect(runWith(10)).toBe(90);
    expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);
    expect(scene.time.created[0]?.delay).toBe(90 + 40);

    expect(runWith(99_999)).toBe(4000);
    expect(scene.time.created[0]?.delay).toBe(4000 + 40);
    expect(scene.tweens.created[2].config.delay).toBe(Math.round(4000 * 0.58));
    expect(scene.tweens.created[2].config.duration).toBe(Math.round(4000 * 0.42));

    expect(runWith(NaN)).toBe(300);
    expect(scene.time.created[0]?.delay).toBe(340);
    expect(scene.tweens.created[2].config.delay).toBe(174);
    expect(scene.tweens.created[2].config.duration).toBe(126);

    expect(runWith(undefined)).toBe(300);
    expect(scene.time.created[0]?.delay).toBe(340);
  });

  it('durationMs 视为已缩放好的最终时长：lowEnd 下不再二次缩放，delay 仍固定', () => {
    const scene = createMockCombatFxScene();
    let calls = 0;
    spawn(scene, flashPreset({ duration: 200, delay: 70 }), 640, 360, {
      lowEnd: true,
      durationMs: 180,
      onComplete: () => {
        calls += 1;
      },
    });
    expect(getCombatFxRuntimeStats().lastRun).toEqual({
      shape: 'flash',
      asset: null,
      count: 4,
      lowEnd: true,
      durationMs: 180,
      objects: scene.objects.length,
    });
    // 若执行器再次乘 lowEnd.durationScale(0.9) 会变成 162；这里必须是调用方传入的 180。
    expect(scene.tweens.created[0].config.delay).toBe(70);
    expect(scene.tweens.created[0].config.duration).toBe(29);
    expect(scene.time.created[0]?.delay).toBe(70 + 180 + 40);
    expect(scene.time.created[0]?.delay).toBe(expectedTimerDelay(scene, 70, 180));
    scene.fireTimers();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);
    expectAllCleaned(scene);
  });

  it('asset 路径：覆盖后的 duration 贯穿 run.at()/淡入淡出与 timer，delay 不缩放', () => {
    const scene = assetScene();
    let calls = 0;
    spawn(
      scene,
      { shape: 'impact-star', color: '#ffd76b', duration: 300, delay: 250 },
      640,
      360,
      {
        assetKey: ASSET_KEY,
        durationMs: 180,
        onComplete: () => {
          calls += 1;
        },
      },
    );
    expect(scene.objects).toHaveLength(1);
    expect(scene.add.images).toHaveLength(1);
    expect(scene.add.texts).toHaveLength(0);
    const image = scene.add.images[0];
    expect(image.textureKey).toBe(ASSET_KEY);
    expect(image.x).toBe(640);
    expect(image.y).toBe(360);
    expect(image.baseWidth).toBe(184);
    expect(image.baseHeight).toBe(92);
    expect(image.tint).toBe(0xffffff);
    expect(image.blendMode).toBe(0);
    expect(image.flipX).toBe(false);
    expect(image.depth).toBe(320);
    expect(scene.tweens.created.map((tween) => [tween.config.delay, tween.config.duration])).toEqual([
      [250, 50],
      [250, 40],
      [354, 76],
    ]);
    expect(scene.time.created).toHaveLength(1);
    expect(scene.time.created[0]?.delay).toBe(470);
    expect(scene.time.created[0]?.delay).toBe(expectedTimerDelay(scene, 250, 180));
    expect(getCombatFxRuntimeStats()).toEqual({
      ...EMPTY_STATS,
      runsStarted: 1,
      activeRuns: 1,
      objectsCreated: 1,
      objectsActive: 1,
      peakObjects: 1,
      tweensCreated: 3,
      tweensActive: 3,
      lastRun: { shape: 'impact-star', asset: ASSET_KEY, count: 0, lowEnd: false, durationMs: 180, objects: 1 },
    });
    expect(calls).toBe(0);
    scene.fireTimers();
    expect(calls).toBe(1);
    const done = getCombatFxRuntimeStats();
    expect(done.runsCompleted).toBe(1);
    expect(done.activeRuns).toBe(0);
    expect(done.objectsDestroyed).toBe(1);
    expect(done.objectsActive).toBe(0);
    expect(done.tweensActive).toBe(0);
    expectAllCleaned(scene);
  });
});

describe('spawnCombatFx：asset / glyph / mirror 分支', () => {
  it('asset 选择：显式 assetKey 优先，preset.asset 兜底，显式缺失回退程序化', () => {
    const scene = assetScene();

    spawn(scene, { shape: 'impact-star', color: '#ffd76b', asset: PRESET_ASSET_KEY, duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
    });
    expect(scene.add.images).toHaveLength(1);
    expect(scene.add.images[0].textureKey).toBe(ASSET_KEY);
    expect(getCombatFxRuntimeStats().lastRun?.asset).toBe(ASSET_KEY);
    scene.fireTimers();

    resetCombatFxRuntimeStats();
    scene.resetRecords();
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', asset: PRESET_ASSET_KEY, duration: 300 }, 640, 360);
    expect(scene.add.images).toHaveLength(1);
    expect(scene.add.images[0].textureKey).toBe(PRESET_ASSET_KEY);
    expect(getCombatFxRuntimeStats().lastRun?.asset).toBe(PRESET_ASSET_KEY);
    scene.fireTimers();

    resetCombatFxRuntimeStats();
    scene.resetRecords();
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', asset: PRESET_ASSET_KEY, count: 4, duration: 300 }, 640, 360, {
      assetKey: 'missing-asset-key',
    });
    expect(scene.add.texts).toHaveLength(0);
    expect(scene.add.images.length).toBeGreaterThan(0);
    expect(scene.add.images.every((image) => image.textureKey.startsWith('cfx-'))).toBe(true);
    const stats = getCombatFxRuntimeStats();
    expect(stats.lastRun).toMatchObject({ shape: 'impact-star', asset: null, count: 4, durationMs: 300 });
    expect(stats.activeRuns).toBe(1);
    scene.fireTimers();
    expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);
  });

  it('asset mirror：mirrorAssetX 仅翻转素材图；程序化仍按 facing 镜像且不设置 flipX', () => {
    const mirroredScene = assetScene();
    spawn(mirroredScene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      mirrorAssetX: true,
      facing: -1,
    });
    expect(mirroredScene.add.images[0].flipX).toBe(true);
    mirroredScene.fireTimers();

    const plainScene = assetScene();
    spawn(plainScene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      facing: -1,
    });
    expect(plainScene.add.images[0].flipX).toBe(false);
    plainScene.fireTimers();

    const rightScene = createMockCombatFxScene();
    spawn(rightScene, { shape: 'slash-arc', color: '#ffd76b', duration: 300 }, 640, 360, { facing: 1 });
    const rightFirst = rightScene.add.images[0];
    expect(rightFirst.flipX).toBe(false);
    expect(rightFirst.angle).toBe(-58);
    rightScene.fireTimers();

    const leftScene = createMockCombatFxScene();
    spawn(leftScene, { shape: 'slash-arc', color: '#ffd76b', duration: 300 }, 640, 360, { facing: -1 });
    const leftFirst = leftScene.add.images[0];
    expect(leftFirst.flipX).toBe(false);
    expect(leftFirst.angle).toBe(238);
    expect(rightFirst.x + leftFirst.x).toBeCloseTo(2 * 640, 6);
    expect(leftScene.add.images.every((image) => image.flipX === false)).toBe(true);
    leftScene.fireTimers();

    const proceduralMirrorScene = createMockCombatFxScene();
    spawn(proceduralMirrorScene, { shape: 'slash-arc', color: '#ffd76b', duration: 300 }, 640, 360, {
      facing: -1,
      mirrorAssetX: true,
    });
    expect(proceduralMirrorScene.add.images[0].x).toBeCloseTo(leftFirst.x, 6);
    expect(proceduralMirrorScene.add.images.every((image) => image.flipX === false)).toBe(true);
    proceduralMirrorScene.fireTimers();
  });

  it('glyph 分支：程序化 sigil 走文字兜底，字形规范化且不创建 glyph 纹理', () => {
    const scene = createMockCombatFxScene();
    let calls = 0;
    const plan = resolveCombatFxPlan({ shape: 'sigil', glyph: ' 镇 邪 ' }, 640, 360);
    spawn(scene, { shape: 'sigil', color: '#ffd76b', glyph: ' 镇 邪 ', duration: 300 }, 640, 360, {
      onComplete: () => {
        calls += 1;
      },
    });
    expect(scene.add.texts).toHaveLength(1);
    const text = scene.add.texts[0];
    expect(text.text).toBe('镇邪');
    expect(text.kind).toBe('text');
    expect(text.x).toBe(640);
    expect(text.y).toBeCloseTo(360 + 0.02 * plan.radius, 6);
    expect(text.depth).toBeGreaterThanOrEqual(300);
    expect(text.depth).toBeLessThanOrEqual(360);
    expect(scene.add.images.length).toBeGreaterThan(0);
    expect(scene.add.images.every((image) => image.textureKey.startsWith('cfx-'))).toBe(true);
    expect(scene.textures.createdKeys.some((key) => key.startsWith('cfx-glyph-'))).toBe(false);
    const stats = getCombatFxRuntimeStats();
    expect(stats.objectsCreated).toBe(scene.add.images.length + 1);
    expect(stats.lastRun).toMatchObject({
      shape: 'sigil',
      asset: null,
      count: getCombatFxShapeDefaults('sigil').count,
      lowEnd: false,
      durationMs: 300,
      objects: scene.objects.length,
    });
    expect(calls).toBe(0);
    scene.fireTimers();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats().objectsActive).toBe(0);
    expect(getCombatFxRuntimeStats().tweensActive).toBe(0);
    expect(text.destroyCalls).toBe(1);
    expectAllCleaned(scene);
  });

  it('asset + glyph：素材图叠加文字兜底，默认字仍为 sigil 的“法”，两者都被清理', () => {
    const scene = assetScene();
    let calls = 0;
    spawn(scene, { shape: 'sigil', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        calls += 1;
      },
    });
    expect(scene.add.images).toHaveLength(1);
    expect(scene.add.images[0].textureKey).toBe(ASSET_KEY);
    expect(scene.add.texts).toHaveLength(1);
    const text = scene.add.texts[0];
    expect(text.text).toBe('法');
    expect(text.x).toBe(640);
    expect(text.y).toBe(360);
    expect(scene.add.images[0].depth).toBe(320);
    expect(text.depth).toBe(321);
    const stats = getCombatFxRuntimeStats();
    expect(stats.objectsCreated).toBe(2);
    expect(stats.objectsActive).toBe(2);
    expect(stats.lastRun).toEqual({
      shape: 'sigil',
      asset: ASSET_KEY,
      count: 0,
      lowEnd: false,
      durationMs: 300,
      objects: 2,
    });
    scene.fireTimers();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats().objectsDestroyed).toBe(2);
    expect(getCombatFxRuntimeStats().objectsActive).toBe(0);
    expect(scene.add.images[0].destroyCalls).toBe(1);
    expect(text.destroyCalls).toBe(1);
    expectAllCleaned(scene);
  });

  it('低端机 count 在 spawn 的 lastRun 中体现，maxParticles=0 不崩溃', () => {
    const scene = createMockCombatFxScene();
    const runWith = (count: number, options: FxSpawnOptions): number => {
      resetCombatFxRuntimeStats();
      scene.resetRecords();
      spawn(scene, flashPreset({ count, duration: 200 }), 640, 360, options);
      const observed = getCombatFxRuntimeStats().lastRun?.count ?? -1;
      expect(scene.time.created).toHaveLength(1);
      scene.fireTimers();
      expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);
      return observed;
    };
    expect(runWith(18, { lowEnd: true })).toBe(4);
    expect(runWith(18, { lowEnd: true, maxParticles: 2 })).toBe(2);
    expect(runWith(18, { lowEnd: true, maxParticles: 7 })).toBe(7);
    expect(runWith(18, { lowEnd: false, maxParticles: 3 })).toBe(3);
    expect(runWith(18, { lowEnd: false })).toBe(18);
    expect(runWith(18, { lowEnd: true, maxParticles: 0 })).toBe(0);
    expect(scene.fireTimers()).toBe(0);
  });

  it('depth 在 spawn 中钳制到 0–360，并支持显式低于 300 的环境层', () => {
    const scene = createMockCombatFxScene();
    const runWith = (depth: number | undefined): { min: number; max: number } => {
      resetCombatFxRuntimeStats();
      scene.resetRecords();
      spawn(scene, flashPreset({ duration: 200 }), 640, 360, depth === undefined ? {} : { depth });
      const depths = scene.add.images.map((image) => image.depth ?? NaN);
      expect(depths.length).toBeGreaterThan(0);
      for (const value of depths) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(FX_MAX_DEPTH);
      }
      scene.fireTimers();
      return { min: Math.min(...depths), max: Math.max(...depths) };
    };
    const defaultDepths = runWith(undefined);
    expect(defaultDepths.min).toBe(320);
    expect(defaultDepths.max).toBeLessThanOrEqual(360);
    expect(runWith(999)).toEqual({ min: 360, max: 360 });
    const negativeDepths = runWith(-50);
    expect(negativeDepths.min).toBe(0);
    expect(negativeDepths.max).toBeLessThanOrEqual(360);
    const lowDepths = runWith(80);
    expect(lowDepths.min).toBe(80);
    expect(lowDepths.max).toBeLessThanOrEqual(360);
  });

  it('安全区/位置在 spawn 中钳制：极端坐标下所有图元中心仍在安全区内', () => {
    const scene = createMockCombatFxScene();
    const safe = { x: 80, y: 100, width: 500, height: 300 };
    spawn(scene, flashPreset({ duration: 300 }), -9_999, 9_999, { safeArea: safe });
    expect(scene.objects.length).toBeGreaterThan(0);
    for (const obj of scene.objects) {
      expect(obj.x).toBeGreaterThanOrEqual(safe.x);
      expect(obj.x).toBeLessThanOrEqual(safe.x + safe.width);
      expect(obj.y).toBeGreaterThanOrEqual(safe.y);
      expect(obj.y).toBeLessThanOrEqual(safe.y + safe.height);
    }
    const plan = resolveCombatFxPlan(flashPreset({ duration: 300 }), -9_999, 9_999, { safeArea: safe });
    expect(plan.centerX).toBeCloseTo(safe.x + plan.halfWidth, 5);
    expect(plan.centerY).toBeCloseTo(safe.y + safe.height - plan.halfHeight, 5);
    scene.fireTimers();
  });
});

// ---------------------------------------------------------------------------
// 43 shapes 全量 spawn
// ---------------------------------------------------------------------------

describe('43 个 FxShape 全量 spawn 冒烟', () => {
  it('每个 shape 都能生成、图元不越出默认安全区、depth 合法、完成后清理并只回调一次', () => {
    const scene = createMockCombatFxScene();
    for (const shape of FX_SHAPES) {
      resetCombatFxRuntimeStats();
      scene.resetRecords();
      let calls = 0;
      const defaults = getCombatFxShapeDefaults(shape);
      spawn(scene, { shape, color: '#ffd76b' }, 640, 360, {
        safeArea: DEFAULT_FX_SAFE_AREA,
        onComplete: () => {
          calls += 1;
        },
      });

      const active = getCombatFxRuntimeStats();
      const objectCount = scene.objects.length;
      expect(objectCount, `${shape} 未创建图元`).toBeGreaterThan(0);
      expect(active.runsStarted).toBe(1);
      expect(active.activeRuns).toBe(1);
      expect(active.objectsCreated).toBe(objectCount);
      expect(active.objectsActive).toBe(objectCount);
      expect(active.peakObjects).toBe(objectCount);
      expect(active.tweensCreated).toBe(scene.tweens.created.length);
      expect(active.tweensActive).toBe(scene.tweens.created.length);
      expect(active.lastRun).toEqual({
        shape,
        asset: null,
        count: defaults.count,
        lowEnd: false,
        durationMs: defaults.duration,
        objects: objectCount,
      });
      expect(scene.time.created).toHaveLength(1);
      expect(scene.time.created[0]?.delay).toBe(expectedTimerDelay(scene, 0, defaults.duration));

      for (const obj of scene.objects) {
        expect(Number.isFinite(obj.x), `${shape} x 非有限`).toBe(true);
        expect(Number.isFinite(obj.y), `${shape} y 非有限`).toBe(true);
        expect(obj.x, `${shape} 中心越出安全区左界`).toBeGreaterThanOrEqual(DEFAULT_FX_SAFE_AREA.x);
        expect(obj.x, `${shape} 中心越出安全区右界`).toBeLessThanOrEqual(
          DEFAULT_FX_SAFE_AREA.x + DEFAULT_FX_SAFE_AREA.width,
        );
        expect(obj.y, `${shape} 中心越出安全区上界`).toBeGreaterThanOrEqual(DEFAULT_FX_SAFE_AREA.y);
        expect(obj.y, `${shape} 中心越出安全区下界`).toBeLessThanOrEqual(
          DEFAULT_FX_SAFE_AREA.y + DEFAULT_FX_SAFE_AREA.height,
        );
        expect(obj.depth, `${shape} depth 未设置`).not.toBeNull();
        expect(obj.depth as number).toBeGreaterThanOrEqual(0);
        expect(obj.depth as number).toBeLessThanOrEqual(FX_MAX_DEPTH);
        if (obj.kind === 'image') {
          expect(obj.textureKey.startsWith('cfx-'), `${shape} 出现非程序化纹理 ${obj.textureKey}`).toBe(true);
          expect(obj.baseWidth).toBeGreaterThan(0);
          expect(obj.baseHeight).toBeGreaterThan(0);
        } else {
          expect(obj.text.length).toBeGreaterThan(0);
        }
        const bounds = getMockObjectBounds(obj, true);
        expect(bounds.left, `${shape} 视觉左越界`).toBeGreaterThanOrEqual(DEFAULT_FX_SAFE_AREA.x - 0.5);
        expect(bounds.top, `${shape} 视觉上越界`).toBeGreaterThanOrEqual(DEFAULT_FX_SAFE_AREA.y - 0.5);
        expect(bounds.right, `${shape} 视觉右越界`).toBeLessThanOrEqual(
          DEFAULT_FX_SAFE_AREA.x + DEFAULT_FX_SAFE_AREA.width + 0.5,
        );
        expect(bounds.bottom, `${shape} 视觉下越界`).toBeLessThanOrEqual(
          DEFAULT_FX_SAFE_AREA.y + DEFAULT_FX_SAFE_AREA.height + 0.5,
        );
      }

      expect(scene.fireTimers()).toBe(1);
      expect(calls, `${shape} onComplete 次数`).toBe(1);
      const done = getCombatFxRuntimeStats();
      expect(done.runsStarted).toBe(1);
      expect(done.runsCompleted).toBe(1);
      expect(done.runsAborted).toBe(0);
      expect(done.activeRuns).toBe(0);
      expect(done.objectsCreated).toBe(objectCount);
      expect(done.objectsDestroyed).toBe(objectCount);
      expect(done.objectsActive).toBe(0);
      expect(done.peakObjects).toBe(objectCount);
      expect(done.tweensCreated).toBe(scene.tweens.created.length);
      expect(done.tweensActive).toBe(0);
      expect(done.lastRun?.objects).toBe(objectCount);
      expectAllCleaned(scene);
    }
  });
});

// ---------------------------------------------------------------------------
// 生命周期、统计与异常兜底
// ---------------------------------------------------------------------------

describe('spawnCombatFx：生命周期、统计与异常兜底', () => {
  it('正常完成：timer/onComplete 只触发一次，清理对象与 tween，统计从 active 转 completed', () => {
    const scene = createMockCombatFxScene();
    let calls = 0;
    spawn(scene, flashPreset({ duration: 300, delay: 60 }), 640, 360, {
      onComplete: () => {
        calls += 1;
      },
    });
    const objectCount = scene.objects.length;
    const tweenCount = scene.tweens.created.length;
    const timer = scene.time.created[0];
    expect(timer).toBeDefined();
    expect(timer.delay).toBe(expectedTimerDelay(scene, 60, 300));
    expect(scene.events.listenerCount('shutdown')).toBe(1);
    expect(scene.events.listenerCount('destroy')).toBe(1);
    expect(getCombatFxRuntimeStats()).toEqual({
      ...EMPTY_STATS,
      runsStarted: 1,
      activeRuns: 1,
      objectsCreated: objectCount,
      objectsActive: objectCount,
      peakObjects: objectCount,
      tweensCreated: tweenCount,
      tweensActive: tweenCount,
      lastRun: { shape: 'flash', asset: null, count: 6, lowEnd: false, durationMs: 300, objects: objectCount },
    });
    expect(calls).toBe(0);

    expect(scene.fireTimers()).toBe(1);
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats()).toEqual({
      ...EMPTY_STATS,
      runsStarted: 1,
      runsCompleted: 1,
      activeRuns: 0,
      objectsCreated: objectCount,
      objectsDestroyed: objectCount,
      objectsActive: 0,
      peakObjects: objectCount,
      tweensCreated: tweenCount,
      tweensActive: 0,
      lastRun: { shape: 'flash', asset: null, count: 6, lowEnd: false, durationMs: 300, objects: objectCount },
    });
    expectAllCleaned(scene);

    // 即使过期 timer 回调再次触发，也只清理一次、只回调一次、不重复计数。
    timer.invoke();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);
    expect(getCombatFxRuntimeStats().objectsDestroyed).toBe(objectCount);
    for (const obj of scene.objects) {
      expect(obj.destroyCalls).toBe(1);
    }
  });

  it('统计快照可 JSON 序列化、字段齐全且为独立副本', () => {
    expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);
    const scene = assetScene();
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, { assetKey: ASSET_KEY });
    const snapshot = getCombatFxRuntimeStats();
    expect(Object.keys(snapshot).sort()).toEqual(
      [
        'activeRuns',
        'lastRun',
        'objectsActive',
        'objectsCreated',
        'objectsDestroyed',
        'peakObjects',
        'runsAborted',
        'runsCompleted',
        'runsStarted',
        'tweensActive',
        'tweensCreated',
      ].sort(),
    );
    expect(snapshot.lastRun).toEqual({
      shape: 'impact-star',
      asset: ASSET_KEY,
      count: 0,
      lowEnd: false,
      durationMs: 300,
      objects: 1,
    });
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
    snapshot.lastRun!.objects = 999;
    snapshot.objectsCreated = 12345;
    const again = getCombatFxRuntimeStats();
    expect(again.lastRun?.objects).toBe(1);
    expect(again.objectsCreated).toBe(1);
    expect(JSON.parse(JSON.stringify(again))).toEqual(again);
    scene.fireTimers();
  });

  it('shutdown：计入 aborted、不回调、清理对象/tween/监听，过期 timer 不再触发', () => {
    const scene = assetScene();
    let calls = 0;
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        calls += 1;
      },
    });
    const timer = scene.time.created[0];
    expect(scene.events.listenerCount('shutdown')).toBe(1);
    expect(scene.events.listenerCount('destroy')).toBe(1);
    scene.emit('shutdown');
    expect(calls).toBe(0);
    expect(scene.events.listenerCount('shutdown')).toBe(0);
    expect(scene.events.listenerCount('destroy')).toBe(0);
    expect(timer.removed).toBe(true);
    expect(getCombatFxRuntimeStats()).toEqual({
      ...EMPTY_STATS,
      runsStarted: 1,
      runsAborted: 1,
      activeRuns: 0,
      objectsCreated: 1,
      objectsDestroyed: 1,
      peakObjects: 1,
      tweensCreated: 3,
      lastRun: { shape: 'impact-star', asset: ASSET_KEY, count: 0, lowEnd: false, durationMs: 300, objects: 1 },
    });
    expectAllCleaned(scene);

    timer.invoke();
    expect(calls).toBe(0);
    expect(getCombatFxRuntimeStats()).toEqual({
      ...EMPTY_STATS,
      runsStarted: 1,
      runsAborted: 1,
      activeRuns: 0,
      objectsCreated: 1,
      objectsDestroyed: 1,
      peakObjects: 1,
      tweensCreated: 3,
      lastRun: { shape: 'impact-star', asset: ASSET_KEY, count: 0, lowEnd: false, durationMs: 300, objects: 1 },
    });
    expect(scene.add.images[0].destroyCalls).toBe(1);
  });

  it('destroy 事件同样中止运行且不回调', () => {
    const scene = assetScene();
    let calls = 0;
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        calls += 1;
      },
    });
    scene.emit('destroy');
    expect(calls).toBe(0);
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 1,
      runsCompleted: 0,
      runsAborted: 1,
      activeRuns: 0,
      objectsActive: 0,
      tweensActive: 0,
    });
    expectAllCleaned(scene);
  });

  it('onComplete 抛错：捕获并 warn，只调用一次，统计仍为 completed 且清理完整', () => {
    const warn = silenceWarn();
    const scene = assetScene();
    let calls = 0;
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        calls += 1;
        throw new Error('onComplete boom');
      },
    });
    const timer = scene.time.created[0];
    expect(() => timer.invoke()).not.toThrow();
    expect(calls).toBe(1);
    expect(warn).toHaveBeenCalledWith('[combatFx] onComplete 回调异常', expect.any(Error));
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 1,
      runsCompleted: 1,
      runsAborted: 0,
      activeRuns: 0,
      objectsCreated: 1,
      objectsDestroyed: 1,
      objectsActive: 0,
      tweensActive: 0,
    });
    expectAllCleaned(scene);
    timer.invoke();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);
  });

  it('构图异常：已创建图元/tween 全部清理，dispose(true) 计 completed 且只回调一次', () => {
    const warn = silenceWarn();
    const scene = createMockCombatFxScene({ behavior: { failImageAt: 3 } });
    let calls = 0;
    expect(() =>
      spawn(scene, { shape: 'slash-arc', color: '#ffd76b', duration: 300 }, 640, 360, {
        onComplete: () => {
          calls += 1;
        },
      }),
    ).not.toThrow();
    expect(calls).toBe(1);
    expect(scene.objects).toHaveLength(2);
    expect(scene.time.created).toHaveLength(0);
    const stats = getCombatFxRuntimeStats();
    expect(stats.runsStarted).toBe(1);
    expect(stats.runsCompleted).toBe(1);
    expect(stats.runsAborted).toBe(0);
    expect(stats.activeRuns).toBe(0);
    expect(stats.objectsCreated).toBe(2);
    expect(stats.objectsDestroyed).toBe(2);
    expect(stats.objectsActive).toBe(0);
    expect(stats.tweensActive).toBe(0);
    expect(stats.lastRun?.objects).toBe(2);
    expect(warn).toHaveBeenCalledWith('[combatFx] 构图异常，已安全清理', expect.any(Error));
    expectAllCleaned(scene);
  });

  it('timer 创建失败：launch 计入 aborted、不回调、清理对象/tween/监听', () => {
    const scene = assetScene();
    scene.behavior.failDelayedCallAt = 1;
    let calls = 0;
    expect(() =>
      spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
        assetKey: ASSET_KEY,
        onComplete: () => {
          calls += 1;
        },
      }),
    ).not.toThrow();
    expect(calls).toBe(0);
    expect(scene.time.created).toHaveLength(0);
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 1,
      runsCompleted: 0,
      runsAborted: 1,
      activeRuns: 0,
      objectsCreated: 1,
      objectsDestroyed: 1,
      objectsActive: 0,
      tweensCreated: 3,
      tweensActive: 0,
    });
    expectAllCleaned(scene);
  });

  it('events.once 异常：外层兜底回滚为 aborted、cleanup 并回调一次', () => {
    const warn = silenceWarn();
    const scene = createMockCombatFxScene({ behavior: { failEventsOnce: true } });
    let calls = 0;
    expect(() =>
      spawn(scene, flashPreset({ duration: 300 }), 640, 360, {
        onComplete: () => {
          calls += 1;
        },
      }),
    ).not.toThrow();
    expect(calls).toBe(1);
    expect(scene.time.created).toHaveLength(0);
    const stats = getCombatFxRuntimeStats();
    expect(stats.runsStarted).toBe(1);
    expect(stats.runsCompleted).toBe(0);
    expect(stats.runsAborted).toBe(1);
    expect(stats.activeRuns).toBe(0);
    expect(stats.objectsCreated).toBeGreaterThan(0);
    expect(stats.objectsDestroyed).toBe(stats.objectsCreated);
    expect(stats.objectsActive).toBe(0);
    expect(stats.tweensActive).toBe(0);
    expect(stats.lastRun?.objects).toBe(stats.objectsCreated);
    expect(warn).toHaveBeenCalledWith('[combatFx] 特效生成异常，已安全退出', expect.any(Error));
    expectAllCleaned(scene);
  });

  it('asset 构建异常回退程序化：素材尝试计 aborted，程序化作为新 run 正常完成', () => {
    const warn = silenceWarn();
    const scene = assetScene();
    scene.behavior.failImageAt = 1;
    let calls = 0;
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        calls += 1;
      },
    });
    const during = getCombatFxRuntimeStats();
    expect(during.runsStarted).toBe(2);
    expect(during.runsAborted).toBe(1);
    expect(during.runsCompleted).toBe(0);
    expect(during.activeRuns).toBe(1);
    expect(during.lastRun).toMatchObject({ shape: 'impact-star', asset: null, count: 8, durationMs: 300 });
    expect(during.objectsCreated).toBeGreaterThan(0);
    expect(during.lastRun?.objects).toBe(during.objectsCreated);
    expect(scene.time.created).toHaveLength(1);
    expect(calls).toBe(0);
    expect(warn).toHaveBeenCalledWith('[combatFx] 素材特效生成失败，回退程序化', expect.any(Error));
    scene.fireTimers();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 2,
      runsCompleted: 1,
      runsAborted: 1,
      activeRuns: 0,
      objectsActive: 0,
      tweensActive: 0,
    });
    expectAllCleaned(scene);
  });

  it('并发运行：peakObjects / activeRuns / lastRun 正确，逐个完成后不误减', () => {
    const scene = assetScene();
    let callsA = 0;
    let callsB = 0;
    let callsC = 0;
    const callbacks: Record<'A' | 'B' | 'C', () => void> = {
      A: () => {
        callsA += 1;
      },
      B: () => {
        callsB += 1;
      },
      C: () => {
        callsC += 1;
      },
    };
    const add = (key: 'A' | 'B' | 'C') => {
      spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
        assetKey: ASSET_KEY,
        onComplete: callbacks[key],
      });
    };
    add('A');
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 1,
      activeRuns: 1,
      objectsCreated: 1,
      objectsActive: 1,
      peakObjects: 1,
      tweensCreated: 3,
      tweensActive: 3,
    });
    add('B');
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 2,
      activeRuns: 2,
      objectsCreated: 2,
      objectsActive: 2,
      peakObjects: 2,
      tweensCreated: 6,
      tweensActive: 6,
    });
    expect(getCombatFxRuntimeStats().lastRun).toEqual({
      shape: 'impact-star',
      asset: ASSET_KEY,
      count: 0,
      lowEnd: false,
      durationMs: 300,
      objects: 1,
    });
    const timers = scene.time.created;
    expect(timers).toHaveLength(2);
    timers[0].invoke();
    expect(callsA).toBe(1);
    expect(callsB).toBe(0);
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 2,
      runsCompleted: 1,
      runsAborted: 0,
      activeRuns: 1,
      objectsCreated: 2,
      objectsDestroyed: 1,
      objectsActive: 1,
      peakObjects: 2,
      tweensActive: 3,
    });
    expect(scene.events.listenerCount('shutdown')).toBe(1);

    add('C');
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 3,
      runsCompleted: 1,
      activeRuns: 2,
      objectsCreated: 3,
      objectsDestroyed: 1,
      objectsActive: 2,
      peakObjects: 2,
    });
    const timersAfterC = scene.time.created;
    expect(timersAfterC).toHaveLength(3);
    timersAfterC[1].invoke();
    expect(callsB).toBe(1);
    timersAfterC[2].invoke();
    expect(callsC).toBe(1);
    expect(getCombatFxRuntimeStats()).toEqual({
      ...EMPTY_STATS,
      runsStarted: 3,
      runsCompleted: 3,
      activeRuns: 0,
      objectsCreated: 3,
      objectsDestroyed: 3,
      objectsActive: 0,
      peakObjects: 2,
      tweensCreated: 9,
      tweensActive: 0,
      lastRun: { shape: 'impact-star', asset: ASSET_KEY, count: 0, lowEnd: false, durationMs: 300, objects: 1 },
    });
    for (const tween of scene.tweens.created) {
      expect(tween.stopped).toBe(true);
      expect(tween.removed).toBe(true);
    }
    for (const obj of scene.objects) {
      expect(obj.active).toBe(false);
      expect(obj.destroyCalls).toBe(1);
    }
    expect(scene.events.listenerCount('shutdown')).toBe(0);
    expect(scene.events.listenerCount('destroy')).toBe(0);
  });

  it('tween 自然完成会释放 tweensActive，finish 只释放剩余 tween（不重复计数）', () => {
    const scene = assetScene();
    let calls = 0;
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        calls += 1;
      },
    });
    expect(scene.tweens.created).toHaveLength(3);
    expect(getCombatFxRuntimeStats().tweensActive).toBe(3);
    scene.tweens.created[0].complete();
    expect(getCombatFxRuntimeStats().tweensActive).toBe(2);
    scene.tweens.created[1].complete();
    expect(getCombatFxRuntimeStats().tweensActive).toBe(1);
    expect(getCombatFxRuntimeStats().tweensCreated).toBe(3);
    expect(calls).toBe(0);
    expect(scene.add.images[0].active).toBe(true);

    scene.fireTimers();
    expect(calls).toBe(1);
    expect(getCombatFxRuntimeStats().tweensActive).toBe(0);
    expect(getCombatFxRuntimeStats().tweensCreated).toBe(3);
    expect(getCombatFxRuntimeStats().runsCompleted).toBe(1);
    expect(scene.tweens.created[0].completed).toBe(true);
    expect(scene.tweens.created[0].stopped).toBe(false);
    expect(scene.tweens.created[2].stopped).toBe(true);
    expect(scene.tweens.created[2].removed).toBe(true);
    expect(scene.add.images[0].active).toBe(false);
  });

  it('图元 destroy 抛错时仍保持统计自洽、继续清理其余资源且不向调用方抛出', () => {
    const scene = assetScene();
    let calls = 0;
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        calls += 1;
      },
    });
    scene.behavior.onDestroy = () => {
      throw new Error('destroy boom');
    };
    expect(() => scene.fireTimers()).not.toThrow();
    expect(calls).toBe(1);
    expect(scene.add.images[0].destroyCalls).toBe(1);
    expect(scene.tweens.created.every((tween) => tween.stopped && tween.removed)).toBe(true);
    expect(getCombatFxRuntimeStats()).toMatchObject({
      runsStarted: 1,
      runsCompleted: 1,
      runsAborted: 0,
      activeRuns: 0,
      objectsCreated: 1,
      objectsDestroyed: 1,
      objectsActive: 0,
      tweensActive: 0,
    });
    expect(scene.events.listenerCount('shutdown')).toBe(0);
    expect(scene.events.listenerCount('destroy')).toBe(0);
  });

  it('reset：清空空闲统计；活动运行在 reset 后不计入新 epoch，新运行独立计数', () => {
    const scene = assetScene();
    let callsA = 0;
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        callsA += 1;
      },
    });
    const timerA = scene.time.created[0];
    expect(getCombatFxRuntimeStats().activeRuns).toBe(1);
    resetCombatFxRuntimeStats();
    expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);

    timerA.invoke();
    expect(callsA).toBe(1);
    expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);
    expect(scene.add.images[0].active).toBe(false);
    expect(scene.events.listenerCount('shutdown')).toBe(0);

    let callsB = 0;
    resetCombatFxRuntimeStats();
    spawn(scene, { shape: 'impact-star', color: '#ffd76b', duration: 300 }, 640, 360, {
      assetKey: ASSET_KEY,
      onComplete: () => {
        callsB += 1;
      },
    });
    expect(getCombatFxRuntimeStats()).toEqual({
      ...EMPTY_STATS,
      runsStarted: 1,
      activeRuns: 1,
      objectsCreated: 1,
      objectsActive: 1,
      peakObjects: 1,
      tweensCreated: 3,
      tweensActive: 3,
      lastRun: { shape: 'impact-star', asset: ASSET_KEY, count: 0, lowEnd: false, durationMs: 300, objects: 1 },
    });
    const timerB = scene.time.created[1];
    expect(timerB).toBeDefined();
    timerB.invoke();
    expect(callsB).toBe(1);
    expect(getCombatFxRuntimeStats()).toEqual({
      ...EMPTY_STATS,
      runsStarted: 1,
      runsCompleted: 1,
      activeRuns: 0,
      objectsCreated: 1,
      objectsDestroyed: 1,
      objectsActive: 0,
      peakObjects: 1,
      tweensCreated: 3,
      tweensActive: 0,
      lastRun: { shape: 'impact-star', asset: ASSET_KEY, count: 0, lowEnd: false, durationMs: 300, objects: 1 },
    });
    resetCombatFxRuntimeStats();
    expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);
  });

  it('scene 不可用（PAUSED/SHUTDOWN/DESTROYED）或为空时不创建运行、不回调、不计数', () => {
    for (const status of [3, 6, 7]) {
      resetCombatFxRuntimeStats();
      const scene = createMockCombatFxScene({ status });
      let calls = 0;
      expect(() =>
        spawn(scene, flashPreset(), 640, 360, {
          onComplete: () => {
            calls += 1;
          },
        }),
      ).not.toThrow();
      expect(scene.objects).toHaveLength(0);
      expect(scene.tweens.created).toHaveLength(0);
      expect(scene.time.created).toHaveLength(0);
      expect(calls).toBe(0);
      expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);
    }
    let nullCalls = 0;
    expect(() =>
      spawnCombatFx(null as unknown as Phaser.Scene, flashPreset(), 640, 360, {
        onComplete: () => {
          nullCalls += 1;
        },
      }),
    ).not.toThrow();
    expect(nullCalls).toBe(0);
    expect(getCombatFxRuntimeStats()).toEqual(EMPTY_STATS);
  });
});

describe('ensureCombatFxTextures', () => {
  it('幂等创建且不覆盖既有纹理', () => {
    const scene = createMockCombatFxScene({ textures: { 'cfx-pixel': { width: 7, height: 7 } } });
    ensureCombatFxTextures(asScene(scene));
    const created = scene.textures.createdKeys.length;
    expect(created).toBeGreaterThan(30);
    expect(scene.textures.get('cfx-pixel').width).toBe(7);
    ensureCombatFxTextures(asScene(scene));
    expect(scene.textures.createdKeys.length).toBe(created);
    expect(scene.textures.get('cfx-pixel').width).toBe(7);
  });
});
