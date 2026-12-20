// The header, compact menu and home directory should lead with the same tasks.
// Keep the longer explanatory page titles on the tool pages themselves.
export const popularPdfTools = [
  'pdf-editor', 'merge-pdf', 'split-pdf', 'compress-pdf', 'pdf-to-word',
  'sign-pdf', 'fill-pdf', 'ocr-pdf', 'pdf-to-jpg', 'organize-pdf',
];

export const morePdfTools = [
  'jpg-to-pdf', 'unlock-pdf', 'protect-pdf', 'add-watermark-to-pdf', 'add-page-numbers-to-pdf',
  'delete-pdf-pages', 'rotate-pdf', 'redact-pdf', 'compare-pdf', 'pdf-to-excel',
  'crop-pdf', 'pdf-viewer', 'extract-pdf-pages', 'pdf-to-png', 'pdf-to-pdfa',
];

export function pdfTaskLabel(id, copy, t) {
  switch (id) {
    case 'pdf-editor': return t('PDF 编辑器', 'PDF Editor');
    case 'merge-pdf': return t('合并 PDF', 'Merge PDFs');
    case 'split-pdf': return t('拆分 PDF', 'Split PDF');
    case 'compress-pdf': return t('压缩 PDF', 'Compress PDF');
    case 'pdf-to-word': return t('PDF 转 Word', 'PDF to Word');
    case 'sign-pdf': return t('签署 PDF', 'Sign PDF');
    case 'fill-pdf': return t('填写表单', 'Fill form');
    case 'ocr-pdf': return 'PDF OCR';
    case 'pdf-to-jpg': return 'PDF → JPG';
    case 'organize-pdf': return t('整理页面', 'Organize pages');
    case 'jpg-to-pdf': return t('照片整理成 PDF', 'Photos to PDF');
    default: return copy.tools[id][0];
  }
}
