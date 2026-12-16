import { accountHttpsOrigin } from '../src/shared/account-api.js';
import { withVerifiedManagedLatexRecoveryCopy } from './latex-account-backup.mjs';
import { verifyPrivateRecoveryMap } from './latex-account-private-recovery-map.mjs';
import { matchesPublicFontRecoverySlot, normalizePublicFontRecovery, readVerifiedPublicFontSource } from './latex-account-public-font-recovery.mjs';
import { readLatexAccountReportDatabase } from './latex-account-storage-report.mjs';
import { createLatexAccountServer } from './latex-account-server.mjs';
import { runWithIsolatedLatexRecoveryWriter } from './latex-account-writer-lease.mjs';

const loopback = '127.0.0.1';
const drainTimeoutMs = 15_000;
const fixtureOptions = ['siteOrigin', 'apiOrigin', 'identity'];
const serviceOptions = new Set([...fixtureOptions, 'mcpOAuthClients']);
const privateOptions = new Set([...fixtureOptions, 'privateAssets', 'recoveryMap']);
const publicFontOptions = new Set([...fixtureOptions, 'selectedSnapshot']);
const lifecycleOptions = new Set([...fixtureOptions, 'quotaUsagePilot', 'now']);
const mixedPrivateOptions = new Set([...privateOptions, 'quotaUsagePilot', 'now']);
const creditedPrivateOptions = new Set([...mixedPrivateOptions, 'creditedStagePolicy']);
const creditedStageOptions = new Set(['sourceNamespaceSha256', 'enrollmentSha256']);
const mixedPublicFontOptions = new Set([...mixedPrivateOptions, 'selectedSnapshot']);
const quotaPolicyOptions = new Set(['accountIds', 'enforce', 'recoveryDays']);
const privateAssetOptions = new Set(['controlKey', 'intentKey', 'projectIds', 'trackWrites']);
const recoveryMapOptions = new Set(['targetNamespaceSha256', 'records', 'readTarget']);

function fixtureOrigin(value) {
  if (typeof value !== 'string') throw new TypeError('Supply a fixture HTTPS origin.');
  const origin = new URL(accountHttpsOrigin(value));
  if (!origin.hostname.endsWith('.test')) throw new TypeError('Recovery rehearsal origins must use .test hostnames.');
  return origin;
}

function listen(server) {
  return new Promise((resolve, reject) => {
    function listening() {
      server.off('error', failed);
      resolve();
    }
    function failed(error) {
      server.off('listening', listening);
      server.off('error', failed);
      reject(error);
    }
    server.once('listening', listening);
    server.once('error', failed);
    try { server.listen(0, loopback); }
    catch (error) { failed(error); }
  });
}

async function drain(server) {
  let reason;
  try {
    const result = await server.quiesceAccountWrites({ signal: AbortSignal.timeout(drainTimeoutMs) });
    if (result.status === 'quiescent') return;
    reason = result.reason;
  } catch (error) {
    reason = error.code ?? 'account-drain-failed';
  }
  server.closeAllConnections();
  // Destroying sockets does not settle a handler awaiting an injected identity.
  // Keep the listener paused and hold the lease until those handlers settle.
  await server.quiesceAccountWrites();
  throw Object.assign(new Error('Could not verify recovery rehearsal shutdown.'), {
    code: 'account-writer-shutdown-held', reason,
  });
}

async function closeServer(server) {
  try { server.closeRooms(); }
  finally {
    await new Promise((resolve, reject) => {
      server.close(error => {
        if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
        else resolve();
      });
      server.closeAllConnections();
    });
  }
}

function onlyOptions(value, allowed) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Reflect.ownKeys(value).every(key => allowed.has(key));
}

function fixtureService(service, allowed, exercise) {
  if (!onlyOptions(service, allowed) || typeof exercise !== 'function') {
    throw new TypeError('Supply the isolated recovery service options and a fixture exercise.');
  }
  const { identity } = service;
  if (typeof identity?.authorizationUrl !== 'function' || typeof identity.exchangeCode !== 'function') {
    throw new TypeError('Supply an injected fixture account identity.');
  }
  const site = fixtureOrigin(service.siteOrigin);
  const api = fixtureOrigin(service.apiOrigin);
  if (site.hostname === api.hostname) throw new TypeError('Recovery rehearsal requires separate fixture site and API hosts.');
  return { siteOrigin: site.origin, apiOrigin: api.origin, identity };
}

async function exerciseAccountServer(options, exercise) {
  const { siteOrigin, apiOrigin } = options;
  const server = createLatexAccountServer({ ...options, enableWriteQuiescence: true, enablePublicAccount: true });
  let listening = false;
  try {
    await listen(server);
    listening = true;
    const address = server.address();
    if (address?.address !== loopback) throw new Error('Recovery rehearsal listener did not bind to loopback.');
    return await exercise({ baseUrl: 'http://' + loopback + ':' + address.port, siteOrigin, apiOrigin });
  } finally {
    try { if (listening) await drain(server); }
    finally { await closeServer(server); }
  }
}

