# Local document and data converters

Open **All tools → Converters** or search the site for a task such as “Word to PDF”, “PDF/A” or “JSON to YAML”. You can also find PDF/A in the PDF group and YAML in the JSON group. The tools work across all 30 interface languages. Search understands common extensions and conversion directions, even when you type a format name in another language. “PDF to Word” opens a different tool from “Word to PDF”.

No account is required. The browser reads the files, runs the converters and prepares the downloads locally. The account-enabled site can check whether you are signed in when it opens. The converters never send the file or its name to that service.

## Choose a PDF output

| Starting point | Steps | What to check |
| --- | --- | --- |
| Word, Excel, PowerPoint, OpenDocument or RTF | In **Office to PDF**, choose one or more files. Select **PDF** and choose **Convert to PDF**. | Preview page breaks, fonts, print areas, slide order and any speaker notes. |
| An editable document for an archive | Choose **PDF/A-2b** in the same tool and select **Create PDF/A-2b**. | Starting from the original lets LibreOffice preserve searchable text where possible. Search for a distinctive phrase and check accented names. |
| An existing PDF for an archive | In **PDF to PDF/A-2b**, choose a PDF, review the text and image options, then select **Create PDF/A-2b**. | Check the counts of pages with original text, image pages and pages with OCR. Search for a phrase on a scan as well as on a typed page. |

