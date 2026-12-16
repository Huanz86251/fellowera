import { expect, test } from '@playwright/test';
import { original, withMergeRoom } from './accountRoomPair.mjs';

const source = page => page.locator('.latex-source .cm-content');
const label = page => source(page).locator('.cm-ySelectionCaret');

// CodeMirror can replace the remote widget between locating it and reading its
// row. Sample both in one frame and wait for the intended column and author.
async function expectCaret(page, author, line, prefix) {
  await expect.poll(() => source(page).evaluate(pane => {
    const caret = pane.querySelector('.cm-ySelectionCaret');
    const row = caret?.closest('.cm-line');
    if (!row) return null;
    const range = document.createRange();
    range.selectNodeContents(row);
    const text = range.toString();
    range.setEndBefore(caret);
    return [caret.title, range.toString(), row.textContent, row.innerText, text];
  })).toEqual([author, prefix, line, line, line]);
}

test('shows the other signed editor’s named caret, tracks the selection, and clears it on exit', async ({ browser, context }, info) => {
  await withMergeRoom(browser, context, info, async ({ a, b, errors, outgoing }) => {
    await source(a).press('Control+Home');
    await source(b).press('Control+Home');
    const target = source(b).locator('.cm-line').filter({ hasText: /^% Evidence 9$/u });
    await target.click();
    await source(b).press('Home');
    await a.evaluate(() => {
      const pane = document.querySelector('.latex-source .cm-content');
      const watch = new MutationObserver(() => {
        if (pane.querySelector('.cm-ySelection')?.textContent !== '% Evidence 9') return;
        window.receivedSelectionAt = performance.timeOrigin + performance.now();
        watch.disconnect();
      });
      watch.observe(pane, { subtree: true, childList: true, characterData: true });
    });
    await b.evaluate(() => document.addEventListener('keydown', event => {
      if (event.key === 'End') window.sentSelectionAt = performance.timeOrigin + performance.now();
    }, true));
    await source(b).press('Shift+End');
    const selection = source(a).locator('.cm-ySelection');
    await expect(selection).toHaveText('% Evidence 9', { timeout: 3000 });
    const elapsed = Math.round(await a.evaluate(() => window.receivedSelectionAt) - await b.evaluate(() => window.sentSelectionAt));
    await expect(label(a)).toHaveAttribute('data-author', 'Chris');
    await expect.poll(() => label(a).evaluate(el => getComputedStyle(el, '::after').opacity)).toBe('1');
    await expect(label(a)).toBeVisible();
    expect(await label(a).evaluate(el => getComputedStyle(el, '::after').content)).toBe('"Chris"');
    await expectCaret(a, 'Chris', '% Evidence 9', '% Evidence 9');
    await a.screenshot({ path: info.outputPath('named-selection.png') });
    console.log('Selection readback in ms', elapsed);
    expect(elapsed).toBeGreaterThanOrEqual(0);
    expect(elapsed).toBeLessThan(500);
    expect(outgoing.a.filter(type => type === 2)).toHaveLength(0);
    expect(outgoing.b.filter(type => type === 2)).toHaveLength(0);
    const sharedLine = source(a).locator('.cm-line').filter({ hasText: /^% Evidence 9/u });
    await sharedLine.click();
    await source(a).press('Home');
    await source(a).press('Shift+End');
    expect(await a.evaluate(() => document.getSelection().toString())).toBe('% Evidence 9');
    await source(b).press('ArrowRight');
    await expect(selection).toHaveCount(0);
    await expect(label(a)).toHaveAttribute('data-author', 'Chris');
    await b.locator('.latex-source .cm-content').evaluate(el => el.blur());
    await expect(label(a)).toHaveCount(0);
    await source(b).press('Control+Home');
    await expect(label(a)).toHaveAttribute('data-author', 'Chris');
    await b.close();
    await expect(label(a)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test('repositions a long name as the same editor moves from line start to the right edge', async ({ browser, context }, info) => {
  const peerName = 'Dr River Alexandra Montgomery Élodie Nakamura';
  const line = 'Near pane edge ' + 'z'.repeat(33);
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    await a.setViewportSize({ width: 1440, height: 900 });
    await source(b).locator('.cm-line').filter({ hasText: line }).click();
    await source(b).press('Home');
    await expect(label(a)).toHaveAttribute('data-author', peerName);
    await expectCaret(a, peerName, line, '');
    await expect(label(a)).toBeVisible();
    await source(b).press('Shift+End');
    await expect(source(a).locator('.cm-ySelection')).toHaveText(line);
    await expect.poll(() => source(a).evaluate(content => {
      const el = content.querySelector('.cm-ySelectionCaret');
      if (!el) return false;
      const pane = el.closest('.cm-scroller').getBoundingClientRect();
      const name = getComputedStyle(el, '::after');
      const left = el.getBoundingClientRect().left + el.clientLeft + parseFloat(name.left);
      const width = parseFloat(name.width);
      return width > 0 && left >= pane.left && left + width <= pane.right && name.visibility === 'visible';
    })).toBe(true);
    await expect(label(a)).toHaveAttribute('title', peerName);
    await source(b).press('Home');
    await source(b).press('ArrowRight');
    await expectCaret(a, peerName, line, line[0]);
    expect(errors).toEqual([]);
  }, { peerName, text: original.replace('Discussion starts here.', line + '\nDiscussion starts here.') });
});

test('keeps a first shared session clear and lets each author start the tour from Help', async ({ browser, context }, info) => {
  await withMergeRoom(browser, context, info, async ({ a, b, errors, tourCompleted }) => {
    const guide = page => page.locator('[data-latex-editor-tour]');
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    await source(b).press('Control+Home');
    await source(b).press('End');
    await b.keyboard.insertText(' % Shared first edit');
    await source(a).press('Control+Home');
    await expect(source(a)).toContainText('Shared first edit');
    for (const page of [a, b]) {
      await expect(guide(page)).toHaveCount(0);
      await expect(page.locator('[data-latex-tour-highlight]')).toHaveCount(0);
    }
    expect(tourCompleted()).toEqual([false, false]);
    await button(a.locator('.latex-topbar'), 'Help').press('Enter');
    await button(a.locator('dialog.latex-help-drawer'), 'Getting started').press('Enter');
    const start = button(a.getByRole('dialog', { name: 'Getting started', exact: true }), 'Start tour');
    await start.press('Enter');
    await expect(guide(a)).toHaveAttribute('data-tour-step', 'source');
    await expect(button(guide(a), 'Next')).toBeFocused();
    await expect(guide(b)).toHaveCount(0);
    await button(guide(a), 'Skip').press('Enter');
    await expect(start).toBeFocused();
    await expect.poll(tourCompleted).toEqual([true, false]);
    await a.keyboard.press('Escape');
    await a.keyboard.press('Escape');
    await expect(source(a)).toContainText('Shared first edit');
    await expect(guide(a)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
