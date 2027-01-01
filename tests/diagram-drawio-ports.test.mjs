import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { readDrawioFile } from '../src/diagram/drawio-file.js';
import { drawioDocument } from '../src/diagram/drawio.js';
import { diagramFile, imageOrientationPlan, parseDiagram, resolveEnd, shapeMap } from '../src/diagram/model.js';
import { exportPresentation } from '../src/diagram/presentation.js';
import { figureBoard, figureBounds } from '../src/diagram/scene.js';

const signal = new AbortController().signal;

function drawing(shape, styles) {
  return `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="a" value="Check" vertex="1" parent="1" style="${shape}">
      <mxGeometry x="40" y="30" width="120" height="80" as="geometry"/></mxCell>
    <mxCell id="b" value="Ship" vertex="1" parent="1" style="shape=rectangle;">
      <mxGeometry x="300" y="130" width="120" height="80" as="geometry"/></mxCell>
    ${styles.map((style, index) => `<mxCell id="e${index}" edge="1" parent="1" source="a" target="b"
      style="edgeStyle=none;endArrow=none;${style}"><mxGeometry relative="1" as="geometry"/></mxCell>`).join('')}
  </root></mxGraphModel>`;
}

async function open(xml) {
  const result = await readDrawioFile(new File([xml], 'Review.drawio'), null, signal);
  assert.deepEqual(result.notes, []);
  return result.project.pages[0];
}

function close(actual, expected) {
  assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < .001, actual + ' versus ' + expected);
}

const site = (x, y) => `exitX=${x};exitY=${y};exitPerimeter=0;`;

for (const shape of ['rounded=1', 'shape=rhombus;perimeter=rhombusPerimeter', 'shape=ellipse;perimeter=ellipsePerimeter', 'triangle']) {
  test('preserves fixed sites on ' + shape + ' after resizing and re-exporting', async () => {
    const board = await open(drawing(shape, [site(.75, .375), site(.5, .5), site(.9, .2)]));
    const native = parseDiagram(await diagramFile(board).text());
    Object.assign(native.objects[0], { x: 15, y: 20, width: 200, height: 100 });
    const reopened = await open(await drawioDocument([{ ...board, objects: native.objects }], signal));
    for (const { objects } of [native, reopened]) {
      const source = objects.find(item => item.kind === 'shape' && item.width === 200);
      const [first, middle, corner] = objects.filter(item => item.kind === 'edge');
      for (const [edge, dx, dy] of [[first, 150, 37.5], [middle, 100, 50], [corner, 180, 20]]) {
        assert.equal(edge.from.port.id, source.id);
        close(resolveEnd(edge.from, shapeMap(objects)), [source.x + dx, source.y + dy]);
      }
    }
  });
}

test('projects diagonal connectors through the center onto the declared perimeter', async () => {
  for (const [style, divisor] of [
    ['rounded=1', 260 / 60], ['rhombus', 260 / 60 + 100 / 40],
    ['shape=rhombus;perimeter=rhombusPerimeter', 260 / 60 + 100 / 40],
    ['shape=triangle;perimeter=trianglePerimeter', 260 / 60 + 200 / 40],
    ['ellipse', Math.hypot(260 / 60, 100 / 40)],
  ]) {
    const { objects } = await open(drawing(style, ['']));
    close(resolveEnd(objects[2].from, shapeMap(objects)), [100 + 260 / divisor, 70 + 100 / divisor]);
  }
});

test('keeps different PowerPoint connection sites on the same ray distinct from the preset side', async () => {
  const { objects } = await open(drawing('shape=rectangle', [site(.75, .5), site(.625, .5), site(1, .5), site(.75, .5)]));
  const scene = figureBoard({ objects });
  const deck = await exportPresentation(objects, scene, figureBounds(scene), { title: 'Sites' }, new Map(), signal);
  const zip = new ZipReader(new BlobReader(deck));
  try {
    const slide = (await zip.getEntries()).find(entry => entry.filename === 'ppt/slides/slide1.xml');
    const xml = await slide.getData(new TextWriter());
    const indices = [...xml.matchAll(/<a:stCxn id="\d+" idx="(\d+)"/gu)].map(match => match[1]);
    assert.equal(indices.length, 4);
    assert.equal(new Set(indices).size, 3);
    assert.equal(indices[0], indices[3]);
    for (const [i, x] of [[0, 75000], [1, 62500], [2, 100000]]) {
      assert.ok(xml.includes(`<a:gd name="px${indices[i]}" fmla="*/ w ${x} 100000"`));
    }
  } finally { await zip.close(); }
});

