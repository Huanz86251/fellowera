import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { baseToolCopy } from '../../src/app/tool-copy.js';
import { toolHref } from '../../src/app/web-locales.js';
import { printedWebAddressQueries } from '../../src/pdf/tool-catalog.js';
import { regeneratedLinkPagePdf } from '../pdf-link-revision-fixture.mjs';
import { printedLinkAddresses as urls, printedWebLinksFixture } from '../pdf-printed-web-links-fixture.mjs';

const name = PDFName.of;
const exact = (scope, role, label) => scope.getByRole(role, { name: label, exact: true });

async function openLinks(page, bytes, locale, copy, t) {
  const phrase = t(printedWebAddressQueries[1]).split('|')[0];
  await page.goto(toolHref(null, locale));
  const publicSearch = exact(page, 'searchbox', t('Search tools'));
  await publicSearch.fill(phrase);
  await publicSearch.press('Enter');
  await expect(page).toHaveURL(new URL(toolHref('pdf-editor', locale), page.url()).href);
  await expect(page.getByText(copy.tools['pdf-editor'].at(-1), { exact: true })).toBeVisible();
  await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles({
    name: 'Printed stations.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes),
  });
  await exact(page, 'button', t('Find PDF tools')).click();
  const finder = exact(page, 'dialog', t('Find a PDF tool'));
  const query = finder.getByRole('combobox');
  await query.fill(phrase);
  await expect(finder.getByRole('option').first().getByText(t('Edit PDF links'), { exact: true })).toBeVisible();
  await query.press('Enter');
  const panel = exact(page, 'region', t('PDF links'));
  await expect(panel).toBeVisible();
  return panel;
}

async function downloadFrom(page, trigger, target) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), trigger.click()]);
  expect(await download.failure()).toBeNull();
  await download.saveAs(target);
  return readFile(target);
}

function save(page, t, target) {
  return downloadFrom(page, exact(exact(page, 'region', t('PDF editor')), 'button', t('Download PDF')), target);
}

function links(pdf, index) {
  const annots = pdf.getPage(index).node.Annots()?.asArray() ?? [];
  return annots.map((ref) => pdf.context.lookup(ref, PDFDict))
    .filter((item) => item.get(name('Subtype')) === name('Link'))
    .map((item) => ({
      url: item.lookup(name('A'), PDFDict).lookup(name('URI')).decodeText(),
      rect: item.lookup(name('Rect'), PDFArray).asArray().map((entry) => entry.asNumber()),
      retainedChain: item.lookup(name('A'), PDFDict).has(name('Next')),
    }));
}

test('keeps previous revisions when adding a link to a regenerated page', async ({ page }, proof) => {
  test.setTimeout(75_000);
  const source = await regeneratedLinkPagePdf();
  await writeFile(proof.outputPath('regenerated-link-source.pdf'), source);
  const t = (label) => label;
  await page.setViewportSize({ width: 1440, height: 1000 });
  const panel = await openLinks(page, source, 'en', baseToolCopy('en'), t);
  await exact(panel, 'button', 'Find web addresses').click();
  const review = exact(panel, 'group', 'Web addresses on this page');
  await exact(review, 'checkbox', urls.first).check();
  await exact(review, 'button', 'Add selected links').click();
  await expect(review).toHaveCount(0);
  const history = exact(panel, 'button', 'Download with previous revisions');
  await expect(history).toBeEnabled();

  const ordinary = await save(page, t, proof.outputPath('regenerated-link-ordinary.pdf'));
  const ordinaryPdf = await PDFDocument.load(ordinary, { updateMetadata: false });
  expect(links(ordinaryPdf, 0).map(({ url }) => url)).toEqual([urls.existingTarget, urls.first]);
  const editor = exact(page, 'region', 'PDF editor');
  await exact(editor, 'button', 'Undo PDF edit').click();
  await expect(history).toHaveCount(0);
  const undone = await save(page, t, proof.outputPath('regenerated-link-undo.pdf'));
  expect(undone).toEqual(Buffer.from(source));

  await exact(editor, 'button', 'Redo PDF edit').click();
  await expect(history).toBeEnabled();
  const revision = await downloadFrom(page, history, proof.outputPath('regenerated-link-history.pdf'));
  expect(revision.subarray(0, source.length)).toEqual(Buffer.from(source));
  const reopened = await PDFDocument.load(revision, { updateMetadata: false });
  const active = reopened.getPage(0);
  expect(active.ref.generationNumber).toBe(1);
  expect(links(reopened, 0).map(({ url }) => url)).toEqual([urls.existingTarget, urls.first]);
  const added = active.node.Annots().lookup(active.node.Annots().size() - 1, PDFDict);
  expect(added.get(name('P'))).toBe(active.ref);
  const bookmark = reopened.catalog.lookup(name('Outlines')).lookup(name('First'));
  expect(bookmark.lookup(name('Dest')).get(0)).toBe(active.ref);
  expect(reopened.getForm().getTextField('Retained ID').getText()).toBe('LINK-007');
});

