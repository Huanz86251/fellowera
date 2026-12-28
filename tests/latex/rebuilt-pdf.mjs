import { expect } from '@playwright/test';

// A native rebuild may cross a second boundary. Preserve every byte except
// the compiler's build timestamps and the two identical IDs of a fresh PDF.
export function expectSameRebuiltPdf(actual, expected) {
  const bytes = pdf => Buffer.from(Buffer.from(pdf).toString('latin1')
    .replace(/(\/(?:CreationDate|ModDate)\s*\(D:)\d{14}(?=(?:Z|[+-]\d{2}'\d{2}')\))/g, '$1##############')
    .replace(/\/ID\s*\[\s*<([0-9A-Fa-f]{32})>\s*<\1>\s*\]/g,
      (field, id) => field.replaceAll(id, '#'.repeat(id.length))), 'latin1');
  expect(bytes(actual)).toEqual(bytes(expected));
}
