import assert from 'node:assert/strict';
import test from 'node:test';
import { convertImage, imageConversionAccept, imageConversionLimits, imageConversionSetting, inspectConversionSource } from '../src/app/image-conversion.js';
import { webLocales } from '../src/app/web-locales.js';
import { alphaPng, animatedWebp, apng, mirroredWebp, turnedPng, unturnedWebp } from './image-conversion-fixture.mjs';

const asFile = ({ buffer, name, mimeType }) => new File([buffer], name, { type: mimeType });
const rejected = (code) => ({ issue: { code } });

test('checks the actual headers for static images and rejects frame loss or unsupported directions before decoding', async () => {
  const chooserTypes = new Set(['image/png', 'image/jpeg', 'image/webp', '.png', '.jpeg', '.jpg', '.webp']);
  assert.deepEqual(new Set(imageConversionAccept.split(',')), chooserTypes);
  assert.deepEqual(await inspectConversionSource(asFile(alphaPng)), { width: 32, height: 16, format: 'png' });
  const mislabeled = { ...alphaPng, name: 'image.jpg', mimeType: 'image/jpeg' };
  assert.deepEqual(await inspectConversionSource(asFile(mislabeled)), { width: 32, height: 16, format: 'png' });
  assert.deepEqual(await inspectConversionSource(asFile(unturnedWebp)), { width: 56, height: 32, format: 'webp' });
  for (const fixture of [apng, animatedWebp]) {
    await assert.rejects(convertImage(asFile(fixture), 'png', () => assert.fail('Preflight must stop decoding')), rejected('animation'));
  }
  for (const fixture of [turnedPng, mirroredWebp]) {
    await assert.rejects(convertImage(asFile(fixture), 'png', () => assert.fail('Preflight must stop decoding')), rejected('orientation'));
  }
  const wrongFormat = { ...alphaPng, buffer: Buffer.from('GIF89a') };
  await assert.rejects(inspectConversionSource(asFile(wrongFormat)), rejected('format'));
});

test('bounds the encoded file and both the declared WebP canvas and frame', async () => {
  await assert.rejects(inspectConversionSource({ size: imageConversionLimits.bytes + 1,
    slice() { assert.fail('Oversize must stop before header reads'); } }), rejected('bytes'));
  for (const [width, height] of [[4097, 1], [4000, 3200]]) {
    const dimensions = Buffer.from(alphaPng.buffer);
    dimensions.writeUInt32BE(width, 16);
    dimensions.writeUInt32BE(height, 20);
    await assert.rejects(inspectConversionSource(asFile({ ...alphaPng, buffer: dimensions })), rejected('dimensions'));
  }
  const mismatched = Buffer.from(unturnedWebp.buffer);
  mismatched[24] = 23;
  await assert.rejects(inspectConversionSource(asFile({ ...unturnedWebp, buffer: mismatched })), rejected('input'));
});

test('rejects invalid conversion dimensions and lossy quality before decoding', async () => {
  const update = () => assert.fail('Invalid settings must stop conversion before decoding');
  for (const maxEdge of ['0', '-1', '4.5', '1e3', '4097']) {
    await assert.rejects(convertImage(asFile(alphaPng), 'png', update, { maxEdge }), rejected('settings'));
  }
  for (const quality of ['0', '101', '70%']) {
    await assert.rejects(convertImage(asFile(alphaPng), 'webp', update, { quality }), rejected('settings'));
  }
});

test('image settings accept the displayed edge limit in every interface language without reinterpreting decimals', () => {
  const max = imageConversionLimits.side;
  for (const { tag } of webLocales) {
    const display = new Intl.NumberFormat(tag).format;
    for (const n of [1, 980, 1080, 3840, max]) assert.equal(imageConversionSetting(display(n), max, display), n, tag);
    assert.ok(Number.isNaN(imageConversionSetting(display(max + 1), max, display)), tag);
  }
  const en = new Intl.NumberFormat('en-GB').format;
  assert.equal(imageConversionSetting('４，０９６', max, en), max);
  assert.equal(imageConversionSetting('4 096', max, new Intl.NumberFormat('fr').format), max);
  assert.equal(imageConversionSetting('۴٬۰۹۶', max, new Intl.NumberFormat('fa').format), max);
  assert.equal(imageConversionSetting('  ', max, en), undefined);
  for (const input of ['4.096', '40,96', '4,00', '4 096', '1.5', '12px', '-22', '0', '1e2', '3,,200']) {
    assert.ok(Number.isNaN(imageConversionSetting(input, max, en)), input);
  }
  assert.ok(Number.isNaN(imageConversionSetting('4,096', max, new Intl.NumberFormat('de').format)));
  assert.ok(Number.isNaN(imageConversionSetting('9.0', 100, en)));
  assert.ok(Number.isNaN(imageConversionSetting('4,096', max)));
});
