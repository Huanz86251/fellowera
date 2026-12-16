import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { utils, write } from 'xlsx';
import * as Y from 'yjs';
import { calculate, replayCarriedCalculation } from '../../src/evidence/calculation.js';
import { buildLineChart, chartEvidenceRecord, readChartEvidenceRecord } from '../../src/evidence/line-chart.js';
import { publicationSource } from '../../src/evidence/publication-sources.js';
import { projectCloudTaskChartSource } from '../../src/latex/cloudTaskChartEvidence.js';
import { matchesCloudTaskEvidenceAnchor, maxCloudTaskEvidenceBytes, normalizeCloudTaskEvidence,
  projectCloudTaskEvidence } from '../../src/latex/cloudTaskEvidence.js';
import { anchorSourceRange, projectMaps, putProject, resolveSourceRange } from '../../src/latex/project.js';
import { ExcelBook } from '../../src/spreadsheet/ooxml.js';
import { cellText } from '../../src/spreadsheet/cells.js';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const sourcePath = 'sections/results.tex';
const tex = '% Station 🧪\r\nThe relative change was 6.5\\%.\r\n';
const formula = 'AVERAGE(F2:F8)';

async function worksheet() {
  const spreadsheet = utils.book_new();
  const sheet = utils.aoa_to_sheet([[], [null, 'Station', 'Reading', 'Baseline'], [null, '0017', 0.412, 0.387],
    [null, 'Excluded from excerpt', 0.387, 0.41]]);
  utils.sheet_add_aoa(sheet, Array.from({ length: 7 }, () => [0.412]), { origin: 'F2' });
  sheet.C3.f = formula;
  utils.book_append_sheet(spreadsheet, sheet, 'Runs');
  const bytes = Buffer.from(write(spreadsheet, { bookType: 'xlsx', type: 'buffer' }));
  const book = await ExcelBook.open(new File([bytes], 'trials.xlsx'));
  try {
    const { rows } = await book.load(0);
    return { kind: 'workbook', id: 'trial', documentId: 'local-workbook-identifier', name: 'trials.xlsx',
      revision: 'sha256:' + hash(bytes), sheet: { name: book.sheets[0].name },
      range: 'B2:D4', left: 1, rows: [1, 2, 3].map((row) => ({ row,
        cells: rows.get(row).slice(1, 4).map((cell) => ({ ...cell, text: cellText(cell) })) })) };
  } finally { await book.reader.close(); }
}

function capturedNote(t, parsedSource) {
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  putProject(doc, { title: 'Station research', main: sourcePath, files: { [sourcePath]: tex } });
  const { files } = projectMaps(doc);
  const raw = 'The relative change was 6.5\\%.';
  const from = tex.indexOf(raw);
  const current = anchorSourceRange(files, { path: sourcePath, from, to: from + raw.length, raw });
  const anchor = { path: sourcePath, from, to: from + raw.length, fileDigest: hash(tex) };
  const note = { id: 'one-selected-evidence', label: 'Station table provenance', text: 'Local-only explanation',
    target: { page: 1, quote: 'Local-only printed text' }, manuscript: { main: sourcePath, anchor: current },
    evidence: { author: 'assistant', client: 'Local client title', recordedAt: '2026-11-29T00:00:00Z',
      assessment: 'direct', statement: 'Evidence selected by the project editor.', source: parsedSource } };
  assert.deepEqual(resolveSourceRange(doc, files, current), { path: sourcePath, from, to: from + raw.length, raw });
  return { note, anchor, doc, files };
}

test('projects one local workbook receipt with its bounded values and exact read formula', async (t) => {
  const table = await worksheet();
  const source = publicationSource({ target: table, rows: table.rows, left: table.left }, null, (_, english) => english);
  const { note, anchor } = capturedNote(t, { ...source, attachment: new Uint8Array([3, 18]),
    rows: source.rows.map((row) => row.map((cell) => ({ ...cell, formula }))) });
  const selected = projectCloudTaskEvidence(note, anchor);
  assert.deepEqual(selected, { recordId: note.id, label: note.label, assessment: 'direct',
    statement: note.evidence.statement, anchor, source });
  assert.deepEqual(selected.source.rows[1], [
    { cell: 'B3', value: '0017' }, { cell: 'C3', value: '0.412', originalFormula: formula }, { cell: 'D3', value: '0.387' },
  ]);
  assert.equal(selected.source.sourceRows, 3);
  const wire = JSON.stringify(selected);
  assert(!wire.includes('Excluded from excerpt'));
  assert(!wire.includes('Local-only'));
  assert(!wire.includes('Local client title'));
  assert.equal(selected.source.rows.flat().filter(({ originalFormula }) => originalFormula !== undefined).length, 1);
  assert(!Object.hasOwn(selected.source.rows[1][1], 'formula'));
  assert.deepEqual(normalizeCloudTaskEvidence(JSON.parse(wire)), selected);
});

