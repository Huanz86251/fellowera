import { drawioColor, drawioPlainText } from './drawio-style.js';
import { assembleMindMap } from './mind-map-drawing.js';
import { foldedMindMap } from './mind-map.js';
import { clipMapText, mapCaption, mapRichText } from './mind-map-text.js';
import { clamp, maxDiagramObjects } from './model.js';
import { cleanPageName, makePage, maxDiagramPages } from './pages.js';
import { displayName } from './project-file.js';
import { importedProject } from './project-import.js';
import { withDrawingArchive } from './source-archive.js';
import { decodeSourceXml, readSourceXml, sourceIssue } from './source-xml.js';

const xmlLimit = 12 * 1024 * 1024;
const mapNamespace = /^urn:xmind:xmap:xmlns:content:[12][.]\d+$/;
const structures = new Map([
  ['org.xmind.ui.map', 'balanced'],
  ['org.xmind.ui.logic.right', 'right'], ['org.xmind.ui.logic.left', 'left'],
  ['org.xmind.ui.tree.right', 'right'], ['org.xmind.ui.tree.left', 'left'],
  ['org.xmind.ui.org-chart.down', 'down'], ['org.xmind.ui.org-chart.up', 'up'],
]);
const shapes = new Map([
  ['org.xmind.topicShape.rectangle', 'rectangle'],
  ['org.xmind.topicShape.roundedRect', 'rounded'],
  ['org.xmind.topicShape.ellipse', 'ellipse'],
  ['org.xmind.topicShape.diamond', 'diamond'],
]);
const patterns = new Map([['dot', 'dot'], ['dash', 'dash'], ['dash-dot', 'dash-dot'], ['dotted', 'dot'], ['dashed', 'dash']]);

const string = (value) => typeof value === 'string' ? value : '';
const parts = (entry, name) => entry?.children.filter((child) => child.name === name && child.namespace === entry.namespace) ?? [];
const part = (entry, name) => parts(entry, name)[0];

async function archiveText(archive, name, limit = xmlLimit) {
  const data = new Uint8Array(await (await archive.bytes(name, limit)).arrayBuffer());
  try { return decodeSourceXml(data); }
  catch { throw sourceIssue('encoding'); }
}

async function archiveJson(archive, name, limit) {
  const source = await archiveText(archive, name, limit);
  try { return JSON.parse(source); }
  catch { throw sourceIssue('xmJson'); }
}

function jsonNotes(notes, warn) {
  const plain = string(notes?.plain?.content).trim();
  if (plain) return plain;
  const html = notes?.html?.content;
  if (typeof html === 'string') return drawioPlainText(html, true, () => warn('mmStyles'));
  if (Array.isArray(html?.paragraphs)) {
    return html.paragraphs.map((paragraph) => Array.isArray(paragraph?.spans) ?
      paragraph.spans.map((span) => string(span?.text)).join('') : '').join('\n').trim();
  }
  return Array.isArray(notes?.ops?.ops) ? notes.ops.ops.map((object) => string(object?.insert)).join('').trim() : '';
}

function jsonTopic(entry, warn) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw sourceIssue('xmTopics');
  const kids = entry.children ?? {};
  if (typeof kids !== 'object' || Array.isArray(kids) || Object.values(kids).some((list) => !Array.isArray(list))) {
    throw sourceIssue('xmTopics');
  }
  const floating = Object.entries(kids).filter(([type]) => type !== 'attached').flatMap(([, list]) => list);
  const labels = Array.isArray(entry.labels) ? entry.labels.map(string).filter(Boolean) : [];
  if (entry.image || string(entry.href).startsWith('xap:')) warn('mmResources');
  if (entry.boundaries?.length || entry.summaries?.length || entry.markers?.length || entry.extensions?.length ||
      entry.numbering || entry.position || entry.width || kids.callout?.length || kids.summary?.length) warn('xmStructures');
  return { key: string(entry.id), label: string(entry.title), notes: [jsonNotes(entry.notes, warn), ...labels],
    structure: string(entry.structureClass), folded: entry.branch === 'folded', href: string(entry.href),
    style: entry.style?.properties, children: kids.attached ?? [], floating };
}

function xmlTopic(entry, warn) {
  const attrs = entry.attrs;
  const groups = parts(part(entry, 'children'), 'topics');
  const kids = (type) => groups.filter((group) => type(group.attrs.type || 'attached')).flatMap((group) => parts(group, 'topic'));
  const notes = part(entry, 'notes');
  const plain = part(notes, 'plain');
  const rich = part(notes, 'html');
  const note = plain?.body.trim() || (rich ? mapRichText(rich, warn) : '');
  const labels = parts(part(entry, 'labels'), 'label').map(({ body }) => body.trim()).filter(Boolean);
  if (attrs.href?.startsWith('xap:') || entry.children.some(({ name }) => ['img', 'image'].includes(name))) {
    warn('mmResources', entry.line);
  }
  if (attrs['style-id'] || part(entry, 'position') || ['boundaries', 'summaries', 'marker-refs', 'extensions'].some((name) => part(entry, name))) {
    warn('xmStructures', entry.line);
  }
  return { key: attrs.id || '', label: part(entry, 'title')?.body ?? '', notes: [note, ...labels],
    structure: attrs['structure-class'], folded: attrs.branch === 'folded' || attrs.folded === 'true',
    href: attrs.href || '', children: kids((type) => type === 'attached'), floating: kids((type) => type !== 'attached'), line: entry.line };
}

