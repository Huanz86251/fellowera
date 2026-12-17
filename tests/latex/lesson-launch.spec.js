import { expect, test } from '@playwright/test';
import { TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';

const lesson = '/latex/?lesson=first-document';
const archive = '**/learn/latex/first-document/project.zip';
const drafts = page => page.evaluate(() => JSON.parse(localStorage.getItem('strata.latex.projects.v1') || '[]'));
const saved = page => expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');

// The launcher's tests must also run against workbench-only builds, without the public lessons.
async function example() {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await writer.add('main.tex', new TextReader(String.raw`\documentclass{article}
\begin{document}
An example for the classroom.
\end{document}
`));
  return { contentType: 'application/zip', body: Buffer.from(await writer.close()) };
}

test('a lesson uses a fresh local draft and refresh keeps edits without importing again', async ({ page }) => {
  const zip = await example();
  let downloads = 0;
  await page.route(archive, route => { downloads++; return route.fulfill(zip); });
  await page.addInitScript(() => localStorage.setItem('strata.latex.editor-tour.v1', 'complete'));
  await page.goto('/latex/?lang=en');
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project' });
  await gallery.getByLabel('Project name (optional)').fill('Research notes');
  await gallery.getByRole('button', { name: 'Create project' }).click();
  const editor = page.locator('.cm-content');
  await editor.press('Control+Home');
  await page.keyboard.insertText('% My manuscript\n');
  await expect(editor).toContainText('My manuscript');
  await saved(page);
  const [existing] = await drafts(page);

  await page.goto(lesson + '&lang=en');
  await expect(editor).toContainText('An example for the classroom.');
  await expect(page).toHaveURL(/\/latex\/\?lang=en$/);
  await editor.press('Control+Home');
  await page.keyboard.insertText('% My exercise\n');
  await expect(editor).toContainText('My exercise');
  await saved(page);
  const [copy, previous] = await drafts(page);
  expect(previous).toEqual(existing);
  expect(copy.id).not.toBe(existing.id);

  await page.reload();
  await expect(editor).toContainText('My exercise');
  expect(downloads).toBe(1);
  expect(await drafts(page)).toEqual([copy, existing]);

  await page.goto(lesson);
  await expect(editor).toContainText('An example for the classroom.');
  await expect(editor).not.toContainText('My exercise');
  await saved(page);
  const [fresh, ...other] = await drafts(page);
  expect(other).toEqual([copy, existing]);
  expect(fresh.title).not.toBe(copy.title);
  await page.getByRole('button', { name: 'Open project list' }).click();
  await page.getByRole('button', { name: 'Research notes', exact: true }).click();
  await expect(editor).toContainText('My manuscript');
});

test('a missing lesson can be retried without leaving an empty draft', async ({ page }) => {
  const zip = await example();
  await page.route(archive, route => route.fulfill(zip));
  await page.route(archive, route => route.fulfill({ status: 404 }), { times: 1 });
  await page.goto(lesson);
  await expect(page.getByRole('alert')).toContainText('Could not open the local project.');
  await expect(page.getByRole('link', { name: 'Back to the lesson' })).toHaveAttribute('href', '/learn/latex/first-document/');
  expect(await drafts(page)).toEqual([]);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('An example for the classroom.');
  await saved(page);
  expect(await drafts(page)).toHaveLength(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('unknown, ambiguous and conflicting lesson requests leave normal startup in control', async ({ page }) => {
  const downloads = [];
  await page.route('**/project.zip', route => { downloads.push(route.request().url()); return route.abort(); });
  for (const address of ['/latex/?lesson=unknown', lesson + '&lesson=equations', lesson + '&view=templates']) {
    await page.goto(address);
    await expect(page.getByRole('dialog', { name: 'New LaTeX project' })).toBeVisible();
    expect(await drafts(page)).toEqual([]);
  }
  expect(downloads).toEqual([]);
});

test('cancelling a pending download cannot create a draft later', async ({ page }) => {
  const pending = new Promise(resolve => page.route(archive, resolve));
  await page.goto(lesson, { waitUntil: 'domcontentloaded' });
  const route = await pending;
  const aborted = page.waitForEvent('requestfailed', request => request === route.request());
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await aborted;
  await route.fulfill(await example());
  await expect(page.getByRole('button', { name: 'New project', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await drafts(page)).toEqual([]);
});
