import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
const derive = promisify(scrypt);

const hour = 60 * 60 * 1000;
const durations = new Map([['1h', hour], ['24h', 24 * hour], ['7d', 7 * 24 * hour]]);
const tokenPattern = /^fe_share_[A-Za-z0-9_-]{43}$/u;
const leasePattern = /^[A-Za-z0-9_-]{43}$/u;
const digest = (token) => createHash('sha256').update(token).digest('hex');

export const defaultShareLinkSessions = 500;
export const defaultShareServiceSessions = 10_000;
export const sharePasswordWindowMs = 15 * 60_000;
export const sharePasswordFailures = 15;

// Keep the source privilege compatible with existing viewer/editor links.
export const projectShareRole = `CASE WHEN link.role = 'viewer' AND EXISTS (
  SELECT 1 FROM latex_project_share_commenters WHERE link_id = link.id
) THEN 'commenter' ELSE link.role END`;

export const projectShareSchema = `
  CREATE TABLE IF NOT EXISTS latex_project_member_grants (
    project_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    nonce BLOB NOT NULL UNIQUE CHECK(length(nonce) = 32),
    PRIMARY KEY (project_id, account_id),
    FOREIGN KEY (project_id, account_id) REFERENCES latex_project_members(project_id, account_id) ON DELETE CASCADE ON UPDATE CASCADE
  );
  INSERT INTO latex_project_member_grants (project_id, account_id, nonce)
    SELECT member.project_id, member.account_id, randomblob(32) FROM latex_project_members AS member
    WHERE NOT EXISTS (SELECT 1 FROM latex_project_member_grants AS existing
      WHERE existing.project_id = member.project_id AND existing.account_id = member.account_id);
  CREATE TRIGGER IF NOT EXISTS latex_project_member_grant_on_insert AFTER INSERT ON latex_project_members
  BEGIN
    INSERT INTO latex_project_member_grants VALUES (NEW.project_id, NEW.account_id, randomblob(32))
      ON CONFLICT(project_id, account_id) DO UPDATE SET nonce = excluded.nonce;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_project_member_grant_on_change AFTER UPDATE ON latex_project_members
  WHEN OLD.project_id <> NEW.project_id OR OLD.account_id <> NEW.account_id OR OLD.role <> NEW.role
  BEGIN
    UPDATE latex_project_member_grants SET nonce = randomblob(32) WHERE project_id = NEW.project_id AND account_id = NEW.account_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_project_member_grant_on_transfer
  AFTER UPDATE OF owner_id ON latex_projects WHEN OLD.owner_id <> NEW.owner_id
  BEGIN
    UPDATE latex_project_member_grants SET nonce = randomblob(32) WHERE project_id = NEW.id;
  END;
  CREATE TABLE IF NOT EXISTS latex_project_share_key (id INTEGER PRIMARY KEY CHECK (id = 1), secret BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS latex_project_share_links (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    issuer_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    duration TEXT NOT NULL CHECK (duration IN ('1h', '24h', '7d')),
    expires_at INTEGER NOT NULL,
    password_salt BLOB,
    password_proof BLOB,
    revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
    CHECK ((password_salt IS NULL) = (password_proof IS NULL)),
    UNIQUE (project_id, issuer_id, operation_id)
  );
  CREATE INDEX IF NOT EXISTS latex_project_share_by_project ON latex_project_share_links(project_id, expires_at);
  CREATE INDEX IF NOT EXISTS latex_project_share_by_expiry ON latex_project_share_links(expires_at);
  CREATE TABLE IF NOT EXISTS latex_project_share_commenters (
    link_id TEXT PRIMARY KEY NOT NULL REFERENCES latex_project_share_links(id) ON DELETE CASCADE,
    writes INTEGER NOT NULL DEFAULT 0 CHECK (writes >= 0)
  );
  CREATE TABLE IF NOT EXISTS latex_project_share_sessions (
    token_hash TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    link_id TEXT NOT NULL REFERENCES latex_project_share_links(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_project_share_sessions_link ON latex_project_share_sessions(link_id, expires_at);
  CREATE INDEX IF NOT EXISTS latex_project_share_session_expiry ON latex_project_share_sessions(expires_at);
  CREATE TABLE IF NOT EXISTS latex_project_share_attempts (
    id INTEGER PRIMARY KEY,
    link_id TEXT NOT NULL,
    attempted_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_project_share_attempts_time ON latex_project_share_attempts(attempted_at);
  CREATE INDEX IF NOT EXISTS latex_project_share_attempts_link ON latex_project_share_attempts(link_id, attempted_at);
  CREATE TABLE IF NOT EXISTS latex_project_share_password_failures (
    id INTEGER PRIMARY KEY,
    link_id TEXT NOT NULL REFERENCES latex_project_share_links(id) ON DELETE CASCADE,
    client_key TEXT NOT NULL,
    attempted_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_project_share_password_failure_time ON latex_project_share_password_failures(attempted_at);
  CREATE INDEX IF NOT EXISTS latex_project_share_password_failure_scope
    ON latex_project_share_password_failures(link_id, client_key, attempted_at);
  CREATE TRIGGER IF NOT EXISTS latex_project_share_revoke_on_transfer
  AFTER UPDATE OF owner_id ON latex_projects WHEN OLD.owner_id <> NEW.owner_id
  BEGIN
    UPDATE latex_project_share_links SET revoked = 1 WHERE project_id = NEW.id;
  END;
`;

