import { resolveSourceRange } from './project.js';

export function reviewZipRange(project, doc, files, note) {
  if (note.historical) return null;
  const range = resolveSourceRange(doc, files, note.manuscript.anchor);
  const code = range && project.files[range.path];
  const { referenceDigest, reference, renderedReference } = note.manuscript;
  if (typeof code !== 'string' || code.includes('\r') || code.slice(range.from, range.to) !== range.raw ||
      note.evidence.citation && !referenceDigest && !(reference && renderedReference)) return null;
  return range;
}

export function planVersionEvidence(project, doc, files, notes) {
  const { main, engine } = project;
  const entries = notes.filter((note) => note.manuscript?.main === main).map((note) => ({
    note, range: note.manuscript.engine === engine ? reviewZipRange(project, doc, files, note) : null,
  }));
  return entries.length ? { project, entries } : null;
}

export async function versionEvidenceFields(plan) {
  if (!plan) return {};
  const { project, entries } = plan;
  const latest = entries.findLast(({ range }) => range) ?? entries.at(-1);
  try {
    const { originalReview, sealReviewEvidence } = await import('./review-evidence-archive.js');
    // Keep the printed revision that supplied these coordinates. The receiving compiler checks the bindings again.
    const { name, pages, revision } = latest.range ?
      { ...latest.note.manuscript, revision: latest.note.target.revision } : originalReview(latest.note);
    const manuscript = { main: project.main, engine: project.engine, name, pages, revision };
    const dated = entries.map(({ note, range }) => ({ note, range: note.target.revision === revision ? range : null }));
    return { manuscriptEvidence: await sealReviewEvidence({ manuscript, project, entries: dated }) };
  } catch { return { reviewEvidenceUnavailable: true }; }
}
