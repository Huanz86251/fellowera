import { publicationWorksheetSource, validEvidenceAssessment } from '../evidence/evidence-archive.js';
import { containsCell, coordinates, readRange } from '../spreadsheet/cells.js';
import { normalizeCloudTaskChartSource } from './cloudTaskChartEvidence.js';
import { projectPath, textByteLimit, textFile } from './project.js';
import { splitsSurrogatePair } from './sourceSyntax.js';

export const maxCloudTaskEvidenceBytes = 8192;
const encoder = new TextEncoder();
const digest = /^[a-f0-9]{64}$/u;
const text = (value, limit) => typeof value === 'string' && value.length <= limit && Boolean(value.trim());

export function exactCloudEvidenceShape(value, projected) {
  if (!projected || typeof projected !== 'object') return value === projected;
  if (!value || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(projected)) return false;
  const keys = Object.keys(projected);
  if (Array.isArray(projected) && (keys.length !== projected.length || value.length !== projected.length)) return false;
  return Object.keys(value).length === keys.length && keys.every((key) =>
    Object.hasOwn(value, key) && exactCloudEvidenceShape(value[key], projected[key]));
}

export function workbookEvidenceInRange(source) {
  if (source.kind === 'calculation') {
    return source.inputs.every(({ location, originalFormula }) => {
      if (!location) return originalFormula === undefined;
      const range = readRange(location.range);
      return originalFormula === undefined || range.top === range.bottom && range.left === range.right;
    });
  }
  const area = readRange(source.range);
  const seen = new Set();
  return source.sourceRows <= area.bottom - area.top + 1 && source.sourceColumns <= area.right - area.left + 1 &&
    source.rows.length <= source.sourceRows && source.rows.every((row) => row.length <= source.sourceColumns && row.every(({ cell }) => {
      const point = coordinates(cell);
      if (!point || !containsCell(area, point.row, point.col) || seen.has(cell)) return false;
      seen.add(cell);
      return true;
    }));
}

function projectEvidenceSource(source) {
  return source?.kind === 'chart' ? normalizeCloudTaskChartSource(source) : publicationWorksheetSource(source);
}

export function normalizeCloudTaskEvidenceAnchor(anchor) {
  const { path, from, to, fileDigest } = anchor ?? {};
  if (projectPath(path) !== path || !textFile(path) || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      from < 0 || from >= to || to > textByteLimit || typeof fileDigest !== 'string' || !digest.test(fileDigest)) {
    throw new TypeError('Invalid cloud task evidence anchor.');
  }
  return { path, from, to, fileDigest };
}

export function normalizeCloudTaskEvidence(input) {
  const { recordId, label, assessment, statement, anchor, source } = input ?? {};
  const projectedSource = projectEvidenceSource(source);
  if (!text(recordId, 100) || !text(label, 600) || !validEvidenceAssessment(assessment) ||
      (statement !== undefined && !text(statement, 4000)) || !projectedSource || !exactCloudEvidenceShape(source, projectedSource) ||
      (projectedSource.kind === 'chart' ? assessment !== 'calculated' : !workbookEvidenceInRange(projectedSource))) {
    throw new TypeError('Invalid cloud task evidence.');
  }

  const projected = { recordId, label, assessment, ...(statement !== undefined && { statement }),
    anchor: normalizeCloudTaskEvidenceAnchor(anchor), source: projectedSource };
  if (!exactCloudEvidenceShape(input, projected)) throw new TypeError('Invalid cloud task evidence.');
  const json = JSON.stringify(projected);
  if (encoder.encode(json).byteLength > maxCloudTaskEvidenceBytes) {
    throw Object.assign(new RangeError('Oversized cloud task evidence.'), { code: 'cloud-evidence-size' });
  }
  return JSON.parse(json);
}

// The browser supplies the resolved local anchor. The service checks it again against its saved source.
export function projectCloudTaskEvidence(note, anchor) {
  if (note?.historical || !note?.manuscript?.anchor || note.manuscript.anchor.path !== anchor?.path) {
    throw new TypeError('This evidence has no current manuscript anchor.');
  }
  const { assessment, statement, source } = note.evidence ?? {};
  return normalizeCloudTaskEvidence({ recordId: note.id, label: note.label, assessment, ...(statement && { statement }), anchor,
    source: publicationWorksheetSource(source) });
}

// fileDigest is computed from the authoritative saved file by the caller.
export function matchesCloudTaskEvidenceAnchor(anchor, source, fileDigest) {
  return Boolean(anchor) && typeof source === 'string' && anchor.fileDigest === fileDigest && anchor.to <= source.length &&
    !splitsSurrogatePair(source, anchor.from) && !splitsSurrogatePair(source, anchor.to);
}
