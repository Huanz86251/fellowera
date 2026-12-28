import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const localChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath = process.env.STRATA_BROWSER || (existsSync(localChrome) ? localChrome : undefined);
const base = process.env.STRATA_LATEX_TEST_URL || 'http://127.0.0.1:4191/';
const relayPort = process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192';
const browserArtifacts = resolve(root, process.env.STRATA_BROWSER_ARTIFACTS || '.local/latex-browser');
const publicRelease = process.env.STRATA_PUBLIC_RELEASE === '1';
const accountPreview = !publicRelease && process.env.STRATA_LATEX_ACCOUNT_PREVIEW === '1';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.js',
  testIgnore: [
    ...(publicRelease ? [] : ['**/public-release.spec.js']),
    ...(accountPreview ? [] : ['**/account-preview.spec.js', '**/account-devices.spec.js', '**/account-self-export.spec.js', '**/account-closure-preview.spec.js',
      '**/project-compilation-notify.spec.js', '**/account-delete-review.spec.js', '**/cloud-task-evidence.spec.js', '**/project-share-clarity.spec.js']),
  ],
  outputDir: browserArtifacts,
  workers: 1,
  timeout: 105_000,
  expect: { timeout: 15_000 },
  reporter: [['line'], ['junit', { outputFile: fileURLToPath(new URL('../../.local/latex-browser.xml', import.meta.url)) }]],
  use: {
    baseURL: base, browserName: 'chromium', launchOptions: { executablePath }, viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure', screenshot: 'only-on-failure',
  },
  webServer: [
    ...(process.env.STRATA_LATEX_TEST_URL ? [] : [{
      command: 'node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4191 --strictPort',
      url: base, cwd: root, reuseExistingServer: false, timeout: 20_000,
    }]),
    { command: 'node scripts/latex-relay.mjs', url: 'http://127.0.0.1:' + relayPort + '/healthz', cwd: root,
      env: {
        STRATA_LATEX_RELAY_PORT: relayPort,
        STRATA_LATEX_ORIGIN: new URL(base).origin + ', https://room-recipient.example',
        // Keep disconnected rooms longer than a normal test, without retaining
        // a full hour of unrelated fixtures against the 32-room relay limit.
        STRATA_LATEX_RELAY_IDLE_SECONDS: '120',
      },
      reuseExistingServer: false, timeout: 20_000 },
  ],
});
