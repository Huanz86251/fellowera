import assert from 'node:assert/strict';
import test from 'node:test';
import { webLocales } from '../../src/app/web-locales.js';
import { restorationPlan } from '../../src/latex/versionRecovery.js';
import pathConflictCopy from '../../src/latex/version-path-conflict-copy.json' with { type: 'json' };
import worksheetCopy from '../../src/latex/worksheet-update-copy.json' with { type: 'json' };
import { worksheetRemovalConfirmation, worksheetReviewCaption } from '../../src/latex/worksheetUpdateCopy.js';

function review(edits = 0, conflicts = 0, added = 0, removed = 0, moves = 0) {
  return { edits: Array.from({ length: edits }, (_, index) => ({ conflict: index < conflicts })),
    appended: Array(added), removals: Array(removed), moves: Array(moves) };
}

test('localizes distinct worksheet totals, reorder counts and removal confirmations', () => {
  assert.equal(worksheetReviewCaption('en-US', review()),
    '0 data changes · 0 source conflicts · 0 added rows · 0 removed rows');
  assert.equal(worksheetReviewCaption('en-US', review(5, 2, 3, 1, 4)),
    '5 data changes · 2 source conflicts · 3 added rows · 1 removed row · 4 reordered rows');
  assert.equal(worksheetReviewCaption('pl-PL', review(12, 2, 1, 0, 5)),
    '12 zmienionych komórek · 2 konflikty z manuskryptem · 1 dodany wiersz · 0 usuniętych wierszy · 5 przeniesionych wierszy');
  assert.equal(worksheetReviewCaption('es', review(1, 1, 2, 1)),
    '1 celda modificada · 1 conflicto con el manuscrito · 2 filas añadidas · 1 fila eliminada');
  assert.equal(worksheetReviewCaption('es-AR', review(1, 1, 2, 1)),
    '1 celda modificada · 1 conflicto con el manuscrito · 2 filas agregadas · 1 fila eliminada');
  assert.equal(worksheetRemovalConfirmation('en-US', 1), 'Confirm removal of the 1 listed row');
  assert.equal(worksheetRemovalConfirmation('en-US', 3), 'Confirm removal of the 3 listed rows');
  assert.equal(worksheetRemovalConfirmation('pl-PL', 1), 'Potwierdzam usunięcie 1 wskazanego wiersza');
  assert.equal(worksheetRemovalConfirmation('zh-TW', 3), '確認移除所列的 3 列');
});

test('provides all workbench locales with count and conflict-path templates', () => {
  const locales = webLocales.map(({ id }) => id).sort();
  assert.deepEqual(Object.keys(worksheetCopy).sort(), locales);
  assert.deepEqual(Object.keys(pathConflictCopy).sort(), locales);
  for (const { id, tag } of webLocales) {
    assert.deepEqual(Object.keys(worksheetCopy[id]), Object.keys(worksheetCopy.en), id);
    assert.equal(pathConflictCopy[id].split('{path}').length, 2, id);
    if (id !== 'en') assert.notEqual(pathConflictCopy[id], pathConflictCopy.en, id);
    const number = new Intl.NumberFormat(tag);
    for (const count of [1, 2, 5, 21, 1204]) {
      const parts = worksheetReviewCaption(tag, review(count, count, count, count, count)).split(' · ');
      assert.equal(parts.length, 5, id);
      const confirmation = worksheetRemovalConfirmation(tag, count);
      for (const text of [...parts, confirmation]) {
        assert.ok(text.includes(number.format(count)), id + ' ' + text);
        assert.doesNotMatch(text, /\{count\}/u, id);
      }
    }
  }
});

test('restoring a file reports the exact folder path for explicit and implicit case-insensitive conflicts', () => {
  const oldPath = 'data/Notas.tex';
  const folderPath = 'Data/notas.TEX';
  const pathWithinFolder = folderPath + '/mediciones.csv';
  const saved = { main: 'paper.tex', files: { 'paper.tex': 'Current draft', [oldPath]: 'Historic source' } };
  const current = { main: saved.main, files: { 'paper.tex': 'Current draft' } };
  const choices = [{ path: oldPath }];
  for (const [draft, diagnosticPath] of [
    [{ ...current, folders: [folderPath] }, folderPath],
    [{ ...current, folders: [folderPath + '/empty'] }, folderPath + '/empty'],
    [{ ...current, files: { ...current.files, [pathWithinFolder]: 'Before' } }, pathWithinFolder],
  ]) {
    assert.throws(() => restorationPlan(saved, draft, choices), {
      code: 'project-file-folder-conflict', path: folderPath,
      message: 'A file and a folder share the same path: ' + diagnosticPath,
    });
    assert.equal(Object.hasOwn(draft.files, oldPath), false);
  }
  assert.deepEqual(restorationPlan(saved, current, choices).files, saved.files);
});
