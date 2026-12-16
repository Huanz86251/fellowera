import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Braces, Check, ChevronLeft, ChevronRight, Database, FileText, PanelLeft, PanelRight, Table2, X } from 'lucide-react';
import { useLanguage } from './locale.jsx';
import { useActionTooltip } from './ActionTooltip.jsx';
import { normalizeDigits } from './locale-number.js';
import { boundPanelWidth, createPanelResizeFrame, panelWidthForKey } from './panelResize.js';
import { formatWaitDuration, remainingWait, sampleWait, waitFraction } from './wait-progress.js';

export const number = (value) => new Intl.NumberFormat('en-US').format(value);
export function sizeLabel(bytes, locale) {
  if (bytes < 1024) return (locale ? new Intl.NumberFormat(locale, { useGrouping: false }).format(bytes) : bytes) + ' B';
  const scale = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
  return new Intl.NumberFormat(locale ?? 'en-US', { maximumFractionDigits: 1 }).format(bytes / 1024 ** scale) + ' ' + ['', 'KiB', 'MiB', 'GiB', 'TiB'][scale];
}

export const formatName = (mode) => ({ json: 'JSON', lines: 'JSONL', pdf: 'PDF', workbook: 'Excel' })[mode];

export function FormatIcon({ mode, large = false }) {
  const Icon = { json: Braces, lines: Database, pdf: FileText, workbook: Table2 }[mode];
  return <span className={'format-icon format-' + mode + (large ? ' large' : '')}><Icon size={large ? 23 : 15} /></span>;
}

export function Button({ icon: Icon, children, variant = '', className = '', tooltip, ...props }) {
  const hint = useActionTooltip();
  const label = props['aria-label'] ?? props.title ?? (typeof children === 'string' ? children : undefined);
  const attrs = tooltip && hint(typeof tooltip === 'string' ? tooltip : { label, ...tooltip });
  return <button type="button" className={'button ' + variant + ' ' + className} {...props} {...attrs}>{Icon && <Icon aria-hidden="true" size={16} />}{children}</button>;
}

export function IconButton({ icon: Icon, label, className = '', tooltip, ...props }) {
  const hint = useActionTooltip();
  const attrs = hint(typeof tooltip === 'string' ? tooltip : { label: props.title ?? props['aria-label'] ?? label, ...tooltip });
  return <button type="button" className={'icon-button ' + className} title={label} aria-label={label} {...props} {...attrs}><Icon size={17} aria-hidden="true" /></button>;
}

export function Segmented({ items, value, onChange, label }) {
  return <div className="segmented" role="group" aria-label={label}>{items.map(({ id, label: text, icon: Icon, disabled }) =>
    <button key={id} type="button" aria-pressed={value === id} disabled={disabled} onClick={() => onChange(id)}>
      {Icon && <Icon size={15} aria-hidden="true" />}{text}
    </button>)}</div>;
}

export function WaitProgress({ value, max, label, inline = false, phase, estimatedMs, startedAt }) {
  return <WaitMeter key={startedAt ?? phase} value={value} max={max} label={label} inline={inline}
    estimatedMs={estimatedMs} phase={phase} startedAt={startedAt} />;
}

