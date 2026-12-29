import { expect, test } from '@playwright/test';

for (const fallback of [false, true]) {
  test('replaces whole characters and maps printed accents ' + (fallback ? 'without' : 'with') + ' Intl.Segmenter', async ({ page }) => {
    if (fallback) await page.addInitScript(() => { delete Intl.Segmenter; });
    await page.goto('/');
    const result = await page.evaluate(async () => {
      const { locateText } = await import('/src/pdf/layout.js');
      const { prepareSearch } = await import('/src/data/search.js');
      const { findProjectMatches } = await import('/src/latex/projectSearch.js');
      const { findDrawingText } = await import('/src/diagram/drawing-find.js');
      const { planDrawingReplacement } = await import('/src/diagram/drawing-replace.js');
      const { inlineTextCaret } = await import('/src/latex/authoring.js');
      const { printedTextSlices } = await import('/src/latex/printedText.js');
      const { pdfGraphemes } = await import('/src/pdf/pdf-script-fonts.js');
      const label = 'क्ष ष';
      const search = findProjectMatches({ files: { 'main.tex': label }, query: 'ष', replacement: 'X' });
      const page = { id: 'sheet', objects: [{ id: 1, kind: 'shape', label }] };
      const [change] = planDrawingReplacement([page], { text: 'ष', replacement: 'X', scope: 'all' });
      const flags = findProjectMatches({ files: { 'flags.tex': '🇦🇧🇧🇧' }, query: '🇧🇧' });
      const [excerpt] = findDrawingText([{ ...page, objects: [{ ...page.objects[0], label: '👩‍🔬' + 'a'.repeat(27) + 'goal' }] }], 'goal');
      const query = prepareSearch({ term: 'goal', path: '', scope: 'values' });
      const [data] = query.matches('🇦🇧' + 'a'.repeat(21) + 'Goal');
      const pdf = locateText('🇦🇧' + 'a'.repeat(36) + 'Goal', 'goal');
      const item = { str: 'Cafe\u0301' };
      return {
        native: typeof Intl.Segmenter === 'function',
        matches: search.matches.map(({ from, to }) => [from, to]),
        excerpts: [data.hit, pdf.excerpt],
        flags: flags.matches.map(({ from, to }) => [from, to]),
        excerpt: excerpt.excerpt,
        label: change.after,
        caret: inlineTextCaret(item.str, 'Café', 4),
        slices: printedTextSlices([item], { item, offset: 3 }, { item, offset: 4 }),
        characters: pdfGraphemes('가क्ष👩‍🔬'),
      };
    });
    expect(result).toEqual({
      excerpts: ['…' + 'a'.repeat(21) + 'Goal', '…' + 'a'.repeat(36) + 'Goal'],
      flags: [[4, 8]], excerpt: '…' + 'a'.repeat(27) + 'goal',
      native: !fallback, matches: [[4, 5]], label: 'क्ष X', caret: 5,
      slices: [{ index: 0, text: 'Cafe\u0301', from: 3, to: 5 }], characters: ['가', 'क्ष', '👩‍🔬'],
    });
  });
}

test('PDF reader, editor and label search agree on case expansions without duplicate glyphs', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { matchPageText } = await import('/node_modules/@embedpdf/engine-core/dist/index.js');
    const { textMatches } = await import('/src/pdf/layout.js');
    const { indexPageLabels, resolvePdfPageTarget } = await import('/src/pdf/page-label-navigation.js');
    const text = 'Straße STRAẞE ΟΣ ﬃ';
    const labels = indexPageLabels(['Straße', 'STRASSE', 'ΟΣ', 'ı', 'I']);
    return {
      pages: ['STRASSE', 'strasse', 'οσ', 'i'].map(query => resolvePdfPageTarget(query, labels, 5)),
      hits: ['strasse', 'οσ', 'f', 's'].map(query => ({
        editor: matchPageText(text, { text: query }).map(({ start, count }) => [start, start + count]),
        reader: [...textMatches(text, query)].map(({ start, end }) => [start, end]),
      })),
    };
  });
  expect(result.pages).toEqual([[2], [1, 2], [3], [5]]);
  const expected = [[[0, 6], [7, 13]], [[14, 16]], [[17, 18]], [[0, 1], [4, 5], [7, 8], [11, 12]]];
  expect(result.hits).toEqual(expected.map(hits => ({ editor: hits, reader: hits })));
});
