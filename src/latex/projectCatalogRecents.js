import { accountApiUrl, isAccountProjectCatalogCursor } from './accountEndpoint.js';
import { isLocalDraftOwner } from './accountLocalDrafts.js';
import { sha256 } from './reviewExchange.js';

const keyPrefix = 'fellowera-latex-project-recents-v1:';
const recentLimit = 200;
const storedLengthLimit = recentLimit * 96;
const hashPattern = /^[0-9a-f]{64}$/u;
const encoder = new TextEncoder();

function hashScope(parts) {
  return sha256(encoder.encode(JSON.stringify(parts)));
}

async function storageKey(recentOwner) {
  const origin = new URL(accountApiUrl('/api/latex/projects'), globalThis.location?.origin).origin;
  return keyPrefix + await hashScope([origin, recentOwner]);
}

function validTimestamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
}

function storedRecents(key) {
  const raw = localStorage.getItem(key);
  if (!raw || raw.length > storedLengthLimit) return new Map();
  let entries;
  try { entries = JSON.parse(raw); }
  catch { return new Map(); }
  if (!Array.isArray(entries)) return new Map();
  return new Map(entries.slice(0, recentLimit).filter(entry => Array.isArray(entry) && entry.length === 2 &&
    typeof entry[0] === 'string' && hashPattern.test(entry[0]) && validTimestamp(entry[1])));
}

export async function rememberProjectOpened(recentOwner, projectId) {
  if (!isLocalDraftOwner(recentOwner) || !isAccountProjectCatalogCursor(projectId)) return false;
  const openedAt = Date.now();
  if (!validTimestamp(openedAt)) return false;
  try {
    const key = await storageKey(recentOwner);
    const projectHash = await hashScope([key, projectId]);
    function remember() {
      const recents = storedRecents(key);
      const entry = [projectHash, Math.max(openedAt, recents.get(projectHash) ?? 0)];
      recents.delete(projectHash);
      const newest = [entry, ...recents].sort((left, right) => right[1] - left[1]).slice(0, recentLimit);
      localStorage.setItem(key, JSON.stringify(newest));
      return true;
    }
    // Use a browser lock to serialize updates across tabs when available.
    // Keep the fallback read and write in one synchronous turn.
    const locks = globalThis.navigator?.locks;
    if (locks?.request) return await locks.request(key, remember);
    return remember();
  } catch {
    return false;
  }
}

export async function readProjectRecents(recentOwner, projectIds) {
  if (!isLocalDraftOwner(recentOwner)) return new Map();
  try {
    const ids = [...new Set(projectIds)].filter(isAccountProjectCatalogCursor);
    if (!ids.length) return new Map();
    const key = await storageKey(recentOwner);
    const recents = storedRecents(key);
    if (!recents.size) return new Map();
    const entries = await Promise.all(ids.map(async id => [id, recents.get(await hashScope([key, id]))]));
    return new Map(entries.filter(([, openedAt]) => openedAt !== undefined));
  } catch {
    return new Map();
  }
}
