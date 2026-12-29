import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { HtmlValidate } from 'html-validate';
import { toolHref, webLocales } from '../../src/app/web-locales.js';
import { toolPages } from '../../src/app/tool-pages.js';

const validator = new HtmlValidate({
  rules: {
    'close-order': 'error',
    'element-permitted-content': 'error',
    'element-permitted-parent': 'error',
    'element-permitted-occurrences': 'error',
    'element-required-attributes': 'error',
    'element-required-content': 'error',
    'no-dup-id': 'error',
    'no-dup-attr': 'error',
    'no-implicit-close': 'error',
    'no-missing-references': 'error',
    'void-content': 'error',
    'input-missing-label': 'error',
    'wcag/h37': 'error',
  },
});

const paths = new Set([
  ...webLocales.map(({ id }) => toolHref(null, id)),
  ...Object.keys(toolPages).map(tool => toolHref(tool, 'en')),
  './latex/', './privacy/', './support/', './terms/',
]);
let count = 0;
async function validate(path, html) {
  const report = await validator.validateString(html);
  for (const result of report.results) for (const finding of result.messages) {
    console.error(path, finding.line, finding.ruleId, finding.selector, finding.message);
    count++;
  }
}

// Vite inserts the root metadata and renders the localised tools. Check that
// output as well as the HTML snippets and compatibility reports in the repo.
const sources = execFileSync('git', ['ls-files', '-z', '--', '*.html'], { encoding: 'utf8' })
  .split('\0').filter(file => file && file !== 'index.html');
for (const file of sources) await validate(file, await readFile(file, 'utf8'));

const server = await createServer({
  server: { host: '127.0.0.1', port: 4268, strictPort: true, hmr: false, preTransformRequests: false },
  // Only HTML is fetched. On a cold cache the background dependency build
  // can still be running when the checker closes Vite. Both the site and
  // the React plugin add explicit entries, so noDiscovery alone is insufficient.
  plugins: [{
    name: 'html-only-validation',
    enforce: 'post',
    config(config) {
      config.optimizeDeps = { noDiscovery: true, include: [] };
    },
  }],
});
try {
  assert.ok(!server.environments.client.depsOptimizer, 'HTML-only validation must not launch a dependency build');
  await server.listen();
  for (const path of paths) {
    const response = await fetch(new URL(path, 'http://127.0.0.1:4268/'), { redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) {
      throw new Error(path + ' returned ' + response.status + ' instead of an HTML page');
    }
    await validate(path, await response.text());
  }
  console.log('Checked ' + sources.length + ' sources and ' + paths.size + ' rendered pages, ' + count + ' HTML issues.');
  if (count > 0) process.exitCode = 1;
} finally {
  await server.close();
}
