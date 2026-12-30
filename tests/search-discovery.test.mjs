import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { baseToolCopy, searchPublicToolPages, validateToolCopy } from '../src/app/tool-copy.js';
import { searchHelp } from '../src/app/search-help.js';
import { latexSearchView, searchTask } from '../src/app/search-tasks.js';
import { findToolNameInPhrase, prepareToolQuery } from '../src/shared/tool-search.js';
import { searchResultHref, webLocales } from '../src/app/web-locales.js';
import { directoryTools } from '../src/latex/directoryTools.js';

const english = baseToolCopy('en');
const find = (input, copy = english) => searchPublicToolPages(input, copy);
const first = (input, copy) => find(input, copy).results[0]?.id;
const prepared = input => prepareToolQuery(input, new Set());

test('matches the intended template across scripts without matching an empty alias', () => {
  const names = ['IEEE', 'assignment', '作业', '课程作业', 'العربية', '日本語', '한국어', '€'];
  const findName = phrase => findToolNameInPhrase(phrase, names);
  assert.equal(findName('Where is my assignment?'), 'assignment');
  assert.equal(findName('我想做个课程作业'), '课程作业');
  assert.equal(findName('IEEE模板'), 'IEEE');
  assert.equal(findName('قالب العربية'), 'العربية');
  assert.equal(findName('日本語のテンプレート'), '日本語');
  assert.equal(findName('한국어 서식'), '한국어');
  assert.equal(findName('一些其他模板'), undefined);
  assert.equal(findName('reassignment'), undefined);
  assert.equal(findName('…'), undefined);
});

// Check both a local landing page and the English home page. A language
// change should localize the results without changing the intended action.
const phrases = {
  en: ['merge two PDFs into one', 'remove a page from PDF', 'watermark PDF online'],
  zh: ['PDF合并', '删除PDF中的一页', '给PDF加水印'],
  'zh-hant': ['PDF 合併', '刪除頁面', '加入浮水印'],
  fr: ['fusionner des PDF', 'supprimer pages pdf', 'filigrane PDF'],
  'es-es': ['unir PDF', 'eliminar páginas PDF', 'marca de agua'],
  'es-ar': ['combinar PDF', 'borrar páginas PDF', 'marca de agua PDF'],
  'pt-pt': ['juntar PDF', 'remover páginas PDF', 'marca d’água'],
  'pt-br': ['mesclar PDF', 'excluir páginas PDF', 'inserir marca d’água'],
  vi: ['ghép PDF', 'xóa trang PDF', 'chèn watermark PDF'],
  'fil-ph': ['pagsamahin PDF', 'tanggalin ang mga pahina', 'watermark PDF'],
  'ms-my': ['cantumkan PDF', 'padam halaman PDF', 'tanda air PDF'],
  ar: ['دمج ملفات PDF', 'حذف صفحات PDF', 'علامة مائية PDF'],
  de: ['PDF zusammenfügen', 'PDF Seiten löschen', 'PDF Wasserzeichen'],
  it: ['unire PDF', 'eliminare pagine PDF', 'filigrana PDF'],
  ja: ['PDFを結合', 'PDF ページ削除', 'PDF透かし'],
  ko: ['PDF 합치기', 'PDF 페이지 삭제', 'PDF 워터마크'],
  hi: ['PDF जोड़ें', 'PDF पेज हटाएं', 'PDF वॉटरमार्क'],
  id: ['gabung pdf', 'hapus halaman pdf', 'watermark pdf'],
  ru: ['объединить ПДФ', 'удалить страницы из PDF', 'водяной знак PDF'],
  th: ['รวมไฟล์ PDF', 'ลบหน้า PDF', 'ลายน้ำ PDF'],
  tr: ['PDF birleştir', 'PDF sayfa sil', 'PDF filigran'],
  nl: ['PDF samenvoegen', 'PDF pagina’s verwijderen', 'watermerk PDF'],
  pl: ['połącz PDF', 'usuń strony PDF', 'znak wodny PDF'],
  uk: ['об’єднати PDF', 'видалити сторінки PDF', 'водяний знак PDF'],
  bn: ['PDF একত্রিত করুন', 'PDF পৃষ্ঠা মুছুন', 'PDF ওয়াটারমার্ক'],
  fa: ['ادغام PDF', 'حذف صفحه PDF', 'واترمارک PDF'],
  ur: ['PDF ضم کریں', 'PDF صفحات حذف کریں', 'PDF واٹر مارک'],
  he: ['מיזוג PDF', 'מחיקת עמודים PDF', 'סימן מים PDF'],
  sw: ['unganisha PDF', 'futa kurasa PDF', 'alama ya maji PDF'],
  ta: ['PDF ஒன்றிணை', 'PDF பக்கங்களை நீக்கு', 'PDF நீர்க்குறி'],
};

