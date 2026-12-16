import { accountApiRequest } from '../shared/account-api.js';
import { isCheckpointOwner } from './accountCheckpoint.js';

const path = '/api/latex/project-quota';
const checkpointHeader = 'X-Strata-Checkpoint-Owner';
const projectId = /^[A-Za-z0-9_-]{1,128}$/u;
const previewToken = /^[a-f0-9]{64}$/u;
const phases = new Set(['kept', 'temporary', 'recovery', 'purge-due']);
const projectCharges = ['currentBytes', 'historyBytes', 'workingBytes', 'unrootedBytes'];
const accountCharges = [...projectCharges, 'detachedPendingBytes', 'detachedExpiredBytes', 'pendingReleaseBytes'];
const quotaRefusalStatuses = {
  'account-quota-limit': 507,
  'project-recovery-read-only': 423,
  'quota-source-unavailable': 409,
  'quota-objects-unavailable': 409,
};

export function accountQuotaRefusal(status, code) {
  return Number.isInteger(status) && typeof code === 'string' && quotaRefusalStatuses[code] === status ? code : null;
}

export async function readAccountQuotaRefusal(response) {
  if (![409, 423, 507].includes(response.status)) return null;
  const failure = await response.json().catch(() => null);
  return accountQuotaRefusal(response.status, failure?.error);
}

export function accountQuotaMessage(code, t) {
  switch (code) {
    case 'account-quota-limit': return t('此账户已达到 100 MB 存储上限。请在在线项目中腾出空间后重试。',
      'This account is at its 100 MB storage limit. Free space in Online projects, then try again.');
    case 'project-recovery-read-only': return t('此项目为只读。所有者可以检查是否还能恢复，或下载已保存的源码。',
      'This project is read-only. The owner can check if it can be restored or download the saved source.');
    case 'quota-source-unavailable':
    case 'quota-objects-unavailable': return t('暂时无法核对云端存储用量。请在在线项目中刷新用量后再试。',
      'Could not verify cloud storage usage. Refresh usage in Online projects, then try again.');
    default: return null;
  }
}

const count = value => Number.isSafeInteger(value) && value >= 0;
const date = value => count(value) && value <= 8_640_000_000_000_000;
const id = value => typeof value === 'string' && projectId.test(value);

function invalidReply() {
  return new Error('Invalid project quota response.');
}

function checkCharges(value, fields) {
  return count(value?.totalBytes) && fields.every(field => count(value[field])) &&
    fields.reduce((sum, field) => sum + value[field], 0) === value.totalBytes;
}

function checkPhase(state, cycle) {
  if (state === 'kept') return cycle == null;
  return phases.has(state) && date(cycle?.temporarySince) && date(cycle.expiresAt) && date(cycle.recoveryUntil) &&
    cycle.temporarySince < cycle.expiresAt && cycle.expiresAt < cycle.recoveryUntil;
}

function checkProjects(projects, checkProject) {
  if (!Array.isArray(projects)) return false;
  const ids = new Set();
  for (const project of projects) {
    if (!id(project?.id) || ids.has(project.id) || !checkProject(project)) return false;
    ids.add(project.id);
  }
  return true;
}

function checkPreviewBefore(before, projects) {
  if (before === undefined) return true;
  if (!checkProjects(before?.projects, project => checkPhase(project.state, project.temporaryCycle)) ||
      before.projects.length !== projects.length) return false;
  const ids = new Set(before.projects.map(project => project.id));
  return (before.nominatedProjectId === null || ids.has(before.nominatedProjectId)) &&
    projects.every(project => ids.has(project.id));
}

