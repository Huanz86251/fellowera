import { pageRunLimit } from './layout.js';
import { readSelectableText } from './searchable-regions.js';
import { tableRegionLimit } from './table-grid.js';
import { recognizeTableWords, recoverRuledTables, relativeArea, ruledTableArea } from './table-source.js';
import { overlapArea } from './viewport.js';

export function scanCoversArea(area, images) {
  return area.width > 0 && area.height > 0 && images.some((image) => overlapArea(area, image) >= area.width * area.height * .985);
}

export async function readMixedWordTables({ page, view, scale, rulings, areas, nativeAreas, previous, recognition, retain, signal }) {
  const origin = { x: 0, y: 0 };
  const records = [];
  const tables = [];
  let masks;
  let remaining = pageRunLimit - 1;
  let failed = false;
  let lowConfidence = false;
  for (const ruling of rulings) {
    if (ruling.columns.length < 3 || ruling.rows.length < 3) continue;
    const { area } = ruledTableArea(ruling, origin, scale);
    if (!scanCoversArea(area, areas) || nativeAreas.some((other) => overlapArea(area, other) > 0)) continue;
    if (records.some((other) => overlapArea(area, other.area) > area.width * area.height * .7)) continue;
    if (records.length >= tableRegionLimit) break;
    signal.throwIfAborted();
    const box = relativeArea(area, view);
    const id = [area.x, area.y, area.width, area.height].join(':');
    // Include the source ruling and its antialiasing in the area replaced by the Word table.
    const thickest = (max, { thickness }) => Math.max(max, thickness);
    const thickness = ruling.strokes.vertical.reduce(thickest, ruling.strokes.horizontal.reduce(thickest, 1));
    const bleed = (thickness * .5 + 1.5) / scale;
    const imageCut = { x: area.x - bleed, y: area.y - bleed, width: area.width + 2 * bleed, height: area.height + 2 * bleed };
    const record = { id, area, box, imageCut, scanned: true, rows: ruling.rows.length - 1, columns: ruling.columns.length - 1 };
    records.push(record);
    let scan = previous?.records.find((entry) => entry.id === id)?.scan;
    try {
      if (!scan && remaining > 0) {
        if (!masks) {
          const text = await readSelectableText(page, signal, view);
          if (text.limited) throw new Error('There is too much selectable text to isolate this scan safely.');
          masks = text.masks;
        }
        scan = await recognizeTableWords(page, await recognition(), signal, { area, selection: origin, scale, rulings: ruling, masks });
      }
      if (scan?.words.length > remaining) { failed = true; scan = undefined; }
      if (scan?.words.length) {
        remaining -= scan.words.length;
        const recovered = recoverRuledTables([ruling], view, scale, scan.words);
        tables.push(...recovered.tables);
        lowConfidence ||= recovered.lowConfidence;
      }
      record.hasUnread = Boolean(scan?.unread.length);
      if (scan && retain(scan)) record.scan = scan;
    } catch {
      signal.throwIfAborted();
      failed = true;
    }
  }
  return { records, tables, failed, lowConfidence };
}
