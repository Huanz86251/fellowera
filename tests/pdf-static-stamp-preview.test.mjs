import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { localEngine } from '@embedpdf/engine';
import { degrees, PDFDocument, PDFName, rgb } from 'pdf-lib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { composeStaticStampPreview, planStaticStampPreview, staticStampOperatorsSafe } from '../src/pdf/static-stamp-preview.js';

async function staticStampFixture({ blend, ordinaryBlend, uprightRect = [260, 174, 378, 214] } = {}) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([480, 570]);
  const { context } = pdf;
  page.setCropBox(27, 37, 409, 469);
  page.setRotation(degrees(90));
  page.node.set(PDFName.of('UserUnit'), context.obj(1.25));
  if (blend || ordinaryBlend) page.drawRectangle({ x: 0, y: 0, width: 480, height: 570, color: rgb(1, .75, 0) });
  const refs = [];
  for (const [rect, flags, paint, mode] of [
    [[80, 170, 198, 210], 4, '0 1 0 rg 0 0 118 40 re f', ordinaryBlend],
    [uprightRect, 20, '1 0 1 rg 0 0 118 40 re f 0 1 1 rg 0 0 16 24 re f', blend],
  ]) {
    const Resources = mode ? { ExtGState: { Blend: { Type: 'ExtGState', BM: mode } } } : {};
    const ap = context.register(context.flateStream(mode ? '/Blend gs ' + paint : paint, {
      Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 118, 40], Resources,
    }));
    const ref = context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: rect, F: flags, P: page.ref, AP: { N: ap } }));
    refs.push(ref);
    page.node.addAnnot(ref);
  }
  return { bytes: await pdf.save({ useObjectStreams: false }), ids: refs.map(({ objectNumber }) => objectNumber + 'R') };
}

function colorBounds(canvas, color) {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  let left = width, top = height, right = -1, bottom = -1;
  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    if (data[offset + 3] !== 255 || !color.every((value, index) => Math.abs(value - data[offset + index]) < 3)) continue;
    const x = pixel % width, y = Math.floor(pixel / width);
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  return right >= left ? [left, top, right - left + 1, bottom - top + 1] : null;
}

const cyan = [0, 255, 255], magenta = [255, 0, 255], green = [0, 255, 0];

test('renders complete UserUnit stamp appearances with the physical top-left anchor and ordinary marks intact', async () => {
  const { bytes, ids } = await staticStampFixture();
  const loading = getDocument({ data: bytes, verbosity: 0 });
  try {
    const page = await (await loading.promise).getPage(1);
    const annotations = await page.getAnnotations({ intent: 'display' });
    assert.deepEqual(annotations.map(({ id }) => id), ids);
    assert.equal(page.userUnit, 1.25);
    const ops = await page.getOperatorList({ intent: 'display' });
    for (const [rotation, scale, ratio, expected] of [
      [90, 1, 1, [221.25, 291.25, 147.5, 50]],
      [180, 1, 1, [220, 221.25, 147.5, 50]],
      [270, 1, 1, [365, 220, 147.5, 50]],
      [90, .8, 2, [177, 233, 118, 40]],
    ]) {
      const viewport = page.getViewport({ scale, rotation });
      const plan = planStaticStampPreview(annotations, viewport, ratio);
      assert.ok(plan, `rotation ${rotation}, device ratio ${ratio}`);
      assert.equal(staticStampOperatorsSafe(ops, plan.stamps, OPS), true);
      assert.deepEqual(plan.viewport.transform, viewport.transform);
      assert.deepEqual(plan.viewport.clone().transform, viewport.transform);
      assert.equal(viewport.userUnit, 1.25);
      const [stamp] = plan.stamps;
      assert.equal(stamp.id, ids[1]);
      assert.deepEqual(stamp.rect, [260, 174, 378, 214]);
      assert.deepEqual(Object.values(stamp.box), expected);
      const width = Math.floor(viewport.width * ratio), height = Math.floor(viewport.height * ratio);
      const canvas = createCanvas(width, height), ordinary = createCanvas(width, height);
      const transform = ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0];
      await page.render({ canvas: ordinary, viewport, transform }).promise;
      await page.render({ canvas, viewport: plan.viewport, transform, annotationCanvasMap: plan.annotationCanvasMap }).promise;
      const appearance = plan.annotationCanvasMap.get(ids[1]);
      assert.deepEqual([appearance.width, appearance.height], [Math.ceil(expected[2] * ratio), Math.ceil(expected[3] * ratio)]);
      assert.deepEqual(colorBounds(appearance, cyan).slice(2), ratio === 2 ? [32, 48] : [20, 30]);
      assert.equal(colorBounds(canvas, magenta), null);
      assert.equal(composeStaticStampPreview(canvas, plan, ratio), true);
      const position = colorBounds(canvas, magenta);
      assert.ok(position[2] > position[3]);
      assert.ok(position.slice(0, 2).every((coordinate, index) => Math.abs(coordinate - expected[index] * ratio) <= 1));
      assert.deepEqual(colorBounds(canvas, green), colorBounds(ordinary, green));
    }
  } finally { await loading.destroy(); }
});

