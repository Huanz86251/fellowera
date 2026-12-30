export async function savedView(page) {
  return page.evaluate(async () => {
    const target = JSON.parse(sessionStorage.getItem('fellowera:document-refresh') ?? 'null');
    if (!target || !(await indexedDB.databases()).some(({ name }) => name === target.name)) return null;
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(target.name);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        if (!database.objectStoreNames.contains('document')) { database.close(); resolve(null); return; }
        const state = database.transaction('document').objectStore('document').get('state');
        state.onerror = () => { database.close(); reject(state.error); };
        state.onsuccess = () => {
          database.close();
          resolve(state.result?.version === target.version ? state.result.view : null);
        };
      };
    });
  });
}
