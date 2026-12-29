// Run only data from the pinned JSON Schema Test Suite, never the upstream scripts.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { validateSchema } from '../../src/data/schema.js';

// The suite stores multiple releases together. Apply its ordered range rules.
function matchesDraft({ compatibility }) {
  if (compatibility === undefined) return true;
  let matches = false;
  for (const term of compatibility.split(',')) {
    const [, op, digits] = /^(<=|=)?(\d+)$/u.exec(term);
    const version = Number(digits);
    matches = op === '=' ? 2020 === version : op === '<=' ? 2020 <= version : 2020 >= version;
    if (2020 <= version) break;
  }
  return matches;
}

// The workbench accepts fragment references in the current file. Dynamic lookup
// and non-fragment references must produce specific diagnostics, never a verdict.
function expectedIssue(schema) {
  let dynamic = false;
  const nodes = [schema];
  while (nodes.length) {
    const node = nodes.pop();
    if (!node || typeof node !== 'object') continue;
    if (typeof node.$ref === 'string' && !node.$ref.startsWith('#')) return 'schema-reference';
    if (typeof node.$dynamicRef === 'string') dynamic = true;
    nodes.push(...Object.values(node));
  }
  return dynamic ? 'schema-dynamic-ref' : undefined;
}

const directory = process.argv[2];
const counts = { verdicts: 0, 'schema-reference': 0, 'schema-dynamic-ref': 0 };
for (const file of (await readdir(directory)).sort()) {
  // Format assertions vary with the selected vocabulary. This run tests structural validation.
  if (!file.endsWith('.json') || file.startsWith('format-')) continue;
  const text = await readFile(join(directory, file), 'utf8');
  // Preserve each original number literal, including values beyond JS integer precision.
  const suite = JSON.parse(text, (_key, value, context) =>
    typeof value === 'number' ? JSON.rawJSON(context.source) : value);
  for (const group of suite.tests) {
    if (!matchesDraft(group) || group.externalSchemas) continue;
    const schema = JSON.stringify(group.schema);
    const issue = expectedIssue(group.schema);
    for (const example of group.tests) {
      if (!matchesDraft(example)) continue;
      const name = [file, group.description, example.description].join(' / ');
      const run = () => validateSchema(JSON.stringify(example.data), schema);
      if (issue) {
        assert.throws(run, { issue }, name);
        counts[issue]++;
      } else {
        assert.equal(run().valid, example.valid, name);
        counts.verdicts++;
      }
    }
  }
}
console.log('Draft 2020-12 structural examples', counts);
assert.deepEqual(counts, { verdicts: 1124, 'schema-reference': 77, 'schema-dynamic-ref': 8 });
