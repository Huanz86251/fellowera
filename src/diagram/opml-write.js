import { mindMapTopology } from './mind-map.js';
import { xmlAttribute, xmlText } from './xml.js';

function outlineAttribute(value) {
  // Protect tag openers and entities from a second HTML decode. Comparisons need only
  // XML escaping, or Markdown readers can display the extra entity names literally.
  const literal = /<[a-z/!?]|&(?:#[0-9]+|#x[\da-f]+|[a-z][a-z\d]*);/i.test(value);
  return xmlAttribute(literal ? '<span>' + xmlText(value) + '</span>' : value);
}

export function opmlDocument(objects, title, signal) {
  const { topics, parents, children } = mindMapTopology(objects);
  if (!topics.size) throw new Error('The current page needs an outline topic.');
  const roots = [...topics.values()].filter(({ id }) => !parents.has(id));
  const expanded = [];
  let row = 0;
  function append(topic, depth, visible) {
    signal.throwIfAborted();
    const attached = children.get(topic.id) ?? [];
    const indentation = '  '.repeat(depth);
    const caption = ' text="' + outlineAttribute(topic.label) + '"';
    const completed = topic.completed === false ? ' _status="unchecked"' : topic.completed ? ' _complete="true"' : '';
    const note = topic.note ? ' _note="' + outlineAttribute(topic.note) + '"' : '';
    const prefix = indentation + '<outline' + caption + completed + note;
    if (visible) {
      row++;
      if (!topic.folded && attached.length) expanded.push(row);
    }
    if (!attached.length) return prefix + '/>';
    const body = attached.map(({ to }) => append(topics.get(to.port.id), depth + 1, visible && !topic.folded));
    return prefix + '>\n' + body.join('\n') + '\n' + indentation + '</outline>';
  }
  const body = roots.map((topic) => append(topic, 2, true)).join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0">\n' +
    '  <head>\n    <title>' + xmlText(title) + '</title>\n    <expansionState>' + expanded.join(',') + '</expansionState>\n  </head>\n' +
    '  <body>\n' + body + '\n  </body>\n</opml>\n';
}
