import { expect, test } from '@playwright/test';

for (const fallback of [false, true]) {
  test('replaces whole characters and maps printed accents ' + (fallback ? 'without' : 'with') + ' Intl.Segmenter', async ({ page }) => {
    if (fallback) await page.addInitScript(() => { delete Intl.Segmenter; });
    await page.goto('/');
    const result = await page.evaluate(async () => {
      const { findProjectMatches } = await import('/src/latex/projectSearch.js');
      const { planDrawingReplacement } = await import('/src/diagram/drawing-replace.js');
      const { inlineTextCaret } = await import('/src/latex/authoring.js');
      const { printedTextSlices } = await import('/src/latex/printedText.js');
      const { pdfGraphemes } = await import('/src/pdf/pdf-script-fonts.js');
      const label = 'क्ष ष';
      const search = findProjectMatches({ files: { 'main.tex': label }, query: 'ष', replacement: 'X' });
      const page = { id: 'sheet', objects: [{ id: 1, kind: 'shape', label }] };
      const [change] = planDrawingReplacement([page], { text: 'ष', replacement: 'X', scope: 'all' });
      const item = { str: 'Cafe\u0301' };
      return {
        native: typeof Intl.Segmenter === 'function',
        matches: search.matches.map(({ from, to }) => [from, to]),
        label: change.after,
        caret: inlineTextCaret(item.str, 'Café', 4),
        slices: printedTextSlices([item], { item, offset: 3 }, { item, offset: 4 }),
        characters: pdfGraphemes('가क्ष👩‍🔬'),
      };
    });
    expect(result).toEqual({
      native: !fallback, matches: [[4, 5]], label: 'क्ष X', caret: 5,
      slices: [{ index: 0, text: 'Cafe\u0301', from: 3, to: 5 }], characters: ['가', 'क्ष', '👩‍🔬'],
    });
  });
}
