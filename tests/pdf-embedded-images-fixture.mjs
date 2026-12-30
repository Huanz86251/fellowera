import { deflateSync } from 'node:zlib';
import { clip, concatTransformationMatrix, degrees, drawObject, endPath, PDFDocument, popGraphicsState,
  PDFRawStream, pushGraphicsState, rectangle } from 'pdf-lib';

// Two JPEGs generated from synthetic RGB pixel grids. The 96 × 64 image also appears in the independent extraction fixture.
const inspectionJpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAgMDAwMDBAcFBAQEBAkGBwUHCgkLCwoJCgoMDREODAwQDAoKDhQP' +
  'EBESExMTCw4UFhQSFhESExL/2wBDAQMDAwQEBAgFBQgSDAoMEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhIS' +
  'EhISEhISEhISEhISEhL/wAARCABAAGADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAA' +
  'AgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6' +
  'Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG' +
  'x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREA' +
  'AgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5' +
  'OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPE' +
  'xcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8wodO9qvwad7Vsw6d7Vfg072rCNY58JmH' +
  'mY0Gne1X4dO9q2YNO9qvw6d7VvGsfT4TMPMx4NO9qvwad7Vswad7Vfg072rojWPp8JmHmY0One1X4NO9q2YdO9qvwad7VtGs' +
  'fT4TMPMxoNO9qvw6d7Vswad7Vfh072reNY+nwmYeZjw6d7Vfg072rZh072q/Bp3tW8ax9RhMw8zwCHTvar8Gne1bMOne1X4N' +
  'O9q+HjWP4CwmYeZjQad7Vfh072rZg072q/Dp3tW8ax9PhMw8zHg072q/Bp3tWzBp3tV+DTvat41j6fCZh5mNDp3tV+DTvatm' +
  'HTvar8Gne1bxrH0+EzDzMaDTvar8One1bMGne1X4dO9q3jWPp8JmHmY8One1X4NO9q2YdO9qvwad7VvGsfUYTMPM8Ah072q/' +
  'Bp3tWzDp3tV+DTvaviI1j+AsJmHmY0Gne1X4dO9q2YNO9qvw6d7VtGsfT4TMPMx4NO9qvwad7Vswad7Vfg072reNY+nwmYeZ' +
  'jQ6d7Vfg072rZh072q/Bp3tW8ax9PhMw8zGg072q/Dp3tWzBp3tWhDp3tW8ax9PhMw8zGh072q/Bp3tWzDp3tV+DTvat41j6' +
  'fCZh5ngEOne1X4NO9q2YdO9qvwad7V8PGsfwFhMw8zGg072q/Dp3tWzBp3tV+HTvat41j6jCZh5mPBp3tV+DTvatmDTvar8G' +
  'ne1bxrH0+EzDzMaHTvar8Gne1bMOne1X4NO9q3jWPp8JmHmY0Gne1aEOne1bEGne1aEOne1bxrH0+EzDzMaHTvar8Gne1bMO' +
  'ne1X4NO9q3jWPp8JmHmf/9k=', 'base64');
const referenceJpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAgMDAwMDBAcFBAQEBAkGBwUHCgkLCwoJCgoMDREODAwQDAoKDhQP' +
  'EBESExMTCw4UFhQSFhESExL/2wBDAQMDAwQEBAgFBQgSDAoMEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhISEhIS' +
  'EhISEhISEhISEhISEhL/wAARCAALABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAA' +
  'AgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6' +
  'Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG' +
  'x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREA' +
  'AgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5' +
  'OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPE' +
  'xcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCtqfwh6/uP0rlNT+EPX9x/47X2pqWlWnP7' +
  'iP8AKuU1TSrQZ/cJXh8Ocf4zTc/RuM/ELG+9uf/Z', 'base64');

// A 17 × 11 synthetic gray grid written by Pillow 13.0.0 as a one-component JPEG.
const grayJpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBAUEBAYFBQUGBgYHCQ4JCQgICRINDQoOFRIWFhUSFBQXGiEcFxgfGRQUHS' +
  'cdHyIjJSUlFhwpLCgkKyEkJST/wAALCAALABEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAA' +
  'AgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3OD' +
  'k6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLD' +
  'xMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/AK2jWSQ2scWmeVbaZ9kkiiiikYC6ikBRS8' +
  'YwzSPlHKyoVRHjQRyvLhpbyyuNR0a30a0t5biS7j83ZEhjWO++/CyB98cIL/u2KSbPLnh27RKad/a/+1WLJqNxFrU9uDGy' +
  'Jqt5agyRK7+TBYtJFHuILbFaVxtzgqdhygCitpGqXgmtLgzZuLmfw/czTsoMskk7l5mLkbvmZUyM4wiDoqgQ+a/941//2Q==', 'base64');

