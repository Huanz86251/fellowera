import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as Y from 'yjs';
import { calculate, replayCarriedCalculation } from '../../src/evidence/calculation.js';
import { publicationWorksheetSource } from '../../src/evidence/evidence-archive.js';
import { describePublicationSource, publicationSource } from '../../src/evidence/publication-sources.js';
import { readEvidenceTable } from '../../src/evidence/workbooks.js';
import { beginPassageEvidencePlacement } from '../../src/latex/cloud-passage-evidence.js';
import { canSubmitMcpEvidence, normalizeMcpEvidenceProposal } from '../../src/latex/mcpEvidenceProposal.js';
import { projectMaps, putProject, resolveCloudReviewAnchor, snapshot } from '../../src/latex/project.js';
import { Workbook } from '../../src/spreadsheet/book.js';
import { stringCell } from '../../src/spreadsheet/cells.js';
import { makeExcel } from '../../src/spreadsheet/ooxml.js';
import { maxOwnerEvidenceBytes, prepareCloudTaskEvidence } from '../../scripts/latex-cloud-task-evidence.mjs';
import { openLatexCloudStore, roomSnapshotFormat } from '../../scripts/latex-cloud-store.mjs';

const projectId = 'evidence-paper';
const owner = { accountId: 'evidence-owner' };
const editor = { accountId: 'evidence-editor' };
const collaborator = { accountId: 'evidence-collaborator' };
const viewer = { accountId: 'evidence-viewer' };
const now = () => Date.parse('2026-12-04T16:00:00Z');
const source = 'The difference was 6.5%.\nThe held-out rows were measured separately.\n';
const threadText = 'The difference was 6.5%.';
const writer = { grantId: randomUUID(), kind: 'oauth', name: 'Fixture AI connection', displayName: 'Verified editor' };
const base = { taskId: 1, threadId: 1, expectedRevision: 1, operationId: 'cumulative-gap',
  title: 'Check the experimental difference', why: 'Supports the number cited in the original sentence.',
  kind: 'note', data: { text: 'Review the proposed increase against the reported means.' } };
const calculation = { name: 'Relative increase', key: ['worksheet', 'difference'], formula: '=(B9-C9)/C9',
  result: { exact: '25/387', display: '6.5%', unit: '%', fraction: ['25', '387'] },
  inputs: [{ id: 'B9', value: '0.412', exact: '0.412', unit: '',
    location: { name: 'data/trials.xlsx', sheet: 'Sheet1', range: 'B9', revision: 'sha256:' + 'b'.repeat(64) },
    originalFormula: '=AVERAGE(B2:B8)', usedFormulaCache: true }, { id: 'C9', value: '0.387', exact: '0.387', unit: '' }],
  steps: [{ id: 'difference', op: 'subtract', args: ['B9', 'C9'], exact: '0.025', unit: '' },
    { id: 'relative', op: 'divide', args: ['difference', 'C9'], exact: '25/387', unit: '' }] };

test('the HTML and downloadable MCP calculation examples agree and replay exactly', async () => {
  const html = await readFile(new URL('../../latex-mcp/tools.html', import.meta.url), 'utf8');
  const markdown = await readFile(new URL('../../public/media/fellowera-mcp-tools.md', import.meta.url), 'utf8');
  const example = JSON.parse(markdown.match(/\x60{3}json\s+([\s\S]*?)\x60{3}/u)[1]);
  const published = [...html.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/gu)]
    .find(([, code]) => code.includes('"Mean difference"'));
  assert.deepEqual(JSON.parse(published[1]), example);
  const { data } = normalizeMcpEvidenceProposal({ ...base, kind: 'calculation', data: example });
  assert.deepEqual(replayCarriedCalculation(data), { status: 'matched', display: '0.025' });
});