function WaitMeter({ value, max, label, inline, estimatedMs, phase, startedAt }) {
  const { locale, t } = useLanguage();
  const [started] = useState(() => performance.now());
  const [clock, setClock] = useState(started);
  const [reading, setReading] = useState(() => ({ phase, sample: sampleWait(null, value, max, started) }));
  useEffect(() => {
    const now = performance.now();
    setReading((previous) => ({ phase, sample: sampleWait(previous.phase === phase ? previous.sample : null, value, max, now) }));
    setClock(now);
  }, [phase, value, max]);
  useEffect(() => {
    const timer = setInterval(() => setClock(performance.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const fraction = waitFraction(value, max);
  const acrossPhases = startedAt !== undefined;
  const elapsed = clock - (startedAt ?? started);
  const hasEstimate = Number.isFinite(estimatedMs) && estimatedMs > 0;
  const sample = reading.phase === phase ? reading.sample : sampleWait(null, value, max, clock);
  const remaining = remainingWait(sample, clock, hasEstimate ? estimatedMs : undefined);
  const eta = remaining > 0
    ? t('预计还需 {time}', 'About {time} remaining', { time: formatWaitDuration(remaining, locale, true) })
    : null;
  const percentage = fraction === null ? null : new Intl.NumberFormat(locale, { style: 'percent' })
    .format((fraction === 1 ? 100 : Math.min(99, Math.floor(fraction * 100 + 1e-8))) / 100);
  // Keep a running clock across known stages. A short standalone wait only needs its action.
  const elapsedText = (acrossPhases ? elapsed >= 1000 : elapsed >= 10_000 && !eta)
    ? t('已用时 {time}', 'Elapsed {time}', { time: formatWaitDuration(elapsed, locale) }) : null;
  return <span className={'wait-progress' + (inline ? ' wait-progress-inline' : '')}>
    <progress max={1} value={fraction ?? undefined} aria-label={label ?? t('处理进度', 'Progress')}
      aria-valuetext={[percentage, eta, elapsedText].filter(Boolean).join(' · ') || undefined} />
    {(percentage || eta || elapsedText) && <span className="wait-progress-details" aria-hidden="true">
      {percentage !== null && <bdi className="wait-progress-percent">{percentage}</bdi>}
      {eta && <span>{eta}</span>}
      {elapsedText && <span>{elapsedText}</span>}
    </span>}
  </span>;
}

export function Loader({ children, value, max, progressLabel, phase, estimatedMs, startedAt }) {
  const { t } = useLanguage();
  const message = children ?? t('正在加载…', 'Loading…');
  return <span className="loader">
    <span className="loader-message" role="status">{message}</span>
    <WaitProgress value={value} max={max} label={progressLabel ?? (typeof message === 'string' ? message : undefined)} inline phase={phase}
      estimatedMs={estimatedMs} startedAt={startedAt} />
  </span>;
}

export function StartupNotice({ label, message, loading, retry, dismiss, floating = false, value, max, progressLabel, phase, startedAt, children }) {
  return <aside className={'startup-notice' + (floating ? ' startup-floating' : '') +
    (loading && startedAt !== undefined ? ' delayed-wait' : '')} aria-label={label}>
    {loading ? <Loader value={value} max={max} progressLabel={progressLabel} phase={phase} startedAt={startedAt}>{message}</Loader> :
      <p role="alert">{message}</p>}
    <div className="startup-actions">
      {retry && <Button variant="primary" onClick={retry.run}>{retry.label}</Button>}
      {children}
      <Button onClick={dismiss.run}>{dismiss.label}</Button>
    </div>
  </aside>;
}

export function useBlobUrl(blob) {
  const [source, setSource] = useState(null);
  useEffect(() => {
    if (!blob) return undefined;
    const url = URL.createObjectURL(blob);
    setSource({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return source?.blob === blob ? source?.url : undefined;
}

export function Empty({ icon: Icon, title, children, action }) {
  return <div className="empty-state">
    {Icon && <div className="empty-icon"><Icon size={23} /></div>}
    <h3>{title}</h3>
    {children && <p>{children}</p>}
    {action}
  </div>;
}

export function DiagnosticDetails({ label, message, children }) {
  return <details className="structured-diagnostic">
    <summary>{label}</summary>
    {children}
    {message && <p lang="en" dir="ltr">{message}</p>}
  </details>;
}

export function Dialog({ title, description, dismiss, children, wide = false, onPaste, onKeyDown, onDragOver, onDrop,
  className = '', active = true, initialFocus, dir }) {
  const { t } = useLanguage();
  const ref = useRef(null);
  const returnView = useRef(null);
  useLayoutEffect(() => {
    if (!active) return;
    const element = ref.current;
    initialFocus?.current?.setAttribute('autofocus', '');
    element.showModal();
    if (returnView.current) {
      const { focus, top } = returnView.current;
      if (focus?.isConnected) focus.focus({ preventScroll: true });
      element.scrollTop = top;
    }
    return () => {
      if (element.isConnected) {
        returnView.current = { top: element.scrollTop,
          focus: element.contains(document.activeElement) ? document.activeElement : null };
      }
      element.close();
    };
  }, [active, initialFocus]);
  return <dialog ref={ref} className={[wide ? 'wide' : '', className].filter(Boolean).join(' ')} aria-label={title} dir={dir}
    onPaste={onPaste} onKeyDown={onKeyDown} onDragOver={onDragOver} onDrop={onDrop}
    onCancel={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      dismiss();
    }}
    onClick={(event) => { if (event.target === ref.current) dismiss(); }}>
    <div className="dialog-body">
      <div className="dialog-heading"><h2>{title}</h2><IconButton label={t('关闭窗口', 'Close dialog')} icon={X} onClick={dismiss} /></div>
      {description && <p className="muted">{description}</p>}
      {children}
    </div>
  </dialog>;
}

export function Pagination({ offset, total, size, onChange, countLabel, children }) {
  const { t, formatNumber, direction } = useLanguage();
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(pages, Math.floor(offset / size) + 1);
  const [page, setPage] = useState(String(current));
  useEffect(() => setPage(String(current)), [current]);
  const start = total ? Math.min(total, offset + 1) : 0;
  const items = countLabel ?? t('项', 'items');
  const range = { first: formatNumber(start), last: formatNumber(Math.min(total, offset + size)), count: formatNumber(total), items };
  const summary = t('{first}–{last} / {count} {items}', '{first}–{last} of {count} {items}', range);
  const numericRange = range.first + '–' + range.last;
  const rangeStart = direction === 'rtl' ? summary.indexOf(numericRange) : -1;
  return <div className="pagination">
    <span className="page-count">{rangeStart < 0 ? summary : <>
      {summary.slice(0, rangeStart)}<bdo dir="ltr">{numericRange}</bdo>{summary.slice(rangeStart + numericRange.length)}
    </>}</span>
    {children}
    <div className="page-control">
      <IconButton icon={ChevronLeft} label={t('上一页', 'Previous {items} page', { items })} disabled={current <= 1} onClick={() => onChange((current - 2) * size)} />
      <form onSubmit={(event) => {
        event.preventDefault();
        const target = Math.min(pages, Math.max(1, Math.floor(Number(normalizeDigits(page)) || 1)));
        onChange((target - 1) * size);
        setPage(String(target));
      }}>
        <input value={page} onChange={(event) => setPage(event.target.value)} onBlur={() => setPage(String(current))}
          inputMode="numeric" aria-label={t('页码', 'Page number for {items}', { items })} style={{ width: Math.max(2.5, String(pages).length + 1.4) + 'em' }} />
        <span>/ {formatNumber(pages)}</span>
      </form>
      <IconButton icon={ChevronRight} label={t('下一页', 'Next {items} page', { items })} disabled={current >= pages} onClick={() => onChange(current * size)} />
    </div>
  </div>;
}

export function SideHeader({ icon: Icon, children, action }) {
  return <div className="side-header"><span>{Icon && <Icon size={16} aria-hidden="true" />}{children}</span>{action}</div>;
}

export function ResizeHandle({ label, size, update, inverse, min = 210, max = 440, className = '', controls,
  step, largeStep, hint, valueText, formatSize, preview, onDragChange, onToggle, onReset }) {
  const drag = useRef(null);
  function stop(current, raw) {
    drag.current = null;
    current.frame?.cancel();
    current.element.classList.remove('dragging');
    if (!current.frame) return;
    current.element.removeAttribute('data-resize-value');
    current.element.setAttribute('aria-valuenow', current.size);
    if (current.valueText) current.element.setAttribute('aria-valuetext', current.valueText);
    if (raw !== undefined && raw !== current.size) current.update(boundPanelWidth(raw, current.min, current.max), raw);
    current.onDragChange?.(false);
  }
  useEffect(() => () => { if (drag.current) stop(drag.current); }, []);
  function at(current, event) {
    const raw = current.size + (event.clientX - current.x) * (current.inverse ? -1 : 1);
    return current.frame ? Math.round(raw) : raw;
  }
  return <div className={'resize-handle ' + className} role="separator" tabIndex={0} aria-label={label} aria-orientation="vertical"
    aria-controls={controls} aria-valuemin={min} aria-valuemax={max} aria-valuenow={size} aria-valuetext={valueText}
    onPointerDown={(event) => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      const { currentTarget: element, pointerId, clientX: x } = event;
      element.setPointerCapture(pointerId);
      const frame = preview && createPanelResizeFrame(raw => {
        const value = boundPanelWidth(raw, min, max);
        preview(value, raw);
        element.setAttribute('aria-valuenow', value);
        if (valueText) element.removeAttribute('aria-valuetext');
        element.dataset.resizeValue = formatSize?.(value) ?? value + ' px';
      });
      drag.current = { element, pointerId, x, size, inverse, min, max, frame, update, onDragChange, valueText };
      element.classList.add('dragging');
      if (frame) {
        element.dataset.resizeValue = formatSize?.(size) ?? size + ' px';
        onDragChange?.(true);
      }
    }}
    onPointerMove={(event) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      const raw = at(current, event);
      if (current.frame) current.frame.move(raw);
      else update(boundPanelWidth(raw, current.min, current.max));
    }}
    onPointerUp={(event) => {
      const current = drag.current;
      if (current && current.pointerId === event.pointerId) stop(current, at(current, event));
    }}
    onPointerCancel={(event) => {
      const current = drag.current;
      if (current && current.pointerId === event.pointerId) stop(current);
    }}
    onLostPointerCapture={(event) => {
      const current = drag.current;
      if (current && current.pointerId === event.pointerId) stop(current);
    }}
    onDoubleClick={onReset ? (event) => { event.preventDefault(); onReset(); } : undefined}
    onKeyDown={(event) => {
      if (drag.current || event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.key === 'Enter' && onToggle) {
        event.preventDefault();
        if (!event.repeat) onToggle();
        return;
      }
      const value = panelWidthForKey(event.key, { size, min, max, inverse, step, largeStep }, event.shiftKey);
      if (value === undefined) return;
      event.preventDefault();
      if (value !== size) update(value);
    }}><i />{hint && <span className="resize-hint" aria-hidden="true">{hint}</span>}</div>;
}

export function Workbench({ sidebar, main, inspector, mobile, onMobile, hideBrowse = false, hideDetails = false, className, panelAction, mirrored = false }) {
  const { t } = useLanguage();
  const [left, setLeft] = useState(270);
  const [right, setRight] = useState(302);
  return <div className={className ? 'workbench-frame ' + className : 'workbench-frame'}>
    <div className="mobile-pane-switch"><Segmented label={t('工作区面板', 'Workspace panels')} value={mobile} onChange={onMobile} items={[
      { id: 'left', label: t('导航', 'Browse'), icon: PanelLeft }, { id: 'main', label: t('文档', 'Document') },
      { id: 'right', label: t('详情', 'Details'), icon: PanelRight },
    ]} />{panelAction}</div>
    <div className={'workbench mobile-' + mobile + (hideBrowse ? ' hide-browse' : '') + (hideDetails ? ' hide-details' : '')} style={{ '--left-width': left + 'px', '--right-width': right + 'px' }}>
      {!hideBrowse && <><aside className="pane left-pane" aria-label={t('文档导航', 'Browse document')}>{sidebar}</aside>
        <ResizeHandle label={t('调整导航栏宽度', 'Resize browse panel')} size={left} update={setLeft} inverse={mirrored} /></>}
      <section className="pane center-pane" aria-label={t('文档阅读', 'Document view')}>{main}</section>
      {!hideDetails && <><ResizeHandle label={t('调整详情栏宽度', 'Resize details panel')} size={right} update={setRight} inverse={!mirrored} />
        <aside className="pane right-pane" aria-label={t('文档详情', 'Document details')}>{inspector}</aside></>}
    </div>
  </div>;
}

export function useRemote(client, action, key, payload) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (key === null) return;
    let active = true;
    client.call(action, payload).then(
      (value) => { if (active) setState({ key, value }); },
      (error) => {
        if (active && error.name !== 'AbortError') setState({ key, error: error.message, failure: error });
      },
    );
    return () => { active = false; };
  }, [client, action, key]);
  if (key === null) return {};
  return state?.key === key ? state : { pending: true };
}

export function useCapturedGestureTouch(ref, isCaptured, active = true) {
  const check = useRef(isCaptured);
  check.current = isCaptured;
  useEffect(() => {
    const surface = ref.current;
    if (!surface || !active) return;
    // Captured pointer gestures own the movement. Keep them out of native touch gesture recognition.
    const consume = (event) => { if (event.cancelable && check.current()) event.preventDefault(); };
    surface.addEventListener('touchstart', consume, { passive: false });
    return () => surface.removeEventListener('touchstart', consume);
  }, [ref, active]);
}

export function useFocusRequest({ preventScroll = false } = {}) {
  const ref = useRef(null);
  const [request, setRequest] = useState(0);
  const focus = useCallback(() => setRequest((count) => count + 1), []);
  useLayoutEffect(() => {
    if (request) ref.current?.focus({ preventScroll });
  }, [request, preventScroll]);
  return [ref, focus];
}

export function scrollItemIntoView(container, item) {
  const height = container.clientHeight;
  if (!item || !height) return false;
  const top = container.getBoundingClientRect().top + container.clientTop;
  const box = item.getBoundingClientRect();
  const start = box.top - top;
  const end = box.bottom - (top + height);
  if (start < 0) container.scrollTop += start;
  else if (end > 0) container.scrollTop += Math.min(start, end);
  return true;
}

export function useFeatureView(load, exportName, sessionSignal) {
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const signal = sessionSignal ? AbortSignal.any([controller.signal, sessionSignal]) : controller.signal;
    load(signal).then((module) => {
      if (!signal.aborted) setView(() => module[exportName]);
    }).catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [load, exportName, attempt, sessionSignal]);
  return { View: view, failed, retry: () => { setFailed(false); setAttempt((current) => current + 1); } };
}

export function DownloadCopyNotice({ name, written = false }) {
  const { t } = useLanguage();
  const message = written ? t('已下载 {name}', 'Downloaded {name}') :
    t('已请求下载 {name}。请检查浏览器的下载记录。', 'Download requested for {name}. Check your browser downloads.');
  const [before, after] = message.split('{name}');
  return <>{before}<bdi>{name}</bdi>{after}</>;
}

export function Toast({ notice, onClose }) {
  const { t } = useLanguage();
  if (!notice) return null;
  return <div className={'toast ' + (notice.error ? 'toast-error' : '')} role={notice.error ? 'alert' : 'status'}>
    {!notice.error && <Check size={17} />}
    <div className="toast-message">{notice.text}</div><IconButton icon={X} label={t('关闭提示', 'Dismiss file message')} onClick={onClose} />
  </div>;
}
