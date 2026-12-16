import { createHash } from 'node:crypto';

export const compilerRelease = 'tl2026-0cc2592f50103429';
export const compilerWorkerName = 'strata-compiler-v20.js';
export const runtimeManifestSha256 = 'ad16c58e79097e14a148a913adadca9797f6228b7468426ad18b032193f79198';
export const workerSha256 = '497b43c8140737bd6af0a8f995fba60ac611110a9637b3f2b9c51ba2b84be50d';
export const wasmSha256 = '76646057f2178846311c3ed121a0028ccf7e647f01a5df2d1d3b1523446d49f1';
export const fixedBundles = Object.freeze([
  'core', 'fmt-pdflatex', 'l3', 'fonts-cm', 'fonts-misc', 'fonts-lm-tfm', 'fonts-lm-type1', 'dvips', 'extra-maps', 'bibtex',
]);
export const runtimePaths = Object.freeze([
  'runtime.json', 'wasm/busytex.js', 'wasm/busytex.wasm', 'bundles.json', 'file-manifest.json',
  ...fixedBundles.flatMap(name => [name + '.meta.json', name + '.data.gz']),
]);
export const maxWireBytes = 1_440_000;
export const maxPngEdge = 1200;
export const maxPageRuns = 64;
export const maxPositionedTextBytes = 16 * 1024;
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const digestValue = value => digest(JSON.stringify(value));
export const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

export function exactBytes(encoded, maxBytes) {
  if (typeof encoded !== 'string' || encoded.length > 4 * Math.ceil(maxBytes / 3)) throw new Error('Invalid frame bytes');
  const data = Buffer.from(encoded, 'base64');
  if (data.length > maxBytes || data.toString('base64') !== encoded) throw new Error('Invalid frame bytes');
  return data;
}

export const canvasBinary = '@napi-rs/canvas-linux-x64-gnu/skia.linux-x64-gnu.node';
export const pagePins = Object.freeze({
  'pdfjs-dist/legacy/build/pdf.mjs': '2792b7c390ad6d5f4245d326b70deebbc990fa4bcac691412f6df886abb9e867',
  'pdfjs-dist/legacy/build/pdf.worker.mjs': '8336aabf764cb08c818555a2fd2545e4fed10837146de927564875c93b3c4f83',
  '@napi-rs/canvas/package.json': '72c47a3a23459f32bf427664ed2d27b98fc141834d86f81927398e1d8281c5a9',
  [canvasBinary]: 'ef8a8b0c32ad747561d52d1a5961601ed8587b62eff30f4790afe749fc47d625',
});
