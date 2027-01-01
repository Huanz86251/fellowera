import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { accountAuthRatePolicy, authRateClock, minuteRateBudget, prepareAuthSourceRates } from './latex-account-auth-rate.mjs';
import { accountChallengeSchema, prepareAccountChallengeUses } from './latex-account-challenge.mjs';
import { accountClosureSchema, closedAccountIssuer, prepareAccountClosure } from './latex-account-closure.mjs';
import { accountEmailIssuer, accountEmailSchema, prepareAccountEmailChallenges } from './latex-account-email.mjs';
import { normalizeInvitationEmail, prepareLatexInvitationLogin } from './latex-account-invitations.mjs';
import { closeLatexAccountWriterDatabase, openLatexAccountWriterDatabase } from './latex-account-writer-lease.mjs';
import { beginAccountTransaction, isAccountDatabaseContention } from './latex-account-db-contention.mjs';
import { accountPasswordPurposes, accountPasswordSchema, prepareAccountPasswords, sameAccountPassword } from './latex-account-password.mjs';
import { accountBrowserTokenDigest, accountDeviceLabel, accountSessionActivitySchema, accountToken, activeAccountSessionTable,
  prepareAccountSessionActivity, prepareAccountSessionRead, sessionLifetimeSeconds, sessionRotationMs } from './latex-account-session-credentials.mjs';

export { accountCheckpointOwner, accountSessionDigest, accountToken, sessionLifetimeSeconds } from './latex-account-session-credentials.mjs';

export const loginLifetimeSeconds = 10 * 60;
export const defaultAccountLoginStarts = 60;
const minuteMilliseconds = 60_000;
const invitationLoginPrefix = 'invite.';
const pilotCodeLifetime = 10 * minuteMilliseconds;
const recentAuthenticationMs = 10 * minuteMilliseconds;
const pilotCodePattern = /^FE1\.([0-9a-z]{1,10})\.([A-Za-z0-9_-]{22})$/u;
const deviceLabelPattern = /^(?:Edge|Opera|Firefox|Chrome|Safari)(?: · (?:iOS|Android|Windows|macOS|ChromeOS|Linux))?$/u;

const schema = `
  CREATE TABLE IF NOT EXISTS latex_account_identities (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    account_id TEXT NOT NULL UNIQUE,
    PRIMARY KEY (issuer, subject)
  );
  CREATE TABLE IF NOT EXISTS latex_account_display_names (
    account_id TEXT PRIMARY KEY REFERENCES latex_account_identities(account_id),
    display_name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS latex_account_display_name_overrides (
    account_id TEXT PRIMARY KEY REFERENCES latex_account_identities(account_id) ON DELETE CASCADE,
    display_name TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS latex_account_onboarding_v1 (
    account_id TEXT PRIMARY KEY REFERENCES latex_account_identities(account_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_account_login_flows (
    token_hash TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    nonce TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    language TEXT CHECK (language IN ('en', 'zh')),
    workbench_locale TEXT,
    claimed_at INTEGER,
    scope_hash TEXT,
    invitation_id TEXT,
    return_path TEXT,
    link_session_hash TEXT,
    closure_version INTEGER NOT NULL DEFAULT 0,
    signed_out INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS latex_account_login_expiry ON latex_account_login_flows(expires_at);
  CREATE TABLE IF NOT EXISTS latex_account_login_budget (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    minute INTEGER NOT NULL,
    starts INTEGER NOT NULL CHECK (starts >= 0)
  );
  CREATE TABLE IF NOT EXISTS latex_account_sessions (
    token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES latex_account_identities(account_id),
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS latex_account_session_expiry ON latex_account_sessions(expires_at);
  CREATE INDEX IF NOT EXISTS latex_account_sessions_by_account ON latex_account_sessions(account_id);
  CREATE TABLE IF NOT EXISTS latex_account_session_emails (
    token_hash TEXT PRIMARY KEY REFERENCES latex_account_sessions(token_hash) ON DELETE CASCADE,
    email TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS latex_account_revocation_tokens (
    kind TEXT NOT NULL CHECK (kind IN ('login', 'session')),
    token_hash TEXT NOT NULL,
    scope_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (kind, token_hash)
  );
  CREATE INDEX IF NOT EXISTS latex_account_revocation_expiry ON latex_account_revocation_tokens(expires_at);
  CREATE INDEX IF NOT EXISTS latex_account_revocation_scope ON latex_account_revocation_tokens(scope_hash, kind);
  ${accountSessionActivitySchema}
`;

function secret() {
  return randomBytes(32).toString('base64url');
}

function accountDeviceId(accountId, scopeHash) {
  return createHash('sha256').update('fellowera/latex/account-device/v1\0').update(accountId).update('\0').update(scopeHash)
    .digest('base64url');
}

function deviceTime(ms) {
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 8_640_000_000_000_000 ? new Date(ms).toISOString() : null;
}

function digest(value) {
  return createHash('sha256').update(value).digest('base64url');
}

export function accountProjectMemberId(projectId, accountId) {
  return digest('strata/latex/project-member/v1\0' + projectId + '\0' + accountId);
}

export function accountLocalDraftOwner({ accountId }) {
  return digest('fellowera/latex/local-draft-owner/v1\0' + accountId);
}

export function isInvitationLoginToken(value) {
  return typeof value === 'string' && value.startsWith(invitationLoginPrefix) && accountToken(value.slice(invitationLoginPrefix.length));
}

export const accountLoginToken = value => accountToken(value) || isInvitationLoginToken(value);
const loginTokenHash = token => accountLoginToken(token) ? digest(token) : null;

function pilotCodeProof(hash, expires) {
  return createHmac('sha256', hash).update('strata/latex/pilot-account/v1\0').update(expires).digest().subarray(0, 16);
}

export function resolveLatexPilotAccount(path, code, now = Date.now) {
  function invalidCode() {
    return Object.assign(new Error('The pilot account code is invalid or has expired.'), { code: 'invalid-pilot-code' });
  }
  const parts = typeof code === 'string' && pilotCodePattern.exec(code);
  if (!parts) throw invalidCode();
  const [, expires, proofText] = parts;
  const seconds = Number.parseInt(expires, 36);
  const expiresAt = seconds * 1000;
  const time = now();
  const proof = Buffer.from(proofText, 'base64url');
  if (!Number.isSafeInteger(expiresAt) || seconds.toString(36) !== expires || proof.toString('base64url') !== proofText ||
      expiresAt <= time || expiresAt > time + pilotCodeLifetime) throw invalidCode();
  if (!path || path === ':memory:') throw new TypeError('Use an existing account database in STRATA_LATEX_ACCOUNT_DB.');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const table = activeAccountSessionTable(db);
    const codeKey = table === 'latex_account_sessions' ? 'token_hash' : 'COALESCE(pilot_key, token_hash)';
    const eligible = db.prepare(`SELECT account_id AS accountId, ${codeKey} AS key FROM ${table} WHERE expires_at >= ?`);
    let accountId;
    for (const row of eligible.iterate(expiresAt)) {
      if (!timingSafeEqual(proof, pilotCodeProof(row.key, expires))) continue;
      if (accountId !== undefined) throw invalidCode();
      accountId = row.accountId;
    }
    if (accountId === undefined) throw invalidCode();
    return { accountId };
  } finally { db.close(); }
}

