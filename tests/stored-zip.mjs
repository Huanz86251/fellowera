import assert from 'node:assert/strict';
import { BlobReader, ZipReader } from '@zip.js/zip.js';

// Check local headers against the directory, including empty files and folders.
export async function checkStoredHeaders(blob) {
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
  try {
    const stored = (await reader.getEntries()).filter(entry => entry.compressionMethod === 0);
    for (const entry of stored) {
      const header = new DataView(await blob.slice(entry.offset, entry.offset + 30).arrayBuffer());
      assert.equal(header.getUint32(0, true), 0x04034b50);
      assert.equal(header.getUint16(8, true), 0);
      assert.equal(header.getUint16(6, true) & 8, 0, entry.filename + ' needs its size up front for streaming readers');
      assert.equal(header.getUint32(14, true), entry.crc32);
      assert.equal(header.getUint32(18, true), entry.compressedSize);
      assert.equal(header.getUint32(22, true), entry.uncompressedSize);
    }
    return stored.map(entry => entry.filename).sort();
  } finally {
    await reader.close();
  }
}
