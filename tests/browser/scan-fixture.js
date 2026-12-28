export async function rasterTextPages(page, pages, { bodySize = 40 } = {}) {
  const pngs = await page.evaluate(async ({ entries, bodySize }) => {
    const font = new FontFace('ScanFixture', 'url(' + new URL('engines/pdf-edit/NotoSansCJKsc-Regular.otf', document.baseURI) + ')');
    document.fonts.add(await font.load());
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 1220;
    const ctx = canvas.getContext('2d');
    return entries.map((lines) => {
      ctx.fillStyle = '#f9f7ee';
      ctx.fillRect(0, 0, 900, 1220);
      ctx.fillStyle = '#eff2eb';
      ctx.fillRect(65, 56, 770, 178);
      ctx.fillStyle = '#202920';
      ctx.font = '54px ScanFixture';
      ctx.fillText(lines[0], 91, 162);
      ctx.font = bodySize + 'px ScanFixture';
      lines.slice(1).forEach((line, index) => ctx.fillText(line, 91, 335 + 123 * index));
      return canvas.toDataURL('image/png').split(',')[1];
    });
  }, { entries: pages, bodySize });
  return pngs.map((image) => Buffer.from(image, 'base64'));
}
