import { isCompositionKey } from '../shared/keyboard.js';
import { useEffect, useState } from 'react';
import { hasToolSuccess, successEvent } from '../shared/tool-success.js';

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
    try {
      const until = Date.now() + days * 86400000;
      const existing = Number(localStorage.getItem(quietKey)) || 0;
      if (existing < until) localStorage.setItem(quietKey, String(until));
    } catch { /* Session-only. */ }
  }
  if (close) document.dispatchEvent(new Event(stopEvent));
}

function busy() {
  return document.activeElement?.matches('input, textarea, select, [contenteditable="true"], [role="textbox"]') ||
    document.activeElement?.isContentEditable ||
    document.querySelector('dialog[open], [aria-modal="true"], .startup-notice, .pdf-converter-status, .workspace progress, .workspace [aria-busy="true"]');
}

export function useFeedbackInvitation(enabled, hidden, box, undoable) {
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
      // Stop polling once the foreground timer has elapsed. A completed
      // action wakes us even when it happens well after the initial visit.
      if (!hasToolSuccess() && wait <= 0) return;
      if (wait > 0 || busy()) {
        started = now;
        timer = setTimeout(check, wait > 0 ? wait : 1500);
        return;
      }
      // Record on display so a navigation, an unmount or a lost focus
      // gets the same cooldown as Escape, including in a fresh tab.
      silenceInvitation(30, { close: false });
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
    document.addEventListener(successEvent, () => { activity(); check(); }, { signal });
    check();
    return () => { events.abort(); pause(); };
  }, [enabled, hidden, visible]);

  useEffect(() => {
    if (!visible) return;
    const close = () => setVisible(false);
    if (hidden || !enabled) { close(); return; }
    const events = new AbortController();
    const { signal } = events;
    const outside = event => { if (!undoable && !box.current?.contains(event.target)) close(); };
    document.addEventListener('pointerdown', outside, { signal, capture: true });
    document.addEventListener('focusin', outside, { signal });
    document.addEventListener('keydown', event => {
      if (isCompositionKey(event)) return;
      if (event.key === 'Escape') silenceInvitation();
    }, { signal });
    if (!undoable) window.addEventListener('blur', close, { signal });
    window.addEventListener('pagehide', close, { signal });
    window.addEventListener('storage', event => {
      if (event.key === quietKey && Number(event.newValue) > Date.now()) close();
    }, { signal });
    document.addEventListener('visibilitychange', close, { signal });
    document.addEventListener(stopEvent, close, { signal });
    return () => events.abort();
  }, [box, enabled, hidden, visible, undoable]);

  return visible && !hidden;
}
