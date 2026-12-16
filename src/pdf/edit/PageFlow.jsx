import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '../../shared/locale.jsx';
import { PageThumbnail } from './PageThumbnail.jsx';
import { pageKey } from './session.js';

const gap = 16;
export function editPaperSize(page, viewport, fit, zoom) {
  const sideways = page.rotation % 180 !== 0;
  const paperWidth = (sideways ? page.size.height : page.size.width) * 96 / 72;
  const aspect = sideways ? page.size.height / page.size.width : page.size.width / page.size.height;
  const fitted = fit === 'width' ? viewport.width - 2 : fit === 'actual' ? paperWidth :
    Math.min(viewport.width, viewport.height * aspect) - 2;
  const width = Math.max(12, fitted) * zoom;
  return { width, height: width / aspect, paperWidth, sideways };
}

// Editor page sizes and rotations are known before decoding. Keep a stable
// scroll range even when a wheel event skips a large group of unpainted pages.
function arrange(pages, viewport, fit, zoom) {
  let top = 0;
  const rows = pages.map((page) => {
    const { width, height } = editPaperSize(page, viewport, fit, zoom);
    const row = { page, top, width, height };
    top += height + gap;
    return row;
  });
  return { rows, height: top - gap };
}

function at(rows, y) {
  let left = 0, right = rows.length;
  while (left + 1 < right) {
    const middle = Math.floor((left + right) / 2);
    if (rows[middle].top - gap / 2 <= y) left = middle;
    else right = middle;
  }
  return left;
}

