import { fillMessage } from './fill-message.js';

// Only format quantities. Values such as page IDs, version numbers and source
// positions may have to be copied back into a command exactly as supplied.
const quantities = new Set(['count', 'total', 'rows', 'columns', 'limit', 'skipped', 'failed']);

export function createTranslator({ locale = 'en-US', messages, inlineChinese = false } = {}) {
  const plurals = new Intl.PluralRules(locale);
  const { format } = new Intl.NumberFormat(locale);
  const has = key => messages && typeof key === 'string' && Object.hasOwn(messages, key);

  // Use the full, untranslated sentence as the key. Singular and category
  // variants are selected before inserting any names, file paths or numbers.
  function translate(chinese, english, values, singular, quantity = values?.count) {
    let key = english;
    if (singular && Number.isFinite(quantity)) {
      const category = plurals.select(quantity);
      const variant = english + ' [' + category + ']';
      if (has(variant)) key = variant;
      else if (category === 'one' && (quantity === 1 || singular.includes('{count}'))) key = singular;
    }
    const message = has(key) ? messages[key] : has(english) ? messages[english] : inlineChinese ? chinese : key;
    if (!values) return message;
    let slots = values;
    for (const name of Object.keys(values)) {
      if (quantities.has(name) && Number.isFinite(values[name])) {
        if (slots === values) slots = { ...values };
        slots[name] = format(values[name]);
      }
    }
    return fillMessage(message, slots);
  }

  // A UI error slot can receive a message already translated upstream.
  // Keep only catalogue strings here, never filenames or user-entered data.
  let localized, fragments;
  translate.resolveMessage = text => {
    if (has(text)) return messages[text];
    if (inlineChinese && /[\p{Script=Han}]/u.test(text)) return text;
    if (!messages) return;
    if (!localized) {
      localized = new Set(Object.values(messages));
      fragments = [...localized].filter(value => typeof value === 'string' && value.includes('{'))
        .map(value => value.split(/\{[a-z]+\}/gu).filter(part => part.trim().length > 3))
        .filter(parts => parts.length);
    }
    if (localized.has(text) || fragments.some(parts => parts.every(part => text.includes(part)))) return text;
  };
  return translate;
}

let activeFormatter;
let activeLocale;

export function documentNumber(value) {
  const locale = typeof document === 'undefined' ? 'en-US' : document.documentElement.lang || 'en-US';
  if (activeLocale !== locale) {
    try {
      activeFormatter = new Intl.NumberFormat(locale);
    } catch {
      activeFormatter = new Intl.NumberFormat('en-US');
    }
    activeLocale = locale;
  }
  return activeFormatter.format(value);
}
