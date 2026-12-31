#!/usr/bin/env node
/**
 * 《西行问道》正式服务入口：静态 dist + 账号/云存档/全服榜 API（Node 24 内置模块，不依赖第三方包）。
 *
 * - 默认监听 0.0.0.0:8080；SQLite 默认 server-data/xixing.sqlite；
 * - 不暴露 /test 真机测试台，也不生成二维码（真机测试请用 scripts/serve-device.mjs）；
 * - dist 不存在时 API 仍能启动，静态请求返回 404 并提示先构建；/health 始终可用；
 * - 支持 --port / --db / --host（也可用环境变量 PORT / XIXING_DB_PATH / XIXING_HOST）。
 *
 * 用法：
 *   node server/index.mjs
 *   node server/index.mjs --port 8080 --db server-data/xixing.sqlite --host 0.0.0.0
 *   PORT=8090 XIXING_DB_PATH=D:\data\xixing.sqlite node server/index.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, DIST_DIR, DEFAULT_DB_PATH, DEFAULT_HOST, DEFAULT_PORT, DB_PATH_ENV } from './paths.mjs';
import { createApp } from './app.mjs';
import { buildLanUrls, formatTime, getLanAddresses } from './net.mjs';

const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const PROJECT_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'project.config.json'), 'utf8'));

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

const USAGE = `《西行问道》服务端

用法：
  node server/index.mjs [--port <1-65535>] [--db <SQLite 路径>] [--host <监听地址>]

默认值：
  --port  8080（或环境变量 PORT）
  --db    server-data/xixing.sqlite（或环境变量 XIXING_DB_PATH）
  --host  0.0.0.0（或环境变量 XIXING_HOST）

说明：静态资源来自 dist/；未构建时 API 仍可启动。真机测试台请使用 npm run serve:device。`;

function printBanner({ version, port, dbPath, distReady, urls, lanEntries, staticBuildTime, host, lanVisible }) {
  const lines = [
    '',
    `  西行问道 · 服务端 v${version} 已启动`,
    '  ─────────────────────────────────────────────────────────────',
    `  游戏地址（本机）：  http://127.0.0.1:${port}/`,
  ];
  if (lanVisible && lanEntries.length > 0) {
    lines.push(`  游戏地址（局域网）：${urls.gameUrl}`);
  } else if (!lanVisible) {
    lines.push(`  监听地址：          ${host}:${port}（仅该地址可访问；未公布局域网 URL）`);
  } else {
    lines.push('  游戏地址（局域网）：未发现局域网 IPv4 地址（仅本机可访问）');
  }
  lines.push(
    `  健康检查：          http://127.0.0.1:${port}/health`,
    '  账号 API：          /api/auth/register · /api/auth/login · /api/auth/session · /api/auth/logout',
    '                      /api/me · /api/me/password · /api/me/delete · /api/save',
    '                      /api/rankings/overall · /api/rankings/level',
    `  数据库：            ${dbPath}`,
    `  静态资源：          ${
      distReady
        ? `dist 已就绪${staticBuildTime ? `（构建时间 ${staticBuildTime.toLocaleString('zh-CN', { hour12: false })}）` : ''}`
        : '未找到 dist/index.html（当前仅 API 可用；请先执行 npm run build）'
    }`,
    `  存档：              schemaVersion ${PROJECT_CONFIG.saveSchemaVersion ?? 3} · key ${PROJECT_CONFIG.saveKey ?? 'xixing_wendao_save_v1'}`,
    '  按 Ctrl+C 停止服务器。',
    '',
  );
  console.log(lines.join('\n'));
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[server] ${error.message}`);
    process.exit(1);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const { port, dbPath, host } = args;
  const distIndex = path.join(DIST_DIR, 'index.html');
  const distReady = fs.existsSync(distIndex);
  const staticBuildTime = distReady ? fs.statSync(distIndex).mtime : null;
  const lanEntries = getLanAddresses();
  const urls = buildLanUrls(port, lanEntries);
  // 仅在监听全部网卡（0.0.0.0 / ::）时公布局域网 URL；绑定回环或指定地址时如实展示对应地址。
  const wildcardBind = host === '0.0.0.0' || host === '::';
  const loopbackBind = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const lanVisible = wildcardBind;
  const publishedGameUrl = wildcardBind
    ? urls.gameUrl
    : loopbackBind
      ? urls.localGameUrl
      : `http://${host}:${port}/`;

  let app;
  try {
    app = createApp({
      dbPath,
      staticDir: distReady ? DIST_DIR : null,
      mode: 'production',
      host,
      port,
      healthExtras: {
        builtAt: staticBuildTime ? staticBuildTime.toISOString() : null,
        staticReady: distReady,
        gameUrl: publishedGameUrl,
        localGameUrl: urls.localGameUrl,
        lanUrls: lanVisible ? urls.lanUrls : [],
      },
      logRequest: ({ method, pathname, status, remote }) => {
        if (pathname === '/health') return;
        console.log(`[server ${formatTime()}] ${remote} ${method} ${pathname} -> ${status}`);
      },
    });
  } catch (error) {
    console.error('[server] 初始化失败：', error?.message ?? error);
    process.exit(1);
  }

  try {
    await app.listen();
  } catch (error) {
    if (error?.code === 'EADDRINUSE') {
      console.error(`[server] 端口 ${port} 已被占用，请改用 --port 指定其它端口。`);
    } else {
      console.error('[server] 服务器启动失败：', error);
    }
    await app.close().catch(() => {});
    process.exit(1);
  }

  app.server.on('error', (error) => {
    console.error('[server] 服务器错误：', error);
  });

  printBanner({
    version: PACKAGE_JSON.version,
    port,
    dbPath: app.dbPath,
    distReady,
    urls,
    lanEntries,
    staticBuildTime,
    host,
    lanVisible,
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[server] 正在停止服务…');
    app
      .close()
      .then(() => process.exit(0))
      .catch((error) => {
        console.error('[server] 关闭时出错：', error);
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
    console.error('[server] 启动失败：', error);
    process.exit(1);
  });
}
