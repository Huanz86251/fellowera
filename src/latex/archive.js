import { BlobReader, BlobWriter, TextReader, Uint8ArrayReader, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { readBlobBytes } from '../shared/io.js';
import { bibliographyFile, engineFor, engines, fileByteLimit, fileSize, importedBibliography, mainFile, newId, projectByteLimit, projectFileLimit, projectPath, requireRecoveryFontArchiveCapacity, sameTypesetting, texFile, textByteLimit, textFile, usesSiglum, validLocalId, validateFiles } from './project.js';
import { importedMainChoice } from './projectImport.js';
import { privateProjectAssets } from './privateAssetReference.js';
import { matchesPublicFontAsset, materializePublicFont, materializeRecoveryPublicFont, publicFontVersion, publicFontVersions } from './publicFont.js';
import { portableReviews, reviewExchange, reviewFingerprint, reviewSettings, validReviewMain } from './reviewExchange.js';
import { literalSource } from './sourceSyntax.js';
import { equalFile } from './versionRecovery.js';

const reviewPath = '.strata-review.json';
export { reviewPath as projectReviewArchivePath };
const projectCommentPrefix = 'FellowEra LaTeX project\n';
// Allow room for ZIP headers, duplicate UTF-8 paths, and bounded compression expansion.
const archiveByteLimit = projectByteLimit + 1024 * 1024;
const bundledFontProfiles = publicFontVersions.map(publicFontVersion);
const maxBundledFontBytes = Math.max(...bundledFontProfiles.map(({ assets }) => assets.reduce((total, asset) => total + asset.size, 0)));
const maxBundledFontFiles = Math.max(...bundledFontProfiles.map(({ assets }) => assets.length));
const workbook = /\.(?:xlsx|xlsm|xls)$/i;
const generated = /\.(?:aux|log|synctex(?:\.gz)?|toc|fls|fdb_latexmk|blg|bcf)$/i;
const systemFiles = /(^|\/)(?:__MACOSX|\.DS_Store)(?:\/|$)/;
const folderTools = /(?:^|\/)(?:\.git|\.hg|\.svn|node_modules|__MACOSX)(?=\/|$)/i;
const decoder = new TextDecoder('utf-8', { fatal: true });
const japaneseFilenameEncoding = 'shift_jis';
const westernBibtexEncoding = 'windows-1252';
const archiveNameError = /^(?:Unsafe filename$|Use a relative project path |Duplicate archive member: |The archive contains duplicate review metadata\.$|Project paths must each have a unique name: |A file and a folder share the same path: )/u;
let japaneseFilenameDecoder;
function encodingPath(path) {
  // A direction control in a name must not reorder the recovery instructions.
  return path.replace(/\p{Bidi_Control}/gu, ch => '⟨U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') + '⟩');
}

export function formatProjectEncodingError(error, t) {
  if (error?.code === 'project-text-encoding' || error?.code === 'project-bibtex-encoding') {
    const message = t('无法读取文字编码。请以 UTF-8 格式保存后重试。',
      'The text encoding could not be read. Save the file as UTF-8 and try again.');
    return error.path ? '\u2068' + encodingPath(error.path) + '\u2069 · ' + message : message;
  }
  if (error?.code === 'latin1-inputenc') return t(
    '请按原编码打开“{path}”，另存一份 UTF-8 副本。若此 inputenc 声明生效，请先将副本中的选项 [latin1] 改为 [utf8]，再导入。',
    'Open {path} with its original encoding and save a UTF-8 copy. If this inputenc declaration applies, change [latin1] to [utf8] in the copy before importing.',
    { path: encodingPath(error.path) },
  );
}

function declaresLatin1Inputenc(bytes) {
  // A replacement decode here is only for reading literal ASCII declarations.
  const head = bytes.subarray(0, 8192);
  const source = new TextDecoder().decode(head).replace(/\r\n?/g, '\n');
  const lines = head.length < bytes.length ? source.slice(0, source.lastIndexOf('\n') + 1) : source;
  const [preamble] = literalSource(lines).split(/\\begin\s*\{\s*document\s*\}|\\endinput\b/, 1);
  const declarations = [...preamble.matchAll(/^[ \t]*\\usepackage(?:[ \t]*\[([^\]\n]*)\])?[ \t]*\{[ \t]*inputenc[ \t]*\}[ \t]*$/gm)];
  return declarations.length === 1 && declarations[0][1]?.trim() === 'latin1';
}

export function decodeProjectFile(path, bytes) {
  if (!textFile(path)) return bytes;
  const measurement = /\.dat$/iu.test(path);
  let text;
  try { text = decoder.decode(bytes); }
  catch {
    if (measurement) return bytes;
    const error = new Error('Save this text file as UTF-8 before importing: ' + path);
    const code = texFile(path) && declaresLatin1Inputenc(bytes) ? 'latin1-inputenc' : 'project-text-encoding';
    throw Object.assign(error, { code, path });
  }
  // Binary samples may also decode as UTF-8. Keep the original bytes before
  // dropping a BOM or normalising line endings. Allow ordinary table whitespace.
  if (measurement && /[\u0000-\u0008\u000e-\u001f\u007f]/u.test(text)) return bytes;
  return text.replace(/\r\n?/g, '\n');
}