function draw(page, key, width, height, x, y) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(width, 0, 0, height, x, y),
    drawObject(key), popGraphicsState());
}

function maskedImage(pdf, { predictor, width, height }) {
  const pixels = width * height;
  const rgb = new Uint8Array(pixels * 3);
  const alpha = new Uint8Array(pixels);
  const rgba = new Uint8Array(pixels * 4);
  for (let pixel = 0; pixel < pixels; pixel++) {
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    const color = pixel * 3;
    rgb[color] = 180 - y;
    rgb[color + 1] = 14 + x;
    rgb[color + 2] = 230;
    alpha[pixel] = (x * 17 + y * 11) % 256;
    const at = pixel * 4;
    rgba[at] = rgb[color];
    rgba[at + 1] = rgb[color + 1];
    rgba[at + 2] = rgb[color + 2];
    rgba[at + 3] = alpha[pixel];
  }
  function stream(samples, channels, color, extra) {
    const dict = pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Filter: 'FlateDecode',
      Width: width, Height: height, BitsPerComponent: 8, ColorSpace: color, ...extra });
    let compressed;
    if (predictor === 12) {
      const stride = channels * width;
      const rows = new Uint8Array((stride + 1) * height);
      for (let row = 0; row < height; row++) {
        const at = row * (stride + 1);
        rows[at] = 2;
        for (let col = 0; col < stride; col++) {
          const index = row * stride + col;
          rows[at + 1 + col] = samples[index] - (row ? samples[index - stride] : 0);
        }
      }
      dict.set(pdf.context.obj('DecodeParms'), pdf.context.obj({ Predictor: 12, Columns: width, Colors: channels, BitsPerComponent: 8 }));
      compressed = deflateSync(rows);
    } else {
      if (predictor !== 1) throw new RangeError('The fixture supports plain Flate and Predictor 12.');
      compressed = deflateSync(samples);
    }
    return pdf.context.register(PDFRawStream.of(dict, compressed));
  }
  const mask = stream(alpha, 1, 'DeviceGray');
  return { ref: stream(rgb, 3, 'DeviceRGB', { SMask: mask }), rgba, width, height };
}

async function buildFixture(transparent) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const jpegs = [inspectionJpeg, referenceJpeg].map((bytes) => Uint8Array.from(bytes));
  const [inspection, reference] = await Promise.all(jpegs.map((bytes) => pdf.embedJpg(bytes)));
  const first = pdf.addPage([320, 430]);
  first.drawText('Inspection images', { x: 25, y: 390, size: 19 });
  const large = first.node.newXObject('Inspection', inspection.ref);
  const small = first.node.newXObject('Reference', reference.ref);
  draw(first, large, 100, 68, 25, 245);
  draw(first, small, 64, 44, 170, 245);
  draw(first, large, 75, 50, 30, 140);
  let samples;
  if (transparent) {
    const { ref, ...expected } = maskedImage(pdf, transparent);
    draw(first, first.node.newXObject('SoftMask', ref), 100, 61, 170, 140);
    samples = expected;
  }

  const rotated = pdf.addPage([320, 430]);
  rotated.setRotation(degrees(90));
  rotated.setCropBox(14, 20, 285, 390);
  draw(rotated, rotated.node.newXObject('Shared', inspection.ref), 150, 100, 60, 200);

  const clipped = pdf.addPage([320, 430]);
  const clippedImage = clipped.node.newXObject('Clipped', inspection.ref);
  clipped.pushOperators(pushGraphicsState(), rectangle(30, 35, 25, 40), clip(), endPath());
  draw(clipped, clippedImage, 100, 60, 30, 35);
  clipped.pushOperators(popGraphicsState());

  const textOnly = pdf.addPage([320, 430]);
  textOnly.drawText('This page only draws text.', { x: 25, y: 390, size: 16 });
  textOnly.node.newXObject('Unused', reference.ref);

  return { bytes: await pdf.save({ updateFieldAppearances: false }), jpegs, ...samples };
}

export function embeddedImageFixture() { return buildFixture(); }

