import { collectPreflightFigures, figureTextLimit } from './preflight-figures.js';
import { collectPreflightFields, fieldDescriptionLimit } from './preflight-fields.js';
import { writePreflightObjectCopy } from './preflight-object-copy.js';

const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const descriptions = {
  figure: { collect: collectPreflightFigures, limit: figureTextLimit, key: '/Alt',
    retained: ({ page, role, marks }) => [page, role, marks] },
  field: { collect: collectPreflightFields, limit: fieldDescriptionLimit, key: '/TU',
    retained: ({ name, type, flags, placements }) => [name, type, flags, placements] },
  widget: {
    collect: (pdf, pages, { include }) => collectPreflightFields(pdf, pages, { review: false, includeWidgets: include }).widgets,
    limit: fieldDescriptionLimit, key: '/Contents',
    retained: ({ name, type, flags, annotationFlags, position, tagIndex, bound, action, label, placements }) =>
      [name, type, flags, annotationFlags, position, tagIndex, bound, action, label, placements],
  },
};

function planDescriptions(pdf, pages, requested, { collect, key, retained }) {
  const before = collect(pdf, pages, { include: (id) => requested.has(id) });
  if (before.records.length !== requested.size || before.records.some((entry) =>
    !entry.editable || entry.description !== requested.get(entry.id).before)) {
    throw new Error('A selected description could not be matched safely.');
  }
  const expected = new Map();
  for (const entry of before.records) {
    expected.set(entry.index, { before: entry.description, description: requested.get(entry.id).description, retained: retained(entry) });
  }
  const missing = before.count - before.records.filter((entry) => entry.missing).length;
  const patches = (records) => records.map(({ id, index }) => ({
    id,
    update(dictionary) {
      if (Array.isArray(dictionary)) throw new Error('The selected tag or annotation is unavailable.');
      return { ...dictionary, [key]: 'u:' + expected.get(index).description };
    },
  }));
  function match(pdf, pages, written) {
    const after = collect(pdf, pages, { include: (_, index) => expected.has(index) });
    if (after.records.length !== expected.size || after.total !== before.total ||
        after.count !== (written ? missing : before.count)) return null;
    return after.records.every((entry) => {
      const prior = expected.get(entry.index);
      return entry.editable && prior && entry.description === (written ? prior.description : prior.before) &&
        equal(retained(entry), prior.retained);
    }) ? after.records : null;
  }
  return {
    edits: patches(before.records),
    relocate(pdf, pages) {
      const records = match(pdf, pages, false);
      return records && patches(records);
    },
    verify: (pdf, pages) => Boolean(match(pdf, pages, true)),
  };
}

export async function writePreflightDescriptions(qpdf, bytes, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 7200 ||
      new Set(changes.map(({ id, kind }) => kind + ':' + id)).size !== changes.length ||
      changes.some(({ kind, description }) => !Object.hasOwn(descriptions, kind) || typeof description !== 'string' ||
        !description || description !== description.trim() || description.length > descriptions[kind].limit ||
        /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(description))) {
    throw new Error('Enter a valid description for each selection.');
  }
  return writePreflightObjectCopy(qpdf, bytes, (pdf, pages) => {
    const counts = {};
    const plans = Object.entries(descriptions).flatMap(([kind, rules]) => {
      const list = changes.filter((change) => change.kind === kind);
      if (!list.length) return [];
      counts[kind] = list.length;
      return [planDescriptions(pdf, pages, new Map(list.map((change) => [change.id, change])), rules)];
    });
    return { plans, counts };
  });
}
