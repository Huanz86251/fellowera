import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import germanCopy from '../src/app/locales/de.json' with { type: 'json' };
import { baseToolCopy, embeddedImageSearchTerms, formResetSearchTerms, organizePageSearchTerms, pdfActionSearchTerms, searchPublicToolPages, signatureVerificationSearchTerms, validateToolCopy } from '../src/app/tool-copy.js';
import { toolPages } from '../src/app/tool-pages.js';
import { webLocales } from '../src/app/web-locales.js';
import { bookletTitle, editorToolPermissions, encryptedPdfToolRequirements, findPdfTools, findWebAddressesTitle, pdfLinkEditTitle, pdfToolDetails, pdfToolRestriction,
  printedWebAddressQueries, readerEditorTools, splitByBookmarksLabel } from '../src/pdf/tool-catalog.js';

const tools = ['signature', 'certificate-sign', 'verify-signatures', 'find-text', 'organize-pages', 'replace-pages', 'page-labels', 'running-labels', 'batch-numbering', 'extract-pages', 'split-pages', 'word-export', 'table-extract', 'image-export', 'searchable', 'straighten', 'recognize-page', 'compress', 'image', 'photo-correct', 'form-data', 'form-responses', 'batch-fill', 'review-exchange', 'attachments', 'links', 'contents-pages', 'heading-bookmarks', 'printed-bookmarks']
  .concat('bookmark-transfer', 'spread-split', 'page-size', 'page-crop', 'blank-pages', 'duplicate-pages', 'watermark', 'marks', 'page-tables', 'existing-table', 'replace', 'batch-replace', 'design', 'protection', 'redaction').map((id) => ({ id }));
const first = (input) => findPdfTools(tools, input)[0]?.id;

test('each public PDF title finds its reader action in the same language, including JPG and PNG', () => {
  const pages = Object.entries(toolPages).filter(([, page]) => page.action && ['pdf', 'form-responses'].includes(page.input));
  const aliases = { 'image-export-jpg': 'image-export', 'privacy-metadata': 'privacy', 'attachment-add': 'attachments' };
  const actions = [...new Set([...readerEditorTools, ...tools.map(tool => tool.id), 'photo-pdf', 'merge-pdf',
    ...pages.map(([, { action }]) => aliases[action] ?? action)])].map(id => ({ id }));
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const terms = pdfActionSearchTerms(copy, id);
    for (const [slug, { action }] of [...pages, ['jpg-to-pdf', { action: 'photo-pdf' }], ['merge-pdf', { action: 'merge-pdf' }]]) {
      const title = copy.tools[slug][0];
      const [match] = findPdfTools(actions, title, undefined, t, terms);
      assert.equal(match?.id, aliases[action] ?? action, id + ' ' + slug + ' ' + title);
      if (slug === 'pdf-to-jpg' || slug === 'pdf-to-png') assert.equal(match.initialFormat === 'jpg', slug === 'pdf-to-jpg');
    }
  }
});

test('finds straight lines and arrows by their localized names under the same permissions as shapes', () => {
  const actions = readerEditorTools.map((id) => ({ id }));
  for (const [id, zh, en, phrase] of [
    ['draw-line', '直线', 'Line', 'Draw a line'],
    ['draw-arrow', '箭头', 'Arrow', 'Draw an arrow'],
  ]) {
    for (const { id: locale, base } of webLocales) {
      const messages = locale === base ? {} : JSON.parse(readFileSync(new URL('../src/app/locales/' + locale + '.json', import.meta.url))).messages;
      const t = (chinese, english) => messages[english] ?? (base === 'zh' ? chinese : english);
      assert.equal(findPdfTools(actions, t(zh, en), 'review', t)[0]?.id, id, locale + ' ' + en);
    }
    for (const term of [zh, '画' + zh, en, phrase]) assert.equal(findPdfTools(actions, term)[0]?.id, id, term);
    for (const annotateAllowed of [true, false]) {
      for (const signed of [undefined, { editableFields: [], review: false }, { editableFields: [], review: true }]) {
        const allowed = editorToolPermissions({ annotateAllowed }, signed);
        assert.equal(allowed[id], allowed.shape);
      }
    }
  }
});

test('finds Add blank page by its localized label without taking over blank detection or importing PDFs', () => {
  const id = 'add-blank-page';
  const existing = ['blank-pages', 'delete-pages', 'insert-pages', 'organize-pages'].map((id) => ({ id }));
  const actions = [...existing, { id }];
  assert.ok(readerEditorTools.includes(id));
  assert.equal(editorToolPermissions({ assembleAllowed: true, extractAllowed: false })[id], true);
  assert.equal(editorToolPermissions({ assembleAllowed: false })[id], false);
  assert.equal(editorToolPermissions({ assembleAllowed: true }, { editableFields: [] })[id], false);
  for (const { id: locale, base } of webLocales) {
    const copy = locale === base ? baseToolCopy(locale) : validateToolCopy(locale, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (locale === 'zh' ? zh : en);
    const label = t('加入空白页', 'Add blank page');
    assert.equal(findPdfTools(actions, label, undefined, t)[0]?.id, id, locale);
    assert.equal(findPdfTools(actions, label, 'organize', t)[0]?.id, id, locale);
    assert.deepEqual(findPdfTools(actions, label, 'export', t), [], locale);
    for (const phrase of ['', 'remove blank pages', 'insert pages from PDF', '查找空白页', '复制页面']) {
      assert.deepEqual(findPdfTools(actions, phrase, undefined, t), findPdfTools(existing, phrase, undefined, t), locale);
    }
  }
  for (const term of ['插入空白页', '添加空白页', '新增空白頁', 'Insert a blank page', 'Add blank pages']) {
    assert.equal(findPdfTools(actions, term)[0]?.id, id, term);
  }
});

test('finds the current text, a replacement and the full PDF without confusing more specific edits and exports', () => {
  const actions = ['text', 'batch-replace', 'replace-pages', 'replace', 'image-export', 'word-export', 'extract-pages',
    'review-exchange', 'save-local-file', 'find-text', 'download'].map((id) => ({ id }));
  for (const [id, terms] of [
    ['find-text', ['查找原文', '查找正文', '搜索 PDF 文字', '我想查找原文', '查找关键词', '搜索原文', 'Ctrl+G', 'find text in PDF']],
    ['replace', ['改文字', '编辑文字', '改 PDF 文字', '我想修改一段文字', '替换原文', 'edit text']],
    ['download', ['导出 PDF', '导出PDF', '保存 PDF', '保存ＰＤＦ', '匯出 PDF', 'export PDF']],
    ['text', ['添加文字', '加文字']], ['batch-replace', ['查找和替换', '查找原文并替换', 'replace all']],
    ['replace-pages', ['替换页面']], ['save-local-file', ['保存到文件']], ['extract-pages', ['导出 PDF 页面']],
    ['review-exchange', ['导出 PDF 批注']], ['image-export', ['导出 PDF 图片']], ['word-export', ['导出 PDF 为 Word']],
  ]) {
    for (const term of terms) assert.equal(findPdfTools(actions, term)[0]?.id, id, term);
  }
  const locked = [{ id: 'replace', disabled: pdfToolRestriction }];
  assert.equal(findPdfTools(locked, '改文字')[0]?.disabled, pdfToolRestriction);
  assert.deepEqual(findPdfTools(actions, '改文字', 'organize'), []);
  assert.deepEqual(findPdfTools(actions, '查找原文', 'edit'), []);
});

test('recognizes familiar text and save phrases alongside localized PDF action titles', () => {
  const actions = ['text', 'signature', 'find-text', 'replace', 'highlight-text', 'download'].map((id) => ({ id }));
  for (const { id, base } of webLocales) {
    const messages = ['zh', 'en'].includes(id) ? {} : JSON.parse(readFileSync(new URL('../src/app/locales/' + id + '.json', import.meta.url))).messages;
    const t = (zh, en) => messages[en] ?? (base === 'zh' ? zh : en);
    for (const [action, term] of [
      ['find-text', t('查找 PDF 正文', 'Find text in PDF')], ['find-text', t('搜索 PDF 文字', 'Find PDF text')],
      ['replace', t('编辑文字', 'Edit text')], ['replace', t('编辑 PDF 文字', 'Edit PDF text')],
      ['download', t('下载这个 PDF', 'Download this PDF')],
    ]) assert.equal(findPdfTools(actions, term, undefined, t)[0]?.id, action, id + ' ' + term);
  }
  for (const [find, replace, save] of [
    ['本文を検索', '文字を変更', 'PDF を保存'], ['Text suchen', 'Text ändern', 'PDF speichern'],
    ['بحث عن نص', 'تعديل النص', 'حفظ PDF'],
  ]) {
    assert.equal(findPdfTools(actions, find)[0]?.id, 'find-text');
    assert.equal(findPdfTools(actions, replace)[0]?.id, 'replace');
    assert.equal(findPdfTools(actions, save)[0]?.id, 'download');
  }
});

test('offers native text navigation in the editor without requiring permission to change text', () => {
  for (const term of ['ctrl f', 'cmd f', 'ctrl k', '搜索正文']) assert.equal(first(term), 'find-text');
  assert.equal(editorToolPermissions({ editAllowed: false })['find-text'], true);
  assert.equal(editorToolPermissions({ editAllowed: false }, { editableFields: [] })['find-text'], true);
});

test('finds everyday English, French and Brazilian Portuguese two-PDF comparisons', () => {
  const guide = 'compare-pdf';
  const action = 'compare';
  const actions = [{ id: action }, ...tools];
  const markets = {
    en: ['compare two PDFs side by side', 'find differences between two PDFs'],
    fr: ['comparer deux PDF côte à côte', 'détecter les différences entre deux PDF'],
    'pt-br': ['comparar dois PDFs lado a lado', 'ver diferenças entre dois PDFs'],
  };
  assert.equal(toolPages[guide].input, 'pdf');
  assert.equal(toolPages[guide].action, action);

  for (const [id, queries] of Object.entries(markets)) {
    const copy = id === 'en' ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (_, en) => copy.messages[en] ?? en;
    const current = copy.searchTerms[guide];
    const previous = current.filter((query) => !queries.includes(query));
    const baseline = { ...copy, searchTerms: { ...copy.searchTerms, [guide]: previous } };
    assert.deepEqual(current.filter((query) => queries.includes(query)), queries);
    assert.equal(previous.length, id === 'en' ? 3 : 2);
    for (const query of queries) {
      // The shorter English synonym already resolves both phrases on the public page.
      assert.deepEqual(searchPublicToolPages(query, baseline).results.map(result => result.id), id === 'en' ? [guide] : [], id);
      assert.deepEqual(searchPublicToolPages(query, copy).results.map(({ id }) => id), [guide], id);
      assert.deepEqual(findPdfTools(actions, query, undefined, t, { [action]: previous }), [], id);
      assert.deepEqual(findPdfTools(actions, query, undefined, t, { [action]: current }).map(({ id }) => id), [action], id);
    }
    for (const query of ['', ...previous, ...['edit-pdf-text', 'batch-replace-pdf-text', 'ocr-pdf', 'search-pdf', 'json-diff', 'pdf-to-word']
      .map((task) => copy.tools[task][0])]) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, baseline), query);
      assert.deepEqual(findPdfTools(actions, query, undefined, t, { [action]: current }),
        findPdfTools(actions, query, undefined, t, { [action]: previous }), query);
    }
  }
});

test('finds the existing link panel by its address action and routes local PDF queries to the editor guide', () => {
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(base) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const action = t(...findWebAddressesTitle);
    const guide = copy.tools['pdf-editor'].at(-1);
    assert.ok(guide.includes(action) && guide.includes(t(...pdfLinkEditTitle)), id);
    assert.equal(findPdfTools(tools, action, undefined, t)[0]?.id, 'links', id);
    assert.equal(findPdfTools(tools, 'hyperlink', undefined, t)[0]?.id, 'links', id);

    if (id !== base) assert.ok(printedWebAddressQueries[1] in copy.messages, id);
    const phrases = t(...printedWebAddressQueries).split('|');
    assert.equal(phrases.length, 2, id);
    for (const phrase of phrases) {
      assert.ok(copy.searchTerms['pdf-editor'].includes(phrase), id);
      assert.equal(findPdfTools(tools, phrase, undefined, t)[0]?.id, 'links', phrase);
      assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, 'pdf-editor', phrase);
    }
    for (const english of printedWebAddressQueries[1].split('|')) {
      assert.equal(findPdfTools(tools, english, undefined, t)[0]?.id, 'links', id);
    }
  }
  assert.equal(first('Share a PDF as a web link'), undefined);
  assert.equal(first('Convert a website into PDF'), undefined);
  const disabled = ['该文件禁止编辑。', 'This PDF restricts editing.'];
  const [locked] = findPdfTools([{ id: 'links', disabled }], 'Find web addresses');
  assert.equal(locked.disabled, disabled);
});