export async function embeddedImageGrayJpegFixture({ withPredictorParameters = false } = {}) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const width = 17, height = 11;
  const jpeg = Uint8Array.from(grayJpeg);
  const dict = pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Filter: 'DCTDecode',
    Width: width, Height: height, BitsPerComponent: 8, ColorSpace: 'DeviceGray' });
  if (withPredictorParameters) {
    dict.set(pdf.context.obj('DecodeParms'), pdf.context.obj({ Predictor: 1, Colors: 1, Columns: width, BitsPerComponent: 8 }));
  }
  const ref = pdf.context.register(PDFRawStream.of(dict, jpeg));
  const first = pdf.addPage([160, 100]);
  draw(first, first.node.newXObject('Scan', ref), 100, 60, 25, 20);

  const mapped = pdf.addPage([160, 100]);
  const neighborJpeg = Uint8Array.from(referenceJpeg);
  const neighbor = await pdf.embedJpg(neighborJpeg);
  draw(mapped, mapped.node.newXObject('MappedGray', ref), 60, 38, 18, 30);
  draw(mapped, mapped.node.newXObject('RGB', neighbor.ref), 55, 38, 90, 30);
  mapped.node.Resources().set(pdf.context.obj('ColorSpace'), pdf.context.obj({
    DefaultGray: ['CalGray', { WhitePoint: [0.9505, 1, 1.089], Gamma: 2.2 }],
  }));
  return { bytes: await pdf.save({ updateFieldAppearances: false }), jpeg, width, height, neighborJpeg };
}

export function embeddedImagePngFixture({ predictor = 1, width = 31, height = 19 } = {}) {
  return buildFixture({ predictor, width, height });
}

function filteredOpaqueFixtures(samples, width, height, channels, predictor) {
  const stride = channels * width;
  const filtered = new Uint8Array((stride + 1) * height);
  for (let row = 0; row < height; row++) {
    const start = row * (stride + 1);
    const filter = predictor === 12 ? 2 : row % 5;
    filtered[start] = filter;
    for (let column = 0; column < stride; column++) {
      const index = row * stride + column;
      const left = column >= channels ? samples[index - channels] : 0;
      const above = row ? samples[index - stride] : 0;
      const corner = row && column >= channels ? samples[index - stride - channels] : 0;
      const target = left + above - corner;
      const distances = [left, above, corner].map((value) => Math.abs(target - value));
      const nearest = [left, above, corner][distances.indexOf(Math.min(...distances))];
      const correction = [0, left, above, Math.floor((left + above) / 2), nearest][filter];
      filtered[start + 1 + column] = samples[index] - correction;
    }
  }
  return filtered;
}

async function opaqueImageFixture(colorSpace, channels, predictor, indirect = false) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const width = 17, height = 10;
  const pixels = Uint8Array.from({ length: width * height * channels }, (_, index) => (43 * index + 97 * Math.floor(index / 17)) % 256);
  const page = pdf.addPage([140, 90]);
  const dict = pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Filter: 'FlateDecode',
    Width: width, Height: height, BitsPerComponent: 8, ColorSpace: colorSpace });
  let samples = pixels;
  if (predictor !== 1) {
    dict.set(pdf.context.obj('DecodeParms'), pdf.context.obj({ Predictor: predictor, Columns: width, Colors: channels, BitsPerComponent: 8 }));
    samples = filteredOpaqueFixtures(pixels, width, height, channels, predictor);
  }
  if (indirect) {
    const bounds = [0, 1].map(value => pdf.context.register(pdf.context.obj(value)));
    const range = pdf.context.obj(Array.from({ length: 2 * channels }, (_, index) => bounds[index % 2]));
    dict.set(pdf.context.obj('Decode'), pdf.context.register(range));
    for (const key of ['ColorSpace', 'Filter', 'DecodeParms'].map(value => pdf.context.obj(value))) {
      if (dict.has(key)) dict.set(key, pdf.context.register(dict.get(key)));
    }
  }
  const ref = pdf.context.register(PDFRawStream.of(dict, deflateSync(samples)));
  draw(page, page.node.newXObject('Opaque', ref), 102, 60, 18, 14);
  return { bytes: await pdf.save({ updateFieldAppearances: false }), pixels, width, height };
}

export async function embeddedImageOpaquePngFixture({ predictor = 14, indirect = false } = {}) {
  const { bytes, pixels: rgb, width, height } = await opaqueImageFixture('DeviceRGB', 3, predictor, indirect);
  return { bytes, rgb, width, height };
}

export async function embeddedImageOpaqueGrayPngFixture({ predictor = 15 } = {}) {
  const { bytes, pixels: gray, width, height } = await opaqueImageFixture('DeviceGray', 1, predictor);
  return { bytes, gray, width, height };
}

