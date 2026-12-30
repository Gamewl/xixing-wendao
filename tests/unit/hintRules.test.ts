import { describe, expect, it } from 'vitest';
import type { AttemptOption } from '../../src/domain/quiz';
import {
  applyManualHint,
  canUseManualHint,
  createLedger,
  selectableCount,
  tryAutoExclusion,
  wrongCandidateKeys,
} from '../../src/domain/hintRules';

function options(...correctFlags: boolean[]): AttemptOption[] {
  return correctFlags.map((isCorrect, index) => ({
    displayKey: String.fromCharCode(65 + index),
    sourceKey: String.fromCharCode(65 + index),
    text: `选项${index + 1}`,
    isCorrect,
  }));
}

/** 确定性 RNG：总是返回 0（取第一个候选）。 */
const firstRng = () => 0;
/** 确定性 RNG：总是返回接近 1 的最后一个候选。 */
const lastRng = () => 0.999;

describe('提示排除规则（纯函数）', () => {
  it('二选题没有可排除空间：canUseManualHint=false，点击不消耗次数', () => {
    const two = options(true, false);
    expect(selectableCount(two, [])).toBe(2);
    expect(canUseManualHint(two, [])).toBe(false);
    const ledger = createLedger(2, 0);
    const result = applyManualHint(two, [], ledger, 0, firstRng);
    expect(result.applied).toBe(false);
    expect(result.ledger.remaining).toBe(2);
    expect(result.ledger.used).toBe(0);
  });

  it('四选题：一次提示排除一个错误项，正确答案永不被排除', () => {
    const four = options(true, false, false, false);
    const ledger = createLedger(3, 0);
    const result = applyManualHint(four, [], ledger, 0, firstRng);
    expect(result.applied).toBe(true);
    expect(result.appliedCount).toBe(1);
    expect(result.excludedKeys).toHaveLength(1);
    expect(result.excludedKeys).not.toContain('A');
    expect(result.ledger).toMatchObject({ remaining: 2, used: 1, firstManualUsed: true });

    // 连续提示：至少保留两个选项
    const second = applyManualHint(four, result.excludedKeys, result.ledger, 0, firstRng);
    expect(second.applied).toBe(true);
    expect(second.excludedKeys).toHaveLength(2);
    expect(second.ledger.used).toBe(2);
    const third = applyManualHint(four, second.excludedKeys, second.ledger, 0, firstRng);
    expect(third.applied).toBe(false);
    expect(third.ledger.used).toBe(2);
  });

  it('无剩余次数时点击不生效、不消耗', () => {
    const four = options(true, false, false, false);
    const ledger = { ...createLedger(0, 0) };
    const result = applyManualHint(four, [], ledger, 0, firstRng);
    expect(result.applied).toBe(false);
    expect(result.ledger.remaining).toBe(0);
  });

  it('没有可排除的错误项（全部排除或已答）时不消耗次数', () => {
    const four = options(true, false, false, false);
    const excluded = ['B', 'C', 'D'];
    expect(wrongCandidateKeys(four, excluded)).toEqual([]);
    const ledger = createLedger(1, 0);
    const result = applyManualHint(four, excluded, ledger, 0, firstRng);
    expect(result.applied).toBe(false);
    expect(result.ledger.remaining).toBe(1);
  });

  it('芭蕉扇：每局第一次手动提示多排除一个错误项（截断到两选项下限），后续不再增强', () => {
    const four = options(true, false, false, false);
    const ledger = createLedger(3, 0);
    const first = applyManualHint(four, [], ledger, 1, firstRng);
    expect(first.appliedCount).toBe(2);
    expect(first.excludedKeys).toHaveLength(2);
    expect(first.ledger.used).toBe(1);

    // 第二次：第一次已排除两个（4 题只剩 2 个选项），不再有可排除空间
    const second = applyManualHint(four, first.excludedKeys, first.ledger, 1, firstRng);
    expect(second.applied).toBe(false);
    expect(second.excludedKeys).toHaveLength(2);
    expect(second.ledger.used).toBe(1);
  });

  it('三选题上芭蕉扇只多排一个（两选项下限），不会把可选项降到 2 以下', () => {
    const three = options(true, false, false);
    const ledger = createLedger(2, 0);
    const result = applyManualHint(three, [], ledger, 1, firstRng);
    expect(result.appliedCount).toBe(1);
    expect(selectableCount(three, result.excludedKeys)).toBe(2);
  });

  it('排除逻辑只依据 isCorrect，与选项字母无关', () => {
    const shuffled = [
      { displayKey: 'C', sourceKey: 'C', text: '甲', isCorrect: false },
      { displayKey: 'A', sourceKey: 'A', text: '乙', isCorrect: true },
      { displayKey: 'D', sourceKey: 'D', text: '丙', isCorrect: false },
    ];
    const result = applyManualHint(shuffled, [], createLedger(1, 0), 0, lastRng);
    expect(result.applied).toBe(true);
    expect(result.excludedKeys).not.toContain('A');
    expect(['C', 'D']).toContain(result.excludedKeys[0]);
  });
});

describe('火眼金睛自动排除', () => {
  it('每局前 N 道可排除题各排除一个错误项；随机选错误项', () => {
    const four = options(true, false, false, false);
    const ledger = createLedger(0, 2);
    const first = tryAutoExclusion(four, [], ledger, lastRng);
    expect(first.applied).toBe(true);
    expect(first.autoExcludedKeys).toHaveLength(1);
    expect(first.autoExcludedKeys).not.toContain('A');
    expect(first.ledger.autoExclusionsLeft).toBe(1);

    const second = tryAutoExclusion(four, first.excludedKeys, first.ledger, firstRng);
    expect(second.applied).toBe(true);
    expect(second.ledger.autoExclusionsLeft).toBe(0);

    const third = tryAutoExclusion(four, second.excludedKeys, second.ledger, firstRng);
    expect(third.applied).toBe(false);
    expect(third.ledger.autoExclusionsLeft).toBe(0);
  });

  it('二选题跳过并顺延，不消耗触发次数', () => {
    const two = options(true, false);
    const ledger = createLedger(0, 1);
    const result = tryAutoExclusion(two, [], ledger, firstRng);
    expect(result.applied).toBe(false);
    expect(result.ledger.autoExclusionsLeft).toBe(1);
  });

  it('已被提示排到只剩两个选项时同样跳过、不消耗', () => {
    const four = options(true, false, false, false);
    const excluded = ['B', 'C'];
    const ledger = createLedger(0, 1);
    const result = tryAutoExclusion(four, excluded, ledger, firstRng);
    expect(result.applied).toBe(false);
    expect(result.ledger.autoExclusionsLeft).toBe(1);
  });

  it('自动排除不计入手动提示统计', () => {
    const four = options(true, false, false, false);
    const ledger = createLedger(2, 1);
    const auto = tryAutoExclusion(four, [], ledger, firstRng);
    expect(auto.ledger.used).toBe(0);
    expect(auto.ledger.remaining).toBe(2);
    expect(auto.ledger.autoExclusionsLeft).toBe(0);
    expect(auto.ledger.firstManualUsed).toBe(false);
  });
});
