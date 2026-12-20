import { expect, test } from '@playwright/test';
import { exportProject } from '../../src/latex/archive.js';

const choose = page => page.locator('button.home-open');
const sample = (name, text) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(text) });
async function drop(page, name, text) {
  await choose(page).evaluate((element, { name, text }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], name));
    for (const type of ['dragenter', 'dragover', 'drop']) {
      element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    }
  }, { name, text });
}

async function pick(page, files) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), choose(page).click()]);
  await picker.setFiles(files);
}

async function home(page) {
  await page.goto('/');
  await expect(choose(page)).toBeVisible();
}

// A full-page handoff draws two headers. Stub the profile request on both
// pages and reject every other external request or request with a body.
async function watchFiles(page, baseURL) {
  const { origin } = new URL(baseURL);
  const session = new URL('/api/latex/auth/session?include=account-profile',
    process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN || 'https://api.fellowera.com').href;
  const requests = [];
  await page.context().route(/^https?:/, route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'GET' && !req.postData() && !/[?#&]local-(?:file|yaml|office)=|private-sample|private-content/iu.test(url.href)) {
      if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue();
      if (req.resourceType() === 'fetch' && url.href === session) {
        return route.fulfill({ json: { signedIn: false }, headers: {
          'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
        } });
      }
    }
    requests.push(req.method() + ' ' + url.pathname);
    return route.abort();
  });
  return requests;
}

test('a home drop carries Office bytes into an isolated converter once and keeps batches in order', async ({ page, baseURL }) => {
  const requests = await watchFiles(page, baseURL);
  await home(page);
  const accepted = (await page.locator('input[type=file][aria-label="Choose a local file"]').getAttribute('accept')).split(',');
  for (const ext of ['docx','odt','rtf','pptx','odp','ods','tex','zip','yaml','yml','bib','ris','doc','xls','ppt','heic']) {
    expect(accepted).toContain('.' + ext);
  }
  await drop(page, 'private-sample.DOCX', 'private-content');
  const rows = page.locator('.office-files li');
  await expect(rows).toContainText(['private-sample.DOCX']);
  expect(new URL(page.url()).pathname).toBe('/word-to-pdf-en.html');
  expect(new URL(page.url()).hash).toBe('');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await expect(rows).toContainText(['15 B']);
  await page.reload();
  await expect(page.locator('.office-converter')).toBeVisible();
  await expect(rows).toHaveCount(0);
  await home(page);
  await pick(page, [sample('private-sample.pptx', 'slides'), sample('private-sample.odp', 'deck')]);
  await expect(rows).toContainText(['private-sample.pptx', 'private-sample.odp']);
  expect(new URL(page.url()).pathname).toBe('/powerpoint-to-pdf-en.html');
  expect(requests).toEqual([]);
});

test('a picked YAML file is editable and convertible in the selected locale with no file request', async ({ page, baseURL }) => {
  const requests = await watchFiles(page, baseURL);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/ja.html');
  await expect(choose(page)).toBeVisible();
  await pick(page, sample('private-sample.YmL', 'label: private-content\n'));
  const form = page.locator('.yaml-converter');
  await expect(form.locator('textarea:not([readonly])')).toHaveValue('label: private-content\n');
  expect(new URL(page.url()).pathname).toBe('/yaml-json-ja.html');
  expect(new URL(page.url()).hash).toBe('');
  await form.locator('button[type=submit]').click();
  await expect(form.locator('textarea[readonly]')).toHaveValue(/"label": "private-content"/);
  expect(requests).toEqual([]);
});

test('unsupported and mixed files give actionable feedback and do not open as broken JSON', async ({ page }) => {
  await home(page);
  for (const [ext, message] of [['doc', 'as DOCX'], ['xls', 'as XLSX'], ['ppt', 'as PPTX'], ['heic', 'JPEG or PNG']]) {
    await drop(page, 'private-sample.' + ext, 'sample');
    await expect(page.locator('.toast')).toContainText(message);
  }
  await pick(page, [sample('one.rtf', 'one'), sample('two.yaml', 'two')]);
  await expect(page.locator('.toast')).toContainText('Open one document at a time.');
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('unavailable local handoffs leave a clean URL and a working file picker', async ({ page }) => {
  const key = Date.now() + '-a9bb7d6c-fe51-419e-94b1-c7195ef63bcf';
  for (const [tool, kind, button] of [['office-to-pdf', 'office', 'Choose an Office file'], ['yaml-json', 'yaml', 'Open file']]) {
    await page.goto('/' + tool + '-en.html#local-' + kind + '=' + key);
    await expect(page.getByRole('alert')).toContainText('Could not open file');
    await expect(page.getByRole('button', { name: button, exact: true })).toBeEnabled();
    expect(new URL(page.url()).hash).toBe('');
  }
});

test('home transfers TeX and project archives to separate local drafts, then opens a BibTeX import', async ({ page }) => {
  test.setTimeout(190_000);
  const source = '\\documentclass{article}\n\\begin{document}\nDistinct sample.\n\\end{document}';
  await home(page);
  await drop(page, 'Private article.tex', source);
  await expect(page.locator('.latex-source .cm-content')).toContainText('Distinct sample.', { timeout: 65_000 });
  const zip = await exportProject({ files: { 'main.tex': source.replace('Distinct', 'Archived') } });
  await home(page);
  await pick(page, sample('Archive.zip', await zip.arrayBuffer()));
  await expect(page.locator('.latex-source .cm-content')).toContainText('Archived sample.', { timeout: 65_000 });
  await home(page);
  await drop(page, 'References.bib', '@article{sample,author={Lee, Tara},title={Thermal observations},year={2024}}');
  const dialog = page.getByRole('dialog', { name: 'Insert reference' });
  await expect(dialog).toContainText('Thermal observations', { timeout: 45_000 });
  expect(new URL(page.url()).hash).toBe('');
});