export async function rehearseManagedLatexWriterRecovery(options, service, exercise) {
  const fixture = fixtureService(service, serviceOptions, exercise);
  const { mcpOAuthClients } = service;
  const { dispositionLedger } = options;
  return withVerifiedManagedLatexRecoveryCopy(options, async verified => {
    const { lineage, result } = await runWithIsolatedLatexRecoveryWriter(verified, (databasePath, writerLease) =>
      exerciseAccountServer({ ...fixture, databasePath, writerLease, mcpOAuthClients, enableMcp: true }, exercise), { dispositionLedger });
    return { status: 'rehearsed-held', recovery: verified, lineage, result };
  });
}

async function rehearsePrivateCopy(options, { fixture, privateAssets, recoveryMap, quotaUsagePilot, publicFontRecovery,
  ordinaryPrivateDebt, detachedPrivateStages, creditedStagePolicy, now }, exercise) {
  if (!onlyOptions(privateAssets, privateAssetOptions) || !onlyOptions(recoveryMap, recoveryMapOptions) ||
      (privateAssets.trackWrites !== undefined && privateAssets.trackWrites !== false)) {
    throw new TypeError('Supply only read-only private asset settings and the recovery map.');
  }
  const { controlKey, intentKey, projectIds } = privateAssets;
  const { targetNamespaceSha256, records, readTarget } = recoveryMap;
  if (creditedStagePolicy && creditedStagePolicy.sourceNamespaceSha256 === targetNamespaceSha256) {
    throw new TypeError('The credited stage source and retained history target must use distinct namespaces.');
  }
  let selectedRecords = records;
  let slot;
  if (publicFontRecovery) {
    slot = normalizePublicFontRecovery(publicFontRecovery);
    if (!matchesPublicFontRecoverySlot(slot, records) || !Array.isArray(projectIds) || projectIds.length !== 1 || projectIds[0] !== slot.projectId) {
      throw Object.assign(new Error('The private map must match the selected public-font snapshot.'), {
        code: 'account-private-recovery-map-held', reason: 'public-font-private-selection-mismatch',
      });
    }
    selectedRecords = records.map(record => ({ ...record }));
  }
  const { database, restoreDatabase, archive, keyFile, databaseByteLimit, dispositionLedger } = options;
  const expectedArchive = { bytes: options.expectedArchive?.bytes, sha256: options.expectedArchive?.sha256 };
  const archiveOptions = { archive, keyFile, expectedArchive, databaseByteLimit };

  return withVerifiedManagedLatexRecoveryCopy({ database, restoreDatabase, ...archiveOptions }, async verified => {
    if (slot) readLatexAccountReportDatabase(verified.database.path, db => readVerifiedPublicFontSource(db, slot, true));
    const mapping = await verifyPrivateRecoveryMap({ database: verified.database.path, restoreReceipt: verified,
      ...archiveOptions, targetNamespaceSha256, records: selectedRecords, readTarget, ...(quotaUsagePilot && { requireCompleteSnapshots: true }) });
    if (mapping.status !== 'verified') {
      throw Object.assign(new Error('Private attachment recovery mapping was held.'), {
        code: 'account-private-recovery-map-held', reason: mapping.reason,
      });
    }
    const { lineage, result } = await runWithIsolatedLatexRecoveryWriter(verified, (databasePath, writerLease) =>
      exerciseAccountServer({ ...fixture, databasePath, writerLease, now, privateAssets: { controlKey, intentKey, projectIds },
        privateAssetRecovery: mapping }, exercise), { privateAssetRecovery: mapping, quotaUsagePilot, publicFontRecovery,
      ordinaryPrivateDebt, detachedPrivateStages, creditedStagePolicy, dispositionLedger });
    return { status: 'rehearsed-held', recovery: verified, lineage, result };
  });
}

export async function rehearseManagedLatexPrivateRecovery(options, service, exercise) {
  const fixture = fixtureService(service, privateOptions, exercise);
  return rehearsePrivateCopy(options, { ...service, fixture }, exercise);
}

function fixtureQuotaPolicy({ quotaUsagePilot: policy, now }) {
  if (!onlyOptions(policy, quotaPolicyOptions) || (now !== undefined && typeof now !== 'function')) {
    throw new TypeError('Supply only the enforced quota policy and an optional fixture clock.');
  }
  const { accountIds, enforce, recoveryDays } = policy;
  if (!Array.isArray(accountIds) || enforce !== true) {
    throw new TypeError('Lifecycle recovery requires an enforced quota policy with selected accounts.');
  }
  return Object.freeze({ accountIds: Object.freeze([...accountIds]), enforce, recoveryDays });
}

