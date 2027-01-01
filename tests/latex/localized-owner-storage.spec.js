import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { webCopyWithMessages } from '../../src/app/tool-copy.js';

test.skip(process.env.FELLOWERA_PUBLIC_ACCOUNT !== '1' && process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1',
  'Uses an isolated account-enabled workbench.');
test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const api = '/api/latex';
const ownerId = 'localized-storage-owner';
const ownerPath = api + '/projects/' + ownerId;
const checkpointOwner = 'R'.repeat(43);
const committedAt = '2026-11-24T10:05:00.000Z';
const draftSource = 'An independent local draft during the storage review.';
const owner = { id: ownerId, title: 'Owner fixture manuscript', role: 'owner', revision: 3, format: 'yjs-v1', committedAt };
const editor = { ...owner, id: 'localized-storage-editor', title: 'Editor fixture manuscript', role: 'editor' };
const first = { snapshotId: 'retained-one', revision: 1, byteLength: 6_000_001, committedAt };
const next = { snapshotId: 'retained-two', revision: 2, byteLength: 5_000_000, committedAt };
const limitBytes = 50_000_000;
const initialBytes = 47_000_003;
const afterReleaseBytes = initialBytes - first.byteLength;
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const fill = (label, values = {}) => label.replace(/\{([a-z]+)\}/gu, (placeholder, name) => values[name] ?? placeholder);
const copyByLocale = {
  "de": {
    "Checking cloud storage…": "Cloud-Speicher wird geprüft…",
    "Projects owned by this account use {used} of {limit} bytes.": "Projekte, die diesem Konto gehören, belegen {used} von {limit} Byte.",
    "Version {version}": "Version {version}",
    "{bytes} bytes": "{bytes} Byte",
    "Release older version…": "Ältere Version löschen…",
    "The saved contents of version {revision} cannot be recovered after release.": "Der gespeicherte Inhalt von Version {revision} kann nach dem Löschen nicht wiederhergestellt werden.",
    "Permanently release version {revision}": "Version {revision} endgültig löschen",
    "Releasing older version…": "Ältere Version wird gelöscht…",
    "Cloud storage updated.": "Cloud-Speicher wurde aktualisiert.",
    "This project has no older saved versions to release.": "Dieses Projekt enthält keine älteren gespeicherten Versionen, die gelöscht werden können.",
    "Could not access cloud storage for this project. Check your account access.": "Auf den Cloud-Speicher dieses Projekts konnte nicht zugegriffen werden. Prüfen Sie die Zugriffsrechte Ihres Kontos.",
    "The selected version is now current. Open cloud storage again to check older versions.": "Die ausgewählte Version ist jetzt die aktuelle Version. Öffnen Sie den Cloud-Speicher erneut, um ältere Versionen zu prüfen.",
    "Could not confirm cloud storage. Open it again to check space usage.": "Der Cloud-Speicher konnte nicht geprüft werden. Öffnen Sie ihn erneut, um die Speichernutzung zu prüfen."
  },
  "he": {
    "Checking cloud storage…": "בודקים את האחסון בענן…",
    "Projects owned by this account use {used} of {limit} bytes.": "הפרויקטים שבבעלות החשבון הזה משתמשים ב־\u2068{used}\u2069 מתוך \u2068{limit}\u2069 בייט.",
    "Version {version}": "גרסה \u2068{version}\u2069",
    "{bytes} bytes": "{bytes} בתים",
    "Release older version…": "מחיקת גרסה קודמת…",
    "The saved contents of version {revision} cannot be recovered after release.": "לאחר מחיקת גרסה \u2068{revision}\u2069, אי אפשר לשחזר את התוכן שנשמר בה.",
    "Permanently release version {revision}": "מחיקת גרסה \u2068{revision}\u2069 לצמיתות",
    "Releasing older version…": "מוחקים גרסה קודמת…",
    "Cloud storage updated.": "האחסון בענן עודכן.",
    "This project has no older saved versions to release.": "אין בפרויקט הזה גרסאות קודמות שמורות שאפשר למחוק.",
    "Could not access cloud storage for this project. Check your account access.": "לא הצלחנו לגשת לאחסון בענן של הפרויקט הזה. כדאי לבדוק את הרשאות הגישה של החשבון.",
    "The selected version is now current. Open cloud storage again to check older versions.": "הגרסה שנבחרה היא כעת הגרסה הנוכחית. אפשר לפתוח שוב את האחסון בענן כדי לבדוק את הגרסאות הקודמות.",
    "Could not confirm cloud storage. Open it again to check space usage.": "לא הצלחנו לבדוק את האחסון בענן. אפשר לפתוח אותו שוב כדי לבדוק כמה שטח נמצא בשימוש."
  }
};
const checking = 'Checking cloud storage…';
const usage = 'Projects owned by this account use {used} of {limit} bytes.';
const versionName = 'Version {version}';
const versionSize = '{bytes} bytes';
const reviewKey = 'Release older version…';
const warning = 'The saved contents of version {revision} cannot be recovered after release.';
const confirmKey = 'Permanently release version {revision}';
const releasing = 'Releasing older version…';
const updated = 'Cloud storage updated.';
const empty = 'This project has no older saved versions to release.';
const denied = 'Could not access cloud storage for this project. Check your account access.';
const stale = 'The selected version is now current. Open cloud storage again to check older versions.';
const unavailable = 'Could not confirm cloud storage. Open it again to check space usage.';

