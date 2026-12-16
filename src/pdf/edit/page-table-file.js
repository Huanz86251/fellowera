import { pdfRectOf } from '@embedpdf/engine-core/public';
import { PDFHexString, PDFName } from 'pdf-lib';
import { affineBounds, composeAffine, displayedPageFrame, inverseAffine } from '../affine.js';
import { appendOwnedPageObject, eraseOwnedPageObjects, pdfRectangle } from '../page-objects.js';
import { openPageReview } from '../page-removal-safety.js';
import { pdfCopyByteLimit } from '../pdf-copy-worker.js';
import { prunePdfObjects } from '../pdf-object-graph.js';
import { saveRewritablePdf } from '../rewritable-pdf.js';
import { movePlacedTableTags, placedTableTags, placedTableTree, planPlacedTableTags, removePlacedTableTags, writePlacedTableTags } from './page-table-tags.js';
import { tableAppearance } from './table-appearance.js';
import { pageTables, storeTableDesign, tableFitsScope, tableMarker, tableNativeBox, tablePrefix } from './table-data.js';
import { tableSpec } from './table-spec.js';

const name = PDFName.of;
const extent = ([left, bottom, right, top]) => ({ width: right - left, height: top - bottom });

function requestedBox(rect, frame) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) throw new Error('Choose a place on the page for the table.');
  const bounds = pdfRectOf(rect, tableNativeBox(frame.bounds));
  const { left, bottom, right, top } = bounds;
  const clipped = [Math.max(left, frame.bounds[0]), Math.max(bottom, frame.bounds[1]), Math.min(right, frame.bounds[2]), Math.min(top, frame.bounds[3])];
  const { width, height } = extent(clipped);
  if (width < 4 || height < 4) throw new Error('Choose a larger rectangle for the table.');
  return clipped;
}

function fittedMatrix(from, to, center) {
  const source = extent(from), target = extent(to);
  const scale = Math.min(target.width / source.width, target.height / source.height);
  return [scale, 0, 0, scale, to[0] - from[0] * scale + (center ? (target.width - source.width * scale) / 2 : 0),
    to[3] - from[3] * scale - (center ? (target.height - source.height * scale) / 2 : 0)];
}

async function embedTable(pdf, design, prepared, signal, base, roles) {
  const { blob, cells } = !roles && prepared ? { blob: prepared } : await tableAppearance(design, signal, base, { roles });
  const [embedded] = await pdf.embedPdf(await blob.arrayBuffer(), [0]);
  await embedded.embed();
  signal.throwIfAborted();
  const form = pdf.context.lookup(embedded.ref);
  form.dict.set(tableMarker, name('Artwork1'));
  storeTableDesign(form, design);
  const box = pdfRectangle(form.dict.lookup(name('BBox')));
  if (!box || extent(box).width <= 0 || extent(box).height <= 0) throw new Error('The table artwork has no readable dimensions.');
  return { ref: embedded.ref, box, cells };
}

export async function pageTableTask(bytes, { pageIndex, change, base }, signal = new AbortController().signal) {
  const opened = await openPageReview(bytes);
  if (opened.status !== 'ready') return opened;
  const { pdf } = opened, page = pdf.getPages()[pageIndex];
  if (!page) throw new Error('The table page is no longer available.');
  const frame = displayedPageFrame(page);
  const tables = pageTables(page, frame);
  if (!change) return { status: 'ready', tables: tables.map(({ id, spec, rect }) => ({ id, spec, rect })) };
  const { action } = change;
  const matches = change.id ? tables.filter(({ id }) => id === change.id) : [];
  if (action !== 'place' && matches.length !== 1) throw new Error('The table has changed. Select it again.');
  const current = matches[0];
  const tree = placedTableTree(pdf);
  const native = current && placedTableTags(tree, page, current.formRef, current.form.dict);
  let id = current?.id;
  if (action === 'remove') {
    if (native) removePlacedTableTags(native);
    eraseOwnedPageObjects(page, [current]);
    id = undefined;
  } else {
    const design = action === 'frame' ? current.spec : tableSpec(change.design);
    if (!design) throw new Error('Review the table cells and formatting.');
    const plan = action !== 'frame' && tree ? planPlacedTableTags(native, current?.spec, design, change.origins) : null;
    const art = action === 'frame' ? { box: current.box, ref: current.formRef } :
      await embedTable(pdf, design, change.artwork, signal, base, plan?.roles);
    let matrix;
    if (action === 'place') {
      const box = affineBounds(frame.transform, requestedBox(change.rect, frame));
      matrix = composeAffine(inverseAffine(frame.transform), fittedMatrix(art.box, box, true));
      id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    } else if (action === 'frame') {
      matrix = composeAffine(fittedMatrix(current.native, requestedBox(change.rect, frame), true), current.matrix);
      if (!tableFitsScope(current, matrix)) return { status: 'outside-artwork' };
    } else if (action === 'edit') {
      const inTable = fittedMatrix(art.box, current.box, false);
      matrix = composeAffine(current.matrix, inTable);
    } else throw new Error('Unknown table operation.');
    if (plan) writePlacedTableTags(pdf, page, pageIndex, native, art.ref, matrix, art.cells, plan);
    else if (native) movePlacedTableTags(native, current.matrix, matrix);
    const settings = pdf.context.register(PDFHexString.fromText(JSON.stringify({ id })));
    const localMatrix = current?.toLocal ? composeAffine(current.toLocal, matrix) : matrix;
    appendOwnedPageObject(page, { marker: tableMarker, prefix: tablePrefix, ref: art.ref, matrix: localMatrix, settings, replace: current });
  }
  prunePdfObjects(pdf.context);
  const result = await saveRewritablePdf(pdf);
  signal.throwIfAborted();
  return result.byteLength > pdfCopyByteLimit ? { status: 'too-large' } : { status: 'ready', bytes: result, selected: id };
}