export function useEditPageFlow({ container, pages, page, viewport, fit, zoom, continuous, pick, locked, gesture }) {
  const flow = useMemo(() => continuous && pages.length > 1 && viewport.width && viewport.height ?
    arrange(pages, viewport, fit, zoom) : null, [continuous, pages, viewport, fit, zoom]);
  const row = flow?.rows[page.index];
  const previous = useRef(null);
  const scrolling = useRef(null);
  const restored = useRef(null);
  const [range, setRange] = useState(null);
  const deferred = useRef(false);
  const settling = useRef(null);
  const lead = useRef(0);
  const [moving, setMoving] = useState(false);
  useLayoutEffect(() => () => clearTimeout(settling.current), []);

  function observe(stage, follow) {
    if (!flow) return;
    const start = stage.scrollTop;
    const end = start + viewport.height;
    const { rows } = flow;
    // During a fast pass, give the next small preview one more page of
    // decoding time. Drop that extra row as soon as movement settles.
    const first = Math.max(0, at(rows, start) - 1 + Math.min(0, lead.current));
    const last = Math.min(rows.length, at(rows, end) + 2 + Math.max(0, lead.current));
    if (first !== range?.first || last !== range?.last) setRange({ first, last });
    if (!follow || (restored.current !== null && Math.abs(start - restored.current) < 1)) return;
    deferred.current = Boolean(locked || gesture.current);
    if (deferred.current) return;
    restored.current = null;
    const index = start <= 1 ? 0 : start + stage.clientHeight >= stage.scrollHeight - 1 ? rows.length - 1 :
      at(rows, (start + end) / 2);
    // Let the small, already visible preview carry a passing page. Avoid
    // competing full-size decodes for every row during a sustained wheel run.
    if (index !== page.index || settling.current || lead.current) {
      clearTimeout(settling.current);
      settling.current = setTimeout(() => { settling.current = null; setMoving(false); }, 100);
      setMoving(true);
    }
    if (index !== page.index) activate(rows[index].page, true);
  }
  function activate(target, fromScroll = false) {
    if (locked || gesture.current) return;
    if (!fromScroll) {
      clearTimeout(settling.current);
      settling.current = null;
      setMoving(false);
    }
    if (target === page) return;
    scrolling.current = target;
    pick(target, true);
  }

  useLayoutEffect(() => {
    if (!viewport.width || !viewport.height) return;
    const stage = container.current;
    const old = previous.current;
    const top = row?.top ?? 0;
    const height = row?.height ?? editPaperSize(page, viewport, fit, zoom).height;
    const key = pageKey(page.ref);
    let resizeAnchor = null;
    if (!old || old.key !== key) {
      if (scrolling.current !== page) stage.scrollTop = top;
      // A wider adjacent paper can keep a horizontal scrollbar available even
      // when the new, narrower active paper would otherwise be off screen.
      if (row) stage.scrollLeft = Math.sign(stage.scrollLeft) * Math.min(Math.abs(stage.scrollLeft),
        Math.max(0, row.width - viewport.width));
    } else if ((row || old.continuous) && (old.top !== top || old.height !== height || old.viewport.height !== viewport.height)) {
      // Explicit magnification also restores the horizontal paper anchor in Canvas.
      // A short last page can only partly satisfy a position on a narrow screen.
      // Keep the original paper point through the resize, including a pinned page start.
      const resizing = row && old.continuous && old.viewport !== viewport;
      const anchor = (resizing ? old.resizeAnchor : null) ?? (Math.abs(old.offset) < 1 ? 'start' :
        (old.offset + old.viewport.height / 2) / old.height);
      if (resizing) resizeAnchor = anchor;
      stage.scrollTop = top + (anchor === 'start' ? 0 : anchor * height - viewport.height / 2);
    }
    previous.current = { key, top, height, viewport, continuous: Boolean(row), offset: stage.scrollTop - top,
      clientWidth: stage.clientWidth, clientHeight: stage.clientHeight, resizeAnchor };
    scrolling.current = null;
    restored.current = deferred.current ? null : stage.scrollTop;
    observe(stage, false);
  }, [flow, page, viewport, fit, zoom]);

  useLayoutEffect(() => {
    if (!moving && lead.current) {
      lead.current = 0;
      observe(container.current, false);
    }
  }, [moving]);

  function followScroll() {
    const stage = container.current;
    const old = previous.current;
    if (old) {
      // The browser may clamp scrollTop against the old rows before ResizeObserver
      // updates the viewport. That scroll must not change the active page.
      if (row && (stage.clientWidth !== old.clientWidth || stage.clientHeight !== old.clientHeight)) return;
      const offset = stage.scrollTop - old.top;
      const delta = offset - old.offset;
      if (flow && Math.abs(delta) > viewport.height * .4) lead.current = Math.sign(delta);
      if (Math.abs(delta) >= 1) old.resizeAnchor = null;
      old.offset = offset;
    }
    observe(stage, true);
  }
  useLayoutEffect(() => {
    if (!locked && deferred.current) followScroll();
  }, [locked]);

  return {
    row, height: flow?.height, onScroll: followScroll, activate, moving: Boolean(row && moving),
    visible: flow && range ? flow.rows.slice(range.first, range.last) : [],
  };
}

export function NearbyPaper({ row, doc, preview, revision, onVisit, disabled, initialBlob, imageDrop }) {
  const { t, formatNumber } = useLanguage();
  const { page, width, height, top } = row;
  const start = useRef(null);
  function point(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.x) / rect.width, y: (event.clientY - rect.y) / rect.height };
  }
  return <button className="edit-neighbor" {...imageDrop} type="button" tabIndex={-1} disabled={disabled}
    aria-label={t('第 {page} 页预览', 'Preview of page {page}', { page: formatNumber(page.index + 1) })}
    style={{ top, width, height }} onPointerDown={(event) => { start.current = point(event); }}
    onPointerCancel={() => { start.current = null; }} onClick={(event) => {
      onVisit(page, event.detail && start.current ? { start: start.current, end: point(event) } : null);
      start.current = null;
    }}>
    <PageThumbnail doc={doc} page={page} width={Math.max(12, Math.ceil(Math.min(384, width, 512 * width / height)))} revision={revision} preview={preview} initialBlob={initialBlob} eager />
  </button>;
}
