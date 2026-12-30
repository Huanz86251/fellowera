import { beginMarkedContent, cleanText, degrees, drawLinesOfText, endMarkedContent, lineSplit, PageSizes,
  PDFName, PDFNumber, PDFOperator, rgb } from 'pdf-lib';
import { displayedPageFrame } from './affine.js';
import { bookmarkTree } from './bookmarks.js';
import { canPrependPageBookmark, prependPageBookmark, readNativePageBookmarks } from './page-extract-outline.js';
import { readPageLabelSections, writePageLabelSections } from './page-label-file.js';
import { contentsEntryLimit, contentsLevels, contentsPageLimit, contentsText, contentsTextSizes,
  planContentsPages, selectContentsEntries } from './pdf-contents-layout.js';
import { formatPageLabel, insertPageLabelSection, pageLabelAt } from './pdf-page-labels.js';
import { prunePdfObjects } from './pdf-object-graph.js';
import { ContentsFontError, selectContentsTextFonts } from './pdf-text-layout.js';
import { insertReportPage, linkReportPage } from './report-navigation.js';
import { saveRewritablePdf } from './rewritable-pdf.js';
import { openLabelPdf } from './running-label-file.js';
import { runningLabelFileLimit } from './running-labels.js';
import { addGeneratedPageTags } from './tagged-pages.js';

const name = PDFName.of;
const ink = rgb(.12, .20, .17), muted = rgb(.25, .34, .30), rule = rgb(.50, .58, .54);
const papers = { a4: PageSizes.A4, letter: PageSizes.Letter };

function matchingPaper(pdf) {
  try {
    const page = pdf.getPage(0), frame = displayedPageFrame(page);
    const unit = page.node.lookup(name('UserUnit'));
    const scale = unit instanceof PDFNumber ? unit.asNumber() : 1;
    const width = frame.width * scale, height = frame.height * scale;
    return width >= 290 && width <= 1400 && height >= 350 && height <= 1700 ? [width, height] : null;
  } catch { return null; }
}

async function openContents(file, original) {
  if (Math.max(file.size, original?.size ?? 0) > runningLabelFileLimit) return { status: 'too-large' };
  return openLabelPdf(file, original);
}

function contentsSource(pdf) {
  const total = pdf.getPageCount();
  const sections = readPageLabelSections(pdf, total);
  const labels = Array.from({ length: total }, (_, index) => formatPageLabel(pageLabelAt(sections, index + 1), index + 1));
  const bookmarks = readNativePageBookmarks(pdf);
  return { total, sections, labels, bookmarks };
}

export async function inspectPdfContents(file, original) {
  const opened = await openContents(file, original);
  if (opened.status !== 'ready') return opened;
  const { pdf } = opened, { total, labels, bookmarks } = contentsSource(pdf);
  const entries = bookmarks.map(({ id, parentId, depth, title, availability, pageNumber }) =>
    ({ id, parentId, depth, title: contentsText(title).slice(0, 512), availability, pageNumber }));
  return { status: 'ready', total, labels, entries, match: matchingPaper(pdf), canAddBookmark: canPrependPageBookmark(pdf) };
}

function validatedOptions(draft, total, match) {
  const title = contentsText(draft.title);
  const paper = draft.paper === 'match' ? match : Object.hasOwn(papers, draft.paper) && papers[draft.paper];
  if (!title || title.length > 160 || !paper || !contentsTextSizes.includes(draft.textSize) ||
      !Number.isInteger(draft.levels) || draft.levels < 1 || draft.levels > contentsLevels ||
      !Number.isInteger(draft.offset) || draft.offset < 0 || draft.offset > total ||
      !['labels', 'physical'].includes(draft.numbers)) throw new Error('Review the contents title, placement, page size and bookmark levels.');
  return { ...draft, title, paper };
}

function newLabelPrefix(labels, word) {
  const used = new Set(labels.map((label) => label.replace(/\d+$/u, '')));
  const prefix = word + ' ';
  if (!used.has(prefix)) return prefix;
  let index = 2;
  while (used.has(prefix + index + ' · ')) index++;
  return prefix + index + ' · ';
}

