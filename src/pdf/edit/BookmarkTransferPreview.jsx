import { useState } from 'react';
import { MapPin } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Loader, Segmented, number, useBlobUrl } from '../../shared/ui.jsx';
import { headingPagePoint } from '../heading-bookmarks.js';
import { PdfPageJump } from '../PdfPageJump.jsx';
import { usePdfRequest } from '../usePdfValue.js';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';
import { renderImportPage } from './page-source-preview.js';

export const transferStatus = {
  layout: ['原页文字及版式相同', 'Page text and layout match'],
  'page-text': ['原页文字相同', 'Page text matches'],
  title: ['匹配到标题', 'Matching heading'],
  manual: ['已确认目标', 'Destination confirmed'],
  ambiguous: ['找到多个匹配项', 'Several matching locations'],
  'review-view': ['请核对目标页和打开位置', 'Review page and opening view'],
  'review-label': ['页标相同，请核对页面', 'Same page label · review page'],
  'review-number': ['沿用旧页序需确认', 'Old page number · review page'],
  missing: ['待指定目标页', 'Choose a destination'],
  section: ['章节分组', 'Section group'],
  external: ['网页链接', 'Web link'],
  unsupported: ['此书签动作无法迁移', 'This bookmark action cannot be transferred'],
};

export function transferPageName(position, label, t) {
  const place = t('实际第 ' + number(position) + ' 页', 'Physical page ' + number(position));
  return label && label !== String(position) ? place + ' · ' + label : place;
}

function OriginalPreview({ reader, page, signal }) {
  const { t } = useLanguage();
  const picture = usePdfRequest(page, signal, (request) => renderImportPage(reader, page - 1, 640, request));
  const url = useBlobUrl(picture.value?.blob);
  if (picture.error) return <p className="error-text" role="alert">{picture.error}</p>;
  if (!url) return <Loader>{t('正在绘制原页…', 'Rendering the original page…')}</Loader>;
  return <div className="pdf-placement-preview"><div className="pdf-placement-paper">
    <img src={url} alt={t('书签在原 PDF 中指向的页面', 'Original bookmark page')} />
  </div></div>;
}

export function BookmarkTransferPreview({ row, donor, pages, labels, render, renderReady, revision, signal, busy, choose, reset }) {
  const { t } = useLanguage();
  const [tab, setTab] = useState('target');
  const [positioning, setPositioning] = useState(false);
  const [magnified, setMagnified] = useState(false);
  if (row.status === 'unsupported' || row.status === 'section' || row.status === 'external') return <>
    <p>{t(...transferStatus[row.status])}</p>
    {row.href && <p className="bookmark-transfer-url" dir="auto">{row.href}</p>}
  </>;
  const candidates = row.candidates ?? [];
  const proposal = candidates.find(({ number }) => number === row.pageNumber) ?? candidates[0];
  const number = row.pageNumber ?? proposal?.number;
  const page = pages[number - 1];
  const view = row.destination ?? proposal?.destination;
  const viewpoint = view?.kind === 'xyz' && Number.isFinite(view.x) && Number.isFinite(view.y) ? view : null;
  const rectangle = view?.kind === 'fitR' ? view : proposal?.number === number && proposal.location ?
    headingPagePoint(proposal.location, page, 'box') : null;
  const showCloseup = Boolean(rectangle && magnified && !positioning);
  const mark = viewpoint && !showCloseup ? { x: viewpoint.x, y: viewpoint.y, width: 0, height: 0 } : rectangle;
  return <>
    {row.sourcePage && <p className="muted">{t('原位置', 'Original destination')} · {transferPageName(row.sourcePage, row.sourceLabel, t)}</p>}
    {donor && row.sourcePage && <Segmented value={tab} onChange={(value) => { setTab(value); setPositioning(false); }}
      label={t('选择要预览的版本', 'Choose the version to preview')} items={[
        { id: 'target', label: t('目标 PDF', 'Target PDF') }, { id: 'source', label: t('原 PDF', 'Original PDF') },
      ]} />}
    {tab === 'source' ? <OriginalPreview reader={donor} page={row.sourcePage} signal={signal} /> : <>
      <p>{t(...transferStatus[row.status])}</p>
      {page && <div className="bookmark-transfer-destination">
        <strong>{transferPageName(number, page.label, t)}</strong>
        <PagePlacementPreview page={page} ready={renderReady} render={render} signal={signal} revision={revision} mark={mark}
          focusMark={showCloseup}
          alt={t('迁移后的目标页', 'Transferred destination page')} label={t('在预览中选取位置', 'Choose point on destination preview')}
          choose={positioning && !busy ? (point) => {
            choose(number, { kind: 'xyz', ...point, zoom: row.originalZoom ?? null });
            setPositioning(false);
          } : undefined}>
          {(style) => viewpoint && !showCloseup ? <span className="bookmark-transfer-pin" style={{ left: style.left, top: style.top }}><MapPin size={20} aria-hidden="true" /></span> :
            <span className="bookmark-transfer-mark" style={style} />}
        </PagePlacementPreview>
        <div className="bookmark-transfer-actions">
          {!row.pageNumber && <Button variant="primary" disabled={busy} onClick={() => choose(number, view)}>
            {t('确认这个目标页', 'Confirm this destination')}</Button>}
          <Button icon={MapPin} disabled={busy} aria-pressed={positioning} onClick={() => setPositioning(!positioning)}>
            {positioning ? t('取消选点', 'Cancel point selection') : t('在页面上选点', 'Choose a point')}</Button>
          {rectangle && <Button disabled={positioning} onClick={() => setMagnified(!magnified)}>
            {showCloseup ? t('查看整页', 'Show full page') : t('放大匹配区域', 'Enlarge matched area')}</Button>}
          {row.status === 'manual' && <Button disabled={busy} onClick={reset}>{t('还原建议', 'Restore suggestion')}</Button>}
        </div>
        {view?.kind === 'xyz' && view.zoom != null && <small className="muted">
          {t('目标缩放', 'Destination zoom')} · {Math.round(view.zoom * 1000) / 10}%</small>}
      </div>}
      <PdfPageJump current={number ?? 0} initialLabel={number ? undefined : row.sourceLabel ?? ''} pages={pages.length} index={labels}
        label={t('改为目标页', 'Change destination page')} submitLabel={t('选用此页', 'Use page')} disabled={busy}
        go={(position) => { choose(position, candidates.find((choice) => choice.number === position)?.destination ?? { kind: 'fit' }); setPositioning(false); }} />
      {candidates.length > 1 && <div className="bookmark-transfer-alternatives" aria-label={t('其他可能的目标页', 'Possible destination pages')}>
        {candidates.slice(0, 8).map((candidate) => <Button key={candidate.number} disabled={busy}
          onClick={() => { choose(candidate.number, candidate.destination); setPositioning(false); }}>
          {transferPageName(candidate.number, pages[candidate.number - 1]?.label, t)}</Button>)}
        {candidates.length > 8 && <small>{t('可输入页标或实际页序选择其他结果。', 'Choose other matches by entering a label or physical page number.')}</small>}
      </div>}
    </>}
  </>;
}
