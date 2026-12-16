import { proposalAuthorship, proposalDisplayName } from './accountAiTasks.js';
import { authoredReviewClientParts } from './reviewIdentity.js';

export function activityAuthorship({ actor }) {
  return proposalAuthorship({ submittedBy: actor, mcpClient: actor.mcpClient });
}

export function activityConfirmerName({ confirmedBy }, t) {
  return proposalDisplayName(confirmedBy?.displayName) || t('项目成员 {member}', 'Project member {member}', { member: '' }).trim();
}

export function activityConnection(entry) {
  const { actor, kind, connectionId } = entry;
  if (kind === 'compile-read') return null;
  return kind === 'compile' ? JSON.stringify(['compile', actor.id, actor.mcpClient.name]) : 'connection:' + connectionId;
}

export function activityConnections(rows, t) {
  const options = new Map();
  for (const entry of rows) {
    const id = activityConnection(entry);
    if (!id || options.has(id)) continue;
    const label = authoredReviewClientParts(activityAuthorship(entry), t)
      .map(({ name, text }) => name ? '\u2068' + text + '\u2069' : text).join('');
    options.set(id, { id, label, legacy: entry.kind === 'compile', reference: entry.connectionReference });
  }
  const entries = [...options.values()];
  return entries.map(({ id, label, legacy, reference }) => {
    if (!reference || !entries.some(other => other.id !== id && !other.legacy && other.label === label)) return { id, label, legacy };
    const short = reference.slice(-4);
    const shared = entries.some(other => other.id !== id && other.label === label && other.reference?.endsWith(short));
    return { id, label: label + ' · \u2066' + (shared ? reference : short) + '\u2069', legacy };
  });
}

export function projectActivityExport(rows, t) {
  return { version: 1, activity: rows.map(entry => {
    const { kind, at, revision, status, path, fromLine, toLine, locations } = entry;
    if (kind === 'compile-read') return { kind, occurredAt: at, revision };
    const { author, client } = activityAuthorship(entry);
    const record = { kind, occurredAt: at, actor: { client, member: author || t('项目成员', 'Project member') } };
    if (kind === 'compile') return { ...record, revision, status };
    if (kind === 'write' || kind === 'adopt') return { ...record, revision,
      locations: locations.map(({ path, fromLine, toLine }) => ({ path, fromLine, toLine })),
      ...(kind === 'adopt' && { confirmedBy: { member: activityConfirmerName(entry, t) } }),
    };
    if (status === 'blocked') return { ...record, status };
    return { ...record, status, revision, path, ...(fromLine !== undefined && { fromLine, toLine }) };
  }) };
}