for (const [locale, expected] of Object.entries(copyByLocale)) {
  test('localizes owner storage release, stale version and local draft preservation in ' + locale, async ({ page, baseURL }) => {
    const regional = JSON.parse(await readFile(new URL('../../src/app/locales/' + locale + '.json', import.meta.url), 'utf8'));
    const { messages } = await webCopyWithMessages(locale, regional);
    const label = key => messages[key] ?? key;
    const number = new Intl.NumberFormat(locale).format;
    const render = (key, values) => fill(expected[key], values);
    const localizedButton = (scope, key, values) => button(scope, render(key, values)).or(button(scope, fill(key, values)));
    const expectCopy = (scope, key, values, exact = true) =>
      expect.soft(scope.getByText(render(key, values), { exact })).toBeVisible({ timeout: 2_000 });
    const initialStorageRead = Promise.withResolvers();
    const firstRelease = Promise.withResolvers();
    let storageReads = 0;
    let nextReadStatus = 200;
    let storage = { usedBytes: initialBytes, limitBytes, olderVersion: first };
    const releases = [];
    const unexpected = [];
    const amount = used => ({ used: number(used), limit: number(limitBytes) });
    const version = value => ({ revision: number(value.revision) });
    function expectCandidate(panel, candidate) {
      const name = render(versionName, { version: number(candidate.revision) });
      const size = render(versionSize, { bytes: number(candidate.byteLength) });
      return expect.soft(panel.getByText(name + ' · ' + size, { exact: false })).toBeVisible({ timeout: 2_000 });
    }

    await page.addInitScript(() => {
      localStorage.setItem('strata.latex.editor-tour.v1', 'complete');
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    });
    await page.routeWebSocket('**' + api + '/rooms/**', socket => {
      unexpected.push('room');
      return socket.close();
    });
    await page.route('**' + api + '/**', async route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (request.method() === 'GET' && pathname === api + '/auth/session') {
        return route.fulfill({ json: { signedIn: true, checkpointOwner } });
      }
      if (request.method() === 'GET' && pathname === api + '/projects') {
        return route.fulfill({ json: { projects: [owner, editor], hasMore: false } });
      }
      if (request.method() === 'GET' && pathname === ownerPath + '/storage') {
        expect(request.headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
        if (++storageReads === 1) await initialStorageRead.promise;
        if (nextReadStatus !== 200) {
          return route.fulfill({ status: nextReadStatus, json: { error: 'fixture-storage-unavailable' } });
        }
        return route.fulfill({ json: storage });
      }
      if (request.method() === 'DELETE' && pathname === ownerPath + '/snapshots/' + first.snapshotId) {
        expect(request.headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
        releases.push({ path: pathname, status: 200 });
        await firstRelease.promise;
        storage = { usedBytes: afterReleaseBytes, limitBytes, olderVersion: next };
        return route.fulfill({ json: storage });
      }
      if (request.method() === 'DELETE' && pathname === ownerPath + '/snapshots/' + next.snapshotId) {
        expect(request.headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
        releases.push({ path: pathname, status: 409 });
        storage = { ...storage, olderVersion: null };
        return route.fulfill({ status: 409, json: { error: 'current-snapshot' } });
      }
      unexpected.push(request.method() + ' ' + pathname);
      return route.abort('blockedbyclient');
    });

    try {
      await page.goto(new URL('latex/?lang=' + locale, baseURL).href);
      await expect(page.locator('html')).toHaveAttribute('dir', locale === 'he' ? 'rtl' : 'ltr');
      await page.getByLabel(label('Choose LaTeX project'), { exact: true }).setInputFiles({
        name: 'Local draft.tex', mimeType: 'text/plain', buffer: Buffer.from('% ' + draftSource + '\n'),
      });
      const source = page.locator('.latex-source .cm-content');
      await expect(source).toContainText(draftSource);
      await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
      const draftIdentity = () => page.evaluate(() => ({
        id: sessionStorage.getItem('strata.latex.last.v1'),
        catalog: localStorage.getItem('strata.latex.projects.v1'),
      }));
      const original = await draftIdentity();
      expect(original.id).toMatch(/^[a-f0-9]{48}$/u);
      const originalLines = await source.locator('.cm-line').allTextContents();

      await button(page, label('Open project list')).click();
      await button(page.getByRole('dialog', { name: label('LaTeX projects'), exact: true }), label('Online projects')).click();
      const account = page.getByRole('dialog', { name: label('Online projects'), exact: true });
      const ownerRow = account.getByRole('listitem').filter({ hasText: owner.title });
      const editorRow = account.getByRole('listitem').filter({ hasText: editor.title });
      const toggle = button(ownerRow, label('Cloud storage'));
      const panel = ownerRow.getByRole('region', { name: label('Cloud storage'), exact: true });
      const loader = account.locator('.loader-message[role="status"]');
      const alert = account.getByRole('alert');
      const review = localizedButton(panel, reviewKey);
      await expect(editorRow).toBeVisible();
      await expect(button(editorRow, label('Cloud storage'))).toHaveCount(0);
      await toggle.click();
      await expect.poll(() => storageReads).toBe(1);
      await expect.soft(loader).toHaveText(render(checking), { timeout: 2_000 });
      initialStorageRead.resolve();
      await expect(panel).toBeVisible();
      await expectCopy(panel, usage, amount(initialBytes));
      await expectCandidate(panel, first);
      await expect(panel.locator('time')).toHaveAttribute('datetime', committedAt);
      await expect.soft(review).toHaveText(render(reviewKey), { timeout: 2_000 });

      await review.click();
      const cancel = button(panel, label('Cancel'));
      const confirmFirst = localizedButton(panel, confirmKey, version(first));
      await expect(cancel).toBeFocused();
      await expectCopy(panel, warning, version(first));
      await expect.soft(confirmFirst).toHaveText(render(confirmKey, version(first)), { timeout: 2_000 });
      await expect.soft(confirmFirst).toHaveAccessibleDescription(render(warning, version(first)), { timeout: 2_000 });
      expect(releases).toEqual([]);
      await cancel.click();
      await expect(review).toBeFocused();
      await expect(confirmFirst).toHaveCount(0);
      expect(releases).toEqual([]);

      await review.click();
      expect(releases).toEqual([]);
      await confirmFirst.click();
      await expect.poll(() => releases.length).toBe(1);
      await expect.soft(loader).toHaveText(render(releasing), { timeout: 2_000 });
      firstRelease.resolve();
      await expect(toggle).toBeFocused();
      await expectCopy(panel, updated);
      await expectCopy(panel, usage, amount(afterReleaseBytes));
      await expectCandidate(panel, next);

      await review.click();
      const confirmNext = localizedButton(panel, confirmKey, version(next));
      await expectCopy(panel, warning, version(next));
      await expect.soft(confirmNext).toHaveText(render(confirmKey, version(next)), { timeout: 2_000 });
      expect(releases).toEqual([{ path: ownerPath + '/snapshots/' + first.snapshotId, status: 200 }]);
      await confirmNext.click();
      await expect.soft(alert).toHaveText(render(stale), { timeout: 2_000 });
      await expect(panel).toHaveCount(0);
      await toggle.click();
      await expect(panel).toBeVisible();
      await expectCopy(panel, empty);
      await expectCopy(panel, usage, amount(afterReleaseBytes));
      await expect(review).toHaveCount(0);

      await toggle.click();
      await expect(panel).toHaveCount(0);
      nextReadStatus = 503;
      await toggle.click();
      await expect.soft(alert).toHaveText(render(unavailable), { timeout: 2_000 });
      await expect(panel).toHaveCount(0);
      nextReadStatus = 403;
      await toggle.click();
      await expect.soft(alert).toHaveText(render(denied), { timeout: 2_000 });
      await expect(panel).toHaveCount(0);

      expect(releases).toEqual([
        { path: ownerPath + '/snapshots/' + first.snapshotId, status: 200 },
        { path: ownerPath + '/snapshots/' + next.snapshotId, status: 409 },
      ]);
      expect(storageReads).toBe(4);
      expect(unexpected).toEqual([]);
      await button(account, label('Close dialog')).click();
      await expect(account).toHaveCount(0);
      await expect(source).toContainText(draftSource);
      await expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');
      expect(await draftIdentity()).toEqual(original);
      expect(await source.locator('.cm-line').allTextContents()).toEqual(originalLines);
    } finally {
      initialStorageRead.resolve();
      firstRelease.resolve();
    }
  });
}

async function openOwnerStorage(page, { delay, sessionConflict = false } = {}) {
  const preview = { count: 1, byteLength: first.byteLength, token: 'a'.repeat(64) };
  const retention = { enabled: false, keepVersions: 3, preview };
  const project = { ...owner, revision: 4 };
  const head = { snapshotId: 'retained-head', revision: project.revision, byteLength: 3_000, committedAt };
  const third = { ...head, snapshotId: 'retained-three', revision: 3 };
  const versions = [head, third, next, first].map(version => ({ ...version, sha256: 'b'.repeat(64), isHead: version === head }));
  let storage = { usedBytes: initialBytes, limitBytes, olderVersion: first, retainedDownloads: true, retention };
  let switched = false;
  const requests = [];

  await page.route('**' + api + '/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === api + '/auth/session') return route.fulfill({ json: {
      signedIn: true, checkpointOwner: switched ? 'S'.repeat(43) : checkpointOwner,
      account: { displayName: switched ? 'Robin' : 'Alex' },
    } });
    if (pathname === api + '/projects') return route.fulfill({ json: { projects: [switched ? editor : project], hasMore: false } });
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
    requests.push(request.method() + ' ' + pathname.slice(ownerPath.length));
    if (request.method() === 'GET' && pathname === ownerPath + '/storage') return route.fulfill({ json: storage });
    if (request.method() === 'GET' && pathname === ownerPath + '/snapshots') {
      return route.fulfill({ json: { projectId: ownerId, headRevision: project.revision, versions, nextBefore: null } });
    }
    const cleanup = request.method() === 'PATCH' && pathname === ownerPath + '/storage';
    if (cleanup) expect(request.postDataJSON()).toEqual({ enabled: true, previewToken: preview.token });
    else expect(request.method() + ' ' + pathname).toBe('DELETE ' + ownerPath + '/snapshots/' + first.snapshotId);
    if (delay) await delay;
    if (sessionConflict) return route.fulfill({ status: 409, json: { error: 'review-session-changed' } });
    versions.pop();
    storage = { ...storage, usedBytes: afterReleaseBytes, olderVersion: next,
      ...(cleanup && { retention: { enabled: true, keepVersions: 3 } }) };
    return route.fulfill({ json: storage });
  });

  await page.goto('latex/?lang=en&view=account');
  const account = page.getByRole('dialog', { name: 'Online projects', exact: true });
  await button(account, 'Cloud storage').click();
  const panel = account.getByRole('region', { name: 'Cloud storage' });
  await expect(panel).toBeVisible();
  return { account, panel, requests, switchAccount: () => { switched = true; } };
}

