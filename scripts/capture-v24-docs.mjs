#!/usr/bin/env node
/**
 * V2.4 验收截图归档：把 E2E 自动截取的 1280×720 PNG 转成 JPG（quality 86）写入
 * `docs/treasure-codex/` 与 `docs/combat-quiz/`，供 `docs/25_V2.4宝物与题卷验收报告.md` 引用。
 *
 * 用法：
 *   node scripts/capture-v24-docs.mjs [--from .tmp-qa-results] [--quality 86] [--dry-run]
 *
 * - E2E 用 `saveScreenshot` / CDP 截图写入 Playwright 输出目录（文件名形如
 *   `v24-t1-codex-overview-<hash>.png`，以 `v24-` 开头的稳定前缀标识截图）；
 * - 本脚本递归扫描 `--from`，按前缀匹配 SHOTS 清单，转码为 JPG 并复制到 docs 目录；
 * - 使用 Pillow（Python）：优先环境变量 `QA_PYTHON`，否则 `python`；需已安装 Pillow；
 * - 不做任何 resize（保持 1280×720 原始尺寸），JPEG RGB quality 86 + optimize。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 稳定前缀 → [docs 子目录, 最终 JPG 名]（与 docs/25 引用一致）。 */
export const SHOTS = [
  // ---- docs/treasure-codex ----
  ['v24-t1-codex-overview', 'treasure-codex', '01-codex-overview.jpg'],
  ['v24-t1-codex-filter-legendary', 'treasure-codex', '02-codex-filter-legendary.jpg'],
  ['v24-t1-codex-detail-legacy', 'treasure-codex', '03-codex-detail-legacy.jpg'],
  ['v24-t2-training-empty', 'treasure-codex', '04-training-treasure-empty.jpg'],
  ['v24-t2-training-loaded', 'treasure-codex', '05-training-treasure-loaded.jpg'],
  ['v24-t2-slot-picker', 'treasure-codex', '06-slot-picker.jpg'],
  ['v24-t2-codex-loadout-3', 'treasure-codex', '07-codex-loadout-3.jpg'],
  ['v24-t2-codex-detail-owned', 'treasure-codex', '08-codex-detail-owned.jpg'],
  ['v24-t2-codex-reloaded', 'treasure-codex', '09-codex-reloaded.jpg'],
  ['v24-t4-result-treasure', 'treasure-codex', '10-result-treasure-heiying-qiang.jpg'],
  ['v24-t4-result-full-slots', 'treasure-codex', '11-result-treasure-full-slots.jpg'],
  ['v24-t4-result-no-anchor', 'treasure-codex', '12-result-no-anchor-no-card.jpg'],
  ['v24-t4-result-no-drop', 'treasure-codex', '12b-result-requeue-no-drop.jpg'],
  ['v24-t4-defeat-no-write', 'treasure-codex', '13-result-defeat-no-write.jpg'],
  ['v24-t5-result-legendary-hell', 'treasure-codex', '14-result-legendary-hell.jpg'],
  ['v24-t6-codex-reduced-motion', 'treasure-codex', '15-codex-reduced-motion.jpg'],
  ['v24-t7-training-legacy-loadout', 'treasure-codex', '16-legacy-training-loadout.jpg'],
  ['v24-t7-slot-picker-legacy', 'treasure-codex', '17-legacy-slot-picker.jpg'],
  ['v24-t6-no-assets-codex', 'treasure-codex', '18-no-assets-codex.jpg'],
  // ---- docs/combat-quiz ----
  ['v24-q1-action-question', 'combat-quiz', '01-action-question.jpg'],
  ['v24-q1-action-question-next-actor', 'combat-quiz', '02-action-question-next-actor.jpg'],
  ['v24-q2-defense-question', 'combat-quiz', '03-defense-question.jpg'],
  ['v24-q3-feedback-correct', 'combat-quiz', '04-feedback-correct.jpg'],
  ['v24-q3-feedback-wrong', 'combat-quiz', '05-feedback-wrong.jpg'],
  ['v24-q3-feedback-skip', 'combat-quiz', '06-feedback-skip.jpg'],
  ['v24-q4-long-stem', 'combat-quiz', '07-long-stem-Q1431.jpg'],
  ['v24-q4-long-option', 'combat-quiz', '08-long-option-Q0349.jpg'],
  ['v24-q5-victory-result', 'combat-quiz', '09-victory-result.jpg'],
  ['v24-t3-artifact-menu', 'combat-quiz', '10-artifact-menu.jpg'],
  ['v24-t3-artifact-question', 'combat-quiz', '11-artifact-question.jpg'],
  ['v24-t3-artifact-exhausted', 'combat-quiz', '12-artifact-exhausted.jpg'],
  ['v24-t3-artifact-burn', 'combat-quiz', '13-artifact-burn.jpg'],
  ['v24-t3-artifact-disabled', 'combat-quiz', '14-artifact-disabled.jpg'],
];

function parseArgs(argv) {
  const args = { from: '.tmp-qa-results', quality: 86, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--from') args.from = argv[++i];
    else if (item === '--quality') args.quality = Number(argv[++i]);
    else if (item === '--dry-run') args.dryRun = true;
    else if (item === '--help' || item === '-h') {
      console.log('用法: node scripts/capture-v24-docs.mjs [--from .tmp-qa-results] [--quality 86] [--dry-run]');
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
  // Playwright attach 文件名为 `<name>-<hash>.png`；CDP 截图为 `<name>.png`。
  const candidates = files.filter((file) => {
    const base = path.basename(file, path.extname(file));
    return base === prefix || base.startsWith(`${prefix}-`);
  });
  if (candidates.length === 0) return null;
  // 多个候选时取最近修改的（后一次运行覆盖前一次）。
  candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidates[0];
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const fromDir = path.resolve(ROOT, args.from);
  const files = walk(fromDir);
  const pairs = [];
  const missing = [];
  for (const [prefix, subdir, target] of SHOTS) {
    const source = findSource(files, prefix);
    if (!source) {
      missing.push(`${prefix} -> docs/${subdir}/${target}`);
      continue;
    }
    pairs.push({ source, target: path.join(ROOT, 'docs', subdir, target) });
  }
  console.log(`[capture-v24-docs] 扫描 ${fromDir}：PNG ${files.length} 张；匹配 ${pairs.length}/${SHOTS.length}`);
  if (pairs.length === 0) {
    console.error('没有匹配到任何 v24-* 截图；请先运行 E2E（--output .tmp-qa-results）或用 --from 指定输出目录。');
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
    console.error('[capture-v24-docs] Pillow 转码失败（需要 Python + Pillow；可用 QA_PYTHON 指定解释器）。');
    console.error(result.stderr || result.stdout);
    process.exit(result.status ?? 1);
  }
  process.stdout.write(result.stdout);
  if (missing.length > 0) {
    console.warn(`[capture-v24-docs] 有 ${missing.length} 张未匹配（可能对应用例未运行/失败）：\n  ${missing.join('\n  ')}`);
  }
  console.log(`[capture-v24-docs] 完成：${pairs.length} 张 JPG（quality ${args.quality}）写入 docs/treasure-codex 与 docs/combat-quiz。`);
}

main();
