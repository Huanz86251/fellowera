# Third-party components and attribution

The [root license](LICENSE) covers original FellowEra code. Bundled components, modified upstream files, fonts, sample documents, and test fixtures retain their respective copyrights and licenses. Keep the license notices and required source material with any redistribution. A license to the code does not grant permission to present another deployment as the official FellowEra service.

| Component | License and source information |
| --- | --- |
| Browser TeX engines and packages | [Runtime notices](public/latex/NOTICES.md), [TeX Live materials](public/latex/notices/texlive-2026/), and the notices, source patches and archives in each [GlyphTeX release directory](public/engines/latex/) |
| Math input | [MathLive notice](public/latex/THIRD-PARTY-MATHLIVE.txt) |
| PDF, conversion, diagram, data and compression components | [Licenses and notices](public/licenses/), including the CCITT Group 4 code, qpdf, Pandoc and Graphviz |
| Office to PDF | [LibreOffice WASM and local adaptations](public/licenses/office-NOTICE.txt), [LibreOffice license and notices](public/licenses/libreoffice-24.8-LICENSE.txt), [build adapter](tools/office-bindings.mjs) (MPL-2.0) |
| PDF/A-2b visual copies | [sRGB-v2-magic.icc from Compact ICC Profiles](https://github.com/saucecontrol/Compact-ICC-Profiles/blob/bdd84663061bc4ae95ca70decff54f581e27f702/profiles/sRGB-v2-magic.icc), CC0-1.0, embedded unmodified |
| Text selection, wrapping and search | [Unicode Segmenter](https://github.com/cometkim/unicode-segmenter) (MIT) and [Unicode data](public/licenses/unicode-3.0.txt). The browser build includes both notices. |
| JSON Schema hostname validation | [unicode-idna2008](https://github.com/avivkeller/unicode-packages/tree/main/packages/idna/idna2008) (MIT) and [Unicode data](public/licenses/unicode-3.0.txt). The browser build includes both notices. |
| YAML and JSON | [YAML](https://github.com/eemeli/yaml) (ISC), license included in the browser distribution |
| PDF editing and signature fonts | [PDF editor fonts](public/engines/pdf-edit/) and [signature fonts](public/engines/pdf-signature/). Keep web fonts with their notices and observe the permitted uses of converted fonts. |
| Template fonts | [Subset fonts and licenses](public/engines/latex/fonts/chinese-template-subset-v1/) |
| PDF test documents | [veraPDF examples and attribution](tests/fixtures/pdf-preflight/README.md) and [document property fixtures](tests/fixtures/pdf-document-properties/README.md) |
| PDF image resampling | [Pica](https://github.com/nodeca/pica), Multimath and Glur (MIT). The browser build includes their license notices. |
| TIFF scan import | [UTIF2](https://github.com/photopea/UTIF.js) (MIT). The browser build includes the license notice. |
| PDF JPEG encoding | [JPEGli](https://github.com/google/jpegli) via the independent [jpegli-wasm](https://github.com/WinriseF/jpegli-wasm) wrapper. The browser distribution includes upstream licenses, notices and patent grant in `THIRD-PARTY.txt`. This software is based in part on the work of the Independent JPEG Group. |
| Packages fetched by npm | [Lockfile](package-lock.json) and the license and notice files distributed with each dependency |
| Build-time assets | [Runtime preparation](tools/latex-runtime.mjs) and [packaging logic](tools/latex-runtime-vite.mjs), including spelling dictionaries and their notices |

The example signing identities under `tests/fixtures/pdf-signing/` are synthetic test fixtures. They must never be used to sign real documents or establish trust outside the test suite.

The sample manuscript, walkthrough and examples use fictional research data.
