import { delimitedCell, needsDelimitedLiteralProtection } from '../shared/tabular.js';
import { pdfBase, uniquePdfName } from './compression-archive.js';
import { defaultRunningLabels, maxRunningNumber, runningLabelPages, runningLabelRange, runningLabelSettings, runningLabelText, runningNumber } from './running-labels.js';

export const batchNumberingLimits = Object.freeze({ files: 40, inputBytes: 256 * 1024 * 1024, pages: 12_000 });
export const defaultBatchNumbering = Object.freeze({ ...defaultRunningLabels, prefix: '', suffix: '', padding: 6, position: 5,
  skipCovers: false, rangesInNames: true });
export const numberingManifestName = 'numbering-index.csv';

export function batchNumberingRange(row, skipCovers) {
  return row.range.trim() || (skipCovers && row.scan.total > 1 ? '2-' : '1-');
}

export function planBatchNumbers(rows, draft) {
  const { prefix, suffix, position } = draft;
  const slots = defaultRunningLabels.slots.map((_, index) => index === position ? '{page}' : '');
  const settings = runningLabelSettings({ ...draft, slots, affixes: [prefix, suffix] });
  const entries = new Map();
  const names = new Set();
  let next = settings?.first, pages = 0, error = '';
  for (const row of rows) {
    if (row.scan?.status !== 'ready') continue;
    const selected = runningLabelPages(batchNumberingRange(row, draft.skipCovers), row.scan.total, 'all', batchNumberingLimits.pages);
    if (!selected?.length) { entries.set(row.id, { error: 'range' }); continue; }
    pages += selected.length;
    if (pages > batchNumberingLimits.pages) { error = 'pages'; continue; }
    if (!settings) continue;
    const last = next + selected.length - 1;
    if (last > maxRunningNumber) { error = 'maximum'; continue; }
    const labels = { ...settings, first: next };
    const firstText = runningLabelText(labels, [selected[0]], row.scan.total)[0].slots[position];
    const lastText = runningLabelText({ ...labels, first: last }, [selected.at(-1)], row.scan.total)[0].slots[position];
    const numericRange = runningNumber(next, 'decimal', settings.padding) + (last === next ? '' : '-' + runningNumber(last, 'decimal', settings.padding));
    const stem = pdfBase(row.name) + (draft.rangesInNames ? ' - ' + numericRange : ' - numbered');
    const name = uniquePdfName(needsDelimitedLiteralProtection(stem) ? '_' + stem : stem, names);
    entries.set(row.id, { selected, labels, firstText, lastText, name });
    next = last + 1;
  }
  const valid = Boolean(settings && rows.length && !error && rows.every(({ id }) => entries.get(id)?.labels));
  const nextText = valid && next <= maxRunningNumber ? runningLabelText({ ...settings, first: next }, [1], 1)[0].slots[position] : '';
  return { entries, pages, valid, error: error || (!settings ? 'settings' : ''), nextText };
}

export function batchNumberingManifest(results) {
  const headers = ['Output file', 'Source file', 'Total pages', 'Numbered pages', 'First reference', 'Last reference', 'SHA-256'];
  const rows = results.map(({ name, sourceName, total, selected, firstText, lastText, sha256 }) =>
    [name, sourceName, total, runningLabelRange(selected), firstText, lastText, sha256]);
  return '\uFEFF' + [headers, ...rows].map((row) => row.map((value) => delimitedCell(value, ',', true)).join(',')).join('\r\n') + '\r\n';
}
