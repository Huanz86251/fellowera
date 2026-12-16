import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { boxItem, diagramDefaults } from '../../src/diagram/model.js';
import { projectPages } from '../../src/diagram/pages.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const canvas = (page) => page.locator('.diagram-canvas');
const input = (page) => page.getByRole('textbox', { name: 'Label text', exact: true });

async function open(page, objects) {
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: 'Inline text review', objects,
    settings: { hintDismissed: true, view: { x: 0, y: 0, width: 680, height: 440 } } }], new Map());
  await page.goto('./?lang=en&tool=diagram');
  await page.getByLabel('Choose a local file', { exact: true }).setInputFiles({ name: 'Inline text review.strata-diagram',
    mimeType: 'application/zip', buffer: Buffer.from(await fixture.arrayBuffer()) });
  await expect(canvas(page)).toBeVisible();
}

async function downloadFrom(page, action) {
  const [file] = await Promise.all([page.waitForEvent('download'), action()]);
  return file;
}

async function readEditableObjects(file) {
  const bytes = await readFile(await file.path());
  const { entries: [entry] } = await openDrawingFile(new File([bytes], file.suggestedFilename()));
  return projectPages(entry)[0].objects;
}

for (const [language, locale, changedLabel, direction] of [
  ['en', 'en-GB', 'Harbour inspection cleared', 'ltr'],
  ['ja', 'ja-JP', '北港の点検完了', 'ltr'],
  ['ar', 'ar', 'اكتمل فحص الميناء', 'rtl'],
]) {
  test.describe(locale, () => {
    test.use({ locale });

    test(`finds a complete pasted label and reopens the edited drawing in ${locale}`, async ({ page, browserName }, evidence) => {
      test.skip(browserName !== 'chromium', 'Uses the Chromium clipboard to exercise a user paste.');
      const messages = language === 'en' ? {} : JSON.parse(await readFile(
        new URL(`../../src/app/locales/${language}.json`, import.meta.url), 'utf8',
      )).messages;
      const label = (name) => messages[name] ?? name;
      const prefix = '港湾の測定地点 / Harbour sampling station — '.repeat(6);
      const first = prefix + 'LEDGER-001';
      const second = prefix + 'LEDGER-002';
      const shapes = [first, second].map((text, index) => boxItem(index + 1, 'shape', 'rectangle',
        { x: 65 + index * 310, y: 130, width: 240, height: 95 }, diagramDefaults, text));
      const original = await packDrawingFile('project', [{ kind: 'project', name: 'Harbour measurement plan', objects: shapes,
        settings: { hintDismissed: true, view: { x: 0, y: 0, width: 710, height: 440 } } }], new Map());

      async function openEditable(tab, bytes, name) {
        await tab.goto(`./?lang=${language}&tool=diagram`);
        await tab.getByLabel(label('Choose a local file'), { exact: true }).setInputFiles({
          name, mimeType: 'application/zip', buffer: Buffer.from(bytes),
        });
        await expect(canvas(tab)).toBeVisible();
      }

      await openEditable(page, await original.arrayBuffer(), 'Harbour plan.strata-diagram');
      expect(await page.evaluate(() => navigator.language)).toBe(locale);
      const save = button(page, label('Save editable file'));
      await expect(save).toBeInViewport();
      await canvas(page).focus();
      await page.keyboard.press('Control+f');
      const finder = page.getByRole('search', { name: label('Find in drawing') });
      const query = finder.getByRole('searchbox', { name: label('Find in drawing') });
      await expect(query).toBeFocused();
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
      await query.evaluate((element) => {
        element.addEventListener('paste', (event) => {
          element.dataset.testPaste = JSON.stringify({ trusted: event.isTrusted, text: event.clipboardData.getData('text/plain') });
        }, { once: true });
      });
      await page.evaluate((text) => navigator.clipboard.writeText(text), second);
      await query.press('Control+v');
      expect(JSON.parse(await query.getAttribute('data-test-paste'))).toEqual({ trusted: true, text: second });
      await expect(button(finder, label('Next match'))).toBeEnabled();
      await query.press('Enter');
      const highlight = canvas(page).locator('[data-find-item]');
      await expect(highlight).toHaveCount(1);
      if (process.env.STRATA_SAVE_EVIDENCE) {
        await writeFile(evidence.outputPath('find.json'), JSON.stringify({
          locale, direction, pastedLength: second.length, inputLength: (await query.inputValue()).length,
          selectedObject: await highlight.getAttribute('data-find-item'),
        }, null, 2));
      }
      await expect(query).toHaveValue(second);
      await expect(highlight).toHaveAttribute('data-find-item', '2');
      await query.press('Escape');
      await expect(finder).toHaveCount(0);
      await canvas(page).locator('[data-figure-id="2"]').dblclick();
      const editor = page.getByRole('textbox', { name: label('Label text'), exact: true });
      await expect(editor).toHaveValue(second);
      await expect(page.locator('.diagram-inline-text')).toHaveAttribute('dir', direction);
      await editor.fill(changedLabel);
      const file = await downloadFrom(page, () => save.click());
      expect(file.suggestedFilename()).toMatch(/\.strata-diagram$/u);
      const saved = await readEditableObjects(file);
      expect(saved.map(({ id, label: text }) => [id, text])).toEqual([[1, first], [2, changedLabel]]);
      const bytes = await readFile(await file.path());
      const reopened = await page.context().newPage();
      await openEditable(reopened, bytes, file.suggestedFilename());
      const reopenedShape = canvas(reopened).locator('[data-figure-id="2"]');
      await expect(reopenedShape.locator('text').first()).toBeVisible();
      if (process.env.STRATA_SAVE_EVIDENCE) {
        await file.saveAs(evidence.outputPath('download.strata-diagram'));
        await reopened.screenshot({ path: evidence.outputPath('desktop.png') });
      }
      await reopenedShape.dblclick();
      await expect(reopened.getByRole('textbox', { name: label('Label text'), exact: true })).toHaveValue(changedLabel);
    });
  });
}

