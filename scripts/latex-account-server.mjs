import './require-node.mjs';
import { projectFiles } from '../src/latex/projectFiles.js';
import { createHash } from 'node:crypto';
import { on as streamEvents } from 'node:events';
import { closeSync, constants as fsConstants, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { isAccountDatabaseContention, isAccountTransactionAdmissionFailure, retryAccountTransactionAdmission } from './latex-account-db-contention.mjs';
import { requestWebLocale, webLocale, webLocales } from '../src/app/web-locales.js';
import mcpCopy from './latex-account-mcp-copy.json' with { type: 'json' };
import { accountHttpsOrigin, accountProjectCatalogAccept, commenterReviewAccept, isAccountProjectCatalogCursor, isRetainedSaveActorId, isRetainedVersionLabelOperationId,
  mcpActivityAdoptionAccept, mcpActivityApprovalAccept, normalizeRetainedVersionLabel, retainedAuthorHistoryAccept,
  retainedRecoveryHeader, reviewQueueAccept, savedSnapshotBytesHeader } from '../src/latex/accountEndpoint.js';
import { accountUploadIdleMs, accountUploadTotalMs } from '../src/latex/accountRoomLimits.js';
import { reviewCapacityResolutionAccept } from '../src/latex/cloudReviewAudience.js';
import { compileReportDiagnosticsAccept, maxCompileReportDiagnosticBytes } from '../src/latex/compileReportDiagnostics.js';
import { isMcpWorkspaceTextVisibilityPath, mcpWorkspaceTextVisibilityAccept } from '../src/latex/mcpWorkspaceTextVisibility.js';
import { savedImageEvidenceAccept, savedImageEvidenceMediaType } from '../src/latex/savedImageEvidence.js';
import { isSavedWorksheetEvidencePath, savedWorksheetTeamEvidenceMediaType, savedWorksheetVisibilityAccept } from '../src/latex/savedWorksheetEvidence.js';
import { isSavedPdfEvidencePath, savedPdfVisibilityAccept } from '../src/latex/savedPdfEvidence.js';
import { extendedMcpReadActivityAccept } from '../src/latex/savedManuscriptReadLimits.js';
import { snapshot as latexProjectSnapshot } from '../src/latex/project.js';
import { privateAssetRecoveryNamespaceHeader, privateAssetWriteReceiptHeader } from '../src/latex/privateAssetReference.js';
import { publicFontRecoveryHeader } from '../src/latex/publicFont.js';
import { structuredReviewReplyLimits } from '../src/latex/structuredReviewReply.js';
import { newPasswordChecks } from '../src/shared/account-password-policy.js';
import { accountChallengeSiteKey, accountChallengeToken, createLatexAccountTurnstile } from './latex-account-challenge.mjs';
import { attachLatexAccountRooms, checkpointResult, roomUnavailableReporter } from './latex-account-rooms.mjs';
import { createAccountRoomIdleDelay, createAccountRoomMemoryPressure } from './latex-account-room-pressure.mjs';
import { clientNetworkKey } from '../src/shared/client-network.js';
import { accountAuthRatePolicy, authRateClock, defaultAccountAuthRates, trustedCloudflareAddress } from './latex-account-auth-rate.mjs';
import { accountEmailLifetimeSeconds } from './latex-account-email.mjs';
import { normalizeInvitationEmail, projectInvitationContext } from './latex-account-invitations.mjs';
import { inlinePurgeRestoreGuard } from './latex-account-inline-purge.mjs';
import { mcpProjectAttribution } from './latex-account-ai-tasks.mjs';
import { latexMcpCompileSummaryRead, latexMcpConnectionPath, latexMcpCreateCommentScope, latexMcpHistoryScope, latexMcpOAuthApprovalReference, latexMcpProjectCreateScope,
  latexMcpProjectWriteScope, latexMcpReadActivityWrite, latexMcpReplyScope } from './latex-account-mcp-authorization.mjs';
import { createLatexMcpClientMetadata, validLatexMcpMetadataClientId } from './latex-account-mcp-client-metadata.mjs';
import { createLatexMcpOAuth, latexMcpLoginReturn, latexMcpRegisteredClients } from './latex-account-mcp-oauth.mjs';
import { listMcpProjectTemplates, maxMcpWorkspaceInputBytes, prepareMcpProjectCreation } from './latex-account-mcp-project-create.mjs';
import { normalizeReferenceDoi, resolveMcpReferenceDoi } from './latex-account-mcp-reference-lookup.mjs';
import { mcpWorkingDraftGranted } from './latex-account-mcp-working-draft.mjs';
import { accountPasswordPurposes, hashAccountPassword, validAccountPassword, verifyAccountPassword } from './latex-account-password.mjs';
import { createPrivateAssetAuthority, privateAssetControlAction, privateAssetControlBytes, privateAssetControlPath,
  privateAssetReplacement, privateAssetReservation } from './latex-account-private-assets.mjs';
import { verifiedPrivateRecoveryBinding } from './latex-account-private-recovery-map.mjs';
import { latexProblemReportPath, openLatexProblemReports } from './latex-problem-reports.mjs';
import { projectQuotaActionRequest } from './latex-account-project-lifecycle.mjs';
import { projectQuotaPhase } from './latex-account-quota-allocation.mjs';
import { authorizePrivateRetirementCredit, readPrivateRetirementCreditProfile } from './latex-account-retirement-credit-profile.mjs';
import { accountReturnPath } from './latex-account-return.mjs';
import { accountRequestAdmissionPolicy, createAccountRequestLane, createMcpReadLane, defaultAccountRequestAdmission } from './latex-account-request-admission.mjs';
import { acceptsLoginRecoveryDocument, loginRecoveryDocument, loginRecoveryDocumentHeaders,
  loginRecoveryLocale, loginRetryDocumentHeaders, loginRetryMessage } from './latex-auth-recovery.mjs';
import { accountCheckpointOwner as checkpointOwnerFor, accountLocalDraftOwner, accountLoginToken, accountProjectMemberId, accountSessionDigest, accountToken, isInvitationLoginToken, loginLifetimeSeconds,
  defaultAccountLoginStarts, openLatexAccountSessions, resolveLatexPilotAccount, sessionLifetimeSeconds } from './latex-account-sessions.mjs';
import { createLatexSnapshotObjectReader } from './latex-account-snapshot-objects.mjs';
import { prepareTrustedPdfPages } from './latex-account-trusted-pdf.mjs';
import { privateRecoveryWriterScope, publicFontRecoveryWriterScope, recoveryQuotaClock, requireLatexAccountWriter,
  requireRecoveryWriterQuotaPolicy, runWithLatexAccountWriter } from './latex-account-writer-lease.mjs';
import { accountRoomFrameBytes, defaultServiceWorkingDraftBytes, defaultSnapshotBytes, maxRoomUpdateBytes,
  maxSelfCreatedProjects, maxTotalSelfCreatedProjects, openLatexCloudStore, roomSnapshotFormat } from './latex-cloud-store.mjs';
import { defaultShareLinkSessions, defaultShareServiceSessions, sharePasswordFailures, sharePasswordWindowMs } from './latex-project-share.mjs';
import { createMailQuota, mailLimitsFromEnv } from './latex-mail-quota.mjs';
import { directMailFromEnv, createLatexPostfixAccountEmail, createLatexPostfixInvitationEmail } from './latex-postfix-invitation.mjs';

const auth = '/api/latex/auth';
const inlinePurgeAuthorities = new WeakMap();
const defaultAccountRoomClients = 12;

export function readInlinePurgeFence(capability, database, restoreReceipt) {
  const authority = inlinePurgeAuthorities.get(capability);
  return authority?.database === database && authority?.restoreReceipt === restoreReceipt ? authority?.fence() : undefined;
}
const loginCookie = '__Host-strata-latex-login';
const sessionCookie = '__Host-strata-latex-session';
const refreshSessionCookie = Symbol('refreshSessionCookie');
const closureCookie = '__Host-fellowera-closure';
const emailCookie = '__Host-fellowera-email-flow';
const projectShareCookie = '__Host-fellowera-project';
const emailPath = auth + '/email';
const accountProfilePath = auth + '/profile';
const accountDevicesPath = auth + '/devices';
const accountClosurePreviewPath = auth + '/closure-preview';
const accountClosurePath = auth + '/closure';
const accountClosureDecisionPath = accountClosurePath + '/decision';
const accountOtherDevicesPath = accountDevicesPath + '/sign-out-others';
const accountDevicePath = /^\/api\/latex\/auth\/devices\/([A-Za-z0-9_-]{43})$/u;
const linkGooglePath = auth + '/google/link';
const passwordSignInPath = auth + '/password/sign-in';
const projectsPath = '/api/latex/projects';
const projectCopyPath = projectsPath + '/copy';
const projectQuotaPath = '/api/latex/project-quota';
const privateProjectCreationPath = /^\/api\/latex\/projects\/private-creation\/(reserve|commit)$/u;
const nativeMcpAssetTokenHeader = 'x-fellowera-mcp-access-token';
const redeemSharePath = '/api/latex/project-access/redeem';
const projectInfoPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})$/u;
const privateAssetUploadsPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/private-assets\/uploads$/u;
const privateAssetProgressPath = /^\/api\/latex\/private-upload-progress\/([A-Za-z0-9_-]{1,128})\/([a-f0-9]{48})$/u;
const privateAssetReplacementsPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/private-assets\/replacements$/u;
const projectTransferPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/transfer$/u;
const projectSharingPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/sharing(?:\/([a-f0-9-]{36}))?$/u;
const projectSharingMemberPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/sharing\/members\/([A-Za-z0-9_-]{43})$/u;
const projectAppsPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/mcp-connections$/u;
const projectFileVisibilityPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/mcp-file-visibility$/u;
const latexMcpPath = '/api/latex/mcp';
const projectSnapshotPath = /^\/api\/latex\/projects\/([a-zA-Z0-9_-]{1,128})\/snapshot$/;
const projectMembershipPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/membership$/u;
const guestReviewPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/guest-review$/u;
const projectReviewPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/(review|ai-tasks|review-inbox|direct-edits|compilation|compilation-success|focus)$/u;
const browserCompilePath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/browser-compilations\/(approval|device|claim|renew|result)$/u;
const projectHostAccessPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/ai-tasks\/([1-9]\d{0,2})\/host-access$/u;
const projectConnectionPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/ai-host-access$/u;
const sharedEvidencePath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/ai-tasks\/([1-9]\d{0,8})\/shared-evidence(?:\/([1-9]\d{0,8}))?$/u;
const sharedFileEvidencePath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/ai-tasks\/([1-9]\d{0,8})\/shared-file-evidence(?:\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}))?$/u;
const sharedExcerptEvidencePath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/ai-tasks\/([1-9]\d{0,8})\/shared-(worksheet|pdf)-evidence(?:\/(preview|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}))?$/u;
const evidenceProposalPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/ai-tasks\/([1-9]\d{0,8})\/evidence-proposals(?:\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}))?$/u;
const projectTaskProposalPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/ai-tasks\/([1-9]\d{0,2})\/proposal(?:\/(compilation|evidence))?$/u;
const projectInvitationsPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/invitations(?:\/([A-Za-z0-9_-]{1,128})\/(revoke|email))?$/u;
const acceptInvitationPath = '/api/latex/invitations/accept';
const projectCheckpointPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/checkpoints\/([A-Za-z0-9_-]{1,128})$/u;
const checkpointOwnerHeader = 'X-Strata-Checkpoint-Owner';
const revisionHeader = 'X-Strata-Project-Revision';
const snapshotIdHeader = 'X-Strata-Snapshot-Id';
const snapshotHashHeader = 'X-Strata-Snapshot-Sha256';
const expectedRevisionHeader = 'x-strata-expected-revision';
const deletionTokenHeader = 'x-strata-deletion-token';
const corsRequestHeaders = new Set([
  'accept', 'content-type', 'idempotency-key', revisionHeader.toLowerCase(), expectedRevisionHeader, deletionTokenHeader,
  checkpointOwnerHeader.toLowerCase(), 'x-fellowera-project-title',
]);
const projectStoragePath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/storage$/u;
const retainedDownloadsPath = /^\/api\/latex\/projects\/([A-Za-z0-9_-]{1,128})\/snapshots(?:\/([A-Za-z0-9_-]{1,128}))?$/u;
const workbenchLanguages = new Set(['en', 'zh']);
const workbenchEntries = new Set(['/latex/', '/latex-pilot/']);
const workbenchLocales = new Map(webLocales.map(({ id, base }) => [id, base]));
const maxActiveBrowserCompileRequests = 8;
const maxActiveExcerptRequests = 2;
const maxActiveInvitationWrites = 16;
const maxActiveInvitationEmails = 2;
const maxReviewRequestBytes = 32_768;
const maxInvitationRequestBytes = 1_024;
const maxSharedLinkPendingBodies = 256;
const maxAccountAuthRequestBytes = 4_096;
const maxAccountOnboardingRequestBytes = 128;
const maxProjectCreationBytes = 1_024;
const maxPrivateCreationManifestBytes = 768 * 1024;
const maxPrivateCreationCommitBytes = maxRoomUpdateBytes + maxPrivateCreationManifestBytes;
const maxMcpPrivateCreationManifestBytes = maxPrivateCreationManifestBytes + 8192;
const maxCompilationRequestBytes = maxCompileReportDiagnosticBytes + 512;
const browserCompileFields = {
  approval: ['grantId', 'enabled'],
  device: ['roomEpoch', 'enabled'],
  claim: ['roomEpoch', 'revision', 'savedDigest', 'leaseNonce'],
  renew: ['roomEpoch', 'revision', 'savedDigest', 'leaseNonce', 'requestId', 'leaseDeadline'],
  result: ['roomEpoch', 'revision', 'savedDigest', 'leaseNonce', 'requestId', 'outcome', 'pageCount', 'diagnostics'],
};
const compilationRequestLimits = new Map([
  ['task-compilation', maxCompilationRequestBytes], ['compilation', maxCompilationRequestBytes], ['compilation-success', 512],
]);
const latexMcpRequestBytes = 16_384;
// Eight before/after pairs of 2,048 code units plus questions, rationale and
// paths, including clients that escape each non-ASCII character in JSON.
const latexMcpProposalRequestBytes = 256 * 1024;
const mcpDiscoveryMethods = new Set([
  'initialize', 'notifications/initialized', 'notifications/cancelled', 'ping',
  'tools/list', 'prompts/list', 'resources/list', 'resources/templates/list',
]);
const mcpWriteTools = new Set([
  'prepare_project_import', 'create_project', 'edit_project_files', 'create_comment', 'reply_to_comment', 'request_compile',
  'attach_evidence', 'post_review_reply', 'submit_review_proposal', 'suggest', 'add_reference', 'claim_review_task',
]);
const latexMcpWorkspaceRequestBytes = 4 * Math.ceil(maxMcpWorkspaceInputBytes / 3) + 65_536;
const latexMcpReplyRequestBytes = 6 * structuredReviewReplyLimits.total + 8_192;
const latexMcpCommentRequestBytes = 48 * 1_024;
const reviewJsonDecoder = new TextDecoder('utf-8', { fatal: true });
const dayMilliseconds = 24 * 60 * 60 * 1000;
const roomSnapshotMediaType = 'application/vnd.strata.yjs-update';
const coveredRoomSnapshotMediaType = 'application/vnd.strata.yjs-covered-update';
const requestBodyMs = 12_000;
const uploadBusy = Symbol('upload busy');
const defaultUploadBodyTimeouts = Object.freeze({ idleMs: accountUploadIdleMs, totalMs: accountUploadTotalMs });
const privateProgressCapacity = 512;

function uploadBodyDeadlines({ idleMs, totalMs }) {
  if (![idleMs, totalMs].every(value => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647) || idleMs > totalMs) {
    throw new TypeError('Use positive values for STRATA_LATEX_ACCOUNT_UPLOAD_IDLE_MS and STRATA_LATEX_ACCOUNT_UPLOAD_TOTAL_MS with idle at or below total.');
  }
  return { idleMs, totalMs };
}

function acceptsSavedImageEvidence(request) {
  return request.headers.accept?.split(',').some(type => type.trim() === savedImageEvidenceAccept) === true;
}

function fileVisibilityProfile(request) {
  const accepted = (request.headers.accept ?? '').split(',').map(type => type.trim());
  return path => (accepted.includes(savedWorksheetVisibilityAccept) || !isSavedWorksheetEvidencePath(path)) &&
    (accepted.includes(savedPdfVisibilityAccept) || !isSavedPdfEvidencePath(path)) &&
    (accepted.includes(mcpWorkspaceTextVisibilityAccept) || !isMcpWorkspaceTextVisibilityPath(path));
}

function projectFileVisibilityResponse(request, { files, ...result }) {
  const visible = fileVisibilityProfile(request);
  return { ...result, files: files.filter(({ path }) => visible(path)) };
}

function snapshotFailure(error, now) {
  if (isAccountDatabaseContention(error)) return { status: 503, error: 'account-storage-busy', retryAfterSeconds: 1 };
  const { code, currentRevision, confirmedRoomReceipt, conflictingChangeIds, draftExceedsLimit, utcDay,
    retryAfterSeconds: shareRetryAfter, aiAccess, aiAccessEventId } = error;
  if (['access-denied', 'review-thread-missing', 'ai-task-missing'].includes(code)) return { status: 404, error: 'not-found' };
  if (code === 'transfer-input') return { status: 400, error: code };
  if (['transfer-changed', 'transfer-unsupported', 'transfer-unavailable'].includes(code)) return { status: 409, error: code };
  if (code === 'transfer-storage-unavailable' || code === 'snapshot-unavailable') return { status: 503, error: code };
  if (['worksheet-evidence-busy', 'pdf-excerpt-busy', 'working-draft-busy'].includes(code)) {
    return { status: 503, error: code, retryAfterSeconds: 1 };
  }
  if (code === 'worksheet-evidence-input' || code === 'pdf-excerpt-input') return { status: 400, error: code };
  if (code === 'worksheet-evidence-size' || code === 'pdf-excerpt-size') return { status: 413, error: code };
  if (code === 'worksheet-evidence-unavailable' || code === 'pdf-excerpt-unavailable' || code === 'draft-export-format') {
    return { status: 422, error: code };
  }
  if (code === 'proposal-evidence-unavailable' || code === 'cloud-evidence-missing') return { status: 404, error: code };
  if (code === 'manuscript-file-unavailable') return { status: 404, error: code };
  if (['invite-unavailable', 'project-deleted', 'private-creation-stage-expired'].includes(code)) return { status: 410, error: code };
  if (code === 'share-unavailable') return { status: 410, error: code };
  if (['share-input', 'member-role-input', 'membership-input', 'project-delete-input'].includes(code)) return { status: 400, error: code };
  if (code === 'project-delete-owner-required' || code === 'edit-access-required') return { status: 403, error: code };
  if (['member-role-conflict', 'membership-changed', 'project-delete-changed'].includes(code)) return { status: 409, error: code };
  if (code === 'share-password-required' || code === 'share-password-invalid') return { status: 403, error: code };
  if (code === 'share-rate') return { status: 429, error: code, retryAfterSeconds: shareRetryAfter };
  if (code === 'share-capacity') return { status: 507, error: code, retryAfterSeconds: shareRetryAfter };
  if (code === 'invite-sign-in-required' || code === 'project-create-sign-in-required') return { status: 401, error: 'sign-in-required' };
  if (code === 'revision-conflict') return { status: 409, error: code, currentRevision, ...(confirmedRoomReceipt && { confirmedRoomReceipt }) };
  if (code === 'compile-request-version') return { status: 409, error: code, currentRevision };
  if (code === 'compile-request-lease-expired') return { status: 409, error: code };
  if (code === 'compile-request-input') return { status: 400, error: code };
  if (code === 'compile-request-limit') return { status: 507, error: code };
  if (code === 'private-asset-limit') return { status: 507, error: code };
  if (code === 'account-quota-limit') return { status: 507, error: code };
  if (code === 'project-recovery-read-only') return { status: 423, error: code };
  if (code === 'quota-source-unavailable' || code === 'quota-objects-unavailable') return { status: 409, error: code };
  if (code === 'private-asset-conflict' || code === 'private-asset-unavailable' || code === 'private-asset-replacement-changed') {
    return { status: 409, error: code };
  }
  if (code === 'sign-in-required') return { status: 401, error: code };
  if (code === 'direct-edit-conflict' || code === 'project-file-edit-working-draft') return { status: 409, error: 'direct-edit-conflict' };
  if (code === 'proposal-apply-conflict') return { status: 409, error: code, currentRevision, conflictingChangeIds };
  if (code === 'review-ai-access-conflict') return { status: 409, error: code, aiAccess, aiAccessEventId };
  if (code === 'working-draft-needs-save' || code === 'operation-conflict' || code === 'review-session-changed' || code === 'review-client-update-required' ||
      code === 'snapshot-head-not-covered' || code === 'current-snapshot' || code === 'snapshot-protected' ||
      code === 'review-state-conflict' || code === 'review-ai-access-required' || code === 'ai-task-state-conflict' || code === 'proposal-room-changed' ||
      code === 'proposal-base-unavailable' || code === 'proposal-already-decided' ||
      code === 'proposal-reversal-unavailable' || code === 'proposal-already-reversed' ||
      code === 'proposal-reconsideration-unavailable' || code === 'proposal-already-reconsidered' ||
      code === 'compilation-report-version' || code === 'compilation-report-complete' || code === 'saved-compilation-version' ||
      code === 'saved-compilation-report-changed' || code === 'saved-compilation-report-superseded' ||
      code === 'compilation-success-room' || code === 'compilation-success-version' ||
      code === 'cloud-evidence-source-changed' || code === 'focus-version-conflict' || code === 'focus-saved-version' ||
      code === 'project-app-conflict' || code === 'mcp-file-visibility-conflict' ||
      ['invite-already-pending', 'invite-email-retry-expired', 'invite-email-in-progress'].includes(code)) return { status: 409, error: code };
  if (code === 'storage-retention-conflict') return { status: 409, error: code };
  if (code === 'storage-retention-input') return { status: 400, error: code };
  if (code === 'review-input' || code === 'ai-task-input' || code === 'proposal-decision-input' || code === 'proposal-reversal-input' ||
      code === 'proposal-reconsideration-input' ||
      code === 'cloud-evidence-input' || code === 'compilation-report-input' || code === 'saved-compilation-input' || code === 'invite-input' || code === 'focus-input' ||
      code === 'project-create-input' || code === 'private-creation-input' || code === 'project-app-input' || code === 'mcp-file-visibility-input' ||
      code === 'compilation-success-input') return { status: 400, error: code };
  if (code === 'ai-task-cancel-access' || code === 'ai-project-host-owner-required' || code === 'proposal-decision-access' || code === 'cloud-evidence-access' ||
      code === 'review-ai-access-manager-required' ||
      code === 'compilation-report-access' || code === 'compilation-success-access' ||
      ['invite-owner-required', 'invite-email-mismatch', 'invite-email-unverified'].includes(code)) {
    return { status: 403, error: code };
  }
  if (code === 'review-archive-unavailable') return { status: 503, error: code };
  if (code === 'review-source-unavailable' || code === 'review-anchor-mismatch') return { status: 422, error: code };
  if (['guest-review-limit', 'review-project-limit', 'review-owner-limit', 'review-service-limit',
    'ai-task-project-limit', 'ai-task-owner-limit', 'ai-task-service-limit', 'proposal-storage-limit', 'proposal-service-limit', 'invite-capacity',
    'invite-owner-capacity', 'invite-service-capacity', 'project-creation-owner-limit', 'project-creation-service-limit',
    'working-draft-limit', 'cloud-evidence-limit', 'mcp-file-visibility-limit', 'saved-compilation-operation-limit'].includes(code)) return { status: 507, error: code };
  if (code === 'snapshot-too-large' || code === 'cloud-evidence-size') return { status: 413, error: code };
  if (code === 'invalid-room-snapshot' || code === 'snapshot-main-missing') return { status: 422, error: code };
  if (code === 'snapshot-storage-unavailable') return { status: 507, error: code };
  if (code === 'storage-limit' || code === 'service-storage-limit') {
    return { status: 507, error: code, ...(draftExceedsLimit === true && { draftExceedsLimit }) };
  }
  if (code === 'daily-limit' || code === 'service-daily-limit') {
    const resetAt = Date.parse(utcDay) + dayMilliseconds;
    const retryAfterSeconds = Math.max(0, Math.ceil((resetAt - now()) / 1000));
    return { status: 429, error: code, retryAfterSeconds };
  }
  return { status: 500, error: 'account-service-unavailable' };
}

function browserToken(request, name, valid = accountToken) {
  const values = (request.headers.cookie ?? '').split(';').map((part) => part.trim())
    .filter((part) => part.startsWith(name + '='));
  if (values.length !== 1) return undefined;
  const value = values[0].slice(name.length + 1);
  return valid(value) ? value : undefined;
}

function setCookie(name, token, lifetime) {
  return name + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + lifetime;
}

function send(response, status, data, headers = {}) {
  if (status >= 200 && status < 300 && headers['Set-Cookie'] === undefined) {
    const refreshed = response[refreshSessionCookie]?.();
    if (refreshed) headers = { ...headers, 'Set-Cookie': setCookie(sessionCookie, refreshed, sessionLifetimeSeconds) };
  }
  response.writeHead(status, {
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    ...(data && { 'Content-Type': 'application/json; charset=utf-8' }),
    ...headers,
  });
  response.end(data instanceof Uint8Array ? data : data ? JSON.stringify(data) : undefined);
}

function sendProjectSnapshot(response, { revision, snapshot }) {
  const headers = { [revisionHeader]: String(revision) };
  if (!snapshot) return send(response, 204, null, headers);
  const exposed = response.getHeader('Access-Control-Expose-Headers');
  if (exposed) response.setHeader('Access-Control-Expose-Headers', exposed + ', ' + savedSnapshotBytesHeader);
  return send(response, 200, snapshot.payload, {
    ...headers,
    [savedSnapshotBytesHeader]: String(snapshot.byteLength),
    'Content-Type': snapshot.format === roomSnapshotFormat ? roomSnapshotMediaType : 'application/octet-stream',
    'Content-Disposition': 'attachment; filename="snapshot.bin"',
    'Content-Length': String(snapshot.byteLength),
  });
}

