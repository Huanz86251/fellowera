import { attribute } from './office-language.js';

const text = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const style = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
const ordinal = tag => attribute(tag, 'start-value', text);
const high = value => Number(value) > 32767;

// Writer clamps large ODT style starts to 32767 and ignores larger item
// restarts. A counter may pass that boundary normally after its first item.
export function openDocumentLists(failure) {
  const definitions = new Map();
  const active = new WeakMap();
  const series = new Map();
  const named = new Set();
  const root = {};
  let hasHighStart = false;

  // Numbered paragraphs can resume across other paragraphs or list IDs.
  // A parent advancing restarts its children, even when the style is unchanged.
  function numberedParagraph(tag) {
    const level = Number(attribute(tag, 'level', text) ?? 1);
    if (!Number.isInteger(level) || level < 1 || level > 10) return;
    const id = attribute(tag, 'list-id', text) ?? '';
    if (id.length > 256 || series.size >= 4096 && !series.has(id)) throw failure('large');
    if (!series.has(id)) series.set(Array.from(id).join(''), []);
    const levels = series.get(id);
    const name = attribute(tag, 'style-name', text);
    const styles = name ? definitions.get(name) : levels[level - 1];
    const format = styles?.[level];
    const start = ordinal(tag);
    if (format?.numbered && (start === undefined ? !Object.hasOwn(levels, level) && format.high : high(start))) {
      throw failure('odt-list-start');
    }
    levels.length = level + 1;
    // Even an unstyled bullet advances the counter for this list ID.
    levels[level] = styles;
  }

  // Writer resumes the last top-level list only if its style matches.
  // Nested counters belong to the current parent item. An explicit ID can
  // instead refer to a previous list across intervening lists and styles.
  function beginList(tag, outer) {
    const context = outer ?? root;
    const name = attribute(tag, 'style-name', text) ?? outer?.name;
    const level = (outer?.level ?? 0) + 1;
    const format = definitions.get(name)?.[level];
    const reference = attribute(tag, 'continue-list', text);
    const previous = context.previous;
    const continued = reference ? named.has(reference) :
      attribute(tag, 'continue-numbering', text) === 'true' && previous && (outer || previous.format === format);
    context.previous = undefined;
    // List IDs cannot affect an explicit item start.
    const id = hasHighStart && attribute(tag, 'id', 'http://www.w3.org/XML/1998/namespace');
    active.set(tag, { context, name, level, format, id, first: format?.high && !continued });
  }

  return (tag, parents, body) => {
    if (tag.uri !== text) return;
    const parent = parents.at(-1);
    if (!body) {
      if (parent?.uri !== text || parent.local !== 'list-style' ||
          !['list-level-style-number', 'list-level-style-bullet', 'list-level-style-image'].includes(tag.local)) return;
      const name = attribute(parent, 'name', style);
      const level = Number(attribute(tag, 'level', text));
      if (!name || !Number.isInteger(level) || level < 1 || level > 10) return;
      if (name.length > 256 || definitions.size >= 4096 && !definitions.has(name)) throw failure('large');
      if (!definitions.has(name)) definitions.set(Array.from(name).join(''), []);
      const numbered = tag.local === 'list-level-style-number' && attribute(tag, 'num-format', style) !== '';
      const format = { numbered, high: numbered && high(ordinal(tag)) };
      if (format.high) hasHighStart = true;
      definitions.get(name)[level] = format;
      return;
    }

    if (tag.local === 'list' || tag.local === 'numbered-paragraph') {
      if (parents.some(item => item.uri === body.uri && item.local === 'annotation' ||
          item.uri === text && item.local === 'tracked-changes')) return;
      if (tag.local === 'numbered-paragraph') return numberedParagraph(tag);
      beginList(tag, active.get(parents.at(-2)));
    } else if (tag.local === 'list-item') {
      const list = active.get(parent);
      if (!list) return;
      list.previous = undefined;
      list.context.previous ??= { format: list.format };
      if (list.id) {
        if (list.id.length > 256 || named.size >= 4096 && !named.has(list.id)) throw failure('large');
        named.add(Array.from(list.id).join(''));
        list.id = undefined;
      }
      if (!list.name || list.format?.numbered === false) return;
      const start = ordinal(tag);
      if (start === undefined ? list.first : high(start)) throw failure('odt-list-start');
      list.first = false;
    }
  };
}
