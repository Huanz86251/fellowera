import * as Y from 'yjs';
import { anchorPosition, plainText, projectMap } from './savedContentDigest.js';
import { equalFile } from './versionRecovery.js';

// Presentation only. Identical manuscript content does not prove the Yjs
// history required by proposal anchors or saved compilation attestations.
export function savedProjectContent(doc) {
  // Retain immutable map values by reference, including large binary files.
  // After each edit, only the touched text needs to be materialized again.
  const saved = new Map();
  const checked = new WeakSet();
  for (const name of doc.share.keys()) {
    const map = projectMap(doc, name);
    if (!map) return null;
    const entries = new Map();
    for (const [key, value] of map) {
      if (value instanceof Y.Text) {
        const text = plainText(value);
        if (text === null) return null;
        entries.set(key, { value, text, attributes: value.getAttributes() });
        checked.add(value);
      } else {
        if (value instanceof Y.AbstractType) return null;
        entries.set(key, { value, anchor: name === 'comments' && anchorPosition(doc, value) });
      }
    }
    saved.set(name, entries);
  }

  return {
    invalidate(transaction) {
      for (const type of transaction.changed.keys()) checked.delete(type);
    },
    matches() {
      for (const name of doc.share.keys()) {
        const map = projectMap(doc, name);
        const entries = saved.get(name);
        if (!map || map.size !== (entries?.size ?? 0)) return false;
        for (const [key, value] of map) {
          const before = entries.get(key);
          if (!before || !equalFile(before.value, value)) return false;
          if (value instanceof Y.Text && !checked.has(value)) {
            if (before.text.length !== value.length || before.text !== plainText(value)) return false;
            const attributes = value.getAttributes();
            if (Object.keys(attributes).length !== Object.keys(before.attributes).length ||
                Object.keys(attributes).some(key => !Object.hasOwn(before.attributes, key) ||
                  before.attributes[key] !== attributes[key])) return false;
            checked.add(value);
          }
          if (name === 'comments' && value?.anchor) {
            const current = anchorPosition(doc, value);
            if (current?.type !== before.anchor?.type || current?.index !== before.anchor?.index) return false;
          }
        }
      }
      return true;
    },
  };
}
