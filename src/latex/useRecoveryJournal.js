import { fileMapType } from './projectFiles.js';
import { useCallback, useEffect } from 'react';
import { captureReviewAnchors, exportReviews, newId, projectMaps, snapshot } from './project.js';
import { versionEvidenceFields } from './local-version-evidence.js';
import { overlappingRoomDraft, sameRevision, sameVersionWorksheetBindings } from './versionRecovery.js';
import { captureWorksheetBindings, worksheetBindings } from './worksheetBindings.js';

async function saveRecoveryPoint(session, planEvidence, reason, detail, project = snapshot(session.doc),
  { reviews, overlapFiles, roomOverlapRanges, evidence, worksheetBindings: capturedBindings } = {}) {
  if (!session.persistent || !project.main || session.doc.isDestroyed) return;
  const linkedWorksheets = capturedBindings ?? captureWorksheetBindings(session.doc, project.files);
  const current = reviews == null && sameRevision(project, snapshot(session.doc));
  const comments = reviews ?? (current ? exportReviews(session.doc) : []);
  const deletedPaths = reason === 'before-delete' && current
    ? Object.keys(project.files).filter(path => path === detail || path.startsWith(detail + '/')) : [];
  const reviewAnchors = deletedPaths.length ? captureReviewAnchors(session.doc, new Set(deletedPaths)) : [];
  const entry = { id: newId(), time: Date.now(), reason, detail, ...project, comments, overlapFiles, roomOverlapRanges,
    ...(Object.keys(linkedWorksheets).length && { worksheetBindings: linkedWorksheets }),
    ...(reviewAnchors.length && { reviewAnchors }) };
  if (reason === 'before-restore' && !evidence) evidence = planEvidence?.(project);
  if (evidence) Object.assign(entry, await versionEvidenceFields(evidence));
  if (!session.doc.isDestroyed) return session.saveRecovery(entry);
}

export function saveRoomDraft(session, originals) {
  if (!originals) return saveRecoveryPoint(session, undefined, 'before-room-sync');
  const project = snapshot(session.doc);
  for (const [path, source] of originals) project.files[path] = source;
  return saveRecoveryPoint(session, undefined, 'before-room-sync', undefined, project,
    { reviews: exportReviews(session.doc) });
}

export function captureRoomDraft(session, base, planEvidence) {
  if (!session.persistent) return;
  const { doc } = session;
  const draft = snapshot(doc);
  if (!draft.main) return;
  const { files, settings, comments, commentReplies } = projectMaps(doc);
  const links = worksheetBindings(doc);
  const folders = doc.getMap('folders');
  const bindings = captureWorksheetBindings(doc, draft.files);
  const reviews = exportReviews(doc);
  const evidence = planEvidence?.(draft);
  return ({ changedParentTypes }) => {
    const linksChanged = changedParentTypes.has(links);
    const current = (linksChanged || changedParentTypes.has(fileMapType(files)) || changedParentTypes.has(settings) || changedParentTypes.has(folders)) && snapshot(doc);
    const sourceChanged = current && !sameRevision(draft, current);
    const bindingsChanged = linksChanged && !sourceChanged &&
      !sameVersionWorksheetBindings(bindings, captureWorksheetBindings(doc, current.files));
    const reviewsChanged = (changedParentTypes.has(comments) || changedParentTypes.has(commentReplies))
      && JSON.stringify(reviews) !== JSON.stringify(exportReviews(doc));
    if (sourceChanged || bindingsChanged || reviewsChanged) {
      const overlap = sourceChanged && base?.files ? overlappingRoomDraft(base.files, draft.files, current.files) : { overlapFiles: [] };
      return saveRecoveryPoint(session, planEvidence, 'before-room-sync', undefined, draft,
        { reviews, ...overlap, evidence, worksheetBindings: bindings });
    }
  };
}

export function useRecoveryJournal(session, build, planEvidence) {
  const checkpoint = useCallback((reason, detail, project, options) =>
    saveRecoveryPoint(session, planEvidence, reason, detail, project, options), [session, planEvidence]);
  const capture = useCallback(base => captureRoomDraft(session, base, planEvidence), [session, planEvidence]);

  useEffect(() => {
    if (!session.persistent) return;
    const { doc } = session;
    const { files, settings } = projectMaps(doc);
    const links = worksheetBindings(doc);
    const folders = doc.getMap('folders');
    let quiet, deadline;
    let pending = false;
    function flush() {
      clearTimeout(quiet);
      clearTimeout(deadline);
      if (!pending) return;
      pending = false;
      void checkpoint('draft').catch(() => {});
    }
    function changed(_update, _origin, _doc, transaction) {
      if (!transaction.changedParentTypes.has(fileMapType(files)) && !transaction.changedParentTypes.has(settings) &&
          !transaction.changedParentTypes.has(links) && !transaction.changedParentTypes.has(folders)) return;
      if (!pending) deadline = setTimeout(flush, 90_000);
      pending = true;
      clearTimeout(quiet);
      quiet = setTimeout(flush, 20_000);
    }
    const hidden = () => { if (document.hidden) flush(); };
    void checkpoint('opened').catch(() => {});
    doc.on('update', changed);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      doc.off('update', changed);
      document.removeEventListener('visibilitychange', hidden);
      flush();
    };
  }, [session, checkpoint]);

  useEffect(() => {
    if (build) void checkpoint('compiled', undefined, build.project, { worksheetBindings: build.worksheetBindings }).catch(() => {});
  }, [build, checkpoint]);
  return { checkpoint, captureRoomDraft: capture };
}
