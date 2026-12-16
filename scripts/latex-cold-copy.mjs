import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { maxRoomUpdateBytes, roomSnapshotFormat } from './latex-cloud-store.mjs';

const coldCopyState = `
  SELECT project.owner_id AS ownerId, project.revision, head.id AS snapshotId, head.revision AS snapshotRevision,
    head.digest, head.byte_length AS byteLength, head.format, draft.project_id IS NOT NULL AS hasWorkingDraft
  FROM latex_projects AS project
  JOIN latex_snapshots AS head ON head.id = project.head_snapshot_id AND head.project_id = project.id
    AND head.payload IS NOT NULL
  LEFT JOIN latex_working_drafts AS draft ON draft.project_id = project.id
  WHERE project.id = ?
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

async function checkCopy(chunks, expected) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) fail('cold-copy-mismatch');
    bytes += chunk.byteLength;
    if (bytes > expected.byteLength) fail('cold-copy-mismatch');
    hash.update(chunk);
  }
  if (bytes !== expected.byteLength || hash.digest('hex') !== expected.digest) fail('cold-copy-mismatch');
}

export async function verifyLatexColdCopy({ database, projectId, expectedRevision, readCopy }) {
  if (typeof projectId !== 'string' || !projectId || !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 1 || typeof readCopy !== 'function') fail('cold-copy-input');
  const db = new DatabaseSync(resolve(database), { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF;');
    const readState = db.prepare(coldCopyState);
    const initial = readState.get(projectId);
    if (!initial || initial.format !== roomSnapshotFormat || !Number.isSafeInteger(initial.byteLength) ||
        initial.byteLength < 1 || initial.byteLength > maxRoomUpdateBytes) fail('cold-copy-unavailable');
    if (initial.revision !== expectedRevision) fail('cold-copy-revision-conflict');
    if (initial.hasWorkingDraft) fail('cold-copy-working-draft');

    await checkCopy(await readCopy(initial.byteLength), initial);
    // A fresh statement sees commits made while the object was being read.
    if (!isDeepStrictEqual(initial, readState.get(projectId))) fail('cold-copy-state-changed');

    const { revision, snapshotId, snapshotRevision, digest, byteLength, format } = initial;
    return { projectId, revision, snapshotId, snapshotRevision, digest, byteLength, format };
  } finally { db.close(); }
}

async function* readSnapshotFile(path, expectedBytes) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== expectedBytes) fail('cold-copy-mismatch');
    // Allow one extra byte so growth during the read is rejected as well.
    yield* file.createReadStream({ start: 0, end: expectedBytes, autoClose: false });
  } finally { await file.close(); }
}

async function main(args) {
  const { values } = parseArgs({ args, options: {
    database: { type: 'string' }, project: { type: 'string' }, revision: { type: 'string' },
    'snapshot-file': { type: 'string' },
  } });
  const { database, project, revision, 'snapshot-file': file } = values;
  if (!database || !file || !/^[1-9][0-9]*$/u.test(revision ?? '')) fail('cold-copy-input');
  const proof = await verifyLatexColdCopy({ database, projectId: project, expectedRevision: Number(revision),
    readCopy: (bytes) => readSnapshotFile(file, bytes) });
  console.log(JSON.stringify(proof));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    console.error(JSON.stringify({ error: error.code ?? 'cold-copy-verification-failed' }));
    process.exitCode = 1;
  }
}
