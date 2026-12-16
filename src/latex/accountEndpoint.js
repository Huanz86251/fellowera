import { accountApiUrl } from '../shared/account-api.js';

export { accountApiUrl, accountApiRequest, accountHttpsOrigin } from '../shared/account-api.js';
export const accountProjectCatalogAccept = 'application/vnd.fellowera.account-project-catalog.v1+json';
export const reviewQueueAccept = 'application/json; profile=review-queue';
export const commenterReviewAccept = 'application/json; profile=commenter-review';
export const mcpActivityApprovalAccept = 'application/vnd.fellowera.mcp-activity-approval+json';
export const mcpActivityAdoptionAccept = 'application/vnd.fellowera.mcp-activity-adoption+json';
export const retainedAuthorHistoryAccept = 'application/json; profile=retained-author-history';
export const savedSnapshotBytesHeader = 'X-Strata-Snapshot-Bytes';
export const retainedRecoveryHeader = 'X-Strata-Retained-Recovery';
export const retainedVersionLabelLength = 80;

export function isAccountProjectCatalogCursor(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
}

export function normalizeRetainedVersionLabel(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !value.isWellFormed() || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) return undefined;
  const label = value.normalize('NFC').trim();
  return label.length > 0 && label.length <= retainedVersionLabelLength ? label : undefined;
}

export function isRetainedVersionLabelOperationId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,128}$/u.test(value);
}

export function isRetainedSaveActorId(value) {
  return typeof value === 'string' && (value === 'guest' || /^[A-Za-z0-9_-]{43}$/u.test(value));
}

export function accountMcpEndpoint() {
  const endpoint = new URL(accountApiUrl('/api/latex/mcp'), location.origin);
  if (endpoint.protocol !== 'https:') throw new TypeError('AI host access requires the HTTPS account service.');
  return endpoint.href;
}
