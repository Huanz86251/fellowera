import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRawStream } from 'pdf-lib';
import { fitsCanvas, recodeImage, reducesImageSize, unwrapAsciiJpeg } from './compression-images.js';
import { packPdfStreams } from './compression-streams.js';
import { imageDetailRisk } from './compression-detail.js';
import { walkPdfObjects } from './pdf-object-graph.js';
import { readPdfXmp } from './pdf-xmp.js';
import { declaredProfile } from './xmp-packet.js';
import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const rawMaskPassByteLimit = 16 * 1024 * 1024;
const value = (dict, key) => dict.lookup(name(key));
const integer = (dict, key, fallback) => {
  const item = value(dict, key);
  return item === undefined || item === PDFNull ? fallback : item instanceof PDFNumber ? item.asNumber() : NaN;
};
const exists = (dict, key) => {
  const item = value(dict, key);
  return item !== undefined && item !== PDFNull;
};

function resourceObjects(context, pending) {
  const seen = new Set();
  while (pending.length) {
    const current = context.lookup(pending.pop());
    if (!current || seen.has(current)) continue;
    seen.add(current);
    if (current instanceof PDFRawStream) pending.push(current.dict.get(name('Resources')));
    else if (current instanceof PDFDict) {
      for (const [key, item] of current.entries()) if (key !== name('Parent') && key !== name('P')) pending.push(item);
    } else if (current instanceof PDFArray) pending.push(...current.asArray());
  }
  return seen;
}

function graphicsMaskGroups(context) {
  const groups = new Set();
  walkPdfObjects(context, (object) => {
    const states = object instanceof PDFDict && value(object, 'ExtGState');
    if (!(states instanceof PDFDict)) return;
    for (const entry of states.values()) {
      const state = context.lookup(entry);
      const mask = state instanceof PDFDict && value(state, 'SMask');
      if (!(mask instanceof PDFDict) || ![name('Luminosity'), name('Alpha')].includes(value(mask, 'S'))) continue;
      const group = value(mask, 'G');
      if (group instanceof PDFRawStream && value(group.dict, 'Subtype') === name('Form')) groups.add(group);
    }
  });
  return [...groups];
}

function inheritsPageResources(object) {
  const dict = object instanceof PDFRawStream ? object.dict : object;
  return dict instanceof PDFDict && [name('Form'), name('Type3')].includes(value(dict, 'Subtype')) &&
    !(value(dict, 'Resources') instanceof PDFDict);
}

// Keep the original image-mask and appearance guards separate from graphics-state mask resources.
function protectedImages(pdf, objects) {
  const { context } = pdf;
  const pending = [];
  for (const [, object] of objects) {
    if (object instanceof PDFDict) pending.push(object.get(name('AP')));
    if (object instanceof PDFRawStream) pending.push(object.dict.get(name('SMask')), object.dict.get(name('Mask')));
  }
  const groups = graphicsMaskGroups(context);
  const protectedMasks = resourceObjects(context, [...groups]);
  if ([...protectedMasks].some(inheritsPageResources)) {
    // A resource-less Form in a mask can read images from the containing page.
    for (const { node } of pdf.getPages()) {
      const scope = [node.Resources()];
      for (const ref of node.Annots()?.asArray() ?? []) {
        const annotation = context.lookup(ref);
        if (annotation instanceof PDFDict) scope.push(annotation.get(name('AP')));
      }
      const reachable = resourceObjects(context, scope);
      if (groups.some((group) => reachable.has(group))) {
        for (const object of reachable) protectedMasks.add(object);
      }
    }
  }
  return { protectedObjects: resourceObjects(context, pending), protectedMasks };
}

