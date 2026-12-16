import * as Y from 'yjs';

// Keep transient selections out of the document and y-websocket's automatic
// awareness rebroadcast. A member's identity comes from the room roster.
const colors = ['#216c66', '#7847ad', '#325fc0', '#ae4d35', '#9a386b', '#75591e'];
function memberColor(id) {
  let index = 0;
  for (const letter of id) index = (index * 31 + letter.charCodeAt(0)) >>> 0;
  return colors[index % colors.length];
}

function validId(id) {
  return Number.isSafeInteger(id?.client) && id.client >= 0 && Number.isSafeInteger(id.clock) && id.clock >= 0;
}

function validPosition(pos) {
  return validId(pos?.type) && pos.tname == null && (pos.item == null || validId(pos.item)) &&
    (pos.assoc === 0 || pos.assoc === -1);
}

export function createRoomCursors(doc, checkpoint) {
  const listeners = new Set();
  const states = new Map();
  const expiry = new Map();
  let local = {};
  let nextSend = 0;
  let timer;
  let roster;
  let sent = false;

  function remove(id) {
    clearTimeout(expiry.get(id));
    expiry.delete(id);
    if (states.delete(id)) for (const listener of listeners) listener({ added: [], updated: [], removed: [id] });
  }

  function queue() {
    clearTimeout(timer);
    if (!local || !roster || roster.members.length < 2) return;
    const cursor = globalThis.document?.hidden ? null : local.cursor;
    if (!cursor && !sent) return;
    const wait = nextSend - performance.now();
    if (wait > 0) {
      timer = setTimeout(queue, Math.ceil(wait));
      return;
    }
    const published = checkpoint.sendCursor(cursor ? {
      anchor: Y.relativePositionToJSON(cursor.anchor), head: Y.relativePositionToJSON(cursor.head),
    } : null);
    nextSend = performance.now() + 110;
    if (published) sent = Boolean(cursor);
    if (cursor || sent) timer = setTimeout(queue, published ? 15_000 : 1_000);
  }

  function refresh() {
    roster = checkpoint.getPresence();
    for (const id of states.keys()) if (!roster?.members.some(member => member.id === id)) remove(id);
    if (!roster || roster.members.length < 2) sent = false;
    queue();
  }

  const unsubscribe = checkpoint.subscribePresence(refresh);
  globalThis.document?.addEventListener('visibilitychange', queue);
  refresh();
  return {
    doc,
    getLocalState: () => local,
    getStates: () => states,
    setLocalStateField(key, value) {
      if (!local || key !== 'cursor') return;
      local.cursor = value;
      queue();
    },
    on(event, listener) { if (event === 'change') listeners.add(listener); },
    off(event, listener) { if (event === 'change') listeners.delete(listener); },
    receive({ memberId, cursor }) {
      if (!local || !roster || memberId === roster.selfId) return;
      const member = roster.members.find(person => person.id === memberId);
      if (!member) return;
      if (cursor === null) return remove(memberId);
      if (!validPosition(cursor?.anchor) || !validPosition(cursor.head)) return;
      const anchor = Y.createRelativePositionFromJSON(cursor.anchor);
      const head = Y.createRelativePositionFromJSON(cursor.head);
      if (anchor.type.client !== head.type.client || anchor.type.clock !== head.type.clock) return;
      const previous = states.get(memberId);
      const name = member.displayName || member.id.slice(0, 8);
      clearTimeout(expiry.get(memberId));
      expiry.set(memberId, setTimeout(() => remove(memberId), 35_000));
      if (previous?.user.name === name && Y.compareRelativePositions(previous.cursor.anchor, anchor) &&
        Y.compareRelativePositions(previous.cursor.head, head)) return;
      states.set(memberId, { cursor: { anchor, head }, user: { name, color: memberColor(memberId) } });
      const change = { added: previous ? [] : [memberId], updated: previous ? [memberId] : [], removed: [] };
      for (const listener of listeners) listener(change);
    },
    destroy() {
      unsubscribe();
      globalThis.document?.removeEventListener('visibilitychange', queue);
      local = null;
      clearTimeout(timer);
      for (const id of states.keys()) remove(id);
      listeners.clear();
    },
  };
}
