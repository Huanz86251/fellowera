import { PDFName } from 'pdf-lib';
import { prunePdfObjects } from '../pdf-object-graph.js';
import { removeAlternateXfa, removePdfAttachments } from '../privacy-structure.js';
import { stripPdfProperties, verifyPdfPrivacyCopy } from '../privacy.js';
import { loadRewritablePdf, saveRewritablePdf } from '../rewritable-pdf.js';
import { cleanMatchingText, residualText } from './redaction-audit.js';
import { reconnectRedactedTableTags } from './page-table-redaction.js';
import { stripRedactedTableData } from './table-data.js';

const name = PDFName.of;

export async function finishRedaction(bytes, { changedPages, changedRegions, removeProperties, removeAttachments, terms }) {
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
  const additionalPages = cleanMatchingText(pdf, terms);
  const pages = pdf.getPages();
  const obsolete = reconnectRedactedTableTags(pdf, changedPages.map((index) => pages[index]));
  for (const index of [...changedPages, ...additionalPages]) pages[index].node.delete(name('Thumb'));
  for (const index of changedPages) {
    stripRedactedTableData(pages[index], changedRegions?.[index]);
  }
  prunePdfObjects(pdf.context);
  if (obsolete.some((ref) => pdf.context.lookup(ref))) throw new Error('A previous table drawing is still referenced. No redacted copy was saved.');
  const output = await saveRewritablePdf(pdf);
  const rawPages = new Set();
  let remaining;
  const { properties, attachments } = await verifyPdfPrivacyCopy(output, pages.length, selected, (copy) => {
    remaining = residualText(copy, terms, rawPages);
  });
  if (remaining.length) return { status: 'remaining', locations: remaining };
  return { status, remaining: remaining.length, rawPages: [...rawPages], additionalPages, removedXfa, bytes: output, privacy: { properties: properties.count, attachments: attachments.count } };
}