function projectPackageDecoder(bibtexEncoding) {
  if (bibtexEncoding !== undefined && bibtexEncoding !== westernBibtexEncoding) throw new TypeError('Unknown BibTeX encoding.');
  const legacyBibliography = bibtexEncoding && new TextDecoder(bibtexEncoding, { fatal: true });
  return (path, data) => {
    try { return decodeProjectFile(path, data); }
    catch (failure) {
      // Publisher notices can remain downloadable as their original bytes without blocking the manuscript.
      if (/\.(?:txt|md)$/iu.test(path)) return data;
      if (!/\.bib$/iu.test(path)) throw failure;
      if (!legacyBibliography) throw Object.assign(failure, { code: 'project-bibtex-encoding' });
      return legacyBibliography.decode(data).replace(/\r\n?/g, '\n');
    }
  };
}

function archiveMeter(onProgress, phase, size) {
  if (!onProgress) return;
  let max = Number.isSafeInteger(size) && size > 0 ? size : undefined;
  let last = performance.now();
  onProgress({ phase, value: 0, max });
  return (value, done = false) => {
    if (value > max || done && value !== max) max = undefined;
    const now = performance.now();
    if (done || now - last >= 100) {
      onProgress({ phase, value, max });
      last = now;
    }
  };
}

async function readEntry(entry, limit, onProgress) {
  const chunks = [];
  let total = 0;
  await entry.getData(new WritableStream({
    write(chunk) {
      total += chunk.byteLength;
      if (total > limit) throw Object.assign(new Error('Expanded archive member is too large: ' + entry.filename),
        { code: 'project-archive-expanded-limit' });
      chunks.push(chunk);
      onProgress?.(total);
    },
  }), { checkSignature: true, useWebWorkers: false, useCompressionStream: false });
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function reviewData(bytes) {
  if (!bytes) return {};
  try {
    const data = JSON.parse(decoder.decode(bytes));
    if (data.version !== 1 || !Array.isArray(data.comments)) return {};
    const comments = portableReviews(data.comments);
    const exchange = reviewExchange(data.exchange);
    return {
      title: typeof data.title === 'string' ? data.title.slice(0, 120) : undefined,
      main: typeof data.main === 'string' ? data.main : undefined,
      engine: engines.includes(data.engine) ? data.engine : undefined,
      regenerateBibliography: data.regenerateBibliography === true,
      comments, ...(exchange && { exchange }),
      localBackup: data.localBackup === true && data.exchange === undefined,
      ...(Object.hasOwn(data, 'manuscriptEvidence') && { manuscriptEvidence: data.manuscriptEvidence }),
    };
  } catch { return {}; }
}

function sourceArchiveData(comment) {
  if (!comment?.length || comment.length > 4096) return {};
  try {
    const text = decoder.decode(comment);
    const prefix = [projectCommentPrefix, 'Strata LaTeX project\n'].find((value) => text.startsWith(value));
    if (!prefix) return {};
    const data = JSON.parse(text.slice(prefix.length));
    if (data?.version !== 1 || !engines.includes(data.engine) || typeof data.main !== 'string') return {};
    return { main: data.main, engine: data.engine, projectPaths: data.projectPaths === true,
      backup: data.backup === true, bundledFonts: data.bundledFonts,
      ...(typeof data.regenerateBibliography === 'boolean' && { regenerateBibliography: data.regenerateBibliography }) };
  } catch { return {}; }
}

function bundledFontMembers(declaration, entries) {
  const profile = publicFontVersion(declaration?.reference);
  const paths = declaration?.paths;
  if (!profile || !Array.isArray(paths) || !paths.length || paths.length > profile.assets.length) return new Map();
  const members = new Map();
  const seen = new Set();
  for (const path of paths) {
    const pin = profile.assets.find(asset => path === asset.path || asset.text && path === profile.alternateLicensePath);
    const matches = entries.filter(member => member.path === path);
    if (!pin || seen.has(pin) || matches.length !== 1 || matches[0].entry.uncompressedSize !== pin.size) return new Map();
    seen.add(pin);
    members.set(path, pin);
  }
  const fonts = profile.assets.filter(asset => !asset.text);
  return fonts.some(asset => seen.has(asset)) && fonts.every(asset => entries.some(({ path }) => path === asset.path))
    ? members : new Map();
}

function exportedFontMembers(project, files) {
  const profile = publicFontVersion(project.publicFont);
  if (!profile) return new Map();
  const bundled = new Map();
  for (const asset of profile.assets) {
    const paths = asset.text ? [asset.path, profile.alternateLicensePath] : [asset.path];
    for (const path of paths) {
      if (Object.hasOwn(files, path) && !Object.hasOwn(project.files, path)) bundled.set(path, asset);
    }
  }
  return bundled;
}

function japaneseArchiveName(entry) {
  if (entry.bitFlag.languageEncodingFlag || entry.extraFieldUnicodePath?.valid) return undefined;
  try {
    return (japaneseFilenameDecoder ??= new TextDecoder(japaneseFilenameEncoding, { fatal: true })).decode(entry.rawFilename);
  } catch { return null; }
}

function alternateJapaneseArchiveName(entry) {
  const name = japaneseArchiveName(entry);
  if (!name || name === entry.filename || !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name)) return;
  try { return projectPath(name); }
  catch { return; }
}

