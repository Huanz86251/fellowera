export const mindMapLayouts = ['right', 'left', 'balanced', 'down', 'up'];

export const topicDisplayLabel = ({ label, completed }) => completed ? '☑ ' + label : label;

export function mindMapTopology(objects) {
  const topics = new Map(objects.filter((item) => item.kind === 'shape' && item.topic).map((item) => [item.id, item]));
  const parents = new Map(), children = new Map();
  const parentId = (edge) => edge?.from.port.id;
  for (const edge of objects) {
    if (edge.kind !== 'edge' || !edge.topicBranch) continue;
    const from = edge.from.port?.id, to = edge.to.port?.id;
    if (!topics.has(from) || !topics.has(to) || parents.has(to)) continue;
    let ancestor = from;
    while (ancestor !== undefined && ancestor !== to) ancestor = parentId(parents.get(ancestor));
    if (ancestor === to) continue;
    parents.set(to, edge);
    if (!children.has(from)) children.set(from, []);
    children.get(from).push(edge);
  }
  return { topics, parents, children };
}

export function foldedMindMap(objects) {
  const counts = new Map(), hidden = new Set();
  if (!objects.some((item) => item.folded)) return { counts, hidden };
  const { topics, children } = mindMapTopology(objects);
  function hide(id) {
    let count = 0;
    for (const edge of children.get(id) ?? []) {
      const child = edge.to.port.id;
      hidden.add(child);
      count += 1 + hide(child);
    }
    return count;
  }
  for (const topic of topics.values()) {
    if (!topic.folded) continue;
    const count = hide(topic.id);
    if (count) counts.set(topic.id, count);
  }
  return { counts, hidden };
}

export function withoutTopicBranch(item) {
  const { topicBranch, ...connector } = item;
  return connector;
}

export function unfoldTopic(item) {
  if (!item.folded) return item;
  const { folded, ...topic } = item;
  return topic;
}
