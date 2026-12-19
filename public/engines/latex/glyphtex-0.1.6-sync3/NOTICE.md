# GlyphTeX XeLaTeX runtime for SyncTeX, native diagnostics and local packages

This WebAssembly executable is built from GlyphTeX commit 65bd4ae302c60c13cebeb668495b44529077653a (tex-engine-v0.1.6) and Tectonic commit d7f3275adf6b501fc21122a1873912e970bf52ba with the [three-file source patch](source.patch). The patch identifies project inputs as virtual filesystem keys for SyncTeX. It also records current compilation writes and allows exact output names to be discarded before the next run so retained auxiliary state remains available. It preserves actual errors from the native XeTeX status callback separately from the compiled transcript, including the native file and line.

To rebuild, check out the pinned GlyphTeX commit with recursive submodules and run git apply from its repository root. Use Rust 1.94.0 with rust-src and the wasm32-unknown-emscripten target, Emscripten 5.0.2, CMake and pkg-config. Run the upstream crates/tectonic-wasm/scripts/build-wasm.sh from a Linux build environment with the activated SDK. The pinned Cargo.lock has SHA-256 bd15de764f797eaa43decd86c4919959d3f4fbdd5fdf69626645583f1b01bb68. The browser uses the original GlyphTeX 0.1.6 wrapper, base archive and optional package archives.

The distributed WebAssembly file is 3,668,972 bytes with SHA-256 eee3a9831712dd14f6f39f66ba75b946cde9d9555f3b4403a3766dd67cb5b45c.

The optional index and companion-reference packs contain selected files from the hash-pinned Siglum 0.2.2 TeX Live 2026 release tl2026-0cc2592f50103429. Run `python -X utf8 tools/latex-index-packs.py public/engines/latex/glyphtex-0.1.6-sync3` in a FellowEra checkout that has fetched those pinned assets. The script checks the input hashes and prints each output checksum. The packages retain their existing licenses and their notices. [TeX Live sources and licensing](https://tug.org/texlive/copying.html) · [Exact upstream archives](https://github.com/SiglumProject/siglum/releases/tag/v0.2.2)

| Archive | Bytes | SHA-256 |
| --- | ---: | --- |
| index-basics.tar.gz | 24,125 | 68c50041f3363e8c45501a17e632655d858721337974cbb944a552a312b65ac8 |
| index-symbols.tar.gz | 126,180 | 6fdd95f9fa78be9a6cd0a6e9cffb4841ae4cb7db305fc90c8d309ee69decb568 |
| index-glossaries.tar.gz | 569,149 | 0029ed147e42302492c4112293fbcf0a19f47035686d128fab35e40856e9cdd3 |
| companion-references.tar.gz | 1,861 | 99624e0f8d9fa96cdb94c78e3e9cdc99acfbc2261552126eb46e2bef53c37bd0 |

The companion-reference archive contains `xr.sty` from the LaTeX tools collection and `xr-hyper.sty` from hyperref. Both retain their original LaTeX Project Public License 1.3c notices. [LaTeX tools sources](https://ctan.org/pkg/latex-tools) · [Hyperref sources](https://ctan.org/pkg/hyperref)

The compiler and its linked components retain their respective licenses. Portions are copyright by The FreeType Project and SIL International. See the [license notices](LICENSES.txt) and the pinned [GlyphTeX build recipe](https://github.com/kanakkholwal/glyphtex/tree/65bd4ae302c60c13cebeb668495b44529077653a/crates/tectonic-wasm) · [Tectonic source](https://github.com/tectonic-typesetting/tectonic/tree/d7f3275adf6b501fc21122a1873912e970bf52ba) · [Emscripten toolchain](https://github.com/emscripten-core/emscripten/releases/tag/5.0.2) · [Graphite2 source](https://github.com/silnrsi/graphite/tree/1.3.14)