test('projects a reviewed input formula beside its cache and preserves performed calculation steps', async (t) => {
  const table = await worksheet();
  const plan = {
    version: 1, sources: [{ id: 'trial', keys: ['B'] }],
    inputs: [{ id: 'reading', source: 'trial', column: 'C', acceptCached: true }, { id: 'baseline', source: 'trial', column: 'D' }],
    steps: [{ id: 'difference', op: 'subtract', args: ['reading', 'baseline'] },
      { id: 'change', op: 'divide', args: ['difference', 'baseline'] }], output: 'change', display: { kind: 'percent', places: 1 },
  };
  const row = calculate(plan, [table]).rows[0];
  assert.equal(row.inputs[0].formula, formula);
  const source = publicationSource({ row }, null, (_, english) => english);
  const { note, anchor } = capturedNote(t, source);
  note.evidence.assessment = 'calculated';
  const selected = projectCloudTaskEvidence(note, anchor);
  assert.equal(selected.source.inputs[0].usedFormulaCache, true);
  assert.equal(selected.source.inputs[0].originalFormula, formula);
  assert.equal(selected.source.inputs[0].location.range, 'C3');
  assert.equal(selected.source.inputs[0].value, '0.412');
  assert.deepEqual(selected.source.steps, [{ id: 'difference', op: 'subtract', args: ['reading', 'baseline'], exact: '0.025', unit: '' },
    { id: 'change', op: 'divide', args: ['difference', 'baseline'], exact: '25/387', unit: '' }]);
  assert.deepEqual(replayCarriedCalculation(selected.source), { status: 'matched', display: '6.5%' });
  assert.equal(selected.source.inputs[1].originalFormula, undefined);
  source.steps[0].args[0] = 'other';
  assert.deepEqual(selected.source.steps[0].args, ['reading', 'baseline']);
});

