import { inspectPreflightPage } from './preflight-content.js';
import { inspectPreflightDocument, preflightPageControls } from './preflight-structure.js';
import { pdfCopyByteLimit, readPdfCopyInput } from './pdf-copy-worker.js';
import { readPreflightOrder } from './preflight-order.js';
import { planTableHeaders, readTaggedTableStructure } from './preflight-tables.js';
import { readTaggedWordLists } from './preflight-word-lists.js';
import { loadRewritablePdf, pdfVersion } from './rewritable-pdf.js';

let pages = [];
async function openSource(file) {
  if (file.size > pdfCopyByteLimit) return { status: 'size' };
  const bytes = await file.arrayBuffer();
  return loadRewritablePdf(bytes, { inspectSigned: true }).catch(() => ({ status: 'unreadable' }));
}

async function readFile(file, encrypted, checked, allowReview) {
  pages = [];
  if (encrypted) return { encrypted: true, structureAvailable: false, limitation: 'encrypted' };
  const { pdf, status } = await openSource(file);
  if (!pdf) return { encrypted: status === 'encrypted', structureAvailable: false, limitation: status };
  pages = pdf.getPages();
  const scope = new Set(checked);
  const facts = inspectPreflightDocument(pdf, pages, allowReview ? scope : undefined, scope);
  return { ...facts, encrypted: false, structureAvailable: true, rewritable: status === 'ready' && Number(facts.version) >= 1.4,
    total: pages.length };
}

async function wordStructure({ file, checked }) {
  const { pdf } = await openSource(file);
  if (!pdf) return { records: [], partial: true };
  const order = readPreflightOrder(pdf, pdf.getPages());
  const scope = new Set(checked);
  return { ...readTaggedTableStructure(pdf, scope, order), listPages: readTaggedWordLists(order, scope) };
}

async function writeDescriptions(payload) {
  const { status, bytes } = await readPdfCopyInput(payload);
  if (status !== 'ready') return { status };
  const [{ openQpdf }, { writePreflightDescriptions }] = await Promise.all([import('./qpdf-engine.js'), import('./preflight-description-copy.js')]);
  const qpdf = await openQpdf(payload.engine);
  return writePreflightDescriptions(qpdf, bytes, payload.changes);
}

async function readOrder(payload) {
  const { status, bytes } = await readPdfCopyInput(payload);
  if (status !== 'ready') return { status };
  const { pdf, status: documentStatus } = await loadRewritablePdf(bytes);
  if (!pdf) return { status: documentStatus };
  const { inspectPreflightOrder } = await import('./preflight-order.js');
  return { status: 'ready', ...inspectPreflightOrder(pdf, pdf.getPages()) };
}

async function writeOrder(payload) {
  const { status, bytes } = await readPdfCopyInput(payload);
  if (status !== 'ready') return { status };
  if (!Array.isArray(payload.changes) || !payload.changes.length || payload.changes.length > 1200) {
    throw new Error('Select at least one reading group.');
  }
  const [{ openQpdf }, { planReadingOrder }, { writePreflightObjectCopy }] = await Promise.all([
    import('./qpdf-engine.js'), import('./preflight-order.js'), import('./preflight-object-copy.js'),
  ]);
  return writePreflightObjectCopy(await openQpdf(payload.engine), bytes, (pdf, pages) => ({
    plans: [planReadingOrder(pdf, pages, payload.changes)], counts: { order: payload.changes.length },
  }));
}

async function writeTableHeaders(payload) {
  const { status, bytes } = await readPdfCopyInput(payload);
  if (status !== 'ready') return { status };
  if (!Array.isArray(payload.changes) || !payload.changes.length || payload.changes.length > 3200) {
    throw new Error('Select at least one table cell.');
  }
  const [{ openQpdf }, { writePreflightObjectCopy }] = await Promise.all([
    import('./qpdf-engine.js'), import('./preflight-object-copy.js'),
  ]);
  return writePreflightObjectCopy(await openQpdf(payload.engine), bytes, (pdf, pages) => {
    if (pdfVersion(pdf) < 1.5) throw new Error('Table header attributes require PDF 1.5.');
    return { plans: [planTableHeaders(pdf, pages, payload.changes)], counts: { tableCells: payload.changes.length } };
  });
}

function scanPages(numbers, progress) {
  const results = [];
  for (const number of numbers) {
    const page = pages[number - 1];
    if (!page) throw new Error('The source PDF does not contain that page.');
    const inspected = inspectPreflightPage(page);
    results.push({ ...inspected, ...preflightPageControls(page), page: number });
    if (results.length % 8 === 0 || results.length === numbers.length) progress({ checked: results.length, total: numbers.length });
  }
  return results;
}

self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    let value;
    if (action === 'open') value = await readFile(payload.file, payload.encrypted, payload.checked, payload.allowReview);
    else if (action === 'pages') value = scanPages(payload, (progress) => self.postMessage({ id, progress }));
    else if (action === 'descriptions-copy') value = await writeDescriptions(payload);
    else if (action === 'reading-order') value = await readOrder(payload);
    else if (action === 'reading-order-copy') value = await writeOrder(payload);
    else if (action === 'table-headers-copy') value = await writeTableHeaders(payload);
    else if (action === 'word-structure') value = await wordStructure(payload);
    else throw new Error('Unknown PDF delivery check.');
    self.postMessage({ id, value }, value.bytes ? [value.bytes.buffer] : []);
  } catch (issue) {
    self.postMessage({ id, error: { name: issue.name, message: action.endsWith('-copy') ? 'unverified' : issue.message } });
  }
};
