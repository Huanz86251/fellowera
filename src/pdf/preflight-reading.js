import { markedOccurrence, markedText, readMarkedPageText } from './marked-content.js';

export function taggedPageOrder(tree, items, allowText = true) {
  if (!tree?.children?.length) return { entries: [], limited: false };
  const { occurrences, limited: textLimited } = markedText(allowText ? items : []);
  return readOrder(tree, occurrences, textLimited, allowText);
}

function readOrder(tree, occurrences, textLimited, allowText) {
  if (!tree?.children?.length) return { entries: [], limited: false };
  let remainingText = 80_000;
  let limited = textLimited;
  let remainingTags = 450;
  function visit(nodes, depth, role) {
    const children = [];
    for (const node of nodes ?? []) {
      if (depth > 24 || remainingTags <= 0) { limited = true; break; }
      remainingTags--;
      if (node.type === 'content') {
        const group = markedOccurrence(occurrences, node.id, role);
        const room = Math.min(1600, remainingText);
        let text = '';
        for (const item of group?.items ?? []) {
          const value = item.str + (item.hasEOL ? '\n' : ' ');
          text += value.slice(0, room - text.length);
          if (text.length >= room) { limited = true; break; }
        }
        remainingText -= text.length;
        children.push({ type: 'content', text: text.trim() || undefined });
      }
      else if (node.type === 'annotation' || node.type === 'object') children.push({ type: node.type });
      else if (node.role) children.push({
        type: 'tag', role: node.role, lang: node.lang, description: allowText ? (node.alt || node.actualText)?.slice(0, 500) : undefined,
        children: visit(node.children, depth + 1, node.role),
      });
    }
    return children;
  }
  return { entries: visit(tree.children, 0), limited };
}

export async function readTaggedPage(page, allowText, signal, regions = []) {
  const tree = await page.getStructTree();
  signal.throwIfAborted();
  const extracted = allowText && tree?.children?.length ? await readMarkedPageText(page, signal) : undefined;
  signal.throwIfAborted();
  const { occurrences, limited: textLimited } = markedText(extracted?.items);
  const order = readOrder(tree, occurrences, textLimited, allowText);
  const snippets = {};
  if (regions.length && allowText && page.ref) {
    const { num, gen } = page.ref;
    const prefix = 'p' + num + 'R' + (gen || '') + '_mc';
    for (const { id, marks } of regions) {
      const words = marks.slice(0, 12).flatMap(({ mcid, role }) =>
        markedOccurrence(occurrences, prefix + mcid, role)?.items.slice(0, 8).map(({ str }) => str) ?? []);
      const summary = words.join(' ').replace(/\s+/gu, ' ').trim().slice(0, 150);
      if (summary) snippets[id] = summary;
    }
  }
  return { ...order, snippets, limited: order.limited || Boolean(extracted?.limited) };
}
