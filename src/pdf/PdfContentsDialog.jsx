import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, Eye, ListOrdered, Search, Square } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Dialog, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { bookmarkQueryText } from './bookmarks.js';
import { GeneratedPdfPreview } from './GeneratedPdfPreview.jsx';
import { indexPageLabels } from './page-label-navigation.js';
import { contentsWorker, prepareContentsCopy } from './pdf-contents-client.js';
import { contentsEntryLimit, contentsLevels, contentsPrintLabels, contentsTextSizes, defaultContentsOptions,
  selectContentsEntries } from './pdf-contents-layout.js';
import { PdfPageJump } from './PdfPageJump.jsx';
import { headingBookmarksTitle, pdfContentsTitle, printedBookmarksTitle } from './tool-catalog.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import './pdf-contents.css';

const listSize = 9;
const problems = {
  signed: ['插入目录需要未签署的 PDF。', 'Inserting contents requires an unsigned PDF.'],
  encrypted: ['受保护的 PDF 需要使用未加密的副本。', 'Use an unencrypted copy of the protected PDF.'],
  xfa: ['这份 PDF 含有需要在原表单环境中保留的 XFA 页面。', 'This PDF contains XFA pages that need their original form environment.'],
  'too-large': ['目录工具每次处理的 PDF 上限为 128 MiB。', 'The contents tool accepts PDFs up to 128 MiB.'],
};
const entryStatus = {
  heading: ['分组标题', 'Section heading'],
  external: ['指向文档以外', 'Outside this PDF'],
  unresolved: ['找不到目标页', 'Destination unavailable'],
};

function ContentsOptions({ draft, setting, position, placement, page, scan, index, pendingPage, setPendingPage,
  choosePage, busy, maxDepth, titleRef, titleIssue, restoreTitle }) {
  const { t, formatNumber } = useLanguage();
  const titleIssueId = useId();
  return <fieldset className="contents-settings" disabled={busy}>
    <label className="field">{t('目录标题', 'Contents title')}
      <input ref={titleRef} dir="auto" value={draft.title} onChange={(event) => setting('title', event.target.value)} maxLength={160}
        aria-invalid={titleIssue ? true : undefined} aria-describedby={titleIssue ? titleIssueId : undefined} /></label>
    {titleIssue && <div className="contents-title-recovery">
      <p id={titleIssueId} role="alert" className="error-text">{t('本机 PDF 字体无法绘制这个标题。请编辑标题后重新预览。',
        'The local PDF font cannot draw this title. Edit it and preview again.')}</p>
      <Button onClick={restoreTitle}>{t('使用默认标题', 'Use default title')}</Button>
      <DiagnosticDetails label={t('技术详情', 'Technical details')} message={titleIssue} />
    </div>}
    <label className="field">{t('插入位置', 'Insert at')}
      <select value={position} onChange={(event) => placement(event.target.value)}>
        <option value="front">{t('文档最前面', 'Beginning')}</option>
        <option value="cover">{t('封面之后', 'After the first page')}</option>
        <option value="before">{t('指定页之前', 'Before a chosen page')}</option>
        <option value="end">{t('文档末尾', 'End')}</option>
      </select></label>
    {position === 'before' && <>
      <PdfPageJump current={page} pages={scan.total} index={index} disabled={busy}
        go={choosePage} onDraft={setPendingPage} label={t('插入前的页面', 'Page to insert before')} submitLabel={t('选用此页', 'Use page')} />
      {pendingPage && <p className="muted">{t('确认页码后即可预览。', 'Confirm the typed page to preview.')}</p>}
    </>}
    <label className="field">{t('书签层级', 'Bookmark levels')}
      <select value={draft.levels} onChange={(event) => setting('levels', Number(event.target.value))}>
        <option value={contentsLevels}>{t('所有层级', 'All levels')}</option>
        {Array.from({ length: maxDepth - 1 }, (_, i) => i + 1).map((value) =>
          <option key={value} value={value}>{value === 1 ? t('仅顶层', 'Top level only') :
            t('前 {count} 层', 'First {count} levels', { count: formatNumber(value) })}</option>)}
      </select></label>
    <label className="field">{t('纸张', 'Paper size')}
      <select value={draft.paper} onChange={(event) => setting('paper', event.target.value)}>
        {scan.match && <option value="match">{t('与首页相同', 'Match first page')}</option>}
        <option value="a4">A4</option>
        <option value="letter">Letter</option>
      </select></label>
    <label className="field">{t('正文字号', 'Font size')}
      <select dir="ltr" value={draft.textSize} onChange={(event) => setting('textSize', Number(event.target.value))}>
        {contentsTextSizes.map((size) => <option key={size} value={size}>{formatNumber(size)} pt</option>)}
      </select></label>
    <label className="field">{t('目录显示的页码', 'Numbers printed in the contents')}
      <select value={draft.numbers} onChange={(event) => setting('numbers', event.target.value)}>
        <option value="labels">{t('原文档页标', 'Original page labels')}</option>
        <option value="physical">{t('插入后的实际页序', 'Physical pages after insertion')}</option>
      </select></label>
    {scan.canAddBookmark && <label className="contents-check">
      <input type="checkbox" checked={draft.bookmark} onChange={(event) => setting('bookmark', event.target.checked)} />
      <span>{t('为目录页添加书签', 'Add a bookmark for the contents')}</span>
    </label>}
  </fieldset>;
}