function classifyImage(object, options) {
  const dict = object.dict;
  if (['Mask', 'SMaskInData', 'ImageMask', 'Decode', 'Alternates', 'OPI', 'F', 'FFilter', 'Matte'].some((key) => exists(dict, key))) return null;
  const color = value(dict, 'ColorSpace');
  const channels = color === name('DeviceRGB') ? 3 : color === name('DeviceGray') ? 1 : 0;
  const width = integer(dict, 'Width');
  const height = integer(dict, 'Height');
  if (!channels || integer(dict, 'BitsPerComponent') !== 8) return null;
  // Large JPEGs can be decoded directly to a thumbnail. Never allocate a raw
  // full-resolution buffer or decouple a mask from its original dimensions.
  const large = !fitsCanvas(width, height);
  if (large && (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
    width > 65535 || height > 65535 || width * height > 160_000_000 || exists(dict, 'SMask') ||
    !options?.quality || !(options.edge > 0 && options.edge < Math.max(width, height)))) return null;
  const masked = exists(dict, 'SMask');
  if (masked) {
    const mask = value(dict, 'SMask');
    if (!(mask instanceof PDFRawStream) || value(mask.dict, 'Subtype') !== name('Image') ||
      value(mask.dict, 'ColorSpace') !== name('DeviceGray') || integer(mask.dict, 'BitsPerComponent') !== 8 ||
      integer(mask.dict, 'Width') !== width || integer(mask.dict, 'Height') !== height ||
      ['Matte', 'Mask', 'SMask', 'ImageMask', 'F', 'FFilter'].some((key) => exists(mask.dict, key))) return null;
    if (exists(mask.dict, 'Decode')) {
      const decode = value(mask.dict, 'Decode');
      if (!(decode instanceof PDFArray) || decode.size() !== 2 ||
        !decode.asArray().every((item, index) => {
          const stop = dict.context.lookup(item);
          return stop instanceof PDFNumber && stop.asNumber() === index;
        })) return null;
    }
  }
  const encoding = value(dict, 'Filter');
  const filters = encoding instanceof PDFArray ? encoding.asArray().map((item) => dict.context.lookup(item)) :
    encoding === undefined || encoding === PDFNull ? [] : [encoding];
  const parameters = value(dict, 'DecodeParms');
  const settings = parameters instanceof PDFArray ? parameters.asArray().map((item) => dict.context.lookup(item)) : [parameters];
  const empty = (item) => item === undefined || item === PDFNull || item instanceof PDFDict && !item.keys().length;
  const image = { bytes: object.getContents(), width, height, channels, masked, interpolated: exists(dict, 'Interpolate') };
  if (large && filters.at(-1) !== name('DCTDecode')) return null;
  if (!filters.length && settings.every(empty)) return { ...image, filter: 'raw', predictor: 1 };
  if (filters.at(-1) === name('DCTDecode') && settings.every(empty)) {
    if (filters.length === 1) return { ...image, filter: 'jpeg' };
    if (filters.length === 2) {
      if (filters[0] === name('FlateDecode')) return { ...image, filter: 'jpeg', wrapped: true };
      if (filters[0] === name('ASCII85Decode')) return { ...image, filter: 'jpeg', ascii: '85' };
      if (filters[0] === name('ASCIIHexDecode')) return { ...image, filter: 'jpeg', ascii: 'hex' };
    }
  }
  if (filters.length !== 1 || filters[0] !== name('FlateDecode')) return null;
  if (settings.every(empty)) return { ...image, filter: 'flate', predictor: 1 };
  const params = settings[0];
  if (!(params instanceof PDFDict) || !settings.slice(1).every(empty)) return null;
  const predictor = integer(params, 'Predictor', 1);
  if (predictor === 1) return { ...image, filter: 'flate', predictor };
  if (![2, 10, 11, 12, 13, 14, 15].includes(predictor) || integer(params, 'Columns', 1) !== width ||
    integer(params, 'Colors', 1) !== channels || integer(params, 'BitsPerComponent', 8) !== 8) return null;
  return { ...image, filter: 'flate', predictor };
}

function rawMaskSamples(object, remaining) {
  const { dict } = object;
  const bytes = object.getContents();
  if (bytes.length < 1024 || bytes.length > remaining || dict.get(name('ColorSpace')) !== name('DeviceGray') ||
      ['Filter', 'DecodeParms', 'FDecodeParms'].some((key) => dict.has(name(key)))) return;
  const image = classifyImage(object);
  if (image?.filter === 'raw' && !image.masked && bytes.length === image.width * image.height) return bytes;
}

function affectedPages(pdf, changed) {
  let firstPage, strongest, visible;
  if (!changed.size) return { firstPage };
  for (const risk of changed.values()) {
    if (risk && (!strongest || risk.score > strongest.score)) strongest = risk;
  }
  const { context } = pdf;
  const seen = new Set();
  pages: for (const [index, page] of pdf.getPages().entries()) {
    const pending = [page.node.Resources()];
    while (pending.length) {
      const resources = pending.pop();
      if (!(resources instanceof PDFDict) || seen.has(resources)) continue;
      seen.add(resources);
      const xobjects = value(resources, 'XObject');
      if (!(xobjects instanceof PDFDict)) continue;
      for (const ref of xobjects.values()) {
        if (changed.has(ref)) {
          firstPage ??= index + 1;
          if (!strongest) return { firstPage };
          const risk = changed.get(ref);
          if (risk && (!visible || risk.score > visible.score)) visible = { ...risk, page: index + 1 };
          if (visible?.score === strongest.score) break pages;
        }
        const object = context.lookup(ref);
        if (object instanceof PDFRawStream) pending.push(value(object.dict, 'Resources'));
      }
    }
  }
  // Prefer an inspectable page when a more aggressively reduced image
  // is not reachable through page resources.
  if (visible) return { firstPage: visible.page, detailRisk: { ...visible.detail, page: visible.page } };
  return { firstPage, ...(strongest && { detailRisk: { ...strongest.detail, page: undefined } }) };
}

