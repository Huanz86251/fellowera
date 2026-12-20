import { readFile } from 'node:fs/promises';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { expect, test } from '@playwright/test';
import { original, withMergeRoom } from './accountRoomPair.mjs';
import { png } from './source-image-fixtures.js';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const editor = page => page.locator('.latex-source .cm-content');
const saved = page => expect(page.locator('.latex-local')).toHaveAttribute('data-save-state', 'saved');

async function beforeMergeSource(page, path) {
  return page.evaluate(async path => {
    const id = sessionStorage.getItem('strata.latex.last.v1');
    const open = indexedDB.open('strata-latex/' + id);
    const db = await new Promise(resolve => { open.onsuccess = () => resolve(open.result); });
    const request = db.transaction('custom').objectStore('custom').get('recovery');
    const entries = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
    db.close();
    return entries.find(entry => entry.reason === 'before-room-sync')?.files[path];
  }, path);
}

async function edit(page, label) {
  await editor(page).locator('.cm-line').filter({ hasText: 'Discussion starts here.' }).click();
  await editor(page).press('Home');
  await page.keyboard.insertText(label + ' ');
  await editor(page).press('ArrowDown');
  await editor(page).press('End');
  await page.keyboard.insertText('\n% ' + label + '-ONLY');
  await saved(page);
}

test('two signed editors review a same-line merge and two independent lines against the pre-sync draft', async ({ browser, context }, info) => {
  test.setTimeout(90_000);
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    await expect(button(a, 'Share project')).toBeVisible();
    await expect(button(b, 'Share project')).toHaveCount(0);
    await button(b, 'Leave live room').click();
    await expect(button(b, 'Rejoin live room')).toBeVisible();
    await expect(button(b, 'Online projects')).toBeVisible();
    await expect(button(b, 'Share project')).toHaveCount(0);
    await edit(b, 'LOCAL-B');
    await edit(a, 'ROOM-A');
    await expect(editor(a)).not.toContainText('LOCAL-B');
    await expect(editor(b)).not.toContainText('ROOM-A');
    await button(b, 'Open project list').click();
    await button(b.getByRole('dialog', { name: 'LaTeX projects', exact: true }), 'Online projects').click();
    await button(b.getByRole('dialog', { name: 'Online projects', exact: true }), 'Continue online').click();
    const summary = b.getByRole('dialog', { name: 'Merge summary', exact: true });
    await expect(summary).toBeVisible();
    await expect(a.locator('.latex-merge-toast')).toContainText('Chris');
    await expect(a.locator('.latex-merge-toast')).toContainText('Lines affected · 2');
    await a.screenshot({ path: info.outputPath('peer.png') });
    await expect(summary.locator('li')).toHaveCount(3);
    await expect(summary.locator('.merge-both')).toContainText('Line 41');
    await expect(summary.locator('.merge-room')).toContainText('ROOM-A-ONLY');
    await expect(summary.locator('.merge-local')).toContainText('LOCAL-B-ONLY');
    await expect(summary).toContainText('Your draft before the merge is in Local versions.');
    await expect(button(summary, 'Download local file')).toHaveCount(0);
    await saved(b);
    await expect.poll(() => warnsOnExit(b)).toBe(false);
    await b.screenshot({ path: info.outputPath('summary.png') });
    await button(summary, 'Go to this line').click();
    const selection = () => b.evaluate(() => document.getSelection().toString());
    await expect.poll(selection).toMatch(/^(?:ROOM-A LOCAL-B|LOCAL-B ROOM-A) Discussion starts here\.$/u);
    await expect(editor(a)).toContainText(await selection());
    await b.screenshot({ path: info.outputPath('jump.png') });
    await button(b, 'Review merge summary').click();
    await button(summary, 'Compare with local draft before merge').click();
    const versions = b.getByRole('dialog', { name: 'Local versions', exact: true });
    await expect(versions).toContainText('Local draft before room update');
    await b.screenshot({ path: info.outputPath('local-version.png') });
    const savedBefore = await beforeMergeSource(b, 'main.tex');
    expect(savedBefore).toBe(original.replace('Discussion', 'LOCAL-B Discussion').replace('Next paragraph.', 'Next paragraph.\n% LOCAL-B-ONLY'));
    await button(versions, 'Close dialog').click();
    await button(b, 'Review merge summary').click();
    await button(summary, 'Got it').click();
    await expect(summary).toHaveCount(0);
    await b.locator('.latex-export-menu > summary').click();
    await button(b.locator('.latex-export-menu'), 'Local versions').click();
    await versions.getByRole('button', { name: /Recovery points/u }).click();
    const beforeMerge = versions.getByRole('group', { name: 'Local draft before room update' });
    await button(beforeMerge, 'Compare & restore').click();
    await expect(versions.locator('.diff-removed').first()).toContainText('LOCAL-B Discussion starts here.');
    await expect(versions.locator('.diff-added').first()).toContainText(await editor(a).locator('.cm-line')
      .filter({ hasText: 'Discussion starts here.' }).innerText());
    await b.screenshot({ path: info.outputPath('reopened-backup.png') });
    expect(errors).toEqual([]);
  });
});

