import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { PDFDocument, PDFName } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { toolHref } from '../../src/app/web-locales.js';
import { mixedReviewHandoffPdf } from '../pdf-review-copy-fixture.mjs';

const route = 'flatten-pdf-annotations';
const key = PDFName.of;
const button = (scope, label) => scope.getByRole('button', { name: label, exact: true });
const parse = (bytes) => PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });

async function save(page, trigger, filename) {
  const pending = page.waitForEvent('download');
  await trigger.click();
  const result = await pending;
  expect(await result.failure()).toBeNull();
  if (filename) await result.saveAs(filename);
  return readFile(await result.path());
}

for (const locale of ['ar', 'hi', 'ta']) {
  test(`retains affected discussions in the ${locale} annotation guide at 320 pixels`, async ({ browser, baseURL }, proof) => {
    test.setTimeout(90_000);
    const page = await browser.newPage({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true });
    const { messages, tools } = JSON.parse(await readFile(new URL(`../../src/app/locales/${locale}.json`, import.meta.url), 'utf8'));
    const t = (label, values = {}) => (messages[label] ?? label).replace(/\{([a-z]+)\}/gu, (token, name) => values[name] ?? token);
    const number = new Intl.NumberFormat(locale).format;
    const outside = [];
    const origin = new URL(baseURL).origin;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/u.test(url.protocol) && (url.origin !== origin || request.method() !== 'GET')) outside.push(url.href);
    });
    try {
      const original = await mixedReviewHandoffPdf();
      await writeFile(proof.outputPath(`${locale}-original.pdf`), original);
      await page.goto(toolHref(route, locale));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(tools[route][0]);
      await page.getByLabel(t('Choose PDF'), { exact: true }).setInputFiles({
        name: 'Mixed review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(original),
      });
      const dialog = page.getByRole('dialog', { name: t('Create review copy'), exact: true });
      await expect(dialog).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      const highlight = dialog.getByRole('checkbox', { name: 'Mixed discussion highlight', exact: true });
      const stamp = dialog.getByRole('checkbox', { name: 'Handwritten signature', exact: true });
      const pencil = dialog.getByRole('checkbox', { name: 'Pencil line', exact: true });
      const all = dialog.getByRole('checkbox', { name: t('Include all readable discussions'), exact: true });
      const prepare = button(dialog, t('Prepare review copy'));
      const continueCopy = button(dialog, t('Keep affected discussions interactive and continue'));
      const download = button(dialog, t('Download review copy'));
      const issue = dialog.getByRole('alert');
      await expect(highlight).toBeChecked();
      await stamp.uncheck();
      await pencil.uncheck();
      await prepare.tap();
      await expect(issue).toContainText(t('There are no other selected items to prepare. Choose other marks to continue.'));
      await expect(continueCopy).toHaveCount(0);
      await expect(download).toHaveCount(0);
      await expect(highlight).toBeChecked();

      await stamp.check();
      await all.check();
      await expect(issue).toHaveCount(0);
      await prepare.tap();
      await expect(issue).toContainText(t('Some discussions use text that cannot be drawn in the summary.'));
      await expect(issue).toContainText('Mixed discussion highlight');
      await expect(issue).toContainText(t('Affected marks ({marks}) · Affected discussions ({threads})', { marks: number(1), threads: number(2) }));
      await expect(issue).toBeFocused();
      await expect(highlight).toBeChecked();
      await expect(stamp).toBeChecked();
      await expect(download).toHaveCount(0);
      expect((await continueCopy.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: proof.outputPath(`${locale}-review-recovery-320.png`) });
      await continueCopy.tap();

      await expect(dialog.getByText(t('Fixed marks ({fixed}) · Summary pages ({pages})', { fixed: number(1), pages: number(1) }))).toBeVisible();
      await expect(dialog.getByText(t('Discussions in the linked summary ({count})', { count: number(1) }))).toBeVisible();
      await expect(dialog.getByText(t('Affected marks and discussions remain interactive in the copy.'))).toBeVisible();
      await expect(download).toBeEnabled();
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await button(dialog, t('View review summary')).tap();
      await expect(dialog.getByRole('img', { name: t('Review summary page {page}', { page: number(1) }), exact: true })).toBeVisible();
      const output = await save(page, download, proof.outputPath(`${locale}-review.pdf`));
      const [source, recovered] = await Promise.all([parse(original), parse(output)]);
      expect(recovered.getPageCount()).toBe(4);
      for (const index of [0, 1]) {
        const before = source.getPage(index).node.Annots().asArray();
        const after = recovered.getPage(index).node.Annots().asArray();
        expect(after.map(String)).toEqual(before.map(String));
        expect(after.map((ref) => String(recovered.context.lookup(ref)))).toEqual(before.map((ref) => String(source.context.lookup(ref))));
      }
      expect(recovered.getPage(2).getCropBox()).toEqual(source.getPage(2).getCropBox());
      expect(recovered.getPage(2).getRotation().angle).toBe(90);
      expect(recovered.getPage(2).node.Annots().asArray().map((ref) => recovered.context.lookup(ref).get(key('Subtype')))).not.toContain(key('Stamp'));
      expect(recovered.getForm().getFields()).toHaveLength(8);
      expect(recovered.getForm().getTextField('Applicant').getText()).toBe('Initial draft');
      const report = getDocument({ data: new Uint8Array(output), verbosity: 0 });
      try {
        const pdf = await report.promise;
        const summary = await pdf.getPage(4);
        expect((await summary.getTextContent()).items.map(({ str }) => str).join(' ')).toMatch(/Approved stamp\..*核对完成/u);
        const [{ dest }] = (await summary.getAnnotations()).filter(({ dest }) => dest);
        expect(await pdf.getPageIndex(dest[0])).toBe(2);
      } finally { await report.destroy(); }
      await all.uncheck();
      await expect(download).toHaveCount(0);
      await button(dialog, t('Close')).tap();
      expect(await save(page, button(page, t('Download this PDF')))).toEqual(Buffer.from(original));
      expect(outside).toEqual([]);
    } finally { await page.close(); }
  });
}

test('leaves a certified original downloadable from the annotation guide', async ({ page }) => {
  const bytes = await readFile(new URL('../fixtures/pdf-certificate-signatures/certified-no-changes.pdf', import.meta.url));
  await page.goto(toolHref(route, 'en'));
  await page.getByLabel('Choose PDF', { exact: true }).setInputFiles({
    name: 'Certified review.pdf', mimeType: 'application/pdf', buffer: bytes,
  });
  await expect(page.getByText('The certifying signer did not allow changes').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'Create review copy', exact: true })).toHaveCount(0);
  expect(await save(page, button(page, 'Download this PDF'))).toEqual(bytes);
});