test('edits a shape in place and preserves 2,000 characters in an editable download', async ({ page }) => {
  const shape = boxItem(1, 'shape', 'rectangle', { x: 140, y: 95, width: 200, height: 130 }, diagramDefaults, 'Original');
  await open(page, [shape]);
  const figure = canvas(page).locator('[data-figure-id="1"]');
  await figure.dblclick();
  const editor = input(page);
  await expect(editor).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await editor.fill('Canceled');
  await editor.press('Escape');
  await expect(figure.getByText('Original')).toBeVisible();
  await expect(canvas(page)).toBeFocused();

  await figure.dblclick();
  await editor.fill('Draft to format');
  await button(page, 'Text style').click();
  const dialog = page.getByRole('dialog', { name: 'Edit diagram label' });
  await expect(input(dialog)).toHaveValue('Draft to format');
  await button(dialog, 'Cancel').click();
  await expect(figure.getByText('Original')).toBeVisible();

  await figure.dblclick();
  const accepted = '文📝'.repeat(999) + '\nZ';
  const rejected = accepted + '!';
  await editor.fill(rejected);
  await expect(editor).toHaveValue(rejected);
  await expect(page.getByRole('alert').filter({ hasText: 'The label has 2,001 characters. Use up to 2,000.' })).toBeVisible();
  await expect(button(page, 'Apply label')).toBeDisabled();
  await editor.press('Enter');
  await expect(editor).toHaveValue(rejected);
  await editor.fill(accepted);
  await expect(page.getByText('2,000 / 2,000 characters', { exact: true })).toBeVisible();
  const file = await downloadFrom(page, () => button(page, 'Save editable file').click());
  const [saved] = await readEditableObjects(file);
  expect(saved).toMatchObject({ id: shape.id, x: shape.x, y: shape.y, width: shape.width, height: shape.height, label: accepted });
  await expect(editor).toHaveCount(0);
  await expect(button(page, 'Ask about selected drawing objects')).toHaveCount(0);
  await button(page, 'Undo drawing').click();
  await expect(figure.getByText('Original')).toBeVisible();
  await expect(button(page, 'Undo drawing')).toBeDisabled();
  await button(page, 'Redo drawing').click();
  await figure.dblclick();
  await expect(editor).toHaveValue(accepted);
});

