// Keep the check read-only. Report counts, never the contents of unexpected
// storage entries. Only the documented, document-independent feedback values
// can be present in a clean tab that hasn't submitted a rating.
export async function documentStorage(page, expectedDatabase = null) {
  return page.evaluate(async expected => {
    const session = Object.keys(sessionStorage).filter(key => {
      const value = sessionStorage.getItem(key);
      if (key === 'fellowera.feedback.completed') return value !== '1';
      if (key !== 'fellowera.feedback.prompt') return true;
      return value !== 'seen' && !(/^(?:0|[1-9]\d{0,4})$/u.test(value) && Number(value) <= 20_000);
    });
    const local = Object.keys(localStorage).filter(key => {
      if (key !== 'fellowera.feedback.quietUntil' || sessionStorage.getItem('fellowera.feedback.prompt') !== 'seen') return true;
      const value = localStorage.getItem(key);
      const elapsed = Date.now() + 30 * 86_400_000 - Number(value);
      return !/^\d{13}$/u.test(value) || elapsed < 0 || elapsed > 3_600_000;
    });
    const names = (await indexedDB.databases()).map(db => db.name);
    const dbs = expected === null ? names.length : Number(names.length !== 1 || names[0] !== expected);
    return { local: local.length, session: session.length, dbs, caches: (await caches.keys()).length };
  }, expectedDatabase);
}
