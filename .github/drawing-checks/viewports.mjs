// Use browser SVG 2 geometry as the reference for imported shapes and nested viewports.
import assert from 'node:assert/strict';
import { argv, env } from 'node:process';
import { chromium, firefox } from '@playwright/test';
import { svgFigure } from '../../src/diagram/export.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';
import { figureBoard } from '../../src/diagram/scene.js';
import { svgPaint, svgRules } from '../../src/diagram/svg-style.js';
import { readSvgFile } from '../../src/diagram/svg-file.js';

const frame = (content) => `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160">${content}</svg>`;
const corners = (rx) => frame(`<rect x="40" y="40" width="100" height="60" rx="${rx}" ry="22"/>`);
const clone = (tag, x) => frame(`<defs>
    <${tag} id="badge" x="${x}" y="8" width="20" height="20" viewBox="10 10 20 20">
      <rect x="10" y="10" width="20" height="20"/>
    </${tag}>
  </defs>
  <use href="#badge" x="18" y="28" width="40" height="40"/>`);

// Five nested groups exercise repeated ancestor classes. Let the browser decide
// which paths satisfy each combination of child and descendant combinators.
async function checkSelectors(page) {
  let paths = [[]];
  for (let depth = 0; depth < 5; depth++) {
    paths = paths.flatMap(path => [[...path, 'a'], [...path, 'b']]);
  }
  let selectors = ['rect'];
  for (let depth = 0; depth < 3; depth++) {
    selectors = selectors.flatMap(tail => ['.a ', '.b ', '.a > ', '.b > '].map(head => head + tail));
  }
  paths.push(['a b'], ['a\u00a0b'], ['a\tb'], ['draft-x'], ['123'], ['draft-x a']);
  selectors.push('g.a/**/.b rect', '.a /* label */ .b rect', '.a\t.b rect', '.a\nrect',
    '.draft\\-x rect', '.draft\\2d x rect', '.\\31 23 rect', '.draft\\00002dx.a rect');
  const expected = await page.evaluate(({ paths, selectors }) => {
    const svg = name => document.createElementNS('http://www.w3.org/2000/svg', name);
    return paths.map(path => {
      let parent = svg('svg');
      for (const value of path) {
        const child = svg('g');
        child.setAttribute('class', value);
        parent.append(child);
        parent = child;
      }
      const rect = svg('rect');
      parent.append(rect);
      return selectors.map(selector => rect.matches(selector));
    });
  }, { paths, selectors });
  const rules = selectors.map(selector => {
    const [rule] = svgRules([{ body: selector + ' { display: none }' }], () => assert.fail(selector));
    return rule;
  });
  const node = { name: 'rect', attrs: {} };
  const errors = [];
  for (const [i, path] of paths.entries()) {
    const ancestors = [{ name: 'svg', attrs: {} }, ...path.map(value => ({ name: 'g', attrs: { class: value } }))];
    for (const [j, rule] of rules.entries()) {
      if (rule.matches(node, ancestors) !== expected[i][j]) errors.push([path, selectors[j], expected[i][j]]);
    }
  }
  assert.deepEqual(errors.slice(0, 3), [], errors.length + ' SVG selector mismatches');
  console.log('SVG selectors matched the browser in', paths.length * selectors.length, 'cases.');
}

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

// Rasterizing into a fixed canvas can hide a change in the physical page size.
// Read SVG lengths in CSS pixels, allowing for millimetre rounding on export.
async function intrinsicSize(page, source) {
  return page.evaluate(markup => {
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    document.body.replaceChildren(svg);
    return [svg.width, svg.height].map(length => Math.round(length.baseVal.value * 100) / 100);
  }, source);
}

async function bounds(page, markup, probes = []) {
  return page.evaluate(async ({ svg, probes }) => {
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
    const samples = probes.map(([x, y]) => {
      const start = 4 * (320 * y + x);
      return [...data.slice(start, start + 4)];
    });
    return { bounds: [left, top, right, bottom], corner, samples };
  }, { svg: markup, probes });
}

// A hidden draft can reappear without changing the outer bounds. Sample each
// swatch well inside its edges so antialiasing cannot mask a cascade error.
async function checkSwatches(page) {
  const names = ['plain', 'café', 'cafe\u0301', '仮稿', '📍', 'مستودع', 'v\u00a02', 'final'];
  const source = frame(`<style>
    rect { fill: #949494 }
    .café { fill: #003399 }
    .cafe\\301 { fill: #cc3300 }
    .仮稿 { display: none }
    #\\1f4cd { fill: #006600 }
    .مستودع { fill: #cc0099 }
    .v\u00a02 { fill: #660033 }
  </style>` + names.map((name, i) =>
    `<rect x="${40 * i + 4}" y="16" width="32" height="32" id="${name}" class="${name}"/>`).join(''));
  const probes = names.map((_, i) => [40 * i + 20, 32]);
  const expected = await bounds(page, source, probes);
  assert.equal(new Set(expected.samples.map(String)).size, 7, 'Only the two control swatches share a colour.');
  assert.equal(expected.samples[3][3], 0);
  const visible = await bounds(page, source.replace('display: none', 'display: inline'), probes);
  assert.deepEqual(visible.bounds, expected.bounds);
  assert.notDeepEqual(visible.samples, expected.samples);
  assert.deepEqual(await bounds(page, await roundTrip(source), probes), expected, 'Saved SVG swatch colours and visibility');
  console.log('SVG colours and hidden layers matched the browser for multilingual selectors.');
}

