import { expect, test } from '@playwright/test';
import { withMergeRoom } from './accountRoomPair.mjs';

async function measure(sender, receiver, prefix) {
  const samples = [];
  for (let i = 0; i < 20; i++) {
    const marker = '[' + prefix + '-' + i + ']';
    await receiver.evaluate(marker => {
      const source = document.querySelector('.latex-source .cm-content');
      window.arrival = new Promise((resolve, reject) => {
        const observer = new MutationObserver(() => {
          if (!source.textContent.includes(marker)) return;
          observer.disconnect();
          clearTimeout(timer);
          resolve(performance.timeOrigin + performance.now());
        });
        const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Missing edit ' + marker)); }, 5000);
        observer.observe(source, { subtree: true, childList: true, characterData: true });
      });
    }, marker);
    await sender.evaluate(() => document.addEventListener('beforeinput', () => {
      window.departure = performance.timeOrigin + performance.now();
    }, { once: true, capture: true }));
    await sender.keyboard.insertText(marker);
    const [start, end] = await Promise.all([sender.evaluate(() => window.departure), receiver.evaluate(() => window.arrival)]);
    samples.push(Math.round(end - start));
  }
  const sorted = samples.toSorted((a, b) => a - b);
  return { p50: sorted[9], p95: sorted[18], samples };
}

test('measures signed room edit propagation both ways from input to visible text', async ({ browser, context }, info) => {
  await withMergeRoom(browser, context, info, async ({ a, b, errors }) => {
    for (const page of [a, b]) await page.locator('.latex-source .cm-content').press('Control+Home');
    for (const [sender, receiver, prefix] of [[a, b, 'A'], [b, a, 'B']]) {
      await sender.locator('.latex-source .cm-content').press('Control+Home');
      const result = await measure(sender, receiver, prefix);
      console.log(JSON.stringify({ from: prefix, ...result }));
      expect(result.samples.every(ms => ms >= 0)).toBe(true);
      expect(result.p50).toBeLessThan(300);
      expect(result.p95).toBeLessThan(800);
    }
    expect(errors).toEqual([]);
  });
});
