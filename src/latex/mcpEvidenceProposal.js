import { calculationIssue, publicationWorksheetSource } from '../evidence/evidence-archive.js';
import { exactCloudEvidenceShape, maxCloudTaskEvidenceBytes, workbookEvidenceInRange } from './cloudTaskEvidence.js';
import { address, readRange } from '../spreadsheet/cells.js';
import { projectPath } from './projectPaths.js';

export const mcpEvidenceProposalKinds = Object.freeze(['note', 'link', 'local_file', 'calculation']);
export const mcpEvidenceProposalId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const sha256 = /^[a-f0-9]{64}$/u;
const operationId = /^[A-Za-z0-9_-]{1,128}$/u;
const unprintable = /[\p{Bidi_Control}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
const originTypes = ['web_chat', 'local_agent', 'cloud_agent'];
const encoder = new TextEncoder();

export function canSubmitMcpEvidence(scope) {
  if (!scope || (scope.allProjects !== true && !Array.isArray(scope.projectIds))) return false;
  return Array.isArray(scope.permissions)
    ? scope.permissions.includes('review') && scope.permissions.includes('propose-evidence')
    : scope.allowEvidenceProposals === true;
}

function invalid(field = 'data', hint = 'Check the required fields and omit unsupported fields.') {
  throw Object.assign(new TypeError('Invalid MCP evidence proposal.'), { code: 'cloud-evidence-input', field, hint });
}

function shape(value, required, optional = []) {
  return value && typeof value === 'object' && !Array.isArray(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function text(value, max, oneLine = false, field = 'data') {
  if (typeof value !== 'string' || value.length > max || !value.isWellFormed() || !value.trim() || unprintable.test(value) ||
      (oneLine && /[\r\n\t]/u.test(value))) invalid(field,
        'Use nonempty ' + (oneLine ? 'single-line ' : '') + 'text up to ' + max + ' characters.');
  return value.trim();
}

function relativeFile(value, field = 'data.path') {
  const hint = 'Use a relative file path without a drive or parent directory.';
  const path = text(value, 240, true, field);
  if (path !== value || /%[a-f0-9]{2}/iu.test(path) || /\p{Cf}/u.test(path) || path.startsWith('~')) invalid(field, hint);
  try { return projectPath(path); }
  catch { invalid(field, hint); }
}

function accessedDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) invalid('data.accessed', 'Use a calendar date in YYYY-MM-DD format.');
  const date = Date.parse(value);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== value) invalid('data.accessed', 'Use a calendar date in YYYY-MM-DD format.');
  return value;
}

function modifiedDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value)) invalid('data.modified', 'Use an ISO 8601 UTC timestamp ending in Z.');
  const date = Date.parse(value);
  if (!Number.isFinite(date)) invalid('data.modified', 'Use an ISO 8601 UTC timestamp ending in Z.');
  const result = new Date(date).toISOString();
  if (result.slice(0, 19) !== value.slice(0, 19)) invalid('data.modified', 'Use an ISO 8601 UTC timestamp ending in Z.');
  return result;
}

function link(data) {
  if (!shape(data, ['url'], ['title', 'quote', 'accessed'])) invalid();
  const value = text(data.url, 2048, true, 'data.url');
  const url = /^https?:\/\//iu.test(value) && URL.parse(value);
  if (!url?.hostname || url.username || url.password || url.href.length > 2048) invalid('data.url', 'Use an HTTP or HTTPS URL without credentials.');
  return { url: url.href, ...(data.title !== undefined && { title: text(data.title, 80, true, 'data.title') }),
    ...(data.quote !== undefined && { quote: text(data.quote, 300, false, 'data.quote') }),
    ...(data.accessed !== undefined && { accessed: accessedDate(data.accessed) }) };
}

// A locator describes the original file. Never open it or include its contents in this grant.
function localFileLocation(location) {
  const positive = value => Number.isSafeInteger(value) && value > 0;
  if (shape(location, ['page']) && positive(location.page)) return { page: location.page };
  if (shape(location, ['fromLine'], ['toLine'])) {
    const { fromLine, toLine = fromLine } = location;
    if (!positive(fromLine) || !positive(toLine) || toLine < fromLine) invalid('data.location', 'Use a page, line interval or A1 range with an optional sheet.');
    return { fromLine, toLine };
  }
  if (!shape(location, ['range'], ['sheet'])) invalid('data.location', 'Use a page, line interval or A1 range with an optional sheet.');
  const input = text(location.range, 40, true, 'data.location.range');
  let area;
  try { area = readRange(input); }
  catch { invalid('data.location', 'Use a page, line interval or A1 range with an optional sheet.'); }
  const start = address(area.top, area.left);
  const end = address(area.bottom, area.right);
  const region = { range: start === end ? start : start + ':' + end };
  if (location.sheet !== undefined) {
    const sheet = text(location.sheet, 128, true, 'data.location.sheet');
    if (/[\\/:]/u.test(sheet) || sheet !== location.sheet) invalid('data.location', 'Use a page, line interval or A1 range with an optional sheet.');
    region.sheet = sheet;
  }
  return region;
}

