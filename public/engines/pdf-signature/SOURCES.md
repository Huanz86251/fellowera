# Local signing fonts

FellowEra loads these webfonts from this directory as needed when typing a signature. The upstream TrueType releases were packaged with fontTools 4.51.0 without subsetting. Dancing Script and Nanum Pen Script use WOFF to retain all original font tables. The other faces use WOFF2. Each face has its original SIL Open Font License notice beside it.

- Dancing Script, Caveat, Aref Ruqaa, Kalam, and Nanum Pen Script come from the Google Fonts collection at commit `cc39c4c2c304bc368c9b7c311ea2bcc6013299fe`. [Upstream font files and notices](https://github.com/google/fonts/tree/cc39c4c2c304bc368c9b7c311ea2bcc6013299fe/ofl)
- LXGW WenKai Lite is the regular face from release 1.530. [Upstream release and notice](https://github.com/lxgw/LxgwWenKai-Lite/tree/v1.530)

The handwriting face uses disjoint Unicode ranges in signature-cjk.css. Regenerate
its LXGW-WenKai-Lite-*.woff2 web subsets with tools/subset-pdf-signatures.py
(fontTools and Brotli). The same OFL notice applies to each web subset.
