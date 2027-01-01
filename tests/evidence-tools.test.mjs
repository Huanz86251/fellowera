import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvidenceTools, evidenceTools } from '../src/evidence/review-tools.js';
import { worksheetContent, worksheetLocation } from '../src/evidence/worksheet-scope.js';

function table(documentId, name, values) {
  const cell = (value) => ({ type: typeof value === 'number' ? 'n' : 's', raw: String(value), text: String(value) });
  return {
    documentId, revision: 'r1', name, sheet: { name: 'Monthly', index: 0 }, range: 'A1:C2', header: true, left: 0,
    rows: [{ row: 0, cells: ['Month', 'First', 'Second'].map(cell) }, { row: 1, cells: ['2026-01', ...values].map(cell) }],
  };
}

function fixture({ readSource, preparePreview, receiveFinding, receiveProposal, selectedWorksheet, selectedStructured, locateFinding, bibliographyAudit, previewTypes,
  additionalSources = [], permitsProposals = true, permitsScope = ({ scopeId }) => scopeId === 'range-1', workspaceActions } = {}) {
  const target = selectedWorksheet ? { ...worksheetLocation(selectedWorksheet), id: 'target-3' } :
    selectedStructured ?? { id: 'target-3', documentId: 'paper', revision: 'pdf-r1', kind: 'pdf', page: 3 };
  const instructions = [];
  const selection = { runId: 'review-1', target, question: 'What percentage was recorded?', instructions: () => instructions,
    read: () => selectedWorksheet ? worksheetContent(selectedWorksheet) : { status: 'direct', text: 'Recorded decrease: 14.2%' },
    ...(selectedWorksheet && { table: () => selectedWorksheet }) };
  const sources = [['baseline', [1200, 200]], ['comparison', [420, 438]]].map(([name, values]) => {
    const snapshot = table(name + '-file', name + '.xlsx', values);
    return { id: name, kind: 'workbook', label: name, documentId: snapshot.documentId, revision: 'r1',
      scopes: [
        { id: 'range-1', label: 'Monthly!A1:C2', table: () => snapshot,
          read: readSource ?? (() => ({ status: 'direct', target: { documentId: snapshot.documentId, revision: 'r1' }, text: snapshot.rows[1].cells[1].text })) },
        { id: 'other-range', label: 'Unselected sheet', read: () => { throw new Error('Range should stay closed.'); } },
      ] };
  });
  const disclosures = [];
  const findings = [];
  const proposals = [];
  const progress = [];
  const close = new AbortController();
  const connection = new AbortController();
  let present = true;
  let sourcesAllowed = true;
  let serial = 0;
  const facade = (author = 'codex-fixture', signal) => ({
    signal: signal ? AbortSignal.any([connection.signal, signal]) : connection.signal, author: { id: author, client: author },
    allows: (action, grant) => (action !== 'propose' || permitsProposals) && (!grant.scopeId || sourcesAllowed && permitsScope(grant)) });
  const tools = createEvidenceTools({ selection, sources: [...sources, ...additionalSources], signal: close.signal,
    current: () => present, makeId: () => 'retained-' + ++serial, disclose: (entry) => disclosures.push(entry),
    receiveProgress: (entry) => progress.push(entry), locateFinding,
    receiveFinding: receiveFinding ?? ((entry) => findings.push(entry)), preparePreview, bibliographyAudit, previewTypes, workspaceActions,
    receiveProposal: receiveProposal ?? ((entry) => proposals.push(entry)),
  });
  return {
    call: (name, input = {}, author, signal) => tools.invoke(name, { runId: selection.runId, ...input }, facade(author, signal)),
    target, disclosures, findings, proposals, progress, instructions,
    replaceSelection: () => { present = false; },
    revokeRanges: () => { sourcesAllowed = false; },
    disconnect: () => connection.abort(),
  };
}

function calculation() {
  return {
    version: 1, sources: [{ id: 'a', keys: ['A'] }, { id: 'b', keys: ['A'] }],
    inputs: [['first', 'a', 'B'], ['second', 'a', 'C'], ['partOne', 'b', 'B'], ['partTwo', 'b', 'C']]
      .map(([id, source, column]) => ({ id, source, column, unit: 'items' })),
    steps: [
      { id: 'baseline', op: 'subtract', args: ['first', 'second'] },
      { id: 'comparison', op: 'add', args: ['partOne', 'partTwo'] },
      { id: 'difference', op: 'subtract', args: ['baseline', 'comparison'] },
      { id: 'decline', op: 'divide', args: ['difference', 'baseline'] },
    ],
    output: 'decline', display: { kind: 'percent', places: 1 },
  };
}

const statement = { targetId: 'target-3', revision: 'pdf-r1', operationId: 'reply-1', statement: 'The matched row shows the decline.',
  status: 'insufficient', evidenceIds: [] };
const request = { sourceId: 'baseline', scopeId: 'range-1' };

test('explains the separate proposal grant without preparing changes or queuing a proposal', async () => {
  let preparations = 0;
  const review = fixture({ permitsProposals: false, preparePreview() { preparations++; } });
  const brief = await review.call('read_evidence_brief');
  const preview = { targetId: brief.target.id, revision: brief.target.revision, operationId: 'update-heading',
    change: { type: 'replace-text', text: 'April report' } };
  const denied = { code: 'out-of-scope', message: /Allow the assistant to prepare proposals/u };
  await assert.rejects(review.call('preview_evidence_change', preview), denied);
  await assert.rejects(review.call('list_evidence_proposals'), denied);
  assert.equal(preparations, 0);
  assert.equal(review.proposals.length, 0);
  assert.equal((await review.call('read_evidence_selection')).content.text, 'Recorded decrease: 14.2%');
  const list = evidenceTools.find(({ name }) => name === 'list_evidence_proposals');
  assert.equal(list.annotations.readOnlyHint, true);
  assert.match(list.description, /requires proposal access/iu);

  const unsupported = fixture({ permitsProposals: false, previewTypes: [] });
  await assert.rejects(unsupported.call('list_evidence_proposals'), {
    code: 'out-of-scope', message: /list_workspace_actions/u,
  });
  review.revokeRanges();
  await assert.rejects(review.call('read_evidence_source', request), {
    code: 'out-of-scope', message: 'Choose a range granted for this review.',
  });
  review.replaceSelection();
  await assert.rejects(review.call('preview_evidence_change', preview), { code: 'stale-target' });
});

