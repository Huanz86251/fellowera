import { yamlInputBytes } from '../data/yaml-limits.js';
import { officeHref } from './office-pages.js';
import { withinOfficeBatch } from './office/batch.js';
import { legacyCopies, officeEditions } from './office/formats.js';
import { latexWorkbenchHref, toolHref } from './web-locales.js';

const latex = ['tex', 'zip', 'bib', 'bibtex', 'ris'];
const yaml = ['yaml', 'yml'];
const photos = ['heic', 'heif'];
export const homeConverterAccept = [...Object.keys(officeEditions).filter(ext => ext !== 'xlsx'),
  ...Object.keys(legacyCopies), ...latex, ...yaml, ...photos].map(ext => '.' + ext).join(',');

// Return no route for files already understood by the reader. XLSX opens in
// the spreadsheet viewer unless it accompanies other Office source files.
export function homeFileRoute(files, locale) {
  const extensions = files.map(file => /\.([a-z0-9]+)$/iu.exec(file.name)?.[1].toLowerCase());
  if (extensions.some(ext => photos.includes(ext)) ||
      files.some(file => /^image\/hei[cf](-sequence)?$/iu.test(file.type))) return { issue: 'heic' };
  const legacy = extensions.find(ext => Object.hasOwn(legacyCopies, ext));
  if (legacy) return { issue: 'legacy', from: legacy.toUpperCase(), to: legacyCopies[legacy] };
  if (extensions.some(ext => ext !== 'xlsx' && Object.hasOwn(officeEditions, ext))) {
    if (!extensions.every(ext => Object.hasOwn(officeEditions, ext))) return { issue: 'multiple' };
    if (!withinOfficeBatch(files)) return { issue: 'batch' };
    const editions = new Set(extensions.map(ext => officeEditions[ext]));
    const edition = editions.size === 1 ? officeEditions[extensions[0]] : 'office-to-pdf';
    return { kind: 'office', href: officeHref(edition, locale) };
  }
  if (extensions.some(ext => latex.includes(ext) || yaml.includes(ext))) {
    if (files.length !== 1) return { issue: 'multiple' };
    if (yaml.includes(extensions[0])) {
      if (files[0].size > yamlInputBytes) return { issue: 'large-yaml' };
      return { kind: 'yaml', href: toolHref('yaml-json', locale) };
    }
    return { kind: 'file', href: latexWorkbenchHref(locale) };
  }
}

// The general-purpose drop target accepts LaTeX archives, not arbitrary ZIPs.
// Inspect the directory only. The workbench still performs full validation on
// import, including its own file, expansion, encoding and path limits.
export async function hasLatexSource(archive) {
  // Keep the initial directory read bounded, with room for the 97 MiB
  // project envelope plus bundled fonts and review notes.
  if (archive.size > 256 * 1024 * 1024) throw new RangeError('ZIP too large');
  const { BlobReader, ZipReader } = await import('@zip.js/zip.js');
  const reader = new ZipReader(new BlobReader(archive));
  try {
    let entries = 0;
    for await (const entry of reader.getEntriesGenerator()) {
      // A project can have 384 files plus its directories and supporting files.
      if (++entries > 1024) throw new RangeError('Too many ZIP entries');
      if (!entry.directory && !/(?:^|\/)(?:__MACOSX\/|\._)/iu.test(entry.filename) &&
          /\.tex$/iu.test(entry.filename)) return true;
    }
    return false;
  } finally {
    await reader.close();
  }
}
