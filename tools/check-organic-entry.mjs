// Read-only public release check. Run with Node 24.5+ from a network that can reach all three hosts.
// Pass --sitemaps to check only robots.txt, the sitemap index, the full sitemap and each listed group.
import { Agent, get } from 'node:https';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

const site = 'https://fellowera.com';
const agent = new Agent({ proxyEnv: process.env, maxSockets: 4 });
const headers = { 'Accept-Encoding': 'br, gzip', 'User-Agent': 'FellowEra-Release-Check/1.0' };
const pages = ['/compress-pdf-ja.html', '/', '/latex/', '/csv-to-excel-id.html', '/json-formatter-en.html', '/privacy/', '/learn/latex/'];
// A generic request may miss scripts added only to HTML navigations.
const navigationHeaders = { ...headers, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };
const assets = { js: new Set(), css: new Set() };
const entries = new Set();
const types = { html: /^text\/html\b/i, js: /^(?:application|text)\/javascript\b/i, css: /^text\/css\b/i };
const rows = [];
let intermediary = false;

async function request(url, inspect, requestHeaders = headers) {
  const row = { url, status: null };
  rows.push(row);
  try {
    // Keep the actual wire bytes and the first redirect, both hidden by a normal fetch.
    const response = await new Promise((resolve, reject) => {
      get(url, { agent, headers: requestHeaders, signal: AbortSignal.timeout(15000) }, resolve).once('error', reject);
    });
    row.status = response.statusCode;
    const fields = response.headers;
    if (fields.via || fields.server === 'envoy') intermediary = true;
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    return inspect(row, fields, Buffer.concat(chunks));
  } catch (error) {
    // A CONNECT failure describes the proxy, not the public host. Never log a proxy URL.
    const tunnel = /Failed to establish tunnel.*HTTP\/\S+ (\d+)/i.exec(error.message);
    if (tunnel) intermediary = true;
    row.error = tunnel ? 'Proxy CONNECT failed with HTTP ' + tunnel[1] : error.code ?? error.name;
  }
}

function decodeBody(row, fields, bytes, allowIdentity = false) {
  row.encoding = fields['content-encoding'] ?? 'identity';
  row.noTransform = /\bno-transform\b/i.test(fields['cache-control']);
  row.bytes = bytes.length;
  const decode = row.encoding === 'br' ? brotliDecompressSync : row.encoding === 'gzip' ? gunzipSync : null;
  if (!decode && !(allowIdentity && row.encoding === 'identity')) row.error = 'Expected br or gzip';
  const decoded = decode ? decode(bytes) : bytes;
  row.decodedBytes = decoded.length;
  if (!decoded.length) row.error = 'Empty response';
  return decoded;
}