test('keeps a full upright appearance whose unrotated rectangle extends past the crop', async () => {
  const { bytes } = await staticStampFixture({ uprightRect: [396, 174, 514, 214] });
  const loading = getDocument({ data: bytes, verbosity: 0 });
  try {
    const page = await (await loading.promise).getPage(1);
    const [ordinary, upright] = await page.getAnnotations({ intent: 'display' });
    for (const scale of [.767, .8, 1]) {
      const viewport = page.getViewport({ scale });
      const plan = planStaticStampPreview([ordinary, upright], viewport);
      assert.ok(plan);
      const { box } = plan.stamps[0];
      assert.ok(Math.abs(box.y + box.height - viewport.height) < 1e-10);
      assert.equal(staticStampOperatorsSafe(await page.getOperatorList(), plan.stamps, OPS), true);
      const canvas = createCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
      await page.render({ canvas, viewport: plan.viewport, annotationCanvasMap: plan.annotationCanvasMap }).promise;
      assert.equal(composeStaticStampPreview(canvas, plan), true);
      const [left, top, width, height] = colorBounds(canvas, magenta);
      const edges = [left, top, left + width, top + height];
      const expected = [box.x, box.y, Math.min(canvas.width, box.x + box.width), Math.min(canvas.height, box.y + box.height)];
      assert.ok(edges.every((value, index) => Math.abs(value - expected[index]) <= 1), JSON.stringify({ scale, edges, expected }));
      assert.equal(planStaticStampPreview([ordinary, { ...upright, rect: [397, 174, 515, 214] }], viewport), null);
    }
  } finally { await loading.destroy(); }
});

test('falls back before a rotated or near annotation intersects the corrected box and before ambiguous paints', async () => {
  const { bytes } = await staticStampFixture();
  const loading = getDocument({ data: bytes, verbosity: 0 });
  try {
    const page = await (await loading.promise).getPage(1);
    const [ordinary, upright] = await page.getAnnotations({ intent: 'display' });
    const viewport = page.getViewport({ scale: 1 });
    const planWith = (rect) => planStaticStampPreview([{ ...ordinary, rect }, upright], viewport);
    assert.equal(planWith([280, 240, 316, 300]), null);
    assert.equal(planWith([260, 332.2, 360, 360]), null);
    assert.ok(planWith([260, 333.25, 360, 365]));
    for (const item of [
      { ...upright, annotationFlags: 28 },
      { ...upright, hasAppearance: false },
      { ...upright, subtype: 'Text' },
      { ...upright, rect: [406, 174, 524, 214] },
      { ...upright, id: 'invalid-direct-id' },
    ]) assert.equal(planStaticStampPreview([ordinary, item], viewport), null);
    assert.equal(planStaticStampPreview([ordinary, upright], page.getViewport({ scale: 1, rotation: 0 })), null);
    assert.equal(planStaticStampPreview([ordinary, upright], page.getViewport({ scale: 20 })), null);
    const plan = planStaticStampPreview([ordinary, upright], viewport);
    const canvas = createCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
    assert.equal(composeStaticStampPreview(canvas, plan), false);
    plan.annotationCanvasMap.set(upright.id, createCanvas(118, 40));
    assert.equal(composeStaticStampPreview(canvas, plan), false);
    assert.equal(colorBounds(canvas, magenta), null);
  } finally { await loading.destroy(); }
});