test('requires the bibliography grant and distinct entry pairs for a batch preview', async () => {
  const entries = [{ path: 'sources.bib', key: 'unused2026' }, { path: 'methods.bib', key: 'appendix2026' }];
  const input = { targetId: statement.targetId, revision: statement.revision, operationId: 'remove-references',
    change: { type: 'remove-unused-citations', entries } };
  let trials = 0;
  const config = { previewTypes: ['remove-unused-citations'], preparePreview({ change }) {
    trials += 1;
    return { summary: { entries: change.entries } };
  } };
  const denied = fixture(config);
  const needsAudit = { code: 'out-of-scope', message: /list_workspace_actions.*Grant a review of unused bibliography entries.*before connecting/iu };
  await assert.rejects(denied.call('list_bibliography_cleanup_candidates'), needsAudit);
  await assert.rejects(denied.call('preview_evidence_change', input), needsAudit);
  assert.equal(denied.disclosures.length, 0);
  const auditOnly = fixture({ ...config, permitsProposals: false, bibliographyAudit: () => ({ candidates: entries }) });
  assert.deepEqual((await auditOnly.call('list_bibliography_cleanup_candidates')).candidates, entries);
  await assert.rejects(auditOnly.call('preview_evidence_change', input), { code: 'out-of-scope', message: /no proposal access/u });
  const allowed = fixture({ ...config, bibliographyAudit: () => ({ candidates: entries }) });
  for (const selection of [[entries[0]], [entries[0], entries[0]], Array.from({ length: 33 }, (_, index) =>
    ({ path: 'sources.bib', key: 'reference' + index }))]) {
    await assert.rejects(allowed.call('preview_evidence_change', { ...input, change: { ...input.change, entries: selection } }),
      { code: 'unsupported-change' });
  }
  assert.equal(trials, 0);
  assert.deepEqual((await allowed.call('preview_evidence_change', input)).summary.entries, entries);
  assert.equal(trials, 1);
});

test('lists granted range IDs and records exact tool disclosures by reviewer', async () => {
  const unread = () => { throw new Error('Listing a scope must not read its contents.'); };
  const review = fixture({ additionalSources: [
    { id: 'current-pdf', kind: 'pdf', label: 'Receiving report', documentId: 'paper', revision: 'pdf-r1', scopes: [
      { id: 'page-3', label: 'Receiving report · 3', page: 3, status: () => 'pending', read: unread },
      { id: 'page-4', label: 'Receiving report · 4', page: 4, status: unread, read: unread },
    ] },
    { id: 'pdf-1', kind: 'pdf', label: 'Delivery tickets', documentId: 'tickets', revision: 'pdf-r2', scopes: [
      { id: 'page-3', label: 'Delivery tickets · 3', page: 3, search: unread, read: unread },
    ] },
  ], permitsScope: ({ scopeId }) => ['range-1', 'page-3'].includes(scopeId) });
  const selection = await review.call('read_evidence_selection');
  assert.equal(selection.target.page, 3);
  assert.equal(selection.content.text, 'Recorded decrease: 14.2%');
  const sources = await review.call('list_evidence_sources');
  assert.deepEqual(sources.sources.slice(0, 2).map(({ scopes }) => scopes),
    [[{ id: 'range-1', label: 'Monthly!A1:C2' }], [{ id: 'range-1', label: 'Monthly!A1:C2' }]]);
  assert.deepEqual(sources.sources.find(({ id }) => id === 'current-pdf').scopes,
    [{ id: 'page-3', label: 'Receiving report · 3', readStatus: 'pending', page: 3 }]);
  assert.deepEqual(sources.sources.find(({ id }) => id === 'pdf-1').scopes,
    [{ id: 'page-3', label: 'Delivery tickets · 3', page: 3, searchable: true }]);
  await assert.rejects(review.call('read_evidence_source', { ...request, scopeId: 'other-range' }), { code: 'out-of-scope' });
  const evidence = await review.call('read_evidence_source', request);
  assert.equal(evidence.evidence.text, '1200');
  assert.deepEqual(review.disclosures.at(-1), { author: { id: 'codex-fixture', client: 'codex-fixture' },
    name: 'read_evidence_source', value: evidence });
});

test('describes only the current read grants when discovering assistant actions', async () => {
  let scope = 'page-3';
  const additionalSources = [{ id: 'ledger', kind: 'pdf', label: 'Receiving ledger', documentId: 'ledger', revision: '1', scopes: [
    { id: 'page-3', read() { assert.fail('Action discovery must not read a page.'); } },
    { id: 'page-4', search() { assert.fail('Action discovery must not search a page.'); } },
  ] }];
  const review = fixture({ additionalSources, permitsScope: ({ scopeId }) => scopeId === scope,
    workspaceActions(_input, { materials = additionalSources, hasReadableSource = true, hasWorksheetSource }) {
      return { hasReadableSource, hasWorksheetSource,
        hasSearchablePdf: materials.some(({ kind, scopes }) => kind === 'pdf' && scopes.some(({ search }) => search)) };
    },
  });
  const discover = () => review.call('list_workspace_actions');
  assert.deepEqual(await discover(), { hasReadableSource: true, hasWorksheetSource: false, hasSearchablePdf: false });
  scope = 'page-4';
  assert.deepEqual(await discover(), { hasReadableSource: true, hasWorksheetSource: false, hasSearchablePdf: true });
  scope = 'range-1';
  assert.deepEqual(await discover(), { hasReadableSource: true, hasWorksheetSource: true, hasSearchablePdf: false });
  review.revokeRanges();
  assert.deepEqual(await discover(), { hasReadableSource: false, hasWorksheetSource: false, hasSearchablePdf: false });
});

test('identifies a granted structured value without widening its scope or permitting a change', async () => {
  const target = { id: 'value-1', documentId: 'records-1', revision: '2', kind: 'structured',
    format: 'jsonl', pointer: '/zone~1north/~0stock', line: 4 };
  const text = ' 007 文\n';
  let current = true;
  const signal = new AbortController().signal;
  const review = createEvidenceTools({
    selection: { runId: 'run-structured', target, question: 'Read this value', read: () => ({ status: 'direct', text }) },
    sources: [], signal, current: () => current, disclose() {}, receiveFinding() {}, makeId: () => 'value-evidence',
    previewTypes: [],
  });
  const connection = { signal, author: { id: 'reader', client: 'local' },
    allows: (action, candidate) => candidate === target && (action === 'read' || action === 'comment') };
  const call = (name, args = {}) => review.invoke(name, { runId: 'run-structured', ...args }, connection);
  const brief = await call('read_evidence_brief');
  assert.deepEqual(brief.target, target);
  assert.equal(JSON.stringify(brief).includes('007'), false);
  assert.equal((await call('read_evidence_selection')).content.text, text);
  await assert.rejects(call('read_evidence_selection', { range: 'A1:B2' }), { code: 'out-of-scope' });
  await assert.rejects(call('read_evidence_selection', { objectId: 'other-value' }), { code: 'out-of-scope' });
  await assert.rejects(call('preview_evidence_change', { operationId: 'replace-1', targetId: target.id,
    revision: target.revision, change: { type: 'replace-text', text: 'replacement' } }), { code: 'out-of-scope' });
  await assert.rejects(call('preview_evidence_change', { operationId: 'replace-2', targetId: target.id,
    revision: target.revision, change: { type: 'replace-string', value: '' } }), { code: 'out-of-scope' });
  current = false;
  await assert.rejects(call('read_evidence_selection'), { code: 'stale-target' });
});

