import { bibliographySources } from './bibliographyControl.js';
import { tryBiberDataSidecar } from './biberDataSidecar.js';
import { biberStaticLoader } from './runtime-config.js';

const work = '/home/web_user/biber';

async function buildBibliography({ base, control, main, files }, log, report) {
  const directory = main.split('/').slice(0, -1);
  const job = main.slice(main.lastIndexOf('/') + 1, -4);
  const { sources, names } = bibliographySources(control, main, files);
  names.add(job + '.bcf');
  names.add(job + '.bbl');
  // Perl can print UTF-8 filename bytes as individual characters in its log.
  const encoder = new TextEncoder();
  const filenames = [...names].map((name) => [Array.from(encoder.encode(name), (byte) => String.fromCharCode(byte)).join(''), name])
    .filter(([printed, name]) => printed !== name);
  const print = (line) => {
    let message = String(line);
    for (const [printed, name] of filenames) message = message.replaceAll(printed, () => name);
    log(message);
  };
  let reported = -Infinity;
  function reportTransfer(value, max) {
    if (!Number.isSafeInteger(value) || !Number.isSafeInteger(max) || value > max) return;
    if (value === max) { report('bibliography-preparing', ''); return; }
    const now = performance.now();
    if (now - reported >= 100) {
      reported = now;
      report('bibliography-assets', { value, max, assetNames: ['biber.data'] });
    }
  }

  report('bibliography-assets', '');
  const { default: initialize } = await import(/* @vite-ignore */ new URL(biberStaticLoader, base).href)
    .catch(() => import(/* @vite-ignore */ new URL('biber.js', base).href));
  let triedStaticData = false;
  const instance = await initialize({
    noInitialRun: true,
    locateFile: (name) => new URL(name, base).href,
    print,
    printErr: print,
    getStaticDataPackage(url, size) {
      if (triedStaticData) return null;
      triedStaticData = true;
      return tryBiberDataSidecar(url, size, {
        onProgress: reportTransfer,
        onFallback() {
          reported = -Infinity;
          report('bibliography-assets', '');
        },
      });
    },
    setStatus(status) {
      const progress = /^Downloading data\.\.\. \((\d+)\/([1-9]\d*)\)$/.exec(status);
      if (progress) reportTransfer(Number(progress[1]), Number(progress[2]));
    },
  });
  report('bibliography', '');
  const { FS } = instance;
  const cwd = directory.length ? work + '/' + directory.join('/') : work;
  FS.mkdirTree(cwd);
  FS.chdir(cwd);
  for (const [path, content] of sources) {
    const fullPath = work + '/' + path;
    FS.mkdirTree(fullPath.slice(0, fullPath.lastIndexOf('/')));
    FS.writeFile(fullPath, content);
  }
  FS.writeFile(job + '.bcf', control);
  let status;
  try {
    status = instance.callMain(['/opt/perl-wasm/bin/biber', '--output-format=bbl', '--outfile=' + job + '.bbl',
      '--nolog', '--noconf', './' + job + '.bcf']);
  } catch (error) {
    if (typeof error.status !== 'number') throw error;
    status = error.status;
  }
  if (status || !FS.analyzePath(job + '.bbl').exists) return null;
  return FS.readFile(job + '.bbl', { encoding: 'utf8' });
}

self.addEventListener('message', async ({ data: { id, payload } }) => {
  const output = [];
  try {
    const bibliography = await buildBibliography(payload, (line) => output.push(line), (stage, detail) =>
      self.postMessage({ id, progress: { stage, detail } }));
    const error = bibliography === null
      ? output.find((line) => /^(?:ERROR|FATAL)\s+-/.test(line))?.replace(/^(?:ERROR|FATAL)\s+-\s*/, '')
        || 'Biber did not produce a bibliography (.bbl).'
      : '';
    self.postMessage({ id, value: { bibliography, error, log: output.join('\n') } });
  } catch (failure) {
    self.postMessage({ id, value: { bibliography: null, error: failure.message, log: output.join('\n'),
      externalBibliographySource: failure.externalBibliographySource } });
  }
});