async function abortRecovery(page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = Reflect.apply(put, this, args);
      if (this.name === 'custom' && args[1] === 'recovery' && this.transaction.db.name.startsWith('strata-latex/')) {
        request.addEventListener('success', () => this.transaction.abort());
      }
      return request;
    };
  });
}

const warnsOnExit = page => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

test('keeps a temporary multi-file original through a cancelled reload and exports only changed text', async ({ browser, context }, info) => {
  test.setTimeout(90_000);
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    await button(b, 'Leave live room').click();
    await edit(b, 'LOCAL-原文');
    await edit(a, 'ROOM-A');
    await changeNotes(b, 'delete');
    await changeNotes(a, 'insert');
    await abortRecovery(b);
    await button(b, 'Rejoin live room').click();
    const summary = b.getByRole('dialog', { name: 'Merge summary', exact: true });
    await expect(button(summary, 'Download local file')).toHaveCount(2);
    await saved(b);
    await b.screenshot({ path: info.outputPath('temporary-originals.png') });
    await b.keyboard.press('Escape');
    await expect(button(b, 'Review merge summary')).toBeVisible();
    const dialogs = [];
    const cancel = async dialog => {
      dialogs.push(dialog.type());
      await dialog.dismiss();
    };
    b.on('dialog', cancel);
    try { await b.reload({ waitUntil: 'domcontentloaded', timeout: 8000 }); }
    catch (error) { if (!dialogs.includes('beforeunload')) throw error; }
    finally { b.off('dialog', cancel); }
    expect(dialogs).toEqual(['beforeunload']);
    await button(b, 'Review merge summary').click();
    await expect(button(summary, 'Got it')).toHaveCount(0);
    await expect(button(summary, 'Discard temporary copies')).toBeVisible();
    const all = button(summary, 'Download all as ZIP');
    await b.evaluate(() => {
      const create = URL.createObjectURL;
      URL.createObjectURL = function (blob) {
        if (blob.type !== 'application/zip') return create.call(URL, blob);
        URL.createObjectURL = create;
        throw new Error('One failed ZIP handoff');
      };
    });
    await all.click();
    await expect(summary).toContainText('Could not create the ZIP. Download each file separately.');
    const [one] = await Promise.all([b.waitForEvent('download'), button(summary, 'Download local file').first().click()]);
    expect(one.suggestedFilename()).toMatch(/^local-1-(?:main|notes)\.tex$/u);
    await expect(button(summary, 'Discard temporary copies')).toBeVisible();
    const [file] = await Promise.all([b.waitForEvent('download'), all.click()]);
    await file.saveAs(info.outputPath('before-merge.zip'));
    expect(file.suggestedFilename()).toBe('before-merge.zip');
    const reader = new ZipReader(new BlobReader(new Blob([await readFile(await file.path())])), { useWebWorkers: false });
    try {
      const entries = await reader.getEntries();
      expect(entries.map(entry => entry.filename).sort()).toEqual(['main.tex', 'notes.tex']);
      for (const entry of entries) {
        const content = await entry.getData(new TextWriter());
        expect(content).toBe(entry.filename === 'notes.tex' ? shortened : original.replace('Discussion', 'LOCAL-原文 Discussion')
          .replace('Next paragraph.', 'Next paragraph.\n% LOCAL-原文-ONLY'));
      }
    } finally { await reader.close(); }
    await button(summary, 'Got it').click();
    await expect(summary).toHaveCount(0);
    await expect.poll(() => warnsOnExit(b)).toBe(false);
    expect(errors).toEqual([]);
  }, { files: { 'notes.tex': notes, 'same.tex': 'No changes.' } });
});

