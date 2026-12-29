import { databaseTableKey } from './database-drawing.js';

const stringNames = (values = []) => values.map(({ String: value }) => value?.sval ?? '');
const structuralAlterations = new Set([
  'AT_AddColumn', 'AT_DropColumn', 'AT_AddConstraint', 'AT_DropConstraint', 'AT_AlterColumnType',
  'AT_SetNotNull', 'AT_DropNotNull', 'AT_AttachPartition', 'AT_DetachPartition', 'AT_DetachPartitionFinalize',
]);
const referenceActions = { a: 'no action', r: 'restrict', c: 'cascade', n: 'set null', d: 'set default' };
const intervalRanges = {
  2: 'year', 4: 'month', 8: 'day', 1024: 'hour', 2048: 'minute', 4096: 'second',
  6: 'year to month', 1032: 'day to hour', 3080: 'day to minute', 7176: 'day to second',
  3072: 'hour to minute', 7168: 'hour to second', 6144: 'minute to second',
};
const catalogTypes = {
  int2: 'smallint', int4: 'integer', int8: 'bigint', float4: 'real', float8: 'double precision',
  bool: 'boolean', bpchar: 'character', varbit: 'bit varying', timestamptz: 'timestamp', timetz: 'time',
};

function columnType(type) {
  const names = stringNames(type.names);
  const name = names.pop();
  const catalog = names.at(-1) === 'pg_catalog';
  const readable = catalog ? catalogTypes[name] ?? name : name;
  const parameters = (type.typmods ?? []).map(({ A_Const: part }) => {
    if (!part) return null;
    return part.ival?.ival ?? (part.ival ? 0 : part.fval?.fval);
  });
  const dimensions = (type.arrayBounds ?? []).map(({ Integer: length }) =>
    length?.ival > 0 ? '[' + length.ival + ']' : '[]').join('');
  const timeZone = catalog && ['timestamptz', 'timetz'].includes(name) ? ' with time zone' : '';
  if (catalog && name === 'interval') {
    const range = intervalRanges[parameters[0]];
    const precision = parameters[1] == null ? '' : '(' + parameters[1] + ')';
    return { schemaName: null, type_name: 'interval' + (range ? ' ' + range : '') + precision + dimensions };
  }
  const args = parameters.some((part) => part == null) || !parameters.length ? '' : '(' + parameters.join(', ') + ')';
  return { schemaName: catalog ? null : names.join('.') || null, type_name: readable + args + timeZone + dimensions };
}

function qualifiedName(parts) {
  return { schemaname: parts.length > 1 ? parts.at(-2) : undefined, relname: parts.at(-1) };
}

function choices({ schemaname, relname }, scope) {
  return (schemaname ? [schemaname] : scope).map((schema) => databaseTableKey(schema, relname));
}

function tableLookup(tables, relation, scope) {
  return choices(relation, scope).map((id) => tables.get(id)).find(Boolean);
}

function isKey(item) {
  return item.kind === 'primary' || item.kind === 'unique';
}

function indexLookup({ tables, scope }, { schemaname, relname }) {
  for (const schema of schemaname ? [schemaname] : scope) {
    for (const table of tables.values()) {
      if (table.schemaName !== schema) continue;
      const index = table.constraints.find((item) => (item.index || isKey(item)) && item.name === relname);
      if (index) return { table, index };
    }
  }
}

function pathNames(values) {
  return values.map((value) => value.trim()).filter((value) => value && value !== '$user');
}

function statementPath(stmt, active) {
  const setting = stmt.VariableSetStmt;
  if (setting?.name === 'search_path') {
    if (setting.kind !== 'VAR_SET_VALUE') return ['public'];
    const values = (setting.args ?? []).map(({ A_Const }) => A_Const?.sval?.sval).filter(Boolean);
    return pathNames(values);
  }
  const select = stmt.SelectStmt;
  const call = select?.targetList?.length === 1 && select.targetList[0].ResTarget?.val?.FuncCall;
  const name = call && stringNames(call.funcname).join('.');
  if (name === 'pg_catalog.set_config' && call.args?.[0]?.A_Const?.sval?.sval === 'search_path') {
    const value = call.args[1]?.A_Const?.sval?.sval ?? '';
    return pathNames(value.split(','));
  }
  return active;
}

