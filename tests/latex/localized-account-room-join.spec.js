import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import * as Y from 'yjs';
import { webCopyWithMessages } from '../../src/app/tool-copy.js';
import { putProject } from '../../src/latex/project.js';

test.skip(process.env.FELLOWERA_PUBLIC_ACCOUNT !== '1',
  'Uses an isolated account-enabled workbench.');
test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const accountBase = '/api/latex';
const projectId = 'localized-room-admission-fixture';
const projectPath = accountBase + '/projects/' + projectId;
const checkpointOwner = 'c'.repeat(43);
const initialSource = 'Original browser draft, before the room refusal.';
const savedSource = 'Exact bytes from this project’s last confirmed version.';
const title = 'Shared field notebook';
const button = (scope, label) => scope.getByRole('button', { name: label, exact: true });
const localeCases = [
  { locale: 'de', direction: 'ltr', projectRole: 'editor',
    checking: 'Ihr FellowEra-Konto wird geprüft…',
    joining: 'Verbindung zur Live-Zusammenarbeit wird hergestellt…',
    refused: 'Beitritt zur Live-Zusammenarbeit fehlgeschlagen. Versuchen Sie es erneut oder öffnen Sie eine lokale Kopie.',
    copying: 'Lokale Kopie wird geöffnet…' },
  { locale: 'he', direction: 'rtl', projectRole: 'owner',
    checking: 'בודקים את חשבון \u2068FellowEra\u2069 שלך…',
    joining: 'מצטרפים לעריכה משותפת…',
    refused: 'לא הצלחנו להצטרף לעריכה המשותפת. אפשר לנסות שוב או לפתוח עותק מקומי.',
    copying: 'פותחים עותק מקומי…' },
];

function savedSnapshot() {
  const doc = new Y.Doc();
  try {
    putProject(doc, { title, main: 'main.tex', files: { 'main.tex': '% ' + savedSource + '\n' } });
    return Buffer.from(Y.encodeStateAsUpdate(doc));
  } finally { doc.destroy(); }
}

for (const { locale, direction, projectRole, checking, joining, refused, copying } of localeCases) {
  test('localizes account catalog wait, room refusal and local copy in ' + locale, async ({ page, baseURL }) => {
    const regional = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const { messages } = await webCopyWithMessages(locale, regional);
    const label = key => messages[key] ?? key;
    const project = { id: projectId, title, role: projectRole, revision: 2, format: 'yjs-v1',
      committedAt: '2026-12-08T01:00:00.000Z' };
    const payload = savedSnapshot();
    const catalogResponse = Promise.withResolvers();
    const snapshotResponse = Promise.withResolvers();
    const rooms = [];
    let syncStarts = 0;
    let catalogReads = 0;
    let snapshotReads = 0;
    const unexpected = [];
    await page.addInitScript(() => {
      localStorage.setItem('strata.latex.editor-tour.v1', 'complete');
      // Account fixture transport is reachable on loopback regardless of the isolated host advisory.
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    });
    await page.routeWebSocket('**' + accountBase + '/rooms/' + projectId, socket => {
      rooms.push(socket);
      socket.onMessage(message => {
        if (Buffer.isBuffer(message) && message[0] === 0 && message[1] === 0) syncStarts++;
      });
    });
    await page.route('**' + accountBase + '/**', async route => {
      const request = route.request();
      const { pathname, searchParams } = new URL(request.url());
      if (request.method() !== 'GET') {
        unexpected.push(request.method() + ' ' + pathname);
        return route.abort('blockedbyclient');
      }
      if (pathname === accountBase + '/auth/session') {
        if (searchParams.get('recipient-invitations') === '1') {
          expect(searchParams.get('include')).toBe('checkpoint-owner');
          catalogReads++;
          await catalogResponse.promise;
        }
        return route.fulfill({ json: { signedIn: true, checkpointOwner } });
      }
      if (pathname === accountBase + '/projects') return route.fulfill({ json: { projects: [project], hasMore: false } });
      if (pathname === projectPath + '/membership' && searchParams.get('include') === 'room-admission') {
        expect(request.headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
        return route.fulfill({ json: { version: 1, roomAdmission: 'unknown' } });
      }
      if (pathname === projectPath + '/snapshot') {
        expect(request.headers()['x-strata-expected-revision']).toBe(String(project.revision));
        snapshotReads++;
        await snapshotResponse.promise;
        return route.fulfill({ body: payload, headers: {
          'Content-Type': 'application/vnd.strata.yjs-update',
          'X-Strata-Project-Revision': String(project.revision),
          'X-Strata-Snapshot-Bytes': String(payload.length),
          'Access-Control-Expose-Headers': 'X-Strata-Project-Revision, X-Strata-Snapshot-Bytes',
        } });
      }
      unexpected.push(request.method() + ' ' + pathname);
      return route.abort('blockedbyclient');
    });

    try {
      await page.goto(new URL('latex/?lang=' + locale, baseURL).href);
      await expect(page.locator('html')).toHaveAttribute('dir', direction);
      await page.getByLabel(label('Choose LaTeX project'), { exact: true }).setInputFiles({
        name: 'Original draft.tex', mimeType: 'text/plain', buffer: Buffer.from('% ' + initialSource + '\n'),
      });
      const editor = page.locator('.latex-source .cm-content');
      await expect(editor).toContainText(initialSource);
      await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
      const draftState = () => page.evaluate(() => ({
        id: sessionStorage.getItem('strata.latex.last.v1'),
        projects: JSON.parse(localStorage.getItem('strata.latex.projects.v1') ?? '[]').map(project => project.id),
      }));
      const before = await draftState();
      expect(before.id).toMatch(/^[a-f0-9]{48}$/u);
      expect(before.projects).toEqual([before.id]);

      await button(page, label('Open project list')).click();
      await button(page.getByRole('dialog', { name: label('LaTeX projects'), exact: true }), label('Online projects')).click();
      const account = page.getByRole('dialog', { name: label('Online projects'), exact: true });
      const status = account.locator('.loader-message[role="status"]');
      await expect(account).toBeVisible();
      await expect.soft(status).toHaveText(checking, { timeout: 3_000 });
      catalogResponse.resolve();

      await expect(account.getByText(title, { exact: true })).toBeVisible();
      await button(account, label('Open online')).click();
      await expect.poll(() => syncStarts).toBe(1);
      expect(rooms).toHaveLength(1);
      await expect.soft(status).toHaveText(joining, { timeout: 3_000 });
      await rooms[0].close();
      await expect.soft(account.getByRole('alert')).toHaveText(refused, { timeout: 5_000 });
      await expect(editor).toContainText(initialSource);
      expect(await draftState()).toEqual(before);
      await expect(page.locator('.latex-account-room-status')).toHaveCount(0);

      await button(account, label('Open a local copy')).click();
      await expect.poll(() => snapshotReads).toBe(1);
      await expect.soft(status).toHaveText(copying, { timeout: 3_000 });
      snapshotResponse.resolve();

      await expect(account).toBeHidden();
      await expect(editor).toContainText(savedSource);
      await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
      const after = await draftState();
      expect(after.id).toMatch(/^[a-f0-9]{48}$/u);
      expect(after.id).not.toBe(before.id);
      expect(after.projects.toSorted()).toEqual([before.id, after.id].toSorted());
      expect(snapshotReads).toBe(1);
      expect(rooms).toHaveLength(1);
      expect(catalogReads).toBeGreaterThanOrEqual(1);
      expect(unexpected).toEqual([]);
    } finally {
      catalogResponse.resolve();
      snapshotResponse.resolve();
    }
  });
}
