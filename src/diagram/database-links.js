export const databaseActions = ['no action', 'restrict', 'cascade', 'set null', 'set default'];

export function readDatabaseBinding(item, validId, limit, noteLimit) {
  const { databaseTable, databaseColumn, databaseRelation } = item;
  if (databaseTable !== undefined) {
    if (item.kind !== 'shape' || databaseTable !== true || databaseColumn !== undefined || databaseRelation !== undefined)
      throw new Error('Invalid database table.');
    return { databaseTable: true };
  }
  if (databaseColumn !== undefined) {
    if (item.kind !== 'shape' || !validId(databaseColumn) || databaseRelation !== undefined)
      throw new Error('Invalid database column.');
    return { databaseColumn };
  }
  if (databaseRelation === undefined) return {};
  const { pairs, onDelete, onUpdate, note } = databaseRelation ?? {};
  if (item.kind !== 'edge' || !Array.isArray(pairs) || !pairs.length || pairs.length > limit ||
      pairs.some((pair) => !Array.isArray(pair) || pair.length !== 2 || !pair.every(validId)) ||
      (note !== undefined && (typeof note !== 'string' || note.length > noteLimit)) ||
      [onDelete, onUpdate].some((action) => action !== undefined && !databaseActions.includes(action)) ||
      [0, 1].some((side) => new Set(pairs.map((pair) => pair[side])).size !== pairs.length))
    throw new Error('Invalid database relationship.');
  return { databaseRelation: { pairs: pairs.map((pair) => pair.slice()),
    ...(onDelete && { onDelete }), ...(onUpdate && { onUpdate }), ...(note && { note }) } };
}

export function validDatabaseBinding(item, byId) {
  if (item.databaseColumn !== undefined) return byId.get(item.databaseColumn)?.databaseTable === true;
  if (!item.databaseRelation) return true;
  const ends = [item.from.port?.id, item.to.port?.id];
  return ends.every((id, side) => byId.get(id)?.databaseTable === true &&
    item.databaseRelation.pairs.every((pair) => byId.get(pair[side])?.databaseColumn === id));
}

export function pruneDatabaseBindings(objects) {
  if (!objects.some((item) => item.databaseColumn !== undefined || item.databaseRelation)) return objects;
  const byId = new Map(objects.map((item) => [item.id, item]));
  return objects.map((item) => {
    if (validDatabaseBinding(item, byId)) return item;
    const { databaseColumn, databaseRelation, ...plain } = item;
    return plain;
  });
}

export function mapDatabaseBinding(item, resolve) {
  if (item.databaseTable) return { databaseTable: true };
  if (item.databaseColumn !== undefined) {
    const databaseColumn = resolve(item.databaseColumn);
    return databaseColumn === undefined ? {} : { databaseColumn };
  }
  if (!item.databaseRelation) return {};
  const pairs = item.databaseRelation.pairs.map((pair) => pair.map(resolve));
  return pairs.every((pair) => pair.every((id) => id !== undefined)) ?
    { databaseRelation: { ...item.databaseRelation, pairs } } : {};
}

export function databaseRelationText(item, nodes) {
  if (!item.databaseRelation || !validDatabaseBinding(item, nodes)) return '';
  const { pairs, onDelete, onUpdate, note } = item.databaseRelation;
  return [...pairs.map(([from, to]) => nodes.get(from).label + ' → ' + nodes.get(to).label),
    ...(onDelete ? ['On delete: ' + onDelete] : []), ...(onUpdate ? ['On update: ' + onUpdate] : []), ...(note ? [note] : [])].join('\n');
}