function markedDrawer(page, useTags) {
  let next = 0;
  return (role, draw) => {
    const id = role === 'Artifact' || !useTags ? null : next++;
    if (useTags) page.pushOperators(id == null ? beginMarkedContent(name(role)) :
      PDFOperator.of('BDC', [name(role), page.node.context.obj({ MCID: id })]));
    draw();
    if (useTags) page.pushOperators(endMarkedContent());
    return id;
  };
}

function contentsTextDrawer(page, titleFont) {
  page.setFont(titleFont);
  const aliases = new Map();
  const zero = degrees(0);
  return (text, font, options) => {
    if (font === titleFont) {
      page.drawText(text, options);
      return;
    }
    // Keep a single page resource for the secondary face across all rows.
    if (!aliases.has(font)) aliases.set(font, page.node.newFontDictionary(font.name, font.ref));
    const lines = lineSplit(cleanText(text)).map((line) => font.encodeText(line));
    page.pushOperators(...drawLinesOfText(lines, {
      ...options, font: aliases.get(font), rotate: zero, xSkew: zero, ySkew: zero, lineHeight: 24,
    }));
  };
}

function drawContents(pdf, entries, layout, options, folioFont) {
  const { width, height, titleLines, titleFont, topSize, topLeading, margin, right, leading, folioY } = layout;
  const { offset, textSize, numbers, folio } = options;
  const tagged = pdf.catalog.has(name('StructTreeRoot'));
  const tags = new Map();
  let titleId;
  for (const [index, { blocks }] of layout.pages.entries()) {
    const pageIndex = offset + index;
    const page = insertReportPage(pdf, pageIndex, width, height);
    const drawText = contentsTextDrawer(page, titleFont);
    const mark = markedDrawer(page, tagged);
    const titleY = height - margin - topSize;
    const id = mark(index === 0 ? 'H' : 'Artifact', () =>
      titleLines.forEach((line, i) => drawText(line, titleFont, { x: margin, y: titleY - topLeading * i, size: topSize, color: ink })));
    if (index === 0) titleId = id;
    mark('Artifact', () => {
      const y = titleY - topLeading * (titleLines.length - 1) - 14;
      page.drawLine({ start: { x: margin, y }, end: { x: right, y }, thickness: .65, color: rule });
      const text = folio + ' ' + (index + 1) + ' / ' + layout.pages.length;
      drawText(text, folioFont, { x: right - folioFont.widthOfTextAtSize(text, 9), y: folioY, size: 9, color: muted });
    });
    for (const block of blocks) {
      const { row, x, baseline, rowSize, rowFont, labelFont, lines } = block;
      const label = numbers === 'physical' ? String(row.pageNumber + (row.pageNumber > offset ? layout.pages.length : 0)) : '';
      const leaders = [], quads = [];
      const id = mark(row.destination ? 'Link' : 'P', () => {
        lines.forEach(({ text, label: printed, last }, i) => {
          const y = baseline - leading * i;
          if (text) drawText(text, rowFont, { x, y, size: rowSize, color: ink });
          if (printed !== undefined) {
            const value = label && last ? label : printed;
            const start = right - labelFont.widthOfTextAtSize(value, textSize);
            if (value) drawText(value, labelFont, { x: start, y, size: textSize, color: muted });
            const end = x + rowFont.widthOfTextAtSize(text, rowSize);
            if (text && start - end > 24) leaders.push({ start: { x: end + 7, y: y + 2 }, end: { x: start - 7, y: y + 2 } });
          }
          if (row.destination) {
            const top = y + rowSize * .85 + 1, bottom = y - rowSize * .3;
            quads.push(x, top, right, top, x, bottom, right, bottom);
          }
        });
      });
      if (leaders.length) mark('Artifact', () =>
        leaders.forEach((points) => page.drawLine({ ...points, thickness: .65, dashArray: [1, 3], color: rule })));
      const link = row.destination && linkReportPage(page, { view: row.destination },
        [x, quads.at(-1), right, quads[1]], { label: row.title, quads });
      if (tagged) {
        const segments = tags.get(row.id) ?? [];
        segments.push({ pageIndex, id, link });
        tags.set(row.id, segments);
      }
    }
  }
  if (tagged) installContentsTags(pdf, entries, tags, offset, layout.pages.length, titleId);
}

