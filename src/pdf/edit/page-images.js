import { PDFBool, PDFDict, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { readBlobBytes } from '../../shared/io.js';
import { contentText, contentTokens, isContentOperator, pageContentStreams, rewrittenContent } from '../content-stream.js';
import { removeUnusedPageObjectNames } from '../page-objects.js';
import { prunePdfObjects } from '../pdf-object-graph.js';
import { loadRewritablePdf, saveRewritablePdf } from '../rewritable-pdf.js';
import { composeAffine as compose, inverseAffine as inverse } from '../affine.js';

const pageImageLimit = 64 * 1024 * 1024;
const maxImages = 160;
const unit = [1, 0, 0, 1, 0, 0];
const name = PDFName.of;
const numberToken = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

function imageRect([a, b, c, d, e, f], crop) {
  const xs = [e, e + a, e + c, e + a + c];
  const ys = [f, f + b, f + d, f + b + d];
  const left = Math.min(...xs);
  const top = Math.max(...ys);
  return { x: left - crop.x, y: crop.y + crop.height - top, width: Math.max(...xs) - left, height: top - Math.min(...ys) };
}

function inside(rect, crop) {
  const { x, y, width, height } = rect;
  return [x, y, width, height].every(Number.isFinite) && width >= .2 && height >= .2 &&
    x >= -.02 && y >= -.02 && x + width <= crop.width + .02 && y + height <= crop.height + .02;
}

function inspectContent(text, xObjects, crop) {
  const stack = [];
  const images = [];
  let state = { matrix: unit, masked: false };
  let operands = [];
  let structure = [];
  let marks = 0;
  let inText = false;
  let previous;
  let earlier;
  let count = 0;
  let skipped = false;
  for (const token of contentTokens(text)) {
    const { value } = token;
    if (value === '[' || value === '<<') structure.push(value === '[' ? ']' : '>>');
    if (value === ']' || value === '>>') {
      if (structure.pop() !== value) throw new Error('content');
    }
    if (structure.length > 64 || operands.length > 8192 || stack.length > 128) throw new Error('content');
    if (structure.length || !isContentOperator(value)) {
      operands.push(token);
      continue;
    }

    const command = { value, at: token.at };
    if (value === 'BI') throw new Error('inline');
    if (value === 'q') {
      if (operands.length) throw new Error('content');
      stack.push(state);
    }
    if (value === 'Q') {
      if (!stack.length || operands.length) throw new Error('content');
      state = stack.pop();
      if (previous?.isolated) {
        const { image, start } = previous.isolated;
        image.patch = [start, token.end];
        image.base = state.matrix;
      }
    }
    if (value === 'cm') {
      if (operands.length !== 6 || !operands.every((part) => numberToken.test(part.value))) throw new Error('content');
      const entries = operands.map((part) => Number(part.value));
      const matrix = compose(state.matrix, entries);
      if (!matrix.every(Number.isFinite)) throw new Error('content');
      state = { ...state, matrix };
    }
    if (['W', 'W*', 'gs'].includes(value) || value === 'Tr' && Number(operands.at(-1)?.value) >= 4) {
      state = { ...state, masked: true };
    }
    if (value === 'BT' || value === 'ET') {
      if (inText === (value === 'BT')) throw new Error('content');
      inText = value === 'BT';
    }
    if (value === 'BMC' || value === 'BDC') marks++;
    if (value === 'EMC') marks--;
    if (marks < 0 || marks > 128) throw new Error('content');
    if (value === 'Do') {
      if (operands.length !== 1 || !operands[0].value.startsWith('/') || inText) throw new Error('content');
      const key = name(operands[0].value.slice(1));
      const object = xObjects?.lookupMaybe(key, PDFRawStream);
      const subtype = object?.dict.lookupMaybe(name('Subtype'), PDFName)?.asString();
      if (subtype === '/Form' || !object) skipped = true;
      if (subtype === '/Image') {
        count++;
        const { matrix } = state;
        const rect = imageRect(matrix, crop);
        const stencil = object.dict.has(name('ImageMask')) && object.dict.lookup(name('ImageMask')) !== PDFBool.False;
        if (state.masked || marks || stencil || object.dict.has(name('OC')) ||
            !inverse(matrix) || !inside(rect, crop) || images.length >= maxImages) {
          skipped = true;
        } else {
          const resource = key.asString();
          const image = {
            id: 'image-' + count, order: count, resource, matrix, rect, base: matrix, patch: [operands[0].at, token.end],
            pixels: [object.dict.lookupMaybe(name('Width'), PDFNumber)?.asNumber(), object.dict.lookupMaybe(name('Height'), PDFNumber)?.asNumber()],
          };
          images.push(image);
          if (earlier?.value === 'q' && previous?.value === 'cm') command.isolated = { image, start: earlier.at };
        }
      }
    }
    operands = [];
    earlier = previous;
    previous = command;
  }
  if (stack.length || marks || inText || structure.length || operands.length) throw new Error('content');
  return { images, skipped };
}

function bounds(page) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  return { x, y, width: Math.min(media.x + media.width, crop.x + crop.width) - x,
    height: Math.min(media.y + media.height, crop.y + crop.height) - y };
}