async function fixture(t, savedFiles = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'fellow-evidence-sidecar-'));
  const path = join(directory, 'cloud.sqlite');
  const store = openLatexCloudStore(path, { now });
  const doc = new Y.Doc();
  const databases = [];
  t.after(async () => {
    for (const db of databases) if (db.isOpen) db.close();
    store.close();
    doc.destroy();
    await rm(directory, { recursive: true, force: true });
  });
  function open(clock = now) {
    const db = new DatabaseSync(path);
    databases.push(db);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;');
    const transaction = (mode, action) => {
      db.exec(mode);
      try { const result = action(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    };
    const getProject = db.prepare(`SELECT p.*, CASE WHEN p.owner_id = $account THEN 'owner' ELSE m.role END AS role
      FROM latex_projects AS p LEFT JOIN latex_project_members AS m ON m.project_id = p.id AND m.account_id = $account
      WHERE p.id = $project AND (p.owner_id = $account OR m.role IS NOT NULL)`);
    const access = (accountId, id) => {
      const project = getProject.get({ $account: accountId, $project: id });
      if (!project) throw Object.assign(new Error('Unknown project member'), { code: 'access-denied' });
      return project;
    };
    const editingAccess = (actor, id) => {
      const project = access(actor, id);
      if (project.role === 'viewer') throw Object.assign(new Error('Editing is required'), { code: 'access-denied' });
      return project;
    };
    const getTask = db.prepare('SELECT * FROM latex_ai_tasks WHERE project_id = ? AND task_id = ?');
    const getThread = db.prepare('SELECT event FROM latex_review_events WHERE project_id = ? AND event_id = ?');
    const evidence = prepareCloudTaskEvidence(db, { transaction, access, editingAccess,
      snapshotWithBytes: db.prepare('SELECT * FROM latex_snapshots WHERE project_id = ? AND id = ? AND payload IS NOT NULL'),
      getTask: (id, taskId) => getTask.get(id, taskId), readTask: row => JSON.parse(row.waiting_task),
      claimedGrant() { return { project_id: projectId, task_id: 1 }; },
      sourceFormat: roomSnapshotFormat, now: clock, requireReviewWrite() {},
      resolveProposalThread(sourceDoc, id, threadId) {
        const { anchor } = JSON.parse(getThread.get(id, threadId).event);
        const resolved = resolveCloudReviewAnchor(sourceDoc, anchor);
        if (!resolved) throw Object.assign(new Error('Anchor no longer matches'), { code: 'cloud-evidence-source-changed' });
        return { ...resolved, path: anchor.path };
      },
    });
    return { db, ...evidence,
      submit(input = base, actor = editor, verifiedWriter = writer, additions = {}) {
        return transaction('BEGIN IMMEDIATE', () => evidence.submitMcpEvidenceProposal({ ...actor, projectId,
          role: access(actor.accountId, projectId).role, wholeProject: true, allowEvidenceProposals: true, ...additions }, input, verifiedWriter));
      },
      read(input = { taskId: 1 }, scope = { projectId, wholeProject: true }) {
        return transaction('BEGIN', () => evidence.readMcpConnectionEvidence(scope, input));
      },
    };
  }
  const primary = open();
  primary.db.prepare('INSERT INTO latex_projects (id, owner_id) VALUES (?, ?)').run(projectId, owner.accountId);
  const member = primary.db.prepare('INSERT INTO latex_project_members VALUES (?, ?, ?)');
  member.run(projectId, editor.accountId, 'editor');
  member.run(projectId, collaborator.accountId, 'editor');
  member.run(projectId, viewer.accountId, 'viewer');
  putProject(doc, { title: 'Evidence proof', main: 'main.tex', files: { ...savedFiles, 'main.tex': source } });
  function save(expectedRevision) {
    return store.commitSnapshot(owner, { projectId, operationId: 'commit-evidence-' + expectedRevision, expectedRevision,
      payload: Y.encodeStateAsUpdate(doc), format: roomSnapshotFormat, requireHeadCoverage: true });
  }
  assert.equal(save(0).headRevision, 1);
  function thread(quote, operationId, aiAccess) {
    const from = source.indexOf(quote);
    return store.commitReviewAction(owner, projectId, operationId, { type: 'thread', aiAccess, revision: 1,
      anchor: { path: 'main.tex', from, to: from + quote.length, quote }, body: 'Check the basis for the statement.' }, 'Owner').event.threadId;
  }
  const threadId = thread(threadText, 'difference', true);
  const otherThread = thread('held-out rows', 'other');
  const first = store.commitAiTask(editor, projectId, 'inspect-difference', { type: 'create', revision: 1,
    threadIds: [threadId], instructions: 'Check the reported difference.' }, 'Editor').task;
  assert.equal(first.id, base.taskId);
  assert.equal(first.threadIds[0], base.threadId);
  const scope = { projectId, task: first, checkpointOwner: 'C'.repeat(43) };
  return { primary, open, doc, save, scope, otherThread,
    cancel() { store.commitAiTask(editor, projectId, 'cancel-evidence-task', { type: 'cancel', taskId: first.id }, 'Editor'); } };
}

test('separates evidence submission from evidence reading and validates each bounded inert data type', () => {
  assert.equal(canSubmitMcpEvidence({ projectIds: [projectId], allowEvidence: true, allowProposals: true }), false);
  assert.equal(canSubmitMcpEvidence({ projectIds: [projectId], permissions: ['review', 'evidence', 'propose'] }), false);
  assert.equal(canSubmitMcpEvidence({ taskIds: [1], allowEvidenceProposals: true }), false);
  assert.equal(canSubmitMcpEvidence({ allProjects: true, permissions: ['propose-evidence'] }), false);
  assert.equal(canSubmitMcpEvidence({ projectIds: [projectId], allowEvidenceProposals: true }), true);
  assert.equal(canSubmitMcpEvidence({ allProjects: true, permissions: ['review', 'propose-evidence'] }), true);

  assert.equal(normalizeMcpEvidenceProposal(base).data.text, base.data.text);
  assert.equal(normalizeMcpEvidenceProposal({ ...base, kind: 'link', data: { url: 'https://doi.org/10.1/sample', accessed: '2026-12-04' } }).data.url,
    'https://doi.org/10.1/sample');
  const local = { path: 'data/trials.xlsx', bytes: 1800, sha256: 'a'.repeat(64), modified: '2026-12-04T10:30:00Z' };
  assert.deepEqual(normalizeMcpEvidenceProposal({ ...base, kind: 'local_file', data: local }).data,
    { ...local, name: 'trials.xlsx', modified: '2026-12-04T10:30:00.000Z' });
  assert.deepEqual(normalizeMcpEvidenceProposal({ ...base, kind: 'calculation', data: calculation }).data, calculation);

  for (const changes of [
    { why: ' ' }, { title: 'a'.repeat(81) }, { why: 'a'.repeat(301) }, { data: { text: 'a'.repeat(2001) } },
    { verified: true }, { origin: 'human' }, { operationId: 'op\n' }, { kind: 'repo_file' },
    ...['javascript:example()', 'file:///private/data', 'https://user:pass@example.test', '/redirect'].map(url => ({ kind: 'link', data: { url } })),
    { kind: 'link', data: { url: 'https://example.test/', accessed: '2026-02-31' } },
    ...['../secret', '/private/data', 'C:\\private', 'a/%2e%2e/private', 'path\\private'].map(path => ({ kind: 'local_file', data: { ...local, path } })),
    { kind: 'local_file', data: { ...local, sha256: local.sha256 + '\n' } },
    { kind: 'local_file', data: { ...local, bytes: -1 } },
    { kind: 'local_file', data: { ...local, base64: 'aGVsbG8=' } }, { kind: 'local_file', data: { ...local, excerpt: 'Out of scope for this permission.' } },
    { kind: 'calculation', data: { ...calculation, code: { language: 'python', text: 'print(1)' } } },
  ]) assert.throws(() => normalizeMcpEvidenceProposal({ ...base, ...changes }), { code: 'cloud-evidence-input' });
});

test('local references pin a bounded region without storing any CSV records, image bytes or file contents', () => {
  const data = { path: '试验/样本.csv', bytes: 45_000_000, sha256: 'f'.repeat(64) };
  const proposal = location => normalizeMcpEvidenceProposal({ ...base, kind: 'local_file', data: { ...data, location } });
  for (const location of [{ range: 'A2:XFD1048576' }, { range: 'D5', sheet: '对照组' }, { page: 12 },
    { fromLine: 14, toLine: 33 }]) {
    const result = proposal(location);
    assert.deepEqual(result.data, { ...data, name: '样本.csv', location });
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1024);
    assert.deepEqual(normalizeMcpEvidenceProposal(result), result);
  }
  assert.deepEqual(proposal({ range: '$b$4:$a$1' }).data.location, { range: 'A1:B4' });
  assert.deepEqual(proposal({ fromLine: 8 }).data.location, { fromLine: 8, toLine: 8 });
  for (const location of [null, {}, { page: 0 }, { page: 1.5 }, { page: 3, range: 'F4' },
    { page: 1, bytes: 'CSV' }, { fromLine: -1 }, { fromLine: 4, toLine: 3 }, { fromLine: 1, toLine: null },
    { range: 'A1:C2', rows: [['value']] }, { range: 'A0' }, { range: 'A1:B2:C3' }, { range: 'A1', sheet: '/tmp/example' },
    { range: 'a/b.csv' }, { range: 'A1', sheet: '   ' }, { range: 'B7', sheet: 'data\nCSV' }]) {
    assert.throws(() => proposal(location), { code: 'cloud-evidence-input' });
  }
});

