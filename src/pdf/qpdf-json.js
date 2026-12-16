const sourcePath = '/source.pdf';
const outputPath = '/edited.pdf';
const scanPath = '/objects.json';
const patchPath = '/edits.json';
const normalizedPath = '/normalized.pdf';
const refFormat = /^(\d+) (\d+) R$/;
const excessObjects = /^WARNING: \/source\.pdf: reported number of objects \((\d+)\) is not one plus the highest object number \((\d+)\)\r?\n[^\r\n]+: operation succeeded with warnings(?:; resulting file may have some problems)?\s*$/u;
const invalidXrefHeader = /^[^\r\n]+: \/source\.pdf \(xref stream, offset (\d+)\): expected n n obj\r?\n?$/u;

export class QpdfObjectCountWarning extends Error {}

export class QpdfCrossReferenceOffsetError extends Error {
  constructor(offset) {
    super('The PDF structure could not be written safely.');
    this.offset = offset;
  }
}

function excessObjectCount({ status, stderr }) {
  const match = status === 3 && excessObjects.exec(stderr);
  return Boolean(match && Number(match[1]) > Number(match[2]) + 1);
}

export function qpdfObjectKey(ref) {
  if (typeof ref !== 'string' || !refFormat.test(ref)) throw new Error('Invalid PDF object reference.');
  return 'obj:' + ref;
}

export function qpdfObjectEdits(qpdf, bytes, { password, strictRead = false } = {}) {
  const { FS: fs } = qpdf;
  fs.writeFile(sourcePath, new Uint8Array(bytes), { canOwn: true });
  const authentication = password === undefined ? [] : ['--password=' + password, '--suppress-password-recovery'];
  function execute(args, { allowObjectCount = false, readingObjects = false } = {}) {
    const result = qpdf.withDiagnostics([sourcePath, ...authentication, ...args]);
    if (result.status === 0) return;
    if (excessObjectCount(result)) {
      if (allowObjectCount) return;
      throw new QpdfObjectCountWarning('The source cross-reference table declares unused entries.');
    }
    const misplaced = readingObjects && result.status === 2 && invalidXrefHeader.exec(result.stderr);
    if (misplaced) throw new QpdfCrossReferenceOffsetError(Number(misplaced[1]));
    throw new Error('The PDF structure could not be written safely.');
  }
  function takeOutput(path) {
    try { return fs.readFile(path); }
    finally { fs.unlink(path); }
  }
  function objectOptions(refs) {
    return refs.map((ref) => {
      if (ref === 'trailer') return '--json-object=trailer';
      qpdfObjectKey(ref);
      const [, number, generation] = ref.match(refFormat);
      return '--json-object=' + number + ',' + generation;
    });
  }
  function scan(args) {
    execute([...(strictRead ? ['--suppress-recovery'] : []), '--json', ...args, scanPath], { readingObjects: true });
    try { return JSON.parse(fs.readFile(scanPath, { encoding: 'utf8' })); }
    finally { fs.unlink(scanPath); }
  }
  return {
    read(...refs) {
      return scan(['--json-key=qpdf', ...objectOptions(refs)]).qpdf;
    },
    readPageAudit() { return scan(['--json-key=pages', '--json-key=encrypt']); },
    readEncodedStreams(refs) {
      if (!refs.length) throw new Error('Choose the PDF streams to read.');
      return scan(['--json-key=qpdf', ...objectOptions(refs), '--json-stream-data=inline', '--decode-level=none']).qpdf;
    },
    apply(patch, { objectStreams = 'preserve', preserveUnreferenced = false } = {}) {
      fs.writeFile(patchPath, JSON.stringify({ qpdf: [{ jsonversion: 2 }, patch] }));
      const encryption = password === undefined ? [] : ['--copy-encryption=' + sourcePath, '--encryption-file-password=' + password];
      execute(['--update-from-json=' + patchPath, '--stream-data=preserve', '--object-streams=' + objectStreams,
        ...(preserveUnreferenced ? ['--preserve-unreferenced'] : []), ...encryption, outputPath]);
      return takeOutput(outputPath);
    },
    normalize() {
      execute(['--suppress-recovery', '--stream-data=preserve', '--object-streams=disable', normalizedPath], { allowObjectCount: true });
      if (qpdf.callMain([normalizedPath, '--suppress-recovery', '--check']) !== 0) {
        throw new Error('The normalized PDF did not pass the structure check.');
      }
      return takeOutput(normalizedPath);
    },
    passesStrictCheck() {
      return qpdf.withDiagnostics([sourcePath, '--suppress-recovery', '--check']).status === 0;
    },
  };
}
