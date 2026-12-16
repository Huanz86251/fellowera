import { drawioPlainText } from './drawio-style.js';
import { assembleMindMap } from './mind-map-drawing.js';
import { foldedMindMap } from './mind-map.js';
import { mapCaption } from './mind-map-text.js';
import { maxDiagramObjects } from './model.js';
import { cleanPageName, makePage } from './pages.js';
import { displayName } from './project-file.js';
import { importedProject } from './project-import.js';
import { decodeSourceXml, readSourceXml, sourceIssue } from './source-xml.js';

const byteLimit = 8 * 1024 * 1024;
const versions = new Set(['1.0', '1.1', '2.0']);
const knownNamespaces = new Set(['', 'http://opml.org/spec2', 'https://opml.org/spec2']);
const inlineTags = new Set(('a abbr audio b bdi bdo blockquote br code dd del div dl dt em figure figcaption h1 h2 h3 h4 h5 h6 ' +
  'i iframe img kbd li mark mention object ol p pre q s samp script small span strike strong style sub sup table tbody td th thead ' +
  'time tr u ul var video').split(' '));
const fits = (topics, roots = 1) => 2 * topics - roots <= maxDiagramObjects;

function collector() {
  const items = new Map();
  return {
    note(code, line, count = 1) {
      const prior = items.get(code);
      if (prior) prior.count += count;
      else items.set(code, { code, line, count });
    },
    list: () => Array.from(items.values()),
  };
}

function sourcePart(parent, name) {
  return parent.children.find((part) => part.name === name && part.namespace === parent.namespace);
}

function complete(attrs, warn, line) {
  const flag = (attrs._complete ?? attrs.complete)?.trim().toLowerCase();
  const status = attrs._status?.trim().toLowerCase();
  if (flag === 'true' || flag === 'false') return flag === 'true';
  if (status === 'checked' || status === 'unchecked') return status === 'checked';
  if (flag || status) warn('opmlStatus', line);
  return undefined;
}