export async function optimizePdf(bytes, { targetBytes, ...settings }, progress = () => {}, recode = recodeImage) {
  if (targetBytes === undefined) return compressPdfOnce(bytes, settings, progress, recode);
  if (!Number.isSafeInteger(targetBytes) || targetBytes <= 0) throw new TypeError('Invalid compression size limit.');
  if (bytes.byteLength <= targetBytes) return { status: 'already-within-limit' };

  const trials = [settings];
  if (settings.quality > 0) {
    for (const [quality, edge] of [[65, 1300], [48, 900], [40, 600]]) {
      const previous = trials.at(-1);
      const next = { ...previous, quality: Math.min(previous.quality, quality),
        edge: previous.edge > 0 ? Math.min(previous.edge, edge) : previous.edge };
      if (next.quality !== previous.quality || next.edge !== previous.edge) trials.push(next);
    }
  }

  let best, retries = 0;
  const run = (trial, attempt, attempts) => compressPdfOnce(bytes, trial,
    (step) => progress({ ...step, attempt, attempts }), recode);
  // Measure each complete copy from the original bytes. Successive rewrites would compound image loss.
  for (const [index, trial] of trials.entries()) {
    const attempt = index + 1 + retries;
    const result = await run(trial, attempt, trials.length + retries);
    if (result.imageFree) return result;
    if (result.status === 'same') {
      best ??= result;
      continue;
    }
    if (result.status !== 'smaller') return result;
    if (result.bytes.byteLength <= targetBytes) {
      if (index === 0 || result.bytes.byteLength === targetBytes) return result;
      return refineFit(trials[index - 1], trial, result, targetBytes, attempt, run);
    }
    if (!best?.bytes || result.bytes.byteLength < best.bytes.byteLength) best = result;
    // Limit extra attempts to one resolution per document.
    // If recovering faded ink narrowly missed the cap, try a lighter
    // pass before removing the extra contrast altogether.
    const boosted = result.stats.inkBoost && result.bytes.byteLength <= targetBytes * 2;
    const near = trial.quality >= 48 && result.bytes.byteLength <= targetBytes * 1.15;
    if (result.stats.sharpened && !retries && index < trials.length - 1 && (boosted || near)) {
      const options = [boosted ? { skipInkBoost: true } : { quality: trial.quality - 6 }];
      if (result.stats.inkRecovery && result.bytes.byteLength <= targetBytes * 1.25) {
        options.unshift({ lightInkBoost: true });
      }
      for (const option of options) {
        retries++;
        const alternative = await run({ ...trial, ...option }, attempt + retries, trials.length + options.length);
        if (alternative.status === 'smaller' && alternative.bytes.byteLength < best.bytes.byteLength) {
          best = alternative;
          if (best.bytes.byteLength <= targetBytes) return best;
        }
      }
    }
    // At the lowest setting, native scaling may be the only way to fit.
    if (result.stats.sharpened && index === trials.length - 1) {
      const native = await run({ ...trial, nativeScale: true }, attempt + 1, attempt + 1);
      if (native.status === 'smaller' && native.bytes.byteLength < best.bytes.byteLength) best = native;
    }
  }
  return best;
}

async function refineFit(oversized, fitting, best, targetBytes, completed, run) {
  const refinements = 2;
  // Probe gentler settings between the measured miss and fit. Encoded sizes can vary, so keep only verified fits.
  for (let probe = 1; probe <= refinements; probe++) {
    const quality = Math.floor((oversized.quality + fitting.quality) / 2);
    const edge = Math.floor((oversized.edge + fitting.edge) / 2);
    if (quality === fitting.quality && edge === fitting.edge) break;
    const trial = { ...fitting, quality, edge };
    const result = await run(trial, completed + probe, completed + refinements);
    if (result.status === 'smaller' && result.bytes.byteLength <= targetBytes) {
      fitting = trial;
      best = result;
      if (result.bytes.byteLength === targetBytes) break;
    } else oversized = trial;
  }
  return best;
}

