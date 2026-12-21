import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { BookOpenCheck, Download } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { RecordedPdfSource } from './RecordedPdfSource.jsx';
import { citationSearchState, pendingCitationSearch, searchCitationSources } from './citation-search.js';
import { publicationPdfSource, withPublicationCrop } from './publication-sources.js';

const relationships = {
  supports: ['原文支持这项论断', 'The passage supports the claim'],
  unclear: ['原文已定位，支持关系待核对', 'Passage located; support needs review'],
  conflicts: ['原文与这项论断冲突', 'The passage conflicts with the claim'],
};

function passageIssue(issue, t, total) {
  const labels = {
    'no-text': ['没有可选文字', 'No selectable text'],
    'partial': ['文字过多，未能完整读取', 'Text exceeds the page reading limit'],
    'too-many': ['重复次数过多，请输入更长的原句', 'Too many repeats. Search for a longer passage.'],
    'unlocated': ['文字已读取，页区待核对', 'Text found. The page region needs review.'],
    'layered': ['有可切换图层，请查看原件', 'This PDF has switchable layers. Inspect the original.'],
    'read-failed': ['读取失败', 'Read failed'],
    'changed': ['来源文件版本已变更', 'The source revision changed'],
    'outside': ['该 PDF 共有 ' + total + ' 页', 'This PDF has ' + total + ' pages'],
  };
  return t(...labels[issue]);
}

function CitationSourceMatches({ search, offset, setOffset, preview, choose, running }) {
  const { t } = useLanguage();
  if (!search) return null;
  const candidates = search.candidates.slice(offset, offset + 8);
  const noMatch = !running && !pendingCitationSearch(search) && search.found === 0;
  return <section className="evidence-passage-results" aria-label={t('原句候选', 'Passage candidates')}>
    <div role="status" className="evidence-passage-status">
      {noMatch ? t('已检查的页区中没有找到可定位的原句。', 'No locatable passage was found on the inspected pages.') :
        t('已定位 {count} 处候选', '{count} candidates located', { count: search.found }, '{count} candidate located')}
    </div>
    <ul className="evidence-passage-files">
      {search.sources.map(({ name, read, from, last, issue, issues, error, issuePages, revision, physicalPages }, file) => (
        <li key={file}>
          <strong>{name}</strong>
          {from && <span> · {t('已检查 {count} / {total} 页', 'Inspected {count} of {total} pages', { count: read, total: last - from + 1 })}</span>}
          {issue && <p className="evidence-issue">{passageIssue(issue, t, physicalPages)} <FailureMessage failure={error} fallback="" /></p>}
          {Object.keys(issues).length > 0 && <details>
            <summary>{t('待核对页区', 'Pages needing review')} · {Object.values(issues).reduce((a, b) => a + b, 0)}</summary>
            <ul>{issuePages.map(({ page, status, error }) => <li key={page}>
              <Button onClick={() => choose({ id: file + ':issue:' + page, file, page, revision, name })}>
                {t('查看第 {page} 页', 'Inspect page {page}', { page })}
              </Button>
              <span>{passageIssue(status, t)} <FailureMessage failure={error} fallback="" /></span>
            </li>)}</ul>
            {Object.values(issues).reduce((a, b) => a + b, 0) > issuePages.length &&
              <p className="muted">{t('上面列出前 12 页，可按物理页码重新查找。', 'The first 12 pages are listed. Search by physical page to inspect another.')}</p>}
          </details>}
        </li>
      ))}
    </ul>
    {candidates.length > 0 && <ul className="evidence-passage-matches">{candidates.map((candidate) => (
      <li key={candidate.id}>
        <button type="button" className="evidence-passage-match" aria-pressed={preview?.id === candidate.id} onClick={() => choose(candidate)}>
          <strong>{candidate.name}</strong>
          <span>{t('物理页 {page}', 'Physical page {page}', { page: candidate.page })}
            {candidate.repeated && ' · ' + t('第 {match} 处', 'Match {match}', { match: candidate.occurrence })}</span>
          <small>{candidate.context.before}<mark>{candidate.quote}</mark>{candidate.context.after}</small>
        </button>
      </li>
    ))}</ul>}
    {search.candidates.length > 8 && <Pagination offset={offset} size={8} total={search.candidates.length} onChange={setOffset}
      countLabel={t('候选', 'candidates')} />}
    {search.found > search.candidates.length && <p className="evidence-issue">
      {t('预览列表保留前 {count} 处。可输入更长的原句或限定物理页码。',
        'The first {count} candidates are available to preview. Use a longer passage or a physical page to narrow the search.',
        { count: search.candidates.length })}</p>}
  </section>;
}

