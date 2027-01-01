import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { maxRoomUpdateBytes } from '../../src/latex/accountRoomLimits.js';
import { privateAssetUploadPartBytes } from '../../src/latex/privateAssetReference.js';

test.skip(process.env.FELLOWERA_PUBLIC_ACCOUNT !== '1' && process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1',
  'Uses an isolated account workbench.');
test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const api = '/api/latex';
const creation = api + '/projects/private-creation/';
const checkpointOwner = 'Q'.repeat(43);
const stageId = '7ac2f80b-2e40-4013-9123-ca649444846e';
const uploadId = 'create-9e83717c-8b1c-45be-a12e-f0e1e6295087';
const upload = api + '/payload/uploads/' + uploadId;
const progressPath = api + '/private-upload-progress/' + uploadId + '/';
const projectId = 'private-share-quota-fixture';
const path = 'dataset.bin';
const main = 'main.tex';
const marker = 'Local source stays open during the cloud copy.';
const shortened = '% ' + marker + '\n';
const original = shortened + '\n';
const assetBytes = maxRoomUpdateBytes + 1;
const totalLimit = 100_000_000;
const baselineUsage = totalLimit - assetBytes - Buffer.byteLength(shortened);
const unaffirmed = 'Could not confirm the cloud copy. You can retry the same request.';
const hash = value => createHash('sha256').update(value).digest('hex');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const shareDialog = page => page.getByRole('dialog', { name: 'Share project', exact: true });
const createButton = page => button(shareDialog(page), 'Create cloud copy');
const sourceEditor = page => page.locator('.latex-source .cm-content');
const saved = page => page.locator('.latex-local');
const readActive = page => page.evaluate(() => ({
  id: sessionStorage.getItem('strata.latex.last.v1'),
  catalog: localStorage.getItem('strata.latex.projects.v1'),
}));

let fixtureZip;
const assetPin = { path, kind: 'asset', bytes: assetBytes, sha256: hash(Buffer.alloc(assetBytes, 42)) };
const textPin = source => ({ path: main, kind: 'text', bytes: Buffer.byteLength(source), sha256: hash(source) });

async function openLocal(page, baseURL) {
  await page.addInitScript(() => {
    localStorage.setItem('strata.latex.editor-tour.v1', 'complete');
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });
  if (!fixtureZip) {
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add(main, new TextReader(original));
    await writer.add(path, new Uint8ArrayReader(new Uint8Array(assetBytes).fill(42)));
    fixtureZip = Buffer.from(await writer.close());
  }
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  await page.getByLabel('Choose LaTeX project', { exact: true }).setInputFiles({
    name: 'Quota fixture.zip', mimeType: 'application/zip', buffer: fixtureZip,
  });
  await expect(sourceEditor(page)).toContainText(marker);
  await expect(saved(page)).toHaveAttribute('data-save-state', 'saved');
  const active = await readActive(page);
  expect(active.id).toMatch(/^[a-f0-9]{48}$/u);
  return active;
}

function usage(detachedPendingBytes) {
  return {
    currentBytes: 0, historyBytes: 0, workingBytes: 0, unrootedBytes: 0, detachedPendingBytes,
    detachedExpiredBytes: 0, pendingReleaseBytes: baselineUsage, totalBytes: baselineUsage + detachedPendingBytes,
    totalLimitBytes: totalLimit, longTermLimitBytes: 50_000_000, keptBytes: 0, nominatedProjectId: null,
    policyEnabled: true, releaseCoverage: 'complete', projects: [],
  };
}

