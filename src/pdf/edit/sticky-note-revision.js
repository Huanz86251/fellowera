import { changedKeys, pdfValueEquals } from '@embedpdf/engine-core';

const noteKeys = new Set(['AP', 'C', 'Contents', 'CreationDate', 'F', 'M', 'NM', 'Name', 'P', 'Rect', 'Subtype', 'Type']);
const appearanceKeys = new Set(['BBox', 'Filter', 'FormType', 'Length', 'Matrix', 'Resources', 'Subtype', 'Type']);
const trailerKeys = new Set(['DecodeParms', 'Filter', 'ID', 'Index', 'Length', 'Prev', 'Size', 'W']);

const entries = (value) => value?.t === 'dict' ? value.entries : null;
const isName = (value, name) => value?.t === 'name' && value.v === name;
const isRef = (value, number) => value?.t === 'ref' && value.num === number;
const hasOnly = (object, keys) => Object.keys(object).every((key) => keys.has(key));

function singleReferrer(change, parent, label) {
  const [edge] = change.usage.new;
  return change.usage.new.length === 1 && edge.parent === parent && edge.label === label && !edge.via?.length;
}

function completeChange(change, kind, operation) {
  return change?.kind === kind && change.change === operation && !change.usageIncomplete && !change.value.truncated &&
    change.read?.new === 'ok' && change.read.old === (operation === 'added' ? 'absent' : 'ok');
}

function addedObject(change, kind) {
  return completeChange(change, kind, 'added') && change.generation.new === 0 && change.generation.old === null;
}

function directResource(value) {
  switch (value?.t) {
    case 'dict': return Object.values(value.entries).every(directResource);
    case 'array': return value.items.every(directResource);
    case 'name':
    case 'number':
    case 'bool':
    case 'null': return true;
    default: return false;
  }
}

function appendedAnnotation(pageChange, number) {
  if (!completeChange(pageChange, 'dictionary', 'modified') ||
      pageChange.generation.old !== 0 || pageChange.generation.new !== 0) return null;
  const before = entries(pageChange.value.old);
  const after = entries(pageChange.value.new);
  const keys = changedKeys(pageChange.value.old, pageChange.value.new);
  if (!before || !after || !isName(after.Type, 'Page') || keys.size !== 1 || !keys.has('Annots') ||
      (before.Annots && before.Annots.t !== 'array') || after.Annots?.t !== 'array') return null;
  const prior = before.Annots?.items ?? [];
  const updated = after.Annots.items;
  return updated.length === prior.length + 1 && isRef(updated.at(-1), number) &&
    prior.every((value, index) => pdfValueEquals(value, updated[index])) ? prior.length : null;
}

// Restrict the saved delta beyond the engine's general annotation-permission verdict.
export function verifiedStickyNoteDelta(analysis, { page, annotation }, xrefNumber) {
  const [step] = analysis.steps;
  if (analysis.mode !== 'authoritative' || !analysis.current.complete || analysis.verdict !== 'permitted' ||
      analysis.steps.length !== 1 || analysis.later.revisionCount !== 1) return false;

  const changes = new Map(step.changes.map((change) => [change.objectNumber, change]));
  if (changes.size !== step.changes.length || changes.size !== (xrefNumber === null ? 4 : 5)) return false;

  const trailer = changes.get(0);
  if (!completeChange(trailer, 'trailer', 'modified') || !entries(trailer.value.old) || !entries(trailer.value.new) ||
      [...changedKeys(trailer.value.old, trailer.value.new)].some((key) => !trailerKeys.has(key))) return false;
  if (xrefNumber !== null) {
    const xref = changes.get(xrefNumber);
    if (!addedObject(xref, 'xref') || xref.value.new?.t !== 'stream' || !isName(xref.value.new.dict.Type, 'XRef') || xref.usage.new.length) return false;
  }

  const index = appendedAnnotation(changes.get(page), annotation);
  const addition = changes.get(annotation);
  if (index === null || !addedObject(addition, 'dictionary') || !singleReferrer(addition, page, 'Annots/[' + index + ']')) return false;
  const note = entries(addition.value.new);
  const appearances = entries(note?.AP);
  if (!note || !hasOnly(note, noteKeys) || !isName(note.Type, 'Annot') || !isName(note.Subtype, 'Text') ||
      !isName(note.Name, 'Comment') || !isRef(note.P, page) || note.Contents?.t !== 'string' ||
      note.Rect?.t !== 'array' || note.Rect.items.length !== 4 || !note.Rect.items.every((point) => point.t === 'number' && Number.isFinite(point.v)) ||
      !appearances || Object.keys(appearances).length !== 1 || appearances.N?.t !== 'ref') return false;

  const paint = changes.get(appearances.N.num);
  if (!addedObject(paint, 'stream') || paint.value.new?.t !== 'stream' || !singleReferrer(paint, annotation, 'AP/N')) return false;
  const appearance = paint.value.new.dict;
  return hasOnly(appearance, appearanceKeys) && isName(appearance.Type, 'XObject') && isName(appearance.Subtype, 'Form') &&
    pdfValueEquals(appearance.BBox ?? null, note.Rect) && appearance.Resources?.t === 'dict' && directResource(appearance.Resources);
}
