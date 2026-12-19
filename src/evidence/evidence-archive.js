import { address, containsCell, coordinates, readRange } from '../spreadsheet/cells.js';

export const evidenceArchiveKey = 'StrataEvidenceReview';
export const evidenceArchiveBytes = 512 * 1024;
export const maxOriginalWorkbookFormulaBytes = 1024;
export const pdfSourceCrop = { bytes: 16 * 1024, width: 640, height: 360 };
const sourceCropBudget = 96 * 1024;
const archiveName = /^strata-evidence-v([12])-[a-f\d]{24}\.json$/u;
export const isEvidenceArchiveName = (name) => typeof name === 'string' && archiveName.test(name);
const revision = (value) => typeof value === 'string' && /^sha256:[a-f\d]{64}$/u.test(value);
const text = (value, limit) => typeof value === 'string' && value.length > 0 && value.length <= limit;
const validPage = (value) => Number.isSafeInteger(value) && value > 0;
const assessments = ['supports', 'unclear', 'conflicts', 'direct', 'calculated', 'inferred', 'carried', 'insufficient', 'read-failed'];
export const validEvidenceAssessment = (value) => assessments.includes(value);
const rectangle = (value) => Array.isArray(value) && value.length === 4 && value.every(Number.isFinite) &&
  value[2] > value[0] && value[3] > value[1];
const word = (value, limit) => typeof value === 'string' && value.length <= limit;
const workbookRange = (source) => text(source.name, 500) && revision(source.revision) &&
  text(source.sheet?.name ?? source.sheet, 255) && text(source.range, 28);
const encoder = new TextEncoder();

export function validOriginalWorkbookFormula(formula) {
  return text(formula, maxOriginalWorkbookFormulaBytes) && formula.isWellFormed() && Boolean(formula.trim()) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(formula) &&
    encoder.encode(formula).byteLength <= maxOriginalWorkbookFormulaBytes;
}

export function workbookFormulaCell(location, cell) {
  if (!location || !workbookRange(location)) return null;
  let range;
  try { range = readRange(location.range); } catch { return null; }
  if (cell === undefined) {
    return range.top === range.bottom && range.left === range.right ? address(range.top, range.left) : null;
  }
  const point = coordinates(cell);
  return point && containsCell(range, point.row, point.col) ? address(point.row, point.col) : null;
}

function validWorkbookEntry(entry, source) {
  if (typeof entry?.cell !== 'string' || !/^[A-Z]{1,3}[1-9]\d{0,6}$/u.test(entry.cell) || !word(entry.value, 230)) return false;
  const { cell, originalFormula, usedFormulaCache } = entry;
  if (originalFormula === undefined && usedFormulaCache === undefined) return true;
  return workbookFormulaCell(source, cell) === cell &&
    (originalFormula === undefined || validOriginalWorkbookFormula(originalFormula)) &&
    (usedFormulaCache === undefined || usedFormulaCache === true);
}

function validPosition(position) {
  const { bounds, rectangles, ref } = position;
  return rectangle(bounds) && Array.isArray(rectangles) && rectangles.length > 0 && rectangles.length <= 96 &&
    rectangles.every(rectangle) && (ref == null || validPage(ref.number) && Number.isSafeInteger(ref.generation) && ref.generation >= 0);
}

function validScanLocation({ ocr, ref, bounds, rectangles }) {
  if (ocr === undefined) return true;
  return ocr && typeof ocr.language === 'string' && /^[a-z_+]{1,40}$/u.test(ocr.language) &&
    typeof ocr.truncated === 'boolean' && Boolean(ref) && rectangles.length === 1 &&
    rectangles[0].every((point, index) => point === bounds[index]);
}

function cleanPosition({ bounds, rectangles, ref }) {
  return { bounds, rectangles, ...(ref && { ref: { number: ref.number, generation: ref.generation } }) };
}

function validLocation(location, pages) {
  return location && validPage(location.page) && location.page <= pages && text(location.quote, 4000) &&
    validPosition(location) && validScanLocation(location);
}

export function savedEvidenceWording(location) {
  return location?.ocr ? '' : location?.quote?.replace(/\s+/gu, ' ').trim() ?? '';
}

function cleanLocation(location) {
  const { page, quote, ocr } = location;
  return { page, quote, ...cleanPosition(location), ...(ocr && { ocr: { language: ocr.language, truncated: ocr.truncated } }) };
}

