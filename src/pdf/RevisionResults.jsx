import { useMemo, useState } from 'react';
import { AlignLeft, ChevronLeft, ChevronRight, Download, FileText, Settings2 } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, Segmented } from '../shared/ui.jsx';
import { revisionKey } from './revision-diff.js';
import { hasRevisionChanges as hasChanges, revisionNeedsReview as needsReview,
  revisionOcrNotes, revisionPageChanged as countPage, revisionSourcePages, reviewItems } from './revision-findings.js';
import { RevisionPages, revisionPageLabel, revisionVersionCaption } from './RevisionPages.jsx';

const listSize = 9;

function RevisionLabels({ row }) {
  const { t } = useLanguage();
  return <span className="revision-labels">
    {!row.sources && !row.earlier && <span className="addition">{t('新增', 'Added')}</span>}
    {!row.sources && !row.revised && <span className="removal">{t('删除', 'Removed')}</span>}
    {row.reordered && <span className="ordering">{t('调序', 'Reordered')}</span>}
    {row.text?.total > 0 && <span>{t('文字', 'Text')}</span>}
    {row.appearance?.total > 0 && <span>{t('外观', 'Appearance')}</span>}
    {needsReview(row) && <span className="review">{t('待核对', 'Needs checking')}</span>}
    {!hasChanges(row) && !needsReview(row) && <span>{t('相同', 'Unchanged')}</span>}
  </span>;
}

function RevisionWords({ row, index }) {
  const language = useLanguage();
  const { t } = language;
  const change = row.text?.changes[index] ?? row.text?.changes[0];
  if (!change) return <p className="revision-text-empty">{row.textUnavailable || row.ocr && !row.text ?
    t('这一组页面的文字无法读取。', 'Text could not be read for this pair.') : row.noText ?
      t('这两页没有可选择的文字。打开页面视图检查扫描内容或图像。', 'Neither page has selectable text. Open Pages to review scans or images.') :
      t('这组页面中未发现文字变化。', 'No text changes were found for this pair.')}</p>;
  const caption = (side) => revisionVersionCaption(side, revisionSourcePages(row, side), language);
  return <div className="revision-words">
    <figure>
      <figcaption>{caption('earlier')}
        {row.ocr?.earlier?.status === 'recognized' && t(' · 扫描识别', ' · OCR')}</figcaption>
      <p dir="auto">{change.lead}{change.before && <del>{change.before}</del>}{change.tail}</p>
      {!change.before && <span className="muted">{t('此处之后插入文字', 'Text inserted here')}</span>}
    </figure>
    <figure>
      <figcaption>{caption('revised')}
        {row.ocr?.revised?.status === 'recognized' && t(' · 扫描识别', ' · OCR')}</figcaption>
      <p dir="auto">{change.revisedLead ?? change.lead}{change.after && <ins>{change.after}</ins>}{change.revisedTail ?? change.tail}</p>
      {!change.after && <span className="muted">{t('此处的文字已删除', 'Text removed here')}</span>}
    </figure>
  </div>;
}

function RecognitionNotes({ row, showSource }) {
  const { t } = useLanguage();
  const notes = {
    recognized: t('文字来自扫描识别。', 'Wording comes from OCR.'),
    low: t('扫描识别的置信度较低，请核对原页。', 'OCR confidence is low. Check the original page.'),
    empty: t('未识别到可比对的文字，请核对原页。', 'OCR found no readable wording. Check the original page.'),
    unavailable: t('扫描识别未完成，请查看页面或重试。', 'OCR did not finish. Review the page or try again.'),
    fallback: t('扫描识别未取得文字，使用 PDF 的现有文字。', 'OCR produced no wording. Existing PDF text was used.'),
  };
  return revisionOcrNotes(row).filter(({ status }) => showSource || status !== 'recognized').map(({ side, page, status }) =>
    <p key={side + ':' + page} className={status === 'recognized' ? 'muted' : 'revision-coverage-note'}>
      {side === 'earlier' ? t('较早版本第 {page} 页', 'Earlier page {page}', { page }) :
        t('修订版本第 {page} 页', 'Revised page {page}', { page })} · {notes[status]}
    </p>);
}

function WordingCoverage({ wording }) {
  const { t } = useLanguage();
  const { earlier, revised } = wording.coverage;
  return <>
    {wording.limited && <p className="revision-coverage-note">{t('所选正文太长。缩小页码范围后再比较文字。',
      'The selected text is too long. Choose a smaller page range to compare the wording.')}</p>}
    {Boolean(earlier.length || revised.length) && <p className="revision-coverage-note">{t('以下页面缺少完整可读的文字，附近的文字变化需要核对。',
      'Some wording near these pages could not be checked.')}
      {earlier.length > 0 && ' ' + t('较早版本', 'Earlier') + ' · ' + revisionPageLabel(earlier, t)}
      {revised.length > 0 && ' ' + t('修订版本', 'Revised') + ' · ' + revisionPageLabel(revised, t)}</p>}
    {Boolean(wording.hidden) && <p className="revision-coverage-note">{t('变化清单已达上限。缩小页码范围可以逐条查看剩余变化。',
      'The change list reached its limit. Choose a smaller page range to review the remaining changes.')}</p>}
  </>;
}

