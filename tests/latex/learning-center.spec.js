import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openProjectArchive } from '../../src/latex/archive.js';
import { lessonSlugs } from '../../src/latex/lesson-slugs.js';
import { openWorkbenchMenu } from './start-project.mjs';

const examples = {
  'first-document': ['Swifts over the old mill', 'We counted eight swifts at dusk.'],
  equations: ['The ride home', '16 km/h.', 'Equation (1)'],
  'figures-tables': ['A short walk through the garden', 'Table 1:', 'Figure 1:'],
  references: ['Two patterns, one correlation', 'statistics [1].', 'References [1] Justin Matejka'],
  troubleshooting: ['A water audit', '20% less', 'Section 1 uses'],
  templates: ['Timing a pendulum', '9.9 10.2 9.9', '1.00 s.'],
  'ai-review': ['Where did the bikes go?', '24 of its 30 spaces', '18 of its 30 spaces'],
};

const normalize = value => value.normalize('NFKC').replace(/\s+/gu, '');

test.describe('localized reading guides', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 320, height: 720 } });
  test('offers each example and its translated exercise without JavaScript', async ({ page }) => {
    await page.goto('/learn/latex/');
    for (const lang of ['zh-Hans', 'ja', 'es']) {
      const guide = page.locator('details[lang="' + lang + '"]');
      await guide.locator('summary').click();
      await expect(guide.getByRole('link')).toHaveCount(7);
      await guide.locator('a[href="references/"]').click();
      await guide.locator('summary').click();
      await expect(guide.locator('ol')).toContainText('~\\cite{anscombe1973}');
      await expect(page.locator('a.primary')).toHaveAttribute('href', '../../../latex/?lesson=references');
      expect(await page.locator('body').evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(320);
      await page.goto('/learn/latex/');
    }
  });
});

async function pdfText(bytes, expectChart = false) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const pdf = await task.promise;
    expect(pdf.numPages).toBe(1);
    const page = await pdf.getPage(1);
    if (expectChart) expect((await page.getOperatorList()).fnArray).toContain(OPS.paintImageXObject);
    const content = await page.getTextContent();
    return normalize(content.items.map(item => item.str).join(''));
  } finally {
    await task.destroy();
  }
}

async function downloadPdf(editor, expectChart = false) {
  const [file] = await Promise.all([
    editor.waitForEvent('download'),
    editor.locator('.latex-preview-download').click(),
  ]);
  return pdfText(await readFile(await file.path()), expectChart);
}

for (const slug of lessonSlugs) {
  test(`opens and compiles the ${slug} lesson and reproduces its example PDF`, async ({ page, context, request }) => {
    test.setTimeout(150_000);
    const route = `/learn/latex/${slug}/`;
    const [title, ...checks] = examples[slug];
    await page.goto('/learn/latex/');
    await page.locator(`.syllabus a[href="${slug}/"]`).click();
    await expect(page).toHaveURL(route);
    const [zip] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download ZIP', exact: true }).click(),
    ]);
    const project = await openProjectArchive(new File([await readFile(await zip.path())], zip.suggestedFilename()));
    expect(project.main).toBe('main.tex');
    expect(project.files[project.main]).toBe(await readFile(new URL('../../learn/' + slug + '/main.tex', import.meta.url), 'utf8'));

    const link = page.getByRole('link', { name: 'Open in editor', exact: true });
    await expect(link).toHaveJSProperty('href', new URL('/latex/?lesson=' + slug, page.url()).href);
    const [editor] = await Promise.all([context.waitForEvent('page'), link.click()]);

    const source = editor.locator('.latex-source .cm-content');
    await expect(source).toHaveAttribute('aria-label', 'main.tex');
    await expect(source).toContainText(title);
    const status = editor.locator('.latex-preview-footer [role=status]');
    await expect(status).toHaveText(/Compiled ·|Compile failed/u, { timeout: 85_000 });
    expect(await status.innerText(), (await editor.locator('.latex-issues').allInnerTexts()).join('\n')).toMatch(/Compiled ·/u);
    const layer = editor.locator('.latex-paper[data-page="1"] .textLayer');
    await expect(layer).toContainText(title);

    // Compare actual exported text to the separately typeset reference, ignoring PDF metadata and spacing.
    const viewPdf = page.getByRole('link', { name: 'View PDF', exact: true });
    const example = await request.get(await viewPdf.evaluate(a => a.href));
    expect(example.status()).toBe(200);
    const expectChart = slug === 'figures-tables';
    const exported = await downloadPdf(editor, expectChart);
    expect(exported).toBe(await pdfText(await example.body(), expectChart));
    expect(exported).not.toMatch(/\?\?|\[\?\]/u);
    for (const text of checks) expect(exported).toContain(normalize(text));

    if (slug === 'first-document') {
      const [sentence] = checks;
      const revised = 'We counted eight swifts at sunset.';
      await layer.locator('span:not(.markedContent)').filter({ hasText: sentence }).click();
      const edit = editor.locator('.latex-inline-edit textarea');
      await expect(edit).toHaveValue(sentence);
      await edit.fill(revised);
      await editor.getByRole('button', { name: 'Apply and recompile', exact: true }).click();
      await expect(source).toContainText(revised);
      await expect(layer).toContainText(revised, { timeout: 45_000 });
      expect(await downloadPdf(editor)).toContain(normalize(revised));
    }
    if (slug === 'references') {
      await source.locator('.cm-line').filter({ hasText: 'four small data sets.' }).click();
      await source.press('End');
      await source.press('ArrowLeft');
      const menu = await openWorkbenchMenu(editor, 'insert');
      await menu.getByRole('button', { name: 'Insert reference' }).click();
      const picker = editor.getByRole('dialog', { name: 'Insert reference' });
      await picker.getByRole('button', { name: 'Citations' }).click();
      await picker.getByRole('searchbox').fill('anscombe1973');
      const entry = picker.getByRole('listitem').filter({ hasText: 'Graphs in Statistical Analysis' });
      await entry.getByRole('checkbox').check();
      await picker.getByRole('button', { name: 'Insert and compile' }).click();
      await expect(source).toContainText('sets~\\cite{anscombe1973}.');
      await expect(layer).toContainText('statistics [2]', { timeout: 45_000 });
      await expect(layer).toContainText('[1] F. J. Anscombe.');
    }
  });
}
