import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { webLocales } from '../../src/app/web-locales.js';
import { latexProblemCopy } from '../../src/latex/problemReport.js';
import { openWithExample } from './start-project.mjs';

function workbenchAddress(baseURL, locale) {
  const path = process.env.STRATA_LATEX_PROBLEM_REPORT_PATH || 'latex/';
  return new URL(path + '?lang=' + locale, baseURL);
}

async function keepProof(info, name, bytes, contentType) {
  await mkdir(info.outputDir, { recursive: true });
  const path = info.outputPath(name);
  await writeFile(path, bytes);
  await info.attach(name, { path, contentType });
}

const pilotIdentity = 'Synthetic report author';
const pilotApi = 'https://reports-api.example.test';
const usesPilotFixture = process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN === pilotApi;

test.beforeEach(async ({ page, baseURL }) => {
  if (!usesPilotFixture) return;
  const cors = { 'Access-Control-Allow-Origin': new URL(baseURL).origin, 'Access-Control-Allow-Credentials': 'true' };
  await page.route(pilotApi + '/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/latex/auth/session') return route.fulfill({ headers: cors, json: { signedIn: true,
      account: { displayName: pilotIdentity, verifiedEmail: 'report-author@example.test' } } });
    return route.fulfill({ status: 404, headers: cors, json: { error: 'fixture-route' } });
  });
});

