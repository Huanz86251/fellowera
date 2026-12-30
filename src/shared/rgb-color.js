// Reuse the qcms build shipped with PDF.js. Only ICC-tagged RGB images need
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
      imports[name] = () => { throw new Error('Could not convert RGB colors.'); };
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
  // TIFF already supplies straight RGBA. Correct it in place before the
  // canvas premultiplies alpha. Browser-decoded WebP uses canvas strips.
  return (source, width, height) => {
    const pixels = source instanceof Uint8ClampedArray;
    if (!handle) throw new Error('The RGB profile was already applied.');
    const rows = Math.max(1, Math.floor(65536 / width));
    const scratch = new Uint8Array(Math.min(rows, height) * width * 3);
    try {
      for (let y = 0; y < height; y += rows) {
        const strip = pixels ? null : source.getImageData(0, y, width, Math.min(rows, height - y));
        const data = strip ? strip.data : source.subarray(y * width * 4, (y + rows) * width * 4);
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
        if (strip) source.putImageData(strip, 0, y);
      }
    } finally {
      wasm.qcms_drop_transformer(handle);
      handle = 0;
    }
  };
}

export function validRgbProfileSize(length) {
  return length >= 132 && length <= 1_048_576;
}

// ICC headers are always big-endian, regardless of the containing image.
export function isRgbProfile(bytes) {
  if (!validRgbProfileSize(bytes.byteLength)) return false;
  const icc = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return icc.getUint32(0) === bytes.byteLength && icc.getUint32(16) === 0x52474220 && icc.getUint32(36) === 0x61637370;
}

export async function rgbColor(profile) {
  try {
    modulePromise ??= compileQcms().catch(error => {
      modulePromise = undefined;
      throw error;
    });
    return converter(await modulePromise, profile);
  } catch { return; }
}
