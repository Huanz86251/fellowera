// Only for admission and counting. Never substitute a network key for a
// verified client address when forwarding a request. URL supplies the same
// IPv6 parser and canonical serialization in Node and Workers.
export function clientNetworkKey(ip) {
  if (typeof ip !== 'string') return;
  if (!ip.includes(':')) {
    const parts = ip.split('.');
    if (parts.length === 4 && parts.every(part => /^(?:0|[1-9]\d{0,2})$/u.test(part) && Number(part) <= 255)) return ip;
    return;
  }
  if (ip.length > 45 || !/^[a-f0-9:.]+$/iu.test(ip)) return;
  let canonical;
  try { canonical = new URL('https://[' + ip + ']').hostname.slice(1, -1); }
  catch { return; }
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/u.exec(canonical);
  if (mapped) return mapped.slice(1).flatMap(hex => [parseInt(hex, 16) >> 8, parseInt(hex, 16) & 255]).join('.');
  const [left, right] = canonical.split('::');
  const prefix = left ? left.split(':') : [];
  const suffix = right ? right.split(':') : [];
  const words = [...prefix, ...Array(8 - prefix.length - suffix.length).fill('0'), ...suffix];
  const network = new URL('https://[' + words.slice(0, 4).join(':') + '::]').hostname.slice(1, -1);
  return network + '/64';
}
