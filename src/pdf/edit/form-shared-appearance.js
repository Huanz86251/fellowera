import { PDFArray, PDFDict, PDFDropdown, PDFName, PDFOptionList, PDFRawStream, PDFRef, PDFTextField } from 'pdf-lib';
import { walkPdfObjects } from '../pdf-object-graph.js';
import { loadRewritablePdf, saveRewritablePdf } from '../rewritable-pdf.js';

const name = PDFName.of;
const AP = name('AP');
const N = name('N');
const Resources = name('Resources');
const Font = name('Font');
const validNumberRef = (ref) => ref?.kind === 'objectNumber' && Number.isSafeInteger(ref.objectNumber) && ref.objectNumber > 0;
const messages = {
  'invalid-field': 'The selected PDF form field could not be verified.',
  'invalid-appearance': 'The selected PDF widget has an unreadable appearance reference.',
  'unsupported-shared-appearance': 'The selected PDF widget shares an appearance that could not be isolated.',
  'prepared-too-large': 'The prepared PDF form exceeds the working copy size limit.',
  'protected-form': 'This PDF form cannot be prepared for editing its appearances.',
};

export class SharedFormAppearanceError extends Error {
  constructor(reason) {
    super(messages[reason]);
    this.name = 'SharedFormAppearanceError';
    this.reason = reason;
  }
}

function hasVariableText(field) {
  return field instanceof PDFTextField || field instanceof PDFDropdown || field instanceof PDFOptionList;
}

function widgetAppearance(widget, context) {
  const appearanceRef = widget.get(AP);
  if (!appearanceRef) return undefined;
  const appearance = context.lookup(appearanceRef);
  if (!(appearance instanceof PDFDict)) throw new SharedFormAppearanceError('invalid-appearance');
  const normalRef = appearance.get(N);
  if (!normalRef) return { appearance, objects: [appearance] };
  const normal = context.lookup(normalRef);
  if (normal instanceof PDFRawStream && normalRef instanceof PDFRef) {
    const resources = normal.dict.lookup(Resources);
    const fonts = resources instanceof PDFDict ? resources.lookup(Font) : undefined;
    const containers = [resources, fonts].filter((object) => object instanceof PDFDict);
    return { appearance, normal, objects: [appearance, normal, ...containers] };
  }
  if (normal instanceof PDFDict) {
    const states = normal.values().map((ref) => ref instanceof PDFRef && context.lookup(ref));
    if (states.every((state) => state instanceof PDFRawStream)) {
      return { appearance, objects: [appearance, normal, ...states] };
    }
  }
  throw new SharedFormAppearanceError('invalid-appearance');
}

function appearanceReferences(context, inspected) {
  const counts = new Map(inspected.flatMap(({ objects }) => objects.map((object) => [object, 0])));
  function count(raw) {
    const object = context.lookup(raw);
    if (counts.has(object)) counts.set(object, counts.get(object) + 1);
  }
  Object.values(context.trailerInfo).forEach(count);
  // An appearance stream can also be drawn as artwork or used by another appearance state.
  walkPdfObjects(context, (object) => {
    if (object instanceof PDFDict) object.values().forEach(count);
    else if (object instanceof PDFArray) object.asArray().forEach(count);
    else if (object instanceof PDFRef && context.lookup(object) instanceof PDFRef) count(context.lookup(object));
  });
  return counts;
}

function verifySharedWidgets(pdf, fields, shared, placements) {
  const widgets = new Map(shared.map(({ widget, owner, ref }) => [widget, { owner, ref, fieldCount: 0, pageRef: undefined }]));
  for (const field of fields) for (const { dict } of field.acroField.getWidgets()) {
    const selected = widgets.get(dict);
    if (!selected) continue;
    if (selected.owner !== field) throw new SharedFormAppearanceError('invalid-field');
    selected.fieldCount++;
  }
  for (const { ref, node } of pdf.getPages()) for (const raw of node.Annots()?.asArray() ?? []) {
    const selected = widgets.get(pdf.context.lookup(raw));
    if (!selected) continue;
    if (!(raw instanceof PDFRef) || selected.ref && selected.ref !== raw || selected.pageRef) throw new SharedFormAppearanceError('invalid-field');
    selected.pageRef = ref;
  }
  for (const [widget, { owner, ref, fieldCount, pageRef }] of widgets) {
    const page = widget.get(name('P'));
    if (fieldCount !== 1 || !pageRef || page && page !== pageRef ||
        placements && placements.get(ref.objectNumber)?.widget.page.objectNumber !== pageRef.objectNumber ||
        widget.lookup(name('Subtype')) !== name('Widget') ||
        widget !== owner.acroField.dict && widget.get(name('Parent')) !== owner.ref) {
      throw new SharedFormAppearanceError('invalid-field');
    }
  }
}

function fontResources(normal) {
  const { context } = normal.dict;
  const resourcesRef = normal.dict.get(Resources);
  if (!resourcesRef) return {};
  const resources = context.lookup(resourcesRef);
  if (!(resources instanceof PDFDict)) throw new SharedFormAppearanceError('invalid-appearance');
  const fontRef = resources.get(Font);
  const fonts = context.lookup(fontRef);
  if (fontRef && !(fonts instanceof PDFDict)) throw new SharedFormAppearanceError('invalid-appearance');
  return { resources, fonts };
}

export function prepareSharedFormAppearances(bytes, fieldRefs, signal, maxBytes = Infinity, indexedLists) {
  return prepareAppearances(bytes, fieldRefs, signal, maxBytes, indexedLists);
}

