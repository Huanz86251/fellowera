import { loadConfigFromFile } from 'vite';
import { fileURLToPath } from 'node:url';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePDFRawStream, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { locateText, readingLayout, textOccurrence } from '../src/pdf/layout.js';
import { recognitionPreviewLimit } from '../src/pdf/ocr.js';
import { originalOcrLayer, retainOcrText, reviewedPagePreview } from '../src/pdf/ocr-review.js';
import { appendTextLayer } from '../src/pdf/searchable-layer.js';
import { cleanScriptSpacing, overprintedClusters } from '../src/pdf/script-spacing.js';
import { finishPrebaseCluster, joinClusterSegments, retainedGlyphsEqual, visualMatches } from '../src/pdf/edit/visual-text.js';

test('tracks original indices through compact-script wraps and OCR syllable gaps', () => {
  for (const [source, term] of [['长期\n合同', '长期合同'], ['長期\r\n合約', '長期合約'], ['長 期 契約', '長期契約'],
    ['월 요 일', '월요일'], ['ส ํ า น ั ก ง า น', 'สำนักงาน'], ['รายได ้', 'รายได้'], ['ភា សា', 'ភាសា'], ['ພາ ສາ', 'ພາສາ']]) {
    for (const ignoreWhitespace of [false, true]) {
      const options = { ignoreWhitespace, searchBreaks: [2] };
      assert.deepEqual(textOccurrence('X' + source + 'Z', term, 0, options), { start: 1, end: source.length + 1 });
      assert.equal(locateText(source, term, { ...options, columnBreaks: [2] }), null);
    }
  }
  assert.equal(locateText('长期\n\n合同', '长期合同'), null);
  assert.equal(locateText('A B 中文', 'AB中文'), null);
  assert.equal(locateText('A\nB', 'AB', { ignoreWhitespace: true }), null);
});

test('folds stroked letters only with ignored accents, preserving exact offsets and case', () => {
  for (const [source, term] of [['được cập nhật', 'duoc cap nhat'], ['wzrósł', 'wzrosl'], ['køb', 'kob'], ['ħarifa', 'harifa']]) {
    assert.equal(locateText(source, term), null);
    assert.deepEqual(textOccurrence(source, term, 0, { ignoreAccents: true }), { start: 0, end: source.length });
    assert.equal(locateText(source, term.toUpperCase(), { ignoreAccents: true, matchCase: true }), null);
    assert.equal(locateText(term, source, { ignoreAccents: true }).count, 1);
  }
});

function positioned(text, order) {
  const glyphs = Array.from(text, (_, i) => {
    const box = { x: order[i] * 10, y: 20, width: 9, height: 12 };
    return { tight: box, loose: box };
  });
  return [{ text, charCount: text.length }, { runs: [{ start: 0, fontSize: 12, glyphs }] }];
}

test('keeps disconnected source ranges and reads decimals in logical Hebrew snippets', () => {
  const [snapshot, layout] = positioned('دXفتر', [4, 0, 3, 2, 1]);
  const [word] = visualMatches(snapshot, layout, { text: 'دفتر', snippets: true });
  assert.deepEqual(word.ranges, [{ start: 0, count: 1 }, { start: 2, count: 3 }]);
  assert.equal(word.snippet.match, 'دفتر');
  const row = 'המשרד ב-12.5% בשנת 2026.';
  const leftToRight = Array.from(row, (_, i) => row.length - 1 - i);
  leftToRight.splice(8, 5, ...leftToRight.slice(8, 13).reverse());
  leftToRight.splice(-5, 4, ...leftToRight.slice(-5, -1).reverse());
  const [hit] = visualMatches(...positioned(row, leftToRight), { text: 'המשרד', snippets: true });
  assert.equal(hit.snippet.after, ' ב-12.5% בשנת 2026.');
});

test('accepts bidi reordering after erasure only for identical surviving characters at the same positions', () => {
  const before = positioned('a/ד/', [0, 1, 2, 3]);
  const check = (text, order) => retainedGlyphsEqual(...before, [{ start: 2, count: 1 }], ...positioned(text, order));
  assert.equal(check('//a', [3, 1, 0]), true);
  assert.equal(check('//a', [2, 1, 0]), false);
  assert.equal(check('/a', [3, 0]), false);
  assert.equal(check('//aד', [3, 1, 0, 2]), false);
  assert.equal(check('///a', [3, 3, 1, 0]), false);
});

