import { useMemo, useState } from 'react';
import { Button, Segmented, number } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { headingPagePoint } from '../heading-bookmarks.js';
import { PdfPageJump } from '../PdfPageJump.jsx';
import { printedFolioNumber } from '../printed-bookmarks.js';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';

const mappingText = {
  label: ['PDF 页标', 'PDF page label'],
  link: ['原目录链接', 'Existing contents link'],
  offset: ['按页码偏移', 'Printed page with offset'],
  manual: ['手动选页', 'Selected page'],
  ambiguous: ['页标重复，待选页', 'Repeated label · choose a page'],
  unresolved: ['待选页', 'Choose a target page'],
};

export function printedBookmarkStatus(entry, t) {
  return t(...mappingText[entry.mapping]);
}

export function PrintedBookmarkRouting({ routing, update, disabled, valid, missing }) {
  const { t } = useLanguage();
  const showOffset = routing.mode === 'offset';
  return <section className="printed-bookmark-routing" aria-label={t('目录页码对应', 'Page mapping')}>
    <label className="field">{t('纸面页码对应方式', 'Match printed numbers by')}
      <select value={routing.mode} disabled={disabled} onChange={(event) => update({ mode: event.target.value })}>
        <option value="label">{t('PDF 页标', 'PDF page labels')}</option>
        <option value="offset">{t('印刷页码加偏移', 'Printed page number + offset')}</option>
      </select></label>
    {showOffset && <label className="field">{t('页码偏移', 'Page offset')}
      <input value={routing.offset} inputMode="numeric" maxLength={8} disabled={disabled}
        aria-invalid={!valid} onChange={(event) => update({ offset: event.target.value })} /></label>}
    <p className="muted">
      {showOffset ? t('实际页序 = 印刷页码 + 偏移。罗马数字和带前缀的页码仍按 PDF 页标核对。',
        'Physical page = printed number + offset. Roman and prefixed labels still use PDF page labels.') :
        t('优先使用原目录链接或唯一的 PDF 页标。页标重复时，可逐条选页。',
          'Existing links and unique PDF labels resolve automatically. Choose a page for repeated labels.')}
      {missing > 0 && ' ' + t(number(missing) + ' 项待选页。', number(missing) + (missing === 1 ? ' entry needs a page.' : ' entries need a page.'))}
    </p>
  </section>;
}

export function PrintedBookmarkPreview({ entry, target, sourcePage, pages, labels, choosePage, resetPage,
  setOffset, render, renderReady, signal, revision, busy, children, onSwitch }) {
  const { t } = useLanguage();
  const [tab, setTab] = useState('target');
  const [changing, setChanging] = useState(false);
  const [showPage, setShowPage] = useState(false);
  const view = target ? tab : 'source';
  const numeric = printedFolioNumber(entry.reference);
  const items = useMemo(() => [
    { id: 'source', label: t('原目录行', 'Printed row') },
    { id: 'target', label: t('目标页', 'Destination page'), disabled: !target },
  ], [t, Boolean(target)]);
  return <>
    <div className="printed-bookmark-reference">
      <span>{t('印刷页码', 'Printed page')} <strong dir="auto">{entry.reference}</strong></span>
      <span className="muted">{printedBookmarkStatus(entry, t)}</span>
    </div>
    <Segmented items={items} value={view} label={t('预览哪一页', 'Which page to preview')} onChange={(next) => {
      if (next !== view) onSwitch();
      setTab(next);
    }} />
    {view === 'source' ? <>
      <PagePlacementPreview page={sourcePage} ready={renderReady} render={render} signal={signal} revision={revision}
        focusMark={!showPage} mark={headingPagePoint({ box: entry.sourceBox }, sourcePage, 'box')}
        alt={t('纸面目录所在页', 'Page containing the printed entry')}>
        {(position) => <span style={position} className="heading-preview-outline" aria-hidden="true" />}
      </PagePlacementPreview>
      <div className="heading-position-actions">
        <Button onClick={() => setShowPage(!showPage)}>
          {showPage ? t('放大这一条目录', 'Enlarge this entry') : t('查看整页目录', 'Show full contents page')}</Button>
      </div>
    </> : children}
    {(!target || changing) ? <><PdfPageJump current={target ? entry.page : 0} pages={pages.length} index={labels}
      initialLabel={entry.page ? undefined : entry.reference} label={t('指定目标页', 'Set destination page')}
      submitLabel={t('选用此页', 'Use this page')} disabled={busy}
      go={(page) => { choosePage(page); setChanging(false); setTab('target'); }} />
      {!labels && <small className="muted">{t('输入文件中的实际页序，例如 #5。', 'Enter a physical page number, such as #5.')}</small>}</> :
      <div className="heading-position-actions">
        <Button disabled={busy} onClick={() => setChanging(true)}>{t('更改目标页', 'Change target page')}</Button>
        {entry.mapping === 'manual' && <Button disabled={busy} onClick={resetPage}>{t('还原自动选页', 'Restore page mapping')}</Button>}
      </div>}
    {entry.mapping === 'manual' && numeric != null && <Button disabled={busy}
      onClick={() => setOffset(entry.page - numeric)}>{t('按此页校准整份目录的页码偏移', 'Use this page to set the offset')}</Button>}
  </>;
}