test('keeps an overlong label open until the user can save it with Ctrl+S', async ({ page }) => {
  const shape = boxItem(1, 'shape', 'rectangle', { x: 140, y: 95, width: 200, height: 130 }, diagramDefaults, 'Dispatch');
  await open(page, [shape]);
  const figure = canvas(page).locator('[data-figure-id="1"]');
  const editor = input(page);
  const downloads = [];
  page.on('download', (file) => downloads.push(file));
  await figure.dblclick();
  const rejected = '文'.repeat(2001);
  await editor.fill(rejected);
  for (const name of ['Save editable file', 'Export', 'Close diagram']) {
    await button(page, name).click();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(rejected);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await editor.press('Control+s');
  await expect(editor).toHaveAttribute('aria-invalid', 'true');
  await expect(figure.getByText('Dispatch', { exact: true })).toBeVisible();
  const accepted = 'Freight sorted\nDépart 17:20';
  await editor.fill(accepted);
  const file = await downloadFrom(page, async () => {
    await page.keyboard.down('Control');
    await page.keyboard.down('s');
    await page.keyboard.down('s');
    await page.keyboard.up('s');
    await page.keyboard.up('Control');
  });
  expect((await readEditableObjects(file))[0].label).toBe(accepted);
  await expect(editor).toHaveCount(0);
  await expect(canvas(page)).toBeFocused();
  await expect(figure.getByText('Départ 17:20', { exact: true })).toBeVisible();
  expect(downloads).toEqual([file]);
});

test('keeps Enter and Escape in the inline input during IME composition', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Uses Chromium’s IME input protocol.');
  const shape = boxItem(1, 'shape', 'rectangle', { x: 140, y: 95, width: 200, height: 130 }, diagramDefaults, 'Receiving');
  await open(page, [shape]);
  const figure = canvas(page).locator('[data-figure-id="1"]');
  const editor = input(page);
  await figure.dblclick();
  await editor.fill('');
  const ime = await page.context().newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: '引', selectionStart: 1, selectionEnd: 1 });
  await expect(editor).toHaveValue('引');
  await editor.dispatchEvent('keydown', { key: 'Enter' });
  await editor.dispatchEvent('keydown', { key: 'Escape' });
  await expect(editor).toHaveValue('引');
  await expect(figure.getByText('Receiving', { exact: true })).toBeVisible();
  await ime.send('Input.insertText', { text: '引き継ぎ' });
  await expect(editor).toHaveValue('引き継ぎ');
  await editor.press('Enter');
  await expect(figure.getByText('引き継ぎ', { exact: true })).toBeVisible();
  await expect(editor).toHaveCount(0);
});

test('exports the first text draft and retains the next draft when returning to Projects', async ({ page }) => {
  await open(page, []);
  const editor = input(page);
  await button(page, 'Text').click();
  await canvas(page).click({ position: { x: 180, y: 150 } });
  await editor.fill('Kit staging\nSérie 003');
  await button(page, 'Export').click();
  const dialog = page.getByRole('dialog', { name: 'Export drawing', exact: true });
  await button(dialog, 'SVG').click();
  const figureFile = await downloadFrom(page, () => button(dialog, 'Download figure').click());
  const svg = await readFile(await figureFile.path(), 'utf8');
  expect(figureFile.suggestedFilename()).toMatch(/\.svg$/u);
  expect(svg).toContain('>Kit staging</text>');
  expect(svg).toContain('>Série 003</text>');
  const figure = canvas(page).locator('[data-figure-kind="text"]');
  await expect(figure).toHaveCount(1);
  await button(page, 'Undo drawing').click();
  await expect(figure).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await figure.dblclick();
  const parked = 'Validated for handover\nSérie 003';
  await editor.fill(parked);
  await button(page, 'Close diagram').click();
  await expect(page.getByRole('heading', { name: 'Local projects', exact: true })).toBeVisible();
  await page.locator('.diagram-project-open').filter({ hasText: 'Inline text review' }).click();
  await figure.dblclick();
  await expect(editor).toHaveValue(parked);
  await editor.press('Escape');
  const reopened = await downloadFrom(page, () => button(page, 'Save editable file').click());
  expect((await readEditableObjects(reopened)).map(({ label }) => label)).toEqual([parked]);
});