test('maps overprinted Thai marks to the original word and covers only adjacent ink', () => {
  const text = 'สำ นักนั งาน';
  const [snapshot, layout] = positioned(text, Array.from(text, (_, i) => i));
  layout.segments = ({ start }) => [{ rect: { x: start === 6 ? 30 : start * 10, y: 0, width: 9, height: 12 } }];
  const offsets = [];
  assert.equal(cleanScriptSpacing(snapshot, layout, undefined, offsets), 'สำ นัก งาน');
  assert.equal(offsets.at(-1), text.length - 1);
  const segment = (x, y) => ({ rect: { x, y, width: 8, height: 12 }, advance: 1,
    quad: { upperLeft: { x, y }, upperRight: { x: x + 8, y } } });
  const joined = joinClusterSegments([segment(2, 1), segment(14, 0), segment(120, 0), segment(130, 20)]);
  assert.equal(joined.length, 3);
  assert.deepEqual(joined[0].rect, { x: 2, y: 0, width: 20, height: 13 });
});

test('keeps mixed-script Word punctuation in the same order in paragraphs and link runs', () => {
  const run = (str, x, width, dir, y = 600) => ({ str, width, dir, transform: [14, 0, 0, 14, x, y] });
  const items = [run('(ال', 135, 10, 'rtl'), run('إ', 130, 5, 'rtl'), run('صدار', 100, 30, 'rtl'),
    run('3.1', 80, 16, 'ltr'), run('— )', 60, 20, 'ltr'), run('.Invoice #A-17', 30, 115, 'ltr', 579)];
  const { blocks } = readingLayout(items, 600, undefined, { retainRuns: true });
  assert.equal(blocks.map(({ text }) => text).join(' '), '(الإصدار 3.1) — Invoice #A-17.');
  for (const block of blocks) assert.equal(block.parts.map(({ text }) => text).join(''), block.text);
});

test('keeps unedited paragraph breaks and the truncation notice when reviewing another OCR region', () => {
  const first = 'A'.repeat(1250), second = 'B'.repeat(1249);
  const original = first + '\n\n' + second;
  const region = { id: 0, ...retainOcrText(original), words: [{ text: first, line: 0 }, { text: second, line: 1 }] };
  const entry = { page: 1, review: [region] };
  const expected = { preview: original.slice(0, recognitionPreviewLimit), truncated: true };
  assert.deepEqual(reviewedPagePreview(entry, new Map()), expected);
  entry.review.push({ id: 1, ...retainOcrText('later'), words: [{ text: 'later', line: 2 }] });
  const edits = new Map([['1:1:0', 'revised']]);
  assert.deepEqual(reviewedPagePreview(entry, edits), expected);
  edits.set('1:0:0', 'short');
  assert.deepEqual(reviewedPagePreview(entry, edits), { preview: 'short\n' + second + '\n\nrevised', truncated: false });
  edits.delete('1:0:0');
  assert.deepEqual(reviewedPagePreview(entry, edits), expected);
});

test('uses the saved spelling of a correction when computing the OCR preview length', () => {
  const prefix = 'a'.repeat(recognitionPreviewLimit - 2);
  const entry = { page: 2, review: [{ ...retainOcrText(prefix + ' b'), id: 1, words: [{ text: prefix }, { text: 'b' }] }] };
  for (const [input, expected] of [[' b ', 'b'], [' e\u0301 ', 'é']]) {
    const edits = new Map([['2:1:1', input]]);
    assert.deepEqual(reviewedPagePreview(entry, edits), { preview: prefix + ' ' + expected, truncated: false });
  }
});

