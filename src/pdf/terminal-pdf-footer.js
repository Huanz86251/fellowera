export const terminalPdfTailLimit = 64 * 1024;

export function terminalPdfFooter(tail) {
  const footer = /(?:^|[\r\n])(startxref(?:\r\n|[\r\n])[ \t]*)(\d+)[ \t]*(?:\r\n|[\r\n])%%EOF(?:[\r\n](?:[ \t]*[\r\n])*)?$/u.exec(tail);
  if (!footer) return null;
  const offset = Number(footer[2]);
  if (!Number.isSafeInteger(offset) || offset < 1) return null;
  const marker = footer.index + footer[0].indexOf('startxref');
  return { offset, marker, digits: footer[2], digitsOffset: marker + footer[1].length };
}
