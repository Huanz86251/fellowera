import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { Check, Languages } from 'lucide-react';
import { rememberWebLanguageChoice, toolHref, webLocales } from './web-locales.js';

function subscribeHash(onChange) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

const readLocationHash = () => window.location.hash;

export function useLocationHash() {
  return useSyncExternalStore(subscribeHash, readLocationHash, () => '');
}

export function LanguagePicker({ locale, toolId, label, onLanguage, preserveAnchor }) {
  const picker = useRef(null);
  const trigger = useRef(null);
  const locationHash = useLocationHash();
  const hash = !onLanguage && preserveAnchor?.(locationHash.slice(1)) ? locationHash : '';
  useEffect(() => {
    const element = picker.current;
    const closeOutside = (event) => {
      if (element.open && !element.contains(event.target)) element.open = false;
    };
    element.ownerDocument.addEventListener('pointerdown', closeOutside);
    element.ownerDocument.addEventListener('focusin', closeOutside);
    return () => {
      element.ownerDocument.removeEventListener('pointerdown', closeOutside);
      element.ownerDocument.removeEventListener('focusin', closeOutside);
    };
  }, []);

  function close() {
    picker.current.open = false;
    trigger.current.focus({ preventScroll: true });
  }
  return <details className="language-picker" ref={picker} onKeyDown={(event) => {
    if (event.key === 'Escape' && picker.current.open) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }}>
    <summary ref={trigger} className="icon-button language-trigger" aria-label={label} title={label}>
      <Languages size={17} aria-hidden="true" />
    </summary>
    <nav className="language-menu" aria-label={label}>
      <ul>{webLocales.map((option) => <li key={option.id}>
        <a href={toolHref(toolId, option.id) + hash} lang={option.tag} hrefLang={option.searchTag}
          aria-current={option.id === locale.id ? 'page' : undefined}
          onClick={(event) => {
            if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            if (!onLanguage) { rememberWebLanguageChoice(option.id); return; }
            event.preventDefault();
            close();
            onLanguage(option);
          }}>
          <bdi dir={option.dir}>{option.name}</bdi>
          {option.id === locale.id && <Check size={15} aria-hidden="true" />}
        </a>
      </li>)}</ul>
    </nav>
  </details>;
}
