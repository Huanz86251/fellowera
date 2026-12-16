import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { accountRoomBinding } from './accountRoomDraft.js';
import { compiledPdfFile, resolveSourceRange } from './project.js';

function savedWorksheetScope(room) {
  if (!room) return null;
  const { project, connection, saver } = room;
  const { checkpoint } = connection;
  const capability = checkpoint.getCapability();
  const { status, revision, available } = saver.getState();
  if (project.sharedAccess || !['owner', 'editor'].includes(project.role) || connection.getStatus() !== 'synced' ||
      checkpoint.hasSessionChanged() || checkpoint.getHistoryIssue() || !capability?.checkpointOwner ||
      status !== 'saved' || available === false || !Number.isSafeInteger(revision) || revision < Math.max(1, capability.revision)) return null;
  return { capability, revision };
}

function stillSaved(room, saved) {
  const current = savedWorksheetScope(room);
  return current?.capability === saved?.capability && current?.revision === saved?.revision;
}

async function storageScope(room, saved) {
  const binding = await accountRoomBinding(room.project.id, saved.capability);
  return binding && JSON.stringify([binding.origin, binding.projectId, binding.ownerDigest, binding.historyId, saved.revision]);
}

function worksheetKey(note) {
  return JSON.stringify([note.manuscript.anchor, note.identity]);
}

function canLocate(doc, files, note) {
  return !doc.isDestroyed && !doc.store.pendingStructs && !doc.store.pendingDs &&
    note.evidence.source?.kind === 'workbook' && Boolean(resolveSourceRange(doc, files, note.manuscript.anchor));
}

function orderedRecords(notes) {
  return notes.sort((a, b) => b.target.rectangles[0][3] - a.target.rectangles[0][3] ||
    a.target.rectangles[0][0] - b.target.rectangles[0][0]);
}

export function useWorksheetPageEvidence({ session, doc, files, room, build, fresh, notes, loadEvidence }) {
  const captures = useRef(new WeakMap());
  const [restored, setRestored] = useState(null);
  const restoreGeneration = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const subscribe = useCallback((onChange) => {
    if (!room) return () => {};
    const { connection, saver } = room;
    const stop = [connection.subscribe(onChange), connection.checkpoint.subscribe(onChange), saver.subscribe(onChange)];
    return () => stop.forEach((unsubscribe) => unsubscribe());
  }, [room]);
  const revision = useSyncExternalStore(subscribe, () => savedWorksheetScope(room)?.revision ?? null);
  const capability = useSyncExternalStore(subscribe, () => room?.connection.checkpoint.getCapability() ?? null);

  useEffect(() => {
    if (!session.persistent || !room || !capability?.historyId || revision === null || !fresh || !build?.pdf) return;
    const saved = { capability, revision };
    const generation = restoreGeneration.current;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const scope = await storageScope(room, saved);
      if (!scope || signal.aborted || !stillSaved(room, saved)) return;
      const entries = (await session.readWorksheetEvidence(scope)).filter(({ note }) => canLocate(doc, files, note));
      if (!entries.length || signal.aborted || !stillSaved(room, saved)) return;
      const { prepareLatexPublication } = await loadEvidence(signal);
      const prepared = await prepareLatexPublication({ build, file: compiledPdfFile(build), doc, files,
        notes: entries.map(({ note }) => ({ ...note, target: { ...note.target, documentId: doc.guid } })),
      }, signal);
      if (!signal.aborted && generation === restoreGeneration.current && stillSaved(room, saved)) setRestored({ room, build, revision, capability, scope,
        notes: prepared.notes.filter((note) => !note.historical && note.target.rectangles?.length),
      });
    })().catch(() => {});
    return () => controller.abort();
  }, [session, doc, files, room, build, fresh, revision, capability, loadEvidence, refresh]);

  function recordsForPage(page) {
    const found = new Map();
    const matches = (note) => note.target.page === page && canLocate(doc, files, note);
    if (restored && restored.room === room && restored.build === build && stillSaved(room, restored)) {
      for (const note of restored.notes) if (matches(note)) found.set(worksheetKey(note), note);
    }
    for (const note of notes) {
      const capture = captures.current.get(note.target);
      if (capture && capture.build === build && capture.room === room && (!room || stillSaved(room, capture.saved)) && matches(note)) {
        found.set(worksheetKey(note), note);
      }
    }
    return orderedRecords([...found.values()]);
  }

  async function remember(note, signal) {
    const { target } = note;
    if (signal.aborted || target.kind !== 'pdf' || target.documentId !== doc.guid || !target.quote ||
        !target.rectangles?.length || !canLocate(doc, files, note)) return;
    const saved = savedWorksheetScope(room);
    if (room && !saved) return;
    const capture = { build, room, saved };
    captures.current.set(target, capture);
    if (!room || !saved.capability.historyId) return;
    if (!session.persistent) throw new Error('Local project storage is unavailable.');
    capture.write = (async () => {
      const scope = await storageScope(room, saved);
      if (!scope || signal.aborted || !stillSaved(room, saved)) return null;
      await session.saveWorksheetEvidence({ scope, key: worksheetKey(note), note });
      return scope;
    })();
    await capture.write;
  }

  async function remove(note) {
    const captured = await captures.current.get(note.target)?.write?.catch(() => null);
    const restoredNote = restored?.notes.find(({ id }) => id === note.id);
    const scope = captured ?? (restoredNote && restored.scope);
    if (!scope) return;
    await session.removeWorksheetEvidence(scope, note.id);
    const key = worksheetKey(note);
    restoreGeneration.current++;
    setRestored((current) => current && { ...current, notes: current.notes.filter((entry) => worksheetKey(entry) !== key) });
    setRefresh(restoreGeneration.current);
  }

  return { recordsForPage, remember, remove };
}
