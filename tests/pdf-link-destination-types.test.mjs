import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfigFromFile } from 'vite';
import { openQpdf } from '../src/pdf/qpdf-engine.js';
import { typedLinkDestinationsPdf, typedLinkPassword } from './pdf-link-destination-types-fixture.mjs';

let workerDirectory;
let pdfjs;
before(async () => {
  const configPath = fileURLToPath(new URL('../vite.config.js', import.meta.url));
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, configPath, undefined, 'silent', undefined, 'runner');
  const plugin = config.worker.plugins().find(({ name }) => name === 'pdfjs-opening-destinations');
  const source = fileURLToPath(import.meta.resolve('pdfjs-dist/build/pdf.worker.mjs'));
  const worker = await plugin.transform(await readFile(source, 'utf8'), source);
  assert.ok(worker);
  workerDirectory = await mkdtemp(join(tmpdir(), 'pdf-link-worker-'));
  const entry = join(workerDirectory, 'pdf.worker.mjs');
  await writeFile(entry, worker);
  globalThis.pdfjsWorker = await import(pathToFileURL(entry).href);
  pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
});
after(async () => {
  delete globalThis.pdfjsWorker;
  if (workerDirectory) await rm(workerDirectory, { recursive: true });
});

async function position(pdf, destination) {
  const resolved = typeof destination === 'string' ? await pdf.getDestination(destination) : destination;
  const [ref, mode, ...values] = resolved;
  return [(await pdf.getPageIndex(ref)) + 1, mode.name, ...values];
}

for (const protectedReader of [false, true]) {
  test(`resolves type-specific page links in a ${protectedReader ? 'protected' : 'plain'} PDF`, async () => {
    const bytes = await typedLinkDestinationsPdf({ protectedReader });
    const wasm = fileURLToPath(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url));
    const qpdf = await openQpdf(wasm);
    qpdf.FS.writeFile('/links.pdf', bytes);
    const authentication = protectedReader ? ['--password=' + typedLinkPassword, '--suppress-password-recovery'] : [];
    assert.deepEqual(qpdf.withDiagnostics(['/links.pdf', ...authentication, '--check', '--suppress-recovery']), { status: 0, stderr: '' });
    const task = pdfjs.getDocument({ data: bytes.slice(), ...(protectedReader && { password: typedLinkPassword }), verbosity: 0 });
    try {
      const pdf = await task.promise;
      const permissions = await pdf.getPermissions();
      assert.equal(permissions === null || permissions.has(pdfjs.PermissionFlag.COPY), !protectedReader);
      const entries = await (await pdf.getPage(1)).getAnnotations({ intent: 'display' });
      const annotations = new Map(entries.map((annotation) => [annotation.contentsObj?.str, annotation]));
      const expected = {
        'Legacy C same spelling': [3, 'FitH', 337], 'Legacy action C': [3, 'FitH', 337],
        'Modern B': [2, 'XYZ', 42, 330, 1.25], 'Legacy B': [2, 'XYZ', 42, 330, 1.25], 'Modern D': [4, 'Fit'],
        'Direct B': [2, 'XYZ', 42, 330, 1.25], 'Action B': [2, 'XYZ', 42, 330, 1.25],
        'Direct C same label': [3, 'FitH', 337], 'Chained B': [2, 'XYZ', 42, 330, 1.25],
      };
      for (const [label, value] of Object.entries(expected)) {
        assert.deepEqual(await position(pdf, annotations.get(label).dest), value, label);
      }
      assert.equal(annotations.get('External URI').url, 'https://example.invalid/reference');
      assert.equal(annotations.get('External URI').dest, undefined);
      const bookmark = (await pdf.getOutline()).find(({ title }) => title === 'Kept legacy same spelling');
      assert.deepEqual(await position(pdf, bookmark.dest), [3, 'FitH', 337]);
    } finally { await task.destroy(); }
  });
}
