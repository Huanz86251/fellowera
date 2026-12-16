// BitTorrent magnet parameters are defined by BEP 9. Recognize v1, v2 and hybrid topics.
const v1Topic = /^urn:btih:([0-9a-f]{40}|[a-z2-7]{32})$/i;
const v2Topic = /^urn:btmh:(1220[0-9a-f]{64})$/i;
const sourceTypes = ['ws', 'as', 'xs'];

function httpSource(value) {
  if (!/^https?:\/\//i.test(value) || /[\s\x00-\x1f\x7f]/.test(value)) return false;
  try { return Boolean(new URL(value).hostname); } catch { return false; }
}

export function parseMagnetLink(input) {
  const address = input.trim();
  if (address.length > 32_768 || !/^magnet:\?/i.test(address) ||
      /[\s#\x00-\x1f\x7f]|%(?![0-9a-f]{2})/i.test(address)) return null;

  const query = new URLSearchParams(address.slice('magnet:?'.length));
  const topics = new Set();
  for (const value of query.getAll('xt')) {
    const v1 = v1Topic.exec(value)?.[1];
    const v2 = v2Topic.exec(value)?.[1];
    if (v1) topics.add('urn:btih:' + (v1.length === 40 ? v1.toLowerCase() : v1.toUpperCase()));
    if (v2) topics.add('urn:btmh:' + v2.toLowerCase());
  }
  if (!topics.size) return null;

  const sources = [];
  for (const kind of sourceTypes) {
    for (const url of new Set(query.getAll(kind))) {
      if (httpSource(url)) sources.push({ kind, url });
    }
  }
  return {
    address,
    name: query.get('dn') || '',
    topics: [...topics],
    trackers: [...new Set(query.getAll('tr').filter(Boolean))],
    sources,
  };
}
