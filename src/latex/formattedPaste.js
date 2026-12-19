import { plainText, sourcePoint, tableColumns, tabularLines, withPreamblePackages } from './authoring.js';
import { htmlTableRows } from './clipboardTable.js';
import { clipboardFragment } from './clipboard.js';
import { sourceProseTarget } from './compose.js';
import { applySourcePatches } from './project.js';
import { checkDepth, clipboardLink, clipboardState, clipboardText, clipSpace, mark, maximumClipboardMarkup,
  plainClipboard, renderClipboard } from './pasteMarkup.js';
import { markdownClipboard } from './markdownPaste.js';
import { importLanguage, importSettings } from './importLanguage.js';

const containers = new Set(['body', 'main', 'article', 'section', 'div', 'header', 'footer']);
const boldElements = new Set(['b', 'strong']);
const proseBlocks = [...containers, 'p', 'pre', 'blockquote', 'ol', 'ul', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].join(',');
const invisible = new Set(['script', 'style', 'link', 'base', 'meta', 'title', 'head', 'template', 'noscript']);
const media = new Set(['img', 'svg', 'picture', 'iframe', 'object', 'video', 'audio', 'canvas', 'embed', 'math']);

const clipParagraph = (text) => clipSpace(text).replace(/^(?:\\newline\{\}\s*)+|(?:\s*\\newline\{\})+$/g, '');

function styledInline(node, text, state, inHeading) {
  const content = text.trim();
  if (!content) return text;
  const name = node.localName;
  const style = node.getAttribute('style') ?? '';
  let source = content;
  const weight = node.style?.fontWeight;
  if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600 || !weight && boldElements.has(name)) {
    source = mark('textbf', source);
  }
  if (['em', 'i'].includes(name) || /(?:^|;)\s*font-style\s*:\s*(?:italic|oblique)\b/i.test(style)) source = mark('emph', source);
  if (name === 'u') source = mark('underline', source);
  if (name === 'code' || name === 'tt') source = mark('texttt', source);
  if (name === 'sup' || name === 'sub') source = mark(name === 'sup' ? 'textsuperscript' : 'textsubscript', source);
  if (name === 'a' && node.hasAttribute('href')) {
    source = clipboardLink(node.getAttribute('href'), source, state, inHeading);
  }
  if (source !== content) state.formatted = true;
  const at = text.indexOf(content);
  return text.slice(0, at) + source + text.slice(at + content.length);
}

function omit(node, state, block = false) {
  const name = node.localName;
  if (name === 'table' && !block) state.omitted.add('tables');
  else if (media.has(name)) state.omitted.add('media');
  else return invisible.has(name) || node.hasAttribute('hidden') || name === 'input' || name === 'button' ||
    name === 'br' && node.classList.contains('Apple-interchange-newline') ||
    /(?:^|;)\s*display\s*:\s*none\b/i.test(node.getAttribute('style') ?? '');
  return true;
}

function inlines(nodes, state, depth, inHeading = false, code = false) {
  checkDepth(depth);
  const output = [];
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      output.push(clipboardText(node.data, state, code));
    } else if (node.nodeType === Node.ELEMENT_NODE && !omit(node, state)) {
      if (node.localName === 'br') {
        state.formatted = true;
        state.text.push(' ');
        output.push(inHeading ? ' ' : '\\newline{}');
      } else {
        const verbatim = code || node.localName === 'code' || node.localName === 'tt';
        output.push(styledInline(node, inlines(node.childNodes, state, depth + 1, inHeading, verbatim), state, inHeading));
      }
    }
  }
  return output.join('');
}

function countValue(value) {
  if (!/^-?\d{1,6}$/.test(value ?? '')) return null;
  return Number(value);
}