test('retains an empty or whitespace string through a scoped preview and queues it for a reader decision', async () => {
  const target = { id: 'value-1', kind: 'structured', format: 'jsonl', documentId: 'records-1',
    revision: '0', pointer: '/mark~1~0 ', line: 3 };
  const values = [];
  const review = fixture({
    selectedStructured: target, previewTypes: ['replace-string'],
    preparePreview({ target: pinned, change }) {
      assert.equal(pinned, target);
      values.push(change.value);
      return { summary: { format: 'structured', before: ' 007 ', after: change.value, pointer: pinned.pointer, line: pinned.line },
        localArtifact: { value: change.value } };
    },
  });
  const args = { targetId: target.id, revision: target.revision };
  const preview = (operationId, change) => review.call('preview_evidence_change', { ...args, operationId, change });
  for (const [index, change] of [{ type: 'replace-string', value: 0 }, { type: 'replace-string', value: '🟩'.repeat(129) },
    { type: 'replace-string', value: '', pointer: '/other' }].entries()) {
    await assert.rejects(preview('invalid-' + index, change), { code: 'unsupported-change' });
  }
  assert.deepEqual(values, []);

  const empty = await preview('preview-empty', { type: 'replace-string', value: '' });
  const spaces = await preview('preview-spaces', { type: 'replace-string', value: ' \t\n ' });
  assert.equal(empty.summary.after, '');
  assert.equal(spaces.summary.after, ' \t\n ');
  assert.deepEqual(values, ['', ' \t\n ']);
  assert.equal(empty.localArtifact, undefined);
  assert.equal(review.proposals.length, 0);
  const queued = await review.call('submit_evidence_proposal', { ...args, operationId: 'submit-empty', previewId: empty.previewId });
  assert.equal(queued.status, 'awaiting-user');
  assert.equal(review.proposals[0].decision.snapshot().status, 'awaiting-user');
  review.replaceSelection();
  await assert.rejects(preview('new-after-change', { type: 'replace-string', value: 'Later' }), { code: 'stale-target' });
});

test('counts and reads only an authorized worksheet subrange and retains the physical citation', async () => {
  const review = fixture();
  const counts = await review.call('inspect_evidence_range', { ...request, range: 'b1:c2' });
  assert.deepEqual(counts.evidence.dimensions, { rows: 2, columns: 2, headerRows: 1, dataRows: 1,
    populatedDataRows: 1, populatedDataColumns: 2 });
  assert.equal(counts.evidence.rows, undefined);
  assert.equal(counts.evidence.target.range, 'B1:C2');
  const scoped = await review.call('read_evidence_source', { ...request, range: '$C$2' });
  assert.equal(scoped.evidence.left, 2);
  assert.equal(scoped.evidence.scopeRange, 'A1:C2');
  assert.deepEqual(scoped.evidence.rows.map(({ row, cells }) => [row, cells.map(({ raw }) => raw)]), [[1, ['200']]]);
  assert.equal(scoped.evidence.target.range, 'C2');
  await assert.rejects(review.call('read_evidence_source', { ...request, range: 'C2:D2' }), { code: 'out-of-scope' });
  await assert.rejects(review.call('read_evidence_source', { ...request, quote: '200' }), { code: 'out-of-scope' });
  await assert.rejects(review.call('inspect_evidence_range', { sourceId: request.sourceId }), { code: 'out-of-scope' });
  await assert.rejects(review.call('read_evidence_selection', { range: 'C2' }), { code: 'out-of-scope' });
  assert.equal(review.disclosures.length, 2);
  await review.call('submit_evidence_finding', { ...statement, status: 'direct', evidenceIds: [counts.evidenceId, scoped.evidenceId] });
  assert.deepEqual(review.findings[0].evidence.map(({ evidence }) => evidence.target.range), ['B1:C2', 'C2']);
});

test('locates a cited manuscript region independently of its supporting evidence IDs', async () => {
  const quote = 'Verified drop was 14.2% for January receiving';
  const rectangle = [30, 200, 220, 222];
  const restriction = new Set(['range-1', 'page-5']);
  const pageScope = { sourceId: 'current-pdf', scopeId: 'page-5' };
  const manuscript = { id: pageScope.sourceId, kind: 'pdf', documentId: 'paper', revision: 'pdf-r1', label: 'Manuscript',
    scopes: [{ id: pageScope.scopeId, label: 'Page 5',
      read: (_signal, requested) => ({ status: 'direct', text: quote,
        target: { page: 5, ref: { number: 12, generation: 0 }, kind: 'pdf', documentId: 'paper', revision: 'pdf-r1',
          quote: requested ?? '', bounds: requested ? rectangle : null, rectangles: requested ? [rectangle] : [] } }) }] };
  const review = fixture({ additionalSources: [manuscript], permitsScope: ({ scopeId }) => restriction.has(scopeId) });
  const supporting = await review.call('read_evidence_source', request);
  const passage = await review.call('read_evidence_source', { ...pageScope, quote });
  const wholePage = await review.call('read_evidence_source', pageScope);
  const otherReviewPassage = await review.call('read_evidence_source', { ...pageScope, quote }, 'claude-fixture');
  const finding = (operationId, value) => ({ ...statement, status: 'direct', operationId,
    evidenceIds: [supporting.evidenceId], anchor: { kind: 'cited-region', value } });
  const input = finding('locate-page-five', passage.evidenceId);
  const accepted = await review.call('submit_evidence_finding', input);
  assert.equal(accepted.anchorStatus, 'located');
  assert.deepEqual(await review.call('submit_evidence_finding', input), accepted);
  assert.equal(review.findings.length, 1);
  assert.deepEqual(review.findings[0].target, { ...passage.evidence.target, id: review.target.id });
  assert.deepEqual(review.findings[0].evidence.map(({ id }) => id), [supporting.evidenceId]);

  for (const [id, evidenceId] of [['whole-page', wholePage.evidenceId], ['another-reviewer', otherReviewPassage.evidenceId],
    ['non-pdf', supporting.evidenceId], ['unknown', 'not-read']]) {
    const rejected = await review.call('submit_evidence_finding', finding(id, evidenceId));
    assert.equal(rejected.anchorStatus, 'needs-relocation');
    assert.match(rejected.anchorMessage, /exact quotation/u);
    assert.deepEqual(review.findings.at(-1).target, review.target);
  }
  restriction.delete('page-5');
  await assert.rejects(review.call('submit_evidence_finding', finding('revoked-region', passage.evidenceId)), { code: 'out-of-scope' });
  assert.equal(review.findings.length, 5);
});