export async function openProjectArchive(file, {
  includeChoice = false, filenameEncoding, bibtexEncoding, onProgress, maxExpandedBytes: requestedLimit,
  restorePublicFonts = false, onPublicFontAssets,
} = {}) {
  const japanese = filenameEncoding === japaneseFilenameEncoding;
  if (filenameEncoding !== undefined && !japanese) throw new TypeError('Unknown ZIP filename encoding.');
  // A local rescue ZIP must still fit when the project itself is full. An explicit
  // caller budget (including MCP imports) always covers the review member too.
  const separateReview = requestedLimit === undefined;
  const maxExpandedBytes = separateReview ? projectByteLimit : requestedLimit;
  if (!Number.isSafeInteger(maxExpandedBytes) || maxExpandedBytes < 1 || maxExpandedBytes > projectByteLimit) {
    throw new TypeError('Invalid project ZIP byte limit.');
  }
  const decode = projectPackageDecoder(bibtexEncoding);
  const possibleFontBytes = restorePublicFonts ? maxBundledFontBytes : 0;
  const possibleFontFiles = restorePublicFonts ? maxBundledFontFiles : 0;
  const envelope = archiveByteLimit + possibleFontBytes;
  if (file.size > envelope + (separateReview ? textByteLimit : 0)) throw new Error('The project archive exceeds 97 MiB.');
  onProgress?.({ phase: 'scan' });
  const reader = new ZipReader(new BlobReader(file), japanese ? { filenameEncoding } : undefined);
  const entries = [];
  const directories = [];
  const auxiliaryEntries = [];
  const sourceInputs = [];
  const backupInputs = [];
  let expanded = 0;
  let reviewBytes = 0;
  let count = 0;
  let hasAlternateNames = false;
  function checkBudget(fontBytes, notesBytes, checkArchiveSize = true) {
    if (checkArchiveSize && file.size > archiveByteLimit + fontBytes + notesBytes) {
      throw new Error('The project archive exceeds 97 MiB.');
    }
    if (expanded - fontBytes - notesBytes > maxExpandedBytes) {
      throw Object.assign(new Error('The expanded project is too large.'), { code: 'project-archive-expanded-limit' });
    }
  }
  function retain({ entry, path, alternate }) {
    const limit = textFile(path) || path.endsWith(reviewPath) ? textByteLimit : fileByteLimit;
    if (entry.encrypted || !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) {
      throw new Error('Cannot import archive member: ' + path);
    }
    if (entry.uncompressedSize > limit) throw Object.assign(new Error('Cannot import archive member: ' + path),
      { code: 'project-archive-expanded-limit' });
    expanded += entry.uncompressedSize;
    if (separateReview && path === reviewPath) reviewBytes = entry.uncompressedSize;
    checkBudget(possibleFontBytes, reviewBytes, false);
    if (entries.length >= projectFileLimit + 1 + possibleFontFiles) throw new Error('The expanded project is too large.');
    if (japanese && japaneseArchiveName(entry) === null) {
      throw Object.assign(new Error('Some ZIP file names could not be read as Japanese.'), { code: 'zip-filename-encoding' });
    }
    entries.push({ entry, path, limit, alternate });
  }
  function scan(entry) {
    const fileKind = (entry.unixMode ?? entry.unixExternalUpper) & 0o170000;
    if (entry.symlink || ![0, 0o040000, 0o100000].includes(fileKind)) {
      throw new Error('ZIP member ' + JSON.stringify(entry.filename) + ' must be a regular file or folder.');
    }
    if (entry.directory) {
      const name = entry.filename.replace(/\/$/, '');
      if (name) directories.push(projectPath(name));
      return;
    }
    const alternate = includeChoice && !japanese && alternateJapaneseArchiveName(entry);
    hasAlternateNames ||= Boolean(alternate);
    const path = projectPath(entry.filename);
    const member = { entry, path, alternate };
    if (!generated.test(path)) retain(member);
    else if (/\.aux$/i.test(path)) auxiliaryEntries.push(member);
    else if (/\.(?:log|toc)$/i.test(path)) sourceInputs.push(member);
    else backupInputs.push(member);
  }
  try {
    const systemEntries = [];
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > projectFileLimit * 2 + 1 + possibleFontFiles) throw new Error('The archive contains too many entries.');
      if (systemFiles.test(entry.filename)) systemEntries.push(entry);
      else scan(entry);
    }
    // zip.js exposes the archive comment only after the directory has been read.
    // A private backup can contain real project inputs under a system-like name.
    const { projectPaths, bundledFonts, backup, ...saved } = sourceArchiveData(reader.comment);
    if (backup && projectPaths && texFile(saved.main) &&
        (entries.some(({ path }) => path === saved.main) || systemEntries.some(entry => entry.filename === saved.main))) {
      for (const entry of systemEntries) scan(entry);
    }
    const onlyFolder = entries.length && entries[0].path.includes('/') && entries[0].path.split('/')[0] + '/';
    const preservePaths = projectPaths && entries.some(({ path }) => path === saved.main && /\.tex$/i.test(path));
    // A Source ZIP can include build files that were added as project inputs.
    if (preservePaths) {
      const sourceOnly = !entries.some(({ path }) => path === reviewPath);
      for (const member of auxiliaryEntries) retain(member);
      if (sourceOnly || backup) for (const member of sourceInputs) retain(member);
      // A private backup contains project files, never a compiler output directory.
      if (backup) for (const member of backupInputs) retain(member);
    }
    const pins = restorePublicFonts && preservePaths
      ? bundledFontMembers(bundledFonts, entries) : new Map();
    const fontBytes = [...pins.values()].reduce((total, asset) => total + asset.size, 0);
    checkBudget(fontBytes, reviewBytes);
    const inWrapper = path => path.startsWith(onlyFolder);
    const prefix = !preservePaths && onlyFolder && entries.every(({ path }) => inWrapper(path)) &&
      directories.every(path => path + '/' === onlyFolder || inWrapper(path)) ? onlyFolder : '';
    const folders = [...new Set(directories.filter((path) => !prefix || path.startsWith(prefix))
      .map((path) => path.slice(prefix.length)))];
    const files = Object.create(null);
    let review;
    let consumed = 0;
    let ownedBytes = 0;
    const publicFontAssets = [];
    function validateMemberPaths() {
      const names = Object.create(null);
      for (const { path } of entries) {
        const name = projectPath(path.slice(prefix.length));
        if (Object.hasOwn(names, name)) {
          if (name === reviewPath) throw new Error('The archive contains duplicate review metadata.');
          throw new Error('Duplicate archive member: ' + name);
        }
        names[name] = '';
      }
      delete names[reviewPath];
      validateFiles(names, folders, pins);
    }
    async function readMember({ entry, path, limit }, onBytes) {
      const name = projectPath(path.slice(prefix.length));
      const pin = pins.get(name);
      const reviewMember = separateReview && path === reviewPath;
      const remaining = reviewMember ? reviewBytes : Math.min(limit, maxExpandedBytes - ownedBytes);
      const data = await readEntry(entry, pin?.size ?? remaining,
        onBytes && ((value) => onBytes(value + consumed)));
      consumed += data.length;
      if (pin) {
        if (!await matchesPublicFontAsset(data, pin)) {
          throw Object.assign(new Error('The bundled template fonts could not be verified.'), { code: 'project-archive-font-integrity' });
        }
        publicFontAssets.push({ path: name, asset: pin, bytes: data });
        return;
      }
      if (!reviewMember) ownedBytes += data.length;
      if (name === reviewPath) {
        review = data;
        return;
      }
      files[name] = decode(name, data);
    }
    validateMemberPaths();
    const extract = archiveMeter(onProgress, 'extract', expanded);
    for (const item of entries) await readMember(item, extract);
    extract?.(consumed, true);
    const { localBackup, ...metadata } = review ? reviewData(review) : saved;
    if (prefix && metadata.main?.startsWith(prefix) &&
      (!review || typeof files[metadata.main] !== 'string') && typeof files[metadata.main.slice(prefix.length)] === 'string') {
      metadata.main = metadata.main.slice(prefix.length);
    }
    // Review ZIP metadata also identifies the project that supplied its attached inputs.
    const reviewProject = review && metadata.comments && metadata.engine && validReviewMain({ ...metadata, files });
    if (reviewBytes && !reviewProject) checkBudget(fontBytes, 0);
    if (!preservePaths && reviewProject) {
      const first = entries.length;
      const previous = expanded;
      const extracted = consumed;
      const attachedInputs = localBackup ? [...auxiliaryEntries, ...sourceInputs, ...backupInputs] : auxiliaryEntries;
      for (const member of attachedInputs) if (member.path.startsWith(prefix)) retain(member);
      checkBudget(0, reviewBytes);
      if (entries.length > first) {
        validateMemberPaths();
        const attachments = archiveMeter(onProgress, 'extract-attachments', expanded - previous);
        for (const item of entries.slice(first)) await readMember(item, attachments && ((value) => attachments(value - extracted)));
        attachments?.(consumed - extracted, true);
      }
    }
    onProgress?.({ phase: 'verify' });
    validateFiles(files, folders);
    if (Object.hasOwn(metadata, 'manuscriptEvidence')) {
      try {
        const { readReviewEvidence } = await import('./review-evidence-archive.js');
        metadata.manuscriptEvidence = readReviewEvidence(metadata.manuscriptEvidence);
      } catch {
        delete metadata.manuscriptEvidence;
        metadata.reviewEvidenceUnavailable = true;
      }
    }
    const choice = importedMainChoice(files, metadata.main);
    const main = choice.main || mainFile(files);
    if (!main) {
      const paths = Object.keys(files);
      const suggestion = paths.some(path => /\.(?:jpe?g|png|webp|avif)$/i.test(path)) ? 'images' :
        paths.some(path => /\.pdf$/i.test(path)) ? 'pdf' : 'directory';
      throw Object.assign(new Error('No .tex document was found in the ZIP.'), { code: 'zip-no-source', suggestion });
    }
    const suggestJapanese = hasAlternateNames && entries.some(({ entry, alternate }) =>
      alternate && !entry.filenameUTF8 && /[\u2500-\u259f]/u.test(entry.filename) &&
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2}/u.test(alternate));
    const alternateFilenameEncoding = suggestJapanese ? japaneseFilenameEncoding : undefined;
    let restoredFont;
    let bundledFontsInline = false;
    if (publicFontAssets.length) {
      try {
        await onPublicFontAssets?.(publicFontAssets);
        restoredFont = bundledFonts.reference;
      } catch (error) {
        const notes = reviewProject ? reviewBytes : 0;
        if (error?.code !== 'public-font-cache' || file.size - notes > archiveByteLimit || consumed - notes > maxExpandedBytes ||
            Object.keys(files).length + publicFontAssets.length > projectFileLimit) throw error;
        // Smaller archives can still open with the fonts as ordinary project files.
        for (const { path, bytes } of publicFontAssets) files[path] = decode(path, bytes);
        validateFiles(files, folders);
        bundledFontsInline = true;
      }
    }
    return { ...metadata, files, main, ...(restoredFont && { publicFont: restoredFont }),
      ...(bundledFontsInline && { bundledFontsInline }),
      ...(folders.length && { folders }), engine: choice.reason === 'saved' ? metadata.engine : undefined,
      title: metadata.title || file.name.replace(/\.zip$/i, '').slice(0, 120), ...(includeChoice && { choice }),
      ...(alternateFilenameEncoding && { alternateFilenameEncoding }) };
  } catch (error) {
    if (!count && file.size > envelope) throw new Error('The project archive exceeds 97 MiB.');
    if (hasAlternateNames && archiveNameError.test(error.message)) error.alternateFilenameEncoding = japaneseFilenameEncoding;
    throw error;
  } finally { await reader.close(); }
}

