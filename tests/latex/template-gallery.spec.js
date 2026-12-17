import { expect, test } from '@playwright/test';
import { quickStartTitle } from './start-project.mjs';

test.use({ actionTimeout: 12_000, navigationTimeout: 35_000 });

test('groups templates, moves office choices out of the opening view, and keeps search global', async ({ page, baseURL }, evidence) => {
  await page.goto(new URL('latex/?lang=en', baseURL).href, { waitUntil: 'domcontentloaded' });
  const gallery = page.getByRole('dialog', { name: 'New LaTeX project', exact: true });
  const categories = gallery.getByRole('group', { name: 'Template categories', exact: true });
  const details = gallery.getByRole('complementary', { name: 'Details', exact: true });
  const choices = gallery.getByRole('radio');
  const category = name => categories.getByRole('button', { name, exact: true });
  const choice = name => gallery.getByRole('radio', { name, exact: true });
  const select = name => gallery.locator('.latex-template-card').filter({
    has: page.getByRole('radio', { name, exact: true }),
  }).click();
  const create = gallery.getByRole('button', { name: 'Create project', exact: true });
  await expect(category('Common')).toHaveAttribute('aria-pressed', 'true');
  await expect(choice('Blank document')).toBeChecked();
  await expect(choices).toHaveCount(6);
  await expect(choice('Office memorandum')).toHaveCount(0);
  await expect(details).toContainText('Start with an empty page.');

  await category('Getting started').click();
  await expect(choices).toHaveCount(4);
  await expect(choice(quickStartTitle)).toBeVisible();
  await expect(choice('Sample · Blue Hour')).toBeVisible();
  await category('Research').click();
  await expect(choices).toHaveCount(13);
  await select('Thesis');
  await expect(choice('Thesis')).toBeChecked();
  await expect(details).toContainText('Contents, chapter files, and an appendix.');
  await expect(details.getByText('report', { exact: true })).toBeVisible();
  const thumbnail = details.locator('.latex-template-preview');
  const expectPreview = async (name, id, width, height) => {
    await select(name);
    await expect(thumbnail).toHaveAttribute('src', `../images/latex-templates/${id}.webp`);
    await thumbnail.scrollIntoViewIfNeeded();
    await expect.poll(() => thumbnail.evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([width, height]);
  };
  await expectPreview('Thesis', 'thesis', 371, 480);
  await expectPreview('Research article', 'paper', 371, 480);
  await expectPreview('IEEE two-column', 'journal', 371, 480);
  await expectPreview('Research slides', 'slides', 480, 271);
  await expectPreview('Chinese article', 'zh', 340, 480);
  await expectPreview('Elsevier', 'elsarticle', 371, 480);
  await expectPreview('ACM', 'acmart', 371, 480);
  await expectPreview('Springer LNCS', 'llncs', 340, 480);
  await category('Languages').click();
  await expect(choices).toHaveCount(8);
  await expectPreview('Arabic · العربية', 'article-ar', 340, 480);
  await expect(details).toContainText('LuaLaTeX');
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('gallery-desktop.png') });
  await category('Teaching and study').click();
  await expect(choices).toHaveCount(3);
  await expectPreview('Homework assignment', 'homework', 340, 480);
  await category('More · Office').click();
  await expect(choices).toHaveCount(5);
  await expect(choice('Formal letter')).toBeVisible();
  await expect(category('More · Office')).toHaveAttribute('aria-pressed', 'true');

  const search = gallery.getByRole('searchbox', { name: 'Search templates', exact: true });
  await search.fill('thesis');
  await expect(search).toBeFocused();
  await expect(choice('Thesis')).toBeChecked();
  await expect(details.getByText('report', { exact: true })).toBeVisible();
  await search.fill('zz-no-template');
  await expect(gallery.locator('.latex-template-no-match')).toHaveText('No templates match this search.');
  await expect(create).toBeDisabled();
  await search.clear();
  await expect(choices).toHaveCount(5);
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(category('More · Office')).toBeInViewport({ ratio: 1 });
  await category('Common').click();
  await search.fill('office memorandum');
  await expect(choice('Office memorandum')).toBeChecked();
  await expect(details.getByText('Recipients, purpose, background and action.')).toBeInViewport({ ratio: 1 });
  await expect(gallery.locator('.latex-template-card')).toBeInViewport({ ratio: 1 });
  await expect(create).toBeInViewport({ ratio: 1 });
  if (process.env.STRATA_SAVE_EVIDENCE) await page.screenshot({ path: evidence.outputPath('gallery-mobile.png') });
  await create.click();
  await expect(gallery).toBeHidden();
  await expect(page.locator('.latex-source .cm-content')).toContainText('Office memorandum');
});

test('matches each card to a real first page and keeps the selected preview in view in Arabic', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL('latex/?lang=ar', baseURL).href);
  const gallery = page.locator('dialog.latex-template-dialog');
  const categories = gallery.locator('.latex-template-categories button');
  const choice = gallery.locator('.latex-template-card');
  const detail = gallery.locator('.latex-template-detail img');
  const seen = new Set();
  await expect(categories).toHaveCount(6);
  for (let c = 1; c < 6; c++) {
    await categories.nth(c).click();
    for (const card of await choice.all()) {
      await card.click();
      const id = await card.locator('input').inputValue();
      const path = '../images/latex-templates/' + id + '.webp';
      const thumbnail = card.locator('img');
      await expect(thumbnail).toHaveAttribute('src', path);
      await expect(detail).toHaveAttribute('src', path);
      await expect(thumbnail).toBeInViewport({ ratio: 1 });
      await expect(detail).toBeInViewport({ ratio: 1 });
      const size = await thumbnail.evaluate(async image => {
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      });
      expect(Math.max(...size)).toBe(480);
      expect(size[0] > size[1]).toBe(id === 'slides');
      expect(await detail.evaluate(async image => {
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      })).toEqual(size);
      seen.add(id);
    }
  }
  expect(seen.size).toBe(32);
});

test('keeps keyboard selection and project creation usable without template images', async ({ page, baseURL }) => {
  await page.route('**/images/latex-templates/*.webp', route => route.abort());
  await page.goto(new URL('latex/?lang=en', baseURL).href);
  const gallery = page.locator('dialog.latex-template-dialog');
  const choices = gallery.getByRole('radio');
  await expect(choices).toHaveCount(6);
  const second = choices.nth(1);
  await choices.first().press('ArrowRight');
  await expect(second).toBeChecked();
  await expect(second).toBeFocused();
  await expect(gallery.locator('.latex-template-detail img')).toHaveCount(0);
  await gallery.getByRole('button', { name: 'Create project', exact: true }).press('Enter');
  await expect(gallery).toBeHidden();
  await expect(page.locator('.latex-project-title')).toContainText(quickStartTitle);
});