function accountDisplayName(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) return null;
  const name = value.normalize('NFC').trim();
  return name.length && name.length <= 120 ? name : null;
}

export function prepareAccountDisplayName(db) {
  const names = db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'
    AND name IN ('latex_account_display_names', 'latex_account_display_name_overrides')`).all();
  if (!names.some(({ name }) => name === 'latex_account_display_names')) return undefined;
  if (!names.some(({ name }) => name === 'latex_account_display_name_overrides')) {
    return db.prepare('SELECT display_name AS displayName FROM latex_account_display_names WHERE account_id = ?');
  }
  return db.prepare(`SELECT COALESCE(
    (SELECT display_name FROM latex_account_display_name_overrides WHERE account_id = ?1),
    (SELECT display_name FROM latex_account_display_names WHERE account_id = ?1)
  ) AS displayName`);
}

export function openLatexAccountSessions(path, now = Date.now, {
  maxLoginStartsPerMinute = defaultAccountLoginStarts, commenterInvitationsEnabled = false, writerLease, authRates, liveServer = false,
  rateNow = now === Date.now ? authRateClock(now) : now,
} = {}) {
  if (!Number.isSafeInteger(maxLoginStartsPerMinute) || maxLoginStartsPerMinute < 1) {
    throw new TypeError('The account login admission limit must be a positive integer.');
  }
  const policy = accountAuthRatePolicy(authRates);
  const db = openLatexAccountWriterDatabase(path, writerLease);
  function transact(run) {
    beginAccountTransaction(db, 'BEGIN IMMEDIATE');
    try {
      const result = run();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    transact(() => {
      db.exec(schema);
      if (!db.prepare("SELECT 1 FROM pragma_table_info('latex_account_session_activity') WHERE name = 'device_label'").get()) {
        db.exec('ALTER TABLE latex_account_session_activity ADD COLUMN device_label TEXT');
      }
      const columns = new Set(db.prepare('PRAGMA table_info(latex_account_login_flows)').all().map(({ name }) => name));
      if (!columns.has('language')) {
        db.exec("ALTER TABLE latex_account_login_flows ADD COLUMN language TEXT CHECK (language IN ('en', 'zh'))");
      }
      if (!columns.has('workbench_locale')) db.exec('ALTER TABLE latex_account_login_flows ADD COLUMN workbench_locale TEXT');
      if (!columns.has('claimed_at')) db.exec('ALTER TABLE latex_account_login_flows ADD COLUMN claimed_at INTEGER');
      if (!columns.has('scope_hash')) db.exec('ALTER TABLE latex_account_login_flows ADD COLUMN scope_hash TEXT');
      if (!columns.has('invitation_id')) db.exec('ALTER TABLE latex_account_login_flows ADD COLUMN invitation_id TEXT');
      if (!columns.has('return_path')) db.exec('ALTER TABLE latex_account_login_flows ADD COLUMN return_path TEXT');
      if (!columns.has('link_session_hash')) db.exec('ALTER TABLE latex_account_login_flows ADD COLUMN link_session_hash TEXT');
      if (!columns.has('closure_version')) db.exec('ALTER TABLE latex_account_login_flows ADD COLUMN closure_version INTEGER NOT NULL DEFAULT 0');
      if (!columns.has('signed_out')) db.exec('ALTER TABLE latex_account_login_flows ADD COLUMN signed_out INTEGER NOT NULL DEFAULT 0');
      db.exec('CREATE INDEX IF NOT EXISTS latex_account_login_scope ON latex_account_login_flows(scope_hash)');
      db.exec(accountEmailSchema);
      db.exec(accountPasswordSchema);
      db.exec(accountChallengeSchema);
      db.exec(accountClosureSchema);
      if (!db.prepare("SELECT 1 FROM pragma_table_info('latex_account_closure_requests') WHERE name = 'finalized_at'").get()) {
        db.exec('ALTER TABLE latex_account_closure_requests ADD COLUMN finalized_at INTEGER');
      }
      db.exec(`CREATE INDEX IF NOT EXISTS latex_account_closure_due ON latex_account_closure_requests(withdraw_until, version)
        WHERE withdrawn_at IS NULL AND finalized_at IS NULL`);
      // Prior versions only retained verified provider addresses in session rows.
      db.prepare(`INSERT OR IGNORE INTO latex_account_google_emails (account_id, email)
        SELECT session.account_id, address.email FROM latex_account_session_emails AS address
        JOIN latex_account_sessions AS session USING (token_hash) JOIN latex_account_identities AS identity USING (account_id)
        LEFT JOIN latex_account_verified_emails AS proved USING (account_id)
        WHERE identity.issuer <> ? AND proved.account_id IS NULL ORDER BY session.expires_at DESC`).run(accountEmailIssuer);
    });
    const loginBudget = db.prepare('SELECT minute, starts FROM latex_account_login_budget WHERE id = 1');
    const writeLoginBudget = db.prepare(`
      INSERT INTO latex_account_login_budget (id, minute, starts) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET minute = excluded.minute, starts = excluded.starts
    `);
    const addFlow = db.prepare(`
      INSERT INTO latex_account_login_flows (token_hash, state, nonce, code_verifier, expires_at, language, scope_hash, invitation_id,
        workbench_locale, return_path, link_session_hash, closure_version, signed_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const claimFlow = db.prepare(`
      UPDATE latex_account_login_flows SET claimed_at = ?
      WHERE token_hash = ? AND state = ? AND expires_at > ? AND claimed_at IS NULL
      RETURNING nonce, code_verifier AS codeVerifier, language, expires_at AS expiresAt, scope_hash AS scopeHash,
        invitation_id AS invitationId, workbench_locale AS locale, return_path AS returnPath, link_session_hash AS linkSessionHash
    `);
    const claimedFlow = db.prepare(`
      SELECT link_session_hash AS linkSessionHash FROM latex_account_login_flows
      WHERE token_hash = ? AND state = ? AND expires_at > ? AND claimed_at IS NOT NULL
    `);
    const finishFlow = db.prepare(`
      DELETE FROM latex_account_login_flows WHERE token_hash = ? AND expires_at > ? AND claimed_at IS NOT NULL
      RETURNING scope_hash AS scopeHash, invitation_id AS invitationId, link_session_hash AS linkSessionHash,
        closure_version AS closureVersion, signed_out AS signedOut
    `);
    const expiredInvitationFlow = db.prepare(`
      SELECT flow.language, flow.invitation_id AS invitationId, flow.scope_hash AS scopeHash,
        flow.workbench_locale AS locale, flow.return_path AS returnPath
      FROM latex_account_login_flows AS flow
      JOIN latex_account_revocation_tokens AS login
        ON login.kind = 'login' AND login.token_hash = flow.token_hash
        AND login.scope_hash = flow.scope_hash AND login.expires_at = flow.expires_at
      WHERE flow.token_hash = ? AND flow.state = ? AND flow.expires_at <= ?
        AND flow.invitation_id IS NOT NULL AND (flow.claimed_at IS NOT NULL) = ?
    `);
    const loginFlow = db.prepare(`SELECT expires_at AS expiresAt, scope_hash AS scopeHash
      FROM latex_account_login_flows WHERE token_hash = ? AND expires_at > ?`);
    const scopedFlow = db.prepare('SELECT 1 FROM latex_account_login_flows WHERE scope_hash = ? AND expires_at > ? LIMIT 1');
    const bindFlow = db.prepare('UPDATE latex_account_login_flows SET scope_hash = ? WHERE token_hash = ?');
    const removeScopeFlows = db.prepare('DELETE FROM latex_account_login_flows WHERE scope_hash = ?');
    const pruneFlows = db.prepare('DELETE FROM latex_account_login_flows WHERE expires_at <= ?');
    const identityAccount = db.prepare('SELECT account_id AS accountId FROM latex_account_identities WHERE issuer = ? AND subject = ?');
    const addIdentity = db.prepare('INSERT INTO latex_account_identities VALUES (?, ?, ?)');
    const linkedAccount = db.prepare('SELECT account_id AS accountId FROM latex_account_google_links WHERE issuer = ? AND subject = ?');
    const addGoogleLink = db.prepare('INSERT INTO latex_account_google_links VALUES (?, ?, ?)');
    const accountIdentity = db.prepare('SELECT issuer FROM latex_account_identities WHERE account_id = ?');
    const googleLinked = db.prepare('SELECT 1 FROM latex_account_google_links WHERE account_id = ?');
    const provedAddress = db.prepare('SELECT email FROM latex_account_verified_emails WHERE account_id = ?');
    const emailAccount = db.prepare('SELECT account_id AS accountId FROM latex_account_verified_emails WHERE email = ?');
    const setProvedAddress = db.prepare(`INSERT INTO latex_account_verified_emails VALUES (?, ?)
      ON CONFLICT(account_id) DO UPDATE SET email = excluded.email`);
    const noteGoogleAddress = db.prepare(`INSERT INTO latex_account_google_emails VALUES (?, ?)
      ON CONFLICT(account_id) DO UPDATE SET email = excluded.email`);
    const knownGoogleAddress = db.prepare(`SELECT 1 FROM latex_account_google_emails WHERE email = $email AND account_id IS NOT $ignore
      UNION ALL SELECT 1 FROM latex_account_session_emails AS address JOIN latex_account_live_sessions AS session USING (token_hash)
      JOIN latex_account_identities AS identity USING (account_id)
      WHERE address.email = $email AND session.account_id IS NOT $ignore AND identity.issuer <> $emailIssuer AND session.expires_at > $time LIMIT 1`);
    const readDisplayName = prepareAccountDisplayName(db);
    const writeDisplayName = db.prepare(`INSERT INTO latex_account_display_names (account_id, display_name) VALUES (?, ?)
      ON CONFLICT(account_id) DO UPDATE SET display_name = excluded.display_name WHERE display_name <> excluded.display_name`);
    const writeDisplayNameOverride = db.prepare(`INSERT INTO latex_account_display_name_overrides (account_id, display_name) VALUES (?, ?)
      ON CONFLICT(account_id) DO UPDATE SET display_name = excluded.display_name WHERE display_name <> excluded.display_name`);
    const addSession = db.prepare('INSERT INTO latex_account_sessions VALUES (?, ?, ?)');
    const credentials = prepareAccountSessionRead(db);
    const addSessionEmail = db.prepare('INSERT INTO latex_account_session_emails VALUES (?, ?)');
    const sessionAccount = db.prepare(`SELECT account_id AS accountId, expires_at AS expiresAt,
      original_expiry AS originalExpiry, scope_hash AS scopeHash, pilot_key AS pilotKey
      FROM latex_account_live_sessions WHERE token_hash = ? AND expires_at > ?`);
    const onboardingSession = db.prepare(`SELECT session.account_id AS accountId, completed.account_id IS NOT NULL AS completed
      FROM latex_account_live_sessions AS session LEFT JOIN latex_account_onboarding_v1 AS completed USING (account_id)
      WHERE session.token_hash = ? AND session.expires_at > ?`);
    const completeOnboarding = db.prepare(`INSERT INTO latex_account_onboarding_v1 (account_id) VALUES (?)
      ON CONFLICT(account_id) DO NOTHING`);
    const invitationSession = db.prepare(`SELECT session.account_id AS accountId, address.email AS verifiedEmail
      FROM latex_account_live_sessions AS session LEFT JOIN latex_account_session_emails AS address USING (token_hash)
      WHERE session.token_hash = ? AND session.expires_at > ?`);
    // Inbox access relies on account-level mailbox proof because the recipient does not present a link token.
    const invitationInboxSession = db.prepare(`SELECT session.account_id AS accountId, address.email AS verifiedEmail
      FROM latex_account_live_sessions AS session LEFT JOIN latex_account_verified_emails AS address USING (account_id)
      WHERE session.token_hash = ? AND session.expires_at > ?`);
    const pruneSessions = db.prepare(`DELETE FROM latex_account_sessions WHERE token_hash IN (
      SELECT session_hash FROM latex_account_session_activity WHERE expires_at <= ?1
    ) OR (expires_at <= ?1 AND NOT EXISTS (
      SELECT 1 FROM latex_account_session_activity WHERE session_hash = latex_account_sessions.token_hash))`);
    const lookupScope = db.prepare(`SELECT scope_hash AS scopeHash FROM latex_account_revocation_tokens
      WHERE kind = ? AND token_hash = ? AND expires_at > ?`);
    const rememberScope = db.prepare('INSERT OR IGNORE INTO latex_account_revocation_tokens VALUES (?, ?, ?, ?)');
    const writeCredentialScope = db.prepare(`INSERT INTO latex_account_revocation_tokens VALUES ('session', ?, ?, ?)
      ON CONFLICT (kind, token_hash) DO UPDATE SET expires_at = excluded.expires_at`);
    const shortenCredentialScope = db.prepare(`UPDATE latex_account_revocation_tokens SET expires_at = ?
      WHERE kind = 'session' AND token_hash = ? AND expires_at > ?`);
    const pruneScopes = db.prepare('DELETE FROM latex_account_revocation_tokens WHERE expires_at <= ?');
    const scopedSession = db.prepare(`SELECT session_hash AS hash FROM latex_account_session_activity WHERE scope_hash = ?1 AND expires_at > ?2
      UNION ALL SELECT session.token_hash AS hash FROM latex_account_revocation_tokens AS scope
      JOIN latex_account_sessions AS session USING (token_hash)
      WHERE scope.scope_hash = ?1 AND scope.kind = 'session' AND session.expires_at > ?2`);
    const removeScopeSessions = db.prepare(`DELETE FROM latex_account_sessions WHERE (?2 IS NULL OR account_id = ?2)
      AND ((?2 IS NOT NULL AND token_hash = ?1) OR token_hash IN
       (SELECT session_hash FROM latex_account_session_activity WHERE scope_hash = ?1
        UNION SELECT token_hash FROM latex_account_revocation_tokens WHERE scope_hash = ?1 AND kind = 'session'))`);
    const deviceSessions = db.prepare(`SELECT session.token_hash AS hash, session.expires_at AS originalExpiry,
      activity.expires_at AS renewedExpiry, activity.device_label AS label,
      COALESCE(activity.scope_hash, alias.scope_hash, session.token_hash) AS scopeHash
      FROM latex_account_sessions AS session
      LEFT JOIN latex_account_session_activity AS activity ON activity.session_hash = session.token_hash
      LEFT JOIN latex_account_revocation_tokens AS alias ON alias.kind = 'session'
        AND alias.token_hash = session.token_hash AND alias.expires_at > ?2
      WHERE session.account_id = ?1 AND COALESCE(activity.expires_at, session.expires_at) > ?2
      ORDER BY COALESCE(activity.expires_at, session.expires_at) DESC, session.token_hash`);
    const removeAccountFlows = db.prepare(`DELETE FROM latex_account_login_flows WHERE scope_hash IN (
      SELECT activity.scope_hash FROM latex_account_session_activity AS activity
        JOIN latex_account_sessions AS session ON session.token_hash = activity.session_hash WHERE session.account_id = ?1
      UNION SELECT scope.scope_hash FROM latex_account_revocation_tokens AS scope JOIN latex_account_sessions USING (token_hash)
        WHERE scope.kind = 'session' AND account_id = ?1) OR link_session_hash IN (
      SELECT token_hash FROM latex_account_sessions WHERE account_id = ?1)`);
    const removeAccountSessions = db.prepare('DELETE FROM latex_account_sessions WHERE account_id = ?');
    const rotatedOriginal = db.prepare(`SELECT 1 FROM latex_account_session_activity
      WHERE session_hash = ?1 AND current_token_hash <> ?1`);
    const sourceRate = prepareAuthSourceRates(db);
    const challenges = prepareAccountEmailChallenges(db, { policy, sourceRate });
    const passwords = prepareAccountPasswords(db, { policy, sourceRate });
    const closure = prepareAccountClosure(db, { secret, proofLifetime: recentAuthenticationMs, challenges, provedAddress,
      readDisplayName, removeAccountFlows, removeAccountSessions, issueSession });
    const reserveChallenge = prepareAccountChallengeUses(db);
    const activity = prepareAccountSessionActivity(db, {
      read: credentials, transact: tryRenewal, sessionScope: activeSessionScope,
      rememberCredential: (...args) => writeCredentialScope.run(...args),
      shortenCredential: (hash, expiresAt) => shortenCredentialScope.run(expiresAt, hash, expiresAt),
    });

    function tryRenewal(run) {
      // An optional activity write must leave a successful response intact if storage cannot renew it.
      if (!liveServer) db.exec('PRAGMA busy_timeout = 0');
      try { return transact(run); }
      catch (error) {
        const full = error?.code === 'ERR_SQLITE_ERROR' && (error.errcode & 0xff) === 13; // SQLITE_FULL
        if (!full && !isAccountDatabaseContention(error)) throw error;
        return null;
      } finally { if (!liveServer) db.exec('PRAGMA busy_timeout = 5000'); }
    }

    function otherGoogleAddress(email, accountId, time) {
      return knownGoogleAddress.get({ $email: email, $ignore: accountId, $emailIssuer: accountEmailIssuer, $time: time });
    }

    function recentSession(hash, time) {
      const session = hash && sessionAccount.get(hash, time);
      const age = time - (session?.originalExpiry - sessionRotationMs);
      return age >= 0 && age < recentAuthenticationMs ? session : null;
    }

    function issueSession(accountId, email, scope, time, userAgent, authenticatedAt = time) {
      pruneSessions.run(time);
      pruneScopes.run(time);
      if (scope) removeScopeSessions.run(scope, null);
      const token = secret();
      const hash = digest(token);
      // Older binaries can only accept the first cookie through its original 24-hour lifetime.
      addSession.run(hash, accountId, authenticatedAt + sessionRotationMs);
      if (email) addSessionEmail.run(hash, email);
      activity.issue(token, hash, accountId, scope ?? hash, time, authenticatedAt, accountDeviceLabel(userAgent));
      return token;
    }

    function browserDevices(token, time = now()) {
      const credential = credentials.current(token, time);
      if (!credential) return null;
      const rows = deviceSessions.all(credential.accountId, time);
      const current = rows.find(({ hash }) => hash === credential.hash);
      return current ? { accountId: credential.accountId, checkpointOwner: credential.checkpointOwner, current, rows } : null;
    }

    function closureApplicant(token, checkpointOwner, time) {
      const state = browserDevices(token, time);
      if (!state) return { error: 'sign-in-required' };
      if (checkpointOwner !== state.checkpointOwner) return { error: 'review-session-changed' };
      if (!recentSession(state.current.hash, time)) return { error: 'account-reauthenticate' };
      return state;
    }

    function deviceTargets(state, id) {
      return state.rows.filter(({ scopeHash }) => scopeHash !== state.current.scopeHash &&
        (id === null || id === accountDeviceId(state.accountId, scopeHash)));
    }

    function activeSessionScope(hash, time, bind = true) {
      const session = hash && sessionAccount.get(hash, time);
      if (!session) return null;
      if (session.scopeHash) return session.scopeHash;
      const known = lookupScope.get('session', hash, time);
      if (known) return known.scopeHash;
      if (bind) rememberScope.run('session', hash, hash, session.expiresAt);
      return hash;
    }

    function bindLogin(hash, scope, expiresAt) {
      bindFlow.run(scope, hash);
      rememberScope.run('login', hash, scope, expiresAt);
      return scope;
    }

    function presentedLoginScope(hash, time, inherited, bind = true) {
      if (!hash) return null;
      const known = lookupScope.get('login', hash, time);
      if (known) return known.scopeHash;
      const legacy = loginFlow.get(hash, time);
      if (!legacy) return null;
      const scope = legacy.scopeHash ?? inherited ?? hash;
      return bind ? bindLogin(hash, scope, legacy.expiresAt) : scope;
    }

    function logoutTarget(token, loginToken, time, bind) {
      const presentedHash = accountBrowserTokenDigest(token);
      const activeHash = credentials.hash(token, time);
      const activeScope = activeSessionScope(activeHash, time, bind);
      // Retired cookies can identify the browser that received a replacement.
      const sessionScope = activeScope ?? (presentedHash && !rotatedOriginal.get(presentedHash) &&
        lookupScope.get('session', presentedHash, time)?.scopeHash);
      if (presentedHash && !sessionScope) return {};
      const loginScope = presentedLoginScope(loginTokenHash(loginToken), time, activeScope, bind);
      return { scope: sessionScope ?? loginScope, sessionScope, loginScope, activeHash };
    }

    let invitationLogin;
    function invitationLookup() {
      // The server opens session storage before it initializes the project schema.
      return invitationLogin ??= prepareLatexInvitationLogin(db, { commenterInvitationsEnabled });
    }

    function expiredInvitationIssue(hash, state, previous, time, claimed) {
      if (!accountToken(state)) return null;
      const expired = expiredInvitationFlow.get(hash, state, time, Number(claimed));
      if (!expired) return null;
      const previousHash = credentials.hash(previous, time);
      if (previousHash && sessionAccount.get(previousHash, time)) {
        const scope = activeSessionScope(previousHash, time);
        if (scope !== expired.scopeHash) return null;
      }
      // Recovery only. Keep the claim deadline and any cookies belonging to a newer login.
      const available = invitationLookup().byId(expired.invitationId, time);
      if (available && (claimed || !expired.returnPath)) return null;
      return { language: expired.language, locale: expired.locale, returnPath: expired.returnPath,
        error: available ? 'sign-in-incomplete' : 'invite-unavailable', preserveLoginCookie: true };
    }

    if (liveServer) db.exec('PRAGMA busy_timeout = 0');
    return {
      createLogin(language = null, previous, previousLogin, { invitationToken, locale = null, returnPath = null, linkGoogle = false, clientAddress } = {}) {
        return transact(() => {
          const time = now();
          const previousHash = credentials.hash(previous, time);
          if (linkGoogle && !recentSession(previousHash, time)) return { error: 'account-reauthenticate' };
          const invitation = invitationToken === undefined ? null : invitationLookup().byToken(invitationToken, time);
          const rateTime = rateNow();
          const budget = minuteRateBudget(loginBudget.get(), rateTime, maxLoginStartsPerMinute);
          const addressRate = sourceRate('login-ip', clientAddress, rateTime, [[minuteMilliseconds, policy.loginPerIp]]);
          const account = previousHash && sessionAccount.get(previousHash, time);
          const accountRate = sourceRate('login-account', account?.accountId, rateTime, [[minuteMilliseconds, policy.loginPerAccount]]);
          const retryAfterSeconds = Math.max(budget.retryAfterSeconds, addressRate?.retryAfterSeconds ?? 0,
            accountRate?.retryAfterSeconds ?? 0);
          if (retryAfterSeconds) return { retryAfterSeconds };
          // The full prefixed credential is hashed so an older server cannot claim this flow.
          const token = invitation ? invitationLoginPrefix + secret() : secret();
          const state = secret();
          const nonce = secret();
          const codeVerifier = secret();
          const hash = digest(token);
          pruneFlows.run(time);
          pruneScopes.run(time);
          const sessionScope = activeSessionScope(previousHash, time);
          const loginScope = presentedLoginScope(loginTokenHash(previousLogin), time, sessionScope);
          // An alias outlives retirement so logout can still match it. Begin inherits only a live scope.
          const activeLogin = loginScope && (scopedFlow.get(loginScope, time) || scopedSession.get(loginScope, time));
          const scope = sessionScope ?? (activeLogin ? loginScope : hash);
          const expiresAt = Math.min(time + loginLifetimeSeconds * 1000, invitation?.expiresAt ?? Infinity);
          removeScopeFlows.run(scope);
          addFlow.run(hash, state, nonce, codeVerifier, expiresAt, language, scope, invitation?.id ?? null, locale,
            returnPath, linkGoogle ? previousHash : null, closure.version(), Number(!account));
          rememberScope.run('login', hash, scope, expiresAt);
          writeLoginBudget.run(budget.minute, budget.starts + 1);
          addressRate?.record();
          accountRate?.record();
          return { token, state, nonce, codeChallenge: digest(codeVerifier) };
        });
      },
      claimLogin(token, state, previous) {
        if (!accountLoginToken(token) || !accountToken(state)) return null;
        return transact(() => {
          const time = now();
          const hash = digest(token);
          const claim = claimFlow.get(time, hash, state, time);
          if (!claim) return isInvitationLoginToken(token) ? expiredInvitationIssue(hash, state, previous, time, false) : null;
          if (claim.invitationId && !invitationLookup().byId(claim.invitationId, time)) {
            finishFlow.get(hash, time);
            return { language: claim.language, locale: claim.locale, returnPath: claim.returnPath, error: 'invite-unavailable' };
          }
          if (!claim.scopeHash) {
            const scope = activeSessionScope(credentials.hash(previous, time), time) ?? hash;
            if (scopedFlow.get(scope, time)) {
              finishFlow.get(hash, time);
              return null;
            }
            bindLogin(hash, scope, claim.expiresAt);
          }
          const { linkSessionHash, ...flow } = claim;
          return { ...flow, linkGoogle: Boolean(linkSessionHash && linkSessionHash === credentials.hash(previous, time)) };
        });
      },
      claimedLoginIsCurrent(token, state, previous) {
        if (!accountLoginToken(token) || !accountToken(state)) return false;
        const time = now();
        const flow = claimedFlow.get(digest(token), state, time);
        return Boolean(flow && (!flow.linkSessionHash ||
          flow.linkSessionHash === credentials.hash(previous, time) && sessionAccount.get(flow.linkSessionHash, time)));
      },
      discardLogin(token) {
        return accountLoginToken(token) && Boolean(finishFlow.get(digest(token), now()));
      },
      completeLogin(loginToken, { issuer, subject, displayName, verifiedEmail, authoritativeEmail },
        { state, previous, existingAccountOnly = false, userAgent } = {}) {
        if (typeof issuer !== 'string' || !issuer || typeof subject !== 'string' || !subject) {
          throw new TypeError('A verified issuer and subject are required.');
        }
        return transact(() => {
          const time = now();
          const loginHash = digest(loginToken);
          const email = normalizeInvitationEmail(verifiedEmail);
          const retired = closure.retiredLogin(loginHash, issuer, subject, email);
          const finished = finishFlow.get(loginHash, time);
          if (!finished) return isInvitationLoginToken(loginToken) ? expiredInvitationIssue(loginHash, state, previous, time, true) : null;
          if (!finished.scopeHash) return null;
          if (retired || issuer === closedAccountIssuer) return { error: 'account-session-changed' };
          const controlsMailbox = email && issuer === 'https://accounts.google.com' && authoritativeEmail === true;
          if (finished.invitationId) {
            const invitation = invitationLookup().byId(finished.invitationId, time);
            if (!invitation) return { error: 'invite-unavailable' };
            if (!email) return { error: 'invite-email-unverified' };
            if (email !== invitation.email) return { error: 'invite-email-mismatch' };
          }
          if (issuer === accountEmailIssuer) throw new TypeError('The identity provider cannot issue email credentials.');
          let identity = identityAccount.get(issuer, subject) ?? linkedAccount.get(issuer, subject);
          const mailbox = !identity && email && emailAccount.get(email);
          const target = identity ?? mailbox;
          if (target) {
            const pending = closure.signIn(target.accountId, time, { version: finished.closureVersion,
              allowProof: identity && finished.signedOut && !previous && !existingAccountOnly &&
                !finished.invitationId && !finished.linkSessionHash,
              email: email ?? provedAddress.get(target.accountId)?.email });
            if (pending) return pending;
          }
          if (existingAccountOnly) {
            if (!identity || finished.invitationId || finished.linkSessionHash) return null;
            return issueSession(identity.accountId, provedAddress.get(identity.accountId)?.email, finished.scopeHash, time, userAgent);
          }
          if (finished.linkSessionHash) {
            const session = finished.linkSessionHash === credentials.hash(previous, time) && sessionAccount.get(finished.linkSessionHash, time);
            if (!session) return { error: 'account-session-changed' };
            if (identity && identity.accountId !== session.accountId) return { error: 'account-link-conflict' };
            if (!identity) {
              if (accountIdentity.get(session.accountId)?.issuer !== accountEmailIssuer || googleLinked.get(session.accountId)) {
                return { error: 'account-link-conflict' };
              }
              addGoogleLink.run(issuer, subject, session.accountId);
              removeAccountFlows.run(session.accountId);
              removeAccountSessions.run(session.accountId);
              identity = session;
            }
          }
          if (!identity) {
            if (mailbox) {
              if (!controlsMailbox || accountIdentity.get(mailbox.accountId)?.issuer !== accountEmailIssuer ||
                  googleLinked.get(mailbox.accountId) || otherGoogleAddress(email, mailbox.accountId, time)) {
                return { error: 'account-google-link-required' };
              }
              addGoogleLink.run(issuer, subject, mailbox.accountId);
              identity = mailbox;
            } else {
              if (controlsMailbox && otherGoogleAddress(email, null, time)) return { error: 'account-google-link-required' };
              identity = { accountId: randomUUID() };
              addIdentity.run(issuer, subject, identity.accountId);
            }
          }
          const name = accountDisplayName(displayName);
          if (name !== null) writeDisplayName.run(identity.accountId, name);
          if (controlsMailbox && !provedAddress.get(identity.accountId) && !emailAccount.get(email) &&
              !otherGoogleAddress(email, identity.accountId, time)) setProvedAddress.run(identity.accountId, email);
          if (email) noteGoogleAddress.run(identity.accountId, email);
          return issueSession(identity.accountId, email ?? provedAddress.get(identity.accountId)?.email, finished.scopeHash, time, userAgent);
        });
      },
      accountProfile(token) {
        const time = now();
        const hash = credentials.hash(token, time);
        const session = hash && invitationSession.get(hash, time);
        if (!session) return null;
        const { accountId, verifiedEmail } = session;
        const emailSignIn = provedAddress.get(accountId)?.email ?? null;
        return { displayName: readDisplayName.get(accountId)?.displayName ?? null, verifiedEmail: emailSignIn ?? verifiedEmail,
          emailSignIn, googleLinked: accountIdentity.get(accountId)?.issuer !== accountEmailIssuer || Boolean(googleLinked.get(accountId)),
          recentAuthentication: Boolean(recentSession(hash, time)),
          ...(passwords.configured(accountId) && { passwordConfigured: true }) };
      },
      updateAccountDisplayName(token, checkpointOwner, value) {
        const displayName = accountDisplayName(value);
        if (displayName === null) return { error: 'account-display-name-input' };
        return transact(() => {
          const time = now();
          const session = credentials.current(token, time);
          if (!session) return { error: 'sign-in-required' };
          if (checkpointOwner !== session.checkpointOwner) return { error: 'review-session-changed' };
          writeDisplayNameOverride.run(session.accountId, displayName);
          return { displayName };
        });
      },
      accountOnboarding(token) {
        const time = now();
        const live = credentials.current(token, time);
        const session = live && onboardingSession.get(live.hash, time);
        return session ? { signedIn: true, checkpointOwner: live.checkpointOwner, completed: Boolean(session.completed) } : { signedIn: false };
      },
      completeAccountOnboarding(token, checkpointOwner) {
        return transact(() => {
          const time = now();
          const session = credentials.current(token, time);
          if (!session) return { error: 'sign-in-required' };
          if (checkpointOwner !== session.checkpointOwner) return { error: 'review-session-changed' };
          completeOnboarding.run(session.accountId);
          return { signedIn: true, checkpointOwner, completed: true };
        });
      },
      startEmail({ email, purpose, token, previous, clientAddress, mailQuota }) {
        return transact(() => {
          const time = now();
          const hash = credentials.hash(token, time);
          const active = hash && sessionAccount.get(hash, time);
          const sessionHash = active ? hash : null;
          if (purpose === 'link-email' && !recentSession(sessionHash, time)) return { error: 'account-reauthenticate' };
          const targetAccountId = accountPasswordPurposes.has(purpose) ? emailAccount.get(email)?.accountId ?? null : null;
          return challenges.start({ email, purpose, previous: accountBrowserTokenDigest(previous) ? previous : null, sessionHash,
            targetAccountId, time, rateTime: rateNow(), clientAddress, mailQuota });
        });
      },
      discardEmailChallenge(emailToken) {
        if (accountBrowserTokenDigest(emailToken)) transact(() => challenges.clear(emailToken));
      },
      emailStatus(token, emailToken, clientAddress, mailQuota) {
        if (!accountBrowserTokenDigest(emailToken)) return null;
        const time = now();
        const hash = credentials.hash(token, time);
        return challenges.status(emailToken, hash && sessionAccount.get(hash, time) ? hash : null, time, rateNow(), clientAddress, mailQuota);
      },
      emailVerificationPreview({ token, emailToken, code, purpose }) {
        if (!accountBrowserTokenDigest(emailToken)) return null;
        const time = now();
        const hash = credentials.hash(token, time);
        const current = hash && sessionAccount.get(hash, time);
        const proved = challenges.verifiedDetails(emailToken, code, current ? hash : null, time, purpose);
        if (!proved) return null;
        return { accountId: proved.purpose === 'link-email' ? current?.accountId : proved.targetAccountId };
      },
      verifyEmail({ token, loginToken, emailToken, code, purpose: expectedPurpose, credential, userAgent }) {
        if (!accountBrowserTokenDigest(emailToken)) return { error: 'email-code-unavailable' };
        return transact(() => {
          const time = now();
          const hash = credentials.hash(token, time);
          const current = hash && sessionAccount.get(hash, time);
          const verified = challenges.verify(emailToken, code, current ? hash : null, time, expectedPurpose);
          if (verified.error) return verified;
          const { email, purpose } = verified;
          let account = emailAccount.get(email);
          if (account) {
            const pending = closure.signIn(account.accountId, time, { allowProof: purpose === 'sign-in' && !token, email });
            if (pending) return pending;
          }
          const passwordProof = accountPasswordPurposes.has(purpose);
          if (passwordProof) {
            if (!credential) return { error: 'email-code-unavailable' };
            if (verified.targetAccountId !== (account?.accountId ?? null)) return { error: 'account-password-unavailable' };
            if (purpose === 'reset-password' && !account) return { error: 'account-password-unavailable' };
            if (purpose === 'register-password' && account && passwords.configured(account.accountId)) {
              return { error: 'account-password-exists' };
            }
          }
          const activeScope = current ? activeSessionScope(hash, time) : null;
          const scope = activeScope ?? presentedLoginScope(loginTokenHash(loginToken), time, null);
          if (purpose === 'link-email') {
            // The exact signed-in session authorizes binding. A fresh proof also verifies the new mailbox.
            if (!current) return { error: 'account-session-changed' };
            if (account && account.accountId !== current.accountId) return { error: 'account-link-conflict' };
            if (otherGoogleAddress(email, current.accountId, time)) {
              return { error: 'account-link-conflict' };
            }
            account = current;
            const previousEmail = provedAddress.get(account.accountId)?.email;
            if (previousEmail && previousEmail !== email) challenges.clearMailbox(previousEmail);
            setProvedAddress.run(account.accountId, email);
            challenges.clearMailbox(email);
            removeAccountFlows.run(account.accountId);
            removeAccountSessions.run(account.accountId);
          } else if (!account) {
            if (otherGoogleAddress(email, null, time)) {
              return { error: 'account-email-link-required' };
            }
            account = { accountId: randomUUID() };
            addIdentity.run(accountEmailIssuer, randomUUID(), account.accountId);
            setProvedAddress.run(account.accountId, email);
          }
          if (passwordProof) {
            passwords.write(account.accountId, credential);
            challenges.clearMailbox(email);
            removeAccountFlows.run(account.accountId);
            removeAccountSessions.run(account.accountId);
          }
          if (scope) removeScopeFlows.run(scope);
          return { token: issueSession(account.accountId, email, scope, time, userAgent) };
        });
      },
      reserveAccountChallenge(token, clientAddress) {
        return transact(() => {
          const time = rateNow();
          const source = sourceRate('challenge-ip', clientAddress, time, [[minuteMilliseconds, 30]]);
          if (source.retryAfterSeconds) return { local: true, retryAfterSeconds: source.retryAfterSeconds };
          const check = reserveChallenge(token, time);
          if (check.replay || check.retryAfterSeconds) return check;
          // Bound outbound work separately. Invalid proofs must not spend verified capacity.
          const work = sourceRate('challenge-work', 'provider', time, [[minuteMilliseconds, 360]]);
          if (work.retryAfterSeconds) return { retryAfterSeconds: work.retryAfterSeconds };
          source.record();
          work.record();
          return {};
        });
      },
      confirmAccountChallenge(token) {
        // Recheck the cap and replay window atomically after verification.
        return transact(() => reserveChallenge(token, rateNow(), true));
      },
      reservePasswordAttempt(email, clientAddress) {
        return transact(() => {
          const reservation = passwords.reserve(email, rateNow(), clientAddress);
          if (reservation.credential) reservation.credential.closureVersion = closure.version();
          return reservation;
        });
      },
      signInPassword({ email, credential, token, loginToken, emailToken, userAgent }) {
        return transact(() => {
          if (!sameAccountPassword(credential, passwords.read(email))) return null;
          const time = now();
          const pending = closure.signIn(credential.accountId, time, { version: credential.closureVersion ?? 0, allowProof: !token, email });
          if (pending) return pending;
          const scope = activeSessionScope(credentials.hash(token, time), time) ?? presentedLoginScope(loginTokenHash(loginToken), time, null);
          if (scope) removeScopeFlows.run(scope);
          if (accountBrowserTokenDigest(emailToken)) challenges.clear(emailToken);
          return issueSession(credential.accountId, email, scope, time, userAgent);
        });
      },
      bindBrowserToken(token) { return credentials.bind(token, now()); },
      refreshBrowserToken(token) { return activity.refresh(token, now()); },
      principal(token) {
        const account = credentials.current(token, now());
        return account ? { accountId: account.accountId } : null;
      },
      prepareNamedRoomPresence({ includeDisplayName = true } = {}) {
        // The account server calls this after the shared project schema has been opened.
        // Authorization and roster reads share the same live membership predicate.
        // Ordinary frames and timer saves do not need either display name table.
        const nameColumn = includeDisplayName
          ? ', COALESCE(custom.display_name, profile.display_name) AS displayName' : '';
        const nameJoins = includeDisplayName ? `
          LEFT JOIN latex_account_display_names AS profile ON profile.account_id = session.account_id
          LEFT JOIN latex_account_display_name_overrides AS custom ON custom.account_id = session.account_id` : '';
        // Keep one indexed input row. Positional binds avoid creating and
        // enumerating a parameter object for every seat on every sweep.
        const readPresence = db.prepare(`WITH input(hash, project, now) AS (VALUES (?, ?, ?))
          SELECT session.account_id AS accountId,
          CASE WHEN project.owner_id = session.account_id THEN 'owner' ELSE member.role END AS role${nameColumn}
          FROM input JOIN latex_account_live_sessions AS session ON session.token_hash = input.hash
          JOIN latex_projects AS project ON project.id = input.project
          LEFT JOIN latex_project_members AS member ON member.project_id = project.id AND member.account_id = session.account_id
          ${nameJoins}
          WHERE session.expires_at > input.now
            AND (project.owner_id = session.account_id OR member.role = 'editor')`);
        return (token, projectId) => {
          const time = now();
          const hash = credentials.hash(token, time);
          return hash ? readPresence.get(hash, projectId, time) ?? null : null;
        };
      },
      invitationPrincipal(token) {
        const time = now();
        const hash = credentials.hash(token, time);
        return hash ? invitationSession.get(hash, time) ?? null : null;
      },
      invitationInboxPrincipal(token) {
        const time = now();
        const hash = credentials.hash(token, time);
        return hash ? invitationInboxSession.get(hash, time) ?? null : null;
      },
      pilotAccountCode(token) {
        const time = now();
        const hash = credentials.hash(token, time);
        const account = hash && sessionAccount.get(hash, time);
        if (!account) return null;
        const seconds = Math.floor(Math.min(account.expiresAt, time + pilotCodeLifetime) / 1000);
        const pilotCodeExpiresAt = seconds * 1000;
        if (pilotCodeExpiresAt <= time) return null;
        const expires = seconds.toString(36);
        return { pilotCode: `FE1.${expires}.${pilotCodeProof(account.pilotKey ?? hash, expires).toString('base64url')}`, pilotCodeExpiresAt };
      },
      displayName({ accountId }) {
        return readDisplayName.get(accountId)?.displayName ?? null;
      },
      requestAccountClosure(token, checkpointOwner, operationId, beforeRevoke) {
        const initial = closureApplicant(token, checkpointOwner, now());
        if (initial.error) return initial;
        const revoked = new Set(initial.rows.map(({ hash }) => hash));
        beforeRevoke(revoked);
        try {
          return transact(() => {
            const time = now();
            const current = closureApplicant(token, checkpointOwner, time);
            if (current.error) return current;
            if (current.rows.some(({ hash }) => !revoked.has(hash))) return { error: 'account-devices-changed' };
            const receipt = closure.request(current.accountId, operationId, time);
            return receipt.error ? receipt : { ...receipt, revoked };
          });
        } catch (error) {
          if (error.code === 'owned-projects' || error.code === 'asset-work-in-flight') return { error: error.code };
          throw error;
        }
      },
      accountClosure(token) { return closure.status(token, now()); },
      discardAccountClosureProof(token) { closure.discard(token); },
      withdrawAccountClosure(token, requestId, userAgent) {
        return transact(() => closure.withdraw(token, requestId, now(), userAgent));
      },
      listDevices(token) {
        const state = browserDevices(token);
        if (!state) return { error: 'sign-in-required' };
        const devices = new Map();
        for (const session of state.rows) {
          if (devices.has(session.scopeHash)) continue;
          const firstSignedInAt = deviceTime(session.originalExpiry - sessionRotationMs);
          devices.set(session.scopeHash, {
            id: accountDeviceId(state.accountId, session.scopeHash),
            label: deviceLabelPattern.test(session.label ?? '') ? session.label : 'Unknown browser',
            firstSignedInAt,
            lastActiveAt: session.renewedExpiry === null ? firstSignedInAt : deviceTime(session.renewedExpiry - sessionLifetimeSeconds * 1000),
            current: session.scopeHash === state.current.scopeHash,
          });
        }
        return { devices: [...devices.values()].sort((first, second) => Number(second.current) - Number(first.current)) };
      },
      revokeDevices(token, id, beforeRevocation) {
        const initial = browserDevices(token);
        if (!initial) return { error: 'sign-in-required' };
        if (id === accountDeviceId(initial.accountId, initial.current.scopeHash)) return { error: 'account-device-current' };
        const targets = deviceTargets(initial, id);
        if (!targets.length) return id === null ? { revoked: new Set() } : { error: 'account-device-unavailable' };
        const hashes = new Set(targets.map(({ hash }) => hash));
        beforeRevocation(hashes);
        return transact(() => {
          const current = browserDevices(token);
          if (!current || current.current.hash !== initial.current.hash || current.accountId !== initial.accountId) {
            return { error: 'sign-in-required' };
          }
          const remaining = deviceTargets(current, id);
          if (remaining.some(({ hash }) => !hashes.has(hash))) return { error: 'account-devices-changed' };
          for (const scope of new Set(remaining.map(({ scopeHash }) => scopeHash))) {
            removeScopeFlows.run(scope);
            removeScopeSessions.run(scope, current.accountId);
          }
          return { revoked: hashes };
        });
      },
      revoke(token, loginToken, emailToken, beforeRevocation) {
        // Draft storage needs its own transaction. Resolve the affected writers
        // without mutating login state, then check again while holding the lock.
        const prepared = new Set();
        if (beforeRevocation) {
          const time = now();
          const { scope, activeHash } = logoutTarget(token, loginToken, time, false);
          if (activeHash) prepared.add(activeHash);
          if (scope) for (const { hash } of scopedSession.all(scope, time)) prepared.add(hash);
          if (prepared.size) beforeRevocation(prepared);
        }
        return transact(() => {
          const time = now();
          if (accountBrowserTokenDigest(emailToken)) challenges.clear(emailToken);
          pruneScopes.run(time);
          const { scope, sessionScope, loginScope } = logoutTarget(token, loginToken, time, true);
          if (scope) {
            if (beforeRevocation && scopedSession.all(scope, time).some(({ hash }) => !prepared.has(hash))) {
              throw Object.assign(new Error('The browser session changed while saving.'), { code: 'working-draft-busy' });
            }
            removeScopeFlows.run(scope);
            removeScopeSessions.run(scope, null);
          }
          return { session: Boolean(sessionScope), login: Boolean(loginScope && loginScope === scope) };
        });
      },
      close() { closeLatexAccountWriterDatabase(db, writerLease); },
    };
  } catch (error) {
    closeLatexAccountWriterDatabase(db, writerLease);
    throw error;
  }
}
