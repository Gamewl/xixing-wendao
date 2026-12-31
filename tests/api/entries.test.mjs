/**
 * 入口脚本测试：server/index.mjs（正式入口：静态 dist + API，不暴露测试台，dist 缺失时 API 仍可启动）
 * 与 scripts/serve-device.mjs 的参数解析（真机服务完整启动/二维码写入在交付前用临时端口人工冒烟）。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseArgs as parseServerArgs } from '../../server/index.mjs';
import { parseArgs as parseDeviceArgs } from '../../scripts/serve-device.mjs';
import { DEFAULT_DB_PATH, DEFAULT_HOST, DEFAULT_PORT, DIST_DIR } from '../../server/paths.mjs';
import {
  getFreePort,
  loginUser,
  makeTempDir,
  putSave,
  registerUser,
  request,
  saveFromClears,
} from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INDEX_SCRIPT = path.join(ROOT, 'server', 'index.mjs');
const DEVICE_SCRIPT = path.join(ROOT, 'scripts', 'serve-device.mjs');
const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runHelp(script, args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 20000 });
}

describe('入口参数解析', () => {
  it('server/index.mjs：--port/--db/--host、= 形式、环境变量 PORT/XIXING_DB_PATH/XIXING_HOST、默认值', () => {
    expect(parseServerArgs([], {})).toEqual({ port: DEFAULT_PORT, dbPath: DEFAULT_DB_PATH, host: DEFAULT_HOST, help: false });
    expect(DEFAULT_PORT).toBe(8080);
    expect(DEFAULT_HOST).toBe('0.0.0.0');
    expect(DEFAULT_DB_PATH.endsWith(path.join('server-data', 'xixing.sqlite'))).toBe(true);

    expect(parseServerArgs(['--port', '9123', '--db', 'C:\\tmp\\x.sqlite', '--host', '127.0.0.1'], {})).toEqual({
      port: 9123,
      dbPath: 'C:\\tmp\\x.sqlite',
      host: '127.0.0.1',
      help: false,
    });
    expect(parseServerArgs(['--port=9201', '--db=relative.sqlite', '--host=127.0.0.1'], {})).toEqual({
      port: 9201,
      dbPath: 'relative.sqlite',
      host: '127.0.0.1',
      help: false,
    });
    expect(parseServerArgs([], { PORT: '9300', XIXING_DB_PATH: 'env.sqlite', XIXING_HOST: '127.0.0.1' })).toEqual({
      port: 9300,
      dbPath: 'env.sqlite',
      host: '127.0.0.1',
      help: false,
    });
    expect(parseServerArgs(['--help'], {})).toMatchObject({ help: true });
    expect(parseServerArgs(['-h'], {})).toMatchObject({ help: true });

    for (const bad of ['abc', '0', '70000', '1.5', '']) {
      expect(() => parseServerArgs(['--port', bad], {}), `--port ${bad}`).toThrow(/无效端口/);
    }
    expect(() => parseServerArgs(['--port'], {})).toThrow(/需要一个参数值/);
    expect(() => parseServerArgs(['--db'], {})).toThrow(/需要一个参数值/);
    expect(() => parseServerArgs(['--host'], {})).toThrow(/需要一个参数值/);
    expect(() => parseServerArgs(['--db='], {})).toThrow(/数据库路径不能为空/);
    expect(() => parseServerArgs(['--host='], {})).toThrow(/监听地址不能为空/);
  });

  it('scripts/serve-device.mjs：同一组参数与环境变量（默认 8080 / 0.0.0.0 / server-data/xixing.sqlite）', () => {
    expect(parseDeviceArgs([], {})).toEqual({ port: DEFAULT_PORT, dbPath: DEFAULT_DB_PATH, host: DEFAULT_HOST, help: false });
    expect(parseDeviceArgs(['--port', '8081', '--db', 'dev.sqlite', '--host', '127.0.0.1'], {})).toEqual({
      port: 8081,
      dbPath: 'dev.sqlite',
      host: '127.0.0.1',
      help: false,
    });
    expect(parseDeviceArgs(['--port=8082', '--db=dev2.sqlite', '--host=0.0.0.0'], {})).toEqual({
      port: 8082,
      dbPath: 'dev2.sqlite',
      host: '0.0.0.0',
      help: false,
    });
    expect(parseDeviceArgs([], { PORT: '8083', XIXING_DB_PATH: 'env-dev.sqlite', XIXING_HOST: '127.0.0.1' })).toEqual({
      port: 8083,
      dbPath: 'env-dev.sqlite',
      host: '127.0.0.1',
      help: false,
    });
    expect(() => parseDeviceArgs(['--port', '99999'], {})).toThrow(/无效端口/);
    expect(() => parseDeviceArgs(['--port'], {})).toThrow(/需要一个参数值/);
    expect(parseDeviceArgs(['--help'], {})).toMatchObject({ help: true });
  });

  it('--help 与无效端口：入口脚本直接退出且不启动服务、不建库', () => {
    const help = runHelp(INDEX_SCRIPT, ['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('用法');
    expect(help.stdout).toContain('--db');
    const bad = runHelp(INDEX_SCRIPT, ['--port', 'abc']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('[server] 无效端口');

    const devHelp = runHelp(DEVICE_SCRIPT, ['--help']);
    expect(devHelp.status).toBe(0);
    expect(devHelp.stdout).toContain('用法');
    expect(devHelp.stdout).toContain('--db');
    const devBad = runHelp(DEVICE_SCRIPT, ['--port', '0']);
    expect(devBad.status).toBe(1);
    expect(devBad.stderr).toContain('[device] 无效端口');
  });
});

describe('正式入口 server/index.mjs（子进程冒烟：随机端口 + 临时库）', () => {
  it('启动后静态 dist + 账号 API 可用、/test 不暴露、/health 字段正确；不占用 8080', async () => {
    const dir = makeTempDir('xixing-index-entry-');
    const dbPath = path.join(dir, 'entry.sqlite');
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const env = { ...process.env };
    delete env.PORT;
    delete env.XIXING_DB_PATH;
    delete env.XIXING_HOST;
    delete env.XIXING_COOKIE_SECURE;
    let child;
    let output = '';
    let errors = '';
    try {
      child = spawn(process.execPath, [INDEX_SCRIPT, '--port', String(port), '--db', dbPath, '--host', '127.0.0.1'], {
        cwd: ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (chunk) => {
        output += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        errors += chunk.toString('utf8');
      });

      // 等 /health 就绪（子进程退出则立刻失败）。
      let health = null;
      for (let attempt = 0; attempt < 150; attempt += 1) {
        if (child.exitCode !== null) break;
        try {
          const res = await fetch(`${baseUrl}/health`);
          if (res.ok) {
            health = await res.json();
            break;
          }
        } catch {
          // 尚未监听。
        }
        await sleep(100);
      }
      if (!health) throw new Error(`index.mjs 未就绪（exit=${child.exitCode}）\nstdout:\n${output}\nstderr:\n${errors}`);
      expect(health).toMatchObject({
        ok: true,
        app: 'xixing-wendao',
        mode: 'production',
        version: PACKAGE_VERSION,
        saveKey: 'xixing_wendao_save_v1',
        saveSchemaVersion: 3,
        accounts: true,
        userSchemaVersion: 1,
        port,
      });
      expect(health.localGameUrl).toBe(`http://127.0.0.1:${port}/`);
      // 绑定回环地址时如实公布本机 URL，不公布不可达的局域网 URL。
      expect(health.gameUrl).toBe(health.localGameUrl);
      expect(health.lanUrls).toEqual([]);
      expect(health).not.toHaveProperty('portalUrl');
      expect(health).not.toHaveProperty('portalLoadedAt');
      expect(health.staticReady).toBe(fs.existsSync(path.join(DIST_DIR, 'index.html')));

      // 静态资源：dist 存在 → 首页 200 HTML；否则 404 + 构建提示（API 仍启动）。
      const distReady = fs.existsSync(path.join(DIST_DIR, 'index.html'));
      const home = await request(baseUrl, '/');
      if (distReady) {
        expect(home.status).toBe(200);
        expect(home.headers.get('content-type')).toContain('text/html');
        expect(home.headers.get('cache-control')).toBe('no-store');
      } else {
        expect(home.status).toBe(404);
        expect(home.text).toContain('npm run build');
      }

      // 正式入口不暴露真机测试台（/test 走静态回退 404）。
      const testPage = await request(baseUrl, '/test');
      expect(testPage.status).toBe(404);
      expect(testPage.headers.get('content-type')).toContain('text/plain');

      // 账号/存档/榜单 API 正常。
      const reg = await registerUser(baseUrl, { nickname: '入口冒烟' });
      expect(reg.res.status).toBe(201);
      const saved = await putSave(baseUrl, reg.cookie, saveFromClears([[1, '基础', 5]], { exp: 30 }));
      expect(saved.status).toBe(200);
      expect(saved.json.revision).toBe(1);
      const overall = await request(baseUrl, '/api/rankings/overall', { cookie: reg.cookie });
      expect(overall.status).toBe(200);
      expect(overall.json.me).toMatchObject({ nickname: '入口冒烟', honor: 5, totalStars: 5, clearedCombos: 1, rank: 1, isSelf: true });
      const login = await loginUser(baseUrl, reg.username, reg.password);
      expect(login.res.status).toBe(200);
      expect(login.revision).toBe(1);

      // 启动日志包含服务器横幅与数据库路径，不泄露密码。
      expect(output).toContain('西行问道 · 服务端');
      expect(output).toContain(dbPath);
      expect(output).not.toContain(reg.password);
      expect(errors).not.toMatch(/Error|Exception/);
      expect(fs.existsSync(dbPath)).toBe(true);
    } finally {
      if (child && child.exitCode === null) {
        child.kill();
        const exited = await Promise.race([
          new Promise((resolve) => child.once('exit', () => resolve(true))),
          sleep(5000).then(() => false),
        ]);
        if (!exited) {
          try {
            child.kill('SIGKILL');
          } catch {
            // 忽略。
          }
        }
      }
      await sleep(150);
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // Windows 下偶发文件占用：临时目录清理失败不影响断言。
      }
    }
  }, 30000);

  it('真机服务参数解析后的默认 URL/健康检查字段由核心透传（healthExtras）', () => {
    // serve-device 传给 createApp 的 healthExtras 字段名与核心测试（httpSecurity.test.mjs）一致；
    // 此处静态断言脚本源码包含旧 /health 字段来源，防止回归时丢失字段。
    const source = fs.readFileSync(DEVICE_SCRIPT, 'utf8');
    for (const field of ['audioSettingsKey', 'builtAt', 'portalLoadedAt', 'portalBytes', 'portalPresetCount', 'portalChecklistCount', 'guide', 'gameUrl', 'portalUrl', 'localGameUrl', 'localPortalUrl', 'lanUrls']) {
      expect(source, field).toContain(field);
    }
    for (const route of ['/test', '/qr.png', '/qr-portal.png', 'serve-device']) {
      expect(source, route).toContain(route);
    }
    expect(source).toContain('createApp');
    expect(source).toContain("mode: 'device-test'");
    // 入口不自己再实现一份静态/API 服务（复用核心）。
    expect(source).not.toContain('http.createServer');
    expect(fs.existsSync(path.join(ROOT, 'server', 'index.mjs'))).toBe(true);
  });

  it('API 在无 dist 时仍可启动（createApp staticDir=null 的等价行为已由 httpSecurity 覆盖）', () => {
    // 该用例作为文档化说明：index.mjs 依据 dist/index.html 是否存在决定 staticDir（null → 仅 API）。
    const source = fs.readFileSync(INDEX_SCRIPT, 'utf8');
    expect(source).toContain('staticReady');
    expect(source).toContain('staticDir: distReady ? DIST_DIR : null');
    expect(source).toContain('createApp');
  });
});
