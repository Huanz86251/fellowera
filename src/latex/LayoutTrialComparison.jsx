import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { comparisonScale } from '../pdf/comparison-preview.js';
import { pagePng } from '../pdf/engine.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Loader, Segmented, useBlobUrl } from '../shared/ui.jsx';
import { layoutBlockPositions } from './ColumnsDialog.jsx';
import { openCompiledPdf } from './compiledPdf.js';
import { syncTeXViewportBox } from './synctex.js';
import { previewCenter, scrollToPreviewCenter } from './viewPreferences.js';

const magnifications = [100, 150, 200, 300, 400];

function visibleRegion(page, sheet) {
  const view = page.getViewport({ scale: 1 });
  const frame = syncTeXViewportBox(view, sheet.frame);
  const ink = syncTeXViewportBox(view, sheet.bounds);
  const x = Math.max(0, ink.left - 14);
  const y = Math.max(0, ink.top - 8);
  const width = Math.min(view.width, ink.left + ink.width + 14) - x;
  const height = Math.min(view.height, ink.top + ink.height + 8) - y;
  if (width <= 0 || height <= 0) throw new Error('The layout lies outside the visible PDF page.');

  const anchorX = Math.min(x + width, Math.max(x, frame.left));
  const anchorY = Math.min(y + height, Math.max(y, frame.top));
  const overhang = [];
  for (const bounds of sheet.overhang) {
    const mark = syncTeXViewportBox(view, bounds);
    const left = Math.max(mark.left, x);
    const top = Math.max(mark.top, y);
    const right = Math.min(mark.left + mark.width, x + width);
    const bottom = Math.min(mark.top + mark.height, y + height);
    if (right > left && bottom > top) overhang.push({ left, top, width: right - left, height: bottom - top });
  }
  return { page, area: { x, y, width, height }, anchorX, anchorY, overhang };
}

async function renderPair(readers, pair, signal) {
  const pages = await Promise.all([readers.before.page(pair.before.page), readers.after.page(pair.after.page)]);
  const regions = [visibleRegion(pages[0], pair.before), visibleRegion(pages[1], pair.after)];
  // Use the same origin and physical scale even if the two pages clip at different edges.
  const left = Math.min(...regions.map(({ area, anchorX }) => area.x - anchorX));
  const top = Math.min(...regions.map(({ area, anchorY }) => area.y - anchorY));
  const width = Math.max(...regions.map(({ area, anchorX }) => area.x + area.width - anchorX)) - left;
  const height = Math.max(...regions.map(({ area, anchorY }) => area.y + area.height - anchorY)) - top;
  const size = { width, height };
  const scale = comparisonScale(size, 2200);
  const canvas = document.createElement('canvas');
  const images = [];
  try {
    for (const { page, area, anchorX, anchorY, overhang } of regions) {
      const originX = anchorX + left;
      const originY = anchorY + top;
      const blob = await pagePng(page, canvas, scale, signal, undefined, undefined, undefined, area);
      const image = { left: area.x - originX, top: area.y - originY, width: area.width, height: area.height };
      const marks = overhang.map((mark) => ({
        ...mark, left: mark.left - originX, top: mark.top - originY,
      }));
      images.push({ blob, image, marks });
    }
    return { size, images };
  } finally { canvas.width = canvas.height = 0; }
}

function regionStyle(region, size) {
  return {
    left: 100 * region.left / size.width + '%',
    top: 100 * region.top / size.height + '%',
    width: 100 * region.width / size.width + '%',
    height: 100 * region.height / size.height + '%',
  };
}

function TrialPane({ title, page, image, url, size, scale, active, elementRef, onScroll }) {
  const { t } = useLanguage();
  const caption = t('{title} · 第 {page} 页', '{title} · page {page}', { title, page });
  return <figure className="latex-fit-pane" data-active={active}>
    <figcaption>{caption}</figcaption>
    <div className="latex-fit-scroll" role="region" aria-label={caption} tabIndex={0} ref={elementRef} onScroll={onScroll}>
      <div className="latex-fit-paper" style={{ width: scale + '%', aspectRatio: size.width / size.height }}>
        <img src={url} draggable={false} alt={caption} style={regionStyle(image.image, size)} />
        {image.marks.map((mark, index) => <span aria-hidden="true" key={index} className="latex-pdf-layout-overflow"
          style={regionStyle(mark, size)} />)}
      </div>
    </div>
  </figure>;
}

