export const accountHumanCheckOrigin = 'https://challenges.cloudflare.com';

export function accountHttpsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError('The account service requires an explicit HTTPS site origin.');
  }
  return url.origin;
}

const apiOrigin = typeof __STRATA_LATEX_ACCOUNT_API_ORIGIN__ === 'undefined' ? null : __STRATA_LATEX_ACCOUNT_API_ORIGIN__;

export function accountApiUrl(path) {
  return apiOrigin ? apiOrigin + path : path;
}

export function accountApiRequest(request, path, options) {
  return request(accountApiUrl(path), {
    credentials: apiOrigin ? 'include' : 'same-origin', cache: 'no-store', redirect: 'error', ...options,
  });
}

export function isCheckpointOwner(marker) {
  return typeof marker === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(marker);
}
