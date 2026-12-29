import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import { contentText, pageContentStreams } from './content-stream.js';
import { contentOperations } from './layer-content.js';
import { defaultLayerVisibility, isOptionalLayer } from './layer-state.js';
import { decodePdfTextString, pdfStringBytes, walkPdfObjects } from './pdf-object-graph.js';
import { pdfVersion } from './rewritable-pdf.js';
import { annotationEntries, matchPageAnnotations, tagValue } from './tagged-page-objects.js';

const name = PDFName.of;
const type = name('Type');
const subtype = name('Subtype');
const optional = name('OC');
const groupsKey = name('OCGs');
const propertiesKey = name('OCProperties');
const ocg = name('OCG');

function unverified() { throw new Error('The default layer visibility could not be verified.'); }

function layerDictionary(dictionary, key) {
  const entry = dictionary?.lookup(name(key));
  if (entry && !(entry instanceof PDFDict)) unverified();
  return entry;
}

function layerArray(dictionary, key) {
  const entry = dictionary?.lookup(name(key));
  if (entry && !(entry instanceof PDFArray)) unverified();
  return entry;
}

function layerModel(pdf) {
  const properties = layerDictionary(pdf.catalog, 'OCProperties');
  if (!properties?.keys().length) return null;
  const groups = layerArray(properties, 'OCGs'), config = layerDictionary(properties, 'D');
  if (!groups) unverified();
  const outsideDefault = [layerArray(properties, 'Configs'), ...['AS', 'Locked', 'RBGroups'].map((key) => layerArray(config, key))];
  if (outsideDefault.some((list) => list?.size())) unverified();

  const controls = new Set([groups]);
  const states = new Map();
  const visible = groups.size() || config ? defaultLayerVisibility(pdf) : null;
  for (const ref of groups.asArray()) {
    const group = pdf.context.lookup(ref);
    if (!(ref instanceof PDFRef) || group?.get?.(type) !== ocg || states.has(group) || group.has(name('Usage'))) unverified();
    states.set(group, visible(ref));
  }
  const enabled = new Set();
  for (const key of ['ON', 'OFF', 'Order']) {
    const list = layerArray(config, key);
    if (!list) continue;
    controls.add(list);
    for (const ref of list.asArray()) {
      const group = pdf.context.lookup(ref);
      if (!(ref instanceof PDFRef) || !states.has(group) || key === 'OFF' && enabled.has(group)) unverified();
      if (key === 'ON') enabled.add(group);
    }
  }
  return { properties, config, groups, controls, states };
}

const pageProperties = (page) => layerDictionary(page.node.Resources(), 'Properties');
const utf8Text = new TextDecoder('utf-8', { fatal: true });

function utf8MarkedBytes(value) {
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return;
  const bytes = pdfStringBytes(value);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes;
}

function layerLabel(group, utf8) {
  const text = tagValue(group, 'Name');
  const bytes = utf8 && utf8MarkedBytes(text);
  // A malformed PDF 2.0 label cannot verify the identity of a copied layer.
  return bytes ? utf8Text.decode(bytes) : decodePdfTextString(text);
}

// Adding reading tags alone can require PDF 2.0, even without any incoming layers.
export function verifyLayerNameVersion(receiver, version) {
  if ((pdfVersion(receiver) >= 2) === (version >= 2)) return;
  const groups = layerArray(layerDictionary(receiver.catalog, 'OCProperties'), 'OCGs');
  for (const ref of groups?.asArray() ?? []) {
    if (utf8MarkedBytes(tagValue(receiver.context.lookup(ref), 'Name'))) unverified();
  }
}

function checkLayerMarks(content, bindings) {
  for (const { value, operands } of contentOperations(content)) {
    if (value !== 'BDC' && value !== 'BMC') continue;
    const tag = operands[0]?.value;
    if (!tag?.startsWith('/') || name(tag.slice(1)) !== optional) continue;
    const label = operands[1]?.value;
    if (value !== 'BDC' || operands.length !== 2 || !label?.startsWith('/') || !bindings.has(name(label.slice(1)))) unverified();
  }
}

