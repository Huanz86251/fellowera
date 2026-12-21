import { expect, test } from '@playwright/test';

const button = (page, name) => page.getByRole('button', { name, exact: true });

test('expires abandoned local transfers and clears only transfer and recovery copies with confirmation', async ({ page }) => {
  // Simulate browsers that expose BroadcastChannel but disallow opening it.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'BroadcastChannel', { value: class {
      constructor() { throw new DOMException('Unavailable', 'SecurityError'); }
    } });
  });
  await page.goto('./?lang=en');
  await page.locator('input[type=file]').first().waitFor({ state: 'attached' });
  const { expired, recent } = await page.evaluate(async () => {
    const now = Date.now();
    const expired = 'fellowera:document-refresh:' + (now - 90_000_000) + ':expired';
    const recent = 'fellowera:document-refresh:' + (now - 90_000_000) + ':active';
    function seed(name, store, values) {
      return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onerror = () => reject(request.error);
        request.onupgradeneeded = () => request.result.createObjectStore(store);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction(store, 'readwrite');
          for (const [key, value] of values) transaction.objectStore(store).put(value, key);
          transaction.oncomplete = () => { db.close(); resolve(); };
          transaction.onabort = () => reject(transaction.error);
        };
      });
    }
    const file = new File(['local sample'], 'local.txt');
    await seed('fellowera-latex-import', 'files', [
      [String(now - 370_000) + '-' + crypto.randomUUID(), file],
      [String(now) + '-' + crypto.randomUUID() + ':office', [file]],
    ]);
    await seed(expired, 'document', [['source', file], ['state', { savedAt: now - 89_000_000 }]]);
    await seed(recent, 'document', [['source', file], ['state', { savedAt: now }]]);
    await seed('retained-projects', 'drafts', [['project', file]]);
    localStorage.setItem('keep-draft', 'untouched');
    return { expired, recent };
  });
  const inventory = () => page.evaluate(async ({ expired, recent }) => {
    const names = (await indexedDB.databases()).map(({ name }) => name);
    function records(name, store) {
      if (!names.includes(name)) return 0;
      return new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const result = db.transaction(store).objectStore(store).count();
          result.onsuccess = () => { db.close(); resolve(result.result); };
          result.onerror = () => reject(result.error);
        };
      });
    }
    return {
      expired: names.includes(expired), recent: names.includes(recent),
      transfers: await records('fellowera-latex-import', 'files'),
      projects: await records('retained-projects', 'drafts'),
      draft: localStorage.getItem('keep-draft'),
    };
  }, { expired, recent });

  await page.goto('./#temporary-copies');
  const open = button(page, 'Clear temporary copies');
  await expect(open).toBeVisible();
  const current = { expired: false, recent: true, transfers: 1, projects: 1, draft: 'untouched' };
  await expect.poll(inventory).toEqual(current);
  await open.click();
  await button(page, 'Cancel').click();
  expect(await inventory()).toEqual(current);
  await open.click();
  await button(page, 'Delete').click();
  await expect(page.getByText('Temporary copies cleared.')).toBeVisible();
  expect(await inventory()).toEqual({ ...current, recent: false, transfers: 0 });
  await button(page, 'Done').click();
  await expect(open).not.toBeVisible();
});
