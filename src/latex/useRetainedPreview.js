import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { privateRoomDraft } from './accountLocalDrafts.js';
import { accountRoomBinding } from './accountRoomDraft.js';
import { sameTypesetting } from './project.js';
import { typesettingFingerprint } from './reviewExchange.js';

const maximumPreviewBytes = 32 * 1024 * 1024;

function previewAuthority(session, room, unavailable) {
  const { doc, draft, localDraftAccess } = session;
  if (!session.persistent || !session.retainedPreview || doc.isDestroyed || unavailable ||
      ['opening', 'unavailable', 'deleted'].includes(draft?.snapshot())) return null;
  if (!room) {
    return privateRoomDraft(localDraftAccess) || localDraftAccess?.sharedGuestRoom || localDraftAccess?.sharedLinkCopy ||
      session.cloudCopyRevision || session.cloudCopyReview ? null : 'local';
  }
  const { connection, project } = room;
  const { checkpoint } = connection;
  if (project.sharedAccess || connection.getStatus() !== 'synced' || connection.getIssue() ||
      checkpoint.hasSessionChanged() || checkpoint.getHistoryIssue()) return null;
  const { checkpointOwner, historyId } = checkpoint.getCapability() ?? {};
  return checkpointOwner && historyId ? JSON.stringify([project.id, checkpointOwner, historyId]) : null;
}

async function previewBinding(authority) {
  if (authority === 'local') return authority;
  const [projectId, checkpointOwner, historyId] = JSON.parse(authority);
  const binding = await accountRoomBinding(projectId, { checkpointOwner, historyId });
  return binding && JSON.stringify(binding);
}

function validPdf(pdf) {
  return pdf instanceof Blob && pdf.type === 'application/pdf' && pdf.size > 0 && pdf.size <= maximumPreviewBytes;
}

export function useRetainedPreview(session, project, room, unavailable) {
  const { id, retainedPreview: storage } = session;
  const readAuthority = () => previewAuthority(session, room, unavailable);
  const subscribe = useCallback(listener => {
    const connection = room?.connection;
    const stopDraft = session.draft?.subscribe(listener);
    const stopRoom = connection?.subscribe(listener);
    const stopAdmission = connection?.checkpoint.subscribe(listener);
    return () => { stopDraft?.(); stopRoom?.(); stopAdmission?.(); };
  }, [session.draft, room]);
  const authority = useSyncExternalStore(subscribe, readAuthority, () => null);
  const currentAuthority = useRef(null);
  currentAuthority.current = readAuthority;
  const operation = useRef(null);
  useLayoutEffect(() => {
    if (!authority) return;
    const controller = new AbortController();
    operation.current = { authority, storage, signal: controller.signal };
    return () => { controller.abort(); operation.current = null; };
  }, [authority, storage]);

  const [loaded, setLoaded] = useState(null);
  const current = authority && loaded?.authority === authority && loaded.storage === storage ? loaded : null;
  useEffect(() => {
    if (!authority) return;
    const signal = operation.current?.signal;
    if (!signal) return;
    async function restore() {
      const [binding, record] = await Promise.all([previewBinding(authority), storage.read()]);
      if (!binding || record?.binding !== binding || record.projectId !== id || !validPdf(record.pdf) ||
          !Number.isFinite(record.completedAt) || record.completedAt < 0 || record.completedAt > 8.64e15 ||
          !/^[0-9a-f]{64}$/u.test(record.fingerprint)) return null;
      const { pdf, completedAt, fingerprint, source } = record;
      if (typeof source?.main !== 'string' || typeof source.engine !== 'string') return null;
      const { main, engine, title } = source;
      // A reopened PDF has no live source map or compile proof.
      return { fingerprint, result: { pdf, completedAt, restored: true, project: { main, engine, title, files: {} } } };
    }
    void restore().catch(() => null).then(preview => {
      if (!signal.aborted && currentAuthority.current() === authority) setLoaded({ authority, storage, preview });
    });
  }, [authority, id, storage]);

  const preview = current?.preview;
  const result = preview && preview.result.project.main === project.main ? preview.result : null;
  const [checked, setChecked] = useState(null);
  const checkedPreview = Boolean(preview && checked?.preview === preview);
  const checkedSource = checkedPreview && sameTypesetting(checked.project, project);
  useEffect(() => {
    if (!result || checkedSource) return;
    let active = true;
    void typesettingFingerprint(project).catch(() => null).then(fingerprint => {
      if (active) setChecked({ preview, project, matches: fingerprint === preview.fingerprint });
    });
    return () => { active = false; };
  }, [checkedSource, preview, project, result]);

  const remember = useCallback(build => {
    const active = operation.current;
    if (!authority || active?.authority !== authority || active.storage !== storage) return;
    const { signal } = active;
    const { pdf, completedAt, project } = build;
    async function save() {
      const binding = await previewBinding(authority);
      if (!binding || signal.aborted || currentAuthority.current() !== authority) return;
      const fingerprint = validPdf(pdf) ? await typesettingFingerprint(project) : null;
      if (signal.aborted || currentAuthority.current() !== authority) return;
      const { main, engine, title } = project;
      // A successful build over the cache budget replaces the older preview in this slot.
      const entry = { binding, projectId: id, completedAt,
        ...(fingerprint && { pdf, fingerprint, source: { main, engine, title } }) };
      await storage.write(entry, signal);
    }
    void save().catch(() => {});
  }, [authority, id, storage]);
  return { result, matches: checkedPreview ? checkedSource && checked.matches : null,
    restoring: Boolean(authority && (!current || result && !checkedSource)), remember };
}
