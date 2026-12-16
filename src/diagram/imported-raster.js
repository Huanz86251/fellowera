import { prepareImage } from './media.js';
import { storageBudget } from './project-file.js';
import { decodeSourceBase64, sourceIssue } from './source-xml.js';

export function embeddedRasterAssets(signal) {
  const images = new Map(), assets = new Map();
  let bytes = 0;
  async function image(id, raw) {
    if (images.has(id)) return images.get(id);
    const source = typeof raw === 'string' && raw.match(/^data:(image\/(?:png|jpeg|gif|webp|bmp|avif));base64,([A-Za-z0-9+/=\s]+)$/i);
    let asset;
    try {
      if (source) asset = await prepareImage(new File([decodeSourceBase64(source[2])], 'scene-image.' + source[1].split('/')[1],
        { type: source[1].toLowerCase() }), signal);
    } catch { signal.throwIfAborted(); }
    if (asset) {
      bytes += asset.blob.size;
      if (bytes > storageBudget) throw sourceIssue('size');
      assets.set(asset.id, asset);
    }
    images.set(id, asset);
    return asset;
  }
  return { assets, image };
}

