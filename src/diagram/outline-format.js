export const markdownOutlineAccept = '.md,.markdown';
export const markdownOutlineFile = (name) => /\.(?:md|markdown)$/i.test(name);

export function looksLikeOutline(text) {
  // The explicit Mind map choice handles single headings and bare lists.
  const rows = text.split(/\r?\n/);
  let headings = 0, list = false, nested = false, fence = '';
  for (const [index, row] of rows.entries()) {
    const boundary = row.match(/^[ \t]{0,3}(\x60{3,}|~{3,})/);
    if (boundary && (!fence || boundary[1][0] === fence[0] && boundary[1].length >= fence.length)) {
      fence = fence ? '' : boundary[1];
      continue;
    }
    if (fence) continue;
    if (/^ {0,3}#{1,6}(?:[ \t]+[^ \t]|[ \t]*$)/.test(row) ||
        /^ {0,3}(?:={2,}|-{2,})[ \t]*$/.test(row) && index > 0 && /^\S/.test(rows[index - 1])) headings++;
    if (/^(?:[ \t]*)(?:[-+*]|\d{1,9}[.)])[ \t]+\S/.test(row)) {
      nested ||= list && /^(?: {2}|\t)/.test(row);
      list = true;
    }
    if (headings >= 2 || headings && list || nested) return true;
  }
  return false;
}

