import { defineConfig } from '@playwright/test';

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
    // 4173 被 lead 的 vite preview（旧构建产物）占用；E2E 改用 4174 自起 dev 服务（predev 重新发布题库，源码实时）。
    baseURL: 'http://127.0.0.1:4174',
    // 横屏 1280×720（v0.3.0 设计分辨率）；竖屏旋转提示用例会在测试内临时切换视口。
    viewport: { width: 1280, height: 720 },
    // 使用完整 Chromium（新 headless），不依赖单独下载的 headless shell；本地已安装浏览器时无需再下载。
    channel: 'chromium',
    actionTimeout: 12_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --port 4174 --strictPort',
    url: 'http://127.0.0.1:4174',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
