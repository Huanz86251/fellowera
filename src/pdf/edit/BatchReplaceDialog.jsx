import { useEffect, useId, useMemo, useState } from 'react';
import { Replace, Search } from 'lucide-react';
import { sliceText } from '@embedpdf/engine-core';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, useFocusRequest } from '../../shared/ui.jsx';
import { DeliveryComparison } from '../DeliveryComparison.jsx';
import { pageSelection, pastePageRange } from '../delivery.js';
import { normalizePdfText } from '../pdf-text-layout.js';
import { runPdfTask } from '../pdf-task-client.js';
import { batchReplaceTitle } from '../tool-catalog.js';
import { usePdfCopyOperation } from '../usePdfCopyOperation.js';
import { batchReplacementLimit, replacementCapitalization, replacementLines, replacementPreviewArea } from './replacement.js';
import { makeTextEditWorker } from './replacement-client.js';
import { ReplacementFailure } from './ReplacementFailure.jsx';
import { replacementOrderNotice, retainedReadingTags } from './replacement-messages.js';
import { cancellable, pageKey } from './session.js';
import { MatchSnippet, useEditTextSearch } from './text-search.jsx';
import './batch-replace.css';

const labels = { section: ['对照批量替换', 'Compare text replacements'], copy: ['替换后', 'Replaced'],
  divider: ['原页与替换后页面的分界', 'Original and replaced page divider'] };
const resultsPerPage = 16;

function collectMatches(value, pages) {
  const results = [];
  for (const match of value?.matches ?? []) {
    const page = pages.get(pageKey(match.page));
    if (!page) continue;
    results.push({ id: page.index + '/' + match.start + '/' + match.count, match, page,
      lines: replacementLines(page, match, { visibleOnly: true, allowUserUnit: true }) });
  }
  return results.sort((a, b) => a.page.index - b.page.index || a.match.start - b.match.start);
}

async function buildChoices(doc, matches, signal) {
  const groups = new Map();
  for (const { id, match, page, lines } of matches) {
    if (!groups.has(page.index)) {
      const snapshot = await cancellable(doc.page(page.ref).text.get(), signal);
      groups.set(page.index, { index: page.index, snapshot, choices: [] });
    }
    const { snapshot, choices } = groups.get(page.index);
    const { start, count } = match;
    choices.push({ id, start, count, charCount: snapshot.charCount, lines, old: sliceText(snapshot, match).trim() });
  }
  return [...groups.values()].map(({ index, choices }) => ({ index, choices }));
}

