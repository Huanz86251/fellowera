// Match actual strings, never run a user expression against PDF metadata.
// Normalize URL slugs, composed accents and spacing between OCR fragments.
function normalized(text) {
  const folded = text.normalize('NFKD').toLowerCase().replace(/[\p{Mn}\p{Cf}]/gu, '');
  return folded.replace(/[\s_\u0000-\u001F\p{Pd}]+/gu, '') || folded.trim();
}

export function redactionMatcher(terms, found) {
  const needles = new Map();
  for (const term of terms) {
    const key = term && normalized(term);
    if (!key) continue;
    if (!needles.has(key)) needles.set(key, []);
    needles.get(key).push(term);
  }
  return (text) => {
    if (!text || !needles.size) return false;
    const variants = [normalized(text)];
    if (text.includes('%') || text.includes('+')) {
      try { variants.push(normalized(decodeURIComponent(text.replace(/\+/gu, ' ')))); }
      catch { /* The original value can still be compared. */ }
    }
    let hit = false;
    for (const [needle, originals] of needles) {
      if (!variants.some((value) => value.includes(needle))) continue;
      if (!found) return true;
      hit = true;
      for (const term of originals) found.add(term);
    }
    return hit;
  };
}
