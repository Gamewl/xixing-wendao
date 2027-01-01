import { describe, expect, it } from 'vitest';
import { effectSummary, effectTargetLabel } from '../../src/ui/treasureEffectText';

/**
 * 宝物详情效果文案（V2.4）：与引擎语义一致，尤其灼烧 magnitude 在现引擎是「每回合固定伤害」，
 * 不能按百分比显示（否则火尖枪 12 → “1200%”）。
 */
describe('宝物详情效果文案', () => {
  it('灼烧：magnitude 作为每回合固定伤害展示，不显示百分比', () => {
    const text = effectSummary({ kind: 'debuff', status: 'burn', magnitude: 12, turns: 2 });
    expect(text).toContain('灼烧');
    expect(text).toContain('每回合 12 点伤害');
    expect(text).toContain('持续 2 回合');
    expect(text).not.toContain('1200%');
    expect(text).not.toContain('%');
  });

  it('攻击下降/强控仍按百分比与回合展示', () => {
    expect(effectSummary({ kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2 })).toContain('35%');
    expect(effectSummary({ kind: 'debuff', status: 'attackDown', magnitude: 0.35, turns: 2 })).toContain('持续 2 回合');
    const stun = effectSummary({ kind: 'control', status: 'stun', turns: 2 });
    expect(stun).toContain('控制');
    expect(stun).toContain('持续 2 回合');
  });

  it('火尖枪真实配置文案与描述一致（非百分比灼烧）', () => {
    const fire = effectSummary({ kind: 'damage', power: 1.4, element: 'fire' });
    expect(fire).toContain('140%');
    expect(fire).toContain('火系');
    expect(effectTargetLabel({ kind: 'debuff', status: 'attackDown', scope: 'all-enemies' })).toBe('敌方全体');
  });
});
