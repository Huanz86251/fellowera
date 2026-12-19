import { PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { srgbProfile } from './srgb.js';

// Keep the per-page canvas below 64 MiB, including on WebKit. The final save
// can hold the compressed pages and one contiguous copy at the same time.
const maxBytes = 128 * 1024 * 1024;
export const maxArchivePages = 2048;
export const archiveDpi = [150, 200, 300];

export function archiveError(code) {
  return Object.assign(new Error('Could not create this PDF/A copy.'), { code });
}

export function archiveGeometry({ width, height }, dpi) {
  if (!archiveDpi.includes(dpi) || ![width, height].every((n) => Number.isFinite(n) && n >= 3)) {
    throw archiveError('unsupported');
  }
  const scale = dpi / 72;
  const pixels = [Math.ceil(width * scale), Math.ceil(height * scale)];
  if (Math.max(...pixels) > 8192 || pixels[0] * pixels[1] > 16_000_000) throw archiveError('large');
  // The renderer floors its canvas extent. Round outwards to include the far
  // edges, then place the bitmap at the original physical size in the PDF.
  const area = { x: 0, y: 0, width: (pixels[0] + 0.01) / scale, height: (pixels[1] + 0.01) / scale };
  return { width: +width.toFixed(5), height: +height.toFixed(5), scale, area };
}

const metadata = new TextEncoder().encode(`<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`);

// Deflate fully opaque canvas pixels losslessly. The PNG Up predictor stores
// differences from the previous row. Keep its state across small canvas reads.
async function compressCanvas(canvas, signal) {
  const { width, height } = canvas;
  const context = canvas.getContext('2d');
  const previous = new Uint8Array(width * 3);
  const rows = Math.max(1, Math.floor(262_144 / width));
  let y = 0;
  let lastYield = performance.now();
  const source = new ReadableStream({
    async pull(controller) {
      if (performance.now() - lastYield > 30) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
      signal.throwIfAborted();
      const count = Math.min(rows, height - y);
      const { data } = context.getImageData(0, y, width, count);
      const stripe = new Uint8Array((previous.length + 1) * count);
      let input = 0;
      let output = 0;
      for (let row = 0; row < count; row++) {
        stripe[output++] = 2;
        for (let x = 0; x < previous.length; x += 3) {
          if (data[input + 3] !== 255) throw archiveError('unsupported');
          for (let channel = x; channel < x + 3; channel++) {
            const value = data[input++];
            stripe[output++] = value - previous[channel];
            previous[channel] = value;
          }
          input++;
        }
      }
      controller.enqueue(stripe);
      y += count;
      if (y === height) controller.close();
    },
  });
  const compressed = source.pipeThrough(new CompressionStream('deflate'), { signal });
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}

export async function archiveWriter() {
  // Never copy source objects or an Info dictionary into the archive. Each
  // page has only a visible RGB image and one short placement instruction.
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const context = pdf.context;
  const stream = (bytes, dict) => context.register(context.stream(bytes, dict));
  const profile = stream(srgbProfile(), { N: 3 });
  const intent = context.obj({ Type: 'OutputIntent', S: 'GTS_PDFA1', DestOutputProfile: profile,
    OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1') });
  pdf.catalog.set(PDFName.of('OutputIntents'), context.obj([context.register(intent)]));
  pdf.catalog.set(PDFName.of('Metadata'), stream(metadata, { Type: 'Metadata', Subtype: 'XML' }));
  const id = PDFHexString.of(Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));
  context.trailerInfo.ID = context.obj([id, id]);
  let stored = 0;
  return {
    async append(canvas, { width, height }, signal) {
      signal.throwIfAborted();
      const data = await compressCanvas(canvas, signal);
      signal.throwIfAborted();
      stored += data.length;
      if (stored > maxBytes || pdf.getPageCount() >= maxArchivePages) throw archiveError('large');
      const page = pdf.addPage([width, height]);
      const image = stream(data, {
        Type: 'XObject', Subtype: 'Image', ColorSpace: 'DeviceRGB', Width: canvas.width, Height: canvas.height,
        BitsPerComponent: 8, Filter: 'FlateDecode',
        DecodeParms: { Predictor: 12, Colors: 3, Columns: canvas.width, BitsPerComponent: 8 },
      });
      page.node.set(PDFName.of('Resources'), context.obj({ XObject: { Im: image } }));
      page.node.set(PDFName.of('Contents'), stream(`q\n${width} 0 0 ${height} 0 0 cm\n/Im Do\nQ\n`));
    },
    async finish(signal) {
      signal.throwIfAborted();
      if (!pdf.getPageCount()) throw archiveError('unsupported');
      const bytes = await pdf.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
      signal.throwIfAborted();
      return new Blob([bytes], { type: 'application/pdf' });
    },
  };
}
