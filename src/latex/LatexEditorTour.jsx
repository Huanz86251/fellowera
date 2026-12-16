import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLanguage } from '../shared/locale.jsx';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { latexEditorTourText } from './latexEditorTourCopy.js';
import { formatLatexShortcut, latexShortcutKeys } from './shortcuts.js';
import './latex-editor-tour.css';

const sourceTab = '[data-editor-tour-tab="source"]';
const pdfTab = '[data-editor-tour-tab="pdf"]';
const previewHeader = '[data-editor-tour-anchor="preview"]';
const viewMenu = '.latex-view-menu > summary';
const layoutMenu = '.latex-layout-menu > summary';
const guideGutter = 12;
const anchorGutter = 10;
const guideWidth = 306;

const steps = [
  { id: 'source', targets: [['source', '.latex-source .cm-editor'], ['source-tab', sourceTab], ['source-layout', layoutMenu]], compact: 'sourceCompact' },
  { id: 'compile', targets: [['compile', '[data-editor-tour-anchor="compile"]']] },
  { id: 'sync', targets: [['sync', '.latex-split-sync'], ['pdf-tab', pdfTab], ['preview', previewHeader], ['preview-layout', layoutMenu]],
    secondary: ['preview', previewHeader], compact: 'syncCompact' },
  { id: 'layout', targets: [['layout', '.latex-split > [role=separator]'], ['pane-tabs', '.latex-mobile-tabs'], ['view', viewMenu]],
    secondary: ['view', viewMenu], compact: 'layoutCompact' },
];

function viewportBounds(view) {
  const viewport = view.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  return { left, top, right: left + (viewport?.width ?? view.innerWidth), bottom: top + (viewport?.height ?? view.innerHeight) };
}

function findAnchor(shell, [id, selector], viewport) {
  for (const element of shell?.querySelectorAll(selector) ?? []) {
    const rect = element.getBoundingClientRect();
    const left = Math.max(viewport.left, rect.left);
    const top = Math.max(viewport.top, rect.top);
    const right = Math.min(viewport.right, rect.right);
    const bottom = Math.min(viewport.bottom, rect.bottom, id === 'source' ? top + 82 : Infinity);
    if (right > left && bottom > top) return { id, left, top, right, bottom };
  }
  return null;
}

function chooseAnchor(shell, step, viewport) {
  for (const target of step.targets) {
    const anchor = findAnchor(shell, target, viewport);
    if (anchor) return anchor;
  }
  return null;
}

function cardPosition(card, anchor, viewport, rtl) {
  const minX = viewport.left + guideGutter;
  const minY = viewport.top + guideGutter;
  const maxX = viewport.right - card.width - guideGutter;
  const maxY = viewport.bottom - card.height - guideGutter;
  const clampX = x => Math.round(Math.max(minX, Math.min(maxX, x)));
  const clampY = y => Math.round(Math.max(minY, Math.min(maxY, y)));
  if (!anchor) return { left: clampX(rtl ? minX : maxX), top: clampY(maxY), side: 'viewport' };
  const centerX = (anchor.left + anchor.right - card.width) / 2;
  const centerY = (anchor.top + anchor.bottom - card.height) / 2;
  const vertical = [
    { left: centerX, top: anchor.bottom + anchorGutter, side: 'below', room: maxY - anchor.bottom - anchorGutter },
    { left: centerX, top: anchor.top - card.height - anchorGutter, side: 'above', room: anchor.top - card.height - anchorGutter - minY },
  ];
  const horizontal = [
    { left: anchor.right + anchorGutter, top: centerY, side: 'right', room: maxX - anchor.right - anchorGutter },
    { left: anchor.left - card.width - anchorGutter, top: centerY, side: 'left', room: anchor.left - card.width - anchorGutter - minX },
  ];
  if (rtl) horizontal.reverse();
  const positions = [...vertical, ...horizontal];
  const matching = positions.find(position => position.room >= 0) ??
    positions.reduce((best, position) => position.room > best.room ? position : best);
  return { left: clampX(matching.left), top: clampY(matching.top), side: matching.side };
}

