// UTS #51 lists the sequences a keyboard can enter as a single emoji.
// Test the reader itself, including its title whitespace and ellipsis budgets.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

const fallback = process.argv.includes('--fallback');
if (fallback) delete Intl.Segmenter;
else assert.equal(typeof Intl.Segmenter, 'function');
const { readingSummary, transcriptPage } = await import('../../src/data/reading.js');
const { mapCaption } = await import('../../src/diagram/mind-map-text.js');
const { manuscriptOutline } = await import('../../scripts/latex-account-mcp-file-context.mjs');
const { repairExcerpt, threadChoiceQuote, versionExcerpt } = await import('../../src/latex/reviewText.js');
const { keyOf, worksheetPreviewTextLimit, worksheetWindowText } = await import('../../src/spreadsheet/cells.js');
const { retainOcrText, reviewedPagePreview, originalOcrLayer } = await import('../../src/pdf/ocr-review.js');
const { recognitionPreviewLimit } = await import('../../src/pdf/ocr.js');
const data = await readFile(process.argv[2], 'utf8');
let checked = 0;
let cuts = 0;
let reviewCuts = 0;
let replays = 0;
async function checkDocumentPreviews(symbol, code) {
  const fit = 'm'.repeat(worksheetPreviewTextLimit - symbol.length) + symbol;
  const markers = [];
  assert.equal(worksheetWindowText(fit, false, markers, 3, 5), fit, code);
  assert.equal(worksheetWindowText(fit + 'Z', false, markers, 3, 5), fit, code);
  assert.deepEqual(markers, [], code);
  for (let inside = 1; inside < symbol.length; inside++) {
    const prefix = 'x'.repeat(worksheetPreviewTextLimit - inside);
    const clipped = [], value = prefix + symbol + ' tail';
    assert.equal(worksheetWindowText(value, false, clipped, 3, 5), prefix, code);
    assert.deepEqual(clipped, [[keyOf(3, 5), prefix.length, value.length]], code);
    assert.equal(worksheetWindowText(value, true), value, code);

    // An edit in a later region cannot be appended directly to a truncated preview.
    const start = 'B'.repeat(recognitionPreviewLimit - inside);
    const prose = start + symbol + ' tail';
    const region = { ...retainOcrText(prose), id: 0, words: [{ text: 'partial' }] };
    const page = { page: 7, review: [region, { id: 1, words: [{ text: 'extra' }], ...retainOcrText('extra') }] };
    const edits = new Map([['7:1:0', 'Changed']]);
    assert.deepEqual(reviewedPagePreview(page, edits), { preview: start, truncated: true }, code);
    edits.set('7:0:0', '  Café  ');
    assert.deepEqual(reviewedPagePreview(page, edits), { preview: 'Café\n\nChanged', truncated: false }, code);
    if (inside === 1) {
      const original = await originalOcrLayer(7, { ...region, layer: new Blob(['TS']) });
      assert.equal(original.prose, prose, code);
      replays++;
    }
  }
}

function checkCaption(text, expected, code) {
  const warnings = [];
  const { label, notes } = mapCaption(text, [], kind => warnings.push(kind), 1);
  assert.equal(label, expected, code);
  assert.equal(notes[0], text.length > 160 ? text : '', code);
  assert.deepEqual(warnings, text.length > 160 ? ['mmLongLabels'] : [], code);
}
for (const line of data.split('\n')) {
  if (!/; fully-qualified\s*#/u.test(line)) continue;
  const code = line.split(';', 1)[0].trim();
  const symbol = String.fromCodePoint(...code.split(/\s+/u).map(hex => Number.parseInt(hex, 16)));
  await checkDocumentPreviews(symbol, code);
  // The MCP outline budgets 240 UTF-16 units per heading. Check an exact
  // fit and every internal cut using the actual LaTeX heading parser.
  const titles = Array.from({ length: symbol.length }, (_, i) => 'x'.repeat(240 - symbol.length + i) + symbol);
  const outline = manuscriptOutline(titles.map(title => '\\section{' + title + '}').join('\n'), 0);
  assert.deepEqual(outline.headings.map(item => item.title),
    titles.map((title, i) => i ? title.slice(0, -symbol.length) : title), code);
  const exact = 'a'.repeat(96 - symbol.length) + symbol;
  assert.equal(readingSummary({ title: exact }).title, exact, code);
  const end = 'b'.repeat(95 - symbol.length) + symbol;
  assert.equal(readingSummary({ title: end + 'xx' }).title, end + '…', code);
  for (let inside = 1; inside < symbol.length; inside++) {
    const prefix = 'c'.repeat(95 - inside);
    assert.equal(readingSummary({ title: prefix + symbol + 'zz' }).title, prefix + '…', code);
    cuts++;
  }
  // A mind map retains the full label in a note only when it was shortened.
  const fit = 'a'.repeat(160 - symbol.length) + symbol;
  checkCaption(fit, fit, code);
  const fitsWithEllipsis = 'b'.repeat(159 - symbol.length) + symbol;
  checkCaption(fitsWithEllipsis + 'xx', fitsWithEllipsis + '…', code);
  for (let inside = 1; inside < symbol.length; inside++) {
    const prefix = 'b'.repeat(159 - inside);
    checkCaption(prefix + symbol + 'xx', prefix + '…', code);
  }
  // The repair pane budgets UTF-16 units. Versions and discussions count
  // code points, so an astral symbol occupies one slot in those labels.
  const points = [...symbol].length;
  for (const [limit, width, display] of [[360, symbol.length, repairExcerpt], [108, points, versionExcerpt], [79, points, threadChoiceQuote]]) {
    const full = 'x'.repeat(limit - width) + symbol;
    assert.equal(display(full), full, code);
    assert.equal(display(full + 'xx'), full + '…', code);
    for (let i = 1; i < width; i++) {
      const lead = 'x'.repeat(limit - i);
      assert.equal(display(lead + symbol + 'xx'), lead + '…', code);
      reviewCuts++;
    }
  }
  // The two call IDs look the same after shortening. Use the original
  // identifiers to link each result back to the right tool.
  const label = 'd'.repeat(159);
  const id = label + symbol;
  const calls = ['first', 'second'].map(name => ({ id: id + name, function: { name } }));
  const { rows } = transcriptPage([
    { role: 'assistant', tool_calls: calls },
    { role: 'tool', tool_call_id: calls[1].id, content: symbol },
    { role: 'tool', tool_call_id: calls[0].id, content: symbol },
  ], 1, 2);
  assert.deepEqual(rows.map(row => row.result.name), ['second', 'first'], code);
  assert.equal(rows[0].result.id, symbol.length === 1 ? id : label, code);
  assert.equal(rows[0].text, symbol, code);
  checked++;
}
assert.equal(checked, 3944);
assert.equal(cuts, 16120);
assert.equal(reviewCuts, 32992);
assert.equal(replays, 3884);
console.log('Verified', cuts, 'worksheet and OCR preview cuts and', replays, 'original OCR layers.');
console.log('Verified', reviewCuts, 'LaTeX review boundaries and', cuts, 'mind map boundaries with original notes.');
console.log('Verified', checked, 'Unicode 17 emoji and', cuts, 'interior title boundaries using', fallback ? 'fallback' : 'native', 'segmentation.');
