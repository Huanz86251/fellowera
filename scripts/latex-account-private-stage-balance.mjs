import { createHash, randomBytes } from 'node:crypto';
import { projectByteLimit, projectFileLimit } from '../src/latex/project.js';
import { privateStagePartMarkerDigest } from '../tools/latex-private-retirement-marker.mjs';
import { latexPrivateCreationPendingOwnerIndex, maxPendingOwnerStages, maxPendingServiceStages,
  preparePrivateStageClosureGuardCheck, preparePrivateStagePartOriginalPinCheck, privateStagePartOriginalPinColumns } from
  './latex-account-private-creation.mjs';
import { inspectClosedPrivateStagePart } from './latex-account-private-reclamation-report.mjs';
import { privateStagePartFingerprint } from './latex-account-private-stage-closure.mjs';
import { requireUnmanagedLatexMaintenance } from './latex-account-writer-lease.mjs';

const id = /^[A-Za-z0-9_-]{1,128}$/u;
const digest = /^[a-f0-9]{64}$/u;
const version = /^[A-Za-z0-9_.:-]{1,128}$/u;
const etag = /^[a-f0-9]{32}$/u;
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function privateStageBalanceReceiptFingerprint(receipt, original) {
  return original
    ? hash(['fellow-era/private-stage-balance-receipt/v2', receipt,
      [original.key, original.bytes, original.sha256, original.r2Version, original.etag]])
    : hash(['fellow-era/private-stage-balance-receipt/v1', receipt]);
}

export function privateStageBalanceAppliedChain(previous, objectId, receiptSha256, bytes) {
  return hash(['fellow-era/private-stage-balance-applied/v1', previous, objectId, receiptSha256, bytes]);
}

const held = reason => ({ status: 'held', reason });
const normalizeDefinition = sql => sql?.trim().replace(/^CREATE (TABLE|TRIGGER|INDEX) IF NOT EXISTS /u, 'CREATE $1 ')
  .replace(/;$/u, '').replace(/\s+/gu, ' ');
const requiredTables = ['latex_private_stage_balance_scope', 'latex_private_stage_balances', 'latex_private_stage_balance_receipts',
  'latex_private_stage_balance_owners', 'latex_private_creation_release_claims', 'latex_private_creation_release_receipts'];
const promotedOwnerIndex = `CREATE INDEX IF NOT EXISTS latex_private_creation_promoted_owner ON latex_private_creation_stages(owner_id, operation_id)
    WHERE promoted_project_id IS NOT NULL;`;
const balanceOwnerIndex = `CREATE INDEX IF NOT EXISTS latex_private_stage_balances_by_owner ON latex_private_stage_balances(owner_id, remaining_bytes);`;

const reserveBalance = `CREATE TRIGGER IF NOT EXISTS latex_private_stage_balance_reserve
  AFTER INSERT ON latex_private_creation_stages
  WHEN NEW.promoted_project_id IS NULL AND EXISTS (SELECT 1 FROM latex_private_stage_balance_scope)
  BEGIN
    INSERT INTO latex_private_stage_balances VALUES (NEW.id, NEW.owner_id, NEW.bytes);
  END;`;

const promoteBalance = `CREATE TRIGGER IF NOT EXISTS latex_private_stage_balance_promote
  AFTER UPDATE OF promoted_project_id ON latex_private_creation_stages
  WHEN OLD.promoted_project_id IS NULL AND NEW.promoted_project_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM latex_private_stage_balance_scope)
  BEGIN
    DELETE FROM latex_private_stage_balances WHERE stage_id = OLD.id;
    SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'private stage balance unavailable') END;
  END;`;

