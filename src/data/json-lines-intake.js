import { limits, parseJson } from './json.js';

export function countJsonLines(text) {
  if (typeof text !== 'string' || text.length > limits.editChars || !text.includes('\n')) return 0;
  let records = 0;
  for (const line of text.replace(/^\uFEFF/u, '').split('\n')) {
    if (/^[ \t\r]*$/u.test(line)) continue;
    if (line.startsWith('\uFEFF')) return 0;
    try { parseJson(line); }
    catch { return 0; }
    records += 1;
  }
  return records >= 2 ? records : 0;
}
