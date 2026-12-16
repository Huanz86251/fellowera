import { drawioFile } from './drawio-format.js';
import { drawingImageType } from './external-drawing.js';
import { drawingSourceLimit as sourceLimit, locateDrawingImage } from './embedded-drawing.js';
import { buildDrawioProject } from './drawio-drawing.js';
import { maxDiagramPages } from './pages.js';
import { decodeSourceBase64, decodeSourceXml, inflateSource, readSourceXml, sourceIssue } from './source-xml.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const tag = (entry, name) => entry?.name === name && !entry.namespace;

export async function locateDrawio(file, signal) {
  signal.throwIfAborted();
  const explicit = drawioFile(file.name);
  if (!drawingImageType(file)) return explicit ? {} : null;
  const found = await locateDrawingImage(file, signal, explicit ? 'drawio' : null);
  if (found?.format !== 'drawio') return null;
  const { format, ...located } = found;
  return located;
}

async function pageModel(entry, budget, signal) {
  const [model] = entry.children;
  if (tag(model, 'mxGraphModel') && entry.children.length === 1 && !entry.body.trim()) return model;
  if (entry.children.length || !entry.body.trim()) throw sourceIssue('format', entry.line);
  let source = entry.body.trim();
  if (!source.startsWith('<')) {
    try {
      const compressed = new Blob([decodeSourceBase64(source)]);
      const bytes = await inflateSource(compressed, 'deflate-raw', budget.remaining, signal);
      if (!bytes) throw sourceIssue('size');
      source = decodeURIComponent(utf8.decode(bytes));
      budget.remaining -= bytes.byteLength;
    } catch (error) {
      signal.throwIfAborted();
      throw error.sourceIssue ? error : sourceIssue('archive', entry.line);
    }
  }
  const root = readSourceXml(source, { limit: sourceLimit });
  if (!tag(root, 'mxGraphModel')) throw sourceIssue('format', entry.line);
  return root;
}

export async function readDrawioFile(file, located, signal, names) {
  try {
    const found = located ?? await locateDrawio(file, signal);
    if (found?.issue) return found;
    if (!found) return { issue: { code: 'format' } };
    if (!found.source && file.size > sourceLimit) throw sourceIssue('size');
    let source = found.source;
    if (!source) {
      try { source = decodeSourceXml(new Uint8Array(await file.arrayBuffer())); }
      catch { throw sourceIssue('encoding'); }
    }
    signal.throwIfAborted();
    const root = readSourceXml(source, { limit: sourceLimit });
    const entries = tag(root, 'mxfile') ? root.children.filter((entry) => tag(entry, 'diagram')) : [];
    if (tag(root, 'mxGraphModel')) return await buildDrawioProject(file.name, [{ model: root }], signal, names);
    if (!entries.length) throw sourceIssue('format', root?.line);
    if (entries.length > maxDiagramPages) throw sourceIssue('pages');
    const pages = [];
    const ids = new Set();
    const budget = { remaining: sourceLimit * 2 - source.length };
    for (const entry of entries) {
      signal.throwIfAborted();
      const { id, name } = entry.attrs;
      if (id && ids.has(id)) throw sourceIssue('duplicatePage', entry.line);
      if (id) ids.add(id);
      pages.push({ id, name, model: await pageModel(entry, budget, signal) });
    }
    return await buildDrawioProject(file.name, pages, signal, names);
  } catch (error) {
    signal.throwIfAborted();
    if (!error.sourceIssue) throw error;
    return { issue: error.sourceIssue };
  }
}