function validOrigin(origin) {
  return origin && text(origin.name, 500) && revision(origin.revision) && validPage(origin.pages) &&
    validLocation(origin.location, origin.pages);
}

function cleanOrigin({ name, revision, pages, location }) {
  return { name, revision, pages, location: cleanLocation(location) };
}

export function evidenceDocumentId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (item) => item.toString(16).padStart(2, '0')).join('');
}

function evidenceArchiveName(version) {
  return 'strata-evidence-v' + version + '-' + evidenceDocumentId().slice(0, 24) + '.json';
}

// The archive reader and MCP use the same limits. Only return schema field
// names and numeric indexes, never values supplied by the author.
export function calculationIssue(source) {
  if (!text(source.name, 500)) return 'name';
  if (!Array.isArray(source.key) || source.key.length > 4 || !source.key.every(key => word(key, 4000))) return 'key';
  const { result, inputs, steps } = source;
  if (!result || typeof result !== 'object') return 'result';
  if (!text(result.display, 4000)) return 'result.display';
  if (!text(result.exact, 4000)) return 'result.exact';
  if (!word(result.unit, 400)) return 'result.unit';
  if (!Array.isArray(result.fraction) || result.fraction.length !== 2 ||
      !result.fraction.every(number => typeof number === 'string' && /^-?\d{1,2000}$/u.test(number))) return 'result.fraction';
  if (!Array.isArray(inputs) || inputs.length > 32) return 'inputs';
  for (const [i, item] of inputs.entries()) {
    const field = 'inputs[' + i + '].';
    if (!text(item?.id, 48)) return field + 'id';
    if (item.location && !workbookRange(item.location)) return field + 'location';
    if (!word(item.value, 230)) return field + 'value';
    if (!text(item.exact, 4000)) return field + 'exact';
    if (!word(item.unit, 400)) return field + 'unit';
    if (item.measure != null && !text(item.measure, 48)) return field + 'measure';
    if (item.originalFormula !== undefined && (item.measure != null || !validOriginalWorkbookFormula(item.originalFormula) ||
        !workbookFormulaCell(item.location))) return field + 'originalFormula';
  }
  if (!Array.isArray(steps) || steps.length > 24) return 'steps';
  for (const [i, step] of steps.entries()) {
    const field = 'steps[' + i + '].';
    if (!text(step?.id, 48)) return field + 'id';
    if (!text(step.op, 20)) return field + 'op';
    if (!Array.isArray(step.args) || step.args.length > 16 || !step.args.every(arg => text(arg, 48))) return field + 'args';
    if (!text(step.exact, 4000)) return field + 'exact';
    if (!word(step.unit, 400)) return field + 'unit';
  }
  return null;
}

function validSource(source) {
  if (!source) return true;
  if (source.kind === 'pdf') return text(source.name, 500) && validPage(source.page) && revision(source.revision) && text(source.quote, 4000) &&
    (source.position == null || validPosition(source.position)) &&
    (source.selectedBy === undefined || source.selectedBy === 'reviewer' && Boolean(source.position));
  if (source.kind === 'workbook') return workbookRange(source) && validPage(source.sourceRows) && validPage(source.sourceColumns) &&
    Array.isArray(source.rows) && source.rows.length <= 2 && source.rows.every((row) => Array.isArray(row) && row.length <= 12 &&
      row.every((entry) => validWorkbookEntry(entry, source)));
  if (source.kind === 'web') return text(source.name, 500) && text(source.url, 2048) && /^https?:\/\//iu.test(source.url) &&
    text(source.quote, 4000) && text(source.accessedAt, 80) && (source.variant == null || word(source.variant, 200));
  if (source.kind === 'calculation') return !calculationIssue(source);
  return false;
}

