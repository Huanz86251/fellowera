import { convertFigure, figurePng, figureTypes } from './figureMedia.js';
import { readBlobBytes } from '../shared/io.js';
import { assetName, literalSource, preamblePackagePatch, referenceDefinitions, sourceCommands, sourcePoint, sourceScope, texGroup } from './authoring.js';
import { sourceProseTarget } from './compose.js';
import { figureSnippet } from './figures.js';
import { applySourcePatches, fileByteLimit, fileSize, projectByteLimit, projectDocuments, projectFileLimit, projectPath, texFile, textByteLimit, textFile, validateFiles } from './project.js';
import { resolveProjectPath } from './projectPaths.js';
import { splitsSurrogatePair } from './sourceSyntax.js';
import { inputArgument, texInputPath } from './structure.js';

const extensions = new Set(Object.keys(figureTypes));
const mimeFormats = new Map(Object.entries(figureTypes).map(([ext, mime]) => [mime, ext]));
const pngStart = [137, 80, 78, 71, 13, 10, 26, 10];
const graphicsArgument = '  \\includegraphics[width=0.8\\linewidth]{';
const captionStart = '  \\caption{';

function error(code, message, path) {
  return Object.assign(new Error(message), { code: 'source-image-' + code, ...(path && { path }) });
}

function sizeCheck(path, size, limit) {
  if (size > limit) throw error('file-limit', 'Project file is too large: ' + path, path);
}

function checkBatch(count, bytes) {
  if (count > projectFileLimit) throw error('file-count', 'Choose at most 384 files.');
  if (bytes > projectByteLimit) throw error('batch-limit', 'The project exceeds 96 MiB.');
}

function fileName(name) {
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' || /[\\/\u0000-\u001f\u007f]/u.test(name) ||
      !name.isWellFormed()) throw error('unsafe-name', 'Choose a file with a valid name.');
  return name;
}

function formatFamily(format) { return format === 'jpg' ? 'jpeg' : format === 'tif' ? 'tiff' : format; }

function identify(file) {
  const name = fileName(file.name);
  const ext = /\.([a-z]+)$/iu.exec(name)?.[1].toLowerCase();
  const mime = mimeFormats.get(file.type);
  const format = extensions.has(ext) ? ext : mime;
  if (mime && formatFamily(format) !== formatFamily(mime)) throw error('unsupported', 'The image type does not match its file name.', name);
  if (!format) return { name, format };
  const base = ext === format ? name.slice(0, -(format.length + 1)) : name;
  return { name: base + '.' + format, format };
}

function validBytes(data, format) {
  if (!(data instanceof Uint8Array) || !data.length) return false;
  if (format === 'png') return data.length >= 24 && pngStart.every((byte, index) => data[index] === byte);
  if (format === 'svg') return true;
  if (format === 'gif') return /^GIF8[79]a$/u.test(String.fromCharCode(...data.subarray(0, 6)));
  if (format === 'webp') return String.fromCharCode(...data.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...data.subarray(8, 12)) === 'WEBP';
  if (formatFamily(format) === 'tiff') return data[0] === data[1] && (data[0] === 73 || data[0] === 77);
  if (formatFamily(format) === 'jpeg') return data[0] === 255 && data[1] === 216 && data[2] === 255;
  return format === 'pdf' && String.fromCharCode(...data.subarray(0, 1024)).includes('%PDF-');
}

async function rasterCopy(data, name, format, signal) {
  const file = new File([data], name, { type: figureTypes[format] });
  const blob = await figurePng(file, signal);
  sizeCheck(name, blob.size, fileByteLimit);
  return new Uint8Array(await readBlobBytes(blob, undefined, signal));
}

/** Decode the image inputs without writing any source. The original files in other can use localFiles. */
export async function prepareSourceImages(input, { signal = new AbortController().signal } = {}) {
  const files = Array.from(input);
  checkBatch(files.length, 0);
  let total = 0;
  const identified = files.map(file => {
    const { name, format } = identify(file);
    sizeCheck(name, file.size, !format && textFile(name) ? textByteLimit : fileByteLimit);
    total += file.size;
    return { file, name, format };
  });
  checkBatch(files.length, total);
  let count = files.length;
  const images = [];
  const other = [];
  for (const { file, name, format } of identified) {
    signal.throwIfAborted();
    if (!format) {
      other.push(file);
      continue;
    }
    try {
      const data = new Uint8Array(await readBlobBytes(file, undefined, signal));
      if (!validBytes(data, format)) throw error('unsupported', 'The file does not contain a supported image.', name);
      let companion;
      if (convertFigure(name)) {
        checkBatch(++count, total);
        companion = await rasterCopy(data, name, format, signal);
        total += companion.byteLength;
        checkBatch(count, total);
      }
      images.push({ name, format, data, ...(companion && { companion }) });
    } catch (failure) {
      signal.throwIfAborted();
      if (failure.code?.startsWith('source-image-')) throw failure;
      throw error('unsupported', 'This image format could not be prepared for LaTeX.', name);
    }
  }
  return { images, other };
}

