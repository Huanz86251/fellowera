import { pageBoxOf } from '@embedpdf/engine-core/public';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString } from 'pdf-lib';
import { affineBounds, composeAffine, displayedPageFrame, inverseAffine } from '../affine.js';
import { contentOperations, contentText, contentTokens } from '../content-stream.js';
import { contentReferences, ownedPageObjects, pdfRectangle } from '../page-objects.js';
import { taggedPageObjects } from '../tagged-page-objects.js';
import { decodePdfTextString } from '../pdf-object-graph.js';
import { overlapArea } from '../viewport.js';
import { tableSpec } from './table-spec.js';

const name = PDFName.of;
export const tableMarker = name('StrataTable');
export const tablePrefix = 'StrataTable';
const pieceInfo = name('PieceInfo');
const validId = (id) => typeof id === 'string' && /^[\da-f]{32}$/u.test(id);
export const tableNativeBox = ([left, bottom, right, top]) => ({ left, bottom, right, top });
const artDigest = (form) => bytesToHex(sha256(new TextEncoder().encode(contentText([form], 512 * 1024))));

export function tableDesign(form) {
  const privateData = form.dict.lookup(pieceInfo)?.lookup?.(tableMarker)?.lookup?.(name('Private'));
  if (!(privateData instanceof PDFHexString)) return null;
  try {
    const text = decodePdfTextString(privateData);
    if (text.length > 32_768) return null;
    const { version, artwork, design } = JSON.parse(text);
    return version === 1 && artwork === artDigest(form) ? tableSpec(design) : null;
  } catch { return null; }
}

export function storeTableDesign(form, design) {
  const { context } = form.dict;
  const modified = PDFString.fromDate(new Date());
  form.dict.set(pieceInfo, context.obj({ StrataTable: { LastModified: modified,
    Private: PDFHexString.fromText(JSON.stringify({ version: 1, artwork: artDigest(form), design })) } }));
  form.dict.set(name('LastModified'), modified);
}

const identity = [1, 0, 0, 1, 0, 0];
const scopeStreamLimit = 512;

function scopeOperands(operands, count) {
  return operands.length === count && operands.every(({ value }) => /^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(value)) ?
    operands.map(({ value }) => Number(value)) : null;
}

function paperScope(stream) {
  if (!(stream instanceof PDFRawStream) || stream.getContentsSize() > scopeStreamLimit) return null;
  try {
    // The paper writer encloses the previous contents with this own-stream transform and rectangle clip.
    const operations = [...contentOperations(contentText([stream], scopeStreamLimit))];
    if (operations.length !== 5 || operations.some(({ value }, index) => value !== ['q', 'cm', 're', 'W', 'n'][index]) ||
        [0, 3, 4].some((index) => operations[index].operands.length)) return null;
    const matrix = scopeOperands(operations[1].operands, 6);
    const rect = scopeOperands(operations[2].operands, 4);
    if (!matrix?.every(Number.isFinite) || !rect?.every(Number.isFinite) || rect[2] <= 0 || rect[3] <= 0) return null;
    const [x, y, width, height] = rect;
    return { matrix, crop: [x, y, x + width, y + height] };
  } catch {
    return null;
  }
}

