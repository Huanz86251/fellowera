import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';

export const legacyXmind = '<?xml version="1.0" encoding="UTF-8"?>\n' + [
  '<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" xmlns:h="http://www.w3.org/1999/xhtml" version="2.0">',
  '<sheet id="legacy"><title>旧版审核</title>',
  '<topic id="legacy-root" structure-class="org.xmind.ui.logic.left"><title>Archive plan</title>',
  '<children><topics type="attached">',
  '<topic id="legacy-source" branch="folded"><title>原始记录</title>',
  '<notes><html><h:html><h:body><h:p>Keep <h:b>evidence</h:b> &amp; provenance.</h:p></h:body></h:html></html></notes>',
  '<children><topics type="attached"><topic id="legacy-detail"><title>日付</title></topic></topics></children>',
  '</topic>',
  '<topic id="legacy-receiver"><title>Destination</title></topic>',
  '</topics><topics type="detached"><topic id="legacy-free"><title>Standalone</title></topic></topics></children>',
  '</topic>',
  '<relationships><relationship id="legacy-link" end1="legacy-detail" end2="legacy-receiver"><title>Retention</title></relationship></relationships>',
  '</sheet></xmap-content>',
].join('\n');

export const compatibilityXmind = '<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0"><sheet id="warning">' +
  '<title>Warning</title><topic id="warning-root"><title>Compatibility notice</title></topic></sheet></xmap-content>';

export function xmindSheets() {
  return [{
    id: 'research', title: '研究复核', rootTopic: {
      id: 'root', title: 'Review plan', structureClass: 'org.xmind.ui.logic.right',
      children: {
        attached: [
          { id: 'sources', title: 'Sources', branch: 'folded',
            style: { properties: { 'svg:fill': '#edf6ea', 'fo:font-weight': 'bold' } },
            children: { attached: [{ id: 'evidence', title: 'Evidence données',
              notes: { plain: { content: 'Original evidence.' } } }] } },
          { id: 'review', title: 'Review step', href: 'xmind:#publish',
            notes: { html: { content: { paragraphs: [{ spans: [{ text: 'First ' }, { text: 'span.' }] },
              { spans: [{ text: 'Résumé.' }] }] } } }, labels: ['Signed'] },
        ],
        detached: [{ id: 'free', title: 'Side note', position: { x: 430, y: 610 },
          children: { attached: [{ id: 'free-detail', title: 'Reference' }] } }],
      },
    },
    relationships: [{ id: 'support', end1Id: 'evidence', end2Id: 'review', title: 'Supporting check',
      style: { properties: { 'line-color': '#723b7c', 'line-pattern': 'dash' } } }],
  }, {
    id: 'handoff', title: 'Entrega', rootTopic: {
      id: 'handoff-root', title: 'Delivery', structureClass: 'org.xmind.ui.org-chart.up',
      children: { attached: [{ id: 'publish', title: 'Publish 결과' }] },
    },
  }];
}

export const xmindReview = '<comments xmlns="urn:xmind:xmap:xmlns:comments:2.0" version="2.0">' +
  '<comment object-id="legacy-source" author="Sample Reviewer"><content>Private feedback</content></comment></comments>';

export async function xmindArchive({ json, xml, metadata, comments, password } = {}) {
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false });
  if (json !== undefined) await writer.add('content.json', new TextReader(typeof json === 'string' ? json : JSON.stringify(json)), { password });
  if (xml !== undefined) await writer.add('content.xml', new TextReader(xml), { password });
  if (metadata !== undefined) await writer.add('metadata.json', new TextReader(JSON.stringify(metadata)), { password });
  if (comments !== undefined) await writer.add('comments.xml', new TextReader(comments));
  return writer.close();
}