export function BatchReplaceDialog({ doc, pages, source, loadFile, writing, close, apply }) {
  const { t, direction, formatNumber } = useLanguage();
  const fieldId = useId();
  const [find, setFind] = useState('');
  const [replacement, setReplacement] = useState('');
  const [range, setRange] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [preserve, setPreserve] = useState(true);
  const preserveCapitalization = preserve && !matchCase;
  const [wholeWord, setWholeWord] = useState(false);
  const [selection, setSelection] = useState(null);
  const [offset, setOffset] = useState(0);
  const [problems, setProblems] = useState([]);
  const [candidate, setCandidate] = useState(null);
  const [ready, setReady] = useState(false);
  const [findField, focusFind] = useFocusRequest();
  const [previewRef, focusPreview] = useFocusRequest();
  const [resultsRef, focusResults] = useFocusRequest();
  const { value, error, pending, progress, search, clear } = useEditTextSearch(doc);
  const job = usePdfCopyOperation(source.signal);
  const pageMap = useMemo(() => new Map(pages.map((page) => [pageKey(page.ref), page])), [pages]);
  const results = useMemo(() => collectMatches(value, pageMap), [value, pageMap]);
  const rangePages = useMemo(() => range.trim() ? pageSelection(range, pages.length) : undefined, [range, pages.length]);
  const newText = normalizePdfText(replacement).trim();
  const eligible = results.filter(({ lines, match }) => {
    const old = normalizePdfText(match.snippet?.match ?? match.term).trim();
    return lines && old !== replacementCapitalization(old, newText, preserveCapitalization);
  });
  const eligibleIds = new Set(eligible.map(({ id }) => id));
  const defaultChecked = value?.truncated ? new Set() : eligibleIds;
  const checked = selection ?? defaultChecked;
  const selected = eligible.filter(({ id }) => checked.has(id));
  const blocked = new Set(problems.map(({ id, index }) => id ?? index));
  const isBlocked = ({ id, page }) => blocked.has(id) || blocked.has(page.index);
  const pageLabel = (index) => t('第 {page} 页', 'Page {page}', { page: formatNumber(index + 1) });
  const matchCount = { count: formatNumber(results.length) };
  const locking = Boolean(pending || job.busy || writing);

  useEffect(() => {
    if (window.matchMedia('(min-width: 721px) and (pointer: fine)').matches) focusFind();
  }, [focusFind]);

  function resetProblems() {
    setProblems([]);
    job.setError('');
  }
  function configure(setter, event) {
    setter(event.target.type === 'checkbox' ? event.target.checked : event.target.value);
    clear();
    setSelection(null);
    setOffset(0);
    resetProblems();
  }
  function findMatches(event) {
    event.preventDefault();
    if (!find.trim() || rangePages === null || locking) return;
    setSelection(null);
    setOffset(0);
    resetProblems();
    const included = rangePages && new Set(rangePages.map((number) => pageKey(pages[number - 1].ref)));
    void search([{ text: find.trim(), matchCase, wholeWord, matchDiacritics: true,
      from: included ? pages[rangePages[0] - 1].ref : undefined }], {
      keep: included && ((match) => included.has(pageKey(match.page))), maximum: batchReplacementLimit,
    });
  }
  function pick(id, enabled) {
    setSelection((prior) => {
      const next = new Set(prior ?? defaultChecked);
      if (enabled) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  function removeBlocked() {
    setSelection(new Set(selected.filter((entry) => !isBlocked(entry)).map(({ id }) => id)));
    resetProblems();
  }
  function prepare() {
    if (!selected.length || locking) return;
    resetProblems();
    void job.run('prepare', async (signal) => {
      const groups = await buildChoices(doc, selected, signal);
      const file = await loadFile(signal);
      const result = await runPdfTask(makeTextEditWorker, 'The original text processor stopped.', 'replace-batch',
        { file, original: file === source.file ? undefined : source.file, groups, preserveCapitalization, replacement: newText, base: document.baseURI }, signal);
      if (result.status === 'review') {
        setProblems(result.problems);
        focusResults();
        return;
      }
      if (result.status !== 'ready') throw new Error(result.status);
      const areas = new Map(groups.map(({ index, choices }) =>
        [index + 1, { ...replacementPreviewArea(choices.flatMap(({ lines }) => lines), pages[index].userUnit),
          x: 0, width: pages[index].size.width * pages[index].userUnit }]));
      setReady(false);
      setCandidate({ file, copy: new Blob([result.bytes], { type: 'application/pdf' }), count: result.count,
        reduced: result.reduced, typefaces: result.typefaces, readingOrder: result.readingOrder, tagged: result.tagged,
        indices: groups.map(({ index }) => index), crop: (_, page) => areas.get(page) });
      focusPreview();
    });
  }
  function back() {
    setCandidate(null);
    resetProblems();
    focusResults();
  }
  function dismiss() { if (!writing) close(); }

  return <Dialog wide dir={direction} title={t(...batchReplaceTitle)} dismiss={dismiss} className="batch-replace-dialog">
    <ReplacementFailure error={job.error} />
    {candidate ? <>
      <div className="batch-replace-summary">
        <strong className="batch-replace-change-counts">
          <span>{t('待修改 {count} 处', 'Matches to update {count}', { count: formatNumber(candidate.count) })}</span>
          <span>{t('涉及 {pages} 页', 'Pages affected {pages}', { pages: formatNumber(candidate.indices.length) })}</span>
        </strong>
        <span>{newText ? <>{t('替换为', 'Replace with')} <q><bdi>{newText}</bdi></q></> :
          t('删除所选文字', 'Remove the selected text')}</span>
        {candidate.reduced > 0 && <span className="muted">{t('已调整字号的匹配 {count} 处', 'Matches resized to fit {count}',
          { count: formatNumber(candidate.reduced) })}</span>}
        {candidate.typefaces?.map(([before, after]) => <span className="muted" key={before}>
          {t('原字体', 'Original typeface')} <bdi>{before}</bdi> · {t('预览字体', 'Preview typeface')} <bdi>{after}</bdi>
        </span>)}
        {candidate.readingOrder === false && <span className="muted">{t(...replacementOrderNotice)}</span>}
        {candidate.tagged && <span className="muted">{t(...retainedReadingTags)}</span>}
      </div>
      <DeliveryComparison original={candidate.file} copy={candidate.copy} signal={source.signal} pages={pages.length}
        initialPage={candidate.indices[0] + 1} ready={setReady} focusRef={previewRef} labels={labels}
        region={candidate.crop} initialFullPage={false}
        pageChoices={candidate.indices.map((index) => ({ page: index + 1, label: pageLabel(index) }))} />
      <div className="dialog-actions">
        <Button onClick={back} disabled={writing}>{t('返回修改选择', 'Back to matches')}</Button>
        <Button icon={Replace} variant="primary" disabled={!ready || writing} onClick={() => apply(candidate, job.setError)}>
          {newText ? t('应用所选替换', 'Apply selected replacements') : t('确认删除所选文字', 'Confirm selected removals')}
        </Button>
      </div>
    </> : <>
      <form className="batch-replace-form" onSubmit={findMatches}>
        <label className="field">{t('查找原有文字', 'Find original text')}
          <input ref={findField} dir="auto" value={find} disabled={Boolean(job.busy)} onChange={(event) => configure(setFind, event)} />
        </label>
        <div className="batch-replace-field">
          <label className="field">{t('替换为', 'Replace with')}
            <input dir="auto" value={replacement} disabled={Boolean(job.busy)}
              aria-describedby={fieldId + '-replacement'} onChange={(event) => {
                setReplacement(event.target.value);
                resetProblems();
              }} />
          </label>
          <small className="muted" id={fieldId + '-replacement'}>{t('留空可删除所选文字', 'Leave empty to remove selected text')}</small>
        </div>
        <div className="batch-replace-field">
          <label className="field">{t('查找页码', 'Search pages')}
            <input dir="ltr" value={range} onPaste={pastePageRange} disabled={Boolean(job.busy)} aria-invalid={rangePages === null}
              aria-describedby={fieldId + '-pages'} onChange={(event) => configure(setRange, event)} />
          </label>
          <small className="muted" id={fieldId + '-pages'}>{t('全部页面，也可输入 1、3–5', 'All pages or e.g. 1, 3–5')}</small>
        </div>
        <div className="batch-replace-flags">
          <label><input type="checkbox" checked={matchCase} disabled={Boolean(job.busy)} onChange={(event) => configure(setMatchCase, event)} />
            {t('区分大小写', 'Match case')}</label>
          <label><input type="checkbox" checked={preserveCapitalization} disabled={matchCase || Boolean(job.busy)}
            onChange={(event) => { setPreserve(event.target.checked); resetProblems(); }} />
            {t('保留原文大小写', 'Preserve capitalization')}</label>
          <label><input type="checkbox" checked={wholeWord} disabled={Boolean(job.busy)} onChange={(event) => configure(setWholeWord, event)} />
            {t('仅匹配完整词', 'Whole words')}</label>
        </div>
        {rangePages === null && <p className="error-text" role="status">{t('请输入有效页码，例如 1、3–5。', 'Enter a valid range, such as 1, 3-5.')}</p>}
        <Button icon={Search} type="submit" disabled={locking || !find.trim() || rangePages === null}>
          {t('查找匹配', 'Find matches')}</Button>
      </form>
      {pending && <div className="batch-replace-progress">
        <Loader value={progress?.pages} max={progress?.totalPages}>{progress ? t('已查 {pages} / {total} 页', 'Checked {pages} of {total} pages', {
          pages: formatNumber(progress.pages), total: formatNumber(progress.totalPages),
        }) : t('正在查找…', 'Finding matches…')}</Loader>
        <Button onClick={clear}>{t('停止查找', 'Stop search')}</Button>
      </div>}
      <ReplacementFailure error={error} />
      {value && <section className="batch-replace-results" ref={resultsRef} tabIndex={-1} aria-label={t('查找结果', 'Search results')}>
        <div className="batch-replace-summary">
          <strong role="status">{value.truncated ? t('超过 {count} 个匹配', '{count}+ matches', matchCount) :
            results.length === 1 ? t('{count} 个匹配', '{count} match', matchCount) : t('{count} 个匹配', '{count} matches', matchCount)}</strong>
          <span>{t('已选 {count} 处', '{count} selected', { count: formatNumber(selected.length) })}</span>
          {value.truncated && <p>{t('显示前 {limit} 处匹配。缩小页码范围可查看其余匹配。',
            'Showing the first {limit} matches. Narrow the page range to see more.', { limit: formatNumber(batchReplacementLimit) })}</p>}
        </div>
        {results.length ? <>
          <div className="batch-replace-actions">
            <Button disabled={locking || selected.length === eligible.length} onClick={() => setSelection(eligibleIds)}>
              {value.truncated ? t('勾选显示的匹配', 'Select shown matches') : t('勾选可替换的匹配', 'Select eligible matches')}
            </Button>
            <Button disabled={locking || !selected.length} onClick={() => setSelection(new Set())}>{t('清除选择', 'Clear selection')}</Button>
          </div>
          {problems.length > 0 && <div className="batch-replace-problems" role="alert">
            <strong>{t('请先复核这些匹配，或将它们从本次修改中移除。', 'Review these matches or omit them from this edit.')}</strong>
            <ul>{problems.map(({ id, index, message }) =>
              <li key={id ?? index}>{pageLabel(index)}<ReplacementFailure error={message} role={null} /></li>)}</ul>
            <Button onClick={removeBlocked}>{t('取消勾选这些匹配', 'Omit these matches')}</Button>
          </div>}
          <div className="batch-replace-list">
            {results.slice(offset, offset + resultsPerPage).map((entry, index) => {
              const { id, match, page, lines } = entry;
              const same = !eligibleIds.has(id) && Boolean(lines);
              return <label key={id} className={isBlocked(entry) ? 'has-problem' : undefined}>
                <input type="checkbox" checked={eligibleIds.has(id) && checked.has(id)} disabled={locking || !eligibleIds.has(id)}
                  aria-label={t('选择第 {number} 处 · {page}', 'Select match {number} · {page}', {
                    number: formatNumber(offset + index + 1), page: pageLabel(page.index),
                  })}
                  onChange={(event) => pick(id, event.target.checked)} />
                <span><strong>{pageLabel(page.index)}</strong><span><MatchSnippet match={match} find={find} /></span>
                  {(!lines || same) && <small className="muted">{same ? t('已是替换后的文字', 'Already uses this wording') :
                    t('这个位置需要单独编辑', 'Edit this location individually')}</small>}
                </span>
              </label>;
            })}
          </div>
          {results.length > resultsPerPage && <Pagination offset={offset} total={results.length} size={resultsPerPage}
            onChange={setOffset} countLabel={t('个匹配', 'matches')} />}
        </> : <p>{t('所选页内没有匹配的可搜索正文。', 'No matching searchable page text in this range.')}</p>}
      </section>}
      {job.busy && <div className="batch-replace-progress">
        <Loader>{t('正在本机生成并核对改动…', 'Preparing and checking the changes on this device…')}</Loader>
        <Button onClick={job.stop}>{t('停止预览', 'Stop preparing')}</Button>
      </div>}
      <div className="dialog-actions">
        <Button onClick={dismiss}>{t('关闭', 'Close')}</Button>
        <Button icon={Replace} variant="primary" disabled={locking || !selected.length} onClick={prepare}>
          {newText ? t('预览所选替换', 'Preview selected replacements') : t('预览所选删除', 'Preview selected removals')}
        </Button>
      </div>
    </>}
  </Dialog>;
}