function topicText(value, format, warn, line, preserveWhitespace = false) {
  if (format !== 'plain' && /<(?:img|script|style|iframe|object|audio|video)\b/i.test(value ?? '')) {
    warn('opmlResources', line);
  }
  if (format === 'plain' || format === 'markdown') return drawioPlainText(value, false, undefined, { preserveWhitespace });
  const unwrapped = value?.startsWith('<span>') && value.endsWith('</span>') ? value.slice(6, -7) : value;
  // Some outliners write a literal placeholder such as <provenance> without an HTML wrapper.
  const text = unwrapped?.replace(/<\/?([a-z][\w:-]*)(?=[\s/>])[^>]*>/gi, (tag, name) =>
    inlineTags.has(name.toLowerCase()) ? tag : tag.replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
  return drawioPlainText(text, true, () => warn('opmlFormatting', line), { preserveWhitespace });
}

function readOutline(document) {
  if (document?.name !== 'opml' || !versions.has(document.attrs.version) || !knownNamespaces.has(document.namespace)) {
    throw sourceIssue('opmlFormat', document?.line);
  }
  const head = sourcePart(document, 'head');
  const body = sourcePart(document, 'body');
  if (!body || !body.children.length) throw sourceIssue('opmlEmpty', body?.line ?? document.line);
  const index = [];
  function visit(entry) {
    if (entry.name !== 'outline' || entry.namespace !== document.namespace || !Object.hasOwn(entry.attrs, 'text')) {
      throw sourceIssue('opmlTopic', entry.line);
    }
    const id = index.length + 1;
    const notes = collector();
    const warn = notes.note;
    const attrs = entry.attrs;
    const caption = topicText(attrs.text, attrs._textformat, warn, entry.line);
    const note = topicText(attrs._note ?? attrs.note ?? attrs.description, attrs._noteformat, warn, entry.line, true);
    const addresses = [...new Set([attrs.url, attrs.xmlurl, attrs.htmlurl].filter(Boolean))];
    if (addresses.length) warn('opmlLinks', entry.line);
    if (attrs.iscomment === 'true' || attrs.isbreakpoint === 'true') warn('opmlAnnotations', entry.line);
    const completion = complete(attrs, warn, entry.line);
    const topic = { id, ...mapCaption(caption, [note, ...addresses], warn, entry.line),
      completed: completion, children: [], count: 1, importNotes: notes.list() };
    index.push(topic);
    topic.children = entry.children.map(visit);
    topic.count += topic.children.reduce((sum, child) => sum + child.count, 0);
    return topic;
  }
  const roots = body.children.map(visit);
  const state = head && sourcePart(head, 'expansionState');
  const notes = collector();
  if (state) {
    const expanded = expansionState(roots, index, state.body);
    if (expanded) {
      for (const topic of index) topic.folded = topic.children.length > 0 && !expanded.has(topic.id);
    } else {
      notes.note('opmlFolds', state.line);
    }
  }
  return { roots, index, title: head ? sourcePart(head, 'title')?.body : '', notes: notes.list() };
}

function expansionState(roots, index, source) {
  // Tree preorder gives each visible row a stable index as other branches open.
  const counts = new Uint32Array(index.length + 1), opened = new Set();
  function show(id) {
    for (let cursor = id; cursor < counts.length; cursor += cursor & -cursor) counts[cursor]++;
  }
  function rowId(row) {
    let id = 0;
    for (let step = 2 ** Math.floor(Math.log2(index.length)); step > 0; step >>= 1) {
      const next = id + step;
      if (next < counts.length && counts[next] < row) { row -= counts[next]; id = next; }
    }
    return id + 1;
  }
  for (const topic of roots) show(topic.id);
  if (!source.trim()) return opened;
  for (const value of source.split(',')) {
    const row = Number(value);
    if (!value.trim() || !Number.isSafeInteger(row) || row < 1 || row > index.length) return null;
    const topic = index[rowId(row) - 1];
    if (!topic?.children.length || opened.has(topic.id)) return null;
    opened.add(topic.id);
    for (const child of topic.children) show(child.id);
  }
  return opened;
}

function openOutline(roots, title, notices, names) {
  const [outline, ...floating] = roots;
  const objects = assembleMindMap(outline, 'right', [], floating);
  if (!objects) return { issue: { code: 'bounds' } };
  const page = makePage(cleanPageName(title) || 'Outline', { objects,
    settings: { tool: 'select', hintDismissed: true, gridOn: false } });
  const notes = collector();
  const append = ({ code, line, count }) => notes.note(code, line, count);
  function review(topic) {
    topic.importNotes.forEach(append);
    topic.children.forEach(review);
  }
  notices.forEach(append);
  roots.forEach(review);
  return { project: importedProject(displayName(title, names.drawing), [page], new Map()), outline, floating,
    summary: { topicCount: roots.reduce((sum, topic) => sum + topic.count, 0), hiddenCount: foldedMindMap(objects).hidden.size },
    notes: notes.list() };
}

export async function readOpmlFile(file, signal, names = {}) {
  signal.throwIfAborted();
  try {
    if (file.size > byteLimit) throw sourceIssue('size');
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    let text;
    try { text = decodeSourceXml(bytes); }
    catch { throw sourceIssue('encoding'); }
    const { index, roots, title, notes } = readOutline(readSourceXml(text, { limit: byteLimit }));
    const name = title?.trim() || (roots.length === 1 && roots[0].label) || file.name.replace(/\.opml$/i, '').trim() ||
      names.drawing?.() || 'Outline';
    if (fits(index.length, roots.length)) {
      const draft = openOutline(roots, name, notes, names);
      if (draft.project) return draft;
    }
    const choices = index.filter((topic) => fits(topic.count));
    return { branches: { count: index.length, choices,
      open(id) {
        const topic = index[id - 1];
        if (!topic || !fits(topic.count)) return { issue: { code: 'capacity' } };
        return openOutline([topic], topic.label || name, [{ code: 'opmlSubset', count: 1 }, ...notes], names);
      } } };
  } catch (error) {
    signal.throwIfAborted();
    if (!error.sourceIssue) throw error;
    return { issue: error.sourceIssue };
  }
}
