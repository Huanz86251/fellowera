import { compileIssueLimit, compileWarningTopic } from './diagnostics.js';
import { manuscriptReferences } from './manuscript.js';

function groupBy(items, identify) {
  const groups = new Map();
  for (const item of items) {
    const id = identify(item);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return groups;
}

function referenceKind({ kind, inclusion }) {
  return inclusion ? 'bibliography' : kind === 'cite' ? 'citation' : 'reference';
}

export function diagnosticSourceIndex(project) {
  const { references, labels } = manuscriptReferences(project);
  return {
    uses: groupBy(references, ({ kind, inclusion, key }) => JSON.stringify([referenceKind({ kind, inclusion }), key])),
    labels: groupBy(labels, ({ name }) => name),
  };
}

export function diagnosticLocations(topic, issues, index, project) {
  const related = topic.type === 'duplicate' ? index?.labels.get(topic.key) :
    (index?.uses.get(JSON.stringify([topic.type, topic.key])) || []).concat(
      topic.type === 'citation' ? index?.uses.get(JSON.stringify(['bibliography', topic.key])) || [] : []);
  const sources = related?.length ? related : issues;
  const located = sources.filter(({ path, line }) => path && (!project || typeof project.files[path] === 'string') && Number.isInteger(line) && line > 0);
  return [...groupBy(located, ({ path, line }) => JSON.stringify([path, line])).values()].map(([{ path, line }]) => ({ path, line }));
}

function warningSignature(item, topic) {
  if (topic.key) return JSON.stringify([topic.type, topic.key]);
  const message = item.message.replace(/\s+on input line \d+\.?$/, '');
  const detail = topic.type === 'box' ? message.replace(/\s+(?:detected at line \d+|(?:in paragraph )?at lines? \d+(?:--\d+)?)$/, '') : message;
  return JSON.stringify([topic.type, item.path, detail.replace(/\s+/g, ' ').trim().replace(/\.$/, '')]);
}

function warningGroups(build, index) {
  const topics = build.issues.filter(({ severity }) => severity === 'warning')
    .map((issue) => ({ issue, topic: compileWarningTopic(issue.message) }));
  const named = new Set(topics.filter(({ topic }) => topic.type !== 'summary' && topic.key).map(({ topic }) => topic.type));
  const summaries = {
    'undefined citations': named.has('citation'),
    'undefined references': named.has('reference') || named.has('citation'),
    'multiply-defined labels': named.has('duplicate'),
  };
  const groups = groupBy(topics.filter(({ topic }) => topic.type !== 'summary' || !summaries[topic.key]),
    ({ issue, topic }) => warningSignature(issue, topic));
  return new Map([...groups].map(([id, group]) => {
    const { issue, topic } = group[0];
    return [id, { id, ...topic, message: issue.message, count: topic.key ? 1 : group.length,
      locations: diagnosticLocations(topic, group.map(({ issue }) => issue), index, build.project) }];
  }));
}

function compareWarnings(current, trial, beforeIndex, afterIndex) {
  const before = warningGroups(current, beforeIndex);
  const after = warningGroups(trial, afterIndex);
  const added = [];
  const cleared = [];
  const frequency = [];
  const retained = [];
  for (const [id, next] of after) {
    const prior = before.get(id);
    if (!prior) added.push(next);
    else if (prior.count !== next.count) frequency.push({ before: prior, after: next });
    else retained.push({ before: prior, after: next });
  }
  for (const [id, prior] of before) if (!after.has(id)) cleared.push(prior);
  return { added, cleared, frequency, retained, engineChanged: current.project.engine !== trial.project.engine };
}

function compareReferences(before, after) {
  const changes = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const prior = before.get(id) || [];
    const next = after.get(id) || [];
    if (prior.length === next.length) continue;
    const first = (next.length ? next : prior)[0];
    changes.push({ id, kind: referenceKind(first), key: first.key, before: prior, after: next });
  }
  return changes;
}

export function reviewTrialImpact(currentProject, current, trial) {
  const before = diagnosticSourceIndex(currentProject);
  const after = diagnosticSourceIndex(trial.project);
  const limited = current?.issues.length >= compileIssueLimit || trial.issues.length >= compileIssueLimit;
  return {
    warnings: current && !limited ? compareWarnings(current, trial, before, after) : null,
    limited,
    references: compareReferences(before.uses, after.uses),
  };
}
