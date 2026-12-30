import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webLocales } from '../src/app/web-locales.js';
import { defaultOcrLanguage, ocrLanguageNames, ocrLanguages, ocrModelCodes, ocrSelection } from '../src/pdf/ocr-languages.js';
import { removeRecognizedCjkSpacing } from '../src/pdf/ocr.js';

test('offers a language model for every interface and keeps recognition on the selected models', () => {
  for (const { tag } of webLocales) {
    const language = defaultOcrLanguage(tag);
    if (tag !== 'en') assert.notEqual(language, 'eng', tag);
    assert.ok(ocrLanguages.includes(language));
    const names = ocrLanguageNames((zh, en) => en, tag);
    for (const code of ocrLanguages) assert.ok(names[code]);
  }
  assert.equal(defaultOcrLanguage('zh-TW'), 'chi_tra+eng');
  assert.equal(defaultOcrLanguage('zh-Hant'), 'chi_tra+eng');
  assert.equal(defaultOcrLanguage('iw-IL'), 'heb');
  assert.equal(defaultOcrLanguage('in-ID'), 'ind');
  assert.equal(defaultOcrLanguage('tl-PH'), 'fil');
  assert.equal(defaultOcrLanguage('km-KH'), 'khm');
  assert.equal(defaultOcrLanguage('internal'), 'eng');
  assert.equal(defaultOcrLanguage('ja'), 'jpn');
  assert.equal(defaultOcrLanguage('ar'), 'ara');
  assert.equal(defaultOcrLanguage('hi'), 'hin');
  assert.ok(ocrModelCodes.includes('jpn_vert'));
  assert.deepEqual(ocrSelection('jpn+eng'), ['jpn', 'eng']);
  assert.deepEqual(ocrSelection('fra+fra'), ['fra']);
  assert.deepEqual(ocrSelection('eng+../invalid'), ['eng']);
  assert.deepEqual(ocrSelection('chi_sim+fra+hin'), ['eng']);
  assert.equal(removeRecognizedCjkSpacing('日 本 語 の 書 類 です A 01'), '日本語の書類です A 01');
});