test('stages typed evidence for a live authorized actor, publishes only after a separate human decision, and purges it on withdrawal', async t => {
  const { primary: ledger, open, otherThread } = await fixture(t);
  assert.throws(() => ledger.submitMcpEvidenceProposal({}, base, writer), /authorization write transaction/u);
  assert.throws(() => ledger.submit(base, editor, writer, { allowEvidenceProposals: false }), { code: 'access-denied' });
  assert.throws(() => ledger.submit(base, viewer), { code: 'access-denied' });
  assert.throws(() => ledger.submit(base, collaborator), { code: 'cloud-evidence-access' });
  assert.throws(() => ledger.submit({ ...base, threadId: otherThread }), { code: 'review-thread-not-authorized' });
  assert.throws(() => ledger.submit({ ...base, expectedRevision: 2 }), { code: 'revision-conflict', currentRevision: 1 });

  const input = { ...base, kind: 'calculation', data: calculation, origin: 'web_chat' };
  const staged = ledger.submit(input);
  const { receipt } = staged;
  assert.equal(staged.changed, true);
  assert.equal(receipt.state, 'pending');
  assert.equal(receipt.verification, 'unverified');
  assert.deepEqual(receipt.mcpClient, { kind: writer.kind, name: writer.name });
  assert.equal(receipt.submittedBy.displayName, writer.displayName);
  assert.ok(!JSON.stringify(staged).includes(writer.grantId));
  assert.deepEqual(ledger.submit(input), { receipt });
  assert.throws(() => ledger.submit(input, editor, { ...writer, grantId: randomUUID() }), { code: 'operation-conflict' });
  assert.throws(() => ledger.submit({ ...input, why: 'Different evidence' }), { code: 'operation-conflict' });
  assert.deepEqual(ledger.read(), { projectId, taskId: 1, evidence: [] });
  assert.throws(() => ledger.read({ taskId: 1, attachmentId: receipt.id }), { code: 'cloud-evidence-missing' });
  assert.deepEqual(ledger.readCloudEvidenceProposals(viewer, projectId, 1), { projectId, taskId: 1, currentRevision: 1, mayReview: false, attachments: [] });
  assert.throws(() => ledger.readCloudEvidenceProposals(viewer, projectId, 1, receipt.id), { code: 'cloud-evidence-missing' });
  const detail = ledger.readCloudEvidenceProposals(owner, projectId, 1, receipt.id);
  assert.equal(detail.why, input.why);
  assert.equal(detail.reportedOrigin, 'web_chat');
  assert.deepEqual(detail.data, calculation);
  assert.deepEqual([detail.anchor.path, detail.anchor.from, detail.anchor.to], ['main.tex', 0, threadText.length]);
  assert.throws(() => ledger.reviewCloudEvidenceProposal(collaborator, projectId, 1, receipt.id,
    { decision: 'approve', expectedRevision: 1 }, 'Collaborator'), { code: 'cloud-evidence-access' });
  assert.throws(() => ledger.reviewCloudEvidenceProposal(owner, projectId, 1, receipt.id,
    { decision: 'approve', expectedRevision: 2 }, 'Owner'), { code: 'revision-conflict' });
  const approve = { decision: 'approve', expectedRevision: 1, reason: 'Accepted for the paper review.' };
  const approval = ledger.reviewCloudEvidenceProposal(owner, projectId, 1, receipt.id, approve, 'Owner');
  assert.equal(approval.receipt.state, 'approved');
  assert.equal(approval.receipt.verification, 'unverified');
  assert.equal(approval.receipt.decision.reason, approve.reason);
  assert.equal(approval.receipt.decision.actor.displayName, 'Owner');
  assert.deepEqual(ledger.reviewCloudEvidenceProposal(owner, projectId, 1, receipt.id, approve, 'Changed profile'), { receipt: approval.receipt });

  const resumed = open();
  assert.deepEqual(resumed.submit(input), { receipt: approval.receipt });
  assert.equal(resumed.readCloudEvidenceProposals(viewer, projectId, 1, receipt.id).title, input.title);
  assert.deepEqual(resumed.read().attachments, [{ ...approval.receipt, title: input.title }]);
  assert.deepEqual(resumed.read({ taskId: 1, attachmentId: receipt.id }).data, calculation);
  assert.deepEqual(resumed.read({ taskId: 1 }, { projectId, taskIds: [1] }), { projectId, taskId: 1, evidence: [] });
  assert.deepEqual(resumed.listHostTaskEvidence('manual', 'fixture'), { projectId, taskId: 1, evidence: [] });
  const withdrawal = resumed.reviewCloudEvidenceProposal(owner, projectId, 1, receipt.id, { decision: 'revoke' }, 'Owner');
  assert.equal(withdrawal.receipt.state, 'revoked');
  assert.deepEqual(withdrawal.receipt.decision, approval.receipt.decision);
  assert.deepEqual(resumed.submit(input), { receipt: withdrawal.receipt });
  assert.deepEqual(resumed.read(), { projectId, taskId: 1, evidence: [] });
  assert.equal(resumed.db.prepare('SELECT payload FROM latex_cloud_evidence_proposals WHERE id = ?').get(receipt.id).payload, null);
});