for (const cleanup of [true, false]) {
  const action = cleanup ? 'automatic cleanup' : 'version release';
  test('keeps keyboard focus and clears obsolete saved versions after delayed ' + action, async ({ page }) => {
    const delay = Promise.withResolvers();
    const { account, panel, requests } = await openOwnerStorage(page, { delay: delay.promise });
    const saved = button(panel, 'Saved versions');
    const old = button(panel, 'Download source ZIP for version 1');
    const review = button(panel, cleanup ? 'Review automatic cleanup…' : reviewKey);
    const confirm = button(panel, cleanup ? 'Enable automatic cleanup' : 'Permanently release version 1');
    const close = button(account, 'Close dialog');
    try {
      await saved.click();
      await expect(old).toBeEnabled();
      await review.press('Enter');
      await button(panel, 'Cancel').press('Enter');
      await expect(old).toBeEnabled();
      await review.press('Enter');
      await confirm.press('Enter');
      await expect.poll(() => requests.length).toBe(3);
      await close.focus();
      await expect(close).toBeFocused();
      delay.resolve();
      await expect(panel).toContainText(updated);
      await expect(close).toBeFocused();
      await expect(old).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(account).toHaveCount(0);
      expect(requests).toEqual(['GET /storage', 'GET /snapshots', cleanup ? 'PATCH /storage' : 'DELETE /snapshots/' + first.snapshotId]);
    } finally {
      delay.resolve();
    }
  });
}