const preserveBalanceIdentity = `CREATE TRIGGER IF NOT EXISTS latex_private_stage_balance_preserve_identity
  BEFORE UPDATE OF id, owner_id, bytes, promoted_project_id ON latex_private_creation_stages
  WHEN EXISTS (SELECT 1 FROM latex_private_stage_balance_scope) AND
    (NEW.id IS NOT OLD.id OR NEW.owner_id IS NOT OLD.owner_id OR NEW.bytes IS NOT OLD.bytes OR
      (OLD.promoted_project_id IS NOT NULL AND NEW.promoted_project_id IS NOT OLD.promoted_project_id))
  BEGIN
    SELECT RAISE(ABORT, 'private stage balance identity changed');
  END;`;

const guards = [
  ['trigger', 'latex_private_stage_balance_reserve', 'latex_private_creation_stages', reserveBalance],
  ['trigger', 'latex_private_stage_balance_promote', 'latex_private_creation_stages', promoteBalance],
  ['trigger', 'latex_private_stage_balance_preserve_identity', 'latex_private_creation_stages', preserveBalanceIdentity],
  ['index', 'latex_private_creation_pending_owner', 'latex_private_creation_stages', latexPrivateCreationPendingOwnerIndex],
  ['index', 'latex_private_creation_promoted_owner', 'latex_private_creation_stages', promotedOwnerIndex],
  ['index', 'latex_private_stage_balances_by_owner', 'latex_private_stage_balances', balanceOwnerIndex],
].map(([type, name, table, sql]) => [type, name, table, normalizeDefinition(sql)]);

export const latexPrivateStageBalanceSchema = `
  CREATE TABLE IF NOT EXISTS latex_private_stage_balance_scope (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    namespace_sha256 TEXT NOT NULL CHECK(length(namespace_sha256) = 64 AND namespace_sha256 NOT GLOB '*[^a-f0-9]*'),
    enrollment_sha256 TEXT NOT NULL CHECK(length(enrollment_sha256) = 64 AND enrollment_sha256 NOT GLOB '*[^a-f0-9]*')
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_stage_balances (
    stage_id TEXT PRIMARY KEY REFERENCES latex_private_creation_stages(id),
    owner_id TEXT NOT NULL,
    remaining_bytes INTEGER NOT NULL CHECK(remaining_bytes BETWEEN 1 AND ${projectByteLimit})
  ) STRICT;
  ${balanceOwnerIndex}
  ${promotedOwnerIndex}
  CREATE TABLE IF NOT EXISTS latex_private_stage_balance_receipts (
    object_id TEXT PRIMARY KEY REFERENCES latex_private_creation_release_receipts(object_id),
    stage_id TEXT NOT NULL REFERENCES latex_private_creation_stages(id),
    receipt_sha256 TEXT NOT NULL CHECK(length(receipt_sha256) = 64 AND receipt_sha256 NOT GLOB '*[^a-f0-9]*')
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_private_stage_balance_owners (
    owner_id TEXT PRIMARY KEY,
    receipt_chain_sha256 TEXT NOT NULL CHECK(length(receipt_chain_sha256) = 64 AND receipt_chain_sha256 NOT GLOB '*[^a-f0-9]*')
  ) STRICT;
  ${reserveBalance}
  ${promoteBalance}
  ${preserveBalanceIdentity}
`;