test('reviews visible printed addresses and keeps verified link revisions on a 1440 px desktop', async ({ page, context, baseURL }, proof) => {
  test.setTimeout(90_000);
  const t = (label) => label;
  const source = await printedWebLinksFixture();
  const network = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) network.push(url.href);
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const panel = await openLinks(page, source, 'en', baseToolCopy('en'), t);
  const scan = exact(panel, 'button', 'Find web addresses');
  const history = exact(panel, 'button', 'Download with previous revisions');
  await expect(history).toHaveCount(0);
  await scan.press('Enter');
  const review = exact(panel, 'group', 'Web addresses on this page');
  await expect(review.getByRole('checkbox')).toHaveCount(3);
  for (const url of [urls.first, urls.second, urls.unselected]) await expect(exact(review, 'checkbox', url)).not.toBeChecked();
  const add = exact(review, 'button', 'Add selected links');
  await expect(add).toBeDisabled();
  await exact(review, 'button', 'Show address on page ' + urls.first).click();
  await expect(page.locator('.edit-link-source-outline')).toBeVisible();
  await expect(exact(review, 'checkbox', urls.first)).not.toBeChecked();
  await exact(review, 'checkbox', urls.first).check();
  await exact(review, 'checkbox', urls.second).check();
  await page.screenshot({ path: proof.outputPath('printed-address-review-en.png'), animations: 'disabled' });
  await add.press('Enter');
  await expect(review).toHaveCount(0);
  await expect(scan).toBeFocused();
  await expect(exact(panel, 'list', 'PDF link list').getByRole('button').filter({ hasText: urls.first })).toBeVisible();
  await expect(history).toBeEnabled();
  await expect(panel.getByText('This copy includes content from earlier PDF revisions.', { exact: true })).toBeVisible();

  const sourcePath = proof.outputPath('printed-address-source.pdf');
  await writeFile(sourcePath, source);
  const revision = await downloadFrom(page, history, proof.outputPath('printed-address-revision.pdf'));
  expect(revision.byteLength).toBeGreaterThan(source.byteLength);
  expect(revision.subarray(0, source.byteLength)).toEqual(Buffer.from(source));
  const output = await save(page, t, proof.outputPath('printed-address-add-two.pdf'));
  const pdf = await PDFDocument.load(output, { updateMetadata: false });
  const old = await PDFDocument.load(source, { updateMetadata: false });
  const first = links(pdf, 0);
  expect(first.map(({ url }) => url)).toEqual([urls.existingTarget, urls.first, urls.second]);
  expect(first[0]).toEqual(links(old, 0)[0]);
  expect(first[0].retainedChain).toBe(true);
  expect(links(pdf, 1)).toEqual([]);
  expect(pdf.getForm().getTextField('Retained ID').getText()).toBe('LINK-007');
  const appended = await PDFDocument.load(revision, { updateMetadata: false });
  expect(links(appended, 0).map(({ url }) => url)).toEqual([urls.existingTarget, urls.first, urls.second]);
  expect(links(appended, 0)[0]).toEqual(first[0]);
  expect(appended.getForm().getTextField('Retained ID').getText()).toBe('LINK-007');

  await scan.click();
  await expect(review.getByRole('checkbox')).toHaveCount(1);
  await expect(exact(review, 'checkbox', urls.unselected)).not.toBeChecked();
  const editor = exact(page, 'region', 'PDF editor');
  await exact(editor, 'button', 'Undo PDF edit').click();
  await expect(review).toHaveCount(0);
  await expect(history).toHaveCount(0);
  const undone = await save(page, t, proof.outputPath('printed-address-undo.pdf'));
  expect(undone.equals(Buffer.from(source))).toBe(true);
  await exact(editor, 'button', 'Redo PDF edit').click();
  await expect(history).toBeEnabled();
  await scan.click();
  await expect(review.getByRole('checkbox')).toHaveCount(1);
  await exact(review, 'checkbox', urls.unselected).check();
  await exact(review, 'button', 'Add selected links').click();
  await expect(review).toHaveCount(0);
  await expect(history).toHaveCount(0);

  const reopened = await context.newPage();
  try {
    const reopenedPanel = await openLinks(reopened, revision, 'en', baseToolCopy('en'), t);
    const reopenedHistory = exact(reopenedPanel, 'button', 'Download with previous revisions');
    await expect(reopenedHistory).toHaveCount(0);
    await exact(reopenedPanel, 'button', 'Find web addresses').click();
    const queue = exact(reopenedPanel, 'group', 'Web addresses on this page');
    await expect(queue.getByRole('checkbox')).toHaveCount(1);
    await exact(queue, 'checkbox', urls.unselected).check();
    await exact(queue, 'button', 'Add selected links').click();
    const twice = await downloadFrom(reopened, reopenedHistory, proof.outputPath('printed-address-second-revision.pdf'));
    expect(twice.subarray(0, revision.byteLength)).toEqual(revision);
    const output = await PDFDocument.load(twice, { updateMetadata: false });
    expect(links(output, 0).map(({ url }) => url)).toEqual([urls.existingTarget, urls.first, urls.second, urls.unselected]);
  } finally { await reopened.close(); }
  expect(network).toEqual([]);
});

