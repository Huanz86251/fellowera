import { fieldLockFor, levelAllows } from '@embedpdf/engine-core';
import { annotationKey } from '@embedpdf/engine';
import { formCalculationRule } from './edit/form-calculations.js';
import { supportedFormField } from './edit/form-values.js';
import { cancellable, editBytes, startEditor } from './edit/session.js';
import { appendedRevisionPath, matchSignedRevisions, retainsSignedPrefix, signatureLimit } from './signature-ranges.js';
import { verifyPdfSignatures } from './verify-signatures.js';

const lockedSignedEdit = (issue) => ({ issue, editableFields: [], review: false });

export function permittedRevision(analysis) {
  return analysis.mode === 'authoritative' && analysis.current?.complete &&
    (analysis.verdict === 'permitted' || analysis.verdict === 'unchanged');
}

export function certificateTargets(doc, snapshot, form) {
  const { protection, signatures } = snapshot;
  const allowed = snapshot.chainValid && doc.security.allows('doc.sign') &&
    (!protection.judged || levelAllows(protection.judged, 'fill'));
  const fieldsByRef = new Map(form.fields.map((field) => [field.ref.objectNumber, field]));
  const widgetByRef = new Map(form.widgets.map((widget) => [annotationKey(widget.ref), widget]));
  const fields = signatures.filter(({ signed }) => !signed).map((signature) => ({
    ...signature,
    widget: signature.widget?.ref ? widgetByRef.get(annotationKey(signature.widget.ref)) : null,
    ready: allowed && Boolean(fieldsByRef.get(signature.field.objectNumber)) &&
      !fieldsByRef.get(signature.field.objectNumber).readOnly && !fieldLockFor(protection, signature.fieldName),
  }));
  return { fields, create: allowed && doc.security.allows('doc.forms.modify'), hasSigned: signatures.some(({ signed }) => signed) };
}

export async function getCertificateTargets(doc, signal) {
  const snapshot = await cancellable(doc.signatures.list(), signal);
  const form = await cancellable(doc.forms.list(), signal);
  return certificateTargets(doc, snapshot, form);
}

export async function signedEditPolicy(source, signatures, signal) {
  if (!globalThis.crypto?.subtle || source.file.size > editBytes || !signatures.length || signatures.length > signatureLimit) {
    return lockedSignedEdit('unsupported');
  }
  const verified = await verifyPdfSignatures({ reader: source.pdf, file: source.file, signatures, anchors: [], signal });
  if (verified.some(({ integrity }) => integrity === 'invalid')) return lockedSignedEdit('integrity');
  if (verified.some(({ integrity }) => integrity !== 'verified')) return lockedSignedEdit('unsupported');
  const editor = await startEditor(source.file, { password: source.password, signal });
  try {
    const doc = editor.document;
    const snapshot = await cancellable(doc.signatures.list(), signal);
    if (!snapshot.revisions.length || snapshot.signatures.filter(({ signed }) => signed).length !== verified.length ||
        matchSignedRevisions(snapshot, verified).size !== verified.length) {
      return lockedSignedEdit('unsupported');
    }
    const { protection } = snapshot;
    const base = snapshot.revisions.at(-1);
    for (const signature of snapshot.signatures) {
      if (!signature.signed || signature.revisionIndex === base.index ||
          !(signature.catalogCertification || signature.fieldMdp || signature.lock)) continue;
      const analysis = await cancellable(doc.signatures.analyze({ since: { signatureIndex: signature.index } }), signal);
      if (!permittedRevision(analysis)) return lockedSignedEdit('existing-changes');
    }
    const level = protection.judged;
    if (!level || !levelAllows(level, 'fill')) return lockedSignedEdit('no-changes');
    const form = await cancellable(doc.forms.list(), signal);
    const sign = certificateTargets(doc, snapshot, form);
    const unlockedFields = form.fields.filter((field) => supportedFormField(field) && !fieldLockFor(protection, field.name));
    const editableFields = unlockedFields.filter((field) => !field.readOnly).map(({ ref }) => ref.objectNumber);
    const calculatedFields = unlockedFields.filter(formCalculationRule).map(({ ref }) => ref.objectNumber);
    return { base, editableFields, calculatedFields, certification: protection.certification, review: levelAllows(level, 'annotate'),
      sign: sign.create || sign.fields.some(({ ready }) => ready) };
  } finally { await editor.close(); }
}

export async function verifySignedSave(editor, file, bytes, { base }, signal) {
  if (!await retainsSignedPrefix(file, bytes, signal)) return false;
  if (bytes.length === file.size) return true;
  return editor.withDocument(bytes, async (candidate) => {
    const snapshot = await cancellable(candidate.signatures.list(), signal);
    const revisions = appendedRevisionPath(snapshot, base, file.size, bytes.length);
    if (!revisions) return false;
    for (const { index } of revisions) {
      const change = await cancellable(candidate.signatures.analyze({ since: { revisionIndex: base.index }, until: { revisionIndex: index } }), signal);
      if (!permittedRevision(change)) return false;
    }
    return true;
  }, signal);
}