test('rotates a fixed picture site without moving it to the frame', async () => {
  const { objects } = await open(drawing('shape=rectangle', [site(.75, .375)]));
  const picture = { ...objects[0], kind: 'image' };
  objects[0] = picture;
  const editable = new Set(objects.map(item => item.id));
  let current = objects;
  for (const [angle, point] of [[90, [110, 100]], [180, [70, 80]], [270, [90, 40]], [0, [130, 60]]]) {
    current = imageOrientationPlan(current, current[0], angle, undefined, editable).objects;
    close(resolveEnd(current[2].from, shapeMap(current)), point);
    close(current[2].from.point, point);
  }
});

test('keeps fixed sites when an attached line is exported as a linear dimension', async () => {
  const board = await open(drawing('shape=rectangle', [site(.75, .375)]));
  Object.assign(board.objects[2], { dimension: { mode: 'aligned', offset: 30 } });
  const { objects } = await open(await drawioDocument([board], signal));
  const edge = objects.find(item => item.dimension);
  assert.deepEqual(edge.from.port.fixed, [.75, .375]);
  const source = shapeMap(objects).get(edge.from.port.id);
  close(resolveEnd(edge.from, shapeMap(objects)), [source.x + 90, source.y + 30]);
});

test('omits hidden labels without replacing a visible child caption', async () => {
  const child = (id, label, attrs) => `<mxCell id="${id}" parent="e0" value="${label}" vertex="1" ${attrs}>
    <mxGeometry relative="1" as="geometry"/></mxCell>`;
  for (const [edge, first] of [
    ['', child('x', 'Hidden child', 'visible="0"')],
    ['', child('x', 'Hidden child', 'style="noLabel=1;"')],
    ['value="Hidden parent"', ''],
  ]) {
    const xml = drawing('rounded=1;noLabel=1', [edge ? 'noLabel=1' : ''])
      .replace('id="e0"', 'id="e0" ' + edge).replace('</root>', first + child('y', 'Pass', '') + '</root>');
    const result = await readDrawioFile(new File([xml], 'Labels.drawio'), null, signal);
    const [board] = result.project.pages;
    assert.deepEqual(board.objects.map(o => o.label), ['', 'Ship', 'Pass']);
    assert.ok(result.notes.some(note => note.code === 'labels'));
    assert.doesNotMatch(await drawioDocument([board], signal), /Hidden|Check/);
  }
});

test('resolves repeated cell IDs on each page after changing page order', async () => {
  const pages = [['Review', 'ellipse', .25], ['Release', 'rhombus', .75]];
  const xml = '<mxfile>' + pages.map(([name, shape, x]) =>
    `<diagram id="${name}" name="${name}">${drawing(shape, [site(x, .5)]).replace('Check', name)}</diagram>`
  ).join('') + '</mxfile>';
  const read = async value => {
    const result = await readDrawioFile(new File([value], 'Stages.drawio'), null, signal);
    assert.deepEqual(result.notes, []);
    return result.project.pages;
  };
  const loaded = await read(xml);
  const ordered = await read(await drawioDocument(loaded.toReversed(), signal));
  assert.deepEqual(ordered.map(p => p.name), ['Release', 'Review']);
  for (const { name, objects } of ordered) {
    const nodes = shapeMap(objects);
    const line = objects.find(item => item.kind === 'edge');
    const source = nodes.get(line.from.port.id);
    assert.equal(source.label, name);
    assert.equal(nodes.get(line.to.port.id).label, 'Ship');
    close(resolveEnd(line.from, nodes), [source.x + (name === 'Release' ? 90 : 30), source.y + 40]);
  }
});
