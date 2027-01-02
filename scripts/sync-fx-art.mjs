#!/usr/bin/env node
/**
 * 打斗特效图一键同步（V2.3.0 后续）：
 *   角色创建/特效/fx/<fx-id>.png → assets/fx/<fx-id>.png
 *   同时把需要出图的非 sigil fx（显式设了 asset 的 257 项）preset.asset 设为自身 ID，并重建 asset_map.fx。
 *
 * - 144 个 `shape=sigil` 汉字符印保持程序化绘制，不要求图片、不写 asset；
 * - V2.4（issue #3）：新增 9 个宝物专属 burst.fx 为非 sigil 的程序化像素特效（不设 asset），
 *   复用 #1 程序化回退，不要求源图；它们与 144 个 sigil 合计 153 个程序化 preset；
 * - issue #4（V2.4.2）：新增 89 张敌方技能/共享特效占位图（源图与运行图同源，正式美术后续可替换源图再同步）；
 * - V2.4.4：7 张形态入形特效（fx-form-*）已替换为豆包正式图，占位图余 82 张；本脚本继续按同名源图同步；
 * - 源目录只读；运行目录 `assets/fx` 为生成物，可重复执行；
 * - 校验源图 257 张齐全（仅设 asset 的非 sigil fx）、文件名与 preset 一一对应、512×512 8-bit RGBA PNG；
 * - 用法：node scripts/sync-fx-art.mjs [--check]
 *   `--check` 只校验（不写文件）：退出码 0=全部通过，1=有缺口/不一致。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_FX = path.join(ROOT, '角色创建', '特效', 'fx');
const DST_FX = path.join(ROOT, 'assets', 'fx');
const CONFIG_DIR = path.join(ROOT, 'config');
const ANIMS_PATH = path.join(CONFIG_DIR, 'anims.json');
const PRESENTATION_PATH = path.join(CONFIG_DIR, 'combat_presentation.json');
const ASSET_MAP_PATH = path.join(CONFIG_DIR, 'asset_map.json');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHECK_ONLY = process.argv.includes('--check');

function fail(message) {
  throw new Error(message);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, data) {
  const previous = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const eol = previous.includes('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2).replace(/\n/g, eol)}${eol}`, 'utf8');
}

function pngHeader(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return { error: '不是合法 PNG' };
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
    bytes: buf.length,
  };
}

function validatePng(file, label) {
  const info = pngHeader(file);
  if (info.error) fail(`${label}: ${info.error}`);
  if (info.width !== 512 || info.height !== 512) {
    fail(`${label}: 画布必须为 512×512，实际 ${info.width}×${info.height}`);
  }
  if (info.bitDepth !== 8 || info.colorType !== 6) {
    fail(`${label}: 必须是 8-bit RGBA PNG（bitDepth=8、colorType=6），实际 bitDepth=${info.bitDepth}、colorType=${info.colorType}`);
  }
  if (info.bytes > 1_000_000) fail(`${label}: 文件超过 1 MB（${info.bytes} bytes）`);
  return info;
}

function main() {
  if (!fs.existsSync(SRC_FX)) fail(`源目录不存在：${SRC_FX}`);
  for (const file of [ANIMS_PATH, PRESENTATION_PATH, ASSET_MAP_PATH]) {
    if (!fs.existsSync(file)) fail(`配置缺失：${file}`);
  }

  const anims = readJson(ANIMS_PATH);
  const presentation = readJson(PRESENTATION_PATH);
  const assetMap = readJson(ASSET_MAP_PATH);
  if (!anims.fx || typeof anims.fx !== 'object' || !presentation.fx || typeof presentation.fx !== 'object') {
    fail('anims.fx / combat_presentation.fx 缺失');
  }

  const duplicates = Object.keys(anims.fx).filter((id) => Object.prototype.hasOwnProperty.call(presentation.fx, id));
  if (duplicates.length) fail(`fx id 在两个配置中重复：${duplicates.join('、')}`);

  const fxEntries = [
    ...Object.entries(anims.fx).map(([id, preset]) => ({ id, preset, config: 'anims' })),
    ...Object.entries(presentation.fx).map(([id, preset]) => ({ id, preset, config: 'combat_presentation' })),
  ];
  const sigils = fxEntries.filter(({ preset }) => preset.shape === 'sigil');
  // 只有「非 sigil 且显式设了 asset」的 preset 才需要外部源图（#1 的 170 张）；
  // V2.4 新增的宝物专属 burst.fx 以程序化像素形状绘制（不设 asset），与 sigil 一样不要求出图。
  const imageEntries = fxEntries.filter(({ preset }) => preset.shape !== 'sigil' && preset.asset !== undefined);
  const proceduralBursts = fxEntries.filter(({ preset }) => preset.shape !== 'sigil' && preset.asset === undefined);
  const expectedIds = imageEntries.map(({ id }) => id).sort();
  const expectedIdSet = new Set(expectedIds);
  const expectedFiles = new Set(expectedIds.map((id) => `${id}.png`));

if (imageEntries.length !== 257) fail(`需要出图的非 sigil fx（设 asset）应为 257，实际 ${imageEntries.length}`);
if (sigils.length !== 144) fail(`程序化 sigil fx 应为 144，实际 ${sigils.length}`);
  if (proceduralBursts.length !== 9) fail(`程序化非 sigil 专属 fx（未设 asset，V2.4 宝物新增）应为 9，实际 ${proceduralBursts.length}`);

  // 源目录与运行目录清单
  const srcEntries = fs.readdirSync(SRC_FX, { withFileTypes: true }).filter((entry) => entry.isFile());
  const srcNames = srcEntries.map((entry) => entry.name).sort();
  const nonPng = srcNames.filter((name) => path.extname(name).toLowerCase() !== '.png');
  if (nonPng.length) fail(`源目录存在非 PNG 文件：${nonPng.join('、')}`);
  const missingSrc = [...expectedFiles].filter((name) => !srcNames.includes(name));
  const extraSrc = srcNames.filter((name) => !expectedFiles.has(name));
  if (missingSrc.length) fail(`源目录缺少 ${missingSrc.length} 张：${missingSrc.join('、')}`);
  if (extraSrc.length) fail(`源目录多出未在配置中的文件：${extraSrc.join('、')}`);

  let totalBytes = 0;
  for (const id of expectedIds) {
    const file = path.join(SRC_FX, `${id}.png`);
    const info = validatePng(file, `源图 ${id}.png`);
    totalBytes += info.bytes;
  }

  // 校验/写入运行目录
  let dstMissing = 0;
  let dstDifferent = 0;
  let dstExtra = [];
  if (fs.existsSync(DST_FX)) {
    const dstNames = fs.readdirSync(DST_FX, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
    dstExtra = dstNames.filter((name) => !expectedFiles.has(name));
    for (const id of expectedIds) {
      const src = path.join(SRC_FX, `${id}.png`);
      const dst = path.join(DST_FX, `${id}.png`);
      if (!fs.existsSync(dst)) dstMissing += 1;
      else if (!fs.readFileSync(dst).equals(fs.readFileSync(src))) dstDifferent += 1;
    }
  } else {
    dstMissing = expectedIds.length;
  }

  const issues = [];
  if (dstMissing) issues.push(`assets/fx 缺少 ${dstMissing} 张`);
  if (dstDifferent) issues.push(`assets/fx 与源图内容不一致 ${dstDifferent} 张`);
  if (dstExtra.length) issues.push(`assets/fx 多出未映射文件：${dstExtra.join('、')}`);

  for (const { id, preset, config } of imageEntries) {
    if (preset.asset !== id) issues.push(`${config}.fx.${id}.asset 应为自身 ID，实际 ${JSON.stringify(preset.asset)}`);
  }
  for (const { id, preset, config } of sigils) {
    if (preset.asset !== undefined) issues.push(`${config}.fx.${id} 是 sigil，不应设置 asset`);
  }
  for (const { id, config } of proceduralBursts) {
    if (config !== 'combat_presentation') issues.push(`${config}.fx.${id} 为非 sigil 程序化专属 fx，应只出现在 combat_presentation.fx`);
  }
  const mapFx = assetMap.fx ?? {};
  const mapMissing = expectedIds.filter((id) => mapFx[id] !== `fx/${id}.png`);
  const mapExtra = Object.keys(mapFx).filter((id) => !expectedIdSet.has(id));
  if (mapMissing.length) issues.push(`asset_map.fx 缺少/错误映射 ${mapMissing.length} 项：${mapMissing.slice(0, 8).join('、')}${mapMissing.length > 8 ? '…' : ''}`);
  if (mapExtra.length) issues.push(`asset_map.fx 多出 ${mapExtra.length} 项：${mapExtra.slice(0, 8).join('、')}${mapExtra.length > 8 ? '…' : ''}`);

  if (CHECK_ONLY) {
    if (issues.length) {
      console.error(`[校验失败] 特效图接入存在 ${issues.length} 项问题：`);
      for (const issue of issues) console.error(`  - ${issue}`);
      process.exit(1);
    }
    console.log(`[通过] 特效图接入校验：${expectedIds.length} 张源图/运行图一致；preset.asset 与 asset_map.fx 全覆盖；${sigils.length} 个 sigil + ${proceduralBursts.length} 个程序化专属 FX 保持程序化（共 ${sigils.length + proceduralBursts.length} 个）。`);
    return;
  }

  fs.mkdirSync(DST_FX, { recursive: true });
  for (const name of fs.readdirSync(DST_FX)) {
    if (name.endsWith('.png') && !expectedFiles.has(name)) fs.unlinkSync(path.join(DST_FX, name));
  }
  for (const id of expectedIds) {
    fs.copyFileSync(path.join(SRC_FX, `${id}.png`), path.join(DST_FX, `${id}.png`));
  }

  for (const { id, preset } of imageEntries) preset.asset = id;
  writeJson(ANIMS_PATH, anims);
  writeJson(PRESENTATION_PATH, presentation);

  assetMap.fx = Object.fromEntries(expectedIds.map((id) => [id, `fx/${id}.png`]));
  writeJson(ASSET_MAP_PATH, assetMap);

  console.log(`[同步] 特效图：${expectedIds.length} 张（${(totalBytes / 1048576).toFixed(2)} MiB）→ assets/fx/`);
  console.log(`[同步] preset.asset：非 sigil ${imageEntries.length} 项已设置；sigil ${sigils.length} 项 + 程序化专属 FX ${proceduralBursts.length} 项保持程序化`);
  console.log(`[同步] asset_map.fx：${Object.keys(assetMap.fx).length} 项（fx/<fx-id>.png）`);

  // 写入后自检
  const post = [
    ...Object.entries(anims.fx).filter(([, p]) => p.shape !== 'sigil' && p.asset !== undefined).map(([id, p]) => ({ id, asset: p.asset })),
    ...Object.entries(presentation.fx).filter(([, p]) => p.shape !== 'sigil' && p.asset !== undefined).map(([id, p]) => ({ id, asset: p.asset })),
  ];
  const badAsset = post.filter(({ id, asset }) => asset !== id);
  if (badAsset.length) fail(`写入后校验失败：${badAsset.length} 个 preset.asset 不等于自身 ID`);
  console.log(`[完成] 特效图已同步；建议再跑 npm run typecheck / npm test / npm run build / npx playwright test。`);
}

try {
  main();
} catch (error) {
  console.error(`[失败] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
