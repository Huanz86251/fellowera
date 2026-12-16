import { PDFArray, PDFDict, PDFName, PDFRef } from 'pdf-lib';
import { loadRewritablePdf } from '../rewritable-pdf.js';

export async function readResetFieldGroups(source, numbers, signal) {
  const { pdf } = await loadRewritablePdf(await source.arrayBuffer(), { inspectSigned: true });
  signal.throwIfAborted();
  if (!pdf) return new Map();
  const fields = pdf.catalog.lookup(PDFName.of('AcroForm'), PDFDict)?.lookup(PDFName.of('Fields'), PDFArray);
  if (!fields) return new Map();
  const requested = new Set(numbers);
  const groups = new Map();
  const seen = new Set();
  const queue = fields.asArray().map((entry) => ({ entry, owners: [] }));
  for (const { entry, owners } of queue) {
    signal.throwIfAborted();
    const field = pdf.context.lookup(entry);
    if (!(field instanceof PDFDict) || seen.has(field)) continue;
    seen.add(field);
    const number = entry instanceof PDFRef ? entry.objectNumber : null;
    const inside = requested.has(number) ? [...owners, number] : owners;
    if (requested.has(number)) groups.set(number, new Set());
    if (number !== null) for (const owner of inside) groups.get(owner).add(number);
    const children = field.lookup(PDFName.of('Kids'));
    if (children instanceof PDFArray) for (const child of children.asArray()) queue.push({ entry: child, owners: inside });
  }
  return groups;
}