test('recomputes OCR excerpts after edits without filling a clipped gap from the next region', async () => {
  const prefix = 'x'.repeat(recognitionPreviewLimit - 1);
  const text = prefix + '👩🏽‍🔬 notes';
  const first = { id: 1, ...retainOcrText(text), layer: new Blob([new Uint8Array([42])]) };
  const entry = { page: 2, review: [first, retainOcrText('later')] };
  const edits = new Map();
  assert.deepEqual(reviewedPagePreview(entry, edits), { preview: prefix, truncated: true });
  const replay = await originalOcrLayer(2, first);
  assert.deepEqual(replay.layer, new Uint8Array([42]));
  assert.equal(replay.prose, text);
  first.words = [{ text }];
  edits.set('2:1:0', 'short');
  assert.deepEqual(reviewedPagePreview(entry, edits), { preview: 'short\n\nlater', truncated: false });
  entry.review[0] = { id: 1, ...retainOcrText('OK'), words: [{ text: 'OK' }] };
  const exact = 'x'.repeat(recognitionPreviewLimit - 6) + '📎';
  entry.review[1] = retainOcrText(exact);
  assert.deepEqual(reviewedPagePreview(entry, new Map()), { preview: 'OK\n\n' + exact, truncated: false });
  entry.review[1] = retainOcrText('y'.repeat(recognitionPreviewLimit - 5) + 'e\u0301');
  assert.deepEqual(reviewedPagePreview(entry, new Map()), { preview: 'OK\n\n' + 'y'.repeat(recognitionPreviewLimit - 5), truncated: true });
});

test('removes only synthetic OCR spaces between neighbours and keeps distant columns', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([200, 100]);
  const { context } = pdf;
  const font = context.obj({ BaseFont: 'GlyphLessFont', Encoding: 'Identity-H', DescendantFonts: [{ DW: 500 }] });
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { 'f-0-0': font } }));
  const content = 'BT 3 Tr /f-0-0 12 Tf 160 Tz [ <957F0020> ] TJ 10 0 Td 160 Tz [ <671F0020> ] TJ 80 0 Td 160 Tz [ <54080020> ] TJ ET';
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(content)));
  const layer = await pdf.save();
  async function written(prose, source = layer) {
    const copy = await PDFDocument.create();
    copy.addPage([200, 100]);
    await appendTextLayer(copy, 1, source, [[0, 0], [200, 0], [0, 100]], prose);
    const result = await PDFDocument.load(await copy.save());
    const form = result.context.enumerateIndirectObjects().map(([, entry]) => entry).find((entry) =>
      entry instanceof PDFRawStream && entry.dict.get(PDFName.of('Subtype'))?.toString() === '/Form');
    return new TextDecoder().decode(decodePDFRawStream(form).getBytes());
  }
  assert.match(await written('长期合'), /<957F>.*<671F0020>.*<54080020>/u);
  assert.match(await written('长 期合'), /<957F0020>.*<671F0020>.*<54080020>/u);
  // A correction elsewhere reuses this layer. Beyond the preview, the first
  // space is still authorial, while the second comes from OCR word padding.
  const prefix = 'a'.repeat(recognitionPreviewLimit);
  const long = content.replace('160 Tz', '160 Tz [ <' + '0061'.repeat(prefix.length) +
    '0020> ] TJ 5000 0 Td 160 Tz').replace('80 0 Td', '10 0 Td');
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(long)));
  const bytes = await pdf.save();
  const prose = prefix + '长 期合';
  const replay = await originalOcrLayer(1, { ...retainOcrText(prose), layer: new Blob([bytes]) });
  const actual = await written(replay.prose, replay.layer);
  assert.match(actual, /<957F0020>.*<671F>.*<54080020>/u);
  assert.equal(actual, await written(prose, bytes));
});

test('normalises mirrored punctuation only at a changed bidi boundary with unchanged geometry', () => {
  const before = positioned('Q(א', [0, 1, 2]);
  const check = (text, order) => retainedGlyphsEqual(...before, [{ start: 0, count: 1 }], ...positioned(text, order));
  assert.equal(check(')א', [1, 2]), true);
  assert.equal(check(')א', [0, 2]), false);
  assert.equal(check(']א', [1, 2]), false);
  assert.equal(retainedGlyphsEqual(...positioned('Q(a', [0, 1, 2]), [{ start: 0, count: 1 }],
    ...positioned(')a', [1, 2])), false);
});

