import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const TooltipOwner = createContext(null);
const triggerSelector = '[data-action-tooltip-trigger]';
const tooltipDelay = 500;
const gutter = 8;

export function useActionTooltip() {
  const owner = useContext(TooltipOwner);
  return (hint) => {
    const { label, keys, scope } = typeof hint === 'string' ? { label: hint } : hint ?? {};
    if (!owner || !label) return {};
    return {
      title: undefined,
      'data-action-tooltip-trigger': owner,
      'data-action-tooltip-label': label,
      'data-action-tooltip-keys': Array.isArray(keys) && keys.length ? JSON.stringify(keys) : undefined,
      'data-action-tooltip-scope': scope,
    };
  };
}

function updateDescription(trigger, id, add) {
  const current = trigger.getAttribute('aria-describedby');
  const ids = current?.split(/\s+/).filter(Boolean) ?? [];
  if (add && !ids.includes(id)) trigger.setAttribute('aria-describedby', [...ids, id].join(' '));
  if (!add && ids.includes(id)) {
    const rest = ids.filter(value => value !== id);
    if (rest.length) trigger.setAttribute('aria-describedby', rest.join(' '));
    else trigger.removeAttribute('aria-describedby');
  }
}

function hintSnapshot(trigger) {
  const { actionTooltipLabel, actionTooltipKeys, actionTooltipScope } = trigger.dataset;
  return { label: actionTooltipLabel, keys: actionTooltipKeys, scope: actionTooltipScope };
}

function isShownTrigger(trigger) {
  return trigger?.isConnected && trigger.hasAttribute('data-action-tooltip-trigger') && trigger.getClientRects().length > 0;
}

function ActionTooltipLayer({ hint, id, close }) {
  const { trigger, label, scope, keys } = hint;
  const document = trigger.ownerDocument;
  const view = document.defaultView;
  const host = trigger.closest('dialog[open]') ?? document.body;
  const popover = typeof view.HTMLElement.prototype.showPopover === 'function';

  useLayoutEffect(() => {
    const layer = document.getElementById(id);
    if (!layer || !isShownTrigger(trigger)) {
      close(trigger);
      return;
    }
    if (popover) layer.showPopover();
    const listeners = new AbortController();
    let frame;
    function position() {
      const current = hintSnapshot(trigger);
      if (!isShownTrigger(trigger) || current.label !== label || current.scope !== scope || current.keys !== keys) {
        close(trigger);
        return;
      }
      const anchor = trigger.getBoundingClientRect();
      const { width, height } = layer.getBoundingClientRect();
      if (anchor.bottom <= 0 || anchor.right <= 0 || anchor.top >= view.innerHeight || anchor.left >= view.innerWidth) {
        close(trigger);
        return;
      }
      const left = Math.min(Math.max(gutter, anchor.left + (anchor.width - width) / 2), Math.max(gutter, view.innerWidth - width - gutter));
      const below = anchor.bottom + gutter;
      const wantedTop = below + height + gutter <= view.innerHeight ? below : anchor.top - height - gutter;
      const top = Math.min(Math.max(gutter, wantedTop), Math.max(gutter, view.innerHeight - height - gutter));
      layer.dir = view.getComputedStyle(trigger).direction;
      layer.style.left = left + 'px';
      layer.style.top = top + 'px';
      layer.dataset.actionTooltipPositioned = '';
      trigger.dataset.actionTooltipActive = 'true';
      updateDescription(trigger, id, true);
    }
    function schedulePosition() {
      if (frame !== undefined) return;
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        position();
      });
    }
    position();
    view.addEventListener('scroll', schedulePosition, { capture: true, passive: true, signal: listeners.signal });
    view.addEventListener('resize', schedulePosition, { passive: true, signal: listeners.signal });
    const observer = new MutationObserver(schedulePosition);
    observer.observe(trigger, { attributes: true, attributeFilter: ['aria-describedby', 'data-action-tooltip-trigger',
      'data-action-tooltip-label', 'data-action-tooltip-keys', 'data-action-tooltip-scope', 'hidden', 'class', 'style'] });
    for (let parent = trigger.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { childList: true, attributes: true });
    }
    const intersection = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) close(trigger); });
    intersection.observe(trigger);
    return () => {
      listeners.abort();
      observer.disconnect();
      intersection.disconnect();
      if (popover && layer.matches(':popover-open')) layer.hidePopover();
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      delete trigger.dataset.actionTooltipActive;
      updateDescription(trigger, id, false);
    };
  }, [trigger, document, view, id, popover, label, scope, keys, close]);

  return createPortal(<div id={id} role="tooltip" className="action-tooltip" data-action-tooltip-layer=""
    popover={popover ? 'manual' : undefined}>
    <span>{label}</span>
    {keys && <span className="action-tooltip-keys">{JSON.parse(keys).map(key => <kbd key={key} dir="ltr">{key}</kbd>)}</span>}
    {scope && <small>{scope}</small>}
  </div>, host);
}

