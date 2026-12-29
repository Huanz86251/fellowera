import { SaxesParser } from 'saxes';
import { StructuredIssue } from '../data/diagnostics.js';
import { limits } from '../data/json.js';

// Format the spaces between markup, never the markup itself. Serializing isolated
// DOM nodes can change inherited namespaces, character references and XHTML end tags.
export function xmlPreview(source) {
  const parser = new SaxesParser({ xmlns: true });
  const gaps = [];
  const stack = [];
  let cursor = 0;

  function boundary(depth, end) {
    const parent = stack.at(-1);
    if (cursor && !parent?.preserve) {
      const start = source.indexOf('<', cursor);
      // An explicit character reference, even &#32;, is part of the value.
      if (/^[\x20\t\r\n]*$/u.test(source.slice(cursor, start))) gaps.push({ from: cursor, to: start, depth });
      else if (parent) parent.preserve = true;
    }
    cursor = end;
  }

  parser.on('doctype', () => {
    throw new StructuredIssue('xml-doctype', 'XML with a document type declaration stays available as JSON text.');
  });
  parser.on('xmldecl', () => { cursor = parser.position; });
  // Saxes emits the comment event after the second dash, before the final >.
  parser.on('comment', () => boundary(stack.length, parser.position + 1));
  parser.on('processinginstruction', () => boundary(stack.length, parser.position));
  parser.on('cdata', () => { stack.at(-1).preserve = true; });
  parser.on('opentag', tag => {
    const parent = stack.at(-1);
    if (parent) parent.hasElements = true;
    boundary(stack.length, parser.position);
    if (!tag.isSelfClosing) {
      stack.push({ mark: gaps.length, hasElements: false,
        preserve: parent?.preserve || stack.length >= 50 || tag.attributes['xml:space']?.value === 'preserve' });
    }
  });
  parser.on('closetag', tag => {
    if (tag.isSelfClosing) return;
    boundary(stack.length - 1, parser.position);
    const branch = stack.pop();
    // Mixed text can follow nested elements. Discard their tentative indentation too.
    if (branch.preserve || !branch.hasElements) gaps.length = branch.mark;
  });
  parser.on('error', () => {
    throw new StructuredIssue('xml-syntax', 'This string is not well-formed XML. Check its tags and attributes.');
  });
  parser.write(source).close();

  let size = source.length;
  for (const { from, to, depth } of gaps) size += 1 + 2 * depth - (to - from);
  if (size > limits.editChars) return source;
  const parts = [];
  let offset = 0;
  for (const { from, to, depth } of gaps) {
    parts.push(source.slice(offset, from), '\n', '  '.repeat(depth));
    offset = to;
  }
  return parts.join('') + source.slice(offset);
}
