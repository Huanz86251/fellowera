// Compare legacy draw.io geometry before and after editing with an independent maxGraph reader.
import assert from 'node:assert/strict';
import { env } from 'node:process';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chromium } from '@playwright/test';
import { readDrawioFile } from '../../src/diagram/drawio-file.js';
import { drawioDocument } from '../../src/diagram/drawio.js';
import { figureBoard } from '../../src/diagram/scene.js';

const samples = {
  directed: { sourceStyle: 'direction=north;anchorPointDirection=1;', style: 'exitX=1;exitY=0.5;exitPerimeter=0;entryX=0;entryY=0.5;' },
  defaultAnchor: { sourceStyle: 'direction=north;', style: 'exitX=0.75;exitY=0.375;exitPerimeter=0;' },
  noDirection: { sourceStyle: 'direction=north;anchorPointDirection=0;', style: 'exitX=1;exitY=0.5;exitPerimeter=0;entryX=0;entryY=0.5;' },
  inside: { style: 'exitX=0.75;exitY=0.375;exitPerimeter=0;entryX=0.2;entryY=0.5;entryPerimeter=0;' },
  center: { style: 'exitX=0.5;exitY=0.5;exitPerimeter=0;entryX=0;entryY=0.5;' },
  wide: { width: 2100, x: 2420, y: 77, style: 'exitX=0.30149;exitY=1;exitPerimeter=0;' },
  rotatedInside: { sourceStyle: 'rounded=1;direction=north;anchorPointDirection=1;', style: 'exitX=0.75;exitY=0.375;exitPerimeter=0;' },
  rotatedDecision: { targetStyle: 'shape=rhombus;perimeter=rhombusPerimeter;direction=south;anchorPointDirection=1;',
    style: 'entryX=1;entryY=0.25;' },
  wideRounded: { width: 2350, x: 2770, y: 77, sourceStyle: 'rounded=1;', style: 'exitX=0.50149;exitY=1;exitPerimeter=0;' },
  roundedBend: { sourceStyle: 'rounded=1;', bends: [[235, 80]] },
  roundedInside: { sourceStyle: 'rounded=1;', style: 'exitX=0.75;exitY=0.375;exitPerimeter=0;' },
  decision: { sourceStyle: 'shape=rhombus;perimeter=rhombusPerimeter;' },
  decisionRay: { sourceStyle: 'shape=rhombus;perimeter=rhombusPerimeter;', style: 'exitX=1;exitY=0.25;' },
  ellipseCenter: { sourceStyle: 'shape=ellipse;perimeter=ellipsePerimeter;', style: 'exitX=0.5;exitY=0.5;exitPerimeter=0;' },
  triangleSteep: { sourceStyle: 'shape=triangle;perimeter=trianglePerimeter;', x: 175, y: 410 },
  ellipseToDecision: { sourceStyle: 'shape=ellipse;perimeter=ellipsePerimeter;',
    targetStyle: 'shape=rhombus;perimeter=rhombusPerimeter;', bends: [[210, 55], [266, 212]] },
  triangleInterior: { targetStyle: 'shape=triangle;perimeter=trianglePerimeter;', style: 'entryX=0.3;entryY=0.45;entryPerimeter=0;' },
  horizontal: { y: 30 },
  diagonal: {},
  steep: { y: 350 },
  bends: { bends: [[220, 50], [220, 190]] },
  anchored: { style: 'exitX=1;exitY=0.25;entryX=0;entryY=0.75;' },
  inset: { style: 'exitX=0.75;exitY=0.375;entryX=0;entryY=0.5;' },
  fixedExit: { style: 'exitX=1;exitY=0.25;exitPerimeter=0;' },
  fixedEntry: { style: 'entryX=0;entryY=0.75;entryPerimeter=0;' },
  bothFixed: { style: 'exitX=1;exitY=0.25;exitPerimeter=0;entryX=0;entryY=0.75;entryPerimeter=0;' },
};

