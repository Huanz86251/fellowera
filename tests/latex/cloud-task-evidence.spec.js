import { keepRoomAlive } from './room-heartbeat.mjs';
import { pdfToolbarAction, sourceToolbarAction } from './start-project.mjs';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { utils, write } from 'xlsx';
import { startWorkspaceReview } from '../../scripts/workspace-review.mjs';
import { calculate } from '../../src/evidence/calculation.js';
import { buildLineChart, chartEvidenceRecord, readChartEvidenceRecord } from '../../src/evidence/line-chart.js';
import { projectMaps, putProject, textReviewSourceId } from '../../src/latex/project.js';
import { savedImageEvidenceAccept } from '../../src/latex/savedImageEvidence.js';
import { savedWorksheetTeamEvidenceMediaType } from '../../src/latex/savedWorksheetEvidence.js';
import { cellText } from '../../src/spreadsheet/cells.js';
import { ExcelBook } from '../../src/spreadsheet/ooxml.js';
import { connectEvidenceReview } from '../fixtures/evidence/browser-assistant.mjs';
import { checkDurableWorksheetPreview, durableWorksheetSource, selectPrintedClaim } from '../fixtures/evidence/worksheet-preview.mjs';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const hash = (value) => createHash('sha256').update(value).digest('hex');

test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Uses the private account workbench.');
test.use({ serviceWorkers: 'block' });

async function accountEvidenceFixture(page, { loseReceipt = false, staleSecondThread = false, linkedFile = false, viewer = false,
  twoPages = false, resumableSource, originalQuote, savedFiles = {} } = {}) {
  const main = 'paper.tex';
  const path = linkedFile ? 'sections/reported.tex' : main;
  const claim = 'The reported result was 6.5%';
  const quote = originalQuote ?? 'The reported result was 6.5\\%';
  const secondPage = twoPages ? '\\newpage\nA second page without recorded worksheet evidence.\n' : '';
  const tex = resumableSource ?? (linkedFile ? '% Measurement results\r\n' + quote + '.\r\n'
    : '\\documentclass{article}\n\\begin{document}\n' + quote + '.\n' + secondPage + '\\end{document}\n');
  const project = { id: 'worksheet-review', title: 'Worksheet review', role: viewer ? 'viewer' : 'owner', revision: 1, format: 'yjs-v1', committedAt: null };
  const owner = 'c'.repeat(43);
  const actor = { id: 'a'.repeat(43), role: 'owner', displayName: 'Project author' };
  const member = viewer ? { id: 'v'.repeat(43), role: 'viewer', displayName: 'Saved review reader' } : actor;
  const date = '2026-11-28T08:00:00.000Z';
  const doc = new Y.Doc();
  putProject(doc, { title: project.title, main, files: { ...savedFiles, [path]: tex,
    ...(linkedFile && { [main]: '\\documentclass{article}\n\\begin{document}\n\\input{sections/reported}\n\\end{document}\n' }) } });
  const snapshot = Y.encodeStateAsUpdate(doc);
  const snapshotDigest = hash(snapshot);
  const file = projectMaps(doc).files.get(path);
  const from = tex.indexOf(quote);
  const to = from + quote.length;
  const anchor = { path, from, to, quote, sourceId: textReviewSourceId(file),
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(file, from)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(file, to, -1)) };
  const initial = encoding.createEncoder();
  encoding.writeVarUint(initial, 0);
  sync.writeSyncStep2(initial, doc);
  const saved = Y.encodeStateVector(doc);
  const unrelatedEdit = encoding.createEncoder();
  if (linkedFile) {
    const root = projectMaps(doc).files.get(main);
    root.insert(0, '% A collaborator is editing the main file.\n');
    encoding.writeVarUint(unrelatedEdit, 0);
    sync.writeUpdate(unrelatedEdit, Y.encodeStateAsUpdate(doc, saved));
  }
  file.insert(linkedFile ? 0 : tex.length, '% A collaborator is still editing.\n');
  const peerEdit = encoding.createEncoder();
  encoding.writeVarUint(peerEdit, 0);
  sync.writeUpdate(peerEdit, Y.encodeStateAsUpdate(doc, saved));
  const recreatedFile = encoding.createEncoder();
  if (linkedFile) {
    projectMaps(doc).files.set(path, new Y.Text(tex));
    encoding.writeVarUint(recreatedFile, 0);
    sync.writeUpdate(recreatedFile, Y.encodeStateAsUpdate(doc, saved));
  }
  doc.destroy();
  await page.route('**/api/latex/auth/session*', (route) => route.fulfill({ json: { signedIn: true, checkpointOwner: owner } }));
  await page.route('**/api/latex/projects', (route) => route.fulfill({ json: { projects: [project], hasMore: false } }));
  let connections = 0;
  if (resumableSource) await page.route(`**/api/latex/projects/${project.id}`, (route) => route.fulfill({ json: project }));
  if (viewer) await page.route(`**/api/latex/projects/${project.id}/membership`, (route) => route.fulfill({ json: member }));
  let liveRoom, liveRoomEpoch;
  await page.routeWebSocket('**/api/latex/rooms/' + project.id, (room) => {
    keepRoomAlive(page, room);
    liveRoom = room;
    const roomEpoch = resumableSource ? 'worksheet-room-' + ++connections : 'worksheet-room';
    liveRoomEpoch = roomEpoch;
    room.onMessage((message) => {
      if (message.toString() === 'Strata/checkpoint-v1') room.send(JSON.stringify({ type: 'checkpoint-ready', version: 1,
        roomEpoch, revision: 1, checkpointOwner: owner, savedDigest: snapshotDigest,
        ...(resumableSource && { historyId: 'b15d1256-5042-4485-8cb4-84bb72df05eb' }) }));
      else if (resumableSource && typeof message !== 'string') {
        const frame = decoding.createDecoder(new Uint8Array(message));
        if (decoding.readVarUint(frame) === 0 && decoding.readVarUint(frame) === sync.messageYjsSyncStep1) {
          room.send(Buffer.from(encoding.toUint8Array(initial)));
        }
      }
    });
    if (!resumableSource) room.send(Buffer.from(encoding.toUint8Array(initial)));
  });
  await page.route((url) => url.pathname === `/api/latex/projects/${project.id}/review`, (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get('after'));
    const events = [1, 2].filter((id) => id > after).map((id) => ({ id, threadId: id, type: 'thread', revision: 1,
      anchor: id === 2 && staleSecondThread ? { ...anchor, quote: quote.replace('result', 'number') } : anchor, actor,
      body: id === 1 ? 'Record the data provenance.' : 'Check the reported number.', committedAt: date }));
    return route.fulfill({ json: { events, hasMore: false } });
  });
  const taskId = 7;
  const taskRoute = `/api/latex/projects/${project.id}/ai-tasks`;
  const attachmentLists = ['shared-worksheet-evidence', 'shared-pdf-evidence'].map(name => taskRoute + '/' + taskId + '/' + name);
  await page.route(url => attachmentLists.includes(url.pathname), (route) => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    return route.fulfill({ json: { projectId: project.id, taskId, epoch: 0, attachments: [] } });
  });
  await page.route((url) => url.pathname === `/api/latex/projects/${project.id}/review-inbox`, (route) => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ status: 404 });
  });
  await page.route((url) => url.pathname === taskRoute, (route) => route.fulfill({ json: {
    member, tasks: [{ id: Number(new URL(route.request().url()).searchParams.get('taskId')) || taskId,
      revision: 1, threadIds: [1, 2], instructions: 'Check the reported result.',
      actor, createdAt: date, status: 'waiting' }], hasMore: false,
  } }));
  let record;
  let revoked = false;
  let pausedList;
  let chartAnchorVerified;
  const posts = [];
  const requests = [];
  const route = `/api/latex/projects/${project.id}/ai-tasks/${taskId}/shared-evidence`;
  await page.route((url) => url.pathname === route || url.pathname === route + '/1', async (intercept) => {
    const request = intercept.request();
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    const method = request.method();
    const { pathname: path, search, searchParams } = new URL(request.url());
    const chartLookup = method === 'GET' && path === route && searchParams.has('chartThreadId');
    requests.push([method, chartLookup ? path + search : path]);
    if (chartLookup) return intercept.fulfill({ status: 400, json: { error: 'cloud-evidence-input' } });
    if (method === 'GET' && path !== route && (!record || revoked)) {
      return intercept.fulfill({ status: 404, json: { error: 'cloud-evidence-missing' } });
    }
    if (method === 'GET') {
      if (path !== route) return intercept.fulfill({ json: { ...record.receipt, evidence: record.evidence,
        ...(chartAnchorVerified && { chartAnchorVerified }) } });
      const evidence = record && !revoked ? [record.receipt] : [];
      const pause = pausedList;
      pausedList = undefined;
      if (pause) {
        pause.started.resolve();
        await pause.resume.promise;
      }
      return intercept.fulfill({ json: { projectId: project.id, taskId, evidence } });
    }
    if (method === 'DELETE') {
      expect(path).toBe(route + '/1');
      revoked = true;
      return intercept.fulfill({ status: 204 });
    }
    expect(method).toBe('POST');
    expect(path).toBe(route);
    posts.push({ id: request.headers()['idempotency-key'], text: request.postData() });
    const { threadId, revision, evidence } = request.postDataJSON();
    if (!record) {
      const receipt = { id: 1, projectId: project.id, taskId, threadId, revision, label: evidence.label,
        kind: evidence.source.kind, sharedAt: date, actor };
      record = { receipt, evidence };
      return loseReceipt ? intercept.abort('failed') : intercept.fulfill({ status: 201, json: { receipt } });
    }
    return intercept.fulfill({ status: 200, json: { receipt: record.receipt } });
  });
  const notifyTask = (id) => liveRoom.send(JSON.stringify({ type: 'ai-task-updated', version: 1, roomEpoch: liveRoomEpoch, taskId: id }));
  function publishSavedEdit(from, to, replacement, revision) {
    const edited = new Y.Doc();
    try {
      Y.applyUpdate(edited, snapshot);
      const text = projectMaps(edited).files.get(path);
      edited.transact(() => {
        text.delete(from, to - from);
        text.insert(from, replacement);
      });
      const message = encoding.createEncoder();
      encoding.writeVarUint(message, 0);
      sync.writeUpdate(message, Y.encodeStateAsUpdate(edited, saved));
      liveRoom.send(Buffer.from(encoding.toUint8Array(message)));
      liveRoom.send(JSON.stringify({ type: 'proposal-saved', version: 1, roomEpoch: liveRoomEpoch, revision,
        digest: hash(Y.encodeStateAsUpdate(edited)) }));
    } finally { edited.destroy(); }
  }
  return { projectId: project.id, taskId, owner, path, claim, quote, tex, anchor, route, taskRoute, posts, requests,
    connections: () => connections, revoked: () => revoked, notifyTask, publishSavedEdit,
    verifyChartDetail: () => { chartAnchorVerified = true; },
    pauseNextList: () => {
      const started = Promise.withResolvers();
      const resume = Promise.withResolvers();
      pausedList = { started, resume };
      return { started: started.promise, resume: resume.resolve };
    },
    remoteRevoke: () => { revoked = true; notifyTask(taskId); },
    recreateSource: () => liveRoom.send(Buffer.from(encoding.toUint8Array(recreatedFile))),
    peerEdit: () => liveRoom.send(Buffer.from(encoding.toUint8Array(peerEdit))),
    peerUnrelatedEdit: () => liveRoom.send(Buffer.from(encoding.toUint8Array(unrelatedEdit))) };
}

async function joinProject(page) {
  await page.goto('latex/?lang=en&view=account');
  await button(page.getByRole('dialog', { name: 'Online projects', exact: true }), 'Open online').click();
  await expect(page.getByRole('complementary', { name: 'Live collaboration' })).toHaveAttribute('data-connection', 'synced');
}

async function openEvidence(page, requests, compact = false) {
  const launcher = compact ? button(page.getByRole('navigation', { name: 'Workbench panels' }), 'Review')
    : await sourceToolbarAction(page, 'review', 'Review comments');
  await launcher.click();
  const review = page.getByRole('dialog', { name: 'Review comments' });
  await button(review, 'AI tasks').click();
  const opener = button(review, 'Shared manuscript evidence');
  await expect(opener).toHaveText('Evidence');
  await expect(opener).toBeVisible();
  expect(requests).toEqual([]);
  await opener.click();
  const sharing = page.getByRole('dialog', { name: 'Shared manuscript evidence' });
  await expect(sharing.getByText('No worksheet, calculation, or chart records have been shared directly for this task.')).toBeVisible();
  return { opener, sharing };
}

