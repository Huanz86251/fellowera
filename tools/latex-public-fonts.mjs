import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { create } from 'fontkit';
import { copyFile, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chineseAcademicFontReference, chineseTemplateFontAssets, publicFontAssets, publicFontVersion, publicFontVersions } from '../src/latex/publicFont.js';

export const publicFontDirectory = 'engines/latex/fonts';
const assetPrefix = publicFontDirectory + '/';
const runtimeFonts = publicFontVersions.flatMap(reference => publicFontVersion(reference).assets)
  .filter(({ source }) => source.startsWith(assetPrefix));
export const runtimePublicFontAssets = new Map([...runtimeFonts, ...chineseTemplateFontAssets].map(asset => [asset.source, asset]));
export const bundledPublicFontSources = new Set(chineseTemplateFontAssets.map(({ source }) => source));

// Embed just the common character map in the XeLaTeX worker. Never infer coverage
// from a Unicode block, and never require the font parser in the user's browser.
export function chineseTemplateCoverage(publicRoot) {
  const maps = chineseTemplateFontAssets.filter(asset => !asset.text).map(asset => {
    const bytes = readFileSync(path.join(publicRoot, asset.source));
    if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new Error('Unexpected font: ' + asset.source);
    return new Set(create(bytes).characterSet);
  });
  const bits = Buffer.alloc(0x10000 / 8);
  for (const point of maps[0]) {
    if (point < 0x10000 && maps.every(map => map.has(point))) bits[point >> 3] |= 1 << (point & 7);
  }
  return bits.toString('base64');
}

const notoCjk = 'https://raw.githubusercontent.com/notofonts/noto-cjk/';
const upstreamFaces = new Map([
  [`${assetPrefix}${chineseAcademicFontReference}/NotoSerifCJKsc-Regular.otf`,
    notoCjk + '9b0f1436e455d902de067a2501422e5dc71ad16b/Serif/OTF/SimplifiedChinese/NotoSerifCJKsc-Regular.otf'],
  [`${assetPrefix}${chineseAcademicFontReference}/NotoSansCJKsc-Bold.otf`,
    notoCjk + '523d033d6cb47f4a80c58a35753646f5c3608a78/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Bold.otf'],
]);

async function matchesAsset(file, { size, sha256 }) {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size !== size) return false;
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(file)) hash.update(bytes);
    return hash.digest('hex') === sha256;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function installAsset(target, asset, write) {
  const directory = path.dirname(target);
  await mkdir(directory, { recursive: true });
  const temporary = await mkdtemp(path.join(directory, '.font-'));
  try {
    const pending = path.join(temporary, path.basename(target));
    await write(pending);
    if (!await matchesAsset(pending, asset)) throw new Error('The font asset does not match its version pin: ' + asset.source);
    await rename(pending, target);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function preparePublicFonts(root, runtime, download) {
  // Both pinned faces' upstream OFL files match the committed Noto Sans CJK SC notice.
  const license = path.join(root, 'public', publicFontAssets.find(({ text }) => text).source);
  for (const asset of runtimeFonts) {
    const { source } = asset;
    const target = path.join(runtime, source);
    if (await matchesAsset(target, asset)) continue;
    if (asset.text) await installAsset(target, asset, pending => copyFile(license, pending));
    else {
      const url = upstreamFaces.get(source);
      if (!url) throw new Error('Missing the upstream source for the pinned font ' + source);
      await installAsset(target, asset, pending => download(url, pending, asset.sha256));
    }
  }
}

export async function unavailablePublicFonts(runtime, bundledRoot = fileURLToPath(new URL('../public/', import.meta.url))) {
  const results = await Promise.all([...runtimePublicFontAssets.values()].map(async asset => {
    const directory = bundledPublicFontSources.has(asset.source) ? bundledRoot : runtime;
    return await matchesAsset(path.join(directory, asset.source), asset) ? null : asset.source;
  }));
  return results.filter(Boolean);
}

export async function publishPublicFonts(runtime, output) {
  for (const asset of runtimeFonts) {
    const { source } = asset;
    await installAsset(path.join(output, source), asset, pending => copyFile(path.join(runtime, source), pending));
  }
}
