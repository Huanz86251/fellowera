import { PDFName, PDFOperator, StandardFonts, beginMarkedContent, endMarkedContent, rgb } from 'pdf-lib';
import { normalizePdfText, wrapPdfText } from './pdf-text-layout.js';
import { embedPdfSubset, readCjkFont, readContentsFont } from './font.js';
import { linkReportPage } from './report-navigation.js';
import { reviewCopyLabel } from './review-copy-labels.js';
import { resolvedTagRole, tagEntries, tagValue } from './tagged-page-objects.js';
import { addGeneratedPageTags } from './tagged-pages.js';

const name = PDFName.of;
const width = 595;
const height = 842;
const margin = 46;
const ink = rgb(.12, .23, .19);
const accent = rgb(.16, .38, .29);
const rule = rgb(.82, .88, .83);
const size = 11;
const leading = 16;
const states = {
  accepted: ['已接受', 'Accepted'], rejected: ['已拒绝', 'Rejected'], cancelled: ['已取消', 'Cancelled'],
  completed: ['已解决', 'Resolved'], none: ['重新打开', 'Reopened'], marked: ['已标记', 'Marked'], unmarked: ['已取消标记', 'Unmarked'],
};

function summaryHeadingRole(pdf) {
  const root = tagValue(pdf.catalog, 'StructTreeRoot');
  const mapping = tagValue(root, 'RoleMap');
  const pending = tagEntries(root, 'K');
  const seen = new Set();
  let remaining = 120_000;
  while (pending.length) {
    if (pending.length > remaining) return 'P';
    remaining--;
    const entry = pdf.context.lookup(pending.pop());
    if (seen.has(entry) || !(tagValue(entry, 'S') instanceof PDFName)) continue;
    seen.add(entry);
    const role = resolvedTagRole(entry, mapping);
    if (/^H[1-9]\d*$/u.test(role?.decodeText() ?? '')) return 'H1';
    const children = tagEntries(entry, 'K');
    if (pending.length + children.length > remaining) return 'P';
    for (const child of children) pending.push(child);
  }
  return 'H';
}

async function localizeReviewSummary(pdf, prepared, copy, standard, cjk, { signal, base, length }) {
  if (!copy || !prepared.drafts.length) return prepared;
  const formatPage = new Intl.NumberFormat(copy.locale, { useGrouping: false }).format;
  const headings = prepared.drafts.map(({ number, kind }) => normalizePdfText(
    copy.page.replace('{page}', () => formatPage(number)) + ' · ' + (copy.labels[kind] ?? copy.annotation)));
  const title = normalizePdfText(copy.title);
  const continued = normalizePdfText(copy.continued);
  const samples = [title, continued, formatPage(1234567890), ...headings];
  const templateLength = title.length + continued.length + headings.reduce((sum, heading) => sum + heading.length, 0);
  const oldLength = prepared.title.length + prepared.continued.length +
    prepared.drafts.reduce((sum, { heading }) => sum + heading.length, 0);
  if (length - oldLength + templateLength > 500_000) return prepared;

  let font = standard;
  const standardCoverage = new Set(standard.getCharacterSet());
  if (!samples.every((sample) => coveredReviewText(sample, standardCoverage))) {
    const needsCjk = ['zh-Hant', 'ja', 'ko'].includes(copy.locale);
    try {
      const [{ create }, bytes] = await Promise.all([
        import('fontkit'), needsCjk ? cjk.bytes ?? readCjkFont(signal, base) : readContentsFont(signal, base),
      ]);
      signal.throwIfAborted();
      const coverage = new Set(create(bytes).characterSet);
      if (!samples.every((sample) => coveredReviewText(sample, coverage))) return prepared;
      font = needsCjk && cjk.font ? cjk.font : await embedPdfSubset(pdf, bytes, signal);
    } catch {
      signal.throwIfAborted();
      return prepared;
    }
  }
  return { ...prepared, title, titleFont: font, continued, formatPage,
    drafts: prepared.drafts.map((row, index) => ({ ...row, heading: headings[index], headingFont: font })) };
}

function coveredReviewText(value, coverage) {
  for (const char of value) if (char !== '\n' && !coverage.has(char.codePointAt(0))) return false;
  return true;
}