test('distinguishes a painted Myanmar subscript from the next occurrence of the same word', () => {
  const text = 'ငွေ ငွေ';
  const positions = [{ x: 0, y: 0, width: 8, height: 8 }, { x: 19, y: 0, width: 4, height: 26 },
    { x: 11, y: 9, width: 6, height: 5 }];
  const layout = { segments: ({ start }) => [{ rect: positions[start === 0 ? 0 : start === 3 ? 1 : 2] }] };
  const snapshot = { text, charCount: text.length };
  assert.deepEqual(overprintedClusters(snapshot, layout), [
    { first: { start: 0, count: 3 }, second: { start: 4, count: 3 }, detached: true },
  ]);
  positions[1].x = 9;
  assert.deepEqual(overprintedClusters({ ...snapshot }, layout), []);
});

test('clips a trailing Indic base sign at the next occupied cell', () => {
  const run = { start: 0, glyphs: [{}, {}], fontSize: 20, rect: { x: 14, y: 5, width: 12, height: 8 } };
  const after = { start: 3, glyphs: [{}], rect: { x: 38, y: 0, width: 10, height: 18 } };
  const segment = { advance: 1, rect: { x: 0, y: 0, width: 26, height: 18 },
    quad: { upperLeft: { x: 0, y: 0 }, upperRight: { x: 26, y: 0 } } };
  const [expanded] = finishPrebaseCluster({ runs: [run, after] }, { start: 0, count: 2 }, [segment]);
  assert.ok(expanded.rect.width > 35 && expanded.rect.width < after.rect.x);
  assert.equal(finishPrebaseCluster({ runs: [run, after] }, { start: 3, count: 1 }, [segment])[0], segment);
});

test('keeps the other syllable outside an interleaved Khmer coeng selection', () => {
  const text = 'ចាំត្រីចាំត្រីមាស';
  const snapshot = { text, charCount: text.length };
  const positions = { 0: [140, 125, 12, 9], 3: [154, 125, 7, 13], 7: [148, 120, 4, 4], 10: [160, 125, 6, 9] };
  const layout = { segments({ start }) {
    const [x, y, width, height] = positions[start];
    return [{ rect: { x, y, width, height } }];
  } };
  const offsets = [];
  assert.equal(cleanScriptSpacing(snapshot, layout, undefined, offsets), 'ចាំត្រីមាស');
  assert.equal(offsets[3], 10);
});

test('PDF search keeps one hit per original glyph across case and ligature expansions', () => {
  for (const ignoreWhitespace of [false, true]) {
    const options = { ignoreWhitespace };
    const text = 'Straße STRAẞE ΟΣ ﬃ';
    assert.equal(locateText(text, 'strasse', options)?.count, 2);
    assert.deepEqual(textOccurrence(text, 'strasse', 1, options), { start: 7, end: 13 });
    assert.deepEqual(textOccurrence(text, 'οσ', 0, options), { start: 14, end: 16 });
    assert.equal(locateText(text, 's', options)?.count, 4);
    assert.equal(locateText(text, 'f', options)?.count, 1);
    assert.deepEqual(textOccurrence(text, 'f', 0, options), { start: 17, end: 18 });
    assert.equal(textOccurrence(text, 'f', 1, options), null);
    assert.equal(locateText('sss', 's', options).count, 3);
    assert.equal(locateText(text, 'strasse', { ...options, matchCase: true }), null);
    assert.equal(locateText('Straße', 's', { ...options, wholeWord: true }), null);
  }
});

