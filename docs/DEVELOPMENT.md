# Develop FellowEra locally

## Start with a browser workspace

Use a current Node.js 24 LTS release, npm and a recent browser. The full test suite uses TLS and worker APIs available in Node 24.5 and later in the 24.x series. Install with `npm ci` in the repository root. The install script applies a pinned worksheet calendar patch. Run `npm run dev` and open the local URL printed by Vite. Use a small, invented document for the first run.

To compile LaTeX, install curl and tar and run `npm run latex:assets`. Allow time and disk space for the pinned browser engines, fonts and packages. Restart the dev process after preparing assets. See [the workbench notes](LATEX_WORKBENCH.md) for a first example.

Run `npm run build` for a static site, then `npm run preview` to serve the result locally. Vite serves these workflows over HTTP on the loopback interface. Use HTTPS on a remote host.

## Check a change

Node.js 24 is required for the account service and test suite. Use `nvm use` in the checkout before installing dependencies. Native LaTeX tests inspect the generated PDFs with `pdfinfo` and `pdftotext`. Install Poppler first (`sudo apt-get install poppler-utils` on Debian or Ubuntu, or `brew install poppler` on macOS).

After preparing the LaTeX assets, run `npm test` for both app and server tests. Use `npm run test:unit` or `npm run test:server` for one group. Pull requests and pushes run these tests and the Python checks. Browser jobs also run nightly and on manual dispatch.

Register each new suite in a command in `harness/checks.json` and update its capability mapping. Run `python3 tools/project_map.py sync` and `python3 tools/project_map.py check` to update and verify navigation and test coverage.

Keep the active GlyphTeX browser runtime and its immediate predecessor available across deployments for clients with cached pages. When changing versions, update the retention test and the runtime registry together.

Try a small test first. No cloud account is needed for these tests.

```sh
node --test tests/json-intake.test.mjs tests/latex-new-project-file.test.mjs
node --test tests/latex/mcp-personal.node.mjs tests/latex/mcp-suggest.node.mjs
```

Run `node --test tests/latex/saved-pdf-excerpt.node.mjs` after changing the trusted PDF reader, compiler profile or their imports. The tests stage only the files selected by the launcher. They check source approval and, on Linux x64, verify pinned PDF dependencies, render a synthetic pdfTeX page and reject a missing page. These tests cover application packaging. GitHub also repeats the MCP test with Bubblewrap and the pinned server compiler. The account preview suite uses this setup to check access withdrawal and the separation of two OAuth connections. On Linux x64 with Bubblewrap, Poppler and the LaTeX assets installed, reproduce the server check with

```sh
bash .github/format-checks/native-pdf.sh node --test \
  --test-name-pattern='serves a separately approved trusted PDF page' tests/latex/mcp-project-write.node.mjs
```

The output must include the rendered page size and PNG digest. The test uses a synthetic project and the fixture's existing resource limits. Keep the network namespace and the production control group requirements intact.

The end-to-end protocol fixture spins up a local account service and test client with temporary data. Run it when changing permissions or saved project behavior.

```sh
node --test tests/latex/mcp-project-write.node.mjs
```

The broader suites include browser tests, release checks and tests that need prepared assets. See `harness/checks.json` for per-suite requirements. Some checks target the maintainer's deployment. Review the command and its target before running it. Do not point test traffic at a live service.

## Find the implementation

| Area | Start here |
| --- | --- |
| Navigation and localization | `src/app/`, `src/app/web-locales.js` and `src/app/locales/` |
| PDF and document reading | `src/pdf/` and `src/reader/` |
| Spreadsheets and structured data | `src/spreadsheet/` and `src/data/` |
| Figures and evidence | `src/diagram/` and `src/evidence/` |
| LaTeX editor and compilation | `src/latex/`, `tools/latex-runtime.mjs` and `tools/latex-runtime-vite.mjs` |
| Server and cloud storage | `scripts/latex-account-server.mjs` and `scripts/latex-cloud-store.mjs` |
| MCP access and review | `scripts/latex-account-mcp-authorization.mjs`, `scripts/latex-account-mcp-personal.mjs` and `tests/latex/` |

The [component map](PROJECT_MAP.generated.md) is generated from the engineering registry. With Python 3 installed, try `python tools/project_map.py brief JSONL`. Run `python tools/project_map.py sync` after updating that registry.

## Finding bugs beyond the regression suite

[Bug discovery](../.github/workflows/bug-discovery.yml) runs on pull requests, pushes to `main`, Wednesday at 05:17 UTC and manual dispatches. It uses a standard GitHub runner with read-only repository access. It needs no vendor account, application secrets or user files. The logs are public, so use synthetic inputs only.

