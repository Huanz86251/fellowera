import { readAccountJson } from '../shared/account-retry.js';
import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';
import { automaticCompilationLimit, automaticCompileDiagnostics, validAutomaticCompileSummary } from './automaticCompileSummary.js';
import { newId, sameTypesetting, snapshot } from './project.js';
import { currentSummaryCapture } from './savedCompilationPreview.js';
import { readSavedAccountDocument } from './accountSave.js';

const checkpointHeader = 'X-Strata-Checkpoint-Owner';

function requestError(body, status) {
  return Object.assign(new Error('The project compile summary could not be confirmed.'), { code: body?.error, status });
}

async function compilationRequest(projectId, checkpointOwner, resource, { signal, request, action }) {
  if (!isCheckpointOwner(checkpointOwner)) throw new TypeError('A verified project session is required.');
  const headers = { [checkpointHeader]: checkpointOwner };
  const options = action ? { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': newId() },
    body: JSON.stringify(action) } : { headers };
  const deadline = AbortSignal.timeout(12_000);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  active.throwIfAborted();
  const response = await accountApiRequest(request, '/api/latex/projects/' + encodeURIComponent(projectId) + '/' + resource,
    { ...options, signal: active });
  const body = await readAccountJson(response, response.ok ? active : signal, { invalidAsNull: true });
  if (!response.ok || !body) throw requestError(body, response.status);
  return body;
}

function checkedSettings(body) {
  const { settings } = body;
  if (typeof settings?.enabled !== 'boolean' || typeof settings.available !== 'boolean' ||
      !Number.isSafeInteger(settings.generation) || settings.generation < 0) throw requestError();
  return settings;
}

export async function readAutomaticCompilationSettings(projectId, checkpointOwner, { signal, request = fetch } = {}) {
  return checkedSettings(await compilationRequest(projectId, checkpointOwner, 'compilation?view=automatic-settings', { signal, request }));
}

export async function setAutomaticCompilationSettings(projectId, capability, enabled, generation, { signal, request = fetch } = {}) {
  const { checkpointOwner, roomEpoch } = capability;
  const action = { type: 'automatic-settings', enabled, generation, roomEpoch };
  const settings = checkedSettings(await compilationRequest(projectId, checkpointOwner, 'compilation', { signal, request, action }));
  if (settings.enabled !== enabled) throw requestError();
  return settings;
}

export async function readAutomaticCompilationActivity(projectId, { checkpointOwner, signal, request = fetch } = {}) {
  const body = await compilationRequest(projectId, checkpointOwner, 'review?view=compile-summary-activity', { signal, request });
  if (body.projectId !== projectId || !Array.isArray(body.activity) || body.activity.length > automaticCompilationLimit ||
      !body.activity.every(row => Object.keys(row ?? {}).length === 3 && /^[a-f0-9-]{36}$/u.test(row.id) &&
        Number.isSafeInteger(row.revision) && row.revision > 0 &&
        typeof row.readAt === 'string' && Number.isFinite(Date.parse(row.readAt)))) throw requestError();
  return body.activity;
}

async function pageCount(pdf, signal) {
  const { openCompiledPdf } = await import('./compiledPdf.js');
  signal.throwIfAborted();
  const reader = openCompiledPdf(pdf, signal);
  try { return (await reader.info).total; }
  finally { reader.close(); }
}

// Hold only a weak reference to the already checked inputs. Repeated
// compilations need no extra snapshot transfer and cannot pin a closed draft.
const checkedInputs = new WeakMap();

function sameSavedInputs(built, saved) {
  // The reader hydrates independent byte arrays for binary attachments.
  const files = { ...saved.files };
  for (const [path, file] of Object.entries(files)) {
    if (!(file instanceof Uint8Array)) continue;
    const original = built.files[path];
    if (!(original instanceof Uint8Array) || file.length !== original.length ||
        !file.every((byte, index) => original[index] === byte)) return false;
    files[path] = original;
  }
  return sameTypesetting(built, { ...saved, files });
}

async function checkedSnapshotDigest({ capability, projectId, revision }, project, signal, request, current) {
  const previous = checkedInputs.get(capability);
  if (previous?.projectId === projectId && previous.revision === revision && sameTypesetting(project, previous.source.deref())) {
    return previous.digest;
  }
  const { doc, draft, digest } = await readSavedAccountDocument({ id: projectId, revision }, {
    checkpointOwner: capability.checkpointOwner, signal, request, includeDigest: true,
  });
  try {
    if (!current() || !sameSavedInputs(project, draft)) return;
    checkedInputs.set(capability, { projectId, revision, source: new WeakRef(project), digest });
    return digest;
  } finally { doc.destroy(); }
}

export async function reportAutomaticCompilation(room, doc, { proof, build }, { signal, request = fetch, countPages = pageCount } = {}) {
  if (!proof?.capability?.automaticCompilation || !Number.isFinite(build?.duration)) return false;
  const retired = new AbortController();
  const active = signal ? AbortSignal.any([signal, retired.signal]) : retired.signal;
  const { connection, saver } = room;
  const { checkpoint } = connection;
  const { projectId, revision, capability } = proof;

  function check() {
    const current = currentSummaryCapture(room);
    if (current?.capability !== capability || current.projectId !== projectId || current.revision !== revision ||
        current.savedDigest !== proof.savedDigest || checkpoint.getHistoryIssue?.() || doc.isDestroyed ||
        doc.store.pendingStructs || doc.store.pendingDs || !sameTypesetting(build.project, snapshot(doc))) retired.abort();
    return !active.aborted;
  }

  if (!check()) return false;
  const subscriptions = [connection.subscribe(check), checkpoint.subscribe(check), saver.subscribe(check)];
  doc.on('update', check);
  try {
    const { enabled, available, generation } = await readAutomaticCompilationSettings(projectId, capability.checkpointOwner,
      { signal: active, request });
    if (!enabled || !available || !check()) return false;
    const savedDigest = proof.summaryOnly
      ? await checkedSnapshotDigest(proof, build.project, active, request, check) : proof.savedDigest;
    if (!savedDigest || !check()) return false;
    const summary = { outcome: build.result ? 'compiled' : 'failed', engine: build.project.engine,
      durationMs: Math.round(build.duration), pageCount: build.result ? await countPages(build.result.pdf, active) : 0,
      ...(build.result && { warningCount: build.issues.filter(issue => issue.severity === 'warning').length }),
      diagnostics: automaticCompileDiagnostics(build.issues, build.project.files) };
    if (!check() || !validAutomaticCompileSummary(summary)) return false;
    const action = { type: 'automatic-summary', revision, savedDigest, roomEpoch: capability.roomEpoch, generation, summary };
    let body;
    try {
      body = await compilationRequest(projectId, capability.checkpointOwner, 'compilation', { signal: active, request, action });
    } catch (error) {
      // File visibility or the owner's sharing choice can change while
      // counting PDF pages. Verify the policy once without resending data.
      const policyConflict = (error.status === 403 && error.code === 'compilation-report-access') ||
        (error.status === 409 && error.code === 'saved-compilation-version');
      if (!policyConflict) throw error;
      if (!check()) return false;
      const current = await readAutomaticCompilationSettings(projectId, capability.checkpointOwner, { signal: active, request });
      if (!check() || !current.available || !current.enabled || current.generation !== generation) return false;
      throw error;
    }
    return check() && body.projectId === projectId && body.revision === revision && body.recorded === true;
  } finally {
    doc.off('update', check);
    for (const unsubscribe of subscriptions) unsubscribe();
  }
}
