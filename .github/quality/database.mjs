// Execute only this fixed, synthetic schema. Use DDL common to PostgreSQL and SQLite.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { planDbmlDrawing } from '../../src/diagram/dbml-drawing.js';
import { drawioFigure } from '../../src/diagram/drawio.js';
import { readDrawioFile } from '../../src/diagram/drawio-file.js';
import { diagramFile, parseDiagram, shapeMap } from '../../src/diagram/model.js';
import { planPostgresDrawing } from '../../src/diagram/postgres-drawing.js';

const schema = `
CREATE TABLE "Cargo Hub" ("Hub code" integer, "région" text, PRIMARY KEY ("région", "Hub code"));
CREATE TABLE "Route.東京" (
  leg integer PRIMARY KEY, hub integer NOT NULL, area text,
  "next leg" integer REFERENCES "Route.東京" (leg) ON DELETE SET NULL,
  FOREIGN KEY (area, hub) REFERENCES "Cargo Hub" ("région", "Hub code") ON UPDATE CASCADE ON DELETE RESTRICT
);`;
const dbml = `
Table "Cargo Hub" {
  "Hub code" integer
  "région" text
  indexes {
    ("région", "Hub code") [pk]
  }
}
Table "Route.東京" {
  leg integer [pk]
  hub integer [not null]
  area text
  "next leg" integer
}
Ref: "Route.東京".(area, hub) > "Cargo Hub".("région", "Hub code") [update: cascade, delete: restrict]
Ref: "Route.東京"."next leg" > "Route.東京".leg [delete: set null]`;
const create = 'CREATE UNIQUE INDEX "One ""route""" ON "Route.東京" (area, hub);';
const drop = 'DROP INDEX "One ""route""";';

const db = new DatabaseSync(':memory:');
function verify(objects) {
  const nodes = shapeMap(objects);
  const name = (id) => nodes.get(id).label.replace(/^public\./u, '');
  const column = (id) => name(id).split('  ·  ')[0];
  const tables = objects.filter((item) => item.databaseTable);
  const links = objects.filter((item) => item.databaseRelation);
  assert.equal(tables.length, 2);
  assert.equal(links.length, 2);
  for (const table of tables) {
    const source = name(table.id);
    const fields = db.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').all(source);
    assert.deepEqual(objects.filter((item) => item.databaseColumn === table.id).map(({ id }) => column(id)),
      fields.map((item) => item.name), source);
    const rows = db.prepare('SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq').all(source);
    for (const parts of Map.groupBy(rows, (row) => row.id).values()) {
      const [key] = parts;
      const edge = links.find((item) => name(item.from.port.id) === source && name(item.to.port.id) === key.table);
      assert.ok(edge, 'foreign key endpoints');
      const { pairs, onDelete, onUpdate } = edge.databaseRelation;
      assert.deepEqual(pairs.map((pair) => pair.map(column)), parts.map((row) => [row.from, row.to]), 'ordered columns');
      assert.equal(onDelete, key.on_delete.toLowerCase());
      assert.equal(onUpdate ?? 'no action', key.on_update.toLowerCase());
      if (parts.length > 1) {
        const unique = db.prepare('SELECT name FROM pragma_index_list(?) WHERE "unique" = 1').all(source);
        const one = unique.some((index) => db.prepare('SELECT name FROM pragma_index_info(?)').all(index.name)
          .every(({ name }) => parts.some((row) => row.from === name)));
        assert.equal(edge.startMarker.endsWith('-many'), !one, 'composite relationship multiplicity');
      }
    }
  }
}

async function check(plan) {
  const { objects } = parseDiagram(await diagramFile(plan).text());
  verify(objects);
  assert.deepEqual(plan.notes, []);
  const signal = AbortSignal.timeout(5000);
  const xml = await drawioFigure(objects, 'Routes', signal);
  const { project } = await readDrawioFile(new File([xml], 'Routes.drawio'), null, signal);
  verify(project.pages[0].objects);
  const edge = objects.find((item) => item.databaseRelation?.pairs.length === 2);
  edge.databaseRelation.pairs.reverse();
  assert.throws(() => verify(objects), /ordered columns/u);
  edge.databaseRelation.pairs.reverse();
  edge.startMarker = edge.startMarker.endsWith('-many') ? 'er-zero-one' : 'er-zero-many';
  assert.throws(() => verify(objects), /composite relationship multiplicity/u);
}

try {
  db.exec(schema);
  await check(planDbmlDrawing(dbml));
  await check(await planPostgresDrawing(schema));
  db.exec(create);
  await check(await planPostgresDrawing(schema + create));
  db.exec(drop);
  await check(await planPostgresDrawing(schema + create + drop));
  console.log('SQLite verified DBML and PostgreSQL relationships through editable saves and draw.io. Reversed pairs and wrong multiplicity were detected.');
} finally {
  db.close();
}