test('finds an editable Word download without routing to PDF editing or scan OCR', () => {
  const guide = 'pdf-to-word';
  const action = 'word-export';
  const available = ['edit', 'replace', 'searchable', action, 'table-extract', 'export-text'].map((id) => ({ id }));
  const markets = {
    ja: "PDFを編集できるWord文書に変換",
    'zh-hant': "將 PDF 轉成可編輯的 Word 文件",
  };
  assert.equal(toolPages[guide].input, 'pdf');
  assert.equal(toolPages[guide].action, action);
  assert.equal(editorToolPermissions({ extractAllowed: false })[action], false);

  for (const [id, query] of Object.entries(markets)) {
    const copy = validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? en;
    const exact = { [action]: copy.searchTerms[guide], searchable: copy.searchTerms['ocr-pdf'] };
    assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
    assert.equal(findPdfTools(available, query, undefined, t, exact)[0]?.id, action, query);
    const locked = findPdfTools([{ id: action, disabled: pdfToolRestriction }], query, undefined, t, exact);
    assert.equal(locked[0]?.disabled, pdfToolRestriction);
  }
});

test('finds localized PDF page table export separately from form data', () => {
  const guide = 'pdf-to-excel';
  const action = 'table-extract';
  const available = ['word-export', action, 'form-responses', 'batch-fill', 'form-data', 'searchable', 'existing-table']
    .map((id) => ({ id }));
  const queries = {
    de: "Tabellen aus PDF nach Excel exportieren",
    fr: "extraire les tableaux d’un PDF vers Excel",
    'pt-br': "extrair tabelas de PDF para Excel",
    'zh-hant': "將 PDF 表格匯出為 Excel",
  };
  assert.equal(toolPages[guide].input, 'pdf');
  assert.equal(toolPages[guide].action, action);
  assert.equal(editorToolPermissions({ extractAllowed: false })[action], false);

  for (const [locale, query] of Object.entries(queries)) {
    const copy = validateToolCopy(locale, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? en;
    assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
    const exact = {
      [action]: copy.searchTerms[guide],
      'form-responses': copy.searchTerms['pdf-form-responses-to-excel'],
      'batch-fill': copy.searchTerms['fill-pdf-from-spreadsheet'],
    };
    assert.equal(findPdfTools(available, query, undefined, t, exact)[0]?.id, action, query);
    const locked = findPdfTools([{ id: action, disabled: pdfToolRestriction }], query, undefined, t, exact);
    assert.equal(locked[0]?.disabled, pdfToolRestriction);
  }
});

test('opens localized form response collection and spreadsheet batch fill as distinct actions', () => {
  const guides = { 'form-responses': 'pdf-form-responses-to-excel', 'batch-fill': 'fill-pdf-from-spreadsheet' };
  const available = ['form-responses', 'form-data', 'table-extract', 'batch-fill', 'forms', 'fixed-form'].map((id) => ({ id }));
  for (const [action, guide] of Object.entries(guides)) assert.equal(toolPages[guide].action, action);
  assert.equal(editorToolPermissions({ extractAllowed: false })['form-responses'], false);
  assert.equal(editorToolPermissions({ fillAllowed: false })['batch-fill'], false);

  let batchFillTerms = 0;
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(base) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const responses = copy.searchTerms[guides['form-responses']];
    const batchFill = copy.searchTerms[guides['batch-fill']];
    assert.equal(responses.length, 2, id);
    assert.ok(batchFill.length >= 2, id);
    batchFillTerms += batchFill.length;
    const exact = { 'form-responses': responses, 'batch-fill': batchFill };

    for (const [action, terms] of Object.entries(exact)) {
      for (const query of terms) {
        assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guides[action], query);
        assert.equal(findPdfTools(available, query, undefined, t, exact)[0]?.id, action, query);
        assert.equal(findPdfTools([{ id: action, disabled: pdfToolRestriction }], query, undefined, t, exact)[0]?.disabled,
          pdfToolRestriction, query);
      }
    }
    for (const control of ['', 'PDF to Excel', 'PDF en Excel', 'import XFDF into PDF', 'export JSON form data',
      copy.tools['fill-pdf-from-spreadsheet'][0], copy.tools['flatten-pdf-form-fields'][0]]) {
      assert.deepEqual(findPdfTools(available, control, undefined, t, exact), findPdfTools(available, control, undefined, t), control);
    }
  }
  assert.equal(batchFillTerms, 68);
});

test('finds French and Japanese form reset through the filling guide and the existing restore action', () => {
  const controls = {
    fr: ['remplir un formulaire PDF', 'aplatir les champs du formulaire PDF', 'effacer le formulaire PDF',
      'ajouter un bouton de réinitialisation à un PDF'],
    ja: ['PDF フォームにオンラインで入力', 'PDFフォームを空欄にする', 'PDFフォームの入力欄を削除', 'PDFをリセット'],
  };
  const action = 'form-reset';
  const actions = [...tools, ...['forms', action, 'fixed-form'].map((id) => ({ id }))];
  assert.equal(toolPages['fill-pdf'].action, 'forms');
  assert.ok(readerEditorTools.includes(action));
  assert.equal(editorToolPermissions({ fillAllowed: false })[action], false);

  for (const [locale, neighbors] of Object.entries(controls)) {
    const copy = validateToolCopy(locale, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')));
    const t = (_zh, en) => copy.messages[en] ?? en;
    const terms = formResetSearchTerms(copy);
    const exact = { [action]: terms };
    const guide = copy.tools['fill-pdf'][2];
    assert.equal(terms.length, locale === 'fr' ? 3 : 2);
    assert.ok(guide.includes(t('', 'Restore defaults')) && guide.includes(t('', 'Apply reset')));
    for (const term of terms) {
      assert.equal(searchPublicToolPages(term, copy).results[0]?.id, 'fill-pdf', term);
      assert.equal(findPdfTools(actions, term, undefined, t, exact)[0]?.id, action, term);
    }
    for (const control of ['', ...neighbors, ...terms.map((term) => term + ' extra words')]) {
      assert.deepEqual(findPdfTools(actions, control, undefined, t, exact), findPdfTools(actions, control, undefined, t), control);
    }
    const [restricted] = findPdfTools([{ id: action, disabled: pdfToolRestriction }], terms[0], undefined, t, exact);
    assert.equal(restricted.disabled, pdfToolRestriction);
  }
  assert.deepEqual(formResetSearchTerms(baseToolCopy('en')), []);
});

test('finds form reset with localized search phrases in every translated locale', () => {
  const action = 'form-reset';
  const actions = [...tools, { id: 'forms' }, { id: action }];
  for (const { id, base } of webLocales) {
    if (id === base) continue;
    const copy = validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (_zh, en) => copy.messages[en] ?? en;
    const terms = formResetSearchTerms(copy);
    assert.ok(terms.length >= 2, id);
    const guide = copy.tools['fill-pdf'][2];
    assert.ok(guide.includes(t('', 'Restore defaults')) && guide.includes(t('', 'Apply reset')), id);
    for (const term of terms) {
      assert.equal(searchPublicToolPages(term, copy).results[0]?.id, 'fill-pdf', `${id}: ${term}`);
      assert.equal(findPdfTools(actions, term, undefined, t, { [action]: terms })[0]?.id, action, `${id}: ${term}`);
    }
  }
});

test('keeps the three signature workflows discoverable by common Spanish names and localized dialog labels', () => {
  const actions = ['certificate-sign', 'verify-signatures', 'signature', 'image', 'text'].map((id) => ({ id }));
  for (const { id, base } of webLocales) {
    const messages = ['zh', 'en'].includes(id) ? {} : JSON.parse(readFileSync(new URL('../src/app/locales/' + id + '.json', import.meta.url))).messages;
    const t = (zh, en) => messages[en] ?? (base === 'zh' ? zh : en);
    for (const query of [t('签名', 'Sign the PDF'), t('放置签名', 'Place signature'), t('手写签名', 'Handwritten signature'),
      t('文字签名', 'Typed signature'), t('签名图片', 'Signature image')]) {
      assert.equal(findPdfTools(actions, query, null, t)[0]?.id, 'signature', id + ' ' + query);
    }
    assert.equal(findPdfTools(actions, t('证书签名', 'Certificate signature'), null, t)[0]?.id, 'certificate-sign', id);
    if (id !== 'es-es') continue;
    const find = (query) => findPdfTools(actions, query, 'review', t).map((item) => item.id);
    assert.deepEqual(find('FIRMA'), ['signature', 'certificate-sign', 'verify-signatures']);
    for (const [query, target] of [
      ['firmar PDF', 'signature'], ['añadir firma', 'signature'], ['firma visible', 'signature'],
      ['firma digital', 'certificate-sign'], ['firmar con certificado', 'certificate-sign'],
      ['verificar firma digital', 'verify-signatures'], ['validar firma', 'verify-signatures'],
    ]) assert.equal(find(query)[0], target, query);
    assert.deepEqual(findPdfTools(actions, 'firma', 'edit', t), []);
    const restricted = [{ id: 'signature', disabled: pdfToolRestriction }];
    assert.equal(findPdfTools(restricted, 'firma', 'review', t)[0]?.disabled, pdfToolRestriction);
  }
});

test('offers text highlighting, area marking and object selection for German Markieren', () => {
  const t = (zh, en) => germanCopy.messages[en] ?? en;
  const actions = ['select', 'highlight', 'highlight-text'].map((id) => ({ id }));
  const find = (query, group) => findPdfTools(actions, query, group, t).map((item) => item.id);
  assert.deepEqual(find('Markieren'), ['highlight-text', 'select', 'highlight']);
  assert.deepEqual(find('Markieren', 'edit'), ['select']);
  assert.deepEqual(find('Markieren', 'review'), ['highlight-text', 'highlight']);
  for (const [query, target] of [
    ['Text markieren', 'highlight-text'], ['Textmarker', 'highlight-text'],
    ['Objekte markieren', 'select'], ['Text auswählen', 'select'],
    ['Bereich markieren', 'highlight'], ['Fläche markieren', 'highlight'],
  ]) assert.equal(find(query)[0], target, query);
});

test('opens signature verification for precise local certificate and signed-revision queries', () => {
  const action = 'verify-signatures';
  const reader = [...tools, { id: 'compare' }, { id: 'preflight' }];
  const editor = reader.map((item) => item.id === action ?
    { id: action, label: ['验证原始 PDF 签名', 'Verify original PDF signatures'] } : item);
  const supported = new Set(['en', 'zh', 'de', 'fr', 'ja', 'es-es', 'pt-br', 'zh-hant']);
  const disabled = ['没有可核对的 PDF 原件。', 'There is no original PDF to verify.'];

  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const terms = signatureVerificationSearchTerms(copy, id);
    const exact = { [action]: terms };
    assert.equal(terms.length, supported.has(id) ? 2 : 0, id);

    for (const actions of [reader, editor]) {
      for (const query of terms) {
        const results = findPdfTools(actions, query, undefined, t, exact);
        const ordinary = findPdfTools(actions, query, undefined, t);
        assert.equal(results[0]?.id, action, query);
        assert.deepEqual(results.slice(1), ordinary.filter((item) => item.id !== action), query);
        assert.equal(findPdfTools([{ id: action, disabled }], query, 'review', t, exact)[0]?.disabled, disabled, query);
        assert.ok(findPdfTools(actions, query, 'export', t, exact).every((item) => item.id !== action), query);
      }

      for (const control of ['', 'Sign PDF', 'digitally sign PDF', 'Compare PDFs', 'remove PDF signatures',
        t('验证 PDF 签名', 'Verify PDF signatures'), ...terms.map((term) => term + ' extra words')]) {
        assert.deepEqual(findPdfTools(actions, control, undefined, t, exact),
          findPdfTools(actions, control, undefined, t), id + ' ' + control);
      }
    }
    if (id === 'zh') {
      assert.equal(findPdfTools(reader, terms[0], undefined, t)[0]?.id, 'certificate-sign');
      assert.equal(findPdfTools(reader, terms[1], undefined, t)[0]?.id, 'signature');
    }
  }
});