const pageImageObjects = (page) => page.node.Resources()?.lookupMaybe(name('XObject'), PDFDict);

function inspectPageImages(page, pageSize, separator) {
  if (!page) throw new Error('page');
  const crop = bounds(page);
  if (crop.width <= 0 || crop.height <= 0 || pageSize &&
      (Math.abs(crop.width - pageSize.width) > .1 || Math.abs(crop.height - pageSize.height) > .1)) throw new Error('page');
  const text = contentText(pageContentStreams(page), undefined, separator);
  return { crop, text, before: inspectContent(text, pageImageObjects(page), crop) };
}

export function paintedImageRefs(page) {
  const { before } = inspectPageImages(page, undefined, '');
  const objects = pageImageObjects(page);
  return { skipped: before.skipped, refs: before.images.map(({ resource }) => objects.get(name(resource.slice(1)))) };
}

function toFrame(image, next, crop, matrix = image.matrix) {
  if (!inside(next, crop)) throw new Error('bounds');
  const { rect } = image;
  const sx = next.width / rect.width;
  const sy = next.height / rect.height;
  return compose([sx, 0, 0, sy, crop.x + next.x - sx * (crop.x + rect.x),
    crop.y + crop.height - next.y - sy * (crop.y + crop.height - rect.y)], matrix);
}

function rotateImage(image, crop, clockwise) {
  const [a, b, c, d, e, f] = image.matrix;
  const cx = e + (a + c) / 2;
  const cy = f + (b + d) / 2;
  const turned = compose(clockwise ? [0, -1, 1, 0, cx - cy, cy + cx] : [0, 1, -1, 0, cx + cy, cy - cx], image.matrix);
  const rect = imageRect(turned, crop);
  const ratio = Math.min(1, crop.width / rect.width, crop.height / rect.height);
  const width = rect.width * ratio;
  const height = rect.height * ratio;
  const x = Math.max(0, Math.min(crop.width - width, rect.x + (rect.width - width) / 2));
  const y = Math.max(0, Math.min(crop.height - height, rect.y + (rect.height - height) / 2));
  return toFrame({ rect }, { x, y, width, height }, crop, turned);
}

