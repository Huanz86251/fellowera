import { intersectArea } from './viewport.js';

const paintedCanvases = new WeakMap();
const maxSnapshotEdge = 1024;
const entryPaintLifetimeMs = 750;

export function recordReaderPaint(canvas, pdf, page, ref, viewport) {
  paintedCanvases.set(canvas, { pdf, page, ref: { num: ref?.num, gen: ref?.gen },
    viewBox: [...viewport.viewBox], rotation: viewport.rotation, userUnit: viewport.userUnit });
}

function samePhysicalPage(painted, page) {
  if (!painted || painted.page !== page.index + 1 || painted.ref.gen !== 0 || page.ref?.kind !== 'objectNumber' ||
      !Number.isSafeInteger(painted.ref.num) || painted.ref.num <= 0 || painted.ref.num !== page.ref.objectNumber || painted.rotation !== page.rotation ||
      !Number.isFinite(painted.userUnit) || painted.userUnit <= 0 || painted.userUnit !== (page.userUnit ?? 1)) return false;
  const { left, bottom, right, top } = page.pdfCropBox ?? {};
  const [readerLeft, readerBottom, readerRight, readerTop] = painted.viewBox;
  // PDFium exposes the crop coordinates as float32 values. Keep the comparison exact at that precision.
  const sameCrop = [left, bottom, right, top].every((edge, index) => {
    const readerEdge = painted.viewBox[index];
    return Number.isFinite(edge) && Number.isFinite(readerEdge) &&
      (edge === readerEdge || edge === Math.fround(readerEdge));
  });
  return sameCrop && readerRight > readerLeft && readerTop > readerBottom && right > left && top > bottom &&
    page.size?.width === right - left && page.size?.height === top - bottom;
}

function paintedIntersection(stage, raster) {
  const position = stage.getBoundingClientRect();
  const bounds = raster.getBoundingClientRect();
  const visible = intersectArea({ x: position.left + stage.clientLeft, y: position.top + stage.clientTop,
    width: stage.clientWidth, height: stage.clientHeight }, bounds);
  if (!visible || !raster.width || !raster.height) return null;
  const sx = raster.width / bounds.width;
  const sy = raster.height / bounds.height;
  const scale = Math.min(1, maxSnapshotEdge / Math.max(visible.width, visible.height));
  return {
    input: [(visible.x - bounds.x) * sx, (visible.y - bounds.y) * sy, visible.width * sx, visible.height * sy],
    width: Math.max(1, Math.floor(visible.width * scale)), height: Math.max(1, Math.floor(visible.height * scale)),
  };
}

export function captureEditorEntryPaint({ stage, source, file, doc, page, signal }) {
  if (!stage || !doc || !Number.isSafeInteger(page?.index) || page.index < 0 || signal.aborted || source.file !== file) return null;
  const canvases = stage.querySelectorAll(`[data-pdf-paper="${page.index + 1}"] > canvas`);
  if (canvases.length !== 1) return null;
  const [raster] = canvases;
  const painted = paintedCanvases.get(raster);
  if (!raster.isConnected || painted?.pdf !== source.pdf || !samePhysicalPage(painted, page)) return null;
  const clip = paintedIntersection(stage, raster);
  if (!clip) return null;

  const canvas = raster.ownerDocument.createElement('canvas');
  canvas.width = clip.width;
  canvas.height = clip.height;
  try {
    canvas.getContext('2d').drawImage(raster, ...clip.input, 0, 0, clip.width, clip.height);
  } catch {
    canvas.width = canvas.height = 0;
    return null;
  }
  if (signal.aborted) {
    canvas.width = canvas.height = 0;
    return null;
  }

  const owner = new AbortController();
  const finished = AbortSignal.any([signal, owner.signal]);
  const release = () => owner.abort();
  const timer = setTimeout(release, entryPaintLifetimeMs);
  finished.addEventListener('abort', () => {
    clearTimeout(timer);
    canvas.remove();
    canvas.width = canvas.height = 0;
  }, { once: true });
  return { source, file, doc, page, painted, canvas, signal: finished, release };
}

export function currentEditorEntryPaint(entry, doc, page, revision) {
  return entry && !entry.signal.aborted && revision === 0 && entry.doc === doc && entry.page === page &&
    entry.source.file === entry.file && entry.source.pdf === entry.painted.pdf && samePhysicalPage(entry.painted, page);
}