test('shows the exact values and workbook revision of an approved calculation without original formulas', async t => {
  const { primary: ledger, open } = await fixture(t);
  const { blob } = await makeExcel({ sheetName: 'Trials', width: 3, wrapMultiline: true, rows: [
    ...Array.from({ length: 7 }, () => []),
    ['Run', 'Measured', 'Reference'].map(stringCell),
    [stringCell('0009'), { type: 'n', raw: '0.412', numberKind: 'percent' }, { type: 'n', raw: '0.387' }],
  ] });
  const workbook = new File([blob], 'Trials.xlsx');
  const revision = 'sha256:' + createHash('sha256').update(Buffer.from(await workbook.arrayBuffer())).digest('hex');
  const { book, info } = await Workbook.open(workbook);
  const client = { call(method, options) {
    assert.equal(method, 'readTable');
    return book.readTable(options);
  } };
  let table;
  try {
    table = await readEvidenceTable({ id: 'trials', documentId: 'calculation-evidence', info, client },
      'A8:C9', new AbortController().signal);
  } finally { await book.source.reader.close(); }
  const plan = {
    version: 1, sources: [{ id: 'trials', keys: ['A'] }],
    inputs: [{ id: 'measured', source: 'trials', column: 'B' }, { id: 'reference', source: 'trials', column: 'C' }],
    steps: [
      { id: 'difference', op: 'subtract', args: ['measured', 'reference'] },
      { id: 'relative', op: 'divide', args: ['difference', 'reference'] },
    ],
    output: 'relative', display: { kind: 'percent', places: 1 },
  };
  const { rows: [row] } = calculate(plan, [table]);
  const translate = (_zh, english) => english;
  const { kind, ...data } = publicationWorksheetSource(publicationSource({ row }, null, translate));
  const input = { ...base, kind, data: { ...data, formula: '=(B9-C9)/C9' } };
  assert.deepEqual(data.inputs, [
    { id: 'measured', value: '41.20%', exact: '0.412', unit: '', location: { name: workbook.name, sheet: 'Trials', range: 'B9', revision } },
    { id: 'reference', value: '0.387', exact: '0.387', unit: '', location: { name: workbook.name, sheet: 'Trials', range: 'C9', revision } },
  ]);
  assert.deepEqual(data.result, { exact: '25/387', display: '6.5%', unit: '', fraction: ['25', '387'] });
  const { receipt } = ledger.submit(input);
  ledger.reviewCloudEvidenceProposal(owner, projectId, 1, receipt.id, { decision: 'approve', expectedRevision: 1 }, 'Owner');
  const approved = open().readCloudEvidenceProposals(viewer, projectId, 1, receipt.id);
  assert.equal(approved.state, 'approved');
  assert.equal(approved.verification, 'unverified');
  assert.equal(approved.why, input.why);
  assert.deepEqual(approved.data, input.data);
  assert.deepEqual(replayCarriedCalculation(approved.data), { status: 'matched', display: '6.5%' });
  assert.deepEqual(describePublicationSource({ ...approved.data, kind: approved.kind }, translate), {
    label: 'Calculation · 6.5%',
    lines: [
      'measured · Trials.xlsx · Trials!B9 · 41.20% · Exact value 0.412', revision,
      'reference · Trials.xlsx · Trials!C9 · 0.387', revision,
      'difference = subtract(measured, reference) → 0.025',
      'relative = divide(difference, reference) → 25/387',
      '6.5%', 'Exact result 25/387',
    ],
  });
});

