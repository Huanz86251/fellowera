import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { utils, write } from 'xlsx';

export const sampleTimes = ['2024-01-02T08:30:00Z', '2024-01-03T08:30:00Z', '2024-01-08T08:30:00Z'];
export const calendarCsv = '采样时间,反应速率 (mg/s)\n2024年1月2日 16:30+08:00,4\n' +
  '2024-01-03T08:30:00Z,7\n2024/1/8 08:30,5\n2024-02-30,9\n45293,8\n';

export function calendarWorkbook(date1904 = false, legacy = false) {
  const serials = sampleTimes.map((stamp) => Date.parse(stamp) / 86_400_000 + 25569 - (date1904 ? 1462 : 0));
  const rows = [['采样时间', '反应速率 (mg/s)'], [serials[0], 4], [serials[1], 7], [serials[2], 5],
    [1.25, 9], [45293, 8]];
  const sheet = utils.aoa_to_sheet(rows);
  for (const cell of ['A2', 'A3', 'A4']) sheet[cell].z = 'yyyy-mm-dd hh:mm';
  sheet.A5.z = '[h]:mm';
  const book = utils.book_new();
  utils.book_append_sheet(book, sheet, '采样');
  book.Workbook = { WBProps: { date1904 } };
  const bytes = write(book, { type: 'buffer', bookType: legacy ? 'biff8' : 'xlsx' });
  return new File([bytes], 'sampling-' + (date1904 ? '1904' : '1900') + (legacy ? '.xls' : '.xlsx'));
}

export async function regionalCalendarWorkbook() {
  const reader = new ZipReader(new BlobReader(calendarWorkbook(true)));
  const writer = new ZipWriter(new BlobWriter());
  try {
    for (const entry of await reader.getEntries()) {
      let source = await entry.getData(new TextWriter());
      if (entry.filename === 'xl/styles.xml') {
        const [, originalDate] = /<numFmt numFmtId="(\d+)" formatCode="yyyy-mm-dd hh:mm"\//.exec(source);
        const [, originalDuration] = /<numFmt numFmtId="(\d+)" formatCode="\[h\]:mm"\//.exec(source);
        source = source.replaceAll(`numFmtId="${originalDate}"`, 'numFmtId="31"')
          .replaceAll(`numFmtId="${originalDuration}"`, 'numFmtId="33"')
          .replace(/<numFmt numFmtId="(?:31|33)" [^>]+\/>/g, '');
        const count = (source.match(/<numFmt /g) ?? []).length;
        source = source.replace(/<numFmts count="\d+">/, `<numFmts count="${count}">`);
      }
      await writer.add(entry.filename, new TextReader(source));
    }
    return new File([await writer.close()], 'sampling-1904-regional.xlsx');
  } finally { await reader.close(); }
}
