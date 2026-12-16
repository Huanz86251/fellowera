import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { localEngine } from '@embedpdf/engine';
import { create } from 'fontkit';
import { decodePDFRawStream, PDFDocument, PDFName } from 'pdf-lib';
import { compactPdfFont } from '../src/pdf/compact-font.js';
import { cjkLanguage } from '../src/pdf/font.js';
import { formValueDraft } from '../src/pdf/edit/form-values.js';

const assetUrls = registerHooks({
  resolve(specifier, context, next) {
    if (/(?:\?|&)url(?:&|$)/u.test(specifier)) return { url: 'data:text/javascript,export default undefined', shortCircuit: true };
    return next(specifier, context);
  },
});
const { createFormValueWriter } = await import('../src/pdf/edit/session.js');
assetUrls.deregister();

test('CJK fallback chooses the source locale and embeds compact, region-specific outlines', async () => {
  assert.equal(cjkLanguage('週五', 'ABCTEF+MSung-Light', 'ja'), 'zh-Hant');
  assert.equal(cjkLanguage('금요일', 'NotoSerifCJKkr-Regular', 'zh-TW'), 'ko');
  assert.equal(cjkLanguage('四半期', 'KozukaMincho-Regular'), 'ja');
  assert.equal(cjkLanguage('日本語の報告'), 'ja');
  assert.equal(cjkLanguage('季度報告：'), 'zh-Hant');
  assert.equal(cjkLanguage('季度报告：'), 'zh-Hans');
  const bytes = await readFile('public/engines/pdf-edit/NotoSansCJKsc-Regular.otf');
  for (const language of ['zh-Hant', 'zh-Hans']) {
    const subset = await compactPdfFont(bytes, '季度報告：2026', language);
    assert.ok(subset.length < 30000);
    const face = create(subset);
    const { minX, maxX } = face.glyphForCodePoint(0xff1a).bbox;
    assert.equal((minX + maxX) / 2, language === 'zh-Hant' ? 500 : 250);
    assert.equal(face.hasGlyphForCodePoint('漢'.codePointAt(0)), false);
  }
});

test('Japanese form text survives native save with mapped glyphs and under 30 KB overhead', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: { baseURI: 'https://local-font.test.invalid/' }, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  t.mock.method(globalThis, 'fetch', async (url) => new Response(await readFile('public' + url.pathname)));
  const pdf = await PDFDocument.create();
  pdf.getForm().createTextField('Japanese').addToPage(pdf.addPage(), { width: 400, height: 28 });
  const input = await pdf.save();
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  t.after(() => engine.destroy());
  const doc = await engine.open({ kind: 'bytes', bytes: input });
  try {
    const writer = createFormValueWriter(engine, new AbortController().signal);
    const value = '四半期報告：2026年の売上高';
    const { fields } = await doc.forms.list();
    await writer.setValues(doc, [formValueDraft(fields[0], value)]);
    const bytes = await doc.download({ mode: 'rewrite' });
    assert.ok(bytes.length - input.length < 30000, String(bytes.length));
    const saved = (await PDFDocument.load(bytes)).getForm().getTextField('Japanese');
    assert.equal(saved.getText(), value);
    const stream = saved.acroField.getWidgets()[0].dict.lookup(PDFName.of('AP')).lookup(PDFName.of('N'));
    const text = new TextDecoder().decode(decodePDFRawStream(stream).decode());
    assert.match(text, /<00[0-9A-F]{2}(?:00[0-9A-F]{2}){4,}> Tj/u);
  } finally { await doc.close(); }
});
