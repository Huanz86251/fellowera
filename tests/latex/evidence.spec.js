import { delayClipboardPermission } from '../fixtures/clipboard-permission.mjs';
import { chooseWorkbenchLayout, workbenchLayoutOption, openWithExample, pdfToolbarAction, sourceToolbarAction } from './start-project.mjs';
import { expect, test } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument } from 'pdf-lib';
import { buildLineChart } from '../../src/evidence/line-chart.js';
import { exportProject, openProjectArchive } from '../../src/latex/archive.js';
import { tableSource } from '../../src/latex/authoring.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';
import { startWorkspaceReview } from '../../scripts/workspace-review.mjs';
import { connectEvidenceReview } from '../fixtures/evidence/browser-assistant.mjs';
import { candidateCitationSources, citationSource, groupedTexClaim, groupedTexCommand, groupedTexMain, quote as sourcePassage,
  repeatedSourcePassage, texWithCite } from '../fixtures/evidence/citation-files.mjs';
import { april, aprilB, january, januaryB, makeEvidenceWorkbook, march, marchB } from '../fixtures/evidence/monthly-workbooks.mjs';

const control = (scope, name) => scope.getByRole('button', { name, exact: true });
const source = (page) => page.locator('.cm-content');
const scene = (page) => page.locator('.latex-stage');
const printedText = (page) => scene(page).locator('.latex-paper .textLayer');
const prose = 'Measured decline was 14.2% for January';
const adjusted = 'Measured decline was 13.2% for January';
const base = '\\documentclass{article}\n\\begin{document}\n\\input{chapters/results}\n\nControl reading was 14.2\\%.\n\\end{document}\n';

async function fetchDownload(page, button) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return readFile(await download.path());
}

async function replaceSource(page, text) {
  const editor = source(page);
  await editor.focus();
  await editor.press('ControlOrMeta+a');
  await editor.press('Backspace');
  await expect(editor).toHaveText('');
  await page.keyboard.insertText(text);
  await expect(editor.locator('.cm-line')).toHaveText(text.split('\n'));
}

async function addAuthorLine(page, text) {
  await expect(source(page)).toContainText('Control reading was');
  await source(page).press('Control+End');
  await source(page).press('ArrowUp');
  await source(page).press('Home');
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect(source(page)).toContainText(text);
}

async function joinReviewProject(host, peer) {
  await control(host, 'Share').click();
  await host.getByLabel('Relay address').fill('ws://127.0.0.1:' + (process.env.STRATA_LATEX_TEST_RELAY_PORT || '4192'));
  await host.getByLabel('Display name').fill('Lead author');
  await control(host, 'Connect').click();
  await expect(host.getByText('Synced', { exact: true })).toBeVisible();
  const invite = await host.getByLabel('Invite link (grants edit access)').inputValue();
  await host.keyboard.press('Escape');
  await peer.goto(invite);
  await peer.getByLabel('Display name').fill('Lin');
  await control(peer, 'Join project').click();
  await expect(source(peer)).toContainText('Control reading was');
}

async function openResultsChapter(page) {
  const file = control(page, 'results.tex');
  if (!await file.isVisible()) await control(page, 'chapters').click();
  await file.click();
}

async function verifyPdf(bytes) {
  const loading = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await loading.promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      pages.push((await (await pdf.getPage(number)).getTextContent()).items.map((item) => item.str).join(' '));
    }
    return pages.join('\n');
  } finally { await loading.destroy(); }
}

test('reviews a printed index line, its scoped TeX candidates and the original selection', async ({ page, baseURL }, testInfo) => {
  const term = 'Deferred payment';
  const marker = '\\index{settlement@' + term + '}';
  const project = {
    title: 'Field procurement notes', main: 'paper/main.tex', engine: 'pdflatex',
    files: {
      'paper/main.tex': [
        '\\documentclass{article}', '\\usepackage{makeidx}', '\\usepackage{hyperref}',
        '\\makeindex', '\\newcommand{\\compiledIndexMark}{\\index{Generated schedule}}',
        '\\begin{document}', '\\input{parts/supplier}', '\\clearpage',
        '\\input{parts/validation}', '\\clearpage', '\\printindex', '\\end{document}',
      ].join('\n'),
      'paper/parts/supplier.tex': '\\section{Supplier review}\n' + term + ' is offered here' + marker + '.',
      'paper/parts/validation.tex': '\\section{Validation}\nA draft mentions deferred payment.\n' +
        'The confirmed schedule is here' + marker + '.\n\\index{Terms!Deferment}\\compiledIndexMark',
      'paper/parts/not-included.tex': 'Draft reference material' + marker + '.',
    },
  };
  const zip = Buffer.from(await (await exportProject(project)).arrayBuffer());
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({ name: 'index-evidence.zip', mimeType: 'application/zip', buffer: zip });
  await expect(source(page)).toContainText('printindex');
  await control(page, 'Compile').click();
  await expect(page.locator('.latex-page-controls')).toContainText('/ 3', { timeout: 65_000 });
  const pageNumber = page.getByRole('textbox', { name: 'PDF page number' });
  await pageNumber.fill('3');
  await pageNumber.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Evidence review' });
  async function askPrintedIndex(label) {
    const output = scene(page).locator('.latex-paper[data-page="3"] .textLayer span').filter({ hasText: label }).first();
    await expect(output).toBeVisible();
    await output.scrollIntoViewIfNeeded();
    const point = await output.evaluate((span, text) => {
      const node = span.firstChild;
      const start = node.textContent.indexOf(text);
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const selected = window.getSelection();
      selected.removeAllRanges();
      selected.addRange(range);
      const rect = range.getClientRects()[0];
      return { text: selected.toString(), x: rect.left + 5, y: rect.top + rect.height / 2 };
    }, label);
    expect(point.text).toBe(label);
    const preview = scene(page);
    const askAction = page.getByRole('menuitem', { name: 'Ask about this selection' });
    await preview.focus();
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await expect(askAction).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await expect(askAction).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(label);
    await page.keyboard.press('Escape');
    await expect(preview).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(label);
    await page.keyboard.press('ContextMenu');
    await expect(askAction).toBeFocused();
    await page.keyboard.press('Enter');
  }
  await askPrintedIndex(term);
  await panel.getByRole('textbox', { name: 'What would you like to check?' }).fill('Which source markers could produce this printed index entry?');
  await control(panel, 'Read selection').click();
  const index = panel.getByRole('region', { name: 'Printed index entry' });
  await expect(index.getByText('Listed pages 1, 2', { exact: true })).toBeVisible();
  await expect(index.getByRole('listitem')).toHaveCount(2);
  await expect(index).not.toContainText('not-included');
  await expect(index.getByText('Candidate TeX markers')).toBeVisible();
  await testInfo.attach('printed-index-candidates', { body: await page.screenshot(), contentType: 'image/png' });

  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  try {
    const first = await connectEvidenceReview(panel, relay);
    const { value: privateRead } = await first.call('read_evidence_selection');
    expect(privateRead.content.printedIndex).toBeUndefined();
    const query = { format: 'latex', query: 'candidate TeX markers' };
    const ungranted = await first.call('list_workspace_actions', query);
    expect(ungranted.value.actions.find(({ id }) => id === 'assistant.read_printed_index').state).toBe('requires-grant');
    await control(first.assistant, 'Disconnect and revoke access').click();
    const granted = await connectEvidenceReview(panel, relay, { printedIndex: true });
    const { value: reading } = await granted.call('read_evidence_selection');
    expect(reading.content.printedIndex).toMatchObject({ status: 'verified-print', term, page: 3, references: '1, 2', candidateCount: 2 });
    expect(reading.content.printedIndex.candidates).toMatchObject([
      { path: 'paper/parts/supplier.tex', text: marker, line: 2, status: 'candidate' },
      { path: 'paper/parts/validation.tex', text: marker, line: 3, status: 'candidate' },
    ]);
    const catalog = await granted.call('list_workspace_actions', query);
    expect(catalog.value.actions.find(({ id }) => id === 'assistant.read_printed_index'))
      .toMatchObject({ state: 'authorized', tool: 'read_evidence_selection' });
    await control(granted.assistant, 'Disconnect and revoke access').click();
    await expect.poll(async () => (await granted.call('read_evidence_selection')).error?.code).toBe('disconnected');
    await testInfo.attach('printed-index-granted-selection', { body: JSON.stringify(reading.content.printedIndex, null, 2), contentType: 'application/json' });
  } finally { await relay.close(); }
  await panel.locator('.evidence-current-question > summary').click();
  await index.getByRole('button', { name: /paper\/parts\/validation\.tex/ }).click();
  await expect(source(page)).toHaveAttribute('aria-label', 'paper/parts/validation.tex');
  await expect(source(page)).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(marker);
  await control(panel, 'Close evidence review').click();
  await expect(pageNumber).toHaveValue('3');
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(term);

  const download = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
  const exported = await verifyPdf(download);
  expect(exported).toContain('Deferred payment,');
  expect(exported).toContain('Generated schedule,');
  await testInfo.attach('printed-index.pdf', { body: download, contentType: 'application/pdf' });
  await askPrintedIndex('Generated schedule');
  await control(panel, 'Read selection').click();
  await expect(index.getByText('Index location needs confirmation')).toBeVisible();
  await expect(index.getByRole('button')).toHaveCount(0);
  await expect(panel.getByLabel('Grant this printed index entry and displayed candidate TeX markers')).toHaveCount(0);
});

async function readPrintedCitation(page, physical = 1, marker = 1) {
  const firstLine = scene(page).locator('.latex-paper[data-page="' + physical + '"] .textLayer span')
    .filter({ hasText: 'Both sides inform the model' }).first();
  await expect(firstLine).toBeVisible({ timeout: 65_000 });
  await firstLine.scrollIntoViewIfNeeded();
  const start = await firstLine.evaluate((span) => {
    const layer = span.closest('.textLayer');
    const children = [...layer.querySelectorAll('span')];
    const marker = children.slice(children.indexOf(span) + 1).find((node) => node.textContent.includes(']'));
    const end = span.textContent.includes(']') ? span : marker;
    const range = document.createRange();
    range.setStart(span.firstChild, 0);
    range.setEnd(end.firstChild, end.textContent.indexOf(']') + 1);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const rect = range.getClientRects()[0];
    return { x: rect.left + 10, y: rect.top + rect.height / 2, text: selection.toString().trim() };
  });
  expect(start.text).toMatch(new RegExp('^Both sides inform the model\\s*\\[' + marker + '\\]$', 'u'));
  await page.mouse.click(start.x, start.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Ask about this selection' }).click();
  const panel = page.getByRole('complementary', { name: 'Evidence review' });
  await control(panel, 'Read selection').click();
  return panel;
}

test('locates the TeX command for a citation group and carries its chosen reference through renumbering', async ({ page, baseURL }, testInfo) => {
  const archive = await exportProject({ title: 'Group citation review', engine: 'pdflatex', main: 'main.tex',
    files: { 'main.tex': groupedTexMain, 'chapters/claim.tex': groupedTexClaim } });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'group-citation.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(source(page)).toContainText('chapters/claim');
  await control(page, 'Compile').click();
  const rendered = scene(page).locator('.latex-paper[data-page="1"]');
  const links = rendered.getByRole('button', { name: 'Jump to reference in PDF' });
  await expect(links).toHaveCount(3, { timeout: 65_000 });
  await links.nth(1).focus();
  await page.keyboard.press('Shift+F10');
  const ask = page.getByRole('menuitem', { name: 'Ask about this selection' });
  await expect(ask).toBeFocused();
  await ask.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Evidence review' });
  const marker = /\[\s*1,\s*2,\s*3\s*\]/u;
  await expect(panel.getByRole('blockquote')).toHaveText(marker);
  await control(panel, 'Read selection').click();
  const mapped = panel.getByRole('region', { name: 'TeX citation command' });
  await expect(mapped).toContainText('chapters/claim.tex');
  await expect(mapped.locator('code')).toHaveText(groupedTexCommand);
  await panel.getByRole('textbox', { name: 'What would you like to check?' }).fill('Review the middle reference in this citation group.');

  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  try {
    await control(panel, 'Ask a local assistant').click();
    const { call, assistant } = await connectEvidenceReview(panel, relay);
    const { value } = await call('read_evidence_selection');
    expect(value.target.quote).toMatch(marker);
    expect(value.content.tex).toMatchObject({ path: 'chapters/claim.tex', kind: 'citation', text: groupedTexCommand, readOnly: true });
    expect(value.content.bibliography).toEqual({
      status: 'linked', sourceText: 'unchecked',
      entries: [['calibration', '1'], ['encoder2019', '2'], ['controls', '3']].map(([key, printedNumber]) =>
        ({ key, page: 2, printedNumber })),
    });
    const copy = control(assistant, 'Copy review request');
    const denyCopy = await delayClipboardPermission(page, () => copy.click());
    await control(assistant, 'Disconnect and revoke access').click();
    await expect(copy).toHaveCount(0);
    expect(await denyCopy()).toBe(0);
  } finally { await relay.close(); }

  await control(panel, 'Check cited passage').click();
  const passage = page.getByRole('dialog', { name: 'Check cited passage' });
  await passage.getByLabel('Bibliography entry').selectOption('cite.encoder2019');
  await passage.getByLabel('Choose source PDFs').setInputFiles(await citationSource());
  await passage.getByLabel('Exact passage to find').fill(sourcePassage);
  await control(passage, 'Search selected PDFs').click();
  await expect(passage.getByRole('blockquote').last()).toHaveText(sourcePassage);
  await control(passage, 'Include in evidence PDF').click();
  await control(panel, 'Close evidence review').click();

  const revised = groupedTexMain.replace('\\input{chapters/claim}', 'Background appears in \\cite{background}.\\newpage\n\\input{chapters/claim}')
    .replace('\\bibitem{calibration}', '\\bibitem{background} Earlier background work. 2015.\n\\bibitem{calibration}');
  await control(page, 'main.tex').click();
  await replaceSource(page, revised);
  await expect(source(page)).toContainText('Background appears in');
  const saved = control(page, 'Manuscript evidence · 1');
  await expect(saved).toBeDisabled();
  await control(page, 'Compile').click();
  await expect(saved).toBeEnabled({ timeout: 65_000 });
  await saved.click();
  const delivery = page.getByRole('dialog', { name: 'Export manuscript versions' });
  await expect(delivery.getByText('Earlier review retained · current page 2')).toBeVisible();
  const renumbered = /\[\s*2,\s*3,\s*4\s*\]/u;
  await expect(delivery.getByRole('blockquote').first()).toHaveText(renumbered);
  const pdf = await fetchDownload(page, control(delivery, 'Download manuscript'));
  await control(delivery, 'Preview evidence PDF').click();
  const annotated = await fetchDownload(page, control(delivery, 'Download evidence PDF'));
  expect(annotated.subarray(0, pdf.length)).toEqual(pdf);
  expect(await verifyPdf(annotated)).toBe(await verifyPdf(pdf));
  const current = getDocument({ data: new Uint8Array(pdf), verbosity: 0 });
  try {
    const document = await current.promise;
    const [destination] = await document.getDestination('cite.encoder2019');
    expect(await document.getPageIndex(destination)).toBe(2);
  } finally { await current.destroy(); }
  await writeFile(testInfo.outputPath('group-citation-manuscript.pdf'), pdf);
  await writeFile(testInfo.outputPath('group-citation-evidence.pdf'), annotated);
  const zip = await fetchDownload(page, control(delivery, 'Download review ZIP with evidence'));
  await writeFile(testInfo.outputPath('group-citation-review.zip'), zip);
  const shared = await openProjectArchive(new File([zip], 'group-citation-review.zip'));
  const record = shared.manuscriptEvidence.records[0];
  expect(record).toMatchObject({ location: { page: 2, quote: expect.stringMatching(renumbered) },
    origin: { location: { page: 1, quote: expect.stringMatching(marker) } },
    evidence: { citation: { key: 'encoder2019', page: 2 }, source: { page: 2, quote: sourcePassage } } });
  const [{ path, from, to }] = shared.manuscriptEvidence.bindings;
  expect(path).toBe('chapters/claim.tex');
  expect(shared.files[path].slice(from, to)).toBe(groupedTexCommand);
});

test('opens the TeX command for a compressed citation range and leaves the interior number unconfirmed', async ({ page, baseURL }) => {
  const main = groupedTexMain.replace('\\usepackage{hyperref}', '\\usepackage[numbers,sort&compress]{natbib}\n\\usepackage{hyperref}');
  const zip = await exportProject({ title: 'Compressed citations', engine: 'pdflatex', main: 'main.tex',
    files: { 'main.tex': main, 'chapters/claim.tex': groupedTexClaim } });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'compressed-citations.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
  });
  await expect(source(page)).toContainText('chapters/claim');
  await control(page, 'Compile').click();
  const links = scene(page).locator('.latex-paper[data-page="1"] button.latex-pdf-link');
  await expect(links).toHaveCount(2, { timeout: 65_000 });
  await links.last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Ask about this selection' }).click();
  const panel = page.getByRole('complementary', { name: 'Evidence review' });
  await expect(panel.getByRole('blockquote')).toHaveText(/\[\s*1\s*[–—-]\s*3\s*\]/u);
  await control(panel, 'Read selection').click();
  await expect(panel.getByRole('region', { name: 'TeX citation command' }).locator('code')).toHaveText(groupedTexCommand);
  await expect(panel.getByText('Unconfirmed numbers [2]', { exact: true })).toBeVisible();
  await expect(control(panel, 'Open bibliography entry calibration')).toBeVisible();
  await expect(control(panel, 'Open bibliography entry controls')).toBeVisible();
  await expect(control(panel, 'Open bibliography entry encoder2019')).toHaveCount(0);
});

