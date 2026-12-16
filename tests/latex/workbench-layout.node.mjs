import assert from 'node:assert/strict';
import test from 'node:test';
import { createPanelResizeFrame, panelWidthForKey } from '../../src/shared/panelResize.js';
import { normalizeViewPreferences, sourceZoom } from '../../src/latex/viewPreferences.js';
import { workbenchCenterLayout, workbenchCollapsedWidths, workbenchFocusOrder, workbenchLayout, workbenchLayoutPresets, workbenchResizeBounds,
  workbenchResizeWidths, workbenchResponsiveRails } from '../../src/latex/workbenchLayout.js';

const twoPanes = { rail: 232, railOpen: true, reviewWidth: 340, reviewOpen: true, split: 0.5, layout: 'split' };

test('a review resize takes its exact width from the PDF pane and keeps the source width', () => {
  const before = workbenchLayout(1440, twoPanes);
  assert.deepEqual({ source: before.source, pdf: before.pdf, project: before.project, review: before.review },
    { source: 431, pdf: 431, project: 232, review: 340 });
  const next = workbenchResizeWidths(before, 'review', before.review + 100);
  assert.deepEqual(next, { project: 232, review: 440, source: 431, pdf: 331 });
  const restored = workbenchLayout(1440, { ...twoPanes, reviewWidth: next.review, split: next.source / (next.source + next.pdf) });
  assert.deepEqual(workbenchResizeWidths(restored, 'review', restored.review), next);
  assert.deepEqual(workbenchResizeBounds(restored, 'review'), { size: 440, min: 280, max: 451 });
});

test('each boundary transfers width to its adjacent pane and fits the measurable space', () => {
  const normal = workbenchLayout(1440, twoPanes);
  assert.deepEqual(workbenchResizeWidths(normal, 'project', 312), { project: 312, source: 351, pdf: 431, review: 340 });
  assert.deepEqual(workbenchResizeWidths(normal, 'source', 495), { project: 232, source: 495, pdf: 367, review: 340 });
  for (const width of [901, 1100, 1440, 1920, 2560]) {
    const layout = workbenchLayout(width, { ...twoPanes, rail: 360, reviewWidth: 560, split: 0.8 });
    assert.equal(layout.source + layout.pdf + layout.project + layout.review + 6, width);
    assert.equal(layout.source >= layout.minimumCenter && layout.pdf >= layout.minimumCenter, true);
    for (const pane of ['project', 'source', 'review']) {
      const bounds = workbenchResizeBounds(layout, pane);
      assert.ok(bounds.min <= bounds.size && bounds.size <= bounds.max);
      const largest = workbenchResizeWidths(layout, pane, bounds.max);
      assert.equal(largest.source + largest.pdf + largest.project + largest.review + 6, width);
      assert.ok(largest.source >= layout.minimumCenter && largest.pdf >= layout.minimumCenter);
    }
    if (width >= 1440) assert.equal(layout.minimumCenter, 320);
  }
});

test('focus views and the existing hidden project rail use only visible track widths', () => {
  const sourceOnly = workbenchLayout(1440, { ...twoPanes, railOpen: false, layout: 'source' });
  assert.deepEqual(workbenchResizeWidths(sourceOnly, 'review', 440), { project: 0, source: 1000, pdf: 0, review: 440 });
  const previewOnly = workbenchLayout(1440, { ...twoPanes, railOpen: false, layout: 'pdf' });
  assert.deepEqual(workbenchResizeWidths(previewOnly, 'review', 440), { project: 0, source: 0, pdf: 1000, review: 440 });
  const noReview = workbenchLayout(1440, { ...twoPanes, reviewOpen: false });
  assert.deepEqual(workbenchResizeWidths(noReview, 'source', noReview.source), { project: 232, source: 601, pdf: 601, review: 0 });
});

test('reads legacy layout and editor zoom preferences alongside the optional review width', () => {
  const legacy = normalizeViewPreferences({ rail: 324, railOpen: false, split: 0.49, fontSize: 18, wrap: false });
  assert.deepEqual({ rail: legacy.rail, railOpen: legacy.railOpen, split: legacy.split,
    reviewWidth: legacy.reviewWidth, wrap: legacy.wrap }, { rail: 324, railOpen: false, split: 0.49, reviewWidth: 340, wrap: false });
  assert.deepEqual(sourceZoom(legacy), { percent: 120, pixels: 18 });
  const layout = normalizeViewPreferences({ ...legacy, reviewWidth: 423, editorZoom: 250 });
  assert.equal(layout.reviewWidth, 423);
  assert.deepEqual(sourceZoom(layout), { percent: 250, pixels: 37.5 });
  assert.equal(normalizeViewPreferences({ ...layout, reviewWidth: 800 }).reviewWidth, 560);
});