test('downloads the original text after the local recovery transaction aborts at rejoin', async ({ browser, context }, info) => {
  test.setTimeout(90_000);
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    await button(b, 'Leave live room').click();
    await edit(b, 'PRIVATE-B');
    await edit(a, 'ROOM-A');
    await abortRecovery(b);
    await button(b, 'Rejoin live room').click();
    const summary = b.getByRole('dialog', { name: 'Merge summary', exact: true });
    await expect(summary.getByRole('alert')).toContainText('Could not save a local version before the merge.');
    await expect(button(summary, 'Compare with local draft before merge')).toHaveCount(0);
    await expect(button(summary, 'Download local file')).toBeVisible();
    await expect(button(summary, 'Download all as ZIP')).toHaveCount(0);
    await expect(button(summary, 'Discard temporary copies')).toBeVisible();
    await b.keyboard.press('Escape');
    await button(b, 'Review merge summary').click();
    const [file] = await Promise.all([b.waitForEvent('download'), button(summary, 'Download local file').click()]);
    expect(file.suggestedFilename()).toBe('local-main.tex');
    expect(await readFile(await file.path(), 'utf8')).toBe(original.replace('Discussion', 'PRIVATE-B Discussion')
      .replace('Next paragraph.', 'Next paragraph.\n% PRIVATE-B-ONLY'));
    await button(summary, 'Got it').click();
    await expect(summary).toHaveCount(0);
    await expect(button(b, 'Review merge summary')).toHaveCount(0);
    await expect(editor(a)).toContainText('ROOM-A-ONLY');
    await expect(editor(b)).toContainText('ROOM-A-ONLY');
    expect(errors).toEqual([]);
  });
});

test('blocks independent files at the same path before uploading, including a cold retry', async ({ browser, context }, info) => {
  test.setTimeout(90_000);
  await withMergeRoom(browser, context, info, async ({ a, b, errors, outgoing }) => {
    await button(b, 'Leave live room').click();
    async function create(page, content) {
      await button(page, 'New file').click();
      const dialog = page.getByRole('dialog', { name: 'New file', exact: true });
      await dialog.getByRole('textbox', { name: 'Path in project' }).fill('collision.tex');
      await button(dialog, 'Create file').click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: 'collision.tex', exact: true })).toBeVisible();
      await editor(page).click();
      await page.keyboard.insertText(content);
      await expect(editor(page)).toContainText(content);
      await saved(page);
    }
    const local = 'Local draft 🪴';
    const room = 'Shared draft 🎐';
    await create(b, local);
    await create(a, room);
    const conflict = b.getByRole('dialog', { name: 'Files with the same name', exact: true });
    async function check() {
      await expect(conflict).toBeVisible();
      await expect(conflict).toContainText('collision.tex');
      await expect(b.getByRole('dialog')).toHaveCount(1);
      await b.screenshot({ path: info.outputPath('conflict.png') });
      await expect(editor(a)).toContainText(room);
      expect(outgoing.b).toEqual([0]);
      for (const [action, contents] of [['Download local file', local], ['Download room file', room]]) {
        const [download] = await Promise.all([b.waitForEvent('download', { timeout: 8000 }), button(conflict, action).click()]);
        expect(await readFile(await download.path(), 'utf8')).toBe(contents);
      }
      await button(conflict, 'Keep editing locally').click();
      await expect(button(b, 'Rejoin live room')).toBeVisible();
      await expect(b.locator('.latex-account-room-status')).toHaveCount(0);
      await expect(a.locator('.latex-merge-toast')).toHaveCount(0);
      expect(outgoing.b).toEqual([0]);
    }
    outgoing.b.length = 0;
    await button(b, 'Open project list').click();
    await button(b.getByRole('dialog', { name: 'LaTeX projects', exact: true }), 'Online projects').click();
    await button(b.getByRole('dialog', { name: 'Online projects', exact: true }), 'Continue online').click();
    await check();
    await expect(editor(b)).toContainText(local);
    await b.reload();
    await expect(button(b, 'Rejoin live room')).toBeVisible();
    outgoing.b.length = 0;
    await button(b, 'Rejoin live room').click();
    await check();
    expect(errors).toEqual([]);
  });
});

