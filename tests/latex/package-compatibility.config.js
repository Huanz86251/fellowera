import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import workbench from './playwright.config.js';

const root = new URL('../../', import.meta.url);
const proxyAddress = process.env.HTTPS_PROXY || process.env.https_proxy;
const gateway = proxyAddress && new URL(proxyAddress);
const proxy = gateway && {
  server: gateway.protocol + '//' + gateway.host,
  bypass: ['localhost', '127.0.0.1', process.env.NO_PROXY || process.env.no_proxy].filter(Boolean).join(','),
  ...(gateway.username && { username: decodeURIComponent(gateway.username) }),
  ...(gateway.password && { password: decodeURIComponent(gateway.password) }),
};
export default defineConfig({
  ...workbench,
  testMatch: 'package-compatibility.matrix.mjs',
  testIgnore: [],
  workers: 1,
  timeout: 120_000,
  outputDir: process.env.STRATA_BROWSER_ARTIFACTS || fileURLToPath(new URL('.local/latex-package-matrix', root)),
  use: { ...workbench.use, ...(proxy && { proxy }) },
  reporter: [
    ['line'],
    ['json', { outputFile: fileURLToPath(new URL('.local/latex-package-matrix.json', root)) }],
    ['junit', { outputFile: fileURLToPath(new URL('.local/latex-package-matrix.xml', root)) }],
  ],
  webServer: workbench.webServer.filter(({ url }) => url === workbench.use.baseURL),
});