test('44-pixel side strips return center space and reopen at the remembered widths', () => {
  const initial = { ...twoPanes, rail: 252, reviewWidth: 372, split: 0.49 };
  const before = workbenchLayout(1440, initial);
  for (const [pane, pref, flag] of [
    ['project', 'rail', 'railCollapsed'],
    ['review', 'reviewWidth', 'reviewCollapsed'],
  ]) {
    const collapsed = workbenchCollapsedWidths(before, pane, true, initial[pref]);
    assert.equal(collapsed[pane], 44);
    if (pane === 'review') assert.equal(collapsed.source, before.source);
    else assert.ok(collapsed.source > before.source && collapsed.pdf > before.pdf);
    const split = pane === 'project' ? initial.split : collapsed.source / (collapsed.source + collapsed.pdf);
    const stored = workbenchLayout(1440, { ...initial, [flag]: true, split });
    assert.deepEqual(workbenchResizeWidths(stored, pane, 44), collapsed);
    const restored = workbenchCollapsedWidths(stored, pane, false, initial[pref]);
    assert.deepEqual(restored, { project: before.project, source: before.source, pdf: before.pdf, review: before.review });
  }
  const both = workbenchLayout(1050, { ...initial, railCollapsed: true, reviewCollapsed: true });
  assert.equal(both.project, 44);
  assert.equal(both.review, 44);
  assert.ok(both.source >= 320 && both.pdf >= 320);
  const startingStrip = workbenchLayout(1440, { ...twoPanes, railCollapsed: true });
  assert.deepEqual(workbenchResizeWidths(startingStrip, 'project', 260), { project: 260, source: 417, pdf: 417, review: 340 });
  assert.deepEqual(workbenchCollapsedWidths(startingStrip, 'project', false, 260), { project: 260, source: 417, pdf: 417, review: 340 });
});

test('cycles through the panes that can receive focus in desktop and compact layouts', () => {
  assert.deepEqual(workbenchFocusOrder({ layout: 'split', reviewAvailable: true }), ['files', 'source', 'pdf', 'review']);
  assert.deepEqual(workbenchFocusOrder({ layout: 'pdf', reviewAvailable: true }), ['files', 'pdf', 'review']);
  assert.deepEqual(workbenchFocusOrder({ layout: 'source' }), ['files', 'source']);
  assert.deepEqual(workbenchFocusOrder({ layout: 'source', reviewAvailable: true, narrow: true }), ['files', 'source', 'pdf', 'review']);
});

test('supports exact arrow increments and limits in either direction while retaining the reader defaults', () => {
  const options = { size: 340, min: 280, max: 451, step: 16, largeStep: 64 };
  assert.equal(panelWidthForKey('ArrowLeft', { ...options, inverse: true }, false), 356);
  assert.equal(panelWidthForKey('ArrowRight', { ...options, inverse: true }, true), 280);
  assert.equal(panelWidthForKey('ArrowRight', options, true), 404);
  assert.equal(panelWidthForKey('Home', options), 280);
  assert.equal(panelWidthForKey('End', options), 451);
  assert.equal(panelWidthForKey('Enter', options), undefined);
  const legacy = { size: 270, min: 210, max: 440 };
  assert.equal(panelWidthForKey('ArrowRight', legacy, true), 282);
  assert.equal(panelWidthForKey('Home', legacy), undefined);
});

test('coalesces multiple pointer moves within a frame and clears pending preview on capture loss', () => {
  const scheduled = new Map();
  const painted = [];
  let id = 0;
  const resize = createPanelResizeFrame(value => painted.push(value), callback => {
    scheduled.set(id, callback);
    return id++;
  }, index => scheduled.delete(index));
  function draw() {
    for (const [index, callback] of scheduled) {
      scheduled.delete(index);
      callback();
    }
  }
  resize.move(300);
  resize.move(305);
  resize.move(310);
  assert.equal(scheduled.size, 1);
  assert.deepEqual(painted, []);
  draw();
  assert.deepEqual(painted, [310]);
  resize.move(320);
  resize.cancel();
  draw();
  assert.deepEqual(painted, [310]);
  resize.move(330);
  draw();
  assert.deepEqual(painted, [310, 330]);
});


test('lays out the desktop writing, side-by-side and proofreading presets with the given rails', () => {
  for (const [name, expected] of Object.entries({ writing: [232, 718, 440, 44], split: [232, 431, 431, 340],
    proofreading: [44, 420, 630, 340] })) {
    const preset = workbenchLayoutPresets[name];
    const { project, source, pdf, review } = workbenchLayout(1440, { ...twoPanes, ...preset,
      railCollapsed: !preset.railOpen, reviewCollapsed: preset.review === 'collapsed' });
    assert.deepEqual([project, source, pdf, review], expected, name);
  }
});