const notes = 'We found no effect.\nAnalysis was not conclusive.\n';
const shortened = notes.replace('not ', '');
const withNotes = { files: { 'notes.tex': notes } };
const conflictDialog = page => page.getByRole('dialog', { name: /^(Files with the same name|Review deleted files)$/u });

async function removeNotes(page) {
  await button(page, 'More actions · notes.tex').click();
  await button(page, 'Delete file').click();
  await button(page.getByRole('dialog', { name: 'Delete this file?', exact: true }), 'Delete file').click();
  await expect(button(page, 'notes.tex')).toHaveCount(0);
  await saved(page);
}

async function changeNotes(page, action) {
  await button(page, 'notes.tex').click();
  await expect(editor(page)).toHaveAttribute('aria-label', 'notes.tex');
  const line = editor(page).locator('.cm-line').filter({ hasText: 'Analysis was not conclusive.' });
  await line.click();
  await editor(page).press('Home');
  // Delete only existing characters so the Yjs state vector cannot reveal this edit.
  const word = action === 'delete' ? 'not' : 'conclusive';
  const offset = notes.split('\n')[1].indexOf(word);
  for (let i = 0; i < offset; i++) await page.keyboard.press('ArrowRight');
  if (action === 'delete') {
    for (let i = 0; i < 'not '.length; i++) await page.keyboard.press('Delete');
    await expect(editor(page)).toContainText('Analysis was conclusive.');
  } else {
    await page.keyboard.insertText('statistically ');
    await expect(editor(page)).toContainText('Analysis was not statistically conclusive.');
  }
  await saved(page);
}

async function rejoinAfterReload(page) {
  await page.reload();
  const rejoin = button(page, 'Rejoin live room');
  await expect(rejoin).toBeVisible();
  await expect(page.locator('[data-latex-editor-tour]')).toHaveCount(0);
  await rejoin.click();
}

async function checkBlockedReturn({ a, b, outgoing }, { path, local, room }, screenshot) {
  const dialog = conflictDialog(b);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleName(local && room ? 'Files with the same name' : 'Review deleted files');
  if (!local) {
    await expect(dialog).toContainText('Open the cloud project in a new tab');
    await expect(dialog).not.toContainText('add the local file');
  }
  await expect(dialog.locator('li')).toHaveCount(1);
  await expect(dialog).toContainText(path);
  await expect(b.getByRole('dialog')).toHaveCount(1);
  await b.screenshot({ path: screenshot });
  for (const [side, bytes, missing] of [['local', local, 'Deleted locally'], ['room', room, 'Deleted in the room']]) {
    const download = button(dialog, 'Download ' + side + ' file');
    if (bytes === undefined) {
      await expect(dialog).toContainText(missing);
      await expect(download).toHaveCount(0);
    } else {
      const [file] = await Promise.all([b.waitForEvent('download'), download.click()]);
      expect(await readFile(await file.path())).toEqual(bytes);
    }
  }
  await button(dialog, 'Keep editing locally').click();
  await expect(button(b, 'Rejoin live room')).toBeVisible();
  await expect(b.locator('.latex-account-room-status')).toHaveCount(0);
  await expect(a.locator('.latex-merge-toast')).toHaveCount(0);
  // A read-only state request is permitted. Never send a sync reply or an update.
  expect(outgoing.b.length).toBeGreaterThan(0);
  expect(outgoing.b.every(type => type === 0)).toBe(true);
}