function addConstraint(table, source, columns, line, context) {
  const { report, tables, scope, byteLine } = context;
  const { contype, conname } = source;
  const origin = Number.isSafeInteger(source.location) && source.location >= 0 ? byteLine(source.location) : line;
  if (contype === 'CONSTR_FOREIGN') {
    const target = tableLookup(tables, source.pktable, scope);
    const relation = { kind: 'foreign', name: conname, columns: columns ?? stringNames(source.fk_attrs),
      target, targetKeys: choices(source.pktable, scope), destination: stringNames(source.pk_attrs),
      onDelete: referenceActions[source.fk_del_action], onUpdate: referenceActions[source.fk_upd_action],
      matchFull: source.fk_matchtype === 'f', inactive: !source.is_enforced,
      ...(source.skip_validation && source.is_enforced && { unvalidated: true }), line: origin };
    table.constraints.push(relation);
    return relation;
  }
  const kind = { CONSTR_PRIMARY: 'primary', CONSTR_UNIQUE: 'unique', CONSTR_NOTNULL: 'required' }[contype];
  if (kind) {
    const existingIndex = source.indexname && table.constraints.find((item) => item.index && item.kind === 'unique' && item.name === source.indexname);
    const fields = columns ?? existingIndex?.columns ?? stringNames(source.keys);
    const key = { kind, name: conname ?? existingIndex?.name, columns: fields, line: origin };
    if (isKey(key) && !key.name) {
      // Only infer ordinary, untruncated names. PostgreSQL can add suffixes
      // when a relation already occupies the name in the same schema.
      const suffix = kind === 'primary' ? 'pkey' : fields.join('_') + '_key';
      const name = table.name + '_' + suffix;
      if (new TextEncoder().encode(name).length <= 63 &&
          !indexLookup(context, { schemaname: table.schemaName, relname: name }) &&
          !tables.has(databaseTableKey(table.schemaName, name))) key.name = name;
    }
    // USING INDEX preserves the index's identity and creation order.
    if (existingIndex) table.constraints[table.constraints.indexOf(existingIndex)] = key;
    else table.constraints.push(key);
  } else if (contype !== 'CONSTR_NULL' && !contype.startsWith('CONSTR_ATTR_')) report('postgresDetails', origin);
}

function addColumn(table, column, line, context) {
  const { colname: name, typeName, is_not_null: not_null } = column;
  if (!name || !typeName) { context.report('postgresDetails', line); return; }
  if (table.fields.has(name)) { context.report('postgresBinding', line); return; }
  table.fields.set(name, { name, type: columnType(typeName), not_null });
  let relation;
  for (const { Constraint } of column.constraints ?? []) {
    if (!Constraint) continue;
    if (relation && Constraint.contype === 'CONSTR_ATTR_NOT_ENFORCED') relation.inactive = true;
    else if (relation && Constraint.contype === 'CONSTR_ATTR_ENFORCED') relation.inactive = false;
    else if (Constraint.contype.startsWith('CONSTR_ATTR_')) context.report('postgresDetails', line);
    else relation = addConstraint(table, Constraint, [name], line, context);
  }
}

function releaseForeignReferences(tables, target, includes = () => true) {
  for (const owner of tables.values()) owner.constraints = owner.constraints.filter((ref) =>
    ref.target !== target || !includes(ref));
}

// REFERENCES without a column list always binds to the primary key.
// For an explicit list PostgreSQL accepts a permutation of a unique key
// and uses the first eligible index when more than one covers that set.
function referencedKey(table, destination) {
  return table.constraints.find(item => destination.length
    ? isKey(item) && item.columns.length === destination.length && item.columns.every(name => destination.includes(name))
    : item.kind === 'primary');
}

function dropConstraint(tables, table, item, behavior) {
  if (item.kind === 'primary') {
    // Dropping a primary key does not remove the column's NOT NULL constraint.
    for (const name of item.columns) {
      const field = table.fields.get(name);
      if (field) field.not_null = true;
    }
  }
  if (behavior === 'DROP_CASCADE' && isKey(item)) {
    releaseForeignReferences(tables, table, ref => referencedKey(table, ref.destination) === item);
  }
  table.constraints = table.constraints.filter(entry => entry !== item);
}