function topicStyle(style, depth, warn) {
  if (!style || typeof style !== 'object') return undefined;
  const keys = ['shape-class', 'svg:fill', 'fo:color', 'fo:font-size', 'fo:font-weight', 'fo:font-style', 'line-color'];
  const shape = shapes.get(style['shape-class']);
  const fill = drawioColor(string(style['svg:fill']));
  const text = drawioColor(string(style['fo:color']));
  const stroke = drawioColor(string(style['line-color']));
  const size = string(style['fo:font-size']).match(/^(\d+(?:\.\d+)?)(pt|px)?$/);
  const fontSize = size && clamp(Number(size[1]) * (size[2] === 'pt' ? 4 / 3 : 1), 10, 72);
  if (style['shape-class'] && !shape || Object.keys(style).some((key) => !keys.includes(key))) warn('mmStyles');
  const bold = style['fo:font-weight'];
  const italic = style['fo:font-style'];
  return { ...(shape && { shape }), ...(fill && { fill }), ...(text && text !== 'none' ? { textColor: text } :
    fill && fill !== 'none' && depth === 0 ? { textColor: '#263e35' } : {}),
    ...(stroke && stroke !== 'none' && { color: stroke }), ...(fontSize && { fontSize }),
    ...(typeof bold === 'string' && { bold: bold === 'bold' }), ...(typeof italic === 'string' && { italic: italic === 'italic' }) };
}

function jsonSheets(content) {
  if (!Array.isArray(content)) throw sourceIssue('xmFormat');
  if (content.length > maxDiagramPages) throw sourceIssue('pages');
  return content.map((sheet) => {
    if (!sheet || !sheet.rootTopic || sheet.relationships !== undefined && !Array.isArray(sheet.relationships)) {
      throw sourceIssue('xmFormat');
    }
    return { key: string(sheet.id), name: string(sheet.title), root: sheet.rootTopic, adapt: jsonTopic,
      links: (sheet.relationships ?? []).map((link) => ({ from: string(link?.end1Id), to: string(link?.end2Id ?? link?.end2id),
        label: string(link?.title), style: link?.style?.properties, curve: Boolean(link?.controlPoints) })) };
  });
}

function xmlSheets(source) {
  const xml = readSourceXml(source, { limit: xmlLimit, orderedText: true });
  if (xml?.name !== 'xmap-content' || !mapNamespace.test(xml.namespace)) throw sourceIssue('xmFormat', xml?.line);
  return { active: xml.attrs['active-sheet-id'], sheets: parts(xml, 'sheet').map((sheet) => {
    const roots = parts(sheet, 'topic');
    if (roots.length !== 1) throw sourceIssue('xmFormat', sheet.line);
    return { key: sheet.attrs.id || '', name: part(sheet, 'title')?.body ?? '', root: roots[0], adapt: xmlTopic,
      links: parts(part(sheet, 'relationships'), 'relationship').map((link) => ({
        from: link.attrs.end1, to: link.attrs.end2, label: part(link, 'title')?.body ?? '', line: link.line,
        curve: Boolean(part(link, 'control-points') || link.attrs['style-id']),
      })) };
  }) };
}

