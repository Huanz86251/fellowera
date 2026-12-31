import { expect, test } from '@playwright/test';

const button = (where, name) => where.getByRole('button', { name, exact: true });
const panel = (page) => page.getByRole('dialog', { name: 'Check against a schema', exact: true });
const schemaInput = (where) => where.getByRole('textbox', { name: 'JSON Schema', exact: true });
const result = (where) => where.getByRole('region', { name: 'Schema check results', exact: true });

async function openJson(page, href, name, source) {
  await page.goto(href);
  await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles({
    name, mimeType: 'application/json', buffer: Buffer.from(source),
  });
}

test('defaults to the whole JSONL file and navigates to a late physical failure', async ({ page }) => {
  await page.goto('./jsonl-viewer-en.html');
  const source = Array.from({ length: 1000 }, (_, index) => JSON.stringify({
    id: index + 1, user: 'Dispatch ' + (index + 1), score: index < 961 ? 19 : 97,
  })).join('\n');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'dispatch.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(source),
  });

  const work = page.locator('.reader-document-view:not([hidden])');
  await button(work, 'More').click();
  await work.getByRole('button', { name: /^Check against a schema/u }).click();
  const dialog = panel(page);
  await schemaInput(dialog).fill('{"type":"object","properties":{"score":{"maximum":95}},"required":["id","user"]}');
  const scope = dialog.getByRole('combobox', { name: 'Scope', exact: true });
  await expect(scope).toHaveValue('all');
  const validate = () => button(dialog, 'Check against a schema').click();
  await validate();
  const summary = result(dialog);
  await expect(summary).toContainText(/Records\s+1,000\s+·\s+Records with issues\s+39/u);
  await expect(summary.locator('.schema-errors > li')).toHaveCount(39);

  await scope.selectOption('record');
  await validate();
  await expect(summary).toContainText('The content matches this schema.');
  await expect(summary).toContainText(/Records\s+1\s+·\s+Records with issues\s+0/u);

  await scope.selectOption('all');
  await validate();
  const last = summary.locator('.schema-errors > li').filter({ hasText: 'Record 1,000' });
  await expect(last).toContainText('$.score');
  await button(last, 'Locate').click();
  await expect(dialog).toBeHidden();
  await expect(work.locator('.reader-location')).toContainText('Record 1,000');
  await expect(work.locator('.reader-location')).toContainText('score');
  await expect(work.getByLabel('JSON tree')).toContainText('97');
});

test('keeps the JSONL generation count attached to its draft across scope changes', async ({ page }) => {
  const records = Array.from({ length: 1001 }, (_, index) =>
    JSON.stringify(index === 0 ? { reading: 0, unit: 'mm' } : { reading: index === 1000 ? 'pending' : index }));
  await page.goto('./jsonl-viewer-en.html');
  await page.getByLabel('Choose JSONL/NDJSON file', { exact: true }).setInputFiles({
    name: 'readings.jsonl', mimeType: 'application/x-ndjson', buffer: Buffer.from(records.join('\n')),
  });

  const work = page.locator('.reader-document-view:not([hidden])');
  await button(work, 'More').click();
  await work.getByRole('button', { name: /^Check against a schema/u }).click();
  const dialog = panel(page);
  const scope = dialog.getByRole('combobox', { name: 'Scope', exact: true });
  const draft = schemaInput(dialog);
  const generate = button(dialog, 'Generate from this example');
  const validate = button(dialog, 'Check against a schema');

  await generate.click();
  const originalBasis = 'Entire file · Readable records used for this draft (1,000 of 1,001).';
  await expect(draft).toHaveAccessibleDescription(originalBasis);
  const original = await draft.inputValue();
  await scope.selectOption('record');
  await validate.click();
  await expect(result(dialog)).toContainText('The content matches this schema.');
  await expect(draft).toHaveValue(original);
  await expect(draft).toHaveAccessibleDescription(originalBasis);

  await generate.click();
  await expect(draft).toHaveAccessibleDescription('Record 1 · Readable records used for this draft (1 of 1).');
  const regenerated = await draft.inputValue();
  expect(JSON.parse(regenerated).required).toContain('unit');
  await draft.fill(regenerated + '\n');
  await expect(draft).toHaveValue(regenerated + '\n');
  await expect(draft).not.toHaveAttribute('aria-describedby');
});

