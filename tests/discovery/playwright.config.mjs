import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const baseURL = 'http://127.0.0.1:4264';

const sharedChecks = ['accessibility.spec.js', 'engine-colors.spec.js', 'engine-storage.spec.js', 'engine-xml.spec.js', 'engine-text.spec.js', 'touch.spec.js'];

export default defineConfig({
  testDir: '.',
  testMatch: sharedChecks,
  // Reuse the same touch regressions in the production suite and the fast push check.
  projects: [
    // The browser accessibility tree uses CDP. Text geometry is calibrated in Chromium.
    { name: 'discovery', testMatch: [...sharedChecks, 'announcements.spec.js', 'text-spacing.spec.js'] },
    { name: 'mobile', testDir: '../browser', testMatch: ['diagram.spec.js', 'pdf-attachments.spec.js'],
      grep: /@mobile-regression\b/u },
    { name: 'documents', testDir: '../browser', testMatch: ['tool-pages.spec.js', 'pdf-fixed-form.spec.js', 'pdf-edit.spec.js', 'pdf-direct-edit.spec.js'],
      grep: process.env.DISCOVERY_ALL_LOCALES === '1' ? /@document-(?:regression|localized)\b/u : /@document-regression\b/u },
  ],
  outputDir: '../../.local/discovery-browser',
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 25_000 },
  reporter: [['line'], ['junit', { outputFile: '../../.local/discovery-browser.xml' }]],
  use: {
    baseURL,
    browserName: 'chromium',
    launchOptions: { executablePath: process.env.STRATA_BROWSER || undefined },
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 860 },
  },
  webServer: {
    cwd: root,
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4264 --strictPort',
    url: baseURL,
    timeout: 60_000,
    reuseExistingServer: false,
    env: {
      STRATA_SITE_URL: 'https://fellowera.com/',
      STRATA_PUBLIC_RELEASE: '0',
      FELLOWERA_PUBLIC_ACCOUNT: '0',
      STRATA_LATEX_ACCOUNT_PREVIEW: '0',
    },
  },
});
