// Audit selected PDF labels passed through bilingual data arrays, outside fixed-call coverage.
import { readFile, readdir } from 'node:fs/promises';
import { parse } from '@babel/parser';
import { webLocales } from '../src/app/web-locales.js';
import { webCopyWithMessages } from '../src/app/tool-copy.js';

async function bilingualPairs(path, allowTrailing = false) {
  const ast = parse(await readFile(new URL(path, import.meta.url), 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
  const keys = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'ArrayExpression' && (node.elements.length === 2 || allowTrailing && node.elements.length > 2) &&
        node.elements.slice(0, 2).every(item => item?.type === 'StringLiteral') &&
        /[\u3400-\u9fff]/u.test(node.elements[0].value) && /[A-Za-z]/u.test(node.elements[1].value)) {
      keys.push(node.elements[1].value);
    }
    for (const [key, value] of Object.entries(node)) {
      if (['loc', 'start', 'end', 'extra', 'comments', 'tokens'].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit); else visit(value);
    }
  }
  visit(ast.program);
  return keys;
}
const sources = {
  readingOrder: '../src/pdf/ReadingOrderPanel.jsx',
  reviewExchange: '../src/pdf/ReviewExchangeDialog.jsx',
  formData: '../src/pdf/FormDataDialog.jsx',
  pageCrop: '../src/pdf/PageCropDialog.jsx',
  preflight: '../src/pdf/preflight-copy.js',
  toolCatalog: '../src/pdf/tool-catalog.js',
  reader: '../src/pdf/PdfReader.jsx',
  attachments: '../src/pdf/PdfAttachmentsDialog.jsx',
  evidenceDelivery: '../src/pdf/EvidencePdfDelivery.jsx',
  formFieldFormat: '../src/pdf/edit/FormFieldFormatDialog.jsx',
  formDate: '../src/pdf/edit/FormDateControls.jsx',
  batchFillDialog: '../src/pdf/BatchFillDialog.jsx',
  batchFillViews: '../src/pdf/BatchFillViews.jsx',
  formDateIssues: '../src/pdf/form-date.js',
  headingBookmarks: '../src/pdf/edit/HeadingBookmarksDialog.jsx',
  formDetection: '../src/pdf/edit/FormDetection.jsx',
  formAppearance: '../src/pdf/edit/FormAppearanceDialog.jsx',
  formCalculation: '../src/pdf/edit/FormCalculationDialog.jsx',
  formCalculationIssues: '../src/pdf/edit/form-calculations.js',
  bookmarkTransferStatus: '../src/pdf/edit/BookmarkTransferPreview.jsx',
  printedBookmarkStatus: '../src/pdf/edit/PrintedBookmarkReview.jsx',
  signatureReviewStatus: '../src/pdf/signature-review-labels.js',
};
const candidates = Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([name, path]) => [name, await bilingualPairs(path)])));
// PdfReader chooses these two English keys in a conditional expression before lookup.
candidates.reader.push('matching page', 'matching pages');
// The singular preflight key is assembled from two fixed fragments before lookup.
candidates.preflight.push('One field lacks a shared description and have an undescribed placement.');
candidates.reviewTypes = await bilingualPairs('../src/pdf/edit/review.js', true);
// Collect literal alternatives in conditional English arguments. Runtime-computed
// template strings remain outside this bounded audit; generated reports use
// independent language selection and are intentionally excluded.
async function conditionalKeys(directory) {
  const keys = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    if (entry.isDirectory()) { keys.push(...await conditionalKeys(path)); continue; }
    if (!/\.(?:js|jsx)$/u.test(entry.name) || /^(?:signature-report|revision-report|review-summary)\.js$/u.test(entry.name)) continue;
    const ast = parse(await readFile(path, 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
    function leaves(node) {
      if (node?.type === 'ConditionalExpression') { leaves(node.consequent); leaves(node.alternate); }
      else if (node?.type === 'StringLiteral') keys.push(node.value);
    }
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 't' && node.arguments[1]?.type === 'ConditionalExpression') leaves(node.arguments[1]);
      for (const [key, value] of Object.entries(node)) {
        if (['loc', 'start', 'end', 'extra', 'comments', 'tokens'].includes(key)) continue;
        if (Array.isArray(value)) value.forEach(visit); else visit(value);
      }
    }
    visit(ast.program);
  }
  return keys;
}
candidates.conditionalAlternatives = await conditionalKeys(new URL('../src/pdf/', import.meta.url));
// Reviewed fixed lookups in multi-element arrays; computed fragments excluded.
Object.assign(candidates, JSON.parse(await readFile(new URL('./localization-pdf-extra-keys.json', import.meta.url), 'utf8')));
const ids = process.argv.slice(2);
if (!ids.length) throw new Error('Pass one or more locale IDs.');
for (const id of ids) {
  if (!webLocales.some(item => item.id === id) || id === 'en' || id === 'zh') throw new Error(`Expected a translated locale ID: ${id}`);
  const translation = JSON.parse(await readFile(new URL(`../src/app/locales/${id}.json`, import.meta.url), 'utf8'));
  const copy = await webCopyWithMessages(id, translation);
  const groups = Object.fromEntries(Object.entries(candidates).map(([name, keys]) => {
    const unique = [...new Set(keys)];
    return [name, { total: unique.length, missing: unique.filter(key => !Object.hasOwn(copy.messages, key)) }];
  }));
  console.log(JSON.stringify({ locale: id, groups }));
}
