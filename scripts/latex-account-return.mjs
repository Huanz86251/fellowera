// Only the public pages and workbench can receive an account callback.
export function accountReturnPath(value) {
  if (typeof value !== 'string' || value.length > 768 || /[^\x21-\x7e]|[\\<>"'#]/u.test(value)) return null;
  if (!/^\/(?:[a-z0-9-]+\.html|privacy\/|latex(?:-pilot)?\/(?:[a-z0-9-]+\.html)?)?(?:\?.*)?$/u.test(value)) return null;
  return value;
}

export const accountReturnAttribute = (value) => value.replaceAll('&', '&amp;');