export function LayoutTrialComparison({ original, candidate, review, count }) {
  const { t } = useLanguage();
  const [active, setActive] = useState(review.initial);
  const [side, setSide] = useState('after');
  const [zoom, setZoom] = useState(0);
  const [readers, setReaders] = useState(null);
  const [rendered, setRendered] = useState(null);
  const [error, setError] = useState('');
  const beforePane = useRef(null);
  const afterPane = useRef(null);
  const center = useRef({ x: 0.5, y: 0 });
  const positioned = useRef(new WeakMap());
  const pair = review.pairs[active];
  const picture = rendered?.pair === pair ? rendered : null;
  const beforeUrl = useBlobUrl(picture?.images[0].blob);
  const afterUrl = useBlobUrl(picture?.images[1].blob);
  const ready = Boolean(beforeUrl && afterUrl);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const password = () => {
      setError('The trial comparison encountered a password-protected document.');
      controller.abort();
    };
    const before = openCompiledPdf(original.pdf, signal, password);
    const after = openCompiledPdf(candidate.pdf, signal, password);
    Promise.all([before.info, after.info]).then(() => { if (!signal.aborted) setReaders({ before, after }); })
      .catch((failure) => { if (!signal.aborted) setError(failure.message); });
    return () => { controller.abort(); before.close(); after.close(); };
  }, [original, candidate]);

  useEffect(() => {
    if (!readers) return;
    const controller = new AbortController();
    setError('');
    renderPair(readers, pair, controller.signal).then((result) => {
      if (!controller.signal.aborted) setRendered({ pair, ...result });
    }).catch((failure) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [readers, pair]);

  function position(view) {
    if (!view?.clientWidth) return;
    scrollToPreviewCenter(view, center.current);
    positioned.current.set(view, [view.scrollLeft, view.scrollTop]);
  }

  function syncScroll(event) {
    const view = event.currentTarget;
    if (!view.clientWidth) return;
    const expected = positioned.current.get(view);
    if (expected && expected[0] === view.scrollLeft && expected[1] === view.scrollTop) return;
    center.current = previewCenter(view, center.current);
    position(view === beforePane.current ? afterPane.current : beforePane.current);
  }

  useLayoutEffect(() => {
    if (!ready) return;
    const move = () => { position(beforePane.current); position(afterPane.current); };
    move();
    const observer = new ResizeObserver(move);
    observer.observe(beforePane.current);
    observer.observe(afterPane.current);
    return () => observer.disconnect();
  }, [ready, zoom, side, picture]);

  function changePair(index) {
    if (index === active) return;
    center.current = { x: 0.5, y: 0 };
    setActive(index);
  }

  function resetZoom() {
    center.current = { x: 0.5, y: 0 };
    setZoom(0);
    position(beforePane.current);
    position(afterPane.current);
  }

  const scale = magnifications[zoom];
  const before = t('调整前', 'Before');
  const after = t('试排后', 'After trial');
  const parts = review.pairs.map(({ row, cell }, index) => ({ id: index,
    label: row ? t('第 {row} 排', 'Row {row}', { row }) : layoutBlockPositions(t, count)[cell],
  }));

  return <section className="latex-fit-comparison" aria-label={t('试排前后对照', 'Trial comparison')}>
    <div className="latex-fit-tools">
      {parts.length > 1 && <Segmented label={t('对照位置', 'Compare layout rows')} items={parts} value={active} onChange={changePair} />}
      <div className="latex-fit-sides">
        <Segmented label={t('对照版本', 'Compare versions')} value={side} onChange={setSide}
          items={[{ id: 'before', label: before }, { id: 'after', label: after }]} />
      </div>
      <div className="latex-fit-zoom" role="group" aria-label={t('对照缩放', 'Comparison zoom')}>
        <IconButton icon={Minus} label={t('缩小对照', 'Zoom comparison out')} disabled={!ready || zoom === 0} onClick={() => setZoom(zoom - 1)} />
        <output>{scale}%</output>
        <IconButton icon={Plus} label={t('放大对照', 'Zoom comparison in')} disabled={!ready || zoom === magnifications.length - 1} onClick={() => setZoom(zoom + 1)} />
        <Button disabled={!ready} onClick={resetZoom}>{t('适合宽度', 'Fit width')}</Button>
      </div>
    </div>
    {error ? <p className="error-text" role="alert"><FailureMessage failure={error} /></p> : ready ? <div className="latex-fit-panes">
      <TrialPane title={before} page={pair.before.page} image={picture.images[0]} url={beforeUrl} size={picture.size}
        active={side === 'before'} scale={scale} elementRef={beforePane} onScroll={syncScroll} />
      <TrialPane title={after} page={pair.after.page} image={picture.images[1]} url={afterUrl} size={picture.size}
        active={side === 'after'} scale={scale} elementRef={afterPane} onScroll={syncScroll} />
    </div> : <Loader>{t('正在绘制对照页…', 'Rendering the comparison…')}</Loader>}
  </section>;
}
