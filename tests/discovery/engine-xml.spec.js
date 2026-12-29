import { expect, test } from '@playwright/test';

test('XML formatting preserves namespaces, entities and literal markup when pasted back', async ({ page }) => {
  await page.goto('/');
  const results = await page.evaluate(async () => {
    const { xmlPreview } = await import('/src/reader/xml.js');
    const { summarize } = await import('/src/data/json.js');
    const samples = [
      '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>',
      '<r xmlns="urn:sample"><i xmlns=""><v/></i></r>',
      '<r><example><![CDATA[<!DOCTYPE note>]]></example></r>',
      '<r><key>line one&#13;line two</key></r>',
      '<資料><本>第一章</本></資料>',
      '<بيانات><مفتاح>١</مفتاح></بيانات>',
    ];
    return samples.map(source => {
      try {
        const text = xmlPreview(source);
        const doc = new DOMParser().parseFromString(text, 'application/xml');
        return [summarize(source).xml, text === xmlPreview(text), doc.documentElement.localName,
          doc.documentElement.firstElementChild.namespaceURI, doc.documentElement.firstElementChild.textContent.trim()];
      } catch (error) { return error.issue ?? error.message; }
    });
  });
  expect(results).toEqual([
    [true, true, 'html', 'http://www.w3.org/1999/xhtml', 'Hello'],
    [true, true, 'r', null, ''],
    [true, true, 'r', null, '<!DOCTYPE note>'],
    [true, true, 'r', null, 'line one\rline two'],
    [true, true, '資料', null, '第一章'],
    [true, true, 'بيانات', null, '١'],
  ]);
});
