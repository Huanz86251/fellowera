// Run only the fixed DDL below in an ephemeral PostgreSQL database.
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { planPostgresDrawing } from '../../src/diagram/postgres-drawing.js';
import { shapeMap } from '../../src/diagram/model.js';

const steps = [
  `CREATE TABLE station (
     id int CONSTRAINT station_pk PRIMARY KEY, zone int, code int, name text,
     CONSTRAINT station_zone UNIQUE (zone, code)
   );
   CREATE UNIQUE INDEX station_name ON station (name);
   CREATE TABLE route (
     origin int REFERENCES station, terminal int REFERENCES station(id),
     area int, destination int, address text REFERENCES station(name),
     FOREIGN KEY (destination, area) REFERENCES station(code, zone)
   );`,
  'CREATE UNIQUE INDEX one_route ON route(origin);',
  'ALTER TABLE route ADD CONSTRAINT origin_key UNIQUE USING INDEX one_route;',
  'ALTER TABLE route DROP CONSTRAINT origin_key;',
  'ALTER TABLE station RENAME COLUMN code TO stop;',
  'ALTER TABLE station DROP CONSTRAINT station_zone CASCADE;',
  'ALTER TABLE station ADD UNIQUE (zone, stop);',
  'ALTER INDEX station_name RENAME TO previous_name;',
  'DROP INDEX previous_name CASCADE;',
  'ALTER TABLE station DROP CONSTRAINT station_pk CASCADE;',
  'ALTER TABLE station ADD PRIMARY KEY(id);',
  'ALTER TABLE route ADD CONSTRAINT restored FOREIGN KEY(terminal) REFERENCES station;',
];

function drawing(objects) {
  const nodes = shapeMap(objects);
  const label = id => nodes.get(id).label.split('  ·  ')[0].replace(/^public\./u, '');
  const name = id => label(nodes.get(id).databaseColumn) + '.' + label(id);
  const nullable = objects.filter(o => o.databaseColumn && /\bNULL\b/u.test(o.label)).map(o => name(o.id)).sort();
  const references = objects.filter(o => o.databaseRelation).map(o =>
    o.databaseRelation.pairs.map(([from, to]) => name(from) + '→' + name(to)).join(',')).sort();
  const unique = objects.filter(o => o.databaseColumn && /\bUK\b/u.test(o.label)).map(o => name(o.id)).sort();
  return { nullable, references, unique };
}

const db = await PGlite.create('memory://');
try {
  let sql = '';
  for (const step of steps) {
    await db.exec(step);
    sql += step + '\n';
    const plan = await planPostgresDrawing(sql);
    assert.deepEqual(plan.notes, [], step);
    const fields = await db.query(`
      SELECT attrelid::regclass::text || '.' || attname AS name
        FROM pg_attribute
       WHERE attrelid IN ('station'::regclass, 'route'::regclass)
         AND attnum > 0 AND NOT attisdropped AND NOT attnotnull`);
    const keys = await db.query(`
      SELECT string_agg(c.conrelid::regclass::text || '.' || a.attname || '→' ||
                        c.confrelid::regclass::text || '.' || b.attname, ',' ORDER BY pair.ord) AS name
        FROM pg_constraint c
        CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS pair(src, dst, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = pair.src
        JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = pair.dst
       WHERE c.contype = 'f' AND c.conrelid = 'route'::regclass
       GROUP BY c.oid`);
    const indexes = await db.query(`
      SELECT i.indrelid::regclass::text || '.' || a.attname AS name
        FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
       WHERE i.indrelid IN ('station'::regclass, 'route'::regclass)
         AND i.indisunique AND NOT i.indisprimary AND i.indnkeyatts = 1`);
    const names = result => result.rows.map(row => row.name).sort();
    const expected = { nullable: names(fields), references: names(keys), unique: names(indexes) };
    assert.deepEqual(drawing(plan.objects), expected, step);
    if (keys.rows.length) {
      const missing = plan.objects.find(o => o.databaseRelation);
      assert.notDeepEqual(drawing(plan.objects.filter(o => o !== missing)), expected);
    }
  }
  console.log('PGlite verified nullable fields and ordered foreign keys at ' + steps.length + ' PostgreSQL schema revisions.');
} finally {
  await db.close();
}
