import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { readXmindFile } from '../../src/diagram/xmind-file.js';
import { drawioDocument } from '../../src/diagram/drawio.js';
import { openDrawingFile, packDrawingFile } from '../../src/diagram/project-file.js';

globalThis.fetch = () => assert.fail('Legacy XMind checks must stay local');
const signal = AbortSignal.timeout(15_000);
const review = /Hold release|Revise budget|ReviewerA|ReviewerB/u;

function check(project) {
  assert.doesNotMatch(JSON.stringify(project), review);
  const [field, results] = project.pages;
  assert.deepEqual(project.pages.map(page => page.name), ['Field study', 'Results']);
  const topics = page => page.objects.filter(item => item.kind === 'shape');
  assert.deepEqual(topics(field).map(item => item.label), ['Survey', 'Sample', 'Read results', 'Baseline']);
  assert.deepEqual(topics(results).map(item => item.label), ['Report', 'Sample']);
  const [, draft, jump, side] = topics(field);
  assert.equal(draft.note, 'p < 0.05 & n > 30\n\nPrévu');
  assert.equal(jump.targetPageId, results.id);
  const links = field.objects.filter(item => item.kind === 'edge' && item.label);
  assert.deepEqual(links.map(link => [link.from.port.id, link.to.port.id, link.label]), [[draft.id, side.id, 'Compare']]);
}

for (const kind of ['absent', 'empty', 'reviewed']) {
  const name = kind + '.xmind';
  const input = new File([await readFile(join(argv[2], name))], name);
  const { project, notes } = await readXmindFile(input, signal);
  check(project);
  const saved = await packDrawingFile('project', [project], new Map(), undefined, signal);
  const reopened = await openDrawingFile(new File([saved], 'Study.strata-diagram'), signal);
  check(reopened.entries[0]);
  const xml = await drawioDocument(project.pages, signal);
  assert.match(xml, /tooltip="[^"]*Prévu/u);
  assert.doesNotMatch(xml, review);
  assert.doesNotMatch(JSON.stringify(notes), review);
  assert.deepEqual(notes.map(note => [note.code, note.pageId]), kind === 'reviewed' ? [['xmComments', undefined]] : [], name);
}
console.log('Checked legacy XMind topics, links and private comments with absent, empty and populated comments.xml.');
