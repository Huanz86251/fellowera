import { SaxesParser } from 'saxes';
import { resolveProjectPath } from './projectPaths.js';

const biblatexNamespace = 'https://sourceforge.net/projects/biblatex';

function localSourceRequired(name = '') {
  const error = new Error('Biber needs a named local .bib file. Save a copy in the project and use its relative path in \\addbibresource.');
  if (/^https?:\/\/\S+$/i.test(name)) error.externalBibliographySource = name;
  return error;
}

export function bibliographySources(control, main, files) {
  const sources = new Map();
  const names = new Set();
  const reader = new SaxesParser({ xmlns: true });
  let source = null;
  reader.on('doctype', () => { throw new Error('Biber received an unsupported bibliography control file.'); });
  reader.on('opentag', (tag) => {
    if (tag.uri !== biblatexNamespace || tag.local !== 'datasource') return;
    if (tag.attributes.type?.value !== 'file' || tag.attributes.datatype?.value !== 'bibtex'
      || tag.attributes.glob?.value === 'true') {
      throw localSourceRequired();
    }
    source = '';
  });
  const append = (text) => { if (source !== null) source += text; };
  reader.on('text', append);
  reader.on('cdata', append);
  reader.on('closetag', (tag) => {
    if (tag.uri !== biblatexNamespace || tag.local !== 'datasource' || source === null) return;
    const name = source.trim();
    const path = resolveProjectPath(main, name);
    if (!path || !/\.bib$/i.test(path)) throw localSourceRequired(name);
    if (!Object.hasOwn(files, path)) {
      const error = new Error('Biber could not find ' + path + '. Add that file to the project.');
      error.bibliographyPath = path;
      throw error;
    }
    sources.set(path, files[path]);
    names.add(name);
    names.add(path);
    source = null;
  });
  reader.write(control).close();
  return { sources, names };
}

export function bibtexSourcesAvailable(log, project) {
  const sources = [...(log || '').matchAll(/^Database file #\d+:[ \t]*([^\r\n]+)$/gm)];
  return sources.length > 0 && sources.every(([, name]) => {
    const path = resolveProjectPath(project.main, name.trim());
    return path && /\.bib$/i.test(path) && Object.hasOwn(project.files, path);
  });
}

export function bibliographyAvailability(control, project) {
  if (!control) return { canRebuild: false };
  try {
    return { canRebuild: bibliographySources(control, project.main, project.files).sources.size > 0 };
  } catch (error) {
    return { canRebuild: false, missingPath: error.bibliographyPath };
  }
}