test('shares active chart axis settings while preserving local archives and legacy chart evidence', async () => {
  const workbook = utils.book_new();
  const name = 'Trial readings.xlsx';
  const sheet = { index: 0, name: 'Readings' };
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([
    ['Month', 'Run', 'Reading', 'Local note'], ['2027-02', 1, 2.375, 'Outside the selected range'], ['2027-03', 2, 4.125],
  ]), sheet.name);
  const bytes = Buffer.from(write(workbook, { bookType: 'xlsx', type: 'buffer' }));
  const original = await ExcelBook.open(new File([bytes], name));
  const { rows } = await original.load(sheet.index);
  await original.reader.close();
  const reference = { id: 'trial', name, sheet, range: 'A1:C3', revision: 'sha256:' + hash(bytes), header: true };
  const receipt = calculate({
    version: 1, sources: [{ id: reference.id, keys: ['A', 'B'] }],
    inputs: [{ id: 'reading', source: reference.id, column: 'C' }], steps: [], output: 'reading',
    display: { kind: 'number', places: 3 },
  }, [{ ...reference, kind: 'workbook', documentId: 'local-chart-workbook', left: 0,
    rows: [0, 1, 2].map((row) => ({ row, cells: rows.get(row).slice(0, 3).map((cell) => ({ ...cell, text: cellText(cell) })) })),
  }]);
  const settings = { xKind: 'number', xKey: 1, seriesKey: null, title: 'Station calibration',
    xLabel: 'Run', yLabel: 'Reading', start: '01/2027', end: '2027-06', interpolation: 'linear' };
  const chart = buildLineChart(receipt, settings);
  const archive = chartEvidenceRecord(chart, receipt);
  const localJson = JSON.stringify(archive);
  const source = projectCloudTaskChartSource(archive);
  assert.deepEqual(source, { kind: 'chart', settings: { ...settings, start: '', end: '' },
    sources: [{ ...reference, keys: ['A', 'B'] }] });
  assert.equal(JSON.stringify(archive), localJson);
  const reopened = readChartEvidenceRecord(JSON.parse(localJson));
  assert.deepEqual(reopened.settings, settings);
  assert.deepEqual(buildLineChart(receipt, reopened.settings).series[0].points.map(({ x, value }) => [x, value.exact]),
    [[1, '2.375'], [2, '4.125']]);
  assert.doesNotMatch(JSON.stringify(source), /"rows"|"points"|"receipt"|local-chart-workbook|Outside the selected range/u);

  const monthSettings = { ...settings, xKind: 'month', xKey: 0, start: '2027-01' };
  const monthArchive = chartEvidenceRecord(buildLineChart(receipt, monthSettings), receipt);
  assert.deepEqual(projectCloudTaskChartSource(monthArchive).settings, monthSettings);
  assert.throws(() => projectCloudTaskChartSource({ ...monthArchive, chart: { ...monthSettings, start: settings.start } }),
    /Invalid chart settings/u);
  for (const end of ['2026-12', '2047-01']) {
    assert.throws(() => projectCloudTaskChartSource({ ...monthArchive, chart: { ...monthSettings, end } }), /Invalid chart period/u);
  }

  const evidence = { recordId: 'chart-evidence', label: settings.title, assessment: 'calculated',
    anchor: { path: sourcePath, from: 0, to: 4, fileDigest: hash(tex) }, source };
  assert.deepEqual(normalizeCloudTaskEvidence(evidence), evidence);
  const legacy = { ...evidence, source: { ...source, settings: { ...source.settings, start: '2027-01', end: '2027-06' } } };
  assert.equal(JSON.stringify(normalizeCloudTaskEvidence(legacy)), JSON.stringify(legacy));
  assert.throws(() => normalizeCloudTaskEvidence({ ...evidence, source: { ...source, settings } }), /Invalid chart settings/u);
  assert.throws(() => normalizeCloudTaskEvidence({ ...evidence, source: { ...source, rows: receipt.rows } }), /Invalid cloud task evidence/u);
});

test('refuses out-of-scope and oversized wire evidence and checks the authoritative saved anchor', async (t) => {
  const table = await worksheet();
  const source = publicationSource({ target: table, rows: table.rows, left: table.left }, null, (_, english) => english);
  const { note, anchor } = capturedNote(t, source);
  const evidence = projectCloudTaskEvidence(note, anchor);
  for (const change of [
    (copy) => { copy.source.crop = 'Not a permitted field'; },
    (copy) => { copy.source.rows[1][0].cell = 'D9'; },
    (copy) => { copy.source.rows[1][0].formula = 'AVERAGE(F2:F8)'; },
    (copy) => { copy.source.sourceColumns = 4; },
    (copy) => { copy.source.range = 'B2:ZZZ9000000'; },
    (copy) => { copy.source.kind = 'pdf'; },
    (copy) => { copy.anchor.path = '../unscoped.tex'; },
    (copy) => { copy.anchor.to = 2 ** 22; },
    (copy) => { copy.attachment = [3, 18]; },
    (copy) => { copy.statement = '計'.repeat(3_000); },
  ]) {
    const copy = structuredClone(evidence);
    change(copy);
    assert.throws(() => normalizeCloudTaskEvidence(copy));
  }
  assert.throws(() => projectCloudTaskEvidence({ ...note, historical: true }, anchor), /no current manuscript anchor/);
  assert.throws(() => projectCloudTaskEvidence(note, { ...anchor, path: 'another.tex' }), /no current manuscript anchor/);
  assert.equal(maxCloudTaskEvidenceBytes, 8192);
  assert(matchesCloudTaskEvidenceAnchor(evidence.anchor, tex, hash(tex)));
  assert(!matchesCloudTaskEvidenceAnchor(evidence.anchor, tex + '% Changed', hash(tex + '% Changed')));
  assert(!matchesCloudTaskEvidenceAnchor(evidence.anchor, tex.slice(0, 20), hash(tex)));
  const emoji = tex.indexOf('🧪');
  assert(!matchesCloudTaskEvidenceAnchor({ ...evidence.anchor, from: emoji + 1 }, tex, hash(tex)));
  assert(!matchesCloudTaskEvidenceAnchor({ ...evidence.anchor, from: emoji, to: emoji + 1 }, tex, hash(tex)));
});
