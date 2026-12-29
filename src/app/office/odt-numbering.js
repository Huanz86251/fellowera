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
      definitions.get(name)[level] = { numbered, high: numbered && high(ordinal(tag)) };
      return;
    }

    if (tag.local === 'list') {
      if (parents.some(item => item.uri === body.uri && item.local === 'annotation' ||
          item.uri === text && item.local === 'tracked-changes')) return;
      const outer = active.get(parents.at(-2));
      const name = attribute(tag, 'style-name', text) ?? outer?.name;
      const level = (outer?.level ?? 0) + 1;
      const format = definitions.get(name)?.[level];
      const continued = attribute(tag, 'continue-list', text) || ['true', '1'].includes(attribute(tag, 'continue-numbering', text));
      active.set(tag, { name, level, numbered: format?.numbered, first: format?.high && !continued });
    } else if (tag.local === 'list-item') {
      const list = active.get(parent);
      if (!list || list.numbered === false) return;
      const start = ordinal(tag);
      if (start === undefined ? list.first : high(start)) throw failure('odt-list-start');
      list.first = false;
    }
  };
}
