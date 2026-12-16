import { PDFName } from 'pdf-lib';
import { prunePdfObjects } from '../pdf-object-graph.js';
import { removeAlternateXfa, removePdfAttachments } from '../privacy-structure.js';
import { stripPdfProperties, verifyPdfPrivacyCopy } from '../privacy.js';
import { loadRewritablePdf, saveRewritablePdf } from '../rewritable-pdf.js';
import { reconnectRedactedTableTags } from './page-table-redaction.js';
import { stripRedactedTableData } from './table-data.js';

const name = PDFName.of;

export async function finishRedaction(bytes, { changedPages, changedRegions, removeProperties, removeAttachments }) {
  const { status, pdf } = await loadRewritablePdf(bytes);
  if (status !== 'ready') return { status };
  const selected = new Set();
  if (removeProperties) {
    stripPdfProperties(pdf);
    selected.add('properties');
  }
  if (removeAttachments) {
    removePdfAttachments(pdf);
    selected.add('attachments');
  }
  // XFA can render from an independent copy of the form instead of the redacted page.
  const removedXfa = removeAlternateXfa(pdf);
  const pages = pdf.getPages();
  const obsolete = reconnectRedactedTableTags(pdf, changedPages.map((index) => pages[index]));
  for (const index of changedPages) {
    pages[index].node.delete(name('Thumb'));
    stripRedactedTableData(pages[index], changedRegions?.[index]);
  }
  prunePdfObjects(pdf.context);
  if (obsolete.some((ref) => pdf.context.lookup(ref))) throw new Error('A previous table drawing is still referenced. No redacted copy was saved.');
  const output = await saveRewritablePdf(pdf);
  const { properties, attachments } = await verifyPdfPrivacyCopy(output, pages.length, selected);
  return { status, removedXfa, bytes: output, privacy: { properties: properties.count, attachments: attachments.count } };
}
