export const wordRuntime = 'engines/latex/pandoc-3.10/pandoc.wasm.gz';
export const runtimeTexLiveYear = 2026;
export const runtimeRelease = `tl${runtimeTexLiveYear}-0cc2592f50103429`;
export const busyTexWasmPin = Object.freeze({
  path: 'wasm/busytex.wasm',
  bytes: 32_282_976,
  sha256: '76646057f2178846311c3ed121a0028ccf7e647f01a5df2d1d3b1523446d49f1',
});
const busyTexGzipSha256 = '27aeff5c1118a6ae30df7a15c139de9c5ff543b72438cff85fa86cd335e05417';
export const busyTexStaticPin = Object.freeze({
  path: `latex-runtime/${runtimeRelease}/${busyTexGzipSha256}/busytex.wasm.gz`,
  bytes: 13_261_406,
  sha256: busyTexGzipSha256,
});
export const busyTexStaticPath = /^latex-runtime\/tl\d{4}-[a-f0-9]{16}\/([a-f0-9]{64})\/busytex\.wasm\.gz$/u;
export const runtimeWorker = 'strata-compiler-v27.js';
export const previousRuntimeWorker = 'strata-compiler-v26.js';
export const legacyRuntimeWorker = 'strata-compiler-v18.js';
export const runtimeWorkers = [
  runtimeWorker, previousRuntimeWorker, 'strata-compiler-v25.js', 'strata-compiler-v24.js', 'strata-compiler-v23.js', 'strata-compiler-v22.js', 'strata-compiler-v21.js', 'strata-compiler-v20.js', 'strata-compiler-v19.js', legacyRuntimeWorker,
];
export const latinModernType1Pin = Object.freeze({
  name: 'fonts-lm-type1',
  bytes: 9_389_591,
  sha256: 'ab89726fc83e0da96b259eafebb9cb14fcf13ade2d94b15e8afd1dbda8f6b311',
});
export const computerModernFullPin = Object.freeze({
  name: 'fonts-cm',
  bytes: 5_907_701,
  sha256: '10479982fe8d059f8f6ae259114106d91fa158ccc4dd89810c8f700ebfc7ea8e',
});
export const computerModernCommonPin = Object.freeze({
  name: 'fonts-cm-common-v1',
  bytes: 997_840,
  sha256: '8e9cbdda34851b94f21ed506447f86fca37fbb97964108cac996700879c46fa2',
});
export const busytexDiagnosticMode = 'collect-source-errors-v1';
export const busytexDiagnosticLogBytes = 600_000;
export const busytexDiagnosticProjectionBytes = 192 * 1024;
export const luaLatexBundles = [
  'core', 'fmt-lualatex', 'tex-luatex', 'tex-lualatex', 'tex-latex-misc',
  'tex-generic', 'l3', 'fonts-lm-otf', 'fonts-lm-tfm',
];
export const biberRuntime = 'biber-2.22-46ebb621';
export const biberStaticLoader = 'biber-static-data-v1.js';
const biberGzipSha256 = 'aa52b949e7e31bf5c7d028ee9eac8d4644058fa26de613ee198277ade4e794b7';
const biberFramedGzipSha256 = '911ffba53dd1bbe2071b985e5b7f38e45739692e9e94aead7afed91a91db22b0';
export const biberDataPin = Object.freeze({
  bytes: 21_079_910,
  sha256: '9ea1357e6180477479b5edfe17538ba655ebebc03142a195d85fb1d47899df21',
  framedBytes: 21_118_414,
  compressedBytes: 10_403_471,
  compressedSha256: biberFramedGzipSha256,
  file: 'biber.data.' + biberFramedGzipSha256 + '.gz',
});
export const legacyBiberGzipPin = Object.freeze({
  compressedBytes: 11_569_289,
  compressedSha256: biberGzipSha256,
  file: 'biber.data.' + biberGzipSha256 + '.gz',
});
export const glyphtexAssets = 'engines/latex/glyphtex-0.1.6/';
export const glyphtexBundleSha256 = '5dc3aa4e39c735bc6c2d47f4c2b1a5de39eab14d98a9252cf7fba941bde9b460';
export const glyphtexRuntime = 'engines/latex/glyphtex-0.1.6-sync4/';
export const glyphtexWasm = glyphtexRuntime + 'tectonic_wasm.wasm';
export const glyphtexOptionalPackages = Object.freeze({
  'ctexart.cls': 'east-asian-macros-v2', 'ctexbook.cls': 'east-asian-macros-v2',
  'ctexrep.cls': 'east-asian-macros-v2', 'ctexbeamer.cls': 'east-asian-macros-v2',
  'ctex.sty': 'east-asian-macros-v2', 'xeCJK.sty': 'east-asian-macros-v2',
  'unicode-math.sty': 'unicode-math-local',
  'qrcode.sty': 'qrcode-local', 'chemfig.sty': 'chemfig-local',
  'makeidx.sty': 'index-basics', 'imakeidx.sty': 'index-basics',
  'nomencl.sty': 'index-symbols', 'glossaries.sty': 'index-glossaries',
  'xr.sty': 'companion-references', 'xr-hyper.sty': 'companion-references',
});

export const glyphtexLatinModernRoman = Object.freeze({
  name: 'Latin Modern Roman',
  path: 'LatinModernRoman.fontspec',
  source: String.raw`\defaultfontfeatures[Latin Modern Roman]{
  Font=lmroman10-regular.otf,
  UprightFont=lmroman10-regular.otf,
  BoldFont=lmroman10-bold.otf,
  ItalicFont=lmroman10-italic.otf,
  BoldItalicFont=lmroman10-bolditalic.otf
}
`,
});

export const glyphtexLatinModernMath = Object.freeze({
  name: 'Latin Modern Math',
  archive: 'unicode-math-local',
  original: 'latinmodern-math.otf',
  alias: 'Latin Modern Math.otf',
  path: 'LatinModernMath.fontspec',
  source: String.raw`\defaultfontfeatures[Latin Modern Math]{Extension=.otf}
`,
});
