import { accountRoomFrameBytes } from './accountRoomLimits.js';

export const accountRoomDeliveryProtocol = 'fellowera-room-chunks-v1';
export const accountRoomChunkType = 127;
export const accountRoomStateRequest = 126;
export const accountRoomChunkBytes = 128 * 1024;
const headerBytes = 9;

export function* splitRoomMessage(message) {
  for (let offset = 0; offset < message.byteLength; offset += accountRoomChunkBytes) {
    const payload = message.subarray(offset, offset + accountRoomChunkBytes);
    const chunk = new Uint8Array(headerBytes + payload.byteLength);
    const header = new DataView(chunk.buffer);
    header.setUint8(0, accountRoomChunkType);
    header.setUint32(1, message.byteLength);
    header.setUint32(5, offset);
    chunk.set(payload, headerBytes);
    yield chunk;
  }
}

export function acceptRoomMessageChunk(frame, pending) {
  if (frame.byteLength <= headerBytes) return null;
  const header = new DataView(frame);
  const total = header.getUint32(1);
  const offset = header.getUint32(5);
  const length = frame.byteLength - headerBytes;
  if (total <= accountRoomChunkBytes || total > accountRoomFrameBytes || offset !== (pending?.received ?? 0) ||
      (pending && total !== pending.message.byteLength) || length !== Math.min(accountRoomChunkBytes, total - offset)) return null;
  const message = pending?.message ?? new Uint8Array(total);
  message.set(new Uint8Array(frame, headerBytes), offset);
  return { message, received: offset + length };
}