test('locates approved evidence for one saved passage and retires the group when its task changes', async t => {
  const imagePath = 'figures/confirmed.png';
  const image = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNUyotgYGBgYmBgYGBgAAAK1ADs7+jV5AAAAABJRU5ErkJggg==', 'base64'));
  const { primary: ledger, doc, scope } = await fixture(t, { [imagePath]: image });
  const { receipt } = ledger.submit({ ...base, kind: 'calculation', data: calculation });
  ledger.reviewCloudEvidenceProposal(owner, projectId, 1, receipt.id, { decision: 'approve', expectedRevision: 1 }, 'Owner');
  const record = ledger.readCloudEvidenceProposals(viewer, projectId, 1, receipt.id);
  const { receipt: linkedReceipt } = ledger.submit({ ...base, operationId: 'supporting-note' });
  const { receipt: pending } = ledger.submit({ ...base, operationId: 'unfinished-detail' });
  ledger.reviewCloudEvidenceProposal(owner, projectId, 1, linkedReceipt.id, { decision: 'approve', expectedRevision: 1 }, 'Owner');
  const linked = ledger.readCloudEvidenceProposals(viewer, projectId, 1, linkedReceipt.id);
  const eventRow = ledger.db.prepare('SELECT event FROM latex_review_events WHERE project_id = ? AND event_id = ?').get(projectId, record.threadId);
  const thread = { id: record.threadId, anchor: JSON.parse(eventRow.event).anchor };
  const capability = { checkpointOwner: scope.checkpointOwner, historyId: randomUUID(), revision: 1 };
  const roomListeners = new Set();
  const taskListeners = new Set();
  const subscribe = (listeners) => (callback) => {
    listeners.add(callback);
    return () => listeners.delete(callback);
  };
  const checkpoint = { getCapability: () => capability, getHistoryIssue: () => null, hasSessionChanged: () => false,
    subscribe: subscribe(roomListeners), subscribeAiTaskChange: subscribe(taskListeners) };
  const room = { project: { id: projectId, format: roomSnapshotFormat, role: 'owner' },
    connection: { checkpoint, getStatus: () => 'synced', subscribe: subscribe(roomListeners) },
    saver: { getState: () => ({ status: 'saved', revision: 1 }), subscribe: subscribe(roomListeners) } };
  const target = { page: 2, ref: { number: 7, generation: 0 }, quote: threadText, rectangles: [[20, 30, 90, 40]] };
  const build = { project: snapshot(doc) };
  const request = { room, doc, build, capability, scope, record, thread, isActive: () => true,
    locate: async ({ range }) => {
      assert.deepEqual(range, { path: 'main.tex', from: 0, to: threadText.length, raw: threadText });
      return target;
    } };
  const signal = new AbortController().signal;
  const read = (_scope, id) => ledger.readCloudEvidenceProposals(owner, projectId, 1, id);
  const readList = () => ledger.readCloudEvidenceProposals(owner, projectId, 1);
  const retired = [];
  const requested = [];
  const current = beginPassageEvidencePlacement(request, signal, () => retired.push('current'), { readList, read(scope, id) {
    requested.push(id);
    return read(scope, id);
  } });
  assert.deepEqual(await current.placement, { selectedId: record.id, records: [record, linked], target });
  assert.deepEqual(requested.sort(), [record.id, linked.id].sort());
  assert.equal(requested.includes(pending.id), false);

  const otherSource = beginPassageEvidencePlacement(request, signal, () => {}, { readList, read(scope, id) {
    const detail = read(scope, id);
    return id === linked.id ? { ...detail, anchor: { ...detail.anchor, from: detail.anchor.from + 1 } } : detail;
  } });
  assert.deepEqual(await otherSource.placement, { selectedId: record.id, records: [record], target });
  otherSource.close();

  const staleList = beginPassageEvidencePlacement(request, signal, () => {}, {
    readList: () => ({ ...readList(), currentRevision: 2 }), read: () => assert.fail('An older group cannot fetch details'),
  });
  assert.equal(await staleList.placement, null);
  staleList.close();
  for (const notify of taskListeners) notify(2);
  assert.equal(current.isCurrent(), true);

  const waiting = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const late = beginPassageEvidencePlacement(request, signal, () => retired.push('late'), { readList, async read(scope, id) {
    const previous = ledger.readCloudEvidenceProposals(viewer, scope.projectId, scope.task.id, id);
    waiting.resolve();
    await reply.promise;
    return previous;
  } });
  await waiting.promise;
  ledger.reviewCloudEvidenceProposal(owner, projectId, 1, receipt.id, { decision: 'revoke' }, 'Owner');
  for (const notify of taskListeners) notify(1);
  assert.deepEqual(retired, ['current', 'late']);
  assert.equal(current.isCurrent(), false);
  assert.equal(taskListeners.size + roomListeners.size, 0);
  reply.resolve();
  assert.equal(await late.placement, null);
  const revoked = beginPassageEvidencePlacement(request, signal, () => {}, { read, readList });
  assert.equal(await revoked.placement, null);
  revoked.close();
  const remaining = beginPassageEvidencePlacement({ ...request, record: linked }, signal, () => {}, { read, readList });
  assert.deepEqual(await remaining.placement, { selectedId: linked.id, records: [linked], target });
  remaining.close();

  const readFiles = () => ledger.listCloudFileEvidence(owner, projectId, scope.task.id, true);
  const { savedHead } = readFiles();
  const imageShare = { ...savedHead, path: imagePath, threadId: thread.id, sha256: createHash('sha256').update(image).digest('hex'),
    mediaType: 'image/png', why: 'The chosen figure shows readings behind this passage.' };
  const { receipt: approvedImage } = ledger.shareCloudFileEvidence(owner, projectId, scope.task.id, 'publish-saved-image', imageShare, 'Owner', true);
  const imageRequest = { ...request, record: approvedImage, imageSnapshotId: savedHead.snapshotId };
  const options = { read, readList, readFiles };
  const imagePlacement = beginPassageEvidencePlacement(imageRequest, signal, () => {}, options);
  const imageResult = await imagePlacement.placement;
  assert.deepEqual(imageResult, { selectedId: approvedImage.id,
    records: [{ ...approvedImage, title: imagePath, binary: image }, linked], target });
  assert.notEqual(imageResult.records[0].binary, build.project.files[imagePath]);

  const change = beginPassageEvidencePlacement({ ...imageRequest, imageSnapshotId: 'different-head' }, signal, () => {}, options);
  assert.equal(await change.placement, null);
  change.close();
  const oldBytes = build.project.files[imagePath];
  oldBytes[0] ^= 255;
  const different = beginPassageEvidencePlacement(imageRequest, signal, () => {}, options);
  assert.equal(await different.placement, null);
  assert.equal(imageResult.records[0].binary[0], 137);
  different.close();
  oldBytes[0] ^= 255;
  projectMaps(doc).files.set(imagePath, oldBytes.slice());
  assert.equal(imagePlacement.isCurrent(), false);
  assert.equal(beginPassageEvidencePlacement(imageRequest, signal, () => {}, options), null);

  projectMaps(doc).files.set('main.tex', new Y.Text(source));
  assert.deepEqual(snapshot(doc), build.project);
  assert.equal(beginPassageEvidencePlacement({ ...request, build: { project: snapshot(doc) } }, signal, () => {}, { read, readList }), null);
});

