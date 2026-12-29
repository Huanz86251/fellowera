import { normalizeDigits } from '../../shared/locale-number.js';

// Both the home picker and the converter must accept the same Office formats.
export const officeEditions = {
  docx: 'word-to-pdf', xlsx: 'excel-to-pdf', pptx: 'powerpoint-to-pdf',
  odt: 'word-to-pdf', ods: 'excel-to-pdf', odp: 'powerpoint-to-pdf', rtf: 'word-to-pdf',
};
export const legacyCopies = { doc: 'DOCX', xls: 'XLSX', ppt: 'PPTX' };

export const slideRange = value => normalizeDigits(value).trim().replace(/[–—−]/g, '-').replace(/[،、]/g, ',').replace(/\s*([,-])\s*/g, '$1');

// The picker can check ordering immediately. Only the inspected presentation
// supplies an upper bound, before the converter downloads its runtime.
export function validSlides(value, slides = Infinity) {
  return !value || value.split(',').every(part => {
    if (!/^[1-9]\d{0,5}(?:-[1-9]\d{0,5})?$/u.test(part)) return false;
    const [first, last = first] = part.split('-').map(Number);
    return first <= last && last <= slides;
  });
}

// The converter visits ranges in the order entered, and pages within each
// range in document order. Do not expand a range like 1-999999 into an array.
export function slidePriority(range) {
  if (!range) return () => 0;
  const spans = range.split(',').map(part => part.split('-').map(Number));
  return number => {
    const index = spans.findIndex(([first, last = first]) => number >= first && number <= last);
    return index < 0 ? Infinity : index;
  };
}
