import { Autolink, Table, parser } from '@lezer/markdown';
import { literalReplacement, tableColumnLimit, tableColumns, tableRowLimit, tabularLines } from './authoring.js';
import { formulaSource, inlineFormulaSource } from './compose.js';
import { checkDepth, clipboardLink, clipboardState, clipboardText, clipboardWords, mark,
  maximumClipboardMarkup, renderClipboard } from './pasteMarkup.js';

const maximumFormula = 2_000;
const ordinaryTex = /^\s*\\(?:documentclass|usepackage|input|include|newcommand|renewcommand|begin|end|section|subsection)(?=[{[*\s])/;
const markdownSignal = /[#*_\x60|~>$\\\[<&]|(?:^|\n) {0,3}(?:[+-][ \t]|\d{1,9}[.)][ \t]|[=-]{2,}[ \t]*(?:\n|$))| {2}\n/;
const namedEntity = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

const inlineMath = {
  defineNodes: ['InlineMath'],
  parseInline: [{
    name: 'InlineMath',
    before: 'Escape',
    parse(context, next, start) {
      const bracket = next === 92 && context.char(start + 1) === 40;
      if (!bracket && (next !== 36 || /[\s$]/.test(context.slice(start + 1, start + 2)))) return -1;
      const from = start + (bracket ? 2 : 1);
      const limit = Math.min(context.end, from + maximumFormula);
      for (let pos = from; pos < limit; pos++) {
        const char = context.char(pos);
        if (char === 10 || char === 13) break;
        if (bracket && char === 92 && context.char(pos + 1) === 41 && pos > from) {
          return context.addElement(context.elt('InlineMath', start, pos + 2));
        }
        if (!bracket && char === 36) {
          if (pos === from || /\s/.test(context.slice(pos - 1, pos)) || /[\d$]/.test(context.slice(pos + 1, pos + 2))) break;
          return context.addElement(context.elt('InlineMath', start, pos + 1));
        }
        if (char === 92) pos++;
      }
      return -1;
    },
  }],
};
const markdownParser = parser.configure([Table, Autolink, inlineMath]);

const raw = (node, state) => state.markdown.slice(node.from, node.to);
const referenceKey = (value) => value.trim().replace(/\s+/g, ' ').toLowerCase();

function unescape(value) {
  return value.replace(/\\([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])|&(#(?:x[0-9a-f]+|\d+)|[a-z]+);/gi, (match, escaped, entity) => {
    if (escaped) return escaped;
    if (!entity.startsWith('#')) return Object.hasOwn(namedEntity, entity) ? namedEntity[entity] : match;
    const hex = entity[1].toLowerCase() === 'x';
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
  });
}

function readLinks(root, state) {
  const iterator = root.cursor();
  do {
    if (iterator.name !== 'LinkReference') continue;
    const label = iterator.node.getChild('LinkLabel');
    const url = iterator.node.getChild('URL');
    if (!label || !url) continue;
    const key = referenceKey(unescape(raw(label, state).slice(1, -1)));
    if (!state.references.has(key)) state.references.set(key, urlText(url, state));
  } while (iterator.next());
}

function urlText(node, state) {
  return unescape(raw(node, state).replace(/^<|>$/g, ''));
}

function mathSource(value, state, display) {
  try {
    const { snippet, neededPackage } = display ? formulaSource(value, false, '') : inlineFormulaSource(value);
    neededPackage.split(',').filter(Boolean).forEach((name) => state.packages.add(name));
    clipboardWords(value.replace(/^[\\$()[\]]+|[\\$()[\]]+$/g, ''), state);
    return snippet;
  } catch {
    state.omitted.add('math');
    return clipboardText(value, state);
  }
}

function inlines(node, state, depth, inHeading = false, from = node.from, to = node.to) {
  checkDepth(depth);
  const result = [];
  let end = from;
  for (let child = node.firstChild; child && child.from < to; child = child.nextSibling) {
    if (child.to <= from) continue;
    if (child.from > end) result.push(clipboardText(state.markdown.slice(end, child.from), state));
    result.push(inline(child, state, depth + 1, inHeading));
    end = child.to;
  }
  if (end < to) result.push(clipboardText(state.markdown.slice(end, to), state));
  return result.join('');
}

function link(node, state, depth, inHeading) {
  const [open, close] = node.getChildren('LinkMark');
  const anchor = node.getChild('URL');
  const label = node.getChild('LinkLabel');
  if (node.name === 'Autolink' && anchor) {
    const value = urlText(anchor, state);
    const target = !value.includes(':') && value.includes('@') ? 'mailto:' + value :
      value.startsWith('www.') ? 'https://' + value : value;
    return clipboardLink(target, clipboardText(value, state), state, inHeading);
  }
  if (!open || !close) return clipboardText(raw(node, state), state);
  const value = state.markdown.slice(open.to, close.from);
  if (node.name === 'Image') {
    state.omitted.add('media');
    return inlines(node, state, depth, inHeading, open.to, close.from);
  }
  const reference = label ? raw(label, state).slice(1, -1) : value;
  const destination = anchor ? urlText(anchor, state) : state.references.get(referenceKey(unescape(reference || value)));
  if (!destination && !anchor) return clipboardText(raw(node, state), state);
  return clipboardLink(destination, inlines(node, state, depth, inHeading, open.to, close.from), state, inHeading);
}

function inline(node, state, depth, inHeading) {
  const value = raw(node, state);
  switch (node.name) {
    case 'HeaderMark':
    case 'QuoteMark':
    case 'EmphasisMark': return '';
    case 'Escape':
    case 'Entity': return clipboardText(unescape(value), state);
    case 'HardBreak':
      clipboardWords(' ', state);
      state.formatted = true;
      return inHeading ? ' ' : '\\newline{}';
    case 'StrongEmphasis':
    case 'Emphasis':
      state.formatted = true;
      return mark(node.name === 'StrongEmphasis' ? 'textbf' : 'emph', inlines(node, state, depth, inHeading));
    case 'InlineMath': return mathSource(value, state, false);
    case 'InlineCode': {
      const [start, finish] = node.getChildren('CodeMark');
      const code = state.markdown.slice(start.to, finish.from).replace(/\n/g, ' ');
      const text = code.startsWith(' ') && code.endsWith(' ') && code.trim() ? code.slice(1, -1) : code;
      clipboardWords(text, state);
      state.formatted = true;
      return mark('texttt', literalReplacement({ kind: 'text' }, text));
    }
    case 'Link':
    case 'Autolink':
    case 'Image': return link(node, state, depth, inHeading);
    default: return clipboardText(value, state);
  }
}

function tableRow(row, state, depth) {
  const pipes = row.getChildren('TableDelimiter');
  const content = row.getChildren('TableCell');
  const starts = [row.from, ...pipes.map(({ to }) => to)];
  const ends = [...pipes.map(({ from }) => from), row.to];
  const first = pipes.length && !state.markdown.slice(starts[0], ends[0]).trim() ? 1 : 0;
  const last = pipes.length && !state.markdown.slice(starts.at(-1), ends.at(-1)).trim() ? starts.length - 1 : starts.length;
  let cell = 0;
  return starts.slice(first, last).map((from, i) => {
    const entry = content[cell];
    if (!entry || entry.from < from || entry.to > ends[first + i]) return '';
    cell++;
    return inlines(entry, state, depth).trim();
  });
}

function markdownTable(node, state, depth) {
  const header = node.getChild('TableHeader');
  const rule = node.getChild('TableDelimiter');
  const body = node.getChildren('TableRow');
  const alignment = raw(rule, state).trim().replace(/^\||\|$/g, '').split('|')
    .map((segment) => segment.trim()).map((segment) => segment.endsWith(':') ? segment.startsWith(':') ? 'c' : 'r' : 'l');
  const count = alignment.length;
  if (count > tableColumnLimit || body.length + 1 > tableRowLimit) {
    throw new Error('Paste at most ' + tableRowLimit + ' table rows and ' + tableColumnLimit + ' columns at a time.');
  }
  const rows = [header, ...body].map((row) => tableRow(row, state, depth));
  if (rows.some((row) => row.length > count)) throw new Error('Match each table row to the heading columns.');
  for (const row of rows) while (row.length < count) row.push('');
  const columns = tableColumns(count, true, false, alignment);
  if (alignment.some((direction) => direction !== 'l')) state.packages.add('array');
  return '\\noindent\n' + tabularLines(rows, columns, true).join('\n');
}

function displayMath(value) {
  const dollar = /^\$\$([\s\S]*?)\$\$$/.exec(value);
  const brackets = /^\\\[([\s\S]*?)\\\]$/.exec(value);
  return (dollar ?? brackets)?.[1].trim() || '';
}

function blocks(node, state, depth = 0) {
  checkDepth(depth);
  const result = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const level = /^(?:ATX|Setext)Heading([1-6])$/.exec(child.name);
    if (level) {
      state.formatted = true;
      result.push({ kind: 'heading', level: Number(level[1]), source: inlines(child, state, depth, true).trim() });
    } else if (child.name === 'Paragraph') {
      const expression = displayMath(raw(child, state).trim());
      result.push(expression ? { kind: 'native', source: mathSource(expression, state, true) } :
        { kind: 'paragraph', source: inlines(child, state, depth).trim() });
    } else if (child.name === 'OrderedList' || child.name === 'BulletList') {
      state.formatted = true;
      const ordered = child.name === 'OrderedList';
      const items = child.getChildren('ListItem');
      const start = ordered && items[0]?.getChild('ListMark');
      result.push({ kind: 'list', ordered, start: start ? Number.parseInt(raw(start, state), 10) : null,
        items: items.map((item) => ({ blocks: blocks(item, state, depth + 1) })) });
    } else if (child.name === 'Blockquote') {
      state.formatted = true;
      result.push({ kind: 'quote', blocks: blocks(child, state, depth + 1) });
    } else if (child.name === 'Table') {
      state.formatted = true;
      result.push({ kind: 'native', source: markdownTable(child, state, depth + 1) });
    } else if (child.name === 'FencedCode' || child.name === 'CodeBlock') {
      state.formatted = true;
      const code = child.getChildren('CodeText').map((text) => raw(text, state)).join('\n');
      clipboardWords(code, state);
      result.push({ kind: 'native', source: '\\begin{quote}\\ttfamily\n' + literalReplacement({ kind: 'paragraph' }, code) + '\n\\end{quote}' });
    } else if (!['QuoteMark', 'ListMark', 'LinkReference'].includes(child.name)) {
      // Keep unsupported blocks as visible literal text.
      result.push({ kind: 'paragraph', source: literalReplacement({ kind: 'paragraph' }, raw(child, state)) });
    }
  }
  return result;
}

export function markdownClipboard(input, explicit = false) {
  if (!input.trim()) return null;
  if (!explicit && (!markdownSignal.test(input) || ordinaryTex.test(input) || input.length > maximumClipboardMarkup)) return null;
  if (input.length > maximumClipboardMarkup) throw new Error('Paste a smaller excerpt.');
  const markdown = input.replace(/\r\n?/g, '\n');
  const state = { ...clipboardState(), markdown, references: new Map() };
  const root = markdownParser.parse(markdown).topNode;
  readLinks(root, state);
  const parts = blocks(root, state);
  return parts.length && (explicit || state.formatted || state.omitted.size) ? renderClipboard(parts, state, 'markdown') : null;
}