function tableScopes(page, records) {
  if (!records.length) return null;
  const { context } = page.node;
  const refs = contentReferences(page), streams = refs.map((ref) => context.lookup(ref));
  const wrappers = streams.map(paperScope);
  if (!wrappers.some(Boolean)) return null;

  const targets = new Set(records.map(({ ref }) => ref));
  const starts = [];
  const content = contentText(streams, undefined, '\n', (index, start) => {
    if (targets.has(refs[index]) || wrappers[index]) starts.push({ index, start });
  });
  const positions = new Map(), clips = new Map();
  for (const { index, start } of starts) {
    const token = contentTokens(content, start).next().value;
    if (token?.value !== 'q') throw new Error('The table drawing scope could not be verified.');
    if (targets.has(refs[index])) positions.set(token.at, refs[index]);
    if (wrappers[index]) clips.set(token.at, wrappers[index]);
  }
  const graphics = [], scopes = new Map();
  let state = { matrix: identity, clips: [] };
  for (const { value, operands, start } of contentOperations(content)) {
    const target = positions.get(start);
    if (target) scopes.set(target, scopes.has(target) ? null : state);
    if (value === 'q') {
      if (graphics.length >= 256) throw new Error('The table drawing scope is too deep.');
      graphics.push(state);
      const clip = clips.get(start);
      if (clip) {
        const inverse = inverseAffine(composeAffine(state.matrix, clip.matrix));
        if (!inverse?.every(Number.isFinite)) throw new Error('The table drawing scope could not be verified.');
        state = { ...state, clips: [...state.clips, { crop: clip.crop, inverse }] };
      }
    } else if (value === 'Q') {
      state = graphics.pop();
      if (!state) throw new Error('The table drawing scope could not be verified.');
    } else if (value === 'cm') {
      const matrix = scopeOperands(operands, 6);
      if (!matrix?.every(Number.isFinite)) throw new Error('The table drawing scope could not be verified.');
      state = { ...state, matrix: composeAffine(state.matrix, matrix) };
    }
  }
  if (graphics.length) throw new Error('The table drawing scope could not be verified.');
  return scopes;
}

export function tableFitsScope(table, matrix) {
  return table.clips.every(({ crop, inverse }) => {
    const bounds = affineBounds(composeAffine(inverse, matrix), table.box);
    return bounds[0] >= crop[0] - .001 && bounds[1] >= crop[1] - .001 &&
      bounds[2] <= crop[2] + .001 && bounds[3] <= crop[3] + .001;
  });
}

export function pageTables(page, frame = displayedPageFrame(page)) {
  const crop = tableNativeBox(frame.bounds);
  const records = ownedPageObjects(page, tableMarker, tablePrefix);
  const scopes = tableScopes(page, records);
  return records.flatMap((record) => {
    const { id } = record.settings ?? {};
    const spec = tableDesign(record.form);
    const box = pdfRectangle(record.form.dict.lookup(name('BBox')));
    const scope = scopes?.get(record.ref);
    if (scopes && !scope) return [];
    const matrix = scope ? composeAffine(scope.matrix, record.matrix) : record.matrix;
    const toLocal = scope && inverseAffine(scope.matrix);
    if (!validId(id) || !spec || !box || !(record.formRef instanceof PDFRef) || !matrix.every(Number.isFinite) ||
        !inverseAffine(matrix) || scope && !toLocal?.every(Number.isFinite)) return [];
    const native = affineBounds(matrix, box);
    const rect = pageBoxOf(tableNativeBox(native), crop);
    if (rect.width <= 0 || rect.height <= 0 || !Object.values(rect).every(Number.isFinite)) return [];
    return [{ ...record, id, spec, box, matrix, native, rect, toLocal, clips: scope?.clips ?? [] }];
  });
}

export function stripRedactedTableData(page, boxes) {
  const forms = [...taggedPageObjects(page)].flatMap((form) => {
    const data = form.lookup(pieceInfo);
    return data instanceof PDFDict && data.has(tableMarker) ? [{ form, data }] : [];
  });
  if (!forms.length) return;
  const placements = new Map();
  let visible = [];
  try { visible = pageTables(page); } catch { /* Forget the layout data if the page frame is unreadable. */ }
  for (const { form, rect } of visible) {
    const missed = boxes && !boxes.some((box) => overlapArea(rect, box) > 0);
    placements.set(form.dict, Boolean(missed) && placements.get(form.dict) !== false);
  }
  for (const { form, data } of forms) {
    if (placements.get(form) === true) continue;
    const retained = data.clone(form.context);
    retained.delete(tableMarker);
    if (retained.keys().length) form.set(pieceInfo, retained);
    else form.delete(pieceInfo);
  }
}
