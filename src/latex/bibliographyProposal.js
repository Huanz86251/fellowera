export const firstBibliographyEntryKind = 'first-bibliography-entry';

export function isFirstBibliographyEntryChange(change) {
  return change?.kind === firstBibliographyEntryKind && typeof change.path === 'string' && /\.bib$/iu.test(change.path) &&
    change.from === 0 && change.to === 0 && change.before === '' && typeof change.after === 'string' &&
    change.after.length <= 2_048 && change.after.isWellFormed() && Boolean(change.after.trim());
}
