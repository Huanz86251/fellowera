import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';

class RoomPayloadLengthEncoder extends Y.UpdateEncoderV1 {
  omittedBytes = 0;

  constructor(payloads, previous) {
    super();
    this.payloads = payloads;
    this.previous = previous;
  }

  writeString(value) {
    if (typeof value !== 'string' || (this.payloads && value.length < blockThreshold)) return super.writeString(value);
    if (this.previous) {
      const offset = encoding.length(this.restEncoder);
      // Only reuse a length for the identical immutable text at this field.
      if (this.previous.payloads.get(offset) === value) {
        const decoder = decoding.createDecoder(this.previous.metadata);
        decoder.pos = offset;
        return this.countPayload(decoding.readVarUint(decoder), value);
      }
    }
    this.countPayload(Buffer.byteLength(value, 'utf8'), value);
  }

  writeBuf(value) {
    if (this.payloads && value.byteLength < blockThreshold) return super.writeBuf(value);
    this.countPayload(value.byteLength, value);
  }

  countPayload(bytes, value) {
    this.payloads?.set(encoding.length(this.restEncoder), value);
    encoding.writeVarUint(this.restEncoder, bytes);
    this.omittedBytes += bytes;
  }
}

export function roomUpdateByteLength(doc) {
  // Pending updates need actual V1 bytes for Yjs to merge with the encoded store.
  if (doc.store.pendingStructs || doc.store.pendingDs) return Y.encodeStateAsUpdate(doc).byteLength;
  const encoder = new RoomPayloadLengthEncoder();
  const metadata = Y.encodeStateAsUpdateV2(doc, undefined, encoder);
  return metadata.byteLength + encoder.omittedBytes;
}

// A normal V1 write copies large strings and figures into a growing encoder
// and then again into the final buffer. Split out those values while retaining
// the original order of every length, struct and deletion.
const blockThreshold = 16 * 1024;

// Keep long immutable strings in their original order, with their lengths
// still encoded in the V1 stream. This avoids materializing two full UTF-8
// copies of an unchanged manuscript during a draft coverage check.
function comparisonParts(doc, previous) {
  const payloads = new Map();
  const encoder = new RoomPayloadLengthEncoder(payloads, previous);
  const metadata = Y.encodeStateAsUpdateV2(doc, undefined, encoder);
  return { metadata, payloads, byteLength: metadata.byteLength + encoder.omittedBytes };
}

export function captureRoomComparison(doc) {
  if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error('Incomplete room comparison.');
  const parts = comparisonParts(doc);
  const { metadata, payloads, byteLength } = parts;
  for (const [offset, value] of payloads) {
    if (typeof value !== 'string') payloads.set(offset, new Uint8Array(value));
  }
  return {
    byteLength,
    matches(current) {
      if (current.store.pendingStructs || current.store.pendingDs) return false;
      const after = comparisonParts(current, parts);
      if (byteLength !== after.byteLength || payloads.size !== after.payloads.size ||
          Buffer.compare(metadata, after.metadata) !== 0) return false;
      for (const [offset, value] of payloads) {
        const next = after.payloads.get(offset);
        if (typeof value === 'string') {
          if (typeof next !== 'string' || (value !== next && value.toWellFormed() !== next.toWellFormed())) return false;
        } else if (!(next instanceof Uint8Array) || Buffer.compare(value, next) !== 0) return false;
      }
      return true;
    },
  };
}

// Only a disposable server-side validation copy uses this decoder. The keys
// are offsets in our own metadata stream, never offsets supplied by a peer.
class RoomCopyDecoder extends Y.UpdateDecoderV1 {
  constructor(decoder, payloads) {
    super(decoder);
    this.payloads = payloads;
  }

  readString() {
    const value = this.payloads.get(this.restDecoder.pos);
    if (value === undefined) return super.readString();
    this.payloads.delete(this.restDecoder.pos);
    decoding.readVarUint(this.restDecoder);
    // Match the UTF-8 round trip, including isolated UTF-16 surrogates.
    return value.toWellFormed();
  }

  readBuf() {
    const value = this.payloads.get(this.restDecoder.pos);
    if (value === undefined) return super.readBuf();
    this.payloads.delete(this.restDecoder.pos);
    decoding.readVarUint(this.restDecoder);
    // A validator can mutate its own bytes without touching the live document.
    return new Uint8Array(value);
  }
}

export function copyRoomForValidation(doc, target, requireFullRoomFrame) {
  if (doc.store.pendingStructs || doc.store.pendingDs) {
    const bytes = Y.encodeStateAsUpdate(doc);
    requireFullRoomFrame(bytes.byteLength);
    Y.applyUpdate(target, bytes);
    return;
  }
  const payloads = new Map();
  const encoder = new RoomPayloadLengthEncoder(payloads);
  const metadata = Y.encodeStateAsUpdateV2(doc, undefined, encoder);
  requireFullRoomFrame(metadata.byteLength + encoder.omittedBytes);
  if (!payloads.size) return Y.applyUpdate(target, metadata);
  const decoder = decoding.createDecoder(metadata);
  Y.readUpdateV2(decoder, target, undefined, new RoomCopyDecoder(decoder, payloads));
  if (payloads.size || decoding.hasContent(decoder)) throw new Error('Incomplete room validation copy.');
}

