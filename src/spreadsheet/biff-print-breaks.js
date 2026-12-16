import { biffWorksheetRecords } from './biff-workbook.js';

// SheetJS exposes BIFF print names, while these explicit page-break records stay in the Workbook stream.
export function biff8PrintBreaks(workbook) {
  if (!workbook) return [];
  const { view, sheets } = workbook;
  const word = (at) => view.getUint16(at, true);
  return sheets.map((_, index) => {
    const breaks = { rows: [], columns: [] };
    let customView = false;
    for (const { type, length, data } of biffWorksheetRecords(workbook, index)) {
      if (type === 0x01aa) customView = true;
      if (type === 0x01ab) customView = false;
      if (customView || (type !== 0x001a && type !== 0x001b) || length < 2 || length !== 2 + word(data) * 6) continue;
      const rows = type === 0x001b;
      for (let offset = data + 2; offset < data + length; offset += 6) {
        const position = word(offset), first = word(offset + 2), last = word(offset + 4);
        if (position > 0 && (rows || position < 256) && first <= last && (!rows || last < 256)) {
          breaks[rows ? 'rows' : 'columns'].push({ position, first, last });
        }
      }
    }
    return breaks;
  });
}
