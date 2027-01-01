import { sharedCapacity } from './latex-account-capacity.mjs';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

const lifetime = 7 * 24 * 60 * 60 * 1000;
const emailRetryWindow = 20 * 60 * 60 * 1000;
const pendingLimit = 30;
const recipientInboxLimit = 30;
const projectLimit = 300;
const ownerLimit = 1_500;
const serviceLimit = 15_000;
const tokenPrefix = 'fe_invite_';
const tokenPattern = /^fe_invite_[A-Za-z0-9_-]{43}$/u;
const invitationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const roles = new Set(['editor', 'viewer', 'commenter']);

export const invitationSchema = `
  CREATE TABLE IF NOT EXISTS latex_project_invitation_key (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    secret BLOB NOT NULL CHECK (length(secret) = 32)
  );
  CREATE TABLE IF NOT EXISTS latex_project_invitations (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    issuer_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_ms INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
    accepted_by TEXT,
    accepted_role TEXT CHECK (accepted_role IN ('owner', 'editor', 'viewer')),
    accepted_status TEXT CHECK (accepted_status IN ('joined', 'already-member')),
    CHECK ((accepted_by IS NULL AND accepted_role IS NULL AND accepted_status IS NULL) OR
      (accepted_by IS NOT NULL AND accepted_role IS NOT NULL AND accepted_status IS NOT NULL)),
    UNIQUE (project_id, issuer_id, operation_id)
  );
  CREATE INDEX IF NOT EXISTS latex_project_invite_project_expiry ON latex_project_invitations(project_id, expires_ms);
  CREATE INDEX IF NOT EXISTS latex_project_invite_issuer_expiry ON latex_project_invitations(issuer_id, expires_ms);
  CREATE INDEX IF NOT EXISTS latex_project_invite_expiry ON latex_project_invitations(expires_ms);
  DROP INDEX IF EXISTS latex_project_invite_by_issuer;
  CREATE INDEX IF NOT EXISTS latex_project_invite_pending ON latex_project_invitations(project_id, expires_ms)
    WHERE revoked = 0 AND accepted_by IS NULL;
  CREATE INDEX IF NOT EXISTS latex_project_invite_recipient ON latex_project_invitations(email, expires_ms, id)
    WHERE revoked = 0 AND accepted_by IS NULL;
  CREATE TABLE IF NOT EXISTS latex_project_invitation_emails (
    invitation_id TEXT PRIMARY KEY REFERENCES latex_project_invitations(id) ON DELETE CASCADE,
    request_digest TEXT NOT NULL,
    first_attempt_ms INTEGER NOT NULL,
    sent_ms INTEGER CHECK (sent_ms >= first_attempt_ms),
    delivery_locale TEXT NOT NULL DEFAULT 'en',
    delivery_context TEXT
  );
  CREATE TRIGGER IF NOT EXISTS latex_project_invite_revoke_on_transfer
  AFTER UPDATE OF owner_id ON latex_projects WHEN OLD.owner_id <> NEW.owner_id
  BEGIN
    UPDATE latex_project_invitations SET revoked = 1
      WHERE project_id = NEW.id AND revoked = 0 AND accepted_by IS NULL;
  END;
`;

export function normalizeInvitationEmail(value) {
  if (typeof value !== 'string' || value.length > 254) return null;
  const address = value.trim();
  if (!/^[\x21-\x7e]+$/u.test(address)) return null;
  const email = address.toLowerCase();
  const parts = email.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (local.length > 64 || !/^[a-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[a-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/u.test(local)) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))) return null;
  return email;
}

function fail(code) { throw Object.assign(new Error(code), { code }); }

function exactInput(input, keys) {
  return input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === keys.length &&
    keys.every(key => Object.hasOwn(input, key));
}

function contextLabel(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const label = value.trim();
  return label.length && label.length <= 120 ? label : null;
}

export function projectInvitationContext(value) {
  const { role, projectTitle, inviterName } = value ?? {};
  if (!roles.has(role)) return null;
  const title = contextLabel(projectTitle);
  const name = contextLabel(inviterName);
  return { role, ...(title && { projectTitle: title }), ...(name && { inviterName: name }) };
}

export function projectInvitationEmailContext(value) {
  const context = projectInvitationContext(value);
  if (!context || value.messageVersion !== 2) return context;
  const { expiresAt } = value;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0 || !Number.isFinite(new Date(expiresAt).getTime())) return context;
  return { ...context, messageVersion: 2, expiresAt };
}

