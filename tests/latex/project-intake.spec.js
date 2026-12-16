import { test, expect } from '@playwright/test';

test('shows measured project file intake, keeps selection order, and retries or cancels a read', async ({ page, baseURL }) => {
  const site = new URL(baseURL).origin;
  await page.route('**/api/latex/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname !== '/api/latex/auth/session' || route.request().method() !== 'GET') return route.abort();
    return route.fulfill({ json: { signedIn: false }, headers: {
      'access-control-allow-origin': site, 'access-control-allow-credentials': 'true',
    } });
  });
  await page.addInitScript(() => {
    const stream = Blob.prototype.stream;
    const arrayBuffer = Blob.prototype.arrayBuffer;
    const reads = {};
    let retryReads = 0;
    window.projectFileReads = { reads, retries: () => retryReads };
    Blob.prototype.stream = function () {
      if (!(this instanceof File)) return stream.call(this);
      if (this.name === 'retry.dat' && ++retryReads === 1) {
        return new ReadableStream({ start: (controller) => controller.error(new DOMException('Temporarily unavailable', 'NotReadableError')) });
      }
      if (this.name !== 'measure.dat' && this.name !== 'cancel.dat') return stream.call(this);
      const file = this;
      const gates = [Promise.withResolvers(), Promise.withResolvers()];
      const receipt = reads[file.name] = { release: (part) => gates[part].resolve(), canceled: false, startedAt: performance.now() };
      let next = 0;
      return new ReadableStream({
        async pull(controller) {
          const part = next++;
          if (part === gates.length) { controller.close(); return; }
          await gates[part].promise;
          if (receipt.canceled) return;
          const length = file.size / gates.length;
          const bytes = await arrayBuffer.call(file.slice(part * length, (part + 1) * length));
          if (!receipt.canceled) controller.enqueue(new Uint8Array(bytes));
        },
        cancel() {
          receipt.canceled = true;
          for (const gate of gates) gate.resolve();
        },
      });
    };
  });

  await page.goto('latex/?lang=en');
  const templates = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  await templates.getByRole('radio', { name: 'Blank document', exact: true }).check();
  await templates.getByRole('button', { name: 'Create project', exact: true }).click();
  const rail = page.locator('.latex-rail');
  const add = rail.getByRole('button', { name: 'Add files', exact: true });
  const row = (name) => rail.getByRole('button', { name, exact: true });
  const progress = rail.getByRole('progressbar');
  const activity = rail.locator('.latex-project-file-activity');
  const text = (name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('% Input for file intake.\n') });
  const asset = (name) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.alloc(1024 * 1024, 27) });

  async function pick(files) {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), add.click()]);
    await chooser.setFiles(files);
  }

  const first = text('batch-first.tex');
  const measured = asset('measure.dat');
  const total = first.buffer.length + measured.buffer.length;
  await pick([first, measured]);
  await expect(activity.getByRole('status')).toHaveText('Reading 2 of 2');
  await expect.poll(() => progress.evaluate((node) => node.value)).toBe(first.buffer.length / total);
  await expect(row(first.name)).toHaveCount(0);

  const later = text('picked-later.tex');
  await pick([later]);
  await expect(activity.getByText('Files queued: 1', { exact: true })).toBeVisible();
  await expect(row(later.name)).toHaveCount(0);
  await page.waitForFunction(() => performance.now() - window.projectFileReads.reads['measure.dat'].startedAt >= 100);
  await page.evaluate(() => window.projectFileReads.reads['measure.dat'].release(0));
  await expect.poll(() => progress.evaluate((node) => node.value)).toBe((first.buffer.length + measured.buffer.length / 2) / total);
  await expect(row(first.name)).toHaveCount(0);
  await page.evaluate(() => window.projectFileReads.reads['measure.dat'].release(1));
  await expect(row(first.name)).toBeVisible();
  await expect(row(measured.name)).toBeVisible();
  await expect(row(later.name)).toBeVisible();
  await expect(progress).toHaveCount(0);

  await pick([asset('retry.dat')]);
  await expect(activity.getByRole('alert')).toHaveText('Could not read this file retry.dat');
  await expect(row('retry.dat')).toHaveCount(0);
  await activity.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
  await expect(row('retry.dat')).toBeVisible();
  await expect(add).toBeFocused();
  expect(await page.evaluate(() => window.projectFileReads.retries())).toBe(2);

  await pick([text('cancel-with-batch.tex'), asset('cancel.dat')]);
  await expect(activity.getByRole('status')).toHaveText('Reading 2 of 2');
  await pick([text('after-cancel.tex')]);
  await expect(activity.getByText('Files queued: 1', { exact: true })).toBeVisible();
  await activity.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
  await expect(row('after-cancel.tex')).toBeVisible();
  expect(await page.evaluate(() => window.projectFileReads.reads['cancel.dat'].canceled)).toBe(true);
  await expect(row('cancel-with-batch.tex')).toHaveCount(0);
  await expect(row('cancel.dat')).toHaveCount(0);
  await expect(activity).toHaveCount(0);
  await expect(add).toBeFocused();
});