export function sourceZipExcludesWorkbooks(files) {
  return Object.keys(files).some(name => workbook.test(name));
}

function archiveEntries(files, includeWorkbooks = false) {
  return Object.entries(files).filter(([name]) => name !== reviewPath && (includeWorkbooks || !workbook.test(name)));
}

export function submissionPlan(project, build, fromSources = false) {
  if (!project.main || !sameTypesetting(build?.project, project) || fromSources && !build.bibliographyCanRebuild) return null;
  const files = Object.fromEntries(archiveEntries(project.files));
  const path = bibliographyFile(project.main);
  const supplied = Object.keys(files).find((name) => name.toLowerCase() === path.toLowerCase());
  const includeGenerated = Boolean(build.bibliography && !fromSources);
  if (supplied && (fromSources || includeGenerated || usesSiglum(project.engine) && project.regenerateBibliography)) {
    delete files[supplied];
  }
  if (includeGenerated) files[path] = typeof build.bibliography === 'string'
    ? new TextEncoder().encode(build.bibliography) : build.bibliography;
  const contents = files[path];
  const header = typeof contents === 'string' ? contents.slice(0, 512) : contents && new TextDecoder().decode(contents.subarray(0, 512));
  const format = header?.match(/^% \$ biblatex bbl format version ([\d.]+) \$/m)?.[1];
  return {
    files,
    path,
    format,
    kind: includeGenerated ? 'generated' : contents !== undefined ? 'supplied' : 'sources',
    replacesSupplied: includeGenerated && Boolean(supplied),
    needsRecovery: !fromSources && Boolean(build.bibliographyRecovery),
  };
}

