// The caller passes the same path resolver and decoder used for MakeIndex inputs.
export function generatedBibtexInputs(FS, docBase, auxiliary, mounted, resolve, decoder) {
  const directory = docBase.slice(0, docBase.lastIndexOf('/'));
  const ceiling = 4 * 1024 * 1024;
  const localPath = (name) => {
    const path = resolve(name, directory);
    return path?.startsWith(directory + '/') &&
      !/^\/(?:texlive|bin|dev|proc|tmp|home|sys|lib|etc)\//.test(path) ? path : null;
  };
  const read = (path, limit) => {
    try {
      const { mode, size } = FS.stat(path);
      return FS.isFile(mode) && size <= limit ? FS.readFile(path) : null;
    } catch {
      return null;
    }
  };

  const references = new Map();
  let auxLength = 0;
  for (const [key, contents] of Object.entries(auxiliary)) {
    const path = key === '.aux' ? docBase + '.aux' : key.startsWith('@/') ? key.slice(1) : null;
    if (!path?.endsWith('.aux')) continue;
    auxLength += contents.length;
    if (auxLength > ceiling) return [];
    for (const [, list] of contents.matchAll(/^\\bibdata\{([^{}\r\n]{1,4096})\}[ \t]*\r?$/gm)) {
      for (const item of list.split(',')) {
        const name = item.trim();
        if (!name) continue;
        const input = localPath(name.endsWith('.bib') ? name : name + '.bib');
        if (!input || mounted.has(input)) continue;
        if (!references.has(path)) references.set(path, new Set());
        references.get(path).add(input);
      }
    }
  }
  if (!references.size) return [];

  // Cached auxiliary files and existing project inputs cannot prove a current
  // TeX write. Only the current pass recorder can.
  const recorder = read(docBase + '.fls', ceiling);
  if (!recorder) return [];
  const outputs = new Set();
  for (const [, name] of decoder.decode(recorder).matchAll(/^OUTPUT ([^\r\n]{1,4096})\r?$/gm)) {
    if (!/\.(?:aux|bib)$/.test(name)) continue;
    const path = localPath(name);
    if (path) outputs.add(path);
  }
  const inputs = new Set();
  for (const [aux, paths] of references) {
    if (!outputs.has(aux)) continue;
    for (const path of paths) {
      if (outputs.has(path)) inputs.add(path);
      if (inputs.size > 32) return [];
    }
  }
  let remaining = ceiling;
  const generated = [];
  for (const path of inputs) {
    const bytes = read(path, remaining);
    if (!bytes) continue;
    remaining -= bytes.byteLength;
    generated.push([path, bytes]);
  }
  return generated;
}
