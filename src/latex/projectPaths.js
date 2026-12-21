// Check each path component, including folders. Windows ignores extensions on
// device names, so changing an extension cannot make those names portable.
const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/iu;

// A name that was legal in a previously saved draft must remain addressable
// for renaming. Never use this relaxed check for destinations or ZIP entries.
export function storedProjectPath(name) {
  if (typeof name !== 'string' || !name || name.length > 240 || /[\\:\u0000-\u001f\u007f]/.test(name)
    || name.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('Use a relative project path without empty folders or parent segments.');
  }
  return name;
}

export function projectPath(name) {
  storedProjectPath(name);
  if (!name.isWellFormed() || /[<>"?*|\p{Cc}\p{Bidi_Control}]/u.test(name) ||
      name.split('/').some(part => /[ .]$/u.test(part) || deviceName.test(part) || /^\.git$/i.test(part))) {
    throw Object.assign(new Error('Use a relative project path with portable names. Avoid reserved names, special characters and trailing spaces or dots.'),
      { code: 'project-path-portable' });
  }
  return name;
}

// Expose invisible direction changes literally in old tree labels.
export function projectPathLabel(name) {
  return name.replace(/[\p{Bidi_Control}\p{Cc}]/gu, c => '[U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') + ']');
}

export function resolveProjectPath(main, name) {
  if (!name || name.startsWith('/') || /[\\:\u0000-\u001f\u007f]/.test(name)) return null;
  const parts = main.split('/').slice(0, -1);
  for (const part of name.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/') || null;
}

export function relativeProjectPath(main, path) {
  const directory = main.split('/').slice(0, -1);
  const parts = path.split('/');
  let shared = 0;
  while (shared < directory.length && directory[shared] === parts[shared]) shared++;
  return '../'.repeat(directory.length - shared) + parts.slice(shared).join('/');
}

export const glyphtexVirtualRoot = '/glyphtex-vfs/';

export function glyphtexInputPath(main, name) {
  return name.startsWith(glyphtexVirtualRoot) ? resolveProjectPath(main, name.slice(glyphtexVirtualRoot.length)) : null;
}

// A ZIP may store decomposed accents even when the manuscript uses composed
// characters. Preserve distinct exact names, including both spellings together.
export function compilerSourcePath(path, paths) {
  if (!path) return undefined;
  if (paths.includes(path)) return path;
  if (!/[^\x00-\x7f]/u.test(path)) return undefined;
  const key = path.normalize('NFC');
  let found;
  for (const candidate of paths) {
    if (candidate.normalize('NFC') !== key) continue;
    if (found !== undefined) return undefined;
    found = candidate;
  }
  return found;
}

// Only mount names the engine actually requested. Do not duplicate all images
// in the WASM heap or rename files in a shared draft or its exported ZIP.
export function supplyMissingCompilerPaths({ files, originalPaths }, missing) {
  let supplied = false;
  for (const name of missing) {
    if (Object.hasOwn(files, name) || !/[^\x00-\x7f]/u.test(name)) continue;
    const source = compilerSourcePath(name, originalPaths);
    if (source !== undefined) {
      files[name] = files[source];
      supplied = true;
    }
  }
  return supplied;
}

// BusyTeX reports missing project inputs relative to the entry's directory.
// Only supply names from a real miss. A log may also mention TeX system files.
export function supplyBusytexPaths(working, main, result) {
  const missing = new Set();
  const pattern = /\b(?:File [`'‘“"]([^\r\n]{1,240}?)['’”"] (?:was )?not found\b|I can't find file [`'‘“"]([^\r\n]{1,240}?)['’”"]\.)/giu;
  for (const text of [result.error, result.log]) {
    if (typeof text !== 'string') continue;
    for (const [, file, input] of text.matchAll(pattern)) {
      const path = resolveProjectPath(main, file ?? input);
      if (path && path !== main) missing.add(path);
    }
  }
  return supplyMissingCompilerPaths(working, missing);
}

export function compilerInputs(project, files = project.files) {
  // GlyphTeX addresses its virtual files from one working root. Present the
  // project's files relative to the main document without rewriting TeX or
  // duplicating binary data. Parent aliases remain inside its virtual provider.
  const mounted = Object.fromEntries(Object.entries(files).map(([path, value]) => [relativeProjectPath(project.main, path), value]));
  // A spelling supplied on a previous pass is never a second project file.
  return { main: relativeProjectPath(project.main, project.main), directory: project.main.slice(0, project.main.lastIndexOf('/') + 1),
    files: mounted, originalPaths: Object.keys(mounted) };
}
