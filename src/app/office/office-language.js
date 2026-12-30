import { calcCells } from './ods-cells.js';
import { calcPrintAreas } from './ods-print-areas.js';

// Resolve language declarations without keeping a copy of document text.
export function officeLanguage(value) {
  if (!value || value.length > 50) return;
  try {
    const tag = new Intl.Locale(value.trim().replaceAll('_', '-'));
    // Intl also accepts reserved five-to-eight letter subtags such as "English".
    if (tag.language?.length <= 3 && !['zxx', 'mul', 'und'].includes(tag.language)) return tag.baseName;
  } catch { /* A metadata field may contain a language name rather than a tag. */ }
}

export const attribute = (tag, name, uri) => Object.values(tag.attributes)
  .find(a => a.local === name && (uri === undefined || a.uri === uri))?.value;

const odf = 'urn:oasis:names:tc:opendocument:xmlns:';
const style = odf + 'style:1.0';
const text = odf + 'text:1.0';
const table = odf + 'table:1.0';
const drawing = odf + 'drawing:1.0';
const fo = odf + 'xsl-fo-compatible:1.0';

function textLanguage(tag) {
  const declared = officeLanguage(attribute(tag, 'rfc-language-tag', style));
  if (declared) return declared;
  const code = attribute(tag, 'language', fo);
  if (!code || code === 'none' || code.length > 50) return;
  const parts = [code];
  for (const field of ['script', 'country']) {
    const part = attribute(tag, field, fo);
    if (part && part !== 'none' && part.length <= 8) parts.push(part);
  }
  return officeLanguage(parts.join('-'));
}

function appliedStyle(tag) {
  if (tag.uri === text) {
    const name = attribute(tag, 'style-name', text);
    if (tag.local === 'p' || tag.local === 'h') return ['paragraph', name];
    if (tag.local === 'span' || tag.local === 'a') return ['text', name];
  }
  if (tag.uri === table && tag.local === 'table-cell') return ['table-cell', attribute(tag, 'style-name', table)];
  if (tag.uri === drawing) return ['paragraph', attribute(tag, 'text-style-name', drawing)];
}

const presentation = odf + 'presentation:1.0';
const office = odf + 'office:1.0';
const paragraph = tag => tag.uri === text && (tag.local === 'p' || tag.local === 'h');

// Writer evaluates conditions on export, so the stored text:is-hidden flag
// can be stale. Recognize only constant Writer booleans, never formulas.
function writerCondition(tag, parents) {
  const source = attribute(tag, 'condition', text);
  if (!source || source.length > 64) return;
  const colon = source.indexOf(':');
  if (colon <= 0) return;
  const prefix = source.slice(0, colon);
  const namespace = tag.ns[prefix] ?? parents.findLast(item => item.ns[prefix])?.ns[prefix];
  if (namespace !== 'http://openoffice.org/2004/writer') return;
  const token = source.slice(colon + 1).trim().toLowerCase();
  if (token === 'true' || token === '1') return true;
  if (token === 'false' || token === '0') return false;
}

