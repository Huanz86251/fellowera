import { readFile } from 'node:fs/promises';

export const signatureFixtures = new URL('./fixtures/pdf-certificate-signatures/', import.meta.url);

export async function tamperedApproval() {
  const bytes = await readFile(new URL('approved.pdf', signatureFixtures));
  const original = Buffer.from('Dispatch approved');
  const at = bytes.indexOf(original);
  if (at < 0) throw new Error('Approval text is missing from the fixture');
  Buffer.from('Dispatch changed!').copy(bytes, at);
  return bytes;
}
