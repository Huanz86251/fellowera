import { useId, useLayoutEffect, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { resolvePdfPageTarget } from './page-label-navigation.js';
import './pdf-page-jump.css';

const choiceSize = 8;

// A label can itself look like a physical target (e.g. "#2" on page 1).
// Pressing Enter on the prefilled field must keep the current destination.
function jumpValue(page, index, pages) {
  if (!index || !page) return String(page);
  const label = index.labels[page - 1] || String(page);
  const targets = resolvePdfPageTarget(label, index, pages);
  return targets.length === 1 && targets[0] === page ? label : '#' + page;
}

export function PdfPageJump({ current, pages, index, go, disabled, className, compact, inputRef,
  label, submitLabel, onDraft, initialLabel }) {
  const { t, formatNumber } = useLanguage();
  const field = useId();
  const display = initialLabel ?? jumpValue(current, index, pages);
  const [value, setValue] = useState(display);
  const [matches, setMatches] = useState(null), [offset, setOffset] = useState(0);
  const [firstMatch, focusFirstMatch] = useFocusRequest();
  useLayoutEffect(() => { setValue(display); setMatches(null); onDraft?.(false); }, [current, display, onDraft]);

  function jump(page) {
    setMatches(null);
    setValue(jumpValue(page, index, pages));
    onDraft?.(false);
    go(page);
  }

  const title = label ?? t('跳到指定页', 'Jump to page');
  return <div className="pdf-page-jump">
    <form className={className} onSubmit={(event) => {
      event.preventDefault();
      if (disabled) return;
      const result = resolvePdfPageTarget(value, index, pages);
      if (result.length === 1) jump(result[0]);
      else {
        setMatches(result);
        setOffset(0);
        if (result.length) focusFirstMatch();
      }
    }}>
      {!compact && <label htmlFor={field}>{title}</label>}
      <div className="pdf-page-jump-entry">
        <input id={field} ref={inputRef} aria-label={title} aria-invalid={matches?.length === 0 || undefined}
          aria-describedby={index ? field + '-hint' : undefined} inputMode={index ? 'text' : 'numeric'} disabled={disabled}
          value={value} onChange={(event) => {
            setValue(event.target.value);
            setMatches(null);
            onDraft?.(event.target.value !== display);
          }} />
        <button className="button" type="submit" disabled={disabled}>{submitLabel ?? t('跳转', 'Go')}</button>
      </div>
    </form>
    {index && <p className="pdf-page-jump-hint" id={field + '-hint'}>{t('输入页标，或用 # 加实际页序，例如 #3。', 'Enter a label, or use # for a physical page, such as #3.')}</p>}
    {matches?.length === 0 && <p className="pdf-page-jump-hint error-text" role="status">
      {t('找不到这个页标或页序。', 'No page matches that label or position.')}</p>}
    {matches?.length > 1 && <div className="pdf-page-matches">
      <p className="pdf-page-jump-hint" role="status">{t('有 {count} 页使用这个页标。请选择实际页面。',
        '{count} pages match this label. Choose a physical page.', { count: formatNumber(matches.length) })}</p>
      <ul>{matches.slice(offset, offset + choiceSize).map((page, position) => <li key={page}>
        <Button disabled={disabled} ref={position === 0 ? firstMatch : undefined} onClick={() => jump(page)}>
          <bdi>{index.labels[page - 1]}</bdi><span>{t('实际第 {page} 页', 'Physical page {page}', { page: formatNumber(page) })}</span>
        </Button>
      </li>)}</ul>
      {matches.length > choiceSize && <Pagination offset={offset} size={choiceSize} total={matches.length} onChange={setOffset}
        countLabel={t('个匹配', 'matches')} />}
    </div>}
  </div>;
}