function normalizedLines(source) { return source.replace(/\r(?!\n)/gu, '\n'); }

function newlineAt(source, offset) {
  const ending = /\r\n?|\n/gu;
  ending.lastIndex = offset;
  const following = ending.exec(source)?.[0];
  if (following) return following;
  if (!offset) return '\n';
  const previous = Math.max(source.lastIndexOf('\n', offset - 1), source.lastIndexOf('\r', offset - 1));
  if (source[previous] === '\r') return '\r';
  return source[previous - 1] === '\r' ? '\r\n' : '\n';
}

function preamble(project) {
  const pending = [project.main];
  const paths = new Set();
  let graphicx = false;
  while (pending.length) {
    const path = pending.pop();
    const source = project.files[path];
    if (paths.has(path) || typeof source !== 'string') continue;
    paths.add(path);
    const code = literalSource(normalizedLines(source));
    for (const { name, from, to } of sourceCommands(code)) {
      if (!['input', 'begin', 'endinput', 'usepackage', 'RequirePackage'].includes(name)) continue;
      const scope = sourceScope(code, from);
      if (!scope || scope.braces || scope.conditional || scope.explicitGroups || scope.environments.length) continue;
      if (name === 'endinput') break;
      const packageCommand = name === 'usepackage' || name === 'RequirePackage';
      const option = packageCommand && texGroup(code, to, '[', ']');
      const group = name === 'input' ? inputArgument(code, { name, to }, source) : texGroup(code, option?.to ?? to);
      if (name === 'begin' && group?.text === 'document') break;
      if (name === 'input' && group && /^[^{}"\r\n]+$/u.test(group.text)) {
        const child = texInputPath(project.main, group.text);
        if (child) pending.push(child);
      }
      if (packageCommand && group?.text.split(',').some(value => value.trim() === 'graphicx')) graphicx = true;
    }
  }
  return { paths, graphicx };
}

/** The package action is separate from inserting figures. Recompute the patch immediately before applying it. */
export function sourceImageGraphicx(project) {
  const path = project?.main;
  const source = project?.files?.[path];
  if (typeof source !== 'string') return { path, status: 'unknown' };
  if (preamble(project).graphicx) return { path, status: 'present' };
  const normalized = normalizedLines(source);
  const input = normalized === source ? project : { ...project, files: { ...project.files, [path]: normalized } };
  try {
    const { patch } = preamblePackagePatch(input, 'graphicx', { afterPackages: true, verifiedMissing: true });
    return { path, status: 'missing', patch: { ...patch, insert: patch.insert.replace(/\r?\n/gu, newlineAt(source, patch.from)) } };
  } catch { return { path, status: 'unknown' }; }
}

function validSourceOffset(source, offset) {
  return Number.isSafeInteger(offset) && offset >= 0 && offset <= source.length && !splitsSurrogatePair(source, offset) &&
    !(source[offset - 1] === '\r' && source[offset] === '\n');
}

function safeTarget(project, path, source, offset) {
  const editorSource = normalizedLines(source);
  const input = editorSource === source ? project : { ...project, files: { ...project.files, [path]: editorSource } };
  const location = sourceProseTarget(input, { path, from: offset, to: offset });
  if (!location?.block || sourceScope(literalSource(editorSource), offset)?.explicitGroups) return false;
  return path === project.main || !preamble(project).paths.has(path);
}

function occupiedNames(project) {
  const files = { ...project.files };
  for (const path of [...Object.keys(files), ...(project.folders ?? [])]) {
    if (!Object.hasOwn(project.files, path)) files[path] = true;
    for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
      files[path.slice(0, slash)] ??= true;
    }
  }
  return { main: project.main, files };
}

function stem(name) { return name.split('/').at(-1).replace(/\.[^.]+$/u, ''); }

function labelFor(path, used) {
  const base = 'fig:' + stem(path).slice(0, 55);
  let label = base;
  for (let number = 2; used.has(label); number++) label = base + '-' + number;
  used.add(label);
  return label;
}

function datePrefix(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw error('date', 'The clipboard date is unavailable.');
  return 'paste-' + String(date.getMonth() + 1).padStart(2, '0') + String(date.getDate()).padStart(2, '0');
}

