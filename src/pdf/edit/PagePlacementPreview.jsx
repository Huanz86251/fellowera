import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Loader, useBlobUrl } from '../../shared/ui.jsx';
import { usePdfRequest } from '../usePdfValue.js';
import { pageKey } from './session.js';
import './page-placement-preview.css';

export function PagePlacementPreview({ page, ready, render, signal, revision, label, alt, mark, choose, children,
  scrollToPreview = false, focusMark = false }) {
  const { t } = useLanguage();
  const [attempt, retry] = useState(0);
  const paper = useRef(null);
  const key = page && ready ? [pageKey(page.ref), page.rotation, revision, attempt].join(':') : null;
  const image = usePdfRequest(key, signal, (lifetime) => render(page, lifetime));
  const value = image.value;
  const url = useBlobUrl(value?.blob);
  const outline = mark && value?.transform.pageToPixels(mark);
  const position = outline && { left: outline.x / value.width * 100 + '%', top: outline.y / value.height * 100 + '%',
    width: outline.width / value.width * 100 + '%', height: outline.height / value.height * 100 + '%' };
  useEffect(() => {
    if (url && scrollToPreview) paper.current?.scrollIntoView({ block: 'nearest' });
  }, [url, scrollToPreview]);

  if (!url) return <div className="pdf-placement-preview">
    {image.error ? <><p role="alert">{image.error}</p>
      <Button onClick={() => retry(attempt + 1)}>{t('重试预览', 'Retry preview')}</Button></> :
      <Loader>{t('正在绘制预览…', 'Rendering preview…')}</Loader>}
  </div>;

  const content = <><img src={url} alt={alt} />{position && children?.(position)}</>;
  if (focusMark && outline && !choose) {
    const margin = Math.max(16, value.width * .025);
    const left = Math.max(0, outline.x - margin), top = Math.max(0, outline.y - margin);
    const width = Math.min(value.width, outline.x + outline.width + margin) - left;
    const height = Math.min(value.height, outline.y + outline.height + margin) - top;
    return <div className="pdf-placement-preview">
      <div className="pdf-placement-detail" role="region" aria-label={t('放大的标记区域', 'Enlarged marked area')} tabIndex={0}>
        <div className="pdf-placement-detail-window" style={{ aspectRatio: width + ' / ' + height, minWidth: Math.min(width, 500) }}>
          <div className="pdf-placement-paper" style={{ width: value.width / width * 100 + '%',
            left: -left / width * 100 + '%', top: -top / height * 100 + '%' }}>{content}</div>
        </div>
      </div>
    </div>;
  }
  return <div className="pdf-placement-preview">
    {choose ? <button type="button" ref={paper} className="pdf-placement-paper" aria-label={label} onClick={(event) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      const x = event.detail ? (event.clientX - bounds.left) / bounds.width * value.width : value.width / 2;
      const y = event.detail ? (event.clientY - bounds.top) / bounds.height * value.height : value.height / 2;
      choose(value.transform.pixelsToPage({ x, y }));
    }}>{content}</button> : <div ref={paper} className="pdf-placement-paper">{content}</div>}
  </div>;
}
