// Check the schema users can save from the local JSON and JSON Lines readers.
import assert from 'node:assert/strict';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { openDocument } from '../../src/data/document.js';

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
