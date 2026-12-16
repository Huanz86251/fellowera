import { createHash } from 'node:crypto';

export function combineLatexQuotaUsage(source, objects) {
  const byProject = new Map(objects.projects.map(project => [project.projectId, project]));
  const combine = (inline, allocated) => ({ currentBytes: inline.currentBytes + allocated.currentBytes,
    historyBytes: inline.historyBytes + allocated.historyBytes, workingBytes: inline.workingBytes + allocated.workingBytes,
    totalBytes: inline.totalBytes + allocated.totalBytes });
  const projects = source.projects.map(({ projectId, revision, logicalDigest, ...inline }) => {
    const allocated = byProject.get(projectId);
    return { id: projectId, revision, logicalDigest, ...combine(inline, allocated), unrootedBytes: allocated.unrootedBytes };
  });
  const { detachedPendingBytes, detachedExpiredBytes, pendingReleaseBytes, unrootedBytes, releaseCoverage } = objects;
  const ledgerDigest = createHash('sha256').update(JSON.stringify([source.ledgerDigest, objects.ledgerDigest])).digest('hex');
  return { ...combine(source, objects), detachedPendingBytes, detachedExpiredBytes, pendingReleaseBytes, unrootedBytes,
    releaseCoverage, ledgerDigest, projects };
}

export function lifecycleInventory(account) {
  return { unionBytes: account.totalBytes, ledgerDigest: account.ledgerDigest,
    projects: account.projects.filter(project => project.revision > 0).map(({ id, revision, currentBytes, logicalDigest }) =>
      ({ id, revision, headBytes: currentBytes, logicalDigest })) };
}
