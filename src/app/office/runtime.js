// Keep each compressed part under Cloudflare's 25 MiB static asset limit,
// even for incompressible data. Bump this directory when changing the layout.
export const officeVersion = '2.7.2';
export const officeRoot = '/engines/office/' + officeVersion + '/';
export const partSize = 16 * 1024 * 1024;
// Gzip sizes for the pinned release, used before response headers arrive.
// Count the packed chunks as read, never the much larger unpacked files.
export const archives = [
  { name: 'soffice.wasm', bytes: 147416331, mime: 'application/wasm',
    packed: [4684050, 5155282, 5179160, 5297958, 4996222, 5123036, 7691608, 7132440, 4515182] },
  { name: 'soffice.data', bytes: 99735918, mime: 'application/octet-stream',
    packed: [3287329, 694352, 5825955, 7694460, 5153917, 6214832] },
];
export function parts({ name, bytes, packed }) {
  return Array.from({ length: Math.ceil(bytes / partSize) }, (_, index) => ({
    file: name + '-' + index + '.bin', packed: packed[index], start: index * partSize, length: Math.min(partSize, bytes - index * partSize),
  }));
}
