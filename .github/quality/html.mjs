import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { parse } from 'parse5';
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
  './latex/', './privacy/', './support/', './terms/', './latex-mcp/',
]);
// Validate chapter links against rendered destinations. A valid HTML link
// can still send someone to the start of a page with a missing section.
const manuals = new Set(['/support/', '/privacy/', '/terms/', '/latex-mcp/']);
const interactive = new Set(['/#temporary-copies', '/yaml-json-en.html#yaml-to-json', '/yaml-json-en.html#json-to-yaml']);
const origin = 'https://fellowera.com';

function collect(pages, path, html) {
  const url = new URL(path, origin);
  const ids = new Set();
  const links = new Set();
  function walk(node) {
    for (const { name, value } of node.attrs ?? []) {
      if (name === 'id') ids.add(value);
      if (name !== 'href' || node.tagName !== 'a' || !value.includes('#')) continue;
      const target = new URL(value, url);
      if (target.origin === origin && target.hash) links.add(target.pathname + target.hash);
    }
    for (const child of node.childNodes ?? []) walk(child);
  }
  walk(parse(html));
  pages.set(url.pathname, { ids, links });
}

function brokenLinks(pages) {
  const errors = [];
  for (const [path, { links }] of pages) {
    if (!manuals.has(path)) continue;
    for (const href of links) {
      const url = new URL(href, origin);
      if (interactive.has(href) && pages.has(url.pathname)) continue;
      const id = decodeURIComponent(url.hash.slice(1));
      if (!pages.get(url.pathname)?.ids.has(id)) errors.push(path + ' → ' + href);
    }
  }
  return errors;
}

const control = new Map();
collect(control, '/support/', '<a href="../terms/#caf%C3%A9">Read</a><a href="../terms/#missing">Missing</a>');
collect(control, '/terms/', '<section id="café"></section>');
assert.deepEqual(brokenLinks(control), ['/support/ → /terms/#missing']);
const rendered = new Map();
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
    const html = await response.text();
    await validate(path, html);
    collect(rendered, path, html);
  }
  assert.deepEqual(brokenLinks(rendered), [], 'Guide links must reach a real section');
  console.log('Checked ' + sources.length + ' sources and ' + paths.size + ' rendered pages, ' + count + ' HTML issues.');
  if (count > 0) process.exitCode = 1;
} finally {
  await server.close();
}
