import { fillMessage } from './fill-message.js';

// Only format quantities. Values such as page IDs, version numbers and source
// positions may have to be copied back into a command exactly as supplied.
const quantities = new Set(['count', 'total', 'rows', 'columns', 'limit', 'skipped', 'failed']);

// Check the complete localized layout in order. A substring such as the
// Malay word "fail" (file) can also occur in an English error like "failure".
function matchesTemplate(text, { parts, numeric }) {
  if (!text.startsWith(parts[0]) || !text.endsWith(parts.at(-1))) return false;
  if (numeric && !/\p{Number}/u.test(text)) return false;
  let cursor = parts[0].length;
  for (let i = 1; i < parts.length - 1; i++) {
    const index = text.indexOf(parts[i], cursor);
    if (index < 0) return false;
    cursor = index + parts[i].length;
  }
  return cursor <= text.length - parts.at(-1).length;
}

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
    if (typeof text !== 'string') return;
    if (has(text)) return messages[text];
    if (inlineChinese && /[\p{Script=Han}]/u.test(text)) return text;
    if (!messages) return;
    if (!localized) {
      localized = new Set(Object.values(messages));
      fragments = [...localized].filter(value => typeof value === 'string' && value.includes('{'))
        .map(value => ({ parts: value.split(/\{[a-z]+\}/gu), numeric: value.includes('{count}') }))
        .filter(({ parts }) => parts.length > 1 && parts.some(part => /\p{Letter}/u.test(part)));
    }
    if (localized.has(text) || fragments.some(template => matchesTemplate(text, template))) return text;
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