function wordListMarker(node) {
  if (node.localName !== 'p') return null;
  const style = node.getAttribute('style') ?? '';
  const info = /(?:^|;)\s*mso-list\s*:\s*(l\d+)\s+level([1-9])\s+(lfo\d+)/i.exec(style);
  const filtered = !info && [...node.classList].find((name) => /^MsoListParagraph(?:CxSp(?:First|Middle|Last))?$/i.test(name));
  const marker = info && [...node.querySelectorAll('span[style]')].find((child) =>
    /(?:^|;)\s*mso-list\s*:\s*ignore\b/i.test(child.getAttribute('style'))) ||
    filtered && node.firstElementChild?.localName === 'span' && node.firstElementChild;
  if (!marker) return null;
  const label = marker.textContent.trim();
  if (!/^(?:-?\d{1,6}[.)]|[•◦▪●○·\uF000-\uF0FF])$/.test(label)) return null;
  const indent = /(?:^|;)\s*margin-left\s*:\s*(-?\d+(?:\.\d+)?)pt\b/i.exec(style);
  return {
    group: info ? info[1] + ':' + info[3] : 'word-html',
    level: Number(info?.[2] ?? indent?.[1] ?? 0),
    starts: Boolean(filtered && /First$/i.test(filtered)),
    marker, value: countValue(label.slice(0, -1)),
  };
}

function officeList(nodes, start, state, depth, first) {
  checkDepth(depth);
  const items = [];
  const ordered = first.value !== null;
  let index = start;
  for (; index < nodes.length;) {
    const node = nodes[index];
    if (node.nodeType === Node.COMMENT_NODE || node.nodeType === Node.TEXT_NODE && !node.data.trim()) { index++; continue; }
    const entry = index === start ? first : wordListMarker(node);
    if (!entry || entry.group !== first.group || entry.level < first.level ||
        index > start && entry.starts && entry.level === first.level) break;
    if (entry.level > first.level) {
      const nested = officeList(nodes, index, state, depth + 1, entry);
      items.at(-1).blocks.push(nested.part);
      index = nested.end;
      continue;
    }
    if (ordered !== (entry.value !== null)) break;
    entry.marker.remove();
    const source = clipParagraph(inlines(node.childNodes, state, depth));
    items.push({ blocks: source ? [{ kind: 'paragraph', source }] : [], value: entry.value });
    index++;
  }
  state.formatted = true;
  return { part: { kind: 'list', ordered, items }, end: index };
}

function embeddedTable(table, state, depth) {
  const rows = htmlTableRows(table, (cell) => {
    if (omit(cell, state)) return '';
    // Word wraps each line of a cell in its own paragraph.
    for (const block of cell.querySelectorAll('p, div, li')) {
      if (block.nextSibling) block.after(document.createElement('br'));
    }
    const value = clipParagraph(inlines(cell.childNodes, state, depth + 1));
    return value && cell.localName === 'th' ? mark('textbf', value) : value;
  });
  if (!rows?.some(row => row.some(Boolean))) {
    state.omitted.add('tables');
    return null;
  }
  const count = Math.max(...rows.map(row => row.length));
  for (const row of rows) while (row.length < count) row.push('');
  const header = table.tHead?.rows.length || Number(Boolean(table.rows[0].querySelector('th')));
  state.formatted = true;
  return { kind: 'native', table: true, source: '\\noindent\n' + tabularLines(rows, tableColumns(count, true), header).join('\n') };
}

