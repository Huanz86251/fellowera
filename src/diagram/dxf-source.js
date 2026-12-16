import { maxDxfBytes } from './dxf-conventions.js';
import { sourceIssue } from './source-xml.js';

const tagLimit = 320_000;
const binarySignature = new TextEncoder().encode('AutoCAD Binary DXF\r\n\x1a\0');
const encodingNames = {
  ANSI_874: 'windows-874', ANSI_932: 'shift_jis', ANSI_936: 'gb18030', ANSI_949: 'euc-kr', ANSI_950: 'big5',
  DOS437: 'cp437', ANSI_1250: 'windows-1250', ANSI_1251: 'windows-1251', ANSI_1252: 'windows-1252',
  ANSI_1253: 'windows-1253', ANSI_1254: 'windows-1254', ANSI_1255: 'windows-1255', ANSI_1256: 'windows-1256',
  ANSI_1257: 'windows-1257', ANSI_1258: 'windows-1258', UTF_8: 'utf-8',
};

function asciiHeader(prefix, name) {
  return new RegExp('(?:^|[\\r\\n])[ \\t]*9[ \\t]*[\\r\\n]+\\$' + name + '[ \\t]*[\\r\\n]+[ \\t]*\\d+[ \\t]*[\\r\\n]+([^\\r\\n]+)', 'u')
    .exec(prefix)?.[1].trim();
}

function binaryHeader(prefix, name, width) {
  const variable = '$' + name + '\0';
  const index = prefix.indexOf(variable);
  if (index < 0) return undefined;
  const begin = index + variable.length + width;
  const end = prefix.indexOf('\0', begin);
  return end < 0 ? undefined : prefix.slice(begin, end);
}

function dxfEncoding(bytes, binary, width) {
  const prefix = new TextDecoder('windows-1252').decode(bytes.subarray(0, 65_536));
  const header = binary ? (name) => binaryHeader(prefix, name, width) : (name) => asciiHeader(prefix, name);
  const version = header('ACADVER');
  const codepage = header('DWGCODEPAGE')?.toUpperCase();
  if (version && version >= 'AC1021' || !binary && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return 'utf-8';
  if (codepage && !Object.hasOwn(encodingNames, codepage)) throw sourceIssue('dxfEncoding');
  return encodingNames[codepage] ?? (version ? 'windows-1252' : 'utf-8');
}

const cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

function dxfDecoder(encoding) {
  if (encoding === 'cp437') return { decode: (bytes) => new TextDecoder('iso-8859-1').decode(bytes)
    .replace(/[^\x00-\x7f]/gu, (_, position) => cp437[bytes[position] - 128]) };
  return new TextDecoder(encoding, { fatal: true });
}

function* asciiTags(bytes) {
  const utf16 = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : null;
  let text;
  try { text = dxfDecoder(utf16 ?? dxfEncoding(bytes, false, 0)).decode(bytes); }
  catch { throw sourceIssue('dxfEncoding'); }
  const lines = text.split(/\r\n|\r|\n/u);
  for (let row = 0; row + 1 < lines.length; row += 2) {
    const group = lines[row].trim();
    if (!/^\d{1,4}$/u.test(group) || Number(group) > 1071) throw sourceIssue('dxfFormat', row + 1);
    const code = Number(group), value = lines[row + 1];
    if (code !== 999) yield [code, value, row + 1];
    if (code === 0 && value.trim() === 'EOF') return;
  }
}

function binaryType(code) {
  if (code >= 310 && code <= 319 || code === 1004) return 'chunk';
  if (code >= 290 && code <= 299) return 'byte';
  if (code >= 10 && code <= 59 || code >= 110 && code <= 149 || code >= 210 && code <= 239 ||
      code >= 460 && code <= 469 || code >= 1010 && code <= 1059) return 'double';
  if (code >= 60 && code <= 79 || code >= 170 && code <= 179 || code >= 270 && code <= 289 || code >= 370 && code <= 389 ||
      code >= 400 && code <= 409 || code >= 1060 && code <= 1070) return 'short';
  if (code >= 90 && code <= 99 || code >= 420 && code <= 429 || code >= 440 && code <= 459 || code === 1071) return 'long';
  if (code >= 160 && code <= 169) return 'wide';
  return 'string';
}

function* binaryTags(bytes) {
  const width = bytes[binarySignature.length + 1] === 0 ? 2 : 1;
  let decoder;
  try { decoder = dxfDecoder(dxfEncoding(bytes, true, width)); }
  catch { throw sourceIssue('dxfEncoding'); }
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lengths = { byte: 1, short: 2, long: 4, double: 8, wide: 8 };
  let offset = binarySignature.length;
  while (offset < bytes.length) {
    let code = width === 1 ? data.getUint8(offset) : data.getUint16(offset, true);
    offset += width;
    if (width === 1 && code === 255) { code = data.getUint16(offset, true); offset += 2; }
    if (code > 1071) throw sourceIssue('dxfFormat');
    const kind = binaryType(code);
    let value;
    if (kind === 'string') {
      const end = bytes.indexOf(0, offset);
      if (end < 0) throw sourceIssue('dxfFormat');
      try { value = decoder.decode(bytes.subarray(offset, end)); }
      catch { throw sourceIssue('dxfEncoding'); }
      offset = end + 1;
    } else if (kind === 'chunk') {
      offset += 1 + data.getUint8(offset);
      if (offset > bytes.length) throw sourceIssue('dxfFormat');
      continue;
    } else {
      if (kind === 'double') value = data.getFloat64(offset, true);
      else if (kind === 'wide') value = data.getBigInt64(offset, true).toString();
      else if (kind === 'long') value = data.getInt32(offset, true);
      else if (kind === 'short') value = data.getInt16(offset, true);
      else value = data.getUint8(offset);
      offset += lengths[kind];
    }
    if (code !== 999) yield [code, value];
    if (code === 0 && value === 'EOF') return;
  }
}

const sourceSections = new Set(['HEADER', 'TABLES', 'BLOCKS', 'ENTITIES']);

export const dxfValue = (record, code) => record?.groups.find(([group]) => group === code)?.[1];
export const dxfString = (record, code, fallback = '') => String(dxfValue(record, code) ?? fallback).trim();

export function dxfNumber(record, code, fallback = NaN) {
  const value = dxfValue(record, code);
  if (value === undefined) return fallback;
  if (typeof value === 'number') return value;
  const match = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value.trim());
  return match ? Number(value) : NaN;
}

