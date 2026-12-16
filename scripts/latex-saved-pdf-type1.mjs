import { createHash } from 'node:crypto';
import cmbx10 from './latex-saved-pdf-cmbx10.json' with { type: 'json' };
import cmmi10 from './latex-saved-pdf-cmmi10.json' with { type: 'json' };
import cmr10 from './latex-saved-pdf-cmr10.json' with { type: 'json' };

// These profiles are derived from the AMS Computer Modern releases under the
// SIL Open Font License 1.1. They contain hashes, slot metrics and subroutine
// indices. The original font programs are never loaded from disk.
export const texCmType1Name = /^\/[A-Z]{6}\+(CMR10|CMBX10|CMMI10)$/u;

const maxProgramBytes = 64 * 1024;
const maxHeaderBytes = 8 * 1024;
const commonMetrics = { '/Flags': 4, '/Ascent': 694, '/Descent': -194 };
const profiles = {
  CMR10: {
    program: cmr10,
    unicode: {
      1724: { hash: '7ea7de8c69e3d56959f47dcf638d62d843f7cc60c3242b5524b90acea5faa2de' },
    },
    clearHeader: '620b054f69ea44fb7ee42c4a07bdf8e1fc5aafa6886e798659073f3e4e249cf0',
    privateHeader: '4114871a51a038a4fda4d8e1d3c7072e61641537e515784ccc7fc6c631c5211e',
    metrics: { '/CapHeight': 683, '/ItalicAngle': 0, '/StemV': 69, '/XHeight': 431 },
    bbox: [-40, -250, 1009, 750],
  },
  CMBX10: {
    program: cmbx10,
    unicode: {
      1729: { hash: '0ffb15e687f8aa53a118793227cc4d50f50adfa791545eb7fe8ecd04256e9568', unmapped: [32] },
    },
    clearHeader: 'c85c9ceaab8611a9eda2e2cbfb34a23831f03f9cd0bad04d2b2fee0aa793a6a2',
    privateHeader: '52f8ce79114aa69ec5dbc7495b43eb5db4d289b2c4483f4f00f606e84f000b80',
    metrics: { '/CapHeight': 686, '/ItalicAngle': 0, '/StemV': 114, '/XHeight': 444 },
    bbox: [-56, -250, 1164, 750],
  },
  CMMI10: {
    program: cmmi10,
    unicode: {
      1535: { hash: '58cabf605bdb2b53399ad391dfa3ac392f02abf6913229629fd4de7108fd66d0', unmapped: [44, 45, 127] },
      1583: { hash: '233da23464b83d813f86dbea16327d1e665ce39628e7b859ff817019136aa5c9' },
    },
    clearHeader: 'ba81e3890a74b0896a6680a86b14cb358a7f302c82f5e08a7452118e205cfbdf',
    privateHeader: '9b15e5314d050dc65597199a32a7b1242bc50d19720b8d1ba160eb753e6a6ce2',
    metrics: { '/CapHeight': 683, '/ItalicAngle': -14, '/StemV': 72, '/XHeight': 431 },
    bbox: [-32, -250, 1048, 750],
    // The tie's right ink overhang exceeds the quarter-em crop margin.
    cropExcluded: [127],
  },
};
const encodingMarker = '/Encoding 256 array\n0 1 255 {1 index exch /.notdef put} for\n';
const clearTail = 'readonly def\ncurrentdict end\ncurrentfile eexec\n';
const programTail = 'end end\nreadonly put\nput\ndup/FontName get exch definefont pop\nmark currentfile closefile\n';
const unusedSubroutine = '\x10\xbf\x31\x70\xf9';
const binaryEexecSeed = [0xd9, 0xd6, 0x6f, 0x63];

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceDigest = source => digest(Buffer.from(source, 'latin1'));
const exactKeys = (object, keys) => object instanceof Map && object.size === keys.length && keys.every(key => object.has(key));
const hasRef = value => value && Number.isInteger(value.number);

function exactStreamKeys(dict, keys) {
  if (dict instanceof Map && dict.has('/Filter')) {
    return dict.get('/Filter') === '/FlateDecode' && exactKeys(dict, [...keys, '/Filter']);
  }
  return exactKeys(dict, keys);
}

