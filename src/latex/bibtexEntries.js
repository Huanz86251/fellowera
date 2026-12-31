// Scan the original text so CRLF pairs and multiline field values keep
// their exact offsets when a library is edited in place.
function endOfLine(source, offset) {
  const newline = /[\r\n]/gu;
  newline.lastIndex = offset;
  return newline.exec(source)?.index ?? source.length;
}

function invalidEntry(source, offset, reason) {
  throw new SyntaxError('BibTeX line ' + source.slice(0, offset).split(/\r\n?|\n/u).length + ': ' + reason);
}

function entryBody(source, start, open, directive, offset, includeFields) {
  const close = { '{': '}', '(': ')', '"': '"' }[open];
  const commas = [];
  let braces = 0;
  let quoted = false;
  for (let end = start; end < source.length; ++end) {
    const char = source[end];
    if (char === '\\') { ++end; continue; }
    if (char === '{') { ++braces; continue; }
    if (char === '}' && braces) { --braces; continue; }
    if (braces) continue;
    if (char === '"' && !directive) quoted = !quoted;
    if (quoted) continue;
    if (char === close) return { end, commas };
    if (char === '}' && !directive) invalidEntry(source, end, 'Unmatched closing brace.');
    if (char === '%' && !directive) end = endOfLine(source, end);
    if (char === ',' && (includeFields || !commas.length)) commas.push(end);
  }
  invalidEntry(source, offset, 'The entry has no closing delimiter.');
}

const withoutLeadingComments = /^(?:\s|%[^\r\n]*)*/;
const keyHeader = /^([^\s,{}()"=\\]+)(?:\s|%[^\r\n]*)*$/;

// Keep source ranges so reviewing an import can copy native field expressions verbatim.
export function bibtexBlocks(source, includeFields = true) {
  const records = [];
  const candidate = /%[^\r\n]*|@\s*([A-Za-z][\w+-]*)\b\s*([({])?/g;
  for (let match; (match = candidate.exec(source));) {
    const [, entryType, open] = match;
    if (!entryType) continue;
    const type = entryType.toLowerCase();
    if (!open) {
      if (type === 'comment') candidate.lastIndex = endOfLine(source, match.index);
      else {
        let start = match.index;
        while (start && /[^\S\r\n]/u.test(source[start - 1])) start--;
        if (!start || /[\r\n]/u.test(source[start - 1])) invalidEntry(source, match.index, 'Expected { or ( after @' + entryType + '.');
      }
      continue;
    }
    const start = candidate.lastIndex;
    const { end, commas } = entryBody(source, start, open, type === 'comment', match.index, includeFields);
    candidate.lastIndex = end + 1;
    const record = { type, from: match.index, to: end + 1 };
    if (['comment', 'string', 'preamble'].includes(type)) {
      records.push(record);
      continue;
    }
    const header = source.slice(start, commas[0] ?? end);
    const leading = withoutLeadingComments.exec(header)[0].length;
    const key = keyHeader.exec(header.slice(leading))?.[1];
    if (!key || !commas.length) invalidEntry(source, match.index, 'Expected a citation key followed by a comma.');
    const keyFrom = start + leading;
    if (!includeFields) {
      records.push({ ...record, key, keyFrom });
      continue;
    }
    const fields = [];
    for (const [index, comma] of commas.entries()) {
      const range = source.slice(comma + 1, commas[index + 1] ?? end);
      const from = comma + 1 + withoutLeadingComments.exec(range)[0].length;
      const field = source.slice(from, commas[index + 1] ?? end).trimEnd();
      if (!field) continue;
      const parts = /^([A-Za-z_][\w:+-]*)\s*=\s*(\S[\s\S]*)$/.exec(field);
      if (!parts) invalidEntry(source, comma + 1, 'Expected a field name and value.');
      fields.push({ name: parts[1].toLowerCase(), value: parts[2], from, valueFrom: from + field.length - parts[2].length });
    }
    records.push({ ...record, key, keyFrom, fields });
  }
  return records;
}

// A standalone literal can move to another library without using its macro definitions.
export function bibtexFieldLiteral(field) {
  if (!field) return null;
  const { value } = field;
  let end;
  if (value[0] === '{' || value[0] === '"') {
    try { end = entryBody(value, 1, value[0], true, 0, false).end + 1; }
    catch { return null; }
  } else end = /^\d+/.exec(value)?.[0].length;
  if (!end || withoutLeadingComments.exec(value.slice(end))[0].length !== value.length - end) return null;
  const expression = value.slice(0, end);
  return { expression, contents: value[0] === '{' || value[0] === '"' ? expression.slice(1, -1) : expression };
}

function fieldAtomEnd(value, start) {
  const opener = value[start];
  if (opener === '{' || opener === '"') return entryBody(value, start + 1, opener, true, start, false).end + 1;
  const token = /^[^\s#%"'(),={}\\]+/u.exec(value.slice(start))?.[0];
  return token && (!/^\d/u.test(token) || /^\d+$/u.test(token)) ? start + token.length : -1;
}

// Validate a complete value while retaining literal blocks, macros and # concatenations.
export function validBibtexFieldExpression({ value }) {
  let offset = 0;
  try {
    do {
      offset += withoutLeadingComments.exec(value.slice(offset))[0].length;
      offset = fieldAtomEnd(value, offset);
      if (offset === -1) return false;
      offset += withoutLeadingComments.exec(value.slice(offset))[0].length;
      if (offset === value.length) return true;
    } while (value[offset++] === '#');
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return false;
}

export function bibliographyKeys(source) {
  try {
    return bibtexBlocks(source, false).filter(({ key, type }) => key && type !== 'xdata');
  } catch {
    // An unfinished library can still offer keys while a user repairs its syntax.
    const headers = /@(?!comment\b|string\b|preamble\b|xdata\b)\w+\s*[{(]\s*([^\s,{}]+)\s*,/gi;
    return Array.from(source.matchAll(headers), (match) => ({ key: match[1], from: match.index }));
  }
}

function bibtexKeyLocations({ value, valueFrom }) {
  const match = /^(?:\{([^{}]*)\}|"([^"]*)")\s*(?:%[^\r\n]*)?$/.exec(value);
  if (!match) return null;
  const result = [];
  for (const { 0: part, index } of (match[1] ?? match[2]).matchAll(/[^,]+/g)) {
    const key = part.trim();
    if (key) result.push({ key, from: valueFrom + 1 + index + part.indexOf(key) });
  }
  return result;
}

export function bibtexKeyList(field) {
  return bibtexKeyLocations(field)?.map(({ key }) => key) ?? null;
}

export function* bibliographyKeyBindings(source) {
  let records;
  try { records = bibtexBlocks(source); }
  catch { records = bibliographyKeys(source); }
  for (const { key, keyFrom, from: entryFrom, type, fields } of records) {
    if (!key) continue;
    yield { key, from: keyFrom, entryFrom, citable: type !== 'xdata' };
    for (const field of fields || []) {
      if (field.name !== 'ids') continue;
      for (const alias of bibtexKeyLocations(field) || []) yield { ...alias, alias: true };
    }
  }
}
