import { test, expect } from '@playwright/test';
import { openWithExample, sourceToolbarAction } from './start-project.mjs';

async function dictionary(page, code) {
  await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
  const dialog = page.getByRole('dialog', { name: 'Editor settings', exact: true });
  await dialog.getByLabel('Dictionary', { exact: true }).selectOption(code);
  await dialog.getByLabel('Check spelling while typing', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
}

test('names the local spelling download on a slow connection and clears it after setup', async ({ page, context, baseURL }) => {
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const gate = Promise.withResolvers();
  const url = '**/spelling/en-us-4.0.0/index.dic';
  // The production service worker may issue the dictionary fetch on behalf of the page.
  await context.route(url, async route => { await gate.promise; await route.continue().catch(() => {}); });
  const activity = page.locator('.asset-activity');
  try {
    await dictionary(page, 'en-US');
    await expect(activity).toContainText('Dictionary · en-US');
    await expect(activity).toContainText('index.dic');
    await expect(activity.locator('.download-bytes')).toContainText('3 KB / 555 KB');
    await expect(activity).toContainText('Waiting for more data…');
    // The former 12-second scan timeout must not interrupt a slow download.
    await expect(activity).toContainText(/Elapsed (1[3-9]|[2-5]\d) sec/);
  } finally {
    gate.resolve();
    await context.unroute(url);
  }
  await expect(activity).toHaveCount(0);
  await expect(page.locator('.latex-source-spelling-status')).toContainText(/spelling issue/i);
});

test('checks only the selected dictionary in mixed LaTeX, with no remote spell service', async ({ page, context, baseURL }, info) => {
  test.setTimeout(120_000);
  const files = new Set();
  const external = [];
  context.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL).origin) external.push(url.origin);
    if (url.pathname.includes('/runtime/spelling/')) files.add(url.pathname.split('/spelling/')[1]);
  });
  await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
  const editor = page.locator('.cm-content');
  await editor.press('ControlOrMeta+a');
  await page.keyboard.insertText(String.raw`\documentclass{article}
\begin{document}
\selectlanguage{english} We recieve the signal. \textamerican{color} \textbritish{colour}
\selectlanguage{french} Une maison. Bonjor français l’école.
\selectlanguage{dutch} Nederland Nederlnd.
\selectlanguage{polish} książka przyjaclel.
\selectlanguage{brazilian} coração portugus.
\selectlanguage{ngerman} Universität Forschng.
\selectlanguage{spanish} también investigacón.
\selectlanguage{italian} libro italliano.
\selectlanguage{portuguese} investigação universidde.
\selectlanguage{russian} результаты книгга $ошибкка$ \cite{источник}.
\label{skipme}
\end{document}`);
  expect([...files]).toEqual([]);
  const marks = editor.locator('.cm-latex-spelling');
  const expected = [];
  for (const [language, folder, typo, correction] of [
    ['en-US', 'en-us-4.0.0', 'recieve'], ['en-GB', 'en-gb-3.0.0', 'recieve'], ['fr', 'fr-3.0.0', 'Bonjor', 'Bonjour'],
    ['nl', 'nl-2.0.0', 'Nederlnd'], ['pl', 'pl-2.0.0', 'przyjaclel'], ['pt-BR', 'pt-br-4.0.0', 'portugus'],
    ['de', 'de-3.0.0', 'Forschng', 'Forschung'], ['es', 'es-4.0.0', 'investigacón', 'investigación'],
    ['it', 'it-2.0.0', 'italliano', 'italiano'], ['pt-PT', 'pt-pt-2.0.0', 'universidde', 'universidade'],
    ['ru', 'ru-3.0.0', 'книгга', 'книга'],
  ]) {
    await dictionary(page, language);
    await expect(marks).toHaveText([typo], { timeout: 20_000 });
    expected.push(folder + '/index.aff', folder + '/index.dic');
    await expect.poll(() => [...files].filter((item) => /index\.(aff|dic)$/.test(item)).sort()).toEqual(expected.sort());
    if (language === 'en-US') expect(files.size).toBe(2);
    if (correction) {
      await marks.click({ button: 'right' });
      const suggestions = page.locator('.latex-source').getByRole('button', { name: correction, exact: true });
      await expect(suggestions).toBeVisible();
      await page.locator('.latex-source').screenshot({ path: info.outputPath(language + '.png') });
      await suggestions.click();
      await expect(editor).toContainText(correction);
      await expect(marks).toHaveCount(0);
    }
  }
  await expect(editor).toContainText(String.raw`книга $ошибкка$ \cite{источник}`);
  await editor.press('ControlOrMeta+z');
  await expect(marks).toHaveText(['книгга']);
  expect(external).toEqual([]);
});

for (const [locale, folder, flagged, alternate, other] of [
  ['en-GB', 'en-gb-3.0.0', 'color', 'en-US', 'colour'],
  ['en-US', 'en-us-4.0.0', 'colour', 'en-GB', 'color'],
]) {
  test.describe('First spelling check in ' + locale, () => {
    test.use({ locale });
    test('starts with the browser dialect, then honours the author across reloads', async ({ page, context, baseURL }) => {
      const files = new Set();
      context.on('request', (request) => {
        const match = new URL(request.url()).pathname.match(/\/runtime\/spelling\/(.+)$/);
        if (match) files.add(match[1]);
      });
      await openWithExample(page, new URL('latex/?lang=en', baseURL).href);
      const editor = page.locator('.cm-content');
      await editor.press('ControlOrMeta+a');
      await page.keyboard.insertText('\\documentclass{article}\n\\begin{document}\nThe colour and the color.\n\\end{document}');
      await (await sourceToolbarAction(page, 'edit', 'Editor settings')).click();
      const settings = page.getByRole('dialog', { name: 'Editor settings', exact: true });
      const selected = settings.getByLabel('Dictionary', { exact: true });
      const check = settings.getByLabel('Check spelling while typing', { exact: true });
      await expect(selected).toHaveValue(locale);
      await expect(check).not.toBeChecked();
      expect([...files]).toEqual([]);
      await check.check();
      await settings.getByRole('button', { name: 'Done', exact: true }).click();
      const marks = editor.locator('.cm-latex-spelling');
      await expect(marks).toHaveText([flagged]);
      expect([...files].sort()).toEqual([folder + '/index.aff', folder + '/index.dic']);

      await dictionary(page, alternate);
      await expect(marks).toHaveText([other]);
      await page.reload();
      await expect(marks).toHaveText([other]);
      await (await sourceToolbarAction(page, 'review', 'Check manuscript')).click();
      const dialog = page.getByRole('dialog', { name: 'Check manuscript', exact: true });
      await dialog.getByRole('button', { name: 'Spelling', exact: true }).click();
      await expect(dialog.getByLabel('Dictionary', { exact: true })).toHaveValue(alternate);
    });
  });
}
