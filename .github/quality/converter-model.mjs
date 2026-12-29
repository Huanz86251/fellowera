// Model the user's draft, independent of React state and the worker.
// Use decimal integers so the same text is valid input in both directions.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { expect } from '@playwright/test';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createMachine, getInitialSnapshot, getNextSnapshot } from 'xstate';
import { getShortestPaths } from 'xstate/graph';

function direction(input, other) {
  const changes = { edit: input, switch: other, open: other, findOther: other };
  return {
    [input]: { on: { ...changes, findSame: input, convert: input + 'Ready' } },
    [input + 'Ready']: { on: { ...changes, findSame: input + 'Ready', reverse: other } },
  };
}
const states = { ...direction('yaml', 'json'), ...direction('json', 'yaml') };
const machine = createMachine({ initial: 'yaml', states });

// Walk every outgoing transition, including loops and parallel edges which
// shortest paths from a single starting point would otherwise miss.
function itinerary() {
  const pending = new Map(Object.entries(states).map(([key, state]) => [key, Object.keys(state.on)]));
  const steps = [];
  let current = getInitialSnapshot(machine);
  while (pending.size) {
    const next = getShortestPaths(machine, { fromState: current }).find(path => pending.has(path.state.value));
    assert(next, 'The remaining converter states are unreachable');
    steps.push(...next.steps.slice(1));
    const events = pending.get(next.state.value);
    const event = { type: events.shift() };
    if (!events.length) pending.delete(next.state.value);
    current = getNextSnapshot(machine, next.state, event);
    steps.push({ event, state: current });
  }
  return steps;
}

async function check(page, origin) {
  const url = origin + '/yaml-json-en.html?ref=fixture';
  await page.goto(url + '#yaml-to-json');
  const form = page.locator('.yaml-converter');
  const input = form.locator('textarea:not([readonly])');
  const output = form.locator('textarea[readonly]');
  const button = name => form.getByRole('button', { name, exact: true });
  const dialog = page.locator('.tool-search-dialog');
  let draft = '100';
  let serial = 100;
  await input.fill(draft);
  const steps = itinerary();
  const covered = new Set();
  let previous = machine.config.initial;
  for (const { event, state } of steps) {
    const label = previous + ' → ' + event.type + ' → ' + state.value;
    const yaml = state.value.startsWith('yaml');
    const from = yaml ? 'YAML' : 'JSON';
    const to = yaml ? 'JSON' : 'YAML';
    const ready = state.value.endsWith('Ready');
    const hash = '#' + from.toLowerCase() + '-to-' + to.toLowerCase();
    const directionButton = button(from + ' → ' + to);
    switch (event.type) {
      case 'edit':
        draft = String(++serial);
        await input.fill(draft);
        break;
      case 'open':
        draft = String(++serial);
        await form.locator('input[type=file]').setInputFiles({
          name: 'sample.' + from.toLowerCase(), mimeType: 'text/plain', buffer: Buffer.from(draft),
        });
        break;
      case 'switch':
        await directionButton.click();
        break;
      case 'convert':
        await button('Convert to ' + to).click();
        break;
      case 'reverse':
        draft = await output.inputValue();
        await button('Use result as input').click();
        break;
      case 'findSame':
      case 'findOther': {
        await page.locator('.discover-search-trigger:visible').first().click();
        const search = dialog.getByRole('searchbox');
        await search.fill(from + ' to ' + to);
        if (event.type === 'findSame') await search.press('Enter');
        else await dialog.getByRole('link').first().click();
        await expect(dialog, label).toBeHidden();
        break;
      }
      default: assert.fail(label);
    }
    await expect(input, label).toHaveValue(draft);
    await expect(directionButton, label).toHaveAttribute('aria-pressed', 'true');
    await expect(page, label).toHaveURL(url + hash);
    await expect(output, label).toHaveValue(ready ? new RegExp('^' + draft.trim() + '\\s*$') : '');
    await expect(button('Download ' + to), label).toBeEnabled({ enabled: ready });
    covered.add(label);
    previous = state.value;
  }
  assert.equal(covered.size, 24);
  console.log('XState verified', covered.size, 'converter transitions in', steps.length, 'browser steps.');
}

const cacheDir = await mkdtemp(join(tmpdir(), 'converter-model-'));
let server;
let browser;
try {
  server = await createServer({ cacheDir, optimizeDeps: { include: ['yaml'] }, server: { host: '127.0.0.1', port: 0, hmr: false } });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: env.STRATA_BROWSER });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const unexpected = [];
  page.on('pageerror', error => unexpected.push(error.message));
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.protocol === 'data:') return route.continue();
    unexpected.push(url.origin);
    return route.abort();
  });
  await check(page, origin);
  assert.deepEqual(unexpected, []);
} finally {
  await browser?.close();
  await server?.close();
  await rm(cacheDir, { recursive: true, force: true });
}
