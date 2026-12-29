import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import { decodePdfTextString } from './pdf-object-graph.js';
import { layoutTagBounds, preflightTagTargets } from './preflight-tag-targets.js';
import { resolvedTagRole, tagEntries, tagValue } from './tagged-page-objects.js';

const key = PDFName.of;
const tagLimit = 120_000;
const reviewLimit = 2400;
const isTagText = (value) => value instanceof PDFString || value instanceof PDFHexString;
export const figureTextLimit = 2000;

function markedTargets(figure, pageNumber, target) {
  const targets = [];
  const bindings = tagEntries(figure, 'K');
  if (!bindings.length || bindings.length > 256) return null;
  for (const operand of bindings) {
    const item = target(figure, operand, pageNumber);
    if (!item || targets.length && targets[0].page !== item.page) return null;
    targets.push(item);
  }
  return targets;
}

function figurePage(figure, children, page, resolvePage) {
  const located = new Set();
  for (const child of children) {
    const entry = figure.context.lookup(child);
    if (entry instanceof PDFNumber) located.add(page);
    else if (entry instanceof PDFDict) {
      const kind = tagValue(entry, 'Type');
      if (kind === key('MCR') || kind === key('OBJR')) located.add(resolvePage(entry, page));
    }
  }
  return !located.size ? page : located.size === 1 ? located.values().next().value : undefined;
}

export function collectPreflightFigures(pdf, pages, { reviewPages, include } = {}) {
  const tree = tagValue(pdf.catalog, 'StructTreeRoot');
  const roleMap = tagValue(tree, 'RoleMap');
  const { resolvePage, target } = preflightTagTargets(pdf, pages);
  const pending = [{ value: tree }];
  const seen = new Set();
  const missingPages = new Set();
  const records = [];
  let count = 0, total = 0;
  let partial = false, overflow = false, shared = false;

  while (pending.length) {
    const { value, page: inherited, parent, describedAncestor } = pending.pop();
    const tag = pdf.context.lookup(value);
    if (!(tag instanceof PDFDict || tag instanceof PDFArray)) continue;
    if (seen.has(tag)) { shared = true; continue; }
    if (seen.size >= tagLimit) { partial = true; break; }
    seen.add(tag);
    if (tag instanceof PDFArray) {
      for (let i = tag.size() - 1; i >= 0; i--) pending.push({ value: tag.get(i), page: inherited, parent, describedAncestor });
      continue;
    }
    const page = resolvePage(tag, inherited);
    const alt = tagValue(tag, 'Alt');
    const description = decodePdfTextString(alt) ?? '';
    const actual = tagValue(tag, 'ActualText');
    const described = Boolean(description.trim()) || isTagText(actual);
    const children = tagEntries(tag, 'K');
    const figure = resolvedTagRole(tag, roleMap) === key('Figure');
    if (figure) {
      const index = total++;
      const ref = value instanceof PDFRef ? value.toString() : null;
      const targetPage = figurePage(tag, children, page, resolvePage);
      if (!described) {
        count++;
        if (targetPage) missingPages.add(targetPage);
      }
      const review = include ? include(ref, index) : reviewPages?.has(targetPage);
      if (review && records.length === reviewLimit) overflow = true;
      if (review && !overflow) {
        let targets;
        try { targets = markedTargets(tag, page, target); }
        catch { targets = null; }
        const extendedText = description.length > figureTextLimit;
        const actualText = isTagText(actual);
        const namespace = tagValue(tag, 'NS');
        const standardNamespace = !namespace || ['http://iso.org/pdf/ssn', 'http://iso.org/pdf2/ssn'].includes(decodePdfTextString(tagValue(namespace, 'NS')));
        const editable = Boolean(ref && targets && tagValue(tag, 'P') === parent && !describedAncestor &&
          standardNamespace && !tag.has(key('ActualText')) && (!tag.has(key('Alt')) || isTagText(alt)) && !extendedText);
        records.push({ kind: 'figure', id: ref ?? 'direct-' + index, index, page: targetPage, role: tagValue(tag, 'S')?.decodeText?.() ?? 'Figure',
          description: (actualText && !description ? decodePdfTextString(actual) : description).slice(0, figureTextLimit),
          missing: !described, actualText, editable, bounds: layoutTagBounds(tag),
          marks: (targets ?? []).filter((item) => item.mcid !== undefined).map(({ mcid, form }) => ({ mcid, form })) });
      }
    }
    for (let i = children.length - 1; i >= 0; i--) {
      const child = pdf.context.lookup(children[i]);
      if (!(child instanceof PDFArray) && !tagValue(child, 'S')) continue;
      pending.push({ value: children[i], page, parent: tag, describedAncestor: describedAncestor || described });
    }
  }
  if (partial || shared) for (const record of records) record.editable = false;
  return { count, total, pages: [...missingPages].sort((a, b) => a - b), partial, overflow, records, textLimit: figureTextLimit };
}
