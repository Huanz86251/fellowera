import {
  Bookmark, CommentRangeStart, CommentRangeEnd, CommentReference, DeletedTextRun, Document, HeadingLevel, ImageRun,
  InsertedTextRun, InternalHyperlink, Math as WordMath, MathFraction, MathRun, Packer, Paragraph,
  Table, TableRow, TableCell, TableLayoutType, TextRun,
} from 'docx';

const newImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAG4AAABECAIAAADvDpf8AAAAlUlEQVR4nO3QQQkAIADAQCv5sH8EK1lCcMjBAowbe01daTw/+CaUKHuhRNkLJcpeKFH2QomyF0qUvVCi7IUSZS+UKHuhRNkLJcpeKFH2QomyF0qUvVCi7IUSZS+UKHuhRNkLJcpeKFH2QomyF0qUvVCi7IUSZS+UKHuhRNkLJcpeKFH2QomyF0qUvVCi7IUSZS+UKHsdsRZGpllsTHkAAAAASUVORK5CYII=', 'base64');
const oldImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAG4AAABECAIAAADvDpf8AAAAlElEQVR4nO3QAQkAIADAMIOYyMLWs4TgkcEDnI25tq40nh98E0qUvVCi7IUSZS+UKHuhRNkLJcpeKFH2QomyF0qUvVCi7IUSZS+UKHuhRNkLJcpeKFH2QomyF0qUvVCi7IUSZS+UKHuhRNkLJcpeKFH2QomyF0qUvVCi7IUSZS+UKHuhRNkLJcpeKFH2QomyF0qUvQ5LVIk5DucVzQAAAABJRU5ErkJggg==', 'base64');

export async function wordManuscriptFixture(stations = 0, { columnWidths, primaryIdentifier = '0007',
  stationReadings = {}, stationNames = {} } = {}) {
  const date = '2026-01-02T10:30:00Z';
  const original = new DeletedTextRun({ id: 3, author: 'Dr. Lin', date, text: '13%' });
  const revision = new InsertedTextRun({ id: 4, author: 'Dr. Lin', date, text: '31%' });
  const picture = new ImageRun({
    type: 'png', data: newImage, transformation: { width: 110, height: 68 },
    altText: { title: 'Sensor view', description: 'Red sensor diagram', name: 'sensor' },
  });
  const equation = new WordMath({
    children: [new MathFraction({ numerator: [new MathRun('1')], denominator: [new MathRun('2')] })],
  });
  const row = (values, tableHeader = false) => new TableRow({
    tableHeader,
    children: values.map((text) =>
      new TableCell({ children: [new Paragraph({ children: [new TextRun({ text, bold: tableHeader })] })] })),
  });
  const heading = (text, level = HeadingLevel.HEADING_1) => new Paragraph({ text, heading: level });
  const doc = new Document({
    title: 'Transfer validation',
    comments: { children: [{
      id: 0, author: 'Dr. Lin', date: new Date(date), children: [new Paragraph('Recheck the reading before submission.')],
    }] },
    sections: [{ children: [
      heading('Introduction'), new Paragraph('Private introduction stays in the Word draft.'),
      heading('Results'), new Paragraph({ children: [
        new TextRun('The retained result was '), new CommentRangeStart(0), original,
        revision, new CommentRangeEnd(0), new TextRun({ children: [new CommentReference(0)] }),
        new TextRun(' and the ratio was '), equation, new TextRun('.'),
      ] }),
      new Paragraph({ children: [
        new TextRun('Inspect '),
        new InternalHyperlink({ anchor: 'sensor-figure', children: [new TextRun('the sensor figure')] }),
        new TextRun(' for alignment.'),
      ] }),
      heading('Verification', HeadingLevel.HEADING_2),
      new Table({ ...(columnWidths && { columnWidths, layout: TableLayoutType.FIXED }), rows: [
        row(['Sample', 'Reading', 'Note'], true),
        row([primaryIdentifier, '2 < 3', '']),
        row(['7', '5 > 4', 'retained']),
        ...Array.from({ length: stations }, (_, index) => row([
          stationNames[index + 1] ?? 'Station-' + String(index + 1).padStart(2, '0'), stationReadings[index + 1] ?? 'Verified',
          'Collected during the second survey after the calibration run was complete.',
        ])),
      ] }),
      new Paragraph({ children: [picture] }),
      new Paragraph({ style: 'Caption', children: [
        new Bookmark({ id: 'sensor-figure', children: [new TextRun('Sensor view after calibration.')] }),
      ] }),
      heading('Discussion'), new Paragraph('Unchosen discussion stays in Word.'),
    ] }],
  });
  const chapter = 'chapters/results.tex';
  const files = {
    'main.tex': [
      '\\documentclass[twocolumn]{article}', '\\usepackage{graphicx}', '\\begin{document}',
      '\\section{Template baseline}', '\\begin{figure}[htbp]\\centering',
      '\\includegraphics[width=0.7\\linewidth]{figures/image1.png}\\caption{Original setup.}\\end{figure}',
      '\\input{chapters/results}', '\\section{Conclusion}', 'The final template wording is stable.',
      ...(stations ? ['\\newpage', 'Right-column baseline marker.'] : []), '\\end{document}', '',
    ].join('\n'),
    [chapter]: '\\section{Results}\nExisting evidence in the template.\n',
    'figures/image1.png': new Uint8Array(oldImage),
  };
  const buffer = await Packer.toBuffer(doc);
  return { buffer, chapter, files, newImage };
}