function checkUsage(value) {
  const { policyEnabled, projects, totalLimitBytes, longTermLimitBytes, nominatedProjectId, keptBytes, releaseCoverage } = value ?? {};
  const policyActive = policyEnabled === true;
  return checkCharges(value, accountCharges) && count(totalLimitBytes) && count(longTermLimitBytes) &&
    longTermLimitBytes > 0 && totalLimitBytes >= longTermLimitBytes &&
    (policyEnabled === undefined || typeof policyEnabled === 'boolean') &&
    (releaseCoverage === 'complete' || releaseCoverage === 'legacy-unverified') &&
    (!policyActive || releaseCoverage === 'complete' && count(keptBytes) &&
      (id(nominatedProjectId) || nominatedProjectId === null)) &&
    checkProjects(projects, project => {
      const { state, ownerPriority, temporarySince, expiresAt, recoveryUntil, revision, title, retainedDownloads } = project;
      const cycle = temporarySince === undefined && expiresAt === undefined && recoveryUntil === undefined
        ? null : { temporarySince, expiresAt, recoveryUntil };
      return checkCharges(project, projectCharges) && count(revision) &&
        (title === undefined || typeof title === 'string') &&
        (retainedDownloads === undefined || retainedDownloads === true && revision > 0) &&
        (ownerPriority == null || count(ownerPriority)) &&
        (state !== undefined ? revision > 0 && checkPhase(state, cycle)
          : (!policyActive || revision === 0) && cycle === null);
    }) && projectCharges.every(field => projects.reduce((sum, project) => sum + project[field], 0) === value[field]) &&
    (!policyActive || projects.reduce((sum, project) => sum + (project.state === 'kept' ? project.currentBytes : 0), 0) === keptBytes);
}

export async function readAccountStorageQuota(checkpointOwner, { signal, request = fetch } = {}) {
  if (!isCheckpointOwner(checkpointOwner)) return null;
  const response = await accountApiRequest(request, path, { signal, headers: { [checkpointHeader]: checkpointOwner } });
  if ([401, 403, 404, 405].includes(response.status)) return null;
  if (response.status === 409) {
    if (await readAccountQuotaRefusal(response)) throw invalidReply();
    return null;
  }
  if (!response.ok) throw invalidReply();
  const usage = await response.json();
  if (!checkUsage(usage)) throw invalidReply();
  return usage;
}

export async function changeAccountStorageQuota(checkpointOwner, input, { signal, request = fetch } = {}) {
  if (!isCheckpointOwner(checkpointOwner)) return { kind: 'session-changed' };
  const response = await accountApiRequest(request, path, {
    method: 'POST', signal, headers: { [checkpointHeader]: checkpointOwner, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if ([401, 403, 404, 405].includes(response.status)) return { kind: 'session-changed' };
  const result = await response.json();
  if (response.status === 409) {
    if (result?.error === 'review-session-changed') return { kind: 'session-changed' };
    if (['inventory-stale', 'preview-stale', 'operation-conflict', 'disabled'].includes(result?.kind)) return result;
    throw invalidReply();
  }
  if (!response.ok) throw invalidReply();
  if (input.intent === 'preview') {
    if (result?.kind === 'refused' && typeof result.reason === 'string') return result;
    if (result?.kind === 'preview' && typeof result.token === 'string' && previewToken.test(result.token) &&
      count(result.generation) && (id(result.nominatedProjectId) || result.nominatedProjectId === null) &&
      checkProjects(result.projects, project => count(project.headBytes) && checkPhase(project.state, project.temporaryCycle)) &&
      checkPreviewBefore(result.before, result.projects) &&
      (input.action.projectId === null || result.projects.some(project => project.id === input.action.projectId))) return result;
  }
  if (input.intent === 'confirm' && result?.kind === 'applied' && count(result.generation) &&
    typeof result.replayed === 'boolean') return result;
  throw invalidReply();
}

export function quotaUsageByPhase(projects) {
  const bytes = { kept: 0, temporary: 0, recovery: 0, 'purge-due': 0, unclassified: 0 };
  for (const project of projects) bytes[project.state ?? 'unclassified'] += project.currentBytes;
  return bytes;
}
