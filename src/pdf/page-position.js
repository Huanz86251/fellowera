import { intersectArea } from './viewport.js';

function scrollFrame(stage) {
  const { left, top } = stage.getBoundingClientRect();
  return { x: left + stage.clientLeft, y: top + stage.clientTop, width: stage.clientWidth, height: stage.clientHeight };
}

function paperPosition(frame, paper, point) {
  return { x: (point.x - paper.x) / paper.width, y: (point.y - paper.y) / paper.height,
    viewX: point.x - frame.x, viewY: point.y - frame.y };
}

export function readPdfPaperPoint(stage, paper, point) {
  if (!stage || !paper) return null;
  const bounds = paper.getBoundingClientRect();
  return bounds.width && bounds.height ? paperPosition(scrollFrame(stage), bounds, point) : null;
}

export function readPdfPaperCenter(stage, paper) {
  if (!stage || !paper) return null;
  const frame = scrollFrame(stage);
  const bounds = paper.getBoundingClientRect();
  const visible = intersectArea(frame, bounds);
  return visible && paperPosition(frame, bounds, { x: visible.x + visible.width / 2, y: visible.y + visible.height / 2 });
}

export function readPdfPagePosition(stage, current) {
  if (!stage) return null;
  const frame = scrollFrame(stage);
  const visible = [];
  for (const paper of stage.querySelectorAll('[data-pdf-paper]')) {
    const { x, y, width, height } = paper.getBoundingClientRect();
    const area = intersectArea(frame, { x, y, width, height });
    if (area) visible.push({ page: Number(paper.dataset.pdfPaper), x, y, width, height, area, size: area.width * area.height });
  }
  if (!visible.length) return null;
  const largest = visible.reduce((best, page) => page.size > best.size ? page : best);
  const selected = visible.find((paper) => paper.page === current && paper.size >= largest.size / 2) ?? largest;
  return { page: selected.page, ...paperPosition(frame, selected, selected.area) };
}

export function restorePdfPaperPosition(stage, paper, anchor) {
  if (!stage || !paper) return;
  const bounds = paper.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const frame = scrollFrame(stage);
  stage.scrollTo(stage.scrollLeft + bounds.left + anchor.x * bounds.width - frame.x - anchor.viewX,
    stage.scrollTop + bounds.top + anchor.y * bounds.height - frame.y - anchor.viewY);
}

export function restorePdfPagePosition(stage, anchor) {
  restorePdfPaperPosition(stage, stage?.querySelector(`[data-pdf-paper="${anchor.page}"]`), anchor);
}

export function readPdfTextPosition(stage) {
  if (!stage?.clientHeight) return null;
  const frame = scrollFrame(stage);
  for (const block of stage.querySelectorAll('[data-block]')) {
    const { top, bottom, height } = block.getBoundingClientRect();
    if (height && bottom > frame.y && top < frame.y + frame.height) {
      const covered = frame.y - top;
      return { block: block.dataset.block, fraction: Math.max(0, covered / height), gap: Math.max(0, -covered) };
    }
  }
  return null;
}

export function restorePdfTextPosition(stage, anchor) {
  const block = stage?.querySelector(`[data-block="${anchor.block}"]`);
  if (!block) return;
  const { top, height } = block.getBoundingClientRect();
  stage.scrollBy(0, top + height * anchor.fraction - scrollFrame(stage).y - anchor.gap);
}