function evidenceCharge(ledger, id) {
  return ledger.db.prepare(`SELECT byte_length AS charged, length(CAST(receipt AS BLOB)) AS receipt,
    length(CAST(payload AS BLOB)) AS payload, length(CAST(decision AS BLOB)) AS decision,
    length(CAST(withdrawal AS BLOB)) AS withdrawal FROM latex_cloud_evidence_proposals WHERE id = ?`).get(id);
}

test('approval releases unused space while reserving a full withdrawal for short and long evidence', async t => {
  const { primary, open } = await fixture(t);
  for (const size of [80, 2000]) {
    const input = { ...base, operationId: 'note-' + size, data: { text: '测'.repeat(size) } };
    const { receipt: { id } } = primary.submit(input);
    const pending = evidenceCharge(primary, id);
    assert.ok(pending.charged < pending.receipt + pending.payload + 4096);
    const approve = { decision: 'approve', expectedRevision: 1, reason: 'Check "A" and \\alpha.' };
    const approved = primary.reviewCloudEvidenceProposal(editor, projectId, 1, id, approve, 'Editor').receipt;
    const active = evidenceCharge(primary, id);
    assert.ok(active.charged < pending.charged);
    const resumed = open(() => Date.UTC(10000, 0, 1));
    assert.deepEqual(resumed.submit(input), { receipt: approved });
    assert.deepEqual(resumed.reviewCloudEvidenceProposal(editor, projectId, 1, id, approve, 'New name'), { receipt: approved });
    assert.deepEqual(evidenceCharge(resumed, id), active);
    const revoke = { decision: 'revoke', reason: '撤'.repeat(300) };
    const removed = resumed.reviewCloudEvidenceProposal(editor, projectId, 1, id, revoke, '名'.repeat(120)).receipt;
    const final = evidenceCharge(resumed, id);
    assert.equal(active.charged, active.receipt + active.decision + Math.max(active.payload, final.withdrawal) + 256);
    assert.equal(final.payload, null);
    assert.equal(final.charged, final.receipt + final.decision + final.withdrawal + 256);
    assert.ok(final.charged <= active.charged);
    assert.deepEqual(primary.reviewCloudEvidenceProposal(editor, projectId, 1, id, revoke, 'Editor'), { receipt: removed });
    assert.deepEqual(evidenceCharge(primary, id), final);
  }
});

