import { remoteSigner, sign } from '@embedpdf/core-signature';
import { PDFDocument, adjustDimsForRotation, rgb, rotateInPlace } from 'pdf-lib';
import { createWorkerClient } from '../data/client.js';
import { startPdf } from './engine.js';
import { cancellable, uprightRotation } from './edit/session.js';
import { normalizePdfText, pdfFontForText, wrapPdfText } from './pdf-text-layout.js';
import { appendCertificateField, prepareUnsignedSigningVersion } from './certificate-field.js';
import { certificateTargets, permittedRevision } from './signed-edits.js';
import { retainsSignedPrefix, signatureLimit } from './signature-ranges.js';
import { verifyPdfSignatures } from './verify-signatures.js';

const cades = 'ETSI.CAdES.detached';

export function openCertificateSigner(signal) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./certificate-signer.worker.js', import.meta.url), { type: 'module' }), 'connection');
  const close = () => {
    signal.removeEventListener('abort', close);
    worker.close();
  };
  signal.addEventListener('abort', close, { once: true });
  return {
    unlock: (file, password) => worker.call('unlock', { file, password }),
    key: (identity) => remoteSigner({ sign: ({ digest, algorithm, subFilter }) => {
      signal.throwIfAborted();
      if (subFilter !== cades) throw new Error('format');
      return worker.call('sign', { identity, digest, algorithm });
    } }),
    close,
  };
}

export const signedPdfName = (name) => name.replace(/(?:\.signed)?\.pdf$/iu, '') + '.signed.pdf';

async function signatureAppearance({ name, time, label, width, height, rotation }, signal) {
  const pdf = await PDFDocument.create();
  // Render at a comfortable logical size and let the field fit this single-page appearance.
  const ratio = width / height;
  const w = Math.min(600, Math.max(220, 66 * ratio));
  const h = Math.max(55, Math.min(130, w / ratio));
  const body = normalizePdfText(name);
  const font = await pdfFontForText(pdf, [body, time, label], signal, undefined, 'certificate signature');
  // The imported signature appearance fits the unrotated widget rectangle.
  const turn = uprightRotation(rotation ?? 0);
  const sheet = adjustDimsForRotation({ width: w, height: h }, turn);
  const page = pdf.addPage([sheet.width, sheet.height]);
  if (turn) page.pushOperators(...rotateInPlace({ ...sheet, rotation: turn }));
  const dark = rgb(.12, .26, .21);
  const x = 12;
  page.drawRectangle({ x: .4, y: .4, width: w - .8, height: h - .8, borderWidth: .8,
    color: rgb(.95, .975, .965), borderColor: rgb(.67, .77, .71) });
  page.drawRectangle({ x: .6, y: .6, width: 3, height: h - 1.2, color: rgb(.2, .48, .34) });
  page.drawText(label, { x, y: h - 15, size: 9, font, color: dark });
  const measure = (line) => font.widthOfTextAtSize(line, 13);
  const lines = wrapPdfText(body, w - 2 * x, measure);
  const maxLines = h >= 69 ? 2 : 1;
  for (const [index, line] of lines.slice(0, maxLines).entries()) {
    let text = line;
    if (index === maxLines - 1 && lines.length > maxLines) {
      const dots = '...';
      while (text.length && measure(text + dots) > w - 2 * x) text = Array.from(text).slice(0, -1).join('');
      text += dots;
    }
    page.drawText(text, { x, y: h - 33 - index * 15, size: 13, font, color: dark });
  }
  page.drawText(time, { x, y: 10, size: 8, font, color: dark });
  const bytes = await pdf.save();
  signal.throwIfAborted();
  return { pdf: bytes };
}

function dimensions(widget) {
  const { rect, rotation = 0 } = widget ?? {};
  if (!rect || widget.hidden || widget.noView || !rect.width || !rect.height) return null;
  return { ...adjustDimsForRotation(rect, rotation ?? 0), rotation };
}

async function signingInput(file) {
  const input = new Uint8Array(await file.arrayBuffer());
  if (input.at(-1) === 10 || input.at(-1) === 13) return input;
  // Keep the next incremental object off the previous revision's %%EOF comment.
  const separated = new Uint8Array(input.length + 1);
  separated.set(input);
  separated[input.length] = 10;
  return separated;
}

