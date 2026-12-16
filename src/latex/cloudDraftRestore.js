import { equalSnapshots, snapshot as yjsSnapshot } from 'yjs';
import { nativeTableSourceBounds } from './nativeTables.js';
import { snapshot, texFile } from './project.js';
import { isCloudRestorableSource } from './versionRecovery.js';

// Match current opaque and older inline worksheet markers, even without a readable recipe.
const worksheetMarker = /^[ \t]*% (?:FellowEra worksheet(?:-id)?|Strata worksheet)[ \t][^\r\n]*(?:\r?\n|$)/gmu;

function worksheetRanges(source) {
  const markers = [...source.matchAll(worksheetMarker)];
  if (!markers.length) return [];
  const tables = new Map(nativeTableSourceBounds(source).map(({ from, to }) => [from, to]));
  const ranges = [];
  for (const marker of markers) {
    let tableStart = marker.index + marker[0].length;
    while (source[tableStart] === ' ' || source[tableStart] === '\t') tableStart++;
    const to = tables.get(tableStart);
    if (to === undefined) return null;
    ranges.push({ from: marker.index, to });
  }
  return ranges;
}

function keepsWorksheets({ path, text, value, patches }) {
  if (!texFile(path)) return true;
  const before = worksheetRanges(text), after = worksheetRanges(value);
  return before && after && before.length === after.length && before.every(({ from, to }, index) => {
    const next = after[index];
    return text.slice(from, to) === value.slice(next.from, next.to) &&
      patches.every(patch => patch.from >= to || patch.to <= from);
  });
}

function restorablePlan(plan, current) {
  return plan.current === current && plan.main === current.main && !Object.keys(plan.settings).length &&
    !plan.reviewActions?.length && !plan.reviewAnchors?.length && !plan.worksheetBindings && !plan.withheldWorksheetBindings &&
    plan.changes.length > 0 && plan.changes.every(({ path, text, value, patches }) =>
      text === current.files[path] && text !== value && isCloudRestorableSource(path, value, text) && patches?.length > 0);
}

function ready(doc) {
  return !doc.isDestroyed && !doc.store.pendingStructs && !doc.store.pendingDs;
}

function restoreError(code, cause) {
  return Object.assign(new Error(code, { cause }), { code });
}

export async function prepareCloudDraftRestore(doc, { readCurrent, recheck, checkpoint, synchronize, apply, signal }) {
  signal.throwIfAborted();
  const revision = readCurrent();
  if (!Number.isSafeInteger(revision) || revision < 1 || !ready(doc)) return null;
  const current = snapshot(doc);
  // A delete can leave the state vector unchanged. Pin both the vector and the complete deletion set.
  const baseline = yjsSnapshot(doc);
  const unchanged = () => ready(doc) && readCurrent() === revision && equalSnapshots(baseline, yjsSnapshot(doc));

  async function recheckVersion(signal) {
    const proof = await recheck(signal);
    signal.throwIfAborted();
    return proof?.headRevision === revision && unchanged();
  }

  if (!await recheckVersion(signal)) return null;
  return {
    current,
    async restore(plan, signal) {
      signal.throwIfAborted();
      const canApply = () => !signal.aborted && unchanged();
      if (!canApply() || !restorablePlan(plan, current)) return false;
      if (!plan.changes.every(keepsWorksheets)) throw restoreError('saved-version-restore-worksheet');
      let saved;
      try { saved = await checkpoint(current, signal); }
      catch (error) {
        signal.throwIfAborted();
        throw restoreError('saved-version-restore-recovery-point', error);
      }
      signal.throwIfAborted();
      if (!canApply()) return false;
      if (!saved) throw restoreError('saved-version-restore-recovery-point');
      if (!await recheckVersion(signal)) return false;
      // The saved head can remain unchanged while live edits are still in flight.
      // Ask for the room delta before the last full snapshot check.
      const synchronized = await synchronize(signal);
      signal.throwIfAborted();
      return synchronized && canApply() && apply(plan, signal, canApply);
    },
  };
}
