import createQpdf from '@neslinesli93/qpdf-wasm';

export async function openQpdf(engine) {
  // The wrapper restricts the Module input API. Route file descriptors before startup.
  let diagnostic;
  const qpdf = await createQpdf({ locateFile: () => engine, noFSInit: true,
    preRun: [(module) => module.FS.init(() => null, () => {}, (value) => {
      if (diagnostic && diagnostic.length < 4096) diagnostic.push(value);
    })] });
  qpdf.withDiagnostics = (args) => {
    diagnostic = [];
    try {
      const status = qpdf.callMain(args);
      const stderr = diagnostic.length < 4096 ? new TextDecoder().decode(Uint8Array.from(diagnostic)) : '';
      return { status, stderr };
    } finally { diagnostic = null; }
  };
  return qpdf;
}
