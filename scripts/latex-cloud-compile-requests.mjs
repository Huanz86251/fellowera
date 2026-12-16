import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { proposalDisplayName } from '../src/latex/accountAiTasks.js';
import { mcpProjectAttribution } from './latex-account-ai-tasks.mjs';
import { accountToken, activeAccountSessionTable, prepareAccountSessionRead } from './latex-account-session-credentials.mjs';
import { latexMcpCompileRequestWrite } from './latex-account-mcp-authorization.mjs';
import { latexMcpCompileRequestSchema, prepareLatexMcpCompileRequests } from './latex-account-mcp-compile-requests.mjs';

const id = /^[A-Za-z0-9_-]{1,128}$/u;
const generationPattern = /^[a-f0-9]{64}$/u;
const maxProjectDevices = 32;

export const latexCloudCompileRequestSchema = `
  ${latexMcpCompileRequestSchema}
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_approvals (
    project_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    epoch TEXT NOT NULL,
    PRIMARY KEY (project_id, grant_id),
    FOREIGN KEY (grant_id, project_id) REFERENCES latex_mcp_oauth_granted_projects(grant_id, project_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_team_approvals (
    project_id TEXT PRIMARY KEY REFERENCES latex_projects(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL,
    epoch TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_editor_approvals (
    project_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    editor_id TEXT NOT NULL,
    epoch TEXT NOT NULL,
    PRIMARY KEY (project_id, grant_id),
    FOREIGN KEY (grant_id, project_id) REFERENCES latex_mcp_oauth_granted_projects(grant_id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, editor_id) REFERENCES latex_project_members(project_id, account_id) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS latex_mcp_compile_devices (
    project_id TEXT NOT NULL REFERENCES latex_projects(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL REFERENCES latex_account_sessions(token_hash) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    epoch TEXT NOT NULL,
    PRIMARY KEY (project_id, session_hash)
  );
  CREATE TRIGGER IF NOT EXISTS latex_mcp_compile_owner_changed AFTER UPDATE OF owner_id ON latex_projects
    WHEN NEW.owner_id IS NOT OLD.owner_id BEGIN
      DELETE FROM latex_mcp_compile_approvals WHERE project_id = OLD.id;
      DELETE FROM latex_mcp_compile_devices WHERE project_id = OLD.id;
    END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_compile_editor_removed AFTER DELETE ON latex_project_members BEGIN
    DELETE FROM latex_mcp_compile_devices WHERE project_id = OLD.project_id AND account_id = OLD.account_id;
  END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_compile_editor_downgraded AFTER UPDATE OF role ON latex_project_members
    WHEN OLD.role = 'editor' AND NEW.role <> 'editor' BEGIN
      DELETE FROM latex_mcp_compile_devices WHERE project_id = OLD.project_id AND account_id = OLD.account_id;
    END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_compile_team_owner_changed AFTER UPDATE OF owner_id ON latex_projects
    WHEN NEW.owner_id IS NOT OLD.owner_id BEGIN
      DELETE FROM latex_mcp_compile_team_approvals WHERE project_id = OLD.id;
      DELETE FROM latex_mcp_compile_editor_approvals WHERE project_id = OLD.id;
    END;
  CREATE TRIGGER IF NOT EXISTS latex_mcp_compile_team_editor_downgraded AFTER UPDATE OF role ON latex_project_members
    WHEN OLD.role = 'editor' AND NEW.role <> 'editor' BEGIN
      DELETE FROM latex_mcp_compile_editor_approvals WHERE project_id = OLD.project_id AND editor_id = OLD.account_id;
    END;
`;

export const latexTrustedPdfApprovalSchema = `
  CREATE TABLE IF NOT EXISTS latex_mcp_trusted_pdf_approvals (
    project_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    epoch TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    PRIMARY KEY (project_id, grant_id),
    FOREIGN KEY (project_id, grant_id) REFERENCES latex_mcp_compile_approvals(project_id, grant_id) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS latex_trusted_pdf_visibility_added AFTER INSERT ON latex_mcp_file_visibility BEGIN
    INSERT INTO latex_mcp_trusted_pdf_approvals (project_id, grant_id, owner_id, epoch, enabled)
      SELECT project_id, grant_id, owner_id, lower(hex(randomblob(16))), 0
      FROM latex_mcp_compile_approvals WHERE project_id = NEW.project_id
      ON CONFLICT (project_id, grant_id) DO UPDATE SET epoch = excluded.epoch, enabled = 0;
  END;
`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function validId(value) {
  return typeof value === 'string' && id.test(value);
}