export function ActionTooltipProvider({ children }) {
  const id = useId();
  const [hint, setHint] = useState(null);
  const inheritedOwner = useContext(TooltipOwner);
  // Portaled dialogs inherit the same owner. A nested provider uses the existing layer.
  const owner = inheritedOwner ?? id;
  const closeCurrent = useRef(null);
  const closeLayer = useCallback(trigger => closeCurrent.current?.(trigger), []);

  useLayoutEffect(() => {
    if (inheritedOwner) return;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let hovered;
    let active;
    let timer;

    function triggerFor(element) {
      const trigger = element?.closest?.(triggerSelector);
      return trigger?.dataset.actionTooltipTrigger === owner ? trigger : undefined;
    }

    function close(trigger) {
      if (!trigger || hovered === trigger) {
        clearTimeout(timer);
        hovered = undefined;
      }
      if (!trigger || active === trigger) {
        active = undefined;
        setHint(null);
      }
    }
    closeCurrent.current = close;

    function show(trigger) {
      if (active === trigger || !isShownTrigger(trigger)) return;
      active = trigger;
      setHint({ trigger, ...hintSnapshot(trigger) });
    }

    function enter(event) {
      if (event.pointerType === 'touch' || event.buttons || !window.matchMedia('(any-hover: hover)').matches) return;
      const trigger = triggerFor(event.target);
      if (!trigger || triggerFor(event.relatedTarget) === trigger || hovered === trigger) return;
      if (active !== trigger) close();
      hovered = trigger;
      if (active !== trigger) timer = setTimeout(() => { if (hovered === trigger) show(trigger); }, tooltipDelay);
    }

    function leave(event) {
      const trigger = triggerFor(event.target);
      if (trigger && triggerFor(event.relatedTarget) !== trigger) close(trigger);
    }

    function focus(element) {
      const trigger = triggerFor(element);
      if (active !== trigger || hovered !== trigger) close();
      if (trigger === element && trigger?.matches(':focus-visible')) show(trigger);
    }

    function escape(event) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const target = document.activeElement;
      const ownsFocus = active === target && active?.dataset.actionTooltipActive === 'true';
      close();
      if (ownsFocus) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    document.addEventListener('pointerover', enter, options);
    document.addEventListener('pointerout', leave, options);
    document.addEventListener('pointerdown', () => close(), options);
    document.addEventListener('focusin', event => focus(event.target), options);
    document.addEventListener('focusout', event => { const trigger = triggerFor(event.target); if (trigger) close(trigger); }, options);
    document.addEventListener('keydown', escape, options);
    window.addEventListener('blur', () => close(), { signal: listeners.signal });
    focus(document.activeElement);
    return () => {
      listeners.abort();
      clearTimeout(timer);
      closeCurrent.current = null;
    };
  }, [owner, inheritedOwner]);

  return <TooltipOwner.Provider value={owner}>
    {children}
    {hint && <ActionTooltipLayer hint={hint} id={id + '-action-tooltip'} close={closeLayer} />}
  </TooltipOwner.Provider>;
}
