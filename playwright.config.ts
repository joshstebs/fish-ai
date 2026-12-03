import { defineConfig } from '@playwright/test';

// Reproducible dialog regressions at phone width. The suite drives the real
// app served by Vite; no backend or API key is required because every flow it
// touches is client-side (localStorage) and the API calls the app makes on load
// are allowed to fail, exactly as they do for a first-time visitor.
const PORT = 5173;
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE_URL,
    browserName: 'chromium',
    // The smallest phone width the app supports, and the size the dialog
    // regressions were reported at.
    viewport: { width: 360, height: 640 },
    hasTouch: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
