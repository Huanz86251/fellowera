import { PDFName, PDFOperator, StandardFonts, beginMarkedContent, endMarkedContent, rgb } from 'pdf-lib';
import { normalizePdfText, wrapPdfText } from './pdf-text-layout.js';
import { embedPdfSubset, readCjkFont, readContentsFont } from './font.js';
import { insertReportPage, linkReportPage } from './report-navigation.js';
import { defaultReviewDiscussion, reviewCopyLabel } from './review-copy-labels.js';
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

function discussionEntries(messages, copy) {
  return messages.map(({ author, text, state, reply, date }) => {
    const status = Object.hasOwn(copy.states, state) ? copy.states[state] : state;
    return {
      byline: normalizePdfText([reply ? copy.reply : copy.comment, author || copy.unnamed, date].filter(Boolean).join(' · ')),
      body: normalizePdfText([status, text].filter(Boolean).join(' · ')),
    };
  });
}

function draftLength({ heading, entries }) {
  return entries.reduce((sum, { byline, body }) => sum + byline.length + body.length, heading.length);
}

function coveredEntries(entries, coverage) {
  return entries.every(({ byline, body }) => coveredReviewText(byline, coverage) && coveredReviewText(body, coverage));
}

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

async function localizeReviewSummary(pdf, prepared, copy, standard, cjk, { signal, base, length, rows }) {
  if (!copy || !prepared.drafts.length) return prepared;
  const formatPage = new Intl.NumberFormat(copy.locale, { useGrouping: false }).format;
  const title = normalizePdfText(copy.title);
  const continued = normalizePdfText(copy.continued);
  const samples = [title, continued, formatPage(1234567890)];
  const standardCoverage = new Set(standard.getCharacterSet());
  const messages = new Map(rows.map((row) => [row.id, row.messages]));
  const drafts = [];
  let localizedLength = length - prepared.title.length - prepared.continued.length + title.length + continued.length;
  for (const row of prepared.drafts) {
    const heading = normalizePdfText(copy.page.replace('{page}', () => formatPage(row.number)) +
      ' · ' + (copy.labels[row.kind] ?? copy.annotation));
    const entries = discussionEntries(messages.get(row.id), copy);
    samples.push(heading);
    // A byline may need a different face from the original comment, e.g. Polish above Japanese.
    const coverage = row.font === standard ? standardCoverage : cjk.coverage;
    const reportText = new Set();
    for (const { byline, body } of entries) {
      if (!coveredReviewText(byline, coverage)) reportText.add(byline);
      if (!coveredReviewText(body, coverage)) reportText.add(body);
    }
    for (const value of reportText) samples.push(value);
    const draft = { ...row, heading, entries, reportText };
    localizedLength += draftLength(draft) - draftLength(row);
    drafts.push(draft);
  }
  if (localizedLength > 500_000) return prepared;

  const fits = (coverage) => samples.every((sample) => coveredReviewText(sample, coverage));
  let font = standard;
  if (!fits(standardCoverage)) {
    const needsCjk = ['zh-Hant', 'ja', 'ko'].includes(copy.locale);
    try {
      const [{ create }, bytes] = await Promise.all([
        import('fontkit'), needsCjk ? cjk.bytes ?? readCjkFont(signal, base) : readContentsFont(signal, base),
      ]);
      signal.throwIfAborted();
      const coverage = new Set(create(bytes).characterSet);
      if (!fits(coverage)) return prepared;
      font = needsCjk && cjk.font ? cjk.font : await embedPdfSubset(pdf, bytes, signal);
    } catch {
      signal.throwIfAborted();
      return prepared;
    }
  }
  return { ...prepared, title, titleFont: font, continued, formatPage,
    drafts: drafts.map((row) => ({ ...row, headingFont: font })) };
}

function coveredReviewText(value, coverage) {
  for (const char of value) if (char !== '\n' && !coverage.has(char.codePointAt(0))) return false;
  return true;
}

export async function prepareReviewSummary(pdf, rows, { signal, base, language, summaryCopy }) {
  if (!rows.length) return { drafts: [], blocked: [] };
  const choose = (zh, en) => language === 'zh' ? zh : en;
  const title = choose('审阅摘要', 'Review summary');
  const discussion = defaultReviewDiscussion(language);
  const { continued } = discussion;
  const drafts = rows.map(({ id, page, number, kind, messages }) => ({
    id, page, kind, number, heading: choose(`第 ${number} 页`, `Page ${number}`) + ' · ' + choose(...reviewCopyLabel(kind)),
    entries: discussionEntries(messages, discussion),
  }));
  const length = drafts.reduce((sum, draft) => sum + draftLength(draft), title.length + continued.length);
  if (length > 500_000) {
    throw new Error('Choose fewer discussions to keep the PDF summary within the local text limit.');
  }
  signal.throwIfAborted();
  const standard = await pdf.embedFont(StandardFonts.Helvetica);
  const standardCoverage = new Set(standard.getCharacterSet());
  const standardTitle = coveredReviewText(title, standardCoverage);
  const fits = ({ heading, entries }, coverage) => coveredReviewText(continued, coverage) &&
    coveredReviewText(heading, coverage) && coveredEntries(entries, coverage);
  const standardDrafts = drafts.map((draft) => fits(draft, standardCoverage));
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
  const fallbackDrafts = drafts.map((draft, index) => !standardDrafts[index] && fits(draft, fallbackCoverage));
  const fallback = fallbackDrafts.includes(true) || !standardTitle && standardDrafts.includes(true) ? await embedPdfSubset(pdf, bytes, signal) : null;
  const prepared = { title, continued, titleFont: standardTitle ? standard : fallback,
    drafts: drafts.flatMap((draft, index) => standardDrafts[index] ? [{ ...draft, font: standard }] :
      fallbackDrafts[index] ? [{ ...draft, font: fallback }] : []),
    blocked: drafts.flatMap(({ id }, index) => standardDrafts[index] || fallbackDrafts[index] ? [] : [id]) };
  return localizeReviewSummary(pdf, prepared, summaryCopy, standard, { bytes, font: fallback, coverage: fallbackCoverage },
    { signal, base, length, rows });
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
    page = insertReportPage(pdf, pdf.getPageCount(), width, height);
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
    const font = row.reportText?.has(text) ? row.headingFont : row.font;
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