function handleAccountCors(request, response, siteOrigin, methods) {
  const preflight = request.method === 'OPTIONS';
  response.setHeader('Vary', preflight ? 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers' : 'Origin');
  const origin = request.headers.origin;
  if (origin !== siteOrigin) {
    if (origin === undefined && !preflight) return false;
    send(response, 403, { error: 'request-origin' });
    return true;
  }
  if (preflight) {
    const method = request.headers['access-control-request-method'];
    const rawHeaders = request.headers['access-control-request-headers'];
    const headers = rawHeaders === undefined ? [] : rawHeaders.split(',').map((name) => name.trim().toLowerCase());
    if (!methods.includes(method) || !headers.every((name) => corsRequestHeaders.has(name))) {
      send(response, 403, { error: 'request-preflight' });
      return true;
    }
    send(response, 204, null, {
      'Access-Control-Allow-Origin': siteOrigin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': methods.join(', '),
      ...(headers.length && { 'Access-Control-Allow-Headers': headers.join(', ') }),
      'Access-Control-Max-Age': '600',
    });
    return true;
  }
  response.setHeader('Access-Control-Allow-Origin', siteOrigin);
  response.setHeader('Access-Control-Allow-Credentials', 'true');
  response.setHeader('Access-Control-Expose-Headers', `${revisionHeader}, ${checkpointOwnerHeader}, Retry-After`);
  return false;
}

function sendLoginRecovery(request, response, {
  status, language, locale, reason, seconds, json, headers, returnToWorkbench, resumeInvitation, resumeGoogleLink, returnPath,
}) {
  if (!acceptsLoginRecoveryDocument(request)) {
    return send(response, status, json, headers);
  }
  const recoveryLocale = loginRecoveryLocale(language, locale);
  const retryQuery = new URLSearchParams({ lang: recoveryLocale.base });
  if (locale === recoveryLocale.id) retryQuery.set('locale', locale);
  if (returnPath) retryQuery.set('return', returnPath);
  const html = loginRecoveryDocument({
    locale: recoveryLocale, reason, seconds, retry: resumeInvitation || resumeGoogleLink ? undefined : auth + '/login?' + retryQuery,
    destination: returnToWorkbench(recoveryLocale.id),
    back: returnPath ? 'fellowEra' : resumeInvitation ? 'invitation' : 'workbench',
  });
  const recoveryHeaders = reason === 'busy' ? loginRetryDocumentHeaders : loginRecoveryDocumentHeaders;
  return send(response, status, Buffer.from(html), { ...headers, ...recoveryHeaders });
}

function sendLoginLimit(request, response, { language, locale, retryAfterSeconds, returnToWorkbench, returnPath }) {
  return sendLoginRecovery(request, response, {
    status: 429, language, locale, reason: 'busy', seconds: retryAfterSeconds, returnToWorkbench, returnPath,
    json: { error: 'login-start-limit', retryAfterSeconds, message: loginRetryMessage(language, retryAfterSeconds) },
    headers: { 'Retry-After': String(retryAfterSeconds) },
  });
}

function sendLoginUnavailable(request, response, { status, language, locale, json, headers, returnToWorkbench, resumeInvitation, resumeGoogleLink, returnPath }) {
  return sendLoginRecovery(request, response, {
    status, language, locale, returnToWorkbench, resumeInvitation, resumeGoogleLink, returnPath, reason: 'unavailable', json, headers,
  });
}

function sendInviteLoginDenied(request, response, error, language, locale, returnToWorkbench, clearLogin) {
  const unavailable = error === 'invite-unavailable';
  return sendLoginRecovery(request, response, {
    status: unavailable ? 410 : 403, language, locale, resumeInvitation: true,
    returnToWorkbench: lang => returnToWorkbench(lang, unavailable),
    reason: unavailable ? 'expiredInvite' : 'deniedInvite',
    json: { error }, headers: clearLogin ? { 'Set-Cookie': clearLogin } : undefined,
  });
}

async function readBoundedPayload(request, byteLimit, { idleMs, totalMs = requestBodyMs, upgrade, reserve, bufferedBytes = 0 } = {}) {
  const chunks = [];
  let bytes = 0;
  const deadline = new AbortController();
  const expire = () => deadline.abort();
  const total = setTimeout(expire, totalMs);
  const idle = idleMs === undefined ? undefined : setTimeout(expire, idleMs);
  // A short initial grace period absorbs mobile connection setup. Thereafter,
  // allow 1 s per 32 KiB received, still subject to both hard deadlines.
  const started = performance.now();
  let rate;
  function checkRate() {
    const remaining = 12_000 + bytes * 1000 / 32768 - (performance.now() - started);
    if (remaining <= 0) expire();
    else rate = setTimeout(checkRate, Math.ceil(remaining));
  }
  if (reserve && totalMs > requestBodyMs) checkRate();
  try {
    // Small fixed-length MCP calls often have all bytes queued before the
    // HTTP parser finishes. Keep the same deadline and wait for the real end.
    if (bufferedBytes > 0 && bufferedBytes <= byteLimit && request.readableLength === bufferedBytes &&
        (!upgrade || bufferedBytes <= upgrade.after)) {
      if (reserve && !reserve(bufferedBytes)) return uploadBusy;
      const body = request.read(bufferedBytes);
      request.resume();
      await finished(request, { cleanup: true, signal: deadline.signal });
      if (!request.complete || !request.readableEnded || body?.length !== bufferedBytes) {
        throw new Error('Incomplete account request body.');
      }
      return body;
    }
    // Stop reading when the deadline expires without destroying the socket before the 408.
    for await (const [chunk] of streamEvents(request, 'data', { signal: deadline.signal, close: ['end', 'close'],
      highWaterMark: 4, lowWaterMark: 1 })) {
      bytes += chunk.length;
      if (bytes > byteLimit) return null;
      if (upgrade && bytes > upgrade.after) {
        if (!await upgrade.acquire()) return null;
        upgrade = undefined;
      }
      if (reserve && !reserve(bytes)) return uploadBusy;
      chunks.push(chunk);
      idle?.refresh();
    }
    if (!request.complete) throw new Error('Incomplete account request body.');
    return Buffer.concat(chunks, bytes);
  } catch (error) {
    if (!deadline.signal.aborted) throw error;
    throw Object.assign(new Error('Account request body timed out.', { cause: error }), { code: 'account-request-body-timeout' });
  } finally {
    clearTimeout(total);
    clearTimeout(idle);
    clearTimeout(rate);
  }
}

function requestBodyReservation(request, limit) {
  const contentLength = Number(request.headers['content-length']);
  return Number.isSafeInteger(contentLength) && contentLength >= 0 ? contentLength : limit;
}

function browserWritePrincipal(principal) {
  return principal.projectId ? 'share:' + principal.projectId : 'account:' + principal.accountId;
}

export function createLatexAccountServer({
  siteOrigin, apiOrigin = siteOrigin, databasePath, identity, now = Date.now, maxAutoSaves, maxStoredBytes = defaultSnapshotBytes,
  maxLoginStartsPerMinute, maxTotalAutoSaves, maxTotalStoredBytes, maxRooms, enableMcp = false, workbenchPath = '/latex/', invitationEmail,
  enableInvitationLogin = false, enablePublicAccount = false, enableAccountClosure = false, snapshotObjects, accountEmail, accountTurnstile, mailLimits, mcpOAuthGrantClientIds, mcpOAuthClientRedirects, mcpOAuthClients,
  mcpOAuthCimd = false, mcpOAuthMetadataTransport, mcpReferenceFetch, enableMcpFileVisibility = false, enableMcpSavedChanges = false,
  enableMcpCompileRequests = false, enableMcpReadActivity = false, enableMcpProjectExclusions = false, enableLegacyMcp = true,
  trustedPdfRunner, privateAssets, privateAssetRecovery, privateCreationPilot, quotaUsagePilot,
  maxWorkingDraftBytes, maxTotalWorkingDraftBytes, workingDraftMs, maxClientsPerRoom = defaultAccountRoomClients, roomIdlePause,
  commenterReviewEnabled = false, commenterInvitationsEnabled = false, enableWriteQuiescence = false, inlinePurgeRehearsal, writerLease,
  projectSharePolicy, trustCloudflareShareAddress = false, trustCloudflareAuthAddress = false, authRates,
  rateNow = now === Date.now ? authRateClock(now) : now,
  requestAdmission, maxProjectsPerOwner, maxProjectsPerService,
  uploadBodyTimeouts = defaultUploadBodyTimeouts, problemReportDatabasePath,
}) {
  if (!workbenchEntries.has(workbenchPath)) {
    throw new TypeError('The account workbench path must be /latex/ or /latex-pilot/.');
  }
  if (typeof enableAccountClosure !== 'boolean') throw new TypeError('Account closure requires an explicit boolean policy.');
  const admissionPolicy = accountRequestAdmissionPolicy(requestAdmission);
  const uploadDeadlines = uploadBodyDeadlines(uploadBodyTimeouts);
  const authPolicy = accountAuthRatePolicy(authRates);
  if (typeof trustCloudflareAuthAddress !== 'boolean' || typeof rateNow !== 'function') {
    throw new TypeError('Authentication admission requires an explicit Cloudflare trust flag and a clock.');
  }
  // Never use untrusted forwarding headers. The peer is the fallback even behind a proxy.
  const network = (request, trusted) => clientNetworkKey(
    trustedCloudflareAddress(request, trusted) ?? request.socket.remoteAddress) ?? 'unknown';
  const authClientAddress = request => network(request, trustCloudflareAuthAddress);
  now = recoveryQuotaClock(writerLease, now);
  const origin = accountHttpsOrigin(siteOrigin);
  if (typeof trustCloudflareShareAddress !== 'boolean') throw new TypeError('Trusted Cloudflare share addresses must be explicitly enabled.');
  if (invitationEmail !== undefined && typeof invitationEmail !== 'function') throw new TypeError('Supply a function for invitation email delivery.');
  if (accountEmail !== undefined && typeof accountEmail !== 'function') throw new TypeError('Supply a function for account email delivery.');
  if (mcpReferenceFetch !== undefined && typeof mcpReferenceFetch !== 'function') throw new TypeError('Supply a fetch function for DOI metadata.');
  if (accountTurnstile !== undefined &&
      (!accountChallengeSiteKey(accountTurnstile?.siteKey) || typeof accountTurnstile?.verify !== 'function')) {
    throw new TypeError('Supply an account challenge site key and verifier.');
  }
  const emailEnabled = Boolean(accountEmail && accountTurnstile);
  if (typeof enableInvitationLogin !== 'boolean') throw new TypeError('Invitation sign-in must be explicitly enabled.');
  if (typeof enablePublicAccount !== 'boolean') throw new TypeError('The public account workbench must be explicitly enabled.');
  if (typeof commenterReviewEnabled !== 'boolean') throw new TypeError('Commenter review must be explicitly enabled.');
  if (typeof enableWriteQuiescence !== 'boolean') throw new TypeError('Write quiescence must be explicitly enabled.');
  let inlinePurgeAt;
  let inlinePurgeCapability;
  if (inlinePurgeRehearsal !== undefined) {
    if (!enableWriteQuiescence || quotaUsagePilot?.enforce !== true || privateAssets || privateAssetRecovery ||
        privateCreationPilot || enableMcp || accountEmail || invitationEmail || snapshotObjects) {
      throw new TypeError('Inline purge rehearsal requires an isolated, quiescence-enabled inline-only account service.');
    }
    inlinePurgeRestoreGuard(databasePath, inlinePurgeRehearsal);
    inlinePurgeCapability = Object.freeze({});
    inlinePurgeAuthorities.set(inlinePurgeCapability, {
      database: databasePath, restoreReceipt: inlinePurgeRehearsal.restoreReceipt,
      fence() {
        const address = server.address()?.address;
        return writesPaused && (address === '127.0.0.1' || address === '::1') ? inlinePurgeAt : undefined;
      },
    });
  }
  if (typeof enableLegacyMcp !== 'boolean') throw new TypeError('Legacy MCP access requires a boolean policy.');
  if (typeof enableMcpFileVisibility !== 'boolean') throw new TypeError('MCP file visibility must be explicitly enabled.');
  if (typeof enableMcpSavedChanges !== 'boolean') throw new TypeError('MCP saved changes must be explicitly enabled.');
  if (typeof enableMcpCompileRequests !== 'boolean') throw new TypeError('Browser compile requests must be explicitly enabled.');
  if (typeof enableMcpReadActivity !== 'boolean') throw new TypeError('MCP read activity must be explicitly enabled.');
  if (typeof enableMcpProjectExclusions !== 'boolean') throw new TypeError('MCP project exclusions must be explicitly enabled.');
  if (trustedPdfRunner !== undefined && (!enableMcpCompileRequests || typeof trustedPdfRunner?.compile !== 'function' ||
      typeof trustedPdfRunner?.projectPage !== 'function')) {
    throw new TypeError('Trusted PDF pages require browser compile requests and an isolated PDF runner.');
  }
  if (!Number.isSafeInteger(maxClientsPerRoom) || maxClientsPerRoom < 1) {
    throw new TypeError('The per-room client limit must be a positive safe integer.');
  }
  if (maxRooms !== undefined && (!Number.isSafeInteger(maxRooms) || maxRooms < 1)) {
    throw new TypeError('The resident room limit must be a positive safe integer.');
  }
  const objectReader = snapshotObjects === undefined ? null : createLatexSnapshotObjectReader(snapshotObjects);
  const inviteReturns = new Map();
  if (invitationEmail) {
    const invitationPath = enablePublicAccount ? '/latex/' : workbenchPath;
    const previousPath = invitationPath === '/latex/' ? '/latex-pilot/' : '/latex/';
    for (const path of [invitationPath, previousPath]) {
      const href = new URL(path + '?view=invite&lang=en', origin).href;
      const digest = createHash('sha256').update(href).update('\0').update(invitationEmail.binding ?? 'injected').digest('hex');
      inviteReturns.set(digest, href);
    }
  }
  const inviteRequestDigests = [...inviteReturns.keys()];
  const api = accountHttpsOrigin(apiOrigin);
  const fontRecovery = publicFontRecoveryWriterScope(writerLease);
  const managedRecovery = privateRecoveryWriterScope(writerLease);
  if (managedRecovery && privateAssetRecovery !== managedRecovery.binding) {
    throw new TypeError('The managed recovery writer requires its verified retained-read profile.');
  }
  const recoveryBinding = privateAssetRecovery === undefined ? null :
    verifiedPrivateRecoveryBinding(privateAssetRecovery, databasePath, managedRecovery?.proof);
  if (fontRecovery && (fontRecovery.siteOrigin !== origin || fontRecovery.apiOrigin !== api ||
      (fontRecovery.privateBindingSha256 ? recoveryBinding?.bindingSha256 !== fontRecovery.privateBindingSha256 : privateAssets || privateAssetRecovery) ||
      privateCreationPilot || quotaUsagePilot || snapshotObjects || enableMcp || enableInvitationLogin || invitationEmail || accountEmail)) {
    throw new TypeError('Font recovery requires the bound isolated retained-source receiver.');
  }
  if (privateAssetRecovery !== undefined && (!recoveryBinding || databasePath === undefined || !privateAssets || api === origin ||
      privateCreationPilot || quotaUsagePilot || snapshotObjects || enableMcp || enableInvitationLogin || invitationEmail || accountEmail)) {
    throw new TypeError('Recovery requires an isolated account receiver and a verified binding for its database.');
  }
  const privateAssetAuthority = privateAssets === undefined ? null :
    createPrivateAssetAuthority(privateAssets, { now, audience: api, workbench: origin, recoveryBinding });
  const privateRecovery = privateAssetAuthority?.recovery;
  const retainedRecovery = fontRecovery ?? privateRecovery;
  if (typeof mcpOAuthCimd !== 'boolean' || (mcpOAuthMetadataTransport !== undefined && !mcpOAuthCimd)) {
    throw new TypeError('Configure MCP client metadata only when CIMD is enabled.');
  }
  const registeredClients = latexMcpRegisteredClients(mcpOAuthClients, mcpOAuthCimd);
  const returnOrigin = api === origin ? '' : origin;
  const returnToWorkbench = (language, signedIn = false, invitation = false, unavailable = false, entry = workbenchPath) => {
    const query = new URLSearchParams();
    if (invitation) query.set('view', 'invite');
    else if (signedIn && entry === '/latex-pilot/') query.set('view', 'account');
    if (workbenchLocales.has(language)) query.set('lang', language);
    if (invitation && unavailable) query.set('invite-status', 'unavailable');
    return returnOrigin + entry + (query.size ? '?' + query : '');
  };
  const returnToPage = (path, status) => {
    const mcpReturn = registeredClients && latexMcpLoginReturn(path);
    const url = new URL(path, mcpReturn ? api : origin);
    if (status) url.searchParams.set('account-status', status);
    return (mcpReturn ? api : returnOrigin) + url.pathname + url.search;
  };
  if (enableMcp && !returnOrigin) throw new TypeError('Remote MCP requires a separate HTTPS account API origin.');
  const legacyMcpEndpoint = enableMcp && enableLegacyMcp ? api + latexMcpPath : null;
  if (registeredClients && (!enableMcp || mcpOAuthGrantClientIds !== undefined || mcpOAuthClientRedirects !== undefined)) {
    throw new TypeError('Standard MCP OAuth requires the split-origin MCP service and its own client configuration.');
  }
  if (enableMcpSavedChanges && !registeredClients) throw new TypeError('MCP saved changes require standard OAuth.');
  if (enableMcpCompileRequests && !registeredClients) throw new TypeError('Browser compile requests require standard MCP OAuth.');
  if (enableMcpReadActivity && !registeredClients) throw new TypeError('MCP read activity requires standard OAuth.');
  if (enableMcpProjectExclusions && !registeredClients) throw new TypeError('MCP project exclusions require standard OAuth.');
  if (mcpOAuthClientRedirects !== undefined && mcpOAuthGrantClientIds === undefined) throw new TypeError('MCP authorization requires registered grant clients.');
  if (mcpOAuthGrantClientIds !== undefined && !legacyMcpEndpoint) throw new TypeError('Legacy MCP grant storage requires the legacy endpoint.');
  if (!databasePath || databasePath === ':memory:' || typeof identity?.authorizationUrl !== 'function' ||
      typeof identity.exchangeCode !== 'function') {
    throw new TypeError('Supply a shared SQLite file and an account identity provider.');
  }
  if (problemReportDatabasePath !== undefined && (retainedRecovery || inlinePurgeRehearsal !== undefined)) {
    throw new TypeError('Problem report intake requires a normal account listener.');
  }
  requireRecoveryWriterQuotaPolicy(writerLease, quotaUsagePilot);
  const sessions = openLatexAccountSessions(databasePath, now, {
    maxLoginStartsPerMinute, commenterInvitationsEnabled, writerLease, authRates: authPolicy, rateNow, liveServer: true,
  });
  let snapshots;
  let readNamedRoomPresence;
  let readNamedRoomAccess;
  let problemReports, mailQuota;
  try {
    if ((accountEmail || invitationEmail) && mailLimits) {
      mailQuota = createMailQuota({ filename: databasePath + '.mail-quota.sqlite', now: rateNow, limits: mailLimits });
    }
    snapshots = openLatexCloudStore(databasePath, {
      now, maxAutoSaves, maxStoredBytes, maxTotalAutoSaves, maxTotalStoredBytes, maxWorkingDraftBytes, maxTotalWorkingDraftBytes,
      maxProjectsPerOwner, maxProjectsPerService, authRates: authPolicy, rateNow,
      commenterReviewEnabled, commenterInvitationsEnabled, savedChangesEnabled: enableMcpSavedChanges,
      mcpCompileRequestsEnabled: enableMcpCompileRequests, mcpReadActivityEnabled: enableMcpReadActivity,
      trustedPdfPagesEnabled: Boolean(trustedPdfRunner),
      privateAssetAuthority, privateCreationPilot, quotaUsagePilot, writerLease, projectSharePolicy, liveServer: true,
      ...(inlinePurgeRehearsal !== undefined && { inlinePurgeRehearsal: { ...inlinePurgeRehearsal,
        capability: inlinePurgeCapability,
      } }),
      ...(registeredClients ? { mcpPersonalResource: api + latexMcpConnectionPath, mcpOAuthGrants: {
        resource: api + latexMcpConnectionPath,
        clientIds: [...registeredClients.keys()],
        clientRedirects: [...registeredClients].map(([clientId, { redirectUris }]) => ({ clientId, redirectUris })),
        cimd: mcpOAuthCimd,
      } } : mcpOAuthGrantClientIds !== undefined && {
        mcpOAuthGrants: { resource: legacyMcpEndpoint, clientIds: mcpOAuthGrantClientIds, clientRedirects: mcpOAuthClientRedirects },
      }),
    });
    readNamedRoomPresence = sessions.prepareNamedRoomPresence();
    readNamedRoomAccess = sessions.prepareNamedRoomPresence({ includeDisplayName: false });
    if (problemReportDatabasePath !== undefined) {
      problemReports = openLatexProblemReports({ databasePath: problemReportDatabasePath, accountDatabasePath: databasePath,
        origin, now, rateNow, clientAddress: authClientAddress, send, readBody: readBoundedPayload });
    }
  } catch (error) {
    mailQuota?.close();
    try { snapshots?.close(); }
    finally { sessions.close(); }
    throw error;
  }
  const requestSessions = new WeakMap();
  function requestSession(request) {
    // A long-lived room keeps the exact admitted sign-in across routine cookie rotation.
    if (!requestSessions.has(request)) {
      requestSessions.set(request, sessions.bindBrowserToken(browserToken(request, sessionCookie)));
    }
    return requestSessions.get(request);
  }

  function refreshSessionOnSuccess(request, response, expectedOrigin = origin) {
    const source = request.headers.origin;
    if (retainedRecovery || (source ? source !== expectedOrigin : request.headers['sec-fetch-site'] === 'cross-site') ||
        !requestSession(request)) return;
    response[refreshSessionCookie] = () => sessions.refreshBrowserToken(browserToken(request, sessionCookie));
  }

  const privateAssetProjectEnabled = snapshots.privateAssetProjectEnabled ?? (() => false);
  const privateUploadProgress = new Map();
  const mcpOAuth = registeredClients && createLatexMcpOAuth({
    api, site: origin, workbenchPath, clients: registeredClients, snapshots, sessions, send, readBody: readBoundedPayload, now,
    savedChanges: snapshots.savedChanges, compileRequests: snapshots.mcpCompileRequests, enableProjectExclusions: enableMcpProjectExclusions,
    clientAddress: authClientAddress,
    onTokenFailure: stage => server.emit('mcpTokenFailure', stage),
    clientMetadata: mcpOAuthCimd ? createLatexMcpClientMetadata(mcpOAuthMetadataTransport) : null,
  });
  const trustedPdf = trustedPdfRunner && prepareTrustedPdfPages({ requests: snapshots.mcpCompileRequests, runner: trustedPdfRunner, now });

  const admissionLane = (limit, byteLimit, perPrincipal = admissionPolicy.perPrincipal) => createAccountRequestLane({
    limit, byteLimit, perPrincipal, waitMs: admissionPolicy.waitMs,
  });
  // One account may still save a complete 50 MB snapshot at the defaults.
  const uploadByteLimit = Math.ceil(admissionPolicy.uploadBytes / 2);
  const admitUpload = createAccountRequestLane({
    limit: admissionPolicy.uploads, perPrincipal: Math.min(admissionPolicy.perPrincipal, Math.ceil(admissionPolicy.uploads / 2)),
    waitMs: admissionPolicy.waitMs, byteLimit: admissionPolicy.uploadBytes, principalByteLimit: uploadByteLimit,
  });
  const admitBrowserWrite = admissionLane(admissionPolicy.browserWrites);
  const admitMcpBody = admissionLane(Math.max(admissionPolicy.mcpReads, admissionPolicy.mcpWrites, admissionPolicy.mcpWaits),
    undefined, admissionPolicy.mcpReadsPerPrincipal);
  // At the default settings the waiting list covers at most 16 MiB of raw bodies.
  const admitMcpRead = createMcpReadLane({
    limit: admissionPolicy.mcpReads, perPrincipal: admissionPolicy.mcpReadsPerPrincipal, waitMs: admissionPolicy.mcpReadWaitMs,
    maxWaiting: Math.max(admissionPolicy.mcpReads, Math.floor(16 * 1024 ** 2 / latexMcpRequestBytes)),
  });
  const admitMcpWrite = admissionLane(admissionPolicy.mcpWrites);
  const admitMcpWait = admissionLane(admissionPolicy.mcpWaits);
  let activeBrowserCompileRequests = 0;
  let activeExcerptRequests = 0;
  let activeReferenceLookup = false;
  let activeInvitationWrites = 0;
  let activeProjectShares = 0;
  let activeProjectShareRedemptions = 0;
  const admitAccountAuth = createAccountRequestLane({
    limit: authPolicy.requests, perPrincipal: authPolicy.requestsPerIp, waitMs: authPolicy.passwordQueueMs,
  });
  const admitPasswordWork = createAccountRequestLane({
    limit: authPolicy.passwordWorkers, perPrincipal: Math.max(1, Math.floor(authPolicy.passwordWorkers / 2)),
    waitMs: authPolicy.passwordQueueMs,
  });
  const emailing = new Set();

  function presentedGuestCommenterCheckpoint(request) {
    const supplied = request.headers[checkpointOwnerHeader.toLowerCase()];
    if (!supplied || !commenterReviewEnabled || !commenterInvitationsEnabled) return false;
    const token = browserToken(request, projectShareCookie);
    const guest = token && snapshots.projectSharePrincipal(token);
    return guest?.role === 'commenter' && supplied === checkpointOwnerFor(token, guest);
  }

  function projectSession(request, projectId, { preferVerifiedNamed = false } = {}) {
    const token = requestSession(request);
    const principal = sessions.principal(token);
    const role = principal && snapshots.projectRole(principal, projectId);
    if (role === 'owner' || role === 'editor' || (role && preferVerifiedNamed &&
        request.headers[checkpointOwnerHeader.toLowerCase()] === checkpointOwnerFor(token, principal))) {
      return { token, principal, verifiedNamedRole: role };
    }
    const shareToken = browserToken(request, projectShareCookie);
    const share = snapshots.projectSharePrincipal(shareToken);
    return share?.projectId === projectId && (!role || share.role === 'editor')
      ? { token: shareToken, principal: share } : { token, principal };
  }

  function browserPrivateUploadDecision(token, principal, checkpoint, scope, observedWriteReceipt) {
    return scope.uploadId.startsWith('create-')
      ? snapshots.privateProjectCreation?.uploadDecision({ kind: 'browser', sessionToken: token, checkpointOwner: checkpoint },
        scope, observedWriteReceipt)
      : snapshots.privateAssets?.uploadDecision(principal, accountSessionDigest(token), scope, observedWriteReceipt);
  }

  function privateProgressKey(checkpoint, uploadId, transferId) {
    return checkpoint + ':' + uploadId + ':' + transferId;
  }

  function readPrivateUploadProgress(request, response, uploadId, transferId) {
    if (handleAccountCors(request, response, origin, ['GET'])) return;
    if (request.method !== 'GET' || request.headers.authorization !== undefined) return send(response, 404);
    const token = requestSession(request);
    const principal = sessions.principal(token);
    const checkpoint = principal && checkpointOwnerFor(token, principal);
    if (!checkpoint || request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpoint) return send(response, 404);
    const key = privateProgressKey(checkpoint, uploadId, transferId);
    const progress = privateUploadProgress.get(key);
    if (!progress || progress.expiresAt <= performance.now()) return send(response, 204);
    if (!browserPrivateUploadDecision(token, principal, checkpoint, { action: 'authorize-confirm', uploadId })) return send(response, 404);
    return send(response, 200, { value: progress.value });
  }

  function recordPrivateUploadProgress(token, principal, checkpoint, { uploadId, transferId, bytes }) {
    if (!privateAssetAuthority.trackWrites) return false;
    const expected = browserPrivateUploadDecision(token, principal, checkpoint, { action: 'authorize-confirm', uploadId });
    if (!expected || expected.r2Version || bytes > expected.bytes) return false;
    const key = privateProgressKey(checkpoint, uploadId, transferId);
    if (privateUploadProgress.get(key)?.value >= bytes) return true;
    privateUploadProgress.delete(key);
    // Expiry and eviction affect the progress display only.
    if (privateUploadProgress.size >= privateProgressCapacity) privateUploadProgress.delete(privateUploadProgress.keys().next().value);
    privateUploadProgress.set(key, { value: bytes, expiresAt: performance.now() + accountUploadIdleMs });
    return true;
  }

  async function servePrivateAssetControl(request, response) {
    const deny = () => send(response, 404, null, { Connection: 'close' });
    const length = Number(request.headers['content-length']);
    const nativeToken = request.headers[nativeMcpAssetTokenHeader];
    const originAllowed = nativeToken === undefined ? request.headers.origin === origin :
      Boolean(mcpOAuth && snapshots.privateProjectCreation && /^[A-Za-z0-9_-]{43}$/u.test(nativeToken) &&
        request.headers.origin === undefined && request.headers.cookie === undefined &&
        request.headers[checkpointOwnerHeader.toLowerCase()] === undefined);
    if (request.url !== privateAssetControlPath || request.method !== 'POST' ||
        request.headers[privateAssetRecoveryNamespaceHeader] !== privateRecovery?.namespace ||
        !privateAssetAuthority.hasServiceProof(request.headers.authorization) || !originAllowed ||
        request.headers['content-type'] !== 'application/json' || !Number.isSafeInteger(length) ||
        length < 1 || length > privateAssetControlBytes) return deny();

    const body = await readBoundedPayload(request, privateAssetControlBytes);
    if (body?.byteLength !== length) return deny();
    let scope;
    try { scope = privateAssetControlAction(JSON.parse(reviewJsonDecoder.decode(body))); }
    catch { return deny(); }
    if (!scope || privateRecovery && (scope.scope !== 'retained' || nativeToken !== undefined ||
        !['authorize-read', 'confirm-read'].includes(scope.action))) return deny();
    const receipt = request.headers[privateAssetWriteReceiptHeader];
    const observedWriteReceipt = scope.action === 'commit-upload' && typeof receipt === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(receipt)
      ? receipt : undefined;
    try {
      if (scope.action === 'finish-upload') {
        // Only the authenticated Worker reports settlement. The account may have revoked the uploader or deleted the project.
        if (!snapshots.finishPrivateAssetWrite?.(scope)) return deny();
        return send(response, 204, null);
      }
      if (nativeToken !== undefined) {
        if (!scope.uploadId?.startsWith('create-')) return deny();
        const result = mcpOAuth.authenticate(nativeToken, current =>
          snapshots.privateProjectCreation.uploadDecision({ kind: 'oauth', scope: current }, scope, observedWriteReceipt), latexMcpProjectCreateScope);
        return result ? send(response, 200, result) : deny();
      }
      const token = requestSession(request);
      const principal = sessions.principal(token);
      if (!principal) return deny();
      const checkpoint = checkpointOwnerFor(token, principal);
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpoint ||
          scope.scope === 'working' && !hasVerifiedRoomMember(scope.projectId, checkpoint, scope.roomEpoch)) return deny();
      if (scope.action === 'report-upload-progress') {
        if (!recordPrivateUploadProgress(token, principal, checkpoint, scope)) return deny();
        return send(response, 204);
      }
      let liveReference;
      if (scope.scope === 'working') {
        const doc = proposalRoom(scope.projectId, scope.roomEpoch, checkpoint)?.doc;
        if (!doc || doc.store.pendingStructs || doc.store.pendingDs) return deny();
        liveReference = projectFiles(doc).get(scope.path);
      }
      const result = scope.uploadId
        ? browserPrivateUploadDecision(token, principal, checkpoint, scope, observedWriteReceipt)
        : snapshots.privateAssets.readDecision(principal, accountSessionDigest(token), scope, liveReference);
      return result ? send(response, 200, result) : deny();
    } catch {
      return send(response, 503, null, { Connection: 'close' });
    }
  }

  async function reservePrivateAsset(request, response, url, projectId) {
    const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
    if (!privateAssetProjectEnabled(projectId)) return early(404, 'not-found');
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const operationId = request.headers['idempotency-key'] ?? '';
    const revision = request.headers[expectedRevisionHeader] ?? '';
    const expectedRevision = Number(revision);
    if (url.search || !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId) || !/^[1-9]\d*$/u.test(revision) ||
        !Number.isSafeInteger(expectedRevision) || request.headers['content-type'] !== 'application/json') {
      return early(400, 'private-asset-input');
    }
    const verify = () => {
      const { token, principal } = projectSession(request, projectId);
      return principal && principal.projectId === undefined &&
        request.headers[checkpointOwnerHeader.toLowerCase()] === checkpointOwnerFor(token, principal)
        ? { principal, sessionDigest: accountSessionDigest(token) } : null;
    };
    if (!verify()) return early(404, 'not-found');
    if (Number(request.headers['content-length']) > privateAssetControlBytes) return early(413, 'private-asset-input');
    const body = await readBoundedPayload(request, privateAssetControlBytes);
    if (!body) return early(413, 'private-asset-input');
    let input;
    try { input = JSON.parse(reviewJsonDecoder.decode(body)); }
    catch { return early(400, 'private-asset-input'); }
    if (!privateAssetReservation(input)) return early(400, 'private-asset-input');
    const current = verify();
    if (!current) return early(404, 'not-found');
    const { status, ...reservation } = snapshots.privateAssets.reserveUpload(current.principal, current.sessionDigest,
      projectId, expectedRevision, operationId, input);
    return send(response, status, reservation);
  }

  async function applyPrivateAssetReplacement(request, response, url, projectId) {
    const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const token = requestSession(request);
    const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
    const verify = () => {
      const principal = sessions.principal(token);
      if (!principal || checkpointOwner !== checkpointOwnerFor(token, principal)) return null;
      const role = snapshots.projectRole(principal, projectId);
      return role === 'owner' || role === 'editor' ? principal : null;
    };
    if (!verify()) return early(404, 'not-found');
    const revision = request.headers[expectedRevisionHeader] ?? '';
    const expectedRevision = Number(revision);
    if (url.search || !/^[1-9]\d*$/u.test(revision) || !Number.isSafeInteger(expectedRevision) ||
        request.headers['content-type'] !== 'application/json') return early(400, 'private-asset-input');
    if (Number(request.headers['content-length']) > privateAssetControlBytes) return early(413, 'private-asset-input');
    const bytes = await readBoundedPayload(request, privateAssetControlBytes);
    if (!bytes) return early(413, 'private-asset-input');
    let input;
    try { input = JSON.parse(reviewJsonDecoder.decode(bytes)); }
    catch { return early(400, 'private-asset-input'); }
    if (!privateAssetReplacement(input)) return early(400, 'private-asset-input');
    const principal = verify();
    if (!principal) return early(404, 'not-found');
    const command = { ...input, expectedRevision };
    const reference = replacePrivateAsset(projectId, checkpointOwner, command, () =>
      snapshots.privateAssets.authorizeReplacement(principal, accountSessionDigest(token), projectId, command));
    return send(response, 200, { reference });
  }

  function invitationInboxSession(request, token) {
    const current = sessions.invitationInboxPrincipal(token);
    if (current && request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, current)) {
      throw Object.assign(new Error('review-session-changed'), { code: 'review-session-changed' });
    }
    return current;
  }

  function requirePendingWorkingDrafts(matchesSession, { signingOut = false } = {}) {
    // Revocation can invalidate the only writer. A completed attempt (including a
    // refused write) is not sufficient. Confirm the pending draft by reading it back.
    if (!flushPendingWorkingDrafts(matchesSession, { deferOnBusy: true, requireStored: true, signingOut })) {
      throw Object.assign(new Error('The working draft is waiting for storage.'), { code: 'working-draft-busy' });
    }
  }

  function requireGuestDraft({ projectId, linkId, accountId }) {
    // A browser may carry an edit link alongside a named account. Only drain
    // the guest writer that the pending change will actually retire.
    requirePendingWorkingDrafts((source, pendingProject) => {
      if (pendingProject !== projectId) return false;
      const { principal } = projectSession(source, projectId);
      return principal?.linkId === linkId && (accountId === undefined || principal.accountId === accountId);
    });
  }

  function requireJoiningEditorDraft(projectId, accountId) {
    // Named editing supersedes link access on every session of this account.
    // A different guest using the same link keeps their original admission.
    requirePendingWorkingDrafts((source, pendingProject) =>
      pendingProject === projectId && sessions.principal(requestSession(source))?.accountId === accountId);
  }

  async function retryWorkingDraftLock(changeAccess) {
    try { return await changeAccess(); }
    catch (error) {
      if (error?.code !== 'working-draft-busy') throw error;
    }
    // The first attempt stopped before changing access. Repeat authorization with the current draft.
    await wait(100);
    return changeAccess();
  }

  const writerSessionKey = source => accountSessionDigest(requestSession(source));
  const matchesDevices = hashes => (source, _projectId, contributors) =>
    hashes.has(writerSessionKey(source)) || Boolean(contributors && !contributors.isDisjointFrom(hashes));

  function serveAccountDevices(request, response, token, deviceId, url) {
    const reading = request.method === 'GET';
    const reject = (status, error) => send(response, status, { error }, { Connection: 'close' });
    if (request.headers.authorization !== undefined) return reject(404, 'not-found');
    const source = request.headers.origin;
    if (source !== origin && (!reading || source !== undefined || request.headers['sec-fetch-site'] === 'cross-site')) {
      return reject(403, 'request-origin');
    }
    if (url.search || request.headers['transfer-encoding'] !== undefined || ![undefined, '0'].includes(request.headers['content-length'])) {
      return reject(400, 'account-device-input');
    }
    const confirmation = request.headers[checkpointOwnerHeader.toLowerCase()];
    const handle = () => {
      const principal = sessions.principal(token);
      if (!principal) return reject(401, 'sign-in-required');
      if (confirmation !== checkpointOwnerFor(token, principal)) return reject(409, 'review-session-changed');
      if (reading) {
        const result = sessions.listDevices(token);
        return result.error ? reject(401, result.error) : send(response, 200, result);
      }
      const result = sessions.revokeDevices(token, deviceId, (hashes) => {
        requirePendingWorkingDrafts(matchesDevices(hashes));
      });
      if (result.error) {
        const status = result.error === 'sign-in-required' ? 401 : result.error === 'account-device-unavailable' ? 404 : 409;
        return reject(status, result.error);
      }
      if (result.revoked.size) disconnectSessions(matchesDevices(result.revoked));
      return send(response, 204, null);
    };
    return reading ? handle() : retryWorkingDraftLock(handle);
  }

  function serveAccountClosurePreview(request, response, url) {
    const refuse = (status, error) => send(response, status, { error }, { Connection: 'close' });
    if (request.headers.authorization !== undefined) return refuse(404, 'not-found');
    const source = request.headers.origin;
    if (source !== origin && (source !== undefined || request.headers['sec-fetch-site'] === 'cross-site')) {
      return refuse(403, 'request-origin');
    }
    if (url.search || request.headers['transfer-encoding'] !== undefined || ![undefined, '0'].includes(request.headers['content-length'])) {
      return refuse(400, 'account-closure-preview-input');
    }
    const token = requestSession(request);
    const principal = sessions.principal(token);
    if (!principal) return refuse(401, 'sign-in-required');
    if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
      return refuse(409, 'review-session-changed');
    }
    const preview = snapshots.readAccountClosurePreview(principal.accountId);
    if (!sessions.principal(token)) return refuse(401, 'sign-in-required');
    if (enableAccountClosure) preview.canRequestClosure = true;
    return send(response, 200, preview);
  }

  function clearClosureProof(request) {
    const proof = browserToken(request, closureCookie);
    if (!proof) return [];
    sessions.discardAccountClosureProof(proof);
    return [setCookie(closureCookie, '', 0)];
  }

  // A fresh proof for an account pending closure authorizes only the choice below.
  function closureLoginCookies(request, issued) {
    clearClosureProof(request);
    return [setCookie(loginCookie, '', 0), setCookie(emailCookie, '', 0),
      setCookie(closureCookie, issued.closureToken, 600)];
  }

  function readClosureDecision(request, response, token, url) {
    const source = request.headers.origin;
    if (request.headers.authorization !== undefined) return send(response, 404, { error: 'not-found' });
    if (source !== origin && (source !== undefined || request.headers['sec-fetch-site'] === 'cross-site')) {
      return send(response, 403, { error: 'request-origin' });
    }
    if (url.search || request.headers['transfer-encoding'] !== undefined || ![undefined, '0'].includes(request.headers['content-length'])) {
      return send(response, 400, { error: 'account-closure-input' }, { Connection: 'close' });
    }
    if (sessions.principal(token)) return send(response, 409, { error: 'account-session-changed' });
    const receipt = sessions.accountClosure(browserToken(request, closureCookie));
    return receipt ? send(response, 200, receipt) : send(response, 401, { error: 'account-closure-proof' });
  }

  function requestClosure(request, response, token, checkpointOwner, input, early) {
    if (Object.keys(input).length !== 2 || input.confirm !== true || typeof input.operationId !== 'string') {
      return early(400, 'account-closure-input');
    }
    return retryWorkingDraftLock(() => {
      const result = sessions.requestAccountClosure(token, checkpointOwner, input.operationId, hashes => {
        requirePendingWorkingDrafts(matchesDevices(hashes));
      });
      if (result.error) return early(result.error === 'sign-in-required' ? 401 :
        result.error === 'account-closure-input' ? 400 : 409, result.error);
      const { requestId, requestedAt, withdrawUntil, revoked } = result;
      disconnectSessions(matchesDevices(revoked));
      return send(response, 200, { requestId, requestedAt, withdrawUntil }, { 'Set-Cookie': [
        ...clearClosureProof(request), setCookie(sessionCookie, '', 0), setCookie(loginCookie, '', 0), setCookie(emailCookie, '', 0),
      ] });
    });
  }

  function decideClosure(request, response, token, input, early) {
    if (Object.keys(input).length !== 2 || typeof input.requestId !== 'string' || typeof input.withdraw !== 'boolean') {
      return early(400, 'account-closure-input');
    }
    if (sessions.principal(token)) return early(409, 'account-session-changed');
    const proof = browserToken(request, closureCookie);
    if (!input.withdraw) {
      if (sessions.accountClosure(proof)?.requestId !== input.requestId) return early(409, 'account-closure-proof');
      return send(response, 204, null, { 'Set-Cookie': clearClosureProof(request) });
    }
    const result = sessions.withdrawAccountClosure(proof, input.requestId, request.headers['user-agent']);
    if (result.error) return early(result.error === 'account-closure-expired' ? 410 : 409, result.error);
    return send(response, 200, { signedIn: true }, { 'Set-Cookie': [
      setCookie(closureCookie, '', 0), setCookie(sessionCookie, result.token, sessionLifetimeSeconds),
    ] });
  }

  function flushWorkingDraftsBeforeRotation(token, accountId) {
    const current = sessions.principal(token);
    if (!current && !accountId) return;
    // Flush previously received edits before the credential transaction retires their room sessions.
    const currentDigest = current && accountSessionDigest(token);
    requirePendingWorkingDrafts((request, projectId) => {
      const author = projectSession(request, projectId);
      return Boolean((currentDigest && author.verifiedNamedRole && accountSessionDigest(author.token) === currentDigest) ||
        (accountId && author.principal?.accountId === accountId));
    });
  }

  async function readSnapshotObject(response, token, principal, projectId, expectedRevision) {
    const target = { projectId };
    const initial = snapshots.readHead(principal, target, { expectedRevision, metadataOnly: true });
    const head = initial.snapshot;
    if (!head) return sendProjectSnapshot(response, initial);
    const eligible = head.format === roomSnapshotFormat && Number.isSafeInteger(head.byteLength) &&
      head.byteLength > 0 && head.byteLength <= maxRoomUpdateBytes;
    const objectId = eligible ? objectReader.locate(head) : null;
    if (objectId === null) return sendProjectSnapshot(response, snapshots.readHead(principal, target, { expectedRevision }));

    const result = await objectReader.read(objectId, head);
    if (response.destroyed) return;
    const current = principal.projectId ? snapshots.projectSharePrincipal(token) : sessions.principal(token);
    if (!current || current.accountId !== principal.accountId) return send(response, 401, { error: 'sign-in-required' });
    const localCopy = result.kind === 'missing';
    // Recheck role and the logical head in the same store read, before disclosing any payload or object failure.
    const latest = snapshots.readHead(current, target, { expectedRevision: initial.revision, metadataOnly: !localCopy });
    const { payload, ...metadata } = latest.snapshot ?? {};
    if (!isDeepStrictEqual(metadata, head) || objectReader.locate(metadata) !== objectId) {
      return send(response, 409, { error: 'revision-conflict' }, { [revisionHeader]: String(latest.revision) });
    }
    if (result.kind === 'busy') return send(response, 503, { error: 'snapshot-unavailable' }, { 'Retry-After': '1' });
    if (result.kind === 'unavailable') return send(response, 503, { error: 'snapshot-unavailable' });
    return sendProjectSnapshot(response, { revision: latest.revision, snapshot: { ...metadata,
      payload: localCopy ? payload : result.payload } });
  }

  function canReadRetained(principal, projectId) {
    const approved = retainedRecovery ? retainedRecovery.ownerFor(projectId) === principal.accountId :
      (privateAssetProjectEnabled(projectId) || snapshots.canManageProjectQuota?.(principal));
    return principal.projectId === undefined && approved &&
      snapshots.projectRole(principal, projectId) === 'owner';
  }

  function sendProjectStorage(request, response, token, principal, projectId, { draftExportRevision, ...result }) {
    const verified = request.headers[checkpointOwnerHeader.toLowerCase()] === checkpointOwnerFor(token, principal);
    return send(response, 200, { ...result,
      ...(verified && canReadRetained(principal, projectId) && { retainedDownloads: true }),
      ...(verified && draftExportRevision && { draftExportRevision }),
      ...(verified && snapshots.hasProjectQuota?.(principal) && { projectQuotaAvailable: true }),
    });
  }

  function readRetainedDownload(request, response, url, token, principal, projectId, snapshotId) {
    if (!canReadRetained(principal, projectId)) {
      return send(response, 404, { error: 'not-found' });
    }
    if (request.headers.origin !== undefined && request.headers.origin !== origin) {
      return send(response, 403, { error: 'request-origin' });
    }
    if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
      return send(response, 409, { error: 'review-session-changed' });
    }
    if (!snapshotId && !retainedRecovery && request.headers.accept === retainedAuthorHistoryAccept) {
      const { searchParams: params } = url;
      const before = params.get('before');
      const savedBy = params.get('savedBy');
      const actors = params.get('actors');
      const labels = params.get('labels');
      const rawLabel = params.get('label');
      const label = rawLabel === null ? null : normalizeRetainedVersionLabel(rawLabel);
      const count = [before, savedBy, actors, labels, rawLabel].filter(value => value !== null).length;
      const directory = actors !== null || labels !== null;
      if (params.size !== count || (before !== null && (!/^[1-9]\d*$/u.test(before) || !Number.isSafeInteger(Number(before)))) ||
          (savedBy !== null && !isRetainedSaveActorId(savedBy)) || (rawLabel !== null && !label) ||
          (directory && ((actors ?? labels) !== '1' || (actors !== null && labels !== null) || savedBy !== null || rawLabel !== null))) {
        return send(response, 400, { error: 'snapshot-preconditions' });
      }
      return send(response, 200, snapshots.listRetainedAuthorHistory(principal, { projectId, actors: actors === '1', labels: labels === '1',
        before: before === null ? undefined : Number(before), savedBy: savedBy ?? undefined, label }));
    }
    const value = snapshotId ? request.headers[expectedRevisionHeader] : url.searchParams.get('before') ?? undefined;
    if (url.searchParams.size !== (!snapshotId && value !== undefined ? 1 : 0) ||
        (snapshotId || value !== undefined) && (!/^[1-9]\d*$/u.test(value ?? '') || !Number.isSafeInteger(Number(value)))) {
      return send(response, 400, { error: 'snapshot-preconditions' });
    }
    if (!snapshotId) {
      const before = value === undefined ? undefined : Number(value);
      return send(response, 200, snapshots.listRetainedDownloads(principal, { projectId, before }));
    }
    const snapshot = snapshots.readRetainedDownload(principal, { projectId, snapshotId, revision: Number(value) });
    if (!snapshot) return send(response, 404, { error: 'not-found' });
    const exposed = response.getHeader('Access-Control-Expose-Headers');
    if (exposed) response.setHeader('Access-Control-Expose-Headers', `${exposed}, ${snapshotIdHeader}, ${snapshotHashHeader}` +
      (retainedRecovery ? `, ${retainedRecoveryHeader}` : '') + (fontRecovery ? `, ${publicFontRecoveryHeader}` : ''));
    if (retainedRecovery) response.setHeader(retainedRecoveryHeader, '1');
    if (fontRecovery) response.setHeader(publicFontRecoveryHeader, fontRecovery.profile);
    response.setHeader(snapshotIdHeader, snapshot.snapshotId);
    response.setHeader(snapshotHashHeader, snapshot.digest);
    return sendProjectSnapshot(response, { revision: snapshot.snapshotRevision, snapshot });
  }

  async function writeRetainedVersionLabel(request, response, url, token, principal, projectId, snapshotId) {
    const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    if (request.headers.accept !== retainedAuthorHistoryAccept || !canReadRetained(principal, projectId)) {
      return early(404, 'not-found');
    }
    const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
    if (checkpointOwner !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
    const operationId = request.headers['idempotency-key'];
    if (url.search || !isRetainedVersionLabelOperationId(operationId)) return early(400, 'saved-version-label-input');
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return early(415, 'review-media-type');
    }
    const byteLimit = 768;
    if (Number(request.headers['content-length']) > byteLimit) return early(413, 'review-payload-too-large');
    if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
    const payload = await readBoundedPayload(request, byteLimit);
    if (!payload) return early(413, 'review-payload-too-large');
    let input;
    try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
    catch { return early(400, 'saved-version-label-input'); }
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
        !Number.isSafeInteger(input.revision) || input.revision < 1 ||
        !Number.isSafeInteger(input.expectedLabelVersion) || input.expectedLabelVersion < 0) {
      return early(400, 'saved-version-label-input');
    }
    const { revision, expectedLabelVersion } = input;
    const label = input.label === null ? null : normalizeRetainedVersionLabel(input.label);
    if (input.label !== null && !label) return early(400, 'saved-version-label-input');
    const current = sessions.principal(token);
    if (!current) return early(401, 'sign-in-required');
    if (checkpointOwner !== checkpointOwnerFor(token, current)) return early(409, 'review-session-changed');
    if (!canReadRetained(current, projectId)) return early(404, 'not-found');
    const result = snapshots.setRetainedVersionLabel(current, { projectId, snapshotId, revision, expectedLabelVersion, label, operationId });
    if (!result) return send(response, 404, { error: 'not-found' });
    return send(response, result.error ? 409 : 200, result);
  }

  async function writeSnapshot(request, response, token, principal, projectId) {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const mediaType = request.headers['content-type'];
    const requireHeadCoverage = mediaType === coveredRoomSnapshotMediaType;
    const roomSnapshot = requireHeadCoverage || mediaType === roomSnapshotMediaType;
    const supported = roomSnapshot || mediaType === 'application/octet-stream';
    const byteLimit = Math.min(maxStoredBytes, uploadByteLimit, roomSnapshot ? maxRoomUpdateBytes : Infinity);
    const operationId = request.headers['idempotency-key'] ?? '';
    const revision = request.headers[expectedRevisionHeader] ?? '';
    const expectedRevision = Number(revision);
    const validPreconditions = /^[A-Za-z0-9_-]{1,128}$/.test(operationId) && /^\d+$/.test(revision) && Number.isSafeInteger(expectedRevision);
    const contentLength = Number(request.headers['content-length']);
    const tooLarge = contentLength > byteLimit;
    // Keep the stream size check when the body length is unknown.
    const canCheckRevision = supported && validPreconditions && Number.isSafeInteger(contentLength) && contentLength >= 0 && !tooLarge;
    const admission = snapshots.snapshotWriteAdmission(principal, { projectId,
      operationId: canCheckRevision ? operationId : null, expectedRevision: canCheckRevision ? expectedRevision : null });
    if (!admission) return early(404, 'not-found');
    if (admission.role !== 'owner' && admission.role !== 'editor') return early(403, 'edit-access-required');
    if (principal.projectId && !requireHeadCoverage) return early(415, 'snapshot-media-type');
    if (!supported) return early(415, 'snapshot-media-type');
    if (!validPreconditions) return early(400, 'snapshot-preconditions');
    if (tooLarge) return early(413, 'snapshot-too-large');
    if (admission.currentRevision !== undefined) {
      return early(409, 'revision-conflict', { [revisionHeader]: String(admission.currentRevision) });
    }
    const release = await admitUpload(browserWritePrincipal(principal), response);
    if (!release) return response.destroyed ? undefined : early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
    try {
      if (response.destroyed) return;
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, byteLimit, { ...uploadDeadlines, reserve: release.resize });
      if (payload === uploadBusy) return early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
      if (!payload) return early(413, 'snapshot-too-large');
      const receipt = await retryAccountTransactionAdmission(() => {
        const current = sessions.principal(token) ?? snapshots.projectSharePrincipal(token);
        if (!current) return null;
        // The store checks current project membership and quotas again inside the revision transaction.
        const commit = readLiveRoom => snapshots.commitSnapshot(current, { projectId, operationId, expectedRevision, payload,
          format: roomSnapshot ? roomSnapshotFormat : 'opaque', requireHeadCoverage }, { readLiveRoom });
        const writer = roomSnapshot && !current.projectId ? checkpointOwnerFor(token, current) : null;
        const saved = commitRoomSave(projectId, payload, commit, request, writer);
        if (!requireHeadCoverage) recheckAccess(projectId);
        return saved;
      }, response);
      if (response.destroyed) return;
      if (receipt === null) return send(response, 401, { error: 'sign-in-required' });
      return send(response, 200, receipt);
    } catch (error) {
      if (isAccountTransactionAdmissionFailure(error)) return early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
      throw error;
    } finally { release(); }
  }

  const excerpts = {
    worksheet: { preview: snapshots.previewCloudWorksheetEvidence, share: snapshots.shareCloudWorksheetEvidence,
      list: snapshots.listCloudWorksheetEvidence, revoke: snapshots.revokeCloudWorksheetEvidence,
      requestBytes: 2048, busyCode: 'worksheet-evidence-busy' },
    pdf: { preview: snapshots.previewCloudPdfExcerptEvidence, share: snapshots.shareCloudPdfExcerptEvidence,
      list: snapshots.listCloudPdfExcerptEvidence, read: snapshots.readCloudPdfExcerptEvidence,
      revoke: snapshots.revokeCloudPdfExcerptEvidence, requestBytes: 4096, busyCode: 'pdf-excerpt-busy' },
  };

  async function writeReview(request, response, token, principal, projectId, resource, taskId, attachmentId, excerpt) {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const projectApps = resource === 'mcp-connections';
    const fileVisibility = resource === 'mcp-file-visibility';
    const excerptPreview = resource === 'excerpt-preview';
    const comment = resource === 'review';
    const guestReview = resource === 'guest-review';
    const compilationSuccess = resource === 'compilation-success';
    const role = snapshots.projectRole(principal, projectId);
    if (!role || ((fileVisibility || excerpt) && role !== 'owner')) return early(404, 'not-found');
    const commenter = commenterReviewEnabled && comment && role === 'commenter' && principal.projectId === undefined;
    if (guestReview ? role !== 'commenter' || principal.projectId !== projectId : role !== 'owner' && role !== 'editor' && !commenter && !(projectApps && role === 'viewer')) {
      return early(403, 'edit-access-required');
    }
    const reviewProfiles = comment ? request.headers.accept?.split(',').map(value => value.trim()) : undefined;
    const commenterProfile = reviewProfiles?.includes(commenterReviewAccept) === true;
    const capacityResolutionProfile = reviewProfiles?.includes(reviewCapacityResolutionAccept) === true;
    const checkpoint = request.headers[checkpointOwnerHeader.toLowerCase()];
    if (comment) response.appendHeader('Vary', 'Accept');
    if (commenter && !commenterProfile) return early(409, 'review-client-update-required');
    if (commenter && checkpoint !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
    const type = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (type !== 'application/json') return early(415, 'review-media-type');
    const operationId = request.headers['idempotency-key'] ?? '';
    if (!projectApps && !fileVisibility && !excerptPreview && !['host-access', 'project-host-access', 'direct-edits'].includes(resource) &&
        !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)) return early(400, 'review-input');
    const byteLimit = projectApps ? 1024 : excerpt?.requestBytes ?? compilationRequestLimits.get(resource) ?? maxReviewRequestBytes;
    if (Number(request.headers['content-length']) > byteLimit) return early(413, 'review-payload-too-large');
    if (excerpt && activeExcerptRequests >= maxActiveExcerptRequests) return early(503, excerpt.busyCode, { 'Retry-After': '1' });
    const release = excerpt ? null : await admitBrowserWrite(browserWritePrincipal(principal), response);
    if (!excerpt && !release) return response.destroyed ? undefined : early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
    if (excerpt) activeExcerptRequests++;
    try {
      if (response.destroyed) return;
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, byteLimit);
      if (!payload) return early(413, 'review-payload-too-large');
      let action;
      try { action = JSON.parse(reviewJsonDecoder.decode(payload)); }
      catch { return send(response, 400, { error: 'review-input' }); }
      const current = guestReview ? snapshots.projectSharePrincipal(token) : sessions.principal(token);
      if (!current) return send(response, 401, { error: 'sign-in-required' });
      if (guestReview) {
        if (current.projectId !== projectId || current.role !== 'commenter' || checkpoint !== checkpointOwnerFor(token, current)) {
          return early(409, 'review-session-changed');
        }
        if (!['thread', 'reply'].includes(action?.type) || action.aiAccess === true) return early(403, 'edit-access-required');
      }
      if (projectApps) {
        if (checkpoint !== checkpointOwnerFor(token, current)) return early(409, 'review-session-changed');
        const listing = snapshots.setProjectAppMode(current, projectId, action, mcpOAuth.clientName);
        if (action.mode !== action.expectedMode) notifyProjectApps(projectId, listing.apps.find(app => app.id === action.id)?.memberId);
        return send(response, 200, listing);
      }
      if (fileVisibility) {
        if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, current)) {
          return early(409, 'review-session-changed');
        }
        if (!fileVisibilityProfile(request)(action?.path)) return early(400, 'mcp-file-visibility-input');
        const visibility = snapshots.writeProjectFileVisibility(current, projectId, action);
        if (visibility.epoch !== action.epoch && isSavedWorksheetEvidencePath(action.path)) {
          for (const id of snapshots.teamWorksheetTasksForFile(projectId, action.path)) notifyAiTask(projectId, id);
        }
        return send(response, 200, projectFileVisibilityResponse(request, visibility));
      }
      if (excerpt) {
        const checkpoint = request.headers[checkpointOwnerHeader.toLowerCase()];
        if (checkpoint !== checkpointOwnerFor(token, current)) return early(409, 'review-session-changed');
        const refreshPrincipal = () => {
          const latest = sessions.principal(token);
          return latest && checkpoint === checkpointOwnerFor(token, latest) ? latest : null;
        };
        if (excerptPreview) {
          return send(response, 200, await excerpt.preview(current, projectId, taskId, action, refreshPrincipal));
        }
        const { receipt, changed } = await excerpt.share(current, projectId, taskId, operationId, action,
          sessions.displayName(current), refreshPrincipal);
        if (changed) notifyAiTask(projectId, taskId);
        return send(response, changed ? 201 : 200, { receipt });
      }
      if (resource === 'evidence-proposal' || resource === 'shared-file-evidence') {
        const checkpointOwner = checkpointOwnerFor(token, current);
        if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwner) return early(409, 'review-session-changed');
        const displayName = sessions.displayName(current);
        const isFileShare = resource === 'shared-file-evidence';
        const image = isFileShare && action?.mediaType === savedImageEvidenceMediaType && acceptsSavedImageEvidence(request);
        const { receipt, changed } = isFileShare
          ? snapshots.shareCloudFileEvidence(current, projectId, taskId, operationId, action, displayName, image)
          : snapshots.reviewCloudEvidenceProposal(current, projectId, taskId, attachmentId, action, displayName);
        if (changed) notifyAiTask(projectId, taskId);
        return send(response, isFileShare && changed ? 201 : 200, { receipt });
      }
      if (resource === 'direct-edits') {
        if (checkpoint !== checkpointOwnerFor(token, current)) return early(409, 'review-session-changed');
        const { publish, ...result } = snapshots.decideDirectEdit(current, projectId, action, () => mcpWorkspaceRoom(projectId));
        publish?.();
        if (!result.replayed) notifyReview(projectId);
        return send(response, 200, result);
      }
      if (resource === 'focus') {
        if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, current)) {
          return early(409, 'review-session-changed');
        }
        return send(response, 200, snapshots.commitMyFocus(current, projectId, operationId, action));
      }
      if (resource === 'compilation') {
        const checkpointOwner = checkpointOwnerFor(token, current);
        if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwner) return early(409, 'review-session-changed');
        const liveRoom = roomEpoch => proposalRoom(projectId, roomEpoch, checkpointOwner);
        if (action?.type === 'withdraw') {
          return send(response, 200, { compilation: snapshots.withdrawSavedMcpCompilation(current, projectId, action, liveRoom) });
        }
        if (action?.type === 'automatic-settings') {
          return send(response, 200, { settings: snapshots.setAutomaticCompilationSettings(current, projectId, action, liveRoom) });
        }
        if (action?.type === 'automatic-summary') {
          return send(response, 200, snapshots.shareAutomaticCompilation(current, projectId, operationId, action, liveRoom));
        }
        const receipt = snapshots.shareSavedMcpCompilation(current, projectId, operationId, action, liveRoom, { includeAiReadback: true });
        return send(response, 200, receipt);
      }
      if (resource === 'project-host-access') {
        const { changedTaskIds, ...result } = snapshots.changeProjectAiHostAccess(current, projectId, legacyMcpEndpoint, action);
        for (const id of changedTaskIds) notifyAiTask(projectId, id);
        return send(response, result.token ? 201 : 200, result);
      }
      if (resource === 'host-access') {
        if (!action || !['issue', 'revoke'].includes(action.type) || Object.keys(action).length !== 1) return early(400, 'ai-task-input');
        const { grant, changed } = snapshots.updateAiHostAccess(current, projectId, taskId, legacyMcpEndpoint, action.type === 'issue');
        if (changed) notifyAiTask(projectId, taskId);
        return send(response, grant ? 201 : 204, grant);
      }
      const displayName = guestReview ? null : sessions.displayName(current);
      if (compilationSuccess) {
        const checkpointOwner = checkpointOwnerFor(token, current);
        if (checkpoint !== checkpointOwner) return early(409, 'review-session-changed');
        const liveRoom = (roomEpoch) => hasVerifiedRoomMember?.(projectId, checkpointOwner, roomEpoch) === true;
        const { receipt, changed } = snapshots.reportProjectCompilationSuccess(current, projectId, operationId, action, displayName, liveRoom);
        if (changed) notifyCompilationSuccess?.(projectId, receipt.revision);
        return send(response, changed ? 201 : 200, { version: 1, receipt });
      }
      if (resource === 'shared-evidence') {
        const { receipt, changed } = snapshots.shareCloudTaskEvidence(current, projectId, taskId, operationId, action, displayName);
        if (changed) notifyAiTask(projectId, taskId);
        return send(response, changed ? 201 : 200, { receipt });
      }
      if (resource === 'task-proposal' || resource === 'task-compilation') {
        const checkpointOwner = checkpointOwnerFor(token, current);
        const liveRoom = (roomEpoch) => proposalRoom(projectId, roomEpoch, checkpointOwner);
        if (resource === 'task-compilation') {
          const { compilation, changed } = snapshots.reportAiTaskCompilation(current, projectId, taskId, operationId, action, displayName, liveRoom);
          if (changed) notifyAiTask(projectId, taskId);
          return send(response, 200, { compilation });
        }
        const reverse = action?.type === 'revert';
        const reconsider = action?.type === 'reconsider';
        if ((reverse || reconsider) && request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwner) {
          return early(409, 'review-session-changed');
        }
        const { changed, publish, ...outcome } = reconsider
          ? snapshots.reconsiderAiTaskProposal(current, projectId, taskId, operationId, action, displayName, liveRoom)
          : reverse ? snapshots.reverseAiTaskProposal(current, projectId, taskId, operationId, action, displayName, liveRoom)
            : snapshots.decideAiTaskProposal(current, projectId, taskId, operationId, action, displayName, liveRoom);
        publish?.();
        if (changed) notifyAiTask(projectId, taskId);
        return send(response, 200, outcome);
      }
      if (resource === 'ai-tasks') {
        const { task, created, changed } = snapshots.commitAiTask(current, projectId, operationId, action, displayName);
        if (changed) notifyAiTask(projectId, task.id);
        return send(response, created ? 201 : 200, { task });
      }
      if (commenter && !['thread', 'reply', 'ai-access'].includes(action?.type)) return early(403, 'edit-access-required');
      const verifiedCheckpoint = checkpoint !== undefined && checkpoint === checkpointOwnerFor(token, current);
      if (action?.type === 'resolve-at-capacity') {
        if (!capacityResolutionProfile) return early(409, 'review-client-update-required');
        if (!verifiedCheckpoint || current.projectId !== undefined) return early(409, 'review-session-changed');
      }
      const { event, replayed } = snapshots.commitReviewAction(current, projectId, operationId, action, displayName,
        { commenterProfile, verifiedCheckpoint, capacityResolutionProfile, guestReview });
      if (!replayed) {
        const unsequenced = event.type === 'ai-access' || event.type === 'resolve-at-capacity';
        notifyReview(projectId, unsequenced ? undefined : event.id);
      }
      return send(response, replayed ? 200 : 201, event);
    } finally {
      if (excerpt) activeExcerptRequests--;
      release?.();
    }
  }

  async function serveMcp(request, response, standard = false) {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== undefined && request.headers.origin !== api) return early(403, 'request-origin');
    if (request.method !== 'POST') return early(405, 'method-not-allowed', { Allow: 'POST' });
    const bearer = request.headers.authorization ?? '';
    const credential = (standard ? /^Bearer ((?:fe_pat_)?[A-Za-z0-9_-]{43})$/iu : /^Bearer (fe_(?:task|project)_[A-Za-z0-9_-]{43})$/iu).exec(bearer)?.[1];
    const personalCredential = credential?.startsWith('fe_pat_');
    const authenticate = (use, mutating) => personalCredential ? snapshots.mcpPersonalTokens.authenticate(credential, use, mutating)
      : mcpOAuth.authenticate(credential, use, mutating);
    const oauthRequired = () => early(401, 'authorization-required', { 'WWW-Authenticate': mcpOAuth.challenge(bearer) });
    const unauthorized = () => early(401, 'task-credential-required', {
      'WWW-Authenticate': 'Bearer realm="FellowEra task preview", error="invalid_token", ' +
        'error_description="Ask the project owner or task creator to issue current FellowEra access."',
    });
    // A known small body only needs its live account for admission. Unknown or
    // larger bodies need the full grant to reserve an upload. Always reauthorize
    // after the tool queue and again inside the operation, including small writes.
    const length = request.headers['content-length'];
    const smallPersonalBody = personalCredential && request.headers['transfer-encoding'] === undefined &&
      typeof length === 'string' && /^[1-9][0-9]*$/u.test(length) && Number(length) <= latexMcpRequestBytes;
    const initialScope = !standard ? null : smallPersonalBody
      ? snapshots.mcpPersonalTokens.smallBodyAccount(credential) : authenticate();
    const legacy = !standard && credential ? snapshots.aiHostCredentialAdmission(legacyMcpEndpoint, credential) : null;
    const credentialState = standard ? (initialScope ? 'active' : 'unknown') : (legacy?.state ?? 'unknown');
    if (credentialState === 'unknown') return standard ? oauthRequired() : unauthorized();
    const project = credential.startsWith('fe_project_');
    const scope = ({ taskId } = {}) => project ? { token: credential, taskId } : credential;
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return early(415, 'mcp-media-type');
    const permitsCreate = scope => scope?.allProjects === true && (personalCredential
      ? scope.permissions?.includes(latexMcpProjectCreateScope) : scope.allowProjectCreate === true);
    const permitsStagedCreate = scope => !personalCredential && permitsCreate(scope) &&
      snapshots.privateProjectCreation?.allowsManaged(scope) === true;
    const permitsWrite = scope => personalCredential
      ? scope?.permissions?.includes(latexMcpProjectWriteScope) : scope?.allowProjectWrite === true;
    const permitsReplies = scope => personalCredential
      ? scope?.permissions?.includes(latexMcpReplyScope) : scope?.allowReviewReplies === true;
    const permitsCommentCreation = scope => personalCredential
      ? scope?.permissions?.includes(latexMcpCreateCommentScope) : scope?.allowCreateComment === true;
    const permitsCommentRead = scope => personalCredential
      ? scope?.permissions?.includes('review:read-comments') && scope.permissions.includes('review') : scope?.allowComments === true;
    const permitsCommentReply = scope => permitsCommentCreation(scope) && permitsCommentRead(scope);
    const permitsProposal = scope => (scope?.allProjects === true || Array.isArray(scope?.projectIds)) &&
      (personalCredential ? scope.permissions?.includes('propose') : scope.allowProposals === true);
    const canSubmitProposal = standard ? permitsProposal(initialScope) : credentialState === 'active';
    const canSuggest = standard && canSubmitProposal && (!personalCredential || initialScope.permissions?.includes('source'));
    const bodyLimit = Math.min(Math.max(latexMcpRequestBytes, uploadByteLimit),
      permitsCreate(initialScope) || permitsWrite(initialScope)
      ? latexMcpWorkspaceRequestBytes
      : Math.max(latexMcpRequestBytes, permitsReplies(initialScope) ? latexMcpReplyRequestBytes : 0,
        canSubmitProposal ? latexMcpProposalRequestBytes : 0,
        permitsCommentCreation(initialScope) ? latexMcpCommentRequestBytes : 0));
    // A streaming client may be reading a single line even if its grant allows project imports.
    // Start unknown lengths in the ordinary body lane. Switch to upload accounting only
    // when the stream crosses the small-request boundary, before buffering the larger body.
    const bodyBytes = requestBodyReservation(request, latexMcpRequestBytes);
    if (bodyBytes > bodyLimit) return early(413, 'mcp-payload-too-large');
    const principal = 'account:' + (initialScope ?? legacy).accountId;
    const large = bodyBytes > latexMcpRequestBytes;
    // Some SDKs expose the response text but drop Retry-After. Only refusals
    // before dispatch can tell the caller this attempt did not start.
    const busy = meta => {
      if (response.destroyed) return;
      const locale = requestWebLocale(request.headers['accept-language'], meta?.['openai/locale'] ?? meta?.locale);
      const retryAfterSeconds = 1;
      return send(response, 503, {
        error: 'mcp-busy', started: false, retryAfterSeconds, message: mcpCopy[locale.id].requestBusy,
      }, { Connection: 'close', 'Retry-After': String(retryAfterSeconds), 'Content-Language': locale.tag });
    };
    let releaseBody = await (large ? admitUpload(principal, response) : admitMcpBody(principal, response));
    if (!releaseBody) return busy();
    let releaseTool;
    try {
      if (response.destroyed) return;
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const upgrade = !large && bodyLimit > latexMcpRequestBytes && {
        after: latexMcpRequestBytes,
        async acquire() {
          releaseBody();
          releaseBody = await admitUpload(principal, response);
          return Boolean(releaseBody);
        },
      };
      const bufferedBytes = !large && request.headers['transfer-encoding'] === undefined && length !== undefined
        ? bodyBytes : 0;
      const body = await readBoundedPayload(request, bodyLimit, { upgrade, bufferedBytes,
        reserve: bytes => bytes <= latexMcpRequestBytes || releaseBody.resize(bytes) });
      if (!releaseBody || body === uploadBusy) return busy();
      if (!body) return early(413, 'mcp-payload-too-large');
      let payload;
      try { payload = JSON.parse(reviewJsonDecoder.decode(body)); }
      catch { return early(400, 'mcp-input'); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return early(400, 'mcp-input');
      if (body.byteLength > latexMcpRequestBytes && !(payload.method === 'tools/call' &&
          ((payload.params?.name === 'create_project' && permitsCreate(initialScope)) ||
            (payload.params?.name === 'prepare_project_import' && permitsStagedCreate(initialScope) &&
              body.byteLength <= maxMcpPrivateCreationManifestBytes) ||
            (payload.params?.name === 'edit_project_files' && permitsWrite(initialScope)) ||
            (payload.params?.name === 'submit_review_proposal' && canSubmitProposal &&
              body.byteLength <= latexMcpProposalRequestBytes) ||
            (payload.params?.name === 'suggest' && canSuggest && body.byteLength <= latexMcpProposalRequestBytes) ||
            (payload.params?.name === 'create_comment' && permitsCommentCreation(initialScope) &&
              body.byteLength <= latexMcpCommentRequestBytes) ||
            (payload.params?.name === 'reply_to_comment' && permitsCommentReply(initialScope) &&
              body.byteLength <= latexMcpCommentRequestBytes) ||
            (payload.params?.name === 'post_review_reply' && permitsReplies(initialScope) && body.byteLength <= latexMcpReplyRequestBytes)))) {
        return early(413, 'mcp-payload-too-large');
      }
      response.setHeader('Cache-Control', 'private, no-store');
      // Retain a weighted permit through execution for large parsed request bodies.
      if (body.byteLength <= latexMcpRequestBytes) releaseBody();
      const { serveLatexMcp, serveLatexMcpConnection, expiredCredentialResult, reviewUpdateTool } = await import('./latex-account-mcp.mjs');
      const tool = payload.method === 'tools/call' ? payload.params?.name : undefined;
      const lane = !standard && tool === reviewUpdateTool ? admitMcpWait : mcpWriteTools.has(tool) ? admitMcpWrite : admitMcpRead;
      releaseTool = await lane(principal, response);
      if (!releaseTool) return busy(payload.params?._meta);
      if (response.destroyed) return;
      if (standard) {
        const active = authenticate();
        if (!active) return oauthRequired();
        if (active.discoveryOnly && !mcpDiscoveryMethods.has(payload.method)) return early(403, 'discovery-only');
        // Use the original tool catalogue only for protocol discovery. It has
        // no account identity and cannot authorize an operation or read data.
        const scope = active.discoveryOnly ? { allProjects: true, permissions: active.catalogPermissions } : active;
        const authorized = (read, mutating) => {
          const result = authenticate(read, mutating);
          if (!result) throw Object.assign(new Error('Connection no longer active'), { code: 'access-denied' });
          return result;
        };
        const app = current => ({ kind: personalCredential ? 'personal' : 'oauth',
          name: personalCredential ? current.name : mcpOAuth.clientName(current),
          ...(!personalCredential && { approvalReference: latexMcpOAuthApprovalReference(current.grantId) }),
          ...(current.expiresAt && { expiresAt: current.expiresAt }) });
        const allowFullReplyEvidence = current => !personalCredential || current.permissions.includes('source');
        if (scope.allProjects || Array.isArray(scope.projectIds)) {
          const permits = permission => !scope.permissions || scope.permissions.includes(permission);
          const permitsSource = permits('source');
          const compileRequests = !personalCredential && permitsSource && !scope.allProjects && snapshots.mcpCompileRequests;
          const readActivity = !personalCredential && snapshots.mcpReadActivity;
          const permitsProposals = permitsProposal(scope);
          const permitsEvidenceProposals = personalCredential
            ? scope.permissions?.includes('propose-evidence') && permits('review') : scope.allowEvidenceProposals === true;
          const permitsComments = permitsCommentRead(scope);
          const permitsHistory = !scope.allProjects && (personalCredential
            ? scope.permissions?.includes(latexMcpHistoryScope) && Boolean(scope.historyProjectIds?.length) : scope.allowHistory === true);
          const readSavedComparison = (projectId, read) => authorized(current => {
            snapshots.mcpProjectContext(current, projectId, latexMcpHistoryScope);
            snapshots.mcpProjectContext(current, projectId, 'source');
            return read(current);
          });
          const proposalWriter = current => ({
            grantId: current.grantId, kind: personalCredential ? 'personal' : 'oauth',
            name: personalCredential ? current.name : mcpOAuth.clientName(current),
            displayName: sessions.displayName(current),
          });
          function stagedCreation(current) {
            if (!permitsStagedCreate(current)) throw Object.assign(new Error('Private project import permission is required'), { code: 'access-denied' });
            return { kind: 'oauth', scope: current };
          }
          function createdProjectLink(project, operationId) {
            const url = new URL(enablePublicAccount ? '/latex/' : workbenchPath, origin);
            url.searchParams.set('view', 'shared');
            url.searchParams.set('project', project.projectId);
            return { ...project, operationId, url: url.href };
          }
          const inProject = (permission, projectId, read) => authorized(current =>
            read(snapshots.mcpProjectContext(current, projectId, permission)));
          // Resolve optional project selection and check the grant first. The two
          // human limits narrow the authorized operation inside its transaction.
          function requireAppEdit(current, context) {
            const { mode, ownerMode, memberMode } = snapshots.mcpProjectAppModes(current, context.projectId);
            if (mode === 'edit') return;
            const limitedBy = ownerMode === 'comment' ? (memberMode === 'comment' ? 'both' : 'owner') : 'member';
            throw Object.assign(new Error('The application is limited to comments in this project.'),
              { code: 'project-app-comment-only', limitedBy });
          }
          const inSourceProposal = (projectId, run) => authorized(current => {
            const source = snapshots.mcpProjectContext(current, projectId, 'source');
            const context = snapshots.mcpProjectContext(current, source.projectId, 'propose');
            requireAppEdit(current, context);
            return run(context, proposalWriter(current));
          }, true);
          function announceSuggestion({ receipt, changed }) {
            if (changed) {
              notifyReview(receipt.projectId, receipt.threadIds?.at(-1) ?? receipt.threadId);
              notifyAiTask(receipt.projectId, receipt.taskId);
            }
            return receipt;
          }
          function writableProject(current, projectId) {
            const context = snapshots.mcpProjectContext(current, projectId, latexMcpProjectWriteScope);
            if (!permitsWrite(current) || (context.role !== 'owner' && context.role !== 'editor')) {
              throw Object.assign(new Error('Current project editing permission is required'), { code: 'access-denied', limitedBy: 'role' });
            }
            return context;
          }
          return await serveLatexMcpConnection(request, response, payload, {
            listProjects: selection => authorized(current => snapshots.listMcpProjects(current, selection)),
            listTemplates: () => authorized(listMcpProjectTemplates),
            ...(!personalCredential && {
              observeConnectionVerification: () => snapshots.mcpOAuthGrants.authorization
                .observeConnectionVerification(credential, api + latexMcpConnectionPath),
              observeConnectionUse: () => snapshots.mcpOAuthGrants.authorization
                .observeConnectionUse(credential, api + latexMcpConnectionPath, scope.grantId),
            }),
            ...(permitsStagedCreate(scope) && {
              prepareProjectImport(input) {
                return authorized(current => {
                  const reservation = snapshots.privateProjectCreation.reserve(stagedCreation(current), input);
                  const uploads = reservation.uploads.map(upload => {
                    const url = api + '/api/latex/payload/mcp/uploads/' + upload.uploadId;
                    return { ...upload, uploadUrl: url, confirmUrl: url + '/confirm' };
                  });
                  return { ...reservation, uploads };
                }, latexMcpProjectCreateScope);
              },
            }),
            getConnectionInfo: ({ projectId }) => authorized(current => {
              const displayName = sessions.displayName(current);
              const permissions = current.permissions ?? [
                ...current.scope.split(' '),
                ...(current.allowEvidence ? ['evidence'] : []),
                ...(mcpWorkingDraftGranted(current) ? ['working-draft'] : []),
              ];
              const result = {
                connection: app(current),
                account: displayName ? { displayName } : {},
                projectSelection: current.allProjects ? { mode: 'all' } : { mode: 'selected', projectIds: current.projectIds },
                permissions,
              };
              if (projectId === undefined) return result;
              const access = !personalCredential || current.permissions.includes('source') ? 'source' : 'review';
              const { role } = snapshots.mcpProjectContext(current, projectId, access);
              const mode = snapshots.mcpProjectAppMode(current, projectId);
              const editor = role === 'owner' || role === 'editor';
              const editAllowed = editor && mode === 'edit';
              return { ...result, project: { id: projectId, role, ...(mode === 'comment' && { mode }),
                canEditFiles: editAllowed && permitsWrite(current),
                canReplyToReview: editor && permitsReplies(current),
                ...(permitsCommentCreation(current) && { canCreateComment: editor }),
                ...(permitsCommentReply(current) && { canReplyToComment: editor }),
                canSubmitProposal: editAllowed && (personalCredential ? current.permissions.includes('propose') : current.allowProposals === true),
                canReadWorkingDraft: editor && mcpWorkingDraftGranted(current),
                canReadSavedHistory: role === 'owner' && !current.allProjects && (personalCredential
                  ? Boolean(current.historyProjectIds?.includes(projectId)) : current.allowHistory === true),
              } };
            }),
            ...(permitsCreate(scope) && {
              async createProject(input) {
                if (input.template?.kind === 'staged-files') {
                  const { stageId, texts } = input.template;
                  return authorized(current => {
                    const staged = stagedCreation(current);
                    const project = snapshots.privateProjectCreation.commit(staged,
                      { operationId: input.operationId, stageId, texts }, proposalWriter(current));
                    return createdProjectLink(project, input.operationId);
                  }, latexMcpProjectCreateScope);
                }
                const prepared = await prepareMcpProjectCreation(input);
                return authorized(current => {
                  if (!permitsCreate(current)) {
                    throw Object.assign(new Error('Project creation permission is required'), { code: 'access-denied' });
                  }
                  const actor = proposalWriter(current);
                  const checkpointOwner = createHash('sha256')
                    .update(JSON.stringify(['mcp-create-project', current.accountId, actor.kind, actor.grantId])).digest('base64url');
                  const operationId = createHash('sha256').update(JSON.stringify([checkpointOwner, prepared.operationId])).digest('base64url');
                  const project = snapshots.createProject({ ...prepared, checkpointOwner, operationId }, () => current,
                    { withinTransaction: true, actor });
                  return createdProjectLink(project, prepared.operationId);
                }, latexMcpProjectCreateScope);
              },
            }),
            ...(permitsWrite(scope) && {
              listWorkspaceFiles({ projectId, ...page }) {
                return authorized(current => snapshots.listMcpWorkspaceFiles(writableProject(current, projectId), page));
              },
              readWorkspaceFile({ projectId, ...selection }) {
                return authorized(current => snapshots.readMcpWorkspaceFile(writableProject(current, projectId), selection));
              },
              editProjectFiles({ projectId, ...input }) {
                let room;
                const { update, ...result } = authorized(current => {
                  const context = writableProject(current, projectId);
                  requireAppEdit(current, context);
                  room = mcpWorkspaceRoom(projectId);
                  return snapshots.applyMcpProjectFileEdits(context, input, proposalWriter(current), { captureRoom: room?.capture });
                }, latexMcpProjectWriteScope);
                if (update) {
                  room?.publish({ update, roomMatchesSaved: true }, { ...result.receipt, actor: result.actor });
                  notifyReview(projectId);
                }
                return result;
              },
            }),
            ...((permitsSource || permitsComments) && {
              search: {
                source: permitsSource,
                comments: permitsComments,
                read: selection => authorized(current => {
                  const { projectId, in: domain = 'source', cursor } = selection;
                  if (domain === 'source') {
                    const context = snapshots.mcpProjectContext(current, projectId, 'source');
                    return snapshots.searchMcpManuscript(context, selection);
                  }
                  const review = snapshots.mcpProjectContext(current, projectId, 'review:read-comments');
                  if (domain === 'comments') return snapshots.searchMcpProjectComments(review, selection);
                  const source = snapshots.mcpProjectContext(current, review.projectId, 'source');
                  if (typeof cursor === 'string') return snapshots.searchMcpProjectComments(review, selection, 'all');

                  return snapshots.withMcpCommentSearchStart(review, selection, (discussion, decodedHead) => {
                    const page = snapshots.searchMcpManuscript(source, selection, discussion.stamp, decodedHead);
                    return { ...page, nextCursor: page.nextCursor ?? discussion.cursor };
                  });
                }),
              },
            }),
            ...(permitsHistory && {
              listVersions: ({ projectId, ...page }) => inProject(latexMcpHistoryScope, projectId, context => snapshots.listMcpVersions(context, page)),
            }),
            ...((snapshots.savedChanges && !personalCredential && permitsSource && permitsHistory) && {
              getChanges: selection => readSavedComparison(selection.projectId, current => snapshots.savedChanges.page(current, selection)),
              getDiff: ({ from, to, ...selection }, signal) => snapshots.savedChanges.diff({ ...selection, fromSave: from, toSave: to },
                read => readSavedComparison(selection.projectId, read), signal),
            }),
            ...(permits('review') && {
              listTasks: ({ projectId, ...page }) => authorized(current => {
                const context = snapshots.mcpProjectContext(current, projectId, 'review');
                return snapshots.listMcpConnectionTasks({ ...context, allowAssistantReplies: permitsReplies(current) }, page, legacyMcpEndpoint);
              }),
              listReviewUpdates: selection => authorized(current => {
                const context = snapshots.mcpProjectContext(current, selection.projectId, 'review');
                return snapshots.listMcpReviewUpdates({ ...context, allowAssistantReplies: permitsReplies(current) }, selection);
              }),
              readTask: selection => authorized(current => {
                const context = snapshots.mcpProjectContext(current, selection.projectId, 'review');
                return snapshots.readMcpConnectionTask({ ...context, allowAssistantReplies: permitsReplies(current),
                  allowFullReplyEvidence: allowFullReplyEvidence(current) }, selection, legacyMcpEndpoint);
              }),
              readSource: selection => inProject('review', selection.projectId, context => snapshots.readMcpConnectionSource(context, selection)),
              ...(!active.discoveryOnly && snapshots.canReadMcpFocus(scope) && { readFocus: selection => inProject('review', selection.projectId,
                context => snapshots.readMcpFocus(context, selection)) }),
            }),
            ...(permitsComments && {
              listComments: selection => inProject('review:read-comments', selection.projectId,
                context => snapshots.listMcpProjectComments(context, selection)),
              readComment: selection => inProject('review:read-comments', selection.projectId,
                context => snapshots.readMcpProjectComment(context, selection)),
            }),
            ...(permitsCommentCreation(scope) && {
              createComment({ projectId, ...input }) {
                const { receipt, changed } = authorized(current => {
                  const context = snapshots.mcpProjectContext(current, projectId, 'source');
                  const attribution = mcpProjectAttribution(context.projectId, context.accountId, context.role, proposalWriter(current));
                  return snapshots.createMcpProjectComment(context, input, attribution);
                }, latexMcpCreateCommentScope);
                if (changed) notifyReview(receipt.projectId, receipt.commentId);
                return receipt;
              },
            }),
            ...(permitsCommentReply(scope) && {
              replyToComment({ projectId, ...input }) {
                const { receipt, changed } = authorized(current => {
                  const context = snapshots.mcpProjectContext(current, projectId, 'review:read-comments');
                  const attribution = mcpProjectAttribution(context.projectId, context.accountId, context.role, proposalWriter(current));
                  return snapshots.replyToMcpProjectComment(context, input, attribution);
                }, latexMcpCreateCommentScope);
                if (changed) notifyReview(receipt.projectId, receipt.replyId);
                return receipt;
              },
            }),
            ...(permitsReplies(scope) && {
              postReviewReply({ projectId, ...reply }) {
                const result = authorized(current => {
                  const context = snapshots.mcpProjectContext(current, projectId, 'review');
                  return snapshots.postMcpProjectReply({ ...context, allowFullReplyEvidence: allowFullReplyEvidence(current) }, reply, proposalWriter(current));
                }, latexMcpReplyScope);
                if (!result.replayed) {
                  notifyReview(result.projectId, result.event.id);
                  notifyAiTask(result.projectId, result.taskId);
                }
                return result;
              },
            }),
            ...(permitsSource && {
              listFiles: ({ projectId, ...page }) => authorized(current => snapshots.listMcpManuscriptFiles(
                snapshots.mcpProjectContext(current, projectId, 'source'), page, current.grantId)),
              overview: ({ projectId }) => inProject('source', projectId, snapshots.readMcpManuscriptOverview),
              lookupLabel: selection => inProject('source', selection.projectId, context => snapshots.lookupMcpManuscriptLabel(context, selection)),
              outline: selection => inProject('source', selection.projectId, context => snapshots.readMcpManuscriptFile(context, selection, true)),
              readFile(selection) {
                if (!readActivity) return inProject('source', selection.projectId, context => snapshots.readMcpManuscriptFile(context, selection));
                const { result, refusal } = readActivity.withAvailableWriter(() => authorized(current => {
                  const context = snapshots.mcpProjectContext(current, selection.projectId, 'source');
                  return readActivity.recordManuscriptRead(context, selection, proposalWriter(current));
                }, latexMcpReadActivityWrite));
                if (refusal) throw refusal;
                return result;
              },
              readManuscript: selection => inProject('source', selection.projectId, context => snapshots.readMcpManuscriptBundle(context, selection)),
              readCompile(selection) {
                function read(current, audit) {
                  const context = snapshots.mcpProjectContext(current, selection.projectId, 'source');
                  const job = compileRequests && selection.revision === undefined
                    ? compileRequests.poll(current, { ...selection, projectId: context.projectId }) : null;
                  if (job) return job;
                  const manual = snapshots.readMcpSavedCompilation(context, selection);
                  if (selection.revision !== undefined && selection.revision !== manual.revision) {
                    snapshots.mcpProjectContext(current, context.projectId, latexMcpHistoryScope);
                  } else if (manual.outcome !== 'unreported') return manual;
                  return snapshots.readMcpAutomaticCompilation(context, selection, audit);
                }
                const { available } = authorized(current => ({ available: read(current, false) }));
                if (available) return available;
                try {
                  return snapshots.withAutomaticCompilationAudit(() =>
                    authorized(current => read(current, true), latexMcpCompileSummaryRead));
                } catch (error) {
                  if (!isAccountDatabaseContention(error)) throw error;
                  throw Object.assign(new Error('Compile summary audit is busy.'), { code: 'mcp-read-activity-busy' });
                }
              },
            }),
            ...(compileRequests && {
              acceptsCompileRequests: true,
              ...(authorized(current => ({ approved: compileRequests.canRequest(current) })).approved && {
                requestCompile: selection => compileRequests.request(credential, selection, proposalWriter),
              }),
              ...(trustedPdf && authorized(current => ({ approved: compileRequests.canReadPdfPage(current) })).approved && {
                readPdfPage: (selection, deliver, signal) => trustedPdf.read(credential, selection, deliver, signal),
              }),
            }),
            ...(permits('review') && permitsSource && {
              readCitation(selection) {
                const { result, changed } = authorized(current => {
                  const context = snapshots.mcpProjectContext(current, selection.projectId, 'review');
                  snapshots.mcpProjectContext(current, context.projectId, 'source');
                  return snapshots.readMcpConnectionCitation(context, selection, proposalWriter(current));
                }, 'record-citation-read');
                if (changed) notifyAiTask(result.projectId, result.taskId);
                return result;
              },
            }),
            ...((personalCredential ? scope.permissions?.includes('evidence') : scope.allowEvidence === true) && {
              readEvidence: selection => inProject('evidence', selection.projectId,
                context => snapshots.readMcpConnectionEvidence(context, selection)),
            }),
            ...(permitsEvidenceProposals && {
              submitEvidence({ projectId, ...input }) {
                const { receipt, changed } = authorized(current => {
                  const context = snapshots.mcpProjectContext(current, projectId, 'propose-evidence');
                  requireAppEdit(current, context);
                  return snapshots.submitMcpEvidenceProposal(context, input, proposalWriter(current));
                }, 'propose-evidence');
                if (changed) notifyAiTask(receipt.projectId, receipt.taskId);
                return receipt;
              },
            }),
            ...(mcpWorkingDraftGranted(scope) && {
              readWorkingDraft: selection => authorized(current => snapshots.readMcpWorkingDraft(current, selection)),
            }),
            ...(permitsProposals && {
              submitProposal({ projectId, ...proposal }) {
                const { receipt, changed } = authorized(current => {
                  const context = snapshots.mcpProjectContext(current, projectId, 'propose');
                  requireAppEdit(current, context);
                  return snapshots.submitMcpProjectProposal(context, proposal, proposalWriter(current));
                }, true);
                if (changed) notifyAiTask(receipt.projectId, receipt.taskId);
                return receipt;
              },
            }),
            ...(permitsProposals && permits('source') && {
              suggest({ projectId, ...proposal }) {
                return announceSuggestion(inSourceProposal(projectId, (context, writer) =>
                  snapshots.suggestMcpProjectReview(context, proposal, writer)));
              },
              async addReference({ projectId, doi, ...input }, signal) {
                if (doi !== undefined) {
                  const probe = { ...input, doi: normalizeReferenceDoi(doi) };
                  const { selected, result } = inSourceProposal(projectId, (context, writer) => ({
                    selected: context.projectId, result: snapshots.probeMcpReference(context, probe, writer),
                  }));
                  if (!result.needsResolution) return result.receipt;
                  if (activeReferenceLookup) throw Object.assign(new Error('DOI lookup already in progress'), { code: 'reference-doi-busy' });
                  activeReferenceLookup = true;
                  const disconnect = new AbortController();
                  const abort = () => disconnect.abort();
                  response.once('close', abort);
                  if (response.destroyed) abort();
                  const lookupSignal = signal ? AbortSignal.any([signal, disconnect.signal]) : disconnect.signal;
                  try {
                    const { bibtex } = await resolveMcpReferenceDoi(probe.doi, { fetcher: mcpReferenceFetch, signal: lookupSignal });
                    lookupSignal.throwIfAborted();
                    return announceSuggestion(inSourceProposal(selected, (context, writer) =>
                      snapshots.suggestMcpReference(context, { ...probe, bibtex }, writer)));
                  } finally {
                    response.off('close', abort);
                    activeReferenceLookup = false;
                  }
                }
                return announceSuggestion(inSourceProposal(projectId, (context, writer) =>
                  snapshots.suggestMcpReference(context, input, writer)));
              },
            }),
          });
        }
        const filesApproved = Boolean(scope.sourceFiles?.length);
        return await serveLatexMcpConnection(request, response, payload, {
          ...((scope.taskIds.length || !filesApproved) && {
            listTasks: () => authorized(context => snapshots.listMcpConnectionTasks(context, undefined, legacyMcpEndpoint)),
            readSource: selection => authorized(grant => snapshots.readMcpConnectionSource(grant, selection)),
          }),
          ...(filesApproved && {
            listFiles: page => authorized(current => snapshots.listMcpManuscriptFiles(current, page, current.grantId)),
            overview: () => authorized(snapshots.readMcpManuscriptOverview),
            lookupLabel: selection => authorized(grant => snapshots.lookupMcpManuscriptLabel(grant, selection)),
            outline: selection => authorized(grant => snapshots.readMcpManuscriptFile(grant, selection, true)),
            readFile: selection => authorized(grant => snapshots.readMcpManuscriptFile(grant, selection)),
          }),
        });
      }
      const currentCredentialState = snapshots.aiHostCredentialState(legacyMcpEndpoint, credential);
      if (credentialState === 'expired' || currentCredentialState !== 'active') {
        if (currentCredentialState !== 'expired') return unauthorized();
        const result = expiredCredentialResult(payload, project);
        return result ? send(response, 200, result) : unauthorized();
      }
      return await serveLatexMcp(request, response, payload, {
        ...(project && { listProjectTasks: () => snapshots.listProjectAiTasks(legacyMcpEndpoint, credential) }),
        observeClient: (implementation) => snapshots.observeAiHostClient(legacyMcpEndpoint, credential, implementation),
        claim(selection) {
          const { claim, changed } = snapshots.claimAiTask(legacyMcpEndpoint, scope(selection));
          if (changed) notifyAiTask(claim.projectId, claim.task.id);
          return claim;
        },
        readDiscussion: (selection) => snapshots.readAiTaskDiscussion(legacyMcpEndpoint, scope(selection), selection),
        readSource(selection) {
          const { result, changed } = snapshots.readAiTaskSource(legacyMcpEndpoint, scope(selection), selection);
          if (changed) notifyAiTask(result.projectId, result.taskId);
          return result;
        },
        readCitation(selection) {
          const { result, changed } = snapshots.readAiTaskCitation(legacyMcpEndpoint, scope(selection), selection);
          if (changed) notifyAiTask(result.projectId, result.taskId);
          return result;
        },
        submitProposal(proposal) {
          const { receipt, changed } = snapshots.submitAiTaskProposal(legacyMcpEndpoint, scope(proposal), proposal);
          if (changed) notifyAiTask(receipt.projectId, receipt.taskId);
          return receipt;
        },
        postReply(reply) {
          const { projectId, taskId, event, replayed } = snapshots.postAiTaskReply(legacyMcpEndpoint, scope(reply), reply);
          if (!replayed) {
            notifyReview(projectId, event.id);
            notifyAiTask(projectId, taskId);
          }
          return { projectId, event };
        },
        listEvidence: (selection) => snapshots.listHostTaskEvidence(legacyMcpEndpoint, scope(selection)),
        readEvidence: (selection) => snapshots.readHostTaskEvidence(legacyMcpEndpoint, scope(selection), selection.evidenceId),
        readStatus: (selection) => snapshots.readAiTaskStatus(legacyMcpEndpoint, scope(selection)),
        async waitForUpdates({ taskId, after, statusCursor, timeoutMs, includeTaskAssistantReplies }) {
          const disconnect = new AbortController();
          const abort = () => disconnect.abort();
          response.once('close', abort);
          const deadline = performance.now() + timeoutMs;
          try {
            while (!response.destroyed) {
              const state = snapshots.readAiTaskUpdates(legacyMcpEndpoint, scope({ taskId }), after, includeTaskAssistantReplies);
              const remaining = deadline - performance.now();
              if (state.events.length || statusCursor !== state.statusCursor || remaining <= 0) return state;
              await wait(Math.min(250, remaining), undefined, { signal: disconnect.signal });
            }
            throw new DOMException('Host disconnected.', 'AbortError');
          } catch (error) {
            if (error.code === 'access-denied' && snapshots.aiHostCredentialState(legacyMcpEndpoint, credential) === 'expired') {
              throw Object.assign(error, { code: 'host-credential-expired' });
            }
            throw error;
          } finally { response.off('close', abort); }
        },
      });
    } finally {
      releaseTool?.();
      releaseBody?.();
    }
  }

  function mailAddress(request) {
    return authClientAddress(request);
  }

  function mailLimitResponse(response, { error, retryAfterSeconds }) {
    return send(response, 429, { error, retryAfterSeconds }, { 'Retry-After': String(retryAfterSeconds) });
  }

  async function sendInvitationEmail(request, response, token, current, projectId, invitationId, locale, challengeToken) {
    const role = snapshots.projectRole(current, projectId);
    if (!role) return send(response, 404, { error: 'not-found' });
    if (role !== 'owner') return send(response, 403, { error: 'invite-owner-required' });
    if (!invitationEmail) return send(response, 503, { error: 'invite-email-unavailable' });
    if (emailing.has(invitationId)) return send(response, 409, { error: 'invite-email-in-progress' });
    if (emailing.size >= maxActiveInvitationEmails) return send(response, 503, { error: 'invite-email-busy' }, { 'Retry-After': '1' });
    const supportsCommenterInvitations = invitationEmail.supportsCommenterInvitations === true;
    const existingReceipt = snapshots.readProjectInvitationEmailReceipt(current, projectId, invitationId, supportsCommenterInvitations);
    if (existingReceipt?.disabled) return send(response, 503, { error: 'invite-email-unavailable' });
    if (existingReceipt) return send(response, 200, existingReceipt);
    emailing.add(invitationId);
    try {
      const challenge = await checkAccountChallenge(challengeToken, 'invite-email', authClientAddress(request));
      if (challenge) return sendAccountChallengeError(response, challenge);
      const mailer = sessions.principal(token);
      if (!mailer) return send(response, 401, { error: 'sign-in-required' });
      if (mailer.accountId !== current.accountId) return send(response, 409, { error: 'review-session-changed' });
      const prepared = snapshots.reserveProjectInvitationEmail(mailer, projectId, invitationId, inviteRequestDigests, invitationEmail.accepts, locale,
        sessions.displayName(mailer), supportsCommenterInvitations, mailQuota && (email => mailQuota.reserve(email, mailAddress(request), mailer.accountId)));
      if (prepared.error) return mailLimitResponse(response, prepared);
      if (prepared.disabled) return send(response, 503, { error: 'invite-email-unavailable' });
      if (prepared.sentAt !== undefined) return send(response, 200, prepared);
      const link = new URL(inviteReturns.get(prepared.requestDigest));
      link.searchParams.set('lang', prepared.locale);
      link.hash = 'project-invite=' + prepared.token;
      try { await invitationEmail({ to: prepared.to, link: link.href, idempotencyKey: 'fellowera-invitation-' + invitationId,
        ...(prepared.context && { context: prepared.context }) }); }
      catch { return send(response, 503, { error: 'invite-email-unconfirmed' }); }
      const receipt = snapshots.confirmProjectInvitationEmail(invitationId);
      const session = sessions.principal(token);
      if (!session) return send(response, 401, { error: 'sign-in-required' });
      if (snapshots.projectRole(session, projectId) !== 'owner') return send(response, 403, { error: 'invite-owner-required' });
      return send(response, 200, { ...receipt, mailCooldownSeconds: prepared.mailCooldownSeconds });
    } finally { emailing.delete(invitationId); }
  }

  async function writeInvitation(request, response, token, route, accepting) {
    const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const [, projectId, invitationId, action] = route ?? [];
    const kind = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (!action && kind !== 'application/json') return early(415, 'review-media-type');
    const operationId = request.headers['idempotency-key'] ?? '';
    if (!accepting && !action && !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)) return early(400, 'invite-input');
    // Allow at most one inbox page (30 UUIDs) for a batch decline.
    const limit = action === 'email' ? maxAccountAuthRequestBytes : accepting ? 2_048 : maxInvitationRequestBytes;
    if (Number(request.headers['content-length']) > limit) return early(413, 'review-payload-too-large');
    if (activeInvitationWrites >= maxActiveInvitationWrites) return early(503, 'snapshot-writes-busy');
    activeInvitationWrites++;
    try {
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, limit);
      if (!payload) return early(413, 'review-payload-too-large');
      let input;
      if (payload.length || !action) {
        try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
        catch { return early(400, 'invite-input'); }
      }
      if (accepting) {
        if (input?.action === 'decline') {
          return send(response, 200, snapshots.declineRecipientInvitations(input, () => invitationInboxSession(request, token)));
        }
        if (Object.hasOwn(input ?? {}, 'invitationId')) {
          const verifyInboxSession = () => invitationInboxSession(request, token);
          return await retryWorkingDraftLock(() => send(response, 200,
            snapshots.acceptRecipientInvitation(input, verifyInboxSession, notifyProjectAccess, requireJoiningEditorDraft)));
        }
        const verifyRecipient = () => sessions.invitationPrincipal(token);
        if (input?.action === 'preview') {
          const { role, projectTitle, issuerId } = snapshots.previewProjectInvitation(input, verifyRecipient);
          const inviterName = sessions.displayName({ accountId: issuerId });
          return send(response, 200, projectInvitationContext({ role, projectTitle, inviterName }));
        }
        return await retryWorkingDraftLock(() => send(response, 200,
          snapshots.acceptProjectInvitation(input, verifyRecipient, notifyProjectAccess, requireJoiningEditorDraft)));
      }
      const current = sessions.principal(token);
      if (!current) return early(401, 'sign-in-required');
      if (action) {
        if (payload.length && (!input || typeof input !== 'object' || Array.isArray(input))) return early(400, 'invite-input');
        const keys = Object.keys(input ?? {});
        if (action === 'email') {
          if (keys.length && (kind !== 'application/json' || keys.some(key => key !== 'locale' && key !== 'challengeToken') ||
              (input.locale !== undefined && (typeof input.locale !== 'string' || input.locale.length > 32)))) return early(400, 'invite-input');
          // Persist the workbench ID even when the caller sends a regional language tag.
          const locale = webLocale(input?.locale).id;
          return await sendInvitationEmail(request, response, token, current, projectId, invitationId, locale, input?.challengeToken);
        }
        if (keys.length) return early(400, 'invite-input');
        snapshots.revokeProjectInvitation(current, projectId, invitationId);
        return send(response, 204);
      }
      return send(response, 201, { invitation: snapshots.createProjectInvitation(current, projectId, operationId, input) });
    } finally { activeInvitationWrites--; }
  }

  async function startInvitationLogin(request, response, sessionToken, previousLogin) {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const mediaType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/json') return early(415, 'review-media-type');
    if (Number(request.headers['content-length']) > maxInvitationRequestBytes) return early(413, 'review-payload-too-large');
    if (activeInvitationWrites >= maxActiveInvitationWrites) return early(503, 'snapshot-writes-busy');
    activeInvitationWrites++;
    try {
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, maxInvitationRequestBytes);
      if (!payload) return early(413, 'review-payload-too-large');
      let input;
      try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
      catch { return early(400, 'invite-input'); }
      if (!input || typeof input !== 'object' || typeof input.token !== 'string' ||
          !workbenchLanguages.has(input.lang)) return early(400, 'invite-input');
      const fields = Object.keys(input).length;
      const { locale, entry } = input;
      const explicitEntry = fields === 4 && workbenchEntries.has(entry) && workbenchLocales.get(locale) === input.lang;
      if (!(fields === 2 && locale === undefined && entry === undefined) && !explicitEntry) return early(400, 'invite-input');
      const returnPath = explicitEntry ? returnToWorkbench(locale, false, true, false, entry).slice(returnOrigin.length) : undefined;
      const login = sessions.createLogin(input.lang, sessionToken, previousLogin, {
        invitationToken: input.token, locale, returnPath, clientAddress: authClientAddress(request),
      });
      if (login.retryAfterSeconds) return early(429, 'login-start-limit', { 'Retry-After': String(login.retryAfterSeconds) });
      const { token, state, nonce, codeChallenge } = login;
      const authorizationUrl = identity.authorizationUrl({ state, nonce, codeChallenge, selectAccount: true });
      return send(response, 200, { authorizationUrl }, { 'Set-Cookie': setCookie(loginCookie, token, loginLifetimeSeconds) });
    } finally { activeInvitationWrites--; }
  }

  // Suppress simultaneous duplicates without keeping a database transaction open over the network.
  const pendingChallenges = new Set();
  async function checkAccountChallenge(token, action, address) {
    const required = { status: 403, error: 'account-challenge-required' };
    const unavailable = { status: 503, error: 'account-challenge-unavailable' };
    if (!accountTurnstile) return unavailable;
    if (!accountChallengeToken(token) || pendingChallenges.has(token)) return required;
    const reservation = sessions.reserveAccountChallenge(token, address);
    if (reservation.replay) return required;
    if (reservation.retryAfterSeconds) return { ...unavailable, status: reservation.local ? 429 : 503,
      retryAfterSeconds: reservation.retryAfterSeconds };
    pendingChallenges.add(token);
    try {
      if (!await accountTurnstile.verify(token, action)) return required;
      const { replay, retryAfterSeconds } = sessions.confirmAccountChallenge(token);
      if (replay) return required;
      return retryAfterSeconds ? { ...unavailable, retryAfterSeconds } : null;
    } catch {
      return { ...unavailable, retryAfterSeconds: 5 };
    } finally {
      pendingChallenges.delete(token);
    }
  }

  function sendAccountChallengeError(response, { status, error, retryAfterSeconds }) {
    return send(response, status, { error }, { Connection: 'close',
      ...(retryAfterSeconds && { 'Retry-After': String(retryAfterSeconds) }) });
  }

  async function passwordWork(response, subject, operation) {
    const release = await admitPasswordWork(subject, response);
    if (!release) return null;
    try { return response.destroyed ? null : await operation(); }
    finally { release(); }
  }

  async function writeAccountAuth(request, response, token, action) {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    const signInResult = (issued) => {
      if (issued.closureToken) {
        if (!enableAccountClosure) return early(409, 'account-closure-pending');
        return early(409, 'account-closure-review', { 'Set-Cookie': closureLoginCookies(request, issued) });
      }
      if (issued.error) return early(409, issued.error);
      return send(response, 200, { signedIn: true }, { 'Set-Cookie': [
        ...clearClosureProof(request),
        setCookie(emailCookie, '', 0), setCookie(loginCookie, '', 0), setCookie(sessionCookie, issued.token ?? issued, sessionLifetimeSeconds),
      ] });
    };
    const passwordBusy = () => early(503, 'account-auth-unavailable', { 'Retry-After': '1' });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const displayNameUpdate = action === 'display-name';
    const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
    if (displayNameUpdate || action === 'closure') {
      const principal = sessions.principal(token);
      if (!principal) return early(401, 'sign-in-required');
      if (checkpointOwner !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
    }
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return early(415, 'review-media-type');
    const limit = action === 'latex-onboarding-v1' ? maxAccountOnboardingRequestBytes
      : action === 'google-link' || displayNameUpdate ? maxInvitationRequestBytes : maxAccountAuthRequestBytes;
    if (Number(request.headers['content-length']) > limit) return early(413, 'review-payload-too-large');
    const address = authClientAddress(request);
    const subject = address;
    const release = displayNameUpdate ? null : await admitAccountAuth(subject, response);
    if (!displayNameUpdate && !release) return response.destroyed ? undefined : passwordBusy();
    try {
      if (response.destroyed) return;
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, limit);
      if (!payload) return early(413, 'review-payload-too-large');
      const invalidInput = displayNameUpdate ? 'account-display-name-input' : 'account-auth-input';
      let input;
      try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
      catch { return early(400, invalidInput); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return early(400, invalidInput);

      if (action === 'closure') return await requestClosure(request, response, token, checkpointOwner, input, early);
      if (action === 'closure-decision') return decideClosure(request, response, token, input, early);
      if (displayNameUpdate) {
        if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'displayName')) return early(400, invalidInput);
        const result = sessions.updateAccountDisplayName(token, checkpointOwner, input.displayName);
        if (result.error === 'sign-in-required') return early(401, result.error);
        if (result.error === 'review-session-changed') return early(409, result.error);
        if (result.error) return early(400, result.error);
        return send(response, 200, result);
      }

      if (action === 'latex-onboarding-v1') {
        if (Object.keys(input).length !== 1 || input.completed !== true) return early(400, 'account-auth-input');
        const status = sessions.completeAccountOnboarding(token, request.headers[checkpointOwnerHeader.toLowerCase()]);
        if (status.error) return early(status.error === 'sign-in-required' ? 401 : 409, status.error);
        return send(response, 200, status);
      }

      const loginToken = browserToken(request, loginCookie, accountLoginToken);
      const emailToken = browserToken(request, emailCookie);
      if (action === 'google-link') {
        const { locale, returnPath: value } = input;
        const returnPath = accountReturnPath(value);
        const language = workbenchLocales.get(locale);
        if (Object.keys(input).length !== 2 || !language || !returnPath) return early(400, 'account-auth-input');
        const login = sessions.createLogin(language, token, loginToken, { locale, returnPath, linkGoogle: true, clientAddress: address });
        if (login.error) return early(403, login.error);
        if (login.retryAfterSeconds) return early(429, 'login-start-limit', { 'Retry-After': String(login.retryAfterSeconds) });
        const { token: next, state, nonce, codeChallenge } = login;
        return send(response, 200, { authorizationUrl: identity.authorizationUrl({ state, nonce, codeChallenge, selectAccount: true }) },
          { 'Set-Cookie': setCookie(loginCookie, next, loginLifetimeSeconds) });
      }

      if (action === 'email-start') {
        const { email: rawAddress, purpose, locale, challengeToken } = input;
        const email = normalizeInvitationEmail(rawAddress);
        if (Object.keys(input).some((key) => !['email', 'purpose', 'locale', 'challengeToken'].includes(key)) ||
            !email || (!['sign-in', 'link-email'].includes(purpose) && !accountPasswordPurposes.has(purpose)) ||
            typeof locale !== 'string' || locale.length > 32) return early(400, 'account-auth-input');
        const challengeError = await checkAccountChallenge(challengeToken, 'account-email', address);
        if (challengeError) return sendAccountChallengeError(response, challengeError);
        if (accountEmail.accepts && !accountEmail.accepts(email)) return send(response, 202, { expiresIn: accountEmailLifetimeSeconds });
        // Keep the previous proof usable while SMTP is pending. Retire it only
        // once a replacement might have reached the mailbox.
        const challenge = sessions.startEmail({ email, purpose, token,
          clientAddress: mailQuota ? mailAddress(request) : address, mailQuota });
        if (challenge.error?.startsWith('mail-')) return mailLimitResponse(response, challenge);
        if (challenge.error === 'email-code-rate') return early(429, challenge.error, { 'Retry-After': String(challenge.retryAfterSeconds) });
        if (challenge.error) return early(403, challenge.error);
        const cookies = { 'Set-Cookie': setCookie(emailCookie, challenge.token, accountEmailLifetimeSeconds) };
        const delivery = { expiresIn: accountEmailLifetimeSeconds, mailCooldownSeconds: challenge.mailCooldownSeconds };
        try {
          await accountEmail({ to: email, code: challenge.code, locale, purpose,
            challengeId: createHash('sha256').update(challenge.token).digest('hex') });
        } catch (error) {
          if (error?.retryable !== false) {
            // A rejected delivery still consumes its reservation. Do not install
            // a cookie for a code the user cannot possibly retrieve.
            sessions.discardEmailChallenge(challenge.token);
            return early(503, 'email-delivery-unavailable',
              { 'Retry-After': String(challenge.mailCooldownSeconds ?? 60) });
          }
          // The server may have accepted DATA. Keep this code usable without resending.
          delivery.deliveryUnconfirmed = true;
        }
        sessions.discardEmailChallenge(emailToken);
        return send(response, 202, delivery, cookies);
      }

      if (action === 'password-sign-in') {
        const { email: rawAddress, password, challengeToken } = input;
        const email = normalizeInvitationEmail(rawAddress);
        if (Object.keys(input).some((key) => !['email', 'password', 'challengeToken'].includes(key)) ||
            !email || typeof password !== 'string') return early(400, 'account-auth-input');
        if (!validAccountPassword(password)) return early(401, 'password-invalid');
        const challenge = await checkAccountChallenge(challengeToken, 'account-password', address);
        if (challenge) return sendAccountChallengeError(response, challenge);
        const result = await passwordWork(response, address ?? email, async () => {
          const reservation = sessions.reservePasswordAttempt(email, address);
          if (reservation.retryAfterSeconds) return reservation;
          return { ...reservation, verified: await verifyAccountPassword(password, reservation.credential) };
        });
        if (response.destroyed) return;
        if (!result) return passwordBusy();
        const { credential, retryAfterSeconds, verified } = result;
        if (retryAfterSeconds) return early(429, 'password-rate', { 'Retry-After': String(retryAfterSeconds) });
        if (!verified) return early(401, 'password-invalid');
        const previous = sessions.principal(token);
        return await retryWorkingDraftLock(() => {
          if (previous && !sessions.principal(token)) return early(409, 'account-session-changed');
          flushWorkingDraftsBeforeRotation(token);
          const issued = sessions.signInPassword({ email, credential, token, loginToken, emailToken, userAgent: request.headers['user-agent'] });
          return issued ? signInResult(issued) : early(401, 'password-invalid');
        });
      }

      const { code, password, purpose } = input;
      if (typeof code !== 'string' || !/^\d{8}$/u.test(code)) return early(400, 'account-auth-input');
      // Previously issued codes remain redeemable while new deliveries are unavailable.
      const passwordProof = accountPasswordPurposes.has(purpose);
      if (Object.keys(input).some((key) => key !== 'code' && (!passwordProof || !['password', 'purpose'].includes(key)))) {
        return early(400, 'account-auth-input');
      }
      if (passwordProof && !Object.values(newPasswordChecks(password)).every(Boolean)) return early(400, 'password-policy');
      let credential;
      const passwordPreview = passwordProof && sessions.emailVerificationPreview({ token, emailToken, code, purpose });
      if (passwordPreview) {
        const result = await passwordWork(response, address ?? passwordPreview.accountId ?? emailToken, async () => ({
          credential: sessions.emailVerificationPreview({ token, emailToken, code, purpose }) ? await hashAccountPassword(password) : undefined,
        }));
        if (response.destroyed) return;
        if (!result) return passwordBusy();
        credential = result.credential;
      }
      const previous = sessions.principal(token);
      return await retryWorkingDraftLock(() => {
        if (previous && !sessions.principal(token)) return early(409, 'account-session-changed');
        const preview = sessions.emailVerificationPreview({ token, emailToken, code, purpose });
        if (preview) flushWorkingDraftsBeforeRotation(token, preview.accountId);
        const verified = sessions.verifyEmail({ token, loginToken, emailToken, code, purpose, credential, userAgent: request.headers['user-agent'] });
        if (verified.error === 'email-code-invalid') return early(400, verified.error);
        if (verified.error === 'email-code-purpose') return early(409, verified.error);
        if (verified.error) return early(verified.error === 'email-code-unavailable' ? 410 : 409, verified.error,
          { 'Set-Cookie': setCookie(emailCookie, '', 0) });
        return signInResult(verified);
      });
    } finally { release?.(); }
  }

  async function writeProjectCreation(request, response, token, principal, cloudCopy = false) {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
    if (checkpointOwner !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
    const operationId = request.headers['idempotency-key'] ?? '';
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)) return early(400, 'project-create-input');
    const kind = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
    if (kind !== (cloudCopy ? roomSnapshotMediaType : 'application/json')) return early(415, 'review-media-type');
    const limit = cloudCopy ? Math.min(maxRoomUpdateBytes, maxStoredBytes, uploadByteLimit) : maxProjectCreationBytes;
    if (Number(request.headers['content-length']) > limit) return early(413, 'review-payload-too-large');
    const principalKey = browserWritePrincipal(principal);
    const release = await (cloudCopy ? admitUpload(principalKey, response)
      : admitBrowserWrite(principalKey, response));
    if (!release) return response.destroyed ? undefined : early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
    try {
      if (response.destroyed) return;
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, limit, cloudCopy ? { ...uploadDeadlines, reserve: release.resize } : undefined);
      if (payload === uploadBusy) return early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
      if (!payload) return early(413, 'review-payload-too-large');
      let input;
      try {
        input = cloudCopy ? { title: decodeURIComponent(request.headers['x-fellowera-project-title'] ?? '') }
          : JSON.parse(reviewJsonDecoder.decode(payload));
      }
      catch { return early(400, 'project-create-input'); }
      const created = snapshots.createProject({ operationId, checkpointOwner, input, ...(cloudCopy && { source: payload }) }, () => sessions.principal(token));
      return send(response, 201, created);
    } finally { release(); }
  }

  async function writePrivateProjectCreation(request, response, token, action) {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    if (request.headers.authorization !== undefined) return early(404, 'not-found');
    const principal = sessions.principal(token);
    const creation = snapshots.privateProjectCreation;
    if (!principal) return early(401, 'sign-in-required');
    if (!creation.allowsBrowser(principal.accountId)) return early(404, 'not-found');
    const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
    if (checkpointOwner !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
    const operationId = request.headers['idempotency-key'] ?? '';
    if (!/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)) return early(400, 'project-create-input');
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return early(415, 'review-media-type');
    const committing = action === 'commit';
    const limit = Math.min(uploadByteLimit, committing ? maxPrivateCreationCommitBytes : maxPrivateCreationManifestBytes);
    if (Number(request.headers['content-length']) > limit) return early(413, 'review-payload-too-large');
    const release = await admitUpload(browserWritePrincipal(principal), response);
    if (!release) return response.destroyed ? undefined : early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
    try {
      if (response.destroyed) return;
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, limit, { ...(committing && uploadDeadlines), reserve: release.resize });
      if (payload === uploadBusy) return early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
      if (!payload) return early(413, 'review-payload-too-large');
      let input;
      try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
      catch { return early(400, 'private-creation-input'); }
      const fields = committing ? ['stageId', 'texts'] : ['manifest'];
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).length !== fields.length || !fields.every(field => Object.hasOwn(input, field))) {
        return early(400, 'private-creation-input');
      }
      const credential = { kind: 'browser', sessionToken: token, checkpointOwner };
      if (committing) return send(response, 201, creation.commit(credential, { ...input, operationId }));
      return send(response, 200, creation.reserve(credential, { ...input, operationId }, { reportExpired: true }));
    } finally { release(); }
  }

  function serveTransfer(request, response, token, projectId, input) {
    const current = sessions.principal(token);
    if (!current) return send(response, 401, { error: 'sign-in-required' });
    if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, current)) {
      return send(response, 409, { error: 'review-session-changed' });
    }
    const { other, ...result } = snapshots.projectTransfer(current, projectId, input, projectRoomDurablyStored);
    if (result.state === 'accepted') {
      recheckAccess(projectId);
      notifyProjectAccess(projectId);
    }
    if (other) result.displayName = sessions.displayName({ accountId: other });
    return send(response, 200, result);
  }

  async function writeProjectShare(request, response, token, sharing, action = 'share') {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return early(415, 'review-media-type');
    if (Number(request.headers['content-length']) > maxInvitationRequestBytes) return early(413, 'review-payload-too-large');
    if (sharing ? activeProjectShares >= 8 : activeProjectShareRedemptions >= maxSharedLinkPendingBodies) {
      return early(503, 'snapshot-writes-busy', { 'Retry-After': '1' });
    }
    if (sharing) activeProjectShares++;
    else activeProjectShareRedemptions++;
    try {
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, maxInvitationRequestBytes);
      if (!payload) return early(413, 'review-payload-too-large');
      let input;
      try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
      catch {
        return early(400, action === 'leave' ? 'membership-input' : request.method === 'PATCH' ? 'member-role-input' : 'share-input');
      }
      if (action === 'transfer') return await retryWorkingDraftLock(() => serveTransfer(request, response, token, sharing[1], input));
      if (action === 'leave') return await retryWorkingDraftLock(() => {
        const projectId = sharing[1];
        snapshots.leaveProject(projectId, input, () => {
          const current = sessions.principal(token);
          if (!current) throw Object.assign(new Error('sign-in-required'), { code: 'sign-in-required' });
          if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, current)) {
            throw Object.assign(new Error('review-session-changed'), { code: 'review-session-changed' });
          }
          return current;
        }, projectRoomDurablyStored);
        recheckAccess(projectId);
        notifyProjectAccess(projectId);
        return send(response, 204);
      });
      if (sharing) return await retryWorkingDraftLock(async () => {
        const principal = sessions.principal(token);
        if (!principal) return early(401, 'sign-in-required');
        if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
        if (request.method === 'PATCH') {
          const [, projectId, removalId] = sharing;
          const changed = snapshots.changeProjectMemberRole(principal, projectId, removalId, input, () => {
            if (!projectRoomDurablyStored(projectId)) {
              throw Object.assign(new Error('The live project is not safely stored.'), { code: 'working-draft-busy' });
            }
          });
          if (changed) {
            recheckAccess(projectId);
            notifyProjectAccess(projectId);
          }
          return send(response, 204);
        }
        const operation = request.headers['idempotency-key'] ?? '';
        if (!/^[A-Za-z0-9_-]{1,128}$/u.test(operation)) return early(400, 'share-input');
        const link = await snapshots.createProjectShare(principal, sharing[1], operation, input,
          () => !response.destroyed && sessions.principal(token)?.accountId === principal.accountId);
        return send(response, 201, { link });
      });
      const address = network(request, trustCloudflareShareAddress);
      const previous = browserToken(request, projectShareCookie);
      const guest = await retryWorkingDraftLock(() => snapshots.redeemProjectShare(previous, input, address, requireGuestDraft));
      return send(response, 200, { projectId: guest.projectId, expiresAt: guest.expiresAt,
        ...(guest.role === 'commenter' && { role: guest.role, checkpointOwner: checkpointOwnerFor(guest.token, guest) }) }, {
        'Set-Cookie': setCookie(projectShareCookie, guest.token, Math.max(1, Math.ceil((guest.expiresAt - now()) / 1000))),
      });
    } finally {
      if (sharing) activeProjectShares--;
      else activeProjectShareRedemptions--;
    }
  }

  async function serveBrowserCompile(request, response, token, principal, url, projectId, action) {
    const early = (status, error, headers) => send(response, status, { error }, { Connection: 'close', ...headers });
    if (request.headers.origin !== origin) return early(403, 'request-origin');
    const confirmation = request.headers[checkpointOwnerHeader.toLowerCase()];
    if (confirmation !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
    const role = snapshots.projectRole(principal, projectId);
    if (role !== 'owner' && (role !== 'editor' || action === 'approval')) return early(404, 'not-found');
    const scope = { token, confirmation };
    const queue = snapshots.mcpCompileRequests;
    if (request.method === 'GET') {
      if (url.searchParams.size !== 1 || !url.searchParams.has('roomEpoch')) return early(400, 'compile-request-input');
      const roomEpoch = url.searchParams.get('roomEpoch');
      return send(response, 200, queue.readDevice(scope, { projectId, roomEpoch }, hasVerifiedRoomMember));
    }
    if (url.search) return early(400, 'compile-request-input');
    if (request.headers['content-type'] !== 'application/json') return early(415, 'compile-request-media-type');
    if (Number(request.headers['content-length']) > maxCompilationRequestBytes) return early(413, 'compile-request-size');
    if (activeBrowserCompileRequests >= maxActiveBrowserCompileRequests) {
      return early(503, 'compile-request-busy', { 'Retry-After': '1' });
    }
    activeBrowserCompileRequests++;
    try {
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, maxCompilationRequestBytes);
      if (!payload) return early(413, 'compile-request-size');
      let input;
      try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
      catch { return early(400, 'compile-request-input'); }
      if (!input || typeof input !== 'object' || Array.isArray(input) ||
          Object.keys(input).some(name => !browserCompileFields[action].includes(name))) return early(400, 'compile-request-input');
      const spec = { ...input, projectId };
      if (action === 'approval') return send(response, 200, queue.setApproval(scope, spec));
      if (action === 'device') return send(response, 200, queue.setDevice(scope, spec, hasVerifiedRoomMember));
      if (action === 'claim') return send(response, 200, queue.claim(scope, spec, hasVerifiedRoomMember, { includeLease: true }));
      if (action === 'renew') return send(response, 200, queue.renew(scope, spec, hasVerifiedRoomMember));
      return send(response, 200, { compilation: queue.finish(scope, spec, hasVerifiedRoomMember) });
    } finally { activeBrowserCompileRequests--; }
  }

  // An explicit guest request never selects or refreshes the signed-in account.
  function serveGuestCommenter(request, response, url, { review, projectInfo, snapshot }) {
    const session = url.pathname === auth + '/session';
    const query = url.searchParams;
    const projectId = session ? query.get('project') : (review ?? projectInfo ?? snapshot)?.[1];
    if (!projectId || !/^[A-Za-z0-9_-]{1,128}$/u.test(projectId) || request.headers.authorization !== undefined ||
        !commenterReviewEnabled || !commenterInvitationsEnabled) return send(response, 404, { error: 'not-found' });
    const read = request.method === 'GET';
    const after = query.get('after');
    if (review ? url.search && !(read && query.size === 1 && /^\d+$/u.test(after) && Number.isSafeInteger(Number(after))) :
        !read || query.get('guest') !== 'commenter' || (session
          ? query.size !== 3 || query.get('include') !== 'checkpoint-owner' : query.size !== 1)) {
      return send(response, 400, { error: 'review-input' });
    }
    const token = browserToken(request, projectShareCookie);
    const principal = snapshots.projectSharePrincipal(token);
    if (principal?.projectId !== projectId || principal.role !== 'commenter') {
      return session ? send(response, 200, { signedIn: false }) : send(response, 401, { error: 'sign-in-required' });
    }
    const checkpointOwner = checkpointOwnerFor(token, principal);
    const supplied = request.headers[checkpointOwnerHeader.toLowerCase()];
    if ((!session || supplied !== undefined) && supplied !== checkpointOwner) {
      return send(response, 409, { error: 'review-session-changed' });
    }
    if (session) return send(response, 200, { signedIn: true, checkpointOwner, guestCommenterEnabled: true });
    if (projectInfo) return send(response, 200, snapshots.projectInfo(principal, projectId));
    if (snapshot) return readProjectHead(request, response, token, principal, projectId);
    if (read) return send(response, 200, snapshots.readGuestReviewEvents(principal, projectId, Number(after)));
    return writeReview(request, response, token, principal, projectId, 'guest-review');
  }

  async function serve(request, response) {
    const url = new URL(request.url, api);
    if (problemReports && url.origin === api && url.pathname === latexProblemReportPath) {
      return problemReports.serve(request, response, url);
    }
    if (privateAssetAuthority && url.origin === api && url.pathname === privateAssetControlPath) {
      return servePrivateAssetControl(request, response);
    }
    if (retainedRecovery) {
      const { method } = request;
      const { pathname } = url;
      const historical = retainedDownloadsPath.exec(pathname);
      const sessionInclude = url.searchParams.get('include') === 'checkpoint-owner';
      const sessionProject = url.searchParams.get('project');
      const sessionQuery = !url.search || sessionInclude && (url.searchParams.size === 1 ||
        url.searchParams.size === 2 && retainedRecovery.ownerFor(sessionProject));
      const allowed =
        method === 'GET' && [auth + '/login', auth + '/callback'].includes(pathname) ||
        ['GET', 'OPTIONS'].includes(method) && pathname === auth + '/session' && sessionQuery ||
        ['POST', 'OPTIONS'].includes(method) && pathname === auth + '/logout' && !url.search ||
        ['GET', 'OPTIONS'].includes(method) && historical?.[2] &&
          retainedRecovery.snapshotFor(historical[1], historical[2]);
      if (!allowed || url.origin !== api) return send(response, 404, { error: 'not-found' }, { Connection: 'close' });
    }
    const progress = privateAssetAuthority?.trackWrites && url.origin === api && !url.search && privateAssetProgressPath.exec(url.pathname);
    if (progress) return readPrivateUploadProgress(request, response, progress[1], progress[2]);
    if (url.origin === api && url.pathname === latexMcpPath && legacyMcpEndpoint && !url.search) return serveMcp(request, response);
    if (url.origin === api && mcpOAuth) {
      if (url.pathname === latexMcpConnectionPath && !url.search) return serveMcp(request, response, true);
      if (mcpOAuth.match(url.pathname)) {
        refreshSessionOnSuccess(request, response, api);
        return mcpOAuth.serve(request, response, url, requestSession(request));
      }
    }
    const snapshot = projectSnapshotPath.exec(url.pathname);
    const membership = projectMembershipPath.exec(url.pathname);
    const membershipView = membership && url.searchParams.size === 1 && url.searchParams.get('include');
    const roomAdmission = membershipView === 'room-admission';
    const roomAccess = membershipView === 'room-access';
    const signedRoomMembership = roomAdmission || roomAccess;
    const projectInfo = projectInfoPath.exec(url.pathname);
    const privateUpload = privateAssetAuthority && privateAssetUploadsPath.exec(url.pathname);
    const privateAssetUpload = privateUpload && privateAssetProjectEnabled(privateUpload[1]) ? privateUpload : null;
    const replacement = privateAssetAuthority && privateAssetReplacementsPath.exec(url.pathname);
    const privateAssetReplace = replacement && privateAssetProjectEnabled(replacement[1]) ? replacement : null;
    const privateCreation = snapshots.privateProjectCreation && !url.search && privateProjectCreationPath.exec(url.pathname);
    const transfer = !retainedRecovery && projectTransferPath.exec(url.pathname);
    const sharing = projectSharingPath.exec(url.pathname);
    const sharingMember = projectSharingMemberPath.exec(url.pathname);
    const projectApps = mcpOAuth && projectAppsPath.exec(url.pathname);
    const fileVisibility = enableMcpFileVisibility && projectFileVisibilityPath.exec(url.pathname);
    const review = projectReviewPath.exec(url.pathname);
    const guestReview = guestReviewPath.exec(url.pathname);
    const browserCompile = snapshots.mcpCompileRequests && browserCompilePath.exec(url.pathname);
    const projectCompilation = review?.[2] === 'compilation';
    const compilationSuccess = review?.[2] === 'compilation-success';
    if (projectCompilation && !mcpOAuth) return send(response, 404, { error: 'not-found' });
    const hostAccess = legacyMcpEndpoint && projectHostAccessPath.exec(url.pathname);
    const projectConnection = legacyMcpEndpoint && projectConnectionPath.exec(url.pathname);
    const evidence = sharedEvidencePath.exec(url.pathname);
    const sharedFileEvidence = mcpOAuth && sharedFileEvidencePath.exec(url.pathname);
    const excerptEvidence = mcpOAuth && enableMcpFileVisibility && sharedExcerptEvidencePath.exec(url.pathname);
    const worksheetTeamEvidence = excerptEvidence?.[3] === 'worksheet' && excerptEvidence[4] !== 'preview' &&
      request.headers.accept === savedWorksheetTeamEvidenceMediaType;
    const evidenceProposal = mcpOAuth && evidenceProposalPath.exec(url.pathname);
    const taskProposal = projectTaskProposalPath.exec(url.pathname);
    const invitation = projectInvitationsPath.exec(url.pathname);
    const acceptingInvitation = url.pathname === acceptInvitationPath;
    const proposalAction = taskProposal?.[3];
    const checkpoint = projectCheckpointPath.exec(url.pathname);
    const storage = projectStoragePath.exec(url.pathname);
    const versions = retainedDownloadsPath.exec(url.pathname);
    const historical = versions?.[2] ? versions : null;
    const retainedDownloads = (retainedRecovery || privateAssetAuthority || snapshots.canManageProjectQuota) && versions;
    const path = url.pathname;
    const accountDeviceId = accountDevicePath.exec(path)?.[1];
    const workbenchAiConnections = mcpOAuth && !retainedRecovery && path === '/api/latex/ai-connections';
    const accountOnboarding = path === auth + '/session' && url.searchParams.size === 1 && url.searchParams.get('include') === 'latex-onboarding-v1';
    let methods;
    if (path === auth + '/logout' || hostAccess || proposalAction === 'compilation' || browserCompile) methods = ['POST'];
    if (browserCompile?.[2] === 'device') methods = ['GET', 'POST'];
    if (proposalAction === 'evidence') methods = ['GET'];
    if (checkpoint || [auth + '/callback', auth + '/session'].includes(path)) methods = ['GET'];
    if (membership) methods = ['GET', 'POST'];
    if (accountOnboarding || workbenchAiConnections) methods = ['GET', 'POST'];
    if (path === accountProfilePath) methods = ['PATCH'];
    if (path === accountDevicesPath || path === accountClosurePreviewPath) methods = ['GET'];
    if (enableAccountClosure && path === accountClosurePath) methods = ['GET', 'POST'];
    if (enableAccountClosure && path === accountClosureDecisionPath) methods = ['POST'];
    if (path === accountOtherDevicesPath) methods = ['POST'];
    if (accountDeviceId) methods = ['DELETE'];
    if (storage) methods = ['GET', 'PATCH'];
    if (projectInfo) methods = ['GET', 'DELETE'];
    if (privateAssetUpload || privateAssetReplace || privateCreation) methods = ['POST'];
    if (path === auth + '/login') methods = enableInvitationLogin ? ['GET', 'POST'] : ['GET'];
    if (path === linkGooglePath || accountEmail && [emailPath + '/start', emailPath + '/verify'].includes(path)) methods = ['POST'];
    if (emailEnabled && path === passwordSignInPath) methods = ['POST'];
    if (accountEmail && path === emailPath) methods = ['GET'];
    if (path === projectsPath) methods = ['GET', 'POST'];
    if (path === projectQuotaPath && snapshots.readProjectQuota && !url.search) {
      methods = snapshots.canManageProjectQuota ? ['GET', 'POST'] : ['GET'];
    }
    if (path === projectCopyPath) methods = ['POST'];
    if (path === redeemSharePath) methods = ['POST'];
    if (transfer) methods = ['GET', 'POST'];
    if (sharing) methods = sharing[2] ? ['DELETE'] : ['GET', 'POST'];
    if (sharingMember) methods = ['DELETE', 'PATCH'];
    if (fileVisibility || projectApps) methods = ['GET', 'POST'];
    if (snapshot) methods = ['GET', 'PUT'];
    if (guestReview || review || projectConnection || taskProposal && !proposalAction) methods = ['GET', 'POST'];
    if (review?.[2] === 'review-inbox') methods = ['GET'];
    if (evidence) methods = evidence[3] ? ['GET', 'DELETE'] : ['GET', 'POST'];
    if (sharedFileEvidence) methods = sharedFileEvidence[3] ? ['DELETE'] : ['GET', 'POST'];
    if (excerptEvidence) {
      const [, , , format, item] = excerptEvidence;
      if (worksheetTeamEvidence) methods = ['GET'];
      else if (!item) methods = ['GET', 'POST'];
      else if (item === 'preview') methods = ['POST'];
      else if (format === 'pdf') methods = ['GET', 'DELETE'];
      // The browser's preflight carries no Accept profile. Check it on the GET itself.
      else methods = request.method === 'OPTIONS' && request.headers['access-control-request-method'] === 'GET' ? ['GET'] : ['DELETE'];
    }
    if (evidenceProposal) methods = evidenceProposal[3] ? ['GET', 'POST'] : ['GET'];
    if (invitation) methods = invitation[3] ? ['POST'] : ['GET', 'POST'];
    if (acceptingInvitation) methods = ['POST'];
    if (retainedDownloads) methods = historical && !retainedRecovery ? ['GET', 'DELETE', 'PATCH'] : ['GET'];
    else if (historical) methods = ['DELETE'];
    if (url.origin !== api || !methods) return send(response, 404, { error: 'not-found' });
    const invitationLogin = enableInvitationLogin && path === auth + '/login' && ['OPTIONS', 'POST'].includes(request.method);
    const navigation = !invitationLogin && (path === auth + '/login' || path === auth + '/callback');
    if (returnOrigin && !navigation && handleAccountCors(request, response, origin, invitationLogin ? ['POST'] : methods)) return;
    if (!methods.includes(request.method)) return send(response, 405, { error: 'method-not-allowed' }, { Allow: methods.join(', ') });
    if (guestReview || ((projectInfo || snapshot || path === auth + '/session') && url.searchParams.has('guest'))) {
      return serveGuestCommenter(request, response, url, { review: guestReview, projectInfo, snapshot });
    }
    if (path === accountClosurePreviewPath) return serveAccountClosurePreview(request, response, url);
    if (enableAccountClosure && (path === accountClosurePath || path === accountClosureDecisionPath)) {
      if (request.headers.authorization !== undefined) return send(response, 404, { error: 'not-found' });
      const current = requestSession(request);
      if (request.method === 'GET') return readClosureDecision(request, response, current, url);
      if (url.search) return send(response, 400, { error: 'account-closure-input' }, { Connection: 'close' });
      return writeAccountAuth(request, response, current, path === accountClosurePath ? 'closure' : 'closure-decision');
    }
    if (!navigation && path !== auth + '/logout') refreshSessionOnSuccess(request, response);
    if (privateAssetUpload) return reservePrivateAsset(request, response, url, privateAssetUpload[1]);
    if (privateAssetReplace) return applyPrivateAssetReplacement(request, response, url, privateAssetReplace[1]);

    let token = requestSession(request);
    if (path === accountDevicesPath || path === accountOtherDevicesPath || accountDeviceId) {
      return serveAccountDevices(request, response, token, accountDeviceId ?? null, url);
    }
    if (workbenchAiConnections) {
      return mcpOAuth.serveWorkbenchConnections(request, response, url, token, request.headers[checkpointOwnerHeader.toLowerCase()]);
    }
    if (privateCreation) return writePrivateProjectCreation(request, response, token, privateCreation[1]);
    if (accountOnboarding) {
      if (request.method === 'POST') return writeAccountAuth(request, response, token, 'latex-onboarding-v1');
      return send(response, 200, sessions.accountOnboarding(token));
    }
    if (path === accountProfilePath) {
      if (url.search) return send(response, 400, { error: 'account-display-name-input' }, { Connection: 'close' });
      return writeAccountAuth(request, response, token, 'display-name');
    }
    if (path === redeemSharePath) {
      if (url.search) return send(response, 400, { error: 'share-input' }, { Connection: 'close' });
      return writeProjectShare(request, response, token);
    }
    if ([linkGooglePath, emailPath + '/start', emailPath + '/verify', passwordSignInPath].includes(path)) {
      if (url.search) return send(response, 400, { error: 'account-auth-input' }, { Connection: 'close' });
      const action = { [linkGooglePath]: 'google-link', [emailPath + '/start']: 'email-start',
        [emailPath + '/verify']: 'email-verify', [passwordSignInPath]: 'password-sign-in' }[path];
      return writeAccountAuth(request, response, token, action);
    }
    if (path === emailPath) return send(response, 200, {
      challenge: sessions.emailStatus(token, browserToken(request, emailCookie), mailQuota ? mailAddress(request) : authClientAddress(request), mailQuota),
    });
    if (path === auth + '/login') {
      const previousLogin = browserToken(request, loginCookie, accountLoginToken);
      if (invitationLogin) {
        if (url.search) return send(response, 400, { error: 'invite-input' }, { Connection: 'close' });
        return startInvitationLogin(request, response, token, previousLogin);
      }
      const languages = url.searchParams.getAll('lang');
      const [language] = languages;
      const locales = url.searchParams.getAll('locale');
      const [locale] = locales;
      if (languages.length > 1 || (language !== undefined && !workbenchLanguages.has(language))) {
        return send(response, 400, { error: 'unsupported-language' });
      }
      if (locales.length > 1 || (locale !== undefined && (!workbenchLocales.has(locale) || workbenchLocales.get(locale) !== language))) {
        return send(response, 400, { error: 'unsupported-language' });
      }
      const returns = url.searchParams.getAll('return');
      const returnPath = returns.length === 1 ? returns[0] : null;
      if (returns.length && !(mcpOAuth && latexMcpLoginReturn(returnPath)) && !accountReturnPath(returnPath)) {
        return send(response, 400, { error: 'account-return-input' });
      }
      const login = await retryAccountTransactionAdmission(() =>
        sessions.createLogin(language, token, previousLogin, { locale, returnPath, clientAddress: authClientAddress(request) }), response);
      if (response.destroyed) return;
      if (login.retryAfterSeconds) {
        return sendLoginLimit(request, response, { language, locale, retryAfterSeconds: login.retryAfterSeconds, returnPath,
          returnToWorkbench: returnPath ? () => returnToPage(returnPath) : returnToWorkbench });
      }
      const { token: loginToken, state, nonce, codeChallenge } = login;
      const select = url.searchParams.getAll('select');
      return send(response, 303, null, {
        Location: identity.authorizationUrl({ state, nonce, codeChallenge, ...(select.length === 1 && select[0] === 'account' && { selectAccount: true }) }),
        'Set-Cookie': setCookie(loginCookie, loginToken, loginLifetimeSeconds),
      });
    }
    if (path === auth + '/callback') {
      const state = url.searchParams.getAll('state');
      const codes = url.searchParams.getAll('code');
      const errors = url.searchParams.getAll('error');
      const loginToken = browserToken(request, loginCookie, enableInvitationLogin ? accountLoginToken : accountToken);
      const resumeInvitation = isInvitationLoginToken(loginToken);
      const clearLogin = setCookie(loginCookie, '', 0);
      const flow = state.length === 1
        ? await retryAccountTransactionAdmission(() => sessions.claimLogin(loginToken, state[0], token), response) : null;
      if (response.destroyed) return;
      const savedReturn = flow?.returnPath;
      const returnPath = mcpOAuth && latexMcpLoginReturn(savedReturn) ? savedReturn : accountReturnPath(savedReturn);
      const requestedEntry = returnPath?.split('?', 1)[0];
      const inviteEntry = workbenchEntries.has(requestedEntry) ? requestedEntry : workbenchPath;
      const returnToInvitation = (lang, unavailable) => returnToWorkbench(lang, false, true, unavailable, inviteEntry);
      const recovery = { returnToWorkbench: resumeInvitation ? returnToInvitation : returnToWorkbench, resumeInvitation,
        resumeGoogleLink: flow?.linkGoogle === true };
      const denyInvitation = (failure) => sendInviteLoginDenied(request, response, failure.error, flow.language, flow.locale,
        returnToInvitation, failure.preserveLoginCookie ? undefined : clearLogin);
      if (flow?.error === 'sign-in-incomplete') {
        return sendLoginRecovery(request, response, { status: 400, ...recovery, language: flow.language, locale: flow.locale,
          reason: 'incompleteInvite', json: { error: flow.error },
        });
      }
      if (flow?.error) return denyInvitation(flow);
      if (!resumeInvitation && returnPath) {
        recovery.returnPath = returnPath;
        recovery.returnToWorkbench = () => returnToPage(returnPath);
      }
      const returnedCode = codes.length === 1 && Boolean(codes[0]) && !errors.length;
      if (!flow || !returnedCode) {
        const json = { error: 'sign-in-incomplete' };
        if (!flow && (returnedCode || resumeInvitation) && state.length === 1 && accountToken(state[0])) {
          return sendLoginRecovery(request, response, {
            status: 400, ...recovery, reason: 'incomplete', json,
          });
        }
        const abandoned = flow && sessions.discardLogin(loginToken);
        const headers = abandoned ? { 'Set-Cookie': clearLogin } : {};
        const providerError = abandoned && codes.length === 0 && errors.length === 1 ? errors[0] : undefined;
        if (providerError === 'temporarily_unavailable') {
          return sendLoginUnavailable(request, response, { status: 400, language: flow.language, locale: flow.locale, json, headers, ...recovery });
        }
        if (providerError === 'access_denied') {
          const { language, locale } = flow;
          return sendLoginRecovery(request, response, {
            status: 400, language, locale, ...recovery, reason: 'canceled', json, headers,
          });
        }
        return send(response, 400, json, headers);
      }
      const { nonce, codeVerifier, language, locale } = flow;
      // A retired callback returns without changing cookies that a newer sign-in may have set.
      const destination = { Location: recovery.returnToWorkbench(locale ?? language) };
      let verified;
      try { verified = await identity.exchangeCode({ code: codes[0], nonce, codeVerifier }); }
      catch {
        if (!sessions.discardLogin(loginToken)) return send(response, 303, null, destination);
        return sendLoginUnavailable(request, response, {
          status: 502, language, locale, ...recovery,
          json: { error: 'identity-unavailable' }, headers: { 'Set-Cookie': clearLogin },
        });
      }
      let next;
      try {
        next = await retryWorkingDraftLock(() => retryAccountTransactionAdmission(() => {
          if (sessions.claimedLoginIsCurrent(loginToken, state[0], token)) {
            flushWorkingDraftsBeforeRotation(token, flow.linkGoogle ? sessions.principal(token)?.accountId : undefined);
          }
          return sessions.completeLogin(loginToken, verified, { state: state[0], previous: token, userAgent: request.headers['user-agent'],
            existingAccountOnly: Boolean(retainedRecovery) });
        }, response));
      } catch (error) {
        const storageBusy = isAccountDatabaseContention(error);
        if (!storageBusy && error?.code !== 'working-draft-busy') throw error;
        // This flow is already claimed and cannot redeem the provider code again. Recovery starts a fresh flow.
        return sendLoginUnavailable(request, response, {
          status: 503, language, locale, ...recovery,
          json: { error: storageBusy ? 'account-storage-busy' : error.code }, headers: { 'Retry-After': '1' },
        });
      }
      if (response.destroyed) return;
      if (!next) return send(response, 303, null, destination);
      if (next.error?.startsWith('invite-')) return denyInvitation(next);
      if (next.closureToken || next.error?.startsWith('account-closure-')) {
        const review = enableAccountClosure && next.closureToken;
        const destination = new URL(returnToWorkbench(locale ?? language), origin);
        destination.searchParams.set('view', 'account-closure');
        return send(response, 303, null, {
          Location: returnToPage(destination.href, review ? 'account-closure-review' : next.error ?? 'account-closure-pending'),
          'Set-Cookie': review ? closureLoginCookies(request, next) : clearLogin,
        });
      }
      if (next.error) return send(response, 303, null, {
        Location: returnToPage(resumeInvitation ? returnToInvitation(locale ?? language) : returnPath ?? workbenchPath, next.error),
        'Set-Cookie': clearLogin,
      });
      return send(response, 303, null, {
        Location: resumeInvitation ? returnToInvitation(locale ?? language) : returnPath
          ? returnToPage(returnPath, 'signed-in') : returnToWorkbench(locale ?? language, true),
        'Set-Cookie': [...clearClosureProof(request), clearLogin, setCookie(sessionCookie, next, sessionLifetimeSeconds)],
      });
    }
    if (path === auth + '/logout') return retryWorkingDraftLock(() => {
      if (request.headers.origin !== origin) return send(response, 403, { error: 'request-origin' });
      const shareToken = browserToken(request, projectShareCookie);
      const guest = shareToken && !retainedRecovery && snapshots.projectSharePrincipal(shareToken);
      if (guest?.role === 'editor') requireGuestDraft(guest);
      const emailToken = browserToken(request, emailCookie);
      const revoked = sessions.revoke(browserToken(request, sessionCookie), browserToken(request, loginCookie, accountLoginToken),
        emailToken, hashes => requirePendingWorkingDrafts(matchesDevices(hashes), { signingOut: true }));
      const cookies = clearClosureProof(request);
      if (revoked.session) cookies.push(setCookie(sessionCookie, '', 0));
      if (revoked.login) cookies.push(setCookie(loginCookie, '', 0));
      if (emailToken) cookies.push(setCookie(emailCookie, '', 0));
      if (shareToken) {
        if (!retainedRecovery) snapshots.closeProjectShare(shareToken);
        cookies.push(setCookie(projectShareCookie, '', 0));
      }
      return send(response, 204, null, cookies.length ? { 'Set-Cookie': cookies } : {});
    });

    let principal = sessions.principal(token);
    if (path === auth + '/session') {
      const projectId = url.searchParams.get('project');
      if (projectId && /^[A-Za-z0-9_-]{1,128}$/u.test(projectId) && url.searchParams.get('include') === 'checkpoint-owner') {
        if (retainedRecovery) {
          if (!principal || principal.accountId !== retainedRecovery.ownerFor(projectId) ||
              snapshots.projectRole(principal, projectId) !== 'owner') principal = null;
        } else {
          ({ token, principal } = projectSession(request, projectId, { preferVerifiedNamed: true }));
          if (principal && !snapshots.projectRole(principal, projectId)) principal = null;
        }
      }
      const data = { signedIn: Boolean(principal) };
      if (principal && url.searchParams.get('include') === 'checkpoint-owner') {
        data.checkpointOwner = checkpointOwnerFor(token, principal);
      }
      const include = url.searchParams.getAll('include');
      if (!retainedRecovery && principal && !projectId && include.length === 1 && include[0] === 'checkpoint-owner') {
        data.invitationPreviewEnabled = true;
        if (snapshots.privateProjectCreation?.allowsBrowser(principal.accountId)) data.privateProjectCreation = true;
        if (snapshots.hasProjectQuota?.(principal)) data.projectQuotaAvailable = true;
        const draftScope = url.searchParams.getAll('draft-scope');
        if (draftScope.length === 1 && draftScope[0] === '1') data.localDraftOwner = accountLocalDraftOwner(principal);
        const inbox = url.searchParams.getAll('recipient-invitations');
        if (inbox.length === 1 && inbox[0] === '1') data.recipientInvitationsEnabled = true;
      }
      if (include.length === 1 && include[0] === 'account-profile') {
        data.account = principal ? sessions.accountProfile(token) : null;
        data.emailEnabled = emailEnabled;
        if (data.account && !retainedRecovery && url.searchParams.size === 1) {
          data.checkpointOwner = checkpointOwnerFor(token, principal);
        }
      }
      if (emailEnabled && (!include.length || (include.length === 1 && ['checkpoint-owner', 'account-profile'].includes(include[0])))) {
        Object.assign(data, { emailEnabled: true, passwordEnabled: true, turnstileSiteKey: accountTurnstile.siteKey });
      }
      if (principal && workbenchPath === '/latex-pilot/' && request.headers.origin === origin &&
          include.length === 1 && include[0] === 'pilot-code') Object.assign(data, sessions.pilotAccountCode(token));
      return send(response, 200, data);
    }
    if (membership && request.method === 'POST') {
      const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
      if (request.headers.authorization !== undefined) return early(404, 'not-found');
      if (url.search) return early(400, 'membership-input');
      if (!principal) return early(401, 'sign-in-required');
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return early(409, 'review-session-changed');
      }
      return writeProjectShare(request, response, token, membership, 'leave');
    }
    const projectInfoRead = !retainedRecovery && projectInfo && request.method === 'GET' && !url.search;
    const signedProjectInfo = projectInfoRead && request.headers.authorization === undefined;
    if (projectInfoRead && request.headers.accept === accountProjectCatalogAccept) {
      response.appendHeader('Vary', 'Accept');
      if (!signedProjectInfo) return send(response, 404, { error: 'not-found' });
      if (!principal) return send(response, 401, { error: 'sign-in-required' });
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' });
      }
      const row = snapshots.projectInfo(principal, projectInfo[1], { includeLeaveId: true });
      snapshots.catalogTransfers(principal.accountId, [row]);
      return send(response, 200, row);
    }
    const sharedProjectId = snapshot?.[1] ?? (signedRoomMembership ? undefined : membership?.[1]) ?? checkpoint?.[1] ??
      (request.method === 'GET' && !url.searchParams.has('deletePreview') &&
        !url.searchParams.has('exportDraft') ? projectInfo?.[1] : undefined);
    if (sharedProjectId) ({ token, principal } = projectSession(request, sharedProjectId, { preferVerifiedNamed: signedProjectInfo }));
    if (!principal) return send(response, 401, { error: 'sign-in-required' },
      request.method === 'PUT' || request.method === 'PATCH' && (sharingMember || historical) || request.method === 'POST' && (review || projectApps || browserCompile || hostAccess || projectConnection || taskProposal || evidence ||
        sharedFileEvidence || excerptEvidence || fileVisibility || [projectsPath, projectCopyPath, projectQuotaPath].includes(path)) ? { Connection: 'close' } : {});
    // Some legacy project routes accept requests without a checkpoint. Never use the
    // signed account for a request explicitly bound to a guest Commenter lease.
    if (principal.projectId === undefined && (sharedProjectId || storage || versions || path === projectsPath) &&
        presentedGuestCommenterCheckpoint(request)) {
      return send(response, 409, { error: 'review-session-changed' });
    }
    if (transfer) {
      if (url.search || request.headers.authorization !== undefined) {
        return send(response, 404, { error: 'not-found' }, { Connection: 'close' });
      }
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' }, { Connection: 'close' });
      }
      if (request.method === 'POST') return writeProjectShare(request, response, token, transfer, 'transfer');
      if (request.headers.origin !== undefined && request.headers.origin !== origin) return send(response, 403, { error: 'request-origin' });
      return retryWorkingDraftLock(() => serveTransfer(request, response, token, transfer[1]));
    }
    if (path === projectCopyPath) return writeProjectCreation(request, response, token, principal, true);
    if (path === projectQuotaPath) {
      const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
      if (request.method === 'GET') {
        if (request.headers.authorization) return send(response, 404, { error: 'not-found' });
        if (checkpointOwner !== undefined && checkpointOwner !== checkpointOwnerFor(token, principal)) {
          return send(response, 409, { error: 'review-session-changed' });
        }
        const { projects, ...usage } = snapshots.readProjectQuota(principal);
        return send(response, 200, { ...usage, projects: projects.map(({ savedSource, ...project }) => ({ ...project,
          ...(checkpointOwner && savedSource && canReadRetained(principal, project.id) && { retainedDownloads: true }),
        })) });
      }
      const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
      if (request.headers.origin !== origin) return early(403, 'request-origin');
      if (!snapshots.canManageProjectQuota(principal) || request.headers.authorization) return early(404, 'not-found');
      if (checkpointOwner !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
      if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        return early(415, 'review-media-type');
      }
      const quotaActionBytes = 768;
      if (Number(request.headers['content-length']) > quotaActionBytes) return early(413, 'review-payload-too-large');
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, quotaActionBytes);
      if (!payload) return early(413, 'review-payload-too-large');
      let input;
      try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
      catch { return early(400, 'project-quota-input'); }
      const action = projectQuotaActionRequest(input);
      if (!action) return early(400, 'project-quota-input');
      principal = sessions.principal(token);
      if (!principal) return early(401, 'sign-in-required');
      if (checkpointOwner !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
      const { intent, ...change } = action;
      const result = intent === 'preview' ? snapshots.previewProjectQuotaChange(principal, change.action) :
        snapshots.applyProjectQuotaChange(principal, change);
      return send(response, ['preview', 'applied', 'refused'].includes(result.kind) ? 200 : 409, result);
    }
    if (browserCompile) {
      const [, projectId, action] = browserCompile;
      return serveBrowserCompile(request, response, token, principal, url, projectId, action);
    }
    if (path === projectsPath) {
      if (request.method === 'POST') return writeProjectCreation(request, response, token, principal);
      response.appendHeader('Vary', 'Accept');
      const paged = !retainedRecovery && request.headers.accept === accountProjectCatalogAccept;
      const includesInbox = url.searchParams.has('include', 'recipient-invitations');
      const after = paged ? url.searchParams.get('after') : null;
      if (paged) {
        if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
          return send(response, 409, { error: 'review-session-changed' });
        }
        const expectedParameters = after !== null || includesInbox ? 1 : 0;
        if (url.searchParams.size !== expectedParameters || (after !== null && !isAccountProjectCatalogCursor(after))) {
          return send(response, 400, { error: 'project-catalog-input' });
        }
      }
      let recipientInvitations;
      if (includesInbox) {
        if (url.searchParams.size !== 1) return send(response, 400, { error: 'invite-input' });
        const inbox = snapshots.listRecipientInvitations(() => invitationInboxSession(request, token));
        const items = inbox.items.map(({ id, expiresAt, issuerId, ...context }) => ({
          id, expiresAt, ...projectInvitationContext({ ...context, inviterName: sessions.displayName({ accountId: issuerId }) }),
        }));
        recipientInvitations = { version: 1, ...inbox, items };
      }
      const catalog = snapshots.listProjects(principal, { after: after ?? '', includeLeaveId: paged });
      if (paged) snapshots.catalogTransfers(principal.accountId, catalog.projects);
      return send(response, 200, { ...catalog, creationEnabled: true, deletionEnabled: true,
        ...(paged && { nextCursor: catalog.hasMore ? catalog.projects.at(-1).id : null }),
        ...(recipientInvitations && { recipientInvitations }) });
    }
    if (projectInfo) {
      const projectId = projectInfo[1];
      const exportDraft = url.searchParams.has('exportDraft');
      if (exportDraft || request.method === 'DELETE' || url.searchParams.has('deletePreview')) {
        const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
        const preview = request.method === 'GET';
        if (exportDraft && (!preview || request.headers.authorization || principal.projectId !== undefined)) {
          return early(404, 'not-found');
        }
        if ((!preview || request.headers.origin !== undefined) && request.headers.origin !== origin) {
          return early(403, 'request-origin');
        }
        const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
        if (checkpointOwner !== checkpointOwnerFor(token, principal)) return early(409, 'review-session-changed');
        const operationId = request.headers['idempotency-key'] ?? '';
        const revision = request.headers[expectedRevisionHeader] ?? '';
        const deletionToken = request.headers[deletionTokenHeader];
        const exportManifest = url.search === '?exportDraft=manifest';
        const validQuery = exportDraft
          ? (exportManifest || ['?exportDraft=1', '?exportDraft=check'].includes(url.search)) &&
            /^[1-9]\d*$/u.test(revision) && Number.isSafeInteger(Number(revision))
          : preview ? url.search === '?deletePreview=1' : !url.search && /^\d+$/u.test(revision);
        if (!validQuery || request.headers['transfer-encoding'] || ![undefined, '0'].includes(request.headers['content-length'])) {
          return early(400, exportDraft ? 'draft-export-input' : 'project-delete-input');
        }
        // Only an owner can request a write barrier. Flush with the original
        // author's credentials, then verify the exact room before returning
        // the draft, previewing removal or committing. No peer message can run in between.
        if (snapshots.projectRole(principal, projectId) === 'owner' && !projectRoomDurablyStored(projectId)) {
          throw Object.assign(new Error('The live project is not safely stored.'), { code: 'working-draft-busy' });
        }
        if (exportDraft) {
          const exported = snapshots.readWorkingDraftForExport(principal, projectId, Number(revision), { manifest: exportManifest });
          if (exportManifest) return send(response, 200, { ...exported, retainedDownloads: Boolean(canReadRetained(principal, projectId)) });
          const { snapshotId, working } = exported;
          if (!working) return sendProjectSnapshot(response, { revision });
          if (url.search === '?exportDraft=check') {
            return send(response, 200, { projectId, revision: Number(revision), snapshotId, draftDigest: working.digest });
          }
          const exposed = response.getHeader('Access-Control-Expose-Headers');
          if (exposed) response.setHeader('Access-Control-Expose-Headers', `${exposed}, ${snapshotIdHeader}, ${snapshotHashHeader}`);
          response.setHeader(snapshotIdHeader, snapshotId);
          response.setHeader(snapshotHashHeader, working.digest);
          return sendProjectSnapshot(response, { revision, snapshot: {
            format: roomSnapshotFormat, byteLength: working.payload.byteLength, payload: working.payload,
          } });
        }
        if (preview) return send(response, 200, snapshots.previewProjectDeletion(principal, projectId, checkpointOwner));
        snapshots.deleteProject(principal, {
          projectId, operationId, expectedRevision: Number(revision), checkpointOwner, deletionToken,
        });
        recheckAccess(projectId);
        return send(response, 204);
      }
      const verified = request.headers[checkpointOwnerHeader.toLowerCase()] === checkpointOwnerFor(token, principal);
      const info = snapshots.projectInfo(principal, projectId, { includeLeaveId: signedProjectInfo && verified });
      if (snapshots.privateAssets && verified) {
        const head = snapshots.privateAssets.head(principal, accountSessionDigest(token), projectId);
        if (head?.revision === info.revision) Object.assign(info, { privateAssets: true, snapshotId: head.snapshotId });
      }
      if (enableMcpFileVisibility && info.role === 'owner' && !principal.projectId && verified) {
        info.mcpFileVisibility = true;
      }
      return send(response, 200, info);
    }
    if (projectApps) {
      const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
      if (url.search || request.headers.authorization !== undefined) return early(404, 'not-found');
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return early(409, 'review-session-changed');
      }
      if (request.method === 'POST') return writeReview(request, response, token, principal, projectApps[1], 'mcp-connections');
      return send(response, 200, snapshots.listProjectApps(principal, projectApps[1], mcpOAuth.clientName));
    }
    if (fileVisibility) {
      if (url.search) return send(response, 400, { error: 'mcp-file-visibility-input' }, { Connection: 'close' });
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' }, { Connection: 'close' });
      }
      const projectId = fileVisibility[1];
      response.appendHeader('Vary', 'Accept');
      if (request.method === 'POST') return writeReview(request, response, token, principal, projectId, 'mcp-file-visibility');
      return send(response, 200, projectFileVisibilityResponse(request, snapshots.readProjectFileVisibility(principal, projectId)));
    }
    if (sharing || sharingMember) {
      const [, projectId, targetId] = sharing ?? sharingMember;
      const changingRole = request.method === 'PATCH';
      if (url.search) return send(response, 400, { error: changingRole ? 'member-role-input' : 'share-input' },
        changingRole ? { Connection: 'close' } : {});
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' }, changingRole ? { Connection: 'close' } : {});
      }
      if (request.method === 'POST' || changingRole) return writeProjectShare(request, response, token, sharing ?? sharingMember);
      if (request.method === 'DELETE') return retryWorkingDraftLock(() => {
        if (request.headers.origin !== origin) return send(response, 403, { error: 'request-origin' });
        const current = sessions.principal(token);
        if (!current) return send(response, 401, { error: 'sign-in-required' });
        if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, current)) {
          return send(response, 409, { error: 'review-session-changed' });
        }
        if (sharingMember) {
          if (snapshots.canRemoveProjectMember(current, projectId, targetId)) {
            requirePendingWorkingDrafts((_, draftProjectId) => draftProjectId === projectId);
            snapshots.removeProjectMember(current, projectId, targetId);
          }
        } else {
          snapshots.revokeProjectShare(current, projectId, targetId, () => requireGuestDraft({ projectId, linkId: targetId }));
        }
        recheckAccess(projectId);
        return send(response, 204);
      });
      const listing = snapshots.listProjectSharing(principal, projectId);
      return send(response, 200, { links: listing.links, confirmedVersion: listing.confirmedVersion, memberRoleEditingEnabled: true,
        ...(listing.memberCommenterEnabled && { memberCommenterEnabled: true }),
        ...(listing.guestCommenterEnabled && { guestCommenterEnabled: true }),
        members: listing.members.map(({ accountId, ...member }) => ({
          ...member, id: accountProjectMemberId(projectId, accountId), displayName: sessions.displayName({ accountId }),
        })) });
    }
    if (invitation || acceptingInvitation) {
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' }, request.method === 'POST' ? { Connection: 'close' } : {});
      }
      if (request.method === 'POST') return writeInvitation(request, response, token, invitation, acceptingInvitation);
      const emailDeliveryEnabled = Boolean(accountTurnstile && invitationEmail && invitationEmail.workbenchEnabled !== false);
      return send(response, 200, { ...snapshots.listProjectInvitations(principal, invitation[1]), emailDeliveryEnabled,
        ...(emailDeliveryEnabled && { turnstileSiteKey: accountTurnstile.siteKey }) });
    }
    if (membership) {
      const [, projectId] = membership;
      if (signedRoomMembership && request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' });
      }
      const role = snapshots.projectRole(principal, projectId);
      if (!role) return send(response, 404, { error: 'not-found' });
      if (signedRoomMembership) {
        if (role !== 'owner' && role !== 'editor') return send(response, 403, { error: 'edit-access-required' });
        let readOnly;
        try { readOnly = snapshots.quotaRoomAccess?.(projectId) === false; }
        catch { return send(response, 503, { error: 'snapshot-unavailable' }, { 'Retry-After': '1' }); }
        if (roomAccess) return send(response, 200, { version: 1, recoveryReadOnly: readOnly });
        const roomAdmission = readOnly ? 'recovery-read-only' : roomAdmissionStatus(projectId);
        return send(response, 200, { version: 1, roomAdmission });
      }
      const id = accountProjectMemberId(projectId, principal.accountId);
      return send(response, 200, { id, role, displayName: sessions.displayName(principal) });
    }
    if (evidenceProposal) {
      const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
      if (checkpointOwner !== checkpointOwnerFor(token, principal)) return send(response, 409, { error: 'review-session-changed' });
      if (url.search) return send(response, 400, { error: 'cloud-evidence-input' });
      const [, projectId, id, attachmentId] = evidenceProposal;
      const taskId = Number(id);
      if (request.method === 'POST') return writeReview(request, response, token, principal, projectId, 'evidence-proposal', taskId, attachmentId);
      return send(response, 200, snapshots.readCloudEvidenceProposals(principal, projectId, taskId, attachmentId));
    }
    if (sharedFileEvidence) {
      const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
      if (checkpointOwner !== checkpointOwnerFor(token, principal)) return send(response, 409, { error: 'review-session-changed' });
      if (url.search) return send(response, 400, { error: 'cloud-evidence-input' });
      const [, projectId, id, attachmentId] = sharedFileEvidence;
      const taskId = Number(id);
      if (request.method === 'POST') return writeReview(request, response, token, principal, projectId, 'shared-file-evidence', taskId);
      const includeImages = acceptsSavedImageEvidence(request);
      if (request.method === 'DELETE') {
        if (request.headers.origin !== origin) return send(response, 403, { error: 'request-origin' });
        if (includeImages) {
          const { changed, ...receipt } = snapshots.revokeCloudImageEvidence(principal, projectId, taskId, attachmentId);
          if (changed) notifyAiTask(projectId, taskId);
          return send(response, 200, receipt);
        }
        if (snapshots.revokeCloudFileEvidence(principal, projectId, taskId, attachmentId)) notifyAiTask(projectId, taskId);
        return send(response, 204);
      }
      return send(response, 200, snapshots.listCloudFileEvidence(principal, projectId, taskId, includeImages));
    }
    if (excerptEvidence) {
      const [, projectId, id, format, item] = excerptEvidence;
      const excerpt = excerpts[format];
      if (!worksheetTeamEvidence && snapshots.projectRole(principal, projectId) !== 'owner') {
        return send(response, 404, { error: 'not-found' });
      }
      if (request.headers[checkpointOwnerHeader.toLowerCase()] !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' });
      }
      if (url.search) return send(response, 400, { error: 'cloud-evidence-input' });
      const taskId = Number(id);
      if (format === 'worksheet') response.appendHeader('Vary', 'Accept');
      if (worksheetTeamEvidence) return send(response, 200, snapshots.readTeamWorksheetEvidence(principal, projectId, taskId, item));
      if (request.method === 'POST') return writeReview(request, response, token, principal, projectId,
        item === 'preview' ? 'excerpt-preview' : 'excerpt-share', taskId, undefined, excerpt);
      if (request.method === 'DELETE') {
        if (request.headers.origin !== origin) return send(response, 403, { error: 'request-origin' });
        const { changed, ...receipt } = excerpt.revoke(principal, projectId, taskId, item);
        if (changed) notifyAiTask(projectId, taskId);
        return send(response, 200, receipt);
      }
      if (item) return send(response, 200, excerpt.read(principal, projectId, taskId, item));
      return send(response, 200, excerpt.list(principal, projectId, taskId));
    }
    if (evidence) {
      const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
      if (checkpointOwner !== checkpointOwnerFor(token, principal)) return send(response, 409, { error: 'review-session-changed' });
      const [, projectId, id, selected] = evidence;
      const taskId = Number(id);
      if (url.search) {
        const thread = url.searchParams.get('chartThreadId') ?? '';
        const expected = url.searchParams.get('revision') ?? '';
        const threadId = Number(thread);
        const revision = Number(expected);
        if (request.method !== 'GET' || selected !== undefined || url.searchParams.size !== 2 ||
            !/^[1-9]\d*$/u.test(thread) || !/^[1-9]\d*$/u.test(expected) ||
            !Number.isSafeInteger(threadId) || !Number.isSafeInteger(revision)) {
          return send(response, 400, { error: 'cloud-evidence-input' });
        }
        return send(response, 200, snapshots.readCloudTaskChartAnchor(principal, projectId, taskId, { threadId, revision }));
      }
      if (request.method === 'POST') return writeReview(request, response, token, principal, projectId, 'shared-evidence', taskId);
      const evidenceId = selected === undefined ? undefined : Number(selected);
      if (request.method === 'DELETE') {
        if (request.headers.origin !== origin) return send(response, 403, { error: 'request-origin' });
        if (snapshots.revokeCloudTaskEvidence(principal, projectId, taskId, evidenceId)) notifyAiTask(projectId, taskId);
        return send(response, 204);
      }
      return send(response, 200, snapshots.readCloudTaskEvidence(principal, projectId, taskId, evidenceId));
    }
    if (review || hostAccess || taskProposal || projectConnection) {
      const projectId = review?.[1] ?? hostAccess?.[1] ?? projectConnection?.[1] ?? taskProposal[1];
      const checkpointOwner = request.headers[checkpointOwnerHeader.toLowerCase()];
      const projectFocus = review?.[2] === 'focus';
      if ((hostAccess || taskProposal || projectConnection || projectCompilation || compilationSuccess || projectFocus || checkpointOwner !== undefined) &&
          checkpointOwner !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' }, request.method === 'POST' ? { Connection: 'close' } : {});
      }
      if (review?.[2] === 'direct-edits') {
        if (principal.projectId !== undefined || request.headers.authorization !== undefined) return send(response, 404, { error: 'not-found' });
        if (!checkpointOwner) return send(response, 409, { error: 'review-session-changed' });
        if (url.search) return send(response, 400, { error: 'review-input' });
        if (request.method === 'POST') return writeReview(request, response, token, principal, projectId, 'direct-edits');
        return send(response, 200, snapshots.readDirectEdits(principal, projectId));
      }
      if (review?.[2] === 'review' && url.searchParams.has('view', 'ai-activity')) {
        if (request.method !== 'GET' || url.searchParams.size !== 1) {
          return send(response, 400, { error: 'review-input' }, { Connection: 'close' });
        }
        if (!snapshots.mcpCompileRequests || principal.projectId !== undefined) return send(response, 404, { error: 'not-found' });
        return send(response, 200, snapshots.mcpCompileRequests.readActivity({ token, confirmation: checkpointOwner }, { projectId }));
      }
      if (review?.[2] === 'review' && url.searchParams.has('view', 'compile-summary-activity')) {
        if (request.method !== 'GET' || url.searchParams.size !== 1) return send(response, 400, { error: 'review-input' });
        if (!mcpOAuth || principal.projectId !== undefined) return send(response, 404, { error: 'not-found' });
        if (!checkpointOwner) return send(response, 409, { error: 'review-session-changed' });
        return send(response, 200, snapshots.readAutomaticCompilationActivity(principal, projectId));
      }
      const combinedActivity = url.searchParams.has('view', 'mcp-activity');
      if (review?.[2] === 'review' && (combinedActivity || url.searchParams.has('view', 'mcp-read-activity'))) {
        if (request.method !== 'GET' || url.searchParams.size !== 1) {
          return send(response, 400, { error: 'review-input' }, { Connection: 'close' });
        }
        if (!snapshots.mcpReadActivity || principal.projectId !== undefined) return send(response, 404, { error: 'not-found' });
        response.appendHeader('Vary', 'Accept');
        const accept = request.headers.accept?.split(',').map(value => value.trim()) ?? [];
        const version = combinedActivity ? (accept.includes(mcpActivityAdoptionAccept) ? 3 : 2) : 1;
        const feed = snapshots.mcpReadActivity.readActivity({ token, confirmation: checkpointOwner },
          { projectId, version, extendedReadRange: accept.includes(extendedMcpReadActivityAccept) });
        if (combinedActivity && accept.includes(mcpActivityApprovalAccept) && snapshots.mcpOAuthGrants) {
          const memberId = accountProjectMemberId(projectId, principal.accountId);
          const ownIds = [...new Set(feed.activity.filter(entry => entry.actor.id === memberId && entry.connectionReference)
            .map(entry => entry.connectionId))];
          if (ownIds.length) {
            const approvals = snapshots.mcpOAuthGrants.ownedActivityConnections(checkpointOwner, () => ({ ...principal, checkpointOwner }),
              projectId, ownIds, { showExcluded: enableMcpProjectExclusions });
            feed.activity = feed.activity.map(entry => entry.actor.id === memberId && approvals.has(entry.connectionId)
              ? { ...entry, manageApproval: true } : entry);
          }
        }
        return send(response, 200, feed);
      }
      const compilationOperation = projectCompilation && request.method === 'GET' && url.searchParams.size === 1
        ? url.searchParams.get('operationId') : null;
      if (projectCompilation && request.method === 'GET' && url.searchParams.size === 1 &&
          url.searchParams.has('view', 'automatic-settings')) {
        return send(response, 200, { settings: snapshots.readAutomaticCompilationSettings(principal, projectId) });
      }
      if (projectCompilation && url.search && compilationOperation === null) {
        return send(response, 400, { error: 'saved-compilation-input' }, { Connection: 'close' });
      }
      if (compilationSuccess && url.search) return send(response, 400, { error: 'compilation-success-input' }, { Connection: 'close' });
      if (projectFocus && url.search) return send(response, 400, { error: 'focus-input' }, { Connection: 'close' });
      if (projectConnection) {
        if (url.search) return send(response, 400, { error: 'ai-task-input' });
        if (request.method === 'POST') return writeReview(request, response, token, principal, projectId, 'project-host-access');
        return send(response, 200, snapshots.readProjectAiHostAccess(principal, projectId, legacyMcpEndpoint));
      }
      const requestedRound = taskProposal ? url.searchParams.getAll('round') : [];
      const round = requestedRound.length ? Number(requestedRound[0]) : undefined;
      if (requestedRound.length && (requestedRound.length !== 1 || !/^[1-4]$/u.test(requestedRound[0]) ||
          request.method === 'POST' || proposalAction === 'compilation')) {
        return send(response, 400, { error: 'ai-task-input' });
      }
      if (proposalAction === 'evidence') {
        const kind = url.searchParams.get('kind');
        const selectedThread = url.searchParams.get('threadId');
        const threadId = Number(selectedThread);
        if (url.searchParams.size !== 2 + requestedRound.length || !['source', 'citation'].includes(kind) ||
            !/^[1-9]\d*$/u.test(selectedThread) || !Number.isSafeInteger(threadId)) {
          return send(response, 400, { error: 'ai-task-input' });
        }
        return send(response, 200, snapshots.readAiTaskProposalEvidence(principal, projectId, Number(taskProposal[2]), { kind, threadId, round }));
      }
      const resource = proposalAction === 'compilation' ? 'task-compilation' : taskProposal ? 'task-proposal' : review?.[2] ?? 'host-access';
      if (request.method === 'POST') return writeReview(request, response, token, principal, projectId, resource,
        Number(taskProposal?.[2] ?? hostAccess?.[2]));
      if (projectCompilation) return send(response, 200, compilationOperation === null
        ? { compilation: snapshots.readOwnerSavedMcpCompilation(principal, projectId) }
        : { operation: snapshots.readSavedMcpCompilationOperation(principal, projectId, compilationOperation) });
      if (compilationSuccess) {
        const receipt = snapshots.readProjectCompilationSuccess(principal, projectId,
          () => hasVerifiedRoomMember?.(projectId, checkpointOwner) === true);
        return send(response, 200, { version: 1, receipt });
      }
      if (projectFocus) return send(response, 200, { focus: snapshots.readMyFocus(principal, projectId) });
      const profiles = request.headers.accept?.split(',').map((value) => value.trim());
      const includeDiagnostics = profiles?.includes(compileReportDiagnosticsAccept);
      const reviewQueueSupported = profiles?.includes(reviewQueueAccept);
      if (taskProposal) {
        if (url.searchParams.size !== requestedRound.length) return send(response, 400, { error: 'ai-task-input' });
        return send(response, 200, snapshots.readAiTaskProposal(principal, projectId, Number(taskProposal[2]), round, includeDiagnostics));
      }
      if (resource === 'review-inbox') {
        if (url.search) return send(response, 400, { error: 'ai-task-input' });
        if (!checkpointOwner) return send(response, 409, { error: 'review-session-changed' });
        return send(response, 200, snapshots.readAiReviewQueue(principal, projectId));
      }
      if (resource === 'review' && (url.searchParams.has('threadId') || url.searchParams.has('expectedRevision'))) {
        if (!checkpointOwner) return send(response, 409, { error: 'review-session-changed' });
        const thread = url.searchParams.get('threadId') ?? '';
        const expected = url.searchParams.get('expectedRevision') ?? '';
        const threadId = Number(thread);
        const expectedRevision = Number(expected);
        if (url.searchParams.size !== 2 || !/^[1-9]\d*$/u.test(thread) || !/^[1-9]\d*$/u.test(expected) ||
            !Number.isSafeInteger(threadId) || !Number.isSafeInteger(expectedRevision)) {
          return send(response, 400, { error: 'review-input' });
        }
        return send(response, 200, snapshots.readReviewedThreadLocations(principal, projectId, { threadId, expectedRevision }));
      }
      const after = url.searchParams.getAll('after');
      const taskIds = resource === 'ai-tasks' ? url.searchParams.getAll('taskId') : [];
      const reviewFilters = resource === 'ai-tasks' ? url.searchParams.getAll('reviewFilter') : [];
      const reviewFilter = reviewFilters[0];
      if (reviewFilters.length && (reviewFilters.length !== 1 || taskIds.length || !['pending', 'mine'].includes(reviewFilter))) {
        return send(response, 400, { error: 'ai-task-input' });
      }
      if (reviewFilter && !checkpointOwner) return send(response, 409, { error: 'review-session-changed' });
      const taskId = taskIds.length ? Number(taskIds[0]) : undefined;
      if (taskIds.length && (taskIds.length !== 1 || after.length || !/^[1-9]\d*$/u.test(taskIds[0]) || !Number.isSafeInteger(taskId))) {
        return send(response, 400, { error: 'ai-task-input' });
      }
      const cursor = Number(after[0] ?? 0);
      if (after.length > 1 || after.length && (!/^\d+$/u.test(after[0]) || !Number.isSafeInteger(cursor))) {
        return send(response, 400, { error: 'review-input' });
      }
      if (resource === 'ai-tasks') {
        return send(response, 200, snapshots.readAiTasks(principal, projectId, cursor, sessions.displayName(principal), legacyMcpEndpoint,
          { taskId, verifiedCheckpoint: checkpointOwner !== undefined, includeDiagnostics, reviewQueueSupported, reviewFilter,
            standardMcp: Boolean(mcpOAuth) }));
      }
      const commenterProfile = profiles?.includes(commenterReviewAccept) === true;
      const capacityResolutionProfile = profiles?.includes(reviewCapacityResolutionAccept) === true;
      const feed = snapshots.readReviewEvents(principal, projectId, cursor,
        { verifiedCheckpoint: checkpointOwner !== undefined, commenterProfile, capacityResolutionProfile });
      response.appendHeader('Vary', 'Accept');
      if (!commenterProfile && feed.events.some(({ actor }) => actor?.role === 'commenter')) {
        return send(response, 409, { error: 'review-client-update-required' });
      }
      const signedActivity = resource === 'review' && (snapshots.mcpCompileRequests || snapshots.mcpReadActivity) && checkpointOwner !== undefined &&
        principal.projectId === undefined && ['owner', 'editor', 'viewer'].includes(snapshots.projectRole(principal, projectId));
      return send(response, 200, signedActivity ? { ...feed,
        ...(snapshots.mcpCompileRequests && { aiCompileActivity: true }),
        ...(snapshots.mcpReadActivity && { aiReadActivity: true, aiActivity: true }),
      } : feed);
    }
    if (storage || (historical && request.method === 'DELETE')) {
      // Legacy storage clients omit the marker. A signed panel must still belong
      // to this session before reading usage or releasing any saved version.
      const supplied = request.headers[checkpointOwnerHeader.toLowerCase()];
      if (supplied !== undefined && supplied !== checkpointOwnerFor(token, principal)) {
        return send(response, 409, { error: 'review-session-changed' }, request.method === 'PATCH' ? { Connection: 'close' } : {});
      }
    }
    if (storage) {
      const projectId = storage[1];
      if (request.method === 'GET') return sendProjectStorage(request, response, token, principal, projectId,
        snapshots.readProjectStorage(principal, { projectId }));
      const early = (status, error) => send(response, status, { error }, { Connection: 'close' });
      if (request.headers.origin !== origin) return early(403, 'request-origin');
      if (url.search) return early(400, 'storage-retention-input');
      if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        return early(415, 'review-media-type');
      }
      if (snapshots.projectRole(principal, projectId) !== 'owner') return early(404, 'not-found');
      if (Number(request.headers['content-length']) > 384) return early(413, 'review-payload-too-large');
      if (request.headers.expect?.toLowerCase() === '100-continue') response.writeContinue();
      const payload = await readBoundedPayload(request, 384);
      if (!payload) return early(413, 'review-payload-too-large');
      let input;
      try { input = JSON.parse(reviewJsonDecoder.decode(payload)); }
      catch { return early(400, 'storage-retention-input'); }
      principal = sessions.principal(token);
      if (!principal) return early(401, 'sign-in-required');
      return sendProjectStorage(request, response, token, principal, projectId,
        snapshots.setProjectSnapshotRetention(principal, { projectId, input }));
    }
    if (retainedDownloads && request.method === 'GET') {
      return readRetainedDownload(request, response, url, token, principal, versions[1], versions[2]);
    }
    if (retainedDownloads && historical && !retainedRecovery && request.method === 'PATCH') {
      return writeRetainedVersionLabel(request, response, url, token, principal, historical[1], historical[2]);
    }
    if (historical && request.method === 'DELETE') {
      if (request.headers.origin !== origin) return send(response, 403, { error: 'request-origin' });
      const [, projectId, snapshotId] = historical;
      return sendProjectStorage(request, response, token, principal, projectId,
        snapshots.releaseHistoricalSnapshot(principal, { projectId, snapshotId }));
    }
    if (checkpoint) {
      const [, projectId, operationId] = checkpoint;
      const result = snapshots.readRoomCheckpoint(principal, { projectId, operationId });
      if (!result) return send(response, 404, { error: 'not-found' });
      const headers = url.searchParams.get('include') === 'checkpoint-owner'
        ? { [checkpointOwnerHeader]: checkpointOwnerFor(token, principal) } : {};
      return send(response, 200, checkpointResult(operationId, { status: 200, ...result }), headers);
    }
    if (request.method === 'PUT') return writeSnapshot(request, response, token, principal, snapshot[1]);
    return readProjectHead(request, response, token, principal, snapshot[1]);
  }

  function readProjectHead(request, response, token, principal, projectId) {
    const selected = request.headers[expectedRevisionHeader];
    const expectedRevision = selected === undefined ? undefined : Number(selected);
    if (selected !== undefined && (!/^\d+$/u.test(selected) || !Number.isSafeInteger(expectedRevision))) {
      return send(response, 400, { error: 'snapshot-preconditions' });
    }
    if (objectReader) return readSnapshotObject(response, token, principal, projectId, expectedRevision);
    return sendProjectSnapshot(response, snapshots.readHead(principal, { projectId }, { expectedRevision }));
  }

  const activeRequests = enableWriteQuiescence ? new Set() : null;
  let writesPaused = false;
  function handle(request, response) {
    if (writesPaused) return send(response, 503, { error: 'account-maintenance' }, { Connection: 'close' });
    if (request.headers['transfer-encoding'] !== undefined || Number(request.headers['content-length']) > 0) {
      // Early responses may precede a body. Finish writing the response before closing its incomplete request.
      response.once('finish', () => { if (!request.complete) request.socket.end(); });
    }
    // Register an opted-in handler before an injected service can reenter maintenance from inside it.
    const dispatched = activeRequests ? Promise.resolve().then(() => serve(request, response)) : serve(request, response);
    const handled = dispatched.catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(); return; }
      if (error.code === 'account-request-body-timeout') {
        return send(response, 408, { error: 'request-body-timeout' }, { Connection: 'close' });
      }
      const failure = snapshotFailure(error, now);
      send(response, failure.status, { error: failure.error,
        ...(failure.conflictingChangeIds && { currentRevision: failure.currentRevision, conflictingChangeIds: failure.conflictingChangeIds }),
        ...(failure.error === 'review-ai-access-conflict' && { aiAccess: failure.aiAccess, aiAccessEventId: failure.aiAccessEventId }),
      }, {
        ...(failure.currentRevision !== undefined && { [revisionHeader]: String(failure.currentRevision) }),
        ...(failure.retryAfterSeconds !== undefined && { 'Retry-After': String(failure.retryAfterSeconds) }),
      });
    });
    if (activeRequests) {
      activeRequests.add(handled);
      const complete = () => activeRequests.delete(handled);
      void handled.then(complete, complete);
    }
  }
  // The body reader applies route-specific deadlines after parsing the headers.
  const server = createServer({ requestTimeout: Math.max(requestBodyMs, uploadDeadlines.totalMs), headersTimeout: 10_000, keepAliveTimeout: 5_000 }, handle);
  server.maxConnections = 1024;
  server.on('checkContinue', handle);
  const roomMember = (projectId, member) => ({
    id: accountProjectMemberId(projectId, member.accountId), role: member.role, displayName: member.displayName,
  });
  const roomPrincipal = (request, projectId) => projectSession(request, projectId).principal;
  const { close, notifyReview, notifyAiTask, notifyProjectAccess, notifyProjectApps, proposalRoom, replacePrivateAsset, mcpWorkspaceRoom, hasVerifiedRoomMember, notifyCompilationSuccess,
    commitRoomSave, projectRoomDurablyStored, flushPendingWorkingDrafts, disconnectSessions, recheckAccess, roomAdmissionStatus,
    pauseForMaintenance, flushWhileDraining, verifyDrainedRooms } = attachLatexAccountRooms(server, {
    siteOrigin: origin,
    maxMessageBytes: accountRoomFrameBytes,
    workingDraftMs, writerSessionKey, maxRooms, maxClientsPerRoom, idlePause: roomIdlePause, maintenanceQuiescence: enableWriteQuiescence,
    loadRoom: (projectId, { verifySavedHead = false, maxRestoreBytes } = {}) =>
      snapshots.loadRoomState(projectId, { includeHead: true, includeWorkingDraft: true, verifySavedHead, maxRestoreBytes }),
    historyIsCurrent: snapshots.roomHistoryIsCurrent,
    ...(snapshots.quotaRoomAccess && { quotaRoomAccess: snapshots.quotaRoomAccess }),
    workingDraftBatch(writes, turnDeadline) {
      const entries = writes.map(({ request, admitted, ...entry }) => {
        // The same live named-seat lookup as room admission, without falling
        // back to an edit link. SQLite rechecks the role and head in the write.
        const token = requestSession(request);
        const principal = token && readNamedRoomAccess(token, entry.projectId);
        if (request.headers.origin !== origin || !principal || checkpointOwnerFor(token, principal) !== admitted) {
          throw new Error('The working draft batch needs individual access checks.');
        }
        return { ...entry, principal };
      });
      return snapshots.saveWorkingDraftBatch(entries, turnDeadline);
    },
    workingDraft(request, projectId, base, observedDigest, capture, acceptedRoomWriteAt, options) {
      const { token, principal, verifiedNamedRole } = projectSession(request, projectId);
      if (options.expectedAdmission && (!verifiedNamedRole || checkpointOwnerFor(token, principal) !== options.expectedAdmission)) {
        throw Object.assign(new Error('The working draft author no longer has the same signed room access.'), { code: 'access-denied' });
      }
      return snapshots.saveWorkingDraft(principal, projectId, base, observedDigest, capture, acceptedRoomWriteAt, options);
    },
    authorize(request, projectId, roster) {
      if (retainedRecovery || presentedGuestCommenterCheckpoint(request)) return false;
      // Resolve signed-in membership in one live query. An edit link has its own admission path.
      const signed = requestSession(request);
      const lookup = roster ? readNamedRoomPresence : readNamedRoomAccess;
      const member = signed && lookup(signed, projectId);
      if (member) {
        if (roster) roster.set(request, roomMember(projectId, member));
        return { checkpointOwner: checkpointOwnerFor(signed, member) };
      }
      const { token, principal, verifiedNamedRole } = projectSession(request, projectId);
      const role = verifiedNamedRole ?? snapshots.projectRole(principal, projectId);
      return role === 'owner' || role === 'editor' ? { checkpointOwner: checkpointOwnerFor(token, principal) } : false;
    },
    canManageSharing(request, projectId) {
      return snapshots.projectRole(roomPrincipal(request, projectId), projectId) === 'owner';
    },
    presenceMember(request, projectId, roomOwner) {
      const token = requestSession(request);
      const member = readNamedRoomPresence(token, projectId);
      // The verified room checkpoint must belong to the account cookie, including in a browser with an edit link.
      if (!member || checkpointOwnerFor(token, member) !== roomOwner) return null;
      return roomMember(projectId, member);
    },
    ...(snapshots.privateAssets && {
      authoritativePrivateReplacements: true,
      shouldValidateProjectUpdate: privateAssetProjectEnabled,
      validateProjectUpdate(request, projectId, proposed) {
        const { token, principal } = projectSession(request, projectId);
        return snapshots.privateAssets.validateUpdate(principal, accountSessionDigest(token), projectId, latexProjectSnapshot(proposed));
      },
    }),
    checkpoint: {
      describe(request, projectId, confirmedHead, contentHead) {
        const { token, principal } = projectSession(request, projectId);
        const state = snapshots.describeRoomCheckpoint(principal, projectId, confirmedHead, contentHead);
        const attribution = principal.projectId === undefined && state.savedDigest &&
          snapshots.readMcpProjectWriteAttribution(projectId, state.revision);
        return { ...state, ...(attribution && { actor: attribution.actor }), checkpointOwner: checkpointOwnerFor(token, principal),
          ...(snapshots.privateAssets?.head(principal, accountSessionDigest(token), projectId) && { privateAssets: true }),
          ...(canReadRetained(principal, projectId) && { retainedDownloads: true }),
          ...(principal.projectId === undefined && hasVerifiedRoomMember && { compilationSuccess: true }),
          ...(principal.projectId === undefined && mcpOAuth && hasVerifiedRoomMember && { automaticCompilation: true, directEdits: true }),
          ...(principal.projectId === undefined && snapshots.mcpCompileRequests && { browserCompileRequests: true }) };
      },
      save(request, projectId, command, capture, confirmedHead) {
        const principal = roomPrincipal(request, projectId);
        if (!principal) return { status: 401, error: 'sign-in-required' };
        try { return { status: 200, ...snapshots.commitRoomCheckpoint(principal, { projectId, ...command }, capture, confirmedHead) }; }
        catch (error) {
          if (isAccountTransactionAdmissionFailure(error)) return { status: 503, error: 'snapshot-writes-busy', retryAfterSeconds: 1 };
          return snapshotFailure(error, now);
        }
      },
    },
  });
  server.closeRooms = inlinePurgeRehearsal === undefined ? close : () => {
    inlinePurgeAt = undefined;
    close();
  };
  if (activeRequests) server.quiesceAccountWrites = async ({ signal } = {}) => {
    if (!server.listening || !pauseForMaintenance()) return { status: 'held', reason: 'account-writer-unavailable' };
    writesPaused = true;
    // Closing a socket does not settle a handler that is waiting for an identity or provider response.
    if (activeRequests.size && !signal?.aborted) {
      const settled = Promise.allSettled(activeRequests);
      const stop = new AbortController();
      const untilSettled = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
      const flushing = flushWhileDraining(untilSettled);
      let interrupt;
      try {
        if (!signal) await settled;
        else {
          const interrupted = new Promise(resolve => { interrupt = resolve; });
          signal.addEventListener('abort', interrupt, { once: true });
          await Promise.race([settled, interrupted]);
        }
      } finally {
        if (interrupt) signal.removeEventListener('abort', interrupt);
        stop.abort();
        // Stop any pending busy retry before cold-reading every room again.
        await flushing;
      }
    }
    if (signal?.aborted) {
      inlinePurgeAt = undefined;
      return { status: 'held', reason: 'account-drain-interrupted', pendingRequests: activeRequests.size };
    }
    if (snapshots.settleQuotaPhaseWrites?.() === false) {
      inlinePurgeAt = undefined;
      return { status: 'held', reason: 'account-phase-writes-pending' };
    }
    const result = await verifyDrainedRooms({ signal });
    if (result.status === 'quiescent' && snapshots.settleQuotaPhaseWrites?.() === false) {
      inlinePurgeAt = undefined;
      return { status: 'held', reason: 'account-phase-writes-pending' };
    }
    if (inlinePurgeRehearsal !== undefined) {
      if (result.status === 'quiescent') inlinePurgeAt ??= Date.now();
      else inlinePurgeAt = undefined;
    }
    return result;
  };
  if (snapshots.purgeInlineDueProject) server.purgeInlineDueProject = snapshots.purgeInlineDueProject;
  const sweepCompileQueue = snapshots.mcpCompileRequests && setInterval(() => {
    if (writesPaused) return;
    try { snapshots.mcpCompileRequests.sweepExpired(); }
    catch { console.warn('FellowEra could not clear expired compile requests.'); }
  }, 5 * 60_000).unref();
  server.once('close', () => {
    clearInterval(sweepCompileQueue);
    mailQuota?.close();
    problemReports?.close();
    trustedPdf?.close();
    sessions.close();
    snapshots.close();
  });
  return server;
}