function ContentsEntries({ matched, scan, query, setQuery, excluded, toggle, updateMatches, blocked, busy, selectedCount, headings }) {
  const { t, formatNumber } = useLanguage();
  const [offset, setOffset] = useState(0);
  const shown = Math.min(offset, Math.max(0, Math.floor((matched.length - 1) / listSize) * listSize));
  const active = matched.filter(({ availability }) => availability === 'link');
  const selected = active.filter(({ id }) => !excluded.has(id)).length;
  return <section className="contents-entries" aria-label={t('目录书签', 'Bookmarks for the contents')}>
    <div className="contents-list-heading"><h3>{t('选择书签', 'Choose bookmarks')}</h3>
      <span role="status">{t('已选 {count} 个链接', selectedCount === 1 ? '{count} link selected' : '{count} links selected',
        { count: formatNumber(selectedCount) })}</span>
    </div>
    <div className="contents-search">
      <Search size={17} aria-hidden="true" />
      <input type="search" value={query} disabled={busy} placeholder={t('搜索标题或页标', 'Search title or page label')}
        aria-label={t('搜索目录书签', 'Search contents bookmarks')} onChange={(event) => {
          setOffset(0); setQuery(event.target.value);
        }} />
    </div>
    {blocked > 0 && <p className="muted">{t('{count} 项没有可用的页内目标。', blocked === 1 ?
      '{count} entry has no usable destination in this PDF.' : '{count} entries have no usable destination in this PDF.',
      { count: formatNumber(blocked) })}</p>}
    <div className="contents-list-actions">
      <Button disabled={busy || selected === active.length} onClick={() => updateMatches(active, true)}>
        {t('选中筛选结果', 'Select matching')}</Button>
      <Button disabled={busy || selected === 0} onClick={() => updateMatches(active, false)}>
        {t('取消筛选结果', 'Clear matching')}</Button>
    </div>
    {matched.length ? <ul className="contents-bookmarks">{matched.slice(shown, shown + listSize).map((row) => {
      const available = row.availability === 'link';
      const heading = headings.has(row.id);
      const title = row.title || t('未命名书签', 'Untitled bookmark');
      const physical = '#' + formatNumber(row.pageNumber ?? 0);
      const pageLabel = available && scan.labels[row.pageNumber - 1];
      return <li key={row.id} className="contents-bookmark" style={{ '--contents-indent': Math.min(row.depth, 6) }}>
        <label className="contents-entry-label">
          <input type="checkbox" disabled={busy || !available} checked={heading || available && !excluded.has(row.id)}
            aria-label={title} onChange={(event) => toggle(row.id, event.target.checked)} />
          <bdi title={title}>{title}</bdi>
          <small>{available ? <>{pageLabel && pageLabel !== String(row.pageNumber) && <bdi>{pageLabel} </bdi>}<bdi>{physical}</bdi></> :
            heading ? t('保留分组标题', 'Included heading') :
            t(...entryStatus[row.availability])}</small>
        </label>
      </li>;
    })}</ul> : <p className="muted" role="status">{t('没有匹配的书签。', 'No matching bookmarks.')}</p>}
    {matched.length > listSize && <Pagination offset={shown} size={listSize} total={matched.length}
      onChange={setOffset} countLabel={t('个书签', 'bookmarks')} />}
  </section>;
}

