import { test, expect } from '@playwright/test';
import messages from '../../src/latex/project-catalog-copy.json' with { type: 'json' };

test.skip(process.env.STRATA_LATEX_ACCOUNT_PREVIEW !== '1', 'Uses the account workbench.');
test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const checkpointOwner = 'a'.repeat(43);
const project = n => ({
  id: 'paper-' + String(n).padStart(3, '0'), title: 'Study ' + n, role: 'owner',
  revision: 1, format: 'yjs-v1', committedAt: '2026-11-01T12:00:00Z',
});
const pageOf = n => {
  const projects = Array.from({ length: n === 2 ? 5 : 100 }, (_, i) => project(n * 100 + i));
  return { projects, hasMore: n < 2, nextCursor: n < 2 ? projects.at(-1).id : null };
};

async function open(page, respond, locale = 'en') {
  await page.route('**/api/latex/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname === '/api/latex/auth/session') {
      return route.fulfill({ json: { signedIn: true, checkpointOwner, localDraftOwner: 'x'.repeat(43) } });
    }
    expect(pathname).toBe('/api/latex/projects');
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers()['x-strata-checkpoint-owner']).toBe(checkpointOwner);
    return respond(route, searchParams.get('after'));
  });
  await page.goto('latex/?lang=' + locale + '&view=account');
  const catalog = page.locator('.latex-account-project-dialog');
  const words = messages[locale];
  const search = catalog.getByRole('searchbox', { name: words.search });
  const button = name => catalog.getByRole('button', { name, exact: true });
  const rows = catalog.locator('.latex-account-projects > li');
  await expect(search).toBeVisible();
  return { catalog, rows, search, button, sort: catalog.getByRole('combobox', { name: words.sort }), words };
}

test('finds the last paper with normalized name fragments and keeps saved date and natural order distinct', async ({ page }) => {
  const projects = Array.from({ length: 20 }, (_, i) => project(i));
  projects[1].title = 'Study 90';
  projects[13].committedAt = '2026-12-10T12:00:00Z';
  projects[19].title = 'Étalonnage · 東京 ＡＢ';
  const { search, rows, sort, words, button, catalog } = await open(page,
    route => route.fulfill({ json: { projects, hasMore: false, nextCursor: null } }), 'fr');
  const initial = await search.boundingBox();
  await search.fill('ab etalonnage 東');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(projects[19].title);
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  expect((await search.boundingBox()).y).toBeCloseTo(initial.y, 0);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(rows).toHaveCount(20);
  await sort.selectOption('lastSaved');
  await expect(rows.first()).toContainText(projects[13].title);
  await sort.selectOption('name');
  const titles = await rows.locator('strong').allTextContents();
  expect(titles.indexOf('Study 2')).toBeLessThan(titles.indexOf('Study 10'));
  await sort.selectOption('original');
  await expect(rows.nth(1)).toContainText('Study 90');
  await rows.last().scrollIntoViewIfNeeded();
  await expect(search).toBeInViewport({ ratio: 1 });
  await search.fill('study');
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  expect((await rows.first().boundingBox()).y).toBeGreaterThan((await search.boundingBox()).y + initial.height);
  await search.fill('missing');
  await expect(catalog.getByText(words.none)).toBeVisible();
  await button(words.clear).click();
  await expect(search).toBeFocused();
  await expect(rows).toHaveCount(20);
});

test('search across 205 projects can stop after the active request and then resume without losing the query', async ({ page }) => {
  const wait = Promise.withResolvers();
  const calls = [];
  const { rows, words, search, button, catalog } = await open(page, async (route, after) => {
    calls.push(after);
    if (after === 'paper-099') await wait.promise;
    return route.fulfill({ json: pageOf(!after ? 0 : after === 'paper-099' ? 1 : 2) });
  });
  try {
    await search.fill('study 204');
    await expect(catalog.getByText(words.partial)).toBeVisible();
    await expect(catalog.getByText(words.none)).toHaveCount(0);
    await button(words.load).click();
    await expect(button(words.stop)).toBeVisible();
    await button(words.stop).click();
    wait.resolve();
    await expect(button(words.load)).toBeEnabled();
    await expect(search).toBeFocused();
    expect(calls).toEqual([null, 'paper-099']);
    await button(words.load).press('Enter');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Study 204');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('study 204');
    await search.press('Escape');
    await expect(rows).toHaveCount(205);
    expect(calls).toEqual([null, 'paper-099', 'paper-199']);
  } finally { wait.resolve(); }
});

test('a late catalogue error keeps earlier rows and sorting, a changed account clears the old list', async ({ page }) => {
  let changed = false;
  const { catalog, sort, words, rows, button } = await open(page, (route, after) => {
    if (after === 'paper-199') return route.fulfill(changed
      ? { status: 409, json: { error: 'review-session-changed' } }
      : { status: 400, json: { error: 'failed' } });
    return route.fulfill({ json: pageOf(after ? 1 : 0) });
  });
  await sort.selectOption('name');
  await button(words.load).click();
  await expect(catalog.getByRole('alert')).toBeVisible();
  await expect(rows).toHaveCount(200);
  await expect(rows.nth(2)).toContainText('Study 2');
  await expect(sort).toHaveValue('name');
  changed = true;
  await button(words.load).click();
  await expect(rows).toHaveCount(0);
  await expect(sort).toHaveCount(0);
  await expect(catalog.getByRole('alert')).toContainText('session changed');
});

test('aligns one online action per role even with a pending ownership transfer', async ({ page }) => {
  const projects = ['owner', 'editor', 'viewer', 'commenter'].map((role, i) => ({
    ...project(i), role, ...(role === 'editor' ? { transfer: 'incoming' } : {}),
  }));
  const { catalog, rows } = await open(page, route => route.fulfill({ json: { projects, hasMore: false } }));
  await expect(catalog).toHaveAccessibleName('Online projects');
  await expect(rows).toHaveCount(projects.length);
  const starts = [];
  for (const { title, role } of projects) {
    const row = rows.filter({ hasText: title });
    const primary = row.locator('button.primary');
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveAccessibleName(['owner', 'editor'].includes(role) ? 'Open online' : 'View cloud review');
    await expect(primary).toHaveAccessibleDescription(title);
    starts.push((await primary.boundingBox()).x);
    const action = name => row.getByRole('button', { name, exact: true });
    await expect(action('Open a local copy')).toHaveCount(role === 'commenter' ? 0 : 1);
    await expect(action('Share project')).toHaveCount(role === 'owner' ? 1 : 0);
    if (role === 'editor') {
      await expect(action('Review ownership request')).toBeEnabled();
      await expect(row.getByText('Only the owner can invite people.')).toBeVisible();
    }
  }
  expect(Math.max(...starts) - Math.min(...starts)).toBeLessThan(1);
});
