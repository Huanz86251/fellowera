// Keep each compressed part under Cloudflare's 25 MiB static asset limit,
// even for incompressible data. Bump this directory when changing the layout.
export const officeVersion = '2.7.2';
export const officeRoot = '/engines/office/' + officeVersion + '/';
export const partSize = 16 * 1024 * 1024;
// Gzip sizes for the pinned release, used before response headers arrive.
// Pin decoded parts so a valid gzip from another position cannot be used.
// A different gzip compressor may change packed sizes without changing the data.
export const archives = [
  { name: 'soffice.wasm', bytes: 147416331, mime: 'application/wasm',
    sha256: [
      'd4baae66755435bc73f3abd8a512bc000eaa0c892cd5acc8a1f4fd37dcb920c9',
      'fc1578ec4b32a5790b050cc4f36c95a0c3d21e7fb75bbcee4bcaf1e619bcc5af',
      '6aa3df4fd4e19af06091e1be3e93bf76d4b4d684781fd8d19503b686ed6703ff',
      '6dfd48daf4610fb4adc386983ec9d2e396de171fe045ae8b71c7a2eafa490546',
      '5167374a95d04b0e17d5483e5e10be14f45ce28eb35e4e2a53dfa342d53bf35c',
      'a7dcb7316ebfc6b4caaf6b9ddd4131f17519315178ecf02872c809038e6a2291',
      '4b15a4dbd92b451b21f8073dcf65834e836fc26e3e91b7f1ed4b12e9f16c7831',
      '6fb61ef65c2f4b916e375fb169bb3319b7d74c9fcb89ecbfbea9db52b3a1b61c',
      '26390ab04f6b5015478814a9c3dc16c6159761a658bd75d5e5d542e4f68f4ad9',
    ],
    packed: [4684050, 5155282, 5179160, 5297958, 4996222, 5123036, 7691608, 7132440, 4515182] },
  { name: 'soffice.data', bytes: 99735918, mime: 'application/octet-stream',
    sha256: [
      '2c3027e8af8f0214676e54f8134e0b2bb20d796b19b735b27f74c4b927658027',
      '4bd58d3ea6207821f06704941ecf7dae9d92f193b52abc7aae5cbb017c5b4dc6',
      'ab9458ee3921e0f0eecb031268c0e88d6266a4f452c9fbd97f3a756dfa48e894',
      'd19af6c05a1483aa0b199c6320d18235bad8b5e312fb34dfd1a6942600f4ce8d',
      'dfd5ff2a19a883b30de6c6cea6c8184dadc1c743478eafc0f5c95ed1e3f7f139',
      '1d423657fc6ef5c10ddb47127916fc55675609aa8ac33f375b8e6e118fb7c272',
    ],
    packed: [3287329, 694352, 5825955, 7694460, 5153917, 6214832] },
];
export function parts({ name, bytes, packed, sha256 }) {
  return Array.from({ length: Math.ceil(bytes / partSize) }, (_, index) => ({
    file: name + '-' + index + '.bin', packed: packed[index], sha256: sha256[index],
    start: index * partSize, length: Math.min(partSize, bytes - index * partSize),
  }));
}

// A failed body can come from a long-lived HTTP cache. Refresh only that
// static file once. Preserve the caller's integrity check and deadline.
export async function readOfficeAsset(url, { signal, integrity }, read) {
  const options = { signal, credentials: 'omit', mode: 'same-origin', redirect: 'error' };
  if (integrity) options.integrity = integrity;
  async function attempt(refresh) {
    signal?.throwIfAborted();
    let response;
    try {
      response = await fetch(url, refresh ? { ...options, cache: 'reload' } : options);
      if (!response.ok || !response.body) throw new Error('Could not load the local Office fonts or converter.');
      const result = await read(response);
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (refresh || (response && !response.ok)) throw error;
      return attempt(true);
    }
  }
  return attempt(false);
}
