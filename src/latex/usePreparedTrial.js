import { useEffect, useRef, useState } from 'react';

export function preparedTrialResult(attempt) {
  return attempt?.verified?.result ?? attempt?.inspection;
}

export function usePreparedTrial(prepare, { keepPreview = false } = {}) {
  const [attempt, setAttempt] = useState(null);
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);

  async function begin(plan) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const previous = keepPreview ? (preparedTrialResult(attempt) ? attempt : attempt?.previous) : null;
    const retained = previous ? { previous } : {};
    setAttempt({ plan, pending: true, ...retained });
    try {
      const trial = await prepare(plan, controller.signal);
      if (!controller.signal.aborted) {
        setAttempt({ plan, ...trial, ...(!preparedTrialResult(trial) && retained) });
      }
    } catch (failure) {
      if (!controller.signal.aborted) setAttempt({ plan, problem: { message: failure.message }, ...retained });
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  function stop() {
    active.current?.abort();
    active.current = null;
  }

  function restore() {
    if (!attempt?.previous) return;
    stop();
    setAttempt(attempt.previous);
  }

  function clear() {
    stop();
    setAttempt(null);
  }

  return { attempt, begin, clear, restore };
}
