import { manuscriptReferences } from './manuscript.js';
import { referenceRows } from './referenceTools.js';
import { lineAt, lineOffsets, reviewGroupRanges } from './reviewProposal.js';

export function replaceReviewChoice(plan, fix) {
  const entry = plan.changes.find(({ path }) => path === fix.path);
  if (!entry || typeof entry.value !== 'string' || entry.value.slice(fix.from, fix.to) !== fix.expected) return null;
  for (const { group, start, end } of reviewGroupRanges(entry.groups)) {
    if (fix.from < start || fix.to > end || fix.from === fix.to && (fix.from === start || fix.from === end)) continue;
    const text = group.saved.slice(0, fix.from - start) + fix.insert + group.saved.slice(fix.to - start);
    const anchor = fix.kind === 'replace' ? repairAnchor(entry.value, start, group.reviewId, fix) : null;
    return { id: group.reviewId, path: fix.path, line: fix.line, anchor, choice: { mode: 'manual', text } };
  }
  return null;
}

function repairAnchor(source, start, reviewId, fix) {
  if (/[\r\n]/.test(fix.expected + fix.insert)) return null;
  const lines = lineOffsets(source);
  const line = lineAt(lines, fix.from);
  const from = lines[line - 1];
  const to = lines[line] ?? source.length;
  const text = source.slice(from, fix.from) + fix.insert + source.slice(fix.to, to);
  return { reviewId, relativeLine: line - lineAt(lines, start), text };
}

function automaticThreads(plan, amendment) {
  if (!amendment.anchor) return [];
  return plan.reviewActions.filter(({ id, kind, path, position }) => kind === 'thread'
    && path === amendment.path && position === amendment.line
    && plan.chosen.some(({ row, choice }) => row.id === id && (choice.line === undefined || choice.line === '')));
}

export function reviewRepairScope(plan, topic, guide, amendment, fix) {
  const kind = fix?.kind || 'keep';
  let uses = guide.locations.length;
  const bibliography = topic.type === 'database' ? topic.path : fix?.library;
  if (bibliography) {
    const source = topic.type === 'database' ? plan.current : plan.draft;
    const keys = new Set(definitions(source, topic).filter(({ path }) => path === bibliography).map(({ name }) => name));
    uses = manuscriptReferences(plan.draft).references.filter(({ kind, key }) => kind === 'cite' && keys.has(key)).length;
  }
  const scope = { kind, type: topic.type, path: amendment.path, line: amendment.line,
    key: topic.key, uses, discussions: automaticThreads(plan, amendment).length };
  if (kind === 'replace') scope.replacement = fix.insert;
  if (guide.library) scope.library = guide.library;
  return scope;
}

export function repairedReviewDecisions(plan, decisions, amendment) {
  const choice = amendment.scope ? { ...amendment.choice, repairs: [
    ...(amendment.choice.mode === 'keep' ? [] : decisions.get(amendment.id)?.repairs || []), amendment.scope,
  ] } : amendment.choice;
  const next = new Map(decisions).set(amendment.id, choice);
  for (const note of automaticThreads(plan, amendment)) {
    next.set(note.id, { ...next.get(note.id), repairAnchor: amendment.anchor });
  }
  return next;
}

function definitions(project, topic) {
  return topic.type === 'reference' ? manuscriptReferences(project).labels : referenceRows(project).filter(({ kind }) => kind === 'cite');
}

export function keepReviewDefinition(plan, topic) {
  let location;
  if (topic.type === 'database') {
    if (typeof plan.current.files[topic.path] !== 'string' || Object.hasOwn(plan.draft.files, topic.path)) return null;
    location = { path: topic.path };
  } else if (topic.type === 'reference' || topic.type === 'citation') {
    const original = definitions(plan.current, topic).filter(({ name, linked }) => name === topic.key && linked !== false);
    if (original.length !== 1 || definitions(plan.draft, topic).some(({ name }) => name === topic.key)) return null;
    location = original[0];
  } else return null;

  const entry = plan.changes.find(({ path }) => path === location.path);
  if (!entry) return null;
  const whole = plan.chosen.find(({ row }) => row.path === location.path && row.kind === 'file');
  if (whole && entry.value === undefined) {
    return { id: whole.row.id, path: location.path, line: location.line, choice: { mode: 'keep' } };
  }
  if (!location.line || typeof entry.text !== 'string') return null;
  const offsets = lineOffsets(entry.text);
  const start = offsets[location.line - 1];
  const end = offsets[location.line] ?? entry.text.length;
  const matching = entry.groups.filter((group) => group.from < end && group.to > start);
  if (matching.length !== 1) return null;
  const [group] = matching;
  return { id: group.reviewId, path: location.path, line: lineAt(offsets, group.from),
    prior: group.saved, restored: group.current, choice: { mode: 'keep' } };
}
