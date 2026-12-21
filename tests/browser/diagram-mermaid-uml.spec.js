import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openDrawingFile } from '../../src/diagram/project-file.js';

test.use({ serviceWorkers: 'block' });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function editableObjects(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Save editable file').click()]);
  const native = await openDrawingFile(new File([await readFile(await download.path())], download.suggestedFilename()));
  const entry = native.entries[0];
  return entry.pages?.[0]?.objects ?? entry.objects;
}

test('imports a Mermaid class file and pasted states as editable native objects', async ({ page }) => {
  await page.goto('./?lang=en');
  await button(page, 'Diagram Studio').click();
  await button(page, 'New drawing').click();
  const canvas = page.locator('.diagram-canvas');
  await expect(canvas).toBeVisible();
  await button(page, 'Dismiss gesture hint').click();
  const classSource = 'classDiagram\nRecord <|-- Invoice : extends\nclass Invoice {\n  +total() decimal\n}';
  const transfer = await page.evaluateHandle((source) => {
    const data = new DataTransfer();
    data.items.add(new File([source], 'Billing.mmd', { type: 'text/plain' }));
    return data;
  }, classSource);
  await canvas.dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();

  const dialog = page.getByRole('dialog', { name: 'Build from text' });
  await expect(dialog.getByText('Billing.mmd')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Mermaid source' })).toHaveValue(classSource);
  await button(dialog, 'Review and preview').click();
  await expect(dialog.getByRole('img', { name: 'Mermaid class diagram' })).toHaveAttribute('src', /^blob:/);
  await button(dialog, 'Insert drawing').click();
  const classObjects = await editableObjects(page);
  const member = classObjects.find(({ label }) => label === '+total() decimal');
  const invoice = classObjects.find(({ label }) => label === 'Invoice');
  const inheritance = classObjects.find(({ label }) => label === 'extends');
  expect(invoice.groupFrame).toBe(true);
  expect(invoice.groupIds).toHaveLength(1);
  expect(member.groupIds).toEqual(invoice.groupIds);
  expect(inheritance.startMarker).toBe('hollow');
  expect(inheritance.to.port.id).toBe(invoice.id);

  await button(page, 'Build from text').click();
  const input = dialog.getByRole('textbox');
  await input.fill('~~~mermaid\npie\n Invalid ("|\n~~~');
  await button(dialog, 'Review and preview').click();
  await expect(dialog.getByRole('alert')).toHaveText(/Line 2 · .*Mermaid pie diagrams/);
  await expect(input).toBeFocused();
  await input.fill('stateDiagram-v2\n[*] --> Queued\nQueued --> Checked : verify\nChecked --> [*]');
  await button(dialog, 'Review and preview').click();
  await expect(dialog.getByRole('img', { name: 'Mermaid state diagram' })).toBeVisible();
  await button(dialog, 'Insert drawing').click();
  const objects = await editableObjects(page);
  const verify = objects.find(({ label }) => label === 'verify');
  expect(verify.from.port.id).toBe(objects.find(({ label }) => label === 'Queued').id);
  expect(verify.to.port.id).toBe(objects.find(({ label }) => label === 'Checked').id);
  expect(objects.filter(({ shape }) => shape === 'ellipse' || shape === 'double-circle')).toHaveLength(2);
});

test('shows elapsed D2 layout wait and opens the local file after the worker is released', async ({ page }) => {
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  await page.route(/\/d2\.worker(?:[.-][^/?]*)?(?:[?]|$)/, async (route) => {
    await hold;
    await route.continue();
  });
  await page.goto('./?lang=en');
  const source = 'start -> check\ncheck -> deliver';
  try {
    await page.getByLabel('Choose a local file').setInputFiles({ name: 'Small.d2', mimeType: 'text/plain', buffer: Buffer.from(source) });
    const dialog = page.getByRole('dialog', { name: 'Open D2 drawing' });
    const layout = 'D2 · Loading…';
    await expect(dialog.getByText(layout, { exact: true })).toBeVisible();
    const progress = dialog.getByRole('progressbar', { name: layout });
    await expect(progress).toHaveAttribute('aria-valuetext', /^Elapsed /);
    await expect(dialog.getByText(/Estimating remaining time|Time remaining unavailable/)).toHaveCount(0);
    release();
    await expect(dialog.getByRole('img', { name: 'Page preview · Small' })).toBeVisible({ timeout: 20_000 });
    await button(dialog, 'Open as new drawing').click();
    const objects = await editableObjects(page);
    expect(objects.filter(({ kind }) => kind === 'shape').map(({ label }) => label).sort()).toEqual(['check', 'deliver', 'start']);
    expect(objects.filter(({ kind }) => kind === 'edge')).toHaveLength(2);
  } finally {
    release();
  }
});

test('opens and saves a visible D2 page under deeply nested folders', async ({ page }, proof) => {
  const folders = Array.from({ length: 48 }, (_, index) => 'layers: { section-' + (index + 1) + ': {\n').join('');
  const source = 'overview: Survey overview\n' + folders + 'handoff: Final handoff checklist\n' + '}\n}\n'.repeat(48);
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({
    name: 'Survey records.d2', mimeType: 'text/plain', buffer: Buffer.from(source),
  });
  const dialog = page.getByRole('dialog', { name: 'Open D2 drawing', exact: true });
  const choices = dialog.getByRole('combobox', { name: 'Preview page', exact: true });
  await expect(choices.locator('option')).toHaveCount(2, { timeout: 20_000 });
  await choices.selectOption({ index: 1 });
  await button(dialog, 'Open as new drawing').click();
  await expect(page.locator('.diagram-canvas').getByText('Final handoff checklist', { exact: true })).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Save editable file').click()]);
  const filename = proof.outputPath(download.suggestedFilename());
  await download.saveAs(filename);
  const { entries: [drawing] } = await openDrawingFile(new File([await readFile(filename)], download.suggestedFilename()));
  expect(drawing.pages.map(({ objects }) => objects.map(({ label }) => label).filter(Boolean)))
    .toEqual([['Survey overview'], ['Final handoff checklist']]);
  expect(drawing.activePageId).toBe(drawing.pages[1].id);
});

test('imports a named Mermaid mind map, then inserts an editable schedule without renaming the project', async ({page}) => {
  await page.goto('./?lang=en');
  await page.getByLabel('Choose a local file').setInputFiles({
    name: 'Study.v2.mmd', mimeType: 'text/plain', buffer: Buffer.from('mindmap\n  root((Field study))\n    Goals\n    Timeline'),
  });
  const dialog = page.getByRole('dialog', { name: 'Build from text' });
  await expect(dialog.getByText('Study.v2.mmd')).toBeVisible();
  await button(dialog, 'Review and preview').click();
  await expect(dialog.getByRole('img', { name: 'Generated mind map' })).toBeVisible();
  await button(dialog, 'Insert mind map').click();
  const title = page.locator('.diagram-title-name h1');
  await expect(title).toHaveText('Study.v2');
  await button(page, 'Build from text').click();
  await dialog.getByRole('textbox').fill('gantt\nsection Writing\nDraft : a, 2026-01-02, 2d\nPublish : after a, 1d');
  await button(dialog, 'Review and preview').click();
  await expect(dialog.getByText(/Tasks import as an editable table/)).toBeVisible();
  await button(dialog, 'Insert drawing').click();
  await expect(title).toHaveText('Study.v2');
  const objects = await editableObjects(page);
  expect(objects.some(item => item.label === 'Goals' && item.topic)).toBe(true);
  expect(objects.some(item => item.label === 'after a, 1d')).toBe(true);
});
