import { pdfBase, writePdfBatchZip } from '../compression-archive.js';
import { runPageTagJob, withPageExtraction, withProtectedPageExtraction } from '../tagged-pages-client.js';
import { cancellable, editBytes } from './session.js';
import { fitPageGroups, pageRangeNames } from './page-split.js';
import { protectedExtractNavigation } from './protected-extract-navigation.js';

export function pageExtractName(name, indices, zip = false) {
  const base = pdfBase(name);
  if (zip) return base + '-pages.zip';
  return base + (indices.length === 1 ? '-page-' + indices[0] : '-pages') + '.pdf';
}

export function pageSplitName(name) { return pdfBase(name) + '-split.zip'; }

const protectedLayersError = () => new DOMException('The protected PDF layers could not be verified.', 'ExtractLayersError');

export async function verifyProtectedExtractionSource(reader, signal, original) {
  signal.throwIfAborted();
  try {
    const config = await cancellable(reader.optionalContent(), signal);
    const inventory = [];
    for (const [id, group] of config) {
      if (inventory.length >= 128) throw protectedLayersError();
      inventory.push([id, group.visible]);
    }
    if (!inventory.length) return;
    if (original?.file?.size && typeof original.password === 'string') return { ...original, inventory };
  } catch { signal.throwIfAborted(); }
  throw protectedLayersError();
}

async function copyPages(editor, pages, indices, signal, prepare) {
  signal.throwIfAborted();
  const refs = indices.map((number) => pages[number - 1].ref);
  const bytes = await cancellable(editor.document.pages.extract(refs), signal);
  return prepare ? prepare(bytes, indices) : { bytes, taggedPages: 0, skippedLinks: 0, bookmarks: 0 };
}

export async function extractWorkingPages(editor, pages, indices, options, signal) {
  const copy = (selection, prepare) => copyPages(editor, pages, selection, signal, prepare);
  const { source, name, zip, groups, sizeLimit, sourceBytes, progress, keepTags, keepBookmarks, protectedSource, protectedLayerSource } = options;
  const preservation = { source, keepTags, keepBookmarks };
  const withProtected = !source && protectedSource && ((task) => {
    const document = editor.document;
    const read = protectedExtractNavigation(document, pages, signal);
    const layerSource = protectedLayerSource && { ...protectedLayerSource,
      pageRefs: pages.map(({ ref }) => ref.kind === 'objectNumber' ? ref.objectNumber : null),
      indices: sizeLimit ? pages.map((_, index) => index + 1) : groups ?
        groups.flatMap(({ first, last }) => Array.from({ length: last - first + 1 }, (_, index) => first + index)) : indices,
    };
    return withProtectedPageExtraction(signal, (prepare) => task(async (bytes, selection) => {
      if (bytes.byteLength > editBytes) throw protectedLayersError();
      const navigation = editor.document === document ? await read(selection) : null;
      signal.throwIfAborted();
      if (layerSource && editor.document !== document) throw protectedLayersError();
      const result = await prepare(bytes, editor.document === document ? navigation : null, selection);
      return { taggedPages: 0, bookmarks: 0, ...result };
    }), layerSource);
  });
  if (!zip && !groups && !sizeLimit) {
    const result = await (withProtected ? withProtected((prepare) => copy(indices, prepare)) :
      copy(indices, source && ((bytes) => runPageTagJob('extract', { bytes, indices, ...preservation }, signal))));
    return { ...result, blob: new Blob([result.bytes], { type: 'application/pdf' }) };
  }

  const totals = { taggedPages: 0, skippedLinks: 0, bookmarks: 0 };
  const exported = [];
  let unverifiedLinks = false;
  async function* resolvedGroups(prepare) {
    const copyRange = (first, last) => copy(Array.from({ length: last - first + 1 }, (_, offset) => first + offset), prepare);
    if (sizeLimit) {
      const filename = pageRangeNames(name, pages.length);
      for await (const { first, last, result } of fitPageGroups(pages.length, sizeLimit, source?.size ?? sourceBytes, copyRange, signal)) {
        yield { first, last, name: filename(first, last), result };
      }
      return;
    }
    const plan = groups ?? indices.map((number) => ({ first: number, last: number, name: pageExtractName(name, [number]) }));
    for (const group of plan) yield { ...group, result: await copyRange(group.first, group.last) };
  }
  async function* members(prepare) {
    for await (const { first, last, name, result } of resolvedGroups(prepare)) {
      for (const key of Object.keys(totals)) totals[key] += result[key];
      unverifiedLinks ||= Boolean(result.unverifiedLinks);
      yield { name, blob: new Blob([result.bytes], { type: 'application/pdf' }) };
      exported.push({ first, last, name, bytes: result.bytes.byteLength });
      progress?.(sizeLimit ? last : exported.length);
    }
  }
  const write = (prepare) => writePdfBatchZip(members(prepare), signal);
  const blob = await (source ? withPageExtraction(preservation, signal, write) : withProtected ? withProtected(write) : write());
  return { ...totals, ...(unverifiedLinks && { unverifiedLinks }), blob, groups: exported };
}
