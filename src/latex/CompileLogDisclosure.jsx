import { isCompositionKey } from '../shared/keyboard.js';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { copyText, downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, scrollItemIntoView } from '../shared/ui.jsx';
import './compile-diagnostic-log.css';

function CompileLogText({ log, label, id, hidden, input, description, language, range, mark }) {
  return <pre ref={input} className="latex-paste-source" tabIndex={0} dir="ltr" lang={language} role="region"
    aria-label={label} aria-describedby={description} id={id} hidden={hidden}>{range ? <>
      {log.slice(0, range.from)}<mark ref={mark} data-compile-log-line={range.line} tabIndex={-1}>{log.slice(range.from, range.to)}</mark>
      {log.slice(range.to)}
    </> : log}</pre>;
}

export function CompileLogView({ label, log, copyLabel, downloadLabel, filename, language, focusTarget }) {
  const { t } = useLanguage();
  const [copyStatus, setCopyStatus] = useState(null);
  const input = useRef(null);
  const mark = useRef(null);
  const handledTarget = useRef(null);
  const focusRequest = focusTarget?.request ?? focusTarget;
  useLayoutEffect(() => {
    const logView = input.current;
    if (!focusRequest || handledTarget.current === focusRequest || !logView) return;
    handledTarget.current = focusRequest;
    const logMark = mark.current;
    (logMark ?? logView).focus({ preventScroll: true });
    if (logMark) scrollItemIntoView(logView, logMark);
  }, [focusRequest]);

  async function copy() {
    const element = input.current;
    const active = () => input.current === element && element?.textContent === log && (element.closest('details')?.open ?? true);
    setCopyStatus(null);
    try {
      await copyText(log, { allowFallback: active, exactText: true });
      if (active()) setCopyStatus({ log, copied: true });
    } catch {
      if (active()) setCopyStatus({ log, copied: false });
    }
  }

  return <>
    <CompileLogText log={log} label={label} input={input} language={language} range={focusTarget?.range} mark={mark} />
    {(copyLabel || filename) && <div className="latex-inline-actions latex-compile-log-actions">
      {copyLabel && <Button type="button" onClick={copy}>{copyLabel}</Button>}
      {filename && <Button type="button" onClick={() => downloadBlob(new Blob([log], { type: 'text/plain;charset=utf-8' }), filename)}>
        {downloadLabel}
      </Button>}
      {copyStatus?.log === log && <span role="status">{copyStatus.copied ? t('已复制', 'Copied') :
        t('请选中文本并手动复制。', 'Select the text and copy it manually.')}</span>}
    </div>}
  </>;
}

export function CompileLogDisclosure({ title, ...view }) {
  const [open, setOpen] = useState(false);
  return <details className="latex-reference-format-source" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{title}</summary>
    {open && <CompileLogView {...view} />}
  </details>;
}

export function CompilerExcerpt({ log, children }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [scrollable, setScrollable] = useState(false);
  const region = useRef(null);
  const input = useRef(null);
  const trigger = useRef(null);
  const logId = useId();
  const showHint = open && scrollable;
  const hintId = logId + '-scroll';
  useLayoutEffect(() => {
    const element = input.current;
    if (!open || !element) return undefined;
    const measure = () => setScrollable(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, log]);
  useLayoutEffect(() => {
    if (open) region.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }, [open, showHint]);

  function closeWithEscape(event) {
    if (event.key !== 'Escape' || (!open && !event.repeat) || event.defaultPrevented || isCompositionKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus();
  }

  if (!log) return children ?? null;
  return <div ref={region} className="latex-compile-excerpt" onKeyDown={closeWithEscape}>
    <div className="latex-compile-excerpt-actions">
      {children}
      <Button type="button" icon={ChevronDown} ref={trigger} aria-expanded={open} aria-controls={logId}
        onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); setOpen((expanded) => !expanded); }}>
        {t('报错片段', 'Compiler excerpt')}
      </Button>
    </div>
    {showHint && <small id={hintId} className="latex-compile-excerpt-hint">
      {t('滚动查看更多', 'Scroll for more')}
    </small>}
    <CompileLogText log={log} label={t('原生编译器片段', 'Native compiler excerpt')}
      id={logId} hidden={!open} input={input} description={showHint ? hintId : undefined} />
  </div>;
}
