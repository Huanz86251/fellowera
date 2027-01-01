import assert from 'node:assert/strict';
import test from 'node:test';
import { degrees, PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { copyMark, localEngine, pasteMark, reversePdfChanges } from './fixtures/pdf-annotation-engine.mjs';
import { replacementPng } from './pdf-image-edit-fixture.mjs';

const signal = new AbortController().signal;
const list = async (doc, page) => (await doc.page(page.ref).annotations.list()).annotations;

async function fixture(t, upright = false, unit = 2) {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([600, 800]);
  first.setCropBox(20, 40, 420, 620);
  // Both pages measure 420 by 620 physical points when displayed.
  const second = pdf.addPage([600, 800]);
  second.setMediaBox(-200, -180, 650, 820);
  second.setCropBox(-135, -130, 620 / unit, 420 / unit);
  second.setRotation(degrees(90));
  second.node.set(PDFName.of('UserUnit'), pdf.context.obj(unit));
  pdf.addPage([48, 60]);
  for (const [subtype, fields] of Object.entries({
    Square: { IC: [1, 0, 0] }, Circle: { IC: [0, 1, 0] },
    FreeText: { Contents: PDFString.of('Hello'), DA: PDFString.of('/Helv 12 Tf 0 g') },
    Stamp: { Name: 'Approved' },
    Line: { L: [83, 500, 195, 556], LE: ['None', 'OpenArrow'] },
    Ink: { InkList: [[83, 500, 195, 556, 165, 510]] },
  })) {
    first.node.addAnnot(pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: subtype, P: first.ref, Rect: [80, 495, 200, 560],
      NM: PDFString.of(subtype), C: [0, 0, .5], BS: { W: 2, S: 'S' }, F: upright ? 20 : 4, ...fields,
    })));
  }
  const engine = localEngine({ defaultFallbackFonts: false, runtime: { prefer: 'wasm' } });
  const doc = await engine.open({ kind: 'bytes', bytes: await pdf.save() });
  t.after(async () => { try { await doc.close(); } finally { await engine.destroy(); } });
  const { pages: [source, destination, small] } = await doc.pages.list();
  const notes = await list(doc, source);
  const clip = (kind) => copyMark(doc, source, notes.find((note) => note.subtype === kind), signal);
  return { engine, doc, source, destination, small, clip };
}

test('keeps boxes, text, border widths and stamp artwork at physical scale across different crop origins and page turns', async (t) => {
  const { engine, doc, source, destination, small, clip } = await fixture(t);
  // A named stamp with no saved artwork cannot be pasted. Reject the snapshot before a cut can delete the source.
  await assert.rejects(clip('stamp'), /cannot be copied/);
  assert.equal((await list(doc, source)).length, 6);
  await assert.rejects(pasteMark(doc, small, await clip('square'), signal), /larger/);
  assert.deepEqual(await list(doc, small), []);
  await doc.page(source.ref).annotations.create({
    subtype: 'stamp', box: { x: 60, y: 100, width: 120, height: 65 }, rotation: 0, fit: 'contain', print: true, contents: 'Seal',
  }, { resources: { appearance: new Blob([replacementPng], { type: 'image/png' }) } });
  const seal = (await list(doc, source)).find((note) => note.contents === 'Seal');
  const stamp = await copyMark(doc, source, seal, signal);
  for (const kind of ['square', 'circle', 'free-text', 'stamp']) {
    const snapshot = kind === 'stamp' ? stamp : await clip(kind);
    const pasted = await pasteMark(doc, destination, snapshot, signal, []);
    assert.equal(pasted.operations.length, 1);
    assert.notEqual(pasted.annotation.nm, snapshot.bundle.items[0].data.nm);
  }
  const reopened = await engine.open({ kind: 'bytes', bytes: await doc.download({ mode: 'rewrite' }) });
  try {
    const { pages } = await reopened.pages.list();
    const copies = await list(reopened, pages[1]);
    assert.equal(copies.length, 4);
    for (const note of copies) {
      assert.deepEqual(note.rect, { x: 50, y: 120, width: 32.5, height: 60 });
      assert.equal(note.rotation, 270);
      assert.equal(note.hasAppearance, true);
      if (note.subtype === 'free-text') {
        assert.equal(note.contents, 'Hello');
        assert.equal(note.fontSize, 6);
      } else if (note.subtype === 'stamp') {
        assert.equal(note.contents, 'Seal');
      } else assert.equal(note.strokeWidth, 1);
    }
    const square = copies.find((note) => note.subtype === 'square');
    const roundTrip = await copyMark(reopened, pages[1], square, signal);
    const { annotation } = await pasteMark(reopened, pages[0], roundTrip, signal, []);
    assert.deepEqual(annotation.rect, { x: 60, y: 100, width: 120, height: 65 });
    assert.equal(annotation.strokeWidth, 2);
  } finally { await reopened.close(); }
});

