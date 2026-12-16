import { createHash } from 'node:crypto';
import { accountRetryAt, accountRetryCopy, formatAccountRetryTime } from '../src/shared/account-retry.js';
import { webLocales } from '../src/app/web-locales.js';
import { accountReturnAttribute } from './latex-account-return.mjs';
import translations from './latex-auth-recovery-copy.json' with { type: 'json' };

const locales = new Map(webLocales.map((locale) => [locale.id, locale]));

export function loginRecoveryLocale(language, selected) {
  const base = language === 'zh' ? 'zh' : 'en';
  const locale = locales.get(selected);
  return locale?.base === base && language === base ? locale : locales.get(base);
}

export function acceptsLoginRecoveryDocument(request) {
  const htmlRanges = request.headers.accept?.split(',').map((range) => range.split(';'))
    .filter(([mediaType]) => mediaType.trim().toLowerCase() === 'text/html') ?? [];
  return htmlRanges.length
    ? htmlRanges.some(([, ...parameters]) => !parameters.some((part) => /^q\s*=\s*0(?:\.0{0,3})?$/iu.test(part.trim())))
    : request.headers['sec-fetch-dest'] === 'document';
}

export function loginRetryMessage(language, seconds) {
  const { id } = loginRecoveryLocale(language);
  const [title, message] = translations[id].busy;
  return title + (id === 'zh' ? '。' : '. ') + message.replace('{seconds}', String(seconds));
}

function showLocalRetryTime(formatRetryTime) {
  const retry = document.querySelector('#login-retry-at time');
  const value = formatRetryTime(Date.parse(retry.dateTime), document.documentElement.lang);
  if (value) {
    retry.textContent = value;
    document.getElementById('login-retry-at').hidden = false;
  }
}

const highlightRetryTime = ('(' + showLocalRetryTime.toString() + ')(' + formatAccountRetryTime.toString() + ');').replace(/\r\n?/gu, '\n');
const retryScriptHash = createHash('sha256').update(highlightRetryTime).digest('base64');

function localRetryNotice(locale, seconds) {
  const deadline = accountRetryAt(seconds);
  if (deadline === undefined) return '';
  const [before, after] = accountRetryCopy(locale);
  return '<p id="login-retry-at" hidden>' + accountReturnAttribute(before) +
    '<bdi><time datetime="' + new Date(deadline).toISOString() + '"></time></bdi>' + accountReturnAttribute(after) + '</p>' +
    '<script>' + highlightRetryTime + '</script>';
}

export function loginRecoveryDocument({ locale, reason, seconds, retry, destination, back }) {
  const copy = translations[locale.id];
  const [title, message] = copy[reason];
  const details = seconds === undefined ? message : message.replace('{seconds}', String(seconds));
  const link = (href, label) => '<p><a href="' + accountReturnAttribute(href) + '">' + label + '</a></p>';
  return '<!doctype html><html lang="' + locale.tag + '" dir="' + locale.dir + '">' +
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + title + ' | FellowEra</title><main><h1>' + title + '</h1><p>' + details + '</p>' +
    (reason === 'busy' ? localRetryNotice(locale.id, seconds) : '') +
    (retry ? link(retry, copy.retry) : '') + link(destination, copy[back]) + '</main></html>';
}

export const loginRecoveryDocumentHeaders = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'X-Robots-Tag': 'noindex',
  Vary: 'Accept, Sec-Fetch-Dest',
};

export const loginRetryDocumentHeaders = {
  ...loginRecoveryDocumentHeaders,
  'Content-Security-Policy': loginRecoveryDocumentHeaders['Content-Security-Policy'] + "; script-src 'sha256-" + retryScriptHash + "'",
};