PDF/A-2b focuses on visual reproduction. Check the receiving institution’s required profile, text search and accessibility rules. Keep your source files and validate each final copy locally with [veraPDF](https://verapdf.org/).

## Convert Office files individually or in a batch

Use **Choose an Office file** to select files together or **Add files** to include material from another folder. The arrows change the order. Choose one output format for the batch.

- **DOCX, ODT and RTF**. Check the last line of each page and the location of footnotes. Embed linked pictures in the source before conversion. The converter cannot fetch content from external URLs or shared drives.
- **XLSX and ODS**. Leave the original print settings in place for paper copies. **Fit each sheet to one page** can include **hidden sheets and data outside print areas**. Remove private content from a working copy first. Check the last column, text size and totals before sharing.
- **PPTX and ODP**. Leave **Slide range** empty for the full deck or enter a range for each presentation, such as `1, 3-5`. Count each slide once, even if the presentation groups slides into sections. **Include speaker notes** adds notes pages. Leave it off for audience copies. For a standard PDF, select **Handout · 2 slides per page, no notes** to fit two slides vertically on each A4 page. The print layout keeps slide text and graphics, omits interactive links and switches off notes. Selecting notes switches off the handout layout. PDF/A-2b always uses full-page slides. Presentation and spreadsheet options apply to every file of the matching type in the batch.

The converter runs one file at a time. Use **Preview PDF** to check each result. A failed document leaves earlier results available. Remove or replace the problem file and retry. After the batch succeeds, use **Download ZIP** for separate files. For ordinary PDFs you can also choose **Merge PDFs**, preview the assembled document and select **Download combined PDF**. Combining would discard archive metadata, so PDF/A-2b copies remain separate. Download results before closing the tab.

If two output names would collide, the converter adds a number to one of them. For example, if you convert `combined.docx` and another file, the individual file keeps `combined.pdf` and the merged download becomes `combined (2).pdf`.

### Compatibility and progress

The first conversion downloads about **100 MB** of LibreOffice and fonts. Opening the page or choosing a file does not start this transfer. On mobile, touch or data-saving devices you may be asked to confirm **Download and convert**. The browser may reuse cached components. Every conversion requests the same set of fallback fonts, regardless of the document’s writing systems.

If a downloaded part is incomplete or fails verification, the browser requests that part again once. If the shared converter cannot start, the batch pauses. Check your connection and select **Convert to PDF** or **Create PDF/A-2b** again. Completed results stay available in the tab and the converter skips them on retry.

The progress bar counts compressed LibreOffice parts and fonts. One active component name appears at a time, refreshing about every two seconds. After eight seconds without new data, a waiting message appears. The remaining time estimates the current transfer using observed throughput. Starting LibreOffice and converting the document show elapsed time. **Cancel** stops the current operation and the dedicated worker closes. No download history is written to the account.

Screen readers can use the PDF language tag to choose a voice. The converter uses the document’s declared language first. If it is missing, the converter checks Word defaults, the first slide in PowerPoint’s presentation order, or the first language applied to visible OpenDocument text and then the default style. If no usable tag is available, it uses the interface language. For a multilingual file, set the main language in the source document before exporting.

For ODS files, both layouts ignore text in hidden or filtered rows and columns when choosing a language. A merged cell can still supply the language if part of it remains visible. When the file has no language of its own, normal printing considers cell ranges in print order. The estimate uses cell styles, then row and column defaults. For print lists longer than 8,192 characters or 64 valid areas on a sheet, it falls back to the sheet layout. These limits affect the language tag only.

Font substitution may change line breaks. Text extraction can also depend on the PDF reader. In a multilingual DOCX test, MuPDF extracted a Hindi line correctly while PDF.js split several character clusters. Check copying and searching in the intended viewer.

Save legacy DOC, XLS or PPT files as DOCX, XLSX or PPTX in an office application first. Renaming the extension leaves the old format intact. Protected documents, VBA projects and some embedded or active content are unsupported. The input limit is 96 MiB per file. Packaged formats allow up to 384 MiB unpacked and 15,000 file entries. After the initial file checks and any download confirmation, each conversion has a four-minute timeout. Use a current desktop browser for complex documents.

## Make a PDF/A-2b copy of an existing PDF

1. Leave **Keep text and vectors on compatible pages** enabled to retain selectable text and line work where possible. The converter checks PDFs up to 32 MiB for simple pages with supported embedded fonts. Larger files and incompatible pages use page images. Compatible pages can include embedded Type 1 fonts with custom glyph names, LibreOffice text tags and simple web or internal links. Rotation, photographs, annotations with custom appearances or complex fonts can trigger the image fallback.
2. Start with **200 dpi**. Try **150 dpi** for smaller files or **300 dpi** for fine print. PDF.js renders image pages at the chosen resolution and retains their physical size and orientation. Lossless compression is the default. **Use JPEG for photos (lossy)** compresses the entire rendered page, including captions. Compare the smallest type at high zoom.
3. For scans, enable **Add searchable text to image pages with OCR** and select the language printed on the page. The browser downloads recognition software and language data as needed. OCR reads the visible rendering locally. Its input may be scaled down to 6 million pixels and 4,096 pixels per side. The OCR count is a subset of the image count. Blank pages may yield no text. **Pages without searchable text** lists affected page numbers. If OCR was off, choose **Set up OCR for these pages**, check the language, then convert again.
4. Preview and download the copy. Check names and numbers against the original, especially similar characters such as O and 0. Keep the original for bookmarks, links, forms, attachments, accessibility structure and digital signatures. A visible signature in the copy cannot verify the original signature.

Choose one unprotected PDF with extraction permitted, up to 180 MiB and 2,048 pages. Each page at the selected resolution must fit within 16 million pixels and 8,192 pixels per side. The archive writer embeds an sRGB profile and limits output to 128 MiB. Try a lower resolution if the copy is too large.

## Recover, print or reorder a document

- **Repair PDF**. Search for “repair PDF” or choose **Repair PDF** after an opening failure. Select an unsigned, unencrypted PDF up to 100 MiB and choose **Create PDF**. The worker rebuilds damaged object indexes locally, checks the result with qpdf and compares page counts. It cannot recreate missing content or guarantee visual fidelity. Inspect every page and keep the original.
- **Photos to PDF**. Add a single or multipage TIFF alongside other photos. Each scan becomes a separate item. Check its orientation, order and margins before export. The TIFF reader accepts classic strips, including common fax, LZW and Deflate scans. It skips embedded thumbnails. Tiled TIFF and BigTIFF require conversion first. Limits are 30 MiB per file, 24 megapixels per TIFF page, 100 photos and 256 MiB of decoded image files per document.
- **Grayscale PDF**. Open a PDF in **Compress PDF**, choose **Grayscale PDF** and select **Create PDF**. The print copy uses 180 dpi grayscale images at the original paper sizes. Forms, links and selectable text are flattened. Keep the source for editing and accessibility. Up to 500 pages are supported, subject to the page image size and output limits.
- **Reverse all pages**. Open **Organize PDF** and choose **Reverse all pages**. The action reverses the whole document even if only one page is selected. Use **Undo page operation** to restore the previous order. To export immediately, choose **Select all** and **Extract PDF**.

## Convert or resize one image

Open **Image Converter** and select a static JPEG, PNG or WebP. Choose the output format. For transparent artwork use PNG or WebP. JPEG fills transparent areas with white.

To make a smaller copy, set the longest edge in pixels. A 1600 × 900 image rotated 90° by its camera tag becomes 450 × 800 with a limit of 800. Rotation and mirroring are applied to the pixels. Keep the original if you need the camera metadata. Check the result before downloading.

For static WebP files with a supported embedded RGB profile, the converter loads a small color reader from FellowEra and converts the pixels to sRGB on your device. It uses the browser’s own decoding if the reader is unavailable or the profile is unsupported. For color-critical work, compare the exported image with the original in a color-managed viewer.

The limit is 16 MiB, 4096 pixels on either side and 12.5 megapixels. For an animation, export a single frame first. If a PNG or WebP has conflicting orientation tags, save a fresh copy with its intended rotation before converting.

## YAML and JSON

Open **YAML ↔ JSON Converter** and paste text or choose one UTF-8 file up to 2 MiB. A .yaml, .yml or .json extension sets the direction. Review the result and the notices before copying or downloading it. **Use result as input** switches direction for a return trip. The JSON reader can also export a whole document, a selection or an individual JSONL record as YAML.

| YAML input | JSON result |
| --- | --- |
| OpenAPI status codes such as `200:` | Numeric keys become strings. A second key such as `"200":` would collide, so conversion stops. Click the reported line and column to edit it. |
| Compose defaults such as `<<: [*base, *extra]` | Aliases expand. Explicit fields win, then earlier mappings take priority. Quote `"<<"` for a literal key. |
| Several documents separated by `---` | One array in source order. Each document has its own anchors. A single document keeps its original shape. |
| A custom tag such as `!Ref Bucket` | An inert object such as `{"!Ref":"Bucket"}`. No resource is fetched and no tag is executed. |
| An explicit `%YAML 1.1` directive | Legacy boolean and number rules apply. For example, `010` becomes 8 and `1:30` becomes 90. The path `.`, the code `08` and the time `08:30` stay strings. With the default YAML 1.2 rules, `on` and `off` are text. Ordinary dates stay strings. |

In YAML 1.1, use a literal block (`|`) or the double-quoted escapes `\L` and `\P` for a Unicode line or paragraph separator inside a value. Conversion stops if a raw separator could be folded into a space. YAML 1.2 keeps these characters as text.

Quote boolean and null keys, and quote identifiers such as `"0042"` to preserve leading zeros. The converter preserves large integers and long decimals, though a downstream reader may round them. Keep the original YAML for comments, anchors, tags, document boundaries and formatting. Duplicate keys, cyclic references, unsupported standard tags and non-finite numbers stop conversion. Expanded values, nesting and output size are bounded. The output limit is 8 MiB.

## Run and verify locally

Follow [the build guide](../README.md#run-the-project). Vite development and preview servers supply the required response headers. To serve a static build yourself, keep the site at the origin root on HTTPS or localhost. Apply the rules exported by [office-runtime.mjs](../tools/office-runtime.mjs) as HTTP response headers. The Cloudflare staging tool already includes them.

- Check that `crossOriginIsolated` is true on every Office entry point. This includes `/office-to-pdf-en.html`, its localized variants and the English `/word-to-pdf-en.html`, `/excel-to-pdf-en.html` and `/powerpoint-to-pdf-en.html` guides. They share the same converter.
- Serve versioned Office scripts from the same origin with the worker policy in that file. Pass gzip parts through unchanged as binary data. The browser decompresses them. Do not set a gzip content encoding on those stored bytes.
- Keep the pinned converter package, runtime sizes and binding changes together. Change the versioned asset path if any cached bytes change. See [third-party notices](../THIRD_PARTY.md).
- Check in-site search separately from public indexing. The six English guides for Office, Word, Excel, PowerPoint, PDF/A and YAML each have a self-canonical URL in the main and priority sitemaps. The 87 other localized converter pages retain their self-canonical URLs and `noindex, follow` directives. Their links, in-site search results and full guides remain available to visitors. Links ending in `#yaml-to-json` or `#json-to-yaml` select the corresponding direction.

For Office exports, one monochrome fallback keeps emoji and technical symbols in order on the same line. A symbol may look different from its color version. Check the result before sharing, especially emoji joined into a sequence.

The fallback uses the three bundled [Noto sources](../public/engines/pdf-edit/Noto-Scripts-SOURCES.md) under the [SIL Open Font License](../public/engines/office-fonts/OFL.txt). To regenerate it, run `python3 tools/office-symbols.py` with fonttools 4.61.1. When changing the inputs, update the font size and integrity value in `src/app/office/office-fonts.js` and check the resulting PDF visually.

Run the focused checks after changing conversion code.

```sh
node --test tests/pdf-copy-tools.test.mjs tests/download-progress.test.mjs tests/office-batch.test.mjs tests/office-converter.test.mjs tests/office-input.test.mjs tests/office-fonts.test.mjs tests/pdf-archive.test.mjs tests/yaml-conversion.test.mjs tests/public-tool-origin.test.mjs
npx playwright test tests/browser/pdf-copy-tools.spec.js tests/browser/office-converter.spec.js tests/browser/pdf-archive.spec.js tests/browser/yaml-converter.spec.js
```

The browser tests check local processing, output contents and mobile controls. The [automated PDF/A check](../.github/format-checks/pdfa.sh) runs veraPDF on three archive fixtures and a deliberately damaged copy. To validate a specific download, run `verapdf -f 2b --format text file.pdf`. The application does not include a conformance validator.