test('selects a saved PDF quote by keyboard and rereads only the explicitly shared quote', async ({ page }) => {
  const path = 'review/calibration.pdf';
  const quote = 'Recalibrated pressure was 41.7 kPa';
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const prefix = 'Prior. ';
  pdf.addPage([200, 120]).drawText('Unshared calibration cover', { x: 15, y: 70, size: 9 });
  pdf.addPage([275, 180]).drawText(prefix + quote + ' at site B.', { x: 20, y: 110, font, size: 11 });
  const bytes = await pdf.save();
  const { requests, taskRoute, notifyTask, connections } = await accountEvidenceFixture(page, {
    resumableSource: durableWorksheetSource, savedFiles: { [path]: bytes },
  });
  const endpoint = taskRoute + '/7/shared-pdf-evidence';
  const savedHead = { revision: 1, snapshotId: 'calibration-saved-head' };
  const selection = { ...savedHead, threadId: 2, epoch: 0, path, page: 2, quote };
  const digests = { sha256: hash(bytes), projectionSha256: hash(quote) };
  const source = 'pdf-text-layer';
  const receipt = { id: '4b790181-7374-4cb2-baf3-75c3a988c2b0', projectId: 'worksheet-review', taskId: 7, threadId: 2,
    revision: 1, path, page: 2, kind: 'pdf_excerpt', source, ...digests,
    sharedAt: '2026-12-04T12:00:00Z', actor: { id: 'a'.repeat(43), displayName: 'Project author', role: 'owner' } };
  const item = endpoint + '/' + receipt.id;
  let shared = false;
  const detailReads = [];
  const quotePreviews = [];
  const confirmations = [];
  await page.route(url => [endpoint, endpoint + '/preview', item].includes(url.pathname), async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    expect(request.headers()['x-strata-checkpoint-owner']).toBe('c'.repeat(43));
    if (pathname === item) {
      expect(request.method()).toBe('GET');
      expect(request.postData()).toBeNull();
      detailReads.push(pathname);
      return shared ? route.fulfill({ json: { receipt, quote } }) :
        route.fulfill({ status: 404, json: { error: 'cloud-evidence-missing' } });
    }
    if (request.method() === 'GET') return route.fulfill({ json: { projectId: receipt.projectId, taskId: 7,
      savedHead, epoch: selection.epoch, attachments: shared ? [receipt] : [] } });
    expect(request.method()).toBe('POST');
    if (pathname.endsWith('/preview')) {
      expect(request.postDataJSON()).toEqual(selection);
      quotePreviews.push(pathname);
      return route.fulfill({ json: { ...selection, ...digests, source } });
    }
    expect(request.postDataJSON()).toEqual({ ...selection, ...digests });
    confirmations.push(request.headers()['idempotency-key']);
    shared = true;
    return route.fulfill({ status: 201, json: { receipt } });
  });

  await joinProject(page);
  const { sharing } = await openEvidence(page, requests);
  const section = sharing.getByRole('region', { name: 'Saved PDF excerpts', exact: true });
  const openSection = () => sharing.getByText('Saved PDF excerpts', { exact: true }).press('Enter');
  await openSection();
  const pickerOpener = button(section, 'Select quote from saved PDF page');
  const picker = page.getByRole('dialog', { name: 'Select quote from saved PDF page', exact: true });
  const quoteInput = section.getByLabel('Exact quote from the PDF text layer', { exact: true });

  async function dismissPdfPage(dialog, opener) {
    const close = button(dialog, 'Close dialog');
    const hint = dialog.getByRole('tooltip', { name: 'Close dialog', exact: true });
    await expect(close).toBeFocused();
    await expect(hint).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(hint).toHaveCount(0);
    await expect(close).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }

  await expect(pickerOpener).toBeDisabled();
  await section.getByLabel('Saved PDF file', { exact: true }).selectOption(path);
  await section.getByLabel('Linked review thread', { exact: true }).selectOption('2');
  await section.getByLabel('Physical PDF page', { exact: true }).fill('2');
  await expect(quoteInput).toHaveValue('');
  await pickerOpener.press('Enter');
  await expect(picker.getByText(/Physical PDF page 2/u)).toBeVisible();
  await dismissPdfPage(picker, pickerOpener);
  await expect(quoteInput).toHaveValue('');
  await pickerOpener.press('Enter');
  await picker.getByText('Select from page text', { exact: true }).press('Enter');
  const transcript = picker.getByRole('textbox', { name: 'Select from page text', exact: true });
  await expect(transcript).toHaveValue(prefix + quote + ' at site B.');
  await expect(transcript).toHaveAttribute('aria-readonly', 'true');
  await transcript.press('z');
  await expect(transcript).toHaveValue(prefix + quote + ' at site B.');
  await transcript.press('Control+Home');
  for (let index = 0; index < prefix.length; index++) await page.keyboard.press('ArrowRight');
  for (let index = 0; index < quote.length; index++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => transcript.evaluate(field => field.value.slice(field.selectionStart, field.selectionEnd))).toBe(quote);
  const useQuote = button(picker, 'Use selected quote');
  await expect(useQuote).toBeEnabled();
  await page.keyboard.press('Tab');
  await expect(useQuote).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(picker).toHaveCount(0);
  await expect(quoteInput).toHaveValue(quote);
  await expect(quoteInput).toBeFocused();
  expect(quotePreviews).toEqual([]);
  expect(confirmations).toEqual([]);
  await button(section, 'Preview quote to share').press('Enter');
  const preview = section.getByRole('region', { name: 'PDF quote to share', exact: true });
  await expect(preview.locator('blockquote')).toHaveText(quote);
  expect(quotePreviews).toEqual([endpoint + '/preview']);
  const reviewPage = button(preview, 'Review saved PDF page');
  const savedPage = page.getByRole('dialog', { name: 'Saved PDF source page', exact: true });
  await reviewPage.press('Enter');
  await expect(savedPage.getByText(/Physical PDF page 2/u)).toBeVisible();
  await expect(savedPage.locator('blockquote')).toHaveText(quote);
  const image = savedPage.getByRole('img');
  await expect.poll(() => image.evaluate(element => [element.naturalWidth, element.naturalHeight])).toEqual([550, 360]);
  const mark = savedPage.locator('[data-saved-pdf-quote]');
  await expect(mark).toHaveCount(1);
  await expect(button(savedPage, 'Use selected quote')).toHaveCount(0);
  const marked = await mark.boundingBox();
  const raster = await image.boundingBox();
  const left = (20 + font.widthOfTextAtSize(prefix, 11)) / 275;
  const width = font.widthOfTextAtSize(quote, 11) / 275;
  expect(Math.abs((marked.x - raster.x) / raster.width - left)).toBeLessThan(.015);
  expect(Math.abs(marked.width / raster.width - width)).toBeLessThan(.015);
  expect((marked.y - raster.y) / raster.height).toBeGreaterThan(.30);
  expect((marked.y + marked.height - raster.y) / raster.height).toBeLessThan(.43);
  await expect(savedPage.getByText('Could not mark the exact quote on this page.')).toHaveCount(0);
  await dismissPdfPage(savedPage, reviewPage);
  await expect(preview.locator('blockquote')).toHaveText(quote);
  await reviewPage.press('Enter');
  await button(savedPage, 'Back to evidence').press('Enter');
  await expect(reviewPage).toBeFocused();
  expect(confirmations).toEqual([]);
  expect(detailReads).toEqual([]);

  await button(preview, 'Share evidence').press('Enter');
  const card = section.getByRole('article', { name: path, exact: true });
  await expect(card).toBeVisible();
  await expect(card.locator('blockquote')).toHaveCount(0);
  expect(confirmations).toEqual([expect.stringMatching(/^[A-Za-z0-9_-]+$/u)]);
  const room = page.getByRole('complementary', { name: 'Live collaboration' });
  await expect(room.locator('[data-cloud-save]')).toHaveAttribute('data-cloud-save', 'saved');
  const activeDraft = () => page.evaluate(() => history.state?.strataLatexLiveDraft);
  await expect.poll(activeDraft).toMatch(/^[a-f0-9]{48}$/u);
  const draft = await activeDraft();
  await page.reload();
  await expect(room).toHaveAttribute('data-connection', 'synced');
  await expect.poll(connections).toBeGreaterThan(1);
  await expect.poll(activeDraft).toBe(draft);
  await (await sourceToolbarAction(page, 'review', 'Review comments')).press('Enter');
  const review = page.getByRole('dialog', { name: 'Review comments' });
  await button(review, 'AI tasks').press('Enter');
  await button(review, 'Shared manuscript evidence').press('Enter');
  await openSection();
  await expect(card.locator('blockquote')).toHaveCount(0);
  expect(detailReads).toEqual([]);
  await button(card, 'View evidence').press('Enter');
  await expect(card.locator('blockquote')).toHaveText(quote);
  await expect(button(card, 'Hide evidence')).toHaveAttribute('aria-expanded', 'true');
  const reviewReceiptPage = button(card, 'Review saved PDF page');
  expect(detailReads).toEqual([item]);
  await reviewReceiptPage.press('Enter');
  await expect(savedPage.getByText(/Physical PDF page 2/u)).toBeVisible();
  await expect(savedPage.locator('blockquote')).toHaveText(quote);
  await expect.poll(() => image.evaluate(element => [element.naturalWidth, element.naturalHeight])).toEqual([550, 360]);
  await expect(mark).toHaveCount(1);
  expect(detailReads).toEqual([item, item]);
  await dismissPdfPage(savedPage, reviewReceiptPage);
  await button(card, 'Hide evidence').press('Enter');
  await expect(card.locator('blockquote')).toHaveCount(0);
  await button(card, 'View evidence').press('Enter');
  await expect(card.locator('blockquote')).toHaveText(quote);
  // The source can become unavailable in another tab without a task notice.
  shared = false;
  await reviewReceiptPage.press('Enter');
  await expect(card.getByText('The shared quote could not be opened.', { exact: true })).toBeVisible();
  await expect(savedPage).toHaveCount(0);
  await expect(card.locator('blockquote')).toHaveCount(0);
  await expect(sharing.getByText('Saved PDF excerpts', { exact: true })).toBeFocused();
  notifyTask(7);
  await expect(card).toHaveCount(0);
  await expect(section.getByText(quote, { exact: true })).toHaveCount(0);
  expect(detailReads).toEqual([item, item, item, item]);
  expect(confirmations).toHaveLength(1);
});

test('previews, shares and locates one saved PNG while the old picker serves text', async ({ page }) => {
  const path = 'plots/gauge.png';
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNUyotgYGBgYmBgYGBgAAAK1ADs7+jV5AAAAABJRU5ErkJggg==', 'base64');
  const why = 'The saved gauge plot corroborates the reported result.';
  const { requests, taskRoute, notifyTask } = await accountEvidenceFixture(page, {
    resumableSource: ['\\documentclass{article}', '\\pagestyle{empty}', '\\begin{document}',
      'The reported result was \\textnormal{6.5\\%}.', '\\newpage', '\\hfill The reported result was 6.5\\%.', '\\end{document}', ''].join('\n'),
    savedFiles: { [path]: new Uint8Array(image), 'plots/unshared.png': new Uint8Array(image), 'notes.txt': 'Saved author notes.' },
  });
  const endpoint = taskRoute + '/7/shared-file-evidence';
  const savedHead = { revision: 1, snapshotId: 'saved-file-proof' };
  const id = '0d5f56da-9166-420d-a288-82a4b6a24f03';
  const stamp = '2026-12-04T16:00:00Z';
  const action = { ...savedHead, threadId: 1, path, sha256: hash(image), mediaType: 'image/png', why };
  let offered = false;
  let receipt;
  let postCount = 0;
  await page.route(url => url.pathname === endpoint || url.pathname === endpoint + '/' + id, async route => {
    const request = route.request();
    expect(request.headers().accept).toBe(savedImageEvidenceAccept);
    expect(request.headers()['x-strata-checkpoint-owner']).toBe('c'.repeat(43));
    if (request.method() === 'GET') return route.fulfill({ json: {
      projectId: 'worksheet-review', taskId: 7, attachments: [], savedHead,
      ...(offered && { imageAttachments: receipt ? [receipt] : [] }),
    } });
    if (request.method() === 'DELETE') {
      expect(new URL(request.url()).pathname).toBe(endpoint + '/' + id);
      receipt = null;
      notifyTask(7);
      return route.fulfill({ json: { id, revokedAt: stamp } });
    }
    expect(request.method()).toBe('POST');
    expect(request.postDataJSON()).toEqual(action);
    postCount++;
    const { snapshotId, ...pinned } = action;
    expect(snapshotId).toBe(savedHead.snapshotId);
    receipt = { ...pinned, projectId: 'worksheet-review', taskId: 7, id, width: 2, height: 2, kind: 'project_file',
      byteLength: image.byteLength, sharedAt: stamp, actor: { id: 'a'.repeat(43), displayName: 'Project author', role: 'owner' } };
    return route.fulfill({ status: 201, json: { receipt } });
  });
  await page.route(url => url.pathname === taskRoute + '/7/evidence-proposals', route => route.fulfill({ json: {
    projectId: 'worksheet-review', taskId: 7, currentRevision: 1, mayReview: true, attachments: [],
  } }));

  await joinProject(page);
  const pdf = page.getByRole('region', { name: 'PDF preview', exact: true });
  const activePage = pdf.locator('.latex-paper[data-active=true][data-rendered=true]');
  await expect(activePage).toHaveAttribute('data-page', '1', { timeout: 65_000 });
  const { sharing } = await openEvidence(page, requests);
  await sharing.getByText('Saved file evidence', { exact: true }).click();
  const legacy = sharing.getByRole('region', { name: 'Saved text file evidence', exact: true });
  await expect(legacy.getByRole('combobox', { name: 'Saved .txt file', exact: true })).toHaveText(/notes\.txt/u);
  await expect(legacy.getByRole('option', { name: path, exact: true })).toHaveCount(0);
  offered = true;
  await button(legacy, 'Refresh shared evidence').click();
  const current = sharing.getByRole('region', { name: 'Saved file evidence', exact: true });
  await current.getByRole('combobox', { name: 'Saved project file', exact: true }).selectOption(path);
  await current.getByRole('combobox', { name: 'Linked review thread', exact: true }).selectOption('1');
  const prepare = button(current, 'Preview the file to share');
  await expect(prepare).toBeDisabled();
  await current.getByRole('textbox', { name: 'Why this evidence belongs here', exact: true }).fill(why);
  await prepare.click();
  const preview = current.getByRole('region', { name: 'Image to share', exact: true });
  const raster = preview.getByRole('img', { name: path, exact: true });
  await expect(raster).toHaveJSProperty('naturalWidth', 2);
  await expect(raster).toHaveAttribute('src', /^blob:/u);
  const blobUrl = await raster.getAttribute('src');
  expect(postCount).toBe(0);
  await button(preview, 'Share evidence').click();
  await expect(current.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  await expect(preview).toHaveCount(0);
  await expect.poll(() => page.evaluate(async url => {
    try { return (await fetch(url)).ok; } catch { return false; }
  }, blobUrl)).toBe(false);
  expect(postCount).toBe(1);
  const card = current.getByRole('article', { name: path, exact: true });
  await expect(card).toContainText(why);
  await button(card, 'Show on PDF').press('Enter');
  await expect(sharing).toHaveCount(0);
  await expect(activePage).toHaveAttribute('data-page', '2');
  await expect(activePage.locator('.latex-pdf-highlight[data-evidence=true]')).toHaveCount(1);
  const capsule = button(pdf, 'Shared manuscript evidence');
  await button(pdf, 'Previous page').click();
  await expect(activePage).toHaveAttribute('data-page', '1');
  await expect(capsule).toHaveCount(0);
  await button(pdf, 'Next page').click();
  await expect(activePage).toHaveAttribute('data-page', '2');
  const stage = pdf.locator('.latex-stage');
  const readScroll = () => stage.evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop]);
  const previousScroll = await readScroll();
  await capsule.press('Enter');
  const placement = pdf.getByRole('dialog', { name: 'Shared manuscript evidence', exact: true });
  await expect(placement.getByRole('img', { name: path, exact: true })).toHaveJSProperty('naturalWidth', 2);
  await expect(placement.getByRole('img')).toHaveCount(1);
  await expect(placement).toContainText(why);
  await expect(placement).toContainText('The reported result was 6.5%');
  const highlight = activePage.locator('.latex-pdf-highlight[data-evidence=true]');
  async function placementLeavesPrintVisible() {
    const [actual, dialog] = await Promise.all([highlight.boundingBox(), placement.boundingBox()]);
    if (!actual || !dialog) return false;
    return actual.x + actual.width <= dialog.x || dialog.x + dialog.width <= actual.x ||
      actual.y + actual.height <= dialog.y || dialog.y + dialog.height <= actual.y;
  }
  await expect.poll(placementLeavesPrintVisible, { message: 'The evidence dialog leaves the printed highlight uncovered' }).toBe(true);
  expect(await readScroll()).toEqual(previousScroll);
  await page.setViewportSize({ width: 1280, height: 810 });
  await expect(activePage).toHaveAttribute('data-page', '2');
  await expect(placement).toBeVisible();
  await expect.poll(placementLeavesPrintVisible, { message: 'The printed highlight remains uncovered after resizing' }).toBe(true);
  await page.keyboard.press('Escape');
  await expect(capsule).toBeFocused();

  await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
  const review = page.getByRole('dialog', { name: 'Review comments' });
  await button(review, 'AI tasks').click();
  await button(review, 'Shared manuscript evidence').click();
  await sharing.getByText('Saved file evidence', { exact: true }).click();
  await button(card, 'Revoke evidence sharing').click();
  await button(card, 'Confirm revocation').click();
  await expect(current.getByText('This evidence is no longer shared.', { exact: true })).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(capsule).toHaveCount(0);
});

