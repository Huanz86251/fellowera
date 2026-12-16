import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { createWorkerClient } from '../data/client.js';
import { countManuscript, manuscriptCountBatches, manuscriptCountInput, sameManuscriptCountInput } from './manuscript.js';
import manuscriptCountWorkerUrl from './manuscript-count.worker.js?worker&url';

const quietTime = 1000;
const batchLimit = 512 * 1024;
const localLimit = 24 * 1024;

async function countInWorker(input, signal) {
  const units = Object.values(input.files).reduce((total, source) => total + source.length, 0);
  try {
    signal.throwIfAborted();
    const client = createWorkerClient(new Worker(manuscriptCountWorkerUrl, { type: 'module' }), 'The manuscript count worker stopped.');
    const stop = () => client.close();
    const deadline = setTimeout(stop, 15_000);
    signal.addEventListener('abort', stop, { once: true });
    try {
      if (units <= batchLimit) return await client.call('count', input);
      for (const batch of manuscriptCountBatches(input.files, batchLimit)) {
        signal.throwIfAborted();
        await client.call('append', batch);
      }
      return await client.call('count', { main: input.main });
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener('abort', stop);
      stop();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (units > localLimit) throw error;
    return countManuscript(input);
  }
}

export function useManuscriptCount(project, enabled, identity, suspended = false) {
  const input = useMemo(() => manuscriptCountInput(project), [project.main, project.files]);
  const [job, setJob] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const active = enabled && Boolean(input.main) && Object.hasOwn(input.files, input.main);
  const belongs = request => request && request.identity === identity && request.main === input.main;
  const current = belongs(job) ? job : null;
  const settled = belongs(outcome?.settled) ? outcome.settled : null;
  const completed = Boolean(current && outcome?.id === current.id);
  // After a fresh edit the include graph may change. Compare all text until the next traversal settles.
  const paths = settled && settled.id === current?.id ? settled.value.paths : undefined;
  if (active && (!current || !sameManuscriptCountInput(current.input, input, paths))) {
    setJob({ id: Symbol(), identity, main: input.main, input });
  }

  const publish = useEffectEvent((request, value) => {
    if (!active || suspended || current !== request) return;
    const { id, identity, main } = request;
    setOutcome(previous => ({ id, failed: value === false,
      settled: value === false ? previous?.settled : { id, identity, main, value } }));
  });

  useEffect(() => {
    if (!active || suspended || !current || completed) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      try {
        const value = await countInWorker(current.input, signal);
        if (!signal.aborted) publish(current, value);
      } catch {
        if (!signal.aborted) publish(current, false);
      }
    }, quietTime);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [active, suspended, current, completed]);

  if (!active) return null;
  if (completed && outcome.failed) return false;
  return settled?.value.count ?? null;
}
