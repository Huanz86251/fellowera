import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import vm from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { maxSavedPdfEvidenceBytes } from '../src/latex/savedPdfEvidence.js';
import {
  compilerRelease, compilerWorkerName, digest, digestValue, exactBytes, fixedBundles,
  maxWireBytes, pagePins, runtimeManifestSha256, wasmSha256, workerSha256,
} from './latex-trusted-pdf-contract.mjs';

function check(value) {
  if (!value) throw new Error('The isolated operation is unavailable.');
}
const runtime = '/runtime/';
const origin = 'https://trusted-compiler.invalid/';
const glueUrl = origin + 'busytex.js';
const blobUrl = 'blob:' + glueUrl;
const anchor = '        const exit_code = Module.callMain(args);';
const guardedCall = '        const exit_code = observePass(FS, args, () => Module.callMain(args));';
const mainTransform = '\nself.preparedMain = value => injectKernelCompatShim(injectMicrotypeWorkaround(value));';

async function compile(frame) {
  const { prepareEvidenceCompile } = await import('./latex-evidence-compile-profile.mjs');
  const profile = prepareEvidenceCompile({
    engine: frame.engine, main: frame.main,
    files: frame.files.map(file => ({ ...file, bytes: exactBytes(file.bytes, 64 * 1024) })),
  });
  check(digestValue(profile.inputs) === frame.manifestSha256);

  const manifest = await readFile(runtime + 'runtime.json');
  check(digest(manifest) === runtimeManifestSha256);
  const release = JSON.parse(manifest);
  check(release.releaseId === compilerRelease);
  async function pinned(path) {
    const bytes = await readFile(runtime + path);
    const pin = release.files[path];
    check(bytes.length === pin.size && digest(bytes) === pin.sha256);
    return bytes;
  }
  const glue = (await pinned('wasm/busytex.js')).toString('utf8');
  const wasmBytes = await pinned('wasm/busytex.wasm');
  check(digest(wasmBytes) === wasmSha256);
  const wasm = await WebAssembly.compile(wasmBytes);
  const index = JSON.parse(await pinned('bundles.json'));
  check(digestValue([...index.engines.pdflatex.required, 'bibtex']) === digestValue(fixedBundles));
  const manifestIndex = JSON.parse(await pinned('file-manifest.json'));
  const bundles = {};
  const runtimePins = new Map();
  for (const bundle of fixedBundles) {
    const { files } = JSON.parse(await pinned(bundle + '.meta.json'));
    const data = gunzipSync(await pinned(bundle + '.data.gz'), { maxOutputLength: 16 * 1024 * 1024 });
    bundles[bundle] = data;
    for (const { path, name, start, end } of files) {
      const entry = posix.join(path, name);
      if (manifestIndex[entry]?.bundle !== bundle) continue;
      check(manifestIndex[entry].start === start && manifestIndex[entry].end === end);
      runtimePins.set(entry, digest(data.subarray(start, end)));
    }
  }

  const worker = await readFile(runtime + compilerWorkerName, 'utf8');
  check(digest(worker) === workerSha256 && worker.split(anchor).length === 2);
  const source = worker.replace(anchor, guardedCall) + mainTransform;
  const inputs = profile.compilerInputs();
  let observer;
  let resolveResponse;
  const completion = new Promise(resolve => { resolveResponse = resolve; });
  class VerifiedBlob {
    constructor(parts) { check(parts.length === 1 && parts[0] === glue); }
  }
  class VerifiedUrl extends URL {
    static createObjectURL(blob) {
      check(blob instanceof VerifiedBlob);
      return blobUrl;
    }
  }
  const context = vm.createContext({
    WebAssembly, ArrayBuffer, Uint8Array, DataView, TextEncoder, TextDecoder, Map,
    URL: VerifiedUrl, Blob: VerifiedBlob, location: new VerifiedUrl(origin), navigator: { language: 'en', platform: 'Linux' },
    performance, atob, btoa, setTimeout, clearTimeout,
    fetch: async url => {
      check(String(url) === glueUrl);
      return { ok: true, text: async () => glue };
    },
    importScripts: url => {
      check(url === blobUrl);
      vm.runInContext(glue, context, { filename: 'pinned-busytex.js' });
    },
    postMessage: event => {
      check(['ready', 'log', 'progress', 'compile-response'].includes(event.type));
      if (event.type === 'compile-response') {
        check(event.id === frame.nonce);
        resolveResponse(event);
      }
    },
    observePass: (...args) => observer.runPass(...args),
  });
  context.self = context;
  new vm.Script(source, { filename: compilerWorkerName }).runInContext(context);
  observer = profile.observe(runtimePins, context.preparedMain(inputs.source));
  await context.onmessage({ data: { type: 'init', manifest: manifestIndex, busytexJsUrl: glueUrl, wasmModule: wasm } });
  await context.onmessage({ data: {
    type: 'compile', id: frame.nonce, ...inputs, options: { enableLazyFS: false, maxRetries: 1 },
    bundleData: bundles, deferredBundleNames: [],
  } });
  const outcome = await completion;
  const pdf = observer.finish(outcome, outcome.pdfData ? new Uint8Array(outcome.pdfData) : undefined);
  return {
    pdf: Buffer.from(pdf.bytes).toString('base64'),
    manifestSha256: digestValue(profile.inputs), pdfSha256: pdf.sha256,
    runtimeRelease: compilerRelease, runtimeManifestSha256, workerSha256, wasmSha256,
    passLedgerSha256: digestValue(observer.audit()),
  };
}

function assertPrivateNamespace(interfaces) {
  const rows = interfaces.trim().split('\n').slice(2).map(line => line.trim().split(':')[0]);
  check(rows.length === 1 && rows[0] === 'lo' && !process.env.HOME && !process.env.PATH);
}

async function request() {
  const input = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    check(total <= maxWireBytes);
    input.push(chunk);
  }
  const frame = JSON.parse(Buffer.concat(input, total).toString('utf8'));
  check(typeof frame.nonce === 'string' && /^[a-f0-9]{64}$/u.test(frame.nonce));
  return frame;
}

let frame;
try {
  assertPrivateNamespace(await readFile('/proc/net/dev', 'utf8'));
  frame = await request();
  let value;
  if (frame.mode === 'compile') value = await compile(frame);
  else {
    check(frame.mode === 'inspect' || frame.mode === 'project');
    for (const [name, expected] of Object.entries(pagePins)) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream('/app/node_modules/' + name)) hash.update(chunk);
      check(hash.digest('hex') === expected);
    }
    const { inspectTrustedPdf, projectTrustedPage } = await import('./latex-trusted-pdf-page.mjs');
    const bytes = exactBytes(frame.pdf, maxSavedPdfEvidenceBytes);
    check(digest(bytes) === frame.pdfSha256);
    if (frame.mode === 'inspect') value = { pageCount: await inspectTrustedPdf(bytes), pdfSha256: frame.pdfSha256 };
    else {
      const projected = await projectTrustedPage(bytes, frame.page);
      value = { ...projected, png: Buffer.from(projected.png).toString('base64'), pdfSha256: frame.pdfSha256 };
    }
  }
  const result = JSON.stringify({ nonce: frame.nonce, value });
  check(Buffer.byteLength(result) <= maxWireBytes);
  process.stdout.write(result);
} catch {
  process.exitCode = 1;
}
