# Local document and data converters

Open **All tools → Converters** and choose a tool. No account is required. The browser reads the file and prepares the download locally. The account-enabled site can check whether you are signed in when it opens. The converters never send the file or its name to that service.

## Choose a PDF output

| Starting point | Steps | What to check |
| --- | --- | --- |
| Word, Excel or PowerPoint | In **Office to PDF**, choose a DOCX, XLSX or PPTX file. Select **PDF** and click **Convert to PDF**. | Preview the page breaks, fonts and print areas. A spreadsheet can span several sheets of paper. |
| An Office document for an archive | Choose **PDF/A-2b** in the same tool and click **Create PDF/A-2b**. | Start from the editable document when possible. LibreOffice can preserve searchable text. Check glyphs and search in the intended viewer. |
| An existing PDF for an archive | In **PDF to PDF/A-2b**, choose a PDF, select the resolution and click **Create PDF/A-2b**. | This copy consists of page images. Keep the original for searchable text, accessibility, links, attachments, forms and digital signatures. |

The PDF input route renders the visible pages with PDF.js, preserving their orientation and physical size. The default is 200 dpi. Try 150 dpi for a smaller file or 300 dpi for fine print. The converter stores the resulting pixels losslessly with an embedded sRGB profile. A visible signature is only a picture. A receiving institution may require another PDF/A level or searchable text. Check its requirements and validate important outputs locally with [veraPDF](https://verapdf.org/).

### Office compatibility

The browser downloads about 100 MB of LibreOffice and fonts on the first conversion. Opening the page or selecting a file does not start this download. The same set of fonts is requested for every document. LibreOffice runs in a dedicated worker, which terminates on completion or cancellation. Pictures and other content that exist only at external URLs can be missing. Embed them in the document before converting. Use a current desktop browser for complex documents.

Text extraction depends on the PDF reader. In a multilingual DOCX test, MuPDF extracted the Hindi line correctly while PDF.js split several character clusters. Check copying and searching in the reader your recipients use. PDF/A-2b focuses on visual reproduction.

Protected files, VBA projects and legacy DOC, XLS and PPT formats are unsupported. Office input is limited to 96 MiB and 384 MiB after unpacking. A four-minute timeout bounds the conversion. For PDF input, the visible area at the chosen resolution must fit within 16 million pixels and 8,192 pixels per side. The archive writer limits output to 128 MiB. Try a lower resolution if a page is too large.

### Reading the progress display

During an Office download, the counter combines the compressed LibreOffice parts with the fallback fonts. The filename shows one active component at a time and refreshes about every two seconds. The bar can move between filename changes. If the connection pauses, the estimate disappears and a waiting message appears after eight seconds without new data.

The remaining time estimates the current transfer using observed throughput. Starting LibreOffice and converting the document are separate steps. Their duration depends on your device and file, so those steps show elapsed time. Cancel stops the current operation. No download history is written to the account.

## YAML and JSON

Choose **YAML ↔ JSON Converter**, open a file or paste the source, and choose the direction. Convert, review and copy or download the result. In the JSON reader you can also export the whole JSON document, a selection or an individual JSONL record as YAML.

The standalone converter accepts one YAML 1.2 document or one JSON value up to 2 MiB. Use unique string keys. Quote keys such as `"true"` or `"42"` to keep them as strings. Numeric tokens preserve large integers and long decimals. Comments and formatting do not survive a round trip. The converter expands ordinary aliases, rejects cycles, custom tags, merge keys and non-finite numbers, and limits nesting and expanded values. It reports an error if the output would exceed 8 MiB.

## Run and verify locally

Follow [the build guide](../README.md#run-the-project). Vite development and preview servers supply the required response headers. To serve a static build yourself, keep the site at the origin root on HTTPS or localhost. Apply the rules exported by [office-runtime.mjs](../tools/office-runtime.mjs) as HTTP response headers. The Cloudflare staging tool already includes them.

- Only the Office HTML entry points need opener isolation and the embedder policy. Check that `crossOriginIsolated` is true on `/office-to-pdf-en.html`.
- Serve the versioned Office scripts from the same origin, with the worker policy in that file. Pass the gzip parts through unchanged as binary data. The browser decompresses them. Do not set a gzip content encoding on those stored bytes.
- Keep the pinned converter package, runtime sizes and binding changes together. Change the versioned asset path if any cached bytes change. See [third-party notices](../THIRD_PARTY.md).

Run the focused checks after changing conversion code.

```sh
node --test tests/office-converter.test.mjs tests/office-fonts.test.mjs tests/pdf-archive.test.mjs tests/yaml-conversion.test.mjs
npx playwright test tests/browser/office-converter.spec.js tests/browser/pdf-archive.spec.js tests/browser/yaml-converter.spec.js
```

The browser tests check local processing, output contents and mobile controls. For a standards check, run `verapdf -f 2b --format text file.pdf` on the downloaded samples. The application does not include a conformance validator.
