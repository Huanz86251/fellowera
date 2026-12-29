import { expect } from '@playwright/test';

// During candidate selection some engines expose only legacy key code 229.
// Exercise both forms. The application must leave the event for the IME.
export async function expectCandidateKeys(field, ...keys) {
  const handled = await field.evaluate((target, keys) => {
    const intercepted = [];
    for (const flags of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const options of keys) {
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options, ...flags });
        if (!target.dispatchEvent(event)) intercepted.push({ ...options, ...flags });
      }
    }
    return intercepted;
  }, keys);
  expect(handled).toEqual([]);
}
