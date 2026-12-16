import { PDFHexString, PDFName } from 'pdf-lib';
import { displayedPageFrame } from './affine.js';
import { appendOwnedPageObject, eraseOwnedPageObjects, ownedPageObjects, pageUserUnit } from './page-objects.js';
import { pdfCopyByteLimit } from './pdf-copy-worker.js';
import { prunePdfObjects } from './pdf-object-graph.js';
import { openPageReview } from './page-removal-safety.js';
import { saveRewritablePdf } from './rewritable-pdf.js';
import { createWatermarkArtwork, reusableWatermarkImage } from './watermark-art.js';
import { placeWatermark, watermarkPageLimit, watermarkSettings } from './watermark.js';

const marker = PDFName.of('StrataWatermark'), prefix = 'StrataWatermark';
const validId = (id) => typeof id === 'string' && /^(?:[\da-f]{32}|[\da-f-]{36})$/u.test(id);

function watermarkRecords(page) {
  return ownedPageObjects(page, marker, prefix).flatMap((record) => {
    const id = record.settings?.id, settings = watermarkSettings(record.settings?.design);
    if (!validId(id) || !settings) return [];
    const image = settings.kind === 'image' ? reusableWatermarkImage(record.form) : null;
    return settings.kind === 'image' && !image ? [] : [{ ...record, id, settings, image }];
  });
}

export async function inspectWatermarks(bytes) {
  const opened = await openPageReview(bytes);
  if (opened.status !== 'ready') return opened;
  const pages = opened.pdf.getPages(), groups = new Map();
  for (const [index, page] of pages.entries()) {
    for (const { id, settings } of watermarkRecords(page)) {
      if (!groups.has(id)) groups.set(id, { id, settings, pages: [] });
      const list = groups.get(id).pages;
      if (list.at(-1) !== index + 1) list.push(index + 1);
    }
  }
  return { status: 'ready', total: pages.length, groups: [...groups.values()] };
}

export async function prepareWatermarks(bytes, { selected, id, settings, photo, remove = false, base, signal }) {
  signal.throwIfAborted();
  const opened = await openPageReview(bytes);
  if (opened.status !== 'ready') return opened;
  const { pdf } = opened, pages = pdf.getPages();
  if (!Array.isArray(selected) || selected.length > watermarkPageLimit || !selected.length || selected.some((page, index) =>
    !Number.isInteger(page) || page < 1 || page > pages.length || index > 0 && page <= selected[index - 1])) {
    throw new Error('Choose a valid watermark page range.');
  }
  const saved = id ? pages.map((page) => watermarkRecords(page).filter((entry) => entry.id === id)) : [];
  if ((id || remove) && !saved.some((records) => records.length)) return { status: 'missing' };
  const active = new Set(selected), changed = new Set();
  let artwork, settingsRef, fitted = 0;
  if (!remove) {
    settings = watermarkSettings(settings);
    if (!settings) throw new Error('Review the watermark settings.');
    const source = saved.flatMap((records) => records).find((record) => record.image)?.image;
    artwork = await createWatermarkArtwork(pdf, settings, photo, source, marker, signal, base);
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16).padStart(8, '0')).join('');
    settingsRef = pdf.context.register(PDFHexString.fromText(JSON.stringify({ id, design: settings })));
  }
  for (const [index, page] of pages.entries()) {
    signal.throwIfAborted();
    const included = active.has(index + 1);
    if ((!remove || included) && eraseOwnedPageObjects(page, saved[index] ?? [])) changed.add(index + 1);
    if (!remove && included) {
      const position = placeWatermark(displayedPageFrame(page), artwork, settings, pageUserUnit(page));
      appendOwnedPageObject(page, { marker, prefix, ref: artwork.ref, matrix: position.matrix,
        settings: settingsRef, behind: settings.layer === 'behind' });
      changed.add(index + 1);
      if (position.fitted) fitted++;
    }
  }
  if (!changed.size) return { status: 'unchanged' };
  prunePdfObjects(pdf.context);
  const result = await saveRewritablePdf(pdf);
  if (result.byteLength > pdfCopyByteLimit) return { status: 'too-large' };
  return { status: 'ready', bytes: result, changed: [...changed].sort((a, b) => a - b), fitted };
}
