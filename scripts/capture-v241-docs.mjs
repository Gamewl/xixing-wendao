#!/usr/bin/env node
/**
 * V2.4.1 验收截图归档：把 `combat-icons.spec.ts` 自动截取的 1280×720 PNG（`v241-*` 前缀）
 * 转成 JPG（quality 86）写入 `docs/combat-icons/`，供 V2.4.1 验收报告/README 引用。
 *
 * 用法：
 *   node scripts/capture-v241-docs.mjs [--from .tmp-qa-v241] [--quality 86] [--dry-run]
 *
 * - 使用 Pillow（Python）：优先环境变量 `QA_PYTHON`，否则 `python`；
 * - 不 resize（保持 1280×720）；JPEG RGB quality 86 + optimize；
 * - Playwright 输出目录中 PNG 文件名形如 `v241-06-fire-extra-callout-<hash>.png`（attach）
 *   或 `v241-03-skill-menu.png`（CDP/普通截图，取决于截图方式），按稳定前缀匹配最近修改的文件。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** E2E 截图稳定前缀 → 最终 JPG 名（输出到 docs/combat-icons/）。 */
export const SHOTS = [
  ['v241-01-action-icons', '01-action-icons.jpg'],
  ['v241-02-artifact-menu', '02-artifact-menu.jpg'],
  ['v241-03-skill-menu', '03-skill-menu.jpg'],
  ['v241-03b-skill-status-popups', '03b-skill-status-popups.jpg'],
  ['v241-04-divine-menu', '04-divine-menu.jpg'],
  ['v241-05-question-header', '05-question-header.jpg'],
  ['v241-05b-skill-question-header', '05b-skill-question-header.jpg'],
  ['v241-06a-fire-action-label-popup', '06-fire-action-label-popup.jpg'],
  ['v241-06-fire-extra-callout', '06-fire-extra-callout.jpg'],
  ['v241-07-fire-status-badge', '07-fire-status-badge.jpg'],
  ['v241-08a-yinyang-extra-hit', '08-yinyang-extra-hit.jpg'],
  ['v241-08-yinyang-extra-damage', '08-yinyang-extra-damage.jpg'],
  ['v241-09-panlong-guard', '09-panlong-guard.jpg'],
  ['v241-09a-panlong-popup', '09a-panlong-popup.jpg'],
  ['v241-10-reduced-motion', '10-reduced-motion.jpg'],
  ['v241-11-no-assets-fallback', '11-no-assets-fallback.jpg'],
  ['v241-11b-no-assets-question', '11b-no-assets-question.jpg'],
  ['v241-12-fast-status-badge', '12-fast-status-badge.jpg'],
  ['v241-14-divine-shield-callout', '13-divine-shield-callout.jpg'],
  ['v241-14a-divine-status-popups', '13a-divine-status-popups.jpg'],
  ['v241-15-divine-status-badge', '14-divine-status-badge.jpg'],
  // 既有 combat-presentation p3 重拍（4 人袈裟护体「护盾 1 回合」飘字避让；全量输出目录中文件名 22-skill-jiasha-huti-<hash>.png）
  ['22-skill-jiasha-huti', '15-skill-jiasha-4party-popups.jpg'],
];

function parseArgs(argv) {
  const args = { from: '.tmp-qa-v241', quality: 86, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--from') args.from = argv[++i];
    else if (item === '--quality') args.quality = Number(argv[++i]);
    else if (item === '--dry-run') args.dryRun = true;
    else if (item === '--help' || item === '-h') {
      console.log('用法: node scripts/capture-v241-docs.mjs [--from .tmp-qa-v241] [--quality 86] [--dry-run]');
      process.exit(0);
    }
  }
  return args;
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && /\.png$/i.test(entry.name)) out.push(full);
  }
  return out;
}

function findSource(files, prefix) {
  const candidates = files.filter((file) => {
    const base = path.basename(file, path.extname(file));
    return base === prefix || base.startsWith(`${prefix}-`);
  });
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidates[0];
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const fromDir = path.resolve(ROOT, args.from);
  const files = walk(fromDir);
  const pairs = [];
  const missing = [];
  for (const [prefix, target] of SHOTS) {
    const source = findSource(files, prefix);
    if (!source) {
      missing.push(`${prefix} -> docs/combat-icons/${target}`);
      continue;
    }
    pairs.push({ source, target: path.join(ROOT, 'docs', 'combat-icons', target) });
  }
  console.log(`[capture-v241-docs] 扫描 ${fromDir}：PNG ${files.length} 张；匹配 ${pairs.length}/${SHOTS.length}`);
  if (pairs.length === 0) {
    console.error('没有匹配到任何 v241-* 截图；请先运行 `npx playwright test tests/e2e/combat-icons.spec.ts --output .tmp-qa-v241`。');
    process.exit(1);
  }
  if (args.dryRun) {
    for (const pair of pairs) console.log(`  ${path.relative(ROOT, pair.source)} -> ${path.relative(ROOT, pair.target)}`);
    if (missing.length > 0) console.log(`缺少：\n  ${missing.join('\n  ')}`);
    return;
  }
  for (const pair of pairs) fs.mkdirSync(path.dirname(pair.target), { recursive: true });
  const python = process.env.QA_PYTHON || 'python';
  const pyCode = [
    'import json, sys',
    'from PIL import Image',
    'pairs = json.loads(sys.argv[1])',
    'quality = int(sys.argv[2])',
    'for pair in pairs:',
    '    img = Image.open(pair["source"]).convert("RGB")',
    '    img.save(pair["target"], "JPEG", quality=quality, optimize=True)',
    '    print(f"{pair[\'target\']} | {img.width}x{img.height}")',
  ].join('\n');
  const result = spawnSync(python, ['-c', pyCode, JSON.stringify(pairs), String(args.quality)], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    console.error('[capture-v241-docs] Pillow 转码失败（需要 Python + Pillow；可用 QA_PYTHON 指定解释器）。');
    console.error(result.stderr || result.stdout);
    process.exit(result.status ?? 1);
  }
  process.stdout.write(result.stdout);
  if (missing.length > 0) {
    console.warn(`[capture-v241-docs] 有 ${missing.length} 张未匹配（可能对应用例未运行/失败）：\n  ${missing.join('\n  ')}`);
  }
  console.log(`[capture-v241-docs] 完成：${pairs.length} 张 JPG（quality ${args.quality}）写入 docs/combat-icons/。`);
}

main();