export function PdfContentsDialog({ filename, currentPage, encrypted, source, loadFile, close, apply, openCopy, editBookmarks,
  findHeadings, readContents, report, retrySource }) {
  const { t, locale, direction, formatNumber } = useLanguage();
  const print = contentsPrintLabels(locale, t);
  const [draft, setDraft] = useState(() => ({ ...defaultContentsOptions, title: print.title }));
  const [position, setPosition] = useState('front'), [chosenPage, setChosenPage] = useState(currentPage);
  const [pendingPage, setPendingPage] = useState(false), [query, setQuery] = useState('');
  const [excluded, setExcluded] = useState(() => new Set());
  const [output, setOutput] = useState(null), [view, setView] = useState('entries'), [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(''), [notice, setNotice] = useState('');
  const [titleIssue, setTitleIssue] = useState('');
  const task = useRef(null);
  const [titleRef, focusTitle] = useFocusRequest();
  const [previewRef, focusPreview] = useFocusRequest();
  const { scan, original, error, setError, request } = usePdfCopySource({
    encrypted, source, loadFile, createWorker: contentsWorker, inspectOnly: true,
    onReady: (value) => setDraft((old) => ({ ...old, paper: value.match ? 'match' : 'a4', bookmark: value.canAddBookmark })),
  });
  const { included, eligible, blocked, maxDepth } = useMemo(() => {
    if (scan?.status !== 'ready') return { included: [], eligible: 0, blocked: 0, maxDepth: 1 };
    let eligible = 0, blocked = 0, maxDepth = 1;
    for (const row of scan.entries) {
      if (row.availability === 'link') { eligible++; maxDepth = Math.max(maxDepth, row.depth + 1); }
      else if (row.availability !== 'heading') blocked++;
    }
    return { included: selectContentsEntries(scan.entries, draft.levels, excluded), eligible, blocked, maxDepth };
  }, [scan, draft.levels, excluded]);
  const labels = useMemo(() => scan?.labels ? indexPageLabels(scan.labels) : null, [scan]);
  const matched = useMemo(() => {
    if (!scan?.entries) return [];
    const term = bookmarkQueryText(query.trim());
    return scan.entries.filter((row) => row.depth < draft.levels && (!term ||
      bookmarkQueryText(row.title + ' ' + (scan.labels[row.pageNumber - 1] ?? '') + ' #' + (row.pageNumber ?? '')).includes(term)));
  }, [scan, draft.levels, query]);
  const linked = included.filter(({ availability }) => availability === 'link').length;
  const headings = new Set(included.filter(({ availability }) => availability === 'heading').map(({ id }) => id));
  const canDeliver = ready && (position !== 'before' || !pendingPage);
  const canPreview = linked > 0 && included.length <= contentsEntryLimit && Boolean(draft.title.trim()) &&
    (position !== 'before' || !pendingPage);
  const problem = problems[scan?.status];
  useEffect(() => () => task.current?.abort(), []);

  function change(update) {
    update();
    setOutput(null);
    setView('entries');
    setReady(false);
    setError('');
    setNotice('');
  }
  function setting(key, value) {
    if (key === 'title') setTitleIssue('');
    change(() => setDraft((old) => ({ ...old, [key]: value })));
  }
  function restoreTitle() {
    setting('title', print.title);
    focusTitle();
  }
  function placement(value) {
    const offset = { front: 0, cover: 1, before: chosenPage - 1, end: scan.total }[value];
    change(() => {
      setPosition(value);
      setPendingPage(false);
      setDraft((old) => ({ ...old, offset }));
    });
  }
  function choosePage(page) {
    setChosenPage(page);
    setting('offset', page - 1);
  }
  function select(rows, checked) {
    change(() => setExcluded((old) => {
      const next = new Set(old);
      for (const { id } of rows) if (checked) next.delete(id); else next.add(id);
      return next;
    }));
  }

  async function preview() {
    if (!canPreview || busy) return;
    const controller = new AbortController();
    task.current = controller;
    const session = request.current.signal;
    const signal = AbortSignal.any([session, controller.signal]);
    setBusy('preview'); setError(''); setNotice(''); setTitleIssue('');
    try {
      const result = await prepareContentsCopy({ file: original, original: source.file, excluded: [...excluded], base: document.baseURI,
        draft: { ...draft, folio: print.folio, untitled: print.untitled } }, signal);
      if (result.status !== 'ready') { setError(problems[result.status] ? t(...problems[result.status]) : result.status); return; }
      const { bytes, ...details } = result;
      setReady(false);
      setOutput({ ...details, file: new Blob([bytes], { type: 'application/pdf' }) });
      setView('preview');
      focusPreview();
    } catch (issue) {
      if (session.aborted) return;
      if (controller.signal.aborted) setNotice(t('预览已停止。可以继续使用当前设置。', 'Preview stopped. Your choices are still available.'));
      else if (issue.name === 'PdfContentsTitleFontError') {
        setTitleIssue(issue.message);
        focusTitle();
      } else setError(issue.message);
    } finally {
      task.current = null;
      if (!session.aborted) setBusy('');
    }
  }

  async function finish(action) {
    if (!output || !canDeliver || busy) return;
    const { signal } = request.current;
    const name = filename.replace(/\.pdf$/iu, '') + '-with-contents.pdf';
    setBusy(action); setError('');
    try {
      if (action === 'apply') await apply(output, original.size, signal, setError);
      else if (action === 'open') await openCopy(new File([output.file], name, { type: 'application/pdf' }), true, output.offset + 1);
      else {
        await saveCopy(name, output.file.size, () => output.file, signal);
        report(t('已下载带目录的 PDF。', 'Downloaded the PDF with contents.'));
      }
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message);
    } finally { if (!signal.aborted) setBusy(''); }
  }

  const hasEntries = scan?.status === 'ready' && eligible > 0;
  return <Dialog className="pdf-contents-dialog" dir={direction} title={t(...pdfContentsTitle)} dismiss={busy === 'apply' ? () => {} : close}
    description={t('从 PDF 书签制作可点击、可打印的目录。先检查生成的页面，再下载或插入。',
      'Turn PDF bookmarks into printable contents with clickable entries. Review the generated pages before saving.')}>
    {!scan && !error && <Loader>{t('正在检查当前 PDF 的书签…', 'Checking the bookmarks in the current PDF…')}</Loader>}
    {problem && <p className="error-text" role="status">{t(...problem)}</p>}
    {scan?.status === 'ready' && !eligible && <div className="contents-empty">
      <ListOrdered size={24} aria-hidden="true" />
      <strong>{t('需要至少一个指向本 PDF 页面的书签', 'Add a bookmark to a page in this PDF')}</strong>
      <p>{t('为章节添加书签后，再来生成目录页。', 'Bookmark the sections you want to include, then create the contents.')}</p>
      <div className="dialog-actions">
        {editBookmarks && <Button onClick={editBookmarks}>{t('编辑书签', 'Edit bookmarks')}</Button>}
        {findHeadings && <Button variant="primary" onClick={findHeadings}>{t(...headingBookmarksTitle)}</Button>}
        {readContents && <Button onClick={readContents}>{t(...printedBookmarksTitle)}</Button>}
      </div>
    </div>}
    {hasEntries && <div className="contents-workspace">
      <ContentsOptions {...{ draft, setting, position, placement, scan, pendingPage, setPendingPage, choosePage, maxDepth }}
        page={chosenPage} index={labels} busy={Boolean(busy)} titleRef={titleRef} titleIssue={titleIssue} restoreTitle={restoreTitle} />
      <div className="contents-review">
        {output && <strong>{t('{count} 页目录', output.inserted === 1 ? '{count} contents page' : '{count} contents pages',
          { count: formatNumber(output.inserted) })}</strong>}
        {output && view === 'preview' ? <GeneratedPdfPreview file={output.file} total={output.total} offset={output.offset}
          count={output.inserted} signal={request.current.signal} ready={setReady} focusRef={previewRef}
          title={t('目录页预览', 'Contents page preview')} pageLabel={t('目录预览页码', 'Contents preview page')}
          imageLabel={(page) => t('生成的目录第 {page} 页', 'Generated contents page {page}', { page: formatNumber(page) })}
          caption={(page) => t('PDF 第 {page} 页', 'PDF page {page}', { page: formatNumber(output.offset + page) })} /> :
          <ContentsEntries {...{ matched, scan, query, setQuery, excluded, blocked, headings }} selectedCount={linked}
            busy={Boolean(busy)} toggle={(id, checked) => select([{ id }], checked)} updateMatches={select} />}
      </div>
    </div>}
    {included.length > contentsEntryLimit && <p className="error-text" role="status">
      {t('一次最多生成 5,000 个目录项。请选择较少的书签层级或条目。', 'Choose fewer bookmark levels or entries. One contents copy supports up to 5,000 entries.')}</p>}
    {busy === 'preview' && <Loader>{t('正在生成目录预览…', 'Creating the contents preview…')}</Loader>}
    {notice && <p role="status" className="muted">{notice}</p>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    <div className="dialog-actions contents-footer">
      {!scan && error && <Button onClick={retrySource}>{t('重试读取书签', 'Retry reading bookmarks')}</Button>}
      {output ? <Button className="contents-review-toggle" disabled={Boolean(busy)} onClick={() => {
        const next = view === 'preview' ? 'entries' : 'preview';
        setView(next);
        if (next === 'preview') focusPreview();
      }}>{view === 'preview' ? t('返回书签', 'Review bookmarks') : t('查看生成页', 'View generated pages')}</Button> :
        <Button onClick={close}>{t('关闭', 'Close')}</Button>}
      {busy === 'preview' && <Button icon={Square} onClick={() => task.current?.abort()}>{t('停止预览', 'Stop preview')}</Button>}
      {hasEntries && !output && <Button icon={Eye} variant="primary" disabled={!canPreview || Boolean(busy)} onClick={preview}>
        {t('预览目录', 'Preview contents')}</Button>}
      {output && (apply || openCopy) && <Button icon={ArrowUpRight} disabled={!canDeliver || Boolean(busy)}
        onClick={() => finish(apply ? 'apply' : 'open')}>{apply ? t('插入当前 PDF', 'Insert into this PDF') : t('打开生成的副本', 'Open generated copy')}</Button>}
      {output && <Button icon={ArrowDownToLine} variant="primary" disabled={!canDeliver || Boolean(busy)} onClick={() => finish('download')}>
        {t('下载 PDF', 'Download PDF')}</Button>}
    </div>
  </Dialog>;
}
