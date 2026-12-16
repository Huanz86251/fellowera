const evidenceGap = 8;
const minimumPanelHeight = 96;

export function placeEvidencePanel(viewport, panel, highlights) {
  const gap = evidenceGap;
  const left = Math.max(viewport.left, panel.left);
  const right = Math.min(viewport.right, panel.right);
  if (right <= left) return null;
  const overlapping = highlights.filter(rect => rect.right > left && rect.left < right &&
    rect.bottom > viewport.top && rect.top < viewport.bottom && rect.width > 0 && rect.height > 0);
  if (!overlapping.some(rect => rect.bottom + gap > panel.top && rect.top - gap < panel.top + panel.height)) return null;

  const upper = Math.max(panel.top, viewport.top + gap);
  const lower = viewport.bottom - gap;
  const above = Math.max(0, Math.min(...overlapping.map(rect => rect.top)) - gap - upper);
  const belowTop = Math.max(upper, Math.max(...overlapping.map(rect => rect.bottom)) + gap);
  const below = Math.max(0, lower - belowTop);
  const useBelow = below >= panel.height || below > above;
  const height = Math.min(panel.height, useBelow ? below : above);
  if (height < Math.min(panel.height, minimumPanelHeight)) return null;
  return { top: useBelow ? belowTop : upper, height };
}

export function keepEvidencePanelClear(panel, page) {
  const preview = panel.closest('.latex-preview');
  const stage = preview?.querySelector('.latex-stage');
  const toolbar = panel.offsetParent;
  if (!stage || !toolbar) return;
  const window = panel.ownerDocument.defaultView;
  const sheetSelector = '.latex-paper[data-page="' + page + '"]';
  const markSelector = '.latex-pdf-highlight[data-cloud-passage-evidence="true"]';
  let sheet;
  let frame = null;
  let translation = 0;
  let blockSize = '';

  // Only reveal an explicitly opened record. Preserve the quote on first open
  // and scroll this panel alone so the PDF stays on the highlighted sentence.
  let expanding = null;
  function rememberExpansion(event) {
    const record = event.target.closest('summary')?.parentElement;
    if (record?.matches('details:not([open])')) expanding = record;
  }
  function revealExpansion() {
    const record = expanding;
    expanding = null;
    if (!record?.open || !panel.contains(record)) return;
    const style = window.getComputedStyle(panel);
    const top = panel.getBoundingClientRect().top + panel.clientTop;
    const header = parseFloat(style.scrollPaddingBlockStart) || 0;
    const bounds = record.getBoundingClientRect();
    const available = top + panel.clientHeight - evidenceGap;
    const shift = Math.min(bounds.top - top - header - evidenceGap, bounds.bottom - available);
    if (shift > 0) panel.scrollTop += Math.ceil(shift);
  }

  function schedule() {
    if (frame === null) frame = window.requestAnimationFrame(update);
  }
  const changes = new window.MutationObserver(schedule);
  const sizes = new window.ResizeObserver(schedule);

  function update() {
    frame = null;
    const nextSheet = stage.querySelector(sheetSelector);
    if (nextSheet !== sheet) {
      if (sheet) sizes.unobserve(sheet);
      sheet = nextSheet;
      changes.disconnect();
      changes.observe(stage.firstElementChild ?? stage, { childList: true });
      if (sheet) {
        sizes.observe(sheet);
        changes.observe(sheet, { childList: true, attributes: true, attributeFilter: ['data-rendered'] });
      }
    }
    const marks = sheet?.querySelectorAll(markSelector);
    if (!marks?.length) return revealExpansion();
    const box = panel.getBoundingClientRect();
    const normalTop = box.top - translation;
    const maxHeight = parseFloat(window.getComputedStyle(panel).maxHeight) || Infinity;
    const height = Math.min(maxHeight, panel.scrollHeight + panel.offsetHeight - panel.clientHeight);
    const stageBox = stage.getBoundingClientRect();
    const visibleTop = stageBox.top + stage.clientTop;
    const left = stageBox.left + stage.clientLeft;
    const placement = placeEvidencePanel({
      top: Math.max(0, visibleTop), bottom: Math.min(window.innerHeight, visibleTop + stage.clientHeight),
      left, right: left + stage.clientWidth,
    }, { top: normalTop, left: box.left, right: box.right, height },
    Array.from(marks, node => node.getBoundingClientRect()));
    const nextTranslation = placement ? Math.round(placement.top - normalTop) : 0;
    const nextBlockSize = placement && placement.height < height ? Math.floor(placement.height) + 'px' : '';
    if (nextTranslation !== translation) {
      translation = nextTranslation;
      panel.style.translate = translation ? '0 ' + translation + 'px' : '';
    }
    if (nextBlockSize !== blockSize) {
      blockSize = nextBlockSize;
      panel.style.blockSize = blockSize;
    }
    revealExpansion();
  }

  for (const element of [stage, toolbar, panel]) sizes.observe(element);
  stage.addEventListener('scroll', schedule, { passive: true });
  preview.addEventListener('scroll', schedule, { passive: true });
  panel.addEventListener('click', rememberExpansion, true);
  panel.addEventListener('toggle', schedule, true);
  window.addEventListener('resize', schedule);
  update();

  return () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    changes.disconnect();
    sizes.disconnect();
    stage.removeEventListener('scroll', schedule);
    preview.removeEventListener('scroll', schedule);
    panel.removeEventListener('click', rememberExpansion, true);
    panel.removeEventListener('toggle', schedule, true);
    window.removeEventListener('resize', schedule);
    if (translation) panel.style.translate = '';
    if (blockSize) panel.style.blockSize = '';
  };
}