test('reads the actual TeX citation link and reopens the separately delivered evidence PDF', async ({ page, baseURL }, testInfo) => {
  const project = { title: 'Citation review', engine: 'pdflatex', main: 'main.tex', files: { 'main.tex': texWithCite } };
  const archive = await exportProject(project, []);
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'citation-review.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(source(page)).toContainText('cite{encoder2019}');
  await control(page, 'Compile').click();
  const panel = await readPrintedCitation(page);
  const inventory = control(panel, 'Tools and access');
  await inventory.click();
  const tools = page.getByRole('dialog', { name: 'Tools and access' });
  const actionSearch = tools.getByRole('searchbox', { name: 'Find an action' });
  await expect(actionSearch).toBeFocused();
  await actionSearch.fill('Review ZIP with evidence');
  await expect(tools.getByRole('listitem').filter({ has: page.getByText('Review ZIP with evidence', { exact: true }) }))
    .toContainText('Unavailable here');
  await page.keyboard.press('Escape');
  await expect(tools).toBeHidden();
  await expect(inventory).toBeFocused();
  const link = control(panel, 'Open bibliography entry encoder2019');
  await link.click();
  const bibliography = page.getByRole('dialog', { name: 'Bibliography in the manuscript' });
  await expect(bibliography.getByText('Page 2', { exact: true })).toBeVisible();
  await expect(bibliography.locator('.textLayer')).toContainText('Encoder authors.');
  await page.keyboard.press('Escape');
  await expect(link).toBeFocused();
  const baseline = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));

  await control(panel, 'Check cited passage').click();
  const review = page.getByRole('dialog', { name: 'Check cited passage' });
  await review.getByLabel('Choose source PDFs').setInputFiles(await citationSource());
  await review.getByLabel('Exact passage to find').fill(sourcePassage);
  await control(review, 'Search selected PDFs').click();
  await expect(review.getByRole('heading', { name: 'Language representations.pdf · Physical page 2' })).toBeFocused();
  await expect(review.getByRole('blockquote').last()).toHaveText(sourcePassage);
  await control(review, 'Include in evidence PDF').click();
  await control(panel, 'Export manuscript versions').click();
  const delivery = page.getByRole('dialog', { name: 'Export manuscript versions' });
  const original = await fetchDownload(page, control(delivery, 'Download manuscript'));
  expect(original).toEqual(baseline);
  await control(delivery, 'Preview evidence PDF').click();
  await expect(control(delivery, 'Download evidence PDF')).toBeEnabled();
  const annotated = await fetchDownload(page, control(delivery, 'Download evidence PDF'));
  await writeFile(testInfo.outputPath('VITEX-manuscript.pdf'), original);
  await writeFile(testInfo.outputPath('VITEX-evidence.pdf'), annotated);
  expect(annotated.subarray(0, original.length)).toEqual(original);
  expect(await verifyPdf(annotated)).toBe(await verifyPdf(original));
  const pending = getDocument({ data: new Uint8Array(annotated), verbosity: 0 });
  try {
    const pdf = await pending.promise;
    const annotations = await (await pdf.getPage(1)).getAnnotations();
    expect(annotations.find(({ subtype }) => subtype === 'Highlight').contentsObj.str).toContain(sourcePassage);
    expect(annotations.find(({ subtype }) => subtype === 'Highlight').contentsObj.str).toContain('support needs review');
  } finally { await pending.destroy(); }
  const recipient = await page.context().newPage();
  try {
    await recipient.goto(new URL('?lang=en', baseURL).href);
    await recipient.getByLabel('Choose a local file').setInputFiles({ name: 'Typeset proof for a reviewer.pdf',
      mimeType: 'application/pdf', buffer: annotated });
    await recipient.getByRole('button', { name: 'Manuscript evidence · 1', exact: true }).click();
    const archive = recipient.getByRole('dialog', { name: 'Manuscript evidence' });
    await expect(archive.getByRole('blockquote')).toContainText(sourcePassage);
    await archive.getByText('Preview recorded source', { exact: true }).click();
    await expect(archive.getByRole('img', { name: 'Recorded source crop' })).toBeVisible();
  } finally { await recipient.close(); }
});