export async function prepareReviewSummary(pdf, rows, { signal, base, language, summaryCopy }) {
  if (!rows.length) return { drafts: [], blocked: [] };
  const choose = (zh, en) => language === 'zh' ? zh : en;
  const title = choose('审阅摘要', 'Review summary');
  const continued = choose('（续）', ' (continued)');
  const drafts = rows.map(({ id, page, number, kind, messages }) => ({
    id, page, kind, number, heading: choose(`第 ${number} 页`, `Page ${number}`) + ' · ' + choose(...reviewCopyLabel(kind)),
    entries: messages.map(({ author, text, state, reply, date }) => ({
      byline: normalizePdfText([reply ? choose('回复', 'Reply') : choose('批注', 'Comment'), author || choose('未署名', 'Unnamed reviewer'), date].filter(Boolean).join(' · ')),
      body: normalizePdfText(state ? [choose(...(states[state] ?? [state, state])), text].filter(Boolean).join(' · ') : text),
    })),
  }));
  const text = drafts.map(({ heading, entries }) => [heading, ...entries.flatMap(({ byline, body }) => [byline, body])]);
  const length = text.flat().reduce((sum, value) => sum + value.length, title.length + continued.length);
  if (length > 500_000) {
    throw new Error('Choose fewer discussions to keep the PDF summary within the local text limit.');
  }
  signal.throwIfAborted();
  const standard = await pdf.embedFont(StandardFonts.Helvetica);
  const standardCoverage = new Set(standard.getCharacterSet());
  const standardTitle = coveredReviewText(title, standardCoverage);
  const standardDrafts = text.map((values) =>
    coveredReviewText(continued, standardCoverage) && values.every((value) => coveredReviewText(value, standardCoverage)));
  let bytes, fallbackCoverage = new Set();
  if (!standardTitle || standardDrafts.includes(false)) {
    const [fontkit, data] = await Promise.all([import('fontkit'), readCjkFont(signal, base)]);
    signal.throwIfAborted();
    bytes = data;
    fallbackCoverage = new Set(fontkit.create(data).characterSet);
  }
  if (!standardTitle && !coveredReviewText(title, fallbackCoverage)) {
    throw new Error('The local PDF font cannot draw the review summary heading.');
  }
  const fallbackDrafts = text.map((values, index) => !standardDrafts[index] &&
    coveredReviewText(continued, fallbackCoverage) && values.every((value) => coveredReviewText(value, fallbackCoverage)));
  const fallback = fallbackDrafts.includes(true) || !standardTitle && standardDrafts.includes(true) ? await embedPdfSubset(pdf, bytes, signal) : null;
  const prepared = { title, continued, titleFont: standardTitle ? standard : fallback,
    drafts: drafts.flatMap((draft, index) => standardDrafts[index] ? [{ ...draft, font: standard }] :
      fallbackDrafts[index] ? [{ ...draft, font: fallback }] : []),
    blocked: drafts.flatMap(({ id }, index) => standardDrafts[index] || fallbackDrafts[index] ? [] : [id]) };
  return localizeReviewSummary(pdf, prepared, summaryCopy, standard, { bytes, font: fallback }, { signal, base, length });
}

export function appendReviewSummary(pdf, { drafts, title, continued, titleFont, formatPage = String }, signal) {
  if (!drafts.length) return 0;
  const room = width - margin * 2;
  const { context } = pdf;
  const tagged = pdf.catalog.has(name('StructTreeRoot'));
  const heading = tagged ? summaryHeadingRole(pdf) : 'H';
  const start = pdf.getPageCount();
  const blocks = [];
  let page;
  let y = 0;
  let count = 0;
  let nextMcid = 0;

  function draw(role, paint) {
    if (!tagged) { paint(); return; }
    const mcid = role === 'Artifact' ? null : nextMcid++;
    page.pushOperators(mcid === null ? beginMarkedContent(name(role)) :
      PDFOperator.of('BDC', [name(role), context.obj({ MCID: mcid })]));
    const link = paint();
    page.pushOperators(endMarkedContent());
    if (mcid !== null) blocks.push({ role, index: start + count - 1, mcid, link });
  }

  function newPage() {
    signal.throwIfAborted();
    if (++count > 300) throw new Error('Choose fewer discussions to keep the PDF summary within 300 pages.');
    page = pdf.addPage([width, height]);
    nextMcid = 0;
    draw(count === 1 ? heading : 'Artifact', () => page.drawText(title, { x: margin, y: height - 60, size: 22, font: titleFont, color: ink }));
    draw('Artifact', () => page.drawText(formatPage(count), { x: width - margin - 14, y: 32, size, font: titleFont, color: accent }));
    y = height - 101;
  }

  function section(row, continuation) {
    if (y < 100) newPage();
    const label = row.heading + (continuation ? continued : '');
    const font = row.headingFont ?? row.font;
    draw('Artifact', () => page.drawLine({
      start: { x: margin, y: y + 18 }, end: { x: width - margin, y: y + 18 }, color: rule, thickness: .65,
    }));
    draw('Link', () => {
      page.drawText(label, { x: margin, y, size: 13, font, color: accent });
      const rectangle = [margin, y - 4, margin + font.widthOfTextAtSize(label, 13) + 6, y + 14];
      return linkReportPage(page, { page: row.page }, rectangle, tagged ? { label } : undefined);
    });
    y -= 24;
  }

  function paragraph(row, text, color) {
    const { font } = row;
    let lines = [];
    function flush() {
      if (!lines.length) return;
      draw('P', () => {
        for (const [line, baseline] of lines) page.drawText(line, { x: margin, y: baseline, size, font, color });
      });
      lines = [];
    }
    for (const line of wrapPdfText(text, room, (value) => font.widthOfTextAtSize(value, size))) {
      if (y < 56) { flush(); newPage(); section(row, true); }
      if (line) lines.push([line, y]);
      y -= leading;
    }
    flush();
  }

  for (const row of drafts) {
    section(row, false);
    for (const { byline, body } of row.entries) {
      if (y < 84) { newPage(); section(row, true); }
      paragraph(row, byline, accent);
      paragraph(row, body, ink);
      y -= 10;
    }
    y -= 7;
  }
  if (tagged) addGeneratedPageTags(pdf, Array.from({ length: count }, (_, index) => start + index), (bind) => {
    const part = context.nextRef();
    const kids = blocks.map(({ role, index, mcid, link }) => {
      const owner = context.nextRef();
      context.assign(owner, context.obj({ Type: 'StructElem', S: role, P: part, K: bind(index, owner, mcid, link) }));
      return owner;
    });
    context.assign(part, context.obj({ Type: 'StructElem', S: 'Part', K: kids }));
    return part;
  });
  return count;
}
