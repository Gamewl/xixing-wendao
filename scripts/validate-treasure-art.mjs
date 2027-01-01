#!/usr/bin/env node
// ============================================================================
// 西行问道 · 西游法宝录 · 宝物动态美术自检 / 构建门禁脚本
// scripts/validate-treasure-art.mjs
//
// 检查内容（全部仅用 Node 内置模块，独立可运行）：
//   1. config/asset_map.json 的顶层 treasureAnimations：18 件宝物全覆盖、字段完整合法；
//      sheet 必须位于 assets/treasures/ 下、frameWidth/frameHeight=128、frames=10、fps=9、loop=true。
//   2. 18 张精灵表文件存在、非空、SHA-256 两两唯一。
//   3. 逐张解析 PNG：签名、各 chunk CRC、IHDR（1280×128、8bit、RGBA=6、无交错）、zlib 解码、反滤波。
//   4. 逐帧：非透明像素数、不透明像素数、颜色数、不透明主体包围盒与安全边距（要求 ≥6px，目标 8px）。
//   5. 逐帧真实变化：相邻帧"不透明主体差异"≥ 阈值（防止只加光晕的静态图）；全帧差异≥ 阈值。
//   6. 无缝循环：末帧→首帧必须存在变化，且接缝差异与相邻帧差异量级一致（不得突变/跳帧）。
//   7. 四角 8×8 必须全透明；全透明帧/重复帧直接判不合格。
//
// 用法：node scripts/validate-treasure-art.mjs [--verbose]
// 退出码：0 = 全部通过；1 = 校验失败（打印 文件 / 期望 / 实际）。可直接接入构建门禁。
// ============================================================================

import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const ASSET_MAP_PATH = join(ROOT, 'config', 'asset_map.json');
const VERBOSE = process.argv.includes('--verbose');

// 契约固定口径（与 docs/23_宝物美术任务书.md、docs/treasure-art/README.md 一致）
const EXPECTED = [
  ['jingang-zhuo', '金刚琢'],
  ['bajiao-shan', '芭蕉扇（铁扇公主）'],
  ['zijin-honghulu', '紫金红葫芦'],
  ['yangzhi-yujingping', '羊脂玉净瓶'],
  ['huangjin-sheng', '幌金绳'],
  ['zhaoyao-jing', '照妖镜'],
  ['zijin-ling', '紫金铃'],
  ['renzhong-dai', '人种袋'],
  ['jinnao', '金铙'],
  ['qixing-jian', '七星剑'],
  ['heiying-qiang', '黑缨枪'],
  ['huojian-qiang', '火尖枪'],
  ['jiuban-chitong-chui', '九瓣赤铜锤'],
  ['panlong-guaizhang', '蟠龙拐杖'],
  ['huntie-gun', '混铁棍'],
  ['yinyang-erqi-ping', '阴阳二气瓶'],
  ['daoyao-chu', '捣药杵'],
  ['suixin-tieguan-bing', '随心铁杆兵'],
];
const EXPECTED_IDS = EXPECTED.map((x) => x[0]);
const CN_OF = Object.fromEntries(EXPECTED);

const FRAME = 128;
const FRAMES = 10;
const FPS = 9;
const MIN_MARGIN = 6;            // 契约 6–10px 安全边距；低于 6px 判失败
const MIN_OPAQUE_PX = 1500;      // 每帧不透明主体像素下限（当前 18 件最小约 1596）
const MIN_COLORS = 24;           // 每帧至少 24 种不同 RGBA（保证有层次与细节；当前最小 44）
const MIN_ADJ_ALL = 240;         // 相邻帧全差异像素下限（当前最小约 660）
const MIN_ADJ_OPAQUE = 120;      // 相邻帧不透明主体差异像素下限（真实帧变化，不是只变光晕；当前最小 436）
const MIN_SEAM_ALL = 240;        // 末帧→首帧差异下限（必须形成循环，而非停帧；当前最小约 830）
const MAX_SEAM_RATIO = 3.2;      // 接缝差异 / 相邻帧最大差异 上限（防止循环跳变）
const MIN_OPAQUE_BBOX = 56;      // 不透明主体包围盒最小边长（主体必须够大够居中）
const CENTER_TOL = 14;           // 主体包围盒中心偏离 64 的容差
const CORNER = 8;                // 四角 8×8 必须全透明

