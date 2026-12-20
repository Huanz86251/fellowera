// A tab-local eligibility flag. Never include a file, result, route or account.
const key = 'fellowera.feedback.completed';
export const successEvent = 'fellowera:tool-completed';
let completed = false;

export function hasToolSuccess() {
  if (completed) return true;
  try { return sessionStorage.getItem(key) === '1'; }
  catch { return false; }
}

export function recordToolSuccess() {
  if (!globalThis.document?.dispatchEvent) return;
  completed = true;
  try { sessionStorage.setItem(key, '1'); } catch { /* Memory only. */ }
  document.dispatchEvent(new Event(successEvent));
}
