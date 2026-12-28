import { expectSameRebuiltPdf } from '../../latex/rebuilt-pdf.mjs';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { utils, write } from 'xlsx';
import { startWorkspaceReview } from '../../../scripts/workspace-review.mjs';
import { openWithExample, pdfToolbarAction } from '../../latex/start-project.mjs';
import { connectEvidenceReview } from './browser-assistant.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const digest = (data) => createHash('sha256').update(data).digest('hex');
const projectTitle = 'Worksheet review';
const companionPage = 'This independent page has no recorded worksheet evidence.';
const claims = [
  { quote: 'The reported result was 6.5%', statement: 'The reported result uses station 0017.', row: 2,
    station: '0017', value: 0.065, formula: 'SUM(0.06,0.005)' },
  { quote: 'The reference reading was 0.375', statement: 'The reference reading uses station 0023.', row: 3,
    station: '0023', value: 0.375, formula: 'SUM(0.25,0.125)' },
];

export const durableWorksheetSource = ['\\documentclass{article}', '\\begin{document}',
  claims[0].quote.replace('%', '\\%') + '.', '', claims[1].quote + '.', '\\newpage', companionPage, '\\end{document}', ''].join('\n');

export async function selectPrintedClaim(page, span, claim) {
  await span.scrollIntoViewIfNeeded();
  const points = await span.evaluate((element) => {
    const text = element.firstChild;
    const range = document.createRange();
    function point(index, fraction) {
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      const glyph = range.getBoundingClientRect();
      return { x: glyph.left + glyph.width * fraction, y: glyph.top + glyph.height / 2 };
    }
    return [point(0, .2), point(text.length - 2, .8)];
  });
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  await page.mouse.move(points[1].x, points[1].y, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => getSelection().toString().trim())).toBe(claim);
}