for (const upright of [false, true]) {
  test('cascades padded arrows and ink with grouped undo and redo, NoRotate ' + upright, async (t) => {
    const { doc, destination, clip } = await fixture(t, upright);
    for (const kind of ['line', 'ink']) {
      const snapshot = await clip(kind);
      const marks = async () => (await list(doc, destination)).filter((note) => note.subtype === kind);
      const first = await pasteMark(doc, destination, snapshot, signal, []);
      const second = await pasteMark(doc, destination, snapshot, signal, await marks());
      const copies = await marks();
      assert.equal(copies.length, 2);
      for (const [i, mark] of copies.entries()) {
        assert.equal(mark.noRotate, upright);
        const start = kind === 'line' ? mark.linePoints.start : mark.inkList[0][0];
        // At 90 degrees the on-screen top left is the native bottom left.
        const x = (210 - mark.rect.y + (upright ? start.x - mark.rect.x : mark.rect.y - start.y)) * 2;
        const y = (mark.rect.x + (upright ? start.y - mark.rect.y : start.x - mark.rect.x)) * 2;
        assert.ok(Math.abs(x - (63 + 10 * i)) < .01, String(x));
        assert.ok(Math.abs(y - (160 + 10 * i)) < .01, String(y));
      }
      const redo = await reversePdfChanges(doc, second.operations, signal);
      assert.equal((await marks()).length, 1);
      const undo = await reversePdfChanges(doc, redo, signal);
      assert.deepEqual((await marks()).map((mark) => mark.rect), copies.map((mark) => mark.rect));
      await reversePdfChanges(doc, undo, signal);
      await reversePdfChanges(doc, first.operations, signal);
      assert.deepEqual(await marks(), []);
    }
  });
}

test('scales rich text dimensions without flattening the runs or modifying the clipboard', async (t) => {
  const { doc, source, destination } = await fixture(t);
  await doc.page(source.ref).annotations.create({
    subtype: 'free-text', box: { x: 60, y: 105, width: 225, height: 136 }, rotation: 0, print: true,
    contents: 'Hello 12', fontFamily: 'helvetica', fontSize: 14,
    richText: { body: { size: 14, letterSpacing: .6 }, paragraphs: [{
      margins: { top: 10, bottom: 5, left: 4, right: 3 }, lineHeight: 20, textIndent: 6,
      runs: [{ text: 'Hello ' }, { text: '12', style: { size: 24, weight: 700, color: '#e02110' } }],
    }] },
  });
  const original = (await list(doc, source)).find((note) => note.contents === 'Hello 12');
  const snapshot = await copyMark(doc, source, original, signal);
  await pasteMark(doc, destination, snapshot, signal);
  const [{ richText }] = await list(doc, destination);
  assert.equal(richText.body.size, 7);
  assert.equal(richText.body.letterSpacing, .3);
  const [paragraph] = richText.paragraphs;
  assert.equal(paragraph.lineHeight, 10);
  assert.equal(paragraph.textIndent, 3);
  assert.deepEqual(paragraph.margins, { top: 5, bottom: 2.5, left: 2, right: 1.5 });
  assert.deepEqual(paragraph.runs[1], { text: '12', style: { size: 12, weight: 700, color: '#e02110' } });
  const { annotation } = await pasteMark(doc, source, snapshot, signal);
  assert.deepEqual(annotation.richText, original.richText);
});