export async function embeddedImagePackedGrayPngFixture({ predictor = 15 } = {}) {
  const width = 13, height = 5;
  const stride = Math.ceil(width / 8);
  const gray = new Uint8Array(width * height);
  const packed = new Uint8Array(stride * height);
  for (let row = 0; row < height; row++) {
    const at = row * stride;
    // Deliberately vary the unused low bits in the last byte of each row.
    packed[at + stride - 1] = row + 1;
    for (let column = 0; column < width; column++) {
      const white = (row * 5 + column * 3) % 7 >= 3;
      gray[row * width + column] = white ? 255 : 0;
      if (white) packed[at + (column >>> 3)] |= 1 << (7 - (column & 7));
    }
  }
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([140, 90]);
  const dict = pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Filter: 'FlateDecode',
    Width: width, Height: height, BitsPerComponent: 1, ColorSpace: 'DeviceGray' });
  let rows = packed;
  if (predictor !== 1) {
    dict.set(pdf.context.obj('DecodeParms'), pdf.context.obj({ Predictor: predictor, Columns: width, Colors: 1, BitsPerComponent: 1 }));
    rows = filteredOpaqueFixtures(packed, stride, height, 1, predictor);
  }
  const ref = pdf.context.register(PDFRawStream.of(dict, deflateSync(rows)));
  draw(page, page.node.newXObject('Scan', ref), 102, 60, 18, 14);
  return { bytes: await pdf.save({ updateFieldAppearances: false }), gray, width, height };
}

// This synthetic 13 × 11 grid was independently encoded by Tesseract 5.5.0 and Pillow 13.0.0.
const ccittGray = 'AP8AAP//////AP8A/wD/AP///wD///8AAAAAAAAA////AP8A/wD/AP8A//8AAP8AAP8A/wD//wD/AAAAAP//AP8AAP////8A' +
  '////AAD///8A//8A/wD/////AP8AAP//AP///wAAAP///wD/AAAA/wAAAAAAAAAAAAD/AP//AAD///8A/wAA/wD//wD/AP8=';
const ccittFax = 'JqiPnEEvQIE3FsocEEsER0El+wUV7FhLDKdAirriCV00whCCsKwQL0EoAIAIAA==';
const ccittPillow = 'I6LmCCXQIE2LZHQIJQRQ4SX2CiuxYSwjjpAiO9cQS3TTEQgrCk1QIF6CUAEAEAsAAAEDAAEAAAANAAAAAQEDAAEAAAAL' +
  'AAAAAgEDAAEAAAABAAAAAwEDAAEAAAAEAAAABgEDAAEAAAABAAAAEQEEAAEAAAAIAAAAFgEDAAEAAAALAAAAFwEEAAEAAAAuAAAAGgEFAAEAAADA' +
  'AAAAGwEFAAEAAADIAAAAHAEDAAEAAAABAAAAAAAAAJAAAAABAAAAkAAAAAEAAAA=';

export async function embeddedImageCcittPngFixture({ container = 'fax', large = false, stripOnly = false } = {}) {
  if (large && container !== 'fax') throw new RangeError('The large fixture uses direct CCITT.');
  const width = large ? 2048 : 13;
  const height = large ? 2048 : 11;
  const wrapped = container === 'pillow';
  const gray = large ? new Uint8Array(width * height).fill(255) : Uint8Array.from(Buffer.from(ccittGray, 'base64'));
  let fax = Buffer.from(wrapped ? ccittPillow : ccittFax, 'base64');
  if (stripOnly) fax = fax.subarray(0, wrapped ? 46 : 45);
  if (large) {
    // Every white row is a single vertical-zero mode bit. Append the two EOL codes for EOFB.
    const rows = new Uint8Array(height / 8).fill(255);
    fax = Buffer.concat([rows, Uint8Array.of(0, 16, 1)]);
  }
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const page = pdf.addPage([180, 120]);
  const parameters = { K: -1, Columns: width };
  if (wrapped) Object.assign(parameters, { BlackIs1: true, Rows: height });
  else if (!stripOnly) Object.assign(parameters, { Predictor: 1, Colors: 1, BitsPerComponent: 1 });
  const dict = pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: width, Height: height,
    BitsPerComponent: 1, ColorSpace: 'DeviceGray', Filter: wrapped ? ['CCITTFaxDecode'] : 'CCITTFaxDecode',
    DecodeParms: wrapped ? [parameters] : parameters });
  const ref = pdf.context.register(PDFRawStream.of(dict, fax));
  draw(page, page.node.newXObject('FaxScan', ref), 110, 70, 22, 26);

  const second = pdf.addPage([180, 120]);
  const jpeg = Uint8Array.from(referenceJpeg);
  const picture = await pdf.embedJpg(jpeg);
  draw(second, second.node.newXObject('Picture', picture.ref), 95, 63, 22, 26);
  return { bytes: await pdf.save({ updateFieldAppearances: false }), gray, width, height, jpeg };
}