export function exportSubmissionZip(project, plan, onProgress, signal) {
  const regenerateBibliography = plan.kind !== 'generated' && project.regenerateBibliography === true;
  return exportProject({ ...project, files: plan.files, regenerateBibliography }, null, null, { onProgress, signal });
}

async function writeLocalZip(entries, comment, onProgress, signal) {
  signal?.throwIfAborted();
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  const sizes = onProgress && entries.map(([, content]) => content === null ? 0 : fileSize(content));
  const pack = archiveMeter(onProgress, 'pack', sizes?.reduce((sum, size) => sum + size, 0));
  let complete = 0;
  for (let index = 0; index < entries.length; index++) {
    signal?.throwIfAborted();
    const [name, content] = entries[index];
    if (content === null) await writer.add(name, undefined, { directory: true, signal });
    else await writer.add(name, typeof content === 'string' ? new TextReader(content) : new Uint8ArrayReader(content),
      { signal, ...(pack && { onprogress: (bytes) => pack(complete + bytes) }) });
    if (pack) {
      complete += sizes[index];
      pack(complete);
    }
  }
  pack?.(complete, true);
  signal?.throwIfAborted();
  onProgress?.({ phase: 'finalize' });
  signal?.throwIfAborted();
  const zip = await writer.close(comment);
  signal?.throwIfAborted();
  return zip;
}