test('preview, copy and download a private LaTeX problem report from help and native compile failure', async ({ page, context, baseURL }, info) => {
  const entry = workbenchAddress(baseURL, 'en');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: entry.origin });
  const requests = [];
  page.on('request', (request) => requests.push({ method: request.method(), path: new URL(request.url()).pathname, origin: new URL(request.url()).origin }));
  await page.goto(entry.href);
  const source = '\\documentclass{article}\n\\begin{document}\n\\SyntheticReportPrivateMacro\n\\end{document}\n';
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'synthetic-private-report.tex', mimeType: 'text/plain', buffer: Buffer.from(source),
  });
  if (usesPilotFixture) await expect(page.getByRole('button', { name: 'Account: ' + pilotIdentity, exact: true })).toBeVisible();
  const details = page.getByRole('dialog', { name: 'Report a problem', exact: true });
  const preview = details.getByRole('region', { name: 'Report preview' });
  const include = details.getByRole('checkbox', { name: 'Include a compiler log excerpt in the local copy or download', exact: true });
  const helpButton = page.locator('.latex-topbar').getByRole('button', { name: 'Help', exact: true });
  const help = page.getByRole('dialog', { name: 'Help', exact: true });
  const helpReport = help.getByRole('button', { name: 'Report a problem', exact: true });
  await helpButton.click();
  await helpReport.click();
  await expect(details.getByRole('textbox')).toBeFocused();
  await expect(preview).toBeHidden();
  await details.locator('summary').click();
  const helpText = await preview.textContent();
  const basic = JSON.parse(helpText);
  expect(Object.keys(basic)).toEqual(['build', 'browser', 'stage', 'code']);
  expect(basic.build).toMatch(/^(?:(?:[A-Za-z0-9_-]+)-[A-Za-z0-9_-]{8}|development)$/u);
  expect(basic.browser).toMatch(/^Chromium \d+$/u);
  expect(basic).toMatchObject({ stage: 'workbench', code: 'LTX-000' });
  await expect(details.getByRole('checkbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);
  await expect(helpReport).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
  await expect(helpButton).toBeFocused();

  await page.evaluate(() => console.error('SYNTHETIC-CONSOLE-PRIVATE'));
  await page.getByRole('button', { name: 'Compile', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  await expect(panel).toContainText('Undefined control sequence', { timeout: 85_000 });
  await expect(panel).not.toContainText('LTX-101');
  const failureReport = panel.getByRole('button', { name: 'Report a problem', exact: true });
  const networkAt = requests.length;
  await helpButton.press('Enter');
  await helpReport.press('Enter');
  await expect(details.getByRole('textbox')).toBeFocused();
  await expect(preview).toBeHidden();
  await details.locator('summary').click();
  expect(JSON.parse(await preview.textContent())).toEqual({ ...basic, stage: 'compile', code: 'LTX-101' });
  await expect(include).not.toBeChecked();
  await include.check();
  expect(JSON.parse(await preview.textContent()).compilerLogExcerpt).toContain('SyntheticReportPrivateMacro');
  await page.keyboard.press('Escape');
  await expect(helpReport).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(helpButton).toBeFocused();

  await failureReport.click();
  await expect(details.getByRole('textbox')).toBeFocused();
  await expect(preview).toBeHidden();
  await details.locator('summary').click();
  await expect(details).toContainText('Your files and compiler log stay on this device.');
  const baseText = await preview.textContent();
  const failed = JSON.parse(baseText);
  expect(failed).toEqual({ ...basic, stage: 'compile', code: 'LTX-101' });
  expect(baseText).not.toMatch(/SyntheticReportPrivateMacro|synthetic-private-report|SYNTHETIC-CONSOLE-PRIVATE|Synthetic report author/u);
  await keepProof(info, 'report-default.png', await page.screenshot(), 'image/png');
  await details.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(details.getByRole('status')).toHaveText('Copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(baseText);

  await expect(include).not.toBeChecked();
  await expect(include).toHaveAccessibleDescription('The excerpt may contain manuscript text or file names.');
  await include.check();
  const withExcerpt = await preview.textContent();
  const report = JSON.parse(withExcerpt);
  expect(report.compilerLogExcerpt).toContain('SyntheticReportPrivateMacro');
  expect(Buffer.byteLength(report.compilerLogExcerpt)).toBeLessThanOrEqual(8192);
  expect(withExcerpt).not.toContain('SYNTHETIC-CONSOLE-PRIVATE');
  await keepProof(info, 'report-with-excerpt.png', await page.screenshot(), 'image/png');

  const downloadEvent = page.waitForEvent('download');
  await details.getByRole('button', { name: 'Download report', exact: true }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe('fellowera-latex-issue.json');
  const reportFile = await readFile(await download.path());
  expect(reportFile.equals(Buffer.from(withExcerpt))).toBe(true);
  await keepProof(info, 'explicit-compiler-excerpt.json', reportFile, 'application/json');
  await details.locator('summary').click();
  await expect(details.locator('input[type=checkbox]')).not.toBeChecked();
  await details.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(baseText);

  await details.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(failureReport).toBeFocused();
  await failureReport.press('Enter');
  await details.locator('summary').click();
  await expect(include).not.toBeChecked();
  await expect(preview).toHaveText(baseText);
  await include.check();
  await include.uncheck();
  await expect(preview).toHaveText(baseText);
  await page.keyboard.press('Escape');
  await expect(failureReport).toBeFocused();
  expect(requests.slice(networkAt)).toEqual([]);

  const offlineAt = requests.length;
  await context.setOffline(true);
  await failureReport.press('Enter');
  await details.locator('summary').click();
  await expect(preview).toHaveText(baseText);
  const offlineFileEvent = page.waitForEvent('download');
  await details.getByRole('button', { name: 'Download report', exact: true }).click();
  const offlineFile = await offlineFileEvent;
  expect((await readFile(await offlineFile.path())).equals(Buffer.from(baseText))).toBe(true);
  await details.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(failureReport).toBeFocused();
  expect(requests.slice(offlineAt)).toEqual([]);
  await context.setOffline(false);
  await expect(page.locator('.cm-content')).toContainText('SyntheticReportPrivateMacro');
  await keepProof(info, 'report-operation.json', JSON.stringify({ path: entry.pathname, pilotFixture: usesPilotFixture, help: basic, failure: failed,
    clipboardMatchesPreview: true, downloadMatchesPreview: true, offlineDownloadMatchesPreview: true, optInResetOnReopen: true,
    nativeFailureAndHelpFocusRestored: true, onlineRequestsDuringReporting: requests.slice(networkAt, offlineAt),
    offlineRequestsDuringReporting: requests.slice(offlineAt) }, null, 2), 'application/json');
});

test('renders the report from native help in every workbench locale at phone width', async ({ page, baseURL }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 843 });
  const rendered = [];
  for (const locale of webLocales) {
    const labels = latexProblemCopy(locale.tag);
    await openWithExample(page, workbenchAddress(baseURL, locale.id).href);
    await expect(page.locator('html')).toHaveAttribute('lang', locale.tag);
    await expect(page.locator('html')).toHaveAttribute('dir', locale.dir);
    await page.locator('.latex-topbar .latex-help-trigger').click();
    await page.locator('.latex-help-drawer').getByRole('button', { name: labels.report, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: labels.report, exact: true });
    const preview = dialog.getByRole('region', { name: labels.preview, exact: true });
    await expect(dialog.getByRole('textbox')).toBeFocused();
    await expect(preview).toBeHidden();
    await expect(dialog.getByRole('button', { name: labels.send, exact: true })).toBeInViewport();
    if (['en', 'zh', 'de', 'ar'].includes(locale.id)) await keepProof(info, locale.id + '-compact.jpg', await page.screenshot({ type: 'jpeg', quality: 76 }), 'image/jpeg');
    await dialog.locator('summary').click();
    await expect(dialog).toContainText(labels.guidance);
    await expect(dialog.getByRole('button', { name: labels.download, exact: true })).toBeInViewport();
    expect(JSON.parse(await preview.textContent()).code).toBe('LTX-000');
    const box = await dialog.evaluate((element) => {
      const { left, right } = element.getBoundingClientRect();
      return { left, right, width: innerWidth, direction: getComputedStyle(element).direction };
    });
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(box.width);
    expect(box.direction).toBe(locale.dir);
    if (['en', 'he', 'ja'].includes(locale.id)) await keepProof(info, locale.id + '-report.png', await page.screenshot(), 'image/png');
    rendered.push({ locale: locale.id, title: labels.report, preview: labels.preview, direction: box.direction, fits: true });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: labels.report, exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
  }
  expect(rendered).toHaveLength(30);
  await keepProof(info, 'report-locales.json', JSON.stringify(rendered, null, 2), 'application/json');
});

test('only explicit sends can obtain a receipt and retries do not change the report identity', async ({ page, context, baseURL }, info) => {
  const entry = workbenchAddress(baseURL, 'en');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: entry.origin });
  await context.addCookies([{ url: entry.origin, name: 'synthetic-test', value: 'omit-me' }]);
  const sent = [];
  const reportId = 'FE-1ABC1234B234C012';
  let unblock;
  const held = new Promise(resolve => { unblock = resolve; });
  await page.route('**/api/latex/problem-reports', async route => {
    const request = route.request();
    const headers = { 'Access-Control-Allow-Origin': entry.origin, 'Access-Control-Allow-Headers': 'Content-Type' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    sent.push({ body: request.postDataJSON(), headers: await request.allHeaders() });
    if (sent.length === 1) return route.abort('failed');
    if (sent.length === 2) return route.fulfill({ status: 200, json: { reportId: 'invalid' }, headers });
    if (sent.length === 3) return route.fulfill({ status: 429, json: {}, headers });
    await held;
    await route.fulfill({ status: 201, json: { reportId }, headers });
  });
  await openWithExample(page, entry.href);
  await page.locator('.latex-topbar .latex-help-trigger').click();
  await page.getByRole('button', { name: 'Report a problem', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Report a problem', exact: true });
  const message = dialog.getByRole('textbox');
  const action = name => dialog.getByRole('button', { name, exact: true });
  const description = 'The page froze.\nI reopened the project.';
  await message.fill(description);
  await action('Copy').click();
  await expect(dialog.getByRole('status')).toHaveText('Copied');
  const local = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(local.description).toBe(description);
  expect(sent).toHaveLength(0);
  await action('Send to FellowEra').click();
  await expect(dialog.getByRole('alert')).toContainText('Receipt not confirmed');
  await expect(message).toHaveValue(description);
  await action('Retry').click();
  await expect.poll(() => sent.length).toBe(2);
  await expect(dialog.getByRole('alert')).toContainText('Receipt not confirmed');
  await action('Retry').click();
  await expect(dialog.getByRole('alert')).toContainText('Too many reports');
  expect(sent[0].body.operationId).toMatch(/^[0-9a-f]{32}$/u);
  for (const { body, headers } of sent) {
    expect(body).toEqual({ ...local, operationId: sent[0].body.operationId });
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
  }
  await message.fill('Edited description');
  await action('Send to FellowEra').click();
  await expect(action('Sending…')).toBeDisabled();
  await expect(message).toBeDisabled();
  await expect.poll(() => sent.length).toBe(4);
  expect(sent[3].body.operationId).not.toBe(sent[0].body.operationId);
  expect(sent[3].body.description).toBe('Edited description');
  unblock();
  await expect(dialog.getByText('Report received', { exact: true })).toBeVisible();
  await expect(dialog.getByText(reportId, { exact: true })).toBeFocused();
  await expect(action('Send to FellowEra')).toHaveCount(0);
  await action('Copy report ID').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(reportId);
  await keepProof(info, 'report-receipt.png', await page.screenshot(), 'image/png');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(sent).toHaveLength(4);
});