function environmentLimit(name, fallback) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const limit = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(limit)) throw new TypeError(name + ' must be a non-negative safe integer.');
  return limit;
}

function positiveEnvironmentLimit(name, fallback) {
  const value = environmentLimit(name, fallback);
  if (value === 0) throw new TypeError(name + ' must be a positive safe integer.');
  return value;
}

function standaloneSnapshotLimits() {
  return {
    // Both daily counts are optional. Explicit zero pauses new snapshots.
    maxAutoSaves: environmentLimit('STRATA_LATEX_ACCOUNT_OWNER_DAILY_SAVES'),
    maxStoredBytes: environmentLimit('STRATA_LATEX_ACCOUNT_OWNER_STORED_BYTES', defaultSnapshotBytes),
    maxProjectsPerOwner: environmentLimit('STRATA_LATEX_ACCOUNT_OWNER_PROJECTS', maxSelfCreatedProjects),
    maxProjectsPerService: environmentLimit('STRATA_LATEX_ACCOUNT_TOTAL_PROJECTS', maxTotalSelfCreatedProjects) || null,
    maxTotalAutoSaves: environmentLimit('STRATA_LATEX_ACCOUNT_TOTAL_DAILY_SAVES'),
    maxTotalStoredBytes: environmentLimit('STRATA_LATEX_ACCOUNT_TOTAL_STORED_BYTES', 500_000_000),
    maxWorkingDraftBytes: environmentLimit('STRATA_LATEX_ACCOUNT_WORKING_DRAFT_BYTES', defaultSnapshotBytes),
    maxTotalWorkingDraftBytes: environmentLimit('STRATA_LATEX_ACCOUNT_TOTAL_WORKING_DRAFT_BYTES', defaultServiceWorkingDraftBytes),
  };
}