const failures = [];
const warnings = [];
function fail(where, expected, actual) {
  failures.push({ where, expected, actual });
}
function warn(where, msg) {
  warnings.push({ where, msg });
}

// ---------- CRC32 / PNG 解码 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePNG(buf, label) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error(`${label}: 不是有效 PNG（文件签名不符）`);
  }
  let pos = 8, ihdr = null, sawIEND = false;
  const idats = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    if (pos + 12 + len > buf.length) throw new Error(`${label}: chunk ${type} 长度越界（文件被截断？）`);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    const crcStored = buf.readUInt32BE(pos + 8 + len);
    const crcCalc = crc32(Buffer.concat([buf.subarray(pos + 4, pos + 8), data]));
    if (crcStored !== crcCalc) throw new Error(`${label}: chunk ${type} CRC 校验失败（存储 0x${crcStored.toString(16)}，计算 0x${crcCalc.toString(16)}）`);
    if (type === 'IHDR') {
      if (ihdr) throw new Error(`${label}: 出现多个 IHDR`);
      ihdr = {
        width: data.readUInt32BE(0), height: data.readUInt32BE(4),
        bitDepth: data[8], colorType: data[9], compression: data[10], filter: data[11], interlace: data[12],
      };
    } else if (type === 'IDAT') {
      idats.push(data);
    } else if (type === 'IEND') {
      sawIEND = true;
      break;
    }
    pos += 12 + len;
  }
  if (!ihdr) throw new Error(`${label}: 缺少 IHDR`);
  if (!sawIEND) throw new Error(`${label}: 缺少 IEND（文件不完整）`);
  if (!idats.length) throw new Error(`${label}: 缺少 IDAT`);
  if (ihdr.bitDepth !== 8 || ihdr.colorType !== 6) throw new Error(`${label}: 期望 8bit RGBA(colorType=6)，实际 bitDepth=${ihdr.bitDepth}, colorType=${ihdr.colorType}`);
  if (ihdr.compression !== 0 || ihdr.filter !== 0 || ihdr.interlace !== 0) throw new Error(`${label}: 期望标准压缩/滤波/非交错，实际 compression=${ihdr.compression}, filter=${ihdr.filter}, interlace=${ihdr.interlace}`);
  const { width, height } = ihdr;
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idats));
  } catch (e) {
    throw new Error(`${label}: IDAT zlib 解压失败：${e.message}`);
  }
  const bpp = 4, stride = width * bpp;
  if (raw.length !== height * (stride + 1)) {
    throw new Error(`${label}: IDAT 解压后长度不符（期望 ${height * (stride + 1)}，实际 ${raw.length}）`);
  }
  const out = Buffer.alloc(width * height * bpp);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v;
      switch (ft) {
        case 0: v = line[x]; break;
        case 1: v = line[x] + a; break;
        case 2: v = line[x] + b; break;
        case 3: v = line[x] + ((a + b) >> 1); break;
        case 4: {
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
          v = line[x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error(`${label}: 第 ${y} 行滤波类型非法（${ft}）`);
      }
      cur[x] = v & 0xff;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { ...ihdr, data: out, bytes: buf.length };
}

// ---------- 帧分析 ----------
function analyzeFrame(sheet, f) {
  const W = sheet.width, H = sheet.height;
  const x0 = f * FRAME;
  const data = sheet.data;
  let opaque = 0, nonTransparent = 0, semi = 0;
  let minX = FRAME, minY = FRAME, maxX = -1, maxY = -1;
  let oMinX = FRAME, oMinY = FRAME, oMaxX = -1, oMaxY = -1;
  const colors = new Set();
  for (let y = 0; y < FRAME; y++) {
    for (let x = 0; x < FRAME; x++) {
      const i = ((y * W) + x0 + x) * 4;
      const a = data[i + 3];
      if (a === 0) continue;
      nonTransparent++;
      if (a === 255) opaque++;
      else semi++;
      colors.add((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | a);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (a >= 200) {
        if (x < oMinX) oMinX = x; if (x > oMaxX) oMaxX = x;
        if (y < oMinY) oMinY = y; if (y > oMaxY) oMaxY = y;
      }
    }
  }
  return {
    opaque, nonTransparent, semi, colors: colors.size,
    bbox: { minX, minY, maxX, maxY },
    opaqueBbox: { minX: oMinX, minY: oMinY, maxX: oMaxX, maxY: oMaxY },
  };
}

// 两帧差异：all = 任意 RGBA 不同；opaque = 至少一侧不透明(α≥200)且 RGBA 不同（主体真实位移/形变）
function diffFrames(sheet, fa, fb) {
  const W = sheet.width, data = sheet.data;
  let all = 0, opaque = 0;
  for (let y = 0; y < FRAME; y++) {
    for (let x = 0; x < FRAME; x++) {
      const ia = ((y * W) + fa * FRAME + x) * 4;
      const ib = ((y * W) + fb * FRAME + x) * 4;
      const aa = data[ia + 3], ab = data[ib + 3];
      const same = data[ia] === data[ib] && data[ia + 1] === data[ib + 1] && data[ia + 2] === data[ib + 2] && aa === ab;
      if (same) continue;
      all++;
      if (aa >= 200 || ab >= 200) opaque++;
    }
  }
  return { all, opaque };
}

function fmtPct(n, total) { return `${(n / total * 100).toFixed(1)}%`; }

// ---------- 主流程 ----------
function main() {
  console.log('西行问道 · 宝物动态美术自检（validate-treasure-art）');
  console.log(`仓库根：${ROOT}`);
  console.log('');

  // 1) 读取映射
  let map = null;
  if (!existsSync(ASSET_MAP_PATH)) {
    fail('config/asset_map.json', '文件存在', '文件不存在');
  } else {
    try {
      map = JSON.parse(readFileSync(ASSET_MAP_PATH, 'utf8'));
    } catch (e) {
      fail('config/asset_map.json', '合法 JSON', `解析失败：${e.message}`);
    }
  }
  let mapping = map && map.treasureAnimations;
  if (map && (!mapping || typeof mapping !== 'object' || Array.isArray(mapping))) {
    fail('config/asset_map.json → treasureAnimations', '顶层对象，覆盖 18 件宝物', mapping === undefined ? '缺失' : `实际类型 ${Array.isArray(mapping) ? 'array' : typeof mapping}`);
    mapping = {};
  } else if (mapping) {
    const keys = Object.keys(mapping);
    const missing = EXPECTED_IDS.filter((id) => !keys.includes(id));
    const extra = keys.filter((id) => !EXPECTED_IDS.includes(id));
    if (missing.length) fail('config/asset_map.json → treasureAnimations', `包含全部 18 件（缺 ${missing.join(', ')}）`, `实际仅 ${keys.length} 件`);
    if (extra.length) fail('config/asset_map.json → treasureAnimations', '仅包含契约 18 件（不得多/少 id）', `多余 id：${extra.join(', ')}`);
    if (VERBOSE) console.log(`映射条目：${keys.length}（${keys.join(', ')}）`);
  }

  // 2) 逐件校验
  const hashes = new Map();
  const stats = [];
  for (let idx = 0; idx < EXPECTED_IDS.length; idx++) {
    const id = EXPECTED_IDS[idx];
    const cn = CN_OF[id];
    const tag = `[${String(idx + 1).padStart(2, '0')} ${id} · ${cn}]`;
    const entry = mapping ? mapping[id] : undefined;
    const where = `treasureAnimations["${id}"]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      fail(where, '对象 {sheet,frameWidth,frameHeight,frames,fps,loop}', '缺失或类型错误');
      continue;
    }
    const expectedSheet = `treasures/${id}_idle_10f.png`;
    if (entry.sheet !== expectedSheet) fail(`${where}.sheet`, expectedSheet, JSON.stringify(entry.sheet));
    if (typeof entry.sheet !== 'string' || !/^treasures\/[a-z0-9-]+_idle_10f\.png$/.test(entry.sheet)) {
      fail(`${where}.sheet`, 'treasures/<id>_idle_10f.png（位于 assets/treasures/）', JSON.stringify(entry.sheet));
    }
    if (entry.frameWidth !== FRAME) fail(`${where}.frameWidth`, `${FRAME}`, JSON.stringify(entry.frameWidth));
    if (entry.frameHeight !== FRAME) fail(`${where}.frameHeight`, `${FRAME}`, JSON.stringify(entry.frameHeight));
    if (entry.frames !== FRAMES) fail(`${where}.frames`, `${FRAMES}`, JSON.stringify(entry.frames));
    if (entry.fps !== FPS) fail(`${where}.fps`, `${FPS}`, JSON.stringify(entry.fps));
    if (entry.loop !== true) fail(`${where}.loop`, 'true', JSON.stringify(entry.loop));

    const rel = typeof entry.sheet === 'string' ? entry.sheet : `treasures/${id}_idle_10f.png`;
    const file = join(ROOT, 'assets', rel);
    if (!rel.startsWith('treasures/') || rel.includes('..') || !rel.endsWith('.png')) {
      fail(where, 'assets/treasures/ 下的 .png 相对路径', rel);
      continue;
    }
    if (!existsSync(file)) {
      fail(`assets/${rel}`, '文件存在', '文件缺失');
      continue;
    }
    const size = statSync(file).size;
    if (size < 500) fail(`assets/${rel}`, '非空 PNG（>500 bytes）', `${size} bytes`);
    const buf = readFileSync(file);
    const sha = createHash('sha256').update(buf).digest('hex');
    if (hashes.has(sha)) fail(`assets/${rel}`, '18 张精灵表两两唯一', `与 assets/${hashes.get(sha)} 内容完全相同（sha256 ${sha.slice(0, 12)}…）`);
    else hashes.set(sha, rel);

    let sheet;
    try {
      sheet = decodePNG(buf, `assets/${rel}`);
    } catch (e) {
      fail(`assets/${rel}`, '合法 PNG（签名/CRC/IHDR/zlib 均可解码）', e.message);
      continue;
    }
    if (sheet.width !== FRAME * FRAMES || sheet.height !== FRAME) {
      fail(`assets/${rel} → IHDR`, `宽 ${FRAME * FRAMES} × 高 ${FRAME}（= ${FRAMES} 帧 × ${FRAME}px）`, `实际 ${sheet.width} × ${sheet.height}`);
      continue;
    }

    const frames = [];
    for (let f = 0; f < FRAMES; f++) frames.push(analyzeFrame(sheet, f));

    // 逐帧：非空、颜色数、主体包围盒、安全边距、四角透明
    let badFrame = false;
    for (let f = 0; f < FRAMES; f++) {
      const fr = frames[f];
      const fw = `assets/${rel} → 帧 ${f}`;
      if (fr.opaque < MIN_OPAQUE_PX) {
        fail(fw, `不透明像素 ≥ ${MIN_OPAQUE_PX}`, `实际 ${fr.opaque}（画面为空或过小）`);
        badFrame = true;
      }
      if (fr.colors < MIN_COLORS) {
        fail(fw, `不同颜色数 ≥ ${MIN_COLORS}`, `实际 ${fr.colors}（细节/层次不足）`);
        badFrame = true;
      }
      if (fr.opaqueBbox.minX > fr.opaqueBbox.maxX) {
        fail(fw, '存在不透明主体', '无任何 α≥200 像素');
        badFrame = true;
        continue;
      }
      const margin = Math.min(fr.bbox.minX, fr.bbox.minY, FRAME - 1 - fr.bbox.maxX, FRAME - 1 - fr.bbox.maxY);
      const ow = fr.opaqueBbox.maxX - fr.opaqueBbox.minX + 1;
      const oh = fr.opaqueBbox.maxY - fr.opaqueBbox.minY + 1;
      const cx = (fr.opaqueBbox.minX + fr.opaqueBbox.maxX) / 2;
      const cy = (fr.opaqueBbox.minY + fr.opaqueBbox.maxY) / 2;
      if (margin < MIN_MARGIN) {
        fail(fw, `四周安全边距 ≥ ${MIN_MARGIN}px（目标 8px）`, `实际最小边距 ${margin}px（包围盒 x:${fr.bbox.minX}..${fr.bbox.maxX}, y:${fr.bbox.minY}..${fr.bbox.maxY}）`);
        badFrame = true;
      }
      if (OW_MIN(ow, oh) < MIN_OPAQUE_BBOX) {
        fail(fw, `不透明主体包围盒宽高均 ≥ ${MIN_OPAQUE_BBOX}px`, `实际 ${ow} × ${oh}`);
        badFrame = true;
      }
      if (Math.abs(cx - 63.5) > CENTER_TOL || Math.abs(cy - 63.5) > CENTER_TOL) {
        fail(fw, `主体包围盒中心位于 (64±${CENTER_TOL}, 64±${CENTER_TOL})`, `实际中心 (${cx.toFixed(1)}, ${cy.toFixed(1)})`);
        badFrame = true;
      }
      // 四角 8×8 全透明
      let cornerOpaque = 0;
      for (let y = 0; y < FRAME; y++) {
        for (let x = 0; x < FRAME; x++) {
          const inCorner = (x < CORNER || x >= FRAME - CORNER) && (y < CORNER || y >= FRAME - CORNER);
          if (!inCorner) continue;
          if (sheet.data[((y * sheet.width) + f * FRAME + x) * 4 + 3] !== 0) cornerOpaque++;
        }
      }
      if (cornerOpaque > 0) {
        fail(fw, `四角 ${CORNER}×${CORNER} 区域 α=0（真正透明底）`, `实际有 ${cornerOpaque} 个非透明像素`);
        badFrame = true;
      }
    }

    // 相邻帧差异 + 接缝
    let minAdjAll = Infinity, minAdjOpaque = Infinity, maxAdjAll = 0, sumAdjAll = 0, sumAdjOpaque = 0;
    let seam = null;
    for (let f = 0; f < FRAMES; f++) {
      const d = diffFrames(sheet, f, (f + 1) % FRAMES);
      if (f < FRAMES - 1) {
        minAdjAll = Math.min(minAdjAll, d.all);
        minAdjOpaque = Math.min(minAdjOpaque, d.opaque);
        maxAdjAll = Math.max(maxAdjAll, d.all);
        sumAdjAll += d.all;
        sumAdjOpaque += d.opaque;
        if (d.all < MIN_ADJ_ALL) {
          fail(`assets/${rel} → 帧 ${f}→${f + 1}`, `相邻帧差异 ≥ ${MIN_ADJ_ALL} 像素（真实帧变化）`, `实际 ${d.all}（不透明主体差异 ${d.opaque}）`);
        }
        if (d.opaque < MIN_ADJ_OPAQUE) {
          fail(`assets/${rel} → 帧 ${f}→${f + 1}`, `不透明主体差异 ≥ ${MIN_ADJ_OPAQUE} 像素（不能只是光晕/微粒在变）`, `实际 ${d.opaque}（全差异 ${d.all}）`);
        }
      } else {
        seam = d;
      }
    }
    const meanAdjAll = sumAdjAll / (FRAMES - 1);
    const ratio = seam.all / Math.max(1, meanAdjAll);
    if (seam.all < MIN_SEAM_ALL) {
      fail(`assets/${rel} → 循环接缝 帧 ${FRAMES - 1}→帧 0`, `接缝差异 ≥ ${MIN_SEAM_ALL} 像素（末帧→首帧持续运动，不停帧）`, `实际 ${seam.all}（不透明主体差异 ${seam.opaque}）`);
    }
    if (seam.all > maxAdjAll * MAX_SEAM_RATIO + 60) {
      fail(`assets/${rel} → 循环接缝 帧 ${FRAMES - 1}→帧 0`, `接缝差异 ≤ 相邻帧最大差异 ${maxAdjAll} × ${MAX_SEAM_RATIO} + 60（循环过渡自然）`, `实际接缝 ${seam.all}（最大相邻 ${maxAdjAll}，比值 ${(seam.all / Math.max(1, maxAdjAll)).toFixed(2)}）`);
    }
    if (seam.opaque < 20) {
      fail(`assets/${rel} → 循环接缝 帧 ${FRAMES - 1}→帧 0`, '接缝处不透明主体差异 ≥ 20 像素', `实际 ${seam.opaque}`);
    }

    const minOpaque = Math.min(...frames.map((x) => x.opaque));
    const minColors = Math.min(...frames.map((x) => x.colors));
    const minMargin = Math.min(...frames.map((fr) => Math.min(fr.bbox.minX, fr.bbox.minY, FRAME - 1 - fr.bbox.maxX, FRAME - 1 - fr.bbox.maxY)));
    const maxNonTrans = Math.max(...frames.map((x) => x.nonTransparent));
    stats.push({
      id, cn, rel, size, opaque: minOpaque, colors: minColors, minMargin,
      minAdjAll, minAdjOpaque, seamAll: seam.all, seamOpaque: seam.opaque, ratio,
      transparentPct: 100 - (maxNonTrans / (FRAME * FRAME) * 100), ok: !badFrame,
    });
  }

  // 3) 输出摘要表
  if (stats.length) {
    console.log('逐件自检摘要（10 帧 × 128×128 / 9fps / RGBA）：');
    console.log('  #   id                   字节数   最小不透明px 颜色数 最小边距 相邻全差min 主体差min 接缝全差 接缝/均值 透明率');
    for (let i = 0; i < stats.length; i++) {
      const s = stats[i];
      console.log(`  ${String(EXPECTED_IDS.indexOf(s.id) + 1).padStart(2, '0')}  ${s.id.padEnd(20)} ${String(s.size).padStart(6)}   ${String(s.opaque).padStart(8)}   ${String(s.colors).padStart(4)}   ${String(s.minMargin).padStart(4)}px   ${String(s.minAdjAll).padStart(8)}   ${String(s.minAdjOpaque).padStart(7)}   ${String(s.seamAll).padStart(6)}   ${s.ratio.toFixed(2).padStart(6)}   ${s.transparentPct.toFixed(1)}%`);
    }
    console.log('');
  }

  // 4) 汇总
  console.log('检查项：18 件映射 / 18 文件存在且唯一 / PNG IHDR(1280×128, 8bit RGBA, 非交错) / CRC / 逐帧非空与颜色数 /');
  console.log('        安全边距 ≥6px / 主体居中 / 四角透明 / 相邻帧真实主体变化 / 末帧→首帧无缝接缝');
  if (warnings.length) {
    console.log('');
    console.log(`提示 ${warnings.length} 条：`);
    for (const w of warnings) console.log(`  · ${w.where}: ${w.msg}`);
  }
  if (failures.length) {
    console.log('');
    console.error(`校验未通过：共 ${failures.length} 项错误`);
    failures.forEach((f, i) => {
      console.error(`  ${String(i + 1).padStart(2, '0')}. [${f.where}]`);
      console.error(`      期望：${f.expected}`);
      console.error(`      实际：${f.actual}`);
    });
    process.exitCode = 1;
    return;
  }
  console.log('');
  console.log(`✓ 全部通过：18/18 件宝物精灵表与 config/asset_map.json → treasureAnimations 校验一致（10 帧 · 128×128 · 9fps · RGBA 透明底 · 无缝循环）。`);
}

function OW_MIN(a, b) { return Math.min(a, b); }

try {
  main();
} catch (e) {
  console.error(`校验脚本异常：${e && e.stack ? e.stack : e}`);
  process.exitCode = 1;
}
