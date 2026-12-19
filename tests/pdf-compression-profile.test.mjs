import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { imageDetailRisk, measureDetailLoss, sampleDetails } from '../src/pdf/compression-detail.js';

function page(color = '#f8f8f8') {
  const context = createCanvas(1700, 2200).getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, 1700, 2200);
  return context;
}

function form(ink, paper) {
  const context = page(paper);
  // Both text and ruling are between the old fixed rows at y=220 and 660.
  context.fillStyle = ink;
  context.font = '20px sans-serif';
  context.fillText('Member ID 87249   Reference 1056   Payment received 16 Nov 2026', 125, 110);
  for (let x = 120; x < 1440; x += 27) context.fillRect(x, 405, 1, 39);
  return context.canvas;
}

test('finds pale details between grid centres and checks the same marks after encoding', async () => {
  const before = form('#dcdcdc');
  const scratch = (w, h) => {
    assert.ok(w <= 320 && h <= 320);
    return createCanvas(w, h);
  };
  const profile = sampleDetails(before, scratch);
  assert.equal(profile.scan, true);
  assert.equal(profile.faint, true);
  assert.equal(profile.coloredMarks, false);
  assert.ok(profile.regions.length <= 25);
  assert.equal(await measureDetailLoss(before, before, null, scratch, profile), 0);
  const faded = form('#f5f5f5');
  assert.ok(await measureDetailLoss(before, faded, null, scratch, profile) > .7);
});

test('a single thin rule does not vanish between the overview sample rows', () => {
  const context = page();
  context.fillStyle = '#1e5ac4';
  context.fillRect(100, 110, 900, 1);
  const profile = sampleDetails(context.canvas, createCanvas);
  assert.equal(profile.scan, true);
  assert.equal(profile.coloredMarks, true);
});

test('separates ink colour from stroke contrast on grey paper', () => {
  const dark = sampleDetails(form('#222', '#d4d4d4'), createCanvas);
  assert.equal(dark.scan, true);
  assert.equal(dark.faint, false);
  assert.equal(dark.coloredMarks, false);
  const blue = sampleDetails(form('#1e5ac4', '#d4d4d4'), createCanvas);
  assert.equal(blue.scan, true);
  assert.equal(blue.coloredMarks, true);
  assert.equal(blue.faint, false);
});

test('recognises an isolated header without any ruling or body text', () => {
  const context = page();
  context.font = '20px sans-serif';
  context.fillStyle = '#222';
  context.fillText('Member ID 87249   Reference 1056   Payment received 16 Nov 2026', 125, 110);
  assert.equal(sampleDetails(context.canvas, createCanvas).scan, true);
});

test('a textured inset on a white page does not trigger sharpening or hide severe reductions', async () => {
  const context = page();
  const gradient = context.createLinearGradient(400, 0, 1230, 0);
  gradient.addColorStop(0, '#885b44');
  gradient.addColorStop(1, '#c59b7c');
  context.fillStyle = gradient;
  context.fillRect(400, 360, 830, 1100);
  context.fillStyle = '#171515';
  for (let x = 420; x < 1220; x += 9) context.fillRect(x, 380, 1, 1000);
  const profile = sampleDetails(context.canvas, createCanvas);
  assert.equal(profile.scan, false);
  assert.equal(profile.coloredMarks, false);
  assert.equal(profile.regions.length, 0);
  assert.equal(await measureDetailLoss(context.canvas, page().canvas, null, createCanvas, profile), 0);
  const resized = { width: 464, height: 600, filter: 'jpeg', lossy: true };
  assert.ok(imageDetailRisk(context.canvas, resized, { quality: 78 }));
});
