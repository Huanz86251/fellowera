// Check real edits on a separate Yjs replica using ICU as an independent
// word oracle for short alphanumeric substitutions in synthetic TeX.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { parseMcpProjectFileEdit, stageMcpProjectFileEdits } from '../../scripts/latex-account-mcp-project-file-edits.mjs';
import { resolveDirectEditAnchor } from '../../src/latex/directEditAnchor.js';
import { projectMaps, putProject } from '../../src/latex/project.js';

const path = 'main.tex';
const words = new Intl.Segmenter('en', { granularity: 'word' });
const sentence = word => '🧪 (' + word + ')\r\n';
const onlyWord = text => {
  const found = [...words.segment(text)].filter(part => part.isWordLike);
  assert.equal(found.length, 1);
  return found[0].segment;
};

function verify(kind, before, after) {
  const source = new Y.Doc();
  const reviewer = new Y.Doc();
  try {
    putProject(source, { title: 'Example', files: { [path]: before }, main: path });
    Y.applyUpdate(reviewer, Y.encodeStateAsUpdate(source));
    const file = projectMaps(reviewer).files.get(path);
    const note = '% Reviewer note\n';
    file.insert(0, note);

    const operation = kind === 'replaceText' ? { kind, path, oldText: before, newText: after }
      : { kind, path, text: after, expectedDigest: createHash('sha256').update(before).digest('hex') };
    const { edits } = parseMcpProjectFileEdit({ expectedRevision: 1, operationId: 'check', operations: [operation] });
    const { update, directEdits } = stageMcpProjectFileEdits(source, edits);
    Y.applyUpdate(reviewer, update);
    assert.equal(file.toString(), note + after);
    assert.equal(directEdits.length, 1);
    const [change] = directEdits;
    assert.equal(change.before, onlyWord(before));
    assert.equal(change.after, onlyWord(after));
    const { from, to } = resolveDirectEditAnchor(reviewer, change);
    file.delete(from, to - from);
    file.insert(from, change.before);
    assert.equal(file.toString(), note + before);
  } finally {
    source.destroy();
    reviewer.destroy();
  }
}

let checks = 0;
for (const kind of ['replaceText', 'putFile']) {
  for (const left of ['', 'A', '𝒜', '𐐀', 'a\u{1D165}']) {
    for (const right of ['', '2', '𝟙', '𝒶', 'e\u0301']) {
      verify(kind, sentence(left + 'x' + right), sentence(left + 'yz' + right));
      checks++;
    }
  }
}
console.log(`Verified ${checks} MCP substitutions against ICU word boundaries and undo on a concurrent replica.`);