function installContentsTags(pdf, entries, segments, offset, count, titleId) {
  const { context } = pdf, { children } = bookmarkTree(entries);
  const indices = Array.from({ length: count }, (_, i) => offset + i);
  addGeneratedPageTags(pdf, indices, (bind) => {
    const ref = context.nextRef();
    const heading = context.nextRef();
    context.assign(heading, context.obj({ Type: 'StructElem', S: 'H', P: ref, K: bind(offset, heading, titleId) }));

    function toc(rows, parent) {
      const list = context.nextRef();
      const kids = rows.map((entry) => {
        const item = context.nextRef(), paragraph = context.nextRef();
        const content = segments.get(entry.id);
        let paragraphKids;
        if (entry.destination) {
          const reference = context.nextRef(), link = context.nextRef();
          const marks = content.flatMap(({ pageIndex, id, link: annotation }) => bind(pageIndex, link, id, annotation));
          context.assign(link, context.obj({ Type: 'StructElem', S: 'Link', P: reference, K: marks }));
          context.assign(reference, context.obj({ Type: 'StructElem', S: 'Reference', P: paragraph, K: link }));
          paragraphKids = reference;
        } else paragraphKids = content.flatMap(({ pageIndex, id }) => bind(pageIndex, paragraph, id));
        context.assign(paragraph, context.obj({ Type: 'StructElem', S: 'P', P: item, K: paragraphKids }));
        const nested = children.get(entry.id);
        context.assign(item, context.obj({ Type: 'StructElem', S: 'TOCI', P: list,
          K: nested ? [paragraph, toc(nested, item)] : paragraph }));
        return item;
      });
      context.assign(list, context.obj({ Type: 'StructElem', S: 'TOC', P: parent, K: kids }));
      return list;
    }
    context.assign(ref, context.obj({ Type: 'StructElem', S: 'Part', K: [heading, toc(children.get(null), ref)] }));
    return ref;
  });
}

export async function preparePdfContents({ file, original, draft, excluded, base, signal }) {
  signal.throwIfAborted();
  const opened = await openContents(file, original);
  if (opened.status !== 'ready') return opened;
  const { pdf } = opened, { total, labels, sections, bookmarks } = contentsSource(pdf);
  const options = validatedOptions(draft, total, matchingPaper(pdf));
  const { offset, title, paper, textSize, levels, numbers, folio } = options;
  const included = selectContentsEntries(bookmarks, levels, new Set(excluded));
  const linked = included.filter(({ destination }) => destination).length;
  if (!linked) throw new Error('Select at least one bookmark that points to a page in this PDF.');
  if (included.length > contentsEntryLimit) throw new Error('Select at most 5,000 contents entries for one copy.');
  const entries = included.map((row) => ({ ...row, title: contentsText(row.title) || draft.untitled,
    label: row.destination ? labels[row.pageNumber - 1] || String(row.pageNumber) : '' }));
  const folioSample = folio + ' 0123456789 /';
  const texts = [title, folioSample, ...entries.flatMap(({ title, label }) => numbers === 'labels' ? [title, label] : [title])];
  let fontFor;
  try { fontFor = await selectContentsTextFonts(pdf, texts, signal, base); }
  catch (issue) {
    const diagnostic = issue instanceof ContentsFontError && issue.diagnostics.get(title);
    if (diagnostic) throw new DOMException(diagnostic, 'PdfContentsTitleFontError');
    throw issue;
  }
  const folioFont = fontFor(folioSample);
  const finalNumberDigits = numbers === 'physical' ? String(total + contentsPageLimit).length : 0;
  const layout = planContentsPages({ entries, width: paper[0], height: paper[1], title, size: textSize, fontFor, digitFont: folioFont, finalNumberDigits });
  const inserted = layout.pages.length;
  drawContents(pdf, entries, layout, options, folioFont);
  writePageLabelSections(pdf, insertPageLabelSection(sections, total, offset, inserted, newLabelPrefix(labels, folio)));
  if (options.bookmark) prependPageBookmark(pdf, bookmarks, title, pdf.getPage(offset));
  prunePdfObjects(pdf.context);
  const bytes = await saveRewritablePdf(pdf);
  signal.throwIfAborted();
  if (bytes.byteLength > runningLabelFileLimit) return { status: 'too-large' };
  return { status: 'ready', bytes, offset, inserted, total: total + inserted, linked };
}