export function exportIndexArchive(files, onProgress, signal) {
  return writeLocalZip(Object.entries(files).map(([name, content]) => [projectPath(name), content]), undefined, onProgress, signal);
}

export function exportReviewRecordArchive(title, receipts, onProgress) {
  const ids = new Set();
  const entries = [];
  const records = receipts.map(({ id, name, time, status, text }) => {
    if (!validLocalId(id) || ids.has(id)) throw new Error('The review archive contains an invalid record identifier.');
    ids.add(id);
    const file = 'records/' + id + '.txt';
    entries.push([file, text]);
    return { id, name, appliedAt: new Date(time).toISOString(), status, file };
  });
  const index = JSON.stringify({ version: 1, project: title, records }, null, 2) + '\n';
  return writeLocalZip([['index.json', index], ...entries], undefined, onProgress);
}

// A separately labelled rescue download must work without network or account access.
// Keep local binaries and review notes. Never serialize references as file contents.
export function exportLocalDraft(project, comments, options) {
  const files = { ...project.files };
  for (const { path } of privateProjectAssets(project)) delete files[path];
  return exportProject({ ...project, files, publicFont: undefined }, comments, null, { ...options, backup: true });
}

export async function exportProject(data, comments = null, exchange = null, { manuscriptEvidence, onProgress,
  recoveryFontOrigin, signal, publicFontRequest, backup = false } = {}) {
  if (privateProjectAssets(data).length) throw new Error('Open the online project to include its private attachments in the ZIP.');
  const recovery = recoveryFontOrigin !== undefined;
  if (recovery) requireRecoveryFontArchiveCapacity(data);
  const original = data;
  const fontProgress = onProgress && (detail => onProgress({ phase: 'font-assets', ...detail }));
  data = recovery ? await materializeRecoveryPublicFont(data, { workbenchOrigin: recoveryFontOrigin, signal,
    request: publicFontRequest, onProgress: fontProgress })
    : await materializePublicFont(data, { includeLicense: true, signal, onProgress: fontProgress });
  // A plain review download carries the same pinned fonts as a source ZIP.
  // Fingerprinted exchanges keep their complete, materialized file set.
  const managedFonts = exchange ? new Map() : exportedFontMembers(original, data.files);
  validateFiles(data.files, data.folders, managedFonts);
  if (manuscriptEvidence && !comments) throw new Error('Include manuscript evidence through the review ZIP.');
  const checkedEvidence = manuscriptEvidence &&
    (await import('./review-evidence-archive.js')).readReviewEvidence(manuscriptEvidence);
  const entries = (recovery ? Object.entries(data.files) : archiveEntries(data.files, backup || Boolean(comments)))
    .sort(([a], [b]) => a.localeCompare(b));
  const mainSource = data.files[data.main];
  const engine = engines.includes(data.engine) ? data.engine : typeof mainSource === 'string' ? engineFor(mainSource) : undefined;
  const metadata = comments ? JSON.stringify({
    version: 1, title: data.title, main: data.main, engine,
    ...(backup && !exchange && { localBackup: true }),
    ...(data.regenerateBibliography && { regenerateBibliography: true }), comments,
    ...(exchange && { exchange }),
    ...(checkedEvidence && { manuscriptEvidence: checkedEvidence }),
  }, null, 2) : '';
  const reviewBytes = fileSize(metadata);
  if (reviewBytes > textByteLimit) {
    throw new Error('The project and its review notes exceed the archive limit.');
  }
  if (metadata) entries.push([reviewPath, metadata]);
  let comment;
  if ((!metadata || managedFonts.size || backup) && typeof mainSource === 'string' && /\.tex$/i.test(data.main)) {
    // A ZIP comment carries the selected settings without adding a source member.
    const regenerateBibliography = data.regenerateBibliography === true;
    const keepBibliographyChoice = backup || engine === 'lualatex' || (regenerateBibliography && importedBibliography({ ...data, engine }));
    comment = new TextEncoder().encode(projectCommentPrefix + JSON.stringify({
      version: 1, main: data.main, engine, projectPaths: true,
      ...(backup && { backup: true }),
      ...(managedFonts.size && { bundledFonts: { reference: data.publicFont, paths: [...managedFonts.keys()] } }),
      ...(keepBibliographyChoice && { regenerateBibliography }),
    }));
  }
  for (const path of data.folders ?? []) entries.push([path + '/', null]);
  const zip = await writeLocalZip(entries, comment, onProgress, signal);
  const fontBytes = [...managedFonts.values()].reduce((total, asset) => total + asset.size, 0);
  if (zip.size > archiveByteLimit + fontBytes + reviewBytes) throw new Error('The project archive exceeds 97 MiB.');
  if (checkedEvidence) {
    const reopened = await openProjectArchive(new File([zip], 'review.zip'), {
      restorePublicFonts: managedFonts.size > 0,
      onProgress: onProgress && ((progress) => onProgress({ ...progress, phase: 'readback-' + progress.phase })),
    });
    if (JSON.stringify(reopened.manuscriptEvidence) !== JSON.stringify(checkedEvidence)) {
      throw new Error('The manuscript evidence could not be verified in the review ZIP.');
    }
  }
  return zip;
}

