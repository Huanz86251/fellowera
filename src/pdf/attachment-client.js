import { EngineError, EngineErrorCode } from '@embedpdf/engine-core';
import { cancellable } from './edit/session.js';
import { attachmentLimits, canReadAttachment, projectPdfAttachments } from './pdf-attachments.js';
import { pdfCopyByteLimit } from './pdf-copy-worker.js';
import { runPdfTask } from './pdf-task-client.js';

export function runAttachmentObjectTask(action, payload, signal) {
  return runPdfTask(() => new Worker(new URL('./pdf-attachments.worker.js', import.meta.url), { type: 'module' }),
    'The PDF attachment worker stopped.', action, payload, signal);
}

export async function loadNativeAttachments(doc, pages, signal) {
  const [files, pins] = await Promise.allSettled([
    cancellable(doc.attachments.list(), signal), cancellable(doc.annotations.list(), signal),
  ]);
  signal.throwIfAborted();
  return { rows: projectPdfAttachments(files.value?.attachments ?? [], pins.value?.annotations ?? [], pages),
    issues: [files, pins].flatMap((item) => item.status === 'rejected' ? [item.reason.message] : []) };
}

export async function downloadAttachmentData(doc, row, source, signal) {
  if (!canReadAttachment(row)) throw new Error('The attachment exceeds 64 MiB.');
  let bytes;
  if (row.kind === 'document') bytes = await cancellable(doc.attachments.download(row.ref), signal);
  else if (row.kind === 'pin') bytes = await cancellable(doc.page(row.ref.page).annotations.downloadResource(row.ref, 'file'), signal);
  else ({ bytes } = await runAttachmentObjectTask('read', { file: source, target: row }, signal));
  if (bytes.byteLength > attachmentLimits.file) throw new Error('The attachment exceeds 64 MiB after decoding.');
  return bytes;
}

export function attachmentAddOps(rows, page, rect) {
  if (page && (rows.length !== 1 || !rect)) throw new Error('Choose one file and a position on the page.');
  return rows.map(({ name, file, description }) => {
    const info = { name, ...(file.type && { mimeType: file.type }), ...(description && { description }) };
    return page ? {
      type: 'annotations.create', page: page.ref,
      data: { subtype: 'file-attachment', rect, icon: 'paperclip', color: '#287050', file: info, print: false },
      resources: { file },
    } : { type: 'attachments.create', file: info, resources: { file } };
  });
}

export async function addDocumentAttachments(editor, ops, expectedPages, signal) {
  const current = editor.document;
  try {
    return await cancellable(current.apply({ ops }), signal);
  } catch (error) {
    if (!EngineError.is(error, EngineErrorCode.Unknown) || error.message !== 'FPDFDoc_AddAttachment returned NULL') throw error;
    const { attachments } = await cancellable(current.attachments.list(), signal);
    if (attachments.length) throw error;

    const options = { mode: 'rewrite', snapshotByteLimit: pdfCopyByteLimit };
    const snapshot = await cancellable(current.download(options), signal);
    if (!snapshot.byteLength || snapshot.byteLength > pdfCopyByteLimit) throw error;
    const file = new Blob([snapshot], { type: 'application/pdf' });
    const { bytes: repaired } = await runAttachmentObjectTask('clear-legacy-empty-kids', { file }, signal);
    if (!repaired) throw error;

    const prepared = await editor.withDocument(repaired, async (copy) => {
      await cancellable(copy.apply({ ops }), signal);
      return cancellable(copy.download(options), signal);
    }, signal);
    if (!prepared.byteLength || prepared.byteLength > pdfCopyByteLimit) throw error;
    return editor.replace(prepared, { undoable: true, priorSize: snapshot.byteLength, expectedPages, operationSignal: signal,
      prepare: async (next, layout) => {
        const expected = new Set(ops.map(({ file }) => file.name));
        const { attachments } = await cancellable(next.attachments.list(), signal);
        if (attachments.length !== ops.length || attachments.some(({ ref }) => !expected.delete(ref.key)) || expected.size) throw error;
        return layout;
      },
    });
  }
}

export function attachmentRemoveOps(rows) {
  return rows.map(({ kind, ref }) => ({ type: kind === 'pin' ? 'annotations.delete' : 'attachments.delete', ref }));
}