function validToken(token) {
  if (typeof token !== 'string' || !tokenPattern.test(token)) return false;
  const encoded = token.slice(tokenPrefix.length);
  return Buffer.from(encoded, 'base64url').toString('base64url') === encoded;
}

const tokenHash = token => createHash('sha256').update(token).digest('hex');
const makeToken = (secret, id) => tokenPrefix + createHmac('sha256', secret)
  .update('strata/latex/project-invitation/v1\0').update(id).digest('base64url');

// These reads run in the login transaction, including the final check before issuing a session.
export function prepareLatexInvitationLogin(db, { commenterInvitationsEnabled = false } = {}) {
  const active = `SELECT invitation.id, invitation.email, invitation.expires_ms AS expiresAt
    FROM latex_project_invitations AS invitation JOIN latex_projects AS project
      ON project.id = invitation.project_id AND project.owner_id = invitation.issuer_id
    WHERE invitation.revoked = 0 AND invitation.accepted_by IS NULL AND invitation.expires_ms > ?
      ${commenterInvitationsEnabled ? '' : "AND invitation.role <> 'commenter'"}`;
  const byToken = db.prepare(active + ' AND invitation.token_hash = ?');
  const byId = db.prepare(active + ' AND invitation.id = ?');
  return {
    byToken(token, time) {
      if (!validToken(token)) fail('invite-input');
      const invitation = byToken.get(time, tokenHash(token));
      if (!invitation) fail('invite-unavailable');
      return invitation;
    },
    byId(id, time) { return byId.get(time, id); },
  };
}

