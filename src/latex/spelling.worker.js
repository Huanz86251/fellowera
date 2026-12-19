import nspell from 'nspell';
import { createTransfer } from '../shared/download-progress.js';
import { cachedSpellingDictionary, checkSpelling, validSpellingCorrection } from './spelling.js';
import { hunspellDirectory, spellingDictionaries } from './spellingAssets.js';

let engine;

async function dictionaryText(root, folder, name, expected, transfer) {
  const url = new URL(folder + '/' + name, root);
  transfer.start(name);
  for (const cache of ['default', 'reload']) {
    try {
      const response = await fetch(url, { cache, redirect: 'error' });
      if (!response.ok) break;
      const bytes = await new Response(transfer.stream(name, response)).arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const actual = Array.from(hash, (value) => value.toString(16).padStart(2, '0')).join('');
      if (actual === expected) {
        transfer.finish(name);
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      }
    } catch { break; }
  }
  throw new DOMException('The local spelling dictionary is unavailable.', 'DictionaryUnavailable');
}

async function openDictionary(root, language, id) {
  const pack = spellingDictionaries[language];
  const files = ['aff', 'dic'].map(type => ({ type, name: 'index.' + type, bytes: pack.bytes[type] }));
  const transfer = createTransfer(files, progress => self.postMessage({ id, progress }));
  const sources = files.map(({ type, name }) => dictionaryText(root, pack.folder, name, pack[type], transfer));
  if (language === 'en-US' || language === 'en-GB') return nspell(...await Promise.all(sources));

  // Expanding every inflection up front in JS can take hundreds of MB for
  // French. Keep one on-demand Hunspell engine in the dictionary's worker.
  const url = new URL(hunspellDirectory + '/dist/Hunspell.js', root);
  const [aff, dic, { createHunspellFromStrings }] = await Promise.all([
    ...sources, import(/* @vite-ignore */ url.href),
  ]);
  const dictionary = await createHunspellFromStrings(aff, dic);
  return {
    correct: (word) => dictionary.testSpelling(word),
    suggest: (word) => dictionary.getSpellingSuggestions(word),
  };
}

self.addEventListener('message', async ({ data: { id, action, payload } }) => {
  try {
    engine ??= openDictionary(payload.root, payload.language, id).then(cachedSpellingDictionary);
    const dictionary = await engine;
    const value = action === 'suggest'
      ? dictionary.suggest(payload.word.normalize('NFC').replaceAll('’', "'")).filter(validSpellingCorrection).slice(0, 6)
      : checkSpelling(payload.project, payload.currentFile, payload.vocabulary, dictionary, payload.language);
    self.postMessage({ id, value });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
});
