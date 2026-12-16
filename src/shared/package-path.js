export function packageTarget(path, target) {
  if (!target || /^[a-z]+:/i.test(target) || target.includes('\\')) return null;
  const parts = target.startsWith('/') ? [] : path.split('/').slice(0, -1);
  for (const entry of target.split('/')) {
    if (!entry || entry === '.') continue;
    if (entry === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(entry);
  }
  return parts.join('/');
}
