#!/usr/bin/env node
/**
 * 真机测试服务器（仅测试环境使用，不进入正式构建）。
 *
 * 职责：
 *  - 把 dist/ 中的生产构建以 0.0.0.0 绑定到局域网，手机与电脑同 Wi-Fi 即可访问；
 *  - 提供 /test 真机测试台（V2.4 横屏回合制：v4 预设进度与 v3 旧档预设、清档、音频设置状态、真机验收清单、反馈模板）；
 *  - 提供 /qr.png、/qr-portal.png 二维码与 /health 健康检查（保留原有全部 /health 字段）；
 *  - 对文本资源做 gzip，全部资源 no-store 便于重建后真机立即刷新；
 *  - 与正式服务（server/index.mjs）共用同一套账号 / 云存档 / 全服榜 API 与 SQLite 数据库：
 *    /api/auth/*、/api/me/*、/api/save、/api/rankings/overall、/api/rankings/level；
 *    默认数据库 server-data/xixing.sqlite（可用 --db 或环境变量 XIXING_DB_PATH 覆盖）。
 *  - 测试台 HTML 在服务启动时读取一次；修改 scripts/device-portal.html 后需重启服务。
 *  - 存档 schema 以 config/project.config.json 为准（key xixing_wendao_save_v1 / schemaVersion 4；
 *    旧 v1/v2/v3 由游戏读取时经 v1→v2→v3→v4 迁移链迁移，保留进度并迁移旧 9 件宝物 + 默认前 3 件携带；
 *    旧 10 分制评价 ÷2 折算为 1–5★）。
 *  - 音频三轨开关独立持久化于 localStorage `xixing_wendao_audio_settings_v1`，不属于存档；
 *    测试台「清档」只删存档 key，不清音频设置与清单勾选。
 *  - 测试台预设写入与存档读取口径见 docs/15_横屏回合制真机测试指南.md。
 *
 * 用法：
 *   npm run test:device              # 先 build，再启动（默认 8080）
 *   npm run serve:device             # 直接启动已有 dist
 *   npm run serve:device -- --port 8081
 *   npm run serve:device -- --port 8081 --db E:\tmp\xixing-dev.sqlite
 *   PORT=8081 XIXING_DB_PATH=.tmp/dev.sqlite npm run serve:device
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import QRCode from 'qrcode';
import { ROOT, DIST_DIR, DEFAULT_DB_PATH, DEFAULT_HOST, DEFAULT_PORT, DB_PATH_ENV } from '../server/paths.mjs';
import { createApp } from '../server/app.mjs';
import { buildLanUrls, formatTime, getLanAddresses } from '../server/net.mjs';

const PORTAL_FILE = path.join(ROOT, 'scripts', 'device-portal.html');
const QR_GAME_FILE = path.join(ROOT, 'docs', 'device-test-qr.png');
const QR_PORTAL_FILE = path.join(ROOT, 'docs', 'device-test-portal-qr.png');
const PROJECT_CONFIG_FILE = path.join(ROOT, 'config', 'project.config.json');
const PROJECT_CONFIG = fs.existsSync(PROJECT_CONFIG_FILE)
  ? JSON.parse(fs.readFileSync(PROJECT_CONFIG_FILE, 'utf8'))
  : {};
const SAVE_KEY = PROJECT_CONFIG.saveKey ?? 'xixing_wendao_save_v1';
const SAVE_SCHEMA_VERSION = PROJECT_CONFIG.saveSchemaVersion ?? 4;
const AUDIO_SETTINGS_KEY = 'xixing_wendao_audio_settings_v1';
const GUIDE_FILE = 'docs/15_横屏回合制真机测试指南.md';
const PORTAL_PRESET_COUNT = 8;
const PORTAL_CHECKLIST_COUNT = 22;

const USAGE = `真机测试服务器

用法：
  node scripts/serve-device.mjs [--port <1-65535>] [--db <SQLite 路径>] [--host <监听地址>]

默认值：
  --port  8080（或环境变量 PORT）
  --db    server-data/xixing.sqlite（或环境变量 XIXING_DB_PATH）
  --host  0.0.0.0（或环境变量 XIXING_HOST）

测试台：/test · 二维码：/qr.png、/qr-portal.png · 健康检查：/health · 账号/榜单 API：/api/*`;

/**
 * 解析命令行参数。
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ port: number, dbPath: string, host: string, help: boolean }}
 */
