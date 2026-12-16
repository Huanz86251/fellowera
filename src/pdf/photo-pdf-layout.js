import { fitPaperArtwork, millimeter as mm, orientPaper, standardPaper } from './paper-size.js';
import { fitSuggestedFilename } from '../shared/io.js';

export const photoPdfLimits = Object.freeze({ files: 100, pages: 300, pagesPerPhoto: 60, inputBytes: 256 * 1024 * 1024, outputBytes: 128 * 1024 * 1024 });
export const defaultPhotoLayout = Object.freeze({ paper: 'a4', orientation: 'auto', margin: 10, width: 210, height: 297, dpi: 96, bookmarks: false, quality: 'lossless' });

export function photoPaperBox(width, height, options) {
  if (![width, height].every((value) => Number.isFinite(value) && value > 0 && value <= 100_000) ||
    !options || !['auto', 'portrait', 'landscape'].includes(options.orientation) ||
    !Number.isFinite(options.margin) || options.margin < 0 || options.margin > 50) throw new Error('Choose valid image dimensions, orientation and margins.');
  let page;
  if (options.paper === 'image') {
    if (![72, 96, 150, 300].includes(options.dpi)) throw new Error('Choose a supported image resolution.');
    page = [width * 72 / options.dpi, height * 72 / options.dpi].map((value) => value + options.margin * mm * 2);
  } else if (options.paper === 'custom') {
    if (![options.width, options.height].every((value) => Number.isFinite(value) && value >= 50 && value <= 1000)) throw new Error('Custom paper sides must be between 50 and 1,000 mm.');
    page = [options.width * mm, options.height * mm];
  } else page = Object.hasOwn(standardPaper, options.paper) && standardPaper[options.paper];
  if (!page) throw new Error('Choose a supported paper size.');
  if (page.some((value) => value > 14_400)) throw new Error('The image-size page is too large. Choose a higher DPI or a fixed paper size.');
  const [pageWidth, pageHeight] = orientPaper(page, options.orientation, width, height), margin = options.margin * mm;
  const availableWidth = pageWidth - margin * 2, availableHeight = pageHeight - margin * 2;
  if (Math.min(availableWidth, availableHeight) <= 0) throw new Error('Use smaller margins so the photo has room on the page.');
  return { pageWidth, pageHeight, availableWidth, availableHeight, margin };
}

export function photoPageLayout(width, height, options) {
  const { pageWidth, pageHeight, margin } = photoPaperBox(width, height, options);
  const placed = fitPaperArtwork(width, height, pageWidth, pageHeight, margin);
  return { pageWidth, pageHeight, width: placed.width, height: placed.height, x: placed.x, y: placed.y };
}

export function photoPdfName(value) {
  const stem = String(value).replace(/[/\\<>:"|?*\x00-\x1f]/g, '-').replace(/\.pdf$/i, '').trim().slice(0, 140) || 'Photos';
  return fitSuggestedFilename(stem, '.pdf');
}