export function LatexEditorTour({ rootRef, dismiss, complete, interactiveStart = false }) {
  const { locale, direction, formatNumber, t } = useLanguage();
  const [index, setIndex] = useState(0);
  const [placement, setPlacement] = useState(null);
  const [primaryButton, focusPrimary] = useFocusRequest({ preventScroll: true });
  const card = useRef(null);
  const step = steps[index];
  const ownerDocument = rootRef.current?.ownerDocument ?? globalThis.document;
  const copy = (key, values) => latexEditorTourText(locale, key, values);
  const placed = placement?.step === step.id;
  const variant = placed ? placement.anchor?.id : step.id;
  // Give the writing step its own row so a new line or a compile notice cannot slide under the card.
  const inlineSource = placed && placement.side === 'inline';
  const focusAfterPlacement = useRef(interactiveStart);
  const last = index === steps.length - 1;

  useLayoutEffect(() => {
    if (!placed || !focusAfterPlacement.current) return;
    focusAfterPlacement.current = false;
    focusPrimary();
  }, [focusPrimary, placed, inlineSource]);

  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const view = element.ownerDocument.defaultView;
    let shell;
    let frame;
    const listeners = new AbortController();
    const resize = new ResizeObserver(schedule);
    const changes = new MutationObserver(schedule);
    resize.observe(element);

    function measure() {
      frame = undefined;
      const current = rootRef.current?.closest('.latex-shell') ?? rootRef.current;
      if (current !== shell) {
        shell = current;
        if (shell) {
          resize.observe(shell);
          for (const [, selector] of [...step.targets, ...(step.secondary ? [step.secondary] : [])]) {
            for (const anchor of shell.querySelectorAll(selector)) resize.observe(anchor);
          }
          changes.observe(shell, { attributes: true, attributeFilter: ['data-tab', 'data-layout', 'data-rail', 'data-source-collapsed'] });
        }
      }
      const viewport = viewportBounds(view);
      if (!inlineSource) {
        element.style.width = Math.min(guideWidth, Math.max(0, viewport.right - viewport.left - guideGutter * 2)) + 'px';
        element.style.maxHeight = Math.max(0, viewport.bottom - viewport.top - guideGutter * 2) + 'px';
      }
      const anchor = chooseAnchor(shell, step, viewport);
      const secondary = step.secondary && anchor?.id === step.id ? findAnchor(shell, step.secondary, viewport) : null;
      // Include the row that will go away when undocking to avoid a resize loop.
      const code = anchor?.id === 'source' && shell.querySelector('.latex-source .cm-editor');
      const available = code ? code.clientHeight + (inlineSource ? element.offsetHeight : 0) : 0;
      const dock = available >= 340 && anchor.right - anchor.left >= 320;
      if (dock !== inlineSource && element.contains(element.ownerDocument.activeElement)) focusAfterPlacement.current = true;
      const position = dock ? { side: 'inline' }
        : cardPosition(element.getBoundingClientRect(), anchor, viewport, direction === 'rtl');
      const next = { step: step.id, anchor, secondary, ...position };
      setPlacement(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
      if (!shell) schedule();
    }
    function schedule() {
      if (frame === undefined) frame = view.requestAnimationFrame(measure);
    }
    measure();
    const options = { signal: listeners.signal, passive: true };
    view.addEventListener('resize', schedule, options);
    view.addEventListener('scroll', schedule, { ...options, capture: true });
    view.visualViewport?.addEventListener('resize', schedule, options);
    view.visualViewport?.addEventListener('scroll', schedule, options);
    return () => {
      listeners.abort();
      resize.disconnect();
      changes.disconnect();
      if (frame !== undefined) view.cancelAnimationFrame(frame);
    };
  }, [rootRef, step, direction, inlineSource]);

  useEffect(() => {
    if (!ownerDocument) return;
    function escape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          ownerDocument.querySelector('dialog[open]')) return;
      const shell = rootRef.current?.closest('.latex-shell') ?? rootRef.current;
      const { target } = event;
      if (target !== ownerDocument.body && !shell?.contains(target) && !card.current?.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
    ownerDocument.addEventListener('keydown', escape);
    return () => ownerDocument.removeEventListener('keydown', escape);
  }, [ownerDocument, rootRef, dismiss]);

  if (!ownerDocument) return null;
  const body = step.compact && variant !== step.id ? step.compact : step.id + 'Body';
  const key = step.id === 'compile' ? formatLatexShortcut(latexShortcutKeys('compile')[0]) : null;
  const highlight = placed && [placement.anchor, placement.secondary].filter(Boolean).map(anchor => <span key={anchor.id}
      className="latex-editor-tour-highlight" data-latex-tour-highlight="" data-tour-target={anchor.id} aria-hidden="true"
      style={{ left: anchor.left, top: anchor.top, width: anchor.right - anchor.left, height: anchor.bottom - anchor.top }} />);
  const panel = <section ref={card} className="latex-editor-tour" role="region" aria-label={copy('title')} dir={direction}
      data-latex-editor-tour="" data-tour-step={step.id} data-tour-anchor={placed ? variant ?? 'viewport' : undefined}
      data-tour-side={placed ? placement.side : undefined} style={placed ? { left: placement.left, top: placement.top } : undefined}>
      <div className="latex-editor-tour-copy" aria-live="polite">
        <p className="latex-editor-tour-progress" data-tour-progress="">{copy('progress', { step: formatNumber(index + 1), total: formatNumber(steps.length) })}</p>
        <h2>{copy(step.id + 'Title')}</h2>
        <p>{copy(body)}{key && <> <kbd dir="ltr">{key}</kbd></>}</p>
      </div>
      <div className="latex-editor-tour-actions">
        <Button className="latex-editor-tour-skip" onClick={complete}>{copy('skip')}</Button>
        {index > 0 && <Button onClick={() => {
          if (index === 1) focusAfterPlacement.current = true;
          setIndex(index - 1);
        }}>{t('返回', 'Back')}</Button>}
        <Button ref={primaryButton} variant="primary" onClick={last ? complete : () => {
          if (index === 0) focusAfterPlacement.current = true;
          setIndex(index + 1);
        }}>
          {copy(last ? 'finish' : 'next')}
        </Button>
      </div>
    </section>;
  return <>
    {createPortal(highlight, ownerDocument.body)}
    {inlineSource ? panel : createPortal(panel, ownerDocument.body)}
  </>;
}
