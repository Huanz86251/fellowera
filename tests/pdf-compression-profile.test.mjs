import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { imageDetailRisk, measureDetailLoss, sampleDetails, strengthenInk } from '../src/pdf/compression-detail.js';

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
  assert.equal(profile.fadedInk, true);
  assert.equal(profile.paper, 248);
  assert.equal(profile.coloredMarks, false);
  assert.ok(profile.regions.length <= 25);
  assert.equal(await measureDetailLoss(before, before, null, scratch, profile), 0);
  const faded = form('#f5f5f5');
  assert.ok(await measureDetailLoss(before, faded, null, scratch, profile) > .7);
});

test('separates ordinary light print from very faint strokes relative to the paper', () => {
  const midtone = sampleDetails(form('#c3c3c3'), createCanvas);
  assert.equal(midtone.faint, true);
  assert.equal(midtone.fadedInk, false);
  const gray = sampleDetails(form('#b8b8b8', '#d4d4d4'), createCanvas);
  assert.equal(gray.paper, 212);
  assert.equal(gray.fadedInk, true);
});

test('keeps gaps, dots and fine strokes distinct without light halos or recolouring stamps', () => {
  const c = createCanvas(32, 24).getContext('2d');
  c.fillStyle = '#f8f8f8';
  c.fillRect(0, 0, 32, 24);
  // A pair of detached dots above a joining stroke, a narrow counter
  // and a one-pixel gap between two verticals, independent of system fonts.
  c.fillStyle = '#dcdcdc';
  for (const x of [5, 8]) c.fillRect(x, 4, 1, 1);
  c.fillRect(4, 8, 7, 1);
  for (const x of [14, 16]) c.fillRect(x, 4, 1, 12);
  c.fillRect(14, 15, 3, 1);
  for (const [x, color] of [[4, '#eeeeff'], [7, '#888888'], [10, '#f6f6f6']]) {
    c.fillStyle = color;
    c.fillRect(x, 19, 1, 1);
  }
  c.fillStyle = '#cecece';
  c.fillRect(21, 3, 10, 17);
  c.fillStyle = '#bbbbbb';
  c.fillRect(25, 7, 1, 8);
  const input = c.getImageData(0, 0, 32, 24);
  const output = c.getImageData(0, 0, 32, 24);
  const light = c.getImageData(0, 0, 32, 24);
  strengthenInk(output, 248, .6);
  strengthenInk(light, 248, .6, true);
  for (let i = 0; i < input.data.length; i += 4) {
    if (input.data[i] === 220) {
      assert.ok(output.data[i] < light.data[i] && light.data[i] < 220);
      assert.ok(220 - output.data[i] <= 36);
      assert.equal(output.data[i + 3], 255);
    } else if (i / 4 % 32 < 20 || input.data[i] === 187) {
      assert.deepEqual(output.data.slice(i, i + 4), input.data.slice(i, i + 4));
    }
  }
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
