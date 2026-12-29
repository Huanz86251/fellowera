import { AlignmentType, Bookmark, BorderStyle, Document, ExternalHyperlink, HeadingLevel, ImageRun,
  InternalHyperlink, Packer, PageBreak, Paragraph, Table, TableCell, TableLayoutType, TableRow, TextRun, VerticalAlign, WidthType } from 'docx';
import { pdfLinkHref } from './pdf-link-url.js';
import { normalizeLineBreaks } from '../shared/text-segments.js';
import { wordTableHeaderRows, wordTableRows, wordTableWidths } from './pdf-word-table-model.js';

const contentWidth = 9360;
// A single font name would override the font for every script in docx.
const font = { ascii: 'Arial', hAnsi: 'Arial', eastAsia: 'Microsoft YaHei', cs: 'Arial' };
const edge = { style: BorderStyle.SINGLE, size: 4, color: 'D9D9D9' };
const borders = { top: edge, bottom: edge, left: edge, right: edge, insideHorizontal: edge, insideVertical: edge };
const anchor = (page) => 'source_page_' + page;
const clean = (text) => text.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '');
const listIndent = (level) => ({ left: 710 + level * 385, hanging: 380 });

const rightToLeft = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
const rtlWords = /([\p{Script=Arabic}\p{Script=Hebrew}][\p{Script=Arabic}\p{Script=Hebrew}\p{M}\u200c\u200d ]*)/gu;
const scriptLanguages = [
  [/\p{Script=Hebrew}/u, 'he-IL'], [/[ٹڈڑںےھ]/u, 'ur-PK'], [/[پچژگکی۰-۹]/u, 'fa-IR'], [/\p{Script=Arabic}/u, 'ar-SA'],
  [/\p{Script=Devanagari}/u, 'hi-IN'], [/\p{Script=Bengali}/u, 'bn-BD'], [/\p{Script=Tamil}/u, 'ta-IN'],
  [/\p{Script=Thai}/u, 'th-TH'], [/\p{Script=Khmer}/u, 'km-KH'], [/\p{Script=Myanmar}/u, 'my-MM'],
  [/\p{Script=Sinhala}/u, 'si-LK'], [/\p{Script=Armenian}/u, 'hy-AM'], [/\p{Script=Georgian}/u, 'ka-GE'],
  [/\p{Script=Ethiopic}/u, 'am-ET'], [/\p{Script=Greek}/u, 'el-GR'],
];
function scriptProperties(text) {
  const eastAsia = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja-JP' :
    /\p{Script=Hangul}/u.test(text) ? 'ko-KR' : /\p{Script=Han}/u.test(text) ? 'zh' : undefined;
  const code = scriptLanguages.find(([pattern]) => pattern.test(text))?.[1];
  return code || eastAsia ? { language: { value: code, bidirectional: code, eastAsia } } : {};
}

function rtlParagraph(block) {
  if (block.rtl) return true;
  const text = block.text ?? block.parts?.map((part) => part.text).join('') ?? '';
  return rightToLeft.test(text.match(/\p{L}/u)?.[0] ?? '') || block.rtl;
}

function literalText(text) {
  // The docx packer substitutes {key} tokens even in user text. Keep each
  // opening brace in a separate text node from its key within the same run.
  if (!text.includes('{')) return { text };
  const children = text.split(/(?<=\{)(?=[^{}]+\})/u);
  return children.length > 1 ? { children } : { text };
}

function textRuns(text, options = {}) {
  return clean(normalizeLineBreaks(text)).split('\n').flatMap((line, i) => {
    const segments = rightToLeft.test(line) ? line.split(rtlWords).filter(Boolean) : [line];
    return segments.map((segment, j) => new TextRun({ ...literalText(segment), ...(i && !j && { break: 1 }),
      ...(rightToLeft.test(segment) && { rightToLeft: true }), ...scriptProperties(segment), ...options }));
  });
}

// PDF.js can emit a run for each cluster in a word. Keep connected script
// in the same Word run, stopping at every hyperlink boundary.
function contentRuns(block, available, options) {
  const { text, parts = [{ text }] } = block;
  const groups = [];
  for (const part of parts) {
    if (groups.length && groups.at(-1).link === part.link) groups.at(-1).text += part.text;
    else groups.push({ ...part });
  }
  return groups.flatMap((part) => linkedRuns(part.text, part.link, available, options));
}

