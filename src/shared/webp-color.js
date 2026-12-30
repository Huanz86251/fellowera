// Reuse the qcms build shipped with PDF.js. Only ICC-tagged WebP files need
// it. Cache the compiled code, never the profile, pixels or instance memory.
let modulePromise;
async function compileQcms() {
  if (import.meta.url.startsWith('file:') && globalThis.process?.getBuiltinModule) {
    const file = new URL(import.meta.resolve('pdfjs-dist/wasm/qcms_bg.wasm'));
    return WebAssembly.compile(await globalThis.process.getBuiltinModule('fs/promises').readFile(file));
  }
  const { default: url } = await import('pdfjs-dist/wasm/qcms_bg.wasm?url&no-inline');
  const response = await fetch(url);
  if (!response.ok) throw new Error('The local color reader is unavailable.');
  return WebAssembly.compile(await response.arrayBuffer());
}

// The locked PDF.js build exposes RGB8 input and returns packed RGB through
// a wasm-bindgen callback. Keep alpha outside qcms, including on partial rows.
function converter(module, profile) {
  let wasm, output;
  const imports = {};
  for (const { name } of WebAssembly.Module.imports(module)) {
    if (name.startsWith('__wbg_copy_result_')) {
      imports[name] = (offset, size) => {
        if (!output || output.length !== size) throw new Error('Unexpected color output.');
        output.set(new Uint8Array(wasm.memory.buffer, offset, size));
        output = null;
      };
    } else if (name.startsWith('__wbg___wbindgen_throw_')) {
      imports[name] = () => { throw new Error('Could not convert WebP colors.'); };
    } else if (name === '__wbindgen_init_externref_table') {
      imports[name] = () => {
        const table = wasm.__wbindgen_externrefs;
        const start = table.grow(4);
        [undefined, null, true, false].forEach((value, index) => table.set(start + index, value));
      };
    }
  }
  wasm = new WebAssembly.Instance(module, { './qcms_bg.js': imports }).exports;
  wasm.__wbindgen_start();
  function transfer(data) {
    const at = wasm.__wbindgen_malloc(data.length, 1);
    new Uint8Array(wasm.memory.buffer, at, data.length).set(data);
    return at;
  }
  // RGB8, perceptual intent. Exceptions during setup retain the native decoder.
  let handle = wasm.qcms_transformer_from_memory(transfer(profile), profile.length, 0, 0);
  if (!handle) return;
  return (context, width, height) => {
    if (!handle) throw new Error('The WebP profile was already applied.');
    const rows = Math.max(1, Math.floor(65536 / width));
    const scratch = new Uint8Array(Math.min(rows, height) * width * 3);
    try {
      for (let y = 0; y < height; y += rows) {
        const strip = context.getImageData(0, y, width, Math.min(rows, height - y));
        const { data } = strip;
        const rgb = scratch.subarray(0, data.length / 4 * 3);
        for (let i = 0, j = 0; i < data.length; i += 4) {
          rgb[j++] = data[i];
          rgb[j++] = data[i + 1];
          rgb[j++] = data[i + 2];
        }
        output = rgb;
        wasm.qcms_convert_array(handle, transfer(rgb), rgb.length, false);
        if (output) throw new Error('Missing color output.');
        for (let i = 0, j = 0; i < data.length; i += 4) {
          data[i] = rgb[j++];
          data[i + 1] = rgb[j++];
          data[i + 2] = rgb[j++];
        }
        context.putImageData(strip, 0, y);
      }
    } finally {
      wasm.qcms_drop_transformer(handle);
      handle = 0;
    }
  };
}

export async function webpColor(file, signal) {
  // RFC 9649 allows metadata before ICCP, but the profile must precede
  // image data. Keep animation and ambiguous layouts on the native path.
  const header = new DataView(await file.slice(0, 30).arrayBuffer());
  if (header.byteLength < 30 || header.getUint32(4, true) + 8 !== file.size ||
    header.getUint32(16, true) !== 10 || header.getUint8(20) & 2) return;
  let at = 30, profile, image = false;
  for (let count = 1; count < 64 && at + 8 <= file.size; count++) {
    signal?.throwIfAborted();
    const chunk = new DataView(await file.slice(at, at + 8).arrayBuffer());
    const type = String.fromCharCode(...new Uint8Array(chunk.buffer, 0, 4));
    const size = chunk.getUint32(4, true);
    const end = at + 8 + size + size % 2;
    if (type === 'ANIM' || type === 'ANMF' || type === 'VP8X') return;
    if (type === 'ALPH' && (!profile || image)) return;
    if (type === 'VP8 ' || type === 'VP8L') {
      if (!profile || image || !size) return;
      image = true;
    }
    if (type === 'ICCP') {
      if (profile || size < 132 || size > 1_048_576 || end + 8 > file.size) return;
      profile = { start: at, end, size };
    }
    at = end;
  }
  if (!image || at !== file.size) return;
  const { start, end, size } = profile;
  const bytes = await file.slice(start + 8, start + 8 + size).arrayBuffer();
  const icc = new DataView(bytes);
  // Match the declared size, RGB input space and the ICC 'acsp' signature.
  if (icc.getUint32(0) !== size || icc.getUint32(16) !== 0x52474220 || icc.getUint32(36) !== 0x61637370) return;
  signal?.throwIfAborted();
  let correct;
  try {
    modulePromise ??= compileQcms().catch(error => {
      modulePromise = undefined;
      throw error;
    });
    correct = converter(await modulePromise, new Uint8Array(bytes));
  } catch { return; }
  if (!correct) return;
  // Suppress native profile handling only in the temporary decode input.
  // Otherwise a browser that already handles ICCP would convert twice.
  header.setUint32(4, file.size - (end - start) - 8, true);
  header.setUint8(20, header.getUint8(20) & ~32);
  return { correct, source: new Blob([header.buffer, file.slice(30, start), file.slice(end)], { type: 'image/webp' }) };
}
