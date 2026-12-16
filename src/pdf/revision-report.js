import { PDFDocument, rgb } from 'pdf-lib';
import { normalizePdfText, pdfTextWithFallback, selectPdfTextFont, wrapPdfText } from './pdf-text-layout.js';
import { ocrLanguageNames, ocrSelection } from './ocr-languages.js';
import { revisionReportLabels } from './revision-report-labels.js';
import { bookmarkReport, linkReportPage } from './report-navigation.js';
import { pageRangeText, revisionOcrNeedsReview, revisionOcrNotes, revisionSourcePages } from './revision-findings.js';

const width = 595;
const height = 842;
const margin = 43;
const bottom = 51;
const room = width - 2 * margin;
const gutter = 14;
const column = (room - gutter) / 2;
const ink = rgb(.10, .19, .17);
const muted = rgb(.31, .39, .37);
const green = rgb(.10, .36, .28);
const border = rgb(.80, .85, .83);
const panel = rgb(.963, .975, .969);
const highlight = [rgb(.99, .86, .83), rgb(.83, .95, .875)];
const orange = rgb(.75, .33, .10);
const bodySize = 10.5;
const leading = 15;

function reportNeedsReview(row) {
  return row.checkPair || row.partialText || row.incompleteAppearance || row.noVisualCheck || revisionOcrNeedsReview(row);
}

function wording(row, label) {
  return [row.text && label.text, row.appearance && label.appearance, row.order && label[row.order],
    reportNeedsReview(row) && label.review].filter(Boolean);
}

function changedLines(context, change, tail, clean, measure) {
  const prefix = clean(context);
  const edit = clean(change);
  const value = prefix + edit + clean(tail);
  let cursor = 0;
  return wrapPdfText(value, column - 24, (line) => measure(line), { keepClosingPunctuation: true }).map((line) => {
    if (!line) return { line };
    const start = value.indexOf(line, cursor);
    cursor = start + line.length;
    const first = Math.max(start, prefix.length);
    const last = Math.min(cursor, prefix.length + edit.length);
    if (last <= first) return { line };
    const x = measure(value.slice(start, first));
    return { line, x, width: measure(value.slice(start, last)) - x };
  });
}

