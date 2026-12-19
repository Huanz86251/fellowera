// Keep each compressed part under Cloudflare's 25 MiB static asset limit,
// even for incompressible data. Bump this directory when changing the layout.
export const officeVersion = '2.7.2';
export const officeRoot = '/engines/office/' + officeVersion + '/';
export const partSize = 16 * 1024 * 1024;
export const archives = [
  { name: 'soffice.wasm', bytes: 147416331, mime: 'application/wasm' },
  { name: 'soffice.data', bytes: 99735918, mime: 'application/octet-stream' },
];
export function parts({ name, bytes }) {
  return Array.from({ length: Math.ceil(bytes / partSize) }, (_, index) => ({
    file: name + '-' + index + '.bin', start: index * partSize, length: Math.min(partSize, bytes - index * partSize),
  }));
}
