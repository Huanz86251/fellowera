// Check the schema users can save from the local JSON and JSON Lines readers.
import assert from 'node:assert/strict';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import pointer from 'jsonpointer';
import { openDocument } from '../../src/data/document.js';
import { validateSchema } from '../../src/data/schema.js';

// Supply the worker's message endpoint. Records still pass through the real
// document reader and a MessageChannel, including progress and sample limits.
globalThis.self = {};
await import('../../src/data/schema.worker.js');
async function infer(mode, rows) {
  const lines = mode === 'lines';
  const source = lines ? rows.map(row => JSON.stringify(row)).join('\r\n') : JSON.stringify(rows);
  const doc = await openDocument(new File([source], lines ? 'jobs.jsonl' : 'jobs.json'), mode);
  const { port1, port2 } = new MessageChannel();
  let result;
  self.postMessage = message => { if (!message.progress) result = message; };
  try {
    await Promise.all([
      doc.schemaSource({ scope: 'document', ref: { path: [] }, port: port1 }),
      self.onmessage({ data: { action: 'infer', port: port2 } }),
    ]);
    assert.equal(result.error, undefined);
    if (lines) assert.equal(result.basis.used, rows.length);
    return JSON.parse(result.value);
  } finally {
    port1.close();
    port2.close();
  }
}

const readers = ['fast', 'full'].map(mode => addFormats(new Ajv(), { mode }));
const separators = ['T', 't', ' ', '\n', '\r', '\t', '\u00a0', '\u2028', '\u2029', '\f', '\v', '_'];
for (const mode of ['json', 'lines']) {
  const wrap = row => mode === 'lines' ? row : [row];
  for (const separator of separators) {
    const samples = ['T', separator].map(s => ({ timestamp: '2024-02-29' + s + '23:59:59Z' }));
    const schema = await infer(mode, samples);
    for (const reader of readers) {
      const valid = reader.compile(schema);
      for (const row of samples) assert.ok(valid(wrap(row)), mode + ' separator ' + JSON.stringify(separator));
      assert.ok(!valid(wrap({ timestamp: 123 })));
      assert.ok(!valid(wrap({})));
      assert.equal(valid(wrap({ timestamp: 'invalid' })), !['t', 'T'].includes(separator));
    }
  }
}
console.log('Checked 24 inferred timestamp schemas with both Ajv format modes and negative controls.');

// An offset can put a UTC leap second at a different local clock time.
// Both readers must accept the source that the worker used for inference.
const stamps = ['2016-12-31T23:59:60Z', '2016-12-31t18:59:60-05:00', '2017-01-01T05:29:60.5+05:30'];
const dateRules = readers.map(reader => reader.compile({ type: 'string', format: 'date-time' }));
for (const mode of ['json', 'lines']) {
  const wrap = row => mode === 'lines' ? row : [row];
  for (const timestamp of stamps) {
    const rows = [{ timestamp: '2016-12-31T23:59:59Z' }, { timestamp }];
    const schema = await infer(mode, rows);
    const portable = dateRules.every(check => check(timestamp));
    for (const reader of readers) {
      const valid = reader.compile(schema);
      for (const row of rows) assert.ok(valid(wrap(row)), mode + ' ' + timestamp);
      assert.ok(!valid(wrap({ timestamp: 123 })));
      assert.equal(valid(wrap({ timestamp: 'invalid' })), !portable);
    }
  }
}
console.log('Checked six inferred leap-second schemas with both Ajv format modes.');

// Resolve each side independently against the original files. A reader must
// find the rejected field in the data and the prohibition in the schema.
const fields = ['', 'a/b~', '100%', 'a%2Fb', '~01', '単価', 'السعر', '💭', 'line\nbreak'];
for (const key of fields) {
  const rule = { type: 'array', items: { type: 'object', properties: { [key]: false } } };
  const data = [{ [key]: 'first' }, {}, { [key]: 'last' }];
  const result = validateSchema(JSON.stringify(data), JSON.stringify(rule));
  assert.equal(result.valid, false);
  assert.deepEqual(result.errors.map(error => pointer.get(data, decodeURIComponent(error.instanceLocation.slice(1)))),
    ['first', 'last']);
  for (const error of result.errors) {
    assert.equal(pointer.get(rule, decodeURIComponent(error.keywordLocation.slice(1))), false);
  }
}
console.log('Resolved both report pointers for', fields.length, 'field names with jsonpointer.');

// Project the format-email fixtures onto the cases where readers can differ:
// quoted names, single-label domains, address literals and malformed input.
const addresses = [
  'reader+notes@sub.example.org', 'id~1@255.255.255.255', 'a.b@example.org',
  '"a b"@example.org', 'reader@localhost', '"a@b"@example.org', '""@example.org',
  'a@[192.0.2.1]', 'a@[IPv6:::1]', 'a..b@example.org', 'a@-host.example',
];
const emailRules = readers.map(reader => reader.compile({ type: 'string', format: 'email' }));
for (const mode of ['json', 'lines']) {
  const wrap = row => mode === 'lines' ? row : [row];
  for (const email of addresses) {
    const samples = [{ email: 'reader@example.org' }, { email }];
    const schema = await infer(mode, samples);
    const portable = emailRules.every(valid => valid(email));
    for (const reader of readers) {
      const valid = reader.compile(schema);
      for (const row of samples) assert.ok(valid(wrap(row)), mode + ' ' + email);
      assert.ok(!valid(wrap({})));
      assert.ok(!valid(wrap({ email: 123 })));
      assert.equal(valid(wrap({ email: 'invalid' })), !portable, email);
    }
  }
}
console.log('Checked', addresses.length * 2, 'inferred mailbox schemas with both Ajv format modes.');
