import { PDFArray, PDFBool, PDFDict, PDFName, PDFNull, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { readBlobBytes } from '../shared/io.js';
import { fitsCanvas, jpegGeometry, readRaster, unwrapAsciiJpeg } from './compression-images.js';
import { paintedImageRefs } from './edit/page-images.js';
import { decodeBoundedDct, hasBoundedDctFrame } from './embedded-image-dct.js';
import { embeddedPngPlaneByteLimit, encodeEmbeddedPng } from './embedded-image-png.js';
import { embeddedImagePdfLimit } from './engine-limits.js';
import { loadRewritablePdf } from './rewritable-pdf.js';

const name = PDFName.of;
const unsupported = (reason) => ({ status: 'unsupported', reason });
const unsupportedPage = (reason) => ({ ...unsupported(reason), images: [] });
const incompatibleImageKeys = ['Mask', 'SMaskInData', 'Alternates', 'OC',
  'F', 'FFilter', 'FDecodeParms', 'Matte', 'OPI'];
const predictorKeys = new Set(['Predictor', 'Columns', 'Colors', 'BitsPerComponent'].map(name));
// ISO 32000-1 §7.4.4.4. PNG prediction stores the filter in each row.
const flatePredictors = [1, 10, 11, 12, 13, 14, 15];
const packedFlatePredictors = [1, 15];

function pdfNumber(dict, key, fallback) {
  const value = dict.lookup(name(key));
  // A missing key may use a default. A broken reference must not.
  if (value === undefined && !dict.has(name(key))) return fallback;
  return value instanceof PDFNumber ? value.asNumber() : NaN;
}

function ordinaryFrame(object, bitsPerComponent = 8) {
  if (!(object instanceof PDFRawStream)) return null;
  const { dict } = object;
  if (dict.lookup(name('Subtype')) !== name('Image') || pdfNumber(dict, 'BitsPerComponent') !== bitsPerComponent ||
      (dict.has(name('ImageMask')) && dict.lookup(name('ImageMask')) !== PDFBool.False) ||
      incompatibleImageKeys.some((key) => dict.has(name(key)))) return null;
  const width = pdfNumber(dict, 'Width');
  const height = pdfNumber(dict, 'Height');
  return fitsCanvas(width, height) ? { width, height } : null;
}

function imageEncoding(dict, allowFlateRefs = false) {
  const storedFilter = dict.get(name('Filter'));
  const filter = dict.lookup(name('Filter'));
  const parameters = dict.get(name('DecodeParms'));
  const hasParameters = dict.has(name('DecodeParms'));
  if (allowFlateRefs) {
    // A single Flate filter may be stored by name or in a one-item array.
    // Resolve the matching parameter entry only at those two levels.
    const wrapped = filter instanceof PDFArray && filter.size() === 1;
    const codec = wrapped ? filter.lookup(0) : filter;
    if (codec === name('FlateDecode')) {
      let value = dict.lookup(name('DecodeParms'));
      if (wrapped && value instanceof PDFArray) {
        if (value.size() !== 1) return null;
        if (value.get(0) === PDFNull) return { filter: codec };
        value = value.lookup(0);
      }
      if (hasParameters && !(value instanceof PDFDict)) return null;
      return { filter: codec, parameters: value };
    }
  }
  if (!(filter instanceof PDFArray)) return { filter, parameters, hasParameters, literal: storedFilter === filter };

  if (filter.size() === 2 && filter.get(0) === name('ASCII85Decode') && filter.get(1) === name('DCTDecode')) {
    const defaultParameters = !hasParameters || parameters instanceof PDFArray &&
      parameters.size() === 2 && parameters.asArray().every((item) => item === PDFNull);
    return defaultParameters ? { filter: name('DCTDecode'), literal: true, ascii: '85' } : null;
  }
  if (filter.size() !== 1 || ![name('DCTDecode'), name('FlateDecode')].includes(filter.get(0))) return null;
  if (parameters instanceof PDFArray && parameters.size() !== 1) return null;
  const parameter = parameters instanceof PDFArray ? parameters.get(0) : parameters;
  return { filter: filter.get(0), literal: true, parameters: parameter === PDFNull ? undefined : parameter,
    hasParameters: parameter !== undefined && parameter !== PDFNull };
}

function jpegPayload(asset) {
  const bytes = asset.ascii ? unwrapAsciiJpeg(asset) : asset.bytes;
  return bytes && bytes.at(-2) === 255 && bytes.at(-1) === 217 &&
    jpegGeometry(bytes, asset.channels, asset.width, asset.height, true) ? bytes : null;
}

function originalJpeg(object, frame, allowGray, encoding) {
  const { dict } = object;
  const gray = dict.get(name('ColorSpace')) === name('DeviceGray');
  if (gray) {
    if (!allowGray || !encoding.literal || !defaultDecode(dict, 1) ||
        !grayJpegParameters(encoding, frame.width)) return null;
  } else if (dict.lookup(name('ColorSpace')) !== name('DeviceRGB') ||
      encoding.hasParameters || dict.has(name('Decode')) || dict.has(name('SMask'))) return null;
  const bytes = object.getContents();
  if (bytes.length < 2 || bytes.length > embeddedImagePdfLimit) return null;
  const asset = { format: 'jpeg', bytes, ascii: encoding.ascii, channels: gray ? 1 : 3, ...frame };
  // Keep the stored stream in the page index, including for ASCII85-wrapped JPEGs.
  return jpegPayload(asset) ? asset : null;
}

function defaultDecode(dict, channels, allowRefs = false) {
  if (!dict.has(name('Decode'))) return true;
  const decode = dict.lookup(name('Decode'));
  return decode instanceof PDFArray && decode.size() === channels * 2 &&
    decode.asArray().every((item, index) => {
      const value = allowRefs ? decode.lookup(index) : item;
      return value instanceof PDFNumber && value.asNumber() === index % 2;
    });
}

function grayJpegParameters({ hasParameters, parameters }, width) {
  if (!hasParameters) return true;
  // Tesseract also writes these neutral Flate predictor entries for its grayscale DCT streams.
  return parameters instanceof PDFDict && parameters.keys().length === predictorKeys.size &&
    pdfNumber(parameters, 'Predictor') === 1 && pdfNumber(parameters, 'Columns') === width &&
    pdfNumber(parameters, 'Colors') === 1 && pdfNumber(parameters, 'BitsPerComponent') === 8;
}

function flatePlane(object, color, width, channels, predictors = flatePredictors, bitsPerComponent = 8) {
  const { dict } = object;
  const allowRefs = bitsPerComponent === 8;
  const encoding = imageEncoding(dict, allowRefs);
  const space = allowRefs ? dict.lookup(name('ColorSpace')) : dict.get(name('ColorSpace'));
  if (space !== name(color) || encoding?.filter !== name('FlateDecode') ||
      (!allowRefs && !encoding.literal) || !defaultDecode(dict, channels, allowRefs)) return null;
  const { parameters } = encoding;
  let predictor = 1;
  if (parameters !== undefined) {
    if (!(parameters instanceof PDFDict) || parameters.keys().some((key) => !predictorKeys.has(key))) return null;
    predictor = pdfNumber(parameters, 'Predictor', 1);
    if (!predictors.includes(predictor) || pdfNumber(parameters, 'BitsPerComponent', 8) !== bitsPerComponent ||
        pdfNumber(parameters, 'Columns', predictor === 1 ? width : 1) !== width ||
        pdfNumber(parameters, 'Colors', predictor === 1 ? channels : 1) !== channels) return null;
  }
  const bytes = object.getContents();
  return bytes.length > 0 && bytes.length <= embeddedImagePdfLimit ? { bytes, predictor } : null;
}

function maskedDctPlane(object, width, height, encoding) {
  const { dict } = object;
  if (dict.get(name('ColorSpace')) !== name('DeviceRGB') || !encoding.literal || encoding.ascii ||
      encoding.hasParameters || !defaultDecode(dict, 3)) return null;
  const bytes = object.getContents();
  return hasBoundedDctFrame(bytes, width, height) ? { bytes } : null;
}

function transparentPng(object, frame, dct, encoding) {
  const { width, height } = frame;
  if (!(object.dict.get(name('SMask')) instanceof PDFRef)) return null;
  const mask = object.dict.lookup(name('SMask'));
  const maskFrame = ordinaryFrame(mask);
  if (maskFrame?.width !== width || maskFrame.height !== height || mask.dict.has(name('SMask'))) return null;
  const alpha = flatePlane(mask, 'DeviceGray', width, 1);
  if (!alpha) return null;
  const color = dct ? maskedDctPlane(object, width, height, encoding) : flatePlane(object, 'DeviceRGB', width, 3);
  return color ? { format: 'png', color, alpha, dct, ...frame } : null;
}

function group4Plane(object, { width, height }) {
  const { dict } = object;
  const filter = dict.get(name('Filter'));
  const direct = filter === name('CCITTFaxDecode');
  const wrapped = filter instanceof PDFArray && filter.size() === 1 && filter.get(0) === name('CCITTFaxDecode');
  if ((!direct && !wrapped) || dict.get(name('ColorSpace')) !== name('DeviceGray') || !defaultDecode(dict, 1)) return null;
  const rawParameters = dict.get(name('DecodeParms'));
  const parameters = direct ? rawParameters :
    rawParameters instanceof PDFArray && rawParameters.size() === 1 ? rawParameters.get(0) : null;
  if (!(parameters instanceof PDFDict) || pdfNumber(parameters, 'K') !== -1 ||
      pdfNumber(parameters, 'Columns') !== width) return null;

  const count = parameters.keys().length;
  let container;
  if (direct) {
    // Ghostscript writes only K and Columns. Tesseract adds unused predictor fields.
    const strip = count === 2;
    if (!strip && (count !== 5 || pdfNumber(parameters, 'Predictor') !== 1 ||
        pdfNumber(parameters, 'Colors') !== 1 || pdfNumber(parameters, 'BitsPerComponent') !== 1)) return null;
    container = strip ? 'strip' : 'fax';
  } else {
    if (count !== 4 || pdfNumber(parameters, 'Rows') !== height ||
        parameters.get(name('BlackIs1')) !== PDFBool.True) return null;
    container = 'pillow';
  }
  const bytes = object.getContents();
  return bytes.length > 0 && bytes.length <= embeddedImagePdfLimit ?
    { bytes, group4: { blackIs1: wrapped, container } } : null;
}

function packedGrayPng(object) {
  const frame = ordinaryFrame(object, 1);
  if (!frame || object.dict.has(name('SMask')) || frame.width * frame.height * 4 > embeddedPngPlaneByteLimit) return null;
  const color = flatePlane(object, 'DeviceGray', frame.width, 1, packedFlatePredictors, 1) ?? group4Plane(object, frame);
  return color ? { format: 'png', color, channels: 1, packed: true, ...frame } : null;
}

function imageAsset(object, allowPng, allowGray) {
  const frame = ordinaryFrame(object);
  if (!frame) return allowPng ? packedGrayPng(object) : null;
  const encoding = imageEncoding(object.dict, true);
  if (!encoding) return null;
  const dct = encoding.filter === name('DCTDecode');
  const masked = object.dict.has(name('SMask'));
  if (dct && !masked) return originalJpeg(object, frame, allowGray, encoding);
  const { width, height } = frame;
  if (!allowPng || (!dct && encoding.filter !== name('FlateDecode')) || width * height * 4 > embeddedPngPlaneByteLimit) return null;
  if (masked) return transparentPng(object, frame, dct, encoding);
  const gray = object.dict.lookup(name('ColorSpace')) === name('DeviceGray');
  const channels = gray ? 1 : 3;
  const color = flatePlane(object, gray ? 'DeviceGray' : 'DeviceRGB', width, channels);
  return color ? { format: 'png', color, channels, ...frame } : null;
}

async function reconstructedPng({ color, alpha, dct, channels = 3, packed, width, height }, signal) {
  try {
    const mask = alpha ? await readRaster(alpha.bytes, width, height, 1, alpha.predictor, true, signal) : null;
    // PNG prediction operates on bytes even when a grayscale row uses one bit per sample.
    const rowWidth = packed ? Math.ceil(width / 8) : width;
    let samples;
    if (color.group4) {
      const { decodeStrictGroup4 } = await import('./embedded-image-group4.js');
      ({ packed: samples } = await decodeStrictGroup4(color.bytes, { width, height, ...color.group4 }, signal));
    } else {
      samples = dct ? await decodeBoundedDct(color.bytes, width, height, signal) :
        await readRaster(color.bytes, rowWidth, height, channels, color.predictor, true, signal);
    }
    let rgb = samples;
    if (channels === 1) {
      rgb = new Uint8Array(width * height * 3);
      for (let row = 0; row < height; row++) {
        const input = row * rowWidth;
        const output = row * width * 3;
        for (let column = 0; column < width; column++) {
          const sample = packed ? ((samples[input + (column >>> 3)] >>> (7 - (column & 7))) & 1) * 255 :
            samples[input + column];
          const offset = output + column * 3;
          rgb[offset] = sample;
          rgb[offset + 1] = sample;
          rgb[offset + 2] = sample;
        }
      }
    }
    const bytes = await encodeEmbeddedPng(rgb, mask, width, height, signal);
    return { status: 'ready', width, height, format: 'png', hasAlpha: mask !== null, bytes };
  } catch {
    signal?.throwIfAborted();
    return unsupported('encoding');
  }
}

function pageHasRedaction(page) {
  return page.node.Annots()?.asArray().some((ref) => {
    const annotation = page.node.context.lookup(ref);
    return annotation instanceof PDFDict && annotation.lookup(name('Subtype')) === name('Redact');
  });
}

function embeddedImageSession(pdf) {
  const pages = pdf.getPages();
  const assets = new Map();
  return {
    status: 'ready',
    pages: pages.length,
    scan(number) {
      if (!Number.isSafeInteger(number) || number < 1 || number > pages.length) return unsupportedPage('selection');
      const page = pages[number - 1];
      try {
        const colors = page.node.Resources()?.lookupMaybe(name('ColorSpace'), PDFDict);
        if (colors?.has(name('DefaultRGB')) || pageHasRedaction(page)) return unsupportedPage('layout');
        const allowGray = !colors?.has(name('DefaultGray'));
        const allowPng = allowGray && typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
        const { refs, skipped } = paintedImageRefs(page);
        const images = new Map();
        let unsupportedImage = false;
        for (const ref of new Set(refs)) {
          if (!(ref instanceof PDFRef)) { unsupportedImage = true; continue; }
          const id = 'image-' + ref.objectNumber + '-' + ref.generationNumber;
          let asset = assets.get(id);
          if (asset === undefined) {
            asset = imageAsset(pdf.context.lookup(ref), allowPng, allowGray);
            if (asset || allowPng) assets.set(id, asset);
          }
          if (!asset || (!allowPng && asset.format === 'png') || (!allowGray && asset.channels === 1)) {
            unsupportedImage = true;
            continue;
          }
          images.set(id, { id, width: asset.width, height: asset.height, format: asset.format,
            ...(asset.format === 'png' && { hasAlpha: Boolean(asset.alpha) }) });
        }
        const reason = skipped ? 'layout' : unsupportedImage ? 'encoding' : null;
        if (reason && !images.size) return unsupportedPage(reason);
        return { status: reason ? 'partial' : images.size ? 'ready' : 'empty', images: [...images.values()], ...(reason && { reason }) };
      } catch {
        return unsupportedPage('layout');
      }
    },
    load(id, signal) {
      signal?.throwIfAborted();
      const asset = assets.get(id);
      if (!asset) return unsupported('selection');
      if (asset.format === 'png') return reconstructedPng(asset, signal);
      const { width, height, format } = asset;
      const bytes = asset.ascii ? jpegPayload(asset) : asset.bytes;
      if (!bytes) return unsupported('encoding');
      signal?.throwIfAborted();
      // The worker transfers this one payload. Keep the document's stream usable.
      return { status: 'ready', width, height, format, bytes: new Uint8Array(bytes) };
    },
  };
}

export async function openEmbeddedImages({ file, allowCopy } = {}, progress) {
  if (allowCopy !== true) return unsupported('permission');
  if (!Number.isSafeInteger(file?.size) || file.size <= 0 || file.size > embeddedImagePdfLimit) return unsupported('size');
  try {
    const bytes = await readBlobBytes(file, progress && ((read, total) => progress({ read, total })));
    const { status, pdf } = await loadRewritablePdf(bytes);
    return status === 'ready' ? embeddedImageSession(pdf) : unsupported(status);
  } catch {
    return unsupported('unreadable');
  }
}