function pageLayerBindings(page, utf8, isLayer = isOptionalLayer) {
  const properties = pageProperties(page);
  const bindings = new Map();
  for (const [key, ref] of properties?.entries() ?? []) {
    const group = properties.context.lookup(ref);
    if (!isLayer(group)) continue;
    const label = layerLabel(group, utf8);
    if (!(ref instanceof PDFRef) || group.lookup(type) !== ocg || label === undefined) unverified();
    bindings.set(key, { ref, group, label });
  }
  const content = contentText(pageContentStreams(page));
  checkLayerMarks(content, bindings);
  return { properties, bindings, content };
}

function checkLayerScope(pdf, { controls, states }, { checkDrawing = false } = {}) {
  // Only named groups referenced from page-level Properties are transferred. Other owners can
  // control visibility in ways a page copy does not describe.
  const pageDictionaries = new Set(pdf.getPages().map(pageProperties));
  const optionalValue = (value) => isOptionalLayer(pdf.context.lookup(value));
  const noBindings = new Map();
  let visited = 0;
  walkPdfObjects(pdf.context, (object) => {
    if (++visited > 500_000) unverified();
    if (object instanceof PDFDict) {
      if (object.has(optional) || object.get(name('S')) === name('SetOCGState') ||
          isOptionalLayer(object) && !states.has(object) ||
          checkDrawing && object.get(type) === name('Font') && object.get(subtype) === name('Type3') ||
          !pageDictionaries.has(object) && object.values().some(optionalValue)) unverified();
    } else if (object instanceof PDFArray && !controls.has(object) && object.asArray().some(optionalValue)) unverified();
    else if (checkDrawing && object instanceof PDFRawStream && (object.dict.get(subtype) === name('Form') || object.dict.has(name('PatternType')))) {
      checkLayerMarks(contentText([object]), noBindings);
    }
  });
}

export function preparePageLayerSource(source) {
  const model = layerModel(source);
  if (!model?.states.size) return null;
  checkLayerScope(source, model, { checkDrawing: true });
  return { pages: source.getPages(), states: model.states, utf8: pdfVersion(source) >= 2 };
}

export function hasSelectedPageLayers(pdf, numbers, isLayer = isOptionalLayer) {
  const declared = pdf.catalog.has(propertiesKey);
  const pages = pdf.getPages();
  const roots = numbers.flatMap((number) => {
    const page = pages[number - 1];
    const resources = page.node.Resources();
    const annotations = page.node.Annots()?.asArray() ?? [];
    return [declared ? resources : resources?.get(name('Properties')), ...annotations.flatMap((ref) => {
      const dict = pdf.context.lookup(ref);
      return dict instanceof PDFDict ? [dict.get(optional), declared && dict.get(name('AP'))] : [];
    })];
  });
  let layered = false;
  let visited = 0;
  walkPdfObjects(pdf.context, (object) => {
    if (++visited > 500_000) unverified();
    if (isLayer(object)) layered = true;
  }, roots);
  return layered;
}

function layerDefinition(pdf, model) {
  const { properties, config, groups, states } = model ?? {};
  return [String(pdf.catalog.get(propertiesKey)), String(properties), String(config), String(groups),
    ...['ON', 'OFF', 'Order'].map((key) => String(layerArray(config, key))),
    ...[...(states?.keys() ?? [])].map(String)];
}

function resolvedOptionalLayer(object) {
  return object instanceof PDFDict && [ocg, name('OCMD')].includes(object.lookup(type));
}

function verifyRetainedLayerControls(source, output) {
  const controls = source.catalog.get(propertiesKey);
  if (String(controls) !== String(output.catalog.get(propertiesKey))) unverified();
  let visited = 0;
  walkPdfObjects(source.context, (object) => {
    if (++visited > 500_000 || object instanceof PDFRawStream) unverified();
    if (object instanceof PDFRef) {
      const before = source.context.lookup(object);
      if (!before || String(before) !== String(output.context.lookup(object))) unverified();
    }
  }, [controls]);
}