test('keeps the parent worksheet target when narrowing and counts uncached formulas without disclosing them', async () => {
  const selectedWorksheet = { ...table('selected', 'Selected.xlsx', [2, 3]), header: false };
  selectedWorksheet.rows[0].cells[2] = null;
  selectedWorksheet.rows[1].cells[2] = { text: '', raw: '', formula: '1/0', type: 'n' };
  const selected = fixture({ selectedWorksheet });
  const narrowed = await selected.call('read_evidence_selection', { range: 'A2' });
  assert.equal(narrowed.target.range, 'A1:C2');
  assert.equal(narrowed.content.target.range, 'A2');
  const counts = await selected.call('inspect_evidence_range', { range: 'C1:C2' });
  assert.deepEqual(counts.evidence.dimensions, { rows: 2, columns: 1, headerRows: 0, dataRows: 2,
    populatedDataRows: 1, populatedDataColumns: 1 });
  assert.ok(!JSON.stringify(counts).includes('1/0'));
  selected.replaceSelection();
  await assert.rejects(selected.call('inspect_evidence_range'), { code: 'stale-target' });
});

test('shares the current brief independently and keeps progress and findings at their instruction version', async () => {
  const review = fixture();
  const brief = await review.call('read_evidence_brief');
  assert.equal(brief.instructionVersion, 0);
  assert.equal(brief.content, undefined);
  assert.deepEqual(brief.target, review.target);
  const { targetId, revision } = statement;
  const note = { targetId, revision, operationId: '核对-1', phase: 'planning', message: 'Check the receiving row first.' };
  for (const { inputSchema } of evidenceTools.filter((tool) => !tool.annotations.readOnlyHint)) {
    const schema = inputSchema.properties.operationId;
    const pattern = new RegExp(schema.pattern, 'u');
    assert.ok(inputSchema.required.includes('operationId'));
    assert.match(note.operationId, pattern);
    assert.match('é+1.:@_-', pattern);
    assert.doesNotMatch('Heading check 1', pattern);
    assert.doesNotMatch('a'.repeat(161), pattern);
    assert.match(schema.description, /Heading-check-1/u);
  }
  await assert.rejects(review.call('report_evidence_progress', { ...note, operationId: 'Heading check 1' }),
    { code: 'invalid-operation', message: /Heading-check-1/u });
  await review.call('report_evidence_progress', note);
  assert.deepEqual(await review.call('report_evidence_progress', note), { status: 'recorded', progressId: note.operationId });
  await review.call('submit_evidence_finding', statement);
  review.instructions.push({ version: 1, text: 'Only verify January.', actor: 'reader' });
  const updated = await review.call('read_evidence_brief');
  assert.equal(updated.instructionVersion, 1);
  assert.equal(updated.instructions[0].text, 'Only verify January.');
  await assert.rejects(review.call('report_evidence_progress', { ...note, operationId: 'late-note' }), { code: 'stale-instructions' });
  await assert.rejects(review.call('submit_evidence_finding', { ...statement, operationId: 'late-finding' }), { code: 'stale-instructions' });
  await review.call('report_evidence_progress', { ...note, operationId: 'updated', instructionVersion: 1, phase: 'checking' });
  await review.call('submit_evidence_finding', { ...statement, operationId: 'updated-finding', instructionVersion: 1 });
  assert.deepEqual(review.progress.map(({ phase, instructionVersion, author }) => [phase, instructionVersion, author.client]),
    [['planning', 0, 'codex-fixture'], ['checking', 1, 'codex-fixture']]);
  assert.deepEqual(review.findings.map(({ instructionVersion }) => instructionVersion), [0, 1]);
});

test('rechecks reader instructions after an asynchronous exact location or preview', async () => {
  let finishLocation;
  const locating = fixture({ locateFinding: () => new Promise((resolve) => { finishLocation = resolve; }) });
  const pendingFinding = locating.call('submit_evidence_finding', { ...statement, anchor: { kind: 'quote', value: '14.2%' } });
  locating.instructions.push({ version: 1, text: 'Focus on March.' });
  finishLocation(locating.target);
  await assert.rejects(pendingFinding, { code: 'stale-instructions' });
  assert.deepEqual(locating.findings, []);

  const previewing = fixture({ preparePreview: () => ({ summary: { before: '14.2%', after: '13.2%' } }) });
  const { previewId } = await previewing.call('preview_evidence_change', { ...statement, change: { type: 'replace-text', text: '13.2%' } });
  previewing.instructions.push({ version: 1, text: 'Use the revised table.' });
  await assert.rejects(previewing.call('submit_evidence_proposal', { ...statement, previewId, instructionVersion: 1 }),
    { code: 'stale-instructions' });
  assert.deepEqual(previewing.proposals, []);
});

test('two declared snapshots yield an exact calculation and provenance for a single key', async () => {
  const review = fixture();
  const result = await review.call('calculate_evidence', {
    plan: calculation(), key: ['2026-01'],
    bindings: [{ id: 'a', sourceId: 'baseline', scopeId: 'range-1' }, { id: 'b', sourceId: 'comparison', scopeId: 'range-1' }],
  });
  assert.equal(result.row.result.display, '14.2%');
  assert.equal(result.row.result.exact, '0.142');
  assert.deepEqual(result.row.inputs.map(({ location, raw }) => [location.name, location.range, raw]), [
    ['baseline.xlsx', 'B2', '1200'], ['baseline.xlsx', 'C2', '200'],
    ['comparison.xlsx', 'B2', '420'], ['comparison.xlsx', 'C2', '438'],
  ]);
  await review.call('submit_evidence_finding', { ...statement, status: 'calculated', evidenceIds: [result.evidenceId] });
  assert.equal(review.findings[0].evidence[0].evidence.row.result.display, '14.2%');
});