// Read common styles first. Automatic styles precede the body in content.xml.
// Resolve an applied style only when the corresponding element contains text.
export function openDocumentLanguages(kind, singlePageSheets) {
  const printLayout = kind === 'spreadsheet' && !singlePageSheets;
  const writer = kind === 'text';
  const impress = kind === 'presentation';
  const styles = new Map();
  const defaults = new Map();
  const definitions = new WeakMap();
  const applied = new WeakMap();
  const hidden = new WeakSet();
  const pending = new WeakMap();
  const cells = kind === 'spreadsheet' && calcCells((tag, name) => attribute(tag, name, table), select);
  let rank = impress ? Infinity : 0;
  let best = Infinity;
  let language;

  function define(tag, parents) {
    const family = attribute(tag, 'family', style);
    if (family === 'drawing-page' || family === 'table') {
      const relevant = family === 'drawing-page' ? impress : printLayout;
      if (!relevant || parents[0]?.local !== 'document-content' || parents.at(-1)?.local !== 'automatic-styles') return;
    } else if (!['paragraph', 'text', 'table-cell'].includes(family)) return;
    const entry = {};
    definitions.set(tag, entry);
    const name = attribute(tag, 'name', style);
    if (tag.local === 'default-style') defaults.set(family, entry);
    else if (name && name.length <= 256 && styles.size < 4096) {
      const parent = attribute(tag, 'parent-style-name', style);
      // Copy bounded keys so a sliced string cannot retain a whole SAX input chunk.
      if (parent && parent.length <= 256) entry.parent = Array.from(parent).join('');
      styles.set(family + ':' + Array.from(name).join(''), entry);
    }
  }

  function startSlide(tag, priority) {
    const name = attribute(tag, 'style-name', drawing);
    const suppressed = name && name.length <= 256 && styles.get('drawing-page:' + name)?.hidden;
    rank = suppressed ? Infinity : priority;
  }

  // Calc restores the first tab if all tabs are hidden. It prints all visible
  // tabs when no sheet is marked for printing. Keep those fallbacks separate
  // because a print range can also put a hidden sheet in the PDF.
  let firstHidden, seenSheet = false, seenVisible = false, seenPrintable = false;
  let sheet;
  function startSheet(tag) {
    sheet = tag;
    const name = attribute(tag, 'style-name', table);
    const visible = !(name && name.length <= 256 && styles.get('table:' + name)?.hidden);
    const areas = calcPrintAreas(attribute(tag, 'print-ranges', table), attribute(tag, 'name', table));
    cells.begin(areas);
    const ranged = areas.length > 0;
    const printable = ranged || attribute(tag, 'print', table) !== 'false';
    if (printable && !seenPrintable) {
      language = undefined;
      best = Infinity;
    }
    seenVisible ||= visible;
    seenPrintable ||= printable;
    rank = ranged || (visible && (printable || !seenPrintable)) ? 0 : Infinity;
    if (!seenSheet && rank === Infinity) {
      firstHidden = { printable };
      rank = 1;
    }
    seenSheet = true;
  }

  function inspect(tag, parents) {
    if (tag.uri === style) {
      if (tag.local === 'style' || tag.local === 'default-style') define(tag, parents);
      const entry = definitions.get(parents.at(-1));
      if (entry && tag.local === 'text-properties') {
        entry.language = textLanguage(tag);
        const display = writer && attribute(tag, 'display', text);
        if (display === 'none' || display === 'true') entry.hidden = display === 'none';
      }
      if (entry && tag.local === 'table-properties') entry.hidden = attribute(tag, 'display', table) === 'false';
      if (entry && tag.local === 'drawing-page-properties') {
        entry.hidden = attribute(tag, 'visibility', presentation) === 'hidden';
      }
      return;
    }
    if (printLayout && tag.uri === table && tag.local === 'table' &&
        parents.at(-1)?.uri === office && parents.at(-1).local === 'spreadsheet') startSheet(tag);
    if (rank >= best) return;
    if (cells && tag.uri === table && cells.hidden(tag)) hidden.add(tag);
    if (writer && tag.uri === text) {
      if (tag.local === 'section') {
        const display = attribute(tag, 'display', text);
        if ((display === 'none' || display === 'condition') &&
            (writerCondition(tag, parents) ?? !attribute(tag, 'condition', text))) hidden.add(tag);
      } else if (tag.local === 'hidden-text' && writerCondition(tag, parents)) hidden.add(tag);
      else if (tag.local === 'hidden-paragraph' && writerCondition(tag, parents)) {
        const owner = parents.findLast(paragraph);
        if (owner) hidden.add(owner);
      }
    }
    if (impress && tag.uri === drawing) {
      const display = attribute(tag, 'display', drawing) ?? attribute(tag, 'display', 'http://openoffice.org/2010/draw');
      if (display === 'none' || display === 'printer') hidden.add(tag);
    }
    const pair = appliedStyle(tag);
    if (cells && pair?.[0] === 'table-cell') pair[1] ??= cells.defaultStyle();
    if (pair?.[1] && pair[1].length <= 256) applied.set(tag, pair);
  }

  function visibleText(tag, parents) {
    if (rank >= best || tag.uri !== text || hidden.has(tag)) return;
    if (parents.some(item => hidden.has(item) || (item.local === 'annotation' && item.uri === office) ||
        (item.local === 'tracked-changes' && item.uri === text) ||
        (item.local === 'notes' && item.uri === presentation))) return;
    return inspectText;
  }

  function inspectText(value, parents) {
    if (rank >= best || !/\S/.test(value)) return;
    const owner = writer && parents.findLast(paragraph);
    if (owner && pending.has(owner)) return;
    let candidate;
    let suppressed;
    for (let i = parents.length - 1; i >= 0; i--) {
      const pair = applied.get(parents[i]);
      if (!pair) continue;
      const [family, name] = pair;
      let current = styles.get(family + ':' + name);
      // Language and visibility can come from different ancestors. A child
      // may set a language while still inheriting hidden text from a style.
      for (let depth = 0; current && depth < 32; depth++) {
        suppressed ??= current.hidden;
        if (suppressed) return;
        candidate ??= current.language;
        current = current.parent && styles.get(family + ':' + current.parent);
      }
    }
    if (!candidate) return;
    if (owner) pending.set(owner, candidate);
    else if (!cells || !cells.defer(candidate, parents)) select(candidate);
  }

  function select(candidate) {
    if (printLayout && rank === 1) firstHidden.language = candidate;
    else language = candidate;
    best = rank;
  }

  // A hidden-paragraph field can follow the very last word. Hold only
  // the candidate language tag until Writer's paragraph closes.
  function close(tag) {
    if (tag === sheet && rank < best) cells.finish();
    if (rank < best && pending.has(tag) && !hidden.has(tag)) {
      language = pending.get(tag);
      best = rank;
    }
  }

  function result() {
    if (!seenVisible && firstHidden?.language && (firstHidden.printable || !seenPrintable)) return firstHidden.language;
    return language ?? defaults.get('paragraph')?.language ?? defaults.get('text')?.language ?? defaults.get('table-cell')?.language;
  }

  return { inspect, startSlide, visibleText, close, result };
}

export const relationships = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships'];

// A slide relationship points to a package part, never a network resource.
export function slideTarget(tag) {
  const mode = attribute(tag, 'TargetMode');
  if (mode && mode !== 'Internal') return;
  if (!relationships.some(uri => attribute(tag, 'Type') === uri + '/slide')) return;
  const target = attribute(tag, 'Target');
  if (!target || target.length > 1024 || /[:?#\\\s]/.test(target) || target.startsWith('//')) return;
  const path = new URL(target, 'https://package.invalid/ppt/presentation.xml').pathname.slice(1).toLowerCase();
  if (path.endsWith('.xml')) return path;
}
