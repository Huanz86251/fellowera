import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportProject } from '../../src/latex/archive.js';
import { compatibilityFiles, packageCompatibilityCases } from '../fixtures/latex/package-compatibility.mjs';
import { pdfToolbarAction } from './start-project.mjs';

const buttons = (scope, name) => scope.getByRole('button', { name, exact: true });
const onlyContent = (text) => text.normalize('NFC').replace(/\s/gu, '');
const finished = /^(?:Compiled\b|Compile failed|Runtime unavailable|Retry compile after|Offline version ready)/u;
const shellRequirement = /(?:shell[ -]escape.{0,110}(?:required|disabled|needs|must enable|forbidden|not permitted)|(?:requires|enable|must invoke).{0,110}shell[ -]escape)/isu;
const mintedHelperUnavailable = /(?:Package minted Error:.{0,180}executable|latexminted|pygmentize).{0,180}(?:unavailable|disabled|not installed|not found|not added|not permitted|could not)/isu;

async function openSyntheticDocument(page, sample) {
  const main = 'package-proof.tex';
  const files = await compatibilityFiles(sample, main);
  const zip = Object.keys(files).length > 1;
  const content = zip ? Buffer.from(await (await exportProject({ files, main, engine: sample.engine })).arrayBuffer()) : Buffer.from(files[main]);
  await page.goto('latex/?lang=en');
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: zip ? 'package-proof.zip' : main, mimeType: zip ? 'application/zip' : 'text/plain', buffer: content,
  });
  const imported = page.locator('.cm-content[aria-label="' + main + '"]');
  if (zip) {
    const review = page.getByRole('dialog', { name: 'Open LaTeX project', exact: true });
    await review.or(imported).first().waitFor();
    if (await review.isVisible()) await buttons(review, 'Open local copy').click();
  }
  await expect(imported).toContainText('\\begin{document}');
  // Check what intake selected. A passing result from another engine is not evidence.
  await (await pdfToolbarAction(page, 'Compiler settings')).click();
  const settings = page.getByRole('dialog', { name: 'Compiler settings', exact: true });
  const engine = settings.locator('select').filter({ has: page.locator('option[value="pdflatex"]') });
  await expect(engine).toHaveValue(sample.engine);
  await buttons(settings, 'Done').click();
  await expect(settings).toBeHidden();
  await expect(imported).toContainText(sample.marker);
}

function collectPackageResponses(page, target) {
  page.on('response', (response) => {
    const { origin, pathname, search } = new URL(response.url());
    if (/\/(?:api\/(?:texlive|ctan-pkg|fetch)\/|packs\/pack-)/u.test(pathname)) {
      target.push({ status: response.status(), resource: origin + pathname + search });
    }
  });
}

async function readDiagnostics(page) {
  const panel = page.getByRole('region', { name: 'Compile diagnostics', exact: true });
  if (!await panel.isVisible()) {
    const open = buttons(page, 'View diagnostics');
    if (await open.isVisible()) await open.click();
    else {
      const logs = buttons(page.locator('.latex-source'), 'Logs');
      if (await logs.isVisible()) await logs.click();
    }
  }
  return await panel.isVisible() ? (await panel.innerText()).slice(0, 8000) : '';
}

async function downloadPrintedText(page) {
  const control = buttons(page, 'Download PDF');
  await expect(control).toBeEnabled();
  const [file] = await Promise.all([page.waitForEvent('download'), control.click()]);
  expect(await file.failure()).toBeNull();
  const buffer = await readFile(await file.path());
  expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
  // Match the viewer's predefined CID mappings for fonts without an embedded ToUnicode map.
  const pdf = getDocument({
    data: new Uint8Array(buffer), disableFontFace: true, verbosity: 0,
    cMapUrl: fileURLToPath(new URL('../../node_modules/pdfjs-dist/cmaps/', import.meta.url)),
    cMapPacked: true, useWorkerFetch: false,
  });
  try {
    const document = await pdf.promise;
    const pages = [];
    for (let number = 1; number <= document.numPages; number++) {
      const { items } = await (await document.getPage(number)).getTextContent();
      pages.push(items.map(item => item.str ?? '').join(' '));
    }
    return { bytes: buffer.byteLength, pages: document.numPages, text: pages.join('\n') };
  } finally { await pdf.destroy(); }
}

for (const sample of packageCompatibilityCases) {
  test(`${sample.engine} ${sample.kind} ${sample.name}`, async ({ page }, info) => {
    const receipt = { engine: sample.engine, kind: sample.kind, name: sample.name, expected: sample.result, requests: [] };
    collectPackageResponses(page, receipt.requests);
    try {
      await openSyntheticDocument(page, sample);
      await buttons(page, 'Compile').click();
      const status = page.locator('.latex-preview-footer [role=status]');
      await expect(status).toHaveText(finished, { timeout: 85_000 });
      receipt.status = (await status.textContent()).trim();
      if (receipt.status.startsWith('Compiled')) {
        const printed = await downloadPrintedText(page);
        receipt.pdf = { bytes: printed.bytes, pages: printed.pages };
        expect(sample.result).toBe('pdf');
        for (const expected of [sample.marker, ...(sample.printed ?? [])]) {
          expect(onlyContent(printed.text)).toContain(onlyContent(expected));
        }
        receipt.outcome = 'rendered-pdf';
      } else {
        receipt.diagnostics = await readDiagnostics(page);
        expect(receipt.status, receipt.diagnostics).toBe('Compile failed');
        expect(sample.result, receipt.diagnostics).toBe('requires-shell-escape');
        expect(shellRequirement.test(receipt.diagnostics) || mintedHelperUnavailable.test(receipt.diagnostics), receipt.diagnostics).toBe(true);
        await expect(buttons(page, 'Download PDF')).toBeDisabled();
        receipt.outcome = 'expected-shell-restriction';
      }
    } finally {
      await info.attach('package-compatibility', { body: Buffer.from(JSON.stringify(receipt, null, 2)), contentType: 'application/json' });
    }
  });
}
