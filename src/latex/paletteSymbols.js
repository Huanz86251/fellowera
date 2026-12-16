import { headingSpans, referenceDefinitions } from './authoring.js';

const latexSourcePath = /\.(?:tex|sty|cls|dtx|cfg|def|tikz|ldf|bbx|cbx|lbx|ins)$/iu;

export function isPaletteSource(path) {
  return latexSourcePath.test(path);
}

export function paletteItemId(kind, parts) {
  return kind + ':' + JSON.stringify(parts);
}

export function paletteSourceIdentity(source) {
  let hash = 2166136261;
  for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(36);
}

function sourceLocation(kind, displayLabel, path, source, { from, to, line }) {
  return {
    id: paletteItemId(kind, [path, line, from, paletteSourceIdentity(source.slice(from, to))]),
    kind, displayLabel, path, line, column: from - source.lastIndexOf('\n', from - 1),
    description: path + ':' + line,
  };
}

export function buildPaletteSymbols(files) {
  // Normalize only lone carriage returns so all offsets still address the original source.
  const sources = Object.fromEntries(Object.entries(files)
    .filter(([path, source]) => isPaletteSource(path) && typeof source === 'string')
    .map(([path, source]) => [path, source.replace(/\r(?!\n)/g, '\n')]));
  const section = Object.entries(sources).flatMap(([path, source]) => Array.from(headingSpans(source))
    .filter(({ title }) => title.trim())
    .map(heading => sourceLocation('section', heading.title, path, source, heading)));
  const label = referenceDefinitions(sources, { positions: true }).filter(({ kind }) => kind === 'ref')
    .map(entry => sourceLocation('label', entry.name, entry.path, sources[entry.path], entry));
  return { section, label };
}
