import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { publicationPdfSource } from './publication-sources.js';

const quoteLimit = 4000;
const matchesPerPage = 8;

function selectedPassage(button) {
  const excerpt = button.closest('.evidence-source-body')?.querySelector('blockquote');
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !excerpt?.contains(selection.anchorNode) || !excerpt.contains(selection.focusNode)) return '';
  const quote = selection.toString().trim();
  return quote.length <= quoteLimit ? quote : '';
}

function PassageDialog({ excerpt, initialQuote, signal, include, busy, dismiss }) {
  const { t } = useLanguage();
  const [quote, setQuote] = useState(initialQuote);
  const [candidates, setCandidates] = useState([]);
  const [offset, setOffset] = useState(0);
  const [preview, setPreview] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const initialFocus = useRef(null);
  const operation = useRef(null);
  const [matchHeading, focusMatches] = useFocusRequest();
  const [previewHeading, focusPreview] = useFocusRequest();
  const { proof, View, pdf, assetBase } = excerpt;
  useEffect(() => () => operation.current?.abort(), []);

  async function inspect(candidate) {
    if (operation.current || !quote.trim()) return;
    const controller = new AbortController();
    operation.current = controller;
    const running = AbortSignal.any([signal, controller.signal]);
    setPending(true);
    setError('');
    setPreview(null);
    try {
      let match = candidate;
      if (!match) {
        const { status, matches } = await excerpt.passages(quote.trim(), running);
        running.throwIfAborted();
        setCandidates(matches);
        setOffset(0);
        if (matches.length > 1) {
          focusMatches();
          return;
        }
        if (!matches.length) {
          const message = status === 'too-many' ? t('本页有多处相同文字，请输入更完整的原句。', 'This text repeats on the page. Enter a longer passage.') :
            status === 'absent' ? t('本页没有找到这句原文。', 'This passage was not found on the cited page.') :
            t('无法在原页确认这句原文。可返回查看原始 PDF。', 'The passage could not be located on the page. Return to inspect the original PDF.');
          setError(message);
          return;
        }
        [match] = matches;
      }
      const located = await excerpt.reopenPassage(match, running);
      running.throwIfAborted();
      if (!located?.target.quote || !located.target.bounds) {
        setError(t('原件中的这处文字无法确认。', 'This occurrence could not be confirmed in the original.'));
        return;
      }
      setPreview({ match, proof: located });
      focusPreview();
    } catch (failure) {
      if (!running.aborted) setError(failure.message);
    } finally {
      operation.current = null;
      if (!running.aborted) setPending(false);
    }
  }

  async function confirm() {
    if (!preview || pending || busy) return;
    setError('');
    if (await include({ ...publicationPdfSource(preview.proof), selectedBy: 'reviewer' }, preview.proof.target)) dismiss(true);
    else if (!signal.aborted) setError(t('未能加入证据稿。请检查当前稿件版本。', 'The passage could not be included. Check the manuscript version.'));
  }

  const pageLabel = t('原件第 {page} 页', 'Source page {page}', { page: proof.target.page });
  return <Dialog wide title={t('选取随稿原文', 'Choose a passage to include')} dismiss={() => { if (!busy) dismiss(); }}
    initialFocus={initialFocus} className="evidence-original evidence-passage-review">
    <p className="evidence-origin-caption"><strong>{proof.fileName}</strong><span>{pageLabel}</span></p>
    <form className="evidence-passage-form" onSubmit={(event) => { event.preventDefault(); void inspect(); }}>
      <label>{t('要随稿携带的原句', 'Exact words to include')}
        <textarea ref={initialFocus} rows={2} required maxLength={quoteLimit} disabled={pending || busy} value={quote}
          onChange={(event) => { setQuote(event.target.value); setCandidates([]); setPreview(null); setError(''); }} />
      </label>
      <div className="evidence-actions">
        <Button type="submit" disabled={pending || busy || !quote.trim()}>{t('定位并预览', 'Locate and preview')}</Button>
      </div>
    </form>
    {pending && <Loader>{t('正在当前页定位原句…', 'Locating the passage on this page…')}</Loader>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {candidates.length > 1 && <section className="evidence-passage-results" aria-label={t('原句候选', 'Passage candidates')}>
      <p ref={matchHeading} tabIndex="-1" role="status">{t('本页有 {count} 处匹配，请按上下文选择。', '{count} matches on this page. Choose using the surrounding text.', { count: candidates.length })}</p>
      <ul className="evidence-passage-matches">{candidates.slice(offset, offset + matchesPerPage).map((match, index) =>
        <li key={offset + index}><button className="evidence-passage-match" type="button" disabled={pending || busy}
          aria-pressed={preview?.match === match} onClick={() => void inspect(match)}>
          <strong>{t('第 {match} 处', 'Match {match}', { match: offset + index + 1 })}</strong>
          <small>{match.context.before}<mark>{match.quote}</mark>{match.context.after}</small>
        </button></li>)}</ul>
      {candidates.length > matchesPerPage && <Pagination offset={offset} size={matchesPerPage} total={candidates.length}
        onChange={setOffset} countLabel={t('候选', 'matches')} />}
    </section>}
    {preview && <section className="evidence-passage-preview">
      <h3 ref={previewHeading} tabIndex="-1">{t('随稿原文预览', 'Passage preview')}</h3>
      <View source={preview.proof} pdf={pdf} assetBase={assetBase} signal={signal} compact markPassage />
    </section>}
    <div className="dialog-actions">
      <Button disabled={busy} onClick={() => dismiss()}>{t('返回证据', 'Back to evidence')}</Button>
      <Button variant="primary" disabled={!preview || pending || busy} onClick={confirm}>
        {t('将发现和这句原文加入证据稿', 'Include finding and this passage')}</Button>
    </div>
  </Dialog>;
}

export function AttachedPdfPassage({ excerpt, recorded, busy, include, signal }) {
  const { t } = useLanguage();
  const [initialQuote, setInitialQuote] = useState(null);
  const pointerQuote = useRef('');
  const [trigger, focusTrigger] = useFocusRequest();
  const [receipt, focusReceipt] = useFocusRequest();

  function dismiss(included = false) {
    setInitialQuote(null);
    if (included) focusReceipt();
    else focusTrigger();
  }

  return <>
    {recorded ? <p ref={receipt} tabIndex="-1" role="status">{t('已加入证据稿', 'Included in evidence PDF')}</p> :
      <Button ref={trigger} disabled={busy} onPointerDown={(event) => { pointerQuote.current = selectedPassage(event.currentTarget); }}
        onClick={(event) => {
          setInitialQuote((event.detail && pointerQuote.current) || selectedPassage(event.currentTarget));
          pointerQuote.current = '';
        }}>{t('选取随稿原文', 'Choose a passage to include')}</Button>}
    {initialQuote !== null && <PassageDialog {...{ excerpt, initialQuote, signal, include, busy, dismiss }} />}
  </>;
}
