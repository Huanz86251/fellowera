import { useEffect, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, Segmented, useBlobUrl } from '../shared/ui.jsx';
import { pagePng } from './engine.js';
import { comparisonScale } from './comparison-preview.js';
import { scanCorrectionMatrix } from './scan-geometry.js';

export function ScanAnglePreview({ opened, page, crop, angle, fit, grid, signal }) {
  const { locale, t } = useLanguage();
  const [rendered, setRendered] = useState(null);
  const [mode, setMode] = useState(() => window.innerWidth < 700 ? 'after' : 'side');
  const [zoom, setZoom] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const picture = rendered?.page === page ? rendered : null;
  const url = useBlobUrl(picture?.blob);
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    const lifetime = AbortSignal.any([signal, controller.signal]);
    const canvas = document.createElement('canvas');
    let source;
    (async () => {
      source = await opened.page(page);
      const view = source.getViewport({ scale: 1 });
      const blob = await pagePng(source, canvas, comparisonScale(view, 1000), lifetime);
      if (!lifetime.aborted) setRendered({ page, blob });
    })().catch((issue) => { if (!lifetime.aborted) setRendered({ page, error: issue.message }); })
      .finally(() => { source?.cleanup(); canvas.width = canvas.height = 0; });
    return () => controller.abort();
  }, [opened, page, signal, attempt]);
  if (picture?.error) return <div><p className="error-text" role="status">{picture.error}</p>
    <Button onClick={() => { setRendered(null); setAttempt(attempt + 1); }}>{t('重试原页', 'Retry original page')}</Button></div>;
  if (crop && !(crop.width > 0 && crop.height > 0)) return <p role="status">{t('这页的裁切边界无法用于角度预览。', 'This page has unusable crop bounds.')}</p>;
  if (!url || !crop) return <Loader>{t('正在绘制原页…', 'Rendering the source page…')}</Loader>;
  const matrix = scanCorrectionMatrix(crop, angle, fit);
  const scale = Math.hypot(matrix[0], matrix[1]);
  return <>
    <div className="scan-preview-controls"><Segmented label={t('角度预览方式', 'Angle preview display')} value={mode} onChange={setMode}
      items={[{ id: 'before', label: t('原页', 'Original') }, { id: 'after', label: t('校正预览', 'Corrected') },
        { id: 'side', label: t('并排看', 'Side by side') }]} />
      <Button aria-pressed={zoom} onClick={() => setZoom(!zoom)}>{zoom ? t('适合窗口', 'Fit preview') : t('放大核对', 'Zoom preview')}</Button></div>
    <div className={'scan-angle-previews' + (mode !== 'side' ? ' single' : '')}>
    {mode !== 'after' && <figure><div className="scan-angle-page-window"><div className="scan-angle-paper" style={{ width: zoom ? '200%' : '100%' }}>
      <img draggable={false} src={url} alt={t('原始 PDF 页面', 'Original PDF page')} /></div></div>
      <figcaption>{t('原页', 'Original page')}</figcaption></figure>}
    {mode !== 'before' && <figure><div className="scan-angle-page-window"><div className={'scan-angle-paper' + (grid ? ' scan-angle-grid' : '')}
      style={{ width: zoom ? '200%' : '100%' }}>
      <img draggable={false} src={url} alt={t('角度校正预览', 'Angle correction preview')}
        style={{ transform: 'rotate(' + angle + 'deg) scale(' + scale + ')' }} /></div></div>
      <figcaption>{t('校正预览', 'Correction preview')}{fit && scale < .999 && ' · ' + t('缩放至 {percent}', 'Scale {percent}', {
        percent: new Intl.NumberFormat(locale, { style: 'percent' }).format(scale),
      })}</figcaption></figure>}
    </div>
  </>;
}
