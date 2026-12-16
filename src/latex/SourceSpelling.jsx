import { useEffect, useMemo, useRef } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Plus, RotateCw, SpellCheck, X } from 'lucide-react';
import { Button, IconButton, Loader } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { SourceChangePreview } from './SourceChangePreview.jsx';
import { useSpellingSuggestions } from './spellingClient.js';

function useSpellingCopy() {
  const { t, locale } = useLanguage();
  const formatCount = useMemo(() => new Intl.NumberFormat(locale, { useGrouping: false }).format, [locale]);
  return { t, formatCount };
}

export function SourceSpellingStatus({ state, show }) {
  const { t, formatCount } = useSpellingCopy();
  if (state.error) {
    const dictionary = state.error.name === 'DictionaryUnavailable';
    return <Button className="latex-source-spelling-status" aria-label={t('重试源码拼写检查', 'Retry source spelling')}
      title={dictionary ? t('联网后重试以加载词典。', 'Connect and retry to load the dictionary.') : undefined}
      icon={RotateCw} onClick={state.retry}>
      {dictionary ? t('词典不可用 · 重试', 'Dictionary unavailable · Retry') : t('拼写检查暂停 · 重试', 'Spelling paused · Retry')}
    </Button>;
  }
  if (state.checking) return <span className="latex-source-spelling-status"><Loader>{t('正在检查拼写', 'Checking spelling')}</Loader></span>;
  const count = state.result?.hits.length ?? 0;
  if (!count) return <span className="latex-source-spelling-status" role="status">{state.result?.capped
    ? t('已达到拼写检查上限', 'Spelling check limit reached') : t('未发现拼写问题', 'No spelling issues found')}</span>;
  const issueCount = { count: formatCount(count) + (state.result.capped ? '+' : '') };
  return <Button className="latex-source-spelling-status" icon={SpellCheck} onClick={show}
    title={t('查看光标处或下一处拼写。也可在标记的词语上按 Alt + Enter。',
      'Review the spelling at the caret or the next issue. Use Alt + Enter on a marked word.')}>
    {count === 1
      ? t('{count} 处拼写待核对', '{count} spelling issue', issueCount)
      : t('{count} 处拼写待核对', '{count} spelling issues', issueCount)}
  </Button>;
}

export function SourceSpellingReview({ choice, result, change, apply, keep, canRemember, edit, review, dismiss }) {
  const { t, formatCount } = useSpellingCopy();
  const panel = useRef(null);
  const first = useRef(null);
  const current = result?.draft === choice.draft;
  const { hit } = choice;
  const suggestions = useSpellingSuggestions(current ? result.session : null, hit.word);
  useEffect(() => { panel.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const region = panel.current;
    if (region && region.ownerDocument.activeElement === region) first.current?.focus({ preventScroll: true });
  }, [suggestions, hit]);
  useEffect(() => {
    const region = panel.current;
    if (!current && region && region.ownerDocument.activeElement === region.ownerDocument.body) region.focus({ preventScroll: true });
  }, [current]);

  const index = current ? result.hits.indexOf(hit) : -1;
  function move(index) {
    change(index);
    panel.current?.focus({ preventScroll: true });
  }
  return <section className="latex-source-spelling" aria-label={t('源码拼写建议', 'Source spelling suggestions')}
    ref={panel} tabIndex={-1} onKeyDown={(event) => {
      if (event.key === 'Escape') { event.stopPropagation(); dismiss(); }
    }}>
    <header>
      <strong>{hit.word}</strong>
      {current && <small>{t('第 {current} 处 / {total}', '{current} of {total}', {
        current: formatCount(index + 1), total: formatCount(result.hits.length),
      })}</small>}
      <div className="latex-source-spelling-nav">
        {current && <>
          <IconButton icon={ChevronLeft} label={t('上一处拼写', 'Previous spelling issue')} disabled={index <= 0} onClick={() => move(index - 1)} />
          <IconButton icon={ChevronRight} label={t('下一处拼写', 'Next spelling issue')} disabled={index >= result.hits.length - 1} onClick={() => move(index + 1)} />
        </>}
        <IconButton icon={X} label={t('关闭拼写建议', 'Close spelling suggestions')} onClick={dismiss} />
      </div>
    </header>
    {current ? <>
      <SourceChangePreview source={choice.draft.source} from={hit.from} to={hit.to} inline />
      <div className="latex-source-spelling-choices">
        {suggestions === null && <Loader>{t('正在加载建议', 'Finding suggestions')}</Loader>}
        {suggestions?.map((word, index) => <Button key={word} ref={index === 0 ? first : undefined}
          onClick={() => apply(word)}>{word}</Button>)}
        {suggestions?.length === 0 && <small>{t('可直接编辑这个词。', 'Edit this word in the source.')}</small>}
      </div>
      <div className="latex-source-spelling-choices">
        <Button icon={ArrowRight} onClick={edit}>{t('编辑源码中的词', 'Edit this word')}</Button>
        <Button icon={Plus} disabled={!canRemember} onClick={keep}>{t('加入个人词表', 'Add to my vocabulary')}</Button>
      </div>
    </> : <p role="status" className="latex-help">{t('源码或词典已更新。请选择当前的拼写建议。', 'The source or dictionary changed. Choose a current spelling issue.')}</p>}
    <button className="latex-link-button" type="button" onClick={review}>{t('检查整篇文稿', 'Check the whole manuscript')}</button>
  </section>;
}
