import React, { createContext, useContext, useMemo } from 'react';

export function fillMessage(text, values) {
  return values && typeof text === 'string' ? text.replace(/\{([a-z]+)\}/gu, (placeholder, key) =>
    Object.hasOwn(values, key) ? values[key] : placeholder) : text;
}

const Language = createContext({
  language: 'en', locale: 'en-US', direction: 'ltr',
  formatNumber: new Intl.NumberFormat('en-US').format,
  t: (_, english, values) => fillMessage(english, values),
});

export function LanguageProvider({ language, locale = language === 'zh' ? 'zh-CN' : 'en-US',
  direction = 'ltr', messages, children }) {
  const inlineChinese = language === 'zh' && (locale === 'zh-CN' || locale === 'zh-Hans');
  const value = useMemo(() => ({
    language,
    locale,
    direction,
    formatNumber: new Intl.NumberFormat(locale).format,
    t: (chinese, english, values) => fillMessage(
      messages && typeof english === 'string' && Object.hasOwn(messages, english) ?
        messages[english] : inlineChinese ? chinese : english, values),
  }), [language, locale, direction, messages, inlineChinese]);
  return <Language.Provider value={value}>{children}</Language.Provider>;
}

export function useLanguage() {
  return useContext(Language);
}
