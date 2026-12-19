import { useEffect, useState } from 'react';
import { createWorkerClient } from '../data/client.js';
import { reportAsset } from '../shared/asset-activity.js';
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
    const expire = () => { expired = true; client.close(); };
    let timer = setTimeout(expire, 12_000);
    let downloading = false;
    try {
      return await client.call(action, { ...payload, language, root }, progress => {
        const pending = progress.completed !== progress.count;
        if (downloading !== pending) {
          downloading = pending;
          clearTimeout(timer);
          timer = setTimeout(expire, pending ? 120_000 : 12_000);
        }
        reportAsset(client, pending ? { ...progress, dictionary: language } : null);
      });
    } catch (error) {
      if (expired) throw new DOMException('The spelling check took too long.', 'TimeoutError');
      throw error;
    } finally {
      clearTimeout(timer);
      if (downloading) reportAsset(client, null);
    }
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
