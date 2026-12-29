import { previewPrefix } from '../shared/text-segments.js';
import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { bookFormat } from '../spreadsheet/format.js';
import { shapeGroups, shapesById } from './catalog.js';
import { localId } from './media.js';
import { boardContent, cleanPageName, documentAssets, validatePageList } from './pages.js';
import { withoutDrawingPageLinks } from './page-links.js';
import { validLayerId } from './layers.js';
import { attachmentId, diagramDefaults, maxDiagramObjects, readDiagramRecord, textStyle } from './model.js';
import { validMarker, validStrokeStyle } from './styles.js';

const manifestPath = 'strata.json';
const manifestLimit = 24 * 1024 * 1024;
const drawingPartLimit = 4 * 1024 * 1024;
const directoryLimit = 4097;
export const storageBudget = 192 * 1024 * 1024;
const encoder = new TextEncoder();
const formats = { project: 'strata-diagram', template: 'strata-template', library: 'strata-library' };
export const drawingFile = (name) => /\.strata-(?:diagram|template|library)$/i.test(name);
export const displayName = (value, fallback = 'Untitled drawing', limit = 160) =>
  typeof value === 'string' ? previewPrefix(value.trim(), limit) || fallback : fallback;
export const exportName = (value) => displayName(value).replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/[. ]+$/, '') || 'FellowEra-diagram';
export const favoriteShapes = (items) => Array.isArray(items) ? [...new Set(items.filter((id) => shapesById.has(id)))] : [];

export function readBoardSettings(raw = {}) {
  const { view, style, tool, selection, mobilePane, activeLayerId } = raw || {};
  const result = {};
  if (view && [view.x, view.y, view.width, view.height].every(Number.isFinite) &&
      view.width >= 100 && view.width <= 25_000 && view.height >= 28 && view.height <= 50_000) {
    result.view = { x: view.x, y: view.y, width: view.width, height: view.height };
  }
  if (Number.isSafeInteger(selection)) result.selection = selection;
  if (validLayerId(activeLayerId)) result.activeLayerId = activeLayerId;
  if (['library', 'style'].includes(mobilePane)) result.mobilePane = mobilePane;
  if (['common', 'all', 'my', ...shapeGroups.map(([id]) => id)].includes(raw?.libraryGroup)) result.libraryGroup = raw.libraryGroup;
  if (shapesById.has(tool) || ['select', 'smart', 'pen', 'polish', 'line', 'arrow', 'text', 'pan'].includes(tool)) result.tool = tool;
  for (const key of ['snap', 'align', 'gridOn', 'hintDismissed', 'panelGuides']) if (typeof raw?.[key] === 'boolean') result[key] = raw[key];
  if (style) {
    const color = (value) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
    result.style = { ...diagramDefaults, fill: 'none' };
    if (color(style.color)) result.style.color = style.color;
    if (style.fill === 'none' || color(style.fill)) result.style.fill = style.fill;
    if (Number.isFinite(style.weight) && style.weight >= 1 && style.weight <= 16) result.style.weight = style.weight;
    if (Number.isFinite(style.fontSize) && style.fontSize >= 10 && style.fontSize <= 72) result.style.fontSize = style.fontSize;
    if (validStrokeStyle(style.strokeStyle)) result.style.strokeStyle = style.strokeStyle;
    for (const key of ['startMarker', 'endMarker']) if (validMarker(style[key])) result.style[key] = style[key];
    const emphasis = Object.fromEntries(['bold', 'italic', 'underline'].filter((key) => typeof style[key] === 'boolean').map((key) => [key, style[key]]));
    Object.assign(result.style, textStyle({ ...emphasis, textColor: color(style.textColor) ? style.textColor : undefined }));
  }
  return result;
}

function assetInfo(asset) {
  return { id: asset.id, kind: asset.kind, name: asset.name, size: asset.blob.size, width: asset.width, height: asset.height, mime: asset.blob.type };
}

const boardPartPath = (board, part) => `boards/${board}/${part}.json`;
const emptyObjects = (board) => ({ ...board, objects: [] });
const jsonBytes = (text) => encoder.encode(text).length;
// Joining two arrays replaces their adjacent brackets with one comma.
const arrayPartBytes = (size, index) => size - Number(index > 0);

