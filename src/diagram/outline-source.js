import { GFM, parser } from '@lezer/markdown';
import { maxDiagramNote } from './model.js';
import { maxMermaidText } from './mermaid-source.js';

const markdown = parser.configure(GFM);
const headingLevel = ({ name }) => Number(/^(?:ATX|Setext)Heading([1-6])$/.exec(name)?.[1] ?? 0);
const isList = ({ name }) => name === 'BulletList' || name === 'OrderedList';
const isBreak = ({ name }) => name === 'HorizontalRule' || name === 'LinkReference';
const entities = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', ' ']]);

function children(node) {
  const result = [];
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child);
  return result;
}

function entity(raw) {
  const key = raw.slice(1, -1);
  if (entities.has(key)) return entities.get(key);
  if (!key.startsWith('#')) return raw;
  const hex = /^#x/i.test(key);
  const value = parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
  return value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : '\ufffd';
}

function inlineLabel(node, text) {
  const value = text.slice(node.from, node.to);
  if (node.name === 'Entity') return entity(value);
  if (node.name === 'Escape') return value.slice(1);
  if (node.name === 'TaskMarker') return /\[x\]/i.test(value) ? '☑' : '☐';
  if (['Link', 'Image'].includes(node.name)) {
    const opener = node.getChild('LinkMark');
    let limit = opener?.nextSibling;
    while (limit && limit.name !== 'LinkMark') limit = limit.nextSibling;
    if (!opener || !limit) return value;
    return inlineParts(text, opener.to, limit.from, children(node).filter((part) => part.from >= opener.to && part.to <= limit.from));
  }
  if (/Mark$/.test(node.name) || ['HTMLTag', 'Comment', 'ProcessingInstruction'].includes(node.name)) return '';
  return inlineParts(text, node.from, node.to, children(node));
}

function inlineParts(text, start, end, elements) {
  let value = '', offset = start;
  for (const element of elements) {
    value += text.slice(offset, element.from) + inlineLabel(element, text);
    offset = element.to;
  }
  return value + text.slice(offset, end);
}

const labelText = (value) => value.replace(/[\u0000-\u001f\s]+/g, ' ').trim();

function extractHeader(text) {
  const match = text.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  const title = match?.[1].match(/^title:[ \t]*(.+)$/im)?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2');
  return { offset: match?.[0].length ?? 0, title: labelText(title ?? '') };
}

export function readMarkdownOutline(source, fallback, topicLimit) {
  if (source.length > maxMermaidText) return { issue: { code: 'sourceSize' } };
  const text = source.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const { offset, title } = extractHeader(text);
  const content = text.slice(offset);
  const blocks = children(markdown.parse(content).topNode);
  const headings = blocks.filter((node) => headingLevel(node));
  const topItems = blocks.filter(isList).flatMap((node) => node.getChildren('ListItem'));
  const h1 = headings.filter((node) => headingLevel(node) === 1);
  const rootHeading = h1.length === 1 && headings[0] === h1[0] ? h1[0] : null;
  const rootListItem = !headings.length && topItems.length === 1 ? topItems[0] : null;
  const lineAt = (point) => 1 + (text.slice(0, offset + point).match(/\n/g)?.length ?? 0);
  let issue = null;
  const topics = [];
  const topicLabel = (node) => labelText(inlineLabel(node, content));
  function addTopic(label, node, parent) {
    const line = lineAt(node?.from ?? 0);
    if (label.length > 160) issue ??= { code: 'longLabel', line };
    if (topics.length >= topicLimit) { issue ??= { code: 'capacity', line }; return null; }
    const topic = { id: topics.length + 1, label, line, notes: [], children: [] };
    topics.push(topic);
    parent?.children.push(topic);
    return topic;
  }
  const listLabel = (item) => item.getChild('Task') ?? item.getChild('Paragraph');
  const firstListLabel = rootListItem && listLabel(rootListItem);
  const leading = rootHeading ? topicLabel(rootHeading) : firstListLabel ? topicLabel(firstListLabel) : '';
  if (!headings.length && !topItems.length) return { issue: { code: 'outlineEmpty' } };
  const root = addTopic(leading || title || labelText(fallback || '') || 'Mind map', rootHeading ?? rootListItem, null);
  if (!root) return { issue };

  function addNote(topic, node) {
    if (isBreak(node)) return;
    const raw = content.slice(node.from, node.to).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
    if (!raw) return;
    topic.notes.push(raw);
    if (topic.notes.join('\n\n').length > maxDiagramNote) issue ??= { code: 'longNote', line: lineAt(node.from) };
  }

  function addList(list, parent) {
    for (const entry of list.getChildren('ListItem')) {
      const labelNode = listLabel(entry);
      const label = labelNode ? topicLabel(labelNode) : '';
      const own = rootListItem && rootListItem.from === entry.from ? root : label && addTopic(label, entry, parent);
      const topic = own || parent;
      for (const block of children(entry)) {
        if (issue) break;
        if (isList(block)) addList(block, topic);
        else if (block.name !== 'ListMark' && block.from !== labelNode?.from) addNote(topic, block);
      }
      if (issue) break;
    }
  }

  const section = [{ level: 0, topic: root }];
  for (const node of blocks) {
    if (issue) break;
    const level = headingLevel(node);
    if (level) {
      if (node === rootHeading) continue;
      while (section.at(-1).level >= level) section.pop();
      const label = topicLabel(node);
      if (!label) continue;
      const topic = addTopic(label, node, section.at(-1).topic);
      if (topic) section.push({ level, topic });
    } else if (isList(node)) addList(node, section.at(-1).topic);
    else addNote(section.at(-1).topic, node);
  }
  return issue ? { issue } : { root, topics };
}

