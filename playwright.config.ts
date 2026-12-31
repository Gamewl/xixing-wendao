import { defineConfig } from '@playwright/test';

// V2.1：E2E 使用独立前端端口、独立账号 API 端口与全新临时 SQLite，
// 不复用手工开发服务，也不接触 8080 的正式数据。
const E2E_API_PORT = 4195;
const E2E_WEB_PORT = 4196;
const E2E_API_ORIGIN = `http://127.0.0.1:${E2E_API_PORT}`;
const E2E_DB = `.tmp-e2e/playwright-${Date.now()}.sqlite`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${E2E_WEB_PORT}`,
    // 横屏 1280×720（v0.3.0 设计分辨率）；竖屏旋转提示用例会在测试内临时切换视口。
    viewport: { width: 1280, height: 720 },
    // 使用完整 Chromium（新 headless），不依赖单独下载的 headless shell；本地已安装浏览器时无需再下载。
    channel: 'chromium',
    actionTimeout: 12_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: `node server/index.mjs --port ${E2E_API_PORT} --host 127.0.0.1 --db ${E2E_DB}`,
      url: `${E2E_API_ORIGIN}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `npm run dev -- --port ${E2E_WEB_PORT} --strictPort`,
      url: `http://127.0.0.1:${E2E_WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { XIXING_API_ORIGIN: E2E_API_ORIGIN },
    },
  ],
});
