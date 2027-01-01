import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { drawioDocument } from '../src/diagram/drawio.js';
import { readDrawioFile } from '../src/diagram/drawio-file.js';
import { editableDiagramIds, visibleDiagramObjects } from '../src/diagram/layers.js';
import { edgePath, resizeItem, shapeMap, translateItem, withEditedLabel } from '../src/diagram/model.js';
import { openDrawingFile, packDrawingFile } from '../src/diagram/project-file.js';
import { figureScene } from '../src/diagram/scene.js';
import { readVisioFile } from '../src/diagram/visio-file.js';
import { visioLabelFixture } from './diagram-visio-fixture.mjs';

const cells = values => Object.entries(values).map(([name, value]) => `<Cell N="${name}" V="${value}"/>`).join('');
const rectangle = [[0, 0], [2, 0], [2, 1], [0, 1], [0, 0]];
const shape = (id, body) => `<Shape ID="${id}" Type="Shape">${body}</Shape>`;
const geometry = (points, flags = {}) => '<Section N="Geometry" IX="0">' + cells(flags) + points.map(([X, Y], i) =>
  `<Row IX="${i + 1}" T="${i ? 'LineTo' : 'MoveTo'}">${cells({ X, Y })}</Row>`).join('') + '</Section>';

function box(id, PinX, { label = '', points = rectangle, flags, extra, site } = {}) {
  const position = cells({ PinX, PinY: 5, Width: 2, Height: 1, LocPinX: 1, LocPinY: .5, FillPattern: 0, LinePattern: 1, ...extra });
  const connection = site === undefined ? '' : '<Section N="Connection"><Row IX="0">' +
    cells({ X: site, Y: .5, DirX: 1, DirY: 0, Type: 0 }) + '</Row></Section>';
  return shape(id, position + geometry(points, flags) + connection + '<Text>' + label + '</Text>');
}

async function drawing(shapes, { connects = '', layers = '' } = {}) {
  const input = new ZipReader(new BlobReader(new Blob([await visioLabelFixture({ label: 'Source' })])));
  const output = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  try {
    for (const entry of await input.getEntries()) {
      let text = await entry.getData(new TextWriter());
      if (entry.filename === 'visio/pages/page1.xml') text = text.replace(/<Shapes>.*<\/Shapes>/s, '<Shapes>' + shapes + '</Shapes>' + connects);
      if (entry.filename === 'visio/pages/pages.xml') text = text.replace('</PageSheet>', layers + '</PageSheet>');
      await output.add(entry.filename, new TextReader(text));
    }
  } finally { await input.close(); }
  const signal = AbortSignal.timeout(5000);
  const { project } = await readVisioFile(new File([await output.close()], 'Plan.vsdx'), signal);
  const saved = await packDrawingFile('project', [project], project.assets, null, signal);
  const { entries: [copy] } = await openDrawingFile(new File([saved], 'Plan.strata-diagram'), signal);
  return copy.pages[0];
}

test('Visio cached field text stays between runs and remains editable without exposing hidden labels', async () => {
  const label = 'Order <fld IX="0">A&amp;B</fld> <cp IX="0"/>at <fld IX="1">72</fld>%';
  const page = await drawing(box(1, 2, { label }) + box(2, 6, { label, extra: { HideText: true } }));
  assert.deepEqual(page.objects.map(item => item.label), ['Order A&B at 72%', '']);
  page.objects[0] = withEditedLabel(page.objects[0], page.objects[0].label.replace('72%', '84%'));
  const exported = await drawioDocument([page], AbortSignal.timeout(5000));
  assert.match(exported, /Order A&amp;B at 84%/);
  assert.doesNotMatch(exported, /72%/);
});

test('Visio boolean layer and geometry flags match numeric flags on visible and editable objects', async () => {
  for (const [off, on] of [['false', 'true'], [0, 1]]) {
    const layers = '<Section N="Layer"><Row IX="0">' + cells({ Name: 'Private', Visible: off }) +
      '</Row><Row IX="1">' + cells({ Name: 'Reference', Visible: on, Lock: on }) + '</Row></Section>';
    const { objects, layers: copied } = await drawing(
      box(1, 1, { label: 'Public' }) + box(2, 3, { label: 'Private', extra: { LayerMember: 0 } }) +
      box(3, 5, { label: 'Reference', extra: { LayerMember: 1 } }) + box(4, 7, { flags: { NoShow: on } }), { layers });
    assert.deepEqual(visibleDiagramObjects(objects, copied).map(item => item.label), ['Public', 'Reference']);
    assert.deepEqual([...editableDiagramIds(objects, copied)], [1]);
    assert.equal(objects.find(item => item.id === 2).label, 'Private');
  }
});