function RevisionPairing({ row, selection, adjust, adjusting, reset }) {
  const { t } = useLanguage();
  const anchor = row.earlier ? 'earlier' : 'revised';
  const other = anchor === 'earlier' ? 'revised' : 'earlier';
  const [page, setPage] = useState(row[other] ?? '');
  return <details className="revision-pairing">
    <summary><Settings2 size={15} aria-hidden="true" />{t('校正页面配对', 'Adjust page pairing')}</summary>
    <form onSubmit={(event) => {
      event.preventDefault();
      adjust({ [anchor]: row[anchor], [other]: Number(page) || null });
    }}>
      <label className="field">{other === 'revised' ? t('配对的修订页', 'Revised page to pair') : t('配对的较早页', 'Earlier page to pair')}
        <select value={page} onChange={(event) => setPage(event.target.value)} disabled={adjusting}>
          <option value="">{t('单独列出此页', 'Leave this page unpaired')}</option>
          {selection[other].map((entry) => <option key={entry} value={entry}>{revisionPageLabel([entry], t)}</option>)}
        </select>
      </label>
      <button type="submit" disabled={adjusting || (Number(page) || null) === row[other]} className="button">
        {t('应用配对', 'Apply pairing')}
      </button>
      {reset && <Button disabled={adjusting} onClick={reset}>{t('恢复自动配对', 'Restore automatic pairing')}</Button>}
    </form>
    <p className="muted">{t('已有配对的页面被选中后，原来的另一页会单独列出。', 'If the chosen page already has a match, its former partner will be listed separately.')}</p>
  </details>;
}

