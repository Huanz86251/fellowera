export default {
  'pdf-to-pdfa': {
    title: 'Convert PDF to PDF/A-2b with Optional OCR | FellowEra',
    description: 'Make a PDF/A-2b copy in your browser. Keep text on compatible pages, add OCR to scans and check the downloaded file with veraPDF before submission.',
    updated: '2026-12-20',
    sections: [
      {
        heading: 'Choose the best source for your archive copy',
        paragraphs: [
          'Check the deposit instructions first. A university might ask for PDF/A-2b and a searchable thesis, including the scanned appendices. The “b” level focuses on preserving how pages look. You still need to check whether a reader can find words in those appendices.',
          'If you have the original DOCX, XLSX or PPTX, try “Office to PDF” and select PDF/A-2b there. Starting from the source gives the exporter access to the text and layout. Compare page breaks, equations and column widths with the approved version. If the final PDF includes a signed cover sheet or handwritten notes, use that PDF here and keep the original.',
        ],
      },
      {
        heading: 'Keep the text and recognize the scans',
        paragraphs: [
          'We tested a three-page PDF in Chromium. The first two pages contained sample field reports. The third was an image of a register. We picked “Orchard survey” from the notes and the code PL-017 from the register to check after conversion.',
        ],
        steps: [
          'Choose a PDF and leave “Keep text and vectors on compatible pages” on. This preserves selectable text and sharp lines when the page uses supported fonts and drawing commands.',
          'Turn on “Add searchable text to image pages with OCR”. Choose the language printed in the register. Start at 200 dpi.',
          'Choose “Create PDF/A-2b”. Read the page counts next to the result. Use “Preview PDF” to inspect the small print, then choose “Download PDF/A-2b”.',
        ],
      },
      {
        heading: 'Read the page counts',
        paragraphs: [
          'Our result read “Pages with original text 2 · Images 1 · OCR 1”. The OCR count tells you how many of the image pages received a searchable text layer. If the register is blank or the writing is faint, that count may be zero.',
          'For a LaTeX paper, copy a few accented words into a text editor. Our sample used T1 font encoding and kept both accents in “café, naïve”. We also tried a paper with hyperref. The section number still jumped to its heading, and the web link kept its original address.',
          'A photograph, a custom link appearance or an unsupported font can turn a whole page into an image. Look for “Pages without searchable text” under the result. Choose “Set up OCR for these pages”, check the language and convert again. Check a phrase on each affected page.',
        ],
      },
      {
        heading: 'Check the register before you submit',
        paragraphs: [
          'The downloaded copy passed the veraPDF 1.30.4 check for PDF/A-2b. We extracted both “Orchard survey” and PL-017. In your file, search for a phrase and a code, then copy the code into a text editor. Check each zero against the scan. OCR can read it as the letter O even when the page looks perfect.',
          'If small print blurs, try 300 dpi with JPEG off. For a large photo album, try “Use JPEG for photos (lossy)”. This compresses the whole rendered page, including captions. Compare the smallest caption at high zoom before choosing the smaller file.',
          'Run the downloaded copy through a local installation of veraPDF using its PDF/A-2b profile. Check the validation report for failed rules. Validate again if you edit the file. Keep the report with the copy if your archive requests proof of conformance.',
        ],
      },
    ],
    faq: [
      ['Does a passing result guarantee accessibility?', 'No. Reading order, heading structure and image descriptions need separate checks. If the recipient requires PDF/UA, follow their accessibility requirements.'],
      ['Will a digital signature still verify?', 'Keep the signed original for verification. The copy omits interactive forms, bookmarks and attachments. Compatible text pages can retain simple web and internal links. Check the destinations after conversion. Image pages have no active links.'],
      ['Is my PDF uploaded for recognition?', 'No. Your browser downloads recognition software and language data as needed. Conversion and OCR run on your device.'],
    ],
    related: ['office-to-pdf', 'ocr-pdf', 'search-pdf', 'compare-pdf'],
  },
};
