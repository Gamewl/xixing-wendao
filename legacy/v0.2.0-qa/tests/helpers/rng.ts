/** 可复现的 LCG，仅用于单元测试。 */
export function seededRng(seed = 20261229): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}
