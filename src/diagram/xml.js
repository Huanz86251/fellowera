const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

export function xmlText(value) {
  // XML 1.0 excludes controls other than whitespace and unpaired UTF-16 surrogates.
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\ud800-\udfff]/gu, '\ufffd')
    .replace(/[&<>"']/g, (character) => entities[character]);
}

export function xmlAttribute(value) {
  return xmlText(value).replace(/[\t\r\n]/g, (character) => `&#${character.charCodeAt(0)};`);
}
