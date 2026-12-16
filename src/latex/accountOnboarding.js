import { isCheckpointOwner } from './accountCheckpoint.js';
import { accountApiRequest } from './accountEndpoint.js';

const route = '/api/latex/auth/session?include=latex-onboarding-v1';

function signedStatus(result) {
  if (result?.signedIn !== true || !isCheckpointOwner(result.checkpointOwner) || typeof result.completed !== 'boolean') return null;
  return { status: 'signed-in', checkpointOwner: result.checkpointOwner, completed: result.completed };
}

export async function readAccountOnboarding({ signal, request = fetch } = {}) {
  const active = signal ?? AbortSignal.timeout(12_000);
  try {
    active.throwIfAborted();
    const response = await accountApiRequest(request, route, { method: 'GET', signal: active });
    if (response.status !== 200) return { status: 'unavailable' };
    const result = await response.json();
    active.throwIfAborted();
    if (result?.signedIn === false) return { status: 'anonymous' };
    return signedStatus(result) ?? { status: 'unavailable' };
  } catch {
    signal?.throwIfAborted();
    return { status: 'unavailable' };
  }
}

export async function completeAccountOnboarding(checkpointOwner, { signal, request = fetch } = {}) {
  if (!isCheckpointOwner(checkpointOwner)) throw new TypeError('A verified account session is required.');
  const active = signal ?? AbortSignal.timeout(12_000);
  active.throwIfAborted();
  const response = await accountApiRequest(request, route, { method: 'POST', signal: active,
    headers: { 'Content-Type': 'application/json', 'X-Strata-Checkpoint-Owner': checkpointOwner }, body: JSON.stringify({ completed: true }) });
  const result = await response.json().catch(() => null);
  active.throwIfAborted();
  const verified = signedStatus(result);
  if (response.status !== 200 || !verified?.completed || verified.checkpointOwner !== checkpointOwner) {
    throw Object.assign(new Error('The onboarding completion could not be confirmed.'), { status: response.status, code: result?.error });
  }
  return verified;
}
