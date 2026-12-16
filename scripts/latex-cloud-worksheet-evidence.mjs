import { isSavedWorksheetEvidencePath, savedWorksheetProjectEditors } from '../src/latex/savedWorksheetEvidence.js';
import { cloudSavedExcerptEvidenceSchema, prepareCloudSavedExcerptEvidence, savedExcerptSelection } from './latex-cloud-saved-excerpt-evidence.mjs';
import { inspectSavedWorksheet, projectSavedWorksheet } from './latex-saved-worksheet.mjs';

const table = 'latex_cloud_worksheet_evidence';
const maxProjectionBytes = 16_384;

export const cloudWorksheetEvidenceSchema = cloudSavedExcerptEvidenceSchema(table, maxProjectionBytes);

function worksheetDetails(input, confirm) {
  const { sheetIndex, range, audience } = input;
  if (Object.hasOwn(input, 'audience') && audience !== savedWorksheetProjectEditors) {
    throw Object.assign(new Error('cloud-evidence-input'), { code: 'cloud-evidence-input' });
  }
  const consent = audience ? { audience } : {};
  if (!confirm && !Object.hasOwn(input, 'sheetIndex') && !Object.hasOwn(input, 'range')) return consent;
  if (!Number.isSafeInteger(sheetIndex) || sheetIndex < 0 || typeof range !== 'string' ||
      !/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/u.test(range)) {
    throw Object.assign(new Error('cloud-evidence-input'), { code: 'cloud-evidence-input' });
  }
  return { sheetIndex, range, ...consent };
}

export function prepareCloudWorksheetEvidence(db, dependencies) {
  const { list, preview, share, revokeEvidence, listForMcp, readForMcp, readForTeam } = prepareCloudSavedExcerptEvidence(db, dependencies, {
    table, sourceKind: 'xlsx', maxProjectionBytes, projectedField: 'cells', teamAudience: savedWorksheetProjectEditors,
    selection: (input, confirm = false) => savedExcerptSelection(input, confirm, isSavedWorksheetEvidencePath, worksheetDetails),
    projectExcerpt: (bytes, { sheetIndex, range }) => sheetIndex === undefined
      ? inspectSavedWorksheet(bytes) : projectSavedWorksheet(bytes, { sheetIndex, range }),
    receiptFields: ({ sheet, range, cells }) => ({ kind: 'worksheet_range', sheet, range, cellCount: cells.length }),
  });
  const tasksForFile = db.prepare(`SELECT DISTINCT task_id FROM ${table} JOIN latex_ai_tasks USING (project_id, task_id)
    WHERE project_id = ? AND payload IS NOT NULL AND canceled_at IS NULL
      AND json_extract(payload, '$.path') = ? AND json_extract(payload, '$.audience') = ? ORDER BY task_id`);
  return {
    listCloudWorksheetEvidence: list,
    previewCloudWorksheetEvidence: preview,
    shareCloudWorksheetEvidence: share,
    revokeCloudWorksheetEvidence: revokeEvidence,
    readTeamWorksheetEvidence: readForTeam,
    teamWorksheetTasksForFile(projectId, path) {
      return tasksForFile.all(projectId, path, savedWorksheetProjectEditors).map(({ task_id }) => task_id);
    },
    listMcpWorksheetEvidence: listForMcp,
    readMcpWorksheetEvidence: readForMcp,
  };
}