function linkedRuns(text, link, available, options = {}) {
  const href = pdfLinkHref(link?.href);
  if (href) return [new ExternalHyperlink({ link: href, children: textRuns(text, { ...options, style: 'Hyperlink' }) })];
  if (available.has(link?.page)) return [new InternalHyperlink({ anchor: anchor(link.page),
    children: textRuns(text, { ...options, style: 'Hyperlink' }) })];
  return textRuns(text, options);
}

function editableTable(block, bookmark, available) {
  const columnWidths = wordTableWidths(block).map((width) => Math.floor(contentWidth * width));
  columnWidths[columnWidths.length - 1] += contentWidth - columnWidths.reduce((total, width) => total + width, 0);
  const headerRows = wordTableHeaderRows(block);
  return new Table({ width: { size: contentWidth, type: WidthType.DXA }, layout: TableLayoutType.FIXED,
    columnWidths, borders, margins: { top: 90, bottom: 90, left: 125, right: 125 },
    rows: wordTableRows(block).map((row, i) => new TableRow({ tableHeader: i < headerRows, children: row.map((cell, j) => {
      const { column, colSpan, rowSpan, header, text } = cell;
      const width = columnWidths.slice(column, column + colSpan).reduce((total, size) => total + size, 0);
      const sideMargin = Math.min(75, Math.floor(width / 20));
      const runs = contentRuns(cell, available, { bold: header, size: 21 });
      const rtl = rtlParagraph(cell);
      return new TableCell({
        width: { size: width, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
        columnSpan: colSpan > 1 ? colSpan : undefined, rowSpan: rowSpan > 1 ? rowSpan : undefined,
        ...(block.cells && { margins: { left: sideMargin, right: sideMargin } }),
        ...(header && { shading: { fill: 'EAF0F8' } }),
        children: [new Paragraph({ bidirectional: rtl, spacing: { before: 0, after: 0 },
          alignment: /^\d+(\.\d+)?$/u.test(text) ? AlignmentType.CENTER : rtl ? AlignmentType.RIGHT : AlignmentType.LEFT,
          children: [...(i === 0 && j === 0 && bookmark ? [bookmark] : []), ...runs] })],
      });
    }) })),
  });
}

function placedImage(block, page, language) {
  const ratio = Math.min(4 / 3, 624 / block.width, 740 / block.height);
  const description = language === 'zh' ? `PDF 第 ${page} 页的图像` : `Image from PDF page ${page}`;
  return new ImageRun({ type: 'png', data: new Uint8Array(block.data),
    transformation: { width: Math.max(1, Math.round(block.width * ratio)), height: Math.max(1, Math.round(block.height * ratio)) },
    altText: { name: 'PDF page ' + page, title: description, description } });
}

function wordNumbering() {
  const config = [];
  const continued = new Map();
  function numberList(list, level, parent) {
    const start = list.items[0].number ?? 1;
    const text = list.format === 'bullet' ? list.marker : `${list.prefix}%${level + 1}${list.suffix}`;
    const previous = level === 0 ? continued.get(list.id) : undefined;
    let family = previous?.next === start ? previous.family : parent;
    const style = family?.levels.find((entry) => entry.level === level);
    if (style && (style.format !== list.format || style.text !== text || (level && style.start !== start))) family = undefined;
    if (!family) {
      family = { reference: 'source-list-' + (config.length + 1), levels: [] };
      config.push(family);
    }
    if (!family.levels.some((entry) => entry.level === level)) {
      family.levels.push({ level, start, format: list.format, text, alignment: AlignmentType.RIGHT,
        style: { paragraph: { indent: listIndent(level) }, run: { font } } });
    }
    if (level === 0) continued.set(list.id, { family, next: list.items.at(-1).number == null ? 1 : start + list.items.length });
    return family;
  }
  return { config, numberList };
}

export async function createPdfWordDocument({ pages, filename, language, keepPageBreaks }) {
  const firstContent = pages.find(({ blocks }) => blocks.length)?.blocks[0];
  if (!firstContent) throw new Error('There is no content to write to Word.');
  const available = new Set(pages.filter(({ blocks }) => keepPageBreaks || blocks.length).map(({ number }) => number));
  const peerHeadingSize = pages.reduce((overall, page) => page.blocks.reduce((largest, block) =>
    block.kind === 'heading' && block !== firstContent ? Math.max(largest, block.fontSize ?? 0) : largest, overall), 0);
  const firstIsTitle = !peerHeadingSize || (firstContent.fontSize ?? 0) * .88 > peerHeadingSize;
  const children = [];
  const numbering = wordNumbering();

  function writeList(list, start, level = 0, parent) {
    const family = numbering.numberList(list, level, parent);
    for (const { body } of list.items) {
      let nestedWritten = false;
      for (const [index, block] of body.entries()) {
        if (block.kind === 'list') {
          writeList(block, [], level + 1, nestedWritten ? undefined : family);
          nestedWritten = true;
          continue;
        }
        const runs = contentRuns(block, available);
        children.push(new Paragraph({ bidirectional: rtlParagraph(block),
          ...(index === 0 ? { numbering: { reference: family.reference, level } } : { indent: { left: listIndent(level).left } }),
          children: [...start, ...runs] }));
        start = [];
      }
    }
  }

  for (const [index, page] of pages.entries()) {
    if (!keepPageBreaks && !page.blocks.length) continue;
    if (keepPageBreaks && index > 0) children.push(new Paragraph({ children: [new PageBreak()] }));
    let bookmark = new Bookmark({ id: anchor(page.number), children: [] });
    if (!page.blocks.length) {
      children.push(new Paragraph({ children: [bookmark] }));
      continue;
    }
    if (page.mode === 'ocr') {
      const note = language === 'zh' ? `文字来自 PDF 第 ${page.number} 页的扫描识别` : `Text recognized from PDF page ${page.number}`;
      children.push(new Paragraph({ spacing: { before: 125, after: 70 }, keepNext: true,
        children: [bookmark, ...textRuns(note, { italics: true, size: 20, color: '535861' })] }));
      bookmark = null;
    }
    for (const block of page.blocks) {
      const start = bookmark ? [bookmark] : [];
      if (block.kind === 'table') {
        // Word joins consecutive tables unless a paragraph separates them.
        if (children.at(-1) instanceof Table) children.push(new Paragraph({ spacing: { before: 0, after: 85, line: 55 } }));
        children.push(editableTable(block, bookmark, available));
      } else if (block.kind === 'list') {
        writeList(block, start);
      } else if (block.kind === 'image') {
        children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 115, after: 125 },
          children: [...start, placedImage(block, page.number, language)] }));
      } else if (block.kind === 'sourceLink') {
        const label = block.link.href ?? (language === 'zh' ? `PDF 第 ${block.link.page} 页` : `PDF page ${block.link.page}`);
        children.push(new Paragraph({ children: [...start, ...linkedRuns(label, block.link, available)] }));
      } else {
        const heading = block.kind === 'heading' ? (block === firstContent && firstIsTitle && page.mode !== 'ocr' ? HeadingLevel.TITLE :
          (block.fontSize ?? 0) >= peerHeadingSize * .88 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2) : undefined;
        const runs = contentRuns(block, available);
        const afterTable = !heading && children.at(-1) instanceof Table;
        children.push(new Paragraph({ heading, bidirectional: rtlParagraph(block), ...(afterTable && { spacing: { before: 145 } }),
          children: [...start, ...runs] }));
      }
      bookmark = null;
    }
  }

  const document = new Document({ creator: 'FellowEra', title: clean(filename.replace(/\.pdf$/i, '')),
    numbering: { config: numbering.config },
    styles: { default: {
      document: { run: { font, size: 22, color: '20242A' }, paragraph: { spacing: { line: 310, after: 105 } } },
      title: { run: { font, size: 42, bold: true, color: '000000' }, paragraph: { keepNext: true, spacing: { after: 250 } } },
      heading1: { run: { font, size: 30, bold: true, color: '000000' }, paragraph: { keepNext: true, spacing: { before: 230, after: 100 } } },
      heading2: { run: { font, size: 26, bold: true, color: '000000' }, paragraph: { keepNext: true, spacing: { before: 185, after: 85 } } },
    } },
    sections: [{ properties: { page: { size: { width: 12240, height: 15840 },
      margin: { top: 1180, bottom: 1180, left: 1440, right: 1440 } } }, children }],
  });
  return Packer.toArrayBuffer(document);
}
