import { caseFold } from '../shared/case-offset.js';
import { Autolink, Table, parser } from '@lezer/markdown';
import { decodeHTMLStrict } from 'entities/decode';
import { literalReplacement, tableColumnLimit, tableColumns, tableRowLimit, tabularLines } from './authoring.js';
import { formulaSource, inlineFormulaSource } from './compose.js';
import { checkDepth, clipboardLink, clipboardState, clipboardText, clipboardWords, mark,
  maximumClipboardMarkup, renderClipboard } from './pasteMarkup.js';

const maximumFormula = 2_000;
const ordinaryTex = /^\s*\\(?:documentclass|usepackage|input|include|newcommand|renewcommand|begin|end|section|subsection)(?=[{[*\s])/;
const markdownSignal = /[#*_\x60|~>$\\\[<&]|(?:^|\n) {0,3}(?:[+-][ \t]|\d{1,9}[.)][ \t]|[=-]{2,}[ \t]*(?:\n|$))| {2}\n/;
// Include the longest HTML name and enforce CommonMark's numeric digit limits.
const entity = /&(?:#[xX][\dA-Fa-f]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/;
const leadingEntity = new RegExp('^' + entity.source);
const escapes = new RegExp(/\\([\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])/.source + '|' + entity.source, 'g');
const references = {
  parseInline: [{
    name: 'Entity',
    parse(context, next, start) {
      if (next !== 38) return -1;
      const match = leadingEntity.exec(context.slice(start, start + 34));
      return match ? context.addElement(context.elt('Entity', start, start + match[0].length)) : -1;
    },
  }],
};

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
const markdownParser = parser.configure([Table, Autolink, inlineMath, references]);

const raw = (node, state) => state.markdown.slice(node.from, node.to);

// A multiline source range can include blockquote prefixes even inside
// emphasis or a link label. Remove only the markers identified by Lezer
// and their optional padding. A literal '>' still belongs to the text.
function inlineSource(node, { markdown }, from = node.from, to = node.to) {
  const value = markdown.slice(from, to);
  if (!value.includes('\n') || !value.includes('>')) return value;
  const parts = [];
  let start = from;
  node.cursor().iterate((mark) => {
    if (mark.name !== 'QuoteMark' || mark.from < start || mark.from >= to) return;
    let prefix = mark.from;
    while (prefix > start && /[ \t]/.test(markdown[prefix - 1])) prefix--;
    parts.push(markdown.slice(start, prefix));
    start = mark.to + Number(/[ \t]/.test(markdown[mark.to]));
  });
  return parts.join('') + markdown.slice(start, to);
}

function referenceKey(value) {
  return caseFold(value.trim().replace(/\s+/g, ' '));
}

function unescape(value) {
  return value.replace(escapes, (match, escaped) => escaped ?? decodeHTMLStrict(match));
}

function readLinks(root, state) {
  const iterator = root.cursor();
  do {
    if (iterator.name !== 'LinkReference') continue;
    const label = iterator.node.getChild('LinkLabel');
    const url = iterator.node.getChild('URL');
    if (!label || !url) continue;
    const key = referenceKey(inlineSource(label, state).slice(1, -1));
    if (!state.references.has(key)) state.references.set(key, urlText(url, state));
  } while (iterator.next());
}

function urlText(node, state) {
  const source = raw(node, state).replace(/^<|>$/g, '');
  const value = tablePipeText(node, source);
  const target = unescape(value);
  // Preserve literal backslashes in the destination before URL parses them as path separators.
  return value === source ? target : target.replaceAll('\\', '%5C').replaceAll('|', '%7C');
}

function destination(node, state, [open, close, paren]) {
  const anchor = node.getChild('URL');
  if (anchor) return urlText(anchor, state);
  if (paren) return '';
  const label = node.getChild('LinkLabel');
  const reference = label && inlineSource(label, state).slice(1, -1);
  const key = tablePipeText(node, reference || inlineSource(node, state, open.to, close.from));
  return state.references.get(referenceKey(key));
}

// Lezer needs a pipe in the header and after the alignment marker. GFM
// also allows a single column without those pipes. Expand only paragraphs
// missed by the parser, leaving code blocks and setext headings untouched.
function singleColumnTables(root, markdown) {
  const parts = [];
  let start = 0;
  const cursor = root.cursor();
  do {
    if (cursor.name !== 'Paragraph') continue;
    const firstBreak = markdown.indexOf('\n', cursor.from);
    if (firstBreak < 0 || firstBreak >= cursor.to) continue;
    const nextBreak = markdown.indexOf('\n', firstBreak + 1);
    const end = nextBreak < 0 ? cursor.to : Math.min(nextBreak, cursor.to);
    const rule = markdown.slice(firstBreak + 1, end).trim();
    const alignment = /^\|?[ \t]*(:?-+:?)[ \t]*\|?$/.exec(rule)?.[1];
    if (!alignment || !/[|:]/.test(rule)) continue;
    const header = markdown.slice(cursor.from, firstBreak).trim().replace(/^\||(?<!\\)\|$/g, '').trim();
    if (!header || /(?<!\\)\|/.test(header)) continue;
    parts.push(markdown.slice(start, cursor.from), '| ', header, ' |\n| ', alignment, ' |');
    start = end;
  } while (cursor.next());
  return start ? parts.join('') + markdown.slice(start) : markdown;
}

function parseMarkdown(state) {
  // GFM protects the pipe after any backslash run. Lezer treats even runs
  // as a column break. Mask just the delimiter for parsing, preserving offsets
  // so code, math and links still read their original text from state.markdown.
  const mask = (text) => text.replaceAll('\\\\|', '\\\\;');
  let input = mask(state.markdown);
  let root = markdownParser.parse(input).topNode;
  const expanded = singleColumnTables(root, state.markdown);
  if (expanded !== state.markdown) {
    state.markdown = expanded;
    input = mask(expanded);
    root = markdownParser.parse(input).topNode;
  }
  if (!state.markdown.includes('[')) return root;
  readLinks(root, state);
  // Lezer treats every bracket pair as a reference, even without a definition.
  // Restore literal delimiters so they cannot suppress an enclosing link or
  // emphasis. Bound the work for deeply nested or malformed clipboard input.
  const literal = new Set();
  for (let pass = 0; pass < 3; pass++) {
    const count = literal.size;
    const cursor = root.cursor();
    do {
      if (cursor.name !== 'Link' && cursor.name !== 'Image') continue;
      const node = cursor.node;
      const marks = node.getChildren('LinkMark');
      if (marks.length !== 2 || node.getChild('URL') || destination(node, state, marks) !== undefined) continue;
      literal.add(marks[0].from);
      literal.add(marks[1].from);
    } while (cursor.next());
    if (literal.size === count) break;
    root = markdownParser.configure({ parseInline: [{
      name: 'LiteralBrackets',
      before: 'Link',
      parse(context, next, start) {
        if (!literal.has(start)) return -1;
        return start + (next === 33 ? 2 : 1);
      },
    }] }).parse(input).topNode;
  }
  return root;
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
  if (node.name === 'Autolink') {
    const source = raw(node.getChild('URL'), state);
    const value = tablePipeText(node, source);
    const target = !value.includes(':') && value.includes('@') ? 'mailto:' + value :
      value.startsWith('www.') ? 'https://' + value : value;
    const url = value === source ? target : target.replaceAll('|', '%7C');
    return clipboardLink(url.replaceAll('\\', '%5C'), clipboardText(value, state), state, inHeading);
  }
  const marks = node.getChildren('LinkMark');
  const [open, close] = marks;
  if (!open || !close) return clipboardText(inlineSource(node, state), state);
  const url = destination(node, state, marks);
  if (url === undefined) return clipboardText(inlineSource(node, state), state);
  const text = inlines(node, state, depth, inHeading, open.to, close.from);
  if (node.name === 'Image') {
    state.omitted.add('media');
    return text;
  }
  return clipboardLink(url, text, state, inHeading);
}

function inTableCell(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === 'TableCell') return true;
  }
  return false;
}

// GFM consumes one pipe escape in each table cell before parsing inline markup.
function tablePipeText(node, content) {
  return content.includes('\\|') && inTableCell(node) ? content.replaceAll('\\|', '|') : content;
}

function inline(node, state, depth, inHeading) {
  const value = raw(node, state);
  switch (node.name) {
    case 'HeaderMark':
    case 'QuoteMark':
    case 'EmphasisMark': return '';
    case 'Escape':
      // In plain cell text the remaining backslash escapes the pipe again.
      if (value === '\\\\' && state.markdown[node.to] === '|' && inTableCell(node)) return '';
      return clipboardText(unescape(value), state);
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
      const content = inlineSource(node, state, start.to, finish.from).replace(/\n/g, ' ');
      const code = tablePipeText(node, content);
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
      // The code fragments already include line breaks between quoted or indented lines.
      const lines = child.getChildren('CodeText').map((text) => raw(text, state)).join('');
      // An unclosed fence can include the final file newline in its last
      // token. Keep intentional blank lines and trailing blockquote markers.
      const openAtEnd = child.name === 'FencedCode' && child.to === state.markdown.length &&
        state.markdown.endsWith('\n') && child.getChildren('CodeMark').length === 1;
      const code = openAtEnd ? lines.replace(/\n$/u, '') : lines;
      clipboardWords(code, state);
      result.push({ kind: 'native', source: '\\begin{quote}\\ttfamily\n' + literalReplacement({ kind: 'code' }, code) + '\n\\end{quote}' });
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
  const root = parseMarkdown(state);
  const parts = blocks(root, state);
  return parts.length && (explicit || state.formatted || state.omitted.size) ? renderClipboard(parts, state, 'markdown') : null;
}
