import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { createLatexEntryBootstrap } from '../../tools/tool-pages-vite.mjs';

const origin = 'https://recovery.test';
const recoveryPage = name => new URL('../../public/' + name, import.meta.url);

for (const { lang, dir, entry, from, legacy } of [
  { lang: 'de', dir: 'ltr', entry: '/latex/', from: 'latex' },
  { lang: 'ar', dir: 'rtl', entry: '/latex-pilot/', from: 'pilot' },
  { lang: 'ja', dir: 'ltr', entry: '/latex-pilot/', from: 'pilot', legacy: true },
]) {
  test(`returns ${lang} LaTeX to ${entry} after ${legacy ? 'legacy link' : 'startup failure'} recovery`, async ({ page }) => {
    const bootstrap = await createLatexEntryBootstrap(from === 'pilot');
    await page.route(origin + '/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === entry) {
        return route.fulfill({ contentType: 'text/html', body:
          '<main data-language="en">' + bootstrap.html + '</main>' +
          '<script type="module" src="/assets/latex-failed.js"></script>' });
      }
      if (path === '/assets/latex-failed.js') return route.abort();
      if (path === '/site-recovery.html' || path === '/site-recovery-ui.js' || path === '/site-recovery-cache.js') {
        return route.fulfill({ path: fileURLToPath(recoveryPage(path.slice(1))) });
      }
      if (path === '/site-recovery-clear.txt') {
        return route.fulfill({ body: await readFile(recoveryPage('site-recovery-clear.txt'), 'utf8') });
      }
      return route.abort();
    });

    const start = origin + entry + '?lang=' + lang;
    if (legacy) {
      await page.goto(origin + '/site-recovery.html?lang=' + lang + '&from=latex-pilot');
    } else {
      await page.goto(start);
      const recovery = page.locator('.latex-entry-startup a');
      await expect(recovery).toHaveAttribute('href', origin + '/site-recovery.html?lang=' + lang + '&from=' + from);
      await recovery.click();
    }
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    const back = page.locator('#recovery-return');
    await expect(back).toBeHidden();
    await page.locator('#clear-site-cache').click();
    await expect(back).toBeVisible();
    await expect(back).toHaveAttribute('href', '.' + entry + '?lang=' + lang);
    await back.click();
    await expect(page).toHaveURL(start);
  });
}
