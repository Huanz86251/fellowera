import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Pagination, number, scrollItemIntoView } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { PageThumbnail } from './edit/PageThumbnail.jsx';
import { renderImportPage } from './edit/page-source-preview.js';

const size = 18;
const block = (page) => Math.floor((page - 1) / size) * size;

export function PdfThumbnailRail({ pdf, documentId, total, current, labels, go, optionalContent, layerVersion, browseVisible }) {
  const { t } = useLanguage();
  const rail = useRef(null);
  const [browseOffset, setBrowseOffset] = useState(null);
  const offset = browseOffset ?? block(current);
  const render = useCallback((index, width, signal) => renderImportPage(pdf, index, width, signal, false, optionalContent), [pdf, optionalContent]);
  useLayoutEffect(() => { setBrowseOffset(null); }, [current, documentId, total]);
  useLayoutEffect(() => {
    if (browseOffset !== null) return;
    const grid = rail.current;
    scrollItemIntoView(grid, grid.querySelector('[aria-current="page"]'));
  }, [current, offset, browseVisible, browseOffset]);

  function browse(next) {
    setBrowseOffset(next);
    rail.current.scrollTop = 0;
  }

  function visit(page) {
    setBrowseOffset(null);
    go(page);
  }

  return <>
    <div className="pane-scroll pdf-thumbnails" aria-label={t('页面缩略图', 'Page thumbnails')} ref={rail}>
      {Array.from({ length: Math.min(total - offset, size) }, (_, index) => {
        const page = offset + index + 1;
        const label = labels?.[page - 1];
        return <button className="pdf-thumbnail-button" type="button" key={page} aria-current={page === current ? 'page' : undefined}
          aria-label={t('查看第 {page} 页', 'View page {page}', { page: number(page) })} onClick={() => visit(page)}>
          <PageThumbnail page={{ index: page - 1 }} sourceKey={documentId || 'pdf-reader'} revision={layerVersion} width={104} render={render} />
          <span>{label && label !== String(page) ? `${label} · ` : ''}{number(page)}</span>
        </button>;
      })}
    </div>
    {total > size && <Pagination offset={offset} size={size} total={total} onChange={browse} countLabel={t('页', 'pages')} />}
  </>;
}