function localFile(data) {
  if (!shape(data, ['path', 'bytes', 'sha256'], ['name', 'modified', 'location'])) invalid();
  if (!Number.isSafeInteger(data.bytes) || data.bytes < 0) invalid('data.bytes', 'Use a nonnegative byte count.');
  if (typeof data.sha256 !== 'string' || data.sha256.length !== 64 || !sha256.test(data.sha256)) {
    invalid('data.sha256', 'Use the 64 lowercase hexadecimal digits of the file digest.');
  }
  const path = relativeFile(data.path);
  const name = path.split('/').at(-1);
  if (data.name !== undefined && text(data.name, 240, true, 'data.name') !== name) invalid('data.name', 'Match the filename at the end of data.path.');
  return { path, name, bytes: data.bytes, sha256: data.sha256,
    ...(data.modified !== undefined && { modified: modifiedDate(data.modified) }),
    ...(data.location !== undefined && { location: localFileLocation(data.location) }) };
}

function calculation(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid();
  const issue = calculationIssue(data);
  if (issue) {
    const hint = issue === 'key' ? 'Use an array of up to four labels, for example ["difference"].'
      : issue.startsWith('result') ? 'Supply display, exact and unit as strings and fraction as two integer strings.'
      : issue.endsWith('.location') ? 'Use name, sheet, range and revision (sha256: plus 64 lowercase hex digits), or omit location.'
      : issue.startsWith('inputs') ? 'Use up to 32 objects with id, value, exact and unit strings. Use "" for no unit.'
      : issue.startsWith('steps') ? 'Use up to 24 objects with id, op, args (input or step IDs), exact and unit.'
      : 'Use a nonempty calculation name up to 500 characters.';
    invalid('data.' + issue, hint);
  }
  if (!shape(data, ['name', 'key', 'result', 'inputs', 'steps'], ['formula'])) invalid();
  const { formula, ...fields } = data;
  const source = { kind: 'calculation', ...fields };
  const projected = publicationWorksheetSource(source);
  if (!projected) invalid();
  for (const [index, input] of projected.inputs.entries()) {
    const field = 'data.inputs[' + index + ']';
    if (input.location) {
      relativeFile(input.location.name, field + '.location.name');
      try { readRange(input.location.range); }
      catch { invalid(field + '.location.range', 'Use a valid A1 cell or range.'); }
    }
    if (!exactCloudEvidenceShape(data.inputs[index], input)) invalid(field);
  }
  if (!exactCloudEvidenceShape(data.result, projected.result)) invalid('data.result');
  for (const [index, step] of projected.steps.entries()) {
    if (!exactCloudEvidenceShape(data.steps[index], step)) invalid('data.steps[' + index + ']');
  }
  if (!exactCloudEvidenceShape(source, projected) || !workbookEvidenceInRange(projected)) invalid();
  const { kind, ...result } = projected;
  return { ...result, ...(formula !== undefined && { formula: text(formula, 500, false, 'data.formula') }) };
}

export function normalizeMcpEvidenceData(kind, data) {
  switch (kind) {
    case 'note':
      if (!shape(data, ['text'])) invalid();
      return { text: text(data.text, 2000, false, 'data.text') };
    case 'link': return link(data);
    case 'local_file': return localFile(data);
    case 'calculation': return calculation(data);
    default: invalid();
  }
}

export function normalizeMcpEvidenceProposal(input) {
  if (!shape(input, ['taskId', 'threadId', 'expectedRevision', 'operationId', 'title', 'why', 'kind', 'data'], ['origin'])) invalid();
  const { taskId, threadId, expectedRevision, operationId: operation, kind, origin } = input;
  if (![taskId, threadId, expectedRevision].every(value => Number.isSafeInteger(value) && value > 0) ||
      typeof operation !== 'string' || operation.trim() !== operation || !operationId.test(operation) ||
      (origin !== undefined && !originTypes.includes(origin))) invalid();
  const data = normalizeMcpEvidenceData(kind, input.data);
  if (kind === 'calculation' && /^-?0+$/u.test(data.result.fraction[1])) {
    invalid('data.result.fraction[1]', 'Use a nonzero denominator.');
  }
  const projected = { taskId, threadId, expectedRevision, operationId: operation,
    title: text(input.title, 80, true, 'title'), why: text(input.why, 300, false, 'why'), kind, data, ...(origin && { origin }) };
  if (encoder.encode(JSON.stringify(projected)).byteLength > maxCloudTaskEvidenceBytes) {
    throw Object.assign(new RangeError('Oversized MCP evidence proposal.'), { code: 'cloud-evidence-size' });
  }
  return projected;
}
