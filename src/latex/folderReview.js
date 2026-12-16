import { changedVersionFiles } from './versionRecovery.js';

export function folderReviewInputs(previous, disk, current, { usePrevious = false, linkId = null, external = false } = {}) {
  const sharedPaths = previous ? Object.keys(disk.files).filter((path) => Object.hasOwn(previous.files, path)).length : 0;
  const sameLink = linkId && previous?.linkId === linkId;
  const otherLink = linkId && previous?.linkId && !sameLink;
  const canMatch = !external && !otherLink;
  const unchanged = canMatch && previous && previous.name === disk.title && !changedVersionFiles(previous.files, disk.files).length;
  const canConfirm = canMatch && previous && (linkId || sharedPaths > 0);
  const tracked = Boolean(sameLink || unchanged || usePrevious && canConfirm);
  const files = tracked ? previous.files : {};
  const heldMain = Object.hasOwn(files, current.main) && !Object.hasOwn(disk.files, current.main) ? current.main : null;
  return {
    base: { files },
    incoming: { files: heldMain ? { ...disk.files, [heldMain]: files[heldMain] } : disk.files },
    disk, previous, tracked, heldMain, linkId, external,
    needsIdentity: Boolean(canConfirm && !sameLink && !unchanged),
  };
}

export function folderReviewBaseline(comparison, proposal, decisions) {
  const { base, disk, previous, heldMain, tracked, linkId, external } = comparison;
  if (external || previous && !tracked && !linkId) return null;
  const rowsByPath = new Map();
  for (const row of proposal.rows) {
    if (!rowsByPath.has(row.path)) rowsByPath.set(row.path, []);
    rowsByPath.get(row.path).push(row);
  }
  const observed = new Map(Object.entries(base.files));
  for (const path of new Set([...observed.keys(), ...Object.keys(disk.files)])) {
    if (path === heldMain) continue;
    const rows = rowsByPath.get(path) || [];
    if (rows.some(({ id }) => !decisions.has(id))) {
      if (rows[0].kind === 'text') {
        let source = base.files[path];
        for (const row of rows.slice().reverse()) {
          if (decisions.has(row.id)) source = source.slice(0, row.originalFrom) + row.proposed + source.slice(row.originalTo);
        }
        observed.set(path, source);
      }
      continue;
    }
    if (Object.hasOwn(disk.files, path)) observed.set(path, disk.files[path]);
    else observed.delete(path);
  }
  const files = Object.fromEntries(observed);
  if (previous?.name === disk.title && (previous.linkId ?? null) === linkId
    && !changedVersionFiles(previous.files, files).length) return null;
  return { name: disk.title, files, ...(linkId ? { linkId } : {}) };
}