async function mockAccount(page, { rejectReserve, immediateCommit = false, resumeUpload = false, loseCommitReply = false }) {
  const trace = { reserve: [], commit: [], uploads: [], confirmations: 0, quotaReads: [], unknown: [], completed: null,
    privateProjectCreation: true };
  let sessionOwner = checkpointOwner;
  trace.setSessionOwner = owner => { sessionOwner = owner; };
  let stageBound;
  let confirmed = false;
  const receivedParts = new Map();
  let assembled = false;
  let interrupted = false;
  let lookupLost = false;
  if (resumeUpload) trace.parts = [];
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
  const quotaError = route => route.fulfill({ status: 507, json: { error: 'account-quota-limit' } });
  await page.routeWebSocket('**' + api + '/rooms/**', socket => {
    trace.unknown.push('WebSocket');
    return socket.close();
  });
  await page.route('**' + api + '/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    const headers = request.headers();
    const sameOwner = () => expect(headers['x-strata-checkpoint-owner']).toBe(sessionOwner);
    if (method === 'GET' && pathname === api + '/auth/session') {
      return route.fulfill({ json: { signedIn: true, checkpointOwner: sessionOwner,
        privateProjectCreation: trace.privateProjectCreation, projectQuotaAvailable: true } });
    }
    if (method === 'GET' && pathname === api + '/projects') {
      return route.fulfill({ json: { hasMore: false, projects: [] } });
    }
    if (method === 'GET' && pathname === api + '/project-quota') {
      sameOwner();
      const state = usage(stageBound ? assetBytes : 0);
      trace.quotaReads.push(state);
      return route.fulfill({ json: state });
    }
    if (method === 'POST' && pathname === creation + 'reserve') {
      sameOwner();
      const operation = headers['idempotency-key'];
      const { manifest } = request.postDataJSON();
      expect(operation).toMatch(/^[a-f0-9]{48}$/u);
      expect(manifest.files).toHaveLength(2);
      expect(manifest.main).toBe(main);
      expect(manifest.files.find(file => file.path === path)).toEqual(assetPin);
      trace.reserve.push({ operation, manifest });
      const rejected = rejectReserve && baselineUsage + manifest.files.reduce((n, file) => n + file.bytes, 0) > totalLimit;
      if (rejected) return quotaError(route);
      if (stageBound) {
        expect({ operation, manifest }).toEqual(stageBound);
      } else stageBound = { operation, manifest };
      return route.fulfill({ json: { stageId, expiresAt, status: trace.completed ? 'committed' : 'reserved',
        uploads: trace.completed ? [] : [{ ...assetPin, uploadId, ...(confirmed && { ready: true }) }] } });
    }
    if (method === 'GET' && pathname.startsWith(progressPath)) {
      // A slow upload can reach the first poll before any bytes are reported.
      sameOwner();
      expect(stageBound).toBeTruthy();
      expect(pathname.slice(progressPath.length)).toMatch(/^[a-f0-9]{48}$/u);
      return route.fulfill({ status: 204 });
    }
    if (method === 'GET' && pathname === upload + '/parts') {
      sameOwner();
      if (resumeUpload && interrupted && !lookupLost) {
        lookupLost = true;
        return route.abort('connectionreset');
      }
      return resumeUpload ? route.fulfill({ json: { complete: assembled,
        parts: assembled ? [] : [...receivedParts].map(([index, sha256]) => ({ index, sha256 })) } }) : route.fulfill({ status: 404 });
    }
    if (resumeUpload && method === 'PUT' && pathname.startsWith(upload + '/parts/')) {
      sameOwner();
      const index = Number(pathname.split('/').at(-1));
      expect([0, 1]).toContain(index);
      const bytes = request.postDataBuffer();
      const length = Math.min(privateAssetUploadPartBytes, assetBytes - index * privateAssetUploadPartBytes);
      expect(bytes?.byteLength).toBe(length);
      const digest = hash(Buffer.alloc(length, 42));
      expect(headers['content-type']).toContain('sha256=' + digest);
      trace.parts.push({ index, length });
      if (index === 1 && !interrupted) {
        interrupted = true;
        return route.abort('connectionreset');
      }
      receivedParts.set(index, digest);
      return route.fulfill({ status: 204 });
    }
    if (resumeUpload && method === 'POST' && pathname === upload + '/parts') {
      sameOwner();
      expect([...receivedParts.keys()]).toEqual([0, 1]);
      assembled = true;
      return route.fulfill({ status: 204 });
    }
    if (method === 'PUT' && pathname === upload) {
      sameOwner();
      expect(stageBound).toBeTruthy();
      const bytes = request.postDataBuffer();
      expect(bytes?.length).toBe(assetBytes);
      expect(hash(bytes)).toBe(assetPin.sha256);
      trace.uploads.push(bytes.length);
      return route.fulfill({ status: 204 });
    }
    if (method === 'POST' && pathname === upload + '/confirm') {
      sameOwner();
      if (resumeUpload && !assembled) return route.fulfill({ status: 409 });
      if (!resumeUpload) expect(trace.uploads).toEqual([assetBytes]);
      trace.confirmations++;
      confirmed = true;
      return route.fulfill({ json: { kind: 'private-asset-v1', assetId: uploadId, sha256: assetPin.sha256, bytes: assetBytes } });
    }
    if (method === 'POST' && pathname === creation + 'commit') {
      sameOwner();
      const operation = headers['idempotency-key'];
      const body = request.postDataJSON();
      expect(operation).toBe(stageBound.operation);
      expect(body.stageId).toBe(stageId);
      expect(body.texts.map(({ text }) => textPin(text))).toEqual(stageBound.manifest.files.filter(file => file.kind === 'text'));
      expect(confirmed).toBe(true);
      trace.commit.push({ operation, body });
      if (!immediateCommit && !rejectReserve && trace.commit.length === 1) return quotaError(route);
      trace.completed ??= { projectId, title: stageBound.manifest.title, role: 'owner', revision: 1 };
      if (loseCommitReply && trace.commit.length === 1) return route.abort('connectionreset');
      if (!immediateCommit && !rejectReserve && trace.commit.length === 2) return route.abort('connectionreset');
      return route.fulfill({ status: 201, json: trace.completed });
    }
    if (method === 'GET' && pathname === api + '/projects/' + projectId + '/invitations') {
      sameOwner();
      return route.fulfill({ json: { invitations: [], emailDeliveryEnabled: false } });
    }
    if (method === 'GET' && pathname === api + '/projects/' + projectId + '/sharing') {
      sameOwner();
      return route.fulfill({ json: { members: [], links: [] } });
    }
    trace.unknown.push(method + ' ' + pathname);
    return route.abort('blockedbyclient');
  });
  return trace;
}