test('generates a merged schema for the large source and validates the same file', async ({ page }) => {
  test.setTimeout(60_000);
  const records = Array.from({ length: 5000 }, (_, index) => ({
    id: index + 1, price: index % 2 ? 2.5 : null, qty: index % 3 ? 7 : 'unknown',
    label: 'Dispatch inventory status and source identification. '.repeat(5),
    ...(index % 4 ? {} : { optional: 'review' }),
  }));
  const source = JSON.stringify(records, null, 2);
  expect(Buffer.byteLength(source)).toBeGreaterThan(1_000_000);
  await openJson(page, './json-schema-generator-en.html', 'large inventory.json', source);
  const generator = page.getByRole('dialog', { name: 'Generate JSON Schema', exact: true });
  await button(generator, 'Generate from this example').click();
  const draft = schemaInput(generator);
  await expect(draft).toHaveValue(/"items"/u);
  const schema = await draft.inputValue();
  const { items } = JSON.parse(schema);
  expect(items.type).toBe('object');
  expect(items.required).not.toContain('optional');
  expect(items.properties.id.type).toBe('integer');
  expect(items.properties.qty.type).toEqual(['integer', 'string']);
  expect(items.properties.price.type).toEqual(['number', 'null']);

  await openJson(page, './json-validator-en.html', 'large inventory.json', source);
  const validator = panel(page);
  await schemaInput(validator).fill(schema);
  await button(validator, 'Validate selection').click();
  await expect(result(validator)).toContainText('The content matches this schema.');
});

test('checks a mail link with no recipient and distinguishes times from URI references', async ({ page }) => {
  const source = JSON.stringify({ contact: 'mailto:?subject=Schedule', time: '12:30', link: './12:30' });
  await openJson(page, './json-validator-en.html', 'schedule.json', source);
  const dialog = panel(page);
  for (const [key, format, expected] of [
    ['contact', 'uri', 'The content matches this schema.'],
    ['time', 'uri-reference', 'Schema issues (1)'],
    ['link', 'uri-reference', 'The content matches this schema.'],
  ]) {
    await schemaInput(dialog).fill(JSON.stringify({ properties: { [key]: { type: 'string', format } } }));
    await button(dialog, 'Validate selection').click();
    await expect(result(dialog)).toContainText(expected);
  }
});

test('checks Punycode hostnames under the selected JSON Schema draft without looking them up', async ({ page }) => {
  const valid = 'docs.xn--bcher-kva.example';
  const invalid = 'docs.xn--X.example';
  const requests = [];
  page.on('request', request => {
    if (request.url().includes('.example')) requests.push(request.url());
  });
  await openJson(page, './json-validator-en.html', 'sites.json', JSON.stringify([valid, invalid]));
  const dialog = panel(page);
  const legacy = 'http://json-schema.org/draft-04/schema#';
  const modern = 'https://json-schema.org/draft/2020-12/schema';
  for (const draft of [legacy, modern, legacy]) {
    await schemaInput(dialog).fill(JSON.stringify({ $schema: draft, items: { format: 'hostname' } }));
    await button(dialog, 'Validate selection').click();
    await expect(result(dialog)).toContainText(draft === legacy ? 'The content matches this schema.' : 'Schema issues (1)');
  }
  expect(requests).toEqual([]);
});

