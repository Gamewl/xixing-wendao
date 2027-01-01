#!/usr/bin/env node
/**
 * 生成《动作帧需求清单》（docs/21_动作帧需求清单.md + docs/21_动作帧清单.json）。
 *
 * 背景：V2.3.0 已接入 170 张外部静态特效图，但独立动作帧/序列帧素材尚未交付；
 * 当前动作由立绘关键帧 tween 驱动。本脚本只从现有表现配置推导「若交付动作帧，需要哪些序列 / 每序列建议帧数」，
 * 供豆包出图与后续帧播放接入使用；不生成/不伪造任何美术素材，也不改运行时行为。
 *
 * 用法：
 *   node scripts/build-action-frame-list.mjs          校验配置并写出 md + json
 *   node scripts/build-action-frame-list.mjs --check  只校验现有文件与配置推导一致（不写文件）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ANIMS = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/anims.json'), 'utf8'));
const PRES = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/combat_presentation.json'), 'utf8'));
const OUT_MD = path.join(ROOT, 'docs/21_动作帧需求清单.md');
const OUT_JSON = path.join(ROOT, 'docs/21_动作帧清单.json');

const PARTY_IDS = ['tang-sanzang', 'sun-wukong', 'bailongma', 'zhu-bajie', 'sha-wujing'];
const PARTY_ACTION_FRAMES = {
  attack1: 6, attack2: 6, attack3: 7, attack4: 8,
  defend: 4, cast: 6, hurt: 4, guard: 4, dodge: 4, victory: 6, down: 5, revive: 5,
};
const ENEMY_ACTION_FRAMES = {
  attack0: 6, attack1: 6, cast: 6, hurt: 4, guard: 4, dodge: 4, death: 6,
};
const IDLE_FRAMES = 6;
const SHARED_REACTION_FRAMES = { 'react-heal': 4, 'react-burn': 4 };
const PHASE_LABELS = { attack1: '普攻·连对1（直击）', attack2: '普攻·连对2（横扫）', attack3: '普攻·连对3（重击）', attack4: '普攻·连对4（高连击重击）' };

function fail(message) {
  console.error(`[失败] ${message}`);
  process.exit(1);
}

function framesOfMotion(motionId, suggested) {
  const m = ANIMS.motions?.[motionId];
  if (!m || !m.windup || !m.strike || !m.recover) fail(`anims.motions 缺少 ${motionId}`);
  return {
    motion: motionId,
    suggestedFrames: suggested,
    windupMs: m.windup.duration,
    strikeMs: m.strike.duration,
    recoverMs: m.recover.duration,
    afterimages: Number.isInteger(m.afterimages) ? m.afterimages : 0,
    hitFrameAtFrame: Math.max(1, Math.round(suggested * (m.windup.duration / (m.windup.duration + m.strike.duration + m.recover.duration)))),
  };
}

function build() {
  if (!ANIMS.motions || !ANIMS.actors?.party || !ANIMS.actors?.enemyArchetypes) fail('anims.json 结构不完整');
  const entries = [];
  // 我方 5 人：每人 12 个动作 motion（普攻 4 + 防御/施法/受击/格挡/闪避/胜利/倒地/复活 8）+ 待机
  for (const actorId of PARTY_IDS) {
    const actor = ANIMS.actors.party[actorId];
    if (!actor) fail(`anims.actors.party 缺少 ${actorId}`);
    for (const tier of [1, 2, 3, 4]) {
      const profile = actor.attacks?.[String(tier)];
      const key = `attack${tier}`;
      const info = framesOfMotion(profile?.motion, PARTY_ACTION_FRAMES[key]);
      entries.push({
        id: `${actorId}-${key}`, ownerId: actorId, ownerName: actor.name, group: 'party', action: key,
        actionLabel: PHASE_LABELS[key], phase: 'motion', ...info, suggestedPath: `assets/motions/${actorId}/${info.motion}.png`,
      });
    }
    for (const action of ['defend', 'cast', 'hurt', 'guard', 'dodge', 'victory', 'down', 'revive']) {
      const motionId = actor[action]?.motion;
      const info = framesOfMotion(motionId, PARTY_ACTION_FRAMES[action]);
      entries.push({
        id: `${actorId}-${action}`, ownerId: actorId, ownerName: actor.name, group: 'party', action,
        actionLabel: action, phase: 'motion', ...info, suggestedPath: `assets/motions/${actorId}/${info.motion}.png`,
      });
    }
    entries.push({
      id: `${actorId}-idle`, ownerId: actorId, ownerName: actor.name, group: 'party', action: 'idle', actionLabel: '待机循环',
      motion: null, suggestedFrames: IDLE_FRAMES, windupMs: null, strikeMs: null, recoverMs: null, afterimages: 0, hitFrameAtFrame: null,
      suggestedPath: `assets/motions/${actorId}/idle.png`,
    });
  }
  // 敌方 11 种族：2 个普攻变体 + 施法/受击/格挡/闪避/阵亡 + 待机
  for (const [archId, arch] of Object.entries(ANIMS.actors.enemyArchetypes)) {
    const variants = Array.isArray(arch.attacks) ? arch.attacks : [];
    if (variants.length === 0) fail(`anims.actors.enemyArchetypes.${archId}.attacks 为空`);
    for (let index = 0; index < Math.max(2, variants.length); index += 1) {
      const profile = variants[index] ?? variants[0];
      const key = `attack${index}`;
      const info = framesOfMotion(profile?.motion, ENEMY_ACTION_FRAMES[key] ?? 6);
      entries.push({
        id: `enemy-${archId}-${key}`, ownerId: `enemy-${archId}`, ownerName: arch.label, group: 'enemy', action: key,
        actionLabel: `普攻变体 v${index}`, phase: 'motion', ...info, suggestedPath: `assets/motions/enemy/${archId}/${info.motion}.png`,
      });
    }
    for (const action of ['cast', 'hurt', 'guard', 'dodge', 'death']) {
      const info = framesOfMotion(arch[action]?.motion, ENEMY_ACTION_FRAMES[action]);
      entries.push({
        id: `enemy-${archId}-${action}`, ownerId: `enemy-${archId}`, ownerName: arch.label, group: 'enemy', action,
        actionLabel: action, phase: 'motion', ...info, suggestedPath: `assets/motions/enemy/${archId}/${info.motion}.png`,
      });
    }
    entries.push({
      id: `enemy-${archId}-idle`, ownerId: `enemy-${archId}`, ownerName: arch.label, group: 'enemy', action: 'idle', actionLabel: '待机循环',
      motion: null, suggestedFrames: IDLE_FRAMES, windupMs: null, strikeMs: null, recoverMs: null, afterimages: 0, hitFrameAtFrame: null,
      suggestedPath: `assets/motions/enemy/${archId}/idle.png`,
    });
  }
  // 新增的反应短动作（与角色无关，可共用一套）
  for (const [motionId, frames] of Object.entries(SHARED_REACTION_FRAMES)) {
    const info = framesOfMotion(motionId, frames);
    entries.push({
      id: `shared-${motionId}`, ownerId: 'shared', ownerName: '通用反应动作', group: 'shared', action: motionId, actionLabel: motionId,
      phase: 'motion', ...info, suggestedPath: `assets/motions/shared/${motionId}.png`,
    });
  }
  const totals = {
    motionSequences: entries.filter((e) => e.action !== 'idle').length,
    idleSequences: entries.filter((e) => e.action === 'idle').length,
    suggestedFrames: entries.reduce((sum, e) => sum + e.suggestedFrames, 0),
    partySequences: entries.filter((e) => e.group === 'party' && e.action !== 'idle').length,
    partyIdle: entries.filter((e) => e.group === 'party' && e.action === 'idle').length,
    enemySequences: entries.filter((e) => e.group === 'enemy' && e.action !== 'idle').length,
    enemyIdle: entries.filter((e) => e.group === 'enemy' && e.action === 'idle').length,
    sharedSequences: entries.filter((e) => e.group === 'shared').length,
  };
  const bossEntrances = Object.entries(PRES.bosses ?? {}).map(([name, def]) => ({
    name,
    archetype: def.archetype,
    motion: def.motion ?? ANIMS.actors.enemyArchetypes?.[def.archetype]?.cast?.motion ?? null,
    optionalDedicatedFrames: 6,
    note: '当前复用种族 cast 动作 + 专属特效/音效/镜头；是否另出 12 套 Boss 专属入场帧由美术/产品决定（不计入最小需求）。',
  }));
  const existingReference = [
    '角色创建/角色/孙悟空/动作/孙悟空_待机01_234x227.png',
    '角色创建/角色/孙悟空/动作/孙悟空_待机02_234x227.png',
    '角色创建/角色/孙悟空/动作/孙悟空_行走01_234x227.png',
    '角色创建/角色/孙悟空/动作/孙悟空_攻击01_234x227.png',
    '角色创建/角色/孙悟空/动作/孙悟空_攻击02_234x227.png',
    '角色创建/角色/孙悟空/动作/孙悟空_攻击03_234x227.png',
    '角色创建/角色/孙悟空/动作/孙悟空_跳击01_234x227.png',
    '角色创建/角色/孙悟空/动作/孙悟空_防守01_234x227.png',
  ];
  return {
    version: 1,
    generatedFrom: ['config/anims.json', 'config/combat_presentation.json'],
    status: '需求清单；独立动作帧素材尚未交付，当前运行时仍使用立绘关键帧 tween',
    totals,
    spec: {
      format: '透明底 PNG 序列帧（单帧或横向图集均可，交付前确认一种；接入时优先按序列帧目录）',
      size: '与现有角色立绘比例一致（参考 234×227；不得裁切武器/脚底）',
      facing: '统一朝右（敌方由运行时水平镜像）',
      anchor: '底部中心（脚底基线）为锚点；帧间锚点固定，避免抖动',
      safeArea: '主体位于画布安全边距内，动作峰值不越界',
      fps: '8–12 fps；保持现有 windup/strike/recover 时长与命中帧（hitFrameAtFrame 为建议的 strike 起始帧）',
      background: '透明底，无阴影/地面/背景/文字/水印；风格与现有像素国风立绘一致',
      loops: 'idle 必须首尾可循环',
    },
    existingReference,
    entries,
    bossEntrances,
  };
}

function renderMarkdown(data) {
  const t = data.totals;
  const lines = [];
  lines.push('# 21 · 动作帧需求清单（独立动作序列帧）');
  lines.push('');
  lines.push('> 生成方式：`node scripts/build-action-frame-list.mjs`（从 `config/anims.json` / `config/combat_presentation.json` 推导；配套机器清单 [`21_动作帧清单.json`](21_动作帧清单.json)）。本文件是**需求/验收清单**，不是已交付素材清单。');
  lines.push('> 状态（2027-01-01，V2.3.0 定稿）：**独立动作帧尚未交付**；当前动作仍由 `CombatScene.playMotionBeat` 按 `anims.motions` 的 windup/strike/recover 驱动立绘关键帧 tween。已有外部产物只有 170 张静态特效图（见 [docs/20](20_打斗特效图需求清单.md)）与下方 8 张孙悟空单姿势参考图；二者均不能当作完整动作序列。');
  lines.push('');
  lines.push('## 1. 结论与范围');
  lines.push('');
  lines.push(`- 最小完整需求：**${t.motionSequences} 套动作序列 + ${t.idleSequences} 套待机循环**，按建议帧数约 **${t.suggestedFrames} 帧**。`);
  lines.push(`  - 我方 5 人：${t.partySequences} 套动作（每人 12：普攻 1–4 + 防御/施法/受击/格挡/闪避/胜利/倒地/复活）+ ${t.partyIdle} 套待机。`);
  lines.push(`  - 敌方 11 种族：${t.enemySequences} 套动作（每族 7：普攻变体 v0/v1 + 施法/受击/格挡/闪避/阵亡）+ ${t.enemyIdle} 套待机。`);
  lines.push(`  - 通用反应短动作：${t.sharedSequences} 套（\`react-heal\` / \`react-burn\`；与具体角色无关）。`);
  lines.push('- 不含在最小需求内：12 个 Boss 的独立入场动作序列（当前复用种族 `cast` motion + 专属入场特效/音效/镜头；见 §5，若另出按 6 帧/套估算）。');
  lines.push('- 不改变规则/数值/命中帧契约：动作帧接入后仍需保持现有 `hitFrame`、`duration`、连对段位、反应类型与降级行为不变。');
  lines.push('');
  lines.push('## 2. 现有素材盘点（为何仍缺动作帧）');
  lines.push('');
  lines.push('| 素材 | 现状 | 能否作为动作序列 |');
  lines.push('| --- | --- | --- |');
  lines.push('| `assets/fx/` 170 张 PNG | V2.3.0 已接入的外部**静态特效图**（P0–P3） | ❌ 是特效关键帧，不是角色动作帧 |');
  lines.push('| `角色创建/角色/孙悟空/动作/` 8 张 | 单姿势参考（待机 01/02、行走 01、攻击 01–03、跳击 01、防守 01），234×227；未被任何代码引用 | ❌ 不是连续帧序列，无法播放成动作 |');
  lines.push('| `assets/map/唐僧_孙悟空_猪八戒_沙僧_地图小人_32x32.png` | 4 条地图小人行走条（各 6 帧，192×32） | ❌ 地图层/尺寸风格不同，且无白龙马/敌人；未用于战斗 |');
  lines.push('| `anims.motions` 139 个 preset | tween 参数（windup/strike/recover 位移、倾斜、缩放、透明度；9 个带 afterimages 数量） | ❌ 是参数不是帧；但定义了本清单所需的动作 ID 与时长 |');
  lines.push('');
  lines.push('> 8 张孙悟空参考图（仅供风格/姿势参考，不计入交付量）：');
  for (const ref of data.existingReference) lines.push(`> - \`${ref}\``);
  lines.push('');
  lines.push('## 3. 统一素材规格');
  lines.push('');
  lines.push('| 项 | 要求 |');
  lines.push('| --- | --- |');
  for (const [key, value] of Object.entries(data.spec)) {
    const label = { format: '格式', size: '尺寸/比例', facing: '朝向', anchor: '锚点', safeArea: '安全区', fps: '帧率/时序', background: '背景/风格', loops: '循环' }[key] ?? key;
    lines.push(`| ${label} | ${value} |`);
  }
  lines.push('');
  lines.push('## 4. 交付与接入约定');
  lines.push('');
  lines.push('1. **目录/命名**：按 `suggestedPath`（`assets/motions/<ownerId>/<motionId>.png` 或同名目录 + 帧序号）交付；每个 `motionId` 对应一套序列；帧数/锚点/fps 写入接入配置（建议 `config/action_frames.json`，不改现有 `anims.motions` 的时间轴语义）。');
  lines.push('2. **缺素材回退**：任一序列缺失/加载失败/解码失败时自动回退到现有立绘关键帧 tween 与 `afterimages`，不得阻塞战斗或报页面级异常（与外部特效图同口径）。');
  lines.push('3. **按需加载**：与 `ensureFxAssets` 类似按当前 plan 实际用到的 motion 加载，不一次性预载全部动作帧；加载期间沿用 `presentationBusy` 与场景令牌，切换场景后旧回调不得影响新场景。');
  lines.push('4. **降级**：减弱动效与快速战斗保持现有裁剪（不播放逐帧动作/残影/环境动效）；低端机按配置可降帧率或直接回退 tween；`afterimages` 仍按 motion 配置与 profile 开关。');
  lines.push('5. **命中帧对齐**：`hitFrameAtFrame` 为建议的 strike 起始帧；实际播放必须保证命中帧（`plan.hitFrame`）与 `sync`/飘字/闪白同刻，且 `duration` 不短于原 tween 计划（或按统一 `durationScale` 缩放后同步）。');
  lines.push('6. **验收**：①素材清点与 `21_动作帧清单.json` 逐条一致（数量/命名/尺寸/透明底/无重复）；②逐套抽查关键帧与首尾循环；③实机（桌面 Chromium 1280×720）逐角色/种族截图与无素材回退 E2E；④真机观感/帧率另行验收（当前未测）。');
  lines.push('');
  lines.push('## 5. Boss 入场（可选扩展，不计入最小需求）');
  lines.push('');
  lines.push(`| Boss | 种族模板 | 当前复用 motion | 建议专属入场帧（可选） | 说明 |`);
  lines.push('| --- | --- | --- | --- | --- |');
  for (const boss of data.bossEntrances) {
    lines.push(`| ${boss.name} | ${boss.archetype} | \`${boss.motion}\` | ${boss.optionalDedicatedFrames} | ${boss.note} |`);
  }
  lines.push('');
  lines.push('## 6. 逐条动作帧清单');
  lines.push('');
  lines.push(`> 共 ${data.entries.length} 行（${t.motionSequences} 动作 + ${t.idleSequences} 待机）。机器可读版本见 [\`21_动作帧清单.json\`](21_动作帧清单.json)。`);
  lines.push('');
  lines.push('| # | id | 归属 | 分组 | 动作 | motion | 建议帧数 | windup / strike / recover (ms) | 命中帧建议帧 | afterimages | 建议路径 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  data.entries.forEach((entry, index) => {
    const phases = entry.windupMs === null ? '—' : `${entry.windupMs} / ${entry.strikeMs} / ${entry.recoverMs}`;
    lines.push(`| ${index + 1} | \`${entry.id}\` | ${entry.ownerName} | ${entry.group} | ${entry.actionLabel} | ${entry.motion ? `\`${entry.motion}\`` : '—（循环）'} | ${entry.suggestedFrames} | ${phases} | ${entry.hitFrameAtFrame ?? '—'} | ${entry.afterimages} | \`${entry.suggestedPath}\` |`);
  });
  lines.push('');
  return `${lines.join('\n')}\n`;
}

const checkOnly = process.argv.includes('--check');
const data = build();
const markdown = renderMarkdown(data);
const json = `${JSON.stringify(data, null, 2)}\n`;
if (checkOnly) {
  if (!fs.existsSync(OUT_MD) || !fs.existsSync(OUT_JSON)) fail('动作帧清单文件不存在，请先运行 node scripts/build-action-frame-list.mjs');
  if (fs.readFileSync(OUT_MD, 'utf8') !== markdown) fail('docs/21_动作帧需求清单.md 与配置推导不一致，请重新生成');
  if (fs.readFileSync(OUT_JSON, 'utf8') !== json) fail('docs/21_动作帧清单.json 与配置推导不一致，请重新生成');
  console.log(`[通过] 动作帧需求清单一致：${data.totals.motionSequences} 动作 + ${data.totals.idleSequences} 待机，建议 ${data.totals.suggestedFrames} 帧（需求清单，素材尚未交付）。`);
} else {
  fs.writeFileSync(OUT_MD, markdown, 'utf8');
  fs.writeFileSync(OUT_JSON, json, 'utf8');
  console.log(`[完成] 已生成 docs/21_动作帧需求清单.md（${data.entries.length} 行）与 docs/21_动作帧清单.json`);
  console.log(`  - 动作序列 ${data.totals.motionSequences} + 待机 ${data.totals.idleSequences}；建议帧数 ${data.totals.suggestedFrames}`);
  console.log('  - 独立动作帧素材尚未交付；运行时仍为立绘关键帧 tween');
}
