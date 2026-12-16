import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { preparePrivateStageBalance } from './latex-account-private-stage-balance.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';

const profileFormat = 'fellowera-private-retirement-credit/v1';
const digest = /^[a-f0-9]{64}$/u;
const unsigned = /^(?:0|[1-9][0-9]{0,19})$/u;
const maxProfileBytes = 4096;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function privateRetirementCreditPolicySha256(quota, assets, creation) {
  if (quota?.enforce !== true || assets?.trackWrites !== true || !creation) {
    throw new TypeError('Private retirement credit requires enforced quota, tracked private assets and staged creation.');
  }
  return sha256(JSON.stringify([profileFormat, [...quota.accountIds].sort(), quota.recoveryDays ?? null,
    [...assets.projectIds].sort(), sha256(assets.controlKey), sha256(assets.intentKey),
    [...creation.accountIds].sort(), creation.maxPendingOwnerBytes, creation.maxPendingServiceBytes,
    [...(creation.nativeClientIds ?? [])].sort()]));
}

export function readPrivateRetirementCreditProfile({
  FELLOWERA_LATEX_RETIREMENT_CREDIT_PROFILE_FILE: path,
  FELLOWERA_LATEX_RETIREMENT_CREDIT_PROFILE_SHA256: expected,
}) {
  if (path === undefined && expected === undefined) return undefined;
  if (!path || !expected || !digest.test(expected) || constants.O_NOFOLLOW === undefined) {
    throw new TypeError('Private retirement credit requires both a protected profile file and its SHA-256 pin.');
  }
  let file;
  let profile;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const details = fstatSync(file);
    if (details.isFile() && !(details.mode & 0o022)) {
      const buffer = Buffer.alloc(maxProfileBytes + 1);
      const size = readSync(file, buffer, 0, buffer.length, 0);
      const bytes = buffer.subarray(0, size);
      if (size > 0 && size <= maxProfileBytes && sha256(bytes) === expected) {
        profile = JSON.parse(bytes.toString('utf8'));
      }
    }
  } catch { /* Report the profile error without exposing trusted configuration. */ }
  finally { if (file !== undefined) closeSync(file); }
  if (profile?.format !== profileFormat || Object.keys(profile).length !== 5 ||
      ![profile.namespaceSha256, profile.enrollmentSha256, profile.policySha256]
        .every(value => typeof value === 'string' && digest.test(value)) ||
      ![profile.database?.device, profile.database?.inode].every(value => typeof value === 'string' && unsigned.test(value)) ||
      Object.keys(profile.database).length !== 2) {
    throw new TypeError('Private retirement credit profile is invalid or differs from its deployment pin.');
  }
  return profile;
}

export function authorizePrivateRetirementCredit(databasePath, profile, quota, assets, creation) {
  const policySha256 = privateRetirementCreditPolicySha256(quota, assets, creation);
  if (policySha256 !== profile.policySha256) {
    throw new Error('Private retirement credit profile differs from the configured cohorts or keys.');
  }
  const matchesDatabase = () => {
    const info = statSync(databasePath, { bigint: true });
    return info.isFile() && info.nlink === 1n &&
      info.dev.toString() === profile.database.device && info.ino.toString() === profile.database.inode;
  };
  let verified = false;
  try {
    if (matchesDatabase()) {
      const { value: enrollment } = readLatexAccountReportDatabase(databasePath, db => {
        return preparePrivateStageBalance(db, { namespaceSha256: profile.namespaceSha256 }).readEnrollment();
      });
      verified = enrollment?.enrollmentSha256 === profile.enrollmentSha256 && matchesDatabase();
    }
  } catch { /* An unreadable ledger cannot authorize lower storage charges. */ }
  if (!verified) throw new Error('Private retirement credit does not match the account ledger or its installed guards.');
  return { retirementReceiptNamespace: profile.namespaceSha256, detachedStageBalance: true };
}