function needsDrawingParts(payload, signal) {
  const outline = payload.pages ? { ...payload, pages: payload.pages.map(emptyObjects) } : emptyObjects(payload);
  let bytes = jsonBytes(JSON.stringify(outline));
  for (const { objects } of payload.pages ?? [payload]) {
    bytes += Math.max(0, objects.length - 1);
    for (const object of objects) {
      signal?.throwIfAborted();
      bytes += jsonBytes(JSON.stringify(object));
      if (bytes > manifestLimit) return true;
    }
  }
  return bytes > manifestLimit;
}

function* drawingParts(objects, signal) {
  let items = [];
  let bytes = 2;
  for (const object of objects) {
    signal?.throwIfAborted();
    const text = JSON.stringify(object);
    const size = jsonBytes(text);
    if (size + 2 > drawingPartLimit) throw new Error('A drawing object exceeds the editable file limit.');
    if (bytes + size + Number(items.length > 0) > drawingPartLimit) {
      yield new Blob(['[', items.join(','), ']']);
      items = [];
      bytes = 2;
    }
    bytes += size + Number(items.length > 0);
    items.push(text);
  }
  if (items.length) yield new Blob(['[', items.join(','), ']']);
}

function segmentedProject(payload, signal) {
  const parts = [];
  let bytes = 0;
  function packBoard({ objects, ...board }, boardIndex) {
    const sizes = [];
    for (const part of drawingParts(objects, signal)) {
      bytes += arrayPartBytes(part.size, sizes.length);
      if (bytes > storageBudget || parts.length + payload.assets.length + 1 >= directoryLimit) {
        throw new Error('The drawing exceeds the editable file limit.');
      }
      parts.push([boardPartPath(boardIndex, sizes.length), part]);
      sizes.push(part.size);
    }
    return { ...board, objects: sizes };
  }
  const metadata = payload.pages ? { ...payload, pages: payload.pages.map(packBoard) } : packBoard(payload, 0);
  return { manifest: JSON.stringify({ ...metadata, version: 3 }), parts };
}

export async function packDrawingFile(type, entries, assets, preferences, signal, onProgress) {
  signal?.throwIfAborted();
  const ids = new Set(entries.flatMap((entry) => [...documentAssets(entry)]));
  if (ids.size + 1 > directoryLimit) throw new Error('The drawing exceeds the editable file limit.');
  const listed = [...ids].map((id) => {
    const asset = assets.get(id);
    if (!asset) throw new Error('A referenced attachment is missing.');
    return assetInfo(asset);
  });
  const record = (entry) => ({ kind: entry.kind, name: entry.name, ...boardContent(entry), objects: withoutDrawingPageLinks(entry.objects) });
  const payload = { format: formats[type], version: 1, assets: listed };
  if (type === 'library') {
    payload.entries = entries.map(record);
    payload.favorites = favoriteShapes(preferences?.favorites);
  } else if (type === 'project' && entries[0].pages) {
    const { pages, activePageId, name } = entries[0];
    validatePageList(pages, activePageId);
    Object.assign(payload, { version: 2, name, activePageId,
      pages: pages.map((page) => ({ id: page.id, name: page.name, ...boardContent(page),
        ...(page.backgroundPageId && { backgroundPageId: page.backgroundPageId }) })) });
  } else Object.assign(payload, record(entries[0]));
  const { manifest, parts } = type === 'project' && needsDrawingParts(payload, signal)
    ? segmentedProject(payload, signal) : { manifest: JSON.stringify(payload), parts: [] };
  const header = new Blob([manifest], { type: 'application/json' });
  if (header.size > manifestLimit) throw new Error('This package is too large to reopen. Download drawings or templates separately.');
  if (!parts.length && !listed.length) return header;
  const writer = new ZipWriter(new BlobWriter('application/zip'), { level: 0, dataDescriptor: false, useWebWorkers: false });
  await writer.add(manifestPath, new TextReader(manifest), { signal });
  const sources = [...parts, ...listed.map(({ id }) => ['assets/' + id, assets.get(id).blob])];
  const total = sources.reduce((bytes, [, blob]) => bytes + blob.size, 0);
  let read = 0;
  onProgress?.({ phase: 'drawing-archive-assets', value: read, max: total });
  for (const [path, blob] of sources) {
    signal?.throwIfAborted();
    await writer.add(path, new BlobReader(blob), {
      signal,
      onprogress: onProgress ? (loaded) => onProgress({ phase: 'drawing-archive-assets', value: read + loaded, max: total })
        : undefined,
    });
    read += blob.size;
  }
  onProgress?.({ phase: 'drawing-archive-finish' });
  return writer.close();
}