export async function createRevisionReport(model, signal, base) {
  const label = model.labels ?? revisionReportLabels((zh, en) => model.language === 'zh' ? zh : en);
  const { names, selection, rows, scope, filter, options, wording: comparedWording } = model;
  const localizedFilter = scope === 'filtered' && model.direction !== 'rtl' ? normalizePdfText(model.filterLabel ?? '') : '';
  const excerpts = rows.flatMap(({ text }) => (text?.changes ?? []).flatMap(({ lead, before, after, tail, revisedLead, revisedTail }) =>
    [lead, before, after, tail, revisedLead, revisedTail].filter((value) => value !== undefined)));
  if (excerpts.reduce((sum, value) => sum + value.length, 0) > 1_500_000) {
    throw new Error('Choose a narrower filter or page range to export this amount of wording.');
  }
  const pdf = await PDFDocument.create();
  pdf.setTitle(label.title);
  pdf.setCreator('FellowEra');
  let recognition = '';
  if (options.text && options.ocr) {
    const languages = new Map([['eng', label.ocrEnglish], ['chi_sim+eng', label.ocrChinese], ['fra', label.ocrFrench], ['spa', label.ocrSpanish]]);
    const display = ocrLanguageNames((zh, en) => model.language === 'zh' ? zh : en, model.locale ?? model.language ?? 'en');
    recognition = languages.get(options.ocr.language) ?? ocrSelection(options.ocr.language).map((code) => display[code]).join(' + ');
  }
  const reportContents = [...Object.values(label), ...names, ...excerpts, recognition].map(normalizePdfText);
  const { font, missing } = await selectPdfTextFont(pdf, [...reportContents, localizedFilter], signal, base);
  const unavailable = new Set(missing);
  const clean = (value) => pdfTextWithFallback(value, unavailable);
  const measure = (text, size = bodySize) => font.widthOfTextAtSize(text, size);
  const textAt = (surface, text, x, y, size, color) => {
    if (text) surface.drawText(text, { x, y, size, color, font });
  };
  const sourceLabel = (side, pages, compact = false) => {
    if (!pages.length) return label[side] + ' · ' + label.missingPage;
    const range = pageRangeText(pages);
    const shown = compact && range.length > 25 ? pageRangeText(pages.slice(0, 5)) + '…' : range;
    return label[side + (pages.length === 1 ? 'Page' : 'Pages')].replace('%', shown);
  };
  const pairLabel = (row, side) => sourceLabel(side, revisionSourcePages(row, side), true);
  const pairTitle = (row) => pairLabel(row, 'earlier') + '  /  ' + pairLabel(row, 'revised');
  const pages = [];
  const index = [];
  const bookmarks = [];
  let page;
  let y;
  let position = 0;

  function addPage(section) {
    signal.throwIfAborted();
    if (pages.length >= 1400) throw new Error('Choose a narrower filter or page range to keep this report within 1,400 pages.');
    page = pdf.addPage([width, height]);
    pages.push(page);
    page.drawRectangle({ x: margin, y: height - 51, width: 27, height: 3, color: green });
    textAt(page, label.title, margin, height - 77, 21, ink);
    textAt(page, section, margin, height - 98, 10, muted);
    y = height - 124;
  }

  function line(value, size = bodySize, color = ink) {
    textAt(page, value, margin, y, size, color);
    y -= size + 5;
  }

  function paragraph(value, size = bodySize, color = ink, nextPage = () => addPage(label.overview)) {
    for (const entry of wrapPdfText(clean(value), room, (text) => measure(text, size))) {
      if (y < bottom + size) nextPage();
      line(entry, size, color);
    }
  }

  function rule() {
    page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, color: border, thickness: .6 });
    y -= 19;
  }

  addPage(label.overview);
  const overview = { page };
  bookmarks.push({ title: label.overview, target: overview });
  for (const [i, side] of ['earlier', 'revised'].entries()) {
    paragraph(label[side], 11, green);
    paragraph(names[i], 14);
    paragraph(label.selected + ' · ' + pageRangeText(selection[side]), 10, muted);
    y -= 10;
  }
  rule();
  const standardFilter = { changes: label.filterChanges, text: label.text, appearance: label.appearance,
    order: label.order, review: label.review, pages: label.filterPages }[filter];
  const filterName = localizedFilter && clean(localizedFilter) === localizedFilter ? localizedFilter : standardFilter;
  paragraph([label.scope, ...(scope === 'all' ? [label.all] : [label.filtered, filterName])].filter(Boolean).join(' · '), 11);
  paragraph(options.text ? options.appearance ? label.textAndAppearance : label.textOnly : label.appearanceOnly, 10, muted);
  if (options.text && options.continuousText) {
    paragraph(label.continuousWording, 10, muted);
    if (comparedWording?.limited) paragraph(label.continuousLimit, 10, muted);
    if (comparedWording?.hidden) paragraph(label.continuousHidden, 10, muted);
    const skipped = ['earlier', 'revised'].filter((side) => comparedWording?.coverage[side].length);
    if (skipped.length) paragraph(label.continuousMissing + ' ' + skipped.map((side) => sourceLabel(side, comparedWording.coverage[side])).join(' · '), 10, muted);
  }
  if (options.text && options.ocr) {
    paragraph(options.ocr.mode === 'all' ? label.ocrScopeAll : label.ocrScopeMissing, 10, muted);
    paragraph(recognition, 10, muted);
  }
  if (!options.text) paragraph(label.restricted, 10, muted);
  if (missing.length && reportContents.some((value) => clean(value) !== value)) paragraph(label.glyphs, 10, muted);
  y -= 10;
  paragraph(options.continuousText ? label.continuousCounts : label.counts, 10, muted);
  paragraph([
    label.text + ' ' + (options.continuousText ? rows.reduce((count, row) => count + (row.text?.total ?? 0), 0) : rows.filter((row) => row.text).length),
    label.appearance + ' ' + rows.filter((row) => row.appearance).length,
    label.order + ' ' + rows.filter((row) => row.order).length,
    label.review + ' ' + rows.filter(reportNeedsReview).length,
  ].join('    ·    '), 13, green);
  if (!rows.length) paragraph(label.empty);
  else {
    const indexPage = () => addPage(label.index);
    y -= 13;
    rule();
    line(label.index, 15, green);
    const indexStart = { page, top: y + 19 };
    bookmarks.push({ title: label.index, target: indexStart });
    for (const row of rows) {
      if (y < bottom + 43) indexPage();
      const record = { page, y };
      index.push(record);
      paragraph(pairTitle(row), 11, green, indexPage);
      paragraph(wording(row, label).join(' · '), 9.5, muted, indexPage);
      y -= 5;
      record.box = [margin, y + 4, width - margin, record.y + 13];
    }
  }

  function section(row, continuation) {
    if (continuation || y < bottom + 92) addPage(label.details);
    const top = y + 16;
    paragraph(pairTitle(row) + (continuation ? ' · ' + label.continued : ''), 14, green);
    const backY = y;
    line(label.back, 9, muted);
    linkReportPage(page, { page: index[position].page, top: index[position].y + 15 },
      [margin, backY - 4, margin + measure(label.back, 9) + 5, backY + 10]);
    rule();
    return { page, top };
  }

  function textPair(row, change) {
    const sides = ['before', 'after'].map((key) => {
      const lead = key === 'after' ? change.revisedLead ?? change.lead : change.lead;
      const tail = key === 'after' ? change.revisedTail ?? change.tail : change.tail;
      const lines = changedLines(lead, change[key], tail, clean, measure);
      if (!change[key]) lines.push({ line: label.absentWording });
      return lines;
    });
    const lines = Math.max(sides[0].length, sides[1].length);
    let first = 0;
    while (first < lines) {
      if (y < bottom + 67) section(row, true);
      const count = Math.min(lines - first, Math.floor((y - bottom - 40) / leading));
      const cardHeight = 36 + count * leading;
      sides.forEach((entries, side) => {
        const x = margin + side * (column + gutter);
        page.drawRectangle({ x, y: y - cardHeight, width: column, height: cardHeight, color: panel, borderColor: border, borderWidth: .6 });
        textAt(page, pairLabel(row, side ? 'revised' : 'earlier'), x + 12, y - 16, 9, green);
        entries.slice(first, first + count).forEach((entry, i) => {
          const baseline = y - 33 - i * leading;
          if (entry.width > 0) page.drawRectangle({ x: x + 12 + entry.x, y: baseline - 2, width: entry.width, height: bodySize + 3, color: highlight[side] });
          textAt(page, entry.line, x + 12, baseline, bodySize, ink);
        });
      });
      y -= cardHeight + 11;
      first += count;
    }
  }

  async function evidence(row, pictures) {
    const frame = 173;
    if (y < bottom + frame + 53) section(row, true);
    line(row.appearance?.regions.length ? label.marks : label.image, 10, green);
    for (const [i, side] of ['earlier', 'revised'].entries()) {
      const x = margin + i * (column + gutter);
      const number = pictures.pages[side];
      textAt(page, number ? sourceLabel(side, [number]) : label[side] + ' · ' + (row.sources ? label.noMorePages : label.missingPage), x + 5, y - 10, 9, muted);
      page.drawRectangle({ x, y: y - frame - 15, width: column, height: frame, color: panel, borderColor: border, borderWidth: .6 });
      if (!pictures[side]) {
        textAt(page, number ? label.imageFailure : row.sources ? label.noMorePages : label.missingPage, x + 12, y - 46, 10, muted);
        continue;
      }
      const image = await pdf.embedPng(pictures[side]);
      const scale = Math.min((column - 12) / image.width, (frame - 12) / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      const left = x + (column - w) / 2;
      const base = y - 15 - (frame + h) / 2;
      page.drawImage(image, { x: left, y: base, width: w, height: h });
      const crop = pictures.crop ?? { x: 0, y: 0, width: 1, height: 1 };
      for (const box of row.appearance?.regions ?? []) {
        page.drawRectangle({ x: left + (box.x - crop.x) * w / crop.width,
          y: base + (1 - (box.y + box.height - crop.y) / crop.height) * h,
          width: box.width * w / crop.width, height: box.height * h / crop.height, borderColor: orange, borderWidth: 1.1 });
      }
      await image.embed();
    }
    y -= frame + 28;
  }

  if (rows.length) y = 0;
  return {
    async append(pictures) {
      signal.throwIfAborted();
      const row = rows[position];
      const target = section(row, false);
      const record = index[position];
      linkReportPage(record.page, target, record.box);
      bookmarks.push({ title: pairTitle(row), target });
      const notes = [row.order && label[row.order], row.text?.total && (row.text.total === 1 ? label.oneText : label.textCount.replace('%', String(row.text.total))),
        row.appearance?.resized && label.size,
        row.appearance?.total > 0 && !row.appearance.resized &&
          (row.appearance.total === 1 ? label.oneRegion : label.regionCount.replace('%', String(row.appearance.total))),
        row.checkPair && label.paired, row.partialText && label.textPartial, row.incompleteAppearance && label.appearancePartial,
        row.noVisualCheck && label.appearanceSkipped,
        row.text?.coarse && label.coarse,
        (row.text?.changes.length < row.text?.total || !row.appearance?.resized && row.appearance?.regions.length < row.appearance?.total) && label.excerpt];
      const references = ['earlier', 'revised'].flatMap((side) => {
        const pages = revisionSourcePages(row, side);
        return pageRangeText(pages).length > 25 ? [sourceLabel(side, pages)] : [];
      });
      const recognition = revisionOcrNotes(row).map(({ side, page, status }) => sourceLabel(side, [page]) + ' · ' + label['ocr_' + status]);
      for (const note of [...notes.filter(Boolean), ...references, ...recognition]) paragraph(note, 10, muted, () => section(row, true));
      y -= 5;
      for (const change of row.text?.changes ?? []) textPair(row, change);
      for (const picture of pictures ?? []) await evidence(row, picture);
      y -= 15;
      position++;
    },
    async finish() {
      signal.throwIfAborted();
      if (position !== rows.length) throw new Error('The comparison report is incomplete.');
      bookmarkReport(pdf, bookmarks);
      pages.forEach((entry, i) => textAt(entry, String(i + 1) + ' / ' + String(pages.length), width - margin - 53, 31, 9, muted));
      return pdf.save({ useObjectStreams: false });
    },
  };
}
