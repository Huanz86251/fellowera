import assert from 'node:assert/strict';
import test from 'node:test';
import { readPdfReadingView, rememberPdfReadingView } from '../../src/latex/library.js';
import { normalizePdfReadingView } from '../../src/latex/pdfReadingView.js';
import { bindPreviewPan } from '../../src/latex/previewPan.js';
import { parsePreviewZoom, previewScale, previewZoomPercent, previewZoomPresets, stepPreviewZoom, wheelPreviewZoom } from '../../src/latex/previewZoom.js';

const letter = { width: 612, height: 792 };
const a4 = { width: 595, height: 842 };
const narrow = { width: 580, height: 680 };
const wide = { width: 900, height: 680 };

function panFixture() {
  const scroller = new EventTarget();
  const view = new EventTarget();
  const offsets = [];
  let captured = null;
  Object.assign(scroller, {
    ownerDocument: { activeElement: scroller, defaultView: view }, dataset: {},
    clientLeft: 10, clientTop: 0, clientWidth: 100, clientHeight: 100,
    getBoundingClientRect: () => ({ left: 20, top: 20 }),
    setPointerCapture(id) { captured = id; },
    hasPointerCapture: (id) => id === captured,
    releasePointerCapture() { captured = null; },
    scrollBy(left, top) { offsets.push([left, top]); },
  });
  const unbind = bindPreviewPan(scroller);
  function dispatch(type, { target, ...values } = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), values);
    if (target) Object.defineProperty(event, 'target', { value: target });
    scroller.dispatchEvent(event);
    if (['pointerup', 'pointercancel', 'lostpointercapture'].includes(type) && captured === values.pointerId) scroller.releasePointerCapture();
    return event.defaultPrevented;
  }
  return { scroller, view, offsets, dispatch, unbind, captured: () => captured };
}

const space = { code: 'Space', key: ' ' };
const mouse = { pointerId: 1, isPrimary: true, button: 0, pointerType: 'mouse', clientX: 80, clientY: 80 };

test('focused Space drag moves by physical pixel deltas and stops immediately on key release', (t) => {
  const { scroller, offsets, dispatch, unbind, captured } = panFixture();
  t.after(unbind);
  assert.equal(dispatch('keydown', space), true);
  assert.equal(scroller.dataset.handPan, 'ready');
  assert.deepEqual(offsets, []);
  assert.equal(dispatch('pointerdown', mouse), true);
  assert.equal(captured(), 1);
  assert.equal(scroller.dataset.handPan, 'dragging');
  dispatch('pointermove', { ...mouse, pointerId: 2, clientX: 10 });
  dispatch('pointermove', { ...mouse, clientX: 50, clientY: 40 });
  dispatch('pointermove', { ...mouse, clientX: 70, clientY: 25 });
  assert.deepEqual(offsets, [[30, 40], [-20, 15]]);
  assert.equal(dispatch('keyup', space), true);
  assert.equal(scroller.dataset.handPan, undefined);
  assert.equal(captured(), 1);
  dispatch('pointermove', { ...mouse, clientX: 85, clientY: 10 });
  assert.deepEqual(offsets, [[30, 40], [-20, 15]]);
  dispatch('pointerup', mouse);
  assert.equal(captured(), null);
  assert.equal(dispatch('pointerdown', mouse), false);
});

