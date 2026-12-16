import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

export async function openForegroundBrowser(home = null) {
  if (!home) {
    const local = process.env.STRATA_LATEX_FOREGROUND_ROOT || fileURLToPath(new URL('../../.local/', import.meta.url));
    await mkdir(local, { recursive: true });
    // Chromium's worker cache needs room for its own paths on Windows.
    home = await mkdtemp(join(local, 'foreground-'));
  }
  await mkdir(home, { recursive: true });
  const profile = await mkdtemp(join(home, 'profile-'));
  const downloads = join(home, 'downloads');
  await mkdir(downloads, { recursive: true });
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const executable = process.env.STRATA_BROWSER || (existsSync(chrome) ? chrome : chromium.executablePath());
  // Playwright's default focus emulation keeps background tabs visible. Exercise actual tab visibility.
  const child = spawn(executable, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    '--disable-background-networking', '--no-first-run', '--no-sandbox', '--window-size=1440,900',
    '--user-data-dir=' + profile, 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
  let launchError;
  child.on('error', (error) => { launchError = error; });
  let browser;
  async function close() {
    try {
      if (browser?.isConnected()) {
        const control = await browser.newBrowserCDPSession();
        await control.send('Browser.close').catch(() => {});
      }
    } finally {
      await browser?.close().catch(() => {});
      if (child.exitCode === null) child.kill();
    }
  }
  try {
    let port;
    for (let attempt = 0; attempt < 100; ++attempt) {
      if (launchError) throw launchError;
      if (child.exitCode !== null) throw new Error('The foreground test browser exited before startup.');
      try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (port) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!port) throw new Error('The foreground test browser did not start.');
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { noDefaults: true, isLocal: true });
    const control = await browser.newBrowserCDPSession();
    await control.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', eventsEnabled: true, downloadPath: downloads });
    async function download(click) {
      let result;
      const onProgress = (event) => {
        if (event.state !== 'inProgress') result = event;
      };
      control.on('Browser.downloadProgress', onProgress);
      try {
        await click();
        await expect.poll(() => result?.state, { timeout: 15_000, message: 'Wait for the browser download to finish' }).toBeDefined();
        if (result.state !== 'completed') throw new Error('The foreground test browser canceled its download.');
        return readFile(join(downloads, result.guid));
      } finally {
        control.off('Browser.downloadProgress', onProgress);
      }
    }
    return { context: browser.contexts()[0], close, download };
  } catch (error) {
    await close();
    throw error;
  }
}
