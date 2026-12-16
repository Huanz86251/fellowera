# PDF delivery fixtures

`7.18.1-t03-fail-d.pdf` is an unmodified specimen from the veraPDF Consortium. Its two radio widgets have individual hints and its owning field lacks a shared description. The sample preserves a real compressed-object layout that exercises description writeback.

`8.10.2.3-t01-fail-a.pdf` is an unmodified PDF/UA-2 specimen from the same corpus. Its two annotation objects occupy the same rectangle. Both need individual descriptions in the reference check.

`6-4-t02-fail-b.pdf` and `6-4-t04-fail-a.pdf` are unmodified PDF/A-1b specimens from the veraPDF Consortium. The first declares a page-level transparency group. The second applies the Multiply blend mode before painting. `6-4-t03-pass-a.pdf` and `6-4-t03-pass-b.pdf` are the passing controls for allowed blend modes and alpha values around 1. All four files omit the corpus filename prefix `veraPDF test suite ` locally. [Pinned PDF/A-1b transparency fixtures](https://github.com/veraPDF/veraPDF-corpus/tree/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_A-1b/6.4%20Transparency) · [Corpus license, CC BY 4.0](https://github.com/veraPDF/veraPDF-corpus/blob/bb75f4f0073d9350dfd058c0162a367e6fadf25e/README.md)

[veraPDF corpus and attribution](https://github.com/veraPDF/veraPDF-corpus) · [PDF/UA-1 specimen](https://github.com/veraPDF/veraPDF-corpus/wiki/PDFUA-1-test-corpus#7181-general) · [PDF/UA-2 specimen](https://github.com/veraPDF/veraPDF-corpus/wiki/PDFUA-2-test-corpus#81023-contents-entry) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