test('reviews the exact linked number in ViTeX and keeps it through citation renumbering', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(150_000);
  const command = '\\cite{encoder2019}';
  const claim = 'Both sides inform the model ' + command + '. An unrelated label [1].\n';
  const main = texWithCite.replace(/Both sides inform the model[\s\S]+?(?=\\newpage)/u, '\\input{chapters/claim}\n');
  const revised = main.replace('\\input{chapters/claim}', 'An overview cites \\cite{background}.\n\\newpage\n\\input{chapters/claim}')
    .replace('\\bibitem{encoder2019}', '\\bibitem{background} Earlier background work. 2015.\n\\bibitem{encoder2019}');
  const archive = await exportProject({ title: 'Linked citation review', engine: 'pdflatex', main: 'main.tex',
    files: { 'main.tex': main, 'chapters/claim.tex': claim } });
  const site = new URL('latex/?lang=en', baseURL).href;
  await page.goto(site);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'linked-citation.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(source(page)).toContainText('chapters/claim');
  await control(page, 'Compile').click();
  const link = control(scene(page).locator('.latex-paper[data-page="1"]'), 'Jump to reference in PDF');
  const menu = page.getByRole('menuitem', { name: 'Ask about this selection' });
  const pageNumber = page.getByRole('textbox', { name: 'PDF page number' });
  await expect(link).toBeVisible({ timeout: 65_000 });
  await link.click();
  await expect(pageNumber).toHaveValue('2');
  await pageNumber.fill('1');
  await pageNumber.press('Enter');
  await expect(link).toBeVisible();

  const literal = printedText(page).locator('span').filter({ hasText: 'An unrelated label [1]' });
  const spot = await literal.evaluate((span) => {
    const index = span.textContent.lastIndexOf('[1]');
    const range = document.createRange();
    range.setStart(span.firstChild, index);
    range.setEnd(span.firstChild, index + 3);
    const box = range.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  await page.mouse.click(spot.x, spot.y, { button: 'right' });
  await expect(menu).toBeHidden();
  await page.keyboard.press('Escape');
  await link.focus();
  await link.click({ button: 'right' });
  await expect(menu).toBeFocused();
  await menu.press('Escape');
  await expect(menu).toBeHidden();
  await expect(link).toBeFocused();
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('');

  await link.press('Shift+F10');
  await expect(menu).toBeFocused();
  await menu.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Evidence review' });
  const question = panel.getByRole('textbox', { name: 'What would you like to check?' });
  await expect(question).toBeFocused();
  await expect(panel.getByRole('blockquote')).toHaveText('[1]');
  await question.fill('Which source command produced this printed number?');
  await control(panel, 'Ask a local assistant').click();
  const mapped = panel.getByRole('region', { name: 'TeX citation command' });
  await expect(mapped).toContainText('chapters/claim.tex');
  await expect(mapped.locator('code')).toHaveText(command);
  await expect(control(mapped, 'Preview source change')).toHaveCount(0);
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  try {
    const { call, assistant } = await connectEvidenceReview(panel, relay);
    const { value } = await call('read_evidence_selection');
    const from = claim.indexOf(command);
    expect(value.target).toMatchObject({ page: 1, quote: '[1]' });
    expect(value.content.text).toBe('[1]');
    expect(value.content.tex).toEqual({ path: 'chapters/claim.tex', kind: 'citation', line: 1, start: from,
      end: from + command.length, text: command, truncated: false, readOnly: true });
    expect(value.content.bibliography).toMatchObject({ status: 'linked', sourceText: 'unchecked', entries: [{ key: 'encoder2019', page: 2 }] });
    expect(value.content).not.toHaveProperty('linkedReference');
    await expect(assistant.getByLabel('Allow the assistant to prepare proposals')).toHaveCount(0);
    await control(assistant, 'Show question and selection').click();
    await control(assistant, 'Disconnect and revoke access').click();
    const bibliographyLink = control(panel, 'Open bibliography entry encoder2019');
    await bibliographyLink.click();
    const bibliography = page.getByRole('dialog', { name: 'Bibliography in the manuscript' });
    await expect(bibliography.locator('.textLayer')).toContainText('Encoder authors.');
    await page.keyboard.press('Escape');
    await expect(bibliographyLink).toBeFocused();

    await control(mapped, 'Open TeX source').click();
    await expect(source(page)).toContainText(command);
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(command);
    await control(panel, 'Close evidence review').click();
    await expect(link).toBeFocused();
    await expect(pageNumber).toHaveValue('1');
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe('[1]');
  } finally { await relay.close(); }

  await link.press('Shift+F10');
  await expect(menu).toBeFocused();
  await menu.press('Enter');
  await control(panel, 'Read selection').click();
  await control(panel, 'Check cited passage').click();
  const review = page.getByRole('dialog', { name: 'Check cited passage' });
  await review.getByLabel('Choose source PDFs').setInputFiles(await citationSource());
  await review.getByLabel('Exact passage to find').fill(sourcePassage);
  await control(review, 'Search selected PDFs').click();
  await expect(review.getByRole('blockquote').last()).toHaveText(sourcePassage);
  await control(review, 'Include in evidence PDF').click();
  await control(panel, 'Close evidence review').click();

  await control(page, 'main.tex').click();
  await replaceSource(page, revised);
  await expect(source(page)).toContainText('An overview cites');
  const saved = control(page, 'Manuscript evidence · 1');
  await expect(saved).toBeDisabled();
  await control(page, 'Compile').click();
  await expect(saved).toBeEnabled({ timeout: 65_000 });
  await saved.click();
  const delivery = page.getByRole('dialog', { name: 'Export manuscript versions' });
  await expect(delivery.getByText('Earlier review retained · current page 2')).toBeVisible();
  await expect(delivery.getByRole('blockquote').first()).toHaveText('[2]');

  const pdf = await fetchDownload(page, control(delivery, 'Download manuscript'));
  await control(delivery, 'Preview evidence PDF').click();
  const annotated = await fetchDownload(page, control(delivery, 'Download evidence PDF'));
  expect(annotated.subarray(0, pdf.length)).toEqual(pdf);
  expect(await verifyPdf(annotated)).toBe(await verifyPdf(pdf));
  await writeFile(testInfo.outputPath('linked-number-manuscript.pdf'), pdf);
  await writeFile(testInfo.outputPath('linked-number-evidence.pdf'), annotated);
  const zip = await fetchDownload(page, control(delivery, 'Download review ZIP with evidence'));
  await writeFile(testInfo.outputPath('linked-number-review.zip'), zip);
  const shared = await openProjectArchive(new File([zip], 'linked-number-review.zip'));
  const record = shared.manuscriptEvidence.records[0];
  expect(record).toMatchObject({ location: { page: 2, quote: '[2]' }, origin: { location: { page: 1, quote: '[1]' } },
    evidence: { citation: { key: 'encoder2019' }, source: { page: 2, quote: sourcePassage } } });
  const [{ path, from, to }] = shared.manuscriptEvidence.bindings;
  expect(path).toBe('chapters/claim.tex');
  expect(shared.files[path].slice(from, to)).toBe(command);
  const recipient = await browser.newPage({ viewport: { width: 320, height: 568 }, locale: 'zh-CN' });
  try {
    await recipient.goto(new URL('latex/?lang=zh', baseURL).href);
    await recipient.getByLabel('选择 LaTeX 项目').setInputFiles({
      name: 'linked-number-review.zip', mimeType: 'application/zip', buffer: zip,
    });
    await expect(source(recipient)).toContainText('chapters/claim');
    await control(recipient, '编译').click();
    const retained = control(recipient, '稿件证据 · 1');
    await expect(retained).toBeEnabled({ timeout: 65_000 });
    await retained.click();
    const reopened = recipient.getByRole('dialog', { name: '导出论文版本' });
    await expect(reopened.getByRole('blockquote').first()).toHaveText('[2]');
    await expect(reopened.getByText('保留原审阅记录 · 当前第 2 页')).toBeVisible();
    await expect(reopened.getByRole('checkbox')).toBeChecked();
    await recipient.screenshot({ path: testInfo.outputPath('zh-received-citation-320.png') });
    await control(reopened, '定位并继续核对').click();
    const resumed = recipient.getByRole('complementary', { name: '证据核对' });
    await expect(resumed.getByRole('blockquote').first()).toHaveText('[2]');
    await control(resumed, '读取选区').click();
    await expect(resumed.getByRole('region', { name: 'TeX 引文命令' }).locator('code')).toHaveText(command);
  } finally { await recipient.close(); }
});

test('shares one explicitly granted linked BibTeX entry over the local review relay', async ({ browser, baseURL }, testInfo) => {
  test.setTimeout(125_000);
  const chapter = 'chapters/claim.tex';
  const bibliography = 'references/estimates.bib';
  const key = 'estimator2026';
  const command = String.raw`\cite{estimator2026}`;
  const claim = 'The sampled estimate follows the cited method ' + command + '.\n';
  const entry = ['@misc{estimator2026,', '  author = {Lin Example},', '  title = {Scoped field notes},', '  year = {2026}', '}'].join('\n');
  const library = ['% WITHHELD HEADER', '@string{otherLabel = "WITHHELD MACRO"}',
    '@misc{background2018, title = {WITHHELD TITLE}}', entry, '% WITHHELD FOOTER'].join('\n');
  const main = String.raw`\documentclass{article}
\usepackage{hyperref}
\begin{document}
\input{chapters/claim}
\newpage
\bibliographystyle{plain}
\bibliography{references/estimates}
\end{document}
`;
  const zip = await exportProject({ title: 'Scoped BibTeX review', engine: 'pdflatex', main: 'main.tex',
    files: { 'main.tex': main, [chapter]: claim, [bibliography]: library } });
  const origin = new URL(baseURL).origin;
  const context = await browser.newContext({ baseURL, serviceWorkers: 'block' });
  const relay = await startWorkspaceReview({ origin });
  const host = new Client({ name: 'Local BibTeX acceptance', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../../scripts/workspace-review.mjs', import.meta.url)), 'mcp', relay.endpoint, 'codex'],
    env: { STRATA_REVIEW_CLIENT_KEY: relay.clientKey },
  });
  const refused = [];
  try {
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if ([origin, relay.endpoint].includes(url.origin) && !url.pathname.startsWith('/api/latex/')) return route.continue();
      refused.push(url.origin + url.pathname);
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    await page.goto(new URL('latex/?lang=en', baseURL).href);
    await page.getByLabel('Choose LaTeX project').setInputFiles({
      name: 'scoped-bibtex.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await expect(source(page)).toContainText('chapters/claim');
    await control(page, 'Compile').click();
    const link = control(scene(page).locator('.latex-paper[data-page="1"]'), 'Jump to reference in PDF');
    await expect(link).toBeVisible({ timeout: 65_000 });
    await link.press('Shift+F10');
    const ask = page.getByRole('menuitem', { name: 'Ask about this selection' });
    await expect(ask).toBeFocused();
    await ask.press('Enter');
    const panel = page.getByRole('complementary', { name: 'Evidence review' });
    await expect(panel.getByRole('blockquote')).toHaveText('[1]');
    await control(panel, 'Read selection').click();
    await expect(panel.getByRole('region', { name: 'TeX citation command' }).locator('code')).toHaveText(command);
    await panel.getByRole('textbox', { name: 'What would you like to check?' }).fill('Check the scoped citation.');
    await control(panel, 'Ask a local assistant').click();
    const assistant = panel.getByRole('region', { name: 'Local assistant' });
    const journal = assistant.locator('details.evidence-disclosures');
    const journalSummary = journal.locator(':scope > summary');
    const delivered = journal.locator('.evidence-disclosure-list > details');

    async function pair(approve) {
      await expect(assistant.getByLabel('Local relay address')).toBeVisible();
      const permission = assistant.getByRole('checkbox', { name: 'Grant this linked BibTeX entry', exact: true });
      await expect(permission).not.toBeChecked();
      await expect(permission).toHaveAccessibleDescription(/estimator2026.*references\/estimates\.bib.*Lines 4–8/u);
      await expect(assistant).not.toContainText('Scoped field notes');
      if (approve) await permission.check();
      return (await connectEvidenceReview(panel, relay)).runId;
    }
    async function read(runId) {
      const result = await host.callTool({ name: 'read_evidence_selection', arguments: { runId } });
      const text = JSON.parse(result.content[0].text);
      if (result.isError) return { error: text };
      expect(result.structuredContent).toEqual(text);
      expect(result.content[0].text).not.toMatch(/WITHHELD|background2018/u);
      expect(text.content.tex).toEqual({ path: chapter, kind: 'citation', line: 1, start: claim.indexOf(command),
        end: claim.indexOf(command) + command.length, text: command, truncated: false, readOnly: true });
      expect(text.content.bibliography).toMatchObject({ status: 'linked', sourceText: 'unchecked', entries: [{ key, page: 2 }] });
      return { value: text };
    }
    async function revoke(runId) {
      await control(assistant, 'Disconnect and revoke access').click();
      await expect(assistant.getByText('Disconnected and access revoked.', { exact: true })).toBeVisible();
      expect((await read(runId)).error).toMatchObject({ code: 'disconnected' });
    }

    const unchecked = await pair(false);
    await host.connect(transport);
    const { value: first } = await read(unchecked);
    expect(first.content).not.toHaveProperty('linkedReference');
    expect(JSON.stringify(first)).not.toContain('Scoped field notes');
    await expect(journalSummary).toHaveText('Shared with the assistant (1)');
    await journalSummary.click();
    await expect(delivered.first().locator(':scope > summary')).toContainText('TeX citation command');
    await expect(delivered.first().locator(':scope > summary')).not.toContainText('BibTeX entry');
    await revoke(unchecked);

    const approved = await pair(true);
    expect(approved).not.toBe(unchecked);
    expect((await read(unchecked)).error).toMatchObject({ code: 'out-of-scope' });
    const { value } = await read(approved);
    expect(value.content.linkedReference).toEqual({ key, path: bibliography, fromLine: 4, toLine: 8, entry });
    await expect(journalSummary).toHaveText('Shared with the assistant (2)');
    const receipt = delivered.last().locator(':scope > summary');
    await expect(receipt).toContainText('TeX citation command');
    await expect(receipt).toContainText(chapter);
    await expect(receipt).toContainText('BibTeX entry');
    await expect(receipt).toContainText(key);
    await expect(receipt).toContainText(bibliography);
    await expect(receipt).toContainText('Lines 4–8');
    await expect(delivered.last().locator('pre')).toHaveCount(0);
    await receipt.click();
    expect(JSON.parse(await delivered.last().locator('pre').textContent())).toEqual(value);
    await receipt.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('local-linked-bibtex-disclosure.png') });
    await receipt.click();

    const finding = await host.callTool({ name: 'submit_evidence_finding', arguments: {
      runId: approved, operationId: 'bibtex-locator-finding', targetId: value.target.id, revision: value.target.revision,
      statement: 'The local bibliography identifies the cited method.', status: 'direct', evidenceIds: [value.evidenceId],
    } });
    expect(finding.isError).not.toBe(true);
    const download = JSON.parse((await fetchDownload(page, control(assistant, 'Download assistant review'))).toString('utf8'));
    expect(download.findings[0].evidence[0].evidence.linkedReference).toEqual({ key, path: bibliography, fromLine: 4, toLine: 8 });
    expect(JSON.stringify(download)).not.toMatch(/Scoped field notes|WITHHELD/u);
    await revoke(approved);

    const unapprovedAgain = await pair(false);
    expect((await read(approved)).error).toMatchObject({ code: 'out-of-scope' });
    expect((await read(unapprovedAgain)).value.content).not.toHaveProperty('linkedReference');
    await expect(journalSummary).toHaveText('Shared with the assistant (3)');
    await revoke(unapprovedAgain);
    expect(refused).toEqual([]);
  } finally {
    await Promise.all([host.close(), context.close(), relay.close()]);
  }
});

test('retains a reviewed ViTeX citation after recompile and preserves changed claims as history', async ({ page, browser, browserName, baseURL }, testInfo) => {
  test.setTimeout(145_000);
  const first = String.raw`Both sides inform the model \cite{encoder2019}.`;
  const bibliography = 'Encoder authors. Language representations. 2019.';
  const main = texWithCite.replace(first + '\n\nAn unrelated label [1].',
    String.raw`\input{chapters/claim}
\newpage
\input{chapters/appendix}`).replace(bibliography, String.raw`\reviewedReference`)
    .replace(String.raw`\begin{document}`, String.raw`\newcommand{\reviewedReference}{${bibliography}}
\begin{document}`);
  const revised = main.replace(String.raw`\input{chapters/claim}`, String.raw`An overview cites \cite{background}.
\newpage
\input{chapters/claim}`).replace(String.raw`\bibitem{encoder2019}`, String.raw`\bibitem{background} Earlier background work. 2015.
\bibitem{encoder2019}`);
  const project = { title: 'Review through recompilation', engine: 'pdflatex', main: 'main.tex', files: {
    'main.tex': main, 'chapters/claim.tex': first + '\n\nPrimary protocol.\n', 'chapters/appendix.tex': first + '\n\nAppendix control.\n',
  } };
  const zip = await exportProject(project, []);
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({ name: 'revision.zip', mimeType: 'application/zip', buffer: Buffer.from(await zip.arrayBuffer()) });
  await expect(source(page)).toContainText('chapters/claim');
  await control(page, 'Compile').click();
  const panel = await readPrintedCitation(page);
  await control(panel, 'Check cited passage').click();
  const review = page.getByRole('dialog', { name: 'Check cited passage' });
  await review.getByLabel('Choose source PDFs').setInputFiles(await citationSource());
  await review.getByLabel('Physical source page').fill('2');
  await review.getByLabel('Exact passage to find').fill(sourcePassage);
  await control(review, 'Locate and preview passage').click();
  await expect(review.getByRole('blockquote').last()).toHaveText(sourcePassage);
  await review.getByLabel('Reviewer assessment').selectOption('supports');
  await control(review, 'Include in evidence PDF').click();
  await control(panel, 'Close evidence review').click();

  const saved = control(page, 'Manuscript evidence · 1');
  const delivery = page.getByRole('dialog', { name: 'Export manuscript versions' });
  async function recompile(text, confirmation) {
    await replaceSource(page, text);
    await expect(source(page)).toContainText(confirmation);
    await expect(saved).toBeDisabled();
    await control(page, 'Compile').click();
    await expect(saved).toBeEnabled({ timeout: 65_000 });
    await saved.click();
    await expect(delivery.getByRole('checkbox')).toBeVisible();
  }
  await recompile(revised, 'An overview cites');
  await expect(delivery.getByRole('checkbox')).toBeChecked();
  await expect(delivery.getByText('Earlier review retained · current page 2')).toBeVisible();
  await expect(delivery.getByRole('blockquote').first()).toContainText('[2]');
  const ordinary = await fetchDownload(page, control(delivery, 'Download manuscript'));
  await control(delivery, 'Preview evidence PDF').click();
  await expect(delivery.getByRole('img', { name: 'Evidence PDF page 2' })).toBeVisible();
  const moved = await fetchDownload(page, control(delivery, 'Download evidence PDF'));
  expect(moved.subarray(0, ordinary.length)).toEqual(ordinary);
  await writeFile(testInfo.outputPath('recompiled-manuscript.pdf'), ordinary);
  await writeFile(testInfo.outputPath('recompiled-evidence.pdf'), moved);
  await page.screenshot({ path: testInfo.outputPath('recompiled-delivery.png') });
  await control(delivery, 'Back to review').click();
  await expect(saved).toBeFocused();

  const directRelay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  try {
    for (const physical of [2, 3]) {
      const pageNumber = page.getByRole('textbox', { name: 'PDF page number' });
      await pageNumber.fill(String(physical));
      await pageNumber.press('Enter');
      const selected = await readPrintedCitation(page, physical, 2);
      await selected.getByRole('textbox', { name: 'What would you like to check?' }).fill('Find earlier evidence for this selection.');
      await control(selected, 'Ask a local assistant').click();
      await expect(selected.getByLabel('Local relay address')).toBeVisible();
      const { call, assistant } = await connectEvidenceReview(selected, directRelay, { carried: physical === 2 });
      const listing = await call('read_manuscript_evidence');
      if (physical === 2) {
        const { value: { entry } } = await call('read_manuscript_evidence', { noteId: listing.value.records[0].id });
        expect(entry.location).toMatchObject({ page: 2, quote: expect.stringContaining('[2]') });
        expect(entry.origin.location.page).toBe(1);
        expect(entry.manuscript).toBeUndefined();
      } else {
        await expect(assistant.getByLabel('Grant access to the evidence attached to this selection')).toHaveCount(0);
        expect(listing.error.code).toBe('out-of-scope');
      }
      await control(assistant, 'Disconnect and revoke access').click();
      await control(selected, 'Close evidence review').click();
    }
  } finally { await directRelay.close(); }

  await recompile(revised.replace(bibliography, 'Another work under the same key. 2025.'), 'Another work under the same key.');
  await expect(delivery.getByRole('checkbox')).not.toBeChecked();
  await expect(delivery.getByText('Earlier evidence · bibliography needs review')).toBeVisible();
  await expect(control(delivery, 'Preview evidence PDF')).toBeDisabled();
  await control(delivery, 'Back to review').click();
  const sourceOnly = workbenchLayoutOption(page, 'Source only', { includeHidden: true });
  await chooseWorkbenchLayout(page, 'Source only');
  await expect(page.getByRole('region', { name: 'PDF preview' })).toBeHidden();
  await page.locator('.latex-export-menu > summary').click();
  await page.locator('.latex-delivery-trigger').click();
  await control(page, 'Review ZIP with evidence…').click();
  const findSaved = control(delivery, 'Find saved wording in this PDF');
  const find = page.getByRole('dialog', { name: 'Find in PDF' });
  const term = find.getByRole('textbox', { name: 'PDF search text' });
  await findSaved.click();
  await expect(term).toBeFocused();
  await expect(term).toHaveValue(/Both sides inform the model/u);
  await page.keyboard.press('Escape');
  await expect(find).toBeHidden();
  await expect(findSaved).toBeFocused();
  await expect(delivery.getByRole('checkbox')).not.toBeChecked();
  await control(delivery, 'Back to review').click();
  await expect(sourceOnly).toHaveAttribute('aria-pressed', 'true');
  await chooseWorkbenchLayout(page, 'Side by side');
  await recompile(revised, bibliography);
  await expect(delivery.getByRole('checkbox')).toBeChecked();
  await control(delivery, 'Back to review').click();

  const chapter = control(page, 'claim.tex');
  if (!await chapter.isVisible()) await control(page, 'chapters').click();
  await chapter.click();
  const replacement = 'Only left context is used';
  await recompile(first.replace('Both sides inform the model', replacement) + '\n\nPrimary protocol.\n', replacement);
  await expect(delivery.getByRole('checkbox')).not.toBeChecked();
  await expect(delivery.getByText('Earlier evidence · passage needs a new location')).toBeVisible();
  await expect(control(delivery, 'Preview evidence PDF')).toBeDisabled();
  await findSaved.click();
  await term.fill('Both sides inform the model');
  await control(find, 'Find').click();
  await expect(find.getByRole('status')).toHaveText('1 matching page');
  await find.getByRole('button', { name: /Page \d+.*Both sides inform the model/u }).click();
  await expect(find).toBeHidden();
  await expect(delivery).toBeHidden();
  await expect(page.locator('.latex-find-highlight').first()).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Evidence review' })).toBeHidden();
  await control(page, 'Manuscript evidence · 1').click();
  await expect(delivery.getByText('Earlier evidence · passage needs a new location')).toBeVisible();
  await delivery.getByRole('checkbox').check();
  await control(delivery, 'Preview evidence PDF').click();
  const history = await fetchDownload(page, control(delivery, 'Download evidence PDF'));
  await writeFile(testInfo.outputPath('recompiled-history.pdf'), history);
  expect(await verifyPdf(history)).toContain(replacement);
  expect(await verifyPdf(history)).toContain('Both sides inform the model');

  const recipient = await page.context().newPage();
  async function reopen(buffer) {
    await recipient.goto(new URL('?lang=en', baseURL).href);
    await recipient.getByLabel('Choose a local file').setInputFiles({ name: 'Received TeX manuscript.pdf', mimeType: 'application/pdf', buffer });
    await control(recipient, 'Manuscript evidence · 1').click();
    return recipient.getByRole('dialog', { name: 'Manuscript evidence' });
  }
  try {
    const opened = await reopen(moved);
    await expect(opened.getByText('Earlier review retained')).toBeVisible();
    await control(opened, 'Locate in this PDF').click();
    await expect(opened).toBeHidden();
    await expect(recipient.locator('.pdf-evidence-mark').first()).toBeVisible();
    await expect(recipient.getByRole('complementary', { name: 'Evidence review' })).toHaveCount(0);
    const historical = await reopen(history);
    await expect(historical.getByText('Earlier evidence · passage needs a new location')).toBeVisible();
    await expect(control(historical, 'Locate in this PDF')).toHaveCount(0);
  } finally {
    await recipient.close();
  }

  if (browserName === 'chromium') {
    const phone = await browser.newPage({ viewport: { width: 320, height: 568 }, deviceScaleFactor: 2,
      isMobile: true, hasTouch: true, locale: 'zh-CN' });
    try {
      await phone.goto(new URL('?lang=zh', baseURL).href);
      await phone.getByLabel('选择本地文件').setInputFiles({ name: '重编稿.pdf', mimeType: 'application/pdf', buffer: moved });
      await control(phone, '稿件证据 · 1').tap();
      const archive = phone.getByRole('dialog', { name: '稿件证据' });
      await expect(archive.getByText('main.pdf · 原审阅第 1 页', { exact: true })).toBeVisible();
      const [download] = await Promise.all([phone.waitForEvent('download'), control(archive, '下载普通稿').tap()]);
      expect(await readFile(await download.path())).toEqual(ordinary);
      const locate = control(archive, '在当前 PDF 中定位');
      await locate.scrollIntoViewIfNeeded();
      await phone.screenshot({ path: testInfo.outputPath('recompiled-recipient-320.png') });
      await locate.tap();
      await expect(archive).toBeHidden();
      await expect(phone.locator('.pdf-evidence-mark').first()).toBeVisible();
      await expect(phone.getByRole('complementary', { name: '证据核对' })).toHaveCount(0);
    } finally { await phone.close(); }
  }
});

test('shares selected evidence in a ViTeX review ZIP and reopens it in the editable project', async ({ page, browser, browserName, baseURL }, testInfo) => {
  test.setTimeout(178_000);
  const claim = String.raw`Both sides inform the model \cite{encoder2019}.`;
  const bibliography = 'Encoder authors. Language representations. 2019.';
  const main = texWithCite.replace(claim + '\n\nAn unrelated label [1].', String.raw`\input{chapters/claim}
\newpage
\input{chapters/appendix}`).replace(bibliography, String.raw`\reviewedReference`)
    .replace(String.raw`\begin{document}`, String.raw`\newcommand{\reviewedReference}{${bibliography}}
\begin{document}`);
  const project = { title: 'Editable evidence handoff', engine: 'pdflatex', main: 'main.tex', files: {
    'main.tex': main, 'chapters/claim.tex': claim + '\n\nPrimary protocol.\n',
    'chapters/appendix.tex': claim + '\n\nAppendix control.\n',
  } };
  const original = await exportProject(project);
  const site = new URL('latex/?lang=en', baseURL).href;
  async function open(reader, bytes, name = 'Editable evidence.review.zip') {
    await reader.goto(site);
    await reader.getByLabel('Choose LaTeX project').setInputFiles({ name, mimeType: 'application/zip', buffer: Buffer.from(bytes) });
    await expect(source(reader)).toContainText('chapters/claim');
    await control(reader, 'Compile').click();
  }
  await open(page, await original.arrayBuffer());
  await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
  await page.getByPlaceholder('Write a comment…').fill('Preserve the original control paragraph.');
  await control(page, 'Add comment').click();
  await page.keyboard.press('Escape');

  const attachment = await citationSource();
  for (const [physical, name] of [[1, 'Public study.pdf'], [2, 'Unshared study.pdf']]) {
    const pageNumber = page.getByRole('textbox', { name: 'PDF page number' });
    await pageNumber.fill(String(physical));
    await pageNumber.press('Enter');
    const panel = await readPrintedCitation(page, physical);
    await control(panel, 'Check cited passage').click();
    const review = page.getByRole('dialog', { name: 'Check cited passage' });
    await review.getByLabel('Choose source PDFs').setInputFiles({ ...attachment, name });
    await review.getByLabel('Physical source page').fill('2');
    await review.getByLabel('Exact passage to find').fill(sourcePassage);
    await control(review, 'Locate and preview passage').click();
    await expect(review.getByRole('blockquote').last()).toHaveText(sourcePassage);
    await review.getByLabel('Reviewer assessment').selectOption('supports');
    await control(review, 'Include in evidence PDF').click();
    await control(panel, 'Close evidence review').click();
  }

  await page.locator('.latex-export-menu > summary').click();
  await page.locator('.latex-delivery-trigger').click();
  const plain = await fetchDownload(page, control(page, 'Download review ZIP'));
  const ordinary = await openProjectArchive(new File([plain], 'plain.review.zip'));
  expect(ordinary.manuscriptEvidence).toBeUndefined();
  expect(ordinary.comments.map(({ body }) => body)).toContain('Preserve the original control paragraph.');
  await page.locator('.latex-export-menu > summary').click();
  await page.locator('.latex-delivery-trigger').click();
  await control(page, 'Review ZIP with evidence…').click();
  const delivery = page.getByRole('dialog', { name: 'Export manuscript versions' });
  await expect(delivery.getByRole('checkbox')).toHaveCount(2);
  await delivery.getByRole('checkbox', { name: /Unshared study/u }).uncheck();
  const exportZip = control(delivery, 'Download review ZIP with evidence');
  const copied = await fetchDownload(page, exportZip);
  await writeFile(testInfo.outputPath('editable-with-evidence.review.zip'), copied);
  await writeFile(testInfo.outputPath('editable-plain.review.zip'), plain);
  await page.screenshot({ path: testInfo.outputPath('review-zip-author.png') });
  const received = await openProjectArchive(new File([copied], 'received.review.zip'));
  expect(received.files).toEqual(ordinary.files);
  expect(received.comments).toEqual(ordinary.comments);
  expect(received.manuscriptEvidence.records).toHaveLength(1);
  expect(received.manuscriptEvidence.records[0]).toMatchObject({
    location: { page: 1, quote: 'Both sides inform the model [1]' },
    evidence: { source: { name: 'Public study.pdf', page: 2, quote: sourcePassage } },
  });
  expect(received.manuscriptEvidence.bindings).toEqual([expect.objectContaining({ path: 'chapters/claim.tex' })]);
  expect(JSON.stringify(received.manuscriptEvidence)).not.toContain('Unshared study.pdf');
  await control(delivery, 'Back to review').click();
  await expect(page.locator('summary[aria-label="File"]')).toBeFocused();

  const recipient = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  const touch = browserName === 'chromium';
  const narrow = await browser.newPage({ viewport: { width: 320, height: 568 }, acceptDownloads: true,
    ...(touch && { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }) });
  try {
    await open(narrow, copied);
    const narrowEntry = control(narrow, 'Manuscript evidence · 1');
    await expect(narrowEntry).toBeEnabled({ timeout: 65_000 });
    if (touch) await narrowEntry.tap();
    else await narrowEntry.click();
    const narrowDialog = narrow.getByRole('dialog', { name: 'Export manuscript versions' });
    const narrowLocate = control(narrowDialog, 'Locate and continue reviewing');
    await narrowLocate.scrollIntoViewIfNeeded();
    expect(await narrowLocate.evaluate((button) => {
      const r = button.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })).toBe(true);
    await narrow.screenshot({ path: testInfo.outputPath('review-zip-recipient-320.png') });
    if (touch) await narrowLocate.tap();
    else await narrowLocate.click();
    await expect(narrow.getByRole('complementary', { name: 'Evidence review' }).getByRole('blockquote').first()).toContainText('[1]');
    await narrow.close();

    await open(recipient, copied);
    const evidence = control(recipient, 'Manuscript evidence · 1');
    await expect(evidence).toBeEnabled({ timeout: 65_000 });
    const expanded = main.replace(String.raw`\input{chapters/claim}`, String.raw`Background \cite{other}.
\newpage
\input{chapters/claim}`).replace(String.raw`\bibitem{encoder2019}`, String.raw`\bibitem{other} Other work.
\bibitem{encoder2019}`);
    async function replaceSource(text) {
      await source(recipient).press('Control+a');
      await source(recipient).evaluate((editor, replacement) => {
        const event = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
        event.clipboardData.setData('text/plain', replacement);
        editor.dispatchEvent(event);
      }, text);
    }
    await replaceSource(expanded);
    await expect(source(recipient)).toContainText('Background');
    await recipient.reload();
    await expect(source(recipient)).toContainText('Background');
    await control(recipient, 'Compile').click();
    await expect(evidence).toBeEnabled({ timeout: 65_000 });
    await evidence.click();
    const resumed = recipient.getByRole('dialog', { name: 'Export manuscript versions' });
    await expect(resumed.getByText('Earlier review retained · current page 2')).toBeVisible();
    await control(resumed, 'Locate and continue reviewing').click();
    const continued = recipient.getByRole('complementary', { name: 'Evidence review' });
    await expect(continued.getByRole('textbox', { name: 'What would you like to check?' })).toBeFocused();
    await expect(continued.getByRole('blockquote').first()).toContainText('Both sides inform the model [2]');
    await expect(recipient.locator('.latex-paper[data-page="2"] [data-evidence="true"]')).toBeVisible();
    await expect(recipient.locator('.latex-paper[data-page="3"] [data-evidence="true"]')).toHaveCount(0);
    await continued.getByRole('textbox', { name: 'What would you like to check?' }).fill('Check the evidence that arrived in this project.');
    await control(continued, 'Ask a local assistant').click();
    await expect(continued.getByLabel('Local relay address')).toBeVisible();
    const firstGrant = await connectEvidenceReview(continued, relay, { carried: false });
    expect((await firstGrant.call('read_manuscript_evidence')).error.code).toBe('out-of-scope');
    await control(firstGrant.assistant, 'Disconnect and revoke access').click();
    const authorized = await connectEvidenceReview(continued, relay, { carried: true });
    const { value: catalog } = await authorized.call('list_workspace_actions', { format: 'latex', query: 'editable review ZIP evidence' });
    const action = catalog.actions.find(({ id }) => id === 'latex.tool.evidence-review-zip');
    expect(action).toMatchObject({ kind: 'workbench-tool', state: 'workbench-only', description: expect.stringContaining('File › Review and submission · ZIP › Review ZIP with evidence') });
    expect(action.tool).toBeUndefined();
    const feature = catalog.actions.find(({ id }) => id === 'latex.project');
    expect(feature.aliases).toContain('editable review ZIP evidence');
    expect(feature.aliases.length).toBeLessThanOrEqual(12);
    expect(feature.description.length).toBeLessThanOrEqual(420);
    expect(feature.description).toContain('selected manuscript evidence');
    const listed = await authorized.call('read_manuscript_evidence');
    const { value: { entry } } = await authorized.call('read_manuscript_evidence', { noteId: listed.value.records[0].id });
    expect(entry.location).toMatchObject({ page: 2, quote: 'Both sides inform the model [2]' });
    expect(entry.origin.location).toMatchObject({ page: 1, quote: 'Both sides inform the model [1]' });
    expect(entry.evidence.source).toMatchObject({ name: 'Public study.pdf', page: 2, quote: sourcePassage });
    expect(entry.manuscript).toBeUndefined();
    expect(entry.bindings).toBeUndefined();
    await control(authorized.assistant, 'Disconnect and revoke access').click();
    await control(continued, 'Close evidence review').click();

    const pageNumber = recipient.getByRole('textbox', { name: 'PDF page number' });
    await pageNumber.fill('3');
    await pageNumber.press('Enter');
    const duplicate = await readPrintedCitation(recipient, 3, 2);
    await duplicate.getByRole('textbox', { name: 'What would you like to check?' }).fill('Find evidence for this appendix claim.');
    await control(duplicate, 'Ask a local assistant').click();
    await expect(duplicate.getByLabel('Local relay address')).toBeVisible();
    const denied = await connectEvidenceReview(duplicate, relay);
    await expect(denied.assistant.getByLabel('Grant access to the evidence attached to this selection')).toHaveCount(0);
    expect((await denied.call('read_manuscript_evidence')).error.code).toBe('out-of-scope');
    await control(denied.assistant, 'Disconnect and revoke access').click();
    await control(duplicate, 'Close evidence review').click();

    await evidence.click();
    const repost = await fetchDownload(recipient, control(resumed, 'Download review ZIP with evidence'));
    const updated = await openProjectArchive(new File([repost], 'moved.review.zip'));
    expect(updated.manuscriptEvidence.records[0].location.page).toBe(2);
    expect(updated.manuscriptEvidence.records[0].origin.location.page).toBe(1);
    await writeFile(testInfo.outputPath('editable-evidence-recompiled.review.zip'), repost);

    await control(resumed, 'Back to review').click();
    await replaceSource(expanded.replace(bibliography, 'A different reference under the same key. 2025.'));
    await expect(source(recipient)).toContainText('A different reference under the same key.');
    await control(recipient, 'Compile').click();
    await expect(evidence).toBeEnabled({ timeout: 65_000 });
    await evidence.click();
    await expect(resumed.getByText('Earlier evidence · bibliography needs review')).toBeVisible();
    await expect(resumed.getByRole('checkbox')).not.toBeChecked();
    await expect(control(resumed, 'Locate and continue reviewing')).toHaveCount(0);

    await control(resumed, 'Back to review').click();
    await replaceSource(expanded);
    await expect(source(recipient)).toContainText(bibliography);
    await control(recipient, 'Compile').click();
    await expect(evidence).toBeEnabled({ timeout: 65_000 });
    await evidence.click();
    await control(resumed, 'Locate and continue reviewing').click();
    await control(continued, 'Read selection').click();
    await continued.locator('.evidence-note-row > summary').filter({ hasText: 'Public study.pdf' }).click();
    await continued.getByRole('button', { name: /Remove evidence Public study/u }).click();
    await expect(evidence).toHaveCount(0);
    await recipient.reload();
    await expect(source(recipient)).toContainText('Background');
    await control(recipient, 'Compile').click();
    await expect(printedText(recipient).first()).toContainText('Background');
    await expect(evidence).toHaveCount(0);
  } finally {
    await narrow.close();
    await recipient.close();
    await relay.close();
  }

  const different = { ...received, files: { ...received.files,
    'chapters/claim.tex': received.files['chapters/claim.tex'].replace('Both sides inform the model', 'Only left context is used') } };
  const changed = await exportProject(different, different.comments, null, { manuscriptEvidence: received.manuscriptEvidence });
  const modified = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  try {
    await open(modified, await changed.arrayBuffer(), 'changed-since-review.review.zip');
    const entry = control(modified, 'Manuscript evidence · 1');
    await expect(entry).toBeEnabled({ timeout: 65_000 });
    await entry.click();
    const history = modified.getByRole('dialog', { name: 'Export manuscript versions' });
    await expect(history.getByText('Earlier evidence · passage needs a new location')).toBeVisible();
    await expect(history.getByRole('checkbox')).not.toBeChecked();
    await expect(control(history, 'Locate and continue reviewing')).toHaveCount(0);
    const includeHistory = control(history, 'Download review ZIP with evidence');
    await expect(includeHistory).toBeDisabled();
    await history.getByRole('checkbox').check();
    const historical = await fetchDownload(modified, includeHistory);
    const fallback = await openProjectArchive(new File([historical], 'historical.review.zip'));
    expect(fallback.manuscriptEvidence.bindings).toEqual([]);
    expect(fallback.manuscriptEvidence.records[0]).toMatchObject({ historical: true, origin: { location: { page: 1 } } });
    await writeFile(testInfo.outputPath('editable-evidence-history.review.zip'), historical);
  } finally { await modified.close(); }
});


async function pickPrintedClaim(page, baseURL, fromContext = false, customProject) {
  const project = customProject ?? { title: 'Procurement report', engine: 'pdflatex', main: 'main.tex', files: {
    'main.tex': base, 'chapters/results.tex': prose.replace('%', '\\%') + '.\n',
  } };
  const archive = await exportProject(project, []);
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'procurement.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(source(page)).toContainText('chapters/results');
  await control(page, 'Compile').click();
  await expect(printedText(page).first()).toContainText(prose, { timeout: 65_000 });
  return selectPrintedClaim(page, fromContext);
}

async function selectPrintedClaim(page, fromContext = false, claim = prose) {
  const span = printedText(page).locator('span').filter({ hasText: claim }).first();
  await expect(span).toBeVisible();
  await span.scrollIntoViewIfNeeded();
  const points = await span.evaluate((element, claim) => {
    const text = element.firstChild;
    if (text?.nodeType !== Node.TEXT_NODE || text.data !== claim + '.') throw new Error('Expected the claim and its period in one text run.');
    const range = document.createRange();
    const glyphPoint = (index, fraction) => {
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      const glyph = range.getBoundingClientRect();
      return { x: glyph.left + glyph.width * fraction, y: glyph.top + glyph.height / 2 };
    };
    return { start: glyphPoint(0, 0.2), end: glyphPoint(claim.length - 1, 0.8) };
  }, claim);
  await page.mouse.move(points.start.x, points.start.y);
  await page.mouse.down();
  await page.mouse.move(points.end.x, points.end.y, { steps: 15 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection().toString().trim())).toBe(claim);
  if (fromContext) {
    await page.mouse.click((points.start.x + points.end.x) / 2, points.start.y, { button: 'right' });
    const action = page.getByRole('menuitem', { name: 'Ask about this selection' });
    await expect(action).toBeFocused();
    await action.click();
  } else {
    await (await pdfToolbarAction(page, 'Ask about this selection')).click();
  }
  const evidence = page.getByRole('complementary', { name: 'Evidence review' });
  await expect(evidence.getByRole('blockquote').filter({ hasText: claim })).toHaveText(claim);
  return evidence;
}

test.describe('local evidence clock', () => {
  test.use({ timezoneId: 'America/Toronto' });

  test('rejects a skipped hour and preserves the second occurrence of a repeated minute', async ({ page, baseURL }) => {
    const evidence = await pickPrintedClaim(page, baseURL);
    await control(evidence, 'Read selection').click();
    const findings = evidence.getByRole('region', { name: 'Review findings' });
    await findings.getByText('Add a finding or web source', { exact: true }).click();
    const second = '2026-11-01T06:30:00.000Z';
    await page.clock.setFixedTime(new Date(second));
    await control(findings, 'Paste a web excerpt').click();
    const dialog = page.getByRole('dialog', { name: 'Paste a web excerpt' });
    await dialog.getByLabel('Web address').fill('https://example.invalid/notebook');
    await dialog.getByLabel('Page title').fill('Weather log');
    await dialog.getByLabel('Original webpage text').fill('Air temperature was 14 degrees.');
    const local = dialog.getByLabel('Access time (local)');
    const initial = await local.inputValue();
    expect(initial).toMatch(/^2026-11-01T01:30(?::00)?$/u);
    await local.fill('2026-03-08T02:30');
    await control(dialog, 'Save excerpt').click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await local.fill(initial);
    await control(dialog, 'Save excerpt').click();
    await expect(dialog).toHaveCount(0);
    const report = JSON.parse((await fetchDownload(page, control(findings, 'Download findings'))).toString('utf8'));
    expect(report.findings.map(entry => entry.capture.accessedAt)).toEqual([second]);
  });
});

test('rejects impossible capture days and saves a real leap day across a timezone boundary', async ({ page, baseURL }) => {
  const evidence = await pickPrintedClaim(page, baseURL);
  await control(evidence, 'Read selection').click();
  const findings = evidence.getByRole('region', { name: 'Review findings' });
  await findings.getByText('Add a finding or web source', { exact: true }).click();
  const picker = findings.getByLabel('Import a dated web capture');
  const load = (accessedAt, url = 'https://example.invalid/log') => picker.setInputFiles({
    name: 'capture.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      version: 1, kind: 'web', title: 'Daily log', excerpt: 'Recorded at midnight.',
      url, accessedAt,
    })),
  });
  await load('2025-02-29T00:15:00+05:30');
  await expect(findings.getByRole('alert')).toBeVisible();
  await expect(findings.getByText('Daily log', { exact: true })).toHaveCount(0);
  const valid = '2024-02-29T00:15:00+05:30';
  const article = 'https://example.invalid/東京';
  await load(valid, article);
  await expect(findings.getByRole('alert')).toHaveCount(0);
  await expect(findings.getByText('Daily log', { exact: true })).toBeVisible();
  await load(valid, article + 'é'.repeat(340));
  await expect(findings.getByRole('alert')).toBeVisible();
  await expect(findings.getByText('Daily log', { exact: true })).toHaveCount(1);
  const report = JSON.parse((await fetchDownload(page, control(findings, 'Download findings'))).toString('utf8'));
  expect(report.findings).toHaveLength(1);
  expect(report.findings[0].capture.url).toBe(new URL(article).href);
  expect(report.findings[0].capture.accessedAt).toBe('2024-02-28T18:45:00.000Z');
});

