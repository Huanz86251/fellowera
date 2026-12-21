import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, Dialog, DownloadCopyNotice, Loader, Pagination, Segmented, sizeLabel, useFocusRequest } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { pageSelection, pastePageRange } from '../delivery.js';
import { downloadSelectedPagesLabel, splitByBookmarksLabel } from '../tool-catalog.js';
import { usePdfValue } from '../usePdfValue.js';
import { PageSplitBreaks } from './PageSplitBreaks.jsx';
import { splitAfterPages, splitByBookmarks, splitByPageCount, splitSizeLimit, splitSizeUnits } from './page-split.js';

const previewSize = 6;

export function pageDeliveryErrorMessage(error, split, keepTags, t) {
  if (error.name === 'ExtractLayersError') return t(
    '无法核实 PDF 副本应显示哪些图层。',
    'Could not verify which PDF layers should be visible in the copy.');
  if (error.name === 'ExtractSourceError') return t(
    '无法读取原件的书签或阅读结构。可关闭两个保留选项后再下载。',
    'The source navigation could not be read. Clear the preservation options to download the pages.');
  if (error.name === 'TagTransferError' && keepTags) {
    const message = split ? t(
      '无法核实拆分后的阅读结构。可调整拆分方式，或取消勾选“保留阅读结构”后再下载。',
      'The reading structure could not be verified for this split. Adjust the split or clear Keep reading structure before downloading.') : t(
      '无法核实这些页面的阅读结构。可调整页序，或取消勾选“保留阅读结构”后再下载。',
      'The reading structure could not be verified for these pages. Change the page order or clear Keep reading structure before downloading.');
    return message + '\n' + error.message;
  }
  if (error.name === 'ExtractBookmarksError') return t(
    '无法核实这份副本的书签。可取消勾选“保留匹配的书签”后再下载。',
    'The bookmarks could not be verified for this copy. Clear Keep matching bookmarks before downloading.');
}

export function pageDeliveryNotice(result, copies, zip, t, formatNumber, requestedName) {
  const count = formatNumber(copies);
  const downloaded = zip ? (copies === 1 ?
    t('已下载 ZIP，含 {count} 份独立 PDF。', 'Downloaded a ZIP with {count} PDF.', { count }) :
    t('已下载 ZIP，含 {count} 份独立 PDF。', 'Downloaded a ZIP with {count} PDFs.', { count })) :
    (copies === 1 ? t('已下载 {count} 页。', 'Downloaded {count} page.', { count }) :
      t('已下载 {count} 页。', 'Downloaded {count} pages.', { count }));
  const links = formatNumber(result.skippedLinks);
  const inactive = result.skippedLinks > 0 && (zip ? (result.skippedLinks === 1 ?
    t('独立文件中有 {count} 个页内链接不可跳转。', '{count} page link is inactive in the separate PDFs.', { count: links }) :
    t('独立文件中有 {count} 个页内链接不可跳转。', '{count} page links are inactive in the separate PDFs.', { count: links })) :
    (result.skippedLinks === 1 ?
      t('副本中有 {count} 个页内链接不可跳转。', '{count} page link is inactive in the copy.', { count: links }) :
      t('副本中有 {count} 个页内链接不可跳转。', '{count} page links are inactive in the copy.', { count: links })));
  const details = [
    result.bookmarks && t('已保留匹配的书签。', 'Kept matching bookmarks.'),
    result.taggedPages && t('已保留阅读结构。', 'Kept the reading structure.'),
    inactive,
    result.unverifiedLinks && t('部分页内链接无法核实。', 'Some page links could not be verified.'),
  ].filter(Boolean).join(' ');
  return <>{requestedName ? <DownloadCopyNotice name={requestedName} /> : downloaded}{details && ' ' + details}</>;
}

function SplitPreview({ groups, offset, onChange }) {
  const { t, locale, formatNumber } = useLanguage();
  const count = formatNumber(groups.length);
  return <section className="pdf-split-preview" aria-label={t('拆分预览', 'Split preview')}>
    <strong aria-live="polite">{groups.length === 1 ?
      t('将生成 {count} 份 PDF', '{count} PDF in the ZIP', { count }) :
      t('将生成 {count} 份 PDF', '{count} PDFs in the ZIP', { count })}</strong>
    <ul>{groups.slice(offset, offset + previewSize).map(({ first, last, name, bytes }) => <li key={first}>
      <span dir="auto" title={name}>{name}</span><span className="pdf-split-member-meta">
        <small>{first === last ? t('第 {page} 页', 'Page {page}', { page: formatNumber(first) }) :
          t('第 {first}–{last} 页', 'Pages {first}–{last}', { first: formatNumber(first), last: formatNumber(last) })}</small>
        {bytes != null && <small title={t('{count} 字节', '{count} bytes', { count: formatNumber(bytes) })}>{sizeLabel(bytes, locale)}</small>}
      </span>
    </li>)}</ul>
    {groups.length > previewSize && <Pagination offset={offset} total={groups.length} size={previewSize}
      onChange={onChange} countLabel={t('文件', 'files')} />}
  </section>;
}

