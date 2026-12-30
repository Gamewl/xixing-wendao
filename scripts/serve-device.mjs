#!/usr/bin/env node
/**
 * 真机测试服务器 v0.3.0（仅测试环境使用，不进入正式构建）。
 *
 * 职责：
 *  - 把 dist/ 中的生产构建以 0.0.0.0 绑定到局域网，手机与电脑同 Wi-Fi 即可访问；
 *  - 提供 /test 真机测试台（v0.3.0 横屏回合制：6 个 v3 预设进度、v1/v2→v3 迁移预览、清档、
 *    音频设置状态、14 项真机验收清单、反馈模板）；
 *  - 提供 /qr.png、/qr-portal.png 二维码与 /health 健康检查；
 *  - 对文本资源做 gzip，全部资源 no-store 便于重建后真机立即刷新。
 *  - 测试台 HTML 在服务启动时读取一次；修改 scripts/device-portal.html 后需重启服务。
 *  - 存档 schema 以 config/project.config.json 为准（v0.3.0 为 key xixing_wendao_save_v1 / schemaVersion 3；
 *    旧 v1/v2 由游戏读取时经 v1→v2→v3 迁移链迁移，旧 10 分制评价 ÷2 折算为 1–5★）。
 *  - 音频三轨开关独立持久化于 localStorage `xixing_wendao_audio_settings_v1`，不属于存档；
 *    测试台「清档」只删存档 key，不清音频设置与清单勾选。
 *  - 测试台预设写入与存档读取口径见 docs/15_横屏回合制真机测试指南.md。
 *
 * 用法：
 *   npm run test:device              # 先 build，再启动（默认 8080）
 *   npm run serve:device             # 直接启动已有 dist
 *   npm run serve:device -- --port 8081
 *   PORT=8081 npm run serve:device
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PORTAL_FILE = path.join(__dirname, 'device-portal.html');
const QR_GAME_FILE = path.join(ROOT, 'docs', 'device-test-qr.png');
const QR_PORTAL_FILE = path.join(ROOT, 'docs', 'device-test-portal-qr.png');
const PROJECT_CONFIG_FILE = path.join(ROOT, 'config', 'project.config.json');
const PROJECT_CONFIG = fs.existsSync(PROJECT_CONFIG_FILE)
  ? JSON.parse(fs.readFileSync(PROJECT_CONFIG_FILE, 'utf8'))
  : {};
const SAVE_KEY = PROJECT_CONFIG.saveKey ?? 'xixing_wendao_save_v1';
const SAVE_SCHEMA_VERSION = PROJECT_CONFIG.saveSchemaVersion ?? 3;
const AUDIO_SETTINGS_KEY = 'xixing_wendao_audio_settings_v1';
const GUIDE_FILE = 'docs/15_横屏回合制真机测试指南.md';
const PORTAL_PRESET_COUNT = 6;
const PORTAL_CHECKLIST_COUNT = 14;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function parseArgs(argv) {
  let port = Number(process.env.PORT ?? 8080);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      port = Number(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`[device] 无效端口：${String(port)}（应为 1–65535）`);
    process.exit(1);
  }
  return { port };
}

function privateAddressScore(address) {
  if (address.startsWith('192.168.')) return 0;
  if (address.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
  if (address.startsWith('169.254.')) return 4;
  return 3;
}

function getLanAddresses() {
  const found = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      const family = typeof entry.family === 'string' ? entry.family : String(entry.family);
      if (family !== 'IPv4' && family !== '4') continue;
      if (entry.internal) continue;
      if (entry.address.startsWith('127.')) continue;
      found.push({ name, address: entry.address, score: privateAddressScore(entry.address) });
    }
  }
  found.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  return found;
}

function formatTime(date = new Date()) {
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

async function main() {
  const { port } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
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
  const primaryAddress = lanEntries[0]?.address ?? '127.0.0.1';
  const gameUrl = `http://${primaryAddress}:${port}/`;
  const portalUrl = `http://${primaryAddress}:${port}/test`;
  const localGameUrl = `http://127.0.0.1:${port}/`;
  const localPortalUrl = `http://127.0.0.1:${port}/test`;
  const lanUrls = lanEntries.map((entry) => ({ name: entry.name, address: entry.address, gameUrl: `http://${entry.address}:${port}/`, portalUrl: `http://${entry.address}:${port}/test` }));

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

  const buildTime = fs.statSync(path.join(DIST, 'index.html')).mtime;
  const packageJson = JSON.parse(await fs.promises.readFile(path.join(ROOT, 'package.json'), 'utf8'));

  const send = (req, res, status, headers, body, { compressible = false } = {}) => {
    const outgoing = { ...headers };
    let payload = body;
    if (compressible && body && req.headers['accept-encoding']?.includes('gzip')) {
      payload = zlib.gzipSync(body);
      outgoing['Content-Encoding'] = 'gzip';
      outgoing.Vary = 'Accept-Encoding';
    }
    outgoing['Content-Length'] = Buffer.byteLength(payload);
    outgoing['X-Content-Type-Options'] = 'nosniff';
    outgoing['Referrer-Policy'] = 'no-referrer';
    res.writeHead(status, outgoing);
    if (req.method === 'HEAD') res.end();
    else res.end(payload);
  };

  const logRequest = (req, status, pathname) => {
    if (pathname === '/health') return;
    const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    console.log(`[device ${formatTime()}] ${remote} ${req.method} ${pathname} -> ${status}`);
  };

  const server = http.createServer(async (req, res) => {
    let pathname = '/';
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      pathname = decodeURIComponent(url.pathname);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(req, res, 405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' }, 'Method Not Allowed');
        logRequest(req, 405, pathname);
        return;
      }

      if (pathname === '/health') {
        const payload = Buffer.from(
          JSON.stringify({
            ok: true,
            app: 'xixing-wendao',
            mode: 'device-test',
            version: packageJson.version,
            saveKey: SAVE_KEY,
            saveSchemaVersion: SAVE_SCHEMA_VERSION,
            audioSettingsKey: AUDIO_SETTINGS_KEY,
            port,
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
            node: process.version,
          }, null, 2),
        );
        send(req, res, 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, payload, { compressible: true });
        return;
      }

      if (pathname === '/test' || pathname === '/test/') {
        send(req, res, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, Buffer.from(portalHtml), { compressible: true });
        logRequest(req, 200, '/test');
        return;
      }

      if (pathname === '/qr.png') {
        send(req, res, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }, qrGame);
        logRequest(req, 200, pathname);
        return;
      }
      if (pathname === '/qr-portal.png') {
        send(req, res, 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }, qrPortal);
        logRequest(req, 200, pathname);
        return;
      }

      if (pathname === '/') pathname = '/index.html';
      const filePath = path.resolve(DIST, `.${pathname}`);
      if (filePath !== DIST && !filePath.startsWith(DIST + path.sep)) {
        send(req, res, 403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Forbidden');
        logRequest(req, 403, pathname);
        return;
      }
      let stat;
      try {
        stat = await fs.promises.stat(filePath);
      } catch {
        stat = null;
      }
      if (!stat || !stat.isFile()) {
        send(req, res, 404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, 'Not Found');
        logRequest(req, 404, pathname);
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const body = await fs.promises.readFile(filePath);
      const compressible = ['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.map'].includes(ext);
      send(req, res, 200, {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      }, body, { compressible });
      logRequest(req, 200, pathname === '/index.html' ? '/' : pathname);
    } catch (error) {
      console.error(`[device] 请求处理异常 ${req.method} ${pathname}:`, error);
      try {
        send(req, res, 500, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Internal Server Error');
      } catch {
        // 响应已发送时忽略。
      }
      logRequest(req, 500, pathname);
    }
  });

  server.on('error', (error) => {
    if (error?.code === 'EADDRINUSE') {
      console.error(`[device] 端口 ${port} 已被占用。请关闭占用程序，或改用：npm run serve:device -- --port ${port + 1}`);
    } else {
      console.error('[device] 服务器启动失败：', error);
    }
    process.exit(1);
  });

  server.listen(port, '0.0.0.0', () => {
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
      `  存档：              schemaVersion ${SAVE_SCHEMA_VERSION} · key ${SAVE_KEY}（旧 v1/v2 读取时自动迁移为 v3）`,
      `  音频设置：          独立 key ${AUDIO_SETTINGS_KEY}（主菜单「音」面板；不随清档清除）`,
      `  测试台：            ${PORTAL_PRESET_COUNT} 个 v3 预设 · ${PORTAL_CHECKLIST_COUNT} 项真机清单 · 启动时读取（修改后需重启）`,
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
  });

  const shutdown = () => {
    console.log('\n[device] 正在停止真机测试服务器…');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('[device] 启动失败：', error);
  process.exit(1);
});
