import { PDFArray, PDFRawStream, decodePDFRawStream } from 'pdf-lib';

const delimiter = (value) => '()<>[]{}/%'.includes(value);
export const contentWhitespace = (value) => value === '\0' || /[\t\n\f\r ]/.test(value);

export function* contentTokens(text, offset = 0, comment) {
  while (offset < text.length) {
    const at = offset;
    const value = text[offset++];
    if (contentWhitespace(value)) continue;
    if (value === '%') {
      while (offset < text.length && !/[\r\n]/.test(text[offset])) offset++;
      comment?.(at, offset);
      continue;
    }
    if (value === '(') {
      let nested = 1;
      while (nested && offset < text.length) {
        const next = text[offset++];
        if (next === '\\') offset++;
        else if (next === '(') nested++;
        else if (next === ')') nested--;
      }
      if (nested) throw new Error('Unterminated PDF string.');
      yield { value: '', at, end: offset };
      continue;
    }
    if (value === '<' && text[offset] !== '<') {
      const end = text.indexOf('>', offset);
      if (end < 0) throw new Error('Unterminated PDF hexadecimal string.');
      offset = end + 1;
      yield { value: '', at, end: offset };
      continue;
    }
    if ((value === '<' || value === '>') && text[offset] === value) offset++;
    else if (value === '/' || !delimiter(value)) {
      while (offset < text.length && !contentWhitespace(text[offset]) && !delimiter(text[offset])) offset++;
    }
    yield { value: text.slice(at, offset), at, end: offset };
  }
}

export function isContentOperator(value) {
  return (/^[A-Za-z][A-Za-z0-9*]*$/.test(value) && !['true', 'false', 'null'].includes(value)) || value === "'" || value === '"';
}

function inlineImageEnd(content, from, ErrorType) {
  const operands = [];
  let data;
  for (const token of contentTokens(content, from)) {
    if (token.value === 'ID') { data = token.end; break; }
    if (operands.length === 256) break;
    operands.push(token.value);
  }
  if (data === undefined || !contentWhitespace(content[data])) throw new ErrorType('The PDF has an unreadable inline image.');
  data += content.slice(data, data + 2) === '\r\n' ? 2 : 1;
  const filterAt = operands.findIndex((entry) => entry === '/F' || entry === '/Filter');
  let end;
  if (filterAt >= 0) {
    const filter = operands[filterAt + (operands[filterAt + 1] === '[' ? 2 : 1)];
    if (['/AHx', '/ASCIIHexDecode', '/A85', '/ASCII85Decode'].includes(filter)) {
      const marker = filter === '/AHx' || filter === '/ASCIIHexDecode' ? '>' : '~>';
      const position = content.indexOf(marker, data);
      if (position >= 0) end = position + marker.length;
    }
  } else {
    const value = (...keys) => {
      const index = operands.findIndex((entry) => keys.includes(entry));
      return index < 0 ? undefined : operands[index + 1];
    };
    const mask = value('/IM', '/ImageMask') === 'true';
    const space = value('/CS', '/ColorSpace');
    const channels = mask || ['/G', '/DeviceGray', '/I', '/Indexed'].includes(space) ||
      operands.some((entry) => entry === '/I' || entry === '/Indexed') ? 1 : ['/RGB', '/DeviceRGB'].includes(space) ? 3 :
        ['/CMYK', '/DeviceCMYK'].includes(space) ? 4 : 0;
    const bits = mask ? 1 : Number(value('/BPC', '/BitsPerComponent'));
    const width = Number(value('/W', '/Width'));
    const height = Number(value('/H', '/Height'));
    if (channels && [1, 2, 4, 8, 16].includes(bits) && Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0) {
      end = data + Math.ceil(width * bits * channels / 8) * height;
    }
  }
  if (end !== undefined && contentWhitespace(content[end])) {
    const ending = contentTokens(content, end).next().value;
    if (ending?.value === 'EI') return ending.end;
  }
  throw new ErrorType('The boundary of a filtered or custom inline image could not be verified.');
}

export function* contentOperations(content, comments, ErrorType = Error) {
  const comment = comments && ((start, end) => comments.push([start, end, '']));
  let reader = contentTokens(content, 0, comment);
  let operands = [];
  const delimiters = [];
  for (let next = reader.next(); !next.done; next = reader.next()) {
    const { value, at, end } = next.value;
    if (!delimiters.length && isContentOperator(value)) {
      const start = operands[0]?.at ?? at;
      if (value === 'BI') {
        const finish = inlineImageEnd(content, end, ErrorType);
        yield { value, operands, start, end: finish };
        reader = contentTokens(content, finish, comment);
      } else yield { value, operands, start, end };
      operands = [];
      continue;
    }
    if (value === '[' || value === '<<') delimiters.push(value === '[' ? ']' : '>>');
    if ((value === ']' || value === '>>') && delimiters.pop() !== value) {
      throw new ErrorType('A PDF content operand is malformed.');
    }
    operands.push(next.value);
    if (operands.length > 250_000) throw new ErrorType('A PDF drawing command exceeds the local processing limit.');
  }
  if (operands.length || delimiters.length) throw new ErrorType('A PDF content stream ends with an incomplete drawing command.');
}

export function pageContentStreams(page) {
  const contents = page.node.Contents();
  if (!contents) return [];
  if (contents instanceof PDFRawStream) return [contents];
  if (!(contents instanceof PDFArray)) return null;
  const streams = contents.asArray().map((value) => page.node.context.lookup(value));
  return streams.every((stream) => stream instanceof PDFRawStream) ? streams : null;
}

export function contentText(streams, limit = 16 * 1024 * 1024, separator = '\n', onStream) {
  if (!streams) throw new Error('This PDF has an unreadable page content stream.');
  let size = 0;
  const parts = [];
  for (const [index, stream] of streams.entries()) {
    const bytes = decodePDFRawStream(stream).getBytes(limit - size + 1);
    size += bytes.length;
    if (size > limit) throw new Error('A decoded PDF content stream exceeds the local processing limit.');
    if (index) parts.push(separator);
    if (onStream) {
      const end = size + index * separator.length;
      onStream(index, end - bytes.length, end);
    }
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
    }
  }
  // Separate tokens by default. Resource inventories can scan the exact stream
  // sequence to catch a name that spans an array boundary.
  return parts.join('');
}

export function rewrittenContent(content, edits) {
  let last = 0;
  const parts = [];
  for (const [start, end, replacement] of edits) {
    parts.push(content.slice(last, start), '\n', replacement, '\n');
    last = end;
  }
  parts.push(content.slice(last));
  return Uint8Array.from(parts.join(''), (value) => value.charCodeAt(0));
}

export function writePageContentEdits(context, { content, edits, kept }) {
  const encode = (text, changes) => context.register(context.flateStream(rewrittenContent(text, changes)));
  if (!kept.length) return encode(content, edits);

  const refs = [];
  let last = 0, nextEdit = 0;
  const append = (end) => {
    if (last === end) return;
    const changes = [];
    while (edits[nextEdit]?.[1] <= end) {
      const [from, to, replacement] = edits[nextEdit++];
      changes.push([from - last, to - last, replacement]);
    }
    refs.push(encode(content.slice(last, end), changes));
  };
  for (const { ref, start, end } of kept) {
    append(start);
    refs.push(ref);
    last = end;
  }
  append(content.length);
  return context.obj(refs);
}
