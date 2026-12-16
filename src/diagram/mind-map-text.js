import { drawioPlainText } from './drawio-style.js';
import { maxDiagramNote } from './model.js';

const blockTags = new Set(['body', 'div', 'p', 'ul', 'ol', 'li', 'tr', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const ignoredTags = new Set(['head', 'script', 'style', 'object', 'iframe', 'svg', 'audio', 'video', 'form']);

export const clipMapText = (text, limit) => text.slice(0, limit).replace(/[\ud800-\udbff]$/, '');

export function mapRichText(entry, warn) {
  if (!entry.children.length && /^\s*<html(?:\s|>)/i.test(entry.body)) {
    warn('mmStyles', entry.line);
    if (/<(?:img|object|iframe|script|a)\b/i.test(entry.body)) warn('mmResources', entry.line);
    return drawioPlainText(entry.body, true);
  }
  function textOf(node, literal = false) {
    const name = node.name.toLowerCase();
    if (ignoredTags.has(name) || name === 'img') {
      if (name !== 'head' && name !== 'style') warn('mmResources', node.line);
      return name === 'img' && node.attrs.alt ? ' ' + node.attrs.alt + ' ' : '';
    }
    if (name === 'a' && node.attrs.href) warn('mmLinks', node.line);
    if (name === 'br') return '\n';
    const preformatted = literal || name === 'pre';
    const text = node.content.map((part) => typeof part !== 'string' ? textOf(part, preformatted) :
      preformatted ? part : part.replace(/\s+/g, ' ')).join('');
    if (blockTags.has(name)) return '\n' + text.trim() + '\n';
    return text;
  }
  return textOf(entry, !entry.children.length).replace(/[^\S\n]*(\n)[^\S\n]*/g, '$1')
    .replace(/\n{3,}/g, '\n\n').trim();
}

export function mapCaption(label, notes, warn, line) {
  const long = label.length > 160;
  if (long) warn('mmLongLabels', line);
  const note = [long ? label : '', ...notes].filter(Boolean).join('\n\n');
  if (note.length > maxDiagramNote) warn('mmLongNotes', line);
  return { label: long ? clipMapText(label, 159) + '…' : label, notes: [clipMapText(note, maxDiagramNote)] };
}
