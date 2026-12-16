import { openQpdf } from './qpdf-engine.js';
import { mayHaveHybridIndex, prepareHybridWorkingCopy } from './hybrid-working-copy.js';
import { loadRewritablePdf } from './rewritable-pdf.js';
import { permissionBits, protectionArgs, protectionIssue, protectionLimit } from './protection.js';

const pdfMime = 'application/pdf';
const input = '/files/source.pdf';
const original = '/files/original.pdf';
const output = '/protected.pdf';
const indexedInput = '/indexed-source.pdf';
const audit = '/audit.json';

class ProtectionError extends Error {}
const reject = (reason) => { throw new ProtectionError(reason); };

function checkSize(file, reference) {
  if (!file?.size || file.size > protectionLimit || reference?.size > protectionLimit) reject('size');
}

async function checkPlain(bytes) {
  const checked = await loadRewritablePdf(bytes);
  if (checked.status === 'signed') reject('signed');
  if (checked.status !== 'ready') reject('unsupported');
  const pages = checked.pdf.getPageCount();
  if (pages < 1) reject('unsupported');
  return pages;
}

async function inspect({ file, reference, encrypted }) {
  checkSize(file, reference);
  if (encrypted) return { encrypted: true };
  if (reference) await checkPlain(await reference.arrayBuffer());
  return { pages: await checkPlain(await file.arrayBuffer()), encrypted: false };
}

async function withEngine(engine, file, reference, operation) {
  let qpdf;
  try {
    qpdf = await openQpdf(engine);
  } catch { reject('engine'); }
  const fs = qpdf.FS;
  fs.mkdir('/files');
  const blobs = [{ name: 'source.pdf', data: file }];
  if (reference) blobs.push({ name: 'original.pdf', data: reference });
  fs.mount(qpdf.WORKERFS, { blobs }, '/files');
  try { return await operation(qpdf, fs); }
  finally { fs.unmount('/files'); }
}

function securityAudit(qpdf, fs, path, password, includePages = false) {
  try {
    const result = qpdf.callMain([path, '--password=' + password, '--suppress-password-recovery', '--json', '--json-key=encrypt',
      ...(includePages ? ['--json-key=pages'] : []), audit]);
    if (result !== 0) return null;
    const { encrypt, pages } = JSON.parse(fs.readFile(audit, { encoding: 'utf8' }));
    const { encrypted, userpasswordmatched, ownerpasswordmatched, parameters, capabilities } = encrypt;
    return { encrypted, userpasswordmatched, ownerpasswordmatched, parameters, capabilities, pages: pages?.length };
  } finally {
    // Authentication failures can return before the temporary JSON file is opened.
    try { fs.unlink(audit); } catch { /* No audit file. */ }
  }
}

async function authorizedPlain(qpdf, fs, path, password, clear, security, prepareIndex = false) {
  if (!security) reject('incorrect');
  if (security.encrypted) {
    if (!security.ownerpasswordmatched) reject('owner');
    if (qpdf.callMain([path, '--password=' + password, '--suppress-password-recovery', '--decrypt', '--stream-data=preserve', clear]) !== 0) reject('unsupported');
  } else clear = path;
  const bytes = fs.readFile(clear);
  const pages = await checkPlain(bytes);
  return { path: prepareIndex ? await indexedPlain(qpdf, fs, clear, bytes, pages) : clear, pages };
}

async function indexedPlain(qpdf, fs, path, bytes, pages) {
  if (!mayHaveHybridIndex(bytes)) return path;
  const view = await prepareHybridWorkingCopy(bytes);
  if (!view) return path;
  if (await checkPlain(view) !== pages) reject('verification');
  fs.writeFile(indexedInput, view, { canOwn: true });
  if (qpdf.withDiagnostics([indexedInput, '--suppress-recovery', '--check']).status !== 0) reject('unsupported');
  return indexedInput;
}

function verifyEncryption(qpdf, fs, settings, openPassword, pageCount) {
  const security = securityAudit(qpdf, fs, output, openPassword, true);
  const owner = securityAudit(qpdf, fs, output, settings.ownerPassword);
  if (!security || !owner) reject('verification');
  const { bits, R, streammethod, stringmethod, filemethod } = security.parameters ?? {};
  if (!security.encrypted || !security.userpasswordmatched || security.ownerpasswordmatched || !owner.ownerpasswordmatched || owner.userpasswordmatched ||
      bits !== 256 || R !== 6 || [streammethod, stringmethod, filemethod].some((method) => method !== 'AESv3') ||
      security.pages !== pageCount || settings.requireOpening && securityAudit(qpdf, fs, output, '') ||
      Object.entries(permissionBits(settings)).some(([key, expected]) => expected !== security.capabilities?.[key])) reject('verification');
}

async function save({ file, reference, engine, settings }, progress) {
  checkSize(file, reference);
  const issue = protectionIssue(settings);
  if (issue) reject(issue);
  return withEngine(engine, file, reference, async (qpdf, fs) => {
    const source = reference ? original : input;
    const expected = settings.action !== 'add';
    const priorSecurity = securityAudit(qpdf, fs, source, settings.currentPassword);
    if (!priorSecurity) reject(expected ? 'incorrect' : 'source');
    if (priorSecurity.encrypted !== expected) reject('source');
    progress('source');
    if (reference) {
      const prior = await authorizedPlain(qpdf, fs, original, settings.currentPassword, '/original-clear.pdf', priorSecurity);
      if (prior.path !== original) fs.unlink(prior.path);
    }
    const security = reference ? securityAudit(qpdf, fs, input, settings.currentPassword) : priorSecurity;
    const plain = await authorizedPlain(qpdf, fs, input, settings.currentPassword, '/clear.pdf', security, settings.action === 'add');
    if (settings.action === 'remove') {
      return { blob: new Blob([fs.readFile(plain.path)], { type: pdfMime }), pages: plain.pages };
    }
    progress('write');
    const openPassword = settings.requireOpening ? settings.openPassword : '';
    const status = qpdf.callMain([plain.path, '--stream-data=preserve', '--object-streams=preserve',
      ...protectionArgs({ ...settings, openPassword }), output]);
    if (status !== 0) reject('write');
    progress('verify');
    verifyEncryption(qpdf, fs, settings, openPassword, plain.pages);
    return { blob: new Blob([fs.readFile(output)], { type: pdfMime }), pages: plain.pages };
  });
}

self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    const value = action === 'inspect' ? await inspect(payload) : action === 'save' ?
      await save(payload, (phase) => self.postMessage({ id, progress: phase })) : reject('request');
    self.postMessage({ id, value });
  } catch (error) {
    // CLI diagnostics and parser errors can contain the input. Keep them inside this job.
    self.postMessage({ id, error: { name: 'OperationError', message: error instanceof ProtectionError ? error.message : 'unsupported' } });
  }
};