function fail(code, retryAfterSeconds) {
  throw Object.assign(new Error(code), { code, retryAfterSeconds });
}

function exact(input, keys) {
  return input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === keys.length &&
    keys.every(key => Object.hasOwn(input, key));
}

function validPassword(value) {
  return typeof value === 'string' && value.length <= 128 && value.isWellFormed() && !/[\p{Cc}\p{Bidi_Control}]/u.test(value);
}

// Bound the memory cost of concurrent scrypt jobs without occupying the event
// loop or a write transaction. Keep capacity for unrelated users and logins.
function sharePasswordQueue() {
  const sources = new Map();
  const waiting = [];
  let running = 0;
  return async function proof(source, password, salt, failures = 0) {
    const active = sources.get(source) ?? 0;
    if (active >= 2 || sources.size >= 32) fail('share-rate', 1);
    sources.set(source, active + 1);
    try {
      // The network may represent a household, classroom or an entire proxy.
      // Apply friction to further attempts, never a link-wide password lock.
      if (failures >= sharePasswordFailures) await wait(2000);
      else if (failures >= 10) await wait(250);
      if (running >= 2) await new Promise(resolve => waiting.push(resolve));
      else running++;
      try { return await derive(password, salt, 32); }
      finally {
        if (waiting.length) waiting.shift()();
        else running--;
      }
    } finally {
      const remaining = sources.get(source) - 1;
      if (remaining) sources.set(source, remaining);
      else sources.delete(source);
    }
  };
}

function shareToken(key, id) {
  return 'fe_share_' + createHmac('sha256', key).update('fellowera/project-share/v1\0' + id).digest('base64url');
}

export function projectMemberLeaveId(nonce) {
  return createHmac('sha256', nonce).update('fellowera/project-member-leave/v1').digest('base64url');
}