test('hand drag leaves controls, native scrollbars and touch available and clears on focus loss', (t) => {
  const { scroller, view, offsets, dispatch, unbind, captured } = panFixture();
  t.after(unbind);
  const control = { closest: (selector) => selector.includes('button') ? control : null };
  scroller.ownerDocument.activeElement = control;
  assert.equal(dispatch('keydown', space), false);
  scroller.ownerDocument.activeElement = scroller;
  assert.equal(dispatch('keydown', { ...space, target: control }), false);
  assert.equal(dispatch('keydown', { ...space, isComposing: true }), false);
  assert.equal(dispatch('keydown', { ...space, shiftKey: true }), false);
  dispatch('keydown', { ...space, repeat: true });
  assert.equal(scroller.dataset.handPan, undefined);
  dispatch('keydown', space);
  for (const target of [{ target: control }, { pointerType: 'touch' }, { button: 2 }, { clientX: 25 }, { clientY: 121 }]) {
    assert.equal(dispatch('pointerdown', { ...mouse, ...target }), false);
  }
  dispatch('pointerdown', mouse);
  dispatch('pointercancel', mouse);
  assert.equal(scroller.dataset.handPan, 'ready');
  dispatch('pointerdown', mouse);
  view.dispatchEvent(new Event('blur'));
  assert.equal(captured(), null);
  assert.equal(scroller.dataset.handPan, undefined);
  dispatch('pointermove', { ...mouse, clientY: 50 });
  assert.deepEqual(offsets, []);
  dispatch('keydown', space);
  dispatch('blur');
  assert.equal(scroller.dataset.handPan, undefined);
  dispatch('keydown', space);
  dispatch('pointerdown', mouse);
  unbind();
  assert.equal(captured(), null);
  assert.equal(scroller.dataset.handPan, undefined);
  assert.equal(dispatch('keydown', space), false);
});

test('actual size and explicit percentages stay fixed across panel dimensions and paper sizes', () => {
  assert.deepEqual(previewZoomPresets, [50, 75, 100, 125, 150, 200, 300, 400]);
  for (const basis of [letter, a4]) {
    for (const metrics of [narrow, wide]) {
      const actual = previewScale({ kind: 'actual' }, basis, metrics);
      assert.equal(actual, 96 / 72);
      for (const percent of [25, 100, 137, 400]) {
        const scale = previewScale({ kind: 'percent', percent }, basis, metrics);
        assert.ok(Math.abs(scale / actual - percent / 100) < 1e-12);
        assert.ok(Math.abs(previewZoomPercent(scale) - percent) < 1e-10);
      }
    }
  }
});

test('fit width and fit page keep using the viewport and preserve contextual reading magnification', () => {
  const fit = { kind: 'width', factor: 1 };
  const fitPage = { kind: 'page' };
  assert.equal(previewScale(fit, letter, narrow), 580 / 612);
  assert.equal(previewScale(fit, letter, wide), 900 / 612);
  assert.equal(previewScale(fitPage, letter, wide), 680 / 792);
  assert.equal(previewScale(fitPage, a4, wide), 680 / 842);
  assert.equal(previewScale({ kind: 'entry', factor: 1.85 }, a4, wide), 1.85);
  assert.equal(previewScale({ kind: 'width', factor: 1.3 }, a4, wide), (900 / 595) * 1.3);
});

test('the exact percentage ladder steps from fits or custom values and stops at 25 and 400', () => {
  const levels = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400];
  assert.deepEqual(levels.map((value) => stepPreviewZoom(value, 1)), [...levels.slice(1), undefined]);
  assert.deepEqual(levels.map((value) => stepPreviewZoom(value, -1)), [undefined, ...levels.slice(0, -1)]);
  assert.equal(stepPreviewZoom(87, 1), 90);
  assert.equal(stepPreviewZoom(87, -1), 80);
  assert.equal(stepPreviewZoom(99.9, 1), 110);
  assert.equal(stepPreviewZoom(138, -1), 125);
  assert.equal(stepPreviewZoom(NaN, 1), undefined);
});

test('custom zoom accepts localized integer input and clamps both bounds', () => {
  for (const [input, percent] of [['25', 25], [' 137 ', 137], ['+١٥٠', 150], ['３００', 300], ['−4', 25],
    ['2', 25], ['401', 400], ['999999999999', 400]]) {
    assert.equal(parsePreviewZoom(input), percent, input);
  }
  for (const input of ['', ' ', '12.5', '27%', '2e2', '100 0', 'X']) {
    assert.equal(parsePreviewZoom(input), undefined, input);
  }
});


