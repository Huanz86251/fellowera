import { isSavedPdfEvidencePath, isSavedPdfExcerptQuote, maxSavedPdfEvidencePage } from '../src/latex/savedPdfEvidence.js';
import { cloudSavedExcerptEvidenceSchema, prepareCloudSavedExcerptEvidence, savedExcerptSelection } from './latex-cloud-saved-excerpt-evidence.mjs';

const table = 'latex_cloud_pdf_excerpt_evidence';
const maxProjectionBytes = 4096;

export const cloudPdfExcerptEvidenceSchema = cloudSavedExcerptEvidenceSchema(table, maxProjectionBytes);

function pdfDetails(input) {
  const { page, quote } = input;
  if (!Number.isSafeInteger(page) || page < 1 || page > maxSavedPdfEvidencePage || !isSavedPdfExcerptQuote(quote)) {
    throw Object.assign(new Error('pdf-excerpt-input'), { code: 'pdf-excerpt-input' });
  }
  return { page, quote };
}

export function prepareCloudPdfExcerptEvidence(db, dependencies) {
  const { list, preview, share, revokeEvidence, readForOwner, listForMcp, readForMcp } = prepareCloudSavedExcerptEvidence(db, dependencies, {
    table, sourceKind: 'pdf', maxProjectionBytes, projectedField: 'quote',
    selection: (input, confirm = false) => savedExcerptSelection(input, confirm, isSavedPdfEvidencePath, pdfDetails),
    async projectExcerpt(bytes, { page, quote }) {
      const { projectSavedPdfExcerpt } = await import('./latex-saved-pdf-excerpt.mjs');
      return projectSavedPdfExcerpt(bytes, { page, quote });
    },
    receiptFields: ({ page, source }) => ({ kind: 'pdf_excerpt', page, source }),
  });
  return {
    listCloudPdfExcerptEvidence: list,
    previewCloudPdfExcerptEvidence: preview,
    shareCloudPdfExcerptEvidence: share,
    readCloudPdfExcerptEvidence: readForOwner,
    revokeCloudPdfExcerptEvidence: revokeEvidence,
    listMcpPdfExcerptEvidence: listForMcp,
    readMcpPdfExcerptEvidence: readForMcp,
  };
}
