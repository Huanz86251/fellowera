import { projectPath, texFile, textFile } from './project.js';
import { templateProject } from './templates.js';

export const newProjectFileExtensions = ['.tex', '.bib', '.txt', '.sty', '.cls'];

function basename(path) {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function typedProjectFileExtension(path) {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot).toLowerCase();
}

function fileError(code, message) {
  return Object.assign(new Error(message), { code: 'new-file-' + code });
}

export function planNewProjectFile(project, name, { extension = '.tex', startDocument = false } = {}) {
  // An unfinished extension needs the same localized guidance as a wrong one.
  if (typeof name === 'string' && /[^./]\.$/u.test(name)) {
    throw fileError('type', 'Use a supported text extension such as .tex, .bib or .txt.');
  }
  const input = projectPath(name);
  const filename = basename(input);
  if (filename.toLowerCase() === '.strata-review.json') {
    throw fileError('reserved', 'This filename is reserved for review metadata.');
  }
  if (filename.startsWith('.')) throw fileError('dotfile', 'Start the filename with a character other than a dot.');

  const typed = typedProjectFileExtension(input);
  if (!typed && !newProjectFileExtensions.includes(extension)) {
    throw fileError('type', 'Use a supported text extension such as .tex, .bib or .txt.');
  }
  const path = projectPath(typed ? input : input + extension);
  if (!textFile(path)) throw fileError('type', 'Use a supported text extension such as .tex, .bib or .txt.');
  if (Object.keys(project.files).some((candidate) => candidate.toLowerCase() === path.toLowerCase())) {
    throw fileError('duplicate', 'That filename already exists.');
  }

  const content = startDocument && texFile(path) ? templateProject('blank').files['main.tex'] : '';
  const body = content.split('\n').indexOf('\\begin{document}');
  return { path, content, line: body < 0 ? 1 : body + 2 };
}
