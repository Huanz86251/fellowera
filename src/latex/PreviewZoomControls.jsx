import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, useFocusRequest } from '../shared/ui.jsx';
import { parsePreviewZoom, previewZoomPresets, stepPreviewZoom } from './previewZoom.js';
import { latexShortcutHint, latexShortcutLabel } from './shortcuts.js';
import './preview-zoom.css';

export function PreviewZoomControls({ zoom, percent, hasEntry, compact, shortcutsEnabled, change }) {
  const { t, locale } = useLanguage();
  const selector = useRef(null);
  const restoreBoundaryFocus = useRef(false);
  const [input, focusInput] = useFocusRequest({ preventScroll: true });
  const [draft, setDraft] = useState(null);
  const [invalid, setInvalid] = useState(false);
  const ready = Number.isFinite(percent);
  const percentage = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }), [locale]);
  const percentLabel = (value) => percentage.format(value / 100);
  const active = zoom.kind === 'percent' ? previewZoomPresets.includes(zoom.percent) ? String(zoom.percent) : 'custom'
    : zoom.kind === 'width' && zoom.factor !== 1 ? 'custom' : zoom.kind;
  const zoomOut = stepPreviewZoom(percent, -1);
  const zoomIn = stepPreviewZoom(percent, 1);

  useLayoutEffect(() => {
    if (restoreBoundaryFocus.current && (zoomOut === undefined || zoomIn === undefined)) {
      restoreBoundaryFocus.current = false;
      selector.current?.focus({ preventScroll: true });
    }
  }, [zoomOut, zoomIn]);

  function resetDraft() {
    setDraft(null);
    setInvalid(false);
  }

  function closeDraft() {
    resetDraft();
    selector.current?.focus({ preventScroll: true });
  }

  function choose(kind) {
    if (kind === 'enter-custom') {
      setDraft(String(Math.round(percent)));
      setInvalid(false);
      focusInput();
      return;
    }
    resetDraft();
    const preset = Number(kind);
    change(previewZoomPresets.includes(preset) ? { kind: 'percent', percent: preset } : { kind, factor: 1 });
  }

  const modes = {
    width: t(...latexShortcutLabel('pdf-fit-width')),
    page: t('整页', 'Fit page'),
    actual: t('实际大小', 'Actual size'),
    ...(hasEntry && { entry: t('放大词条', 'Read entry') }),
  };

  function modeLabel(kind, label) {
    if (!ready || active !== kind && kind !== 'actual') return label;
    const value = percentLabel(kind === 'actual' ? 100 : percent);
    return compact ? value + ' · ' + label : label + ' (' + value + ')';
  }

  function step(direction, event) {
    const next = direction > 0 ? zoomIn : zoomOut;
    if (next === undefined) return;
    if (event.detail === 0 && event.currentTarget.ownerDocument.activeElement === event.currentTarget &&
      (next === previewZoomPresets[0] || next === previewZoomPresets.at(-1))) restoreBoundaryFocus.current = true;
    change({ kind: 'percent', percent: next });
  }

  return <div className="latex-zoom-controls latex-preview-zoom" onBlur={(event) => {
    if (draft !== null && !event.currentTarget.contains(event.relatedTarget)) resetDraft();
  }}>
    <IconButton icon={Minus} label={t(...latexShortcutLabel('pdf-zoom-out'))}
      tooltip={shortcutsEnabled ? latexShortcutHint('pdf-zoom-out', t) : undefined}
      disabled={!ready || zoomOut === undefined} aria-disabled={zoomOut === undefined}
      style={zoomOut === undefined ? { opacity: 0.44, cursor: 'not-allowed' } : undefined}
      onClick={(event) => step(-1, event)} />
    <select ref={selector} aria-label={t('PDF 缩放', 'PDF zoom')} disabled={!ready} value={active}
      title={compact && modes[active] ? modeLabel(active, modes[active]) : undefined}
      onChange={(event) => choose(event.target.value)}>
      {Object.entries(modes).map(([kind, label]) => <option key={kind} value={kind}>{modeLabel(kind, label)}</option>)}
      <hr />
      {previewZoomPresets.map((value) => <option key={value} value={value}>{percentLabel(value)}</option>)}
      {active === 'custom' && <option value="custom" disabled>{ready ? percentLabel(percent) : '–'}</option>}
      <hr />
      <option value="enter-custom">{t('自定义', 'Custom')}</option>
    </select>
    {ready && compact && <span className="latex-preview-zoom-caption" aria-hidden="true">
      <span><bdi>{percentLabel(percent)}</bdi>{modes[active] && <span> · {modes[active]}</span>}</span>
      <ChevronDown size={13} />
    </span>}
    <IconButton icon={Plus} label={t(...latexShortcutLabel('pdf-zoom-in'))}
      tooltip={shortcutsEnabled ? latexShortcutHint('pdf-zoom-in', t) : undefined}
      disabled={!ready || zoomIn === undefined} aria-disabled={zoomIn === undefined}
      style={zoomIn === undefined ? { opacity: 0.44, cursor: 'not-allowed' } : undefined}
      onClick={(event) => step(1, event)} />
    {ready && draft !== null && <form className="latex-preview-zoom-entry" onSubmit={(event) => {
      event.preventDefault();
      const next = parsePreviewZoom(draft);
      if (next === undefined) {
        setInvalid(true);
        input.current?.focus({ preventScroll: true });
        return;
      }
      change({ kind: 'percent', percent: next });
      closeDraft();
    }} onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      closeDraft();
    }}>
      <label>{t('缩放百分比', 'Zoom percentage')}
        <input ref={input} inputMode="numeric" maxLength={12} value={draft} aria-invalid={invalid || undefined}
          onChange={(event) => { setDraft(event.target.value); setInvalid(false); }} />
      </label>
      <Button type="submit">{t('应用', 'Apply')}</Button>
      {invalid && <small role="alert">{t('请输入有效数字。', 'Enter a valid number.')}</small>}
    </form>}
  </div>;
}
