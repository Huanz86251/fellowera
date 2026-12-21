import { useEffect, useState } from 'react';
import { prepareRasterImage } from '../shared/image-preparation.js';
import { canvasPng } from '../shared/io.js';
import { assetName } from './authoring.js';

export const figureTypes = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', pdf: 'application/pdf',
  svg: 'image/svg+xml', webp: 'image/webp', gif: 'image/gif', tiff: 'image/tiff', tif: 'image/tiff',
};

export const figureFileAccept = [...Object.keys(figureTypes), 'eps'].map((ext) => '.' + ext).join(',');
export const epsFigure = (path) => /\.eps$/iu.test(path);
export const convertFigure = (path) => /\.(?:svg|webp|gif|tiff?)$/iu.test(path);
export function figureMime(path) {
  const ext = /\.([a-z]+)$/iu.exec(path)?.[1].toLowerCase();
  return Object.hasOwn(figureTypes, ext) ? figureTypes[ext] : '';
}
export const figureCandidate = (path) => Boolean(figureMime(path)) || epsFigure(path);
export const figurePngPath = (path, project) =>
  assetName(path.split('/').at(-1).replace(/\.[^.]+$/u, '') + '-render.png', project, 'figures').path;

// File intake targets an existing directory. Place a manually converted
// copy beside the original, including when a project has no figures folder.
export function adjacentPng(path, project) {
  const split = path.lastIndexOf('/') + 1;
  const directory = path.slice(0, split);
  const stem = path.slice(split).replace(/\.[^.]+$/u, '').slice(0, 100) + '-render';
  const occupied = new Set([...Object.keys(project.files), ...(project.folders ?? [])].map((value) => value.toLowerCase()));
  let name = stem + '.png';
  for (let i = 2; occupied.has((directory + name).toLowerCase()); i++) name = stem + '-' + i + '.png';
  return { name, directory: directory.slice(0, -1) };
}

// Browsers without a TIFF codec still support common uncompressed scanner
// output. Read the first baseline IFD only. Other formats need an external
// export rather than silently losing channels, orientation or compression.
export function baselineTiff(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const little = view.getUint16(0) === 0x4949;
  const short = (at) => view.getUint16(at, little);
  const long = (at) => view.getUint32(at, little);
  const unsupported = () => { throw new Error('Unsupported TIFF layout.'); };
  if ((!little && short(0) !== 0x4d4d) || short(2) !== 42) unsupported();
  const directory = long(4);
  const count = short(directory);
  const tags = new Map();
  for (let i = 0; i < count; i++) {
    const entry = directory + 2 + 12 * i;
    tags.set(short(entry), entry);
  }
  function values(tag, fallback) {
    const entry = tags.get(tag);
    if (!entry) return [fallback];
    const type = short(entry + 2);
    const n = long(entry + 4);
    const size = type === 3 ? 2 : 4;
    if (type !== 3 && type !== 4 || !n || n > 65536) unsupported();
    const start = n * size <= 4 ? entry + 8 : long(entry + 8);
    const read = type === 3 ? short : long;
    return Array.from({ length: n }, (_, i) => read(start + size * i));
  }
  const [width] = values(256), [height] = values(257);
  const [colour] = values(262), [channels] = values(277, 1);
  const [rows] = values(278, height), offsets = values(273), lengths = values(279);
  const bits = values(258);
  if (!width || !height || width * height > 12000000 || !rows || ![0, 1, 2].includes(colour) ||
      channels !== (colour === 2 ? 3 : 1) || bits.length !== channels || bits.some((value) => value !== 8) ||
      values(259, 1)[0] !== 1 || values(274, 1)[0] !== 1 || values(284, 1)[0] !== 1 ||
      offsets.length !== Math.ceil(height / rows) || offsets.length !== lengths.length) unsupported();
  const rgba = new Uint8ClampedArray(width * height * 4);
  let pos = 0;
  for (const [strip, start] of offsets.entries()) {
    const pixels = Math.min(height - strip * rows, rows) * width;
    if (!start || lengths[strip] < pixels * channels || start + pixels * channels > data.length) unsupported();
    for (let i = 0, at = start; i < pixels; i++, at += channels) {
      const first = colour === 0 ? 255 - data[at] : data[at];
      rgba[pos++] = first;
      rgba[pos++] = channels === 3 ? data[at + 1] : first;
      rgba[pos++] = channels === 3 ? data[at + 2] : first;
      rgba[pos++] = 255;
    }
  }
  return { width, height, rgba };
}

export async function figurePng(file, signal) {
  try { return (await prepareRasterImage(file, signal)).blob; }
  catch (error) {
    signal.throwIfAborted();
    if (error.code === 'image-size' || figureMime(file.name) !== 'image/tiff') throw error;
  }
  const data = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const { width, height, rgba } = baselineTiff(data);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
    return await canvasPng(canvas);
  } finally { canvas.width = canvas.height = 0; }
}

export function useFigurePng(file) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!file || !convertFigure(file.name)) return;
    const job = new AbortController();
    figurePng(file, job.signal).then((png) => {
      if (!job.signal.aborted) setResult({ file, png });
    }).catch(() => { if (!job.signal.aborted) setResult({ file, failed: true }); });
    return () => job.abort();
  }, [file]);
  return result?.file === file ? result : null;
}
