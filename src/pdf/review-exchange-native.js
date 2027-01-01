import { annotationKey } from '@embedpdf/engine-core/public';
import { cancellable, reversePdfChanges } from './edit/session.js';
import { planReviewImport, reviewBundle, sameReviewPlacement, selectedReviewImports } from './review-exchange.js';

export async function importPdfReview(doc, data, chosen, signal, { verify, reviewedPages } = {}) {
  const operations = [];
  const [layout, current] = await Promise.all([cancellable(doc.pages.list(), signal), cancellable(doc.annotations.list(), signal)]);
  const plan = planReviewImport(data, layout.pages, current.annotations);
  const rows = selectedReviewImports(plan, new Set(plan.filter((row) => !chosen.has(row.key)).map((row) => row.key)));
  if (!rows.length || rows.length !== chosen.size ||
      reviewedPages && rows.some(({ page }) => !sameReviewPlacement(reviewedPages[page], layout.pages[page]))) {
    throw new Error('The page or comments changed. Review the file again.');
  }
  const { bundle, links } = reviewBundle(rows, layout.pages);
  // Leave flags writable until a newly imported reply has found its existing parent.
  const pending = new Map(links.map((item) => [annotationKey(item.ref), item]));
  for (const { data } of bundle.items) {
    const link = pending.get(annotationKey(data.ref));
    if (link) {
      link.flags = { locked: data.locked, lockedContents: data.lockedContents, readOnly: data.readOnly };
      Object.assign(data, { locked: false, lockedContents: false, readOnly: false });
    }
  }
  try {
    const result = await cancellable(doc.annotations.import(bundle, { attribution: 'restore' }), signal);
    if (result.meta?.opId && result.meta.undoable) operations.push(result.meta.opId);
    if (result.dropped.length || result.annotations.length !== rows.length || !operations.length) {
      throw new Error('The PDF engine could not keep every selected comment. The import was cancelled.');
    }
    if (links.length) {
      const refs = new Map(result.refMap.map(({ from, to }) => [annotationKey(from), to]));
      const dates = new Map(result.annotations.map((item) => [annotationKey(item.ref), item.modifiedAt]));
      const ops = links.map(({ ref, to, type, flags }) => {
        const created = refs.get(annotationKey(ref));
        // Linking completes the restore. Echo the engine's date so the compatibility
        // check can keep the original review chronology without accepting a new date.
        return { type: 'annotations.update', ref: created,
          patch: { reply: { to, type }, modifiedAt: dates.get(annotationKey(created)), ...flags } };
      });
      const attached = await cancellable(doc.apply({ ops }), signal);
      operations.push(attached.meta.opId);
    }
    await verify?.();
    return { operations, count: rows.length };
  } catch (error) {
    if (operations.length && !signal.aborted) await reversePdfChanges(doc, operations, signal);
    throw error;
  }
}
