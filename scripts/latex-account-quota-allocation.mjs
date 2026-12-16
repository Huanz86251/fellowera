export const keptProjectBytes = 50_000_000;
export const accountQuotaBytes = 100_000_000;
export const temporaryDays = 30;
export const defaultRecoveryDays = 7;

const dayMs = 86_400_000;
const lastDateMs = 8_640_000_000_000_000;
const temporaryPhases = new Set(['temporary', 'recovery', 'purge-due']);

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function utcTime(value) {
  if (!nonnegativeInteger(value) || value > lastDateMs) throw new RangeError('Invalid account quota timestamp.');
  return value;
}

function recoveryDuration(days) {
  if (!Number.isSafeInteger(days) || days < 1 || days > Math.floor(lastDateMs / dayMs)) {
    throw new RangeError('Invalid account quota recovery duration.');
  }
  return days;
}

function temporaryCycle(since, days) {
  const temporarySince = utcTime(since);
  const expiresAt = utcTime(temporarySince + temporaryDays * dayMs);
  const recoveryUntil = utcTime(expiresAt + recoveryDuration(days) * dayMs);
  return { temporarySince, expiresAt, recoveryDays: days, recoveryUntil };
}

function compareIds(left, right) {
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

function comparePriorities(left, right) {
  const leftPriority = left.ownerPriority ?? Infinity;
  const rightPriority = right.ownerPriority ?? Infinity;
  if (leftPriority !== rightPriority) return leftPriority - rightPriority;
  return right.lastEditedOrdinal - left.lastEditedOrdinal || compareIds(left, right);
}

// Check one persisted lifecycle independently of account allocation. Keyed access fences use the same deadlines.
export function projectQuotaPhase(project, now) {
  utcTime(now);
  const cycle = project.temporaryCycle == null ? null :
    temporaryCycle(project.temporaryCycle.temporarySince, project.temporaryCycle.recoveryDays);
  const savedPhase = project.state ?? (cycle ? 'temporary' : 'kept');
  if (cycle ? !temporaryPhases.has(savedPhase) : savedPhase !== 'kept') {
    throw new TypeError('Invalid stored account quota phase for the project cycle.');
  }
  let state = savedPhase;
  if (savedPhase === 'purge-due' || (cycle && now >= cycle.recoveryUntil)) state = 'purge-due';
  else if (savedPhase === 'recovery' || (cycle && now >= cycle.expiresAt)) state = 'recovery';
  return { state, temporaryCycle: cycle };
}

export function allowsAccountQuotaChange(currentUnionBytes, nextUnionBytes) {
  if (!nonnegativeInteger(currentUnionBytes) || !nonnegativeInteger(nextUnionBytes)) {
    throw new RangeError('Account quota requires exact nonnegative union byte counts.');
  }
  return nextUnionBytes <= accountQuotaBytes || nextUnionBytes <= currentUnionBytes;
}

// The caller provides owner-scoped confirmed heads and one timestamp for the whole plan.
// Persist successful results atomically with byte accounting and the confirmed mutation.
export function planProjectAllocation({
  projects, now, recoveryDays = defaultRecoveryDays, nominatedProjectId, nominateProjectId, restoreProjectId,
}) {
  utcTime(now);
  recoveryDuration(recoveryDays);
  if (!Array.isArray(projects)) throw new TypeError('Account quota requires an array of project heads.');
  const byId = new Map();
  for (const project of projects) {
    if (!project || typeof project.id !== 'string' || !project.id || byId.has(project.id) ||
        !nonnegativeInteger(project.headBytes) || !nonnegativeInteger(project.lastEditedOrdinal) ||
        (project.ownerPriority != null && !nonnegativeInteger(project.ownerPriority))) {
      throw new TypeError('Invalid account quota project head.');
    }
    const { state, temporaryCycle: cycle } = projectQuotaPhase(project, now);
    const { id, headBytes, lastEditedOrdinal, ownerPriority } = project;
    byId.set(id, { id, headBytes, lastEditedOrdinal, ownerPriority, temporaryCycle: cycle,
      state: state === 'temporary' || state === 'kept' ? 'active' : state });
  }

  const restoring = restoreProjectId == null ? undefined : byId.get(restoreProjectId);
  if (restoreProjectId != null && (restoring?.state !== 'recovery' || now < restoring.temporaryCycle.expiresAt)) {
    return { ok: false, reason: 'restore-unavailable' };
  }
  const active = [...byId.values()].filter(project => project.state === 'active' || project === restoring);
  const nominated = active.find(project => project.id === (nominateProjectId ?? nominatedProjectId));
  if (nominateProjectId != null && (!nominated ||
      (nominateProjectId !== nominatedProjectId && nominated.headBytes <= keptProjectBytes))) {
    return { ok: false, reason: 'nomination-unavailable' };
  }
  const kept = new Set();
  let keptBytes = 0;
  if (nominated) {
    kept.add(nominated.id);
    keptBytes = nominated.headBytes;
  }
  for (const project of active.sort(comparePriorities)) {
    if (project === nominated || project.headBytes > keptProjectBytes - keptBytes) continue;
    kept.add(project.id);
    keptBytes += project.headBytes;
  }
  if (restoring && !kept.has(restoring.id)) return { ok: false, reason: 'restore-needs-kept-space' };

  const allocation = [...byId.values()].sort(compareIds).map(project => {
    const { id, state, temporaryCycle: cycle } = project;
    if (kept.has(id)) return { id, state: 'kept', temporaryCycle: null };
    if (state !== 'active') return { id, state, temporaryCycle: cycle };
    return { id, state: 'temporary', temporaryCycle: cycle ?? temporaryCycle(now, recoveryDays) };
  });
  return { ok: true, keptBytes, nominatedProjectId: nominateProjectId ?? nominatedProjectId ?? null, projects: allocation };
}