test('connects localized public title and permanent redaction queries to the existing PDF actions', () => {
  const actions = [...tools, { id: 'document-properties' }, { id: 'preflight' },
    { id: 'privacy' }, { id: 'opening-view' }, { id: 'bookmarks' }, { id: 'redaction' }];
  const disabled = ['此工具需要未加密的 PDF 副本', 'This tool requires an unencrypted PDF copy'];
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const titlePage = 'pdf-document-title';
    const redactionPage = 'redact-pdf';
    const queries = [copy.tools[titlePage][0], ...copy.searchTerms[titlePage]];
    const exactActionTerms = { 'document-properties': queries, redaction: copy.searchTerms[redactionPage] };
    for (const input of queries) {
      assert.equal(searchPublicToolPages(input, copy).results[0]?.id, titlePage, id);
      assert.equal(findPdfTools(actions, input, undefined, t, exactActionTerms)[0]?.id, 'document-properties', id);
      assert.equal(findPdfTools(actions, input, 'export', t, exactActionTerms)[0]?.id, 'document-properties', id);
      assert.ok(findPdfTools(actions, input, 'privacy', t, exactActionTerms).every(({ id }) => id !== 'document-properties'));
      const [locked] = findPdfTools([{ id: 'document-properties', disabled }], input, undefined, t, exactActionTerms);
      assert.equal(locked.disabled, disabled, id);
    }
    const controls = ['repair PDF', 'edit PDF metadata', 'rename PDF file', 'remove PDF metadata',
      'set PDF opening view', 'hyperlink', ...queries.map((input) => input + ' extra words')];
    for (const input of controls) {
      assert.deepEqual(findPdfTools(actions, input, undefined, t, exactActionTerms), findPdfTools(actions, input, undefined, t), id);
    }
    for (const input of exactActionTerms.redaction ?? []) {
      assert.equal(searchPublicToolPages(input, copy).results[0]?.id, redactionPage, id);
      assert.equal(findPdfTools(actions, input, 'privacy', t, exactActionTerms)[0]?.id, 'redaction', id);
      assert.equal(findPdfTools([{ id: 'redaction', disabled }], input, undefined, t, exactActionTerms)[0]?.disabled, disabled, id);
    }
  }
});

test('finds PDF splitting from the bookmark mode in every locale', () => {
  for (const { id, base } of webLocales) {
    const path = new URL('../src/app/locales/' + id + '.json', import.meta.url);
    const messages = id === base ? {} : JSON.parse(readFileSync(path, 'utf8')).messages;
    const t = (zh, en) => messages[en] ?? (base === 'zh' ? zh : en);
    const mode = t(...splitByBookmarksLabel);
    if (id !== base) assert.ok(messages[splitByBookmarksLabel[1]], id);
    assert.equal(findPdfTools(tools, mode, undefined, t)[0]?.id, 'split-pages', id);
  }
});

test('finds qualified whole-document PDF splits and preserves adjacent page tasks', () => {
  const guide = 'split-pdf';
  const action = 'split-pages';
  const actions = ['extract-pages', 'spread-split', 'page-crop', 'compress', 'organize-pages', action].map((id) => ({ id }));
  const blocked = ['此 PDF 不允许拆分页组。', 'This PDF does not allow splitting into page groups.'];
  assert.equal(toolPages[guide].action, action);
  assert(readerEditorTools.includes(action));
  assert.equal(editorToolPermissions({ assembleAllowed: true, extractAllowed: true })[action], true);
  assert.equal(editorToolPermissions({ assembleAllowed: true, extractAllowed: false })[action], false);
  assert.equal(editorToolPermissions({ assembleAllowed: false, extractAllowed: true })[action], false);
  assert.equal(editorToolPermissions({ assembleAllowed: true, extractAllowed: true }, { editableFields: [] })[action], false);

  let found = 0;
  let locales = 0;
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const priorTerms = {
      'extract-pages': copy.searchTerms['extract-pdf-pages'],
      'spread-split': copy.searchTerms['split-pdf-spreads'],
      'page-crop': copy.searchTerms['crop-pdf'],
      'organize-pages': organizePageSearchTerms(copy),
    };
    const terms = copy.searchTerms[guide] ?? [];
    if (id === 'ar') assert.ok(terms.includes('حفظ كل صفحة في ملف PDF مستقل'));
    const exact = { ...priorTerms, [action]: terms };
    const original = { ...copy, searchTerms: { ...copy.searchTerms, [guide]: undefined } };
    locales += Number(terms.length > 0);
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
      const prior = findPdfTools(actions, query, 'organize', t, priorTerms);
      const current = findPdfTools(actions, query, 'organize', t, exact);
      assert.equal(current[0]?.id, action, query);
      assert.deepEqual(current.slice(1), prior.filter(({ id }) => id !== action), query);
      assert.equal(findPdfTools([{ id: action, disabled: blocked }], query, 'organize', t, exact)[0]?.disabled, blocked);
      found++;
    }
    const neighbors = ['extract-pdf-pages', 'crop-pdf', 'split-pdf-spreads', 'compress-pdf', 'organize-pdf'];
    const controls = new Set(['', copy.tools[guide][0], t('拆分 PDF', 'Split PDF'), t(...splitByBookmarksLabel),
      t('按文件大小', 'By file size'), ...neighbors.flatMap((key) => [copy.tools[key][0], ...(copy.searchTerms[key] ?? [])]),
      ...terms.map((query) => query + ' extra words')]);
    for (const query of controls) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, original), query);
      assert.deepEqual(findPdfTools(actions, query, undefined, t, exact),
        findPdfTools(actions, query, undefined, t, priorTerms), query);
    }
    if (id === 'th') {
      assert.deepEqual(searchPublicToolPages('แยก PDF', copy).results.map(({ id }) => id), [guide, 'extract-pdf-pages']);
      assert.equal(findPdfTools(actions, 'แยก PDF', undefined, t, exact)[0]?.id, action);
    }
  }
  assert.deepEqual([found, locales], [62, 30]);
});

test('finds the existing scanned PDF spread action from all localized guide phrases', () => {
  const guide = 'split-pdf-spreads';
  const action = toolPages[guide].action;
  assert.equal(action, 'spread-split');
  const permissions = { editAllowed: true, extractAllowed: true, assembleAllowed: true };
  assert.equal(editorToolPermissions(permissions)[action], true);
  for (const flag of Object.keys(permissions)) {
    assert.equal(editorToolPermissions({ ...permissions, [flag]: false })[action], false, flag);
  }
  assert.equal(editorToolPermissions({ ...permissions, encrypted: true })[action], false);
  assert.equal(editorToolPermissions(permissions, { editableFields: [] })[action], false);

  const disabled = ['此 PDF 不允许编辑。', 'This PDF does not allow editing.'];
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const phrases = copy.searchTerms[guide];
    assert.ok(phrases.length >= 2, id);
    const prior = {
      'split-pages': copy.searchTerms['split-pdf'] ?? [],
      'extract-pages': copy.searchTerms['extract-pdf-pages'],
      'page-crop': copy.searchTerms['crop-pdf'],
    };
    const exact = { ...prior, [action]: phrases };
    for (const query of phrases) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
      for (const group of [undefined, 'organize']) {
        const before = findPdfTools(tools, query, group, t, prior);
        const after = findPdfTools(tools, query, group, t, exact);
        assert.equal(after[0]?.id, action, query);
        assert.deepEqual(after.slice(1), before.filter(({ id }) => id !== action), query);
      }
      assert.equal(findPdfTools([{ id: action, disabled }], query, 'organize', t, exact)[0]?.disabled, disabled, query);
    }
    const controls = ['', t('拆开扫描跨页', 'Split two-page scans'), t(...splitByBookmarksLabel),
      t('按页数', 'By page count'), t('按文件大小', 'By file size'), ...Object.values(prior).flat(),
      ...phrases.map((query) => query + ' extra words')];
    for (const query of controls) {
      assert.deepEqual(findPdfTools(tools, query, undefined, t, exact), findPdfTools(tools, query, undefined, t, prior), query);
    }
  }
});

test('localizes the replacement scope details without promoting the tools in the common list', () => {
  const actions = ['batch-replace', 'replace', 'word-export', 'text'].map((id) => ({ id }));
  for (const { id, base } of webLocales) {
    const messages = id === base ? {} :
      JSON.parse(readFileSync(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')).messages;
    for (const tool of ['replace', 'batch-replace']) {
      const [zh, en] = pdfToolDetails[tool];
      const detail = id === base ? (base === 'zh' ? zh : en) : messages[en];
      assert.ok(typeof detail === 'string' && detail.trim(), id + ' · ' + tool);
    }
  }
  assert.deepEqual(findPdfTools(actions, '').map((action) => action.id),
    ['text', 'word-export', 'batch-replace', 'replace']);
  assert.deepEqual(findPdfTools(actions, 'replace text').map((action) => action.id), ['replace', 'batch-replace']);
});

test('finds the existing PDF table extraction tool from Japanese and Brazilian Portuguese guide wording', () => {
  for (const [locale, phrases] of [
    ['ja', ['PDFの表をExcelに変換', 'PDFの表 Excel', '表をXLSXに']],
    ['pt-br', ['extrair tabela PDF para Excel', 'tabela PDF Excel']],
  ]) {
    const path = new URL('../src/app/locales/' + locale + '.json', import.meta.url);
    const copy = JSON.parse(readFileSync(path, 'utf8'));
    const t = (_zh, en) => copy.messages[en] ?? en;
    for (const phrase of [copy.tools['pdf-to-excel'][0], ...phrases]) {
      assert.equal(findPdfTools(tools, phrase, undefined, t, pdfActionSearchTerms(copy, locale))[0]?.id, 'table-extract', phrase);
    }
  }
  assert.equal(first('PDF table to XLSX'), 'table-extract');
  assert.equal(first('PDF forms to Excel'), 'form-responses');
});

test('prioritizes direct reading and print actions for short tool searches', () => {
  const actions = ['contents-pages', 'printed-bookmarks', 'bookmarks', 'view-bookmarks', 'find-text', 'print'].map((id) => ({ id }));
  const expected = new Map([
    ['目录', 'view-bookmarks'], ['书签', 'view-bookmarks'], ['bookmarks', 'view-bookmarks'],
    ['打印', 'print'], ['print', 'print'], ['搜索正文', 'find-text'],
    ['生成目录', 'contents-pages'], ['打印目录', 'contents-pages'], ['print bookmarks', 'contents-pages'],
  ]);
  for (const [query, id] of expected) assert.equal(findPdfTools(actions, query)[0]?.id, id, query);
});

test('opens focused page commands for the existing localized page queries', () => {
  const guides = [
    { id: 'delete-pages', route: 'delete-pdf-pages', label: 'Delete pages' },
    { id: 'copy-pages', route: 'copy-pages-within-one-pdf', label: 'Copy selected pages' },
    { id: 'rotate-pages', route: 'rotate-pdf', label: 'Rotate 90°' },
    { id: 'insert-pages', route: 'insert-pdf-pages', label: 'Insert selected PDF pages' },
  ];
  const actions = [...guides.map(({ id }) => ({ id })), ...tools];
  const blocked = ['该文件禁止编辑。', 'This PDF restricts editing.'];
  const replacementRoute = 'replace-pdf-pages';
  const replacementId = 'replace-pages';
  assert.equal(toolPages[replacementRoute].action, replacementId);
  assert(readerEditorTools.includes(replacementId));
  for (const { id, route } of guides) {
    assert.equal(toolPages[route].action, id);
    assert(readerEditorTools.includes(id));
  }
  for (const { id: locale, base } of webLocales) {
    const copy = locale === base ? baseToolCopy(base) : validateToolCopy(locale, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (base === 'zh' ? zh : en);
    const existingTerms = { straighten: copy.searchTerms['straighten-pdf'] };
    const replacementTerms = copy.searchTerms[replacementRoute];
    const exactActionTerms = {
      ...existingTerms,
      [replacementId]: replacementTerms,
      ...Object.fromEntries(guides.map(({ id, route }) => [id, copy.searchTerms[route]])),
    };
    for (const { id, route, label } of guides) {
      if (locale !== base) {
        assert(copy.messages[label], locale);
        assert(copy.messages[pdfToolDetails[id][1]], locale);
      }
      const phrases = exactActionTerms[id];
      assert.equal(phrases.length, 2, locale);
      for (const phrase of phrases) {
        assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, route, locale);
        for (const group of [undefined, 'organize']) {
          const results = findPdfTools(actions, phrase, group, t, exactActionTerms);
          assert.equal(results[0]?.id, id, phrase);
          assert.deepEqual(results.slice(1), findPdfTools(tools, phrase, group, t, existingTerms), phrase);
        }
        const [unavailable] = findPdfTools([{ id, disabled: blocked }], phrase, undefined, t, exactActionTerms);
        assert.equal(unavailable?.disabled, blocked, phrase);
        assert.equal(findPdfTools(actions, phrase, 'privacy', t, exactActionTerms).some((result) => result.id === id), false);
      }
    }
    assert.equal(replacementTerms.length, 2, locale);
    for (const phrase of replacementTerms) {
      assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, replacementRoute, locale);
      const before = findPdfTools(actions, phrase, undefined, t, existingTerms);
      const results = findPdfTools(actions, phrase, undefined, t, exactActionTerms);
      assert.equal(results[0]?.id, replacementId, phrase);
      assert.deepEqual(results.slice(1), before.filter(({ id }) => id !== replacementId), phrase);
    }
    if (locale === 'en' || locale === 'de') {
      const editorActions = [{ id: 'batch-replace' }, { id: replacementId }];
      const query = replacementTerms[0];
      const ids = (rows) => rows.map(({ id }) => id);
      assert.deepEqual(ids(findPdfTools(editorActions, query, undefined, t, existingTerms)), ['batch-replace', replacementId]);
      assert.deepEqual(ids(findPdfTools(editorActions, query, undefined, t, exactActionTerms)), [replacementId, 'batch-replace']);
    }
    const nearby = ['extract-pdf-pages', 'merge-pdf', 'edit-pdf-text', 'replace-image-in-pdf', 'redact-pdf',
      'remove-blank-pdf-pages', 'remove-duplicate-pdf-pages', 'straighten-pdf'];
    const unchanged = [
      '', t('整理页面', 'Organize pages'), t('复制页面', 'Duplicate'), t('拉正斜拍照片', 'Correct a document photo'),
      'perspective correction', 'rotate small angle', t('加入空白页', 'Add blank page'), t('插入其他 PDF', 'Insert another PDF'),
      ...nearby.flatMap((route) => [copy.tools[route][0], ...(copy.searchTerms[route] ?? [])]),
    ];
    for (const input of unchanged) {
      assert.deepEqual(findPdfTools(actions, input, undefined, t, exactActionTerms),
        findPdfTools(tools, input, undefined, t, existingTerms), input);
    }
    if (locale === 'fil-ph') {
      const phrase = 'i-rotate ang mga pahina ng PDF';
      const rotationActions = ['rotate-pages', 'straighten', 'organize-pages'].map((id) => ({ id }));
      assert.deepEqual(findPdfTools(rotationActions.slice(1), phrase, undefined, t, existingTerms).map(({ id }) => id),
        ['straighten', 'organize-pages']);
      assert.deepEqual(findPdfTools(rotationActions, phrase, undefined, t, exactActionTerms).map(({ id }) => id),
        ['rotate-pages', 'straighten', 'organize-pages']);
    }
  }
});

test('finds the existing PDF page organizer using localized move controls and PDF reordering phrases', () => {
  const route = 'organize-pdf';
  const action = 'organize-pages';
  const pdfPhrases = {
    en: ['reorder PDF pages', 'move selected pages within a PDF'],
    zh: ['重新排列 PDF 页面顺序', '把 PDF 选中的页面移到指定位置'],
    de: ['PDF-Seiten neu anordnen', 'ausgewählte PDF-Seiten verschieben'],
    fr: ['réorganiser les pages d’un PDF', 'déplacer des pages sélectionnées dans un PDF'],
    ja: ['PDFのページを並べ替える', 'PDF内の選択したページを別の位置へ移動'],
    'pt-br': ['reordenar páginas de um PDF', 'mover páginas selecionadas dentro de um PDF'],
  };
  const blocked = ['该文件禁止调整页面。', 'This PDF restricts page assembly.'];
  const peers = ['text', 'delete-pages', 'copy-pages', 'rotate-pages', 'insert-pages', 'extract-pages',
    'replace-pages', 'split-pages', 'page-labels', 'straighten', action].map((id) => ({ id }));
  assert.equal(toolPages[route].action, action);
  assert(readerEditorTools.includes(action));
  assert.equal(editorToolPermissions({ assembleAllowed: true })[action], true);
  assert.equal(editorToolPermissions({ assembleAllowed: false })[action], false);
  assert.equal(editorToolPermissions({ assembleAllowed: true }, { editableFields: [] })[action], false);
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const phrases = organizePageSearchTerms(copy);
    if (id !== base) {
      assert(copy.messages['Move pages'], id);
      assert(copy.messages['Move selected pages'], id);
    }
    assert.deepEqual(phrases, [t('移动页面', 'Move pages'), t('移动所选页面', 'Move selected pages'),
      ...(pdfPhrases[id] ?? [])], id);
    const nearby = {
      'delete-pages': copy.searchTerms['delete-pdf-pages'],
      'copy-pages': copy.searchTerms['copy-pages-within-one-pdf'],
      'rotate-pages': copy.searchTerms['rotate-pdf'],
      'insert-pages': copy.searchTerms['insert-pdf-pages'],
      'replace-pages': copy.searchTerms['replace-pdf-pages'],
      'extract-pages': copy.searchTerms['extract-pdf-pages'],
      straighten: copy.searchTerms['straighten-pdf'],
    };
    const exact = { ...nearby, [action]: phrases };
    for (const phrase of phrases) {
      assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, route, phrase);
      for (const group of [undefined, 'organize']) {
        const before = findPdfTools(peers, phrase, group, t, nearby);
        const after = findPdfTools(peers, phrase, group, t, exact);
        assert.equal(after[0]?.id, action, phrase);
        assert.deepEqual(after.slice(1), before.filter(({ id: tool }) => tool !== action), phrase);
      }
      assert.equal(findPdfTools([{ id: action, disabled: blocked }], phrase, undefined, t, exact)[0]?.disabled, blocked);
    }
    const controls = ['', t('整理页面', 'Organize pages'), t('复制页面', 'Duplicate'),
      ...Object.values(nearby).flat(), ...phrases.map((phrase) => phrase + ' extra words')];
    for (const query of controls) {
      assert.deepEqual(findPdfTools(peers, query, undefined, t, exact),
        findPdfTools(peers, query, undefined, t, nearby), query);
    }
  }
});

