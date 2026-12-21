import { useEffect, useRef, useState } from 'react';
import { ArrowRight, FileCode2 } from 'lucide-react';
import { paintPage } from '../pdf/engine.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader } from '../shared/ui.jsx';
import { syncTeXViewportBox } from './synctex.js';

function cropPage(viewport, location) {
  const box = syncTeXViewportBox(viewport, location);
  if (!box || box.left >= viewport.width || box.top >= viewport.height ||
      box.left + box.width <= 0 || box.top + box.height <= 0) throw new Error('The source location is outside the page.');
  const right = Math.min(viewport.width, box.left + box.width + 24);
  const bottom = Math.min(viewport.height, box.top + box.height + 46);
  const x = Math.max(0, Math.min(box.left - 24, viewport.width - 192));
  const y = Math.max(0, box.top - 36);
  return { x, y, width: Math.min(viewport.width - x, Math.max(192, right - x)), height: bottom - y };
}

function PeekPage({ pdf, location, onReady }) {
  const { t } = useLanguage();
  const canvas = useRef(null);
  const [render, setRender] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function draw() {
      const page = await pdf.page(location.page);
      signal.throwIfAborted();
      const area = cropPage(page.getViewport({ scale: 1 }), location);
      const scale = Math.min(1.34, 1400 / Math.max(area.width, area.height));
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = await paintPage(page, canvas.current, scale, ratio, signal, undefined, undefined, undefined, undefined, area);
      setRender({ marker: syncTeXViewportBox(viewport, location) });
      onReady(location);
    }
    draw().catch(() => {
      if (!signal.aborted) setRender({ failed: true });
    });
    return () => controller.abort();
  }, [pdf, location, onReady]);

  if (render?.failed) return <p role="alert">{t('无法绘制这个 PDF 区域。', 'This PDF area could not be rendered.')}</p>;
  return <>
    {!render && <Loader>{t('正在绘制这一处 PDF…', 'Rendering this part of the PDF…')}</Loader>}
    <div className="latex-pdf-peek-scroll" hidden={!render} tabIndex={0} role="region"
      aria-label={t('PDF 局部，可滚动', 'Scrollable PDF detail')} data-page={location.page}>
      <div className="latex-pdf-peek-paper">
        <canvas ref={canvas} role="img" aria-label={t('当前排版的 PDF 局部', 'Detail of the typeset PDF')} />
        {render?.marker && <span className="latex-pdf-peek-marker" style={render.marker} aria-hidden="true" />}
      </div>
    </div>
  </>;
}

export function PdfPeekDialog({ request, pdf, loadError, dismiss, expand, select }) {
  const { t } = useLanguage();
  const [ready, setReady] = useState(null);
  const { point, build, changed, problem, queued, places, location } = request;
  const canOpen = !changed && !problem && build && location && !loadError;
  const choice = places?.indexOf(location);
  let content;
  if (changed) {
    content = <p role="status">{t('源码或编译结果已更新。返回编辑后，可重新预览这里。', 'The source or build changed. Return to writing and preview this location again.')}</p>;
  } else if (problem === 'runtime-unavailable') {
    content = <p role="alert">{t('运行时暂不可用。返回编辑器后使用编译重试。',
      'Runtime temporarily unavailable. Return to the editor and retry using Compile.')}</p>;
  } else if (problem === 'failed') {
    content = <p role="alert">{t('编译失败。返回源码可查看本次诊断。', 'Compilation failed. Return to the source to see the diagnostics.')}</p>;
  } else if (problem === 'stopped') {
    content = <p role="status">{t('编译已停止。', 'Compilation stopped.')}</p>;
  } else if (!build) {
    content = <Loader>{queued
      ? t('当前编译结束后，将预览这份草稿…', 'Waiting for the current compile before checking this draft…')
      : t('正在编译这份源码…', 'Compiling this source…')}</Loader>;
  } else if (!location) {
    content = <p role="status">{t('这一行没有可定位的排版内容。可将光标移到正文或公式上。', 'This line has no mapped output. Place the cursor in the text or a formula.')}</p>;
  } else if (loadError) {
    content = <p role="alert">{t('无法打开这次编译的 PDF。', 'The PDF from this build could not be opened.')}</p>;
  } else {
    content = pdf ? <PeekPage key={choice} pdf={pdf} location={location} onReady={setReady} />
      : <Loader>{t('正在打开这次编译的 PDF…', 'Opening the PDF from this build…')}</Loader>;
  }
  return <Dialog className="latex-pdf-peek" title={t('局部 PDF 预览', 'PDF detail')} dismiss={dismiss}>
    <div className="latex-pdf-peek-place">
      <code><bdi>{point.path}:{point.line}</bdi></code>
      {canOpen && places.length === 1 && <span>{t('PDF 第 {page} 页', 'PDF page {page}', { page: location.page })}</span>}
    </div>
    {canOpen && places.length > 1 && <label className="latex-pdf-peek-places">
      <span>{t('PDF 位置', 'Printed location')}</span>
      <select value={choice} onChange={(event) => {
        setReady(null);
        select(Number(event.currentTarget.value));
      }}>
        {places.map(({ page }, index) => <option key={index} value={index}>
          {t('第 {page} 页 · 位置 {position} / {total}',
            'Page {page} · Location {position} of {total}',
            { page, position: index + 1, total: places.length })}
        </option>)}
      </select>
    </label>}
    {content}
    <div className="latex-pdf-peek-actions">
      <Button icon={FileCode2} variant="primary" onClick={dismiss}>{t('继续写作', 'Keep writing')}</Button>
      {canOpen && <Button icon={ArrowRight} disabled={ready !== location} onClick={expand}>{t('打开整页 PDF', 'Open full PDF')}</Button>}
    </div>
  </Dialog>;
}