test('restores an unapplied label and its selection through repeated same-tab refreshes', async ({ page }) => {
  const shape = boxItem(1, 'shape', 'rectangle', { x: 140, y: 95, width: 200, height: 130 }, diagramDefaults, 'Original label');
  await open(page, [shape]);
  await expect(page).toHaveURL(/[?&]project=[0-9a-f]+/u);
  const figure = canvas(page).locator('[data-figure-id="1"]');
  const editor = input(page);
  const text = 'First draft line\n東京 to Paris 📝';
  await figure.dblclick();
  await editor.fill(text);
  await editor.press('Home');
  await editor.press('Shift+End');
  const range = [text.indexOf('\n') + 1, text.length];
  for (let reload = 0; reload < 2; reload++) {
    await page.reload();
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(text);
    expect(await editor.evaluate(({ selectionStart, selectionEnd }) => [selectionStart, selectionEnd])).toEqual(range);
    await expect(figure.getByText('Original label', { exact: true })).toBeVisible();
  }
  await editor.press('Escape');
  await page.reload();
  await expect(figure.getByText('Original label', { exact: true })).toBeVisible();
  await expect(editor).toHaveCount(0);
  const file = await downloadFrom(page, () => button(page, 'Save editable file').click());
  const [saved] = await readEditableObjects(file);
  expect(saved).toMatchObject({ id: shape.id, x: shape.x, y: shape.y, label: shape.label });
});

test('restores the first text draft and downloads one editable text box after applying it', async ({ page }) => {
  await open(page, []);
  await expect(page).toHaveURL(/[?&]project=[0-9a-f]+/u);
  const editor = input(page);
  const figures = canvas(page).locator('[data-figure-kind="text"]');
  const text = 'Handoff draft\nRéception 3';
  await button(page, 'Text').click();
  await canvas(page).click({ position: { x: 180, y: 150 } });
  await editor.fill(text);
  await page.reload();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(text);
  await expect(figures).toHaveCount(0);

  // Abort only the real local transaction that would first save the applied label.
  await page.evaluate((label) => {
    const put = IDBObjectStore.prototype.put;
    window.abortedLabelWrite = false;
    IDBObjectStore.prototype.put = function (value, ...options) {
      const request = put.call(this, value, ...options);
      if (this.name === 'drawings' && (value.pages ?? [value]).some((board) => board.objects?.some((item) => item.label === label))) {
        window.abortedLabelWrite = true;
        this.transaction.abort();
      }
      return request;
    };
  }, text);
  await button(page, 'Apply label').click();
  await expect(figures).toHaveCount(1);
  await expect(page.getByRole('alert').filter({ hasText: 'Local autosave is unavailable.' })).toBeVisible();
  expect(await page.evaluate(() => window.abortedLabelWrite)).toBe(true);
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  await expect(editor).toHaveValue(text);
  await expect(figures).toHaveCount(0);

  const file = await downloadFrom(page, () => button(page, 'Save editable file').click());
  expect((await readEditableObjects(file)).map(({ label }) => label)).toEqual([text]);
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect(figures).toHaveCount(1);
  await expect(editor).toHaveCount(0);
  const reopened = await downloadFrom(page, () => button(page, 'Save editable file').click());
  expect((await readEditableObjects(reopened)).map(({ label }) => label)).toEqual([text]);
});

test('creates a multiline text box only on commit', async ({ page }) => {
  await open(page, []);
  const figures = canvas(page).locator('[data-figure-kind="text"]');
  const editor = input(page);
  async function drawText() {
    await button(page, 'Text').click();
    await canvas(page).click({ position: { x: 180, y: 150 } });
    await expect(editor).toBeFocused();
  }
  await drawText();
  await editor.fill('Draft label');
  await editor.press('Escape');
  await expect(figures).toHaveCount(0);
  await expect(button(page, 'Undo drawing')).toBeDisabled();

  await drawText();
  await editor.fill('First line');
  await editor.press('Shift+Enter');
  await editor.press('S');
  await editor.press('e');
  await editor.press('c');
  await expect(editor).toHaveValue('First line\nSec');
  await editor.press('Enter');
  await expect(figures).toHaveCount(1);
  await button(page, 'Undo drawing').click();
  await expect(figures).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(figures).toHaveCount(1);
  await figures.dblclick();
  await expect(editor).toHaveValue('First line\nSec');
});