function readBlocks(container, state, depth = 0) {
  checkDepth(depth);
  const output = [];
  const pending = [];
  const nodes = [...container.childNodes];
  function flush() {
    const source = clipParagraph(inlines(pending.splice(0), state, depth));
    if (source) output.push({ kind: 'paragraph', source });
  }
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (node.nodeType !== Node.ELEMENT_NODE) { pending.push(node); continue; }
    if (omit(node, state, true)) continue;
    const name = node.localName;
    const heading = /^h([1-6])$/.exec(name);
    const office = wordListMarker(node);
    if (name === 'table') {
      flush();
      if (node.caption) output.push(...readBlocks(node.caption, state, depth + 1));
      const table = embeddedTable(node, state, depth);
      if (table) output.push(table);
    } else if (office) {
      flush();
      const list = officeList(nodes, index, state, depth + 1, office);
      output.push(list.part);
      index = list.end - 1;
    } else if (heading || name === 'p' || name === 'pre') {
      flush();
      const body = inlines(node.childNodes, state, depth + 1, Boolean(heading), name === 'pre');
      if (name === 'pre') state.formatted = true;
      const source = name === 'pre' ? body : clipParagraph(styledInline(node, body, state, Boolean(heading)));
      if (!source || /^~+$/.test(source)) continue;
      if (heading) {
        state.formatted = true;
        output.push({ kind: 'heading', level: Number(heading[1]), source });
      } else output.push({ kind: 'paragraph', source });
    } else if (name === 'ol' || name === 'ul') {
      flush();
      const items = [...node.children].filter((child) => child.localName === 'li' && !omit(child, state))
        .map((child) => ({ blocks: readBlocks(child, state, depth + 1), value: countValue(child.getAttribute('value')) }));
      if (!items.length) continue;
      state.formatted = true;
      output.push({ kind: 'list', ordered: name === 'ol', start: countValue(node.getAttribute('start')), items });
    } else if (name === 'blockquote' || containers.has(name) ||
      boldElements.has(name) && /^(?:normal|[1-5]00)$/.test(node.style?.fontWeight ?? '') && node.querySelector(proseBlocks)) {
      flush();
      const content = readBlocks(node, state, depth + 1);
      if (content.length && name === 'blockquote') {
        state.formatted = true;
        output.push({ kind: 'quote', blocks: content });
      } else output.push(...content);
    } else pending.push(node);
  }
  flush();
  return output;
}

export function formattedClipboard({ html = '', text = '', markdown = '' } = {}, { mode = 'auto', acceptPlain = false } = {}) {
  const original = text || markdown;
  if (mode === 'plain') return plainClipboard(original);
  if (mode === 'markdown' || markdown.trim()) return markdownClipboard(markdown || text, true);
  if (html) {
    if (html.length > maximumClipboardMarkup || original.length > maximumClipboardMarkup) throw new Error('Paste a smaller excerpt.');
    const state = clipboardState();
    const fragment = clipboardFragment(html);
    // Leave a standalone grid to the table editor, including long tables
    // whose row limit is higher than that for a formatted excerpt.
    if (!acceptPlain) {
      const tables = fragment.querySelectorAll('table');
      if (tables.length === 1 && !tables[0].caption) {
        const surrounding = fragment.cloneNode(true);
        surrounding.querySelectorAll('table, style, script, head, title').forEach(node => node.remove());
        if (!surrounding.textContent.trim()) return null;
      }
    }
    const parts = readBlocks(fragment, state);
    if (parts.length && (parts.length > 1 || state.formatted || state.omitted.size)) return renderClipboard(parts, state, 'html');
    if (!parts.length && state.omitted.size) return null;
  }
  return (text.includes('\t') ? null : markdownClipboard(text)) ?? (acceptPlain ? plainClipboard(original) : null);
}

function inlinePrintedPhrase(source, from, to, text) {
  if (!text || text.length > 140) return '';
  const start = source.lastIndexOf('\n', from - 1) + 1;
  const newline = source.indexOf('\n', to);
  const left = plainText(source.slice(start, from)) ?? '';
  const right = plainText(source.slice(to, newline === -1 ? source.length : newline)) ?? '';
  return clipSpace(Array.from(left).slice(-18).join('') + text + Array.from(right).slice(0, 18).join(''));
}

export function formattedPastePlan(project, location, content, additions = {}) {
  const target = sourceProseTarget(project, location);
  if (!target || content.block && !target.block) return null;
  const { path, from, to, source } = target;
  const start = sourcePoint(source, from);
  const insert = content.block ? '\n\n' + content.source + '\n\n' : content.source;
  const line = start.line + (content.block ? 2 : 0);
  const language = importLanguage(project, content.source);
  const packages = [language?.packages, content.packages].filter(Boolean).join(',');
  const plan = withPreamblePackages(project, { path, line, changes: { [path]: [{ from, to, insert }] } },
    packages, { afterPackages: true, configuration: language?.configuration });
  const files = applySourcePatches({ ...project.files, ...additions }, plan.changes);
  const settings = importSettings(project, files, language);
  return {
    ...plan, current: project, draft: { ...project, ...settings, files }, content, additions, undoPath: path, importSettings: settings,
    printedPhrase: content.block ? '' : inlinePrintedPhrase(source, from, to, content.text),
    focus: { path, line: plan.line, column: content.block ? 1 : start.column },
  };
}