test('reviews a calculation proposed by AI and withdraws the shared unverified evidence', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { anchor, tex, requests, taskRoute } = await accountEvidenceFixture(page);
  const endpoint = taskRoute + '/7/evidence-proposals';
  const id = '94d68f51-74fa-4f7c-b10c-c120a4b68bcc';
  const projectId = 'worksheet-review';
  const title = 'Basis for 6.5%';
  const why = 'The means are the two inputs for the change reported in this sentence.';
  const data = { name: 'Relative increase', key: ['difference'], formula: '=(B9-C9)/C9',
    result: { exact: '25/387', display: '6.5%', unit: '', fraction: ['25', '387'] },
    inputs: [{ id: 'B9', value: '0.412', exact: '0.412', unit: '' }, { id: 'C9', value: '0.387', exact: '0.387', unit: '' }],
    steps: [{ id: 'relative', op: 'divide', args: ['B9', 'C9'], exact: '25/387', unit: '' }] };
  const receipt = { id, projectId, taskId: 7, threadId: 1, revision: 1, kind: 'calculation', verification: 'unverified',
    submittedBy: { id: 'e'.repeat(43), role: 'editor', displayName: 'Study reviewer' },
    mcpClient: { kind: 'oauth', name: 'Example AI connection' }, submittedAt: '2026-12-04T16:00:00.000Z' };
  let state = 'pending';
  const changes = [];
  let reads = 0;
  await page.route(url => [endpoint, endpoint + '/' + id].includes(url.pathname), async route => {
    const request = route.request();
    expect(request.headers()['x-strata-checkpoint-owner']).toBe('c'.repeat(43));
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET') {
      reads++;
      if (path === endpoint) return route.fulfill({ json: { projectId, taskId: 7, currentRevision: 1, mayReview: true,
        attachments: state === 'revoked' ? [] : [{ ...receipt, title, state }],
      } });
      return route.fulfill({ json: { ...receipt, title, why, state, data, anchor: {
        path: anchor.path, from: anchor.from, to: anchor.to, fileDigest: hash(tex),
      } } });
    }
    expect(request.method()).toBe('POST');
    expect(path).toBe(endpoint + '/' + id);
    expect(request.headers()['idempotency-key']).toMatch(/^[a-f0-9]{48}$/u);
    const action = request.postDataJSON();
    changes.push(action);
    state = action.decision === 'approve' ? 'approved' : 'revoked';
    return route.fulfill({ json: { receipt: { ...receipt, state } } });
  });
  await joinProject(page);
  const { sharing } = await openEvidence(page, requests, true);
  const proposalDisclosure = sharing.getByText('AI evidence proposals', { exact: true });
  expect(reads).toBe(0);
  await proposalDisclosure.press('Enter');
  const card = sharing.getByRole('article').filter({ hasText: title });
  await expect(card).toContainText('Awaiting human review');
  await expect(card).toContainText('Unverified');
  await button(card, 'View evidence').click();
  await expect(card).toContainText(why);
  await expect(card).toContainText('=(B9-C9)/C9');
  const values = card.locator('.latex-calculation-card');
  await expect(values.locator('.latex-calculation-result strong')).toHaveText('6.5%');
  await expect(values.locator('dl dd')).toHaveText(['0.412', '0.387']);
  await expect(values.locator('details ul')).toBeHidden();
  expect(changes).toEqual([]);
  await button(card, 'Share as unverified evidence').click();
  await expect(sharing.getByRole('status').filter({ hasText: 'Shared as unverified evidence.' })).toBeVisible();
  await expect(proposalDisclosure).toBeFocused();
  await expect(card).toContainText('Shared');
  await expect(card).toContainText('Unverified');
  await button(card, 'View evidence').click();
  await button(card, 'Revoke evidence sharing').click();
  expect(changes).toEqual([{ decision: 'approve', expectedRevision: 1 }]);
  await button(card, 'Confirm revocation').click();
  await expect(sharing.getByRole('status').filter({ hasText: 'Evidence withdrawn.' })).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(changes).toEqual([{ decision: 'approve', expectedRevision: 1 }, { decision: 'revoke' }]);
});

test('groups approved evidence for one printed passage and reopens the remaining note after withdrawal', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  // The successful authenticated exchange determines whether the local preview can show the evidence.
  await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
  const source = [
    '\\documentclass{article}', '\\pagestyle{empty}', '\\begin{document}',
    'The reported result was \\textnormal{6.5\\%}.', '\\newpage', 'The reported result was 6.5\\%.', '\\end{document}', '',
  ].join('\n');
  const { anchor, claim, requests, taskRoute, notifyTask, tex } = await accountEvidenceFixture(page, { resumableSource: source });
  const endpoint = taskRoute + '/7/evidence-proposals';
  const id = '94d68f51-74fa-4f7c-b10c-c120a4b68bcc';
  const title = 'Retention calculation';
  const why = 'The two trial means support the observed increase.';
  const revision = 'sha256:' + 'b'.repeat(64);
  const workbook = { name: 'data/trials.xlsx', sheet: 'Trials', revision };
  const data = { name: 'Relative increase', key: ['difference'], formula: '=(B9-C9)/C9',
    result: { exact: '25/387', display: '6.5%', unit: '', fraction: ['25', '387'] },
    inputs: [
      { id: 'observed', value: '41.2%', exact: '0.412', unit: '', location: { ...workbook, range: 'B9' } },
      { id: 'reference', value: '0.387', exact: '0.387', unit: '', location: { ...workbook, range: 'C9' } },
    ],
    steps: [{ id: 'difference', op: 'subtract', args: ['observed', 'reference'], exact: '0.025', unit: '' },
      { id: 'relative', op: 'divide', args: ['difference', 'reference'], exact: '25/387', unit: '' }] };
  const record = { id, projectId: 'worksheet-review', taskId: 7, threadId: 1, revision: 1, kind: 'calculation', verification: 'unverified',
    submittedBy: { id: 'e'.repeat(43), role: 'editor', displayName: 'Trial reviewer' },
    mcpClient: { kind: 'oauth', name: 'Trial analysis' }, submittedAt: '2026-12-04T16:00:00.000Z', title };
  const note = { ...record, id: '94d68f51-74fa-4f7c-b10c-c120a4b68bc1', kind: 'note', title: 'Observed sampling note',
    mcpClient: { kind: 'oauth', name: 'Sampling analysis' } };
  const pending = { ...note, id: '94d68f51-74fa-4f7c-b10c-c120a4b68bc2', title: 'Pending evidence' };
  const neighboring = { ...note, id: '94d68f51-74fa-4f7c-b10c-c120a4b68bc3', threadId: 2, title: 'Neighboring evidence' };
  const rows = [record, note, pending, neighboring].map(item => ({ ...item, state: item === pending ? 'pending' : 'approved' }));
  const noteText = 'The second run used the same sampling procedure.';
  const withdrawn = new Set();
  const requested = [];
  await page.route(url => url.pathname === endpoint || url.pathname.startsWith(endpoint + '/'), async route => {
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers()['x-strata-checkpoint-owner']).toBe('c'.repeat(43));
    const path = new URL(route.request().url()).pathname;
    const attachments = rows.filter(item => !withdrawn.has(item.id));
    if (path === endpoint) return route.fulfill({ json: { projectId: record.projectId,
      taskId: 7, currentRevision: 1, mayReview: true, attachments } });
    const requestedId = path.slice(endpoint.length + 1);
    requested.push(requestedId);
    const descriptor = attachments.find(item => item.id === requestedId);
    if (!descriptor) return route.fulfill({ status: 404, json: { error: 'cloud-evidence-missing' } });
    return route.fulfill({ json: { ...descriptor, why, data: descriptor.kind === 'calculation' ? data : { text: noteText },
      anchor: { path: anchor.path, from: anchor.from, to: anchor.to, fileDigest: hash(tex) } } });
  });

  await joinProject(page);
  const pdf = page.getByRole('region', { name: 'PDF preview', exact: true });
  const visiblePage = pdf.locator('.latex-paper[data-active=true][data-rendered=true]');
  const capsule = button(pdf, 'Shared manuscript evidence · 2');
  const remaining = button(pdf, 'Shared manuscript evidence');
  const details = pdf.getByRole('dialog', { name: 'Shared manuscript evidence', exact: true });
  const download = button(pdf, 'Download PDF');
  const pageNumber = pdf.getByLabel('PDF page number');
  async function downloadBytes(name) {
    const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
    const path = testInfo.outputPath(name);
    await file.saveAs(path);
    return readFile(path);
  }
  // The verified room compiles automatically. Compare the same build before and after placement.
  await expect(visiblePage).toHaveAttribute('data-page', '1', { timeout: 65_000 });
  await expect(visiblePage.locator('.textLayer')).toContainText(claim);
  await expect(capsule).toHaveCount(0);
  const original = await downloadBytes('calculation-before.pdf');

  const { sharing } = await openEvidence(page, requests);
  async function place(currentSharing, item = title) {
    await currentSharing.getByText('AI evidence proposals', { exact: true }).press('Enter');
    const proposal = currentSharing.getByRole('article').filter({ hasText: item });
    await button(proposal, 'View evidence').click();
    await button(proposal, 'Show on PDF').press('Enter');
    await expect(currentSharing).toHaveCount(0);
    await expect(visiblePage).toHaveAttribute('data-page', '2');
    await expect(visiblePage.locator('.latex-pdf-highlight[data-evidence=true]')).toHaveCount(1);
  }
  await place(sharing);
  await expect(visiblePage.locator('.textLayer')).toContainText(claim);
  await pageNumber.fill('1');
  await pageNumber.press('Enter');
  await expect(visiblePage).toHaveAttribute('data-page', '1');
  await expect(capsule).toHaveCount(0);
  await pageNumber.fill('2');
  await pageNumber.press('Enter');
  await expect(visiblePage).toHaveAttribute('data-page', '2');
  await capsule.press('Enter');
  await expect(details).toContainText(why);
  for (const text of ['=(B9-C9)/C9', 'Exact value 0.412', '0.387', 'Exact result 25/387', 'Trials!B9', revision, 'Unverified']) {
    await expect(details).toContainText(text);
  }
  await expect(details.getByRole('heading')).toBeFocused();
  const values = details.locator('.latex-calculation-card');
  await expect(values.locator('.latex-calculation-result strong')).toHaveText('6.5%');
  await expect(values.locator('dl dd')).toHaveText(['41.2%', '0.387']);
  const paperTop = () => visiblePage.evaluate(sheet => sheet.getBoundingClientRect().top);
  const initialTop = await paperTop();
  const tech = values.locator('summary');
  await expect(tech).toHaveText('Technical details');
  const proof = values.locator('details ul');
  await expect(proof).toBeHidden();
  await tech.press('Enter');
  await expect(proof).toBeVisible();
  await expect(proof).toContainText(revision);
  await expect(proof).toContainText('Exact result 25/387');
  await tech.press('Enter');
  await expect(proof).toBeHidden();
  const noteArticle = details.getByRole('article', { name: note.title, exact: true });
  await expect(noteArticle.getByText(noteText)).toBeHidden();
  await noteArticle.getByText(note.title, { exact: true }).press('Enter');
  await expect(noteArticle.getByText(noteText)).toBeVisible();
  await expect(noteArticle.getByText(noteText)).toBeInViewport({ ratio: 1 });
  await expect(noteArticle.getByText(note.title, { exact: true })).toBeFocused();
  await expect(visiblePage).toHaveAttribute('data-page', '2');
  expect(await paperTop()).toBeCloseTo(initialTop, 0);
  await expect(noteArticle).toContainText('Sampling analysis');
  await expect(details.getByText(pending.title)).toHaveCount(0);
  await expect(details.getByText(neighboring.title)).toHaveCount(0);
  expect(new Set(requested)).toEqual(new Set([id, note.id]));
  await noteArticle.getByText(note.title, { exact: true }).press('Escape');
  await expect(details).toHaveCount(0);
  await expect(capsule).toBeFocused();
  await capsule.press('Enter');
  await expect(download).toBeInViewport();
  expect(await downloadBytes('calculation-placed.pdf')).toEqual(original);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(details).toHaveCount(0);
  await expect(capsule).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);

  await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
  const review = page.getByRole('dialog', { name: 'Review comments' });
  await button(review, 'AI tasks').click();
  await button(review, 'Shared manuscript evidence').click();
  await place(page.getByRole('dialog', { name: 'Shared manuscript evidence' }));
  await capsule.press('Enter');
  await expect(details).toBeVisible();
  notifyTask(8);
  await expect(details).toBeVisible();
  withdrawn.add(id);
  notifyTask(7);
  await expect(details).toHaveCount(0);
  await expect(capsule).toHaveCount(0);
  await expect(pdf.getByLabel('Typeset document', { exact: true })).toBeFocused();
  await expect(visiblePage.locator('.latex-pdf-highlight[data-evidence=true]')).toHaveCount(0);

  await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
  await button(review, 'AI tasks').click();
  await button(review, 'Shared manuscript evidence').click();
  await place(page.getByRole('dialog', { name: 'Shared manuscript evidence' }), note.title);
  await remaining.press('Enter');
  await expect(details).toContainText(noteText);
  await expect(details.getByText(title, { exact: true })).toHaveCount(0);
  expect(await downloadBytes('calculation-withdrawn.pdf')).toEqual(original);
});