test('full evidence budgets permit maximum decisions and withdrawal across old and new reservations', async t => {
  const { primary, open } = await fixture(t);
  // Model the rest of the owner's usage without retaining hundreds of unrelated payloads.
  const other = primary.submit({ ...base, operationId: 'other' }).receipt.id;
  const name = '名'.repeat(120);
  const reason = '证'.repeat(300);
  const legacy = primary.db.prepare(`UPDATE latex_cloud_evidence_proposals SET byte_length =
    length(CAST(payload AS BLOB)) + length(CAST(receipt AS BLOB)) + 4096 WHERE id = ?`);
  const items = ['current', 'old-pending', 'old-approved', 'decline'].map(operationId =>
    primary.submit({ ...base, operationId }).receipt.id);
  const [current, oldPending, oldApproved, decline] = items;
  const approve = { decision: 'approve', expectedRevision: 1, reason };
  primary.reviewCloudEvidenceProposal(editor, projectId, 1, oldApproved, approve, name);
  legacy.run(oldPending);
  legacy.run(oldApproved);
  const previous = evidenceCharge(primary, oldApproved);
  primary.db.close();
  const resumed = open(() => Date.UTC(10000, 0, 1));
  assert.deepEqual(evidenceCharge(resumed, oldApproved), previous);
  function fillBudget() {
    resumed.db.prepare(`UPDATE latex_cloud_evidence_proposals SET byte_length = ? -
      (SELECT sum(byte_length) FROM latex_cloud_evidence_proposals WHERE id <> ?) WHERE id = ?`)
      .run(maxOwnerEvidenceBytes, other, other);
    assert.throws(() => resumed.submit({ ...base, operationId: 'extra' }), { code: 'cloud-evidence-limit' });
  }
  function decide(id, action) {
    fillBudget();
    const before = evidenceCharge(resumed, id).charged;
    const result = resumed.reviewCloudEvidenceProposal(editor, projectId, 1, id, action, name);
    assert.equal(result.changed, true);
    const after = evidenceCharge(resumed, id).charged;
    assert.ok(after <= before);
    return before - after;
  }
  assert.throws(() => resumed.reviewCloudEvidenceProposal(editor, projectId, 1, decline,
    { decision: ['decline'] }, name), { code: 'cloud-evidence-input' });
  assert.equal(decide(current, approve), 0);
  assert.ok(decide(oldPending, approve) > 0);
  for (const id of [current, oldPending, oldApproved]) {
    decide(id, { decision: 'revoke', reason });
    assert.throws(() => resumed.read({ taskId: 1, attachmentId: id }), { code: 'cloud-evidence-missing' });
  }
  assert.ok(decide(decline, { decision: 'decline', reason }) > 0);
});