function inspectClearHeader(header, { baseFont, family, widths, firstCode, profile }, fail) {
  const marker = header.indexOf(encodingMarker);
  const prefix = header.slice(0, marker);
  const declaredName = '/FontName ' + baseFont + ' def\n';
  if (marker < 0 || !prefix.includes(declaredName) || !header.endsWith(clearTail) ||
      sourceDigest(prefix.replace(declaredName, '/FontName /' + family + ' def\n')) !== profile.clearHeader) fail('unavailable');
  const source = header.slice(marker + encodingMarker.length, -clearTail.length);
  const entry = /dup (\d{1,3}) \/([A-Za-z0-9.]{1,24}) put\n/yu;
  const encoding = new Map();
  let offset = 0;
  while (offset < source.length) {
    entry.lastIndex = offset;
    const row = entry.exec(source);
    if (!row) fail('unavailable');
    const code = Number(row[1]);
    const expected = profile.program.codes[code];
    if (!expected || encoding.has(code) || row[2] !== expected[0]) fail('unavailable');
    const width = widths[code - firstCode];
    if (width !== expected[1] && !profile.program.widthAlternates?.[code]?.includes(width)) fail('unavailable');
    encoding.set(code, row[2]);
    offset = entry.lastIndex;
  }
  if (!encoding.size) fail('unavailable');
  return encoding;
}

function decryptPrivateProgram(bytes) {
  let key = 55665;
  const decoded = Buffer.allocUnsafe(bytes.length);
  for (const [index, byte] of bytes.entries()) {
    decoded[index] = byte ^ (key >>> 8);
    key = ((byte + key) * 52845 + 22719) & 0xffff;
  }
  return decoded.toString('latin1', 4);
}

function inspectPrivateProgram(bytes, encoding, profile, fail) {
  const source = decryptPrivateProgram(bytes);
  const marker = source.indexOf('/Subrs ');
  if (marker < 0 || sourceDigest(source.slice(0, marker)) !== profile.privateHeader) fail('unavailable');

  let offset = marker;
  const expect = expression => {
    expression.lastIndex = offset;
    const match = expression.exec(source);
    if (!match) fail('unavailable');
    offset = expression.lastIndex;
    return match;
  };
  const payload = (length, closing) => {
    const end = offset + length;
    const marker = end + (source[end] === ' ' ? 1 : 0);
    if (length < 1 || !source.startsWith(closing, marker)) fail('unavailable');
    const value = source.slice(offset, end);
    offset = marker + closing.length;
    return value;
  };

  const knownSubroutines = new Set();
  const subroutineCount = Number(expect(/\/Subrs (\d{1,3}) array\n/yu)[1]);
  if (subroutineCount < 1 || subroutineCount > profile.program.subroutines.length) fail('unavailable');
  const subroutine = /dup (\d{1,3}) (\d{1,4}) RD /yu;
  for (let index = 0; index < subroutineCount; index++) {
    const [, number, length] = expect(subroutine);
    if (Number(number) !== index) fail('unavailable');
    const body = payload(Number(length), 'NP\n');
    if (sourceDigest(body) === profile.program.subroutines[index]) knownSubroutines.add(index);
    else if (body !== unusedSubroutine) fail('unavailable');
  }

  const declaredGlyphs = new Set(['.notdef', ...encoding.values()]);
  const glyphCount = Number(expect(/ND\n2 index \/CharStrings (\d{1,3}) dict dup begin\n/yu)[1]);
  if (glyphCount !== declaredGlyphs.size) fail('unavailable');
  const glyph = /\/([A-Za-z0-9.]{1,24}) (\d{1,4}) RD /yu;
  for (let index = 0; index < glyphCount; index++) {
    const [, name, length] = expect(glyph);
    if (!declaredGlyphs.delete(name)) fail('unavailable');
    const [expected, calls] = profile.program.glyphs[name];
    if (sourceDigest(payload(Number(length), 'ND\n')) !== expected ||
      !calls.every(subroutine => knownSubroutines.has(subroutine))) fail('unavailable');
  }
  if (source.slice(offset) !== programTail) fail('unavailable');
}

