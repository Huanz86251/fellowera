import { useEffect, useState } from 'react';

const delay = 20_000;
const idle = 1_500;
const sessionKey = 'fellowera.feedback.prompt';
const quietKey = 'fellowera.feedback.quietUntil';
const stopEvent = 'fellowera:feedback-opened';
let seen = false;

function previousTime() {
  try { return Math.max(0, Math.min(delay, Number(sessionStorage.getItem(sessionKey)) || 0)); }
  catch { return 0; }
}

function quiet() {
  if (seen) return true;
  try { return sessionStorage.getItem(sessionKey) === 'seen' || Number(localStorage.getItem(quietKey)) > Date.now(); }
  catch { return false; }
}

function remember(value) {
  try { sessionStorage.setItem(sessionKey, String(value)); } catch { /* Optional preference. */ }
}

// An invitation is shown at most once per tab. Never store a rating, comment,
// account ID, filename or route in the reminder preferences.
export function silenceInvitation(days = 0, { close = true } = {}) {
  seen = true;
  remember('seen');
  if (days) {
    try { localStorage.setItem(quietKey, String(Date.now() + days * 86400000)); } catch { /* Session-only. */ }
  }
  if (close) document.dispatchEvent(new Event(stopEvent));
}

function busy() {
  return document.activeElement?.matches('input, textarea, select, [contenteditable="true"], [role="textbox"]') ||
    document.activeElement?.isContentEditable ||
    document.querySelector('dialog[open], [aria-modal="true"], .startup-notice, .pdf-converter-status, .workspace progress, .workspace [aria-busy="true"]');
}

export function useFeedbackInvitation(enabled, hidden, box) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled || hidden || quiet()) return;
    let remaining = delay - previousTime();
    let started;
    let nextIdle = performance.now() + idle;
    let timer;

    function pause() {
      clearTimeout(timer);
      if (started === undefined) return;
      remaining = Math.max(0, remaining - (performance.now() - started));
      started = undefined;
      if (!quiet()) remember(Math.floor(delay - remaining));
    }

    function check() {
      pause();
      if (quiet() || document.hidden || !document.hasFocus()) return;
      const now = performance.now();
      const wait = Math.max(remaining, nextIdle - now);
      if (wait > 0 || busy()) {
        started = now;
        timer = setTimeout(check, wait > 0 ? wait : 1500);
        return;
      }
      seen = true;
      remember('seen');
      setVisible(true);
    }

    function activity() { nextIdle = performance.now() + idle; }
    const events = new AbortController();
    const { signal } = events;
    for (const name of ['pointerdown', 'keydown', 'scroll', 'input']) {
      document.addEventListener(name, activity, { capture: true, passive: true, signal });
    }
    window.addEventListener('focus', check, { signal });
    window.addEventListener('pageshow', check, { signal });
    window.addEventListener('blur', pause, { signal });
    window.addEventListener('pagehide', pause, { signal });
    document.addEventListener('visibilitychange', check, { signal });
    document.addEventListener(stopEvent, pause, { signal });
    check();
    return () => { events.abort(); pause(); };
  }, [enabled, hidden, visible]);

  useEffect(() => {
    if (!visible) return;
    const close = () => setVisible(false);
    if (hidden || !enabled) { close(); return; }
    const events = new AbortController();
    const { signal } = events;
    const outside = event => { if (!box.current?.contains(event.target)) close(); };
    document.addEventListener('pointerdown', outside, { signal, capture: true });
    document.addEventListener('focusin', outside, { signal });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing) silenceInvitation(30);
    }, { signal });
    window.addEventListener('blur', close, { signal });
    document.addEventListener('visibilitychange', close, { signal });
    document.addEventListener(stopEvent, close, { signal });
    return () => events.abort();
  }, [box, enabled, hidden, visible]);

  return visible && !hidden;
}
