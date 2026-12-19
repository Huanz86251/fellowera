import { boundaryTextOffset } from '@embedpdf/engine-core';
import { createWorkerClient } from '../../data/client.js';
import { openRecognition, recognitionAssets } from '../ocr.js';
import { formWidgetsByPage } from './FormDesigner.jsx';
import { classifyFormMarks, formName, markParts } from './form-detection.js';
import { renderPageImage } from './preview.js';
import { cancellable, formPlacement, pageKey } from './session.js';

function nativeHints(snapshot, layout, transform, rotation) {
  const words = [];
  const marks = [];
  for (const run of layout.runs) {
    const angle = ((run.rotation ?? 0) + rotation) % 360;
    if (!run.rect.width || !run.rect.height || Math.min(angle, 360 - angle) > 4) continue;
    const end = run.start + run.glyphs.length;
    const origin = boundaryTextOffset(snapshot, run.start);
    const raw = snapshot.text.slice(origin, boundaryTextOffset(snapshot, end));
    if (!raw.trim()) continue;
    const offset = (index) => boundaryTextOffset(snapshot, index) - origin;
    function boundary(index) {
      let low = run.start;
      let high = end;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (offset(mid) < index) low = mid + 1;
        else high = mid;
      }
      return low;
    }
    for (const piece of markParts(raw)) {
      if (!piece.shape && !raw.slice(piece.start, piece.end).trim()) continue;
      let rect = run.rect;
      if (piece.start !== 0 || piece.end !== raw.length) {
        const start = boundary(piece.start);
        const count = boundary(piece.end) - start;
        rect = count && layout.segments({ start, count })[0]?.rect;
      }
      if (!rect) continue;
      const box = transform.pageToPixels(rect);
      const text = raw.slice(piece.start, piece.end);
      if (piece.shape === 'line') marks.push({ ...box, y: box.y + box.height * .88, height: 0, shape: 'line', glyph: true });
      else if (piece.shape === 'square') marks.push({ ...box, shape: 'square', glyph: true });
      else words.push({ ...box, text: text.trim() });
    }
  }
  return { words, marks };
}

function recognizedHints(blocks) {
  const words = [];
  for (const block of blocks ?? []) for (const paragraph of block.paragraphs ?? []) for (const line of paragraph.lines ?? []) {
    let group;
    for (const word of line.words ?? []) {
      if (!word.bbox || !/[\p{L}\p{N}]/u.test(word.text) || word.confidence < 43) continue;
      const { x0, x1, y0, y1 } = word.bbox;
      const height = y1 - y0;
      if (group && x0 - group.x - group.width <= Math.max(5, height * .95)) {
        group.text += ' ' + word.text;
        group.width = x1 - group.x;
        group.height = Math.max(group.y + group.height, y1) - Math.min(group.y, y0);
        group.y = Math.min(group.y, y0);
      } else {
        group = { x: x0, y: y0, width: x1 - x0, height, text: word.text, ocr: true };
        words.push(group);
      }
    }
  }
  return words;
}

function draftName(names, label, fallback) {
  const base = formName(label) || fallback;
  let name = base;
  for (let index = 2; names.has(name); index++) {
    const suffix = ' (' + index + ')';
    name = base.slice(0, 80 - suffix.length) + suffix;
  }
  names.add(name);
  return name;
}

export async function scanForm({ doc, pages, currentForm, pdf, language, signal, progress, unnamed }) {
  const worker = createWorkerClient(new Worker(new URL('./form-detection.worker.js', import.meta.url), { type: 'module' }),
    'The form detection worker stopped.');
  const stop = () => worker.close();
  signal.addEventListener('abort', stop, { once: true });
  const names = new Set(currentForm.fields.map(({ name }) => name.split('.')[0]));
  const widgetsByPage = formWidgetsByPage(currentForm);
  const suggestions = [];
  let recognition;
  let ocrFailed = false;
  let scanned = 0;
  let skipped = 0;
  let scans = 0;
  try {
    for (const page of pages) {
      signal.throwIfAborted();
      progress({ scanned, total: pages.length, page: page.index + 1 });
      try {
        const sideways = page.rotation % 180 !== 0;
        const viewWidth = sideways ? page.size.height : page.size.width;
        const viewHeight = sideways ? page.size.width : page.size.height;
        const width = Math.min(viewWidth * 2, 1400, 1850 * viewWidth / viewHeight, Math.sqrt(1_900_000 * viewWidth / viewHeight));
        const picture = await renderPageImage(doc, page, width, signal, pdf, { pixelRatio: 1 });
        const scale = picture.width / viewWidth;
        const access = doc.page(page.ref).text;
        const raw = await Promise.all([cancellable(access.get(), signal), cancellable(access.layout(), signal)])
          .catch((error) => { signal.throwIfAborted(); return null; });
        const hints = raw ? nativeHints(...raw, picture.transform, page.rotation) : { words: [], marks: [] };
        const geometry = await worker.call('detect', { blob: picture.blob, scale });
        if (!hints.words.length && geometry.length && !ocrFailed && language) {
          try {
            const reading = { scanned, total: pages.length, page: page.index + 1, recognizing: true };
            progress(reading);
            recognition ??= await openRecognition(language, recognitionAssets(), signal,
              ocrLoad => progress({ ...reading, ocrLoad }));
            const result = await recognition.read(await picture.blob.arrayBuffer(), { output: { blocks: true }, options: { tessedit_pageseg_mode: '11' } });
            hints.words = recognizedHints(result.blocks);
            scans++;
          } catch {
            signal.throwIfAborted();
            recognition?.close();
            ocrFailed = true;
          }
        }
        const key = pageKey(page.ref);
        const existing = widgetsByPage.get(key)?.map(({ rect }) => picture.transform.pageToPixels(rect)) ?? [];
        const semantic = classifyFormMarks([...geometry, ...hints.marks], hints.words, existing, scale, picture.height);
        for (const suggestion of semantic) {
          const name = draftName(names, suggestion.label, unnamed(suggestions.length + 1));
          const widgets = suggestion.boxes.map(({ choice, ...pixels }) => ({
            rect: picture.transform.pixelsToPage(pixels),
            placement: formPlacement(page, pixels, picture.transform, { strokeWidth: 0, fontSize: 11, fontColor: '#21352b' }),
            choice,
          }));
          suggestions.push({ id: key + ':' + suggestions.length, key, page: page.index + 1, name,
            label: suggestion.label || name, kind: suggestion.kind, checked: suggestion.selected, widgets });
        }
      } catch (error) {
        signal.throwIfAborted();
        skipped++;
        if (pages.length === 1) throw error;
      }
      scanned++;
    }
    return { suggestions, scanned, skipped, scans, ocrFailed };
  } finally {
    signal.removeEventListener('abort', stop);
    worker.close();
    recognition?.close();
  }
}