// Firefox and Chromium resolve a percent-encoded non-ASCII href differently
// when both spellings exist as IDs. Draw the intended target directly so
// both engines test the same single UTF-8 decode, including a literal %.
async function checkFragments(page) {
  const small = 'width="24" height="24" fill="#006600"';
  const large = 'width="44" height="32" fill="#990000"';
  const defs = [`<rect id="café" ${small}/>`, `<rect id="caf%C3%A9" ${large}/>`];
  const probes = [[20, 12], [48, 16]];
  const direct = shape => bounds(page, frame(`<rect x="16" y="8" ${shape}/>`), probes);
  const green = await direct(small);
  const red = await direct(large);
  assert.deepEqual(green.bounds, [16, 8, 40, 32]);
  assert.deepEqual(red.bounds, [16, 8, 60, 40]);
  assert.notDeepEqual(green.samples, red.samples);
  for (const order of [defs, defs.toReversed()]) {
    for (const [id, expected] of [['café', green], ['caf%C3%A9', green], ['caf%25C3%25A9', red]]) {
      const source = frame(`<defs>${order.join('')}</defs><use href="#${id}" x="16" y="8"/>`);
      assert.deepEqual(await bounds(page, await roundTrip(source), probes), expected, id);
    }
  }
  console.log('SVG symbol bounds and colours matched all six single-decode controls.');
}

async function checkDashes(page) {
  const sample = frame(`<g font-size="24" stroke-width="10" stroke-dasharray=".5em, 1em">
    <rect font-size="12"/><rect font-size="12" stroke-dasharray=".5em 1em"/>
  </g>`);
  await page.setContent(sample);
  const { group, children, expected } = await page.evaluate(() => {
    const attributes = node => Object.fromEntries([...node.attributes].map(item => [item.name, item.value]));
    const shapes = [...document.querySelectorAll('rect')];
    return {
      group: attributes(document.querySelector('g')),
      children: shapes.map(attributes),
      expected: shapes.map(node => getComputedStyle(node).strokeDasharray.split(/[\s,]+/).map(Number.parseFloat)),
    };
  });
  assert.notDeepEqual(expected[0], expected[1], 'Inherited and redefined dashes have different lengths.');
  const parent = svgPaint({ attrs: group }, {}, [], []);
  const values = children.map(attrs => svgPaint({ attrs }, parent, [], [])['stroke-dasharray'].split(/[\s,]+/).map(Number));
  assert.deepEqual(values, expected, 'Stroke lengths should use the font at declaration.');
}

const engine = { chromium, firefox }[argv[2] ?? 'chromium'];
const browser = await engine.launch({ executablePath: env.STRATA_BROWSER });
try {
  const page = await browser.newPage({ offline: true });
  await checkSelectors(page);
  await checkSwatches(page);
  await checkDashes(page);
  await checkFragments(page);
  const icon = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="10em" height="5em" style="font-size:${size}px">
    <rect width="100%" height="100%"/></svg>`;
  const expectedSize = await intrinsicSize(page, icon(20));
  assert.notDeepEqual(expectedSize, await intrinsicSize(page, icon(16)), 'Equal aspect ratios can have different sizes.');
  assert.deepEqual(await intrinsicSize(page, await roundTrip(icon(20))), expectedSize, 'Font-relative page size');
  assert.notDeepEqual(await bounds(page, clone('svg', 16)), await bounds(page, clone('svg', 0)),
    'The browser must distinguish a missing viewport offset.');
  assert.notDeepEqual(await bounds(page, corners(-12)), await bounds(page, corners(0)),
    'A zero radius must produce a square corner, unlike a discarded negative radius.');
  for (const [name, source] of Object.entries({
    'hidden draft in repeated groups': frame(`<style>.chart > .series
      .draft { display:none }</style>
      <rect x="8" y="8" width="24" height="24"/>
      <g class="chart"><g class="series"><g class="series">
        <rect class="draft" x="64" y="8" width="24" height="24"/>
      </g></g></g>`),
    'inherited font in nested SVG': frame(`<g font-size="30">
      <svg x="1em" y="2em" width="6em" height="3em" font-size="80%">
        <rect width="100%" height="100%"/>
      </svg></g>`),
    'instance offset and symbol size': frame(`<defs>
      <symbol id="tag" viewBox="0 0 12 6" font-size="10"><rect width="12" height="6"/></symbol></defs>
      <use href="#tag" x="2em" y="1em" width="6em" height="3em" font-size="20"/>`),
    'inherited stroke width': frame(`<g stroke="#345678" stroke-width=".5em" font-size="24">
      <rect x="30" y="30" width="50" height="50" font-size="12"/></g>`),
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