test('switches JSON Schema drafts without changing the selected data', async ({ page }) => {
  await openJson(page, './json-validator-en.html', 'columns.json', '[1]');
  const dialog = panel(page);
  const legacy = 'http://json-schema.org/draft-07/schema#';
  const modern = 'https://json-schema.org/draft/2020-12/schema';
  for (const draft of [legacy, modern, legacy]) {
    await schemaInput(dialog).fill(JSON.stringify({ $schema: draft, prefixItems: [{ type: 'string' }] }));
    await button(dialog, 'Validate selection').click();
    await expect(result(dialog)).toContainText(draft === modern ? 'Schema issues (1)' : 'The content matches this schema.');
  }
});

test('preserves a required field when the dependency map is also referenced as a schema', async ({ page }) => {
  await openJson(page, './json-validator-en.html', 'columns.json', '{"prefixItems":1}');
  const dialog = panel(page);
  const rule = { $schema: 'http://json-schema.org/draft-07/schema#', allOf: [{ $ref: '#/dependencies' }] };
  for (const key of ['id', 'prefixItems', 'id']) {
    await schemaInput(dialog).fill(JSON.stringify({ ...rule, dependencies: { prefixItems: [key] } }));
    await button(dialog, 'Validate selection').click();
    await expect(result(dialog)).toContainText(key === 'id' ? 'Schema issues (1)' : 'The content matches this schema.');
  }
});

test('shows a false rule separately from the rejected field in technical details', async ({ page }) => {
  await openJson(page, './json-validator-en.html', 'catalog.json', '{"items":[{"a/b~":23}]}');
  const dialog = panel(page);
  const rule = { properties: { items: { items: { properties: { 'a/b~': false } } } } };
  await schemaInput(dialog).fill(JSON.stringify(rule));
  await button(dialog, 'Validate selection').click();
  const issue = result(dialog).locator('.schema-errors > li');
  await expect(issue).toHaveCount(1);
  await issue.getByText('Technical details', { exact: true }).click();
  await expect(issue.getByText('#/properties/items/items/properties/a~1b~0', { exact: true })).toBeVisible();
  await expect(issue.getByText('#/items/0/a~1b~0', { exact: true })).toBeVisible();
});

test('shows only actionable issues, keeps raw pointers, and locates an exact field', async ({ page }) => {
  const source = '{"bigId":12345678901234567891,"max":1e400,"nested":{"a/b~":"x"},"role":"unknown","extra":1}';
  await openJson(page, './json-validator-en.html', 'dispatch exceptions.json', source);
  const dialog = panel(page);
  await schemaInput(dialog).fill('{"type":"object","properties":{"bigId":{"type":"integer"},"max":{"type":"integer"}}}');
  await button(dialog, 'Validate selection').click();
  await expect(result(dialog)).toContainText('The content matches this schema.');

  await schemaInput(dialog).fill('{"properties":{"bigId":{"minimum":12345678901234567890}}}');
  await button(dialog, 'Validate selection').click();
  const precision = dialog.getByRole('alert');
  await expect(precision).toContainText('$.bigId');
  await expect(precision).toContainText('minimum');

  await schemaInput(dialog).fill('{"required":["missing"],"properties":{"bigId":true,"max":true,"nested":{"properties":' +
    '{"a/b~":{"minLength":2}}},"role":{"enum":["admin","viewer"]}},"additionalProperties":false}');
  await button(dialog, 'Validate selection').click();
  const summary = result(dialog);
  await expect(summary).toContainText('Schema issues (4)');
  await expect(summary).toContainText('"missing"');
  await expect(summary).toContainText('["admin","viewer"]');
  await expect(summary).toContainText('Extra fields are not allowed.');
  const issue = summary.locator('.schema-errors > li').filter({ hasText: '$.nested["a/b~"]' });
  await issue.getByText('Technical details', { exact: true }).click();
  await expect(issue.getByText('#/nested/a~1b~0', { exact: true })).toBeVisible();
  await button(issue, 'Locate').click();
  await expect(dialog).toBeHidden();
  const work = page.locator('.reader-document-view:not([hidden])');
  await expect(work.locator('.reader-location')).toContainText('a/b~');
});