test('finds localized blank-page and repeated-page review independently of nearby page tasks', () => {
  const guides = { 'blank-pages': 'remove-blank-pdf-pages', 'duplicate-pages': 'remove-duplicate-pdf-pages' };
  const actions = [...tools, ...['delete-pages', 'copy-pages', 'rotate-pages', 'insert-pages'].map((id) => ({ id }))];
  const blocked = ['该文件禁止调整页面。', 'This PDF restricts page assembly.'];

  for (const [action, guide] of Object.entries(guides)) {
    assert.equal(toolPages[guide].action, action);
    assert.ok(readerEditorTools.includes(action));
  }

  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(base) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const nearby = {
      'organize-pages': organizePageSearchTerms(copy),
      'delete-pages': copy.searchTerms['delete-pdf-pages'],
      'copy-pages': copy.searchTerms['copy-pages-within-one-pdf'],
      'rotate-pages': copy.searchTerms['rotate-pdf'],
      'insert-pages': copy.searchTerms['insert-pdf-pages'],
      'replace-pages': copy.searchTerms['replace-pdf-pages'],
      'extract-pages': copy.searchTerms['extract-pdf-pages'],
      'split-pages': copy.searchTerms['split-pdf'],
      'spread-split': copy.searchTerms['split-pdf-spreads'],
      straighten: copy.searchTerms['straighten-pdf'],
      searchable: copy.searchTerms['ocr-pdf'],
    };
    const reviewTerms = Object.fromEntries(Object.entries(guides).map(([action, guide]) => [action, copy.searchTerms[guide]]));
    const exact = { ...nearby, ...reviewTerms };
    for (const [action, terms] of Object.entries(reviewTerms)) {
      assert.equal(terms.length, 2, id + ' ' + action);
      for (const query of terms) {
        assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guides[action], query);
        for (const group of [undefined, 'organize']) {
          const before = findPdfTools(actions, query, group, t, nearby);
          const after = findPdfTools(actions, query, group, t, exact);
          assert.equal(after[0]?.id, action, query);
          assert.deepEqual(after.slice(1), before.filter(({ id: candidate }) => candidate !== action), query);
        }
        assert.equal(findPdfTools([{ id: action, disabled: blocked }], query, undefined, t, exact)[0]?.disabled, blocked, query);
      }
    }

    const controls = ['', 'duplicate selected pages', 'remove blank pages', 'rotate PDF', 'split PDF', 'searchable scan',
      ...Object.values(nearby).flat(), ...Object.values(reviewTerms).flat().map((query) => query + ' extra words')];
    for (const query of controls) {
      assert.deepEqual(findPdfTools(actions, query, undefined, t, exact),
        findPdfTools(actions, query, undefined, t, nearby), query);
    }
  }
});

test('finds localized PDF margin crops and preserves nearby page and privacy searches', () => {
  const guide = 'crop-pdf';
  const action = 'page-crop';
  const extract = 'extract-pdf-pages';
  const peers = ['redaction', 'compress', 'extract-pages', 'split-pages', 'spread-split',
    'page-size', 'straighten', 'organize-pages', 'rotate-pages', action].map((id) => ({ id }));
  const marketTerms = {
    de: ['PDF beschneiden'],
    fr: ['recadrer un PDF', 'recadrer les pages d’un PDF'],
    ja: ['PDFをトリミング'],
  };
  const blocked = ['此 PDF 不允许裁切页面。', 'This PDF does not allow page crops.'];
  const permissions = { editAllowed: true, extractAllowed: true, assembleAllowed: true };
  assert.equal(toolPages[guide].action, action);
  assert.equal(editorToolPermissions(permissions)[action], true);
  assert.equal(editorToolPermissions({ ...permissions, assembleAllowed: false })[action], false);
  assert.equal(editorToolPermissions({ ...permissions, encrypted: true })[action], false);
  assert.equal(editorToolPermissions(permissions, { editableFields: [] })[action], false);

  let cropCount = 0;
  let cropLocales = 0;
  let extractCount = 0;
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const phrases = copy.searchTerms[guide] ?? [];
    for (const query of marketTerms[id] ?? []) assert.ok(phrases.includes(query), id + ' · ' + query);
    const oldTerms = {
      'extract-pages': copy.searchTerms[extract],
      redaction: copy.searchTerms['redact-pdf'],
      'organize-pages': organizePageSearchTerms(copy),
      straighten: copy.searchTerms['straighten-pdf'],
      'rotate-pages': copy.searchTerms['rotate-pdf'],
    };
    const exact = { ...oldTerms, [action]: phrases };
    const oldCopy = { ...copy, searchTerms: { ...copy.searchTerms, [guide]: undefined } };
    cropLocales += Number(phrases.length > 0);
    for (const query of phrases) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
      const before = findPdfTools(peers, query, undefined, t, oldTerms);
      const after = findPdfTools(peers, query, undefined, t, exact);
      assert.equal(after[0]?.id, action, query);
      assert.deepEqual(after.slice(1), before.filter(({ id }) => id !== action), query);
      assert.equal(findPdfTools([{ id: action, disabled: blocked }], query, 'organize', t, exact)[0]?.disabled, blocked);
      cropCount++;
    }
    for (const query of copy.searchTerms[extract]) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, extract, query);
      assert.equal(findPdfTools(peers, query, undefined, t, exact)[0]?.id, 'extract-pages', query);
      extractCount++;
    }
    const nearby = [extract, 'split-pdf', 'split-pdf-spreads', 'redact-pdf', 'compress-pdf',
      'resize-pdf-pages', 'remove-blank-pdf-pages', 'straighten-pdf', 'rotate-pdf'];
    const controls = new Set(['', copy.tools[guide][0], t(...splitByBookmarksLabel),
      ...nearby.flatMap((id) => [copy.tools[id][0], ...(copy.searchTerms[id] ?? [])]),
      ...phrases.map((query) => query + ' extra words')]);
    for (const query of controls) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, oldCopy), query);
      assert.deepEqual(findPdfTools(peers, query, undefined, t, exact),
        findPdfTools(peers, query, undefined, t, oldTerms), query);
    }
  }
  assert.ok(cropCount >= 52);
  assert.deepEqual([cropLocales, extractCount], [30, 94]);
});

test('finds localized paper sizes without promoting crop, rotation or file compression', () => {
  const guide = 'resize-pdf-pages';
  const action = 'page-size';
  const japanese = 'PDFのページサイズをA4に揃える';
  const actions = [action, 'page-crop', 'rotate-pages', 'compress', 'organize-pages', 'split-pages'].map((id) => ({ id }));
  const permissions = { editAllowed: true, assembleAllowed: true };
  assert.equal(toolPages[guide].input, 'pdf');
  assert.equal(toolPages[guide].action, action);
  assert.equal(editorToolPermissions(permissions)[action], true);
  assert.equal(editorToolPermissions({ ...permissions, assembleAllowed: false })[action], false);
  assert.equal(editorToolPermissions({ ...permissions, editAllowed: false })[action], false);
  assert.equal(editorToolPermissions({ ...permissions, encrypted: true })[action], false);
  assert.equal(editorToolPermissions(permissions, { editableFields: [] })[action], false);

  let phraseCount = 0;
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const phrases = copy.searchTerms[guide];
    assert.equal(phrases.includes(japanese), id === 'ja', id);
    const neighborTerms = {
      'page-crop': copy.searchTerms['crop-pdf'],
      'rotate-pages': copy.searchTerms['rotate-pdf'],
      'organize-pages': organizePageSearchTerms(copy),
      'split-pages': copy.searchTerms['split-pdf'],
    };
    const exact = { ...neighborTerms, [action]: phrases };
    for (const query of phrases) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
      const before = findPdfTools(actions, query, undefined, t, neighborTerms);
      const after = findPdfTools(actions, query, undefined, t, exact);
      assert.equal(after[0]?.id, action, query);
      assert.deepEqual(after.slice(1), before.filter(({ id: other }) => other !== action), query);
      const disabled = findPdfTools([{ id: action, disabled: pdfToolRestriction }], query, 'organize', t, exact);
      assert.equal(disabled[0]?.disabled, pdfToolRestriction, query);
      phraseCount++;
    }
    const neighbors = ['crop-pdf', 'rotate-pdf', 'compress-pdf', 'organize-pdf', 'split-pdf'];
    const controls = ['', 'A4', 'fit to a4', 'trim blank margins', 'make the file smaller',
      ...neighbors.flatMap((id) => [copy.tools[id][0], ...(copy.searchTerms[id] ?? [])])];
    for (const query of controls) {
      assert.deepEqual(findPdfTools(actions, query, undefined, t, exact),
        findPdfTools(actions, query, undefined, t, neighborTerms), query);
    }
  }
  assert.equal(phraseCount, 62);
});

