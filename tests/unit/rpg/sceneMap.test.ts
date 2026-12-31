import { describe, expect, it } from 'vitest';
import { battleBackgroundKeysForNan, battleSceneIndexForNan, levelSceneKey } from '../../../src/domain/rpg/sceneMap';
import assetMap from '../../../config/asset_map.json';

describe('战斗背景映射（每关一张场景背景）', () => {
  it('81 关全部映射到 1–8 的场景索引，且 asset_map 的 battle:1..8 均存在', () => {
    const scenes = assetMap.scenes as Record<string, string>;
    for (let nan = 1; nan <= 81; nan += 1) {
      const idx = battleSceneIndexForNan(nan);
      expect(idx).toBeGreaterThanOrEqual(1);
      expect(idx).toBeLessThanOrEqual(8);
      expect(scenes[`battle:${idx}`], `battle:${idx} 缺失`).toBeTruthy();
    }
  });

  it('关键关卡地点映射：两界山/流沙河/通天河/金兜山/火焰山/狮驼岭/天竺/灵山', () => {
    expect(battleSceneIndexForNan(8)).toBe(1); // 长安郊野（两界山）
    expect(battleSceneIndexForNan(16)).toBe(2); // 流沙河
    expect(battleSceneIndexForNan(36)).toBe(3); // 通天河
    expect(battleSceneIndexForNan(40)).toBe(4); // 金兜山
    expect(battleSceneIndexForNan(47)).toBe(5); // 火焰山
    expect(battleSceneIndexForNan(60)).toBe(6); // 狮驼岭
    expect(battleSceneIndexForNan(76)).toBe(7); // 天竺国城
    expect(battleSceneIndexForNan(81)).toBe(8); // 灵山
    expect(battleSceneIndexForNan(80)).toBe(3); // 通天河湿经
  });

  it('V2.0：每关专属背景优先，地点场景兜底（level:n → battle:idx）', () => {
    const scenes = assetMap.scenes as Record<string, string>;
    for (let nan = 1; nan <= 81; nan += 1) {
      const keys = battleBackgroundKeysForNan(nan);
      expect(keys[0]).toBe(levelSceneKey(nan));
      expect(keys[0]).toBe(`level:${nan}`);
      expect(scenes[keys[0]!], `${keys[0]} 未配置`).toBeTruthy();
      expect(keys[1]).toMatch(/^battle:[1-8]$/);
      expect(scenes[keys[1]!]).toBeTruthy();
    }
    expect(levelSceneKey(0)).toBe('level:1');
    expect(levelSceneKey(999)).toBe('level:81');
  });
});