test('keeps working evidence with its main TeX file when two previews have identical PDF bytes', async ({ page, baseURL }) => {
  const roots = ['north/paper.tex', 'south/paper.tex'];
  const claim = 'Calibration drift was 0.18 after correction';
  const body = String.raw`\documentclass{article}
\pdfinfoomitdate=1
\pdftrailerid{}
\begin{document}
Calibration drift was 0.18 after correction.
\end{document}
`;
  const files = Object.fromEntries(roots.map((path) => [path, '% ' + path + '\n' + body]));
  const archive = await exportProject({ title: 'Calibration appendices', main: roots[0], engine: 'pdflatex', files }, []);
  const supporting = await citationSource();
  const preview = page.getByRole('region', { name: 'PDF preview' });
  const saved = control(preview, 'Manuscript evidence · 1');
  async function compile() {
    await control(page, 'Compile').click();
    await expect(page.locator('.latex-preview-footer')).toContainText('Compiled', { timeout: 65_000 });
    await expect(printedText(page).first()).toContainText(claim);
    return fetchDownload(page, control(preview, 'Download PDF'));
  }
  async function changeMain(path) {
    await (await pdfToolbarAction(page, 'Compiler settings')).click();
    const settings = page.getByRole('dialog', { name: 'Compiler settings' });
    await settings.getByLabel('Compile automatically after editing').uncheck();
    await settings.getByLabel('Main document').selectOption(path);
    await page.keyboard.press('Escape');
    return compile();
  }
  async function attachToEmptySelection() {
    const panel = await selectPrintedClaim(page, true, claim);
    await control(panel, 'Read selection').click();
    await expect(panel.getByRole('region', { name: 'Citation review and delivery' })).toBeVisible();
    await expect(panel.locator('.evidence-note-row')).toHaveCount(0);
    await control(panel, 'Attach a source passage').click();
    const passage = page.getByRole('dialog', { name: 'Check cited passage' });
    await passage.getByLabel('Choose source PDFs').setInputFiles(supporting);
    await passage.getByLabel('Exact passage to find').fill(sourcePassage);
    await control(passage, 'Search selected PDFs').click();
    await expect(passage.getByRole('blockquote').last()).toHaveText(sourcePassage);
    await control(passage, 'Include in evidence PDF').click();
    await expect(panel.locator('.evidence-note-row')).toHaveCount(1);
    await control(panel, 'Close evidence review').click();
  }
  async function savedRecord(path) {
    await saved.click();
    const delivery = page.getByRole('dialog', { name: 'Export manuscript versions' });
    await expect(delivery.getByRole('checkbox')).toHaveCount(1);
    const bytes = await fetchDownload(page, control(delivery, 'Download review ZIP with evidence'));
    const recovered = await openProjectArchive(new File([bytes], 'calibration.review.zip'));
    expect(recovered.manuscriptEvidence.manuscript.main).toBe(path);
    expect(recovered.manuscriptEvidence.records).toHaveLength(1);
    const [{ id }] = recovered.manuscriptEvidence.records;
    expect(recovered.manuscriptEvidence.bindings).toEqual([expect.objectContaining({ id, path })]);
    await control(delivery, 'Back to review').click();
    return id;
  }
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({ name: 'calibration.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await archive.arrayBuffer()) });
  await expect(source(page)).toContainText(roots[0]);
  const original = await compile();
  await attachToEmptySelection();
  const north = await savedRecord(roots[0]);
  const retained = await selectPrintedClaim(page, true, claim);
  await control(retained, 'Read selection').click();
  const originalNote = retained.locator('.evidence-note-row');
  await originalNote.locator(':scope > summary').click();
  const remove = originalNote.getByRole('button', { name: /Remove evidence/u });
  await expect(remove).toBeEnabled();
  expect(await changeMain(roots[1])).toEqual(original);
  await expect(remove).toBeDisabled();
  await control(retained, 'Close evidence review').click();
  await expect(saved).toHaveCount(0);
  await attachToEmptySelection();
  expect(await savedRecord(roots[1])).not.toBe(north);
  expect(await changeMain(roots[0])).toEqual(original);
  expect(await savedRecord(roots[0])).toBe(north);
});

test('takes cited PDF text to its included TeX file and adopts the actual trial PDF while preserving an author edit', async ({ page, baseURL }, testInfo) => {
  const evidence = await pickPrintedClaim(page, baseURL, true);
  await control(evidence, 'Read selection').click();
  const mapped = evidence.getByRole('region', { name: 'Mapped TeX source' });
  await expect(mapped.getByText('chapters/results.tex', { exact: true })).toBeVisible();
  await control(mapped, 'Open TeX source').click();
  await expect(source(page)).toHaveAttribute('aria-label', 'chapters/results.tex');
  await expect(source(page)).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(prose.replace('%', '\\%'));
  await expect(evidence).toHaveAttribute('data-side', 'right');
  await control(page, 'main.tex').click();
  await addAuthorLine(page, 'Unrelated author note stays.');
  await mapped.getByLabel('Proposed printed text').fill(adjusted);
  await control(mapped, 'Preview source change').click();
  const review = page.getByRole('dialog', { name: 'Review returned changes' });
  await control(review, 'Select all safe').click();
  await control(review, 'Review choices (1)').click();
  await expect(control(review, 'Confirm apply')).toBeDisabled();
  await control(review, 'Compile selected changes').click();
  await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeFocused({ timeout: 65_000 });
  const trial = await fetchDownload(page, control(review, 'Download trial PDF'));
  const trialText = await verifyPdf(trial);
  expect(trialText).toContain(adjusted + '.');
  expect(trialText).toContain('Control reading was 14.2%.');
  expect(trialText).toContain('Unrelated author note stays.');
  await writeFile(testInfo.outputPath('tex-evidence-trial.pdf'), trial);
  await page.screenshot({ path: testInfo.outputPath('tex-evidence-review.png') });
  await control(review, 'Confirm apply').click();
  await expect(review).toHaveCount(0);
  await control(evidence, 'Close evidence review').click();
  await expect(printedText(page)).toContainText(adjusted, { timeout: 45_000 });
  const delivered = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
  expect(delivered).toEqual(trial);
  await writeFile(testInfo.outputPath('tex-evidence-delivered.pdf'), delivered);
  await control(page, 'Undo PDF edit').click();
  await expect(printedText(page)).toContainText(prose, { timeout: 65_000 });
  await expect(printedText(page)).toContainText('Unrelated author note stays.');
});

test('uses the assistant’s verified ViTeX trial only after the author reviews and confirms it', async ({ page, baseURL }, testInfo) => {
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  try {
    const evidence = await pickPrintedClaim(page, baseURL);
    await evidence.getByRole('textbox', { name: 'What would you like to check?' }).fill('Check the January claim and prepare 13.2%.');
    await control(evidence, 'Read selection').click();
    const { call, assistant } = await connectEvidenceReview(evidence, relay, { proposals: true });
    const { value: chosen } = await call('read_evidence_selection');
    const target = { targetId: chosen.target.id, revision: chosen.target.revision };
    const { value: located } = await call('submit_evidence_finding', { ...target, operationId: 'mark-january-phrase',
      statement: 'This is the exact reported decline.', status: 'direct', evidenceIds: [chosen.evidenceId],
      anchor: { kind: 'quote', value: 'decline was 14.2%' } });
    expect(located.anchorStatus).toBe('located');
    const locatedCard = assistant.getByRole('article').filter({ hasText: 'This is the exact reported decline.' });
    await control(locatedCard, 'Highlight finding location').click();
    await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe('decline was 14.2%');
    const { value: prepared } = await call('preview_evidence_change', {
      ...target, operationId: 'try-january-edit', change: { type: 'replace-text', text: adjusted },
    });
    expect(prepared).toMatchObject({ status: 'previewed', summary: {
      format: 'latex', path: 'chapters/results.tex', before: prose, after: adjusted, reviewer: 'Local assistant · Codex',
    } });
    expect(prepared).not.toHaveProperty('localArtifact');
    const proposal = { ...target, operationId: 'submit-january-edit', previewId: prepared.previewId };
    expect((await call('submit_evidence_proposal', proposal)).value.status).toBe('awaiting-user');
    const review = page.getByRole('dialog', { name: 'Review returned changes' });
    await expect(review).toHaveCount(0);
    await expect(printedText(page)).toContainText(prose);
    const card = assistant.getByRole('article', { name: 'Proposal awaiting review' });
    await control(card, 'Open native preview').click();
    await control(review, 'Select all safe').click();
    await control(review, 'Review choices (1)').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeVisible();
    const trial = await fetchDownload(page, control(review, 'Download trial PDF'));
    const proof = await verifyPdf(trial);
    expect(proof).toContain(adjusted + '.');
    expect(proof).toContain('Control reading was 14.2%.');
    await page.screenshot({ path: testInfo.outputPath('assistant-latex-preview.png') });
    await control(review, 'Confirm apply').click();
    await expect(review).toHaveCount(0);
    await expect(assistant.getByRole('article', { name: 'Applied to the working copy' })).toBeVisible();
    await control(evidence, 'Close evidence review').click();
    const delivered = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
    expect(delivered).toEqual(trial);
    await writeFile(testInfo.outputPath('assistant-latex-delivered.pdf'), delivered);
    await control(page, 'Undo PDF edit').click();
    await expect(printedText(page)).toContainText(prose, { timeout: 65_000 });
  } finally { await relay.close(); }
});

test('discovers a limited typography proposal and delivers its trial before applying with undo', async ({ page, baseURL }, testInfo) => {
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  try {
    const panel = await pickPrintedClaim(page, baseURL);
    await panel.getByRole('textbox').fill('Set the selected claim to bold sans serif.');
    await control(panel, 'Ask a local assistant').click();
    const { call, assistant } = await connectEvidenceReview(panel, relay, { proposals: true });
    const { value: actions } = await call('list_workspace_actions', { query: 'format selected TeX text' });
    expect(actions.actions).toContainEqual(expect.objectContaining({ id: 'assistant.preview.format-text',
      tool: 'preview_evidence_change', state: 'authorized', decision: 'human-review' }));
    const { value: replacements } = await call('list_workspace_actions', { query: 'replace selected text' });
    const text = replacements.actions.find(({ id }) => id === 'assistant.preview.replace-text');
    expect(text.changeSchema.properties.text.description).toContain('13.2% without TeX escaping');
    expect(text.description).toBe(text.changeSchema.properties.text.description);
    const { value: brief } = await call('read_evidence_brief');
    const target = { targetId: brief.target.id, revision: brief.target.revision };
    const { value: preview } = await call('preview_evidence_change', { ...target, operationId: 'format-january',
      change: { type: 'format-text', style: { family: 'sans', weight: 'bold' } } });
    expect(preview.summary.after).toContain('\\sffamily\\bfseries');
    await call('submit_evidence_proposal', { ...target, operationId: 'submit-format-january', previewId: preview.previewId });
    await control(assistant, 'Open native preview').click();
    const review = page.getByRole('dialog', { name: 'Review returned changes' });
    await control(review, 'Select all safe').click();
    await control(review, 'Review choices (1)').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeVisible();
    const trial = await fetchDownload(page, control(review, 'Download trial PDF'));
    expect(await verifyPdf(trial)).toContain(prose);
    const pending = getDocument({ data: new Uint8Array(trial), verbosity: 0 });
    try {
      const printed = await (await (await pending.promise).getPage(1)).getTextContent();
      const item = printed.items.find(({ str }) => str?.includes(prose));
      expect(printed.styles[item.fontName].fontFamily).toContain('sans-serif');
    } finally { await pending.destroy(); }
    await control(review, 'Confirm apply').click();
    await control(panel, 'Close evidence review').click();
    const delivered = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
    expect(delivered).toEqual(trial);
    await writeFile(testInfo.outputPath('assistant-type-delivery.pdf'), delivered);
    await control(page, 'Undo PDF edit').click();
    await expect(printedText(page)).toContainText(prose, { timeout: 65_000 });
    await expect(source(page)).not.toContainText('\\sffamily\\bfseries');
  } finally { await relay.close(); }
});

test('audits the explicitly granted ViTeX bibliography and trials a single unused entry removal', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(115_000);
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  const project = { title: 'Reference cleanup', engine: 'pdflatex', main: 'main.tex', files: {
    'main.tex': base.replace('\\end{document}', '\\cite{active2026}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}'),
    'chapters/results.tex': prose.replace('%', '\\%') + '.\n',
    'refs.bib': '@misc{active2026, author={Lin Example}, title={Current source}, year={2026}}\n' +
      '@misc{spare2026, author={Unused Example}, title={Spare source}, year={2026}}\n',
  } };
  try {
    const panel = await pickPrintedClaim(page, baseURL, false, project);
    await panel.getByRole('textbox').fill('Audit the bibliography and propose removal of an unused entry.');
    await control(panel, 'Ask a local assistant').click();
    const { assistant, call } = await connectEvidenceReview(panel, relay, { proposals: true, bibliography: true });
    const { value: candidates } = await call('list_bibliography_cleanup_candidates');
    expect(candidates.candidates).toEqual([expect.objectContaining({ key: 'spare2026', path: 'refs.bib' })]);
    const { value: brief } = await call('read_evidence_brief');
    const target = { targetId: brief.target.id, revision: brief.target.revision };
    const removal = { ...target, operationId: 'remove-citation',
      change: { type: 'remove-unused-citation', path: 'refs.bib', key: 'active2026' } };
    expect((await call('preview_evidence_change', removal)).error).toBeTruthy();
    const { value: preview } = await call('preview_evidence_change', { ...removal, change: { ...removal.change, key: 'spare2026' } });
    expect(preview.summary).toMatchObject({ changeType: 'remove-unused-citation', path: 'refs.bib', before: 'spare2026' });
    const current = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
    await call('submit_evidence_proposal', { ...target, operationId: 'submit-unused-citation', previewId: preview.previewId });
    await control(assistant, 'View proposals, 1').press('Enter');
    await expect(assistant.getByRole('heading', { name: 'Proposals', exact: true })).toBeFocused();
    await control(assistant, 'Open native preview').click();
    const review = page.getByRole('dialog', { name: 'Review returned changes' });
    await control(review, 'Select all safe').click();
    await control(review, 'Review choices (1)').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeVisible();
    const confirm = control(review, 'Confirm apply');
    await expect(confirm).toBeEnabled();
    expect((await call('withdraw_evidence_proposal', { ...target, operationId: 'withdraw-bibliography', proposalId: preview.previewId }))
      .value.status).toBe('withdrawn');
    await expect(review).toBeHidden();
    await expect(assistant.getByRole('article', { name: 'Withdrawn by assistant' }).getByRole('status')).toBeFocused();
    const stillPrinted = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
    expect(stillPrinted).toEqual(current);
    const { value: renewed } = await call('preview_evidence_change', { ...removal, operationId: 'renew-citation',
      change: { ...removal.change, key: 'spare2026' } });
    await call('submit_evidence_proposal', { ...target, operationId: 'submit-renewed-bibliography', previewId: renewed.previewId });
    await control(assistant, 'Open native preview').click();
    await control(review, 'Select all safe').click();
    await control(review, 'Review choices (1)').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeVisible();
    const trial = await fetchDownload(page, control(review, 'Download trial PDF'));
    expect(await verifyPdf(trial)).toBe(await verifyPdf(current));
    await control(review, 'Confirm apply').click();
    await control(panel, 'Close evidence review').click();
    await page.locator('.latex-export-menu summary').click();
    const exported = await fetchDownload(page, control(page, 'Download source ZIP'));
    await writeFile(testInfo.outputPath('citation-cleanup-source.zip'), exported);
    const returned = await openProjectArchive(new File([exported], 'reviewed.zip'));
    expect(returned.files['refs.bib']).toContain('active2026');
    expect(returned.files['refs.bib']).not.toContain('spare2026');
  } finally { await relay.close(); }
});

test('reviews a bibliography batch across files and rejects the old trial after a peer cites a candidate', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(135_000);
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  const peer = await browser.newPage();
  const first = 'refs.bib';
  const second = 'methods.bib';
  const reference = (key, title) => '@misc{' + key + ', author={Lin Example}, title={' + title + '}, year={2026}}\n';
  const active = reference('active2026', 'Printed source');
  const keep = reference('peer2026', 'Source needed by the coauthor');
  const removed = [{ path: first, key: 'spareA2026' }, { path: first, key: 'spareB2026' },
    { path: second, key: 'spareC2026' }];
  const main = base.replace('\\begin{document}', '\\usepackage{hyperref}\n\\begin{document}')
    .replace('\\end{document}', 'Published method \\cite{active2026}.\n\\bibliographystyle{plain}\n\\bibliography{refs,methods}\n\\end{document}');
  const project = { title: 'Shared bibliography audit', engine: 'pdflatex', main: 'main.tex', files: {
    'main.tex': main, 'chapters/results.tex': prose.replace('%', '\\%') + '.\n',
    [first]: active + reference(removed[0].key, 'Earlier draft') + reference(removed[1].key, 'Uncited comparison'),
    [second]: keep + reference(removed[2].key, 'Separate unused method'),
  } };
  const panel = page.getByRole('complementary', { name: 'Evidence review' });
  const review = page.getByRole('dialog', { name: 'Review returned changes' });
  const downloadPdf = () => fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
  async function openReference() {
    const link = page.locator('.latex-paper[data-page="1"] button.latex-pdf-link').last();
    await link.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Ask about this selection', exact: true }).click();
    await expect(panel.getByRole('blockquote').first()).toHaveText('[1]');
  }
  async function connect() {
    await panel.getByRole('textbox', { name: 'What would you like to check?' }).fill('Review removal of unused bibliography entries together.');
    await control(panel, 'Ask a local assistant').click();
    const { assistant, call } = await connectEvidenceReview(panel, relay, { proposals: true, bibliography: true });
    const { value: brief } = await call('read_evidence_brief');
    return { assistant, call, target: { targetId: brief.target.id, revision: brief.target.revision } };
  }
  async function openBatch(run, entries, operation) {
    const answer = await run.call('preview_evidence_change', { ...run.target, operationId: 'preview-' + operation,
      change: { type: 'remove-unused-citations', entries } });
    expect(answer.error).toBeUndefined();
    const preview = answer.value;
    expect(preview.summary.bibliographyEntries).toEqual(entries.map((entry) => expect.objectContaining(entry)));
    await run.call('submit_evidence_proposal', { ...run.target, operationId: 'submit-' + operation, previewId: preview.previewId });
    const card = run.assistant.getByRole('article', { name: 'Proposal awaiting review' });
    const viewport = page.viewportSize();
    const narrow = operation === 'before-peer';
    if (narrow) {
      await page.setViewportSize({ width: 320, height: 480 });
      await control(run.assistant, 'View proposals, 1').click();
    }
    await card.getByText(entries.length + ' bibliography entries', { exact: true }).click();
    if (narrow) {
      const first = card.getByRole('listitem').first();
      await expect.poll(() => first.evaluate((item) => {
        const box = item.getBoundingClientRect();
        const center = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return box.top >= 0 && box.bottom <= innerHeight && item.contains(center);
      })).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('bibliography-small-viewport.png') });
      await page.setViewportSize(viewport);
    }
    for (const entry of entries) await expect(card.getByText(entry.key, { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('bibliography-proposal-' + operation + '.png') });
    await control(card, 'Open native preview').click();
    await review.getByRole('checkbox', { name: 'Select this change', exact: true }).first().check();
    await control(review, 'Review choices (1)').click();
    await expect(review.getByRole('alert')).toContainText('Review every bibliography file in this proposal together.');
    await control(review, 'Select all safe').click();
    await control(review, 'Review choices (2)').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeVisible();
  }
  async function sourceZip(name) {
    await page.locator('.latex-export-menu summary').click();
    const bytes = await fetchDownload(page, control(page, 'Download source ZIP'));
    await writeFile(testInfo.outputPath(name), bytes);
    return openProjectArchive(new File([bytes], name));
  }
  try {
    await pickPrintedClaim(page, baseURL, false, project);
    await control(panel, 'Close evidence review').click();
    await joinReviewProject(page, peer);
    await openReference();
    await control(panel, 'Read selection').click();
    const inventory = control(panel, 'Tools and access');
    await inventory.click();
    const catalogDialog = page.getByRole('dialog', { name: 'Tools and access' });
    await catalogDialog.getByRole('searchbox', { name: 'Find an action' }).fill('batch reference cleanup');
    await expect(catalogDialog.getByRole('listitem').filter({ hasText: 'Review a batch of unused bibliography entries' }))
      .toContainText('Needs permission');
    await page.keyboard.press('Escape');
    await expect(inventory).toBeFocused();
    const earlier = await connect();
    const { value: catalog } = await earlier.call('list_workspace_actions', { format: 'latex', query: 'remove-unused-citations' });
    const action = catalog.actions.find(({ id }) => id === 'assistant.preview.remove-unused-citations');
    expect(action).toMatchObject({ state: 'authorized', tool: 'preview_evidence_change', decision: 'human-review' });
    const attemptedEdit = await earlier.call('preview_evidence_change', { ...earlier.target, operationId: 'replace-read-only-marker',
      change: { type: 'replace-text', text: 'changed' } });
    expect(attemptedEdit.error?.code).toBe('unsupported-change');
    await openBatch(earlier, [...removed, { path: second, key: 'peer2026' }], 'before-peer');

    const peerLine = 'The coauthor cites \\cite{peer2026}.';
    await source(peer).locator('.cm-line').filter({ hasText: 'Control reading was' }).click();
    await source(peer).press('End');
    await peer.keyboard.insertText('\n' + peerLine);
    await expect(source(page)).toContainText(peerLine);
    await expect(review.getByRole('alert')).toContainText('The manuscript changed after the bibliography review');
    await expect(control(review, 'Confirm apply')).toHaveCount(0);
    await control(review, 'Close dialog').click();
    await expect(earlier.assistant.getByRole('article', { name: 'Proposal for an earlier version' })).toBeVisible();
    await control(panel, 'Close evidence review').click();

    await control(page, 'Compile').click();
    await expect(printedText(page)).toContainText('Source needed by the coauthor', { timeout: 65_000 });
    const baseline = await downloadPdf();
    await writeFile(testInfo.outputPath('bibliography-after-peer.pdf'), baseline);
    await openReference();
    const current = await connect();
    const { value: audit } = await current.call('list_bibliography_cleanup_candidates');
    expect(audit.candidates).toEqual(expect.arrayContaining(removed.map((entry) => expect.objectContaining(entry))));
    expect(audit.total).toBe(removed.length);
    const rejected = await current.call('preview_evidence_change', { ...current.target, operationId: 'includes-cited',
      change: { type: 'remove-unused-citations', entries: [...removed, { path: second, key: 'peer2026' }] } });
    expect(rejected.error).toBeTruthy();
    await openBatch(current, removed, 'after-peer');
    const trial = await fetchDownload(page, control(review, 'Download trial PDF'));
    expect(await verifyPdf(trial)).toBe(await verifyPdf(baseline));
    await control(review, 'Confirm apply').click();
    await control(panel, 'Close evidence review').click();
    const delivered = await downloadPdf();
    expect(delivered).toEqual(trial);
    await writeFile(testInfo.outputPath('bibliography-batch-delivered.pdf'), delivered);
    const applied = await sourceZip('bibliography-batch.review.zip');
    expect(applied.files[first].trim()).toBe(active.trim());
    expect(applied.files[second].trim()).toBe(keep.trim());
    expect(applied.files['main.tex']).toContain(peerLine);
    await control(page, 'Undo PDF edit').click();
    const restored = await sourceZip('bibliography-batch-undo.review.zip');
    expect(restored.files).toEqual({ ...project.files, 'main.tex': applied.files['main.tex'] });
  } finally {
    await peer.close();
    await relay.close();
  }
});