test('keeps keyboard focus on the intended action through evidence revocation', async ({ page }) => {
  const { route } = await accountEvidenceFixture(page);
  const actor = { id: 'a'.repeat(43), role: 'owner', displayName: 'Project author' };
  const record = { id: 12, projectId: 'worksheet-review', taskId: 7, threadId: 1, revision: 1,
    label: 'Checked result evidence', kind: 'calculation', sharedAt: '2026-11-28T08:00:00.000Z', actor };
  const response = Promise.withResolvers();
  let deletes = 0;
  let revoked = false;
  await page.route((url) => url.pathname === route || url.pathname === route + '/' + record.id, async (entry) => {
    if (entry.request().method() === 'GET') return entry.fulfill({ json: { projectId: record.projectId, taskId: record.taskId,
      evidence: revoked ? [] : [record] } });
    expect(entry.request().method()).toBe('DELETE');
    expect(new URL(entry.request().url()).pathname).toBe(route + '/' + record.id);
    if (++deletes === 1) {
      await response.promise;
      return entry.fulfill({ status: 503, json: { error: 'unavailable' } });
    }
    revoked = true;
    return entry.fulfill({ status: 204 });
  });
  try {
    await joinProject(page);
    await (await sourceToolbarAction(page, 'review', 'Review comments')).press('Enter');
    const review = page.getByRole('dialog', { name: 'Review comments' });
    await button(review, 'AI tasks').press('Enter');
    const opener = button(review, 'Shared manuscript evidence');
    const sharing = page.getByRole('dialog', { name: 'Shared manuscript evidence · Task 7', exact: true });
    const rowName = 'Evidence 12 · ' + record.label;
    const row = sharing.getByRole('article', { name: rowName, exact: true });
    const trigger = button(row, 'Revoke evidence sharing');
    const cancel = button(row, 'Cancel');
    const confirm = button(row, 'Confirm revocation');

    await opener.press('Enter');
    await expect(button(row, 'View evidence')).toHaveAccessibleDescription(rowName);
    await expect(trigger).toHaveAccessibleDescription(rowName);
    await trigger.press('Enter');
    await expect(cancel).toBeFocused();
    expect(deletes).toBe(0);
    await page.keyboard.press('Enter');
    await expect(trigger).toBeFocused();
    await expect(confirm).toHaveCount(0);
    expect(deletes).toBe(0);

    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(sharing).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(deletes).toBe(0);

    await page.keyboard.press('Enter');
    await trigger.press('Enter');
    await page.keyboard.press('Tab');
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => deletes).toBe(1);
    await expect(confirm).toBeDisabled();
    await expect(confirm).toBeFocused();
    await expect(confirm).toHaveCSS('opacity', '0.44');
    await page.keyboard.press('Enter');
    expect(deletes).toBe(1);
    const close = button(sharing, 'Close dialog');
    await page.keyboard.press('Shift+Tab');
    await expect(row.locator('.latex-cloud-original-comments > summary')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(close).toBeFocused();
    response.resolve();
    await expect(sharing.getByRole('alert')).toHaveText('Could not confirm the evidence action.');
    await expect(confirm).toBeEnabled();
    await expect(close).toBeFocused();
    await expect(row).toBeVisible();
    expect(revoked).toBe(false);

    await confirm.press('Enter');
    await expect(row).toHaveCount(0);
    await expect(button(sharing, 'Refresh shared evidence')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
    expect(deletes).toBe(2);
  } finally { response.resolve(); }
});

test('opens the saved worksheet picker from the exact compiled review selection', async ({ page }) => {
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['Reading'], [0.065]]), 'Trials');
  const bytes = new Uint8Array(write(workbook, { bookType: 'xlsx', type: 'buffer' }));
  const file = 'data/results.xlsx';
  const { path, claim, taskRoute, posts, peerEdit } = await accountEvidenceFixture(page, {
    linkedFile: true, staleSecondThread: true, savedFiles: { [file]: bytes },
  });
  const endpoint = taskRoute + '/7/shared-worksheet-evidence';
  const savedHead = { revision: 1, snapshotId: 'compiled-worksheet-head' };
  const context = { ...savedHead, epoch: 0, path: file, threadId: 1 };
  const browserPosts = [];
  const sha256 = hash(bytes);
  const sheet = { index: 0, name: 'Trials' };
  const cells = [{ address: 'A2', value: 0.065, type: 'n' }];
  const projectionSha256 = hash(JSON.stringify(cells));
  const receipt = { id: 'approved-worksheet', projectId: 'worksheet-review', taskId: 7, threadId: 1, revision: 1,
    path: file, kind: 'worksheet_range', sheet, range: 'A2', sha256, projectionSha256, cellCount: 1,
    sharedAt: '2026-12-04T12:00:00Z', actor: { id: 'a'.repeat(43), displayName: 'Project author', role: 'owner' } };
  let shared = false;
  await page.route(url => [endpoint, endpoint + '/preview'].includes(url.pathname), route => {
    const request = route.request();
    expect(request.headers()['x-strata-checkpoint-owner']).toBe('c'.repeat(43));
    if (request.method() === 'GET') {
      const team = request.headers().accept === savedWorksheetTeamEvidenceMediaType;
      return route.fulfill({ json: { projectId: receipt.projectId, taskId: 7,
        epoch: 0, savedHead, attachments: shared && !team ? [receipt] : [] } });
    }
    expect(request.method()).toBe('POST');
    const pathname = new URL(request.url()).pathname;
    const body = request.postDataJSON();
    browserPosts.push({ pathname, body });
    if (pathname.endsWith('/preview')) {
      if (body.range === undefined) {
        expect(body).toEqual(context);
        return route.fulfill({ json: { ...context, sha256, sheets: [sheet] } });
      }
      expect(body).toEqual({ ...context, sheetIndex: 0, range: 'A2' });
      return route.fulfill({ json: { ...context, sha256, sheet, range: 'A2', projectionSha256, cells } });
    }
    expect(body).toEqual({ ...context, sha256, sheetIndex: 0, range: 'A2', projectionSha256 });
    expect(request.headers()['idempotency-key']).toBeTruthy();
    shared = true;
    return route.fulfill({ status: 201, json: { receipt } });
  });

  await joinProject(page);
  const room = page.getByRole('complementary', { name: 'Live collaboration' });
  await expect(room.locator('[data-cloud-save]')).toHaveAttribute('data-cloud-save', 'saved');
  await button(page, 'Compile').click();
  const pdf = page.getByRole('region', { name: 'PDF preview', exact: true });
  const span = pdf.locator('.latex-paper .textLayer span').filter({ hasText: claim }).first();
  await expect(span).toHaveText(claim + '.', { timeout: 65_000 });
  await selectPrintedClaim(page, span, claim);
  await (await pdfToolbarAction(page, 'Ask about this selection')).click();
  const local = page.getByRole('complementary', { name: 'Evidence review' });
  await button(local, 'Read selection').click();
  const mapped = local.getByRole('region', { name: 'Mapped TeX source', exact: true });
  await expect(mapped).toContainText(path);
  const launch = button(mapped, 'Choose a saved worksheet for this selection');
  await launch.press('Enter');
  await expect(local).toBeHidden();
  const review = page.getByRole('dialog', { name: 'Review comments', exact: true });
  const passage = review.getByRole('region', { name: 'Selected manuscript passage', exact: true });
  const match = button(passage, 'Task 7 · Thread 1');
  await expect(match).toBeVisible();
  await expect(button(passage, 'Task 7 · Thread 2')).toHaveCount(0);
  await expect(review.getByRole('textbox', { name: 'Instructions for the AI assistant' })).toHaveCount(0);
  await expect(passage.getByRole('heading', { name: 'Selected manuscript passage', exact: true })).toBeFocused();
  expect(browserPosts).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(launch).toBeFocused();
  await launch.press('Enter');
  await match.press('Enter');
  const sharing = page.getByRole('dialog', { name: 'Shared manuscript evidence · Task 7', exact: true });
  const evidence = sharing.getByRole('region', { name: 'Saved worksheet evidence', exact: true });
  const fileChoice = evidence.getByLabel('Saved XLSX workbook', { exact: true });
  await expect(fileChoice).toBeFocused();
  await expect(evidence.getByLabel('Linked review thread', { exact: true })).toHaveValue('1');
  expect(browserPosts).toEqual([]);
  await fileChoice.selectOption(file);
  await button(evidence, 'Choose worksheet').click();
  await evidence.getByLabel('Worksheet', { exact: true }).selectOption('0');
  await evidence.getByLabel('Cell range', { exact: true }).fill('A2');
  await button(evidence, 'Preview range to share').press('Enter');
  const preview = evidence.getByRole('region', { name: 'Worksheet range to share', exact: true });
  await expect(preview).toContainText('0.065');
  expect(browserPosts.map(({ pathname }) => pathname)).toEqual([endpoint + '/preview', endpoint + '/preview']);
  await button(preview, 'Share evidence').press('Enter');
  await expect(evidence.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  expect(browserPosts.map(({ pathname }) => pathname)).toEqual([endpoint + '/preview', endpoint + '/preview', endpoint]);
  expect(posts).toEqual([]);
  peerEdit();
  await expect(fileChoice).toHaveCount(0);
  expect(browserPosts.map(({ pathname }) => pathname)).toEqual([endpoint + '/preview', endpoint + '/preview', endpoint]);
});

