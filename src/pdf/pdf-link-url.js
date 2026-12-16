import { webLink } from '../data/json.js';

const mailbox = /^[^\s@<>?/,;#:]+@[^\s@<>?/,;#:]+\.[^\s@<>?/,;#:]+$/u;
const telephone = /^\+?[0-9]{3,32}(?:;ext=[0-9]{1,10})?$/u;
const control = /[\u0000-\u001f\u007f]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/iu;

export function pdfLinkHref(value) {
  if (typeof value !== 'string') return undefined;
  const web = webLink(value);
  if (web) return web;
  if (value.length > 4096 || control.test(value)) return undefined;
  if (/^mailto:/iu.test(value) && mailbox.test(value.slice(7).split('?')[0]) && !/\s/u.test(value)) return value;
  if (/^tel:/iu.test(value) && telephone.test(value.slice(4))) return value;
  return undefined;
}

export function authoredLinkHref(kind, value) {
  const text = value.trim();
  if (!text || text.length > 2000 || control.test(text)) return undefined;
  if (kind === 'website') {
    const implicitHost = /^[\p{L}\p{N}.-]+\.[\p{L}\p{N}-]+(?::\d{1,5})?(?:[/?#]|$)/u.test(text);
    return webLink(implicitHost ? 'https://' + text : text);
  }
  if (kind === 'email' && mailbox.test(text)) return 'mailto:' + text;
  if (kind === 'phone') {
    const digits = text.replace(/[ ().-]/gu, '');
    if (telephone.test(digits)) return 'tel:' + digits;
  }
  return undefined;
}
