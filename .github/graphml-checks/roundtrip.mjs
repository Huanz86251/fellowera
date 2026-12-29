import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stdout } from 'node:process';
import { readGraphmlFile } from '../../src/diagram/graphml-file.js';
import { graphmlDocument } from '../../src/diagram/graphml-write.js';
import { diagramFile, parseDiagram } from '../../src/diagram/model.js';

const source = new File([readFileSync(0)], 'networkx.graphml');
const plan = await readGraphmlFile(source);
assert.equal(plan.issue, undefined);
assert.deepEqual(plan.notes, []);
const { objects } = parseDiagram(await diagramFile(plan).text());
stdout.write(graphmlDocument(objects, 'Route map'));
