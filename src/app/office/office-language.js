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

// Read common styles first. Automatic styles precede the body in content.xml.
// Resolve an applied style only when the corresponding element contains text.
export function openDocumentLanguages() {
  const styles = new Map();
  const defaults = new Map();
  const definitions = new WeakMap();
  const applied = new WeakMap();
  let language;

  function define(tag) {
    const family = attribute(tag, 'family', style);
    if (!['paragraph', 'text', 'table-cell'].includes(family)) return;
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

  function inspect(tag, parents) {
    const parent = parents.at(-1);
    if (tag.uri === style) {
      if (tag.local === 'style' || tag.local === 'default-style') define(tag);
      if (tag.local === 'text-properties') {
        const entry = definitions.get(parent);
        if (entry) entry.language = textLanguage(tag);
      }
    } else if (!language) {
      const pair = appliedStyle(tag);
      if (pair?.[1] && pair[1].length <= 256) applied.set(tag, pair);
    }
  }

  function visibleText(tag, parents) {
    if (language || tag.uri !== text) return;
    if (parents.some(item => (item.local === 'annotation' && item.uri === odf + 'office:1.0') ||
        (item.local === 'tracked-changes' && item.uri === text) ||
        (item.local === 'notes' && item.uri === odf + 'presentation:1.0'))) return;
    return inspectText;
  }

  function inspectText(value, parents) {
    if (language || !/\S/.test(value)) return;
    for (let i = parents.length - 1; i >= 0; i--) {
      const pair = applied.get(parents[i]);
      if (!pair) continue;
      const [family, name] = pair;
      let current = styles.get(family + ':' + name);
      // Bound malformed cycles and deep inheritance in the same way.
      for (let depth = 0; current && depth < 32; depth++) {
        language = current.language;
        if (language) return;
        current = current.parent && styles.get(family + ':' + current.parent);
      }
    }
  }

  return { inspect, visibleText, result: () => language ?? defaults.get('paragraph')?.language ??
    defaults.get('text')?.language ?? defaults.get('table-cell')?.language };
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
