import { PDFDict, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { compactPageLabelSections, isPhysicalPageLabels, pageLabelSectionLimit, pageLabelStyles, projectPageLabelSections,
  standardPageLabels, validPageLabelSections } from './pdf-page-labels.js';
import { pdfHexString, pdfTreePairs, prunePdfObjects, writePdfTree } from './pdf-object-graph.js';
import { openLabelPdf } from './running-label-file.js';
import { saveRewritablePdf } from './rewritable-pdf.js';
import { runningLabelFileLimit } from './running-labels.js';

const name = PDFName.of;
const labelsKey = name('PageLabels');
const styles = new Map([...pageLabelStyles].map(([style, value]) => [value ? name(value) : undefined, style]));

function prefixText(value) {
  if (!value) return '';
  const text = value instanceof PDFHexString ? pdfHexString(value.asString()) : value;
  const bytes = text.asBytes();
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  return text.decodeText();
}

export function readPageLabelSections(pdf, total) {
  const root = pdf.catalog.lookup(labelsKey);
  if (!root) return standardPageLabels;
  const unreadable = () => new Error('This PDF has navigation labels outside the supported range or an unreadable label tree.');
  const pairs = pdfTreePairs(root, 'Nums', pageLabelSectionLimit);
  if (!pairs.length) throw unreadable();
  const sections = pairs.map(([key, reference]) => {
    const rule = pdf.context.lookup(reference);
    if (!(key instanceof PDFNumber) || !(rule instanceof PDFDict)) throw unreadable();
    const style = styles.get(rule.lookup(name('S')));
    const prefix = rule.lookup(name('P'));
    const start = rule.lookup(name('St'));
    if (style === undefined || prefix && !(prefix instanceof PDFString || prefix instanceof PDFHexString) ||
        start && !(start instanceof PDFNumber)) throw unreadable();
    return { firstPage: key.asNumber(), style, prefix: prefixText(prefix), firstNumber: style === null ? 1 : start?.asNumber() ?? 1 };
  }).sort((a, b) => a.firstPage - b.firstPage);
  if (!validPageLabelSections(sections, total)) throw unreadable();
  return sections;
}

export async function inspectPageLabelFile(file, original) {
  const opened = await openLabelPdf(file, original);
  if (opened.status !== 'ready') return opened;
  const total = opened.pdf.getPageCount();
  return { status: 'ready', total, sections: readPageLabelSections(opened.pdf, total) };
}

export function writePageLabelSections(pdf, sections) {
  const { context } = pdf;
  const total = pdf.getPageCount();
  if (!validPageLabelSections(sections, total)) throw new Error('Review the navigation label ranges and numbering limits.');
  if (isPhysicalPageLabels(sections)) pdf.catalog.delete(labelsKey);
  else {
    const pairs = sections.map(({ firstPage, style, prefix, firstNumber }) => [firstPage, context.obj({
      ...(style !== null && { S: pageLabelStyles.get(style) }),
      ...(prefix && { P: PDFHexString.fromText(prefix) }),
      ...(style !== null && firstNumber !== 1 && { St: firstNumber }),
    })]);
    pdf.catalog.set(labelsKey, writePdfTree(context, 'Nums', pairs));
  }
}

export function repairFixedPageCopyLabels(source, output, mapping) {
  if (!source.catalog.has(labelsKey)) return;
  const total = output.getPageCount();
  let original, native;
  try {
    original = readPageLabelSections(source, source.getPageCount());
    native = readPageLabelSections(output, total);
  } catch { return; }
  const inherited = projectPageLabelSections(original, mapping).filter(({ style }) => style === null);
  if (!inherited.length) return;

  const copied = new Set(inherited.map(({ firstPage }) => firstPage));
  const nextPages = inherited.flatMap(({ firstPage }) => {
    const next = firstPage + 1;
    return next < total && !copied.has(next) ? [{ from: next + 1, to: next }] : [];
  });
  const staged = new Map(native.map((section) => [section.firstPage, section]));
  // Resume the engine's numbering on the first page after a fixed copy.
  for (const section of [...projectPageLabelSections(native, nextPages), ...inherited]) {
    staged.set(section.firstPage, section);
  }
  const sections = compactPageLabelSections([...staged.values()].sort((left, right) => left.firstPage - right.firstPage));
  if (validPageLabelSections(sections, total)) writePageLabelSections(output, sections);
}

export async function preparePageLabelFile({ file, original, sections, signal }) {
  signal.throwIfAborted();
  const opened = await openLabelPdf(file, original);
  if (opened.status !== 'ready') return opened;
  const { pdf } = opened;
  const total = pdf.getPageCount();
  writePageLabelSections(pdf, sections);
  prunePdfObjects(pdf.context);
  signal.throwIfAborted();
  const bytes = await saveRewritablePdf(pdf);
  if (bytes.byteLength > runningLabelFileLimit) return { status: 'too-large' };
  return { status: 'ready', total, bytes };
}
