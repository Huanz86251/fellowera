import { packageTarget } from '../shared/package-path.js';
import { prepareImage } from './media.js';
import { maxDiagramPages } from './pages.js';
import { drawingArchiveFileLimit, withDrawingArchive } from './source-archive.js';
import { decodeSourceXml, readSourceXml, sourceIssue } from './source-xml.js';
import { assembleVisioDrawing } from './visio-drawing.js';

const MiB = 1024 * 1024;
const partLimit = 12 * MiB;
const relationshipNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships';
const visioNamespace = 'http://schemas.microsoft.com/office/visio/2012/main';

function relationPath(path) {
  const items = path.split('/');
  const name = items.pop();
  return [...items, '_rels', name + '.rels'].join('/');
}

function byTag(node, tag) {
  return node?.children.filter(({ name }) => name === tag) ?? [];
}

function packageParts({ bytes, has }, signal) {
  const parsed = new Map();
  async function xml(path, type, namespace = visioNamespace) {
    if (!parsed.has(path)) {
      try {
        const data = new Uint8Array(await (await bytes(path, partLimit)).arrayBuffer());
        const orderedText = type === 'PageContents' || type === 'MasterContents';
        parsed.set(path, readSourceXml(decodeSourceXml(data), { limit: partLimit, orderedText }));
      } catch (error) {
        signal.throwIfAborted();
        throw error.sourceIssue ? error : sourceIssue('encoding');
      }
    }
    const root = parsed.get(path);
    if (root?.name !== type || namespace && root.namespace !== namespace) throw sourceIssue('format', root?.line);
    return root;
  }

  const relationCache = new Map();
  async function relations(source, optional = false) {
    if (relationCache.has(source)) return relationCache.get(source);
    const part = relationPath(source);
    if (optional && !has(part)) return new Map();
    const root = await xml(part, 'Relationships', relationshipNamespace);
    const map = new Map();
    for (const { attrs } of byTag(root, 'Relationship')) {
      const { id, type, target, targetmode } = attrs;
      if (!id || map.has(id)) throw sourceIssue('part');
      const external = targetmode?.toLowerCase() === 'external';
      const name = !external && target?.split('/').map((piece) => {
        try { return decodeURIComponent(piece); } catch { return piece; }
      }).join('/');
      const path = name && !/[?#\u0000]/.test(name) ? packageTarget(source, name) : null;
      map.set(id, { kind: type?.split('/').at(-1), path, external });
    }
    relationCache.set(source, map);
    return map;
  }

  const pictures = new Map();
  async function picture(path, relationship) {
    const target = (await relations(path, true)).get(relationship);
    if (target?.kind !== 'image' || !target.path) return null;
    const name = target.path.split('/').at(-1);
    const extension = name.split('.').at(-1).toLowerCase();
    const mime = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp',
      webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' }[extension];
    if (!mime) return null;
    if (!pictures.has(target.path)) {
      const image = await bytes(target.path, 20 * MiB);
      pictures.set(target.path, await prepareImage(new File([image], name, { type: mime }), signal));
    }
    return pictures.get(target.path);
  }
  return { xml, relations, picture };
}

function relatedOfKind(relations, kind) {
  return [...relations.values()].find((relation) => relation.kind === kind && relation.path)?.path;
}

function sourceIndex(entries) {
  const used = new Set();
  return entries.map((entry) => {
    const id = entry.attrs.id;
    if (!id || used.has(id)) throw sourceIssue('part', entry.line);
    used.add(id);
    return { entry, id };
  });
}

async function collectVisio(parts, signal) {
  const documentPath = relatedOfKind(await parts.relations(''), 'document');
  if (!documentPath) throw sourceIssue('format');
  const document = await parts.xml(documentPath, 'VisioDocument');
  const documentLinks = await parts.relations(documentPath);
  const indexPath = relatedOfKind(documentLinks, 'pages');
  if (!indexPath) throw sourceIssue('part');
  const index = await parts.xml(indexPath, 'Pages');
  const list = sourceIndex(byTag(index, 'Page'));
  if (!list.length) throw sourceIssue('format');
  if (list.length > maxDiagramPages) throw sourceIssue('pages');
  const pageLinks = await parts.relations(indexPath);
  const pages = [];
  for (const { id, entry } of list) {
    signal.throwIfAborted();
    const path = pageLinks.get(byTag(entry, 'Rel')[0]?.attrs.id)?.path;
    if (!path) throw sourceIssue('part', entry.line);
    pages.push({ id, entry, path, contents: await parts.xml(path, 'PageContents') });
  }

  const masters = new Map();
  const masterPath = relatedOfKind(documentLinks, 'masters');
  if (masterPath) {
    const list = sourceIndex(byTag(await parts.xml(masterPath, 'Masters'), 'Master'));
    const indexLinks = await parts.relations(masterPath, true);
    for (const { id, entry } of list) {
      signal.throwIfAborted();
      const path = indexLinks.get(byTag(entry, 'Rel')[0]?.attrs.id)?.path;
      if (!path) continue;
      masters.set(id, { entry, path, contents: await parts.xml(path, 'MasterContents') });
    }
  }

  const themePath = relatedOfKind(documentLinks, 'theme');
  const theme = themePath ? await parts.xml(themePath, 'theme', 'http://schemas.openxmlformats.org/drawingml/2006/main') : null;
  return { document, theme, pages, masters, picture: parts.picture };
}

export async function readVisioFile(file, signal, names) {
  signal.throwIfAborted();
  try {
    if (file.size > drawingArchiveFileLimit) throw sourceIssue('size');
    const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (header[0] === 0xd0 && header[1] === 0xcf) throw sourceIssue('lockedFile');
    if (header[0] !== 0x50 || header[1] !== 0x4b) throw sourceIssue('format');
    return await withDrawingArchive(file, signal, async (archive) => {
      const data = await collectVisio(packageParts(archive, signal), signal);
      return assembleVisioDrawing(file.name, data, signal, names);
    });
  } catch (error) {
    signal.throwIfAborted();
    if (!error.sourceIssue) throw error;
    return { issue: error.sourceIssue };
  }
}
