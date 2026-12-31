# How to verify a quality check

Start with the [development guide](DEVELOPMENT.md#independent-checks) and the [component map](PROJECT_MAP.generated.md). Read the [CI report](CI_ANALYSIS.md) for the exact commit and run before repeating an investigation. The component map checks registration. It cannot establish runtime behavior.

Use generated documents and local services. Give each checker a passing control and a failure it can distinguish. Reproduce the problem on the previous code, check other callers of the same operation and keep a small regression example. Add a dependency only when it contributes a distinct result. Reuse existing workflows with read-only permissions and pinned packages.

## Checks and controls

Run these from the repository root with the project and quality lockfiles installed. The [independent checks workflow](../.github/workflows/quality.yml) lists the system readers for each job.

| Area | Run | What the comparison detects |
| --- | --- | --- |
| Browser file pickers | `node .github/quality/check-rules.mjs` | ESLint rejects ignored React DOM properties. The folder upload regression cancels one choice and confirms a later selection opens at the project root. |
| Local evidence times | `node .github/quality/local-time.mjs` | Temporal checks skipped and repeated local times, including a 30-minute transition and a skipped calendar day. Verify that worksheet offsets remain independent of the host timezone. |
| Imported SVG strokes | `node .github/drawing-checks/transformed-strokes.mjs` | resvg compares original and reopened artwork. Each of the 18 cases includes a thinner negative control. Bent paths remain an approximation because the editor keeps one stroke width. |
| React effects | `node .github/quality/check-rules.mjs` | The Web API plugin catches leaked intervals, fetches and two kinds of observers. The cleanup examples must stay quiet. |
| Controls and layout | `node_modules/.bin/oxlint -c .github/quality/aria.json src` and `node .github/quality/check-css.mjs` | Implicit submit buttons, invalid links and focus targets, missing captions, invalid grid areas, broken media ranges and undefined custom properties. The rule fixture checks exact diagnostics and lines. |
| Schema validation and inference | `/usr/bin/python3 -I .github/data-checks/timestamps.py` | Python checks calendar boundaries, separators and offsets. A tab between date and time used to pass validation while inference rejected it. |
| Schema reports and portable exports | `node .github/quality/schema-portability.mjs` | jsonpointer locates the data and the rule in the original files. Both Ajv modes read inferred JSON and JSON Lines schemas, including leap seconds with offsets. The pinned draft suite checks evaluation paths up to the first reference. |
| Hidden worksheet times | `npm run test:browser -- tests/browser/spreadsheet.spec.js --grep 'distinct worksheet timestamps'` | Two cells display the same date. Open the downloaded JSON Lines file and check both times survived. Node coverage includes both Excel epochs and formula caches. |
| Interrupted cloud reads | `node --test tests/latex/{account-room-client,account-save,account-saved-versions,project-share-cooldown}.node.mjs` | Compare incomplete HTTP 200 bodies with explicit denials, cancellations and corrupt downloads. A project retry rechecks the session first. |
| Worksheet editing and export | `/usr/bin/python3 -I .github/sheet-checks/percentages.py` | Decimal compares 4,016 stored cells across English and German sheets. Paste, quick edit and CSV now shift the decimal point before rounding. Formula tests cover zero, underflow and signed remainders. |
| Evidence charts | `node .github/quality/chart-scales.mjs` | Decimal.js constructs 972 inputs around rounding boundaries. A value just above a midpoint used to round down. D3 checks pixels and tick labels. Distinct measured heights must remain distinct or report a scale error. |
| Drawing import | `node .github/drawing-checks/viewports.mjs` | Compare source and restored SVG pixels in a browser. A hidden draft can become visible even when the bounds match. Check accented, Japanese and supplementary characters and decode local references once. |
| Web bookmarks in assembled PDFs | `python3 .github/pdf-nav-checks/web-links.py` with the pinned navigation readers | Resolve each bookmark against the URL base from its original document. Check the decoded URI and the following sibling after serializing URLs containing parentheses. |
| Native file replacement | `node --test tests/file-write.test.mjs` and `npm run test:accessibility -- engine-storage.spec.js` | Inject a short stream, excess bytes and a source that fails to open. The browser must retain the old file after an incomplete write and commit exactly one successful retry. |
| Streaming delimited fields | `node --test --test-name-pattern='decoded field limit' tests/spreadsheet.test.mjs` | A doubled quote spanning two chunks counts as one character. Accept a field at the limit and reject the next character immediately. |
| PDF properties, compression and preflight | `node .github/format-checks/xmp-subjects.mjs` | Raptor and Poppler read seven synthetic documents. A figure's profile must not remove the document title. Updating a title with an inherited language should leave a single default. This does not certify PDF conformance. |
| Bibliography cleanup | `node .github/lesson-checks/bibtexu.mjs` | Compile with pdfLaTeX and BibTeXu before and after cleanup. A citation continued across an old Mac line ending must remain in the bibliography. Node tests check offsets and mixed endings. |
| MCP edits and collaboration | `node .github/mcp-checks/direct-edits.mjs` | Compare changes to ICU word boundaries and apply undo on a second Yjs replica. A word starting with a supplementary letter must remain whole while a concurrent note survives. |
| LaTeX examples and references | `node .github/lesson-checks/literal-tex.mjs` | Check the DVI text, recorder inputs, labels and expanded bibliography against the editor and MCP. A literal example must not become a heading. Unresolved citation keys suspend cleanup. |
| Account queue and writes | `node .github/load-checks/account-server.mjs` with Ubuntu's `hey` installed | Send three groups of 24 local reads with four clients during two uploads. Check competing saves, a restart and stale replay against a disposable SQLite database. Timings are diagnostic. Run the admission tests for delayed timers. |
| Collaborative draft storage | `node --test --test-name-pattern 'commits nearby draft deadlines' tests/latex/account-server.node.mjs` | Wait for admission over both real WebSockets, then advance the test clock. Check a shared transaction at 40 ms and separate commits at 41 ms, including rollback and retry after a rejected write. |
| Account invitations | `node .github/format-checks/invitation-locales.mjs` | OpenJDK supplies language tags and deadlines for 180 synthetic messages. A regional tag must resolve to the same language as verification mail. The account fixture checks reuse of the original link. No email is sent. |
| Refresh recovery | `node .github/quality/document-refresh.mjs` | Interrupt reads in fake-indexeddb. Retain an unread document across the next reload. Confirm that closing or clearing a workspace and expiry still remove obsolete copies. |
| JSON Lines and exact numbers | `node --test tests/structured-boundaries.test.mjs` | Test every split inside two-, three- and four-byte characters, a leading byte order mark and long numeric coefficients. Check signed exponents through the documented digit limit. |
| Website build | `node .github/quality/bundle-imports.mjs` after `npm run build` | Check emitted chunks and workers for missing imports, case mismatches, broken re-exports and literal JavaScript, Wasm and WOFF2 URLs relative to `import.meta.url`. Computed URLs still need browser coverage. The existing public account build runs the check. |
| Documentation | `bash .github/quality/docs.sh` | Check local Markdown links and spelling in maintained documents, including English lesson text, TeX sources and bibliography. |

## Tool selection

- [eslint-plugin-react-web-api](https://github.com/Rel1cx/eslint-react) 5.30.10 and [Decimal.js](https://github.com/MikeMcl/decimal.js) 10.6.0 are MIT-licensed test dependencies. Install with `npm ci --prefix .github/quality --ignore-scripts`. Neither ships in the editor.
- Install the RDF reader from the signed Ubuntu package `raptor2-utils`. It reads synthetic metadata locally.
- Oxlint 1.99.0 already provides the required JSX checks. The button check applies to JSX files because a DOM button created in JavaScript can set its type in a later statement. Keep explicit submit buttons in real forms.
- React ignores the bubbling `onCancel` handler on a file input. The cancellation test now verifies that `onCancelCapture` resets the selected folder. Keep the DOM property rule enabled with that exception. Limit the MathLive `theme` exception to the visual math editor.
- The React event and timer probes flagged cleanup through abort signals and maps. The accessibility probe rejected valid nickname autocomplete and translated labels. Leave those rules out until their controls pass.
- Keep the editor and standalone lessons in separate Stylelint runs. The lesson's `--line` once hid nine undefined references in the PDF and LaTeX styles. The editor also gets properties from JSX, DOM setters and the PDF.js text layer. A known name does not prove that a particular element inherits it. Check the computed borders, hover colors and type in light and dark mode.
- Stylelint 18.3.0 covers the demonstrated CSS errors. Two proposed CSS plugins require incompatible peer versions. The broad English spelling scan flagged valid translations and PDF syntax. Keep those inputs out of English-only checks.
- Python's IPv6 parser agreed on 3,400 address samples. Keep the existing format checks. Additional regex and Python lint probes flagged intentional assertions, control characters and manually checked subprocess exit codes.
- The isolated es-module-lexer 3.0.6 trial and the locked Babel parser agreed on 3,671 literal imports in 460 files in a local build. Reuse Babel to avoid another installation. These figures describe a sample build. The test derives the current file list from disk.

## Follow-up

For exported documents inspect the file a user would reopen. For browser-only behavior compare the original and restored rendering. A browser result applies only to the engine actually run. Check computed imports separately at runtime. Revisit a declined tool if a new version fixes an observed false positive or covers an untested operation.
