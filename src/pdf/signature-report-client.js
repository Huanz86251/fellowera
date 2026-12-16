import { createWorkerClient } from '../data/client.js';

export function signatureReviewHasContent(review) {
  if (!review?.entries) return false;
  for (const entry of review.entries.values()) {
    if (entry.review?.revisions.some(({ rows }) => rows.some(({ kind, values, detail }) =>
      (kind === 'field' && values?.some(Boolean)) || Boolean(detail)))) return true;
  }
  return false;
}

export function signatureReportEvidence({ verification, review, inventoryCount, allowCopy, includeContent, language, recordedDate }) {
  const include = allowCopy && includeContent;
  const { results, anchors, checkedAt } = verification;
  return {
    checkedAt, inventoryCount, language, allowCopy, includeContent: include,
    anchors: anchors.map(({ subject, issuer, fingerprint }) => ({ subject, issuer, fingerprint })),
    signatures: results.map((result) => {
      const { signature, integrity, issue, certificate, trust, trustAnchor, hash, hasTimestamp, signedEnd, laterRevisions, extraBytes } = result;
      const entry = review.value?.entries.get(signature.id);
      const verdict = entry?.review?.verdict ?? (extraBytes === 0 ? 'current' : 'unknown');
      return {
        signature: { fieldName: allowCopy ? signature.fieldName?.slice(0, 240) : null, subFilter: signature.subFilter },
        recordedAt: recordedDate(signature.signingTime),
        integrity, issue, certificate, trust, trustAnchor, hash, hasTimestamp, signedEnd, laterRevisions, extraBytes,
        certification: entry?.certification,
        pages: entry?.locations.map(({ page }) => page) ?? [],
        verdict,
        reviewLimited: Boolean(review.value?.limited),
        revisions: entry?.review?.revisions.map(({ number, rows, unexplained }) => ({
          number, unexplained,
          rows: rows.map(({ kind, change, fieldKind, title, values, signer, detail, verdict, places }) => ({
            kind, change, fieldKind, verdict, signer,
            title: allowCopy ? title : null,
            values: include || kind === 'rotation' ? values : null,
            detail: include ? detail : null,
            pages: places.map(({ page }) => page),
          })),
        })) ?? [],
      };
    }),
  };
}

export async function exportSignatureReport(file, evidence, signal) {
  signal.throwIfAborted();
  const worker = createWorkerClient(new Worker(new URL('./signature-report.worker.js', import.meta.url), { type: 'module' }),
    'The verification report worker stopped. You can try downloading the report again.');
  const close = () => worker.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    const bytes = await worker.call('report', { file, evidence, base: document.baseURI });
    signal.throwIfAborted();
    return new Blob([bytes], { type: 'application/pdf' });
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}
