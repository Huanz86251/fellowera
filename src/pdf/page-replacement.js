import { PDFArray, PDFDict, PDFName, PDFObjectCopier, PDFRawStream, PDFRef,
  clip, concatTransformationMatrix, drawObject, endPath, popGraphicsState, pushGraphicsState, rectangle } from 'pdf-lib';
import { composeAffine, displayedPageFrame, inverseAffine } from './affine.js';
import { contentText, pageContentStreams } from './content-stream.js';
import { flattenPdfLayers } from './layer-cleanup.js';
import { prunePdfObjects, walkPdfObjects } from './pdf-object-graph.js';
import { loadRewritablePdf, pdfVersion, saveRewritablePdf } from './rewritable-pdf.js';
import { annotationEntries, tagValue } from './tagged-page-objects.js';
import { preparePageReplacementTags } from './tagged-pages.js';

const name = PDFName.of;
const foreignTypes = new Set(['Page', 'Pages', 'Catalog', 'Annot', 'Action', 'Filespec', 'StructElem', 'StructTreeRoot'].map(name));

function fitPage(source, target) {
  const scale = Math.min(target.width / source.width, target.height / source.height);
  const offset = [(target.width - source.width * scale) / 2, (target.height - source.height * scale) / 2];
  return composeAffine(inverseAffine(target.transform), composeAffine([scale, 0, 0, scale, ...offset], source.transform));
}

function checkSourceArtwork(context, roots) {
  walkPdfObjects(context, (object) => {
    if (object instanceof PDFDict && (foreignTypes.has(object.lookup(name('Type'))) ||
      ['AA', 'JS', 'OC'].some((key) => object.has(name(key))))) {
      throw new Error('The source artwork relies on a document object that cannot be copied as page content.');
    }
  }, roots);
}

function clearSourceTagKeys(context, roots, seen) {
  walkPdfObjects(context, (object) => {
    if (!(object instanceof PDFDict) || seen.has(object)) return;
    seen.add(object);
    object.delete(name('StructParent'));
    object.delete(name('StructParents'));
  }, roots);
}

function appearanceUsesInheritedResources(appearance, seen) {
  const pending = [appearance];
  while (pending.length) {
    const form = pending.pop();
    if (seen.has(form)) continue;
    seen.add(form);
    const resources = form.dict.lookup(name('Resources'));
    if (!(resources instanceof PDFDict)) return true;
    const objects = resources.lookup(name('XObject'));
    if (!(objects instanceof PDFDict)) continue;
    for (const ref of objects.values()) {
      const child = objects.context.lookup(ref);
      if (child instanceof PDFRawStream && child.dict.lookup(name('Subtype')) === name('Form')) pending.push(child);
    }
  }
  return false;
}

function usesPageResources(page) {
  if (!page.node.Resources()?.keys().length) return false;
  const seen = new Set();
  function inherited(appearance) {
    if (appearance instanceof PDFRawStream) return appearanceUsesInheritedResources(appearance, seen);
    if (appearance instanceof PDFDict) return appearance.values().some((value) => {
      const stream = appearance.context.lookup(value);
      return !(stream instanceof PDFRawStream) || inherited(stream);
    });
    return true;
  }
  return annotationEntries(page).some(({ dict }) => {
    const appearance = tagValue(dict, 'AP');
    if (appearance instanceof PDFDict && appearance.keys().length) return appearance.values().some((value) => inherited(dict.context.lookup(value)));
    return dict.has(name('DA')) || [name('Widget'), name('FreeText')].includes(tagValue(dict, 'Subtype'));
  });
}

function installIsolatedArtwork(page, form, matrix) {
  const { context } = page.node;
  // Keep inherited resource names available to existing annotation appearances.
  const resources = page.node.Annots()?.size() ? page.node.Resources()?.clone() ?? context.obj({}) : context.obj({});
  const originals = resources.lookup(name('XObject'));
  const objects = originals instanceof PDFDict ? originals.clone() : context.obj({});
  let key = name('Replacement');
  for (let serial = 2; objects.has(key); serial++) key = name('Replacement' + serial);
  objects.set(key, form.ref);
  resources.set(name('XObject'), objects);
  page.node.set(name('Resources'), resources);
  page.node.set(name('Contents'), context.register(context.contentStream([
    pushGraphicsState(), concatTransformationMatrix(...matrix), drawObject(key), popGraphicsState(),
  ])));
}