test('finds the real contents-page guide and resolves the sourced queries to the existing action', () => {
  const guide = 'add-pdf-table-of-contents';
  assert.equal(toolPages[guide].action, 'contents-pages');
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    assert.equal(searchPublicToolPages(copy.tools[guide][0], copy).results[0]?.id, guide, id);
    if (id !== base) {
      for (const key of ['Bookmark levels', 'Insert at', 'Preview contents', '{count} links selected', 'Generated contents page {page}',
        'The local PDF font cannot draw this title. Edit it and preview again.', 'Use default title']) {
        assert.ok(copy.messages[key]?.trim(), id + ' · ' + key);
      }
    }
    const queries = copy.searchTerms[guide] ?? [];
    if (['de', 'fr', 'ja', 'pt-br', 'pt-pt', 'ko', 'zh', 'zh-hant', 'es-es', 'es-ar', 'tr', 'pl', 'uk',
      'ar', 'ru', 'vi', 'id', 'ms-my', 'it', 'nl'].includes(id)) {
      assert.ok(queries.length >= 2, id);
    }
    for (const phrase of queries) {
      assert.equal(searchPublicToolPages(phrase, copy).results[0]?.id, guide, phrase);
      const exact = { 'contents-pages': queries };
      assert.equal(findPdfTools(tools, phrase, undefined, t, exact)[0]?.id, 'contents-pages', phrase);
    }
  }
});

test('carries an explicit JPEG format into the existing image result', () => {
  const image = (query) => findPdfTools(tools, query).find(({ id }) => id === 'image-export');
  for (const query of ['JPG', 'JPEG', 'PDF to JPG', 'ＪＰＧ']) assert.equal(image(query)?.initialFormat, 'jpg', query);
  for (const query of ['PNG', 'PNG/JPG', 'save page as image']) {
    const found = image(query);
    assert.ok(found, query);
    assert.equal(found.initialFormat, undefined, query);
  }
  const disabled = ['restricted', 'Restricted'];
  assert.equal(findPdfTools([{ id: 'image-export', disabled }], 'JPG')[0].disabled, disabled);
});

for (const [locale, query] of [
  ['en', 'PDF to JPEG'], ['de', 'PDF in JPG umwandeln'], ['ja', 'PDFをJPGに変換'],
]) {
  test('finds whole PDF page export with JPEG selected in ' + locale, () => {
    const copy = locale === 'en' ? baseToolCopy(locale) : validateToolCopy(locale, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')));
    const t = (_zh, en) => copy.messages[en] ?? en;
    const exactActionTerms = { 'image-export-jpg': copy.searchTerms['pdf-to-jpg'] };
    const actions = [...tools, { id: 'embedded-images' }];
    const publicResult = searchPublicToolPages(query, copy).results[0];
    assert.equal(publicResult?.id, 'pdf-to-jpg');
    assert.equal(toolPages[publicResult.id].action, 'image-export-jpg');
    const result = findPdfTools(actions, query, undefined, t, exactActionTerms)[0];
    assert.equal(result?.id, 'image-export');
    assert.equal(result.initialFormat, 'jpg');

    const disabled = ['此工具受 PDF 权限限制。', 'Restricted by PDF permissions.'];
    assert.equal(findPdfTools([{ id: 'image-export', disabled }], query, 'export', t, exactActionTerms)[0]?.disabled, disabled);
    for (const neighbor of ['PDF to PNG', 'PDF to PNG and JPG', 'JPG to PDF',
      ...copy.searchTerms['extract-images-from-pdf'], query + ' extra words']) {
      assert.deepEqual(findPdfTools(actions, neighbor, undefined, t, exactActionTerms),
        findPdfTools(actions, neighbor, undefined, t), neighbor);
    }
  });
}

test('finds localized whole-page PNG exports without changing neighboring image tasks', () => {
  const guide = 'pdf-to-png';
  const action = 'image-export';
  const actions = [...tools, { id: 'embedded-images' }, { id: 'photo-pdf' }];
  const disabled = ['此工具受 PDF 权限限制。', 'Restricted by PDF permissions.'];
  const markets = [
    ['de', 'PDF in PNG umwandeln', 'PNG in PDF umwandeln'],
    ['ja', 'PDFをPNGに変換', 'PNGをPDFに変換'],
    ['pt-br', 'converter PDF para PNG', 'PNG para PDF'],
    ['ko', 'PDF를 PNG로 변환', 'PNG를 PDF로 변환'],
  ];
  assert.equal(toolPages[guide].action, action);
  assert.equal(toolPages[guide].input, 'pdf');
  for (const [locale, query, reverse] of markets) {
    const copy = validateToolCopy(locale, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')));
    const t = (_zh, en) => copy.messages[en] ?? en;
    const terms = copy.searchTerms[guide] ?? [];
    assert.ok(terms.includes(query), query);
    const older = {
      'image-export-jpg': copy.searchTerms['pdf-to-jpg'],
      'photo-pdf': copy.searchTerms['jpg-to-pdf'],
      'embedded-images': embeddedImageSearchTerms(copy, locale),
    };
    const prescoped = { ...copy, searchTerms: { ...copy.searchTerms, [guide]: undefined } };
    const exact = { ...older, [action]: terms };
    assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
    const result = findPdfTools(actions, query, 'export', t, exact)[0];
    assert.equal(result?.id, action, query);
    assert.equal(result.initialFormat, undefined, query);
    assert.equal(findPdfTools([{ id: action, disabled }], query, 'export', t, exact)[0]?.disabled, disabled);
    for (const neighbor of [reverse, 'PDF to PNG', 'PDF to PNG and JPG', 'JPG to PDF', 'PNG to PDF',
      ...(copy.searchTerms['pdf-to-jpg'] ?? []), ...(copy.searchTerms['jpg-to-pdf'] ?? []),
      ...copy.searchTerms['extract-images-from-pdf'], query + ' extra words']) {
      assert.deepEqual(searchPublicToolPages(neighbor, copy), searchPublicToolPages(neighbor, prescoped), neighbor);
      assert.deepEqual(findPdfTools(actions, neighbor, undefined, t, exact),
        findPdfTools(actions, neighbor, undefined, t, older), neighbor);
    }
  }
});

test('finds localized searchable PDF queries without redirecting text and image export', () => {
  const guide = 'ocr-pdf';
  const action = 'searchable';
  const localized = new Set(['en', 'zh', 'fr', 'es-es', 'es-ar', 'pt-br', 'pt-pt', 'de', 'ja', 'zh-hant', 'it', 'ko', 'ar', 'nl', 'pl', 'vi', 'tr', 'ru', 'id', 'fil-ph', 'ms-my', 'uk', 'hi', 'th', 'bn', 'fa', 'ur', 'he', 'sw', 'ta']);
  const editor = [action, 'image-export', 'straighten', 'table-extract', 'word-export'].map((id) => ({ id }));
  const reader = [...editor, ...['recognize-page', 'find-text', 'export-text', 'embedded-images'].map((id) => ({ id }))];
  const disabled = ['此 PDF 不允许提取文字。', 'This PDF restricts taking text out.'];
  assert.equal(toolPages[guide].action, action);
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const terms = copy.searchTerms[guide] ?? [];
    if (localized.has(id)) assert.ok(terms.length >= 2, id);
    else assert.equal(terms.length, 0, id);
    const baseline = { ...copy, searchTerms: { ...copy.searchTerms, [guide]: undefined } };
    const formats = { 'image-export-jpg': copy.searchTerms['pdf-to-jpg'] };
    const exact = { ...formats, [action]: terms };
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
      for (const list of [reader, editor]) {
        assert.equal(findPdfTools(list, query, undefined, t, exact)[0]?.id, action, query);
      }
      assert.equal(findPdfTools([{ id: action, disabled }], query, 'export', t, exact)[0]?.disabled, disabled);
    }
    const neighbors = ['pdf-to-jpg', 'pdf-to-text', 'pdf-to-excel', 'search-pdf', 'straighten-pdf'];
    const controls = ['', 'OCR', 'make a scanned PDF searchable', 'recognize text on this page',
      ...neighbors.map((key) => copy.tools[key][0]), ...terms.map((term) => term + ' extra words')];
    for (const query of controls) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, baseline), id + ' ' + query);
      for (const list of [reader, editor]) {
        assert.deepEqual(findPdfTools(list, query, undefined, t, exact),
          findPdfTools(list, query, undefined, t, formats), id + ' ' + query);
      }
    }
  }
});

test('finds localized single original text edits without redirecting batch replacement, new text or OCR', () => {
  const guide = 'edit-pdf-text';
  const reader = [...readerEditorTools, 'find-text', 'searchable'].map((id) => ({ id }));
  const editor = ['text', 'replace', 'page-images', 'batch-replace', 'replace-pages', 'find-text', 'searchable']
    .map((id) => ({ id }));
  assert.equal(toolPages[guide].action, 'replace');
  assert.equal(toolPages['batch-replace-pdf-text'].action, 'batch-replace');
  assert.equal(toolPages['add-text-to-pdf'].action, 'text');
  assert.equal(toolPages['ocr-pdf'].action, 'searchable');
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const terms = copy.searchTerms[guide] ?? [];
    assert.ok(terms.length >= (id === 'en' ? 1 : 2), id);
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const baseline = { ...copy, searchTerms: { ...copy.searchTerms, [guide]: undefined } };
    const existing = { searchable: copy.searchTerms['ocr-pdf'], 'replace-pages': copy.searchTerms['replace-pdf-pages'] };
    const exact = { ...existing, replace: terms };
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
      for (const actions of [reader, editor]) {
        assert.equal(findPdfTools(actions, query, 'edit', t, exact)[0]?.id, 'replace', query);
      }
      const [restricted] = findPdfTools([{ id: 'replace', disabled: pdfToolRestriction }], query, 'edit', t, exact);
      assert.equal(restricted.disabled, pdfToolRestriction, query);
    }
    const neighbors = ['', copy.tools['pdf-editor'][0], copy.tools['batch-replace-pdf-text'][0],
      copy.tools['add-text-to-pdf'][0], copy.tools['ocr-pdf'][0], t('跨页查找与替换', 'Find and replace across pages'),
      t('添加文字', 'Add text'), ...existing.searchable, ...terms.map((query) => query + ' extra words')];
    for (const query of neighbors) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, baseline), id + ' ' + query);
      for (const actions of [reader, editor]) {
        assert.deepEqual(findPdfTools(actions, query, undefined, t, exact),
          findPdfTools(actions, query, undefined, t, existing), id + ' ' + query);
      }
    }
  }
});