test('rejects unused bibliography cleanup when a printed link lands on a different page', async ({ page, browser, baseURL }, testInfo) => {
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  const active = '@misc{active2026, author={Lin Example}, title={Printed source}, year={2026}}\n';
  const unused = '@misc{spare2026, author={Other Example}, title={Longer unused source}, year={2026}}\n';
  const threshold = active.length + 8;
  const main = base.replace('\\begin{document}', '\\usepackage{hyperref}\n\\begin{document}')
    .replace('\\end{document}', 'Follow \\hyperlink{reviewLocation}{the source location}. \\cite{active2026}\n' +
      '\\bibliographystyle{plain}\\bibliography{refs}\n\\newpage\n' +
      '\\ifnum\\pdffilesize{refs.bib}>' + threshold + '\\relax\\hypertarget{reviewLocation}{}\\fi\nFirst appendix.\n\\newpage\n' +
      '\\ifnum\\pdffilesize{refs.bib}>' + threshold + '\\relax\\else\\hypertarget{reviewLocation}{}\\fi\nSecond appendix.\n\\end{document}');
  const project = { title: 'Unchanged wording with a moved link', engine: 'pdflatex', main: 'main.tex', files: {
    'main.tex': main, 'chapters/results.tex': prose.replace('%', '\\%') + '.\n', 'refs.bib': active + unused,
  } };
  try {
    const panel = await pickPrintedClaim(page, baseURL, false, project);
    await panel.getByRole('textbox', { name: 'What would you like to check?' }).fill('Check that removing the unused source keeps the live citation destination.');
    await control(panel, 'Ask a local assistant').click();
    const { call } = await connectEvidenceReview(panel, relay, { proposals: true, bibliography: true });
    const { value: brief } = await call('read_evidence_brief');
    const existing = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
    await writeFile(testInfo.outputPath('link-before-cleanup.pdf'), existing);
    const changed = await call('preview_evidence_change', { targetId: brief.target.id, revision: brief.target.revision, operationId: 'moved-link-test',
      change: { type: 'remove-unused-citation', path: 'refs.bib', key: 'spare2026' } });
    expect(changed.error?.message).toContain('changed the printed document');
    const comparison = await browser.newPage();
    try {
      await pickPrintedClaim(comparison, baseURL, false, { ...project, files: { ...project.files, 'refs.bib': active + '\n' } });
      const hypothetical = await fetchDownload(comparison, control(comparison.locator('.latex-preview-actions'), 'Download PDF'));
      await writeFile(testInfo.outputPath('link-after-manual-removal.pdf'), hypothetical);
      expect(await verifyPdf(hypothetical)).toBe(await verifyPdf(existing));
      async function landing(bytes) {
        const pending = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
        try {
          const pdf = await pending.promise;
          const destination = await pdf.getDestination('reviewLocation');
          return (await pdf.getPageIndex(destination[0])) + 1;
        } finally { await pending.destroy(); }
      }
      expect(await landing(existing)).toBe(2);
      expect(await landing(hypothetical)).toBe(3);
    } finally { await comparison.close(); }
  } finally { await relay.close(); }
});

