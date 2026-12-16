import { isPdf } from '../shared/io.js';
import { cancellable, createLocalPdfEngine, editBytes } from './edit/session.js';
import { openFormData } from './form-data-client.js';
import { nativeResponseData, responseData } from './form-responses.js';

export function createFormResponseReader(maxText) {
  let engine;

  async function read({ readCurrent, file }, password, signal) {
    signal.throwIfAborted();
    if (readCurrent) return readCurrent(signal);
    if (/\.(?:json|xfdf)$/iu.test(file.name)) {
      const { entries } = await openFormData({ file }, signal);
      return responseData(entries, maxText);
    }
    if (file.size > editBytes) return { issue: 'file-limit' };
    if (!await isPdf(file)) return { issue: 'format' };
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    engine ??= createLocalPdfEngine();
    const doc = await cancellable(engine.open({ kind: 'bytes', bytes }, password ? { password } : undefined), signal);
    try {
      const { passwordPrompt, state } = doc.security;
      if (passwordPrompt.state === 'required') return { issue: 'password', password: true, incorrect: Boolean(password) };
      const { permissions, encryption } = state;
      const copy = encryption.state === 'none' || permissions.openedAs === 'owner' || permissions.flags?.copy;
      if (!copy || !doc.security.allows('doc.text.copy')) {
        return { issue: 'restricted', password: passwordPrompt.state === 'optional' };
      }
      const { fields } = await cancellable(doc.forms.list(), signal);
      return nativeResponseData(fields, { maxText });
    } finally {
      await doc.close().catch(() => {});
    }
  }

  async function close() {
    await engine?.destroy();
  }

  return { read, close };
}