function sample(path, kind) {
  return request(site + path, (row, fields, bytes) => {
    if (row.status !== 200 || !types[kind].test(fields['content-type'])) {
      row.error = 'Expected HTTP 200 and a ' + kind + ' response';
      return;
    }
    const decoded = decodeBody(row, fields, bytes);
    if (kind === 'css') return;
    const text = decoded.toString('utf8');
    if (kind === 'html') {
      row.insights = /<script\b[^>]*(?:data-cf-beacon|cloudflareinsights\.com)/i.test(text);
      if (row.insights) row.error = 'Cloudflare Insights script found';
    }
    // Vite emits stylesheet links in HTML and lazy stylesheet references in its JS dependency lists.
    for (const [, file, extension] of text.matchAll(/["']((?:\.\.?\/|\/)?(?:assets\/)?[\w.-]+\.(js|css))["']/g)) {
      const url = new URL(file, row.url);
      if (!url.pathname.startsWith('/assets/')) continue;
      assets[extension].add(url.pathname);
      if (kind === 'html' && extension === 'js' && text.includes('src="' + file + '"')) entries.add(url.pathname);
    }
  }, kind === 'html' ? navigationHeaders : headers);
}

function redirect(url, target) {
  return request(url, (row, fields) => {
    row.location = fields.location ? new URL(fields.location, url).href : null;
    if (row.status !== 301 || row.location !== site + target) row.error = 'Expected 301 to ' + site + target;
  });
}

async function checkSitemaps() {
  const { webLocales } = await import('../src/app/web-locales.js');
  const { readSourceXml } = await import('../src/diagram/source-xml.js');
  const index = '/sitemap-index.xml';
  const full = '/sitemap.xml';
  // Only fetch names from the local catalog, even if an unexpected URL is published.
  const children = ['priority', ...webLocales.map(({ id }) => id)].map(id => '/sitemap-' + id + '.xml');
  const namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  const tag = (node, name) => node?.namespace === namespace && node.name === name;
  const read = path => request(site + path, (row, fields, bytes) => {
    const robots = path === '/robots.txt';
    row.type = fields['content-type']?.split(';')[0].trim().toLowerCase();
    row.cacheControl = fields['cache-control'];
    row.cacheStatus = fields['cf-cache-status'];
    if (row.status !== 200 || !(robots ? ['text/plain'] : ['application/xml', 'text/xml']).includes(row.type)) {
      row.error = 'Expected HTTP 200 and ' + (robots ? 'plain text' : 'XML');
      return;
    }
    const decoded = decodeBody(row, fields, bytes, true);
    if (row.error) return;
    const source = new TextDecoder('utf-8', { fatal: true }).decode(decoded);
    if (robots) {
      const lines = source.split(/\r?\n/).map(line => line.trim());
      if (![index, full].every(file => lines.includes('Sitemap: ' + site + file)) ||
          !/^User-agent: \*\r?\nAllow: \/\r?$/im.test(source)) row.error = 'Expected public crawl policy and both sitemap links';
      return;
    }
    const isIndex = path === index;
    let root;
    try {
      root = readSourceXml(source, { limit: 50 * 1024 * 1024 });
    } catch (error) {
      row.error = 'Invalid sitemap XML (' + (error.sourceIssue?.code ?? error.name) + ')';
      return;
    }
    if (!tag(root, isIndex ? 'sitemapindex' : 'urlset') || !root.children.length || root.body.trim()) {
      row.error = 'Missing or empty sitemap root';
      return;
    }
    const urls = new Map();
    for (const entry of root.children) {
      const [loc, date] = entry.children;
      if (!tag(entry, isIndex ? 'sitemap' : 'url') || entry.body.trim() || !tag(loc, 'loc') || loc.children.length ||
          entry.children.length > 2 || (date && (!tag(date, 'lastmod') || date.children.length || !date.body))) {
        row.error = 'Unexpected sitemap entry';
        return;
      }
      const url = loc.body;
      if (!url.startsWith(site + '/') || /[?#]/.test(url) || new URL(url).href !== url ||
          url.startsWith(site + '/latex-pilot/') || urls.has(url)) {
        row.error = 'Invalid or duplicate sitemap URL';
        return;
      }
      urls.set(url, date?.body);
    }
    row.entries = urls.size;
    if (isIndex && (urls.size !== children.length || children.some(file => !urls.has(site + file)))) {
      row.error = 'Expected the priority sitemap and one sitemap per locale';
      return;
    }
    return { row, urls };
  });

  await read('/robots.txt');
  const listing = await read(index);
  const inventory = await read(full);
  if (!listing) return;
  const seen = new Set();
  let complete = true;
  for (const file of children) {
    const group = await read(file);
    if (!group) { complete = false; continue; }
    for (const [url, date] of group.urls) {
      if (seen.has(url)) group.row.error = 'URL shared by multiple groups';
      if (inventory && (!inventory.urls.has(url) || inventory.urls.get(url) !== date)) {
        group.row.error = 'URL or lastmod differs from sitemap.xml';
      }
      seen.add(url);
    }
  }
  if (complete) {
    listing.row.distinctUrls = seen.size;
    if (inventory && seen.size !== inventory.urls.size) listing.row.error = 'Incomplete coverage of sitemap.xml';
  }
}

async function checkEntries() {
  for (const page of pages) await sample(page, 'html');
  // Check entry scripts first. Their Vite dependencies can complete a short sample.
  assets.js = new Set([...entries, ...assets.js]);
  for (const kind of ['js', 'css']) {
    let count = 0;
    for (const path of assets[kind]) {
      await sample(path, kind);
      if (++count === 5) break;
    }
    if (count < 5) rows.push({ error: 'Found only ' + count + ' distinct ' + kind + ' assets' });
  }
  for (const host of ['www', 'tools']) {
    const paths = ['/', '/compress-pdf-en.html', '/json-schema-generator-en.html', '/csv-to-excel-id.html?source=release&view=table'];
    await Promise.all(paths.map(path => redirect('https://' + host + '.fellowera.com' + path, path)));
  }
  for (const [path, target] of [['/en.html', '/'], ['/index.html', '/'], ['/latex/index.html', '/latex/']]) {
    await redirect(site + path, target);
  }
}

if (process.argv.includes('--sitemaps')) await checkSitemaps();
else await checkEntries();
agent.destroy();
if (intermediary) console.error('An intermediary may change encoding or block redirects. Recheck from a direct network.');
const unavailable = rows.filter(row => row.status === null).length;
const failures = rows.filter(row => row.error && row.status !== null).length;
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), intermediary, failures, unavailable, rows }, null, 2));
if (failures || unavailable) process.exitCode = 1;
