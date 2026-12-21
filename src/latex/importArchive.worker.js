import { openProjectArchive } from './archive.js';
import { cacheArchivedPublicFonts } from './publicFont.js';

self.onmessage = async ({ data: { file, options, root } }) => {
  try {
    const archive = await openProjectArchive(file, {
      ...options,
      onProgress: progress => self.postMessage({ progress }),
      onPublicFontAssets: assets => cacheArchivedPublicFonts(assets, { root }),
    });
    const buffers = new Set();
    for (const data of Object.values(archive.files)) {
      if (data instanceof Uint8Array) buffers.add(data.buffer);
    }
    self.postMessage({ archive }, [...buffers]);
  } catch (error) {
    // Native Error structured cloning does not preserve encoding recovery hints.
    self.postMessage({ failure: { message: error.message, ...error } });
  }
};
