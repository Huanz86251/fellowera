import { decodeHTMLStrict } from 'entities/decode';

function labelEntity(full, token) {
  if (token[0] !== '#') return token === 'nbsp' ? ' ' : decodeHTMLStrict(full);
  const hex = token[1]?.toLowerCase() === 'x';
  const point = Number.parseInt(token.slice(hex ? 2 : 1), hex ? 16 : 10);
  return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : full;
}

export function plainLabelText(value, html, onMarkup, { preserveWhitespace = false } = {}) {
  let text = preserveWhitespace ? value ?? '' : value?.trim() ?? '';
  if (html && /[<&]/.test(text)) {
    const markup = /<(?!\/?(?:div|p|br)\b)[a-z/]/i.test(text);
    if (markup) onMarkup?.();
    text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/(<(div|p)\b[^<>]*>)<br\b[^<>]*>(<\/\2>)/gi, '$1$3')
      .replace(/<br\b[^>]*>|<\/(?:div|p|li|tr)>/gi, '\n')
      // A comparison such as "p < 0.05 and n > 30" is text, even next to an HTML tag.
      .replace(/<(?=\/?[a-z]|[!?])(?!div\b|p\b)[^>]*>/gi, '')
      .replace(/(^[ \t]*|[\r\n][ \t]*)?(?:<(?:div|p)\b[^<>]*>)+/gi, (_, boundary, offset) => boundary ?? (offset === 0 ? '' : '\n'))
      .replace(/&(#(?:x[\da-f]+|\d+)|[a-z][a-z0-9]*);/gi, labelEntity);
    if (!preserveWhitespace) text = text.trim();
  }
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
}
