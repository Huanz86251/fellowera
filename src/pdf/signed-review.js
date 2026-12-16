import { PDFHexString } from 'pdf-lib';
import { matchSignedRevisions } from './signature-ranges.js';

const textLimit = 280;
const nameOf = (value) => value?.t === 'name' ? value.v : undefined;
const refOf = (value) => value?.t === 'ref' ? value.num : undefined;
const numberOf = (value) => value?.t === 'number' && Number.isFinite(value.v) ? value.v : null;
const objectOf = (ref) => ref?.kind === 'objectNumber' ? ref.objectNumber : undefined;
const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function pdfString(value) {
  if (typeof value !== 'string') return '';
  // The revision inventory represents the original PDF string bytes as Latin-1.
  const bytes = value.slice(0, textLimit * 4);
  if (/[^\x00-\xff]/u.test(bytes)) return bytes.slice(0, textLimit);
  if (bytes.startsWith('\xef\xbb\xbf')) return new TextDecoder().decode(
    Uint8Array.from(bytes, (byte) => byte.charCodeAt(0))).slice(0, textLimit);
  const hex = Array.from(bytes, (byte) => byte.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return PDFHexString.of(hex).decodeText().slice(0, textLimit);
}

function displayScalar(value) {
  if (!value || value.t === 'null') return '';
  if (value.t === 'string') return pdfString(value.v);
  if (value.t === 'name' || value.t === 'number' || value.t === 'boolean') return String(value.v).slice(0, textLimit);
  return null;
}

function displayValue(value) {
  if (value?.t !== 'array') return displayScalar(value);
  const items = value.items.slice(0, 16).map(displayScalar);
  return items.includes(null) ? null : items.join(', ').slice(0, textLimit);
}

function widgetsByField(widgets, pageNumbers) {
  const places = new Map();
  for (const widget of widgets) {
    const page = pageNumbers.get(objectOf(widget.page));
    const field = objectOf(widget.field);
    if (!page || field == null || widget.hidden || widget.noView || widget.invisible ||
        !(widget.rect?.width > 0 && widget.rect?.height > 0)) continue;
    const id = objectOf(widget.ref);
    if (id == null) continue;
    const location = { page, id, subtype: 'Widget' };
    if (!places.has(field)) places.set(field, []);
    const items = places.get(field);
    if (!items.some((item) => item.page === page && item.id === id)) items.push(location);
  }
  return places;
}

function locationForAnnotation(change, entries, pageNumbers, subtype) {
  const target = change.usage?.new?.find(({ parent, label }) => pageNumbers.has(parent) && label.startsWith('Annots/'));
  const page = pageNumbers.get(refOf(entries.P) ?? target?.parent);
  if (!page) return [];
  return [{ page, id: change.objectNumber, generation: change.generation?.new ?? 0, subtype }];
}

function reviewRows({ changes, findings }, { pageNumbers, fields, widgetPlaces, signers }) {
  const byObject = new Map();
  for (const item of findings) {
    const entries = byObject.get(item.objectNumber);
    if (entries) entries.push(item);
    else byObject.set(item.objectNumber, [item]);
  }
  const rows = [];
  const unexplained = new Set();
  for (const change of changes) {
    const id = change.objectNumber;
    const evidence = byObject.get(id) ?? [];
    if (!id || !evidence.length) continue;
    const rules = new Set(evidence.map(({ rule }) => rule));
    const verdict = evidence.some(({ verdict }) => verdict === 'forbidden') ? 'forbidden' :
      evidence.every(({ verdict }) => verdict === 'permitted') ? 'permitted' : 'indeterminate';
    const before = change.value?.old?.entries ?? {};
    const after = change.value?.new?.entries ?? {};
    const field = fields.get(id);
    const currentPlaces = widgetPlaces.get(id) ?? [];
    if ((field?.kind === 'signature' || nameOf(after.FT) === 'Sig') && rules.has('signature-added')) {
      rows.push({ id, kind: 'signature', title: field?.alternateName || field?.name || pdfString(after.T?.v),
        signer: signers.get(id), verdict, places: currentPlaces });
      continue;
    }
    if (rules.has('form-fill') && field && field.kind !== 'signature') {
      const wasPassword = field.kind === 'text' && [before, after].some((entry) => (numberOf(entry.Ff) & (1 << 13)) !== 0);
      const values = !field.password && !wasPassword && !sameValue(before.V, after.V) ?
        [displayValue(before.V), displayValue(after.V)] : null;
      rows.push({ id, kind: 'field', title: field.alternateName || field.name, fieldKind: field.kind,
        values: values?.includes(null) ? null : values, verdict, places: currentPlaces });
      continue;
    }
    const page = pageNumbers.get(id);
    if (page && (nameOf(before.Type) === 'Page' || nameOf(after.Type) === 'Page')) {
      if (!sameValue(before.Rotate, after.Rotate)) {
        rows.push({ id, kind: 'rotation', values: [numberOf(before.Rotate), numberOf(after.Rotate)], verdict, places: [{ page }] });
        continue;
      }
      if (verdict !== 'permitted') {
        const kind = !sameValue(before.CropBox, after.CropBox) || !sameValue(before.MediaBox, after.MediaBox) ? 'crop' : 'page';
        rows.push({ id, kind, verdict, places: [{ page }] });
      }
      continue;
    }
    const subtype = nameOf(after.Subtype ?? before.Subtype);
    if (subtype && subtype !== 'Widget' && (nameOf(after.Type ?? before.Type) === 'Annot' || rules.has('annotation'))) {
      const places = change.change === 'removed' ? [] : locationForAnnotation(change, after, pageNumbers, subtype);
      const content = after.Contents ?? before.Contents;
      rows.push({ id, kind: 'annotation', subtype, change: change.change, detail: content?.t === 'string' ? pdfString(content.v) : '',
        verdict, places });
      continue;
    }
    const owner = change.usage?.new?.find(({ parent, label }) => pageNumbers.has(parent) && /^Contents(?:\/|$)/.test(label));
    if (owner && verdict !== 'permitted') {
      rows.push({ id, kind: 'content', verdict, places: [{ page: pageNumbers.get(owner.parent) }] });
      continue;
    }
    if (verdict !== 'permitted') unexplained.add(id);
  }
  const priority = { forbidden: 0, indeterminate: 1, permitted: 2 };
  rows.sort((a, b) => priority[a.verdict] - priority[b.verdict] ||
    (a.places[0]?.page ?? Infinity) - (b.places[0]?.page ?? Infinity) || a.id - b.id);
  return { rows, unexplained: unexplained.size };
}

export function signatureRevisionReview(analysis, context) {
  if (analysis.mode !== 'authoritative' || !analysis.current?.complete || analysis.verdict === 'indeterminate') {
    return { verdict: 'unknown', revisions: [] };
  }
  const steps = analysis.steps.map((step) => ({
    number: step.newer + 1,
    verdict: step.verdict,
    ...reviewRows(step, context),
  }));
  return { verdict: analysis.verdict, revisions: steps };
}

export async function reviewSignedPdf(source, verified, signal) {
  const { cancellable, editBytes, startEditor } = await import('./edit/session.js');
  if (source.file.size > editBytes) return { limited: true, entries: new Map() };
  const editor = await startEditor(source.file, { password: source.password, signal });
  try {
    const doc = editor.document;
    const snapshot = await cancellable(doc.signatures.list(), signal);
    const matches = matchSignedRevisions(snapshot, verified);
    if (!matches.size) return { entries: new Map() };
    const [{ pages }, form] = await Promise.all([
      cancellable(doc.pages.list(), signal),
      cancellable(doc.forms.list(), signal),
    ]);
    const pageNumbers = new Map(pages.filter(({ ref }) => objectOf(ref) != null).map(({ ref, index }) => [objectOf(ref), index + 1]));
    const widgetPlaces = widgetsByField(form.widgets, pageNumbers);
    const fields = new Map(form.fields.map((field) => [objectOf(field.ref), field]));
    const signers = new Map(verified.map(({ signature, certificate }) =>
      [objectOf(matches.get(signature.id)?.field), certificate?.subject]).filter(([id, subject]) => id != null && subject));
    const context = { pageNumbers, fields, widgetPlaces, signers };
    const entries = new Map();
    for (const { signature, extraBytes } of verified) {
      signal.throwIfAborted();
      const native = matches.get(signature.id);
      if (!native) continue;
      const entry = {
        locations: widgetPlaces.get(objectOf(native.field)) ?? [],
        certification: native.catalogCertification ? native.docMdp : null,
      };
      if (extraBytes > 0 && native.revisionIndex < snapshot.revisions.at(-1).index) {
        const analysis = await cancellable(doc.signatures.analyze({ since: { signatureIndex: native.index } }), signal);
        entry.review = signatureRevisionReview(analysis, context);
      }
      entries.set(signature.id, entry);
    }
    return { entries };
  } finally { await editor.close(); }
}
