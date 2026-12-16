import { fitPaperArtwork, millimeter, orientPaper, standardPaper } from './paper-size.js';

export const pageSizeLimit = 1200;
export const defaultPageSize = Object.freeze({ paper: 'a4', orientation: 'portrait', fit: 'fit', unit: 'mm', width: 210, height: 297, margin: 0 });
export const paperUnits = Object.freeze({ mm: millimeter, in: 72 });

export function parsePageSize(layout) {
  if (!layout || !Object.hasOwn(paperUnits, layout.unit) || !['auto', 'portrait', 'landscape'].includes(layout.orientation) ||
      !['fit', 'shrink'].includes(layout.fit)) return null;
  const unit = paperUnits[layout.unit];
  const margin = Number.isFinite(layout.margin) ? layout.margin * unit : NaN;
  const sides = layout.paper === 'custom' && [layout.width, layout.height].every(Number.isFinite) ?
    [layout.width * unit, layout.height * unit] : Object.hasOwn(standardPaper, layout.paper) ? standardPaper[layout.paper] : null;
  if (!sides?.every((side) => side >= 10 * millimeter && side <= 14_400) || !Number.isFinite(margin) ||
      margin < 0 || Math.min(...sides) - margin * 2 < millimeter) return null;
  return { sides, margin, orientation: layout.orientation, maximumScale: layout.fit === 'shrink' ? 1 : Infinity };
}

export function pageSizePlacement({ width, height, canonical }, options) {
  const [paperWidth, paperHeight] = orientPaper(options.sides, options.orientation, width, height);
  const artwork = fitPaperArtwork(width, height, paperWidth, paperHeight, options.margin, options.maximumScale);
  return { paperWidth, paperHeight, artwork,
    changed: !canonical || Math.abs(paperWidth - width) > .001 || Math.abs(paperHeight - height) > .001 ||
      Math.abs(artwork.scale - 1) > 1e-6 };
}