function verifyPageLevelLayers(page) {
  const { context } = page.node;
  const roots = (page.node.Resources()?.entries() ?? [])
    .flatMap(([key, value]) => key === name('Properties') ? [] : [value]);
  for (const ref of page.node.Annots()?.asArray() ?? []) {
    const annotation = context.lookup(ref);
    if (annotation instanceof PDFDict) roots.push(annotation.get(optional), annotation.get(name('AP')));
  }
  let visited = 0;
  const noBindings = new Map();
  walkPdfObjects(context, (object) => {
    if (++visited > 500_000 || resolvedOptionalLayer(object) || object instanceof PDFDict && object.has(optional)) unverified();
    if (object instanceof PDFRawStream && (object.dict.get(subtype) === name('Form') || object.dict.has(name('PatternType')))) {
      checkLayerMarks(contentText([object]), noBindings);
    }
  }, roots);
}

const actionKey = name('A');
const nextAction = name('Next');
const layerAction = name('SetOCGState');
const layerActionKeys = new Set(['Type', 'S', 'State', 'PreserveRB'].map(name));
const layerOperators = new Set(['ON', 'OFF', 'Toggle'].map(name));

function hasLayerAction(context, roots) {
  const pending = roots.slice(), seen = new Set();
  while (pending.length) {
    const value = context.lookup(pending.pop());
    if (!value || seen.has(value)) continue;
    if (seen.size >= 4096) unverified();
    seen.add(value);
    if (value instanceof PDFArray) {
      if (value.size() + pending.length > 4096) unverified();
      pending.push(...value.asArray());
    }
    if (value instanceof PDFDict) {
      if (tagValue(value, 'S') === layerAction) return true;
      pending.push(value.get(nextAction));
    }
  }
  return false;
}

function hasAdditionalLayerAction(owner) {
  const additional = tagValue(owner, 'AA');
  return hasLayerAction(owner.context, additional instanceof PDFDict ? [additional, ...additional.values()] : [additional]);
}

function readLayerAction(action) {
  const state = tagValue(action, 'State'), preserve = tagValue(action, 'PreserveRB');
  if (!(state instanceof PDFArray) || state.size() > 4096 || action.keys().some((key) => !layerActionKeys.has(key)) ||
      action.has(type) && tagValue(action, 'Type') !== name('Action') || preserve !== undefined && !(preserve instanceof PDFBool)) unverified();
  const sequence = state.asArray().map((value) => {
    const item = state.context.lookup(value);
    if (layerOperators.has(item)) return item;
    if (!(value instanceof PDFRef) || tagValue(item, 'Type') !== ocg) unverified();
    return value;
  });
  if (!(sequence[0] instanceof PDFName) || sequence.some((value, index) => value instanceof PDFName &&
      !(sequence[index + 1] instanceof PDFRef))) unverified();
  return { action, sequence, preserve: preserve?.asBoolean() ?? true };
}

function directLayerLinks(page) {
  const links = new Map();
  if (hasAdditionalLayerAction(page.node) || hasLayerAction(page.node.context, [page.node.get(actionKey)])) unverified();
  for (const { ref, dict } of annotationEntries(page)) {
    if (hasAdditionalLayerAction(dict)) unverified();
    if (tagValue(dict, 'Subtype') === name('Widget')) {
      const seen = new Set();
      for (let field = tagValue(dict, 'Parent'); field instanceof PDFDict; field = tagValue(field, 'Parent')) {
        if (seen.has(field) || seen.size >= 128 || hasAdditionalLayerAction(field) ||
            hasLayerAction(field.context, [field.get(actionKey)])) unverified();
        seen.add(field);
      }
    }
    const action = tagValue(dict, 'A');
    if (!hasLayerAction(dict.context, [action])) continue;
    if (tagValue(dict, 'Subtype') !== name('Link') || tagValue(action, 'S') !== layerAction) unverified();
    links.set(dict, { ref, ...readLayerAction(action) });
  }
  return links;
}

function layerLinkOwners(pages) {
  const owners = new Map();
  for (const page of pages) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      owners.set(ref, owners.has(ref) ? null : page.ref);
    }
  }
  return owners;
}

