import { escapeText, literalReplacement, proseQuotes, texQuotes } from './authoring.js';
import { paragraphSource } from './compose.js';

export const maximumClipboardMarkup = 600_000;
const maximumSource = 30_000;
const maximumNesting = 28;
const headings = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];

export const mark = (name, value) => '\\' + name + '{' + value + '}';
const blockEnvironment = (name, body) => '\\begin{' + name + '}\n' + body + '\n\\end{' + name + '}';
export const clipSpace = (text) => text.replace(/[ \t\r\n\f]+/g, ' ').trim();
const previewPhrase = (text) => Array.from(clipSpace(text)).slice(0, 48).join('').trim();

export function checkDepth(depth) {
  if (depth > maximumNesting) throw new Error('Paste a smaller excerpt with fewer nested elements.');
}

function hyperlink(href) {
  if (!href || href.length > 2000) return null;
  try {
    const parsed = new URL(href);
    if (!['https:', 'http:', 'mailto:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    return parsed.href.replace(/[\\{}%#]/g, '\\$&');
  } catch { return null; }
}

function renderBlocks(blocks, heading, depth = 0, counters = 0) {
  return blocks.map((part) => {
    if (part.kind === 'paragraph' || part.kind === 'native') return part.source;
    if (part.kind === 'heading') {
      const index = Math.max(0, Math.min(heading.levels.length - 1, part.level - heading.base));
      if (depth || !heading.levels.length) return mark('textbf', part.source);
      const title = mark(heading.levels[index], part.source);
      return part.anchor ? title + '\\label{' + part.anchor + '}' : title;
    }
    if (part.kind === 'quote') return blockEnvironment('quote', renderBlocks(part.blocks, heading, depth, counters));
    if (depth === 4) throw new Error('Paste lists of up to four levels.');
    const nextCounter = counters + Number(part.ordered);
    const counter = 'enum' + ['', 'i', 'ii', 'iii', 'iv'][nextCounter];
    let number = 1;
    const body = part.items.map(({ blocks, value }, index) => {
      const label = value ?? (index === 0 ? part.start : null);
      const set = part.ordered && label != null && label !== number ? '\\setcounter{' + counter + '}{' + (label - 1) + '}\n' : '';
      number = (label ?? number) + 1;
      const body = renderBlocks(blocks, heading, depth + 1, nextCounter);
      return set + '\\item ' + (body.startsWith('[') ? '{}' : '') + body;
    }).join('\n');
    return blockEnvironment(part.ordered ? 'enumerate' : 'itemize', body);
  }).join('\n\n');
}


export function clipboardState() {
  return { formatted: false, packages: new Set(), omitted: new Set(), lead: '', text: [] };
}

export function clipboardWords(text, state) {
  if (!state.lead && /[\p{L}\p{N}]/u.test(text)) state.lead = previewPhrase(text);
  state.text.push(text);
}

const mathSymbols = {
  '≥': 'geq', '≤': 'leq', '≠': 'neq', '≈': 'approx', '∞': 'infty', '∈': 'in', '→': 'rightarrow', '←': 'leftarrow',
};

export function clipboardText(text, state, code = false) {
  if (code) {
    clipboardWords(text, state);
    return literalReplacement({ kind: 'code' }, text);
  }
  const context = state.quote ??= {};
  context.previous = state.text.at(-1)?.at(-1);
  const prose = proseQuotes(text.replace(/[ \t\r\n\f]+/g, ' '), context);
  clipboardWords(prose, state);
  return escapeText(texQuotes(prose)).replaceAll('\u00a0', '~')
    .replace(/[≥≤≠≈∞∈→←]/gu, symbol => mark('ensuremath', '\\' + mathSymbols[symbol]));
}

export function clipboardLink(href, label, state, inHeading) {
  const url = !inHeading && hyperlink(href);
  if (!url) {
    state.omitted.add('links');
    return label;
  }
  state.formatted = true;
  state.packages.add('hyperref');
  return mark('href', url) + '{' + label + '}';
}

function boundedSource(source) {
  if (source.length > maximumSource) throw new Error('Paste a smaller excerpt.');
  return source;
}

export function plainClipboard(text) {
  if (!text.trim()) return null;
  if (text.length > maximumClipboardMarkup) throw new Error('Paste a smaller excerpt.');
  const source = boundedSource(paragraphSource(text));
  const prose = proseQuotes(text);
  return { source, block: source.includes('\n\n'), omitted: [], format: 'plain',
    lead: previewPhrase(prose.trim().split(/\r?\n/)[0]), text: clipSpace(prose) };
}

export function renderManuscriptBlocks(blocks, { levels = headings, base } = {}) {
  let topHeading = 6;
  for (const part of blocks) {
    if (part.kind === 'heading') topHeading = Math.min(topHeading, part.level);
  }
  return renderBlocks(blocks, { levels, base: base ?? topHeading });
}

export function renderClipboard(blocks, state, format) {
  const source = boundedSource(renderManuscriptBlocks(blocks));
  if (!source.trim()) return null;
  const block = blocks.length > 1 || blocks.some(({ kind }) => kind !== 'paragraph');
  const packages = [...state.packages].filter((name) => name !== 'hyperref');
  if (state.packages.has('hyperref')) packages.push('hyperref');
  return { source, block, packages: packages.join(','), omitted: [...state.omitted], format,
    lead: state.lead, text: block ? '' : clipSpace(state.text.join('')) };
}
