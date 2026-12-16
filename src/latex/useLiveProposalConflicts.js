import { useLayoutEffect, useMemo, useState } from 'react';
import { currentReviewPath, projectMaps } from './project.js';
import { liveProposalConflict } from './liveProposal.js';

export function useLiveProposalConflicts(doc, changes, anchors) {
  const [version, changed] = useState(0);
  useLayoutEffect(() => {
    if (!doc || !changes) return;
    const files = projectMaps(doc).files;
    const watchedPaths = () => new Set(changes.map(change =>
      currentReviewPath(doc, anchors?.[change.id]) ?? change.path));
    let paths = watchedPaths();
    const update = events => {
      if (events.some(event => event.target === files)) {
        // A move changes which path subsequent keystrokes will report.
        paths = watchedPaths();
        changed(n => n + 1);
      } else if (events.some(event => paths.has(event.path[0]))) changed(n => n + 1);
    };
    files.observeDeep(update);
    return () => files.unobserveDeep(update);
  }, [doc, changes, anchors]);
  return useMemo(() => {
    const conflicts = new Map();
    if (doc && !doc.isDestroyed && changes) {
      for (const change of changes) {
        const conflict = liveProposalConflict(doc, change, anchors?.[change.id]);
        if (conflict) conflicts.set(change.id, conflict);
      }
    }
    return conflicts;
  }, [doc, changes, anchors, version]);
}