- `npm run check:logic` uses [Oxlint](https://oxc.rs/docs/guide/usage/linter) to catch mistakes such as undefined references, duplicate branches, invalid hook calls and unsafe optional chaining. It checks application code, services, tools, tests and build configuration. The rules focus on correctness. Compiler migration advice, intentional control characters in parsers and test doubles need different treatment. Run with `-- --format=default` for a local file and rule count.
- `npm run test:generated` uses [fast-check](https://fast-check.dev/docs/introduction/) to exercise streaming CSV and TSV, Excel dates, visible cells across worksheet slide breaks and repeated headings, pasted PDF page ranges, LaTeX revision recovery, section navigation and literal line breaks in project search, JSON paths, lossless YAML conversion, SVG bounds and copied drawing connectors. It runs 1,000 examples per property on changes and 10,000 per property on scheduled or manual runs. A passing sample does not cover all possible inputs.
- [actionlint](https://github.com/rhysd/actionlint) checks all GitHub workflow files, including expressions and step references. The workflow verifies the downloaded release against its pinned SHA-256 digest. To run the same check locally, install actionlint 1.7.12 and run `actionlint` from the repository root.
- `npm run test:accessibility` runs [axe-core with Playwright](https://playwright.dev/docs/accessibility-testing) on rendered pages. It checks the home page, keyboard search, PDF and data tools, the LaTeX project chooser and the new drawing toolbar. English is the main test language. Arabic, French, German and Japanese cases exercise narrow layouts. Weekly and manual runs also check visible labels, target sizes and horizontal overflow on the drawing toolbar in every supported language at 320 pixels. Set `DISCOVERY_ALL_LOCALES=1` to include these cases locally. Any reported WCAG A or AA violation in the configured rule set fails the check. Manually test focus order, screen reader announcements and touch interactions when changing controls.
- The same command checks whether another element intercepts taps at the center of visible controls. A synthetic overlay must block a button, then the button must be reachable again after removal. Tests scroll the home page, a tool page and the LaTeX template dialog to three positions in English, German, Arabic and Japanese at widths from 320 to 390 CSS pixels. Set `DISCOVERY_ALL_LOCALES=1` to exercise ten tool pages per language.
- Weekly and manual runs also use [Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/) and Workerd to test interrupted attachment uploads, recovery after a Worker restart and competing writes to simulated R2 storage. The native tests require a network with loopback only. The standard Node suite skips them on ordinary hosts. The isolated run fails on skips.

To replay the storage checks on Linux x64, install Docker and run these commands from the root after `npm ci`. The first invocation downloads the pinned dependencies and Node image. The test container runs without external network access, Cloudflare credentials or writable source files. It discards the temporary storage on exit.

```sh
npm ci --prefix .github/workerd --ignore-scripts --no-audit --no-fund
bash .github/workerd/test.sh
```

After `npm ci`, install the Chromium shell once with `npx playwright install --with-deps --only-shell chromium` or set `STRATA_BROWSER` to a local Chromium executable. The accessibility suite starts a dedicated Vite server on the loopback interface at port 4264. It needs no hosted account, production build or TeX download. Run `python3 tools/project_map.py run-check discovery.accessibility` for a recorded result.

Run `npm run test:accessibility -- --project=mobile` to replay the two 320-pixel touch regressions. One checks whether the path controls still receive taps after Undo. The other pauses a PDF worker, touches an attachment and releases the worker before lifting the finger. The selected file and its downloaded bytes must match. The same tests run against the production build in the full browser suite. The Firefox and WebKit compatibility runs exclude these Chromium-specific cases.

When a property fails, look for the seed, path and reduced counterexample in the log. The workflow uses the run number as its seed unless you supply one. A GitHub rerun keeps the same seed. To replay a failure locally, use the same commit, lockfile, seed and run count. For example, this seed exposed a section navigation error on documents with carriage returns.

```sh
FC_SEED=1448637 FC_RUNS=1000 npm run test:generated
```

After a fix, keep a small example of the failure in the tests. When adding a property, update the minimum count for `discovery.generated` in `harness/checks.json`. The machine-readable run is `python3 tools/project_map.py run-check discovery.generated`.

### Independent checks

The [Independent checks workflow](../.github/workflows/quality.yml) runs on pull requests, pushes to main, Mondays and manual dispatch. It needs only a read-only checkout. It uses synthetic files, a local Vite server and no production services. A short self-test checks that deliberately broken imports and browser tests trigger the expected rules. The additional npm tools live in their own lockfile under `.github/quality`.

- ESLint checks promises, regular expressions, Playwright tests and JSON. SonarJS and Unicorn catch issues such as repeated conditions and boolean sort comparators. The Node plugin checks imports, deprecated APIs and compatibility with Node 24. Oxlint checks accessible JSX. Stylelint detects CSS mistakes such as a shorthand overriding a line height. HTML-Validate checks tracked HTML and the markup that Vite serves for each localized home page, English tools and key information pages.
- Dependency-cruiser checks import boundaries, unresolved local imports and new cycles. The original 43 cycle paths are recorded in `existing-cycles.json`. Inspect any new path and remove obsolete entries when fixing a cycle. Lockfile-lint verifies package names, source URLs and integrity metadata. The root lockfile allows a single pinned SheetJS URL in addition to npm.
- [eslint-plugin-ime-safe-form](https://www.npmjs.com/package/eslint-plugin-ime-safe-form) checks inline keyboard handlers. Return early with `if (isCompositionKey(event)) return;` before handling Enter or Escape. Some browsers report only key code 229 at the boundary of text composition. The isolated tools pin version 1.5.0 and override only its ESLint peer range (declared through ESLint 9). Run `node .github/quality/check-rules.mjs` to test both accepted and rejected handlers on the locked ESLint 10 runtime. Browser tests cover named shortcuts, canceled worksheet edits and the contents of exported CSV files. The Firefox and WebKit jobs repeat the `@input-compat` cases for double clicks, focus changes and candidate keys. Two additional Chromium tests drive the input method protocol directly.
- Run `node .github/data-checks/locale-dynamic.mjs` to exercise sample names, diagram templates and PDF tools across all web locales. It checks that runtime values containing Unicode and literal dollar signs survive translation. The static localization report also follows conditional choices with one fixed translation argument. The count matrix varies participants, messages, fragments, entities, fields and relationships independently of the built-in examples.
- The React Hooks plugin checks components and custom hooks. Invalid hook placement fails the check. The full dependency report stays in the log. The job compares dependency names and counts per file against the previous branch tip on a push or the first parent on a pull request. It fails on additions, including warnings introduced before the last commit of a push. A shallow local clone tests both comparisons. Run `node .github/quality/hooks.mjs` locally to compare your working tree against HEAD. Review lifecycle warnings with a real interaction before changing an editor's dependencies. Recreating an editor may discard user state.
- [D3 scales](https://d3js.org/d3-scale) check worksheet plots and evidence charts against independent linear, logarithmic and UTC scales. Run `node .github/quality/chart-scales.mjs` to check point positions, printed numeric ticks and editable labels. The fixtures include tiny measurements and timestamps a microsecond apart. D3 runs only in tests.
- [PptxGenJS](https://gitbrent.github.io/PptxGenJS/) writes 18 plain and sectioned PowerPoint decks with and without ZIP compression. Run `node .github/quality/office-slides.mjs` to compare slide counts with the slide parts and test the last valid slide and two out-of-range requests before any download.
- [svg-pathdata](https://www.npmjs.com/package/svg-pathdata) checks the bounds of editable selections and exported outlines. Run `node .github/quality/svg-paths.mjs` with Node 24.14 or newer in the Node 24 series. The cases include empty moves, relative paths, compound contours and reflected curves. Each case must also reject a one-pixel shift.
- [fake-indexeddb](https://github.com/dumbmatter/fakeIndexedDB) runs the drawing store in memory with two open connections. Run `node .github/quality/drawing-storage.mjs` to check concurrent revisions, batch rollback, stale deletion and shared attachment cleanup. The [browser tests](../tests/discovery/engine-storage.spec.js) also clear recovery copies after a reload, save the still-open file and check its contents on a second reload. The same suite reopens a drawing with an attachment and consumes a single-use transfer. Where IndexedDB rejects blobs, a rolled-back write detects the limitation before the real transaction begins. The browser can store up to 32 MiB of new file data per write as byte buffers in this case. Native blob storage keeps its existing limits. It also checks rollback at the workspace size limit and a late activation after deletion in another tab. The same two-connection race runs in Chromium, Firefox and WebKit.
- [XState](https://stately.ai/docs/graph) models a draft and a converted result in each YAML and JSON direction. The [converter check](../.github/quality/converter-model.mjs) uses shortest paths to reach every transition in one Chrome session. It also follows loops such as searching for the current direction and checks the draft, URL, output and download availability after each step. The fixtures use integers that both formats accept. Run `STRATA_BROWSER="$(command -v google-chrome)" STRATA_PUBLIC_RELEASE=0 node .github/quality/converter-model.mjs` with the project and quality dependencies installed.
- Stryker makes temporary changes to PDF page selection, paste handling and localized number parsing. The tests in `ranges.mjs` must detect at least 95% of the scored mutations. Inspect surviving changes before altering that threshold. This score applies only to these helpers.
- Ruff and ShellCheck inspect tracked Python and shell files. Yamllint rejects duplicate keys. Check-jsonschema verifies GitHub workflows, job timeouts and the private npm manifests against offline schemas. Markdownlint checks documentation structure. Lychee checks local links and fragments offline. Typos checks handwritten English documentation and skips the generated map of code identifiers.
- XlsxWriter creates four workbooks covering the 1900 and 1904 calendars with both inline and shared strings. The check opens each workbook, compares JSON, JSONL and CSV values, then reopens a cleaned XLSX copy to check raw serials and calendar styles. Use the hash-checked Python environment in the formats job.
- The native XLSX edit check changes one input in a two-page order sheet. Calamine checks that obsolete formula results disappear while literal Boolean cells survive. The test also checks validation bounds, frozen panes, hidden content and print settings. Run `STRATA_OFFICE_RENDER=1 bash .github/format-checks/roundtrip.sh sheet` with LibreOffice Calc, Impress and Poppler to inspect the imported validation in the Flat OpenDocument XML file, the recalculated XLSX and both printed pages. Weekly and manual runs include this desktop pass. They also convert the edited sheet to Excel 97 and use [xlrd](https://xlrd.readthedocs.io/) to compare visible cells and repeated headings with the editable tables in the slides. Impress renders the slides for a page-by-page comparison with Calc’s printout. Hidden row, column and sheet markers must stay out of the slide package even though the native workbook retains them.
- [Calamine](https://github.com/tafia/calamine) reads edited multi-sheet files independently of the JavaScript workbook editor. The checks cover the selected types after a paste, hidden sheets, merged cells and formulas on both sheets. XML inspection verifies that formulas remain in the file and Calamine checks that stale cached results are gone. No formula recalculation is assumed. Run `python -I .github/sheet-checks/check.py` with the pinned Linux x86-64 wheels.
- [PGlite](https://pglite.dev/) runs PostgreSQL in memory with fixed synthetic statements. Compare the diagram with `pg_constraint`, `pg_index` and `pg_attribute` after each revision, including index ownership, column renaming, cascades and key recreation. Run `node .github/quality/postgres.mjs` after `npm ci --prefix .github/quality --ignore-scripts`. The website only parses SQL. It never runs the statements.
- [SQLite](https://nodejs.org/api/sqlite.html) executes the common SQL subset in memory. Compare foreign keys, column order, actions and multiplicity with DBML and PostgreSQL diagrams after editable and draw.io round trips. Reverse a pair and change a relationship marker to check that each defect is detected. Run `node .github/quality/database.mjs` on Node 24.
- Java's `ZipInputStream` reads every entry of the synthetic Office files and a batch of PDFs sequentially. The Office check compares each entry with the JDK's directory-based `ZipFile` reader. A stored entry must carry its size in the local header so readers can find the next entry without seeking.
- Weekly and manual Independent checks runs also open the exports in LibreOffice Calc, Writer and Impress. Poppler checks page counts, cell values, slide content and repeated headers. To reproduce locally with those readers installed, use `STRATA_OFFICE_RENDER=1 bash .github/format-checks/office.sh`. Only generated test documents enter the temporary LibreOffice profile.
- [Apache POI](https://poi.apache.org/) supplies the transitional Office XML schemas. On Linux with python3-lxml, run `bash .github/format-checks/office.sh`. It checks synthetic XLSX, DOCX and PPTX document parts, themes and relationships. The controls misplace Excel recalculation settings, duplicate a Word body and remove required slide content from both presentation exports. This covers part structure. The application-specific readers below check content. The script verifies both downloads by SHA-256 and reads only XSD data from the JAR.
- Run `/usr/bin/python3 -I .github/photo-checks/tiff.py` with Pillow and libtiff to check every pixel in 60 synthetic TIFF scans. Lossless codecs and opacity must match exactly. Independent JPEG decoders can round color channels differently, so allow one level for grayscale or RGB and two for converted CMYK. The matrix covers odd-width bilevel rows, both fill orders, grayscale in both byte orders, indexed color, RGB, transparency, CMYK and multi-strip predictors. Twelve negative checks reject mismatched JPEG strips and incomplete table headers. The browser checks open the worker's PNG output and sample the final pixel. Device CMYK uses a generic conversion without ICC color management.
- [libtiff](https://libtiff.gitlab.io/libtiff/) encodes 84 synthetic black-and-white scans with Group 4 compression. Pillow compares the original pixels with 168 PNG outputs from both the app and Poppler, covering both polarities, partial bytes and long runs. Two truncated streams must fail without returning an image. Run `python3 -I .github/photo-checks/fax.py` with Poppler utilities and a build of Pillow that includes libtiff.
- Weekly and manual runs check a synthetic scan before compression and after resizing to 1,800, 1,300 and 600 pixels. [ZXing-C++](https://github.com/zxing-cpp/zxing-cpp) must recover the exact QR, Data Matrix, Aztec and Code 128 payloads. Erasing one code must leave just the other three. Native [Tesseract](https://github.com/tesseract-ocr/tesseract) reads one large label each in English, Japanese and Arabic using the project's locked language data. These are fixed examples. OCR accuracy varies with type size, script and page layout.
  - On Ubuntu x86-64, use Python 3.12 with venv and the locked npm packages. Install `tesseract-ocr fontconfig fonts-dejavu-core fonts-noto-core fonts-noto-cjk poppler-utils`. Run `STRATA_BROWSER=/usr/bin/google-chrome bash .github/format-checks/roundtrip.sh scan`. The browser accepts local requests only. The reader uses temporary files and hash-checked wheels.
- [ImageMagick](https://imagemagick.org/) reads the physical resolution and pixels of PDF pages exported by Chrome at 72, 150 and 300 DPI. The check measures the positions and colours of two blocks on a cropped and rotated page and verifies every channel of a grayscale JPEG. A separate PNG from the embedded image writer must preserve straight RGB values even at zero opacity. Run `STRATA_BROWSER=/usr/bin/google-chrome node .github/photo-checks/page-images.mjs` with ImageMagick 7 installed.
- [ExifTool](https://exiftool.org/) inspects the orientation, artist and description in 24 synthetic photos. The photo check requires all three tags in the inputs and verifies that none survive conversion to PNG. Pillow checks the resized dimensions and four corners so dropping the orientation tag alone cannot pass.
- [Pillow](https://pillow.readthedocs.io/) determines the expected orientation for each of eight EXIF values in JPEG, PNG and WebP. Chromium, Firefox and WebKit export the photos through the local PDF dialog. Poppler renders all 24 pages per browser for checks of dimensions and all four corner colours, including same-size mirrors. For photos already placed in a PDF, the PDF controls their orientation. The compression worker must resize all eight embedded JPEGs without mirroring or rotating any of them. Poppler compares the original and compressed pages across four page rotations. A ninth page contains a progressive grayscale JPEG inside a zlib stream. Both renderings must match the independently rotated grayscale reference. Pillow also checks the stored image in each SVG drawing preview and all eight WebP conversions for LaTeX against the same references. Set `STRATA_BROWSER` to the Chromium executable and run `/usr/bin/python3 -I .github/photo-checks/check.py` with `python3-pil`, `poppler-utils` and `libimage-exiftool-perl` installed. To use a Playwright browser instead, unset `STRATA_BROWSER` and set `STRATA_PHOTO_ENGINE` to `firefox` or `webkit`.
- [bpmn-moddle](https://github.com/bpmn-io/bpmn-moddle) reads a process diagram, changes a task and writes two XML variants. The check compares the imported captions, bounds, endpoints and waypoints and deliberately moves and reconnects an edge to verify detection. Run `node .github/quality/bpmn.mjs` after installing the quality dependencies.
- [Graphviz](https://graphviz.org/) renders synthetic DOT shapes with `dot -Tsvg`. Compare the fill and border of the native output with the editable drawing after saving and reopening. The check covers transparent paint and zero-width strokes without comparing layout across versions. Run `python3 -I .github/drawing-checks/graphviz.py` with Graphviz on the path.
- Chrome and Firefox render the same SVG before and after saving and reopening an editable drawing. Compare the visible bounds of nested viewports, translated instances, single-radius ellipses and spaced transforms. Corner samples distinguish rounded rectangles from square ones. Run `STRATA_BROWSER=/usr/bin/google-chrome node .github/drawing-checks/viewports.mjs` or `node .github/drawing-checks/viewports.mjs firefox` with the matching Playwright browser installed.
- Weekly and manual checks use [Inkscape](https://inkscape.org/) and Chrome to catch lost pen dots in editable SVG imports. Inkscape measures artwork bounds. Chrome checks the centers and corners of round and square caps and the invisible butt cap, with a normal stroke for comparison. Run `STRATA_BROWSER=/usr/bin/google-chrome node .github/drawing-checks/pen-dots.mjs` with Inkscape on the path.
- librsvg renders both the source drawing and its editable SVG export. Pillow compares premultiplied pixels. The negative controls change a fill and shift a rectangle. Install `librsvg2-bin` and `python3-pil` on Ubuntu, then run `/usr/bin/python3 .github/drawing-checks/check.py`.
- Run `node .github/format-checks/review-copy.mjs` with Poppler installed. It extracts discussion pages from two PDF exports per site language. Check the title, attribution, reply and resolved state alongside the original words of each reviewer. The second fixture uses a different writing system for the reply.
- Openpyxl reads an exported workbook, Poppler extracts and renders each PDF page, and Pandoc reads the DOCX writer's paragraphs and table. Unzip checks the integrity of both Office files. The Word fixture starts with extracted blocks, so changes to PDF extraction still need their own tests.
- qpdf checks booklet structure. MuPDF renders the input and both binding orders. Pillow compares every pixel with an independently assembled sheet to catch shifted crops, wrong rotations, reversed pages and misplaced blanks.
- OpenType Sanitizer checks the shipped fonts. FontTools checks representative characters in the PDF editor's Unicode maps. Pillow decodes image assets. WABT validates the WebAssembly engines. FFmpeg decodes the MCP video and FFprobe checks the English caption times. The archive check verifies compressed streams, ZIP members and lesson entry files.
- Lighthouse runs mobile audits on the home page, LaTeX workbench, English CSV converter and Japanese PDF editor in local Chrome. Parse5 checks the initial HTML title, language and canonical link. A temporary page with missing metadata and a noindex directive must fail. These checks do not measure search rankings or gate on noisy performance scores.
- The MCP conformance CLI checks initialization, ping and tool discovery against the local Streamable HTTP handler. Ajv compiles the input schemas and checks representative valid and invalid arguments. Synthetic handlers exercise a read and a templates-only catalogue. External OAuth and the other tool implementations need separate tests.
- [Apache PDFBox](https://pdfbox.apache.org/) reads synthetic XFDF form fields and checks five annotation types, including highlight coordinates and two ink strokes. FellowEra reopens a field edited with PDFBox. PDFBox 3.0.8 retains only the last value of a multi-select field on XFDF import, so a separate XML reader checks the sequence of values and FellowEra checks the selected row numbers. Run `bash .github/format-checks/xfdf.sh` with JDK 17 or later, curl and sha256sum.
- veraPDF checks PDF/A-2b exports with vector text, an image and a mix of the two. Removing the XMP metadata from a copy must fail validation. The script needs Java, curl and unzip, and verifies the CLI installer checksum before running it.
- [ezdxf](https://ezdxf.readthedocs.io/) audits R2000 and R2010 files before and after editing a grouped label. The test checks layer settings, units and both measured and custom dimensions. Removing one link back to a group must trigger a repair. Run `bash .github/format-checks/roundtrip.sh dxf`.
- [python-pptx](https://python-pptx.readthedocs.io/) reads a diagram deck, a paginated worksheet and an Excel print area. The test checks slide links, editable text, merged cells, an image and repeated headings. It also checks that hidden rows stay out of the slides and highlights stay on the correct tickets. Run `bash .github/format-checks/roundtrip.sh pptx`. Both commands use Python 3.12 on Linux x86-64, a temporary directory and hash-pinned wheels.
- [python-docx](https://python-docx.readthedocs.io/) reopens a PDF-to-Word export, changes a merged cell and saves it again. It verifies the text, East Asian font, numbered lists, links, page bookmarks and embedded image on both reads. Run `python -I .github/docx-checks/check.py` with the hash-pinned wheels in the formats job.
- The [Papa Parse 5.7.2](https://www.npmjs.com/package/papaparse/v/5.7.2) CSV fixtures exercise every two-chunk split of 35 valid records and five malformed inputs. A final newline terminates the last row in FellowEra. Empty rows between records are preserved. The check reads literals from the test source without executing it.
- [python-calamine 0.12.0](https://pypi.org/project/python-calamine/0.12.0/) supplies three independent workbooks. The tests compare displayed values and CSV fields for 16 cached Excel errors and a date serial beyond year 9999. Both fixture archives are SHA-256 pinned.
- [CSV Spectrum 2.0.0](https://www.npmjs.com/package/csv-spectrum/v/2.0.0) provides 11 consistent CSV and JSON pairs. The check omits `location_coordinates` because the two files disagree. It also compares 252 encoded variants, three literal separator headers and 18 multiline tables across preview, import, edit, save and reopen. Python generates the multiline cases and checks the delimiter and quoted line breaks before the editor reads them. Use the checksum-verified archive from the workflow and run `python3 -I .github/sheet-checks/spectrum.py csv-spectrum.tgz | node .github/sheet-checks/spectrum.mjs`. Only the fixture files are read.
- [Pandoc](https://pandoc.org/) reads OPML before and after a note edit, a native drawing save, a reopen and a new OPML export. Run `node .github/drawing-checks/opml.mjs` to compare the outline levels, topic order and note text, including numerical comparisons.
- The [Unicode 17 grapheme test data](https://www.unicode.org/Public/17.0.0/ucd/auxiliary/GraphemeBreakTest.txt) checks 766 sequences through the native segmenter and again in a process without it. The check verifies UTF-16 offsets in both directions and both edges of a clipped search result. It checks all 2,863 possible JSON preview lengths against the same reference boundaries, including cuts inside a surrogate pair or a joined emoji. For every source offset, it also checks that a file diagnostic selects the whole character in a textarea after Windows line endings collapse to LF. A diagnostic at the end of the input leaves the caret there. Run `node .github/data-checks/graphemes.mjs GraphemeBreakTest.txt` with and without `--fallback`. Browser tests also check literal replacements in drawing labels and LaTeX, PDF characters and caret alignment for decomposed accents.
- [Unicode 17 normalization data](https://www.unicode.org/Public/17.0.0/ucd/NormalizationTest.txt) supplies 20,034 cases. Each runs against drawing replacement and printed PDF text selection. The drawing editor keeps 3,853 compatibility distinctions after whitespace handling. PDF results must point back to the original characters even when a ligature expands. Run `node .github/data-checks/normalization.mjs NormalizationTest.txt` with and without `--fallback`.
- [Unicode 17 case folding](https://www.unicode.org/Public/17.0.0/ucd/CaseFolding.txt) checks 1,585 default pairs, including 104 full mappings, through worksheet search, PDF page labels, PDF attachment names and JSON values. The assertions compare original text and positions. Locale-specific Turkic mappings and simple-only alternatives are outside the default search contract. Run `node .github/data-checks/case-folding.mjs CaseFolding.txt` with the checksum verified in the workflow.
- [CommonMark 0.31.2](https://spec.commonmark.org/0.31.2/) supplies 332 single-paragraph examples with supported inline markup. Compare visible text after Markdown paste, allowing the editor's spacing and quotation marks. Raw HTML stays literal. Python supplies 2,125 semicolon-terminated HTML5 character names and over 1,500 Unicode case folds for link labels. Verify the checksum in the workflow, then run `python3 -I .github/data-checks/markdown.py /path/to/spec.json`.
- [pypdf](https://pypdf.readthedocs.io/) creates a 13-page PDF with distinct page dimensions, multilingual page labels and nested bookmarks. It checks the preview, changes across alphabetic numbering boundaries and physical destinations after extracting pages out of order, with and without bookmarks. Run `bash .github/format-checks/roundtrip.sh pdf-nav` on Python 3.12.
- [NetworkX](https://networkx.org/) exchanges directed and undirected GraphML drawings with the editor, with and without parallel edges. It reopens each drawing before and after editing, checking labels, direction, loops and isolated nodes. Mixed directions are covered by JavaScript tests because NetworkX does not support mixed graphs. Run `python -I .github/graphml-checks/check.py` with the pinned wheel from the formats job.
- The [W3C XML Test Suite](https://www.w3.org/XML/Test/) supplies 115 standalone reference outputs, 100 malformed inputs and 127 cases containing document type declarations. The reader keeps DTDs as plain text. The test compares structure and checks that formatting twice gives the same result. It uses the namespace-aware XML 1.0 subset that can be tested with Unicode strings in JSON. Run `python3 -I .github/data-checks/xml_cases.py /path/to/xmlts20130923.tar.gz` after verifying the archive checksum from the workflow. The script reads selected files in memory.
- [SyncTeX](https://ctan.org/pkg/synctex) checks forward and inverse navigation against a native four-page pdfTeX document. The file recorder independently identifies the three source files TeX read, including a parent input with an unused namesake at the project root. Compare input paths, six source lines and page coordinates without assuming fixed text positions across TeX installations. Run `node .github/lesson-checks/synctex.mjs` with pdflatex and synctex on the path.
- [rispy](https://pypi.org/project/rispy/0.10.0/) reads reference records with repeated RIS tags. Compare the imported notes and URLs with the resulting BibTeX, including literal punctuation and non-ASCII text.
- [Pybtex](https://pybtex.org/) reads synthetic BibTeX and converted CSL JSON records. The job compares author names in the import preview and the reopened library, including particles, suffixes and organizations. It also checks that native entries keep their original source.
- [Babel](https://babel.pocoo.org/) checks the writing direction, minus sign and decimal separator for every supported language against Unicode CLDR. The checks use four digit sets, negative zero and a decimal larger than JavaScript's safe integer limit. Only localized number fields accept the direction mark in a locale's own sign. Raw JSON and file imports keep their own parsing rules.
- Python's Fraction and Decimal check eight worksheet operations, including negative ties, percent rounding and division by zero. Each valid result must survive conversion to a publication source and replay. The test reads synthetic cells and never opens a personal workbook.
- Hypothesis generates 100 cases per converter family plus explicit examples. The Python side uses ruamel.yaml, csv, jsonpointer and jsonschema to check the JavaScript converters. The JSON Lines batch check resolves escaped pointer tokens against both arrays and numeric object keys, then checks preview paths, edited records and byte-for-byte undo. Use the isolated Python 3.12 environment in the formats job for these tests.
- The [JSON Schema Test Suite](https://github.com/json-schema-org/JSON-Schema-Test-Suite/tree/5010d028b8ad1ae1cce4ee85e495730cd38f374a) supplies structural validation examples for Draft 2020-12. The job compares local results with 1,124 expected verdicts and checks separate diagnostics for 85 unsupported references. It also repeats 1,106 cases after adding an example that contains fields named `$ref`, `$recursiveRef` and `$dynamicRef`. These example values must leave each verdict unchanged. It excludes external schema registries, optional suites and format assertions. For a local run, pass the pinned checkout's `validation/tests` directory to `node .github/data-checks/draft.mjs`.
- [JSONTestSuite](https://github.com/nst/JSONTestSuite/tree/1ef36fa01286573e846ac449e8683f8833c5b26a/test_parsing) covers file intake and export for 95 valid files and rejection of 188 invalid ones. It leaves implementation-defined inputs out of the pass count. The [YAML Test Suite](https://github.com/yaml/yaml-test-suite/tree/6ad3d2c62885d82fc349026c136ef560838fdf3d) checks 402 cases. The report distinguishes converted values, malformed or empty input, unsupported tags or directives and keys that cannot be represented in JSON. Run `node .github/data-checks/parsers.mjs .json-suite/test_parsing .yaml-suite` with the two pinned data checkouts from the workflow.
- Repeat the YAML cases with 1,143 alternate line endings and reopen 302 JSON-to-YAML exports with [ruamel.yaml](https://yaml.dev/doc/ruamel.yaml/). Use the Python environment from the structured data check and run `python -I .github/data-checks/yaml_roundtrip.py .yaml-suite`. The comparison checks document counts and distinguishes booleans from numbers.
- ChkTeX checks each downloadable LaTeX lesson before pdfLaTeX and BibTeX rebuild it. The job checks source freshness, references, extracted PDF text and the chart image. Install the Ubuntu packages listed in the lessons job.
- Firefox and WebKit exercise the same browser scenarios as the standard Chromium run, including keyboard navigation, accessibility and actual SVG color imports. The separate compatibility report leaves the local Chromium results intact. These engines do not replace testing on physical devices.

For a local run, first install the project dependencies as described above. On Linux x86-64, use the commands below from the repository root. The export check needs Poppler utilities, Pandoc, unzip, qpdf, MuPDF tools and a Python interpreter with openpyxl and Pillow. Set `PYTHON` to select that interpreter. The resources step lists the Ubuntu packages for the asset check. The workflow also shows the isolated Python 3.12 environment for metadata checks. The documentation script downloads two checksum-verified tools. See the workflow for individual lint commands and pinned Python tools.

```sh
npm ci --prefix .github/quality --ignore-scripts --no-audit --no-fund
STRATA_SITE_URL=https://fellowera.com/ STRATA_PUBLIC_RELEASE=0 node .github/quality/html.mjs
CHROME_PATH="$(command -v google-chrome)" STRATA_SITE_URL=https://fellowera.com/ STRATA_PUBLIC_RELEASE=0 node .github/quality/lighthouse.mjs
node .github/quality/mcp.mjs
bash .github/format-checks/pdfa.sh
python3 -I .github/data-checks/check.py
/usr/bin/python3 .github/lesson-checks/check.py
bash .github/quality/locks.sh
bash .github/quality/mutate.sh
bash .github/quality/docs.sh
node .github/format-checks/check.mjs
python3 .github/format-checks/assets.py
node node_modules/@playwright/test/cli.js install firefox webkit
node node_modules/@playwright/test/cli.js test -c tests/discovery/engines.config.mjs
```

## Where the services run

The source includes the browser application and server implementations. The default static build does not start these services. For reproducible account and MCP development, follow the isolated fixture in `tests/latex/mcp-project-write.node.mjs`. It demonstrates a local HTTPS origin, test identity, temporary project store and an MCP client without using real accounts.

- `npm run latex:account` starts the separately configured account server. Inspect its startup configuration before using it. It requires your own origins, database and relevant identity settings. The server binds to loopback. Remote MCP and cloud features require explicit configuration.
- `npm run latex:relay` and `npm run review:relay` are separate collaboration and evidence tools. Read the corresponding entry points in `scripts/` to decide whether you need them.
  The LaTeX relay retains up to 32 rooms. By default an empty room stays available for one hour. `STRATA_LATEX_RELAY_IDLE_SECONDS` accepts 1 to 3600 seconds. Playwright uses 120 seconds for its local relay so completed tests release their slots. Without persistent storage, expiring a room also discards its relay copy. Active rooms do not expire.
- The [hosted MCP guide](FELLOWERA_MCP_CLIENTS.md) describes the service on fellowera.com. Running a local editor does not redirect that service to your machine.

## Running your own deployment

The source is a starting point for operators. Configure domains, canonical links, account origins, identity providers, mail, human verification, legal notices, support contacts and storage for your deployment. The source retains references to the official service for examples and hosted integrations. Review these before publishing a fork.

Keep deployment credentials, databases and domain verification proofs out of source control. Use your own brand and make the corresponding source of a modified network service prominently available to its users in accordance with the [license](../LICENSE). Check the license terms for bundled components separately.

## Staging the hosted site

The public application and the account service have separate builds. Set the public HTTPS and WebSocket origin through `STRATA_LATEX_ACCOUNT_API_ORIGIN`. Keep mail credentials, OAuth secrets, database files and the Turnstile secret in the account server's private runtime. A browser needs the public Turnstile site key and never needs the server secret.

For the combined account-enabled release on the official domain, run the staging CLI with `FELLOWERA_RELEASE_INPUTS` pointing to a private directory outside the web roots. Its default is `.local/fellowera-release/` under the working directory. The staging step reads only these inputs.

| Input | Destination |
| --- | --- |
| `.well-known/openai-apps-challenge` | The public verification path on the website and the exact matching route on the API domain |
| The single `naver<32 lowercase hexadecimal characters>.html` file | The matching public website verification path |
| `release-test-ipv4-prefix.txt` | The Worker variable `RELEASE_TEST_IPV4_PREFIX` for excluding test traffic from analytics. Use three decimal octets with a trailing dot, such as `198.51.100.` |

Use the site verification files issued for the domain. Never put a provider API key in a verification file. The two verification files are intended to be served publicly. Keep the generated Worker configuration and staging directory private. Local development and ordinary static builds do not need these inputs.

Before publishing, check the staged public and pilot versions, verify the two files against their originals, and confirm the account API origin. Test the staging code locally with `node --test tests/cloudflare-release.test.mjs tests/cloudflare-readback.test.mjs tests/public-activity.test.mjs`.

Keep automatic script injection off for `fellowera.com`. In [Cloudflare Web Analytics](https://dash.cloudflare.com/?to=/:account/web-analytics), choose **Manage site**, select **Disable** and save. This setting is independent of the Worker's anonymous event counters. Public pages on the apex allow transfer compression. The preview editor, service worker and pre-encoded compiler files retain their own delivery rules.

After deployment, run `node tools/check-organic-entry.mjs`. Check the HTML samples for Brotli or gzip compression and the absence of the Cloudflare beacon. Compare the decoded pages with the staged files using an HTML navigation request.

For account service email configuration and delivery limits, see [Deploy transactional email](DEPLOYMENT.md).

## Maintaining the English LaTeX lessons

The syllabus at `/learn/latex/` and individual lesson pages are static HTML.
Edit the article fragments in `learn/<slug>/lesson.html` and the original projects beside them.
The syllabus titles, links and navigation come from `tools/latex-learn.mjs`.
Register new slugs in `src/latex/lesson-slugs.js` so only known course projects can be launched.
The learner opens a new local project. The launcher removes the selector from the URL
so refreshing the tab resumes the edited project.

Run `python3 tools/build-latex-lessons.py` with TeX Live (pdfLaTeX and BibTeX) and
Poppler (pdftoppm and pdftotext) to regenerate the tracked downloads and previews.
The garden chart is typeset separately from chart.tex. Check the chart, page breaks
and bibliography in the PDFs, then check the exercises against the edited files.
No TeX installation is needed for a regular site build.

With the Vite server running and the browser TeX runtime installed, run
`STRATA_LATEX_TEST_URL=http://127.0.0.1:5173/ npx playwright test -c tests/latex/playwright.config.js learning-center.spec.js lesson-launch.spec.js`
using the actual Vite port. These exercises compare exported PDFs with the reference text,
check visual editing and citation insertion, and cover failed imports and local draft recovery.