test('Visio crossed four-corner paths keep both diagonals while simple rectangles stay native', async () => {
  const points = [[0, 0], [2, 1], [2, 0], [0, 1], [0, 0]];
  const { objects } = await drawing(box(1, 2) + box(2, 6, { points }));
  assert.equal(objects[0].contours, undefined);
  assert.deepEqual(objects[1].contours[0].commands.map(entry => entry.values),
    [[0, 100], [100, 0], [100, 100], [0, 0], [0, 100]]);
  const resized = resizeItem(objects[1], [480 + 240, -528 + 120]);
  assert.match(figureScene([resized])[0].paths[0].d, /M 480 -408 L 720 -528 L 720 -408 L 480 -528/);
});

function linked(start, end, point = 'ToCell="Connections.X1" ToPart="100"', { flags = {}, style = {}, label = '' } = {}) {
  const first = box(1, 2, { site: start - 1 }), second = box(2, 6, { site: end - 5 });
  const edge = shape(3, cells({ BeginX: start, BeginY: 5, EndX: end, EndY: 5, PinX: start, PinY: 5,
    LocPinX: 0, LocPinY: 0, Width: end - start, Height: 0, ...style }) +
    geometry([[0, 0], [end - start, 0]], { NoFill: 1, ...flags }) + '<Text>' + label + '</Text>');
  const connects = '<Connects><Connect FromSheet="3" FromCell="BeginX" FromPart="9" ToSheet="1" ' + point +
    '/><Connect FromSheet="3" FromCell="EndX" FromPart="12" ToSheet="2" ' + point + '/></Connects>';
  return drawing(first + second + edge, { connects });
}

test('Visio interior connection points follow their owner through resize, move and editable export', async () => {
  const page = await linked(1.5, 6.5);
  const [left, right, edge] = page.objects;
  assert.deepEqual(edgePath(edge, shapeMap(page.objects)), [[144, -480], [624, -480]]);
  page.objects[0] = resizeItem(left, [left.x + 320, left.y + 128]);
  page.objects[1] = translateItem(right, 24, 42);
  assert.deepEqual(edgePath(edge, shapeMap(page.objects)), [[176, -464], [648, -438]]);
  const signal = AbortSignal.timeout(5000);
  const xml = await drawioDocument([page], signal);
  const { project } = await readDrawioFile(new File([xml], 'Plan.drawio'), null, signal);
  const copy = project.pages[0].objects.find(item => item.kind === 'edge');
  assert.deepEqual([copy.from.port.fixed, copy.to.port.fixed], [[.25, .5], [.75, .5]]);
});

test('Visio boundary sites and whole-shape glue still use the shape outline', async () => {
  const { objects } = await linked(3, 5);
  assert.deepEqual(edgePath(objects[2], shapeMap(objects)), [[288, -480], [480, -480]]);
  const dynamic = await linked(2, 6, 'ToCell="PinX" ToPart="3"');
  for (const edge of [objects[2], dynamic.objects[2]]) {
    assert.deepEqual([edge.from.port.id, edge.to.port.id], [1, 2]);
    assert.equal(edge.from.port.fixed, undefined);
    assert.equal(edge.to.port.fixed, undefined);
  }
});

test('Visio hidden connector strokes do not erase independent text or invent visible arrows', async () => {
  for (const settings of [{ flags: { NoShow: true } }, { flags: { NoLine: 1 } }, { style: { LinePattern: 0 } }]) {
    const { objects } = await linked(1.5, 6.5, 'ToPart="100"', {
      flags: settings.flags, style: { ...settings.style, EndArrow: 5 }, label: 'Gate <fld IX="0">23</fld>',
    });
    const edge = objects.find(item => item.kind === 'edge');
    assert.equal(edge?.label, 'Gate 23');
    assert.deepEqual(edge.from.port.fixed, [.25, .5]);
    const figure = figureScene(objects).find(item => item.id === edge.id);
    assert.deepEqual(figure.paths, []);
    assert.deepEqual(figure.labels.map(label => label.value), ['Gate 23']);
  }
  const hidden = await linked(3, 5, 'ToPart="100"', { flags: { NoShow: 1 } });
  assert.deepEqual(hidden.objects.map(item => item.kind), ['shape', 'shape']);
});