test('attributes a shared assistant edit and preserves a collaborator’s writing through retrial and undo', async ({ page, browser, baseURL }, testInfo) => {
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  const authorLine = 'A separate result note from Lin stays.';
  const audit = 'Approved by Lead author after a successful trial compile.';
  try {
    const evidence = await pickPrintedClaim(page, baseURL);
    await joinReviewProject(page, peer);

    await evidence.getByRole('textbox', { name: 'What would you like to check?' }).fill('Propose 13.2% for the printed January result.');
    await control(evidence, 'Ask a local assistant').click();
    const { call, assistant } = await connectEvidenceReview(evidence, relay, { proposals: true });
    const { value: selected } = await call('read_evidence_selection');
    const target = { targetId: selected.target.id, revision: selected.target.revision };
    const { value: prepared } = await call('preview_evidence_change', { ...target, operationId: 'shared-trial',
      change: { type: 'replace-text', text: adjusted } });
    expect(prepared.summary.reviewer).toBe('Local assistant · Codex');
    expect((await call('submit_evidence_proposal', { ...target, operationId: 'shared-proposal',
      previewId: prepared.previewId })).value.status).toBe('awaiting-user');
    const pending = assistant.getByRole('article', { name: 'Proposal awaiting review' });
    await expect(pending.getByText('Proposed by Local assistant · Codex', { exact: true })).toBeVisible();

    await addAuthorLine(peer, authorLine);
    await expect(source(page)).toContainText(authorLine);
    expect((await call('read_evidence_selection')).error.code).toBe('stale-target');
    const stale = assistant.getByRole('article', { name: 'Proposal needs a fresh source review' });
    await control(stale, 'Open native preview').click();
    const review = page.getByRole('dialog', { name: 'Review returned changes' });
    await expect(review.getByText('Local assistant · Codex', { exact: true })).toBeVisible();
    await control(review, 'Select all safe').click();
    await control(review, 'Review choices (1)').click();
    await expect(control(review, 'Confirm apply')).toBeDisabled();
    await control(review, 'Compile selected changes').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeFocused({ timeout: 65_000 });
    const zoom = review.getByRole('group', { name: 'Comparison zoom' }).locator('output');
    await expect(zoom).toHaveText('225%');
    const preview = review.getByRole('region', { name: 'Trial draft', exact: true });
    const printed = preview.locator('.textLayer span').filter({ hasText: adjusted }).first();
    await expect(preview.locator('.latex-pdf-review-mark').first()).toBeInViewport();
    await expect.poll(() => printed.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(14);
    const trial = await fetchDownload(page, control(review, 'Download trial PDF'));
    const trialText = await verifyPdf(trial);
    expect(trialText).toContain(adjusted + '.');
    expect(trialText).toContain('Control reading was 14.2%.');
    expect(trialText).toContain(authorLine);
    await page.screenshot({ path: testInfo.outputPath('shared-assistant-native-trial.png') });
    await control(review, 'Fit width').click();
    await expect(zoom).toHaveText('100%');
    await control(review, 'Confirm apply').click();
    await expect(review).toHaveCount(0);
    await expect(assistant.getByRole('article', { name: 'Applied to the working copy' }).getByText('Approved by Lead author')).toBeVisible();
    const report = await fetchDownload(page, control(assistant, 'Download assistant review'));
    expect(JSON.parse(report.toString('utf8')).proposals[0]).toMatchObject({
      approvedBy: 'Lead author', author: { client: 'codex' }, target: { revision: selected.target.revision },
    });

    await openResultsChapter(peer);
    await expect(source(peer)).toContainText(adjusted.replace('%', '\\%'));
    await (await sourceToolbarAction(peer, 'review', 'Review comments')).click();
    const comments = peer.getByRole('dialog', { name: 'Review comments' });
    await expect(comments.getByText('Local assistant · Codex', { exact: true })).toBeVisible();
    await expect(comments.getByText(audit, { exact: true })).toBeVisible();
    await expect(control(comments, 'chapters/results.tex:1')).toBeVisible();
    await peer.screenshot({ path: testInfo.outputPath('shared-proposal-acceptance-on-peer.png') });

    await control(evidence, 'Close evidence review').click();
    const delivered = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
    expect(delivered).toEqual(trial);
    await writeFile(testInfo.outputPath('shared-assistant-delivered.pdf'), delivered);
    await page.locator('.latex-export-menu summary').click();
    await page.locator('.latex-delivery-trigger').click();
    await control(page, 'Review records').click();
    const records = page.getByRole('dialog', { name: 'Review records' });
    await expect(records.getByText(/Proposed by Local assistant · Codex · Approved by Lead author/)).toBeVisible();
    await page.keyboard.press('Escape');
    await control(page, 'Undo PDF edit').click();
    await expect(printedText(page)).toContainText(prose, { timeout: 65_000 });
    await expect(printedText(page)).toContainText(authorLine);
    await expect(source(peer)).toContainText(prose.replace('%', '\\%'));
    await expect(comments.getByText(audit, { exact: true })).toHaveCount(0);
    const undone = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
    const text = await verifyPdf(undone);
    expect(text).toContain(prose + '.');
    expect(text).toContain(authorLine);
    await writeFile(testInfo.outputPath('shared-assistant-undone.pdf'), undone);
  } finally { await peerContext.close(); await relay.close(); }
});

test('invalidates a trial when a peer edits the same sentence and lets the author merge both edits', async ({ page, browser, baseURL }, testInfo) => {
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  const peerContext = await browser.newContext();
  const peer = await peerContext.newPage();
  const qualification = 'January after excluding incomplete records';
  const peerText = prose.replace('January', qualification) + '.';
  const merged = adjusted.replace('January', qualification) + '.';
  const tex = (text) => text.replace('%', '\\%');
  try {
    const evidence = await pickPrintedClaim(page, baseURL);
    await joinReviewProject(page, peer);
    await evidence.getByRole('textbox', { name: 'What would you like to check?' }).fill('Propose 13.2% for the printed January result.');
    await control(evidence, 'Ask a local assistant').click();
    const { call, assistant } = await connectEvidenceReview(evidence, relay, { proposals: true });
    const { value: selected } = await call('read_evidence_selection');
    const target = { targetId: selected.target.id, revision: selected.target.revision };
    const { value: prepared } = await call('preview_evidence_change', { ...target, operationId: 'overlap-trial',
      change: { type: 'replace-text', text: adjusted } });
    expect((await call('submit_evidence_proposal', { ...target, operationId: 'overlap-proposal',
      previewId: prepared.previewId })).value.status).toBe('awaiting-user');
    await control(assistant, 'Open native preview').click();
    const review = page.getByRole('dialog', { name: 'Review returned changes' });
    await control(review, 'Select all safe').click();
    await control(review, 'Review choices (1)').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeVisible();
    await expect(control(review, 'Confirm apply')).toBeEnabled();
    const originalTrial = await fetchDownload(page, control(review, 'Download trial PDF'));
    expect(await verifyPdf(originalTrial)).toContain(adjusted + '.');

    await openResultsChapter(peer);
    await source(peer).press('Control+Home');
    await source(peer).press('Shift+End');
    await peer.keyboard.insertText(tex(peerText));
    await expect(source(peer)).toContainText(tex(peerText));
    await expect(review.getByRole('alert')).toContainText('The current draft changed during review.');
    await expect(control(review, 'Confirm apply')).toHaveCount(0);
    await control(review, 'Refresh comparison').click();
    const conflict = review.getByRole('article').filter({ hasText: 'Both sides changed' });
    await expect(conflict).toContainText(tex(prose));
    await expect(conflict).toContainText(tex(peerText));
    await expect(conflict).toContainText(tex(adjusted));
    await expect(review.getByText('Local assistant · Codex', { exact: true })).toBeVisible();
    const resolve = conflict.getByLabel('Resolve this conflict');
    await expect(resolve).toHaveValue('keep');
    await expect(control(review, 'Review choices')).toBeDisabled();
    await expect(control(review, 'Select all safe')).toHaveCount(0);
    await expect(conflict.locator('mark')).toHaveText(['after excluding incomplete records', '3']);
    await page.setViewportSize({ width: 320, height: 632 });
    const combine = control(conflict, 'Combine both changes');
    await combine.scrollIntoViewIfNeeded();
    expect(await combine.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return box.height >= 44 && node.contains(target);
    })).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('shared-assistant-sentence-conflict.png') });

    await combine.press('Enter');
    const mergedSource = conflict.getByLabel('Merged LaTeX');
    await expect(mergedSource).toBeFocused();
    await expect(mergedSource).toHaveValue(tex(merged) + '\n');
    await page.setViewportSize({ width: 1440, height: 900 });
    await control(review, 'Review choices (1)').click();
    await expect(control(review, 'Confirm apply')).toBeDisabled();
    await control(review, 'Compile selected changes').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeFocused({ timeout: 65_000 });
    const mergedTrial = await fetchDownload(page, control(review, 'Download trial PDF'));
    const mergedText = await verifyPdf(mergedTrial);
    expect(mergedText).toContain(merged);
    expect(mergedText).toContain('Control reading was 14.2%.');
    await control(review, 'Confirm apply').click();
    await expect(review).toHaveCount(0);
    await expect(source(peer)).toContainText(tex(merged));
    await control(evidence, 'Close evidence review').click();
    const delivered = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
    expect(delivered).toEqual(mergedTrial);
    await writeFile(testInfo.outputPath('merged-shared-sentence.pdf'), delivered);
    await control(page, 'Undo PDF edit').click();
    await expect(printedText(page)).toContainText(peerText, { timeout: 65_000 });
    await expect(source(peer)).toContainText(tex(peerText));
  } finally {
    await Promise.all([page.context().close(), peerContext.close()]);
    await relay.close();
  }
});

test('reviews granted compiled pages and carries a finding from one exact printed occurrence into an editable review ZIP', async ({ page, browser, baseURL }, testInfo) => {
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  const pinpoint = 'Recorded January value was 14.2%';
  const ledgerQuote = 'Receiving ledger recorded 1000 and 858 units for January.';
  try {
    const ledger = await PDFDocument.create();
    ledger.addPage().drawText(ledgerQuote, { x: 40, y: 700, size: 14 });
    const file = { name: 'January receiving ledger.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await ledger.save()) };
    const project = { title: 'Multi-page procurement results', engine: 'pdflatex', main: 'main.tex', files: {
      'main.tex': '\\documentclass{article}\n\\begin{document}\nMethods and definitions.\n\\newpage\n' +
        '\\input{chapters/january}\n\\newpage\nPrivate appendix.\n\\end{document}\n',
      'chapters/january.tex': 'Recorded January value was 14.2\\%.\n\nCalibration also reported 14.2\\%.\n',
    } };
    const archive = await exportProject(project, []);
    await page.goto(new URL('latex/?lang=en', baseURL).href);
    await page.getByLabel('Choose LaTeX project').setInputFiles({
      name: 'multi-page-procurement.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
    });
    await expect(source(page)).toContainText('input{chapters/january}');
    await control(page, 'Compile').click();
    await expect(printedText(page).first()).toContainText('Methods and definitions.', { timeout: 65_000 });
    await (await pdfToolbarAction(page, 'Extract text by page')).click();
    const evidence = page.getByRole('complementary', { name: 'Evidence review' });
    await expect(control(evidence, 'Whole document')).toHaveAttribute('aria-pressed', 'true');
    await control(evidence, 'Ask an assistant about these pages').click();
    const question = evidence.getByRole('textbox', { name: 'What would you like to check?' });
    await expect(question).toBeFocused();
    await question.fill('Review the printed January finding and locate its original wording.');
    await control(evidence, 'Ask a local assistant').click();
    const local = evidence.getByRole('region', { name: 'Local assistant' });
    await expect(local.getByLabel('Grant a page range in this PDF')).toBeChecked();
    await local.getByLabel('Last physical page').fill('2');
    const { call, assistant } = await connectEvidenceReview(evidence, relay, { pdf: { file, page: 1 } });
    const pauseContrast = await control(assistant, 'Pause access').evaluate((node) => {
      function luminance(color) {
        const parts = color.match(/\d+(?:\.\d+)?/g).slice(0, 3).map((part) => Number(part) / 255);
        const linear = parts.map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
        return .2126 * linear[0] + .7152 * linear[1] + .0722 * linear[2];
      }
      const style = getComputedStyle(node);
      const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
      return (values[0] + .05) / (values[1] + .05);
    });
    expect(pauseContrast).toBeGreaterThanOrEqual(4.5);
    const { value: selected } = await call('read_evidence_selection');
    const { value: inventory } = await call('list_evidence_sources');
    const printed = inventory.sources.find(({ id }) => id === 'current-pdf');
    expect(printed.scopes.map(({ id }) => id)).toEqual(['page-1', 'page-2']);
    const scope = { sourceId: printed.id, scopeId: 'page-2' };
    expect((await call('read_evidence_source', { ...scope, scopeId: 'page-3' })).error.code).toBe('out-of-scope');
    await call('read_evidence_source', scope);
    const { value: ambiguous } = await call('read_evidence_source', { ...scope, quote: '14.2%' });
    expect(ambiguous.evidence).toMatchObject({ status: 'insufficient', locationStatus: 'needs-relocation' });
    const { value: quoted } = await call('read_evidence_source', { ...scope, quote: pinpoint });
    const ledgerScope = inventory.sources.find(({ label }) => label === file.name);
    const { value: supporting } = await call('read_evidence_source', { sourceId: ledgerScope.id, scopeId: 'page-1' });
    expect(supporting.evidence.target.quote).toBe('');
    expect(quoted.evidence.target).toMatchObject({ page: 2, documentId: selected.target.documentId, revision: selected.target.revision });
    expect(quoted.evidence.target.rectangles).toHaveLength(1);
    const statement = 'The recorded January result is 14.2%.';
    const { value: finding } = await call('submit_evidence_finding', { targetId: selected.target.id, revision: selected.target.revision,
      operationId: 'printed-january', statement, status: 'direct', evidenceIds: [supporting.evidenceId],
      anchor: { kind: 'cited-region', value: quoted.evidenceId } });
    expect(finding.anchorStatus).toBe('located');
    const answer = assistant.getByRole('button', { name: /The recorded January result is/ });
    await answer.click();
    await expect(answer).toBeFocused();
    const paper = scene(page).locator('.latex-paper[data-page="2"]');
    const mark = paper.locator('[data-evidence="true"]');
    await expect(mark).toHaveCount(1);
    const checked = paper.locator('.textLayer span').filter({ hasText: pinpoint });
    const other = paper.locator('.textLayer span').filter({ hasText: 'Calibration also' });
    const [marked, located, untouched] = await Promise.all([mark.boundingBox(), checked.boundingBox(), other.boundingBox()]);
    expect(Math.abs(marked.y + marked.height / 2 - located.y - located.height / 2)).toBeLessThan(4);
    expect(Math.abs(marked.y + marked.height / 2 - untouched.y - untouched.height / 2)).toBeGreaterThan(8);
    const hitMarkedPage = () => mark.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      return hit?.closest('.latex-paper')?.dataset.page;
    });
    await expect(evidence).toHaveAttribute('data-side', 'left');
    await expect.poll(hitMarkedPage).toBe('2');
    await chooseWorkbenchLayout(page, 'Preview only');
    await expect.poll(hitMarkedPage).toBe('2');
    await chooseWorkbenchLayout(page, 'Side by side');
    await expect.poll(hitMarkedPage).toBe('2');
    const card = assistant.getByRole('article').filter({ hasText: statement });
    await expect(card.locator('details.evidence-source')).toHaveCount(1);
    const support = card.locator('details.evidence-source').filter({ hasText: file.name });
    await support.locator('summary').click();
    const open = control(support, 'Open original PDF');
    await open.click();
    const original = page.getByRole('dialog', { name: 'Original PDF' });
    await expect(original.getByText('Page 1', { exact: true })).toBeVisible();
    await control(original, 'Back to evidence').click();
    await expect(open).toBeFocused();
    await expect(mark).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('compiled-document-finding.png') });
    await control(support, 'Choose a passage to include').click();
    const picker = page.getByRole('dialog', { name: 'Choose a passage to include' });
    await picker.getByRole('textbox', { name: 'Exact words to include' }).fill(ledgerQuote);
    await control(picker, 'Locate and preview').click();
    await expect(picker.getByRole('blockquote')).toHaveText(ledgerQuote);
    await control(picker, 'Include finding and this passage').click();
    await expect(support.getByRole('status')).toHaveText('Included in evidence PDF');
    await expect(control(evidence, 'Export manuscript versions')).toBeVisible();
    await control(evidence, 'Close evidence review').click();
    await expect(scene(page).locator('.latex-paper[data-page="1"]')).toHaveAttribute('data-active', 'true');

    await expect(source(page)).toHaveAttribute('aria-label', 'main.tex');
    await source(page).press('Control+Home');
    await source(page).press('ArrowDown');
    await source(page).press('ArrowDown');
    await source(page).press('Home');
    await page.keyboard.insertText('Approved new preface.\n\\clearpage\n');
    await expect(source(page)).toContainText('Approved new preface.');
    await control(page, 'Compile').click();
    await expect(page.locator('.latex-page-controls')).toContainText('/ 4', { timeout: 65_000 });
    await control(page, 'Manuscript evidence \u00b7 1').click();
    const delivery = page.getByRole('dialog', { name: 'Export manuscript versions' });
    await expect(delivery.getByText('Earlier review retained \u00b7 current page 3')).toBeVisible();
    const bytes = await fetchDownload(page, control(delivery, 'Download review ZIP with evidence'));
    await writeFile(testInfo.outputPath('compiled-document-with-evidence.review.zip'), bytes);
    const { manuscriptEvidence } = await openProjectArchive(new File([bytes], 'reviewed.review.zip'));
    expect(manuscriptEvidence.records).toEqual([expect.objectContaining({
      location: expect.objectContaining({ page: 3, quote: pinpoint }),
      origin: expect.objectContaining({ location: expect.objectContaining({ page: 2, quote: pinpoint }) }),
      evidence: expect.objectContaining({ author: 'assistant', statement,
        source: expect.objectContaining({ kind: 'pdf', name: file.name, page: 1, quote: ledgerQuote,
          selectedBy: 'reviewer', crop: expect.any(String), position: expect.objectContaining({ rectangles: expect.any(Array) }) }) }),
    })]);
    expect(manuscriptEvidence.bindings).toEqual([expect.objectContaining({ path: 'chapters/january.tex' })]);
    const sourceCrop = Buffer.from(manuscriptEvidence.records[0].evidence.source.crop, 'base64');
    expect(sourceCrop.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(sourceCrop.length).toBeLessThanOrEqual(16 * 1024);

    const recipient = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await openWithExample(recipient, new URL('latex/?lang=en', baseURL).href);
      await expect(control(recipient, 'Compile')).toBeEnabled();
      const transfer = await recipient.evaluateHandle((contents) => {
        const compile = document.querySelector('.latex-run-action [data-editor-tour-anchor="compile"]');
        const observer = new MutationObserver(() => {
          if (!compile.disabled || !compile.textContent.includes('Opening')) return;
          document.documentElement.dataset.openingProjectObserved = 'true';
          observer.disconnect();
        });
        observer.observe(compile, { attributes: true, childList: true, subtree: true });
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(contents)], 'reviewed.review.zip', { type: 'application/zip' }));
        return data;
      }, [...bytes]);
      await recipient.locator('.latex-shell').dispatchEvent('drop', { dataTransfer: transfer });
      await transfer.dispose();
      await expect(recipient.locator('html')).toHaveAttribute('data-opening-project-observed', 'true');
      const inspection = recipient.getByRole('dialog', { name: 'Open LaTeX project', exact: true });
      await expect(inspection).toContainText(project.title);
      await control(inspection, 'Open local copy').click();
      await expect(source(recipient)).toContainText('Approved new preface.');
      await control(recipient, 'Compile').click();
      await expect(printedText(recipient).first()).toContainText('Approved new preface.', { timeout: 65_000 });
      await control(recipient, 'Manuscript evidence \u00b7 1').click();
      const received = recipient.getByRole('dialog', { name: 'Export manuscript versions' });
      await control(received, 'Locate and continue reviewing').click();
      const locatedPaper = scene(recipient).locator('.latex-paper[data-page="3"]');
      await expect(locatedPaper).toHaveAttribute('data-active', 'true');
      await expect(locatedPaper.locator('[data-evidence="true"]')).toBeVisible();
    } finally { await recipient.close(); }
  } finally { await relay.close(); }
});

