import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { BookOpen, Columns2, ZoomIn } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, Segmented, useBlobUrl } from '../shared/ui.jsx';
import { ComparisonSlider } from './ComparisonSlider.jsx';
import { pageRangeText, revisionSourcePages } from './revision-findings.js';
import { renderRevisionPage } from './revision-page-image.js';
import { samePageSize } from './revision-raster.js';

export function revisionPageLabel(pages, t) {
  if (!pages.length) return '—';
  const range = pageRangeText(pages);
  return pages.length === 1 ? t('第 {page} 页', 'Page {page}', { page: range }) :
    t('第 {pages} 页', 'Pages {pages}', { pages: range });
}

export function revisionVersionCaption(side, pages, { t, locale }) {
  const version = side === 'earlier' ? t('较早版本', 'Earlier') : t('修订版本', 'Revised');
  if (!pages.length) return version;
  const label = revisionPageLabel(pages, t);
  return version + ' · ' + (locale.split('-')[0] === 'en' ? label.toLowerCase() : label);
}

function RegionMarks({ regions, index }) {
  return regions.map((box, i) => <span key={i} aria-hidden="true"
    className={'revision-region' + (i === index ? ' current' : '')}
    style={{ left: box.x * 100 + '%', top: box.y * 100 + '%', width: box.width * 100 + '%', height: box.height * 100 + '%' }} />);
}

