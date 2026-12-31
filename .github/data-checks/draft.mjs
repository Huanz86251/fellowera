// Run only data from the pinned JSON Schema Test Suite, never the upstream scripts.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { argv } from 'node:process';
import { validateSchema } from '../../src/data/schema.js';

// The suite stores multiple releases together. Apply its ordered range rules.
function matchesDraft({ compatibility }, draft) {
  if (compatibility === undefined) return true;
  let matches = false;
  for (const term of compatibility.split(',')) {
    const [, op, digits] = /^(<=|=)?(\d+)$/u.exec(term);
    const version = Number(digits);
    matches = op === '=' ? draft === version : op === '<=' ? draft <= version : draft >= version;
    if (draft <= version) break;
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
    for (const [key, value] of Object.entries(node)) {
      if (['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'].includes(key)) {
        nodes.push(...Object.values(value));
      } else if (!['const', 'enum', 'default', 'examples'].includes(key)) nodes.push(value);
    }
  }
  return dynamic ? 'schema-dynamic-ref' : undefined;
}

// A verdict alone cannot tell whether the report points at a real rule.
// After a reference the evaluation path continues in a different schema.
// Check the original path up to and including that reference.
function checkLocation(value, fragment, name, keyword) {
  assert.ok(fragment === '#' || fragment.startsWith('#/'), name);
  for (const token of decodeURIComponent(fragment.slice(1)).split('/').slice(1)) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    assert.ok(value && typeof value === 'object' && Object.hasOwn(value, key), name + ' at ' + fragment);
    value = value[key];
    if (keyword && (key === '$ref' || key === '$recursiveRef') && typeof value === 'string') {
      assert.ok(value.startsWith('#'), name);
      return;
    }
  }
  if (keyword === 'false') assert.equal(value, false, name + ' at ' + fragment);
}

const releases = [
  [4, 'http://json-schema.org/draft-04/schema#'],
  [7, 'http://json-schema.org/draft-07/schema#'],
  [2019, 'https://json-schema.org/draft/2019-09/schema'],
  [2020, 'https://json-schema.org/draft/2020-12/schema'],
];

function compare(suites, draft, uri) {
  const counts = { verdicts: 0, annotated: 0, 'schema-reference': 0, 'schema-dynamic-ref': 0 };
  for (const [file, suite] of suites) {
    for (const group of suite.tests) {
      // The editor treats supported formats as assertions. Annotation-only
      // examples describe the alternative mode where validity is unaffected.
      if (!matchesDraft(group, draft) || group.externalSchemas || group.tags?.includes('format-annotation')) continue;
      // Legacy suites omit the declaration. Boolean schemas carry no keywords.
      const rule = typeof group.schema === 'boolean' ? group.schema : { $schema: uri, ...group.schema };
      const schema = JSON.stringify(rule);
      const issue = expectedIssue(group.schema);
      // The original verdict must survive an extra example with reference-shaped data.
      const sample = { $ref: 'invoice/127', $recursiveRef: 'item/5', $dynamicRef: '#record' };
      const annotated = !issue && typeof group.schema === 'object' && JSON.stringify({
        ...rule, examples: [...(group.schema.examples ?? []), sample],
      });
      for (const example of group.tests) {
        if (!matchesDraft(example, draft)) continue;
        const name = [draft, file, group.description, example.description].join(' / ');
        const data = JSON.stringify(example.data);
        const run = () => validateSchema(data, schema);
        if (issue) {
          assert.throws(run, { issue }, name);
          counts[issue]++;
        } else {
          const result = run();
          assert.equal(result.valid, example.valid, name);
          for (const error of result.errors) {
            checkLocation(example.data, error.instanceLocation, name);
            checkLocation(rule, error.keywordLocation, name, error.keyword);
          }
          counts.verdicts++;
          if (annotated) {
            assert.equal(validateSchema(data, annotated).valid, example.valid, name + ' with an annotation');
            counts.annotated++;
          }
        }
      }
    }
  }
  console.log('Draft', draft, 'structural and format examples', counts);
  return counts;
}

const formatFiles = new Set([
  'date', 'date-time', 'duration', 'email', 'hostname', 'ipv4', 'ipv6', 'json-pointer',
  'regex', 'relative-json-pointer', 'time', 'uri', 'uri-reference', 'uri-template', 'uuid',
].map(name => 'format-' + name + '.json'));
const directory = argv[2];
const suites = new Map();
for (const file of (await readdir(directory)).sort()) {
  if (!file.endsWith('.json')) continue;
  if (file.startsWith('format-') && !formatFiles.has(file)) continue;
  const text = await readFile(join(directory, file), 'utf8');
  // Preserve each original number literal, including values beyond JS integer precision.
  const suite = JSON.parse(text, (_key, value, context) =>
    typeof value === 'number' ? JSON.rawJSON(context.source) : value);
  suites.set(file, suite);
}
// Lock counts to the pinned upstream revision so a range or filter regression
// cannot silently drop one of the releases.
const expected = {
  4: { verdicts: 884, annotated: 884, 'schema-reference': 42, 'schema-dynamic-ref': 0 },
  7: { verdicts: 1462, annotated: 1444, 'schema-reference': 42, 'schema-dynamic-ref': 0 },
  2019: { verdicts: 1841, annotated: 1823, 'schema-reference': 58, 'schema-dynamic-ref': 0 },
  2020: { verdicts: 1843, annotated: 1825, 'schema-reference': 77, 'schema-dynamic-ref': 8 },
};
for (const [draft, uri] of releases) assert.deepEqual(compare(suites, draft, uri), expected[draft]);
