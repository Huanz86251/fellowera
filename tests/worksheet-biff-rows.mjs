import { biffWorkbookDirectory, biffWorksheetRecords } from '../src/spreadsheet/biff-workbook.js';

export function hideBiffRows(CFB, bytes, rows) {
  // SheetJS writes COLINFO but not ROW. Insert BIFF8 ROW records just after DIMENSIONS.
  const binary = biffWorkbookDirectory(CFB, bytes).biff8;
  const dimensions = Array.from(biffWorksheetRecords(binary, 0)).find(record => record.type === 0x0200);
  const offset = dimensions.data + dimensions.length;
  const hiddenRow = row => {
    const record = Buffer.alloc(20);
    const words = [0x0208, 16, row, 0, 6, 255, 0, 0, 0x0120, 0];
    words.forEach((word, index) => record.writeUInt16LE(word, index * 2));
    return record;
  };
  const container = CFB.read(bytes, { type: 'buffer' });
  const stream = CFB.find(container, 'Workbook');
  stream.content = Buffer.concat([stream.content.subarray(0, offset), ...rows.map(hiddenRow), stream.content.subarray(offset)]);
  stream.size = stream.content.length;
  return CFB.write(container, { type: 'buffer' });
}
