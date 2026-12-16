// Keep the PDFium fallback chain local. Registering the full CID font makes
// even a short text field retain large CFF subroutine and glyph tables.
import * as hb from 'harfbuzzjs';

let modulePromise;
async function compileSubsetter() {
  // Native test and browser builds use the same locked HarfBuzz binary.
  if (import.meta.url.startsWith('file:') && globalThis.process?.getBuiltinModule) {
    const file = new URL(import.meta.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm'));
    return WebAssembly.compile(await process.getBuiltinModule('fs/promises').readFile(file));
  }
  const { default: url } = await import('harfbuzzjs/dist/harfbuzz-subset.wasm?url&no-inline');
  const result = await fetch(url);
  if (!result.ok) throw new Error('Could not load the local font subsetter.');
  return WebAssembly.compile(await result.arrayBuffer());
}

async function subsetFont(bytes, text, emoji) {
  modulePromise ??= compileSubsetter().catch((error) => { modulePromise = undefined; throw error; });
  // Only cache the module. Release the heap containing the font and character
  // selection after generation rather than retaining user-specific data.
  const { exports: wasm } = await WebAssembly.instantiate(await modulePromise);
  wasm._initialize();
  const ptr = wasm.malloc(bytes.length);
  if (!ptr) throw new Error('Not enough space to prepare the PDF font.');
  new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
  const face = wasm.hb_face_create(wasm.hb_blob_create(ptr, bytes.length, 1, 0, 0), 0);
  const input = wasm.hb_subset_input_create_or_fail();
  if (!input) throw new Error('Could not create the PDF font subset.');
  const characters = wasm.hb_subset_input_unicode_set(input);
  if (emoji) {
    // PDFium's uninstantiated variable font loses ccmp substitutions,
    // splitting flags, skin tones and ZWJ sequences into separate glyphs.
    wasm.hb_set_invert(characters);
    wasm.hb_subset_input_pin_all_axes_to_default(input, face);
  } else {
    for (const char of new Set(text)) wasm.hb_set_add(characters, char.codePointAt(0));
    const desubroutinize = 4;
    wasm.hb_subset_input_set_flags(input, wasm.hb_subset_input_get_flags(input) | desubroutinize);
  }
  const result = wasm.hb_subset_or_fail(face, input);
  if (!result) throw new Error('Could not generate the PDF font subset.');
  const data = wasm.hb_face_reference_blob(result);
  const length = wasm.hb_blob_get_length(data);
  if (!length) throw new Error('The PDF font subset is empty.');
  return new Uint8Array(wasm.memory.buffer, wasm.hb_blob_get_data(data, 0), length).slice();
}

function checksum(view, offset, length) {
  let sum = 0;
  for (let pos = offset; pos < offset + length; pos += 4) sum = (sum + view.getUint32(pos)) >>> 0;
  return sum;
}

// PDFium doesn't pass the language of a field to its font shaper. Make
// HarfBuzz's locl choices the subset's default Unicode map. Keep the actual
// text unchanged for form filling, re-editing, extraction and accessibility.
function localizeCmap(font, text, language) {
  const face = new hb.Font(new hb.Face(new hb.Blob(font.buffer)));
  const chars = [...new Set(text)].filter((char) => face.nominalGlyph(char.codePointAt(0))).sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
  if (!chars.length) return;
  const buffer = new hb.Buffer();
  buffer.addText(chars.join(''));
  buffer.setDirection(hb.Direction.LTR);
  buffer.setScript('Hani');
  buffer.setLanguage(language);
  hb.shape(face, buffer);
  const variants = new Map(buffer.getGlyphInfosAndPositions().map(({ cluster, codepoint }) => [cluster, codepoint]));
  const length = 28 + chars.length * 12;
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  // Unicode full repertoire, format 12. One single-scalar group per character.
  view.setUint16(2, 1);
  view.setUint16(4, 3);
  view.setUint16(6, 10);
  view.setUint32(8, 12);
  view.setUint16(12, 12);
  view.setUint32(16, length - 12);
  view.setUint32(24, chars.length);
  let cluster = 0, entry = 28;
  for (const char of chars) {
    const point = char.codePointAt(0);
    const gid = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\u3000-\u303f\uff01-\uff60]/u.test(char) && variants.get(cluster);
    view.setUint32(entry, point);
    view.setUint32(entry + 4, point);
    view.setUint32(entry + 8, gid || face.nominalGlyph(point));
    entry += 12;
    cluster += char.length;
  }
  return bytes;
}

// PDFium maps Identity-H glyph IDs to CIDs. Noto CJK starts with CID ==
// GID, but HarfBuzz keeps the original sparse CIDs after compacting glyphs.
// Re-index CFF in glyph order, so other readers actually paint these glyphs.
async function cjkTables(font, text, language) {
  const { create } = await import('fontkit');
  const face = create(font);
  const subset = face.createSubset();
  for (let i = 1; i < face.numGlyphs; i++) subset.includeGlyph(i);
  const cff = subset.encode();
  const cmap = language === 'zh-Hans' ? null : localizeCmap(font, text, language);
  const original = new DataView(font.buffer);
  const count = original.getUint16(4);
  const directory = 12 + count * 16;
  let size = directory;
  const tables = [];
  for (let i = 0; i < count; i++) {
    const record = 12 + i * 16;
    const tag = original.getUint32(record);
    const start = original.getUint32(record + 8);
    const end = start + original.getUint32(record + 12);
    const data = tag === 0x43464620 ? cff : tag === 0x636d6170 && cmap ? cmap : font.subarray(start, end);
    tables.push({ record, tag, offset: size, data });
    size += (data.length + 3) & ~3;
  }
  const out = new Uint8Array(size);
  out.set(font.subarray(0, directory));
  const view = new DataView(out.buffer);
  let head;
  for (const { record, tag, offset, data } of tables) {
    out.set(data, offset);
    if (tag === 0x68656164) {
      head = offset;
      view.setUint32(head + 8, 0);
    }
    view.setUint32(record + 4, checksum(view, offset, data.length));
    view.setUint32(record + 8, offset);
    view.setUint32(record + 12, data.length);
  }
  view.setUint32(head + 8, 0xb1b0afba - checksum(view, 0, out.length));
  return out;
}

export async function compactPdfFont(bytes, text, language) {
  const emoji = language === 'emoji';
  const subset = await subsetFont(bytes, text, emoji);
  return emoji ? subset : cjkTables(subset, text, language);
}