test('confirming a release cancels a pending ZIP and reopening saved versions reads fresh history', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const delay = Promise.withResolvers();
  const { panel, requests } = await openOwnerStorage(page, { delay: delay.promise });
  const pending = Promise.withResolvers();
  await page.route('**' + ownerPath + '/snapshots/' + first.snapshotId, route => {
    if (route.request().method() !== 'GET') return route.fallback();
    pending.resolve(route);
  });
  const saved = button(panel, 'Saved versions');
  const old = button(panel, 'Download source ZIP for version 1');
  try {
    await saved.click();
    await old.click();
    const route = await pending.promise;
    const aborted = page.waitForEvent('requestfailed', request => request === route.request());
    await button(panel, reviewKey).click();
    await button(panel, 'Permanently release version 1').click();
    await aborted;
    await route.fulfill({ status: 404 });
    await expect(old).toHaveCount(0);
    delay.resolve();
    await expect(panel).toContainText(updated);
    await saved.click();
    await expect(button(panel, 'Download source ZIP for version 2')).toBeEnabled();
    await expect(old).toHaveCount(0);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    expect(requests).toEqual(['GET /storage', 'GET /snapshots', 'DELETE /snapshots/' + first.snapshotId, 'GET /snapshots']);
  } finally {
    delay.resolve();
  }
});

test('discards an old cleanup confirmation when a different account returns to the foreground', async ({ page }) => {
  const { account, panel, requests, switchAccount } = await openOwnerStorage(page);
  await expect(page.locator('.workspace-account-trigger').first()).toContainText('Alex');
  await button(panel, 'Review automatic cleanup…').click();
  await expect(button(panel, 'Enable automatic cleanup')).toBeEnabled();
  switchAccount();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  await expect(account).toContainText(editor.title);
  await expect(account).not.toContainText(owner.title);
  await expect(panel).toHaveCount(0);
  await expect(button(account, 'Enable automatic cleanup')).toHaveCount(0);
  expect(requests).toEqual(['GET /storage']);
});

test('closes storage without retrying a cleanup request under a changed session', async ({ page }) => {
  const { account, panel, requests } = await openOwnerStorage(page, { sessionConflict: true });
  await button(panel, 'Review automatic cleanup…').click();
  await button(panel, 'Enable automatic cleanup').click();
  await expect(account.getByRole('alert')).toHaveText(denied);
  await expect(panel).toHaveCount(0);
  expect(requests).toEqual(['GET /storage', 'PATCH /storage']);
});
