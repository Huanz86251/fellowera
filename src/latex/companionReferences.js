import { companionAuxiliaryFiles, compiledReferences } from './compiledReferences.js';
import { diagnostics } from './diagnostics.js';
import { engineFor, fileSize, standaloneAuxiliarySources } from './project.js';
import { documentFiles, externalDocumentDeclarations } from './structure.js';
import { externalAuxiliaryPath } from './externalReferenceProof.js';

const referenceLimit = 8 * 1024 * 1024;
const missingHeader = /^Package xr(?:-hyper)? Warning:[ \t]*(?:\r?\n)?[ \t]*No file[ \t]+/.source;
const importedHeader = /^Package xr(?:-hyper)? Info:[ \t]*IMPORTING LABELS FROM[ \t]+/.source;
// TeX wraps log lines at its configured print width, including inside paths.
const reportedPath = /([^\r\n]*?(?:\r?\n(?!Package xr(?:-hyper)? (?:Info|Warning):)[^\r\n]*?){0,12}?\.aux"?)/.source;
const externalReport = new RegExp(
  missingHeader + reportedPath + /[ \t]*\r?\n[ \t]*LABELS NOT IMPORTED\b/.source + '|' +
  importedHeader + reportedPath + /(?=[ \t]*(?:(?:\r?\n[ \t]*)?on input line \d+\.|\r?$))/.source, 'gmi',
);

export function externalReferenceRequests(log, main) {
  const requests = new Map();
  for (const [, missing, imported] of (log || '').matchAll(externalReport)) {
    const name = (missing || imported).replace(/\r?\n/g, '').trim().replace(/^"(.*)"$/, '$1');
    const path = externalAuxiliaryPath(main, name);
    requests.set(path || name, { name, path, missing: Boolean(missing) });
  }
  return [...requests.values()];
}

function declarationLocation(project, request) {
  const positions = externalDocumentDeclarations(project)
    .filter(({ auxiliary, name }) => request.path ? auxiliary === request.path : name === request.name);
  if (positions.length !== 1) return { path: project.main };
  const [{ path, line }] = positions;
  return { path, line };
}

function failedReference(project, request, message, failure, companion) {
  const own = { severity: 'error', message, ...declarationLocation(project, request) };
  const details = failure ? diagnostics(failure, companion) : [];
  return { success: false, error: message, log: [message, failure?.log].filter(Boolean).join('\n\n'),
    companionIssues: [own, ...details] };
}

function companionDocument(project, main) {
  const document = { ...project, main, engine: engineFor(project.files[main]) };
  if (!Object.keys(project.files).some((path) => /\.aux$/i.test(path))) return document;
  const files = { ...project.files };
  // An explicitly attached copy must not seed a rebuild of its own source.
  // External auxiliary inputs with no project source still work natively.
  for (const path of documentFiles(document)) {
    if (/\.tex$/i.test(path)) delete files[path.replace(/\.tex$/i, '.aux')];
  }
  return { ...document, files };
}

const labelIdentity = (auxiliary, name, number, page) => JSON.stringify([auxiliary, name, number, page]);

function companionLabelOrigins(compiled, donor) {
  try {
    const proof = compiledReferences(compiled.referencesAux, compiled.referenceCommand, donor);
    return proof?.complete ? proof.rows : [];
  } catch { return []; }
}

function referenceInventory(outcome, requests, ready, inputs) {
  if (!outcome.success) return outcome;
  const observation = outcome.externalObservation;
  if (!requests.length && !observation?.files.length && observation?.complete !== false) return outcome;
  const observedFiles = new Set(observation?.files);
  const complete = Boolean(observation?.complete && requests.every(({ path }) => path && observedFiles.has(path)));
  const origins = new Map(), documents = new Map();
  for (const [document, { auxiliary, labels }] of ready) {
    for (const path of auxiliary.keys()) {
      if (!Object.hasOwn(inputs, path)) continue;
      documents.set(path, documents.has(path) ? null : document);
    }
    for (const row of labels) {
      if (!Object.hasOwn(inputs, row.auxiliary)) continue;
      const id = labelIdentity(row.auxiliary, row.name, row.number, row.page);
      origins.set(id, origins.has(id) ? null : row);
    }
  }
  const rows = (observation?.labels || []).map((label) => {
    const { auxiliary, sourceName, number, page } = label;
    const source = origins.get(labelIdentity(auxiliary, sourceName, number, page));
    return { ...label, document: documents.get(auxiliary) || null, path: source?.path || null,
      line: source?.line ?? null, counter: source?.counter || '', title: source?.title || label.title,
      auxiliaryLine: source?.auxiliaryLine ?? null };
  });
  return { ...outcome, externalReferences: { complete, rows } };
}

export async function compileCompanionReferences(project, compile, signal) {
  // Keep generated inputs within the immutable source snapshot of this build.
  // The engine's log identifies actual native reads, including expanded macros.
  const ready = new Map(), active = new Set();
  let roots;
  async function build(document, companion = false) {
    const { main } = document;
    active.add(main);
    const inputs = Object.create(null);
    let bytes = 0;
    try {
      for (;;) {
        signal?.throwIfAborted();
        const outcome = await compile(document, inputs, companion);
        signal?.throwIfAborted();
        const requests = externalReferenceRequests(outcome.log, main);
        if (!requests.length) return referenceInventory(outcome, requests, ready, inputs);
        roots ??= standaloneAuxiliarySources(project.files);
        let changed = false;
        for (const request of requests) {
          if (!request.path || Object.hasOwn(inputs, request.path)) continue;
          const target = roots.get(request.path);
          if (!target) continue;
          if (active.has(target)) {
            const paths = [...active];
            const chain = paths.slice(paths.indexOf(target)).concat(target).join(' → ');
            return failedReference(document, request, 'Circular external document references · ' + chain);
          }
          let entry = ready.get(target);
          if (!entry) {
            const donor = companionDocument(project, target);
            const compiled = await build(donor, true);
            if (!compiled.success) {
              return failedReference(document, request, 'Could not compile the companion document ' + target + '.', compiled, donor);
            }
            const auxiliary = companionAuxiliaryFiles(compiled.referencesAux, request.path);
            if (!auxiliary) {
              return failedReference(document, request, target + ' did not produce all of its reference files. Check its auxiliary output and included chapters.');
            }
            entry = { auxiliary, labels: companionLabelOrigins(compiled, donor) };
            ready.set(target, entry);
          }
          for (const [path, text] of entry.auxiliary) {
            if (Object.hasOwn(inputs, path)) {
              if (inputs[path] !== text) return failedReference(document, request, 'Companion documents write different reference data to ' + path + '. Give their auxiliary files distinct paths.');
              continue;
            }
            bytes += fileSize(text);
            if (bytes > referenceLimit) return failedReference(document, request, 'The companion reference files exceed 8 MiB.');
            inputs[path] = text;
          }
          changed = true;
        }
        if (changed) continue;
        const missing = requests.find((request) => request.missing);
        if (!missing) return referenceInventory(outcome, requests, ready, inputs);
        const message = missing.path
          ? 'Could not read ' + missing.name + '. Check that the referenced document is a complete .tex source inside this project.'
          : 'The external reference ' + missing.name + ' must point inside this project.';
        return failedReference(document, missing, message, outcome.success ? null : outcome, document);
      }
    } finally {
      active.delete(main);
    }
  }
  return build(project);
}
