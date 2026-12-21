// Keep hard storage ceilings intact. In the final tenth of a shared pool,
// reserve headroom for smaller accounts, without touching existing records.
// The caller reads persisted totals inside the same write transaction.
export function sharedCapacity(resource, limit, emit = notice =>
  process.emitWarning(notice, { code: 'LATEX_SHARED_CAPACITY' })) {
  let warned = 0;
  return (used, added, priority) => {
    if (limit === null) return true;
    if (limit === 0) return false;
    const next = used + added;
    const level = next >= limit * 0.9 ? 90 : next >= limit * 0.7 ? 70 : 0;
    if (level > warned) emit(`${resource} at ${level}% of shared capacity (${used} in use, ${limit} maximum).`);
    // Some resources are released on expiry. Avoid warning on every retry at
    // the boundary and never include an account, project or email in logs.
    if (level > warned || next < limit * (warned - 5) / 100) warned = level;
    return next <= limit && (priority || next <= Math.ceil(limit * 0.9));
  };
}
