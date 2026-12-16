import '../shared/browser-compat.js';
import { compileSchema, schemaReport } from './schema.js';
import { inferSchemaSamples, schemaSampleLimit } from './schema-inference.js';
import { readSchemaSource } from './schema-source.js';
import { StructuredIssue } from './diagnostics.js';

self.onmessage = async ({ data: { action, schema, port } }) => {
  try {
    const report = action === 'validate' ? schemaReport(compileSchema(schema)) : null;
    const samples = [];
    let sampledUnits = 0;
    let recordTotal;
    let scanned = 0;
    let sampleComplete = false;
    for await (const { rows, total } of readSchemaSource(port)) {
      for (const row of rows) {
        if (report) report.check(row);
        else if (row.state === 'valid') {
          if (samples.length && sampledUnits + row.units > 4_000_000) { sampleComplete = true; break; }
          samples.push(row.value);
          if (row.row !== undefined) recordTotal = total;
          sampledUnits += row.units;
          sampleComplete = samples.length === schemaSampleLimit || sampledUnits >= 4_000_000;
        }
        scanned++;
        if (sampleComplete) break;
      }
      self.postMessage({ progress: { scanned, total } });
      if (sampleComplete) break;
    }
    if (!report && !samples.length) throw new StructuredIssue('unreadable', 'Choose a readable JSON value.');
    const value = report ? report.result : inferSchemaSamples(samples);
    const basis = recordTotal === undefined ? undefined : { used: samples.length, total: recordTotal };
    self.postMessage(basis ? { value, basis } : { value });
  } catch (error) {
    port.close();
    self.postMessage({ error: { name: error.name, issue: error.issue, message: error.message, details: error.details } });
  }
};
