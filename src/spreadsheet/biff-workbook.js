export function* biffRecords(view, start) {
  for (let at = start; at + 4 <= view.byteLength;) {
    const type = view.getUint16(at, true), length = view.getUint16(at + 2, true);
    const data = at + 4;
    at = data + length;
    if (at > view.byteLength || type === 0x000a) return;
    yield { type, length, data };
  }
}

export function biffWorkbookDirectory(CFB, source) {
  const bytes = new Uint8Array(source);
  let stream = bytes;
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    const compound = CFB.read(bytes, { type: 'array' });
    stream = CFB.find(compound, 'Workbook')?.content ?? CFB.find(compound, 'Book')?.content;
  }
  if (!stream || stream.length < 8) return null;
  const data = stream instanceof Uint8Array ? stream : Uint8Array.from(stream);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const version = view.getUint16(4, true);
  if (view.getUint16(0, true) !== 0x0809 || ![0x0500, 0x0600].includes(version)) return null;
  const sheets = [];
  for (const record of biffRecords(view, 0)) {
    if (record.type === 0x002f) return null;
    if (record.type === 0x0085 && record.length >= (version === 0x0600 ? 8 : 7)) {
      sheets.push({ offset: view.getUint32(record.data, true), hidden: Boolean(view.getUint8(record.data + 4) & 3) });
    }
  }
  // SheetJS lists BIFF tabs by stream position. Its metadata-only read drops the BoundSheet visibility flags.
  sheets.sort((a, b) => a.offset - b.offset);
  return {
    hidden: sheets.map((sheet) => sheet.hidden),
    biff8: version === 0x0600 ? { view, sheets: sheets.map((sheet) => sheet.offset) } : null,
  };
}

export function biffWorksheetRecords({ view, sheets }, index) {
  const start = sheets[index];
  if (start === undefined || start + 8 > view.byteLength ||
      view.getUint16(start, true) !== 0x0809 || view.getUint16(start + 6, true) !== 0x0010) return [];
  return biffRecords(view, start);
}
