// Reopen the exported pages with Poppler. A translated heading alone cannot
// prove that a reader can search the discussion, status and original text.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { webCopyWithMessages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { defaultReviewDiscussion, reviewSummaryCopy } from '../../src/pdf/review-copy-labels.js';
import { makeReviewCopy } from '../../src/pdf/review-copy.js';
import { createTranslator } from '../../src/shared/translator.js';
import { reviewHandoffPdf } from '../../tests/pdf-review-copy-fixture.mjs';

const base = 'https://fixture.invalid/';
const fonts = new Map();
for (const file of ['NotoSans-Regular.ttf', 'NotoSansCJKsc-Regular.otf']) {
  const path = 'engines/pdf-edit/' + file;
  fonts.set(base + path, await readFile('public/' + path));
}
globalThis.fetch = async (url) => {
  const font = fonts.get(String(url));
  assert.ok(font, 'Only bundled fonts are available');
  return new Response(font);
};

const cases = [
  [await reviewHandoffPdf(), 'Checked the label and kept the link.'],
  [await reviewHandoffPdf({ unicode: true }), '核对完成，保留链接。'],
];
let checked = 0;
let localized = 0;
for (const { id, tag, base: language } of webLocales) {
  const { messages } = id === 'en' || id === 'zh' ? {} :
    await webCopyWithMessages(id, JSON.parse(await readFile('src/app/locales/' + id + '.json', 'utf8')));
  const t = createTranslator({ locale: tag, messages, inlineChinese: language === 'zh' });
  const copy = reviewSummaryCopy(t, tag);
  const expected = copy ?? defaultReviewDiscussion(language);
  const title = copy?.title ?? (language === 'zh' ? '审阅摘要' : 'Review summary');
  const translated = title !== 'Review summary';
  if (translated || id === 'en') localized++;
  if (translated) {
    assert.notEqual(expected.reply, 'Reply', id);
    assert.notEqual(expected.states.completed, 'Resolved', id);
  }
  for (const [source, reply] of cases) {
    const { bytes } = await makeReviewCopy(source, {
      selected: [], allDiscussions: true, language, summaryCopy: copy,
    }, { base });
    const text = execFileSync('pdftotext', ['-f', '4', '-layout', '-enc', 'UTF-8', '-', '-'],
      { input: bytes, encoding: 'utf8', timeout: 15000 }).normalize('NFC').replace(/\s+/gu, ' ');
    for (const value of [title, expected.comment + ' · Morgan', expected.reply + ' · Lin', expected.states.completed,
      'Check layout before approval.', reply]) {
      assert.ok(text.includes(value.normalize('NFC')), id + ' summary is missing ' + value);
    }
    checked++;
  }
}
assert.ok(localized >= 22 && checked >= 60, 'Review language coverage decreased');
console.log(`Poppler checked ${checked} review summaries across ${webLocales.length} locale settings, including ${localized} native reports.`);
