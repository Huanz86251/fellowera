import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import { pdfRectangle } from './page-objects.js';

const name = PDFName.of;
const application = name('StrataPhotoRecognition');
const imageType = name('Image');

function streamStamp(stream) {
  const bytes = stream.getContents();
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return bytes.length + '-' + (hash >>> 0).toString(16);
}

function imageStamp(image, mask = false) {
  if (image.getContentsSize() > 128 * 1024 * 1024 || image.dict.keys().length > 24) return null;
  const bits = [streamStamp(image)];
  for (const key of image.dict.keys().filter((key) => key !== name('Length')).sort()) {
    const value = image.dict.lookup(key);
    if (value instanceof PDFRawStream) {
      if (mask || ![name('Mask'), name('SMask')].includes(key) || value.dict.lookup(name('Subtype')) !== imageType) return null;
      const stamp = imageStamp(value, true);
      if (!stamp) return null;
      bits.push(key + '=' + stamp);
    } else {
      const parameter = value?.toString();
      if (!parameter || parameter.length > 2048) return null;
      bits.push(key + '=' + parameter);
    }
  }
  return bits.join(',');
}

function pageDrawingStamp(page) {
  const { node } = page;
  const contents = node.Contents();
  const refs = contents instanceof PDFArray ? contents.asArray() : [node.get(name('Contents'))];
  const objects = node.Resources()?.lookup(name('XObject'));
  if (!refs.length || refs.length > 16 || !(objects instanceof PDFDict) || objects.keys().length > 32) return null;
  const resources = objects.keys().map((key) => {
    const ref = objects.get(key);
    if (!(ref instanceof PDFRef)) return '';
    const value = node.context.lookup(ref);
    const stamp = value instanceof PDFRawStream && value.dict.lookup(name('Subtype')) === imageType ? imageStamp(value) : '';
    return stamp === null ? '' : key + '=' + ref + ':' + stamp;
  }).sort();
  if (resources.includes('')) return null;
  const streams = [];
  for (const ref of refs) {
    const stream = node.context.lookup(ref);
    if (!(ref instanceof PDFRef) || !(stream instanceof PDFStream) || stream.getContentsSize() > 8192) return null;
    streams.push(ref + '=' + streamStamp(stream));
  }
  const boxes = [page.getMediaBox(), page.getCropBox()].map((box) => Object.values(box).join(',')).join('|');
  return boxes + '|' + resources.join(',') + '|' + streams.join(',');
}

export function keepPhotoRecognitionBounds(page, { photo, part, image, text }) {
  const stamp = pageDrawingStamp(page);
  if (!stamp) return;
  const { node } = page, { context } = node;
  const existing = node.lookup(name('PieceInfo'));
  const info = existing instanceof PDFDict ? existing.clone(context) : context.obj({});
  const date = PDFString.fromDate(new Date());
  info.set(application, context.obj({ LastModified: date,
    Private: { Photo: PDFString.of(photo), Part: part, ImageBounds: image, TextBounds: text, Drawing: PDFString.of(stamp) } }));
  node.set(name('PieceInfo'), info);
  node.set(name('LastModified'), date);
}

export function readPhotoRecognitionSpan(page) {
  const info = page.node.lookup(name('PieceInfo'));
  const entry = info instanceof PDFDict && info.lookup(application);
  const data = entry instanceof PDFDict && entry.lookup(name('Private'));
  if (!(data instanceof PDFDict)) return null;
  const image = pdfRectangle(data.lookup(name('ImageBounds'))), text = pdfRectangle(data.lookup(name('TextBounds')));
  const stamp = data.lookup(name('Drawing')), photo = data.lookup(name('Photo')), part = data.lookup(name('Part'));
  if (!image || image[2] <= image[0] || !text || text[3] <= text[1] || text[1] < image[1] || text[3] > image[3] ||
    text[0] !== image[0] || text[2] !== image[2] || !(stamp instanceof PDFString) || !(photo instanceof PDFString) ||
    !/^\d{1,10}(?:-\d{1,10}){3}$/u.test(photo.asString()) || !(part instanceof PDFNumber) ||
    !Number.isInteger(part.asNumber()) || part.asNumber() < 0 || stamp.asString() !== pageDrawingStamp(page)) return null;
  return { photo: photo.asString(), part: part.asNumber(), image, text };
}

export function photoRecognitionBounds(span, before, after) {
  if (!span) return null;
  const previous = before?.photo === span.photo && before.part === span.part - 1;
  const next = after?.photo === span.photo && after.part === span.part + 1;
  return [span.image[0], next ? span.text[1] : span.image[1], span.image[2], previous ? span.text[3] : span.image[3]];
}
