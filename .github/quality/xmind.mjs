// The official generator chooses fresh IDs. Check the imported links by topic and sheet.
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { Relationship, RootTopic, Summary, Topic, Workbook } from 'xmind-generator';
import { readXmindFile } from '../../src/diagram/xmind-file.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';

globalThis.fetch = () => assert.fail('Xmind checks must stay local');
const signal = AbortSignal.timeout(15_000);
const book = Workbook([
  RootTopic('Expedition').children([
    Topic('First').ref('a').labels(['Café', '庫']).note('10% humidity\nCompare <2 & >3'),
    Topic('Second').ref('b').note('ETA 9:00').children([Topic('Delta'), Topic('Beta').ref('d')]),
  ]).relationships([Relationship('Compare', { from: 'a', to: 'd' })])
    .summaries([Summary('Decide', { from: 'a', to: 'b' })]),
  RootTopic('Field log').children([
    Topic('First').ref('aa').note('Review notes'), Topic('日本語').ref('bb'),
  ]).relationships([Relationship('Amend', { from: 'aa', to: 'bb' })]),
]);
const input = new File([await book.archive()], 'Field.xmind');
const { project, notes } = await readXmindFile(input, signal);
assert.deepEqual(notes.map(note => note.code), ['xmStructures']);
function check(sheets, edited) {
  assert.deepEqual(sheets.map(sheet => sheet.name), ['Expedition', 'Field log']);
  function verify(sheet, labels, caption, target) {
    const topics = sheet.objects.filter(item => item.kind === 'shape');
    assert.deepEqual(topics.map(item => item.label), labels);
    const edges = sheet.objects.filter(item => item.kind === 'edge' && item.label);
    assert.equal(edges.length, 1);
    const [edge] = edges;
    assert.equal(edge.label, caption);
    const topic = id => topics.find(item => item.id === id);
    assert.equal(topic(edge.from.port.id).label, 'First');
    assert.equal(topic(edge.to.port.id).label, target);
    return topic(edge.from.port.id);
  }
  const first = verify(sheets[0], ['Expedition', 'First', 'Second', 'Delta', 'Beta', 'Decide'], 'Compare', 'Beta');
  const next = verify(sheets[1], ['Field log', 'First', '日本語'], 'Amend', '日本語');
  assert.equal(first.note, '10% humidity\nCompare <2 & >3\n\nCafé\n\n庫');
  assert.equal(next.note, edited ? 'Confirmed' : 'Review notes');
  return next;
}
const selected = check(project.pages, false);
selected.note = 'Confirmed';
const saved = await packDrawingFile('project', [project], new Map(), undefined, signal);
const reopened = await openDrawingFile(new File([saved], 'Log.strata-diagram'), signal);
check(reopened.entries[0].pages, true);

// An ID from the other sheet must never reconnect a dangling edge by title.
const zip = await JSZip.loadAsync(await input.arrayBuffer());
const sheets = JSON.parse(await zip.file('content.json').async('string'));
sheets[0].relationships[0].end1Id = sheets[1].rootTopic.children.attached[0].id;
zip.file('content.json', JSON.stringify(sheets));
const damaged = new File([await zip.generateAsync({ type: 'uint8array' })], 'Dangling.xmind');
const partial = await readXmindFile(damaged, signal);
assert.deepEqual(partial.notes.filter(note => note.code === 'mmMissingLinks').map(note => note.page), ['Expedition']);
const connections = partial.project.pages.map(page =>
  page.objects.filter(item => item.kind === 'edge' && item.label).map(item => item.label));
assert.deepEqual(connections, [[], ['Amend']]);
console.log('Verified notes and directed relationships after reopening two Xmind sheets and detected a misplaced endpoint.');