export function prepareLatexProjectInvitations(db, {
  transaction, access, projectFor, projectById, projectHeadCatalog, insertMember, now, commenterInvitationsEnabled = false,
}) {
  const invitationCapacity = sharedCapacity('Project invitations', serviceLimit);
  const key = db.prepare('SELECT secret FROM latex_project_invitation_key WHERE id = 1');
  const addKey = db.prepare('INSERT INTO latex_project_invitation_key VALUES (1, ?)');
  const pending = db.prepare(`SELECT invitation.*, delivery.sent_ms FROM latex_project_invitations AS invitation
    LEFT JOIN latex_project_invitation_emails AS delivery ON delivery.invitation_id = invitation.id
    WHERE project_id = ? AND revoked = 0 AND accepted_by IS NULL AND expires_ms > ? ORDER BY expires_ms, id`);
  // A reserved send makes an invitation discoverable even when submission is still unconfirmed.
  const recipientInbox = db.prepare(`SELECT invitation.id, invitation.project_id, invitation.issuer_id,
    invitation.role, invitation.expires_ms, project.head_snapshot_id FROM latex_project_invitations AS invitation
    JOIN latex_project_invitation_emails AS delivery ON delivery.invitation_id = invitation.id
    JOIN latex_projects AS project ON project.id = invitation.project_id AND project.owner_id = invitation.issuer_id
    WHERE invitation.email = ? AND invitation.revoked = 0 AND invitation.accepted_by IS NULL AND invitation.expires_ms > ?
    ORDER BY invitation.expires_ms, invitation.id LIMIT ?`);
  const recipientById = db.prepare(`SELECT invitation.* FROM latex_project_invitations AS invitation
    JOIN latex_project_invitation_emails AS delivery ON delivery.invitation_id = invitation.id
    WHERE invitation.id = ? AND invitation.email = ?`);
  // The standalone cloud store can be opened before account tables exist.
  // Match accountMailboxes, including the precedence of a verified address.
  const hasClosure = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'latex_account_closure_requests'");
  function mailboxClosing(email) {
    return hasClosure.get() && db.prepare(`SELECT 1 FROM latex_account_closure_requests
      WHERE withdrawn_at IS NULL AND finalized_at IS NULL AND account_id IN (
        SELECT account_id FROM latex_account_verified_emails WHERE email = ?1
        UNION SELECT account_id FROM latex_account_google_emails WHERE email = ?1
          AND NOT EXISTS (SELECT 1 FROM latex_account_verified_emails WHERE email = ?1)
      ) LIMIT 1`).get(email);
  }
  const previous = db.prepare(`SELECT * FROM latex_project_invitations
    WHERE project_id = ? AND issuer_id = ? AND operation_id = ?`);
  const byHash = db.prepare('SELECT * FROM latex_project_invitations WHERE token_hash = ?');
  const insert = db.prepare(`INSERT INTO latex_project_invitations (id, project_id, issuer_id, operation_id, email, role, token_hash, expires_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const revoke = db.prepare(`UPDATE latex_project_invitations SET revoked = 1
    WHERE project_id = ? AND id = ? AND revoked = 0 AND accepted_by IS NULL`);
  const accept = db.prepare('UPDATE latex_project_invitations SET accepted_by = ?, accepted_role = ?, accepted_status = ? WHERE id = ?');
  // Count issued invitations through their original expiry, even when accepted or revoked.
  // Keep historical rows available for exact operation retries.
  const projectUsage = db.prepare('SELECT count(*) AS total FROM latex_project_invitations WHERE project_id = ? AND expires_ms > ?');
  const ownerUsage = db.prepare('SELECT count(*) AS total FROM latex_project_invitations WHERE issuer_id = ? AND expires_ms > ?');
  const serviceUsage = db.prepare('SELECT count(*) AS total FROM latex_project_invitations WHERE expires_ms > ?');
  const emailInvite = db.prepare(`SELECT invitation.*, delivery.request_digest, delivery.first_attempt_ms, delivery.sent_ms,
    delivery.delivery_locale, delivery.delivery_context
    FROM latex_project_invitations AS invitation LEFT JOIN latex_project_invitation_emails AS delivery ON delivery.invitation_id = invitation.id
    WHERE project_id = ? AND id = ? AND revoked = 0 AND accepted_by IS NULL AND expires_ms > ?`);
  const firstEmailAttempt = db.prepare(`INSERT INTO latex_project_invitation_emails
    (invitation_id, request_digest, first_attempt_ms, delivery_locale, delivery_context) VALUES (?, ?, ?, ?, ?)`);
  const emailReceipt = db.prepare(`UPDATE latex_project_invitation_emails SET sent_ms = COALESCE(sent_ms, MAX(first_attempt_ms, ?))
    WHERE invitation_id = ? RETURNING sent_ms AS sentAt`);

  function requireOwner(principal, projectId) {
    const { accountId } = principal;
    const project = access(accountId, projectId);
    if (project.owner_id !== accountId) fail('invite-owner-required');
    return project;
  }

  function readRow(row, secret) {
    return { id: row.id, email: row.email, role: row.role, expiresAt: row.expires_ms, token: makeToken(secret, row.id),
      ...(row.sent_ms != null && { emailSentAt: row.sent_ms }) };
  }

  function pendingEmailInvitation(projectId, invitationId, time) {
    const row = emailInvite.get(projectId, invitationId, time);
    if (!row) fail('invite-unavailable');
    return row;
  }

  function invitedRecipient(findInvitation, verifySession) {
    const session = verifySession();
    if (!session) fail('invite-sign-in-required');
    const { accountId, verifiedEmail } = session;
    const row = findInvitation(verifiedEmail);
    if (!row || row.revoked || row.expires_ms <= now() || row.accepted_by && row.accepted_by !== accountId) fail('invite-unavailable');
    const project = projectById.get(row.project_id);
    if (!project || !row.accepted_by && project.owner_id !== row.issuer_id) fail('invite-unavailable');
    if (!verifiedEmail) fail('invite-email-unverified');
    if (verifiedEmail !== row.email) fail('invite-email-mismatch');
    const membership = projectFor(accountId, row.project_id);
    if (row.accepted_by && !membership) fail('invite-unavailable');
    if (!row.accepted_by && row.role === 'commenter' && !commenterInvitationsEnabled) fail('invite-unavailable');
    return { row, project, accountId, membership };
  }

  function consumeInvitation(findInvitation, verifySession, onConsumed, beforeEditorJoin) {
    // A signed-in guest may still be editing through a link in another tab.
    // Saving needs its own transaction. Check the recipient before touching a
    // draft, then check the invitation again under the membership write lock.
    let prepared;
    if (beforeEditorJoin) {
      const { row, accountId, membership } = transaction('BEGIN', () => invitedRecipient(findInvitation, verifySession));
      if (!membership && row.role === 'editor') {
        beforeEditorJoin(row.project_id, accountId);
        prepared = { projectId: row.project_id, accountId };
      }
    }
    let consumed = false;
    const receipt = transaction('BEGIN IMMEDIATE', () => {
      const { row, accountId, membership } = invitedRecipient(findInvitation, verifySession);
      const projectId = row.project_id;
      if (row.accepted_by) return { projectId, role: row.accepted_role, status: row.accepted_status };
      const role = membership ? (membership.owner_id === accountId ? 'owner' : membership.role) : row.role;
      const status = membership ? 'already-member' : 'joined';
      if (!membership && role === 'editor' && beforeEditorJoin &&
          (prepared?.projectId !== projectId || prepared.accountId !== accountId)) fail('invite-unavailable');
      if (!membership) insertMember.run(projectId, accountId, role);
      accept.run(accountId, role, status, row.id);
      consumed = true;
      return { projectId, role, status };
    });
    if (consumed) onConsumed?.(receipt.projectId);
    return receipt;
  }

  function commenterEmailUnavailable(row, supportsCommenterInvitations) {
    return row.role === 'commenter' && (!commenterInvitationsEnabled || supportsCommenterInvitations !== true);
  }

  return {
    listProjectInvitations(principal, projectId) {
      return transaction('BEGIN', () => {
        requireOwner(principal, projectId);
        const rows = pending.all(projectId, now());
        const secret = key.get()?.secret;
        return { invitations: rows.map(row => readRow(row, secret)),
          ...(commenterInvitationsEnabled && { commenterInvitationsEnabled: true }),
        };
      });
    },

    listRecipientInvitations(verifySession) {
      return transaction('BEGIN', () => {
        const session = verifySession();
        if (!session) fail('invite-sign-in-required');
        if (!session.verifiedEmail) return { status: 'verification-required', items: [], hasMore: false };
        const rows = recipientInbox.all(session.verifiedEmail, now(), recipientInboxLimit + 1);
        const items = rows.slice(0, recipientInboxLimit).map(row => ({
          id: row.id, role: row.role, expiresAt: row.expires_ms, issuerId: row.issuer_id,
          projectTitle: projectHeadCatalog.get(row.head_snapshot_id, row.project_id)?.title,
        }));
        return { status: 'ready', items, hasMore: rows.length > recipientInboxLimit };
      });
    },

    createProjectInvitation(principal, projectId, operationId, input) {
      const email = exactInput(input, ['email', 'role']) && normalizeInvitationEmail(input.email);
      if (!email || !roles.has(input.role) || (input.role === 'commenter' && !commenterInvitationsEnabled)) fail('invite-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const { owner_id: issuer } = requireOwner(principal, projectId);
        if (mailboxClosing(email)) fail('invite-unavailable');
        const existing = previous.get(projectId, issuer, operationId);
        if (existing) {
          if (email !== existing.email || input.role !== existing.role) fail('operation-conflict');
          return readRow(existing, key.get()?.secret);
        }
        const time = Math.trunc(now());
        const unused = pending.all(projectId, time);
        if (unused.some(row => row.email === email)) fail('invite-already-pending');
        if (unused.length >= pendingLimit || projectUsage.get(projectId, time).total >= projectLimit) fail('invite-capacity');
        const issued = ownerUsage.get(issuer, time).total;
        if (issued >= ownerLimit) fail('invite-owner-capacity');
        if (!invitationCapacity(serviceUsage.get(time).total, 1, issued < pendingLimit)) fail('invite-service-capacity');
        let secret = key.get()?.secret;
        if (!secret) {
          secret = randomBytes(32);
          addKey.run(secret);
        }
        const row = { id: randomUUID(), email, role: input.role, expires_ms: time + lifetime };
        const receipt = readRow(row, secret);
        insert.run(row.id, projectId, issuer, operationId, email, input.role, tokenHash(receipt.token), row.expires_ms);
        return receipt;
      });
    },

    revokeProjectInvitation(principal, projectId, invitationId) {
      return transaction('BEGIN IMMEDIATE', () => {
        requireOwner(principal, projectId);
        revoke.run(projectId, invitationId);
      });
    },

    readProjectInvitationEmailReceipt(principal, projectId, invitationId, supportsCommenterInvitations = false) {
      return transaction('BEGIN', () => {
        requireOwner(principal, projectId);
        const row = pendingEmailInvitation(projectId, invitationId, Math.trunc(now()));
        if (row.sent_ms !== null) return { sentAt: row.sent_ms };
        if (mailboxClosing(row.email)) fail('invite-unavailable');
        return commenterEmailUnavailable(row, supportsCommenterInvitations) ? { disabled: true } : null;
      });
    },

    reserveProjectInvitationEmail(
      principal, projectId, invitationId, requestDigests, acceptsRecipient, locale = 'en', inviterName, supportsCommenterInvitations = false, reserveMail,
    ) {
      return transaction('BEGIN IMMEDIATE', () => {
        const project = requireOwner(principal, projectId);
        const time = Math.trunc(now());
        const row = pendingEmailInvitation(projectId, invitationId, time);
        if (row.sent_ms !== null) return { sentAt: row.sent_ms };
        if (mailboxClosing(row.email)) fail('invite-unavailable');
        if (commenterEmailUnavailable(row, supportsCommenterInvitations) || (acceptsRecipient && !acceptsRecipient(row.email))) {
          return { disabled: true };
        }
        const first = row.first_attempt_ms === null;
        const requestDigest = first ? requestDigests[0] : row.request_digest;
        if (!first && (!requestDigests.includes(requestDigest) || time < row.first_attempt_ms || time - row.first_attempt_ms >= emailRetryWindow)) {
          fail('invite-email-retry-expired');
        }
        const context = first ? projectInvitationEmailContext({ role: row.role, inviterName, messageVersion: 2, expiresAt: row.expires_ms,
          projectTitle: projectHeadCatalog.get(project.head_snapshot_id, projectId)?.title })
          : projectInvitationEmailContext(JSON.parse(row.delivery_context));
        // Denials must not start the retry window or make an invitation visible.
        const admission = reserveMail?.(row.email);
        if (admission?.error) return admission;
        if (first) firstEmailAttempt.run(invitationId, requestDigest, time, locale, JSON.stringify(context));
        return { to: row.email, token: makeToken(key.get()?.secret, invitationId), locale: row.delivery_locale ?? locale,
          requestDigest, ...admission, ...(context && { context }) };
      });
    },

    confirmProjectInvitationEmail(invitationId) {
      const receipt = emailReceipt.get(Math.trunc(now()), invitationId);
      if (!receipt) fail('invite-unavailable');
      return receipt;
    },

    previewProjectInvitation(input, verifySession) {
      if (!exactInput(input, ['token', 'action']) || input.action !== 'preview' || !validToken(input.token)) fail('invite-input');
      return transaction('BEGIN', () => {
        const { row, project } = invitedRecipient(() => byHash.get(tokenHash(input.token)), verifySession);
        const projectTitle = projectHeadCatalog.get(project.head_snapshot_id, row.project_id)?.title;
        return { role: row.role, projectTitle, issuerId: row.issuer_id };
      });
    },

    acceptProjectInvitation(input, verifySession, onConsumed, beforeEditorJoin) {
      if (!exactInput(input, ['token']) || !validToken(input.token)) fail('invite-input');
      return consumeInvitation(() => byHash.get(tokenHash(input.token)), verifySession, onConsumed, beforeEditorJoin);
    },

    declineRecipientInvitations(input, verifySession) {
      // Operate only on the visible, addressed invitations the user reviewed.
      // A new arrival between render and confirmation stays in the inbox.
      const ids = input?.invitationIds;
      if (!exactInput(input, ['action', 'invitationIds']) || input.action !== 'decline' || !Array.isArray(ids) ||
          !ids.length || ids.length > recipientInboxLimit || new Set(ids).size !== ids.length ||
          ids.some(id => typeof id !== 'string' || !invitationIdPattern.test(id))) fail('invite-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const session = verifySession();
        if (!session) fail('invite-sign-in-required');
        if (!session.verifiedEmail) fail('invite-email-unverified');
        const at = now();
        for (const id of ids) {
          const row = recipientById.get(id, session.verifiedEmail);
          if (!row || row.accepted_by || row.expires_ms <= at) fail('invite-unavailable');
          revoke.run(row.project_id, id);
        }
        return { status: 'declined' };
      });
    },

    acceptRecipientInvitation(input, verifySession, onConsumed, beforeEditorJoin) {
      if (!exactInput(input, ['invitationId']) || typeof input.invitationId !== 'string' || !invitationIdPattern.test(input.invitationId)) {
        fail('invite-input');
      }
      return consumeInvitation(verifiedEmail => {
        if (!verifiedEmail) fail('invite-email-unverified');
        return recipientById.get(input.invitationId, verifiedEmail);
      }, verifySession, onConsumed, beforeEditorJoin);
    },
  };
}
