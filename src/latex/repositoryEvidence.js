// Recognize a GitHub file permalink without resolving any repository objects.
export function gitHubRepositorySource(value) {
  if (typeof value !== 'string' || value.length > 2048 || value.trim() !== value ||
      /[\u0000-\u001f\u007f]/u.test(value)) return null;
  const route = /^https:\/\/github\.com(?::443)?(\/[^?#]*)/iu.exec(value);
  const url = route && URL.parse(value);
  if (!url || url.origin !== 'https://github.com' || (url.search && url.search !== '?plain=1')) return null;

  const [, owner, repository, view, commit, ...encodedPath] = route[1].split('/');
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(owner ?? '') ||
      !/^[A-Za-z0-9_.-]+$/u.test(repository ?? '') || repository === '.' || repository === '..' ||
      view !== 'blob' || !/^[a-f0-9]{40}$/iu.test(commit ?? '') || !encodedPath.length) return null;

  const lines = /^#L([1-9]\d*)(?:-L([1-9]\d*))?$/u.exec(url.hash);
  if (!lines) return null;
  const fromLine = Number(lines[1]);
  const toLine = Number(lines[2] ?? lines[1]);
  if (!Number.isSafeInteger(fromLine) || !Number.isSafeInteger(toLine) || toLine < fromLine) return null;

  let parts;
  try { parts = encodedPath.map(part => decodeURIComponent(part)); }
  catch { return null; }
  if (parts.some(part => !part || part === '.' || part === '..' ||
      part.includes('/') || part.includes('\\') || /[\p{Cc}\p{Cf}]|%[a-f0-9]{2}/iu.test(part))) return null;

  return { host: 'github.com', owner, repository, commit: commit.toLowerCase(), path: parts.join('/'), fromLine, toLine };
}
