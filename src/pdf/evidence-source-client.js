import { createFeatureLoader } from '../shared/feature-module.js';

export const loadPdfEvidence = createFeatureLoader('PdfEvidenceExcerpt',
  ['readPdfEvidence', 'PdfEvidenceExcerpt', 'openPdfEvidenceSource', 'findPdfQuote', 'relocateArchivedPdfQuote'],
  () => import('./PdfEvidenceExcerpt.jsx'));

export async function openAssistantPdfSource(file, signal, assetBase) {
  const { openPdfEvidenceSource, PdfEvidenceExcerpt } = await loadPdfEvidence(signal);
  return { reader: await openPdfEvidenceSource(file, { signal, assetBase }), view: PdfEvidenceExcerpt, assetBase };
}
