/**
 * 简单内存滑动窗口限流（单进程；按单服务器几百～几千用户规模设计）。
 *  - 注册按 IP：默认 30 次 / 15 分钟；
 *  - 登录按 IP：默认 120 次 / 15 分钟；
 *  - 同一用户名连续登录失败：默认 8 次 / 15 分钟（达到上限后返回 429 + Retry-After，成功登录清零）。
 * 被限流拒绝的请求不再记入窗口，避免持续请求无限延长封禁；窗口滑出后自动恢复。
 * 测试可通过 createApp 的 rateLimits 选项覆盖 max/windowMs，并使用注入时钟推进时间。
 */
export const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export const DEFAULT_RATE_LIMITS = Object.freeze({
  register: Object.freeze({ max: 30, windowMs: FIFTEEN_MINUTES_MS }),
  login: Object.freeze({ max: 120, windowMs: FIFTEEN_MINUTES_MS }),
  loginFailures: Object.freeze({ max: 8, windowMs: FIFTEEN_MINUTES_MS }),
});

export class SlidingWindowLimiter {
  /**
   * @param {{ max: number, windowMs: number, now?: () => number }} options
   */
  constructor({ max, windowMs, now = Date.now }) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
    /** @type {Map<string, number[]>} key -> 升序时间戳（毫秒） */
    this.hits = new Map();
  }

  /** 丢弃窗口外的旧记录；返回当前窗口内的记录数组。 */
  prune(key, nowMs = this.now()) {
    const entries = this.hits.get(key);
    if (!entries) return [];
    const cutoff = nowMs - this.windowMs;
    let drop = 0;
    while (drop < entries.length && entries[drop] <= cutoff) drop += 1;
    if (drop > 0) entries.splice(0, drop);
    if (entries.length === 0) this.hits.delete(key);
    return entries;
  }

  /**
   * 仅检查，不记录本次尝试。
   * @returns {{limited: false} | {limited: true, retryAfterSec: number}}
   */
  check(key) {
    const nowMs = this.now();
    const entries = this.prune(key, nowMs);
    if (entries.length < this.max) return { limited: false };
    // 需等 (count - max + 1) 条旧记录滑出窗口后才允许下一次尝试。
    const index = entries.length - this.max;
    const retryAfterMs = entries[index] + this.windowMs - nowMs;
    return { limited: true, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
  }

  /** 记录一次尝试（在 check 未限流后调用）。 */
  consume(key) {
    const nowMs = this.now();
    const entries = this.prune(key, nowMs);
    entries.push(nowMs);
    this.hits.set(key, entries);
  }

  /** 清空某 key 的连续失败记录（成功登录时调用）。 */
  reset(key) {
    this.hits.delete(key);
  }

  /** 清理全部已过期 key，供定期清理/测试调用。 */
  sweep() {
    const nowMs = this.now();
    for (const key of [...this.hits.keys()]) this.prune(key, nowMs);
  }
}
