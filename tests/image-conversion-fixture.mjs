// The static PNG contains 32 × 16 pixels in four color strips with alpha 0, 64, 128 and 255.
// The animated fixtures have red and green frames. The EXIF fixtures carry IFD0 orientation values 7, 2 and 1.
const png = 'image/png';
const webp = 'image/webp';
const fixture = (name, mimeType, base64) => ({ name, mimeType, buffer: Buffer.from(base64, 'base64') });

export const alphaPng = fixture('opacity.png', png,
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAYAAAB3AH1ZAAAAK0lEQVR4nGMUSXnIQAA4UChfj0+SiZDttAajDhh1wKgDRh0w6oBRB4w6AAAgkgJ4DeW/iAAAAABJRU5ErkJggg==');
export const apng = fixture('animated.png', png,
  'iVBORw0KGgoAAAANSUhEUgAAABcAAAARCAYAAAA2cze9AAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAXAAAAEQAAAAAAAAAAAAMAGQAA9CPRzwAAACFJREFUeJxj/M/A8J+BRoCJVgaPGj5q+Kjho4aPGk5XwwG4iQIgY3H1QwAAABpmY1RMAAAAAQAAABcAAAARAAAAAAAAAAAACQAyAAAR+Iq7AAAAJWZkQVQAAAACeJxjZPjP8J+BRoCJVgaPGj5q+Kjho4aPGk5XwwG3igIgrAGjeAAAAABJRU5ErkJggg==');
export const animatedWebp = fixture('animated.webp', webp,
  'UklGRoQAAABXRUJQVlA4WAoAAAACAAAAFgAAEAAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAABYAABAAAHgAAAJWUDhMDwAAAC8WAAQABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAABYAABAAALQAAABWUDhMDwAAAC8WAAQAB9D/iP4HIqL/AQA=');
export const turnedPng = fixture('orientation-7.png', png,
  'iVBORw0KGgoAAAANSUhEUgAAADgAAAAgCAIAAADIYSy/AAAAGmVYSWZNTQAqAAAACAABARIAAwAAAAEABwAAAAAAAHAQQN0AAABWSURBVHic7dBRCQAgEATRUyxxJQT7VxANYglLjB/CvADLsOVkBq1PfDIqP/mGoTRDaYbSDKUZSjOUZiit9dj46KoD3/zmUUNphtIMpRlKM5RmKM1Q2gVVYwRXHqosrgAAAABJRU5ErkJggg==');
export const mirroredWebp = fixture('orientation-2.webp', webp,
  'UklGRnwAAABXRUJQVlA4WAoAAAAIAAAANwAAHwAAVlA4TDsAAAAvN8AHAB8gECA6fPhPkKRDSEDY5P8jFwSBQJLG/kArzX9Qm0UGNW0bQSVZkkfyzd41ov8TIC5OpNmcCABFWElGGgAAAE1NACoAAAAIAAEBEgADAAAAAQACAAAAAAAA');
export const unturnedWebp = fixture('orientation-1.webp', webp,
  'UklGRnwAAABXRUJQVlA4WAoAAAAIAAAANwAAHwAAVlA4TDsAAAAvN8AHAB8gECA6fPhPkKRDSEDY5P8jFwSBQJLG/kArzX9Qm0UGNW0bQSVZkkfyzd41ov8TIC5OpNmcCABFWElGGgAAAE1NACoAAAAIAAEBEgADAAAAAQABAAAAAAAA');

// The eight-byte WebP EXIF value area holds the single orientation, padding
// and next-IFD offset. Keep the original fixtures reusable across conversions.
export function webpWithOrientation(value) {
  const buffer = Buffer.from(mirroredWebp.buffer);
  buffer.writeUInt16BE(value, buffer.length - 8);
  return { ...mirroredWebp, buffer };
}

export function profiledWebp(profile, { repeat = false, flags = 32 } = {}) {
  const original = mirroredWebp.buffer;
  const chunk = Buffer.alloc(8 + profile.length + profile.length % 2);
  chunk.write('ICCP');
  chunk.writeUInt32LE(profile.length, 4);
  chunk.set(profile, 8);
  const bytes = Buffer.concat([original.subarray(0, 30), chunk, ...(repeat ? [chunk] : []), original.subarray(30)]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes[20] |= flags;
  return { name: 'swatches.webp', mimeType: webp, buffer: bytes };
}
