import { containsCell, keyOf, spot } from './cells.js';
import { createWorksheetWorkerClient } from './locale-client.js';

export function createSheetPreviewClient(sourceEncoding) {
  const client = createWorksheetWorkerClient(new Worker(new URL('./sheet-preview.worker.js', import.meta.url), { type: 'module' }));
  if (!sourceEncoding) return client;
  return {
    ...client,
    call(action, payload, ...args) {
      return client.call(action, action === 'open' ? payload : { sourceEncoding, ...payload }, ...args);
    },
  };
}

// Drawing tables use a rectangular grid. Keep merge anchors and blank the
// covered slots, including when the anchor falls outside the chosen window.
export async function readWorksheetTableWindow(client, request) {
  const { merges, clipped, ...preview } = await client.call('window', { ...request, includeMerges: true });
  const visible = clipped?.filter(([key]) => {
    const { row, col } = spot(key);
    return !merges?.some((merge) => containsCell(merge, row, col) &&
      (merge.anchor === false || row !== merge.top || col !== merge.left));
  });
  if (visible?.length) preview.clipped = visible;
  return preview;
}

// Keep the window origin for refresh and map compact table indices back to the
// physical cells when expanding clipped text on export.
export function visibleWorksheetTable(page) {
  const { cells, hiddenRows, hiddenColumns, clipped, ...table } = page;
  if (!hiddenRows?.length && !hiddenColumns?.length) return page;
  const rows = cells.map((_, r) => r).filter((r) => !hiddenRows?.includes(r));
  const columns = cells[0].map((_, c) => c).filter((c) => !hiddenColumns?.includes(c));
  if (!rows.length || !columns.length) return null;
  if (hiddenRows?.length) table.sourceRows = rows;
  if (hiddenColumns?.length) table.sourceColumns = columns;
  table.cells = rows.map((r) => columns.map((c) => cells[r][c]));
  for (const [key, length, total] of clipped ?? []) {
    const { row, col } = spot(key);
    const r = rows.indexOf(row), c = columns.indexOf(col);
    if (r >= 0 && c >= 0) (table.clipped ??= []).push([keyOf(r, c), length, total]);
  }
  return table;
}

export async function withSheetPreview(asset, signal, read) {
  signal.throwIfAborted();
  const file = asset.blob instanceof File ? asset.blob : new File([asset.blob], asset.name, { type: asset.blob.type });
  const client = createSheetPreviewClient();
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const sheets = await client.call('open', { file });
    signal.throwIfAborted();
    return await read(client, sheets);
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
  }
}
