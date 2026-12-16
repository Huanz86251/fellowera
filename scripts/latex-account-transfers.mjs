import { createHash, randomUUID } from 'node:crypto';
import { inspectTransferStore, transferProjectStore } from './latex-account-transfer-store.mjs';
import { retireTransferRights } from './latex-account-transfer-rights.mjs';

// One bounded slot per project. Keep the last response for retries, even if
// the browser loses the response as the original owner's permissions change.
export const projectTransferSchema = `
  CREATE TABLE IF NOT EXISTS latex_project_transfers (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE,
    id TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL,
    member_nonce BLOB NOT NULL,
    fingerprint TEXT NOT NULL,
    plan_digest TEXT NOT NULL,
    expires_ms INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('offered','accepted','cancelled','declined'))
  );
`;

const lifetime = 7 * 86400_000;
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fail = code => { throw Object.assign(new Error('The project transfer could not be confirmed.'), { code }); };
const keys = { preview: ['memberId'], offer: ['memberId', 'fingerprint'], accept: ['id', 'fingerprint'],
  cancel: ['id'], decline: ['id'] };
const patterns = { memberId: /^[a-zA-Z0-9_-]{43}$/u, fingerprint: /^[a-f0-9]{64}$/u, id: /^[0-9a-f-]{36}$/u };

function validateInput(input) {
  const action = input?.action;
  if (typeof action !== 'string' || !Object.hasOwn(keys, action) ||
      Object.keys(input).length !== keys[action].length + 1 ||
      keys[action].some(key => typeof input[key] !== 'string' || !patterns[key].test(input[key]))) fail('transfer-input');
}