function validSourceCrop(data) {
  if (typeof data !== 'string' || data.length < 32 || data.length % 4 ||
      data.length > Math.ceil(pdfSourceCrop.bytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) return false;
  const header = atob(data.slice(0, 32));
  if (header.slice(0, 16) !== '\x89PNG\r\n\x1a\n\0\0\0\rIHDR') return false;
  const footer = atob(data.slice(-20));
  if (footer.slice(-12) !== '\0\0\0\0IEND\xaeB\x60\x82') return false;
  const dimensions = new DataView(Uint8Array.from(header.slice(16), (byte) => byte.charCodeAt(0)).buffer);
  const width = dimensions.getUint32(0);
  const height = dimensions.getUint32(4);
  const encodedBytes = data.length / 4 * 3 - (data.endsWith('==') ? 2 : Number(data.endsWith('=')));
  return encodedBytes <= pdfSourceCrop.bytes && width > 0 && height > 0 &&
    width <= pdfSourceCrop.width && height <= pdfSourceCrop.height;
}

export function fitSourceCrops(descriptor) {
  const crops = [];
  const records = descriptor.records.map((record) => {
    const source = record.evidence.source;
    if (!source?.crop) return record;
    const { crop, ...excerpt } = source;
    crops.push({ crop, excerpt });
    return { ...record, evidence: { ...record.evidence, source: excerpt } };
  });
  if (!crops.length) return descriptor;
  const delivery = { ...descriptor, records };
  let remaining = Math.min(sourceCropBudget, evidenceArchiveBytes - new TextEncoder().encode(JSON.stringify(delivery)).length);
  for (const { crop, excerpt } of crops) {
    const bytes = crop.length + ',"crop":""'.length;
    if (bytes > remaining) continue;
    excerpt.crop = crop;
    remaining -= bytes;
  }
  return delivery;
}

function cleanWorkbookCell({ cell, value, originalFormula, usedFormulaCache }, source) {
  const scoped = (originalFormula !== undefined || usedFormulaCache === true) && workbookFormulaCell(source, cell) === cell;
  return { cell, value, ...(scoped && validOriginalWorkbookFormula(originalFormula) && { originalFormula }),
    ...(scoped && usedFormulaCache === true && { usedFormulaCache }) };
}

function cleanSource(source) {
  if (!source) return undefined;
  const { kind, name } = source;
  if (kind === 'pdf') return { kind, name, page: source.page, revision: source.revision, quote: source.quote,
    ...(source.selectedBy && { selectedBy: source.selectedBy }),
    ...(source.position && { position: cleanPosition(source.position) }),
    ...(source.position && validSourceCrop(source.crop) && { crop: source.crop }) };
  if (kind === 'workbook') return { kind, name, revision: source.revision, sheet: source.sheet?.name ?? source.sheet,
    range: source.range, sourceRows: source.sourceRows, sourceColumns: source.sourceColumns,
    rows: source.rows.map((row) => row.map((entry) => cleanWorkbookCell(entry, source))) };
  if (kind === 'web') return { kind, name, quote: source.quote, url: source.url, accessedAt: source.accessedAt, variant: source.variant };
  const { exact, display, unit, fraction } = source.result;
  return { kind, name, key: source.key, result: { exact, display, unit, fraction },
    inputs: source.inputs.map(({ id, value, exact, unit, location, usedFormulaCache, originalFormula, measure }) => {
      const cell = !measure && validOriginalWorkbookFormula(originalFormula) && workbookFormulaCell(location);
      return { id, value, exact, unit, ...(location && { location: { name: location.name, sheet: location.sheet?.name ?? location.sheet,
        range: cell || location.range, revision: location.revision } }), ...(usedFormulaCache === true && { usedFormulaCache }),
        ...(cell && { originalFormula }), ...(measure && { measure }) };
    }),
    steps: source.steps.map(({ id, op, args, exact, unit }) => ({ id, op, args, exact, unit })) };
}

export function publicationWorksheetSource(source) {
  return (source?.kind === 'workbook' || source?.kind === 'calculation') && validSource(source) ? cleanSource(source) : null;
}

function cleanAssessment({ author, recordedAt, assessment, client, statement, citation, source }) {
  return { author, recordedAt, assessment, ...(client && { client }), ...(statement && { statement }),
    ...(citation && { citation: { key: citation.key, page: citation.page } }), ...(source && { source: cleanSource(source) }) };
}

export function publicationEvidenceRecord({ id, label, text, target, evidence, origin, historical }) {
  return { id, label, text, location: cleanLocation(target), evidence: cleanAssessment(evidence),
    ...(origin && { origin: cleanOrigin(origin) }), ...(historical && { historical: true }) };
}

export function makeEvidenceArchive(file, target, notes, total) {
  const records = notes.map(publicationEvidenceRecord);
  const version = records.some(({ origin, historical }) => origin || historical) ? 2 : 1;
  const descriptor = { format: 'strata-evidence', version,
    base: { name: file.name, byteLength: file.size, revision: target.revision, pages: total }, records };
  return new File([JSON.stringify(fitSourceCrops(descriptor))], evidenceArchiveName(version), { type: 'application/json' });
}

export function decodeEvidenceArchive(bytes, totalBytes, name) {
  if (!bytes.byteLength || bytes.byteLength > evidenceArchiveBytes) throw new Error('This evidence archive exceeds 512 KiB.');
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const { base, records } = data ?? {};
  const version = data?.version;
  if (data?.format !== 'strata-evidence' || ![1, 2].includes(version) ||
      (name && Number(archiveName.exec(name)?.[1]) !== version) || !base || !text(base.name, 500) ||
      !Number.isSafeInteger(base.byteLength) || base.byteLength < 8 || base.byteLength >= totalBytes ||
      !revision(base.revision) || !validPage(base.pages) || !Array.isArray(records) || !records.length) {
    throw new Error('This PDF does not contain a supported FellowEra evidence archive.');
  }
  return { format: data.format, version, base: { name: base.name, byteLength: base.byteLength,
    revision: base.revision, pages: base.pages }, records: decodeEvidenceRecords(records, version, base.pages) };
}

export function decodeEvidenceRecords(records, version, pages) {
  if (!Array.isArray(records) || !records.length) throw new Error('The evidence archive has no records.');
  const ids = new Set();
  const checked = [];
  for (const record of records) {
    const { id, label, text: note, location, evidence, origin, historical } = record ?? {};
    if (!text(id, 100) || ids.has(id) || !text(label, 600) || !text(note, 16_000) ||
        (version === 1 && (origin !== undefined || historical !== undefined)) ||
        (origin !== undefined && !validOrigin(origin)) || (historical !== undefined && (historical !== true || !origin)) ||
        !validLocation(location, historical ? origin.pages : pages) ||
        !evidence || !['reviewer', 'assistant'].includes(evidence.author) || !text(evidence.recordedAt, 80) ||
        !validEvidenceAssessment(evidence.assessment) ||
        (evidence.client != null && !text(evidence.client, 64)) || (evidence.statement != null && !text(evidence.statement, 4000)) ||
        !validSource(evidence.source) ||
        (evidence.citation && (!text(evidence.citation.key, 256) || !validPage(evidence.citation.page) ||
          evidence.citation.page > (origin?.pages ?? pages)))) {
      throw new Error('A citation note has an invalid location or source record.');
    }
    ids.add(id);
    checked.push({ id, label, text: note, location: cleanLocation(location),
      ...(origin && { origin: cleanOrigin(origin) }), ...(historical && { historical: true }),
      evidence: cleanAssessment(evidence) });
  }
  return checked;
}

function inside([left, bottom, right, top], rectangles) {
  const x = (left + right) / 2;
  const y = (bottom + top) / 2;
  return rectangles.some(([x0, y0, x1, y1]) => x0 <= x && x <= x1 && y0 <= y && y <= y1);
}

function coveredByRegion([left, bottom, right, top], bounds) {
  return bounds && bounds[0] <= left && bounds[1] <= bottom && bounds[2] >= right && bounds[3] >= top;
}

export function evidencePageInCurrentRevision(archive, location) {
  return archive.originalIsCurrent === false ? archive.currentPages?.get(location.page) : location.page;
}

export function evidenceInSelection(archive, target) {
  if (!archive || !target?.rectangles?.length || (!target.quote && !target.region)) return [];
  const normalize = (value) => value.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const quote = normalize(target.quote ?? '');
  return archive.records.filter(({ location, historical }) => {
    if (historical) return false;
    if (evidencePageInCurrentRevision(archive, location) !== target.page ||
        location.ref && (location.ref.number !== target.ref?.number || location.ref.generation !== target.ref.generation)) return false;
    if (location.ocr) return archive.originalIsCurrent && target.region && coveredByRegion(location.bounds, target.bounds);
    return quote.includes(normalize(location.quote)) && location.rectangles.every((area) => inside(area, target.rectangles));
  });
}

export function isSingleEvidenceRevision(suffix) {
  const trailers = [...suffix.matchAll(/(?:^|[\r\n])startxref[\t \r\n]+\d+[\t \r\n]+%%EOF(?=[\r\n]|$)/gu)];
  const last = trailers[0];
  return trailers.length === 1 && !suffix.slice(last.index + last[0].length).trim();
}
