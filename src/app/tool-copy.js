import { pdfDirectoryIndex } from './pdf-directory.js';
import { mcpGuideLabel } from './privacy-policy.js';
import { conciseSearchText, latexSearchView, pdfShortcut, searchTask } from './search-tasks.js';
import { converterIntent } from './converter-intent.js';
import { siteBrand, publicSiteName as siteName } from '../shared/site-name.js';
import { compressionTarget } from '../pdf/compression-target.js';
import { normalizeDigits } from '../shared/locale-number.js';
import { prepareToolQuery, toolNameScorer } from '../shared/tool-search.js';
import { worksheetConversion } from './worksheet-intent.js';
import { directoryCopy, embeddedImageQueries, toolGroups, toolPages } from './tool-pages.js';

export { siteBrand, siteName };

const siteCopy = {
  language: ['选择语言', 'Choose language'],
  workspaces: ['工作区', 'Workspaces'],
  instructions: ['使用步骤', 'How to use this tool'],
  related: ['相关工具', 'Related tools'],
  privacy: ['文件在你的浏览器内处理。', 'File processing runs in your browser.'],
  script: ['开启 JavaScript 后即可打开并处理本地文件。', 'Enable JavaScript to open and process local files.'],
  loadError: ['语言资源加载失败。', 'The translation could not load.'],
  retry: ['重试', 'Retry'],
  fallbackNotice: ['部分工作台操作仍使用简体中文。', 'Some workspace controls still use English.'],
};

export const pdfTextExportStep = [
  '如果 PDF 允许提取文字，请在「{tools}」中选择「{export}」，把各页的可选文字保存为 UTF-8 TXT 文件。扫描件没有文字层时，请先在「{related}」中打开「{ocr}」，创建可搜索的 PDF。',
  'If the PDF allows text extraction, open “{tools}” and choose “{export}” to save its selectable text from all pages as a UTF-8 TXT file. For scans without a text layer, use “{ocr}” under “{related}” to create a searchable PDF first.',
];

export const jsonlColumnExportStep = [
  '两种范围都支持 CSV 或 XLSX。在「{columns}」中填写字段路径，例如 {field}。复制的字段位置（如 {location}）以原始记录编号开头。导出该字段时填写 {pointer}。',
  'For CSV or XLSX in either scope, use “{columns}” to select fields by path, such as {field}. A copied field location such as {location} starts with the original record number. Use {pointer} for that column.',
];

export const latexReviewGuide = [
  '打开项目后，通过「离线审阅」下载可分享的审阅 ZIP。',
  'After opening a project, use Offline review to download a review ZIP you can share.',
];

const signatureVerificationQueries = [
  ['检查PDF证书签名是否有效', '比较已签名版本和当前 PDF'],
  ['verify PDF digital signature online', 'compare signed version to current PDF'],
];

const embeddedImageQueryKey = embeddedImageQueries[1].join('|');
export const signatureVerificationQueryKey = signatureVerificationQueries[1].join('|');
const formResetQueryKey = 'reset PDF form fields to default values|restore PDF form field defaults';

// These strings are required for every translated public entry and its common workspace controls.
export const shellMessages = [
  // These labels and aliases are needed before the full workspace is loaded.
  'For .xls or .ods, save an .xlsx copy with a free app such as LibreOffice.',
  'Combined document', 'Move pages', 'Move selected pages', 'Find PDF text',
  embeddedImageQueryKey, formResetQueryKey,
  '{count} empty or oversized files were left out.',
  'PDF attachments', 'Search attachments', 'No attachments', 'Download file', 'Open spreadsheet',
  'This PDF restricts downloading and previewing attachments.',
  pdfTextExportStep[1],
  jsonlColumnExportStep[1],
  'Export a cell range as PDF',
  'Choose the worksheet.',
  'In {export}, select PDF and {range}. Enter a range such as {example} in {address}, then choose {download}. You can also select {view} or {sheet}.',
  'Open the PDF and choose {mode}. Top-level bookmarks set the chapter boundaries, so sections marked by child bookmarks stay with their chapters. Any pages before the first chapter go into a separate {opening} PDF in the ZIP.',
  'Documents', 'Diagram Studio', 'Workspaces', 'Workspace guide', 'On-device processing', 'LaTeX workbench', 'Browse LaTeX templates',
  'Open LaTeX workbench',
  'More', 'File Security', 'Link tools',
  'Open in a new tab', 'Sign in', 'Open file', 'Open drawing file', 'Import file', 'Paste text', 'Choose a local file', 'Choose a file',
  'Download source ZIP', 'Offline review', 'Send a review ZIP', 'Download request ZIP',
  latexReviewGuide[1],
  "Recipients can edit the review ZIP offline after FellowEra has cached the required compiler resources. Review returned changes here.",
  "Download return ZIP",
  "Review returned changes",
  "Send the sources and assets. Returned changes are compared with this exact version.",
  "Package your changes, assets and comments so the author can review them one at a time.",
  "Include current review comments",
  "Keep the original ZIP to compare the return on another device.",
  "Reviewer name (optional)",
  "Return ZIP downloaded. Send it back to the original author.",
  "Review ZIP downloaded. The original version was saved on this device.",
  "Review ZIP downloaded. Keep this original ZIP to compare the returned changes.",
  "Offline review copy",
  "Review copy",
  "Send the return ZIP to the author when ready.",
  "Choose return ZIP",
  "Choose original request ZIP",
  "Choose the reviewer’s return ZIP, then decide which changes to use.",
  "Open return ZIP",
  "The original version is missing in this project. Choose the request ZIP you sent to compare it on this device.",
  "Open as a copy",
  "Open original request ZIP",
  "Reading the review package…",
  "Choose a different return ZIP",
  "Review summary",
  "Returned review",
  "Could not read the ZIP. Choose another file or ask for a new copy.",
  "Choose the return ZIP downloaded from the review copy.",
  "This ZIP does not match the original review request. Choose the exact ZIP you sent.",
  'Storage unavailable', 'Download draft ZIP', 'This tab can no longer save the draft. Download a draft ZIP to keep a copy.',
  'Convert files',
  'Back up shapes and templates', 'Imported into the local shape and template library.',
  'Another tab changed this project.', 'An editable download is available.',
  'Choose PDF', 'Choose PDFs', 'Choose files to merge', 'Choose JSON file', 'Choose JSONL/NDJSON file', 'Choose Excel file',
  'Choose CSV or TSV file', 'Paste JSON', 'Paste JSONL/NDJSON', 'Try an example', 'Draw a diagram',
  'PDF Editor', 'Merge PDFs', 'Split PDF', 'Compress PDF', 'PDF to Word', 'Sign PDF', 'Fill form', 'Organize pages',
  'Live collaboration', 'Import from Overleaf', 'Photos to PDF', 'Compress multiple PDFs', 'Number multiple PDFs',
  'Collect form responses', 'Fill PDF from spreadsheet',
  'Opening document', 'Preparing records', 'Cancel opening', 'Drop to open', 'Close file', 'Close workbook',
  'File closed.', 'Download copy', 'Unsaved changes', 'Discard unsaved changes?', 'Keep editing', 'Discard changes',
  'Download a copy first if you want to keep your edits.', 'Shortcuts', 'Cancel', 'Done', 'Close', 'Retry',
  'Could not open file', 'Retry opening file', 'Dismiss file message', 'Open one document at a time.',
  'Could not open the example {name}.',
  'Could not open {name}. The previous PDF is still open. Choose a complete PDF to try again.',
  'The file is not a complete, valid PDF. Choose another PDF.',
  'Choose PDFs, photos or worksheets to combine.', 'Cell values', 'Raw values', 'Displayed values', 'Save the file as an XLSX copy in Excel and try again.',
  'Choose a CSV or TSV file.', 'Choose a PDF with at least two pages to split.',
  'Choose a nonempty range with up to {characters} characters per cell for PDF export.',
  'Paste a document', 'Content format', 'Pasted content', 'Auto-detect', 'Spreadsheet', 'Open pasted content',
  'Reading font size', 'Increase reading font size', 'Decrease reading font size', 'Undo edit', 'Redo edit',
  'Open PDF', 'Enter password', 'Password', 'Unlock', 'This PDF has no password. You can use it as it is.',
  'Cancel opening file', 'Pasted document format', 'Unlock PDF', 'PDF password', 'Incorrect password. Try again.',
  'File reading progress', 'Files are processed on your device', 'Downloaded copies stay where you save them.',
  'This browser can store the current PDF, JSON or JSONL and confirmed changes on this device to restore them when you refresh the same tab.',
  'Close the file to remove its recovery copy. Recovery is available for one day after the last update.',
  'Diagram Studio saves its projects and assets in this browser’s local storage.',
  'Keyboard shortcuts', 'Find in document', 'Find PDF tools', 'Paste into workspace', 'Close dialog',
  'Scope', 'Entire file', 'File format', 'CSV · Spreadsheet', 'Columns · One field per line, or leave empty',
  'Creating download…', 'Stop', 'Downloaded {name}', 'Current selection',
  'Download requested for {name}. Check your browser downloads.', 'Skipped records ({count}).',
  'Download another format', 'Create download', 'JSON · Indented', 'JSON · Compact', 'Format JSON',
  'Search tools', 'Indentation', 'Formatted result', 'Fold line', 'Unfold line', 'Fill on the page',
  'Add one more file to combine.', 'You can also drop files on this page.', '{count} more columns available',
  'After opening a file, go to {action} and choose {formats}.',
  'Open a drawing file such as {examples} or a saved local drawing. Choose {formats} from {action}.',
  'Generate JSON Schema', 'Create a starter JSON Schema from the selected JSON.', 'Generating JSON Schema…',
  'Download this PDF', 'Downloaded PDF.', 'Download figure', 'Download full image', 'Download source file',
  'Share source PDF', 'Redaction marks pending', 'This working copy still contains the content marked for redaction.', 'Review redacted copy',
  'Preview worksheet pages', 'Worksheet print preview',
  'Worksheet orientation', 'Automatic', 'Portrait', 'Landscape',
  'Repeat first row on each page', 'Choose cells within this worksheet.',
  'Include kept originals in the ZIP',
  'Figure panels', 'Exact bounds', 'Left edge', 'Top edge', 'Panel width', 'Panel height', 'Apply panel changes',
  'Figure width', 'Width (mm)', '85 mm · Single column', '180 mm · Double column', 'Custom print width', 'Drawing size',
  'DXF 2010 · UTF-8 text and exact colors',
  'Copy image', 'Clipboard access is unavailable. Download and insert the PNG.',
  'Copy block', 'Paste block', 'Block copied in this drawing workspace. Choose {paste} to insert it.',
  'Drawing evidence', 'The review could not open.', 'Opening review…', 'Opening Diagram Studio…',
  'Diagram Studio could not load.',
  'Back to PDF', 'Return to workbook', 'Example', 'Drawing stays on this device',
  'Paste new content', 'Open documents', 'Reading view',
  'This JSON needs a repair', 'Detected multiple JSONL records', 'Reading original text…', 'Suggested draft · You can edit it', 'Editable original text',
  'Suggest a repair', 'Compare with original text', 'Open as JSONL', 'Open revised copy',
  'Open PDF, Excel, CSV, JSON or JSONL. Find editing, search and download controls below the file heading.',
  'Start or resume a local drawing. Use Shapes and Templates for artwork. Import pictures, worksheet windows, tldraw (.tldr), Excalidraw, Visio, diagrams.net, Markdown, Mermaid or GraphML files. Paste a Markdown outline or Mermaid flowchart in Build from text.',
  'Save and export drawings',
  'Download an editable drawing to reopen it in FellowEra. Use PPTX for editable slides or a transparent PNG to insert as a picture.',
  'Open in a separate tab to start from a template, manage your source files, compile in the browser and download the PDF.',
  '{count} pages', '{count} worksheet', '{count} worksheets', '{count} records', '{count} branches',
  'The reader could not load. You can try opening “{name}” again.', 'Download {name} first if you want to keep its edits.',
];