async function prepareField(doc, snapshot, target, signal) {
  const form = await cancellable(doc.forms.list(), signal);
  const available = certificateTargets(doc, snapshot, form);
  if (target.kind === 'existing') {
    const matches = available.fields.filter((item) => item.fieldName === target.name && item.ready);
    if (matches.length !== 1) throw new Error('field');
    return { field: matches[0].field, size: dimensions(matches[0].widget) };
  }
  if (!available.create) throw new Error('permissions');
  const { pages } = await cancellable(doc.pages.list(), signal);
  const page = pages[target.page];
  if (!page) throw new Error('field');
  const layout = target.placement;
  const widgets = layout ? [{ ...layout, page: page.ref }] : [];
  const { field } = await cancellable(doc.forms.create({ kind: 'signature', name: 'FellowEraSignature-' + crypto.randomUUID(), widgets }), signal);
  return { field: field.ref, size: layout ? { ...layout.box, rotation: layout.rotation } : null };
}

async function confirmSignature(file, expected, earlierCount, password, signal) {
  const reader = startPdf(file, signal, password);
  try {
    await reader.info;
    const signatures = await reader.signatures();
    const latest = signatures[0];
    if (signatures.length !== earlierCount + 1 || !latest?.coversWholeDocument) throw new Error('verify');
    const [result] = await verifyPdfSignatures({ reader, file, signatures: [latest], anchors: [], signal });
    if (result.integrity !== 'verified' || result.certificate.fingerprint !== expected.fingerprint) throw new Error('verify');
  } finally { await reader.close(); }
}

export async function signCertificateCopy(editor, source, target, identity, options, key, signal) {
  let input = await signingInput(source.file);
  if (!source.password) {
    const allowed = await editor.withDocument(input.slice(), async doc => {
      const snapshot = await cancellable(doc.signatures.list(), signal);
      return !snapshot.signatures.some(item => item.signed) && snapshot.chainValid &&
        doc.security.allows('doc.sign') && doc.security.allows('doc.forms.modify');
    }, signal);
    if (allowed && target.kind === 'new') {
      const name = 'FellowEraSignature-' + crypto.randomUUID();
      const prepared = await appendCertificateField(input, target, name).catch(() => null);
      signal.throwIfAborted();
      if (prepared) {
        input = prepared;
        target = { ...target, kind: 'existing', name };
      }
    } else if (allowed) {
      input = await prepareUnsignedSigningVersion(input).catch(() => input);
      signal.throwIfAborted();
    }
  }
  return editor.withDocument(input, async (doc) => {
    const snapshot = await cancellable(doc.signatures.list(), signal);
    const earlier = snapshot.signatures.filter(({ signed }) => signed);
    if (!snapshot.chainValid || earlier.length >= signatureLimit) throw new Error('permissions');
    if (options.certify && earlier.length) throw new Error('first-signature');
    const { field, size } = await prepareField(doc, snapshot, target, signal);
    const date = new Date();
    const signedAt = date.toISOString();
    const time = signedAt.slice(0, 16).replace('T', ' ') + ' UTC';
    const appearance = options.visible && size ? await signatureAppearance({ ...size, name: identity.subject, time, label: options.label }, signal) : undefined;
    const capacity = Math.max(8192, identity.chainBytes + 4096);
    if (capacity >= 1024 * 1024) throw new Error('identity');
    signal.throwIfAborted();
    const completed = await sign(doc, { field, key, signer: { name: identity.subject, reason: options.reason || undefined, signedAt },
      digest: identity.hash, subFilter: cades, contentsSizeBytes: capacity, appearance,
      certify: options.certify ? { permission: options.certify } : undefined });
    signal.throwIfAborted();
    const bytes = await cancellable(doc.download({ mode: 'incremental' }), signal);
    if (!completed.signature?.signed || bytes.length <= source.file.size || !await retainsSignedPrefix(source.file, bytes, signal)) throw new Error('verify');
    if (earlier.length) {
      const base = snapshot.revisions.at(-1);
      const analysis = await cancellable(doc.signatures.analyze({ since: { revisionIndex: base.index } }), signal);
      if (!permittedRevision(analysis)) throw new Error('permissions');
    }
    const file = new File([bytes], signedPdfName(source.name), { type: 'application/pdf' });
    await confirmSignature(file, identity, earlier.length, source.password, signal);
    return { file, time };
  }, signal);
}