async function share(page, action = 'Create cloud copy') {
  await button(page, 'Share project').click();
  await expect(button(shareDialog(page), action)).toBeEnabled();
}

async function quotaRejection(page, trace, local, detached) {
  const dialog = shareDialog(page);
  // The alert may describe either currently full storage or this prospective request.
  await expect(dialog.getByRole('alert')).toContainText('100 MB storage limit');
  await expect(dialog.getByText(unaffirmed, { exact: true })).toHaveCount(0);
  expect(await readActive(page)).toEqual(local);
  const shortcut = button(dialog, 'Online projects');
  await expect.soft(shortcut).toBeVisible({ timeout: 2_000 });
  if (await shortcut.isVisible()) {
    await shortcut.click();
  } else {
    // Keep the old baseline running past the missing shortcut to test the actual retry.
    await button(dialog, 'Close dialog').click();
    await button(page, 'Open project list').click();
    await button(page.getByRole('dialog', { name: 'LaTeX projects', exact: true }), 'Online projects').click();
  }
  await expect(dialog).toHaveCount(0);
  const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
  const plan = catalog.getByRole('region', { name: 'Account storage plan', exact: true });
  await button(plan, 'Account storage plan').click();
  expect(trace.quotaReads.at(-1)).toEqual(usage(detached));
  const total = new Intl.NumberFormat('en').format(baselineUsage + detached);
  await expect(plan).toContainText(total + ' of 100,000,000 bytes counted');
  await expect(plan.getByText('Uploads and reservations', { exact: true })).toHaveCount(detached ? 1 : 0);
  await button(catalog, 'Close dialog').click();
  await expect(catalog).toHaveCount(0);
  await expect(sourceEditor(page)).toContainText(marker);
  expect(await readActive(page)).toEqual(local);
}

async function removeFinalLineBreak(page) {
  const source = sourceEditor(page);
  const lines = source.locator('.cm-line');
  await source.click();
  await source.press('Control+a');
  await page.keyboard.insertText(shortened);
  await expect(lines).toHaveText(shortened.split('\n'));
  await expect(saved(page)).toHaveAttribute('data-save-state', 'saved');
  await expect(source).toContainText(marker);
  return lines.allTextContents();
}

async function inspectSuccessfulCopy(page, trace, local, editedLines) {
  await expect(shareDialog(page).getByLabel('Invite by email', { exact: false })).toBeVisible();
  expect(trace.completed?.projectId).toBe(projectId);
  await button(shareDialog(page), 'Close dialog').click();
  await expect(sourceEditor(page)).toContainText(marker);
  expect(await readActive(page)).toEqual(local);
  expect(await sourceEditor(page).locator('.cm-line').allTextContents()).toEqual(editedLines);
  expect(trace.uploads).toEqual([assetBytes]);
  expect(trace.confirmations).toBe(1);
  expect(trace.unknown).toEqual([]);
}