function standaloneAdmissionLimits() {
  const maxLinkSessions = positiveEnvironmentLimit('FELLOWERA_LATEX_SHARE_SESSIONS_PER_LINK', defaultShareLinkSessions);
  const maxServiceSessions = positiveEnvironmentLimit('FELLOWERA_LATEX_SHARE_SESSIONS_TOTAL', defaultShareServiceSessions);
  if (maxServiceSessions < maxLinkSessions) throw new TypeError('Total share sessions must allow at least the per-link capacity.');
  const shareAddress = process.env.FELLOWERA_LATEX_SHARE_TRUST_CLOUDFLARE_IP ?? '0';
  if (shareAddress !== '0' && shareAddress !== '1') throw new TypeError('FELLOWERA_LATEX_SHARE_TRUST_CLOUDFLARE_IP must be 0 or 1.');
  const trustAuth = process.env.FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP ?? '0';
  if (trustAuth !== '0' && trustAuth !== '1') throw new TypeError('FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP must be 0 or 1.');
  const key = 'STRATA_LATEX_ACCOUNT_';
  const config = defaultAccountRequestAdmission;
  const sharedWait = environmentLimit(key + 'ADMISSION_WAIT_MS');
  const authVariables = {
    loginPerIp: 'LOGIN_STARTS_PER_IP',
    loginPerAccount: 'LOGIN_STARTS_PER_ACCOUNT',
    oauth: 'OAUTH_STARTS_PER_MINUTE',
    oauthPerIp: 'OAUTH_STARTS_PER_IP',
    oauthPerAccount: 'OAUTH_STARTS_PER_ACCOUNT',
    password: 'PASSWORD_ATTEMPTS_PER_MINUTE',
    passwordPerEmail: 'PASSWORD_ATTEMPTS_PER_ADDRESS',
    passwordPerIp: 'PASSWORD_ATTEMPTS_PER_IP',
    emailCooldownSeconds: 'EMAIL_COOLDOWN_SECONDS',
    emailPerAddress: 'EMAIL_CODES_PER_ADDRESS',
    emailPerTenMinutes: 'EMAIL_CODES_PER_TEN_MINUTES',
    emailPerDay: 'EMAIL_CODES_PER_DAY',
    emailPerIpPerTenMinutes: 'EMAIL_CODES_PER_IP_PER_TEN_MINUTES',
    emailPerIpPerDay: 'EMAIL_CODES_PER_IP_PER_DAY',
    requests: 'CONCURRENT_AUTH_REQUESTS',
    requestsPerIp: 'CONCURRENT_AUTH_REQUESTS_PER_IP',
    passwordWorkers: 'PASSWORD_WORKERS',
    passwordQueueMs: 'PASSWORD_QUEUE_MS',
  };
  const authRates = accountAuthRatePolicy(Object.fromEntries(Object.entries(authVariables).map(([name, suffix]) => [
    name, (name === 'passwordQueueMs' ? environmentLimit : positiveEnvironmentLimit)(key + suffix, defaultAccountAuthRates[name]),
  ])));
  return {
    projectSharePolicy: { maxLinkSessions, maxServiceSessions },
    trustCloudflareShareAddress: shareAddress === '1',
    trustCloudflareAuthAddress: trustAuth === '1',
    authRates,
    requestAdmission: accountRequestAdmissionPolicy({
      perPrincipal: positiveEnvironmentLimit(key + 'CONCURRENT_PER_PRINCIPAL', config.perPrincipal),
      uploads: positiveEnvironmentLimit(key + 'CONCURRENT_UPLOADS', config.uploads),
      uploadBytes: positiveEnvironmentLimit(key + 'IN_FLIGHT_UPLOAD_BYTES', config.uploadBytes),
      browserWrites: positiveEnvironmentLimit(key + 'CONCURRENT_BROWSER_WRITES', config.browserWrites),
      mcpReads: positiveEnvironmentLimit(key + 'CONCURRENT_MCP_READS', config.mcpReads),
      mcpReadsPerPrincipal: positiveEnvironmentLimit(key + 'CONCURRENT_MCP_READS_PER_PRINCIPAL', config.mcpReadsPerPrincipal),
      mcpWrites: positiveEnvironmentLimit(key + 'CONCURRENT_MCP_WRITES', config.mcpWrites),
      mcpWaits: positiveEnvironmentLimit(key + 'CONCURRENT_MCP_WAITS', config.mcpWaits),
      waitMs: sharedWait ?? config.waitMs,
      mcpReadWaitMs: environmentLimit(key + 'MCP_READ_WAIT_MS', sharedWait ?? config.mcpReadWaitMs),
    }),
    maxLoginStartsPerMinute: positiveEnvironmentLimit('STRATA_LATEX_ACCOUNT_LOGIN_STARTS_PER_MINUTE', defaultAccountLoginStarts),
    maxRooms: positiveEnvironmentLimit('STRATA_LATEX_ACCOUNT_MAX_ROOMS'),
    maxClientsPerRoom: positiveEnvironmentLimit('STRATA_LATEX_ACCOUNT_ROOM_CLIENTS', defaultAccountRoomClients),
    uploadBodyTimeouts: uploadBodyDeadlines({
      idleMs: positiveEnvironmentLimit('STRATA_LATEX_ACCOUNT_UPLOAD_IDLE_MS', accountUploadIdleMs),
      totalMs: positiveEnvironmentLimit('STRATA_LATEX_ACCOUNT_UPLOAD_TOTAL_MS', accountUploadTotalMs),
    }),
  };
}

