// Hold one native permission decision and count retries without reading or
// logging clipboard values. Restore the normal clipboard after the check.
export async function delayClipboardPermission(page, trigger) {
  await page.evaluate(() => {
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const command = document.execCommand;
    let retries = 0;
    let rejectPermission;
    const permission = new Promise((resolve, reject) => { rejectPermission = reject; });
    function hold() {
      if (window.denyPendingClipboard) {
        retries++;
        return Promise.resolve();
      }
      window.denyPendingClipboard = async () => {
        rejectPermission(new DOMException('Denied', 'NotAllowedError'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (previous) Object.defineProperty(navigator, 'clipboard', previous);
        else delete navigator.clipboard;
        document.execCommand = command;
        delete window.denyPendingClipboard;
        return retries;
      };
      return permission;
    }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: hold,
      async write([item]) { await item.getType('text/plain'); return hold(); },
    } });
    document.execCommand = action => {
      if (action !== 'copy') return false;
      retries++;
      return true;
    };
  });
  await trigger();
  await page.waitForFunction(() => typeof window.denyPendingClipboard === 'function');
  return () => page.evaluate(() => window.denyPendingClipboard());
}