function sectionsOf(tags, signal) {
  const sections = new Map();
  let section, current, ended = false, count = 0;
  for (const [code, value, line] of tags) {
    if (count++ % 1024 === 0) signal.throwIfAborted();
    if (count > tagLimit) throw sourceIssue('dxfComplex', line);
    if (code === 0) {
      const name = String(value).trim().toUpperCase();
      if (name === 'EOF') { ended = !section && !current; break; }
      if (name === 'SECTION') {
        if (section || current) throw sourceIssue('dxfFormat', line);
        current = { name: 'SECTION', groups: [], line };
      } else if (name === 'ENDSEC') {
        if (!section) throw sourceIssue('dxfFormat', line);
        section = undefined;
        current = undefined;
      } else if (section) {
        current = { name, line, groups: [] };
        sections.get(section)?.push(current);
      } else throw sourceIssue('dxfFormat', line);
    } else if (current?.name === 'SECTION' && !section) {
      if (code !== 2) throw sourceIssue('dxfFormat', line);
      section = String(value).trim().toUpperCase();
      if (sections.has(section)) throw sourceIssue('dxfFormat', line);
      if (sourceSections.has(section)) sections.set(section, []);
      current.name = section;
      if (section === 'HEADER') sections.get(section).push(current);
    } else if (current && sections.has(section)) current.groups.push([code, value]);
  }
  if (!ended || !sections.has('ENTITIES')) throw sourceIssue('dxfFormat');
  const header = new Map();
  const fields = sections.get('HEADER')?.[0]?.groups ?? [];
  for (const [i, [code, value]] of fields.entries()) {
    if (code === 9 && fields[i + 1] && fields[i + 1][0] !== 9) header.set(String(value).trim(), fields[i + 1][1]);
  }
  return { sections, header };
}

export function readDxfSource(bytes, signal) {
  if (!bytes.length || bytes.length > maxDxfBytes) throw sourceIssue('dxfSize');
  const binary = binarySignature.every((code, index) => bytes[index] === code);
  try { return { ...sectionsOf(binary ? binaryTags(bytes) : asciiTags(bytes), signal), binary }; }
  catch (error) {
    signal.throwIfAborted();
    if (error instanceof RangeError) throw sourceIssue('dxfFormat');
    throw error;
  }
}