test('keeps task quotas bounded, refuses an obsolete target and lets managers discard canceled work', async t => {
  const { primary: ledger, doc, save, cancel } = await fixture(t);
  const submissions = Array.from({ length: 8 }, (_, index) => ledger.submit({ ...base, operationId: 'op-' + index }).receipt);
  assert.throws(() => ledger.submit({ ...base, operationId: 'over-capacity' }), { code: 'cloud-evidence-limit' });
  assert.equal(ledger.reviewCloudEvidenceProposal(owner, projectId, 1, submissions[0].id, { decision: 'decline' }, 'Owner').receipt.state, 'declined');
  const last = ledger.submit({ ...base, operationId: 'replacement' }).receipt;
  projectMaps(doc).files.get('main.tex').insert(0, '% Saved draft changed\n');
  assert.equal(save(1).headRevision, 2);
  assert.throws(() => ledger.reviewCloudEvidenceProposal(owner, projectId, 1, last.id,
    { decision: 'approve', expectedRevision: 1 }, 'Owner'), { code: 'revision-conflict', currentRevision: 2 });
  cancel();
  assert.throws(() => ledger.read(), { code: 'access-denied' });
  assert.throws(() => ledger.submit({ ...base, expectedRevision: 2 }), { code: 'access-denied' });
  assert.equal(ledger.reviewCloudEvidenceProposal(editor, projectId, 1, last.id, { decision: 'decline' }, 'Editor').receipt.state, 'declined');
});

test('places a shared worksheet only on its confirmed saved passage and rereads before opening its cells', async t => {
  const { primary: ledger, doc, scope } = await fixture(t);
  const event = ledger.db.prepare('SELECT event FROM latex_review_events WHERE project_id = ? AND event_id = 1').get(projectId);
  const thread = { id: 1, anchor: JSON.parse(event.event).anchor };
  const capability = { checkpointOwner: scope.checkpointOwner, historyId: randomUUID(), revision: 1 };
  const taskListeners = new Set();
  const subscribe = () => () => {};
  const checkpoint = { getCapability: () => capability, getHistoryIssue: () => null, hasSessionChanged: () => false, subscribe,
    subscribeAiTaskChange(listener) { taskListeners.add(listener); return () => taskListeners.delete(listener); } };
  let currentDigest = 'a'.repeat(64);
  const room = { project: { id: projectId, format: roomSnapshotFormat, role: 'editor' },
    connection: { checkpoint, getStatus: () => 'synced', subscribe },
    saver: { getState: () => ({ status: 'saved', revision: 1 }), getConfirmedSavedDigest: () => currentDigest, subscribe } };
  const record = { id: randomUUID(), kind: 'worksheet_range', audience: 'project-editors', projectId, taskId: 1, threadId: 1,
    path: 'Measurements.xlsx', revision: 1, snapshotId: randomUUID(), sha256: 'b'.repeat(64), projectionSha256: 'c'.repeat(64) };
  const detail = { receipt: record, cells: [{ address: 'D2', formula: 'SUM(E2:F2)', value: 10 }],
    savedHead: { snapshotId: record.snapshotId, revision: 1 } };
  const target = { page: 2, quote: threadText, rectangles: [[20, 30, 90, 40]] };
  const request = { room, doc, build: { project: snapshot(doc) }, capability, scope, record, thread, isActive: () => true,
    locate: async ({ range }) => {
      assert.deepEqual(range, { path: 'main.tex', from: 0, to: threadText.length, raw: threadText });
      return target;
    } };
  const signal = new AbortController().signal;
  const noProposalReads = () => assert.fail('Worksheet placement uses its own approved receipt');
  let reads = 0;
  const options = { readList: noProposalReads, readFiles: noProposalReads, async readWorksheet(actualScope, id) {
    assert.equal(actualScope, scope);
    assert.equal(id, record.id);
    reads++;
    return detail;
  } };
  const job = beginPassageEvidencePlacement(request, signal, () => {}, options);
  assert.deepEqual(await job.placement, { selectedId: record.id, records: [{ ...record, title: record.path }], target });
  assert.equal(reads, 1);
  assert.deepEqual(await job.readWorksheet(), detail);
  assert.equal(reads, 2);
  currentDigest = 'd'.repeat(64);
  assert.equal(await job.readWorksheet(), null);
  assert.equal(reads, 2);
  job.close();

  const wrongHead = beginPassageEvidencePlacement(request, signal, () => {}, {
    ...options, readWorksheet: async () => ({ ...detail, savedHead: { ...detail.savedHead, snapshotId: randomUUID() } }),
  });
  assert.equal(await wrongHead.placement, null);
  wrongHead.close();
  assert.equal(beginPassageEvidencePlacement({ ...request, record: { ...record, audience: undefined } }, signal, () => {}, options), null);
  assert.equal(beginPassageEvidencePlacement({ ...request, room: { ...room, project: { ...room.project, sharedAccess: true } } },
    signal, () => {}, options), null);

  const waiting = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const late = beginPassageEvidencePlacement(request, signal, () => {}, { ...options, readWorksheet: async () => {
    waiting.resolve();
    await reply.promise;
    return detail;
  } });
  await waiting.promise;
  for (const notify of taskListeners) notify(1);
  assert.equal(late.isCurrent(), false);
  reply.resolve();
  assert.equal(await late.placement, null);
  assert.equal(taskListeners.size, 0);
});
