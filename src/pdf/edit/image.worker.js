import { balanceImage, paperBounds } from './image-math.js';
import { photoPaperSize, photoQuadIssue, rectifyPhoto } from './image-perspective.js';
import { findPaperCorners } from './paper-corners.js';
import { openPhotoBitmap } from './photo-input.js';
import { photoRowActivity } from '../photo-pagination.js';
import { recognitionRasterLimits } from '../ocr.js';

let source;
let splitSource;
let version = 0;

function release(canvas) {
  canvas.width = canvas.height = 0;
}

function closeSplit() {
  splitSource?.dispose?.();
  splitSource = undefined;
}

function scaledSize(width, height, pixels, edge = 5200, scaleCap = 1) {
  const scale = Math.min(scaleCap, edge / Math.max(width, height), Math.sqrt(pixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

function fullBounds(bitmap) {
  return { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
}

function raster(bitmap, bounds, canvas, pixels, edge, scaleCap) {
  const size = scaledSize(bounds.width, bounds.height, pixels, edge, scaleCap);
  const value = canvas(size.width, size.height);
  value.getContext('2d', { willReadFrequently: true }).drawImage(bitmap, bounds.x, bounds.y, bounds.width, bounds.height,
    0, 0, value.width, value.height);
  return value;
}

function preparePhoto(bitmap, settings, canvas, pixels) {
  const crop = settings?.crop;
  if (crop?.enabled && photoQuadIssue(crop.points)) throw new Error('Choose four separate corners around the document.');
  const logical = crop?.enabled ? photoPaperSize(crop.points, bitmap.width, bitmap.height, crop.aspect) : bitmap;
  let region = fullBounds(bitmap), points;
  if (crop?.enabled) {
    const xs = crop.points.map(([x]) => x * (bitmap.width - 1));
    const ys = crop.points.map(([, y]) => y * (bitmap.height - 1));
    const x = Math.floor(Math.min(...xs)), y = Math.floor(Math.min(...ys));
    region = { x, y, width: Math.ceil(Math.max(...xs)) + 1 - x, height: Math.ceil(Math.max(...ys)) + 1 - y };
    points = crop.points.map((_, index) => [(xs[index] - x) / (region.width - 1), (ys[index] - y) / (region.height - 1)]);
  }
  const input = raster(bitmap, region, canvas, pixels);
  let image = input.getContext('2d').getImageData(0, 0, input.width, input.height);
  if (points) {
    const corrected = rectifyPhoto(image.data, image.width, image.height, points, crop.aspect, pixels);
    image = new ImageData(corrected.data, corrected.width, corrected.height);
  }
  balanceImage(image.data, image.width, image.height, settings);
  let output = canvas(image.width, image.height);
  output.getContext('2d').putImageData(image, 0, 0);
  const bounds = settings?.trim ? paperBounds(image.data, image.width, image.height) : fullBounds(image);
  if (bounds.width !== image.width || bounds.height !== image.height) {
    const trimmed = canvas(bounds.width, bounds.height);
    trimmed.getContext('2d').drawImage(output, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
    output = trimmed;
  }
  const turn = settings?.rotation ?? 0;
  const sideways = turn % 180 !== 0;
  const logicalWidth = logical.width * bounds.width / image.width;
  const logicalHeight = logical.height * bounds.height / image.height;
  if (turn) {
    const rotated = canvas(sideways ? output.height : output.width, sideways ? output.width : output.height);
    const draw = rotated.getContext('2d');
    draw.translate(rotated.width / 2, rotated.height / 2);
    draw.rotate(turn * Math.PI / 180);
    draw.drawImage(output, -output.width / 2, -output.height / 2);
    output = rotated;
  }
  return { output, logicalWidth: sideways ? logicalHeight : logicalWidth, logicalHeight: sideways ? logicalWidth : logicalHeight };
}

async function encode(canvas, format) {
  let opaque = format === 'jpeg';
  if (opaque) {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    for (let offset = 3; offset < data.length; offset += 4) {
      if (data[offset] !== 255) { opaque = false; break; }
    }
  }
  return canvas.convertToBlob(opaque ? { type: 'image/jpeg', quality: .92 } : { type: 'image/png' });
}

const recognitionScaleCap = (width) => Math.max(1, Math.min(2, 1600 / width));

async function encodeRecognition(bitmap) {
  const draw = bitmap.getContext('2d');
  draw.resetTransform();
  draw.globalCompositeOperation = 'destination-over';
  draw.fillStyle = '#fff';
  draw.fillRect(0, 0, bitmap.width, bitmap.height);
  return { blob: await encode(bitmap), width: bitmap.width, height: bitmap.height };
}

// Read only the rows for this sheet. A quarter turn swaps the source window's
// axes, so rotating an unedited capture still does not need a full canvas.
function drawBand(bitmap, turn, start, end, width, height, canvas) {
  const band = canvas(width, height);
  const draw = band.getContext('2d', { willReadFrequently: true });
  const rows = end - start;
  if (turn === 90 || turn === 270) {
    const left = turn === 90 ? start : bitmap.width - end;
    if (turn === 90) draw.setTransform(0, 1, -1, 0, width, 0);
    else draw.setTransform(0, -1, 1, 0, 0, height);
    draw.drawImage(bitmap, left, 0, rows, bitmap.height, 0, 0, height, width);
  } else {
    if (turn === 180) draw.setTransform(-1, 0, 0, -1, width, height);
    const top = turn === 180 ? bitmap.height - end : start;
    draw.drawImage(bitmap, 0, top, bitmap.width, rows, 0, 0, width, height);
  }
  return band;
}

function openSplit(bitmap, settings, canvas, retain) {
  const direction = settings?.rotation ?? 0;
  if (!settings?.crop?.enabled && !settings?.trim && !settings?.balance && !settings?.paper && !settings?.sharpness &&
    [0, 90, 180, 270].includes(direction)) {
    const sideways = direction % 180 !== 0;
    const width = sideways ? bitmap.height : bitmap.width;
    const height = sideways ? bitmap.width : bitmap.height;
    return { bitmap, turn: direction, width, height, logicalWidth: width, logicalHeight: height, nativeBands: true };
  }
  const { output, logicalWidth, logicalHeight } = preparePhoto(bitmap, settings, canvas, 10_000_000);
  retain(output);
  // The corrected image is now the split source. Release the original decode.
  bitmap.close();
  source = undefined;
  return { bitmap: output, turn: 0, width: output.width, height: output.height, logicalWidth, logicalHeight,
    nativeBands: false, dispose: () => release(output) };
}

self.onmessage = async ({ data: { id, action, payload } }) => {
  const { file, settings, preview, thumbnail, format, analyze, overview, start, end, rowLimit, seam, recognition } = payload;
  const sequence = file ? ++version : version;
  const canvases = new Set();
  const canvas = (width, height) => {
    const value = new OffscreenCanvas(width, height);
    canvases.add(value);
    return value;
  };
  try {
    if (file) {
      closeSplit();
      source?.close();
      source = undefined;
      const bitmap = await openPhotoBitmap(file);
      if (sequence !== version) { bitmap.close(); throw new DOMException('Image replaced.', 'AbortError'); }
      source = bitmap;
    }
    let value;
    if (action === 'split-close') {
      closeSplit();
      source?.close();
      source = undefined;
      value = true;
    } else if (action === 'split-band') {
      if (!splitSource || ![start, end, rowLimit].every(Number.isInteger) || start < 0 || end <= start ||
        end > splitSource.height || rowLimit < end - start) throw new Error('Review a valid photo section first.');
      const { bitmap, turn, width } = splitSource;
      const size = scaledSize(width, rowLimit, preview ? 1_200_000 : 10_000_000, preview ? 1400 : 5200);
      const bandHeight = Math.max(1, Math.floor(size.height * (end - start) / rowLimit));
      const band = drawBand(bitmap, turn, start, end, size.width, bandHeight, canvas);
      value = { blob: await encode(band, format), width: band.width, height: band.height };
      if (recognition) {
        if (![recognition.start, recognition.end].every(Number.isInteger) || recognition.start < start ||
          recognition.end > end || recognition.start >= recognition.end) throw new Error('The recognition rows are outside this page.');
        const { pixels, edge } = recognitionRasterLimits;
        const sample = scaledSize(width, recognition.end - recognition.start, pixels, edge, recognitionScaleCap(width));
        const scan = drawBand(bitmap, turn, recognition.start, recognition.end, sample.width, sample.height, canvas);
        value.scan = await encodeRecognition(scan);
      }
      if (preview && seam && seam.start >= 0 && seam.end <= splitSource.height && seam.end > seam.start) {
        const detail = scaledSize(width, seam.end - seam.start, 560_000, 1120);
        const strip = drawBand(bitmap, turn, seam.start, seam.end, detail.width, detail.height, canvas);
        value.seam = await encode(strip);
      }
    } else {
      if (!source) throw new Error('Choose a readable image first.');
      const bitmap = source;
      if (action === 'split-open') {
        closeSplit();
        splitSource = openSplit(bitmap, settings, canvas, (retained) => canvases.delete(retained));
        const { width, height, logicalWidth, logicalHeight, nativeBands, turn, bitmap: prepared } = splitSource;
        value = { width, height, logicalWidth, logicalHeight, nativeBands };
        if (analyze) {
          const sample = drawBand(prepared, turn, 0, height, Math.min(192, width), Math.min(8192, height), canvas);
          const data = sample.getContext('2d').getImageData(0, 0, sample.width, sample.height);
          value.activity = photoRowActivity(data.data, sample.width, sample.height);
        }
        if (overview) {
          const size = scaledSize(width, height, 120_000, 1800);
          const small = drawBand(prepared, turn, 0, height, size.width, size.height, canvas);
          value.overview = await encode(small);
        }
      } else if (action === 'detect') {
        const small = raster(bitmap, fullBounds(bitmap), canvas, 900_000, 960);
        const data = small.getContext('2d').getImageData(0, 0, small.width, small.height);
        value = small.width < 3 || small.height < 3 ? { corners: null } : findPaperCorners(data.data, small.width, small.height);
      } else if (action === 'process') {
        const sourceWidth = bitmap.width, sourceHeight = bitmap.height;
        let original, originalWidth, originalHeight;
        if (file && preview && !thumbnail) {
          const picture = raster(bitmap, fullBounds(bitmap), canvas, 1_200_000);
          original = await encode(picture);
          originalWidth = picture.width;
          originalHeight = picture.height;
        }
        if (sequence !== version) throw new DOMException('Image replaced.', 'AbortError');
        const pixels = thumbnail ? 120_000 : preview ? 1_200_000 : 10_000_000;
        const { output, logicalWidth, logicalHeight } = preparePhoto(bitmap, settings, canvas, pixels);
        value = { blob: await encode(output, format), original, originalWidth, originalHeight, sourceWidth, sourceHeight,
          width: output.width, height: output.height, logicalWidth, logicalHeight };
        if (recognition) {
          const { pixels: scanPixels, edge } = recognitionRasterLimits;
          value.scan = await encodeRecognition(raster(output, fullBounds(output), canvas, scanPixels, edge, recognitionScaleCap(output.width)));
        }
      } else throw new Error('Unknown photo processing request.');
    }
    if (sequence !== version) throw new DOMException('Image replaced.', 'AbortError');
    self.postMessage({ id, value });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  } finally {
    for (const value of canvases) release(value);
  }
};