function alterTable(table, operations, line, context) {
  for (const { AlterTableCmd: change } of operations) {
    const field = table.fields.get(change.name);
    switch (change.subtype) {
      case 'AT_AddConstraint':
        addConstraint(table, change.def.Constraint, undefined, line, context);
        break;
      case 'AT_AddColumn':
        if (!change.missing_ok || !table.fields.has(change.def.ColumnDef.colname))
          addColumn(table, change.def.ColumnDef, line, context);
        break;
      case 'AT_SetNotNull':
        if (field) field.not_null = true;
        else context.report('postgresBinding', line);
        break;
      case 'AT_DropNotNull':
        if (field) {
          field.not_null = false;
          table.constraints = table.constraints.filter(({ kind, columns }) =>
            kind !== 'required' || !columns.includes(field.name));
        } else context.report('postgresBinding', line);
        break;
      case 'AT_AttachPartition':
      case 'AT_DetachPartition':
      case 'AT_DetachPartitionFinalize': {
        const child = tableLookup(context.tables, change.def.PartitionCmd.name, context.scope);
        if (child) child.partitionOf = change.subtype === 'AT_AttachPartition' ? table : undefined;
        else context.report('postgresBinding', line);
        break;
      }
      case 'AT_AlterColumnType':
        if (field) field.type = columnType(change.def.ColumnDef.typeName);
        else context.report('postgresBinding', line);
        break;
      case 'AT_DropConstraint': {
        const item = table.constraints.find(entry => !entry.index && entry.name === change.name);
        if (item) dropConstraint(context.tables, table, item, change.behavior);
        break;
      }
      case 'AT_DropColumn': {
        if (!table.fields.delete(change.name)) {
          if (!change.missing_ok) context.report('postgresBinding', line);
          break;
        }
        const primaryChanged = table.constraints.some(({ kind, columns }) => kind === 'primary' && columns.includes(change.name));
        table.constraints = table.constraints.filter(({ columns }) => !columns.includes(change.name));
        if (change.behavior === 'DROP_CASCADE') releaseForeignReferences(context.tables, table, (ref) =>
          ref.destination.includes(change.name) || !ref.destination.length && primaryChanged);
        break;
      }
      default:
        context.report('postgresDetails', line);
    }
  }
}

function readComment(statement, context, line) {
  const { report, tables, scope } = context;
  const parts = stringNames(statement.object?.List?.items);
  const type = statement.objtype;
  if (!['OBJECT_COLUMN', 'OBJECT_TABLE', 'OBJECT_TABCONSTRAINT'].includes(type)) { report('postgresDetails', line); return; }
  const name = type !== 'OBJECT_TABLE' && parts.pop();
  const table = tableLookup(tables, qualifiedName(parts), scope);
  const item = type === 'OBJECT_COLUMN' ? table?.fields.get(name) :
    type === 'OBJECT_TABCONSTRAINT' ? table?.constraints.find((entry) => !entry.index && entry.name === name) : table;
  if (item) item.note = statement.comment == null ? undefined : { value: statement.comment };
  else report('postgresDetails', line);
}

function rename(statement, table, context, line) {
  const { tables, report } = context;
  const { renameType, newname, subname } = statement;
  if (renameType === 'OBJECT_TABLE') {
    const id = databaseTableKey(table.schemaName, newname);
    if (tables.has(id)) { report('postgresBinding', line); return; }
    const old = databaseTableKey(table.schemaName, table.name);
    table.name = newname;
    tables.delete(old);
    tables.set(id, table);
  } else if (renameType === 'OBJECT_COLUMN' && table.fields.has(subname) && !table.fields.has(newname)) {
    const updated = (name) => name === subname ? newname : name;
    table.fields = new Map([...table.fields].map(([name, field]) => [updated(name), { ...field, name: updated(name) }]));
    for (const constraint of table.constraints) constraint.columns = constraint.columns.map(updated);
    for (const owner of tables.values()) {
      for (const relation of owner.constraints) {
        if (relation.target === table) relation.destination = relation.destination.map(updated);
      }
    }
  } else if (renameType === 'OBJECT_TABCONSTRAINT') {
    const constraint = table.constraints.find(({ name, index }) => !index && name === subname);
    if (constraint) constraint.name = newname;
    else report('postgresBinding', line);
  } else report('postgresDetails', line);
}