export async function checkDurableWorksheetPreview({ page, baseURL, outputPath }) {
  await page.addInitScript(() => {
    // The private test namespace has a reachable loopback but no online network interface.
    Object.defineProperty(navigator, 'onLine', { get: () => true });
  });
  const workbooks = utils.book_new();
  const worksheet = utils.aoa_to_sheet([['Station', 'Reading'], ...claims.map(({ station, value }) => [station, value]),
    ['Outside both recorded ranges', 271]]);
  for (const { row, formula } of claims) worksheet['B' + row].f = formula;
  utils.book_append_sheet(workbooks, worksheet, 'Trials');
  const filename = 'approved worksheet readings.xlsx';
  const workbook = Buffer.from(write(workbooks, { bookType: 'xlsx', type: 'buffer' }));
  await writeFile(outputPath('paired-worksheet.xlsx'), workbook);

  const url = new URL('latex/?lang=en', baseURL);
  const relay = await startWorkspaceReview({ origin: url.origin });
  const room = page.getByRole('complementary', { name: 'Live collaboration' });
  const cloud = room.locator('[data-cloud-save]');
  const preview = page.getByRole('region', { name: 'PDF preview', exact: true });
  const capsule = button(preview, 'Worksheet evidence');
  const detail = preview.getByRole('dialog', { name: 'Worksheet evidence' });
  const heading = detail.getByRole('heading', { name: 'Worksheet evidence', exact: true });
  const download = button(preview, 'Download PDF');
  const source = page.locator('.cm-content');
  const activeDraft = () => page.evaluate(() => history.state?.strataLatexLiveDraft);
  const spanFor = (claim) => preview.locator('.latex-paper .textLayer span').filter({ hasText: claim.quote }).first();

  async function confirmSavedRoom(restored = false) {
    await expect(room).toHaveAttribute('data-connection', 'synced');
    await expect(cloud).toHaveAttribute('data-cloud-save', 'saved');
    await expect(cloud).toHaveAttribute('data-cloud-revision', '1');
    await expect(button(page, 'Cloud · Synced · v1')).toBeVisible();
    for (const claim of claims) await expect(spanFor(claim)).toHaveText(claim.quote + '.', { timeout: 65_000 });
    if (restored) {
      // A reopened room has a retained PDF. Evidence requires a current compile.
      await expect(button(preview, 'Download last successful PDF')).toBeEnabled();
      await expect(capsule).toHaveCount(0);
      await button(page, 'Compile').click();
      await expect(download).toBeEnabled({ timeout: 65_000 });
    }
    await expect(download).toBeInViewport({ ratio: 1 });
  }

  async function downloadPdf(filename) {
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    const path = outputPath(filename);
    await file.saveAs(path);
    return readFile(path);
  }

  async function capture(claim, revision) {
    await selectPrintedClaim(page, spanFor(claim), claim.quote);
    await (await pdfToolbarAction(page, 'Ask about this selection')).click();
    const local = page.getByRole('complementary', { name: 'Evidence review' });
    await local.getByRole('textbox', { name: 'What would you like to check?' }).fill('Check the source for this printed claim.');
    await button(local, 'Ask a local assistant').click();
    const { row, statement } = claim;
    const { assistant, call } = await connectEvidenceReview(local, relay, {
      sources: [{ name: filename, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbook }],
      sourceRanges: { [filename]: 'A' + row + ':B' + row }, withoutHeaders: [filename],
    });
    const { value: { target } } = await call('read_evidence_selection');
    expect(target).toMatchObject({ page: 1, quote: claim.quote, revision });
    const { value: { sources } } = await call('list_evidence_sources');
    const grant = sources.find(({ label }) => label === filename);
    const { value: support } = await call('read_evidence_source', { sourceId: grant.id, scopeId: grant.scopes[0].id });
    const { value: finding } = await call('submit_evidence_finding', { targetId: target.id, revision,
      operationId: 'paired-worksheet-' + row, status: 'direct', statement, evidenceIds: [support.evidenceId] });
    expect(finding.status).toBe('recorded');
    await assistant.getByRole('button', { name: new RegExp(statement) }).click();
    await assistant.locator('details.evidence-source > summary').click();
    await button(assistant, 'Include finding and this source').click();
    await expect(button(assistant, 'Included in evidence PDF')).toBeVisible();
    await button(local, 'Close evidence review').click();
    return target;
  }

  async function confirmRecords(expected) {
    const articles = detail.getByRole('article');
    await expect(articles).toHaveCount(expected.length);
    for (const [index, { quote, statement, row, station, value, formula }] of expected.entries()) {
      const article = articles.nth(index);
      await expect(article.getByText(quote, { exact: true })).toBeVisible();
      await expect(article.getByText(statement, { exact: true })).toBeVisible();
      await expect(article.getByText(filename + ' · Trials!A' + row + ':B' + row, { exact: true })).toBeVisible();
      await expect(article.getByText('A' + row + ' = ' + station + ' | B' + row + ' = ' + value, { exact: true })).toBeVisible();
      await expect(article.getByText('B' + row + ' · Original Excel formula · ' + formula, { exact: true })).toBeVisible();
      await expect(article.getByText('B' + row + ' · Used a formula cache', { exact: true })).toBeVisible();
    }
    await expect(detail.getByText('Outside both recorded ranges')).toHaveCount(0);
  }

  async function openRecords(expected) {
    await expect(capsule).toHaveCount(1);
    await expect(capsule).toBeInViewport({ ratio: 1 });
    await expect(download).toBeInViewport({ ratio: 1 });
    const paper = preview.locator('.latex-paper[data-active=true][data-rendered=true]');
    const before = await paper.boundingBox();
    await capsule.press('Enter');
    await expect(detail).toHaveAttribute('aria-modal', 'false');
    await expect(heading).toBeFocused();
    await confirmRecords(expected);
    expect(before).not.toBeNull();
    expect(await paper.boundingBox()).toEqual(before);
  }

  async function reopen(draft) {
    await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
    await page.reload();
    await confirmSavedRoom(true);
    expect(await activeDraft()).toBe(draft);
  }

  try {
    await openWithExample(page, url.href);
    await button(page, 'Open project list').click();
    await button(page.getByRole('dialog', { name: 'LaTeX projects' }), 'Online projects').click();
    const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
    await button(catalog.getByRole('listitem').filter({ hasText: projectTitle }), 'Open online').click();
    await confirmSavedRoom();
    await expect(capsule).toHaveCount(0);
    await expect.poll(activeDraft).toMatch(/^[a-f0-9]{48}$/u);
    const draft = await activeDraft();
    const original = await downloadPdf('worksheet-before.pdf');
    const revision = 'sha256:' + digest(original);
    // Record the lower passage first to distinguish capture order from the printed order.
    const lower = await capture(claims[1], revision);
    await expect(capsule).toHaveCount(1);
    const upper = await capture(claims[0], revision);
    expect(upper.bounds[1]).toBeGreaterThan(lower.bounds[3]);
    await openRecords(claims);
    await page.keyboard.press('Escape');
    await expect(capsule).toBeFocused();
    await button(preview, 'Next page').click();
    await expect(preview.getByLabel('PDF page number')).toHaveValue('2');
    await expect(capsule).toHaveCount(0);
    await button(preview, 'Previous page').click();
    await expect(preview.getByLabel('PDF page number')).toHaveValue('1');
    await expect(capsule).toBeVisible();

    await reopen(draft);
    await openRecords(claims);
    await page.screenshot({ path: outputPath('worksheet-after-reopen.png') });
    expectSameRebuiltPdf(await downloadPdf('worksheet-after.pdf'), original);
    const removed = detail.getByRole('article', { name: claims[1].quote, exact: true });
    await button(removed, 'Remove · ' + claims[1].quote).click();
    await expect(removed).toHaveCount(0);
    await expect(heading).toBeFocused();
    await confirmRecords([claims[0]]);
    await expect(cloud).toHaveAttribute('data-cloud-save', 'saved');

    await reopen(draft);
    await openRecords([claims[0]]);
    await expect(removed).toHaveCount(0);
    await page.screenshot({ path: outputPath('worksheet-after-removal.png') });
    expectSameRebuiltPdf(await downloadPdf('worksheet-after-removal.pdf'), original);
    await button(detail, 'Close dialog').click();
    await expect(capsule).toBeFocused();

    const changed = '% A new unsaved worksheet source version.';
    await source.press('Control+End');
    await page.keyboard.insertText(changed + '\n');
    await expect(source).toContainText(changed);
    await expect(cloud).toHaveAttribute('data-cloud-save', 'changed');
    await expect(detail).toHaveCount(0);
    await expect(capsule).toHaveCount(0);
    await button(page, 'Compile').click();
    await expect(download).toBeEnabled({ timeout: 65_000 });
    await expect(cloud).toHaveAttribute('data-cloud-save', 'changed');
    await expect(capsule).toHaveCount(0);
    // A comment changes the source identity but leaves the printed pages unchanged.
    expectSameRebuiltPdf(await downloadPdf('worksheet-unsaved.pdf'), original);
    return { revision, workbook: digest(workbook), placements: [upper.bounds, lower.bounds], bytes: original.length };
  } finally {
    await relay.close();
  }
}