test('preserves fractional body and run spacing across paste, edit and reopen without touching literal CSS', async (t) => {
  const { engine, doc, source, destination } = await fixture(t);
  const literal = 'Read letter-spacing:0.2pt <span style="letter-spacing:0.3pt"> ';
  await doc.page(source.ref).annotations.create({
    subtype: 'free-text', box: { x: 60, y: 105, width: 220, height: 180 }, print: true,
    contents: literal + 'end.', fontFamily: 'helvetica', fontSize: 14,
    richText: { body: { size: 14, letterSpacing: .5 }, paragraphs: [{ runs: [
      { text: literal }, { text: 'end', style: { weight: 700, letterSpacing: .7 } },
      { text: '.', style: { letterSpacing: .9 } },
    ] }] },
  });
  const original = (await list(doc, source)).find(item => item.contents === literal + 'end.');
  const clip = await copyMark(doc, source, original, signal);
  await pasteMark(doc, destination, clip, signal);
  const [first] = await list(doc, destination);
  assert.equal(first.richText.body.letterSpacing, .25);
  assert.equal(first.richText.paragraphs[0].runs[1].style.letterSpacing, .35);
  const richText = structuredClone(first.richText);
  richText.body.letterSpacing = -.125;
  await doc.page(destination.ref).annotations.update(first.ref, { richText });
  const reopened = await engine.open({ kind: 'bytes', bytes: await doc.download({ mode: 'rewrite' }) });
  try {
    const { pages } = await reopened.pages.list();
    const [copy] = await list(reopened, pages[1]);
    assert.equal(copy.richText.body.letterSpacing, -.125);
    assert.equal(copy.richText.paragraphs[0].runs[1].style.letterSpacing, .35);
    assert.equal(copy.richText.paragraphs[0].runs[2].style.letterSpacing, .45);
    assert.equal(copy.contents, literal + 'end.');
    assert.equal(copy.hasAppearance, true);
  } finally { await reopened.close(); }
});

test('preserves explicit spacing equal to the body and mixed point sizes on a triple-unit page', async (t) => {
  const { engine, doc, source, destination } = await fixture(t, false, 3);
  const contents = 'Review the summary.\nCheck all tables.';
  await doc.page(source.ref).annotations.create({
    subtype: 'free-text', box: { x: 60, y: 105, width: 222, height: 210 }, print: true,
    contents, fontFamily: 'helvetica', fontSize: 14,
    richText: { body: { size: 14, letterSpacing: .5 }, paragraphs: [
      { runs: [{ text: 'Review ', style: { letterSpacing: .5 } }, { text: 'the ', style: { weight: 700 } },
        { text: 'summary.', style: { size: 17, letterSpacing: .7 } }] },
      { lineHeight: 20, textIndent: 5, margins: { left: 5, right: 2, top: 7, bottom: 4 },
        runs: [{ text: 'Check ', style: { size: 14 } }, { text: 'all ', style: { letterSpacing: 0 } }, { text: 'tables.' }] },
    ] },
  });
  const original = (await list(doc, source)).find((item) => item.contents === contents);
  await pasteMark(doc, destination, await copyMark(doc, source, original, signal), signal);
  const reopened = await engine.open({ kind: 'bytes', bytes: await doc.download({ mode: 'rewrite' }) });
  try {
    const { pages } = await reopened.pages.list();
    const [copy] = await list(reopened, pages[1]);
    const { body, paragraphs: [first, second] } = copy.richText;
    const matches = (local, physical) => assert.ok(Math.abs(local * 3 - physical) < .001, local + ' × 3 ≠ ' + physical);
    matches(body.letterSpacing, .5);
    matches(first.runs[0].style.letterSpacing, .5);
    matches(first.runs[2].style.letterSpacing, .7);
    matches(body.size, 14);
    matches(first.runs[2].style.size, 17);
    matches(second.runs[0].style.size, 14);
    assert.equal(second.runs[1].style.letterSpacing, 0);
    matches(second.lineHeight, 20);
    matches(second.textIndent, 5);
    for (const [side, value] of Object.entries(original.richText.paragraphs[1].margins)) matches(second.margins[side], value);
    assert.equal(copy.contents, contents);
    assert.equal(copy.hasAppearance, true);
  } finally { await reopened.close(); }
});