export function prepareLatexProjectSharing(db, { transaction, ownerAccess, confirmedVersion, now, guestCommenterEnabled = false,
  maxLinkSessions = defaultShareLinkSessions, maxServiceSessions = defaultShareServiceSessions }) {
  if (!Number.isSafeInteger(maxLinkSessions) || maxLinkSessions < 1 ||
      !Number.isSafeInteger(maxServiceSessions) || maxServiceSessions < maxLinkSessions) {
    throw new TypeError('Share session limits must be positive integers with service capacity at least as large as link capacity.');
  }
  const passwordProof = sharePasswordQueue();
  const key = db.prepare('SELECT secret FROM latex_project_share_key WHERE id = 1');
  const addKey = db.prepare('INSERT INTO latex_project_share_key VALUES (1, ?)');
  const links = `SELECT link.id, link.project_id, ${projectShareRole} AS role, link.duration, link.expires_at,
    link.password_salt, link.password_proof, link.revoked FROM latex_project_share_links AS link`;
  const byOperation = db.prepare(`${links} WHERE project_id = ? AND issuer_id = ? AND operation_id = ?`);
  const list = db.prepare(`${links} WHERE project_id = ? AND revoked = 0 AND expires_at > ? ORDER BY expires_at, id`);
  const grantComments = db.prepare('INSERT INTO latex_project_share_commenters (link_id) VALUES (?)');
  const members = db.prepare(`SELECT member.account_id AS accountId, member.role, grant_row.nonce, (SELECT invitation.email
    FROM latex_project_invitations AS invitation WHERE invitation.project_id = $project AND invitation.accepted_by = member.account_id
    ORDER BY invitation.expires_ms DESC LIMIT 1) AS email
    FROM latex_project_members AS member JOIN latex_project_member_grants AS grant_row
      ON grant_row.project_id = member.project_id AND grant_row.account_id = member.account_id
    WHERE member.project_id = $project AND member.account_id <> $owner ORDER BY member.account_id LIMIT 300`);
  const memberGrant = db.prepare(`SELECT member.account_id, member.role
    FROM latex_project_member_grants AS grant_row JOIN latex_project_members AS member
      ON member.project_id = grant_row.project_id AND member.account_id = grant_row.account_id
    WHERE grant_row.project_id = ? AND grant_row.nonce = ? AND grant_row.account_id <> ? AND member.role IN ('viewer', 'editor', 'commenter')`);
  const ownMemberGrant = db.prepare(`SELECT member.role, grant_row.nonce
    FROM latex_project_member_grants AS grant_row JOIN latex_project_members AS member USING (project_id, account_id)
    JOIN latex_projects AS project ON project.id = member.project_id
    WHERE grant_row.project_id = ? AND grant_row.account_id = ? AND grant_row.account_id <> project.owner_id
      AND member.role IN ('viewer', 'editor', 'commenter')`);
  const updateMemberRole = db.prepare('UPDATE latex_project_members SET role = ? WHERE project_id = ? AND account_id = ?');
  const removeMember = db.prepare('DELETE FROM latex_project_members WHERE project_id = ? AND account_id = ?');
  const projectUsage = db.prepare('SELECT COUNT(*) AS count FROM latex_project_share_links WHERE project_id = ? AND expires_at > ?');
  const totalUsage = db.prepare('SELECT COUNT(*) AS count FROM latex_project_share_links WHERE expires_at > ?');
  const insert = db.prepare(`INSERT INTO latex_project_share_links
    (id, project_id, issuer_id, operation_id, token_hash, role, duration, expires_at, password_salt, password_proof)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const revoke = db.prepare('UPDATE latex_project_share_links SET revoked = 1 WHERE project_id = ? AND id = ?');
  const byToken = db.prepare(`${links} JOIN latex_projects AS project ON project.id = link.project_id
    WHERE link.token_hash = ? AND link.revoked = 0 AND link.expires_at > ? AND project.owner_id = link.issuer_id`);
  const makeSession = db.prepare('INSERT INTO latex_project_share_sessions VALUES (?, ?, ?, ?, ?)');
  const dropSession = db.prepare('DELETE FROM latex_project_share_sessions WHERE token_hash = ?');
  const pruneSessions = db.prepare(`DELETE FROM latex_project_share_sessions WHERE expires_at <= ? OR EXISTS
    (SELECT 1 FROM latex_project_share_links AS link WHERE link.id = link_id AND link.revoked = 1)`);
  const sessionUsage = db.prepare('SELECT COUNT(*) AS count, MIN(expires_at) AS nextExpiry FROM latex_project_share_sessions WHERE link_id = ?');
  const activeLinkSessions = db.prepare('SELECT COUNT(*) AS count FROM latex_project_share_sessions WHERE link_id = ? AND project_id = ? AND expires_at > ?');
  const totalSessions = db.prepare('SELECT COUNT(*) AS count, MIN(expires_at) AS nextExpiry FROM latex_project_share_sessions');
  const activeSession = db.prepare(`SELECT lease.actor_id AS accountId, lease.project_id AS projectId, lease.expires_at AS expiresAt,
    lease.link_id AS linkId, ${projectShareRole} AS role
    FROM latex_project_share_sessions AS lease JOIN latex_project_share_links AS link ON link.id = lease.link_id AND link.project_id = lease.project_id
    JOIN latex_projects AS project ON project.id = lease.project_id
    WHERE lease.token_hash = ? AND lease.expires_at > ? AND link.revoked = 0 AND link.expires_at > ? AND project.owner_id = link.issuer_id`);
  const pruneAttempts = db.prepare('DELETE FROM latex_project_share_password_failures WHERE attempted_at <= ?');
  const passwordAttempts = db.prepare(`SELECT COUNT(*) AS count, MIN(attempted_at) AS first FROM latex_project_share_password_failures
    WHERE link_id = ? AND client_key = ? AND attempted_at > ?`);
  const addPasswordFailure = db.prepare('INSERT INTO latex_project_share_password_failures (link_id, client_key, attempted_at) VALUES (?, ?, ?)');

  function linkReceipt(link, secret) {
    return { id: link.id, token: shareToken(secret, link.id), role: link.role, expiresAt: link.expires_at,
      passwordRequired: Boolean(link.password_proof) };
  }

  function currentMemberGrant(principal, projectId, removalId) {
    const owner = ownerAccess(principal.accountId, projectId).owner_id;
    const nonce = Buffer.from(removalId, 'base64url');
    return nonce.toString('base64url') === removalId ? memberGrant.get(projectId, nonce, owner) : undefined;
  }

  return {
    listProjectSharing(principal, projectId) {
      return transaction('BEGIN', () => {
        const project = ownerAccess(principal.accountId, projectId);
        const owner = project.owner_id;
        const time = now();
        const secret = key.get()?.secret;
        const invited = members.all({ $project: projectId, $owner: owner }).map(({ nonce, ...member }) =>
          ({ ...member, removalId: Buffer.from(nonce).toString('base64url') }));
        const version = confirmedVersion(project);
        return { members: [{ accountId: owner, role: 'owner' }, ...invited],
          links: list.all(projectId, time).map(link => ({ ...linkReceipt(link, secret),
            activeSessions: activeLinkSessions.get(link.id, projectId, time).count })),
          confirmedVersion: version, ...(guestCommenterEnabled && { memberCommenterEnabled: true }),
          ...(guestCommenterEnabled && version && { guestCommenterEnabled: true }) };
      });
    },
    canRemoveProjectMember(principal, projectId, removalId) {
      return Boolean(currentMemberGrant(principal, projectId, removalId));
    },
    removeProjectMember(principal, projectId, removalId) {
      return transaction('BEGIN IMMEDIATE', () => {
        const member = currentMemberGrant(principal, projectId, removalId);
        if (member) removeMember.run(projectId, member.account_id);
      });
    },
    ownProjectMemberLeaveId(principal, projectId) {
      if (principal.projectId !== undefined) return;
      const member = ownMemberGrant.get(projectId, principal.accountId);
      if (member) return projectMemberLeaveId(member.nonce);
    },
    leaveProject(projectId, input, verifySession, ensureDurable) {
      if (!exact(input, ['action', 'membershipId']) || input.action !== 'leave' ||
          typeof input.membershipId !== 'string' || !leasePattern.test(input.membershipId)) fail('membership-input');
      function currentMembership() {
        const { accountId } = verifySession();
        const member = ownMemberGrant.get(projectId, accountId);
        if (!member || projectMemberLeaveId(member.nonce) !== input.membershipId) fail('membership-changed');
        return { accountId, role: member.role };
      }
      // Persist and verify the edits received by the room while its writer is still authorized.
      if (currentMembership().role === 'editor' && !ensureDurable(projectId)) fail('working-draft-busy');
      return transaction('BEGIN IMMEDIATE', () => {
        const { accountId } = currentMembership();
        removeMember.run(projectId, accountId);
      });
    },
    changeProjectMemberRole(principal, projectId, removalId, input, beforeDemotion) {
      const commenter = guestCommenterEnabled && input?.role === 'commenter';
      if (!exact(input, ['role']) || !(commenter || ['editor', 'viewer'].includes(input.role))) fail('member-role-input');
      function selectedMember() {
        const member = currentMemberGrant(principal, projectId, removalId);
        if (!member) fail('member-role-conflict');
        return member;
      }
      // Persist already received room edits while the author can still write the draft.
      if (input.role !== 'editor' && selectedMember().role === 'editor') beforeDemotion();
      return transaction('BEGIN IMMEDIATE', () => {
        const member = selectedMember();
        if (member.role === input.role) return false;
        updateMemberRole.run(input.role, projectId, member.account_id);
        return true;
      });
    },
    createProjectShare(principal, projectId, operation, input, stillAuthorized = () => true) {
      const commenter = guestCommenterEnabled && input?.role === 'commenter';
      if (!exact(input, ['role', 'duration', 'password']) || !(commenter || ['editor', 'viewer'].includes(input.role)) ||
          !durations.has(input.duration) ||
          !validPassword(input.password) || (input.password && input.password.length < 8)) fail('share-input');
      const actor = principal.accountId;
      const commit = (salt, proof) => transaction('BEGIN IMMEDIATE', () => {
        if (!stillAuthorized()) fail('sign-in-required');
        const project = ownerAccess(principal.accountId, projectId);
        if (commenter && !confirmedVersion(project)) fail('share-input');
        const owner = project.owner_id;
        const previous = byOperation.get(projectId, owner, operation);
        if (previous) {
          if (previous.role !== input.role || previous.duration !== input.duration ||
              Boolean(previous.password_proof) !== Boolean(proof)) fail('operation-conflict');
          // A concurrent retry may have committed before our proof resolved.
          if (proof && !timingSafeEqual(previous.password_salt, salt)) return { retryWith: previous.password_salt };
          if (proof && !timingSafeEqual(previous.password_proof, proof)) fail('operation-conflict');
          if (previous.revoked || previous.expires_at <= now()) fail('share-unavailable');
          return linkReceipt(previous, key.get().secret);
        }
        const time = now();
        // A revoked link counts through its original expiry. Retain its operation for exact retry checks.
        if (list.all(projectId, time).length >= 20 || projectUsage.get(projectId, time).count >= 300 ||
            totalUsage.get(time).count >= 15_000) fail('share-capacity');
        let secret = key.get()?.secret;
        if (!secret) { secret = randomBytes(32); addKey.run(secret); }
        const id = randomUUID();
        const expires_at = time + durations.get(input.duration);
        const stored = linkReceipt({ id, role: input.role, expires_at, password_proof: proof }, secret);
        insert.run(id, projectId, owner, operation, digest(stored.token), commenter ? 'viewer' : input.role, input.duration, expires_at, salt, proof);
        if (commenter) grantComments.run(id);
        return stored;
      });
      if (!input.password) return commit(null, null);
      const owner = ownerAccess(actor, projectId).owner_id;
      const salt = byOperation.get(projectId, owner, operation)?.password_salt ?? randomBytes(16);
      const create = salt => passwordProof('account:' + actor, input.password, salt).then(proof => commit(salt, proof));
      return create(salt).then(saved => saved.retryWith ? create(saved.retryWith) : saved);
    },
    revokeProjectShare(principal, projectId, linkId, beforeRevocation) {
      if (beforeRevocation) {
        ownerAccess(principal.accountId, projectId);
        beforeRevocation();
      }
      return transaction('BEGIN IMMEDIATE', () => {
        ownerAccess(principal.accountId, projectId);
        revoke.run(projectId, linkId);
      });
    },
    projectSharePrincipal(token) {
      const time = now();
      const lease = leasePattern.test(token ?? '') && activeSession.get(digest(token), time, time);
      return lease && (guestCommenterEnabled || lease.role !== 'commenter') ? lease : null;
    },
    closeProjectShare(token) { if (leasePattern.test(token ?? '')) dropSession.run(digest(token)); },
    redeemProjectShare(previous, input, clientAddress, beforeSwitch) {
      if (!exact(input, ['token', 'password']) || typeof input.token !== 'string' || !tokenPattern.test(input.token) || !validPassword(input.password)) {
        fail('share-input');
      }
      const hash = digest(input.token);
      const lookup = time => {
        const link = byToken.get(hash, time);
        if (!link || (!guestCommenterEnabled && link.role === 'commenter')) fail('share-unavailable');
        const started = leasePattern.test(previous ?? '') ? activeSession.get(digest(previous), time, time) : null;
        return { link, started };
      };
      const time = now();
      const { link, started } = lookup(time);
      if (started?.linkId === link.id) return { ...started, token: previous };
      const source = clientAddress || 'unknown';
      const clientKey = createHmac('sha256', key.get().secret)
        .update('fellowera/share-password/v1\0' + link.id + '\0' + source).digest('hex');
      const commit = proof => {
        const matches = target => !target.password_proof || (proof && timingSafeEqual(target.password_proof, proof));
        // Password verification can yield to more edits. Flush after it and
        // before the lease transaction, since a draft uses its own transaction.
        if (beforeSwitch && started?.role === 'editor') {
          const current = lookup(now());
          if (current.started && current.started.linkId !== current.link.id && matches(current.link)) beforeSwitch(current.started);
        }
        // Check expiry, owner, role, revocation, lease and live limits again.
        const result = transaction('BEGIN IMMEDIATE', () => {
          const time = now();
          const { link, started } = lookup(time);
          if (started?.linkId === link.id) return { ...started, token: previous };
          const cutoff = time - sharePasswordWindowMs;
          pruneAttempts.run(cutoff);
          if (!matches(link)) {
            const failures = passwordAttempts.get(link.id, clientKey, cutoff).count;
            if (failures >= sharePasswordFailures) return { error: 'share-rate', retryAfterSeconds: 2 };
            addPasswordFailure.run(link.id, clientKey, time);
            return { error: 'share-password-invalid' };
          }
          pruneSessions.run(time);
          const linkUsage = sessionUsage.get(link.id);
          const serviceUsage = totalSessions.get();
          // Switching an existing guest lease frees a service-wide slot in this same transaction.
          const retryAt = Math.max(linkUsage.count >= maxLinkSessions ? linkUsage.nextExpiry : 0,
            !started && serviceUsage.count >= maxServiceSessions ? serviceUsage.nextExpiry : 0);
          if (retryAt > time) {
            return { error: 'share-capacity', retryAfterSeconds: Math.ceil((retryAt - time) / 1000) };
          }
          if (started) dropSession.run(digest(previous));
          const token = randomBytes(32).toString('base64url');
          const accountId = 'project-guest-' + randomUUID();
          const expiresAt = Math.min(time + 4 * hour, link.expires_at);
          makeSession.run(digest(token), accountId, link.project_id, link.id, expiresAt);
          return { token, accountId, projectId: link.project_id, expiresAt, role: link.role };
        });
        if (result.error) fail(result.error, result.retryAfterSeconds);
        return result;
      };
      if (!link.password_proof) return commit(null);
      if (!input.password) fail('share-password-required');
      const failures = passwordAttempts.get(link.id, clientKey, time - sharePasswordWindowMs).count;
      return passwordProof('guest:' + source, input.password, link.password_salt, failures).then(commit);
    },
  };
}