function portableReviewProject(project, comments) {
  const files = Object.fromEntries(archiveEntries(project.files, true)
    .filter(([path]) => !systemFiles.test(path) && !generated.test(path))
    .map(([path, content]) => [path, typeof content === 'string' ? content.replace(/\r\n?/g, '\n') : content]));
  const data = { ...reviewSettings(project), files, comments: portableReviews(comments) };
  if (!validReviewMain(data)) throw new Error('Choose a main .tex file before sending the review ZIP.');
  return data;
}

async function prepareReviewRequest(project, comments, { onProgress, signal } = {}) {
  signal?.throwIfAborted();
  const base = portableReviewProject(project, comments);
  const prepared = await materializePublicFont(base, { includeLicense: true, signal,
    onProgress: onProgress && (detail => onProgress({ phase: 'font-assets', ...detail })) });
  onProgress?.({ phase: 'prepare' });
  signal?.throwIfAborted();
  const exchange = { version: 1, kind: 'request', id: newId(), time: Date.now(), fingerprint: await reviewFingerprint(prepared) };
  signal?.throwIfAborted();
  return { base: { ...base, id: exchange.id, time: exchange.time, exchange }, prepared };
}

export async function reviewRequestSnapshot(project, comments) {
  return (await prepareReviewRequest(project, comments)).base;
}

export async function makeReviewRequest(project, comments, { onProgress, signal } = {}) {
  const { base, prepared } = await prepareReviewRequest(project, comments, { onProgress, signal });
  return { zip: await exportProject(prepared, base.comments, base.exchange, { onProgress, signal }), base };
}

export function reviewResponseSnapshot(project, comments, request, reviewer) {
  const exchange = reviewExchange({ ...request, kind: 'response', reviewer });
  if (request?.kind !== 'request' || !exchange) throw new Error('This project has no original review request.');
  return { ...portableReviewProject(project, comments), exchange };
}

export async function makeReviewResponse(project, comments, request, reviewer, { onProgress, signal } = {}) {
  signal?.throwIfAborted();
  const reviewed = reviewResponseSnapshot(project, comments, request, reviewer);
  return exportProject(reviewed, reviewed.comments, reviewed.exchange, { onProgress, signal });
}

export function matchingReview(base, reviewed) {
  const left = base?.exchange;
  const right = reviewed?.exchange;
  return left?.kind === 'request' && !!right && left.id === right.id && left.fingerprint === right.fingerprint;
}

export async function verifiedReviewReturn(base, reviewed) {
  if (!matchingReview(base, reviewed)) return null;
  const current = { ...reviewSettings(base), files: base.files, comments: portableReviews(base.comments) };
  const portable = await materializePublicFont(current, { includeLicense: true });
  if (await reviewFingerprint(portable) !== base.exchange.fingerprint) return null;
  if (base.publicFont === undefined) return reviewed;
  const files = { ...reviewed.files };
  for (const [path, value] of Object.entries(portable.files)) {
    // Omit only the unmodified assets we synthesized for this verified review ZIP.
    if (!Object.hasOwn(base.files, path) && equalFile(value, files[path])) delete files[path];
  }
  return { ...reviewed, publicFont: base.publicFont, files };
}

export async function verifyReviewBase(base, reviewed) {
  return Boolean(await verifiedReviewReturn(base, reviewed));
}