test('shares a single reviewed workbook excerpt for one saved AI task thread', async ({ page, baseURL }, testInfo) => {
  const { path, claim, quote, tex, route, posts, requests, revoked, peerEdit } = await accountEvidenceFixture(page, { loseReceipt: true, twoPages: true });
  const relay = await startWorkspaceReview({ origin: new URL(baseURL).origin });
  try {
    await joinProject(page);
    await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
    const review = page.getByRole('dialog', { name: 'Review comments' });
    await button(review, 'AI tasks').click();
    const instructions = review.getByRole('textbox', { name: 'Instructions for the AI assistant' });
    const draft = 'Keep these instructions while I check the workbook.';
    await instructions.fill(draft);
    const opener = button(review.locator('[data-review-task=\"7\"]'), 'Shared manuscript evidence');
    await opener.press('Enter');
    const sharing = page.getByRole('dialog', { name: 'Shared manuscript evidence' });
    await expect(sharing).toHaveAttribute('aria-modal', 'false');
    await expect(sharing.getByRole('heading', { name: /Shared manuscript evidence/u })).toBeFocused();
    const editorBox = await page.locator('.latex-source').boundingBox();
    const sharingBox = await sharing.boundingBox();
    expect(editorBox).not.toBeNull();
    expect(sharingBox).not.toBeNull();
    expect(editorBox.x + editorBox.width).toBeLessThanOrEqual(sharingBox.x);
    const activeSource = page.locator('.cm-content');
    await activeSource.focus();
    await expect(activeSource).toBeFocused();
    await expect(sharing).toBeVisible();
    const guide = sharing.locator('.latex-cloud-worksheet-guide');
    await expect(guide.locator('summary')).toHaveText('How to add worksheet evidence');
    const preview = button(guide, 'Go to PDF preview');
    await expect(preview).toBeHidden();
    await guide.locator('summary').press('Enter');
    await expect(guide).toContainText('Ask about this selection');
    await expect(guide).toContainText('Include finding and this source');
    await preview.press('Enter');
    await expect(sharing).toHaveCount(0);
    await expect(page.getByLabel('Typeset document', { exact: true })).toBeFocused();
    expect(requests).toEqual([['GET', route]]);
    await button(page, 'Compile').click();
    const pdf = page.getByRole('region', { name: 'PDF preview', exact: true });
    const pageNumber = pdf.getByLabel('PDF page number');
    const download = button(pdf, 'Download PDF');
    const capsule = button(pdf, 'Worksheet evidence');
    const details = pdf.getByRole('dialog', { name: 'Worksheet evidence' });
    async function downloadPdf(name) {
      const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
      const output = testInfo.outputPath(name);
      await file.saveAs(output);
      return readFile(output);
    }
    const span = page.locator('.latex-paper .textLayer span').filter({ hasText: claim }).first();
    await expect(span).toHaveText(claim + '.', { timeout: 65_000 });
    await expect(capsule).toHaveCount(0);
    const initialPdf = await downloadPdf('before-worksheet-preview.pdf');
    await selectPrintedClaim(page, span, claim);
    await (await pdfToolbarAction(page, 'Ask about this selection')).click();
    const local = page.getByRole('complementary', { name: 'Evidence review' });
    await expect(local).toHaveCSS('color-scheme', 'dark');
    await local.getByRole('textbox', { name: 'What would you like to check?' }).fill('Check the reported result.');
    await button(local, 'Ask a local assistant').click();
    const workbook = utils.book_new();
    const worksheet = utils.aoa_to_sheet([['Station', 'Reading'], ['0017', 0.412], ['Outside the recorded cells', 100]]);
    const formula = 'SUM(0.4,0.012)';
    worksheet.B2.f = formula;
    utils.book_append_sheet(workbook, worksheet, 'Trials');
    const filename = 'trial readings.xlsx';
    const workbookBytes = Buffer.from(write(workbook, { bookType: 'xlsx', type: 'buffer' }));
    await writeFile(testInfo.outputPath('trial-readings.xlsx'), workbookBytes);
    const { assistant, call } = await connectEvidenceReview(local, relay, { sources: [
      { name: filename, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: workbookBytes },
    ], sourceRanges: { [filename]: 'A1:B3' } });
    const { value: { target } } = await call('read_evidence_selection');
    expect(target).toMatchObject({ page: 1, quote: claim, revision: 'sha256:' + hash(initialPdf) });
    const { value: { sources } } = await call('list_evidence_sources');
    const workbookScope = sources.find(({ label }) => label === filename);
    const { value: supporting } = await call('read_evidence_source', { sourceId: workbookScope.id, scopeId: workbookScope.scopes[0].id });
    const statement = 'The worksheet records the sample used for the reported result.';
    const { value: finding } = await call('submit_evidence_finding', { targetId: target.id, revision: target.revision,
      operationId: 'worksheet-record', status: 'direct', statement, evidenceIds: [supporting.evidenceId] });
    expect(finding.status).toBe('recorded');
    await assistant.getByRole('button', { name: new RegExp(statement) }).click();
    const workbookDisclosure = assistant.locator('details.evidence-source > summary');
    await expect(workbookDisclosure).toHaveCSS('color', 'rgb(158, 211, 179)');
    await workbookDisclosure.click();
    await button(assistant, 'Include finding and this source').click();
    await expect(button(assistant, 'Included in evidence PDF')).toBeVisible();
    await expect(assistant.locator('.evidence-disclosures > summary')).toHaveCSS('color', 'rgb(158, 211, 179)');
    await page.screenshot({ path: testInfo.outputPath('local-evidence-dark.png') });
    await button(local, 'Close evidence review').click();

    await expect(capsule).toBeInViewport({ ratio: 1 });
    await expect(download).toBeInViewport({ ratio: 1 });
    const paper = pdf.locator('.latex-paper[data-rendered=true]').first();
    const paperBefore = await paper.boundingBox();
    await capsule.press('Enter');
    await expect(details).toHaveAttribute('aria-modal', 'false');
    await expect(details.getByRole('heading')).toBeFocused();
    await expect(details.getByText(claim, { exact: true })).toBeVisible();
    await expect(details.getByText(filename + ' · Trials!A1:B3', { exact: true })).toBeVisible();
    await expect(details.getByText(statement, { exact: true })).toBeVisible();
    await expect(details.getByText('A2 = 0017 | B2 = 0.412', { exact: true })).toBeVisible();
    await expect(details.getByText('B2 · Original Excel formula · ' + formula, { exact: true })).toBeVisible();
    await expect(details.getByText('B2 · Used a formula cache', { exact: true })).toBeVisible();
    await expect(details.getByText('Outside the recorded cells')).toHaveCount(0);
    expect(paperBefore).not.toBeNull();
    expect(await paper.boundingBox()).toEqual(paperBefore);
    await page.screenshot({ path: testInfo.outputPath('worksheet-preview-evidence.png') });
    await page.keyboard.press('Escape');
    await expect(capsule).toBeFocused();
    await button(pdf, 'Next page').click();
    await expect(pageNumber).toHaveValue('2');
    await expect(capsule).toHaveCount(0);
    await button(pdf, 'Previous page').click();
    await expect(pageNumber).toHaveValue('1');
    await expect(capsule).toBeVisible();
    expect(await downloadPdf('after-worksheet-preview.pdf')).toEqual(initialPdf);

    await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
    await expect(instructions).toHaveValue(draft);
    await expect(opener).toBeVisible();
    await opener.press('Enter');
    await expect(guide).toHaveCount(0);
    await sharing.getByLabel('Local manuscript evidence').selectOption({ index: 1 });
    await sharing.getByLabel('Linked review thread').selectOption('2');
    await button(sharing, 'Preview fields to share').click();
    const previewedStatement = sharing.getByText(statement, { exact: true });
    await expect(previewedStatement).toBeVisible();
    await expect(previewedStatement).toHaveAttribute('dir', 'auto');
    await expect(sharing.getByText('A2 = 0017 | B2 = 0.412', { exact: true })).toBeVisible();
    await expect(sharing.getByText('B2 · Original Excel formula · ' + formula, { exact: true })).toBeVisible();
    await expect(sharing.getByText('Outside the recorded cells')).toHaveCount(0);
    expect(requests).toEqual([['GET', route], ['GET', route]]);
    await button(sharing, 'Share evidence').click();
    const retry = button(sharing, 'Retry sharing this evidence');
    await expect(retry).toBeVisible();
    await capsule.press('Enter');
    await expect(details).toBeVisible();
    peerEdit();
    await expect(page.locator('[data-cloud-save]')).toHaveAttribute('data-cloud-save', 'changed');
    await expect(capsule).toHaveCount(0);
    await expect(details).toHaveCount(0);
    await expect(sharing.getByText(/This action shares only the record fields below.*Cloud version 1/u)).toBeVisible();
    await retry.click();
    await expect(sharing.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual(posts[1]);
    expect(posts[0].id).toMatch(/^[a-f0-9]{48}$/u);
    const sent = JSON.parse(posts[0].text);
    expect(sent).toMatchObject({ type: 'share', threadId: 2, revision: 1, evidence: { statement,
      anchor: { path, fileDigest: hash(tex) }, source: { kind: 'workbook', name: filename,
        revision: 'sha256:' + hash(workbookBytes), sheet: 'Trials', range: 'A1:B3' } } });
    expect(tex.slice(sent.evidence.anchor.from, sent.evidence.anchor.to)).toContain(quote);
    expect(sent.evidence.source.rows[1][1]).toMatchObject({ cell: 'B2', value: '0.412', originalFormula: formula });
    expect(Object.keys(sent.evidence).sort()).toEqual(['anchor', 'assessment', 'label', 'recordId', 'source', 'statement']);
    expect(posts[0].text).not.toContain('Outside the recorded cells');
    await button(sharing, 'View evidence').click();
    const evidence = sharing.getByRole('article', { name: /Evidence 1/u });
    const source = evidence.getByRole('region', { name: 'Worksheet evidence' });
    await expect(source.getByText('A2 = 0017 | B2 = 0.412', { exact: true })).toBeVisible();
    await expect(source.getByText('B2 · Original Excel formula · ' + formula, { exact: true })).toBeVisible();
    await expect(evidence.getByRole('region', { name: 'Findings' }).getByText(statement, { exact: true })).toBeVisible();
    await expect(evidence.getByRole('region', { name: 'Location' })).toContainText(path);
    await expect(evidence.getByText('Cloud version 1', { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('saved-evidence-docked.png') });
    await button(sharing, 'Revoke evidence sharing').click();
    expect(revoked()).toBe(false);
    await button(sharing, 'Confirm revocation').click();
    await expect(sharing.getByText('No worksheet, calculation, or chart records have been shared directly for this task.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();
    expect(requests).toEqual([['GET', route], ['GET', route], ['POST', route], ['POST', route], ['GET', route],
      ['GET', route + '/1'], ['DELETE', route + '/1']]);
  } finally { await relay.close(); }
});

test('keeps two worksheet records after reopening the verified cloud manuscript', async ({ page, baseURL }, testInfo) => {
  const { connections, requests } = await accountEvidenceFixture(page, { resumableSource: durableWorksheetSource });
  await checkDurableWorksheetPreview({ page, baseURL, outputPath: (name) => testInfo.outputPath(name) });
  expect(connections()).toBe(3);
  expect(requests).toEqual([]);
});

test('keeps saved reviewer evidence in its native read-only dialog', async ({ page }, testInfo) => {
  const { route, tex, path, quote } = await accountEvidenceFixture(page, { viewer: true });
  const actor = { id: 'a'.repeat(43), role: 'owner', displayName: 'Project author' };
  const record = { id: 12, projectId: 'worksheet-review', taskId: 7, threadId: 1, revision: 1,
    label: 'Saved worksheet excerpt', kind: 'workbook', sharedAt: '2026-11-28T08:00:00.000Z', actor };
  const from = tex.indexOf(quote);
  const evidence = { recordId: 'fixture-saved-excerpt', label: record.label, assessment: 'direct',
    statement: 'The saved method used the worksheet observation.', anchor: { path, from, to: from + quote.length, fileDigest: hash(tex) },
    source: { kind: 'workbook', name: 'Saved controls.xlsx', revision: 'sha256:' + '8'.repeat(64), sheet: 'Controls', range: 'B2',
      sourceRows: 1, sourceColumns: 1, rows: [[{ cell: 'B2', value: '0.295' }]] } };
  const calls = [];
  await page.route((url) => url.pathname === route || url.pathname === route + '/' + record.id, (interception) => {
    const method = interception.request().method();
    const pathname = new URL(interception.request().url()).pathname;
    calls.push([method, pathname]);
    expect(method).toBe('GET');
    return interception.fulfill({ json: pathname === route ? { projectId: record.projectId, taskId: record.taskId, evidence: [record] }
      : { ...record, evidence } });
  });
  await page.goto('latex/?lang=en&view=account');
  const catalog = page.getByRole('dialog', { name: 'Online projects', exact: true });
  await button(catalog, 'View cloud review').press('Enter');
  const review = page.getByRole('dialog', { name: 'View cloud review', exact: true });
  await button(review, 'AI tasks').press('Enter');
  const opener = button(review.locator('[data-review-task=\"7\"]'), 'Shared manuscript evidence');
  await opener.press('Enter');
  const pane = page.getByRole('dialog', { name: 'Shared manuscript evidence · Task 7', exact: true });
  await expect(pane).toBeVisible();
  expect(await pane.evaluate(element => element.matches('dialog:modal'))).toBe(true);
  await button(pane, 'View evidence').press('Enter');
  await expect(pane.getByRole('region', { name: 'Worksheet evidence' })).toContainText('B2 = 0.295');
  await expect(button(pane, 'Share evidence')).toHaveCount(0);
  await expect(button(pane, 'Revoke evidence sharing')).toHaveCount(0);
  await expect(button(pane, 'Open source selection')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('saved-viewer-native-modal.png') });
  await page.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);
  await expect(review).toBeVisible();
  await expect(opener).toBeFocused();
  expect(calls).toEqual([['GET', route], ['GET', route + '/' + record.id]]);
});

async function portableChart({ ordered = false } = {}) {
  const name = ordered ? 'ordered readings.xlsx' : 'monthly readings.xlsx';
  const workbook = utils.book_new();
  const rows = ordered ? [['Point', 'Mean', 'Private notes'], [1, 0.412934271897, 'UNSHARED NOTE'], [2, null], [3, 0.387269134722]] :
    [['Month', 'Mean'], ['2026-01', 0.412934271897], ['2026-02', null], ['2026-03', 0.387269134722]];
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), 'Runs');
  const bytes = Buffer.from(write(workbook, { bookType: 'xlsx', type: 'buffer' }));
  const file = await ExcelBook.open(new File([bytes], name));
  try {
    const { rows } = await file.load(0);
    const reference = { id: 'trial', name, sheet: { index: 0, name: file.sheets[0].name }, range: 'A1:B4',
      revision: 'sha256:' + hash(bytes), header: true };
    const snapshot = { ...reference, kind: 'workbook', documentId: 'local-trials-fixture', left: 0,
      rows: Array.from({ length: 4 }, (_, row) => ({ row, cells: [0, 1].map((column) => {
        const cell = rows.get(row)?.[column];
        return cell ? { ...cell, text: cellText(cell) } : null;
      }) })) };
    const plan = { version: 1, sources: [{ id: 'trial', keys: ['A'] }],
      inputs: [{ id: 'reading', source: 'trial', column: 'B' }], steps: [], output: 'reading' };
    const receipt = calculate(plan, [snapshot]);
    const monthSettings = { xKind: 'month', xKey: 0, seriesKey: null, title: 'Monthly trial readings', xLabel: 'Month',
      yLabel: 'Mean', start: '2026-01', end: '2026-03', interpolation: 'linear' };
    const settings = ordered ? { ...monthSettings, xKind: 'number', title: 'Ordered trial readings', xLabel: 'Point',
      start: '01/2027', end: '2027-06' } : monthSettings;
    return { record: chartEvidenceRecord(buildLineChart(receipt, settings), receipt), reference, settings };
  } finally { await file.reader.close(); }
}

async function prepareSharedChart(sharing) {
  const { record, settings } = await portableChart();
  await sharing.getByLabel('Choose a chart record').setInputFiles({
    name: 'trial-chart.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(record)),
  });
  await sharing.getByLabel('Linked review thread').selectOption('1');
  await button(sharing, 'Preview fields to share').click();
  await expect(sharing.getByText(settings.title, { exact: true }).last()).toBeVisible();
  return settings;
}

test('drops open shared evidence after a remote revocation notice', async ({ page }) => {
  const { route, taskRoute, posts, requests, notifyTask, remoteRevoke, pauseNextList, peerEdit } = await accountEvidenceFixture(page);
  await joinProject(page);
  const { sharing } = await openEvidence(page, requests);
  const settings = await prepareSharedChart(sharing);
  await button(sharing, 'Share evidence').click();
  await expect(sharing.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  const record = sharing.getByRole('article').filter({ hasText: settings.title });
  await button(record, 'View evidence').click();
  await expect(record.getByText('Missing values · Linear interpolation', { exact: true })).toBeVisible();
  peerEdit();
  await expect(page.locator('.cm-content')).toContainText('A collaborator is still editing.');
  await button(record, 'Open source selection').click();
  const warning = sharing.getByRole('alert');
  const locationProblem = 'Could not verify this evidence in the current source file.';
  await expect(warning).toHaveText(locationProblem);

  const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === route && response.request().method() === 'GET');
  const refresh = button(sharing, 'Refresh shared evidence');
  await refresh.click();
  await refreshed;
  await expect(refresh).toBeEnabled();
  await expect(warning).toHaveText(locationProblem);
  const before = requests.length;
  const peer = page.waitForResponse((response) => new URL(response.url()).pathname === taskRoute);
  notifyTask(200);
  await peer;
  expect(requests).toHaveLength(before);

  const held = pauseNextList();
  try {
    notifyTask(7);
    await held.started;
    remoteRevoke();
    notifyTask(7);
    await expect(record).toBeVisible();
    await expect(warning).toHaveText(locationProblem);
  } finally { held.resume(); }
  await expect(record).toHaveCount(0);
  await expect(warning).toHaveCount(0);
  await expect(sharing.getByText('No worksheet, calculation, or chart records have been shared directly for this task.', { exact: true })).toBeVisible();
  expect(requests.slice(before)).toEqual([['GET', route], ['GET', route]]);
  expect(posts).toHaveLength(1);
});

test('shows a committed record’s original discussion and distinguishes its withdrawal from losing the task', async ({ page }) => {
  const { quote, route, requests } = await accountEvidenceFixture(page);
  await joinProject(page);
  const { sharing } = await openEvidence(page, requests);
  const chart = await prepareSharedChart(sharing);
  await button(sharing, 'Share evidence').click();
  const record = sharing.getByRole('article').filter({ hasText: chart.title });
  const original = record.locator('.latex-cloud-original-comments');
  await expect(original.locator('summary')).toHaveText('Linked review thread · Thread 1 · ' + quote);
  const before = requests.length;
  await original.locator('summary').press('Enter');
  await expect(original.locator('blockquote code')).toHaveText(quote);
  await expect(original).toContainText('Record the data provenance.');
  await expect(original.getByRole('button', { name: 'Open review thread 2' })).toHaveCount(0);
  expect(requests).toHaveLength(before);

  await page.route((url) => url.pathname === route + '/1', (read) =>
    read.fulfill({ status: 404, json: { error: 'cloud-evidence-missing' } }));
  await button(record, 'View evidence').click();
  await expect(record).toHaveCount(0);
  await expect(sharing.getByRole('status')).toContainText('This evidence is no longer shared.');
  const refresh = button(sharing, 'Refresh shared evidence');
  await expect(refresh).toBeFocused();
  await page.route((url) => url.pathname === route, (read) =>
    read.fulfill({ status: 404, json: { error: 'not-found' } }));
  await refresh.press('Enter');
  await expect(sharing).toHaveCount(0);
});

test('retains a readable receipt after a declined share or revocation', async ({ page }) => {
  const { route, requests } = await accountEvidenceFixture(page);
  await joinProject(page);
  const { sharing } = await openEvidence(page, requests);
  const chart = await prepareSharedChart(sharing);
  await button(sharing, 'Share evidence').click();
  const record = sharing.getByRole('article').filter({ hasText: chart.title });
  await button(record, 'View evidence').click();
  const detail = record.getByText('Missing values · Linear interpolation', { exact: true });
  await expect(detail).toBeVisible();

  const declined = [];
  await page.route((url) => url.pathname === route || url.pathname === route + '/1', async (entry) => {
    const method = entry.request().method();
    if (method === 'GET') return entry.fallback();
    declined.push(method);
    return entry.fulfill({ status: 404, json: { error: 'not-found' } });
  });
  await button(record, 'Revoke evidence sharing').click();
  await button(record, 'Confirm revocation').press('Enter');
  const alert = sharing.getByRole('alert');
  await expect(alert).toHaveText('Could not confirm the evidence action.');
  await expect(button(record, 'Confirm revocation')).toBeFocused();
  await expect(detail).toBeVisible();
  await button(record, 'Cancel').click();

  await prepareSharedChart(sharing);
  await button(sharing, 'Share evidence').click();
  await expect(alert).toHaveText('Could not confirm the evidence action.');
  await expect(detail).toBeVisible();
  await expect(button(sharing, 'Share evidence')).toBeEnabled();
  expect(declined).toEqual(['DELETE', 'POST']);

  await button(sharing, 'Refresh shared evidence').click();
  await expect(alert).toHaveCount(0);
  await expect(detail).toBeVisible();
  await expect(record).toHaveCount(1);
});