function installPageArtwork(page, donor, frame, matrix, copier, seen) {
  const { context } = page.node;
  const resolved = donor.node.Contents();
  if (!pageContentStreams(donor)) throw new Error('The source page has an unreadable content stream.');
  const definitions = resolved instanceof PDFArray ? resolved.asArray() : resolved ? [donor.node.get(name('Contents'))] : [];
  const originalResources = donor.node.Resources(), group = donor.node.get(name('Group'));
  checkSourceArtwork(donor.node.context, [originalResources, group, ...definitions]);
  const resources = originalResources ? copier.copy(originalResources) : context.obj({});
  page.node.delete(name('Thumb'));
  page.node.delete(name('StructParents'));
  // Legacy appearances may resolve drawing resources through the original page.
  // A Form keeps those names and transparency groups separate from the new artwork.
  const keepsOriginalGroup = page.node.has(name('Group')) && page.node.Annots()?.size();
  if (keepsOriginalGroup || usesPageResources(page)) {
    const bytes = Uint8Array.from(contentText(pageContentStreams(donor)), (value) => value.charCodeAt(0));
    const object = context.flateStream(bytes, {
      Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: frame.bounds, Resources: resources,
      ...(group && { Group: copier.copy(group) }),
    });
    const form = { object, ref: context.register(object) };
    clearSourceTagKeys(context, [form.ref], seen);
    installIsolatedArtwork(page, form, matrix);
    return { form, matrix };
  }
  const streams = definitions.map((raw) => {
    const ref = raw instanceof PDFRef ? copier.copy(raw) : context.register(copier.copy(raw));
    return { ref, object: context.lookup(ref) };
  });
  const copiedGroup = group ? copier.copy(group) : null;
  clearSourceTagKeys(context, [resources, copiedGroup, ...streams.map(({ ref }) => ref)], seen);
  const [x, y, right, top] = frame.bounds;
  const before = context.register(context.contentStream([pushGraphicsState(), concatTransformationMatrix(...matrix),
    rectangle(x, y, right - x, top - y), clip(), endPath()]));
  const after = context.register(context.contentStream([popGraphicsState()]));
  page.node.set(name('Contents'), context.obj([before, ...streams.map(({ ref }) => ref), after]));
  page.node.set(name('Resources'), resources);
  if (copiedGroup) page.node.set(name('Group'), copiedGroup);
  else page.node.delete(name('Group'));
  return { streams, matrix };
}

const tagFailure = (error) => new Error('The replacement reading structure could not be matched. ' +
  'Clear Keep source reading structure to apply the artwork while keeping the other pages’ tags. ' + error.message, { cause: error });

export async function replacePdfPages(bytes, { targets, sources }) {
  const target = await loadRewritablePdf(bytes);
  if (target.status !== 'ready') throw new Error('Use an unsigned, unencrypted copy to replace pages.');
  const { pdf } = target;
  if (pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA'))) throw new Error('Page replacement requires a static PDF form.');
  const pages = pdf.getPages();
  if (!Array.isArray(targets) || !targets.length || targets.some((index) => !Number.isInteger(index) || !pages[index]) ||
      new Set(targets).size !== targets.length || sources.reduce((total, { numbers }) => total + numbers.length, 0) !== targets.length) {
    throw new Error('Choose exactly one replacement for each selected page.');
  }
  const frames = targets.map((index) => displayedPageFrame(pages[index]));
  const writer = preparePageReplacementTags(pdf, targets, sources.some(({ keepTags }) => keepTags));
  let offset = 0, minimumVersion = 0;
  for (const { file, numbers, total, keepTags } of sources) {
    try {
      const source = await loadRewritablePdf(await file.arrayBuffer(), { inspectSigned: true });
      if (!source.pdf) throw new Error('Choose an unencrypted PDF as the replacement source.');
      if (source.pdf.catalog.lookup(name('AcroForm'))?.has?.(name('XFA'))) throw new Error('Choose a static PDF or a fixed copy of this form.');
      if (source.pdf.getPageCount() !== total || numbers.some((number) => !Number.isInteger(number) || number < 1 || number > total) ||
          new Set(numbers).size !== numbers.length) throw new Error('The source selection changed. Reopen its preview.');
      flattenPdfLayers(source.pdf);
      minimumVersion = Math.max(minimumVersion, pdfVersion(source.pdf));
      const copier = PDFObjectCopier.for(source.pdf.context, pdf.context);
      const seen = new Set();
      let group = [];
      for (const from of numbers) {
        const donor = source.pdf.getPage(from - 1), to = targets[offset], destination = pages[to];
        const frame = displayedPageFrame(donor);
        const replacement = installPageArtwork(destination, donor, frame, fitPage(frame, frames[offset]), copier, seen);
        offset++;
        if (keepTags) {
          const prior = group.at(-1);
          if (prior && (prior.to + 1 !== to || prior.from + 1 !== from)) {
            try { writer.add(source.pdf, group); } catch (error) { throw tagFailure(error); }
            group = [];
          }
          group.push({ from, to, replacement });
        }
      }
      if (group.length) try { writer.add(source.pdf, group); } catch (error) { throw tagFailure(error); }
    } catch (error) {
      throw new Error(file.name + ': ' + error.message, { cause: error });
    }
  }
  let tags;
  try { tags = writer?.finish(); } catch (error) { throw tagFailure(error); }
  prunePdfObjects(pdf.context);
  return { bytes: await saveRewritablePdf(pdf, { minimumVersion: Math.max(minimumVersion, tags?.minimumVersion ?? 0) }),
    taggedPages: tags?.taggedPages ?? 0 };
}
