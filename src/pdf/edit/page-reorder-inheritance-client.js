import { createWorkerClient } from '../../data/client.js';
import { qpdfRuntimeUrl } from '../qpdf-runtime.js';
import { cancellable, pageKey } from './session.js';

async function withPageReorderWorker(signal, task) {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./page-reorder-inheritance.worker.js', import.meta.url), { type: 'module' });
  const client = createWorkerClient(worker);
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await task(client);
    signal.throwIfAborted();
    return result;
  } finally { signal.removeEventListener('abort', stop); stop(); }
}

export async function copyMayChangeParent(file, signal) {
  const { multiple } = await withPageReorderWorker(signal, (client) => client.call('inspect-copy', { file }));
  return multiple;
}

export async function withPageInsertion(signal, task) {
  return withPageReorderWorker(signal, (client) => task(async (bytes) =>
    (await client.call('prepare-insertion', { bytes }, undefined, [bytes.buffer])).bytes));
}

async function prepare(file, refs, signal) {
  const { bytes } = await withPageReorderWorker(signal, (client) =>
    client.call('prepare', { file, moving: refs.map(({ objectNumber }) => objectNumber) }));
  return bytes;
}

function movedOrder(pages, refs, position) {
  const byRef = new Map(pages.map((page) => [pageKey(page.ref), page]));
  const moving = refs.map((ref) => byRef.get(pageKey(ref)));
  const selected = new Set(moving);
  const remaining = pages.filter((page) => !selected.has(page));
  const anchor = remaining.indexOf(byRef.get(pageKey(position.before ?? position.after)));
  const index = position === 'end' ? remaining.length : position === 'start' ? 0 : anchor + Number(Boolean(position.after));
  if (moving.some((page) => !page) || typeof position !== 'string' && anchor < 0) {
    throw new Error('The pages selected for the move have changed.');
  }
  return [...remaining.slice(0, index), ...moving, ...remaining.slice(index)];
}

const geometry = (page) => JSON.stringify([page.rotation, page.size, page.boxes, page.userUnit]);

function verifyLayout(layout, expected) {
  if (layout.pages.length !== expected.length || layout.pages.some((page, index) =>
    pageKey(page.ref) !== pageKey(expected[index].ref) || geometry(page) !== geometry(expected[index]))) {
    throw new Error('The moved pages did not retain their original geometry.');
  }
}

export async function reorderWithPageInheritance(editor, current, { file, loadWorkingCopy, refs, position, signal }) {
  let bytes;
  try { bytes = await prepare(file, refs, signal); }
  catch (issue) {
    if (!loadWorkingCopy || signal.aborted || issue.name !== 'DataError') throw issue;
    file = await loadWorkingCopy();
    bytes = await prepare(file, refs, signal) ?? new Uint8Array(await file.arrayBuffer());
  }
  if (!bytes) return cancellable(current.pages.reorder(refs, position), signal);
  const { pages } = await cancellable(current.pages.list(), signal);
  const expected = movedOrder(pages, refs, position);
  return editor.replace(bytes, { undoable: true, priorSize: file.size, expectedPages: pages.length, operationSignal: signal,
    async prepare(copy) {
      const { layout } = await cancellable(copy.pages.reorder(refs, position), signal);
      verifyLayout(layout, expected);
      return layout;
    },
  });
}

export async function reorderProtectedWithPageInheritance(editor, current, { file, password, refs, position, signal }) {
  if (!current.security.allows('doc.pages.assemble')) throw new Error('The PDF does not permit page assembly.');
  const { pages } = await cancellable(current.pages.list(), signal);
  const expected = movedOrder(pages, refs, position);
  const ids = (order) => order.map(({ ref }) => ref.objectNumber);
  const moved = await withPageReorderWorker(signal, async (client) => {
    const { bytes } = await client.call('prepare-protected', {
      file, password, pageOrder: ids(pages), moving: refs.map(({ objectNumber }) => objectNumber), engine: qpdfRuntimeUrl(),
    });
    const output = await editor.withDocument(bytes, async (copy) => {
      const { layout } = await cancellable(copy.pages.reorder(refs, position), signal);
      verifyLayout(layout, expected);
      return cancellable(copy.download({ mode: 'rewrite' }), signal);
    }, signal);
    return client.call('verify-protected', { bytes: output, pageOrder: ids(expected) }, undefined, [output.buffer]);
  });
  return editor.replace(moved.bytes, { undoable: true, priorSize: file.size, expectedPages: pages.length, operationSignal: signal,
    prepare(_copy, layout) {
      verifyLayout(layout, expected);
      return layout;
    },
  });
}
