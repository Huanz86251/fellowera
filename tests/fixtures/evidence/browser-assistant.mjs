import { expect } from '@playwright/test';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });

export async function connectEvidenceReview(panel, relay, { proposals = false, carried = false, bibliography = false, sources = [], sourceRanges = {},
  withoutHeaders = [], pdf, capture, printedIndex = false } = {}) {
  const assistant = panel.getByRole('region', { name: 'Local assistant' });
  const expand = button(assistant, 'Connect a local assistant');
  const endpoint = assistant.getByLabel('Local relay address');
  const grantControl = expand.or(endpoint);
  await expect(grantControl).toBeVisible();
  if (!await endpoint.isVisible()) await grantControl.click();
  await endpoint.fill(relay.endpoint);
  await assistant.getByLabel('Browser pairing code').fill(relay.browserKey);
  if (proposals) await assistant.getByLabel('Allow the assistant to prepare proposals').check();
  if (carried) await assistant.getByLabel('Grant access to the evidence attached to this selection').check();
  if (bibliography) await assistant.getByLabel('Grant a review of unused bibliography entries').check();
  if (printedIndex) await assistant.getByLabel('Grant this printed index entry and displayed candidate TeX markers').check();
  if (sources.length) {
    await assistant.getByLabel('Add granted workbooks').setInputFiles(sources);
    const last = assistant.getByRole('group', { name: sources.at(-1).name });
    await expect(last.getByLabel('Granted worksheet range')).toHaveValue(/^A1:[A-Z]+\d+$/);
    for (const [name, range] of Object.entries(sourceRanges)) {
      await assistant.getByRole('group', { name }).getByLabel('Granted worksheet range').fill(range);
    }
    for (const name of withoutHeaders) {
      await assistant.getByRole('group', { name }).getByLabel('The first row is a header').uncheck();
    }
  }
  if (pdf) {
    await assistant.getByLabel('Add a granted PDF').setInputFiles(pdf.file);
    const attachment = assistant.getByRole('group', { name: pdf.file.name });
    await attachment.getByLabel('First or only physical page').fill(String(pdf.page));
    if (pdf.lastPage) await attachment.getByLabel('Last physical page (optional)').fill(String(pdf.lastPage));
  }
  if (capture) {
    await assistant.getByLabel('Add a granted web capture').setInputFiles(capture.file);
    await expect(assistant.getByRole('group', { name: capture.title })).toBeVisible();
  }
  await button(assistant, 'Grant access and connect').click();
  await expect(assistant.getByText('Waiting for the assistant', { exact: true })).toBeFocused();
  const runId = await assistant.locator('[data-review-run]').getAttribute('data-review-run');
  async function call(name, input = {}) {
    const result = await fetch(relay.endpoint + '/client/call', {
      method: 'POST', headers: { Authorization: 'Bearer ' + relay.clientKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'codex', name, input: { runId, ...input } }),
    });
    return result.json();
  }
  return { assistant, call, runId };
}
