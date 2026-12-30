// SPDX-License-Identifier: MPL-2.0
import { officePages } from '../src/app/office-pages.js';
import { officeScript, officeWorker } from './office-bindings.mjs';
import { readFile, open, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { archives, officeRoot, officeVersion, parts } from '../src/app/office/runtime.js';

const pack = promisify(gzip);
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};
// The dedicated Office workers may read memory blobs and start the local
// pthread runtime. Neither a document URL nor a file can be sent via fetch.
const runtimeHeaders = {
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src blob:",
  'Cache-Control': 'public, max-age=31536000, immutable, no-transform',
};
const officeRoutes = Object.keys(officePages).map(slug => '/' + slug + '-en.html');
// The PDF metadata worker must inherit the Office page's isolation policy.
// Keep this independent of the LibreOffice-specific network restrictions.
const pdfWorkerPrefix = '/assets/tagged-pages.worker-';
const pdfWorkerHeaders = { 'Cross-Origin-Embedder-Policy': 'require-corp' };
const rules = [['/office-to-pdf*.html', isolation], ...officeRoutes.map(path => [path, isolation]),
  [officeRoot + '*', runtimeHeaders], [pdfWorkerPrefix + '*', pdfWorkerHeaders]];
export const officeHeaders = rules.map(([route, headers]) =>
  route + '\n' + Object.entries(headers).map(([k, v]) => '  ' + k + ': ' + v + '\n').join('')).join('');

function headers(server, development = false) {
  server.middlewares.use((req, res, next) => {
    const [path, query] = req.url.split('?');
    // Vite serves worker imports separately, including its own env.mjs.
    // WebKit checks the isolated worker policy on every module in that graph.
    // Production bundles the worker. Leave other worker entry points alone.
    const workerDependency = development && /^\/(?:src|node_modules)\/.*\.m?js$/u.test(path) &&
      !new URLSearchParams(query).has('worker_file');
    const policy = /^\/office-to-pdf(?:-[a-z-]+)?\.html$/.test(path) || officeRoutes.includes(path) ? isolation :
      path.startsWith(officeRoot) ? runtimeHeaders :
      path === '/src/pdf/tagged-pages.worker.js' || path.startsWith(pdfWorkerPrefix) || workerDependency ? pdfWorkerHeaders : {};
    for (const [name, value] of Object.entries(policy)) res.setHeader(name, value);
    next();
  });
}

export function officeRuntime() {
  const require = createRequire(import.meta.url);
  const module = '@matbee/libreoffice-converter/package.json';
  const root = dirname(require.resolve(module));
  if (require(module).version !== officeVersion) throw new Error('Update the pinned Office runtime.');
  const files = new Map();
  files.set('soffice.js', async () => officeScript(await readFile(join(root, 'wasm/soffice.js'), 'utf8')));
  files.set('soffice.worker.js', () => readFile(join(root, 'wasm/soffice.worker.js')));
  files.set('browser.worker.global.js', async () =>
    officeWorker(await readFile(join(root, 'dist/browser.worker.global.js'), 'utf8')));
  for (const archive of archives) {
    const path = join(root, 'wasm', archive.name);
    for (const { file, start, length } of parts(archive)) {
      files.set(file, async () => {
        const fd = await open(path);
        try {
          if ((await fd.stat()).size !== archive.bytes) throw new Error('Incorrect Office file size');
          const data = Buffer.alloc(length);
          if ((await fd.read(data, 0, length, start)).bytesRead !== length) throw new Error('Truncated Office file');
          return pack(data);
        } finally { await fd.close(); }
      });
    }
  }
  return {
    name: 'office-runtime',
    configurePreviewServer: headers,
    configureServer(server) {
      headers(server, true);
      server.middlewares.use(officeRoot, async (req, res, next) => {
        const file = req.url.slice(1);
        if (!files.has(file)) return next();
        try {
          res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
          res.end(await files.get(file)());
        } catch (error) { next(error); }
      });
    },
    async writeBundle({ dir }) {
      const target = join(dir, officeRoot.slice(1));
      await mkdir(target, { recursive: true });
      for (const [name, get] of files) await writeFile(join(target, name), await get());
    },
  };
}
