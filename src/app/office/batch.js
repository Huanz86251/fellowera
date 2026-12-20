// Decimal units match the size labels shown beside each file.
export const officeBatchLimits = { files: 20, bytes: 200_000_000 };

export function withinOfficeBatch(files) {
  return files.length <= officeBatchLimits.files &&
    files.reduce((size, file) => size + file.size, 0) <= officeBatchLimits.bytes;
}
