import { useEffect, useRef, useState } from 'react';
import { defaultSpellingLanguage, spellingDictionaries } from './spellingAssets.js';
import { vocabularyLimit, vocabularyWord } from './spelling.js';

const key = 'strata.latex.spelling.v1';
// The interface language can be English in either region. Use the browser's
// dialect only until the author has saved a dictionary on this device.
const initial = {
  language: /^en-(?:[a-z]{4}-)?GB(?:-|$)/i.test(globalThis.navigator?.language) ? 'en-GB' : defaultSpellingLanguage,
  words: [],
};

export function addSpellingWord(profile, word) {
  return profile.words.includes(word) || profile.words.length >= vocabularyLimit
    ? profile : { ...profile, words: [...profile.words, word] };
}

function readProfile(fallback = initial) {
  try {
    const stored = JSON.parse(localStorage.getItem(key));
    if (!stored) return fallback;
    return {
      language: Object.hasOwn(spellingDictionaries, stored.language) ? stored.language : initial.language,
      words: Array.isArray(stored.words) ? [...new Set(stored.words.slice(0, vocabularyLimit).map(vocabularyWord).filter(Boolean))] : [],
    };
  } catch { return fallback; }
}

export function useSpellingProfile() {
  const [profile, setProfile] = useState(readProfile);
  const [persistent, setPersistent] = useState(true);
  const unsaved = useRef(false);
  useEffect(() => {
    const change = (event) => {
      if ((event.key === key || event.key === null) && !unsaved.current) setProfile(readProfile());
    };
    addEventListener('storage', change);
    return () => removeEventListener('storage', change);
  }, []);
  function update(change) {
    const latest = unsaved.current ? profile : readProfile(profile);
    const next = change(latest);
    setProfile(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      unsaved.current = false;
      setPersistent(true);
    } catch {
      unsaved.current = true;
      setPersistent(false);
    }
  }
  return { profile, update, persistent };
}