function PassageReview({ request, citations, target, signal, dismiss, attach, draft }) {
  const { t } = useLanguage();
  const [files, setFiles] = useState([]);
  const [page, setPage] = useState('');
  const [quote, setQuote] = useState('');
  const [citation, setCitation] = useState(citations.entries.length === 1 ? citations.entries[0].name : '');
  const [relation, setRelation] = useState('unclear');
  const [search, setSearch] = useState(null);
  const [offset, setOffset] = useState(0);
  const [preview, setPreview] = useState(null);
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const initialFocus = useRef(null);
  const scan = useRef(null);
  const reading = useRef(null);
  const previewTask = useRef(null);
  const retained = useRef(null);
  const [previewHeading, focusPreview] = useFocusRequest();
  const chosen = citations.entries.find(({ name }) => name === citation);
  const isCurrent = request.current?.() !== false;
  const opened = preview?.opened;
  const canContinue = search && pendingCitationSearch(search);
  useEffect(() => () => {
    reading.current?.abort();
    previewTask.current?.abort();
    retained.current?.close();
  }, []);

  function resetPreview() {
    previewTask.current?.abort();
    retained.current?.close();
    previewTask.current = null;
    retained.current = null;
    setPreview(null);
    setRelation('unclear');
  }

  function resetSearch() {
    resetPreview();
    scan.current = null;
    setSearch(null);
    setOffset(0);
    setError('');
  }

  async function choose(candidate) {
    if (request.current?.() === false) return;
    resetPreview();
    const operation = new AbortController();
    previewTask.current = operation;
    const running = AbortSignal.any([signal, operation.signal]);
    setPreview({ id: candidate.id, pending: true });
    let source;
    try {
      source = await request.openAssistantPdfSource(files[candidate.file], running);
      if (source.reader.revision !== candidate.revision) throw new Error(t(
        '来源文件版本已改变。请重新选择文件并查找。', 'The source changed. Select the file again and search.'));
      const proof = candidate.position ? await source.reader.reopenPassage(candidate, running) :
        await source.reader.previewUnlocated(candidate.page, quote.trim(), running);
      running.throwIfAborted();
      if (!proof) throw new Error(t('原件页区无法唯一确认。', 'The original passage could not be confirmed uniquely.'));
      retained.current = source.reader;
      setPreview({ id: candidate.id, opened: { ...source, proof }, candidate });
      focusPreview();
    } catch (failure) {
      source?.reader.close();
      if (!running.aborted) setPreview({ id: candidate.id, error: failure.message });
    }
  }

  async function read(event) {
    event.preventDefault();
    if (!files.length || reading.current || saving || !quote.trim() || !isCurrent) return;
    const physical = page ? Number(page) : null;
    if (physical !== null && (!Number.isSafeInteger(physical) || physical < 1)) return;
    const session = scan.current ?? citationSearchState(files);
    const controller = new AbortController();
    reading.current = controller;
    const running = AbortSignal.any([signal, controller.signal]);
    const update = (next) => { scan.current = next; setSearch(next); };
    update(session);
    setPending(true);
    setError('');
    try {
      await searchCitationSources({ files, page: physical, quote: quote.trim(), current: session,
        open: request.openAssistantPdfSource, update, signal: running });
      if (running.aborted || previewTask.current) return;
      const { candidates, sources, found } = scan.current;
      if (found === 1) void choose(candidates[0]);
      if (found === 0 && physical && files.length === 1 && sources[0].revision) {
        void choose({ id: 'unlocated', file: 0, page: physical, revision: sources[0].revision, name: sources[0].name });
      }
    } catch (failure) {
      if (!running.aborted) setError(failure.message);
    } finally {
      reading.current = null;
      if (!signal.aborted) setPending(false);
    }
  }

  async function save() {
    if (!opened?.proof.target.quote || saving || request.current?.() === false) return;
    const source = publicationPdfSource(opened.proof);
    const reference = chosen ? chosen.key + ' · ' + t('书目第 {page} 页', 'bibliography page {page}', { page: chosen.page }) :
      t('书目位置待确认', 'Bibliography location unconfirmed');
    const label = source.name + ' · ' + t('第 {page} 页', 'page {page}', { page: source.page }) +
      (preview.candidate.repeated ? ' · ' + t('第 {match} 处', 'match {match}', { match: preview.candidate.occurrence }) : '');
    const recordedAt = new Date().toISOString();
    const text = [t('所核对的论断', 'Reviewed claim'), target.quote,
      t('论文中的引用', 'Manuscript citation'), reference,
      t('审阅者判断', 'Reviewer assessment'), t(...relationships[relation]),
      t('原文', 'Source passage'), source.quote, label, source.revision,
      t('核对时间', 'Reviewed at') + ' ' + recordedAt].join('\n');
    const identity = JSON.stringify([target.revision, citation, source.revision, source.page, source.quote, source.position?.rectangles]);
    setSaving(true);
    setError('');
    try {
      const saved = await draft.track(async () => {
        const approved = await withPublicationCrop(source, (running) => opened.reader.captureCrop(opened.proof.target, running), signal);
        if (request.current?.() === false) return false;
        return attach({ label, text, target, identity,
          evidence: { recordedAt, author: 'reviewer', assessment: relation,
            ...(chosen && { citation: { key: chosen.key, page: chosen.page } }), source: approved } });
      });
      if (saved !== false) dismiss();
      else if (!signal.aborted) setError(t('文件版本已改变。请重新定位。', 'The file changed. Locate the passage again.'));
    } catch (failure) {
      if (!signal.aborted) setError(failure.message);
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  return <Dialog wide title={t('核对引用原文', 'Check cited passage')} dismiss={() => { if (!saving) dismiss(); }}
    initialFocus={initialFocus} className="evidence-original evidence-passage-review">
    <blockquote className="evidence-passage-claim">{target.quote}</blockquote>
    <form onSubmit={read} className="evidence-passage-form">
      <label>{t('关联的书目条目', 'Bibliography entry')}
        <select value={citation} disabled={saving} onChange={(event) => { setCitation(event.target.value); setRelation('unclear'); }}>
          <option value="">{t('书目位置待确认', 'Bibliography location unconfirmed')}</option>
          {citations.entries.map(({ name, key, page, printedNumber }) => <option key={name} value={name}>
            {printedNumber && '[' + printedNumber + '] '}{key} · {t('第 {page} 页', 'page {page}', { page })}</option>)}
        </select>
      </label>
      <label>{t('选择来源 PDF', 'Choose source PDFs')}
        <input ref={initialFocus} type="file" accept=".pdf,application/pdf" multiple disabled={pending || saving} onChange={(event) => {
          resetSearch();
          setFiles([...event.currentTarget.files]);
        }} /></label>
      <label>{t('原件物理页码', 'Physical source page')}
        <input type="number" min="1" step="1" placeholder={t('留空查找全部页', 'All pages if blank')} value={page} disabled={pending || saving}
          onChange={(event) => { resetSearch(); setPage(event.target.value); }} /></label>
      <label>{t('在原件中查找的原句', 'Exact passage to find')}
        <textarea rows={3} required maxLength={4000} value={quote} disabled={pending || saving} onChange={(event) => {
          resetSearch();
          setQuote(event.target.value);
        }} /></label>
      <div className="evidence-actions">
        {pending ? <Button onClick={() => reading.current?.abort()}>{t('停止查找', 'Stop searching')}</Button> :
          <Button type="submit" disabled={saving || !files.length || !quote.trim() || !isCurrent || Boolean(search && !canContinue)}>
            {canContinue ? t('继续查找', 'Resume search') : page ? t('定位并预览原句', 'Locate and preview passage') :
              t('在已选 PDF 中查找', 'Search selected PDFs')}</Button>}
        {pending && <Loader>{t('正在查找原句…', 'Searching for the passage…')}</Loader>}
      </div>
    </form>
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    <CitationSourceMatches {...{ search, offset, setOffset, preview, choose }} running={pending || saving} />
    {saving && <Loader>{t('正在收录出处…', 'Including passage…')}</Loader>}
    {preview?.pending && <Loader>{t('正在核对候选页区…', 'Checking the candidate page region…')}</Loader>}
    {preview?.error && <p role="alert" className="error-text"><FailureMessage failure={preview.error} /></p>}
    {opened && <section className="evidence-passage-preview">
      <h3 tabIndex="-1" ref={previewHeading}>{opened.proof.fileName} · {t('物理页 {page}', 'Physical page {page}', { page: opened.proof.target.page })}</h3>
      <opened.view key={preview.id} source={opened.proof} pdf={opened.reader.pdf} assetBase={opened.assetBase} signal={signal} compact markPassage />
    </section>}
    {!isCurrent && <p className="evidence-issue" role="status">{t('文件版本已改变。请重新定位。', 'The file changed. Locate the passage again.')}</p>}
    <div className="dialog-actions">
      {opened?.proof.target.quote && <label className="evidence-passage-assessment">{t('审阅者判断', 'Reviewer assessment')}
        <select value={relation} disabled={saving} onChange={(event) => setRelation(event.target.value)}>
          {Object.entries(relationships).map(([value, label]) => <option key={value} value={value}>{t(...label)}</option>)}
        </select></label>}
      <Button onClick={dismiss} disabled={saving}>{t('返回核对', 'Back to review')}</Button>
      <Button onClick={save} variant="primary" disabled={pending || saving || !isCurrent || !opened?.proof.target.quote}>
        {saving ? t('正在收录出处…', 'Including passage…') : t('加入证据稿', 'Include in evidence PDF')}</Button>
    </div>
  </Dialog>;
}

export function CitationReview({ request, source, target, citations, notes, attach, draft, remove, signal }) {
  const { t } = useLanguage();
  const [review, setReview] = useState(false);
  const [delivery, setDelivery] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reviewButton, focusReview] = useFocusRequest();
  const [deliveryButton, focusDelivery] = useFocusRequest();
  const isCurrent = request.current?.() !== false;
  const Delivery = delivery?.EvidencePdfDelivery;
  const available = citations ?? { entries: [] };

  async function openDelivery() {
    setLoading(true);
    setError('');
    try {
      await draft.pending();
      signal.throwIfAborted();
      if (!request.openPublication?.(focusDelivery)) setDelivery(await source.loadEvidenceDelivery(signal));
    }
    catch (failure) { if (!signal.aborted) setError(failure.message); }
    finally { if (!signal.aborted) setLoading(false); }
  }

  return <section className="evidence-citation-review" aria-label={t('引用原文与交付', 'Citation review and delivery')}>
    <div className="evidence-actions">
      {target.quote && request.openAssistantPdfSource && <Button ref={reviewButton} icon={BookOpenCheck}
        disabled={!isCurrent} onClick={() => setReview(true)}>{citations ? t('核对引用原文', 'Check cited passage') :
          t('关联原文证据', 'Attach a source passage')}</Button>}
      <Button ref={deliveryButton} icon={Download} disabled={loading} onClick={openDelivery}>
        {t('导出论文版本', 'Export manuscript versions')}</Button>
    </div>
    {loading && <Loader>{t('正在准备…', 'Preparing…')}</Loader>}
    {notes.map(({ id, label, text, target: location, inherited, evidence, origin }) => <details className="evidence-change evidence-note-row" key={id}>
      <summary>{label} <small>{t('稿件第 {page} 页', 'manuscript page {page}', { page: location.page })}</small></summary>
      {origin && <p className="muted">{t('原审阅第 {page} 页', 'Originally reviewed on page {page}', { page: origin.location.page })}</p>}
      <blockquote>{text}</blockquote>
      <RecordedPdfSource source={evidence?.source} openSource={request.openAssistantPdfSource} signal={signal} />
      {!inherited && <Button disabled={request.kind === 'latex' && !isCurrent} onClick={() => { remove(id); focusDelivery(); }}
        aria-label={t('移除证据 {label}', 'Remove evidence {label}', { label })}>{t('移除', 'Remove')}</Button>}
    </details>)}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    {review && <PassageReview {...{ request, target, signal, attach, draft }} citations={available}
      dismiss={() => { setReview(false); focusReview(); }} />}
    {Delivery && <Delivery {...{ source, target, notes, signal }} current={request.current}
      dismiss={() => { setDelivery(null); focusDelivery(); }} />}
  </section>;
}