for (const deletedBy of ['local', 'room']) {
  test('protects a pure word deletion against a file deleted by the ' + deletedBy + ' editor after reload', async ({ browser, context }, info) => {
    test.setTimeout(120_000);
    await withMergeRoom(browser, context, info, async pair => {
      const { a, b, errors, outgoing } = pair;
      const [removing, editing] = deletedBy === 'local' ? [b, a] : [a, b];
      await button(b, 'Leave live room').click();
      await removeNotes(removing);
      await changeNotes(editing, 'delete');
      const copies = { path: 'notes.tex', [deletedBy === 'local' ? 'room' : 'local']: Buffer.from(shortened) };
      for (const attempt of ['first', 'retry']) {
        outgoing.b.length = 0;
        await rejoinAfterReload(b);
        await checkBlockedReturn(pair, copies, info.outputPath(attempt + '.png'));
        await expect(button(removing, 'notes.tex')).toHaveCount(0);
        await button(editing, 'notes.tex').click();
        await expect(editor(editing)).toContainText('Analysis was conclusive.');
      }
      expect(errors).toEqual([]);
    }, withNotes);
  });

  test('syncs a one-sided file deletion by the ' + deletedBy + ' editor after reload', async ({ browser, context }, info) => {
    test.setTimeout(90_000);
    await withMergeRoom(browser, context, info, async ({ a, b, errors, outgoing }) => {
      const [removing, other] = deletedBy === 'local' ? [b, a] : [a, b];
      await button(b, 'Leave live room').click();
      await removeNotes(removing);
      await expect(button(other, 'notes.tex')).toBeVisible();
      outgoing.b.length = 0;
      await rejoinAfterReload(b);
      await expect(b.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
      await expect(conflictDialog(b)).toHaveCount(0);
      await expect(button(a, 'notes.tex')).toHaveCount(0);
      await expect(button(b, 'notes.tex')).toHaveCount(0);
      await expect.poll(() => outgoing.b).toContain(1);
      expect(errors).toEqual([]);
    }, withNotes);
  });
}

test('offers both original PNGs before sending a same-path edit, including after a reload', async ({ browser, context }, info) => {
  test.setTimeout(120_000);
  await withMergeRoom(browser, context, info, async pair => {
    const { a, b, errors, outgoing } = pair;
    await button(b, 'Leave live room').click();
    const copies = { path: 'plot.png', local: png(37, 23, 17), room: png(37, 23, 142) };
    for (const [page, buffer] of [[b, copies.local], [a, copies.room]]) {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button(page.locator('.latex-rail'), 'Add files').click()]);
      await chooser.setFiles({ name: copies.path, mimeType: 'image/png', buffer });
      await expect(button(page, copies.path)).toBeVisible();
      await saved(page);
    }
    outgoing.b.length = 0;
    await button(b, 'Rejoin live room').click();
    await checkBlockedReturn(pair, copies, info.outputPath('conflict.png'));
    outgoing.b.length = 0;
    await rejoinAfterReload(b);
    await checkBlockedReturn(pair, copies, info.outputPath('retry.png'));
    expect(errors).toEqual([]);
  });
});

test('identifies same-line delete and insert after a detached draft reload', async ({ browser, context }, info) => {
  test.setTimeout(90_000);
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    await button(b, 'Leave live room').click();
    await changeNotes(b, 'delete');
    await changeNotes(a, 'insert');
    await rejoinAfterReload(b);
    const summary = b.getByRole('dialog', { name: 'Merge summary', exact: true });
    const row = summary.locator('.merge-both');
    await expect(row).toContainText('notes.tex');
    await expect(row).toContainText('Line 2');
    await expect(row).toContainText('Analysis was statistically conclusive.');
    await expect(editor(a)).toContainText('Analysis was statistically conclusive.');
    const compare = button(summary, 'Compare with local draft before merge');
    await expect(compare).toBeVisible();
    expect(await beforeMergeSource(b, 'notes.tex')).toBe(shortened);
    await b.screenshot({ path: info.outputPath('same-line.png') });
    await compare.click();
    const versions = b.getByRole('dialog', { name: 'Local versions', exact: true });
    await expect(versions).toContainText('Local draft before room update');
    await expect(versions).toContainText('Analysis was conclusive.');
    await expect(versions).toContainText('Analysis was statistically conclusive.');
    expect(errors).toEqual([]);
  }, withNotes);
});