function reportStandaloneLimits(snapshot, admission, source) {
  console.log(JSON.stringify({
    event: 'latex-account-limits', source,
    snapshots: {
      ownerDailySaves: snapshot.maxAutoSaves ?? null,
      serviceDailySaves: snapshot.maxTotalAutoSaves ?? null,
      legacyOwnerRetainedBytes: snapshot.maxStoredBytes,
      serviceRetainedBytes: snapshot.maxTotalStoredBytes,
      ownerWorkingDraftBytes: snapshot.maxWorkingDraftBytes,
      serviceWorkingDraftBytes: snapshot.maxTotalWorkingDraftBytes,
    },
    rooms: { residents: admission.maxRooms ?? 'adaptive', connectionsPerRoom: admission.maxClientsPerRoom,
      frameBytes: accountRoomFrameBytes, fullUpdateBytes: maxRoomUpdateBytes },
    selfCreatedProjects: { owner: snapshot.maxProjectsPerOwner, service: snapshot.maxProjectsPerService },
    requestAdmission: admission.requestAdmission,
    uploadBodyTimeouts: admission.uploadBodyTimeouts,
    googleLoginStartsPerMinute: admission.maxLoginStartsPerMinute,
    directShare: {
      ...admission.projectSharePolicy,
      pendingBodies: maxSharedLinkPendingBodies,
      passwordFailuresPerAddressAndLink: sharePasswordFailures,
      passwordWindowSeconds: sharePasswordWindowMs / 1000,
      trustCloudflareShareAddress: admission.trustCloudflareShareAddress,
    },
    emailCodeRequests: {
      cooldownSeconds: admission.authRates.emailCooldownSeconds,
      perAddressPerHour: admission.authRates.emailPerAddress,
      servicePerTenMinutes: admission.authRates.emailPerTenMinutes,
      servicePerDay: admission.authRates.emailPerDay,
    },
    authentication: { ...admission.authRates, trustCloudflareAuthAddress: admission.trustCloudflareAuthAddress },
  }));
}

