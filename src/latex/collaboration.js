import { WebsocketProvider } from 'y-websocket';
import { liveRoomsEnabled, rememberedRoom, validId } from './library.js';

export function relayAddress(input) {
  const url = new URL(input.trim());
  const localhost = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (!(url.protocol === 'wss:' || url.protocol === 'ws:' && localhost && location.protocol === 'http:')
    || url.username || url.password || url.search || url.hash) {
    throw new Error('Enter a wss:// relay address, or ws://localhost for a local relay.');
  }
  return url.href.replace(/\/+$/, '');
}

function roomInvitation(hash) {
  if (!liveRoomsEnabled) return null;
  const fragment = new URLSearchParams(hash.slice(1));
  if (!fragment.has('room')) return null;
  const id = fragment.get('room');
  try {
    if (!validId(id) || fragment.getAll('room').length !== 1 || fragment.getAll('relay').length !== 1) return { invalid: true };
    return { id, server: relayAddress(fragment.get('relay') || '') };
  } catch { return { invalid: true }; }
}

export function readInvite() { return roomInvitation(location.hash); }

export function pastedInvite(value) {
  const input = value.trim();
  if (input.startsWith('#')) return roomInvitation(input);
  try {
    const url = new URL(input);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
      return roomInvitation(url.hash);
    }
  } catch { /* The paste is not an invitation URL. */ }
  return null;
}

export function localInviteAddress(value) {
  const host = new URL(value).hostname.replace(/\.$/, '');
  return !host || host === 'localhost' || host.endsWith('.localhost') || /^127(?:\.\d{1,3}){3}$/.test(host) || host === '[::1]';
}

export function inviteCode(server, room) {
  return '#' + new URLSearchParams({ relay: server, room }).toString();
}

export function inviteLink(server, room) {
  const url = new URL(location.href);
  url.hash = inviteCode(server, room);
  return url.href;
}

export function checkRoomDestination(invitation, active) {
  const saved = rememberedRoom(invitation.id);
  const activeChanged = active?.id === invitation.id && active.server !== invitation.server;
  const savedChanged = saved && saved.server !== invitation.server;
  if (activeChanged || savedChanged) {
    throw Object.assign(new Error('This project already uses a different relay.'), { code: 'room-relay-changed' });
  }
}

export function roomConnectionIssue(failure, t) {
  if (failure.code === 'room-relay-changed') return t(
    '此项目已绑定另一个中继。请打开本机稿件，核对已有的中继地址。',
    'This project already uses a different relay. Open its local draft to check the saved address.');
  if (failure.code === 'room-draft-unavailable') return t(
    '暂时无法打开此房间的本机稿件。可以重试，或返回当前稿件。',
    'The saved room draft could not be opened. Retry or return to your current project.');
  return t('无法加入实时协作。请重试或打开本机副本。', 'Could not join the live room. Try again or open a local copy.');
}

export function connectProject(doc, id, input, name, onChange, { resume = false, captureDraft, restored, unavailable, caughtUp } = {}) {
  if (!liveRoomsEnabled) throw new Error('Live collaboration is unavailable in this release.');
  const server = relayAddress(input);
  const provider = new WebsocketProvider(server, id, doc, { connect: false, disableBc: true });
  const colors = ['#8cdbb6', '#8ac5ef', '#e7b38a', '#c3b2ee', '#f2a0aa'];
  const color = colors[doc.clientID % colors.length];
  provider.awareness.setLocalStateField('user', { name: name.trim().slice(0, 48) || 'Collaborator', color, colorLight: color + '35' });
  let status = 'connecting';
  let reconnecting = resume;
  let pendingCheckpoint = true;
  let closed = false;
  let reportedInterruption = false;
  let before;
  const beforeUpdate = (transaction) => {
    // y-websocket passes the provider as the origin of every incoming document update.
    if (pendingCheckpoint && transaction.origin === provider) before = captureDraft?.();
  };
  const afterUpdate = (transaction) => {
    if (transaction.origin !== provider) return;
    const saved = before?.(transaction);
    before = undefined;
    // A state-vector exchange can apply an empty update before real changes arrive.
    if (saved) {
      pendingCheckpoint = false;
      restored?.(saved);
    }
  };
  doc.on('beforeTransaction', beforeUpdate);
  doc.on('afterTransaction', afterUpdate);
  function report() {
    if (closed) return;
    const peers = [...provider.awareness.getStates()].flatMap(([key, state]) =>
      key !== doc.clientID && typeof state.user?.name === 'string' ? [state.user.name.slice(0, 48)] : []);
    const synced = status === 'connected' && provider.synced;
    onChange({ status: reconnecting && !synced ? 'disconnected' : status, peers, server, synced });
  }
  provider.on('status', ({ status: next }) => { status = next; report(); });
  provider.on('connection-close', () => {
    if (closed) return;
    if (!reportedInterruption && (provider.synced || resume)) {
      reportedInterruption = true;
      unavailable?.();
    }
    reconnecting = true;
    pendingCheckpoint = true;
    status = 'disconnected';
    report();
  });
  provider.on('sync', (synced) => {
    if (synced) {
      // The provider has applied the initial state before reporting sync, including an empty exchange.
      pendingCheckpoint = false;
      reconnecting = false;
      reportedInterruption = false;
      caughtUp?.();
    }
    report();
  });
  provider.awareness.on('change', report);
  provider.connect();
  return { awareness: provider.awareness, close: () => {
    closed = true;
    doc.off('beforeTransaction', beforeUpdate);
    doc.off('afterTransaction', afterUpdate);
    provider.destroy();
  } };
}
