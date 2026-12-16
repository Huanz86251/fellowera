import { createHash } from 'node:crypto';
import { recoveryByteLimit } from './latex-account-recovery-limits.mjs';

const maxSchemaObjects = 1024;
const maxSchemaSqlBytes = 64 * 1024;
const maxTables = 256;
const maxColumns = 128;
// Legacy opaque uploads can already store 100,000,000 bytes plus SQLite row metadata.
const defaultRecoveryRowBytes = 128 * 1024 * 1024;
const safeName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
const held = reason => ({ status: 'held', reason });
const bounded = (value, max) => Number.isSafeInteger(value) && value > 0 && value <= max;
const identifier = name => '"' + name + '"';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function tableFields(db, name, withoutRowid) {
  const columns = db.prepare('PRAGMA main.table_xinfo(' + identifier(name) + ')').all();
  if (!bounded(columns.length, maxColumns) || columns.some(column => !safeName.test(column.name) || column.hidden !== 0)) return null;
  const fields = columns.map(column => identifier(column.name));
  if (withoutRowid) {
    const order = columns.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => identifier(column.name));
    return order.length ? { fields, order } : null;
  }
  const names = new Set(columns.map(column => column.name.toLowerCase()));
  const key = ['rowid', '_rowid_', 'oid'].find(alias => !names.has(alias));
  return key ? { fields: [identifier(key), ...fields], order: [identifier(key)] } : null;
}

function cell(type, value) {
  if (type === 'null') return [type];
  if (type === 'integer') return [type, value.toString()];
  if (type === 'real') {
    const data = Buffer.alloc(8);
    data.writeDoubleBE(value);
    return [type, data.toString('hex')];
  }
  return [type, value.byteLength, hash(value)];
}

function fingerprint(db, { emptyRows, revokeLinks, dataByteLimit, rowByteLimit }) {
  const manifest = createHash('sha256');
  const append = record => manifest.update(JSON.stringify(record) + '\n');
  append(['fellowera-inline-delete-coverage-v1', db.prepare('PRAGMA main.user_version').get().user_version,
    db.prepare('PRAGMA main.application_id').get().application_id]);

  const objects = db.prepare('SELECT type,name,tbl_name AS tableName,length(CAST(sql AS BLOB)) AS bytes, ' +
    'CASE WHEN length(CAST(sql AS BLOB)) <= ? THEN CAST(sql AS BLOB) END AS definition ' +
    'FROM main.sqlite_schema ORDER BY type COLLATE BINARY,name COLLATE BINARY LIMIT ?');
  let objectCount = 0;
  const tables = [];
  for (const { type, name, tableName, bytes, definition } of objects.iterate(maxSchemaSqlBytes, maxSchemaObjects + 1)) {
    if (++objectCount > maxSchemaObjects || bytes > maxSchemaSqlBytes) return held('coverage-limit');
    if (!safeName.test(name) || !safeName.test(tableName)) return held('coverage-schema-unsupported');
    append(['schema', type, name, tableName, definition && hash(definition)]);
    if (type === 'table') tables.push(name);
  }
  if (!bounded(tables.length, maxTables)) return held('coverage-limit');
  const layouts = new Map(db.prepare('PRAGMA main.table_list').all().filter(table => table.schema === 'main').map(table => [table.name, table]));
  let rows = 0;
  let bytes = 0;
  for (const name of tables) {
    const table = layouts.get(name);
    if (table?.type !== 'table') return held('coverage-schema-unsupported');
    const layout = tableFields(db, name, table.wr === 1);
    if (!layout) return held('coverage-schema-unsupported');
    if (emptyRows.has(name)) {
      append(['table', name, 0]);
      continue;
    }
    const { order } = layout;
    const fields = layout.fields.map(field =>
      revokeLinks.has(name) && field === '"revoked"' ? 'CASE WHEN "revoked" = 0 THEN 1 ELSE "revoked" END' : field);
    const from = ' FROM main.' + identifier(name) + ' ORDER BY ' + order.join(',');

    // Size the data in the same read snapshot before materializing any values.
    const lengths = fields.map(field =>
      "CASE WHEN typeof(" + field + ") = 'blob' THEN length(" + field + ") ELSE coalesce(length(CAST(" +
      field + ' AS BLOB)),0) END').join('+');
    let tableRows = 0;
    for (const size of db.prepare('SELECT ' + lengths + ' AS bytes' + from).iterate()) {
      rows++;
      tableRows++;
      bytes += size.bytes;
      if (size.bytes > rowByteLimit || bytes > dataByteLimit) return held('coverage-limit');
    }
    append(['table', name, tableRows]);
    const values = fields.map(field => "typeof(" + field + "),CASE WHEN typeof(" + field + ")='text' THEN CAST(" + field + ' AS BLOB) ELSE ' +
      field + ' END').join(',');
    const data = db.prepare('SELECT ' + values + from);
    data.setReadBigInts(true);
    data.setReturnArrays(true);
    for (const row of data.iterate()) {
      const record = [];
      for (let i = 0; i < row.length; i += 2) record.push(cell(row[i], row[i + 1]));
      append(record);
    }
  }
  return { status: 'covered', databaseSha256: manifest.digest('hex'), tables: tables.length, rows, bytes };
}

// All queries address main, including when TEMP objects or attached databases exist.
export function readLatexAccountDatabaseCoverage(db, { emptyRows = new Set(), revokeLinks = new Set() } = {}) {
  if (!db.isTransaction) throw new TypeError('Account coverage requires a caller-owned SQLite transaction.');
  const dataByteLimit = recoveryByteLimit('coverage');
  const rowByteLimit = recoveryByteLimit('row', defaultRecoveryRowBytes);
  try { return fingerprint(db, { emptyRows, revokeLinks, dataByteLimit, rowByteLimit }); }
  catch { return held('coverage-unavailable'); }
}