test('finds localized cross-page text replacement without redirecting adjacent PDF actions', () => {
  const guide = 'batch-replace-pdf-text';
  const action = 'batch-replace';
  const aliasCounts = {
    en: 2, zh: 2, de: 2, fr: 2, ja: 2, 'pt-br': 2,
    'zh-hant': 2, 'es-es': 2, 'pt-pt': 2, ko: 2, it: 2, ar: 2,
    'es-ar': 2, vi: 2, th: 2, 'fil-ph': 2, 'ms-my': 2, id: 2,
    nl: 2, pl: 2, ru: 2, tr: 2, hi: 2, uk: 1,
    bn: 2, fa: 2, ur: 2, he: 2, ta: 2,
  };
  const reader = [...readerEditorTools, 'find-text', 'searchable'].map((id) => ({ id }));
  const editor = ['text', 'replace', action, 'replace-pages', 'page-tables', 'existing-table', 'find-text', 'searchable']
    .map((id) => ({ id }));
  assert.equal(toolPages[guide].action, action);
  assert.equal(toolPages[guide].input, 'pdf');
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const terms = copy.searchTerms[guide] ?? [];
    assert.ok(terms.length >= (aliasCounts[id] ?? 0), id);
    if (!terms.length) continue;

    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const baseline = { ...copy, searchTerms: { ...copy.searchTerms, [guide]: undefined } };
    const existing = { replace: copy.searchTerms['edit-pdf-text'], searchable: copy.searchTerms['ocr-pdf'],
      'replace-pages': copy.searchTerms['replace-pdf-pages'] };
    const exact = { ...existing, [action]: terms };
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
      for (const actions of [reader, editor]) {
        assert.equal(findPdfTools(actions, query, undefined, t, exact)[0]?.id, action, query);
        const denied = actions.map((tool) => tool.id === action ? { ...tool, disabled: pdfToolRestriction } : tool);
        const match = findPdfTools(denied, query, undefined, t, exact).find((tool) => tool.id === action);
        assert.deepEqual(match?.disabled, pdfToolRestriction, query);
      }
    }
    const controls = ['', ...existing.replace, ...existing.searchable,
      ...['edit-pdf-text', 'add-text-to-pdf', 'ocr-pdf', 'replace-pdf-pages', 'pdf-to-excel'].map((key) => copy.tools[key][0]),
      t('编辑 PDF 原有表格', 'Edit an existing PDF table'), ...terms.map((term) => term + ' extra words')];
    for (const query of controls) {
      assert.deepEqual(searchPublicToolPages(query, copy), searchPublicToolPages(query, baseline), id + ' ' + query);
      for (const actions of [reader, editor]) {
        assert.deepEqual(findPdfTools(actions, query, undefined, t, exact),
          findPdfTools(actions, query, undefined, t, existing), id + ' ' + query);
      }
    }
  }
});

test('finds qualified embedded image queries without treating full-page conversion as extraction', () => {
  const guide = 'extract-images-from-pdf';
  const action = 'embedded-images';
  const marketQueries = {
    de: ["Bilder aus PDF extrahieren", "PDF in JPG umwandeln"],
    fr: ["extraire les images d’un PDF", "Convertir un PDF en JPG"],
    ja: ["PDFから画像を抽出", "PDFをJPGに変換"],
  };
  const reader = [...tools, { id: action }, { id: 'photo-pdf' }];
  const disabled = ['此 PDF 不允许复制图片。', 'This PDF restricts copying images.'];
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const terms = embeddedImageSearchTerms(copy, id);
    const format = { 'image-export-jpg': copy.searchTerms['pdf-to-jpg'], 'photo-pdf': copy.searchTerms['jpg-to-pdf'] };
    const exact = { ...format, [action]: terms };
    const localQueries = marketQueries[id];
    assert.equal(terms.length, localQueries ? 3 : 2, id);
    if (localQueries) {
      const [extraction, fullPage] = localQueries;
      assert.ok(terms.includes(extraction), id + ' ' + extraction);
      assert.equal(searchPublicToolPages(fullPage, copy).results[0]?.id, 'pdf-to-jpg', id + ' ' + fullPage);
      const first = findPdfTools(reader, fullPage, undefined, t, exact)[0];
      assert.equal(first?.id, 'image-export', id + ' ' + fullPage);
      assert.equal(first?.initialFormat, 'jpg', id + ' ' + fullPage);
    }
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, query);
      assert.equal(findPdfTools(reader, query, undefined, t, exact)[0]?.id, action, query);
      assert.equal(findPdfTools([{ id: action, disabled }], query, 'export', t, exact)[0]?.disabled, disabled);
    }
    for (const heading of toolPages[guide].previousTitles) {
      assert.equal(searchPublicToolPages(heading, copy).results[0]?.id, guide, id + ' ' + heading);
    }
    for (const control of ['', 'PDF to PNG', 'PDF to JPG', 'JPG to PDF', 'extract PDF attachments',
      copy.tools['replace-image-in-pdf'][0], copy.tools['add-image-to-pdf'][0], ...terms.map((query) => query + ' extra words')]) {
      assert.deepEqual(findPdfTools(reader, control, undefined, t, exact),
        findPdfTools(reader, control, undefined, t, format), id + ' ' + control);
    }
  }
});

test('finds common PDF tasks from natural English and Chinese wording', () => {
  assert.equal(first('how do I turn this PDF into Word?'), 'word-export');
  assert.equal(first('导出成 Excel 表格'), 'table-extract');
  assert.equal(first('edit table cells'), 'page-tables');
  assert.equal(first('修改表格'), 'page-tables');
  assert.equal(first('edit existing table'), 'existing-table');
  assert.equal(first('改表格数字'), 'existing-table');
  assert.equal(first('reflow paragraph'), 'replace');
  assert.equal(first('编辑段落'), 'replace');
  assert.equal(first('find and replace'), 'batch-replace');
  assert.equal(first('批量改编号'), 'batch-replace');
  assert.equal(first('align form fields'), 'design');
  assert.equal(first('统一字段尺寸'), 'design');
  assert.equal(first('field tab order'), 'design');
  assert.equal(first('填写顺序'), 'design');
  assert.equal(first('text field settings'), 'design');
  assert.equal(first('设置文字字段字符上限'), 'design');
  assert.equal(first('field appearance'), 'design');
  assert.equal(first('set formula'), 'design');
  assert.equal(first('表单公式'), 'design');
  assert.equal(first('字段边框'), 'design');
  assert.equal(first('save page as image'), 'image-export');
  assert.equal(first('find embedded files'), 'attachments');
  assert.equal(first('我想下载 PDF 附件'), 'attachments');
  assert.equal(first('hyperlink'), 'links');
  assert.equal(first('给文档添加 PDF 超链接'), 'links');
  assert.equal(first('把 PDF 转成图片'), 'image-export');
  assert.equal(first('我想重新排序页面'), 'organize-pages');
  assert.equal(first('please check who signed this PDF'), 'verify-signatures');
  assert.equal(first('把扫描件做成可搜索副本'), 'searchable');
  assert.equal(first('compress multiple PDFs'), 'compress');
  assert.equal(first('compress to a target size'), 'compress');
  assert.equal(first('压缩到指定大小'), 'compress');
  assert.equal(first('批量压缩 PDF'), 'compress');
  assert.equal(first('this PDF is too big'), 'compress');
  assert.equal(first('make it small enough to email'), 'compress');
  assert.equal(first('文件太大发不出去'), 'compress');
  assert.equal(first('turn an upside down page'), 'organize-pages');
  assert.equal(first('这页是倒着的'), 'organize-pages');
  assert.equal(first('切掉页面白边'), 'page-crop');
  assert.equal(first('deliver a password protected PDF'), 'protection');
  assert.equal(first('want to cover someone’s address'), 'redaction');
  assert.equal(first('我要遮住地址'), 'redaction');
  assert.equal(first('deskew a tilted scan'), 'straighten');
  assert.equal(first('校正扫描倾斜'), 'straighten');
  assert.equal(first('这个扫描歪了'), 'straighten');
  assert.equal(first('perspective correction'), 'photo-correct');
  assert.equal(first('校正斜拍照片'), 'photo-correct');
  assert.equal(first('split by bookmarks'), 'split-pages');
  assert.equal(first('按页数拆分 PDF'), 'split-pages');
  assert.equal(first('split by file size'), 'split-pages');
  assert.equal(first('split pdf down the middle'), 'spread-split');
  assert.equal(first('扫描跨页'), 'spread-split');
  assert.equal(first('book gutter'), 'spread-split');
  assert.equal(first('建议切线'), 'spread-split');
  assert.equal(first('fit to a4'), 'page-size');
  assert.equal(first('统一尺寸'), 'page-size');
  assert.equal(first('trim blank margins'), 'page-crop');
  assert.equal(first('给 PDF 裁剪白边'), 'page-crop');
  assert.equal(first('remove blank pages'), 'blank-pages');
  assert.equal(first('查找双面扫描空白页'), 'blank-pages');
  assert.equal(first('remove duplicate PDF pages'), 'duplicate-pages');
  assert.equal(first('重复页去重'), 'duplicate-pages');
  assert.equal(first('duplicate selected pages'), 'organize-pages');
  assert.equal(first('去水印'), 'marks');
  assert.equal(first('remove watermark'), 'marks');
  assert.equal(first('add an image watermark to this PDF'), 'watermark');
  assert.equal(first('给这些页添加图片水印'), 'watermark');
  assert.equal(first('按大小拆分 PDF'), 'split-pages');
  assert.equal(first('单页打包'), 'extract-pages');
  assert.equal(first('replace a PDF page and keep bookmarks'), 'replace-pages');
  assert.equal(first('我想更换页面，保留书签'), 'replace-pages');
  assert.equal(first('start numbering after cover'), 'running-labels');
  assert.equal(first('从第二页加页码'), 'running-labels');
  assert.equal(first('renumber pages'), 'page-labels');
  assert.equal(first('使用罗马数字作为导航页码'), 'page-labels');
  assert.equal(first('table of contents'), 'contents-pages');
  assert.equal(first('把书签生成可点击目录页'), 'contents-pages');
  assert.equal(first('detect headings'), 'heading-bookmarks');
  assert.equal(first('给扫描后的 PDF 自动书签'), 'heading-bookmarks');
  assert.equal(first('printed contents'), 'printed-bookmarks');
  assert.equal(first('我想把纸面目录转书签'), 'printed-bookmarks');
  assert.equal(first('copy bookmarks to another PDF'), 'bookmark-transfer');
  assert.equal(first('新版本里迁移书签'), 'bookmark-transfer');
  assert.equal(first('export bookmarks'), 'bookmark-transfer');
  assert.equal(first('fill PDF from JSON'), 'form-data');
  assert.equal(first('导入表单数据'), 'form-data');
  assert.equal(first('import comments'), 'review-exchange');
  assert.equal(first('导出 PDF 批注'), 'review-exchange');
  assert.equal(first('merge form data into a spreadsheet'), 'form-responses');
  assert.equal(first('表单汇总到 Excel'), 'form-responses');
  assert.equal(first('mail merge PDF'), 'batch-fill');
  assert.equal(first('从表格批量填 PDF'), 'batch-fill');
  assert.equal(first('Bates numbering'), 'batch-numbering');
  assert.equal(first('多份PDF跨文件编号'), 'batch-numbering');
});

test('keeps photo assembly separate from exporting PDF page images', () => {
  const localizedDirections = {
    ar: ['تحويل JPG إلى PDF', 'تحويل PDF إلى JPG'],
    fr: ['convertir JPG en PDF', 'convertir PDF en JPG'],
    'pt-br': ['JPG para PDF', 'PDF para JPG'],
    'zh-hant': ['JPG 轉 PDF', 'PDF 轉 JPG'],
  };
  const pngDirections = {
    de: ['PNG in PDF umwandeln', 'Bilder in PDF umwandeln', 'PDF in PNG umwandeln'],
    fr: ['convertir PNG en PDF', 'convertir un PNG en PDF', 'convertir PDF en PNG'],
    ja: ['PNGをPDFに変換', 'PNGからPDFに変換', 'PDFをPNGに変換'],
    'pt-br': ['converter PNG para PDF', 'converter PNG em PDF', 'converter PDF para PNG'],
  };
  for (const locale of ['en', 'de', 'ja', ...Object.keys(localizedDirections)]) {
    const copy = locale === 'en' ? baseToolCopy(locale) : validateToolCopy(locale, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8')));
    const t = (_zh, en) => copy.messages[en] ?? en;
    const phrases = copy.searchTerms['jpg-to-pdf'] ?? [];
    const directions = localizedDirections[locale];
    assert.ok(directions ? phrases.includes(directions[0]) : phrases.length >= 2, locale);
    const exportTerms = { 'image-export': copy.searchTerms['pdf-to-png'], 'image-export-jpg': copy.searchTerms['pdf-to-jpg'] };
    const exactActionTerms = { ...exportTerms, 'photo-pdf': phrases };
    const actions = [...tools, { id: 'photo-pdf' }, { id: 'embedded-images' }];
    const [png, alternative, reversePng] = pngDirections[locale] ?? [];
    for (const query of new Set([...phrases, 'JPG to PDF', ...[png, alternative].filter(Boolean)])) {
      const guide = searchPublicToolPages(query, copy).results[0];
      assert.equal(guide?.id, 'jpg-to-pdf', query);
      assert.equal(toolPages[guide.id].input, 'photos');
      const matches = findPdfTools(actions, query, 'export', t, exactActionTerms);
      assert.equal(matches[0]?.id, 'photo-pdf', query);
      assert.ok(!matches.some(({ id }) => id === 'image-export'), query);
    }
    if (reversePng) {
      assert.equal(searchPublicToolPages(reversePng, copy).results[0]?.id, 'pdf-to-png', reversePng);
      const pngExport = findPdfTools(actions, reversePng, 'export', t, exactActionTerms)[0];
      assert.equal(pngExport?.id, 'image-export', reversePng);
      assert.equal(pngExport.initialFormat, undefined, reversePng);
    }
    if (locale === 'pt-br') {
      assert.ok(phrases.includes('PNG para PDF'), 'PNG para PDF');
      assert.ok(phrases.includes('Converter JPG para PDF'));
      assert.equal(copy.tools['jpg-to-pdf'][0], 'Converter JPG ou PNG para PDF');
      assert.match(copy.tools['jpg-to-pdf'][2], /JPG, JPEG, PNG, TIFF, WebP ou AVIF/u);
    }
    const pageImages = ['PDF to JPEG', 'PDF to PNG', ...(copy.searchTerms['pdf-to-jpg'] ?? [])];
    if (directions) pageImages.push(directions[1]);
    for (const query of new Set(pageImages)) {
      const result = findPdfTools(actions, query, 'export', t, exactActionTerms)[0];
      assert.equal(result?.id, 'image-export', query);
      assert.equal(result.initialFormat, query === 'PDF to PNG' ? undefined : 'jpg', query);
    }
    if (directions) {
      const [, reverse] = directions;
      assert.equal(searchPublicToolPages(reverse, copy).results[0]?.id, 'pdf-to-jpg', reverse);
      for (const control of [reverse, 'JPG PDF', 'PDF to PNG and JPG']) {
        assert.deepEqual(findPdfTools(actions, control, undefined, t, exactActionTerms),
          findPdfTools(actions, control, undefined, t, exportTerms), control);
      }
    }
  }
});

test('finds the existing fixed-form copy from the localized field-flattening guide terms', () => {
  const guide = 'flatten-pdf-form-fields';
  const actions = ['fixed-form', 'review-copy', 'forms', 'protection', 'print'].map((id) => ({ id }));
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (base === 'zh' ? zh : en);
    const terms = copy.searchTerms[guide];
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, id + ' ' + query);
      assert.equal(findPdfTools(actions, query, 'export', t, { 'fixed-form': terms })[0]?.id, 'fixed-form', id + ' ' + query);
    }
  }
});

