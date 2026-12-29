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

test('follows the first PowerPoint relationship after reordering, never an external or ambiguous target', async () => {
  for (const rel of ['http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    'http://purl.oclc.org/ooxml/officeDocument/relationships']) {
    const read = async (links, metadata = '') => inspectOffice(await file('reordered.pptx', {
      '[Content_Types].xml': '<Types/>',
      'ppt/presentation.xml': `<presentation xmlns:r="${rel}"><sldIdLst><sldId id="256" r:id="rId8"/>
        <sldId id="257" r:id="rId7"/></sldIdLst></presentation>`,
      'ppt/_rels/presentation.xml.rels': `<Relationships>
        <Relationship Id="rId7" Type="${rel}/slide" Target="slides/slide1.xml"/>
        ${links.map(link => `<Relationship Id="rId8" Type="${rel}/slide" ${link}/>`).join('')}</Relationships>`,
      'ppt/slides/slide1.xml': '<rPr lang="en-US"/>',
      'ppt/slides/slide2.xml': '<rPr lang="fr-FR"/>',
      'docProps/core.xml': `<props xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata}</props>`,
    }));
    const relative = 'Target="slides/slide2.xml"';
    for (const link of [relative, 'Target="/ppt/slides/slide2.xml"']) {
      assert.deepEqual(await read([link]), { ext: 'pptx', slides: 2, language: 'fr-FR' });
    }
    for (const links of [[], [relative, relative], [relative + ' TargetMode="External"'],
      ['Target="https://outside.invalid/ppt/slides/slide2.xml"'], ['Target="slides/missing.xml"']]) {
      assert.equal((await read(links)).language, undefined);
    }
    assert.equal((await read([relative], '<dc:language><![CDATA[de-AT]]></dc:language>')).language, 'de-AT');
  }
});

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function wordStory(kind, { type = 'default', enabled = true, used = true, external = false, strict = false,
  hidden = false, laterTitle = false } = {}) {
  const word = strict ? 'http://purl.oclc.org/ooxml/wordprocessingml/main' : wordNamespace;
  const rel = strict ? 'http://purl.oclc.org/ooxml/officeDocument/relationships' :
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const xml = (root, content) => `<w:${root} xmlns:w="${word}" xmlns:r="${rel}">${content}</w:${root}>`;
  const label = '<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Record</w:t></w:r></w:p>';
  const note = kind === 'footnote' || kind === 'endnote';
  const part = note ? kind + 's' : kind;
  const ref = note ? `<w:${kind}Reference w:id="${used ? 7 : 8}"/>` :
    `<w:${kind}Reference w:type="${type}" r:id="${used ? 'record' : 'other'}"/>`;
  const title = type === 'first' ? `<w:titlePg w:val="${enabled ? 1 : 0}"/>` : '';
  const even = type === 'even' ? `<w:evenAndOddHeaders w:val="${enabled ? 'on' : 'off'}"/>` : '';
  const section = xml('sectPr', (note ? '' : ref) + title);
  const body = laterTitle ? `<w:p><w:pPr>${section}</w:pPr></w:p><w:p/><w:sectPr><w:titlePg/></w:sectPr>` :
    `<w:p><w:r>${hidden ? '<w:rPr><w:vanish/></w:rPr>' : ''}${note ? ref : ''}</w:r></w:p>${section}`;
  return file('stories.docx', {
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': xml('document', `<w:body>${body}</w:body>`),
    'word/numbering.xml': xml('numbering', '<w:abstractNum w:abstractNumId="8"><w:lvl w:ilvl="0">' +
      '<w:start w:val="65536"/><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>' + listInstance(1)),
    'word/settings.xml': xml('settings', even),
    'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="record" Type="${rel}/${part}" Target="${strict ? '/word/' : ''}parts/record.xml"
        ${external ? 'TargetMode="External"' : ''}/>
      <Relationship Id="config" Type="${rel}/settings" Target="settings.xml"/></Relationships>`,
    'word/parts/record.xml': note ? xml(part, `<w:${kind} w:id="7">${label}</w:${kind}>
      <w:${kind} w:id="8"><w:p/></w:${kind}>`) : xml(kind === 'header' ? 'hdr' : 'ftr', label),
  });
}

test('checks active Word headers and footers without following unused or external relationships', async () => {
  for (const [kind, type] of [['header', 'default'], ['footer', 'default'], ['header', 'first'], ['footer', 'even']]) {
    const options = { type, strict: kind === 'footer' };
    await assert.rejects(officeFormat(await wordStory(kind, options)), { code: 'list-start' });
    const inactive = type === 'default' ? { used: false } : { enabled: false };
    assert.equal(await officeFormat(await wordStory(kind, { ...options, ...inactive })), 'docx');
  }
  assert.equal(await officeFormat(await wordStory('header', { external: true })), 'docx');
  assert.equal(await officeFormat(await wordStory('header', { type: 'first', enabled: false, laterTitle: true })), 'docx');
});

test('checks only the referenced footnotes and endnotes for overflowing Word list starts', async () => {
  for (const kind of ['footnote', 'endnote']) {
    await assert.rejects(officeFormat(await wordStory(kind)), { code: 'list-start' });
    assert.equal(await officeFormat(await wordStory(kind, { used: false })), 'docx');
    assert.equal(await officeFormat(await wordStory(kind, { external: true })), 'docx');
    assert.equal(await officeFormat(await wordStory(kind, { hidden: true })), 'docx');
  }
});

function numberedWord(paragraph, numbering, styles = '', uri = wordNamespace) {
  return file('numbered.docx', {
    '[Content_Types].xml': '<Types/>',
    'word/numbering.xml': `<w:numbering xmlns:w="${uri}">${numbering}</w:numbering>`,
    'word/styles.xml': `<w:styles xmlns:w="${uri}">${styles}</w:styles>`,
    'word/document.xml': `<w:document xmlns:w="${uri}"><w:body>
      <w:p><w:pPr>${paragraph}</w:pPr><w:r><w:t>First</w:t></w:r></w:p>
      <w:p><w:pPr>${paragraph}</w:pPr><w:r><w:t>Second</w:t></w:r></w:p>
    </w:body></w:document>`,
  });
}

const numberProperties = (id, level = 0) =>
  `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;
const listInstance = (id, overrides = '') =>
  `<w:num w:numId="${id}"><w:abstractNumId w:val="8"/>${overrides}</w:num>`;

test('stops an overflowing Word list start before conversion without blocking safe levels or unused overrides', async () => {
  const levels = `<w:abstractNum w:abstractNumId="8">
    <w:lvl w:ilvl="0"><w:start w:val="65535"/><w:numFmt w:val="decimal"/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="65536"/><w:numFmt w:val="decimal"/></w:lvl>
    <w:lvl w:ilvl="2"><w:start w:val="70000"/><w:numFmt w:val="bullet"/></w:lvl>
  </w:abstractNum>`;
  const numbering = levels + listInstance(1) +
    listInstance(2, '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="654321"/></w:lvlOverride>') +
    listInstance(3, '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="1"/></w:lvlOverride>') +
    listInstance(4, '<w:lvlOverride w:ilvl="0"><w:lvl w:ilvl="0"><w:start w:val="65536"/></w:lvl></w:lvlOverride>');
  for (const uri of [wordNamespace, 'http://purl.oclc.org/ooxml/wordprocessingml/main']) {
    for (const [id, level] of [[1, 1], [2, 0], [4, 0]]) {
      const input = await numberedWord(numberProperties(id, level), numbering, '', uri);
      await assert.rejects(inspectOffice(input), { code: 'list-start' }, `list ${id}, level ${level}`);
    }
    // The second item in a list starting at 65,535 can still print as 65,536.
    for (const [id, level] of [[1, 0], [1, 2], [2, 2], [3, 1]]) {
      assert.equal(await officeFormat(await numberedWord(numberProperties(id, level), numbering, '', uri)), 'docx');
    }
  }
});

test('resolves Word list starts through paragraph styles and direct numbering overrides', async () => {
  const numbering = `<w:abstractNum w:abstractNumId="8">
    <w:lvl w:ilvl="0"><w:start w:val="1"/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="100000"/><w:pStyle w:val="Base"/></w:lvl>
  </w:abstractNum>` + listInstance(9);
  const styles = `<w:style w:type="paragraph" w:styleId="Base">
    <w:pPr><w:numPr><w:numId w:val="9"/></w:numPr></w:pPr></w:style>
    <w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Base"/></w:style>`;
  const style = '<w:pStyle w:val="Derived"/>';
  await assert.rejects(inspectOffice(await numberedWord(style, numbering, styles)), { code: 'list-start' });
  for (const direct of [numberProperties(0), numberProperties(9, 0)]) {
    assert.equal(await officeFormat(await numberedWord(style + direct, numbering, styles)), 'docx');
  }
});

test('checks only the counters printed by a hierarchical Word label before requesting the converter', async t => {
  const isolated = Object.getOwnPropertyDescriptor(globalThis, 'crossOriginIsolated');
  Object.defineProperty(globalThis, 'crossOriginIsolated', { value: true, configurable: true });
  t.after(() => {
    if (isolated) Object.defineProperty(globalThis, 'crossOriginIsolated', isolated);
    else delete globalThis.crossOriginIsolated;
  });
  const outline = label => numberedWord(numberProperties(1, 1), `<w:abstractNum w:abstractNumId="8">
    <w:lvl w:ilvl="0"><w:start w:val="65536"/><w:lvlText w:val="%1."/></w:lvl>
    <w:lvl w:ilvl="1"><w:start w:val="2"/><w:lvlText w:val="${label}"/></w:lvl>
  </w:abstractNum>` + listInstance(1));
  await assert.rejects(convertOffice({
    file: await outline('%1.%2.'), signal: new AbortController().signal,
    confirmDownload: () => assert.fail('A wrong list number must be caught before downloading the converter'),
  }), { code: 'list-start' });
  assert.equal(await officeFormat(await outline('%2.')), 'docx');
  const fixed = '<w:abstractNum w:abstractNumId="8"><w:lvl w:ilvl="0"><w:start w:val="65536"/>' +
    '<w:lvlText w:val="Item"/></w:lvl></w:abstractNum>' + listInstance(1);
  assert.equal(await officeFormat(await numberedWord(numberProperties(1), fixed)), 'docx');
});

test('Word defaults take precedence over unused styles and malformed metadata', async () => {
  const word = {
    '[Content_Types].xml': '<Types/>',
    'word/document.xml': '<document/>',
    'word/styles.xml': '<styles><style><lang val="fr-FR"/></style><docDefaults><lang val="es-AR"/></docDefaults></styles>',
    'docProps/core.xml': '<props xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:language>not valid</dc:language>' +
      '<dc:language><![CDATA[zh_Hant_TW]]></dc:language><dc:language>de</dc:language></props>',
  };
  assert.equal((await inspectOffice(await file('notes.docx', word))).language, 'zh-Hant-TW');
  delete word['docProps/core.xml'];
  assert.equal((await inspectOffice(await file('notes.docx', word))).language, 'es-AR');
  word['word/styles.xml'] = '<styles><style><lang val="fr-FR"/></style></styles>';
  assert.equal((await inspectOffice(await file('notes.docx', word))).language, undefined);
});

test('OpenDocument uses the first styled body text and resolves inheritance without looping', async () => {
  const ns = 'urn:oasis:names:tc:opendocument:xmlns:';
  const parts = odf('text', {
    'content.xml': `<office:document-content xmlns:office="${ns}office:1.0" xmlns:text="${ns}text:1.0"
      xmlns:style="${ns}style:1.0" xmlns:fo="${ns}xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <style:style style:name="Loop" style:family="paragraph" style:parent-style-name="Loop"/>
        <style:style style:name="Other" style:family="paragraph"><style:text-properties fo:language="nl"/></style:style>
        <style:style style:name="Body" style:family="paragraph"><style:text-properties fo:language="fr" fo:country="CA"/></style:style>
        <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Body"/>
      </office:automatic-styles>
      <office:body><office:text><text:p text:style-name="Other"> </text:p><text:p text:style-name="Loop">Intro</text:p>
        <text:p text:style-name="Child">Bonjour</text:p><text:p text:style-name="Other">Hallo</text:p>
      </office:text></office:body></office:document-content>`,
  });
  assert.equal((await inspectOffice(await file('notes.odt', parts))).language, 'fr-CA');
});

test('language names and placeholders are not PDF language codes', () => {
  for (const label of ['English', 'French', 'unknown', 'default', 'none', 'und', 'zxx', 'mul']) {
    assert.equal(officeLanguage(label), undefined, label);
  }
  assert.equal(officeLanguage('fil_PH'), 'fil-PH');
  assert.equal(officeLanguage('sr-Latn-RS'), 'sr-Latn-RS');
});

test('review comments and deleted paragraphs cannot set the language of the visible text', async () => {
  const ns = 'urn:oasis:names:tc:opendocument:xmlns:';
  const hidden = '<text:p text:style-name="Note">Notiz</text:p>';
  for (const review of [`<office:annotation>${hidden}</office:annotation>`,
    `<text:tracked-changes><text:changed-region><text:deletion>${hidden}</text:deletion></text:changed-region></text:tracked-changes>`]) {
    const doc = odf('text', {
      'content.xml': `<office:document-content xmlns:office="${ns}office:1.0" xmlns:text="${ns}text:1.0"
        xmlns:style="${ns}style:1.0" xmlns:fo="${ns}xsl-fo-compatible:1.0">
        <office:automatic-styles>
          <style:style style:name="Note" style:family="paragraph"><style:text-properties fo:language="de"/></style:style>
          <style:style style:name="Body" style:family="paragraph"><style:text-properties fo:language="fr"/></style:style>
        </office:automatic-styles>
        <office:body><office:text>${review}<text:p text:style-name="Body">Bonjour</text:p></office:text></office:body>
      </office:document-content>`,
    });
    assert.equal((await inspectOffice(await file('review.odt', doc))).language, 'fr');
  }
});

test('checks the applied OpenDocument list level and explicit ordinal without blocking continuations or hidden styles', async () => {
  const ns = 'urn:oasis:names:tc:opendocument:xmlns:';
  const namespaces = `xmlns:o="${ns}office:1.0" xmlns:t="${ns}text:1.0" xmlns:s="${ns}style:1.0"`;
  const styles = `<t:list-style s:name="Steps">
    <t:list-level-style-number t:level="1" s:num-format="1" t:start-value="32767"/>
    <t:list-level-style-number t:level="2" s:num-format="1" t:start-value="32768"/>
    <t:list-level-style-bullet t:level="3" t:bullet-char="•"/>
  </t:list-style>`;
  const list = (body, name = 'Steps') => `<t:list t:style-name="${name}">${body}</t:list>`;
  const item = (start = '', child = '') =>
    `<t:list-item${start ? ' t:start-value="' + start + '"' : ''}><t:p>Record</t:p>${child}</t:list-item>`;
  const doc = (content, automatic) => file('local.odt', odf('text', {
    'styles.xml': `<o:document-styles ${namespaces}><o:styles>${automatic ? '' : styles}</o:styles></o:document-styles>`,
    'content.xml': `<o:document-content ${namespaces}>
      <o:automatic-styles>${automatic ? styles : ''}</o:automatic-styles>
      <o:body><o:text>${content}</o:text></o:body></o:document-content>`,
  }));
  for (const automatic of [true, false]) {
    const high = list(item('', '<t:list>' + item() + '</t:list>'));
    for (const content of [high, list(item('32768')), list(item() + item('654321'))]) {
      await assert.rejects(inspectOffice(await doc(content, automatic)), { code: 'odt-list-start' });
    }
    const reset = list(item('', list(item('9', list(item('70000'))) + item())));
    for (const content of [reset, list(item() + item()), '<t:p>654321. Literal</t:p>',
      '<o:annotation>' + high + '</o:annotation>', '<t:tracked-changes>' + high + '</t:tracked-changes>']) {
      assert.equal(await officeFormat(await doc(content, automatic)), 'odt');
    }
  }
});

test('ODT list continuation needs a previous counter in the right context', async () => {
  const ns = 'urn:oasis:names:tc:opendocument:xmlns:';
  const doc = content => file('continue.odt', odf('text', {
    'content.xml': `<o:document-content xmlns:o="${ns}office:1.0" xmlns:t="${ns}text:1.0" xmlns:s="${ns}style:1.0">
      <o:automatic-styles>
        <t:list-style s:name="High">
          <t:list-level-style-number t:level="1" s:num-format="1" t:start-value="654321"/>
          <t:list-level-style-number t:level="2" s:num-format="1" t:start-value="32768"/>
        </t:list-style>
        <t:list-style s:name="Low"><t:list-level-style-number t:level="1" s:num-format="1"/></t:list-style>
      </o:automatic-styles>
      <o:body><o:text>${content}</o:text></o:body></o:document-content>`,
  }));
  const item = (start, child = '') => `<t:list-item${start ? ' t:start-value="' + start + '"' : ''}>` +
    `<t:p>Step</t:p>${child}</t:list-item>`;
  const list = (body, attrs = '') => `<t:list t:style-name="High" ${attrs}>${body}</t:list>`;
  const first = list(item(7));
  const other = `<t:list t:style-name="Low" xml:id="other">${item(9)}</t:list>`;
  const resume = list(item(), 't:continue-numbering="true"');
  for (const body of [resume, other + resume, first + other + resume,
    first + list(item(), 't:continue-numbering="1"'), first + list(item(), 't:continue-list="missing"'),
    list(item(7, first) + item(null, resume)), `<o:annotation>${first}</o:annotation>` + resume]) {
    await assert.rejects(inspectOffice(await doc(body)), { code: 'odt-list-start' }, body);
  }
  for (const body of [first + resume, first + '<t:p>Interlude</t:p>' + resume,
    other + list(item(), 't:continue-list="other"'), list(item(7, first + resume)),
    `<t:list>${item(654321)}</t:list>`,
    list(item(32767), 't:continue-numbering="true"') + resume]) {
    assert.equal(await officeFormat(await doc(body)), 'odt', body);
  }
});

test('checks ODT numbered paragraphs across list IDs, restarts, nested levels and hidden text', async () => {
  const ns = 'urn:oasis:names:tc:opendocument:xmlns:';
  const doc = content => file('steps.odt', odf('text', {
    'content.xml': `<o:document-content xmlns:o="${ns}office:1.0" xmlns:t="${ns}text:1.0" xmlns:s="${ns}style:1.0">
      <o:automatic-styles><t:list-style s:name="Steps">
        <t:list-level-style-number t:level="1" s:num-format="1" t:start-value="654321"/>
        <t:list-level-style-number t:level="2" s:num-format="1" t:start-value="32768"/>
        <t:list-level-style-bullet t:level="3" t:bullet-char="•"/>
      </t:list-style></o:automatic-styles>
      <o:body><o:text>${content}</o:text></o:body></o:document-content>`,
  }));
  const step = (start, level = 1, id = 'Run', style = 'Steps') =>
    `<t:numbered-paragraph t:list-id="${id}" t:level="${level}"` +
    (style ? ` t:style-name="${style}"` : '') + (start ? ` t:start-value="${start}"` : '') +
    '><t:p>Step</t:p></t:numbered-paragraph>';
  const first = step(9);
  const nested = step(4, 2);
  for (const body of [step(32768), step(), first + step(32768), first + step(null, 1, 'New'),
    first + step(null, 2, 'Run', ''), first + nested + step() + step(null, 2)]) {
    await assert.rejects(inspectOffice(await doc(body)), { code: 'odt-list-start' });
  }
  for (const body of [step(32767) + step(), first + nested + step(null, 2) + step(), first + step(null, 1, 'Run', '') + step(),
    first + '<t:p>Another list follows</t:p>' + step(8, 1, 'Other') + step(),
    step(654321, 3), step(32768, 1, 'Run', ''), '<o:annotation>' + step() + '</o:annotation>',
    '<t:tracked-changes>' + step(32768) + '</t:tracked-changes>']) {
    assert.equal(await officeFormat(await doc(body)), 'odt');
  }
});
