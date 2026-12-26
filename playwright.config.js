import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const localChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath = process.env.STRATA_BROWSER || (existsSync(localChrome) ? localChrome : undefined);
const baseURL = process.env.STRATA_TEST_URL || 'http://127.0.0.1:4174';
const configuredWorkers = Number(process.env.STRATA_BROWSER_WORKERS);
const workers = Number.isSafeInteger(configuredWorkers) && configuredWorkers > 0 ? configuredWorkers : 1;
const configuredRetries = Number(process.env.STRATA_BROWSER_RETRIES);
const retries = Number.isSafeInteger(configuredRetries) && configuredRetries > 0 ? configuredRetries : 0;

export default defineConfig({
  testDir: './tests/browser',
  outputDir: process.env.STRATA_BROWSER_ARTIFACTS || '.local/browser',
  fullyParallel: false,
  workers,
  retries,
  timeout: 35_000,
  reporter: [['line'], ['junit', { outputFile: '.local/browser.xml' }]],
  use: {
    baseURL, browserName: 'chromium', launchOptions: { executablePath },
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: process.env.STRATA_TEST_URL ? undefined : {
    command: 'node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4174 --strictPort',
    url: baseURL, reuseExistingServer: true, timeout: 20_000,
  },
});
