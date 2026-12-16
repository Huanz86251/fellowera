import { pageImportBatchLimit } from './edit/page-import.js';
import { createPhotoSources } from './photo-pdf-client.js';

export async function prepareMixedPageSources(sources, options, signal, progress) {
  const inputs = sources.map((row) => row.worksheet ? { ...row, file: row.worksheet.file } : row);
  const photos = inputs.filter(({ photo }) => photo);
  const prepared = new Map();
  let bytes = inputs.reduce((total, row) => total + (row.photo ? 0 : row.file.size), 0);
  if (bytes > pageImportBatchLimit) throw new Error('The prepared files exceed 128 MiB. Choose fewer files or a smaller worksheet range.');
  if (!photos.length) return inputs;
  await createPhotoSources(photos, { ...options, bookmarks: false }, signal, progress, ({ id, file, total }, output) => {
    if (output.photoNames.length !== total) throw new Error(`${file.name}: The generated page count changed. Review its page breaks.`);
    bytes += output.blob.size;
    if (bytes > pageImportBatchLimit) throw new Error('The prepared files exceed 128 MiB. Use smaller image quality or choose fewer files.');
    prepared.set(id, new File([output.blob], file.name, { type: 'application/pdf' }));
  });
  return inputs.map((row) => row.photo ? { ...row, file: prepared.get(row.id) } : row);
}
