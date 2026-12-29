import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { PDFDocument, PDFName } from 'pdf-lib';
import { inspectOffice, officeLanguage } from '../src/app/office/office-input.js';
import { convertOffice, officeFormat } from '../src/app/office/convert-office.js';
import { finalizeOfficePdf } from '../src/app/office/slide-tags.js';

async function file(name, parts) {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const [path, value] of Object.entries(parts)) await writer.add(path, new TextReader(value));
  return new File([await writer.close()], name);
}

function odf(kind, overrides = {}) {
  const mime = 'application/vnd.oasis.opendocument.' + kind;
  return {
    mimetype: mime,
    'META-INF/manifest.xml': '<manifest xmlns="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0">' +
      '<file-entry full-path="/" media-type="' + mime + '"/></manifest>',
    'content.xml': '<document-content xmlns="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><body><' +
      kind + '/></body></document-content>',
    ...overrides,
  };
}

test('accepts matching OpenDocument formats and rejects conflicting, encrypted and active inputs', async () => {
  for (const [ext, kind] of [['odt', 'text'], ['ods', 'spreadsheet'], ['odp', 'presentation']]) {
    assert.equal(await officeFormat(await file('demo.' + ext.toUpperCase(), odf(kind))), ext);
  }
  const doc = odf('text');
  for (const extra of [
    { mimetype: odf('presentation').mimetype },
    { 'Basic/Modules/script.xml': '<module/>' },
    { 'content.xml': odf('spreadsheet')['content.xml'] },
    { 'content.xml': doc['content.xml'].replace('<body>', '<script/><body>') },
    { 'styles.xml': '<styles><event-listener/></styles>' },
    { 'content.xml': '<!DOCTYPE text>' + doc['content.xml'] },
  ]) {
    await assert.rejects(officeFormat(await file('test.odt', { ...doc, ...extra })), { code: 'unsupported' });
  }
  const cipher = odf('text', { 'META-INF/manifest.xml': '<manifest><encryption-data/></manifest>' });
  await assert.rejects(officeFormat(await file('test.odt', cipher)), { code: 'protected' });
});

test('reads rich text, rejects embedded objects and distinguishes legacy Office formats', async () => {
  const rtf = source => new File([source], 'hello.RTF');
  const info = await inspectOffice(rtf(String.raw`{\rtf1\ansi\deflang1033 Terms: DDE, OLE.\par}`));
  assert.equal(info.ext, 'rtf');
  assert.equal(info.language, 'en-US');
  await assert.rejects(officeFormat(rtf('Plain text')), { code: 'format' });
  await assert.rejects(officeFormat(rtf(String.raw`{\rtf1 {\object {\objdata 0101}}}`)), { code: 'unsupported' });
  await assert.rejects(officeFormat(rtf(String.raw`{\rtf1 {\fldinst INCLUDEPICTURE "picture.jpg"}}`)), { code: 'unsupported' });
  for (const suffix of ['doc', 'XLS', 'ppt']) {
    await assert.rejects(officeFormat(new File(['old'], 'demo.' + suffix)), { code: 'legacy' });
  }
});

test('prefers declared language to style defaults, and saves a valid PDF language tag', async () => {
  const word = {
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': '<document/>',
    'word/styles.xml': '<styles><docDefaults><lang val="en-US"/></docDefaults></styles>',
  };
  assert.equal((await inspectOffice(await file('doc.docx', word))).language, 'en-US');
  word['docProps/core.xml'] = '<props xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:language>fr_CA</dc:language></props>';
  const { language } = await inspectOffice(await file('doc.docx', word));
  assert.equal(language, 'fr-CA');
  assert.equal(officeLanguage('zxx'), undefined);
  assert.equal(officeLanguage('not a language'), undefined);
  assert.equal(officeLanguage('zh-hant'), 'zh-Hant');
  const pdf = await PDFDocument.create();
  pdf.setLanguage('zxx');
  pdf.addPage();
  const fixed = await finalizeOfficePdf(await pdf.save(), undefined, { language });
  const result = await PDFDocument.load(fixed);
  assert.equal(result.catalog.lookup(PDFName.of('Lang')).decodeText(), language);
  assert.equal(await finalizeOfficePdf(fixed, undefined, { language }), fixed);
});

test('validates slide ranges before confirmation, and cancelling confirmation skips the download', async t => {
  const isolated = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: true });
  t.after(() => {
    if (isolated) Object.defineProperty(globalThis, 'crossOriginIsolated', isolated);
    else delete globalThis.crossOriginIsolated;
  });
  t.mock.method(globalThis, 'fetch', () => assert.fail('No download should start'));
  const deck = await file('Slides.PPTX', {
    '[Content_Types].xml': '<Types/>',
    'ppt/presentation.xml': '<sldIdLst><sldId/><sldId/><sldId/></sldIdLst>',
  });
  const odp = await file('Slides.odp', odf('presentation', {
    'content.xml': '<presentation xmlns="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
      'xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"><d:page/><d:page/><d:page/></presentation>',
  }));
  for (const document of [deck, odp]) {
    const abort = new AbortController();
    let confirmations = 0;
    const run = pageRange => convertOffice({
      file: document, pageRange, signal: abort.signal,
      confirmDownload() { confirmations++; abort.abort(); },
    });
    for (const invalid of ['0', '2-1', 'A', '4', '1-4', '1,2,', '2 3']) await assert.rejects(run(invalid), { code: 'range' });
    assert.equal(confirmations, 0);
    await assert.rejects(run('1, 2-3'), { name: 'AbortError' });
    assert.equal(confirmations, 1);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('counts only the main presentation slide list across PowerPoint namespaces', async () => {
  for (const uri of ['http://schemas.openxmlformats.org/presentationml/2006/main', 'http://purl.oclc.org/ooxml/presentationml/main']) {
    const fileWithSections = await file('Sections.pptx', {
      '[Content_Types].xml': '<Types/>',
      'ppt/presentation.xml': `<deck:presentation xmlns:deck="${uri}" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
        <deck:sldIdLst><deck:sldId id="256"/><deck:sldId id="257"/></deck:sldIdLst>
        <deck:extLst><deck:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}">
          <p14:sectionLst><p14:section name="Review"><p14:sldIdLst>
            <p14:sldId id="256"/><p14:sldId id="257"/>
          </p14:sldIdLst></p14:section></p14:sectionLst>
        </deck:ext></deck:extLst>
      </deck:presentation>`,
    });
    assert.equal((await inspectOffice(fileWithSections)).slides, 2);
  }
});
