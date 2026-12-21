import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, number, useBlobUrl } from '../shared/ui.jsx';
import { openPhotoProcessor } from './edit/photo-processor.js';
import { movePhotoBreak, photoBandLayout, photoBreakBounds, photoOverlapChoices, photoSplitGeometry, photoSplitKey, photoSplitRanges, quietPhotoBreak, suggestPhotoBreaks } from './photo-pagination.js';
import './photo-split.css';

export function PhotoSplitDialog({ row, layout, close, apply }) {
  const { t } = useLanguage();
  const key = photoSplitKey(row.settings, layout);
  const [draft, setDraft] = useState(() => ({ overlap: row.split?.overlap ?? 0, smart: row.split?.smart ?? true,
    cuts: row.split?.key === key ? row.split.cuts : null }));
  const [source, setSource] = useState(null), [picture, setPicture] = useState(null);
  const [page, setPage] = useState(0), [attempt, setAttempt] = useState(0), [workerError, setWorkerError] = useState('');
  const worker = useRef(null);
  const overviewUrl = useBlobUrl(source?.overview);
  let plan, planError;
  if (source) {
    try {
      const geometry = photoSplitGeometry(source, layout, draft.overlap);
      const cuts = draft.cuts ?? suggestPhotoBreaks(geometry, draft.smart ? source.activity : null);
      plan = { geometry, cuts, ranges: photoSplitRanges(geometry, cuts) };
    } catch (issue) { planError = issue.message; }
  }
  const selected = plan ? Math.min(page, plan.ranges.length - 1) : 0;
  const range = plan?.ranges[selected];
  const cut = plan?.cuts[selected];
  const rowLimit = plan && Math.max(...plan.ranges.map(({ start, end }) => end - start));
  const pictureKey = range && `${range.start}:${range.end}:${rowLimit}:${draft.overlap}`;
  const match = picture?.key === pictureKey ? picture : null;
  const pageUrl = useBlobUrl(match?.value.blob);
  const seamUrl = useBlobUrl(match?.value.seam);
  const radius = plan && Math.max(8, Math.round(plan.geometry.capacity * .09));
  const seamStart = cut == null ? null : Math.max(0, cut - Math.max(radius, plan.geometry.overlap));
  const seamEnd = cut == null ? null : Math.min(source.height, cut + radius);

  useEffect(() => {
    const session = openPhotoProcessor(); worker.current = session;
    setSource(null); setPicture(null); setWorkerError('');
    session.call('split-open', { file: row.file, settings: row.settings, analyze: true, overview: true }).then((value) => {
      if (worker.current === session) setSource(value);
    }).catch((issue) => {
      if (worker.current === session && issue.name !== 'AbortError') setWorkerError(issue.message);
    });
    return () => { worker.current = null; session.close(); };
  }, [row.file, row.settings, attempt]);

  useEffect(() => {
    const session = worker.current;
    if (!session || !source || !range) return;
    let active = true;
    const timer = setTimeout(() => {
      session.call('split-band', { ...range, rowLimit, preview: true,
        seam: seamStart == null ? undefined : { start: seamStart, end: seamEnd } }).then((value) => {
        if (active && worker.current === session) setPicture({ key: pictureKey, value });
      }).catch((issue) => {
        if (active && worker.current === session && issue.name !== 'AbortError') setWorkerError(issue.message);
      });
    }, 90);
    return () => { active = false; clearTimeout(timer); };
  }, [source, pictureKey, rowLimit, seamStart, seamEnd]);

  function options(change) { setDraft((value) => ({ ...value, ...change, cuts: null })); setPage(0); }
  function moveBreak(value) {
    setDraft({ ...draft, cuts: movePhotoBreak(plan.geometry, plan.cuts, selected, value, draft.smart ? source.activity : null) });
  }
  function save() {
    const { width, height, logicalWidth, logicalHeight, nativeBands } = source;
    apply({ key, source: { width, height, logicalWidth, logicalHeight, nativeBands }, overlap: draft.overlap, smart: draft.smart, cuts: plan.cuts });
  }

  const paper = range && photoBandLayout(plan.geometry, range);
  const bounds = cut == null ? null : photoBreakBounds(plan.geometry, plan.cuts, selected);
  const quiet = cut != null && quietPhotoBreak(source.activity, cut, source.height);
  const overlapCutsContent = quiet && plan.geometry.overlap > 0 && !quietPhotoBreak(source.activity, cut - plan.geometry.overlap, source.height);
  return <Dialog wide className="photo-split-dialog" title={t('长图分页', 'Split long photo')} dismiss={close}
    description={t('按纸张宽度排版。逐页检查断点，需要时移动分隔线。', 'Fit the photo to the paper width. Review each break and move it where needed.')}>
    <div className="photo-split-controls">
      <strong dir="auto" title={row.file.name}>{row.file.name}</strong>
      <label className="field">{t('相邻页重叠', 'Page overlap')}<select aria-label={t('相邻页重叠', 'Page overlap')}
        value={draft.overlap} onChange={(event) => options({ overlap: Number(event.target.value) })}>
        {photoOverlapChoices.map((value) => <option key={value} value={value}>{value ? value + ' mm' : t('无重叠', 'No overlap')}</option>)}
      </select></label>
      <label className="check-label"><input type="checkbox" checked={draft.smart} onChange={(event) => options({ smart: event.target.checked })} />
        {t('优先在空隙分隔', 'Prefer gaps between lines')}</label>
      {draft.cuts && <Button icon={RotateCcw} onClick={() => options({})}>{t('恢复建议断点', 'Reset suggested breaks')}</Button>}
    </div>
    {!source && !workerError && <Loader>{t('正在分析长图…', 'Analyzing the photo…')}</Loader>}
    {workerError && <p role="alert" className="error-text">{workerError} <Button onClick={() => setAttempt((value) => value + 1)}>{t('重试预览', 'Retry preview')}</Button></p>}
    {planError && <p role="alert" className="error-text"><FailureMessage failure={planError} /></p>}
    {plan && !plan.cuts.length && <p role="status" className="photo-pdf-notice">{t('这张照片可以按纸张宽度放进一页。', 'This photo fits on one page at the paper width.')}</p>}
    {range && <div className="photo-split-workspace">
      <section className="photo-split-overview" aria-label={t('长图断点总览', 'Photo break overview')}>
        {overviewUrl && <div className="photo-split-map" style={{ aspectRatio: source.logicalWidth / source.logicalHeight }}>
          <img src={overviewUrl} alt="" draggable={false} />
          <span className="photo-split-highlight" aria-hidden="true" style={{ top: range.start / source.height * 100 + '%', height: (range.end - range.start) / source.height * 100 + '%' }} />
          {plan.cuts.map((row, index) => <i key={index} aria-hidden="true" className={index === selected ? 'active' : ''} style={{ top: row / source.height * 100 + '%' }} />)}
        </div>}
        <div className="photo-split-overview-note"><strong>{t('{count} 页', '{count} pages', { count: plan.ranges.length })}</strong>
          <small>{t('绿色框是正在检查的页面。', 'The green frame marks the selected page.')}</small></div>
      </section>
      <section className="photo-split-review" aria-label={t('检查分页', 'Review photo pages')}>
        <div className="photo-pdf-page-nav">
          <IconButton icon={ChevronLeft} label={t('上一张分页', 'Previous split page')} disabled={!selected} onClick={() => setPage(selected - 1)} />
          <label>{t('预览第', 'Preview page')}<select aria-label={t('预览分页', 'Split preview page')} value={selected + 1} onChange={(event) => setPage(Number(event.target.value) - 1)}>
            {plan.ranges.map((_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
          </select></label>
          <span>/ {number(plan.ranges.length)}</span>
          <IconButton icon={ChevronRight} label={t('下一张分页', 'Next split page')} disabled={selected === plan.ranges.length - 1} onClick={() => setPage(selected + 1)} />
        </div>
        <div className={'photo-split-visuals' + (bounds ? ' has-break' : '')}>
        {bounds && <div className="photo-split-break">
          <label className="field">{t('移动分隔线', 'Move page break')}
            <input type="range" min={bounds.min} max={bounds.max} value={cut} disabled={bounds.min === bounds.max}
              aria-label={t('移动分隔线', 'Move page break')} aria-valuetext={t('第 {row} 行', 'Row {row}', { row: number(cut) })}
              onChange={(event) => moveBreak(Number(event.target.value))} />
          </label>
          <p className="muted">{bounds.min === bounds.max ? t('已达到页数上限。纸张更高时可移动这个断点。', 'The page limit fixes this break. Taller paper gives it room to move.') :
            t('拖动或用方向键微调，后续页面会按需要重新排版。', 'Drag or use the arrow keys. Later pages adjust if they need more room.')}</p>
          {seamUrl && <figure className="photo-split-seam">
            <div><img src={seamUrl} alt={t('分隔线附近的内容', 'Content around the page break')} draggable={false} />
              {plan.geometry.overlap > 0 && <span aria-hidden="true" className="photo-split-seam-overlap" style={{
                top: (cut - plan.geometry.overlap - seamStart) / (seamEnd - seamStart) * 100 + '%', height: plan.geometry.overlap / (seamEnd - seamStart) * 100 + '%' }} />}
              <i aria-hidden="true" style={{ top: (cut - seamStart) / (seamEnd - seamStart) * 100 + '%' }} /></div>
            <figcaption>{overlapCutsContent ? t('重叠区起点附近有内容，请检查细节。', 'There is content near the start of the overlap. Check the detail.') :
              quiet ? t('分隔线靠近画面空隙。', 'Break near a quiet gap.') : t('分隔线附近有内容，请检查细节。', 'There is content near this break. Check the detail.')}
              {plan.geometry.overlap > 0 && ' ' + t('浅绿色部分会出现在两页。', 'The shaded strip is repeated on both pages.')}</figcaption>
          </figure>}
        </div>}
        <div className="photo-split-sheet" style={{ aspectRatio: paper.pageWidth / paper.pageHeight, maxWidth: Math.min(660, 455 * paper.pageWidth / paper.pageHeight) }} aria-busy={!pageUrl && !workerError}>
          {pageUrl && <img src={pageUrl} alt={t('分页预览第 {page} 页', 'Split page {page} preview', { page: selected + 1 })} draggable={false}
            style={{ left: paper.x / paper.pageWidth * 100 + '%', top: (paper.pageHeight - paper.y - paper.height) / paper.pageHeight * 100 + '%',
              width: paper.width / paper.pageWidth * 100 + '%', height: paper.height / paper.pageHeight * 100 + '%' }} />}
          {!pageUrl && !workerError && <Loader>{t('正在绘制预览…', 'Rendering preview…')}</Loader>}
        </div>
        </div>
      </section>
    </div>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      {row.split && <Button onClick={() => apply(null)}>{t('改为单页', 'Fit on one page')}</Button>}
      <Button variant="primary" disabled={!plan?.cuts.length || !pageUrl || Boolean(workerError)} onClick={save}>{t('保留分页设置', 'Keep page breaks')}</Button>
    </div>
  </Dialog>;
}