function repairLayerLinks(original, copy, before, after, sourceOwners, copiedOwners, rebind) {
  if (before.size !== after.size) unverified();
  if (!before.size) return;
  const matches = matchPageAnnotations(original, copy);
  for (const [annotation, from] of before) {
    const match = matches.get(annotation);
    const to = match && after.get(match.object);
    if (!to || sourceOwners.get(from.ref) !== original.ref || copiedOwners.get(from.ref) !== original.ref ||
        sourceOwners.has(to.ref) || copiedOwners.get(to.ref) !== copy.ref ||
        from.preserve !== to.preserve || from.sequence.length !== to.sequence.length) unverified();
    const values = from.sequence.map((value, index) => {
      const target = to.sequence[index];
      if (value instanceof PDFRef) {
        if (!(target instanceof PDFRef)) unverified();
        return rebind(value, target);
      }
      if (value !== target) unverified();
      return value;
    });
    if (values.every((value, index) => value === to.sequence[index])) continue;
    const privateAction = to.action.clone();
    privateAction.set(name('State'), copy.node.context.obj(values));
    match.object.set(actionKey, privateAction);
  }
}

export function retainSameDocumentPageLayers(source, output, mapping) {
  const sourcePages = source.getPages();
  const copies = output.getPages();
  const declared = source.catalog.has(propertiesKey);
  const selected = mapping.flatMap(({ from, to }) => {
    const original = sourcePages[from - 1], copy = copies[to];
    const actions = declared ? directLayerLinks(original) : new Map();
    return actions.size || hasSelectedPageLayers(source, [from], resolvedOptionalLayer) ? [{ original, copy, actions }] : [];
  });
  if (!selected.length) return;
  verifyRetainedLayerControls(source, output);
  const utf8 = pdfVersion(source) >= 2;
  const registered = new Set(layerArray(layerDictionary(source.catalog, 'OCProperties'), 'OCGs')?.asArray());
  if (!registered.size) unverified();
  const retainedPages = new Set(sourcePages.map(({ ref }) => ref));
  const rebound = new Map();
  const linkCopies = selected.some(({ actions }) => actions.size);
  const sourceOwners = linkCopies && layerLinkOwners(sourcePages), copiedOwners = linkCopies && layerLinkOwners(copies);
  function rebind(original, copied) {
    const before = source.context.lookup(original), after = output.context.lookup(copied);
    const label = layerLabel(before, utf8);
    if (!registered.has(original) || tagValue(before, 'Type') !== ocg || tagValue(after, 'Type') !== ocg ||
        label === undefined || layerLabel(after, utf8) !== label) unverified();
    if (copied !== original && (registered.has(copied) || (rebound.has(copied) && rebound.get(copied) !== original))) unverified();
    rebound.set(copied, original);
    return original;
  }
  for (const { original, copy, actions } of selected) {
    if (!copy || retainedPages.has(copy.ref)) unverified();
    verifyPageLevelLayers(original);
    verifyPageLevelLayers(copy);
    const before = pageLayerBindings(original, utf8, resolvedOptionalLayer), after = pageLayerBindings(copy, utf8, resolvedOptionalLayer);
    if ((!before.bindings.size && !actions.size) || before.bindings.size !== after.bindings.size || before.content !== after.content) unverified();
    const substitutions = [];
    for (const [key, binding] of before.bindings) {
      const target = after.bindings.get(key);
      if (!target) unverified();
      if (rebind(binding.ref, target.ref) !== target.ref) substitutions.push([key, binding.ref]);
    }
    if (substitutions.length) {
      // The copied leaf can still share its resource dictionaries with an original page.
      const resources = copy.node.Resources().clone(), properties = after.properties.clone();
      for (const [key, ref] of substitutions) properties.set(key, ref);
      resources.set(name('Properties'), properties);
      copy.node.set(name('Resources'), resources);
    }
    repairLayerLinks(original, copy, actions, directLayerLinks(copy), sourceOwners, copiedOwners, rebind);
  }
}

