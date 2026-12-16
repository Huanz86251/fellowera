import { boundPanelWidth } from '../shared/panelResize.js';

export const latexDefaultRailWidth = 232;
export const latexDefaultReviewWidth = 340;
export const latexRailWidths = [180, 360];
export const latexReviewWidths = [280, 560];
export const latexCollapsedRailWidth = 44;
export const latexRailCollapseThresholds = { project: 140, review: 220 };
export const workbenchLayoutPresets = {
  writing: { rail: latexDefaultRailWidth, railOpen: true, split: 0.62, review: 'collapsed' },
  split: { rail: latexDefaultRailWidth, railOpen: true, split: 0.5 },
  proofreading: { railOpen: false, split: 0.4, reviewWidth: latexDefaultReviewWidth, review: 'expanded' },
};

const preferredCenterMinimum = 320;
const splitGutter = 6;
const compactReviewSplitWidth = 960;

const collapsedRange = [latexCollapsedRailWidth, latexCollapsedRailWidth];
const hiddenRange = [0, 0];

export function workbenchResponsiveRails(width, { layout, narrow, railOpen, reviewOpen, reviewCollapsed, sideRailsHidden }, reveal) {
  if (!width || narrow || sideRailsHidden) return { project: false, review: false };
  const split = layout === 'split';
  const center = split ? 2 * preferredCenterMinimum + splitGutter : preferredCenterMinimum;
  const projectMinimum = railOpen ? latexRailWidths[0] : latexCollapsedRailWidth;
  const review = reviewOpen && !reviewCollapsed && reveal !== 'review' && width < center + projectMinimum + latexReviewWidths[0];
  const reviewMinimum = !reviewOpen ? 0 : reviewCollapsed || review ? latexCollapsedRailWidth : latexReviewWidths[0];
  // Keep both center panes usable at late desktop widths when the review dock also occupies a track.
  const compactSplit = split && reviewOpen && width <= compactReviewSplitWidth;
  const project = railOpen && reveal !== 'project' && (compactSplit || width < center + projectMinimum + reviewMinimum);
  return { project, review };
}

// The preferred split stays intact while the review dock borrows the preview track.
export function workbenchCenterLayout(width, { layout, narrow, reviewOpen, reviewCollapsed, sideRailsHidden }) {
  return width > 0 && width < 1200 && !narrow && !sideRailsHidden && layout === 'split' && reviewOpen && !reviewCollapsed
    ? 'source' : layout;
}

export function workbenchLayout(width, { reviewBesideSource, rail, railOpen, railCollapsed, reviewWidth, reviewOpen, reviewCollapsed, split, layout, sideRailsHidden }) {
  const splitPanes = layout === 'split';
  const available = Math.max(0, width - (splitPanes ? splitGutter : 0));
  const railRange = sideRailsHidden ? hiddenRange : railCollapsed ? collapsedRange : railOpen ? latexRailWidths : hiddenRange;
  const reviewRange = !reviewOpen || sideRailsHidden ? hiddenRange : reviewCollapsed ? collapsedRange : latexReviewWidths;
  const minimumRail = Math.min(railRange[0], available);
  const minimumReview = Math.min(reviewRange[0], available - minimumRail);
  const count = splitPanes ? 2 : 1;
  // Leave room for line numbers and the source zoom controls in the remaining pane.
  const minimumCenter = Math.min(reviewBesideSource ? 530 : preferredCenterMinimum, Math.floor((available - minimumRail - minimumReview) / count));
  const railLimit = Math.min(railRange[1], available - minimumReview - minimumCenter * count);
  const project = boundPanelWidth(rail, minimumRail, railLimit);
  const reviewLimit = Math.min(reviewRange[1], available - project - minimumCenter * count);
  const review = boundPanelWidth(reviewWidth, minimumReview, reviewLimit);
  const center = available - project - review;
  const source = splitPanes ? boundPanelWidth(Math.round(center * split), minimumCenter, center - minimumCenter)
    : layout === 'source' ? center : 0;
  const pdf = center - source;
  return { project, source, pdf, review, minimumRail, minimumReview, minimumCenter, splitPanes, railCollapsed };
}

export function workbenchResizeBounds(layout, pane) {
  const { project, review, source, pdf, minimumRail, minimumReview, minimumCenter, splitPanes, railCollapsed } = layout;
  if (pane === 'source') return { size: source, min: minimumCenter, max: source + pdf - minimumCenter };
  if (pane === 'project') {
    const extra = splitPanes && railCollapsed ? source + pdf - 2 * minimumCenter
      : (splitPanes ? source : source + pdf) - minimumCenter;
    return { size: project, min: minimumRail, max: Math.min(latexRailWidths[1], project + extra) };
  }
  return { size: review, min: minimumReview,
    max: Math.min(latexReviewWidths[1], review + (splitPanes ? pdf : source + pdf) - minimumCenter) };
}

export function workbenchResizeWidths(layout, pane, size, {
  min, max, balanceProject = pane === 'project' && layout.railCollapsed,
} = workbenchResizeBounds(layout, pane)) {
  const value = boundPanelWidth(size, min, max);
  const next = { project: layout.project, review: layout.review, source: layout.source, pdf: layout.pdf };
  if (pane === 'source') {
    next.source = value;
    next.pdf -= value - layout.source;
  } else {
    next[pane] = value;
    const delta = value - layout[pane];
    if (balanceProject && layout.splitPanes) {
      const oldCenter = layout.source + layout.pdf;
      const newCenter = oldCenter - delta;
      next.source = boundPanelWidth(Math.round(newCenter * (oldCenter ? layout.source / oldCenter : 0.5)),
        layout.minimumCenter, newCenter - layout.minimumCenter);
      next.pdf = newCenter - next.source;
    } else {
      const adjacent = layout.splitPanes ? (pane === 'project' ? 'source' : 'pdf') : layout.source ? 'source' : 'pdf';
      next[adjacent] -= delta;
    }
  }
  return next;
}

export function workbenchCollapsedWidths(layout, pane, collapsed, width) {
  const { max } = workbenchResizeBounds(layout, pane);
  const openMinimum = (pane === 'project' ? latexRailWidths : latexReviewWidths)[0];
  const min = collapsed ? Math.min(latexCollapsedRailWidth, max) : Math.min(openMinimum, max);
  return workbenchResizeWidths(layout, pane, collapsed ? latexCollapsedRailWidth : width,
    { min, max, balanceProject: pane === 'project' && (collapsed || layout.railCollapsed) });
}

export function workbenchFocusOrder({ layout, narrow, reviewAvailable, sideRailsHidden }) {
  return [(narrow || !sideRailsHidden) && 'files', (narrow || layout !== 'pdf') && 'source', (narrow || layout !== 'source') && 'pdf',
    reviewAvailable && (narrow || !sideRailsHidden) && 'review'].filter(Boolean);
}
