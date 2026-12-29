import { caseFold } from '../shared/case-offset.js';

// PDF comments can contain CR, CRLF or tabs. Match the visible phrase
// without rewriting the original text or joining separate comments.
export function reviewSearchText(value, locale) {
  return caseFold(String(value ?? '').normalize('NFKC').toLocaleLowerCase(locale)).replace(/\s+/gu, ' ').trim();
}
