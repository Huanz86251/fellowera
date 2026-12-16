import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { boxItem, diagramDefaults, resolveEnd, shapeMap } from '../../src/diagram/model.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';
import { projectPages } from '../../src/diagram/pages.js';

const button = (page, label) => page.getByRole('button', { name: label, exact: true });
const canvas = (page) => page.locator('.diagram-canvas');
const items = (page, kind) => canvas(page).locator(`g[data-figure-id][data-figure-kind="${kind}"]`);
const positions = (page, points) => canvas(page).evaluate((svg, points) => {
  const matrix = svg.getScreenCTM();
  return points.map(([x, y]) => {
    const result = new DOMPoint(x, y).matrixTransform(matrix);
    return [result.x, result.y];
  });
}, points);
const position = async (page, point) => (await positions(page, [point]))[0];

async function stroke(page, points, beforeRelease) {
  // The canvas uses the pointerdown coordinate frame for the entire gesture.
  const [start, ...rest] = await positions(page, points);
  await page.mouse.move(...start);
  await page.mouse.down();
  for (const [x, y] of rest) await page.mouse.move(x, y, { steps: 8 });
  if (beforeRelease) await beforeRelease();
  await page.mouse.up();
}

async function save(page) {
  const [file] = await Promise.all([page.waitForEvent('download'), button(page, 'Save editable file').click()]);
  const bytes = await readFile(await file.path());
  const name = file.suggestedFilename();
  const { entries: [project] } = await openDrawingFile(new File([bytes], name));
  return { bytes, name, objects: projectPages(project)[0].objects };
}

const choose = (page, name, buffer) => page.getByLabel('Choose a local file', { exact: true })
  .setInputFiles({ name, buffer, mimeType: 'application/zip' });

test('starts a new diagram in Select and ignores clicks in all freehand brushes', async ({ page }) => {
  await page.goto('./?lang=en&tool=diagram');
  await button(page, 'New drawing').click();
  await expect(button(page, 'Select and move')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Dismiss gesture hint').click();
  const [x, y] = await position(page, [430, 280]);
  await page.mouse.dblclick(x, y);
  for (const brush of ['Smart draw', 'Plain pen', 'Polished pen']) {
    await button(page, brush).click();
    await page.mouse.click(x, y);
    await page.mouse.dblclick(x, y);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 2, y + 1);
    await page.mouse.up();
    await expect(items(page, 'ink')).toHaveCount(0);
    await expect(button(page, 'Undo drawing')).toBeDisabled();
  }
  await stroke(page, [[430, 280], [462, 280], [455, 308], [430, 280]]);
  await expect(items(page, 'ink')).toHaveCount(1);
  const { objects } = await save(page);
  expect(objects).toHaveLength(1);
  expect(objects[0].points.length).toBeGreaterThan(2);
  await button(page, 'Undo drawing').click();
  await expect(items(page, 'ink')).toHaveCount(0);
  await button(page, 'Redo drawing').click();
  await expect(items(page, 'ink')).toHaveCount(1);
});

test('binds center-to-center arrows and endpoint edits and reopens them after moving both shapes', async ({ page }, evidence) => {
  const initial = [
    boxItem(1, 'shape', 'rectangle', { x: 130, y: 164, width: 150, height: 104 }, diagramDefaults, 'Upstream'),
    boxItem(2, 'shape', 'diamond', { x: 380, y: 154, width: 140, height: 124 }, diagramDefaults, 'Review'),
    boxItem(3, 'shape', 'ellipse', { x: 640, y: 156, width: 138, height: 120 }, diagramDefaults, 'Archive'),
  ];
  const fixture = await packDrawingFile('project', [{ kind: 'project', name: 'Connection review', objects: initial,
    settings: { tool: 'select', hintDismissed: true, view: { x: 0, y: 0, width: 890, height: 560 } } }], new Map());
  await page.goto('./?lang=en&tool=diagram');
  await choose(page, 'Connection review.strata-diagram', Buffer.from(await fixture.arrayBuffer()));
  await expect(items(page, 'shape')).toHaveCount(3);
  await button(page, 'Arrow').click();
  await stroke(page, [[205, 216], [450, 216]], async () => {
    await expect(canvas(page).locator('[data-snap-target="2"]')).toBeVisible();
    await expect(canvas(page).locator('.diagram-snap-point')).toHaveCount(2);
  });
  await expect(items(page, 'edge')).toHaveCount(1);
  const edge = items(page, 'edge').first().locator('path').first();
  const originalPath = await edge.getAttribute('d');
  const [original] = (await save(page)).objects.filter(({ kind }) => kind === 'edge');
  expect(original.from.port).toEqual({ id: 1, side: 'right', ratio: .5 });
  expect(original.to.port).toEqual({ id: 2, side: 'left', ratio: .5 });

  await button(page, 'Select and move').click();
  const start = await canvas(page).boundingBox();
  await stroke(page, [[205, 216], [205, 372]]);
  await expect(edge).not.toHaveAttribute('d', originalPath);
  const selected = await canvas(page).boundingBox();
  expect(selected.y).toBeCloseTo(start.y, 1);
  expect(selected.height).toBeCloseTo(start.height, 1);
  const afterFirst = await edge.getAttribute('d');
  await stroke(page, [[450, 216], [498, 222]]);
  await expect(edge).not.toHaveAttribute('d', afterFirst);
  const movedPath = await edge.getAttribute('d');
  await button(page, 'Undo drawing').click();
  await expect(edge).toHaveAttribute('d', afterFirst);
  await button(page, 'Redo drawing').click();
  await expect(edge).toHaveAttribute('d', movedPath);

  const mid = await edge.evaluate((path) => {
    const { x, y } = path.getPointAtLength(path.getTotalLength() / 2);
    return [x, y];
  });
  await page.mouse.click(...await position(page, mid));
  const end = canvas(page).locator(`[data-object="${original.id}"][data-handle="to"]`);
  await expect(end).toBeVisible();
  const handle = await end.evaluate((circle) => [circle.cx.baseVal.value, circle.cy.baseVal.value]);
  await stroke(page, [handle, [709, 216]], async () => {
    await expect(canvas(page).locator('[data-snap-target="3"]')).toBeVisible();
  });
  const rerouted = await save(page);
  const [changed] = rerouted.objects.filter(({ kind }) => kind === 'edge');
  expect(changed.from.port).toEqual(original.from.port);
  expect(changed.to.port).toEqual({ id: 3, side: 'left', ratio: .5 });
  expect(resolveEnd(changed.from, shapeMap(rerouted.objects))[1]).toBeCloseTo(372, 1);

  await page.getByRole('checkbox', { name: 'Snap connectors', exact: true }).uncheck();
  await button(page, 'Line').click();
  await stroke(page, [[205, 372], [709, 216]]);
  const free = (await save(page)).objects.filter(({ kind }) => kind === 'edge').at(-1);
  expect(free.from.port).toBeUndefined();
  expect(free.to.port).toBeUndefined();

  await button(page, 'Close diagram').click();
  await choose(page, rerouted.name, rerouted.bytes);
  await expect(items(page, 'edge')).toHaveCount(1);
  expect((await save(page)).objects.find(({ kind }) => kind === 'edge')).toEqual(changed);
  if (process.env.STRATA_SAVE_EVIDENCE) await writeFile(evidence.outputPath('center-to-center.strata-diagram'), rerouted.bytes);
});