async function replaceImage(pdf, page, image, blob) {
  if (!blob?.size || blob.type !== 'image/png') throw new Error('image');
  const inserted = await pdf.embedPng(await blob.arrayBuffer());
  const [a, b, c, d] = image.matrix;
  const oldRatio = Math.hypot(a, b) / Math.hypot(c, d);
  const nextRatio = inserted.width / inserted.height;
  const x = Math.min(1, nextRatio / oldRatio);
  const y = Math.min(1, oldRatio / nextRatio);
  const matrix = compose(image.matrix, [x, 0, 0, y, (1 - x) / 2, (1 - y) / 2]);
  const resources = page.node.Resources().clone();
  const xObjects = resources.lookup(name('XObject'), PDFDict).clone();
  const key = xObjects.uniqueKey('StrataImage');
  xObjects.set(key, inserted.ref);
  resources.set(name('XObject'), xObjects);
  page.node.set(name('Resources'), resources);
  await inserted.embed();
  return { matrix, resource: key.asString() };
}

function patchContent(text, current, action, matrix, resource) {
  if (action === 'remove') return rewrittenContent(text, [[...current.patch, '']]);
  const parent = inverse(current.base);
  if (!parent) throw new Error('bounds');
  const transform = compose(parent, matrix);
  if (!transform.every((entry) => Number.isFinite(entry) && Math.abs(entry) < 1e9)) throw new Error('bounds');
  const operands = transform.map((entry) => entry.toFixed(8).replace(/\.?0+$/, ''));
  return rewrittenContent(text, [[...current.patch, 'q ' + operands.join(' ') + ' cm ' + resource + ' Do Q']]);
}

function publicImages({ images, skipped }) {
  return { skipped, images: images.map(({ patch, base, ...image }) => image) };
}

export async function editPageImages({ file, original, pageIndex, pageSize, change }, progress) {
  if (!file?.size || file.size > pageImageLimit || original?.size > pageImageLimit) throw new Error('limit');
  const total = file.size + (original?.size ?? 0);
  if (original) {
    const { status } = await loadRewritablePdf(await readBlobBytes(original, progress && ((read) => progress({ read, total }))));
    if (status !== 'ready') throw new Error(status);
  }
  const bytes = await readBlobBytes(file, progress && ((read) => progress({ read: read + (original?.size ?? 0), total })));
  progress?.({ scanning: true });
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready') throw new Error(status);
  const page = pdf.getPages()[pageIndex];
  const { crop, text, before } = inspectPageImages(page, pageSize);
  if (!change) return publicImages(before);
  const { action, image: selection } = change;
  const current = before.images.find(({ id }) => id === selection.id);
  if (!current || selection.resource !== current.resource ||
      selection.matrix.some((entry, index) => entry !== current.matrix[index])) throw new Error('selection');
  let matrix = current.matrix;
  let resource = current.resource;
  if (action === 'frame') matrix = toFrame(current, change.rect, crop);
  else if (action === 'right' || action === 'left') matrix = rotateImage(current, crop, action === 'right');
  else if (action === 'replace') ({ matrix, resource } = await replaceImage(pdf, page, current, change.blob));
  else if (action !== 'remove') throw new Error('selection');
  if (action !== 'remove' && !inside(imageRect(matrix, crop), crop)) throw new Error('bounds');

  const updated = patchContent(text, current, action, matrix, resource);
  const stream = pdf.context.flateStream(updated);
  const after = inspectContent(contentText([stream]), pageImageObjects(page), crop);
  const others = (items, except) => items.filter((item) => item !== except)
    .map((item) => [item.resource, item.matrix]);
  const target = action === 'remove' ? null : after.images.find(({ id }) => id === current.id);
  if (action !== 'remove' && (!target || target.resource !== resource ||
      target.matrix.some((entry, index) => Math.abs(entry - matrix[index]) > .001)) ||
      JSON.stringify(others(before.images, current)) !== JSON.stringify(others(after.images, target))) throw new Error('verification');
  page.node.set(name('Contents'), pdf.context.register(stream));
  page.node.delete(name('Thumb'));
  if (action === 'replace' || action === 'remove') removeUnusedPageObjectNames(page, new Set([name(current.resource.slice(1))]));
  prunePdfObjects(pdf.context);
  return { bytes: await saveRewritablePdf(pdf), selected: target?.id, ...publicImages(after) };
}