function environmentIds(value, name, maxCount = Infinity, kind = 'project', valid = id => /^[A-Za-z0-9_-]{1,128}$/u.test(id)) {
  let ids;
  try { ids = JSON.parse(value); }
  catch { ids = null; }
  if (!Array.isArray(ids) || !ids.length || ids.length > maxCount ||
      ids.some(id => typeof id !== 'string' || !valid(id)) ||
      new Set(ids).size !== ids.length) {
    throw new TypeError(name + ' must be a nonempty JSON array of distinct ' + kind + ' IDs.');
  }
  return ids;
}

export function latexAccountRoomIdlePolicy(value, pressureSource, onPressureState) {
  if (pressureSource !== undefined && (pressureSource !== 'cgroup-v2' || value === undefined)) {
    throw new TypeError('FELLOWERA_LATEX_ROOM_IDLE_PRESSURE requires cgroup-v2 and explicit idle pilot projects.');
  }
  if (value === undefined) return undefined;
  const enabled = new Set(environmentIds(value, 'FELLOWERA_LATEX_ROOM_IDLE_PROJECTS'));
  return { projectEnabled: projectId => enabled.has(projectId), idleAfterMs: createAccountRoomIdleDelay(),
    ...(pressureSource && { underPressure: createAccountRoomMemoryPressure({ onState: onPressureState }) }) };
}