test('one cloud status follows both editors through undo, matching content and a pending peer edit', async ({ browser, context }, info) => {
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    const header = page => page.locator('[data-header-save-status]');
    const line = page => editor(page).locator('.cm-line').filter({ hasText: 'Discussion starts here.' });
    const synced = 'Cloud · Synced · v1';
    const pending = 'Cloud v1 · pending';
    const both = async label => {
      for (const page of [a, b]) await expect(header(page)).toHaveAccessibleName(label);
    };
    await both(synced);
    await expect(a.locator('.latex-source-status-sync')).toBeHidden();
    await expect(a.locator('.latex-rail-bottom .latex-local')).toBeHidden();
    await expect(a.locator('.latex-account-room-status').getByText('Live room synced')).toBeHidden();
    await line(a).click();
    await editor(a).press('End');
    await a.keyboard.insertText(' extra');
    await expect(line(b)).toContainText('Discussion starts here. extra');
    await both(pending);
    await editor(a).press('Control+z');
    for (const page of [a, b]) {
      await expect(line(page)).not.toContainText('extra');
      await saved(page);
    }
    await both(synced);
    await header(a).click();
    const details = a.getByRole('dialog', { name: 'Room details' });
    await expect(details.getByRole('listitem')).toHaveCount(3);
    await expect(details).toContainText('Draft saved in this browser');
    await expect(details).toContainText('Live room synced');
    await expect(details).toContainText('Content matches cloud version 1.');
    await expect(button(details, 'Save cloud version')).toBeEnabled();
    await a.keyboard.press('Escape');
    await expect(header(a)).toBeFocused();
    await editor(b).locator('.cm-line').filter({ hasText: 'Next paragraph.' }).click();
    await editor(b).press('End');
    await b.keyboard.insertText(' Peer change');
    await expect(editor(a)).toContainText('Peer change');
    await line(a).click();
    await editor(a).press('End');
    await a.keyboard.insertText('!');
    await expect(line(b)).toContainText('here.!');
    await editor(a).press('Backspace');
    await expect(line(b)).not.toContainText('here.!');
    // Allow the delayed comparison to run before asserting the negative case.
    await expect(header(a)).toHaveAccessibleName(pending);
    await expect.poll(() => a.locator('.latex-local').getAttribute('data-save-state')).toBe('saved');
    await both(pending);
    const before = await header(b).boundingBox();
    await both('Draft autosaved');
    expect(await header(b).boundingBox()).toMatchObject({ width: before.width, height: before.height });
    await header(b).click();
    await expect(b.getByRole('dialog', { name: 'Room details' })).not.toContainText('Content matches');
    await expect(editor(b)).toContainText('Peer change');
    expect(errors).toEqual([]);
  });
});

test('typing before a save receipt and undoing afterward restores the saved status for both authors', async ({ browser, context }, info) => {
  const reply = Promise.withResolvers();
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    const header = page => page.locator('[data-header-save-status]');
    const details = a.getByRole('dialog', { name: 'Room details' });
    const append = async (line, text) => {
      await editor(a).locator('.cm-line').filter({ hasText: line }).click();
      await editor(a).press('End');
      await a.keyboard.insertText(text);
      await expect(editor(b)).toContainText(line + text);
    };
    await append('Discussion starts here.', ' Keep this.');
    await header(a).click();
    await button(details, 'Save cloud version').click();
    const release = await reply.promise;
    try {
      await expect(header(b)).toHaveAccessibleName('Cloud · Synced · v2');
      await a.keyboard.press('Escape');
      await append('Next paragraph.', ' 临时补充');
      await expect(header(b)).toHaveAccessibleName('Cloud v2 · pending');
    } finally { release(); }
    await expect(header(a)).toHaveAccessibleName('Cloud v2 · pending');
    await editor(a).press('Control+z');
    for (const page of [a, b]) {
      await expect(editor(page)).not.toContainText('临时补充');
      await expect(editor(page)).toContainText('Keep this.');
      await expect(header(page)).toHaveAccessibleName('Cloud · Synced · v2');
      await saved(page);
    }
    await header(a).click();
    await expect(details).toContainText('Content matches cloud version 2.');
    await expect(button(details, 'Save cloud version')).toBeEnabled();
    expect(errors).toEqual([]);
  }, { delaySaveReply: reply.resolve });
});