function readEntry(record, fallbackKind, fallbackName, aliases, keepPageLinks = false) {
  const kind = fallbackKind ?? record.kind;
  if (!['project', 'template', 'symbol'].includes(kind)) throw new Error('Unsupported library entry.');
  const drawing = readDiagramRecord({ format: 'strata-diagram', version: 1, ...boardContent(record) });
  const { objects } = drawing;
  if (kind === 'symbol' && (objects.length !== 1 || !['shape', 'image', 'ink'].includes(objects[0].kind))) throw new Error('Invalid custom shape.');
  for (const item of objects) {
    if (!item.asset) continue;
    const attachment = aliases.get(item.asset);
    if (!attachment || attachment.kind !== (item.kind === 'image' ? 'image' : 'workbook')) throw new Error('A drawing attachment is missing or invalid.');
    item.asset = attachment.id;
  }
  return { kind, name: displayName(record.name, fallbackName), ...drawing,
    objects: keepPageLinks ? objects : withoutDrawingPageLinks(objects), settings: readBoardSettings(record.settings) };
}

function readPage(page, fallbackName, aliases) {
  return { id: page.id, name: cleanPageName(page.name),
    ...boardContent(readEntry(page, 'project', fallbackName, aliases, true)),
    ...(page.backgroundPageId && { backgroundPageId: page.backgroundPageId }) };
}

async function loadAttachment(info, reader, signal) {
  if (!info || !attachmentId(info.id) || !Number.isSafeInteger(info.size) || info.size < 0) throw new Error('Invalid attachment manifest.');
  const entry = reader.get('assets/' + info.id);
  if (!entry || entry.directory || entry.encrypted || entry.uncompressedSize !== info.size) throw new Error('A drawing attachment is incomplete.');
  const name = typeof info.name === 'string' && info.name.length <= 260 && info.name.trim() ? info.name : 'Attachment';
  if (info.kind === 'workbook' && !bookFormat(name)) throw new Error('Invalid workbook attachment.');
  if (info.kind === 'image' && (!['image/png', 'image/jpeg'].includes(info.mime) ||
      ![info.width, info.height].every((value) => Number.isInteger(value) && value > 0 && value <= 4096))) throw new Error('Invalid image attachment.');
  if (!['workbook', 'image'].includes(info.kind)) throw new Error('Unsupported attachment type.');
  const blob = await entry.getData(new BlobWriter(info.mime), { signal, checkCrc32: true, useWebWorkers: false });
  if (info.kind === 'image') {
    const bytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    const valid = info.mime === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 : [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
    if (!valid) throw new Error('An embedded image has an invalid signature.');
  }
  return { id: localId(), kind: info.kind, name, blob, width: info.width, height: info.height };
}

function readableZipEntry(entry, limit) {
  return entry && !entry.directory && !entry.encrypted && Number.isSafeInteger(entry.uncompressedSize) &&
    entry.uncompressedSize > 0 && entry.uncompressedSize <= limit;
}

async function readJsonZipEntry(entry, signal) {
  const chunks = [];
  let bytes = 0;
  await entry.getData(new WritableStream({ write(chunk) {
    signal?.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > entry.uncompressedSize) throw new Error('Invalid drawing package entry size.');
    chunks.push(chunk);
  } }), { signal, checkCrc32: true, useWebWorkers: false });
  if (bytes !== entry.uncompressedSize) throw new Error('Invalid drawing package entry size.');
  signal?.throwIfAborted();
  return JSON.parse(await new Blob(chunks).text());
}

