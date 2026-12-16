import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const sha256 = value => createHash('sha256').update(value).digest();
// The first archive format encodes bodies of up to 4,000 UTF-16 code units.
const bodyUnits = 4_000;
const bodyBytes = bodyUnits * 3;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const reviewEventRows = 'temp.fellowera_review_event_rows';
const metadataColumns = 'project_id, event_id, owner_id, actor_id, operation_id, digest, thread_id, type, byte_length';

function unavailable() {
  return Object.assign(new Error('Stored review archive is unavailable.'), { code: 'review-archive-unavailable' });
}

export function reviewArchiveLayout(db) {
  const columns = new Set(db.prepare('PRAGMA main.table_info(latex_review_events)').all().map(({ name }) => name));
  const active = columns.has('event_frame');
  if (columns.size && (active === columns.has('event') ||
      active !== columns.has('archive_body') || active !== columns.has('archive_event_sha256'))) throw unavailable();
  return { active, column: active ? 'event_frame' : 'event' };
}

function canonicalEvent(frame, packed, expected) {
  if (packed === null && expected === null) return frame;
  if (typeof frame !== 'string' || !(expected instanceof Uint8Array) || expected.length !== 32) throw unavailable();
  let event = frame;
  if (packed !== null) {
    if (!(packed instanceof Uint8Array) || packed.length < 1 || packed.length > bodyBytes) throw unavailable();
    try {
      const fields = JSON.parse(frame);
      const { buffer, engine } = inflateRawSync(packed, { maxOutputLength: bodyBytes, info: true });
      const body = utf8.decode(buffer);
      if (!fields || fields.body !== null || !body.length || body.length > bodyUnits || engine.bytesWritten !== packed.byteLength) throw unavailable();
      fields.body = body;
      event = JSON.stringify(fields);
    } catch { throw unavailable(); }
  }
  if (!sha256(event).equals(expected)) throw unavailable();
  return event;
}

export function packArchivedReviewEvent(event) {
  const digest = sha256(event);
  const fields = JSON.parse(event);
  const { body } = fields;
  // Older receipts can have a different JSON encoding. Keep those exact bytes inline.
  if (typeof body === 'string' && body.length > 0 && body.length <= bodyUnits && body.isWellFormed() &&
      JSON.stringify(fields) === event) {
    const packed = deflateRawSync(Buffer.from(body));
    fields.body = null;
    const frame = JSON.stringify(fields);
    if (Buffer.byteLength(frame) + packed.byteLength < Buffer.byteLength(event)) return { frame, packed, digest };
  }
  return { frame: event, packed: null, digest };
}

export function installReviewEventProjection(db) {
  const { active, column } = reviewArchiveLayout(db);
  if (active) db.function('latex_archived_review_event', { deterministic: true }, canonicalEvent);
  const value = active ? `CASE WHEN archive_event_sha256 IS NULL AND archive_body IS NULL THEN ${column}
    ELSE latex_archived_review_event(${column}, archive_body, archive_event_sha256) END` : column;
  // The explicitly qualified projection never shadows an Account table.
  db.exec(`CREATE VIEW ${reviewEventRows} AS SELECT ${metadataColumns}, ${column} AS event_frame, ${value} AS event
    FROM main.latex_review_events`);
  return { active, column };
}

export function* readCanonicalReviewRows(db, projectId, { active, column } = reviewArchiveLayout(db)) {
  const rows = db.prepare(`SELECT ${metadataColumns}, ${column} AS event${active ? ', archive_body, archive_event_sha256' : ''}
    FROM main.latex_review_events WHERE project_id = ? ORDER BY event_id`);
  for (const { archive_body = null, archive_event_sha256 = null, ...row } of rows.iterate(projectId)) {
    row.event = canonicalEvent(row.event, archive_body, archive_event_sha256);
    yield row;
  }
}

export function* readArchivedReviewFrames(db) {
  if (!reviewArchiveLayout(db).active) return;
  const frames = db.prepare(`SELECT project_id, event_id, event_frame, archive_body, archive_event_sha256
    FROM main.latex_review_events WHERE archive_event_sha256 IS NOT NULL OR archive_body IS NOT NULL
    ORDER BY project_id, event_id`);
  for (const { project_id: projectId, event_id: eventId, event_frame: frame, archive_body: body,
    archive_event_sha256: digest } of frames.iterate()) {
    yield { projectId, eventId, event: canonicalEvent(frame, body, digest) };
  }
}

export function activateReviewArchiveLayout(db) {
  if (!db.isTransaction) throw new TypeError('Review archiving requires a writer transaction.');
  if (reviewArchiveLayout(db).active) return;
  // Previous Account binaries cannot prepare their event queries until rehydration.
  db.exec(`ALTER TABLE main.latex_review_events RENAME COLUMN event TO event_frame;
    ALTER TABLE main.latex_review_events ADD COLUMN archive_body BLOB;
    ALTER TABLE main.latex_review_events ADD COLUMN archive_event_sha256 BLOB;
    DROP INDEX main.latex_review_events_owner;
    CREATE INDEX main.latex_review_events_owner ON latex_review_events(owner_id, byte_length)
      WHERE archive_event_sha256 IS NULL;`);
}

export function rehydrateReviewArchiveLayout(db) {
  if (!db.isTransaction) throw new TypeError('Review archive rehydration requires a writer transaction.');
  if (!reviewArchiveLayout(db).active) return 0;
  const restore = db.prepare('UPDATE main.latex_review_events SET event_frame = ? WHERE project_id = ? AND event_id = ?');
  let events = 0;
  for (const { projectId, eventId, event } of readArchivedReviewFrames(db)) {
    restore.run(event, projectId, eventId);
    events++;
  }
  db.exec(`DROP INDEX main.latex_review_events_owner;
    ALTER TABLE main.latex_review_events DROP COLUMN archive_body;
    ALTER TABLE main.latex_review_events DROP COLUMN archive_event_sha256;
    ALTER TABLE main.latex_review_events RENAME COLUMN event_frame TO event;
    CREATE INDEX main.latex_review_events_owner ON latex_review_events(owner_id, byte_length);`);
  return events;
}