function extendLayerConfig(output, retained, records, utf8) {
  const { properties, config, groups, states } = retained;
  if (config.lookup(name('BaseState')) === name('OFF')) {
    // Some readers apply default-off configurations to one group per display name.
    const visibleByName = new Map();
    for (const [group, visible] of states) {
      const label = layerLabel(group, utf8);
      if (label !== undefined) visibleByName.set(label, visible || visibleByName.get(label) === true);
    }
    for (const { label, visible } of records) {
      if (visibleByName.has(label) && (visible || visibleByName.get(label))) {
        throw new Error('A visible layer would share its name with another layer in the default-off PDF.');
      }
      visibleByName.set(label, visible);
    }
  }
  const next = properties.clone();
  const nextDefault = config.clone();
  const append = (list, refs) => output.context.obj([...(list?.asArray() ?? []), ...refs]);
  const added = records.map(({ ref }) => ref);
  next.set(groupsKey, append(groups, added));
  const order = layerArray(config, 'Order');
  if (order) nextDefault.set(name('Order'), append(order, added));
  for (const [key, enabled] of [['ON', true], ['OFF', false]]) {
    const refs = records.filter(({ visible }) => visible === enabled).map(({ ref }) => ref);
    if (refs.length) nextDefault.set(name(key), append(layerArray(config, key), refs));
  }
  next.set(name('D'), nextDefault);
  output.catalog.set(propertiesKey, next);
}

export function createPageLayerAssembly(output, receiver) {
  const pages = output.getPages();
  const records = [];
  const owners = new Map();
  const replacements = [];
  const retained = receiver && layerModel(output);
  if (receiver) {
    const original = layerModel(receiver);
    const before = layerDefinition(receiver, original);
    const after = layerDefinition(output, retained);
    if (before.length !== after.length || before.some((entry, index) => entry !== after[index])) unverified();
    for (const group of retained?.states.keys() ?? []) owners.set(group, retained);
  }
  let layered = false;

  function add(source, mapping) {
    if (!source) return;
    layered = true;
    const registered = new Map();
    for (const { from, to } of mapping) {
      // A detached page can have a temporary 1.7 header while retaining PDF 2.0 strings.
      const original = pageLayerBindings(source.pages[from - 1], source.utf8);
      const copied = pageLayerBindings(pages[to], source.utf8);
      if (original.bindings.size !== copied.bindings.size ||
          original.bindings.size && original.content !== copied.content) unverified();
      for (const [key, binding] of original.bindings) {
        const target = copied.bindings.get(key);
        if (target?.label !== binding.label || !source.states.has(binding.group) || target.group.has(name('Usage'))) unverified();
        let record = registered.get(binding.group);
        if (!record) {
          record = { ref: target.ref, visible: source.states.get(binding.group), label: binding.label, utf8: source.utf8 };
          registered.set(binding.group, record);
        }
        const owner = owners.get(target.group);
        if (owner && owner !== record) unverified();
        owners.set(target.group, record);
        if (target.ref !== record.ref) replacements.push({ properties: copied.properties, key, ref: record.ref });
      }
    }
    for (const group of source.states.keys()) {
      const record = registered.get(group);
      if (record) records.push(record);
    }
  }

  function finish(minimumVersion = 0) {
    if (!layered) return false;
    for (const { properties, key, ref } of replacements) properties.set(key, ref);
    const version = Math.max(pdfVersion(output), minimumVersion);
    const utf8 = version >= 2;
    if (retained) verifyLayerNameVersion(receiver, version);
    // Only imported names whose interpretation would change need a UTF-16 spelling.
    for (const record of records) {
      if (record.utf8 === utf8) continue;
      const group = output.context.lookup(record.ref);
      if (!utf8MarkedBytes(tagValue(group, 'Name'))) continue;
      if (!record.utf8 && record.label.includes('\ufffd')) unverified();
      group.set(name('Name'), PDFHexString.fromText(record.label));
    }
    if (retained?.config) {
      if (records.length) extendLayerConfig(output, retained, records, utf8);
      checkLayerScope(output, layerModel(output));
      return Boolean(records.length);
    }
    const order = records.map(({ ref }) => ref);
    const hadProperties = output.catalog.has(propertiesKey);
    const config = output.context.obj({
      OCGs: order,
      D: {
        BaseState: name('ON'), Order: order,
        ON: records.filter(({ visible }) => visible).map(({ ref }) => ref),
        OFF: records.filter(({ visible }) => !visible).map(({ ref }) => ref),
      },
    });
    output.catalog.set(propertiesKey, config);
    checkLayerScope(output, layerModel(output));
    if (!order.length) output.catalog.delete(propertiesKey);
    return Boolean(order.length || hadProperties);
  }

  return { add, finish };
}