function localizedRecord(source, index) {
  return Object.fromEntries(Object.entries(source).map(([key, text]) => [key, text[index]]));
}

const toolSearchStopWords = new Set(['a', 'an', 'the', 'to']);
// A text lookup should never default to a replace operation. Keep OCR,
// replacement and comparison queries on their own existing paths.
const findWords = new Set([
  'pdf', 'search', 'find', 'finder', 'for', 'in', 'of', 'all', 'pages', 'inside', 'within', 'one', 'document', 'file',
  'text', 'word', 'words', 'phrase', 'reference', 'number', 'keyword', 'online', 'free', 'specific', 'exact', 'look',
  'by', 'this', 'my', 'invoice', 'order', 'postcode', 'date', 'how', 'do', 'can', 'i',
]);
const multiFileWords = new Set([
  'pdfs', 'files', 'documents', 'multiple', 'across', 'many', 'several', 'folder', 'batch', 'two', 'open', 'at', 'once', 'entire',
]);

const portugueseFindWords = new Set([
  'pesquisar', 'procurar', 'localizar', 'encontrar', 'pesquisa', 'como', 'atalho', 'no', 'num', 'em', 'um', 'uma',
  'alguma', 'ficheiro', 'texto', 'nome', 'palavra', 'palavras', 'chave', 'frase', 'pdf', 'online',
]);

// Match whole instructions. Removing a duplicate page and duplicating a
// page are different operations, as are adding a photo and a new page.
function pdfPageInstruction(text) {
  const task = text.replace(/^(?:how to |how (?:do|can) i |can i |please )/u, '')
    .replace(/(?: online(?: for free| free)?|(?: for)? free(?: online)?)$/u, '')
    .replace(/\b(?:an?|the|my|this|existing) /gu, '')
    .replace(/\bpage (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten) of /u, 'page of ');

  const review = task.replace(/^check (?:scanned )?pdf for (.+)$/u, 'find $1 in pdf')
    .replace(/^pdf (blank|empty|duplicate|repeated) pages? (?:finder|remover|detector)$/u, 'find $1 pdf pages')
    .replace(/ before (?:i delete|deleting|removing) them$/u, '')
    .replace(/^(?:find|detect|identify|check(?: for)?|remove|delete|review|show(?: me)?|spot|pick out|get rid of) /u, '');
  if (review !== task) {
    const subject = review.replace(/ (?:(?:from|in|within) )?(?:scanned |double sided )?pdf(?: file| document| scan| report)?$/u, ' pdf')
      .replace(/ pdf (pages?)$/u, ' $1 pdf');
    if (/^(?:blank|empty) (?:pages?|sheets?|backs?|(?:reverse )?sides) pdf$/u.test(subject)) return 'remove-blank-pdf-pages';
    if (/^(?:duplicate|repeated|similar|near (?:identical|duplicate)|double scanned) pages? pdf$/u.test(subject)) return 'remove-duplicate-pdf-pages';
  }
  if (/^(?:which )?pages (?:appear|scanned|repeated) twice in pdf$/u.test(review) || /^pdf pages repeated(?: by mistake)?$/u.test(task)) return 'remove-duplicate-pdf-pages';

  const placed = task.replace(/ (?:on|at|to|into|onto|in|for) (?:front of |(?:first )?page of )?pdf(?: page| cover| form| file)?$/u, ' in pdf');
  if (/^(?:add|place|put|insert|overlay) (?:image|photo|photograph|picture|logo|jpg|png) in pdf$/u.test(placed)) return 'add-image-to-pdf';

  // Printable contents are generated from bookmarks. A new bookmark
  // instead points to a selected page in the reader's navigation.
  const contents = task.replace(/\btoc\b/u, 'table of contents')
    .replace(/^(?:make|build|create|generate|add|insert) /u, '')
    .replace(/^(?:(?:use|turn) )?(?:pdf )?bookmarks (?:to add|into|to) /u, '')
    .replace(/ (?:from|using) (?:pdf bookmarks|bookmarks(?: in pdf)?)$/u, '')
    .replace(/\b(?:clickable|linked|printable) /u, '');
  if (/^pdf table of contents(?: generator| clickable| links?| link to page)?$/u.test(task) ||
      (contents !== task && /^(?:pdf )?(?:table of contents|contents(?: pages?| list)?)(?: (?:in|for|to) pdf)?$/u.test(contents))) {
    return 'add-pdf-table-of-contents';
  }
  if (/^(?:add|make|create|insert|put|new) (?:pdf (?:page )?bookmarks?(?: at start of chapter)?|(?:chapter )?bookmarks? in pdf)$/u.test(placed) ||
      /^bookmark (?:pdf page(?: \d+)?|page (?:in|of) pdf)$/u.test(task) || /^mark place in pdf with bookmark$/u.test(task)) return 'add-pdf-bookmarks';
}

// Keep the source and destination explicit. Reversing "from" and "to"
// should never turn a request to generate a PDF into a Word export.
function wordExport(task) {
  const formats = task.replace(/ (?:for editing|without email|with ocr|no sign up|download|converter)$/u, '')
    .replace(/\b(?:editable|microsoft) /gu, '')
    .replace(/\b(word|docx) (?:version|copy) of /u, '$1 from ')
    .replace(/\bword (?:file|doc|document|format)\b/gu, 'word')
    .replace(/\bdocx (?:file|format)\b/gu, 'docx')
    .replace(/\bpdf (?:file|document|report|letter|cv|resume|invoice|contract|application|statement)\b/gu, 'pdf');
  return /^(?:(?:convert|export|change|turn|save|get) )?pdf (?:to|into|as) (?:word|docx)$/u.test(formats) ||
    /^(?:(?:make|create|export|get) )?(?:word|docx) (?:from|out of) pdf$/u.test(formats);
}

