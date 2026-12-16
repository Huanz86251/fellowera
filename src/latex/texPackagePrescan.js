import { resolveProjectPath } from './projectPaths.js';
import { sha256 } from './reviewExchange.js';
import { literalSource, texGroup } from './sourceSyntax.js';

// The original publisher class in the Elsevier ZIP witness. Other versions
// may enable these packages by default or forward class options differently.
const elsarticleDigest = '40af0200a8ad6777126f93bf7be6ab3046fa7c3ef1073307f0809703602e59da';
const elsarticleOptions = ['times', 'endfloat', 'endfloats'];
const passiveFile = /\.(?:bib|bst|pdf|png|jpe?g|eps|svg|gif|webp|tiff?)$/iu;
const optionConstruction = /\\(?:documentclass|LoadClass(?:WithOptions)?|PassOptionsToClass|ExecuteOptions|ProcessOptions|DeclareOption|input|include|@input|InputIfFileExists|csname|catcode|[gex]?def|let|expandafter|directlua)\b/u;

export function codeForPackagePrescan(source) {
  return literalSource(source.replace(/\r\n?/gu, '\n'), undefined, { keepFencePrefix: true });
}

export async function textForPackagePrescan(project) {
  const path = resolveProjectPath(project.main, 'elsarticle.cls');
  const classText = project.files[path];
  if (typeof classText !== 'string' || classText.length > 64 * 1024 ||
      Object.keys(project.files).some(file => file !== path && file !== project.main && !passiveFile.test(file))) return null;

  const main = project.files[project.main];
  if (typeof main !== 'string' || main.length > 128 * 1024) return null;
  const code = literalSource(main);
  const header = /^\s*\\documentclass\b/u.exec(code);
  if (!header) return null;
  const options = texGroup(code, header[0].length, '[', ']');
  const kind = texGroup(code, options?.to ?? header[0].length);
  if (kind?.text.trim() !== 'elsarticle' || optionConstruction.test(code.slice(kind.to))) return null;
  const selected = options?.text.trim() ? options.text.split(',').map(option => option.trim()) : [];
  if (selected.some(option => !/^[a-z\d-]+$/iu.test(option))) return null;
  const inactive = elsarticleOptions.filter(option => !selected.includes(option));
  if (!inactive.length) return null;
  const digest = await sha256(new TextEncoder().encode(classText)).catch(() => null);
  if (digest !== elsarticleDigest) return null;

  // Only this copy reaches the package heuristic. TeX compiles the actual asset.
  const classCode = literalSource(classText);
  let projected = classText;
  for (const name of inactive) {
    const command = '\\DeclareOption{' + name + '}';
    const start = classCode.indexOf(command);
    const body = start < 0 ? null : texGroup(classCode, start + command.length);
    if (!body) return null;
    projected = projected.slice(0, body.start) + projected.slice(body.start, body.end).replace(/[^\r\n]/g, ' ') + projected.slice(body.end);
  }
  return { [path]: projected };
}

// The release's dependency graph was generated from bundled .sty files.
// Restore edges for on-demand archives using TeX package names, so the
// existing recursive resolver still honours project-local replacements.
export function withArchiveDependencies(manifest) {
  const packages = { ...manifest?.packages };
  const missing = {
    algorithm: ['float'],
    chemfig: ['simplekv'],
    mhchem: ['chemgreek'],
    todonotes: ['xkeyval'],
    tcolorbox: ['tikzfill.image'],
    glossaries: ['mfirstuc', 'xfor', 'datatool-base', 'tracklang', 'xkeyval'],
    'glossaries-extra': ['glossaries'],
    'datatool-base': ['tracklang'],
    datatool: ['datatool-base'],
  };
  for (const [name, dependencies] of Object.entries(missing)) {
    packages[name] = [...new Set([...(packages[name] || []), ...dependencies])];
  }
  return { ...manifest, packages };
}
