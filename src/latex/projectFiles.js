import * as Y from 'yjs';
import { storedProjectPath } from './projectPaths.js';

const pathAttribute = 'strata-file-path';
const views = new WeakMap();

// A Y.Text belongs to the map item that first integrated it. Deleting that item
// also deletes every character a disconnected peer still addresses. Rename the
// text in place and project the stable storage slots into the current file tree.
function originalPath(slot) {
  return slot.replace(/^\0\d+:\d+\//u, '');
}

function currentPath(slot, attribute) {
  if (attribute) {
    try { return storedProjectPath(attribute.path ?? attribute); } catch { /* Ignore malformed metadata. */ }
  }
  return originalPath(slot);
}

function pathIndex(raw) {
  const slots = new Map();
  const claimed = new Map();
  const duplicates = [];
  for (const [slot, value] of raw) {
    const attribute = value instanceof Y.Text && value.getAttribute(pathAttribute);
    const path = currentPath(slot, attribute);
    const key = path.toLowerCase();
    const other = claimed.get(key);
    // Prefer a renamed main document over a concurrent move or creation.
    // Break other ties by stable slot, independent of update delivery order.
    const main = attribute?.main === true;
    if (other && (main === other.main ? slot > other.slot : other.main)) {
      duplicates.push(slot);
      continue;
    }
    if (other) {
      slots.delete(other.path);
      duplicates.push(other.slot);
    }
    claimed.set(key, { path, slot, main });
    slots.set(path, slot);
  }
  for (const slot of duplicates.sort()) {
    let path = originalPath(slot);
    if (claimed.has(path.toLowerCase())) {
      const { client, clock } = raw._map.get(slot).id;
      const suffix = /\.[^./]{1,16}$/u.exec(path)?.[0] ?? '';
      const prefix = 'recovered-' + client + '-' + clock;
      path = prefix + suffix;
      for (let n = 2; claimed.has(path.toLowerCase()); n++) path = prefix + '-' + n + suffix;
    }
    slots.set(path, slot);
    claimed.set(path.toLowerCase(), { path, slot });
  }
  return slots;
}

class ProjectFiles {
  constructor(doc) {
    this.doc = doc;
    this.raw = doc.getMap('files');
    this.listeners = new Map();
    this.deepListeners = new Map();
    doc.on('beforeObserverCalls', transaction => {
      for (const [type, keys] of transaction.changed) {
        if (type === this.raw || keys.has(pathAttribute)) {
          this.index = null;
          break;
        }
      }
    });
  }

  slots() { return this.index ??= pathIndex(this.raw); }
  get size() { return this.raw.size; }
  has(path) { return this.slots().has(path); }
  get(path) {
    const slot = this.slots().get(path);
    return slot === undefined ? undefined : this.raw.get(slot);
  }
  keys() { return this.slots().keys(); }
  *values() { for (const slot of this.slots().values()) yield this.raw.get(slot); }
  *entries() { for (const [path, slot] of this.slots()) yield [path, this.raw.get(slot)]; }
  [Symbol.iterator]() { return this.entries(); }
  forEach(visit) { for (const [path, value] of this) visit(value, path, this); }

  // Batch writes use the original index for all distinct paths.
  setMany(entries) {
    const slots = this.slots();
    for (const [path, value] of entries) this.set(path, value, slots);
  }

  set(path, value, slots = this.slots()) {
    const existing = slots.get(path);
    // Reusing a moved file's original name must allocate a distinct map item.
    // An internal key can never be supplied as a project path.
    const slot = this.raw.has(path) && existing !== path
      ? '\0' + this.doc.clientID + ':' + Y.getState(this.doc.store, this.doc.clientID) + '/' + path : path;
    this.doc.transact(() => {
      if (existing !== undefined && existing !== slot) this.raw.delete(existing);
      this.raw.set(slot, value);
      this.index = null;
    });
    return value;
  }

  delete(path) {
    const slot = this.slots().get(path);
    if (slot === undefined) return;
    this.index = null;
    this.raw.delete(slot);
  }

  // A previous conflict may have placed one file at a fallback path. Preserve
  // that path if the winner is now about to vacate the contested destination.
  pinRecoveredPaths() {
    for (const [path, slot] of this.slots()) {
      const value = this.raw.get(slot);
      if (value instanceof Y.Text && currentPath(slot, value.getAttribute(pathAttribute)) !== path) {
        this.moveText(value, path, false);
      }
    }
  }

  moveText(text, path, main) {
    text.setAttribute(pathAttribute, main ? { path, main } : path);
    this.index = null;
  }

  subscribe(listener, deep) {
    const listeners = deep ? this.deepListeners : this.listeners;
    if (listeners.has(listener)) return;
    let before = this.slots();
    const observe = (events, transaction) => {
      const projected = [];
      if (events.some(event => event.target === this.raw || event.keysChanged?.has(pathAttribute))) {
        const after = this.slots();
        const keysChanged = new Set();
        const changed = transaction.changed.get(this.raw);
        for (const [path, slot] of before) if (slot !== after.get(path) || changed?.has(slot)) keysChanged.add(path);
        for (const [path, slot] of after) if (slot !== before.get(path)) keysChanged.add(path);
        before = after;
        if (keysChanged.size) projected.push({ keysChanged, target: this, path: [], transaction });
      }
      if (deep) {
        for (const event of events) {
          if (event.target === this.raw) continue;
          const [slot, ...rest] = event.path;
          const path = projectSlotPath(this.doc, slot);
          projected.push(path === slot ? event : Object.create(event, { path: { value: [path, ...rest] } }));
        }
      }
      if (projected.length) listener(deep ? projected : projected[0], transaction);
    };
    listeners.set(listener, observe);
    this.raw.observeDeep(observe);
  }

  unsubscribe(listener, listeners) {
    const handler = listeners.get(listener);
    if (handler) this.raw.unobserveDeep(handler);
    listeners.delete(listener);
  }

  observe(listener) { this.subscribe(listener, false); }
  unobserve(listener) { this.unsubscribe(listener, this.listeners); }
  observeDeep(listener) { this.subscribe(listener, true); }
  unobserveDeep(listener) { this.unsubscribe(listener, this.deepListeners); }
}

export function projectFiles(doc) {
  if (!views.has(doc)) views.set(doc, new ProjectFiles(doc));
  return views.get(doc);
}

export function projectSlotPath(doc, slot) {
  const files = projectFiles(doc);
  const expected = currentPath(slot, files.raw.get(slot)?.getAttribute?.(pathAttribute));
  if (files.slots().get(expected) === slot) return expected;
  for (const [path, key] of files.slots()) if (key === slot) return path;
  return null;
}

export function projectFilePath(doc, text) {
  if (!(text instanceof Y.Text) || text.doc !== doc || text._item?.deleted) return null;
  // Opening a freshly decoded root replaces its abstract parent with the
  // concrete Y.Map. Read the text's parent only after that conversion.
  const files = projectFiles(doc);
  if (text.parent !== files.raw) return null;
  return projectSlotPath(doc, text._item.parentSub);
}

export function fileAssignment(files, path) {
  if (!(files instanceof ProjectFiles)) return files._map.get(path);
  return files.raw._map.get(files.slots().get(path) ?? path);
}

export function fileMapType(type) {
  return type instanceof ProjectFiles ? type.raw : type;
}