test('modified wheel zoom compounds fractional steps and clamps both ends', () => {
  let percent = 72.125;
  const initial = percent;
  for (let i = 0; i < 5; i++) percent = wheelPreviewZoom(percent, -100, 0, 680);
  assert.ok(Math.abs(percent - initial * Math.E) < 1e-10);
  assert.equal(wheelPreviewZoom(100, -3, 1, 680), wheelPreviewZoom(100, -48, 0, 680));
  assert.equal(wheelPreviewZoom(100, 1, 2, 680), wheelPreviewZoom(100, 680, 0, 680));
  assert.equal(wheelPreviewZoom(390, -1000, 0, 680), 400);
  assert.equal(wheelPreviewZoom(30, 1000, 0, 680), 25);
});

test('validates persisted zoom, a physical page and bounded reading offsets', () => {
  const view = { mode: 'percent', percent: 136.75, page: 2, offsetX: 0.3, offsetY: 0.68 };
  assert.deepEqual(normalizePdfReadingView(view), view);
  assert.deepEqual(normalizePdfReadingView({ ...view, mode: 'width' }), { ...view, mode: 'width', percent: null });
  for (const bad of [{ mode: 'entry' }, { percent: 401 }, { page: 0 }, { page: 1.5 }, { offsetX: -1 }, { offsetY: 1.01 }]) {
    assert.equal(normalizePdfReadingView({ ...view, ...bad }), null);
  }
});

test('keeps at most 50 recent local reading views and ignores retired or malformed projects', (t) => {
  const id = (number) => number.toString(16).padStart(48, '0');
  const projects = Array.from({ length: 52 }, (_, index) => ({ id: id(index), title: String(index) }));
  const catalog = 'strata.latex.projects.v1';
  const preferences = 'strata.latex.view.v2';
  const backing = new Map([[catalog, JSON.stringify(projects)], [preferences, JSON.stringify({ otherPreference: true })]]);
  let writes = 0;
  const storage = {
    getItem: (key) => backing.get(key) ?? null,
    setItem(key, value) {
      writes++;
      backing.set(key, value);
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const view = { mode: 'percent', percent: 150, page: 2, offsetX: 0.3, offsetY: 0.65 };
  for (const { id } of projects.slice(0, 50)) rememberPdfReadingView(id, view);
  rememberPdfReadingView(id(0), { ...view, page: 5 });
  rememberPdfReadingView(id(50), view);
  rememberPdfReadingView('invalid', view);
  assert.equal(Object.keys(JSON.parse(storage.getItem(preferences)).pdfZoomByProject).length, 50);
  assert.equal(JSON.parse(storage.getItem(preferences)).otherPreference, true);
  assert.equal(readPdfReadingView(id(1)), null);
  assert.deepEqual(readPdfReadingView(id(0)), { ...view, page: 5 });
  assert.deepEqual(readPdfReadingView(id(50)), view);
  const unchanged = writes;
  rememberPdfReadingView(id(50), view);
  assert.equal(writes, unchanged);
  rememberPdfReadingView(id(2), view);
  assert.equal(writes, unchanged + 1);
  assert.equal(Object.keys(JSON.parse(storage.getItem(preferences)).pdfZoomByProject).at(-1), id(2));
  backing.set(catalog, JSON.stringify(projects.filter(project => project.id !== id(0))));
  assert.equal(readPdfReadingView(id(0)), null);
  rememberPdfReadingView(id(0), { ...view, page: 6 });
  rememberPdfReadingView(id(51), view);
  assert.equal(Object.hasOwn(JSON.parse(storage.getItem(preferences)).pdfZoomByProject, id(0)), false);
  assert.deepEqual(readPdfReadingView(id(51)), view);
  for (const malformed of ['not a map', false, 17, [{ ...view }], null]) {
    backing.set(preferences, JSON.stringify({ pdfZoomByProject: malformed, otherPreference: { keep: true } }));
    assert.equal(readPdfReadingView(id(50)), null);
    rememberPdfReadingView(id(50), view);
    assert.deepEqual(JSON.parse(storage.getItem(preferences)), {
      pdfZoomByProject: { [id(50)]: view }, otherPreference: { keep: true },
    });
  }
});