test('the same local tasks work in the workspace matcher and the public directory in every language', async () => {
  for (const { id, base } of webLocales) {
    const local = id === base ? baseToolCopy(id) : validateToolCopy(id,
      JSON.parse(await readFile(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    const targets = ['merge-pdf', 'delete-pdf-pages', 'add-watermark-to-pdf'];
    for (const [index, query] of phrases[id].entries()) {
      assert.equal(searchTask(prepared(query), query), targets[index], query);
      for (const copy of [english, local]) assert.equal(first(query, copy), targets[index], query);
    }
    for (const [query, tool] of [['LaTeX → DOCX', 'latex-zip-to-pdf'], ['PDF to PPTX', 'pdf-to-png']]) {
      const result = find(query, local);
      assert.deepEqual(result.results, [], query);
      const help = searchHelp(result.unsupported, id, query);
      assert.equal(help.tool, tool);
      assert.ok(local.tools[tool][0]);
      if (id !== 'en') assert.notEqual(help.message, searchHelp(result.unsupported, 'en', query).message);
    }
  }
});

test('format pairs retain direction even for short, non-English or unspaced queries', () => {
  for (const [expected, queries] of [
    ['jpg-to-pdf', ['jpg en pdf', 'jpg a pdf', 'jpg в pdf', 'jpg ke pdf', 'PNG → PDF', 'PDF ← JPG', 'JPEG2PDF',
      'pdf from photos', '圖片轉PDF', '多张图片合成 PDF', '画像からPDF', 'jpg pdf 変換', 'jpg pdf 변환', 'jpg को pdf में बदलें']],
    ['pdf-to-jpg', ['pdf to image', 'PDFから画像', 'PDF to JPEG', 'JPG from PDF', 'PDF转图片', 'PDF导出图片']],
    ['pdf-to-png', ['PNG ← PDF', 'PDFをPNGに変換', 'PDF轉PNG']],
    ['image-converter', ['jpg to png', 'png en webp', 'webp a jpg']],
    ['pdf-to-word', ['pdf a word', 'PDF ワード 変換', 'PDF转成可编辑word', 'word from pdf']],
    ['pdf-to-excel', ['PDF 엑셀 변환', 'pdf в excel', 'pdf转excel']],
    ['excel-to-csv', ['excel в csv', 'excel csv çevir', 'エクセル csv 変換']],
    ['csv-to-excel', ['CSV в Excel', 'CSV 엑셀 변환', 'XLSX ← CSV']],
    ['latex-word-import', ['word to latex', 'LaTeX from Word']],
    ['latex-zip-to-pdf', ['LaTeX to PDF', 'latex转pdf']],
    ['extract-images-from-pdf', ['export images from PDF', 'extract embedded images from PDF']],
  ]) for (const query of queries) assert.equal(first(query), expected, query);
  for (const query of ['PDF a Word', 'word', 'Word PDF']) {
    assert.ok(find(query).results.every(({ id }) => !['protect-pdf', 'unlock-pdf'].includes(id)), query);
  }
  for (const query of ['LaTeX to Word', 'Word from LaTeX', 'LaTeX转Word', 'LaTeX → DOCX']) {
    assert.equal(find(query).unsupported, 'latex-to-word', query);
  }
});

test('distinguishes password removal from protection and preserves specialised PDF actions', () => {
  for (const [expected, queries] of [
    ['unlock-pdf', ['remove password from PDF', 'unlock PDF', '去掉PDF密码', 'PDF去密码', '取消 PDF 密码',
      'PDF パスワード 解除', 'PDF Passwort entfernen', 'quitar contraseña pdf', 'enlever mot de passe pdf', 'hapus password']],
    ['protect-pdf', ['encrypt PDF', 'lock PDF', 'password protect PDF', '给PDF设置密码', 'PDF加密', 'PDF mit Passwort schützen', 'PDF 암호 설정']],
    ['compare-pdf', ['PDF对比', 'compare two PDFs', 'PDF差分', 'PDF vergleichen']],
    ['rotate-pdf', ['rotate', 'rotate pages', 'pdf旋转保存', 'PDF 回転']],
    ['add-image-to-pdf', ['insert image in PDF', 'PDF加图片']],
    ['add-text-to-pdf', ['insert text in PDF', 'PDF添加文字']],
    ['fill-pdf', ['fill and sign PDF', 'PDF填写表单']],
    ['json-formatter', ['JSON pretty print', 'json美化', 'json压缩']],
    ['diagram-editor', ['free flowchart maker', '在线画流程图', 'フローチャート作成', 'Mermaid mindmap', 'Gantt chart', 'Mermaid timeline']],
    ['latex-templates', ['thesis template', '毕业论文模板', '論文模板', 'LaTeX thesis template']],
  ]) for (const query of queries) assert.equal(first(query), expected, query);
  assert.notEqual(first('remove watermark'), 'add-watermark-to-pdf');
  assert.notEqual(first('remove blank PDF pages'), 'delete-pdf-pages');
  assert.notEqual(first('verify PDF signature'), 'sign-pdf');
});

test('MCP setup searches link to the same English guide from every public locale and the editor', async () => {
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) :
      JSON.parse(await readFile(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    for (const [query, section] of [
      ['MCP', 'connect'], ['Claude', 'claude'], ['ChatGPT', 'chatgpt'], ['Grok', 'grok'],
      ['Claude Code', 'claude-code'], ['Grok Build', 'grok-build'], ['OpenAI Codex', 'codex'],
      ['GitHub Copilot', 'vscode'], ['Cursor', 'cursor'], ['Gemini CLI', 'gemini'], ['Mistral', 'mistral'],
      ['Perplexity', 'perplexity'], ['Windsurf', 'windsurf'], ['Antigravity', 'antigravity'], ['Other MCP clients', 'other'],
    ]) {
      const { results, fragment } = searchPublicToolPages(query, copy, undefined, id);
      const [guide] = results;
      assert.equal(guide.id, 'latex-mcp', id + ' ' + query);
      assert.ok(guide.name.includes('LaTeX MCP guide'));
      assert.equal(guide.name.includes('(English)'), id !== 'en');
      assert.equal(searchResultHref(guide.id, id) + fragment, './latex-mcp/#' + section);
      const [item] = directoryTools(query, copy, id);
      assert.equal(item.href, '../latex-mcp/#' + section);
      assert.equal(item.displayLabel, guide.name);
      assert.equal(find('MCP + ' + query, copy).fragment, '#' + section);
    }
  }
});

test('client names and connection queries accept punctuation, casing and local phrasing', () => {
  for (const [section, queries] of [
    ['connect', ['LaTeX MCP', 'latexmcp', 'Model Context Protocol', '模型上下文协议', 'Protocole de contexte du modèle',
      'protocolo de contexto del modelo', 'モデルコンテキストプロトコル', 'بروتوكول سياق النموذج']],
    ['chatgpt', ['gPt', 'OpenAI', 'Chat GPT', 'le Chat GPT', 'ChatGPTmcp', 'Conectar ChatGPT', 'ربط ChatGPT', '如何连接ChatGPT']],
    ['claude-code', ['Claude-Code MCP', 'ClaudeCode', 'Claude Codeの接続方法']],
    ['claude', ['Connecter Claude à FellowEra', 'CLAUDE.AI', '克劳德', 'Anthropic', 'MCPClaude']],
    ['codex', ['OpenAI Codex CLI', '添加Codex服务器']],
    ['vscode', ['Copilot Chat', 'vs code', 'Visual Studio Code', 'vScOdE MCP']],
    ['grok', ['xAI', 'Grokの設定']], ['gemini', ['Gemini', 'GeminiCLI']],
    ['mistral', ['Le Chat', 'Mistral AI']], ['other', ['Other apps', '其他MCP客户端', 'autres clients MCP']],
  ]) for (const query of queries) assert.equal(find(query).fragment, '#' + section, query);
  for (const query of ['mouse cursor', 'cursor in PDF', 'precursor', 'compression', 'other', 'OpenAIr', 'gptx']) {
    assert.notEqual(first(query), 'latex-mcp', query);
  }
});

test('AI review and collaboration search results carry the corresponding workbench view', () => {
  for (const [view, queries] of [
    ['review', ['AI review', 'LaTeX review', 'AI 审稿']],
    ['collaboration', ['collaborate', 'share LaTeX project', 'LaTeX 协作']],
    ['overleaf', ['Import Overleaf ZIP', 'Overleaf']],
  ]) for (const query of queries) {
    const result = find(query).results[0];
    assert.equal(result.id, 'latex-workbench', query);
    assert.equal(result.view, view, query);
    assert.equal(latexSearchView(prepared(query)), view, query);
  }
});

test('short task queries open the same workflows as the complete names', () => {
  const pages = {
    'remove-pdf-metadata': ['metadata', 'pdf metadata', 'remove metadata from PDF'],
    'add-pdf-bookmarks': ['bookmarks', 'PDF bookmarks', 'add bookmarks'],
    'add-pdf-table-of-contents': ['table of contents'],
    'straighten-pdf': ['straighten', 'deskew', 'deskew PDF'],
    'create-pdf-booklet': ['booklet', 'PDF booklet'],
    'extract-pdf-attachments': ['attachments', 'PDF attachments'],
    'remove-blank-pdf-pages': ['blank pages'], 'insert-pdf-pages': ['insert pages'],
    'replace-pdf-pages': ['replace pages'], 'extract-images-from-pdf': ['extract images'],
    'flatten-pdf-annotations': ['flatten annotations'], 'resize-pdf-pages': ['A4'],
    'pdf-viewer': ['open PDF'], 'split-pdf-spreads': ['split spreads'],
    'jpg-to-pdf': ['TIFF', 'convert TIFF to PDF', 'TIF → PDF', 'TIFF 转 PDF', 'PDF from TIFF'],
    'organize-pdf': ['reverse page order'], 'compress-pdf': ['grayscale PDF'],
  };
  for (const [id, terms] of Object.entries(pages)) for (const term of terms) assert.equal(first(term), id, term);
  assert.notEqual(first('PDF to TIFF'), 'jpg-to-pdf');
  assert.equal(find('duplicate pages').choose, true);
  assert.deepEqual(find('duplicate pages').results.map(hit => hit.id), ['copy-pages-within-one-pdf', 'remove-duplicate-pdf-pages']);
});

test('PDF workspace links preserve the intended tool across search surfaces and languages', async () => {
  const { pdfEntryAction } = await import('../src/app/pdf-directory.js');
  const { pdfToolLabel, findPdfTools } = await import('../src/pdf/tool-catalog.js');
  for (const name of ['print', 'download', 'share', 'save-local-file', 'constructor', 'privacy&extra=1']) {
    assert.equal(pdfEntryAction('#tool=' + name), undefined);
  }
  const search = {
    privacy: ['check PDF privacy', '检查 PDF 隐私'], 'sticky-note': ['sticky note', '便签'],
    'verify-signatures': ['verify signature'], 'highlight-text': ['highlight pdf'],
    'certificate-sign': ['sign with a certificate'], 'heading-bookmarks': ['create bookmarks from headings'],
    'review-exchange': ['export comments'], 'detect-fields': ['detect form fields'], links: ['edit PDF links'],
    preflight: ['check PDF delivery'], repair: ['repair PDF', 'fix corrupted PDF'],
    marks: ['remove watermark', 'remove watermark from PDF', 'PDF去水印', '刪除浮水印', 'PDF 透かしを削除',
      'Wasserzeichen entfernen', 'إزالة العلامة المائية', 'quitar marca de agua', 'supprimer le filigrane'],
  };
  for (const [id, terms] of Object.entries(search)) {
    for (const term of terms) {
      const { results, fragment } = find(term);
      assert.equal(results[0]?.id, 'pdf-editor', term);
      assert.equal(pdfEntryAction(fragment), id, term);
      assert.equal(directoryTools(term, english, 'en')[0]?.href, '../pdf-editor-en.html#tool=' + id, term);
    }
  }
  for (const { id, base } of webLocales) {
    const local = id === base ? baseToolCopy(id) :
      JSON.parse(await readFile(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    const t = (zh, en) => local.messages[en] ?? (id === 'zh' ? zh : en);
    for (const action of Object.keys(search)) {
      const label = pdfToolLabel(action, t);
      const { results, fragment } = find(label, local);
      assert.equal(results[0]?.name, label, id + ' ' + label);
      assert.equal(fragment, '#tool=' + action, id + ' ' + label);
    }
    assert.equal(findPdfTools([{ id: 'watermark' }, { id: 'marks' }], 'remove watermark from PDF', undefined, t)[0]?.id, 'marks');
  }
});

test('title fragments are a fallback, never an instruction to start a different workflow', () => {
  for (const [query, id] of [
    ['booklet for printing', 'create-pdf-booklet'], ['files attach', 'attach-files-to-pdf'],
    ['embedded images', 'extract-images-from-pdf'], ['clickable contents', 'add-pdf-table-of-contents'],
    ['pages keep bookmarks', 'replace-pdf-pages'],
  ]) {
    assert.equal(first(query), id, query);
    assert.equal(find(query).choose, true, query);
  }
  assert.notEqual(first('duplicate PDF pages'), 'remove-duplicate-pdf-pages');
  assert.notEqual(first('PDF to JPG'), 'jpg-to-pdf');
});

test('every PDF command title resolves to the right workflow in all 30 locales', async () => {
  const { pdfToolLabel } = await import('../src/pdf/tool-catalog.js');
  const { toolPages } = await import('../src/app/tool-pages.js');
  const routes = new Map();
  for (const [page, { group, action }] of Object.entries(toolPages)) {
    if (group === 'pdf' && action && !['attachment-add', 'image-export-jpg', 'privacy-metadata'].includes(action)) {
      routes.set(action, page);
    }
  }
  for (const [action, page] of Object.entries({
    'photo-pdf': 'jpg-to-pdf', 'merge-pdf': 'merge-pdf', 'batch-numbering': 'pdf-bates-numbering',
    'image-export': 'pdf-to-jpg', 'recognize-page': 'ocr-pdf', 'copy-text': 'pdf-to-text',
    select: 'pdf-editor', pages: 'organize-pdf', 'save-local-file': 'pdf-editor',
  })) routes.set(action, page);
  // The viewer is the destination for user-driven or stateful commands.
  for (const action of ['print', 'share', 'download', 'view-pages', 'previous-view', 'next-view',
    'expand-reading-space', 'exit-reading-space']) routes.set(action, 'pdf-viewer');
  for (const action of [
    'repair', 'privacy', 'preflight', 'marks', 'verify-signatures', 'certificate-sign',
    'heading-bookmarks', 'printed-bookmarks', 'bookmark-transfer', 'add-blank-page',
    'review-exchange', 'review', 'ink', 'highlight-text', 'highlight', 'sticky-note',
    'underline', 'strikeout', 'squiggly', 'draw-line', 'draw-arrow', 'shape', 'insert-date',
    'photo-correct', 'design', 'detect-fields', 'form-data', 'form-reset', 'links', 'table',
    'page-tables', 'existing-table', 'view-bookmarks', 'view-thumbnails', 'view-layers', 'reading',
  ]) routes.set(action, 'pdf-editor#tool=' + action);
  assert.equal(routes.size, 99);
  for (const { id, base } of webLocales) {
    const copy = id === base ? baseToolCopy(id) :
      JSON.parse(await readFile(new URL('../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    for (const [action, target] of routes) {
      const label = pdfToolLabel(action, t);
      const { results, fragment } = find(label, copy);
      assert.equal(results[0]?.id + (fragment ?? ''), target, id + ' ' + action + ' ' + label);
    }
  }
});

test('print and review phrases do not collide with page numbering or manuscript review', () => {
  for (const q of ['PDF print', 'print a PDF', 'print preview', 'PDF 打印', '列印 PDF', 'imprimir PDF', 'PDF drucken']) {
    assert.equal(first(q), 'pdf-viewer', q);
    assert.equal(find(q).fragment, undefined);
  }
  for (const q of ['PDF review', 'review and comment', 'comment on PDF']) {
    assert.equal(first(q), 'pdf-editor', q);
    assert.equal(find(q).fragment, '#tool=review', q);
  }
  for (const q of ['review copy', 'create PDF review copy', '审阅副本']) {
    assert.equal(first(q), 'flatten-pdf-annotations', q);
  }
  assert.equal(first('LaTeX review'), 'latex-workbench');
  assert.equal(first('print booklet'), 'create-pdf-booklet');
});

test('typed uppercase and decomposed tool names match the displayed mixed-case title', () => {
  const names = ['Seitengröße', 'Μέγεθος', 'Résumé'];
  assert.equal(findToolNameInPhrase('SEITENGRÖSSE anpassen', names), names[0]);
  assert.equal(findToolNameInPhrase('μέγεθοσ', names), names[1]);
  assert.equal(findToolNameInPhrase('Re\u0301sume\u0301', names), names[2]);
});

test('matches Turkish tool names after a visitor types or pastes capitals', async () => {
  const copy = JSON.parse(await readFile(new URL('../src/app/locales/tr.json', import.meta.url), 'utf8'));
  for (const label of ['PDF eklerini çıkarma', 'PDF EKLERİNİ ÇIKARMA', 'PDF EKLERINI CIKARMA']) {
    assert.equal(first(label, copy), 'extract-pdf-attachments', label);
  }
});
