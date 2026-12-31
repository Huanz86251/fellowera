import { readOfficeAsset } from './runtime.js';

// LibreOffice already includes Latin, Arabic, Hebrew and several other faces.
// Always load the same fallback set on demand, so requests never reveal the
// scripts, font names or any other contents of a particular document.
const officeFallbacks = [
  ['NotoSansCJKsc-Regular.otf', 'sha256-LHYlT2/Def3fzgp+hPtThbsTXT45kpT27rZoDQNlt0s=', 16437364],
  ['NotoSansBengali-Regular.ttf', 'sha256-m7NbNUeCnsxCBBtgF+h/1MXx2h7c0A9ZFxd3BQ80YBg=', 201964],
  ['NotoSansDevanagari-Regular.ttf', 'sha256-eaRwNlzLIQ+jx9jY/y4AXvnZg8/QZ/c1oMr34VBwyp8=', 229336],
  ['NotoSansEthiopic-Regular.ttf', 'sha256-WLxDsGKWGzjuRXV9LnTmqZGhIBGqA5n7AwBKxDLlyFI=', 343168],
  ['NotoSansGujarati-Regular.ttf', 'sha256-RGijokUWgxh0+0qGe3YKIiV5RFhOR40yqX48TUv8ZAA=', 205124],
  ['NotoSansGurmukhi-Regular.ttf', 'sha256-Hblg/29Qapj1s+znj1Rhg4jGGH5+34zu5atjOJwNs6s=', 52852],
  ['NotoSansKannada-Regular.ttf', 'sha256-iSuEGwuHyjwnAr3HjTAxyCIPU+j19JbsXjfM8MoD3fc=', 152168],
  ['NotoSansKhmer-Regular.ttf', 'sha256-vJpeKvzuJJhJ5Amqvm4iMwxHm4eOo+Wb9efIRILX7lM=', 113376],
  ['NotoSansMalayalam-Regular.ttf', 'sha256-VDP0pkK0MlqhaaVcTGuNHEpFxOCLzZy+coiCKXCajy0=', 110568],
  ['NotoSansMyanmar-Regular.ttf', 'sha256-P+mkurwSCBrcl54DE0M+bshbs60GloHCPujY6ouRMys=', 196608],
  ['NotoSansOriya-Regular.ttf', 'sha256-IHUYN6jKydDmEP/fkcQ9M5HismfKLK0H9uOGZ5hDY2k=', 95800],
  ['NotoSansSinhala-Regular.ttf', 'sha256-Mfg+7HJKJ3edFDSvyEvqvuI5wP933I0Evun0nGCyP90=', 307684],
  ['NotoSansTamil-Regular.ttf', 'sha256-p7t/kvFlR5ry8FVsT9Zpt0xZWfRk9gPhg4m1MvTQenE=', 72608],
  ['NotoSansTelugu-Regular.ttf', 'sha256-yzFlBxEhsegMVaBB0MH3mzu8aOSw6rN7DYgZWN/D7Xo=', 194732],
  ['NotoSansThai-Regular.ttf', 'sha256-371e0PHmjDy8UaoI9kbRqw5o58TOq3CmnkZSJf9wH5M=', 37744],
  // Keep symbols on a single face. Splitting a mixed line across fallback
  // families can swap glyph positions in the Office PDF exporter.
  ['FellowEraSymbols-Regular.ttf', 'sha256-CIWsR4NWPc/oogphVTvNiE096NghjuWcJAkz2b+12QE=', 1494644, 'office-fonts'],
];

export const officeFontFiles = officeFallbacks.map(([name, integrity, bytes, folder = 'pdf-edit']) => ({
  name, integrity, bytes, url: './engines/' + folder + '/' + name,
}));

export async function loadOfficeFonts({ signal, transfer } = {}) {
  signal?.throwIfAborted();
  return Promise.all(officeFontFiles.map(async ({ name: filename, integrity, url }) => {
    transfer?.start(filename);
    const data = await readOfficeAsset(url, { signal, integrity }, async response => {
      const body = transfer ? new Response(transfer.stream(filename, response)) : response;
      return new Uint8Array(await body.arrayBuffer());
    });
    transfer?.finish(filename);
    signal?.throwIfAborted();
    return { filename, data };
  }));
}
