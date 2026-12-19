import { createWorkerClient } from '../data/client.js';
import { photoPdfLimits } from './photo-pdf-layout.js';
import { photoInputBytes } from './edit/photo-input.js';
import { openPhotoProcessor } from './edit/photo-processor.js';
import { photoRecognitionRanges, photoSplitGeometry, photoSplitKey, photoSplitRanges } from './photo-pagination.js';
import { openRecognition, recognitionAssets, recognitionPreviewLimit, recognizeTextLayer } from './ocr.js';
import { joinRecognizedCjkWords, ocrReviewWords, ocrReviewWordLimit } from './ocr-review.js';

async function writePhotoDocuments(batches, options, signal, progress, receive) {
  signal.throwIfAborted();
  const rows = batches.flatMap((batch) => batch.rows);
  if (!rows.length || rows.length > photoPdfLimits.files || rows.some(({ file }) => !file?.size || file.size > photoInputBytes) ||
    rows.reduce((sum, { file }) => sum + file.size, 0) > photoPdfLimits.inputBytes) throw new Error('Choose up to 100 photos, 30 MiB each and 256 MiB in total.');
  const pages = rows.reduce((sum, row) => sum + 1 + (row.split?.cuts.length ?? 0), 0);
  if (pages > photoPdfLimits.pages) throw new Error('A photo PDF can have up to 300 pages. Use fewer photos or taller paper.');
  const images = openPhotoProcessor();
  let output, recognition;
  const close = () => { images.close(); recognition?.close(); output?.close(); };
  signal.addEventListener('abort', close, { once: true });
  try {
    output = createWorkerClient(new Worker(new URL('./photo-pdf.worker.js', import.meta.url), { type: 'module' }), 'The PDF writer stopped. Retry creating the PDF.');
    const format = options.quality === 'balanced' ? 'jpeg' : 'png';
    let done = 0;
    const report = (name, phase = 'prepare', fraction = 0) => progress({ done, total: pages, name, phase, fraction });

    async function append({ scan, ...photo }, name, batch, band, textRows) {
      const { photoNames, recognized } = batch;
      let layer;
      if (recognized) {
        try {
          if (!recognition) {
            report(name, 'load');
            recognition = await openRecognition(options.ocr, recognitionAssets(), signal,
              ocrLoad => progress({ done, total: pages, name, phase: 'load', fraction: 0, ocrLoad }));
          }
          report(name, 'recognize');
          const cjk = options.ocr.split('+').some((code) => ['chi_sim', 'chi_tra', 'jpn'].includes(code));
          const result = await recognizeTextLayer(recognition, scan.blob, {
            blocks: cjk,
            progress: (update) => { if (update.status === 'recognizing text') report(name, 'recognize', update.progress); },
          });
          if (result.text) {
            if (!result.pdf?.length) throw new Error('The recognition engine did not return a text layer.');
            const { width, height } = scan;
            const words = cjk && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(result.text) ? ocrReviewWords(result.blocks, width, height, ocrReviewWordLimit) : null;
            layer = { bytes: result.pdf, prose: result.text, width, height, words: words && joinRecognizedCjkWords(words) };
          }
          recognized.push(result.text.slice(0, recognitionPreviewLimit + 1));
        } catch (cause) {
          signal.throwIfAborted();
          const failure = new Error('Text recognition could not finish.', { cause });
          failure.code = 'photo-ocr'; throw failure;
        }
      }
      await output.call('append', { ...photo, name, band, layer, textRows }, undefined, layer ? [layer.bytes.buffer] : []);
      photoNames.push(name);
      done++;
    }

    for (const batch of batches) {
      const result = { photoNames: [], recognized: options.ocr ? [] : null };
      await output.call('begin', { options, title: batch.title, base: document.baseURI });
      for (const row of batch.rows) {
        signal.throwIfAborted();
        const name = row.file.name;
        report(name);
        try {
          if (row.split) {
            const split = row.split;
            if (split.key !== photoSplitKey(row.settings, options)) throw new Error('Review the page breaks after changing the photo or paper.');
            const { activity, ...source } = await images.call('split-open', { file: row.file, settings: row.settings,
              analyze: Boolean(result.recognized && split.overlap) });
            if (['width', 'height', 'logicalWidth', 'logicalHeight'].some((key) => source[key] !== split.source[key])) {
              throw new Error('The prepared photo geometry changed. Review its page breaks again.');
            }
            const geometry = photoSplitGeometry(source, options, split.overlap);
            const ranges = photoSplitRanges(geometry, split.cuts);
            const textRanges = result.recognized && photoRecognitionRanges(ranges, activity);
            const photoGroup = textRanges && geometry.overlap ? crypto.getRandomValues(new Uint32Array(4)).join('-') : null;
            const rowLimit = Math.max(...ranges.map(({ start, end }) => end - start));
            for (const [index, range] of ranges.entries()) {
              signal.throwIfAborted();
              report(name);
              const textRows = textRanges?.[index];
              const photo = await images.call('split-band', { ...range, rowLimit, format, recognition: textRows });
              await append(photo, name, result, { ...range, source, overlap: split.overlap, photoGroup, index }, textRows);
            }
            await images.call('split-close', {});
          } else {
            const photo = await images.call('process', { file: row.file, settings: row.settings, preview: false, format, recognition: Boolean(result.recognized) });
            await append(photo, name, result);
          }
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          const failure = new Error(row.file.name + ': ' + error.message, { cause: error });
          failure.photoId = row.id; failure.code = error.code; throw failure;
        }
      }
      if (done === pages) { images.close(); recognition?.close(); recognition = null; report('', 'finish'); }
      const blob = await output.call('finish', {});
      signal.throwIfAborted();
      receive({ ...result, blob }, batch);
    }
  } finally { signal.removeEventListener('abort', close); close(); }
}

export async function createPhotoPdf(rows, options, title, signal, progress) {
  let result;
  await writePhotoDocuments([{ rows, title }], options, signal, progress, (output) => { result = output; });
  return result;
}

export function createPhotoSources(rows, options, signal, progress, receive) {
  return writePhotoDocuments(rows.map((row) => ({ rows: [row], title: row.file.name })), options, signal, progress,
    (output, { rows: [row] }) => receive(row, output));
}