test('finds the existing scan straightening action from localized guide terms', () => {
  const guide = 'straighten-pdf';
  const actions = ['straighten', 'organize-pages', 'page-crop', 'searchable', 'spread-split'].map((id) => ({ id }));
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(base) : validateToolCopy(id, JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const t = (zh, en) => copy.messages[en] ?? (base === 'zh' ? zh : en);
    const terms = copy.searchTerms[guide];
    for (const query of terms) {
      assert.equal(searchPublicToolPages(query, copy).results[0]?.id, guide, id + ' ' + query);
      assert.equal(findPdfTools(actions, query, undefined, t, { straighten: terms })[0]?.id, 'straighten', id + ' ' + query);
    }
  }
});

test('finds permission-aware PDF operations using phrases from the public audit', () => {
  const blocked = ['需要所有者密码', 'Requires the owner password'];
  const actions = [
    { id: 'remove-protection', disabled: blocked }, { id: 'protection' }, { id: 'preflight' }, { id: 'fixed-form' }, { id: 'privacy' },
    { id: 'document-properties' }, { id: 'export-text' }, { id: 'attachments' },
  ];
  const expected = [
    ['帮我去掉密码', 'remove-protection'], ['取消密码', 'remove-protection'], ['验证 PDF/A', 'preflight'],
    ['validate PDF/A', 'preflight'], ['扁平化 PDF 表单', 'fixed-form'],
    ['清除 PDF 隐私信息', 'privacy'], ['remove PDF metadata', 'privacy'], ['PDF 转 TXT', 'export-text'],
  ];
  for (const [phrase, id] of expected) assert.equal(findPdfTools(actions, phrase)[0]?.id, id, phrase);
  assert.equal(findPdfTools(actions, '去掉密码')[0].disabled, blocked);
  assert.deepEqual(findPdfTools(actions, 'convert to PDF/A'), []);
});

test('finds the watermark authoring action using the German guide wording', () => {
  const translate = (_, english) => germanCopy.messages[english] ?? english;
  for (const query of ['Wasserzeichen', 'Wasserzeichen hinzufügen']) {
    assert.equal(findPdfTools(tools, query, undefined, translate)[0]?.id, 'watermark', query);
  }
});

