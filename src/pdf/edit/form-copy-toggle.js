import { annotationKey } from '@embedpdf/engine';
import { PDFDict, PDFHexString, PDFName } from 'pdf-lib';
import { loadRewritablePdf, saveRewritablePdf } from '../rewritable-pdf.js';

const name = PDFName.of;
const scalar = (entry) => entry?.kind === 'scalar' ? entry.value : null;
const error = 'The PDF’s original button states could not be preserved.';

function toggleExports(field) {
  const exports = new Map();
  for (const { onState, exportValue } of field.widgets) {
    if (!onState || onState === 'Off') continue;
    const label = exportValue || onState;
    if (exports.has(onState) && exports.get(onState) !== label) throw new Error(error);
    exports.set(onState, label);
  }
  return exports;
}

function wantedState(field, values, draft, exports) {
  if (!values) return null;
  if (draft === undefined) return scalar(field.valueEntry);
  if (!draft) return 'Off';
  if (field.kind === 'checkbox') return exports.keys().next().value ?? null;
  for (const [state, label] of exports) if (label === draft) return state;
  throw new Error(error);
}

function selectedRadioWidget(field, draft, widgetObjectNumber) {
  const state = scalar(field.valueEntry);
  if (draft === undefined ? !state || state === 'Off' : !draft) return null;
  const candidates = field.widgets.filter(({ onState, exportValue, ref }) => {
    if (!onState || onState === 'Off') return false;
    if (draft === undefined) return onState === state;
    return (exportValue || onState) === draft && (widgetObjectNumber == null ||
      ref?.kind === 'objectNumber' && ref.objectNumber === widgetObjectNumber);
  });
  const checked = draft === undefined ? candidates.filter((widget) => widget.checked) : [];
  const matching = checked.length ? checked : candidates;
  if (matching.length !== 1 || !matching[0].ref) throw new Error(error);
  return matching[0];
}

export async function repairCopiedToggleFields(bytes, { field, copies, link, values, draft, draftWidgetObjectNumber,
  copiedWidgetRefs = [], signal }) {
  if (field.kind !== 'radio' && field.kind !== 'checkbox') return bytes;
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready') throw new Error('A protected document cannot rewrite copied button states.');
  const objects = new Map(pdf.context.enumerateIndirectObjects().map(([ref, object]) => [ref.objectNumber, object]));
  const exports = toggleExports(field);
  const selectedWidget = !link && values && field.kind === 'radio' && !field.radiosInUnison ?
    selectedRadioWidget(field, draft, draftWidgetObjectNumber) : null;
  const selectedKey = selectedWidget && annotationKey(selectedWidget.ref);
  const selectedTargets = selectedWidget && new Set(copiedWidgetRefs.filter(({ source }) => annotationKey(source) === selectedKey)
    .map(({ target }) => annotationKey(target)));
  const current = selectedWidget?.onState ?? wantedState(field, link || values, link ? undefined : draft, exports);
  const originalDefault = scalar(field.defaultValueEntry);
  for (const result of copies) {
    signal.throwIfAborted();
    const model = objects.get(result.ref.objectNumber);
    if (!(model instanceof PDFDict) || !result.widgets.length) throw new Error(error);
    const children = result.widgets.map(({ ref }) => {
      const item = objects.get(ref.objectNumber);
      const states = item?.lookup(name('AP'), PDFDict)?.lookup(name('N'));
      const on = states instanceof PDFDict ? states.keys().map((key) => key.decodeText()).filter((key) => key !== 'Off') : [];
      if (on.length !== 1 || !exports.has(on[0]) || !states.has(name('Off'))) throw new Error(error);
      return { item, on: on[0], label: exports.get(on[0]), activeTarget: selectedTargets?.has(annotationKey(ref)) };
    });
    if ([current, originalDefault].some((state) => state && state !== 'Off' && !children.some(({ on }) => state === on))) throw new Error(error);
    if (selectedTargets) {
      const selected = children.filter(({ activeTarget }) => activeTarget);
      if (selected.length !== 1 || selected[0].on !== current) throw new Error(error);
    }
    const options = children.map(({ label }) => PDFHexString.fromText(label));
    if (model.has(name('Opt')) || children.some(({ on, label }) => on !== label)) model.set(name('Opt'), pdf.context.obj(options));
    if (current === null) model.delete(name('V'));
    else model.set(name('V'), name(current));
    if (originalDefault === null) model.delete(name('DV'));
    else model.set(name('DV'), name(originalDefault));
    let selected = false;
    for (const { item, on, activeTarget } of children) {
      const active = on === current && (selectedTargets ? activeTarget : result.kind === 'checkbox' || result.radiosInUnison || !selected);
      item.set(name('AS'), name(active ? on : 'Off'));
      selected ||= active;
    }
  }
  return saveRewritablePdf(pdf);
}
