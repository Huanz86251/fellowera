import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { biberFrameLayout } from '../src/latex/biberDataFrames.js';
import { biberDataPin } from '../src/latex/runtime-config.js';

const loaderBytes = 1_069_103;
export const biberVendorLoaderSha256 = 'f097b241ec1dfaff8c43b7c3e242a85c535d4a24b6252288da869d1a8b465c08';

const metadataAssignment = 'var compressedData = ';
const metadataMarker = metadataAssignment + '{"data":null,';
const { blocksPerFrame, blocksInPackage, maxFrameBytes,
  frameLengthBytes, frameHeaderBytes, sizeFieldBytes, scratchBytes } = biberFrameLayout;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const compress = promisify(gzip);

function verifyPin(bytes, expectedBytes, expectedSha256, label) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== expectedBytes || sha256(bytes) !== expectedSha256) {
    throw new Error('The Biber ' + label + ' did not match the pinned bytes.');
  }
}

function requireLayout(condition) {
  if (!condition) throw new Error('Unexpected Biber package layout in the pinned input.');
}

function readLayout(loader, archive) {
  const source = Buffer.from(loader.buffer, loader.byteOffset, loader.byteLength).toString('utf8');
  const marker = source.indexOf(metadataMarker);
  const start = marker + metadataAssignment.length;
  const end = source.indexOf('\n', start);
  requireLayout(marker >= 0 && marker === source.lastIndexOf(metadataMarker) && end > start);
  const { offsets, sizes, successes, cachedOffset } = JSON.parse(source.slice(start, end));
  requireLayout(Array.isArray(offsets) && Array.isArray(sizes) && Array.isArray(successes) &&
    sizes.length === blocksInPackage && offsets.length === sizes.length && successes.length === sizes.length &&
    offsets[0] === 0 && cachedOffset === archive.byteLength - scratchBytes &&
    archive.subarray(cachedOffset).every(byte => byte === 0));
  for (let index = 0; index < sizes.length; index++) {
    const size = sizes[index];
    requireLayout(Number.isInteger(size) && size > 0 && size <= 0x7fff &&
      successes[index] === 1 &&
      offsets[index] + size === (offsets[index + 1] ?? cachedOffset));
  }
  return { offsets, sizes, cachedOffset };
}

function writeFrame(output, outputOffset, archive, layout, first, last, fields) {
  const { offsets, sizes, cachedOffset } = layout;
  const { control, distance, literal } = fields;
  const groupBytes = (offsets[last] ?? cachedOffset) - offsets[first];
  const fieldOffset = outputOffset + frameLengthBytes;
  const blockSizesOffset = fieldOffset + frameHeaderBytes;
  const fieldsOffset = blockSizesOffset + (last - first) * sizeFieldBytes;
  const frameBytes = fieldsOffset - fieldOffset + groupBytes;
  requireLayout(frameBytes <= maxFrameBytes);

  let controls = 0;
  let distances = 0;
  let literals = 0;
  for (let index = first; index < last; index++) {
    const size = sizes[index];
    output.writeUInt16LE(size, blockSizesOffset + (index - first) * sizeFieldBytes);
    const block = archive.subarray(offsets[index], offsets[index] + size);

    let position = 0;
    function lengthWithExtension(length) {
      if (length !== 15) return length;
      let byte;
      do {
        requireLayout(position < size);
        byte = block[position++];
        control[controls++] = byte;
        length += byte;
      } while (byte === 255);
      return length;
    }

    while (position < size) {
      const token = block[position++];
      control[controls++] = token;
      const length = lengthWithExtension(token >> 4);
      requireLayout(position + length <= size);
      literal.set(block.subarray(position, position + length), literals);
      literals += length;
      position += length;
      if (position === size) break;
      requireLayout(position + 2 <= size);
      distance[distances++] = block[position++];
      distance[distances++] = block[position++];
      lengthWithExtension(token & 15);
    }
  }

  requireLayout(controls + distances + literals === groupBytes);
  output.writeUInt32LE(frameBytes, outputOffset);
  output.writeUInt32LE(groupBytes, fieldOffset);
  output.writeUInt32LE(controls, fieldOffset + 4);
  output.writeUInt32LE(distances, fieldOffset + 8);
  output.writeUInt32LE(literals, fieldOffset + 12);
  output.set(control.subarray(0, controls), fieldsOffset);
  output.set(distance.subarray(0, distances), fieldsOffset + controls);
  output.set(literal.subarray(0, literals), fieldsOffset + controls + distances);
  return outputOffset + frameLengthBytes + frameBytes;
}

// This build-time encoder accepts only the pinned, unmodified upstream Emscripten
// loader and its original DATA archive. Metadata is parsed as JSON, without executing the loader.
export async function encodeBiberDataFrames(upstreamLoader, canonicalArchive) {
  verifyPin(upstreamLoader, loaderBytes, biberVendorLoaderSha256, 'upstream loader');
  verifyPin(canonicalArchive, biberDataPin.bytes, biberDataPin.sha256, 'canonical DATA archive');
  const layout = readLayout(upstreamLoader, canonicalArchive);
  const frameCount = Math.ceil(blocksInPackage / blocksPerFrame);
  const sizeBytes = blocksInPackage * sizeFieldBytes;
  const frameHeaders = frameCount * (frameLengthBytes + frameHeaderBytes);
  const output = Buffer.alloc(layout.cachedOffset + sizeBytes + frameHeaders);
  const fields = {
    control: new Uint8Array(maxFrameBytes),
    distance: new Uint8Array(maxFrameBytes),
    literal: new Uint8Array(maxFrameBytes),
  };
  let outputOffset = 0;
  for (let first = 0; first < blocksInPackage; first += blocksPerFrame) {
    const last = Math.min(first + blocksPerFrame, blocksInPackage);
    outputOffset = writeFrame(output, outputOffset, canonicalArchive, layout, first, last, fields);
  }
  requireLayout(outputOffset === output.byteLength && outputOffset === biberDataPin.framedBytes);
  const encoded = await compress(output, { level: 6 });
  verifyPin(encoded, biberDataPin.compressedBytes, biberDataPin.compressedSha256, 'framed gzip sidecar');
  return encoded;
}