for (const undo of [true, false]) {
  test('a cold room shows ' + (undo ? 'matching content after peer undo' : 'pending peer changes'), async ({ browser, context }, info) => {
    test.setTimeout(90_000);
    await withMergeRoom(browser, context, info, async ({ a, b, errors, reopenOwner }) => {
      const header = page => page.locator('[data-header-save-status]');
      const line = page => editor(page).locator('.cm-line').filter({ hasText: 'Discussion starts here.' });
      const expected = undo ? 'Cloud · Synced · v1' : 'Cloud v1 · pending';
      await expect(header(a)).toHaveAccessibleName('Cloud · Synced · v1');
      await line(b).click();
      await editor(b).press('End');
      await b.keyboard.insertText(' peer edit');
      await expect(line(a)).toContainText('peer edit');
      if (undo) {
        await editor(b).press('Control+z');
        await expect(line(a)).not.toContainText('peer edit');
      }
      await expect(header(a)).toHaveAccessibleName(expected);
      await Promise.all([saved(a), saved(b)]);
      await reopenOwner(async (page, revision) => {
        await expect(line(page)).toHaveText('Discussion starts here.' + (undo ? '' : ' peer edit'));
        await expect(header(page)).toHaveAccessibleName(undo ? expected : 'Draft autosaved');
        if (!undo) await expect(header(page)).toHaveAttribute('data-state', 'synced');
        await header(page).click();
        const details = page.getByRole('dialog', { name: 'Room details' });
        await expect(details.getByRole('listitem').last()).toHaveAttribute('data-indicator', undo ? 'saved' : 'attention');
        await page.keyboard.press('Escape');
        await line(page).click();
        await editor(page).press('End');
        await page.keyboard.insertText(' author edit');
        await expect(header(page)).toHaveAccessibleName('Cloud v1 · pending');
        expect(revision()).toBe(1);
        await header(page).click();
        await button(page.getByRole('dialog', { name: 'Room details' }), 'Save cloud version').click();
        await expect(header(page)).toHaveAccessibleName('Cloud · Synced · v2');
        expect(revision()).toBe(2);
      });
      expect(errors).toEqual([]);
    });
  });
}