test('clears a recovered share whose evidence was already revoked', async ({ page }) => {
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === sessionStorage && key.startsWith('strata.latex.ai-task-draft.v1/')) {
        throw new DOMException('Test storage refusal', 'QuotaExceededError');
      }
      set.call(this, key, value);
    };
  });
  const { posts, requests, remoteRevoke, peerEdit } = await accountEvidenceFixture(page, { loseReceipt: true });
  await joinProject(page);
  const { sharing } = await openEvidence(page, requests);
  await prepareSharedChart(sharing);
  await button(sharing, 'Share evidence').click();
  const retry = button(sharing, 'Retry sharing this evidence');
  await expect(retry).toBeVisible();
  const keepTab = sharing.getByText('Keep this tab open to preserve AI task drafts and unconfirmed actions.', { exact: true });
  await expect(keepTab).toBeVisible();
  remoteRevoke();
  peerEdit();
  await expect(page.locator('[data-cloud-save]')).toHaveAttribute('data-cloud-save', 'changed');
  await retry.click();
  await expect(sharing.getByText('This evidence is no longer shared.', { exact: true })).toHaveAttribute('role', 'status');
  await expect(retry).toHaveCount(0);
  await expect(keepTab).toHaveCount(0);
  await expect(button(sharing, 'View evidence')).toHaveCount(0);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
});

test('previews an exported chart record at the exact linked saved comment and shares only provenance', async ({ page }, testInfo) => {
  const { path, quote, tex, anchor, route, requests, posts } = await accountEvidenceFixture(page, { staleSecondThread: true });
  const initialReads = [['GET', route], ['GET', route + '?chartThreadId=2&revision=1']];
  const { record, reference, settings } = await portableChart();
  expect(record.derivedSeries[0].intervals[0].points[0].label).toBe('2026-02');
  const json = JSON.stringify(record);
  expect(json).toContain('0.412934271897');
  await joinProject(page);
  await page.setViewportSize({ width: 390, height: 840 });
  const { sharing } = await openEvidence(page, requests, true);
  const upload = sharing.getByLabel('Choose a chart record');
  await upload.setInputFiles({ name: 'invalid-chart.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(sharing.getByRole('alert')).toHaveText(/Could not read the chart record/u);
  await expect(button(sharing, 'Share evidence')).toHaveCount(0);
  await upload.setInputFiles({ name: 'evidence-chart.json', mimeType: 'application/json', buffer: Buffer.from(json) });
  const preview = button(sharing, 'Preview fields to share');
  await sharing.getByLabel('Linked review thread').selectOption('2');
  await preview.click();
  await expect(sharing.getByRole('alert')).toHaveText(/selected comment no longer matches the saved manuscript/u);
  await expect(button(sharing, 'Share evidence')).toHaveCount(0);
  await sharing.getByLabel('Linked review thread').selectOption('1');
  await preview.click();
  await expect(sharing.locator('blockquote')).toHaveText(quote);
  await expect(sharing.getByText('monthly readings.xlsx · Runs!A1:B4', { exact: true })).toBeVisible();
  await expect(sharing.getByText(reference.revision, { exact: true })).toBeVisible();
  await expect(sharing.getByText('Missing values · Linear interpolation', { exact: true })).toBeVisible();
  await expect(sharing.getByText('0.412934271897')).toHaveCount(0);
  expect(requests).toEqual(initialReads);
  expect(await sharing.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1)).toBe(true);
  await button(sharing, 'Share evidence').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('chart-evidence-narrow.png') });
  await button(sharing, 'Share evidence').click();
  await expect(sharing.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  expect(posts).toHaveLength(1);
  const { evidence, ...sent } = JSON.parse(posts[0].text);
  expect(sent).toEqual({ type: 'share', revision: 1, threadId: 1 });
  expect(evidence).toEqual({ recordId: expect.stringMatching(/^[a-f0-9]{48}$/u), label: settings.title, assessment: 'calculated',
    anchor: { path, from: anchor.from, to: anchor.to, fileDigest: hash(tex) },
    source: { kind: 'chart', settings, sources: [{ ...reference, keys: ['A'] }] } });
  expect(posts[0].text).not.toContain('0.412934271897');
  await button(sharing, 'View evidence').click();
  await expect(sharing.getByText('monthly readings.xlsx · Runs!A1:B4', { exact: true })).toBeVisible();
  await expect(sharing.getByText('Missing values · Linear interpolation', { exact: true })).toBeVisible();
  expect(requests).toEqual([...initialReads, ['POST', route], ['GET', route], ['GET', route + '/1']]);
});