const applicationOrderTable = 'latex_private_stage_balance_application_order';
const applicationOrderDefinitions = [
  ['table', applicationOrderTable, applicationOrderTable, `CREATE TABLE ${applicationOrderTable} (
    owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 128 AND owner_id NOT GLOB '*[^A-Za-z0-9_-]*'),
    ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}),
    object_id TEXT NOT NULL UNIQUE REFERENCES latex_private_stage_balance_receipts(object_id),
    PRIMARY KEY (owner_id, ordinal)
  ) STRICT, WITHOUT ROWID;`],
  ['trigger', 'latex_private_stage_balance_record_application', 'latex_private_stage_balance_receipts',
    `CREATE TRIGGER latex_private_stage_balance_record_application AFTER INSERT ON latex_private_stage_balance_receipts
    BEGIN
      INSERT INTO ${applicationOrderTable}
      SELECT stage.owner_id, coalesce((
        SELECT ordinal FROM ${applicationOrderTable} WHERE owner_id = stage.owner_id ORDER BY ordinal DESC LIMIT 1
      ), 0) + 1, NEW.object_id
      FROM latex_private_creation_stages AS stage
      JOIN latex_private_creation_parts AS part ON part.id = NEW.object_id AND part.stage_id = stage.id
      JOIN latex_private_creation_release_claims AS claim ON claim.object_id = part.id AND claim.stage_id = stage.id
      JOIN latex_private_stage_balance_scope AS scope ON scope.singleton = 1 AND scope.namespace_sha256 = claim.namespace_sha256
      WHERE stage.id = NEW.stage_id AND stage.promoted_project_id IS NULL;
      SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'private stage application order unavailable') END;
    END;`],
  ...['UPDATE', 'DELETE'].map(action => {
    const name = 'latex_private_stage_balance_order_' + action.toLowerCase();
    return ['trigger', name, applicationOrderTable, `CREATE TRIGGER ${name}
    BEFORE ${action} ON ${applicationOrderTable}
    BEGIN
      SELECT RAISE(ABORT, 'private stage application order is immutable');
    END;`];
  }),
];

function applicationOrderState(db) {
  const entry = db.prepare('SELECT type, tbl_name AS tableName, sql FROM main.sqlite_schema WHERE lower(name) = ?');
  const observed = applicationOrderDefinitions.map(([, name]) => entry.get(name));
  if (observed.every(value => value === undefined)) return 'legacy';
  return applicationOrderDefinitions.every(([type, , table, sql], i) => observed[i]?.type === type &&
    observed[i]?.tableName === table && normalizeDefinition(observed[i].sql) === normalizeDefinition(sql)) ? 'ordered' : 'held';
}