test('deduplicates concurrent replies across field order and rejects a conflicting reply with the same ID', async () => {
  const review = fixture();
  const first = { ...statement };
  const reordered = Object.fromEntries(Object.entries(first).reverse());
  const replies = await Promise.all([review.call('submit_evidence_finding', first), review.call('submit_evidence_finding', reordered)]);
  assert.deepEqual(replies[0], replies[1]);
  assert.equal(review.findings.length, 1);
  await assert.rejects(review.call('submit_evidence_finding', { ...first, statement: 'Changed wording' }), { code: 'operation-conflict' });
});

test('accepts one live retry when a poll delivers a cancellation and matching preview requests together', async () => {
  let trials = 0;
  const review = fixture({ preparePreview(_input, signal) {
    if (++trials === 1) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return { summary: { proposed: '13.2%' } };
  } });
  const input = { targetId: statement.targetId, revision: statement.revision, operationId: 'retry',
    change: { type: 'replace-text', text: '13.2%' } };
  const preview = (signal) => review.call('preview_evidence_change', input, undefined, signal);
  const first = new AbortController();
  const cancelled = assert.rejects(preview(first.signal), { name: 'AbortError' });
  first.abort();
  const retry = preview();
  const duplicate = preview();
  const conflict = assert.rejects(review.call('preview_evidence_change', { ...input, change: { ...input.change, text: '15%' } }),
    { code: 'operation-conflict' });
  const [receipt, repeated] = await Promise.all([retry, duplicate, cancelled, conflict]);
  assert.equal(receipt.status, 'previewed');
  assert.deepEqual(repeated, receipt);
  assert.deepEqual(await preview(), receipt);
  assert.equal(trials, 2);
  assert.equal(review.disclosures.length, 1);
});

test('checks the waiting retry against the current selection, instructions and cancellation before locating again', async () => {
  const input = { ...statement, anchor: { kind: 'quote', value: '14.2%' } };
  for (const [change, expected] of [
    [(review) => review.replaceSelection(), { code: 'stale-target' }],
    [(review) => review.instructions.push({ version: 1, text: 'Check March.' }), { code: 'stale-instructions' }],
    [(_review, retry) => retry.abort(), { name: 'AbortError' }],
  ]) {
    const location = Promise.withResolvers();
    let calls = 0;
    const review = fixture({ locateFinding() { calls++; return location.promise; } });
    const first = new AbortController();
    const retry = new AbortController();
    const pending = assert.rejects(review.call('submit_evidence_finding', input, undefined, first.signal), { name: 'AbortError' });
    first.abort();
    const waiting = assert.rejects(review.call('submit_evidence_finding', input, undefined, retry.signal), expected);
    change(review, retry);
    location.resolve(review.target);
    await Promise.all([pending, waiting]);
    assert.equal(calls, 1);
    assert.equal(review.findings.length, 0);
  }
});

test('keeps an accepted finding when its caller cancels before the receipt arrives', async () => {
  const receipt = Promise.withResolvers();
  const findings = [];
  const review = fixture({ receiveFinding(entry) { findings.push(entry); return receipt.promise; } });
  const first = new AbortController();
  const pending = review.call('submit_evidence_finding', statement, undefined, first.signal);
  first.abort();
  const retry = review.call('submit_evidence_finding', statement);
  receipt.resolve();
  const recorded = await pending;
  assert.equal(recorded.status, 'recorded');
  assert.deepEqual(await retry, recorded);
  assert.deepEqual(await review.call('submit_evidence_finding', statement), recorded);
  assert.equal(findings.length, 1);
});

test('does not repeat a write when the receiving workspace loses its receipt after cancellation', async () => {
  const receipt = Promise.withResolvers();
  let calls = 0;
  const review = fixture({ receiveFinding() { calls++; return receipt.promise; } });
  const first = new AbortController();
  const pending = assert.rejects(review.call('submit_evidence_finding', statement, undefined, first.signal), { name: 'AbortError' });
  first.abort();
  const retry = assert.rejects(review.call('submit_evidence_finding', statement), { name: 'AbortError' });
  receipt.reject(first.signal.reason);
  await Promise.all([pending, retry]);
  assert.equal(calls, 1);
});

test('allows an explicit retry if the first proposal was cancelled before the workspace received it', async () => {
  const review = fixture({ preparePreview: () => ({ summary: { proposed: '13.2%' } }) });
  const { previewId } = await review.call('preview_evidence_change', { ...statement, change: { type: 'replace-text', text: '13.2%' } });
  const submit = signal => review.call('submit_evidence_proposal', { ...statement, previewId }, undefined, signal);
  const first = new AbortController();
  const cancelled = assert.rejects(submit(first.signal), { name: 'AbortError' });
  first.abort();
  const [receipt, repeated] = await Promise.all([submit(), submit(), cancelled]);
  assert.equal(receipt.proposalId, previewId);
  assert.deepEqual(repeated, receipt);
  assert.equal(review.proposals.length, 1);
});

test('does not resubmit a proposal when several operation IDs share an interrupted receipt', async () => {
  const queued = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  let calls = 0;
  const review = fixture({ preparePreview: () => ({ summary: { proposed: '13.2%' } }),
    receiveProposal() { calls++; queued.resolve(); return receipt.promise; },
  });
  const { previewId } = await review.call('preview_evidence_change', { ...statement, change: { type: 'replace-text', text: '13.2%' } });
  const submit = (operationId, signal) => assert.rejects(review.call('submit_evidence_proposal',
    { ...statement, previewId, operationId }, undefined, signal), { name: 'AbortError' });
  const first = new AbortController();
  const second = new AbortController();
  const pending = submit('first', first.signal);
  await queued.promise;
  const shared = submit('second', second.signal);
  first.abort();
  second.abort();
  const retry = submit('second');
  receipt.reject(first.signal.reason);
  await Promise.all([pending, shared, retry]);
  assert.equal(calls, 1);
});

test('ties references to actual reads, reviewer identity and live grants', async () => {
  const review = fixture();
  const input = { ...statement, status: 'direct' };
  await assert.rejects(review.call('submit_evidence_finding', input), { code: 'insufficient-evidence' });
  const { evidenceId } = await review.call('read_evidence_source', request);
  await assert.rejects(review.call('submit_evidence_finding', { ...input, evidenceIds: [evidenceId] }, 'another-fixture'), { code: 'out-of-scope' });
  review.revokeRanges();
  await assert.rejects(review.call('submit_evidence_finding', { ...input, evidenceIds: [evidenceId] }), { code: 'out-of-scope' });
  assert.equal(review.findings.length, 0);
});