function readStatements(records, context) {
  const { tables, report, byteLine, statementLine } = context;
  for (const { stmt, stmt_location } of records) {
    const [kind, node] = Object.entries(stmt)[0];
    const at = node.relation?.location;
    const line = at >= 0 ? byteLine(at) : statementLine(stmt_location ?? 0);
    const next = statementPath(stmt, context.scope);
    if (next !== context.scope) { context.scope = next; continue; }
    if (kind === 'CreateStmt') {
      const schemaName = node.relation.schemaname ?? context.scope[0] ?? 'public';
      const name = node.relation.relname;
      const id = databaseTableKey(schemaName, name);
      if (tables.has(id)) { if (!node.if_not_exists) report('postgresBinding', line); continue; }
      const ancestor = node.partbound && node.inhRelations?.[0]?.RangeVar;
      const partitionOf = ancestor && tableLookup(tables, ancestor, context.scope);
      if ((node.inhRelations?.length && !partitionOf) || node.ofTypename || node.partSpec) report('postgresDetails', line);
      const fields = new Map([...partitionOf?.fields ?? []].map(([name, { note, ...column }]) => [name, column]));
      const constraints = (partitionOf?.constraints ?? []).filter(({ kind }) => kind !== 'foreign')
        .map((key) => ({ ...key, columns: [...key.columns] }));
      const table = { schemaName, name, fields, constraints, line, partitionOf };
      tables.set(id, table);
      for (const { ColumnDef, Constraint } of node.tableElts ?? []) {
        if (ColumnDef) addColumn(table, ColumnDef, line, context);
        else if (Constraint) addConstraint(table, Constraint, undefined, line, context);
        else report('postgresDetails', line);
      }
    } else if (kind === 'CommentStmt') {
      readComment(node, context, line);
    } else if (kind === 'RenameStmt' && node.renameType === 'OBJECT_INDEX') {
      const match = indexLookup(context, node.relation);
      if (match) match.index.name = node.newname;
      else if (!node.missing_ok) report('postgresDetails', line);
    } else if (kind === 'DropStmt' && node.removeType === 'OBJECT_INDEX') {
      for (const entry of node.objects) {
        const match = indexLookup(context, qualifiedName(stringNames(entry.List.items)));
        if (match?.index.index) dropConstraint(context.tables, match.table, match.index, node.behavior);
        else if (!node.missing_ok) report('postgresDetails', line);
      }
    } else if (['AlterTableStmt', 'IndexStmt', 'RenameStmt'].includes(kind) && node.relation) {
      const table = tableLookup(tables, node.relation, context.scope);
      if (!table) {
        if (!node.missing_ok) {
          const structural = kind === 'RenameStmt' || kind === 'AlterTableStmt' &&
            node.cmds.some(({ AlterTableCmd }) => structuralAlterations.has(AlterTableCmd.subtype));
          report(structural ? 'postgresBinding' : 'postgresDetails', line);
        }
        continue;
      }
      if (kind === 'AlterTableStmt') alterTable(table, node.cmds, line, context);
      else if (kind === 'RenameStmt') rename(node, table, context, line);
      else {
        if (node.if_not_exists && node.idxname && indexLookup(context, { schemaname: table.schemaName, relname: node.idxname })) continue;
        const columns = node.indexParams.map(({ IndexElem }) => IndexElem.name);
        const unique = node.unique && !node.whereClause && columns.every(Boolean);
        if (!unique) report('postgresDetails', line);
        // Even an ordinary index can shadow a unique index later in the search path.
        if (unique || node.idxname) table.constraints.push({ kind: unique ? 'unique' : 'index', columns,
          name: node.idxname, index: true, line });
      }
    } else if (kind === 'DropStmt' && node.removeType === 'OBJECT_TABLE') {
      for (const entry of node.objects) {
        const table = tableLookup(tables, qualifiedName(stringNames(entry.List.items)), context.scope);
        if (!table) { if (!node.missing_ok) report('postgresBinding', line); continue; }
        tables.delete(databaseTableKey(table.schemaName, table.name));
        if (node.behavior === 'DROP_CASCADE') releaseForeignReferences(tables, table);
      }
    } else if (kind === 'CreateSchemaStmt') {
      if (node.schemaElts?.length) readStatements(node.schemaElts.map((stmt) => ({ stmt, stmt_location })),
        { ...context, scope: [node.schemaname] });
    } else if (kind !== 'VariableSetStmt') {
      report('postgresDetails', line);
    }
  }
}

const validColumns = (table, names) => names.length > 0 && new Set(names).size === names.length &&
  names.every((name) => table.fields.has(name));

function tableKeys(table, report) {
  const keys = [];
  for (const item of table.constraints) {
    if (item.kind === 'foreign' || item.kind === 'index') continue;
    if (!validColumns(table, item.columns)) { report('postgresBinding', item.line); continue; }
    if (item.kind === 'required') {
      for (const name of item.columns) table.fields.get(name).not_null = true;
    } else {
      if (item.kind === 'primary' && keys.some((key) => key.kind === 'primary')) {
        report('postgresBinding', item.line);
        continue;
      }
      if (item.kind === 'unique' && item.columns.length === 1) table.fields.get(item.columns[0]).unique = true;
      keys.push(item);
    }
  }
  return keys;
}