test('reopens a searched supporting passage in an editable ViTeX review archive', async ({ page, browser, baseURL }, testInfo) => {
  test.setTimeout(135_000);
  const tex = await exportProject({ title: 'Supported manuscript', engine: 'pdflatex', main: 'main.tex',
    files: { 'main.tex': texWithCite } }, []);
  const [, file] = await candidateCitationSources({ outsideMatch: true });
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  try {
    await page.addInitScript(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        if (!window.holdSourceCrop) return encode.apply(this, args);
        window.holdSourceCrop = false;
        window.releaseSourceCrop = () => encode.apply(this, args);
      };
    });
    await page.goto(new URL('latex/?lang=en', baseURL).href);
    await page.getByLabel('Choose LaTeX project').setInputFiles({
      name: 'supported-manuscript.zip', mimeType: 'application/zip', buffer: Buffer.from(await tex.arrayBuffer()),
    });
    await expect(source(page)).toContainText('cite{encoder2019}');
    await control(page, 'Compile').click();
    const panel = await readPrintedCitation(page);
    await panel.getByRole('textbox', { name: 'What would you like to check?' }).fill('Find the passage that wraps across two lines in the study.');
    await control(panel, 'Ask a local assistant').click();
    const { call, assistant } = await connectEvidenceReview(panel, relay, { pdf: { file, page: 2, lastPage: 4 } });
    const { value: { target, evidenceId } } = await call('read_evidence_selection');
    const { value: { sources } } = await call('list_evidence_sources');
    const { id: sourceId } = sources.find(({ label }) => label === file.name);
    const { value: { candidates } } = await call('search_evidence_pdf', { sourceId, quote: repeatedSourcePassage, fromPage: 3 });
    expect(candidates).toEqual([expect.objectContaining({ page: 3, scopeId: 'page-3' })]);
    const { scopeId, passageId } = candidates[0];
    const { value: supporting } = await call('read_evidence_source', { sourceId, scopeId, passageId });
    expect(supporting.evidence.target.rectangles).toHaveLength(2);
    const statement = 'The passage describing both groups spans two lines.';
    const { value: finding } = await call('submit_evidence_finding', { targetId: target.id, revision: target.revision,
      operationId: 'wrapped-passage', status: 'direct', statement, evidenceIds: [supporting.evidenceId],
      anchor: { kind: 'cited-region', value: evidenceId } });
    expect(finding.anchorStatus).toBe('located');

    await assistant.getByRole('button', { name: new RegExp(statement) }).click();
    const card = assistant.locator('details.evidence-source').filter({ hasText: file.name });
    await card.locator('summary').click();
    await expect(card.getByRole('img', { name: 'Original PDF region' })).toBeVisible();
    const open = control(card, 'Open original PDF');
    await open.click();
    const original = page.getByRole('dialog', { name: 'Original PDF' });
    await expect(original.getByText('Page 3', { exact: true })).toBeVisible();
    await expect(original.locator('.pdf-evidence-mark')).toHaveCount(2);
    await control(original, 'Back to evidence').click();
    await expect(open).toBeFocused();
    await page.evaluate(() => { window.holdSourceCrop = true; });
    await control(card, 'Include finding and this source').click();
    await expect.poll(() => page.evaluate(() => Boolean(window.releaseSourceCrop))).toBe(true);
    await control(panel, 'Export manuscript versions').click();
    await page.evaluate(() => window.releaseSourceCrop());
    const delivery = page.getByRole('dialog', { name: 'Export manuscript versions' });
    const downloadZip = control(delivery, 'Download review ZIP with evidence');
    await expect(downloadZip).toBeEnabled();
    const bytes = await fetchDownload(page, downloadZip);
    await writeFile(testInfo.outputPath('searched-passage.review.zip'), bytes);
    const received = await openProjectArchive(new File([bytes], 'searched-passage.review.zip'));
    expect(received.files['main.tex']).toBe(texWithCite);
    expect(received.manuscriptEvidence.bindings).toEqual([expect.objectContaining({ path: 'main.tex' })]);
    const [{ from, to }] = received.manuscriptEvidence.bindings;
    expect(received.files['main.tex'].slice(from, to)).toBe('Both sides inform the model');
    expect(received.manuscriptEvidence.records[0].evidence).not.toHaveProperty('citation');
    expect(received.manuscriptEvidence.records).toEqual([expect.objectContaining({
      location: expect.objectContaining({ page: 1 }),
      evidence: expect.objectContaining({ author: 'assistant', statement,
        source: expect.objectContaining({ name: file.name, page: 3, quote: supporting.evidence.text,
          position: expect.objectContaining({ rectangles: supporting.evidence.target.rectangles }) }) }),
    })]);
    expect(received.manuscriptEvidence.records[0].evidence.source.quote.replace(/\s+/gu, ' ')).toBe(repeatedSourcePassage);
    await control(delivery, 'Back to review').click();
    await control(assistant, 'Disconnect and revoke access').click();

    const recipient = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    try {
      await recipient.goto(new URL('latex/?lang=en', baseURL).href);
      await recipient.getByLabel('Choose LaTeX project').setInputFiles({
        name: 'searched-passage.review.zip', mimeType: 'application/zip', buffer: bytes,
      });
      await expect(source(recipient)).toContainText('cite{encoder2019}');
      await control(recipient, 'Compile').click();
      await expect(printedText(recipient).first()).toContainText('Both sides inform the model', { timeout: 65_000 });
      await control(recipient, 'Manuscript evidence · 1').click();
      const archive = recipient.getByRole('dialog', { name: 'Export manuscript versions' });
      await control(archive, 'Locate and continue reviewing').click();
      const paper = scene(recipient).locator('.latex-paper[data-page="1"]');
      await expect(paper).toHaveAttribute('data-active', 'true');
      await expect(paper.locator('[data-evidence="true"]').first()).toBeVisible();
      await recipient.screenshot({ path: testInfo.outputPath('searched-source-vitex-recipient.png') });
      const continued = recipient.getByRole('complementary', { name: 'Evidence review' });
      await continued.getByRole('textbox', { name: 'What would you like to check?' }).fill('Read the source I received.');
      await control(continued, 'Ask a local assistant').click();
      const grant = await connectEvidenceReview(continued, relay, { carried: true });
      const { value: { records } } = await grant.call('read_manuscript_evidence');
      expect(records).toHaveLength(1);
      const { value: { entry } } = await grant.call('read_manuscript_evidence', { noteId: records[0].id });
      const { crop, ...sourceRecord } = received.manuscriptEvidence.records[0].evidence.source;
      expect(Buffer.from(crop, 'base64').length).toBeLessThanOrEqual(16 * 1024);
      expect(entry.evidence.source).toEqual(sourceRecord);
      const recorded = continued.locator('details.evidence-note-row').filter({ hasText: file.name });
      await recorded.locator(':scope > summary').click();
      await recorded.getByText('Preview recorded source', { exact: true }).click();
      const image = recorded.getByRole('img', { name: 'Recorded source crop' });
      await expect(image).toBeInViewport({ ratio: .98 });
      expect(await image.evaluate(async (snapshot) => {
        await snapshot.decode();
        const canvas = document.createElement('canvas');
        canvas.width = snapshot.naturalWidth;
        canvas.height = snapshot.naturalHeight;
        const context = canvas.getContext('2d');
        context.drawImage(snapshot, 0, 0);
        return context.getImageData(canvas.width - 3, canvas.height - 3, 1, 1).data[3];
      })).toBe(0);
      await recipient.screenshot({ path: testInfo.outputPath('recorded-source-crop.png') });
      await control(grant.assistant, 'Disconnect and revoke access').click();
    } finally { await recipient.close(); }
  } finally { await relay.close(); }
});

test('opens the mapped display formula and generated table in their native trial flows', async ({ page, baseURL }, testInfo) => {
  const formula = '\\[\nQ=1200-200\n\\]';
  const table = tableSource([['Month', 'Quantity'], ['2026-01', '858']], 'Receiving quantities', 'tab:quantity', true);
  const project = { title: 'Printed evidence structures', engine: 'pdflatex', main: 'main.tex', files: {
    'main.tex': base, 'chapters/results.tex': [formula, table].join('\n\n') + '\n',
  } };
  const archive = await exportProject(project, []);
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({
    name: 'structures.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()),
  });
  await expect(source(page)).toContainText('chapters/results');
  await control(page, 'Compile').click();
  await expect(printedText(page)).toContainText('1200', { timeout: 65_000 });
  const evidence = page.getByRole('complementary', { name: 'Evidence review' });
  const mapped = evidence.getByRole('region', { name: 'Mapped TeX source' });
  const review = page.getByRole('dialog', { name: 'Review returned changes' });
  async function readPrinted(first, last) {
    const layer = printedText(page).first();
    await expect(layer).toContainText(last);
    await layer.evaluate((element, { first, last }) => {
      const nodes = [...element.querySelectorAll('span')].filter((node) => node.firstChild?.nodeType === Node.TEXT_NODE);
      const start = nodes.findIndex((node) => node.textContent.includes(first));
      const startOffset = nodes[start]?.textContent.indexOf(first);
      const endOffset = (node, index) => node.textContent.indexOf(last, index === start && first !== last ? startOffset + first.length : 0);
      const end = nodes.findIndex((node, index) => index >= start && endOffset(node, index) >= 0);
      if (start < 0 || end < 0) throw new Error('The compiled text was not found.');
      const range = document.createRange();
      range.setStart(nodes[start].firstChild, startOffset);
      range.setEnd(nodes[end].firstChild, endOffset(nodes[end], end) + last.length);
      const selected = window.getSelection();
      selected.removeAllRanges();
      selected.addRange(range);
    }, { first, last });
    await (await pdfToolbarAction(page, 'Ask about this selection')).click();
    await control(evidence, 'Read selection').click();
  }
  async function trialChange() {
    await control(review, 'Select all safe').click();
    await control(review, 'Review choices (1)').click();
    await expect(control(review, 'Confirm apply')).toBeDisabled();
    await control(review, 'Compile selected changes').click();
    await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeVisible({ timeout: 65_000 });
    return fetchDownload(page, control(review, 'Download trial PDF'));
  }
  await readPrinted('1200', '200');
  await expect(mapped.locator('code')).toHaveText(formula);
  await mapped.getByLabel('Proposed TeX formula').fill(formula.replace('1200-200', '1200-250'));
  await control(mapped, 'Preview source change').click();
  const math = await trialChange();
  expect(await verifyPdf(math)).toMatch(/1200\s*[−-]\s*250/u);
  await control(review, 'Confirm apply').click();
  await expect(review).toHaveCount(0);
  await control(evidence, 'Close evidence review').click();
  await expect(printedText(page)).toContainText('250');
  await readPrinted('Month', '858');
  await expect(mapped.locator('code')).toContainText('\\begin{tabular}');
  await control(mapped, 'Review table change').click();
  const editor = page.getByRole('dialog', { name: 'Edit table' });
  await expect(editor.getByRole('textbox', { name: 'Row 2, column 2' })).toHaveValue('858');
  await editor.getByRole('textbox', { name: 'Row 2, column 2' }).fill('868');
  await control(editor, 'Review table changes').click();
  const chart = await trialChange();
  expect(await verifyPdf(chart)).toMatch(/2026-01\s+868/u);
  await page.screenshot({ path: testInfo.outputPath('printed-table-review.png') });
  await control(review, 'Confirm apply').click();
  await expect(review).toHaveCount(0);
  await control(evidence, 'Close evidence review').click();
  const delivered = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
  expect(delivered).toEqual(chart);
  await writeFile(testInfo.outputPath('printed-formula-table-delivered.pdf'), delivered);
  await control(page, 'Undo PDF edit').click();
  await expect(printedText(page)).toContainText('858');
  await expect(printedText(page)).toContainText('250');
});