export function parseArgs(argv, env = process.env) {
  let port = Number(env.PORT ?? DEFAULT_PORT);
  let dbPath = env[DB_PATH_ENV] || DEFAULT_DB_PATH;
  let host = env.XIXING_HOST || DEFAULT_HOST;
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' || arg === '--db' || arg === '--host') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 需要一个参数值`);
      if (arg === '--port') port = Number(value);
      else if (arg === '--db') dbPath = value;
      else host = value;
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
    } else if (arg.startsWith('--db=')) {
      dbPath = arg.slice('--db='.length);
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`无效端口：${String(port)}（应为 1–65535）`);
  }
  if (!dbPath) throw new Error('数据库路径不能为空');
  if (!host) throw new Error('监听地址不能为空');
  return { port, dbPath, host, help };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[device] ${error.message}`);
    process.exit(1);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const { port, dbPath, host } = args;
  const distIndex = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(distIndex)) {
    console.error('[device] 未找到 dist/index.html，请先执行 `npm run build`，或直接运行 `npm run test:device`。');
    process.exit(1);
  }
  if (!fs.existsSync(PORTAL_FILE)) {
    console.error(`[device] 缺少测试台页面：${PORTAL_FILE}`);
    process.exit(1);
  }
  const portalHtml = await fs.promises.readFile(PORTAL_FILE, 'utf8');
  const portalLoadedAt = new Date();
  const portalBytes = Buffer.byteLength(portalHtml, 'utf8');

  const lanEntries = getLanAddresses();
  const urls = buildLanUrls(port, lanEntries);
  const { primaryAddress, gameUrl, portalUrl, localGameUrl, localPortalUrl, lanUrls } = urls;

  // 生成两张二维码：游戏直达 + 真机测试台；同时保存到 docs/ 便于直接查看/分享。
  const qrOptions = {
    type: 'png',
    width: 480,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: { dark: '#0b1d30', light: '#f8f4e8' },
  };
  const qrGame = await QRCode.toBuffer(gameUrl, qrOptions);
  const qrPortal = await QRCode.toBuffer(portalUrl, qrOptions);
  fs.mkdirSync(path.dirname(QR_GAME_FILE), { recursive: true });
  fs.writeFileSync(QR_GAME_FILE, qrGame);
  fs.writeFileSync(QR_PORTAL_FILE, qrPortal);
  let terminalQr = '';
  try {
    terminalQr = await QRCode.toString(portalUrl, { type: 'terminal', small: true });
  } catch {
    terminalQr = '';
  }

  const buildTime = fs.statSync(distIndex).mtime;
  const packageJson = JSON.parse(await fs.promises.readFile(path.join(ROOT, 'package.json'), 'utf8'));

  let app;
  try {
    app = createApp({
      dbPath,
      staticDir: DIST_DIR,
      mode: 'device-test',
      host,
      port,
      portal: { html: portalHtml, qrGame, qrPortal },
      healthExtras: {
        audioSettingsKey: AUDIO_SETTINGS_KEY,
        builtAt: buildTime.toISOString(),
        portalLoadedAt: portalLoadedAt.toISOString(),
        portalBytes,
        portalPresetCount: PORTAL_PRESET_COUNT,
        portalChecklistCount: PORTAL_CHECKLIST_COUNT,
        guide: GUIDE_FILE,
        gameUrl,
        portalUrl,
        localGameUrl,
        localPortalUrl,
        lanUrls,
      },
      logRequest: ({ method, pathname, status, remote }) => {
        if (pathname === '/health') return;
        console.log(`[device ${formatTime()}] ${remote} ${method} ${pathname} -> ${status}`);
      },
    });
  } catch (error) {
    console.error('[device] 启动失败：', error);
    process.exit(1);
  }

  try {
    await app.listen();
  } catch (error) {
    if (error?.code === 'EADDRINUSE') {
      console.error(`[device] 端口 ${port} 已被占用。请关闭占用程序，或改用：npm run serve:device -- --port ${port + 1}`);
    } else {
      console.error('[device] 服务器启动失败：', error);
    }
    await app.close().catch(() => {});
    process.exit(1);
  }

  app.server.on('error', (error) => {
    console.error('[device] 服务器错误：', error);
  });

  const lines = [
    '',
    `  西行问道 · 真机测试环境 v${packageJson.version} 已启动（仅测试用，不进入正式构建）`,
    '  ─────────────────────────────────────────────────────────────',
    `  游戏直达（电脑）：  ${localGameUrl}`,
    `  真机测试台（电脑）：${localPortalUrl}`,
    `  游戏直达（手机）：  ${gameUrl}`,
    `  真机测试台（手机）：${portalUrl}`,
    `  健康检查：          http://127.0.0.1:${port}/health`,
    `  构建时间：          ${buildTime.toLocaleString('zh-CN', { hour12: false })}  ·  Node ${process.version}`,
    `  存档：              schemaVersion ${SAVE_SCHEMA_VERSION} · key ${SAVE_KEY}（旧 v1/v2/v3 读取时自动迁移为 v4）`,
    `  音频设置：          独立 key ${AUDIO_SETTINGS_KEY}（主菜单「音」面板；不随清档清除）`,
    `  测试台：            ${PORTAL_PRESET_COUNT} 个预设（2 个 v4 + 6 个 v3 旧档）· ${PORTAL_CHECKLIST_COUNT} 项真机清单 · 启动时读取（修改后需重启）`,
    `  账号与云存档：      已启用（SQLite：${app.dbPath}）`,
    '  账号 API：          /api/auth/register · /api/auth/login · /api/auth/session · /api/auth/logout',
    '                      /api/me · /api/me/password · /api/me/delete · /api/save',
    '  西行榜：            总榜 /api/rankings/overall · 单关榜 /api/rankings/level',
    '  运维命令：          node scripts/account-admin.mjs list | reset-password <用户名> | delete <用户名> --yes',
    `  手机要求：与电脑连接同一 Wi-Fi（当前网段 ${primaryAddress.split('.').slice(0, 3).join('.')}.x）`,
    `  若手机打不开：确认同 Wi-Fi / 未开 AP 隔离；或查看 ${GUIDE_FILE} 的排查步骤。`,
    `  二维码已保存：      docs/device-test-qr.png（游戏） / docs/device-test-portal-qr.png（测试台）`,
    `  指南：              ${GUIDE_FILE}（v0.2 历史见 docs/10_第二阶段真机测试指南.md）`,
    '  按 Ctrl+C 停止服务器。',
    '',
  ];
  console.log(lines.join('\n'));
  if (lanEntries.length === 0) {
    console.log('  [提示] 未发现局域网 IPv4 地址，手机可能无法访问；请检查 Wi-Fi 连接。');
  }
  if (terminalQr) {
    console.log('  手机扫码打开真机测试台：');
    console.log(terminalQr);
  }
  console.log('  ─────────────────────────────────────────────────────────────');
  console.log('');

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[device] 正在停止真机测试服务器…');
    app
      .close()
      .then(() => process.exit(0))
      .catch((error) => {
        console.error('[device] 关闭时出错：', error);
        process.exit(0);
      });
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main().catch((error) => {
    console.error('[device] 启动失败：', error);
    process.exit(1);
  });
}
