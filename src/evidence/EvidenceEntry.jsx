import { isCompositionKey } from '../shared/keyboard.js';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageSquareText } from 'lucide-react';
import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, StartupNotice, useFeatureView, useFocusRequest } from '../shared/ui.jsx';
import './evidence-entry.css';

const loadEvidence = createFeatureLoader('EvidenceWorkbench', ['EvidenceWorkbench'], () => import('./EvidenceWorkbench.jsx'));
const menuGutter = 8, selectionGap = 4;

export function evidenceShortcut(event) {
  return event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyQ';
}

export function evidenceContextKey(event) {
  return !event.defaultPrevented && (event.key === 'ContextMenu' ||
    event.key === 'F10' && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey);
}

export function evidenceContextPosition(event, { left, top, bottom }) {
  return { clientX: left, clientY: bottom + selectionGap, selectionTop: top,
    preventDefault: () => event.preventDefault() };
}

export function AskEvidenceButton({ onClick, onPointerDown, disabled, buttonRef, label, pressed, shortcut, tooltip }) {
  const { t } = useLanguage();
  return <IconButton icon={MessageSquareText} label={label ?? t('询问这部分', 'Ask about this selection')} ref={buttonRef}
    disabled={disabled} aria-pressed={pressed} aria-keyshortcuts={shortcut} tooltip={tooltip}
    onPointerDown={onPointerDown} onClick={onClick} />;
}

export function useEvidenceContextMenu() {
  const { t } = useLanguage();
  const [menu, setMenu] = useState(null);
  const menuElement = useRef(null);
  useLayoutEffect(() => {
    const element = menuElement.current;
    if (!menu || !element) return;
    const scale = element.getBoundingClientRect().width / element.offsetWidth || 1;
    element.style.setProperty('--evidence-context-viewport', (window.innerWidth - 2 * menuGutter) / scale + 'px');
    const { width, height } = element.getBoundingClientRect();
    const right = window.innerWidth - width - menuGutter;
    const bottom = window.innerHeight - height - menuGutter;
    const above = menu.selectionTop - height - selectionGap;
    const desiredTop = menu.y > bottom && above >= menuGutter ? above : menu.y;
    element.style.left = Math.max(menuGutter, Math.min(menu.x, right)) / scale + 'px';
    element.style.top = Math.max(menuGutter, Math.min(desiredTop, bottom)) / scale + 'px';
  }, [menu, t]);
  const [item, focusItem] = useFocusRequest({ preventScroll: true });
  const close = useCallback(() => setMenu(null), []);
  const open = useCallback((event, pick, { restore, anchor, scrollContainer } = {}) => {
    event.preventDefault();
    const scroll = scrollContainer && { element: scrollContainer, left: scrollContainer.scrollLeft, top: scrollContainer.scrollTop };
    setMenu({ x: event.clientX, y: event.clientY, selectionTop: event.selectionTop,
      pick, restore, anchor, scroll, previousFocus: document.activeElement });
    focusItem();
  }, [focusItem]);

  useLayoutEffect(() => {
    if (menu?.anchor && window.getSelection()?.isCollapsed) menu.anchor.restore();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const outside = (event) => { if (!item.current?.contains(event.target)) close(); };
    const scrolled = (event) => {
      const { scroll } = menu;
      // The grid can reveal the active cell before the browser delivers its scroll event.
      if (event.target === scroll?.element && scroll.left === scroll.element.scrollLeft && scroll.top === scroll.element.scrollTop) return;
      close();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', close);
    };
  }, [menu, close, item]);

  const view = menu && createPortal(
    <div ref={menuElement} className="evidence-context-menu" role="menu" aria-label={t('选区操作', 'Selection actions')}>
      <Button role="menuitem" ref={item} icon={MessageSquareText} onBlur={close}
        onMouseDown={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (isCompositionKey(event)) return;
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          close();
          if (menu.previousFocus?.isConnected) menu.previousFocus.focus({ preventScroll: true });
          menu.restore?.();
          menu.anchor?.restore();
        }}
        onClick={() => { close(); menu.pick(); }}>{t('询问这部分', 'Ask about this selection')}</Button>
    </div>, document.body,
  );
  return { open, close, view };
}

export function EvidenceEntry({ request, signal, dismiss, focusOrigin, ...props }) {
  const { t } = useLanguage();
  const localOrigin = useRef(null);
  useLayoutEffect(() => {
    localOrigin.current = { request, element: document.activeElement };
  }, [request]);
  const { View, failed, retry } = useFeatureView(loadEvidence, 'EvidenceWorkbench', signal);
  if (View) return <View request={request} signal={signal} dismiss={dismiss} focusOrigin={focusOrigin ?? localOrigin} {...props} />;
  return <StartupNotice floating label={t('证据核对', 'Evidence review')}
    loading={!failed}
    message={failed ? t('无法载入证据核对工具。', 'Evidence review could not load.') : t('正在打开证据核对…', 'Opening evidence review…')}
    retry={failed ? { run: retry, label: t('重试', 'Retry') } : undefined}
    dismiss={{ run: dismiss, label: t('关闭', 'Close') }} />;
}