test('explains unavailable cloud history to the owner without requesting historical files', async ({ browser, context }, info) => {
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    const file = page => page.locator('[data-workbench-menu="file"]');
    const requests = [];
    a.on('request', request => { if (new URL(request.url()).pathname.includes('/snapshots')) requests.push(request.url()); });
    await file(b).locator('summary').click();
    await expect(button(file(b), 'Version history')).toHaveCount(0);
    await file(a).locator('summary').click();
    await button(file(a), 'Version history').press('Enter');
    const history = a.getByRole('dialog', { name: 'Version history', exact: true });
    await expect(history).toContainText('Cloud version history is unavailable for this project.');
    await button(history, 'Local versions').click();
    await expect(a.getByRole('dialog', { name: 'Local versions', exact: true })).toBeVisible();
    await a.keyboard.press('Escape');
    await expect(file(a).locator('summary')).toBeFocused();
    const header = a.locator('[data-header-save-status]');
    await header.click();
    await button(a.getByRole('dialog', { name: 'Room details' }), 'Version history').click();
    await expect(history).toContainText('Cloud version history is unavailable for this project.');
    await a.keyboard.press('Escape');
    await expect(header).toBeFocused();
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test('chooses concurrent replacements before upload, rechecks stale choices and preserves cancellation after reload', async ({ browser, context }, info) => {
  test.setTimeout(180_000);
  await withMergeRoom(browser, context, info, async ({ a, b, errors, outgoing }) => {
    async function replace(page, previous, replacement) {
      const line = editor(page).locator('.cm-line').filter({ hasText: previous + '.' });
      await line.click();
      await editor(page).press('End');
      await editor(page).press('ArrowLeft');
      for (let i = 0; i < previous.length; i++) await editor(page).press('Shift+ArrowLeft');
      await page.keyboard.insertText(replacement);
      await saved(page);
      await expect(editor(page)).toContainText('Discussion starts ' + replacement + '.');
    }
    const dialog = b.getByRole('dialog', { name: 'Room changes to review', exact: true });
    const rejoin = button(dialog, 'Rejoin live room');
    await button(b, 'Leave live room').click();
    await button(b, 'Rejoin live room').waitFor();
    await replace(b, 'here', 'hot');
    await replace(a, 'here', 'nights');
    outgoing.b.length = 0;
    await button(b, 'Rejoin live room').click();
    await expect(dialog.locator('mark')).toHaveText(['hot', 'nights']);
    await expect(rejoin).toBeDisabled();
    await dialog.getByRole('radio', { name: /Local/u }).click();
    await button(dialog, 'Keep editing locally').click();
    await expect(editor(a)).toContainText('starts nights.');
    await expect(editor(b)).toContainText('starts hot.');
    expect(outgoing.b.every(type => type === 0)).toBeTruthy();
    await rejoinAfterReload(b);
    await expect(dialog.locator('mark')).toHaveText(['hot', 'nights']);
    await dialog.getByRole('radio', { name: /Local/u }).click();
    await replace(a, 'nights', 'today');
    await rejoin.click();
    await expect(dialog.locator('mark')).toHaveText(['hot', 'today']);
    await expect(rejoin).toBeDisabled();
    expect(outgoing.b.every(type => type === 0)).toBeTruthy();
    await dialog.getByRole('radio', { name: /Local/u }).click();
    await rejoin.click();
    await expect(a.locator('.latex-source .cm-content')).toContainText('starts hot.');
    await expect(b.locator('.latex-account-room-status')).toHaveAttribute('data-connection', 'synced');
    await expect.poll(() => outgoing.b.filter(type => type === 1)).toHaveLength(1);
    const summary = b.getByRole('dialog', { name: 'Merge summary', exact: true });
    await expect(summary).toContainText('Your draft before the merge is in Local versions.');
    await expect(summary).toContainText('Discussion starts hot.');
    await expect(summary).toContainText('Resolved conflicts · 1 · Kept local · 1 · Kept room · 0');
    await expect(summary).not.toContainText('Same line · 0');
    const notice = a.locator('.latex-merge-toast');
    await expect(notice).toContainText('Chris');
    await expect(notice).toContainText('Room text was replaced.');
    await expect(notice).toContainText('main.tex Line 41');
    await expect(notice).not.toContainText('today');
    await button(notice, 'Compare with local draft before merge').click();
    const versions = a.getByRole('dialog', { name: 'Local versions', exact: true });
    await expect(versions.locator('.diff-removed').first()).toContainText('Discussion starts today.');
    await expect(versions.locator('.diff-added').first()).toContainText('Discussion starts hot.');
    await button(versions, 'Close dialog').click();
    await button(notice, 'Got it').click();
    await expect(notice).toHaveCount(0);
    expect(await beforeMergeSource(a, 'main.tex')).toBe(original.replace('starts here.', 'starts today.'));
    await button(summary, 'Got it').click();
    await editor(b).press('Control+End');
    await expect(editor(b)).toContainText('starts hot.');
    expect(errors).toEqual([]);
  });
});

test('offers online projects from AI review without publishing a disconnected draft', async ({ browser, context }, info) => {
  test.setTimeout(90_000);
  await withMergeRoom(browser, context, info, async ({ a, b }) => {
    await button(b, 'Leave live room').click();
    await expect(button(b, 'Rejoin live room')).toBeVisible();
    await edit(b, 'LOCAL-AI');
    const review = b.locator('[data-workbench-menu="review"]');
    await review.locator(':scope > summary').click();
    await review.getByRole('button', { name: /Claude.+ChatGPT/u }).click();
    const setup = b.getByRole('dialog', { name: /Claude.+ChatGPT/u });
    await expect(button(setup, 'Create cloud copy')).toHaveCount(0);
    await button(setup, 'Online projects').click();
    await expect(b.getByRole('dialog', { name: 'Online projects', exact: true })).toBeVisible();
    await expect(editor(a)).not.toContainText('LOCAL-AI');
    await expect(editor(b)).toContainText('LOCAL-AI');
  });
});