function privateAssetKeyFile(path, setting) {
  let file;
  try {
    file = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    if (fstatSync(file).isFile()) {
      const key = Buffer.alloc(33);
      if (readSync(file, key, 0, key.length, 0) === 32) return key.subarray(0, 32);
    }
  } catch { /* Use a configuration error without including the path or key. */ }
  finally { if (file !== undefined) closeSync(file); }
  throw new TypeError(setting + ' must point to a regular file containing exactly 32 raw key bytes.');
}

function privateAssetStartupPolicy({
  FELLOWERA_LATEX_PRIVATE_ASSETS_PROJECTS: selection,
  FELLOWERA_LATEX_PRIVATE_ASSETS_CONTROL_KEY_FILE: controlFile,
  FELLOWERA_LATEX_PRIVATE_ASSETS_INTENT_KEY_FILE: intentFile,
}) {
  if (selection === undefined && controlFile === undefined && intentFile === undefined) return undefined;
  const projectIds = environmentIds(selection, 'FELLOWERA_LATEX_PRIVATE_ASSETS_PROJECTS', 128);
  return {
    projectIds, trackWrites: true,
    controlKey: privateAssetKeyFile(controlFile, 'FELLOWERA_LATEX_PRIVATE_ASSETS_CONTROL_KEY_FILE'),
    intentKey: privateAssetKeyFile(intentFile, 'FELLOWERA_LATEX_PRIVATE_ASSETS_INTENT_KEY_FILE'),
  };
}

