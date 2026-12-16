export const biberFrameLayout = Object.freeze({
  blocksPerFrame: 512,
  blocksInPackage: 20_890,
  maxFrameBytes: 744_684,
  frameLengthBytes: 4,
  frameHeaderBytes: 16,
  sizeFieldBytes: 2,
  scratchBytes: 4096,
});
const { blocksPerFrame, blocksInPackage, maxFrameBytes,
  frameLengthBytes, frameHeaderBytes, sizeFieldBytes, scratchBytes } = biberFrameLayout;

function requireFrame(condition) {
  if (!condition) throw new RangeError('Invalid Biber data frame.');
}

// Restore the canonical LZ4 package by interleaving its tokens, offsets and literals.
function restoreFrame(frame, blockCount, decoded, start) {
  const data = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const limit = start + data.getUint32(0, true);
  let control = frameHeaderBytes + blockCount * sizeFieldBytes;
  const controlEnd = control + data.getUint32(4, true);
  let distance = controlEnd;
  const distanceEnd = distance + data.getUint32(8, true);
  let literal = distanceEnd;
  requireFrame(limit <= decoded.length - scratchBytes && literal + data.getUint32(12, true) === frame.length);
  let write = start;
  let blockEnd;

  function copyLiterals(length) {
    requireFrame(write + length <= blockEnd && literal + length <= frame.length);
    decoded.set(frame.subarray(literal, literal + length), write);
    write += length;
    literal += length;
  }

  function copyLength(length) {
    if (length !== 15) return length;
    let byte;
    do {
      requireFrame(control < controlEnd && write < blockEnd);
      byte = frame[control++];
      decoded[write++] = byte;
      length += byte;
    } while (byte === 255);
    return length;
  }

  for (let index = 0; index < blockCount; index++) {
    const size = data.getUint16(frameHeaderBytes + index * sizeFieldBytes, true);
    blockEnd = write + size;
    requireFrame(size !== 0 && blockEnd <= limit);
    while (write < blockEnd) {
      requireFrame(control < controlEnd);
      const token = frame[control++];
      decoded[write++] = token;
      copyLiterals(copyLength(token >> 4));
      if (write === blockEnd) break;
      requireFrame(distance + 2 <= distanceEnd && write + 2 <= blockEnd);
      decoded[write++] = frame[distance++];
      decoded[write++] = frame[distance++];
      copyLength(token & 15);
    }
  }
  requireFrame(write === limit && control === controlEnd && distance === distanceEnd && literal === frame.length);
  return write;
}

// The caller drains the gzip stream through this reader before verifying the package hash.
export async function decodeBiberDataFrames(reader, decoded) {
  const header = new Uint8Array(frameLengthBytes);
  const headerView = new DataView(header.buffer);
  const buffer = new Uint8Array(maxFrameBytes);
  let frame;
  let used = 0;
  let restoredBlocks = 0;
  let loaded = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    let offset = 0;
    while (offset < value.byteLength) {
      requireFrame(restoredBlocks < blocksInPackage);
      const target = frame ?? header;
      const length = Math.min(target.length - used, value.byteLength - offset);
      target.set(value.subarray(offset, offset + length), used);
      used += length;
      offset += length;
      if (used < target.length) continue;
      used = 0;
      const count = Math.min(blocksPerFrame, blocksInPackage - restoredBlocks);
      if (!frame) {
        const frameBytes = headerView.getUint32(0, true);
        requireFrame(frameBytes >= frameHeaderBytes + count * sizeFieldBytes && frameBytes <= buffer.length);
        frame = buffer.subarray(0, frameBytes);
        continue;
      }
      loaded = restoreFrame(frame, count, decoded, loaded);
      restoredBlocks += count;
      frame = undefined;
    }
  }
  requireFrame(restoredBlocks === blocksInPackage && loaded === decoded.length - scratchBytes && !frame && !used);
}
