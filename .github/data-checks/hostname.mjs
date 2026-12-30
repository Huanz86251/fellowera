// Read the generated labels, without sharing the independent reader's answers.
import assert from 'node:assert/strict';
import { stdin } from 'node:process';
import { json } from 'node:stream/consumers';
import { compileSchema, schemaReport } from '../../src/data/schema.js';

const rules = compileSchema('{"format":"hostname"}');
const labels = await json(stdin);
const result = {};
for (const label of labels) {
  const check = value => {
    const report = schemaReport(rules);
    report.check({ state: 'valid', value });
    return report.result.valid;
  };
  const valid = check('docs.' + label + '.example');
  assert.equal(check(label.toUpperCase()), valid, label);
  result[label] = valid;
}
console.log(JSON.stringify(result));