function projectDrawingLayout(boards, parts) {
  let bytes = 0;
  return boards.map(({ objects }, boardIndex) => {
    if (!Array.isArray(objects) || objects.length > maxDiagramObjects) throw new Error('Invalid drawing part list.');
    return objects.map((size, partIndex) => {
      const entry = parts.get(boardPartPath(boardIndex, partIndex));
      if (!readableZipEntry(entry, drawingPartLimit) || size !== entry.uncompressedSize) {
        throw new Error('Missing or invalid drawing part.');
      }
      bytes += arrayPartBytes(size, partIndex);
      if (bytes > storageBudget) throw new Error('The drawing exceeds the editable file limit.');
      return entry;
    });
  });
}

async function readDrawingParts(entries, signal) {
  const objects = [];
  for (const entry of entries) {
    signal?.throwIfAborted();
    const fragment = await readJsonZipEntry(entry, signal);
    if (!Array.isArray(fragment) || !fragment.length || objects.length + fragment.length > maxDiagramObjects) {
      throw new Error('Invalid drawing part objects.');
    }
    objects.push(...fragment);
  }
  return objects;
}

async function readProject(raw, aliases, fallbackName, multipage, layout, signal) {
  if (!multipage) {
    const board = layout ? { ...raw, objects: await readDrawingParts(layout[0], signal) } : raw;
    return readEntry(board, 'project', fallbackName, aliases);
  }
  const pages = [];
  for (const [index, page] of raw.pages.entries()) {
    const board = layout ? { ...page, objects: await readDrawingParts(layout[index], signal) } : page;
    pages.push(readPage(board, fallbackName, aliases));
  }
  return { kind: 'project', name: displayName(raw.name, fallbackName), activePageId: raw.activePageId, pages };
}

export async function openDrawingFile(file, signal) {
  const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  signal?.throwIfAborted();
  const zip = header[0] === 0x50 && header[1] === 0x4b;
  let reader;
  try {
    const parts = new Map();
    let raw;
    if (zip) {
      reader = new ZipReader(new BlobReader(file));
      for await (const entry of reader.getEntriesGenerator({ signal })) {
        if (parts.has(entry.filename) || parts.size >= directoryLimit) throw new Error('Invalid drawing package directory.');
        parts.set(entry.filename, entry);
      }
      const manifest = parts.get(manifestPath);
      if (!readableZipEntry(manifest, manifestLimit)) throw new Error('Missing or oversized drawing manifest.');
      raw = await readJsonZipEntry(manifest, signal);
    } else {
      if (file.size > manifestLimit) throw new Error('The drawing manifest exceeds 24 MiB.');
      raw = JSON.parse(await file.text());
    }
    const type = Object.keys(formats).find((key) => formats[key] === raw?.format);
    const segmented = type === 'project' && raw.version === 3 && zip;
    const multipage = type === 'project' && (raw.version === 2 || segmented && raw.pages !== undefined);
    if (!type || !segmented && !multipage && (raw.version !== 1 || raw.pages !== undefined)) throw new Error('Unsupported FellowEra drawing file.');
    if (multipage) validatePageList(raw.pages, raw.activePageId);
    const layout = segmented ? projectDrawingLayout(multipage ? raw.pages : [raw], parts) : null;
    const aliases = new Map();
    let expandedBytes = 0;
    for (const info of raw.assets ?? []) {
      signal?.throwIfAborted();
      expandedBytes += info.size;
      if (!zip || aliases.has(info.id) || expandedBytes > Math.max(storageBudget, file.size)) throw new Error('Invalid or oversized drawing attachments.');
      aliases.set(info.id, await loadAttachment(info, parts, signal));
    }
    const fallbackName = file.name.replace(/\.[^.]+$/, '');
    const entries = type === 'library' ? raw.entries.map((item) => readEntry(item, undefined, fallbackName, aliases)) :
      [type === 'project' ? await readProject(raw, aliases, fallbackName, multipage, layout, signal) : readEntry(raw, type, fallbackName, aliases)];
    if (type === 'library' && entries.some(({ kind }) => kind === 'project')) throw new Error('Projects open separately from a library backup.');
    const assets = new Map([...aliases.values()].map((asset) => [asset.id, asset]));
    signal?.throwIfAborted();
    return { type, entries, assets, favorites: favoriteShapes(raw.favorites) };
  } finally { await reader?.close(); }
}