export function PageExtractDialog({ pageCount, filename, range: initialRange, selected, issue, startZip, split, loadBookmarks,
  doc, pages, revision, preview, allowPreservation, busy, close, download, extractRange }) {
  const { t, locale, direction, formatNumber } = useLanguage();
  const formId = useId();
  const [range, setRange] = useState(initialRange ?? '');
  const [format, setFormat] = useState(startZip ? 'zip' : 'pdf');
  const [chosenMethod, setChosenMethod] = useState(null);
  const [pagesPerFile, setPagesPerFile] = useState(() => String(Math.max(1, Math.min(5, pageCount - 1))));
  const [breakInput, setBreakInput] = useState('');
  const [limitValue, setLimitValue] = useState('1');
  const [limitUnit, setLimitUnit] = useState('MB');
  const [prepared, setPrepared] = useState(null);
  const [limitIssue, setLimitIssue] = useState(null);
  const [bookmarkAttempt, setBookmarkAttempt] = useState(() => split && loadBookmarks ? 1 : 0);
  const [offset, setOffset] = useState(0);
  const [keepTags, setKeepTags] = useState(allowPreservation);
  const [keepBookmarks, setKeepBookmarks] = useState(allowPreservation);
  const [error, setError] = useState(issue ?? '');
  const [notice, setNotice] = useState(null);
  const [packed, setPacked] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [rangeInput, focusRange] = useFocusRequest();
  const [limitInput, focusLimit] = useFocusRequest();
  const attempt = useRef(null);
  const bookmarks = usePdfValue(bookmarkAttempt || null, () => {
    const control = new AbortController();
    return Object.assign(loadBookmarks(control.signal), { abort: () => control.abort() });
  });
  const indices = useMemo(() => split ? null : selected ?? pageSelection(range, pageCount), [split, selected, range, pageCount]);
  const order = indices?.slice(0, 9).map(formatNumber).join(' → ');
  const zip = split || format === 'zip';
  const decimal = useMemo(() => new Intl.NumberFormat(locale).formatToParts(1.5).find(({ type }) => type === 'decimal').value, [locale]);
  const bookmarkProblem = bookmarks.error || (bookmarks.value && bookmarks.value.pageCount !== pageCount);
  const frontTitle = t('前置页', 'Opening pages');
  const chapters = useMemo(() => splitByBookmarks(pageCount, bookmarkProblem ? [] : bookmarks.value?.bookmarks ?? [], frontTitle),
    [pageCount, bookmarkProblem, bookmarks.value, frontTitle]);
  const checkingDefault = chosenMethod === null && bookmarks.pending;
  const splitMethod = chosenMethod ?? (checkingDefault ? null : chapters.length > 1 ? 'bookmarks' : 'count');
  const measuring = split && splitMethod === 'size' && !prepared;
  const sizeLimit = split && splitMethod === 'size' ? splitSizeLimit(limitValue, limitUnit, decimal) : 0;
  const cuts = useMemo(() => breakInput.trim() ? pageSelection(breakInput, pageCount - 1) : [], [breakInput, pageCount]);
  const groups = useMemo(() => {
    if (!split) return undefined;
    switch (splitMethod) {
      case 'count': return splitByPageCount(filename, pageCount, pagesPerFile);
      case 'manual': return splitAfterPages(filename, pageCount, cuts);
      case 'size': return prepared?.groups ?? [];
      case 'bookmarks': return chapters;
      default: return [];
    }
  }, [split, splitMethod, filename, pageCount, pagesPerFile, cuts, prepared, chapters]);
  const outputCount = groups?.length ?? indices?.length ?? 0;
  const ready = split ? sizeLimit > 0 || outputCount > 1 : Boolean(indices);

  useEffect(() => () => attempt.current?.abort(), []);
  useEffect(() => { if (!selected && (!split || splitMethod === 'count')) focusRange(); }, [selected, split, splitMethod, focusRange]);

  function dismiss() {
    attempt.current?.abort();
    close();
  }
  function chooseSplitMethod(method) {
    setChosenMethod(method);
    if (method === splitMethod) return;
    clearPreparation();
    if (method === 'bookmarks') setBookmarkAttempt((current) => current || 1);
  }
  function clearPreparation() {
    setPrepared(null);
    setLimitIssue(null);
    setError('');
    setNotice(null);
    setOffset(0);
  }
  async function submit(event) {
    event.preventDefault();
    if (attempt.current) {
      setStopping(true);
      attempt.current.abort();
      return;
    }
    if (!ready || busy) return;
    const control = new AbortController();
    attempt.current = control;
    setError('');
    setNotice(null);
    setLimitIssue(null);
    setPacked(0);
    try {
      const result = await download(indices, { keepTags, keepBookmarks, zip, groups, sizeLimit, prepared, progress: setPacked }, control.signal, setError);
      if (!result || control.signal.aborted) return;
      if (measuring) {
        if (result.overLimit) setLimitIssue(result.overLimit);
        else setPrepared(result);
      } else if (result.delivery === 'written') close();
      else setNotice(result.notice);
    } finally {
      attempt.current = null;
      setStopping(false);
    }
  }

  let progressText = busy;
  if (stopping) progressText = t('正在停止…', 'Stopping…');
  else if (measuring && packed) progressText = t('已为 {packed} / {count} 页确认大小',
    'Checked {packed} of {count} pages', { packed: formatNumber(packed), count: formatNumber(pageCount) });
  else if (zip && outputCount && !sizeLimit) progressText = split ?
    t('已打包 {packed} / {count} 份文件', 'Packed {packed} of {count} files', { packed: formatNumber(packed), count: formatNumber(outputCount) }) :
    t('已打包 {packed} / {count} 页', 'Packed {packed} of {count} pages', { packed: formatNumber(packed), count: formatNumber(outputCount) });

  return <Dialog title={split ? t('拆分 PDF', 'Split PDF') : t('提取指定页', 'Extract page range')} dismiss={dismiss}
    className="pdf-page-delivery" dir={direction}
    description={split ? t('将整份文档拆成多份 PDF，一次下载。', 'Divide the document into separate PDFs in one ZIP.') :
      selected ? t('下载当前选择的页面。', 'Download the current page selection.') :
      t('输入页码，例如 1、3-5。下载文件沿用输入顺序。', 'Enter pages such as 1, 3-5. The download follows the entered order.')}>
    <div className="pdf-tool-stack">
      <form id={formId} onSubmit={submit} hidden />
      {split ? <>
        <div className="pdf-split-methods"><Segmented label={t('拆分方式', 'Split method')} value={splitMethod} onChange={chooseSplitMethod} items={[
          { id: 'count', label: t('按页数', 'By page count'), disabled: Boolean(busy) },
          { id: 'bookmarks', label: t(...splitByBookmarksLabel), disabled: Boolean(busy) || !loadBookmarks },
          { id: 'manual', label: t('手动选切点', 'Choose cut points'), disabled: Boolean(busy) },
          { id: 'size', label: t('按文件大小', 'By file size'), disabled: Boolean(busy) },
        ]} /></div>
        {splitMethod === 'count' && <>
          <label className="field">{t('每份 PDF 的页数', 'Pages per PDF')}
            <input form={formId} ref={rangeInput} value={pagesPerFile} dir="ltr" inputMode="numeric" maxLength={12} disabled={Boolean(busy)}
              onChange={(event) => { setPagesPerFile(event.target.value); setOffset(0); setNotice(null); }} />
          </label>
          {!groups.length && <p className="muted">{t('输入 1 至 {max} 之间的整数。',
            'Enter a whole number from 1 to {max}.', { max: formatNumber(pageCount - 1) })}</p>}
        </>}
        {(checkingDefault || splitMethod === 'bookmarks') && (bookmarks.pending ? <Loader>{t('正在读取书签…', 'Reading bookmarks…')}</Loader> :
          bookmarkProblem ? <div className="pdf-split-notice"><p className="error-text" role="alert">{t('无法读取当前文档的书签。', 'The bookmarks could not be read.')}</p>
            <Button onClick={() => { setBookmarkAttempt((current) => current + 1); setOffset(0); }}>{t('重试', 'Retry')}</Button></div> :
          !groups.length && <p className="muted">{t('需要一个指向首页之后的顶层书签才能拆分。', 'A top-level bookmark after the first page is needed to split here.')}</p>)}
        {splitMethod === 'manual' && <PageSplitBreaks doc={doc} pages={pages} revision={revision} preview={preview} cuts={cuts}
          input={breakInput} onChange={(value) => { setBreakInput(value); setOffset(0); setNotice(null); }} formId={formId} busy={Boolean(busy)} />}
        {splitMethod === 'size' && <>
          <div className="pdf-split-size-fields">
            <label className="field">{t('每份 PDF 的大小上限', 'Maximum size per PDF')}
              <input form={formId} ref={limitInput} value={limitValue} dir="ltr" inputMode={limitUnit === 'B' ? 'numeric' : 'decimal'} maxLength={16} disabled={Boolean(busy)} aria-invalid={!sizeLimit || undefined}
                onChange={(event) => { setLimitValue(event.target.value); clearPreparation(); }} />
            </label>
            <label className="field">{t('单位', 'Unit')}
              <select value={limitUnit} disabled={Boolean(busy)} onChange={(event) => { setLimitUnit(event.target.value); clearPreparation(); }}>
                {Object.keys(splitSizeUnits).map((unit) => <option key={unit}>{unit}</option>)}
              </select>
            </label>
          </div>
          {limitIssue ? <div className="pdf-split-notice">
            <p className="error-text" role="alert">{t('第 {page} 页单独导出需要 {count} 字节。可提高上限，或先压缩原文件。',
              'Page {page} alone needs {count} bytes. Raise the limit or compress the source first.',
              { page: formatNumber(limitIssue.page), count: formatNumber(limitIssue.bytes) })}</p>
            <Button onClick={() => { setLimitValue(String(limitIssue.bytes)); setLimitUnit('B'); clearPreparation(); focusLimit(); }}>
              {t('使用 {count} 字节', 'Use {count} bytes', { count: formatNumber(limitIssue.bytes) })}</Button>
          </div> : !prepared && <p className="muted">{sizeLimit ? t('先准备 ZIP，核对每份 PDF 的实际大小。',
            'Prepare the ZIP to check the actual size of each PDF.') : t('请输入一个大于零的有效大小。', 'Enter a valid size greater than zero.')}</p>}
        </>}
        {groups.length > 0 && <SplitPreview groups={groups} offset={offset} onChange={setOffset} />}
        {groups.length > 0 && <p className="muted">{t('每份 PDF 保留文件内可跳转的链接。', 'Page links stay active within each PDF.')}</p>}
      </> : !selected && <>
        <label className="field">{t('提取的页码', 'Pages to extract')}
          <input form={formId} ref={rangeInput} value={range} onPaste={pastePageRange} dir="ltr" disabled={Boolean(busy)}
            aria-invalid={!indices || undefined} aria-describedby={!indices ? formId + '-range' : undefined}
            onChange={(event) => { setRange(event.target.value); setNotice(null); }} />
        </label>
        {!indices && <p className="muted" id={formId + '-range'}>{t('请输入 1 至 {max} 的页码。',
          'Enter page numbers from 1 to {max}.', { max: formatNumber(pageCount) })}</p>}
      </>}
      {indices && <p className="muted" aria-live="polite">
        {t('提取顺序 · {order}', 'Page order · {order}', { order: direction === 'rtl' ? '\u2066' + order + '\u2069' : order })}
        {indices.length > 9 && t(' … 共 {count} 页', ' … {count} pages', { count: formatNumber(indices.length) })}
      </p>}
      {!split && <Segmented label={t('下载格式', 'Download format')} value={format} onChange={(value) => { setFormat(value); setNotice(null); }} items={[
        { id: 'pdf', label: t('一份 PDF', 'One PDF'), disabled: Boolean(busy) },
        { id: 'zip', label: t('每页一份 PDF（ZIP）', 'Separate PDFs (ZIP)'), disabled: Boolean(busy) },
      ]} />}
      {!split && zip && <p className="muted">{t('每页单独生成 PDF，以提取前的页码命名。跨页链接在独立文件中会失效。',
        'Each PDF is named after its page number before extraction. Links between pages become inactive.')}</p>}
      {allowPreservation && <>
        <label className="check-label"><input type="checkbox" checked={keepBookmarks} disabled={Boolean(busy)}
          onChange={(event) => { setKeepBookmarks(event.target.checked); clearPreparation(); }} />{t('保留匹配的书签', 'Keep matching bookmarks')}</label>
        <label className="check-label"><input type="checkbox" checked={keepTags} disabled={Boolean(busy)}
          onChange={(event) => { setKeepTags(event.target.checked); clearPreparation(); }} />{t('保留阅读结构', 'Keep reading structure')}</label>
      </>}
      {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      {notice && <p className="muted" role="status">{notice}</p>}
      {busy && <Loader value={stopping ? undefined : packed} max={measuring ? pageCount : zip && !sizeLimit ? outputCount : undefined}
        phase={stopping ? 'stop' : measuring ? 'measure' : 'pack'}>{progressText}</Loader>}
      <div className="dialog-actions"><Button onClick={dismiss}>{notice ? t('关闭', 'Close') : t('取消', 'Cancel')}</Button>
        {split && extractRange && <Button onClick={extractRange} disabled={Boolean(busy)}>
          {t('提取指定页', 'Extract page range')} · {t('一份 PDF', 'One PDF')}
        </Button>}
        <button form={formId} type="submit" className="button primary" disabled={!ready} aria-disabled={stopping || undefined}>
          {busy ? t('停止并保留选择', 'Stop and keep selection') : measuring ? t('准备 ZIP', 'Prepare ZIP') :
            zip ? t('下载 ZIP', 'Download ZIP') : t(...downloadSelectedPagesLabel)}
        </button></div>
    </div>
  </Dialog>;
}