function sheetDrawing(sheet, index, names) {
  const notes = new Map(), ids = new Map(), jumps = new Map(), available = [];
  let topics = 0, branches = 0;
  function warn(code, line) {
    const prior = notes.get(code);
    if (prior) prior.count++;
    else notes.set(code, { code, line, count: 1 });
  }
  function visit(entry, depth) {
    if (depth >= 64) throw sourceIssue('complex', entry.line);
    const id = ++topics;
    if (depth) branches++;
    if (topics + branches > maxDiagramObjects) throw sourceIssue('capacity', entry.line);
    const data = sheet.adapt(entry, warn);
    if (data.children.length + data.floating.length > maxDiagramObjects) throw sourceIssue('capacity', data.line);
    if (data.key) {
      if (ids.has(data.key)) throw sourceIssue('xmTopics', data.line);
      ids.set(data.key, id);
    }
    if (/^xmind:#.+/i.test(data.href)) jumps.set(id, data.href.slice(7));
    else if (data.href && !data.href.startsWith('xap:')) warn('mmLinks', data.line);
    const direction = structures.get(data.structure);
    if (data.structure && !direction) warn('xmStructures', data.line);
    available.push(...data.floating);
    return { id, ...mapCaption(data.label.trim(), data.notes, warn, data.line), folded: data.folded, direction,
      appearance: topicStyle(data.style, depth, warn), children: data.children.map((child) => visit(child, depth + 1)) };
  }
  const root = visit(sheet.root, 0);
  const floating = [];
  for (const entry of available) floating.push(visit(entry, 0));
  const links = sheet.links.flatMap(({ from, to, label, line, style, curve }) => {
    if (!ids.has(from) || !ids.has(to)) { warn('mmMissingLinks', line); return []; }
    if (curve || label.length > 160) warn('mmConnectorStyle', line);
    const color = drawioColor(string(style?.['line-color']));
    const strokeStyle = patterns.get(style?.['line-pattern']);
    return [{ source: ids.get(from), target: ids.get(to), label: clipMapText(label.trim(), 160),
      style: { ...(color && color !== 'none' && { color }), ...(strokeStyle && { strokeStyle }) } }];
  });
  if (topics + branches + links.length > maxDiagramObjects) throw sourceIssue('capacity');
  const objects = assembleMindMap(root, root.direction ?? 'balanced', links, floating);
  if (!objects) throw sourceIssue('bounds');
  const name = cleanPageName(sheet.name || root.label) || names.page?.(index + 1) || 'Page ' + (index + 1);
  const page = makePage(name, { objects, settings: { tool: 'select', hintDismissed: true, gridOn: false } });
  const review = { outline: root, floating, summary: { topicCount: topics, linkCount: links.length, hiddenCount: foldedMindMap(objects).hidden.size } };
  return { page, review, source: sheet.key, topicKeys: [...ids.keys()], jumps, warn, notes };
}

function workbook(sheets, active, filename, names) {
  if (!sheets.length) throw sourceIssue('xmFormat');
  if (sheets.length > maxDiagramPages) throw sourceIssue('pages');
  const rows = sheets.map((sheet, index) => sheetDrawing(sheet, index, names));
  const pageKeys = new Map(), targets = new Map();
  const remember = (key, page) => targets.set(key, targets.has(key) && targets.get(key) !== page ? null : page);
  for (const { page, source, topicKeys } of rows) {
    if (source) {
      if (pageKeys.has(source)) throw sourceIssue('duplicatePage');
      pageKeys.set(source, page.id);
      remember(source, page.id);
    }
    for (const key of topicKeys) remember(key, page.id);
  }
  for (const { page, jumps, warn } of rows) {
    if (!jumps.size) continue;
    page.objects = page.objects.map((item) => {
      const key = jumps.get(item.id);
      if (key === undefined) return item;
      const destination = targets.get(key);
      if (!destination || destination === page.id) { warn('mmLinks'); return item; }
      return { ...item, targetPageId: destination };
    });
  }
  const name = displayName(filename.replace(/\.xmind$/i, ''), names.drawing);
  const project = importedProject(name, rows.map(({ page }) => page), new Map());
  project.activePageId = pageKeys.get(active) ?? project.activePageId;
  const reviews = new Map(rows.map(({ page, review }) => [page.id, review]));
  return { project, reviews, notes: rows.flatMap(({ page, notes }) => [...notes.values()].map((note) =>
    ({ ...note, page: page.name, pageId: page.id }))) };
}

// Legacy writers can include an empty comments.xml in every workbook.
// Never fold private discussion into topic notes, which are exported as tooltips.
async function reviewComments(archive, signal) {
  if (!archive.has('comments.xml')) return false;
  const limit = 256 * 1024;
  try {
    const root = readSourceXml(await archiveText(archive, 'comments.xml', limit), { limit });
    return root.name !== 'comments' || root.children.length > 0 || Boolean(root.body.trim());
  } catch {
    signal.throwIfAborted();
    // An unreadable or large optional part need not block the drawing itself.
    return true;
  }
}

export async function readXmindFile(file, signal, names = {}) {
  try {
    return await withDrawingArchive(file, signal, async (archive) => {
      let sheets, active;
      if (archive.has('content.json')) {
        sheets = jsonSheets(await archiveJson(archive, 'content.json'));
        if (archive.has('metadata.json')) {
          try { active = string((await archiveJson(archive, 'metadata.json', 128 * 1024))?.activeSheetId); }
          catch { signal.throwIfAborted(); }
        }
      } else {
        if (!archive.has('content.xml')) throw sourceIssue('xmFormat');
        ({ sheets, active } = xmlSheets(await archiveText(archive, 'content.xml')));
      }
      const result = workbook(sheets, active, file.name, names);
      if (await reviewComments(archive, signal)) result.notes.unshift({ code: 'xmComments' });
      return result;
    });
  } catch (error) {
    signal.throwIfAborted();
    if (!error.sourceIssue) throw error;
    return { issue: error.sourceIssue };
  }
}
