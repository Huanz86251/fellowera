import { assetName } from './authoring.js';
import { relativeProjectPath, resolveProjectPath } from './projectPaths.js';
import { planProjectTreeOperation } from './projectTreeOperations.js';
import { literalSource, sourceCommands, texGroup } from './sourceSyntax.js';

const imageExtension = /\.(?:png|jpe?g|pdf|svg|webp|gif|tiff?)$/iu;
const graphicCommands = new Set(['includegraphics', 'includepdf', 'includepdfmerge', 'includesvg', 'pgfimage', 'pgfdeclareimage', 'epsfbox']);
const filename = path => path.slice(path.lastIndexOf('/') + 1);
const pathKey = path => path.toLowerCase();

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function conflict() {
  fail('source-image-history-conflict');
}

function assetPathParts(path) {
  const extension = typeof path === 'string' && imageExtension.exec(path)?.[0];
  if (!extension) conflict();
  const name = filename(path);
  const stem = name.slice(0, -extension.length);
  if (!stem) conflict();
  return { directory: path.slice(0, -name.length), stem, extension };
}

function exactBytes(current, baseline) {
  return current instanceof Uint8Array && baseline instanceof Uint8Array && current.byteLength === baseline.byteLength &&
    (current === baseline || current.every((value, index) => value === baseline[index]));
}

function companionSuffix(stem, companion) {
  if (companion === stem) return '';
  const generated = assetName(stem + '-render.png', { main: 'main.tex', files: {} }, 'figures').relative;
  const preferred = assetPathParts(generated).stem;
  const numeral = companion.slice(preferred.length);
  if (!companion.startsWith(preferred) || numeral && !/^-(?:[2-9]|[1-9][0-9]+)$/u.test(numeral)) conflict();
  return '-render' + numeral;
}

function graphicsArgument(code, offset) {
  let next = offset + Number(code[offset] === '*');
  for (let option; (option = texGroup(code, next, '[', ']'));) next = option.to;
  return texGroup(code, next);
}

function hasOtherReference(project, sourcePath, { from, to }, members) {
  const paths = new Set(members.flatMap(({ path, extension }) => [pathKey(path), pathKey(path.slice(0, -extension.length))]));
  const filenames = new Set(members.map(({ path }) => pathKey(filename(path))));
  const stems = new Set(members.map(({ path, extension }) => pathKey(filename(path).slice(0, -extension.length))));
  const mention = new RegExp([...stems].map(stem => stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'iu');
  let tracked = false;

  for (const [path, source] of Object.entries(project.files)) {
    if (typeof source !== 'string' || path !== sourcePath && !mention.test(source)) continue;
    const code = literalSource(source.replace(/\r(?!\n)/gu, '\n'), undefined, { keepFencePrefix: true });
    const isTracked = (start, end) => path === sourcePath && start === from && end === to;
    function references(raw, allowBareStem) {
      const literal = raw.trim().replace(/^\\detokenize\s*\{([^{}]+)\}$/u, '$1').replace(/^"([^"]+)"$/u, '$1');
      if (!literal || literal.startsWith('/') || /[\\{}\r\n]/u.test(literal)) return false;
      const name = pathKey(filename(literal));
      if (!filenames.has(name) && !stems.has(name)) return false;
      const relative = literal.split('/').filter(part => part && part !== '.').join('/');
      if (!relative.includes('/')) return filenames.has(name) || allowBareStem;
      return [project.main, path, 'main.tex'].some(base => {
        const resolved = resolveProjectPath(base, relative);
        return resolved && paths.has(pathKey(resolved));
      });
    }

    for (const { name, to: end } of sourceCommands(code)) {
      if (!graphicCommands.has(name)) continue;
      const group = graphicsArgument(code, end);
      if (!group) continue;
      if (name === 'includegraphics' && isTracked(group.start, group.end)) tracked = true;
      else if (references(group.text, true)) return true;
    }
    // Catch explicit filenames and directory-qualified stems passed through other commands.
    for (const { 0: value, index } of code.matchAll(/[\p{L}\p{M}\p{N}._/-]+/gu)) {
      if (!isTracked(index, index + value.length) && references(value, false)) return true;
    }
  }
  return !tracked;
}

