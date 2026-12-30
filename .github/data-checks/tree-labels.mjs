// Compare the actual strings painted into PNGs with a reader independent of Intl.Segmenter.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { env } from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'vite';
import { fitSuggestedFilename } from '../../src/shared/io.js';

const samples = ['A', 'x\u0301', 'نَ', 'か\u3099', '각', 'กิ', '🇨🇦', '👍🏽', '👩🏽‍💻', '👨‍👩‍👧‍👦'];
const labels = samples.map(group => group.repeat(48));
const titles = samples.map(group => 'Log'.repeat(29) + 'Q' + group + '-entries');
const names = samples.map(group => 'Z'.repeat(146) + group.repeat(100));
const segments = JSON.parse(execFileSync(env.PYTHON ?? 'python3',
  ['-I', fileURLToPath(new URL('tree-clusters.py', import.meta.url))], {
    input: JSON.stringify([...labels, ...titles, ...names.map(name => name.normalize('NFC'))]),
    encoding: 'utf8', timeout: 10_000,
  }));
const prefixes = segments.map(parts => parts.reduce((all, part) => [...all, all.at(-1) + part], ['']));
for (const [i, parts] of segments.slice(0, labels.length).entries()) {
  assert.deepEqual(parts, Array(48).fill(samples[i]));
}

const [bundle] = await build({ configFile: false, logLevel: 'silent', publicDir: false,
  build: { write: false, minify: false, lib: {
    entry: fileURLToPath(new URL('../../src/reader/graph-export.js', import.meta.url)),
    name: 'visibleTree', formats: ['iife'],
  } } });
const browser = await chromium.launch({ executablePath: env.STRATA_BROWSER });
let checked = 0;
try {
  for (const fallback of [false, true]) {
    const page = await browser.newPage({ offline: true });
    if (fallback) await page.evaluate(() => { Intl.Segmenter = undefined; });
    await page.addScriptTag({ content: bundle.output[0].code });
    const result = await page.evaluate(async ({ labels, titles }) => {
      const lines = [], files = [];
      const fill = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        lines.push([text, this.measureText(text).width]);
        return fill.call(this, text, ...args);
      };
      HTMLAnchorElement.prototype.click = function () { files.push(this.download); };
      const cards = labels.map((label, i) => ({ label, node: label, x: 0, y: i * 82, level: 1 }));
      const outputs = [];
      for (const [index, caption] of titles.entries()) {
        const width = 116 + index * 10;
        const geometry = { width, height: 82 };
        const layout = { nodes: cards, edges: [], width, height: 82 * labels.length, geometry };
        await window.visibleTree.downloadDiagram(layout, 17, caption, text => text);
        outputs.push({ width: width - 28, lines: lines.splice(0) });
      }
      return { outputs, files };
    }, { labels, titles });
    assert.equal(result.files.length, titles.length);
    for (const { width, lines } of result.outputs) {
      assert.equal(lines.length, 2 * labels.length);
      for (const [index, [line, measured]] of lines.entries()) {
        const i = Math.floor(index / 2);
        assert.ok(measured <= width && line.endsWith('…'), JSON.stringify([width, measured, line]));
        assert.ok(prefixes[i].includes(line.slice(0, -1)), 'Partial cluster in ' + line);
        checked++;
      }
    }
    for (const [i, name] of result.files.entries()) {
      const expected = prefixes[i + labels.length].findLast(text => text.length <= 90);
      assert.equal(name, expected + '-tree.png');
    }
    await page.close();
  }
} finally { await browser.close(); }

for (const [i, name] of names.entries()) {
  const expected = prefixes[i + 2 * labels.length].findLast(text => new TextEncoder().encode(text + '.png').length <= 240);
  assert.equal(fitSuggestedFilename(name, '.png'), expected + '.png');
}
console.log('utf8proc checked', checked, 'painted labels and details,', titles.length * 2 + names.length, 'download names.');
