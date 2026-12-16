import { publicationWorksheetSource } from '../evidence/evidence-archive.js';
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

function invalid() {
  throw Object.assign(new TypeError('Invalid MCP evidence proposal.'), { code: 'cloud-evidence-input' });
}

function shape(value, required, optional = []) {
  return value && typeof value === 'object' && !Array.isArray(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function text(value, max, oneLine = false) {
  if (typeof value !== 'string' || value.length > max || !value.isWellFormed() || !value.trim() || unprintable.test(value) ||
      (oneLine && /[\r\n\t]/u.test(value))) invalid();
  return value.trim();
}

function relativeFile(value) {
  const path = text(value, 240, true);
  if (path !== value || /%[a-f0-9]{2}/iu.test(path) || /\p{Cf}/u.test(path) || path.startsWith('~')) invalid();
  try { return projectPath(path); }
  catch { invalid(); }
}

function accessedDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) invalid();
  const date = Date.parse(value);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== value) invalid();
  return value;
}

function modifiedDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value)) invalid();
  const date = Date.parse(value);
  if (!Number.isFinite(date)) invalid();
  const result = new Date(date).toISOString();
  if (result.slice(0, 19) !== value.slice(0, 19)) invalid();
  return result;
}

function link(data) {
  if (!shape(data, ['url'], ['title', 'quote', 'accessed'])) invalid();
  const value = text(data.url, 2048, true);
  const url = /^https?:\/\//iu.test(value) && URL.parse(value);
  if (!url?.hostname || url.username || url.password || url.href.length > 2048) invalid();
  return { url: url.href, ...(data.title !== undefined && { title: text(data.title, 80, true) }),
    ...(data.quote !== undefined && { quote: text(data.quote, 300) }),
    ...(data.accessed !== undefined && { accessed: accessedDate(data.accessed) }) };
}

// A locator describes the original file. Never open it or include its contents in this grant.
function localFileLocation(location) {
  const positive = value => Number.isSafeInteger(value) && value > 0;
  if (shape(location, ['page']) && positive(location.page)) return { page: location.page };
  if (shape(location, ['fromLine'], ['toLine'])) {
    const { fromLine, toLine = fromLine } = location;
    if (!positive(fromLine) || !positive(toLine) || toLine < fromLine) invalid();
    return { fromLine, toLine };
  }
  if (!shape(location, ['range'], ['sheet'])) invalid();
  const input = text(location.range, 40, true);
  let area;
  try { area = readRange(input); }
  catch { invalid(); }
  const start = address(area.top, area.left);
  const end = address(area.bottom, area.right);
  const region = { range: start === end ? start : start + ':' + end };
  if (location.sheet !== undefined) {
    const sheet = text(location.sheet, 128, true);
    if (/[\\/:]/u.test(sheet) || sheet !== location.sheet) invalid();
    region.sheet = sheet;
  }
  return region;
}

function localFile(data) {
  if (!shape(data, ['path', 'bytes', 'sha256'], ['name', 'modified', 'location']) ||
      !Number.isSafeInteger(data.bytes) || data.bytes < 0 || typeof data.sha256 !== 'string' || data.sha256.length !== 64 ||
      !sha256.test(data.sha256)) invalid();
  const path = relativeFile(data.path);
  const name = path.split('/').at(-1);
  if (data.name !== undefined && text(data.name, 240, true) !== name) invalid();
  return { path, name, bytes: data.bytes, sha256: data.sha256,
    ...(data.modified !== undefined && { modified: modifiedDate(data.modified) }),
    ...(data.location !== undefined && { location: localFileLocation(data.location) }) };
}

function calculation(data) {
  if (!shape(data, ['name', 'key', 'result', 'inputs', 'steps'], ['formula'])) invalid();
  const { formula, ...fields } = data;
  const source = { kind: 'calculation', ...fields };
  const projected = publicationWorksheetSource(source);
  if (!projected || !exactCloudEvidenceShape(source, projected) || !workbookEvidenceInRange(projected)) invalid();
  for (const { location } of projected.inputs) if (location) relativeFile(location.name);
  const { kind, ...result } = projected;
  return { ...result, ...(formula !== undefined && { formula: text(formula, 500) }) };
}

export function normalizeMcpEvidenceData(kind, data) {
  switch (kind) {
    case 'note':
      if (!shape(data, ['text'])) invalid();
      return { text: text(data.text, 2000) };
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
  const projected = { taskId, threadId, expectedRevision, operationId: operation,
    title: text(input.title, 80, true), why: text(input.why, 300), kind, data, ...(origin && { origin }) };
  if (encoder.encode(JSON.stringify(projected)).byteLength > maxCloudTaskEvidenceBytes) {
    throw Object.assign(new RangeError('Oversized MCP evidence proposal.'), { code: 'cloud-evidence-size' });
  }
  return projected;
}