async function inspect(page, sample) {
  const { y = 130, x = 300, width = 120, sourceStyle = '', targetStyle = '', style = '', bends } = sample;
  const points = (bends ?? []).map(([x, y]) => `<mxPoint x="${x}" y="${y}"/>`).join('');
  const xml = sample.source ?? `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="in" value="Review &amp; correct" style="shape=rectangle;${sourceStyle}" vertex="1" parent="1">
      <mxGeometry x="40" y="30" width="${width}" height="80" as="geometry"/></mxCell>
    <mxCell id="out" value="Archive" style="shape=rectangle;${targetStyle}" vertex="1" parent="1">
      <mxGeometry x="${x}" y="${y}" width="120" height="80" as="geometry"/></mxCell>
    <mxCell id="link" value="Send" style="edgeStyle=none;${style}" edge="1" parent="1" source="in" target="out">
      <mxGeometry relative="1" as="geometry">${points && `<Array as="points">${points}</Array>`}</mxGeometry>
    </mxCell></root></mxGraphModel>`;
  return page.evaluate(source => {
    const container = document.body.appendChild(document.createElement('div'));
    const graph = new window.maxGraph.Graph(container);
    try {
      const model = new DOMParser().parseFromString(source, 'application/xml').querySelector('mxGraphModel');
      new window.maxGraph.ModelXmlSerializer(graph.getDataModel()).import(model.outerHTML);
      graph.view.validate();
      const [edge] = graph.getChildEdges(graph.getDefaultParent());
      const origin = graph.view.getState(edge.source);
      const points = graph.view.getState(edge).absolutePoints.map(p => [p.x - origin.x, p.y - origin.y]);
      return { source, points, labels: [edge.source.value, edge.value, edge.target.value] };
    } finally {
      graph.destroy();
      container.remove();
    }
  }, xml);
}

function compare(name, actual, expected) {
  assert.equal(actual.length, expected.length, name);
  // mxGraph rounds fixed ports to pixels. The exporter also shifts the page to the visible bounds.
  for (const [i, [x, y]] of expected.entries()) {
    assert.ok(Math.hypot(x - actual[i][0], y - actual[i][1]) < 1, `${name} point ${i} expected ${x},${y}, got ${actual[i]}`);
  }
}

const browser = await chromium.launch({ executablePath: env.STRATA_BROWSER });
try {
  const page = await browser.newPage({ offline: true });
  const [bundle] = await build({ configFile: false, logLevel: 'silent', publicDir: false,
    build: { write: false, minify: false, lib: { entry: fileURLToPath(import.meta.resolve('@maxgraph/core')),
      name: 'maxGraph', formats: ['iife'] } } });
  await page.addScriptTag({ content: bundle.output[0].code });
  for (const [name, sample] of Object.entries(samples)) {
    const original = await inspect(page, sample);
    const signal = AbortSignal.timeout(10_000);
    const imported = await readDrawioFile(new File([original.source], name + '.drawio'), null, signal);
    assert.equal(imported.issue, undefined);
    assert.deepEqual(imported.notes, []);
    const [board] = imported.project.pages;
    const edge = board.objects.find(item => item.kind === 'edge');
    const origin = board.objects.find(item => item.id === edge.from.port.id);
    const path = figureBoard(board).find(item => item.id === edge.id).points;
    compare(name + ' import', path.map(([x, y]) => [x - origin.x, y - origin.y]), original.points);
    const saved = await drawioDocument([board], signal);
    const reopened = await inspect(page, { source: saved });
    assert.deepEqual(reopened.labels, original.labels);
    compare(name + ' export', reopened.points, original.points);
    if (name === 'horizontal') {
      const changed = await inspect(page, { source: saved.replace('exitY=0.5;', 'exitY=0.25;') });
      assert.throws(() => compare(name, changed.points, original.points), /point 0/);
    }
    console.log('maxGraph matched', name);
  }
} finally {
  await browser.close();
}
