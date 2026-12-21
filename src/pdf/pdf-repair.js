import { loadRewritablePdf, saveRewritablePdf } from './rewritable-pdf.js';

// Rebuild only the index and object graph. A warning is acceptable on input,
// but the copy must pass a strict structural check and retain its page count.
export async function repairPdf(qpdf, bytes) {
  const { FS: fs } = qpdf;
  const source = '/incoming.pdf';
  const output = '/rebuilt.pdf';
  function inspect(file, recover) {
    const status = qpdf.withDiagnostics([file, '--json', '--json-key=encrypt', '--json-key=acroform',
      '--json-key=pages', '/inspection.json']).status;
    if (recover && status === 2) return null;
    if (status !== 0 && !(recover && status === 3)) throw new Error('Cannot read the PDF page tree.');
    const { encrypt, acroform, pages } = JSON.parse(fs.readFile('/inspection.json', { encoding: 'utf8' }));
    fs.unlink('/inspection.json');
    if (!pages?.length || encrypt?.encrypted !== false || !Array.isArray(acroform?.fields) ||
        acroform.fields.some(field => field.fieldtype === '/Sig' && field.value != null)) {
      throw new Error('Use an unsigned PDF without password restrictions.');
    }
    return pages.length;
  }
  const { pdf } = await loadRewritablePdf(bytes);
  if (!pdf) throw new Error('Use an unsigned PDF without password restrictions.');
  const pages = pdf.getPages().length;
  fs.writeFile(source, bytes);
  let count = inspect(source, true);
  // Some qpdf builds cannot reconstruct a missing terminal offset. In that
  // case use the parser's object scan, then validate the new index with qpdf.
  if (count === null) {
    const tail = new TextDecoder('latin1').decode(bytes.subarray(-65536));
    if (/\/Prev\b/u.test(tail)) throw new Error('The final revision cannot be verified.');
    fs.writeFile(source, await saveRewritablePdf(pdf));
    count = inspect(source, false);
  }
  if (!pages || count !== pages) throw new Error('The page count could not be verified.');
  const rebuilt = qpdf.withDiagnostics([source, '--stream-data=preserve', output]);
  if (![0, 3].includes(rebuilt.status) ||
      qpdf.withDiagnostics([output, '--suppress-recovery', '--check']).status !== 0 ||
      inspect(output, false) !== pages) throw new Error('The rebuilt PDF did not pass verification.');
  return { bytes: fs.readFile(output), pages };
}
