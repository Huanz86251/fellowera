import { expect, test } from '@playwright/test';

const button = (where, name) => where.getByRole('button', { name, exact: true });

// A live region needs to exist before its content changes. Follow the actual
// text nodes in Chromium, so an unrelated copy notification cannot pass.
async function observe(page) {
  const session = await page.context().newCDPSession(page);
  await session.send('Accessibility.enable');
  const tree = async () => (await session.send('Accessibility.getFullAXTree')).nodes;
  const value = (node, name) => node.properties?.find((field) => field.name === name)?.value?.value;
  const polite = (node) => value(node, 'live') === 'polite' && value(node, 'atomic') === true;
  const initial = new Set((await tree()).filter(polite).map((node) => node.backendDOMNodeId).filter(Boolean));
  return async () => {
    const nodes = await tree();
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const messages = [];
    for (const text of nodes) {
      if (text.ignored || text.role.value !== 'StaticText') continue;
      for (let node = text; node; node = byId.get(node.parentId)) {
        if (!polite(node) || !initial.has(node.backendDOMNodeId)) continue;
        messages.push(text.name.value);
        break;
      }
    }
    return messages.join(' ');
  };
}

test('distinguishes a result from a neighboring notification and a late live region', async ({ page }) => {
  await page.setContent('<article>Result</article><p role="status"></p><footer></footer>');
  const messages = await observe(page);
  await page.evaluate(() => {
    document.querySelector('article').textContent = 'Quiet';
    document.querySelector('p').textContent = 'Updated';
    document.querySelector('footer').innerHTML = '<div role="status">Late</div>';
  });
  await expect.poll(messages).toBe('Updated');
});

test('announces invalid and valid JSON summaries without reading every field', async ({ page }) => {
  await page.goto('./json-validator-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from('[1]'),
  });
  const dialog = page.getByRole('dialog', { name: 'Check against a schema', exact: true });
  await expect(dialog).toBeVisible();
  const messages = await observe(page);
  for (const [rule, summary] of [['object', 'Schema issues (1)'], ['array', 'The content matches this schema.']]) {
    await dialog.getByRole('textbox', { name: 'JSON Schema' }).fill(JSON.stringify({ type: rule }));
    await button(dialog, 'Validate selection').click();
    await expect(dialog.getByRole('region', { name: 'Schema check results' })).toContainText(summary);
    await expect.poll(messages).toBe(summary);
  }
});

test('announces the batch preview count without the replaced text', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'edits.jsonl', mimeType: 'text/plain', buffer: Buffer.from('{"crop":"spruce"}\n{"crop":"elm"}'),
  });
  await button(page, 'Edit multiple values').click();
  const dialog = page.getByRole('dialog', { name: 'Edit multiple values', exact: true });
  await dialog.getByLabel('Replace with').fill('oak');
  const messages = await observe(page);
  for (const [query, summary] of [['spruce', 'Values to update (1)'], ['birch', 'No values to change']]) {
    await dialog.getByLabel('Find text').fill(query);
    await button(dialog, 'Preview changes').click();
    await expect(dialog.getByRole('region', { name: 'Edit preview' })).toContainText(summary);
    await expect.poll(messages).toContain(summary);
    expect(await messages()).not.toMatch(/spruce|oak|birch/u);
    await button(dialog, 'Change settings').click();
  }
});

test('keeps keyboard review and settings reachable after a narrow batch preview', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'survey.jsonl', mimeType: 'text/plain', buffer: Buffer.from('{"tree":"spruce"}\n{"tree":"elm"}'),
  });
  await button(page.locator('.reader-workflows'), 'More').click();
  await button(page, 'Edit multiple values').click();
  const dialog = page.getByRole('dialog', { name: 'Edit multiple values', exact: true });
  const apply = button(dialog, 'Apply changes');
  for (const field of [false, true]) {
    if (field) {
      await dialog.getByLabel('Operation').selectOption('field');
      await dialog.getByLabel('Field path').fill('missing');
      await dialog.getByLabel('New JSON value').fill('"cedar"');
    } else {
      await dialog.getByLabel('Find text').fill('spruce');
      await dialog.getByLabel('Replace with').fill('oak');
    }
    await button(dialog, 'Preview changes').press('Enter');
    const summary = dialog.getByText(field ? 'No values to change' : 'Values to update (1)', { exact: true });
    await expect(summary).toBeVisible();
    await expect(summary).toBeFocused();
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(apply).toBeInViewport({ ratio: 1 });
    await expect(apply).toBeEnabled({ enabled: !field });
    // Reviewing the preview must not apply it on a repeated Enter.
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    const change = button(dialog, 'Change settings');
    await change.press('Enter');
    await expect(dialog.getByLabel('Scope')).toBeFocused();
    await expect(dialog.getByLabel('Scope')).toBeInViewport({ ratio: 1 });
  }
});

test('announces a comparison match and the changed count without reading the data', async ({ page }) => {
  await page.goto('./json-diff-en.html');
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Choose JSON file').click();
  const original = '{"color":"ochre"}';
  await (await chooser).setFiles({ name: 'palette.json', mimeType: 'application/json', buffer: Buffer.from(original) });
  const dialog = page.getByRole('dialog', { name: 'Compare differences', exact: true });
  await expect(dialog).toBeVisible();
  const messages = await observe(page);
  const paste = dialog.getByRole('textbox', { name: 'Paste JSON', exact: true });
  await paste.fill(original);
  await button(dialog, 'Compare').click();
  await expect(dialog.getByText('The values match', { exact: true })).toBeVisible();
  await expect.poll(messages).toContain('The values match');
  await paste.fill('{"color":"azure"}');
  await button(dialog, 'Compare').click();
  await expect(dialog.getByRole('table')).toContainText('azure');
  await expect.poll(messages).toContain('Changed 1');
  expect(await messages()).not.toMatch(/ochre|azure/u);
});

test('announces copying a schema issue path from its expanded details', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) { window.lastCopiedPath = text; },
    } });
  });
  await page.goto('./json-validator-en.html');
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from('{"name/alias":1}'),
  });
  const dialog = page.getByRole('dialog', { name: 'Check against a schema', exact: true });
  await dialog.getByRole('textbox', { name: 'JSON Schema' }).fill('{"properties":{"name/alias":{"type":"string"}}}');
  await button(dialog, 'Validate selection').click();
  await dialog.getByText('Technical details', { exact: true }).click();
  const copy = button(dialog, 'Copy selected path');
  await expect(copy).toBeVisible();
  const messages = await observe(page);
  await copy.click();
  await expect(dialog.getByText('Copied path.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.lastCopiedPath)).toBe('#/name~1alias');
  await expect.poll(messages).toContain('Copied path.');
  expect(await messages()).not.toContain('name/alias');
});
