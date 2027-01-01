import { defineConfig } from '@playwright/test';
import config from './playwright.config.mjs';

// Isolate compatibility reports from the recorded Chromium check.
export default defineConfig({
  ...config,
  outputDir: '../../.local/discovery-engines',
  reporter: 'line',
  projects: ['firefox', 'webkit'].flatMap(browserName => {
    const use = { browserName, launchOptions: { executablePath: undefined } };
    return [
      { name: browserName, use },
      {
        name: browserName + '-input',
        testDir: '../browser',
        testMatch: ['diagram.spec.js', 'document.spec.js', 'spreadsheet.spec.js', 'workbook-preview.spec.js', 'pdf-embedded-images.spec.js', 'pdf-attachments.spec.js',
          'pdf-page-copy-discovery.spec.js', 'pdf-edit.spec.js'],
        grep: /@(?:input|file)-compat\b/u,
        use: { ...use, viewport: { width: 1440, height: 900 } },
      },
    ];
  }),
});
