const styleText = new TextDecoder();

export function indexPath(name, directory) {
  if (!name || /[\\:\x00-\x1f\x7f]/.test(name)) return null;
  const path = name.startsWith('/') ? name : directory + '/' + name;
  const parts = [];
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.length ? '/' + parts.join('/') : null;
}

export function makeIndexOptions(options, directory, input) {
  const words = typeof options === 'string' ? options.match(/"[^"]*"|\S+/g) || [] : options;
  let style = null;
  const flags = [];
  let unsupported;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === '-s') {
      style = indexPath(words[++i]?.replace(/^"|"$/g, ''), directory);
      if (style?.toLowerCase().endsWith('.ist')) continue;
    } else if (/^-[cglqr]$/.test(word)) {
      flags.push(word);
      continue;
    }
    unsupported = 'Unsupported MakeIndex option ' + word + ' for ' + input + '.';
    break;
  }
  return { style, flags, unsupported };
}

function indexStyleAttributes(style) {
  if (!style) return [];
  // Each .ist attribute takes one token. Skip comments and retain quoted strings
  // as a unit, including output style strings spanning physical lines.
  const tokens = [...styleText.decode(style).matchAll(/%[^\r\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])'|-?\d+|[A-Za-z][A-Za-z0-9_]*|[^\s]/g)]
    .map(([token]) => token).filter((token) => !token.startsWith('%'));
  if (tokens.length % 2) return null;
  const attributes = [];
  for (let index = 0; index < tokens.length; index += 2) {
    const [name, value] = [tokens[index], tokens[index + 1]];
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) return null;
    attributes.push([name, value]);
  }
  return attributes;
}

export function indexInputSyntax(style, log = '') {
  const syntax = { actual: '@', level: '!', encap: '|', quote: '"' };
  if (!style) return syntax;
  if (/Input style error|attributes? ignored|Option -g invalid/i.test(log.replace(/\b0 attributes? ignored\b/g, ''))) return null;
  const attributes = indexStyleAttributes(style);
  if (!attributes) return null;
  for (const [name, value] of attributes) {
    if (/^(?:keyword|arg_open|arg_close|escape)$/.test(name)) return null;
    if (!Object.hasOwn(syntax, name)) continue;
    const delimiter = /^'([!"'+,./:;=?@|\x60-])'$/.exec(value)?.[1];
    if (!delimiter) return null;
    syntax[name] = delimiter;
  }
  return new Set(Object.values(syntax)).size === 4 ? syntax : null;
}

function outputStyleString(values, name, fallback) {
  const value = values.get(name);
  if (value === undefined) return fallback;
  const literal = /^"([\s\S]*)"$/.exec(value)?.[1];
  if (literal === undefined) return null;
  const escapes = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' };
  return literal.replace(/\\([ntr"\\])/g, (_, key) => escapes[key]);
}

const indexItem = /^\s*\\(item|subitem|subsubitem)(?![A-Za-z@])([\s\S]*)$/;
const itemDeclaration = /^(?:\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|normalfont|rmfamily|sffamily|ttfamily|mdseries|bfseries|upshape|itshape|slshape|scshape)(?![A-Za-z@])\s*)*$/;

export function indexPrintStyle(style) {
  const attributes = indexStyleAttributes(style);
  if (!attributes) return null;
  const values = new Map(attributes);
  const leaders = {};
  for (const [kind, ...keys] of [
    ['item', 'item_0'], ['subitem', 'item_1', 'item_01', 'item_x1'],
    ['subsubitem', 'item_2', 'item_12', 'item_x2'],
  ]) {
    const declarations = new Set();
    for (const key of keys) {
      const opening = indexItem.exec(outputStyleString(values, key, '\\' + kind) || '');
      const declaration = opening?.[2].trim();
      if (opening?.[1] === kind && itemDeclaration.test(declaration)) declarations.add(declaration);
    }
    leaders[kind] = [...declarations].sort((a, b) => b.length - a.length);
  }
  const breaks = ['group_skip', 'heading_prefix'].map((name) =>
    outputStyleString(values, name, '')?.trim().split(/\r?\n/)[0]).filter(Boolean);
  const delimiters = [0, 1].map((level) => outputStyleString(values, 'delim_' + level, ', '));
  return { leaders, breaks, delimiters };
}