function hasOtherGraphic(project, members, stem) {
  const key = pathKey(stem);
  return Object.keys(project.files).some(path => !members.includes(path) &&
    (pathKey(path) === key || pathKey(path.replace(imageExtension, '')) === key));
}

export function sourceImageRenamePlan(project, sourcePath, asset, baseline, argument, newName) {
  const { path, reference, relative } = asset ?? {};
  const { from, to } = argument ?? {};
  const source = project.files[sourcePath];
  if (typeof source !== 'string' || typeof relative !== 'string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || to !== from + relative.length || !relative || source.slice(from, to) !== relative) conflict();

  const { directory, stem, extension } = assetPathParts(path);
  if (!Array.isArray(asset.members) || !asset.members.includes(path) || !asset.members.includes(reference) ||
      new Set(asset.members).size !== asset.members.length || asset.members.length !== (path === reference ? 1 : 2)) conflict();
  const referenceExtension = assetPathParts(reference).extension;
  if (path !== reference && (!/^\.(?:svg|webp|gif|tiff?)$/iu.test(extension) || pathKey(referenceExtension) !== '.png')) conflict();
  const members = asset.members.map(member => {
    const parts = assetPathParts(member);
    const expected = baseline instanceof Map ? baseline.get(member) : Object.hasOwn(baseline ?? {}, member) && baseline[member];
    if (parts.directory !== directory || !exactBytes(project.files[member], expected)) conflict();
    return { path: member, extension: parts.extension, suffix: member === path ? '' : companionSuffix(stem, parts.stem) };
  });
  const compilerPath = relativeProjectPath(project.main, reference);
  const explicit = compilerPath === relative;
  if (compilerPath.startsWith('../') || !explicit && compilerPath.slice(0, -referenceExtension.length) !== relative) conflict();

  if (typeof newName !== 'string') fail('source-image-rename-invalid');
  const proposed = newName.trim();
  const name = pathKey(proposed).endsWith(pathKey(extension)) ? proposed.slice(0, -extension.length) : proposed;
  if (name === stem) return null;
  if (!/^[A-Za-z0-9_-]+$/u.test(name)) fail('source-image-rename-invalid');
  if (hasOtherReference(project, sourcePath, { from, to }, members)) conflict();
  if (!explicit) {
    if (hasOtherGraphic(project, asset.members, reference.slice(0, -referenceExtension.length))) conflict();
    const targetSuffix = members.find(({ path }) => path === reference).suffix;
    if (hasOtherGraphic(project, asset.members, directory + name + targetSuffix)) fail('source-image-rename-taken');
  }

  const renamed = new Map();
  let next = project;
  for (const { path: member, extension: suffix, suffix: role } of members) {
    const destination = directory + name + role + suffix;
    try {
      const { files, folders } = planProjectTreeOperation(next, { kind: 'rename', entry: { kind: 'file', path: member }, destination });
      next = { ...next, files, folders };
    } catch (error) {
      fail(error.code === 'project-tree-collision' ? 'source-image-rename-taken' : 'source-image-rename-invalid');
    }
    renamed.set(member, destination);
  }
  const target = renamed.get(reference);
  const targetRelative = relativeProjectPath(project.main, target);
  const insert = explicit ? targetRelative : targetRelative.slice(0, -referenceExtension.length);
  return {
    additions: Object.fromEntries([...renamed.values()].map(destination => [destination, next.files[destination]])),
    removals: [...renamed.keys()], patch: { from, to, insert },
    asset: { ...asset, path: renamed.get(path), reference: target, relative: insert, members: [...renamed.values()],
      argument: { from, to: from + insert.length } },
  };
}