test('authenticates the exact PDF.js paint segment and refuses backdrop-dependent stamp paint', async () => {
  for (const [options, expected] of [
    [{ blend: 'Normal', ordinaryBlend: 'Multiply' }, true],
    [{ blend: 'Multiply' }, false],
  ]) {
    const { bytes } = await staticStampFixture(options);
    const task = getDocument({ data: bytes, verbosity: 0 });
    try {
      const page = await (await task.promise).getPage(1);
      const viewport = page.getViewport({ scale: .8 });
      const plan = planStaticStampPreview(await page.getAnnotations({ intent: 'display' }), viewport);
      const ops = await page.getOperatorList({ intent: 'display' });
      assert.equal(staticStampOperatorsSafe(ops, plan.stamps, OPS), expected);
      if (!expected) {
        // A transparent layer loses Multiply's page backdrop even without overlapping annotations.
        const canvas = createCanvas(viewport.width, viewport.height);
        await page.render({ canvas, viewport: plan.viewport, annotationCanvasMap: plan.annotationCanvasMap }).promise;
        assert.equal(composeStaticStampPreview(canvas, plan), true);
        const pixel = canvas.getContext('2d').getImageData(200, 235, 1, 1).data;
        assert.deepEqual([...pixel], [...magenta, 255]);
        await page.render({ canvas, viewport }).promise;
        const blended = canvas.getContext('2d').getImageData(140, 260, 1, 1).data;
        assert.deepEqual([...blended], [255, 0, 0, 255]);
        continue;
      }
      const { fnArray, argsArray } = ops;
      const stampIndex = fnArray.findIndex((op, index) => op === OPS.beginAnnotation && argsArray[index][0] === plan.stamps[0].id);
      const end = fnArray.indexOf(OPS.endAnnotation, stampIndex);
      for (const [fn, args] of [
        [OPS.beginGroup, [{ isolated: false }]],
        [OPS.setGState, [[['SMask', true]]]],
        [OPS.showText, [[]]],
        [OPS.paintFormXObjectEnd, []],
      ]) {
        const list = { ...ops, fnArray: fnArray.toSpliced(stampIndex + 1, 0, fn), argsArray: argsArray.toSpliced(stampIndex + 1, 0, args) };
        assert.equal(staticStampOperatorsSafe(list, plan.stamps, OPS), false);
      }
      assert.equal(staticStampOperatorsSafe({ ...ops, lastChunk: false }, plan.stamps, OPS), false);
      assert.equal(staticStampOperatorsSafe({ ...ops,
        fnArray: [...fnArray, ...fnArray.slice(stampIndex, end + 1)],
        argsArray: [...argsArray, ...argsArray.slice(stampIndex, end + 1)],
      }, plan.stamps, OPS), false);
      assert.equal(staticStampOperatorsSafe(ops, [{ id: '101R' }], OPS), false);
    } finally { await task.destroy(); }
  }
});

test('keeps the native ordinary wrapper eligible after a stamp move and resize', async () => {
  const { bytes, ids } = await staticStampFixture();
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  try {
    const doc = await engine.open({ kind: 'bytes', bytes });
    try {
      const [{ ref }] = (await doc.pages.list()).pages;
      const native = doc.page(ref);
      const { annotations } = await native.annotations.list();
      const stamp = annotations.find((item) => item.noRotate);
      const changes = [
        { ...stamp.rect, x: stamp.rect.x - 8, y: stamp.rect.y - 12 },
        { ...stamp.rect, x: stamp.rect.x - 8, y: stamp.rect.y - 12, width: 177, height: 60 },
      ];
      for (const rect of changes) {
        await native.annotations.update(stamp.ref, { rect });
        const task = getDocument({ data: await doc.download({ mode: 'rewrite' }), verbosity: 0 });
        try {
          const page = await (await task.promise).getPage(1);
          const viewport = page.getViewport({ scale: .8 });
          const plan = planStaticStampPreview(await page.getAnnotations({ intent: 'display' }), viewport);
          assert.equal(plan.stamps[0].id, ids[1]);
          const ops = await page.getOperatorList({ intent: 'display' });
          assert.ok(ops.fnArray.includes(OPS.paintFormXObjectBegin));
          assert.equal(staticStampOperatorsSafe(ops, plan.stamps, OPS), true);
          const canvas = createCanvas(viewport.width, viewport.height);
          await page.render({ canvas, viewport: plan.viewport, annotationCanvasMap: plan.annotationCanvasMap }).promise;
          assert.equal(composeStaticStampPreview(canvas, plan), true);
          const scale = rect.width / stamp.rect.width;
          assert.deepEqual(colorBounds(canvas, cyan), [189, 225 + (40 - 24) * scale, 16 * scale, 24 * scale]);
        } finally { await task.destroy(); }
      }
    } finally { await doc.close(); }
  } finally { await engine.destroy(); }
});
