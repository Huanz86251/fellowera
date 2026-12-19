import { PDFDocument, rgb } from 'pdf-lib';
import { bookmarkReport } from './report-navigation.js';
import { photoPageLayout, photoPdfLimits } from './photo-pdf-layout.js';
import { photoBandLayout, photoSplitGeometry } from './photo-pagination.js';
import { appendReviewedTextLayer, appendTextLayer } from './searchable-layer.js';
import { embedCjkFont } from './font.js';
import { keepPhotoRecognitionBounds } from './searchable-coverage.js';

export class PhotoPdfWriter {
  static async create(options, title, base) {
    const pdf = await PDFDocument.create();
    pdf.setTitle(String(title || 'Photos').slice(0, 200)); pdf.setCreator('FellowEra');
    return new PhotoPdfWriter(pdf, options, base);
  }
  constructor(pdf, options, base) { this.pdf = pdf; this.options = options; this.base = base; this.outline = []; this.bytes = 0; }
  async append({ blob, width, height, logicalWidth = width, logicalHeight = height, name, band, layer, textRows }) {
    if (!blob?.size) throw new Error('Choose a readable photo.');
    if (this.pdf.getPageCount() >= photoPdfLimits.pages) throw new Error('A photo PDF can have up to 300 pages. Use fewer photos or taller paper.');
    this.bytes += blob.size;
    if (this.bytes > photoPdfLimits.outputBytes) throw new Error('The prepared images exceed 128 MiB. Choose Smaller file image quality or use fewer photos.');
    const layout = band ? photoBandLayout(photoSplitGeometry(band.source, this.options, band.overlap), band) :
      photoPageLayout(logicalWidth, logicalHeight, this.options);
    const bytes = await blob.arrayBuffer();
    const image = blob.type === 'image/jpeg' ? await this.pdf.embedJpg(bytes) : await this.pdf.embedPng(bytes);
    if (image.width !== width || image.height !== height) throw new Error('The prepared photo dimensions changed.');
    const page = this.pdf.addPage([layout.pageWidth, layout.pageHeight]);
    page.drawRectangle({ x: 0, y: 0, width: layout.pageWidth, height: layout.pageHeight, color: rgb(1, 1, 1) });
    page.drawImage(image, layout);
    // Embed now so decoded PNG channels can be released before the next photo.
    await image.embed();
    if (layer || textRows) {
      const first = band ? (textRows.start - band.start) / (band.end - band.start) : 0;
      const last = band ? (textRows.end - band.start) / (band.end - band.start) : 1;
      const bottom = layout.y + layout.height * (1 - last), top = layout.y + layout.height * (1 - first);
      if (layer) await this.appendRecognition(layer, [[layout.x, bottom], [layout.x + layout.width, bottom], [layout.x, top]]);
      if (band?.photoGroup) keepPhotoRecognitionBounds(page, {
        photo: band.photoGroup, part: band.index,
        image: [layout.x, layout.y, layout.x + layout.width, layout.y + layout.height],
        text: [layout.x, bottom, layout.x + layout.width, top],
      });
    }
    if (!band || band.start === 0) this.outline.push({ title: name || 'Photo ' + (this.outline.length + 1), target: { page } });
    return layout;
  }
  async appendRecognition({ bytes, prose, words, width, height }, corners) {
    const page = this.pdf.getPageCount();
    if (words?.length) {
      if (!this.ocrFont) {
        this.ocrFont = await embedCjkFont(this.pdf, new AbortController().signal, this.base);
        this.ocrCoverage = new Set(this.ocrFont.getCharacterSet());
      }
      if (words.every(({ text }) => Array.from(text).every((char) => this.ocrCoverage.has(char.codePointAt(0))))) {
        appendReviewedTextLayer(this.pdf, page, { corners, width, height, words }, this.ocrFont);
        return;
      }
    }
    await appendTextLayer(this.pdf, page, bytes, corners, prose);
  }
  async finish() {
    if (!this.pdf.getPageCount()) throw new Error('Add at least one photo.');
    if (this.options.bookmarks) bookmarkReport(this.pdf, this.outline);
    const bytes = await this.pdf.save();
    if (bytes.length > photoPdfLimits.outputBytes) throw new Error('The PDF exceeds 128 MiB. Use fewer photos in this PDF.');
    return new Blob([bytes], { type: 'application/pdf' });
  }
}