export function admitTexCmType1Font(font, resolve, fail) {
  if (!exactKeys(font, ['/Type', '/Subtype', '/BaseFont', '/FontDescriptor', '/FirstChar', '/LastChar', '/Widths', '/ToUnicode']) ||
      font.get('/Type') !== '/Font' || font.get('/Subtype') !== '/Type1') fail('unavailable');
  const baseFont = font.get('/BaseFont');
  const family = texCmType1Name.exec(baseFont)?.[1];
  if (!family) fail('unavailable');
  const profile = profiles[family];
  const firstCode = font.get('/FirstChar');
  const lastCode = font.get('/LastChar');
  const descriptorRef = font.get('/FontDescriptor');
  const widthsRef = font.get('/Widths');
  const unicodeRef = font.get('/ToUnicode');
  if (![descriptorRef, widthsRef, unicodeRef].every(hasRef) ||
      !Number.isInteger(firstCode) || !Number.isInteger(lastCode) || firstCode < 0 || lastCode > 255 || lastCode < firstCode) fail('unavailable');
  const widths = resolve(widthsRef).value;
  if (!Array.isArray(widths) || widths.length !== lastCode - firstCode + 1 ||
      !widths.every(width => Number.isFinite(width) && width >= 0 && width <= 2048)) fail('unavailable');

  const metrics = Object.entries({ ...commonMetrics, ...profile.metrics });
  const descriptor = resolve(descriptorRef).value;
  if (!exactKeys(descriptor, ['/Type', '/FontName', '/FontBBox', '/CharSet', '/FontFile', ...metrics.map(([key]) => key)]) ||
      descriptor.get('/Type') !== '/FontDescriptor' || descriptor.get('/FontName') !== baseFont ||
      descriptor.get('/CharSet') !== '' || !metrics.every(([key, value]) => descriptor.get(key) === value)) fail('unavailable');
  const bbox = descriptor.get('/FontBBox');
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every((value, index) => value === profile.bbox[index])) fail('unavailable');

  const unicode = resolve(unicodeRef);
  const unicodeProfile = profile.unicode[unicode.data?.length];
  if (!exactStreamKeys(unicode.value, ['/Length']) ||
      !unicodeProfile || digest(unicode.data) !== unicodeProfile.hash) fail('unavailable');

  const programRef = descriptor.get('/FontFile');
  if (!hasRef(programRef)) fail('unavailable');
  const program = resolve(programRef);
  if (!exactStreamKeys(program.value, ['/Length', '/Length1', '/Length2', '/Length3']) ||
      program.value.get('/Length3') !== 0 || !program.data?.length) fail('unavailable');
  if (program.data.length > maxProgramBytes) fail('size');
  const headerBytes = program.value.get('/Length1');
  const privateBytes = program.value.get('/Length2');
  if (!Number.isSafeInteger(headerBytes) || headerBytes < 1 || headerBytes > maxHeaderBytes || !Number.isSafeInteger(privateBytes) ||
      privateBytes < 5 || headerBytes + privateBytes !== program.data.length) fail('unavailable');
  const privateProgram = program.data.subarray(headerBytes);
  // The pinned PDF.js Type1 reader distinguishes binary from ASCII eexec.
  if (!binaryEexecSeed.every((byte, index) => privateProgram[index] === byte)) fail('unavailable');
  const header = Buffer.from(program.data.subarray(0, headerBytes)).toString('latin1');
  const encoding = inspectClearHeader(header, { baseFont, family, widths, firstCode, profile }, fail);
  inspectPrivateProgram(privateProgram, encoding, profile, fail);
  for (const code of unicodeProfile.unmapped ?? []) encoding.delete(code);
  for (const code of profile.cropExcluded ?? []) encoding.delete(code);
  return { family, encoding };
}

export function checkTexGlyphString(string, encoding, fail) {
  if (!string.startsWith('(') || !string.endsWith(')')) fail('unavailable');
  let length = 0;
  for (let index = 1; index < string.length - 1; index++) {
    let byte = string.charCodeAt(index);
    if (byte === 0x5c) {
      const escaped = string[index + 1];
      if (escaped === '\\' || escaped === '(' || escaped === ')') {
        byte = escaped.charCodeAt(0);
        index++;
      } else {
        const octal = string.slice(index + 1, index + 4);
        if (!/^[0-3][0-7][0-7]$/u.test(octal)) fail('unavailable');
        byte = Number.parseInt(octal, 8);
        index += 3;
      }
    } else if (byte < 0x20 || byte > 0x7e || byte === 0x28 || byte === 0x29) fail('unavailable');
    if (!encoding.has(byte)) fail('unavailable');
    length++;
  }
  return length;
}