function assetPath(occupied, name) {
  const asset = assetName(name, occupied, 'figures');
  projectPath(asset.path);
  if (resolveProjectPath(occupied.main, asset.relative) !== asset.path) throw error('unsafe-name', 'Choose a safe path for the project image.', name);
  return asset;
}

/** All offsets in the returned source plan address the original or resulting stored text, including CRLF. */
export function sourceImagePlan(draft, images, { path, from, to }, { clipboard = false, date = new Date(), otherFiles = {} } = {}) {
  const project = path !== draft.main && projectDocuments(draft.files).roots.includes(path) ? { ...draft, main: path } : draft;
  const source = project.files[path];
  if (!texFile(project.main) || typeof project.files[project.main] !== 'string' || !texFile(path) || typeof source !== 'string' ||
      !validSourceOffset(source, from) || !validSourceOffset(source, to) || to < from) {
    throw error('target', 'Choose an editable source location for the image.');
  }
  if (images.length && !safeTarget(project, path, source, to)) throw error('target', 'Choose a position in the document body for the image.');
  const folder = project.main.slice(0, project.main.lastIndexOf('/') + 1) + 'figures';
  if (Object.keys(project.files).some(name => name.toLowerCase() === folder.toLowerCase())) {
    throw error('folder-conflict', 'A file already occupies the figures folder.', folder);
  }

  const occupied = occupiedNames(project);
  const labels = images.length ? new Set(referenceDefinitions(Object.fromEntries(Object.entries(project.files)
    .filter(([name, data]) => typeof data === 'string' && !/\.bib$/iu.test(name) && data.includes('\\label')))).map(({ name }) => name)) : new Set();
  const files = {};
  const additions = (asset, data) => {
    occupied.files[asset.path] = true;
    files[asset.path] = data;
  };
  const newline = newlineAt(source, to);
  const tooClose = to > 0 && !/[\r\n]/u.test(source[to - 1]);
  let generated = images.length && tooClose ? newline : '';
  let caret = null;
  const assets = [];
  const paste = clipboard && images.length ? datePrefix(date) : null;
  let sequence = 0;
  for (const { name, format, data, companion } of images) {
    fileName(name);
    if (!validBytes(data, format) || convertFigure(name) && !validBytes(companion, 'png') || paste && format !== 'png') {
      throw error('unsupported', 'The file does not contain a supported image.', name);
    }
    sizeCheck(name, data.byteLength, fileByteLimit);
    let original;
    if (paste) {
      let requested;
      do {
        requested = paste + '-' + ++sequence;
        original = assetPath(occupied, requested + '.png');
      } while (original.relative !== 'figures/' + requested + '.png' || labels.has('fig:' + requested));
    } else original = assetPath(occupied, name);
    additions(original, data);
    const reference = convertFigure(name) ? assetPath(occupied, stem(original.relative) + '-render.png') : original;
    if (reference !== original) {
      sizeCheck(reference.path, companion.byteLength, fileByteLimit);
      additions(reference, companion);
    }
    const label = labelFor(original.relative, labels);
    if (assets.length) generated += newline + newline;
    const figure = figureSnippet(reference.relative, '', label, 0.8, '', { placement: 'h' }).replaceAll('\n', newline);
    const start = to + generated.length;
    const argumentFrom = start + figure.indexOf(graphicsArgument) + graphicsArgument.length;
    const argument = { from: argumentFrom, to: argumentFrom + reference.relative.length };
    caret ??= start + figure.indexOf(captionStart) + captionStart.length;
    generated += figure;
    const members = reference === original ? [original.path] : [original.path, reference.path];
    assets.push({ path: original.path, reference: reference.path, relative: reference.relative, members, label, argument });
  }
  if (generated && !/[\r\n]/u.test(source[to] ?? '')) generated += newline;

  for (const [name, data] of Object.entries(otherFiles)) {
    const asset = assetPath(occupied, fileName(name));
    if (typeof data !== 'string' && !(data instanceof Uint8Array)) throw error('unsupported', 'Unsupported project file: ' + name, name);
    sizeCheck(name, fileSize(data), typeof data === 'string' ? textByteLimit : fileByteLimit);
    additions(asset, data);
  }

  const changes = generated ? { [path]: [{ from: to, to, insert: generated }] } : {};
  const after = applySourcePatches({ ...project.files, ...files }, changes);
  validateFiles(after, project.folders);
  const { line, column } = sourcePoint(normalizedLines(after[path]), caret ?? to);
  const range = generated ? { from: to, to: to + generated.length } : null;
  return { files, changes, path, main: project.main, line, column, caret, range, generated, assets };
}