function pdfGeneration(compileEpoch, pdfEpoch) {
  return createHash('sha256').update(JSON.stringify([compileEpoch, pdfEpoch ?? null])).digest('hex');
}

export function prepareLatexCloudCompileRequests(db, {
  transaction, grants, resource, memberProjectFor, currentFileVisibility, readTrustedPdfSource, now,
}) {
  const sessions = prepareAccountSessionRead(db);
  const approval = db.prepare(`SELECT a.epoch FROM latex_mcp_compile_approvals AS a
    JOIN latex_projects AS p ON p.id = a.project_id AND p.owner_id = a.owner_id
    WHERE a.project_id = ? AND a.grant_id = ? AND a.owner_id = ?`);
  const enableApproval = db.prepare('INSERT OR IGNORE INTO latex_mcp_compile_approvals VALUES (?, ?, ?, ?)');
  const disableApproval = db.prepare('DELETE FROM latex_mcp_compile_approvals WHERE project_id = ? AND grant_id = ? AND owner_id = ?');
  const teamApproval = db.prepare(`SELECT a.epoch FROM latex_mcp_compile_team_approvals AS a
    JOIN latex_projects AS p ON p.id = a.project_id AND p.owner_id = a.owner_id WHERE a.project_id = ?`);
  const enableTeam = db.prepare('INSERT OR IGNORE INTO latex_mcp_compile_team_approvals VALUES (?, ?, ?)');
  const disableTeam = db.prepare('DELETE FROM latex_mcp_compile_team_approvals WHERE project_id = ? AND owner_id = ?');
  const editorApproval = db.prepare('SELECT epoch FROM latex_mcp_compile_editor_approvals WHERE project_id = ? AND grant_id = ? AND editor_id = ?');
  const enableEditor = db.prepare('INSERT OR IGNORE INTO latex_mcp_compile_editor_approvals VALUES (?, ?, ?, ?)');
  const disableEditor = db.prepare('DELETE FROM latex_mcp_compile_editor_approvals WHERE project_id = ? AND grant_id = ? AND editor_id = ?');
  const device = db.prepare('SELECT epoch FROM latex_mcp_compile_devices WHERE project_id = ? AND session_hash = ? AND account_id = ?');
  const countDevices = db.prepare(`SELECT count(*) AS total FROM latex_mcp_compile_devices AS d
    JOIN ${activeAccountSessionTable(db)} AS s ON s.token_hash = d.session_hash AND s.expires_at > ? WHERE d.project_id = ?`);
  const enableDevice = db.prepare('INSERT OR IGNORE INTO latex_mcp_compile_devices VALUES (?, ?, ?, ?)');
  const disableDevice = db.prepare('DELETE FROM latex_mcp_compile_devices WHERE project_id = ? AND session_hash = ? AND account_id = ?');
  const pdfApproval = readTrustedPdfSource && db.prepare(
    'SELECT epoch, enabled FROM latex_mcp_trusted_pdf_approvals WHERE project_id = ? AND grant_id = ? AND owner_id = ?');
  const savePdfApproval = readTrustedPdfSource && db.prepare(`
    INSERT INTO latex_mcp_trusted_pdf_approvals (project_id, grant_id, owner_id, epoch, enabled) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (project_id, grant_id) DO UPDATE SET epoch = excluded.epoch, enabled = excluded.enabled
  `);

  function canEnable(projectId, grantId, accountId) {
    return grants.allowsSelectedCompileConnection(projectId, grantId, accountId) && !currentFileVisibility(projectId);
  }

  function currentGrantApproval(projectId, grantId, accountId) {
    const { role } = memberProjectFor(accountId, projectId) ?? {};
    if (!['owner', 'editor'].includes(role) || !canEnable(projectId, grantId, accountId)) return null;
    if (role === 'owner') {
      const epoch = approval.get(projectId, grantId, accountId)?.epoch;
      return epoch ? { role, epoch } : null;
    }
    const team = teamApproval.get(projectId)?.epoch;
    const connection = editorApproval.get(projectId, grantId, accountId)?.epoch;
    // Both approvals must still identify the original request, even after a later opt-in.
    return team && connection ? { role, epoch: team + '_' + connection } : null;
  }

  const queue = prepareLatexMcpCompileRequests(db, {
    now,
    allowsRequester(projectId, { accountId, grantKind, grantId, grantEpoch }) {
      return grantKind === 'oauth' && currentGrantApproval(projectId, grantId, accountId)?.epoch === grantEpoch;
    },
    readBrowserConsent(projectId, { accountId, sessionHash }) {
      return device.get(projectId, sessionHash, accountId)?.epoch;
    },
  });

  function signedBrowser({ token, confirmation } = {}) {
    const principal = sessions.current(token, now());
    if (!principal) fail('sign-in-required');
    const { accountId, hash: sessionHash, checkpointOwner } = principal;
    if (!accountToken(confirmation) || !timingSafeEqual(Buffer.from(confirmation), Buffer.from(checkpointOwner))) {
      fail('review-session-changed');
    }
    return { accountId, checkpointOwner, sessionHash };
  }

  function namedRunner(browser, projectId, roomEpoch, verifyRoom) {
    const signed = signedBrowser(browser);
    const { role } = memberProjectFor(signed.accountId, projectId) ?? {};
    if (!['owner', 'editor'].includes(role) || !validId(roomEpoch) ||
        verifyRoom?.(projectId, signed.checkpointOwner, roomEpoch) !== true) fail('access-denied');
    return signed;
  }

  function projectOwner(browser, projectId) {
    const { accountId } = signedBrowser(browser);
    if (memberProjectFor(accountId, projectId)?.role !== 'owner') fail('access-denied');
    return accountId;
  }

  function forRequester(token, projectId, action, write = false) {
    if (!validId(projectId)) fail('compile-request-input');
    const result = grants.authorization.authenticate(token, resource, (scope) => {
      const requester = approvedRequester(scope, projectId);
      if (!requester) fail('access-denied');
      return action(requester, scope);
    }, write ? latexMcpCompileRequestWrite : false);
    if (!result) fail('access-denied');
    return result;
  }

  function approvedRequester({ accountId, grantId, allProjects, projectIds }, projectId) {
    if (allProjects || !projectIds?.includes(projectId)) return null;
    const approval = currentGrantApproval(projectId, grantId, accountId);
    return approval ? { accountId, grantId, grantKind: 'oauth', grantEpoch: approval.epoch, role: approval.role } : null;
  }

  function trustedPdfHead(requester, selection) {
    if (requester.role !== 'owner') fail('access-denied');
    const record = pdfApproval.get(selection.projectId, requester.grantId, requester.accountId);
    if (!record?.enabled) fail('access-denied');
    const head = queue.trustedPdfHead(requester, selection, { requireCurrent: true });
    return head && { ...head, pdfEpoch: record.epoch };
  }

  return {
    sweepExpired: queue.sweepExpired,
    ...(readTrustedPdfSource && {
      readPdfPageApproval(browser, { projectId, grantId }) {
        if (!validId(projectId) || !validId(grantId)) fail('compile-request-input');
        return transaction('BEGIN', () => {
          const owner = projectOwner(browser, projectId);
          const current = currentGrantApproval(projectId, grantId, owner);
          if (current?.role !== 'owner') return { available: false, enabled: false };
          const record = pdfApproval.get(projectId, grantId, owner);
          return { available: true, enabled: record?.enabled === 1, generation: pdfGeneration(current.epoch, record?.epoch) };
        });
      },

      setPdfPageApproval(browser, { projectId, grantId, enabled, generation }) {
        if (!validId(projectId) || !validId(grantId) || typeof enabled !== 'boolean' ||
            typeof generation !== 'string' || !generationPattern.test(generation)) fail('compile-request-input');
        return transaction('BEGIN IMMEDIATE', () => {
          const owner = projectOwner(browser, projectId);
          const current = currentGrantApproval(projectId, grantId, owner);
          if (current?.role !== 'owner') fail('access-denied');
          const record = pdfApproval.get(projectId, grantId, owner);
          if (generation !== pdfGeneration(current.epoch, record?.epoch)) fail('trusted-pdf-approval-changed');
          // Keep a disabled generation so a lost-response retry cannot restore withdrawn access.
          savePdfApproval.run(projectId, grantId, owner, randomUUID(), Number(enabled));
          return { enabled };
        });
      },

      canReadPdfPage(scope) {
        if (!db.isTransaction) throw new TypeError('PDF page eligibility requires the current authorization transaction.');
        return scope.projectIds?.some(projectId => {
          const requester = approvedRequester(scope, projectId);
          return requester?.role === 'owner' && pdfApproval.get(projectId, requester.grantId, requester.accountId)?.enabled === 1;
        }) === true;
      },

      readTrustedPdfHead(token, { projectId, expectedRevision }, { includeSource = false } = {}) {
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) fail('compile-request-input');
        return forRequester(token, projectId, requester => {
          const head = trustedPdfHead(requester, { projectId, expectedRevision });
          return { head, ...(head && includeSource && { source: readTrustedPdfSource(head) }) };
        });
      },

      stillAllowsTrustedPdf(head) {
        return transaction('BEGIN', () => {
          const current = currentGrantApproval(head.projectId, head.grantId, head.accountId);
          const record = pdfApproval.get(head.projectId, head.grantId, head.accountId);
          if (current?.role !== 'owner' || current.epoch !== head.browserEpoch || !record?.enabled || record.epoch !== head.pdfEpoch) return false;
          const ready = queue.trustedPdfHead({ accountId: head.accountId, grantKind: 'oauth', grantId: head.grantId,
            grantEpoch: current.epoch }, { projectId: head.projectId, expectedRevision: head.revision });
          return Boolean(ready && ready.requestId === head.requestId && ready.snapshotId === head.snapshotId &&
            ready.snapshotSha256 === head.snapshotSha256);
        });
      },
    }),
    readTeamApproval(browser, { projectId }) {
      if (!validId(projectId)) fail('compile-request-input');
      return transaction('BEGIN', () => {
        projectOwner(browser, projectId);
        return { enabled: Boolean(teamApproval.get(projectId)), available: !currentFileVisibility(projectId) };
      });
    },

    setTeamApproval(browser, { projectId, enabled }) {
      if (!validId(projectId) || typeof enabled !== 'boolean') fail('compile-request-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const accountId = projectOwner(browser, projectId);
        if (enabled) {
          if (currentFileVisibility(projectId)) fail('access-denied');
          enableTeam.run(projectId, accountId, randomUUID());
        } else disableTeam.run(projectId, accountId);
        return { enabled };
      });
    },

    readApproval(browser, { projectId, grantId }) {
      if (!validId(projectId) || !validId(grantId)) fail('compile-request-input');
      return transaction('BEGIN', () => {
        const { accountId } = signedBrowser(browser);
        const { role } = memberProjectFor(accountId, projectId) ?? {};
        if (!['owner', 'editor'].includes(role) ||
            !grants.allowsSelectedCompileConnection(projectId, grantId, accountId)) fail('access-denied');
        const record = role === 'owner' ? approval : editorApproval;
        const wholeSource = !currentFileVisibility(projectId);
        const waitingForOwner = role === 'editor' && wholeSource && !teamApproval.get(projectId);
        return { enabled: Boolean(record.get(projectId, grantId, accountId)), available: wholeSource && !waitingForOwner,
          ...(waitingForOwner && { waitingForOwner: true }) };
      });
    },

    setApproval(browser, { projectId, grantId, enabled }) {
      if (!validId(projectId) || !validId(grantId) || typeof enabled !== 'boolean') fail('compile-request-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const { accountId } = signedBrowser(browser);
        const { role } = memberProjectFor(accountId, projectId) ?? {};
        if (!['owner', 'editor'].includes(role)) fail('access-denied');
        if (enabled && !canEnable(projectId, grantId, accountId)) fail('access-denied');
        if (enabled && role === 'editor' && !teamApproval.get(projectId)) fail('compile-team-approval-required');
        const enable = role === 'owner' ? enableApproval : enableEditor;
        const disable = role === 'owner' ? disableApproval : disableEditor;
        if (enabled) enable.run(projectId, grantId, accountId, randomUUID());
        else disable.run(projectId, grantId, accountId);
        return { enabled };
      });
    },

    setDevice(browser, { projectId, roomEpoch, enabled }, verifyRoom) {
      if (!validId(projectId) || typeof enabled !== 'boolean') fail('compile-request-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const { accountId, sessionHash } = enabled ? namedRunner(browser, projectId, roomEpoch, verifyRoom) : signedBrowser(browser);
        if (enabled) {
          if (!device.get(projectId, sessionHash, accountId) && countDevices.get(now(), projectId).total >= maxProjectDevices) {
            fail('compile-request-limit');
          }
          enableDevice.run(projectId, sessionHash, accountId, randomUUID());
        } else disableDevice.run(projectId, sessionHash, accountId);
        return { enabled };
      });
    },

    readDevice(browser, { projectId, roomEpoch }, verifyRoom) {
      if (!validId(projectId)) fail('compile-request-input');
      return transaction('BEGIN', () => {
        const { accountId, sessionHash } = namedRunner(browser, projectId, roomEpoch, verifyRoom);
        return { enabled: Boolean(device.get(projectId, sessionHash, accountId)) };
      });
    },

    request(token, { projectId, expectedRevision }, writerFor) {
      return forRequester(token, projectId, (requester, scope) => queue.request(requester, { projectId, expectedRevision }, () => {
        const { submittedBy, mcpClient } = mcpProjectAttribution(projectId, requester.accountId, requester.role, writerFor(scope));
        return { ...submittedBy, kind: 'ai', displayName: proposalDisplayName(submittedBy.displayName) || null,
          mcpClient: { kind: mcpClient.kind, name: proposalDisplayName(mcpClient.name) || 'FellowEra client' } };
      }), true);
    },

    readActivity(browser, { projectId }) {
      if (!validId(projectId)) fail('compile-request-input');
      return transaction('BEGIN', () => {
        const { accountId } = signedBrowser(browser);
        if (!['owner', 'editor', 'viewer'].includes(memberProjectFor(accountId, projectId)?.role)) fail('access-denied');
        return { version: 1, projectId, activity: queue.readActivity(projectId) };
      });
    },

    read(token, { projectId, requestId }) {
      return forRequester(token, projectId, requester => queue.read(requester, { projectId, requestId }));
    },

    canRequest(scope) {
      if (!db.isTransaction) throw new TypeError('Compile eligibility requires the current authorization transaction.');
      return scope.projectIds?.some(projectId => Boolean(approvedRequester(scope, projectId))) === true;
    },

    poll(scope, selection) {
      if (!db.isTransaction) throw new TypeError('Compile readback requires the current authorization transaction.');
      const requester = approvedRequester(scope, selection.projectId);
      if (requester) return queue.poll(requester, selection);
      if (selection.requestId !== undefined) fail('compile-permission-required');
      return null;
    },

    claim(browser, { projectId, roomEpoch, revision, savedDigest, leaseNonce }, verifyRoom, options) {
      if (!validId(projectId)) fail('compile-request-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const signed = namedRunner(browser, projectId, roomEpoch, verifyRoom);
        return queue.claim({ ...signed, roomEpoch, revision, savedDigest }, { projectId, leaseNonce }, options);
      });
    },

    renew(browser, { roomEpoch, revision, savedDigest, ...renewal }, verifyRoom) {
      if (!validId(renewal.projectId)) fail('compile-request-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const signed = namedRunner(browser, renewal.projectId, roomEpoch, verifyRoom);
        return queue.renew({ ...signed, roomEpoch, revision, savedDigest }, renewal);
      });
    },

    finish(browser, { roomEpoch, revision, savedDigest, ...result }, verifyRoom) {
      if (!validId(result.projectId)) fail('compile-request-input');
      return transaction('BEGIN IMMEDIATE', () => {
        const signed = namedRunner(browser, result.projectId, roomEpoch, verifyRoom);
        return queue.finish({ ...signed, roomEpoch, revision, savedDigest }, result);
      });
    },
  };
}