test('keeps the localized review on its physical page and writes the cropped rotated link on a 1920 px Arabic desktop', async ({ page, context, baseURL }, proof) => {
  test.setTimeout(70_000);
  const copy = JSON.parse(await readFile(new URL('../../src/app/locales/ar.json', import.meta.url)));
  const t = (label) => copy.messages[label] ?? label;
  const bytes = await printedWebLinksFixture();
  const network = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/u.test(url.protocol) && (url.origin !== new URL(baseURL).origin || request.method() !== 'GET')) network.push(url.href);
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  const panel = await openLinks(page, bytes, 'ar', copy, t);
  const scan = exact(panel, 'button', t('Find web addresses'));
  const review = exact(panel, 'group', t('Web addresses on this page'));
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(panel).toHaveAttribute('dir', 'rtl');
  await expect(scan).toHaveText('البحث عن عناوين الويب');
  await scan.click();
  await expect(review.getByRole('checkbox')).toHaveCount(3);
  await exact(review, 'checkbox', urls.first).check();
  const pages = page.locator('.edit-page-card');
  await pages.nth(1).click();
  await expect(pages.nth(1)).toHaveAttribute('aria-current', 'page');
  await expect(review).toHaveCount(0);
  await scan.click();
  await expect(review.getByRole('checkbox')).toHaveCount(1);
  await expect(exact(review, 'checkbox', urls.rotated)).not.toBeChecked();
  await exact(review, 'button', t('Show address on page') + ' ' + urls.rotated).click();
  await expect(page.locator('.edit-link-source-outline')).toBeVisible();
  await exact(review, 'checkbox', urls.rotated).check();
  const add = exact(review, 'button', t('Add selected links'));
  await expect(add).toHaveText('إضافة الروابط المحددة');
  const layout = await panel.evaluate((element) => ({
    width: element.clientWidth, overflow: element.scrollWidth - element.clientWidth,
    pageOverflow: document.documentElement.scrollWidth - innerWidth,
    urlDirection: getComputedStyle(element.querySelector('label span[dir=ltr]')).direction,
  }));
  expect(layout.width).toBeGreaterThan(300);
  expect(layout.overflow).toBeLessThanOrEqual(1);
  expect(layout.pageOverflow).toBeLessThanOrEqual(1);
  expect(layout.urlDirection).toBe('ltr');
  await page.screenshot({ path: proof.outputPath('printed-address-review-ar.png'), animations: 'disabled' });
  await add.click();
  await expect(review).toHaveCount(0);
  await expect(scan).toBeFocused();
  const output = await save(page, t, proof.outputPath('printed-address-rotated.pdf'));
  const pdf = await PDFDocument.load(output, { updateMetadata: false });
  expect(links(pdf, 0).map(({ url }) => url)).toEqual([urls.existingTarget]);
  expect(links(pdf, 1).map(({ url }) => url)).toEqual([urls.rotated]);
  expect(pdf.getPage(1).getRotation().angle).toBe(90);
  expect(pdf.getForm().getTextField('Retained ID').getText()).toBe('LINK-007');
  const history = exact(panel, 'button', t('Download with previous revisions'));
  const revision = await downloadFrom(page, history, proof.outputPath('printed-address-rotated-revision.pdf'));
  expect(revision.subarray(0, bytes.byteLength)).toEqual(Buffer.from(bytes));
  const appended = await PDFDocument.load(revision, { updateMetadata: false });
  expect(links(appended, 0).map(({ url }) => url)).toEqual([urls.existingTarget]);
  expect(links(appended, 1).map(({ url }) => url)).toEqual([urls.rotated]);
  expect(appended.getPage(1).getRotation().angle).toBe(90);
  expect(network).toEqual([]);
});
