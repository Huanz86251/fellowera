import { defineConfig } from '@playwright/test';
import config from './playwright.config.mjs';

// Isolate compatibility reports from the recorded Chromium check.
export default defineConfig({
  ...config,
  outputDir: '../../.local/discovery-engines',
  reporter: 'line',
  projects: ['firefox', 'webkit'].map(browserName => ({
    name: browserName,
    use: { browserName, launchOptions: { executablePath: undefined } },
  })),
});