test('offers a web source as an inferred link and denies active content and unearned direct evidence', async () => {
  const review = fixture();
  const input = { ...statement, status: 'inferred', candidate: { url: 'https://example.com/items/0041', variant: 'Blue, 12-pack' } };
  await assert.rejects(review.call('submit_evidence_finding', { ...input, candidate: { ...input.candidate, url: 'javascript:alert(1)' } }),
    { code: 'invalid-candidate' });
  await assert.rejects(review.call('submit_evidence_finding', { ...input, status: 'direct' }), { code: 'invalid-candidate' });
  const longAddress = 'https://example.invalid/' + 'é'.repeat(340);
  await assert.rejects(review.call('submit_evidence_finding', { ...input, candidate: { ...input.candidate, url: longAddress } }),
    { code: 'invalid-candidate' });
  assert.equal(review.findings.length, 0);
  await review.call('submit_evidence_finding', input);
  assert.equal(review.findings[0].candidate.variant, 'Blue, 12-pack');
  assert.equal(review.findings[0].status, 'inferred');
});

test('rejects results and previews after disconnect or a changed target', async () => {
  const changed = fixture();
  changed.replaceSelection();
  await assert.rejects(changed.call('submit_evidence_finding', statement), { code: 'stale-target' });
  let finish;
  const late = fixture({ readSource: () => new Promise((resolve) => { finish = resolve; }) });
  const response = late.call('read_evidence_source', request);
  late.disconnect();
  finish({ status: 'direct', target: { documentId: 'baseline-file', revision: 'r1' }, text: '1200' });
  await assert.rejects(response, { name: 'AbortError' });
  assert.deepEqual(late.disclosures, []);
});

test('submits one user-reviewable proposal for a prepared preview and restricts its reviewer', async () => {
  const review = fixture({ preparePreview: ({ target, change, author }) => ({
    summary: { page: target.page, proposed: change.text, reviewer: author.client }, localArtifact: ['bytes'],
  }) });
  const { previewId, summary } = await review.call('preview_evidence_change', {
    ...statement, change: { type: 'replace-text', text: '13.2%' },
  });
  assert.deepEqual(summary, { page: 3, proposed: '13.2%', reviewer: 'codex-fixture' });
  assert.equal(review.disclosures.at(-1).value.localArtifact, undefined);
  await assert.rejects(review.call('submit_evidence_proposal', { ...statement, previewId }, 'another-fixture'), { code: 'out-of-scope' });
  const a = await review.call('submit_evidence_proposal', { ...statement, previewId });
  const b = await review.call('submit_evidence_proposal', { ...statement, previewId, operationId: 'another-event' });
  assert.deepEqual(a, b);
  assert.equal(a.status, 'awaiting-user');
  assert.equal(review.proposals.length, 1);
  assert.equal(evidenceTools.some(({ name }) => /commit|apply/.test(name)), false);
});

test('keeps proposal decisions scoped and never applies a retracted or declined preview', async () => {
  const review = fixture({ preparePreview: () => ({ summary: { proposed: '13.2%' }, localArtifact: 'local bytes' }) });
  const prefix = { targetId: statement.targetId, revision: statement.revision };
  async function prepare(operationId) {
    const { previewId } = await review.call('preview_evidence_change', {
      ...prefix, operationId, change: { type: 'replace-text', text: '13.2%' },
    });
    return { ...prefix, operationId, previewId };
  }
  const first = await prepare('proposal-one');
  await assert.rejects(review.call('withdraw_evidence_proposal', { ...prefix, proposalId: first.previewId, operationId: 'not-yet' }),
    { code: 'out-of-scope' });
  await review.call('submit_evidence_proposal', first);
  const card = review.proposals[0];
  const withdraw = { ...prefix, proposalId: first.previewId, operationId: 'retract-first' };
  assert.deepEqual((await review.call('list_evidence_proposals', {}, 'other-author')).proposals, []);
  await assert.rejects(review.call('withdraw_evidence_proposal', withdraw, 'other-author'), { code: 'out-of-scope' });
  const finish = card.decision.begin();
  assert.equal((await review.call('list_evidence_proposals')).proposals[0].status, 'applying');
  assert.equal(card.decision.begin(), null);
  assert.equal(card.decision.decline(), false);
  await assert.rejects(review.call('withdraw_evidence_proposal', withdraw), { code: 'proposal-decided' });
  finish(false);
  assert.equal(card.decision.snapshot().status, 'awaiting-user');

  const second = await prepare('proposal-two');
  await review.call('submit_evidence_proposal', second);
  const secondCard = review.proposals[1];
  assert.equal(secondCard.decision.decline(), true);
  assert.equal(secondCard.decision.begin(), null);
  assert.equal(secondCard.preview.localArtifact, undefined);

  review.instructions.push({ version: 1, text: 'Withdraw the first proposal.' });
  review.replaceSelection();
  await assert.rejects(review.call('withdraw_evidence_proposal', withdraw), {
    code: 'stale-instructions', message: /list_evidence_proposals.*confirm.*reader/iu,
  });
  const help = evidenceTools.find(({ name }) => name === 'withdraw_evidence_proposal').inputSchema.properties.instructionVersion;
  assert.match(help.description, /list_evidence_proposals/u);
  await assert.rejects(review.call('read_evidence_brief'), { code: 'stale-target' });
  const pending = await review.call('list_evidence_proposals');
  assert.deepEqual([pending.targetId, pending.revision, pending.instructionVersion], [prefix.targetId, prefix.revision, 1]);
  assert.equal(Object.hasOwn(pending, 'instructions'), false);
  assert.equal(pending.proposals[0].status, 'awaiting-user');
  assert.deepEqual((await review.call('list_evidence_proposals', {}, 'other-author')).proposals, []);
  const confirmed = { ...withdraw, instructionVersion: pending.instructionVersion };
  await assert.rejects(review.call('withdraw_evidence_proposal', confirmed, 'other-author'), { code: 'out-of-scope' });
  assert.deepEqual(await review.call('withdraw_evidence_proposal', confirmed), { proposalId: first.previewId, status: 'withdrawn' });
  assert.deepEqual(await review.call('withdraw_evidence_proposal', confirmed), { proposalId: first.previewId, status: 'withdrawn' });
  assert.equal(card.decision.retracted.aborted, true);
  assert.equal(card.decision.begin(), null);
  assert.equal(card.preview.localArtifact, undefined);
  finish(true);  // Completion of the failed attempt must leave the terminal decision intact.
  const list = (await review.call('list_evidence_proposals')).proposals;
  assert.deepEqual(list.map(({ status, actor }) => [status, actor]), [['withdrawn', 'assistant'], ['declined', 'reader']]);
  assert.deepEqual((await review.call('list_evidence_proposals', { offset: 2 })).proposals, []);
  await assert.rejects(review.call('read_evidence_selection'), { code: 'stale-target' });
  review.disconnect();
  await assert.rejects(review.call('list_evidence_proposals'), { name: 'AbortError' });
});

