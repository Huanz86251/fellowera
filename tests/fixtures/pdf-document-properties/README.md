# Classic cross-reference fixtures

These synthetic fixtures come from the matched browser PDF comparison. The classic source has two pages, form field `Project name` set to `Old value`, a link on page 1 and a four-byte attachment. The packed source uses compressed objects. In each displaced-offset example the terminal `startxref` number was set 128 bytes earlier, with each body byte and its cross-reference data intact. The healthy classic counterpart verifies the exact correction independently of a PDF parser.

## Native PNG Up cross-reference streams

Both files are intact copies of the re-created, synthetic two-page capability specimen. They keep the original authored page text, form value, test link and four-byte attachment. The tests derive the displaced variants by changing only the final startxref number.

| File | Provenance | SHA-256 |
| --- | --- | --- |
| `predictor12-qpdf.pdf` | Pinned `@neslinesli93/qpdf-wasm` 0.3.1 output with `--object-streams=generate` and the default stream encoding, from the healthy packed-stream counterpart of `offset-packed-stream.pdf`. 2,864 bytes. | `df0f1ebd99d51f148735e66ddb4517846c7ddb985a8035500520e399de3eab66` |
| `predictor12-pdfcraft.pdf` | Retained PDFCraft Web 0.22.0 browser repair download from `ac140f809d554981a5276d748e6193fcf4d4bdfa`, using the synthetic packed offset input. 2,847 bytes. | `962a7b288687ae95e5175c19f9ac57260acaba38b64552f6d377319fad8a7e43` |
