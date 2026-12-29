import { attribute, relationships } from './office-language.js';

const word = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main']);
const value = (tag, name = 'val') => attribute(tag, name, tag.uri);
const maxStart = 65535;

function number(tag, name) {
  const text = value(tag, name)?.trim();
  if (text && /^\+?\d+$/u.test(text)) return Number(text);
}

// Read only direct paragraph properties, excluding previous values in change records.
function paragraphProperty(tag, parents, owners) {
  const parent = parents.at(-1);
  if (tag.local === 'pStyle' && parent?.local === 'pPr') {
    const owner = owners.get(parents.at(-2));
    if (owner) owner.style = value(tag);
  }
  if (parent?.local !== 'numPr' || parents.at(-2)?.local !== 'pPr') return;
  const owner = owners.get(parents.at(-3));
  if (!owner) return;
  if (tag.local === 'numId') owner.id = number(tag);
  if (tag.local === 'ilvl') owner.level = number(tag);
}

const enabled = tag => ['1', 'true', 'on'].includes(value(tag) ?? '1');
const partTypes = new Set(['header', 'footer', 'settings', 'footnotes', 'endnotes']);

// Headers and footers have explicit relationship IDs. Notes and settings
// each use one implicit relationship from the main document.
async function relatedParts(entries, signal, inspectXml, failure) {
  const parts = new Map();
  const rels = entries.get('word/_rels/document.xml.rels');
  if (!rels) return parts;
  await inspectXml(rels, signal, (tag, parents) => {
    if (parents.length !== 1 || tag.local !== 'Relationship' ||
        tag.uri !== 'http://schemas.openxmlformats.org/package/2006/relationships') return;
    const type = attribute(tag, 'Type');
    const kind = type?.slice(type.lastIndexOf('/') + 1);
    if (!partTypes.has(kind) || !relationships.some(uri => type === uri + '/' + kind)) return;
    const target = attribute(tag, 'Target');
    const mode = attribute(tag, 'TargetMode');
    if (mode && mode !== 'Internal' || !target || target.length > 1024 || /[:?#\\\s]/u.test(target) || target.startsWith('//')) return;
    const path = new URL(target, 'https://package.invalid/word/document.xml').pathname.slice(1).toLowerCase();
    if (!path.startsWith('word/') || !path.endsWith('.xml') || !entries.has(path)) return;
    const id = attribute(tag, 'Id');
    if (!id || id.length > 1024) return;
    const key = kind === 'header' || kind === 'footer' ? kind + ':' + id : kind;
    if (parts.size >= 15000) throw failure('large');
    parts.set(key, parts.has(key) ? undefined : entries.get(path));
  });
  return parts;
}

async function checkStories(entries, signal, inspectXml, failure, open, close) {
  const parts = await relatedParts(entries, signal, inspectXml, failure);
  const settings = parts.get('settings');
  let even = false;
  if (settings) await inspectXml(settings, signal, (tag, parents) => {
    if (parents.length === 1 && word.has(tag.uri) && tag.local === 'evenAndOddHeaders') even = enabled(tag);
  });

  const notes = { footnotes: new Set(), endnotes: new Set() };
  const selected = new Map(), firstPage = new Map();
  const hiddenRuns = new WeakSet();
  let section, titlePage;
  await inspectXml(entries.get('word/document.xml'), signal, (tag, parents) => {
    if (!word.has(tag.uri)) return;
    open(tag, parents);
    const parent = parents.at(-1);
    if (tag.local === 'vanish' && parent?.local === 'rPr' && parents.at(-2)?.local === 'r' && enabled(tag)) {
      hiddenRuns.add(parents.at(-2));
    }
    if (tag.local === 'footnoteReference' || tag.local === 'endnoteReference') {
      if (hiddenRuns.has(parent)) return;
      const ids = tag.local === 'footnoteReference' ? notes.footnotes : notes.endnotes;
      const id = number(tag, 'id');
      if (Number.isSafeInteger(id)) ids.add(id);
      if (ids.size > 65536) throw failure('large');
    }
    if (tag.local === 'sectPr' && (parent?.local === 'body' ||
        parent?.local === 'pPr' && parents.at(-2)?.local === 'p')) {
      section = tag;
      titlePage = false;
      firstPage.clear();
    }
    if (!section || parent !== section) return;
    if (tag.local === 'titlePg') titlePage = enabled(tag);
    if (tag.local !== 'headerReference' && tag.local !== 'footerReference') return;
    const header = tag.local === 'headerReference';
    const id = relationships.map(uri => attribute(tag, 'id', uri)).find(Boolean);
    if (!id) return;
    const entry = parts.get((header ? 'header:' : 'footer:') + id);
    const root = header ? 'hdr' : 'ftr';
    const type = value(tag, 'type');
    if (type === 'first') firstPage.set(root, entry);
    else if (entry && (type === 'default' || type === 'even' && even)) selected.set(entry, root);
  }, tag => {
    close(tag);
    if (tag !== section) return;
    // titlePg follows header and footer references and applies only to this section.
    if (titlePage) for (const [root, entry] of firstPage) if (entry) selected.set(entry, root);
    section = undefined;
  });

  for (const [kind, ids] of Object.entries(notes)) {
    const entry = parts.get(kind);
    if (entry && ids.size) selected.set(entry, kind);
  }
  for (const [entry, root] of selected) {
    const ids = notes[root];
    let active = !ids;
    await inspectXml(entry, signal, (tag, parents) => {
      if (!word.has(tag.uri) || parents[0]?.local !== root || !word.has(parents[0].uri)) return;
      if (ids && parents.length === 1) {
        active = tag.local + 's' === root && (value(tag, 'type') ?? 'normal') === 'normal' && ids.has(number(tag, 'id'));
      }
      if (active) open(tag, parents);
    }, close);
  }
}

// Writer reads a starting ordinal into 16 bits. A counter that starts within
// range and subsequently grows past 65535 is fine. Only check levels in use.
export async function checkWordNumbering(entries, signal, inspectXml, failure) {
  const numbering = entries.get('word/numbering.xml');
  if (!numbering) return;
  let candidate = false;
  await inspectXml(numbering, signal, tag => {
    if (word.has(tag.uri) && (tag.local === 'start' || tag.local === 'startOverride') && number(tag) > maxStart) candidate = true;
  });
  if (!candidate) return;

  // Only documents with a high start need a definition index or a body scan.
  const styles = entries.get('word/styles.xml');
  if (numbering.uncompressedSize + (styles?.uncompressedSize ?? 0) > 16 * 1024 * 1024) throw failure('large');
  const definitions = new Map(), instances = new Map(), paragraphs = new Map();
  const owners = new WeakMap();
  await inspectXml(numbering, signal, (tag, parents) => {
    if (!word.has(tag.uri)) return;
    const parent = parents.at(-1);
    if (parents.length === 1 && parent.local === 'numbering' && ['abstractNum', 'num'].includes(tag.local)) {
      const id = number(tag, tag.local + 'Id');
      if (id === undefined) return;
      const list = { levels: [] };
      const target = tag.local === 'num' ? instances : definitions;
      target.set(id, list);
      owners.set(tag, list);
      return;
    }
    const owner = owners.get(parent);
    if (!owner) return;
    if (tag.local === 'abstractNumId') owner.base = number(tag);
    if (tag.local === 'numStyleLink') owner.link = value(tag);
    if (tag.local === 'lvl' || tag.local === 'lvlOverride') {
      const index = number(tag, 'ilvl');
      if (owner.levels && index < 9) {
        owner.levels[index] = {};
        owners.set(tag, owner.levels[index]);
      } else if (parent.local === 'lvlOverride' && tag.local === 'lvl') owners.set(tag, owner);
    }
    if (tag.local === 'startOverride') owner.override = number(tag);
    if (tag.local === 'start') owner.start = number(tag);
    if (tag.local === 'numFmt') owner.format = value(tag);
    if (tag.local === 'lvlText') {
      const label = value(tag);
      if (label !== undefined) owner.counters = Array.from({ length: 9 }, (_, i) => label.includes('%' + (i + 1)));
    }
    if (tag.local === 'pStyle') owner.style = value(tag);
  });

  let defaultStyle;
  if (styles) await inspectXml(styles, signal, (tag, parents) => {
    if (!word.has(tag.uri)) return;
    if (parents.length === 1 && tag.local === 'style' && ['paragraph', 'numbering'].includes(value(tag, 'type'))) {
      const id = value(tag, 'styleId');
      const style = {};
      paragraphs.set(id, style);
      owners.set(tag, style);
      if (value(tag, 'type') === 'paragraph' && ['1', 'true', 'on'].includes(value(tag, 'default'))) defaultStyle = id;
    } else if (tag.local === 'basedOn') {
      const style = owners.get(parents.at(-1));
      if (style) style.style = value(tag);
    } else paragraphProperty(tag, parents, owners);
  });

  function check(properties) {
    let { id, level } = properties;
    const chain = [];
    // Bound cycles in style inheritance and linked numbering definitions.
    for (let name = properties.style ?? defaultStyle; name && chain.length < 32; ) {
      chain.push(name);
      const style = paragraphs.get(name);
      id ??= style?.id;
      level ??= style?.level;
      name = style?.style;
    }
    if (!id) return; // numId zero explicitly cancels inherited numbering.
    const list = instances.get(id);
    let base = definitions.get(list?.base);
    for (let depth = 0; base?.link && depth < 32; depth++) {
      const linked = instances.get(paragraphs.get(base.link)?.id);
      base = definitions.get(linked?.base);
    }
    if (properties.level === undefined && base) {
      for (const name of chain) {
        const match = base.levels.findIndex(item => item?.style === name);
        if (match >= 0) { level = match; break; }
      }
    }
    level ??= 0;
    if (!list || level >= 9) return;
    // A nested label such as %1.%2. prints the parent counter too. A literal
    // label or one using only %2. is unaffected by the parent's start.
    const counters = list.levels[level]?.counters ?? base?.levels[level]?.counters;
    for (let i = 0; i <= level; i++) {
      if (counters ? !counters[i] : i !== level) continue;
      const local = list.levels[i], inherited = base?.levels[i];
      const start = local?.override ?? local?.start ?? inherited?.start;
      const format = local?.format ?? inherited?.format;
      if (start > maxStart && format !== 'bullet' && format !== 'none') throw failure('list-start');
    }
  }

  await checkStories(entries, signal, inspectXml, failure, (tag, parents) => {
    if (tag.local === 'p') owners.set(tag, {});
    else if (['pStyle', 'ilvl', 'numId'].includes(tag.local)) paragraphProperty(tag, parents, owners);
  }, tag => {
    const properties = owners.get(tag);
    if (properties) check(properties);
  });
}