test('releases discarded previews and preserves the applied decision on duplicate submissions', async () => {
  const review = fixture({ preparePreview: () => ({ summary: { proposed: '13.2%' }, localArtifact: 'local bytes' }) });
  const target = { targetId: statement.targetId, revision: statement.revision };
  const request = (id) => ({ ...target, operationId: id, change: { type: 'replace-text', text: '13.2%' } });
  const previews = [];
  for (let step = 0; step < 6; step++) previews.push(await review.call('preview_evidence_change', request('preview-' + step)));
  await assert.rejects(review.call('preview_evidence_change', request('extra')), { code: 'scope-limit' });
  const original = { ...target, operationId: 'send', previewId: previews[0].previewId };
  await review.call('submit_evidence_proposal', original);
  const card = review.proposals[0];
  const settle = card.decision.begin();
  settle(true, 'Lead author');
  assert.equal(card.preview.localArtifact, undefined);
  assert.equal(card.decision.retracted.aborted, false);
  assert.equal((await review.call('submit_evidence_proposal', original)).status, 'applied');
  const list = await review.call('list_evidence_proposals');
  assert.deepEqual(list.proposals.map(({ status, approvedBy }) => [status, approvedBy]), [['applied', 'Lead author']]);
  await assert.rejects(review.call('withdraw_evidence_proposal', {
    ...target, operationId: 'too-late', proposalId: previews[0].previewId,
  }), { code: 'proposal-decided' });
  assert(await review.call('preview_evidence_change', request('extra')));

  await review.call('submit_evidence_proposal', { ...target, operationId: 'keep', previewId: previews[1].previewId });
  const kept = review.proposals[1];
  const finish = kept.decision.begin();
  review.instructions.push({ version: 1, text: 'Use the revised value.' });
  const latest = (id) => ({ ...request(id), instructionVersion: 1 });
  for (let index = 0; index < 5; index++) await review.call('preview_evidence_change', latest('current-' + index));
  await assert.rejects(review.call('preview_evidence_change', latest('one-more')), { code: 'scope-limit' });
  await assert.rejects(review.call('submit_evidence_proposal', {
    ...target, operationId: 'old', instructionVersion: 1, previewId: previews[2].previewId,
  }), { code: 'stale-instructions' });
  assert.equal(kept.preview.localArtifact, 'local bytes');
  assert.deepEqual((await review.call('list_evidence_proposals')).proposals.map(({ status }) => status), ['applied', 'applying']);
  finish(true, 'Lead author');
  assert(await review.call('preview_evidence_change', latest('one-more')));
});

