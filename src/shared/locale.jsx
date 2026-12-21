import React, { createContext, useContext, useMemo } from 'react';
import { createTranslator } from './translator.js';
import { fillMessage } from './fill-message.js';

export { fillMessage };

const Language = createContext({
  language: 'en', locale: 'en-US', direction: 'ltr',
  formatNumber: new Intl.NumberFormat('en-US').format,
  t: createTranslator(),
});

export function LanguageProvider({ language, locale = language === 'zh' ? 'zh-CN' : 'en-US',
  direction = 'ltr', messages, children }) {
  const inlineChinese = language === 'zh' && (locale === 'zh-CN' || locale === 'zh-Hans');
  const value = useMemo(() => ({
    language,
    locale,
    direction,
    formatNumber: new Intl.NumberFormat(locale).format,
    t: createTranslator({ locale, messages, inlineChinese }),
  }), [language, locale, direction, messages, inlineChinese]);
  return <Language.Provider value={value}>{children}</Language.Provider>;
}

export function useLanguage() {
  return useContext(Language);
}