// A batch keeps one PDF per input. Merging files, packing a ZIP without
// recompression and enforcing a per-file size limit are different requests.
function severalDocumentSizes(task) {
  if (!/\bpdfs?\b/u.test(task) || /\d\s*(?:kb|mb|gb)\b/u.test(task)) return;
  const request = task.replace(/\b(?:without (?:merging|joining|combining)|sem (?:juntar|unir)|sin unir|sans (?:les )?fusionner|khong gop|ohne zusammenzufugen)\b/gu, '');
  if (/\b(?:zip|merge|join|combine|into one|pages?|split|archiv|zusammenfugen|unir|juntar|fusionar|en uno|em um|en un|en 1|paginas?|fusionner|gop|thanh 1|trang|anh|seiten?|kommentare|formularfelder|anmerkungen)\b/u.test(request)) return;
  const shrink = /\b(?:comprimir|compactar|reducir|reduzir|diminuir|mais leve|pese menos|compresser|reduire|alleger|komprimieren|verkleinern|reduzieren|verringern|small enough to (?:email|send|attach)|nen|giam dung luong|giam kich thuoc)\b/u.test(request);
  if (!shrink && !/\b(?:compress|compression|compressor|shrink|reduce size|reduce file size|smaller)\b/u.test(request)) return;
  if (/\b(?:pdfs|files|bulk|batch|multiple|several|many|at once|varios|muchos|muitos|lote|arquivos|archivos|plusieurs|fichiers|mehrere|dateien|nhieu|hang loat)\b/u.test(request)) return 'batch-compress-pdf';
  if (shrink) return 'compress-pdf';
}

// A single file may be named in a local script or with the Latin acronym.
// Keep this cleanup confined to exact single-file compression aliases.
// Never discard numbers, units, plural markers or page destinations.
function compressionAlias(text) {
  return text.normalize('NFC')
    .replace(/ي/gu, 'ی').replace(/ك/gu, 'ک')
    .replace(/(^| )(?:пдф|پی دی اف|پی ڈی ایف|पीडीएफ|পিডিএফ|பிடிஎஃப்)(?= |$)/gu, '$1pdf')
    .replace(/^(?:سایت|وب سایت|як|paano|cara|macam mana nak|কিভাবে|jinsi ya) /u, '')
    .replace(/^(?:একটি|ஒரு|ایک|एक) /u, '')
    .replace(/ (?:isang|satu|один|یک|moja) /u, ' ')
    .replace(/(?: (?:онлайн|безкоштовно|آنلاین|رایگان|ऑनलाइन|online|free|percuma)){1,2}$/u, '')
    .replace(/ (?:ke liye|ka tarika|hai|ko)$/u, '');
}

// A PDF file also matches "files" in the batch title. Distinguish a
// request for one document from several, without interpreting page
// dimensions as file sizes. Numeric limits stay in pdfSizeRequest.
function compressionIntent(task) {
  const size = task.replace(/ (?:at once|in one go|together|in bulk|for (?:email|uploading|upload))$/u, '')
    .replace(/^(?:reduce|cut|shrink) (?:file size|size|mb) of /u, 'compress ')
    .replace(/\b(?:large|scanned) /gu, '')
    .replace(/^make (.+) smaller$/u, 'compress $1')
    .replace(/^(?:reduce|cut|shrink) pdf (?:file )?size$/u, 'compress pdf');
  if (/^(?:compress|shrink) (?:(?:batch of|multiple|several|many|two|three|[2-9]|\d{2,}) )?(?:pdfs|pdf (?:documents|files))$/u.test(size) ||
      /^(?:bulk|batch) pdf compression$/u.test(size)) return 'batch-compress-pdf';
  if (/^(?:compress|shrink|slim down) (?:(?:one|single) )?pdf(?: file| document| size| attachment)?$/u.test(size) ||
      /^pdf (?:file )?size reducer$/u.test(size) ||
      /^pdf too (?:large|big) to (?:attach to )?email$/u.test(task)) return 'compress-pdf';
}

function japanesePdfExport(compact) {
  // Recompose voiced kana after search normalisation. Optional modifiers
  // can occur before the action or at the end.
  const task = compact.normalize('NFC').replace(/(?:オンラインで?|無料で?|フリー|ブラウザで)/gu, '')
    .replace(/^(?:この|大きな|スキャンした|メール添付用に|添付する)/u, '').replace(/ワード/gu, 'word');
  const word = task.replace(/^pdf(?:を|から)?(?:編集できる)?(?:word|docx)(?:文書|形式|ファイル)?/u, '');
  const toWord = /^(?:に|へ|への|で)?(?:変換(?:する方法|方法|したい)?|変える|直したい|化|を作る|書き出す)(?:ocr)?(?:登録なし)?$/u;
  if (word !== task && toWord.test(word)) return 'pdf-to-word';
  if (/^(?:word|docx)(?:形式でpdfを保存(?:したい|する)?|文書にするpdf)$/u.test(task)) return 'pdf-to-word';

  const file = task.replace(/^(?:複数の)?pdf(?:ファイル)?(?:を|の)?/u, '');
  if (file === task) return;
  const size = file.replace(/^(?:ファイルサイズ|データサイズ|容量)を?/u, '')
    .replace(/^(?:ひとつ|1ファイルだけ|[1-9]\d*個|数個|何個も)?(?:まとめて|一括で?|同時に|もっと)?/u, '');
  if (/^(?:減らす|落とす|小さく(?:したい|する)|圧縮(?:方法|する方法|する|したい|ツール)?|軽く(?:したい|する)|軽量化)$/u.test(size)) {
    return /複数|まとめて|一括|数個|何個も|(?:[2-9]|\d{2,})個/u.test(task) ? 'batch-compress-pdf' : 'compress-pdf';
  }
}

function pdfExportIntent({ text, compact }) {
  if (!compact.includes('pdf')) return;
  const task = text.replace(/^(?:how (?:do|can) i |how to |can i |please )/u, '')
    .replace(/(?: online(?: for free| free)?|(?: for)? free(?: online)?)(?= |$)/gu, '')
    .replace(/ in the browser$/u, '').replace(/\b(?:an?|the|my|this) /gu, '');
  if (wordExport(task)) return 'pdf-to-word';
  return compressionIntent(task) ?? severalDocumentSizes(task) ?? japanesePdfExport(compact);
}

// Only accept requests that put PDF pages into LaTeX. A figure, the
// reverse conversion and adding page numbers each need a different guide.
function appendixIntent({ text, tokens }) {
  if (!tokens.includes('latex') || !tokens.includes('pdf')) return;
  const task = text.replace(/^(?:how (?:do|can) i |how to |comment |wie kann ich )/u, '')
    .replace(/\b(?:a|an|the|my|specific|selected|all|un|une|des|les|du|d|ein|eine|einen|als) /gu, '');
  if (/^(?:add|include|insert|embed|import) pdf(?: pages?| file)?(?: as appendix)? (?:in |into |to )?latex(?: file| as appendix)?$/u.test(task) ||
      /^latex (?:include|insert|input|import|add) pdf(?: pages?| file)?(?: appendix)?$/u.test(task) ||
      /^(?:inserer|ajouter|inclure|integrer) (?:pages? )?pdf(?: en annexe)? (?:dans|sous) latex(?: en annexe)?$/u.test(task) ||
      /^(?:pdf(?: seiten?)? in latex (?:einbinden|einfugen)|latex (?:pdf anhang|anhang pdf)(?: einfugen| einbinden)?)$/u.test(task)) {
    return 'latex-pdf-appendix';
  }
}

// Combining documents preserves the individual pages. Requests for printing
// several pages on one sheet or converting to JPG need other tools.
function mergeIntent({ text, compact }) {
  if (!compact.includes('pdf')) return;
  const task = text.replace(/^(?:how (?:can|do) i |how to |jak |come )/u, '')
    .replace(/(?: (?:for free|free|online|za darmo|gratis|gratuito)){1,2}$/u, '')
    .replace(/ (?:without losing (?:any )?pages|keeping all pages|z zachowaniem wszystkich stron|mantenendo tutte le pagine)$/u, '');

  const english = task.replace(/^(?:make|create) one pdf (?:out of|from) /u, 'combine ')
    .replace(/^(?:merge|join|combine) (?:two|three|multiple|several|[2-9]|[1-9]\d+) /u, 'combine ');
  if (/^(?:merge|combine|join) pdfs?(?: files?| documents?)?(?: together)?(?: (?:to|into) (?:one|1)(?: pdf)?(?: file| document)?)?$/u.test(english) ||
      /^(?:two|three|multiple|several|\d+) pdfs?(?: files)? (?:to|into) (?:one|1)(?: pdf)?(?: file)?$/u.test(task) ||
      /^(?:append|add) (?:a |another |a second )?pdf to (?:the end of )?(?:the first|another pdf)$/u.test(task)) return 'merge-pdf';

  const polish = task.replace(/pdf (?:y|ow)\b/u, 'pdf');
  if (/^(?:połacz|połaczyc|łaczenie|scal|scalic|scalanie|skleic) (?:dwa |kilka )?(?:pliki |plikow )?pdf(?: w (?:jeden|1)(?: plik)?)?$/u.test(polish) ||
      /^(?:dwa|kilka|\d+) (?:pliki |plikow )?pdf w (?:jeden|1)(?: plik)?$/u.test(polish) ||
      /^(?:dołacz|dołaczyc) (?:drugi )?pdf (?:na koncu|do) pierwszego$/u.test(polish)) return 'merge-pdf';

  const italian = task.replace(/ in (?:uno|un (?:(?:unico|solo) )?(?:file|pdf|documento))$/u, ' in uno');
  if (/^(?:unire|riunire|unisci|combinare|mettere insieme) (?:i |due |piu )?(?:file |documenti )?pdf(?: e jpg)?(?: in uno)?$/u.test(italian) ||
      /^(?:due|piu|\d+) (?:file )?pdf in uno$/u.test(italian) ||
      /^accodare (?:un )?pdf a un altro(?: pdf)?$/u.test(italian)) return 'merge-pdf';

  const thai = compact.replace(/^วิธี/u, '').replace(/(?:ฟรี|ออนไลน์(?:บริการฟรีสําหรับรวมpdf)?)$/u, '');
  if (/^(?:รวม|ต่อ)(?:ไฟล์)?pdf(?:(?:\d+|สอง|หลาย)ไฟล์)?(?:และjpg)?(?:เป็นไฟล์เดียว|เข้าด้วยกัน|ในคอม|ทํายังไง|ให้ครบทุกหน้า)?$/u.test(thai) ||
      /^(?:เอาpdf(?:สอง|หลาย)ไฟล์มา(?:ต่อ|รวม)กัน|ต่อท้าย(?:ไฟล์)?pdfด้วยอีกไฟล์)$/u.test(thai)) return 'merge-pdf';
}