test('the bundled editor and its worker agree on original PDF glyph ranges and search index versions', async () => {
  const path = fileURLToPath(new URL('../vite.config.js', import.meta.url));
  const { config } = await loadConfigFromFile({ command: 'build', mode: 'production' }, path);
  const folder = new URL('.', import.meta.resolve('@embedpdf/engine-core'));
  const files = await readdir(folder);
  async function bundled(prefix, exports, imports = {}) {
    const chunks = files.filter(name => name.startsWith(prefix + '-') && name.endsWith('.js'));
    assert.equal(chunks.length, 1);
    const url = new URL(chunks[0], folder);
    const source = await readFile(url, 'utf8');
    const transformed = plugins => plugins.find(plugin => plugin.name === 'embedpdf-compatibility')
      .transform(source, fileURLToPath(url)) ?? source;
    const code = transformed(config.plugins);
    assert.equal(code, transformed(config.worker.plugins()));
    const resolved = code.replace(/"(\.\/[^"\n]+)"/gu, (_, name) =>
      JSON.stringify(imports[name.split('-')[0]] ?? new URL(name, url).href));
    return 'data:text/javascript,' + encodeURIComponent(resolved + '\nexport { ' + exports + ' };');
  }
  const fold = await bundled('calibrate', 'foldText, SEARCH_FOLD_VERSION');
  const { foldText, SEARCH_FOLD_VERSION } = await import(fold);
  const { matchLiteral, foldOptionsFor } = await import(await bundled('regex', 'matchLiteral, foldOptionsFor', { './calibrate': fold }));
  const match = (input, text) => matchLiteral(foldText(input), { text });
  assert.deepEqual(match('STRAẞE', 'strasse'), [{ start: 0, count: 6 }]);
  assert.deepEqual(match('Straße', 'STRAẞE'), [{ start: 0, count: 6 }]);
  assert.deepEqual(match('ßss', 's'), [{ start: 0, count: 1 }, { start: 1, count: 1 }, { start: 2, count: 1 }]);
  assert.deepEqual(match('oﬃce', 'f'), [{ start: 1, count: 1 }]);
  assert.deepEqual(matchLiteral(foldText('ẞ', { keepCase: true }), { text: 'ß', matchCase: true }), []);
  for (const [source, partial, full] of [
    ['école', 'cole', 'école'], ['e\u0301cole', 'cole', 'école'], ['e\u0301\u0327cole', 'cole', 'e\u0301\u0327cole'],
    ['विज्ञान', 'ज्ञान', 'विज्ञान'], ['a\u{1D165}b', 'b', 'a\u{1D165}b'], ['a\u0301b', 'a', 'a\u0301b'],
    ['می\u200cروم', 'روم', 'میروم'], ['می\u200cروم', 'می', 'میروم'], ['র্\u200dযাব', 'যাব', 'র্যাব'],
    ['rain\u00adfall', 'rain', 'rainfall'], ['a\u{e0001}b', 'b', 'ab'], ['a\ufeffb', 'a', 'ab'],
    ['ﬁsh', 'ish', 'fish'], ['oﬃ', 'of', 'offi'], ['Maß', 'mas', 'mass'], ['ß', 's', 'ss'],
  ]) {
    for (const ignoreWhitespace of [false, true]) for (const matchDiacritics of [false, true]) {
      const find = (input, text) => {
        const query = { text, wholeWord: true, ignoreWhitespace, matchDiacritics };
        return matchLiteral(foldText(input, foldOptionsFor(query)), query);
      };
      assert.deepEqual(find(source, full), [{ start: 0, count: source.length }]);
      assert.deepEqual(find('☀️' + partial, partial), [{ start: 2, count: partial.length }]);
      assert.deepEqual(find(source, partial), [], source);
      assert.deepEqual(find(source + ' ' + partial, partial), [{ start: source.length + 1, count: partial.length }]);
    }
  }
  assert.deepEqual(match('a\u200bb', 'ab'), []);
  assert.deepEqual(match('a\u200bb', 'a b'), [{ start: 0, count: 3 }]);
  assert.ok(SEARCH_FOLD_VERSION > 2001, 'old folded indexes must be rebuilt');
});

test('PDF excerpts keep whole characters around a folded match and respect column breaks', () => {
  const prefix = 'p'.repeat(36);
  const suffix = 's'.repeat(67);
  const text = '🇦🇧' + prefix + 'Straße' + suffix + '👩‍🔬';
  const expected = '…' + prefix + 'Straße' + suffix + '…';
  assert.deepEqual(locateText(text, 'strasse'), { count: 1, excerpt: expected });
  for (const options of [columnBreaks => ({ columnBreaks }), searchBreaks => ({ ignoreWhitespace: true, searchBreaks })]) {
    assert.deepEqual(locateText(text, 'strasse', options([10, 50])),
      { count: 1, excerpt: '…' + text.slice(10, 50) + '…' });
    assert.equal(locateText(text, 'strasse', options([42])), null);
  }
});
