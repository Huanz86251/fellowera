import { figureCandidate } from './figureMedia.js';
import { isPrivateAssetReference } from './privateAssetReference.js';
import { assetInsertion, figureSource, isImageAsset, latexCaptionMarker, plainText, referenceDefinitions, safeTextContext, sameGeneratedText, sourceLines, texEscape, withPreamblePackages } from './authoring.js';
import { literalCrossReferences, unsupportedLabelUses } from './manuscript.js';
import { relativeProjectPath, resolveProjectPath } from './projectPaths.js';

const keyPattern = /^[\w:.-]+$/;
const unsafePath = /[\\{}%#$&~^\u0000-\u001f\u007f]/;
const figureStart = /^\\begin\{figure\}\[(htbp|h)\]$/u;

function figureRows(source) {
  return sourceLines(source.replace(/\r(?!\n)/gu, '\n')).map(row => ({ ...row, raw: row.raw.replace(/\r$/u, '') }));
}

export function projectImages(project, { includePrivate = false, includeConvertible = false } = {}) {
  return Object.keys(project.files).filter((path) => (includeConvertible ? figureCandidate(path) : isImageAsset(path)) &&
    (project.files[path] instanceof Uint8Array || includePrivate && isPrivateAssetReference(project.files[path])))
    .sort((a, b) => a.localeCompare(b));
}

// A path correction needs the name only. Never fetch private bytes for the menu.
export function graphicAlternatives(project, missing) {
  const directory = path => path.slice(0, path.lastIndexOf('/') + 1);
  const basename = path => path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  const rank = path => basename(path) === basename(missing) ? 0 : directory(path) === directory(missing) ? 1 : 2;
  return projectImages(project, { includePrivate: true }).flatMap(path => {
    const relative = relativeProjectPath(project.main, path);
    return !unsafePath.test(relative) && resolveProjectPath(project.main, relative) === path ? [relative] : [];
  }).sort((a, b) => rank(a) - rank(b));
}

export function suggestedFigureKey(project, name) {
  const stem = name.split('/').at(-1).replace(/\.[^.]+$/, '').normalize('NFKD')
    .replace(/[^\w.-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 55) || 'figure';
  const used = new Set(referenceDefinitions(project.files).filter(({ kind }) => kind === 'ref').map(({ name }) => name));
  const first = 'fig:' + stem;
  let key = first;
  for (let i = 2; used.has(key); i++) key = first + '-' + i;
  return key;
}

export function generatedFigure(project, { path, line }) {
  const source = project.files[path];
  if (typeof source !== 'string') return null;
  const rows = figureRows(source);
  const first = rows.slice(0, line).findLastIndex(({ raw }) => figureStart.test(raw));
  if (first < 0 || !safeTextContext(rows, first + 1)) return null;
  const last = rows.findIndex(({ raw }, i) => i > first && raw === '\\end{figure}');
  if (last < line - 1) return null;
  const body = rows.slice(first, last + 1);
  const [, placement] = figureStart.exec(body[0].raw);
  const image = /^  \\includegraphics\[width=([\d.]+)\\linewidth(,height=0\.75\\textheight,keepaspectratio)?\]\{([^{}]+)\}$/.exec(body[2]?.raw);
  if (!image) return null;
  const [, value, fit, relative] = image;
  const fitPage = Boolean(fit);
  const width = Number(value);
  const captionLine = body.find(({ raw }) => raw.startsWith('  \\caption{'));
  // Normalize only the generated marker during comparison. Keep the original
  // bytes and offsets for preview mapping and undo, including CRLF documents.
  const canonical = body.map(({ raw }) => raw === '  % Strata LaTeX caption' ? latexCaptionMarker : raw);
  const captionMode = canonical.includes(latexCaptionMarker) ? 'latex' : 'text';
  const rawCaption = captionLine?.raw.slice(11, -1) ?? '';
  const caption = rawCaption && captionMode === 'text' ? plainText(rawCaption) : rawCaption;
  const labelLine = body.find(({ raw }) => raw.startsWith('  \\label{'));
  const label = labelLine ? labelLine.raw.slice(9, -1) : '';
  const asset = resolveProjectPath(project.main, relative);
  const from = rows[first].start, to = rows[last].start + rows[last].raw.length;
  const raw = source.slice(from, to);
  const newline = /\r\n?|\n/u.exec(raw)?.[0] ?? '\n';
  try {
    if (caption === null || label && !keyPattern.test(label) || width < 0.1 || width > 1 || unsafePath.test(relative)
      || !(project.files[asset] instanceof Uint8Array || isPrivateAssetReference(project.files[asset])) || !isImageAsset(asset)
      || !sameGeneratedText(figureSnippet(relative, caption, label, width, '', { captionMode, fitPage, placement }),
        canonical.join('\n'))) return null;
  } catch { return null; }
  return { kind: 'figure', path, line: first + 1, last: last + 1, from, to, raw, asset, relative, caption, captionMode, fitPage, label, width, placement, newline };
}

export function figureReferences(project, existing) {
  if (!existing?.label) return [];
  return literalCrossReferences(project.files).filter(({ key }) => key === existing.label);
}

export function figureAnchors(project) {
  const anchors = new Map();
  for (const [path, source] of Object.entries(project.files)) {
    if (typeof source !== 'string' || !/\.tex$/i.test(path)) continue;
    const rows = figureRows(source);
    for (let index = 0; index < rows.length; index++) {
      if (!figureStart.test(rows[index].raw)) continue;
      const figure = generatedFigure(project, { path, line: index + 1 });
      if (figure) anchors.set(path + ':' + (figure.line + 2), figure);
    }
  }
  return anchors;
}

export function renamedCaption(caption, before, after) {
  if (!before || !after || before === after) return caption;
  const uses = literalCrossReferences({ 'caption.tex': caption }).filter(({ key }) => key === before);
  for (const { from, to } of uses.sort((a, b) => b.from - a.from)) caption = caption.slice(0, from) + after + caption.slice(to);
  return caption;
}

export function figureSnippet(relative, caption, label, width, reference = '', options) {
  let figure = figureSource(relative, caption, label, width, options);
  if (options?.placement === 'h') {
    const rows = figure.split('\n');
    rows[0] = '\\begin{figure}[h]';
    if (!caption) rows.splice(3, 0, '  \\caption{}');
    figure = rows.join('\n');
  }
  return reference ? texEscape(reference) + '~\\ref{' + label + '}.\n\n' + figure : figure;
}

export function pdfAppendixPlan(project, asset, pages) {
  const relative = relativeProjectPath(project.main, asset);
  if (!/\.pdf$/i.test(asset) || !(project.files[asset] instanceof Uint8Array || isPrivateAssetReference(project.files[asset])) ||
      unsafePath.test(relative) || resolveProjectPath(project.main, relative) !== asset) {
    throw new Error('Rename this PDF without TeX special characters before adding an appendix.');
  }
  if (!pages.length || pages.some((page) => !Number.isSafeInteger(page) || page < 1)) {
    throw new Error('Choose pages for the appendix.');
  }
  const snippet = '\\includepdf[pages={' + pages.join(',') + '}]{' + relative + '}';
  return assetInsertion(project, undefined, snippet, 'pdfpages');
}

export function figurePlan(project, { asset, caption, label, width, reference = '', captionMode = 'text', fitPage = false }, location, existing) {
  caption = caption.trim();
  label = label.trim();
  if (caption.length > 1000) throw new Error('Figure captions can contain up to 1,000 characters.');
  if (label && (!keyPattern.test(label) || label.length > 80)) throw new Error('Use up to 80 letters, digits, colon, dots or hyphens in the reference key.');
  if (!Number.isFinite(width) || width < 0.1 || width > 1) throw new Error('Image width must be between 10 and 100 percent.');
  const current = existing && generatedFigure(project, existing);
  if (existing && (!current || current.raw !== existing.raw || current.from !== existing.from)) throw new Error('The figure source changed. Recompile and open it again.');
  if (label && !caption && current?.placement !== 'h') throw new Error('Add a caption to number and reference this figure.');
  if (reference && !label) throw new Error('Add a caption and reference key before inserting a reference.');
  if (!(project.files[asset] instanceof Uint8Array)) throw new Error('Choose an image from the project or upload one.');
  const relative = relativeProjectPath(project.main, asset);
  if (!isImageAsset(asset) || unsafePath.test(relative) || resolveProjectPath(project.main, relative) !== asset) {
    throw new Error('Rename this image without TeX special characters before using it in a figure.');
  }
  const definitions = referenceDefinitions(project.files).filter(({ kind, name }) => kind === 'ref' && name === label);
  const duplicate = definitions.some(({ path, line }) => !existing || path !== existing.path || line < existing.line || line > existing.last);
  if (label && duplicate) {
    throw Object.assign(new Error('This reference key is already used. Choose a different key.'), { code: 'figure-reference-key-duplicate' });
  }
  if (captionMode === 'latex') caption = renamedCaption(caption, existing?.label, label);
  const snippet = figureSnippet(relative, caption, label, width, reference, { captionMode, fitPage, placement: current?.placement })
    .replaceAll('\n', current?.newline ?? '\n');
  if (!existing) return { ...assetInsertion(project, location, snippet, 'graphicx'), snippet, referenceChanges: [] };
  const references = figureReferences(project, existing);
  if (existing.label !== label && existing.label && referenceDefinitions(project.files)
    .filter(({ kind, name }) => kind === 'ref' && name === existing.label).length !== 1) {
    throw new Error('The old reference key has multiple definitions. Resolve them before renaming this figure.');
  }
  if (references.length && !label) throw new Error('Keep a reference key while this figure is referenced in the manuscript.');
  const changes = { [existing.path]: [{ from: existing.from, to: existing.to, insert: snippet }] };
  const renamed = existing.label !== label ? references : [];
  if (existing.label && existing.label !== label) {
    const unsupported = unsupportedLabelUses(project.files, existing.label)
      .filter((use) => use.path !== existing.path || use.from < existing.from || use.to > existing.to);
    if (captionMode === 'latex') unsupported.push(...unsupportedLabelUses({ 'caption.tex': caption }, existing.label));
    if (unsupported.length) throw new Error('A custom command uses this reference key at ' + unsupported[0].path + ':' + unsupported[0].line + '. Keep the key or update that command in the source before renaming.');
  }
  for (const use of renamed) {
    if (use.path === existing.path && use.from >= existing.from && use.to <= existing.to) continue;
    (changes[use.path] ??= []).push({ from: use.from, to: use.to, insert: label });
  }
  const plan = { path: existing.path, line: existing.line, changes, snippet, referenceChanges: renamed };
  return withPreamblePackages(project, plan, 'graphicx');
}