export function RevisionResults({ findings, wording, earlier, revised, signal, names, selection, options, busy, adjust, reset, setup, exportReport }) {
  const { t, formatNumber } = useLanguage();
  const [filter, setFilter] = useState(wording && !options.appearance ? 'text' :
    findings.some(hasChanges) ? 'changes' : findings.some(needsReview) ? 'review' : 'pages');
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(null);
  const [offset, setOffset] = useState(0);
  const [view, setView] = useState('');
  const [overlay, setOverlay] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [reportScope, setReportScope] = useState('all');
  const [includeImages, setIncludeImages] = useState(true);
  const counts = useMemo(() => ({
    changes: findings.filter(hasChanges).length, text: wording?.total ?? findings.filter(({ text }) => text?.total > 0).length,
    appearance: findings.filter(({ appearance }) => appearance?.total > 0).length, order: findings.filter(countPage).length,
    review: findings.filter(needsReview).length, pages: findings.filter((row) => !row.sources).length,
  }), [findings, wording]);
  const rows = useMemo(() => {
    const search = query.trim().toLowerCase();
    return findings.map((row) => ({ row, key: revisionKey(row), items: reviewItems(row, filter, search) }))
      .filter(({ items }) => items.length);
  }, [findings, filter, query]);
  const items = useMemo(() => rows.flatMap(({ row, key, items: targets }, rank) =>
    targets.map(({ kind, index }) => ({ row, rank, kind, index, key: key + ':' + kind + ':' + index }))), [rows]);
  const current = items.find((item) => item.key === cursor) ?? items[0];
  const listOffset = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / listSize) * listSize));
  const reviewed = current?.row;
  const activeView = view || (current?.kind === 'text' ? 'text' : 'pages');
  const currentPosition = current ? items.indexOf(current) : -1;
  const select = (item) => {
    setCursor(item.key);
    setOffset(Math.floor(item.rank / listSize) * listSize);
    setView('');
  };
  const applyFilter = (type) => {
    setFilter(type);
    setCursor(null);
    setOffset(0);
    setView('');
  };
  const reviewLabel = t('待核对', 'Needs checking');
  const labels = [
    ['changes', t('所有变化', 'All changes')],
    ...(options.text ? [['text', t('文字', 'Text')]] : []),
    ...(options.appearance ? [['appearance', t('外观', 'Appearance')]] : []),
    ['order', t('页序', 'Page order')],
    ['review', reviewLabel],
    ['pages', t('所有页面', 'All pages')],
  ];
  const appearanceSelected = current?.kind === 'visual';
  const textIndex = current?.kind === 'text' ? current.index : 0;
  const pageNavigation = filter === 'pages' || filter === 'review';
  const views = [
    ...(reviewed?.sources || !wording && options.text && reviewed?.earlier && reviewed?.revised ?
      [{ id: 'text', icon: AlignLeft, label: t('文字', 'Text') }] : []),
    { id: 'pages', icon: FileText, label: t('页面', 'Pages') },
  ];
  const wordingIncomplete = wording && (wording.limited || wording.coverage.earlier.length || wording.coverage.revised.length);
  const status = wording
    ? wording.total
      ? t('{count} 处文字变化', wording.total === 1 ? '{count} wording change' : '{count} wording changes',
        { count: formatNumber(wording.total) })
      : wordingIncomplete ? t('有些文字需要核对', 'Some wording needs checking') : t('未发现文字变化', 'No wording changes')
    : counts.changes
      ? t('{count} 页有变化', counts.changes === 1 ? '{count} page with changes' : '{count} pages with changes',
        { count: formatNumber(counts.changes) })
      : t(counts.review ? '仍有页面需要核对' : '所选范围内未发现变化', counts.review ? 'Some pages need checking' : 'No changes found in the selected pages');
  return <>
    <div className="revision-summary">
      <div className="revision-summary-status">
        <strong role="status">{status}</strong>
        {counts.review > 0 && (counts.changes > 0 || wording) &&
          <span className="revision-review-count">{reviewLabel} · {formatNumber(counts.review)}</span>}
      </div>
      <Button icon={Download} variant="primary" disabled={busy} aria-expanded={showReport} aria-controls="revision-report-options"
        onClick={() => setShowReport(!showReport)}>{t('导出报告', 'Export report')}</Button>
      <div className="revision-summary-files">
        <span dir="auto" title={names[0]}>{names[0]}</span><span aria-hidden="true">→</span><span dir="auto" title={names[1]}>{names[1]}</span>
      </div>
      <Button disabled={busy} onClick={setup}>{t('更改文件或页码', 'Change files or page ranges')}</Button>
    </div>
    {wording && <WordingCoverage wording={wording} />}
    {showReport && <section id="revision-report-options" className="revision-report-options" aria-label={t('报告设置', 'Report options')}>
      <label className="field">{t('报告范围', 'Report scope')}
        <select value={reportScope} disabled={busy} onChange={(event) => setReportScope(event.target.value)}>
          <option value="all">{t('全部发现', 'All findings')}</option>
          <option value="filtered">{t('当前筛选', 'Current filter')}</option>
        </select>
      </label>
      {options.text ? <label className="revision-toggle"><input type="checkbox" checked={includeImages} disabled={busy}
        onChange={(event) => setIncludeImages(event.target.checked)} />{t('附上页面图证', 'Include page images')}</label> :
        <p className="muted">{t('源文件限制提取，报告将包含页码和变化统计。', 'Source extraction is restricted. The report will include page references and finding counts.')}</p>}
      <Button variant="primary" disabled={busy} onClick={() => exportReport({
        scope: reportScope, includeImages, filter, query, filterLabel: labels.find(([id]) => id === filter)[1],
      })}>{t('下载报告 PDF', 'Download report PDF')}</Button>
      {reportScope === 'filtered' && filter === 'pages' && <p className="revision-report-note">
        {t('报告收录有变化或待核对的页面。', 'The report includes changes and pages that need checking.')}
      </p>}
    </section>}
    <div className="revision-results">
      <aside className="revision-index" aria-label={t('差异清单', 'Change list')}>
        <label className="field"><span className="sr-only">{t('按变化类型筛选', 'Filter by change type')}</span>
          <select aria-label={t('按变化类型筛选', 'Filter by change type')} value={filter} onChange={(event) => applyFilter(event.target.value)}>
            {labels.map(([id, label]) => <option key={id} value={id}>{label} · {formatNumber(counts[id])}</option>)}
          </select>
        </label>
        <input type="search" value={query} aria-label={t('查找页码或文字变化', 'Find page or changed text')}
          placeholder={t('查找页码或变动文字', 'Find page or changed text')} onChange={(event) => {
            setQuery(event.target.value);
            setOffset(0);
            setCursor(null);
            setView('');
          }} />
        <div className="revision-index-rows">
          {rows.slice(listOffset, listOffset + listSize).map(({ row, key }) => <button type="button" key={key}
            aria-current={reviewed === row ? 'true' : undefined} onClick={() => select(items.find((item) => item.row === row))}>
            <span className="revision-index-pair">{revisionPageLabel(revisionSourcePages(row, 'earlier'), t)}
              <span aria-hidden="true">→</span>{revisionPageLabel(revisionSourcePages(row, 'revised'), t)}</span>
            <RevisionLabels row={row} />
          </button>)}
          {!rows.length && <p className="muted">{filter === 'text' && wording ? t('没有符合条件的文字变化。', 'No wording matches this filter.') :
            t('此筛选下没有页面。', 'No pages match this filter.')}</p>}
        </div>
        {rows.length > listSize && <div className="revision-list-page">
          <IconButton icon={ChevronLeft} label={t('上一组页面', 'Previous page group')} disabled={listOffset === 0} onClick={() => setOffset(listOffset - listSize)} />
          <span>{listOffset + 1}–{Math.min(rows.length, listOffset + listSize)} / {rows.length}</span>
          <IconButton icon={ChevronRight} label={t('下一组页面', 'Next page group')} disabled={listOffset + listSize >= rows.length} onClick={() => setOffset(listOffset + listSize)} />
        </div>}
      </aside>
      {reviewed && <section className="revision-detail" aria-label={t('对比详情', 'Comparison detail')}>
        <div className="revision-review-bar">
          <div className="revision-jumps">
            <IconButton icon={ChevronLeft} label={pageNavigation ? t('上一组配对', 'Previous page pair') : t('上一处变化', 'Previous change')}
              disabled={currentPosition <= 0} onClick={() => select(items[currentPosition - 1])} />
            <span aria-live="polite">{currentPosition + 1} / {items.length}</span>
            <IconButton icon={ChevronRight} label={pageNavigation ? t('下一组配对', 'Next page pair') : t('下一处变化', 'Next change')}
              disabled={currentPosition >= items.length - 1} onClick={() => select(items[currentPosition + 1])} />
          </div>
          <strong>{current.kind === 'text' ? t('文字变化', 'Text change') : appearanceSelected ? t('外观变化', 'Appearance change') :
            current.kind === 'size' ? t('页面尺寸有变', 'Page size changed') : !reviewed.earlier ? t('新增页面', 'Added page') :
              !reviewed.revised ? t('删除页面', 'Removed page') : reviewed.reordered ? t('页面调序', 'Reordered page') :
                t('页面配对', 'Page pair')}</strong>
          <Segmented label={t('对比内容', 'Comparison view')} value={activeView} onChange={setView} items={views} />
        </div>
        <div className="revision-details-body">
          {reviewed.method === 'position' && <p className="revision-coverage-note">{t('按页序推定的配对，可以在下方校正。', 'Paired by position. Check the match or adjust it below.')}</p>}
          {reviewed.textPartial && <p className="revision-coverage-note">{t('只比较了部分可提取的文字。', 'Only part of the extractable text was compared.')}</p>}
          {reviewed.textUnavailable && <p className="revision-coverage-note">{t('有一页的文字无法读取。', 'Text on one of the pages could not be read.')}</p>}
          {reviewed.appearanceUnavailable && <p className="revision-coverage-note">{t('这组页面的外观无法检查。', 'The appearance of this pair could not be checked.')}</p>}
          {reviewed.noVisualCheck && <p className="revision-coverage-note">{t('这两页没有可选文字。勾选图像和版面对比来检查扫描内容。', 'These pages have no selectable text. Include images and layout to compare the scans.')}</p>}
          {(reviewed.ocr || reviewed.recognition) && <RecognitionNotes row={reviewed} showSource={activeView !== 'text' || Boolean(reviewed.sources)} />}
          {activeView === 'text' ? <RevisionWords row={reviewed} index={textIndex} /> : <RevisionPages key={reviewed.sources ? revisionKey(reviewed) : 'page-pair'} row={reviewed} earlier={earlier} revised={revised}
            sessionSignal={signal} region={appearanceSelected ? current.index : null} overlay={overlay} setOverlay={setOverlay} />}
          {reviewed.text?.coarse && <p className="revision-coverage-note">{t('大量文字重写在此合并为一项。', 'Extensive text edits are shown as one change.')}</p>}
          {(reviewed.text?.total > reviewed.text?.changes.length || reviewed.appearance?.total > Math.max(1, reviewed.appearance?.regions.length)) &&
            <p className="revision-coverage-note">{t('本页变化较多，清单中列出前一部分。', 'This pair has more changes than can be listed here.')}</p>}
          {!reviewed.sources && <RevisionPairing key={revisionKey(reviewed)} row={reviewed} selection={selection} adjusting={busy}
            reset={reset && (() => { reset(); applyFilter('pages'); })}
            adjust={(replacement) => adjust(replacement, (updated) => {
              applyFilter('pages');
              setQuery('');
              setCursor(revisionKey(replacement) + ':page:0');
              const related = updated.findIndex((row) => revisionKey(row) === revisionKey(replacement));
              setOffset(Math.floor(Math.max(0, related) / listSize) * listSize);
            })} />}
        </div>
      </section>}
    </div>
  </>;
}
