// LibreOffice already includes Latin, Arabic, Hebrew and several other faces.
// Always load the same fallback set on demand, so requests never reveal the
// scripts, font names or any other contents of a particular document.
const officeFallbacks = [
  ['NotoSansCJKsc-Regular.otf', 'sha256-LHYlT2/Def3fzgp+hPtThbsTXT45kpT27rZoDQNlt0s='],
  ['NotoSansBengali-Regular.ttf', 'sha256-m7NbNUeCnsxCBBtgF+h/1MXx2h7c0A9ZFxd3BQ80YBg='],
  ['NotoSansDevanagari-Regular.ttf', 'sha256-eaRwNlzLIQ+jx9jY/y4AXvnZg8/QZ/c1oMr34VBwyp8='],
  ['NotoSansEthiopic-Regular.ttf', 'sha256-WLxDsGKWGzjuRXV9LnTmqZGhIBGqA5n7AwBKxDLlyFI='],
  ['NotoSansGujarati-Regular.ttf', 'sha256-RGijokUWgxh0+0qGe3YKIiV5RFhOR40yqX48TUv8ZAA='],
  ['NotoSansGurmukhi-Regular.ttf', 'sha256-Hblg/29Qapj1s+znj1Rhg4jGGH5+34zu5atjOJwNs6s='],
  ['NotoSansKannada-Regular.ttf', 'sha256-iSuEGwuHyjwnAr3HjTAxyCIPU+j19JbsXjfM8MoD3fc='],
  ['NotoSansKhmer-Regular.ttf', 'sha256-vJpeKvzuJJhJ5Amqvm4iMwxHm4eOo+Wb9efIRILX7lM='],
  ['NotoSansMalayalam-Regular.ttf', 'sha256-VDP0pkK0MlqhaaVcTGuNHEpFxOCLzZy+coiCKXCajy0='],
  ['NotoSansMyanmar-Regular.ttf', 'sha256-P+mkurwSCBrcl54DE0M+bshbs60GloHCPujY6ouRMys='],
  ['NotoSansOriya-Regular.ttf', 'sha256-IHUYN6jKydDmEP/fkcQ9M5HismfKLK0H9uOGZ5hDY2k='],
  ['NotoSansSinhala-Regular.ttf', 'sha256-Mfg+7HJKJ3edFDSvyEvqvuI5wP933I0Evun0nGCyP90='],
  ['NotoSansTamil-Regular.ttf', 'sha256-p7t/kvFlR5ry8FVsT9Zpt0xZWfRk9gPhg4m1MvTQenE='],
  ['NotoSansTelugu-Regular.ttf', 'sha256-yzFlBxEhsegMVaBB0MH3mzu8aOSw6rN7DYgZWN/D7Xo='],
  ['NotoSansThai-Regular.ttf', 'sha256-371e0PHmjDy8UaoI9kbRqw5o58TOq3CmnkZSJf9wH5M='],
];

export async function loadOfficeFonts({ signal } = {}) {
  signal?.throwIfAborted();
  return Promise.all(officeFallbacks.map(async ([filename, integrity]) => {
    const response = await fetch('./engines/pdf-edit/' + filename, {
      mode: 'same-origin', credentials: 'omit', redirect: 'error', integrity, signal,
    });
    if (!response.ok) throw new Error('Could not load the local Office fonts.');
    const data = new Uint8Array(await response.arrayBuffer());
    signal?.throwIfAborted();
    return { filename, data };
  }));
}
