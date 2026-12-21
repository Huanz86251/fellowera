import * as Y from 'yjs';
import { storedProjectPath } from './projectPaths.js';
import { fileCommentAnchors, fileType, projectMaps, projectPath, reanchorFileComments, texFile, textFile, validateFiles } from './project.js';

const treeOrigin = Symbol('latex-tree-operation');
const operationKinds = new Set(['move', 'rename', 'copy', 'delete']);

function parentPath(path) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

function directoryPaths(files, folders) {
  const paths = new Set(folders);
  for (const path of [...files, ...folders]) {
    for (let parent = parentPath(path); parent; parent = parentPath(parent)) paths.add(parent);
  }
  return paths;
}

function treeError(code, message) {
  return Object.assign(new Error(message), { code: 'project-tree-' + code });
}

function collision(path) {
  return treeError('collision', 'A file or folder already uses this path: ' + path);
}

function validateDestination(path, directories, occupied) {
  if (occupied.has(path.toLowerCase())) throw collision(path);
  if (path.toLowerCase() === '.strata-review.json') {
    throw treeError('reserved', 'This filename is reserved for review metadata.');
  }
  for (let parent = parentPath(path); parent; parent = parentPath(parent)) {
    if (occupied.has(parent.toLowerCase()) && !directories.has(parent)) throw collision(parent);
  }
}

function availableCopyPath(path, folder, occupied) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  const split = !folder && dot > 0 ? path.length - base.length + dot : path.length;
  const stem = path.slice(0, split);
  const extension = path.slice(split);
  let target = path;
  for (let number = 1; occupied.has(target.toLowerCase()); number++) {
    target = stem + (number === 1 ? ' copy' : ' copy ' + number) + extension;
  }
  return target;
}

function validatePlan(files, folders, before) {
  const retained = new Set([...Object.keys(before.files), ...(before.folders ?? [])]);
  validateFiles(files, folders, null, retained);
}

function keepFormerParent(source, files, folders) {
  const parent = parentPath(source);
  if (!parent) return folders;
  const key = parent.toLowerCase();
  const prefix = parent + '/';
  const represented = Object.keys(files).some((path) => path.startsWith(prefix)) ||
    folders.some((path) => path.toLowerCase() === key || path.startsWith(prefix));
  // The deepest surviving parent also keeps its ancestors visible.
  return represented ? folders : [...folders, parent];
}

export function planProjectTreeOperation(project, { kind, entry, destination }) {
  if (!operationKinds.has(kind) || !['file', 'folder'].includes(entry?.kind)) {
    throw new TypeError('Choose a valid project file operation.');
  }

  const source = storedProjectPath(entry.path);
  const folder = entry.kind === 'folder';
  const matches = (path) => path === source || folder && path.startsWith(source + '/');
  const files = Object.entries(project.files);
  const folders = project.folders ?? [];
  const directories = directoryPaths(files.map(([path]) => path), folders);
  if (!(folder ? directories.has(source) : Object.hasOwn(project.files, source))) {
    throw treeError('missing-entry', 'This file or folder is no longer in the project.');
  }

  const affectedFiles = files.filter(([path]) => matches(path));
  const retainedFiles = files.filter(([path]) => !matches(path));
  const retainedFolders = folders.filter((path) => !matches(path));
  if (kind === 'delete') {
    const removed = affectedFiles.map(([path]) => path);
    if (removed.includes(project.main)) {
      throw treeError('main-delete', 'Select a different main document before deleting it.');
    }
    const nextFiles = Object.fromEntries(retainedFiles);
    const nextFolders = keepFormerParent(source, nextFiles, retainedFolders);
    validatePlan(nextFiles, nextFolders, project);
    return { files: nextFiles, folders: nextFolders, main: project.main, moved: [], removed, target: null };
  }

  const rename = kind === 'rename';
  const copying = kind === 'copy';
  const location = destination === '' && !rename ? '' : projectPath(destination);
  if (!rename && location && !directories.has(location)) {
    throw treeError('missing-destination', 'This destination folder is no longer in the project.');
  }
  const container = rename ? parentPath(location) : location;
  const lowerSource = source.toLowerCase();
  const lowerContainer = container.toLowerCase();
  if (folder && (lowerContainer === lowerSource || lowerContainer.startsWith(lowerSource + '/'))) {
    throw treeError('descendant', 'Choose a destination outside this folder.');
  }

  const parent = container ? container + '/' : '';
  const basename = source.slice(source.lastIndexOf('/') + 1);
  let target = rename ? location : parent + basename;
  if (!copying && target === source) {
    return { files: { ...project.files }, folders: [...folders], main: project.main, moved: [], removed: [], target };
  }
  if (!folder && (textFile(source) !== textFile(target) || source === project.main && !texFile(target))) {
    throw treeError('file-type', 'Keep the existing file type.');
  }

  const keptFiles = copying ? files : retainedFiles;
  const keptDirectories = copying ? directories : new Set([...directories].filter((path) => !matches(path)));
  const occupied = new Set([...keptFiles.map(([path]) => path), ...keptDirectories].map((path) => path.toLowerCase()));
  if (copying) target = availableCopyPath(target, folder, occupied);
  projectPath(target);
  validateDestination(target, keptDirectories, occupied);

  const rebase = (path) => target + path.slice(source.length);
  const moved = copying ? [] : affectedFiles.map(([from]) => ({ from, to: rebase(from) }));
  const additions = affectedFiles.map(([from, value]) => [rebase(from), value]);
  const nextFiles = Object.fromEntries([...keptFiles, ...additions]);
  const rebasedFolders = folders.filter(matches).map(rebase);
  const nextFolders = copying ? [...folders, ...rebasedFolders] : keepFormerParent(source, nextFiles, [...retainedFolders, ...rebasedFolders]);
  validatePlan(nextFiles, nextFolders, project);
  if (copying) {
    for (const [path, data] of additions) {
      if (data instanceof Uint8Array) nextFiles[path] = new Uint8Array(data);
    }
  }

  const main = moved.find(({ from }) => from === project.main)?.to ?? project.main;
  return { files: nextFiles, folders: nextFolders, main, moved, removed: [], target };
}

export function applyProjectTreePlan(doc, before, plan) {
  const { files, settings } = projectMaps(doc);
  const folders = doc.getMap('folders');
  const nextFolders = new Set(plan.folders);
  const removedPaths = new Set([...plan.removed, ...plan.moved.map(({ from }) => from)]);
  const destinations = new Map(plan.moved.map(({ from, to }) => [from, to]));
  const anchors = fileCommentAnchors(doc, removedPaths);
  doc.transact(() => {
    files.pinRecoveredPaths();
    const texts = [];
    for (const path of removedPaths) {
      const value = files.get(path);
      if (destinations.has(path) && value instanceof Y.Text) texts.push([value, destinations.get(path)]);
      else files.delete(path);
    }
    for (const [text, path] of texts) files.moveText(text, path, path === plan.main);
    const additions = Object.keys(plan.files).filter(path => !Object.hasOwn(before.files, path) && !files.has(path));
    files.setMany(additions.map(path => [path, fileType(plan.files[path])]));
    for (const path of before.folders ?? []) if (!nextFolders.has(path)) folders.delete(path);
    for (const path of nextFolders) if (!folders.has(path)) folders.set(path, true);
    if (plan.main !== before.main) settings.set('main', plan.main);
    for (const anchor of anchors) reanchorFileComments(doc, [anchor], destinations.get(anchor.comment.path));
  }, treeOrigin);
}