test('prioritizes short localized watermark queries over the broader cleanup tool', () => {
  for (const [locale, label] of [['fr', 'Filigrane'], ['ja', '透かし'], ['zh-hant', '浮水印']]) {
    const copy = JSON.parse(readFileSync(new URL('../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const translate = (_, english) => copy.messages[english] ?? english;
    assert.equal(findPdfTools(tools, label, undefined, translate)[0]?.id, 'watermark', locale);
  }
});

test('keeps signature marks, certificate signing and certificate verification distinct', () => {
  assert.equal(first('sign'), 'signature');
  assert.equal(first('签字'), 'signature');
  assert.equal(first('sign with a PFX certificate'), 'certificate-sign');
  assert.equal(first('用数字证书签署 PDF'), 'certificate-sign');
  assert.equal(first('帮我核验签名'), 'verify-signatures');
  assert.equal(first('我想验证 PDF 签名'), 'verify-signatures');
  assert.equal(first('ｖｅｒｉｆｙ signatures'), 'verify-signatures');
  assert.deepEqual(findPdfTools(tools, 'unknown spaceship'), []);
});

test('searches locked tools by name and filters the selected category', () => {
  const actions = tools.map((tool) => ({ ...tool, disabled: tool.id === 'word-export' ? ['限制', 'Restricted'] : null }));
  assert.ok(findPdfTools(actions, '').every(({ id }) => id !== 'word-export'));
  const [locked] = findPdfTools(actions, 'docx');
  assert.equal(locked.id, 'word-export');
  assert.equal(locked.disabled[1], 'Restricted');
  assert.equal(findPdfTools(actions, 'docx', 'organize').length, 0);
  assert.ok(findPdfTools(actions, '', 'export').every(({ group }) => group === 'export'));
  assert.deepEqual(findPdfTools(actions, '').slice(0, 4).map(({ id }) => id),
    ['organize-pages', 'signature', 'compress', 'table-extract']);
});

test('finds the booklet by its local title and requires eligible full-quality printing', () => {
  const actions = [{ id: 'print' }, { id: 'booklet' }];
  for (const { id, base } of webLocales) {
    const messages = id === base ? {} : JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')).messages;
    const t = (zh, en) => messages[en] ?? (base === 'zh' ? zh : en);
    if (id !== base) assert.ok(messages[bookletTitle[1]], id);
    assert.equal(findPdfTools(actions, t(...bookletTitle), 'export', t)[0]?.id, 'booklet', id);
  }
  assert.equal(findPdfTools(actions, 'print')[0]?.id, 'print');
  const info = { assembleAllowed: true, extractAllowed: true, highQualityPrint: true, encrypted: false };
  assert.equal(editorToolPermissions(info).booklet, true);
  for (const restricted of [{ highQualityPrint: false }, { encrypted: true }, { assembleAllowed: false }, { extractAllowed: false }]) {
    assert.equal(editorToolPermissions({ ...info, ...restricted }).booklet, false);
  }
  assert.equal(editorToolPermissions(info, { editableFields: [], review: false }).booklet, false);
});

test('uses the same editor permission rules for direct launches and in-editor tools', () => {
  const info = { extractAllowed: false, assembleAllowed: true, editAllowed: true, fillAllowed: true, annotateAllowed: false, encrypted: true };
  const permissions = editorToolPermissions(info);
  assert.equal(permissions['organize-pages'], true);
  for (const id of ['delete-pages', 'copy-pages', 'rotate-pages', 'insert-pages']) {
    assert.equal(permissions[id], true);
    assert.equal(editorToolPermissions({ ...info, assembleAllowed: false })[id], false);
    assert.equal(editorToolPermissions(info, { editableFields: [], review: true })[id], false);
  }
  assert.equal(permissions['replace-pages'], false);
  assert.equal(permissions['page-tables'], false);
  assert.equal(permissions['existing-table'], false);
  assert.equal(permissions['batch-replace'], false);
  assert.equal(permissions['page-labels'], false);
  assert.equal(permissions['contents-pages'], false);
  const ready = { ...info, encrypted: false, annotateAllowed: true };
  assert.equal(editorToolPermissions(ready)['batch-replace'], false);
  assert.equal(editorToolPermissions({ ...ready, extractAllowed: true })['batch-replace'], true);
  assert.equal(permissions.watermark, false);
  assert.equal(editorToolPermissions(ready).watermark, true);
  assert.ok(readerEditorTools.includes('page-tables'));
  assert.equal(editorToolPermissions({ ...ready, annotateAllowed: false })['page-tables'], true);
  assert.equal(editorToolPermissions({ ...ready, editAllowed: false })['page-tables'], false);
  assert.equal(editorToolPermissions(ready, { editableFields: [], review: true })['page-tables'], false);
  assert.equal(editorToolPermissions(ready, { editableFields: [], review: true }).watermark, false);
  assert.ok(readerEditorTools.includes('watermark'));
  assert.equal(editorToolPermissions(ready)['contents-pages'], true);
  assert.equal(editorToolPermissions({ ...ready, assembleAllowed: false })['contents-pages'], false);
  assert.equal(editorToolPermissions(ready, { editableFields: [], review: true })['contents-pages'], false);
  assert.equal(editorToolPermissions(ready)['heading-bookmarks'], false);
  const readable = { ...ready, extractAllowed: true };
  assert.ok(readerEditorTools.includes('existing-table'));
  assert.equal(editorToolPermissions(ready)['existing-table'], false);
  assert.equal(editorToolPermissions(readable)['existing-table'], true);
  assert.equal(editorToolPermissions({ ...readable, editAllowed: false })['existing-table'], false);
  assert.equal(editorToolPermissions(readable, { editableFields: [], review: true })['existing-table'], false);
  assert.equal(editorToolPermissions(readable)['heading-bookmarks'], true);
  assert.equal(editorToolPermissions({ ...readable, assembleAllowed: false })['heading-bookmarks'], false);
  assert.equal(editorToolPermissions(readable, { editableFields: [], review: true })['heading-bookmarks'], false);
  assert.equal(permissions['printed-bookmarks'], false);
  assert.equal(editorToolPermissions(ready)['printed-bookmarks'], false);
  assert.equal(editorToolPermissions(readable)['printed-bookmarks'], true);
  assert.equal(editorToolPermissions({ ...readable, assembleAllowed: false })['printed-bookmarks'], false);
  assert.equal(editorToolPermissions({ ...readable, encrypted: true })['printed-bookmarks'], false);
  assert.equal(editorToolPermissions(readable, { editableFields: [], review: true })['printed-bookmarks'], false);
  assert.equal(editorToolPermissions(ready)['bookmark-transfer'], false);
  assert.equal(editorToolPermissions(readable)['bookmark-transfer'], true);
  assert.equal(editorToolPermissions({ ...readable, assembleAllowed: false })['bookmark-transfer'], false);
  assert.equal(editorToolPermissions({ ...readable, encrypted: true })['bookmark-transfer'], false);
  assert.equal(editorToolPermissions(readable, { editableFields: [], review: true })['bookmark-transfer'], false);
  assert.equal(permissions['form-data'], true);
  assert.equal(editorToolPermissions(info, { editableFields: [] })['form-data'], false);
  assert.equal(editorToolPermissions({ ...info, extractAllowed: true }, { editableFields: [] })['form-data'], true);
  assert.equal(permissions['review-exchange'], false);
  assert.equal(permissions.attachments, true);
  assert.equal(permissions['attachment-add'], true);
  const extractOnly = { ...info, editAllowed: false, extractAllowed: true };
  assert.equal(editorToolPermissions(extractOnly).attachments, true);
  assert.equal(editorToolPermissions(extractOnly)['attachment-add'], false);
  assert.equal(editorToolPermissions({ ...extractOnly, extractAllowed: false, annotateAllowed: true })['attachment-add'], true);
  assert.equal(editorToolPermissions({ ...info, annotateAllowed: true }, { editableFields: [], review: true })['attachment-add'], false);
  assert.equal(permissions.links, false);
  assert.equal(editorToolPermissions({ ...info, annotateAllowed: true }).links, true);
  assert.equal(editorToolPermissions({ ...info, annotateAllowed: true }, { editableFields: [], review: true }).links, false);
  assert.equal(editorToolPermissions({ ...info, editAllowed: false }).attachments, false);
  assert.equal(editorToolPermissions(info, { editableFields: [], review: true }).attachments, false);
  assert.equal(editorToolPermissions({ ...info, extractAllowed: true }, { editableFields: [] }).attachments, true);
  assert.equal(editorToolPermissions({ ...info, annotateAllowed: true }, { editableFields: [], review: true })['review-exchange'], true);
  assert.equal(editorToolPermissions({ ...info, annotateAllowed: true }, { editableFields: [], review: false })['review-exchange'], false);
  assert.equal(editorToolPermissions({ ...info, extractAllowed: true }, { editableFields: [] })['review-exchange'], true);
  assert.ok(readerEditorTools.includes('review-exchange'));
  assert.equal(permissions['form-responses'], false);
  assert.equal(permissions['batch-fill'], true);
  assert.equal(editorToolPermissions(info, { editableFields: [3] })['batch-fill'], false);
  assert.equal(editorToolPermissions({ ...info, extractAllowed: true }, { editableFields: [] })['form-responses'], true);
  assert.equal(permissions['running-labels'], false);
  assert.equal(permissions['batch-numbering'], false);
  assert.equal(editorToolPermissions({ ...info, encrypted: false })['batch-numbering'], true);
  assert.equal(editorToolPermissions({ ...info, encrypted: false }, { editableFields: [] })['batch-numbering'], false);
  assert.equal(editorToolPermissions({ ...info, encrypted: false })['running-labels'], true);
  assert.equal(editorToolPermissions({ ...info, encrypted: false })['page-labels'], true);
  assert.equal(editorToolPermissions({ ...info, encrypted: false }, { editableFields: [] })['page-labels'], false);
  assert.equal(editorToolPermissions({ ...info, encrypted: false })['replace-pages'], true);
  assert.equal(editorToolPermissions({ ...info, encrypted: false, editAllowed: false })['replace-pages'], false);
  assert.equal(permissions['extract-pages'], false);
  assert.equal(permissions['split-pages'], false);
  const writableSpreads = { ...info, editAllowed: true, assembleAllowed: true, extractAllowed: true, encrypted: false };
  assert.equal(editorToolPermissions(writableSpreads)['spread-split'], true);
  assert.equal(editorToolPermissions({ ...writableSpreads, encrypted: true })['spread-split'], false);
  assert.equal(editorToolPermissions(writableSpreads, { editableFields: [] })['spread-split'], false);
  assert.equal(editorToolPermissions(writableSpreads)['page-crop'], true);
  for (const flag of ['assembleAllowed', 'extractAllowed', 'editAllowed']) {
    assert.equal(editorToolPermissions({ ...writableSpreads, [flag]: false })['page-crop'], false);
  }
  assert.equal(editorToolPermissions({ ...writableSpreads, encrypted: true })['page-crop'], false);
  assert.equal(editorToolPermissions(writableSpreads, { editableFields: [] })['page-crop'], false);
  assert.equal(editorToolPermissions(writableSpreads)['blank-pages'], true);
  assert.equal(editorToolPermissions({ ...writableSpreads, extractAllowed: false })['blank-pages'], false);
  assert.equal(editorToolPermissions({ ...writableSpreads, assembleAllowed: false })['blank-pages'], false);
  assert.equal(editorToolPermissions({ ...writableSpreads, encrypted: true })['blank-pages'], false);
  assert.equal(editorToolPermissions(writableSpreads, { editableFields: [] })['blank-pages'], false);
  assert.equal(editorToolPermissions(writableSpreads)['duplicate-pages'], true);
  assert.equal(editorToolPermissions({ ...writableSpreads, extractAllowed: false })['duplicate-pages'], false);
  assert.equal(editorToolPermissions({ ...writableSpreads, assembleAllowed: false })['duplicate-pages'], false);
  assert.equal(editorToolPermissions({ ...writableSpreads, encrypted: true })['duplicate-pages'], false);
  assert.equal(editorToolPermissions(writableSpreads, { editableFields: [] })['duplicate-pages'], false);
  assert.equal(permissions['page-images'], false);
  assert.equal(permissions['word-export'], false);
  assert.equal(permissions['image-export'], false);
  assert.equal(editorToolPermissions({ ...info, extractAllowed: true }, { editableFields: [] })['image-export'], true);
  assert.equal(permissions.straighten, false);
  assert.equal(permissions['photo-correct'], permissions.image);
  assert.equal(permissions.signature, false);
  assert.equal(permissions['detect-fields'], true);
  assert.ok(readerEditorTools.every((id) => Object.hasOwn(permissions, id)));
});

test('merges authorized documents, separates password removal from changing permissions and keeps old labels searchable', () => {
  const available = ['merge-pdf', 'organize-pages', 'remove-protection', 'protection', 'replace', 'text', 'signature', 'verify-signatures'].map((id) => ({ id }));
  for (const [query, target] of [['merge PDF', 'merge-pdf'], ['Combine PDFs', 'merge-pdf'], ['remove password', 'remove-protection'],
    ['unlock PDF', 'remove-protection'], ['PDF パスワード解除', 'remove-protection'], ['PDF entsperren', 'remove-protection'],
    ['إزالة كلمة المرور', 'remove-protection'], ['signer PDF', 'signature'], ['Replace original text', 'replace'], ['add password', 'protection']]) {
    assert.equal(findPdfTools(available, query)[0]?.id, target, query);
  }
  const plain = { encrypted: false, assembleAllowed: true, extractAllowed: true };
  assert.equal(editorToolPermissions(plain)['merge-pdf'], true);
  assert.equal(editorToolPermissions(plain)['remove-protection'], false);
  assert.equal(editorToolPermissions(plain, { editableFields: [] })['merge-pdf'], false);
  for (const change of [{ encrypted: true }, { assembleAllowed: false }, { extractAllowed: false }]) {
    assert.equal(editorToolPermissions({ ...plain, ...change })['merge-pdf'], false);
  }
});

test('distinguishes encryption-safe rewrite availability from actual permission bits', () => {
  const encrypted = { encrypted: true, editAllowed: true, annotateAllowed: true, assembleAllowed: true, extractAllowed: true };
  const required = encryptedPdfToolRequirements(encrypted, editorToolPermissions(encrypted));
  for (const id of ['running-labels', 'watermark', 'straighten', 'batch-numbering']) assert.equal(required.has(id), true, id);
  for (const id of ['word-export', 'table-extract', 'image-export', 'review']) assert.equal(required.has(id), false, id);
  const noEdit = { ...encrypted, editAllowed: false };
  const denied = encryptedPdfToolRequirements(noEdit, editorToolPermissions(noEdit));
  assert.equal(denied.has('watermark'), false);
  assert.equal(denied.has('straighten'), false);
});

test('opens each native review mark by localized label and keeps area highlighting separate', () => {
  const commands = readerEditorTools.map((id) => ({ id }));
  const labels = [
    ['highlight-text', '荧光标记', 'Highlight text'], ['underline', '下划线', 'Underline'],
    ['strikeout', '删除线', 'Strike through'], ['squiggly', '波浪线', 'Squiggly underline'],
    ['sticky-note', '便签', 'Sticky note'], ['highlight', '标亮区域', 'Highlight area'],
  ];
  for (const { id } of webLocales) {
    const messages = ['zh', 'en'].includes(id) ? {} : JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')).messages;
    const t = (zh, en) => id === 'zh' ? zh : messages[en] ?? en;
    for (const [command, zh, en] of labels) {
      const phrase = t(zh, en);
      assert.equal(findPdfTools(commands, phrase, 'review', t)[0]?.id, command, id + ' • ' + phrase);
    }
  }
  for (const [query, expected] of [['highlight', 'highlight-text'], ['高亮', 'highlight-text'], ['荧光笔', 'highlight-text'],
    ['highlight box', 'highlight'], ['框选高亮', 'highlight'], ['strikethrough', 'strikeout'], ['加便签', 'sticky-note'],
    ['surligner', 'highlight-text'], ['unterstreichen', 'underline'], ['ハイライト', 'highlight-text']]) {
    assert.equal(findPdfTools(commands, query)[0]?.id, expected, query);
  }
  for (const info of [{ annotateAllowed: true }, { annotateAllowed: false }]) {
    for (const policy of [null, { review: true, editableFields: [] }, { review: false, editableFields: [] }]) {
      const permissions = editorToolPermissions(info, policy);
      for (const [command] of labels) assert.equal(permissions[command], permissions.review);
    }
  }
});

test('offers the editable calendar date in all PDF tool languages under the native text permission', () => {
  const actions = readerEditorTools.map((id) => ({ id }));
  for (const { id } of webLocales) {
    const messages = ['zh', 'en'].includes(id) ? {} : JSON.parse(readFileSync(
      new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')).messages;
    const t = (zh, en) => id === 'zh' ? zh : id === 'en' ? en : messages[en];
    for (const term of [t('插入日期', 'Insert date'), t('日期', 'Date')]) {
      assert.ok(term?.trim(), id);
      assert.equal(findPdfTools(actions, term, null, t)[0]?.id, 'insert-date', id + ' ' + term);
    }
  }
  for (const term of ['签署日期', '今天日期', '插入今天日期', 'signing date', 'date stamp']) {
    assert.equal(findPdfTools(actions, term)[0]?.id, 'insert-date', term);
  }
  for (const info of [{ annotateAllowed: true }, { annotateAllowed: false }]) {
    for (const policy of [null, { review: true, editableFields: [] }, { review: false, editableFields: [] }]) {
      const permissions = editorToolPermissions(info, policy);
      assert.equal(permissions['insert-date'], permissions.text);
    }
  }
});

test('finds paths, stamps and initials in each supported PDF interface language', () => {
  const actions = readerEditorTools.map((id) => ({ id }));
  for (const { id, base } of webLocales) {
    const messages = id === base ? {} : JSON.parse(readFileSync(new URL('../src/app/locales/' + id + '.json', import.meta.url))).messages;
    const t = (zh, en) => messages[en] ?? (base === 'zh' ? zh : en);
    for (const [zh, en] of [['折线', 'Polyline'], ['多边形', 'Polygon'], ['引线标注', 'Callout'], ['云线', 'Cloud outline'],
      ['图章', 'Stamps'], ['自定义图章', 'Custom stamp'], ['姓名缩写', 'Initials']]) {
      if (id !== base) assert.ok(messages[en], id + ' · ' + en);
      const term = t(zh, en);
      assert.equal(findPdfTools(actions, term, 'review', t)[0]?.id, en === 'Initials' ? 'signature' : 'shape', id + ' · ' + term);
    }
  }
});

test('uses public tasks in both PDF workspaces and keeps page actions, conversion direction and password modes distinct', () => {
  const ids = [...new Set([...readerEditorTools, 'merge-pdf', 'photo-pdf', 'image-export', 'page-crop', 'straighten',
    'protection', 'remove-protection', 'compress', 'compare', 'word-export', 'running-labels', 'searchable', 'table-extract'])];
  const actions = ids.map(id => ({ id }));
  const tasks = {
    'rotate-pages': ['rotate', 'rotate PDF', 'pdf旋转'],
    'delete-pages': ['remove pages', 'remove pages from pdf', 'pdf删页'],
    'merge-pdf': ['pdf合并', 'merge pdf'],
    'split-pages': ['pdf拆分', 'split PDF'],
    compress: ['pdf压缩', 'PDF compressor'],
    compare: ['pdf对比', 'compare PDF'],
    watermark: ['pdf加水印', 'watermark PDF'],
    marks: ['remove watermark', 'Watermark and cleanup'],
    'photo-pdf': ['image to PDF', '图片转pdf', 'JPG en PDF', 'jpg a pdf', 'jpg pdf 変換', 'jpg pdf 변환', 'jpg в pdf', 'jpg ke pdf'],
    'word-export': ['pdf a word', 'pdf to word'],
    'remove-protection': ['去密码', 'pdf去密码', '取消pdf密码', 'remove password from PDF', 'enlever mot de passe pdf', 'hapus password'],
    protection: ['encrypt PDF', 'lock PDF', 'pdf加密', '给pdf设置密码', 'mit Passwort schützen', 'proteger con contraseña'],
  };
  for (const [id, queries] of Object.entries(tasks)) {
    for (const query of queries) {
      const matches = findPdfTools(actions, query);
      assert.equal(matches[0]?.id, id, query);
      if (id === 'photo-pdf') assert.ok(!matches.some(action => ['image', 'image-export'].includes(action.id)), query);
      if (id === 'remove-protection') assert.ok(!matches.some(action => action.id === 'protection'), query);
      if (id === 'protection') assert.ok(!matches.some(action => action.id === 'remove-protection'), query);
    }
  }
  for (const [query, format] of [['PDF to JPG', 'jpg'], ['PDF to PNG', undefined]]) {
    const matches = findPdfTools(actions, query);
    assert.equal(matches[0].id, 'image-export');
    assert.equal(matches[0].initialFormat, format);
    assert.ok(!matches.some(action => action.id === 'photo-pdf'));
  }
  const blocked = ['页面权限受限', 'Page editing is restricted'];
  const restricted = actions.map(action => action.id === 'rotate-pages' ? { ...action, disabled: blocked } : action);
  assert.equal(findPdfTools(restricted, 'rotate')[0]?.disabled, blocked);
  assert.ok(findPdfTools(actions, 'rotate', 'privacy').every(action => action.group === 'privacy'));
  assert.equal(editorToolPermissions({}).compress, true);
  assert.equal(editorToolPermissions({}, { editableFields: [] }).compress, false);
});