test('a definite private-copy reserve quota refusal opens account storage and lets a shorter draft start a new operation', async ({ page, baseURL }) => {
  const trace = await mockAccount(page, { rejectReserve: true });
  const local = await openLocal(page, baseURL);
  await share(page);
  await createButton(page).click();
  await quotaRejection(page, trace, local, 0);
  expect(trace.reserve).toHaveLength(1);
  expect(trace.reserve[0].manifest.files.find(file => file.path === main)).toEqual(textPin(original));
  expect(trace.commit).toEqual([]);
  expect(trace.uploads).toEqual([]);
  expect(trace.confirmations).toBe(0);

  const edited = await removeFinalLineBreak(page);
  await share(page);
  await createButton(page).click();
  await expect.poll(() => trace.reserve.length).toBe(2);
  const [refused, fresh] = trace.reserve;
  expect(fresh.operation).not.toBe(refused.operation);
  expect(fresh.manifest.files.find(file => file.path === main)).toEqual(textPin(shortened));
  await inspectSuccessfulCopy(page, trace, local, edited);
  expect(trace.commit).toEqual([{ operation: fresh.operation, body: { stageId, texts: [{ path: main, text: shortened }] } }]);
});

test('an exact commit refusal keeps confirmed parts and a lost later receipt replays the same staged cloud copy', async ({ page, baseURL }) => {
  const trace = await mockAccount(page, { rejectReserve: false });
  const local = await openLocal(page, baseURL);
  await share(page);
  await createButton(page).click();
  await quotaRejection(page, trace, local, assetBytes);
  expect(trace.uploads).toEqual([assetBytes]);
  expect(trace.confirmations).toBe(1);
  expect(trace.reserve).toHaveLength(1);
  expect(trace.commit).toEqual([{ operation: trace.reserve[0].operation, body: { stageId, texts: [{ path: main, text: original }] } }]);
  expect(trace.completed).toBeNull();

  const edited = await removeFinalLineBreak(page);
  await share(page);
  await createButton(page).click();
  await expect(shareDialog(page).getByRole('alert')).toHaveText(unaffirmed);
  await expect(button(shareDialog(page), 'Online projects')).toHaveCount(0);
  expect(trace.completed?.projectId).toBe(projectId);
  expect(trace.reserve).toEqual([trace.reserve[0], trace.reserve[0]]);
  expect(trace.commit).toEqual([trace.commit[0], trace.commit[0]]);

  await createButton(page).click();
  await inspectSuccessfulCopy(page, trace, local, edited);
  expect(trace.reserve).toEqual([trace.reserve[0], trace.reserve[0], trace.reserve[0]]);
  expect(trace.commit).toEqual([trace.commit[0], trace.commit[0], trace.commit[0]]);
});

