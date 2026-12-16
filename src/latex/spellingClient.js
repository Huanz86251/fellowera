import { useEffect, useState } from 'react';
import { createWorkerClient } from '../data/client.js';
import workerUrl from './spelling.worker.js?worker&url';

export const spellingWorkerUrl = workerUrl;

export function useSpellingSuggestions(session, word) {
  const [settled, setSettled] = useState(null);
  useEffect(() => {
    if (!session || !word) return;
    let active = true;
    session.suggest(word).then(
      (items) => { if (active) setSettled({ session, word, items }); },
      () => { if (active) setSettled({ session, word, items: [] }); },
    );
    return () => { active = false; };
  }, [session, word]);
  return settled && settled.session === session && settled.word === word ? settled.items : null;
}

export function createSpellingSession(language) {
  const client = createWorkerClient(new Worker(spellingWorkerUrl, { type: 'module' }));
  const root = new URL('./runtime/spelling/', document.baseURI).href;
  async function call(action, payload) {
    let expired = false;
    const timer = setTimeout(() => { expired = true; client.close(); }, 12_000);
    try {
      return await client.call(action, { ...payload, language, root });
    } catch (error) {
      if (expired) throw new DOMException('The spelling check took too long.', 'TimeoutError');
      throw error;
    } finally { clearTimeout(timer); }
  }
  return {
    scan: (project, currentFile, vocabulary) => call('scan', {
      project: { main: project.main, files: Object.fromEntries(Object.entries(project.files).filter(([, source]) => typeof source === 'string')) },
      currentFile, vocabulary,
    }),
    suggest: (word) => call('suggest', { word }),
    close: () => client.close(),
  };
}
