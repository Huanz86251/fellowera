export const opmlSourceNote = 'Original & next <label>\nDeuxième ligne et 日本語 <provenance>\n';

export const opmlReview = '<?xml version="1.0" encoding="UTF-8"?>\n' + [
  '<opml version="2.0"><head><title>资料复核</title><expansionState>2,1</expansionState></head>',
  '<body><outline text="Plan &amp; preuve">',
  '<outline text="Sources" _note="Original &amp; next &amp;lt;label&amp;gt;&#10;Deuxième ligne et 日本語 &lt;provenance&gt;&#10;">',
  '<outline text="原本" _noteFormat="plain" _note="Literal &lt;keep&gt;&#10;Do not execute."/>',
  '</outline>',
  '<outline text="&lt;strong&gt;Sign-off&lt;/strong&gt;" _complete="true"/>',
  '</outline>',
  '<outline text="Entrega" _status="unchecked">',
  '<outline text="Versand" type="link" url="https://example.invalid/review"/>',
  '</outline></body></opml>',
].join('\n');

export function largeOpml(count = 16882) {
  const branch = '<outline text="Workshop review" _note="Night shift"><outline text="现场核对"/><outline text="日付"/></outline>';
  const leaves = Array.from({ length: count - 4 }, (_, index) => '<outline text="Item ' + (index + 1) + '"/>').join('');
  return '<opml version="2.0"><head><title>Full archive</title></head><body><outline text="Project inventory">' +
    leaves + branch + '</outline></body></opml>';
}
