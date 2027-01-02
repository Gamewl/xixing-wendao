#!/usr/bin/env node
/**
 * 《西行问道》战斗音效程序化合成器（issue #1 · 打斗表现体系 §3）
 * ============================================================================
 * 用途：
 *   不依赖任何外部采样、第三方素材或 npm 依赖，纯 Node.js 用参数化 DSP 合成 190 条
 *   原创战斗音效，落盘为 22050Hz / 单声道 / 16-bit PCM WAV：
 *     assets/audio/combat/<id>.wav
 *
 * 用法：
 *   node scripts/generate-combat-sfx.mjs                  # 生成全部 WAV 并自检
 *   node scripts/generate-combat-sfx.mjs --write-manifest # 另外把 combatSfx/combatLicense 同步到 config/audio_manifest.json
 *
 * 确定性：
 *   不使用 Math.random / 时间戳；每个 ID 用 FNV-1a 哈希出固定种子，噪声层再按声部序号派生。
 *   相同 Node 版本与脚本 → 逐字节一致的 WAV（脚本末尾打印全体 SHA-256 摘要）。
 *
 * 组织：
 *   1) 基础 DSP：正弦 / 方波 / 三角 / 锯齿 / 脉冲 / 白噪 / 粉噪 / 棕噪、PolyBLEP 抗混叠、
 *      TPT 状态变量滤波（低通/高通/带通扫频）、ADSR / 打击 / 涨落 / 起势包络、滑音、颤音、
 *      频率调制（FM）、震音、失谐；
 *   2) 乐器化封装：whoosh（破风）、thump（冲击）、bell（钟磬）、ping（晶铃）、metal（金属）、
 *      gong（锣）、growl（妖吼）、chord（和声）、chimeRun（音阶铃）、shimmer（碎光）、
 *      crackle（火裂）、bubbles（水泡）、riser（起势）、click（点击）、rattle（骨节/振响）；
 *   3) 配方表：
 *      - 我方普攻 20：唐僧（九环锡杖）/ 孙悟空（金箍棒）/ 白龙马（银鬃冲阵）/ 猪八戒（九齿钉钯）/ 沙僧（降妖宝杖），
 *        每人 1→4 段位由轻到重、更亮也更沉；
 *      - 敌方普攻 11：human/demon/beast/dragon/bird/tree/insect/snake/undead/celestial/spirit；
 *      - 我方签名 43：20 技能 + 18 宝物（旧 9 + V2.4 新增 9）+ 2 主动神通 + 3 主动道具；
 *      - 敌方技能签名 80（既有 11 + issue #4 M3 音色族配方 69）；
 *      - 通用分工音 25（起手/命中/受击/格挡/闪避/护盾/治疗/复活/灼烧/眩晕/封印/增益/减益/守护/防御/反击/落空/阵亡/被擒/绝技）；
 *      - Boss 入场补充 4：红孩儿 / 黄眉怪 / 赛太岁 / 九灵元圣。
 *   每条配方只写该 ID 的声部与时序；音高、时长、增益、滤波、噪声种子全部在脚本内可复现。
 *   所有声音使用独立 ID、独立参数与独立噪声纹理，最终归一化到 PEAK_TARGET 并做首尾淡入淡出，避免削波与爆音。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// 常量与基础工具
// ---------------------------------------------------------------------------

const SAMPLE_RATE = 22050;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8;
const TAU = Math.PI * 2;
/** 归一化峰值：0.84 → int16 峰值约 27524，距离满刻度留足余量。 */
const PEAK_TARGET = 0.84;
/** 单条音效时长边界（秒）：常规 0.2–0.9；Boss 入场约 1.0。 */
const MIN_DURATION = 0.2;
const MAX_DURATION = 0.9;
const BOSS_ENTER_MIN = 0.9;
const BOSS_ENTER_MAX = 1.1;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'assets', 'audio', 'combat');
const MANIFEST_PATH = path.join(ROOT, 'config', 'audio_manifest.json');

/** 授权说明：与 config/audio_manifest.json 顶层 combatLicense 保持一致。 */
export const COMBAT_LICENSE = {
  status: '原创（程序化合成）',
  source: 'scripts/generate-combat-sfx.mjs',
  note: '无外部采样/无第三方版权素材；全部 190 条由 scripts/generate-combat-sfx.mjs 确定性程序化合成（V2.4 新增 9 件宝物签名音；V2.4.2 并入 20 技能/7 形态/80 敌技签名音）',
};