test('hides the rails in single-pane and focus layouts while leaving compact pane navigation', () => {
  for (const [layout, widths, focus] of [
    ['source', [1440, 0], ['source']], ['pdf', [0, 1440], ['pdf']], ['split', [717, 717], ['source', 'pdf']],
  ]) {
    const hidden = { layout, sideRailsHidden: true };
    const { project, source, pdf, review } = workbenchLayout(1440, { ...twoPanes, ...hidden, railCollapsed: true });
    assert.deepEqual([project, review, source, pdf], [0, 0, ...widths]);
    assert.deepEqual(workbenchFocusOrder({ ...hidden, reviewAvailable: true }), focus);
    assert.deepEqual(workbenchFocusOrder({ ...hidden, reviewAvailable: true, narrow: true }), ['files', 'source', 'pdf', 'review']);
  }
});


test('uses the available width to collapse review before project and leaves the compact tabs independent', () => {
  for (const [width, project, review] of [[1440, false, false], [1106, false, false], [1105, false, true],
    [1100, false, true], [961, false, true], [960, true, true], [901, true, true], [1440, false, false]]) {
    const collapsed = workbenchResponsiveRails(width, twoPanes);
    assert.deepEqual(collapsed, { project, review }, `${width}px`);
    const result = workbenchLayout(width, { ...twoPanes, railCollapsed: collapsed.project, reviewCollapsed: collapsed.review });
    assert.equal(result.source + result.pdf + result.project + result.review + 6, width);
    assert.ok(result.source >= 320 && result.pdf >= 320);
    if (project) assert.equal(result.project, 44);
    if (review) assert.equal(result.review, 44);
  }
  assert.deepEqual(workbenchResponsiveRails(899, { ...twoPanes, narrow: true }), { project: false, review: false });
});

test('respects manually closed rails, absent review, single center panes and explicit temporary expansion', () => {
  const intent = { ...twoPanes, rail: 314, reviewWidth: 396, split: 0.43 };
  for (const [input, width, expected] of [
    [{ ...intent, reviewOpen: false }, 960, { project: false, review: false }],
    [{ ...intent, railOpen: false }, 970, { project: false, review: false }],
    [{ ...intent, railOpen: false }, 969, { project: false, review: true }],
    [{ ...intent, reviewCollapsed: true }, 960, { project: true, review: false }],
    [{ ...intent, layout: 'pdf' }, 960, { project: false, review: false }],
    [{ ...intent, sideRailsHidden: true }, 960, { project: false, review: false }],
  ]) assert.deepEqual(workbenchResponsiveRails(width, input), expected);
  assert.deepEqual(workbenchResponsiveRails(1100, intent, 'review'), { project: true, review: false });
  assert.deepEqual(workbenchResponsiveRails(960, intent, 'project'), { project: false, review: true });
  assert.deepEqual(workbenchResponsiveRails(1440, intent, 'review'), { project: false, review: false });
  assert.deepEqual(workbenchLayout(1440, intent), workbenchLayout(1440, { ...twoPanes, rail: 314, reviewWidth: 396, split: 0.43 }));
});

test('a compact review replaces only the visible split and preserves the chosen PDF ratio', () => {
  const preferred = { ...twoPanes, split: 0.58, rail: 270, reviewWidth: 500 };
  for (const width of [901, 960, 961, 1024, 1105, 1106, 1199]) {
    const rails = workbenchResponsiveRails(width, preferred, 'review');
    const requested = { ...preferred, railCollapsed: rails.project, reviewCollapsed: rails.review };
    const layout = workbenchCenterLayout(width, requested);
    assert.equal(layout, 'source');
    const geometry = workbenchLayout(width, { ...requested, layout, reviewBesideSource: true });
    assert.equal(geometry.pdf, 0);
    assert.ok(geometry.source >= 530);
    assert.equal(geometry.project + geometry.source + geometry.review, width);
    const bounds = workbenchResizeBounds(geometry, 'review');
    assert.ok(bounds.min <= bounds.size && bounds.size <= bounds.max);
    const drag = workbenchResizeWidths(geometry, 'review', bounds.max);
    assert.equal(drag.pdf, 0);
    assert.equal(drag.project + drag.source + drag.review, width);
    assert.ok(drag.source >= 530);
    assert.deepEqual(workbenchFocusOrder({ layout, reviewAvailable: true }), ['files', 'source', 'review']);
    for (const state of [{ reviewCollapsed: true }, { reviewOpen: false }, { sideRailsHidden: true },
      { layout: 'source' }, { layout: 'pdf' }, { narrow: true }]) {
      assert.equal(workbenchCenterLayout(width, { ...preferred, ...state }), state.layout ?? 'split');
    }
  }
  for (const width of [0, 1200, 1440]) assert.equal(workbenchCenterLayout(width, preferred), 'split');
  assert.equal(workbenchLayout(1800, preferred).source, Math.round((1800 - 270 - 500 - 6) * 0.58));
});