function inTransaction(db, mode, run) {
  if (db.isTransaction) throw new TypeError('Stage balances require a separate SQLite transaction.');
  db.exec(mode);
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

// Enrollment and receipt credit belong to the operator. The opted-in account store reads the projection.
export function preparePrivateStageBalance(db, { namespaceSha256 }) {
  if (!matches(namespaceSha256, digest)) throw new TypeError('Stage balances require an exact provider namespace.');
  const entry = db.prepare('SELECT sql, tbl_name AS tableName FROM main.sqlite_schema WHERE type = ? AND name = ?');
  const closureGuards = preparePrivateStageClosureGuardCheck(db);
  const originalPinned = preparePrivateStagePartOriginalPinCheck(db);
  function guarded() {
    return requiredTables.every(name => entry.get('table', name)) && closureGuards() && guards.every(([type, name, table, sql]) => {
      const actual = entry.get(type, name);
      return actual?.tableName === table && normalizeDefinition(actual.sql) === sql;
    });
  }
  function scope() {
    return db.prepare(`SELECT namespace_sha256 AS namespaceSha256, enrollment_sha256 AS enrollmentSha256
      FROM main.latex_private_stage_balance_scope WHERE singleton = 1`).get();
  }
  function ownerChain(ownerId) {
    return db.prepare('SELECT receipt_chain_sha256 AS sha256 FROM latex_private_stage_balance_owners WHERE owner_id = ?').get(ownerId);
  }

  function originalSchemaCovered() {
    const columns = privateStagePartOriginalPinColumns(db);
    return columns === 'legacy' || (columns === 'present' && originalPinned());
  }

  function enroll() {
    requireUnmanagedLatexMaintenance(db);
    return inTransaction(db, 'BEGIN IMMEDIATE', () => {
      if (!guarded() || !originalSchemaCovered()) return held('stage-balance-guards-unproven');
      const order = applicationOrderState(db);
      const current = scope();
      if (order === 'held' || (!current && order !== 'legacy')) return held('stage-balance-order-unproven');
      if (current) {
        return current.namespaceSha256 === namespaceSha256 && matches(current.enrollmentSha256, digest)
          ? { status: 'enrolled', replayed: true } : held('stage-balance-namespace-mismatch');
      }
      if (db.prepare('SELECT 1 FROM latex_private_stage_balances LIMIT 1').get() ||
          db.prepare('SELECT 1 FROM latex_private_stage_balance_receipts LIMIT 1').get() ||
          db.prepare('SELECT 1 FROM latex_private_stage_balance_owners LIMIT 1').get()) return held('stage-balance-cold-source-unproven');
      const stages = db.prepare(`SELECT id AS stageId, owner_id AS ownerId, bytes
        FROM latex_private_creation_stages INDEXED BY latex_private_creation_pending_owner
        WHERE promoted_project_id IS NULL LIMIT ?`).all(maxPendingServiceStages + 1);
      const counts = new Map();
      for (const { stageId, ownerId, bytes } of stages) {
        if (!matches(stageId, id) || !matches(ownerId, id) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > projectByteLimit) {
          return held('stage-balance-cold-source-unproven');
        }
        counts.set(ownerId, (counts.get(ownerId) ?? 0) + 1);
      }
      if (stages.length > maxPendingServiceStages || [...counts.values()].some(count => count > maxPendingOwnerStages)) {
        return held('stage-balance-cold-source-over-cap');
      }
      const add = db.prepare('INSERT INTO latex_private_stage_balances VALUES (?, ?, ?)');
      for (const { stageId, ownerId, bytes } of stages) add.run(stageId, ownerId, bytes);
      db.prepare('INSERT INTO latex_private_stage_balance_scope VALUES (1, ?, ?)').run(namespaceSha256, randomBytes(32).toString('hex'));
      // Existing enrollments keep their historical shape. Only a new ledger has a provably empty application history.
      db.exec(applicationOrderDefinitions.map(([, , , sql]) => sql).join('\n'));
      return { status: 'enrolled', replayed: false };
    });
  }

  function readable(ownerId) {
    if (!db.isTransaction || (ownerId !== undefined && !matches(ownerId, id))) {
      throw new TypeError('Stage balance reads require an active transaction and an optional exact owner.');
    }
    if (!guarded() || !originalSchemaCovered()) return null;
    const current = scope();
    return current?.namespaceSha256 === namespaceSha256 && matches(current.enrollmentSha256, digest) ? current : null;
  }

  function readPending(ownerId) {
    if (!readable(ownerId)) return null;
    const totals = ownerId === undefined
      ? db.prepare(`SELECT count(*) AS stages, coalesce(sum(remaining_bytes), 0) AS bytes FROM (
          SELECT remaining_bytes FROM latex_private_stage_balances LIMIT ?
        )`).get(maxPendingServiceStages + 1)
      : db.prepare(`SELECT count(*) AS stages, coalesce(sum(remaining_bytes), 0) AS bytes FROM (
          SELECT remaining_bytes FROM latex_private_stage_balances INDEXED BY latex_private_stage_balances_by_owner
          WHERE owner_id = ? LIMIT ?
        )`).get(ownerId, maxPendingOwnerStages + 1);
    return totals.stages <= (ownerId === undefined ? maxPendingServiceStages : maxPendingOwnerStages) ? { ...totals } : null;
  }

  function readOwnerStages(ownerId) {
    if (!matches(ownerId, id)) throw new TypeError('Stage enumeration requires an exact owner.');
    const current = readable(ownerId);
    if (!current) return null;
    const rows = db.prepare(`SELECT stage_id AS id, remaining_bytes AS bytes
      FROM latex_private_stage_balances INDEXED BY latex_private_stage_balances_by_owner WHERE owner_id = ? LIMIT ?`)
      .all(ownerId, maxPendingOwnerStages + 1);
    const chain = ownerChain(ownerId);
    if (rows.length > maxPendingOwnerStages || (chain && !matches(chain.sha256, digest))) return null;
    const stages = rows.map(stage => ({ ...stage })).sort((left, right) => left.id < right.id ? -1 : 1);
    return { stages, ledgerDigest: hash(['fellow-era/private-stage-balance-owner/v1', namespaceSha256, current.enrollmentSha256,
      ownerId, stages.map(({ id: stageId, bytes }) => [stageId, bytes]), chain?.sha256 ?? null]) };
  }

  const validOrderLimit = limit => Number.isSafeInteger(limit) && limit >= 1 && limit <= maxPendingOwnerStages * projectFileLimit;
  const unprovenOrder = () => held('stage-balance-order-unproven');
  function verifiedApplicationOrderState() {
    const state = applicationOrderState(db);
    if (state !== 'ordered') return state;
    const conflicts = db.prepare(`SELECT 1
      FROM main.latex_private_stage_balance_receipts AS receipt
      LEFT JOIN main.${applicationOrderTable} AS witness ON witness.object_id = receipt.object_id
      LEFT JOIN main.latex_private_creation_stages AS stage ON stage.id = receipt.stage_id
      LEFT JOIN main.latex_private_creation_parts AS part ON part.id = receipt.object_id AND part.stage_id = stage.id
      LEFT JOIN main.latex_private_creation_release_claims AS claim
        ON claim.object_id = part.id AND claim.stage_id = stage.id AND claim.namespace_sha256 = ?
      LEFT JOIN main.latex_private_creation_release_receipts AS marker ON marker.object_id = claim.object_id
      WHERE witness.object_id IS NULL OR stage.owner_id IS NOT witness.owner_id OR stage.promoted_project_id IS NOT NULL
        OR marker.object_id IS NULL LIMIT 1`).get(namespaceSha256);
    const orphaned = db.prepare(`SELECT 1 FROM main.${applicationOrderTable} AS witness
      WHERE NOT EXISTS (SELECT 1 FROM main.latex_private_stage_balance_receipts AS receipt WHERE receipt.object_id = witness.object_id)
        OR NOT EXISTS (SELECT 1 FROM main.latex_private_stage_balance_owners AS chain WHERE chain.owner_id = witness.owner_id)
      LIMIT 1`).get();
    const orphanedOwner = db.prepare(`SELECT 1 FROM main.latex_private_stage_balance_owners AS chain
      WHERE NOT EXISTS (SELECT 1 FROM main.${applicationOrderTable} AS witness WHERE witness.owner_id = chain.owner_id)
      LIMIT 1`).get();
    return conflicts || orphaned || orphanedOwner ? 'held' : 'ordered';
  }

  // For offline proof only. The ordinary quota reader uses the bounded live balance projection.
  function readAppliedOrder(ownerId, limit = projectFileLimit) {
    if (!matches(ownerId, id) || !validOrderLimit(limit)) {
      throw new TypeError('Stage application order requires an exact owner and bounded record count.');
    }
    if (!readable(ownerId)) return unprovenOrder();
    const state = verifiedApplicationOrderState();
    if (state === 'legacy') return { status: 'legacy' };
    if (state !== 'ordered') return unprovenOrder();
    const rows = db.prepare(`SELECT ordinal, object_id AS objectId FROM main.${applicationOrderTable}
      WHERE owner_id = ? ORDER BY ordinal LIMIT ?`).all(ownerId, limit + 1);
    if (rows.length > limit || rows.some(({ ordinal, objectId }, i) => ordinal !== i + 1 || !matches(objectId, id))) return unprovenOrder();
    return { status: 'ordered', objectIds: rows.map(({ objectId }) => objectId) };
  }

  // Recovery checks the relationships once for the whole archive, then bounds the ordinals per owner.
  function readAppliedOrders(ownerLimits) {
    if (!(ownerLimits instanceof Map) || ownerLimits.size < 1 || ownerLimits.size > maxPendingServiceStages) {
      throw new TypeError('Stage application orders require a bounded archive census.');
    }
    let total = 0;
    const objectIdsByOwner = new Map();
    for (const [ownerId, limit] of ownerLimits) {
      if (!matches(ownerId, id) || !validOrderLimit(limit)) {
        throw new TypeError('Stage application orders require exact owners and bounded record counts.');
      }
      total += limit;
      objectIdsByOwner.set(ownerId, []);
    }
    if (total > maxPendingServiceStages * projectFileLimit) {
      throw new TypeError('Stage application orders exceed the archive census bound.');
    }
    if (!readable()) return unprovenOrder();
    const state = verifiedApplicationOrderState();
    if (state === 'legacy') return { status: 'legacy' };
    if (state !== 'ordered') return unprovenOrder();
    const rows = db.prepare(`SELECT owner_id AS ownerId, ordinal, object_id AS objectId FROM main.${applicationOrderTable}
      ORDER BY owner_id, ordinal LIMIT ?`);
    for (const { ownerId, ordinal, objectId } of rows.iterate(total + 1)) {
      const ids = objectIdsByOwner.get(ownerId);
      if (!ids || ids.length >= ownerLimits.get(ownerId) || ordinal !== ids.length + 1 || !matches(objectId, id)) {
        return unprovenOrder();
      }
      ids.push(objectId);
    }
    return { status: 'ordered', objectIdsByOwner };
  }

  function pinnedOriginal({ objectId, key, bytes, sha256 }) {
    // Keep provider pins out of the ordered v1 receipt projection used by existing credit fingerprints.
    const columns = privateStagePartOriginalPinColumns(db);
    if (columns === 'legacy') return null;
    if (columns !== 'present') return undefined;
    const pin = db.prepare(`SELECT original_version AS r2Version, original_etag AS etag
      FROM latex_private_creation_release_claims WHERE object_id = ?`).get(objectId);
    if (pin?.r2Version === null && pin.etag === null) return null;
    if (!matches(pin?.r2Version, version) || !matches(pin?.etag, etag) || !originalPinned()) return undefined;
    return { key, bytes, sha256, r2Version: pin.r2Version, etag: pin.etag };
  }

  function inspect(request) {
    if (!guarded()) return held('stage-balance-guards-unproven');
    if (applicationOrderState(db) === 'held') return held('stage-balance-order-unproven');
    const enrollment = scope();
    if (enrollment?.namespaceSha256 !== namespaceSha256 || !matches(enrollment.enrollmentSha256, digest)) {
      return held('stage-balance-namespace-mismatch');
    }
    const item = inspectClosedPrivateStagePart(db, request);
    if (!item) return held('stage-balance-part-unproven');
    const receipt = db.prepare(`SELECT claim.stage_id AS stageId, claim.identity_sha256 AS identitySha256, claim.part_sha256 AS partSha256,
      claim.namespace_sha256 AS namespaceSha256, claim.attempt_id AS attemptId, claim.writer_sha256 AS writerSha256,
      claim.backup_sha256 AS backupSha256, claim.prepared_at AS preparedAt, receipt.marker_sha256 AS markerSha256,
      receipt.marker_version AS markerVersion, receipt.marker_etag AS markerEtag, receipt.confirmed_at AS confirmedAt
      FROM latex_private_creation_release_receipts AS receipt JOIN latex_private_creation_release_claims AS claim USING(object_id)
      WHERE receipt.object_id = ?`).get(request.objectId);
    if (!receipt || receipt.stageId !== request.stageId || receipt.identitySha256 !== request.identitySha256 ||
        receipt.partSha256 !== privateStagePartFingerprint(item) || receipt.namespaceSha256 !== namespaceSha256 || receipt.attemptId !== request.attemptId ||
        ![receipt.writerSha256, receipt.backupSha256, receipt.markerSha256].every(value => matches(value, digest)) ||
        !matches(receipt.markerVersion, version) || !matches(receipt.markerEtag, etag) ||
        !time(receipt.preparedAt) || receipt.preparedAt < item.closedAt || receipt.preparedAt <= item.source.expiresAt ||
        !time(receipt.confirmedAt) || receipt.confirmedAt < receipt.preparedAt) return held('stage-balance-receipt-unproven');
    const original = pinnedOriginal(item.object);
    if (original === undefined || original?.r2Version === receipt.markerVersion) return held('stage-balance-receipt-unproven');
    const fingerprint = privateStageBalanceReceiptFingerprint(receipt, original);
    return { status: 'candidate', receipt, item, original, fingerprint,
      enrollmentSha256: enrollment.enrollmentSha256 };
  }

  async function applyConfirmed({ stageId, objectId, identitySha256, attemptId }, authorize) {
    requireUnmanagedLatexMaintenance(db);
    if (![stageId, objectId, attemptId].every(value => matches(value, id)) || !matches(identitySha256, digest) ||
        (authorize !== undefined && typeof authorize !== 'function')) {
      throw new TypeError('Stage balances require an exact confirmed part, stage, closure and attempt.');
    }
    const request = { stageId, objectId, identitySha256, attemptId };
    const before = inTransaction(db, 'BEGIN', () => inspect(request));
    if (before.status !== 'candidate') return before;
    const marker = await privateStagePartMarkerDigest({ stageId, identitySha256, attemptId,
      partSha256: before.receipt.partSha256, object: before.item.object,
      ...(before.original && { original: before.original, namespaceSha256 }) });
    if (marker !== before.receipt.markerSha256) return held('stage-balance-receipt-unproven');

    return inTransaction(db, 'BEGIN IMMEDIATE', () => {
      const current = inspect(request);
      if (current.status !== 'candidate') return current;
      if (current.fingerprint !== before.fingerprint || current.enrollmentSha256 !== before.enrollmentSha256) {
        return held('stage-balance-receipt-changed');
      }
      if (authorize && authorize() !== true) return held('stage-balance-current-boundary-unverified');
      const existing = db.prepare(`SELECT stage_id AS stageId, receipt_sha256 AS fingerprint
        FROM latex_private_stage_balance_receipts WHERE object_id = ?`).get(objectId);
      const { bytes } = current.item.object;
      if (existing) {
        return existing.stageId === stageId && existing.fingerprint === current.fingerprint
          ? { status: 'applied', releasedBytes: bytes, replayed: true } : held('stage-balance-receipt-changed');
      }
      const balance = db.prepare('SELECT owner_id AS ownerId, remaining_bytes AS bytes FROM latex_private_stage_balances WHERE stage_id = ?')
        .get(stageId);
      if (balance?.ownerId !== current.item.source.ownerId || balance.bytes < bytes) return held('stage-balance-source-unproven');
      const chain = ownerChain(balance.ownerId);
      if (chain && !matches(chain.sha256, digest)) return held('stage-balance-source-unproven');
      db.prepare('INSERT INTO latex_private_stage_balance_receipts VALUES (?, ?, ?)').run(objectId, stageId, current.fingerprint);
      if (balance.bytes === bytes) db.prepare('DELETE FROM latex_private_stage_balances WHERE stage_id = ?').run(stageId);
      else db.prepare('UPDATE latex_private_stage_balances SET remaining_bytes = remaining_bytes - ? WHERE stage_id = ?').run(bytes, stageId);
      const next = privateStageBalanceAppliedChain(chain?.sha256 ?? null, objectId, current.fingerprint, bytes);
      db.prepare(`INSERT INTO latex_private_stage_balance_owners VALUES (?, ?)
        ON CONFLICT(owner_id) DO UPDATE SET receipt_chain_sha256 = excluded.receipt_chain_sha256`).run(balance.ownerId, next);
      return { status: 'applied', releasedBytes: bytes, replayed: false };
    });
  }

  return Object.freeze({ namespaceSha256, enroll, readEnrollment: readable, readPending, readOwnerStages,
    readAppliedOrder, readAppliedOrders, applyConfirmed });
}