test('shares chart provenance on the verified accepted passage of the same task', async ({ page }, testInfo) => {
  const before = '\\textbff';
  const after = '\\textbf';
  const remainder = '{The rate is 6.5\\%. 🧪}\r\nThe station stayed dry.';
  const original = before + remainder;
  const accepted = after + remainder;
  const prefix = '\\documentclass{article}\r\n\\begin{document}\r\n% Reviewed result below.\r\n';
  const separator = '\r\n% Independent result below.\r\n';
  const suffix = separator + accepted + '\r\n\\end{document}\r\n';
  const v1 = prefix + original + suffix;
  const v2 = prefix + accepted + suffix;
  const fixture = await accountEvidenceFixture(page, { resumableSource: v1, originalQuote: original });
  const { projectId, taskId, owner, path, route, requests, posts } = fixture;
  const { record, reference, settings } = await portableChart();
  const chart = JSON.stringify(record);
  const from = prefix.length;
  const anchor = { path, from, to: from + accepted.length, fileDigest: hash(v2) };
  expect(v2.lastIndexOf(accepted)).toBe(anchor.to + separator.length);
  const expectedProof = { projectId, taskId, threadId: 1, revision: 2, anchor };
  const lookups = [];
  let proof;
  await page.route((url) => url.pathname === route && url.searchParams.has('chartThreadId'), (intercept) => {
    const request = intercept.request();
    const { search } = new URL(request.url());
    expect(request.method()).toBe('GET');
    expect(request.headers()['x-strata-checkpoint-owner']).toBe(owner);
    expect(search).toBe('?chartThreadId=1&revision=2');
    lookups.push(search);
    return intercept.fulfill({ json: proof });
  });

  await joinProject(page);
  const editor = page.locator('.cm-content');
  await expect(editor).toContainText(before);
  fixture.publishSavedEdit(from, from + before.length, after, 2);
  const saveStatus = page.locator('[data-header-save-status]');
  await expect(saveStatus).toHaveAttribute('aria-label', 'Cloud · Synced · v2');
  await expect(saveStatus).toBeVisible();
  const { sharing } = await openEvidence(page, requests);
  await sharing.getByLabel('Choose a chart record').setInputFiles({ name: 'accepted-chart.json', mimeType: 'application/json',
    buffer: Buffer.from(chart) });
  await sharing.getByLabel('Linked review thread').selectOption('1');
  const preview = button(sharing, 'Preview fields to share');
  const share = button(sharing, 'Share evidence');
  const alert = sharing.getByRole('alert');
  expect(lookups).toEqual([]);
  expect(posts).toEqual([]);

  const wrongProofs = [
    { ...expectedProof, revision: 3 },
    { ...expectedProof, anchor: { ...anchor, fileDigest: 'malformed' } },
    { ...expectedProof, anchor: { ...anchor, fileDigest: '0'.repeat(64) } },
  ];
  for (const [index, rejected] of wrongProofs.entries()) {
    proof = rejected;
    await preview.press('Enter');
    await expect.poll(() => lookups.length).toBe(index + 1);
    await expect(alert).toBeVisible();
    await expect(preview).toBeEnabled();
    await expect(share).toHaveCount(0);
    expect(posts).toEqual([]);
  }

  proof = expectedProof;
  await preview.press('Enter');
  await expect(share).toBeFocused();
  await expect(sharing.locator('blockquote').filter({ hasText: accepted.split('\r\n')[0] })).toHaveText(accepted);
  await expect(sharing.getByText('monthly readings.xlsx · Runs!A1:B4', { exact: true })).toBeVisible();
  await expect(alert).toHaveCount(0);
  expect(lookups).toEqual(Array(4).fill('?chartThreadId=1&revision=2'));
  expect(posts).toEqual([]);
  await share.press('Enter');
  await expect(sharing.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  expect(posts).toHaveLength(1);
  const body = posts[0].text;
  expect(JSON.parse(body)).toEqual({ type: 'share', revision: 2, threadId: 1,
    evidence: { recordId: expect.stringMatching(/^[a-f0-9]{48}$/u), label: settings.title, assessment: 'calculated', anchor,
      source: { kind: 'chart', settings, sources: [{ ...reference, keys: ['A'] }] } } });
  expect(body).not.toMatch(/0\.412934271897|derivedSeries/u);
  await writeFile(testInfo.outputPath('accepted-chart-share.json'), body);

  await button(sharing, 'View evidence').press('Enter');
  const open = button(sharing, 'Open source selection');
  await open.press('Enter');
  await expect(alert).toHaveText('Could not verify this evidence in the current source file.');
  await expect(sharing).toBeVisible();
  await button(sharing, 'Hide evidence').press('Enter');
  fixture.verifyChartDetail();
  await button(sharing, 'View evidence').press('Enter');
  await open.press('Enter');
  await expect(sharing).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAttribute('aria-label', path);
  await expect.poll(() => editor.evaluate((content) => {
    const selection = document.getSelection();
    const start = selection.getRangeAt(0).startContainer;
    const first = (start.nodeType === Node.TEXT_NODE ? start.parentElement : start).closest('.cm-line');
    return { text: selection.toString(), line: Array.from(content.querySelectorAll('.cm-line')).indexOf(first) + 1 };
  })).toEqual({ text: accepted.replace(/\r\n/gu, '\n'), line: prefix.split('\r\n').length });
  expect((await editor.locator('.cm-line').allTextContents()).join('\n')).toBe(v2.replace(/\r\n/gu, '\n'));
  expect(posts).toHaveLength(1);
});

test('reads chart axis and series columns from each shared worksheet', async ({ page }) => {
  const { path, tex, anchor, route, requests } = await accountEvidenceFixture(page);
  const label = 'Compare survey months';
  const record = { id: 1, projectId: 'worksheet-review', taskId: 7, threadId: 1, revision: 1, label, kind: 'chart',
    sharedAt: '2026-11-28T09:00:00.000Z', actor: { id: 'a'.repeat(43), role: 'owner', displayName: 'Project author' } };
  const sheets = [
    { id: 'north', sheet: { index: 0, name: 'North' }, range: 'A1:C3', keys: ['A', 'B'],
      rows: [['Site', 'Month', 'Reading'], ['Port', '2028-03', 19], ['Port', '2028-04', 27]] },
    { id: 'south', sheet: { index: 1, name: 'South' }, range: 'D1:F3', keys: ['E', 'F'],
      rows: [['Control', 'Site', 'Month'], [11, 'Port', '2028-03'], [12, 'Port', '2028-04']] },
    { id: 'count', sheet: { index: 2, name: 'Control' }, range: 'C1:C3', keys: [], rows: [['Replicate'], ['A'], ['B']] },
  ];
  const workbook = utils.book_new();
  for (const { sheet, range, rows } of sheets) {
    utils.book_append_sheet(workbook, utils.sheet_add_aoa({}, rows, { origin: range.split(':')[0] }), sheet.name);
  }
  const revision = 'sha256:' + hash(write(workbook, { bookType: 'xlsx', type: 'buffer' }));
  const settings = { title: label, xKind: 'month', xKey: 1, seriesKey: 0, xLabel: '', yLabel: '', start: '', end: '', interpolation: 'none' };
  const evidence = { recordId: 'survey-chart', label, assessment: 'calculated',
    anchor: { path, from: anchor.from, to: anchor.to, fileDigest: hash(tex) },
    source: { kind: 'chart', settings,
      sources: sheets.map(({ id, sheet, range, keys }) => ({ id, sheet, range, keys, name: 'Survey.xlsx', revision, header: true })) } };
  await page.route((url) => url.pathname === route || url.pathname === route + '/1', (entry) => {
    const path = new URL(entry.request().url()).pathname;
    requests.push([entry.request().method(), path]);
    return entry.fulfill({ json: path === route ? { projectId: record.projectId, taskId: record.taskId, evidence: [record] } : { ...record, evidence } });
  });

  await joinProject(page);
  await (await sourceToolbarAction(page, 'review', 'Review comments')).press('Enter');
  const review = page.getByRole('dialog', { name: 'Review comments' });
  await button(review, 'AI tasks').press('Enter');
  expect(requests).toEqual([]);
  await button(review, 'Shared manuscript evidence').press('Enter');
  const sharing = page.getByRole('dialog', { name: 'Shared manuscript evidence' });
  await button(sharing, 'View evidence').press('Enter');
  for (const { sheet, range, keys } of sheets) {
    const row = sharing.getByRole('listitem').filter({ hasText: sheet.name + '!' + range });
    if (keys.length) {
      await expect(row.getByText('Horizontal axis · Month (YYYY-MM) · ' + keys[1], { exact: true })).toBeVisible();
      await expect(row.getByText('Series key · ' + keys[0], { exact: true })).toBeVisible();
    } else {
      await expect(row).toBeVisible();
      await expect(row).not.toContainText(/Horizontal axis|Series key/u);
    }
  }
  await expect(sharing.getByText('Evidence fields', { exact: true }).locator('..')).not.toHaveAttribute('open', '');
  expect(requests).toEqual([['GET', route], ['GET', route + '/1']]);
});

test('shares an ordered-number chart with inactive month inputs from an exported record', async ({ page }, testInfo) => {
  const { path, quote, tex, anchor, route, requests, posts } = await accountEvidenceFixture(page);
  const { record, reference, settings } = await portableChart({ ordered: true });
  const json = JSON.stringify(record);
  expect(readChartEvidenceRecord(JSON.parse(json)).settings).toEqual(settings);
  expect(record.derivedSeries[0].intervals[0].points[0].label).toBe('2');
  await writeFile(testInfo.outputPath('ordered-chart-local.json'), json);

  await joinProject(page);
  const { sharing } = await openEvidence(page, requests);
  const filename = 'ordered-chart.json';
  await sharing.getByLabel('Choose a chart record').setInputFiles({
    name: filename, mimeType: 'application/json', buffer: Buffer.from(json),
  });
  const alert = sharing.getByRole('alert');
  await expect(sharing.getByText(filename, { exact: true }).or(alert)).toBeVisible();
  expect(await alert.allTextContents()).toEqual([]);
  await sharing.getByLabel('Linked review thread').selectOption('1');
  await button(sharing, 'Preview fields to share').click();
  await expect(sharing.locator('blockquote')).toHaveText(quote);
  await expect(sharing.getByText('Horizontal axis · Ordered numbers · A', { exact: true })).toBeVisible();
  await expect(sharing.getByText('Missing values · Linear interpolation', { exact: true })).toBeVisible();
  await expect(sharing.getByText('ordered readings.xlsx · Runs!A1:B4', { exact: true })).toBeVisible();
  await expect(sharing.getByText(reference.revision, { exact: true })).toBeVisible();
  await expect(sharing.getByText('01/2027', { exact: true })).toHaveCount(0);
  await expect(sharing.getByText('2027-06', { exact: true })).toHaveCount(0);
  expect(requests).toEqual([['GET', route]]);
  expect(posts).toHaveLength(0);

  await button(sharing, 'Share evidence').click();
  await expect(sharing.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  expect(posts).toHaveLength(1);
  const body = posts[0].text;
  await writeFile(testInfo.outputPath('ordered-chart-shared.json'), body);
  expect(JSON.parse(body)).toEqual({ type: 'share', revision: 1, threadId: 1,
    evidence: { recordId: expect.stringMatching(/^[a-f0-9]{48}$/u), label: settings.title, assessment: 'calculated',
      anchor: { path, from: anchor.from, to: anchor.to, fileDigest: hash(tex) },
      source: { kind: 'chart', settings: { ...settings, start: '', end: '' }, sources: [{ ...reference, keys: ['A'] }] } } });
  expect(body).not.toMatch(/01\/2027|2027-06|0\.412934271897|UNSHARED NOTE|derivedSeries/u);
  await button(sharing, 'View evidence').click();
  await expect(sharing.getByText('Horizontal axis · Ordered numbers · A', { exact: true })).toBeVisible();
  expect(requests).toEqual([['GET', route], ['POST', route], ['GET', route], ['GET', route + '/1']]);
});

test('opens shared evidence in its source file and refuses offsets after a peer changes that file', async ({ page }) => {
  const { path, quote, requests, posts, peerEdit, peerUnrelatedEdit } = await accountEvidenceFixture(page, { linkedFile: true });
  const { record } = await portableChart();
  await joinProject(page);
  const { opener, sharing } = await openEvidence(page, requests);
  await sharing.getByLabel('Choose a chart record').setInputFiles({
    name: 'trial-chart.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(record)),
  });
  await sharing.getByLabel('Linked review thread').selectOption('1');
  await button(sharing, 'Preview fields to share').click();
  await button(sharing, 'Share evidence').click();
  await expect(sharing.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  expect(JSON.parse(posts[0].text).evidence.anchor.path).toBe(path);
  await button(sharing, 'View evidence').click();
  const source = button(sharing, 'Open source selection');
  await expect(source).toBeVisible({ timeout: 8000 });

  peerUnrelatedEdit();
  const editor = page.locator('.cm-content');
  await expect(editor).toContainText('A collaborator is editing the main file.');
  await source.press('Enter');
  await expect(sharing).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveAttribute('aria-label', path);
  await expect.poll(() => page.evaluate(() => document.getSelection().toString())).toBe(quote);

  await opener.click();
  await button(sharing, 'View evidence').click();
  peerEdit();
  await expect(editor).toContainText('A collaborator is still editing.');
  await source.click();
  await expect(sharing.getByRole('alert')).toHaveText('Could not verify this evidence in the current source file.');
  await expect(sharing.getByText('monthly readings.xlsx · Runs!A1:B4', { exact: true })).toBeVisible();
  expect(posts).toHaveLength(1);

  await page.keyboard.press('Escape');
  await expect(sharing).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.setViewportSize({ width: 760, height: 900 });
  const panels = page.getByRole('navigation', { name: 'Workbench panels' });
  await expect(button(panels, 'Review')).toHaveAttribute('aria-pressed', 'true');
  await button(panels, 'Source').click();
  await editor.press('Control+End');
  await expect(editor).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.getSelection().toString())).toBe('');
  await button(panels, 'Preview').click();
  await button(panels, 'Source').click();
  await editor.focus();
  await expect(editor).toHaveAttribute('aria-label', path);
  await expect.poll(() => page.evaluate(() => document.getSelection().toString())).toBe('');
});

test('keeps a shared chart readable when its original figure source is recreated with identical text', async ({ page }, testInfo) => {
  const { claim, quote, requests, route, recreateSource } = await accountEvidenceFixture(page, { linkedFile: true });
  await joinProject(page);
  await page.setViewportSize({ width: 760, height: 900 });
  const panels = page.getByRole('navigation', { name: 'Workbench panels' });
  await button(panels, 'Preview').press('Enter');
  await button(page, 'Compile').press('Enter');
  const printed = page.locator('.latex-stage .textLayer span[role="presentation"]').filter({ hasText: claim }).first();
  await expect(printed).toContainText(claim, { timeout: 65_000 });

  const { sharing } = await openEvidence(page, requests, true);
  await prepareSharedChart(sharing);
  await button(sharing, 'Share evidence').press('Enter');
  await expect(sharing.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  recreateSource();
  await expect(page.locator('[data-cloud-save]')).toHaveAttribute('data-cloud-save', 'changed');
  await button(sharing, 'View evidence').press('Enter');
  const source = button(sharing, 'Open source selection');
  await source.press('Enter');
  await expect(sharing.getByRole('alert')).toHaveText('Could not verify this evidence in the current source file.');
  await expect(source).toBeFocused();
  await expect(sharing.getByText('monthly readings.xlsx · Runs!A1:B4', { exact: true })).toBeVisible();
  const original = sharing.locator('article .latex-cloud-original-comments');
  await original.locator('summary').press('Enter');
  await expect(original.locator('blockquote code')).toHaveText(quote);
  await expect(original.getByText('Record the data provenance.', { exact: true })).toBeVisible();
  expect(requests).toEqual([['GET', route], ['POST', route], ['GET', route], ['GET', route + '/1']]);
  await sharing.screenshot({ path: testInfo.outputPath('chart-original-unavailable.png') });
});

test('retries the exact unconfirmed evidence share after closing and reloading the workbench', async ({ page }) => {
  const { posts, requests, quote } = await accountEvidenceFixture(page, { loseReceipt: true });
  const { record, settings } = await portableChart();
  await joinProject(page);
  const { opener, sharing } = await openEvidence(page, requests);
  await sharing.getByLabel('Choose a chart record').setInputFiles({
    name: 'trial-chart.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(record)),
  });
  const threadPicker = sharing.getByLabel('Linked review thread');
  await expect(threadPicker).toHaveValue('');
  await threadPicker.selectOption({ label: 'Thread 1 · ' + quote });
  const original = sharing.locator('.latex-dialog-form .latex-cloud-original-comments');
  await original.locator('summary').press('Enter');
  await expect(original.locator('blockquote code')).toHaveText(quote);
  await expect(original.getByText('Record the data provenance.', { exact: true })).toBeVisible();
  await expect(original.getByText('Check the reported number.', { exact: true })).toHaveCount(0);
  expect(posts).toHaveLength(0);
  await original.locator('summary').press('Enter');
  await button(sharing, 'Preview fields to share').click();
  await expect(button(sharing, 'Share evidence')).toBeFocused();
  await button(sharing, 'Share evidence').click();
  const retry = button(sharing, 'Retry sharing this evidence');
  await expect(retry).toBeVisible();
  await expect(retry).toBeFocused();
  expect(posts).toHaveLength(1);

  await page.keyboard.press('Escape');
  await expect(sharing).toHaveCount(0);
  await opener.click();
  await expect(retry).toBeVisible();
  await expect(sharing.getByText(settings.title, { exact: true }).first()).toBeVisible();
  await expect(original.locator('summary')).toHaveText('Linked review thread · Thread 1 · ' + quote);
  await expect(threadPicker).toHaveCount(0);
  expect(posts).toHaveLength(1);

  await page.keyboard.press('Escape');
  await joinProject(page);
  await (await sourceToolbarAction(page, 'review', 'Review comments')).click();
  const review = page.getByRole('dialog', { name: 'Review comments' });
  await button(review, 'AI tasks').click();
  await opener.click();
  await expect(retry).toBeVisible();
  await expect(original.locator('summary')).toHaveText('Linked review thread · Thread 1 · ' + quote);
  await original.locator('summary').press('Enter');
  await expect(original.getByText('Record the data provenance.', { exact: true })).toBeVisible();
  await expect(original.locator('blockquote code')).toHaveText(quote);
  expect(posts).toHaveLength(1);
  await retry.click();
  await expect(sharing.getByText('Evidence sharing confirmed.', { exact: true })).toBeVisible();
  await expect(button(sharing, 'Refresh shared evidence')).toBeFocused();
  expect(posts).toHaveLength(2);
  expect(posts[1]).toEqual(posts[0]);
  await page.keyboard.press('Escape');
  await opener.click();
  await expect(button(sharing, 'View evidence')).toHaveCount(1);
  await expect(retry).toHaveCount(0);
});

async function repositoryEvidenceFixture(page) {
  const source = ['\\documentclass{article}', '\\pagestyle{empty}', '\\begin{document}',
    'Station calibration procedure.', '\\newpage', 'The reported result was 6.5\\%.', '\\end{document}', ''].join('\n');
  const { anchor, claim, requests, posts, taskRoute, tex, notifyTask } = await accountEvidenceFixture(page, { resumableSource: source });
  const endpoint = taskRoute + '/7/evidence-proposals';
  const repository = { host: 'github.com', owner: 'synthetic-lab', repository: 'trial-estimates',
    commit: '4ba78f109fdb124377219efad2639c5778a1b073', path: 'analysis inputs/étude.R', fromLine: 27, toLine: 41 };
  const blob = 'https://github.com/synthetic-lab/trial-estimates/blob/';
  const suffix = '/analysis%20inputs/%C3%A9tude.R?plain=1#L27-L41';
  const pinnedUrl = blob + repository.commit + suffix;
  const branchUrl = blob + 'main' + suffix;
  const receipt = { projectId: 'worksheet-review', taskId: 7, threadId: 1, revision: 1, kind: 'link',
    state: 'approved', verification: 'unverified', submittedBy: { id: 'e'.repeat(43), role: 'editor', displayName: 'Study reviewer' },
    mcpClient: { kind: 'oauth', name: 'Estimation review' }, submittedAt: '2026-12-04T16:00:00.000Z' };
  const pinned = { ...receipt, id: 'd0b98938-f092-4abd-af1f-a34a77958490', title: 'Fixed estimation evidence' };
  const branch = { ...receipt, id: 'd0b98938-f092-4abd-af1f-a34a77958491', title: 'Moving branch reference' };
  const unquoted = { ...receipt, id: 'd0b98938-f092-4abd-af1f-a34a77958492', title: 'Pinned reference without quoted lines' };
  const scope = { path: anchor.path, from: anchor.from, to: anchor.to, fileDigest: hash(tex) };
  const why = 'These settings explain how the reported estimate was calculated.';
  const quotedLines = ['# Étalonnage de la station', 'set.seed(421L)',
    ...Array.from({ length: 13 }, (_, index) => `trial_${index + 1} <- ${421 + index}L`)];
  const contextLines = Array.from({ length: repository.fromLine - 1 }, (_, index) => `# Setup line ${index + 1}`);
  const localFile = (lines) => ({ name: 'étude.R', mimeType: 'text/plain', buffer: Buffer.from(lines.join('\r\n') + '\r\n') });
  const matching = localFile([...contextLines, ...quotedLines, '# End of inputs']);
  const shifted = localFile([...contextLines, '# Inserted before the quoted lines', ...quotedLines]);
  const tooShort = localFile(contextLines.slice(0, 5));
  const evidence = new Map([
    [pinned.id, { ...pinned, anchor: scope, why, repositorySource: repository,
      data: { url: pinnedUrl, title: 'Estimation input listing', quote: quotedLines.join('\n') } }],
    [branch.id, { ...branch, anchor: scope, why,
      data: { url: branchUrl, title: 'Working estimation file', quote: 'The current branch may change.' } }],
    [unquoted.id, { ...unquoted, anchor: scope, why, repositorySource: repository,
      data: { url: pinnedUrl, title: 'Estimation input reference' } }],
  ]);
  let withdrawn = false;
  const readIds = [];
  await page.route(url => url.pathname === endpoint || url.pathname.startsWith(endpoint + '/'), (route) => {
    const request = route.request();
    expect(request.method()).toBe('GET');
    expect(request.headers()['x-strata-checkpoint-owner']).toBe('c'.repeat(43));
    const path = new URL(request.url()).pathname;
    if (path === endpoint) return route.fulfill({ json: { projectId: receipt.projectId,
      taskId: 7, currentRevision: 1, mayReview: true, attachments: withdrawn ? [branch, unquoted] : [pinned, branch, unquoted] } });
    const id = path.slice(endpoint.length + 1);
    expect(evidence.has(id)).toBe(true);
    if (withdrawn && id === pinned.id) return route.fulfill({ status: 404, json: { error: 'cloud-evidence-missing' } });
    readIds.push(id);
    return route.fulfill({ json: evidence.get(id) });
  });
  return { claim, requests, posts, repository, pinned, branch, unquoted, branchUrl, why, matching, shifted, tooShort, evidence, readIds,
    withdraw() { withdrawn = true; notifyTask(7); } };
}

async function openRepositoryEvidence(page, requests) {
  await joinProject(page);
  const pdf = page.getByRole('region', { name: 'PDF preview', exact: true });
  const active = pdf.locator('.latex-paper[data-active=true][data-rendered=true]');
  await expect(active).toHaveAttribute('data-page', '1', { timeout: 65_000 });
  const { sharing } = await openEvidence(page, requests);
  await sharing.getByText('AI evidence proposals', { exact: true }).press('Enter');
  return { pdf, active, sharing };
}

test('checks a referenced local CSV by fingerprint without sending its bytes or accepting a claim', async ({ page }, testInfo) => {
  const { requests, posts, pinned, branch, unquoted, evidence } = await repositoryEvidenceFixture(page);
  const bytes = Buffer.from('plant,height\n' + 'alder,23\n'.repeat(250000));
  const data = { path: 'experiment/measurements.csv', bytes: bytes.length, sha256: hash(bytes) };
  for (const [entry, location, title] of [[pinned, { sheet: 'Field', range: 'B2:B81' }, 'Baseline heights'],
    [branch, { fromLine: 21, toLine: 38 }, 'Field log'], [unquoted, { page: 7 }, 'Survey map']]) {
    entry.kind = 'local_file';
    entry.title = title;
    const { anchor, why } = evidence.get(entry.id);
    const path = location.page ? 'survey.pdf' : data.path;
    evidence.set(entry.id, { ...entry, anchor, why, data: { ...data, path, location } });
  }
  const { sharing } = await openRepositoryEvidence(page, requests);
  const card = sharing.getByRole('article').filter({ hasText: pinned.title });
  await button(card, 'View evidence').click();
  const reference = card.locator('.latex-file-reference');
  await expect(reference).toContainText(data.path);
  await expect(reference.locator('strong')).toHaveText('Field!B2:B81');
  await expect(reference.locator('details code')).toBeHidden();
  await expect(reference).toContainText('Comparing a file does not upload it.');
  const network = [];
  const observe = request => { if (/^https?:/u.test(request.url())) network.push(request.url()); };
  page.context().on('request', observe);
  try {
    for (const match of [false, true]) {
      const buffer = Buffer.from(bytes);
      if (!match) buffer[buffer.length - 2]++;
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(reference, 'Compare with a local file').press('Enter')]);
      await chooser.setFiles({ name: 'renamed.csv', mimeType: 'text/csv', buffer });
      await expect(reference.getByRole('status')).toHaveText('renamed.csv · ' + (match
        ? 'The file matches the recorded fingerprint.' : 'The file differs from the recorded fingerprint.'));
    }
    expect(network).toEqual([]);
  } finally { page.context().off('request', observe); }
  await expect(card).toContainText('Unverified');
  await card.screenshot({ path: testInfo.outputPath('local-reference.png') });
  await reference.locator('summary').press('Enter');
  await expect(reference.locator('details code')).toHaveText(data.sha256);
  for (const [entry, position] of [[branch, 'Lines 21–38'], [unquoted, 'Page 7']]) {
    const next = sharing.getByRole('article').filter({ hasText: entry.title });
    await button(next, 'View evidence').click();
    await expect(next.locator('.latex-file-reference-path strong')).toHaveText(position);
    await expect(next.locator('.latex-file-reference').getByRole('status')).toBeEmpty();
  }
  expect(posts).toEqual([]);
});

