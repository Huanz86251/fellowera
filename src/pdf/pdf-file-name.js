import { cleanFilename, fitSuggestedFilename } from '../shared/io.js';

export function pdfCopyName(name, modified, repaired) {
  const safe = cleanFilename(name).replace(/[<>:"/\\|?*]/gu, '_');
  const extension = /\.pdf$/iu.exec(safe)?.[0] ?? '.pdf';
  const stem = safe.replace(/\.pdf$/iu, '') || 'document';
  if (modified) return fitSuggestedFilename(stem.replace(/\.edited$/iu, ''), '.edited.pdf');
  if (repaired) return fitSuggestedFilename(stem, '.repaired.pdf');
  return fitSuggestedFilename(stem, extension);
}

// The save picker can overwrite an existing file, including the source.
export function pdfPickerName(name, modified, repaired) {
  const suggested = pdfCopyName(name, modified, repaired);
  return suggested.normalize('NFC').toLowerCase() === name.normalize('NFC').toLowerCase() ?
    fitSuggestedFilename(name.replace(/\.pdf$/iu, ''), '.copy.pdf') : suggested;
}