// A page render includes text and graphics. An embedded photo is a
// different object. Determine the input and output before picking a tool.
function pageImageIntent({ text, compact }) {
  if (!compact.includes('pdf') || !/png|jpe?g|webp|avif|image|photo|picture|bild|foto|รูป|ภาพ/u.test(compact)) return;

  const task = text.replace(/^(?:how (?:do|can) i |how to |wie (?:kann|mache) ich )/u, '')
    .replace(/(?: (?:free|for free|online|high resolution|high quality|kostenlos|ohne anmeldung)){1,2}$/u, '')
    .replace(/\b(?:a|an|the|my|ein|eine|einer|einem|meine|die|dem) /gu, '')
    .replace(/\bpdf (?:file|document|brochure|datei|broschure)\b/u, 'pdf');
  if (/^(?:extract|save|download|pull|export) (?:just |only |one )?(?:embedded |original )?(?:images?|photos?|pictures?) (?:from|inside|in|embedded in|out of) pdf$/u.test(task) ||
      /^(?:nur )?(?:im pdf )?(?:eingebettetes? )?(?:bild|bilder|fotos?) (?:aus pdf )?(?:einzeln )?(?:speichern|extrahieren|herausholen|herausziehen)$/u.test(task)) return 'extract-images-from-pdf';

  // Normalise page references on either side of the document name.
  const words = task.replace(/\b(?:each|every|all|whole|first|last|alle|jede|erste|letzte|ganze) /gu, '')
    .replace(/\b(?:pages?|seiten?)(?: \d+)? (?:of |aus )?pdf\b/u, 'pdf')
    .replace(/\bpdf (?:pages?|seiten?)(?: \d+)?\b/u, 'pdf')
    .replace(/ (?:one file per page|pro seite datei)$/u, '').replace(/\b(?:one|separate|eigene|einzeln) /gu, '')
    .replace(/^(?:save|convert|turn|export|combine|merge|create|make) /u, '')
    .replace(/ (?:umwandeln|konvertieren|speichern|sichern|exportieren|machen|erstellen)$/u, '')
    .replace(/\b(jpe?g|png|webp|avif|tiff?)s? (?:images?|files?|bild|datei(?:en)?)\b/u, '$1');
  // Search normalization decomposes the Thai vowel in ทำ. Restore it
  // before checking Thai verbs and document directions.
  const thai = compact.replace(/\u0e4d\u0e32/gu, 'ำ').replace(/^(?:วิธี|อยากได้)/u, '')
    .replace(/(?:ฟรี|ออนไลน์|online|แบบชัดๆ|ชัดๆ|คุณภาพสูง|แยกหน้า|แยกไฟล์|หน้าละ(?:ไฟล์|รูป)|ยังไง)$/u, '');
  if (/^(?:ดึง|แยก|บันทึก|เอา|เซฟ)(?:เฉพาะ|แค่)?(?:รูปถ่าย|รูปภาพ|รูป|ภาพ)(?:ที่ฝังอยู่|ที่แทรกไว้|ต้นฉบับ)?(?:ออก)?(?:จาก|ใน)(?:ไฟล์|โบรชัวร์)?pdf(?:ออกมา)?$/u.test(thai)) return 'extract-images-from-pdf';

  const direction = words.replace(/^aus (?:mehreren )?(.+) pdf$/u, '$1 to pdf')
    .replace(/^aus pdf (png|jpe?g)$/u, 'pdf to $1')
    .replace(/^fur pdf (png|jpe?g)$/u, /\bseiten?\b/u.test(task) ? 'pdf to $1' : '$&')
    .replace(/^(png|jpe?g) for pdf$/u, /\bpages?\b/u.test(task) ? 'pdf to $1' : '$&')
    .replace(/^pdf (?:from|aus) (.+)$/u, '$1 to pdf');
  if (/^(?:jpe?gs?|pngs?|webp|avif|tiff?|images?|photos?|fotos?|pictures?) (?:to|into|as|in|als|zu) pdf$/u.test(direction) ||
      /^(?:ทำ|แปลง|เปลี่ยน|รวม)?(?:ไฟล์|รูป)?(?:png|jpe?g|webp|avif|tiff?|รูปหลายรูป|รูปถ่าย)เป็น(?:ไฟล์)?pdf$/u.test(thai) ||
      /^(?:ทำ|สร้าง)(?:ไฟล์)?pdfจาก(?:รูปถ่าย|ภาพ|รูป|png|jpe?g|webp|avif|tiff?)$/u.test(thai)) return 'jpg-to-pdf';
  const format = /^pdf (?:to|into|as|in|als|zu) (png|jpe?g)$/u.exec(direction) ??
    /^(?:แปลง|เปลี่ยน|บันทึก|เซฟ|แยก)?(?:ไฟล์|หน้า(?:(?:แรก|ที่\d+)ของ)?)?pdf(?:หน้าเดียว|ทุกหน้า)?เป็น(?:รูป|ภาพ|ไฟล์)?(png|jpe?g)$/u.exec(thai) ??
    /^(?:รูป|ภาพ)?(png|jpe?g)เต็มหน้าจาก(?:ไฟล์)?pdf$/u.exec(thai);
  if (format) return format[1] === 'png' ? 'pdf-to-png' : 'pdf-to-jpg';
}

// Signed-copy verification, JSON diffs and placing two pages on a sheet
// each need another tool. Match two revisions or their comparison report.
function revisionIntent({ text, compact }) {
  if (!compact.includes('pdf')) return;
  const task = text.replace(/^(?:how to |how (?:do|can) i |can i |kann man |wie kann ich |hoe kan ik )/u, '')
    .replace(/(?: (?:free|for free|online|kostenlos|gratis))(?= |$)/gu, '')
    .replace(/\b(?:a|the|these|two|2|twee|zwei|beiden|de|die|den) /gu, '')
    .replace(/\bpdfs? (?:files?|documents?|versions?|dateien|dokumente|versionen|bestanden|documenten|versies)\b/u, 'pdf')
    .replace(/\bpdf(?:s| s)?\b/u, 'pdf');
  if (/^(?:(?:compare|diff) pdf(?: side by side| and (?:find|highlight) differences)?|(?:compare|check) pdf for (?:layout |text )?differences)$/u.test(task) ||
      /^(?:(?:show|find|check|detect|highlight) )?(?:(?:visual|layout|text) )?(?:differences?|changes) (?:in|between) pdf$/u.test(task) ||
      /^what(?: s| has)? changed (?:in|between) pdf$/u.test(task) ||
      /^compare (?:original|earlier|old) pdf (?:with|to) (?:new|revised|updated) (?:one|pdf)$/u.test(task) ||
      /^(?:pdf (?:diff|comparison|compare)|(?:download |create )?(?:pdf comparison report|comparison report for pdf))$/u.test(task)) return 'compare-pdf';
  if (/^(?:alte und neue )?pdf(?: miteinander| nebeneinander)? vergleichen(?: und (?:unterschiede|anderungen) markieren)?$/u.test(task) ||
      /^(?:text)?(?:unterschiede|anderungen) zwischen pdf(?: finden| anzeigen)?$/u.test(task) ||
      /^(?:was hat sich zwischen pdf geandert|pdf auf unterschiede(?: im layout)? prufen|vergleichsbericht fur pdf erstellen)$/u.test(task)) return 'compare-pdf';
  // Visitors may use a different language from the one on the page.
  if (/^(?:(?:comparar|comparer|confrontare|vergelijken) pdf|pdf (?:comparar|comparer|confrontare))$/u.test(task)) return 'compare-pdf';
  if (/^(?:(?:opmaak van )?pdf vergelijken|vergelijk pdf|(?:tekst)?verschillen tussen pdf(?: naast elkaar)?(?: vinden| tonen| bekijken)?)$/u.test(task) ||
      /^(?:wat is er veranderd in nieuwe versie van pdf|vergelijkingsrapport van pdf downloaden)$/u.test(task)) return 'compare-pdf';
}

