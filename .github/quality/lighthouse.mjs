// Test repeatable mobile page checks. Avoid timing budgets on shared runners.
import assert from 'node:assert/strict';
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';
import { parse } from 'parse5';
import { createServer } from 'vite';
import { toolHref } from '../../src/app/web-locales.js';

const required = [
  'meta-viewport', 'meta-description',
  'http-status-code', 'is-crawlable', 'charset', 'doctype',
];
const applicable = [
  'link-text', 'crawlable-anchors', 'hreflang', 'canonical', 'image-aspect-ratio',
  'geolocation-on-start', 'notification-on-start', 'errors-in-console',
];
const paths = [['/', 'en'], ['/latex/', 'en'], [toolHref('csv-to-excel', 'en'), 'en'], [toolHref('pdf-editor', 'ja'), 'ja']];

// Some pages are ineligible for Lighthouse's axe-based audits. Inspect the original head
// on every route, before any client-side code can change it.
async function checkHead(url, locale) {
  const response = await fetch(url, { redirect: 'error' });
  assert.equal(response.status, 200);
  const html = parse(await response.text()).childNodes.find(node => node.tagName === 'html');
  const head = html.childNodes.find(node => node.tagName === 'head');
  const attr = (node, key) => node.attrs.find(item => item.name === key)?.value;
  const titles = head.childNodes.filter(node => node.tagName === 'title');
  assert.equal(titles.length, 1, 'Missing or duplicate title');
  assert(titles[0].childNodes.some(node => node.value?.trim()), 'Empty title');
  assert.equal(attr(html, 'lang'), locale, url.pathname);
  const links = head.childNodes.filter(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical');
  assert.deepEqual(links.map(link => attr(link, 'href')), [new URL(url.pathname, 'https://fellowera.com/').href]);
}
const broken = '/fixture-noindex';
const server = await createServer({
  server: { host: '127.0.0.1', port: 4283, strictPort: true, hmr: false },
  plugins: [{
    name: 'intentional-audit-failure',
    configureServer(vite) {
      vite.middlewares.use(broken, (_req, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end('<!doctype html><meta name="robots" content="noindex"><h1>Example</h1>');
      });
    },
  }],
});

let chrome;
try {
  await server.listen();
  const origin = 'http://127.0.0.1:4283/';
  chrome = await launch({
    chromePath: process.env.CHROME_PATH,
    chromeFlags: ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  for (const [path, locale] of [[broken, 'en'], ...paths]) {
    const url = new URL(path, origin);
    assert.equal(url.origin, new URL(origin).origin);
    if (path === broken) await assert.rejects(checkHead(url, locale), /Missing or duplicate title/);
    else await checkHead(url, locale);
    const { lhr } = await lighthouse(url.href, {
      port: chrome.port, output: 'json', logLevel: 'error',
      onlyAudits: [...required, ...applicable], throttlingMethod: 'provided', maxWaitForLoad: 30000,
    });
    assert(!lhr.runtimeError, lhr.runtimeError?.message);
    assert.equal(lhr.finalDisplayedUrl, url.href);
    if (path === broken) {
      for (const name of ['is-crawlable', 'meta-description']) {
        assert.equal(lhr.audits[name].score, 0, 'Expected a failed ' + name + ' audit');
      }
      console.log('The mobile checks detected a missing title, missing description and noindex in a temporary page.');
      continue;
    }
    for (const name of [...required, ...applicable]) {
      const audit = lhr.audits[name];
      if (applicable.includes(name) && audit.scoreDisplayMode === 'notApplicable') continue;
      assert.equal(audit.score, 1, [path, name, audit.errorMessage ?? audit.explanation ??
        JSON.stringify(audit.details?.items?.slice(0, 3))].join(' '));
    }
    console.log('Mobile Lighthouse checks passed for ' + path);
  }
} finally {
  try { await chrome?.kill(); } finally { await server.close(); }
}