function foreignKeys(tables, keys, report) {
  const available = new Set(tables.values());
  const refs = [];
  for (const table of available) {
    for (const constraint of table.constraints) {
      if (constraint.kind !== 'foreign') continue;
      const { target, targetKeys, columns, name, onDelete, onUpdate, inactive, matchFull, line, unvalidated, note } = constraint;
      const other = target ? (available.has(target) ? target : undefined) : targetKeys.map((key) => tables.get(key)).find(Boolean);
      const primary = other && keys.get(other).find((item) => item.kind === 'primary');
      const targetColumns = constraint.destination.length ? constraint.destination : primary?.columns ?? [];
      if (!other || columns.length !== targetColumns.length || !validColumns(table, columns) || !validColumns(other, targetColumns)) {
        report('postgresBinding', line);
        continue;
      }
      const one = keys.get(table).some((key) => key.columns.every((field) => columns.includes(field)));
      const ends = [[table, columns, { min: 0, max: one ? 1 : '*' }], [other, targetColumns, { min: 1, max: 1 }]];
      refs.push({ name, onDelete, onUpdate, inactive, matchFull, foreignSide: 0,
        note: { value: [note?.value, 'SQL line ' + line, unvalidated && 'Constraint is not yet validated.'].filter(Boolean).join('\n') },
        endpoints: ends.map(([item, fieldNames, cardinality]) =>
          ({ schemaName: item.schemaName, tableName: item.name, fieldNames, cardinality })) });
    }
  }
  return refs;
}

function logicalTables(tables, refs, report) {
  const endpoints = new Set(refs.flatMap((ref) =>
    ref.endpoints.map(({ schemaName, tableName }) => databaseTableKey(schemaName, tableName))));
  const active = new Set(tables.values());
  function parent(table) {
    const attached = table.partitionOf;
    if (!active.has(attached) || table.note || endpoints.has(databaseTableKey(table.schemaName, table.name)) ||
        table.constraints.some(({ kind }) => kind === 'foreign') || [...table.fields.values()].some(({ note }) => note)) return;
    const sameColumns = table.fields.size === attached.fields.size && [...table.fields].every(([name, { type }]) => {
      const inherited = attached.fields.get(name)?.type;
      return inherited?.schemaName === type.schemaName && inherited?.type_name === type.type_name;
    });
    if (!table.fields.size || sameColumns) return attached;
  }
  const parents = new Map();
  for (const table of active) {
    const attached = parent(table);
    if (attached) parents.set(table, attached);
  }
  const collapsed = new Map();
  for (const [table, attached] of parents) {
    let root = attached;
    const visited = new Set([table]);
    while (parents.has(root) && !visited.has(root)) {
      visited.add(root);
      root = parents.get(root);
    }
    if (visited.has(root)) {
      report('postgresBinding', table.line);
      continue;
    }
    collapsed.set(table, root);
    report('postgresPartitions', table.line);
  }
  const groups = new Map();
  for (const [table, root] of collapsed) {
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(table.schemaName + '.' + table.name + ' · SQL line ' + table.line);
  }
  for (const [root, names] of groups) {
    root.note = { value: [root.note?.value, 'Partitions (' + names.length + ')\n' + names.join('\n')].filter(Boolean).join('\n\n') };
  }
  return [...active].filter((table) => !collapsed.has(table));
}

export function postgresSchema(statements, { byteLine, statementLine }) {
  const tables = new Map(), notes = new Map();
  const report = (code, line) => {
    if (notes.has(code)) notes.get(code).count++;
    else notes.set(code, { code, line, count: 1 });
  };
  readStatements(statements, { tables, report, byteLine, statementLine, scope: ['public'] });
  const keys = new Map([...tables.values()].map((table) => [table, tableKeys(table, report)]));
  const refs = foreignKeys(tables, keys, report);
  return {
    tables: logicalTables(tables, refs, report).map((table) => {
      const { name, schemaName, fields, line, note } = table;
      const indexes = keys.get(table).filter((key) => key.kind === 'primary').map((key) =>
        ({ pk: true, columns: key.columns.map((value) => ({ type: 'column', value })) }));
      return { name, schemaName, fields: [...fields.values()], line, note, indexes };
    }),
    refs,
    notes: [...notes.values()],
  };
}