function pdfPageIntent({ text, compact }) {
  if (!compact.includes('pdf')) return;
  // The same title can appear with or without spaces in Japanese queries.
  const joined = compact.normalize('NFC');
  if (/^pdf(?:の)?白紙ページ(?:を)?削除(?:する)?(?:方法|無料)?$/u.test(joined)) return 'remove-blank-pdf-pages';
  if (/^pdf(?:に)?しおり(?:を)?追加(?:する)?(?:方法|無料)?$/u.test(joined)) return 'add-pdf-bookmarks';
  if (/^pdf leere seiten entfernen$/u.test(text) ||
      /^(?:comment )?supprimer (?:les |une )?pages? (?:blanches?|vides?) (?:d un )?pdf(?: gratuit| en ligne)?$/u.test(text)) return 'remove-blank-pdf-pages';
  if (/^(?:eliminar|quitar) paginas (?:duplicadas|repetidas) (?:de (?:un )?)?pdf$/u.test(text)) return 'remove-duplicate-pdf-pages';
  return pdfPageInstruction(text);
}

// The same wording can refer to reading, changing the source, or placing a
// new text box. Combine the requested action with its subject and scope.
const textOperations = {
  find: /^(?:find|search|locate|look|buscar|busco|localizar|encontrar|zoeken|opzoeken|vinden|חיפוש|חפש|לחפש|למצוא|מוצאים)$/u,
  change: /^(?:edit|change|replace|correct|fix|modify|update|rewrite|editar|cambiar|cambio|modificar|corregir|corrijo|reemplazar|sustituir|substituir|arreglar|actualizar|wijzigen|aanpassen|bewerken|veranderen|vervangen|verbeteren|corrigeren|עריכת|שינוי|לתקן|מתקנים|לערוך|לשנות|להחליף|החלפת|והחלפה|והחלפת|ולהחליף|והחלף)$/u,
  add: /^(?:add|type|insert|write|put|place|agregar|agregarle|anadir|insertar|escribir|escribo|poner|invoegen|toevoegen|typen|zet|zetten|הוספת|מוסיפים|להוסיף|כותבים)$/u,
};
const pdfTextSubjects = new Set([
  'text words word phrase sentence paragraph typo spelling date wording heading caption name surname postcode address number',
  'texto palabras palabra frase parrafo fecha titulo nombre direccion errata tipeo importe apellido telefono dni numero aclaracion',
  'tekst woord woorden zin datum bedrijfsnaam naam tikfout bedrag tekstvak',
  'טקסט מילה כתיב כתובת תאריך התאריך שם השם מספר כותרת',
].join(' ').split(' '));

function pdfTextIntent({ text, compact }) {
  if (!compact.includes('pdf')) return;
  const words = text.replace(/(?:^| )(?:בקובץ|במסמך|ה|ב|ל|למסמך|לקובץ|בתוך)\s*pdf(?= |$)/u, ' pdf').split(' ');
  if (words.filter(word => word === 'pdf').length !== 1) return;
  // Avoid multi-document and non-text commands such as adding page numbers,
  // comparing files, translating a paragraph, or replacing an image.
  if (/\b(?:multiple|files|pdfs|folder|two|varios|archivos|dos|meerdere|bestanden|twee|compare|comparar|translate|traducir|convert|convertir|ocr|scan|scanned|escaneado|watermark|bookmark|bookmarks|signature|redact|metadata|titulo del documento|fillable|form fields?|pages? numbers?|numero de pagina)\b/u.test(text) ||
      /\b(?:to|into|naar|pdf a) (?:word|docx|excel)\b/u.test(text) ||
      (/\b(?:images?|photos?|imagen|fotos?|afbeelding)\b/u.test(text) && !words.includes('caption'))) return;

  const change = words.some(word => textOperations.change.test(word));
  const find = words.some(word => textOperations.find.test(word)) ||
    /^(?:which pages|en que paginas|op welke pagina|באילו עמודים) /u.test(text);
  const across = /\b(?:all|every|throughout|across (?:pdf )?pages|repeated text|texto repetido|todo|todas|alle|hele|overal)\b|בכל /u.test(text);
  if ((change && find) || /\breplace all(?: in (?:a )?pdf)?$/u.test(text)) return 'batch-replace-pdf-text';
  if (!words.some(word => pdfTextSubjects.has(word))) return;
  if (change) return across ? 'batch-replace-pdf-text' : 'edit-pdf-text';
  if (words.some(word => textOperations.add.test(word))) return 'add-text-to-pdf';
  if (find) return 'search-pdf';
}

function pdfSearchIntent({ text, tokens, compact }) {
  if (/^(?:ctrl f (?:in )?pdf|pdf ctrl f|serach pdf)$/u.test(text)) return 'search-pdf';
  if (!compact.includes('pdf') && !tokens.includes('scanned')) return;

  // Reject a multi-file lookup before matching any single-file title. Comparing files and
  // replacing text on several pages remain separate tasks.
  if (/^(?:複数の?pdf.*(?:検索|探す)|pdf横断検索)$/u.test(compact) ||
      /^(?:pesquisar|procurar|szukaj|wyszukaj|przeszukaj|znajdz)\b/u.test(text) &&
        /\b(?:varios|todos(?: os)? pdfs|pasta|wielu|kilku|folder)\b/u.test(text) &&
        !/\b(?:substituir|zamien)\b/u.test(text)) return 'multiple-pdfs';

  // Recompose voiced kana after the shared search normalizer decomposes Unicode.
  if (/^pdf(?:内の?|の)?(?:単語|語句|文字|テキスト|キーワード)?検索(?:方法|ショートカット(?:キー)?|できない)?$/u.test(compact.normalize('NFC'))) {
    return 'search-pdf';
  }
  if (tokens.includes('pdf') && /^(?:como |atalho )?(?:pesquisar|procurar|localizar|encontrar|pesquisa)\b/u.test(text) &&
      tokens.every(word => portugueseFindWords.has(word))) return 'search-pdf';

  const finding = tokens.some(word => ['search', 'find', 'finder'].includes(word)) || text.includes('look for');
  const multiple = tokens.some(word => ['pdfs', 'files', 'documents', 'folder', 'batch'].includes(word));
  if (multiple && finding && tokens.every(word => findWords.has(word) || multiFileWords.has(word))) return 'multiple-pdfs';
  if (finding && tokens.includes('pdf') && tokens.every(word => findWords.has(word))) return 'search-pdf';
  if (!multiple && tokens.some(word => ['scanned', 'scan', 'image'].includes(word)) &&
      (finding || tokens.includes('searchable')) &&
      tokens.every(word => findWords.has(word) || ['scanned', 'scan', 'image', 'searchable', 'make', 'not', 't'].includes(word))) return 'ocr-pdf';
}