test('shows measured attachment progress before creating the cloud copy', async ({ page, baseURL }, testInfo) => {
  const trace = await mockAccount(page, { immediateCommit: true });
  const release = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const read = 2 * 1024 * 1024;
  let transferId;
  await page.route('**' + upload, async route => {
    transferId = /^application\/octet-stream; transfer=([a-f0-9]{48})$/u.exec(route.request().headers()['content-type'])?.[1];
    expect(transferId).toBeDefined();
    entered.resolve();
    await release.promise;
    return route.fallback();
  });
  await page.route('**' + progressPath + '*', route => {
    expect(route.request().method()).toBe('GET');
    expect(route.request().url().endsWith('/' + transferId)).toBe(true);
    expect(route.request().headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
    return route.fulfill({ json: { value: read } });
  });
  const local = await openLocal(page, baseURL);
  await share(page);
  try {
    await createButton(page).click();
    await entered.promise;
    const dialog = shareDialog(page);
    const meter = dialog.getByRole('progressbar', { name: 'Uploading attachments' });
    await expect(meter).toHaveAttribute('value', String(read / assetBytes));
    await expect(meter).toHaveAttribute('aria-valuetext', /^25%/u);
    await expect(button(dialog, 'Cancel upload')).toBeEnabled();
    expect(trace.confirmations).toBe(0);
    expect(trace.commit).toEqual([]);
    const screenshot = testInfo.outputPath('attachment-upload-progress.png');
    await dialog.screenshot({ path: screenshot });
    await testInfo.attach('attachment-upload-progress', { path: screenshot, contentType: 'image/png' });
  } finally { release.resolve(); }
  await inspectSuccessfulCopy(page, trace, local, original.split('\n'));
});

test('resumes only the unfinished part of an interrupted private cloud copy', async ({ page, baseURL }) => {
  const trace = await mockAccount(page, { immediateCommit: true, resumeUpload: true });
  const local = await openLocal(page, baseURL);
  await share(page);
  await createButton(page).click();
  await expect(shareDialog(page).getByRole('alert')).toHaveText(unaffirmed);
  expect(trace.confirmations).toBe(0);
  expect(trace.commit).toEqual([]);

  await createButton(page).click();
  await expect(shareDialog(page).getByRole('alert')).toHaveText(unaffirmed);
  expect(trace.parts.map(({ index }) => index)).toEqual([0, 1]);
  expect(trace.uploads).toEqual([]);
  await createButton(page).click();
  await expect(shareDialog(page).getByLabel('Invite by email', { exact: false })).toBeVisible();
  expect(trace.confirmations).toBe(1);
  expect(trace.parts).toEqual([
    { index: 0, length: privateAssetUploadPartBytes },
    { index: 1, length: assetBytes - privateAssetUploadPartBytes },
    { index: 1, length: assetBytes - privateAssetUploadPartBytes },
  ]);
  expect(trace.reserve).toEqual([trace.reserve[0], trace.reserve[0], trace.reserve[0]]);
  expect(trace.commit[0].operation).toBe(trace.reserve[0].operation);
  expect(trace.uploads).toEqual([]);
  expect(trace.unknown).toEqual([]);
  await button(shareDialog(page), 'Close dialog').click();
  expect(await readActive(page)).toEqual(local);
});

async function interruptedCopy(page, baseURL, loseCommitReply = false) {
  const trace = await mockAccount(page, { immediateCommit: true, resumeUpload: true, loseCommitReply });
  const local = await openLocal(page, baseURL);
  await share(page);
  await createButton(page).click();
  await expect(shareDialog(page).getByRole('alert')).toHaveText(unaffirmed);
  expect(trace.parts.map(({ index }) => index)).toEqual([0, 1]);
  expect(trace.commit).toEqual([]);
  return { trace, local };
}

test('a tab reload resumes the same staged cloud copy and replays its lost creation reply', async ({ page, baseURL }) => {
  const { trace, local } = await interruptedCopy(page, baseURL, true);
  const stored = await page.evaluate(() => Object.entries(sessionStorage)
    .filter(([key]) => key.startsWith('strata.latex.private-copy-resume.v1/')));
  expect(stored).toHaveLength(1);
  expect(stored[0][0]).toMatch(/\/[a-f0-9]{64}$/u);
  expect(stored[0].join(' ')).not.toContain(checkpointOwner);
  expect(JSON.parse(stored[0][1])).toEqual({ operationId: trace.reserve[0].operation,
    manifestDigest: expect.stringMatching(/^[a-f0-9]{64}$/u), resumable: true });

  await page.reload();
  await expect(sourceEditor(page)).toContainText(marker);
  await share(page, 'Continue cloud copy');
  const continueCopy = () => button(shareDialog(page), 'Continue cloud copy').click();
  await continueCopy();
  await expect(shareDialog(page).getByRole('alert')).toHaveText(unaffirmed);
  expect(trace.parts.map(({ index }) => index)).toEqual([0, 1]);
  expect(trace.uploads).toEqual([]);
  await continueCopy();
  await expect(shareDialog(page).getByRole('alert')).toHaveText(unaffirmed);
  expect(trace.completed?.projectId).toBe(projectId);
  expect(trace.parts.map(({ index }) => index)).toEqual([0, 1, 1]);
  expect(trace.reserve).toEqual([trace.reserve[0], trace.reserve[0], trace.reserve[0]]);
  expect(trace.confirmations).toBe(1);
  expect(trace.commit).toHaveLength(1);
  expect(await readActive(page)).toEqual(local);

  await page.reload();
  await expect(sourceEditor(page)).toContainText(marker);
  await share(page, 'Continue cloud copy');
  await page.route('**' + creation + 'reserve', route => {
    expect(route.request().headers()['idempotency-key']).toBe(trace.reserve[0].operation);
    return route.fulfill({ status: 404, json: { error: 'not-found' } });
  }, { times: 1 });
  await continueCopy();
  await expect(shareDialog(page).getByRole('alert')).toHaveText(unaffirmed);
  expect(trace.completed?.projectId).toBe(projectId);
  expect(trace.reserve).toHaveLength(3);
  await continueCopy();
  await expect(shareDialog(page).getByLabel('Invite by email', { exact: false })).toBeVisible();
  expect(trace.reserve[3]).toEqual(trace.reserve[0]);
  expect(trace.commit).toEqual([trace.commit[0], trace.commit[0]]);
  expect(trace.parts.map(({ index }) => index)).toEqual([0, 1, 1]);
  expect(trace.uploads).toEqual([]);
  expect(trace.unknown).toEqual([]);
});

test('a reloaded draft offers its pending upload to the same signed session and exact source only', async ({ page, baseURL }, testInfo) => {
  const { trace } = await interruptedCopy(page, baseURL);
  trace.setSessionOwner('F'.repeat(43));
  await page.reload();
  await expect(sourceEditor(page)).toContainText(marker);
  await share(page);
  await expect(button(shareDialog(page), 'Continue cloud copy')).toHaveCount(0);
  expect(trace.reserve).toHaveLength(1);
  await shareDialog(page).screenshot({ path: testInfo.outputPath('different-session.png') });

  trace.setSessionOwner(checkpointOwner);
  trace.privateProjectCreation = false;
  await page.reload();
  await expect(sourceEditor(page)).toContainText(marker);
  await share(page, 'Continue cloud copy');
  await button(shareDialog(page), 'Continue cloud copy').click();
  await expect(shareDialog(page).getByRole('alert')).toHaveText('Large cloud copies are unavailable for this account.');
  await expect(button(shareDialog(page), 'Create a new cloud copy')).toHaveCount(0);
  expect(trace.reserve).toHaveLength(1);

  trace.privateProjectCreation = true;
  await page.reload();
  await expect(sourceEditor(page)).toContainText(marker);
  const revised = original.replace('stays', 'works');
  const editor = sourceEditor(page);
  await editor.click();
  await editor.press('Control+a');
  await page.keyboard.insertText(revised);
  await expect(editor.locator('.cm-line')).toHaveText(revised.split('\n'));
  await expect(saved(page)).toHaveAttribute('data-save-state', 'saved');
  await share(page, 'Continue cloud copy');
  await button(shareDialog(page), 'Continue cloud copy').click();
  await expect(shareDialog(page).getByRole('alert')).toContainText('This draft differs from the one you started uploading.');
  await expect(button(shareDialog(page), 'Create a new cloud copy')).toBeEnabled();
  expect(trace.reserve).toHaveLength(1);
  expect(trace.parts.map(({ index }) => index)).toEqual([0, 1]);
  expect(trace.commit).toEqual([]);
  expect(trace.unknown).toEqual([]);
  await shareDialog(page).screenshot({ path: testInfo.outputPath('changed-local-draft.png') });
});

test('a verified expired reservation lets the same draft start a new cloud copy explicitly', async ({ page, baseURL }, testInfo) => {
  const { trace, local } = await interruptedCopy(page, baseURL);
  await page.reload();
  await expect(sourceEditor(page)).toContainText(marker);
  await share(page, 'Continue cloud copy');
  await page.route('**' + creation + 'reserve', route => {
    expect(route.request().headers()['idempotency-key']).toBe(trace.reserve[0].operation);
    return route.fulfill({ status: 410, json: { error: 'private-creation-stage-expired' } });
  }, { times: 1 });
  const dialog = shareDialog(page);
  await button(dialog, 'Continue cloud copy').click();
  await expect(dialog.getByRole('alert')).toHaveText('Could not resume the earlier cloud copy. You can create a new copy.');
  await expect(button(dialog, 'Create a new cloud copy')).toBeEnabled();
  expect(trace.reserve).toHaveLength(1);
  expect(trace.commit).toEqual([]);
  await dialog.screenshot({ path: testInfo.outputPath('expired-reservation.png') });

  const newRequest = Promise.withResolvers();
  await page.route('**' + creation + 'reserve', route => {
    const request = route.request();
    newRequest.resolve({ operation: request.headers()['idempotency-key'], manifest: request.postDataJSON().manifest });
    return route.fulfill({ status: 503, json: { error: 'snapshot-writes-busy' } });
  }, { times: 1 });
  await button(dialog, 'Create a new cloud copy').click();
  const fresh = await newRequest.promise;
  expect(fresh.operation).toMatch(/^[a-f0-9]{48}$/u);
  expect(fresh.operation).not.toBe(trace.reserve[0].operation);
  expect(fresh.manifest).toEqual(trace.reserve[0].manifest);
  await expect(dialog.getByRole('alert')).toHaveText(unaffirmed);
  expect(trace.parts.map(({ index }) => index)).toEqual([0, 1]);
  expect(trace.uploads).toEqual([]);
  expect(trace.commit).toEqual([]);
  expect(trace.unknown).toEqual([]);
  expect(await readActive(page)).toEqual(local);
});

test('account storage remains reachable after the first quota read fails and preserves verified usage on a later failure', async ({ page, baseURL }) => {
  const trace = await mockAccount(page, {});
  const replies = [503, 503, 200, 503, 200, 401];
  const observed = [];
  await page.route('**' + api + '/project-quota', async route => {
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
    const status = replies.shift();
    expect(status).toBeDefined();
    observed.push(status);
    await route.fulfill({ status, json: status === 200 ? usage(0) : {} });
  });
  await page.goto(new URL('latex/?view=account&lang=en', baseURL).href);
  const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
  const plan = catalog.getByRole('region', { name: 'Account storage plan', exact: true });
  const retry = button(plan, 'Refresh usage');
  const alert = plan.getByRole('alert');
  const notice = 'Could not read account storage usage.';
  const summary = plan.getByText(new Intl.NumberFormat('en').format(baselineUsage) + ' of 100,000,000 bytes counted', { exact: false });
  await expect.poll(() => observed.slice()).toEqual([503]);
  await expect(alert).toHaveText(notice, { timeout: 3_000 });
  await expect(summary).toHaveCount(0);
  await expect(button(catalog, 'Refresh projects')).toBeEnabled();
  await expect(button(catalog, 'Sign out')).toHaveCount(0);
  await retry.click();
  await expect.poll(() => observed.slice()).toEqual([503, 503]);
  await expect(alert).toHaveText(notice);
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(summary).toBeVisible();
  await expect(alert).toHaveCount(0);

  await retry.click();
  await expect(alert).toHaveText('Could not read current usage. The last verified usage is shown below.');
  await expect(summary).toBeVisible();
  await retry.click();
  await expect(alert).toHaveCount(0);
  await expect(summary).toBeVisible();

  await retry.click();
  await expect(plan).toHaveCount(0);
  expect(observed).toEqual([503, 503, 200, 503, 200, 401]);
  expect(trace.unknown).toEqual([]);
});

test('the Arabic workbench localizes storage retry and its in-progress state', async ({ page, baseURL }) => {
  await mockAccount(page, {});
  let reads = 0;
  const retryResponse = Promise.withResolvers();
  await page.route('**' + api + '/project-quota', async route => {
    if (++reads === 1) return route.fulfill({ status: 503, json: {} });
    await retryResponse.promise;
    return route.fulfill({ json: usage(0) });
  });
  await page.goto(new URL('latex/?view=account&lang=ar', baseURL).href);
  const catalog = page.getByRole('dialog', { name: 'المشاريع عبر الإنترنت', exact: true });
  const alert = catalog.getByRole('alert');
  await expect(alert).toHaveText('تعذّرت قراءة استخدام مساحة تخزين الحساب.');
  const retry = button(catalog, 'تحديث بيانات الاستخدام');
  try {
    await retry.click();
    await expect(catalog.getByText('جارٍ تحديث بيانات الاستخدام…', { exact: true })).toBeVisible();
    await expect(retry).toBeDisabled();
  } finally {
    retryResponse.resolve();
  }
  await expect(alert).toHaveCount(0);
  await expect(retry).toBeEnabled();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(reads).toBe(2);
});
