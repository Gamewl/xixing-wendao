import type { AttemptOption } from './quiz';

/**
 * 提示/自动排除/芭蕉扇的纯规则：
 * - 一次手动提示从当前题的错误选项中排除一个，至少保留两个可选答案；
 *   二选一题（或已排到只剩两个选项）没有可排除空间，点击不生效、不扣次数；
 * - 火眼金睛：每局前 N 道「可排除题」自动排除一个错误项，二选题跳过并顺延，不消耗次数；
 * - 芭蕉扇：每局第一次手动提示额外排除一个错误项（仍至少保留两个选项），自动排除不触发它；
 * - 排除只依据 isCorrect，不依赖选项字母；随机源可注入。
 */

export type RandomSource = () => number;

export interface HintLedger {
  /** 剩余手动提示次数 */
  remaining: number;
  /** 已消耗的手动提示次数 */
  used: number;
  /** 火眼金睛剩余自动排除次数（只在实际排除时扣减） */
  autoExclusionsLeft: number;
  /** 第一次手动提示是否已触发（芭蕉扇增强只作用于它） */
  firstManualUsed: boolean;
}

export function createLedger(manualCapacity: number, autoExclusionLevel: number): HintLedger {
  return {
    remaining: Math.max(0, Math.floor(manualCapacity)),
    used: 0,
    autoExclusionsLeft: Math.max(0, Math.floor(autoExclusionLevel)),
    firstManualUsed: false,
  };
}

function excludedSet(excludedKeys: readonly string[]): Set<string> {
  return new Set(excludedKeys);
}

/** 当前仍可作答的选项数。 */
export function selectableCount(options: readonly AttemptOption[], excludedKeys: readonly string[]): number {
  const excluded = excludedSet(excludedKeys);
  return options.filter((option) => !excluded.has(option.displayKey)).length;
}

/** 当前可被排除的错误选项（displayKey，不含已排除项）。 */
export function wrongCandidateKeys(
  options: readonly AttemptOption[],
  excludedKeys: readonly string[],
): string[] {
  const excluded = excludedSet(excludedKeys);
  return options.filter((option) => !option.isCorrect && !excluded.has(option.displayKey)).map((option) => option.displayKey);
}

/** 手动提示是否可用：还有可排除的错误项，且排除后至少保留两个选项。 */
export function canUseManualHint(
  options: readonly AttemptOption[],
  excludedKeys: readonly string[],
): boolean {
  return wrongCandidateKeys(options, excludedKeys).length > 0 && selectableCount(options, excludedKeys) >= 3;
}

export interface ExclusionResult {
  excludedKeys: string[];
  autoExcludedKeys: string[];
  ledger: HintLedger;
  /** 本次是否实际排除了选项（无实际排除不消耗次数） */
  applied: boolean;
  /** 本次实际排除的个数 */
  appliedCount: number;
}

function pickOne<T>(items: readonly T[], rng: RandomSource): T | null {
  if (items.length === 0) return null;
  const index = Math.min(items.length - 1, Math.floor(rng() * items.length));
  return items[index] ?? null;
}

/** 手动提示（含芭蕉扇增强）。 */
export function applyManualHint(
  options: readonly AttemptOption[],
  excludedKeys: readonly string[],
  ledger: HintLedger,
  bananaFanLevel: number,
  rng: RandomSource = Math.random,
): ExclusionResult {
  const unchanged: ExclusionResult = {
    excludedKeys: [...excludedKeys],
    autoExcludedKeys: [],
    ledger: { ...ledger },
    applied: false,
    appliedCount: 0,
  };
  if (ledger.remaining <= 0 || !canUseManualHint(options, excludedKeys)) return unchanged;

  const excluded = new Set(excludedKeys);
  let appliedCount = 0;

  // 第一次手动提示：芭蕉扇额外排除一个错误项（截断到两选项下限）。
  const fanLimit = bananaFanLevel >= 1 && !ledger.firstManualUsed ? 2 : 1;
  while (appliedCount < fanLimit) {
    const candidates = wrongCandidateKeys(options, [...excluded]);
    if (candidates.length === 0) break;
    if (selectableCount(options, [...excluded]) < 3) break;
    const pick = pickOne(candidates, rng);
    if (!pick) break;
    excluded.add(pick);
    appliedCount += 1;
  }

  return {
    excludedKeys: [...excluded],
    autoExcludedKeys: [],
    ledger: {
      ...ledger,
      remaining: ledger.remaining - 1,
      used: ledger.used + 1,
      firstManualUsed: true,
    },
    applied: appliedCount > 0,
    appliedCount,
  };
}

/** 火眼金睛自动排除：每局前 N 道可排除题各排除一个错误项；二选题跳过并顺延、不消耗次数。 */
export function tryAutoExclusion(
  options: readonly AttemptOption[],
  excludedKeys: readonly string[],
  ledger: HintLedger,
  rng: RandomSource = Math.random,
): ExclusionResult {
  const unchanged: ExclusionResult = {
    excludedKeys: [...excludedKeys],
    autoExcludedKeys: [],
    ledger: { ...ledger },
    applied: false,
    appliedCount: 0,
  };
  if (ledger.autoExclusionsLeft <= 0) return unchanged;
  if (selectableCount(options, excludedKeys) < 3) return unchanged;
  const candidates = wrongCandidateKeys(options, excludedKeys);
  if (candidates.length === 0) return unchanged;
  const pick = pickOne(candidates, rng);
  if (!pick) return unchanged;
  return {
    excludedKeys: [...excludedKeys, pick],
    autoExcludedKeys: [pick],
    ledger: { ...ledger, autoExclusionsLeft: ledger.autoExclusionsLeft - 1 },
    applied: true,
    appliedCount: 1,
  };
}
