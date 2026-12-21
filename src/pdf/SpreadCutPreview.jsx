import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useBlobUrl } from '../shared/ui.jsx';
import { comparisonScale } from './comparison-preview.js';
import { pagePng } from './engine.js';
import { spreadPosition } from './spread-plan.js';

export function SpreadCutPreview({ opened, row, dimensions, axis, reverse, disabled, signal, change, progress }) {
  const { formatNumber, t } = useLanguage();
  const [picture, setPicture] = useState(null), [attempt, setAttempt] = useState(0);
  const paper = useRef(null), drag = useRef(null);
  const current = picture?.number === row.number ? picture : null;
  const url = useBlobUrl(current?.blob);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController(), lifetime = AbortSignal.any([signal, controller.signal]);
    const canvas = document.createElement('canvas');
    let page;
    (async () => {
      page = await opened.page(row.number);
      const size = page.getViewport({ scale: 1 });
      const blob = await pagePng(page, canvas, comparisonScale(size, 1400), lifetime);
      if (!lifetime.aborted) setPicture({ number: row.number, blob });
    })().catch((error) => { if (!lifetime.aborted) setPicture({ number: row.number, error: error.message }); })
      .finally(() => { page?.cleanup(); canvas.width = canvas.height = 0; });
    return () => controller.abort();
  }, [opened, row.number, signal, attempt]);

  useEffect(() => { drag.current = null; }, [row.number, axis]);

  function pointerPosition(event) {
    const box = paper.current.getBoundingClientRect();
    return axis === 'vertical' ? (event.clientX - box.left) / box.width * 100 : (event.clientY - box.top) / box.height * 100;
  }
  function start(event) {
    if (disabled || drag.current || event.button !== 0) return;
    const position = pointerPosition(event);
    if (!Number.isFinite(position)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, offset: position - row.cut, page: row.number, axis };
  }
  function move(event) {
    const active = drag.current;
    if (disabled || active?.pointer !== event.pointerId || active.page !== row.number || active.axis !== axis) return;
    const position = pointerPosition(event);
    const next = spreadPosition(position - active.offset);
    if (Number.isFinite(next) && next !== row.cut) change(next);
  }
  function end(event) {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  }
  if (current?.error) return <div><p role="alert" className="error-text"><FailureMessage failure={current.error} /></p>
    <Button onClick={() => { setPicture(null); setAttempt(attempt + 1); }}>{t('重试原页预览', 'Retry source preview')}</Button></div>;
  return <div className="spread-cut-stage">
    {!url ? <Loader value={progress?.value} max={progress?.max} phase={progress?.phase}>{opened ?
      t('正在绘制原始页面…', 'Rendering source page…') : t('正在读取 PDF…', 'Reading the PDF…')}</Loader> :
      <div className={'spread-paper ' + axis} ref={paper} dir="ltr"
        style={{ '--paper-aspect': dimensions.width / dimensions.height, '--split-position': row.cut + '%' }}>
        <img src={url} draggable={false} alt={t('原始 PDF 第 {page} 页', 'Source PDF page {page}', { page: formatNumber(row.number) })} />
        {row.split && <>
          <span aria-hidden="true" className="spread-output-number near">{formatNumber(row.first + (reverse ? 1 : 0))}</span>
          <span aria-hidden="true" className="spread-output-number far">{formatNumber(row.first + (reverse ? 0 : 1))}</span>
          <div aria-hidden="true" className="spread-cut-handle" data-disabled={disabled} onPointerDown={start}
            onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} />
        </>}
      </div>}
  </div>;
}
