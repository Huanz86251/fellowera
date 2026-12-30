// A visitor can copy a heading after the browser has changed its case.
// Let the browser render the title in its own language before searching.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { env } from 'node:process';
import { chromium } from 'playwright';
import { baseToolCopy, pdfActionSearchTerms, searchPublicToolPages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { findPdfTools, readerEditorTools } from '../../src/pdf/tool-catalog.js';

const routes = [
  ['extract-pdf-attachments', 'attachments'], ['pdf-opening-view', 'opening-view'],
  ['pdf-document-title', 'document-properties'], ['add-page-numbers-to-pdf', 'running-labels'],
  ['copy-pages-within-one-pdf', 'copy-pages'], ['delete-pdf-pages', 'delete-pages'],
  ['remove-blank-pdf-pages', 'blank-pages'], ['remove-duplicate-pdf-pages', 'duplicate-pages'],
  ['rotate-pdf', 'rotate-pages'], ['resize-pdf-pages', 'page-size'],
  ['extract-pdf-pages', 'extract-pages'], ['split-pdf', 'split-pages'],
];
const actions = [...new Set([...readerEditorTools, ...routes.map(([, action]) => action)])].map(id => ({ id }));
const browser = await chromium.launch({ executablePath: env.STRATA_BROWSER });
let total = 0;
try {
  const page = await browser.newPage({ offline: true });
  for (const { id, base, tag } of webLocales) {
    const copy = id === base ? baseToolCopy(id) : JSON.parse(await readFile(
      new URL('../../src/app/locales/' + id + '.json', import.meta.url), 'utf8'));
    const labels = routes.map(([slug]) => copy.tools[slug][0]);
    const titles = await page.evaluate(({ labels, tag }) => {
      document.documentElement.lang = tag;
      const headings = labels.map(label => {
        const heading = document.createElement('h2');
        heading.textContent = label;
        return heading;
      });
      document.body.replaceChildren(...headings);
      return ['uppercase', 'lowercase'].map(style => {
        document.body.style.textTransform = style;
        return headings.map(heading => heading.innerText);
      });
    }, { labels, tag });
    if (id === 'tr') assert.ok(titles[0].some(label => label.includes('İ')), 'Turkish uppercase must preserve the dot');
    const t = (zh, en) => copy.messages[en] ?? (id === 'zh' ? zh : en);
    const terms = pdfActionSearchTerms(copy, id);
    for (const row of titles) for (const [index, label] of row.entries()) {
      const [slug, action] = routes[index];
      const first = searchPublicToolPages(label, copy, undefined, id).results[0]?.id;
      const tool = findPdfTools(actions, label, undefined, t, terms)[0]?.id;
      assert.deepEqual([first, tool], [slug, action], id + ': ' + label);
      total++;
    }
  }
} finally {
  await browser.close();
}
assert.equal(total, 2 * routes.length * webLocales.length);
console.log('Checked', total, 'rendered PDF headings in the public search and the reader.');