test('opens the exact linked worksheet table source from two printed cells without editing or sharing', async ({ page, baseURL }, testInfo) => {
  const chapter = 'chapters/results.tex';
  const linkedCells = ['Field north', '6.5%'];
  const plainCells = ['Field south', '4.25%'];
  const headings = ['Station', 'Yield'];
  const workbook = await makeExcel({ sheetName: 'Field measurements', width: 2,
    rows: [headings, linkedCells].map((row) => row.map((raw) => ({ type: 's', raw }))) });
  const bytes = Buffer.from(await workbook.blob.arrayBuffer());
  const plain = tableSource([headings, plainCells], 'Control values', 'tab:control', true);
  const project = { title: 'Field sampling', main: 'main.tex', engine: 'pdflatex', files: {
    'main.tex': base,
    [chapter]: 'Field sampling insertion point.\n\n' + plain + '\n',
  } };
  const archive = await exportProject(project);
  const requests = [];
  await page.route(({ pathname }) => /\/api\/latex\/|\/mcp(?:\/|$)/u.test(pathname), (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    if (request.method() === 'GET' && pathname === '/api/latex/auth/session' && search === '?include=account-profile') {
      return route.fulfill({ json: { signedIn: false }, headers: {
        'Access-Control-Allow-Origin': new URL(baseURL).origin, 'Access-Control-Allow-Credentials': 'true',
      } });
    }
    requests.push([request.method(), request.url()]);
    return route.abort();
  });
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project').setInputFiles({ name: 'field.zip', mimeType: 'application/zip',
    buffer: Buffer.from(await archive.arrayBuffer()) });
  await expect(source(page)).toContainText('chapters/results');
  await openResultsChapter(page);
  await source(page).press('Control+Home');
  await page.getByLabel('Choose an asset to insert', { exact: true }).setInputFiles({ name: 'field-reading.xlsx',
    mimeType: workbook.blob.type, buffer: bytes });
  const insertion = page.getByRole('dialog', { name: 'Insert spreadsheet cells', exact: true });
  await expect(insertion.getByRole('textbox', { name: 'Cell range', exact: true })).toHaveValue('A1:B2');
  await control(insertion, 'Insert and compile').click();
  const layer = printedText(page).first();
  await expect(layer).toContainText(linkedCells[0], { timeout: 65_000 });
  await expect(layer).toContainText(plainCells[0]);
  const before = (await source(page).locator('.cm-line').allTextContents()).join('\n');
  const linkedTable = tableSource([headings, linkedCells], '', '', true);
  const native = linkedTable.slice(linkedTable.indexOf('\\begin{tabular}'), linkedTable.indexOf('\\end{tabular}') + '\\end{tabular}'.length);
  expect(before).toContain(native);
  expect(before).toMatch(/% FellowEra worksheet-id [a-f0-9]{32}/u);

  const evidence = page.getByRole('complementary', { name: 'Evidence review' });
  const mapped = evidence.getByRole('region', { name: 'Mapped TeX source', exact: true });
  const open = control(mapped, 'Open TeX source');
  const relocation = evidence.getByText('The TeX source needs relocation.', { exact: true });
  async function readPrinted(first, last) {
    const text = await layer.evaluate((element, { first, last }) => {
      const nodes = Array.from(element.querySelectorAll('span'), (span) => span.firstChild)
        .filter((node) => node?.nodeType === Node.TEXT_NODE);
      const from = nodes.findIndex((node) => node.data.includes(first));
      const to = nodes.findIndex((node, index) => index >= from && node.data.includes(last));
      if (from < 0 || to < 0) throw new Error('The selected cells were not found on the same printed page.');
      const range = document.createRange();
      range.setStart(nodes[from], nodes[from].data.indexOf(first));
      range.setEnd(nodes[to], nodes[to].data.indexOf(last) + last.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString().trim();
    }, { first, last });
    expect(text.startsWith(first) && text.endsWith(last)).toBe(true);
    await (await pdfToolbarAction(page, 'Ask about this selection')).click();
    await control(evidence, 'Read selection').click();
    return text;
  }
  async function closeReview() {
    await control(evidence, 'Close evidence review').click();
    await expect(evidence).toBeHidden();
  }

  await readPrinted(linkedCells[1], linkedCells[1]);
  await expect(mapped.locator('code')).toHaveText('6.5\\%');
  await expect(open).toBeVisible();
  await closeReview();

  await readPrinted(...plainCells);
  await expect(open).toBeVisible();
  await expect(control(mapped, 'Review table change')).toBeVisible();
  await closeReview();

  await readPrinted(linkedCells[1], plainCells[0]);
  await expect(relocation).toBeVisible();
  await expect(open).toHaveCount(0);
  await closeReview();

  const printed = await readPrinted(...linkedCells);
  await testInfo.attach('linked-selected-cells', { body: printed, contentType: 'text/plain' });
  await expect(open).toBeVisible();
  await expect(mapped.getByText(chapter, { exact: true })).toBeVisible();
  await expect(relocation).toHaveCount(0);
  await expect(control(mapped, 'Review table change')).toHaveCount(0);
  await expect(control(mapped, 'Preview source change')).toHaveCount(0);
  await expect(control(mapped, 'Choose a saved worksheet for this selection')).toHaveCount(0);
  await open.click();
  await expect(source(page)).toHaveAttribute('aria-label', chapter);
  await expect(source(page)).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(native);
  await closeReview();

  await source(page).locator('.cm-line').filter({ hasText: linkedCells[0] }).click();
  await page.getByLabel('File actions', { exact: true }).click();
  await control(page, 'Edit table at cursor').click();
  const table = page.getByRole('dialog', { name: 'Edit table', exact: true });
  await expect(table.getByRole('textbox', { name: 'Row 2, column 2', exact: true })).toHaveValue(linkedCells[1]);
  await expect(control(table, 'Refresh linked worksheet')).toBeEnabled();
  await page.keyboard.press('Escape');
  await page.locator('.latex-export-menu summary').click();
  await page.locator('.latex-delivery-trigger').click();
  const exported = await fetchDownload(page, control(page, 'Download review ZIP'));
  const saved = await openProjectArchive(new File([exported], 'field.review.zip'));
  expect(saved.files[chapter]).toBe(before);
  expect(Buffer.from(saved.files['data/field-reading.xlsx'])).toEqual(bytes);
  expect(requests).toEqual([]);
});

test('reorders both XLSX sources and trial-compiles one linked manuscript, table and vector chart', async ({ page, baseURL }, testInfo) => {
  const evidence = await pickPrintedClaim(page, baseURL);
  await control(evidence, 'Compare workbooks').click();
  const a = evidence.getByRole('group', { name: 'Workbook A' });
  const b = evidence.getByRole('group', { name: 'Workbook B' });
  await a.getByLabel('Choose Workbook A').setInputFiles(await makeEvidenceWorkbook('Baseline.xlsx', 'Baseline', [april, january, march]));
  await expect(a.getByLabel('Range including headers')).toHaveValue('A1:D4');
  await b.getByLabel('Choose Workbook B').setInputFiles(await makeEvidenceWorkbook('Comparison.xlsx', 'Comparison', [marchB, januaryB, aprilB]));
  await expect(b.getByLabel('Range including headers')).toHaveValue('A1:D4');
  await a.getByLabel('Unit', { exact: true }).fill('items');
  await b.getByLabel('Unit', { exact: true }).fill('items');
  await control(evidence, 'Calculate').click();
  const results = evidence.getByRole('region', { name: 'Calculation results' });
  await control(results, 'Build line chart').click();
  await results.getByLabel('Chart title').fill('Monthly evidence decline');
  await results.getByLabel('Horizontal label').fill('Month');
  await results.getByLabel('Vertical label').fill('Decline');
  await control(results, 'Preview line chart').click();
  await expect(results.getByText('Gaps 2026-02')).toBeVisible();
  await expect(control(results, '2026-01 · 14.2%')).toBeVisible();
  await control(results, 'Edit chart settings').click();
  await results.getByLabel('Missing values').selectOption('linear');
  await control(results, 'Preview line chart').click();
  await expect(control(results, '2026-02 · 14.2% · Linear interpolation')).toBeVisible();
  await expect(results.getByText('Gaps 2026-02')).toBeVisible();

  const reorderedA = await makeEvidenceWorkbook('Baseline revised.xlsx', 'Baseline', [january, march, april]);
  const nowJanuary = ['2026-01', 430, 438, 'items'];
  const reorderedB = await makeEvidenceWorkbook('Comparison revised.xlsx', 'Comparison', [aprilB, marchB, nowJanuary]);
  await a.getByLabel('Choose another Workbook A').setInputFiles(reorderedA);
  await expect(a.getByText('Baseline revised.xlsx', { exact: true })).toBeVisible();
  await b.getByLabel('Choose another Workbook B').setInputFiles(reorderedB);
  await expect(b.getByText('Comparison revised.xlsx', { exact: true })).toBeVisible();
  await control(evidence, 'Recalculate').click();
  await expect(results.getByText('14.2% → 13.2%', { exact: false })).toBeVisible();
  await expect(control(results, '2026-01 · 14.2%')).toBeVisible();
  await control(results, 'Use recalculated results').click();
  await expect(control(results, '2026-02 · 13.7% · Linear interpolation')).toBeVisible();
  await control(results, '2026-01 · 13.2%').click();
  await expect(control(results, 'A1 · Baseline!B2 1200 items')).toBeVisible();
  await control(results, 'B1 · Comparison!B4 430 items').click();
  await control(results, 'Open original worksheet').click();
  const original = page.getByRole('dialog', { name: 'Original worksheet' });
  const cell = original.locator('[data-cell=B4]');
  const grid = original.getByRole('grid', { name: 'Worksheet cells' });
  await expect(cell).toHaveAttribute('aria-selected', 'true');
  await expect(grid).toBeFocused();
  const activeSource = await source(page).getAttribute('aria-label');
  const folder = testInfo.outputPath('Unrelated manuscript');
  const file = join(folder, 'foreign-source.tex');
  await mkdir(folder, { recursive: true });
  await writeFile(file, '\\documentclass{article}\n\\begin{document}\nUnrelated manuscript.\n\\end{document}\n');
  const target = await original.getByRole('heading', { name: 'Original worksheet', exact: true }).boundingBox();
  const drag = await page.context().newCDPSession(page);
  try {
    for (const dropped of [folder, file]) {
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await drag.send('Input.dispatchDragEvent', {
          type, x: target.x + target.width / 2, y: target.y + target.height / 2,
          data: { items: [], files: [dropped], dragOperationsMask: 1 },
        });
      }
      await expect(page.getByRole('dialog', { name: 'Open project folder', exact: true })).toHaveCount(0);
      await expect(grid).toBeFocused();
      await expect(cell).toHaveAttribute('aria-selected', 'true');
      await expect(cell).toHaveText('430');
    }
  } finally { await drag.detach(); }
  await control(original, 'Back to evidence').click();
  await expect(control(results, 'Open original worksheet')).toBeFocused();
  await expect(source(page)).toHaveAttribute('aria-label', activeSource);

  await results.getByText('Use chart in manuscript', { exact: true }).click();
  const proposed = results.getByRole('textbox', { name: 'Proposed printed text' });
  await proposed.fill('Draft wording for the results chapter');
  const controlClaim = 'Control reading was 14.2%';
  await selectPrintedClaim(page, false, controlClaim);
  await control(evidence, 'Compare workbooks').click();
  await expect(proposed).toHaveValue(controlClaim);
  await expect(control(results, '2026-01 · 13.2%')).toBeVisible();
  await selectPrintedClaim(page);
  await control(evidence, 'Compare workbooks').click();
  await expect(proposed).toHaveValue(prose);
  await proposed.fill(adjusted);
  await control(results, 'Preview manuscript changes').click();
  const review = page.getByRole('dialog', { name: 'Review returned changes' });
  await control(review, 'Select all safe').click();
  await review.getByRole('button', { name: /^Review choices \(\d+\)$/u }).click();
  await expect(control(review, 'Confirm apply')).toBeDisabled();
  await control(review, 'Compile selected changes').click();
  await expect(review.getByRole('heading', { name: 'Trial compile complete' })).toBeFocused({ timeout: 65_000 });
  const trial = await fetchDownload(page, control(review, 'Download trial PDF'));
  const proof = await verifyPdf(trial);
  expect(proof).toContain(adjusted + '.');
  expect(proof).toContain('Monthly evidence decline');
  expect(proof).toContain('Linear interpolation');
  expect(proof).toMatch(/2026-02\s+Missing/u);
  expect(proof).toMatch(/2026-01\s+13\.2%/u);
  await page.screenshot({ path: testInfo.outputPath('manuscript-evidence-comparison.png') });
  await control(review, 'Confirm apply').click();
  await expect(review).toHaveCount(0);
  await expect(results.getByRole('status').filter({ hasText: 'The file version changed. Locate the selection again to review it.' })).toBeVisible();
  await expect(control(results, 'Preview manuscript changes')).toHaveCount(0);
  await expect(control(results, 'Download data and sources')).toBeEnabled();
  await control(results, 'B1 · Comparison!B4 430 items').click();
  await control(results, 'Open original worksheet').click();
  await expect(cell).toHaveAttribute('aria-selected', 'true');
  await expect(cell).toHaveText('430');
  await control(original, 'Back to evidence').click();
  await expect(control(results, 'Open original worksheet')).toBeFocused();
  await control(evidence, 'Close evidence review').click();
  const delivered = await fetchDownload(page, control(page.locator('.latex-preview-actions'), 'Download PDF'));
  expect(delivered).toEqual(trial);
  await writeFile(testInfo.outputPath('manuscript-evidence-delivered.pdf'), delivered);

  const saveSources = async () => {
    await page.locator('.latex-export-menu summary').click();
    const bytes = await fetchDownload(page, control(page, 'Download source ZIP'));
    return openProjectArchive(new File([bytes], 'paper.zip'));
  };
  const exported = await saveSources();
  const vector = exported.files['figures/Monthly-evidence-decline.pdf'];
  const record = exported.files['figures/Monthly-evidence-decline.evidence.json'];
  const printedFigure = await verifyPdf(vector);
  expect(printedFigure).toContain('Monthly evidence decline');
  expect(printedFigure).toMatch(/Linear interpolation.*2026-01.*2026-03/u);
  const trace = JSON.parse(new TextDecoder().decode(record));
  const januaryTrace = trace.receipt.rows.find(({ key }) => key[0] === '2026-01');
  expect(januaryTrace.inputs.map(({ location }) => location.range)).toEqual(['B2', 'C2', 'B4', 'C4']);
  expect(januaryTrace.result.display).toBe('13.2%');
  const rebuilt = buildLineChart(trace.receipt, trace.chart).series[0];
  expect(rebuilt.points.find(({ label }) => label === '2026-02').status).toBe('missing');
  expect(rebuilt.interpolations).toEqual(trace.derivedSeries[0].intervals);
  const [interval] = rebuilt.interpolations;
  expect(interval.points[0].value.exact).toBe('481/3500');
  expect(interval.from.rowId).toBe(januaryTrace.id);
  await writeFile(testInfo.outputPath('manuscript-vector-figure.pdf'), vector);
  await writeFile(testInfo.outputPath('manuscript-figure-evidence.json'), record);
  await control(page, 'Undo PDF edit').click();
  await expect(printedText(page)).toContainText(prose);
  const undone = await saveSources();
  expect(Object.keys(undone.files).sort()).toEqual(['chapters/results.tex', 'main.tex']);
});

test('picks an exact printed ViTeX citation from the touch review toolbar', async ({ browser, baseURL }, testInfo) => {
  const draft = await exportProject({ title: 'Touch citation review', engine: 'pdflatex', main: 'main.tex',
    files: { 'main.tex': texWithCite } });
  const page = await browser.newPage({ viewport: { width: 320, height: 480 }, hasTouch: true });
  try {
    await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
    await page.goto(new URL('latex/?lang=en', baseURL).href);
    await page.getByLabel('Choose LaTeX project').setInputFiles({
      name: 'touch-citation.zip', mimeType: 'application/zip', buffer: Buffer.from(await draft.arrayBuffer()),
    });
    await control(page, 'Compile').tap();
    const preview = control(page.getByRole('navigation', { name: 'Workbench panels' }), 'Preview');
    if (await preview.getAttribute('aria-pressed') !== 'true') await preview.tap();
    const link = scene(page).locator('.latex-paper[data-page="1"] button[data-bibliography-link]');
    const pageNumber = page.getByRole('textbox', { name: 'PDF page number' });
    const ask = control(page.locator('.latex-preview-actions'), 'Ask about this selection');
    const cancel = control(page, 'Cancel citation selection');
    const panel = page.getByRole('complementary', { name: 'Evidence review' });
    await expect(link).toBeVisible({ timeout: 65_000 });

    await ask.tap();
    await expect(cancel).toBeVisible();
    await expect(ask).toHaveAttribute('aria-pressed', 'true');
    await cancel.tap();
    await expect(ask).toBeFocused();
    await expect(ask).toHaveAttribute('aria-pressed', 'false');
    await ask.tap();
    await ask.press('Escape');
    await expect(cancel).toBeHidden();
    await expect(link).toHaveAccessibleName('Jump to reference in PDF');
    await link.tap();
    await expect(pageNumber).toHaveValue('2');
    await expect(panel).toBeHidden();
    await control(page, 'Previous page').tap();
    await expect(pageNumber).toHaveValue('1');

    await ask.tap();
    await expect(link).toHaveAccessibleName('Review this citation');
    const literal = printedText(page).locator('span').filter({ hasText: 'An unrelated label [1]' });
    const point = await literal.evaluate((span) => {
      const start = span.textContent.lastIndexOf('[1]');
      const range = document.createRange();
      range.setStart(span.firstChild, start);
      range.setEnd(span.firstChild, start + 3);
      const box = range.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
    await page.touchscreen.tap(point.x, point.y);
    await expect(panel).toBeHidden();
    await expect(ask).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: testInfo.outputPath('touch-linked-citation-pick.png') });
    await link.tap();
    await expect(panel.getByRole('blockquote').first()).toHaveText('[1]');
    await expect(pageNumber).toHaveValue('1');
    await expect(ask).toHaveAttribute('aria-pressed', 'false');
    const readingPosition = await scene(page).evaluate((stage) => ({ x: stage.scrollLeft, y: stage.scrollTop }));
    await control(panel, 'Read selection').tap();
    const result = panel.getByRole('region', { name: 'Review results', exact: true });
    await expect(result).toBeFocused();
    await expect(result.getByRole('blockquote').first()).toBeInViewport({ ratio: 1 });
    await expect(result.getByRole('region', { name: 'TeX citation command' }).locator('code')).toHaveText('\\cite{encoder2019}');
    expect(await scene(page).evaluate((stage) => ({ x: stage.scrollLeft, y: stage.scrollTop }))).toEqual(readingPosition);
    await page.screenshot({ path: testInfo.outputPath('touch-linked-citation-proof.png') });
    await control(panel, 'Close evidence review').tap();
    await expect(link).toBeFocused();

    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await ask.tap();
    await expect(ask).toHaveAttribute('aria-pressed', 'true');
    const panes = page.getByRole('navigation', { name: 'Workbench panels' });
    await control(panes, 'Source').tap();
    await source(page).press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
    await page.keyboard.insertText('% Recompiled manuscript\n');
    await expect(source(page)).toContainText('Recompiled manuscript');
    await preview.tap();
    await expect(ask).toBeDisabled();
    await expect(cancel).toBeHidden();
    await control(page, 'Compile').tap();
    if (await preview.getAttribute('aria-pressed') !== 'true') await preview.tap();
    await expect(ask).toBeEnabled({ timeout: 65_000 });
    await expect(ask).toHaveAttribute('aria-pressed', 'false');
    await expect(link).toHaveAccessibleName('Jump to reference in PDF');
  } finally {
    await page.close();
  }
});