async function compressPdfOnce(bytes, settings, progress, recode) {
  progress({ phase: 'read' });
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (!pdf) return { status };
  const pages = pdf.getPageCount();
  if (!pages) throw new Error('This PDF has no pages to compress.');
  const { context } = pdf;
  const objects = context.enumerateIndirectObjects();

  const images = objects.filter(([, object]) => object instanceof PDFRawStream && value(object.dict, 'Subtype') === name('Image'));
  const stats = { compressed: 0, resampled: 0, unsupported: 0 };
  const keptMask = () => { stats.masked = (stats.masked ?? 0) + 1; };
  const changed = new Map();
  if (images.length) {
    const { protectedObjects, protectedMasks } = protectedImages(pdf, objects);
    let remainingMaskBytes = rawMaskPassByteLimit;
    for (const [index, [ref, object]] of images.entries()) {
      if (index % 6 === 0) progress({ phase: 'images', done: index, total: images.length });
      const keepOriginalStream = protectedObjects.has(object);
      if (keepOriginalStream || protectedMasks.has(object)) {
        const samples = keepOriginalStream ? undefined : rawMaskSamples(object, remainingMaskBytes);
        if (!samples) { if (settings.quality) keptMask(); continue; }
        remainingMaskBytes -= samples.length;
        let packed;
        try { packed = context.flateStream(samples).getContents(); }
        catch { if (settings.quality) stats.unsupported++; continue; }
        if (packed.length + 72 >= samples.length) continue;
        const dict = object.dict.clone(context);
        dict.set(name('Filter'), name('FlateDecode'));
        context.assign(ref, PDFRawStream.of(dict, packed));
        stats.compressed++;
        continue;
      }
      const image = classifyImage(object, settings);
      if (!image) {
        if (settings.quality) {
          if (['Mask', 'SMask', 'ImageMask', 'SMaskInData'].some(key => exists(object.dict, key))) keptMask();
          else stats.unsupported++;
        }
        continue;
      }
      if (image.bytes.length < 1024 || !settings.quality && !image.ascii) continue;
      let result;
      let input = image;
      if (image.ascii) {
        const jpeg = unwrapAsciiJpeg(image);
        if (!jpeg) { stats.unsupported++; continue; }
        input = { ...image, bytes: jpeg };
        if (jpeg.length + 72 < image.bytes.length) result = { ...input, resized: false, lossy: false };
      }
      // Keep the existing alpha stream and do not resample a masked image.
      if (settings.quality && (!image.masked || image.filter !== 'jpeg')) {
        try {
          const next = await recode(input, image.masked ? { ...settings, edge: 0, recodeScans: false } : settings);
          if (next && reducesImageSize(next, result?.bytes.length ?? image.bytes.length)) result = next;
        } catch {
          if (!result) stats.unsupported++;
        }
      }
      if (!result) { if (settings.quality && image.masked) keptMask(); continue; }
      const dict = object.dict.clone(context);
      dict.set(name('Filter'), name(result.filter === 'jpeg' ? 'DCTDecode' : 'FlateDecode'));
      dict.set(name('Width'), PDFNumber.of(result.width));
      dict.set(name('Height'), PDFNumber.of(result.height));
      dict.delete(name('DecodeParms'));
      if (result.palette) {
        const colors = PDFHexString.of(Array.from(result.palette, byte => byte.toString(16).padStart(2, '0')).join(''));
        dict.set(name('ColorSpace'), context.obj([name('Indexed'), name('DeviceRGB'), result.palette.length / 3 - 1, colors]));
        dict.set(name('BitsPerComponent'), PDFNumber.of(result.bits));
      }
      if (result.filter === 'flate') dict.set(name('DecodeParms'), context.obj({
        Predictor: 15, Colors: image.channels, BitsPerComponent: 8, Columns: result.width,
      }));
      context.assign(ref, PDFRawStream.of(dict, result.bytes));
      changed.set(ref, imageDetailRisk(image, result, settings));
      stats.compressed++;
      if (result.sharpened) stats.sharpened = (stats.sharpened ?? 0) + 1;
      if (result.inkBoost) stats.inkBoost = true;
      if (result.inkRecovery) stats.inkRecovery = true;
      if (result.resized) stats.resampled++;
    }
  }
  progress({ phase: 'write' });
  await packPdfStreams(pdf, stats);
  const detail = images.length ? {} : { imageFree: true };
  // PDF/A-1 uses classic cross-references for both declared conformance levels.
  const archive = declaredProfile(readPdfXmp(pdf.catalog), 'archive');
  const output = await saveRewritablePdf(pdf, { useObjectStreams: archive?.part !== '1' });
  return output.byteLength < bytes.byteLength ? { status: 'smaller', bytes: output, stats, pages, ...detail,
    ...affectedPages(pdf, changed) } :
    { status: 'same', stats, ...detail };
}
