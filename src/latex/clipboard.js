export function clipboardFragment(html) {
  // A template has no browsing context. Never attach pasted markup to the page.
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

export function readClipboard(data) {
  return {
    text: data?.getData('text/plain') ?? '',
    html: data?.getData('text/html') ?? '',
    markdown: data?.getData('text/markdown') ?? '',
  };
}
