import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  // Exercise the real storage modules with a fresh origin and no app-level autosaves.
  await page.route('**/storage-check', route => route.fulfill({ contentType: 'text/html', body: '<title>Local storage</title>' }));
  await page.goto('/storage-check');
});

test('keeps restored documents readable after clearing temporary copies and saving again', async ({ page }) => {
  await page.evaluate(async () => {
    const { createDocumentRefresh } = await import('/src/app/document-refresh.js');
    const refresh = createDocumentRefresh(window, 'storage-check');
    refresh.select('retained', ['retained']);
    const other = new File(['Background'], 'other.txt');
    await refresh.save({ id: 'retained', source: other }, refresh.mark('retained'));
    refresh.select('note', ['retained', 'note']);
    const source = new File(['Before'], 'note.txt', { type: 'text/plain', lastModified: 123456789 });
    const working = new Blob(['Revised'], { type: 'text/plain' });
    await refresh.save({ id: 'note', source, working }, refresh.mark('note'));
  });
  await page.reload();
  const first = await page.evaluate(async () => {
    const { createDocumentRefresh } = await import('/src/app/document-refresh.js');
    const refresh = createDocumentRefresh(window, 'storage-check');
    const record = await refresh.read();
    await refresh.forgetSnapshots();
    const { source, working, retained, id } = record;
    const content = [await source.text(), await working.text(), await retained[0].source.text()];
    const saved = await refresh.save({ id, source, working }, refresh.mark(id));
    return { content, saved };
  });
  expect(first).toEqual({ content: ['Before', 'Revised', 'Background'], saved: true });
  await page.reload();
  const second = await page.evaluate(async () => {
    const { createDocumentRefresh } = await import('/src/app/document-refresh.js');
    const refresh = createDocumentRefresh(window, 'storage-check');
    const { source, working } = await refresh.read();
    return [source.name, source.lastModified, source.type, await source.text(), working.type, await working.text()];
  });
  expect(second).toEqual(['note.txt', 123456789, 'text/plain', 'Before', 'text/plain', 'Revised']);
});

test('reads a local transfer after consuming its single-use key', async ({ page }) => {
  const content = await page.evaluate(async () => {
    const { stageLocalTransfer, takeLocalTransfer } = await import('/src/shared/local-file-transfer.js');
    const file = new File(['name: Example'], 'example.yaml', { type: 'application/yaml' });
    const target = await stageLocalTransfer('yaml', [file], '/');
    const { hash } = new URL(target, location.href);
    const [received] = await takeLocalTransfer('yaml', hash);
    return [received.name, await received.text(), Boolean(await takeLocalTransfer('yaml', hash))];
  });
  expect(content).toEqual(['example.yaml', 'name: Example', false]);
});
