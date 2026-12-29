// Use browser SVG 2 geometry as the reference for imported shapes and nested viewports.
import assert from 'node:assert/strict';
import { argv, env } from 'node:process';
import { chromium, firefox } from '@playwright/test';
import { svgFigure } from '../../src/diagram/export.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';
import { figureBoard } from '../../src/diagram/scene.js';
import { readSvgFile } from '../../src/diagram/svg-file.js';

const frame = (content) => `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">${content}</svg>`;
const corners = (rx) => frame(`<rect x="40" y="40" width="100" height="60" rx="${rx}" ry="22"/>`);
const clone = (tag, x) => frame(`<defs>
    <${tag} id="badge" x="${x}" y="8" width="20" height="20" viewBox="10 10 20 20">
      <rect x="10" y="10" width="20" height="20"/>
    </${tag}>
  </defs>
  <use href="#badge" x="18" y="28" width="40" height="40"/>`);

async function roundTrip(source) {
  const signal = AbortSignal.timeout(10_000);
  const result = await readSvgFile(new File([source], 'Shapes.svg'), signal);
  assert.equal(result.issue, undefined);
  assert.deepEqual(result.notes, []);
  const packed = await packDrawingFile('project', [result.project], result.project.assets, undefined, signal);
  const reopened = await openDrawingFile(new File([packed], 'Shapes.strata-diagram'), signal);
  const scene = figureBoard(reopened.entries[0].pages[0]);
  return svgFigure(scene, { title: 'Shapes', transparent: true }, new Map(), { box: result.frame, regions: [] });
}

async function bounds(page, markup) {
  return page.evaluate(async svg => {
    const image = new Image();
    image.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 160;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, 320, 160);
    const { data } = ctx.getImageData(0, 0, 320, 160);
    let left = 320, top = 160, right = 0, bottom = 0;
    for (let y = 0; y < 160; y++) for (let x = 0; x < 320; x++) {
      if (data[4 * (y * 320 + x) + 3] < 128) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
    if (!right) return null;
    const corner = data[4 * ((top + 2) * 320 + left + 2) + 3] >= 128;
    return { bounds: [left, top, right, bottom], corner };
  }, markup);
}

const engine = { chromium, firefox }[argv[2] ?? 'chromium'];
const browser = await engine.launch({ executablePath: env.STRATA_BROWSER });
try {
  const page = await browser.newPage({ offline: true });
  assert.notDeepEqual(await bounds(page, clone('svg', 16)), await bounds(page, clone('svg', 0)),
    'The browser must distinguish a missing viewport offset.');
  assert.notDeepEqual(await bounds(page, corners(-12)), await bounds(page, corners(0)),
    'A zero radius must produce a square corner, unlike a discarded negative radius.');
  for (const [name, source] of Object.entries({
    'nested SVG': clone('svg', 16),
    'positioned symbol': clone('symbol', '10%'),
    'nested viewport origins': frame(`<defs>
      <svg id="dot" x="10" y="5" width="40" height="20" viewBox="15 -8 40 20">
        <rect x="20" y="-5" width="30" height="12"/>
      </svg>
    </defs>
    <svg x="24" y="20" width="200" height="120" viewBox="-10 2 100 60">
      <use href="#dot" x="15" y="10" width="60" height="30"/>
    </svg>`),
    'horizontal radius': frame('<ellipse cx="80" cy="60" rx="10%"/>'),
    'vertical radius': frame('<ellipse cx="80" cy="60" ry="10%"/>'),
    'discarded negative radius': frame('<ellipse cx="80" cy="60" rx="-12" ry="22"/>'),
    'rounded corners': corners(-12),
    'square corners': corners(0),
    'spaced transforms': frame('<path transform="translate (30,15) scale (2)" d="M10 10h20v25h-20Z"/>'),
  })) {
    const expected = await bounds(page, source);
    assert.ok(expected, name);
    assert.deepEqual(await bounds(page, await roundTrip(source)), expected, name);
    console.log(engine.name(), name, expected);
  }
} finally {
  await browser.close();
}
