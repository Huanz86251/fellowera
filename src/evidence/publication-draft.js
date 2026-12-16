import { evidenceDocumentId } from './evidence-archive.js';

const empty = Object.freeze([]);

export function createPublicationDraft(initial = empty) {
  let notes = initial;
  const listeners = new Set();
  const saves = new Set();
  function update(next) {
    notes = next;
    for (const listener of listeners) listener();
  }
  return {
    snapshot: () => notes,
    track(save) {
      const pending = Promise.resolve().then(save);
      saves.add(pending);
      return pending.finally(() => saves.delete(pending));
    },
    pending: () => saves.size ? Promise.allSettled(saves) : null,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attach(note) {
      const key = JSON.stringify([note.target.revision, note.target.page, note.target.rectangles, note.identity]);
      const stored = notes.find((entry) => entry.key === key && entry.manuscript?.main === note.manuscript?.main);
      const entry = { ...note, id: stored?.id ?? note.id ?? evidenceDocumentId(), key };
      update(stored ? notes.map((item) => item === stored ? entry : item) : [...notes, entry]);
      return entry;
    },
    remove(id) { update(notes.filter((note) => note.id !== id)); },
  };
}