async function readLocalFiles(input, signal, onProgress, decode = decodeProjectFile) {
  const additions = Object.create(null);
  let count = 0;
  let total = 0;
  for await (const { path: name, file } of input) {
    signal?.throwIfAborted();
    if (++count > projectFileLimit) throw new Error('Choose at most 384 files.');
    const path = projectPath(name);
    if (Object.hasOwn(additions, path) || path === reviewPath) throw new Error('Cannot import duplicate or reserved path: ' + path);
    const completed = total;
    total += file.size;
    if (file.size > (textFile(path) ? textByteLimit : fileByteLimit) || total > projectByteLimit) throw new Error('Project file is too large: ' + path);
    const progress = onProgress && ((read) => onProgress({ path, count, read: completed + read }));
    let bytes;
    try { bytes = await readBlobBytes(file, progress, signal); }
    catch (error) {
      if (!onProgress || signal?.aborted) throw error;
      throw Object.assign(new Error('Could not read this file', { cause: error }), { code: 'project-file-read', path });
    }
    additions[path] = decode(path, new Uint8Array(bytes));
  }
  signal?.throwIfAborted();
  return additions;
}

export function localFilePath(file, directory = '') {
  const name = file.webkitRelativePath || file.name;
  return directory ? directory + '/' + name : name;
}

export async function localFiles(input, { directory, signal, onProgress } = {}) {
  if (input.length > projectFileLimit) throw new Error('Choose at most 384 files.');
  return readLocalFiles(Array.from(input, (file) => ({ path: localFilePath(file, directory), file })), signal, onProgress);
}

function folderExclusion(path, directory = false) {
  const tool = folderTools.exec(path);
  if (tool) return path.slice(0, tool.index + tool[0].length);
  if (systemFiles.test(path) || !directory && (generated.test(path) || path === reviewPath)) return path;
  return null;
}

function oneFolderError() {
  return Object.assign(new Error('Choose one project folder at a time.'), { code: 'one-project-folder' });
}

function* pickedFolder(files, prefix) {
  for (const file of files) {
    if (!file.webkitRelativePath?.startsWith(prefix)) throw oneFolderError();
    yield { path: file.webkitRelativePath.slice(prefix.length), file };
  }
}

async function* droppedFolder(directory, prefix, signal) {
  const reader = directory.createReader();
  while (true) {
    signal?.throwIfAborted();
    const entries = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!entries.length) return;
    for (const entry of entries) {
      signal?.throwIfAborted();
      const path = prefix + entry.name;
      const excluded = folderExclusion(path, entry.isDirectory);
      if (excluded) yield { path };
      else if (entry.isDirectory) yield* droppedFolder(entry, projectPath(path) + '/', signal);
      else if (entry.isFile) yield { path, entry };
    }
  }
}

async function* linkedFolder(directory, prefix, signal) {
  for await (const handle of directory.values()) {
    signal?.throwIfAborted();
    const path = prefix + handle.name;
    if (folderExclusion(path, handle.kind === 'directory')) yield { path };
    else if (handle.kind === 'directory') yield* linkedFolder(handle, projectPath(path) + '/', signal);
    else if (handle.kind === 'file') yield { path, handle };
  }
}

async function* folderFiles(items, excluded, signal) {
  for await (const { path, file, entry, handle } of items) {
    signal?.throwIfAborted();
    const skip = folderExclusion(path);
    if (skip) excluded.add(skip);
    else yield { path, file: file ?? await (handle ? handle.getFile() : new Promise((resolve, reject) => entry.file(resolve, reject))) };
  }
}

export function projectFolderDrop(transfer) {
  const items = Array.from(transfer.items || []).filter((item) => item.kind === 'file');
  const entry = items.map((item) => item.webkitGetAsEntry?.()).find((item) => item?.isDirectory);
  return entry ? { entry, mixed: items.length > 1 } : null;
}

export async function openProjectFolder({ files: selected, entry, handle, mixed }, signal, { bibtexEncoding } = {}) {
  if (mixed) throw oneFolderError();
  const relative = selected?.[0]?.webkitRelativePath || '';
  const title = handle?.name || entry?.name || relative.slice(0, Math.max(0, relative.indexOf('/')));
  if (!title) throw new Error('Choose a folder that contains a LaTeX project.');
  const items = handle ? linkedFolder(handle, '', signal) : entry ? droppedFolder(entry, '', signal) : pickedFolder(selected, title + '/');
  const excluded = new Set();
  const files = await readLocalFiles(folderFiles(items, excluded, signal), signal, undefined, projectPackageDecoder(bibtexEncoding));
  validateFiles(files);
  const choice = importedMainChoice(files);
  const { paths, documents } = choice;
  const main = choice.main || documents.find((path) => path.toLowerCase() === 'main.tex') || documents[0] || paths[0];
  return { title: title.slice(0, 120), files, main, paths, documents, choice, excluded: excluded.size };
}
