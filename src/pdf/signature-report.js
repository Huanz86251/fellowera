import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { PDFDocument, rgb } from 'pdf-lib';
import { normalizePdfText, wrapPdfText } from './pdf-text-layout.js';
import { reportText } from './report-text.js';
import { reportBlock as block } from './signature-report-content.js';
import { bookmarkReport, linkReportPage } from './report-navigation.js';

const hashChunkBytes = 2 * 1024 * 1024;

export async function signatureReportDigests(file, revisions, signal) {
  const offsets = [...new Set([...revisions, file.size])].sort((a, b) => a - b);
  const hash = sha256.create();
  const digests = new Map();
  let start = 0;
  for (const end of offsets) {
    signal.throwIfAborted();
    while (start < end) {
      const next = Math.min(start + hashChunkBytes, end);
      const bytes = await file.slice(start, next).arrayBuffer();
      signal.throwIfAborted();
      hash.update(new Uint8Array(bytes));
      start = next;
    }
    digests.set(end, bytesToHex(hash.clone().digest()).toUpperCase());
  }
  hash.destroy();
  return digests;
}

const width = 595;
const height = 842;
const margin = 44;
const floor = 55;
const room = width - margin * 2;
const ink = rgb(.10, .19, .16);
const green = rgb(.11, .36, .26);
const muted = rgb(.33, .41, .37);
const warning = rgb(.55, .26, .12);
const rule = rgb(.82, .87, .84);
const styles = { body: [10.5, 15], note: [9.5, 14], heading: [15, 23], subhead: [11.5, 18], link: [11.5, 18] };
const colors = { ink, green, muted, warning };

export async function createSignatureReport(file, content, signal, base) {
  const { title, summaryTitle, indexTitle, anchorTitle, glyphNote, summary, sections, anchors } = content;
  const rows = [...summary, ...anchors, ...sections.flatMap(({ lines }) => lines)];
  const fingerprints = rows.filter(item => item.digestAt != null);
  const digests = await signatureReportDigests(file, fingerprints.map(item => item.digestAt), signal);
  for (const item of fingerprints) Object.assign(item, block(digests.get(item.digestAt)));
  const labels = [title, summaryTitle, indexTitle, anchorTitle, glyphNote];
  const messages = rows.map(({ text }) => text).filter(Boolean);
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator('FellowEra');
  const { clean, missing, measure, draw } = await reportText(pdf,
    [...labels, ...messages, ...sections.map(({ title }) => title)].map(normalizePdfText), signal, base);
  const wrap = (text, size) => wrapPdfText(clean(text), room, (line) => measure(line, size));
  const titleLines = wrap(title, 20);
  const bodyTop = height - 105 - (titleLines.length - 1) * 24;
  const outline = [];
  let page;
  let y = 0;

  const blockHeight = (item) => item.space ?? styles[item.style][1] * wrap(item.text, styles[item.style][0]).length;

  function addPage() {
    signal.throwIfAborted();
    page = pdf.addPage([width, height]);
    page.drawRectangle({ x: margin, y: height - 49, width: 30, height: 3, color: green });
    titleLines.forEach((line, index) => {
      draw(page, line, margin, height - 76 - index * 24, 20, ink);
    });
    y = bodyTop;
  }

  function reserve(space) {
    if (!page || y - space < floor) addPage();
  }

  function write(item, minimum = 0) {
    if (item.space) { y -= item.space; return; }
    const { text, style, tone } = item;
    const [size, leading] = styles[style];
    const textLines = wrap(text, size);
    reserve(leading * Math.min(3, textLines.length) + minimum);
    const location = { page, top: y + 19 };
    const targets = [];
    for (const line of textLines) {
      reserve(leading);
      draw(page, line, margin, y, size, colors[tone]);
      if (style === 'link' && line) targets.push({ page, rect: [margin, y - 3, margin + measure(line, size), y + size + 2] });
      y -= leading;
    }
    return { location, targets };
  }

  function begin(label, content = []) {
    const titleBlock = block(label, 'heading', 'green');
    const sectionHeight = content.reduce((space, item) => space + blockHeight(item), blockHeight(titleBlock));
    reserve(sectionHeight <= bodyTop - floor ? sectionHeight : 156);
    const { location: target } = write(titleBlock, 28);
    outline.push({ title: label, target });
    return target;
  }

  begin(summaryTitle);
  for (const item of summary) write(item);
  if (missing.length) write(block(glyphNote, 'note', 'muted'));
  y -= 16;
  begin(indexTitle);
  const links = [];
  for (const { title, coverage, outcome, integrityTone, reviewTone } of sections) {
    const { targets } = write(block(title, 'link', 'green'), coverage ? 46 : 18);
    write(block(outcome, 'note', integrityTone));
    if (coverage) write(block(coverage, 'note', reviewTone));
    links.push(targets);
    y -= 6;
  }
  for (const [i, section] of sections.entries()) {
    y -= 16;
    const target = begin(section.title, section.lines);
    for (const { page: from, rect } of links[i]) linkReportPage(from, target, rect);
    for (const item of section.lines) write(item, item.keep ?? (item.style === 'subhead' ? 15 : 0));
  }
  if (anchors.length) {
    y -= 16;
    begin(anchorTitle, anchors);
    for (const item of anchors) write(item);
  }
  bookmarkReport(pdf, outline);
  const pages = pdf.getPages();
  for (const [i, page] of pages.entries()) {
    const footer = 'FellowEra  ·  ' + (i + 1) + ' / ' + pages.length;
    page.drawLine({ start: { x: margin, y: 42 }, end: { x: width - margin, y: 42 }, thickness: .6, color: rule });
    draw(page, footer, width - margin - measure(footer, 9), 26, 9, muted);
  }
  signal.throwIfAborted();
  return pdf.save();
}
