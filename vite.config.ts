import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// 某些 Windows 环境系统 %TEMP% 权限受限，esbuild 清理临时文件时会 EACCES。
// 将 Vite/esbuild 的临时目录固定在项目内，保证 `npm run build` 可复现。
const localTemp = path.resolve(process.cwd(), '.vite-tmp');
fs.mkdirSync(localTemp, { recursive: true });
process.env.TEMP = localTemp;
process.env.TMP = localTemp;
process.env.TMPDIR = localTemp;
// 账号与排行榜 API 与游戏同源：开发服务器把 /api 代理到账号服务（默认本机 8080）。
const apiOrigin = process.env.XIXING_API_ORIGIN ?? 'http://127.0.0.1:8080';

export default defineConfig({
  base: './',
  // 像素素材目录：assets/ 内的文件（角色/场景/图标等）随构建输出到 dist 根目录，
  // 运行期经 config/asset_map.json 按需加载；缺失/损坏自动回退程序化占位。
  publicDir: 'assets',
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: apiOrigin,
        changeOrigin: false,
      },
    },
    watch: {
      // 测试产物/截图/临时目录不参与 HMR，避免 Windows 下 EBUSY 抖动。
      ignored: [
        '**/test-results/**',
        '**/playwright-report/**',
        '**/.tmp-*/**',
        '**/.tmp-*',
        '**/docs/screenshots/**',
        '**/.team/**',
        '**/.*/**',
      ],
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/api/**/*.test.mjs', 'tests/api/**/*.test.ts'],
    environment: 'node',
  },
});
