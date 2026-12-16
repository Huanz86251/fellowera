import { pageRunLimit, pageTextLimit } from './layout.js';

const startMark = new Set(['beginMarkedContent', 'beginMarkedContentProps']);
const markedItemLimit = pageRunLimit * 3;

export async function readMarkedPageText(page, signal, { disableNormalization = false } = {}) {
  signal.throwIfAborted();
  const reader = page.streamTextContent({ includeMarkedContent: true, disableNormalization }).getReader();
  const items = [];
  const styles = Object.create(null);
  let runs = 0;
  let length = 0;
  let lang = null;
  let ended = false;
  const cancel = () => { void reader.cancel(new Error('Marked PDF text inspection stopped.')).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) { ended = true; return { items, styles, ...(lang && { lang }), limited: false }; }
      lang ??= value.lang;
      Object.assign(styles, value.styles);
      for (const item of value.items) {
        if (item.str) {
          length += item.str.length;
          if (item.str.trim()) runs++;
        }
        if (length > pageTextLimit || runs > pageRunLimit || items.length >= markedItemLimit) {
          return { items, styles, ...(lang && { lang }), limited: true };
        }
        items.push(item);
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!ended) cancel();
    reader.releaseLock();
  }
}

export function markedText(items, limit = pageTextLimit) {
  const occurrences = new Map();
  const frames = [];
  const visible = [];
  let remaining = limit;
  for (const item of items ?? []) {
    if (startMark.has(item.type)) {
      const parent = frames.at(-1);
      const artifact = parent?.artifact || item.tag === 'Artifact';
      const group = !artifact && item.id ? { tag: item.tag, items: [] } : parent?.group;
      if (!artifact && item.id) {
        const previous = occurrences.get(item.id);
        if (previous) previous.push(group);
        else occurrences.set(item.id, [group]);
      }
      frames.push({ artifact, group });
    } else if (item.type === 'endMarkedContent') {
      frames.pop();
    } else if (item.str?.trim()) {
      remaining -= item.str.length;
      if (remaining < 0 || visible.length >= pageRunLimit) return { occurrences, visible, limited: true };
      const scope = frames.at(-1);
      if (!scope?.artifact) {
        visible.push(item);
        scope?.group?.items.push(item);
      }
    }
  }
  return { occurrences, visible, limited: false };
}

export function markedOccurrence(occurrences, id, role) {
  const groups = occurrences.get(id) ?? [];
  if (groups.length === 1) return groups[0];
  // PDF.js shares a page MCID prefix with its Form XObjects. Keep the
  // occurrences separate and only use a collision if its role is unique.
  const exact = groups.filter((group) => group.tag === role);
  return exact.length === 1 && exact[0].items.length ? exact[0] : undefined;
}