const utf8 = new TextEncoder();

class RoomBlockEncoder extends Y.UpdateEncoderV1 {
  blocks = [];

  writeString(value) {
    if (typeof value !== 'string' || value.length < blockThreshold) return super.writeString(value);
    // Both V1 strings and buffers use a varuint byte length followed by the bytes.
    // Keep the immutable string until we can write it at its final offset.
    this.writeBlock({ text: value, byteLength: Buffer.byteLength(value, 'utf8') });
  }

  writeBuf(bytes) {
    if (bytes.byteLength < blockThreshold) return super.writeBuf(bytes);
    this.writeBlock(bytes);
  }

  writeBlock(block) {
    encoding.writeVarUint(this.restEncoder, block.byteLength);
    this.blocks.push(this.toUint8Array(), block);
    this.restEncoder = encoding.createEncoder();
  }
}

function roomBlocks(doc, stateVector) {
  // Yjs merges missing dependencies after serialization, so never fragment
  // an update that still needs that merge.
  if (doc.store.pendingStructs || doc.store.pendingDs) return [Y.encodeStateAsUpdate(doc, stateVector)];
  const encoder = new RoomBlockEncoder();
  const tail = Y.encodeStateAsUpdateV2(doc, stateVector, encoder);
  encoder.blocks.push(tail);
  return encoder.blocks;
}

// Only these callbacks produce a fresh, private update on every invocation.
// Never infer ownership from the type, size or offset of a caller's buffer.
const draftEncoders = new WeakSet();

export function createRoomDraftCapture(doc, checkByteLength) {
  const capture = () => encodeRoomUpdate(doc, { checkByteLength });
  draftEncoders.add(capture);
  return capture;
}

export function readRoomCapture(capture) {
  const bytes = capture();
  if (draftEncoders.has(capture)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Normalise Buffer-compatible inputs first. Buffer.from(ArrayBuffer) can
  // share the caller's memory, including when returned through valueOf().
  const view = ArrayBuffer.isView(bytes) ? bytes : Buffer.from(bytes);
  return Buffer.from(new Uint8Array(view).buffer);
}

export function encodeRoomUpdate(doc, { stateVector, prefix, checkByteLength } = {}) {
  const blocks = roomBlocks(doc, stateVector);
  const length = blocks.length === 1 ? blocks[0].byteLength : blocks.reduce((sum, block) => sum + block.byteLength, 0);
  checkByteLength?.(length);
  if (!prefix && blocks.length === 1) return blocks[0];
  // Assemble sync replies directly in the outgoing frame, including the
  // length prefix. Keep the sender's state vector for partial reconnects.
  const header = prefix?.(length);
  const result = header ? Buffer.alloc(header.byteLength + length) : new Uint8Array(length);
  if (header) result.set(header);
  let offset = header?.byteLength ?? 0;
  for (const block of blocks) {
    if (ArrayBuffer.isView(block)) {
      result.set(block, offset);
    } else {
      const target = result.subarray(offset, offset + block.byteLength);
      const { written, read } = utf8.encodeInto(block.text, target);
      if (written !== target.byteLength || read !== block.text.length) throw new Error('Incomplete room text encoding.');
    }
    offset += block.byteLength;
  }
  return result;
}

function roomBlocksEqual(blocks, expected) {
  let offset = 0;
  for (const block of blocks) {
    const end = offset + block.byteLength;
    if (end > expected.byteLength || Buffer.compare(block, expected.subarray(offset, end)) !== 0) return false;
    offset = end;
  }
  return offset === expected.byteLength;
}


// Compare the complete post-merge V1 stream in place. A state vector alone
// would miss deletion-only changes. A fallback can normalize an equivalent
// stored update without encoding the live document again.
export function roomUpdateEquals(doc, expected, { checkByteLength, normalizeExpected } = {}) {
  const blocks = roomBlocks(doc);
  if (checkByteLength) checkByteLength(blocks.reduce((length, block) => length + block.byteLength, 0));
  // Materialise text only for comparison and reuse it if the stored update needs normalisation.
  for (const [index, block] of blocks.entries()) {
    if (!ArrayBuffer.isView(block)) blocks[index] = Buffer.from(block.text, 'utf8');
  }
  if (roomBlocksEqual(blocks, expected)) return true;
  const normalized = normalizeExpected?.();
  return normalized != null && roomBlocksEqual(blocks, normalized);
}