/** manifest role 允许集合（与 configValidation.validateAudioManifest 同步）。 */
export const COMBAT_SFX_ROLES = [
  'attack',
  'signature',
  'cast',
  'hit',
  'hurt',
  'block',
  'perfect-block',
  'dodge',
  'shield',
  'heal',
  'revive',
  'dot',
  'status',
  'buff',
  'debuff',
  'guard',
  'defend',
  'counter',
  'miss',
  'death',
  'captured',
  'boss',
  'whoosh',
];

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function fnv1a(text) {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/** mulberry32：小而稳定的确定性 PRNG，仅用于噪声与节奏微抖动。 */
function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// 波形与滤波器
// ---------------------------------------------------------------------------

function polyBlep(phase, dt) {
  if (dt <= 0) return 0;
  if (phase < dt) {
    const x = phase / dt;
    return x + x - x * x - 1;
  }
  if (phase > 1 - dt) {
    const x = (phase - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

/** 基础周期波：sine / triangle / square / saw / pulse（方波与锯齿使用 PolyBLEP 降混叠）。 */
function waveform(wave, phase, dt) {
  switch (wave) {
    case 'sine':
      return Math.sin(TAU * phase);
    case 'triangle':
      return phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
    case 'square': {
      let v = phase < 0.5 ? 1 : -1;
      v += polyBlep(phase, dt);
      v -= polyBlep((phase + 0.5) % 1, dt);
      return v * 0.7;
    }
    case 'saw':
      return 2 * phase - 1 - polyBlep(phase, dt);
    case 'pulse': {
      let v = phase < 0.25 ? 1 : -1;
      v += polyBlep(phase, dt);
      v -= polyBlep((phase + 0.75) % 1, dt);
      return v * 0.62;
    }
    default:
      return 0;
  }
}

/** 噪声发生器：白噪 / 粉噪（Paul Kellet 经济型）/ 棕噪（泄漏积分）。 */
function makeNoise(rng, kind) {
  if (kind === 'pink') {
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    return () => {
      const white = rng() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      return (b0 + b1 + b2 + white * 0.1848) * 0.45;
    };
  }
  if (kind === 'brown') {
    let last = 0;
    return () => {
      const white = rng() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      return last * 3.2;
    };
  }
  return () => rng() * 2 - 1;
}

/** TPT 状态变量滤波器（低通 / 高通 / 带通），可逐块更新截止频率实现扫频。 */
function makeFilter() {
  let ic1 = 0;
  let ic2 = 0;
  let k = 1;
  let a1 = 1;
  let a2 = 0;
  let a3 = 0;
  return {
    set(freq, q) {
      const fc = clamp(freq, 20, SAMPLE_RATE * 0.45);
      const g = Math.tan((Math.PI * fc) / SAMPLE_RATE);
      k = 1 / Math.max(0.3, q);
      a1 = 1 / (1 + g * (g + k));
      a2 = g * a1;
      a3 = g * a2;
    },
    process(x, type) {
      const v3 = x - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      if (type === 'highpass') return x - k * v1 - v2;
      if (type === 'bandpass') return v1 * k;
      return v2;
    },
  };
}

function sweepValue(spec, u, glide = 'exp') {
  if (!Array.isArray(spec)) return spec;
  const [from, to] = spec;
  const k = clamp(u, 0, 1);
  if (glide === 'lin') return lerp(from, to, k);
  return from > 0 && to > 0 ? from * Math.pow(to / from, k) : lerp(from, to, k);
}

// ---------------------------------------------------------------------------
// 包络
// ---------------------------------------------------------------------------

/**
 * 包络类型：
 * - perc：起音 + 指数衰减（打击/拨弦/点触）；
 * - adsr：attack / decay / sustain / release；
 * - swell：对称涨落 sin(πu)^power（破风、妖吼、氛围）；
 * - rise：渐强到顶再快速收束（蓄力、起势、上扫）；
 * - fall：快速起音后渐弱（吸摄、坠落、余韵）。
 */
function envelopeValue(kind, t, u, dur, params) {
  const { attack, decay, sustain, release, curve, power } = params;
  if (kind === 'adsr') {
    const r = Math.min(Math.max(release, 0), dur * 0.5);
    const a = Math.min(Math.max(attack, 0.0005), Math.max(0.0005, dur - r));
    const d = Math.min(Math.max(decay, 0), Math.max(0, dur - r - a));
    const s = clamp(sustain, 0, 1);
    if (t < a) return t / a;
    if (t < a + d) return d <= 0 ? 1 : lerp(1, s, (t - a) / d);
    if (t < dur - r) return s;
    return r <= 0 ? s : s * Math.max(0, (dur - t) / r);
  }
  if (kind === 'swell') {
    return Math.pow(Math.sin(Math.PI * clamp(u, 0, 1)), Math.max(0.2, power));
  }
  if (kind === 'rise') {
    const ramp = Math.pow(clamp(u, 0, 1), Math.max(0.2, power));
    return u > 0.94 ? ramp * Math.max(0, (1 - u) / 0.06) : ramp;
  }
  if (kind === 'fall') {
    const base = Math.pow(1 - clamp(u, 0, 1), Math.max(0.2, power));
    return u < 0.03 ? base * (u / 0.03) : base;
  }
  if (kind === 'gate') {
    const a = Math.max(0.001, attack);
    const r = Math.max(0.001, release);
    if (t < a) return t / a;
    if (t > dur - r) return Math.max(0, (dur - t) / r);
    return 1;
  }
  // 默认 perc：起音后按 exp(-curve·k) 衰减
  const a = Math.min(Math.max(attack, 0.0005), dur * 0.5);
  if (t < a) return t / a;
  const k = (t - a) / Math.max(0.001, dur - a);
  return Math.exp(-Math.max(0.1, curve) * k);
}

// ---------------------------------------------------------------------------
// 核心声部渲染
// ---------------------------------------------------------------------------

/**
 * 向浮点缓冲叠加一个声部。
 * 支持：wave 波形/噪声、freq 定音或 [起,止] 滑音、env 包络、vibrato 颤音、fm 调频、
 *       tremolo 震音、filter 滤波扫频、detuneCents 失谐。
 */
function addTone(buf, opts) {
  const {
    wave = 'sine',
    start = 0,
    dur = 0.2,
    freq = 440,
    freqEnd,
    glide = 'exp',
    gain = 0.5,
    env = 'perc',
    attack = 0.004,
    decay = 0.08,
    sustain = 0.6,
    release = 0.04,
    curve = 5,
    power = 1.6,
    vibrato = null,
    fm = null,
    tremolo = null,
    filter = null,
    detuneCents = 0,
    seed = 1,
  } = opts;

  const i0 = Math.max(0, Math.round(start * SAMPLE_RATE));
  const n = Math.min(buf.length - i0, Math.max(1, Math.round(dur * SAMPLE_RATE)));
  if (n <= 0 || i0 >= buf.length) return;
  const totalDur = n / SAMPLE_RATE;
  const isNoise = wave === 'noise' || wave === 'pink' || wave === 'brown';
  const rng = mulberry32((seed >>> 0) || 1);
  const noise = isNoise ? makeNoise(rng, wave) : null;

  let f0 = Array.isArray(freq) ? freq[0] : freq;
  let f1 = freqEnd ?? (Array.isArray(freq) ? freq[1] : f0);
  if (detuneCents) {
    const mul = 2 ** (detuneCents / 1200);
    f0 *= mul;
    f1 *= mul;
  }
  if (!isNoise) {
    f0 = clamp(f0, 20, SAMPLE_RATE * 0.45);
    f1 = clamp(f1, 20, SAMPLE_RATE * 0.45);
  }

  let phase = 0;
  let modPhase = 0;
  const vibRate = vibrato?.rate ?? 5;
  const vibDepth = vibrato?.depth ?? 0;
  const vibDelay = vibrato?.delay ?? 0;
  const fmRatio = fm?.ratio ?? 2;
  const fmIndex = fm?.index ?? 0;
  const fmDecay = fm?.decay ?? 0;
  const tremRate = tremolo?.rate ?? 6;
  const tremDepth = tremolo?.depth ?? 0.5;
  const tremPhase = tremolo?.phase ?? 0;
  const filterFreq = filter?.freq ?? 1200;
  const filterGlide = filter?.glide ?? 'exp';
  const fType = filter?.type ?? 'lowpass';
  const svf = filter ? makeFilter() : null;
  if (svf) svf.set(sweepValue(filterFreq, 0, filterGlide), filter.q ?? 0.9);

  for (let j = 0; j < n; j += 1) {
    const t = j / SAMPLE_RATE;
    const u = j / Math.max(1, n - 1);
    let amp = envelopeValue(env, t, u, totalDur, { attack, decay, sustain, release, curve, power });

    let s = 0;
    if (isNoise) {
      s = noise();
    } else {
      let f = sweepValue([f0, f1], u, glide);
      if (vibDepth && t >= vibDelay) f *= 1 + vibDepth * Math.sin(TAU * vibRate * (t - vibDelay));
      f = clamp(f, 20, SAMPLE_RATE * 0.45);
      const dt = f / SAMPLE_RATE;
      if (fm) {
        modPhase += (f * fmRatio) / SAMPLE_RATE;
        modPhase -= Math.floor(modPhase);
        const idx = fmIndex * (fmDecay ? Math.exp(-fmDecay * u) : 1);
        s = Math.sin(TAU * (phase + idx * Math.sin(TAU * modPhase)));
      } else {
        s = waveform(wave, phase, dt);
      }
      phase += dt;
      phase -= Math.floor(phase);
    }

    if (svf) {
      if ((j & 15) === 0) svf.set(sweepValue(filterFreq, u, filterGlide), filter.q ?? 0.9);
      s = svf.process(s, fType);
    }

    if (tremDepth) amp *= 1 - tremDepth + tremDepth * (0.5 + 0.5 * Math.sin(TAU * tremRate * t + tremPhase));
    buf[i0 + j] += s * amp * gain;
  }
}

/**
 * 混音上下文：持有单条音效的缓冲、确定性随机源与声部计数。
 * 每个声部用 baseSeed + 声部序号派生种子，保证同一 ID 的噪声纹理由合成顺序唯一确定。
 */
class Mixer {
  constructor(id, duration, seedOffset = 0) {
    this.id = id;
    this.duration = duration;
    this.length = Math.round(duration * SAMPLE_RATE);
    this.samples = new Float32Array(this.length);
    this.baseSeed = (fnv1a(id) + Math.imul((seedOffset + 1) >>> 0, 0x85ebca6b)) >>> 0;
    this.rng = mulberry32(this.baseSeed || 1);
    this.voices = 0;
    this.maxEnd = 0;
  }

  rand() {
    return this.rng();
  }

  tone(opts) {
    const end = (opts.start ?? 0) + (opts.dur ?? 0.2);
    if (end > this.maxEnd) this.maxEnd = end;
    this.voices += 1;
    const seed = opts.seed ?? (this.baseSeed + Math.imul(this.voices, 0x9e3779b1)) >>> 0;
    addTone(this.samples, { ...opts, seed });
  }
}

// ---------------------------------------------------------------------------
// 乐器化封装（全部建立在 Mixer.tone 之上）
// ---------------------------------------------------------------------------

/** 破风：带通粉噪/白噪扫频 + 对称涨落包络。 */
function whoosh(m, { start = 0, dur = 0.24, gain = 0.7, from = 600, to = 2600, q = 1.5, color = 'pink', env = 'swell', power = 1.6, attack = 0.004, release = 0.02, curve = 4 } = {}) {
  m.tone({ wave: color, start, dur, gain, env, power, attack, release, curve, filter: { type: 'bandpass', freq: [from, to], q } });
}

/** 起势：上扫带通噪声（渐强到顶快速收束）。 */
function riser(m, { start = 0, dur = 0.4, gain = 0.6, from = 300, to = 2400, q = 1.2, color = 'pink', power = 1.5 } = {}) {
  m.tone({ wave: color, start, dur, gain, env: 'rise', power, filter: { type: 'bandpass', freq: [from, to], q } });
}

/** 冲击/闷响：下滑正弦 + 瞬态噪声点击，可叠低频滤波。 */
function thump(m, { start = 0, dur = 0.24, gain = 0.8, freq = 140, freqEnd = 46, curve = 3.4, click = 0.4, clickFreq = 1500, filterFreq = 520, attack = 0.0018 } = {}) {
  if (start >= m.duration) return;
  const d = Math.min(dur, m.duration - start);
  m.tone({ wave: 'sine', start, dur: d, gain, freq: [freq, freqEnd], env: 'perc', attack, curve, filter: { type: 'lowpass', freq: filterFreq, q: 0.8 } });
  if (click > 0) {
    const cd = Math.min(0.05, d * 0.5);
    m.tone({ wave: 'noise', start, dur: cd, gain: gain * click, env: 'perc', attack: 0.0006, curve: 7, filter: { type: 'bandpass', freq: [clickFreq * 0.7, clickFreq * 1.8], q: 0.8 } });
  }
}

/** 短促点击：带通噪声脉冲（齿、骨、蹄、机关等）。 */
function click(m, { start = 0, dur = 0.028, gain = 0.4, freq = 2000, q = 1.0, color = 'noise' } = {}) {
  if (start >= m.duration) return;
  const d = Math.min(dur, m.duration - start);
  m.tone({ wave: color, start, dur: d, gain, env: 'perc', attack: 0.0005, curve: 8, filter: { type: 'bandpass', freq: [Math.min(freq * 0.7, 9000), Math.min(freq * 1.7, 9800)], q } });
}

/**
 * 钟磬：非谐分音叠加 + 敲击噪声。
 * partials 项为 [频率比, 相对增益, 衰减倍率?]；默认是偏亮的铜钟/锡杖音色。
 */
function bell(m, { start = 0, freq = 880, dur = 0.4, gain = 0.34, decay = 4.4, partials = null } = {}) {
  if (start >= m.duration) return;
  const list = partials ?? [[1, 1, 1], [2.0, 0.38, 1.15], [2.76, 0.25, 1.35], [5.4, 0.13, 1.9], [8.93, 0.07, 2.4]];
  for (const [ratio, rel, dScale = 1] of list) {
    const f = freq * ratio;
    if (f >= SAMPLE_RATE * 0.44) continue;
    const pd = Math.min(m.duration - start, dur * (0.72 + 0.28 / Math.sqrt(ratio)));
    if (pd <= 0) continue;
    m.tone({ wave: 'sine', start, dur: pd, gain: gain * rel, freq: f, env: 'perc', attack: 0.0016, curve: decay * dScale });
  }
  const strikeDur = Math.min(0.028, dur * 0.25, Math.max(0.004, m.duration - start));
  m.tone({ wave: 'noise', start, dur: strikeDur, gain: gain * 0.22, env: 'perc', attack: 0.0005, curve: 8, filter: { type: 'bandpass', freq: [Math.min(freq * 2.4, 6500), Math.min(freq * 5.2, 9000)], q: 1.2 } });
}

/** 晶铃：清亮短音（少量安全 FM + 非谐泛音），用于闪避/格挡/变化/灵光类。 */
function ping(m, { start = 0, freq = 1568, dur = 0.3, gain = 0.26, decay = 5.5, ratio = 3.01, index = 2.4 } = {}) {
  if (start >= m.duration) return;
  const d = Math.min(dur, m.duration - start);
  const maxF = SAMPLE_RATE * 0.44;
  // 限制 FM 边带不过奈奎斯特，高频音符自动退化为纯净正弦 + 非谐泛音。
  const safeIndex = Math.min(Math.max(index, 0), Math.max(0, (maxF - freq) / (Math.max(1, freq) * ratio) - 1));
  if (safeIndex > 0.05) {
    m.tone({ wave: 'sine', start, dur: d, gain, freq, env: 'perc', attack: 0.001, curve: decay, fm: { ratio, index: safeIndex, decay: 3.2 } });
  } else {
    m.tone({ wave: 'sine', start, dur: d, gain, freq, env: 'perc', attack: 0.001, curve: decay });
  }
  for (const [pr, pg, ds] of [[2.76, 0.3, 1.2], [5.4, 0.15, 1.6]]) {
    const f = freq * pr;
    if (f >= maxF) continue;
    m.tone({ wave: 'sine', start, dur: d * 0.85, gain: gain * pg, freq: f, env: 'perc', attack: 0.0012, curve: decay * ds });
  }
}

/** 金属敲击：非谐分音簇 + 金属噪声瞬态（兵器、铁钯、金铙等）。 */
function metal(m, { start = 0, freq = 500, dur = 0.22, gain = 0.3, decay = 5.5, partials = [1, 2.13, 3.42, 4.9], strike = 0.5, spread = 0.0015 } = {}) {
  if (start >= m.duration) return;
  partials.forEach((ratio, i) => {
    const f = freq * ratio;
    if (f >= SAMPLE_RATE * 0.44) return;
    const pd = Math.min(m.duration - start, dur * (0.82 + 0.18 / Math.sqrt(ratio)));
    if (pd <= 0) return;
    m.tone({
      wave: 'sine',
      start: start + i * spread,
      dur: pd,
      gain: gain * Math.pow(0.82, i),
      freq: f * (i % 2 ? 1.004 : 0.998),
      env: 'perc',
      attack: 0.001,
      curve: decay + i * 0.7,
      vibrato: i > 2 ? { rate: 12 + i * 3, depth: 0.002 } : null,
    });
  });
  if (strike > 0) {
    m.tone({ wave: 'noise', start, dur: Math.min(0.03, dur * 0.35), gain: gain * strike, env: 'perc', attack: 0.0005, curve: 8, filter: { type: 'bandpass', freq: [Math.min(freq * 2, 7000), Math.min(freq * 5.5, 9500)], q: 1.0 } });
  }
}

/** 锣/大钟：低基频 + 非谐泛音 + 拍频颤动，用于 Boss 入场与重招落点。 */
function gong(m, { start = 0, freq = 110, dur = 0.8, gain = 0.4, decay = 2.2 } = {}) {
  if (start >= m.duration) return;
  const partials = [[0.5, 0.32, 0.75], [1, 1, 1], [1.48, 0.44, 1.15], [2.03, 0.36, 1.3], [2.52, 0.27, 1.5], [3.16, 0.19, 1.8], [4.37, 0.12, 2.1], [5.83, 0.07, 2.4]];
  for (const [ratio, rel, dScale] of partials) {
    const f = freq * ratio;
    if (f >= SAMPLE_RATE * 0.44) continue;
    const pd = Math.min(m.duration - start, dur * (0.68 + 0.32 / Math.sqrt(ratio)));
    if (pd <= 0) continue;
    m.tone({ wave: 'sine', start: start + (ratio > 2 ? 0.006 : 0), dur: pd, gain: gain * rel, freq: f, env: 'perc', attack: 0.003, curve: decay * dScale, vibrato: ratio > 1.3 ? { rate: 2.1 + ratio * 0.8, depth: 0.003 } : null });
  }
  m.tone({ wave: 'noise', start, dur: Math.min(0.06, m.duration - start), gain: gain * 0.26, env: 'perc', attack: 0.001, curve: 6, filter: { type: 'bandpass', freq: [Math.min(freq * 5, 9000), Math.min(freq * 12, 9600)], q: 1.0 } });
}

/** 妖吼/兽吼：锯齿基音 + 失谐五度层 + 粉噪喉息 + 粗糙震音 + 低通扫频。 */
function growl(m, { start = 0, dur = 0.5, gain = 0.6, freq = 95, freqEnd = 68, wave = 'saw', filter = [460, 180], vibrato = { rate: 14, depth: 0.07 }, rough = 0.5, roughRate = 24, noise = 0.4, noiseFrom = 240, noiseTo = 820 } = {}) {
  if (start >= m.duration) return;
  const d = Math.min(dur, m.duration - start);
  m.tone({ wave, start, dur: d, gain, freq: [freq, freqEnd], env: 'swell', power: 1.15, attack: 0.03, release: 0.08, vibrato, tremolo: { rate: roughRate, depth: rough }, filter: { type: 'lowpass', freq: [filter[0], filter[1]], q: 1.2 } });
  m.tone({ wave, start: start + 0.012, dur: d * 0.94, gain: gain * 0.5, freq: [freq * 1.5, freqEnd * 1.48], env: 'swell', power: 1.3, attack: 0.04, release: 0.08, vibrato: { rate: vibrato.rate * 0.82, depth: vibrato.depth * 0.8 }, filter: { type: 'lowpass', freq: [filter[0] * 1.35, filter[1] * 1.3], q: 1.0 } });
  if (noise > 0) {
    m.tone({ wave: 'pink', start, dur: d, gain: gain * noise, env: 'swell', power: 1.4, filter: { type: 'bandpass', freq: [noiseFrom, noiseTo], q: 0.9 } });
  }
}

/** 和声垫：多音叠加、左右失谐、慢起慢收（治疗/守护/复活/圣光）。 */
function chord(m, { start = 0, notes, dur = 0.6, gain = 0.14, attack = 0.05, release = 0.2, detune = 4, env = 'adsr', wave = 'sine', vibrato = null } = {}) {
  if (start >= m.duration) return;
  const d = Math.min(dur, m.duration - start);
  notes.forEach((freq, i) => {
    m.tone({ wave, start: start + i * 0.005, dur: d, gain: gain * (i === 0 ? 1 : 0.72), freq, env, attack, decay: 0.1, sustain: 0.68, release, vibrato, detuneCents: i % 2 ? detune : -detune });
  });
}

/** 音阶铃：按节奏型连续奏出若干晶铃或铜铃（变化/灵光/法宝/增益）。 */
function chimeRun(m, { start = 0, notes, step = 0.06, dur = 0.3, gain = 0.24, style = 'bell', decay = 4.6, fmRatio = 3.01, fmIndex = 2.0 } = {}) {
  notes.forEach((freq, i) => {
    const at = start + i * step;
    if (at >= m.duration) return;
    const g = gain * (i === notes.length - 1 ? 1.2 : 0.85 + (i / Math.max(1, notes.length)) * 0.15);
    if (style === 'ping') ping(m, { start: at, freq, dur, gain: g, decay, ratio: fmRatio, index: fmIndex });
    else bell(m, { start: at, freq, dur, gain: g, decay });
  });
}

/** 碎光：随机高音晶铃群，用于变化/治疗/法宝余韵（不抢主音）。 */
function shimmer(m, { start = 0, dur = 0.24, gain = 0.12, base = 1800, count = 5, spread = 0.035 } = {}) {
  for (let i = 0; i < count; i += 1) {
    const at = start + (i / count) * dur + m.rand() * spread;
    const f = base * (1 + i * 0.16) * (1 + (m.rand() - 0.5) * 0.05);
    ping(m, { start: at, freq: f, dur: 0.16 + m.rand() * 0.1, gain: gain * (0.6 + m.rand() * 0.6), decay: 6.5, ratio: 2.4, index: 1.6 });
  }
}

/** 火裂：稀疏高带通噪声爆点（火焰、焚风、余烬）。 */
function crackle(m, { start = 0, dur = 0.4, count = 12, gain = 0.45, minFreq = 1500, maxFreq = 6000, spread = 0.9 } = {}) {
  for (let i = 0; i < count; i += 1) {
    const at = start + m.rand() * dur * spread;
    if (at >= m.duration) continue;
    const cd = 0.005 + m.rand() * 0.02;
    const f = lerp(minFreq, maxFreq, m.rand());
    const g = gain * (0.35 + m.rand() * 0.65);
    m.tone({ wave: 'noise', start: at, dur: Math.min(cd, m.duration - at), gain: g, env: 'perc', attack: 0.0005, curve: 8, filter: { type: 'bandpass', freq: [Math.min(f * 0.7, 9000), Math.min(f * 1.6, 9800)], q: 0.9 } });
  }
}

/** 水泡：一串上扬短滑音（劈波、净瓶、化龙、翻江）。 */
function bubbles(m, { start = 0, count = 6, span = 0.3, gain = 0.2, freq = 480, rise = 1.8, dur = 0.06 } = {}) {
  for (let i = 0; i < count; i += 1) {
    const at = start + (i / count) * span + m.rand() * 0.018;
    if (at >= m.duration) continue;
    const f = freq * (0.65 + m.rand() * 0.9) * (1 + i * 0.06);
    m.tone({ wave: 'sine', start: at, dur: Math.min(dur * (0.75 + m.rand() * 0.6), m.duration - at), gain: gain * (0.55 + m.rand() * 0.45), freq: [f, f * rise * (0.95 + m.rand() * 0.1)], env: 'perc', attack: 0.002, curve: 5, filter: { type: 'lowpass', freq: 3200, q: 0.8 } });
  }
}

/** 骨节/铃串/碎响：按节奏型触发的一串干点击（亡魂、虫群、机关）。 */
function rattle(m, { start = 0, count = 6, gap = 0.05, jitter = 0.006, dur = 0.045, gain = 0.35, freq = 640, freqEnd = 320, noise = 0.3, noiseFreq = 2400 } = {}) {
  for (let i = 0; i < count; i += 1) {
    const at = start + i * gap + m.rand() * jitter;
    if (at >= m.duration) continue;
    m.tone({ wave: 'triangle', start: at, dur: Math.min(dur * (0.8 + m.rand() * 0.4), m.duration - at), gain: gain * (0.7 + m.rand() * 0.4), freq: [freq * (1 - i * 0.02), freqEnd], env: 'perc', attack: 0.0008, curve: 8, filter: { type: 'bandpass', freq: [freq * 1.4, freq * 3.4], q: 2.2 } });
    if (noise > 0) click(m, { start: at, dur: 0.018, gain: gain * noise, freq: noiseFreq + i * 80, q: 1.3 });
  }
}

// ---------------------------------------------------------------------------
// 我方普攻（5 人 × 1–4 段位）：角色音色由武器决定，段位递增时长/亮度/重量
// ---------------------------------------------------------------------------

/** 唐僧·九环锡杖：清亮铜铃 + 环串细碎叮当；段位越高钟体越厚、低频托底越沉。 */
function buildTangAttack(m, tier, dur) {
  const k = (tier - 1) / 3;
  const base = 1040 + tier * 90;
  whoosh(m, { start: 0.012, dur: Math.min(0.2, dur * 0.38), gain: 0.5 + 0.35 * k, from: 900 + 300 * k, to: 3000 + 800 * k, q: 1.3 });
  const hitAt = 0.055 + 0.01 * k;
  bell(m, { start: hitAt, freq: base, dur: Math.min(dur - hitAt, 0.24 + 0.18 * k), gain: 0.5 + 0.2 * k, decay: 4.6 - 0.5 * k, partials: [[1, 1, 1], [1.5, 0.28, 1.1], [2.0, 0.42, 1.2], [2.76, 0.3, 1.5], [5.4, 0.16, 2.0], [8.93, 0.08, 2.6]] });
  // 九环：随段位增加的细碎环响
  for (let i = 0; i < tier + 1; i += 1) {
    const jf = base * (1.9 + i * 0.21 + 0.05 * m.rand());
    ping(m, { start: hitAt + 0.018 + i * (0.022 + 0.01 * k), freq: jf, dur: 0.12 + 0.04 * k, gain: 0.11 + 0.03 * k, decay: 7, ratio: 2.4, index: 1.6 });
  }
  thump(m, { start: hitAt, dur: 0.14 + 0.12 * k, gain: 0.16 + 0.42 * k, freq: 150 + 20 * k, freqEnd: 62, curve: 3.6, click: 0.25 + 0.15 * k, clickFreq: 1500 });
  if (tier >= 3) {
    m.tone({ wave: 'sine', start: hitAt + 0.02, dur: 0.24 + 0.1 * k, gain: 0.1 + 0.06 * k, freq: [base * 2.2, base * 3.1], env: 'swell', power: 1.4, vibrato: { rate: 8, depth: 0.01 } });
  }
  if (tier === 4) gong(m, { start: hitAt, freq: 165, dur: Math.min(dur - hitAt, 0.58), gain: 0.3, decay: 2.8 });
}

/** 孙悟空·如意金箍棒：高速破风 + 木铁交击的脆响；段位越高连击段数越多、末击越重。 */
function buildWukongAttack(m, tier, dur) {
  const k = (tier - 1) / 3;
  const spacing = 0.055 + 0.012 * k;
  for (let i = 0; i < tier; i += 1) {
    const at = 0.04 + i * spacing;
    const isLast = i === tier - 1;
    const f = 760 + 90 * k + i * 24;
    whoosh(m, { start: at, dur: 0.11 + 0.04 * k, gain: 0.55 + 0.15 * k, from: 700 + 150 * k, to: 3400 + 600 * k, q: 1.5 });
    m.tone({ wave: 'triangle', start: at + 0.035, dur: 0.1 + 0.04 * k, gain: 0.42 + 0.12 * k, freq: [f, f * 0.46], env: 'perc', attack: 0.0012, curve: 6.5 });
    click(m, { start: at + 0.033, dur: 0.035 + 0.012 * k, gain: 0.55 + 0.15 * k, freq: 2300 + 400 * k, q: 0.9 });
    thump(m, { start: at + 0.035, dur: 0.13 + 0.07 * k, gain: (isLast ? 0.55 : 0.28) + 0.25 * k, freq: 140 + 16 * k, freqEnd: 58, click: 0.2, clickFreq: 1800 });
    if (isLast) metal(m, { start: at + 0.035, freq: 880 + 80 * k, dur: 0.2 + 0.1 * k, gain: 0.18 + 0.12 * k, decay: 6, partials: [1, 2.4, 3.7, 5.2] });
  }
  if (tier >= 3) whoosh(m, { start: 0.06, dur: 0.28 + 0.06 * k, gain: 0.35 + 0.1 * k, from: 1800, to: 500, q: 0.9 });
  if (tier === 4) {
    gong(m, { start: 0.04 + 3 * spacing + 0.035, freq: 155, dur: Math.min(dur - 0.24, 0.4), gain: 0.26, decay: 3.2 });
    ping(m, { start: 0.04 + 3 * spacing + 0.04, freq: 1760, dur: 0.26, gain: 0.16, decay: 6.5 });
  }
}

/** 猪八戒·九齿钉钯：重铁拖耙的粗粝摩擦 + 多齿铁响 + 深沉砸地；段位越高越长越沉。 */
function buildBajieAttack(m, tier, dur) {
  const k = (tier - 1) / 3;
  whoosh(m, { start: 0.01, dur: 0.2 + 0.12 * k, gain: 0.75 + 0.2 * k, from: 2400 + 500 * k, to: 380, q: 1.0, env: 'swell', power: 1.3 });
  m.tone({ wave: 'noise', start: 0.02, dur: 0.14 + 0.1 * k, gain: 0.5 + 0.2 * k, env: 'swell', power: 1.2, tremolo: { rate: 34 + 5 * k, depth: 0.9 }, filter: { type: 'bandpass', freq: [1900 + 300 * k, 520], q: 2.2 } });
  const at = 0.075 + 0.02 * k;
  thump(m, { start: at, dur: 0.2 + 0.12 * k, gain: 0.75 + 0.2 * k, freq: 110 + 12 * k, freqEnd: 42, curve: 3.2, click: 0.45, clickFreq: 900 });
  for (let i = 0; i < 3 + tier; i += 1) {
    metal(m, { start: at + i * (0.012 + 0.004 * k), freq: 360 + i * 83 + tier * 22, dur: 0.16 + 0.08 * k, gain: 0.15 + 0.08 * k, decay: 6.5, partials: [1, 2.73, 4.15, 5.92], strike: 0.3 });
  }
  if (tier >= 3) {
    m.tone({ wave: 'triangle', start: at + 0.01, dur: 0.24 + 0.1 * k, gain: 0.24 + 0.1 * k, freq: [230, 92], env: 'perc', attack: 0.004, curve: 4, filter: { type: 'lowpass', freq: 900, q: 1.0 } });
  }
  if (tier === 4) gong(m, { start: at, freq: 88, dur: Math.min(dur - at, 0.6), gain: 0.42, decay: 2.6 });
}

/** 沙僧·降妖宝杖：浑厚木石闷响 + 杖头铁箍轻磕 + 低棕噪余震；比悟空沉、比八戒润。 */
function buildShasengAttack(m, tier, dur) {
  const k = (tier - 1) / 3;
  whoosh(m, { start: 0.015, dur: 0.15 + 0.08 * k, gain: 0.42 + 0.22 * k, from: 380 + 60 * k, to: 1500 + 400 * k, q: 1.2, power: 1.5 });
  const at = 0.055 + 0.01 * k;
  m.tone({ wave: 'triangle', start: at, dur: 0.16 + 0.1 * k, gain: 0.6 + 0.15 * k, freq: [210 + 12 * k, 120], env: 'perc', attack: 0.002, curve: 5, vibrato: { rate: 26, depth: 0.03 } });
  m.tone({ wave: 'sine', start: at, dur: 0.14 + 0.08 * k, gain: 0.35 + 0.1 * k, freq: 330 + 24 * k, env: 'perc', attack: 0.002, curve: 6.5 });
  thump(m, { start: at, dur: 0.18 + 0.12 * k, gain: 0.7 + 0.25 * k, freq: 120 + 10 * k, freqEnd: 48, curve: 3.4, click: 0.35, clickFreq: 1100 });
  metal(m, { start: at + 0.008, freq: 620 + 50 * k, dur: 0.14 + 0.08 * k, gain: 0.14 + 0.07 * k, decay: 7, partials: [1, 2.1, 3.4, 4.9], strike: 0.35 });
  if (tier >= 2) m.tone({ wave: 'brown', start: at + 0.02, dur: 0.22 + 0.1 * k, gain: 0.35 + 0.15 * k, env: 'perc', attack: 0.01, curve: 4, filter: { type: 'lowpass', freq: 260 + 80 * k, q: 0.9 } });
  if (tier === 4) {
    m.tone({ wave: 'sine', start: at, dur: 0.55, gain: 0.45, freq: [70, 38], env: 'perc', attack: 0.004, curve: 2.6 });
    whoosh(m, { start: at + 0.04, dur: 0.4, gain: 0.3, from: 900, to: 250, q: 0.8 });
  }
}

/** 白龙马·银鬃冲阵：马蹄节奏（2→5 踏）+ 渐强风压 + 冲撞落点 + 银色鬃毛泛音。 */
function buildBailongmaAttack(m, tier, dur) {
  const k = (tier - 1) / 3;
  const hooves = tier + 1;
  const gap = 0.058 + 0.012 * k;
  const start = 0.025;
  whoosh(m, { start: 0.01, dur: dur * 0.62, gain: 0.45 + 0.28 * k, from: 420, to: 1900 + 500 * k, q: 1.1, env: 'rise', power: 1.3 });
  m.tone({ wave: 'sine', start: 0.01, dur: dur * 0.6, gain: 0.22 + 0.18 * k, freq: [46, 82 + 20 * k], env: 'rise', power: 1.6 });
  for (let i = 0; i < hooves; i += 1) {
    const at = start + i * gap;
    const strong = i === hooves - 1;
    thump(m, { start: at, dur: 0.09 + 0.03 * k, gain: (strong ? 0.6 : 0.4) + 0.2 * k, freq: 150 + 16 * k, freqEnd: 68, curve: 4.5, click: 0.55, clickFreq: 1250 + 180 * k });
    m.tone({ wave: 'triangle', start: at, dur: 0.06 + 0.02 * k, gain: 0.18 + 0.08 * k, freq: [300 + 30 * k, 170], env: 'perc', attack: 0.0015, curve: 7 });
  }
  const hitAt = start + hooves * gap + 0.015;
  thump(m, { start: hitAt, dur: 0.2 + 0.1 * k, gain: 0.7 + 0.25 * k, freq: 130 + 12 * k, freqEnd: 44, curve: 3.0, click: 0.5, clickFreq: 1600 });
  whoosh(m, { start: hitAt - 0.02, dur: 0.16 + 0.08 * k, gain: 0.6 + 0.2 * k, from: 2600 + 400 * k, to: 600, q: 1.2 });
  bell(m, { start: hitAt, freq: 1320 + 120 * k, dur: 0.2 + 0.12 * k, gain: 0.22 + 0.13 * k, decay: 6.5, partials: [[1, 1, 1], [2.0, 0.35, 1.2], [3.0, 0.22, 1.6], [4.1, 0.12, 2.0]] });
  if (tier >= 3) m.tone({ wave: 'sine', start: hitAt + 0.02, dur: Math.min(0.28, dur - hitAt - 0.02), gain: 0.14 + 0.06 * k, freq: [900, 1750 + 250 * k], env: 'swell', power: 1.2, vibrato: { rate: 9, depth: 0.02 } });
  if (tier === 4) gong(m, { start: hitAt, freq: 96, dur: Math.min(dur - hitAt, 0.5), gain: 0.3, decay: 2.8 });
}

// ---------------------------------------------------------------------------
// 敌方普攻（11 种族）：按体型/元素/材质区分
// ---------------------------------------------------------------------------

/** human：人形妖卒——刀风、钢刃出鞘与轻甲受击。 */
function buildEnemyHuman(m, dur) {
  whoosh(m, { start: 0.01, dur: 0.16, gain: 0.65, from: 2600, to: 700, q: 1.6, color: 'noise' });
  m.tone({ wave: 'saw', start: 0.08, dur: 0.14, gain: 0.26, freq: [1450, 880], env: 'perc', attack: 0.002, curve: 5.5, filter: { type: 'bandpass', freq: [2200, 3200], q: 2.2 } });
  metal(m, { start: 0.115, freq: 760, dur: Math.min(0.22, dur - 0.115), gain: 0.28, decay: 5.5, partials: [1, 2.05, 3.13, 4.7], strike: 0.6 });
  thump(m, { start: 0.12, dur: 0.18, gain: 0.5, freq: 150, freqEnd: 68, curve: 4.5, click: 0.4, clickFreq: 1700 });
}

/** demon：妖魔——低沉妖吼 + 重兵器砸落。 */
function buildEnemyDemon(m, dur) {
  growl(m, { start: 0.02, dur: 0.42, gain: 0.55, freq: 105, freqEnd: 70, filter: [520, 220], vibrato: { rate: 15, depth: 0.08 }, rough: 0.45, roughRate: 28, noise: 0.4, noiseFrom: 250, noiseTo: 850 });
  whoosh(m, { start: 0.12, dur: 0.22, gain: 0.7, from: 1500, to: 320, q: 0.9 });
  thump(m, { start: 0.24, dur: Math.min(0.28, dur - 0.24), gain: 1.0, freq: 120, freqEnd: 38, curve: 3.0, click: 0.55, clickFreq: 1100 });
  metal(m, { start: 0.25, freq: 260, dur: 0.22, gain: 0.18, decay: 6, partials: [1, 2.4, 3.9, 5.5], strike: 0.4 });
}

/** beast：走兽——低吼 + 双爪撕裂 + 扑击闷响。 */
function buildEnemyBeast(m, dur) {
  growl(m, { start: 0.02, dur: 0.34, gain: 0.5, freq: 150, freqEnd: 96, filter: [780, 360], vibrato: { rate: 21, depth: 0.1 }, rough: 0.6, roughRate: 32, noise: 0.3, noiseFrom: 400, noiseTo: 1300 });
  whoosh(m, { start: 0.1, dur: 0.13, gain: 0.7, from: 3200, to: 900, q: 2.0, color: 'noise' });
  whoosh(m, { start: 0.15, dur: 0.13, gain: 0.55, from: 3800, to: 1100, q: 2.2, color: 'noise' });
  thump(m, { start: 0.24, dur: Math.min(0.22, dur - 0.24), gain: 0.7, freq: 140, freqEnd: 56, curve: 3.8, click: 0.45, clickFreq: 1400 });
  m.tone({ wave: 'triangle', start: 0.24, dur: 0.2, gain: 0.24, freq: [240, 110], env: 'perc', curve: 5 });
}

/** dragon：蛟龙——深潜龙吟、翻江水涌与低频压顶。 */
function buildEnemyDragon(m, dur) {
  growl(m, { start: 0.02, dur: 0.64, gain: 0.72, freq: 78, freqEnd: 58, filter: [420, 160], vibrato: { rate: 9, depth: 0.07 }, rough: 0.4, roughRate: 17, noise: 0.5, noiseFrom: 180, noiseTo: 650 });
  whoosh(m, { start: 0.04, dur: 0.56, gain: 0.65, from: 260, to: 1300, q: 0.9, color: 'brown' });
  bubbles(m, { start: 0.12, count: 6, span: 0.36, gain: 0.16, freq: 240, rise: 1.5, dur: 0.07 });
  thump(m, { start: 0.34, dur: Math.min(0.34, dur - 0.34), gain: 0.95, freq: 92, freqEnd: 32, curve: 2.8, click: 0.4, clickFreq: 700 });
}

/** bird：飞禽——三次振翅、尖啸俯冲与利爪点地。 */
function buildEnemyBird(m, dur) {
  for (let i = 0; i < 3; i += 1) whoosh(m, { start: 0.02 + i * 0.085, dur: 0.1, gain: 0.62 - i * 0.06, from: 1100, to: 380, q: 1.0, power: 1.2 });
  m.tone({ wave: 'saw', start: 0.15, dur: 0.2, gain: 0.34, freq: [2500, 1500], env: 'swell', power: 1.2, vibrato: { rate: 32, depth: 0.06 }, filter: { type: 'bandpass', freq: [1900, 3000], q: 2.5 } });
  m.tone({ wave: 'sine', start: 0.15, dur: 0.2, gain: 0.26, freq: [2450, 1800], env: 'swell', power: 1.5, vibrato: { rate: 28, depth: 0.08 } });
  whoosh(m, { start: 0.26, dur: 0.14, gain: 0.55, from: 2400, to: 900, q: 1.6, color: 'noise' });
  thump(m, { start: 0.33, dur: Math.min(0.16, dur - 0.33), gain: 0.6, freq: 165, freqEnd: 74, curve: 4.2, click: 0.5, clickFreq: 2100 });
}

/** tree：树精——枝干吱呀、藤枝抽打、落叶沙沙与木心闷响。 */
function buildEnemyTree(m, dur) {
  m.tone({ wave: 'saw', start: 0.02, dur: 0.3, gain: 0.35, freq: [120, 88], env: 'swell', power: 1.2, vibrato: { rate: 14, depth: 0.12 }, tremolo: { rate: 17, depth: 0.7 }, filter: { type: 'bandpass', freq: [280, 620], q: 2.8 } });
  whoosh(m, { start: 0.14, dur: 0.18, gain: 0.72, from: 1500, to: 350, q: 1.3, color: 'noise' });
  crackle(m, { start: 0.1, dur: 0.42, count: 14, gain: 0.2, minFreq: 2600, maxFreq: 6500 });
  m.tone({ wave: 'triangle', start: 0.26, dur: 0.2, gain: 0.5, freq: [230, 130], env: 'perc', attack: 0.0015, curve: 6 });
  thump(m, { start: 0.26, dur: Math.min(0.22, dur - 0.26), gain: 0.72, freq: 115, freqEnd: 46, curve: 3.5, click: 0.4, clickFreq: 900 });
}

/** insect：虫妖——高频振翅嗡鸣、复眼高频颤音与毒蜇突刺。 */
function buildEnemyInsect(m, dur) {
  m.tone({ wave: 'saw', start: 0.02, dur: 0.36, gain: 0.42, freq: [175, 205], env: 'swell', power: 1.1, tremolo: { rate: 31, depth: 0.9 }, filter: { type: 'bandpass', freq: [480, 1300], q: 2.0 } });
  m.tone({ wave: 'square', start: 0.03, dur: 0.34, gain: 0.22, freq: [360, 420], env: 'swell', power: 1.2, tremolo: { rate: 46, depth: 0.85 }, filter: { type: 'lowpass', freq: 2200, q: 0.9 } });
  m.tone({ wave: 'sine', start: 0.1, dur: 0.24, gain: 0.2, freq: [3100, 2400], env: 'swell', power: 1.6, vibrato: { rate: 24, depth: 0.05 } });
  whoosh(m, { start: 0.26, dur: 0.1, gain: 0.45, from: 3200, to: 1500, q: 2.0, color: 'noise' });
  thump(m, { start: 0.32, dur: Math.min(0.12, dur - 0.32), gain: 0.55, freq: 190, freqEnd: 96, curve: 5, click: 0.55, clickFreq: 2600 });
}

/** snake：蛇妖——高频嘶鸣、信子弹响与迅疾一击。 */
function buildEnemySnake(m, dur) {
  m.tone({ wave: 'noise', start: 0.02, dur: 0.32, gain: 0.72, env: 'swell', power: 1.7, filter: { type: 'highpass', freq: [2800, 4200], q: 0.8 } });
  m.tone({ wave: 'noise', start: 0.06, dur: 0.26, gain: 0.45, env: 'swell', power: 2.0, filter: { type: 'bandpass', freq: [5200, 6800], q: 1.8 } });
  click(m, { start: 0.11, dur: 0.02, gain: 0.22, freq: 3200, q: 1.8 });
  click(m, { start: 0.155, dur: 0.02, gain: 0.2, freq: 3600, q: 1.8 });
  whoosh(m, { start: 0.26, dur: 0.1, gain: 0.6, from: 2600, to: 600, q: 1.5, color: 'noise' });
  thump(m, { start: 0.31, dur: Math.min(0.18, dur - 0.31), gain: 0.62, freq: 145, freqEnd: 62, curve: 4.5, click: 0.35, clickFreq: 1900 });
}

/** undead：亡魂——骨节连响、幽冷悲鸣与阴风穿隙。 */
function buildEnemyUndead(m, dur) {
  rattle(m, { start: 0.04, count: 7, gap: 0.055, jitter: 0.01, dur: 0.045, gain: 0.4, freq: 520, freqEnd: 300, noise: 0.55, noiseFreq: 2500 });
  m.tone({ wave: 'sine', start: 0.1, dur: 0.46, gain: 0.34, freq: [420, 270], env: 'swell', power: 1.3, vibrato: { rate: 5.5, depth: 0.035 } });
  m.tone({ wave: 'sine', start: 0.13, dur: 0.4, gain: 0.2, freq: [427, 284], env: 'swell', power: 1.4, vibrato: { rate: 6.2, depth: 0.04 } });
  m.tone({ wave: 'noise', start: 0.04, dur: 0.48, gain: 0.32, env: 'swell', power: 1.4, filter: { type: 'bandpass', freq: [900, 2200], q: 0.8 } });
  thump(m, { start: 0.36, dur: Math.min(0.2, dur - 0.36), gain: 0.48, freq: 100, freqEnd: 44, curve: 3.2, click: 0.2, clickFreq: 900 });
}

/** celestial：天将——圣咏五度和声、金铃清辉与光惩落点。 */
function buildEnemyCelestial(m, dur) {
  chord(m, { start: 0.03, notes: [523.25, 783.99, 1046.5, 1568], dur: 0.46, gain: 0.13, attack: 0.02, release: 0.18, vibrato: { rate: 5, depth: 0.004 }, detune: 5 });
  bell(m, { start: 0.12, freq: 1568, dur: 0.34, gain: 0.3, decay: 5.5, partials: [[1, 1, 1], [2, 0.35, 1.2], [3, 0.2, 1.5]] });
  m.tone({ wave: 'noise', start: 0.04, dur: 0.4, gain: 0.4, env: 'rise', power: 1.4, filter: { type: 'bandpass', freq: [1800, 6000], q: 1.0 } });
  thump(m, { start: 0.22, dur: Math.min(0.22, dur - 0.22), gain: 0.52, freq: 128, freqEnd: 52, curve: 3.8, click: 0.35, clickFreq: 2400 });
  ping(m, { start: 0.22, freq: 2100, dur: 0.28, gain: 0.2, decay: 6.5, ratio: 3.01, index: 1.8 });
}

/** spirit：精怪——游移气声、飘忽幽音与无形一击。 */
function buildEnemySpirit(m, dur) {
  m.tone({ wave: 'pink', start: 0.01, dur: 0.56, gain: 0.7, env: 'swell', power: 1.2, filter: { type: 'bandpass', freq: [480, 1500], q: 2.6 }, tremolo: { rate: 7, depth: 0.45 } });
  m.tone({ wave: 'pink', start: 0.08, dur: 0.44, gain: 0.45, env: 'swell', power: 1.5, filter: { type: 'bandpass', freq: [1700, 650], q: 3.2 }, tremolo: { rate: 11, depth: 0.5 } });
  m.tone({ wave: 'sine', start: 0.06, dur: 0.5, gain: 0.32, freq: [520, 300], env: 'swell', power: 1.3, vibrato: { rate: 7.5, depth: 0.05 } });
  m.tone({ wave: 'triangle', start: 0.11, dur: 0.42, gain: 0.18, freq: [545, 316], env: 'swell', power: 1.5, vibrato: { rate: 9, depth: 0.06 } });
  thump(m, { start: 0.38, dur: Math.min(0.2, dur - 0.38), gain: 0.45, freq: 90, freqEnd: 42, curve: 3.0, click: 0.1, clickFreq: 1000 });
}

// ---------------------------------------------------------------------------
// 我方招式签名（43 active：20 技能 + 18 宝物 + 2 主动神通 + 3 主动道具）
// ---------------------------------------------------------------------------

/** 如意金箍棒法：金箍棒起势 → 横扫破风 → 重击落点 + 金铁长鸣 + 金光铃串。 */
function buildJingubangFa(m, dur) {
  riser(m, { start: 0.01, dur: 0.34, gain: 0.62, from: 380, to: 3600, q: 1.1 });
  whoosh(m, { start: 0.14, dur: 0.38, gain: 0.75, from: 2800, to: 420, q: 0.9 });
  thump(m, { start: 0.32, dur: 0.34, gain: 1.0, freq: 125, freqEnd: 34, curve: 2.7, click: 0.55, clickFreq: 1500 });
  bell(m, { start: 0.32, freq: 392, dur: 0.44, gain: 0.32, decay: 3.2, partials: [[0.5, 0.4, 0.8], [1, 1, 1], [1.5, 0.3, 1.1], [2.0, 0.45, 1.25], [2.76, 0.24, 1.6], [5.4, 0.1, 2.1]] });
  gong(m, { start: 0.32, freq: 98, dur: Math.min(0.45, dur - 0.32), gain: 0.38, decay: 2.5 });
  metal(m, { start: 0.33, freq: 1040, dur: 0.3, gain: 0.24, decay: 5.5, partials: [1, 2.05, 3.7, 5.1], strike: 0.5 });
  chimeRun(m, { start: 0.36, notes: [1568, 1976, 2349, 3136], step: 0.045, dur: 0.26, gain: 0.16, style: 'ping' });
}

/** 诵《多心经》：诵经和声垫 + 白莲钟磬连音 + 碎光净瘴。 */
function buildDuoxinJing(m) {
  chord(m, { start: 0.03, notes: [261.63, 329.63, 392, 493.88], dur: 0.7, gain: 0.16, attack: 0.1, release: 0.26, detune: 4 });
  chimeRun(m, { start: 0.08, notes: [523.25, 659.25, 783.99, 1046.5, 1318.5], step: 0.09, dur: 0.34, gain: 0.24, style: 'bell', decay: 4.2 });
  m.tone({ wave: 'pink', start: 0.04, dur: 0.6, gain: 0.3, env: 'swell', power: 1.4, filter: { type: 'bandpass', freq: [700, 1600], q: 1.4 } });
  shimmer(m, { start: 0.42, dur: 0.3, gain: 0.14, base: 1900, count: 6, spread: 0.03 });
}

/** 度亡真言：低沉引磬 + 幽蓝上扫 + 超度长钟与魂光碎铃。 */
function buildDuwangZhenyan(m) {
  gong(m, { start: 0.03, freq: 147, dur: 0.5, gain: 0.32, decay: 3.0 });
  m.tone({ wave: 'sine', start: 0.06, dur: 0.5, gain: 0.3, freq: [392, 880], env: 'rise', power: 1.3, vibrato: { rate: 5, depth: 0.02 } });
  riser(m, { start: 0.08, dur: 0.4, gain: 0.4, from: 500, to: 3600, q: 1.4 });
  bell(m, { start: 0.4, freq: 587.33, dur: 0.44, gain: 0.3, decay: 3.4, partials: [[0.5, 0.35, 0.85], [1, 1, 1], [2.0, 0.4, 1.25], [2.76, 0.2, 1.6]] });
  shimmer(m, { start: 0.44, dur: 0.26, gain: 0.12, base: 2100, count: 5, spread: 0.03 });
}

/** 降妖宝杖·横江：宽幅水浪横卷 + 群泡齐涌 + 重杖扫尾。 */
function buildXiangyaoHengjiang(m) {
  whoosh(m, { start: 0.02, dur: 0.5, gain: 0.85, from: 300, to: 2200, q: 0.9, power: 1.4 });
  m.tone({ wave: 'noise', start: 0.06, dur: 0.48, gain: 0.5, env: 'swell', power: 1.2, filter: { type: 'highpass', freq: [2000, 3800], q: 0.8 } });
  bubbles(m, { start: 0.1, count: 14, span: 0.5, gain: 0.24, freq: 340, rise: 1.7, dur: 0.055 });
  thump(m, { start: 0.32, dur: 0.3, gain: 0.85, freq: 110, freqEnd: 40, curve: 3.0, click: 0.45, clickFreq: 1100 });
  bell(m, { start: 0.32, freq: 659.25, dur: 0.4, gain: 0.26, decay: 4.4 });
  whoosh(m, { start: 0.3, dur: 0.34, gain: 0.5, from: 2400, to: 380, q: 0.9 });
}

/** 变宫娥·飞刀：环佩轻响蓄势 + 袖底破风 + 金铁一线寒光。 */
function buildGongeFeidao(m) {
  chimeRun(m, { start: 0.02, notes: [1568, 1976, 2349], step: 0.05, dur: 0.16, gain: 0.14, style: 'ping' });
  riser(m, { start: 0.06, dur: 0.2, gain: 0.45, from: 900, to: 4200, q: 1.5, power: 1.6 });
  whoosh(m, { start: 0.2, dur: 0.16, gain: 0.8, from: 3400, to: 700, q: 1.6 });
  metal(m, { start: 0.32, freq: 1420, dur: 0.26, gain: 0.32, decay: 6, partials: [1, 2.4, 3.7, 5.2], strike: 0.6 });
  thump(m, { start: 0.32, dur: 0.2, gain: 0.7, freq: 150, freqEnd: 52, curve: 3.4, click: 0.5, clickFreq: 2200 });
  ping(m, { start: 0.34, freq: 2637, dur: 0.22, gain: 0.16, decay: 7 });
}

/** 逼水法：逼浪成墙的水压 + 水刃一线 + 迟滞低鸣。 */
function buildBishuiFa(m) {
  whoosh(m, { start: 0.02, dur: 0.4, gain: 0.7, from: 260, to: 1900, q: 1.0, power: 1.4 });
  bubbles(m, { start: 0.08, count: 8, span: 0.36, gain: 0.24, freq: 420, rise: 1.9, dur: 0.06 });
  whoosh(m, { start: 0.26, dur: 0.18, gain: 0.65, from: 2800, to: 520, q: 1.3 });
  thump(m, { start: 0.38, dur: 0.24, gain: 0.72, freq: 130, freqEnd: 48, curve: 3.2, click: 0.4, clickFreq: 1400 });
  m.tone({ wave: 'sine', start: 0.38, dur: 0.3, gain: 0.24, freq: [520, 240], env: 'fall', power: 1.3, vibrato: { rate: 9, depth: 0.03 } });
}

/** 水蛇遁：贴地滑行水线 + 草窠窸窣 + 遁形晶铃。 */
function buildShuisheDun(m) {
  whoosh(m, { start: 0.02, dur: 0.4, gain: 0.6, from: 1600, to: 300, q: 1.2, power: 1.3 });
  m.tone({ wave: 'pink', start: 0.04, dur: 0.36, gain: 0.4, env: 'swell', power: 1.5, filter: { type: 'bandpass', freq: [1200, 500], q: 1.6 }, tremolo: { rate: 16, depth: 0.5 } });
  bubbles(m, { start: 0.1, count: 5, span: 0.3, gain: 0.18, freq: 520, rise: 1.6, dur: 0.05 });
  rattle(m, { start: 0.14, count: 4, gap: 0.06, dur: 0.03, gain: 0.2, freq: 1800, freqEnd: 1200, noise: 0.3, noiseFreq: 3200 });
  ping(m, { start: 0.42, freq: 1865, dur: 0.24, gain: 0.2, decay: 6.5, ratio: 2.8, index: 1.8 });
}

/** 龙马灵药：龙吟低引 + 药杵轻捣 + 回春和声与翠金碎光。 */
function buildLongmaLingyao(m) {
  m.tone({ wave: 'saw', start: 0.03, dur: 0.34, gain: 0.3, freq: [72, 132], env: 'rise', power: 1.3, vibrato: { rate: 9, depth: 0.05 }, filter: { type: 'lowpass', freq: [300, 900], q: 1.2 } });
  rattle(m, { start: 0.08, count: 3, gap: 0.09, dur: 0.05, gain: 0.22, freq: 700, freqEnd: 480, noise: 0.2, noiseFreq: 2000 });
  chord(m, { start: 0.22, notes: [329.63, 415.3, 493.88, 659.25], dur: 0.52, gain: 0.15, attack: 0.08, release: 0.22, detune: 4 });
  bell(m, { start: 0.3, freq: 880, dur: 0.44, gain: 0.26, decay: 4.0 });
  shimmer(m, { start: 0.4, dur: 0.3, gain: 0.14, base: 1700, count: 6, spread: 0.035 });
}

/** 形态·麻雀：雀鸣三连 + 扑翅碎响 + 轻风点地。 */
function buildFormWukongSparrow(m) {
  for (let i = 0; i < 3; i += 1) {
    const at = 0.03 + i * 0.09;
    ping(m, { start: at, freq: 2349 + i * 220, dur: 0.1, gain: 0.26, decay: 7, ratio: 3.5, index: 2.6 });
  }
  rattle(m, { start: 0.08, count: 6, gap: 0.045, dur: 0.03, gain: 0.2, freq: 1400, freqEnd: 900, noise: 0.35, noiseFreq: 3000 });
  whoosh(m, { start: 0.22, dur: 0.24, gain: 0.5, from: 1200, to: 3200, q: 1.4 });
  thump(m, { start: 0.42, dur: 0.14, gain: 0.4, freq: 180, freqEnd: 90, curve: 4.5, click: 0.35, clickFreq: 2600 });
}

/** 形态·游鱼：入水一淬 + 摆尾水波 + 鱼群细泡。 */
function buildFormWukongFish(m) {
  whoosh(m, { start: 0.02, dur: 0.3, gain: 0.6, from: 900, to: 300, q: 1.1 });
  thump(m, { start: 0.12, dur: 0.2, gain: 0.55, freq: 200, freqEnd: 80, curve: 3.6, click: 0.3, clickFreq: 1200, filterFreq: 900 });
  bubbles(m, { start: 0.18, count: 9, span: 0.4, gain: 0.26, freq: 480, rise: 1.8, dur: 0.06 });
  whoosh(m, { start: 0.34, dur: 0.24, gain: 0.45, from: 600, to: 2000, q: 1.2 });
  ping(m, { start: 0.44, freq: 1568, dur: 0.22, gain: 0.16, decay: 7 });
}

/** 形态·土地庙：夯土立柱 + 庙钟一记 + 旗竿猎风。 */
function buildFormWukongTemple(m) {
  thump(m, { start: 0.03, dur: 0.34, gain: 0.9, freq: 96, freqEnd: 34, curve: 2.6, click: 0.4, clickFreq: 800 });
  gong(m, { start: 0.03, freq: 98, dur: 0.5, gain: 0.36, decay: 2.6 });
  bell(m, { start: 0.24, freq: 392, dur: 0.5, gain: 0.3, decay: 3.0, partials: [[0.5, 0.35, 0.85], [1, 1, 1], [1.5, 0.3, 1.1], [2.0, 0.4, 1.25], [2.76, 0.2, 1.6]] });
  whoosh(m, { start: 0.3, dur: 0.3, gain: 0.4, from: 800, to: 2400, q: 1.3 });
}

/** 形态·蟭蟟虫：虫翅高频振鸣 + 钻腹细响 + 破腹一刺。 */
function buildFormWukongBug(m) {
  m.tone({ wave: 'saw', start: 0.02, dur: 0.4, gain: 0.3, freq: [320, 480], env: 'swell', power: 1.4, vibrato: { rate: 32, depth: 0.12 }, filter: { type: 'bandpass', freq: [900, 2400], q: 1.8 } });
  rattle(m, { start: 0.06, count: 8, gap: 0.04, dur: 0.026, gain: 0.2, freq: 2200, freqEnd: 1400, noise: 0.3, noiseFreq: 3600 });
  whoosh(m, { start: 0.3, dur: 0.16, gain: 0.5, from: 2400, to: 500, q: 1.5 });
  thump(m, { start: 0.42, dur: 0.14, gain: 0.5, freq: 220, freqEnd: 90, curve: 4.2, click: 0.4, clickFreq: 2800 });
}

/** 形态·假牛魔王：魔王低吼 + 雾影变幻 + 金角沉鸣。 */
function buildFormWukongFakeOx(m) {
  growl(m, { start: 0.03, dur: 0.42, gain: 0.5, freq: 110, freqEnd: 82, rough: 0.4, noise: 0.3 });
  whoosh(m, { start: 0.06, dur: 0.4, gain: 0.45, from: 500, to: 2600, q: 1.2 });
  bell(m, { start: 0.32, freq: 220, dur: 0.42, gain: 0.3, decay: 3.4, partials: [[0.5, 0.4, 0.8], [1, 1, 1], [1.48, 0.4, 1.15], [2.03, 0.3, 1.3]] });
  shimmer(m, { start: 0.36, dur: 0.2, gain: 0.1, base: 1500, count: 4, spread: 0.03 });
}

/** 形态·巨猪：巨豕哼吼 + 四蹄踏地 + 拱土重击。 */
function buildFormBajieBoar(m) {
  growl(m, { start: 0.03, dur: 0.4, gain: 0.6, freq: 130, freqEnd: 90, rough: 0.6, roughRate: 20, noise: 0.4 });
  for (let i = 0; i < 4; i += 1) {
    thump(m, { start: 0.06 + i * 0.09, dur: 0.09, gain: 0.45 + i * 0.05, freq: 150, freqEnd: 62, curve: 4.6, click: 0.4, clickFreq: 1100 });
  }
  thump(m, { start: 0.46, dur: 0.3, gain: 0.95, freq: 100, freqEnd: 32, curve: 2.6, click: 0.5, clickFreq: 900 });
  gong(m, { start: 0.46, freq: 82, dur: 0.34, gain: 0.32, decay: 2.6 });
}

/** 形态·山石：岩骨落地 + 山体沉鸣 + 碎石滚落。 */
function buildFormBajieRock(m) {
  thump(m, { start: 0.03, dur: 0.36, gain: 0.95, freq: 88, freqEnd: 30, curve: 2.5, click: 0.45, clickFreq: 700 });
  gong(m, { start: 0.03, freq: 74, dur: 0.52, gain: 0.4, decay: 2.4 });
  rattle(m, { start: 0.2, count: 5, gap: 0.07, dur: 0.05, gain: 0.24, freq: 500, freqEnd: 300, noise: 0.4, noiseFreq: 1600 });
  m.tone({ wave: 'brown', start: 0.1, dur: 0.44, gain: 0.35, env: 'perc', attack: 0.01, curve: 3, filter: { type: 'lowpass', freq: 220, q: 0.9 } });
}

/** 九齿钉钯横耙：长距重铁拖耙 + 九齿连响 + 深沉重击。 */
function buildJiuchiHengpa(m) {
  m.tone({ wave: 'noise', start: 0.02, dur: 0.44, gain: 0.9, env: 'swell', power: 1.1, tremolo: { rate: 38, depth: 0.85 }, filter: { type: 'bandpass', freq: [3400, 420], q: 2.4 } });
  whoosh(m, { start: 0.02, dur: 0.46, gain: 0.62, from: 2400, to: 300, q: 0.9 });
  for (let i = 0; i < 9; i += 1) {
    metal(m, { start: 0.22 + i * 0.014, freq: 320 + i * 34, dur: 0.2, gain: 0.14, decay: 6, partials: [1, 2.73, 4.15, 5.92], strike: 0.25 });
  }
  thump(m, { start: 0.24, dur: 0.34, gain: 0.95, freq: 104, freqEnd: 36, curve: 2.8, click: 0.5, clickFreq: 900 });
  gong(m, { start: 0.24, freq: 86, dur: 0.46, gain: 0.34, decay: 2.6 });
}

/** 倒打一耙：反向蓄势的耙风上扬，随即回身一耙砸落。 */
function buildDaodaYipa(m) {
  m.tone({ wave: 'noise', start: 0.01, dur: 0.24, gain: 0.72, env: 'rise', power: 1.6, tremolo: { rate: 30, depth: 0.8 }, filter: { type: 'bandpass', freq: [360, 2600], q: 2.2 } });
  riser(m, { start: 0.01, dur: 0.22, gain: 0.5, from: 300, to: 2800, q: 1.1, power: 1.8 });
  thump(m, { start: 0.24, dur: 0.3, gain: 0.95, freq: 128, freqEnd: 40, curve: 3, click: 0.5, clickFreq: 1400 });
  metal(m, { start: 0.25, freq: 560, dur: 0.24, gain: 0.28, decay: 4.8, partials: [1, 2.73, 4.15, 5.92], strike: 0.5 });
  bell(m, { start: 0.25, freq: 784, dur: 0.3, gain: 0.2, decay: 5.5 });
}

/** 降妖宝杖劈波：分水破浪 + 水泡翻涌 + 宝杖入水清鸣。 */
function buildXiangyaoPibo(m) {
  whoosh(m, { start: 0.02, dur: 0.42, gain: 0.85, from: 360, to: 2400, q: 1.0, power: 1.5 });
  m.tone({ wave: 'noise', start: 0.06, dur: 0.5, gain: 0.5, env: 'swell', power: 1.3, filter: { type: 'highpass', freq: [2400, 4200], q: 0.8 } });
  bubbles(m, { start: 0.12, count: 10, span: 0.46, gain: 0.26, freq: 380, rise: 1.8, dur: 0.06 });
  thump(m, { start: 0.28, dur: 0.28, gain: 0.78, freq: 122, freqEnd: 44, curve: 3.2, click: 0.5, clickFreq: 1200 });
  bell(m, { start: 0.28, freq: 880, dur: 0.36, gain: 0.28, decay: 4.6, partials: [[1, 1, 1], [2.0, 0.4, 1.2], [2.76, 0.28, 1.5], [5.4, 0.12, 2.1]] });
  whoosh(m, { start: 0.3, dur: 0.32, gain: 0.55, from: 2200, to: 420, q: 0.9 });
}

/** 卷帘护法：双向卷帘气旋 + 古铜护法锣音 + 低音护持。 */
function buildJuanlianHufa(m) {
  whoosh(m, { start: 0.02, dur: 0.36, gain: 0.65, from: 420, to: 2200, q: 1.4 });
  whoosh(m, { start: 0.1, dur: 0.4, gain: 0.55, from: 2600, to: 520, q: 1.4 });
  m.tone({ wave: 'triangle', start: 0.04, dur: 0.74, gain: 0.26, freq: [164, 196], env: 'adsr', attack: 0.08, decay: 0.12, sustain: 0.6, release: 0.22, vibrato: { rate: 4.5, depth: 0.02 }, filter: { type: 'lowpass', freq: 900, q: 1.0 } });
  gong(m, { start: 0.18, freq: 131, dur: 0.56, gain: 0.34, decay: 3.0 });
  bell(m, { start: 0.3, freq: 1046, dur: 0.42, gain: 0.22, decay: 4.2 });
  m.tone({ wave: 'noise', start: 0.16, dur: 0.6, gain: 0.35, env: 'swell', power: 1.4, filter: { type: 'bandpass', freq: [800, 1800], q: 1.8 } });
}

/** 袈裟护体：锦襕袈裟旋身裹护 + 暖色和声 + 金线泛光。 */
function buildJiashaHuti(m) {
  m.tone({ wave: 'noise', start: 0.02, dur: 0.38, gain: 0.6, env: 'swell', power: 1.4, filter: { type: 'bandpass', freq: [600, 1400], q: 1.2 }, tremolo: { rate: 12, depth: 0.35 } });
  chord(m, { start: 0.08, notes: [261.63, 329.63, 392, 523.25], dur: 0.68, gain: 0.14, attack: 0.12, release: 0.26, detune: 5 });
  bell(m, { start: 0.2, freq: 523.25, dur: 0.58, gain: 0.36, decay: 3.2, partials: [[1, 1, 1], [2.0, 0.42, 1.2], [2.76, 0.26, 1.5], [4.0, 0.16, 1.9], [5.4, 0.1, 2.3]] });
  thump(m, { start: 0.2, dur: 0.36, gain: 0.42, freq: 96, freqEnd: 44, curve: 2.8, click: 0.15, clickFreq: 900 });
  m.tone({ wave: 'sine', start: 0.24, dur: 0.42, gain: 0.14, freq: [1046.5, 1568], env: 'swell', power: 1.4, vibrato: { rate: 6, depth: 0.012 } });
}

/** 银鬃冲阵：六踏疾驰马蹄 + 银风压阵 + 冲撞金铁交鸣与银鬃清鸣。 */
function buildYinzongChongzhen(m) {
  riser(m, { start: 0.01, dur: 0.42, gain: 0.62, from: 360, to: 2600, q: 1.1, power: 1.5 });
  m.tone({ wave: 'sine', start: 0.01, dur: 0.42, gain: 0.26, freq: [44, 88], env: 'rise', power: 1.7 });
  for (let i = 0; i < 6; i += 1) {
    const at = 0.03 + i * 0.062;
    thump(m, { start: at, dur: 0.085, gain: i === 5 ? 0.72 : 0.42 + i * 0.03, freq: 160, freqEnd: 68, curve: 4.8, click: 0.55, clickFreq: 1300 + i * 70 });
  }
  thump(m, { start: 0.5, dur: 0.3, gain: 1.0, freq: 120, freqEnd: 38, curve: 2.8, click: 0.55, clickFreq: 1700 });
  whoosh(m, { start: 0.44, dur: 0.24, gain: 0.75, from: 3000, to: 520, q: 1.2 });
  bell(m, { start: 0.5, freq: 1568, dur: 0.32, gain: 0.28, decay: 5.5, partials: [[1, 1, 1], [2, 0.4, 1.2], [3, 0.22, 1.6], [4.1, 0.12, 2.0]] });
  gong(m, { start: 0.5, freq: 98, dur: 0.32, gain: 0.28, decay: 2.8 });
}

/** 化龙护主：龙吟渐起、水气翻涌，龙形盘护时金锣大钟齐鸣。 */
function buildHualongHuzhu(m) {
  m.tone({ wave: 'saw', start: 0.04, dur: 0.56, gain: 0.52, freq: [58, 118], env: 'rise', power: 1.4, vibrato: { rate: 10, depth: 0.07 }, filter: { type: 'lowpass', freq: [300, 1100], q: 1.3 }, tremolo: { rate: 19, depth: 0.3 } });
  m.tone({ wave: 'saw', start: 0.08, dur: 0.5, gain: 0.28, freq: [87, 176], env: 'rise', power: 1.5, vibrato: { rate: 12, depth: 0.06 }, filter: { type: 'lowpass', freq: [420, 1400], q: 1.1 } });
  whoosh(m, { start: 0.06, dur: 0.6, gain: 0.68, from: 260, to: 2400, q: 0.9, power: 1.5 });
  bubbles(m, { start: 0.18, count: 8, span: 0.46, gain: 0.2, freq: 300, rise: 1.7, dur: 0.06 });
  gong(m, { start: 0.46, freq: 110, dur: 0.4, gain: 0.42, decay: 2.5 });
  bell(m, { start: 0.46, freq: 523.25, dur: 0.4, gain: 0.3, decay: 3.8 });
  thump(m, { start: 0.46, dur: 0.34, gain: 0.66, freq: 104, freqEnd: 34, curve: 2.8, click: 0.3, clickFreq: 1100 });
  chimeRun(m, { start: 0.5, notes: [1046.5, 1318.5, 1568, 2093], step: 0.04, dur: 0.25, gain: 0.16, style: 'ping' });
}

/** 金刚琢：金环旋转由慢到快（FM 旋转 + 上扫），收摄后金铁一磕。 */
function buildJingangZhuo(m) {
  m.tone({ wave: 'sine', start: 0.02, dur: 0.42, gain: 0.42, freq: [260, 720], env: 'swell', power: 1.3, vibrato: { rate: 16, depth: 0.05 }, fm: { ratio: 2.01, index: 3.2, decay: 1.5 } });
  m.tone({ wave: 'triangle', start: 0.04, dur: 0.4, gain: 0.26, freq: [390, 1080], env: 'rise', power: 1.5 });
  whoosh(m, { start: 0.12, dur: 0.34, gain: 0.6, from: 2400, to: 420, q: 1.4 });
  metal(m, { start: 0.38, freq: 620, dur: 0.34, gain: 0.34, decay: 4.2, partials: [1, 1.72, 2.65, 3.84, 5.3], strike: 0.45 });
  bell(m, { start: 0.38, freq: 1244, dur: 0.34, gain: 0.24, decay: 5.0 });
  thump(m, { start: 0.38, dur: 0.24, gain: 0.62, freq: 132, freqEnd: 46, curve: 3.4, click: 0.45, clickFreq: 1600 });
}

/** 芭蕉扇：一扇起狂风——宽频风压、芭叶连颤与最终风推。 */
function buildBajiaoShan(m) {
  m.tone({ wave: 'pink', start: 0.01, dur: 0.78, gain: 0.95, env: 'swell', power: 1.0, filter: { type: 'bandpass', freq: [280, 1500], q: 0.8 } });
  m.tone({ wave: 'noise', start: 0.03, dur: 0.7, gain: 0.55, env: 'swell', power: 1.3, filter: { type: 'bandpass', freq: [1900, 520], q: 1.6 } });
  m.tone({ wave: 'sine', start: 0.04, dur: 0.66, gain: 0.34, freq: [54, 86], env: 'swell', power: 1.2, vibrato: { rate: 3.5, depth: 0.04 } });
  for (let i = 0; i < 5; i += 1) whoosh(m, { start: 0.08 + i * 0.11, dur: 0.11, gain: 0.28, from: 700 + i * 160, to: 2300 + i * 200, q: 2.0, color: 'noise' });
  thump(m, { start: 0.44, dur: 0.34, gain: 0.72, freq: 96, freqEnd: 36, curve: 2.8, click: 0.25, clickFreq: 800 });
}

/** 紫金红葫芦：倒吸声浪 + 葫芦共鸣下坠 + 收口“咕嘟”与紫金铃印。 */
function buildZijinHonghulu(m) {
  m.tone({ wave: 'sine', start: 0.03, dur: 0.5, gain: 0.5, freq: [620, 140], env: 'swell', power: 1.5, vibrato: { rate: 11, depth: 0.03 }, fm: { ratio: 1.5, index: 1.8, decay: 0.8 } });
  m.tone({ wave: 'pink', start: 0.04, dur: 0.46, gain: 0.8, env: 'rise', power: 1.3, filter: { type: 'bandpass', freq: [320, 1700], q: 1.6 } });
  m.tone({ wave: 'brown', start: 0.06, dur: 0.5, gain: 0.5, env: 'swell', power: 1.2, filter: { type: 'lowpass', freq: 300, q: 0.9 } });
  thump(m, { start: 0.42, dur: 0.24, gain: 0.72, freq: 156, freqEnd: 62, curve: 3.6, click: 0.3, clickFreq: 1000 });
  bell(m, { start: 0.44, freq: 698.5, dur: 0.36, gain: 0.3, decay: 4.0, partials: [[0.5, 0.35, 0.85], [1, 1, 1], [1.5, 0.3, 1.1], [2.0, 0.4, 1.25], [2.76, 0.2, 1.6]] });
  ping(m, { start: 0.5, freq: 1865, dur: 0.28, gain: 0.18, decay: 6.5 });
}

/** 羊脂玉净瓶：甘露倾泻、连串水滴回弹与玉磬双音。 */
function buildYangzhiYujingping(m) {
  m.tone({ wave: 'pink', start: 0.02, dur: 0.44, gain: 0.5, env: 'swell', power: 1.5, filter: { type: 'bandpass', freq: [900, 2600], q: 1.1 } });
  for (let i = 0; i < 7; i += 1) {
    const at = 0.06 + i * 0.075 + m.rand() * 0.02;
    const f = 720 + i * 150 + m.rand() * 120;
    m.tone({ wave: 'sine', start: at, dur: 0.09 + m.rand() * 0.04, gain: 0.3 + m.rand() * 0.1, freq: [f, f * 1.9], env: 'perc', attack: 0.002, curve: 5, filter: { type: 'lowpass', freq: 3400, q: 0.9 } });
  }
  ping(m, { start: 0.3, freq: 1568, dur: 0.42, gain: 0.3, decay: 4.5, ratio: 3.5, index: 2.4 });
  ping(m, { start: 0.34, freq: 2093, dur: 0.38, gain: 0.22, decay: 5.0, ratio: 2.8, index: 2.0 });
  chord(m, { start: 0.22, notes: [523.25, 659.25, 783.99], dur: 0.52, gain: 0.11, attack: 0.08, release: 0.2, detune: 4 });
}

/** 幌金绳：金绳抖腕甩出、绳身回弹颤动、金环连串收束。 */
function buildHuangjinSheng(m) {
  whoosh(m, { start: 0.01, dur: 0.2, gain: 0.78, from: 3200, to: 900, q: 1.8 });
  whoosh(m, { start: 0.16, dur: 0.2, gain: 0.62, from: 900, to: 3000, q: 1.8 });
  m.tone({ wave: 'triangle', start: 0.14, dur: 0.3, gain: 0.48, freq: [540, 190], env: 'perc', attack: 0.002, curve: 4.2, vibrato: { rate: 14, depth: 0.06 } });
  m.tone({ wave: 'saw', start: 0.14, dur: 0.22, gain: 0.2, freq: [1080, 380], env: 'perc', attack: 0.002, curve: 5.5, filter: { type: 'lowpass', freq: 2200, q: 1.4 } });
  for (let i = 0; i < 6; i += 1) metal(m, { start: 0.27 + i * 0.04, freq: 900 + i * 60, dur: 0.22, gain: 0.13, decay: 7, partials: [1, 2.4, 3.7, 5.2], strike: 0.25 });
  thump(m, { start: 0.26, dur: 0.22, gain: 0.55, freq: 140, freqEnd: 56, curve: 3.8, click: 0.35, clickFreq: 1700 });
}

/** 照妖镜：镜光升扫 + 玻璃质回响 + 四音揭示和声。 */
function buildZhaoyaoJing(m) {
  riser(m, { start: 0.02, dur: 0.34, gain: 0.58, from: 800, to: 5200, q: 1.6, color: 'noise', power: 1.5 });
  m.tone({ wave: 'sine', start: 0.04, dur: 0.4, gain: 0.34, freq: [784, 2093], env: 'rise', power: 1.2, fm: { ratio: 2.0, index: 1.6, decay: 0.8 } });
  ping(m, { start: 0.3, freq: 2093, dur: 0.42, gain: 0.34, decay: 4.2, ratio: 3.01, index: 3.0 });
  ping(m, { start: 0.34, freq: 2637, dur: 0.36, gain: 0.24, decay: 5.2, ratio: 2.0, index: 2.2 });
  bell(m, { start: 0.3, freq: 1046.5, dur: 0.42, gain: 0.24, decay: 4.6 });
  chord(m, { start: 0.28, notes: [523.25, 659.25, 830.61, 1046.5], dur: 0.46, gain: 0.1, attack: 0.04, release: 0.18, detune: 3 });
  thump(m, { start: 0.3, dur: 0.2, gain: 0.36, freq: 120, freqEnd: 50, curve: 4.2, click: 0.2, clickFreq: 2400 });
}

/** 紫金铃：四响主铃 + 底部古钟 + 铃舌碎响，节奏型鲜明。 */
function buildZijinLing(m) {
  const pulses = [0.05, 0.16, 0.27, 0.38];
  pulses.forEach((at, i) => {
    const f = 1175 + i * 70;
    bell(m, { start: at, freq: f, dur: 0.34, gain: 0.34 + i * 0.02, decay: 4.4, partials: [[1, 1, 1], [1.5, 0.3, 1.1], [2.0, 0.42, 1.3], [2.76, 0.3, 1.6], [5.4, 0.14, 2.2]] });
    ping(m, { start: at + 0.012, freq: f * 2.02, dur: 0.2, gain: 0.16, decay: 6.5, ratio: 2.4, index: 1.6 });
  });
  gong(m, { start: 0.38, freq: 196, dur: 0.38, gain: 0.28, decay: 3.2 });
  for (let i = 0; i < 5; i += 1) ping(m, { start: 0.4 + i * 0.03, freq: 2300 + i * 180, dur: 0.16, gain: 0.1, decay: 7.5, ratio: 2.2, index: 1.4 });
  thump(m, { start: 0.38, dur: 0.2, gain: 0.42, freq: 140, freqEnd: 60, curve: 3.8, click: 0.15, clickFreq: 1600 });
}

/** 人种袋（我方法宝）：布袋兜风收摄 + 袋口束紧闷响 + 沉稳袋鸣。 */
function buildRenzhongDai(m) {
  m.tone({ wave: 'pink', start: 0.02, dur: 0.44, gain: 0.8, env: 'rise', power: 1.4, filter: { type: 'bandpass', freq: [420, 1600], q: 1.4 }, tremolo: { rate: 9, depth: 0.4 } });
  whoosh(m, { start: 0.06, dur: 0.4, gain: 0.65, from: 2200, to: 320, q: 1.2 });
  m.tone({ wave: 'sine', start: 0.08, dur: 0.42, gain: 0.42, freq: [360, 120], env: 'swell', power: 1.4 });
  thump(m, { start: 0.44, dur: 0.28, gain: 0.86, freq: 118, freqEnd: 42, curve: 3.0, click: 0.35, clickFreq: 1000 });
  m.tone({ wave: 'noise', start: 0.42, dur: 0.2, gain: 0.45, env: 'perc', attack: 0.004, curve: 5, filter: { type: 'lowpass', freq: 700, q: 1.0 } });
  bell(m, { start: 0.44, freq: 466, dur: 0.32, gain: 0.2, decay: 5, partials: [[1, 1, 1], [2, 0.35, 1.2], [3.1, 0.18, 1.5]] });
}

/** 金铙：双铙合击——宽谐金属簇 + 大钟余韵 + 沉重落点。 */
function buildJinnao(m) {
  metal(m, { start: 0.04, freq: 420, dur: 0.72, gain: 0.3, decay: 2.2, partials: [1, 1.51, 2.03, 2.86, 3.64, 4.95, 6.2], strike: 0.7, spread: 0.02 });
  bell(m, { start: 0.04, freq: 311, dur: 0.76, gain: 0.42, decay: 2.4, partials: [[0.5, 0.4, 0.8], [1, 1, 1], [1.48, 0.5, 1.1], [2.0, 0.42, 1.2], [2.76, 0.3, 1.5], [4.1, 0.2, 1.8], [5.9, 0.12, 2.2]] });
  gong(m, { start: 0.04, freq: 104, dur: 0.78, gain: 0.44, decay: 2.2 });
  thump(m, { start: 0.05, dur: 0.34, gain: 0.8, freq: 116, freqEnd: 38, curve: 2.8, click: 0.5, clickFreq: 1700 });
  m.tone({ wave: 'noise', start: 0.04, dur: 0.22, gain: 0.55, env: 'perc', attack: 0.002, curve: 5, filter: { type: 'bandpass', freq: [1800, 5200], q: 0.8 } });
}

// ── V2.4（issue #3）新增 9 件宝物签名：七星剑 / 黑缨枪 / 火尖枪 / 九瓣赤铜锤 / 蟠龙拐杖 /
//    混铁棍 / 阴阳二气瓶 / 捣药杵 / 随心铁杆兵（与旧 9 件法宝签名合计 18 件宝物） ──

/** 七星剑：七点星铃次第亮起 → 星蓝剑弧斜斩 → 冷铁剑鸣与星屑散落。 */
function buildQixingJian(m) {
  const stars = [783.99, 880, 987.77, 1046.5, 1174.66, 1318.5, 1568];
  stars.forEach((f, i) => {
    ping(m, { start: 0.02 + i * 0.04, freq: f, dur: 0.14, gain: 0.16 + i * 0.012, decay: 6.2, ratio: 2.4, index: 1.6 });
  });
  whoosh(m, { start: 0.1, dur: 0.28, gain: 0.68, from: 1300, to: 3600, q: 1.6 });
  m.tone({ wave: 'triangle', start: 0.14, dur: 0.24, gain: 0.34, freq: [1700, 5000], env: 'rise', power: 1.5, vibrato: { rate: 13, depth: 0.04 } });
  whoosh(m, { start: 0.28, dur: 0.24, gain: 0.82, from: 3400, to: 520, q: 1.1 });
  thump(m, { start: 0.34, dur: 0.2, gain: 0.58, freq: 152, freqEnd: 58, curve: 3.6, click: 0.35, clickFreq: 2200 });
  metal(m, { start: 0.34, freq: 1320, dur: 0.4, gain: 0.34, decay: 4.4, partials: [1, 2.03, 2.96, 4.37, 5.8], strike: 0.65, spread: 0.0012 });
  bell(m, { start: 0.34, freq: 1046.5, dur: 0.36, gain: 0.3, decay: 4.6, partials: [[1, 1, 1], [2.0, 0.4, 1.2], [2.76, 0.26, 1.5], [5.4, 0.12, 2.1]] });
  ping(m, { start: 0.4, freq: 2637, dur: 0.26, gain: 0.2, decay: 5.8, ratio: 3.01, index: 2.4 });
  [2093, 1976, 1760, 1568, 1318.5, 1174.66, 1046.5].forEach((f, i) => {
    ping(m, { start: 0.42 + i * 0.04, freq: f, dur: 0.16, gain: 0.11, decay: 6.5, ratio: 2.2, index: 1.4 });
  });
}

/** 黑缨枪：短促抖枪 → 冷芒直刺 → 红缨抖颤与暗劲尾音。 */
function buildHeiyingQiang(m) {
  whoosh(m, { start: 0.01, dur: 0.16, gain: 0.7, from: 2500, to: 420, q: 1.3 });
  m.tone({ wave: 'saw', start: 0.05, dur: 0.2, gain: 0.26, freq: [1400, 260], env: 'fall', power: 1.4, filter: { type: 'bandpass', freq: [2400, 700], q: 2.0 }, vibrato: { rate: 22, depth: 0.04 } });
  m.tone({ wave: 'triangle', start: 0.06, dur: 0.2, gain: 0.38, freq: [1200, 300], env: 'perc', attack: 0.001, curve: 5.5 });
  thump(m, { start: 0.16, dur: 0.2, gain: 0.72, freq: 172, freqEnd: 62, curve: 3.8, click: 0.5, clickFreq: 1900 });
  metal(m, { start: 0.16, freq: 1720, dur: 0.3, gain: 0.34, decay: 5.8, partials: [1, 2.4, 3.7, 5.1], strike: 0.7, spread: 0.0012 });
  m.tone({ wave: 'noise', start: 0.18, dur: 0.26, gain: 0.24, env: 'fall', power: 1.6, tremolo: { rate: 26, depth: 0.8 }, filter: { type: 'bandpass', freq: [1600, 3200], q: 1.8 } });
  m.tone({ wave: 'saw', start: 0.12, dur: 0.34, gain: 0.22, freq: [88, 62], env: 'fall', power: 1.4, filter: { type: 'lowpass', freq: [420, 220], q: 1.2 }, vibrato: { rate: 9, depth: 0.04 } });
  ping(m, { start: 0.24, freq: 1976, dur: 0.26, gain: 0.16, decay: 6.5, ratio: 2.4, index: 1.8 });
}

/** 火尖枪：枪焰喷薄 → 火尖破空刺出 → 燎原火裂与灼烧余烬。 */
function buildHuojianQiang(m) {
  riser(m, { start: 0.01, dur: 0.24, gain: 0.55, from: 480, to: 2600, q: 1.2, power: 1.5 });
  m.tone({ wave: 'pink', start: 0.04, dur: 0.48, gain: 0.72, env: 'swell', power: 1.3, filter: { type: 'bandpass', freq: [320, 1500], q: 1.0 } });
  crackle(m, { start: 0.06, dur: 0.62, count: 18, gain: 0.4, minFreq: 1600, maxFreq: 6500 });
  whoosh(m, { start: 0.22, dur: 0.26, gain: 0.72, from: 2800, to: 500, q: 1.2 });
  m.tone({ wave: 'saw', start: 0.2, dur: 0.34, gain: 0.32, freq: [420, 90], env: 'fall', power: 1.3, vibrato: { rate: 17, depth: 0.05 }, filter: { type: 'lowpass', freq: [1600, 420], q: 1.2 } });
  thump(m, { start: 0.36, dur: 0.28, gain: 0.72, freq: 128, freqEnd: 48, curve: 3.2, click: 0.45, clickFreq: 1500 });
  gong(m, { start: 0.36, freq: 98, dur: 0.42, gain: 0.3, decay: 2.6 });
  crackle(m, { start: 0.42, dur: 0.38, count: 12, gain: 0.3, minFreq: 1200, maxFreq: 5000 });
  ping(m, { start: 0.38, freq: 1046.5, dur: 0.28, gain: 0.16, decay: 5.6, ratio: 2.6, index: 1.8 });
}

/** 九瓣赤铜锤：举锤沉势 → 九瓣铜震连响 → 赤铜重锤落地。 */
function buildJiubanChitongChui(m) {
  riser(m, { start: 0.01, dur: 0.24, gain: 0.5, from: 240, to: 1800, q: 1.1, power: 1.6 });
  m.tone({ wave: 'sine', start: 0.02, dur: 0.24, gain: 0.34, freq: [52, 104], env: 'rise', power: 1.6 });
  for (let i = 0; i < 9; i += 1) {
    metal(m, { start: 0.24 + i * 0.022, freq: 380 + i * 38, dur: 0.24, gain: 0.12 + i * 0.008, decay: 5.2, partials: [1, 1.86, 2.73, 4.1], strike: 0.3 });
  }
  thump(m, { start: 0.2, dur: 0.32, gain: 0.95, freq: 112, freqEnd: 36, curve: 3.0, click: 0.5, clickFreq: 1100 });
  gong(m, { start: 0.2, freq: 84, dur: 0.46, gain: 0.4, decay: 2.4 });
  bell(m, { start: 0.22, freq: 311, dur: 0.48, gain: 0.34, decay: 2.8, partials: [[0.5, 0.4, 0.8], [1, 1, 1], [1.5, 0.32, 1.1], [2.0, 0.44, 1.25], [2.76, 0.26, 1.6], [4.1, 0.14, 1.9]] });
  m.tone({ wave: 'noise', start: 0.2, dur: 0.2, gain: 0.5, env: 'perc', attack: 0.002, curve: 5, filter: { type: 'bandpass', freq: [900, 3200], q: 0.9 } });
}

/** 蟠龙拐杖：龙吟盘绕渐起 → 盘杖旋身格挡（木金相击） → 护法龙环长吟。 */
function buildPanlongGuaizhang(m) {
  m.tone({ wave: 'saw', start: 0.02, dur: 0.56, gain: 0.46, freq: [72, 148], env: 'rise', power: 1.4, vibrato: { rate: 11, depth: 0.07 }, filter: { type: 'lowpass', freq: [320, 1200], q: 1.3 }, tremolo: { rate: 20, depth: 0.28 } });
  m.tone({ wave: 'saw', start: 0.06, dur: 0.5, gain: 0.24, freq: [108, 222], env: 'rise', power: 1.5, vibrato: { rate: 12, depth: 0.06 }, filter: { type: 'lowpass', freq: [480, 1600], q: 1.1 } });
  whoosh(m, { start: 0.04, dur: 0.36, gain: 0.6, from: 300, to: 2200, q: 1.3 });
  whoosh(m, { start: 0.16, dur: 0.34, gain: 0.48, from: 2400, to: 520, q: 1.4 });
  thump(m, { start: 0.34, dur: 0.26, gain: 0.68, freq: 150, freqEnd: 58, curve: 3.6, click: 0.5, clickFreq: 1300 });
  metal(m, { start: 0.34, freq: 520, dur: 0.3, gain: 0.26, decay: 5.0, partials: [1, 2.73, 4.15, 5.92], strike: 0.5 });
  gong(m, { start: 0.36, freq: 131, dur: 0.5, gain: 0.34, decay: 2.9 });
  bell(m, { start: 0.38, freq: 784, dur: 0.46, gain: 0.26, decay: 4.2 });
  chimeRun(m, { start: 0.44, notes: [1046.5, 1318.5, 1568], step: 0.04, dur: 0.24, gain: 0.14, style: 'ping' });
}

/** 混铁棍：铁棍蓄力沉响 → 横扫破空 → 混铁重砸、铁石相击。 */
function buildHuntieGun(m) {
  riser(m, { start: 0.01, dur: 0.28, gain: 0.55, from: 220, to: 1800, q: 1.0, power: 1.6 });
  whoosh(m, { start: 0.08, dur: 0.36, gain: 0.88, from: 2800, to: 340, q: 0.85 });
  m.tone({ wave: 'noise', start: 0.1, dur: 0.34, gain: 0.5, env: 'swell', power: 1.1, tremolo: { rate: 34, depth: 0.7 }, filter: { type: 'bandpass', freq: [2600, 360], q: 2.0 } });
  thump(m, { start: 0.34, dur: 0.36, gain: 1.0, freq: 96, freqEnd: 30, curve: 2.6, click: 0.5, clickFreq: 900 });
  metal(m, { start: 0.34, freq: 310, dur: 0.42, gain: 0.34, decay: 3.6, partials: [1, 1.72, 2.63, 3.9, 5.2], strike: 0.6, spread: 0.004 });
  gong(m, { start: 0.34, freq: 74, dur: 0.44, gain: 0.42, decay: 2.3 });
  m.tone({ wave: 'noise', start: 0.34, dur: 0.24, gain: 0.42, env: 'perc', attack: 0.002, curve: 4.5, filter: { type: 'bandpass', freq: [700, 2400], q: 0.8 } });
}

/** 阴阳二气瓶：一阴一阳双音对旋收摄 → 瓶口吞吸 → 真火灼烧与合盖玉鸣。 */
function buildYinyangErqiPing(m) {
  m.tone({ wave: 'sine', start: 0.02, dur: 0.58, gain: 0.46, freq: [520, 130], env: 'swell', power: 1.5, vibrato: { rate: 7, depth: 0.04 }, fm: { ratio: 1.5, index: 2.2, decay: 1.0 } });
  m.tone({ wave: 'triangle', start: 0.04, dur: 0.54, gain: 0.34, freq: [130, 620], env: 'swell', power: 1.4, vibrato: { rate: 9, depth: 0.05 } });
  m.tone({ wave: 'pink', start: 0.04, dur: 0.54, gain: 0.72, env: 'rise', power: 1.4, filter: { type: 'bandpass', freq: [300, 1900], q: 1.7 }, tremolo: { rate: 13, depth: 0.4 } });
  m.tone({ wave: 'brown', start: 0.06, dur: 0.52, gain: 0.46, env: 'swell', power: 1.2, filter: { type: 'lowpass', freq: 280, q: 0.9 } });
  crackle(m, { start: 0.4, dur: 0.42, count: 16, gain: 0.42, minFreq: 1400, maxFreq: 6000 });
  m.tone({ wave: 'saw', start: 0.42, dur: 0.34, gain: 0.3, freq: [340, 80], env: 'fall', power: 1.3, filter: { type: 'lowpass', freq: [1400, 380], q: 1.2 }, vibrato: { rate: 15, depth: 0.05 } });
  thump(m, { start: 0.56, dur: 0.26, gain: 0.8, freq: 140, freqEnd: 48, curve: 3.4, click: 0.4, clickFreq: 1100 });
  bell(m, { start: 0.56, freq: 466, dur: 0.32, gain: 0.28, decay: 4.4, partials: [[0.5, 0.35, 0.85], [1, 1, 1], [1.5, 0.3, 1.1], [2.0, 0.4, 1.25], [2.76, 0.2, 1.6]] });
  ping(m, { start: 0.6, freq: 1865, dur: 0.28, gain: 0.17, decay: 6.5 });
}

/** 捣药杵：玉杵三捣（石臼闷响） → 药臼玉磬清鸣 → 药香晶铃。 */
function buildDaoyaoChu(m) {
  whoosh(m, { start: 0.02, dur: 0.12, gain: 0.36, from: 700, to: 2000, q: 1.8 });
  for (let i = 0; i < 4; i += 1) {
    const at = 0.06 + i * 0.1;
    thump(m, { start: at, dur: 0.18, gain: 0.5 + i * 0.1, freq: 190 - i * 10, freqEnd: 72, curve: 4.2, click: 0.5, clickFreq: 1200 + i * 120, filterFreq: 700 });
    metal(m, { start: at + 0.005, freq: 620 + i * 30, dur: 0.16, gain: 0.1, decay: 6, partials: [1, 2.4, 3.6], strike: 0.2 });
  }
  chord(m, { start: 0.36, notes: [523.25, 659.25], dur: 0.36, gain: 0.08, attack: 0.05, release: 0.15, detune: 3 });
  bell(m, { start: 0.44, freq: 1046.5, dur: 0.3, gain: 0.3, decay: 4.2, partials: [[1, 1, 1], [2.0, 0.4, 1.2], [2.76, 0.28, 1.5], [5.4, 0.12, 2.1]] });
  ping(m, { start: 0.46, freq: 2093, dur: 0.24, gain: 0.2, decay: 6.0, ratio: 2.6, index: 1.8 });
  chimeRun(m, { start: 0.46, notes: [1318.5, 1568, 2093], step: 0.035, dur: 0.2, gain: 0.13, style: 'ping' });
}

/** 随心铁杆兵：冷铁棍花绕转 → 铁杆随心横扫重击 → 紫金余震。 */
function buildSuixinTieguanBing(m) {
  riser(m, { start: 0.01, dur: 0.3, gain: 0.55, from: 300, to: 2400, q: 1.1, power: 1.5 });
  m.tone({ wave: 'saw', start: 0.06, dur: 0.42, gain: 0.28, freq: [120, 240], env: 'rise', power: 1.4, vibrato: { rate: 12, depth: 0.06 }, filter: { type: 'lowpass', freq: [420, 1200], q: 1.1 } });
  for (let i = 0; i < 3; i += 1) {
    whoosh(m, { start: 0.06 + i * 0.08, dur: 0.16, gain: 0.45 + i * 0.08, from: 2600 - i * 200, to: 500 + i * 100, q: 1.4 });
  }
  metal(m, { start: 0.14, freq: 980, dur: 0.3, gain: 0.2, decay: 6.0, partials: [1, 2.07, 3.42, 5.1], strike: 0.3 });
  metal(m, { start: 0.22, freq: 1100, dur: 0.26, gain: 0.16, decay: 6.4, partials: [1, 2.07, 3.42, 5.1], strike: 0.25 });
  whoosh(m, { start: 0.34, dur: 0.28, gain: 0.85, from: 3200, to: 420, q: 0.95 });
  thump(m, { start: 0.48, dur: 0.34, gain: 0.95, freq: 112, freqEnd: 36, curve: 2.8, click: 0.55, clickFreq: 1400 });
  metal(m, { start: 0.48, freq: 430, dur: 0.4, gain: 0.36, decay: 4.0, partials: [1, 1.62, 2.36, 3.42, 4.8], strike: 0.6, spread: 0.003 });
  gong(m, { start: 0.48, freq: 92, dur: 0.36, gain: 0.36, decay: 2.6 });
  ping(m, { start: 0.54, freq: 1568, dur: 0.3, gain: 0.18, decay: 5.5, ratio: 2.8, index: 2.0 });
}

/** 七十二变：七连变音（五声音阶上行）+ 旋身收束 + 晶铃定形。 */
function buildQishierBian(m) {
  whoosh(m, { start: 0.02, dur: 0.38, gain: 0.55, from: 600, to: 3600, q: 1.6 });
  const notes = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1318.5];
  notes.forEach((f, i) => {
    const at = 0.05 + i * 0.056;
    m.tone({ wave: i % 2 ? 'triangle' : 'sine', start: at, dur: 0.085, gain: 0.3, freq: [f, f * 1.03], env: 'perc', attack: 0.002, curve: 5.5, fm: { ratio: 2.0, index: 1.2, decay: 2 } });
  });
  thump(m, { start: 0.42, dur: 0.16, gain: 0.55, freq: 190, freqEnd: 80, curve: 4.5, click: 0.45, clickFreq: 2400 });
  chimeRun(m, { start: 0.42, notes: [1046.5, 1318.5, 1568], step: 0.035, dur: 0.24, gain: 0.18, style: 'ping' });
}

/** 身外身法：拔毫毛一弹 + 三道分身破风现形 + 细碎灵光。 */
function buildShenwaiShenfa(m) {
  m.tone({ wave: 'triangle', start: 0.02, dur: 0.16, gain: 0.5, freq: [640, 320], env: 'perc', attack: 0.0015, curve: 6, vibrato: { rate: 26, depth: 0.04 } });
  click(m, { start: 0.02, dur: 0.02, gain: 0.25, freq: 2400 });
  for (let i = 0; i < 3; i += 1) {
    const at = 0.12 + i * 0.11;
    whoosh(m, { start: at, dur: 0.13, gain: 0.45, from: 700 + i * 250, to: 2600 + i * 300, q: 1.8 });
    m.tone({ wave: 'sine', start: at + 0.05, dur: 0.1, gain: 0.26, freq: [660 + i * 220, 990 + i * 260], env: 'perc', attack: 0.002, curve: 5 });
  }
  chimeRun(m, { start: 0.44, notes: [1318.5, 1568, 1976], step: 0.035, dur: 0.18, gain: 0.16, style: 'ping' });
}

/** 定身法：清越“定”音 + 冻结下滑长音 + 寒气骤停 + 金锁落扣。 */
function buildDingshenFa(m) {
  ping(m, { start: 0.03, freq: 2489, dur: 0.3, gain: 0.38, decay: 4.5, ratio: 2.76, index: 3.2 });
  bell(m, { start: 0.03, freq: 1244.5, dur: 0.32, gain: 0.26, decay: 5.2 });
  m.tone({ wave: 'sine', start: 0.08, dur: 0.34, gain: 0.38, freq: [1200, 300], env: 'fall', power: 1.2, vibrato: { rate: 18, depth: 0.02 } });
  m.tone({ wave: 'triangle', start: 0.08, dur: 0.32, gain: 0.2, freq: [1800, 450], env: 'fall', power: 1.4, filter: { type: 'lowpass', freq: [3000, 800], q: 1.2 } });
  m.tone({ wave: 'noise', start: 0.1, dur: 0.46, gain: 0.32, env: 'swell', power: 2.2, filter: { type: 'highpass', freq: [3400, 5200], q: 0.9 } });
  m.tone({ wave: 'sine', start: 0.45, dur: 0.14, gain: 0.42, freq: [740, 736], env: 'perc', attack: 0.001, curve: 7 });
  metal(m, { start: 0.45, freq: 1320, dur: 0.18, gain: 0.2, decay: 7, partials: [1, 2.1, 3.4], strike: 0.3 });
}

/** 法天象地：大地隆动上扫 + 巨灵降临的深锣、重锤与高天金芒。 */
function buildFatianXiangdi(m) {
  m.tone({ wave: 'saw', start: 0.01, dur: 0.44, gain: 0.62, freq: [38, 82], env: 'rise', power: 1.5, vibrato: { rate: 6, depth: 0.04 }, filter: { type: 'lowpass', freq: [120, 420], q: 1.4 }, tremolo: { rate: 17, depth: 0.35 } });
  whoosh(m, { start: 0.02, dur: 0.46, gain: 0.72, from: 160, to: 1200, q: 0.8, color: 'brown', power: 1.5 });
  riser(m, { start: 0.18, dur: 0.28, gain: 0.45, from: 600, to: 4200, q: 1.1, power: 1.7 });
  gong(m, { start: 0.44, freq: 62, dur: 0.46, gain: 0.62, decay: 2.2 });
  thump(m, { start: 0.44, dur: 0.42, gain: 1.0, freq: 86, freqEnd: 26, curve: 2.4, click: 0.45, clickFreq: 700 });
  bell(m, { start: 0.44, freq: 196, dur: 0.44, gain: 0.34, decay: 2.8 });
  chimeRun(m, { start: 0.48, notes: [1568, 2093, 2637], step: 0.06, dur: 0.3, gain: 0.13, style: 'ping' });
}

/** 三头六臂：三响法相铃（三头）+ 六道疾风破空（六臂）+ 金锣定势。 */
function buildSantouLiubi(m) {
  [523.25, 659.25, 783.99].forEach((f, i) => {
    const at = 0.04 + i * 0.12;
    bell(m, { start: at, freq: f, dur: 0.36, gain: 0.3, decay: 4.2, partials: [[1, 1, 1], [2.0, 0.42, 1.2], [2.76, 0.28, 1.5], [4.0, 0.16, 1.9], [5.4, 0.09, 2.3]] });
    thump(m, { start: at, dur: 0.14, gain: 0.36 + i * 0.06, freq: 150, freqEnd: 66, curve: 4.2, click: 0.35, clickFreq: 1500 });
  });
  for (let i = 0; i < 6; i += 1) {
    const at = 0.1 + i * 0.09;
    whoosh(m, { start: at, dur: 0.085, gain: 0.4 + i * 0.03, from: 900 + i * 200, to: 3200 + i * 200, q: 1.9, color: 'noise' });
    click(m, { start: at + 0.05, dur: 0.03, gain: 0.3, freq: 2100 + i * 160, q: 1.0 });
  }
  gong(m, { start: 0.5, freq: 131, dur: 0.3, gain: 0.3, decay: 3.0 });
  shimmer(m, { start: 0.5, dur: 0.16, gain: 0.12, base: 1760, count: 4, spread: 0.02 });
}

/** 三十六变：十二连变音（天罡数）+ 旋身风 + 收束三铃。 */
function buildSanshiliuBian(m) {
  whoosh(m, { start: 0.02, dur: 0.6, gain: 0.5, from: 500, to: 3200, q: 1.4, power: 1.1 });
  const scale = [392, 440, 493.88, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5, 1568, 1760];
  for (let i = 0; i < 12; i += 1) {
    const at = 0.04 + i * 0.046;
    const f = scale[i];
    m.tone({ wave: i % 3 === 0 ? 'triangle' : 'sine', start: at, dur: 0.075, gain: 0.22 + (i % 4) * 0.03, freq: [f, f * (1.02 + 0.01 * (i % 3))], env: 'perc', attack: 0.0018, curve: 5.5, fm: { ratio: i % 2 ? 2.0 : 3.0, index: 1.3, decay: 2.4 } });
  }
  chimeRun(m, { start: 0.58, notes: [1318.5, 1568, 2093], step: 0.04, dur: 0.2, gain: 0.15, style: 'ping' });
}

/** 紧箍儿咒：梵音低诵 + 五道逐次收紧、音高上攀的箍环鸣响 + 高音绷紧。 */
function buildJinguzhou(m) {
  m.tone({ wave: 'sine', start: 0.02, dur: 0.8, gain: 0.3, freq: [130.8, 138], env: 'adsr', attack: 0.1, decay: 0.1, sustain: 0.7, release: 0.25, vibrato: { rate: 4.8, depth: 0.02 } });
  m.tone({ wave: 'triangle', start: 0.04, dur: 0.74, gain: 0.16, freq: [261.6, 276], env: 'adsr', attack: 0.12, decay: 0.1, sustain: 0.6, release: 0.22, vibrato: { rate: 5.2, depth: 0.02 } });
  const pulseTimes = [0.06, 0.24, 0.4, 0.54, 0.66];
  pulseTimes.forEach((at, i) => {
    const f = 620 + i * 140;
    metal(m, { start: at, freq: f, dur: 0.26 - i * 0.02, gain: 0.24 + i * 0.04, decay: 5.2, partials: [1, 1.72, 2.65, 3.84, 5.3], strike: 0.4 });
    ping(m, { start: at, freq: f * 2.01, dur: 0.18, gain: 0.12 + i * 0.02, decay: 6.5 });
  });
  m.tone({ wave: 'sine', start: 0.3, dur: 0.5, gain: 0.16, freq: [1568, 1760], env: 'rise', power: 1.6, vibrato: { rate: 7, depth: 0.02 } });
  thump(m, { start: 0.66, dur: 0.2, gain: 0.5, freq: 126, freqEnd: 48, curve: 3.6, click: 0.25, clickFreq: 1300 });
}

/** 救命毫毛：轻弹毫毛 + 暖色上行铃音 + 护命柔光。 */
function buildJiumingHaomao(m) {
  m.tone({ wave: 'triangle', start: 0.02, dur: 0.22, gain: 0.34, freq: [660, 440], env: 'perc', attack: 0.003, curve: 5, vibrato: { rate: 24, depth: 0.03 } });
  whoosh(m, { start: 0.03, dur: 0.3, gain: 0.36, from: 800, to: 2800, q: 1.5, power: 1.2 });
  chimeRun(m, { start: 0.12, notes: [523.25, 659.25, 783.99, 1046.5], step: 0.07, dur: 0.28, gain: 0.26, style: 'bell', decay: 4.5 });
  chord(m, { start: 0.1, notes: [261.63, 392, 523.25], dur: 0.5, gain: 0.12, attack: 0.08, release: 0.2, detune: 4 });
  shimmer(m, { start: 0.34, dur: 0.14, gain: 0.1, base: 1760, count: 4, spread: 0.02 });
}

/** 蟠桃：多汁一咬 + 五声上行铃 + 暖垫与灵光。 */
function buildPantao(m) {
  m.tone({ wave: 'sine', start: 0.02, dur: 0.14, gain: 0.3, freq: [320, 660], env: 'perc', attack: 0.002, curve: 5.5 });
  chimeRun(m, { start: 0.06, notes: [523.25, 659.25, 783.99, 1046.5, 1318.5], step: 0.065, dur: 0.34, gain: 0.25, style: 'bell', decay: 4.4 });
  chord(m, { start: 0.06, notes: [261.63, 329.63, 392, 523.25], dur: 0.56, gain: 0.12, attack: 0.1, release: 0.22, detune: 4 });
  shimmer(m, { start: 0.3, dur: 0.16, gain: 0.12, base: 1568, count: 4, spread: 0.02 });
}

/** 人参果：土中一声闷破 + 玉铃绽开 + 甘露回弹与果香碎光。 */
function buildRenshenGuo(m) {
  thump(m, { start: 0.03, dur: 0.18, gain: 0.55, freq: 180, freqEnd: 70, curve: 4, click: 0.35, clickFreq: 1200 });
  m.tone({ wave: 'sine', start: 0.03, dur: 0.24, gain: 0.3, freq: [260, 520], env: 'perc', attack: 0.003, curve: 4.6 });
  bell(m, { start: 0.14, freq: 698.46, dur: 0.46, gain: 0.32, decay: 4.2, partials: [[1, 1, 1], [1.5, 0.32, 1.1], [2.0, 0.42, 1.2], [2.76, 0.26, 1.5], [4.0, 0.16, 1.9]] });
  ping(m, { start: 0.2, freq: 1396.9, dur: 0.34, gain: 0.24, decay: 5.2, ratio: 3.01, index: 2.4 });
  bubbles(m, { start: 0.18, count: 5, span: 0.3, gain: 0.18, freq: 620, rise: 1.8, dur: 0.055 });
  chimeRun(m, { start: 0.36, notes: [1046.5, 1396.9, 1568], step: 0.045, dur: 0.24, gain: 0.15, style: 'ping' });
}

// ---------------------------------------------------------------------------
// 敌方技能签名（11）：与同源我方法宝/技能做“同题异调”（更暗、更压迫）
// ---------------------------------------------------------------------------

/** 三昧神风：妖风呼啸、低频风眼与尖啸余音。 */
function buildEnemySanmeiShenfeng(m) {
  m.tone({ wave: 'pink', start: 0.01, dur: 0.82, gain: 0.9, env: 'swell', power: 0.9, filter: { type: 'bandpass', freq: [240, 1300], q: 0.9 }, tremolo: { rate: 5.5, depth: 0.35 } });
  m.tone({ wave: 'noise', start: 0.04, dur: 0.72, gain: 0.55, env: 'swell', power: 1.2, filter: { type: 'bandpass', freq: [3200, 700], q: 1.8 } });
  m.tone({ wave: 'sine', start: 0.06, dur: 0.72, gain: 0.32, freq: [150, 82], env: 'swell', power: 1.2, vibrato: { rate: 4.2, depth: 0.06 } });
  m.tone({ wave: 'sine', start: 0.2, dur: 0.5, gain: 0.2, freq: [720, 380], env: 'swell', power: 1.5, vibrato: { rate: 9, depth: 0.05 } });
  thump(m, { start: 0.52, dur: 0.3, gain: 0.68, freq: 86, freqEnd: 32, curve: 2.8, click: 0.3, clickFreq: 800 });
}

/** 三昧真火：火海轰鸣 + 上窜火舌 + 密集爆裂 + 焚天落点。 */
function buildEnemySanmeiZhenhuo(m) {
  m.tone({ wave: 'brown', start: 0.02, dur: 0.74, gain: 0.95, env: 'swell', power: 1.1, filter: { type: 'lowpass', freq: [1400, 500], q: 1.1 }, tremolo: { rate: 9, depth: 0.35 } });
  m.tone({ wave: 'pink', start: 0.04, dur: 0.66, gain: 0.78, env: 'rise', power: 1.2, filter: { type: 'bandpass', freq: [380, 1900], q: 1.0 } });
  riser(m, { start: 0.12, dur: 0.46, gain: 0.62, from: 500, to: 3400, q: 1.3, power: 1.5 });
  crackle(m, { start: 0.04, dur: 0.72, count: 26, gain: 0.5, minFreq: 1600, maxFreq: 6200, spread: 0.95 });
  thump(m, { start: 0.5, dur: 0.32, gain: 0.92, freq: 104, freqEnd: 32, curve: 2.6, click: 0.5, clickFreq: 1100 });
  gong(m, { start: 0.5, freq: 70, dur: 0.34, gain: 0.28, decay: 2.4 });
}

/** 金刚琢收兵（妖）：金琢逆向急旋 + 吸扯兵刃的倒卷气浪 + 兵刃脱手乱响。 */
function buildEnemyJingangZhuo(m) {
  m.tone({ wave: 'sine', start: 0.02, dur: 0.48, gain: 0.44, freq: [760, 220], env: 'swell', power: 1.3, vibrato: { rate: 19, depth: 0.06 }, fm: { ratio: 2.0, index: 3.6, decay: 1.0 } });
  m.tone({ wave: 'saw', start: 0.04, dur: 0.42, gain: 0.2, freq: [520, 150], env: 'rise', power: 1.4, filter: { type: 'lowpass', freq: [2400, 700], q: 1.6 } });
  m.tone({ wave: 'pink', start: 0.04, dur: 0.46, gain: 0.75, env: 'rise', power: 1.4, filter: { type: 'bandpass', freq: [520, 2200], q: 1.3 } });
  for (let i = 0; i < 6; i += 1) metal(m, { start: 0.36 + i * 0.035, freq: 520 + i * 110, dur: 0.22, gain: 0.2, decay: 5.5, partials: [1, 2.05, 3.13, 4.7], strike: 0.45 });
  thump(m, { start: 0.44, dur: 0.28, gain: 0.8, freq: 112, freqEnd: 40, curve: 3.0, click: 0.4, clickFreq: 1200 });
  metal(m, { start: 0.44, freq: 360, dur: 0.32, gain: 0.26, decay: 3.6, partials: [1, 1.72, 2.65, 3.84, 5.3], strike: 0.5 });
}

/** 分身棍法（妖）：暗涌低音下五道棍影连环砸落，末棍压场。 */
function buildEnemyFenshenGunfa(m) {
  m.tone({ wave: 'saw', start: 0.02, dur: 0.56, gain: 0.3, freq: [92, 78], env: 'swell', power: 1.2, vibrato: { rate: 14, depth: 0.06 }, filter: { type: 'lowpass', freq: 420, q: 1.2 } });
  for (let i = 0; i < 5; i += 1) {
    const at = 0.04 + i * 0.105;
    whoosh(m, { start: at, dur: 0.11, gain: 0.55, from: 600 + i * 140, to: 3000 + i * 160, q: 1.6 });
    thump(m, { start: at + 0.055, dur: 0.16 + 0.02 * i, gain: 0.5 + i * 0.08, freq: 146 + i * 6, freqEnd: 54, curve: 3.8, click: 0.55, clickFreq: 1700 + i * 120 });
    m.tone({ wave: 'square', start: at + 0.055, dur: 0.09, gain: 0.15, freq: [480 + i * 40, 210], env: 'perc', attack: 0.001, curve: 7, filter: { type: 'lowpass', freq: 1800, q: 1.0 } });
  }
  gong(m, { start: 0.5, freq: 86, dur: 0.24, gain: 0.3, decay: 3.4 });
}

/** 魔躯横扫：妖躯压境的低吼 + 巨幅低扫气浪 + 沉重砸地。 */
function buildEnemyMoquHengsao(m) {
  growl(m, { start: 0.02, dur: 0.58, gain: 0.62, freq: 84, freqEnd: 60, filter: [460, 180], vibrato: { rate: 11, depth: 0.07 }, rough: 0.4, roughRate: 20, noise: 0.45, noiseFrom: 200, noiseTo: 760 });
  whoosh(m, { start: 0.1, dur: 0.38, gain: 0.9, from: 1400, to: 220, q: 0.8, color: 'brown', power: 1.3 });
  m.tone({ wave: 'saw', start: 0.14, dur: 0.34, gain: 0.32, freq: [180, 70], env: 'swell', power: 1.3, filter: { type: 'lowpass', freq: [1200, 380], q: 1.4 } });
  thump(m, { start: 0.44, dur: 0.36, gain: 1.0, freq: 100, freqEnd: 30, curve: 2.5, click: 0.5, clickFreq: 900 });
  gong(m, { start: 0.44, freq: 68, dur: 0.38, gain: 0.3, decay: 2.4 });
  metal(m, { start: 0.44, freq: 220, dur: 0.24, gain: 0.16, decay: 5, partials: [1, 2.4, 3.9, 5.5], strike: 0.4 });
}

/** 人种袋（妖）：更低更暗的倒吸旋涡、布袋翻卷与袋底闷鸣。 */
function buildEnemyRenzhongDai(m) {
  riser(m, { start: 0.02, dur: 0.5, gain: 0.85, from: 240, to: 1700, q: 1.2, color: 'brown', power: 1.3 });
  m.tone({ wave: 'saw', start: 0.04, dur: 0.52, gain: 0.34, freq: [110, 58], env: 'swell', power: 1.5, vibrato: { rate: 8, depth: 0.05 }, filter: { type: 'lowpass', freq: [700, 240], q: 1.4 } });
  m.tone({ wave: 'pink', start: 0.1, dur: 0.42, gain: 0.55, env: 'rise', power: 1.5, filter: { type: 'bandpass', freq: [600, 1900], q: 1.7 }, tremolo: { rate: 11, depth: 0.45 } });
  m.tone({ wave: 'pink', start: 0.42, dur: 0.18, gain: 0.6, env: 'perc', attack: 0.006, curve: 5, filter: { type: 'lowpass', freq: 900, q: 1.0 } });
  thump(m, { start: 0.46, dur: 0.32, gain: 0.92, freq: 112, freqEnd: 36, curve: 2.8, click: 0.35, clickFreq: 800 });
  bell(m, { start: 0.48, freq: 196, dur: 0.34, gain: 0.22, decay: 4, partials: [[0.5, 0.4, 0.85], [1, 1, 1], [1.48, 0.42, 1.1], [2.0, 0.34, 1.25], [2.76, 0.2, 1.6]] });
}

/** 紫金铃（妖）：失谐双铃连摇、黄沙妖烟气声与低频压迫。 */
function buildEnemyZijinLing(m) {
  const pulses = [0.05, 0.16, 0.28, 0.4, 0.52];
  pulses.forEach((at, i) => {
    const f = 592 + (i % 2 ? -28 : 30) + i * 14;
    bell(m, { start: at, freq: f, dur: 0.34, gain: 0.3 + i * 0.02, decay: 4.2, partials: [[0.5, 0.3, 0.9], [1, 1, 1], [1.5, 0.36, 1.2], [2.0, 0.42, 1.3], [2.76, 0.32, 1.7], [5.4, 0.14, 2.3]] });
    metal(m, { start: at, freq: f * 2.65, dur: 0.2, gain: 0.12, decay: 7, partials: [1, 2.2, 3.5], strike: 0.3 });
  });
  m.tone({ wave: 'pink', start: 0.08, dur: 0.7, gain: 0.36, env: 'swell', power: 1.2, filter: { type: 'bandpass', freq: [1100, 2600], q: 2.2 } });
  thump(m, { start: 0.42, dur: 0.32, gain: 0.72, freq: 104, freqEnd: 38, curve: 3.0, click: 0.4, clickFreq: 1200 });
  m.tone({ wave: 'sine', start: 0.42, dur: 0.4, gain: 0.24, freq: [98, 72], env: 'perc', attack: 0.01, curve: 3.2 });
}

/** 吞人：巨口开合、獠牙咬合与喉间下坠吞咽。 */
function buildEnemyTunren(m) {
  whoosh(m, { start: 0.02, dur: 0.22, gain: 0.6, from: 300, to: 1100, q: 1.0, color: 'brown' });
  growl(m, { start: 0.03, dur: 0.46, gain: 0.42, freq: 96, freqEnd: 62, filter: [440, 170], vibrato: { rate: 12, depth: 0.07 }, rough: 0.55, roughRate: 23, noise: 0.4, noiseFrom: 240, noiseTo: 740 });
  click(m, { start: 0.22, dur: 0.035, gain: 0.55, freq: 1400, q: 0.8 });
  thump(m, { start: 0.22, dur: 0.14, gain: 0.72, freq: 170, freqEnd: 70, curve: 4.5, click: 0.6, clickFreq: 1900 });
  m.tone({ wave: 'sine', start: 0.3, dur: 0.3, gain: 0.68, freq: [260, 72], env: 'fall', power: 1.2, vibrato: { rate: 10, depth: 0.04 } });
  m.tone({ wave: 'triangle', start: 0.32, dur: 0.3, gain: 0.3, freq: [390, 110], env: 'fall', power: 1.4, filter: { type: 'lowpass', freq: 900, q: 1.2 } });
  thump(m, { start: 0.46, dur: 0.24, gain: 0.8, freq: 96, freqEnd: 38, curve: 3.2, click: 0.3, clickFreq: 800 });
}

/** 卷鼻：象鼻号角般上扬的鼻音 + 卷吸风压与沉重鼻槌落地。 */
function buildEnemyJuanbi(m) {
  m.tone({ wave: 'saw', start: 0.03, dur: 0.36, gain: 0.5, freq: [190, 520], env: 'swell', power: 1.4, vibrato: { rate: 13, depth: 0.05 }, filter: { type: 'bandpass', freq: [700, 1900], q: 2.4 } });
  m.tone({ wave: 'saw', start: 0.05, dur: 0.34, gain: 0.28, freq: [196, 530], env: 'swell', power: 1.6, vibrato: { rate: 15, depth: 0.06 }, filter: { type: 'bandpass', freq: [1200, 2800], q: 2.8 } });
  m.tone({ wave: 'sine', start: 0.03, dur: 0.36, gain: 0.22, freq: [95, 260], env: 'swell', power: 1.5 });
  whoosh(m, { start: 0.28, dur: 0.34, gain: 0.8, from: 2400, to: 420, q: 1.4, power: 1.3 });
  m.tone({ wave: 'brown', start: 0.34, dur: 0.32, gain: 0.5, env: 'swell', power: 1.2, filter: { type: 'lowpass', freq: 300, q: 0.9 } });
  thump(m, { start: 0.5, dur: 0.24, gain: 0.78, freq: 118, freqEnd: 44, curve: 3.4, click: 0.35, clickFreq: 1000 });
}

/** 双翅席卷：两轮巨翼压风、裂空尖啸与终末拍击。 */
function buildEnemyShuangchiXijuan(m) {
  for (let i = 0; i < 2; i += 1) {
    const at = 0.02 + i * 0.3;
    m.tone({ wave: 'pink', start: at, dur: 0.36, gain: 0.95 - i * 0.05, env: 'swell', power: 1.1, filter: { type: 'bandpass', freq: [1500 - i * 300, 260], q: 0.8 } });
    whoosh(m, { start: at, dur: 0.3, gain: 0.64, from: 2600 - i * 500, to: 300, q: 1.1, color: 'noise' });
  }
  m.tone({ wave: 'saw', start: 0.26, dur: 0.28, gain: 0.36, freq: [2500, 1400], env: 'swell', power: 1.2, vibrato: { rate: 34, depth: 0.07 }, filter: { type: 'bandpass', freq: [2100, 3300], q: 2.6 } });
  m.tone({ wave: 'sine', start: 0.26, dur: 0.28, gain: 0.28, freq: [2600, 1700], env: 'swell', power: 1.5, vibrato: { rate: 30, depth: 0.08 } });
  thump(m, { start: 0.56, dur: 0.32, gain: 0.95, freq: 104, freqEnd: 32, curve: 2.7, click: 0.5, clickFreq: 1200 });
  gong(m, { start: 0.56, freq: 74, dur: 0.32, gain: 0.28, decay: 2.5 });
}

/** 九口擒人：九连咬合（音高渐降）+ 末口深咬 + 喉底低吼。 */
function buildEnemyJiukouQinren(m) {
  for (let i = 0; i < 9; i += 1) {
    const at = 0.03 + i * 0.062;
    const f = 1500 - i * 70;
    click(m, { start: at, dur: 0.03, gain: 0.46 + (i % 3) * 0.04, freq: f, q: 1.2 });
    thump(m, { start: at, dur: 0.075, gain: 0.34 + (i === 8 ? 0.4 : 0.02 * i), freq: 176 - i * 6, freqEnd: 78, curve: 6, click: 0.5, clickFreq: 1700 - i * 50 });
    if (i % 2 === 0) m.tone({ wave: 'square', start: at, dur: 0.05, gain: 0.12, freq: [420 - i * 18, 210], env: 'perc', attack: 0.0008, curve: 7, filter: { type: 'lowpass', freq: 1500, q: 1.1 } });
  }
  growl(m, { start: 0.5, dur: 0.32, gain: 0.32, freq: 92, freqEnd: 66, filter: [420, 180], vibrato: { rate: 18, depth: 0.07 }, rough: 0.55, roughRate: 26, noise: 0.35, noiseFrom: 220, noiseTo: 700 });
  thump(m, { start: 0.64, dur: 0.26, gain: 0.92, freq: 104, freqEnd: 38, curve: 3.0, click: 0.45, clickFreq: 1200 });
}

// ---------------------------------------------------------------------------
// 敌方技能签名·音色族（issue #4 M3：38 妖类扩充 69 条）
// 每条新签名 = 音色族配方 × 由 slug 哈希派生的音高系数 p（确定性，无需逐条手写）。
// ---------------------------------------------------------------------------

/** 兵器（刀枪剑叉钩铲戟）：拔刃破风 + 金铁交击 + 落点。 */
function buildM3Blade(m, p) {
  whoosh(m, { start: 0.01, dur: 0.2, gain: 0.72, from: 2400 * p, to: 520, q: 1.5 });
  riser(m, { start: 0.02, dur: 0.16, gain: 0.4, from: 700 * p, to: 3200 * p, q: 1.6, power: 1.7 });
  metal(m, { start: 0.18, freq: 620 * p, dur: 0.26, gain: 0.32, decay: 5.5, partials: [1, 2.13, 3.42, 4.9], strike: 0.55 });
  thump(m, { start: 0.18, dur: 0.22, gain: 0.85, freq: 150 * p, freqEnd: 52, curve: 3.4, click: 0.5, clickFreq: 1500 * p });
  bell(m, { start: 0.2, freq: 1180 * p, dur: 0.24, gain: 0.18, decay: 6, partials: [[1, 1, 1], [2.0, 0.35, 1.2], [2.76, 0.24, 1.5]] });
}

/** 钝器（锤棍杖杵山）：重压风声 + 深沉砸落 + 低鸣。 */
function buildM3Blunt(m, p) {
  whoosh(m, { start: 0.01, dur: 0.3, gain: 0.7, from: 1500 * p, to: 260, q: 1.0, power: 1.3 });
  thump(m, { start: 0.22, dur: 0.34, gain: 1.0, freq: 108 * p, freqEnd: 34, curve: 2.7, click: 0.55, clickFreq: 900 });
  gong(m, { start: 0.22, freq: 84 * p, dur: 0.4, gain: 0.3, decay: 2.6 });
  metal(m, { start: 0.23, freq: 300 * p, dur: 0.24, gain: 0.2, decay: 5, partials: [1, 2.4, 3.9, 5.5], strike: 0.4 });
  m.tone({ wave: 'brown', start: 0.24, dur: 0.3, gain: 0.32, env: 'perc', attack: 0.008, curve: 3.4, filter: { type: 'lowpass', freq: 300, q: 0.9 } });
}

/** 火系：火海轰鸣 + 爆裂 + 焚风落点。 */
function buildM3Fire(m, p) {
  m.tone({ wave: 'brown', start: 0.02, dur: 0.6, gain: 0.85, env: 'swell', power: 1.1, filter: { type: 'lowpass', freq: [1300 * p, 480], q: 1.1 }, tremolo: { rate: 9, depth: 0.35 } });
  riser(m, { start: 0.1, dur: 0.36, gain: 0.55, from: 460 * p, to: 3000 * p, q: 1.3, power: 1.5 });
  crackle(m, { start: 0.04, dur: 0.58, count: 20, gain: 0.45, minFreq: 1600, maxFreq: 6000, spread: 0.95 });
  thump(m, { start: 0.44, dur: 0.28, gain: 0.9, freq: 104 * p, freqEnd: 34, curve: 2.6, click: 0.5, clickFreq: 1100 });
  bell(m, { start: 0.46, freq: 392 * p, dur: 0.3, gain: 0.2, decay: 3.4 });
}

/** 风系/烟沙遁走：呼啸扫频 + 低频风眼 + 终末风推。 */
function buildM3Wind(m, p) {
  m.tone({ wave: 'pink', start: 0.01, dur: 0.62, gain: 0.85, env: 'swell', power: 1.0, filter: { type: 'bandpass', freq: [260 * p, 1500 * p], q: 1.0 }, tremolo: { rate: 6, depth: 0.35 } });
  whoosh(m, { start: 0.1, dur: 0.3, gain: 0.7, from: 2600 * p, to: 380, q: 1.2 });
  m.tone({ wave: 'sine', start: 0.06, dur: 0.5, gain: 0.26, freq: [140 * p, 78], env: 'swell', power: 1.2, vibrato: { rate: 4.5, depth: 0.05 } });
  thump(m, { start: 0.46, dur: 0.24, gain: 0.72, freq: 96 * p, freqEnd: 36, curve: 2.8, click: 0.3, clickFreq: 800 });
}

/** 水系：翻波浪涌 + 水泡连弹 + 压低落点。 */
function buildM3Water(m, p) {
  whoosh(m, { start: 0.02, dur: 0.44, gain: 0.8, from: 300 * p, to: 2000 * p, q: 0.9, power: 1.4 });
  bubbles(m, { start: 0.1, count: 9, span: 0.4, gain: 0.24, freq: 380 * p, rise: 1.7, dur: 0.06 });
  m.tone({ wave: 'brown', start: 0.06, dur: 0.4, gain: 0.4, env: 'swell', power: 1.2, filter: { type: 'lowpass', freq: 500, q: 0.9 } });
  thump(m, { start: 0.4, dur: 0.26, gain: 0.85, freq: 108 * p, freqEnd: 38, curve: 3.0, click: 0.4, clickFreq: 900 });
  bell(m, { start: 0.42, freq: 660 * p, dur: 0.3, gain: 0.18, decay: 4.4 });
}

/** 毒系/怨气：虫鸣锯齿 + 浊气翻涌 + 毒刺突点。 */
function buildM3Venom(m, p) {
  m.tone({ wave: 'saw', start: 0.02, dur: 0.42, gain: 0.4, freq: [170 * p, 210 * p], env: 'swell', power: 1.1, tremolo: { rate: 30, depth: 0.85 }, filter: { type: 'bandpass', freq: [460 * p, 1300 * p], q: 2.0 } });
  m.tone({ wave: 'pink', start: 0.06, dur: 0.44, gain: 0.5, env: 'swell', power: 1.3, filter: { type: 'bandpass', freq: [900 * p, 300], q: 1.2 } });
  whoosh(m, { start: 0.3, dur: 0.14, gain: 0.5, from: 2800 * p, to: 700, q: 1.8 });
  thump(m, { start: 0.4, dur: 0.2, gain: 0.75, freq: 150 * p, freqEnd: 60, curve: 3.8, click: 0.5, clickFreq: 1900 });
  m.tone({ wave: 'sine', start: 0.42, dur: 0.22, gain: 0.22, freq: [420 * p, 180], env: 'fall', power: 1.3, vibrato: { rate: 11, depth: 0.05 } });
}

/** 捕获（瓶/袋/铙/吞卷）：倒吸漩涡 + 收束闷响 + 低沉封音。 */
function buildM3Capture(m, p) {
  riser(m, { start: 0.02, dur: 0.4, gain: 0.8, from: 260 * p, to: 1700 * p, q: 1.3, color: 'brown', power: 1.4 });
  m.tone({ wave: 'sine', start: 0.06, dur: 0.4, gain: 0.4, freq: [400 * p, 110], env: 'swell', power: 1.4, vibrato: { rate: 9, depth: 0.04 } });
  whoosh(m, { start: 0.08, dur: 0.32, gain: 0.55, from: 2000 * p, to: 320, q: 1.2 });
  m.tone({ wave: 'pink', start: 0.36, dur: 0.18, gain: 0.55, env: 'perc', attack: 0.005, curve: 5, filter: { type: 'lowpass', freq: 800, q: 1.0 } });
  thump(m, { start: 0.4, dur: 0.28, gain: 0.9, freq: 112 * p, freqEnd: 38, curve: 3.0, click: 0.4, clickFreq: 900 });
  bell(m, { start: 0.42, freq: 233 * p, dur: 0.3, gain: 0.2, decay: 4, partials: [[0.5, 0.4, 0.85], [1, 1, 1], [1.48, 0.42, 1.1], [2.0, 0.3, 1.25]] });
}

/** 走兽（扑咬冲撞爪）：低吼 + 扑风 + 重击。 */
function buildM3Beast(m, p) {
  growl(m, { start: 0.02, dur: 0.4, gain: 0.55, freq: 130 * p, freqEnd: 86 * p, filter: [700 * p, 320], vibrato: { rate: 18, depth: 0.09 }, rough: 0.55, roughRate: 26, noise: 0.35, noiseFrom: 350, noiseTo: 1100 });
  whoosh(m, { start: 0.12, dur: 0.16, gain: 0.7, from: 3000 * p, to: 800, q: 1.8 });
  thump(m, { start: 0.26, dur: 0.24, gain: 0.9, freq: 130 * p, freqEnd: 46, curve: 3.4, click: 0.5, clickFreq: 1300 });
  m.tone({ wave: 'triangle', start: 0.26, dur: 0.18, gain: 0.22, freq: [240 * p, 110], env: 'perc', curve: 5 });
}

/** 心神/幻象/聆听：游移气声 + 幽音颤吟 + 一点清铃。 */
function buildM3Spirit(m, p) {
  m.tone({ wave: 'pink', start: 0.01, dur: 0.5, gain: 0.6, env: 'swell', power: 1.2, filter: { type: 'bandpass', freq: [460 * p, 1400 * p], q: 2.4 }, tremolo: { rate: 7, depth: 0.45 } });
  m.tone({ wave: 'sine', start: 0.06, dur: 0.46, gain: 0.3, freq: [520 * p, 300 * p], env: 'swell', power: 1.3, vibrato: { rate: 7.5, depth: 0.05 } });
  m.tone({ wave: 'triangle', start: 0.1, dur: 0.4, gain: 0.18, freq: [545 * p, 316 * p], env: 'swell', power: 1.5, vibrato: { rate: 9, depth: 0.06 } });
  ping(m, { start: 0.34, freq: 1568 * p, dur: 0.24, gain: 0.2, decay: 6, ratio: 3.01, index: 2.0 });
  thump(m, { start: 0.36, dur: 0.18, gain: 0.42, freq: 96 * p, freqEnd: 44, curve: 3.2, click: 0.15, clickFreq: 1000 });
}

/** 雷法：劈空爆响 + 金铁余震 + 轰雷滚落。 */
function buildM3Thunder(m, p) {
  m.tone({ wave: 'noise', start: 0.01, dur: 0.12, gain: 0.85, env: 'perc', attack: 0.0006, curve: 6, filter: { type: 'bandpass', freq: [1600 * p, 4200 * p], q: 0.9 } });
  metal(m, { start: 0.02, freq: 900 * p, dur: 0.3, gain: 0.3, decay: 4.5, partials: [1, 2.4, 3.7, 5.2], strike: 0.6 });
  thump(m, { start: 0.03, dur: 0.3, gain: 0.95, freq: 120 * p, freqEnd: 36, curve: 2.8, click: 0.5, clickFreq: 1500 });
  m.tone({ wave: 'brown', start: 0.12, dur: 0.44, gain: 0.55, env: 'perc', attack: 0.004, curve: 3, filter: { type: 'lowpass', freq: 380, q: 0.9 } });
  crackle(m, { start: 0.06, dur: 0.4, count: 12, gain: 0.3, minFreq: 2000, maxFreq: 6200 });
}

/** 丝网/根须：细索抖响 + 缠束下压 + 收网闷点。 */
function buildM3Web(m, p) {
  rattle(m, { start: 0.02, count: 6, gap: 0.05, jitter: 0.008, dur: 0.04, gain: 0.3, freq: 900 * p, freqEnd: 480 * p, noise: 0.4, noiseFreq: 2600 });
  whoosh(m, { start: 0.08, dur: 0.3, gain: 0.6, from: 1800 * p, to: 420, q: 1.3, power: 1.3 });
  m.tone({ wave: 'saw', start: 0.12, dur: 0.3, gain: 0.22, freq: [300 * p, 140 * p], env: 'swell', power: 1.3, filter: { type: 'lowpass', freq: 1400, q: 1.2 }, vibrato: { rate: 16, depth: 0.05 } });
  m.tone({ wave: 'pink', start: 0.34, dur: 0.18, gain: 0.5, env: 'perc', attack: 0.005, curve: 5, filter: { type: 'lowpass', freq: 700, q: 1.0 } });
  thump(m, { start: 0.38, dur: 0.22, gain: 0.8, freq: 118 * p, freqEnd: 44, curve: 3.2, click: 0.35, clickFreq: 1000 });
}

/** 魅惑/猜枚/假相：晶铃连音 + 碎光浮游 + 柔压收束。 */
function buildM3Charm(m, p) {
  chimeRun(m, { start: 0.02, notes: [1046.5 * p, 1318.5 * p, 1568 * p, 1318.5 * p], step: 0.08, dur: 0.24, gain: 0.24, style: 'ping', fmRatio: 3.01, fmIndex: 2.2 });
  m.tone({ wave: 'pink', start: 0.04, dur: 0.5, gain: 0.35, env: 'swell', power: 1.4, filter: { type: 'bandpass', freq: [700 * p, 1800 * p], q: 1.6 }, tremolo: { rate: 9, depth: 0.4 } });
  shimmer(m, { start: 0.24, dur: 0.22, gain: 0.12, base: 1900 * p, count: 5, spread: 0.03 });
  m.tone({ wave: 'sine', start: 0.3, dur: 0.28, gain: 0.24, freq: [440 * p, 220 * p], env: 'fall', power: 1.3, vibrato: { rate: 8, depth: 0.04 } });
  thump(m, { start: 0.42, dur: 0.18, gain: 0.5, freq: 130 * p, freqEnd: 56, curve: 3.6, click: 0.25, clickFreq: 1200 });
}

const M3_FAMILY_BUILDERS = {
  blade: buildM3Blade,
  blunt: buildM3Blunt,
  fire: buildM3Fire,
  wind: buildM3Wind,
  water: buildM3Water,
  venom: buildM3Venom,
  capture: buildM3Capture,
  beast: buildM3Beast,
  spirit: buildM3Spirit,
  thunder: buildM3Thunder,
  web: buildM3Web,
  charm: buildM3Charm,
};

/** issue #4 M3 新增敌方技能签名 69 条：[slug, 名称, 音色族, 时长]。与 config/enemies.json 技能 id 一一对应。 */
const M3_ENEMY_SIGNATURES = [
  ['qingman-zhizhang', '轻慢之障', 'spirit', 0.74],
  ['wangnian-huanxiang', '妄念幻象', 'spirit', 0.7],
  ['hupu', '虎扑', 'beast', 0.56],
  ['hushi', '虎噬', 'beast', 0.6],
  ['fuji', '伏击', 'beast', 0.58],
  ['heiying-qiang', '黑缨枪', 'blade', 0.6],
  ['huafeng-dun', '化风遁', 'wind', 0.62],
  ['diangang-cha', '点钢叉', 'blade', 0.58],
  ['baigu-zhua', '白骨爪', 'beast', 0.58],
  ['yuanqi-chanshen', '怨气缠身', 'venom', 0.66],
  ['heiyan-dingshenfa', '黑眼定身法', 'spirit', 0.64],
  ['zhangang-dao', '蘸钢刀', 'blade', 0.56],
  ['yangzhi-yujingping', '羊脂玉净瓶', 'capture', 0.8],
  ['qixing-jian', '七星剑', 'blade', 0.6],
  ['laojun-bajiaoshan', '老君芭蕉扇', 'fire', 0.8],
  ['zijin-honghulu', '紫金红葫芦', 'capture', 0.8],
  ['yishan-daohai', '移山倒海', 'blunt', 0.78],
  ['gang-dao', '钢刀', 'blade', 0.56],
  ['huojian-qiang', '火尖枪', 'blade', 0.6],
  ['liehuo-nongyan', '烈火浓烟', 'fire', 0.7],
  ['zhujie-gangbian', '竹节钢鞭', 'blade', 0.6],
  ['heishui-fanbo', '黑水翻波', 'water', 0.74],
  ['wulei-fa', '五雷法', 'thunder', 0.72],
  ['yunti-xiansheng', '云梯显圣', 'spirit', 0.7],
  ['geban-caimei', '隔板猜枚', 'charm', 0.66],
  ['jiuban-chitongchui', '九瓣赤铜锤', 'blunt', 0.68],
  ['hanfeng-daxue', '寒风大雪', 'wind', 0.8],
  ['qingniu-chongzhuang', '青牛冲撞', 'beast', 0.66],
  ['ruyi-jingou', '如意金钩', 'blade', 0.6],
  ['luotai-quanshuiji', '落胎泉水击', 'water', 0.66],
  ['daoma-duzhuang', '倒马毒桩', 'venom', 0.7],
  ['sangu-gangcha', '三股钢叉', 'blade', 0.58],
  ['liuer-lingyin', '六耳聆音', 'spirit', 0.7],
  ['tiegan-luanbang', '铁杆兵·乱棒', 'blade', 0.72],
  ['bajiaoshan-huishan', '芭蕉扇·挥扇', 'wind', 0.84],
  ['qingfeng-shuangjian', '青锋双剑', 'blade', 0.62],
  ['huntie-gun', '混铁棍', 'blunt', 0.64],
  ['bainiu-jujiao', '白牛巨角', 'beast', 0.7],
  ['jiutou-qigong', '九头齐攻', 'beast', 0.78],
  ['yueya-chan', '月牙铲', 'blade', 0.6],
  ['muxian-shihui', '木仙诗会', 'charm', 0.72],
  ['chan-gen', '缠根', 'web', 0.66],
  ['langya-bang', '狼牙棒', 'blunt', 0.62],
  ['jinnao-hezhao', '金铙合罩', 'capture', 0.82],
  ['tunxi', '吞吸', 'capture', 0.72],
  ['panjiao', '盘绞', 'beast', 0.64],
  ['zijinling-yan', '紫金铃·烟', 'wind', 0.68],
  ['zijinling-sha', '紫金铃·沙', 'wind', 0.7],
  ['jinmaohou-puji', '金毛犼扑击', 'beast', 0.64],
  ['sisheng-chanfu', '丝绳缠缚', 'web', 0.66],
  ['zhuwang-kundi', '蛛网困敌', 'web', 0.72],
  ['qianyan-jinguang', '千眼金光', 'charm', 0.82],
  ['wugong-du', '蜈蚣毒', 'venom', 0.68],
  ['changqiang', '长枪', 'blade', 0.56],
  ['yinyang-erqiping', '阴阳二气瓶', 'capture', 0.84],
  ['fangtian-ji', '方天戟', 'blade', 0.6],
  ['panlong-guaizhang', '蟠龙拐杖', 'blunt', 0.6],
  ['hanguang-dun', '寒光遁', 'wind', 0.62],
  ['shuang-jian', '双剑', 'blade', 0.62],
  ['yixie-ji', '遗鞋计', 'charm', 0.66],
  ['nayun-shou', '拿云手', 'capture', 0.7],
  ['fenban-meihuaji', '分瓣梅花计', 'charm', 0.68],
  ['siming-chan', '四明铲', 'blade', 0.62],
  ['shehui-qiebing', '设会窃兵', 'capture', 0.72],
  ['jiuling-shengzhao', '九灵圣爪', 'beast', 0.6],
  ['sanxi-heji', '三犀合击', 'beast', 0.72],
  ['jafo-daoyou', '假佛盗油', 'charm', 0.7],
  ['daoyao-chu', '捣药杵', 'blunt', 0.66],
  ['jiagongzhu-paoxiuqiu', '假公主·抛绣球', 'charm', 0.68],
];

const M3_ENEMY_DEFS = M3_ENEMY_SIGNATURES.map(([slug, name, family, duration]) => ({
  id: `sig-enemy-${slug}`,
  name,
  duration,
  build: (m) => M3_FAMILY_BUILDERS[family](m, 0.85 + (fnv1a(slug) % 40) / 100),
}));

// ---------------------------------------------------------------------------
// 通用分工音（25）：起手 → 命中/受击 → 格挡/闪避/护盾 → 治疗/复活 →
// 状态（灼烧/眩晕/封印/增益/减益）→ 守护/防御/反击/落空 → 阵亡/被擒 → 妖王绝技
// ---------------------------------------------------------------------------

/** 聚气起手（我方）：暖色上行气旋 + 聚气双音 + 起手清铃。 */
function buildCast(m) {
  riser(m, { start: 0.01, dur: 0.34, gain: 0.55, from: 380, to: 1800, q: 1.6, power: 1.6 });
  m.tone({ wave: 'sine', start: 0.02, dur: 0.34, gain: 0.34, freq: [261.63, 523.25], env: 'rise', power: 1.4, vibrato: { rate: 5.5, depth: 0.015 } });
  m.tone({ wave: 'triangle', start: 0.06, dur: 0.28, gain: 0.2, freq: [392, 783.99], env: 'rise', power: 1.6, vibrato: { rate: 6, depth: 0.02 } });
  chimeRun(m, { start: 0.24, notes: [1046.5, 1318.5], step: 0.05, dur: 0.12, gain: 0.12, style: 'ping' });
}

/** 妖法起手（敌方）：棕噪暗涌 + 三全音失谐上攀 + 阴风卷起。 */
function buildEnemyCast(m) {
  riser(m, { start: 0.01, dur: 0.38, gain: 0.62, from: 180, to: 1100, q: 1.3, color: 'brown', power: 1.5 });
  m.tone({ wave: 'saw', start: 0.02, dur: 0.4, gain: 0.34, freq: [110, 220], env: 'rise', power: 1.4, vibrato: { rate: 7, depth: 0.04 }, filter: { type: 'lowpass', freq: [320, 900], q: 1.6 } });
  m.tone({ wave: 'triangle', start: 0.06, dur: 0.36, gain: 0.22, freq: [155.56, 311.13], env: 'rise', power: 1.6 });
  m.tone({ wave: 'sine', start: 0.1, dur: 0.32, gain: 0.16, freq: [233.08, 466.16], env: 'rise', power: 1.8, vibrato: { rate: 9, depth: 0.04 } });
  m.tone({ wave: 'pink', start: 0.16, dur: 0.28, gain: 0.3, env: 'rise', power: 1.8, filter: { type: 'bandpass', freq: [600, 2400], q: 1.8 } });
}

/** 破风挥击：干脆的短促上扫风刃。 */
function buildWhoosh(m) {
  whoosh(m, { start: 0.01, dur: 0.22, gain: 0.95, from: 650, to: 3800, q: 1.8, env: 'swell', power: 1.5 });
  m.tone({ wave: 'noise', start: 0.03, dur: 0.18, gain: 0.45, env: 'swell', power: 1.8, filter: { type: 'bandpass', freq: [2600, 4800], q: 2.4 } });
}

/** 命中冲击：低频冲拳 + 噪声瞬态 + 中频躯干回响。 */
function buildHit(m) {
  thump(m, { start: 0.01, dur: 0.22, gain: 1.0, freq: 165, freqEnd: 48, curve: 3.2, click: 0.7, clickFreq: 1900 });
  m.tone({ wave: 'noise', start: 0.01, dur: 0.09, gain: 0.7, env: 'perc', attack: 0.0008, curve: 7, filter: { type: 'bandpass', freq: [1200, 3400], q: 0.9 } });
  m.tone({ wave: 'triangle', start: 0.012, dur: 0.12, gain: 0.34, freq: [420, 160], env: 'perc', attack: 0.001, curve: 6 });
}

/** 我方受创：闷响 + 痛呼般下行双音（亮而短）。 */
function buildHurtAlly(m) {
  thump(m, { start: 0.01, dur: 0.24, gain: 0.85, freq: 140, freqEnd: 48, curve: 3.6, click: 0.45, clickFreq: 1300 });
  m.tone({ wave: 'triangle', start: 0.02, dur: 0.28, gain: 0.36, freq: [420, 210], env: 'fall', power: 1.0, vibrato: { rate: 9, depth: 0.05 } });
  m.tone({ wave: 'sine', start: 0.04, dur: 0.24, gain: 0.24, freq: [640, 330], env: 'fall', power: 1.3, vibrato: { rate: 12, depth: 0.05 } });
  m.tone({ wave: 'noise', start: 0.01, dur: 0.07, gain: 0.35, env: 'perc', attack: 0.001, curve: 7, filter: { type: 'bandpass', freq: [900, 2400], q: 1.1 } });
}

/** 敌方受创：更沉更暗的一击 + 妖躯低哑下滑音。 */
function buildHurtEnemy(m) {
  thump(m, { start: 0.01, dur: 0.26, gain: 0.95, freq: 120, freqEnd: 38, curve: 3.0, click: 0.5, clickFreq: 1100 });
  m.tone({ wave: 'saw', start: 0.02, dur: 0.26, gain: 0.3, freq: [220, 110], env: 'fall', power: 1.0, filter: { type: 'lowpass', freq: 900, q: 1.3 }, vibrato: { rate: 16, depth: 0.06 } });
  m.tone({ wave: 'triangle', start: 0.03, dur: 0.24, gain: 0.24, freq: [330, 180], env: 'fall', power: 1.2 });
  m.tone({ wave: 'pink', start: 0.01, dur: 0.16, gain: 0.28, env: 'perc', attack: 0.002, curve: 5, filter: { type: 'bandpass', freq: [500, 1600], q: 1.0 } });
}

/** 格挡：铁器短鸣 + 中频顿挫 + 瞬态擦响。 */
function buildBlock(m) {
  metal(m, { start: 0.01, freq: 520, dur: 0.24, gain: 0.32, decay: 5.5, partials: [1, 2.13, 3.42, 4.9, 6.1], strike: 0.7 });
  thump(m, { start: 0.01, dur: 0.18, gain: 0.62, freq: 156, freqEnd: 64, curve: 4.2, click: 0.5, clickFreq: 1500 });
  m.tone({ wave: 'noise', start: 0.01, dur: 0.05, gain: 0.42, env: 'perc', attack: 0.0008, curve: 7, filter: { type: 'bandpass', freq: [1800, 4200], q: 1.2 } });
}

/** 完美格挡：高频“叮”如碎玉 + 铜铃泛光 + 三连晶铃。 */
function buildPerfectBlock(m) {
  ping(m, { start: 0.01, freq: 2637, dur: 0.36, gain: 0.38, decay: 4.5, ratio: 3.01, index: 3.2 });
  bell(m, { start: 0.015, freq: 1318.5, dur: 0.4, gain: 0.32, decay: 4.0, partials: [[1, 1, 1], [2.0, 0.4, 1.2], [2.76, 0.28, 1.5], [4.0, 0.16, 1.9], [5.4, 0.1, 2.3]] });
  metal(m, { start: 0.01, freq: 1046.5, dur: 0.3, gain: 0.18, decay: 6.5, partials: [1, 1.5, 2.2, 3.1], strike: 0.6 });
  chimeRun(m, { start: 0.12, notes: [2093, 2637, 3136], step: 0.045, dur: 0.22, gain: 0.14, style: 'ping' });
  thump(m, { start: 0.01, dur: 0.14, gain: 0.36, freq: 170, freqEnd: 74, curve: 5, click: 0.3, clickFreq: 2200 });
}

/** 闪避：轻快上扫气流 + 一道细高频，无低频落点。 */
function buildDodge(m) {
  whoosh(m, { start: 0.01, dur: 0.2, gain: 0.8, from: 900, to: 5200, q: 2.2, color: 'noise', env: 'swell', power: 1.4 });
  m.tone({ wave: 'sine', start: 0.03, dur: 0.16, gain: 0.16, freq: [900, 1700], env: 'rise', power: 1.5 });
  m.tone({ wave: 'noise', start: 0.07, dur: 0.14, gain: 0.4, env: 'swell', power: 1.8, filter: { type: 'highpass', freq: [3600, 6000], q: 0.8 } });
}

/** 护盾：暖色上行双音成罩 + 气膜 + 玉铃与灵泡。 */
function buildShield(m) {
  m.tone({ wave: 'sine', start: 0.01, dur: 0.44, gain: 0.42, freq: [261.63, 523.25], env: 'adsr', attack: 0.04, decay: 0.1, sustain: 0.75, release: 0.16, vibrato: { rate: 5, depth: 0.02 } });
  m.tone({ wave: 'triangle', start: 0.03, dur: 0.4, gain: 0.26, freq: [392, 783.99], env: 'adsr', attack: 0.05, decay: 0.1, sustain: 0.7, release: 0.16, vibrato: { rate: 6, depth: 0.02 } });
  m.tone({ wave: 'pink', start: 0.02, dur: 0.36, gain: 0.35, env: 'swell', power: 1.4, filter: { type: 'bandpass', freq: [800, 2600], q: 1.6 } });
  ping(m, { start: 0.12, freq: 1568, dur: 0.3, gain: 0.26, decay: 5.2, ratio: 3.01, index: 2.0 });
  bubbles(m, { start: 0.06, count: 4, span: 0.28, gain: 0.16, freq: 700, rise: 1.7, dur: 0.05 });
}

/** 回春治疗：暖垫 + 四音上行铃 + 灵光细响。 */
function buildHeal(m) {
  chord(m, { start: 0.02, notes: [261.63, 329.63, 392, 523.25], dur: 0.54, gain: 0.14, attack: 0.08, release: 0.2, detune: 4 });
  chimeRun(m, { start: 0.05, notes: [523.25, 659.25, 783.99, 1046.5], step: 0.085, dur: 0.36, gain: 0.26, style: 'bell', decay: 4.2 });
  m.tone({ wave: 'pink', start: 0.02, dur: 0.46, gain: 0.28, env: 'swell', power: 1.5, filter: { type: 'bandpass', freq: [900, 2800], q: 1.4 } });
  shimmer(m, { start: 0.3, dur: 0.2, gain: 0.11, base: 1568, count: 4, spread: 0.025 });
}

/** 回魂复起：低频起势 + 四声圣咏 + 抬升主音 + 上行铃与落点。 */
function buildRevive(m) {
  riser(m, { start: 0.02, dur: 0.46, gain: 0.62, from: 220, to: 2400, q: 1.2, power: 1.5 });
  chord(m, { start: 0.06, notes: [130.81, 196, 261.63, 392], dur: 0.7, gain: 0.15, attack: 0.18, release: 0.24, detune: 5, vibrato: { rate: 4.6, depth: 0.01 } });
  m.tone({ wave: 'sine', start: 0.08, dur: 0.5, gain: 0.3, freq: [130.81, 261.63], env: 'rise', power: 1.3, vibrato: { rate: 5, depth: 0.02 } });
  chimeRun(m, { start: 0.38, notes: [523.25, 783.99, 1046.5, 1568], step: 0.05, dur: 0.28, gain: 0.24, style: 'bell', decay: 4.0 });
  thump(m, { start: 0.42, dur: 0.32, gain: 0.55, freq: 92, freqEnd: 40, curve: 2.8, click: 0.15, clickFreq: 900 });
  shimmer(m, { start: 0.52, dur: 0.2, gain: 0.12, base: 1568, count: 5, spread: 0.025 });
}

/** 灼烧（DOT）：火舌气浪 + 密集爆裂 + 低频余烬。 */
function buildBurn(m) {
  crackle(m, { start: 0.01, dur: 0.42, count: 16, gain: 0.5, minFreq: 2000, maxFreq: 6500, spread: 0.9 });
  m.tone({ wave: 'pink', start: 0.02, dur: 0.42, gain: 0.55, env: 'swell', power: 1.2, filter: { type: 'bandpass', freq: [500, 1500], q: 1.1 }, tremolo: { rate: 11, depth: 0.5 } });
  m.tone({ wave: 'sine', start: 0.03, dur: 0.36, gain: 0.24, freq: [128, 92], env: 'swell', power: 1.3, vibrato: { rate: 8, depth: 0.06 } });
  m.tone({ wave: 'noise', start: 0.06, dur: 0.32, gain: 0.3, env: 'rise', power: 1.4, filter: { type: 'highpass', freq: [2800, 4600], q: 0.8 } });
}

/** 眩晕：双音打转 + 四颗高低错落的“星星”晶铃。 */
function buildStun(m) {
  m.tone({ wave: 'sine', start: 0.02, dur: 0.46, gain: 0.34, freq: [520, 360], env: 'swell', power: 1.3, vibrato: { rate: 7.5, depth: 0.1 } });
  m.tone({ wave: 'triangle', start: 0.04, dur: 0.42, gain: 0.22, freq: [780, 520], env: 'swell', power: 1.4, vibrato: { rate: 7.5, depth: 0.12 } });
  chimeRun(m, { start: 0.06, notes: [2093, 1760, 2093, 1568], step: 0.09, dur: 0.22, gain: 0.24, style: 'ping', fmRatio: 2.4, fmIndex: 2.2 });
  thump(m, { start: 0.01, dur: 0.14, gain: 0.42, freq: 156, freqEnd: 70, curve: 4.6, click: 0.3, clickFreq: 1500 });
}

/** 封印：符锁下滑“封”音 + 金锁落扣 + 暗色压印。 */
function buildSeal(m) {
  m.tone({ wave: 'saw', start: 0.02, dur: 0.28, gain: 0.34, freq: [1900, 420], env: 'fall', power: 1.1, filter: { type: 'bandpass', freq: [2600, 900], q: 2.4 }, vibrato: { rate: 18, depth: 0.03 } });
  ping(m, { start: 0.02, freq: 2093, dur: 0.3, gain: 0.26, decay: 5.0, ratio: 2.76, index: 2.4 });
  thump(m, { start: 0.24, dur: 0.24, gain: 0.72, freq: 122, freqEnd: 48, curve: 3.4, click: 0.4, clickFreq: 1100 });
  m.tone({ wave: 'sine', start: 0.22, dur: 0.32, gain: 0.28, freq: [146.83, 110], env: 'fall', power: 1.4, vibrato: { rate: 5.5, depth: 0.03 } });
  metal(m, { start: 0.24, freq: 520, dur: 0.24, gain: 0.2, decay: 6, partials: [1, 1.72, 2.65, 3.84], strike: 0.4 });
}

/** 增益：清亮四音上行晶铃 + 上扬灵风 + 碎光（无低频，区别于治疗）。 */
function buildBuff(m) {
  chimeRun(m, { start: 0.03, notes: [659.25, 783.99, 987.77, 1318.5], step: 0.07, dur: 0.2, gain: 0.26, style: 'ping', fmRatio: 2.4, fmIndex: 1.9 });
  riser(m, { start: 0.02, dur: 0.32, gain: 0.42, from: 900, to: 3800, q: 1.8, color: 'noise', power: 1.6 });
  shimmer(m, { start: 0.22, dur: 0.14, gain: 0.12, base: 1976, count: 4, spread: 0.015 });
  thump(m, { start: 0.03, dur: 0.14, gain: 0.26, freq: 190, freqEnd: 86, curve: 5, click: 0.15, clickFreq: 1800 });
}

/** 减益：失谐四音下行晶铃 + 暗色下滑锯波与浊气。 */
function buildDebuff(m) {
  chimeRun(m, { start: 0.03, notes: [1046.5, 880, 659.25, 440], step: 0.08, dur: 0.26, gain: 0.24, style: 'ping', fmRatio: 2.0, fmIndex: 2.2 });
  m.tone({ wave: 'saw', start: 0.04, dur: 0.42, gain: 0.28, freq: [196, 98], env: 'fall', power: 1.2, vibrato: { rate: 5, depth: 0.05 }, filter: { type: 'lowpass', freq: [700, 280], q: 1.6 } });
  m.tone({ wave: 'pink', start: 0.06, dur: 0.4, gain: 0.32, env: 'swell', power: 1.3, filter: { type: 'bandpass', freq: [1400, 480], q: 1.6 } });
  thump(m, { start: 0.05, dur: 0.2, gain: 0.45, freq: 132, freqEnd: 56, curve: 4, click: 0.2, clickFreq: 1100 });
}

/** 守护：古铜大钟暖鸣 + 五度护持 + 清铃定心。 */
function buildGuard(m) {
  gong(m, { start: 0.03, freq: 131, dur: 0.46, gain: 0.42, decay: 3.2 });
  m.tone({ wave: 'sine', start: 0.02, dur: 0.46, gain: 0.34, freq: [196, 261.63], env: 'adsr', attack: 0.06, decay: 0.1, sustain: 0.72, release: 0.18, vibrato: { rate: 5, depth: 0.015 } });
  m.tone({ wave: 'triangle', start: 0.04, dur: 0.42, gain: 0.2, freq: [293.66, 392], env: 'adsr', attack: 0.07, decay: 0.1, sustain: 0.68, release: 0.18 });
  bell(m, { start: 0.14, freq: 783.99, dur: 0.34, gain: 0.22, decay: 4.2 });
  thump(m, { start: 0.03, dur: 0.24, gain: 0.42, freq: 104, freqEnd: 48, curve: 3.2, click: 0.15, clickFreq: 900 });
}

/** 防御：扎实低顿 + 木杖横架 + 铁箍轻响。 */
function buildDefend(m) {
  thump(m, { start: 0.01, dur: 0.24, gain: 0.9, freq: 132, freqEnd: 52, curve: 3.8, click: 0.5, clickFreq: 1200 });
  m.tone({ wave: 'triangle', start: 0.015, dur: 0.16, gain: 0.42, freq: [240, 140], env: 'perc', attack: 0.0015, curve: 5.5 });
  metal(m, { start: 0.015, freq: 420, dur: 0.18, gain: 0.18, decay: 7, partials: [1, 2.2, 3.5, 4.8], strike: 0.4 });
  m.tone({ wave: 'noise', start: 0.01, dur: 0.08, gain: 0.34, env: 'perc', attack: 0.001, curve: 7, filter: { type: 'lowpass', freq: 1200, q: 1.0 } });
}

/** 反击：急风先至、重击随到、清亮金鸣收锋。 */
function buildCounter(m) {
  whoosh(m, { start: 0.01, dur: 0.12, gain: 0.62, from: 1200, to: 4200, q: 1.9, color: 'noise' });
  thump(m, { start: 0.09, dur: 0.2, gain: 0.92, freq: 160, freqEnd: 52, curve: 3.4, click: 0.6, clickFreq: 2000 });
  ping(m, { start: 0.1, freq: 1976, dur: 0.24, gain: 0.28, decay: 5.5, ratio: 3.01, index: 2.4 });
  m.tone({ wave: 'triangle', start: 0.1, dur: 0.12, gain: 0.34, freq: [520, 230], env: 'perc', attack: 0.001, curve: 6.5 });
}

/** 落空：向下滑走的气流 + 轻软低音，无碰撞瞬态。 */
function buildMiss(m) {
  whoosh(m, { start: 0.01, dur: 0.24, gain: 0.7, from: 2400, to: 500, q: 1.5, color: 'noise', env: 'swell', power: 1.4 });
  m.tone({ wave: 'sine', start: 0.06, dur: 0.18, gain: 0.22, freq: [260, 150], env: 'fall', power: 1.4 });
  m.tone({ wave: 'pink', start: 0.12, dur: 0.14, gain: 0.24, env: 'swell', power: 1.8, filter: { type: 'bandpass', freq: [700, 400], q: 1.2 } });
}

/** 敌方溃散：妖吼涣散 + 余烬般风声 + 两声下坠 + 瘫倒闷响。 */
function buildDeathEnemy(m) {
  growl(m, { start: 0.02, dur: 0.46, gain: 0.48, freq: 132, freqEnd: 48, filter: [620, 180], vibrato: { rate: 10, depth: 0.09 }, rough: 0.55, roughRate: 22, noise: 0.4, noiseFrom: 240, noiseTo: 900 });
  m.tone({ wave: 'pink', start: 0.12, dur: 0.48, gain: 0.5, env: 'fall', power: 1.3, filter: { type: 'bandpass', freq: [2200, 320], q: 0.9 } });
  thump(m, { start: 0.02, dur: 0.28, gain: 0.82, freq: 128, freqEnd: 42, curve: 3.0, click: 0.4, clickFreq: 1200 });
  m.tone({ wave: 'sine', start: 0.3, dur: 0.32, gain: 0.32, freq: [220, 76], env: 'fall', power: 1.2, vibrato: { rate: 6, depth: 0.05 } });
  m.tone({ wave: 'noise', start: 0.34, dur: 0.28, gain: 0.24, env: 'fall', power: 1.5, filter: { type: 'highpass', freq: [1800, 700], q: 0.9 } });
}

/** 我方倒下：四音下坠铜铃 + 暖色余音 + 沉重落地与长叹。 */
function buildDeathAlly(m) {
  chimeRun(m, { start: 0.03, notes: [783.99, 659.25, 523.25, 392], step: 0.11, dur: 0.38, gain: 0.28, style: 'bell', decay: 3.8 });
  chord(m, { start: 0.04, notes: [196, 261.63, 329.63], dur: 0.62, gain: 0.12, attack: 0.04, release: 0.3, detune: 5, vibrato: { rate: 4.2, depth: 0.012 } });
  thump(m, { start: 0.34, dur: 0.32, gain: 0.75, freq: 110, freqEnd: 38, curve: 2.8, click: 0.25, clickFreq: 800 });
  m.tone({ wave: 'pink', start: 0.3, dur: 0.4, gain: 0.3, env: 'fall', power: 1.6, filter: { type: 'bandpass', freq: [1200, 320], q: 1.0 } });
  m.tone({ wave: 'sine', start: 0.42, dur: 0.3, gain: 0.22, freq: [196, 130.81], env: 'fall', power: 1.3, vibrato: { rate: 4.5, depth: 0.02 } });
}

/** 被擒：绳网兜风回卷 + 倒吸下坠 + 袋口闷响与低沉封禁。 */
function buildCaptured(m) {
  whoosh(m, { start: 0.01, dur: 0.3, gain: 0.85, from: 3000, to: 500, q: 1.3, power: 1.4 });
  m.tone({ wave: 'pink', start: 0.05, dur: 0.36, gain: 0.6, env: 'rise', power: 1.4, filter: { type: 'bandpass', freq: [320, 1400], q: 1.7 }, tremolo: { rate: 13, depth: 0.55 } });
  m.tone({ wave: 'sine', start: 0.08, dur: 0.36, gain: 0.42, freq: [420, 110], env: 'fall', power: 1.2, vibrato: { rate: 8, depth: 0.04 } });
  thump(m, { start: 0.36, dur: 0.28, gain: 0.9, freq: 110, freqEnd: 38, curve: 3.0, click: 0.4, clickFreq: 900 });
  m.tone({ wave: 'sine', start: 0.36, dur: 0.3, gain: 0.3, freq: [131, 98], env: 'fall', power: 1.5 });
  m.tone({ wave: 'pink', start: 0.34, dur: 0.2, gain: 0.42, env: 'perc', attack: 0.005, curve: 5, filter: { type: 'lowpass', freq: 700, q: 1.0 } });
}

/** 妖王绝技：低频起势 + 妖吼叠压 + 大锣重锤 + 金铁余响与高天锋芒。 */
function buildBossUlt(m) {
  riser(m, { start: 0.02, dur: 0.5, gain: 0.75, from: 150, to: 1600, q: 1.1, color: 'brown', power: 1.4 });
  growl(m, { start: 0.04, dur: 0.56, gain: 0.55, freq: 84, freqEnd: 56, filter: [480, 180], vibrato: { rate: 9, depth: 0.07 }, rough: 0.45, roughRate: 19, noise: 0.45, noiseFrom: 200, noiseTo: 780 });
  gong(m, { start: 0.5, freq: 62, dur: 0.4, gain: 0.55, decay: 2.2 });
  thump(m, { start: 0.5, dur: 0.38, gain: 1.0, freq: 92, freqEnd: 30, curve: 2.4, click: 0.5, clickFreq: 1000 });
  metal(m, { start: 0.5, freq: 220, dur: 0.38, gain: 0.3, decay: 3.8, partials: [1, 1.72, 2.65, 3.84, 5.3], strike: 0.5 });
  m.tone({ wave: 'sine', start: 0.52, dur: 0.36, gain: 0.22, freq: [1200, 1900], env: 'swell', power: 1.5, vibrato: { rate: 7, depth: 0.03 } });
}

// ---------------------------------------------------------------------------
// Boss 入场补充（4）：红孩儿 / 黄眉怪 / 赛太岁 / 九灵元圣（其余 8 个沿用既有 boss-*-enter）
// ---------------------------------------------------------------------------

/** 红孩儿·入场：三昧火海起势 + 妖童高笑般三连晶铃 + 火云压顶。 */
function buildBossHonghaiEr(m) {
  m.tone({ wave: 'brown', start: 0.02, dur: 0.9, gain: 0.75, env: 'rise', power: 1.3, filter: { type: 'lowpass', freq: [260, 1500], q: 1.2 }, tremolo: { rate: 8, depth: 0.35 } });
  riser(m, { start: 0.06, dur: 0.5, gain: 0.72, from: 300, to: 3000, q: 1.3, power: 1.4 });
  crackle(m, { start: 0.05, dur: 0.86, count: 34, gain: 0.46, minFreq: 1600, maxFreq: 6500, spread: 0.95 });
  chimeRun(m, { start: 0.14, notes: [1568, 2093, 1760], step: 0.085, dur: 0.22, gain: 0.2, style: 'ping', fmRatio: 3.0, fmIndex: 2.2 });
  gong(m, { start: 0.56, freq: 74, dur: 0.42, gain: 0.42, decay: 2.4 });
  thump(m, { start: 0.56, dur: 0.42, gain: 1.0, freq: 104, freqEnd: 28, curve: 2.4, click: 0.55, clickFreq: 1200 });
  whoosh(m, { start: 0.54, dur: 0.42, gain: 0.7, from: 3200, to: 500, q: 1.0 });
  bell(m, { start: 0.58, freq: 392, dur: 0.4, gain: 0.24, decay: 3.0 });
}

/** 黄眉怪·入场：小雷音古钟先声、低沉妖吼压境、金铙巨震。 */
function buildBossHuangmei(m) {
  gong(m, { start: 0.04, freq: 82, dur: 0.92, gain: 0.58, decay: 2.0 });
  growl(m, { start: 0.08, dur: 0.7, gain: 0.58, freq: 78, freqEnd: 54, filter: [420, 160], vibrato: { rate: 8.5, depth: 0.07 }, rough: 0.45, roughRate: 17, noise: 0.42, noiseFrom: 180, noiseTo: 700 });
  riser(m, { start: 0.04, dur: 0.44, gain: 0.5, from: 160, to: 1000, q: 1.1, color: 'brown', power: 1.5 });
  bell(m, { start: 0.42, freq: 233.08, dur: 0.56, gain: 0.42, decay: 2.4, partials: [[0.5, 0.42, 0.8], [1, 1, 1], [1.19, 0.34, 1.1], [1.56, 0.26, 1.2], [2.0, 0.4, 1.3], [2.76, 0.26, 1.6], [4.1, 0.16, 1.9]] });
  thump(m, { start: 0.42, dur: 0.44, gain: 1.0, freq: 96, freqEnd: 28, curve: 2.4, click: 0.5, clickFreq: 900 });
  metal(m, { start: 0.42, freq: 310, dur: 0.46, gain: 0.24, decay: 3.0, partials: [1, 1.48, 2.03, 2.86, 3.64, 4.95], strike: 0.5 });
  m.tone({ wave: 'noise', start: 0.42, dur: 0.2, gain: 0.36, env: 'perc', attack: 0.002, curve: 5, filter: { type: 'bandpass', freq: [1400, 4200], q: 0.8 } });
}

/** 赛太岁·入场：狮驼妖吼、紫金铃六连摇响、金毛犼踏地震场。 */
function buildBossSaitaisui(m) {
  growl(m, { start: 0.04, dur: 0.76, gain: 0.7, freq: 92, freqEnd: 58, filter: [520, 180], vibrato: { rate: 10, depth: 0.08 }, rough: 0.5, roughRate: 21, noise: 0.5, noiseFrom: 220, noiseTo: 900 });
  riser(m, { start: 0.04, dur: 0.46, gain: 0.55, from: 180, to: 1600, q: 1.0, color: 'brown', power: 1.4 });
  chimeRun(m, { start: 0.12, notes: [1174.66, 1046.5, 1174.66, 880, 987.77, 783.99], step: 0.075, dur: 0.26, gain: 0.22, style: 'bell', decay: 4.6 });
  gong(m, { start: 0.54, freq: 70, dur: 0.44, gain: 0.44, decay: 2.3 });
  thump(m, { start: 0.54, dur: 0.44, gain: 1.0, freq: 100, freqEnd: 28, curve: 2.4, click: 0.55, clickFreq: 1000 });
  metal(m, { start: 0.56, freq: 260, dur: 0.4, gain: 0.2, decay: 4.0, partials: [1, 1.72, 2.65, 3.84, 5.3], strike: 0.4 });
  whoosh(m, { start: 0.5, dur: 0.44, gain: 0.55, from: 1800, to: 300, q: 0.9 });
}

/** 九灵元圣·入场：双层狮吼、风雷渐起、大锣巨钟与九灵钟磬齐鸣。 */
function buildBossJiuling(m) {
  growl(m, { start: 0.04, dur: 0.84, gain: 0.62, freq: 72, freqEnd: 50, filter: [460, 170], vibrato: { rate: 7.5, depth: 0.06 }, rough: 0.4, roughRate: 15, noise: 0.45, noiseFrom: 180, noiseTo: 720 });
  growl(m, { start: 0.1, dur: 0.7, gain: 0.36, freq: 110, freqEnd: 76, filter: [620, 240], vibrato: { rate: 9, depth: 0.07 }, rough: 0.45, roughRate: 18, noise: 0.35, noiseFrom: 280, noiseTo: 980 });
  riser(m, { start: 0.03, dur: 0.54, gain: 0.62, from: 150, to: 2100, q: 1.0, color: 'brown', power: 1.4 });
  m.tone({ wave: 'pink', start: 0.3, dur: 0.68, gain: 0.45, env: 'swell', power: 1.1, filter: { type: 'bandpass', freq: [320, 1300], q: 0.9 } });
  gong(m, { start: 0.5, freq: 58, dur: 0.5, gain: 0.56, decay: 2.0 });
  bell(m, { start: 0.52, freq: 155.56, dur: 0.48, gain: 0.34, decay: 2.2, partials: [[0.5, 0.42, 0.8], [1, 1, 1], [1.19, 0.32, 1.1], [1.56, 0.24, 1.2], [2.0, 0.38, 1.3], [2.76, 0.24, 1.6], [4.1, 0.14, 1.9]] });
  thump(m, { start: 0.5, dur: 0.48, gain: 1.0, freq: 88, freqEnd: 26, curve: 2.4, click: 0.45, clickFreq: 850 });
  chimeRun(m, { start: 0.62, notes: [932.33, 1174.66, 1396.91], step: 0.06, dur: 0.24, gain: 0.14, style: 'bell', decay: 4.8 });
}

// ---------------------------------------------------------------------------
// 配方注册表：每个 ID 的名称 / role / 分组 / 时长 / 合成函数
// ---------------------------------------------------------------------------

const TIER_LABELS = ['一段', '二段', '三段', '四段'];

const PARTY_ATTACK_ACTORS = [
  { key: 'tang', label: '唐僧', weapon: '九环锡杖', build: buildTangAttack, durations: [0.34, 0.44, 0.56, 0.72] },
  { key: 'wukong', label: '孙悟空', weapon: '如意金箍棒', build: buildWukongAttack, durations: [0.28, 0.38, 0.5, 0.66] },
  { key: 'bailongma', label: '白龙马', weapon: '银鬃冲阵', build: buildBailongmaAttack, durations: [0.36, 0.48, 0.62, 0.8] },
  { key: 'bajie', label: '猪八戒', weapon: '九齿钉钯', build: buildBajieAttack, durations: [0.38, 0.48, 0.62, 0.78] },
  { key: 'shaseng', label: '沙僧', weapon: '降妖宝杖', build: buildShasengAttack, durations: [0.36, 0.46, 0.58, 0.72] },
];

const ENEMY_ATTACK_DEFS = [
  { id: 'atk-enemy-human', name: '人形妖卒·刀风', duration: 0.42, build: buildEnemyHuman },
  { id: 'atk-enemy-demon', name: '妖魔·重击', duration: 0.56, build: buildEnemyDemon },
  { id: 'atk-enemy-beast', name: '走兽·扑咬', duration: 0.52, build: buildEnemyBeast },
  { id: 'atk-enemy-dragon', name: '蛟龙·翻江', duration: 0.72, build: buildEnemyDragon },
  { id: 'atk-enemy-bird', name: '飞禽·振翅', duration: 0.5, build: buildEnemyBird },
  { id: 'atk-enemy-tree', name: '树精·缠枝', duration: 0.58, build: buildEnemyTree },
  { id: 'atk-enemy-insect', name: '虫妖·毒蜇', duration: 0.46, build: buildEnemyInsect },
  { id: 'atk-enemy-snake', name: '蛇妖·吐信', duration: 0.56, build: buildEnemySnake },
  { id: 'atk-enemy-undead', name: '亡魂·骨啸', duration: 0.62, build: buildEnemyUndead },
  { id: 'atk-enemy-celestial', name: '天将·光惩', duration: 0.56, build: buildEnemyCelestial },
  { id: 'atk-enemy-spirit', name: '精怪·幽袭', duration: 0.62, build: buildEnemySpirit },
];

/** 我方 43 条签名：20 技能 + 18 宝物（旧 9 + V2.4 新增 9）+ 2 主动神通 + 3 主动道具（与 combat_presentation.entries 一一对应）。 */
const ALLY_SIGNATURE_DEFS = [
  // 技能 20（issue #4：fenshen-tuxi 并入 shenwai-shenfa；5 条自神通迁入；新增 7 条）
  { id: 'sig-jingubang-fa', name: '如意金箍棒法', duration: 0.78, build: buildJingubangFa },
  { id: 'sig-shenwai-shenfa', name: '身外身法·毫毛化身', duration: 0.7, build: buildShenwaiShenfa },
  { id: 'sig-qishier-bian', name: '七十二变', duration: 0.74, build: buildQishierBian },
  { id: 'sig-dingshen-fa', name: '定身法', duration: 0.64, build: buildDingshenFa },
  { id: 'sig-jiuchi-hengpa', name: '九齿钉钯横耙', duration: 0.74, build: buildJiuchiHengpa },
  { id: 'sig-daoda-yipa', name: '倒打一耙', duration: 0.64, build: buildDaodaYipa },
  { id: 'sig-sanshiliu-bian', name: '三十六变', duration: 0.88, build: buildSanshiliuBian },
  { id: 'sig-jinguzhou', name: '定心真言·紧箍儿咒', duration: 0.86, build: buildJinguzhou },
  { id: 'sig-duoxin-jing', name: '诵《多心经》', duration: 0.84, build: buildDuoxinJing },
  { id: 'sig-duwang-zhenyan', name: '度亡真言', duration: 0.88, build: buildDuwangZhenyan },
  { id: 'sig-jiasha-huti', name: '袈裟护体', duration: 0.84, build: buildJiashaHuti },
  { id: 'sig-xiangyao-pibo', name: '降妖宝杖劈波', duration: 0.74, build: buildXiangyaoPibo },
  { id: 'sig-xiangyao-hengjiang', name: '降妖宝杖横江', duration: 0.82, build: buildXiangyaoHengjiang },
  { id: 'sig-juanlian-hufa', name: '卷帘护法', duration: 0.82, build: buildJuanlianHufa },
  { id: 'sig-hualong-huzhu', name: '化龙护主', duration: 0.88, build: buildHualongHuzhu },
  { id: 'sig-yinzong-chongzhen', name: '银鬃冲阵', duration: 0.82, build: buildYinzongChongzhen },
  { id: 'sig-gonge-feidao', name: '变宫娥·飞刀', duration: 0.68, build: buildGongeFeidao },
  { id: 'sig-bishui-fa', name: '逼水法', duration: 0.76, build: buildBishuiFa },
  { id: 'sig-shuishe-dun', name: '水蛇遁', duration: 0.7, build: buildShuisheDun },
  { id: 'sig-longma-lingyao', name: '龙马灵药', duration: 0.86, build: buildLongmaLingyao },
  // 法宝 9
  { id: 'sig-jingang-zhuo', name: '金刚琢', duration: 0.76, build: buildJingangZhuo },
  { id: 'sig-bajiao-shan', name: '芭蕉扇（铁扇公主）', duration: 0.84, build: buildBajiaoShan },
  { id: 'sig-zijin-honghulu', name: '紫金红葫芦', duration: 0.84, build: buildZijinHonghulu },
  { id: 'sig-yangzhi-yujingping', name: '羊脂玉净瓶', duration: 0.82, build: buildYangzhiYujingping },
  { id: 'sig-huangjin-sheng', name: '幌金绳', duration: 0.72, build: buildHuangjinSheng },
  { id: 'sig-zhaoyao-jing', name: '照妖镜', duration: 0.74, build: buildZhaoyaoJing },
  { id: 'sig-zijin-ling', name: '紫金铃', duration: 0.78, build: buildZijinLing },
  { id: 'sig-renzhong-dai', name: '人种袋', duration: 0.82, build: buildRenzhongDai },
  { id: 'sig-jinnao', name: '金铙', duration: 0.86, build: buildJinnao },
  // 宝物 18：V2.4（issue #3）新增 9 件
  { id: 'sig-qixing-jian', name: '七星剑', duration: 0.86, build: buildQixingJian },
  { id: 'sig-heiying-qiang', name: '黑缨枪', duration: 0.68, build: buildHeiyingQiang },
  { id: 'sig-huojian-qiang', name: '火尖枪', duration: 0.84, build: buildHuojianQiang },
  { id: 'sig-jiuban-chitong-chui', name: '九瓣赤铜锤', duration: 0.82, build: buildJiubanChitongChui },
  { id: 'sig-panlong-guaizhang', name: '蟠龙拐杖', duration: 0.88, build: buildPanlongGuaizhang },
  { id: 'sig-huntie-gun', name: '混铁棍', duration: 0.8, build: buildHuntieGun },
  { id: 'sig-yinyang-erqi-ping', name: '阴阳二气瓶', duration: 0.9, build: buildYinyangErqiPing },
  { id: 'sig-daoyao-chu', name: '捣药杵', duration: 0.76, build: buildDaoyaoChu },
  { id: 'sig-suixin-tieguan-bing', name: '随心铁杆兵', duration: 0.86, build: buildSuixinTieguanBing },
  // 主动神通 2
  { id: 'sig-fatian-xiangdi', name: '法天象地', duration: 0.9, build: buildFatianXiangdi },
  { id: 'sig-santou-liubi', name: '三头六臂', duration: 0.8, build: buildSantouLiubi },
  // 主动道具 3
  { id: 'sig-jiuming-haomao', name: '救命毫毛', duration: 0.64, build: buildJiumingHaomao },
  { id: 'sig-pantao', name: '蟠桃', duration: 0.68, build: buildPantao },
  { id: 'sig-renshen-guo', name: '人参果', duration: 0.72, build: buildRenshenGuo },
];

/** 变化形态签名 7：与 combat_presentation.forms（combat_forms.json 七形态）一一对应。 */
const FORM_SIGNATURE_DEFS = [
  { id: 'sig-form-wukong-sparrow', name: '形态·麻雀', duration: 0.62, build: buildFormWukongSparrow },
  { id: 'sig-form-wukong-fish', name: '形态·游鱼', duration: 0.66, build: buildFormWukongFish },
  { id: 'sig-form-wukong-temple', name: '形态·土地庙', duration: 0.78, build: buildFormWukongTemple },
  { id: 'sig-form-wukong-bug', name: '形态·蟭蟟虫', duration: 0.64, build: buildFormWukongBug },
  { id: 'sig-form-wukong-fake-ox', name: '形态·假牛魔王', duration: 0.74, build: buildFormWukongFakeOx },
  { id: 'sig-form-bajie-boar', name: '形态·巨猪', duration: 0.82, build: buildFormBajieBoar },
  { id: 'sig-form-bajie-rock', name: '形态·山石', duration: 0.8, build: buildFormBajieRock },
];

/** 敌方技能签名 80：既有 11 + issue #4 M3 新增 69；与 enemies.json 中技能名一一对应。 */
const ENEMY_SIGNATURE_DEFS = [
  { id: 'sig-enemy-sanmei-shenfeng', name: '三昧神风', duration: 0.88, build: buildEnemySanmeiShenfeng },
  { id: 'sig-enemy-sanmei-zhenhuo', name: '三昧真火', duration: 0.86, build: buildEnemySanmeiZhenhuo },
  { id: 'sig-enemy-jingang-zhuo', name: '金刚琢收兵', duration: 0.8, build: buildEnemyJingangZhuo },
  { id: 'sig-enemy-fenshen-gunfa', name: '分身棍法', duration: 0.78, build: buildEnemyFenshenGunfa },
  { id: 'sig-enemy-moqu-hengsao', name: '魔躯横扫', duration: 0.84, build: buildEnemyMoquHengsao },
  { id: 'sig-enemy-renzhong-dai', name: '人种袋', duration: 0.84, build: buildEnemyRenzhongDai },
  { id: 'sig-enemy-zijin-ling', name: '紫金铃', duration: 0.86, build: buildEnemyZijinLing },
  { id: 'sig-enemy-tunren', name: '吞人', duration: 0.74, build: buildEnemyTunren },
  { id: 'sig-enemy-juanbi', name: '卷鼻', duration: 0.76, build: buildEnemyJuanbi },
  { id: 'sig-enemy-shuangchi-xijuan', name: '双翅席卷', duration: 0.88, build: buildEnemyShuangchiXijuan },
  { id: 'sig-enemy-jiukou-qinren', name: '九口擒人', duration: 0.9, build: buildEnemyJiukouQinren },
  ...M3_ENEMY_DEFS,
];

/** 通用分工音 25：role 对应战斗时间轴的语义槽位。 */
const COMMON_DEFS = [
  { id: 'combat2-cast', name: '聚气起手', role: 'cast', duration: 0.42, build: buildCast },
  { id: 'combat2-enemy-cast', name: '妖法起手', role: 'cast', duration: 0.46, build: buildEnemyCast },
  { id: 'combat2-whoosh', name: '破风挥击', role: 'whoosh', duration: 0.24, build: buildWhoosh },
  { id: 'combat2-hit', name: '命中冲击', role: 'hit', duration: 0.26, build: buildHit },
  { id: 'combat2-hurt-ally', name: '我方受创', role: 'hurt', duration: 0.34, build: buildHurtAlly },
  { id: 'combat2-hurt-enemy', name: '敌方受创', role: 'hurt', duration: 0.34, build: buildHurtEnemy },
  { id: 'combat2-block', name: '格挡', role: 'block', duration: 0.28, build: buildBlock },
  { id: 'combat2-perfect-block', name: '完美格挡', role: 'perfect-block', duration: 0.44, build: buildPerfectBlock },
  { id: 'combat2-dodge', name: '闪避', role: 'dodge', duration: 0.24, build: buildDodge },
  { id: 'combat2-shield', name: '护盾', role: 'shield', duration: 0.48, build: buildShield },
  { id: 'combat2-heal', name: '回春治疗', role: 'heal', duration: 0.68, build: buildHeal },
  { id: 'combat2-revive', name: '回魂复起', role: 'revive', duration: 0.82, build: buildRevive },
  { id: 'combat2-burn', name: '灼烧', role: 'dot', duration: 0.48, build: buildBurn },
  { id: 'combat2-stun', name: '眩晕', role: 'status', duration: 0.56, build: buildStun },
  { id: 'combat2-seal', name: '封印', role: 'status', duration: 0.54, build: buildSeal },
  { id: 'combat2-buff', name: '增益', role: 'buff', duration: 0.46, build: buildBuff },
  { id: 'combat2-debuff', name: '减益', role: 'debuff', duration: 0.54, build: buildDebuff },
  { id: 'combat2-guard', name: '守护', role: 'guard', duration: 0.52, build: buildGuard },
  { id: 'combat2-defend', name: '防御', role: 'defend', duration: 0.34, build: buildDefend },
  { id: 'combat2-counter', name: '反击', role: 'counter', duration: 0.36, build: buildCounter },
  { id: 'combat2-miss', name: '落空', role: 'miss', duration: 0.28, build: buildMiss },
  { id: 'combat2-death-enemy', name: '敌方溃散', role: 'death', duration: 0.66, build: buildDeathEnemy },
  { id: 'combat2-death-ally', name: '我方倒下', role: 'death', duration: 0.74, build: buildDeathAlly },
  { id: 'combat2-captured', name: '被擒', role: 'captured', duration: 0.68, build: buildCaptured },
  { id: 'combat2-boss-ult', name: '妖王绝技', role: 'boss', duration: 0.9, build: buildBossUlt },
];

/** Boss 入场补充 4（其余 8 个沿用既有 boss-*-enter 独立文件）。 */
const BOSS_ENTRANCE_DEFS = [
  { id: 'boss-honghai-er-enter', name: '红孩儿·入场', duration: 1.0, build: buildBossHonghaiEr },
  { id: 'boss-huangmei-enter', name: '黄眉怪·入场', duration: 1.0, build: buildBossHuangmei },
  { id: 'boss-saitaisui-enter', name: '赛太岁·入场', duration: 1.0, build: buildBossSaitaisui },
  { id: 'boss-jiuling-enter', name: '九灵元圣·入场', duration: 1.02, build: buildBossJiuling },
];

/** 按锁定清单顺序生成 190 条条目。 */
const ENTRIES = [
  ...PARTY_ATTACK_ACTORS.flatMap((actor) =>
    actor.durations.map((duration, index) => {
      const tier = index + 1;
      return {
        id: `atk-${actor.key}-t${tier}`,
        name: `${actor.label}·${actor.weapon}·${TIER_LABELS[index]}`,
        role: 'attack',
        group: 'party-attack',
        duration,
        seedOffset: tier,
        build: (m, d) => actor.build(m, tier, d),
      };
    }),
  ),
  ...ENEMY_ATTACK_DEFS.map((def) => ({ ...def, role: 'attack', group: 'enemy-attack' })),
  ...ALLY_SIGNATURE_DEFS.map((def) => ({ ...def, role: 'signature', group: 'ally-signature' })),
  ...FORM_SIGNATURE_DEFS.map((def) => ({ ...def, role: 'signature', group: 'form-signature' })),
  ...ENEMY_SIGNATURE_DEFS.map((def) => ({ ...def, role: 'signature', group: 'enemy-signature' })),
  ...COMMON_DEFS.map((def) => ({ ...def, group: 'common' })),
  ...BOSS_ENTRANCE_DEFS.map((def) => ({ ...def, role: 'boss', group: 'boss-entrance' })),
];

/**
 * 锁定 ID 清单（与 docs/18 §3、config/audio_manifest.json、tests/unit/audioManifest.test.ts 对齐）。
 * 脚本据此自检，任何增删/拼写偏差都会让生成失败。
 */
const LOCKED_IDS_BY_GROUP = {
  'party-attack': [
    'atk-tang-t1', 'atk-tang-t2', 'atk-tang-t3', 'atk-tang-t4',
    'atk-wukong-t1', 'atk-wukong-t2', 'atk-wukong-t3', 'atk-wukong-t4',
    'atk-bailongma-t1', 'atk-bailongma-t2', 'atk-bailongma-t3', 'atk-bailongma-t4',
    'atk-bajie-t1', 'atk-bajie-t2', 'atk-bajie-t3', 'atk-bajie-t4',
    'atk-shaseng-t1', 'atk-shaseng-t2', 'atk-shaseng-t3', 'atk-shaseng-t4',
  ],
  'enemy-attack': [
    'atk-enemy-human', 'atk-enemy-demon', 'atk-enemy-beast', 'atk-enemy-dragon', 'atk-enemy-bird',
    'atk-enemy-tree', 'atk-enemy-insect', 'atk-enemy-snake', 'atk-enemy-undead', 'atk-enemy-celestial', 'atk-enemy-spirit',
  ],
  'ally-signature': [
    'sig-jingubang-fa', 'sig-shenwai-shenfa', 'sig-qishier-bian', 'sig-dingshen-fa', 'sig-jiuchi-hengpa',
    'sig-daoda-yipa', 'sig-sanshiliu-bian', 'sig-jinguzhou', 'sig-duoxin-jing', 'sig-duwang-zhenyan',
    'sig-jiasha-huti', 'sig-xiangyao-pibo', 'sig-xiangyao-hengjiang', 'sig-juanlian-hufa', 'sig-hualong-huzhu',
    'sig-yinzong-chongzhen', 'sig-gonge-feidao', 'sig-bishui-fa', 'sig-shuishe-dun', 'sig-longma-lingyao',
    'sig-jingang-zhuo', 'sig-bajiao-shan', 'sig-zijin-honghulu', 'sig-yangzhi-yujingping', 'sig-huangjin-sheng',
    'sig-zhaoyao-jing', 'sig-zijin-ling', 'sig-renzhong-dai', 'sig-jinnao',
    'sig-qixing-jian', 'sig-heiying-qiang', 'sig-huojian-qiang', 'sig-jiuban-chitong-chui', 'sig-panlong-guaizhang',
    'sig-huntie-gun', 'sig-yinyang-erqi-ping', 'sig-daoyao-chu', 'sig-suixin-tieguan-bing',
    'sig-fatian-xiangdi', 'sig-santou-liubi',
    'sig-jiuming-haomao', 'sig-pantao', 'sig-renshen-guo',
  ],
  'form-signature': [
    'sig-form-wukong-sparrow', 'sig-form-wukong-fish', 'sig-form-wukong-temple', 'sig-form-wukong-bug',
    'sig-form-wukong-fake-ox', 'sig-form-bajie-boar', 'sig-form-bajie-rock',
  ],
  'enemy-signature': [
    'sig-enemy-sanmei-shenfeng', 'sig-enemy-sanmei-zhenhuo', 'sig-enemy-jingang-zhuo', 'sig-enemy-fenshen-gunfa',
    'sig-enemy-moqu-hengsao', 'sig-enemy-renzhong-dai', 'sig-enemy-zijin-ling', 'sig-enemy-tunren',
    'sig-enemy-juanbi', 'sig-enemy-shuangchi-xijuan', 'sig-enemy-jiukou-qinren',
    ...M3_ENEMY_SIGNATURES.map(([slug]) => `sig-enemy-${slug}`),
  ],
  common: [
    'combat2-cast', 'combat2-enemy-cast', 'combat2-whoosh', 'combat2-hit', 'combat2-hurt-ally', 'combat2-hurt-enemy',
    'combat2-block', 'combat2-perfect-block', 'combat2-dodge', 'combat2-shield', 'combat2-heal', 'combat2-revive',
    'combat2-burn', 'combat2-stun', 'combat2-seal', 'combat2-buff', 'combat2-debuff', 'combat2-guard', 'combat2-defend',
    'combat2-counter', 'combat2-miss', 'combat2-death-enemy', 'combat2-death-ally', 'combat2-captured', 'combat2-boss-ult',
  ],
  'boss-entrance': [
    'boss-honghai-er-enter', 'boss-huangmei-enter', 'boss-saitaisui-enter', 'boss-jiuling-enter',
  ],
};

const GROUP_LABELS = {
  'party-attack': '我方普攻',
  'enemy-attack': '敌方普攻',
  'ally-signature': '我方招式签名',
  'form-signature': '变化形态签名',
  'enemy-signature': '敌方技能签名',
  common: '通用分工音',
  'boss-entrance': 'Boss 入场补充',
};

/** 写入 config/audio_manifest.json 的 combatSfx 段（顺序与锁定清单一致）。 */
export const COMBAT_SFX_MANIFEST = Object.fromEntries(
  ENTRIES.map((entry) => [entry.id, { name: entry.name, role: entry.role, wav: `audio/combat/${entry.id}.wav` }]),
);

// ---------------------------------------------------------------------------
// 渲染、WAV 编码、清单同步与自检
// ---------------------------------------------------------------------------

function renderEntry(entry) {
  const mixer = new Mixer(entry.id, entry.duration, entry.seedOffset ?? 0);
  entry.build(mixer, entry.duration);
  return mixer;
}

/** 首尾淡入淡出 + 峰值归一化到 PEAK_TARGET + 16-bit PCM 量化（绝不触顶削波）。 */
function encodeWav(samples) {
  const n = samples.length;
  const fadeIn = Math.min(Math.floor(0.002 * SAMPLE_RATE), Math.floor(n / 4));
  const fadeOut = Math.min(Math.floor(0.008 * SAMPLE_RATE), Math.floor(n / 4));
  for (let i = 0; i < fadeIn; i += 1) samples[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i += 1) samples[n - 1 - i] *= i / fadeOut;

  let peak = 0;
  for (let i = 0; i < n; i += 1) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  if (!(peak > 0) || !Number.isFinite(peak)) throw new Error('渲染结果为空或非有限值');
  const scale = PEAK_TARGET / peak;

  const dataSize = n * BYTES_PER_SAMPLE;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(CHANNELS, 22);
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE, 28);
  wav.writeUInt16LE(CHANNELS * BYTES_PER_SAMPLE, 32);
  wav.writeUInt16LE(BITS_PER_SAMPLE, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataSize, 40);

  let sumSq = 0;
  let writtenPeak = 0;
  for (let i = 0; i < n; i += 1) {
    const value = Math.max(-32767, Math.min(32767, Math.round(samples[i] * scale * 32767)));
    wav.writeInt16LE(value, 44 + i * BYTES_PER_SAMPLE);
    const a = Math.abs(value);
    if (a > writtenPeak) writtenPeak = a;
    sumSq += value * value;
  }
  return { wav, peak: writtenPeak / 32767, rms: Math.sqrt(sumSq / n) / 32767 };
}

/** 解析并校验 44 字节标准 WAV 头 + PCM 样本统计。 */
function inspectWav(buf) {
  const errors = [];
  if (buf.length < 44) return { errors: ['不足 44 字节'], duration: 0, peak: 0, rms: 0, clipped: 0 };
  const ascii = (from, to) => buf.toString('ascii', from, to);
  if (ascii(0, 4) !== 'RIFF') errors.push('RIFF 标识缺失');
  if (ascii(8, 12) !== 'WAVE') errors.push('WAVE 标识缺失');
  if (ascii(12, 16) !== 'fmt ') errors.push('fmt 块缺失');
  if (ascii(36, 40) !== 'data') errors.push('data 块缺失');
  const fmtSize = buf.readUInt32LE(16);
  const audioFormat = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const byteRate = buf.readUInt32LE(28);
  const blockAlign = buf.readUInt16LE(32);
  const bits = buf.readUInt16LE(34);
  const dataSize = buf.readUInt32LE(40);
  if (fmtSize !== 16) errors.push(`fmt 块长度 ${fmtSize} ≠ 16`);
  if (audioFormat !== 1) errors.push(`音频格式 ${audioFormat} ≠ PCM(1)`);
  if (channels !== 1) errors.push(`声道数 ${channels} ≠ 1`);
  if (sampleRate !== 22050) errors.push(`采样率 ${sampleRate} ≠ 22050`);
  if (byteRate !== 44100) errors.push(`字节率 ${byteRate} ≠ 44100`);
  if (blockAlign !== 2) errors.push(`块对齐 ${blockAlign} ≠ 2`);
  if (bits !== 16) errors.push(`位深 ${bits} ≠ 16`);
  if (dataSize === 0 || dataSize % 2 !== 0) errors.push(`data 长度 ${dataSize} 非法`);
  if (44 + dataSize !== buf.length) errors.push(`data 长度 ${dataSize} 与文件大小 ${buf.length} 不符`);
  let peak = 0;
  let sumSq = 0;
  let clipped = 0;
  let nonzero = 0;
  let samples = 0;
  if (errors.length === 0) {
    samples = dataSize / BYTES_PER_SAMPLE;
    for (let i = 0; i < samples; i += 1) {
      const value = buf.readInt16LE(44 + i * BYTES_PER_SAMPLE);
      const a = Math.abs(value);
      if (a > peak) peak = a;
      if (a >= 32767) clipped += 1;
      if (value !== 0) nonzero += 1;
      sumSq += value * value;
    }
  }
  return {
    errors,
    duration: samples / SAMPLE_RATE,
    peak: peak / 32767,
    rms: samples > 0 ? Math.sqrt(sumSq / samples) / 32767 : 0,
    clipped,
    nonzero,
  };
}

/** 锁定总条数：主线 108 与 issue #4 新增并集 = 190（V2.4 宝物 9 + 技能/形态/敌技等）。 */
const TOTAL_COUNT = 190;

/** 自检：ID 集合/分组数量/角色/时长声明与锁定清单完全一致。 */
function validateRegistry() {
  const errors = [];
  const seen = new Set();
  for (const entry of ENTRIES) {
    if (seen.has(entry.id)) errors.push(`重复 ID：${entry.id}`);
    seen.add(entry.id);
    if (!entry.name || !entry.name.trim()) errors.push(`${entry.id} 缺少 name`);
    if (!COMBAT_SFX_ROLES.includes(entry.role)) errors.push(`${entry.id} role 非法：${entry.role}`);
    if (!(entry.duration > 0)) errors.push(`${entry.id} duration 非法`);
    if (typeof entry.build !== 'function') errors.push(`${entry.id} 缺少合成函数`);
    if (!(entry.group in LOCKED_IDS_BY_GROUP)) errors.push(`${entry.id} 分组未知：${entry.group}`);
  }
  for (const [group, locked] of Object.entries(LOCKED_IDS_BY_GROUP)) {
    const actual = ENTRIES.filter((entry) => entry.group === group).map((entry) => entry.id);
    const actualSet = new Set(actual);
    const lockedSet = new Set(locked);
    for (const id of locked) if (!actualSet.has(id)) errors.push(`[${group}] 缺少配方：${id}`);
    for (const id of actual) if (!lockedSet.has(id)) errors.push(`[${group}] 多余配方：${id}`);
    if (actual.length !== locked.length) errors.push(`[${group}] 数量 ${actual.length} ≠ 锁定 ${locked.length}`);
    if (actual.join('|') !== locked.join('|')) errors.push(`[${group}] 顺序/集合与锁定清单不一致`);
  }
  const total = Object.values(LOCKED_IDS_BY_GROUP).reduce((sum, ids) => sum + ids.length, 0);
  if (total !== TOTAL_COUNT) errors.push(`锁定清单总数 ${total} ≠ ${TOTAL_COUNT}`);
  if (ENTRIES.length !== TOTAL_COUNT) errors.push(`配方总数 ${ENTRIES.length} ≠ ${TOTAL_COUNT}`);
  if (new Set(ENTRIES.map((entry) => entry.id)).size !== TOTAL_COUNT) errors.push('ID 不唯一');
  return errors;
}

/** 将 combatSfx + combatLicense 同步到 config/audio_manifest.json（保留既有 bgm/sprite/sfx/license）。 */
function syncManifest() {
  const before = fs.readFileSync(MANIFEST_PATH, 'utf8');
  // 既有 manifest 使用 CRLF；按原换行符写回，确保 diff 只包含新增的 combatSfx / combatLicense。
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const hadTrailingNewline = before.endsWith('\n');
  const manifest = JSON.parse(before);
  const preserved = ['version', 'bgm', 'sprite', 'sfx', 'license'].every((key) => key in manifest);
  if (!preserved) throw new Error('audio_manifest.json 缺少既有顶层字段，拒绝覆盖');
  manifest.combatSfx = COMBAT_SFX_MANIFEST;
  manifest.combatLicense = COMBAT_LICENSE;
  const next = `${JSON.stringify(manifest, null, 2).replace(/\n/g, eol)}${hadTrailingNewline ? eol : ''}`;
  fs.writeFileSync(MANIFEST_PATH, next, 'utf8');
  console.log(`[manifest] 已同步 combatSfx ${Object.keys(COMBAT_SFX_MANIFEST).length} 条 + combatLicense → config/audio_manifest.json`);
}

function main() {
  const args = process.argv.slice(2);
  const knownArgs = new Set(['--write-manifest']);
  const unknownArgs = args.filter((arg) => !knownArgs.has(arg));
  if (unknownArgs.length > 0) {
    console.error(`[combat-sfx] 未知参数：${unknownArgs.join(' ')}（仅支持 --write-manifest）`);
    process.exitCode = 1;
    return;
  }
  const writeManifest = args.includes('--write-manifest');
  const errors = validateRegistry();
  if (errors.length > 0) {
    console.error('[combat-sfx] 配方表自检失败：');
    for (const message of errors) console.error(`  - ${message}`);
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const expectedFiles = new Set(ENTRIES.map((entry) => `${entry.id}.wav`));
  for (const name of fs.readdirSync(OUT_DIR)) {
    if (name.toLowerCase().endsWith('.wav') && !expectedFiles.has(name)) {
      fs.rmSync(path.join(OUT_DIR, name));
      console.log(`[clean] 移除不在锁定清单内的旧文件：${name}`);
    }
  }

  const rows = [];
  const warnings = [];
  for (const entry of ENTRIES) {
    const mixer = renderEntry(entry);
    if (mixer.voices <= 0) errors.push(`${entry.id} 未合成任何声部`);
    if (mixer.maxEnd > entry.duration + 0.02) {
      warnings.push(`${entry.id}：声部末端 ${mixer.maxEnd.toFixed(3)}s 超出声明时长 ${entry.duration.toFixed(2)}s`);
    }
    let encoded;
    try {
      encoded = encodeWav(mixer.samples);
    } catch (error) {
      errors.push(`${entry.id} 编码失败：${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    rows.push({ entry, encoded, mixer });
  }

  // 全部渲染成功后再落盘，避免半成品目录。
  for (const row of rows) {
    fs.writeFileSync(path.join(OUT_DIR, `${row.entry.id}.wav`), row.encoded.wav);
  }

  // 落盘对账：重新读盘，校验 WAV 头、时长、峰值/削波、唯一性。
  const hashes = new Map();
  const durations = [];
  const bossDurations = [];
  let minPeak = 1;
  let maxPeak = 0;
  let minRms = 1;
  let maxRms = 0;
  for (const row of rows) {
    const { entry } = row;
    const filePath = path.join(OUT_DIR, `${entry.id}.wav`);
    if (!fs.existsSync(filePath)) {
      errors.push(`${entry.id} 未落盘`);
      continue;
    }
    const disk = fs.readFileSync(filePath);
    if (!disk.equals(row.encoded.wav)) errors.push(`${entry.id} 落盘内容与内存编码不一致`);
    const info = inspectWav(disk);
    if (info.errors.length > 0) {
      errors.push(`${entry.id}.wav 头校验失败：${info.errors.join('；')}`);
      continue;
    }
    const isBossEntrance = entry.group === 'boss-entrance';
    const [minDuration, maxDuration] = isBossEntrance ? [BOSS_ENTER_MIN, BOSS_ENTER_MAX] : [MIN_DURATION, MAX_DURATION];
    if (info.duration < minDuration - 1e-6 || info.duration > maxDuration + 1e-6) {
      errors.push(`${entry.id} 时长 ${info.duration.toFixed(3)}s 超出 ${minDuration}–${maxDuration}s`);
    }
    if (Math.abs(info.duration - entry.duration) > 0.0005) {
      errors.push(`${entry.id} 声明时长 ${entry.duration}s 与实际 ${info.duration.toFixed(3)}s 不一致`);
    }
    if (info.peak >= 0.95) errors.push(`${entry.id} 峰值 ${info.peak.toFixed(3)} 过高，接近削波`);
    if (info.clipped > 0) errors.push(`${entry.id} 存在 ${info.clipped} 个触顶样本（削波）`);
    if (info.peak < 0.4) errors.push(`${entry.id} 峰值 ${info.peak.toFixed(3)} 过低，疑似静音`);
    if (info.rms < 0.02) errors.push(`${entry.id} RMS ${info.rms.toFixed(4)} 过低，疑似静音`);
    if (info.nonzero < 100) errors.push(`${entry.id} 非零样本过少`);
    minPeak = Math.min(minPeak, info.peak);
    maxPeak = Math.max(maxPeak, info.peak);
    minRms = Math.min(minRms, info.rms);
    maxRms = Math.max(maxRms, info.rms);
    (isBossEntrance ? bossDurations : durations).push(info.duration);
    hashes.set(entry.id, createHash('sha256').update(disk).digest('hex'));
  }

  // 目录里必须恰好是锁定清单内的 wav。
  const wavFiles = fs.readdirSync(OUT_DIR).filter((name) => name.toLowerCase().endsWith('.wav')).sort();
  const expectedSorted = [...expectedFiles].sort();
  if (wavFiles.length !== expectedSorted.length) errors.push(`目录内 wav 数量 ${wavFiles.length} ≠ ${expectedSorted.length}`);
  for (const name of expectedSorted) if (!wavFiles.includes(name)) errors.push(`目录缺少 ${name}`);
  for (const name of wavFiles) if (!expectedFiles.has(name)) errors.push(`目录多余 ${name}`);

  const uniqueHashes = new Set(hashes.values());
  if (uniqueHashes.size !== rows.length) errors.push(`SHA-256 唯一数 ${uniqueHashes.size} ≠ ${rows.length}（存在重复音频）`);

  const groupCounts = {};
  for (const group of Object.keys(LOCKED_IDS_BY_GROUP)) {
    groupCounts[group] = ENTRIES.filter((entry) => entry.group === group).length;
  }
  const allHashes = [...hashes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, hash]) => `${id}:${hash}`).join('\n');
  const digest = createHash('sha256').update(allHashes).digest('hex');

  console.log(`[combat-sfx] 生成完成：${rows.length}/${TOTAL_COUNT} 条 → assets/audio/combat/`);
  console.log(`  分组：${Object.entries(groupCounts).map(([group, count]) => `${GROUP_LABELS[group]} ${count}`).join(' | ')}`);
  const fmt = (value) => value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  console.log(`  常规时长：${fmt(Math.min(...durations))}–${fmt(Math.max(...durations))}s；Boss 入场：${fmt(Math.min(...bossDurations))}–${fmt(Math.max(...bossDurations))}s`);
  console.log(`  峰值：${minPeak.toFixed(3)}–${maxPeak.toFixed(3)}（归一化目标 ${PEAK_TARGET}，无削波）；RMS：${minRms.toFixed(3)}–${maxRms.toFixed(3)}`);
  console.log(`  格式：22050Hz / 单声道 / 16-bit PCM；每文件 44 字节 RIFF+WAVE+PCM 头`);
  console.log(`  唯一性：${uniqueHashes.size}/${rows.length} 个文件 SHA-256 互不相同`);
  console.log(`  全体摘要（SHA-256）：${digest}`);
  if (warnings.length > 0) {
    console.log(`  提示（${warnings.length}）：`);
    for (const message of warnings) console.log(`    - ${message}`);
  }

  if (writeManifest && errors.length === 0) {
    try {
      syncManifest();
    } catch (error) {
      errors.push(`同步 manifest 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (errors.length > 0) {
    console.error(`[combat-sfx] 校验失败（${errors.length}）：`);
    for (const message of errors) console.error(`  - ${message}`);
    process.exitCode = 1;
    return;
  }
  console.log('  校验：全部通过（ID 集合/分组数量/role/WAV 头/时长/峰值/RMS/唯一性）');
}

const selfPath = fileURLToPath(import.meta.url);
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && invokedPath.toLowerCase() === selfPath.toLowerCase()) {
  main();
}
