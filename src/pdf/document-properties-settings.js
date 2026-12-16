import { openingLayouts, openingPanels, validOpeningTarget } from './opening-view.js';

export const pdfTitleLimit = 240;

export function propertySettings(changes) {
  const settings = {};
  if ('title' in changes) {
    const title = changes.title.trim();
    if (!title.length || title.length > pdfTitleLimit ||
        !/^[\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]+$/u.test(title)) return { issue: 'title' };
    settings.title = title;
  }
  if ('language' in changes) {
    try { [settings.language] = Intl.getCanonicalLocales(changes.language.trim()); }
    catch { return { issue: 'language' }; }
  }
  if ('displayTitle' in changes) {
    if (typeof changes.displayTitle !== 'boolean') return { issue: 'displayTitle' };
    settings.displayTitle = changes.displayTitle;
  }
  if ('openingTarget' in changes) {
    if (!validOpeningTarget(changes.openingTarget)) return { issue: 'openingTarget' };
    settings.openingTarget = changes.openingTarget;
  }
  if ('openingLayout' in changes) {
    if (changes.openingLayout !== null && !openingLayouts.includes(changes.openingLayout)) return { issue: 'openingLayout' };
    settings.openingLayout = changes.openingLayout;
  }
  if ('openingPanel' in changes) {
    if (changes.openingPanel !== null && !openingPanels.includes(changes.openingPanel)) return { issue: 'openingPanel' };
    settings.openingPanel = changes.openingPanel;
  }
  return { settings };
}