export async function rehearseManagedLatexLifecycleRecovery(options, service, exercise) {
  const fixture = fixtureService(service, lifecycleOptions, exercise);
  const quotaUsagePilot = fixtureQuotaPolicy(service);
  const { now } = service;
  const { dispositionLedger } = options;
  return withVerifiedManagedLatexRecoveryCopy(options, async verified => {
    const { lineage, result } = await runWithIsolatedLatexRecoveryWriter(verified, (databasePath, writerLease) =>
      exerciseAccountServer({ ...fixture, databasePath, writerLease, quotaUsagePilot, now }, exercise), { quotaUsagePilot, dispositionLedger });
    return { status: 'rehearsed-held', recovery: verified, lineage, result };
  });
}

export async function rehearseManagedLatexLifecyclePrivateExport(options, service, exercise) {
  const fixture = fixtureService(service, mixedPrivateOptions, exercise);
  const quotaUsagePilot = fixtureQuotaPolicy(service);
  return rehearsePrivateCopy(options, { ...service, fixture, quotaUsagePilot }, exercise);
}

export async function rehearseManagedLatexLifecyclePrivateDebtExport(options, service, exercise) {
  const fixture = fixtureService(service, mixedPrivateOptions, exercise);
  const quotaUsagePilot = fixtureQuotaPolicy(service);
  return rehearsePrivateCopy(options, { ...service, fixture, quotaUsagePilot, ordinaryPrivateDebt: true }, exercise);
}

export async function rehearseManagedLatexLifecyclePrivateDetachedExport(options, service, exercise) {
  const fixture = fixtureService(service, mixedPrivateOptions, exercise);
  const quotaUsagePilot = fixtureQuotaPolicy(service);
  return rehearsePrivateCopy(options, { ...service, fixture, quotaUsagePilot, detachedPrivateStages: true }, exercise);
}

export async function rehearseManagedLatexLifecyclePrivateMixedDebtExport(options, service, exercise) {
  const fixture = fixtureService(service, mixedPrivateOptions, exercise);
  const quotaUsagePilot = fixtureQuotaPolicy(service);
  return rehearsePrivateCopy(options, { ...service, fixture, quotaUsagePilot, ordinaryPrivateDebt: true, detachedPrivateStages: true }, exercise);
}

function rehearseCreditedPrivateCopy(options, service, exercise, ordinaryPrivateDebt) {
  const fixture = fixtureService(service, creditedPrivateOptions, exercise);
  const quotaUsagePilot = fixtureQuotaPolicy(service);
  const { creditedStagePolicy } = service;
  if (!onlyOptions(creditedStagePolicy, creditedStageOptions) ||
      ![creditedStagePolicy.sourceNamespaceSha256, creditedStagePolicy.enrollmentSha256]
        .every(value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value))) {
    throw new TypeError('Supply the archived credited stage namespace and enrollment digests.');
  }
  return rehearsePrivateCopy(options, { ...service, fixture, quotaUsagePilot, ordinaryPrivateDebt,
    creditedStagePolicy: { ...creditedStagePolicy } }, exercise);
}

export async function rehearseManagedLatexLifecyclePrivateCreditedStageExport(options, service, exercise) {
  return rehearseCreditedPrivateCopy(options, service, exercise, false);
}

export async function rehearseManagedLatexLifecyclePrivateCreditedDebtExport(options, service, exercise) {
  return rehearseCreditedPrivateCopy(options, service, exercise, true);
}

export async function rehearseManagedLatexPublicFontExport(options, service, exercise) {
  const fixture = fixtureService(service, publicFontOptions, exercise);
  const { dispositionLedger } = options;
  const publicFontRecovery = { selectedSnapshot: { ...service.selectedSnapshot }, siteOrigin: fixture.siteOrigin, apiOrigin: fixture.apiOrigin };
  return withVerifiedManagedLatexRecoveryCopy(options, async verified => {
    const { lineage, result } = await runWithIsolatedLatexRecoveryWriter(verified, (databasePath, writerLease) =>
      exerciseAccountServer({ ...fixture, databasePath, writerLease }, exercise), { publicFontRecovery, dispositionLedger });
    return { status: 'rehearsed-held', recovery: verified, lineage, result };
  });
}

export async function rehearseManagedLatexLifecyclePrivatePublicFontExport(options, service, exercise) {
  const fixture = fixtureService(service, mixedPublicFontOptions, exercise);
  const quotaUsagePilot = fixtureQuotaPolicy(service);
  const publicFontRecovery = { selectedSnapshot: { ...service.selectedSnapshot }, siteOrigin: fixture.siteOrigin, apiOrigin: fixture.apiOrigin };
  return rehearsePrivateCopy(options, { ...service, fixture, quotaUsagePilot, publicFontRecovery }, exercise);
}