test('searches only granted PDF pages and requires an exact reread before accepting a passage as evidence', async () => {
  const quote = 'Measured in both groups.';
  const positions = [420, 250].map((y, index) => ({ quote,
    bounds: [44, y, 210, y + 12], rectangles: [[44, y, 210, y + 12]],
    ref: { number: 7, generation: 0 }, context: { before: `Group ${index + 1}. `, after: '' },
  }));
  const visited = [];
  const opened = [];
  let interrupted = true;
  const source = { id: 'source-pdf', kind: 'pdf', label: 'Study.pdf', documentId: 'study', revision: 'study-r1',
    scopes: Array.from({ length: 15 }, (_, index) => {
      const page = index + 1;
      return { id: 'page-' + page, label: 'Study · ' + page, page,
        search(query) {
          visited.push([page, query]);
          if (page === 3) throw new Error('An unavailable page must remain visible in coverage.');
          if (page === 4 || page === 14) return { status: 'located', matches: positions };
          return { status: page === 2 ? 'no-text' : 'absent', matches: [] };
        },
        read(_signal, requested, position) {
          opened.push([page, requested, position]);
          const target = { kind: 'pdf', page, documentId: 'study', revision: page === 14 ? 'changed-version' : 'study-r1' };
          if (interrupted && page === 4) {
            interrupted = false;
            return { status: 'read-failed', target };
          }
          return { status: 'direct', text: position.quote, target: { ...position, ...target } };
        },
      };
    }),
  };
  const allowed = new Set(source.scopes.slice(1).map(({ id }) => id));
  const review = fixture({ additionalSources: [source], permitsScope: ({ scopeId }) => allowed.has(scopeId) });
  const input = { sourceId: source.id, quote };
  await assert.rejects(review.call('search_evidence_pdf', { ...input, fromPage: 1 }), { code: 'out-of-scope' });
  assert.equal(visited.length, 0);
  const first = await review.call('search_evidence_pdf', input);
  assert.deepEqual(visited.map(([page]) => page), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(first.inspected.slice(0, 3), [
    { page: 2, status: 'no-text', matches: 0 }, { page: 3, status: 'read-failed', matches: 0 },
    { page: 4, status: 'located', matches: 2 },
  ]);
  assert.equal(first.nextPage, 14);
  assert.equal(first.revision, 'study-r1');
  assert.equal(first.found, 2);
  assert.equal(first.evidenceId, undefined);
  const [earlier, chosen] = first.candidates;
  assert.notEqual(earlier.passageId, chosen.passageId);
  assert.deepEqual(chosen.context, positions[1].context);
  const evidenceRequest = { sourceId: source.id, scopeId: chosen.scopeId, passageId: chosen.passageId };
  await assert.rejects(review.call('submit_evidence_finding', { ...statement, status: 'direct', evidenceIds: [chosen.passageId] }),
    { code: 'out-of-scope' });
  for (const invalid of [{ ...evidenceRequest, scopeId: 'page-5' }, { ...evidenceRequest, quote }]) {
    await assert.rejects(review.call('read_evidence_source', invalid), { code: 'out-of-scope' });
  }
  await assert.rejects(review.call('read_evidence_source', evidenceRequest, 'another-reviewer'), { code: 'out-of-scope' });
  assert.equal(opened.length, 0);
  const disclosures = review.disclosures.length;
  await assert.rejects(review.call('read_evidence_source', evidenceRequest), {
    code: 'read-failed', message: /same sourceId, scopeId and passageId/u,
  });
  assert.equal(review.disclosures.length, disclosures);
  const confirmed = await review.call('read_evidence_source', evidenceRequest);
  assert.deepEqual(opened, [[4, undefined, positions[1]], [4, undefined, positions[1]]]);
  assert.deepEqual(confirmed.evidence.target.bounds, positions[1].bounds);
  assert.notEqual(confirmed.evidenceId, chosen.passageId);
  assert.equal((await review.call('submit_evidence_finding', {
    ...statement, status: 'direct', evidenceIds: [confirmed.evidenceId],
  })).status, 'recorded');
  const later = await review.call('search_evidence_pdf', { ...input, fromPage: first.nextPage });
  assert.deepEqual(later.inspected.map(({ page }) => page), [14, 15]);
  assert.equal(later.nextPage, null);
  const [late] = later.candidates;
  await assert.rejects(review.call('read_evidence_source', {
    sourceId: source.id, scopeId: late.scopeId, passageId: late.passageId,
  }), { code: 'stale-source' });
  allowed.delete('page-4');
  await assert.rejects(review.call('read_evidence_source', evidenceRequest), { code: 'out-of-scope' });
});

test('continues at the first omitted PDF passage within or across granted pages', async () => {
  const counts = { 1: 26, 2: 22, 4: 1, 14: 2 };
  const quote = 'Released';
  const allowed = new Set(Array.from({ length: 14 }, (_, i) => i + 1).filter((page) => page !== 3));
  const visited = [];
  const source = { kind: 'pdf', id: 'shipping', documentId: 'shipping', revision: 'r1', label: 'Checklist',
    scopes: Array.from({ length: 14 }, (_, i) => {
      const page = i + 1;
      return { id: 'page-' + page, page, search() {
        visited.push(page);
        const matches = Array.from({ length: counts[page] ?? 0 }, (_, j) => ({ quote, context: { before: page + '/' + (j + 1) } }));
        return { status: matches.length ? 'located' : 'absent', matches };
      } };
    }),
  };
  const review = fixture({ additionalSources: [source], permitsScope: ({ scopeId }) => allowed.has(Number(scopeId.slice(5))) });
  const search = (cursor = {}) => review.call('search_evidence_pdf', { sourceId: source.id, quote, ...cursor });
  const first = await search();
  assert.deepEqual(first.nextWithinPage, { fromPage: 1, matchOffset: 24 });
  assert.equal(first.nextPage, 14);
  assert.equal(first.inspected.length, 12);
  assert.equal(first.found, 49);
  assert.equal(first.candidates.length, 24);
  const second = await search(first.nextWithinPage);
  assert.deepEqual(second.nextWithinPage, { fromPage: 4, matchOffset: 0 });
  assert.equal(second.nextPage, first.nextPage);
  assert.equal(second.found, 49);
  assert.equal(second.candidates.length, 24);
  const last = await search(second.nextWithinPage);
  assert.equal(last.truncated, false);
  assert.equal(last.nextWithinPage, null);
  assert.equal(last.nextPage, null);
  const labels = [...first.candidates, ...second.candidates, ...last.candidates].map(({ context }) => context.before);
  assert.deepEqual(labels, Object.entries(counts).flatMap(([page, count]) =>
    Array.from({ length: count }, (_, i) => page + '/' + (i + 1))));
  assert.equal(visited.includes(3), false);
  const legacy = await search({ fromPage: first.nextPage });
  assert.equal(legacy.found, 2);
  assert.equal(legacy.candidates[0].page, 14);
  const tail = await search({ fromPage: 14, matchOffset: 1 });
  assert.equal(tail.found, 2);
  assert.equal(tail.candidates.length, 1);
  assert.equal(tail.truncated, false);
  for (const cursor of [{ matchOffset: 1 }, { fromPage: 1, matchOffset: -1 }, { fromPage: 1, matchOffset: 0.5 },
    { fromPage: 1, matchOffset: 26 }]) await assert.rejects(search(cursor), { code: 'invalid-offset' });
  allowed.delete(1);
  await assert.rejects(search(first.nextWithinPage), { code: 'out-of-scope' });
});

test('keeps the PDF cursor available after a temporary first-page read failure', async () => {
  let fail = false;
  let permitted = true;
  const source = { kind: 'pdf', id: 'checklist', documentId: 'shipment', revision: 'r1', label: 'Checklist',
    scopes: [{ id: 'page-1', page: 1, search() {
      if (fail) throw new Error('The local PDF page is temporarily unavailable.');
      return { status: 'located', matches: Array.from({ length: 26 }, (_, i) => ({ quote: 'Released', context: { before: String(i + 1) } })) };
    } }],
  };
  const review = fixture({ additionalSources: [source], permitsScope: () => permitted });
  const search = (cursor = {}) => review.call('search_evidence_pdf', { sourceId: source.id, quote: 'Released', ...cursor });
  const { nextWithinPage } = await search();
  fail = true;
  const pages = await search({ fromPage: 1 });
  assert.deepEqual(pages.inspected, [{ page: 1, status: 'read-failed', matches: 0 }]);
  for (const matchOffset of [0, nextWithinPage.matchOffset]) {
    await assert.rejects(search({ fromPage: 1, matchOffset }), { code: 'read-failed', message: /same fromPage and matchOffset/u });
  }
  permitted = false;
  await assert.rejects(search(nextWithinPage), { code: 'out-of-scope' });
  permitted = true;
  fail = false;
  const tail = await search(nextWithinPage);
  assert.deepEqual(tail.candidates.map(({ context }) => context.before), ['25', '26']);
  assert.equal(tail.truncated, false);
});

test('withholds pending PDF candidates when a grant is revoked during a search', async () => {
  let finishSearch;
  const waiting = new Promise((resolve) => { finishSearch = resolve; });
  const source = { id: 'pdf-1', kind: 'pdf', documentId: 'study', revision: 'r1', label: 'Study',
    scopes: [{ id: 'page-2', page: 2, label: 'Page 2', search: () => waiting }],
  };
  const review = fixture({ additionalSources: [source], permitsScope: () => true });
  const pending = review.call('search_evidence_pdf', { sourceId: source.id, quote: 'Exact words' });
  review.revokeRanges();
  finishSearch({ status: 'located', matches: [{ quote: 'Exact words' }] });
  await assert.rejects(pending, { code: 'out-of-scope' });
  assert.deepEqual(review.disclosures, []);
});