function privateCreationStartupPolicy(privateAssets, { enableMcp, mcpOAuthClients, mcpOAuthCimd }) {
  const accounts = 'FELLOWERA_LATEX_PRIVATE_CREATION_ACCOUNTS';
  const ownerLimit = 'FELLOWERA_LATEX_PRIVATE_CREATION_MAX_PENDING_OWNER_BYTES';
  const serviceLimit = 'FELLOWERA_LATEX_PRIVATE_CREATION_MAX_PENDING_SERVICE_BYTES';
  const clients = 'FELLOWERA_LATEX_PRIVATE_CREATION_MCP_CLIENT_IDS';
  const configuredClients = process.env[clients];
  if ([accounts, ownerLimit, serviceLimit, clients].every(name => process.env[name] === undefined)) return undefined;
  if (!privateAssets) throw new TypeError('Private project creation requires the private attachment project selection and both key files.');
  const accountIds = environmentIds(process.env[accounts], accounts, 128, 'account');
  const maxPendingOwnerBytes = environmentLimit(ownerLimit);
  const maxPendingServiceBytes = environmentLimit(serviceLimit);
  if (!maxPendingOwnerBytes) throw new TypeError(ownerLimit + ' must be a positive safe integer.');
  if (!maxPendingServiceBytes || maxPendingServiceBytes < maxPendingOwnerBytes) {
    throw new TypeError(serviceLimit + ' must be a positive safe integer at least as large as ' + ownerLimit + '.');
  }
  const policy = { accountIds, maxPendingOwnerBytes, maxPendingServiceBytes };
  if (configuredClients === undefined) return policy;
  const registered = enableMcp && latexMcpRegisteredClients(mcpOAuthClients, mcpOAuthCimd);
  if (!registered) throw new TypeError(clients + ' requires standard MCP OAuth.');
  const nativeClientIds = environmentIds(configuredClients, clients, 128, 'registered or CIMD OAuth client',
    id => registered.has(id) ? /^[!-~]{1,512}$/u.test(id) : mcpOAuthCimd && validLatexMcpMetadataClientId(id));
  return { ...policy, nativeClientIds };
}

function quotaStartupPolicy({
  FELLOWERA_LATEX_QUOTA_PILOT_ACCOUNTS: selection,
  FELLOWERA_LATEX_QUOTA_PILOT_ENFORCE: enforcement,
  FELLOWERA_LATEX_QUOTA_PILOT_RECOVERY_DAYS: days,
}) {
  if (selection === undefined && enforcement === undefined && days === undefined) return undefined;
  const accountIds = environmentIds(selection, 'FELLOWERA_LATEX_QUOTA_PILOT_ACCOUNTS', 128, 'account');
  if (enforcement !== undefined && enforcement !== '0' && enforcement !== '1') {
    throw new TypeError('FELLOWERA_LATEX_QUOTA_PILOT_ENFORCE must be 0 or 1.');
  }
  const enforce = enforcement === '1';
  if (days === undefined) return { accountIds, enforce };
  if (!enforce || !/^\d+$/u.test(days)) {
    throw new TypeError('FELLOWERA_LATEX_QUOTA_PILOT_RECOVERY_DAYS requires enforced quota and a whole number of days.');
  }
  const recoveryDays = Number(days);
  const now = Date.now();
  try { projectQuotaPhase({ temporaryCycle: { temporarySince: now, recoveryDays } }, now); }
  catch { throw new RangeError('FELLOWERA_LATEX_QUOTA_PILOT_RECOVERY_DAYS must allow a valid future recovery deadline.'); }
  return { accountIds, enforce, recoveryDays };
}

function checkQuotaStartupContinuity(databasePath, policy, starter) {
  if (!databasePath || databasePath === ':memory:') return;
  try { statSync(databasePath); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
    if (starter && table.get('latex_private_stage_balance_scope') &&
        db.prepare('SELECT 1 FROM latex_private_stage_balance_scope WHERE singleton = 1').get()) {
      throw new Error('Starter commands require the verified account service for an enrolled private retirement ledger.');
    }
    if (!table.get('latex_project_lifecycle_owners')) return;
    // Falling back to legacy limits would also drop the room write fence and review retention.
    const enforcedOwners = new Set(policy?.enforce ? policy.accountIds : []);
    for (const { owner_id } of db.prepare('SELECT owner_id FROM latex_project_lifecycle_owners').iterate()) {
      if (!enforcedOwners.has(owner_id)) {
        throw new Error('The account database has project lifecycle state outside the enforced quota pilot.');
      }
    }
  } finally { db.close(); }
}

async function runAccountCommand(args) {
  if (args[0] === '--report-limits') {
    if (args.length !== 1) throw new TypeError('Run --report-limits without arguments.');
    reportStandaloneLimits(standaloneSnapshotLimits(), standaloneAdmissionLimits(), 'launch-environment');
    return;
  }
  const databasePath = process.env.STRATA_LATEX_ACCOUNT_DB;
  if (args[0] === 'resolve-pilot-account') {
    try {
      if (args.length !== 1) throw new TypeError('Pass the pilot account code through standard input.');
      const code = readFileSync(0, 'utf8').trim();
      console.log(JSON.stringify(resolveLatexPilotAccount(databasePath, code)));
    } catch (error) {
      console.error(JSON.stringify({ error: error.code ?? 'invalid-pilot-code', message: error.message }));
      process.exitCode = 1;
    }
    return;
  }
  const commands = new Set(['initialize-project', 'provision-project', 'migrate-commenter-role-schema']);
  if (args.length && !commands.has(args[0])) throw new TypeError('Unknown account service command.');
  if (args[0] === 'migrate-commenter-role-schema' && args.length !== 1) {
    throw new TypeError('Run migrate-commenter-role-schema without arguments.');
  }
  const mode = process.env.FELLOWERA_LATEX_ACCOUNT_WRITER_LEASE ?? '0';
  if (mode !== '0' && mode !== '1') throw new TypeError('FELLOWERA_LATEX_ACCOUNT_WRITER_LEASE must be 0 or 1.');
  if (mode === '1') {
    if (args.length && (!databasePath || !statSync(databasePath, { throwIfNoEntry: false })?.isFile())) {
      throw new TypeError('Use an existing account database in STRATA_LATEX_ACCOUNT_DB.');
    }
    return runWithLatexAccountWriter(databasePath, (path, writerLease) => runAccountWriterCommand(args, path, writerLease));
  }
  return runAccountWriterCommand(args, databasePath);
}

async function runAccountWriterCommand(args, databasePath, writerLease) {
  if (args[0] === 'migrate-commenter-role-schema') {
    const { migrateLatexCommenterRoleSchema } = await import('./latex-account-commenter-schema.mjs');
    const status = migrateLatexCommenterRoleSchema(databasePath, { writerLease });
    console.log(JSON.stringify({ migration: args[0], status }));
    return;
  }
  requireLatexAccountWriter(databasePath, writerLease);
  const initialize = args[0] === 'initialize-project';
  const provision = args[0] === 'provision-project';
  const quotaUsagePilot = quotaStartupPolicy(process.env);
  const retirementCredit = readPrivateRetirementCreditProfile(process.env);
  if ((initialize || provision) && retirementCredit) {
    throw new Error('Use the verified account service for projects on an enrolled private retirement ledger.');
  }
  if (!retirementCredit) checkQuotaStartupContinuity(databasePath, quotaUsagePilot, initialize || provision);
  const snapshotPolicy = {
    ...standaloneSnapshotLimits(),
    quotaUsagePilot, writerLease,
  };
  if (initialize || provision) {
    const { initializeLatexAccountProject, provisionLatexAccountProject } = await import('./latex-account-initialize.mjs');
    try {
      const operation = initialize ? initializeLatexAccountProject : provisionLatexAccountProject;
      const receipt = await operation(databasePath, snapshotPolicy, args.slice(1));
      console.log(JSON.stringify(receipt));
    } catch (error) {
      if (writerLease) throw error;
      console.error(JSON.stringify({ error: error.code ?? (initialize ? 'invalid-initialization' : 'invalid-provisioning'), message: error.message,
        currentRevision: error.currentRevision }));
      process.exitCode = 1;
    }
    return;
  }
  const roomIdlePause = latexAccountRoomIdlePolicy(process.env.FELLOWERA_LATEX_ROOM_IDLE_PROJECTS, process.env.FELLOWERA_LATEX_ROOM_IDLE_PRESSURE,
    state => console.warn(JSON.stringify({ event: 'latex-room-memory-pressure', state })));
  const privateAssets = privateAssetStartupPolicy(process.env);
  const configuredMcpClients = process.env.FELLOWERA_LATEX_MCP_OAUTH_CLIENTS;
  const mcpOAuthCimd = process.env.FELLOWERA_LATEX_MCP_OAUTH_CIMD ?? '0';
  if (mcpOAuthCimd !== '0' && mcpOAuthCimd !== '1') throw new TypeError('FELLOWERA_LATEX_MCP_OAUTH_CIMD must be 0 or 1.');
  const mcpCompileRequests = process.env.FELLOWERA_LATEX_MCP_COMPILE_REQUESTS ?? '0';
  if (mcpCompileRequests !== '0' && mcpCompileRequests !== '1') {
    throw new TypeError('FELLOWERA_LATEX_MCP_COMPILE_REQUESTS must be 0 or 1.');
  }
  const mcpOptions = {
    enableMcpCompileRequests: mcpCompileRequests === '1',
    enableMcp: process.env.STRATA_LATEX_MCP_PREVIEW === '1',
    enableLegacyMcp: false,
    mcpOAuthClients: configuredMcpClients === undefined ? undefined : JSON.parse(configuredMcpClients),
    mcpOAuthCimd: mcpOAuthCimd === '1',
  };
  const privateCreationPilot = privateCreationStartupPolicy(privateAssets, mcpOptions);
  if (retirementCredit) {
    const verified = authorizePrivateRetirementCredit(databasePath, retirementCredit, quotaUsagePilot, privateAssets, privateCreationPilot);
    checkQuotaStartupContinuity(databasePath, quotaUsagePilot, false);
    snapshotPolicy.quotaUsagePilot = { ...quotaUsagePilot, ...verified };
  }
  const { createLatexGoogleIdentity } = await import('./latex-google-identity.mjs');
  const siteOrigin = accountHttpsOrigin(process.env.STRATA_LATEX_ACCOUNT_ORIGIN);
  const apiOrigin = accountHttpsOrigin(process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN ?? siteOrigin);
  const port = Number(process.env.STRATA_LATEX_ACCOUNT_PORT ?? 4191);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('Choose a valid account service port.');
  const invitationLogin = process.env.STRATA_LATEX_ACCOUNT_INVITATION_LOGIN ?? '0';
  if (invitationLogin !== '0' && invitationLogin !== '1') throw new TypeError('STRATA_LATEX_ACCOUNT_INVITATION_LOGIN must be 0 or 1.');
  const publicAccount = process.env.FELLOWERA_PUBLIC_ACCOUNT ?? '0';
  if (publicAccount !== '0' && publicAccount !== '1') throw new TypeError('FELLOWERA_PUBLIC_ACCOUNT must be 0 or 1.');
  const commenterRole = process.env.FELLOWERA_LATEX_COMMENTER_ROLE ?? '0';
  if (commenterRole !== '0' && commenterRole !== '1') throw new TypeError('FELLOWERA_LATEX_COMMENTER_ROLE must be 0 or 1.');
  const identity = createLatexGoogleIdentity({
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    redirectUri: apiOrigin + auth + '/callback',
  });
  const ledger = process.env.STRATA_LATEX_INVITE_POSTFIX_LEDGER_DIR;
  const testRecipient = process.env.STRATA_LATEX_INVITE_POSTFIX_TEST_RECIPIENT;
  const invitationMode = process.env.FELLOWERA_INVITATION_EMAIL_MODE;
  if (invitationMode !== undefined && invitationMode !== 'production') throw new TypeError('Choose a supported invitation mail mode.');
  const productionInvitations = invitationMode === 'production';
  if (productionInvitations && (!ledger || testRecipient !== undefined)) {
    throw new TypeError('Configure a Postfix ledger for production invitation delivery.');
  }
  if (!productionInvitations && Boolean(ledger) !== Boolean(testRecipient)) {
    throw new TypeError('Configure both local invitation mail test settings together.');
  }
  const emailMode = process.env.FELLOWERA_ACCOUNT_EMAIL_MODE ?? 'off';
  if (!['off', 'test', 'production'].includes(emailMode)) throw new TypeError('Choose an account email mode.');
  const smtp = directMailFromEnv(process.env);
  const mailLimits = mailLimitsFromEnv(process.env);
  const accountEmail = emailMode === 'off' ? undefined : createLatexPostfixAccountEmail({
    smtp: emailMode === 'production' ? smtp : undefined,
    production: emailMode === 'production', testRecipient: process.env.FELLOWERA_ACCOUNT_EMAIL_TEST_RECIPIENT,
    port: environmentLimit('FELLOWERA_ACCOUNT_EMAIL_POSTFIX_PORT'),
  });
  const siteKey = process.env.FELLOWERA_ACCOUNT_TURNSTILE_SITE_KEY;
  const secret = process.env.FELLOWERA_ACCOUNT_TURNSTILE_SECRET;
  const accountTurnstile = siteKey === undefined && secret === undefined ? undefined
    : createLatexAccountTurnstile({ siteKey, secret, origin: accountHttpsOrigin(siteOrigin) });
  const mcpFileVisibility = process.env.FELLOWERA_LATEX_MCP_FILE_VISIBILITY ?? '0';
  if (mcpFileVisibility !== '0' && mcpFileVisibility !== '1') throw new TypeError('FELLOWERA_LATEX_MCP_FILE_VISIBILITY must be 0 or 1.');
  const mcpSavedChanges = process.env.FELLOWERA_LATEX_MCP_SAVED_CHANGES ?? '0';
  if (mcpSavedChanges !== '0' && mcpSavedChanges !== '1') throw new TypeError('FELLOWERA_LATEX_MCP_SAVED_CHANGES must be 0 or 1.');
  const mcpReadActivity = process.env.FELLOWERA_LATEX_MCP_READ_ACTIVITY ?? '0';
  if (mcpReadActivity !== '0' && mcpReadActivity !== '1') throw new TypeError('FELLOWERA_LATEX_MCP_READ_ACTIVITY must be 0 or 1.');
  const mcpProjectExclusions = process.env.FELLOWERA_LATEX_MCP_PROJECT_EXCLUSIONS ?? '0';
  if (mcpProjectExclusions !== '0' && mcpProjectExclusions !== '1') throw new TypeError('FELLOWERA_LATEX_MCP_PROJECT_EXCLUSIONS must be 0 or 1.');
  const admissionLimits = standaloneAdmissionLimits();
  const server = createLatexAccountServer({
    siteOrigin, apiOrigin, databasePath, identity, ...snapshotPolicy, ...mcpOptions, ...admissionLimits,
    problemReportDatabasePath: process.env.FELLOWERA_LATEX_PROBLEM_REPORT_DB,
    workbenchPath: process.env.STRATA_LATEX_ACCOUNT_WORKBENCH_PATH,
    enableMcpFileVisibility: mcpFileVisibility === '1',
    enableMcpSavedChanges: mcpSavedChanges === '1',
    enableMcpReadActivity: mcpReadActivity === '1',
    enableMcpProjectExclusions: mcpProjectExclusions === '1',
    enableInvitationLogin: invitationLogin === '1',
    enablePublicAccount: publicAccount === '1',
    commenterInvitationsEnabled: commenterRole === '1',
    commenterReviewEnabled: commenterRole === '1',
    invitationEmail: ledger ? createLatexPostfixInvitationEmail({ ledger, testRecipient, production: productionInvitations,
      smtp: productionInvitations ? smtp : undefined }) : undefined,
    accountEmail, accountTurnstile, mailLimits,
    roomIdlePause, privateAssets, privateCreationPilot,
    enableWriteQuiescence: Boolean(writerLease),
  });
  server.on('mcpTokenFailure', stage => console.warn(JSON.stringify({ event: 'mcp-token-failure', stage })));
  server.on('roomUnavailable', roomUnavailableReporter(record => console.warn(JSON.stringify(record))));
  const announce = () => {
    console.log('FellowEra LaTeX accounts on 127.0.0.1:' + port);
    reportStandaloneLimits(snapshotPolicy, admissionLimits, 'started-listener');
    console.info(JSON.stringify({ event: 'authentication-address-mode',
      mode: admissionLimits.trustCloudflareAuthAddress ? 'cloudflare-with-socket-fallback' : 'socket' }));
    if (productionInvitations || emailMode === 'production') {
      console.info(JSON.stringify({
        event: 'production-mail', provider: smtp?.provider ?? 'postfix', limits: mailLimits,
        trustCloudflare: admissionLimits.trustCloudflareAuthAddress,
      }));
    }
  };
  if (writerLease) return serveManagedAccountWriter(server, port, announce);
  function shutdown() {
    server.closeRooms();
    server.close();
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  server.listen(port, '127.0.0.1', announce);
}

async function serveManagedAccountWriter(server, port, announce) {
  let stopping = false;
  function fail(reason) {
    console.error(JSON.stringify({ error: 'account-writer-shutdown-held', reason }));
    // In-flight handlers may still hold SQLite references. Let the OS release
    // the lease as the process exits and leave the durable epoch interrupted.
    process.exit(1);
  }
  async function stop() {
    if (stopping) return;
    stopping = true;
    try {
      const result = await server.quiesceAccountWrites({ signal: AbortSignal.timeout(15_000) });
      if (result.status !== 'quiescent') fail(result.reason);
      server.closeRooms();
      server.close();
      server.closeAllConnections();
    } catch {
      fail('account-drain-failed');
    }
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    await new Promise((closed, reject) => {
      server.once('close', closed);
      server.once('error', reject);
      server.listen(port, '127.0.0.1', announce);
    });
  } catch (error) {
    fail(error.code ?? 'account-listener-failed');
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runAccountCommand(process.argv.slice(2));
}