export async function prepareSharedFormWidgetAppearances(bytes, selected, signal) {
  const placements = new Map();
  for (const entry of selected) {
    const { field, widget } = entry;
    if (!validNumberRef(field) || !validNumberRef(widget) || !validNumberRef(widget.page) || placements.has(widget.objectNumber)) {
      throw new SharedFormAppearanceError('invalid-field');
    }
    placements.set(widget.objectNumber, entry);
  }
  return prepareAppearances(bytes, selected.map(({ field }) => field), signal, Infinity, undefined, placements);
}

async function prepareAppearances(bytes, fieldRefs, signal, maxBytes, indexedLists, placements) {
  signal?.throwIfAborted();
  if (!fieldRefs.length) return bytes;
  if (bytes.byteLength > maxBytes) throw new SharedFormAppearanceError('prepared-too-large');
  if (fieldRefs.some((ref) => !validNumberRef(ref))) {
    throw new SharedFormAppearanceError('invalid-field');
  }
  const wanted = new Set(fieldRefs.map(({ objectNumber }) => objectNumber));
  const { pdf, status } = await loadRewritablePdf(bytes);
  signal?.throwIfAborted();
  if (status !== 'ready') throw new SharedFormAppearanceError('protected-form');
  const form = pdf.catalog.lookup(name('AcroForm'));
  if (!(form instanceof PDFDict)) throw new SharedFormAppearanceError('invalid-field');
  if (form.has(name('XFA'))) throw new SharedFormAppearanceError('protected-form');
  const fields = pdf.getForm().getFields();
  const targets = fields.filter(({ ref }) => wanted.has(ref.objectNumber));
  if (targets.length !== wanted.size || new Set(targets.map(({ ref }) => ref.objectNumber)).size !== wanted.size) {
    throw new SharedFormAppearanceError('invalid-field');
  }
  const matched = [];
  const owners = placements ? fields : targets;
  const canonicalFields = placements && new Map(targets.map((field) => [field.ref.objectNumber, field]));
  const inspected = owners.filter(hasVariableText).flatMap((owner) => {
    const refs = owner.acroField.Kids()?.asArray() ?? [owner.ref];
    return owner.acroField.getWidgets().flatMap(({ dict: widget }, index) => {
      const ref = refs[index];
      if (placements) {
        if (!(ref instanceof PDFRef) || !placements.has(ref.objectNumber)) return [];
        const canonical = canonicalFields.get(placements.get(ref.objectNumber).field.objectNumber);
        // Some authors store separate merged widgets with the same fully qualified field name.
        if (canonical !== owner) {
          const name = canonical.getName();
          if (canonical.constructor !== owner.constructor || !name || name !== owner.getName()) {
            throw new SharedFormAppearanceError('invalid-field');
          }
        }
        matched.push({ widget, owner, ref });
      }
      const appearance = widgetAppearance(widget, pdf.context);
      return appearance ? [{ ...appearance, widget, owner, ...(placements && { ref }) }] : [];
    });
  });
  if (placements) {
    if (matched.length !== placements.size || new Set(matched.map(({ ref }) => ref.objectNumber)).size !== placements.size) {
      throw new SharedFormAppearanceError('invalid-field');
    }
    verifySharedWidgets(pdf, fields, matched, placements);
  }
  if (!inspected.length) return bytes;
  const counts = appearanceReferences(pdf.context, inspected);
  const shared = inspected.filter(({ objects }) => objects.some((object) => counts.get(object) > 1));
  const privateAppearances = inspected.filter((plan) => plan.owner instanceof PDFOptionList && indexedLists?.has(plan.owner.ref.objectNumber) &&
    plan.widget.get(AP) instanceof PDFRef && !shared.includes(plan));
  if (!shared.length && !privateAppearances.length) return bytes;
  if (shared.some(({ normal }) => !normal)) throw new SharedFormAppearanceError('unsupported-shared-appearance');
  if (!placements) verifySharedWidgets(pdf, fields, [...shared, ...privateAppearances]);
  const plans = shared.map((plan) => ({ ...plan, ...fontResources(plan.normal) }));
  const estimated = plans.reduce((total, { normal, appearance, resources, fonts }) => total +
    normal.getContentsSize() + normal.dict.sizeInBytes() + appearance.sizeInBytes() +
    (resources?.sizeInBytes() ?? 0) + (fonts?.sizeInBytes() ?? 0),
  privateAppearances.reduce((total, { appearance }) => total + appearance.sizeInBytes(), bytes.byteLength));
  if (estimated > maxBytes) throw new SharedFormAppearanceError('prepared-too-large');
  signal?.throwIfAborted();
  for (const { widget, appearance } of privateAppearances) widget.set(AP, appearance.clone(pdf.context));
  for (const { widget, appearance, normal, resources, fonts } of plans) {
    const ownNormal = normal.clone(pdf.context);
    // Native redraw writes font bindings through existing indirect resource dictionaries.
    if (resources) {
      const ownResources = resources.clone(pdf.context);
      if (fonts) ownResources.set(Font, fonts.clone(pdf.context));
      ownNormal.dict.set(Resources, ownResources);
    }
    const ownAppearance = appearance.clone(pdf.context);
    ownAppearance.set(N, pdf.context.register(ownNormal));
    widget.set(AP, ownAppearance);
  }
  const prepared = await saveRewritablePdf(pdf);
  signal?.throwIfAborted();
  if (prepared.byteLength > maxBytes) throw new SharedFormAppearanceError('prepared-too-large');
  return prepared;
}