export function RevisionPages({ row, earlier, revised, sessionSignal, region, overlay, setOverlay, titleForPage, dividerLabel }) {
  const language = useLanguage();
  const { t } = language;
  const [detail, setDetail] = useState(false);
  const [showRegions, setShowRegions] = useState(true);
  const [single, setSingle] = useState('revised');
  const [divider, setDivider] = useState(50);
  const [rendered, setRendered] = useState(null);
  const [sourcePage, setSourcePage] = useState({});
  const stage = useRef(null);
  const pages = { earlier: revisionSourcePages(row, 'earlier'), revised: revisionSourcePages(row, 'revised') };
  const first = sourcePage.earlier ?? row.earlier;
  const second = sourcePage.revised ?? row.revised;
  const key = first + ':' + second + ':' + detail;
  const picture = rendered?.key === key ? rendered : null;
  const showOverlay = overlay && picture?.canOverlay;
  const beforeUrl = useBlobUrl(picture?.before?.blob);
  const afterUrl = useBlobUrl(picture?.after?.blob);
  const regions = showRegions ? row.appearance?.regions ?? [] : [];
  const leftTitle = titleForPage?.(first) ?? revisionVersionCaption('earlier', first ? [first] : [], language);
  const rightTitle = titleForPage?.(second) ?? revisionVersionCaption('revised', second ? [second] : [], language);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([sessionSignal, controller.signal]);
    const canvas = document.createElement('canvas');
    (async () => {
      const edge = detail ? 1700 : 1150;
      const before = await renderRevisionPage(earlier, first, canvas, edge, signal);
      const after = await renderRevisionPage(revised, second, canvas, edge, signal);
      signal.throwIfAborted();
      setRendered({ key, before, after, canOverlay: Boolean(before?.blob && after?.blob && samePageSize(before, after)) });
    })().catch((issue) => { if (!signal.aborted) setRendered({ key, error: issue.message }); })
      .finally(() => { canvas.width = canvas.height = 0; });
    return () => controller.abort();
  }, [earlier, revised, first, second, key, detail, sessionSignal]);

  useEffect(() => {
    if (!stage.current || !picture || !detail || region == null) return;
    for (const scroller of stage.current.querySelectorAll('.delivery-preview, .revision-paper-scroll')) {
      const mark = scroller.querySelector('.revision-region.current');
      if (mark) scroller.scrollTo(mark.offsetLeft - 28, mark.offsetTop - 28);
    }
  }, [detail, picture, region, showOverlay, showRegions, single]);

  const summaries = [
    { id: 'earlier', label: leftTitle, url: beforeUrl, image: picture?.before },
    { id: 'revised', label: rightTitle, url: afterUrl, image: picture?.after },
  ];
  const marks = <RegionMarks regions={regions} index={region} />;
  return <div className="revision-page-preview" ref={stage}>
    <div className="revision-preview-tools">
      {Object.entries(pages).filter(([, list]) => list.length > 1).map(([side, list]) => <label key={side} className="field revision-source-page">
        {side === 'earlier' ? t('较早版本的原页', 'Earlier source page') : t('修订版本的原页', 'Revised source page')}
        <select value={sourcePage[side] ?? list[0]} onChange={(event) => setSourcePage({ ...sourcePage, [side]: Number(event.target.value) })}>
          {list.map((page) => <option key={page} value={page}>{revisionPageLabel([page], t)}</option>)}
        </select>
      </label>)}
      <Segmented label={t('页面对比显示', 'Page comparison layout')} value={showOverlay ? 'overlay' : 'side'} onChange={(value) => setOverlay(value === 'overlay')}
        items={[{ id: 'side', icon: Columns2, label: t('独立查看', 'Separate pages') }, { id: 'overlay', icon: BookOpen, label: t('滑块叠看', 'Slider'), disabled: !picture?.canOverlay }]} />
      <Button icon={ZoomIn} aria-pressed={detail} onClick={() => setDetail(!detail)}>{t('放大细节', 'Zoom detail')}</Button>
      {row.appearance?.regions.length > 0 && <label className="revision-toggle"><input type="checkbox" checked={showRegions}
        onChange={(event) => setShowRegions(event.target.checked)} />{t('标出变化位置', 'Mark changed areas')}</label>}
    </div>
    {picture?.error && <p className="error-text" role="alert"><FailureMessage failure={picture.error} /></p>}
    {!picture && <Loader>{t('正在绘制对比页…', 'Rendering comparison pages…')}</Loader>}
    {picture && !picture.error && (showOverlay ?
      <ComparisonSlider className="revision-overlay" width={picture.before.pixelsWide} height={picture.before.pixelsHigh}
        split={divider} change={setDivider} detail={detail} label={dividerLabel ?? t('版本对比滑块', 'Revision comparison divider')}
        original={{ url: beforeUrl, alt: leftTitle, label: leftTitle }} copy={{ url: afterUrl, alt: rightTitle, label: rightTitle }}>
        {marks}
      </ComparisonSlider> : <>
        {beforeUrl && afterUrl && !picture.canOverlay && <p className="muted">{t('页面尺寸不同，请分别查看两版页面。', 'Page sizes differ. Review each page separately.')}</p>}
        {first && second && <div className="revision-phone-switch">
          <Segmented label={titleForPage ? t('显示的页面', 'Visible page') : t('显示版本', 'Visible version')} value={single} onChange={setSingle}
            items={summaries.map(({ id, label }) => ({ id, label }))} />
        </div>}
        <div className="revision-papers" data-visible={first && second ? single : 'both'}>
          {summaries.map(({ id, label, url, image }) => <figure key={id} data-version={id}>
            <figcaption>{label}</figcaption>
            {image?.error ? <p role="alert" className="error-text"><FailureMessage failure={image.error} /></p> : image ? <div className={'revision-paper-scroll' + (detail ? ' enlarged' : '')}>
              <div className="revision-paper" style={{ '--paper-width': image.pixelsWide + 'px', '--paper-aspect': image.width / image.height }}>
                {url && <img src={url} alt={label} width={image.pixelsWide} height={image.pixelsHigh} />}
                {marks}
              </div>
            </div> : <div className="revision-paper-empty"><BookOpen size={23} aria-hidden="true" />{t('此版本没有配对的页面', 'No corresponding page in this version')}</div>}
          </figure>)}
        </div>
      </>)}
  </div>;
}