test('shows pinned GitHub evidence beside its printed passage and compares quoted lines locally', async ({ page, baseURL }, testInfo) => {
  const origin = new URL(baseURL).origin;
  const unexpected = [];
  await page.context().route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (!['http:', 'https:'].includes(url.protocol) || url.origin === origin) return route.continue();
    unexpected.push(url.href);
    return route.abort('blockedbyclient');
  });
  await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
  const { claim, requests, posts, repository, pinned, branch, unquoted, branchUrl, why, matching, shifted, tooShort, evidence, readIds,
    withdraw } = await repositoryEvidenceFixture(page);

  const compare = (card) => button(card, 'Compare with a local file');
  const fingerprint = (card) => card.getByText('Local file SHA-256', { exact: true });
  const matches = 'The selected file matches the quoted lines.';
  const differs = 'The selected file differs from the quoted lines.';
  const outside = 'The cited lines are outside the selected file.';

  async function expectNoComparison(card) {
    await expect(compare(card)).toBeEnabled();
    await expect(card.getByRole('status')).toBeEmpty();
    await expect(fingerprint(card)).toHaveCount(0);
  }

  async function compareLocal(card, file, result) {
    const localRequests = [];
    const observe = (request) => {
      if (/^https?:/u.test(request.url())) localRequests.push([request.method(), request.url()]);
    };
    page.context().on('request', observe);
    try {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), compare(card).press('Enter')]);
      await chooser.setFiles(file);
      await expect(card.getByRole('status')).toHaveText(file.name + ' · ' + result);
      if (result === outside) await expect(fingerprint(card)).toHaveCount(0);
      else {
        await expect(fingerprint(card)).toBeVisible();
        await fingerprint(card).press('Enter');
        await expect(card.getByText(hash(file.buffer), { exact: true })).toBeVisible();
      }
      expect(localRequests).toEqual([]);
    } finally {
      page.context().off('request', observe);
    }
  }

  async function checkLink(card, item) {
    const { data } = evidence.get(item.id);
    const link = card.getByRole('link', { name: data.title, exact: true });
    await expect(link).toHaveAttribute('href', data.url);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /\bnoopener\b/u);
    await expect(link).toHaveAttribute('rel', /\bnoreferrer\b/u);
    if (data.quote) await expect(card.locator('blockquote')).toHaveText(data.quote);
    else await expect(card.locator('blockquote')).toHaveCount(0);
    await expect(card).toContainText('paper.tex · Linked review thread 1');
    await expect(card).toContainText(why);
    if (item !== branch) {
      await expect(card.getByText('GitHub · synthetic-lab/trial-estimates', { exact: true })).toBeVisible();
      await expect(card.getByText('File analysis inputs/étude.R · Lines 27–41', { exact: true })).toBeVisible();
      await expect(card.locator('code[dir=ltr]')).toHaveText(repository.commit);
    } else {
      await expect(card.getByText(branchUrl, { exact: true })).toBeVisible();
      await expect(card.getByText('Lines 27–41')).toHaveCount(0);
      await expect(card.locator('code')).toHaveCount(0);
    }
    if (item === pinned) await expectNoComparison(card);
    else await expect(compare(card)).toHaveCount(0);
  }

  const { pdf, active, sharing } = await openRepositoryEvidence(page, requests);
  expect(readIds).toEqual([]);
  for (const item of [branch, unquoted, pinned]) {
    const card = sharing.getByRole('article').filter({ hasText: item.title });
    await expect(card).toContainText('Shared · Unverified');
    await button(card, 'View evidence').click();
    await checkLink(card, item);
  }
  expect(readIds).toEqual([branch.id, unquoted.id, pinned.id]);

  const pinnedCard = sharing.getByRole('article').filter({ hasText: pinned.title });
  await compareLocal(pinnedCard, matching, matches);
  await expect(pinnedCard).toContainText('Shared · Unverified');
  await button(pinnedCard, 'Hide evidence').click();
  await expect(compare(pinnedCard)).toHaveCount(0);
  await button(pinnedCard, 'View evidence').click();
  await expectNoComparison(pinnedCard);
  expect(readIds).toEqual([branch.id, unquoted.id, pinned.id, pinned.id]);
  await button(pinnedCard, 'Show on PDF').press('Enter');
  await expect(sharing).toHaveCount(0);
  await expect(active).toHaveAttribute('data-page', '2');
  await expect(active.locator('.textLayer')).toContainText(claim);
  await expect(active.locator('.latex-pdf-highlight[data-evidence=true]')).toHaveCount(1);
  const capsule = button(pdf, 'Shared manuscript evidence · 3');
  await expect(capsule).toBeEnabled();
  await capsule.press('Enter');
  const dialog = pdf.getByRole('dialog', { name: 'Shared manuscript evidence', exact: true });
  await expect(dialog).toContainText('Shared · Unverified');
  await expect(dialog).toContainText('Cloud version 1');
  await expect(dialog.getByRole('heading')).toBeFocused();
  const pinnedDetails = dialog.getByRole('article', { name: pinned.title, exact: true });
  await checkLink(pinnedDetails, pinned);
  await compareLocal(pinnedDetails, shifted, differs);
  await compareLocal(pinnedDetails, tooShort, outside);
  await expect(dialog).toContainText('Shared · Unverified');
  const pinnedSummary = pinnedDetails.getByText(pinned.title, { exact: true });
  await pinnedSummary.press('Enter');
  await expect(pinnedDetails.locator('input[type=file]')).toHaveCount(0);
  await pinnedSummary.press('Enter');
  await expectNoComparison(pinnedDetails);
  await compareLocal(pinnedDetails, matching, matches);
  const unquotedDetails = dialog.getByRole('article', { name: unquoted.title, exact: true });
  await unquotedDetails.getByText(unquoted.title, { exact: true }).press('Enter');
  await checkLink(unquotedDetails, unquoted);
  const branchDetails = dialog.getByRole('article', { name: branch.title, exact: true });
  const branchSummary = branchDetails.getByText(branch.title, { exact: true });
  await expect(branchDetails.getByRole('link')).toBeHidden();
  await branchSummary.press('Enter');
  await checkLink(branchDetails, branch);
  await branchSummary.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(capsule).toBeFocused();
  await capsule.press('Enter');
  await expectNoComparison(pinnedDetails);
  await compareLocal(pinnedDetails, matching, matches);
  await expect(dialog).toContainText('Shared · Unverified');
  expect(readIds.slice(4).sort()).toEqual([branch.id, pinned.id, unquoted.id].sort());
  await dialog.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  expect(await dialog.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const heading = dialog.locator('header[data-pinned]');
  await expect(heading).toBeInViewport();
  await expect(heading.getByText(/Shared · Unverified/u)).toBeInViewport();
  await expect(button(heading, 'Close dialog')).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('repository-local-quote.png') });

  withdraw();
  await expect(dialog).toHaveCount(0);
  await expect(capsule).toHaveCount(0);
  await expect(active.locator('.latex-pdf-highlight[data-evidence=true]')).toHaveCount(0);
  expect(posts).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('checks a pinned public GitHub file only on request and clears the comparison with its evidence', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const { requests, posts, repository, pinned, branch, unquoted, matching, shifted, withdraw } = await repositoryEvidenceFixture(page);
  const rawUrl = 'https://raw.githubusercontent.com/synthetic-lab/trial-estimates/' + repository.commit + '/analysis%20inputs/%C3%A9tude.R';
  const context = page.context();
  const unexpected = [];
  const rawRequests = [];
  let reply;

  // Record the signal used by the real browser fetch while the route holds a late response.
  await page.addInitScript((url) => {
    const request = window.fetch.bind(window);
    window.repositoryCheckSignals = [];
    window.fetch = (input, options) => {
      const address = input instanceof Request ? input.url : String(input);
      if (address === url) window.repositoryCheckSignals.push(options?.signal ?? input?.signal);
      return request(input, options);
    };
  }, rawUrl);
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!['http:', 'https:'].includes(url.protocol) || url.origin === origin) return route.continue();
    if (url.href !== rawUrl || !reply) {
      unexpected.push([request.method(), url.href]);
      return route.abort('blockedbyclient');
    }

    const current = reply;
    reply = undefined;
    try {
      expect(request.method()).toBe('GET');
      expect(request.postData()).toBeNull();
      const headers = await request.allHeaders();
      expect(headers.origin).toBe(origin);
      for (const name of ['authorization', 'cookie', 'referer', 'x-strata-checkpoint-owner']) {
        expect(headers[name]).toBeUndefined();
      }
      rawRequests.push(url.href);
      await current.hold;
      const send = current.error ? route.abort(current.error)
        : route.fulfill({ status: current.status ?? 200, contentType: 'text/plain; charset=utf-8',
          headers: { 'access-control-allow-origin': origin }, body: current.body });
      await send.catch(async failure => {
        if (!current.hold || !await page.evaluate(index => window.repositoryCheckSignals[index]?.aborted, current.index)) throw failure;
      });
    } finally {
      current.finished?.resolve();
    }
  });

  const publicCheck = (card) => button(card, 'Check public GitHub file');
  const digest = (card) => card.getByText('Public GitHub file SHA-256', { exact: true });
  const unavailable = 'Could not compare this public GitHub file.';

  async function expectUnstarted(card) {
    await expect(publicCheck(card)).toBeEnabled();
    await expect(card.getByRole('status')).toBeEmpty();
    await expect(digest(card)).toHaveCount(0);
  }

  async function startCheck(card, result) {
    const index = rawRequests.length;
    reply = { ...result, index };
    await publicCheck(card).press('Enter');
    await expect.poll(() => rawRequests.length).toBe(index + 1);
    return index;
  }

  async function checkResult(card, result, message, bytes) {
    const network = [];
    const observe = (request) => {
      if (/^https?:/u.test(request.url())) network.push([request.method(), request.url()]);
    };
    context.on('request', observe);
    try {
      await startCheck(card, result);
      await expect(card.getByRole('status')).toHaveText(message);
      await expect(publicCheck(card)).toBeEnabled();
      if (bytes) {
        await digest(card).press('Enter');
        await expect(card.getByText(hash(bytes), { exact: true })).toBeVisible();
      } else await expect(digest(card)).toHaveCount(0);
      expect(network).toEqual([['GET', rawUrl]]);
    } finally {
      context.off('request', observe);
    }
  }

  async function cancelCheck(card, dismiss) {
    const resume = Promise.withResolvers();
    const finished = Promise.withResolvers();
    try {
      const index = await startCheck(card, { body: matching.buffer, hold: resume.promise, finished });
      await expect(card.getByRole('status')).toHaveText('Checking public GitHub file');
      await expect(publicCheck(card)).toBeDisabled();
      await dismiss();
      await expect.poll(() => page.evaluate(i => window.repositoryCheckSignals[i]?.aborted, index)).toBe(true);
    } finally {
      resume.resolve();
    }
    await finished.promise;
  }

  const { pdf, active, sharing } = await openRepositoryEvidence(page, requests);
  const taskCard = (item) => sharing.getByRole('article').filter({ hasText: item.title });
  for (const item of [branch, unquoted]) {
    await button(taskCard(item), 'View evidence').click();
    await expect(taskCard(item).getByRole('link')).toBeVisible();
    await expect(publicCheck(taskCard(item))).toHaveCount(0);
  }
  const pinnedTask = taskCard(pinned);
  const showTaskEvidence = button(pinnedTask, 'View evidence');
  await showTaskEvidence.click();
  await expectUnstarted(pinnedTask);
  await expect(publicCheck(pinnedTask)).toHaveAccessibleDescription('This sends the repository, commit, and file path to GitHub.');
  expect(rawRequests).toEqual([]);
  expect(unexpected).toEqual([]);

  await checkResult(pinnedTask, { body: matching.buffer },
    'The quoted lines match GitHub’s public response for this commit.', matching.buffer);
  await expect(pinnedTask).toContainText('Shared · Unverified');
  await checkResult(pinnedTask, { status: 404, body: '404: Not Found' }, unavailable);
  await cancelCheck(pinnedTask, () => button(pinnedTask, 'Hide evidence').click());
  await showTaskEvidence.click();
  await expectUnstarted(pinnedTask);

  await button(pinnedTask, 'Show on PDF').press('Enter');
  await expect(sharing).toHaveCount(0);
  await expect(active).toHaveAttribute('data-page', '2');
  const capsule = button(pdf, 'Shared manuscript evidence · 3');
  await capsule.press('Enter');
  const dialog = pdf.getByRole('dialog', { name: 'Shared manuscript evidence', exact: true });
  const pinnedPdf = dialog.getByRole('article', { name: pinned.title, exact: true });
  const title = pinnedPdf.getByText(pinned.title, { exact: true });
  await expectUnstarted(pinnedPdf);
  await checkResult(pinnedPdf, { body: shifted.buffer },
    'The quoted lines differ from GitHub’s public response for this commit.', shifted.buffer);
  await expect(dialog).toContainText('Shared · Unverified');
  await checkResult(pinnedPdf, { error: 'connectionfailed' }, unavailable);

  await cancelCheck(pinnedPdf, () => title.press('Enter'));
  await title.press('Enter');
  await expectUnstarted(pinnedPdf);
  await cancelCheck(pinnedPdf, () => title.press('Escape'));
  await expect(dialog).toHaveCount(0);
  await expect(capsule).toBeFocused();
  await capsule.press('Enter');
  await expectUnstarted(pinnedPdf);
  await cancelCheck(pinnedPdf, withdraw);
  await expect(dialog).toHaveCount(0);
  await expect(capsule).toHaveCount(0);
  await expect(active.locator('.latex-pdf-highlight[data-evidence=true]')).toHaveCount(0);
  expect(rawRequests).toHaveLength(8);
  expect(posts).toEqual([]);
  expect(unexpected).toEqual([]);
});
