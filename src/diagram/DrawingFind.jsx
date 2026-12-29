import { isCompositionKey } from '../shared/keyboard.js';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton } from '../shared/ui.jsx';
import { findDrawingText } from './drawing-find.js';

export function DrawingFind({ pages, pageId, target, input, close, reveal, clear, replace }) {
  const { t, locale, formatNumber } = useLanguage();
  const [text, setText] = useState('');
  const [scope, setScope] = useState('all');
  const query = useDeferredValue(text);
  const onlyPage = scope === 'page' ? pageId : undefined;
  const matches = useMemo(() => findDrawingText(pages, query, onlyPage, locale), [pages, query, onlyPage, locale]);
  const current = matches.findIndex((match) => target?.pageId === match.pageId && target.itemId === match.itemId);
  const match = matches[current];
  const ready = Boolean(query.trim()) && text === query;
  const count = matches.length;
  const label = t('在绘图中查找', 'Find in drawing');
  const matchCount = formatNumber(count);

  useEffect(() => {
    if (target && current < 0) clear();
  }, [target, current, clear]);

  function step(direction) {
    if (!ready || !count) return;
    const index = current < 0 ? (direction > 0 ? 0 : count - 1) : (current + direction + count) % count;
    reveal(matches[index]);
  }

  return <section className="diagram-find" role="search" aria-label={label} onKeyDown={(event) => {
    if (isCompositionKey(event)) return;
    const command = (event.ctrlKey && !event.metaKey && !event.shiftKey || event.metaKey && event.shiftKey) && !event.altKey;
    if (event.key !== 'Escape' && !(command && event.key.toLowerCase() === 'h')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') close();
    else replace(text);
  }}>
    <label className="diagram-search diagram-find-field">
      <Search size={17} aria-hidden="true" />
      <input ref={input} aria-label={label} type="search" dir="auto" placeholder={t('标签或备注', 'Label or note')} value={text} onChange={(event) => {
        clear();
        setText(event.target.value);
      }} onKeyDown={(event) => {
        if (isCompositionKey(event)) return;
        if (event.key !== 'Enter') return;
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      }} />
    </label>
    {pages.length > 1 && <select aria-label={t('查找范围', 'Find scope')} value={scope} onChange={(event) => {
      clear();
      setScope(event.target.value);
    }}>
      <option value="all">{t('所有页面', 'All pages')}</option>
      <option value="page">{t('当前页面', 'This page')}</option>
    </select>}
    <div className="diagram-find-actions">
      <span role="status" className="diagram-find-count">{ready && (count ? (match ?
        t('{current} / {total}', '{current} of {total}', { current: formatNumber(current + 1), total: matchCount }) :
        t('{count} 项', count === 1 ? '{count} match' : '{count} matches', { count: matchCount })) : t('没有结果', 'No results'))}</span>
      <IconButton icon={ChevronUp} label={t('上一处', 'Previous match')} onClick={() => step(-1)} disabled={!ready || !count} />
      <IconButton icon={ChevronDown} label={t('下一处', 'Next match')} onClick={() => step(1)} disabled={!ready || !count} />
      <Button className="diagram-find-replace" aria-haspopup="dialog" onClick={() => replace(text)}>{t('替换', 'Replace')}</Button>
      <IconButton icon={X} label={t('关闭查找', 'Close find')} onClick={close} />
    </div>
    {match && ready && <div className="diagram-find-preview" aria-live="polite">
      <bdi>{match.pageName}</bdi>
      <bdi>{match.excerpt}</bdi>
    </div>}
  </section>;
}
