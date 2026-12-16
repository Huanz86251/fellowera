export async function readerPdfTool(page, title, { touch = false, chinese = false } = {}) {
  const trigger = page.getByRole('button', { name: chinese ? '查找 PDF 工具' : 'Find PDF tools', exact: true });
  await trigger[touch ? 'tap' : 'click']();
  const finder = page.getByRole('dialog', { name: chinese ? '查找 PDF 工具' : 'Find a PDF tool', exact: true });
  await finder.getByRole('combobox').fill(title);
  return finder.getByRole('option', { name: title });
}

export async function editorPdfTool(page, title, { touch = false } = {}) {
  const toolbar = page.locator('.edit-tools-bar');
  await toolbar.waitFor();
  const shortcut = page.locator('.edit-desktop-tools').getByRole('button', { name: title, exact: true });
  if (await shortcut.isVisible()) return shortcut;
  const action = toolbar.getByRole('button', { name: title, exact: true });
  if (!await action.isVisible()) await toolbar.locator('.edit-tools-toggle')[touch ? 'tap' : 'click']();
  return action;
}

export function unexpectedPdfRequests(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const account = process.env.STRATA_PUBLIC_RELEASE === '1' && process.env.FELLOWERA_PUBLIC_ACCOUNT === '1' &&
    process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN;
  const session = account && new URL('/api/latex/auth/session?include=account-profile', account).href;
  const unexpected = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!['https:', 'http:'].includes(url.protocol)) return;
    const readsLocalOrSession = request.method() === 'GET' &&
      (url.origin === origin || (url.href === session && request.resourceType() === 'fetch'));
    if (!readsLocalOrSession) unexpected.push(url.href);
  });
  return unexpected;
}