// Accept a single upper bound, never an exact-size guarantee or a per-file batch promise.
// Match the entire request, so a second value or a different operation is not discarded.
function pdfSizeRequest(input) {
  const phrase = normalizeDigits(input).trim().toLowerCase().replace(/\s+/gu, ' ');
  const amount = /([+-]?[\d.,٫][\d.,٫ ]{0,32})(kb|mb|b|кб|мб)/u.exec(phrase);
  if (phrase === 'compress pdf to a target size') return {};
  if (!amount) return;
  const task = phrase.replace(amount[0], '#');
  const ukrainian = /^(?:стиснути|зменшити(?: розмір)?) (?:файл )?(?:pdf|пдф) до #$/u.test(task);
  if (!ukrainian &&
      !/^(?:cara )?kecilkan saiz (?:fail )?pdf (?:kepada|ke) #$/u.test(task) &&
      !/^pdf (?:ka )?size (?:kaise )?kam kare(?:n)? #$/u.test(task) &&
      !/^(?:compress|shrink|reduce) (?:a |my )?pdf(?: file size)? (?:to |below |under |to under )?#(?: online)?(?: free)?$/u.test(task) &&
      !/^(?:pdf size limit #|make my pdf small enough for a # attachment)$/u.test(task) &&
      !/^pdf(?:を| を )?#(?:以下)?に圧縮$/u.test(task) &&
      !/^(?:压缩pdf到#|pdf压缩到#)$/u.test(task.replaceAll(' ', ''))) return;

  const raw = amount[1].trim();
  const unit = amount[2].toUpperCase().replace('КБ', 'KB').replace('МБ', 'MB');
  // British comma grouping and thin spaces are distinct from a Ukrainian decimal comma.
  const grouped = !ukrainian && /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/u.test(raw);
  const spaced = /^\d{1,3}(?: \d{3})+(?:[.,]\d+)?$/u.test(raw);
  const value = (grouped ? raw.replaceAll(',', '') : spaced ? raw.replaceAll(' ', '') : raw)
    .replace(ukrainian ? ',' : '٫', '.').replace(/^\./u, '0.');
  if (value.length > 16 || !compressionTarget(value, unit)) return { invalid: true, unit };
  return { fragment: '#max=' + value + unit };
}

const organizePageQueryLabels = [
  ['移动页面', 'Move pages'],
  ['移动所选页面', 'Move selected pages'],
];

export function organizePageSearchTerms(copy) {
  const localLabels = organizePageQueryLabels.map(([, english]) => copy.messages[english]).filter(Boolean);
  return [...localLabels, ...(copy.searchTerms?.['organize-pdf'] ?? [])];
}

export function embeddedImageSearchTerms(copy, locale) {
  const localized = copy.messages[embeddedImageQueryKey];
  if (localized) return localized.split('|');
  if (locale === 'zh') return embeddedImageQueries[0];
  return locale === 'en' ? embeddedImageQueries[1] : [];
}

export function signatureVerificationSearchTerms(copy, locale) {
  const localized = copy.messages[signatureVerificationQueryKey];
  if (localized) return localized.split('|');
  if (locale === 'zh') return signatureVerificationQueries[0];
  return locale === 'en' ? signatureVerificationQueries[1] : [];
}

export function formResetSearchTerms(copy) {
  return copy.messages[formResetQueryKey]?.split('|') ?? [];
}

// Some public tools open a specific mode of a broader reader action.
const readerAction = { 'attachment-add': 'attachments', 'privacy-metadata': 'privacy' };

export function pdfActionSearchTerms(copy, locale) {
  const terms = {
    'verify-signatures': signatureVerificationSearchTerms(copy, locale),
    'form-reset': formResetSearchTerms(copy),
    'organize-pages': organizePageSearchTerms(copy),
    'embedded-images': [...embeddedImageSearchTerms(copy, locale)],
    'merge-pdf': [copy.tools['merge-pdf'][0], ...(copy.searchTerms?.['merge-pdf'] ?? [])],
    'photo-pdf': [copy.tools['jpg-to-pdf'][0], ...(copy.searchTerms?.['jpg-to-pdf'] ?? [])],
  };
  for (const [id, { action, input }] of Object.entries(toolPages)) {
    if (!action || (input !== 'pdf' && input !== 'form-responses')) continue;
    const key = readerAction[action] ?? action;
    const names = terms[key] ??= [];
    names.push(copy.tools[id][0]);
    if (action !== 'organize-pages') names.push(...(copy.searchTerms?.[id] ?? []));
  }
  return terms;
}

// More specific client names come first, e.g. OpenAI Codex and Claude Code.
// Only these fixed fragments can reach the public guide from a search.
const mcpClients = [
  ['claude-code', 'Claude Code', /\bclaude ?code\b|克劳德代码|克勞德程式碼|クロード ?コード/u],
  ['grok-build', 'Grok Build', /\bgrok ?build\b/u],
  ['codex', 'Codex', /\bcodex(?:cli)?\b/u],
  ['vscode', 'VS Code · GitHub Copilot', /\b(?:vs ?code|visual ?studio ?code|(?:github ?)?co ?pilot)\b/u],
  ['cursor', 'Cursor', /\bcursor\b/u],
  ['gemini', 'Gemini CLI', /\bgemini(?: ?cli)?\b|双子座|雙子座|ジェミニ|جيميني/u],
  ['mistral', 'Mistral', /\b(?:mistral|le chat(?! gpt\b))\b/u],
  ['perplexity', 'Perplexity', /\bperplexity\b/u],
  ['windsurf', 'Windsurf', /\b(?:wind ?surf|codeium)\b/u],
  ['antigravity', 'Antigravity', /\banti ?gravity\b|反重力/u],
  ['claude', 'Claude', /\b(?:claude|anthropic)\b|克劳德|克勞德|クロード|كلود/u],
  ['chatgpt', 'ChatGPT', /\b(?:(?:chat ?)?gpt|open ?ai)\b|チャットgpt|شات جي بي تي/u],
  ['grok', 'Grok', /\b(?:grok|x ?ai)\b|格罗克|格羅克|グロック|غروك/u],
];

function mcpGuideSearch(query, language) {
  if (query.text.length > 320) return;
  const text = query.text.normalize('NFC');
  const protocol = /\b(?:(?:latex|fellowera)?mcp|model context protocol|protocole de contexte du modele|protocolo de contexto del? modelo)\b/u.test(text)
    || /模型(?:上下文|脈絡)(?:协议|協議|協定)|モデルコンテキストプロトコル|بروتوكول سياق النموذج/u.test(text);
  if (!protocol && /\b(?:pdf|csv|json|excel|image|mouse|pointer)\b/u.test(text)) return;
  const platform = text.replace(/\bmcp|mcp\b/gu, ' ').replace(/ +/gu, ' ').trim();
  const client = mcpClients.find(([, , pattern]) => pattern.test(platform));
  const other = protocol ? /\b(?:other|autres?|otros?)\b|其他|其它|その他|أخرى/u.test(text)
    : /^other (?:ai )?(?:apps?|clients?)$/u.test(text);
  if (!client && !other && !protocol) return;
  const [section, label] = client ?? (other ? ['other', 'Other MCP clients'] : ['connect']);
  const name = [label, mcpGuideLabel(language)].filter(Boolean).join(' · ');
  return { active: true, fragment: '#' + section, results: [{ id: 'latex-mcp', name, score: 0 }] };
}

// The workbench has its own local and release URLs. Match its translated
// navigation labels and editor queries without stealing template or ZIP tasks.
function asksForLatexEditor(query, copy) {
  if (!query.compact.includes('latex')) return false;
  const labels = ['Open LaTeX workbench', 'LaTeX workbench'];
  if (labels.some(label => copy.messages?.[label] &&
      prepareToolQuery(copy.messages[label], toolSearchStopWords).compact === query.compact)) return true;
  const task = query.text
    .replace(/(?:without|no) (?:login|account|sign up|signup)|zonder inloggen|sin iniciar sesion|sin registro|ohne anmeldung/gu, '')
    .replace(/\b(?:online|web|free|gratis|kostenlos|en linea|en ligne|truc tuyen)\b/gu, '')
    .replace(/онлайн/gu, '').replace(/ +/gu, ' ').trim();
  if (/^(?:latex|(?:open |abrir )?latex (?:workbench|workspace)|(?:open )?latex editor(?: and)? (?:pdf )?compiler)$/u.test(task)) return true;
  if (/^(?:(?:open |edit |compile )?latex (?:editor|compiler|ide)|(?:editor|compiler|compilador|compilateur|editeur|edytor|editor de texto) (?:de )?latex)(?: to pdf)?$/u.test(task)) return true;
  if (/^(?:(?:open|edit|compile) latex(?: to pdf)?|latex to pdf compiler)$/u.test(task)) return true;
  return /^(?:(?:打开|開啟)?latex(?:工作台|工作區|(?:在线|線上)?(?:编辑器|編輯器|编译器|編譯器))|latex(?:エディタ[ー]?|편집기|एडिटर|এডিটর|ایڈیٹر|திருத்தி|edit[oö]r[uü])|(?:trinhsoanthao|محرر|редактор|โปรแกรมแก้ไข|ویرایشگر|עורך|kihariricha)latex)$/u.test(task.replaceAll(' ', '').normalize('NFC'));
}

// A bare extension identifies an input. It does not specify a conversion target.
const fileEntries = new Map([
  ['pdf', 'pdf-viewer'], ['json', 'json-viewer'],
  ...['jsonl', 'ndjson', 'ldjson', 'jsonlines'].map(name => [name, 'jsonl-viewer']),
  ...['csv', 'tsv'].map(name => [name, 'csv-viewer']),
  ...['excel', 'xlsx', 'xlsm'].map(name => [name, 'excel-viewer']),
  ['tif', 'jpg-to-pdf'], ['tiff', 'jpg-to-pdf'],
  ...['jpg', 'jpeg', 'png', 'webp'].map(name => [name, 'image-converter']),
  ...['svg', 'dxf', 'graphml', 'mermaid', 'mmd', 'graphmlz', 'drawio', 'vsdx', 'mm', 'xmind'].map(name => [name, 'diagram-editor']),
  ['docx', 'office-to-pdf'], ['pptx', 'office-to-pdf'], ['powerpoint', 'office-to-pdf'], ['office', 'office-to-pdf'],
  ['yaml', 'yaml-json'], ['yml', 'yaml-json'],
]);

// The public copy changes when the language changes. Index its static
// labels once so that typing a letter never rescans every translated alias.
const searchIndexes = new WeakMap();

function publicSearchIndex(copy) {
  if (searchIndexes.has(copy)) return searchIndexes.get(copy);
  const aliases = new Map();
  const sizeNames = [];
  const pages = Object.entries(toolPages).map(([id, page]) => {
    const [name] = copy.tools[id];
    const names = [name, ...page.title, ...(page.previousTitles ?? [])];
    const terms = [...(copy.searchTerms?.[id] ?? [])];
    if (id === 'organize-pdf') terms.push(...organizePageSearchTerms(copy));
    if (id === 'search-pdf' && copy.messages?.['Find PDF text']) terms.push(copy.messages['Find PDF text']);
    if (id === 'extract-images-from-pdf') terms.push(...embeddedImageSearchTerms(copy));
    if (id === 'fill-pdf') terms.push(...formResetSearchTerms(copy));
    for (const term of new Set(terms)) {
      const query = prepareToolQuery(term, toolSearchStopWords);
      if (!aliases.has(query.text)) aliases.set(query.text, new Set());
      aliases.get(query.text).add(id);
      if (id === 'compress-pdf') sizeNames.push({ text: query.text.normalize('NFC'), compact: query.compact });
    }
    const titles = page.exactSearch && [...new Set([name, ...page.title])].map(title =>
      new Set(prepareToolQuery(title, toolSearchStopWords).tokens));
    return { id, name, scoreName: toolNameScorer(names, id.replaceAll('-', ' '), { wordPrefixes: true }), titles, exactOnly: page.exactSearch };
  });
  const index = { aliases, pages, sizeNames, pdfEntry: pdfDirectoryIndex(copy) };
  searchIndexes.set(copy, index);
  return index;
}

export function searchPublicToolPages(input, copy, workbenchName = copy.messages?.['Open LaTeX workbench'] ?? 'Open LaTeX workbench', language = 'en') {
  const query = prepareToolQuery(input, toolSearchStopWords);
  if (!query.compact) return { active: false, results: [] };
  const guide = mcpGuideSearch(query, language);
  if (guide) return guide;
  const limit = /pdf|пдф/u.test(query.compact) && pdfSizeRequest(input);
  if (limit?.invalid) return { active: true, results: [], unsupported: 'invalid-size', unit: limit.unit };
  const fileEntry = fileEntries.get(query.text);
  const conversion = converterIntent(input);
  const { aliases, pages, sizeNames, pdfEntry } = publicSearchIndex(copy);
  // Exact command labels are stronger evidence than a word like “review”
  // or “AI” (also an Italian preposition). Keep converter-specific details
  // when the converter already recognizes the same destination.
  const task = searchTask(query, input);
  const direct = pdfEntry(query, true);
  if (direct && !limit && (direct.action || direct.id === 'pdf-viewer' || direct.id === 'pdf-editor' ||
      task && task !== direct.id || conversion && conversion.id !== direct.id)) {
    const name = direct.name ?? copy.tools[direct.id][0];
    return { active: true, results: [{ id: direct.id, name, score: 0 }],
      ...(direct.action && { fragment: '#tool=' + direct.action }) };
  }
  if (['heic', 'translate-pdf', 'latex-to-word', 'pdf-page-alternative'].includes(task)) {
    return { active: true, results: [], unsupported: task };
  }
  const workbook = query.text === 'xls' ? 'legacy-workbook' : undefined;
  const requested = limit ? 'compress-pdf' : workbook ?? task ?? conversion?.id ??
    worksheetConversion(input, query) ?? appendixIntent(query) ??
    pdfExportIntent(query) ?? mergeIntent(query) ?? pageImageIntent(query) ?? revisionIntent(query) ??
    pdfTextIntent(query) ?? pdfSearchIntent(query) ?? pdfPageIntent(query);
  if (['legacy-workbook', 'unsupported-output', 'multiple-pdfs'].includes(requested)) {
    return { active: true, results: [], unsupported: requested };
  }
  const single = compressionAlias(query.text);
  // Exact local aliases take precedence over an inferred task.
  const matches = new Set(aliases.get(query.text) ?? aliases.get(conciseSearchText(query.text)));
  if (fileEntry) matches.add(fileEntry);
  if (query.text === 'docx') matches.add('latex-word-import');
  if (task) matches.add(task);
  if (conversion?.alternative) {
    matches.add(conversion.id);
    matches.add(conversion.alternative.id);
  }
  if (single !== query.text && sizeNames.some(term => term.text === single) ||
      /[圧縮]/u.test(query.compact) && sizeNames.some(term => term.compact === query.compact)) matches.add('compress-pdf');
  if (!matches.size && !conversion && !limit) {
    // Explicit internal labels outrank partial page-title hits (e.g.
    // signature verification versus adding a visible signature).
    const entry = pdfEntry(query);
    if (entry?.action) return { active: true, fragment: '#tool=' + entry.action,
      results: [{ id: entry.id, name: entry.name, score: 1 }] };
    const choices = query.text === 'duplicate pages' ? ['copy-pages-within-one-pdf', 'remove-duplicate-pdf-pages'] :
      /^(?:resize pdf|pdf resize)$/u.test(query.text) ? ['resize-pdf-pages', 'compress-pdf'] : null;
    if (choices) return { active: true, choose: true,
      results: choices.map(id => ({ id, name: copy.tools[id][0], score: 1 })) };
    const shortcut = entry?.id ?? pdfShortcut(query);
    if (shortcut) matches.add(shortcut);
  }
  if (!matches.size && requested) matches.add(requested);
  // Keep both Word conversion and manuscript import for DOCX searches.
  // The generic Word-to-PDF workflow comes first unless LaTeX was requested.
  if (fileEntry && conversion) matches.add(conversion.id);
  const firstChoice = fileEntry ?? task ?? (conversion?.alternative ? conversion.id : undefined);
  const results = pages.flatMap(({ id, name, scoreName, exactOnly }) => {
    // Avoid false substring matches such as "word" in "password" and
    // "doc" in "document title" when the user asks for Office conversion.
    const score = scoreName(query, matches.has(id), exactOnly);
    if ((conversion?.id === 'office-to-pdf' || conversion?.modern) && score > 1) return [];
    if (id === 'batch-compress-pdf' && matches.has('compress-pdf')) return [];
    return score === undefined ? [] : [{ id, name, score }];
  }).sort((first, second) => Number(second.id === firstChoice) - Number(first.id === firstChoice) ||
    first.score - second.score).slice(0, 8);
  if (task === 'latex-workbench' || query.text === 'tex' || asksForLatexEditor(query, copy)) {
    const view = latexSearchView(query);
    results.unshift({ id: 'latex-workbench', name: workbenchName, score: 0, ...(view && { view }) });
    results.splice(8);
  }
  // Last chance for terse, out-of-order requests on exact-only pages. Match
  // whole words from one title to avoid confusing e.g. "word" and "password".
  // Explicit conversions and ambiguous duplication requests stay with the
  // directional matcher above. A title fragment never triggers automatic entry.
  if (!results.length && !conversion && !limit && query.tokens.length && query.tokens.length <= 5 &&
      !/\b(?:to|into|from|duplicate)\b/u.test(query.text)) {
    const alternatives = pages.filter(page => page.titles &&
      page.titles.some(title => query.tokens.every(word => title.has(word))));
    if (alternatives.length) return { active: true, choose: true,
      results: alternatives.slice(0, 8).map(({ id, name }) => ({ id, name, score: 6 })) };
  }
  if (conversion && results.some(result => result.id === conversion.id)) {
    return { active: true, results, conversion };
  }
  return limit?.fragment ? { active: true, results, fragment: limit.fragment } : { active: true, results };
}

const featuredTools = {
  'search-pdf': 'Jump to each mention of a name or reference number.',
  'remove-pdf-metadata': 'Clear author details and XMP metadata from a copy.',
  'batch-replace-pdf-text': 'Preview corrections to repeated wording across pages.',
  'flatten-pdf-form-fields': 'Fix selected answers and leave the rest fillable.',
  'add-pdf-table-of-contents': 'Turn bookmarks into printable pages with clickable links.',
  'pdf-bates-numbering': 'Continue one sequence across files and save a CSV index.',
  'csv-to-excel': 'Keep leading zeros in codes such as 0017.',
  'csv-viewer': 'Check column breaks and text encoding before exporting.',
  'excel-to-csv': 'Export a sheet with raw values or dates as displayed.',
  'excel-viewer': 'Find and edit workbook cells, then download a copy.',
  'latex-zip-to-pdf': 'Compile a project with its figures and bibliography.',
  'latex-templates': 'Start with a paper, thesis or Beamer slide deck.',
  'latex-citations': 'Import a BibTeX library and check the printed references.',
  'latex-word-import': 'Move selected DOCX sections into a LaTeX template.',
  'json-formatter': 'Indent or compact JSON while preserving large integers.',
  'json-viewer': 'Explore nested records and copy the path to a value.',
  'json-validator': 'Find syntax errors and check data against a schema.',
  'json-diff': 'Compare array records by ID to spot changed values.',
  'json-schema-generator': 'Infer types and required fields from sample data.',
};

export function baseToolCopy(locale) {
  const index = locale === 'zh' ? 0 : 1;
  const directory = localizedRecord(directoryCopy, index);
  const searchTerms = Object.fromEntries(Object.entries(toolPages).flatMap(([id, page]) =>
    page.searchTerms ? [[id, page.searchTerms[index]]] : []));
  searchTerms['organize-pdf'] = [
    ...organizePageQueryLabels.map((labels) => labels[index]),
    ...(index === 0 ? ['重新排列 PDF 页面顺序', '把 PDF 选中的页面移到指定位置'] :
      ['reorder PDF pages', 'move selected pages within a PDF']),
  ];
  searchTerms['crop-pdf'] = index === 0 ? ['裁剪 PDF 白边', '去除 PDF 页面白边'] :
    ['trim white margins from a PDF', 'crop PDF page margins'];
  searchTerms['redact-pdf'] = index === 0 ? ['永久删除 PDF 中选中的敏感文字', '永久删除 PDF 指定区域内的内容'] :
    ['permanently remove sensitive text from a PDF', 'permanently redact part of a PDF page'];
  searchTerms['compare-pdf'] = index === 0 ? ['并排对比两个 PDF 版本', '查找两份 PDF 的图像和版面差异'] :
    ['compare two PDF versions side by side', 'find visual differences between two PDFs',
      'compare two PDFs', 'compare two PDFs side by side', 'find differences between two PDFs'];
  if (locale === 'en') {
    directory.featured = featuredTools;
    searchTerms['json-diff'] = ['compare two JSON files', 'compare JSON files ignoring object key order'];
    searchTerms['json-viewer'] = ['JSON to JSONL'];
    searchTerms['jsonl-viewer'] = ['export filtered JSONL rows to CSV', 'JSONL file viewer', 'open JSONL online',
      'JSON Lines viewer', 'open an NDJSON file', 'check JSONL for errors', 'find invalid JSONL lines'];
    searchTerms['json-formatter'] = ['pretty print JSON', 'minify a JSON file'];
    searchTerms['latex-templates'] = ['IEEE two-column LaTeX template'];
    searchTerms['json-validator'] = ['repair invalid JSON'];
    searchTerms['json-schema-generator'] = ['JSON to JSON Schema', 'generate JSON Schema from example'];
    searchTerms['csv-to-excel'] = [
      'TSV to Excel', 'semicolon separated CSV to XLSX', 'semicolon delimited CSV to Excel',
      'CSV to Excel keep leading zeros', 'import CSV to Excel keep leading zeros', 'convert CSV to Excel keep leading zeros',
    ];
    searchTerms['excel-to-csv'] = [
      'XLSX to CSV', 'Excel to CSV keep date format', 'Excel to CSV keep leading zeros', 'can I convert Excel to CSV',
      'Excel to CSV keep dates as displayed', 'convert Excel to CSV without losing leading zeros', 'convert XLSM to CSV without running macros',
    ];
    searchTerms['excel-viewer'] = ['export a selected Excel range to PDF'];
    searchTerms['latex-word-import'] = ['import DOCX into a LaTeX template'];
    searchTerms['latex-zip-to-pdf'] = ['compile a LaTeX ZIP project to PDF', 'compile a LaTeX ZIP with images and bibliography', 'TeX to PDF online', 'convert LaTeX ZIP to PDF'];
    searchTerms['latex-pdf-appendix'] = ['include specific PDF pages in LaTeX'];
    searchTerms['latex-citations'] = ['import a BibTeX bibliography into LaTeX', 'cite a BibTeX reference in LaTeX'];
    searchTerms['batch-replace-pdf-text'] = [
      'find and replace text throughout a PDF', 'replace repeated text across PDF pages', 'find and replace PDF',
      'find and replace a word in PDF', 'find and replace words in a PDF', 'replace all text in a PDF',
      'replace text on multiple PDF pages', 'search and replace in PDF', 'change a word throughout a PDF',
    ];
    searchTerms['edit-pdf-text'] = ['replace selected text in a PDF'];
    searchTerms['split-pdf'] = ['split a PDF into several files', 'split a PDF by a fixed number of pages'];
    searchTerms['ocr-pdf'] = [
      'make an image-only PDF searchable', 'add a searchable text layer to a scanned PDF', 'PDF text recognition',
      'PDF scan text recognition', "can't copy text from scanned PDF", 'cannot select text in a scanned PDF',
    ];
    searchTerms['pdf-to-text'] = ['extract text from PDF', 'extract selectable text from PDF'];
    searchTerms['pdf-to-jpg'] = ['PDF to JPEG'];
    searchTerms['diagram-editor'] = ['convert a Mermaid flowchart to SVG'];
    searchTerms['image-converter'] = ['WebP to PNG'];
    searchTerms['csv-viewer'] = ['CSV to PDF'];
    searchTerms['jpg-to-pdf'] = ['JPG to PDF', 'convert JPEG to PDF', 'combine JPGs into one PDF'];
    searchTerms['add-pdf-table-of-contents'] = [
      'create a table of contents from existing PDF bookmarks',
      'insert a clickable table of contents page in a PDF',
    ];
  } else if (locale === 'zh') {
    searchTerms['json-diff'] = ['对比两个 JSON 文件', '忽略键顺序对比 JSON 文件'];
    searchTerms['latex-templates'] = ['IEEE 双栏 LaTeX 模板'];
    searchTerms['json-validator'] = ['修复 JSON 语法错误'];
    searchTerms['jsonl-viewer'] = ['JSONL 转 Excel', '筛选 JSONL 后导出 CSV', 'JSONL 文件怎么打开', 'JSONL 文件 怎么 打开'];
    searchTerms['csv-viewer'] = ['CSV 转 PDF', 'CSV转PDF'];
    searchTerms['batch-replace-pdf-text'] = ['PDF 跨页查找替换文字', '批量替换 PDF 多页的重复文字'];
    searchTerms['edit-pdf-text'] = ['编辑 PDF 原有文字', '替换 PDF 中选中的文字'];
    searchTerms['split-pdf'] = ['PDF 拆分成多个文件', 'PDF 按固定页数拆分'];
    searchTerms['search-pdf'] = ['搜索 PDF 文字', '在 PDF 中查找文字', 'PDF 文字搜索', 'PDF 搜索快捷键'];
    searchTerms['ocr-pdf'] = ['扫描版 PDF 转成可搜索 PDF', '给扫描 PDF 添加可搜索文字层'];
    searchTerms['add-pdf-table-of-contents'] = ['从现有书签生成 PDF 目录页', '给 PDF 添加可点击的目录页'];
  }
  return {
    site: localizedRecord(siteCopy, index),
    directory,
    groups: Object.fromEntries(toolGroups.map(([id, label]) => [id, label[index]])),
    tools: Object.fromEntries(Object.entries(toolPages).map(([id, page]) => [
      id, [page.title[index], page.description[index], ...page.steps.map((step) => step[index])],
    ])),
    searchTerms,
    messages: {},
  };
}

export async function webCopyWithMessages(locale, translation) {
  return composeToolCopy(locale, ...await Promise.all([
    translation, import('./workspace-account-copy.js'), import('./pdf-calculation-copy.js'), import('./structured-diff-copy.js'),
  ]));
}

export function composeToolCopy(locale, copy, { workspaceAccountMessages, workspaceAccountProjectMessages },
  { pdfCalculationMessages }, { structuredDiffMessages }) {
  return {
    ...copy,
    messages: {
      ...workspaceAccountMessages(locale),
      ...workspaceAccountProjectMessages(locale),
      ...pdfCalculationMessages(locale),
      ...structuredDiffMessages(locale),
      ...Object.fromEntries([
        ['Trial PDF zoom', copy.messages?.['PDF zoom']],
        ['Zoom trial in', copy.messages?.['Zoom in']],
        ['Zoom trial out', copy.messages?.['Zoom out']],
      ].filter(([, label]) => label)),
      ...copy.messages,
    },
  };
}

export function toolPageMetadata(id, copy, name = siteBrand) {
  const [title, description] = copy.tools[id] ?? [copy.directory.title, copy.directory.description];
  return { title: title + ' | ' + name, description };
}

export function validateToolCopy(locale, copy) {
  function requireText(value, key) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(locale + ' is missing a translation for ' + key);
  }
  function verifyEntries(group, keys) {
    for (const key of keys) requireText(copy?.[group]?.[key], group + '.' + key);
  }
  verifyEntries('site', Object.keys(siteCopy));
  verifyEntries('directory', Object.keys(directoryCopy));
  verifyEntries('groups', toolGroups.map(([id]) => id));
  verifyEntries('messages', shellMessages);
  const placeholders = (message) => (message.match(/\{[a-z]+\}/gu) ?? []).sort().join();
  for (const [key, message] of Object.entries(copy.messages)) {
    requireText(message, 'messages.' + key);
    if (placeholders(key) !== placeholders(message)) throw new Error(locale + ' must preserve placeholders in ' + key);
  }
  const titles = new Set([copy.directory.title]);
  const descriptions = new Set([copy.directory.description]);
  for (const [id, page] of Object.entries(toolPages)) {
    const entry = copy?.tools?.[id];
    if (!Array.isArray(entry) || entry.length !== page.steps.length + 2) {
      throw new Error(locale + ' has the wrong number of text entries for ' + id);
    }
    entry.forEach((line, index) => requireText(line, id + '[' + index + ']'));
    const terms = copy.searchTerms?.[id];
    if (page.searchTerms || terms !== undefined) {
      if (!Array.isArray(terms) || !terms.length) throw new Error(locale + ' is missing search terms for ' + id);
      terms.forEach((term, index) => requireText(term, 'searchTerms.' + id + '[' + index + ']'));
    }
    if (titles.has(entry[0]) || descriptions.has(entry[1])) throw new Error(locale + ' repeats metadata for ' + id);
    titles.add(entry[0]);
    descriptions.add(entry[1]);
  }
  return copy;
}
