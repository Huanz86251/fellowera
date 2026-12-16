import assert from 'node:assert/strict';
import test from 'node:test';
import { createSourceWheelGesture } from '../../src/latex/sourceZoomGestures.js';
import { normalizeViewPreferences, sourceLineHeights, sourceZoom, sourceZoomLevels, stepSourceZoom } from '../../src/latex/viewPreferences.js';

test('the source zoom ladder spans 12 to 45 pixels with 15 pixels at 100 percent', () => {
  assert.deepEqual(sourceZoomLevels, [80, 90, 100, 110, 125, 150, 175, 200, 250, 300]);
  assert.deepEqual(sourceZoomLevels.map((editorZoom) => sourceZoom(normalizeViewPreferences({ editorZoom })).pixels),
    [12, 13.5, 15, 16.5, 18.75, 22.5, 26.25, 30, 37.5, 45]);
  assert.deepEqual(sourceZoom(normalizeViewPreferences(null)), { percent: 100, pixels: 15 });
});

test('legacy pixel sizes stay exact until a valid percentage zoom is set', () => {
  for (const fontSize of [12, 14, 15, 16, 18, 20, 23]) {
    const legacy = normalizeViewPreferences({ fontSize, wrap: false, rail: 300, followSource: true });
    assert.equal(sourceZoom(legacy).pixels, fontSize);
    assert.equal(Object.hasOwn(legacy, 'editorZoom'), false);
    const changed = normalizeViewPreferences({ ...legacy, editorZoom: 150 });
    assert.deepEqual(sourceZoom(changed), { percent: 150, pixels: 22.5 });
    assert.equal(changed.fontSize, fontSize);
    assert.equal(changed.rail, 300);
    assert.equal(changed.wrap, false);
    assert.equal(changed.followSource, true);
  }
  for (const editorZoom of [null, 0, 93, '150', 301, NaN]) {
    assert.equal(sourceZoom(normalizeViewPreferences({ fontSize: 14, editorZoom })).pixels, 14);
  }
});

test('stepping selects the next preset from a legacy or preset zoom and stops at the bounds', () => {
  const oldSize = (fontSize) => sourceZoom(normalizeViewPreferences({ fontSize })).percent;
  assert.equal(stepSourceZoom(oldSize(14), 1), 100);
  assert.equal(stepSourceZoom(oldSize(14), -1), 90);
  assert.equal(stepSourceZoom(oldSize(16), 1), 110);
  assert.equal(stepSourceZoom(oldSize(16), -1), 100);
  assert.equal(stepSourceZoom(oldSize(23), 1), 175);
  assert.equal(stepSourceZoom(oldSize(23), -1), 150);
  assert.equal(stepSourceZoom(300, 1), undefined);
  assert.equal(stepSourceZoom(80, -1), undefined);
  assert.deepEqual([100, 110, 125].map((percent) => stepSourceZoom(percent, 1)), [110, 125, 150]);
});

function wheel(deltaY, changes = {}) {
  return {
    deltaY, deltaMode: 0, ctrlKey: true, cancelable: true, defaultPrevented: false, timeStamp: 50,
    preventDefault() { this.defaultPrevented = true; },
    ...changes,
  };
}

test('wheel zoom defaults on at existing preferences and saves an explicit off choice', () => {
  assert.equal(normalizeViewPreferences(null).sourceWheelZoom, true);
  assert.equal(normalizeViewPreferences({ fontSize: 14 }).sourceWheelZoom, true);
  assert.equal(normalizeViewPreferences({ sourceWheelZoom: false, editorZoom: 125 }).sourceWheelZoom, false);
});

test('wheel pulses accumulate by event units and a single pulse advances at most one step', () => {
  const gesture = createSourceWheelGesture();
  function move(deltaY, mode = 0) {
    const event = wheel(deltaY, { deltaMode: mode });
    const direction = gesture(event, true);
    assert.equal(event.defaultPrevented, true);
    return direction;
  }
  assert.deepEqual([-35, -35, -30, -600, -1].map((delta) => move(delta)), [0, 0, 1, 1, 0]);
  assert.deepEqual([1, 1, 1, -3].map((delta) => move(delta, 1)), [0, 0, -1, 1]);
  assert.equal(move(1, 2), -1);
});

test('wheel changes in direction, unit or active gesture discard the old partial distance', () => {
  const gesture = createSourceWheelGesture();
  assert.equal(gesture(wheel(-98), true), 0);
  assert.equal(gesture(wheel(10), true), 0);
  assert.equal(gesture(wheel(90), true), -1);
  assert.equal(gesture(wheel(-98), true), 0);
  assert.equal(gesture(wheel(-2, { deltaMode: 1 }), true), 0);
  assert.equal(gesture(wheel(-1, { deltaMode: 1, timeStamp: 300 }), true), 0);
  assert.equal(gesture(wheel(-2, { deltaMode: 1, timeStamp: 310 }), true), 1);
});

test('disabled, ordinary, horizontal and uncancelable wheel events retain their native handling', () => {
  const cases = [
    [false, {}], [true, { ctrlKey: false }], [true, { shiftKey: true }], [true, { altKey: true }],
    [true, { metaKey: true }], [true, { cancelable: false }], [true, { deltaY: 0 }],
    [true, { deltaMode: 3 }], [true, { deltaY: Infinity }],
  ];
  for (const [enabled, changes] of cases) {
    const gesture = createSourceWheelGesture();
    assert.equal(gesture(wheel(-99), true), 0);
    const event = wheel(-100, changes);
    assert.equal(gesture(event, enabled), 0);
    assert.equal(event.defaultPrevented, false);
    assert.equal(gesture(wheel(-1), true), 0);
  }
  const canceled = wheel(-100, { defaultPrevented: true, preventDefault() { assert.fail('Already handled'); } });
  assert.equal(createSourceWheelGesture()(canceled, true), 0);
});


test('normalizes browser-local source line height and typing preferences and live syntax without changing legacy layout', () => {
  const fresh = normalizeViewPreferences(null);
  assert.deepEqual(sourceLineHeights, [1.4, 1.6, 1.8]);
  assert.equal(fresh.lineHeight, 1.6);
  assert.equal(fresh.autoCompleteSource, true);
  assert.equal(fresh.autoCloseSourceBrackets, true);
  assert.equal(fresh.liveSyntax, true);
  for (const lineHeight of sourceLineHeights) {
    const saved = normalizeViewPreferences({ fontSize: 18, wrap: false, lineHeight,
      autoCompleteSource: false, autoCloseSourceBrackets: false, liveSyntax: false });
    assert.equal(saved.lineHeight, lineHeight);
    assert.equal(saved.autoCompleteSource, false);
    assert.equal(saved.autoCloseSourceBrackets, false);
    assert.equal(saved.liveSyntax, false);
    assert.equal(saved.fontSize, 18);
    assert.equal(saved.wrap, false);
  }
  for (const lineHeight of ['1.8', 1.65, -2, null, Infinity]) {
    assert.equal(normalizeViewPreferences({ lineHeight }).lineHeight, 1.6);
  }
  const invalid = normalizeViewPreferences({ autoCompleteSource: 'false', autoCloseSourceBrackets: 0, liveSyntax: 'false' });
  assert.equal(invalid.autoCompleteSource, true);
  assert.equal(invalid.autoCloseSourceBrackets, true);
  assert.equal(invalid.liveSyntax, true);
});
