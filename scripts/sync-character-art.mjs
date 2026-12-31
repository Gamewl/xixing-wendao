#!/usr/bin/env node
/**
 * 美术素材一键同步（V2.0）：把 `角色创建/` 的最新素材同步进游戏运行目录并重建 asset_map。
 *
 *  - 角色立绘：`角色创建/角色/<角色>/<名>_像素_<W>x<H>.png` → `assets/chars/`（同名复制）
 *    asset_map.characters 键 = 文件名去掉 `_像素_<W>x<H>.png`（如 蜘蛛精_红、玉华州三王子）；
 *  - 关卡背景：`角色创建/场景/关卡背景/关卡背景_第NN难_*.png` → `assets/scenes/level/level_NN.png`
 *    asset_map.scenes 增加 `level:NN`；地点场景 `battle:1..8` 保留为回退；
 *  - 保留 asset_map 的 aliases / icons / banners / 其它 scenes / menuBackground 不动；
 *  - 只读源目录，不修改 `角色创建/`；幂等可重复执行；
 *  - 结束时校验：战斗敌方(foe)、简报人物(level_characters cast)、队伍 —— 缺立绘即列出。
 *
 * 用法：node scripts/sync-character-art.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_CHARS = path.join(ROOT, '角色创建', '角色');
const DST_CHARS = path.join(ROOT, 'assets', 'chars');
const SRC_BG = path.join(ROOT, '角色创建', '场景', '关卡背景');
const DST_BG = path.join(ROOT, 'assets', 'scenes', 'level');
const ASSET_MAP = path.join(ROOT, 'config', 'asset_map.json');

const PIXEL_RE = /^(.*)_像素_\d+x\d+\.png$/;
const BG_RE = /^关卡背景_第(\d+)难_/;

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function ensureEmptyDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(dir)) {
    if (file.endsWith('.png')) fs.unlinkSync(path.join(dir, file));
  }
}

// 1) 角色立绘
ensureEmptyDir(DST_CHARS);
const characters = {};
let copiedChars = 0;
for (const src of walk(SRC_CHARS).sort()) {
  const base = path.basename(src);
  const match = PIXEL_RE.exec(base);
  if (!match) continue;
  const key = match[1];
  if (characters[key]) {
    console.warn(`[同步] 角色键重复：${key}（${base} 与已有文件冲突，保留先出现者）`);
    continue;
  }
  characters[key] = `chars/${base}`;
  fs.copyFileSync(src, path.join(DST_CHARS, base));
  copiedChars += 1;
}
console.log(`[同步] 角色立绘：${copiedChars} 张 → assets/chars/`);

// 2) 关卡背景
ensureEmptyDir(DST_BG);
const levelScenes = {};
let copiedBg = 0;
for (const src of walk(SRC_BG).sort()) {
  const base = path.basename(src);
  const match = BG_RE.exec(base);
  if (!match) continue;
  const nan = Number(match[1]);
  const outName = `level_${String(nan).padStart(2, '0')}.png`;
  fs.copyFileSync(src, path.join(DST_BG, outName));
  levelScenes[`level:${nan}`] = `scenes/level/${outName}`;
  copiedBg += 1;
}
console.log(`[同步] 关卡背景：${copiedBg} 张 → assets/scenes/level/`);

// 3) 重建 asset_map（保留其它字段）
const assetMap = JSON.parse(fs.readFileSync(ASSET_MAP, 'utf8'));
assetMap.characters = Object.fromEntries(Object.entries(characters).sort(([a], [b]) => a.localeCompare(b, 'zh')));
const scenes = { ...assetMap.scenes, ...levelScenes };
delete scenes['__placeholder'];
assetMap.scenes = scenes;
fs.writeFileSync(ASSET_MAP, `${JSON.stringify(assetMap, null, 2)}\n`, 'utf8');
console.log(
  `[同步] asset_map：characters=${Object.keys(assetMap.characters).length}，scenes=${Object.keys(assetMap.scenes).length}`,
);

// 4) 覆盖校验（战斗敌方 / 简报人物 / 队伍 / 图鉴行文）
const resolve = (name) => {
  const n = String(name || '').trim();
  const mapped = assetMap.characterAliases[n];
  if (mapped === undefined) return [n];
  return (Array.isArray(mapped) ? mapped : [mapped]).map((t) => String(t).trim());
};
const has = (name) => resolve(name).some((t) => Boolean(assetMap.characters[t]));
const split = (s) => String(s || '').split(/[、,，;；/\\\s]+/).filter(Boolean);

const enemies = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'enemies.json'), 'utf8'));
const lc = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'level_characters.json'), 'utf8'));
const party = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'party.json'), 'utf8'));
const bank = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'questions_curated.json'), 'utf8'));

const foeMissing = Object.entries(enemies.levels).filter(([, v]) => !has(v.foe)).map(([n, v]) => `第${n}难:${v.foe}`);
const castMissing = new Set();
for (const v of Object.values(lc.levels)) {
  for (const n of v.cast) if (!has(n)) castMissing.add(n);
  if (v.foe && !has(v.foe)) castMissing.add(v.foe);
}
const partyMissing = party.characters.filter((c) => !has(c.name)).map((c) => c.name);
const bankMissing = new Map();
for (const lv of bank.levels) {
  split(lv.characters).forEach((n, i) => {
    if (has(n)) return;
    const key = n;
    const prev = bankMissing.get(key) ?? { levels: [], lead: false };
    prev.levels.push(lv.id);
    if (i < 2) prev.lead = true;
    bankMissing.set(key, prev);
  });
}
console.log('\n[校验] 战斗敌方缺立绘：', foeMissing.length ? foeMissing.join('、') : '无');
console.log('[校验] 简报/图鉴人物缺立绘：', castMissing.size ? [...castMissing].join('、') : '无');
console.log('[校验] 队伍缺立绘：', partyMissing.length ? partyMissing.join('、') : '无');
console.log(`[校验] 图鉴行文（题库 characters 文案）缺立绘：${bankMissing.size} 个（仅文字出现，不参与立绘展示）`);
if (bankMissing.size) {
  const rows = [...bankMissing.entries()].sort((a, b) => Number(b[1].lead) - Number(a[1].lead) || a[1].levels.length - b[1].levels.length);
  for (const [name, info] of rows) {
    console.log(`  - ${name}${info.lead ? '（前两位）' : '（配角）'}：第 ${info.levels.join('、')} 难`);
  }
  console.log('  完整清单见 docs/16_角色立绘需求清单.md');
}
