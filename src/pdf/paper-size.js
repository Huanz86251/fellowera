export const millimeter = 72 / 25.4;
export const standardPaper = Object.freeze({
  a3: [297 * millimeter, 420 * millimeter], a4: [210 * millimeter, 297 * millimeter],
  a5: [148 * millimeter, 210 * millimeter], letter: [612, 792], legal: [612, 1008],
});

export function orientPaper([width, height], orientation, sourceWidth, sourceHeight) {
  const landscape = orientation === 'landscape' || orientation === 'auto' && sourceWidth > sourceHeight;
  return landscape === (width > height) ? [width, height] : [height, width];
}

export function fitPaperArtwork(width, height, pageWidth, pageHeight, margin = 0, maximumScale = Infinity) {
  const scale = Math.min(maximumScale, (pageWidth - margin * 2) / width, (pageHeight - margin * 2) / height);
  return { scale, width: width * scale, height: height * scale,
    x: (pageWidth - width * scale) / 2, y: (pageHeight - height * scale) / 2 };
}