export function prepareProjectTransfers(db, { transaction, withoutWriterWait, now, access, ...policy }) {
  const latest = db.prepare('SELECT * FROM latex_project_transfers WHERE project_id = ?');
  // One bounded lookup per signed page. The listing never reads manuscript bytes.
  const catalogRequests = db.prepare(`SELECT t.project_id AS id, t.expires_ms AS expiresAt,
    CASE WHEN t.owner_id = $actor THEN 'offered' ELSE 'incoming' END AS status
    FROM json_each($projects) page
    JOIN latex_project_transfers t ON t.project_id = page.value
    JOIN latex_projects p ON p.id = t.project_id AND p.owner_id = t.owner_id
    JOIN latex_project_member_grants g ON g.project_id = t.project_id AND g.account_id = t.recipient_id AND g.nonce = t.member_nonce
    JOIN latex_project_members m ON m.project_id = t.project_id AND m.account_id = t.recipient_id AND m.role = 'editor'
    WHERE t.state = 'offered' AND t.expires_ms > $time AND typeof(t.expires_ms) = 'integer'
      AND t.expires_ms BETWEEN 1 AND 8640000000000000
      AND $actor IN (t.owner_id, t.recipient_id)
    ORDER BY t.project_id`);
  const offeredProjects = (accountId, projectIds) => projectIds.length
    ? catalogRequests.all({ $actor: accountId, $time: now(), $projects: JSON.stringify(projectIds) })
    : [];
  const editor = db.prepare(`SELECT g.account_id FROM latex_project_member_grants g
    JOIN latex_project_members m USING(project_id, account_id)
    WHERE g.project_id = ? AND g.nonce = ? AND m.role = 'editor'`);
  const save = db.prepare(`INSERT INTO latex_project_transfers
    (project_id, id, owner_id, recipient_id, member_nonce, fingerprint, plan_digest, expires_ms, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'offered')
    ON CONFLICT(project_id) DO UPDATE SET id = excluded.id, owner_id = excluded.owner_id, recipient_id = excluded.recipient_id,
      member_nonce = excluded.member_nonce, fingerprint = excluded.fingerprint, plan_digest = excluded.plan_digest,
      expires_ms = excluded.expires_ms, state = 'offered'`);
  const finish = db.prepare('UPDATE latex_project_transfers SET state = ? WHERE project_id = ? AND id = ?');
  const active = (row, ownerId, time) => row?.state === 'offered' && row.expires_ms > time && row.owner_id === ownerId &&
    editor.get(row.project_id, row.member_nonce)?.account_id === row.recipient_id;

  function pendingFor(projectId, ownerId, time) {
    const row = latest.get(projectId);
    return active(row, ownerId, time) ? row : null;
  }

  function details(plan, side) {
    const usage = plan[side];
    return { revision: plan.revision, totalBytes: plan.totalBytes, afterBytes: usage.afterBytes,
      hasWorkingDraft: Boolean(plan.draftDigest),
      ...(plan.metering === 'legacy' && { separateBytes: plan.workingDraftBytes + plan.privateBytes }),
      ...(side === 'recipient' && { temporary: plan.state === 'temporary', temporaryChange: Boolean(usage.temporaryChange) }) };
  }

  function perform(principal, projectId, input) {
    const actor = principal.accountId;
    const { owner_id: ownerId, role } = access(actor, projectId);
    const isOwner = actor === ownerId;
    if (!isOwner && role !== 'editor') fail('access-denied');
    const time = now();
    const row = latest.get(projectId);
    const pending = active(row, ownerId, time);
    const action = input?.action;
    const request = { projectId };
    const matching = row && row.id === input?.id;
    const sender = row?.owner_id === actor;
    const receiver = row?.recipient_id === actor;
    if (action === 'cancel' || action === 'decline') {
      const state = action === 'cancel' ? 'cancelled' : 'declined';
      if (!matching || !(action === 'cancel' ? sender : receiver)) fail('transfer-changed');
      if (row.state !== state) {
        if (!pending) fail('transfer-changed');
        finish.run(state, projectId, row.id);
      }
      return { ...request, state, id: row.id };
    }
    if (action === 'accept') {
      if (!matching || !receiver || input.fingerprint !== row.fingerprint) fail('transfer-changed');
      if (isOwner && row.state === 'accepted') return { ...request, state: 'accepted', id: row.id };
      if (!pending) fail('transfer-changed');
    }
    if (!action) {
      if (!pending || !(sender || receiver)) return { ...request, state: isOwner ? 'available' : 'none' };
      if (sender) return { ...request, state: 'offered', id: row.id, other: row.recipient_id, expiresAt: row.expires_ms };
    }
    if (action === 'preview' || action === 'offer') {
      if (!isOwner) fail('access-denied');
      if (pending) {
        if (action === 'offer' && input.fingerprint === row.fingerprint &&
            Buffer.from(row.member_nonce).toString('base64url') === input.memberId) {
          return { ...request, state: 'offered', id: row.id, other: row.recipient_id, expiresAt: row.expires_ms };
        }
        fail('transfer-changed');
      }
      const nonce = Buffer.from(input.memberId, 'base64url');
      const recipientId = editor.get(projectId, nonce)?.account_id;
      if (!recipientId || recipientId === actor || nonce.toString('base64url') !== input.memberId) fail('transfer-changed');
      const plan = inspectTransferStore(db, { ...policy, projectId, ownerId, recipientId, now: time });
      const planDigest = digest(plan);
      // Bind approval to this membership and the previous slot. A withdrawn
      // offer cannot be recreated by retrying the old request.
      const fingerprint = digest([planDigest, input.memberId, row?.id]);
      if (action === 'preview') return { ...request, state: 'preview', other: recipientId, fingerprint, ...details(plan, 'owner') };
      if (fingerprint !== input.fingerprint) fail('transfer-changed');
      const id = randomUUID();
      save.run(projectId, id, ownerId, recipientId, nonce, fingerprint, planDigest, time + lifetime);
      return { ...request, state: 'offered', other: recipientId, id, expiresAt: time + lifetime };
    }
    const options = { ...policy, projectId, ownerId, recipientId: actor, now: time };
    const incoming = { ...request, state: 'incoming', id: row.id, other: ownerId, expiresAt: row.expires_ms };
    function verifyPlan(plan) {
      if (digest(plan) !== row.plan_digest) fail('transfer-changed');
    }
    if (!action) {
      try {
        const plan = inspectTransferStore(db, options);
        verifyPlan(plan);
        return { ...incoming, fingerprint: row.fingerprint, ...details(plan, 'recipient') };
      } catch (error) {
        // A stale or over-quota request can still be declined.
        if (!['transfer-changed', 'account-quota-limit', 'working-draft-limit', 'transfer-unsupported',
          'transfer-unavailable', 'transfer-storage-unavailable'].includes(error.code)) throw error;
        return { ...incoming, issue: error.code };
      }
    }
    transferProjectStore(db, { ...options, verifyPlan });
    retireTransferRights(db, options);
    finish.run('accepted', projectId, row.id);
    return { ...request, state: 'accepted', id: row.id };
  }

  return {
    catalogTransfers(accountId, projects) {
      if (policy.readOnly) return;
      const visible = projects.filter(row => row.format === 'yjs-v1' && ['owner', 'editor'].includes(row.role));
      const requests = offeredProjects(accountId, visible.map(({ id }) => id));
      const byId = new Map(requests.map(({ id, status }) => [id, status]));
      for (const project of visible) {
        const state = byId.get(project.id) ?? (project.role === 'owner' ? 'available' : undefined);
        if (state) project.transfer = state;
      }
    },
    readPendingProjectTransfers(accountId, projectIds) {
      return offeredProjects(accountId, projectIds).map(({ id, status, expiresAt }) => ({
        projectId: id, direction: status === 'offered' ? 'outgoing' : 'incoming', expiresAt,
      }));
    },
    projectTransfer(principal, projectId, input, ensureDurable) {
      if (policy.readOnly || !principal?.accountId || principal.projectId !== undefined) fail('access-denied');
      if (input !== undefined) validateInput(input);
      const actor = principal.accountId;
      const { owner_id: owner } = access(actor, projectId);
      const approving = input?.action === 'accept' || input === undefined;
      const needsDraft = approving ? pendingFor(projectId, owner, now())?.recipient_id === actor :
        ['preview', 'offer'].includes(input.action) && owner === actor;
      // Flush through the room's own authenticated writer before taking the
      // SQLite write lock. There is no asynchronous handoff before commit.
      if (needsDraft && !ensureDurable(projectId)) fail('working-draft-busy');
      return withoutWriterWait(() => transaction(input ? 'BEGIN IMMEDIATE' : 'BEGIN', () => perform(principal, projectId, input)));
    },
  };
}
