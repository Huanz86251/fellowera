import config from './playwright.config.js';

export default {
  ...config,
  outputDir: process.env.STRATA_BROWSER_ARTIFACTS || '.local/browser-webkit',
  reporter: [['line'], ['junit', { outputFile: '.local/browser-webkit.xml' }]],
  use: { ...config.use, browserName: 'webkit', launchOptions: {} },
};
